import { PROJECT_STATUS_META } from "@/lib/format";

export function StatusBadge({ status }: { status: string | null | undefined }) {
  if (!status) {
    return (
      <span className="inline-flex items-center whitespace-nowrap shrink-0 rounded border border-[var(--pill-neutral-border)] bg-[var(--pill-neutral-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--pill-neutral-fg)]">
        未建项目
      </span>
    );
  }
  const meta = PROJECT_STATUS_META[status] ?? {
    label: status,
    badgeClass:
      "bg-[var(--pill-neutral-bg)] text-[var(--pill-neutral-fg)] border-[var(--pill-neutral-border)]",
  };
  return (
    <span
      className={`inline-flex items-center whitespace-nowrap shrink-0 rounded border px-2 py-0.5 text-[11px] font-medium ${meta.badgeClass}`}
    >
      {meta.label}
    </span>
  );
}
