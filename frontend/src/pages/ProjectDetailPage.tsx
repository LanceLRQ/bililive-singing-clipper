import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Cpu, Layers, RefreshCw, Trash2 } from "lucide-react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "@/api/client";
import { StatusBadge } from "@/components/StatusBadge";
import { VideoPlayer } from "@/components/VideoPlayer";
import { WaveformPreview } from "@/components/WaveformPreview";
import { formatBytes, formatDateTime, formatDuration } from "@/lib/format";

export function ProjectDetailPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const id = Number(projectId);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [mediaDurationSec, setMediaDurationSec] = useState(0);

  const { data, isLoading, error } = useQuery({
    queryKey: ["project", id],
    queryFn: () => api.getProjectDetail(id),
    enabled: Number.isFinite(id) && id > 0,
  });

  const { data: waveform } = useQuery({
    queryKey: ["project", id, "waveform"],
    queryFn: () => api.getProjectWaveform(id),
    enabled: Number.isFinite(id) && id > 0,
  });

  const probeMutation = useMutation({
    mutationFn: (relPath: string) => api.probeFile(relPath, true),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["project", id] });
    },
  });

  const waveformMutation = useMutation({
    mutationFn: () => api.generateProjectWaveform(id, true),
    onSuccess: (res) => {
      queryClient.setQueryData(["project", id, "waveform"], res);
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

        <div className="flex items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => probeMutation.mutate(source_file.relative_path)}
            disabled={probeMutation.isPending}
            className="inline-flex items-center gap-1.5 rounded border border-[#2a3145] bg-[#161b26] px-3 py-1.5 text-slate-200 hover:bg-[#1f2636]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {probeMutation.isPending ? "读取中..." : "刷新元数据与指纹"}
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
            删除项目记录
          </button>
        </div>
      </div>

      {project.cache_stale_reason && (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
          {project.cache_stale_reason}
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
        <div className="rounded-lg border border-[#232838] bg-[#13161f] p-4 space-y-2">
          <h3 className="text-xs font-medium text-slate-300 flex items-center gap-1.5">
            <Cpu className="h-3.5 w-3.5 text-amber-400" /> A 层：AI 原始识别结果
          </h3>
          <div className="text-xs text-slate-400 tabular-nums">
            识别版本 {analysis_runs.length} 次 · 原始片段 {detection_segments.length} 条
          </div>
        </div>
        <div className="rounded-lg border border-[#232838] bg-[#13161f] p-4 space-y-2">
          <h3 className="text-xs font-medium text-slate-300 flex items-center gap-1.5">
            <Layers className="h-3.5 w-3.5 text-sky-400" /> B 层：人工修正切片区间
          </h3>
          <div className="text-xs text-slate-400 tabular-nums">
            当前保留片段 {edit_segments.length} 条（独立持久化，修改不影响 AI 原始记录）
          </div>
        </div>
        <div className="rounded-lg border border-[#232838] bg-[#13161f] p-4 space-y-2">
          <h3 className="text-xs font-medium text-slate-300">C 层：已确认导出任务</h3>
          <div className="text-xs text-slate-400 tabular-nums">
            导出任务 {export_jobs.length} 次（必须用户确认后才会创建）
          </div>
        </div>
      </div>
    </div>
  );
}
