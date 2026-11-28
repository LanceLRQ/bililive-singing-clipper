import { useId } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderOpen, RefreshCw } from "lucide-react";
import { api } from "@/api/client";
import type { ModelStatusItem, SettingsData } from "@/api/types";
import { openAppBinDir, pickLocalFile } from "@/lib/desktop";
import type { useDesktopModels } from "@/lib/desktopModels";

const button = "inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md border border-[var(--control)] px-2.5 font-medium hover:bg-[var(--raised)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] disabled:opacity-50";
const input = "h-9 w-full min-w-0 rounded-md border border-[var(--control)] bg-[var(--ground)] px-2.5 text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[var(--accent)] focus:outline-none";
const pill = "inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 text-xs font-medium ";
const ok = "border-[var(--ok-border)] bg-[var(--ok-bg)] text-[var(--ok-fg)]";
const warn = "border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn-fg)]";
const info = "border-[var(--info-border)] bg-[var(--info-bg)] text-[var(--info-fg)]";
const modelStatus: Record<ModelStatusItem["status"], [string, string]> = {
  bundled: ["已内置", ok],
  cached: ["已缓存", ok],
  downloading: ["下载中", info],
  missing: ["未下载", "border-[var(--border)] bg-[var(--raised)] text-[var(--muted)]"],
  error: ["失败", "border-[var(--danger-border)] bg-[var(--danger-bg)] text-[var(--danger-fg)]"],
};
const mirrors = [
  { label: "hf-mirror.com（国内推荐）", url: "https://hf-mirror.com" },
  { label: "huggingface.co（官方）", url: "https://huggingface.co" },
];

function modelSize(bytes: number) {
  const size = bytes / 1024 ** 2;
  return (size < 10 && size > 0 ? size.toFixed(1) : Math.round(size)) + " MiB";
}

export type MediaPathKey = "ffmpeg_path" | "ffprobe_path";

export function DesktopMediaTools({
  paths, onChange, immediate = false, disabled = false,
}: {
  paths: Pick<SettingsData, MediaPathKey>;
  onChange: (field: MediaPathKey, path: string) => void | Promise<void>;
  immediate?: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  const status = useQuery({ queryKey: ["system", "status"], queryFn: api.systemStatus });
  const sys = status.data;
  const tools = [
    { name: "FFmpeg", field: "ffmpeg_path", available: sys?.ffmpeg_available, version: sys?.ffmpeg_version },
    { name: "FFprobe", field: "ffprobe_path", available: sys?.ffprobe_available, version: null },
  ] as const;
  const select = useMutation({
    mutationFn: async ({ field, name, reset }: { field: MediaPathKey; name: string; reset?: boolean }) => {
      const path = reset ? "" : await pickLocalFile("指定 " + name, paths[field] || sys?.[field] || undefined);
      if (path === null) return false;
      await onChange(field, path);
      return true;
    },
  });
  const openBin = useMutation({ mutationFn: openAppBinDir });
  const error = select.error ?? openBin.error ?? status.error;
  const install = /Windows/i.test(navigator.userAgent) ? "winget install Gyan.FFmpeg" : "brew install ffmpeg";

  return (
    <div className="min-w-0 space-y-3 text-[13px]">
      {immediate && sys && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium text-[var(--muted)]">计算设备</span>
          <span className={pill + info}>{sys.active_compute_device.toUpperCase()}</span>
          {sys.gpus.length > 0 && <span className="text-[var(--muted)]">{sys.gpus.map((gpu) => gpu.name).join("、")}</span>}
        </div>
      )}
      <div className="grid gap-2">
        {tools.map(({ name, field, available, version }) => (
          <div key={field} className="min-w-0 space-y-2 rounded-md border border-[var(--border)] bg-[var(--ground)] p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">{name}</span>
              <span className={pill + (available ? ok : sys ? warn : info)}>
                {available ? "已就绪" : sys ? "缺失" : status.isPending ? "正在检测" : "检测失败"}
              </span>
            </div>
            {sys?.[field] && <p className="break-all font-mono text-xs text-[var(--muted)]">{sys[field]}</p>}
            {version && <p className="break-all text-xs text-[var(--faint)]">{version.split("\n", 1)[0]}</p>}
            <div className="flex flex-wrap items-center gap-2">
              {!immediate && (
                <label htmlFor={id + field} className="sr-only">{name} 自定义路径</label>
              )}
              {!immediate && (
                <input
                  id={id + field}
                  className={input + " flex-1 basis-36"}
                  placeholder="自动检测"
                  value={paths[field]}
                  disabled={disabled || select.isPending}
                  onChange={(event) => void onChange(field, event.target.value)}
                />
              )}
              {immediate && paths[field] && sys?.[field] !== paths[field] && (
                <p className="w-full break-all font-mono text-xs text-[var(--faint)]">{paths[field]}</p>
              )}
              <button type="button" className={button} disabled={disabled || select.isPending} onClick={() => select.mutate({ field, name })}>
                指定 {name}
              </button>
              {paths[field] && (
                <button
                  type="button"
                  className={button}
                  aria-label={name + " 恢复自动检测"}
                  disabled={disabled || select.isPending}
                  onClick={() => select.mutate({ field, name, reset: true })}
                >
                  恢复自动检测
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={button} disabled={openBin.isPending} onClick={() => openBin.mutate()}>
          <FolderOpen className="h-3.5 w-3.5" /> 打开应用 bin 目录
        </button>
        <button type="button" className={button} disabled={status.isFetching || select.isPending} onClick={() => void status.refetch()}>
          <RefreshCw className="h-3.5 w-3.5" /> 重新检测
        </button>
      </div>
      {immediate && sys && (!sys.ffmpeg_available || !sys.ffprobe_available) && (
        <p className="rounded-md border border-[var(--border)] bg-[var(--raised)] px-3 py-2 text-[var(--muted)]">
          安装命令 <code className="ml-1 text-xs text-[var(--text)]">{install}</code>
        </p>
      )}
      {immediate && select.data && <p role="status" className="text-[var(--ok-fg)]">工具路径已生效。</p>}
      {error && <p role="alert" className="break-words text-[var(--danger-fg)]">{error instanceof Error ? error.message : String(error)}</p>}
    </div>
  );
}

export function DesktopModels({
  modelState, mirror, onMirrorChange, onMirrorSaved, saveMirrorInline = false, disabled = false,
}: {
  modelState: ReturnType<typeof useDesktopModels>;
  mirror: string;
  onMirrorChange: (value: string) => void;
  onMirrorSaved: () => void;
  saveMirrorInline?: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const { query, ready } = modelState;
  const data = query.data;
  const modelQueryKey = ["system", "models"];
  const actions = useMutation({
    mutationKey: ["system", "models", "write"],
    scope: { id: "settings" },
    mutationFn: (action: { kind: "download"; keys?: string[] } | { kind: "cancel" }) =>
      action.kind === "cancel"
        ? api.cancelModelDownload()
        : api.downloadModels({ model_keys: action.keys, hf_endpoint: mirror.trim() }),
    onSuccess: async (updated, action) => {
      await queryClient.cancelQueries({ queryKey: modelQueryKey });
      queryClient.setQueryData(modelQueryKey, updated);
      if (action.kind === "download") {
        queryClient.setQueryData<SettingsData>(["settings"], (current) =>
          current ? { ...current, hf_endpoint: updated.hf_endpoint } : current
        );
        onMirrorSaved();
      }
    },
  });
  const saveMirror = useMutation({
    mutationKey: ["system", "models", "write"],
    scope: { id: "settings" },
    mutationFn: () => api.updateSettings({ hf_endpoint: mirror.trim() }),
    onSuccess: (updated) => {
      queryClient.setQueryData(["settings"], updated);
      onMirrorSaved();
      return queryClient.invalidateQueries({ queryKey: modelQueryKey });
    },
  });
  const downloading = data?.downloading;
  const cancelling = downloading && actions.variables?.kind === "cancel" && actions.isSuccess;
  const busy = disabled || actions.isPending || saveMirror.isPending;
  const missing = data?.models.some((model) => model.status === "missing" || model.status === "error");
  const error = actions.error ?? saveMirror.error ?? query.error;

  return (
    <div className="min-w-0 space-y-3 text-[13px]">
      <div className="space-y-1.5">
        <label htmlFor={id} className="block font-medium text-[var(--muted)]">下载源 / 镜像</label>
        <div className="flex flex-wrap gap-2">
          {mirrors.map(({ label, url }) => (
            <button
              key={url}
              type="button"
              className={button + " aria-pressed:border-[var(--accent)] aria-pressed:bg-[var(--raised)]"}
              aria-pressed={mirror === url}
              disabled={busy}
              onClick={() => onMirrorChange(url)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          <input id={id} type="text" inputMode="url" className={input} value={mirror} disabled={busy} onChange={(event) => onMirrorChange(event.target.value)} />
          {saveMirrorInline && (
            <button type="button" className={button + " shrink-0"} disabled={busy} onClick={() => saveMirror.mutate()}>
              {saveMirror.isPending ? "正在保存…" : "保存镜像"}
            </button>
          )}
        </div>
      </div>
      {query.isPending && <p role="status" className="text-[var(--muted)]">正在读取模型状态…</p>}
      {query.isError && (
        <button type="button" className={button} disabled={query.isFetching} onClick={() => void query.refetch()}>重试状态查询</button>
      )}
      {data && (
        <ul className="grid gap-2">
          {data.models.map((model) => {
            const [label, tone] = modelStatus[model.status];
            return (
              <li key={model.key} className="space-y-1.5 rounded-md border border-[var(--border)] bg-[var(--ground)] px-2.5 py-2">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-medium">{model.display_name}</span>
                  <span className="mr-auto text-xs text-[var(--muted)] tabular-nums">{modelSize(model.size_bytes || model.expected_size_bytes)}</span>
                  <span className={pill + tone}>{label}</span>
                  {(model.status === "missing" || model.status === "error") && (
                    <button
                      type="button"
                      className={button + " min-h-7"}
                      aria-label={"下载 " + model.display_name}
                      disabled={busy || downloading || !data.ai_runtime_available}
                      onClick={() => actions.mutate({ kind: "download", keys: [model.key] })}
                    >
                      下载
                    </button>
                  )}
                </div>
                {model.status === "downloading" && (
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted)] tabular-nums">
                    <progress
                      className="h-1.5 min-w-20 flex-1 appearance-none overflow-hidden rounded-full bg-[var(--raised)] [&::-webkit-progress-bar]:bg-[var(--raised)] [&::-webkit-progress-value]:bg-[var(--accent)] [&::-moz-progress-bar]:bg-[var(--accent)]"
                      value={model.progress}
                      max={1}
                      aria-label={model.display_name + "下载进度"}
                    />
                    <span>{Math.round(model.progress * 100)}% · {modelSize(model.downloaded_bytes)} / {modelSize(model.expected_size_bytes)}</span>
                  </div>
                )}
                {model.error_message && <p className="break-words text-xs text-[var(--danger-fg)]">{model.error_message}</p>}
              </li>
            );
          })}
        </ul>
      )}
      {data && !data.ai_runtime_available && (
        <p className="text-[var(--warn-fg)]">当前为轻量版（无本地 AI 运行库），可浏览视频、手工标点与 FFmpeg 切片。</p>
      )}
      {data?.ai_runtime_available && ready && (
        <p role="status" className="text-[var(--ok-fg)]">
          {data.models.every((model) => model.status === "bundled") ? "模型已内置，可离线进行 AI 识别。" : "模型已就绪，可离线进行 AI 识别。"}
        </p>
      )}
      {(downloading || missing) && (
        <button
          type="button"
          className={button}
          disabled={busy || cancelling || (!downloading && !data?.ai_runtime_available)}
          onClick={() => actions.mutate(downloading ? { kind: "cancel" } : { kind: "download" })}
        >
          {cancelling ? "正在取消…" : downloading ? "取消下载" : "下载缺失模型"}
        </button>
      )}
      {saveMirror.isSuccess && !error && saveMirror.data.hf_endpoint === mirror && (
        <p role="status" className="text-[var(--ok-fg)]">镜像已保存。</p>
      )}
      {error && <p role="alert" className="break-words text-[var(--danger-fg)]">{error.message}</p>}
    </div>
  );
}
