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
  translate: (key: string) => string,
  isExternal = false,
) {
  if (isExternal) {
    return { label: toolName };
  }

  const labelKey = `agentPermissions.actions.${toolName}.label`;
  if (KNOWN_ACTIONS.has(toolName as AgentToolPresentationKey)) {
    return {
      label: translate(labelKey),
      summary: translate(`agentPermissions.actions.${toolName}.summary`),
    };
  }

  return { label: toolName.replaceAll("_", " ") };
}
