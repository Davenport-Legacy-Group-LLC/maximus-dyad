import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  flowState: {
    status: "disconnected",
    revision: 0,
  } as Record<string, unknown>,
  invalidateQueries: vi.fn().mockResolvedValue(undefined),
  acknowledgeConnectionFlow: vi.fn().mockResolvedValue(undefined),
  showSuccess: vi.fn(),
  showError: vi.fn(),
}));

vi.mock("@/hooks/useSettings", () => ({
  useSettings: () => ({
    settings: state.settings,
    updateSettings: vi.fn(),
  }),
}));
vi.mock("@/hooks/useConnectionFlow", () => ({
  useConnectionFlow: () => ({
    flowState: state.flowState,
    isFlowActive: ["starting", "awaiting-return", "exchanging-token"].includes(
      String(state.flowState.status),
    ),
  }),
  acknowledgeConnectionFlow: state.acknowledgeConnectionFlow,
  cancelConnectionFlow: vi.fn(),
  startConnectionFlow: vi.fn(),
}));
vi.mock("@/lib/toast", () => ({
  showSuccess: state.showSuccess,
  showError: state.showError,
}));
vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    useQueryClient: () => ({ invalidateQueries: state.invalidateQueries }),
    useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  };
});

const { GitHubIntegration } = await import("./GitHubIntegration");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("GitHub Settings integration", () => {
  it("offers Connect when the saved token is missing", () => {
    state.settings = {};
    state.flowState = { status: "disconnected", revision: 0 };

    render(<GitHubIntegration />);

    expect(screen.getByText("GitHub Integration")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Connect to GitHub" }),
    ).toBeTruthy();
  });

  it("refreshes settings and acknowledges the main-owned success once", async () => {
    state.settings = {};
    state.flowState = {
      status: "connected",
      provider: "github",
      invocationRef: {
        kind: "connection-flow",
        entityKey: "github",
        operationId: "test-github-settings-success",
      },
      revision: 101,
    };

    render(<GitHubIntegration />);

    await waitFor(() => {
      expect(state.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["settings"],
      });
      expect(state.acknowledgeConnectionFlow).toHaveBeenCalledWith(
        "github",
        state.flowState.invocationRef,
      );
    });
    expect(state.showSuccess).toHaveBeenCalled();
  });
});
