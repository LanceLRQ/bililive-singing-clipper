from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field


class UserOut(BaseModel):
    id: int
    username: str
    role: str
    is_active: bool


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=256)


class AuthResponse(BaseModel):
    user: UserOut


class DirectorySettingsPayload(BaseModel):
    onboarding_completed: bool | None = None
    hf_endpoint: str | None = Field(default=None, max_length=256)
    ffmpeg_path: str | None = Field(default=None, max_length=1024)
    ffprobe_path: str | None = Field(default=None, max_length=1024)
    recording_dir: str | None = None
    export_dir: str | None = None
    export_subfolder_mode: Literal["timestamp_group", "source_video", "flat"] | None = None
    export_naming_template: str | None = Field(default=None, max_length=128)
    export_conflict_policy: Literal["rename", "overwrite", "skip"] | None = None
    ai_model_profile: Literal[
        "smad_plus_ast_selective", "smad_only", "smad_plus_ast_full"
    ] | None = None
    ai_device_preference: Literal["auto", "cuda", "mps", "cpu"] | None = None
    auto_clip_min_duration_sec: int | None = Field(default=None, ge=30, le=3600)
    auto_clip_max_duration_sec: int | None = Field(default=None, ge=60, le=7200)
    recording_filename_pattern: str | None = Field(default=None, max_length=256)
    recording_dir_pattern: str | None = Field(default=None, max_length=256)


class SettingsOut(BaseModel):
    onboarding_completed: bool = True
    hf_endpoint: str = "https://hf-mirror.com"
    ffmpeg_path: str = ""
    ffprobe_path: str = ""
    can_manage_paths: bool
    desktop_mode: bool = False
    allow_any_local_dirs: bool = False
    recording_dir: str | None = None
    export_dir: str | None = None
    allowed_recording_roots: list[str] = Field(default_factory=list)
    allowed_export_roots: list[str] = Field(default_factory=list)
    export_subfolder_mode: str
    export_naming_template: str
    export_conflict_policy: str
    ai_model_profile: str
    ai_device_preference: str
    auto_clip_min_duration_sec: int = 90
    auto_clip_max_duration_sec: int = 360
    recording_filename_pattern: str = ""
    recording_dir_pattern: str = ""


class ParsedRecordingMeta(BaseModel):
    matched: bool = False
    room_id: str | None = None
    streamer_name: str | None = None
    stream_title: str | None = None
    recorded_at: str | None = None
    recorded_date: str | None = None


class TestRecordingPatternRequest(BaseModel):
    filename_pattern: str = Field(default="", max_length=256)
    dir_pattern: str = Field(default="", max_length=256)
    sample_path: str = Field(min_length=1, max_length=512)


class TestRecordingPatternResponse(BaseModel):
    valid: bool
    error: str | None = None
    parsed: ParsedRecordingMeta | None = None


class ValidateDirRequest(BaseModel):
    kind: Literal["recording", "export"]
    path: str = Field(min_length=1, max_length=1024)


class ValidateDirResponse(BaseModel):
    valid: bool
    message: str
    writable: bool | None = None
    readable: bool | None = None


class DirectorySelectNode(BaseModel):
    name: str
    path: str


class DirectoryBrowseResponse(BaseModel):
    kind: Literal["recording", "export"]
    roots: list[str]
    current_path: str
    parent_path: str | None
    directories: list[DirectorySelectNode]


class BreadcrumbItem(BaseModel):
    name: str
    path: str


class FileEntryOut(BaseModel):
    name: str
    relative_path: str
    entry_type: Literal["dir", "file"]
    extension: str
    size: int
    mtime: datetime
    is_supported_media: bool
    project_id: int | None = None
    project_status: str | None = None
    duration_ms: int | None = None
    width: int | None = None
    height: int | None = None
    video_codec: str | None = None
    audio_codec: str | None = None
    last_analyzed_at: datetime | None = None
    segment_count: int = 0
    export_count: int = 0
    parsed: ParsedRecordingMeta | None = None


class FileBrowserResponse(BaseModel):
    kind: Literal["recordings", "exports"]
    current_path: str
    parent_path: str | None
    breadcrumbs: list[BreadcrumbItem]
    total: int
    page: int
    page_size: int
    items: list[FileEntryOut]


class ProbeFileRequest(BaseModel):
    relative_path: str = Field(min_length=1, max_length=1024)
    compute_hash: bool = True


class SourceFileOut(BaseModel):
    id: int
    relative_path: str
    file_name: str
    extension: str
    file_size: int
    sampled_hash: str | None
    hash_algorithm: str | None
    duration_ms: int | None
    width: int | None
    height: int | None
    video_codec: str | None
    audio_codec: str | None
    format_name: str | None
    last_probed_at: datetime | None
    file_missing: bool


class FilePreviewOut(BaseModel):
    relative_path: str
    file_name: str
    title: str
    extension: str
    file_size: int
    duration_ms: int | None = None
    width: int | None = None
    height: int | None = None
    video_codec: str | None = None
    audio_codec: str | None = None
    format_name: str | None = None
    last_probed_at: datetime | None = None
    project_id: int | None = None
    project_status: str | None = None
    parsed: ParsedRecordingMeta | None = None


class AnalyzeFileRequest(BaseModel):
    relative_path: str = Field(min_length=1, max_length=1024)
    force_reanalyze: bool = False
    model_profile: Literal[
        "smad_plus_ast_selective", "smad_only", "smad_plus_ast_full"
    ] | None = None
    device_preference: Literal["auto", "cuda", "mps", "cpu"] | None = None


class AnalyzeFilesBatchRequest(BaseModel):
    relative_paths: list[str] = Field(min_length=1, max_length=100)
    force_reanalyze: bool = False


class CreateProjectsBatchRequest(BaseModel):
    relative_paths: list[str] = Field(min_length=1, max_length=200)


class CreateProjectsFromFolderRequest(BaseModel):
    folder_path: str = Field(default="", max_length=1024)
    recursive: bool = False


class ProjectSummaryOut(BaseModel):
    id: int
    title: str
    status: str
    relative_path: str
    file_name: str
    extension: str
    file_size: int
    duration_ms: int | None
    width: int | None
    height: int | None
    video_codec: str | None
    audio_codec: str | None
    last_analyzed_at: datetime | None
    last_exported_at: datetime | None
    confirmed_at: datetime | None
    cache_stale_reason: str | None
    detection_count: int
    edit_segment_count: int
    confirmed_segment_count: int
    export_job_count: int
    parsed: ParsedRecordingMeta | None = None
    created_at: datetime
    updated_at: datetime


class BatchProjectResponse(BaseModel):
    created_count: int
    existing_count: int
    projects: list[ProjectSummaryOut]


class ProjectListResponse(BaseModel):
    total: int
    page: int
    page_size: int
    items: list[ProjectSummaryOut]


class AnalysisRunOut(BaseModel):
    id: int
    version: int
    model_profile: str
    model_names: list[str]
    device_used: str | None
    status: str
    progress: float
    current_chunk: int = 0
    total_chunks: int = 0
    summary_json: dict | None = None
    error_message: str | None
    started_at: datetime | None
    finished_at: datetime | None
    created_at: datetime


class DetectionSegmentOut(BaseModel):
    id: int
    segment_index: int
    start_ms: int
    end_ms: int
    label: str
    confidence: float
    model_name: str
    needs_review: bool


class EditSegmentOut(BaseModel):
    id: int
    source_detection_id: int | None
    sort_order: int
    title: str
    start_ms: int
    end_ms: int
    label: str
    is_manually_modified: bool
    is_confirmed: bool
    is_false_positive: bool
    notes: str | None


class ExportJobOut(BaseModel):
    id: int
    project_id: int
    confirmed_by_user: bool
    output_subfolder: str
    export_mode: str
    video_codec: str
    audio_codec: str
    status: str
    total_items: int
    completed_items: int
    failed_items: int
    progress: float = 0.0
    eta_seconds: int | None = None
    created_at: datetime
    finished_at: datetime | None


class ProjectDetailOut(BaseModel):
    project: ProjectSummaryOut
    source_file: SourceFileOut
    analysis_runs: list[AnalysisRunOut]
    detection_segments: list[DetectionSegmentOut]
    edit_segments: list[EditSegmentOut]
    export_jobs: list[ExportJobOut]


class DashboardSummaryOut(BaseModel):
    total_projects: int
    status_counts: dict[str, int]
    recent_projects: list[ProjectSummaryOut]


class SystemStatusOut(BaseModel):
    ffmpeg_path: str | None = None
    ffprobe_path: str | None = None
    app_name: str
    desktop_mode: bool = False
    task_executor: str = "celery"
    ai_runtime_available: bool = False
    db_ok: bool
    redis_ok: bool
    ffmpeg_available: bool
    ffprobe_available: bool
    ffmpeg_version: str | None
    gpu_available: bool
    gpus: list[dict]
    active_compute_device: str


class ModelStatusItem(BaseModel):
    key: str
    repo_id: str
    display_name: str
    role: str
    required: bool
    status: Literal["bundled", "cached", "downloading", "missing", "error"]
    source: Literal["bundled", "cached", "none"]
    size_bytes: int
    expected_size_bytes: int
    progress: float = Field(ge=0, le=1)
    downloaded_bytes: int
    local_path: str | None = None
    error_message: str | None = None


class ModelsStatusResponse(BaseModel):
    models: list[ModelStatusItem]
    downloading: bool
    hf_endpoint: str
    ai_runtime_available: bool


class DownloadModelsRequest(BaseModel):
    model_keys: list[Literal["smad", "ast"]] | None = None
    hf_endpoint: str | None = Field(default=None, max_length=256)


class WaveformResponse(BaseModel):
    status: Literal["ready", "missing", "queued"]
    window_ms: int
    sample_count: int
    duration_ms: int
    peaks: list[float]


class StartAnalysisRequest(BaseModel):
    force_reanalyze: bool = False
    model_profile: Literal[
        "smad_plus_ast_selective", "smad_only", "smad_plus_ast_full"
    ] | None = None
    device_preference: Literal["auto", "cuda", "mps", "cpu"] | None = None


class BatchAnalyzeRequest(BaseModel):
    project_ids: list[int] = Field(min_length=1, max_length=100)
    force_reanalyze: bool = False


class StartAnalysisResponse(BaseModel):
    project_id: int
    run: AnalysisRunOut
    reused_cache: bool
    message: str


class RestoreEditsRequest(BaseModel):
    min_duration_sec: int | None = Field(default=None, ge=30, le=3600)
    max_duration_sec: int | None = Field(default=None, ge=60, le=7200)


class AnalysisCompareSummary(BaseModel):
    run_id: int
    version: int
    model_profile: str
    singing_count: int
    acapella_count: int
    unknown_review_count: int
    singing_duration_ms: int
    created_at: datetime


class AnalysisCompareResponse(BaseModel):
    base: AnalysisCompareSummary
    target: AnalysisCompareSummary
    base_segments: list[DetectionSegmentOut]
    target_segments: list[DetectionSegmentOut]
    delta_singing_count: int
    delta_singing_duration_ms: int


class TaskLogOut(BaseModel):
    id: int
    task_type: str
    celery_task_id: str | None
    level: str
    message: str
    created_at: datetime


class EditSegmentViewOut(EditSegmentOut):
    is_exported: bool = False
    export_count: int = 0


class EditSegmentInput(BaseModel):
    id: int | None = None
    source_detection_id: int | None = None
    title: str = Field(default="", max_length=255)
    start_ms: int = Field(ge=0)
    end_ms: int = Field(gt=0)
    label: str = Field(default="singing", max_length=32)
    is_manually_modified: bool = False
    is_confirmed: bool = False
    is_false_positive: bool = False
    notes: str | None = None


class ReplaceEditSegmentsRequest(BaseModel):
    segments: list[EditSegmentInput]


class MergeSegmentsRequest(BaseModel):
    segment_ids: list[int] = Field(min_length=2, max_length=50)
    title: str | None = Field(default=None, max_length=255)


class SplitSegmentRequest(BaseModel):
    split_at_ms: int = Field(gt=0)


class ProjectSegmentsResponse(BaseModel):
    project_id: int
    project_status: str
    detection_segments: list[DetectionSegmentOut]
    edit_segments: list[EditSegmentViewOut]


class ExportPreviewRequest(BaseModel):
    segment_ids: list[int] | None = None
    export_mode: Literal["encode", "copy", "audio_only"] = "encode"
    video_codec: str = "h264"
    audio_codec: str = "aac"
    crf: int = Field(default=23, ge=0, le=51)
    conflict_policy: Literal["rename", "overwrite", "skip"] | None = None
    output_subfolder: str | None = Field(default=None, max_length=128)


class ExportPreviewItem(BaseModel):
    edit_segment_id: int
    title: str
    start_ms: int
    end_ms: int
    duration_ms: int
    relative_output_path: str
    conflict_exists: bool


class ExportPreviewResponse(BaseModel):
    project_id: int
    output_subfolder: str
    export_mode: str
    video_codec: str
    audio_codec: str
    conflict_policy: str
    keyframe_warning: str | None = None
    items: list[ExportPreviewItem]


class CreateExportRequest(ExportPreviewRequest):
    confirmed_by_user: bool = False


class ExportFileOut(BaseModel):
    id: int
    edit_segment_id: int | None
    relative_output_path: str
    file_size: int | None
    duration_ms: int | None
    status: str
    verified_ok: bool
    error_message: str | None
    progress: float = 0.0
    eta_seconds: int | None = None
    target_duration_ms: int | None = None


class ExportJobDetailOut(ExportJobOut):
    project_title: str
    crf: int | None
    conflict_policy: str
    error_message: str | None
    started_at: datetime | None
    files: list[ExportFileOut] = Field(default_factory=list)


class ExportJobListResponse(BaseModel):
    total: int
    page: int
    page_size: int
    items: list[ExportJobDetailOut]


class DeleteExportJobResponse(BaseModel):
    deleted: bool = True
    files_preserved: bool = True


class DesktopResolvePathResponse(BaseModel):
    absolute_path: str
    is_dir: bool




