export type AgentToolPresentationKey =
  | "add_dependency"
  | "execute_sql"
  | "web_search"
  | "web_crawl"
  | "reinstall_and_restart_app"
  | "run_shell"
  | "write_file"
  | "search_replace"
  | "read_file"
  | "list_files"
  | "delete_file"
  | "rename_file"
  | "copy_file"
  | "run_type_checks"
  | "run_build"
  | "run_tests"
  | "restart_app";

type AgentToolPresentationTranslationKey =
  `agentPermissions.actions.${AgentToolPresentationKey}.${"label" | "summary"}`;

const KNOWN_ACTIONS = new Set<AgentToolPresentationKey>([
  "add_dependency",
  "execute_sql",
  "web_search",
  "web_crawl",
  "reinstall_and_restart_app",
  "run_shell",
  "write_file",
  "search_replace",
  "read_file",
  "list_files",
  "delete_file",
  "rename_file",
  "copy_file",
  "run_type_checks",
  "run_build",
  "run_tests",
  "restart_app",
]);

export function getAgentToolPresentation(
  toolName: string,
  translate: (key: AgentToolPresentationTranslationKey) => string,
  isExternal = false,
) {
  if (isExternal) {
    return { label: toolName };
  }

  const action = toolName as AgentToolPresentationKey;
  if (KNOWN_ACTIONS.has(action)) {
    return {
      label: translate(`agentPermissions.actions.${action}.label`),
      summary: translate(`agentPermissions.actions.${action}.summary`),
    };
  }

  return { label: toolName.replaceAll("_", " ") };
}
