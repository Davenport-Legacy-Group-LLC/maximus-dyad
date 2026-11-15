import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { getTableColumns } from "drizzle-orm";
import {
  ModelSelectionSchema,
  StoredChatModeSchema,
  type ModelSelection,
  type StoredChatMode,
} from "@/lib/schemas";
import { INFERENCE_SOURCES } from "@/shared/inference_source";
import { DyadError, DyadErrorKind } from "@/errors/dyad_error";
import { apps, chats, messages } from "@/db/schema";
import type { getDb } from "@/db";

type DestinationDb = ReturnType<typeof getDb>;
type SqliteTable = typeof apps | typeof chats | typeof messages;
type ColumnMapping = readonly (readonly [string, string])[];
type Row = Record<string, unknown>;

const APP_COLUMNS = [
  ["id", "id"],
  ["path", "path"],
] as const satisfies ColumnMapping;

const CHAT_COLUMNS = [
  ["id", "id"],
  ["app_id", "appId"],
  ["title", "title"],
  ["initial_commit_hash", "initialCommitHash"],
  ["created_at", "createdAt"],
  ["compacted_at", "compactedAt"],
  ["chat_mode", "chatMode"],
  ["model_selection", "modelSelection"],
  ["referenced_app_ids", "referencedAppIds"],
  ["is_favorite", "isFavorite"],
] as const satisfies ColumnMapping;

const MESSAGE_COLUMNS = [
  ["id", "id"],
  ["chat_id", "chatId"],
  ["role", "role"],
  ["content", "content"],
  ["approval_state", "approvalState"],
  ["source_commit_hash", "sourceCommitHash"],
  ["commit_hash", "commitHash"],
  ["request_id", "requestId"],
  ["user_input_request_id", "userInputRequestId"],
  ["chat_turn_intent_id", "chatTurnIntentId"],
  ["max_tokens_used", "maxTokensUsed"],
  ["model", "model"],
  ["inference_source", "inferenceSource"],
  ["ai_messages_json", "aiMessagesJson"],
  ["using_free_agent_mode_quota", "usingFreeAgentModeQuota"],
  ["is_compaction_summary", "isCompactionSummary"],
  ["created_at", "createdAt"],
] as const satisfies ColumnMapping;

const REQUIRED_COLUMNS = {
  apps: ["id", "path"],
  chats: ["id", "app_id", "title", "created_at"],
  messages: ["id", "chat_id", "role", "content", "created_at"],
} as const;

type SourceTable = keyof typeof REQUIRED_COLUMNS;

export type MatchedProject = {
  sourceAppId: number;
  destinationAppId: number;
  canonicalPath: string;
};

export type ChatHistoryImportSummary = {
  chats: number;
  messages: number;
  unmatchedProjects: number;
};

export type ChatHistoryImportResult = {
  importedChats: number;
  importedMessages: number;
  skippedUnmatchedProjects: number;
  skippedDuplicateChats: number;
};

type ChatRecord = {
  id: number;
  appId: number;
  title: string | null;
  initialCommitHash: string | null;
  createdAt: Date;
  compactedAt: Date | null;
  chatMode: StoredChatMode | null;
  modelSelection: ModelSelection | null;
  referencedAppIds: number[] | null;
  isFavorite: boolean;
};

type MessageRecord = {
  id: number;
  chatId: number;
  role: "user" | "assistant";
  content: string;
  approvalState: "approved" | "rejected" | null;
  sourceCommitHash: string | null;
  commitHash: string | null;
  requestId: string | null;
  userInputRequestId: string | null;
  chatTurnIntentId: string | null;
  maxTokensUsed: number | null;
  model: string | null;
  inferenceSource: (typeof INFERENCE_SOURCES)[number] | null;
  aiMessagesJson: unknown;
  usingFreeAgentModeQuota: boolean | null;
  isCompactionSummary: boolean | null;
  createdAt: Date;
};

function invalidArchive(message: string): never {
  throw new DyadError(message, DyadErrorKind.Validation);
}

function tableColumns(database: Database.Database, table: SourceTable): Set<string> {
  const rows = database.prepare(`PRAGMA table_info("${table}")`).all() as {
    name: string;
  }[];
  const columns = new Set(rows.map((row) => row.name));
  if (rows.length === 0) invalidArchive(`The selected database has no ${table} table.`);
  for (const required of REQUIRED_COLUMNS[table]) {
    if (!columns.has(required)) {
      invalidArchive(`The selected database is missing required ${table} data.`);
    }
  }
  return columns;
}

function quoteWhitelistedColumn(name: string): string {
  return `"${name}"`;
}

function decodeRow(
  table: SqliteTable,
  mapping: ColumnMapping,
  raw: Row,
): Row {
  const columns = getTableColumns(table) as Record<
    string,
    { mapFromDriverValue: (value: unknown) => unknown }
  >;
  const decoded: Row = {};
  for (const [databaseName, propertyName] of mapping) {
    if (!(databaseName in raw)) continue;
    const value = raw[databaseName];
    if (value === null) {
      decoded[propertyName] = null;
      continue;
    }
    if (
      (propertyName.endsWith("At") &&
        (typeof value !== "number" || !Number.isSafeInteger(value))) ||
      (["isFavorite", "usingFreeAgentModeQuota", "isCompactionSummary"].includes(propertyName) &&
        value !== 0 && value !== 1)
    ) {
      invalidArchive(`The selected database contains invalid ${databaseName} data.`);
    }
    const column = columns[propertyName];
    try {
      decoded[propertyName] = column.mapFromDriverValue(value);
    } catch {
      invalidArchive(`The selected database contains invalid ${databaseName} data.`);
    }
  }
  return decoded;
}

function readProjection(
  database: Database.Database,
  tableName: SourceTable,
  mapping: ColumnMapping,
  availableColumns: Set<string>,
  where: "all" | "app" | "chat",
  id: number | undefined,
): IterableIterator<Row> {
  const selectedColumns = mapping
    .filter(([databaseName]) => availableColumns.has(databaseName))
    .map(([databaseName]) => quoteWhitelistedColumn(databaseName));
  const whereSql =
    where === "app"
      ? ' WHERE "app_id" = ?'
      : where === "chat"
        ? ' WHERE "chat_id" = ?'
        : "";
  const sql = `SELECT ${selectedColumns.join(", ")} FROM "${tableName}"${whereSql} ORDER BY "id" ASC`;
  const statement = database.prepare(sql);
  return (where === "all" ? statement.iterate() : statement.iterate(id)) as IterableIterator<Row>;
}

function requireInteger(value: unknown, field: string, positive = false): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    (positive && value <= 0)
  ) {
    invalidArchive(`The selected database contains invalid ${field} data.`);
  }
  return value;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string") invalidArchive(`The selected database contains invalid ${field} data.`);
  return value;
}

function nullableString(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  return requireString(value, field);
}

function requireDate(value: unknown, field: string): Date {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    invalidArchive(`The selected database contains invalid ${field} data.`);
  }
  return value;
}

function nullableDate(value: unknown, field: string): Date | null {
  if (value === undefined || value === null) return null;
  return requireDate(value, field);
}

function nullableBoolean(value: unknown, field: string): boolean | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "boolean") invalidArchive(`The selected database contains invalid ${field} data.`);
  return value;
}

function nullableInteger(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null;
  return requireInteger(value, field);
}

function decodeApp(raw: Row): { id: number; path: string } {
  const app = decodeRow(apps, APP_COLUMNS, raw);
  return {
    id: requireInteger(app.id, "project ID", true),
    path: requireString(app.path, "project path"),
  };
}

function decodeChat(raw: Row): ChatRecord {
  const chat = decodeRow(chats, CHAT_COLUMNS, raw);
  const referencedAppIds = chat.referencedAppIds;
  if (
    referencedAppIds !== undefined &&
    referencedAppIds !== null &&
    (!Array.isArray(referencedAppIds) ||
      !referencedAppIds.every(
        (id) => typeof id === "number" && Number.isSafeInteger(id) && id > 0,
      ))
  ) {
    invalidArchive("The selected database contains invalid referenced project data.");
  }
  const mode = nullableString(chat.chatMode, "chat mode");
  const parsedMode = mode === null ? null : StoredChatModeSchema.safeParse(mode);
  const selection = chat.modelSelection;
  if (
    selection !== undefined &&
    selection !== null &&
    (typeof selection !== "object" || Array.isArray(selection))
  ) {
    invalidArchive("The selected database contains invalid model selection data.");
  }
  const parsedSelection =
    selection === undefined || selection === null
      ? null
      : ModelSelectionSchema.safeParse(selection);
  return {
    id: requireInteger(chat.id, "chat ID", true),
    appId: requireInteger(chat.appId, "chat project ID", true),
    title: nullableString(chat.title, "chat title"),
    initialCommitHash: nullableString(chat.initialCommitHash, "initial commit"),
    createdAt: requireDate(chat.createdAt, "chat timestamp"),
    compactedAt: nullableDate(chat.compactedAt, "compaction timestamp"),
    chatMode: parsedMode?.success ? parsedMode.data : null,
    modelSelection: parsedSelection?.success ? parsedSelection.data : null,
    referencedAppIds: (referencedAppIds as number[] | null | undefined) ?? null,
    isFavorite: nullableBoolean(chat.isFavorite, "favorite flag") ?? false,
  };
}

function decodeMessage(raw: Row): MessageRecord {
  const message = decodeRow(messages, MESSAGE_COLUMNS, raw);
  const role = message.role;
  if (role !== "user" && role !== "assistant") {
    invalidArchive("The selected database contains an invalid message role.");
  }
  const approvalState = message.approvalState;
  if (
    approvalState !== undefined &&
    approvalState !== null &&
    approvalState !== "approved" &&
    approvalState !== "rejected"
  ) {
    invalidArchive("The selected database contains invalid message approval data.");
  }
  const inferenceSource = nullableString(
    message.inferenceSource,
    "inference source",
  );
  if (
    inferenceSource !== null &&
    !INFERENCE_SOURCES.includes(inferenceSource as (typeof INFERENCE_SOURCES)[number])
  ) {
    invalidArchive("The selected database contains invalid inference source data.");
  }
  return {
    id: requireInteger(message.id, "message ID", true),
    chatId: requireInteger(message.chatId, "message chat ID", true),
    role,
    content: requireString(message.content, "message content"),
    approvalState: (approvalState as MessageRecord["approvalState"]) ?? null,
    sourceCommitHash: nullableString(message.sourceCommitHash, "source commit"),
    commitHash: nullableString(message.commitHash, "commit"),
    requestId: nullableString(message.requestId, "request ID"),
    userInputRequestId: nullableString(message.userInputRequestId, "user input request ID"),
    chatTurnIntentId: nullableString(message.chatTurnIntentId, "turn intent ID"),
    maxTokensUsed: nullableInteger(message.maxTokensUsed, "token count"),
    model: nullableString(message.model, "message model"),
    inferenceSource: inferenceSource as MessageRecord["inferenceSource"],
    aiMessagesJson: message.aiMessagesJson ?? null,
    usingFreeAgentModeQuota: nullableBoolean(
      message.usingFreeAgentModeQuota,
      "free agent quota flag",
    ),
    isCompactionSummary: nullableBoolean(
      message.isCompactionSummary,
      "compaction summary flag",
    ),
    createdAt: requireDate(message.createdAt, "message timestamp"),
  };
}

function stableDate(value: Date | null): string | null {
  return value?.toISOString() ?? null;
}

export function buildConversationSignature(
  chat: ChatRecord,
  messageRows: Iterable<MessageRecord>,
  referencedProjectPaths: readonly string[],
): string {
  const hash = crypto.createHash("sha256");
  hash.update(
    JSON.stringify({
      title: chat.title,
      createdAt: stableDate(chat.createdAt),
      initialCommitHash: chat.initialCommitHash,
      compactedAt: stableDate(chat.compactedAt),
      chatMode: chat.chatMode,
      modelSelection: chat.modelSelection,
      isFavorite: chat.isFavorite,
      referencedProjectPaths,
    }),
  );
  for (const message of messageRows) {
    hash.update("\n");
    hash.update(
      JSON.stringify({
        role: message.role,
        content: message.content,
        createdAt: stableDate(message.createdAt),
        approvalState: message.approvalState,
        sourceCommitHash: message.sourceCommitHash,
        commitHash: message.commitHash,
        requestId: message.requestId,
        userInputRequestId: message.userInputRequestId,
        chatTurnIntentId: message.chatTurnIntentId,
        maxTokensUsed: message.maxTokensUsed,
        model: message.model,
        inferenceSource: message.inferenceSource,
        aiMessagesJson: message.aiMessagesJson,
        usingFreeAgentModeQuota: message.usingFreeAgentModeQuota,
        isCompactionSummary: message.isCompactionSummary,
      }),
    );
  }
  return hash.digest("hex");
}

function readChatMessages(
  database: Database.Database,
  columns: Set<string>,
  chatId: number,
): IterableIterator<MessageRecord> {
  const rows = readProjection(database, "messages", MESSAGE_COLUMNS, columns, "chat", chatId);
  return (function* () {
    for (const row of rows) yield decodeMessage(row);
  })();
}

function messageCount(database: Database.Database, chatId: number): number {
  const result = database
    .prepare('SELECT COUNT(*) AS "count" FROM "messages" WHERE "chat_id" = ?')
    .get(chatId) as { count: number };
  return requireInteger(result.count, "message count");
}

function chatSignature(
  database: Database.Database,
  messageColumns: Set<string>,
  chat: ChatRecord,
  referencePaths: readonly string[],
): string {
  return buildConversationSignature(
    chat,
    readChatMessages(database, messageColumns, chat.id),
    referencePaths,
  );
}

function canonicalPathKey(realPath: string): string {
  const normalized = path.normalize(realPath);
  return process.platform === "win32" ? normalized.toLocaleLowerCase("en-US") : normalized;
}

async function tryRealpath(value: string): Promise<string | null> {
  try {
    return await fs.realpath(value);
  } catch {
    return null;
  }
}

async function sourceAppsRoot(profilePath: string): Promise<string> {
  let rawSettings: unknown;
  try {
    rawSettings = JSON.parse(
      await fs.readFile(path.join(profilePath, "user-settings.json"), "utf8"),
    );
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as NodeJS.ErrnoException).code === "ENOENT"
    ) {
      return path.join(os.homedir(), "dyad-apps");
    }
    invalidArchive("The selected profile settings file could not be read.");
  }
  if (typeof rawSettings !== "object" || rawSettings === null || Array.isArray(rawSettings)) {
    invalidArchive("The selected profile settings file is invalid.");
  }
  const customAppsFolder = (rawSettings as Record<string, unknown>).customAppsFolder;
  if (customAppsFolder === undefined || customAppsFolder === null || customAppsFolder === "") {
    return path.join(os.homedir(), "dyad-apps");
  }
  if (typeof customAppsFolder !== "string") {
    invalidArchive("The selected profile's app folder setting is invalid.");
  }
  return path.resolve(customAppsFolder);
}

function appAbsolutePath(appPath: string, appsRoot: string): string {
  return path.resolve(path.isAbsolute(appPath) ? appPath : path.join(appsRoot, appPath));
}

export async function matchSourceProjects(
  source: Database.Database,
  destinationApps: readonly { id: number; path: string }[],
  sourceProfilePath: string,
  resolveDestinationPath: (appPath: string) => string,
): Promise<{
  matches: MatchedProject[];
  unmatchedProjects: number;
  destinationProjectPaths: Map<number, string>;
}> {
  const sourceAppColumns = tableColumns(source, "apps");
  const appsRoot = await sourceAppsRoot(sourceProfilePath);
  const sourceProjectPaths = new Map<number, string>();
  const sourceAppsByPath = new Map<number, string>();
  for (const raw of readProjection(source, "apps", APP_COLUMNS, sourceAppColumns, "all", undefined)) {
    const sourceApp = decodeApp(raw);
    sourceAppsByPath.set(sourceApp.id, sourceApp.path);
    const resolved = await tryRealpath(appAbsolutePath(sourceApp.path, appsRoot));
    if (resolved) sourceProjectPaths.set(sourceApp.id, resolved);
  }

  const destinationProjectPaths = new Map<number, string>();
  const destinationsByPath = new Map<string, number[]>();
  for (const destinationApp of destinationApps) {
    const resolved = await tryRealpath(resolveDestinationPath(destinationApp.path));
    if (!resolved) continue;
    destinationProjectPaths.set(destinationApp.id, resolved);
    const key = canonicalPathKey(resolved);
    const ids = destinationsByPath.get(key) ?? [];
    ids.push(destinationApp.id);
    destinationsByPath.set(key, ids);
  }

  const matches: MatchedProject[] = [];
  for (const [sourceAppId, resolved] of sourceProjectPaths) {
    const candidates = destinationsByPath.get(canonicalPathKey(resolved));
    if (candidates?.length === 1) {
      matches.push({
        sourceAppId,
        destinationAppId: candidates[0],
        canonicalPath: canonicalPathKey(resolved),
      });
    }
  }
  return {
    matches,
    unmatchedProjects: sourceAppsByPath.size - matches.length,
    destinationProjectPaths,
  };
}

export function summarizeMatchedProjects(
  source: Database.Database,
  matches: readonly MatchedProject[],
  unmatchedProjects = 0,
): ChatHistoryImportSummary {
  const chatColumns = tableColumns(source, "chats");
  tableColumns(source, "messages");
  let chatTotal = 0;
  let messageTotal = 0;
  for (const project of matches) {
    for (const raw of readProjection(source, "chats", CHAT_COLUMNS, chatColumns, "app", project.sourceAppId)) {
      const chat = decodeChat(raw);
      chatTotal += 1;
      messageTotal += messageCount(source, chat.id);
    }
  }
  return { chats: chatTotal, messages: messageTotal, unmatchedProjects };
}

function sourceReferencePaths(
  chat: ChatRecord,
  sourceToDestination: Map<number, number>,
  destinationPaths: Map<number, string>,
): { destinationIds: number[] | null; paths: string[] } {
  if (!chat.referencedAppIds) return { destinationIds: null, paths: [] };
  const destinationIds = [...new Set(
    chat.referencedAppIds.flatMap((sourceId) => {
      const destinationId = sourceToDestination.get(sourceId);
      return destinationId === undefined ? [] : [destinationId];
    }),
  )];
  return {
    destinationIds,
    paths: destinationIds.flatMap((id) => {
      const canonical = destinationPaths.get(id);
      return canonical ? [canonical] : [];
    }),
  };
}

function destinationReferencePaths(
  chat: ChatRecord,
  destinationPaths: Map<number, string>,
): string[] {
  return (chat.referencedAppIds ?? []).flatMap((id) => {
    const canonical = destinationPaths.get(id);
    return canonical ? [canonical] : [];
  });
}

function chatInsertValues(
  chat: ChatRecord,
  destinationAppId: number,
  referenceIds: number[] | null,
) {
  return {
    appId: destinationAppId,
    title: chat.title,
    initialCommitHash: chat.initialCommitHash,
    createdAt: chat.createdAt,
    compactedAt: chat.compactedAt,
    pendingCompaction: false,
    compactionBackupPath: null,
    chatMode: chat.chatMode,
    modelSelection: chat.modelSelection,
    referencedAppIds: referenceIds,
    isFavorite: chat.isFavorite,
    executionBackend: "dyad" as const,
    claudeSessionId: null,
    claudeSessionState: null,
  };
}

function messageInsertValues(message: MessageRecord, destinationChatId: number) {
  return {
    chatId: destinationChatId,
    role: message.role,
    content: message.content,
    approvalState: message.approvalState,
    sourceCommitHash: message.sourceCommitHash,
    commitHash: message.commitHash,
    requestId: message.requestId,
    userInputRequestId: message.userInputRequestId,
    chatTurnIntentId: message.chatTurnIntentId,
    maxTokensUsed: message.maxTokensUsed,
    model: message.model,
    inferenceSource: message.inferenceSource,
    aiMessagesJson: message.aiMessagesJson as typeof messages.$inferInsert.aiMessagesJson,
    usingFreeAgentModeQuota: message.usingFreeAgentModeQuota,
    isCompactionSummary: message.isCompactionSummary,
    createdAt: message.createdAt,
  };
}

export async function mergeChatHistory({
  source,
  destination,
  matches,
  destinationProjectPaths,
  createBackup,
}: {
  source: Database.Database;
  destination: DestinationDb;
  matches: readonly MatchedProject[];
  destinationProjectPaths: Map<number, string>;
  createBackup: () => Promise<void>;
}): Promise<ChatHistoryImportResult> {
  const sourceChatColumns = tableColumns(source, "chats");
  const sourceMessageColumns = tableColumns(source, "messages");
  const destinationClient = destination.$client;
  const destinationChatColumns = tableColumns(destinationClient, "chats");
  const destinationMessageColumns = tableColumns(destinationClient, "messages");
  const sourceToDestination = new Map(
    matches.map(({ sourceAppId, destinationAppId }) => [sourceAppId, destinationAppId]),
  );
  const signaturesByDestinationApp = new Map<number, Set<string>>();

  for (const project of matches) {
    const signatures = new Set<string>();
    const destinationChatRows = readProjection(
      destinationClient,
      "chats",
      CHAT_COLUMNS,
      destinationChatColumns,
      "app",
      project.destinationAppId,
    );
    for (const raw of destinationChatRows) {
      const chat = decodeChat(raw);
      signatures.add(
        chatSignature(
          destinationClient,
          destinationMessageColumns,
          chat,
          destinationReferencePaths(chat, destinationProjectPaths),
        ),
      );
    }
    signaturesByDestinationApp.set(project.destinationAppId, signatures);
  }

  const pending: {
    sourceChatId: number;
    destinationAppId: number;
    chat: ChatRecord;
    destinationReferences: number[] | null;
  }[] = [];
  let skippedDuplicateChats = 0;
  for (const project of matches) {
    const chatsForProject = readProjection(
      source,
      "chats",
      CHAT_COLUMNS,
      sourceChatColumns,
      "app",
      project.sourceAppId,
    );
    const signatures = signaturesByDestinationApp.get(project.destinationAppId)!;
    for (const raw of chatsForProject) {
      const chat = decodeChat(raw);
      const references = sourceReferencePaths(
        chat,
        sourceToDestination,
        destinationProjectPaths,
      );
      const signature = chatSignature(
        source,
        sourceMessageColumns,
        chat,
        references.paths,
      );
      if (signatures.has(signature)) {
        skippedDuplicateChats += 1;
        continue;
      }
      signatures.add(signature);
      pending.push({
        sourceChatId: chat.id,
        destinationAppId: project.destinationAppId,
        chat,
        destinationReferences: references.destinationIds,
      });
    }
  }

  if (pending.length === 0) {
    return {
      importedChats: 0,
      importedMessages: 0,
      skippedUnmatchedProjects: 0,
      skippedDuplicateChats,
    };
  }

  await createBackup();
  let importedMessages = 0;
  destination.transaction((transaction) => {
    for (const item of pending) {
      const insertedChat = transaction
        .insert(chats)
        .values(
          chatInsertValues(
            item.chat,
            item.destinationAppId,
            item.destinationReferences,
          ),
        )
        .returning({ id: chats.id })
        .get();
      for (const message of readChatMessages(
        source,
        sourceMessageColumns,
        item.sourceChatId,
      )) {
        if (message.chatId !== item.sourceChatId) {
          invalidArchive("The selected database contains mismatched chat messages.");
        }
        transaction.insert(messages).values(messageInsertValues(message, insertedChat.id)).run();
        importedMessages += 1;
      }
    }
  });

  return {
    importedChats: pending.length,
    importedMessages,
    skippedUnmatchedProjects: 0,
    skippedDuplicateChats,
  };
}

export function openReadOnlyHistoryDatabase(databasePath: string): Database.Database {
  const database = new Database(databasePath, {
    readonly: true,
    fileMustExist: true,
    timeout: 10000,
  });
  try {
    database.pragma("query_only = ON");
    database.exec("BEGIN");
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

export function getDefaultInstalledProfileDatabasePath(appDataPath: string): string {
  return path.join(appDataPath, "dyad", "sqlite.db");
}

export async function sameDatabaseFile(left: string, right: string): Promise<boolean> {
  const [leftReal, rightReal] = await Promise.all([fs.realpath(left), fs.realpath(right)]);
  if (canonicalPathKey(leftReal) === canonicalPathKey(rightReal)) return true;
  const [leftStat, rightStat] = await Promise.all([fs.stat(leftReal), fs.stat(rightReal)]);
  return leftStat.dev === rightStat.dev && leftStat.ino === rightStat.ino;
}

export function resolveImportProfilePath(databasePath: string): string {
  return path.dirname(databasePath);
}

export async function currentDestinationApps(
  destination: DestinationDb,
): Promise<{ id: number; path: string }[]> {
  return destination.query.apps.findMany({ columns: { id: true, path: true } });
}

export function matchedDestinationIds(matches: readonly MatchedProject[]): number[] {
  return [...new Set(matches.map(({ destinationAppId }) => destinationAppId))].sort(
    (left, right) => left - right,
  );
}

export function areProjectMatchesEqual(
  left: readonly MatchedProject[],
  right: readonly MatchedProject[],
): boolean {
  const key = (matches: readonly MatchedProject[]) =>
    [...matches]
      .map(({ sourceAppId, destinationAppId, canonicalPath }) =>
        `${sourceAppId}:${destinationAppId}:${canonicalPath}`,
      )
      .sort()
      .join("\n");
  return key(left) === key(right);
}
