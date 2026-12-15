"use client";

import {
  Cloud,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Moon,
  Sun,
} from "lucide-react";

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

export function WeatherIcon({
  icon,
  code,
  label,
  isNight = false,
  className = "w-6 h-6",
}: WeatherIconProps) {
  const key = resolveIconKey(icon, code);

  if (key === "clear") {
    return isNight ? (
      <Moon className={`${className} text-amber-tint`} aria-label={label} aria-hidden={!label} />
    ) : (
      <Sun className={`${className} text-amber`} aria-label={label} aria-hidden={!label} />
    );
  }

  if (key === "partly") {
    return isNight ? (
      <Moon className={`${className} text-amber-tint`} aria-label={label} aria-hidden={!label} />
    ) : (
      <CloudSun className={`${className} text-amber`} aria-label={label} aria-hidden={!label} />
    );
  }

  if (key === "fog") {
    return <CloudFog className={`${className} text-ink-soft`} aria-label={label} aria-hidden={!label} />;
  }

  if (key === "drizzle" || key === "rain") {
    return <CloudRain className={`${className} text-meteo`} aria-label={label} aria-hidden={!label} />;
  }

  if (key === "snow") {
    return <CloudSnow className={`${className} text-meteo`} aria-label={label} aria-hidden={!label} />;
  }

  if (key === "thunder") {
    return <CloudLightning className={`${className} text-amber`} aria-label={label} aria-hidden={!label} />;
  }

  return <Cloud className={`${className} text-ink-soft`} aria-label={label} aria-hidden={!label} />;
}

export default WeatherIcon;
