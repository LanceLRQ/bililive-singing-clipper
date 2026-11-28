import { lazy, Suspense } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { api } from "@/api/client";
import { getDesktopBackendConfig, getSidecarLogs, isTauriRuntime, restartSidecar } from "@/lib/desktop";
import { DesktopOnboardingWizard } from "@/components/DesktopOnboardingWizard";
import { Layout } from "@/components/Layout";
import { DashboardPage } from "@/pages/DashboardPage";
import { ExportsPage } from "@/pages/ExportsPage";
import { FileBrowserPage } from "@/pages/FileBrowserPage";
import { LoginPage } from "@/pages/LoginPage";
import { ProjectsPage } from "@/pages/ProjectsPage";
import { SettingsPage } from "@/pages/SettingsPage";

const ProjectDetailPage = lazy(async () => ({
  default: (await import("@/pages/ProjectDetailPage")).ProjectDetailPage,
}));

function ProtectedShell() {
  const desktop = isTauriRuntime();
  const queryClient = useQueryClient();
  const service = useQuery({
    queryKey: ["desktop", "service"],
    queryFn: getDesktopBackendConfig,
    enabled: desktop,
    retry: false,
    refetchIntervalInBackground: true,
    refetchInterval: (query) => {
      if (query.state.data?.status === "starting") return 400;
      return query.state.data?.status === "ready" ? 5000 : false;
    },
  });
  const { data: user, isLoading, isError, error: authError } = useQuery({
    queryKey: desktop ? ["auth", "me", service.data?.pid] : ["auth", "me"],
    queryFn: api.me,
    enabled: !desktop || service.data?.status === "ready",
    retry: false,
  });
  const settings = useQuery({
    queryKey: ["settings"],
    queryFn: api.getSettings,
    enabled: desktop && service.data?.status === "ready" && Boolean(user),
  });
  const restart = useMutation({
    mutationFn: restartSidecar,
    onSuccess: async () => {
      await service.refetch();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["auth", "me"] }),
        queryClient.invalidateQueries({ queryKey: ["settings"] }),
      ]);
    },
  });
  const failure = restart.error || service.error || service.data?.error ||
    (service.data?.status === "stopped" ? "本地服务已停止" : null) ||
    (service.data?.status === "error" ? "本地服务启动失败" : null) || authError;
  const logs = useQuery({
    queryKey: ["desktop", "logs", service.data?.pid, service.data?.status, restart.submittedAt],
    queryFn: getSidecarLogs,
    enabled: desktop && Boolean(failure),
    retry: false,
  });

  if (desktop && (restart.isPending || (!failure && (service.data?.status !== "ready" || !user)))) {
    return (
      <div role="status" className="min-h-screen flex items-center justify-center bg-[var(--ground)] text-sm text-[var(--muted)]">
        正在启动本地服务…
      </div>
    );
  }
  if (desktop && failure) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-[var(--ground)] p-6 text-sm">
        <section className="w-full max-w-xl rounded-lg border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
          <h1 className="font-semibold text-[var(--text)]">无法连接本地服务</h1>
          <p role="alert" className="break-words text-[var(--danger-fg)]">{failure instanceof Error ? failure.message : String(failure)}</p>
          <details className="text-[var(--muted)]">
            <summary className="cursor-pointer">诊断日志</summary>
            <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-all text-xs">
              {logs.isLoading ? "正在读取日志…" : logs.error ? String(logs.error) : logs.data?.join("\n") || "暂无日志"}
            </pre>
          </details>
          <button type="button" onClick={() => restart.mutate()} className="rounded-md bg-[var(--primary-bg)] px-3 py-2 text-[var(--primary-ink)]">
            重启本地服务
          </button>
        </section>
      </main>
    );
  }

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--ground)] text-sm text-[var(--muted)]">
        正在验证会话...
      </div>
    );
  }

  if (isError || !user) {
    return <Navigate to="/login" replace />;
  }

  if (desktop) {
    if (!settings.data) {
      return (
        <main className="flex min-h-screen items-center justify-center bg-[var(--ground)] p-6 text-sm text-[var(--muted)]">
          {settings.error ? (
            <div className="space-y-3 text-center">
              <p role="alert" className="text-[var(--danger-fg)]">无法读取本地设置：{settings.error.message}</p>
              <button type="button" disabled={settings.isFetching} onClick={() => void settings.refetch()} className="rounded-md bg-[var(--primary-bg)] px-3 py-2 text-[var(--primary-ink)] disabled:opacity-50">
                重试
              </button>
            </div>
          ) : <p role="status">正在读取本地设置…</p>}
        </main>
      );
    }
    if (!settings.data.onboarding_completed) {
      return (
        <DesktopOnboardingWizard
          mode="initial"
          settings={settings.data}
          onCompleted={(updated) => queryClient.setQueryData(["settings"], updated)}
        />
      );
    }
  }

  return <Layout user={user} />;
}

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={isTauriRuntime() ? <Navigate to="/" replace /> : <LoginPage />} />
        <Route element={<ProtectedShell />}>
          <Route path="/" element={<DashboardPage />} />
          <Route path="/files" element={<FileBrowserPage />} />
          <Route
            path="/preview"
            element={
              <Suspense fallback={<div role="status" className="p-6 text-sm text-[var(--faint)]">正在加载工作区…</div>}>
                <ProjectDetailPage />
              </Suspense>
            }
          />
          <Route path="/projects" element={<ProjectsPage />} />
          <Route
            path="/projects/:projectId"
            element={
              <Suspense fallback={<div role="status" className="p-6 text-sm text-[var(--faint)]">正在加载工作区…</div>}>
                <ProjectDetailPage />
              </Suspense>
            }
          />
          <Route path="/exports" element={<ExportsPage />} />
          <Route path="/settings" element={<SettingsPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

export default App;
