import { Monitor, Moon, Sun } from "lucide-react";
import { useThemeStore, type ThemeMode } from "@/store/themeStore";

const THEME_OPTIONS: { mode: ThemeMode; label: string; title: string; icon: typeof Sun }[] = [
  { mode: "light", label: "浅色", title: "浅色模式", icon: Sun },
  { mode: "dark", label: "深色", title: "深色模式", icon: Moon },
  { mode: "system", label: "系统", title: "跟随系统深浅色", icon: Monitor },
];

export function ThemeSwitcher({
  variant = "segmented",
}: {
  variant?: "segmented" | "icon";
}) {
  const { mode, setMode, cycleMode } = useThemeStore();

  if (variant === "icon") {
    const current = THEME_OPTIONS.find((item) => item.mode === mode) ?? THEME_OPTIONS[1];
    const Icon = current.icon;
    return (
      <button
        type="button"
        onClick={cycleMode}
        title={`主题：${current.title}（点击切换）`}
        aria-label={`切换主题，当前为${current.title}`}
        className="h-8 w-8 inline-flex items-center justify-center rounded-md border border-[var(--border)] bg-[var(--raised)] text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--active)] transition-colors"
      >
        <Icon className="h-3.5 w-3.5" />
      </button>
    );
  }

  return (
    <div
      role="group"
      aria-label="界面主题切换"
      className="grid grid-cols-3 rounded-md border border-[var(--border)] bg-[var(--ground)] p-0.5 text-[11px]"
    >
      {THEME_OPTIONS.map(({ mode: itemMode, label, title, icon: Icon }) => {
        const active = mode === itemMode;
        return (
          <button
            key={itemMode}
            type="button"
            onClick={() => setMode(itemMode)}
            aria-pressed={active}
            title={title}
            className={`h-7 rounded flex items-center justify-center gap-1 font-medium transition-colors whitespace-nowrap ${
              active
                ? "bg-[var(--raised)] text-[var(--text)]"
                : "text-[var(--muted)] hover:text-[var(--text)]"
            }`}
          >
            <Icon className="h-3 w-3 shrink-0" />
            <span>{label}</span>
          </button>
        );
      })}
    </div>
  );
}
