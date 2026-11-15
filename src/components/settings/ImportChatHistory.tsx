import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { ipc } from "@/ipc/types";
import { queryKeys } from "@/lib/queryKeys";
import { showError, showSuccess } from "@/lib/toast";

export function ImportChatHistory() {
  const queryClient = useQueryClient();
  const importHistory = useMutation({
    mutationFn: () => ipc.import.importChatHistory(),
    onSuccess: async (result) => {
      if (!result) return;
      if (result.importedChats > 0) {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.chats.all }),
          queryClient.invalidateQueries({ queryKey: queryKeys.apps.all }),
        ]);
      }
      showSuccess(
        `Imported ${result.importedChats} chats and ${result.importedMessages} messages. ` +
          `Skipped ${result.skippedDuplicateChats} unchanged chats and ${result.skippedUnmatchedProjects} unmatched projects.`,
      );
    },
    onError: (error) => showError(error.message),
  });

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <h3 className="text-sm font-medium text-foreground">
          Import chat history
        </h3>
        <p className="mt-1 max-w-xl text-[13px] leading-relaxed text-muted-foreground">
          Merge main chats from an older Dyad database into projects already
          registered here. Existing chats are kept; secondary-agent threads and
          attachment files are not included.
        </p>
      </div>
      <Button
        type="button"
        variant="outline"
        onClick={() => importHistory.mutate()}
        disabled={importHistory.isPending}
        data-testid="import-chat-history-button"
      >
        {importHistory.isPending ? "Importing…" : "Import chat history"}
      </Button>
    </div>
  );
}
