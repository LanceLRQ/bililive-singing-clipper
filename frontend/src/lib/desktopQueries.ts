import { useQuery } from "@tanstack/react-query";
import { api } from "@/api/client";
import { isTauriRuntime, openPathInOs, revealPathInOs } from "@/lib/desktop";

export function useDesktopDirectory(kind: "recording" | "export") {
  const desktop = isTauriRuntime();
  const settings = useQuery({
    queryKey: ["settings"],
    queryFn: api.getSettings,
    select: (data) => data[`${kind}_dir`] ?? "",
    enabled: desktop,
  });
  return {
    path: desktop ? settings.data : undefined,
    ready: !desktop || Boolean(settings.data),
    error: desktop ? settings.error : null,
  };
}

export const AI_RUNTIME_HINT = "当前本地服务缺少 AI 运行库。请使用包含 AI 的桌面版本。源码开发时，在 backend 目录运行 uv sync --extra ai，再用 uv pip install torch 安装适配本机的 PyTorch，重启应用后即可识别。";

export function useDesktopAiAvailable() {
  const desktop = isTauriRuntime();
  const query = useQuery({
    queryKey: ["system", "status"],
    queryFn: api.systemStatus,
    select: (status) => status.ai_runtime_available,
    enabled: desktop,
  });
  return desktop ? query.data : true;
}

export async function openManagedPath(
  kind: "recordings" | "exports",
  relativePath: string,
  action: "open" | "reveal",
  fallbackParent = false
): Promise<void> {
  if (!isTauriRuntime()) return;
  const resolved = await api.resolveDesktopPath(kind, relativePath, fallbackParent);
  const cleaned = relativePath.trim().replace(/^[/\\]+|[/\\]+$/g, "");
  if (action === "reveal" && cleaned !== "" && !(resolved.is_dir && fallbackParent)) {
    await revealPathInOs(resolved.absolute_path);
    return;
  }
  await openPathInOs(resolved.absolute_path);
}
