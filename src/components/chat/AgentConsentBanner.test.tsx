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

    expect(screen.getByText("Run a database query")).toBeTruthy();
    expect(screen.getByText("Runs SQL that may change stored data or the database schema.")).toBeTruthy();
    expect(screen.getByText("DELETE FROM users WHERE id = 1;")).toBeTruthy();
    expect(screen.getByText("Destructive data change")).toBeTruthy();

    const details = screen.getByRole("button", { name: "Technical details" });
    expect(details.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(details);
    expect(screen.getByText("execute_sql")).toBeTruthy();
    expect(screen.getByText("Execute SQL against the selected database.")).toBeTruthy();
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

    expect(screen.getByText("execute_sql")).toBeTruthy();
    expect(screen.getByText("custom-plugin")).toBeTruthy();
    expect(screen.queryByText("Runs SQL that may change stored data or the database schema.")).toBeNull();
    expect(screen.getByText("SELECT secret FROM records;")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Technical details" }));
    expect(screen.getByText("Plugin-specific SQL export operation.")).toBeTruthy();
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
    expect(screen.getByText("Changes database schema")).toBeTruthy();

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
    expect(screen.getByText("Destructive data change")).toBeTruthy();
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
    const { container } = render(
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
    expect(screen.getByRole("button", { name: "Retry review" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Always allow" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();
    expect(container.textContent).toContain("Safety review timed out");
    expect(container.textContent).toContain("Safety review unavailable");
    expect(container.textContent).toContain("Bash: gcloud logging read severity=ERROR --limit=50");
    expect(container.textContent).toContain("Runs a command; independent safety review may still apply.");
  });
});
