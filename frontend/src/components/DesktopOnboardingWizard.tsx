import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, FolderOpen, X } from "lucide-react";
import { api } from "@/api/client";
import type { SettingsData } from "@/api/types";
import { BrandMark } from "@/components/BrandMark";
import { DesktopMediaTools, DesktopModels } from "@/components/DesktopEnvironment";
import { ThemeSwitcher } from "@/components/ThemeSwitcher";
import { pickLocalDirectory } from "@/lib/desktop";
import { useDesktopModels } from "@/lib/desktopModels";

const steps = ["选择工作目录", "FFmpeg 与计算环境", "AI 模型与下载源"];
const directories = [
  { field: "recording_dir", label: "录制目录（只读源）", title: "选择录制目录" },
  { field: "export_dir", label: "切片输出目录（可写）", title: "选择切片输出目录" },
] as const;
type DirectoryField = typeof directories[number]["field"];

const secondary = "inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-md border border-[var(--control)] px-3 font-medium hover:bg-[var(--raised)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] disabled:opacity-50";
const primary = "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-md bg-[var(--primary-bg)] px-3.5 font-medium text-[var(--primary-ink)] hover:bg-[var(--primary-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-50";

export function DesktopOnboardingWizard({
  mode, settings, onClose, onCompleted,
}: {
  mode: "initial" | "reopen";
  settings: SettingsData;
  onClose?: () => void;
  onCompleted: (updated: SettingsData) => void;
}) {
  const initial = mode === "initial";
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const queryClient = useQueryClient();
  const [step, setStep] = useState(0);
  const [paths, setPaths] = useState({
    recording_dir: settings.recording_dir ?? "",
    export_dir: settings.export_dir ?? "",
  });
  const [mirrorDraft, setMirrorDraft] = useState<string>();
  const [notice, setNotice] = useState("");
  const mirror = mirrorDraft ?? settings.hf_endpoint;
  const modelState = useDesktopModels(step === 2);
  const savingModels = useIsMutating({ mutationKey: ["system", "models", "write"] }) > 0;

  useEffect(() => {
    if (!initial && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [initial]);

  const save = useMutation({
    scope: { id: "settings" },
    mutationFn: api.updateSettings,
    onSuccess: async (updated, payload) => {
      if (payload.onboarding_completed) {
        onCompleted(updated);
        dialog.current?.close();
      } else {
        queryClient.setQueryData(["settings"], updated);
      }
      if (payload.recording_dir !== undefined || payload.export_dir !== undefined) {
        void queryClient.invalidateQueries({ queryKey: ["files"] });
        void queryClient.invalidateQueries({ queryKey: ["projects"] });
        void queryClient.invalidateQueries({ queryKey: ["dashboard", "summary"] });
      }
      if (payload.ffmpeg_path !== undefined || payload.ffprobe_path !== undefined) {
        await queryClient.invalidateQueries({ queryKey: ["system", "status"] });
      }
      if (payload.hf_endpoint !== undefined) {
        void queryClient.invalidateQueries({ queryKey: ["system", "models"] });
      }
    },
  });
  const picker = useMutation({
    mutationFn: ({ field, title }: { field: DirectoryField; title: string }) =>
      pickLocalDirectory(title, paths[field]),
    onSuccess: (path, { field }) => {
      if (path) setPaths((current) => ({ ...current, [field]: path }));
    },
  });
  const goTo = (next: number) => {
    save.reset();
    picker.reset();
    setNotice("");
    setStep(next);
  };
  const saveDirectories = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setNotice("");
    save.mutate({ recording_dir: paths.recording_dir.trim(), export_dir: paths.export_dir.trim() }, {
      onSuccess: (updated) => {
        setPaths({ recording_dir: updated.recording_dir ?? "", export_dir: updated.export_dir ?? "" });
        goTo(1);
      },
    });
  };
  const finish = () => {
    if (initial && (!settings.recording_dir || !settings.export_dir)) {
      goTo(0);
      setNotice("请先保存录制目录和切片输出目录。");
      return;
    }
    save.mutate({ onboarding_completed: true, hf_endpoint: mirror.trim() });
  };
  const error = notice || (picker.error ? String(picker.error) : save.error?.message);
  const busy = save.isPending || picker.isPending || savingModels;
  const finishLabel = modelState.query.data?.downloading
    ? "后台下载，进入工作台"
    : modelState.query.data?.ai_runtime_available && !modelState.ready
      ? "跳过下载，进入工作台"
      : "完成并进入工作台";
  const content = (
    <>
      <header className="flex items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <BrandMark />
          <h1 id={id} className="text-lg font-semibold tracking-tight">桌面环境引导</h1>
        </div>
        {!initial && (
          <button
            type="button"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-[var(--muted)] hover:bg-[var(--raised)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] disabled:opacity-50"
            aria-label="关闭环境引导"
            disabled={busy}
            onClick={() => dialog.current?.close()}
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </header>
      <nav aria-label="环境引导步骤" className="border-b border-[var(--border)] px-5 py-3 sm:px-6">
        <ol className="grid grid-cols-3 gap-2">
          {steps.map((title, index) => (
            <li key={title}>
              <button
                type="button"
                aria-current={step === index ? "step" : undefined}
                disabled={busy}
                onClick={() => goTo(index)}
                className="flex min-h-10 w-full items-center gap-2 rounded-md border border-transparent px-2 py-1.5 text-left text-xs font-medium text-[var(--muted)] hover:bg-[var(--raised)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] aria-[current=step]:border-[var(--border)] aria-[current=step]:bg-[var(--raised)] aria-[current=step]:text-[var(--text)]"
              >
                <span className={"grid h-5 w-5 shrink-0 place-items-center rounded text-[11px] tabular-nums " + (step === index
                  ? "bg-[var(--primary-bg)] text-[var(--primary-ink)]"
                  : "bg-[var(--active)] text-[var(--muted)]")}>{index + 1}</span>
                {title}
              </button>
            </li>
          ))}
        </ol>
      </nav>
      <div className="space-y-4 px-5 py-4 sm:px-6">
        {step === 0 && (
          <form id={id + "-directories"} onSubmit={saveDirectories} className="space-y-4">
            {directories.map(({ field, label, title }) => (
              <div key={field} className="space-y-1.5">
                <label htmlFor={id + field} className="block font-medium text-[var(--muted)]">{label}</label>
                <div className="flex gap-2">
                  <input
                    id={id + field}
                    value={paths[field]}
                    onChange={(event) => setPaths((current) => ({ ...current, [field]: event.target.value }))}
                    required
                    disabled={busy}
                    className="h-9 min-w-0 flex-1 rounded-md border border-[var(--control)] bg-[var(--ground)] px-3 focus:border-[var(--accent)] focus:outline-none"
                  />
                  <button type="button" className={secondary} disabled={busy} onClick={() => picker.mutate({ field, title })}>
                    <FolderOpen className="h-4 w-4" /> 选择<span className="sr-only">{label}</span>
                  </button>
                </div>
              </div>
            ))}
          </form>
        )}
        {step === 1 && (
          <DesktopMediaTools
            paths={settings}
            immediate
            disabled={busy}
            onChange={async (field, path) => { await save.mutateAsync({ [field]: path }); }}
          />
        )}
        {step === 2 && (
          <DesktopModels
            modelState={modelState}
            mirror={mirror}
            onMirrorChange={setMirrorDraft}
            onMirrorSaved={() => setMirrorDraft(undefined)}
            saveMirrorInline
            disabled={busy}
          />
        )}
        {error && step !== 1 && (
          <p role="alert" className="break-words rounded-md border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2 text-[var(--danger-fg)]">
            {error}
          </p>
        )}
      </div>
      <footer className="flex flex-wrap justify-end gap-2 border-t border-[var(--border)] px-5 py-3.5 sm:px-6">
        {step > 0 && (
          <button type="button" onClick={() => goTo(step - 1)} disabled={busy} className={secondary}>
            <ArrowLeft className="h-3.5 w-3.5" /> 上一步
          </button>
        )}
        {step === 0 && (
          <button type="submit" form={id + "-directories"} disabled={busy} className={primary}>
            {save.isPending ? "正在校验并保存…" : "保存并继续"} <ArrowRight className="h-3.5 w-3.5" />
          </button>
        )}
        {step === 1 && (
          <button type="button" onClick={() => goTo(2)} disabled={busy} className={primary}>
            下一步 <ArrowRight className="h-3.5 w-3.5" />
          </button>
        )}
        {step === 2 && (
          <button type="button" onClick={finish} disabled={busy} className={primary}>
            {save.isPending ? "正在保存…" : finishLabel} <ArrowRight className="h-3.5 w-3.5" />
          </button>
        )}
      </footer>
    </>
  );

  return initial ? (
    <main className="relative grid min-h-dvh place-items-center bg-[var(--ground)] px-4 py-14 text-[13px] text-[var(--text)]">
      <div className="absolute right-4 top-4"><ThemeSwitcher variant="icon" /></div>
      <section aria-labelledby={id} className="w-full max-w-[640px] rounded-xl border border-[var(--border)] bg-[var(--surface)]">
        {content}
      </section>
    </main>
  ) : (
    <dialog
      ref={dialog}
      aria-labelledby={id}
      onClose={onClose}
      onCancel={(event) => { if (busy) event.preventDefault(); }}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-[640px] overflow-y-auto overscroll-contain rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[13px] text-[var(--text)] backdrop:overflow-hidden backdrop:overscroll-contain backdrop:bg-[var(--overlay)]"
    >
      {content}
    </dialog>
  );
}
