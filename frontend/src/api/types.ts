export interface User {
  id: number;
  username: string;
  role: "admin" | "user" | string;
  is_active: boolean;
}

export interface ParsedRecordingMeta {
  matched: boolean;
  room_id: string | null;
  streamer_name: string | null;
  stream_title: string | null;
  recorded_at: string | null;
  recorded_date: string | null;
}

export interface TestRecordingPatternResponse {
  valid: boolean;
  error: string | null;
  parsed: ParsedRecordingMeta | null;
}

export interface SettingsData {
  onboarding_completed: boolean;
  hf_endpoint: string;
  ffmpeg_path: string;
  ffprobe_path: string;
  can_manage_paths: boolean;
  desktop_mode: boolean;
  allow_any_local_dirs: boolean;
  recording_dir: string | null;
  export_dir: string | null;
  allowed_recording_roots: string[];
  allowed_export_roots: string[];
  export_subfolder_mode: "timestamp_group" | "source_video" | "flat";
  export_naming_template: string;
  export_conflict_policy: "rename" | "overwrite" | "skip";
  ai_model_profile: "smad_plus_ast_selective" | "smad_only" | "smad_plus_ast_full";
  ai_device_preference: "auto" | "cuda" | "mps" | "cpu";
  auto_clip_min_duration_sec: number;
  auto_clip_max_duration_sec: number;
  recording_filename_pattern: string;
  recording_dir_pattern: string;
}

export interface ValidateDirResponse {
  valid: boolean;
  message: string;
  writable: boolean | null;
  readable: boolean | null;
}

export interface DirectoryBrowseResponse {
  kind: "recording" | "export";
  roots: string[];
  current_path: string;
  parent_path: string | null;
  directories: { name: string; path: string }[];
}

export interface BreadcrumbItem {
  name: string;
  path: string;
}

export interface FileEntry {
  name: string;
  relative_path: string;
  entry_type: "dir" | "file";
  extension: string;
  size: number;
  mtime: string;
  is_supported_media: boolean;
  project_id: number | null;
  project_status: string | null;
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  video_codec: string | null;
  audio_codec: string | null;
  last_analyzed_at: string | null;
  segment_count: number;
  export_count: number;
  parsed?: ParsedRecordingMeta | null;
}

export interface FileBrowserResponse {
  kind: "recordings" | "exports";
  current_path: string;
  parent_path: string | null;
  breadcrumbs: BreadcrumbItem[];
  total: number;
  page: number;
  page_size: number;
  items: FileEntry[];
}

export interface SourceFile {
  id: number;
  relative_path: string;
  file_name: string;
  extension: string;
  file_size: number;
  sampled_hash: string | null;
  hash_algorithm: string | null;
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  video_codec: string | null;
  audio_codec: string | null;
  format_name: string | null;
  last_probed_at: string | null;
  file_missing: boolean;
}

export interface FilePreviewData {
  relative_path: string;
  file_name: string;
  title: string;
  extension: string;
  file_size: number;
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  video_codec: string | null;
  audio_codec: string | null;
  format_name: string | null;
  last_probed_at: string | null;
  project_id: number | null;
  project_status: string | null;
  parsed?: ParsedRecordingMeta | null;
}

export interface ProjectSummary {
  id: number;
  title: string;
  status: string;
  relative_path: string;
  file_name: string;
  extension: string;
  file_size: number;
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  video_codec: string | null;
  audio_codec: string | null;
  last_analyzed_at: string | null;
  last_exported_at: string | null;
  confirmed_at: string | null;
  cache_stale_reason: string | null;
  detection_count: number;
  edit_segment_count: number;
  confirmed_segment_count: number;
  export_job_count: number;
  parsed?: ParsedRecordingMeta | null;
  created_at: string;
  updated_at: string;
}

export interface BatchProjectResponse {
  created_count: number;
  existing_count: number;
  projects: ProjectSummary[];
}

export interface ProjectListResponse {
  total: number;
  page: number;
  page_size: number;
  items: ProjectSummary[];
}

export interface AnalysisRun {
  id: number;
  version: number;
  model_profile: string;
  model_names: string[];
  device_used: string | null;
  status: string;
  progress: number;
  current_chunk: number;
  total_chunks: number;
  summary_json: Record<string, number> | null;
  error_message: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
}

export interface DetectionSegment {
  id: number;
  segment_index: number;
  start_ms: number;
  end_ms: number;
  label: string;
  confidence: number;
  model_name: string;
  needs_review: boolean;
}

export interface EditSegment {
  id: number;
  source_detection_id: number | null;
  sort_order: number;
  title: string;
  start_ms: number;
  end_ms: number;
  label: string;
  is_manually_modified: boolean;
  is_confirmed: boolean;
  is_false_positive: boolean;
  notes: string | null;
}

export interface ExportJob {
  id: number;
  project_id: number;
  confirmed_by_user: boolean;
  output_subfolder: string;
  export_mode: string;
  video_codec: string;
  audio_codec: string;
  status: string;
  total_items: number;
  completed_items: number;
  failed_items: number;
  progress: number;
  eta_seconds: number | null;
  created_at: string;
  finished_at: string | null;
}

export interface ProjectDetail {
  project: ProjectSummary;
  source_file: SourceFile;
  analysis_runs: AnalysisRun[];
  detection_segments: DetectionSegment[];
  edit_segments: EditSegment[];
  export_jobs: ExportJob[];
}

export interface DashboardSummary {
  total_projects: number;
  status_counts: Record<string, number>;
  recent_projects: ProjectSummary[];
}

export interface GpuInfo {
  index: number;
  name: string;
  memory_total_mb: number;
  memory_used_mb: number;
  memory_free_mb: number;
  utilization_pct: number;
}

export interface SystemStatus {
  app_name: string;
  desktop_mode: boolean;
  task_executor: "local" | "celery";
  ai_runtime_available: boolean;
  db_ok: boolean;
  redis_ok: boolean;
  ffmpeg_available: boolean;
  ffprobe_available: boolean;
  ffmpeg_version: string | null;
  ffmpeg_path: string | null;
  ffprobe_path: string | null;
  gpu_available: boolean;
  gpus: GpuInfo[];
  active_compute_device: string;
}

export interface ModelStatusItem {
  key: string;
  repo_id: string;
  display_name: string;
  role: string;
  required: boolean;
  status: "bundled" | "cached" | "downloading" | "missing" | "error";
  source: "bundled" | "cached" | "none";
  size_bytes: number;
  expected_size_bytes: number;
  progress: number;
  downloaded_bytes: number;
  local_path: string | null;
  error_message: string | null;
}

export interface ModelsStatusResponse {
  models: ModelStatusItem[];
  downloading: boolean;
  hf_endpoint: string;
  ai_runtime_available: boolean;
}

export interface WaveformData {
  status: "ready" | "missing" | "queued";
  window_ms: number;
  sample_count: number;
  duration_ms: number;
  peaks: number[];
}

export interface StartAnalysisResponse {
  project_id: number;
  run: AnalysisRun;
  reused_cache: boolean;
  message: string;
}

export interface AnalysisCompareSummary {
  run_id: number;
  version: number;
  model_profile: string;
  singing_count: number;
  acapella_count: number;
  unknown_review_count: number;
  singing_duration_ms: number;
  created_at: string;
}

export interface AnalysisCompareResponse {
  base: AnalysisCompareSummary;
  target: AnalysisCompareSummary;
  base_segments: DetectionSegment[];
  target_segments: DetectionSegment[];
  delta_singing_count: number;
  delta_singing_duration_ms: number;
}

export interface TaskLogItem {
  id: number;
  task_type: string;
  celery_task_id: string | null;
  level: string;
  message: string;
  created_at: string;
}

export interface EditSegmentView extends EditSegment {
  is_exported: boolean;
  export_count: number;
}

export interface EditSegmentInput {
  id?: number | null;
  source_detection_id?: number | null;
  title: string;
  start_ms: number;
  end_ms: number;
  label: string;
  is_manually_modified: boolean;
  is_confirmed: boolean;
  is_false_positive: boolean;
  notes?: string | null;
}

export interface ProjectSegmentsResponse {
  project_id: number;
  project_status: string;
  detection_segments: DetectionSegment[];
  edit_segments: EditSegmentView[];
}

export interface ExportPreviewRequest {
  segment_ids?: number[];
  export_mode: "encode" | "copy" | "audio_only";
  video_codec: string;
  audio_codec: string;
  crf: number;
  conflict_policy?: "rename" | "overwrite" | "skip";
  output_subfolder?: string;
}

export interface ExportPreviewItem {
  edit_segment_id: number;
  title: string;
  start_ms: number;
  end_ms: number;
  duration_ms: number;
  relative_output_path: string;
  conflict_exists: boolean;
}

export interface ExportPreviewResponse {
  project_id: number;
  output_subfolder: string;
  export_mode: string;
  video_codec: string;
  audio_codec: string;
  conflict_policy: string;
  keyframe_warning: string | null;
  items: ExportPreviewItem[];
}

export interface CreateExportRequest extends ExportPreviewRequest {
  confirmed_by_user: boolean;
}

export interface ExportFileItem {
  id: number;
  edit_segment_id: number | null;
  relative_output_path: string;
  file_size: number | null;
  duration_ms: number | null;
  status: string;
  verified_ok: boolean;
  error_message: string | null;
  progress: number;
  eta_seconds: number | null;
  target_duration_ms: number | null;
}

export interface ExportJobDetail extends ExportJob {
  project_title: string;
  crf: number | null;
  conflict_policy: string;
  error_message: string | null;
  started_at: string | null;
  files: ExportFileItem[];
}

export interface ExportJobListResponse {
  total: number;
  page: number;
  page_size: number;
  items: ExportJobDetail[];
}

export interface DeleteExportJobResponse {
  deleted: boolean;
  files_preserved: boolean;
}

export interface DesktopResolvePathResponse {
  absolute_path: string;
  is_dir: boolean;
}
