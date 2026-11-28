import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowUp, ChevronRight, FileVideo, Folder, RefreshCw } from "lucide-react";
import { api, ApiError } from "@/api/client";
import { formatBytes, formatDateTime } from "@/lib/format";

export function ExportsPage() {
  const [currentPath, setCurrentPath] = useState("");
  const [page, setPage] = useState(1);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["files", "exports", currentPath, page],
    queryFn: () => api.browseExports({ path: currentPath, page, page_size: 50 }),
  });

  const enterDir = (path: string) => {
    setCurrentPath(path);
    setPage(1);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-white">导出管理（目录 B）</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            浏览目录 B 中按时间组文件夹保存的导出切片；仅在人工确认后才会产生导出文件。
          </p>
        </div>
        <button
          type="button"
          onClick={() => refetch()}
          className="inline-flex items-center gap-1.5 rounded border border-[#2a3145] bg-[#13161f] px-3 py-1.5 text-xs text-slate-200 hover:bg-[#1c2231]"
        >
          <RefreshCw className="h-3.5 w-3.5" /> 刷新目录 B
        </button>
      </div>

      <div className="rounded-lg border border-[#232838] bg-[#13161f] p-3 flex flex-wrap items-center gap-1.5 text-xs">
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

      <div className="rounded-lg border border-[#232838] bg-[#13161f] overflow-x-auto">
        {error ? (
          <div className="p-6 text-sm text-rose-300">
            {error instanceof ApiError ? error.message : "读取导出目录 B 失败。"}
          </div>
        ) : isLoading ? (
          <div className="p-6 text-sm text-slate-400">加载中...</div>
        ) : !data || data.items.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">当前目录暂无导出切片。</div>
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#232838] bg-[#10131b] text-slate-400">
              <tr>
                <th className="px-3 py-2.5 font-medium">名称</th>
                <th className="px-3 py-2.5 font-medium">大小</th>
                <th className="px-3 py-2.5 font-medium">修改时间</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1e2333]">
              {data.items.map((item) => (
                <tr key={item.relative_path} className="hover:bg-[#191d29]">
                  <td className="px-3 py-2.5">
                    {item.entry_type === "dir" ? (
                      <button
                        type="button"
                        onClick={() => enterDir(item.relative_path)}
                        className="flex items-center gap-2 text-slate-100 hover:text-amber-300 font-medium"
                      >
                        <Folder className="h-4 w-4 text-amber-400" />
                        {item.name}
                      </button>
                    ) : (
                      <div className="flex items-center gap-2 text-slate-200">
                        <FileVideo className="h-4 w-4 text-emerald-400" />
                        {item.name}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-slate-300 tabular-nums">
                    {item.entry_type === "dir" ? "—" : formatBytes(item.size)}
                  </td>
                  <td className="px-3 py-2.5 text-slate-400 tabular-nums">
                    {formatDateTime(item.mtime)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
