import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, FolderOpen } from "lucide-react";
import { api } from "@/api/client";
import { openPathInOs, pickLocalDirectory } from "@/lib/desktop";

interface Props {
  kind: "recording" | "export";
  path: string | null;
  allowChange?: boolean;
  onSelected?: () => void;
}

export function DesktopDirectoryAction({ kind, path, allowChange = false, onSelected }: Props) {
  const queryClient = useQueryClient();
  const label = kind === "recording" ? "录制目录" : "切片目录";

  const pickAction = useMutation({
    mutationFn: async () => {
      const selected = await pickLocalDirectory(`选择${label}`, path || undefined);
      if (!selected) return;
      const updated = await api.updateSettings({ [`${kind}_dir`]: selected });
      queryClient.setQueryData(["settings"], updated);
      onSelected?.();
      await queryClient.invalidateQueries({ queryKey: ["files", kind === "recording" ? "recordings" : "exports"] });
      await queryClient.invalidateQueries({ queryKey: ["projects"] });
      if (kind === "export") await queryClient.invalidateQueries({ queryKey: ["export-preview"] });
    },
  });

  const openAction = useMutation({
    mutationFn: async () => {
      if (path) await openPathInOs(path);
    },
  });

  const activeError = pickAction.error ?? openAction.error;

  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
      {(!path || allowChange) && (
        <button
          type="button"
          onClick={() => pickAction.mutate()}
          disabled={pickAction.isPending}
          title={path ? `当前${label}：${path}` : `选择${label}`}
          className="h-8 inline-flex items-center gap-1.5 rounded-md border border-[var(--control)] bg-[var(--raised)] px-3 text-[var(--text)] hover:bg-[var(--active)] disabled:opacity-50"
        >
          <FolderOpen className="h-3.5 w-3.5" />
          {path ? `切换${label}` : `选择${label}`}
        </button>
      )}
      {path && (
        <button
          type="button"
          onClick={() => openAction.mutate()}
          disabled={openAction.isPending}
          title={`在系统文件管理器中打开：${path}`}
          className="h-8 inline-flex items-center gap-1.5 rounded-md border border-[var(--control)] bg-[var(--surface)] px-2.5 text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--raised)] disabled:opacity-50"
        >
          <ExternalLink className="h-3.5 w-3.5" />
          {allowChange ? "打开" : `打开${label}`}
        </button>
      )}
      {activeError && (
        <span role="alert" className="text-[var(--danger-fg)]">
          {activeError instanceof Error ? activeError.message : String(activeError)}
        </span>
      )}
    </div>
  );
}