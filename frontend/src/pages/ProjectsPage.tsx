import { Fragment, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, FolderOpen, Play, Search, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "@/api/client";
import type { ProjectSummary } from "@/api/types";
import { StatusBadge } from "@/components/StatusBadge";
import { getFileManagerLabel, isTauriRuntime } from "@/lib/desktop";
import { openManagedPath } from "@/lib/desktopQueries";
import { formatBytes, formatDateTime, formatDuration, PROJECT_STATUS_META } from "@/lib/format";
import {
  formatTimeGroupHeader,
  groupItemsByTime,
  type TimeGroupMode,
} from "@/lib/recordingGroup";

const PROJECTS_GROUP_STORAGE_KEY = "bsc.projects.groupMode";

const GROUP_MODE_OPTIONS: { value: TimeGroupMode; label: string }[] = [
  { value: "day", label: "按天" },
  { value: "week", label: "按周" },
  { value: "month", label: "按月" },
  { value: "none", label: "列表" },
];

const ACTIVE_PROJECT_STATUSES = new Set([
  "queued_analysis",
  "analyzing",
  "queued_export",
  "exporting",
]);

function getInitialGroupMode(): TimeGroupMode {
  if (typeof window === "undefined") return "day";
  const raw = window.localStorage.getItem(PROJECTS_GROUP_STORAGE_KEY);
  if (raw === "day" || raw === "week" || raw === "month" || raw === "none") return raw;
  return "day";
}

export function ProjectsPage() {
  const desktop = isTauriRuntime();
  const fmLabel = getFileManagerLabel();
  const queryClient = useQueryClient();
  const [queryText, setQueryText] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [groupMode, setGroupMode] = useState<TimeGroupMode>(getInitialGroupMode);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [page, setPage] = useState(1);
  const [desktopNotice, setDesktopNotice] = useState<string | null>(null);

  const handleDesktopFileAction = (relativePath: string, action: "open" | "reveal") => {
    void openManagedPath("recordings", relativePath, action).catch((err) => {
      setDesktopNotice(err instanceof Error ? err.message : String(err));
    });
  };

  const updateGroupMode = (mode: TimeGroupMode) => {
    setGroupMode(mode);
    window.localStorage.setItem(PROJECTS_GROUP_STORAGE_KEY, mode);
  };

  const toggleGroupCollapsed = (key: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const { data: summary } = useQuery({
    queryKey: ["dashboard", "summary"],
    queryFn: api.dashboardSummary,
    refetchInterval: (query) => {
      const c = query.state.data?.status_counts;
      if (!c) return false;
      const active =
        (c.queued_analysis ?? 0) +
        (c.analyzing ?? 0) +
        (c.queued_export ?? 0) +
        (c.exporting ?? 0);
      return active > 0 ? 3000 : false;
    },
  });

  const { data, isLoading } = useQuery({
    queryKey: ["projects", queryText, statusFilter, page],
    queryFn: () => api.listProjects({ q: queryText, status: statusFilter, page, page_size: 50 }),
    refetchInterval: (query) => {
      const items = query.state.data?.items ?? [];
      return items.some((p) => ACTIVE_PROJECT_STATUSES.has(p.status)) ? 3000 : false;
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => api.deleteProject(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["projects"] });
      queryClient.invalidateQueries({ queryKey: ["files", "recordings"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard", "summary"] });
    },
  });

  const projectItems = useMemo(() => data?.items ?? [], [data?.items]);
  const timeGroups = useMemo(
    () => groupItemsByTime(projectItems, (p) => p.parsed?.recorded_date, groupMode),
    [projectItems, groupMode]
  );

  const counts = summary?.status_counts ?? {};
  const waitingReview =
    (counts.analyzed ?? 0) + (counts.pending_review ?? 0) + (counts.confirmed ?? 0);
  const runningTasks =
    (counts.queued_analysis ?? 0) +
    (counts.analyzing ?? 0) +
    (counts.queued_export ?? 0) +
    (counts.exporting ?? 0);

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;

  const renderDesktopRow = (p: ProjectSummary) => {
    const parsed = p.parsed;
    const isParsed = Boolean(parsed?.matched);
    const displayTitle = (isParsed && parsed?.stream_title) || p.title;
    const subParts = isParsed
      ? [
          parsed?.streamer_name,
          parsed?.room_id && !parsed?.streamer_name ? `房间 ${parsed.room_id}` : null,
          p.relative_path,
        ].filter(Boolean)
      : [p.relative_path];

    return (
      <tr key={p.id} className="hover:bg-[var(--raised)] transition-colors">
        <td className="px-3.5 py-3 max-w-md">
          <Link
            to={`/projects/${p.id}`}
            title={p.relative_path}
            className="font-medium text-[var(--text)] hover:text-[var(--accent)] block truncate"
          >
            {displayTitle}
          </Link>
          <span className="text-xs text-[var(--faint)] block truncate mt-0.5">
            {subParts.join(" · ")}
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
        <td
          className="px-3.5 py-3 text-right text-[var(--faint)] tabular-nums whitespace-nowrap"
          title={parsed?.recorded_at ? `更新时间：${formatDateTime(p.updated_at)}` : undefined}
        >
          {parsed?.recorded_at || formatDateTime(p.updated_at)}
        </td>
        <td className="px-3.5 py-3 text-right whitespace-nowrap space-x-2">
          {desktop && (
            <>
              <button
                type="button"
                onClick={() => handleDesktopFileAction(p.relative_path, "open")}
                title="使用默认播放器播放"
                aria-label={`默认播放器播放 ${displayTitle}`}
                className="inline-flex items-center rounded border border-[var(--control)] bg-[var(--ground)] p-1.5 text-[var(--text)] hover:bg-[var(--raised)]"
              >
                <Play className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => handleDesktopFileAction(p.relative_path, "reveal")}
                title={`在${fmLabel}中定位`}
                aria-label={`在${fmLabel}中定位 ${displayTitle}`}
                className="inline-flex items-center rounded border border-[var(--control)] bg-[var(--ground)] p-1.5 text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--raised)]"
              >
                <FolderOpen className="h-3.5 w-3.5" />
              </button>
            </>
          )}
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
                  `确定删除档案「${p.title}」的数据库记录？原始录制文件将被保留。`
                )
              ) {
                deleteMutation.mutate(p.id);
              }
            }}
            className="inline-flex items-center rounded border border-[var(--border)] bg-[var(--ground)] p-1.5 text-[var(--faint)] hover:text-[var(--danger-fg)] hover:border-[var(--danger-border)]"
            title="仅删除档案记录（保留原视频）"
            aria-label={`删除档案 ${p.title}`}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </td>
      </tr>
    );
  };

  const renderMobileRow = (p: ProjectSummary) => {
    const displayTitle = (p.parsed?.matched && p.parsed.stream_title) || p.title;
    return (
      <div key={p.id} className="px-3.5 py-3 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <Link
            to={`/projects/${p.id}`}
            className="text-sm font-medium text-[var(--text)] truncate min-w-0 flex-1"
          >
            {displayTitle}
          </Link>
          <StatusBadge status={p.status} />
        </div>
        <div className="flex items-center justify-between gap-2 text-xs text-[var(--faint)] tabular-nums">
          <span className="truncate">
            {p.parsed?.recorded_at ? `${p.parsed.recorded_at} · ` : ""}
            {formatBytes(p.file_size)} · {p.edit_segment_count} 区间 / {p.export_job_count} 导出
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            {desktop && (
              <>
                <button
                  type="button"
                  onClick={() => handleDesktopFileAction(p.relative_path, "open")}
                  title="使用默认播放器播放"
                  aria-label={`默认播放器播放 ${displayTitle}`}
                  className="inline-flex items-center rounded border border-[var(--control)] bg-[var(--ground)] p-1.5 text-[var(--text)]"
                >
                  <Play className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleDesktopFileAction(p.relative_path, "reveal")}
                  title={`在${fmLabel}中定位`}
                  aria-label={`在${fmLabel}中定位 ${displayTitle}`}
                  className="inline-flex items-center rounded border border-[var(--control)] bg-[var(--ground)] p-1.5 text-[var(--muted)]"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                </button>
              </>
            )}
            <Link
              to={`/projects/${p.id}`}
              className="rounded border border-[var(--control)] bg-[var(--raised)] px-2.5 py-1 text-xs text-[var(--text)]"
            >
              工作区
            </Link>
            <button
              type="button"
              onClick={() => {
                if (
                  window.confirm(
                    `确定删除档案「${p.title}」的数据库记录？原始录制文件将被保留。`
                  )
                ) {
                  deleteMutation.mutate(p.id);
                }
              }}
              className="inline-flex items-center rounded border border-[var(--border)] bg-[var(--ground)] p-1.5 text-[var(--faint)] hover:text-[var(--danger-fg)]"
              aria-label={`删除档案 ${p.title}`}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text)]">分析结果</h1>
          <p className="text-[13px] text-[var(--faint)] mt-0.5 tabular-nums">
            共 {data?.total ?? 0} 条录制分析档案 · 再次打开自动恢复识别与剪辑记录
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <div
            role="group"
            aria-label="时间分组模式"
            className="inline-flex rounded-md border border-[var(--control)] bg-[var(--surface)] p-0.5 text-xs"
          >
            {GROUP_MODE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => updateGroupMode(opt.value)}
                className={`h-7 rounded px-2.5 transition-colors ${
                  groupMode === opt.value
                    ? "bg-[var(--active)] text-[var(--text)] font-medium"
                    : "text-[var(--muted)] hover:text-[var(--text)]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="relative">
            <Search className="h-3.5 w-3.5 text-[var(--faint)] absolute left-2.5 top-2.5" />
            <input
              type="text"
              value={queryText}
              onChange={(e) => {
                setQueryText(e.target.value);
                setPage(1);
              }}
              placeholder="搜索标题或路径..."
              aria-label="搜索分析档案"
              className="h-8 w-52 rounded-md border border-[var(--control)] bg-[var(--surface)] pl-8 pr-2.5 text-[13px] text-[var(--text)] placeholder-[var(--faint)] focus:border-[var(--accent)] focus:outline-none"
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

      {desktopNotice && (
        <div
          role="alert"
          className="rounded-md border border-[var(--danger-border)] bg-[var(--danger-surface)] px-3.5 py-2 text-[13px] text-[var(--danger-fg)] flex items-center justify-between gap-2"
        >
          <span>{desktopNotice}</span>
          <button
            type="button"
            onClick={() => setDesktopNotice(null)}
            className="text-[var(--danger-fg)] hover:underline shrink-0"
          >
            关闭
          </button>
        </div>
      )}

      {/* Unified Status Breakdown Strip */}
      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] grid grid-cols-2 md:grid-cols-4 divide-y md:divide-y-0 md:divide-x divide-[var(--border)]">
        <div className="px-4 py-3">
          <div className="text-xs text-[var(--muted)]">已建档录制</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--text)]">
            {summary?.total_projects ?? data?.total ?? 0}
          </div>
        </div>
        <div className="px-4 py-3">
          <div className="text-xs text-[var(--muted)]">待复核 / 已确认</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--text)]">{waitingReview}</div>
        </div>
        <div className="px-4 py-3">
          <div className="text-xs text-[var(--muted)]">进行中任务</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--text)]">{runningTasks}</div>
        </div>
        <div className="px-4 py-3">
          <div className="text-xs text-[var(--muted)]">已完成导出</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--text)]">
            {counts.exported ?? 0}
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        {isLoading ? (
          <div className="p-6 text-sm text-[var(--faint)]">加载中...</div>
        ) : !data || projectItems.length === 0 ? (
          <div className="p-8 text-center text-sm text-[var(--faint)]">暂无匹配的分析结果。</div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="border-b border-[var(--border)] text-xs text-[var(--faint)]">
                  <tr>
                    <th className="px-3.5 py-2.5 font-normal">录制 / 直播标题</th>
                    <th className="px-3.5 py-2.5 font-normal text-right">时长 / 大小</th>
                    <th className="px-3.5 py-2.5 font-normal">识别状态</th>
                    <th className="px-3.5 py-2.5 font-normal text-right">切片 / 导出</th>
                    <th className="px-3.5 py-2.5 font-normal text-right">录制 / 更新时间</th>
                    <th className="px-3.5 py-2.5 font-normal text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--rule)]">
                  {groupMode !== "none"
                    ? timeGroups.map((group) => {
                        const isCollapsed = Boolean(collapsedGroups[group.key]);
                        const groupLabel = formatTimeGroupHeader(groupMode, group.key);
                        return (
                          <Fragment key={`pgrp-${group.key}`}>
                            <tr
                              className="bg-[var(--raised)] border-y border-[var(--border)]"
                            >
                              <td colSpan={6} className="px-3.5 py-2">
                                <div className="flex items-center justify-between gap-3 text-xs">
                                  <button
                                    type="button"
                                    onClick={() => toggleGroupCollapsed(group.key)}
                                    className="inline-flex items-center gap-1.5 font-medium text-[var(--text)] hover:text-[var(--accent)]"
                                  >
                                    {isCollapsed ? (
                                      <ChevronRight className="h-3.5 w-3.5 text-[var(--faint)]" />
                                    ) : (
                                      <ChevronDown className="h-3.5 w-3.5 text-[var(--faint)]" />
                                    )}
                                    <span>{groupLabel}</span>
                                  </button>
                                  <span className="text-[var(--faint)] tabular-nums">
                                    {group.items.length} 条档案
                                  </span>
                                </div>
                              </td>
                            </tr>
                            {!isCollapsed && group.items.map(renderDesktopRow)}
                          </Fragment>
                        );
                      })
                    : projectItems.map(renderDesktopRow)}
                </tbody>
              </table>
            </div>

            {/* Mobile two-line compact list */}
            <div className="md:hidden divide-y divide-[var(--rule)]">
              {groupMode !== "none"
                ? timeGroups.map((group) => {
                    const isCollapsed = Boolean(collapsedGroups[group.key]);
                    const groupLabel = formatTimeGroupHeader(groupMode, group.key);
                    return (
                      <div key={`mpgrp-${group.key}`} className="divide-y divide-[var(--rule)]">
                        <div className="bg-[var(--raised)] px-3.5 py-2 flex items-center justify-between gap-2 text-xs">
                          <button
                            type="button"
                            onClick={() => toggleGroupCollapsed(group.key)}
                            className="inline-flex items-center gap-1 font-medium text-[var(--text)] truncate"
                          >
                            {isCollapsed ? (
                              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--faint)]" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--faint)]" />
                            )}
                            <span className="truncate">{groupLabel}</span>
                          </button>
                          <span className="text-[var(--faint)] tabular-nums shrink-0">
                            {group.items.length} 条
                          </span>
                        </div>
                        {!isCollapsed && group.items.map(renderMobileRow)}
                      </div>
                    );
                  })
                : projectItems.map(renderMobileRow)}
            </div>
          </>
        )}
      </div>

      {totalPages > 1 && (
        <div className="flex items-center justify-between text-xs text-[var(--faint)] tabular-nums">
          <span>
            第 {page} / {totalPages} 页 · 共 {data?.total ?? 0} 项
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="h-7 rounded border border-[var(--control)] px-2.5 text-[var(--text)] disabled:opacity-40"
            >
              上一页
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="h-7 rounded border border-[var(--control)] px-2.5 text-[var(--text)] disabled:opacity-40"
            >
              下一页
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
