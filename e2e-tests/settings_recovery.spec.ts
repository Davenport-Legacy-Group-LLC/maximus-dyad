import { expect } from "@playwright/test";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import * as eph from "electron-playwright-helpers";
import { test, Timeout } from "./helpers/test_helper";

test("connects GitHub from Settings with the main-owned device flow", async ({ po }) => {
  await po.setUp();
  await po.navigation.goToSettingsTab();
  const integration = po.page.getByTestId("github-integration");
  await integration.getByRole("button", { name: "Connect to GitHub" }).click();
  await expect(integration.getByText("FAKE-CODE")).toBeVisible({ timeout: Timeout.MEDIUM });
  await expect(integration.getByRole("button", { name: "Disconnect from GitHub" })).toBeVisible({ timeout: Timeout.EXTRA_LONG });
});

test("imports archived chats while preserving current conversations and skipping unchanged repeats", async ({ po }) => {
  await po.setUp({ autoApprove: true });
  await po.importApp("minimal");
  await po.sendPrompt("[dump] Current conversation kept");
  await po.chatActions.waitForChatCompletion();
  const projectPath = await po.appManagement.getCurrentAppPath();
  const currentChatId = Number(new URL(po.page.url()).searchParams.get("id"));
  const before = await po.page.evaluate(async (chatId) =>
    (window as any).electron.ipcRenderer.invoke("get-chat", chatId), currentChatId);
  const archiveDirectory = path.join(po.userDataDir, "history-source");
  const archivePath = path.join(archiveDirectory, "sqlite.db");

  // Construct an external, synthetic old-profile input with Electron's SQLite
  // binding. Current-profile feature data above is created through the app UI.
  await po.electronApp.evaluate(({ app }, input) => {
    const fs = process.getBuiltinModule("fs");
    const path = process.getBuiltinModule("path");
    const { createRequire } = process.getBuiltinModule("module");
    const require = createRequire(path.join(app.getAppPath(), "package.json"));
    const Database = require("better-sqlite3");
    fs.mkdirSync(input.archiveDirectory, { recursive: true });
    const database = new Database(input.archivePath);
    try {
      database.exec(`
        CREATE TABLE apps (id INTEGER PRIMARY KEY, path TEXT NOT NULL);
        CREATE TABLE chats (id INTEGER PRIMARY KEY, app_id INTEGER NOT NULL, title TEXT, created_at INTEGER NOT NULL);
        CREATE TABLE messages (id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL);
      `);
      database.prepare("INSERT INTO apps (id, path) VALUES (?, ?)").run(101, input.projectPath);
      database.prepare("INSERT INTO chats (id, app_id, title, created_at) VALUES (?, ?, ?, ?)").run(900, 101, "Recovered Dyad conversation", 1700000000);
      const insert = database.prepare("INSERT INTO messages (id, chat_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)");
      insert.run(22, 900, "assistant", "Archived answer preserved", 1700000002);
      insert.run(11, 900, "user", "Archived question preserved", 1700000001);
    } finally {
      database.close();
    }
  }, { archiveDirectory, archivePath, projectPath });
  const archiveHash = () => crypto.createHash("sha256").update(fs.readFileSync(archivePath)).digest("hex");
  const sourceHash = archiveHash();
  await eph.stubDialog(po.electronApp, "showOpenDialog", { filePaths: [archivePath] });
  await eph.stubDialog(po.electronApp, "showMessageBox", { response: 0 });
  await po.navigation.goToSettingsTab();
  const importButton = po.page.getByTestId("import-chat-history-button");
  await importButton.click();
  await expect(po.page.getByText(/Imported 1 chats and 2 messages\./)).toBeVisible({ timeout: Timeout.EXTRA_LONG });

  const recovered = await po.page.evaluate(async (appId) => {
    const chats = await (window as any).electron.ipcRenderer.invoke("get-chats", appId);
    return chats.find((chat: { title: string }) => chat.title === "Recovered Dyad conversation");
  }, before.appId);
  expect(recovered).toBeTruthy();
  const [after, imported] = await po.page.evaluate(async ({ currentChatId, recoveredId }) =>
    Promise.all([
      (window as any).electron.ipcRenderer.invoke("get-chat", currentChatId),
      (window as any).electron.ipcRenderer.invoke("get-chat", recoveredId),
    ]), { currentChatId, recoveredId: recovered.id });
  expect(after).toEqual(before);
  expect(imported.messages.map((message: { content: string }) => message.content)).toEqual([
    "Archived question preserved", "Archived answer preserved",
  ]);
  expect(archiveHash()).toBe(sourceHash);
  expect(fs.readdirSync(path.join(po.userDataDir, "backups")).some(name => name.startsWith("chat-history-import-"))).toBe(true);

  await importButton.click();
  await expect(po.page.getByText(/Imported 0 chats and 0 messages\. Skipped 1 unchanged chats/)).toBeVisible({ timeout: Timeout.EXTRA_LONG });
  await po.navigation.goToChatTab();
  await po.page.getByRole("link", { name: "Apps" }).hover();
  await po.page.getByTestId(`chat-list-item-${recovered.id}`).click();
  await expect(po.page.getByText("Archived answer preserved", { exact: true })).toBeVisible({ timeout: Timeout.MEDIUM });
});

test("keeps a linked GitHub repo available through account disconnect and reconnect", async ({ po }) => {
  await po.setUp();
  await po.sendPrompt("tc=basic");
  await po.previewPanel.expectPreviewIframeIsVisible(Timeout.EXTRA_LONG);
  await po.appManagement.getTitleBarAppNameButton().click();

  await po.githubConnector.connect();
  await expect(po.githubConnector.getSetupRepo()).toContainText(
    "Set up your GitHub repo",
    { timeout: Timeout.MEDIUM },
  );
  await expect(
    po.page.getByRole("button", { name: "Connect to GitHub" }),
  ).toBeHidden();
  const repoName = `settings-recovery-${Date.now()}`;
  await po.githubConnector.createRepo(repoName);
  await expect(po.page.getByTestId("github-connected-repo")).toContainText(
    `testuser/${repoName}`,
  );

  await po.navigation.goToSettingsTab();
  const integration = po.page.getByTestId("github-integration");
  await integration.getByRole("button", { name: "Disconnect from GitHub" }).click();
  await expect(
    integration.getByRole("button", { name: "Connect to GitHub" }),
  ).toBeVisible({ timeout: Timeout.MEDIUM });

  await po.navigation.goToChatTab();
  await po.appManagement.getTitleBarAppNameButton().click();
  await expect(po.page.getByText("Reconnect your GitHub account")).toBeVisible();
  await expect(
    po.page.getByRole("button", { name: "Connect to GitHub" }),
  ).toBeVisible();
  await po.page.getByTestId("collaborators-header").click();
  await expect(po.page.getByTestId("collaborators-signed-out")).toHaveText(
    "Connect your GitHub account above to view and manage collaborators.",
  );
  await expect(
    po.page
      .locator("[data-sonner-toast]")
      .filter({ hasText: "Not authenticated with GitHub." }),
  ).toHaveCount(0);

  await po.githubConnector.connect();
  await expect(
    po.page.getByRole("button", { name: "Connect to GitHub" }),
  ).toBeHidden({ timeout: Timeout.EXTRA_LONG });
  await expect(po.page.getByTestId("github-connected-repo")).toContainText(
    `testuser/${repoName}`,
  );
  await expect(po.page.getByTestId("collaborator-invite-input")).toBeVisible({
    timeout: Timeout.MEDIUM,
  });
});
