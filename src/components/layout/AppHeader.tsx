"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  Bell,
  Calendar,
  CheckCheck,
  CloudSun,
  Compass,
  ExternalLink,
  Footprints,
  LocateFixed,
  MapPin,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useLocalisation } from "@/lib/useLocalisation";
import type { LocalisationActive } from "@/types/localisation";

interface AppHeaderProps {
  searchPlaceholder?: string;
  onSearch?: (query: string) => void;
}

interface PortalNotification {
  id: string;
  kind: "intro" | "workflow" | "weather_alert";
  severity: "info" | "vigilance" | "alerte";
  title: string;
  body: string;
  source_brique: "portail" | "agenda" | "balades" | "meteo" | "services";
  items_count: number | null;
  action_label: string | null;
  action_href: string | null;
  trigger_intro: boolean;
  is_active: boolean;
  starts_at: string;
  expires_at: string | null;
  created_at: string;
}

interface GeoCommuneApiItem {
  code: string;
  nom: string;
  codesPostaux?: string[];
  departement?: { code?: string; nom?: string };
  region?: { nom?: string };
  centre?: { coordinates?: [number, number] };
}

interface OpenMeteoCurrentResponse {
  current?: {
    wind_speed_10m?: number;
    wind_gusts_10m?: number;
    weather_code?: number;
    precipitation?: number;
  };
}

const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || "";
const DISMISSED_STORAGE_KEY = "toutpres_dismissed_notifs_v1";
const DISMISSED_MODALS_STORAGE_KEY = "toutpres_dismissed_weather_modals_v1";
const GEO_API_BASE = "https://geo.api.gouv.fr";
const MIN_MOVE_DISTANCE_KM = 0.35;
const GEO_WATCH_DEBOUNCE_MS = 2500;
const WEATHER_REFRESH_MS = 15 * 60 * 1000;

const focusClass =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber";

function withBasePath(href: string): string {
  if (!href) return `${BASE_PATH}/`;
  if (/^https?:\/\//i.test(href)) return href;
  if (BASE_PATH && href.startsWith(BASE_PATH)) return href;
  return `${BASE_PATH}${href.startsWith("/") ? href : `/${href}`}`;
}

function distanceKm(
  lat1?: number | null,
  lon1?: number | null,
  lat2?: number | null,
  lon2?: number | null
): number {
  if (
    typeof lat1 !== "number" ||
    typeof lon1 !== "number" ||
    typeof lat2 !== "number" ||
    typeof lon2 !== "number"
  ) {
    return Number.POSITIVE_INFINITY;
  }
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatTitreBandeau(titre: string, isDefaultLoc: boolean): string {
  if (isDefaultLoc) return titre;
  return titre.replace(
    /Tout près\s*!?\s+à\s+(.+)$/i,
    (_, commune: string) => {
      const clean = commune.trim();
      const normalized = clean
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
      const prep = /^[aeiouyh]/.test(normalized) ? "d'" : "de ";
      return `Tout près ! ${prep}${clean}`;
    }
  );
}

function getBriqueIcon(brique: PortalNotification["source_brique"]) {
  switch (brique) {
    case "agenda":
      return <Calendar className="w-4 h-4 shrink-0" aria-hidden />;
    case "balades":
      return <Footprints className="w-4 h-4 shrink-0" aria-hidden />;
    case "meteo":
      return <CloudSun className="w-4 h-4 shrink-0" aria-hidden />;
    case "services":
      return <MapPin className="w-4 h-4 shrink-0" aria-hidden />;
    default:
      return <Sparkles className="w-4 h-4 shrink-0" aria-hidden />;
  }
}

function buildLocalWeatherAlert(
  commune: string,
  current: NonNullable<OpenMeteoCurrentResponse["current"]>
): PortalNotification | null {
  const gusts = Math.round(current.wind_gusts_10m ?? 0);
  const wind = Math.round(current.wind_speed_10m ?? 0);
  const code = current.weather_code ?? 0;

  let severity: "vigilance" | "alerte" | null = null;
  const reasons: string[] = [];

  if (gusts >= 60) {
    severity = "alerte";
    reasons.push(`fortes rafales (${gusts} km/h)`);
  } else if (gusts >= 45 || wind >= 35) {
    severity = "vigilance";
    reasons.push(`rafales soutenues (${gusts} km/h, vent moyen ${wind} km/h)`);
  }

  if ([95, 96, 99].includes(code)) {
    severity = "alerte";
    reasons.push("risque d'orage sur le secteur");
  } else if ([66, 67].includes(code)) {
    severity = "alerte";
    reasons.push("pluie verglaçante");
  } else if ([65, 82].includes(code)) {
    if (!severity) severity = "vigilance";
    reasons.push("fortes précipitations");
  } else if ([71, 73, 75, 77, 85, 86].includes(code)) {
    if (!severity) severity = "vigilance";
    reasons.push("chutes de neige");
  } else if ([45, 48].includes(code)) {
    if (!severity) severity = "vigilance";
    reasons.push("brouillard réduisant la visibilité");
  }

  if (!severity || reasons.length === 0) return null;

  // Créneau de 3 heures : la notification et la modale réapparaissent toutes les 3h si les conditions persistent
  const now = new Date();
  const todayKey = now.toISOString().slice(0, 10);
  const slot3h = Math.floor(now.getHours() / 3);
  const communeSlug = commune
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");
  const nowIso = now.toISOString();

  return {
    id: `local-weather-${severity}-${todayKey}-s${slot3h}-${communeSlug}`,
    kind: "weather_alert",
    severity,
    title:
      severity === "alerte"
        ? `Alerte météo à ${commune}`
        : `Vigilance météo à ${commune}`,
    body: `Conditions délicates détectées sur votre secteur : ${reasons.join(
      " et "
    )}. Soyez prudent lors de vos déplacements et balades.`,
    source_brique: "meteo",
    items_count: null,
    action_label: "Voir la météo",
    action_href: "/meteo/",
    trigger_intro: false,
    is_active: true,
    starts_at: nowIso,
    expires_at: null,
    created_at: nowIso,
  };
}

export default function AppHeader({
  searchPlaceholder = "Rechercher une sortie, une commune, une balade...",
  onSearch,
}: AppHeaderProps) {
  const {
    localisation,
    chargementGps,
    titreBandeau,
    attacheTerritoriale,
    definirLocalisationManuelle,
    definirLocalisationGps,
    demanderGeolocalisation,
    rechercherCommunes,
  } = useLocalisation();

  const [locOpen, setLocOpen] = useState(false);
  const [communeQuery, setCommuneQuery] = useState("");
  const [communeResults, setCommuneResults] = useState<LocalisationActive[]>([]);
  const [searchingCommune, setSearchingCommune] = useState(false);
  const [gpsWatchActive, setGpsWatchActive] = useState(false);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchValue, setSearchValue] = useState("");
  const [bellOpen, setBellOpen] = useState(false);
  const [notifications, setNotifications] = useState<PortalNotification[]>([]);
  const [weatherAlert, setWeatherAlert] = useState<PortalNotification | null>(
    null
  );
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const [dismissedModalIds, setDismissedModalIds] = useState<string[]>([]);
  const [modalsStorageLoaded, setModalsStorageLoaded] = useState(false);
  const [loadingNotifs, setLoadingNotifs] = useState(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const lastCoordsRef = useRef<{ lat: number; lon: number } | null>(null);
  const watchDebounceRef = useRef<number | null>(null);
  const reverseAbortRef = useRef<AbortController | null>(null);

  const isDefaultLoc = localisation.source === "defaut";
  const isGpsLoc = localisation.source === "gps";
  const communeBoutonLabel = isDefaultLoc
    ? "Choisir ma commune"
    : localisation.commune;
  const titreBandeauAffiche = formatTitreBandeau(titreBandeau, isDefaultLoc);

  const activeWeatherModal =
    modalsStorageLoaded &&
    weatherAlert &&
    (weatherAlert.severity === "alerte" ||
      weatherAlert.severity === "vigilance") &&
    !dismissedModalIds.includes(weatherAlert.id)
      ? weatherAlert
      : null;

  const syncCommuneFromCoords = useCallback(
    async (lat: number, lon: number, force = false) => {
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

      const prev = lastCoordsRef.current;
      if (
        !force &&
        prev &&
        distanceKm(prev.lat, prev.lon, lat, lon) < MIN_MOVE_DISTANCE_KM
      ) {
        return;
      }

      reverseAbortRef.current?.abort();
      const controller = new AbortController();
      reverseAbortRef.current = controller;

      try {
        const url = `${GEO_API_BASE}/communes?lat=${encodeURIComponent(
          lat
        )}&lon=${encodeURIComponent(
          lon
        )}&fields=code,nom,codesPostaux,departement,region,centre&limit=1`;
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) return;

        const list = (await res.json()) as GeoCommuneApiItem[];
        const first = Array.isArray(list) ? list[0] : null;
        if (!first?.nom) return;

        lastCoordsRef.current = { lat, lon };

        const nextCommune = first.nom.trim();
        const nextCp = first.codesPostaux?.[0] || "";
        const nextDept = first.departement?.code || "";
        const nextRegion = first.region?.nom || "";

        const sameAsCurrent =
          localisation.commune.trim().toLowerCase() ===
            nextCommune.toLowerCase() &&
          (localisation.codePostal || "") === nextCp &&
          localisation.source === "gps";

        if (sameAsCurrent) return;

        const updated: LocalisationActive = {
          ...(localisation as LocalisationActive),
          commune: nextCommune,
          codePostal: nextCp,
          departement: nextDept || localisation.departement,
          region: nextRegion || localisation.region,
          lat,
          lon,
          source: "gps",
        };

        definirLocalisationGps(updated);
      } catch {
        // Ignorer les annulations ou erreurs réseau ponctuelles
      }
    },
    [definirLocalisationGps, localisation]
  );

  useEffect(() => {
    const shouldWatch = isGpsLoc || gpsWatchActive;
    if (!shouldWatch) {
      setGpsWatchActive(false);
      return;
    }

    if (typeof window === "undefined" || !("geolocation" in navigator)) {
      return;
    }

    if (
      typeof localisation.lat === "number" &&
      typeof localisation.lon === "number" &&
      Number.isFinite(localisation.lat) &&
      Number.isFinite(localisation.lon) &&
      !lastCoordsRef.current
    ) {
      lastCoordsRef.current = { lat: localisation.lat, lon: localisation.lon };
    }

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords;
        if (watchDebounceRef.current !== null) {
          window.clearTimeout(watchDebounceRef.current);
        }
        watchDebounceRef.current = window.setTimeout(() => {
          void syncCommuneFromCoords(latitude, longitude, false);
        }, GEO_WATCH_DEBOUNCE_MS);
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          setGpsWatchActive(false);
        }
      },
      {
        enableHighAccuracy: false,
        maximumAge: 15_000,
        timeout: 12_000,
      }
    );

    return () => {
      navigator.geolocation.clearWatch(watchId);
      if (watchDebounceRef.current !== null) {
        window.clearTimeout(watchDebounceRef.current);
        watchDebounceRef.current = null;
      }
      reverseAbortRef.current?.abort();
    };
  }, [
    isGpsLoc,
    gpsWatchActive,
    localisation.lat,
    localisation.lon,
    syncCommuneFromCoords,
  ]);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(DISMISSED_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setDismissedIds(parsed.map(String));
        }
      }
      const rawModals = window.localStorage.getItem(
        DISMISSED_MODALS_STORAGE_KEY
      );
      if (rawModals) {
        const parsedModals = JSON.parse(rawModals);
        if (Array.isArray(parsedModals)) {
          setDismissedModalIds(parsedModals.map(String));
        }
      }
    } catch {
      // Ignorer
    } finally {
      setModalsStorageLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (!supabase) return;
    let active = true;

    async function loadNotifications() {
      setLoadingNotifs(true);
      try {
        const nowIso = new Date().toISOString();
        const { data, error } = await supabase!
          .from("portal_notifications")
          .select("*")
          .eq("is_active", true)
          .lte("starts_at", nowIso)
          .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
          .order("created_at", { ascending: false })
          .limit(20);

        if (!active) return;

        if (!error && Array.isArray(data)) {
          const validRows = (data as PortalNotification[]).filter((row) => {
            if (!row.is_active) return false;
            if (!row.expires_at) return true;
            return new Date(row.expires_at).getTime() > Date.now();
          });
          setNotifications(validRows);
        } else {
          setNotifications([]);
        }
      } catch {
        if (active) {
          setNotifications([]);
        }
      } finally {
        if (active) {
          setLoadingNotifs(false);
        }
      }
    }

    loadNotifications();
    const interval = window.setInterval(loadNotifications, 120_000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    if (
      typeof localisation.lat !== "number" ||
      typeof localisation.lon !== "number" ||
      !Number.isFinite(localisation.lat) ||
      !Number.isFinite(localisation.lon)
    ) {
      setWeatherAlert(null);
      return;
    }

    let active = true;
    const lat = localisation.lat;
    const lon = localisation.lon;
    const commune = localisation.commune || "votre secteur";

    async function checkLocalWeather() {
      try {
        const url = `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(
          lat
        )}&longitude=${encodeURIComponent(
          lon
        )}&current=wind_speed_10m,wind_gusts_10m,weather_code,precipitation&wind_speed_unit=kmh&timezone=Europe%2FParis`;
        const res = await fetch(url);
        if (!res.ok) return;
        const json = (await res.json()) as OpenMeteoCurrentResponse;
        if (!active || !json?.current) return;

        const alert = buildLocalWeatherAlert(commune, json.current);
        setWeatherAlert(alert);
      } catch {
        // Ignorer les erreurs réseau ponctuelles
      }
    }

    void checkLocalWeather();
    const interval = window.setInterval(checkLocalWeather, WEATHER_REFRESH_MS);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [localisation.lat, localisation.lon, localisation.commune]);

  useEffect(() => {
    const trimmed = communeQuery.trim();
    if (trimmed.length < 2) {
      setCommuneResults([]);
      setSearchingCommune(false);
      return;
    }

    let cancelled = false;
    setSearchingCommune(true);
    const timer = window.setTimeout(async () => {
      try {
        const found = await rechercherCommunes(trimmed);
        if (!cancelled) {
          setCommuneResults(Array.isArray(found) ? found : []);
        }
      } catch {
        if (!cancelled) {
          setCommuneResults([]);
        }
      } finally {
        if (!cancelled) {
          setSearchingCommune(false);
        }
      }
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [communeQuery, rechercherCommunes]);

  useEffect(() => {
    if (searchOpen) {
      window.setTimeout(() => searchInputRef.current?.focus(), 30);
    }
  }, [searchOpen]);

  const persistDismissed = useCallback((next: string[]) => {
    setDismissedIds(next);
    try {
      window.localStorage.setItem(DISMISSED_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignorer
    }
  }, []);

  const handleDismissWeatherModal = useCallback(
    (id: string) => {
      if (dismissedModalIds.includes(id)) return;
      const next = [...dismissedModalIds, id];
      setDismissedModalIds(next);
      try {
        window.localStorage.setItem(
          DISMISSED_MODALS_STORAGE_KEY,
          JSON.stringify(next)
        );
      } catch {
        // Ignorer
      }
    },
    [dismissedModalIds]
  );

  useEffect(() => {
    if (!bellOpen && !searchOpen && !locOpen && !activeWeatherModal) return;

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        if (activeWeatherModal) {
          handleDismissWeatherModal(activeWeatherModal.id);
        }
        setBellOpen(false);
        setSearchOpen(false);
        setLocOpen(false);
      }
    }

    function handleClickOutside(e: MouseEvent) {
      if (
        (bellOpen || locOpen) &&
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node)
      ) {
        setBellOpen(false);
        setLocOpen(false);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [
    bellOpen,
    searchOpen,
    locOpen,
    activeWeatherModal,
    handleDismissWeatherModal,
  ]);

  function handleDismissNotification(id: string) {
    if (dismissedIds.includes(id)) return;
    persistDismissed([...dismissedIds, id]);
  }

  const allNotifications: PortalNotification[] = (
    weatherAlert ? [weatherAlert, ...notifications] : notifications
  ).filter((n) => !dismissedIds.includes(n.id));

  function handleMarkAllRead() {
    const allIds = allNotifications.map((n) => n.id);
    const merged = Array.from(new Set([...dismissedIds, ...allIds]));
    persistDismissed(merged);
  }

  function handleTriggerNotification(item: PortalNotification) {
    setBellOpen(false);
    window.location.href = withBasePath(item.action_href || "/");
  }

  function handleSearchSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = searchValue.trim();
    if (onSearch) {
      onSearch(trimmed);
      setSearchOpen(false);
      return;
    }
    window.location.href = withBasePath(
      trimmed ? `/sortir/?q=${encodeURIComponent(trimmed)}` : "/sortir/"
    );
  }

  const unreadCount = allNotifications.filter((n) => n.is_active).length;

  return (
    <>
      <header className="sticky top-0 z-40 bg-gradient-to-r from-primary via-meteo to-territoire text-white shadow-sm border-b border-white/15">
        <div className="max-w-7xl lg:max-w-[1440px] mx-auto px-4 lg:px-8 py-2.5 lg:py-3">
          <div className="flex items-center justify-between gap-2 sm:gap-3">
            <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
              <Link
                href="/"
                aria-label={titreBandeauAffiche}
                className={`min-h-10 min-w-10 lg:min-h-11 lg:min-w-11 shrink-0 rounded-full overflow-hidden flex items-center justify-center bg-white/15 shadow-xs ${focusClass}`}
              >
                <img
                  src={withBasePath("/logo-toutpres.svg")}
                  alt={titreBandeauAffiche}
                  className="w-9 h-9 lg:w-10 lg:h-10 rounded-full object-cover"
                />
              </Link>

              <div className="min-w-0">
                <Link
                  href="/"
                  className={`block font-display text-base sm:text-xl lg:text-2xl font-extrabold leading-tight tracking-tight text-white hover:text-amber-tint transition truncate ${focusClass}`}
                >
                  {titreBandeauAffiche}
                </Link>
                {attacheTerritoriale && (
                  <p className="text-[11px] sm:text-xs font-medium text-white/85 truncate leading-snug">
                    {attacheTerritoriale}
                  </p>
                )}
              </div>
            </div>

            <div
              className="flex items-center gap-1.5 sm:gap-2 shrink-0"
              ref={popoverRef}
            >
              <div className="relative">
                <button
                  id="header-location-btn"
                  type="button"
                  onClick={() => {
                    setLocOpen((prev) => !prev);
                    setBellOpen(false);
                    setSearchOpen(false);
                  }}
                  aria-label={
                    isDefaultLoc
                      ? "Choisir ma commune"
                      : `Changer de commune (${localisation.commune})`
                  }
                  aria-expanded={locOpen}
                  className={`min-h-10 lg:min-h-11 inline-flex items-center gap-1.5 px-2.5 sm:px-3 rounded-control bg-white/15 hover:bg-white/25 text-white border border-white/20 text-xs font-display font-bold transition cursor-pointer ${focusClass}`}
                >
                  <MapPin
                    className="w-4 h-4 shrink-0 text-amber-tint"
                    aria-hidden
                  />
                  <span className="hidden md:inline max-w-[150px] truncate">
                    {communeBoutonLabel}
                  </span>
                </button>

                {locOpen && (
                  <div
                    role="dialog"
                    aria-label="Choisir une commune ou se géolocaliser"
                    className="fixed sm:absolute left-3 right-3 sm:left-auto sm:right-0 top-16 sm:top-13 z-50 sm:w-80 rounded-card bg-surface text-ink shadow-card p-3.5 space-y-3 border border-line/60"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="font-display text-sm font-extrabold text-ink">
                          Point de départ
                        </p>
                        <p className="text-[11px] text-ink-soft">
                          {isDefaultLoc
                            ? "Aucune commune sélectionnée (02 · 59 · 60 · 62 · 80)"
                            : `${localisation.commune}${
                                attacheTerritoriale
                                  ? ` — ${attacheTerritoriale}`
                                  : ""
                              }${isGpsLoc ? " · GPS actif" : ""}`}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setLocOpen(false)}
                        aria-label="Fermer le choix de commune"
                        className={`min-h-8 min-w-8 inline-flex items-center justify-center rounded-control text-ink-soft hover:text-ink hover:bg-sable cursor-pointer ${focusClass}`}
                      >
                        <X className="w-4 h-4" aria-hidden />
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        lastCoordsRef.current = null;
                        setGpsWatchActive(true);
                        demanderGeolocalisation();
                        setCommuneQuery("");
                        setCommuneResults([]);
                        setLocOpen(false);
                      }}
                      disabled={chargementGps}
                      className={`w-full min-h-10 inline-flex items-center justify-center gap-2 px-3 py-2 rounded-control bg-primary text-white text-xs font-display font-bold hover:brightness-110 transition cursor-pointer disabled:opacity-60 shadow-xs ${focusClass}`}
                    >
                      <LocateFixed className="w-4 h-4" aria-hidden />
                      <span>
                        {chargementGps
                          ? "Localisation en cours..."
                          : "Utiliser ma position actuelle"}
                      </span>
                    </button>

                    <div>
                      <label
                        htmlFor="header-commune-input"
                        className="block text-[11px] font-display font-bold text-ink-soft mb-1"
                      >
                        Ou saisir une commune
                      </label>
                      <input
                        id="header-commune-input"
                        type="search"
                        value={communeQuery}
                        onChange={(e) => setCommuneQuery(e.target.value)}
                        placeholder="Ex. Beauvais, Amiens, Lille, Arras..."
                        className={`w-full min-h-10 px-3 py-1.5 rounded-control bg-sable text-ink placeholder:text-ink-soft text-xs border border-line/80 ${focusClass}`}
                      />
                    </div>

                    {searchingCommune && (
                      <p className="text-xs text-ink-soft">Recherche...</p>
                    )}

                    {communeResults.length > 0 && (
                      <ul className="divide-y divide-line/70 rounded-control bg-sable/60 max-h-48 overflow-y-auto">
                        {communeResults.map((item, idx) => (
                          <li key={`${item.commune}-${item.codePostal}-${idx}`}>
                            <button
                              type="button"
                              onClick={() => {
                                setGpsWatchActive(false);
                                lastCoordsRef.current = null;
                                definirLocalisationManuelle({
                                  ...item,
                                  source: "manuel",
                                });
                                setCommuneQuery("");
                                setCommuneResults([]);
                                setLocOpen(false);
                              }}
                              className={`w-full text-left px-3 py-2 hover:bg-primary-tint/50 transition cursor-pointer ${focusClass}`}
                            >
                              <p className="text-xs font-display font-bold text-ink">
                                {item.commune}{" "}
                                {item.codePostal ? `(${item.codePostal})` : ""}
                              </p>
                              <p className="text-[11px] text-ink-soft">
                                {[item.departement, item.region]
                                  .filter(Boolean)
                                  .join(" / ")}
                              </p>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => {
                  setSearchOpen((prev) => !prev);
                  setBellOpen(false);
                  setLocOpen(false);
                }}
                aria-label="Rechercher"
                aria-expanded={searchOpen}
                className={`min-h-10 min-w-10 lg:min-h-11 lg:min-w-11 inline-flex items-center justify-center rounded-control bg-white/15 hover:bg-white/25 text-white border border-white/20 transition cursor-pointer ${focusClass}`}
              >
                <Search className="w-4 h-4 lg:w-5 lg:h-5" aria-hidden />
              </button>

              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setBellOpen((prev) => !prev);
                    setSearchOpen(false);
                    setLocOpen(false);
                  }}
                  aria-label={
                    unreadCount > 0
                      ? `Notifications (${unreadCount} non lues)`
                      : "Notifications"
                  }
                  aria-expanded={bellOpen}
                  className={`relative min-h-10 min-w-10 lg:min-h-11 lg:min-w-11 inline-flex items-center justify-center rounded-control text-white border transition cursor-pointer ${
                    unreadCount > 0
                      ? "bg-white/20 border-amber ring-2 ring-amber/70 shadow-[0_0_12px_rgba(245,158,11,0.85),0_0_24px_rgba(245,158,11,0.45)] animate-pulse"
                      : "bg-white/15 hover:bg-white/25 border-white/20"
                  } ${focusClass}`}
                >
                  <Bell
                    className={`w-4 h-4 lg:w-5 lg:h-5 ${
                      unreadCount > 0
                        ? "text-amber-tint drop-shadow-[0_0_6px_rgba(251,191,36,0.9)]"
                        : ""
                    }`}
                    aria-hidden
                  />
                  {unreadCount > 0 && (
                    <span className="-top-1.5 -right-1.5 absolute min-w-5 h-5 px-1 rounded-full bg-amber text-white text-[11px] font-display font-extrabold inline-flex items-center justify-center ring-2 ring-white/80 shadow-xs tabular-nums">
                      {unreadCount > 9 ? "9+" : unreadCount}
                    </span>
                  )}
                </button>

                {bellOpen && (
                  <div
                    role="dialog"
                    aria-label="Notifications Tout près"
                    className="fixed sm:absolute left-3 right-3 sm:left-auto sm:right-0 top-16 sm:top-13 z-50 sm:w-96 max-h-[75dvh] flex flex-col rounded-card bg-surface text-ink shadow-card overflow-hidden border border-line/60"
                  >
                    <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-line/70 bg-sable">
                      <div className="flex items-center gap-2">
                        <Bell className="w-4 h-4 text-primary" aria-hidden />
                        <span className="font-display text-sm font-extrabold text-ink">
                          Notifications
                        </span>
                        {unreadCount > 0 && (
                          <span className="rounded-full bg-primary-tint text-primary px-2 py-0.5 text-[11px] font-display font-bold tabular-nums">
                            {unreadCount} nouvelle{unreadCount > 1 ? "s" : ""}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1">
                        {unreadCount > 0 && (
                          <button
                            type="button"
                            onClick={handleMarkAllRead}
                            title="Tout marquer comme lu"
                            className={`min-h-8 px-2 py-1 rounded-control text-[11px] font-display font-bold text-primary hover:bg-primary-tint/50 inline-flex items-center gap-1 cursor-pointer ${focusClass}`}
                          >
                            <CheckCheck className="w-3.5 h-3.5" aria-hidden />
                            <span>Tout lu</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setBellOpen(false)}
                          aria-label="Fermer les notifications"
                          className={`min-h-8 min-w-8 inline-flex items-center justify-center rounded-control text-ink-soft hover:text-ink hover:bg-line/40 cursor-pointer ${focusClass}`}
                        >
                          <X className="w-4 h-4" aria-hidden />
                        </button>
                      </div>
                    </div>

                    <div className="overflow-y-auto p-2.5 space-y-2">
                      {loadingNotifs && allNotifications.length === 0 ? (
                        <p className="p-4 text-xs text-ink-soft">
                          Chargement des notifications...
                        </p>
                      ) : allNotifications.length === 0 ? (
                        <p className="p-4 text-xs text-ink-soft">
                          Aucune notification active pour l&apos;instant.
                        </p>
                      ) : (
                        allNotifications.map((item) => {
                          const isAlert =
                            item.kind === "weather_alert" ||
                            item.severity === "vigilance" ||
                            item.severity === "alerte";

                          return (
                            <div
                              key={item.id}
                              className={`rounded-control p-3 transition shadow-xs ${
                                isAlert
                                  ? "bg-amber-tint/70 border border-amber/35"
                                  : "bg-primary-tint/35 border border-primary/20"
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span
                                    className={`w-7 h-7 rounded-control flex items-center justify-center shrink-0 ${
                                      isAlert
                                        ? "bg-amber text-white"
                                        : "bg-primary text-white"
                                    }`}
                                  >
                                    {getBriqueIcon(item.source_brique)}
                                  </span>
                                  <div className="min-w-0">
                                    <p className="text-xs sm:text-small font-display font-extrabold text-ink truncate">
                                      {item.title}
                                    </p>
                                    <div className="flex items-center gap-1.5 mt-0.5">
                                      <span className="text-[10px] font-display font-bold uppercase text-ink-soft">
                                        {item.source_brique}
                                      </span>
                                      {typeof item.items_count === "number" && (
                                        <span className="rounded-full bg-surface px-2 py-0.5 text-[10px] font-display font-bold text-primary shadow-xs tabular-nums">
                                          {item.items_count} occurrence
                                          {item.items_count > 1 ? "s" : ""}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </div>

                                <button
                                  type="button"
                                  onClick={() =>
                                    handleDismissNotification(item.id)
                                  }
                                  aria-label={`Masquer ${item.title}`}
                                  className={`p-1 rounded text-ink-soft hover:text-ink cursor-pointer shrink-0 ${focusClass}`}
                                >
                                  <X className="w-3.5 h-3.5" aria-hidden />
                                </button>
                              </div>

                              <p className="text-xs text-ink-soft mt-1.5 leading-snug">
                                {item.body}
                              </p>

                              {item.action_href && (
                                <div className="mt-2 flex items-center justify-end">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleTriggerNotification(item)
                                    }
                                    className={`min-h-8 inline-flex items-center gap-1 px-3 py-1 rounded-control bg-primary text-white text-xs font-display font-bold hover:brightness-110 transition cursor-pointer ${focusClass}`}
                                  >
                                    <span>{item.action_label || "Ouvrir"}</span>
                                    <ExternalLink
                                      className="w-3 h-3"
                                      aria-hidden
                                    />
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {searchOpen && (
            <form
              onSubmit={handleSearchSubmit}
              className="mt-2.5 flex items-center gap-2"
            >
              <div className="relative flex-1 flex items-center">
                <Compass
                  className="w-4 h-4 text-ink-soft absolute left-3.5 pointer-events-none"
                  aria-hidden
                />
                <input
                  ref={searchInputRef}
                  type="search"
                  value={searchValue}
                  onChange={(e) => setSearchValue(e.target.value)}
                  placeholder={searchPlaceholder}
                  aria-label={searchPlaceholder}
                  className={`w-full min-h-10 pl-10 pr-9 py-1.5 rounded-full bg-surface text-ink placeholder:text-ink-soft text-xs sm:text-small font-medium shadow-card ${focusClass}`}
                />
                {searchValue && (
                  <button
                    type="button"
                    onClick={() => setSearchValue("")}
                    aria-label="Effacer la recherche"
                    className={`p-1 rounded text-ink-soft hover:text-ink absolute right-2.5 cursor-pointer ${focusClass}`}
                  >
                    <X className="w-4 h-4" aria-hidden />
                  </button>
                )}
              </div>

              <button
                type="submit"
                className={`min-h-10 px-4 py-1.5 rounded-full bg-amber text-white text-xs sm:text-small font-display font-bold hover:brightness-105 transition cursor-pointer shrink-0 shadow-card ${focusClass}`}
              >
                Rechercher
              </button>
            </form>
          )}
        </div>
      </header>

      {/* Modale d'alerte ou de vigilance météo */}
      {activeWeatherModal && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="weather-alert-modal-title"
          aria-describedby="weather-alert-modal-desc"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
        >
          <div className="w-full max-w-md rounded-card bg-surface text-ink shadow-card overflow-hidden">
            <div className="flex items-start justify-between gap-3 bg-gradient-to-r from-amber to-[#EA580C] px-4 py-3.5 text-white">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/20">
                  <AlertTriangle className="h-5 w-5" aria-hidden />
                </span>
                <div className="min-w-0">
                  <p className="text-[11px] font-display font-bold uppercase tracking-wider text-white/90">
                    {activeWeatherModal.severity === "alerte"
                      ? "Conditions météo critiques"
                      : "Vigilance météo"}
                  </p>
                  <h2
                    id="weather-alert-modal-title"
                    className="font-display text-base font-extrabold leading-tight"
                  >
                    {activeWeatherModal.title}
                  </h2>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleDismissWeatherModal(activeWeatherModal.id)}
                aria-label="Fermer l'alerte météo"
                className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-control text-white/90 hover:bg-white/20 hover:text-white cursor-pointer ${focusClass}`}
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <p
                id="weather-alert-modal-desc"
                className="text-small leading-relaxed text-ink"
              >
                {activeWeatherModal.body}
              </p>

              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() =>
                    handleDismissWeatherModal(activeWeatherModal.id)
                  }
                  className={`min-h-10 rounded-control bg-sable px-4 text-small font-display font-bold text-ink hover:bg-line/40 transition cursor-pointer ${focusClass}`}
                >
                  Compris
                </button>
                <button
                  type="button"
                  onClick={() => {
                    handleDismissWeatherModal(activeWeatherModal.id);
                    window.location.href = withBasePath(
                      activeWeatherModal.action_href || "/meteo/"
                    );
                  }}
                  className={`min-h-10 inline-flex items-center gap-1.5 rounded-control bg-primary px-4 text-small font-display font-bold text-white hover:brightness-110 transition cursor-pointer shadow-xs ${focusClass}`}
                >
                  <span>{activeWeatherModal.action_label || "Voir la météo"}</span>
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
