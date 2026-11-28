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
          <h1 className="text-lg font-semibold text-white">录制资源浏览器（目录 A）</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            只读访问服务端允许目录，支持 MP4 / FLV / MKV / MOV / AVI / TS / WebM。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => folderImportMutation.mutate(currentPath)}
            disabled={folderImportMutation.isPending}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#2c3347] bg-[#161b26] px-3 py-1.5 text-xs text-slate-200 hover:bg-[#1f2636] disabled:opacity-50"
          >
            <FolderPlus className="h-3.5 w-3.5 text-amber-400" />
            导入当前文件夹视频
          </button>
          <button
            type="button"
            onClick={() => createBatchMutation.mutate(selectedPaths)}
            disabled={selectedPaths.length === 0 || createBatchMutation.isPending}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#2c3347] bg-[#161b26] px-3 py-1.5 text-xs text-slate-200 hover:bg-[#1f2636] disabled:opacity-40"
          >
            打开 / 创建项目 ({selectedPaths.length})
          </button>
          <button
            type="button"
            onClick={() => batchAnalyzeMutation.mutate(selectedPaths)}
            disabled={selectedPaths.length === 0 || batchAnalyzeMutation.isPending}
            className="inline-flex items-center gap-1.5 rounded-md bg-amber-500 px-3 py-1.5 text-xs font-medium text-slate-950 hover:bg-amber-400 disabled:opacity-40"
          >
            <Sparkles className="h-3.5 w-3.5" />
            排队 AI 识别 ({selectedPaths.length})
          </button>
        </div>
      </div>

      {banner && (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 flex items-center justify-between gap-2">
          <span>{banner}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-amber-300 hover:text-white"
          >
            关闭
          </button>
        </div>
      )}

      <div className="rounded-lg border border-[#232838] bg-[#13161f] p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {data?.parent_path !== null && data?.parent_path !== undefined && (
            <button
              type="button"
              onClick={() => enterDir(data.parent_path ?? "")}
              className="inline-flex items-center gap-1 rounded border border-[#2a3145] px-2 py-1 text-slate-300 hover:bg-[#1c2231]"
            >
              <ArrowUp className="h-3.5 w-3.5" /> 上级
            </button>
          )}
          {data?.breadcrumbs.map((crumb, idx) => (
            <span key={crumb.path} className="inline-flex items-center gap-1">
              {idx > 0 && <ChevronRight className="h-3.5 w-3.5 text-slate-500" />}
              <button
                type="button"
                onClick={() => enterDir(crumb.path)}
                className={`rounded px-1.5 py-0.5 hover:bg-[#1c2231] ${
                  idx === data.breadcrumbs.length - 1
                    ? "text-amber-300 font-medium"
                    : "text-slate-300"
                }`}
              >
                {crumb.name}
              </button>
            </span>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-slate-500 absolute left-2.5 top-2" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="搜索文件名..."
              className="w-44 rounded border border-[#2a3145] bg-[#0b0d12] pl-8 pr-2.5 py-1 text-xs text-white placeholder-slate-500 focus:border-amber-500 focus:outline-none"
            />
          </div>
          <select
            value={`${sortBy}:${sortOrder}`}
            onChange={(e) => {
              const [sb, so] = e.target.value.split(":") as ["name" | "size" | "mtime", "asc" | "desc"];
              setSortBy(sb);
              setSortOrder(so);
            }}
            className="rounded border border-[#2a3145] bg-[#0b0d12] px-2 py-1 text-slate-200"
          >
            <option value="name:asc">名称 ↑</option>
            <option value="name:desc">名称 ↓</option>
            <option value="mtime:desc">修改时间 ↓</option>
            <option value="mtime:asc">修改时间 ↑</option>
            <option value="size:desc">文件大小 ↓</option>
            <option value="size:asc">文件大小 ↑</option>
          </select>
          <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={onlySupported}
              onChange={(e) => {
                setOnlySupported(e.target.checked);
                setPage(1);
              }}
              className="accent-amber-500"
            />
            仅显示视频
          </label>
          <button
            type="button"
            onClick={() => refetch()}
            className="rounded border border-[#2a3145] p-1 text-slate-300 hover:bg-[#1c2231]"
            title="刷新目录"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="rounded-lg border border-[#232838] bg-[#13161f] overflow-x-auto">
        {error ? (
          <div className="p-6 text-sm text-rose-300">
            {error instanceof ApiError
              ? error.message
              : "读取录制目录失败，请确认管理员已在设置页面配置有效目录 A。"}
          </div>
        ) : isLoading ? (
          <div className="p-6 text-sm text-slate-400">正在读取服务端目录...</div>
        ) : !data || data.items.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">当前目录暂无匹配文件。</div>
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#232838] bg-[#10131b] text-slate-400">
              <tr>
                <th className="w-10 px-3 py-2.5">
                  <input
                    type="checkbox"
                    checked={
                      videoItems.length > 0 &&
                      videoItems.every((i) => selectedPaths.includes(i.relative_path))
                    }
                    onChange={toggleSelectAllVisible}
                    className="accent-amber-500"
                  />
                </th>
                <th className="px-3 py-2.5 font-medium">名称</th>
                <th className="px-3 py-2.5 font-medium">规格 / 时长</th>
                <th className="px-3 py-2.5 font-medium">大小</th>
                <th className="px-3 py-2.5 font-medium">修改时间</th>
                <th className="px-3 py-2.5 font-medium">状态</th>
                <th className="px-3 py-2.5 font-medium text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1e2333]">
              {data.items.map((item) => {
                const isDir = item.entry_type === "dir";
                const checked = selectedPaths.includes(item.relative_path);
                return (
                  <tr
                    key={item.relative_path}
                    className="hover:bg-[#191d29] transition-colors"
                  >
                    <td className="px-3 py-2.5">
                      {!isDir && item.is_supported_media && (
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSelect(item.relative_path)}
                          className="accent-amber-500"
                        />
                      )}
                    </td>
                    <td className="px-3 py-2.5 max-w-sm">
                      {isDir ? (
                        <button
                          type="button"
                          onClick={() => enterDir(item.relative_path)}
                          className="flex items-center gap-2 text-slate-100 hover:text-amber-300 font-medium text-left"
                        >
                          <Folder className="h-4 w-4 text-amber-400 shrink-0" />
                          <span className="truncate">{item.name}</span>
                        </button>
                      ) : (
                        <div className="flex items-center gap-2 text-slate-200">
                          <FileVideo className="h-4 w-4 text-sky-400 shrink-0" />
                          <span className="truncate">{item.name}</span>
                          {item.extension && (
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-400">
                              {item.extension}
                            </span>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-slate-400 tabular-nums whitespace-nowrap">
                      {isDir
                        ? "文件夹"
                        : item.duration_ms !== null
                          ? `${formatDuration(item.duration_ms)} · ${
                              item.width && item.height ? `${item.width}x${item.height}` : "-"
                            } · ${item.video_codec ?? "-"}`
                          : "未探测"}
                    </td>
                    <td className="px-3 py-2.5 text-slate-300 tabular-nums whitespace-nowrap">
                      {isDir ? "—" : formatBytes(item.size)}
                    </td>
                    <td className="px-3 py-2.5 text-slate-400 tabular-nums whitespace-nowrap">
                      {formatDateTime(item.mtime)}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      {!isDir && <StatusBadge status={item.project_status} />}
                    </td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap space-x-2">
                      {!isDir && item.is_supported_media && (
                        <>
                          <button
                            type="button"
                            onClick={() => probeMutation.mutate(item.relative_path)}
                            disabled={probeMutation.isPending}
                            className="rounded border border-[#2c3347] px-2 py-1 text-[11px] text-slate-300 hover:bg-[#21283a]"
                          >
                            读取信息
                          </button>
                          {item.project_id ? (
                            <Link
                              to={`/projects/${item.project_id}`}
                              className="inline-block rounded bg-amber-500/20 border border-amber-500/40 px-2 py-1 text-[11px] text-amber-300 hover:bg-amber-500/30"
                            >
                              打开项目
                            </Link>
                          ) : (
                            <button
                              type="button"
                              onClick={() => createBatchMutation.mutate([item.relative_path])}
                              className="rounded bg-amber-500 px-2 py-1 text-[11px] font-medium text-slate-950 hover:bg-amber-400"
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
        )}
      </div>

      {totalPages > 1 && (
        <div className="flex items-center justify-between text-xs text-slate-400">
          <span>共 {data?.total ?? 0} 项</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="rounded border border-[#2a3145] px-2.5 py-1 disabled:opacity-40"
            >
              上一页
            </button>
            <span className="tabular-nums">
              {page} / {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="rounded border border-[#2a3145] px-2.5 py-1 disabled:opacity-40"
            >
              下一页
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
