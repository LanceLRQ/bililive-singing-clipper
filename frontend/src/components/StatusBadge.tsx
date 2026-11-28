import { PROJECT_STATUS_META } from "@/lib/format";

export function StatusBadge({ status }: { status: string | null | undefined }) {
  if (!status) {
    return (
      <span className="inline-flex items-center whitespace-nowrap shrink-0 rounded border border-[#2d2d34] bg-[#1b1b1f] px-2 py-0.5 text-[11px] font-medium text-[#b0b0b6]">
        未建项目
      </span>
    );
  }
  const meta = PROJECT_STATUS_META[status] ?? {
    label: status,
    badgeClass: "bg-[#1b1b1f] text-[#b0b0b6] border-[#2d2d34]",
  };
  return (
    <span
      className={`inline-flex items-center whitespace-nowrap shrink-0 rounded border px-2 py-0.5 text-[11px] font-medium ${meta.badgeClass}`}
    >
      {meta.label}
    </span>
  );
}
