"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  Calendar,
  CalendarDays,
  Cloud,
  CloudFog,
  CloudLightning,
  CloudMoon,
  CloudRain,
  CloudSnow,
  CloudSun,
  Compass,
  MapPin,
  Moon,
  Sparkles,
  Sun,
  Sunrise,
  Sunset,
} from "lucide-react";
import { BRIQUES, type BriqueItem } from "@/data/briques";
import { useLocalisation } from "@/lib/useLocalisation";
import {
  fetchEphemerideDuJour,
  getTodayDateLabel,
  type EphemerideData,
} from "@/lib/ephemeride";
import { LocationOnboardingTip } from "@/components/LocationOnboardingTip";

const UNIVERS_STYLES: Record<
  BriqueItem["accentColor"],
  {
    card: string;
    iconBox: string;
    badge: string;
    subtext: string;
  }
> = {
  sea: {
    card: "bg-gradient-to-br from-amber via-[#F97316] to-[#EA580C] text-white shadow-[0_10px_24px_-6px_rgba(234,88,12,0.45)]",
    iconBox: "bg-white/20 backdrop-blur-sm text-white border-white/25",
    badge: "bg-white/20 text-white",
    subtext: "text-white/90",
  },
  lagoon: {
    card: "bg-gradient-to-br from-[#0EA5E9] via-meteo to-[#0369A1] text-white shadow-[0_10px_24px_-6px_rgba(2,132,199,0.45)]",
    iconBox: "bg-white/20 backdrop-blur-sm text-white border-white/25",
    badge: "bg-white/20 text-white",
    subtext: "text-white/90",
  },
  marsh: {
    card: "bg-gradient-to-br from-[#10B981] via-territoire to-[#047857] text-white shadow-[0_10px_24px_-6px_rgba(5,150,105,0.45)]",
    iconBox: "bg-white/20 backdrop-blur-sm text-white border-white/25",
    badge: "bg-white/20 text-white",
    subtext: "text-white/90",
  },
  amber: {
    card: "bg-gradient-to-br from-[#8B5CF6] via-balades to-[#6D28D9] text-white shadow-[0_10px_24px_-6px_rgba(124,58,237,0.45)]",
    iconBox: "bg-white/20 backdrop-blur-sm text-white border-white/25",
    badge: "bg-white/20 text-white",
    subtext: "text-white/90",
  },
};

const focusClass =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

function WeatherIcon({
  code,
  isDay,
  className,
}: {
  code?: number;
  isDay: boolean;
  className?: string;
}) {
  if (typeof code === "number") {
    if (code === 0) {
      return isDay ? (
        <Sun className={className} aria-hidden />
      ) : (
        <Moon className={className} aria-hidden />
      );
    }
    if ([1, 2].includes(code)) {
      return isDay ? (
        <CloudSun className={className} aria-hidden />
      ) : (
        <CloudMoon className={className} aria-hidden />
      );
    }
    if (code === 3) return <Cloud className={className} aria-hidden />;
    if ([45, 48].includes(code))
      return <CloudFog className={className} aria-hidden />;
    if ([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82].includes(code))
      return <CloudRain className={className} aria-hidden />;
    if ([71, 73, 75, 77, 85, 86].includes(code))
      return <CloudSnow className={className} aria-hidden />;
    if ([95, 96, 99].includes(code))
      return <CloudLightning className={className} aria-hidden />;
  }

  return isDay ? (
    <CloudSun className={className} aria-hidden />
  ) : (
    <CloudMoon className={className} aria-hidden />
  );
}

function BriqueIcon({
  name,
  weatherCode,
  isDay,
  className,
}: {
  name: BriqueItem["iconName"];
  weatherCode?: number;
  isDay: boolean;
  className?: string;
}) {
  switch (name) {
    case "calendar":
      return <Calendar className={className} aria-hidden />;
    case "cloud":
      return (
        <WeatherIcon
          code={weatherCode}
          isDay={isDay}
          className={className}
        />
      );
    case "map":
      return <MapPin className={className} aria-hidden />;
    case "compass":
      return <Compass className={className} aria-hidden />;
  }
}

function getWeatherLabel(code?: number): string {
  if (typeof code !== "number") return "";
  if (code === 0) return "Ciel dégagé";
  if ([1, 2].includes(code)) return "Éclaircies";
  if (code === 3) return "Couvert";
  if ([45, 48].includes(code)) return "Brouillard";
  if ([51, 53, 55, 56, 57].includes(code)) return "Bruine";
  if ([61, 63, 65, 66, 67, 80, 81, 82].includes(code)) return "Pluie";
  if ([71, 73, 75, 77, 85, 86].includes(code)) return "Neige";
  if ([95, 96, 99].includes(code)) return "Orage";
  return "";
}

export default function PortailHomePage() {
  const { localisation, attacheTerritoriale } = useLocalisation();
  const [liveWeather, setLiveWeather] = useState<{
    temp: number;
    label: string;
    code?: number;
    isDay: boolean;
  } | null>(null);
  const [ephemeride, setEphemeride] = useState<EphemerideData>(() => ({
    dateLabel: getTodayDateLabel(),
    fete: null,
    sunrise: null,
    sunset: null,
  }));

  useEffect(() => {
    let active = true;
    void fetchEphemerideDuJour(new Date(), {
      lat: localisation?.lat,
      lon: localisation?.lon,
    }).then((data) => {
      if (active) setEphemeride(data);
    });
    return () => {
      active = false;
    };
  }, [localisation?.lat, localisation?.lon]);

  useEffect(() => {
    if (
      typeof localisation?.lat !== "number" ||
      typeof localisation?.lon !== "number" ||
      !Number.isFinite(localisation.lat) ||
      !Number.isFinite(localisation.lon)
    ) {
      setLiveWeather(null);
      return;
    }

    let active = true;
    const lat = localisation.lat;
    const lon = localisation.lon;

    async function fetchMiniWeather() {
      try {
        const res = await fetch(
          `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(
            lat
          )}&longitude=${encodeURIComponent(
            lon
          )}&current=temperature_2m,weather_code,is_day&timezone=Europe%2FParis`
        );
        if (!res.ok) return;
        const json = await res.json();
        if (!active || !json?.current) return;

        const temp = Math.round(json.current.temperature_2m);
        const code =
          typeof json.current.weather_code === "number"
            ? json.current.weather_code
            : undefined;
        const isDay = json.current.is_day === 1;
        const label = getWeatherLabel(code);
        if (Number.isFinite(temp)) {
          setLiveWeather({ temp, label, code, isDay });
        }
      } catch {
        // Ignorer en cas d'erreur réseau
      }
    }

    void fetchMiniWeather();
    return () => {
      active = false;
    };
  }, [localisation?.lat, localisation?.lon]);

  const briqueHrefs = new Set(
    BRIQUES.map((b) => b.href.replace(/\/+$/, "").toLowerCase())
  );

  const quickTiles = BRIQUES.flatMap((brique) =>
    brique.status === "active" && brique.tiles
      ? brique.tiles.filter((tile) => {
          const h = tile.href.replace(/\/+$/, "").trim().toLowerCase();
          return !briqueHrefs.has(h);
        })
      : []
  );

  const fallbackIsDay = (() => {
    const h = new Date().getHours();
    return h >= 7 && h < 20;
  })();

  const isDay = liveWeather ? liveWeather.isDay : fallbackIsDay;

  return (
    <div className="bg-sable text-ink">
      <div className="max-w-7xl lg:max-w-[1440px] mx-auto px-4 lg:px-8 pt-4 pb-6 lg:py-8 space-y-4 lg:space-y-6">
        {/* Carte de bienvenue dynamique avec météo & éphéméride en un coup d'œil */}
        <section className="rounded-card bg-surface px-4 py-4 sm:px-6 sm:py-5 shadow-card flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="font-display text-xl sm:text-2xl lg:text-3xl font-extrabold tracking-tight text-ink leading-tight">
              {localisation.commune}
            </h1>
            <p className="mt-1 flex items-center gap-1.5 text-small text-ink-soft">
              <MapPin className="w-4 h-4 text-primary shrink-0" aria-hidden />
              <span className="truncate">
                {attacheTerritoriale || "Hauts-de-France"}
              </span>
            </p>
          </div>

          <div className="flex flex-wrap items-stretch gap-2.5 w-full sm:w-auto">
            {liveWeather && (
              <Link
                href="/meteo/"
                className={`inline-flex items-center gap-2.5 rounded-2xl bg-meteo-tint px-3.5 py-2 text-meteo hover:brightness-95 transition shrink-0 ${focusClass}`}
              >
                <WeatherIcon
                  code={liveWeather.code}
                  isDay={isDay}
                  className="w-6 h-6 shrink-0"
                />
                <div className="leading-tight">
                  <span className="block font-display text-base font-extrabold tabular-nums">
                    {liveWeather.temp}°C
                  </span>
                  {liveWeather.label && (
                    <span className="block text-[11px] font-semibold">
                      {liveWeather.label}
                    </span>
                  )}
                </div>
              </Link>
            )}

            <div className="inline-flex min-w-0 flex-1 sm:flex-initial items-center gap-2.5 rounded-2xl bg-sable px-3.5 py-2 text-ink">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-tint text-amber-ink">
                <CalendarDays className="h-4 w-4" aria-hidden />
              </span>
              <div className="min-w-0 leading-tight">
                <span className="block truncate font-display text-xs font-extrabold text-ink">
                  {ephemeride.dateLabel}
                </span>
                {ephemeride.fete && (
                  <span className="block truncate text-[11px] font-semibold text-ink-soft">
                    {ephemeride.fete}
                  </span>
                )}
                {(ephemeride.sunrise || ephemeride.sunset) && (
                  <div className="flex items-center gap-3 mt-1 text-[11px] font-display font-bold text-ink-soft tabular-nums">
                    {ephemeride.sunrise && (
                      <span
                        className="inline-flex items-center gap-1"
                        aria-label={`Lever du soleil à ${ephemeride.sunrise}`}
                      >
                        <Sunrise
                          className="w-3.5 h-3.5 text-amber-500 shrink-0"
                          aria-hidden
                        />
                        <span>{ephemeride.sunrise}</span>
                      </span>
                    )}
                    {ephemeride.sunset && (
                      <span
                        className="inline-flex items-center gap-1"
                        aria-label={`Coucher du soleil à ${ephemeride.sunset}`}
                      >
                        <Sunset
                          className="w-3.5 h-3.5 text-orange-500 shrink-0"
                          aria-hidden
                        />
                        <span>{ephemeride.sunset}</span>
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Grille Bento des 4 briques (toute la carte est cliquable) */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4 lg:gap-6">
          {BRIQUES.map((brique) => {
            const style = UNIVERS_STYLES[brique.accentColor];
            const isActive = brique.status === "active";

            const cardContent = (
              <>
                <div className="flex items-start justify-between gap-2">
                  <div
                    className={`w-11 h-11 lg:w-12 lg:h-12 rounded-2xl border flex items-center justify-center shrink-0 ${style.iconBox}`}
                  >
                    <BriqueIcon
                      name={brique.iconName}
                      weatherCode={liveWeather?.code}
                      isDay={isDay}
                      className="w-5 h-5 lg:w-6 lg:h-6"
                    />
                  </div>

                  {isActive ? (
                    <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-white/15 text-white transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5">
                      <ArrowUpRight className="w-4 h-4" aria-hidden />
                    </span>
                  ) : (
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-display font-bold uppercase ${style.badge}`}
                    >
                      Bientôt
                    </span>
                  )}
                </div>

                <div className="mt-5 lg:mt-7">
                  <h2 className="font-display text-[16px] sm:text-[18px] lg:text-[20px] leading-tight font-extrabold tracking-tight text-white">
                    {brique.title}
                  </h2>
                  {brique.accentColor === "lagoon" && liveWeather ? (
                    <p
                      className={`mt-1 text-xs sm:text-small font-semibold tabular-nums ${style.subtext}`}
                    >
                      {liveWeather.temp}°C
                      {liveWeather.label ? ` • ${liveWeather.label}` : ""}
                    </p>
                  ) : (
                    <p
                      className={`mt-1 text-xs sm:text-small font-medium line-clamp-1 ${style.subtext}`}
                    >
                      Découvrir →
                    </p>
                  )}
                </div>
              </>
            );

            if (isActive) {
              return (
                <Link
                  key={brique.id}
                  href={brique.href}
                  className={`group rounded-card p-4 sm:p-5 lg:p-6 flex flex-col justify-between min-h-[148px] sm:min-h-[164px] transition-all duration-200 hover:-translate-y-1 active:scale-[0.98] ${style.card} ${focusClass}`}
                >
                  {cardContent}
                </Link>
              );
            }

            return (
              <div
                key={brique.id}
                className={`rounded-card p-4 sm:p-5 lg:p-6 flex flex-col justify-between min-h-[148px] sm:min-h-[164px] opacity-70 ${style.card}`}
              >
                {cardContent}
              </div>
            );
          })}
        </div>

        {/* Accès rapides en pills lumineuses */}
        <section className="rounded-card bg-surface p-4 sm:p-5 shadow-card">
          <p className="text-[11px] lg:text-xs font-display font-extrabold uppercase tracking-wider text-ink-soft mb-3">
            Accès rapides
          </p>
          <div className="flex flex-wrap gap-2 lg:gap-2.5">
            {quickTiles.map((tile, idx) => (
              <Link
                key={`${tile.href}-${idx}`}
                href={tile.href}
                className={`min-h-9 lg:min-h-10 inline-flex items-center gap-1.5 px-3.5 lg:px-4 py-1.5 rounded-full bg-sable text-xs lg:text-sm font-display font-bold text-ink hover:bg-primary-tint hover:text-primary transition ${focusClass}`}
              >
                <span>{tile.label}</span>
                <ArrowUpRight
                  className="w-3.5 h-3.5 shrink-0 text-primary"
                  aria-hidden
                />
              </Link>
            ))}

            <Link
              href="/balades/?generer-idee=1"
              className={`min-h-9 lg:min-h-10 inline-flex items-center gap-1.5 px-3.5 lg:px-4 py-1.5 rounded-full bg-balades-tint text-xs lg:text-sm font-display font-bold text-balades hover:brightness-95 transition ${focusClass}`}
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden />
              <span>Générer une idée de balade</span>
            </Link>
          </div>
        </section>
      </div>

      <LocationOnboardingTip targetId="header-location-btn" />
    </div>
  );
}
