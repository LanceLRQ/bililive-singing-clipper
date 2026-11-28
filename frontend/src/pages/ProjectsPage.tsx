import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderOpen, Search, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "@/api/client";
import { StatusBadge } from "@/components/StatusBadge";
import { formatBytes, formatDateTime, formatDuration, PROJECT_STATUS_META } from "@/lib/format";

export function ProjectsPage() {
  const queryClient = useQueryClient();
  const [queryText, setQueryText] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [page, setPage] = useState(1);

  const { data: summary } = useQuery({
    queryKey: ["dashboard", "summary"],
    queryFn: api.dashboardSummary,
  });

  const { data, isLoading } = useQuery({
    queryKey: ["projects", queryText, statusFilter, page],
    queryFn: () => api.listProjects({ q: queryText, status: statusFilter, page, page_size: 20 }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => api.deleteProject(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["projects"] });
      queryClient.invalidateQueries({ queryKey: ["files", "recordings"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard", "summary"] });
    },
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
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-white">项目列表</h1>
          <p className="text-[13px] text-[var(--faint)] mt-0.5 tabular-nums">
            共 {data?.total ?? 0} 个录制项目 · 再次打开自动恢复识别与剪辑记录
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-[var(--faint)] absolute left-2.5 top-2.5" />
            <input
              type="text"
              value={queryText}
              onChange={(e) => {
                setQueryText(e.target.value);
                setPage(1);
              }}
              placeholder="搜索项目标题或路径..."
              aria-label="搜索项目"
              className="h-8 w-52 rounded-md border border-[var(--control)] bg-[var(--surface)] pl-8 pr-2.5 text-[13px] text-white placeholder-[#8e8e95] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            aria-label="按状态筛选"
            className="h-8 rounded-md border border-[var(--control)] bg-[var(--surface)] px-2.5 text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
          >
            <option value="">全部状态</option>
            {Object.entries(PROJECT_STATUS_META).map(([key, meta]) => (
              <option key={key} value={key}>
                {meta.label}
              </option>
            ))}
          </select>
          <Link
            to="/files"
            className="h-8 inline-flex items-center gap-1.5 rounded-md bg-[var(--primary-bg)] px-3 text-[13px] font-medium text-[var(--primary-ink)] hover:bg-[var(--primary-hover)]"
          >
            <FolderOpen className="h-3.5 w-3.5" /> 浏览录制目录
          </Link>
        </div>
      </div>

      {/* Unified Status Breakdown Strip */}
      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] grid grid-cols-2 md:grid-cols-4 divide-y md:divide-y-0 md:divide-x divide-[var(--border)]">
        <div className="px-4 py-3">
          <div className="text-xs text-[var(--muted)]">已建档项目</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-white">
            {summary?.total_projects ?? data?.total ?? 0}
          </div>
        </div>
        <div className="px-4 py-3">
          <div className="text-xs text-[var(--muted)]">待复核 / 已确认</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-white">{waitingReview}</div>
        </div>
        <div className="px-4 py-3">
          <div className="text-xs text-[var(--muted)]">进行中任务</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-white">{runningTasks}</div>
        </div>
        <div className="px-4 py-3">
          <div className="text-xs text-[var(--muted)]">已完成导出</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-white">
            {counts.exported ?? 0}
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        {isLoading ? (
          <div className="p-6 text-sm text-[var(--faint)]">加载中...</div>
        ) : !data || data.items.length === 0 ? (
          <div className="p-8 text-center text-sm text-[var(--faint)]">暂无匹配项目。</div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="border-b border-[var(--border)] text-xs text-[var(--faint)]">
                  <tr>
                    <th className="px-3.5 py-2.5 font-normal">项目</th>
                    <th className="px-3.5 py-2.5 font-normal text-right">时长 / 大小</th>
                    <th className="px-3.5 py-2.5 font-normal">识别状态</th>
                    <th className="px-3.5 py-2.5 font-normal text-right">切片 / 导出</th>
                    <th className="px-3.5 py-2.5 font-normal text-right">更新时间</th>
                    <th className="px-3.5 py-2.5 font-normal text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--rule)]">
                  {data.items.map((p) => (
                    <tr key={p.id} className="hover:bg-[var(--raised)] transition-colors">
                      <td className="px-3.5 py-3 max-w-sm">
                        <Link
                          to={`/projects/${p.id}`}
                          className="font-medium text-white hover:text-[var(--accent)] block truncate"
                        >
                          {p.title}
                        </Link>
                        <span className="text-xs text-[var(--faint)] block truncate mt-0.5">
                          {p.relative_path}
                        </span>
                      </td>
                      <td className="px-3.5 py-3 text-right text-[var(--muted)] tabular-nums whitespace-nowrap">
                        {formatDuration(p.duration_ms)} · {formatBytes(p.file_size)}
                      </td>
                      <td className="px-3.5 py-3 whitespace-nowrap">
                        <StatusBadge status={p.status} />
                      </td>
                      <td className="px-3.5 py-3 text-right text-[var(--muted)] tabular-nums whitespace-nowrap">
                        {p.edit_segment_count} 区间 / {p.export_job_count} 导出
                      </td>
                      <td className="px-3.5 py-3 text-right text-[var(--faint)] tabular-nums whitespace-nowrap">
                        {formatDateTime(p.updated_at)}
                      </td>
                      <td className="px-3.5 py-3 text-right whitespace-nowrap space-x-2">
                        <Link
                          to={`/projects/${p.id}`}
                          className="inline-block rounded-md border border-[var(--control)] bg-[var(--raised)] px-2.5 py-1 text-xs text-[var(--text)] hover:bg-[var(--active)]"
                        >
                          进入工作区
                        </Link>
                        <button
                          type="button"
                          onClick={() => {
                            if (
                              window.confirm(
                                `确定删除项目「${p.title}」的数据库记录？原始录制文件将被保留。`
                              )
                            ) {
                              deleteMutation.mutate(p.id);
                            }
                          }}
                          className="inline-flex items-center rounded border border-[var(--border)] bg-[var(--ground)] p-1.5 text-[var(--faint)] hover:text-[#f06e84] hover:border-[#4a232d]"
                          title="仅删除项目记录（保留原视频）"
                          aria-label={`删除项目 ${p.title}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile two-line compact list */}
            <div className="md:hidden divide-y divide-[var(--rule)]">
              {data.items.map((p) => (
                <div key={p.id} className="px-3.5 py-3 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <Link
                      to={`/projects/${p.id}`}
                      className="text-sm font-medium text-white truncate min-w-0 flex-1"
                    >
                      {p.title}
                    </Link>
                    <StatusBadge status={p.status} />
                  </div>
                  <div className="flex items-center justify-between gap-2 text-xs text-[var(--faint)] tabular-nums">
                    <span className="truncate">
                      {formatBytes(p.file_size)} · {p.edit_segment_count} 区间 / {p.export_job_count} 导出
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <Link
                        to={`/projects/${p.id}`}
                        className="rounded border border-[var(--control)] bg-[var(--raised)] px-2.5 py-1 text-xs text-white"
                      >
                        工作区
                      </Link>
                      <button
                        type="button"
                        onClick={() => {
                          if (
                            window.confirm(
                              `确定删除项目「${p.title}」的数据库记录？原始录制文件将被保留。`
                            )
                          ) {
                            deleteMutation.mutate(p.id);
                          }
                        }}
                        className="inline-flex items-center rounded border border-[var(--border)] bg-[var(--ground)] p-1.5 text-[var(--faint)] hover:text-[#f06e84]"
                        aria-label={`删除项目 ${p.title}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
