import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AgentConsentBanner } from "./AgentConsentBanner";

vi.mock("react-i18next", async () => {
  const [settingsModule, chatModule] = await Promise.all([
    import("@/i18n/locales/en/settings.json"),
    import("@/i18n/locales/en/chat.json"),
  ]);
  const lookup = (source: unknown, key: string) =>
    key.split(".").reduce((value: any, part) => value?.[part], source as any);
  return {
    useTranslation: (namespace: "chat" | "settings") => ({
      t: (key: string, options?: Record<string, string | number>) => {
        const source = namespace === "settings" ? settingsModule.default : chatModule.default;
        const value = lookup(source, key);
        if (typeof value !== "string") return key;
        return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
          String(options?.[name] ?? `{{${name}}}`),
        );
      },
    }),
  };
});

describe("AgentConsentBanner", () => {
  it("shows a plain-English action and summary while preserving input, technical identity, and decisions", () => {
    const onDecision = vi.fn();
    render(
      <AgentConsentBanner
        consent={{
          kind: "agent",
          requestId: "request",
          chatId: 1,
          toolName: "execute_sql",
          toolDescription: "Execute SQL against the selected database.",
          inputPreview: "DELETE FROM users WHERE id = 1;",
          metadata: { sqlMutatesSchema: false, sqlDeletesData: true },
        }}
        onDecision={onDecision}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText("Run a database query")).toBeVisible();
    expect(screen.getByText("Runs SQL that may change stored data or the database schema.")).toBeVisible();
    expect(screen.getByText("DELETE FROM users WHERE id = 1;")).toBeVisible();
    expect(screen.getByText("Destructive data change")).toBeVisible();

    const details = screen.getByRole("button", { name: "Technical details" });
    expect(details.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("execute_sql")).toBeNull();
    expect(screen.queryByText("Execute SQL against the selected database.")).toBeNull();
    fireEvent.click(details);
    expect(screen.getByText("execute_sql")).toBeVisible();
    expect(screen.getByText("Execute SQL against the selected database.")).toBeVisible();
    fireEvent.click(details);
    expect(screen.queryByText("execute_sql")).toBeNull();
    expect(screen.queryByText("Execute SQL against the selected database.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    fireEvent.click(screen.getByRole("button", { name: "Always allow" }));
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(onDecision.mock.calls).toEqual([
      ["accept-once"],
      ["accept-always"],
      ["decline"],
    ]);
  });

  it("keeps an MCP name collision exact and does not apply a built-in summary", () => {
    render(
      <AgentConsentBanner
        consent={{
          kind: "mcp",
          requestId: "request",
          chatId: 1,
          toolName: "execute_sql",
          toolDescription: "Plugin-specific SQL export operation.",
          serverName: "custom-plugin",
          inputPreview: "SELECT secret FROM records;",
        }}
        onDecision={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText("execute_sql", { exact: true })).toBeVisible();
    expect(screen.getByText("custom-plugin")).toBeVisible();
    expect(screen.queryByText("Run a database query", { exact: true })).toBeNull();
    expect(screen.queryByText("Plugin-specific SQL export operation.")).toBeNull();
    expect(screen.queryByText("Runs SQL that may change stored data or the database schema.")).toBeNull();
    expect(screen.getByText("SELECT secret FROM records;")).toBeVisible();
    const details = screen.getByRole("button", { name: "Technical details" });
    fireEvent.click(details);
    expect(screen.getAllByText("execute_sql", { exact: true })).toHaveLength(2);
    expect(screen.getByText("Plugin-specific SQL export operation.")).toBeVisible();
    fireEvent.click(details);
    expect(screen.getAllByText("execute_sql", { exact: true })).toHaveLength(1);
    expect(screen.queryByText("Plugin-specific SQL export operation.")).toBeNull();
  });

  it("attributes Implementer consent to the child task", () => {
    render(
      <AgentConsentBanner
        consent={{
          kind: "agent",
          requestId: "request",
          chatId: 1,
          toolName: "write_file",
          subagent: {
            threadId: "thread-1",
            persona: "implementer",
            taskName: "Update auth flow",
          },
        }}
        onDecision={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText(/Requested by implementer/)).toBeTruthy();
    expect(screen.getByText("Update auth flow")).toBeTruthy();
  });

  it("keeps schema and destructive data warnings visible", () => {
    const { rerender } = render(
      <AgentConsentBanner
        consent={{
          kind: "agent",
          requestId: "request",
          chatId: 1,
          toolName: "execute_sql",
          inputPreview: "CREATE TABLE users (id bigint);",
          metadata: { sqlMutatesSchema: true },
        }}
        onDecision={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText("Changes database schema")).toBeVisible();
    expect(screen.getByText("CREATE TABLE users (id bigint);")).toBeVisible();

    rerender(
      <AgentConsentBanner
        consent={{
          kind: "agent",
          requestId: "request",
          chatId: 1,
          toolName: "execute_sql",
          inputPreview: "DELETE FROM users WHERE id = 1;",
          metadata: { sqlMutatesSchema: false, sqlDeletesData: true },
        }}
        onDecision={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText("Destructive data change")).toBeVisible();
    expect(screen.getByText("DELETE FROM users WHERE id = 1;")).toBeVisible();
  });

  it("shows the server identity and classifier reason for an MCP consent", () => {
    render(
      <AgentConsentBanner
        consent={{
          kind: "mcp",
          requestId: "request",
          chatId: 1,
          toolName: "send_email",
          serverName: "email-server",
          classifierReason: "Sends an email to an external address.",
        }}
        onDecision={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText("email-server")).toBeTruthy();
    expect(screen.getByText(/Sends an email to an external address/)).toBeTruthy();
  });

  it("shows the reviewing spinner and live buttons while the classifier is pending", () => {
    render(
      <AgentConsentBanner
        consent={{
          kind: "mcp",
          requestId: "request",
          chatId: 1,
          toolName: "calculator_add",
          serverName: "calc-server",
          classifierPending: true,
        }}
        onDecision={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText(/reviewing this request/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Allow once" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Decline" })).toBeTruthy();
  });

  it("does not offer persistent approval when allowAlways is false", () => {
    render(
      <AgentConsentBanner
        consent={{
          kind: "agent",
          requestId: "scoped",
          chatId: 1,
          toolName: "Claude Code: Edit",
          allowAlways: false,
        }}
        onDecision={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Always allow" })).toBeNull();
    expect(screen.getByRole("button", { name: "Allow once" })).toBeTruthy();
  });

  it("offers only Retry review for a failed shell safety review", () => {
    render(
      <AgentConsentBanner
        consent={{
          kind: "agent",
          requestId: "retry",
          chatId: 1,
          toolName: "run_shell",
          allowAlways: false,
          confirmation: "shell-review-retry",
          toolDescription: "Safety review timed out. Retry runs the check again.",
          inputPreview: "Bash: gcloud logging read severity=ERROR --limit=50",
        }}
        onDecision={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText(/Retry safety review for/)).toBeVisible();
    expect(screen.getByText("Run a command", { exact: true })).toBeVisible();
    expect(screen.getByRole("button", { name: "Retry review" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Always allow" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();
    expect(screen.getByText("Safety review timed out. Retry runs the check again.")).toBeVisible();
    expect(screen.getByText("Safety review unavailable")).toBeVisible();
    expect(screen.getByText("Bash: gcloud logging read severity=ERROR --limit=50")).toBeVisible();
    expect(
      screen.getByText(
        "Runs a command on your computer. Each command requires an independent safety review.",
      ),
    ).toBeVisible();
  });
});
