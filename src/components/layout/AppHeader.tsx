"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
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
const GEO_API_BASE = "https://geo.api.gouv.fr";
const MIN_MOVE_DISTANCE_KM = 0.35; // Rafraîchit au-delà de ~350 m
const GEO_WATCH_DEBOUNCE_MS = 2500;
const WEATHER_REFRESH_MS = 15 * 60 * 1000; // 15 min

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

  if (gusts >= 70) {
    severity = "alerte";
    reasons.push(`très fortes rafales (${gusts} km/h)`);
  } else if (gusts >= 50 || wind >= 35) {
    severity = "vigilance";
    reasons.push(`rafales soutenues (${gusts} km/h, vent moyen ${wind} km/h)`);
  }

  // Codes WMO : orages / pluie verglaçante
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

  const todayKey = new Date().toISOString().slice(0, 10);
  const communeSlug = commune
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");
  const nowIso = new Date().toISOString();

  return {
    id: `local-weather-${severity}-${todayKey}-${communeSlug}`,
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

  // Suivi continu uniquement quand la géolocalisation est activée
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
    } catch {
      // Ignorer
    }
  }, []);

  // Chargement des notifications depuis Supabase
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

  // Détection locale des fortes rafales / mauvaises conditions météo autour de la position active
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

    
