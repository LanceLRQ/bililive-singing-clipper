import { PROJECT_STATUS_META } from "@/lib/format";

export function StatusBadge({ status }: { status: string | null | undefined }) {
  if (!status) {
    return (
      <span className="inline-flex items-center rounded border border-slate-800 bg-slate-900/80 px-2 py-0.5 text-xs text-slate-400">
        未建项目
      </span>
    );
  }
  const meta = PROJECT_STATUS_META[status] ?? {
    label: status,
    badgeClass: "bg-slate-800 text-slate-300 border-slate-700",
  };
  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 text-xs font-medium ${meta.badgeClass}`}
    >
      {meta.label}
    </span>
  );
}
