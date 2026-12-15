"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Calendar,
  ChevronDown,
  ChevronUp,
  Clock,
  CloudRain,
  ExternalLink,
  MapPin,
  Sun,
  Tag,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useLocalisation } from "@/lib/useLocalisation";
import {
  type CityForecast,
  type SettingType,
  type WeatherCity,
  classifyEventSetting,
  describeWmoCode,
  fetchCitiesForecast,
  fetchDynamicWeatherCities,
} from "@/lib/weather";
import { classifySector, fetchDynamicCommuneSectorMap } from "@/lib/sectors";

interface WeatherEvent {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  start_date: string;
  end_date: string | null;
  start_time: string | null;
  end_time: string | null;
  commune_name: string;
  venue_name: string | null;
  is_free: boolean;
  price_info: string | null;
  image_url: string | null;
  official_url: string | null;
  source_url: string | null;
  event_categories?: Array<{
    categories:
      | {
          id: string | number;
          slug: string;
          name: string;
        }
      | Array<{
          id: string | number;
          slug: string;
          name: string;
        }>
      | null;
  }>;
}

type DayChoice = "today" | "tomorrow" | "weekend";
type ModeChoice = "auto" | "indoor" | "outdoor" | "all";

const LONG_EVENT_THRESHOLD_DAYS = 30;

function parseLocalDate(dateStr: string): Date {
  const clean = String(dateStr || "").slice(0, 10);
  const [y, m, d] = clean.split("-").map(Number);
  return new Date(y || 2026, (m || 1) - 1, d || 1);
}

function getEffectiveEndDate(
  ev: Pick<WeatherEvent, "start_date" | "end_date">
): string {
  return ev.end_date || ev.start_date;
}

function getDurationDays(startStr: string, endStr?: string | null): number {
  const start = parseLocalDate(startStr);
  const end = parseLocalDate(endStr || startStr);
  return Math.max(
    0,
    Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24))
  );
}

function formatEventDateDisplay(
  startStr: string,
  endStr?: string | null
): { label: string; isLongTerm: boolean } {
  const effectiveEnd = endStr || startStr;
  const start = parseLocalDate(startStr);
  const end = parseLocalDate(effectiveEnd);
  const diffDays = getDurationDays(startStr, effectiveEnd);

  const fmtFull = new Intl.DateTimeFormat("fr-FR", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

  const fmtWeekdayFull = new Intl.DateTimeFormat("fr-FR", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });

  const fmtDayMonth = new Intl.DateTimeFormat("fr-FR", {
    day: "numeric",
    month: "short",
  });

  if (diffDays === 0) {
    return {
      label: fmtWeekdayFull.format(start),
      isLongTerm: false,
    };
  }

  if (diffDays > LONG_EVENT_THRESHOLD_DAYS) {
    return {
      label: `Jusqu'au ${fmtFull.format(end)}`,
      isLongTerm: true,
    };
  }

  const sameMonthAndYear =
    start.getFullYear() === end.getFullYear() &&
    start.getMonth() === end.getMonth();

  if (sameMonthAndYear) {
    return {
      label: `Du ${start.getDate()} au ${fmtFull.format(end)}`,
      isLongTerm: false,
    };
  }

  const startPart =
    start.getFullYear() === end.getFullYear()
      ? fmtDayMonth.format(start)
      : fmtFull.format(start);

  return {
    label: `Du ${startPart} au ${fmtFull.format(end)}`,
    isLongTerm: false,
  };
}

function ExpandableDescription({
  text,
  threshold = 135,
}: {
  text: string;
  threshold?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const cleanText = text.trim();
  if (!cleanText) return null;

  const isLong = cleanText.length > threshold;

  return (
    <div>
      <p
        className={`text-small text-ink-soft leading-relaxed whitespace-pre-line ${
          expanded ? "" : "line-clamp-3 min-h-[60px]"
        }`}
      >
        {cleanText}
      </p>

      {isLong ? (
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="mt-1 min-h-11 inline-flex items-center gap-1 text-small font-display font-bold text-primary hover:underline cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          <span>{expanded ? "Réduire" : "Lire la suite"}</span>
          {expanded ? (
            <ChevronUp className="w-4 h-4" aria-hidden />
          ) : (
            <ChevronDown className="w-4 h-4" aria-hidden />
          )}
        </button>
      ) : (
        <div className="mt-1 min-h-11" aria-hidden />
      )}
    </div>
  );
}

function getLocalIsoDate(d = new Date()): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getTargetRange(choice: DayChoice): {
  start: string;
  end: string;
  label: string;
} {
  const now = new Date();
  if (choice === "today") {
    const iso = getLocalIsoDate(now);
    return { start: iso, end: iso, label: "Aujourd'hui" };
  }
  if (choice === "tomorrow") {
    const t = new Date(now);
    t.setDate(now.getDate() + 1);
    const iso = getLocalIsoDate(t);
    return { start: iso, end: iso, label: "Demain" };
  }
  const day = now.getDay();
  const diffToFri = day === 0 ? -2 : 5 - day;
  const fri = new Date(now);
  fri.setDate(now.getDate() + diffToFri);
  const sun = new Date(fri);
  sun.setDate(fri.getDate() + 2);
  return {
    start: getLocalIsoDate(fri),
    end: getLocalIsoDate(sun),
    label: "Ce week-end",
  };
}

function formatTimeRange(start: string | null, end: string | null): string | null {
  if (!start) return null;
  const s = start.slice(0, 5).replace(":", "h");
  if (!end) return `À partir de ${s}`;
  const e = end.slice(0, 5).replace(":", "h");
  return `${s} – ${e}`;
}

function getCategoryNames(
  eventCategories?: WeatherEvent["event_categories"]
): string[] {
  if (!Array.isArray(eventCategories)) return [];
  const names: string[] = [];
  for (const ec of eventCategories) {
    const c = ec?.categories;
    if (!c) continue;
    if (Array.isArray(c)) {
      for (const item of c) {
        if (item?.name) names.push(item.name);
      }
    } else if (c.name) {
      names.push(c.name);
    }
  }
  return names;
}

export default function PlanBMeteoPage() {
  const { localisation } = useLocalisation();

  const [cities, setCities] = useState<WeatherCity[]>([]);
  const [forecasts, setForecasts] = useState<CityForecast[]>([]);
  const [weatherLoading, setWeatherLoading] = useState(true);

  const [events, setEvents] = useState<WeatherEvent[]>([]);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [communeToSector, setCommuneToSector] = useState<Record<string, string>>(
    {}
  );

  const [selectedCityId, setSelectedCityId] = useState<string>("");
  const [dayChoice, setDayChoice] = useState<DayChoice>("weekend");
  const [modeChoice, setModeChoice] = useState<ModeChoice>("auto");

  const range = useMemo(() => getTargetRange(dayChoice), [dayChoice]);

  useEffect(() => {
    fetchDynamicCommuneSectorMap().then((res) =>
      setCommuneToSector(res.communeToSector)
    );
  }, []);

  useEffect(() => {
    let cancelled = false;
    setWeatherLoading(true);

    fetchDynamicWeatherCities({
      name: localisation?.commune,
      lat: localisation?.lat,
      lon: localisation?.lon,
    })
      .then(async (loadedCities) => {
        if (cancelled) return;
        setCities(loadedCities);

        if (loadedCities.length > 0) {
          const matchedLocal = localisation?.commune
            ? loadedCities.find(
                (c) =>
                  c.name.toLowerCase() === localisation.commune.toLowerCase()
              )
            : undefined;
          setSelectedCityId((prev) =>
            prev && loadedCities.some((c) => c.id === prev)
              ? prev
              : matchedLocal?.id ?? loadedCities[0].id
          );
          const fc = await fetchCitiesForecast(loadedCities);
          if (!cancelled) setForecasts(fc);
        }
      })
      .catch(() => {
        if (!cancelled) setForecasts([]);
      })
      .finally(() => {
        if (!cancelled) setWeatherLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [localisation?.commune, localisation?.lat, localisation?.lon]);

  useEffect(() => {
    async function loadEvents() {
      if (!supabase) {
        setEventsLoading(false);
        return;
      }

      setEventsLoading(true);
      const { data, error } = await supabase
        .from("events")
        .select(`
          id,
          slug,
          title,
          description,
          start_date,
          end_date,
          start_time,
          end_time,
          commune_name,
          venue_name,
          is_free,
          price_info,
          image_url,
          official_url,
          source_url,
          event_categories (
            categories ( id, slug, name )
          )
        `)
        .eq("status", "published")
        .lte("start_date", range.end)
        .or(
          `end_date.gte.${range.start},and(end_date.is.null,start_date.gte.${range.start})`
        )
        .order("start_date", { ascending: true });

      if (!error && data) {
        setEvents(data as unknown as WeatherEvent[]);
      }
      setEventsLoading(false);
    }

    loadEvents();
  }, [range.start, range.end]);

  const selectedCityObj = useMemo(() => {
    return (
      cities.find((c) => c.id === selectedCityId) ??
      cities[0] ?? {
        id: "local",
        name: localisation?.commune || "Votre commune",
        lat: localisation?.lat ?? 49.856,
        lon: localisation?.lon ?? 2.078,
        sectorId: "autres",
      }
    );
  }, [cities, selectedCityId, localisation]);

  const activeCityForecast = useMemo(() => {
    return (
      forecasts.find((f) => f.city.id === selectedCityObj.id) ??
      forecasts[0] ??
      null
    );
  }, [forecasts, selectedCityObj.id]);

  const targetDaily = useMemo(() => {
    if (!activeCityForecast) return null;
    const match = activeCityForecast.daily.find(
      (d) => d.date >= range.start && d.date <= range.end
    );
    return match ?? activeCityForecast.daily[0] ?? null;
  }, [activeCityForecast, range.start, range.end]);

  const weatherSummary = useMemo(() => {
    if (!targetDaily) {
      return {
        label: "Météo locale",
        emoji: "⛅",
        isWetOrCold: true,
        recommended: "indoor" as const,
      };
    }
    const info = describeWmoCode(targetDaily.weatherCode);
    const rainy = info.isWetOrCold || targetDaily.precipProbMax >= 50;
    return {
      ...info,
      isWetOrCold: rainy,
      recommended: rainy ? ("indoor" as const) : ("outdoor" as const),
    };
  }, [targetDaily]);

  const effectiveSetting: "indoor" | "outdoor" | "all" =
    modeChoice === "auto" ? weatherSummary.recommended : modeChoice;

  const filteredEvents = useMemo(() => {
    return events
      .map((ev) => {
        const categoryNames = getCategoryNames(ev.event_categories);
        const setting: SettingType = classifyEventSetting({
          title: ev.title,
          description: ev.description,
          venue_name: ev.venue_name,
          categoryNames,
        });
        const sectorId = classifySector(ev.commune_name, communeToSector);
        const effectiveEnd = getEffectiveEndDate(ev);
        const isLongTerm =
          getDurationDays(ev.start_date, effectiveEnd) >
          LONG_EVENT_THRESHOLD_DAYS;
        return {
          ...ev,
          categoryNames,
          setting,
          sectorId,
          effectiveEnd,
          isLongTerm,
        };
      })
      .filter((ev) => {
        if (effectiveSetting === "indoor" && ev.setting === "outdoor")
          return false;
        if (effectiveSetting === "outdoor" && ev.setting === "indoor")
          return false;
        return true;
      })
      .sort((a, b) => {
        const aLocal = a.sectorId === selectedCityObj.sectorId ? 0 : 1;
        const bLocal = b.sectorId === selectedCityObj.sectorId ? 0 : 1;
        if (aLocal !== bLocal) return aLocal - bLocal;
        if (a.isLongTerm !== b.isLongTerm) return a.isLongTerm ? 1 : -1;
        if (!a.isLongTerm && !b.isLongTerm) {
          return a.start_date.localeCompare(b.start_date);
        }
        return a.effectiveEnd.localeCompare(b.effectiveEnd);
      });
  }, [events, effectiveSetting, communeToSector, selectedCityObj.sectorId]);

  return (
    <div className="bg-sable">
      <section className="bg-gradient-to-br from-primary via-meteo to-territoire text-white border-b border-primary/30 shadow-sm">
        <div className="max-w-6xl mx-auto px-4 py-5 sm:py-7">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div>
              <h1 className="font-display text-h1 sm:text-4xl font-extrabold tracking-tight text-white leading-tight">
                Sortir au sec ou au grand air ?
              </h1>
              <p className="text-body text-white/90 mt-1.5">
                On adapte automatiquement les idées de sorties à la météo locale.
              </p>
            </div>

            <div className="flex items-center gap-1.5 bg-surface/95 border border-line p-1.5 rounded-control shadow-card self-start flex-wrap">
              {(
                [
                  { id: "today", label: "Aujourd'hui" },
                  { id: "tomorrow", label: "Demain" },
                  { id: "weekend", label: "Ce week-end" },
                ] as const
              ).map((item) => {
                const active = dayChoice === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setDayChoice(item.id)}
                    className={`min-h-11 px-4 py-2 rounded-control font-display text-small font-extrabold transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                      active
                        ? "bg-amber text-white shadow-card"
                        : "text-ink hover:bg-agenda-tint"
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
        <div className="h-1 w-full bg-gradient-to-r from-amber via-amber-tint to-meteo" />
      </section>

      <div className="max-w-6xl mx-auto px-4 pt-5 space-y-4">
        <nav
          aria-label="Navigation Agenda"
          className="flex flex-wrap items-center gap-2"
        >
          <Link
            href="/sortir/"
            className="min-h-10 px-3.5 py-2 rounded-full bg-surface border border-line text-ink hover:border-primary font-display text-small font-bold transition"
          >
            ← Tout l&apos;agenda
          </Link>
          <Link
            href="/sortir/autour-de-moi/"
            className="min-h-10 inline-flex items-center px-3.5 py-2 rounded-full bg-surface border border-line text-ink hover:border-primary font-display text-small font-bold transition"
          >
            Autour de moi ({localisation.commune})
          </Link>
          <Link
            href="/sortir/ce-week-end/"
            className="min-h-10 inline-flex items-center px-3.5 py-2 rounded-full bg-surface border border-line text-ink hover:border-amber font-display text-small font-bold transition"
          >
            Ce week-end
          </Link>
          <span className="min-h-10 inline-flex items-center px-3.5 py-2 rounded-full bg-meteo text-white font-display text-small font-bold shadow-card">
            Plan B météo
          </span>
          <Link
            href="/sortir/sortie-surprise/"
            className="min-h-10 inline-flex items-center px-3.5 py-2 rounded-full bg-surface border border-line text-ink hover:border-amber font-display text-small font-bold transition"
          >
            Sortie surprise
          </Link>
        </nav>

        <div className="bg-surface rounded-card border border-line p-4 sm:p-5 space-y-4 shadow-card">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <span className="text-small font-display font-extrabold uppercase tracking-wide text-ink-soft">
              1. Choisissez votre commune repère
            </span>
            {targetDaily && (
              <span className="text-small font-display font-bold text-primary">
                {selectedCityObj.name} ({range.label}) : {weatherSummary.emoji}{" "}
                {weatherSummary.label} • {targetDaily.tempMin}° /{" "}
                {targetDaily.tempMax}°C • Pluie {targetDaily.precipProbMax}%
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2">
            {cities.map((city) => {
              const cityFc = forecasts.find((f) => f.city.id === city.id);
              const dayFc =
                cityFc?.daily.find(
                  (d) => d.date >= range.start && d.date <= range.end
                ) ?? cityFc?.daily[0];
              const wInfo = dayFc ? describeWmoCode(dayFc.weatherCode) : null;
              const isSelected = city.id === selectedCityObj.id;

              return (
                <button
                  key={city.id}
                  type="button"
                  onClick={() => setSelectedCityId(city.id)}
                  aria-pressed={isSelected}
                  className={`min-h-[56px] p-3 rounded-control border text-left transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                    isSelected
                      ? "bg-primary text-white border-primary shadow-card"
                      : "bg-sable text-ink border-line hover:bg-meteo-tint"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-small font-display font-extrabold truncate">
                      {city.name}
                    </span>
                    <span className="text-base shrink-0" aria-hidden>
                      {weatherLoading ? "…" : wInfo?.emoji ?? "⛅"}
                    </span>
                  </div>
                  <div
                    className={`mt-1 text-small font-medium ${
                      isSelected ? "text-white/90" : "text-ink-soft"
                    }`}
                  >
                    {dayFc
                      ? `${dayFc.tempMin}° / ${dayFc.tempMax}°C`
                      : "Prévisions"}
                  </div>
                </button>
              );
            })}
          </div>

          <div className="pt-3 border-t border-line flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="w-10 h-10 rounded-control bg-meteo-tint text-meteo flex items-center justify-center shrink-0">
                {weatherSummary.recommended === "indoor" ? (
                  <CloudRain className="w-5 h-5" aria-hidden />
                ) : (
                  <Sun className="w-5 h-5 text-amber" aria-hidden />
                )}
              </span>
              <div>
                <p className="font-display text-small sm:text-body font-extrabold text-ink">
                  {weatherSummary.recommended === "indoor"
                    ? `Conseil météo à ${selectedCityObj.name} : privilégiez les sorties à l'abri`
                    : `Conseil météo à ${selectedCityObj.name} : temps favorable au plein air`}
                </p>
                <p className="text-small text-ink-soft">
                  Les sorties du secteur de {selectedCityObj.name} remontent en tête de liste.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {(
                [
                  { id: "auto", label: "Recommandé" },
                  { id: "indoor", label: "🏛️ Au sec" },
                  { id: "outdoor", label: "🌿 Plein air" },
                  { id: "all", label: "Tout voir" },
                ] as const
              ).map((tab) => {
                const active = modeChoice === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setModeChoice(tab.id)}
                    className={`min-h-11 px-4 py-2 rounded-full font-display text-small font-bold transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                      active
                        ? "bg-amber text-white shadow-card"
                        : "bg-primary-tint text-primary hover:bg-primary/15"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      <div className="max-w-6xl mx-auto px-4 py-6 space-y-5">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-h2 font-extrabold text-primary">
            {filteredEvents.length}{" "}
            {filteredEvents.length > 1 ? "idées adaptées" : "idée adaptée"} •{" "}
            {effectiveSetting === "indoor"
              ? "À l'abri / En intérieur"
              : effectiveSetting === "outdoor"
              ? "Au grand air"
              : "Toutes configurations"}
          </h2>
        </div>

        {eventsLoading ? (
          <div className="bg-surface rounded-card border border-line p-12 text-center text-body text-ink-soft shadow-card">
            Sélection des sorties selon la météo...
          </div>
        ) : filteredEvents.length === 0 ? (
          <div className="bg-surface rounded-card border border-line p-10 text-center space-y-3 shadow-card">
            <p className="font-display text-body font-bold text-ink">
              Aucune sortie classée dans ce mode sur ce créneau.
            </p>
            <button
              type="button"
              onClick={() => setModeChoice("all")}
              className="min-h-11 px-5 py-2.5 rounded-control bg-primary text-white font-display text-small font-bold hover:brightness-110 transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              Afficher toutes les sorties du créneau
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {filteredEvents.map((ev) => {
              const dateDisplay = formatEventDateDisplay(
                ev.start_date,
                ev.end_date
              );
              const timeStr = formatTimeRange(ev.start_time, ev.end_time);
              const infoUrl = ev.official_url || ev.source_url;
              const settingBadge =
                ev.setting === "indoor"
                  ? "🏛️ À l'abri"
                  : ev.setting === "outdoor"
                  ? "🌿 Plein air"
                  : "⛅ Mixte";

              return (
                <article
                  key={ev.id}
                  className="h-full bg-surface rounded-card border border-line overflow-hidden flex flex-col shadow-card transition"
                >
                  <div className="relative aspect-video bg-meteo-tint overflow-hidden shrink-0">
                    {ev.image_url ? (
                      <img
                        src={ev.image_url}
                        alt={ev.title}
                        className="w-full h-full object-cover"
                        loading="lazy"
                      />
                    ) : (
                      <div className="w-full h-full flex flex-col items-center justify-center p-4 text-center">
                        <CloudRain
                          className="w-8 h-8 text-meteo opacity-75"
                          aria-hidden
                        />
                        <span className="text-small text-primary font-display font-bold mt-1.5">
                          {ev.commune_name}
                        </span>
                      </div>
                    )}

                    <span className="absolute top-3 left-3 px-3 py-1 rounded-[14px] bg-primary text-white font-display text-small font-bold shadow-card">
                      {settingBadge}
                    </span>
                    {ev.is_free && (
                      <span className="absolute top-3 right-3 px-3 py-1 rounded-[14px] bg-territoire text-white font-display text-small font-bold shadow-card">
                        Gratuit
                      </span>
                    )}
                  </div>

                  <div className="p-4 flex-1 flex flex-col gap-2.5">
                    <div className="flex items-center justify-between gap-2 min-h-[24px]">
                      <div className="flex items-start gap-1.5 text-small font-display font-bold text-primary min-w-0">
                        <MapPin
                          className="w-4 h-4 shrink-0 mt-0.5"
                          aria-hidden
                        />
                        <span className="truncate">
                          {ev.commune_name}
                          {ev.venue_name ? ` — ${ev.venue_name}` : ""}
                        </span>
                      </div>
                      {dateDisplay.isLongTerm && (
                        <span className="text-[11px] font-display font-bold bg-amber-tint text-amber-ink px-2.5 py-0.5 rounded-full shrink-0">
                          Longue durée
                        </span>
                      )}
                    </div>

                    <h3 className="font-display font-extrabold text-card text-ink line-clamp-2 min-h-[44px]">
                      {ev.title}
                    </h3>

                    <div className="flex items-center gap-3 text-small text-ink-soft flex-wrap min-h-[20px]">
                      <span className="inline-flex items-center gap-1 font-medium text-ink">
                        <Calendar
                          className="w-4 h-4 text-primary shrink-0"
                          aria-hidden
                        />
                        <span>{dateDisplay.label}</span>
                      </span>
                      {timeStr && (
                        <span className="inline-flex items-center gap-1">
                          <Clock
                            className="w-4 h-4 text-ink-soft shrink-0"
                            aria-hidden
                          />
                          {timeStr}
                        </span>
                      )}
                    </div>

                    {ev.description ? (
                      <ExpandableDescription text={ev.description} />
                    ) : (
                      <div className="min-h-[108px]" aria-hidden />
                    )}

                    <div className="mt-auto pt-2 space-y-3">
                      <div className="flex flex-wrap gap-1.5 min-h-[28px] items-center">
                        {ev.categoryNames.map((catName) => (
                          <span
                            key={catName}
                            className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-sable border border-line text-small font-medium text-ink-soft"
                          >
                            <Tag
                              className="w-3 h-3 text-primary"
                              aria-hidden
                            />
                            {catName}
                          </span>
                        ))}
                      </div>

                      <div className="pt-3 border-t border-line flex items-center justify-between gap-2">
                        <span className="text-small text-ink-soft line-clamp-1">
                          {ev.is_free
                            ? "Entrée libre"
                            : ev.price_info || "Voir infos"}
                        </span>

                        {infoUrl && (
                          <a
                            href={infoUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="min-h-11 px-3 inline-flex items-center gap-1 rounded-control bg-primary-tint text-primary font-display text-small font-bold hover:bg-primary/15 transition shrink-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                          >
                            Plus d&apos;infos{" "}
                            <ExternalLink className="w-3.5 h-3.5" aria-hidden />
                          </a>
                        )}
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
