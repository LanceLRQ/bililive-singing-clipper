import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUp,
  ChevronRight,
  FileVideo,
  Folder,
  FolderPlus,
  RefreshCw,
  Search,
  Sparkles,
} from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { api, ApiError } from "@/api/client";
import { StatusBadge } from "@/components/StatusBadge";
import { formatBytes, formatDateTime, formatDuration } from "@/lib/format";

export function FileBrowserPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [currentPath, setCurrentPath] = useState("");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<"name" | "size" | "mtime">("name");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("asc");
  const [onlySupported, setOnlySupported] = useState(true);
  const [page, setPage] = useState(1);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [banner, setBanner] = useState<string | null>(null);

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
        page_size: 50,
      }),
  });

  const createBatchMutation = useMutation({
    mutationFn: (paths: string[]) => api.createProjectsBatch(paths),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["files", "recordings"] });
      queryClient.invalidateQueries({ queryKey: ["projects"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard", "summary"] });
      setSelectedPaths([]);
      setBanner(
        `已处理 ${res.projects.length} 个项目（新建 ${res.created_count}，复用已有 ${res.existing_count}）。分析或导出需人工进入项目操作。`
      );
      if (res.projects.length === 1) {
        navigate(`/projects/${res.projects[0].id}`);
      }
    },
    onError: (err) => {
      setBanner(err instanceof ApiError ? err.message : "创建项目失败");
    },
  });

  const folderImportMutation = useMutation({
    mutationFn: (folderPath: string) => api.createProjectsFromFolder(folderPath, false),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["files", "recordings"] });
      queryClient.invalidateQueries({ queryKey: ["projects"] });
      setBanner(
        res.projects.length === 0
          ? "当前文件夹内没有支持的视频文件。"
          : `已为文件夹内 ${res.projects.length} 个视频建档（新建 ${res.created_count}，已有 ${res.existing_count}）。`
      );
    },
    onError: (err) => {
      setBanner(err instanceof ApiError ? err.message : "导入文件夹失败");
    },
  });

  const batchAnalyzeMutation = useMutation({
    mutationFn: async (paths: string[]) => {
      const created = await api.createProjectsBatch(paths);
      const ids = created.projects.map((p) => p.id);
      const analyzed = await api.analyzeBatch(ids, false);
      return { created, analyzed };
    },
    onSuccess: ({ created, analyzed }) => {
      queryClient.invalidateQueries({ queryKey: ["files", "recordings"] });
      queryClient.invalidateQueries({ queryKey: ["projects"] });
      setSelectedPaths([]);
      const queued = analyzed.filter((a) => !a.reused_cache).length;
      const cached = analyzed.filter((a) => a.reused_cache).length;
      setBanner(
        `已为 ${created.projects.length} 个视频安排识别：新入队 ${queued} 个，复用缓存 ${cached} 个（绝不自动导出）。`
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

  const videoItems = (data?.items ?? []).filter(
    (item) => item.entry_type === "file" && item.is_supported_media
  );

  const toggleSelect = (relPath: string) => {
    setSelectedPaths((prev) =>
      prev.includes(relPath) ? prev.filter((p) => p !== relPath) : [...prev, relPath]
    );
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
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-white">录制目录</h1>
          <p className="text-[13px] text-[var(--faint)] mt-0.5 tabular-nums">
            只读访问 · 共 {data?.total ?? 0} 项 · 支持 MP4 / FLV / MKV / MOV / AVI / TS / WebM
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <button
            type="button"
            onClick={() => folderImportMutation.mutate(currentPath)}
            disabled={folderImportMutation.isPending}
            className="h-8 inline-flex items-center gap-1.5 rounded-md border border-[var(--control)] bg-[var(--raised)] px-3 text-[var(--text)] hover:bg-[var(--active)] disabled:opacity-50"
          >
            <FolderPlus className="h-3.5 w-3.5 text-[var(--accent)]" />
            导入当前文件夹
          </button>
          <button
            type="button"
            onClick={() => createBatchMutation.mutate(selectedPaths)}
            disabled={selectedPaths.length === 0 || createBatchMutation.isPending}
            className="h-8 inline-flex items-center gap-1.5 rounded-md border border-[var(--control)] bg-[var(--raised)] px-3 text-[var(--text)] hover:bg-[var(--active)] disabled:opacity-40 tabular-nums"
          >
            打开 / 创建项目 ({selectedPaths.length})
          </button>
          <button
            type="button"
            onClick={() => batchAnalyzeMutation.mutate(selectedPaths)}
            disabled={selectedPaths.length === 0 || batchAnalyzeMutation.isPending}
            className="h-8 inline-flex items-center gap-1.5 rounded-md bg-[var(--primary-bg)] px-3.5 font-medium text-[var(--primary-ink)] hover:bg-[var(--primary-hover)] disabled:opacity-40 tabular-nums"
          >
            <Sparkles className="h-3.5 w-3.5" />
            排队 AI 识别 ({selectedPaths.length})
          </button>
        </div>
      </div>

      {banner && (
        <div className="rounded-md border border-[#4c3c1d] bg-[#2b2212] px-3.5 py-2 text-[13px] text-[#ebb44c] flex items-center justify-between gap-2">
          <span>{banner}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-white/80 hover:text-white shrink-0"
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
                    ? "text-white font-medium bg-[var(--active)]"
                    : "text-[var(--muted)]"
                }`}
              >
                {crumb.name}
              </button>
            </span>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-[var(--faint)] absolute left-2.5 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="搜索文件名..."
              aria-label="搜索录制文件名"
              className="h-8 w-44 rounded-md border border-[var(--control)] bg-[var(--ground)] pl-8 pr-2.5 text-[13px] text-white placeholder-[#8e8e95] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
          <select
            value={`${sortBy}:${sortOrder}`}
            onChange={(e) => {
              const [sb, so] = e.target.value.split(":") as ["name" | "size" | "mtime", "asc" | "desc"];
              setSortBy(sb);
              setSortOrder(so);
            }}
            aria-label="排序方式"
            className="h-8 rounded-md border border-[var(--control)] bg-[var(--ground)] px-2.5 text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
          >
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
              className="accent-[#e8a23b]"
            />
            仅显示视频
          </label>
          <button
            type="button"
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
        {error ? (
          <div className="p-6 text-sm text-[#f06e84]">
            {error instanceof ApiError
              ? error.message
              : "读取录制目录失败，请确认管理员已在设置页面配置有效录制目录。"}
          </div>
        ) : isLoading ? (
          <div className="p-6 text-sm text-[var(--faint)]">正在读取服务端目录...</div>
        ) : !data || data.items.length === 0 ? (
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
                        className="accent-[#e8a23b]"
                      />
                    </th>
                    <th className="px-3 py-2.5 font-normal">名称</th>
                    <th className="px-3 py-2.5 font-normal">规格 / 时长</th>
                    <th className="px-3 py-2.5 font-normal text-right">大小</th>
                    <th className="px-3 py-2.5 font-normal text-right">修改时间</th>
                    <th className="px-3 py-2.5 font-normal">状态</th>
                    <th className="px-3 py-2.5 font-normal text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--rule)]">
                  {data.items.map((item) => {
                    const isDir = item.entry_type === "dir";
                    const checked = selectedPaths.includes(item.relative_path);
                    return (
                      <tr
                        key={item.relative_path}
                        className="hover:bg-[var(--raised)] transition-colors"
                      >
                        <td className="px-3 py-3">
                          {!isDir && item.is_supported_media && (
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleSelect(item.relative_path)}
                              aria-label={`选择 ${item.name}`}
                              className="accent-[#e8a23b]"
                            />
                          )}
                        </td>
                        <td className="px-3 py-3 max-w-sm">
                          {isDir ? (
                            <button
                              type="button"
                              onClick={() => enterDir(item.relative_path)}
                              className="flex items-center gap-2 text-white hover:text-[var(--accent)] font-medium text-left"
                            >
                              <Folder className="h-4 w-4 text-[var(--accent)] shrink-0" />
                              <span className="truncate">{item.name}</span>
                            </button>
                          ) : (
                            <div className="flex items-center gap-2 text-[var(--text)] min-w-0">
                              <FileVideo className="h-4 w-4 text-[#5ea8dc] shrink-0" />
                              <span className="truncate">{item.name}</span>
                              {item.extension && (
                                <span className="rounded bg-[var(--raised)] border border-[var(--border)] px-1.5 py-0.5 text-[11px] uppercase text-[var(--faint)] shrink-0">
                                  {item.extension}
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-3 text-[var(--faint)] tabular-nums whitespace-nowrap">
                          {isDir
                            ? "文件夹"
                            : item.duration_ms !== null
                              ? `${formatDuration(item.duration_ms)} · ${
                                  item.width && item.height ? `${item.width}x${item.height}` : "-"
                                } · ${item.video_codec ?? "-"}`
                              : "未探测"}
                        </td>
                        <td className="px-3 py-3 text-right text-[var(--muted)] tabular-nums whitespace-nowrap">
                          {isDir ? "—" : formatBytes(item.size)}
                        </td>
                        <td className="px-3 py-3 text-right text-[var(--faint)] tabular-nums whitespace-nowrap">
                          {formatDateTime(item.mtime)}
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap">
                          {!isDir && <StatusBadge status={item.project_status} />}
                        </td>
                        <td className="px-3 py-3 text-right whitespace-nowrap space-x-2">
                          {!isDir && item.is_supported_media && (
                            <>
                              <button
                                type="button"
                                onClick={() => probeMutation.mutate(item.relative_path)}
                                disabled={probeMutation.isPending}
                                className="rounded border border-[var(--control)] bg-[var(--ground)] px-2.5 py-1 text-xs text-[var(--muted)] hover:text-white hover:bg-[var(--raised)]"
                              >
                                读取信息
                              </button>
                              {item.project_id ? (
                                <Link
                                  to={`/projects/${item.project_id}`}
                                  className="inline-block rounded border border-[var(--control)] bg-[var(--raised)] px-2.5 py-1 text-xs text-white hover:bg-[var(--active)]"
                                >
                                  打开项目
                                </Link>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => createBatchMutation.mutate([item.relative_path])}
                                  className="rounded bg-[var(--primary-bg)] px-2.5 py-1 text-xs font-medium text-[var(--primary-ink)] hover:bg-[var(--primary-hover)]"
                                >
                                  建档
                                </button>
                              )}
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile two-line compact list */}
            <div className="md:hidden divide-y divide-[var(--rule)]">
              {data.items.map((item) => {
                const isDir = item.entry_type === "dir";
                const checked = selectedPaths.includes(item.relative_path);
                return (
                  <div key={item.relative_path} className="px-3.5 py-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      {!isDir && item.is_supported_media && (
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSelect(item.relative_path)}
                          aria-label={`选择 ${item.name}`}
                          className="accent-[#e8a23b] shrink-0"
                        />
                      )}
                      {isDir ? (
                        <button
                          type="button"
                          onClick={() => enterDir(item.relative_path)}
                          className="min-w-0 text-left flex-1"
                        >
                          <div className="flex items-center gap-2 text-[14px] font-medium text-white">
                            <Folder className="h-4 w-4 text-[var(--accent)] shrink-0" />
                            <span className="truncate">{item.name}</span>
                          </div>
                          <div className="text-xs text-[var(--faint)] mt-0.5 tabular-nums pl-6">
                            文件夹 · {formatDateTime(item.mtime)}
                          </div>
                        </button>
                      ) : (
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 text-[14px] text-white">
                            <FileVideo className="h-4 w-4 text-[#5ea8dc] shrink-0" />
                            <span className="truncate">{item.name}</span>
                          </div>
                          <div className="text-xs text-[var(--faint)] mt-0.5 tabular-nums pl-6">
                            {formatBytes(item.size)} ·{" "}
                            {item.duration_ms !== null ? formatDuration(item.duration_ms) : "未探测"}
                          </div>
                        </div>
                      )}
                    </div>
                    {!isDir && item.is_supported_media && (
                      <div className="flex items-center gap-2 shrink-0">
                        <StatusBadge status={item.project_status} />
                        {item.project_id ? (
                          <Link
                            to={`/projects/${item.project_id}`}
                            className="rounded border border-[var(--control)] bg-[var(--raised)] px-2.5 py-1 text-xs text-white"
                          >
                            打开
                          </Link>
                        ) : (
                          <button
                            type="button"
                            onClick={() => createBatchMutation.mutate([item.relative_path])}
                            className="rounded bg-[var(--primary-bg)] px-2.5 py-1 text-xs font-medium text-[var(--primary-ink)]"
                          >
                            建档
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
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
