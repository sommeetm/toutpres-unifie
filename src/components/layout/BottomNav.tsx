"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  CalendarDays,
  CloudSun,
  Footprints,
  Home,
  Settings,
  type LucideIcon,
} from "lucide-react";

export type Univers = "accueil" | "services" | "balades" | "agenda" | "meteo";

const ITEMS: {
  key: Univers;
  label: string;
  href: string;
  icon: LucideIcon;
  actifPill: string;
  actifText: string;
}[] = [
  {
    key: "accueil",
    label: "Accueil",
    href: "/",
    icon: Home,
    actifPill: "bg-primary-tint text-primary",
    actifText: "text-primary font-extrabold",
  },
  {
    key: "services",
    label: "Services",
    href: "/territoire/",
    icon: Settings,
    actifPill: "bg-territoire-tint text-territoire",
    actifText: "text-territoire font-extrabold",
  },
  {
    key: "balades",
    label: "Balades",
    href: "/balades/",
    icon: Footprints,
    actifPill: "bg-balades-tint text-balades",
    actifText: "text-balades font-extrabold",
  },
  {
    key: "agenda",
    label: "Agenda",
    href: "/sortir/",
    icon: CalendarDays,
    actifPill: "bg-amber-tint text-agenda",
    actifText: "text-agenda font-extrabold",
  },
  {
    key: "meteo",
    label: "Météo",
    href: "/meteo/",
    icon: CloudSun,
    actifPill: "bg-meteo-tint text-meteo",
    actifText: "text-meteo font-extrabold",
  },
];

function detecterUnivers(pathname: string | null, fallback: Univers): Univers {
  if (!pathname) return fallback;
  if (pathname.startsWith("/territoire") || pathname.startsWith("/services")) {
    return "services";
  }
  if (pathname.startsWith("/balades")) return "balades";
  if (pathname.startsWith("/sortir")) return "agenda";
  if (pathname.startsWith("/meteo")) return "meteo";
  if (pathname === "/" || pathname === "") return "accueil";
  return fallback;
}

export default function BottomNav({
  active = "accueil",
  nuit = false,
}: {
  active?: Univers;
  nuit?: boolean;
}) {
  const pathname = usePathname();
  const current = detecterUnivers(pathname, active);

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex justify-center px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <nav
        id="bottom-nav-bar"
        aria-label="Navigation Tout près"
        className={`pointer-events-auto flex w-full max-w-md items-center justify-around rounded-[28px] border px-2 py-2 shadow-nav backdrop-blur-lg ${
          nuit
            ? "border-white/15 bg-nuit-surface/85"
            : "border-white/70 bg-surface/85"
        }`}
      >
        {ITEMS.map(({ key, label, href, icon: Icon, actifPill, actifText }) => {
          const on = key === current;

          return (
            <Link
              key={key}
              href={href}
              aria-current={on ? "page" : undefined}
              className={`group flex min-w-[58px] flex-col items-center justify-center gap-0.5 rounded-2xl px-1 py-0.5 font-display text-[11px] transition active:scale-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 sm:min-w-[70px] ${
                nuit
                  ? "focus-visible:outline-nuit-accent"
                  : "focus-visible:outline-primary"
              }`}
            >
              <span
                className={`flex h-8 w-12 items-center justify-center rounded-full transition-all duration-200 ${
                  on
                    ? nuit
                      ? "bg-nuit-accent/20 text-nuit-accent"
                      : actifPill
                    : nuit
                    ? "text-nuit-soft group-hover:bg-white/10"
                    : "text-ink-soft group-hover:bg-sable"
                }`}
              >
                <Icon
                  size={20}
                  strokeWidth={on ? 2.4 : 1.9}
                  aria-hidden
                />
              </span>
              <span
                className={`leading-tight transition-colors ${
                  on
                    ? nuit
                      ? "font-extrabold text-nuit-accent"
                      : actifText
                    : nuit
                    ? "font-semibold text-nuit-soft"
                    : "font-semibold text-ink-soft"
                }`}
              >
                {label}
              </span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
