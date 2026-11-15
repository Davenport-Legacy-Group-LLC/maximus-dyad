import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import settings from "@/i18n/locales/en/settings.json";
import { AgentToolsSettings } from "./AgentToolsSettings";
import { getAgentToolPresentation } from "@/lib/agentToolPresentation";

const { setConsent } = vi.hoisted(() => ({ setConsent: vi.fn() }));

vi.mock("@/hooks/useAgentTools", () => ({
  useAgentTools: () => ({
    tools: [
      {
        name: "write_file",
        description: "Writes the requested content to a file in the current project.",
        isAllowedByDefault: false,
        consent: "ask",
      },
      {
        name: "read_file",
        description: "Reads a project file.",
        isAllowedByDefault: true,
        consent: "always",
      },
    ],
    isLoading: false,
    setConsent,
  }),
}));

vi.mock("react-i18next", async () => {
  const locale = (await import("@/i18n/locales/en/settings.json")).default;
  const lookup = (key: string) =>
    key.split(".").reduce((value: any, part) => value?.[part], locale as any);
  const translate = (key: string, options?: Record<string, string | number>) => {
    const value = lookup(key);
    if (typeof value !== "string") return key;
    return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
      String(options?.[name] ?? `{{${name}}}`),
    );
  };
  return { useTranslation: () => ({ t: translate }) };
});

beforeEach(() => setConsent.mockClear());

describe("AgentToolsSettings", () => {
  it("shows friendly settings, expandable original details, and keeps the raw consent key", async () => {
    const user = userEvent.setup();
    render(<AgentToolsSettings />);

    expect(screen.getByText("Write a file")).toBeTruthy();
    expect(screen.getByText("Creates or writes a project file.")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Default allowed tools (1)" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    expect(screen.queryByText("read_file")).toBeNull();
    expect(setConsent).not.toHaveBeenCalled();

    const disclosure = screen.getAllByRole("button", { name: "Technical details" })[0];
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("write_file")).toBeNull();
    expect(
      screen.queryByText(
        "Writes the requested content to a file in the current project.",
      ),
    ).toBeNull();
    await user.click(disclosure);
    expect(screen.getByText("write_file")).toBeVisible();
    expect(
      screen.getByText(
        "Writes the requested content to a file in the current project.",
      ),
    ).toBeVisible();
    await user.click(disclosure);
    expect(screen.queryByText("write_file")).toBeNull();
    expect(
      screen.queryByText(
        "Writes the requested content to a file in the current project.",
      ),
    ).toBeNull();

    const selector = screen.getByRole("combobox", { name: "Permission for Write a file" });
    await user.click(selector);
    await user.click(screen.getByRole("option", { name: "Always allow" }));
    expect(setConsent).toHaveBeenCalledWith({ toolName: "write_file", consent: "always" });

    const autoApprovedDisclosure = screen.getByRole("button", {
      name: "Default allowed tools (1)",
    });
    expect(screen.queryByText("Read a file")).toBeNull();
    await user.click(autoApprovedDisclosure);
    expect(screen.getByText("Read a file")).toBeVisible();
    expect(screen.getByTestId("agent-permission-read_file")).toBeVisible();
    await user.click(autoApprovedDisclosure);
    expect(screen.queryByText("Read a file")).toBeNull();
    expect(screen.queryByTestId("agent-permission-read_file")).toBeNull();
  });

  it("uses exact plugin names and readable fallback labels without inventing summaries", () => {
    const translate = (key: string) => {
      const value = key.split(".").reduce((current: any, part) => current?.[part], settings as any);
      return typeof value === "string" ? value : key;
    };
    expect(getAgentToolPresentation("add_dependency", translate)).toEqual({
      label: "Install packages",
      summary:
        "Downloads third-party code and may run package install scripts.",
    });
    expect(getAgentToolPresentation("unknown_builtin_action", translate)).toEqual({
      label: "unknown builtin action",
    });
    expect(getAgentToolPresentation("execute_sql", translate, true)).toEqual({
      label: "execute_sql",
    });
  });
});

it("does not write a consent when the selector is dismissed", async () => {
  const user = userEvent.setup();
  render(<AgentToolsSettings />);
  const combobox = screen.getByRole("combobox", { name: "Permission for Write a file" });
  await user.click(combobox);
  await user.keyboard("{Escape}");
  expect(setConsent).not.toHaveBeenCalled();
});
