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
import { DesktopDirectoryAction } from "@/components/DesktopDirectoryAction";
import { useDesktopDirectory } from "@/lib/desktopQueries";
import { formatBytes, formatDateTime, formatDuration, formatEta } from "@/lib/format";

export function ExportsPage() {
  const directory = useDesktopDirectory("export");
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<"jobs" | "files">("jobs");
  const [currentPath, setCurrentPath] = useState("");
  const [page, setPage] = useState(1);

  const { data: jobs, isLoading: jobsLoading, error: jobsError, refetch: refetchJobs } = useQuery({
    queryKey: ["exports", "jobs"],
    queryFn: () => api.listExportJobs(),
    refetchInterval: (query) => {
      const list = query.state.data ?? [];
      return list.some((j) => j.status === "queued" || j.status === "running") ? 1000 : false;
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
    enabled: tab === "files" && directory.ready,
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
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text)]">切片任务</h1>
          <p className="text-[13px] text-[var(--faint)] mt-0.5">
            管理经人工确认的 FFmpeg 切片队列，并浏览按时间命名的导出结果。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          {directory.path !== undefined && (
            <DesktopDirectoryAction
              kind="export"
              path={filesError?.message.includes("尚未配置切片目录") ? null : directory.path}
              allowChange
              onSelected={() => enterDir("")}
            />
          )}
          <div className="inline-flex rounded-md border border-[var(--border)] bg-[var(--surface)] p-0.5">
            <button
              type="button"
              onClick={() => setTab("jobs")}
              className={`h-7 rounded px-3 transition-colors tabular-nums ${
                tab === "jobs"
                  ? "bg-[var(--active)] text-[var(--text)] font-medium"
                  : "text-[var(--muted)] hover:text-[var(--text)]"
              }`}
            >
              导出任务 ({jobs?.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setTab("files")}
              className={`h-7 rounded px-3 transition-colors ${
                tab === "files"
                  ? "bg-[var(--active)] text-[var(--text)] font-medium"
                  : "text-[var(--muted)] hover:text-[var(--text)]"
              }`}
            >
              切片目录文件
            </button>
          </div>

          <button
            type="button"
            disabled={tab === "files" && !directory.ready}
            onClick={() => (tab === "jobs" ? refetchJobs() : refetchFiles())}
            className="h-8 inline-flex items-center gap-1.5 rounded-md border border-[var(--control)] bg-[var(--surface)] px-3 text-[var(--text)] hover:bg-[var(--raised)]"
          >
            <RefreshCw className="h-3.5 w-3.5" /> 刷新
          </button>
        </div>
      </div>

      {directory.error && <p role="alert" className="text-sm text-[var(--danger-fg)]">{directory.error.message}</p>}
      {tab === "jobs" ? (
        <div className="space-y-3">
          {jobsLoading ? (
            <div className="p-6 text-sm text-[var(--faint)]">加载导出任务...</div>
          ) : jobsError ? (
            <p role="alert" className="p-6 text-sm text-[var(--danger-fg)]">{jobsError.message}</p>
          ) : !jobs || jobs.length === 0 ? (
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-8 text-center text-sm text-[var(--faint)]">
              暂无导出任务。请在项目详情页确认剪辑区间后点击「确认并导出」。
            </div>
          ) : (
            jobs.map((job) => {
              const jobPct = Math.round(
                (job.status === "completed" ? 1 : (job.progress ?? 0)) * 100
              );
              const jobEtaText =
                job.status === "running" && job.eta_seconds !== null
                  ? formatEta(job.eta_seconds)
                  : "";
              return (
                <div
                  key={job.id}
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface)] overflow-hidden text-[13px]"
                >
                  <div className="relative overflow-hidden p-4 border-b border-[var(--border)]">
                    {jobPct > 0 && (
                      <div
                        aria-hidden="true"
                        className={`pointer-events-none absolute inset-y-0 left-0 transition-[width] duration-300 ${
                          job.status === "completed"
                            ? "bg-[var(--progress-ok-bg)]"
                            : job.status === "failed"
                              ? "bg-[var(--progress-danger-bg)]"
                              : job.status === "cancelled"
                                ? "bg-[var(--progress-muted-bg)]"
                                : "bg-[var(--progress-running-bg)]"
                        }`}
                        style={{ width: `${jobPct}%` }}
                      />
                    )}
                    {job.status === "running" && (
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute bottom-0 left-0 h-[2px] bg-[var(--accent)] transition-[width] duration-300"
                        style={{ width: `${jobPct}%` }}
                      />
                    )}

                    <div className="relative z-10 flex flex-wrap items-center justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-[var(--text)] tabular-nums">
                            导出任务 #{job.id}
                          </span>
                          <Link
                            to={`/projects/${job.project_id ?? ""}`}
                            className="text-[var(--muted)] hover:text-[var(--text)] hover:underline"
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
                                    : job.status === "cancelled"
                                      ? "cancelled"
                                      : "queued_export"
                            }
                          />
                          <span className="text-xs font-semibold tabular-nums text-[var(--text)]">
                            总进度 {jobPct}%
                          </span>
                          {jobEtaText && (
                            <span className="text-xs tabular-nums text-[var(--warn-fg)]">
                              预计剩余 {jobEtaText}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[var(--faint)] tabular-nums">
                          分组：{job.output_subfolder || "(根目录)"} · 模式 {job.export_mode} (
                          {job.video_codec}/{job.audio_codec}) · 完成 {job.completed_items}/
                          {job.total_items} · {formatDateTime(job.created_at)}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 text-xs">
                        {(job.status === "queued" || job.status === "running") && (
                          <button
                            type="button"
                            onClick={() => cancelMutation.mutate(job.id)}
                            className="h-7 inline-flex items-center gap-1 rounded border border-[var(--danger-border)] bg-[var(--danger-bg)] px-2.5 text-[var(--danger-fg)] hover:bg-[var(--danger-bg-hover)]"
                          >
                            <XCircle className="h-3.5 w-3.5" /> 取消
                          </button>
                        )}
                        {(job.status === "failed" || job.status === "cancelled") && (
                          <button
                            type="button"
                            onClick={() => retryMutation.mutate(job.id)}
                            className="h-7 inline-flex items-center gap-1 rounded border border-[var(--warn-border)] bg-[var(--warn-bg)] px-2.5 text-[var(--warn-fg)] hover:bg-[var(--warn-bg-hover)]"
                          >
                            <RotateCw className="h-3.5 w-3.5" /> 重试失败项
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="p-3">
                    <div className="divide-y divide-[var(--rule)] rounded border border-[var(--border)] bg-[var(--ground)] overflow-hidden">
                      {job.files.map((f) => {
                        const clipPct = Math.round(
                          (f.status === "completed" || f.status === "skipped"
                            ? 1
                            : (f.progress ?? 0)) * 100
                        );
                        const clipEtaText =
                          f.status === "running" && f.eta_seconds !== null
                            ? formatEta(f.eta_seconds)
                            : "";
                        const displayDurationMs = f.duration_ms ?? f.target_duration_ms;
                        const statusLabel =
                          f.status === "running"
                            ? "导出中"
                            : f.status === "queued" || f.status === "pending"
                              ? "排队中"
                              : f.status === "skipped"
                                ? "已跳过"
                                : f.status === "cancelled"
                                  ? "已取消"
                                  : f.status;

                        return (
                          <div
                            key={f.id}
                            className="relative overflow-hidden px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                          >
                            {clipPct > 0 && (
                              <div
                                aria-hidden="true"
                                className={`pointer-events-none absolute inset-y-0 left-0 transition-[width] duration-300 ${
                                  f.status === "completed" || f.status === "skipped"
                                    ? "bg-[var(--progress-ok-bg)]"
                                    : f.status === "failed"
                                      ? "bg-[var(--progress-danger-bg)]"
                                      : f.status === "cancelled"
                                        ? "bg-[var(--progress-muted-bg)]"
                                        : "bg-[var(--progress-running-bg)]"
                                }`}
                                style={{ width: `${clipPct}%` }}
                              />
                            )}
                            {f.status === "running" && (
                              <div
                                aria-hidden="true"
                                className="pointer-events-none absolute bottom-0 left-0 h-[2px] bg-[var(--accent)] transition-[width] duration-300"
                                style={{ width: `${clipPct}%` }}
                              />
                            )}

                            <span className="relative z-10 w-full sm:w-auto sm:min-w-0 sm:flex-1 text-[var(--text)] truncate">
                              {f.relative_output_path}
                            </span>
                            <div className="relative z-10 shrink-0 flex items-center gap-3 text-xs tabular-nums text-[var(--faint)]">
                              {displayDurationMs !== null && displayDurationMs !== undefined && (
                                <span>{formatDuration(displayDurationMs)}</span>
                              )}
                              {f.file_size !== null && <span>{formatBytes(f.file_size)}</span>}
                              {clipEtaText && (
                                <span className="text-[var(--warn-fg)]">剩余 {clipEtaText}</span>
                              )}
                              <span
                                className={
                                  f.status === "running"
                                    ? "text-[var(--warn-fg)] font-semibold"
                                    : f.status === "completed" || f.status === "skipped"
                                      ? "text-[var(--positive)] font-medium"
                                      : "text-[var(--muted)]"
                                }
                              >
                                {clipPct}%
                              </span>
                              {f.verified_ok && (
                                <span className="inline-flex items-center gap-1 text-[var(--positive)]">
                                  <CheckCircle2 className="h-3.5 w-3.5" /> 校验通过
                                </span>
                              )}
                              {f.status !== "completed" && (
                                <span
                                  className={
                                    f.status === "failed"
                                      ? "text-[var(--danger-fg)]"
                                      : "text-[var(--muted)]"
                                  }
                                >
                                  {f.error_message || statusLabel}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      ) : (
        <>
          <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 flex flex-wrap items-center gap-1.5 text-[13px]">
            {filesData?.parent_path !== null && filesData?.parent_path !== undefined && (
              <button
                type="button"
                onClick={() => enterDir(filesData.parent_path ?? "")}
                className="h-7 inline-flex items-center gap-1 rounded border border-[var(--control)] bg-[var(--raised)] px-2 text-[var(--text)] hover:bg-[var(--active)]"
              >
                <ArrowUp className="h-3.5 w-3.5" /> 上级
              </button>
            )}
            {filesData?.breadcrumbs.map((crumb, idx) => (
              <span key={crumb.path} className="inline-flex items-center gap-1">
                {idx > 0 && <ChevronRight className="h-3.5 w-3.5 text-[var(--faint)]" />}
                <button
                  type="button"
                  onClick={() => enterDir(crumb.path)}
                  className={`rounded px-2 py-1 hover:bg-[var(--raised)] ${
                    idx === filesData.breadcrumbs.length - 1
                      ? "text-[var(--text)] font-medium bg-[var(--active)]"
                      : "text-[var(--muted)]"
                  }`}
                >
                  {crumb.name}
                </button>
              </span>
            ))}
          </div>

          <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] overflow-x-auto">
            {filesError ? (
              <div className="p-6 text-sm text-[var(--danger-fg)]">
                {filesError instanceof ApiError ? filesError.message : "读取切片目录失败。"}
              </div>
            ) : directory.path === "" ? (
              <div className="p-6 text-sm text-[var(--muted)]">选择切片目录后可浏览导出文件。</div>
            ) : filesLoading || !directory.ready ? (
              <div className="p-6 text-sm text-[var(--faint)]">加载中...</div>
            ) : !filesData || filesData.items.length === 0 ? (
              <div className="p-8 text-center text-sm text-[var(--faint)]">当前目录暂无导出切片。</div>
            ) : (
              <table className="w-full text-left text-[13px]">
                <thead className="border-b border-[var(--border)] text-xs text-[var(--faint)]">
                  <tr>
                    <th className="px-3.5 py-2.5 font-normal">名称</th>
                    <th className="px-3.5 py-2.5 font-normal text-right">大小</th>
                    <th className="px-3.5 py-2.5 font-normal text-right">修改时间</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--rule)]">
                  {filesData.items.map((item) => (
                    <tr key={item.relative_path} className="hover:bg-[var(--raised)] transition-colors">
                      <td className="px-3.5 py-3">
                        {item.entry_type === "dir" ? (
                          <button
                            type="button"
                            onClick={() => enterDir(item.relative_path)}
                            className="flex items-center gap-2 text-[var(--text)] hover:text-[var(--accent)] font-medium"
                          >
                            <Folder className="h-4 w-4 text-[var(--accent)]" />
                            {item.name}
                          </button>
                        ) : (
                          <div className="flex items-center gap-2 text-[var(--text)]">
                            <FileVideo className="h-4 w-4 text-[var(--positive)]" />
                            {item.name}
                          </div>
                        )}
                      </td>
                      <td className="px-3.5 py-3 text-right text-[var(--muted)] tabular-nums">
                        {item.entry_type === "dir" ? "—" : formatBytes(item.size)}
                      </td>
                      <td className="px-3.5 py-3 text-right text-[var(--faint)] tabular-nums">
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
