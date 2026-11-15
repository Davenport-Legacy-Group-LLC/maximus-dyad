import React from "react";
import { Button } from "../ui/button";
import {
  X,
  Bot,
  Info,
  ShieldCheck,
  Check,
  Ban,
  AlertTriangle,
  Loader2,
} from "lucide-react";
import type { PendingToolConsent } from "@/user_input/selectors";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../ui/tooltip";
import { useTranslation } from "react-i18next";
import { getAgentToolPresentation } from "@/lib/agentToolPresentation";

const INPUT_PREVIEW_COLLAPSED_LINES = 6;
const INPUT_PREVIEW_EXPANDED_MAX_HEIGHT = "40vh";

interface AgentConsentBannerProps {
  consent: PendingToolConsent;
  onDecision: (decision: "accept-once" | "accept-always" | "decline") => void;
  onClose: () => void;
  /** Total number of consents in the queue */
  queueTotal?: number;
}

export function AgentConsentBanner({
  consent,
  onDecision,
  onClose,
  queueTotal = 1,
}: AgentConsentBannerProps) {
  const { t } = useTranslation("chat");
  const { t: settingsT } = useTranslation("settings");
  const technicalDetailsId = React.useId();
  const [showTechnicalDetails, setShowTechnicalDetails] = React.useState(false);
  const { label: actionLabel, summary } = getAgentToolPresentation(
    consent.toolName,
    settingsT,
    consent.kind === "mcp",
  );
  const {
    toolName,
    toolDescription,
    inputPreview,
    serverName,
    classifierReason,
    classifierPending,
  } = consent;
  const sqlMutatesSchema = consent.metadata?.sqlMutatesSchema === true;
  const sqlDeletesData = consent.metadata?.sqlDeletesData === true;

  // Collapsible input preview state
  const [isInputExpanded, setIsInputExpanded] = React.useState(false);
  const [inputCollapsedMaxHeight, setInputCollapsedMaxHeight] =
    React.useState<number>();
  const [inputHasOverflow, setInputHasOverflow] = React.useState(false);
  const inputRef = React.useRef<HTMLDivElement | null>(null);

  React.useLayoutEffect(() => {
    if (!inputPreview) {
      setInputHasOverflow(false);
      return;
    }

    const element = inputRef.current;
    if (!element) return;

    const compute = () => {
      const computedStyle = window.getComputedStyle(element);
      const parsedLineHeight = Number.parseFloat(computedStyle.lineHeight);
      const lineHeight = Number.isFinite(parsedLineHeight)
        ? parsedLineHeight
        : 20;
      const collapsedMaxHeight = Math.round(
        lineHeight * INPUT_PREVIEW_COLLAPSED_LINES,
      );

      setInputCollapsedMaxHeight(collapsedMaxHeight);
      setInputHasOverflow(element.scrollHeight > collapsedMaxHeight + 1);
    };

    compute();
    window.addEventListener("resize", compute);
    return () => window.removeEventListener("resize", compute);
  }, [inputPreview]);

  return (
    <div className="border-b border-border bg-muted/50">
      <div className="p-2">
        <div className="flex items-center gap-2 mb-1">
          <Bot className="w-4 h-4 text-muted-foreground flex-shrink-0" />
          <span className="text-sm font-medium">
            {consent.confirmation === "shell-review-retry"
              ? "Retry safety review for"
              : "Allow"}{" "}
            <span>{actionLabel}</span>
            {serverName && (
              <>
                {" "}
                from <span className="font-mono">{serverName}</span>
              </>
            )}{" "}
            {consent.confirmation === "shell-review-retry" ? "?" : "to run?"}
            {queueTotal > 1 && (
              <span className="ml-1.5 text-xs text-muted-foreground font-normal">
                (1 of {queueTotal})
              </span>
            )}
          </span>
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger className="cursor-help" aria-label={actionLabel}>
                <Info className="w-3.5 h-3.5 text-muted-foreground" />
              </TooltipTrigger>
              <TooltipContent side="top" className="max-w-xs">
                <p className="text-xs">{summary ?? toolDescription ?? actionLabel}</p>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
          <button
            onClick={onClose}
            className="ml-auto flex-shrink-0 p-1 text-muted-foreground hover:text-foreground transition-colors rounded hover:bg-muted"
            aria-label="Close"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
        {summary && (
          <p className="ml-6 mb-1.5 text-sm text-muted-foreground">{summary}</p>
        )}
        <div className="ml-6 mb-1.5">
          <button
            type="button"
            aria-expanded={showTechnicalDetails}
            aria-controls={technicalDetailsId}
            onClick={() => setShowTechnicalDetails((expanded) => !expanded)}
            className="text-xs text-muted-foreground hover:text-foreground hover:underline"
          >
            {settingsT(
              showTechnicalDetails
                ? "agentPermissions.hideTechnicalDetails"
                : "agentPermissions.showTechnicalDetails",
            )}
          </button>
          {showTechnicalDetails && (
            <div
              id={technicalDetailsId}
              className="mt-1 space-y-1 rounded bg-muted p-2 text-xs"
            >
              <div>
                <span className="font-medium">
                  {settingsT("agentPermissions.technicalName")}:
                </span>{" "}
                <code>{toolName}</code>
              </div>
              {toolDescription && (
                <div className="whitespace-pre-wrap break-words">
                  <span className="font-medium">
                    {settingsT("agentPermissions.technicalDescription")}:
                  </span>{" "}
                  {toolDescription}
                </div>
              )}
            </div>
          )}
        </div>
        {consent.subagent && (
          <p className="ml-6 mb-1.5 text-xs text-muted-foreground">
            Requested by {consent.subagent.persona}{" "}
            <span className="font-medium text-foreground">
              {consent.subagent.taskName}
            </span>
          </p>
        )}
        {consent.confirmation === "shell-review-retry" ? (
          <div className="ml-6 mb-1.5 rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground">
            <div className="font-medium">{t("safetyReviewUnavailable")}</div>
            <div className="mt-0.5 whitespace-pre-wrap break-words">
              {toolDescription}
            </div>
          </div>
        ) : classifierPending ? (
          <div
            className="ml-6 mb-1.5 flex items-center gap-1.5 text-xs text-muted-foreground"
            role="status"
            aria-live="polite"
          >
            <Loader2 className="h-3.5 w-3.5 flex-shrink-0 animate-spin" />
            <span>{t("aiReviewingRequest")}</span>
          </div>
        ) : classifierReason ? (
          <div className="ml-6 mb-1.5 flex gap-2 rounded-lg border-l-4 border-orange-400 bg-amber-50 px-3 py-2 dark:border-orange-500 dark:bg-amber-950/30">
            <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0 text-orange-500 dark:text-orange-400" />
            <div className="min-w-0">
              <div className="text-xs font-semibold uppercase tracking-wide text-orange-600 dark:text-orange-400">
                {t("flaggedForReview")}
              </div>
              <div className="mt-0.5 whitespace-pre-wrap break-words text-sm text-orange-900 dark:text-orange-200">
                {classifierReason}
              </div>
            </div>
          </div>
        ) : null}
        {inputPreview && (
          <div className="ml-6 mb-1.5">
            {sqlMutatesSchema && (
              <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
                <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0" />
                <span>{t("changesDatabaseSchema")}</span>
              </div>
            )}
            {sqlDeletesData && (
              <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-red-700 dark:text-red-400">
                <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0" />
                <span>{t("destructiveDataChange")}</span>
              </div>
            )}
            <div className="rounded bg-muted p-1.5">
              <div
                ref={inputRef}
                className={`text-sm whitespace-pre-wrap break-words transition-[max-height] duration-200 ease-out motion-reduce:transition-none ${
                  isInputExpanded ? "overflow-auto" : "overflow-hidden"
                }`}
                style={{
                  maxHeight: isInputExpanded
                    ? INPUT_PREVIEW_EXPANDED_MAX_HEIGHT
                    : inputCollapsedMaxHeight,
                }}
              >
                {inputPreview}
              </div>
            </div>
            {inputHasOverflow && (
              <button
                type="button"
                aria-expanded={isInputExpanded}
                className="mt-0.5 text-xs text-muted-foreground hover:text-foreground hover:underline"
                onClick={() => setIsInputExpanded((v) => !v)}
              >
                {isInputExpanded ? "Show less" : "Show more"}
              </button>
            )}
          </div>
        )}
        <div className="flex items-center gap-2 ml-6">
          {consent.allowAlways !== false && (
            <Button
              onClick={() => onDecision("accept-always")}
              size="sm"
              variant="outline"
              className="h-7 px-3 text-xs"
            >
              <ShieldCheck className="w-3.5 h-3.5 mr-1" />
              Always allow
            </Button>
          )}
          <Button
            onClick={() => onDecision("accept-once")}
            size="sm"
            variant="outline"
            className="h-7 px-3 text-xs"
          >
            <Check className="w-3.5 h-3.5 mr-1" />
            {consent.confirmation === "shell-review-retry"
              ? "Retry review"
              : "Allow once"}
          </Button>
          <Button
            onClick={() => onDecision("decline")}
            size="sm"
            variant="outline"
            className="h-7 px-3 text-xs"
          >
            <Ban className="w-3.5 h-3.5 mr-1" />
            Decline
          </Button>
        </div>
      </div>
    </div>
  );
}
