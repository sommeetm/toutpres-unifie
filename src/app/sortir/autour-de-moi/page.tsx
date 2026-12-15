"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Bookmark,
  BookmarkCheck,
  Calendar,
  CalendarPlus,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  LocateFixed,
  Navigation,
  Share2,
  Tag,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useLocalisation } from "@/lib/useLocalisation";
import {
  type GeoPoint,
  downloadEventsIcs,
  estimateDriveMinutes,
  haversineKm,
  reverseGeocodeFrance,
} from "@/lib/geo";

interface RadarEvent {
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
  latitude: number | null;
  longitude: number | null;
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

interface CommuneRow {
  name: string;
  latitude: number | null;
  longitude: number | null;
}

type TimeWindow = "today" | "weekend" | "7days" | "30days";
type SortMode = "distance" | "date";

const STORAGE_ORIGIN_KEY = "toutpres_radar_origin_v1";
const STORAGE_BOOKMARKS_KEY = "toutpres_carnet_ids_v1";

const MIN_RADIUS_KM = 5;
const MAX_RADIUS_KM = 50;
const STEP_RADIUS_KM = 5;
const QUICK_RADII = [5, 10, 20, 30];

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

function addDaysIso(base: Date, days: number): string {
  const copy = new Date(base);
  copy.setDate(copy.getDate() + days);
  return getLocalIsoDate(copy);
}

function getWindowBounds(windowType: TimeWindow): { start: string; end: string } {
  const now = new Date();
  const today = getLocalIsoDate(now);

  if (windowType === "today") {
    return { start: today, end: today };
  }
  if (windowType === "weekend") {
    const day = now.getDay();
    const diffToFri = day === 0 ? -2 : 5 - day;
    const fri = new Date(now);
    fri.setDate(now.getDate() + diffToFri);
    const sun = new Date(fri);
    sun.setDate(fri.getDate() + 2);
    return { start: getLocalIsoDate(fri), end: getLocalIsoDate(sun) };
  }
  if (windowType === "7days") {
    return { start: today, end: addDaysIso(now, 7) };
  }
  return { start: today, end: addDaysIso(now, 30) };
}

function formatDateShort(startIso: string, endIso: string | null): string {
  const fmt = (iso: string) => {
    const [y, m, d] = iso.split("-").map(Number);
    return new Date(y, (m || 1) - 1, d || 1).toLocaleDateString("fr-FR", {
      weekday: "short",
      day: "numeric",
      month: "short",
    });
  };
  if (endIso && endIso !== startIso) {
    return `Du ${fmt(startIso)} au ${fmt(endIso)}`;
  }
  return fmt(startIso);
}

function formatTimeRange(start: string | null, end: string | null): string | null {
  if (!start) return null;
  const s = start.slice(0, 5).replace(":", "h");
  if (!end) return `À partir de ${s}`;
  const e = end.slice(0, 5).replace(":", "h");
  return `${s} – ${e}`;
}

function getCategoryNames(
  eventCategories?: RadarEvent["event_categories"]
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

export default function SortirAutourDeMoiPage() {
  const { localisation } = useLocalisation();

  const [events, setEvents] = useState<RadarEvent[]>([]);
  const [dbCommunes, setDbCommunes] = useState<CommuneRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [initializedFromPortal, setInitializedFromPortal] = useState(false);

  const [origin, setOrigin] = useState<GeoPoint>({
    name: "Hangest-en-Santerre",
    lat: 49.856,
    lng: 2.078,
  });
  const [communeQuery, setCommuneQuery] = useState("Hangest-en-Santerre");
  const [radiusKm, setRadiusKm] = useState<number>(20);
  const [timeWindow, setTimeWindow] = useState<TimeWindow>("weekend");
  const [sortMode, setSortMode] = useState<SortMode>("distance");
  const [onlyFree, setOnlyFree] = useState(false);

  const [geoLoading, setGeoLoading] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);

  const [savedIds, setSavedIds] = useState<string[]>([]);
  const [onlySaved, setOnlySaved] = useState(false);
  const [copiedCarnet, setCopiedCarnet] = useState(false);

  useEffect(() => {
    try {
      const rawOrigin = localStorage.getItem(STORAGE_ORIGIN_KEY);
      if (rawOrigin) {
        const parsed = JSON.parse(rawOrigin) as GeoPoint;
        if (
          parsed?.name &&
          Number.isFinite(parsed.lat) &&
          Number.isFinite(parsed.lng)
        ) {
          setOrigin(parsed);
          setCommuneQuery(parsed.name);
          setInitializedFromPortal(true);
        }
      }
      const rawBookmarks = localStorage.getItem(STORAGE_BOOKMARKS_KEY);
      if (rawBookmarks) {
        const ids = JSON.parse(rawBookmarks);
        if (Array.isArray(ids)) setSavedIds(ids);
      }
    } catch {
      // Ignorer erreurs de stockage privé
    }
  }, []);

  useEffect(() => {
    if (
      !initializedFromPortal &&
      localisation?.commune &&
      Number.isFinite(localisation.lat) &&
      Number.isFinite(localisation.lon)
    ) {
      setOrigin({
        name: localisation.commune,
        lat: localisation.lat,
        lng: localisation.lon,
      });
      setCommuneQuery(localisation.commune);
      setInitializedFromPortal(true);
    }
  }, [initializedFromPortal, localisation]);

  useEffect(() => {
    async function fetchData() {
      if (!supabase) {
        setLoading(false);
        return;
      }

      setLoading(true);
      const today = getLocalIsoDate();
      const maxDate = addDaysIso(new Date(), 45);

      const [evRes, comRes] = await Promise.all([
        supabase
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
            latitude,
            longitude,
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
          .lte("start_date", maxDate)
          .or(`end_date.gte.${today},and(end_date.is.null,start_date.gte.${today})`)
          .order("start_date", { ascending: true }),
        supabase
          .from("communes")
          .select("name, latitude, longitude")
          .not("latitude", "is", null)
          .not("longitude", "is", null)
          .limit(500),
      ]);

      if (!evRes.error && evRes.data) {
        setEvents(evRes.data as unknown as RadarEvent[]);
      }
      if (!comRes.error && comRes.data) {
        setDbCommunes(comRes.data as CommuneRow[]);
      }
      setLoading(false);
    }

    fetchData();
  }, []);

  const allCommunes = useMemo<GeoPoint[]>(() => {
    const map = new Map<string, GeoPoint>();

    for (const c of dbCommunes) {
      if (
        c?.name &&
        typeof c.latitude === "number" &&
        typeof c.longitude === "number"
      ) {
        const clean = c.name.trim();
        const key = clean.toLowerCase();
        if (!map.has(key)) {
          map.set(key, { name: clean, lat: c.latitude, lng: c.longitude });
        }
      }
    }

    for (const ev of events) {
      if (
        ev.commune_name &&
        typeof ev.latitude === "number" &&
        typeof ev.longitude === "number"
      ) {
        const clean = ev.commune_name.trim();
        const key = clean.toLowerCase();
        if (!map.has(key)) {
          map.set(key, { name: clean, lat: ev.latitude, lng: ev.longitude });
        }
      }
    }

    return Array.from(map.values()).sort((a, b) =>
      a.name.localeCompare(b.name, "fr")
    );
  }, [dbCommunes, events]);

  const matchingCommunes = useMemo(() => {
    const q = communeQuery.trim().toLowerCase();
    if (!q || q === origin.name.toLowerCase()) return [];
    return allCommunes
      .filter((c) => c.name.toLowerCase().includes(q))
      .slice(0, 7);
  }, [communeQuery, origin.name, allCommunes]);

  const selectCommune = (pt: GeoPoint) => {
    setOrigin(pt);
    setCommuneQuery(pt.name);
    setGeoError(null);
    try {
      localStorage.setItem(STORAGE_ORIGIN_KEY, JSON.stringify(pt));
    } catch {
      // Ignorer
    }
  };

  const handleGeolocate = () => {
    if (!("geolocation" in navigator)) {
      setGeoError("La géolocalisation n'est pas disponible sur ce navigateur.");
      return;
    }
    setGeoLoading(true);
    setGeoError(null);
    setCommuneQuery("Recherche de l'adresse...");

    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude, longitude } = pos.coords;
        const resolvedLabel = await reverseGeocodeFrance(latitude, longitude);
        const finalLabel =
          resolvedLabel === "Position actuelle"
            ? "Ma position actuelle"
            : resolvedLabel;
        selectCommune({
          name: finalLabel,
          lat: latitude,
          lng: longitude,
        });
        setGeoLoading(false);
      },
      () => {
        setGeoLoading(false);
        setCommuneQuery(origin.name);
        setGeoError(
          "Accès à la position refusé. Choisissez simplement votre commune ci-dessous."
        );
      },
      { timeout: 7000 }
    );
  };

  const toggleSaveEvent = (id: string) => {
    setSavedIds((prev) => {
      const next = prev.includes(id)
        ? prev.filter((x) => x !== id)
        : [...prev, id];
      try {
        localStorage.setItem(STORAGE_BOOKMARKS_KEY, JSON.stringify(next));
      } catch {
        // Ignorer
      }
      return next;
    });
  };

  const communeLookup = useMemo(() => {
    const m = new Map<string, GeoPoint>();
    for (const c of allCommunes) {
      m.set(c.name.toLowerCase(), c);
    }
    return m;
  }, [allCommunes]);

  const nearbyEvents = useMemo(() => {
    const bounds = getWindowBounds(timeWindow);

    return events
      .map((ev) => {
        const fallback = communeLookup.get(ev.commune_name.trim().toLowerCase());
        const lat = ev.latitude ?? fallback?.lat ?? null;
        const lng = ev.longitude ?? fallback?.lng ?? null;
        const distanceKm =
          lat !== null && lng !== null
            ? haversineKm(origin.lat, origin.lng, lat, lng)
            : null;
        return { ...ev, distanceKm };
      })
      .filter((ev) => {
        if (onlySaved) return savedIds.includes(ev.id);
        if (ev.distanceKm === null || ev.distanceKm > radiusKm) return false;
        const end = ev.end_date || ev.start_date;
        if (ev.start_date > bounds.end || end < bounds.start) return false;
        if (onlyFree && !ev.is_free) return false;
        return true;
      })
      .sort((a, b) => {
        if (sortMode === "distance") {
          const da = a.distanceKm ?? 999;
          const db = b.distanceKm ?? 999;
          if (Math.abs(da - db) > 0.5) return da - db;
        }
        return a.start_date.localeCompare(b.start_date);
      });
  }, [
    events,
    communeLookup,
    origin,
    radiusKm,
    timeWindow,
    onlyFree,
    sortMode,
    onlySaved,
    savedIds,
  ]);

  const savedEventsList = useMemo(
    () => events.filter((ev) => savedIds.includes(ev.id)),
    [events, savedIds]
  );

  const handleShareCarnet = async () => {
    if (savedEventsList.length === 0) return;
    const lines = savedEventsList.map((ev) => {
      const dateTxt = formatDateShort(ev.start_date, ev.end_date);
      const timeTxt = ev.start_time
        ? ` (${ev.start_time.slice(0, 5).replace(":", "h")})`
        : "";
      return `• ${ev.title} — ${ev.commune_name} • ${dateTxt}${timeTxt}`;
    });
    const message = `Mes idées de sorties à proximité :\n\n${lines.join(
      "\n"
    )}\n\nRepéré sur Tout près : ${window.location.href}`;

    try {
      await navigator.clipboard.writeText(message);
      setCopiedCarnet(true);
      setTimeout(() => setCopiedCarnet(false), 3000);
    } catch {
      alert(message);
    }
  };

  const radiusPercent = Math.min(
    100,
    Math.max(
      0,
      ((radiusKm - MIN_RADIUS_KM) / (MAX_RADIUS_KM - MIN_RADIUS_KM)) * 100
    )
  );

  return (
    <div className="bg-sable">
      <section className="bg-gradient-to-br from-primary via-meteo to-territoire text-white border-b border-primary/30 shadow-sm">
        <div className="max-w-6xl mx-auto px-4 py-5 sm:py-7">
          <h1 className="font-display text-h1 sm:text-4xl font-extrabold tracking-tight text-white leading-tight">
            Autour de chez moi
          </h1>
          <p className="text-body text-white/90 mt-1.5">
            Les sorties à moins de {radiusKm} km de{" "}
            <span className="font-display font-extrabold text-amber-tint">
              {origin.name}
            </span>
            .
          </p>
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
          <span className="min-h-10 inline-flex items-center px-3.5 py-2 rounded-full bg-primary text-white font-display text-small font-bold shadow-card">
            Autour de moi
          </span>
          <Link
            href="/sortir/ce-week-end/"
            className="min-h-10 inline-flex items-center px-3.5 py-2 rounded-full bg-surface border border-line text-ink hover:border-amber font-display text-small font-bold transition"
          >
            Ce week-end
          </Link>
          <Link
            href="/sortir/plan-b-meteo/"
            className="min-h-10 inline-flex items-center px-3.5 py-2 rounded-full bg-surface border border-line text-ink hover:border-meteo font-display text-small font-bold transition"
          >
            Plan B météo
          </Link>
          <Link
            href="/sortir/sortie-surprise/"
            className="min-h-10 inline-flex items-center px-3.5 py-2 rounded-full bg-surface border border-line text-ink hover:border-amber font-display text-small font-bold transition"
          >
            Sortie surprise
          </Link>
        </nav>

        <div className="bg-surface rounded-card border border-line p-4 sm:p-5 space-y-4 shadow-card">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
            <div className="lg:col-span-6 relative">
              <label
                htmlFor="radar-commune-input"
                className="block text-small font-display font-bold text-ink mb-1.5"
              >
                Votre commune de départ
              </label>
              <div className="flex gap-2">
                <input
                  id="radar-commune-input"
                  type="text"
                  value={communeQuery}
                  onChange={(e) => setCommuneQuery(e.target.value)}
                  placeholder="Saisir une commune..."
                  className="flex-1 min-w-0 min-h-[50px] px-4 py-2.5 rounded-control bg-sable border border-line text-body font-medium text-ink placeholder:text-ink-soft focus:bg-surface focus:border-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                />
                <button
                  type="button"
                  onClick={handleGeolocate}
                  disabled={geoLoading}
                  aria-label="Me géolocaliser"
                  className="inline-flex items-center justify-center gap-2 min-h-[50px] min-w-[50px] px-4 py-2.5 rounded-control bg-primary text-white font-display text-small font-bold hover:brightness-110 transition shrink-0 cursor-pointer disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  title="Utiliser ma position GPS"
                >
                  <LocateFixed className="w-5 h-5" aria-hidden />
                  <span className="hidden sm:inline">
                    {geoLoading ? "Localisation..." : "Autour de moi"}
                  </span>
                </button>
              </div>

              {matchingCommunes.length > 0 && (
                <div className="absolute z-20 left-0 right-0 mt-1.5 bg-surface rounded-control border border-line shadow-card overflow-hidden">
                  {matchingCommunes.map((c) => (
                    <button
                      key={c.name}
                      type="button"
                      onClick={() => selectCommune(c)}
                      className="w-full min-h-11 text-left px-4 py-2.5 text-body text-ink hover:bg-sable font-medium flex items-center justify-between cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-primary"
                    >
                      <span>{c.name}</span>
                      <span className="text-small text-ink-soft">Choisir</span>
                    </button>
                  ))}
                </div>
              )}

              {geoError && (
                <p className="text-small text-warn font-medium mt-1.5">{geoError}</p>
              )}
            </div>

            <div className="lg:col-span-6 rounded-control bg-sable border border-line p-3.5">
              <div className="flex items-center justify-between gap-2 mb-2">
                <label
                  htmlFor="radar-radius-slider"
                  className="text-small font-display font-bold text-ink"
                >
                  Rayon autour de {origin.name}
                </label>
                <span className="px-3 py-1 rounded-full bg-amber text-white font-display text-small font-extrabold shadow-xs">
                  ≤ {radiusKm} km
                </span>
              </div>

              <div className="relative flex items-center min-h-11">
                <div
                  aria-hidden="true"
                  className="w-full h-2.5 rounded-full bg-line overflow-hidden pointer-events-none"
                >
                  <div
                    className="h-full bg-amber transition-[width] duration-100"
                    style={{ width: `${radiusPercent}%` }}
                  />
                </div>
                <input
                  id="radar-radius-slider"
                  type="range"
                  min={MIN_RADIUS_KM}
                  max={MAX_RADIUS_KM}
                  step={STEP_RADIUS_KM}
                  value={radiusKm}
                  aria-valuemin={MIN_RADIUS_KM}
                  aria-valuemax={MAX_RADIUS_KM}
                  aria-valuenow={radiusKm}
                  aria-valuetext={`Rayon de ${radiusKm} kilomètres`}
                  onChange={(e) => {
                    setOnlySaved(false);
                    setRadiusKm(Number(e.target.value));
                  }}
                  className="absolute inset-0 w-full h-11 opacity-0 cursor-pointer z-10"
                />
                <div
                  aria-hidden="true"
                  className="w-5 h-5 rounded-full bg-surface border-[3px] border-amber shadow-card pointer-events-none -ml-2.5 transition-[left] duration-100"
                  style={{ left: `${radiusPercent}%`, position: "absolute" }}
                />
              </div>

              <div className="mt-1.5 flex items-center justify-between gap-1.5 text-[11px] font-display font-bold text-ink-soft">
                {QUICK_RADII.map((km) => {
                  const isCurrent = radiusKm === km && !onlySaved;
                  return (
                    <button
                      key={km}
                      type="button"
                      onClick={() => {
                        setOnlySaved(false);
                        setRadiusKm(km);
                      }}
                      className={`px-2.5 py-1 rounded-full transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                        isCurrent
                          ? "bg-primary text-white"
                          : "hover:bg-surface hover:text-ink"
                      }`}
                    >
                      {km} km
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => {
                    setOnlySaved(false);
                    setRadiusKm(MAX_RADIUS_KM);
                  }}
                  className={`px-2.5 py-1 rounded-full transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                    radiusKm === MAX_RADIUS_KM && !onlySaved
                      ? "bg-primary text-white"
                      : "hover:bg-surface hover:text-ink"
                  }`}
                >
                  {MAX_RADIUS_KM} km
                </button>
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-line flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 flex-wrap">
              {(
                [
                  { id: "today", label: "Aujourd'hui" },
                  { id: "weekend", label: "Ce week-end" },
                  { id: "7days", label: "7 prochains jours" },
                  { id: "30days", label: "30 jours" },
                ] as const
              ).map((item) => {
                const active = timeWindow === item.id && !onlySaved;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setOnlySaved(false);
                      setTimeWindow(item.id);
                    }}
                    className={`min-h-11 px-4 py-2 rounded-full font-display text-small font-bold transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                      active
                        ? "bg-primary text-white shadow-card"
                        : "bg-primary-tint text-primary hover:bg-primary/15"
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => setOnlyFree((p) => !p)}
                className={`min-h-11 px-4 py-2 rounded-full font-display text-small font-bold border transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                  onlyFree
                    ? "bg-territoire text-white border-territoire shadow-card"
                    : "bg-surface text-ink border-line hover:bg-sable"
                }`}
              >
                {onlyFree ? "✓ Gratuit" : "Gratuit uniquement"}
              </button>

              <select
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as SortMode)}
                aria-label="Trier les résultats"
                className="min-h-11 px-4 py-2 rounded-full text-small font-display font-bold bg-surface border border-line text-ink cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <option value="distance">Tri : Plus proche</option>
                <option value="date">Tri : Plus tôt</option>
              </select>
            </div>
          </div>
        </div>

        {savedIds.length > 0 && (
          <div className="bg-surface rounded-card border border-amber p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-card">
            <div className="flex items-center gap-3">
              <span className="w-10 h-10 rounded-control bg-amber-tint text-amber-ink flex items-center justify-center font-display font-extrabold text-body shrink-0">
                {savedIds.length}
              </span>
              <div>
                <p className="font-display text-small sm:text-body font-extrabold text-ink">
                  Mon Carnet de sorties ({savedIds.length}{" "}
                  {savedIds.length > 1 ? "idées retenues" : "idée retenue"})
                </p>
                <p className="text-small text-ink-soft">
                  Exportez votre sélection dans votre agenda ou partagez-la.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => setOnlySaved((p) => !p)}
                className={`min-h-11 px-3.5 py-2 rounded-control font-display text-small font-bold border transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                  onlySaved
                    ? "bg-primary text-white border-primary"
                    : "bg-sable text-primary border-line hover:bg-primary-tint"
                }`}
              >
                {onlySaved ? "Voir tout le radar" : "Voir mon carnet"}
              </button>

              <button
                type="button"
                onClick={() => downloadEventsIcs(savedEventsList)}
                className="min-h-11 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-control bg-primary text-white font-display text-small font-bold hover:brightness-110 transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <CalendarPlus className="w-4 h-4" aria-hidden /> Agenda (.ics)
              </button>

              <button
                type="button"
                onClick={handleShareCarnet}
                className="min-h-11 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-control bg-amber text-white font-display text-small font-extrabold hover:brightness-95 transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                {copiedCarnet ? (
                  <>
                    <Check className="w-4 h-4" aria-hidden /> Liste copiée
                  </>
                ) : (
                  <>
                    <Share2 className="w-4 h-4" aria-hidden /> Partager
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="max-w-6xl mx-auto px-4 py-6 space-y-5">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-h2 font-extrabold text-primary">
            {onlySaved
              ? `Votre sélection enregistrée (${nearbyEvents.length})`
              : `${nearbyEvents.length} ${
                  nearbyEvents.length > 1 ? "sorties trouvées" : "sortie trouvée"
                } dans un rayon de ${radiusKm} km`}
          </h2>
        </div>

        {loading ? (
          <div className="bg-surface rounded-card border border-line p-12 text-center text-body text-ink-soft shadow-card">
            Calcul des distances autour de {origin.name}...
          </div>
        ) : nearbyEvents.length === 0 ? (
          <div className="bg-surface rounded-card border border-line p-10 text-center space-y-3 shadow-card">
            <p className="font-display text-body font-bold text-ink">
              Aucune sortie dans ce rayon sur cette période.
            </p>
            <p className="text-small text-ink-soft">
              Essayez d&apos;élargir le radar à 30 km ou d&apos;afficher les 30 prochains jours.
            </p>
            <div className="pt-2 flex justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setOnlySaved(false);
                  setRadiusKm(30);
                  setTimeWindow("30days");
                  setOnlyFree(false);
                }}
                className="min-h-12 px-5 py-2.5 rounded-control bg-primary text-white font-display text-small font-bold hover:brightness-110 transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                Élargir à 30 km / 30 jours
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {nearbyEvents.map((ev) => {
              const timeStr = formatTimeRange(ev.start_time, ev.end_time);
              const dateLabel = formatDateShort(ev.start_date, ev.end_date);
              const isSaved = savedIds.includes(ev.id);
              const infoUrl = ev.official_url || ev.source_url;
              const distRounded =
                ev.distanceKm !== null ? Math.round(ev.distanceKm) : null;
              const driveMin =
                ev.distanceKm !== null
                  ? estimateDriveMinutes(ev.distanceKm)
                  : null;
              const cats = getCategoryNames(ev.event_categories);

              return (
                <article
                  key={ev.id}
                  className="h-full bg-surface rounded-card border border-line overflow-hidden flex flex-col shadow-card transition"
                >
                  <div className="relative aspect-video bg-agenda-tint overflow-hidden shrink-0">
                    {ev.image_url ? (
                      <img
                        src={ev.image_url}
                        alt={ev.title}
                        className="w-full h-full object-cover"
                        loading="lazy"
                      />
                    ) : (
                      <div className="w-full h-full flex flex-col items-center justify-center p-4 text-center">
                        <Calendar className="w-8 h-8 text-primary opacity-75" aria-hidden />
                        <span className="text-small text-primary font-display font-bold mt-1.5">
                          {ev.commune_name}
                        </span>
                      </div>
                    )}

                    <span className="absolute top-3 left-3 px-3 py-1 rounded-[14px] bg-primary text-white font-display text-small font-bold shadow-card">
                      {dateLabel}
                    </span>

                    {distRounded !== null && (
                      <span className="absolute bottom-3 left-3 inline-flex items-center gap-1.5 px-3 py-1 rounded-[14px] bg-surface text-primary font-display text-small font-extrabold shadow-card">
                        <Navigation className="w-3.5 h-3.5 text-amber" aria-hidden />
                        {distRounded === 0
                          ? "Sur place"
                          : `${distRounded} km • ~${driveMin} min`}
                      </span>
                    )}

                    <button
                      type="button"
                      onClick={() => toggleSaveEvent(ev.id)}
                      aria-label="Enregistrer dans mon carnet"
                      aria-pressed={isSaved}
                      className={`absolute top-3 right-3 min-h-11 min-w-11 flex items-center justify-center rounded-control shadow-card transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                        isSaved
                          ? "bg-amber text-white"
                          : "bg-surface text-ink hover:bg-sable"
                      }`}
                    >
                      {isSaved ? (
                        <BookmarkCheck className="w-5 h-5" aria-hidden />
                      ) : (
                        <Bookmark className="w-5 h-5" aria-hidden />
                      )}
                    </button>
                  </div>

                  <div className="p-4 flex-1 flex flex-col gap-2.5">
                    <div className="flex items-center justify-between gap-2 min-h-[24px]">
                      <span className="text-small font-display font-bold text-primary truncate">
                        {ev.commune_name}
                        {ev.venue_name ? ` — ${ev.venue_name}` : ""}
                      </span>
                      {ev.is_free && (
                        <span className="px-2.5 py-0.5 rounded-[14px] bg-territoire text-white font-display text-small font-bold shrink-0">
                          Gratuit
                        </span>
                      )}
                    </div>

                    <h3 className="font-display font-extrabold text-card text-ink line-clamp-2 min-h-[44px]">
                      {ev.title}
                    </h3>

                    <div className="flex items-center gap-1.5 text-small text-ink-soft min-h-[20px]">
                      <Clock className="w-4 h-4 text-ink-soft shrink-0" aria-hidden />
                      <span>{timeStr || "Horaire non précisé"}</span>
                    </div>

                    {ev.description ? (
                      <ExpandableDescription text={ev.description} />
                    ) : (
                      <div className="min-h-[108px]" aria-hidden />
                    )}

                    <div className="mt-auto pt-2 space-y-3">
                      <div className="flex flex-wrap gap-1.5 min-h-[28px] items-center">
                        {cats.map((catName) => (
                          <span
                            key={catName}
                            className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-sable border border-line text-small font-medium text-ink-soft"
                          >
                            <Tag className="w-3 h-3 text-primary" aria-hidden />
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

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              downloadEventsIcs(
                                [ev],
                                `${ev.slug || "sortie"}.ics`
                              )
                            }
                            title="Ajouter cette sortie à mon agenda"
                            className="min-h-11 px-2.5 inline-flex items-center gap-1 rounded-control text-small font-display font-bold text-ink-soft hover:text-primary hover:bg-sable transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                          >
                            <Calendar className="w-4 h-4" aria-hidden /> + Agenda
                          </button>

                          {infoUrl && (
                            <a
                              href={infoUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="min-h-11 px-3 inline-flex items-center gap-1 rounded-control bg-primary text-white font-display text-small font-bold hover:brightness-110 transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                            >
                              Plus d&apos;infos <ExternalLink className="w-3.5 h-3.5" aria-hidden />
                            </a>
                          )}
                        </div>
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
