import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Github } from "lucide-react";
import { useSettings } from "@/hooks/useSettings";
import {
  acknowledgeConnectionFlow,
  cancelConnectionFlow,
  startConnectionFlow,
  useConnectionFlow,
} from "@/hooks/useConnectionFlow";
import { ipc } from "@/ipc/types";
import { queryKeys } from "@/lib/queryKeys";
import { showSuccess, showError } from "@/lib/toast";

export function GitHubIntegration() {
  const { t } = useTranslation(["home", "common"]);
  const { settings, updateSettings } = useSettings();
  const queryClient = useQueryClient();
  const { flowState, isFlowActive } = useConnectionFlow("github");
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const [terminalNotice, setTerminalNotice] = useState<string | null>(null);
  const handledRevision = useRef<number | null>(null);

  const startFlow = useMutation({
    mutationFn: () => startConnectionFlow("github"),
    onMutate: () => setTerminalNotice(null),
    onError: (error) => showError(error.message),
  });

  const handleDisconnectFromGithub = async () => {
    setIsDisconnecting(true);
    try {
      const result = await updateSettings({
        githubAccessToken: undefined,
        githubUser: undefined,
      });
      if (result) {
        showSuccess(t("integrations.github.disconnected"));
      } else {
        showError(t("integrations.github.failedDisconnect"));
      }
    } catch (err: any) {
      showError(err.message || t("integrations.github.errorDisconnect"));
    } finally {
      setIsDisconnecting(false);
    }
  };

  useEffect(() => {
    if (
      flowState.status !== "connected" &&
      flowState.status !== "cancelled"
    ) {
      return;
    }
    if (handledRevision.current === flowState.revision) return;
    handledRevision.current = flowState.revision;

    void (async () => {
      try {
        if (flowState.status === "connected") {
          await queryClient.invalidateQueries({
            queryKey: queryKeys.settings.all,
          });
          const success = t("integrations.github.connected");
          setTerminalNotice(success);
          showSuccess(success);
        } else {
          setTerminalNotice("GitHub connection was cancelled.");
        }
      } catch (error) {
        showError(error instanceof Error ? error.message : String(error));
      } finally {
        await acknowledgeConnectionFlow(
          "github",
          flowState.invocationRef,
        ).catch((error) =>
          showError(error instanceof Error ? error.message : String(error)),
        );
      }
    })().catch((error) =>
      showError(error instanceof Error ? error.message : String(error)),
    );
  }, [flowState, queryClient, t]);

  const isConnected = !!settings?.githubAccessToken;
  const statusMessage = (() => {
    switch (flowState.status) {
      case "starting":
        return "Requesting a device code from GitHub…";
      case "awaiting-return":
        return "Authorize Dyad in your browser to finish connecting.";
      case "exchanging-token":
        return "Connecting to GitHub…";
      case "failed":
        return flowState.message ?? "GitHub connection failed.";
      case "connected":
        return t("integrations.github.connected");
      case "cancelled":
        return "GitHub connection was cancelled.";
      default:
        return terminalNotice;
    }
  })();

  const openVerificationUrl = (url: string) => {
    void ipc.system.openExternalUrl(url).catch((error) =>
      showError(error instanceof Error ? error.message : String(error)),
    );
  };

  return (
    <div className="space-y-3" data-testid="github-integration">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300">
            {t("integrations.github.title")}
          </h3>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
            {isConnected
              ? t("integrations.github.connected")
              : "Connect your GitHub account to use existing repository links."}
          </p>
        </div>

        {isConnected ? (
          <Button
            onClick={handleDisconnectFromGithub}
            variant="destructive"
            size="sm"
            disabled={isDisconnecting}
            className="flex items-center gap-2"
          >
            {isDisconnecting
              ? t("common:disconnecting")
              : t("integrations.github.disconnect")}
            <Github className="h-4 w-4" />
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => startFlow.mutate()}
            disabled={isFlowActive || startFlow.isPending}
            data-testid="github-settings-connect-button"
          >
            {isFlowActive || startFlow.isPending
              ? "Connecting…"
              : t("integrations.github.connectToGithub")}
            <Github className="h-4 w-4" />
          </Button>
        )}
      </div>

      {statusMessage && (
        <div
          className={`rounded-md border p-3 text-sm ${flowState.status === "failed" ? "border-destructive/40 text-destructive" : "border-border text-muted-foreground"}`}
          role={flowState.status === "failed" ? "alert" : "status"}
          data-testid="github-connection-status"
        >
          <p className="font-medium">{t("integrations.github.githubConnection")}</p>
          <p className="mt-1">{statusMessage}</p>
          {flowState.status === "awaiting-return" && (
            <div className="mt-2 space-y-2">
              {flowState.verificationUri && (
                <p>
                  {t("integrations.github.goTo")} {" "}
                  <a
                    href={flowState.verificationUri}
                    onClick={(event) => {
                      event.preventDefault();
                      openVerificationUrl(flowState.verificationUri!);
                    }}
                    className="text-primary underline underline-offset-4"
                  >
                    {flowState.verificationUri}
                  </a>
                </p>
              )}
              {flowState.userCode && (
                <p>
                  {t("integrations.github.enterCode")} {" "}
                  <strong className="font-mono tracking-wider">
                    {flowState.userCode}
                  </strong>
                </p>
              )}
            </div>
          )}
          {isFlowActive && "invocationRef" in flowState && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => {
                void cancelConnectionFlow(
                  "github",
                  flowState.invocationRef,
                ).catch((error) =>
                  showError(error instanceof Error ? error.message : String(error)),
                );
              }}
            >
              Cancel
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
