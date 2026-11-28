import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Cpu,
  GitCompare,
  RefreshCw,
  RotateCcw,
  Scissors,
  Sparkles,
  Square,
  Terminal,
  Trash2,
} from "lucide-react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, ApiError } from "@/api/client";
import { AnalysisCompareModal } from "@/components/AnalysisCompareModal";
import { ExportConfirmModal } from "@/components/ExportConfirmModal";
import { ReviewToolbar } from "@/components/ReviewToolbar";
import { SegmentListTable } from "@/components/SegmentListTable";
import { StatusBadge } from "@/components/StatusBadge";
import { StudioTimeline } from "@/components/StudioTimeline";
import { VideoPlayer } from "@/components/VideoPlayer";
import {
  formatBytes,
  formatDateTime,
  formatDuration,
  SEGMENT_LABEL_META,
} from "@/lib/format";
import { useTimelineStore } from "@/store/timelineStore";

export function ProjectDetailPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const id = Number(projectId);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [mediaDurationSec, setMediaDurationSec] = useState(0);
  const [previewStopMs, setPreviewStopMs] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showReanalyzeConfirm, setShowReanalyzeConfirm] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  const [compareIds, setCompareIds] = useState<{ base: number; target: number } | null>(null);

  const {
    items: editItems,
    activeKey,
    dirty,
    initFromServer,
    stepSelection,
    commitUpdate,
    toggleConfirm,
    toggleFalsePositive,
    splitAt,
    mergeSelected,
    undo,
    redo,
    toSavePayload,
  } = useTimelineStore();

  const { data, isLoading, error } = useQuery({
    queryKey: ["project", id],
    queryFn: () => api.getProjectDetail(id),
    enabled: Number.isFinite(id) && id > 0,
    refetchInterval: (query) => {
      const status = query.state.data?.project.status;
      return status && ["queued_analysis", "analyzing", "queued_export", "exporting"].includes(status)
        ? 2500
        : false;
    },
  });

  const { data: segmentsData } = useQuery({
    queryKey: ["project", id, "segments"],
    queryFn: () => api.getProjectSegments(id),
    enabled: Number.isFinite(id) && id > 0,
  });

  useEffect(() => {
    if (segmentsData && !dirty) {
      initFromServer(segmentsData.edit_segments);
    }
  }, [segmentsData, dirty, initFromServer]);

  const { data: waveform } = useQuery({
    queryKey: ["project", id, "waveform"],
    queryFn: () => api.getProjectWaveform(id),
    enabled: Number.isFinite(id) && id > 0,
  });

  const { data: taskLogs } = useQuery({
    queryKey: ["project", id, "task-logs"],
    queryFn: () => api.getTaskLogs(id),
    enabled: Number.isFinite(id) && id > 0,
    refetchInterval: () => {
      const status = data?.project.status;
      return status && ["queued_analysis", "analyzing", "queued_export", "exporting"].includes(status)
        ? 3000
        : false;
    },
  });

  const handleSeek = useCallback((sec: number) => {
    setPreviewStopMs(null);
    const el = videoElRef.current;
    if (!el) return;
    el.currentTime = Math.max(0, sec);
    setCurrentTimeSec(el.currentTime);
  }, []);

  const handlePlayRange = useCallback((startMs: number, endMs: number) => {
    const el = videoElRef.current;
    if (!el) return;
    el.currentTime = Math.max(0, startMs / 1000);
    setPreviewStopMs(endMs);
    void el.play();
  }, []);

  // Auto-pause at segment preview end
  useEffect(() => {
    if (previewStopMs === null) return;
    if (currentTimeSec * 1000 >= previewStopMs) {
      videoElRef.current?.pause();
      setPreviewStopMs(null);
    }
  }, [currentTimeSec, previewStopMs]);

  const probeMutation = useMutation({
    mutationFn: (relPath: string) => api.probeFile(relPath, true),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["project", id] });
      setNotice("已刷新视频元数据与采样指纹。");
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
      queryClient.invalidateQueries({ queryKey: ["project", id] });
      queryClient.invalidateQueries({ queryKey: ["project", id, "segments"] });
      setNotice("已保存人工修正的切片区间（AI 原始识别结果保持独立不变）。");
    },
    onError: (err) => {
      setNotice(err instanceof ApiError ? err.message : "保存区间失败");
    },
  });

  const confirmReviewMutation = useMutation({
    mutationFn: async () => {
      if (dirty) {
        await api.saveProjectSegments(id, toSavePayload());
      }
      return api.confirmProjectReview(id);
    },
    onSuccess: (res) => {
      initFromServer(res.edit_segments);
      queryClient.invalidateQueries({ queryKey: ["project", id] });
      queryClient.invalidateQueries({ queryKey: ["project", id, "segments"] });
      setNotice("已完成人工复核确认，可前往导出。");
    },
    onError: (err) => {
      setNotice(err instanceof ApiError ? err.message : "确认复核失败");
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
    mutationFn: (runId: number) => api.restoreEditsFromRun(id, runId),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["project", id] });
      queryClient.invalidateQueries({ queryKey: ["project", id, "segments"] });
      setNotice(`已从该 AI 识别版本恢复 ${res.restored_count} 个候选切片区间。`);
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

  // Global keyboard shortcuts when not typing in an input
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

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
      if (e.key === " ") {
        e.preventDefault();
        const el = videoElRef.current;
        if (el) {
          if (el.paused) void el.play();
          else el.pause();
        }
      } else if (e.key === "[") {
        const prev = stepSelection(-1);
        if (prev) handlePlayRange(prev.start_ms, prev.end_ms);
      } else if (e.key === "]") {
        const next = stepSelection(1);
        if (next) handlePlayRange(next.start_ms, next.end_ms);
      } else if (e.key.toLowerCase() === "i" && activeSegment) {
        const ms = Math.round(currentTimeSec * 1000);
        if (ms < activeSegment.end_ms - 500) {
          commitUpdate(activeSegment.clientKey, { start_ms: ms });
        }
      } else if (e.key.toLowerCase() === "o" && activeSegment) {
        const ms = Math.round(currentTimeSec * 1000);
        if (ms > activeSegment.start_ms + 500) {
          commitUpdate(activeSegment.clientKey, { end_ms: ms });
        }
      } else if (e.key.toLowerCase() === "c" && activeSegment) {
        toggleConfirm(activeSegment.clientKey);
      } else if (e.key.toLowerCase() === "x" && activeSegment) {
        toggleFalsePositive(activeSegment.clientKey);
      } else if (e.key.toLowerCase() === "s" && activeSegment) {
        splitAt(activeSegment.clientKey, Math.round(currentTimeSec * 1000));
      } else if (e.key.toLowerCase() === "m") {
        mergeSelected();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeSegment,
    currentTimeSec,
    dirty,
    undo,
    redo,
    stepSelection,
    handlePlayRange,
    commitUpdate,
    toggleConfirm,
    toggleFalsePositive,
    splitAt,
    mergeSelected,
    saveSegmentsMutation,
  ]);

  if (isLoading) {
    return <div className="p-6 text-sm text-slate-400">正在加载项目工作区...</div>;
  }

  if (error || !data) {
    return (
      <div className="space-y-3">
        <Link to="/projects" className="inline-flex items-center gap-1 text-xs text-amber-400">
          <ArrowLeft className="h-3.5 w-3.5" /> 返回项目列表
        </Link>
        <div className="rounded border border-rose-800 bg-rose-950/50 p-4 text-sm text-rose-300">
          未找到该项目或加载失败。
        </div>
      </div>
    );
  }

  const { project, source_file, analysis_runs, detection_segments, export_jobs } = data;
  const effectiveDetections = segmentsData?.detection_segments ?? detection_segments;

  const fallbackDurationSec = source_file.duration_ms ? source_file.duration_ms / 1000 : 0;
  const effectiveDurationSec = mediaDurationSec > 0 ? mediaDurationSec : fallbackDurationSec;
  const activeRun = analysis_runs.find((r) => ["queued", "running"].includes(r.status));
  const completedRuns = analysis_runs.filter((r) => r.status === "completed");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link
            to="/projects"
            className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-amber-300 mb-1"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> 返回项目列表
          </Link>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-lg font-semibold text-white">{project.title}</h1>
            <StatusBadge status={project.status} />
            <span className="text-xs text-slate-400 tabular-nums">
              {formatDuration(
                effectiveDurationSec > 0 ? effectiveDurationSec * 1000 : source_file.duration_ms
              )}{" "}
              · {formatBytes(source_file.file_size)} ·{" "}
              {source_file.width && source_file.height
                ? `${source_file.width}x${source_file.height}`
                : "未探测"}
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">{source_file.relative_path}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {completedRuns.length === 0 ? (
            <button
              type="button"
              disabled={Boolean(activeRun) || analyzeMutation.isPending}
              onClick={() => analyzeMutation.mutate(false)}
              className="inline-flex items-center gap-1.5 rounded bg-amber-500 px-3 py-1.5 font-medium text-slate-950 hover:bg-amber-400 disabled:opacity-40"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {activeRun ? "识别进行中..." : "开始 AI 识别"}
            </button>
          ) : (
            <button
              type="button"
              disabled={Boolean(activeRun) || analyzeMutation.isPending}
              onClick={() => setShowReanalyzeConfirm(true)}
              className="inline-flex items-center gap-1.5 rounded border border-amber-500/50 bg-amber-500/15 px-3 py-1.5 text-amber-300 hover:bg-amber-500/25 disabled:opacity-40"
            >
              <Sparkles className="h-3.5 w-3.5" />
              重新识别
            </button>
          )}

          {completedRuns.length >= 2 && (
            <button
              type="button"
              onClick={() =>
                setCompareIds({
                  base: completedRuns[1].id,
                  target: completedRuns[0].id,
                })
              }
              className="inline-flex items-center gap-1.5 rounded border border-[#2a3145] bg-[#161b26] px-3 py-1.5 text-slate-200 hover:bg-[#1f2636]"
            >
              <GitCompare className="h-3.5 w-3.5" />
              对比版本
            </button>
          )}

          <button
            type="button"
            disabled={editItems.filter((i) => !i.is_false_positive).length === 0}
            onClick={async () => {
              if (dirty) {
                await saveSegmentsMutation.mutateAsync();
              }
              setShowExportModal(true);
            }}
            className="inline-flex items-center gap-1.5 rounded bg-emerald-500 px-3 py-1.5 font-medium text-slate-950 hover:bg-emerald-400 disabled:opacity-40"
          >
            <Scissors className="h-3.5 w-3.5" />
            确认并导出
          </button>

          <button
            type="button"
            onClick={() => probeMutation.mutate(source_file.relative_path)}
            disabled={probeMutation.isPending}
            className="inline-flex items-center gap-1.5 rounded border border-[#2a3145] bg-[#161b26] px-3 py-1.5 text-slate-200 hover:bg-[#1f2636]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            刷新信息
          </button>

          <button
            type="button"
            onClick={() => {
              if (
                window.confirm("确认删除此项目记录？这不会删除磁盘上的原始录制文件。")
              ) {
                deleteMutation.mutate();
              }
            }}
            className="inline-flex items-center gap-1.5 rounded border border-rose-800/70 bg-rose-950/30 px-3 py-1.5 text-rose-300 hover:bg-rose-950/60"
          >
            <Trash2 className="h-3.5 w-3.5" />
            删除记录
          </button>
        </div>
      </div>

      {notice && (
        <div className="rounded-md border border-sky-500/40 bg-sky-500/10 px-3.5 py-2 text-xs text-sky-200 flex justify-between">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-sky-300">
            关闭
          </button>
        </div>
      )}

      {project.cache_stale_reason && (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
          {project.cache_stale_reason}
        </div>
      )}

      {activeRun && (
        <div className="rounded-lg border border-blue-500/40 bg-blue-950/25 p-3 space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-blue-200 font-medium">
              AI 识别 v{activeRun.version}（{activeRun.status === "queued" ? "排队中" : "推理中"}）
              {activeRun.total_chunks > 0 &&
                ` · 分块 ${activeRun.current_chunk}/${activeRun.total_chunks}`}
            </span>
            <button
              type="button"
              onClick={() => cancelRunMutation.mutate(activeRun.id)}
              className="inline-flex items-center gap-1 rounded border border-rose-700/70 px-2 py-0.5 text-rose-300 hover:bg-rose-950/60"
            >
              <Square className="h-3 w-3" /> 取消识别
            </button>
          </div>
          <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
            <div
              className="h-full bg-amber-400 transition-all duration-300"
              style={{ width: `${Math.round(activeRun.progress * 100)}%` }}
            />
          </div>
        </div>
      )}

      <VideoPlayer
        streamUrl={`/api/projects/${project.id}/stream`}
        extension={source_file.extension}
        title={project.title}
        fallbackDurationSec={fallbackDurationSec}
        onVideoElement={(el) => {
          videoElRef.current = el;
        }}
        onTimeUpdate={setCurrentTimeSec}
        onDurationChange={setMediaDurationSec}
      />

      <StudioTimeline
        durationSec={effectiveDurationSec}
        currentTimeSec={currentTimeSec}
        waveform={waveform}
        detections={effectiveDetections}
        onSeek={handleSeek}
        onGenerateWaveform={() => waveformMutation.mutate()}
        isGeneratingWaveform={waveformMutation.isPending}
      />

      <ReviewToolbar
        currentTimeSec={currentTimeSec}
        durationSec={effectiveDurationSec}
        activeSegment={activeSegment}
        onPlayRange={handlePlayRange}
        onSave={() => saveSegmentsMutation.mutate()}
        onConfirmAllReview={() => confirmReviewMutation.mutate()}
        isSaving={saveSegmentsMutation.isPending}
        isConfirming={confirmReviewMutation.isPending}
      />

      <SegmentListTable detections={effectiveDetections} onPlayRange={handlePlayRange} />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-lg border border-[#232838] bg-[#13161f] p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-medium text-slate-200 flex items-center gap-1.5">
              <Cpu className="h-3.5 w-3.5 text-amber-400" /> A 层：AI 原始识别 ({effectiveDetections.length}) · 上次分析{" "}
              {formatDateTime(project.last_analyzed_at)}
            </h3>
            {completedRuns[0] && (
              <button
                type="button"
                onClick={() => {
                  if (
                    window.confirm("将使用所选 AI 原始识别结果覆盖当前人工切片区间，确认继续？")
                  ) {
                    restoreMutation.mutate(completedRuns[0].id);
                  }
                }}
                className="inline-flex items-center gap-1 text-[11px] text-amber-400 hover:underline"
              >
                <RotateCcw className="h-3 w-3" /> 恢复原始结果
              </button>
            )}
          </div>
          <div className="max-h-44 overflow-y-auto space-y-1 text-xs">
            {effectiveDetections.length === 0 ? (
              <div className="text-slate-500">尚未生成 AI 识别记录</div>
            ) : (
              effectiveDetections.map((seg) => {
                const meta = SEGMENT_LABEL_META[seg.label] ?? SEGMENT_LABEL_META.unknown;
                return (
                  <button
                    key={seg.id}
                    type="button"
                    onClick={() => handleSeek(seg.start_ms / 1000)}
                    className="w-full flex items-center justify-between rounded bg-[#0b0d12] px-2.5 py-1.5 hover:bg-[#191f2e] text-left tabular-nums"
                  >
                    <span className="font-mono text-slate-300">
                      {formatDuration(seg.start_ms)} – {formatDuration(seg.end_ms)}
                    </span>
                    <span className={`rounded border px-1.5 py-0.5 text-[10px] ${meta.badgeClass}`}>
                      {meta.label} {(seg.confidence * 100).toFixed(0)}%
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div className="rounded-lg border border-[#232838] bg-[#13161f] p-4 space-y-2.5">
          <h3 className="text-xs font-medium text-slate-200 flex items-center gap-1.5">
            <Terminal className="h-3.5 w-3.5 text-emerald-400" /> 后台任务日志 · 导出任务 {export_jobs.length} 次
          </h3>
          <div className="max-h-44 overflow-y-auto space-y-1 text-[11px]">
            {(taskLogs ?? []).length === 0 ? (
              <div className="text-slate-500">暂无后台任务日志</div>
            ) : (
              (taskLogs ?? []).map((log) => (
                <div key={log.id} className="rounded bg-[#0b0d12] px-2.5 py-1.5 text-slate-300">
                  <span className="text-slate-500 mr-1.5">[{log.task_type}]</span>
                  <span>{log.message}</span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {showReanalyzeConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-lg border border-[#2a3145] bg-[#13161f] p-5 space-y-4">
            <h2 className="text-sm font-semibold text-white">确认重新运行 AI 识别？</h2>
            <ul className="text-xs text-slate-300 space-y-1.5 list-disc pl-4">
              <li>将重新调用模型分析完整音频。</li>
              <li>原有的历史识别版本（Layer A）将会完整保留，方便后续对比。</li>
              <li>当前人工修改的切片区间（Layer B）不会被静默覆盖。</li>
            </ul>
            <div className="flex justify-end gap-2 text-xs">
              <button
                type="button"
                onClick={() => setShowReanalyzeConfirm(false)}
                className="rounded border border-[#2a3145] px-3 py-1.5 text-slate-300"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => analyzeMutation.mutate(true)}
                className="rounded bg-amber-500 px-3 py-1.5 font-medium text-slate-950 hover:bg-amber-400"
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
          onClose={() => setShowExportModal(false)}
          onExportStarted={(jobId) => {
            setShowExportModal(false);
            setNotice(`导出任务 #${jobId} 已提交至 FFmpeg Worker。`);
            queryClient.invalidateQueries({ queryKey: ["project", id] });
            queryClient.invalidateQueries({ queryKey: ["project", id, "task-logs"] });
          }}
        />
      )}
    </div>
  );
}
