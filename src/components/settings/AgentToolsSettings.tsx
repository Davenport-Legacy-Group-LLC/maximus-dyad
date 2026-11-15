import React, { useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import {
  useAgentTools,
  type AgentToolName,
  type AgentTool,
} from "@/hooks/useAgentTools";
import { Loader2, ChevronRight } from "lucide-react";
import { AgentToolConsent } from "@/lib/schemas";
import { useTranslation } from "react-i18next";
import { getAgentToolPresentation } from "@/lib/agentToolPresentation";

export function AgentToolsSettings() {
  const { tools, isLoading, setConsent } = useAgentTools();
  const { t } = useTranslation("settings");
  const [showAutoApproved, setShowAutoApproved] = useState(false);
  const autoApprovedId = React.useId();

  const handleConsentChange = (
    toolName: AgentToolName,
    consent: AgentToolConsent,
  ) => {
    setConsent({ toolName, consent });
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-8">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const autoApprovedTools =
    tools?.filter((t: AgentTool) => t.isAllowedByDefault) || [];
  const requiresApprovalTools =
    tools?.filter((t: AgentTool) => !t.isAllowedByDefault) || [];

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <p className="text-sm text-muted-foreground">
          {t("agentPermissions.description")}
        </p>
        <p className="text-xs text-muted-foreground">
          {t("agentPermissions.scopeDescription")}
        </p>
      </div>

      {/* Requires approval tools */}
      <div className="space-y-2">
        {requiresApprovalTools.map((tool: AgentTool) => (
          <ToolConsentRow
            key={tool.name}
            name={tool.name}
            description={tool.description}
            consent={tool.consent}
            onConsentChange={(consent) =>
              handleConsentChange(tool.name as AgentToolName, consent)
            }
          />
        ))}
      </div>

      {/* Auto-approved tools (collapsed by default) */}
      <div className="space-y-3">
        <button
          type="button"
          aria-expanded={showAutoApproved}
          aria-controls={autoApprovedId}
          onClick={() => setShowAutoApproved(!showAutoApproved)}
          className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors"
        >
          <ChevronRight
            className={`size-4 transition-transform ${showAutoApproved ? "rotate-90" : ""}`}
          />
          <span>
            {t("agentPermissions.defaultAllowedTools", {
              count: autoApprovedTools.length,
            })}
          </span>
        </button>
        <div
          id={autoApprovedId}
          hidden={!showAutoApproved}
          className="space-y-2 pl-6"
        >
          {showAutoApproved &&
            autoApprovedTools.map((tool: AgentTool) => (
              <ToolConsentRow
                key={tool.name}
                name={tool.name}
                description={tool.description}
                consent={tool.consent}
                onConsentChange={(consent) =>
                  handleConsentChange(tool.name as AgentToolName, consent)
                }
              />
            ))}
        </div>
      </div>
    </div>
  );
}

function ToolConsentRow({
  name,
  description,
  consent,
  onConsentChange,
}: {
  name: string;
  description: string;
  consent: AgentToolConsent;
  onConsentChange: (consent: AgentToolConsent) => void;
}) {
  const { t } = useTranslation("settings");
  const detailsId = React.useId();
  const [showDetails, setShowDetails] = useState(false);
  const { label, summary } = getAgentToolPresentation(name, t);
  return (
    <div className="border rounded p-3" data-testid={`agent-permission-${name}`}>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">{label}</div>
          <div className="text-xs text-muted-foreground">
            {summary ?? `${description?.slice(0, 100)}${description?.length > 100 ? "..." : ""}`}
          </div>
        </div>
        <Select
          value={consent}
          onValueChange={(value) => {
            if (value !== null) onConsentChange(value as AgentToolConsent);
          }}
        >
          <SelectTrigger
            className="w-[140px] h-8"
            aria-label={t("agentPermissions.permissionFor", { action: label })}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ask">{t("agentPermissions.ask")}</SelectItem>
            <SelectItem value="always">
              {t("agentPermissions.alwaysAllow")}
            </SelectItem>
            <SelectItem value="never">
              {t("agentPermissions.neverAllow")}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
      <button
        type="button"
        aria-expanded={showDetails}
        aria-controls={detailsId}
        onClick={() => setShowDetails((expanded) => !expanded)}
        className="mt-2 text-xs text-muted-foreground hover:text-foreground hover:underline"
      >
        {t(
          showDetails
            ? "agentPermissions.hideTechnicalDetails"
            : "agentPermissions.showTechnicalDetails",
        )}
      </button>
      <div
        id={detailsId}
        hidden={!showDetails}
        className="mt-1 space-y-1 rounded bg-muted p-2 text-xs"
      >
        {showDetails && (
          <>
            <div>
              <span className="font-medium">
                {t("agentPermissions.technicalName")}
              </span>{" "}
              <code>{name}</code>
            </div>
            {description && (
              <div className="whitespace-pre-wrap break-words">
                <span className="font-medium">
                  {t("agentPermissions.technicalDescription")}
                </span>{" "}
                {description}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
