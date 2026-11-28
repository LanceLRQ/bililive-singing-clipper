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
    refetchInterval: (query) => {
      const counts = query.state.data?.status_counts;
      if (!counts) return false;
      const active =
        (counts.queued_analysis ?? 0) +
        (counts.analyzing ?? 0) +
        (counts.queued_export ?? 0) +
        (counts.exporting ?? 0);
      return active > 0 ? 3000 : false;
    },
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
    <div className="space-y-5">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold tracking-tight text-[var(--text)]">工作台概览</h1>
        <Link
          to="/files"
          className="h-9 inline-flex items-center gap-2 rounded-md bg-[var(--primary-bg)] px-3.5 text-[13px] font-medium text-[var(--primary-ink)] hover:bg-[var(--primary-hover)] transition-colors"
        >
          <FolderOpen className="h-4 w-4" />
          浏览录制目录
        </Link>
      </div>

      {/* Unified Divided KPI Strip */}
      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[var(--border)]">
        <div className="p-4">
          <div className="text-[13px] text-[var(--muted)]">总项目数</div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-[var(--text)]">
            {summary?.total_projects ?? 0}
          </div>
        </div>
        <div className="p-4">
          <div className="text-[13px] text-[var(--muted)]">待复核 / 已确认</div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-[var(--text)]">
            {waitingReview}
          </div>
        </div>
        <div className="p-4">
          <div className="text-[13px] text-[var(--muted)]">进行中任务</div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-[var(--text)]">
            {runningTasks}
          </div>
        </div>
        <div className="p-4">
          <div className="text-[13px] text-[var(--muted)]">已完成导出</div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-[var(--text)]">
            {counts.exported ?? 0}
          </div>
        </div>
      </div>

      {/* Recent Projects + System Nodes (matched bottom edges on desktop) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:items-stretch">
        <section className="lg:col-span-8 rounded-lg border border-[var(--border)] bg-[var(--surface)] flex flex-col justify-between overflow-hidden">
          <div>
            <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between">
              <h2 className="text-sm font-medium text-[var(--text)]">最近项目</h2>
              <Link to="/projects" className="text-[13px] text-[var(--muted)] hover:text-[var(--text)]">
                查看全部
              </Link>
            </div>
            {summaryLoading ? (
              <div className="p-6 text-[13px] text-[var(--faint)]">加载中...</div>
            ) : !summary || summary.recent_projects.length === 0 ? (
              <div className="p-8 text-center text-[13px] text-[var(--faint)]">
                暂无分析档案，请前往「录制目录」预览视频并启动 AI 识别。
              </div>
            ) : (
              <div className="divide-y divide-[var(--rule)]">
                {summary.recent_projects.map((p) => (
                  <Link
                    key={p.id}
                    to={`/projects/${p.id}`}
                    className="flex items-center justify-between gap-4 px-4 py-3.5 hover:bg-[var(--raised)] transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-[var(--text)] truncate">{p.title}</div>
                      <div className="text-xs text-[var(--faint)] truncate mt-0.5 tabular-nums">
                        {p.relative_path} · {formatBytes(p.file_size)} · {formatDuration(p.duration_ms)}
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="hidden sm:inline text-xs text-[var(--faint)] tabular-nums">
                        {formatDateTime(p.updated_at)}
                      </span>
                      <StatusBadge status={p.status} />
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </div>

          <div className="px-4 py-2.5 border-t border-[var(--border)] flex items-center justify-between text-xs text-[var(--faint)] tabular-nums">
            <span>共 {summary?.total_projects ?? 0} 个已建档项目</span>
            <Link to="/files" className="text-[var(--muted)] hover:text-[var(--text)]">
              前往录制目录预览 →
            </Link>
          </div>
        </section>

        <section className="lg:col-span-4 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3.5 flex flex-col justify-between gap-2">
          <div className="space-y-2">
            <h2 className="text-sm font-medium text-[var(--text)] flex items-center gap-2">
              <Server className="h-4 w-4 text-[var(--faint)]" />
              运行节点状态
            </h2>
            <div className="divide-y divide-[var(--rule)] text-[13px]">
              <div className="flex items-center justify-between py-1.5">
                <span className="text-[var(--muted)] flex items-center gap-1.5">
                  <Database className="h-3.5 w-3.5 text-[var(--faint)]" /> 数据库
                </span>
                <span className={sys?.db_ok ? "text-[var(--positive)]" : "text-[var(--negative)]"}>
                  {sys?.db_ok ? "正常" : "异常"}
                </span>
              </div>
              <div className="flex items-center justify-between py-1.5">
                <span className="text-[var(--muted)] flex items-center gap-1.5">
                  <HardDrive className="h-3.5 w-3.5 text-[var(--faint)]" /> {sys?.task_executor === "local" ? "本地任务队列" : "Redis 队列"}
                </span>
                <span className={sys?.task_executor === "local" || sys?.redis_ok ? "text-[var(--positive)]" : "text-[var(--warning)]"}>
                  {sys?.task_executor === "local" ? "本地执行" : sys?.redis_ok ? "已连接" : "未连接"}
                </span>
              </div>
              <div className="flex items-center justify-between py-1.5">
                <span className="text-[var(--muted)]">FFmpeg / FFprobe</span>
                <span
                  className={
                    sys?.ffmpeg_available && sys?.ffprobe_available
                      ? "text-[var(--positive)]"
                      : "text-[var(--negative)]"
                  }
                >
                  {sys?.ffmpeg_available && sys?.ffprobe_available ? "就绪" : "缺失"}
                </span>
              </div>
              <div className="flex items-center justify-between py-1.5">
                <span className="text-[var(--muted)] flex items-center gap-1.5">
                  <Cpu className="h-3.5 w-3.5 text-[var(--faint)]" /> {sys?.desktop_mode ? "AI 运行库" : "推理设备"}
                </span>
                <span className="text-[var(--text)] uppercase font-medium">
                  {sys?.desktop_mode ? (sys.ai_runtime_available ? "已就绪" : "未安装") : sys?.active_compute_device ?? "cpu"}
                </span>
              </div>
            </div>
          </div>

          {sys?.gpus && sys.gpus.length > 0 && (
            <div className="space-y-2 pt-1.5 border-t border-[var(--border)]">
              {sys.gpus.map((gpu) => {
                const usedPct =
                  gpu.memory_total_mb > 0
                    ? Math.min(100, Math.round((gpu.memory_used_mb / gpu.memory_total_mb) * 100))
                    : 0;
                return (
                  <div
                    key={gpu.index}
                    className="rounded-md border border-[var(--rule)] bg-[var(--ground)] p-2 text-xs space-y-1.5"
                  >
                    <div className="text-[13px] font-medium text-[var(--text)] truncate">{gpu.name}</div>
                    <div className="w-full h-1 rounded-full bg-[var(--raised)] overflow-hidden">
                      <div
                        className="h-full bg-[var(--accent)]"
                        style={{ width: `${usedPct}%` }}
                      />
                    </div>
                    <div className="flex justify-between text-xs text-[var(--faint)] tabular-nums">
                      <span>
                        已用 {gpu.memory_used_mb} / {gpu.memory_total_mb} MiB
                      </span>
                      <span>空闲 {gpu.memory_free_mb} MiB</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
