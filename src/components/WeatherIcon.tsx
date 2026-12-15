"use client";

import {
  Sun,
  CloudSun,
  Cloud,
  CloudFog,
  CloudRain,
  CloudSnow,
  CloudLightning,
} from "lucide-react";

interface WeatherIconProps {
  code: number;
  className?: string;
}

export default function WeatherIcon({
  code,
  className = "w-6 h-6 text-primary",
}: WeatherIconProps) {
  if (code === 0) {
    return <Sun className={className} aria-hidden />;
  }
  if (code === 1 || code === 2) {
    return <CloudSun className={className} aria-hidden />;
  }
  if (code === 45 || code === 48) {
    return <CloudFog className={className} aria-hidden />;
  }
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) {
    return <CloudRain className={className} aria-hidden />;
  }
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) {
    return <CloudSnow className={className} aria-hidden />;
  }
  if (code >= 95) {
    return <CloudLightning className={className} aria-hidden />;
  }
  return <Cloud className={className} aria-hidden />;
}
