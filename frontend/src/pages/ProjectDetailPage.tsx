import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  GitCompare,
  RefreshCw,
  Scissors,
  Sparkles,
  Square,
  Terminal,
  Trash2,
} from "lucide-react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError } from "@/api/client";
import { AnalysisCompareModal } from "@/components/AnalysisCompareModal";
import { ClipEditorPanel } from "@/components/ClipEditorPanel";
import { ClipRegionList } from "@/components/ClipRegionList";
import { ExportConfirmModal } from "@/components/ExportConfirmModal";
import { StatusBadge } from "@/components/StatusBadge";
import { StudioTimeline } from "@/components/StudioTimeline";
import { VideoPlayer, type VideoPlayerHandle } from "@/components/VideoPlayer";
import { AI_RUNTIME_HINT, useDesktopAiAvailable } from "@/lib/desktopQueries";
import { resolvePreviewStreamUrl, resolveStreamUrl } from "@/lib/desktop";
import { getClipColor } from "@/lib/clipColors";
import { formatBytes, formatDateTime, formatDuration, formatEta } from "@/lib/format";
import { useTimelineStore } from "@/store/timelineStore";

export function ProjectDetailPage() {
  const { projectId } = useParams<{ projectId?: string }>();
  const [searchParams] = useSearchParams();
  const previewPath = searchParams.get("path")?.trim() ?? "";
  const id = projectId ? Number(projectId) : NaN;
  const isProjectMode = Number.isFinite(id) && id > 0;
  const isPreviewMode = !isProjectMode && Boolean(previewPath);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const playerRef = useRef<VideoPlayerHandle | null>(null);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [mediaDurationSec, setMediaDurationSec] = useState(0);
  const [previewStopMs, setPreviewStopMs] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showReanalyzeConfirm, setShowReanalyzeConfirm] = useState(false);
  const [showAutoGenModal, setShowAutoGenModal] = useState(false);
  const [autoMinSec, setAutoMinSec] = useState(120);
  const [autoMaxSec, setAutoMaxSec] = useState(300);
  const [saveAsDefaultBounds, setSaveAsDefaultBounds] = useState(true);
  const [autoGenError, setAutoGenError] = useState<string | null>(null);
  const [showExportModal, setShowExportModal] = useState(false);
  const [exportSegmentIds, setExportSegmentIds] = useState<number[] | undefined>(undefined);
  const [compareIds, setCompareIds] = useState<{ base: number; target: number } | null>(null);
  const [rightTab, setRightTab] = useState<"clips" | "logs">("clips");

  const {
    items: editItems,
    activeKey,
    dirty,
    initFromServer,
    stepSelection,
    commitUpdate,
    deleteSegment,
    splitAt,
    mergeSelected,
    undo,
    redo,
    toSavePayload,
  } = useTimelineStore();

  const loadedProjectIdRef = useRef<number | null>(null);
  const completionTrackerRef = useRef<{
    projectId: number;
    wasAnalysisActive: boolean;
    wasExportActive: boolean;
    latestCompletedRunId: number | null;
  } | null>(null);

  const { data, isLoading, error, dataUpdatedAt: projectUpdatedAt } = useQuery({
    queryKey: ["project", id],
    queryFn: () => api.getProjectDetail(id),
    enabled: isProjectMode,
    refetchInterval: (query) => {
      const d = query.state.data;
      if (!d) return false;
      const status = d.project.status;
      const hasRunningExport =
        status === "queued_export" ||
        status === "exporting" ||
        d.export_jobs.some((j) => j.status === "queued" || j.status === "running");
      if (hasRunningExport) return 1000;
      const hasRunningAnalysis =
        status === "queued_analysis" ||
        status === "analyzing" ||
        d.analysis_runs.some((r) => r.status === "queued" || r.status === "running");
      if (hasRunningAnalysis) return 2500;
      return false;
    },
  });

  const { data: segmentsData, dataUpdatedAt: segmentsUpdatedAt } = useQuery({
    queryKey: ["project", id, "segments"],
    queryFn: () => api.getProjectSegments(id),
    enabled: isProjectMode,
  });

  const filePreviewQuery = useQuery({
    queryKey: ["file-preview", previewPath],
    queryFn: () => api.getFilePreview(previewPath),
    enabled: isPreviewMode,
  });

  useEffect(() => {
    const existingProjectId = filePreviewQuery.data?.project_id;
    if (isPreviewMode && existingProjectId) {
      navigate(`/projects/${existingProjectId}`, { replace: true });
    }
  }, [isPreviewMode, filePreviewQuery.data?.project_id, navigate]);

  useEffect(() => {
    if (!isPreviewMode) return;
    loadedProjectIdRef.current = null;
    initFromServer([]);
    setCurrentTimeSec(0);
    setMediaDurationSec(0);
    setPreviewStopMs(null);
    setNotice(null);
  }, [isPreviewMode, previewPath, initFromServer]);

  useEffect(() => {
    if (!isProjectMode) return;
    if (!segmentsData) {
      if (loadedProjectIdRef.current !== null && loadedProjectIdRef.current !== id) {
        initFromServer([]);
      }
      return;
    }
    const switchedProject = loadedProjectIdRef.current !== id;
    if (switchedProject || !dirty) {
      initFromServer(segmentsData.edit_segments);
      loadedProjectIdRef.current = id;
    }
  }, [isProjectMode, id, segmentsData, dirty, initFromServer]);

  useEffect(() => {
    if (!isProjectMode || !data) return;
    const isAnalysisActive =
      ["queued_analysis", "analyzing"].includes(data.project.status) ||
      data.analysis_runs.some((r) => r.status === "queued" || r.status === "running");
    const isExportActive =
      ["queued_export", "exporting"].includes(data.project.status) ||
      data.export_jobs.some((j) => j.status === "queued" || j.status === "running");
    const latestRun = data.analysis_runs[0];
    const latestCompletedRun = data.analysis_runs.find((r) => r.status === "completed") ?? null;
    const latestCompletedRunId = latestCompletedRun?.id ?? null;

    const prev = completionTrackerRef.current;
    if (!prev || prev.projectId !== id) {
      completionTrackerRef.current = {
        projectId: id,
        wasAnalysisActive: isAnalysisActive,
        wasExportActive: isExportActive,
        latestCompletedRunId,
      };
      return;
    }

    const analysisJustFinished =
      (prev.wasAnalysisActive && !isAnalysisActive) ||
      (latestCompletedRunId !== null && latestCompletedRunId !== prev.latestCompletedRunId);

    if (analysisJustFinished) {
      void queryClient.invalidateQueries({ queryKey: ["project", id, "segments"] });
      void queryClient.invalidateQueries({ queryKey: ["project", id, "task-logs"] });
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard", "summary"] });
      void queryClient.invalidateQueries({ queryKey: ["files", "recordings"] });
      if (latestRun?.status === "completed") {
        setNotice(`AI 识别 v${latestRun.version} 已完成，已自动刷新识别结果与剪辑区间。`);
      } else if (latestRun?.status === "failed") {
        setNotice(`AI 识别失败：${latestRun.error_message || "请查看后台任务日志"}`);
      } else if (latestRun?.status === "cancelled") {
        setNotice("AI 识别任务已取消。");
      }
    }

    const exportJustFinished = prev.wasExportActive && !isExportActive;
    if (exportJustFinished) {
      void queryClient.invalidateQueries({ queryKey: ["project", id, "segments"] });
      void queryClient.invalidateQueries({ queryKey: ["project", id, "task-logs"] });
      void queryClient.invalidateQueries({ queryKey: ["exports", "jobs"] });
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard", "summary"] });
    }

    completionTrackerRef.current = {
      projectId: id,
      wasAnalysisActive: isAnalysisActive,
      wasExportActive: isExportActive,
      latestCompletedRunId,
    };
  }, [isProjectMode, data, id, queryClient]);

  const { data: waveform } = useQuery({
    queryKey: ["project", id, "waveform"],
    queryFn: () => api.getProjectWaveform(id),
    enabled: isProjectMode,
  });

  const { data: appSettings } = useQuery({
    queryKey: ["settings"],
    queryFn: api.getSettings,
  });
  const aiAvailable = useDesktopAiAvailable();
  const defaultMinSec = appSettings?.auto_clip_min_duration_sec ?? 120;
  const defaultMaxSec = appSettings?.auto_clip_max_duration_sec ?? 300;

  const { data: taskLogs } = useQuery({
    queryKey: ["project", id, "task-logs"],
    queryFn: () => api.getTaskLogs(id),
    enabled: isProjectMode,
    refetchInterval: () => {
      const status = data?.project.status;
      const activeByStatus = Boolean(
        status && ["queued_analysis", "analyzing", "queued_export", "exporting"].includes(status)
      );
      const activeByRun = Boolean(
        data?.analysis_runs.some((r) => r.status === "queued" || r.status === "running")
      );
      const activeByJob = Boolean(
        data?.export_jobs.some((j) => j.status === "queued" || j.status === "running")
      );
      return activeByStatus || activeByRun || activeByJob ? 2500 : false;
    },
  });

  const activeRun = data?.analysis_runs.find((r) => ["queued", "running"].includes(r.status));
  const completedRuns = data?.analysis_runs.filter((r) => r.status === "completed") ?? [];
  const serverEditCount =
    segmentsData?.edit_segments.length ?? data?.edit_segments.length ?? 0;
  const clippingEnabled = isProjectMode && (completedRuns.length > 0 || serverEditCount > 0);
  const clippingDisabledReason = isPreviewMode
    ? "请先点击「开始 AI 识别」建档并完成分析后启用切片功能"
    : activeRun
      ? "AI 识别进行中，完成后自动启用切片功能"
      : "请先完成 AI 识别后启用切片功能";

  const handleClearPreviewStop = useCallback(() => {
    setPreviewStopMs(null);
  }, []);

  const handleSeek = useCallback((sec: number) => {
    setPreviewStopMs(null);
    playerRef.current?.seekTo(Math.max(0, sec), { fromUser: true });
  }, []);

  const handlePlayRange = useCallback(
    (startMs: number, endMs: number) => {
      if (!clippingEnabled) return;
      const player = playerRef.current;
      if (!player) return;
      setPreviewStopMs(endMs);
      player.seekTo(Math.max(0, startMs / 1000), {
        preservePlaying: true,
        fromUser: false,
      });
    },
    [clippingEnabled]
  );

  const handleStopPreview = useCallback(() => {
    playerRef.current?.pause();
    setPreviewStopMs(null);
  }, []);

  // Auto-pause at clip preview end
  useEffect(() => {
    if (previewStopMs === null) return;
    if (currentTimeSec * 1000 >= previewStopMs) {
      playerRef.current?.pause();
      setPreviewStopMs(null);
    }
  }, [currentTimeSec, previewStopMs]);

  const probeMutation = useMutation({
    mutationFn: (relPath: string) => api.probeFile(relPath, true),
    onSuccess: () => {
      if (isProjectMode) {
        queryClient.invalidateQueries({ queryKey: ["project", id] });
      }
      if (isPreviewMode) {
        queryClient.invalidateQueries({ queryKey: ["file-preview", previewPath] });
      }
      queryClient.invalidateQueries({ queryKey: ["files", "recordings"] });
      setNotice("已刷新视频元数据与采样指纹。");
    },
    onError: (err) => {
      setNotice(err instanceof ApiError ? err.message : "读取元数据失败");
    },
  });

  const startPreviewAnalysisMutation = useMutation({
    mutationFn: () => api.analyzeFile({ relative_path: previewPath }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["files", "recordings"] });
      queryClient.invalidateQueries({ queryKey: ["projects"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard", "summary"] });
      queryClient.invalidateQueries({ queryKey: ["file-preview", previewPath] });
      navigate(`/projects/${res.project_id}`, { replace: true });
    },
    onError: (err) => {
      setNotice(err instanceof ApiError ? err.message : "建档并启动识别失败");
    },
  });

  const waveformMutation = useMutation({
    mutationFn: () => api.generateProjectWaveform(id, true),
    onSuccess: (res) => {
      queryClient.setQueryData(["project", id, "waveform"], res);
    },
  });

  const analyzeMutation = useMutation({
    mutationFn: (forceReanalyze: boolean) =>
      api.analyzeProject(id, { force_reanalyze: forceReanalyze }),
    onSuccess: (res) => {
      setShowReanalyzeConfirm(false);
      setNotice(res.message);
      queryClient.invalidateQueries({ queryKey: ["project", id] });
      queryClient.invalidateQueries({ queryKey: ["project", id, "segments"] });
      queryClient.invalidateQueries({ queryKey: ["project", id, "task-logs"] });
    },
    onError: (err) => {
      setNotice(err instanceof ApiError ? err.message : "发起识别任务失败");
    },
  });

  const saveSegmentsMutation = useMutation({
    mutationFn: () => api.saveProjectSegments(id, toSavePayload()),
    onSuccess: (res) => {
      initFromServer(res.edit_segments);
      queryClient.setQueryData(["project", id, "segments"], res);
      queryClient.invalidateQueries({ queryKey: ["project", id] });
      setNotice("已保存人工剪辑区间。");
    },
    onError: (err) => {
      setNotice(err instanceof ApiError ? err.message : "保存剪辑区间失败");
    },
  });

  const cancelRunMutation = useMutation({
    mutationFn: (runId: number) => api.cancelAnalysisRun(id, runId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["project", id] });
      setNotice("已发送取消识别请求。");
    },
  });

  const restoreMutation = useMutation({
    mutationFn: async ({
      runId,
      minSec,
      maxSec,
      syncDefault,
    }: {
      runId: number;
      minSec: number;
      maxSec: number;
      syncDefault: boolean;
    }) => {
      if (syncDefault && appSettings?.can_manage_paths) {
        const updated = await api.updateSettings({
          auto_clip_min_duration_sec: minSec,
          auto_clip_max_duration_sec: maxSec,
        });
        queryClient.setQueryData(["settings"], updated);
      }
      return api.restoreEditsFromRun(id, runId, {
        min_duration_sec: minSec,
        max_duration_sec: maxSec,
      });
    },
    onSuccess: async (res) => {
      setShowAutoGenModal(false);
      setAutoGenError(null);
      const fresh = await api.getProjectSegments(id);
      initFromServer(fresh.edit_segments);
      queryClient.setQueryData(["project", id, "segments"], fresh);
      queryClient.invalidateQueries({ queryKey: ["project", id] });
      queryClient.invalidateQueries({ queryKey: ["project", id, "task-logs"] });
      const rangeText =
        res.min_duration_sec && res.max_duration_sec
          ? `（${res.min_duration_sec}–${res.max_duration_sec} 秒）`
          : "";
      setNotice(`已根据 AI 密集唱歌区${rangeText}生成 ${res.restored_count} 个剪辑区间。`);
    },
    onError: (err) => {
      setAutoGenError(err instanceof ApiError ? err.message : "自动生成剪辑区间失败");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.deleteProject(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["projects"] });
      navigate("/projects", { replace: true });
    },
  });

  const activeSegment = editItems.find((i) => i.clientKey === activeKey) ?? null;
  const activeIndex = activeSegment
    ? editItems.findIndex((i) => i.clientKey === activeSegment.clientKey)
    : -1;

  const handleOpenExport = async (targetClientKey?: string) => {
    if (!isProjectMode || !clippingEnabled || editItems.length === 0) return;
    const targetIdx = targetClientKey
      ? editItems.findIndex((i) => i.clientKey === targetClientKey)
      : -1;
    if (targetClientKey && targetIdx < 0) return;

    let latestSegments = segmentsData?.edit_segments ?? [];
    if (
      dirty ||
      editItems.some((i) => i.id == null) ||
      latestSegments.length !== editItems.length
    ) {
      const res = await saveSegmentsMutation.mutateAsync();
      latestSegments = res.edit_segments;
    }

    if (targetClientKey) {
      const targetItem = editItems[targetIdx];
      const matched =
        (targetItem.id ? latestSegments.find((s) => s.id === targetItem.id) : undefined) ??
        latestSegments.find(
          (s) => s.start_ms === targetItem.start_ms && s.end_ms === targetItem.end_ms
        ) ??
        latestSegments[targetIdx];
      if (!matched) {
        setNotice("未找到可导出的剪辑区间，请先保存后重试。");
        return;
      }
      setExportSegmentIds([matched.id]);
    } else {
      const allIds = latestSegments.map((s) => s.id).filter((sid) => sid > 0);
      if (allIds.length === 0) {
        setNotice("没有可导出的剪辑区间。");
        return;
      }
      setExportSegmentIds(allIds);
    }

    setShowExportModal(true);
  };

  // Global keyboard shortcuts when focus is outside inputs
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if (e.key === " ") {
        e.preventDefault();
        playerRef.current?.togglePlay();
        return;
      }

      if (!clippingEnabled) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (dirty) saveSegmentsMutation.mutate();
        return;
      }
      if (e.key === "[") {
        const prev = stepSelection(-1);
        if (prev) handlePlayRange(prev.start_ms, prev.end_ms);
      } else if (e.key === "]") {
        const next = stepSelection(1);
        if (next) handlePlayRange(next.start_ms, next.end_ms);
      } else if (e.key.toLowerCase() === "i" && activeSegment) {
        const ms = Math.round(currentTimeSec * 1000);
        if (ms <= activeSegment.end_ms - 1000) {
          commitUpdate(activeSegment.clientKey, { start_ms: ms });
        }
      } else if (e.key.toLowerCase() === "o" && activeSegment) {
        const ms = Math.round(currentTimeSec * 1000);
        if (ms >= activeSegment.start_ms + 1000) {
          commitUpdate(activeSegment.clientKey, { end_ms: ms });
        }
      } else if (e.key.toLowerCase() === "s" && activeSegment) {
        splitAt(activeSegment.clientKey, Math.round(currentTimeSec * 1000));
      } else if (e.key.toLowerCase() === "m") {
        mergeSelected();
      } else if ((e.key === "Delete" || e.key === "Backspace") && activeSegment) {
        e.preventDefault();
        deleteSegment(activeSegment.clientKey);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    clippingEnabled,
    activeSegment,
    currentTimeSec,
    dirty,
    undo,
    redo,
    stepSelection,
    handlePlayRange,
    commitUpdate,
    deleteSegment,
    splitAt,
    mergeSelected,
    saveSegmentsMutation,
  ]);

  if (!isProjectMode && !isPreviewMode) {
    return (
      <div className="p-6 space-y-3">
        <Link to="/files" className="inline-flex items-center gap-1 text-xs text-[var(--accent)]">
          <ArrowLeft className="h-3.5 w-3.5" /> 返回录制目录
        </Link>
        <div className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-surface)] p-4 text-sm text-[var(--danger-fg)]">
          缺少项目编号或预览文件路径。
        </div>
      </div>
    );
  }

  if (isProjectMode && isLoading) {
    return <div className="p-6 text-sm text-[var(--muted)]">正在加载项目工作区...</div>;
  }

  if (isProjectMode && (error || !data)) {
    return (
      <div className="p-6 space-y-3">
        <Link to="/projects" className="inline-flex items-center gap-1 text-xs text-[var(--accent)]">
          <ArrowLeft className="h-3.5 w-3.5" /> 返回分析结果
        </Link>
        <div className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-surface)] p-4 text-sm text-[var(--danger-fg)]">
          未找到该项目或加载失败。
        </div>
      </div>
    );
  }

  if (isPreviewMode && filePreviewQuery.isLoading) {
    return <div className="p-6 text-sm text-[var(--muted)]">正在加载视频预览...</div>;
  }

  if (isPreviewMode && (filePreviewQuery.error || !filePreviewQuery.data)) {
    return (
      <div className="p-6 space-y-3">
        <Link to="/files" className="inline-flex items-center gap-1 text-xs text-[var(--accent)]">
          <ArrowLeft className="h-3.5 w-3.5" /> 返回录制目录
        </Link>
        <div className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-surface)] p-4 text-sm text-[var(--danger-fg)]">
          未找到该视频文件或无法预览。
        </div>
      </div>
    );
  }

  const project = isProjectMode ? data!.project : null;
  const sourceFile = isProjectMode ? data!.source_file : null;
  const previewData = isPreviewMode ? filePreviewQuery.data! : null;
  const detectionSegments = data?.detection_segments ?? [];
  const exportJobs = data?.export_jobs ?? [];

  const effectiveDetections =
    isProjectMode && segmentsData && segmentsUpdatedAt > projectUpdatedAt
      ? segmentsData.detection_segments
      : detectionSegments;

  const detMaxSec =
    effectiveDetections.length > 0
      ? Math.max(...effectiveDetections.map((d) => d.end_ms)) / 1000
      : 0;
  const probedDurationMs = sourceFile?.duration_ms ?? previewData?.duration_ms ?? null;
  const fallbackDurationSec = probedDurationMs ? probedDurationMs / 1000 : detMaxSec;
  const effectiveDurationSec = mediaDurationSec > 0 ? mediaDurationSec : fallbackDurationSec;

  const displayTitle = project
    ? project.title
    : previewData!.parsed?.stream_title || previewData!.title;
  const displayRelativePath = sourceFile ? sourceFile.relative_path : previewData!.relative_path;
  const displayFileSize = sourceFile ? sourceFile.file_size : previewData!.file_size;
  const displayWidth = sourceFile ? sourceFile.width : previewData!.width;
  const displayHeight = sourceFile ? sourceFile.height : previewData!.height;
  const displayExtension = sourceFile ? sourceFile.extension : previewData!.extension;
  const displayStatus = project ? project.status : previewData!.project_status;
  const displayStreamUrl = project
    ? resolveStreamUrl(project.id)
    : resolvePreviewStreamUrl(previewPath);

  const handleAutoGenerateClips = () => {
    if (!completedRuns[0]) return;
    setAutoMinSec(defaultMinSec);
    setAutoMaxSec(defaultMaxSec);
    setAutoGenError(null);
    setSaveAsDefaultBounds(Boolean(appSettings?.can_manage_paths));
    setShowAutoGenModal(true);
  };

  const handleConfirmAutoGenerate = () => {
    if (!completedRuns[0]) return;
    if (!Number.isFinite(autoMinSec) || autoMinSec < 30 || autoMinSec > 3600) {
      setAutoGenError("最小时长需在 30 至 3600 秒之间。");
      return;
    }
    if (!Number.isFinite(autoMaxSec) || autoMaxSec < 60 || autoMaxSec > 7200) {
      setAutoGenError("最大时长需在 60 至 7200 秒之间。");
      return;
    }
    if (autoMaxSec < autoMinSec) {
      setAutoGenError("最大时长不能小于最小时长。");
      return;
    }
    restoreMutation.mutate({
      runId: completedRuns[0].id,
      minSec: Math.round(autoMinSec),
      maxSec: Math.round(autoMaxSec),
      syncDefault: saveAsDefaultBounds,
    });
  };

  return (
    <div className="h-full min-h-0 flex flex-col overflow-hidden">
      {/* Pinned Top Studio Header */}
      <header className="shrink-0 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-2 flex flex-wrap xl:flex-nowrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <Link
            to={isPreviewMode ? "/files" : "/projects"}
            className="h-8 whitespace-nowrap inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--ground)] px-2.5 text-xs text-[var(--muted)] hover:text-[var(--text)] hover:border-[var(--control)] shrink-0"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> {isPreviewMode ? "录制目录" : "分析结果"}
          </Link>
          <h1
            title={displayRelativePath}
            className="text-[15px] font-semibold text-[var(--text)] truncate max-w-[200px] sm:max-w-[280px] 2xl:max-w-[440px]"
          >
            {displayTitle}
          </h1>
          <StatusBadge status={displayStatus} />
          <span className="hidden md:inline text-xs text-[var(--faint)] tabular-nums whitespace-nowrap">
            {formatDuration(
              effectiveDurationSec > 0 ? effectiveDurationSec * 1000 : probedDurationMs
            )}{" "}
            · {formatBytes(displayFileSize)}
            {displayWidth && displayHeight ? ` · ${displayWidth}x${displayHeight}` : ""}
            {project?.last_analyzed_at && ` · ${formatDateTime(project.last_analyzed_at)}`}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-xs xl:shrink-0">
          {isPreviewMode ? (
            <button
              type="button"
              disabled={!aiAvailable || startPreviewAnalysisMutation.isPending}
              onClick={() => startPreviewAnalysisMutation.mutate()}
              className="h-8 inline-flex items-center gap-1.5 rounded-md border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 font-medium text-[var(--warn-fg)] hover:bg-[var(--warn-bg-hover)] disabled:opacity-40"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {startPreviewAnalysisMutation.isPending ? "建档并启动识别..." : "开始 AI 识别"}
            </button>
          ) : completedRuns.length === 0 ? (
            <button
              type="button"
              disabled={!aiAvailable || Boolean(activeRun) || analyzeMutation.isPending}
              onClick={() => analyzeMutation.mutate(false)}
              className="h-8 inline-flex items-center gap-1.5 rounded-md border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 font-medium text-[var(--warn-fg)] hover:bg-[var(--warn-bg-hover)] disabled:opacity-40"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {activeRun ? "识别进行中..." : "开始 AI 识别"}
            </button>
          ) : (
            <button
              type="button"
              disabled={!aiAvailable || Boolean(activeRun) || analyzeMutation.isPending}
              onClick={() => setShowReanalyzeConfirm(true)}
              className="h-8 inline-flex items-center gap-1.5 rounded-md border border-[var(--control)] bg-[var(--raised)] px-3 text-[var(--text)] hover:bg-[var(--active)] disabled:opacity-40"
            >
              <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
              重新识别
            </button>
          )}

          {isProjectMode && completedRuns.length >= 2 && (
            <button
              type="button"
              onClick={() =>
                setCompareIds({
                  base: completedRuns[1].id,
                  target: completedRuns[0].id,
                })
              }
              className="h-8 inline-flex items-center gap-1.5 rounded-md border border-[var(--control)] bg-[var(--raised)] px-2.5 text-[var(--text)] hover:bg-[var(--active)]"
            >
              <GitCompare className="h-3.5 w-3.5" />
              对比版本
            </button>
          )}

          <button
            type="button"
            onClick={() => probeMutation.mutate(displayRelativePath)}
            disabled={probeMutation.isPending}
            className="h-8 inline-flex items-center gap-1.5 rounded-md border border-[var(--control)] bg-[var(--raised)] px-2.5 text-[var(--text)] hover:bg-[var(--active)]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            刷新信息
          </button>

          {isProjectMode && (
            <button
              type="button"
              onClick={() => {
                if (
                  window.confirm("确认删除此项目记录？这不会删除磁盘上的原始录制文件。")
                ) {
                  deleteMutation.mutate();
                }
              }}
              className="h-8 inline-flex items-center gap-1.5 rounded-md border border-[var(--danger-border)] bg-[var(--danger-bg)] px-2.5 text-[var(--danger-fg)] hover:bg-[var(--danger-bg-hover)]"
            >
              <Trash2 className="h-3.5 w-3.5" />
              删除记录
            </button>
          )}

          <button
            type="button"
            disabled={!clippingEnabled || editItems.length === 0 || saveSegmentsMutation.isPending}
            title={!clippingEnabled ? clippingDisabledReason : undefined}
            onClick={() => void handleOpenExport()}
            className="h-8 inline-flex items-center gap-1.5 rounded-md bg-[var(--primary-bg)] px-3.5 font-medium text-[var(--primary-ink)] hover:bg-[var(--primary-hover)] disabled:opacity-40"
          >
            <Scissors className="h-3.5 w-3.5" />
            确认并导出
          </button>
        </div>
      </header>

      {/* Split Workspace: Left Video+Timeline / Right Vertical Inspector Rail */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-y-auto lg:overflow-hidden">
        {/* Left Pane (strictly Video + Multi-track Timeline) */}
        <section className="flex-1 min-w-0 lg:h-full lg:overflow-y-auto p-3.5 space-y-3 bg-[var(--ground)]">
          {aiAvailable === false && (
            <p className="rounded-md border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-2 text-xs text-[var(--warn-fg)]">
              {AI_RUNTIME_HINT}
            </p>
          )}
          {notice && (
            <div className="rounded-md border border-[var(--info-border)] bg-[var(--info-bg)] px-3.5 py-2 text-xs text-[var(--info-fg)] flex items-center justify-between gap-2">
              <span>{notice}</span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="text-[var(--info-fg)] hover:underline shrink-0"
              >
                关闭
              </button>
            </div>
          )}

          {project?.cache_stale_reason && (
            <div className="rounded-md border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3.5 py-2 text-xs text-[var(--warn-fg)]">
              {project.cache_stale_reason}
            </div>
          )}

          {activeRun && (
            <div className="rounded-lg border border-[var(--info-border)] bg-[var(--info-bg)] p-3 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-[var(--info-fg)] font-medium tabular-nums">
                  AI 识别 v{activeRun.version}（{activeRun.status === "queued" ? "排队中" : "推理中"}）
                  {activeRun.total_chunks > 0 &&
                    ` · 分块 ${activeRun.current_chunk}/${activeRun.total_chunks}`}
                </span>
                <button
                  type="button"
                  onClick={() => cancelRunMutation.mutate(activeRun.id)}
                  className="inline-flex items-center gap-1 rounded border border-[var(--danger-border)] bg-[var(--danger-bg)] px-2 py-0.5 text-[var(--danger-fg)] hover:bg-[var(--danger-bg-hover)]"
                >
                  <Square className="h-3 w-3" /> 取消识别
                </button>
              </div>
              <div className="w-full h-1.5 bg-[var(--raised)] rounded-full overflow-hidden">
                <div
                  className="h-full bg-[var(--accent)] transition-[width] duration-300"
                  style={{ width: `${Math.round(activeRun.progress * 100)}%` }}
                />
              </div>
            </div>
          )}

          {exportJobs
            .filter((j) => j.status === "queued" || j.status === "running")
            .slice(0, 1)
            .map((job) => {
              const pct = Math.round((job.progress ?? 0) * 100);
              return (
                <div
                  key={job.id}
                  className="relative overflow-hidden rounded-lg border border-[var(--warn-border)] bg-[var(--surface)] px-3.5 py-2.5 text-xs"
                >
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 left-0 bg-[var(--progress-running-bg)] transition-[width] duration-300"
                    style={{ width: `${pct}%` }}
                  />
                  <div className="relative z-10 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[var(--warn-fg)] font-medium tabular-nums">
                      导出任务 #{job.id}（{job.status === "queued" ? "排队中" : "导出中"}）· 已完成{" "}
                      {job.completed_items}/{job.total_items} · {pct}%
                      {job.eta_seconds !== null ? ` · 预计剩余 ${formatEta(job.eta_seconds)}` : ""}
                    </span>
                    <Link to="/exports" className="text-[var(--info-fg)] hover:underline shrink-0">
                      查看切片任务
                    </Link>
                  </div>
                </div>
              );
            })}

          <VideoPlayer
            ref={playerRef}
            streamUrl={displayStreamUrl}
            extension={displayExtension}
            title={displayTitle}
            fallbackDurationSec={fallbackDurationSec}
            onTimeUpdate={setCurrentTimeSec}
            onDurationChange={setMediaDurationSec}
            onPlayStateChange={(playing) => {
              if (!playing) setPreviewStopMs(null);
            }}
            onUserSeek={handleClearPreviewStop}
          />

          <StudioTimeline
            durationSec={effectiveDurationSec}
            currentTimeSec={currentTimeSec}
            waveform={isProjectMode ? waveform : undefined}
            detections={effectiveDetections}
            hasCompletedAnalysis={completedRuns.length > 0}
            clippingDisabled={!clippingEnabled}
            clippingDisabledReason={clippingDisabledReason}
            waveformDisabled={isPreviewMode}
            autoClipMinSec={defaultMinSec}
            autoClipMaxSec={defaultMaxSec}
            onSeek={handleSeek}
            onGenerateWaveform={() => waveformMutation.mutate()}
            isGeneratingWaveform={waveformMutation.isPending}
            onAutoGenerateClips={handleAutoGenerateClips}
            isAutoGenerating={restoreMutation.isPending}
            onSave={() => saveSegmentsMutation.mutate()}
            isSaving={saveSegmentsMutation.isPending}
          />
        </section>

        {/* Right Vertical Inspector Rail (Tabs: 剪辑 | 日志) */}
        <aside className="w-full lg:w-[376px] xl:w-[408px] shrink-0 border-t lg:border-t-0 lg:border-l border-[var(--border)] bg-[var(--surface)] lg:h-full flex flex-col lg:overflow-hidden">
          <div className="shrink-0 px-3.5 pt-3 pb-2.5 border-b border-[var(--border)]">
            <div
              role="tablist"
              aria-label="工作区侧栏切换"
              className="grid grid-cols-2 rounded-md border border-[var(--border)] bg-[var(--ground)] p-0.5 text-xs"
            >
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === "clips"}
                onClick={() => setRightTab("clips")}
                className={`h-7 rounded flex items-center justify-center gap-1.5 font-medium transition-colors ${
                  rightTab === "clips"
                    ? "bg-[var(--raised)] text-[var(--text)]"
                    : "text-[var(--muted)] hover:text-[var(--text)]"
                }`}
              >
                <Scissors className="h-3.5 w-3.5" />
                剪辑
                <span className="text-[11px] tabular-nums text-[var(--faint)]">
                  ({editItems.length})
                </span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === "logs"}
                onClick={() => setRightTab("logs")}
                className={`h-7 rounded flex items-center justify-center gap-1.5 font-medium transition-colors ${
                  rightTab === "logs"
                    ? "bg-[var(--raised)] text-[var(--text)]"
                    : "text-[var(--muted)] hover:text-[var(--text)]"
                }`}
              >
                <Terminal className="h-3.5 w-3.5" />
                日志
                <span className="text-[11px] tabular-nums text-[var(--faint)]">
                  ({isProjectMode ? (taskLogs ?? []).length : 0})
                </span>
              </button>
            </div>
          </div>

          {rightTab === "clips" ? (
            <div className="flex-1 min-h-0 p-3.5 flex flex-col gap-3.5 lg:overflow-hidden">
              <ClipEditorPanel
                activeSegment={activeSegment}
                activeColor={getClipColor(Math.max(0, activeIndex))}
                currentTimeSec={currentTimeSec}
                durationSec={effectiveDurationSec}
                isPreviewing={previewStopMs !== null}
                disabled={!clippingEnabled}
                disabledReason={clippingDisabledReason}
                onSeek={handleSeek}
                onPlayRange={handlePlayRange}
                onStopPreview={handleStopPreview}
                onExportSingle={(key) => void handleOpenExport(key)}
              />

              <ClipRegionList
                durationSec={effectiveDurationSec}
                currentTimeSec={currentTimeSec}
                disabled={!clippingEnabled}
                disabledReason={clippingDisabledReason}
                onSeek={handleSeek}
                onPlayRange={handlePlayRange}
                onExportSingle={(key) => void handleOpenExport(key)}
                onExportAll={() => void handleOpenExport()}
                isSaving={saveSegmentsMutation.isPending}
              />
            </div>
          ) : (
            <div className="flex-1 min-h-0 p-3.5 flex flex-col lg:overflow-hidden">
              <div className="h-[520px] lg:h-auto lg:flex-1 min-h-0 rounded-lg border border-[var(--border)] bg-[var(--ground)] flex flex-col overflow-hidden text-xs">
                <div className="shrink-0 px-3.5 py-2.5 border-b border-[var(--border)] flex items-center justify-between">
                  <span className="flex items-center gap-2 font-semibold text-[13px] text-[var(--text)]">
                    <Terminal className="h-3.5 w-3.5 text-[var(--positive)]" />
                    后台任务日志
                  </span>
                  <span className="text-[11px] text-[var(--faint)] tabular-nums">
                    {isProjectMode ? (taskLogs ?? []).length : 0} 条 · 导出 {exportJobs.length} 次
                  </span>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-1.5">
                  {!isProjectMode || (taskLogs ?? []).length === 0 ? (
                    <div className="py-8 text-center text-[var(--faint)]">
                      {isPreviewMode
                        ? "尚未建档，点击「开始 AI 识别」后将记录后台任务日志"
                        : "暂无后台任务日志"}
                    </div>
                  ) : (
                    (taskLogs ?? []).map((log) => (
                      <div
                        key={log.id}
                        className="rounded border border-[var(--rule)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--muted)] leading-relaxed"
                      >
                        <span className="text-[var(--faint)] mr-1.5 tabular-nums">
                          [{log.task_type}]
                        </span>
                        <span className="text-[var(--text)]">{log.message}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </aside>
      </div>

      {showAutoGenModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay)] p-4">
          <div className="w-full max-w-md rounded-lg border border-[var(--control)] bg-[var(--surface)] p-5 space-y-4 text-xs">
            <h2 className="text-sm font-semibold text-[var(--text)]">AI 自动生成剪辑区间参数</h2>
            <p className="text-[var(--muted)]">
              依据 AI 参考轨中的密集唱歌段聚合生成片段，并严格控制每段时长在以下区间内：
            </p>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[var(--text)] mb-1">最小时长（秒）</label>
                <input
                  type="number"
                  min={30}
                  max={3600}
                  step={10}
                  value={autoMinSec}
                  onChange={(e) => setAutoMinSec(Number(e.target.value))}
                  className="h-8 w-full rounded border border-[var(--control)] bg-[var(--ground)] px-2.5 text-[var(--text)] tabular-nums focus:border-[var(--accent)] focus:outline-none"
                />
                <span className="text-[11px] text-[var(--faint)] mt-1 block tabular-nums">
                  约 {Math.floor(autoMinSec / 60)} 分 {Math.round(autoMinSec % 60)} 秒
                </span>
              </div>
              <div>
                <label className="block text-[var(--text)] mb-1">最大时长（秒）</label>
                <input
                  type="number"
                  min={60}
                  max={7200}
                  step={10}
                  value={autoMaxSec}
                  onChange={(e) => setAutoMaxSec(Number(e.target.value))}
                  className="h-8 w-full rounded border border-[var(--control)] bg-[var(--ground)] px-2.5 text-[var(--text)] tabular-nums focus:border-[var(--accent)] focus:outline-none"
                />
                <span className="text-[11px] text-[var(--faint)] mt-1 block tabular-nums">
                  约 {Math.floor(autoMaxSec / 60)} 分 {Math.round(autoMaxSec % 60)} 秒
                </span>
              </div>
            </div>

            {editItems.length > 0 && (
              <div className="rounded border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-2 text-[var(--warn-fg)]">
                注意：生成结果将替换当前列表中的 {editItems.length} 个剪辑区间（不会删除原始识别记录）。
              </div>
            )}

            {appSettings?.can_manage_paths && (
              <label className="flex items-center gap-2 text-[var(--muted)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={saveAsDefaultBounds}
                  onChange={(e) => setSaveAsDefaultBounds(e.target.checked)}
                  className="rounded accent-[var(--accent)]"
                />
                同步保存为系统全局默认设置
              </label>
            )}

            {autoGenError && (
              <div className="rounded border border-[var(--danger-border)] bg-[var(--danger-surface)] px-3 py-2 text-[var(--danger-fg)]">
                {autoGenError}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAutoGenModal(false)}
                className="h-8 rounded-md border border-[var(--control)] bg-[var(--raised)] px-3 text-[var(--text)] hover:bg-[var(--active)]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={restoreMutation.isPending}
                onClick={handleConfirmAutoGenerate}
                className="h-8 rounded-md bg-[var(--primary-bg)] px-3.5 font-medium text-[var(--primary-ink)] hover:bg-[var(--primary-hover)] disabled:opacity-50"
              >
                {restoreMutation.isPending ? "生成中..." : "生成剪辑区间"}
              </button>
            </div>
          </div>
        </div>
      )}

      {showReanalyzeConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay)] p-4">
          <div className="w-full max-w-md rounded-lg border border-[var(--control)] bg-[var(--surface)] p-5 space-y-4">
            <h2 className="text-sm font-semibold text-[var(--text)]">确认重新运行 AI 识别？</h2>
            <ul className="text-xs text-[var(--muted)] space-y-1.5 list-disc pl-4">
              <li>将重新调用模型分析完整音频。</li>
              <li>原有的历史识别版本（Layer A）将会完整保留，方便后续对比。</li>
              <li>当前人工剪辑区间（Layer B）不会被静默覆盖。</li>
            </ul>
            <div className="flex justify-end gap-2 text-xs">
              <button
                type="button"
                onClick={() => setShowReanalyzeConfirm(false)}
                className="h-8 rounded-md border border-[var(--control)] bg-[var(--raised)] px-3 text-[var(--text)] hover:bg-[var(--active)]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!aiAvailable || Boolean(activeRun) || analyzeMutation.isPending}
                onClick={() => analyzeMutation.mutate(true)}
                className="h-8 rounded-md bg-[var(--primary-bg)] px-3.5 font-medium text-[var(--primary-ink)] hover:bg-[var(--primary-hover)]"
              >
                确认重新识别
              </button>
            </div>
          </div>
        </div>
      )}

      {compareIds && (
        <AnalysisCompareModal
          projectId={id}
          runs={completedRuns}
          baseRunId={compareIds.base}
          targetRunId={compareIds.target}
          onClose={() => setCompareIds(null)}
        />
      )}

      {showExportModal && (
        <ExportConfirmModal
          projectId={id}
          segmentIds={exportSegmentIds}
          onClose={() => {
            setShowExportModal(false);
            setExportSegmentIds(undefined);
          }}
          onExportStarted={(jobId) => {
            setShowExportModal(false);
            setExportSegmentIds(undefined);
            setNotice(`导出任务 #${jobId} 已提交至 FFmpeg Worker。`);
            queryClient.invalidateQueries({ queryKey: ["project", id] });
            queryClient.invalidateQueries({ queryKey: ["project", id, "task-logs"] });
          }}
        />
      )}
    </div>
  );
}
