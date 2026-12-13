import { Check, Monitor, Moon, Sun } from "lucide-react";
import { Menu, MenuItem, cx } from "@/components/ui";
import { setThemePref, useTheme, type ThemePref } from "@/lib/theme";

export type { ThemePref };

/** Portal light/dark theme; see lib/theme.ts. */
export function usePortalTheme(forced?: ThemePref | null) {
  return useTheme("portal", forced);
}

const options: { value: ThemePref; label: string; icon: typeof Sun }[] = [
  { value: "system", label: "System", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];

/** Header control: System / Light / Dark. */
/** `className` restyles the trigger (e.g. for the brand band). */
export function ThemeToggle({ pref, resolved, className }: { pref: ThemePref; resolved: "light" | "dark"; className?: string }) {
  const Icon = resolved === "dark" ? Moon : Sun;
  return (
    <Menu
      align="right"
      trigger={(t) => (
        <button
          type="button"
          onClick={t}
          aria-label={`Theme: ${options.find((o) => o.value === pref)!.label}`}
          title="Theme"
          className={cx("inline-flex size-8 items-center justify-center rounded-full transition-colors", className ?? "text-muted hover:bg-ink/5 hover:text-ink")}
        >
          <Icon className="size-4" aria-hidden />
        </button>
      )}
      panelClassName="w-40"
    >
      {(close) =>
        options.map((o) => (
          <MenuItem
            key={o.value}
            active={pref === o.value}
            onClick={() => {
              setThemePref("portal", o.value);
              close();
            }}
          >
            <o.icon className="size-4 text-muted" aria-hidden />
            <span className="flex-1">{o.label}</span>
            {pref === o.value && <Check className="size-3.5 text-brand" aria-label="Selected" />}
          </MenuItem>
        ))
      }
    </Menu>
  );
}
