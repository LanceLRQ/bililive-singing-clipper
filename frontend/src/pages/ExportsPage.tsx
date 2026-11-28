import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUp,
  CheckCircle2,
  ChevronRight,
  FileVideo,
  Folder,
  RefreshCw,
  RotateCw,
  XCircle,
} from "lucide-react";
import { Link } from "react-router-dom";
import { api, ApiError } from "@/api/client";
import { StatusBadge } from "@/components/StatusBadge";
import { formatBytes, formatDateTime, formatDuration } from "@/lib/format";

export function ExportsPage() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<"jobs" | "files">("jobs");
  const [currentPath, setCurrentPath] = useState("");
  const [page, setPage] = useState(1);

  const { data: jobs, isLoading: jobsLoading, refetch: refetchJobs } = useQuery({
    queryKey: ["exports", "jobs"],
    queryFn: () => api.listExportJobs(),
    refetchInterval: (query) => {
      const list = query.state.data ?? [];
      return list.some((j) => j.status === "queued" || j.status === "running") ? 2500 : false;
    },
  });

  const {
    data: filesData,
    isLoading: filesLoading,
    error: filesError,
    refetch: refetchFiles,
  } = useQuery({
    queryKey: ["files", "exports", currentPath, page],
    queryFn: () => api.browseExports({ path: currentPath, page, page_size: 50 }),
    enabled: tab === "files",
  });

  const retryMutation = useMutation({
    mutationFn: (jobId: number) => api.retryExportJob(jobId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["exports", "jobs"] });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: (jobId: number) => api.cancelExportJob(jobId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["exports", "jobs"] });
    },
  });

  const enterDir = (path: string) => {
    setCurrentPath(path);
    setPage(1);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-white">导出任务与目录 B</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            管理经人工确认创建的 FFmpeg 切片队列，并浏览目录 B 中按时间命名的导出结果。
          </p>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <div className="inline-flex rounded border border-[#2a3145] bg-[#13161f] p-0.5">
            <button
              type="button"
              onClick={() => setTab("jobs")}
              className={`rounded px-3 py-1 ${
                tab === "jobs" ? "bg-amber-500 text-slate-950 font-medium" : "text-slate-300"
              }`}
            >
              导出任务 ({jobs?.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setTab("files")}
              className={`rounded px-3 py-1 ${
                tab === "files" ? "bg-amber-500 text-slate-950 font-medium" : "text-slate-300"
              }`}
            >
              目录 B 文件
            </button>
          </div>

          <button
            type="button"
            onClick={() => (tab === "jobs" ? refetchJobs() : refetchFiles())}
            className="inline-flex items-center gap-1.5 rounded border border-[#2a3145] bg-[#13161f] px-3 py-1.5 text-slate-200 hover:bg-[#1c2231]"
          >
            <RefreshCw className="h-3.5 w-3.5" /> 刷新
          </button>
        </div>
      </div>

      {tab === "jobs" ? (
        <div className="space-y-3">
          {jobsLoading ? (
            <div className="p-6 text-sm text-slate-400">加载导出任务...</div>
          ) : !jobs || jobs.length === 0 ? (
            <div className="rounded-lg border border-[#232838] bg-[#13161f] p-8 text-center text-sm text-slate-400">
              暂无导出任务。请在项目详情页确认切片区间后点击「确认并导出」。
            </div>
          ) : (
            jobs.map((job) => (
              <div
                key={job.id}
                className="rounded-lg border border-[#232838] bg-[#13161f] p-4 space-y-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-white">导出任务 #{job.id}</span>
                      <Link
                        to={`/projects/${job.project_id ?? ""}`}
                        className="text-amber-300 hover:underline"
                      >
                        {job.project_title}
                      </Link>
                      <StatusBadge
                        status={
                          job.status === "completed"
                            ? "exported"
                            : job.status === "running"
                              ? "exporting"
                              : job.status === "failed"
                                ? "export_failed"
                                : "queued_export"
                        }
                      />
                    </div>
                    <div className="text-slate-400 font-mono">
                      分组：{job.output_subfolder || "(根目录)"} · 模式 {job.export_mode} ({job.video_codec}/{job.audio_codec}) · 完成 {job.completed_items}/{job.total_items} · 创建于 {formatDateTime(job.created_at)}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {(job.status === "queued" || job.status === "running") && (
                      <button
                        type="button"
                        onClick={() => cancelMutation.mutate(job.id)}
                        className="inline-flex items-center gap-1 rounded border border-rose-700/70 px-2.5 py-1 text-rose-300 hover:bg-rose-950/60"
                      >
                        <XCircle className="h-3.5 w-3.5" /> 取消
                      </button>
                    )}
                    {(job.status === "failed" || job.status === "cancelled") && (
                      <button
                        type="button"
                        onClick={() => retryMutation.mutate(job.id)}
                        className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-amber-300 hover:bg-amber-500/25"
                      >
                        <RotateCw className="h-3.5 w-3.5" /> 重试失败项
                      </button>
                    )}
                  </div>
                </div>

                <div className="divide-y divide-[#1d2232] rounded border border-[#232838] bg-[#0b0d12]">
                  {job.files.map((f) => (
                    <div
                      key={f.id}
                      className="px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                    >
                      <span className="font-mono text-slate-200 truncate">{f.relative_output_path}</span>
                      <div className="flex items-center gap-3 tabular-nums text-slate-400">
                        {f.duration_ms !== null && <span>{formatDuration(f.duration_ms)}</span>}
                        {f.file_size !== null && <span>{formatBytes(f.file_size)}</span>}
                        {f.verified_ok && (
                          <span className="inline-flex items-center gap-1 text-emerald-400">
                            <CheckCircle2 className="h-3.5 w-3.5" /> 校验通过
                          </span>
                        )}
                        {f.status !== "completed" && (
                          <span className={f.status === "failed" ? "text-rose-400" : "text-slate-300"}>
                            {f.error_message || f.status}
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      ) : (
        <>
          <div className="rounded-lg border border-[#232838] bg-[#13161f] p-3 flex flex-wrap items-center gap-1.5 text-xs">
            {filesData?.parent_path !== null && filesData?.parent_path !== undefined && (
              <button
                type="button"
                onClick={() => enterDir(filesData.parent_path ?? "")}
                className="inline-flex items-center gap-1 rounded border border-[#2a3145] px-2 py-1 text-slate-300 hover:bg-[#1c2231]"
              >
                <ArrowUp className="h-3.5 w-3.5" /> 上级
              </button>
            )}
            {filesData?.breadcrumbs.map((crumb, idx) => (
              <span key={crumb.path} className="inline-flex items-center gap-1">
                {idx > 0 && <ChevronRight className="h-3.5 w-3.5 text-slate-500" />}
                <button
                  type="button"
                  onClick={() => enterDir(crumb.path)}
                  className={`rounded px-1.5 py-0.5 hover:bg-[#1c2231] ${
                    idx === filesData.breadcrumbs.length - 1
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
            {filesError ? (
              <div className="p-6 text-sm text-rose-300">
                {filesError instanceof ApiError ? filesError.message : "读取导出目录 B 失败。"}
              </div>
            ) : filesLoading ? (
              <div className="p-6 text-sm text-slate-400">加载中...</div>
            ) : !filesData || filesData.items.length === 0 ? (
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
                  {filesData.items.map((item) => (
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
        </>
      )}
    </div>
  );
}
