import { Fragment, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUp,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileVideo,
  Folder,
  FolderOpen,
  Play,
  RefreshCw,
  Search,
  Sparkles,
} from "lucide-react";
import { Link } from "react-router-dom";
import { api, ApiError } from "@/api/client";
import type { FileEntry } from "@/api/types";
import { StatusBadge } from "@/components/StatusBadge";
import { DesktopDirectoryAction } from "@/components/DesktopDirectoryAction";
import { getFileManagerLabel, isTauriRuntime } from "@/lib/desktop";
import {
  AI_RUNTIME_HINT,
  openManagedPath,
  useDesktopAiAvailable,
  useDesktopDirectory,
} from "@/lib/desktopQueries";
import { formatBytes, formatDateTime, formatDuration } from "@/lib/format";
import {
  formatRecordedTime,
  formatTimeGroupHeader,
  groupItemsByTime,
  type TimeGroupMode,
} from "@/lib/recordingGroup";

const FILE_GROUP_STORAGE_KEY = "bsc.files.groupMode";

const GROUP_MODE_OPTIONS: { value: TimeGroupMode; label: string }[] = [
  { value: "day", label: "按天" },
  { value: "week", label: "按周" },
  { value: "month", label: "按月" },
  { value: "none", label: "列表" },
];

const ACTIVE_STATUSES = new Set(["queued_analysis", "analyzing", "queued_export", "exporting"]);

function getInitialGroupMode(): TimeGroupMode {
  if (typeof window === "undefined") return "day";
  const raw = window.localStorage.getItem(FILE_GROUP_STORAGE_KEY);
  if (raw === "day" || raw === "week" || raw === "month" || raw === "none") return raw;
  return "day";
}

export function FileBrowserPage() {
  const desktop = isTauriRuntime();
  const fmLabel = getFileManagerLabel();
  const directory = useDesktopDirectory("recording");
  const aiAvailable = useDesktopAiAvailable();
  const queryClient = useQueryClient();

  const handleDesktopPathAction = (relativePath: string, action: "open" | "reveal") => {
    void openManagedPath("recordings", relativePath, action).catch((err) => {
      setBanner(err instanceof Error ? err.message : String(err));
    });
  };

  const [currentPath, setCurrentPath] = useState("");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<"recorded_at" | "name" | "size" | "mtime">("recorded_at");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("desc");
  const [groupMode, setGroupMode] = useState<TimeGroupMode>(getInitialGroupMode);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [onlySupported, setOnlySupported] = useState(true);
  const [page, setPage] = useState(1);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [banner, setBanner] = useState<string | null>(null);

  const updateGroupMode = (mode: TimeGroupMode) => {
    setGroupMode(mode);
    window.localStorage.setItem(FILE_GROUP_STORAGE_KEY, mode);
  };

  const toggleGroupCollapsed = (key: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: [
      "files",
      "recordings",
      currentPath,
      search,
      sortBy,
      sortOrder,
      onlySupported,
      page,
    ],
    queryFn: () =>
      api.browseRecordings({
        path: currentPath,
        search,
        sort_by: sortBy,
        sort_order: sortOrder,
        only_supported: onlySupported,
        page,
        page_size: 100,
      }),
    enabled: directory.ready,
    refetchInterval: (query) => {
      const items = query.state.data?.items ?? [];
      const hasActive = items.some(
        (i) => i.project_status !== null && ACTIVE_STATUSES.has(i.project_status)
      );
      return hasActive ? 3000 : false;
    },
  });

  const batchAnalyzeMutation = useMutation({
    mutationFn: (paths: string[]) => api.analyzeFilesBatch(paths, false),
    onSuccess: (analyzed) => {
      queryClient.invalidateQueries({ queryKey: ["files", "recordings"] });
      queryClient.invalidateQueries({ queryKey: ["projects"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard", "summary"] });
      setSelectedPaths([]);
      const queued = analyzed.filter((a) => !a.reused_cache).length;
      const cached = analyzed.filter((a) => a.reused_cache).length;
      setBanner(
        `已为 ${analyzed.length} 个视频建档并安排识别：新入队 ${queued} 个，复用缓存 ${cached} 个（绝不自动导出）。`
      );
    },
    onError: (err) => {
      setBanner(err instanceof ApiError ? err.message : "提交分析队列失败");
    },
  });

  const probeMutation = useMutation({
    mutationFn: (relPath: string) => api.probeFile(relPath, true),
    onSuccess: (sf) => {
      queryClient.invalidateQueries({ queryKey: ["files", "recordings"] });
      setBanner(
        `已完成元数据读取：${sf.file_name}（${formatDuration(sf.duration_ms)}，${sf.video_codec ?? "-"} / ${sf.audio_codec ?? "-"}）`
      );
    },
    onError: (err) => {
      setBanner(err instanceof ApiError ? err.message : "读取元数据失败");
    },
  });

  const items = useMemo(() => data?.items ?? [], [data?.items]);
  const dirItems = useMemo(() => items.filter((item) => item.entry_type === "dir"), [items]);
  const fileItems = useMemo(() => items.filter((item) => item.entry_type === "file"), [items]);
  const videoItems = useMemo(
    () => fileItems.filter((item) => item.is_supported_media),
    [fileItems]
  );

  const timeGroups = useMemo(
    () => groupItemsByTime(fileItems, (item) => item.parsed?.recorded_date, groupMode),
    [fileItems, groupMode]
  );

  const toggleSelect = (relPath: string) => {
    setSelectedPaths((prev) =>
      prev.includes(relPath) ? prev.filter((p) => p !== relPath) : [...prev, relPath]
    );
  };

  const toggleSelectGroup = (groupItems: FileEntry[]) => {
    const paths = groupItems.filter((i) => i.is_supported_media).map((i) => i.relative_path);
    if (paths.length === 0) return;
    const allSelected = paths.every((p) => selectedPaths.includes(p));
    setSelectedPaths((prev) => {
      if (allSelected) {
        const drop = new Set(paths);
        return prev.filter((p) => !drop.has(p));
      }
      const merged = new Set([...prev, ...paths]);
      return Array.from(merged);
    });
  };

  const toggleSelectAllVisible = () => {
    const visiblePaths = videoItems.map((i) => i.relative_path);
    const allSelected =
      visiblePaths.length > 0 && visiblePaths.every((p) => selectedPaths.includes(p));
    setSelectedPaths(allSelected ? [] : visiblePaths);
  };

  const enterDir = (path: string) => {
    setCurrentPath(path);
    setPage(1);
    setSelectedPaths([]);
    setCollapsedGroups({});
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;

  const renderDesktopDirRow = (item: FileEntry) => (
    <tr key={item.relative_path} className="hover:bg-[var(--raised)] transition-colors">
      <td className="px-3 py-3" />
      <td className="px-3 py-3 max-w-sm">
        <button
          type="button"
          onClick={() => enterDir(item.relative_path)}
          className="flex items-center gap-2 text-[var(--text)] hover:text-[var(--accent)] font-medium text-left min-w-0"
          title={item.name}
        >
          <Folder className="h-4 w-4 text-[var(--accent)] shrink-0" />
          <span className="truncate">{item.parsed?.streamer_name || item.name}</span>
          {item.parsed?.matched && item.parsed.room_id && (
            <span className="rounded bg-[var(--raised)] border border-[var(--border)] px-1.5 py-0.5 text-[11px] text-[var(--faint)] tabular-nums shrink-0">
              房间 {item.parsed.room_id}
            </span>
          )}
        </button>
      </td>
      <td className="px-3 py-3 text-[var(--faint)] whitespace-nowrap">文件夹</td>
      <td className="px-3 py-3 text-right text-[var(--muted)] whitespace-nowrap">—</td>
      <td className="px-3 py-3 text-right text-[var(--faint)] tabular-nums whitespace-nowrap">
        {formatDateTime(item.mtime)}
      </td>
      <td className="px-3 py-3 whitespace-nowrap" />
      <td className="px-3 py-3 text-right whitespace-nowrap">
        {desktop && (
          <button
            type="button"
            onClick={() => handleDesktopPathAction(item.relative_path, "open")}
            title={`在${fmLabel}中打开文件夹`}
            className="inline-flex items-center gap-1 rounded border border-[var(--control)] bg-[var(--ground)] px-2.5 py-1 text-xs text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--raised)]"
          >
            <ExternalLink className="h-3 w-3" /> 打开文件夹
          </button>
        )}
      </td>
    </tr>
  );

  const renderDesktopFileRow = (item: FileEntry) => {
    const checked = selectedPaths.includes(item.relative_path);
    const parsed = item.parsed;
    const isParsed = Boolean(parsed?.matched);
    const displayTitle = (isParsed && parsed?.stream_title) || item.name;
    const clockLabel = isParsed
      ? formatRecordedTime(parsed?.recorded_at, parsed?.recorded_date, groupMode)
      : "";
    const targetUrl = item.project_id
      ? `/projects/${item.project_id}`
      : `/preview?path=${encodeURIComponent(item.relative_path)}`;

    return (
      <tr key={item.relative_path} className="hover:bg-[var(--raised)] transition-colors">
        <td className="px-3 py-3">
          {item.is_supported_media && (
            <input
              type="checkbox"
              checked={checked}
              onChange={() => toggleSelect(item.relative_path)}
              aria-label={`选择 ${item.name}`}
              className="accent-[var(--accent)]"
            />
          )}
        </td>
        <td className="px-3 py-3 max-w-md">
          <div className="flex items-center gap-2 text-[var(--text)] min-w-0">
            <FileVideo className="h-4 w-4 text-[var(--info-fg)] shrink-0" />
            {item.is_supported_media ? (
              <Link
                to={targetUrl}
                className="font-medium truncate hover:text-[var(--accent)] transition-colors"
                title={item.name}
              >
                {displayTitle}
              </Link>
            ) : (
              <span className="font-medium truncate" title={item.name}>
                {displayTitle}
              </span>
            )}
            {item.extension && (
              <span className="rounded bg-[var(--raised)] border border-[var(--border)] px-1.5 py-0.5 text-[11px] uppercase text-[var(--faint)] shrink-0">
                {item.extension}
              </span>
            )}
          </div>
          {isParsed && (
            <div className="pl-6 mt-0.5 text-xs text-[var(--faint)] flex items-center gap-2 min-w-0">
              {clockLabel && <span className="tabular-nums shrink-0 text-[var(--muted)]">{clockLabel}</span>}
              {parsed?.streamer_name && <span className="shrink-0">{parsed.streamer_name}</span>}
              {!parsed?.streamer_name && parsed?.room_id && (
                <span className="shrink-0 tabular-nums">房间 {parsed.room_id}</span>
              )}
              <span className="truncate opacity-80" title={item.name}>
                {item.name}
              </span>
            </div>
          )}
        </td>
        <td className="px-3 py-3 text-[var(--faint)] tabular-nums whitespace-nowrap">
          {item.duration_ms !== null
            ? `${formatDuration(item.duration_ms)} · ${
                item.width && item.height ? `${item.width}x${item.height}` : "-"
              } · ${item.video_codec ?? "-"}`
            : "未探测"}
        </td>
        <td className="px-3 py-3 text-right text-[var(--muted)] tabular-nums whitespace-nowrap">
          {formatBytes(item.size)}
        </td>
        <td
          className="px-3 py-3 text-right text-[var(--faint)] tabular-nums whitespace-nowrap"
          title={
            parsed?.recorded_at ? `文件修改时间：${formatDateTime(item.mtime)}` : undefined
          }
        >
          {parsed?.recorded_at || formatDateTime(item.mtime)}
        </td>
        <td className="px-3 py-3 whitespace-nowrap">
          <StatusBadge status={item.project_status} />
        </td>
        <td className="px-3 py-3 text-right whitespace-nowrap space-x-2">
          {item.is_supported_media && (
            <>
              {desktop && (
                <>
                  <button
                    type="button"
                    onClick={() => handleDesktopPathAction(item.relative_path, "open")}
                    title="使用默认播放器播放"
                    aria-label={`默认播放器播放 ${item.name}`}
                    className="inline-flex items-center gap-1 rounded border border-[var(--control)] bg-[var(--ground)] px-2 py-1 text-xs text-[var(--text)] hover:bg-[var(--raised)]"
                  >
                    <Play className="h-3 w-3" /> 播放
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDesktopPathAction(item.relative_path, "reveal")}
                    title={`在${fmLabel}中定位`}
                    aria-label={`在${fmLabel}中定位 ${item.name}`}
                    className="inline-flex items-center gap-1 rounded border border-[var(--control)] bg-[var(--ground)] px-2 py-1 text-xs text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--raised)]"
                  >
                    <FolderOpen className="h-3 w-3" /> 定位
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => probeMutation.mutate(item.relative_path)}
                disabled={probeMutation.isPending}
                className="rounded border border-[var(--control)] bg-[var(--ground)] px-2.5 py-1 text-xs text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--raised)]"
              >
                读取信息
              </button>
              {item.project_id ? (
                <Link
                  to={`/projects/${item.project_id}`}
                  className="inline-block rounded border border-[var(--control)] bg-[var(--raised)] px-2.5 py-1 text-xs text-[var(--text)] hover:bg-[var(--active)]"
                >
                  打开工作区
                </Link>
              ) : (
                <Link
                  to={targetUrl}
                  className="inline-block rounded bg-[var(--primary-bg)] px-2.5 py-1 text-xs font-medium text-[var(--primary-ink)] hover:bg-[var(--primary-hover)]"
                >
                  预览
                </Link>
              )}
            </>
          )}
        </td>
      </tr>
    );
  };

  const renderMobileFileRow = (item: FileEntry) => {
    const checked = selectedPaths.includes(item.relative_path);
    const parsed = item.parsed;
    const isParsed = Boolean(parsed?.matched);
    const displayTitle = (isParsed && parsed?.stream_title) || item.name;
    const timeHint = isParsed
      ? formatRecordedTime(parsed?.recorded_at, parsed?.recorded_date, groupMode)
      : formatDateTime(item.mtime);
    const targetUrl = item.project_id
      ? `/projects/${item.project_id}`
      : `/preview?path=${encodeURIComponent(item.relative_path)}`;

    return (
      <div key={item.relative_path} className="px-3.5 py-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          {item.is_supported_media && (
            <input
              type="checkbox"
              checked={checked}
              onChange={() => toggleSelect(item.relative_path)}
              aria-label={`选择 ${item.name}`}
              className="accent-[var(--accent)] shrink-0"
            />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-[14px] text-[var(--text)]">
              <FileVideo className="h-4 w-4 text-[var(--info-fg)] shrink-0" />
              {item.is_supported_media ? (
                <Link to={targetUrl} className="truncate font-medium hover:text-[var(--accent)]">
                  {displayTitle}
                </Link>
              ) : (
                <span className="truncate font-medium">{displayTitle}</span>
              )}
            </div>
            <div className="text-xs text-[var(--faint)] mt-0.5 tabular-nums pl-6 truncate">
              {timeHint && <span className="mr-1.5 text-[var(--muted)]">{timeHint} ·</span>}
              {formatBytes(item.size)} ·{" "}
              {item.duration_ms !== null ? formatDuration(item.duration_ms) : "未探测"}
            </div>
          </div>
        </div>
        {item.is_supported_media && (
          <div className="flex items-center gap-2 shrink-0">
            <StatusBadge status={item.project_status} />
            {desktop && (
              <>
                <button
                  type="button"
                  onClick={() => handleDesktopPathAction(item.relative_path, "open")}
                  title="使用默认播放器播放"
                  aria-label={`默认播放器播放 ${item.name}`}
                  className="inline-flex items-center rounded border border-[var(--control)] bg-[var(--ground)] p-1.5 text-[var(--text)] hover:bg-[var(--raised)]"
                >
                  <Play className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleDesktopPathAction(item.relative_path, "reveal")}
                  title={`在${fmLabel}中定位`}
                  aria-label={`在${fmLabel}中定位 ${item.name}`}
                  className="inline-flex items-center rounded border border-[var(--control)] bg-[var(--ground)] p-1.5 text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--raised)]"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                </button>
              </>
            )}
            {item.project_id ? (
              <Link
                to={`/projects/${item.project_id}`}
                className="rounded border border-[var(--control)] bg-[var(--raised)] px-2.5 py-1 text-xs text-[var(--text)]"
              >
                打开
              </Link>
            ) : (
              <Link
                to={targetUrl}
                className="rounded bg-[var(--primary-bg)] px-2.5 py-1 text-xs font-medium text-[var(--primary-ink)]"
              >
                预览
              </Link>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text)]">录制目录</h1>
          <p className="text-[13px] text-[var(--faint)] mt-0.5 tabular-nums">
            只读访问 · 共 {data?.total ?? 0} 项 · 自动解析录播文件名并支持按时间分组
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          {directory.path !== undefined && directory.path !== "" && (
            <DesktopDirectoryAction
              kind="recording"
              path={error ? null : directory.path}
              allowChange
              onSelected={() => enterDir("")}
            />
          )}
          <button
            type="button"
            onClick={() => batchAnalyzeMutation.mutate(selectedPaths)}
            disabled={!aiAvailable || selectedPaths.length === 0 || batchAnalyzeMutation.isPending}
            className="h-8 inline-flex items-center gap-1.5 rounded-md bg-[var(--primary-bg)] px-3.5 font-medium text-[var(--primary-ink)] hover:bg-[var(--primary-hover)] disabled:opacity-40 tabular-nums"
          >
            <Sparkles className="h-3.5 w-3.5" />
            排队 AI 识别 ({selectedPaths.length})
          </button>
        </div>
      </div>

      {aiAvailable === false && (
        <p className="rounded-md border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-2 text-xs text-[var(--warn-fg)]">
          {AI_RUNTIME_HINT}
        </p>
      )}
      {banner && (
        <div className="rounded-md border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3.5 py-2 text-[13px] text-[var(--warn-fg)] flex items-center justify-between gap-2">
          <span>{banner}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-[var(--warn-fg)] hover:underline shrink-0"
          >
            关闭
          </button>
        </div>
      )}

      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
          {data?.parent_path !== null && data?.parent_path !== undefined && (
            <button
              type="button"
              onClick={() => enterDir(data.parent_path ?? "")}
              className="h-7 inline-flex items-center gap-1 rounded border border-[var(--control)] bg-[var(--raised)] px-2 text-[var(--text)] hover:bg-[var(--active)]"
            >
              <ArrowUp className="h-3.5 w-3.5" /> 上级
            </button>
          )}
          {data?.breadcrumbs.map((crumb, idx) => (
            <span key={crumb.path} className="inline-flex items-center gap-1">
              {idx > 0 && <ChevronRight className="h-3.5 w-3.5 text-[var(--faint)]" />}
              <button
                type="button"
                onClick={() => enterDir(crumb.path)}
                className={`rounded px-2 py-1 hover:bg-[var(--raised)] ${
                  idx === data.breadcrumbs.length - 1
                    ? "text-[var(--text)] font-medium bg-[var(--active)]"
                    : "text-[var(--muted)]"
                }`}
              >
                {crumb.name}
              </button>
            </span>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <div
            role="group"
            aria-label="时间分组模式"
            className="inline-flex rounded-md border border-[var(--control)] bg-[var(--ground)] p-0.5 text-xs"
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
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="搜索标题、日期或文件名..."
              aria-label="搜索录制文件名"
              className="h-8 w-44 rounded-md border border-[var(--control)] bg-[var(--ground)] pl-8 pr-2.5 text-[13px] text-[var(--text)] placeholder-[var(--faint)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <select
            value={`${sortBy}:${sortOrder}`}
            onChange={(e) => {
              const [sb, so] = e.target.value.split(":") as [
                "recorded_at" | "name" | "size" | "mtime",
                "asc" | "desc",
              ];
              setSortBy(sb);
              setSortOrder(so);
            }}
            aria-label="排序方式"
            className="h-8 rounded-md border border-[var(--control)] bg-[var(--ground)] px-2.5 text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
          >
            <option value="recorded_at:desc">录制时间 ↓</option>
            <option value="recorded_at:asc">录制时间 ↑</option>
            <option value="name:asc">名称 ↑</option>
            <option value="name:desc">名称 ↓</option>
            <option value="mtime:desc">修改时间 ↓</option>
            <option value="mtime:asc">修改时间 ↑</option>
            <option value="size:desc">文件大小 ↓</option>
            <option value="size:asc">文件大小 ↑</option>
          </select>

          <label className="inline-flex items-center gap-1.5 text-[var(--muted)] cursor-pointer select-none px-1">
            <input
              type="checkbox"
              checked={onlySupported}
              onChange={(e) => {
                setOnlySupported(e.target.checked);
                setPage(1);
              }}
              className="accent-[var(--accent)]"
            />
            仅显示视频
          </label>

          <button
            type="button"
            disabled={!directory.ready}
            onClick={() => refetch()}
            className="h-8 w-8 inline-flex items-center justify-center rounded-md border border-[var(--control)] bg-[var(--raised)] text-[var(--text)] hover:bg-[var(--active)]"
            title="刷新目录"
            aria-label="刷新目录"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        {directory.error ? (
          <div role="alert" className="p-6 text-sm text-[var(--danger-fg)]">{directory.error.message}</div>
        ) : directory.path === "" ? (
          <div className="p-6 text-sm text-[var(--muted)] space-y-3">
            <p>选择存放直播录制文件的文件夹。</p>
            <DesktopDirectoryAction kind="recording" path={null} />
          </div>
        ) : error ? (
          <div className="p-6 space-y-3 text-sm text-[var(--danger-fg)]">
            <p>{error instanceof ApiError
              ? error.message
              : "读取录制目录失败，请确认管理员已在设置页面配置有效录制目录。"}</p>
            {isTauriRuntime() ? (
              <DesktopDirectoryAction kind="recording" path={null} onSelected={() => enterDir("")} />
            ) : error.message.includes("尚未配置录制目录") && (
              <Link to="/settings" className="text-[var(--text)] underline">选择录制目录</Link>
            )}
          </div>
        ) : isLoading || !directory.ready ? (
          <div className="p-6 text-sm text-[var(--faint)]">{isTauriRuntime() ? "正在读取本地目录…" : "正在读取服务端目录..."}</div>
        ) : !data || items.length === 0 ? (
          <div className="p-8 text-center text-sm text-[var(--faint)]">当前目录暂无匹配文件。</div>
        ) : (
          <>
            {/* Desktop table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="border-b border-[var(--border)] text-xs text-[var(--faint)]">
                  <tr>
                    <th className="w-10 px-3 py-2.5">
                      <input
                        type="checkbox"
                        checked={
                          videoItems.length > 0 &&
                          videoItems.every((i) => selectedPaths.includes(i.relative_path))
                        }
                        onChange={toggleSelectAllVisible}
                        aria-label="全选当前页视频"
                        className="accent-[var(--accent)]"
                      />
                    </th>
                    <th className="px-3 py-2.5 font-normal">名称 / 直播标题</th>
                    <th className="px-3 py-2.5 font-normal">规格 / 时长</th>
                    <th className="px-3 py-2.5 font-normal text-right">大小</th>
                    <th className="px-3 py-2.5 font-normal text-right">录制 / 修改时间</th>
                    <th className="px-3 py-2.5 font-normal">状态</th>
                    <th className="px-3 py-2.5 font-normal text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--rule)]">
                  {dirItems.map(renderDesktopDirRow)}

                  {groupMode !== "none" && fileItems.length > 0
                    ? timeGroups.map((group) => {
                        const isCollapsed = Boolean(collapsedGroups[group.key]);
                        const groupLabel = formatTimeGroupHeader(groupMode, group.key);
                        const groupTotalBytes = group.items.reduce((acc, i) => acc + i.size, 0);
                        const selectableInGroup = group.items.filter((i) => i.is_supported_media);
                        const selectedInGroup = selectableInGroup.filter((i) =>
                          selectedPaths.includes(i.relative_path)
                        ).length;
                        const allGroupSelected =
                          selectableInGroup.length > 0 &&
                          selectedInGroup === selectableInGroup.length;
                        const someGroupSelected =
                          selectedInGroup > 0 && selectedInGroup < selectableInGroup.length;
                        const sampleTitle = group.items.find(
                          (i) => i.parsed?.stream_title
                        )?.parsed?.stream_title;

                        return (
                          <Fragment key={`group-${group.key}`}>
                            <tr
                              className="bg-[var(--raised)] border-y border-[var(--border)]"
                            >
                              <td colSpan={7} className="px-3 py-2">
                                <div className="flex items-center justify-between gap-3 text-xs">
                                  <div className="flex items-center gap-2 min-w-0">
                                    {selectableInGroup.length > 0 && (
                                      <input
                                        type="checkbox"
                                        checked={allGroupSelected}
                                        ref={(el) => {
                                          if (el) el.indeterminate = someGroupSelected;
                                        }}
                                        onChange={() => toggleSelectGroup(group.items)}
                                        aria-label={`选择分组 ${groupLabel}`}
                                        className="accent-[var(--accent)]"
                                      />
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => toggleGroupCollapsed(group.key)}
                                      className="inline-flex items-center gap-1.5 font-medium text-[var(--text)] hover:text-[var(--accent)] min-w-0"
                                    >
                                      {isCollapsed ? (
                                        <ChevronRight className="h-3.5 w-3.5 text-[var(--faint)] shrink-0" />
                                      ) : (
                                        <ChevronDown className="h-3.5 w-3.5 text-[var(--faint)] shrink-0" />
                                      )}
                                      <span>{groupLabel}</span>
                                    </button>
                                    {sampleTitle && (
                                      <span className="hidden lg:inline text-[var(--faint)] truncate max-w-[280px]">
                                        · {sampleTitle}
                                      </span>
                                    )}
                                  </div>
                                  <span className="text-[var(--faint)] tabular-nums shrink-0">
                                    {group.items.length} 个文件 · {formatBytes(groupTotalBytes)}
                                  </span>
                                </div>
                              </td>
                            </tr>
                            {!isCollapsed && group.items.map(renderDesktopFileRow)}
                          </Fragment>
                        );
                      })
                    : fileItems.map(renderDesktopFileRow)}
                </tbody>
              </table>
            </div>

            {/* Mobile grouped / flat compact list */}
            <div className="md:hidden divide-y divide-[var(--rule)]">
              {dirItems.map((item) => (
                <div key={item.relative_path} className="px-3.5 py-3">
                  <button
                    type="button"
                    onClick={() => enterDir(item.relative_path)}
                    className="w-full text-left"
                  >
                    <div className="flex items-center gap-2 text-[14px] font-medium text-[var(--text)]">
                      <Folder className="h-4 w-4 text-[var(--accent)] shrink-0" />
                      <span className="truncate">{item.parsed?.streamer_name || item.name}</span>
                    </div>
                    <div className="text-xs text-[var(--faint)] mt-0.5 tabular-nums pl-6">
                      文件夹
                      {item.parsed?.matched && item.parsed.room_id
                        ? ` · 房间 ${item.parsed.room_id}`
                        : ` · ${formatDateTime(item.mtime)}`}
                    </div>
                  </button>
                </div>
              ))}

              {groupMode !== "none" && fileItems.length > 0
                ? timeGroups.map((group) => {
                    const isCollapsed = Boolean(collapsedGroups[group.key]);
                    const groupLabel = formatTimeGroupHeader(groupMode, group.key);
                    const selectableInGroup = group.items.filter((i) => i.is_supported_media);
                    const allGroupSelected =
                      selectableInGroup.length > 0 &&
                      selectableInGroup.every((i) => selectedPaths.includes(i.relative_path));

                    return (
                      <div key={`mgroup-${group.key}`} className="divide-y divide-[var(--rule)]">
                        <div className="bg-[var(--raised)] px-3.5 py-2 flex items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2 min-w-0">
                            {selectableInGroup.length > 0 && (
                              <input
                                type="checkbox"
                                checked={allGroupSelected}
                                onChange={() => toggleSelectGroup(group.items)}
                                aria-label={`选择分组 ${groupLabel}`}
                                className="accent-[var(--accent)] shrink-0"
                              />
                            )}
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
                          </div>
                          <span className="text-[var(--faint)] tabular-nums shrink-0">
                            {group.items.length} 个
                          </span>
                        </div>
                        {!isCollapsed && group.items.map(renderMobileFileRow)}
                      </div>
                    );
                  })
                : fileItems.map(renderMobileFileRow)}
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
