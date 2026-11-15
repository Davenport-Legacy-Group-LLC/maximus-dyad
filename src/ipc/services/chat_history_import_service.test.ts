import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { asc, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apps, chats, messages } from "@/db/schema";
import { createInMemoryTestDb } from "@/testing/test_db";
import {
  matchSourceProjects,
  mergeChatHistory,
  type MatchedProject,
} from "./chat_history_import_service";

const legacySchema = `
  CREATE TABLE apps (id INTEGER PRIMARY KEY, name TEXT, path TEXT NOT NULL);
  CREATE TABLE chats (
    id INTEGER PRIMARY KEY,
    app_id INTEGER NOT NULL,
    title TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY,
    chat_id INTEGER NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
`;

describe("chat history import service", () => {
  let tempDirectory: string;
  let projectPath: string;
  let sourceProfile: string;
  let source: Database.Database;
  let destination: ReturnType<typeof createInMemoryTestDb>;
  let matches: MatchedProject[];
  let destinationProjectPaths: Map<number, string>;

  beforeEach(async () => {
    tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "dyad-history-import-"));
    projectPath = path.join(tempDirectory, "project");
    sourceProfile = path.join(tempDirectory, "legacy-profile");
    await fs.mkdir(projectPath);
    await fs.mkdir(sourceProfile);
    source = new Database(":memory:");
    source.exec(legacySchema);
    destination = createInMemoryTestDb();
    const [destinationApp] = await destination
      .insert(apps)
      .values({ name: "same project name", path: projectPath })
      .returning({ id: apps.id });
    source.prepare("INSERT INTO apps (id, name, path) VALUES (?, ?, ?)").run(
      101,
      "same project name",
      projectPath,
    );
    const mapping = await matchSourceProjects(
      source,
      [{ id: destinationApp.id, path: projectPath }],
      sourceProfile,
      (appPath) => appPath,
    );
    matches = mapping.matches;
    destinationProjectPaths = mapping.destinationProjectPaths;
  });

  afterEach(async () => {
    source.close();
    destination.$client.close();
    await fs.rm(tempDirectory, { recursive: true, force: true });
  });

  it("matches only canonical project paths and skips different folders with the same name", async () => {
    const differentPath = path.join(tempDirectory, "different-project");
    await fs.mkdir(differentPath);
    const mapping = await matchSourceProjects(
      source,
      [
        { id: 1, path: differentPath },
        { id: 2, path: projectPath },
      ],
      sourceProfile,
      (appPath) => appPath,
    );

    expect(mapping.matches.map(({ destinationAppId }) => destinationAppId)).toEqual([2]);
    expect(mapping.unmatchedProjects).toBe(0);
  });

  it("imports an older schema in source ID order and deduplicates an unchanged repeat", async () => {
    source.prepare("INSERT INTO chats (id, app_id, title, created_at) VALUES (?, ?, ?, ?)").run(
      900,
      101,
      "Archived conversation",
      1_700_000_000,
    );
    const insertMessage = source.prepare(
      "INSERT INTO messages (id, chat_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)",
    );
    insertMessage.run(22, 900, "assistant", "message two", 1_700_000_002);
    insertMessage.run(11, 900, "user", "message one", 1_700_000_001);
    let backups = 0;

    const first = await mergeChatHistory({
      source,
      destination,
      matches,
      destinationProjectPaths,
      createBackup: async () => {
        backups += 1;
      },
    });
    const importedChat = await destination.query.chats.findFirst({
      where: eq(chats.appId, matches[0].destinationAppId),
    });
    const importedMessages = await destination.query.messages.findMany({
      where: eq(messages.chatId, importedChat!.id),
      orderBy: [asc(messages.id)],
    });

    expect(first).toMatchObject({ importedChats: 1, importedMessages: 2 });
    expect(importedChat?.createdAt.getTime()).toBe(1_700_000_000_000);
    expect(importedChat?.compactedAt).toBeNull();
    expect(importedMessages.map(({ content }) => content)).toEqual([
      "message one",
      "message two",
    ]);
    expect(backups).toBe(1);

    const repeated = await mergeChatHistory({
      source,
      destination,
      matches,
      destinationProjectPaths,
      createBackup: async () => {
        backups += 1;
      },
    });
    expect(repeated).toMatchObject({
      importedChats: 0,
      importedMessages: 0,
      skippedDuplicateChats: 1,
    });
    expect(backups).toBe(1);
  });

  it("rolls back every destination chat and message if a message insert fails", async () => {
    source.prepare("INSERT INTO chats (id, app_id, title, created_at) VALUES (?, ?, ?, ?)").run(
      901,
      101,
      "Will roll back",
      1_700_000_000,
    );
    const insertMessage = source.prepare(
      "INSERT INTO messages (id, chat_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)",
    );
    insertMessage.run(1, 901, "user", "valid first message", 1_700_000_001);
    insertMessage.run(2, 901, "assistant", "explode", 1_700_000_002);
    destination.$client.exec(`
      CREATE TRIGGER reject_history_message BEFORE INSERT ON messages
      WHEN NEW.content = 'explode'
      BEGIN SELECT RAISE(ABORT, 'test rollback'); END;
    `);
    let backups = 0;

    await expect(
      mergeChatHistory({
        source,
        destination,
        matches,
        destinationProjectPaths,
        createBackup: async () => {
          backups += 1;
        },
      }),
    ).rejects.toThrow("test rollback");

    expect(backups).toBe(1);
    expect(
      await destination.query.chats.findMany({
        where: eq(chats.appId, matches[0].destinationAppId),
      }),
    ).toHaveLength(0);
    expect(await destination.query.messages.findMany()).toHaveLength(0);
  });

  it("keeps existing conversations intact when the destination backup fails", async () => {
    const current = destination.insert(chats).values({
      appId: matches[0].destinationAppId,
      title: "Current conversation",
    }).returning().get();
    destination.insert(messages).values({
      chatId: current.id,
      role: "user",
      content: "Keep this message",
    }).run();
    const beforeChats = await destination.query.chats.findMany();
    const beforeMessages = await destination.query.messages.findMany();
    source.prepare("INSERT INTO chats (id, app_id, title, created_at) VALUES (?, ?, ?, ?)").run(
      902, 101, "Archived conversation", 1_700_000_000,
    );

    await expect(mergeChatHistory({
      source,
      destination,
      matches,
      destinationProjectPaths,
      createBackup: async () => { throw new Error("Backup unavailable"); },
    })).rejects.toThrow("Backup unavailable");

    expect(await destination.query.chats.findMany()).toEqual(beforeChats);
    expect(await destination.query.messages.findMany()).toEqual(beforeMessages);
  });

  it("preserves nullable metadata without turning missing compaction dates into epoch dates", async () => {
    source.exec("ALTER TABLE chats ADD COLUMN compacted_at INTEGER");
    source.exec("ALTER TABLE messages ADD COLUMN ai_messages_json TEXT");
    source.exec("ALTER TABLE messages ADD COLUMN is_compaction_summary INTEGER");
    source.prepare("INSERT INTO chats (id, app_id, title, created_at, compacted_at) VALUES (?, ?, ?, ?, ?)").run(
      903, 101, "Nullable metadata", 1_700_000_000, null,
    );
    source.prepare("INSERT INTO messages (id, chat_id, role, content, created_at, ai_messages_json, is_compaction_summary) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      1, 903, "assistant", "Archived response", 1_700_000_001, null, null,
    );
    await mergeChatHistory({
      source,
      destination,
      matches,
      destinationProjectPaths,
      createBackup: async () => {},
    });
    const imported = await destination.query.chats.findFirst();
    const message = await destination.query.messages.findFirst();
    expect(imported?.compactedAt).toBeNull();
    expect(message?.aiMessagesJson).toBeNull();
    expect(message?.isCompactionSummary).toBeNull();
  });
});
