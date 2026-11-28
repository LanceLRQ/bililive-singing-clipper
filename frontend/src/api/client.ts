import type {
  BatchProjectResponse,
  DashboardSummary,
  DirectoryBrowseResponse,
  FileBrowserResponse,
  ProjectDetail,
  ProjectListResponse,
  SettingsData,
  SourceFile,
  SystemStatus,
  User,
  ValidateDirResponse,
  WaveformData,
} from "@/api/types";

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(path, {
    ...init,
    credentials: "include",
    headers,
  });

  if (!response.ok) {
    let detail = `请求失败 (${response.status})`;
    try {
      const data = await response.json();
      if (typeof data?.detail === "string") {
        detail = data.detail;
      }
    } catch {
      // Ignore invalid JSON error bodies
    }
    throw new ApiError(detail, response.status);
  }

  if (response.status === 204) {
    return undefined as T;
  }
  return (await response.json()) as T;
}

export const api = {
  login(username: string, password: string) {
    return request<{ user: User }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    });
  },
  logout() {
    return request<{ ok: boolean }>("/api/auth/logout", { method: "POST" });
  },
  me() {
    return request<User>("/api/auth/me");
  },
  systemStatus() {
    return request<SystemStatus>("/api/system/status");
  },
  dashboardSummary() {
    return request<DashboardSummary>("/api/dashboard/summary");
  },
  browseRecordings(params: {
    path?: string;
    only_supported?: boolean;
    search?: string;
    sort_by?: "name" | "size" | "mtime";
    sort_order?: "asc" | "desc";
    page?: number;
    page_size?: number;
  }) {
    const qs = new URLSearchParams();
    if (params.path) qs.set("path", params.path);
    if (params.only_supported !== undefined) {
      qs.set("only_supported", String(params.only_supported));
    }
    if (params.search) qs.set("search", params.search);
    if (params.sort_by) qs.set("sort_by", params.sort_by);
    if (params.sort_order) qs.set("sort_order", params.sort_order);
    if (params.page) qs.set("page", String(params.page));
    if (params.page_size) qs.set("page_size", String(params.page_size));
    return request<FileBrowserResponse>(`/api/files/recordings?${qs.toString()}`);
  },
  browseExports(params: {
    path?: string;
    search?: string;
    sort_by?: "name" | "size" | "mtime";
    sort_order?: "asc" | "desc";
    page?: number;
    page_size?: number;
  }) {
    const qs = new URLSearchParams();
    if (params.path) qs.set("path", params.path);
    if (params.search) qs.set("search", params.search);
    if (params.sort_by) qs.set("sort_by", params.sort_by);
    if (params.sort_order) qs.set("sort_order", params.sort_order);
    if (params.page) qs.set("page", String(params.page));
    if (params.page_size) qs.set("page_size", String(params.page_size));
    return request<FileBrowserResponse>(`/api/files/exports?${qs.toString()}`);
  },
  probeFile(relative_path: string, compute_hash = true) {
    return request<SourceFile>("/api/files/probe", {
      method: "POST",
      body: JSON.stringify({ relative_path, compute_hash }),
    });
  },
  listProjects(params: { q?: string; status?: string; page?: number; page_size?: number }) {
    const qs = new URLSearchParams();
    if (params.q) qs.set("q", params.q);
    if (params.status) qs.set("status", params.status);
    if (params.page) qs.set("page", String(params.page));
    if (params.page_size) qs.set("page_size", String(params.page_size));
    return request<ProjectListResponse>(`/api/projects?${qs.toString()}`);
  },
  createProjectsBatch(relative_paths: string[]) {
    return request<BatchProjectResponse>("/api/projects/batch", {
      method: "POST",
      body: JSON.stringify({ relative_paths }),
    });
  },
  createProjectsFromFolder(folder_path: string, recursive = false) {
    return request<BatchProjectResponse>("/api/projects/from-folder", {
      method: "POST",
      body: JSON.stringify({ folder_path, recursive }),
    });
  },
  getProjectDetail(projectId: number) {
    return request<ProjectDetail>(`/api/projects/${projectId}`);
  },
  deleteProject(projectId: number) {
    return request<{ deleted: boolean; source_file_preserved: boolean }>(
      `/api/projects/${projectId}`,
      { method: "DELETE" }
    );
  },
  getSettings() {
    return request<SettingsData>("/api/settings");
  },
  updateSettings(payload: Partial<SettingsData>) {
    return request<SettingsData>("/api/settings", {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  },
  validateDir(kind: "recording" | "export", path: string) {
    return request<ValidateDirResponse>("/api/settings/validate-dir", {
      method: "POST",
      body: JSON.stringify({ kind, path }),
    });
  },
  browseAllowedRoots(kind: "recording" | "export", path?: string) {
    const qs = new URLSearchParams({ kind });
    if (path) qs.set("path", path);
    return request<DirectoryBrowseResponse>(`/api/settings/browse-roots?${qs.toString()}`);
  },
  getProjectWaveform(projectId: number) {
    return request<WaveformData>(`/api/projects/${projectId}/waveform`);
  },
  generateProjectWaveform(projectId: number, sync = true) {
    return request<WaveformData>(`/api/projects/${projectId}/waveform?sync=${sync}`, {
      method: "POST",
    });
  },
};
