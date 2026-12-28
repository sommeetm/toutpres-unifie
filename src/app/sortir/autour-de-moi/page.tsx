"use client";

import { useEffect, useMemo, useRef, useState } from "react";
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
  MapPin,
  Navigation,
  RotateCcw,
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

interface CommuneSuggestion extends GeoPoint {
  codePostal?: string;
  departement?: string;
}

type TimeWindow = "today" | "weekend" | "7days" | "30days";
type SortMode = "distance" | "date";

const STORAGE_BOOKMARKS_KEY = "toutpres_carnet_ids_v1";

const MIN_RADIUS_KM = 5;
const MAX_RADIUS_KM = 50;
const STEP_RADIUS_KM = 5;
const RADIUS_TICKS = [5, 10, 20, 30, 50];
const DEFAULT_FALLBACK_RADIUS_KM = 10;
const SUPABASE_PAGE_SIZE = 1000;

function normalizeCommuneName(name: string): string {
  return String(name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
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

async function fetchCommunesFromApi(query: string): Promise<CommuneSuggestion[]> {
  const q = query.trim();
  if (q.length < 2) return [];

  try {
    const url = `https://api-adresse.data.gouv.fr/search/?q=${encodeURIComponent(
      q
    )}&type=municipality&limit=10`;
    const res = await fetch(url);
    if (!res.ok) return [];
    const json = await res.json();
    const features = Array.isArray(json?.features) ? json.features : [];

    const items: CommuneSuggestion[] = [];
    for (const f of features) {
      const coords = f?.geometry?.coordinates;
      const props = f?.properties;
      if (!Array.isArray(coords) || coords.length < 2 || !props) continue;

      const lat = Number(coords[1]);
      const lng = Number(coords[0]);
      const name = String(props.city || props.name || "").trim();
      if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;

      const contextParts = String(props.context || "")
        .split(",")
        .map((s) => s.trim());

      items.push({
        name,
        lat,
        lng,
        codePostal: String(props.postcode || "").trim() || undefined,
        departement: contextParts[1] || contextParts[0] || undefined,
      });
    }

    return items;
  } catch {
    return [];
  }
}

export default function SortirAutourDeMoiPage() {
  const { localisation, chargementGps, demanderGeolocalisation } =
    useLocalisation();

  const hasPortalLocation =
    localisation?.source !== "defaut" &&
    Boolean(localisation?.commune) &&
    Number.isFinite(localisation?.lat) &&
    Number.isFinite(localisation?.lon);

  const portalOrigin = useMemo<GeoPoint | null>(() => {
    if (!hasPortalLocation) return null;
    return {
      name: localisation.commune,
      lat: localisation.lat,
      lng: localisation.lon,
    };
  }, [hasPortalLocation, localisation?.commune, localisation?.lat, localisation?.lon]);

  const [events, setEvents] = useState<RadarEvent[]>([]);
  const [dbCommunes, setDbCommunes] = useState<CommuneRow[]>([]);
  const [geocodedCommunes, setGeocodedCommunes] = useState<Record<string, GeoPoint>>({});
  const [loading, setLoading] = useState(true);

  const [customOrigin, setCustomOrigin] = useState<GeoPoint | null>(null);
  const [overrideInput, setOverrideInput] = useState("");
  const [showOverrideInput, setShowOverrideInput] = useState(false);
  const [apiSuggestions, setApiSuggestions] = useState<CommuneSuggestion[]>([]);
  const [searchingCommune, setSearchingCommune] = useState(false);

  const overrideInputRef = useRef<HTMLInputElement | null>(null);
  const attemptedGeocodeKeysRef = useRef<Set<string>>(new Set());

  const origin = customOrigin ?? portalOrigin;
  const hasOrigin = origin !== null;

  const isOverridden = Boolean(
    customOrigin &&
      (!portalOrigin ||
        customOrigin.name.toLowerCase() !== portalOrigin.name.toLowerCase())
  );

  const [radiusKm, setRadiusKm] = useState<number>(20);
  const [timeWindow, setTimeWindow] = useState<TimeWindow>("weekend");
  const [sortMode, setSortMode] = useState<SortMode>("distance");
  const [onlyFree, setOnlyFree] = useState(false);

  const [savedIds, setSavedIds] = useState<string[]>([]);
  const [onlySaved, setOnlySaved] = useState(false);
  const [copiedCarnet, setCopiedCarnet] = useState(false);

  const openOverrideInputWithScroll = () => {
    setShowOverrideInput(true);
    window.setTimeout(() => {
      overrideInputRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
      overrideInputRef.current?.focus({ preventScroll: true });
    }, 80);
  };

  useEffect(() => {
    try {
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
    async function fetchAllEvents(today: string, maxDate: string): Promise<RadarEvent[]> {
      if (!supabase) return [];
      const all: RadarEvent[] = [];
      let from = 0;

      while (true) {
        const to = from + SUPABASE_PAGE_SIZE - 1;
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
          .order("start_date", { ascending: true })
          .range(from, to);

        if (error || !data || data.length === 0) break;
        all.push(...(data as unknown as RadarEvent[]));
        if (data.length < SUPABASE_PAGE_SIZE) break;
        from += SUPABASE_PAGE_SIZE;
      }

      return all;
    }

    async function fetchData() {
      if (!supabase) {
        setLoading(false);
        return;
      }

      setLoading(true);
      const today = getLocalIsoDate();
      const maxDate = addDaysIso(new Date(), 45);

      const [loadedEvents, comRes] = await Promise.all([
        fetchAllEvents(today, maxDate),
        supabase
          .from("communes")
          .select("name, latitude, longitude")
          .not("latitude", "is", null)
          .not("longitude", "is", null)
          .limit(500),
      ]);

      const loadedCommunes =
        !comRes.error && comRes.data ? (comRes.data as CommuneRow[]) : [];

      const missingCommuneNames = Array.from(
        new Set(
          loadedEvents
            .filter(
              (ev) =>
                (ev.latitude == null || ev.longitude == null) &&
                Boolean(ev.commune_name)
            )
            .map((ev) => ev.commune_name.trim())
        )
      );

      let mergedCommunes = loadedCommunes;
      if (missingCommuneNames.length > 0) {
        const { data: extraCom } = await supabase
          .from("communes")
          .select("name, latitude, longitude")
          .in("name", missingCommuneNames);

        if (Array.isArray(extraCom) && extraCom.length > 0) {
          mergedCommunes = [...loadedCommunes, ...(extraCom as CommuneRow[])];
        }
      }

      setEvents(loadedEvents);
      setDbCommunes(mergedCommunes);
      setLoading(false);
    }

    fetchData();
  }, []);

  useEffect(() => {
    const trimmed = overrideInput.trim();
    if (!showOverrideInput || trimmed.length < 2) {
      setApiSuggestions([]);
      setSearchingCommune(false);
      return;
    }

    let cancelled = false;
    setSearchingCommune(true);

    const timer = window.setTimeout(async () => {
      const results = await fetchCommunesFromApi(trimmed);
      if (!cancelled) {
        setApiSuggestions(results);
        setSearchingCommune(false);
      }
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [overrideInput, showOverrideInput]);

  const homonymNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of apiSuggestions) {
      const key = normalizeCommuneName(item.name);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const dupes = new Set<string>();
    for (const [key, count] of counts.entries()) {
      if (count > 1) dupes.add(key);
    }
    return dupes;
  }, [apiSuggestions]);

  const selectTemporaryOrigin = (pt: CommuneSuggestion) => {
    const selectedPoint: GeoPoint = {
      name: pt.name,
      lat: pt.lat,
      lng: pt.lng,
    };

    setCustomOrigin(selectedPoint);
    setOverrideInput(
      pt.codePostal ? `${pt.name} (${pt.codePostal})` : pt.name
    );
    setShowOverrideInput(false);
    setApiSuggestions([]);
    setOnlySaved(false);
    setSortMode("distance");

    const targetNorm = normalizeCommuneName(pt.name);
    const hasDirectEventInCommune = events.some(
      (ev) => normalizeCommuneName(ev.commune_name) === targetNorm
    );

    if (!hasDirectEventInCommune) {
      setRadiusKm(DEFAULT_FALLBACK_RADIUS_KM);
    }
  };

  const resetToPortalOrigin = () => {
    setCustomOrigin(null);
    setOverrideInput("");
    setApiSuggestions([]);
    setShowOverrideInput(false);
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
    for (const c of dbCommunes) {
      if (
        c?.name &&
        typeof c.latitude === "number" &&
        typeof c.longitude === "number"
      ) {
        const key = normalizeCommuneName(c.name);
        if (!m.has(key)) {
          m.set(key, { name: c.name.trim(), lat: c.latitude, lng: c.longitude });
        }
      }
    }
    for (const [key, pt] of Object.entries(geocodedCommunes)) {
      if (!m.has(key)) {
        m.set(key, pt);
      }
    }
    for (const ev of events) {
      if (
        ev.commune_name &&
        typeof ev.latitude === "number" &&
        typeof ev.longitude === "number"
      ) {
        const key = normalizeCommuneName(ev.commune_name);
        if (!m.has(key)) {
          m.set(key, {
            name: ev.commune_name.trim(),
            lat: ev.latitude,
            lng: ev.longitude,
          });
        }
      }
    }
    return m;
  }, [dbCommunes, geocodedCommunes, events]);

  useEffect(() => {
    if (!origin || events.length === 0) return;

    const unresolvedNames: string[] = [];
    for (const ev of events) {
      if (typeof ev.latitude === "number" && typeof ev.longitude === "number") {
        continue;
      }
      const rawName = String(ev.commune_name || "").trim();
      if (!rawName) continue;
      const key = normalizeCommuneName(rawName);
      if (communeLookup.has(key) || attemptedGeocodeKeysRef.current.has(key)) {
        continue;
      }
      attemptedGeocodeKeysRef.current.add(key);
      unresolvedNames.push(rawName);
    }

    if (unresolvedNames.length === 0) return;

    let cancelled = false;
    (async () => {
      const additions: Record<string, GeoPoint> = {};
      for (const name of unresolvedNames.slice(0, 25)) {
        const matches = await fetchCommunesFromApi(name);
        if (matches.length > 0) {
          const best =
            matches.find((m) => normalizeCommuneName(m.name) === normalizeCommuneName(name)) ||
            matches[0];
          additions[normalizeCommuneName(name)] = {
            name: best.name,
            lat: best.lat,
            lng: best.lng,
          };
        }
      }
      if (!cancelled && Object.keys(additions).length > 0) {
        setGeocodedCommunes((prev) => ({ ...prev, ...additions }));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [origin, events, communeLookup]);

  const nearbyEvents = useMemo(() => {
    const bounds = getWindowBounds(timeWindow);

    return events
      .map((ev) => {
        if (!origin) {
          return { ...ev, distanceKm: null as number | null };
        }
        const fallback = communeLookup.get(normalizeCommuneName(ev.commune_name));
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

        const end = ev.end_date || ev.start_date;
        if (ev.start_date > bounds.end || end < bounds.start) return false;
        if (onlyFree && !ev.is_free) return false;

        if (origin) {
          if (ev.distanceKm === null || ev.distanceKm > radiusKm) return false;
        }

        return true;
      })
      .sort((a, b) => {
        if (origin && sortMode === "distance") {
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
    const headerLine = origin
      ? `Mes idées de sorties autour de ${origin.name} :`
      : "Mes idées de sorties repérées sur Tout près :";
    const message = `${headerLine}\n\n${lines.join(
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
            {origin ? (
              <>
                Les sorties à moins de {radiusKm} km de{" "}
                <span className="font-display font-extrabold text-amber-tint">
                  {origin.name}
                </span>
                .
              </>
            ) : (
              <>
                Renseignez votre commune ou activez la géolocalisation dans le
                bandeau supérieur pour calculer les distances autour de vous.
              </>
            )}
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
            {origin ? `Autour de moi (${origin.name})` : "Autour de moi"}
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

        {!hasOrigin && (
          <div
            role="region"
            aria-label="Activation de la localisation"
            className="bg-amber-tint/75 rounded-card border border-amber/40 p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-card"
          >
            <div className="space-y-1">
              <p className="font-display text-body font-extrabold text-ink flex items-center gap-2">
                <MapPin className="w-5 h-5 text-amber shrink-0" aria-hidden />
                <span>Aucune commune de départ définie pour le moment</span>
              </p>
              <p className="text-small text-ink-soft leading-relaxed">
                Cliquez sur{" "}
                <strong className="font-display font-bold text-ink">
                  « Choisir ma commune »
                </strong>{" "}
                en haut à droite du bandeau pour enregistrer votre ville (02, 59,
                60, 62 ou 80), ou lancez directement la géolocalisation
                ci-contre.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={demanderGeolocalisation}
                disabled={chargementGps}
                className="min-h-11 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-control bg-primary text-white font-display text-small font-bold hover:brightness-110 transition cursor-pointer disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <LocateFixed className="w-4 h-4" aria-hidden />
                <span>
                  {chargementGps
                    ? "Localisation en cours..."
                    : "Me géolocaliser"}
                </span>
              </button>

              <button
                type="button"
                onClick={openOverrideInputWithScroll}
                className="min-h-11 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-control bg-surface border border-line text-ink font-display text-small font-bold hover:border-primary transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <span>Saisir une commune</span>
              </button>
            </div>
          </div>
        )}

        <div className="bg-surface rounded-card border border-line p-4 sm:p-5 space-y-4 shadow-card">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
            <div className="lg:col-span-5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-small font-display font-bold text-ink">
                  <MapPin className="w-4 h-4 text-primary shrink-0" aria-hidden />
                  <span>
                    {origin
                      ? `Point de départ : ${origin.name}`
                      : "Point de départ : non défini"}
                  </span>
                </span>

                {isOverridden ? (
                  <button
                    type="button"
                    onClick={resetToPortalOrigin}
                    className="inline-flex items-center gap-1 text-xs font-display font-bold text-primary hover:underline cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden />
                    <span>
                      {portalOrigin
                        ? `Revenir à ${portalOrigin.name}`
                        : "Effacer la commune test"}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      showOverrideInput
                        ? setShowOverrideInput(false)
                        : openOverrideInputWithScroll()
                    }
                    className="text-xs font-display font-bold text-ink-soft hover:text-primary cursor-pointer"
                  >
                    {showOverrideInput
                      ? "Masquer"
                      : origin
                      ? "Autre commune ponctuelle ?"
                      : "Tester une commune"}
                  </button>
                )}
              </div>

              <p className="text-xs text-ink-soft">
                {origin
                  ? "Synchronisé avec votre commune active du portail (modifiable à tout moment dans le bandeau supérieur)."
                  : "Définissez votre commune dans le bandeau supérieur (« Choisir ma commune ») pour mémoriser votre point de départ sur tout le portail."}
              </p>

              {showOverrideInput && (
                <div className="relative pt-1">
                  <input
                    ref={overrideInputRef}
                    type="text"
                    value={overrideInput}
                    onChange={(e) => setOverrideInput(e.target.value)}
                    placeholder="Rechercher une commune (ex. Hangest-en-Santerre)..."
                    className="w-full min-h-10 px-3.5 py-2 rounded-control bg-sable border border-line text-small text-ink placeholder:text-ink-soft focus:bg-surface focus:border-primary scroll-mt-24"
                  />

                  {searchingCommune && (
                    <p className="mt-1 text-xs text-ink-soft">
                      Recherche de communes...
                    </p>
                  )}

                  {apiSuggestions.length > 0 && (
                    <div className="absolute z-20 left-0 right-0 mt-1 bg-surface rounded-control border border-line shadow-card overflow-hidden max-h-60 overflow-y-auto">
                      {apiSuggestions.map((c, idx) => {
                        const isHomonym = homonymNames.has(
                          normalizeCommuneName(c.name)
                        );
                        const secondaryLabel = [
                          c.codePostal ? `CP ${c.codePostal}` : null,
                          c.departement || null,
                        ]
                          .filter(Boolean)
                          .join(" • ");

                        return (
                          <button
                            key={`${c.name}-${c.codePostal || "cp"}-${idx}`}
                            type="button"
                            onClick={() => selectTemporaryOrigin(c)}
                            className="w-full min-h-11 text-left px-3.5 py-2 text-small text-ink hover:bg-sable flex items-center justify-between gap-2 cursor-pointer border-b last:border-b-0 border-line/60"
                          >
                            <div className="min-w-0">
                              <span className="font-display font-bold block truncate">
                                {c.name}
                                {isHomonym && c.codePostal
                                  ? ` (${c.codePostal})`
                                  : ""}
                              </span>
                              {secondaryLabel && (
                                <span className="text-xs text-ink-soft block truncate">
                                  {secondaryLabel}
                                </span>
                              )}
                            </div>
                            <span className="text-xs font-display font-bold text-primary shrink-0">
                              Choisir
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div
              className={`lg:col-span-7 rounded-control bg-sable border border-line p-3.5 ${
                !hasOrigin ? "opacity-60" : ""
              }`}
            >
              <div className="flex items-center justify-between gap-2 mb-2">
                <label
                  htmlFor="radar-radius-slider"
                  className="text-small font-display font-bold text-ink"
                >
                  {origin
                    ? `Rayon autour de ${origin.name}`
                    : "Rayon autour de votre commune"}
                </label>
                <span className="px-3 py-1 rounded-full bg-amber text-white font-display text-small font-extrabold shadow-xs">
                  {hasOrigin ? `≤ ${radiusKm} km` : "En attente de commune"}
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
                  disabled={!hasOrigin}
                  aria-valuemin={MIN_RADIUS_KM}
                  aria-valuemax={MAX_RADIUS_KM}
                  aria-valuenow={radiusKm}
                  aria-valuetext={`Rayon de ${radiusKm} kilomètres`}
                  onChange={(e) => {
                    setOnlySaved(false);
                    setRadiusKm(Number(e.target.value));
                  }}
                  className="absolute inset-0 w-full h-11 opacity-0 cursor-pointer disabled:cursor-not-allowed z-10"
                />
                <div
                  aria-hidden="true"
                  className="w-5 h-5 rounded-full bg-surface border-[3px] border-amber shadow-card pointer-events-none transition-[left] duration-100"
                  style={{
                    left: `calc(${radiusPercent}% - 10px)`,
                    position: "absolute",
                  }}
                />
              </div>

              <div className="relative mt-1.5 h-7 text-[11px] font-display font-bold text-ink-soft">
                {RADIUS_TICKS.map((km) => {
                  const pct =
                    ((km - MIN_RADIUS_KM) / (MAX_RADIUS_KM - MIN_RADIUS_KM)) *
                    100;
                  const isCurrent = hasOrigin && radiusKm === km && !onlySaved;
                  const translateX =
                    pct === 0 ? "0%" : pct === 100 ? "-100%" : "-50%";

                  return (
                    <button
                      key={km}
                      type="button"
                      disabled={!hasOrigin}
                      onClick={() => {
                        setOnlySaved(false);
                        setRadiusKm(km);
                      }}
                      style={{
                        left: `${pct}%`,
                        transform: `translateX(${translateX})`,
                      }}
                      className={`absolute top-0 px-2 py-0.5 rounded-full whitespace-nowrap transition cursor-pointer disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                        km === 10 ? "hidden sm:inline-flex" : "inline-flex"
                      } ${
                        isCurrent
                          ? "bg-primary text-white"
                          : "hover:bg-surface hover:text-ink"
                      }`}
                    >
                      {km} km
                    </button>
                  );
                })}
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
                value={hasOrigin ? sortMode : "date"}
                onChange={(e) => setSortMode(e.target.value as SortMode)}
                aria-label="Trier les résultats"
                className="min-h-11 px-4 py-2 rounded-full text-small font-display font-bold bg-surface border border-line text-ink cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                {hasOrigin && (
                  <option value="distance">Tri : Plus proche</option>
                )}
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
              : hasOrigin
              ? `${nearbyEvents.length} ${
                  nearbyEvents.length > 1 ? "sorties trouvées" : "sortie trouvée"
                } dans un rayon de ${radiusKm} km`
              : `${nearbyEvents.length} ${
                  nearbyEvents.length > 1 ? "sorties à venir" : "sortie à venir"
                } sur la période (02 · 59 · 60 · 62 · 80)`}
          </h2>
        </div>

        {loading ? (
          <div className="bg-surface rounded-card border border-line p-12 text-center text-body text-ink-soft shadow-card">
            {origin
              ? `Calcul des distances autour de ${origin.name}...`
              : "Chargement des sorties à venir..."}
          </div>
        ) : nearbyEvents.length === 0 ? (
          <div className="bg-surface rounded-card border border-line p-10 text-center space-y-3 shadow-card">
            <p className="font-display text-body font-bold text-ink">
              {hasOrigin
                ? "Aucune sortie dans ce rayon sur cette période."
                : "Aucune sortie trouvée sur cette période."}
            </p>
            <p className="text-small text-ink-soft">
              {hasOrigin
                ? "Essayez d'élargir le radar à 30 km ou d'afficher les 30 prochains jours."
                : "Essayez d'afficher les 30 prochains jours ou renseignez votre commune dans le bandeau supérieur."}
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
                {hasOrigin
                  ? "Élargir à 30 km / 30 jours"
                  : "Afficher les 30 prochains jours"}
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
