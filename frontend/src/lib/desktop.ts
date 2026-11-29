import { invoke } from "@tauri-apps/api/core";

export interface BackendConfigInfo {
  base_url: string;
  token: string;
  data_dir: string;
  status: "starting" | "ready" | "error" | "stopped";
  error: string | null;
  pid: number | null;
  launch_mode: string | null;
  ffmpeg_path: string | null;
  ffprobe_path: string | null;
  bundled_models_dir?: string | null;
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

let backend: BackendConfigInfo | null = null;
let waiting: Promise<BackendConfigInfo | null> | null = null;

export async function getDesktopBackendConfig(): Promise<BackendConfigInfo | null> {
  if (!isTauriRuntime()) return null;
  const config = await invoke<BackendConfigInfo>("get_backend_config");
  backend = config.status === "ready" ? config : null;
  return config;
}

export async function waitForSidecarReady(refresh = false): Promise<BackendConfigInfo | null> {
  if (!isTauriRuntime()) return null;
  if (!refresh && backend?.status === "ready") return backend;
  if (!waiting) {
    waiting = (async () => {
      const deadline = Date.now() + 120_000;
      do {
        const config = await getDesktopBackendConfig();
        if (config?.status === "ready") return config;
        if (config?.status !== "starting") throw new Error(config?.error || "本地服务已停止");
        await new Promise((resolve) => setTimeout(resolve, 400));
      } while (Date.now() < deadline);
      throw new Error("等待本地服务启动超时");
    })().finally(() => { waiting = null; });
  }
  return waiting;
}

export function resolveApiUrl(path: string, config = backend): string {
  return config ? `${config.base_url.replace(/\/$/, "")}/${path.replace(/^\/+/, "")}` : path;
}

export function resolveStreamUrl(projectId: number): string {
  const path = `/api/projects/${projectId}/stream`;
  if (!backend) return path;
  return `${resolveApiUrl(path)}?access_token=${encodeURIComponent(backend.token)}`;
}

export function resolvePreviewStreamUrl(relativePath: string): string {
  const qs = new URLSearchParams({ path: relativePath });
  if (backend) {
    qs.set("access_token", backend.token);
  }
  return `${resolveApiUrl("/api/files/stream")}?${qs.toString()}`;
}

export function getDesktopAuthHeaders(initial?: HeadersInit, config = backend): Headers {
  const headers = new Headers(initial);
  if (config && !headers.has("Authorization")) headers.set("Authorization", `Bearer ${config.token}`);
  return headers;
}

export async function pickLocalDirectory(title?: string, defaultPath?: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return invoke("pick_directory", { title, defaultPath: defaultPath || null });
}

export async function pickLocalFile(title?: string, defaultPath?: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return invoke("pick_file", { title, defaultPath: defaultPath || null });
}

export async function openAppBinDir(): Promise<string | null> {
  return isTauriRuntime() ? invoke("open_app_bin_dir") : null;
}

export async function openPathInOs(path: string): Promise<void> {
  if (isTauriRuntime()) await invoke("open_path_in_os", { path });
}

export async function revealPathInOs(path: string): Promise<void> {
  if (isTauriRuntime()) await invoke("reveal_path_in_os", { path });
}

export function getFileManagerLabel(): string {
  if (typeof navigator === "undefined") return "文件管理器";
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes("mac")) return "访达";
  if (ua.includes("win")) return "资源管理器";
  return "文件管理器";
}

export async function getSidecarLogs(): Promise<string[]> {
  return isTauriRuntime() ? invoke("get_sidecar_logs") : [];
}

export async function restartSidecar(): Promise<BackendConfigInfo | null> {
  if (!isTauriRuntime()) return null;
  backend = null;
  backend = await invoke<BackendConfigInfo>("restart_sidecar");
  return waitForSidecarReady();
}
