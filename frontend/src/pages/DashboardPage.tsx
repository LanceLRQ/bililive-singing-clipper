import { useQuery } from "@tanstack/react-query";
import { Cpu, Database, FolderOpen, HardDrive, Server } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "@/api/client";
import { StatusBadge } from "@/components/StatusBadge";
import { formatBytes, formatDateTime, formatDuration } from "@/lib/format";

export function DashboardPage() {
  const { data: summary, isLoading: summaryLoading } = useQuery({
    queryKey: ["dashboard", "summary"],
    queryFn: api.dashboardSummary,
  });

  const { data: sys } = useQuery({
    queryKey: ["system", "status"],
    queryFn: api.systemStatus,
  });

  const counts = summary?.status_counts ?? {};
  const waitingReview =
    (counts.analyzed ?? 0) + (counts.pending_review ?? 0) + (counts.confirmed ?? 0);
  const runningTasks =
    (counts.queued_analysis ?? 0) +
    (counts.analyzing ?? 0) +
    (counts.queued_export ?? 0) +
    (counts.exporting ?? 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-white">工作台概览</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            识别与导出严格分离，所有切片必须经人工复核与确认。
          </p>
        </div>
        <Link
          to="/files"
          className="inline-flex items-center gap-2 rounded-md bg-amber-500 px-3.5 py-2 text-sm font-medium text-slate-950 hover:bg-amber-400 transition-colors"
        >
          <FolderOpen className="h-4 w-4" />
          浏览录制目录 A
        </Link>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-lg border border-[#232838] bg-[#13161f] p-4">
          <div className="text-xs text-slate-400">总项目数</div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-white">
            {summary?.total_projects ?? 0}
          </div>
        </div>
        <div className="rounded-lg border border-[#232838] bg-[#13161f] p-4">
          <div className="text-xs text-slate-400">待人工复核 / 已确认</div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-amber-300">
            {waitingReview}
          </div>
        </div>
        <div className="rounded-lg border border-[#232838] bg-[#13161f] p-4">
          <div className="text-xs text-slate-400">队列 / 执行中任务</div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-sky-300">
            {runningTasks}
          </div>
        </div>
        <div className="rounded-lg border border-[#232838] bg-[#13161f] p-4">
          <div className="text-xs text-slate-400">已完成导出</div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-emerald-300">
            {counts.exported ?? 0}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <section className="lg:col-span-2 rounded-lg border border-[#232838] bg-[#13161f] overflow-hidden">
          <div className="px-4 py-3 border-b border-[#232838] flex items-center justify-between">
            <h2 className="text-sm font-medium text-white">最近项目</h2>
            <Link to="/projects" className="text-xs text-amber-400 hover:underline">
              查看全部
            </Link>
          </div>
          {summaryLoading ? (
            <div className="p-6 text-sm text-slate-400">加载中...</div>
          ) : !summary || summary.recent_projects.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-400">
              暂无处理项目，请前往「录制目录 A」选择视频创建项目。
            </div>
          ) : (
            <div className="divide-y divide-[#1e2333]">
              {summary.recent_projects.map((p) => (
                <Link
                  key={p.id}
                  to={`/projects/${p.id}`}
                  className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-[#191d29] transition-colors"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-100 truncate">{p.title}</div>
                    <div className="text-xs text-slate-400 truncate mt-0.5 tabular-nums">
                      {p.relative_path} · {formatBytes(p.file_size)} · {formatDuration(p.duration_ms)}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="hidden sm:inline text-xs text-slate-500 tabular-nums">
                      {formatDateTime(p.updated_at)}
                    </span>
                    <StatusBadge status={p.status} />
                  </div>
                </Link>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-lg border border-[#232838] bg-[#13161f] p-4 space-y-3">
          <h2 className="text-sm font-medium text-white flex items-center gap-2">
            <Server className="h-4 w-4 text-slate-400" />
            运行节点状态
          </h2>
          <div className="space-y-2 text-xs">
            <div className="flex items-center justify-between py-1 border-b border-[#1e2333]">
              <span className="text-slate-400 flex items-center gap-1.5">
                <Database className="h-3.5 w-3.5" /> 数据库
              </span>
              <span className={sys?.db_ok ? "text-emerald-400" : "text-rose-400"}>
                {sys?.db_ok ? "正常" : "异常"}
              </span>
            </div>
            <div className="flex items-center justify-between py-1 border-b border-[#1e2333]">
              <span className="text-slate-400 flex items-center gap-1.5">
                <HardDrive className="h-3.5 w-3.5" /> Redis 队列
              </span>
              <span className={sys?.redis_ok ? "text-emerald-400" : "text-amber-400"}>
                {sys?.redis_ok ? "已连接" : "未连接"}
              </span>
            </div>
            <div className="flex items-center justify-between py-1 border-b border-[#1e2333]">
              <span className="text-slate-400">FFmpeg / FFprobe</span>
              <span
                className={
                  sys?.ffmpeg_available && sys?.ffprobe_available
                    ? "text-emerald-400"
                    : "text-rose-400"
                }
              >
                {sys?.ffmpeg_available && sys?.ffprobe_available ? "就绪" : "缺失"}
              </span>
            </div>
            <div className="flex items-center justify-between py-1">
              <span className="text-slate-400 flex items-center gap-1.5">
                <Cpu className="h-3.5 w-3.5" /> 推理设备
              </span>
              <span className="text-slate-200 uppercase">
                {sys?.active_compute_device ?? "cpu"}
              </span>
            </div>
          </div>

          {sys?.gpus && sys.gpus.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-[#232838]">
              {sys.gpus.map((gpu) => (
                <div key={gpu.index} className="rounded bg-[#0b0d12] p-2.5 text-xs space-y-1">
                  <div className="font-medium text-slate-200 truncate">{gpu.name}</div>
                  <div className="flex justify-between text-slate-400 tabular-nums">
                    <span>
                      显存 {gpu.memory_used_mb} / {gpu.memory_total_mb} MiB
                    </span>
                    <span>空闲 {gpu.memory_free_mb} MiB</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
