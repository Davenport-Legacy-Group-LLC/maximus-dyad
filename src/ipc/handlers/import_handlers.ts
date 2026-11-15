import { initialChatExecution } from "@/ipc/utils/chat_execution_selection";
import {
  app,
  BrowserWindow,
  dialog,
  type OpenDialogOptions,
} from "electron";
import fs from "fs/promises";
import path from "path";
import crypto from "node:crypto";
import { createLoggedHandler } from "./safe_handle";
import { createTypedHandler } from "./base";
import { importContracts } from "@/ipc/types/import";
import { getDatabasePath, getDb } from "@/db";
import { getUserDataPath, getDyadAppPath } from "../../paths/paths";
import { appOperationCoordinator } from "../services/app_operation_coordinator";
import { withLock } from "../utils/lock_utils";
import {
  areProjectMatchesEqual,
  currentDestinationApps,
  getDefaultInstalledProfileDatabasePath,
  matchedDestinationIds,
  matchSourceProjects,
  mergeChatHistory,
  openReadOnlyHistoryDatabase,
  resolveImportProfilePath,
  sameDatabaseFile,
  summarizeMatchedProjects,
} from "../services/chat_history_import_service";
import log from "electron-log";
import { isAppLocationAccessible } from "../../paths/paths";
import { apps } from "@/db/schema";
import { db } from "@/db";
import { chats } from "@/db/schema";
import { eq } from "drizzle-orm";

import { ImportAppParams, ImportAppResult } from "@/ipc/types";
import { copyDirectoryRecursive } from "../utils/file_utils";
import { gitService } from "../services/git_service";
import { DyadError, DyadErrorKind } from "@/errors/dyad_error";
import { getInitialChatModeForNewChat } from "./chat_mode_resolution";
import {
  sanitizeAppDisplayName,
  slugifyAppFolderName,
} from "@/shared/app_names";
import { resolveUniqueFolderName } from "../utils/app_name_resolution";
import { queryInvalidationBus } from "@/window_infrastructure/main/query_invalidation_bus";

const logger = log.scope("import-handlers");
const handle = createLoggedHandler(logger);

async function withChatHistoryAppLocks<Result>(
  appIds: readonly number[],
  index: number,
  operation: () => Promise<Result>,
): Promise<Result> {
  const appId = appIds[index];
  if (appId === undefined) return operation();
  return appOperationCoordinator.run(
    {
      appId,
      operation: "import-chat-history",
      resources: [
        { resource: "app-path", mode: "read" },
        { resource: "chat-membership", mode: "write" },
        { resource: "chat-content", mode: "read" },
      ],
    },
    () => withChatHistoryAppLocks(appIds, index + 1, operation),
  );
}

export function registerImportHandlers() {
  // Handler for selecting an app folder
  handle("select-app-folder", async () => {
    const result = await dialog.showOpenDialog({
      properties: ["openDirectory"],
      title: "Select App Folder to Import",
    });

    if (result.canceled) {
      return { path: null, name: null };
    }

    const selectedPath = result.filePaths[0];
    const folderName = path.basename(selectedPath);

    return { path: selectedPath, name: folderName };
  });

  // Handler for checking if AI_RULES.md exists
  handle("check-ai-rules", async (_, { path: appPath }: { path: string }) => {
    try {
      await fs.access(path.join(appPath, "AI_RULES.md"));
      return { exists: true };
    } catch {
      return { exists: false };
    }
  });

  // Handler for checking if an app name is already taken. Only the display
  // name can hard-conflict — folder names are derived slugs that auto-suffix
  // past filesystem collisions.
  handle("check-app-name", async (_, { appName }: { appName: string }) => {
    const existingApp = await db.query.apps.findFirst({
      where: eq(apps.name, sanitizeAppDisplayName(appName)),
    });

    return { exists: !!existingApp };
  });

  // Handler for importing an app
  handle(
    "import-app",
    async (
      event,
      {
        path: sourcePath,
        installCommand,
        startCommand,
        skipCopy,
        ...params
      }: ImportAppParams,
    ): Promise<ImportAppResult> => {
      const appName = sanitizeAppDisplayName(params.appName);
      // Validate the source path exists
      try {
        await fs.access(sourcePath);
      } catch {
        throw new DyadError(
          "Source folder does not exist",
          DyadErrorKind.NotFound,
        );
      }

      // The display name conflicting is a hard error (the import dialog
      // pre-checks it); folder collisions auto-resolve with a suffix.
      const existingApp = await db.query.apps.findFirst({
        where: eq(apps.name, appName),
      });
      if (existingApp) {
        throw new DyadError(
          "An app with this name already exists",
          DyadErrorKind.Conflict,
        );
      }

      // Determine the app path based on skipCopy
      let folderName: string | null = null;
      if (!skipCopy) {
        folderName = await resolveUniqueFolderName(
          slugifyAppFolderName(appName),
        );
      }
      const appPath = skipCopy ? sourcePath : getDyadAppPath(folderName!);

      if (!skipCopy) {
        if (!isAppLocationAccessible(appPath)) {
          throw new Error(
            `The path ${appPath} is inaccessible. Please check your custom apps folder setting.`,
          );
        }

        // Copy the app folder to the Dyad apps directory.
        // Why not use fs.cp? Because we want stable ordering for
        // tests.
        await copyDirectoryRecursive(sourcePath, appPath);
      }

      const isGitRepo = await fs
        .access(path.join(appPath, ".git"))
        .then(() => true)
        .catch(() => false);
      if (!isGitRepo) {
        // Initialize git repo and create first commit
        await gitService.initRepoWithInitialCommit({ path: appPath });
      }

      // Create a new app
      // Store the full absolute path when skipCopy is true, otherwise store
      // the derived folder name.
      // Imported apps don't need an app blueprint — the schema default (false) is correct.
      const [app] = await db
        .insert(apps)
        .values({
          name: appName,
          path: skipCopy ? sourcePath : folderName!,
          installCommand: installCommand ?? null,
          startCommand: startCommand ?? null,
        })
        .returning();

      const initialChatMode = await getInitialChatModeForNewChat();

      // Create an initial chat for this app
      const [chat] = await db
        .insert(chats)
        .values({
          appId: app.id,
          chatMode: initialChatMode,
          ...(await initialChatExecution()),
        })
        .returning();
      queryInvalidationBus.publish([{ family: "apps" }, { family: "chats" }], {
        originEndpoint: event.sender,
      });
      return { appId: app.id, chatId: chat.id };
    },
  );

  createTypedHandler(importContracts.importChatHistory, async (event) =>
    withLock("chat-history-import", async () => {
      const owner = BrowserWindow.fromWebContents(event.sender);
      const pickerOptions: OpenDialogOptions = {
        title: "Select an older Dyad SQLite database",
        defaultPath: getDefaultInstalledProfileDatabasePath(
          app.getPath("appData"),
        ),
        properties: ["openFile"],
        filters: [{ name: "SQLite database", extensions: ["db"] }],
      };
      const selection = owner
        ? await dialog.showOpenDialog(owner, pickerOptions)
        : await dialog.showOpenDialog(pickerOptions);
      if (selection.canceled || !selection.filePaths[0]) return null;

      const sourcePath = selection.filePaths[0];
      const selectedStats = await fs.stat(sourcePath);
      if (!selectedStats.isFile()) {
        throw new DyadError(
          "Select a Dyad SQLite database file.",
          DyadErrorKind.Validation,
        );
      }
      if (await sameDatabaseFile(sourcePath, getDatabasePath())) {
        throw new DyadError(
          "The selected database is already in use by this Dyad profile.",
          DyadErrorKind.Validation,
        );
      }

      const source = openReadOnlyHistoryDatabase(sourcePath);
      try {
        const profilePath = resolveImportProfilePath(sourcePath);
        const sourceProjects = await matchSourceProjects(
          source,
          await currentDestinationApps(db),
          profilePath,
          getDyadAppPath,
        );
        const countSummary = summarizeMatchedProjects(
          source,
          sourceProjects.matches,
        );
        const ownerMessage = {
          type: "warning" as const,
          title: "Import chat history?",
          message: `This will merge ${countSummary.chats} main chats and ${countSummary.messages} messages for projects already registered in this Dyad profile. ${sourceProjects.unmatchedProjects} unmatched projects will be skipped.`,
          detail:
            "Existing conversations and the selected source database will not be replaced or changed. Secondary-agent threads and attachment files are not included.",
          buttons: ["Import chat history", "Cancel"],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        };
        const confirmation = owner
          ? await dialog.showMessageBox(owner, ownerMessage)
          : await dialog.showMessageBox(ownerMessage);
        if (confirmation.response !== 0) return null;

        const appIds = matchedDestinationIds(sourceProjects.matches);
        const imported = await withChatHistoryAppLocks(
          appIds,
          0,
          async () => {
            const refreshed = await matchSourceProjects(
              source,
              await currentDestinationApps(db),
              profilePath,
              getDyadAppPath,
            );
            if (!areProjectMatchesEqual(sourceProjects.matches, refreshed.matches)) {
              throw new DyadError(
                "Project locations changed while chat history import was being confirmed. Try again.",
                DyadErrorKind.Conflict,
              );
            }
            return mergeChatHistory({
              source,
              destination: getDb(),
              matches: refreshed.matches,
              destinationProjectPaths: refreshed.destinationProjectPaths,
              createBackup: async () => {
                const backupDirectory = path.join(
                  getUserDataPath(),
                  "backups",
                );
                await fs.mkdir(backupDirectory, { recursive: true });
                const backupPath = path.join(
                  backupDirectory,
                  `chat-history-import-${Date.now()}-${crypto.randomUUID()}.sqlite.db`,
                );
                await db.$client.backup(backupPath);
              },
            });
          },
        );
        return {
          ...imported,
          skippedUnmatchedProjects: sourceProjects.unmatchedProjects,
        };
      } finally {
        try {
          source.exec("ROLLBACK");
        } catch {
          // The read transaction may already have ended after a database error.
        }
        source.close();
      }
    }),
  );

  logger.debug("Registered import IPC handlers");
}
