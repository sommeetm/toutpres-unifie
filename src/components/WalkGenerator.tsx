"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Accessibility,
  Bike,
  Check,
  Compass,
  Clock,
  Download,
  Footprints,
  Gauge,
  Lightbulb,
  LocateFixed,
  MapPin,
  RefreshCw,
  Navigation,
  Route,
  Share2,
  Waves,
  X,
} from "lucide-react";
import { useLocalisation } from "@/lib/useLocalisation";
import type {
  AccessibilitePmr,
  LieuOuBalade,
  ModePratique,
} from "@/types/balade";

export interface RouteLegDetail {
  id: string;
  label: string;
  fromLabel: string;
  toLabel: string;
  distanceKm: number;
  durationMinutes: number;
  kind: "approach" | "stop" | "circuit" | "return";
  isCircuitDistance?: boolean;
  traceApproximatif?: boolean;
  toLat?: number;
  toLon?: number;
}

export type DifficultyLevelId = "all" | "facile" | "modere" | "soutenu";

export interface WalkIdea {
  id: string;
  mode: ModePratique;
  title: string;
  startLabel: string;
  distanceKm: number;
  durationMinutes: number;
  difficultyId: Exclude<DifficultyLevelId, "all">;
  difficultyLabel: string;
  elevationGainM: number | null;
  difficultyReason: string;
  loopType: "Boucle" | "Aller-retour";
  ambiance: string;
  summary: string;
  stops: LieuOuBalade[];
  legs: RouteLegDetail[];
  mapsUrl: string;
  gpxUrl?: string;
  startLat: number | null;
  startLon: number | null;
  notes?: string[];
}

interface WalkGeneratorProps {
  items?: LieuOuBalade[];
  communes?: string[];
  defaultCommune?: string;
  dataUrl?: string;
}

interface DepartSuggestion {
  label: string;
  lat: number;
  lon: number;
  source: "commune" | "adresse" | "gps";
}

interface AdresseFeature {
  geometry: {
    coordinates: [number, number]; // [lon, lat]
  };
  properties: {
    label: string;
    name?: string;
    city?: string;
    postcode?: string;
    type?: string;
  };
}

function parseGpsInput(raw: string): { lat: number; lon: number } | null {
  const cleaned = raw.trim().replace(/\s+/g, " ");
  const match = cleaned.match(
    /^(-?\d{1,2}(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:[.,]\d+)?)$/
  );
  if (!match) return null;

  const lat = Number(match[1].replace(",", "."));
  const lon = Number(match[2].replace(",", "."));

  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  ) {
    return null;
  }

  return { lat, lon };
}

type BaladeJsonExtension = LieuOuBalade & {
  id?: string;
  titre?: string;
  title?: string;
  name?: string;
  type?: string;
  distance_km?: number;
  distanceKm?: number | null;
  distance?: number | string;
  longueur?: number | string;
  denivelePositifM?: number | null;
  deniveleNegatifM?: number | null;
  dplus?: number | null;
  elevationGainM?: number | null;
  denivele_positif?: number | null;
  difficulte?: Exclude<DifficultyLevelId, "all"> | string | null;
  pmr?: AccessibilitePmr;
  pmrNote?: string;
  gpx?: string;
  image?: string;
  traceApproximatif?: boolean;
  source?: string;
};

type DurationPresetId =
  | "30"
  | "60"
  | "90"
  | "120"
  | "180"
  | "half_day"
  | "full_day";
type RadiusPresetId = "any" | "r1" | "r2" | "r3" | "r4" | "r5";
type LevelId = Exclude<DifficultyLevelId, "all">;

interface DurationPresetOption {
  id: DurationPresetId;
  label: string;
  shortLabel: string;
  minMinutes: number;
  maxMinutes: number;
  maxStops: number;
}

interface RadiusPresetOption {
  id: RadiusPresetId;
  label: string;
  shortLabel: string;
  maxRadiusKm: number;
}

interface DifficultyPresetOption {
  id: DifficultyLevelId;
  label: string;
  shortLabel: string;
  hint: string;
}

const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/$/, "");

function withBasePath(url: string): string {
  if (!url) return url;
  if (/^https?:\/\//i.test(url)) return url;
  if (BASE_PATH && (url === BASE_PATH || url.startsWith(`${BASE_PATH}/`))) {
    return url;
  }
  const clean = url.startsWith("/") ? url : `/${url}`;
  return `${BASE_PATH}${clean}`;
}

const DEFAULT_DATA_URL = withBasePath("/data/balades-patrimoine-territoire.json");

const MODE_CFG: Record<
  ModePratique,
  { paceKmh: number; sinuosity: number; maxKm: number }
> = {
  pedestre: { paceKmh: 4.0, sinuosity: 1.25, maxKm: 25 },
  velo: { paceKmh: 20.0, sinuosity: 1.2, maxKm: 100 },
  eau: { paceKmh: 4.5, sinuosity: 1.25, maxKm: 30 },
};

const MAX_PEDESTRIAN_LEG_KM = 3.5;
const MAX_PEDESTRIAN_UNTRACKED_KM = 9.0;
const PEDESTRIAN_CAR_OR_BIKE_ADVICE_KM = 4.5;

const MIN_STOP_SPACING_KM = 0.15;
const ATTEMPTS = 70;
const SAMPLE_SIZE = 140;

const DIFFICULTY_PRESETS: readonly DifficultyPresetOption[] = [
  {
    id: "all",
    label: "Tous niveaux",
    shortLabel: "Tous",
    hint: "Critère indépendant : n'impose pas de filtre sur le niveau.",
  },
  {
    id: "facile",
    label: "Facile",
    shortLabel: "Facile",
    hint: "Dénivelé positif (D+) faible et distance courte.",
  },
  {
    id: "modere",
    label: "Modéré",
    shortLabel: "Modéré",
    hint: "Dénivelé positif (D+) intermédiaire ou distance moyenne.",
  },
  {
    id: "soutenu",
    label: "Soutenu",
    shortLabel: "Soutenu",
    hint: "Dénivelé positif (D+) marqué ou distance longue.",
  },
];

const DURATION_PRESETS: readonly DurationPresetOption[] = [
  { id: "30", label: "~30 min", shortLabel: "30 min", minMinutes: 20, maxMinutes: 40, maxStops: 2 },
  { id: "60", label: "~1 h", shortLabel: "1 h", minMinutes: 45, maxMinutes: 75, maxStops: 3 },
  { id: "90", label: "~1 h 30", shortLabel: "1 h 30", minMinutes: 75, maxMinutes: 110, maxStops: 4 },
  { id: "120", label: "~2 h+", shortLabel: "2 h", minMinutes: 105, maxMinutes: 210, maxStops: 5 },
  { id: "180", label: "~3 h+", shortLabel: "3 h", minMinutes: 160, maxMinutes: 300, maxStops: 6 },
  { id: "half_day", label: "1/2 journée", shortLabel: "1/2 j.", minMinutes: 180, maxMinutes: 300, maxStops: 6 },
  { id: "full_day", label: "1 journée", shortLabel: "1 j.", minMinutes: 300, maxMinutes: 540, maxStops: 8 },
];

const RADIUS_PRESETS: Record<ModePratique, readonly RadiusPresetOption[]> = {
  pedestre: [
    { id: "any", label: "Partout", shortLabel: "Libre", maxRadiusKm: Infinity },
    { id: "r1", label: "≤ 2 km à la ronde", shortLabel: "≤ 2 km", maxRadiusKm: 2 },
    { id: "r2", label: "≤ 5 km à la ronde", shortLabel: "≤ 5 km", maxRadiusKm: 5 },
    { id: "r3", label: "≤ 10 km à la ronde", shortLabel: "≤ 10 km", maxRadiusKm: 10 },
    { id: "r4", label: "≤ 15 km à la ronde", shortLabel: "≤ 15 km", maxRadiusKm: 15 },
    { id: "r5", label: "≤ 25 km à la ronde", shortLabel: "≤ 25 km", maxRadiusKm: 25 },
  ],
  velo: [
    { id: "any", label: "Partout", shortLabel: "Libre", maxRadiusKm: Infinity },
    { id: "r1", label: "≤ 5 km à la ronde", shortLabel: "≤ 5 km", maxRadiusKm: 5 },
    { id: "r2", label: "≤ 10 km à la ronde", shortLabel: "≤ 10 km", maxRadiusKm: 10 },
    { id: "r3", label: "≤ 20 km à la ronde", shortLabel: "≤ 20 km", maxRadiusKm: 20 },
    { id: "r4", label: "≤ 35 km à la ronde", shortLabel: "≤ 35 km", maxRadiusKm: 35 },
    { id: "r5", label: "≤ 50 km à la ronde", shortLabel: "≤ 50 km", maxRadiusKm: 50 },
  ],
  eau: [
    { id: "any", label: "Partout", shortLabel: "Libre", maxRadiusKm: Infinity },
    { id: "r1", label: "≤ 3 km à la ronde", shortLabel: "≤ 3 km", maxRadiusKm: 3 },
    { id: "r2", label: "≤ 6 km à la ronde", shortLabel: "≤ 6 km", maxRadiusKm: 6 },
    { id: "r3", label: "≤ 12 km à la ronde", shortLabel: "≤ 12 km", maxRadiusKm: 12 },
    { id: "r4", label: "≤ 20 km à la ronde", shortLabel: "≤ 20 km", maxRadiusKm: 20 },
    { id: "r5", label: "≤ 30 km à la ronde", shortLabel: "≤ 30 km", maxRadiusKm: 30 },
  ],
};

const AMBIANCES = [
  {
    id: "all",
    label: "Tout mélanger",
    keywords: [] as string[],
    excludeCategoryKeywords: [] as string[],
    hint: "Un condensé équilibré entre balades, nature et patrimoine.",
  },
  {
    id: "nature",
    label: "Nature & belvédères",
    keywords: [
      "nature",
      "belvédère",
      "belvedere",
      "marais",
      "étang",
      "etang",
      "réserve",
      "reserve",
      "forêt",
      "foret",
      "baie",
      "hortillonnages",
      "parc",
      "bois",
      "vallée",
      "vallee",
      "panorama",
      "point de vue",
    ],
    excludeCategoryKeywords: [
      "chateau",
      "abbaye",
      "monument",
      "eglise",
      "musee",
      "unesco",
      "couvent",
      "cathedrale",
    ],
    hint: "Chemins au vert, points de vue et zones naturelles.",
  },
  {
    id: "patrimoine",
    label: "Patrimoine & villages",
    keywords: [
      "patrimoine",
      "château",
      "chateau",
      "abbaye",
      "église",
      "eglise",
      "monument",
      "musée",
      "musee",
      "moulin",
      "curiosité",
      "unesco",
      "beffroi",
      "couvent",
      "cathédrale",
      "cathedrale",
      "citadelle",
    ],
    excludeCategoryKeywords: [] as string[],
    hint: "Découverte culturelle entre monuments et petits trésors locaux.",
  },
  {
    id: "itineraire",
    label: "Sentiers & voies vertes",
    keywords: [
      "sentier",
      "randonnée",
      "randonnee",
      "balade",
      "voie verte",
      "véloroute",
      "veloroute",
      "pédestre",
      "cyclable",
      "circuit",
      "boucle",
    ],
    excludeCategoryKeywords: [
      "chateau",
      "abbaye",
      "monument",
      "eglise",
      "musee",
      "unesco",
    ],
    hint: "Un parcours fluide sur les itinéraires balisés du coin.",
  },
] as const;

type Ambiance = (typeof AMBIANCES)[number];

function extractJsonItems(payload: unknown): LieuOuBalade[] {
  if (Array.isArray(payload)) {
    return payload as LieuOuBalade[];
  }
  if (
    payload !== null &&
    typeof payload === "object" &&
    Array.isArray((payload as { items?: unknown }).items)
  ) {
    return (payload as { items: LieuOuBalade[] }).items;
  }
  return [];
}

function haversineKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function normalizeStr(s: string): string {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

const r1 = (x: number) => Math.round(x * 10) / 10;

function fmtKm(km: number): string {
  return km.toLocaleString("fr-FR", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
}

function fmtMin(minutes: number): string {
  if (minutes < 1) return "< 1 min";
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h` : `${h} h ${String(m).padStart(2, "0")}`;
}

function formatDurationLabel(minutes: number): string {
  return `~${fmtMin(minutes)}`;
}

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function getRawItemTitle(item: LieuOuBalade): string {
  const ext = item as BaladeJsonExtension;
  return String(ext.titre || ext.title || ext.name || "Lieu à découvrir").trim();
}

function isVagueStopLabel(title: string, category?: string): boolean {
  const normTitle = normalizeStr(title);
  const normCat = normalizeStr(category || "");
  if (
    /^(quartier|gare|halte|chemin|route|rue|avenue|impasse|voie|lotissement|secteur|zone)\b/.test(
      normTitle
    )
  ) {
    return true;
  }
  if (
    /(quartier|gare|voie|chemin|rue|suburb|neighbourhood)/.test(normCat) &&
    !/sentier|randonnee|voie verte|veloroute|boucle/.test(normCat)
  ) {
    return true;
  }
  const words = normTitle.split(/[\s-]+/).filter(Boolean);
  if (
    words.length <= 2 &&
    !/abbaye|eglise|cathedrale|chateau|musee|parc|bois|foret|baie|moulin|beffroi|citadelle|fort|pont|lac|etang|marais|jardin|chapelle/.test(
      normTitle
    ) &&
    !normCat
  ) {
    return true;
  }
  return false;
}

function formatDisplayStopLabel(item: LieuOuBalade): string {
  const rawTitle = getRawItemTitle(item);
  const cat = String(item.categorie || "").trim();
  const commune = String(item.commune || "").trim();
  const normTitle = normalizeStr(rawTitle);
  const normCat = normalizeStr(cat);

  if (normCat && !normTitle.includes(normCat) && isVagueStopLabel(rawTitle, cat)) {
    return `${cat} — ${rawTitle}`;
  }
  if (isVagueStopLabel(rawTitle, cat) && commune) {
    return `${rawTitle} (${commune})`;
  }
  return rawTitle;
}

function getStopSubtitle(leg: RouteLegDetail): string {
  if (leg.kind === "circuit") {
    return `Boucle de la fiche${
      leg.traceApproximatif ? " • tracé indicatif" : ""
    }`;
  }
  if (leg.kind === "return") return "Retour au point de départ";
  if (leg.kind === "approach") return "Trajet d'approche depuis le départ";
  return "Étape intermédiaire";
}

function escapeXml(str: string): string {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function extractMeasuredElevationGainM(item: LieuOuBalade): number | null {
  const ext = item as BaladeJsonExtension;
  const candidates = [
    ext.denivelePositifM,
    ext.dplus,
    ext.elevationGainM,
    ext.denivele_positif,
  ];
  for (const val of candidates) {
    if (typeof val === "number" && Number.isFinite(val) && val >= 0) {
      const rounded = Math.round(val);
      if (rounded > 3500) return null;
      return rounded;
    }
  }
  return null;
}

function extractCircuitDistanceKm(item: LieuOuBalade): number | null {
  const ext = item as BaladeJsonExtension;
  if (
    typeof ext.distanceKm === "number" &&
    Number.isFinite(ext.distanceKm) &&
    ext.distanceKm > 0
  ) {
    return ext.distanceKm;
  }
  if (
    typeof ext.distance_km === "number" &&
    Number.isFinite(ext.distance_km) &&
    ext.distance_km > 0
  ) {
    return ext.distance_km;
  }
  if (
    typeof ext.distance === "number" &&
    Number.isFinite(ext.distance) &&
    ext.distance > 0
  ) {
    return ext.distance;
  }

  const rawText = `${ext.distance || ""} ${ext.longueur || ""} ${getRawItemTitle(
    item
  )} ${item.description || ""}`;
  const match = rawText.match(/(\d+(?:[.,]\d+)?)\s*km\b/i);
  if (match) {
    const parsed = parseFloat(match[1].replace(",", "."));
    if (!Number.isNaN(parsed) && parsed > 0 && parsed < 250) {
      return parsed;
    }
  }
  return null;
}

function isPrebuiltCircuit(item: LieuOuBalade): boolean {
  const ext = item as BaladeJsonExtension;
  if (ext.type === "balade") {
    return true;
  }
  if (typeof ext.gpx === "string" && ext.gpx.trim().length > 0) {
    return true;
  }
  const cat = normalizeStr(item.categorie || "");
  return (
    cat.includes("itineraire") ||
    cat.includes("sentier") ||
    cat.includes("randonnee") ||
    cat.includes("voie verte") ||
    cat.includes("veloroute") ||
    cat.includes("boucle")
  );
}

function isLoopOrRouteLeg(leg: RouteLegDetail): boolean {
  return (
    leg.kind === "circuit" ||
    Boolean(leg.isCircuitDistance) ||
    /boucle|itineraire|sentier|voie verte|veloroute|randonnee/i.test(
      normalizeStr(`${leg.label} ${leg.fromLabel} ${leg.toLabel}`)
    )
  );
}

function getEffectiveModes(item: LieuOuBalade): ModePratique[] {
  const ext = item as BaladeJsonExtension;
  if (ext.type === "patrimoine") {
    return ["pedestre", "velo"];
  }
  const cat = normalizeStr(item.categorie || "");
  if (
    item.pratique === "autre" ||
    cat.includes("nautique") ||
    cat.includes("sur l'eau") ||
    cat.includes("canoë") ||
    cat.includes("canoe") ||
    cat.includes("kayak")
  ) {
    return ["eau"];
  }
  if (Array.isArray(item.modes) && item.modes.length > 0) {
    return item.modes;
  }
  if (item.pratique === "mixte") return ["pedestre", "velo"];
  if (item.pratique === "velo") return ["velo"];
  return ["pedestre"];
}

interface Candidate {
  item: LieuOuBalade;
  uid: string;
  title: string;
  lat: number;
  lon: number;
  loopKm: number;
  dplus: number | null;
  ficheLevel: LevelId | null;
  isPmr: boolean;
  isCircuit: boolean;
  isPatrimoine: boolean;
  isVague: boolean;
  modes: ModePratique[];
  normCat: string;
  normTitleAndCat: string;
  normFullText: string;
}

function buildCandidates(items: LieuOuBalade[]): Candidate[] {
  const out: Candidate[] = [];
  for (const it of items) {
    if (
      typeof it.lat !== "number" ||
      typeof it.lon !== "number" ||
      !Number.isFinite(it.lat) ||
      !Number.isFinite(it.lon)
    ) {
      continue;
    }
    const ext = it as BaladeJsonExtension;
    const rawTitle = getRawItemTitle(it);
    const title = formatDisplayStopLabel(it);
    const isCircuit = isPrebuiltCircuit(it);
    const dist = extractCircuitDistanceKm(it);
    const rawDiff = normalizeStr(String(ext.difficulte || ""));

    const rawDist =
      typeof ext.distanceKm === "number" &&
      Number.isFinite(ext.distanceKm) &&
      ext.distanceKm > 0
        ? ext.distanceKm
        : typeof ext.distance_km === "number" &&
          Number.isFinite(ext.distance_km) &&
          ext.distance_km > 0
        ? ext.distance_km
        : dist;

    const effectiveLoopKm =
      rawDist !== null &&
      rawDist > 0 &&
      rawDist <= MODE_CFG.velo.maxKm &&
      (ext.type === "balade" || isCircuit)
        ? rawDist
        : 0;

    out.push({
      item: it,
      uid: `${ext.id ?? rawTitle}@${it.lat.toFixed(5)},${it.lon.toFixed(5)}`,
      title,
      lat: it.lat,
      lon: it.lon,
      loopKm: effectiveLoopKm,
      dplus: extractMeasuredElevationGainM(it),
      ficheLevel:
        rawDiff === "facile" || rawDiff === "modere" || rawDiff === "soutenu"
          ? rawDiff
          : null,
      isPmr: ext.pmr === "yes" || ext.pmr === "limited",
      isCircuit,
      isPatrimoine: ext.type === "patrimoine",
      isVague: !isCircuit && isVagueStopLabel(rawTitle, it.categorie),
      modes: getEffectiveModes(it),
      normCat: normalizeStr(it.categorie || ""),
      normTitleAndCat: normalizeStr(`${it.categorie || ""} ${title}`),
      normFullText: normalizeStr(
        `${it.categorie || ""} ${title} ${it.description || ""}`
      ),
    });
  }
  return out;
}

function modeAllows(
  c: Candidate,
  mode: ModePratique,
  includeExistingLoops: boolean
): boolean {
  if (c.modes.includes(mode)) return true;
  if (
    includeExistingLoops &&
    mode === "velo" &&
    c.isCircuit &&
    c.modes.includes("pedestre") &&
    !c.modes.includes("eau")
  ) {
    return true;
  }
  return false;
}

function matchesAmbiance(c: Candidate, amb: Ambiance): boolean {
  if (amb.keywords.length === 0) return true;
  const excluded = amb.excludeCategoryKeywords.some((ex) =>
    c.normCat.includes(normalizeStr(ex))
  );
  if (excluded) return false;
  return amb.keywords.some((kw) => {
    const nk = normalizeStr(kw);
    return c.normTitleAndCat.includes(nk) || c.normFullText.includes(nk);
  });
}

const LEVELS: readonly LevelId[] = ["facile", "modere", "soutenu"];
const levelLabel = (id: LevelId) =>
  id === "facile" ? "Facile" : id === "modere" ? "Modéré" : "Soutenu";

function rankByKm(km: number, mode: ModePratique): number {
  if (mode === "velo") return km >= 40 ? 2 : km >= 18 ? 1 : 0;
  if (mode === "eau") return km >= 18 ? 2 : km >= 8 ? 1 : 0;
  return km >= 12 ? 2 : km >= 5 ? 1 : 0;
}

function rankByDplus(dplus: number, mode: ModePratique): number {
  if (mode === "velo") return dplus >= 550 ? 2 : dplus >= 200 ? 1 : 0;
  return dplus >= 350 ? 2 : dplus >= 120 ? 1 : 0;
}

function evaluateRouteDifficulty(params: {
  mode: ModePratique;
  stops: Candidate[];
  totalDistanceKm: number;
}): {
  difficultyId: LevelId;
  difficultyLabel: string;
  elevationGainM: number | null;
  difficultyReason: string;
} {
  const { mode, stops, totalDistanceKm } = params;

  const loops = stops.filter((s) => s.loopKm > 0 || s.isCircuit);
  const measured = loops.filter((s) => s.dplus !== null);
  const elevationGainM =
    measured.length > 0
      ? Math.min(
          2500,
          Math.round(measured.reduce((sum, s) => sum + (s.dplus ?? 0), 0))
        )
      : null;

  const kmRank = rankByKm(totalDistanceKm, mode);
  const dRank = elevationGainM !== null ? rankByDplus(elevationGainM, mode) : 0;
  const ficheRank = Math.max(
    0,
    ...loops
      .filter((s) => s.dplus === null && s.ficheLevel !== null)
      .map((s) => LEVELS.indexOf(s.ficheLevel as LevelId))
  );

  const rank = Math.max(kmRank, dRank, ficheRank);
  const difficultyId = LEVELS[rank];
  const label = levelLabel(difficultyId);

  let driver = "";
  if (rank > 0) {
    if (dRank === rank && elevationGainM !== null) driver = "lié au dénivelé";
    else if (kmRank === rank) driver = "lié à la distance totale";
    else driver = "d'après la difficulté indiquée sur la fiche";
  }

  const facts = [
    elevationGainM !== null
      ? `D+ mesuré : +${elevationGainM} m (boucles balisées)`
      : "D+ non mesuré",
    `distance totale : ${fmtKm(totalDistanceKm)} km`,
  ].join(" • ");

  return {
    difficultyId,
    difficultyLabel: label,
    elevationGainM,
    difficultyReason: `Niveau ${label.toLowerCase()}${
      driver ? ` ${driver}` : ""
    } — ${facts}.`,
  };
}

interface StartPoint {
  lat: number;
  lon: number;
  label: string;
}

function legDistanceKm(
  aLat: number,
  aLon: number,
  bLat: number,
  bLon: number,
  mode: ModePratique
): number {
  return haversineKm(aLat, aLon, bLat, bLon) * MODE_CFG[mode].sinuosity;
}

function isPedestrianLegSafe(
  km: number,
  mode: ModePratique,
  hasCircuit: boolean
): boolean {
  if (mode !== "pedestre" || hasCircuit) return true;
  return km <= MAX_PEDESTRIAN_LEG_KM;
}

function tourKm(
  start: StartPoint,
  stops: Candidate[],
  mode: ModePratique
): number {
  let km = 0;
  let pLat = start.lat;
  let pLon = start.lon;
  for (const s of stops) {
    km += legDistanceKm(pLat, pLon, s.lat, s.lon, mode) + s.loopKm;
    pLat = s.lat;
    pLon = s.lon;
  }
  return km + legDistanceKm(pLat, pLon, start.lat, start.lon, mode);
}

function assembleLegs(
  start: StartPoint,
  stops: Candidate[],
  mode: ModePratique
): RouteLegDetail[] {
  const { paceKmh } = MODE_CFG[mode];
  const mk = (
    base: Omit<RouteLegDetail, "distanceKm" | "durationMinutes">,
    km: number
  ): RouteLegDetail => {
    const d = r1(km);
    return {
      ...base,
      distanceKm: d,
      durationMinutes: Math.round((d / paceKmh) * 60),
    };
  };

  const legs: RouteLegDetail[] = [];
  let pLat = start.lat;
  let pLon = start.lon;
  let pLabel = start.label;

  stops.forEach((s, idx) => {
    legs.push(
      mk(
        {
          id: `leg-${idx}-${s.uid}`,
          label:
            idx === 0
              ? "Trajet vers l'étape 1"
              : `Tronçon vers l'étape ${idx + 1}`,
          fromLabel: pLabel,
          toLabel: s.title,
          kind: idx === 0 ? "approach" : "stop",
          toLat: s.lat,
          toLon: s.lon,
        },
        legDistanceKm(pLat, pLon, s.lat, s.lon, mode)
      )
    );
    if (s.loopKm > 0) {
      legs.push(
        mk(
          {
            id: `leg-circuit-${idx}-${s.uid}`,
            label: "Parcours de la boucle",
            fromLabel: s.title,
            toLabel: s.title,
            kind: "circuit",
            isCircuitDistance: true,
            traceApproximatif: Boolean(
              (s.item as BaladeJsonExtension).traceApproximatif
            ),
            toLat: s.lat,
            toLon: s.lon,
          },
          s.loopKm
        )
      );
    }
    pLat = s.lat;
    pLon = s.lon;
    pLabel = s.title;
  });

  legs.push(
    mk(
      {
        id: "leg-return",
        label: "Retour au point de départ",
        fromLabel: pLabel,
        toLabel: start.label,
        kind: "return",
        toLat: start.lat,
        toLon: start.lon,
      },
      legDistanceKm(pLat, pLon, start.lat, start.lon, mode)
    )
  );
  return legs;
}

function isRouteSafeForMode(
  start: StartPoint,
  stops: Candidate[],
  legs: RouteLegDetail[],
  mode: ModePratique
): boolean {
  if (mode !== "pedestre") return true;
  const hasCircuit = stops.some((s) => s.loopKm > 0 || s.isCircuit);
  if (hasCircuit) return true;

  const totalKm = legs.reduce((sum, l) => sum + l.distanceKm, 0);
  if (totalKm > MAX_PEDESTRIAN_UNTRACKED_KM) return false;

  const firstLeg = legDistanceKm(
    start.lat,
    start.lon,
    stops[0]?.lat ?? start.lat,
    stops[0]?.lon ?? start.lon,
    mode
  );
  if (!isPedestrianLegSafe(firstLeg, mode, false)) return false;

  for (let i = 1; i < stops.length; i++) {
    const seg = legDistanceKm(
      stops[i - 1].lat,
      stops[i - 1].lon,
      stops[i].lat,
      stops[i].lon,
      mode
    );
    if (!isPedestrianLegSafe(seg, mode, false)) return false;
  }

  const lastStop = stops[stops.length - 1];
  if (lastStop) {
    const ret = legDistanceKm(
      lastStop.lat,
      lastStop.lon,
      start.lat,
      start.lon,
      mode
    );
    if (!isPedestrianLegSafe(ret, mode, false)) return false;
  }

  return true;
}

function buildStops(params: {
  start: StartPoint;
  pool: Candidate[];
  mode: ModePratique;
  maxKm: number;
  targetKm: number;
  maxStops: number;
  maxRadiusKm?: number;
  includeExistingLoops: boolean;
  enforcePedestrianSafety?: boolean;
  rng: () => number;
}): Candidate[] | null {
  const {
    start,
    pool,
    mode,
    maxKm,
    targetKm,
    maxStops,
    maxRadiusKm,
    includeExistingLoops,
    enforcePedestrianSafety = true,
    rng,
  } = params;

  const withinRadius = (c: Candidate) =>
    !maxRadiusKm ||
    !Number.isFinite(maxRadiusKm) ||
    haversineKm(start.lat, start.lon, c.lat, c.lon) <= maxRadiusKm;

  const filteredPool = pool.filter(withinRadius);
  if (filteredPool.length === 0) return null;

  const preferredPool = filteredPool.filter((c) => !c.isVague);
  const effectivePool = preferredPool.length >= 2 ? preferredPool : filteredPool;

  const shuffleWithRng = (list: Candidate[]) => {
    const copy = [...list];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  };

  const circuits = includeExistingLoops
    ? shuffleWithRng(effectivePool.filter((c) => c.loopKm > 0 || c.isCircuit))
    : [];
  const patrimoineSpots = shuffleWithRng(
    effectivePool.filter(
      (c) => c.loopKm === 0 && !c.isCircuit && c.isPatrimoine
    )
  );
  const natureOrOtherSpots = shuffleWithRng(
    effectivePool.filter(
      (c) => c.loopKm === 0 && !c.isCircuit && !c.isPatrimoine
    )
  );

  const sample: Candidate[] = [];
  const bucketQueues = includeExistingLoops
    ? [circuits, patrimoineSpots, natureOrOtherSpots]
    : [patrimoineSpots, natureOrOtherSpots];

  let idx = 0;
  while (sample.length < SAMPLE_SIZE) {
    let added = false;
    for (const q of bucketQueues) {
      if (idx < q.length && sample.length < SAMPLE_SIZE) {
        sample.push(q[idx]);
        added = true;
      }
    }
    if (!added) break;
    idx += 1;
  }

  const allSeeds = sample.filter((c) => tourKm(start, [c], mode) <= maxKm);
  if (allSeeds.length === 0) return null;

  const circuitSeeds = includeExistingLoops
    ? allSeeds.filter((c) => c.loopKm > 0 || c.isCircuit)
    : [];
  const seedPool =
    circuitSeeds.length > 0 && rng() < 0.85 ? circuitSeeds : allSeeds;

  const stops: Candidate[] = [seedPool[Math.floor(rng() * seedPool.length)]];

  while (stops.length < maxStops && tourKm(start, stops, mode) < targetKm) {
    const options: { c: Candidate; pos: number; km: number; bonus: number }[] =
      [];
    for (const c of sample) {
      if (stops.includes(c)) continue;
      if (
        stops.some(
          (s) => haversineKm(s.lat, s.lon, c.lat, c.lon) < MIN_STOP_SPACING_KM
        )
      ) {
        continue;
      }
      let bestPos = 0;
      let bestKm = Infinity;
      for (let pos = 0; pos <= stops.length; pos++) {
        const trial = [...stops.slice(0, pos), c, ...stops.slice(pos)];
        if (
          enforcePedestrianSafety &&
          mode === "pedestre" &&
          !isRouteSafeForMode(start, trial, assembleLegs(start, trial, mode), mode)
        ) {
          continue;
        }
        const km = tourKm(start, trial, mode);
        if (km < bestKm) {
          bestKm = km;
          bestPos = pos;
        }
      }
      if (bestKm <= maxKm) {
        const circuitBonus =
          includeExistingLoops && (c.loopKm > 0 || c.isCircuit) ? -2.0 : 0;
        const vaguePenalty = c.isVague ? 4.0 : 0;
        options.push({
          c,
          pos: bestPos,
          km: bestKm,
          bonus: circuitBonus + vaguePenalty,
        });
      }
    }
    if (options.length === 0) break;
    options.sort((a, b) => a.km + a.bonus - (b.km + b.bonus));
    const top = options.slice(0, 5);
    const chosen = top[Math.floor(rng() * top.length)];
    stops.splice(chosen.pos, 0, chosen.c);
  }
  return stops;
}

function resolveStart(params: {
  origin: string;
  initialCommune: string;
  gps: { lat: number; lon: number } | null;
  portalCoords: { lat: number; lon: number; commune: string } | null;
  candidates: Candidate[];
}): StartPoint | null {
  const { origin, initialCommune, gps, portalCoords, candidates } = params;
  const label = origin.trim() || initialCommune || "Départ";

  if (gps) return { lat: gps.lat, lon: gps.lon, label };

  const cleanLabel = label.replace(/\(\s*\d{5}\s*\)/g, "").trim();
  const norm = normalizeStr(cleanLabel);
  if (!norm) return null;

  const byCommune = (pred: (c: string) => boolean) =>
    candidates.filter((c) =>
      pred(
        normalizeStr(
          (c.item.commune || "").replace(/\(\s*\d{5}\s*\)/g, "").trim()
        )
      )
    );

  let matching = byCommune((c) => c === norm);
  if (matching.length === 0) matching = byCommune((c) => c.includes(norm));
  if (matching.length > 0) {
    return {
      lat: matching.reduce((a, c) => a + c.lat, 0) / matching.length,
      lon: matching.reduce((a, c) => a + c.lon, 0) / matching.length,
      label,
    };
  }

  if (
    portalCoords &&
    normalizeStr(portalCoords.commune) === norm &&
    Number.isFinite(portalCoords.lat) &&
    Number.isFinite(portalCoords.lon)
  ) {
    return { lat: portalCoords.lat, lon: portalCoords.lon, label };
  }

  return null;
}

function buildMapsUrl(
  start: StartPoint,
  stops: Candidate[],
  mode: ModePratique
): string {
  const o = `${start.lat.toFixed(6)},${start.lon.toFixed(6)}`;
  const way = stops
    .slice(0, 9)
    .map((s) => `${s.lat.toFixed(6)},${s.lon.toFixed(6)}`)
    .join("%7C");
  const travelMode = mode === "velo" ? "bicycling" : "walking";
  return `https://www.google.com/maps/dir/?api=1&origin=${o}&destination=${o}${
    way ? `&waypoints=${way}` : ""
  }&travelmode=${travelMode}`;
}

function emptyIdea(params: {
  mode: ModePratique;
  start: StartPoint | null;
  ambianceLabel: string;
  notes: string[];
}): WalkIdea {
  const { mode, start, ambianceLabel, notes } = params;
  return {
    id: `walk-empty-${mode}`,
    mode,
    title: "Aucune balade pour ces critères",
    startLabel: start?.label ?? "",
    distanceKm: 0,
    durationMinutes: 0,
    difficultyId: "facile",
    difficultyLabel: "Facile",
    elevationGainM: null,
    difficultyReason: "",
    loopType: "Aller-retour",
    ambiance: ambianceLabel,
    summary: "",
    stops: [],
    legs: [],
    mapsUrl: "",
    startLat: start?.lat ?? null,
    startLon: start?.lon ?? null,
    notes,
  };
}

interface GenerateParams {
  candidates: Candidate[];
  mode: ModePratique;
  origin: string;
  initialCommune: string;
  gps: { lat: number; lon: number } | null;
  portalCoords: { lat: number; lon: number; commune: string } | null;
  durationId: DurationPresetId;
  radiusId: RadiusPresetId;
  difficultyId: DifficultyLevelId;
  ambianceId: Ambiance["id"];
  includeExistingLoops: boolean;
  pmrOnly: boolean;
  seed: number;
}

function generateIdea(p: GenerateParams): WalkIdea {
  const {
    candidates,
    mode,
    difficultyId,
    includeExistingLoops,
    pmrOnly,
    seed,
  } = p;
  const cfg = MODE_CFG[mode];
  const amb = AMBIANCES.find((a) => a.id === p.ambianceId) ?? AMBIANCES[0];
  const dur =
    DURATION_PRESETS.find((d) => d.id === p.durationId) ?? DURATION_PRESETS[1];
  const radiusPreset =
    RADIUS_PRESETS[mode].find((r) => r.id === p.radiusId) ??
    RADIUS_PRESETS[mode][0];
  const modeText =
    mode === "velo" ? "à vélo" : mode === "eau" ? "sur l'eau" : "à pied";
  const notes: string[] = [];

  const start = resolveStart({
    origin: p.origin,
    initialCommune: p.initialCommune,
    gps: p.gps,
    portalCoords: p.portalCoords,
    candidates,
  });
  if (!start) {
    return emptyIdea({
      mode,
      start: null,
      ambianceLabel: amb.label,
      notes: [
        "Départ introuvable : choisis une commune, une adresse, des coordonnées GPS ou utilise ta position.",
      ],
    });
  }

  const effectiveMaxKm =
    mode === "pedestre"
      ? Math.min(cfg.maxKm, MAX_PEDESTRIAN_UNTRACKED_KM + 6)
      : cfg.maxKm;

  const tMin = (dur.minMinutes / 60) * cfg.paceKmh;
  const tMax = Math.min((dur.maxMinutes / 60) * cfg.paceKmh, effectiveMaxKm);
  const win = { min: Math.min(tMin, tMax), max: Math.max(tMin, tMax) };
  const gap = (km: number) =>
    km < win.min ? win.min - km : km > win.max ? km - win.max : 0;

  const hasRadiusLimit = Number.isFinite(radiusPreset.maxRadiusKm);
  const modePoolAll = candidates.filter(
    (c) =>
      modeAllows(c, mode, includeExistingLoops) &&
      (includeExistingLoops || (!c.isCircuit && c.loopKm === 0))
  );
  const pmrPool = modePoolAll.filter((c) => c.isPmr);
  const modePool =
    pmrOnly && pmrPool.length > 0 ? pmrPool : modePoolAll;

  if (pmrOnly && pmrPool.length === 0) {
    notes.push(
      "Aucun lieu avec accès PMR signalé dans ce mode : critère PMR ignoré."
    );
  }

  const radiusPool = hasRadiusLimit
    ? modePool.filter(
        (c) =>
          haversineKm(start.lat, start.lon, c.lat, c.lon) <=
          radiusPreset.maxRadiusKm
      )
    : modePool;
  const basePool = radiusPool.filter(
    (c) => tourKm(start, [c], mode) <= Math.max(win.max, effectiveMaxKm)
  );
  const radiusKm = hasRadiusLimit
    ? radiusPreset.maxRadiusKm
    : Math.max(1, Math.round(win.max / (2 * cfg.sinuosity)));

  if (modePool.length === 0) {
    return emptyIdea({
      mode,
      start,
      ambianceLabel: amb.label,
      notes: [`Aucun lieu compatible ${modeText} dans le catalogue.`, ...notes],
    });
  }

  if (hasRadiusLimit && radiusPool.length === 0) {
    notes.push(
      `Aucun lieu ${modeText} trouvé dans un rayon de ${radiusPreset.maxRadiusKm} km à la ronde autour de ${start.label} : élargissement à l'ensemble du secteur.`
    );
  }

  const rng = mulberry32(
    hashString(
      `${mode}|${start.label}|${p.durationId}|${p.radiusId}|${difficultyId}|${p.ambianceId}|${includeExistingLoops}|${pmrOnly}`
    ) ^ Math.imul(seed + 1, 0x9e3779b1)
  );

  const attempt = (
    sourcePool: Candidate[],
    useLevel: boolean,
    useAmbiance: boolean,
    strictWindow: boolean,
    capMaxKm: number,
    maxRadKm?: number,
    enforcePedestrianSafety = true
  ) => {
    const pool = useAmbiance
      ? sourcePool.filter((c) => matchesAmbiance(c, amb))
      : sourcePool;
    if (pool.length === 0) return null;
    const target = strictWindow ? (win.min + win.max) / 2 : win.min;

    const found: {
      stops: Candidate[];
      km: number;
      legs: RouteLegDetail[];
      score: number;
    }[] = [];
    for (let i = 0; i < ATTEMPTS; i++) {
      const stops = buildStops({
        start,
        pool,
        mode,
        maxKm: capMaxKm,
        targetKm: target,
        maxStops: dur.maxStops,
        maxRadiusKm: maxRadKm,
        includeExistingLoops,
        enforcePedestrianSafety,
        rng,
      });
      if (!stops) continue;
      const legs = assembleLegs(start, stops, mode);
      if (
        enforcePedestrianSafety &&
        !isRouteSafeForMode(start, stops, legs, mode)
      ) {
        continue;
      }
      const km = r1(legs.reduce((s, l) => s + l.distanceKm, 0));
      const g = gap(km);
      if (strictWindow && g > 0.25) continue;
      if (useLevel && difficultyId !== "all") {
        const d = evaluateRouteDifficulty({
          mode,
          stops,
          totalDistanceKm: km,
        });
        if (d.difficultyId !== difficultyId) continue;
      }
      const circuitBonus =
        includeExistingLoops && stops.some((s) => s.loopKm > 0 || s.isCircuit)
          ? -2.0
          : 0;
      const vaguePenalty = stops.reduce((sum, s) => sum + (s.isVague ? 4.0 : 0), 0);
      found.push({
        stops,
        km,
        legs,
        score: g * 10 + Math.abs(km - target) + circuitBonus + vaguePenalty,
      });
    }
    if (found.length === 0) return null;
    found.sort((a, b) => a.score - b.score);
    const top = found.slice(0, 5);
    return top[Math.floor(rng() * top.length)];
  };

  const activeSearchPool =
    basePool.length > 0
      ? basePool
      : radiusPool.length > 0
      ? radiusPool
      : modePool;
  const activeMaxRad =
    hasRadiusLimit && radiusPool.length > 0
      ? radiusPreset.maxRadiusKm
      : undefined;

  const levelText =
    DIFFICULTY_PRESETS.find((d) => d.id === difficultyId)?.label ?? "";
  const steps: {
    pool: Candidate[];
    level: boolean;
    amb: boolean;
    strict: boolean;
    maxCap: number;
    maxRad?: number;
    safePedestrian: boolean;
    note: string | null;
  }[] = [
    {
      pool: activeSearchPool,
      level: true,
      amb: true,
      strict: true,
      maxCap: win.max,
      maxRad: activeMaxRad,
      safePedestrian: true,
      note: null,
    },
  ];

  if (difficultyId !== "all") {
    steps.push({
      pool: activeSearchPool,
      level: false,
      amb: true,
      strict: true,
      maxCap: win.max,
      maxRad: activeMaxRad,
      safePedestrian: true,
      note: `Aucun parcours « ${levelText} » dans ce secteur avec ces critères : le niveau n'a pas pu être respecté.`,
    });
  }
  if (p.ambianceId !== "all") {
    steps.push({
      pool: activeSearchPool,
      level: false,
      amb: false,
      strict: true,
      maxCap: win.max,
      maxRad: activeMaxRad,
      safePedestrian: true,
      note: `Pas assez de lieux « ${amb.label} » à proximité : l'ambiance n'a pas pu être respectée.`,
    });
  }
  steps.push({
    pool: activeSearchPool,
    level: false,
    amb: false,
    strict: false,
    maxCap: effectiveMaxKm,
    maxRad: activeMaxRad,
    safePedestrian: true,
    note: null,
  });

  if (mode === "pedestre") {
    steps.push({
      pool: modePool,
      level: false,
      amb: false,
      strict: false,
      maxCap: cfg.maxKm,
      maxRad: undefined,
      safePedestrian: false,
      note: null,
    });
  }

  let chosen: ReturnType<typeof attempt> = null;
  for (const s of steps) {
    if (s.pool.length === 0) continue;
    if (s.note) notes.push(s.note);
    chosen = attempt(
      s.pool,
      s.level,
      s.amb,
      s.strict,
      s.maxCap,
      s.maxRad,
      s.safePedestrian
    );
    if (chosen) {
      if (!s.strict) {
        if (chosen.km < win.min) {
          notes.push(
            `Peu de lieux proches adaptés (${activeSearchPool.length} dans un rayon d'environ ${radiusKm} km) : cette proposition est plus courte que « ${dur.label} ». Les distances sont réelles, sans rallonge artificielle.`
          );
        } else if (chosen.km > win.max) {
          notes.push(
            `Cette proposition dépasse un peu la durée demandée (« ${dur.label} »).`
          );
        }
      }
      break;
    }
  }

  if (!chosen) {
    return emptyIdea({
      mode,
      start,
      ambianceLabel: amb.label,
      notes: [
        ...notes,
        "Aucun parcours cohérent n'a pu être construit. Essaie un autre départ ou d'autres critères.",
      ],
    });
  }

  const { stops, legs } = chosen;
  const totalKm = r1(legs.reduce((s, l) => s + l.distanceKm, 0));
  const totalMin = legs.reduce((s, l) => s + l.durationMinutes, 0);
  const hasCircuitInStops = stops.some((s) => s.loopKm > 0 || s.isCircuit);

  if (
    mode === "pedestre" &&
    (!hasCircuitInStops || totalKm > PEDESTRIAN_CAR_OR_BIKE_ADVICE_KM)
  ) {
    notes.push(
      hasCircuitInStops
        ? `À pied, privilégie le vélo ou la voiture pour rejoindre le départ de la boucle/du sentier si l'approche est longue, afin d'éviter la marche sur routes fréquentées.`
        : `Aucune boucle ou sentier balisé n'est relié ici : pour préserver ta sécurité et éviter les liaisons routières à pied, privilégie le vélo ou la voiture entre les points éloignés et effectue la marche sur un sentier ou une boucle inscrite.`
    );
  }

  const diff = evaluateRouteDifficulty({
    mode,
    stops,
    totalDistanceKm: totalKm,
  });

  const singleCircuit = stops.length === 1 && stops[0].loopKm > 0;
  const loopType: "Boucle" | "Aller-retour" =
    stops.length === 1 && !singleCircuit ? "Aller-retour" : "Boucle";

  const first = stops[0].title;
  const second = stops[1]?.title ?? "";
  const extra = stops.length > 2 ? stops.length - 2 : 0;
  const prefix =
    mode === "velo"
      ? loopType === "Boucle"
        ? "Boucle vélo"
        : "Sortie vélo"
      : mode === "eau"
      ? loopType === "Boucle"
        ? "Boucle nautique"
        : "Sortie sur l'eau"
      : hasCircuitInStops
      ? "Boucle pédestre"
      : "Balade pédestre";
  const title = singleCircuit
    ? first
    : `${prefix} : ${first}${second ? ` & ${second}` : ""}${
        extra > 0 ? ` (+${extra} étape${extra > 1 ? "s" : ""})` : ""
      }`;

  const summary = singleCircuit
    ? `${first} — boucle balisée de ${fmtKm(
        stops[0].loopKm
      )} km, à rejoindre depuis ${start.label} : ${fmtKm(
        totalKm
      )} km au total, ${formatDurationLabel(
        totalMin
      )} de déplacement ${modeText}. ${amb.hint}`
    : `${prefix} au départ de ${start.label} : ${fmtKm(
        totalKm
      )} km, ${formatDurationLabel(totalMin)} de déplacement, ${
        stops.length
      } étape${stops.length > 1 ? "s" : ""}. ${amb.hint}`;

  const circuitStop = stops.find(
    (s) => typeof (s.item as BaladeJsonExtension).gpx === "string"
  );
  const gpxUrl = circuitStop
    ? (circuitStop.item as BaladeJsonExtension).gpx || undefined
    : undefined;

  return {
    id: `walk-${mode}-${start.label}-${p.durationId}-${p.radiusId}-${difficultyId}-${p.ambianceId}-${includeExistingLoops}-${pmrOnly}-${seed}`,
    mode,
    title,
    startLabel: start.label,
    distanceKm: totalKm,
    durationMinutes: totalMin,
    difficultyId: diff.difficultyId,
    difficultyLabel: diff.difficultyLabel,
    elevationGainM: diff.elevationGainM,
    difficultyReason: diff.difficultyReason,
    loopType,
    ambiance: amb.label,
    summary,
    stops: stops.map((s) => s.item),
    legs,
    mapsUrl: buildMapsUrl(start, stops, mode),
    gpxUrl,
    startLat: start.lat,
    startLon: start.lon,
    notes,
  };
}

function buildGpxXml(idea: WalkIdea): string {
  const points: Array<{ lat: number; lon: number; name: string }> = [];
  const hasStart =
    typeof idea.startLat === "number" && typeof idea.startLon === "number";

  if (hasStart) {
    points.push({
      lat: idea.startLat as number,
      lon: idea.startLon as number,
      name: `Départ : ${idea.startLabel}`,
    });
  }
  idea.stops.forEach((stop, idx) => {
    points.push({
      lat: stop.lat,
      lon: stop.lon,
      name: `Étape ${idx + 1} : ${formatDisplayStopLabel(stop)}`,
    });
  });
  const wptList = [...points];
  if (hasStart) {
    points.push({
      lat: idea.startLat as number,
      lon: idea.startLon as number,
      name: `Retour : ${idea.startLabel}`,
    });
  }

  const wpts = wptList
    .map(
      (pt) =>
        `  <wpt lat="${pt.lat.toFixed(6)}" lon="${pt.lon.toFixed(
          6
        )}"><name>${escapeXml(pt.name)}</name></wpt>`
    )
    .join("\n");
  const rtepts = points
    .map(
      (pt) =>
        `    <rtept lat="${pt.lat.toFixed(6)}" lon="${pt.lon.toFixed(
          6
        )}"><name>${escapeXml(pt.name)}</name></rtept>`
    )
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Tout pres - WalkGenerator" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${escapeXml(idea.title)}</name>
    <desc>${escapeXml(idea.summary)}</desc>
  </metadata>
${wpts}
  <rte>
    <name>${escapeXml(idea.title)}</name>
    <type>${
      idea.mode === "velo"
        ? "cycling"
        : idea.mode === "eau"
        ? "paddling"
        : "walking"
    }</type>
${rtepts}
  </rte>
</gpx>`;
}

function triggerGpxDownload(xmlContent: string, filename: string) {
  const blob = new Blob([xmlContent], {
    type: "application/gpx+xml;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function WalkGenerator({
  items: propItems,
  defaultCommune = "",
  dataUrl = DEFAULT_DATA_URL,
}: WalkGeneratorProps) {
  const { localisation } = useLocalisation();
  const [fetchedItems, setFetchedItems] = useState<LieuOuBalade[]>([]);
  const [dataLoading, setDataLoading] = useState<boolean>(false);
  const [dataError, setDataError] = useState<string | null>(null);

  useEffect(() => {
    if (Array.isArray(propItems) && propItems.length > 0) {
      return;
    }

    const controller = new AbortController();

    async function loadJsonData() {
      try {
        setDataLoading(true);
        setDataError(null);
        const resolvedUrl = withBasePath(dataUrl);
        const response = await fetch(resolvedUrl, { signal: controller.signal });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const payload: unknown = await response.json();
        setFetchedItems(extractJsonItems(payload));
      } catch (err) {
        if ((err as Error).name !== "AbortError") {
          setDataError(
            (err as Error).message || "Erreur de chargement du JSON"
          );
        }
      } finally {
        setDataLoading(false);
      }
    }

    loadJsonData();
    return () => controller.abort();
  }, [propItems, dataUrl]);

  const items = useMemo(() => {
    if (Array.isArray(propItems) && propItems.length > 0) {
      return propItems;
    }
    return fetchedItems;
  }, [propItems, fetchedItems]);

  const candidates = useMemo(() => buildCandidates(items), [items]);
  const pmrCount = useMemo(
    () => candidates.filter((c) => c.isPmr).length,
    [candidates]
  );

  const initialCommune = useMemo(() => {
    if (localisation?.commune) return localisation.commune.trim();
    if (defaultCommune) return defaultCommune;
    return "";
  }, [localisation, defaultCommune]);

  const portalCoords = useMemo(() => {
    if (
      localisation?.commune &&
      typeof localisation.lat === "number" &&
      typeof localisation.lon === "number"
    ) {
      return {
        commune: localisation.commune.trim(),
        lat: localisation.lat,
        lon: localisation.lon,
      };
    }
    return null;
  }, [localisation]);

  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<ModePratique>("pedestre");
  const [origin, setOrigin] = useState(initialCommune);
  const [gpsCoords, setGpsCoords] = useState<{
    lat: number;
    lon: number;
  } | null>(null);
  const [geoLoading, setGeoLoading] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);

  // Saisie semi-automatique (commune, adresse, GPS)
  const [originSuggestions, setOriginSuggestions] = useState<DepartSuggestion[]>([]);
  const [originOpen, setOriginOpen] = useState(false);
  const [originSearching, setOriginSearching] = useState(false);
  const originContainerRef = useRef<HTMLDivElement | null>(null);

  const [durationId, setDurationId] = useState<DurationPresetId>("60");
  const [radiusId, setRadiusId] = useState<RadiusPresetId>("any");
  const [difficultyId, setDifficultyId] = useState<DifficultyLevelId>("all");
  const [ambianceId, setAmbianceId] = useState<Ambiance["id"]>("all");
  const [includeExistingLoops, setIncludeExistingLoops] =
    useState<boolean>(true);
  const [pmrOnly, setPmrOnly] = useState<boolean>(false);
  const [seed, setSeed] = useState(0);

  const [gpxDownloading, setGpxDownloading] = useState(false);
  const [shareStatus, setShareStatus] = useState<"idle" | "copied" | "shared">(
    "idle"
  );

  useEffect(() => {
    if (!gpsCoords && initialCommune) {
      setOrigin((prev) => (!prev ? initialCommune : prev));
    }
  }, [gpsCoords, initialCommune]);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (
        originContainerRef.current &&
        !originContainerRef.current.contains(e.target as Node)
      ) {
        setOriginOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    const trimmed = origin.trim();
    if (trimmed.length < 2) {
      setOriginSuggestions([]);
      setOriginSearching(false);
      return;
    }

    const gps = parseGpsInput(trimmed);
    const controller = new AbortController();

    const timer = setTimeout(async () => {
      setOriginSearching(true);
      setGeoError(null);

      try {
        if (gps) {
          let label = `${gps.lat.toFixed(5)}, ${gps.lon.toFixed(5)}`;
          const res = await fetch(
            `https://api-adresse.data.gouv.fr/reverse/?lon=${encodeURIComponent(
              gps.lon
            )}&lat=${encodeURIComponent(gps.lat)}`,
            { signal: controller.signal }
          );
          if (res.ok) {
            const json = await res.json();
            const first = json?.features?.[0] as AdresseFeature | undefined;
            if (first?.properties?.label) {
              label = `${first.properties.label} (${gps.lat.toFixed(4)}, ${gps.lon.toFixed(4)})`;
            }
          }
          setOriginSuggestions([
            { label, lat: gps.lat, lon: gps.lon, source: "gps" },
          ]);
          return;
        }

        const res = await fetch(
          `https://api-adresse.data.gouv.fr/search/?q=${encodeURIComponent(
            trimmed
          )}&limit=6&autocomplete=1`,
          { signal: controller.signal }
        );
        if (!res.ok) return;

        const json = await res.json();
        const features: AdresseFeature[] = Array.isArray(json?.features)
          ? json.features
          : [];

        const mapped: DepartSuggestion[] = features.map((f) => {
          const [lon, lat] = f.geometry.coordinates;
          const isCommune = f.properties.type === "municipality";
          return {
            label: f.properties.label,
            lat,
            lon,
            source: isCommune ? "commune" : "adresse",
          };
        });

        setOriginSuggestions(mapped);
      } catch {
        // Annulation ou erreur réseau ponctuelle
      } finally {
        if (!controller.signal.aborted) setOriginSearching(false);
      }
    }, 220);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [origin]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const triggerParam = params.get("generer-idee");
    if (triggerParam === "1" || triggerParam === "true") {
      setOpen(true);
      setSeed((s) => s + 1);
      params.delete("generer-idee");
      const nextQuery = params.toString();
      const cleanUrl = `${window.location.pathname}${
        nextQuery ? `?${nextQuery}` : ""
      }${window.location.hash}`;
      window.history.replaceState({}, "", cleanUrl);
    }
  }, []);

  useEffect(() => {
    if (shareStatus === "idle") return;
    const timer = setTimeout(() => setShareStatus("idle"), 2500);
    return () => clearTimeout(timer);
  }, [shareStatus]);

  function handleSelectOriginSuggestion(s: DepartSuggestion) {
    setOrigin(s.label);
    setGpsCoords({ lat: s.lat, lon: s.lon });
    setOriginSuggestions([]);
    setOriginOpen(false);
    setGeoError(null);
  }

  function handleLocateMe() {
    setGeoError(null);
    if (typeof window === "undefined" || !("geolocation" in navigator)) {
      setGeoError("Géolocalisation non disponible sur ce navigateur.");
      return;
    }
    setGeoLoading(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude, longitude } = pos.coords;
        setGpsCoords({ lat: latitude, lon: longitude });
        setOriginOpen(false);

        let nearestLabel = "";
        try {
          const res = await fetch(
            `https://api-adresse.data.gouv.fr/reverse/?lon=${encodeURIComponent(
              longitude
            )}&lat=${encodeURIComponent(latitude)}`
          );
          if (res.ok) {
            const json = await res.json();
            const first = json?.features?.[0] as AdresseFeature | undefined;
            if (first?.properties?.label) {
              nearestLabel = first.properties.label;
            }
          }
        } catch {
          // fallback sur les communes locales
        }

        if (!nearestLabel) {
          let minDist = Infinity;
          for (const c of candidates) {
            const d = haversineKm(latitude, longitude, c.lat, c.lon);
            if (d < minDist && c.item.commune) {
              minDist = d;
              nearestLabel = `Ma position (${c.item.commune})`;
            }
          }
        }

        setOrigin(nearestLabel || "Ma position actuelle");
        setGeoLoading(false);
      },
      () => {
        setGeoLoading(false);
        setGeoError(
          "Impossible de récupérer ta position. Saisis une commune, une adresse ou des coordonnées GPS."
        );
      },
      { enableHighAccuracy: false, timeout: 12000 }
    );
  }

  const durationPresets = DURATION_PRESETS;
  const radiusPresets = RADIUS_PRESETS[mode];

  const activeDurationIdx = Math.max(
    0,
    durationPresets.findIndex((d) => d.id === durationId)
  );
  const activeRadiusIdx = Math.max(
    0,
    radiusPresets.findIndex((r) => r.id === radiusId)
  );
  const activeDifficultyIdx = Math.max(
    0,
    DIFFICULTY_PRESETS.findIndex((d) => d.id === difficultyId)
  );

  const activeDurationPreset =
    durationPresets[activeDurationIdx] ?? durationPresets[1];
  const activeRadiusPreset =
    radiusPresets[activeRadiusIdx] ?? radiusPresets[0];
  const activeDifficultyPreset =
    DIFFICULTY_PRESETS[activeDifficultyIdx] ?? DIFFICULTY_PRESETS[0];

  const durationPct =
    durationPresets.length > 1
      ? (activeDurationIdx / (durationPresets.length - 1)) * 100
      : 0;
  const radiusPct =
    radiusPresets.length > 1
      ? (activeRadiusIdx / (radiusPresets.length - 1)) * 100
      : 0;
  const difficultyPct =
    DIFFICULTY_PRESETS.length > 1
      ? (activeDifficultyIdx / (DIFFICULTY_PRESETS.length - 1)) * 100
      : 0;

  const currentIdea = useMemo<WalkIdea>(
    () =>
      generateIdea({
        candidates,
        mode,
        origin,
        initialCommune,
        gps: gpsCoords,
        portalCoords,
        durationId,
        radiusId,
        difficultyId,
        ambianceId,
        includeExistingLoops,
        pmrOnly,
        seed,
      }),
    [
      candidates,
      mode,
      origin,
      initialCommune,
      gpsCoords,
      portalCoords,
      durationId,
      radiusId,
      difficultyId,
      ambianceId,
      includeExistingLoops,
      pmrOnly,
      seed,
    ]
  );

  const hasRoute = currentIdea.stops.length > 0;

  async function handleDownloadGpx() {
    setGpxDownloading(true);
    const safeSlug =
      normalizeStr(currentIdea.title)
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "balade-territoire";
    const filename = `${safeSlug}.gpx`;

    try {
      if (currentIdea.gpxUrl && currentIdea.stops.length === 1) {
        const res = await fetch(withBasePath(currentIdea.gpxUrl));
        if (res.ok) {
          const text = await res.text();
          if (text.includes("<gpx")) {
            triggerGpxDownload(text, filename);
            return;
          }
        }
      }
      triggerGpxDownload(buildGpxXml(currentIdea), filename);
    } catch {
      triggerGpxDownload(buildGpxXml(currentIdea), filename);
    } finally {
      setGpxDownloading(false);
    }
  }

  async function handleShareIdea() {
    const shareUrl =
      typeof window !== "undefined"
        ? window.location.href
        : "https://toutpres.org";
    const shareText = `${currentIdea.title} (${
      currentIdea.difficultyLabel
    } • ${formatDurationLabel(currentIdea.durationMinutes)} • ${fmtKm(
      currentIdea.distanceKm
    )} km) — ${currentIdea.summary}`;

    if (
      typeof navigator !== "undefined" &&
      typeof navigator.share === "function"
    ) {
      try {
        await navigator.share({
          title: currentIdea.title,
          text: shareText,
          url: shareUrl,
        });
        setShareStatus("shared");
        return;
      } catch (err) {
        if ((err as Error)?.name === "AbortError") return;
      }
    }

    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(`${currentIdea.title} — ${shareUrl}`);
        setShareStatus("copied");
      }
    } catch {
      setShareStatus("idle");
    }
  }

  return (
    <div className="space-y-4">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="min-h-12 inline-flex items-center justify-center gap-2 px-5 py-3 rounded-control bg-gradient-to-r from-balades to-[#6D28D9] text-white font-display font-bold text-small shadow-[0_8px_20px_-6px_rgba(124,58,237,0.45)] hover:brightness-110 transition cursor-pointer"
      >
        <Lightbulb className="w-4 h-4 shrink-0" aria-hidden />
        <span>Générer une idée de balade</span>
      </button>

      {open && (
        <section
          aria-label="Générateur d'idée de balade"
          className="rounded-card bg-surface p-5 sm:p-6 shadow-card space-y-5"
        >
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div>
              <h2 className="font-display text-h2 font-extrabold text-ink flex items-center gap-2">
                <Compass className="w-5 h-5 text-balades shrink-0" aria-hidden />
                <span>Composer une balade sur mesure</span>
              </h2>
              <p className="text-small text-ink-soft mt-1">
                Choisis ton mode de déplacement, ton départ, ton temps, le rayon
                autour de toi et ton niveau : chaque critère agit
                indépendamment.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="min-h-10 px-4 py-2 rounded-control bg-sable text-small font-display font-bold text-ink hover:bg-balades-tint/70 transition cursor-pointer"
            >
              Fermer
            </button>
          </div>

          {dataLoading && (
            <p className="text-small text-ink-soft">
              Chargement des itinéraires et dénivelés…
            </p>
          )}
          {dataError && (
            <p className="text-small font-semibold text-danger">
              Impossible de charger les données : {dataError}
            </p>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-end">
            <div className="space-y-1.5">
              <span className="text-small font-display font-bold text-ink">
                Mode de déplacement
              </span>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setMode("pedestre");
                    setRadiusId("any");
                  }}
                  aria-pressed={mode === "pedestre"}
                  className={`min-h-11 inline-flex items-center gap-2 px-4 py-2 rounded-full text-small font-display font-bold transition cursor-pointer ${
                    mode === "pedestre"
                      ? "bg-balades text-white shadow-sm"
                      : "bg-sable text-ink hover:bg-balades-tint/60"
                  }`}
                >
                  <Footprints className="w-4 h-4 shrink-0" aria-hidden />
                  <span>À pied</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMode("velo");
                    setRadiusId("any");
                  }}
                  aria-pressed={mode === "velo"}
                  className={`min-h-11 inline-flex items-center gap-2 px-4 py-2 rounded-full text-small font-display font-bold transition cursor-pointer ${
                    mode === "velo"
                      ? "bg-amber text-ink shadow-sm"
                      : "bg-sable text-ink hover:bg-amber-tint"
                  }`}
                >
                  <Bike className="w-4 h-4 shrink-0" aria-hidden />
                  <span>À vélo</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMode("eau");
                    setRadiusId("any");
                  }}
                  aria-pressed={mode === "eau"}
                  className={`min-h-11 inline-flex items-center gap-2 px-4 py-2 rounded-full text-small font-display font-bold transition cursor-pointer ${
                    mode === "eau"
                      ? "bg-meteo text-white shadow-sm"
                      : "bg-sable text-ink hover:bg-meteo-tint"
                  }`}
                >
                  <Waves className="w-4 h-4 shrink-0" aria-hidden />
                  <span>Sur l&apos;eau</span>
                </button>
              </div>
            </div>

            <div ref={originContainerRef} className="relative space-y-1.5">
              <label
                htmlFor="walk-origin-input"
                className="text-small font-display font-bold text-ink flex items-center gap-1.5"
              >
                <MapPin className="w-4 h-4 text-balades shrink-0" aria-hidden />
                <span>Point de départ</span>
              </label>
              <div className="flex items-center gap-2">
                <div className="relative flex-1 min-w-0">
                  <input
                    id="walk-origin-input"
                    type="text"
                    value={origin}
                    onChange={(e) => {
                      const val = e.target.value;
                      setOrigin(val);
                      setOriginOpen(true);
                      const directGps = parseGpsInput(val);
                      setGpsCoords(directGps);
                    }}
                    onFocus={() => setOriginOpen(true)}
                    autoComplete="off"
                    aria-autocomplete="list"
                    aria-expanded={originOpen && originSuggestions.length > 0}
                    placeholder="Commune, adresse ou coordonnées GPS..."
                    className="min-h-11 w-full pl-3.5 pr-9 py-2 rounded-control bg-sable border border-line/80 text-small font-semibold text-ink focus:bg-surface focus:outline-none focus:border-balades transition"
                  />
                  {origin && (
                    <button
                      type="button"
                      onClick={() => {
                        setOrigin("");
                        setGpsCoords(null);
                        setOriginSuggestions([]);
                        setOriginOpen(false);
                        setGeoError(null);
                      }}
                      aria-label="Effacer le point de départ"
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-8 min-w-8 flex items-center justify-center rounded-full text-ink-soft hover:text-ink cursor-pointer"
                    >
                      <X className="w-4 h-4" aria-hidden />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleLocateMe}
                  disabled={geoLoading}
                  title="Autour de ma position"
                  aria-label="Autour de ma position"
                  className="min-h-11 min-w-11 shrink-0 rounded-control bg-balades-tint text-balades flex items-center justify-center hover:brightness-95 transition cursor-pointer disabled:opacity-60"
                >
                  <LocateFixed
                    className={`w-5 h-5 ${geoLoading ? "animate-pulse" : ""}`}
                    aria-hidden
                  />
                </button>
              </div>

              {originOpen && originSuggestions.length > 0 && (
                <ul
                  role="listbox"
                  aria-label="Suggestions de point de départ"
                  className="absolute z-30 left-0 right-13 mt-1 rounded-control bg-surface shadow-card border border-line/70 overflow-hidden divide-y divide-line/60"
                >
                  {originSuggestions.map((s, idx) => (
                    <li key={`${s.source}-${s.lat}-${s.lon}-${idx}`}>
                      <button
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          handleSelectOriginSuggestion(s);
                        }}
                        className="w-full px-3.5 py-2.5 text-left hover:bg-balades-tint transition flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          {s.source === "gps" ? (
                            <Navigation
                              className="w-4 h-4 text-balades shrink-0"
                              aria-hidden
                            />
                          ) : (
                            <MapPin
                              className="w-4 h-4 text-balades shrink-0"
                              aria-hidden
                            />
                          )}
                          <span className="text-small font-semibold text-ink truncate">
                            {s.label}
                          </span>
                        </span>
                        <span className="shrink-0 text-[10px] font-display font-bold uppercase text-balades bg-balades-tint px-2 py-0.5 rounded-full">
                          {s.source === "gps"
                            ? "GPS"
                            : s.source === "adresse"
                              ? "Adresse"
                              : "Commune"}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              {originSearching && (
                <p className="text-[12px] text-ink-soft">Recherche en cours…</p>
              )}
              {geoError && (
                <p className="text-[13px] font-semibold text-danger">
                  {geoError}
                </p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="rounded-2xl bg-sable p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="walk-duration-range"
                  className="text-small font-display font-bold text-ink flex items-center gap-1.5"
                >
                  <Clock className="w-4 h-4 text-primary shrink-0" aria-hidden />
                  <span>Temps souhaité</span>
                </label>
                <span className="px-3 py-0.5 rounded-full bg-primary text-white text-xs font-display font-extrabold tabular-nums">
                  {activeDurationPreset.label}
                </span>
              </div>

              <div className="pt-1 pb-0.5">
                <input
                  id="walk-duration-range"
                  type="range"
                  min={0}
                  max={durationPresets.length - 1}
                  step={1}
                  value={activeDurationIdx}
                  onChange={(e) => {
                    const next = durationPresets[Number(e.target.value)];
                    if (next) setDurationId(next.id);
                  }}
                  aria-valuetext={activeDurationPreset.label}
                  style={{
                    background: `linear-gradient(to right, var(--color-primary, #1D4ED8) 0%, var(--color-primary, #1D4ED8) ${durationPct}%, var(--color-line, #E2E8F0) ${durationPct}%, var(--color-line, #E2E8F0) 100%)`,
                  }}
                  className="w-full h-2 rounded-full appearance-none cursor-pointer accent-primary"
                />
                <div className="flex items-center justify-between text-[11px] font-display font-bold text-ink-soft mt-1.5 px-0.5 tabular-nums">
                  {durationPresets.map((p, i) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setDurationId(p.id)}
                      className={`cursor-pointer transition hover:text-primary ${
                        i === activeDurationIdx
                          ? "text-primary font-extrabold"
                          : ""
                      }`}
                    >
                      {p.shortLabel}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="rounded-2xl bg-sable p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="walk-distance-range"
                  className="text-small font-display font-bold text-ink flex items-center gap-1.5"
                >
                  <Compass
                    className="w-4 h-4 text-amber-ink shrink-0"
                    aria-hidden
                  />
                  <span>Rayon autour du départ</span>
                </label>
                <span className="px-3 py-0.5 rounded-full bg-amber text-ink text-xs font-display font-extrabold tabular-nums">
                  {activeRadiusPreset.label}
                </span>
              </div>

              <div className="pt-1 pb-0.5">
                <input
                  id="walk-distance-range"
                  type="range"
                  min={0}
                  max={radiusPresets.length - 1}
                  step={1}
                  value={activeRadiusIdx}
                  onChange={(e) => {
                    const next = radiusPresets[Number(e.target.value)];
                    if (next) setRadiusId(next.id);
                  }}
                  aria-valuetext={activeRadiusPreset.label}
                  style={{
                    background: `linear-gradient(to right, var(--color-amber, #F59E0B) 0%, var(--color-amber, #F59E0B) ${radiusPct}%, var(--color-line, #E2E8F0) ${radiusPct}%, var(--color-line, #E2E8F0) 100%)`,
                  }}
                  className="w-full h-2 rounded-full appearance-none cursor-pointer accent-amber"
                />
                <div className="flex items-center justify-between text-[11px] font-display font-bold text-ink-soft mt-1.5 px-0.5 tabular-nums">
                  {radiusPresets.map((p, i) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setRadiusId(p.id)}
                      className={`cursor-pointer transition hover:text-ink ${
                        i === activeRadiusIdx ? "text-ink font-extrabold" : ""
                      }`}
                    >
                      {p.shortLabel}
                    </button>
                  ))}
                </div>
              </div>
              <p className="text-[11px] text-ink-soft leading-snug">
                À combien de kilomètres à la ronde souhaites-tu aller ?
              </p>
            </div>

            <div className="rounded-2xl bg-sable p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="walk-difficulty-range"
                  className="text-small font-display font-bold text-ink flex items-center gap-1.5"
                >
                  <Gauge className="w-4 h-4 text-balades shrink-0" aria-hidden />
                  <span>Niveau de difficulté</span>
                </label>
                <span className="px-3 py-0.5 rounded-full bg-balades-tint text-balades text-xs font-display font-extrabold">
                  {activeDifficultyPreset.label}
                </span>
              </div>

              <div className="pt-1 pb-0.5">
                <input
                  id="walk-difficulty-range"
                  type="range"
                  min={0}
                  max={DIFFICULTY_PRESETS.length - 1}
                  step={1}
                  value={activeDifficultyIdx}
                  onChange={(e) => {
                    const next = DIFFICULTY_PRESETS[Number(e.target.value)];
                    if (next) setDifficultyId(next.id);
                  }}
                  aria-valuetext={activeDifficultyPreset.label}
                  style={{
                    background: `linear-gradient(to right, var(--color-balades, #7C3AED) 0%, var(--color-balades, #7C3AED) ${difficultyPct}%, var(--color-line, #E2E8F0) ${difficultyPct}%, var(--color-line, #E2E8F0) 100%)`,
                  }}
                  className="w-full h-2 rounded-full appearance-none cursor-pointer accent-balades"
                />
                <div className="flex items-center justify-between text-[11px] font-display font-bold text-ink-soft mt-1.5 px-0.5">
                  {DIFFICULTY_PRESETS.map((d, i) => (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => setDifficultyId(d.id)}
                      className={`cursor-pointer transition hover:text-balades ${
                        i === activeDifficultyIdx
                          ? "text-balades font-extrabold"
                          : ""
                      }`}
                    >
                      {d.shortLabel}
                    </button>
                  ))}
                </div>
              </div>
              <p className="text-[11px] text-ink-soft leading-snug">
                {activeDifficultyPreset.hint}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
            <div className="lg:col-span-6 space-y-1.5">
              <span className="text-small font-display font-bold text-ink">
                Ambiance recherchée
              </span>
              <div className="flex flex-wrap gap-2">
                {AMBIANCES.map((amb) => {
                  const active = ambianceId === amb.id;
                  return (
                    <button
                      key={amb.id}
                      type="button"
                      onClick={() => setAmbianceId(amb.id)}
                      aria-pressed={active}
                      className={`min-h-10 px-3.5 py-1.5 rounded-full text-xs sm:text-small font-display font-bold transition cursor-pointer ${
                        active
                          ? "bg-balades text-white shadow-sm"
                          : "bg-sable text-ink hover:bg-balades-tint/60"
                      }`}
                    >
                      {amb.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="lg:col-span-6 grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label
                htmlFor="walk-include-loops"
                className={`flex items-start gap-3 rounded-2xl p-3.5 transition cursor-pointer ${
                  includeExistingLoops
                    ? "bg-territoire-tint text-ink"
                    : "bg-sable text-ink-soft hover:text-ink"
                }`}
              >
                <input
                  id="walk-include-loops"
                  type="checkbox"
                  checked={includeExistingLoops}
                  onChange={(e) => setIncludeExistingLoops(e.target.checked)}
                  className="mt-0.5 h-5 w-5 shrink-0 rounded accent-territoire cursor-pointer"
                />
                <span className="space-y-0.5">
                  <span className="flex items-center gap-1.5 text-small font-display font-bold text-territoire">
                    <Route className="w-4 h-4 shrink-0" aria-hidden />
                    <span>Inclure les boucles &amp; sentiers</span>
                  </span>
                  <span className="block text-[12px] text-ink-soft leading-snug">
                    Circuits balisés et GPX du secteur.
                  </span>
                </span>
              </label>

              {pmrCount > 0 && (
                <label
                  htmlFor="walk-pmr-only"
                  className={`flex items-start gap-3 rounded-2xl p-3.5 transition cursor-pointer ${
                    pmrOnly
                      ? "bg-meteo-tint text-ink"
                      : "bg-sable text-ink-soft hover:text-ink"
                  }`}
                >
                  <input
                    id="walk-pmr-only"
                    type="checkbox"
                    checked={pmrOnly}
                    onChange={(e) => setPmrOnly(e.target.checked)}
                    className="mt-0.5 h-5 w-5 shrink-0 rounded accent-meteo cursor-pointer"
                  />
                  <span className="space-y-0.5">
                    <span className="flex items-center gap-1.5 text-small font-display font-bold text-meteo">
                      <Accessibility
                        className="w-4 h-4 shrink-0"
                        aria-hidden
                      />
                      <span>Accès PMR signalé ({pmrCount})</span>
                    </span>
                    <span className="block text-[12px] text-ink-soft leading-snug">
                      Lieux ou sentiers avec info PMR.
                    </span>
                  </span>
                </label>
              )}
            </div>
          </div>

          <div className="rounded-2xl bg-sable p-4 sm:p-5 space-y-4">
            {currentIdea.notes && currentIdea.notes.length > 0 && (
              <ul
                role="status"
                className="space-y-1 rounded-control bg-amber-tint/70 border border-amber/40 p-3 text-[13px] text-amber-ink"
              >
                {currentIdea.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            )}

            {!hasRoute ? (
              <div className="space-y-3">
                <h3 className="font-display text-card font-extrabold text-ink">
                  {currentIdea.title}
                </h3>
                <button
                  type="button"
                  onClick={() => setSeed((s) => s + 1)}
                  className="min-h-11 inline-flex items-center gap-2 px-4 py-2 rounded-control bg-surface shadow-xs hover:bg-balades-tint/50 text-small font-display font-bold text-ink transition cursor-pointer"
                >
                  <RefreshCw className="w-4 h-4 text-balades shrink-0" aria-hidden />
                  <span>Réessayer</span>
                </button>
              </div>
            ) : (
              <>
                <div className="flex items-start justify-between gap-2 flex-wrap">
                  <h3 className="font-display text-card font-extrabold text-ink flex items-center gap-2 break-words">
                    {currentIdea.mode === "velo" ? (
                      <Bike
                        className="w-5 h-5 text-amber-ink shrink-0"
                        aria-hidden
                      />
                    ) : currentIdea.mode === "eau" ? (
                      <Waves
                        className="w-5 h-5 text-meteo shrink-0"
                        aria-hidden
                      />
                    ) : (
                      <Footprints
                        className="w-5 h-5 text-balades shrink-0"
                        aria-hidden
                      />
                    )}
                    <span>{currentIdea.title}</span>
                  </h3>
                  <div className="flex items-center gap-2 flex-wrap tabular-nums">
                    <span className="px-3 py-1 rounded-full bg-balades-tint text-balades text-xs font-display font-extrabold">
                      {currentIdea.difficultyLabel}
                      {currentIdea.elevationGainM !== null
                        ? ` • +${currentIdea.elevationGainM} m D+`
                        : ""}
                    </span>
                    <span className="px-3 py-1 rounded-full bg-surface shadow-xs text-ink text-xs font-display font-extrabold">
                      {currentIdea.loopType} •{" "}
                      {formatDurationLabel(currentIdea.durationMinutes)} •{" "}
                      {fmtKm(currentIdea.distanceKm)} km
                    </span>
                  </div>
                </div>

                <p className="text-body text-ink-soft leading-relaxed break-words">
                  {currentIdea.summary}
                </p>

                <p className="text-[12px] text-ink-soft tabular-nums">
                  {currentIdea.difficultyReason}
                </p>

                <div className="space-y-2">
                  <p className="text-small font-display font-bold text-ink">
                    Détail du parcours (du départ jusqu&apos;au retour) :
                  </p>
                  <div className="rounded-control bg-surface shadow-xs divide-y divide-line/70 overflow-hidden">
                    <div className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 text-small tabular-nums">
                      <span className="font-display font-bold text-balades break-words">
                        Départ : {currentIdea.startLabel}
                      </span>
                      <span className="text-[12px] font-semibold text-ink-soft shrink-0">
                        0 km • 0 min
                      </span>
                    </div>

                    {currentIdea.legs.map((leg, idx) => {
                      const highlighted = isLoopOrRouteLeg(leg);
                      return (
                        <div
                          key={leg.id}
                          className={`px-4 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-small tabular-nums ${
                            highlighted
                              ? "bg-territoire-tint/60 border-l-4 border-l-territoire"
                              : ""
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <p className="font-display font-bold text-ink break-words">
                                {idx + 1}.{" "}
                                {leg.kind === "circuit"
                                  ? `Boucle balisée : ${leg.fromLabel}`
                                  : `${leg.fromLabel} → ${leg.toLabel}`}
                              </p>
                              {highlighted && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-territoire/15 text-territoire text-[11px] font-display font-extrabold">
                                  <Route className="w-3 h-3" aria-hidden />
                                  <span>Boucle &amp; sentier</span>
                                </span>
                              )}
                            </div>
                            <p
                              className={`text-[12px] break-words ${
                                highlighted
                                  ? "text-territoire font-medium"
                                  : "text-ink-soft"
                              }`}
                            >
                              {getStopSubtitle(leg)}
                            </p>
                          </div>
                          <span
                            className={`self-start sm:self-center shrink-0 px-2.5 py-1 rounded-full text-[12px] font-display font-bold ${
                              highlighted
                                ? "bg-surface text-territoire"
                                : "bg-sable text-ink"
                            }`}
                          >
                            {fmtKm(leg.distanceKm)} km • ~
                            {fmtMin(leg.durationMinutes)}
                          </span>
                        </div>
                      );
                    })}

                    <div className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 text-small tabular-nums">
                      <span className="font-display font-bold text-ink">
                        Total (déplacement uniquement)
                      </span>
                      <span className="text-[12px] font-display font-extrabold text-ink shrink-0">
                        {fmtKm(currentIdea.distanceKm)} km • ~
                        {fmtMin(currentIdea.durationMinutes)}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="pt-1 flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setSeed((s) => s + 1)}
                    className="min-h-11 inline-flex items-center gap-2 px-4 py-2 rounded-control bg-surface shadow-xs hover:bg-balades-tint/50 text-small font-display font-bold text-ink transition cursor-pointer"
                  >
                    <RefreshCw
                      className="w-4 h-4 text-balades shrink-0"
                      aria-hidden
                    />
                    <span>Autre idée</span>
                  </button>

                  <a
                    href={currentIdea.mapsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-11 inline-flex items-center gap-2 px-4 py-2 rounded-control bg-balades text-white text-small font-display font-bold hover:brightness-110 transition shadow-sm"
                  >
                    <Navigation className="w-4 h-4 shrink-0" aria-hidden />
                    <span>
                      {currentIdea.mode === "velo"
                        ? "Ouvrir l'itinéraire vélo"
                        : currentIdea.mode === "eau"
                        ? "Ouvrir l'itinéraire"
                        : "Ouvrir l'itinéraire piéton"}
                    </span>
                  </a>

                  <button
                    type="button"
                    onClick={handleDownloadGpx}
                    disabled={gpxDownloading}
                    className="min-h-11 inline-flex items-center gap-2 px-4 py-2 rounded-control bg-surface shadow-xs hover:bg-balades-tint/50 text-small font-display font-bold text-ink transition cursor-pointer"
                  >
                    <Download
                      className="w-4 h-4 text-balades shrink-0"
                      aria-hidden
                    />
                    <span>
                      {gpxDownloading
                        ? "Préparation GPX..."
                        : "Télécharger le GPX"}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={handleShareIdea}
                    className="min-h-11 inline-flex items-center gap-2 px-4 py-2 rounded-control bg-surface shadow-xs hover:bg-balades-tint/50 text-small font-display font-bold text-ink transition cursor-pointer"
                  >
                    {shareStatus === "copied" || shareStatus === "shared" ? (
                      <>
                        <Check className="w-4 h-4 text-ok shrink-0" aria-hidden />
                        <span>
                          {shareStatus === "copied"
                            ? "Lien copié !"
                            : "Idée partagée !"}
                        </span>
                      </>
                    ) : (
                      <>
                        <Share2
                          className="w-4 h-4 text-balades shrink-0"
                          aria-hidden
                        />
                        <span>Partager l&apos;idée</span>
                      </>
                    )}
                  </button>
                </div>
              </>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
