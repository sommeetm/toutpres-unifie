"use client";

import { useId } from "react";

export interface WeatherIconProps {
  icon?: string;
  code?: number;
  label?: string;
  isNight?: boolean;
  className?: string;
}

function resolveIconKey(icon?: string, code?: number): string {
  if (icon) return icon;
  if (typeof code === "number") {
    if (code === 0) return "clear";
    if (code === 1 || code === 2) return "partly";
    if (code === 45 || code === 48) return "fog";
    if (code >= 51 && code <= 57) return "drizzle";
    if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return "rain";
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
    if (code >= 95) return "thunder";
    return "cloud";
  }
  return "partly";
}

function SunSvg({ uid }: { uid: string }) {
  return (
    <g>
      <defs>
        <radialGradient id={`${uid}-sun`} cx="40%" cy="35%" r="65%">
          <stop offset="0%" stopColor="#FFE066" />
          <stop offset="65%" stopColor="#F59E0B" />
          <stop offset="100%" stopColor="#D97706" />
        </radialGradient>
      </defs>
      <g stroke="#F59E0B" strokeWidth="3.2" strokeLinecap="round">
        <line x1="32" y1="5" x2="32" y2="12" />
        <line x1="32" y1="52" x2="32" y2="59" />
        <line x1="5" y1="32" x2="12" y2="32" />
        <line x1="52" y1="32" x2="59" y2="32" />
        <line x1="12.9" y1="12.9" x2="17.8" y2="17.8" />
        <line x1="46.2" y1="46.2" x2="51.1" y2="51.1" />
        <line x1="51.1" y1="12.9" x2="46.2" y2="17.8" />
        <line x1="17.8" y1="46.2" x2="12.9" y2="51.1" />
      </g>
      <circle cx="32" cy="32" r="14" fill={`url(#${uid}-sun)`} />
    </g>
  );
}

function MoonSvg({ uid }: { uid: string }) {
  return (
    <g>
      <defs>
        <linearGradient id={`${uid}-moon`} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#FDE68A" />
          <stop offset="100%" stopColor="#D97706" />
        </linearGradient>
      </defs>
      <path
        d="M44.5 39.2A17.5 17.5 0 0 1 24.8 19.5c0-3.3.9-6.4 2.5-9.1A18.5 18.5 0 1 0 53.6 36.7c-2.7 1.6-5.8 2.5-9.1 2.5Z"
        fill={`url(#${uid}-moon)`}
      />
      <circle cx="47" cy="15" r="2.2" fill="#FBBF24" />
      <circle cx="54" cy="23" r="1.4" fill="#FDE68A" />
    </g>
  );
}

function CloudBase({
  uid,
  top = 24,
  tint = "default",
}: {
  uid: string;
  top?: number;
  tint?: "default" | "rain" | "storm";
}) {
  const stops =
    tint === "rain"
      ? ["#E2E8F0", "#94A3B8", "#64748B"]
      : tint === "storm"
        ? ["#94A3B8", "#475569", "#334155"]
        : ["#FFFFFF", "#E2E8F0", "#CBD5E1"];

  return (
    <g transform={`translate(0, ${top - 24})`}>
      <defs>
        <linearGradient id={`${uid}-cloud`} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor={stops[0]} />
          <stop offset="65%" stopColor={stops[1]} />
          <stop offset="100%" stopColor={stops[2]} />
        </linearGradient>
      </defs>
      <path
        d="M19 44h27a10.5 10.5 0 0 0 1.4-20.9A14.5 14.5 0 0 0 19.8 19a11.5 11.5 0 0 0-.8 25Z"
        fill={`url(#${uid}-cloud)`}
        stroke="#94A3B8"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </g>
  );
}

export function WeatherIcon({
  icon,
  code,
  label,
  isNight = false,
  className = "w-6 h-6",
}: WeatherIconProps) {
  const rawId = useId();
  const uid = rawId.replace(/:/g, "");
  const key = resolveIconKey(icon, code);

  const accessibilityProps = label
    ? { role: "img" as const, "aria-label": label }
    : { "aria-hidden": true as const };

  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      {...accessibilityProps}
    >
      {key === "clear" && (isNight ? <MoonSvg uid={uid} /> : <SunSvg uid={uid} />)}

      {key === "partly" && (
        <>
          <g transform="translate(8, -4) scale(0.76)">
            {isNight ? <MoonSvg uid={`${uid}-n`} /> : <SunSvg uid={`${uid}-s`} />}
          </g>
          <CloudBase uid={uid} top={28} tint="default" />
        </>
      )}

      {key === "cloud" && <CloudBase uid={uid} top={26} tint="default" />}

      {key === "fog" && (
        <>
          <CloudBase uid={uid} top={20} tint="default" />
          <g stroke="#64748B" strokeWidth="3.2" strokeLinecap="round">
            <line x1="14" y1="47" x2="50" y2="47" />
            <line x1="18" y1="54" x2="46" y2="54" />
          </g>
        </>
      )}

      {key === "drizzle" && (
        <>
          <CloudBase uid={uid} top={21} tint="rain" />
          <g fill="#0284C7">
            <circle cx="23" cy="48" r="2.4" />
            <circle cx="32" cy="53" r="2.4" />
            <circle cx="41" cy="48" r="2.4" />
          </g>
        </>
      )}

      {key === "rain" && (
        <>
          <CloudBase uid={uid} top={20} tint="rain" />
          <g stroke="#0284C7" strokeWidth="3.2" strokeLinecap="round">
            <line x1="22" y1="45" x2="18" y2="56" />
            <line x1="32" y1="45" x2="28" y2="56" />
            <line x1="42" y1="45" x2="38" y2="56" />
          </g>
        </>
      )}

      {key === "snow" && (
        <>
          <CloudBase uid={uid} top={20} tint="default" />
          <g fill="#38BDF8" stroke="#0284C7" strokeWidth="1">
            <circle cx="22" cy="50" r="3" />
            <circle cx="32" cy="55" r="3" />
            <circle cx="42" cy="50" r="3" />
          </g>
        </>
      )}

      {key === "thunder" && (
        <>
          <CloudBase uid={uid} top={19} tint="storm" />
          <polygon
            points="33,38 24,52 32,52 29,61 42,46 34,46"
            fill="#F59E0B"
            stroke="#D97706"
            strokeWidth="1"
            strokeLinejoin="round"
          />
        </>
      )}
    </svg>
  );
}

export default WeatherIcon;
