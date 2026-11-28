import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "@/api/client";
import { StatusBadge } from "@/components/StatusBadge";
import { formatBytes, formatDateTime, formatDuration, PROJECT_STATUS_META } from "@/lib/format";

export function ProjectsPage() {
  const queryClient = useQueryClient();
  const [queryText, setQueryText] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [page, setPage] = useState(1);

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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-white">历史与当前项目</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            每个录制视频对应唯一项目，再次打开自动恢复结果；删除项目记录不会删除原始视频。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-slate-500 absolute left-2.5 top-2" />
            <input
              type="text"
              value={queryText}
              onChange={(e) => {
                setQueryText(e.target.value);
                setPage(1);
              }}
              placeholder="搜索项目标题或路径..."
              className="w-52 rounded border border-[#2a3145] bg-[#13161f] pl-8 pr-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:border-amber-500 focus:outline-none"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            className="rounded border border-[#2a3145] bg-[#13161f] px-2.5 py-1.5 text-slate-200"
          >
            <option value="">全部状态</option>
            {Object.entries(PROJECT_STATUS_META).map(([key, meta]) => (
              <option key={key} value={key}>
                {meta.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="rounded-lg border border-[#232838] bg-[#13161f] overflow-x-auto">
        {isLoading ? (
          <div className="p-6 text-sm text-slate-400">加载中...</div>
        ) : !data || data.items.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">暂无匹配项目。</div>
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#232838] bg-[#10131b] text-slate-400">
              <tr>
                <th className="px-3 py-2.5 font-medium">项目</th>
                <th className="px-3 py-2.5 font-medium">时长 / 大小</th>
                <th className="px-3 py-2.5 font-medium">识别状态</th>
                <th className="px-3 py-2.5 font-medium">切片 / 导出</th>
                <th className="px-3 py-2.5 font-medium">更新时间</th>
                <th className="px-3 py-2.5 font-medium text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1e2333]">
              {data.items.map((p) => (
                <tr key={p.id} className="hover:bg-[#191d29]">
                  <td className="px-3 py-2.5 max-w-sm">
                    <Link
                      to={`/projects/${p.id}`}
                      className="font-medium text-slate-100 hover:text-amber-300 block truncate"
                    >
                      {p.title}
                    </Link>
                    <span className="text-[11px] text-slate-500 block truncate">
                      {p.relative_path}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-slate-300 tabular-nums whitespace-nowrap">
                    {formatDuration(p.duration_ms)} · {formatBytes(p.file_size)}
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <StatusBadge status={p.status} />
                  </td>
                  <td className="px-3 py-2.5 text-slate-300 tabular-nums whitespace-nowrap">
                    {p.edit_segment_count} 区间 / {p.export_job_count} 导出
                  </td>
                  <td className="px-3 py-2.5 text-slate-400 tabular-nums whitespace-nowrap">
                    {formatDateTime(p.updated_at)}
                  </td>
                  <td className="px-3 py-2.5 text-right whitespace-nowrap space-x-2">
                    <Link
                      to={`/projects/${p.id}`}
                      className="inline-block rounded border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-amber-300 hover:bg-amber-500/25"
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
                      className="inline-flex items-center rounded border border-[#2a3145] p-1 text-slate-400 hover:text-rose-300 hover:border-rose-700/60"
                      title="仅删除项目记录（保留原视频）"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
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
