import { getDesktopAuthHeaders, isTauriRuntime, resolveApiUrl, waitForSidecarReady } from "@/lib/desktop";
import type {
  AnalysisCompareResponse,
  AnalysisRun,
  BatchProjectResponse,
  CreateExportRequest,
  DashboardSummary,
  DeleteExportJobResponse,
  DesktopResolvePathResponse,
  DetectionSegment,
  DirectoryBrowseResponse,
  EditSegmentInput,
  ExportJobDetail,
  ExportJobListResponse,
  ExportPreviewRequest,
  ExportPreviewResponse,
  FileBrowserResponse,
  FilePreviewData,
  ModelsStatusResponse,
  ProjectDetail,
  ProjectListResponse,
  ProjectSegmentsResponse,
  SettingsData,
  SourceFile,
  StartAnalysisResponse,
  SystemStatus,
  TaskLogItem,
  TestRecordingPatternResponse,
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
  const send = async (refresh = false) => {
    const config = await waitForSidecarReady(refresh);
    const headers = getDesktopAuthHeaders(init.headers, config);
    if (init.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    return fetch(resolveApiUrl(path, config), {
      ...init,
      credentials: config ? "omit" : "include",
      headers,
    });
  };

  let response = await send();
  if (response.status === 401 && isTauriRuntime()) response = await send(true);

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
  getModelsStatus() {
    return request<ModelsStatusResponse>("/api/system/models");
  },
  downloadModels(payload: { model_keys?: string[]; hf_endpoint?: string } = {}) {
    return request<ModelsStatusResponse>("/api/system/models/download", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  cancelModelDownload() {
    return request<ModelsStatusResponse>("/api/system/models/cancel", { method: "POST" });
  },
  dashboardSummary() {
    return request<DashboardSummary>("/api/dashboard/summary");
  },
  browseRecordings(params: {
    path?: string;
    only_supported?: boolean;
    search?: string;
    sort_by?: "recorded_at" | "name" | "size" | "mtime";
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
  getFilePreview(relativePath: string) {
    const qs = new URLSearchParams({ path: relativePath });
    return request<FilePreviewData>(`/api/files/preview?${qs.toString()}`);
  },
  resolveDesktopPath(
    kind: "recordings" | "exports",
    path: string,
    fallbackParent = false
  ) {
    const qs = new URLSearchParams({ kind });
    if (path) qs.set("path", path);
    if (fallbackParent) qs.set("fallback_parent", "true");
    return request<DesktopResolvePathResponse>(`/api/files/desktop-resolve?${qs.toString()}`);
  },
  analyzeFile(payload: {
    relative_path: string;
    force_reanalyze?: boolean;
    model_profile?: string;
    device_preference?: SettingsData["ai_device_preference"];
  }) {
    return request<StartAnalysisResponse>("/api/files/analyze", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  analyzeFilesBatch(relative_paths: string[], force_reanalyze = false) {
    return request<StartAnalysisResponse[]>("/api/files/analyze-batch", {
      method: "POST",
      body: JSON.stringify({ relative_paths, force_reanalyze }),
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
  testRecordingPattern(payload: {
    filename_pattern: string;
    dir_pattern: string;
    sample_path: string;
  }) {
    return request<TestRecordingPatternResponse>("/api/settings/test-recording-pattern", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  getProjectWaveform(projectId: number) {
    return request<WaveformData>(`/api/projects/${projectId}/waveform`);
  },
  generateProjectWaveform(projectId: number, sync = true) {
    return request<WaveformData>(`/api/projects/${projectId}/waveform?sync=${sync}`, {
      method: "POST",
    });
  },
  analyzeProject(
    projectId: number,
    payload: {
      force_reanalyze?: boolean;
      model_profile?: string;
      device_preference?: SettingsData["ai_device_preference"];
    } = {}
  ) {
    return request<StartAnalysisResponse>(`/api/projects/${projectId}/analyze`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  analyzeBatch(project_ids: number[], force_reanalyze = false) {
    return request<StartAnalysisResponse[]>("/api/projects/analyze-batch", {
      method: "POST",
      body: JSON.stringify({ project_ids, force_reanalyze }),
    });
  },
  listAnalysisRuns(projectId: number) {
    return request<AnalysisRun[]>(`/api/projects/${projectId}/analysis-runs`);
  },
  getRunSegments(projectId: number, runId: number) {
    return request<DetectionSegment[]>(
      `/api/projects/${projectId}/analysis-runs/${runId}/segments`
    );
  },
  compareAnalysisRuns(projectId: number, baseRunId: number, targetRunId: number) {
    const qs = new URLSearchParams({
      base_run_id: String(baseRunId),
      target_run_id: String(targetRunId),
    });
    return request<AnalysisCompareResponse>(
      `/api/projects/${projectId}/analysis-runs/compare?${qs.toString()}`
    );
  },
  restoreEditsFromRun(
    projectId: number,
    runId: number,
    options?: { min_duration_sec?: number; max_duration_sec?: number }
  ) {
    return request<{
      restored_count: number;
      min_duration_sec?: number;
      max_duration_sec?: number;
    }>(
      `/api/projects/${projectId}/analysis-runs/${runId}/restore-edits`,
      {
        method: "POST",
        body: options ? JSON.stringify(options) : undefined,
      }
    );
  },
  cancelAnalysisRun(projectId: number, runId: number) {
    return request<{ status: string }>(
      `/api/projects/${projectId}/analysis-runs/${runId}/cancel`,
      { method: "POST" }
    );
  },
  getTaskLogs(projectId: number) {
    return request<TaskLogItem[]>(`/api/projects/${projectId}/task-logs`);
  },
  getProjectSegments(projectId: number) {
    return request<ProjectSegmentsResponse>(`/api/projects/${projectId}/segments`);
  },
  saveProjectSegments(projectId: number, segments: EditSegmentInput[]) {
    return request<ProjectSegmentsResponse>(`/api/projects/${projectId}/segments`, {
      method: "PUT",
      body: JSON.stringify({ segments }),
    });
  },
  confirmProjectReview(projectId: number) {
    return request<ProjectSegmentsResponse>(`/api/projects/${projectId}/confirm-review`, {
      method: "POST",
    });
  },
  previewExport(projectId: number, payload: ExportPreviewRequest) {
    return request<ExportPreviewResponse>(`/api/projects/${projectId}/exports/preview`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  createExportJob(projectId: number, payload: CreateExportRequest) {
    return request<ExportJobDetail>(`/api/projects/${projectId}/exports`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  listExportJobs(params?: {
    project_id?: number;
    status?: string;
    page?: number;
    page_size?: number;
  }) {
    const qs = new URLSearchParams();
    if (params?.project_id) qs.set("project_id", String(params.project_id));
    if (params?.status) qs.set("status", params.status);
    if (params?.page) qs.set("page", String(params.page));
    if (params?.page_size) qs.set("page_size", String(params.page_size));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<ExportJobListResponse>(`/api/exports/jobs${suffix}`);
  },
  retryExportJob(jobId: number) {
    return request<ExportJobDetail>(`/api/exports/jobs/${jobId}/retry`, { method: "POST" });
  },
  cancelExportJob(jobId: number) {
    return request<ExportJobDetail>(`/api/exports/jobs/${jobId}/cancel`, { method: "POST" });
  },
  deleteExportJob(jobId: number) {
    return request<DeleteExportJobResponse>(`/api/exports/jobs/${jobId}`, { method: "DELETE" });
  },
};
