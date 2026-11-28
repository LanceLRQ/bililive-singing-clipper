import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Cpu,
  GitCompare,
  Layers,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Square,
  Terminal,
  Trash2,
} from "lucide-react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, ApiError } from "@/api/client";
import { AnalysisCompareModal } from "@/components/AnalysisCompareModal";
import { StatusBadge } from "@/components/StatusBadge";
import { VideoPlayer } from "@/components/VideoPlayer";
import { WaveformPreview } from "@/components/WaveformPreview";
import {
  formatBytes,
  formatDateTime,
  formatDuration,
  SEGMENT_LABEL_META,
} from "@/lib/format";

export function ProjectDetailPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const id = Number(projectId);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [mediaDurationSec, setMediaDurationSec] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [showReanalyzeConfirm, setShowReanalyzeConfirm] = useState(false);
  const [compareIds, setCompareIds] = useState<{ base: number; target: number } | null>(null);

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
      queryClient.invalidateQueries({ queryKey: ["project", id, "task-logs"] });
    },
    onError: (err) => {
      setNotice(err instanceof ApiError ? err.message : "发起识别任务失败");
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

  const { project, source_file, analysis_runs, detection_segments, edit_segments, export_jobs } =
    data;

  const fallbackDurationSec = source_file.duration_ms ? source_file.duration_ms / 1000 : 0;
  const effectiveDurationSec = mediaDurationSec > 0 ? mediaDurationSec : fallbackDurationSec;
  const activeRun = analysis_runs.find((r) => ["queued", "running"].includes(r.status));
  const completedRuns = analysis_runs.filter((r) => r.status === "completed");

  const handleSeek = (sec: number) => {
    const el = videoElRef.current;
    if (!el) return;
    el.currentTime = Math.max(0, sec);
    setCurrentTimeSec(el.currentTime);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link
            to="/projects"
            className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-amber-300 mb-1.5"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> 返回项目列表
          </Link>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-lg font-semibold text-white">{project.title}</h1>
            <StatusBadge status={project.status} />
          </div>
          <p className="text-xs text-slate-400 mt-0.5">{source_file.relative_path}</p>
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
              对比版本 (v{completedRuns[1].version} / v{completedRuns[0].version})
            </button>
          )}

          <button
            type="button"
            onClick={() => probeMutation.mutate(source_file.relative_path)}
            disabled={probeMutation.isPending}
            className="inline-flex items-center gap-1.5 rounded border border-[#2a3145] bg-[#161b26] px-3 py-1.5 text-slate-200 hover:bg-[#1f2636]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            刷新元数据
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
            删除项目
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

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-xs">
        <div className="rounded-lg border border-[#232838] bg-[#13161f] p-3">
          <div className="text-slate-400">视频时长</div>
          <div className="mt-1 text-sm font-medium tabular-nums text-white">
            {formatDuration(
              effectiveDurationSec > 0 ? effectiveDurationSec * 1000 : source_file.duration_ms
            )}
          </div>
        </div>
        <div className="rounded-lg border border-[#232838] bg-[#13161f] p-3">
          <div className="text-slate-400">分辨率 / 编码</div>
          <div className="mt-1 text-sm font-medium tabular-nums text-white">
            {source_file.width && source_file.height
              ? `${source_file.width}x${source_file.height}`
              : "未探测"}{" "}
            · {source_file.video_codec ?? "-"}
          </div>
        </div>
        <div className="rounded-lg border border-[#232838] bg-[#13161f] p-3">
          <div className="text-slate-400">文件大小</div>
          <div className="mt-1 text-sm font-medium tabular-nums text-white">
            {formatBytes(source_file.file_size)}
          </div>
        </div>
        <div className="rounded-lg border border-[#232838] bg-[#13161f] p-3">
          <div className="text-slate-400">采样指纹</div>
          <div className="mt-1 text-xs font-mono truncate text-slate-300">
            {source_file.sampled_hash ? source_file.sampled_hash.slice(0, 16) + "…" : "未计算"}
          </div>
        </div>
        <div className="rounded-lg border border-[#232838] bg-[#13161f] p-3">
          <div className="text-slate-400">上次识别</div>
          <div className="mt-1 text-sm font-medium tabular-nums text-white">
            {formatDateTime(project.last_analyzed_at)}
          </div>
        </div>
      </div>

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

      <WaveformPreview
        waveform={waveform}
        durationSec={effectiveDurationSec}
        currentTimeSec={currentTimeSec}
        onSeek={handleSeek}
        onGenerate={() => waveformMutation.mutate()}
        isGenerating={waveformMutation.isPending}
      />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="rounded-lg border border-[#232838] bg-[#13161f] p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-medium text-slate-200 flex items-center gap-1.5">
              <Cpu className="h-3.5 w-3.5 text-amber-400" /> A 层：AI 原始识别 ({detection_segments.length})
            </h3>
            {completedRuns[0] && (
              <button
                type="button"
                onClick={() => {
                  if (
                    window.confirm("将使用所选 AI 版本覆盖当前人工切片区间，确认继续？")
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
          <div className="max-h-56 overflow-y-auto space-y-1 text-xs">
            {detection_segments.length === 0 ? (
              <div className="text-slate-500">尚未生成 AI 识别记录</div>
            ) : (
              detection_segments.map((seg) => {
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
            <Layers className="h-3.5 w-3.5 text-sky-400" /> B 层：人工切片区间 ({edit_segments.length})
          </h3>
          <div className="max-h-56 overflow-y-auto space-y-1 text-xs">
            {edit_segments.length === 0 ? (
              <div className="text-slate-500">暂无候选切片区间</div>
            ) : (
              edit_segments.map((seg) => (
                <button
                  key={seg.id}
                  type="button"
                  onClick={() => handleSeek(seg.start_ms / 1000)}
                  className="w-full flex items-center justify-between rounded bg-[#0b0d12] px-2.5 py-1.5 hover:bg-[#191f2e] text-left tabular-nums"
                >
                  <span className="truncate text-slate-200">{seg.title || "未命名片段"}</span>
                  <span className="font-mono text-slate-400">
                    {formatDuration(seg.start_ms)} – {formatDuration(seg.end_ms)}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>

        <div className="rounded-lg border border-[#232838] bg-[#13161f] p-4 space-y-2.5">
          <h3 className="text-xs font-medium text-slate-200 flex items-center gap-1.5">
            <Terminal className="h-3.5 w-3.5 text-emerald-400" /> C 层与任务日志 ({export_jobs.length} 导出)
          </h3>
          <div className="max-h-56 overflow-y-auto space-y-1 text-[11px]">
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
    </div>
  );
}
