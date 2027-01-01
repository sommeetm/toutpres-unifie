"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  CloudRain,
  Compass,
  Droplets,
  LocateFixed,
  MapPin,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Sun,
  Sunrise,
  Sunset,
  Wind,
  X,
} from "lucide-react";
import { WeatherIcon } from "@/components/WeatherIcon";
import { supabase } from "@/lib/supabase";
import { useLocalisation } from "@/lib/useLocalisation";
import { normalizeKey, slugifySector } from "@/lib/sectors";

interface WeatherInfo {
  label: string;
  icon: string;
}

interface DailyItem {
  date: string;
  weather: WeatherInfo;
  tempMin: number;
  tempMax: number;
  pluieMm: number;
  pluieProb: number;
  ventMax: number;
  rafalesMax: number;
  uvMax: number;
  leverSoleil: string;
  coucherSoleil: string;
}

interface HourlyItem {
  heure: string;
  temp: number;
  pluieProb: number;
  pluieMm: number;
  rafales: number;
  weather: WeatherInfo;
}

interface SecteurMeteo {
  id: string;
  nom: string;
  dept?: string;
  zone: string;
  littoral: boolean;
  observationTime?: string;
  actuel: {
    temp: number;
    ressenti: number;
    pluieMm: number;
    ventKmh: number;
    rafalesKmh: number;
    direction: string;
    weather: WeatherInfo;
  };
  air: {
    aqi: number;
    niveau: string;
    couleur: string;
    pm10: number;
    pm25: number;
  };
  creneauxSecs: string[];
  hourly: HourlyItem[];
  daily: DailyItem[];
}

interface SpotTarget {
  id: string;
  nom: string;
  dept: string;
  zone: string;
  lat: number;
  lon: number;
}

interface CommuneSuggestion {
  id: number;
  name: string;
  admin1?: string;
  admin2?: string;
  postcode?: string;
  latitude: number;
  longitude: number;
}

const GEO_ID = "ma-position";
const SEARCH_ID = "commune-recherche";
const PORTAL_ID = "commune-portail";

const COMMUNES_REPERES_HDF: SpotTarget[] = [
  // Somme (80)
  { id: "amiens-80", nom: "Amiens", dept: "80", zone: "Somme (80) • Centre & Vallée de Somme", lat: 49.8941, lon: 2.2958 },
  { id: "abbeville-80", nom: "Abbeville", dept: "80", zone: "Somme (80) • Picardie Maritime", lat: 50.1058, lon: 1.8358 },
  { id: "saint-valery-80", nom: "Saint-Valery-sur-Somme", dept: "80", zone: "Somme (80) • Baie de Somme", lat: 50.1883, lon: 1.6297 },
  { id: "peronne-80", nom: "Péronne", dept: "80", zone: "Somme (80) • Haute Somme", lat: 49.9297, lon: 2.9364 },
  { id: "albert-80", nom: "Albert", dept: "80", zone: "Somme (80) • Pays du Coquelicot", lat: 50.0022, lon: 2.6525 },
  { id: "montdidier-80", nom: "Montdidier", dept: "80", zone: "Somme (80) • Santerre", lat: 49.6481, lon: 2.5697 },

  // Oise (60)
  { id: "beauvais-60", nom: "Beauvais", dept: "60", zone: "Oise (60) • Beauvaisis", lat: 49.4295, lon: 2.0807 },
  { id: "compiegne-60", nom: "Compiègne", dept: "60", zone: "Oise (60) • Compiégnois", lat: 49.4178, lon: 2.8261 },
  { id: "creil-60", nom: "Creil", dept: "60", zone: "Oise (60) • Bassin Creillois", lat: 49.2583, lon: 2.4833 },
  { id: "senlis-60", nom: "Senlis", dept: "60", zone: "Oise (60) • Sud Oise", lat: 49.2072, lon: 2.5861 },
  { id: "noyon-60", nom: "Noyon", dept: "60", zone: "Oise (60) • Noyonnais", lat: 49.5811, lon: 2.9992 },
  { id: "chantilly-60", nom: "Chantilly", dept: "60", zone: "Oise (60) • Sud Oise", lat: 49.1947, lon: 2.4711 },

  // Aisne (02)
  { id: "saint-quentin-02", nom: "Saint-Quentin", dept: "02", zone: "Aisne (02) • Vermandois", lat: 49.8489, lon: 3.2876 },
  { id: "laon-02", nom: "Laon", dept: "02", zone: "Aisne (02) • Laonnois", lat: 49.5641, lon: 3.6248 },
  { id: "soissons-02", nom: "Soissons", dept: "02", zone: "Aisne (02) • Soissonnais", lat: 49.3817, lon: 3.3236 },
  { id: "chateau-thierry-02", nom: "Château-Thierry", dept: "02", zone: "Aisne (02) • Sud de l'Aisne", lat: 49.0461, lon: 3.4033 },
  { id: "chauny-02", nom: "Chauny", dept: "02", zone: "Aisne (02) • Chaunois", lat: 49.6156, lon: 3.2194 },
  { id: "hirson-02", nom: "Hirson", dept: "02", zone: "Aisne (02) • Thiérache", lat: 49.9214, lon: 4.0842 },

  // Nord (59)
  { id: "lille-59", nom: "Lille", dept: "59", zone: "Nord (59) • Métropole lilloise", lat: 50.6292, lon: 3.0573 },
  { id: "dunkerque-59", nom: "Dunkerque", dept: "59", zone: "Nord (59) • Littoral & Flandre", lat: 51.0344, lon: 2.3768 },
  { id: "valenciennes-59", nom: "Valenciennes", dept: "59", zone: "Nord (59) • Valenciennois", lat: 50.3571, lon: 3.5183 },
  { id: "douai-59", nom: "Douai", dept: "59", zone: "Nord (59) • Douaisis", lat: 50.3676, lon: 3.08 },
  { id: "cambrai-59", nom: "Cambrai", dept: "59", zone: "Nord (59) • Cambrésis", lat: 50.1759, lon: 3.2342 },
  { id: "maubeuge-59", nom: "Maubeuge", dept: "59", zone: "Nord (59) • Sambre-Avesnois", lat: 50.2775, lon: 3.9725 },

  // Pas-de-Calais (62)
  { id: "arras-62", nom: "Arras", dept: "62", zone: "Pas-de-Calais (62) • Artois", lat: 50.291, lon: 2.7775 },
  { id: "calais-62", nom: "Calais", dept: "62", zone: "Pas-de-Calais (62) • Côte d'Opale", lat: 50.9513, lon: 1.8587 },
  { id: "boulogne-sur-mer-62", nom: "Boulogne-sur-Mer", dept: "62", zone: "Pas-de-Calais (62) • Boulonnais", lat: 50.7264, lon: 1.6147 },
  { id: "lens-62", nom: "Lens", dept: "62", zone: "Pas-de-Calais (62) • Bassin minier", lat: 50.4289, lon: 2.8318 },
  { id: "bethune-62", nom: "Béthune", dept: "62", zone: "Pas-de-Calais (62) • Béthunois", lat: 50.531, lon: 2.639 },
  { id: "le-touquet-62", nom: "Le Touquet-Paris-Plage", dept: "62", zone: "Pas-de-Calais (62) • Côte d'Opale", lat: 50.5217, lon: 1.5881 },
];

function shuffleArray<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function extractDeptCode(raw?: string | null): string {
  if (!raw) return "";
  const str = String(raw).trim();
  const cpMatch = str.match(/\b(02|59|60|62|80)\d{3}\b/);
  if (cpMatch) return cpMatch[1];
  const codeMatch = str.match(/\b(02|59|60|62|80)\b/);
  if (codeMatch) return codeMatch[1];
  const lower = normalizeKey(str);
  if (lower.includes("somme")) return "80";
  if (lower.includes("oise")) return "60";
  if (lower.includes("aisne")) return "02";
  if (lower.includes("pas-de-calais") || lower.includes("pas de calais")) return "62";
  if (lower.includes("nord")) return "59";
  return "";
}

function formatCommuneWithDept(nom: string, dept?: string): string {
  if (!dept) return nom;
  if (nom.includes(`(${dept})`)) return nom;
  return `${nom} (${dept})`;
}

function formatObservationTime(iso?: string): string {
  if (!iso) return "";
  const match = iso.match(/T(\d{2}:\d{2})/);
  return match ? `Relevé ${match[1]}` : "";
}

function selectBalancedFamousSpots(
  excludedKeys: Set<string>,
  count = 6
): SpotTarget[] {
  const byDept: Record<string, SpotTarget[]> = {
    "80": [],
    "60": [],
    "02": [],
    "59": [],
    "62": [],
  };

  for (const spot of COMMUNES_REPERES_HDF) {
    const key = normalizeKey(spot.nom);
    if (excludedKeys.has(key)) continue;
    if (byDept[spot.dept]) {
      byDept[spot.dept].push(spot);
    }
  }

  const picked: SpotTarget[] = [];
  const usedIds = new Set<string>();
  const deptOrder = ["80", "60", "02", "59", "62"];

  for (const dept of deptOrder) {
    if (picked.length >= count) break;
    const pool = byDept[dept];
    if (pool && pool.length > 0) {
      const topPool = pool.slice(0, 2);
      const chosen = topPool[Math.floor(Math.random() * topPool.length)];
      if (chosen && !usedIds.has(chosen.id)) {
        usedIds.add(chosen.id);
        picked.push(chosen);
      }
    }
  }

  for (const dept of shuffleArray(deptOrder)) {
    if (picked.length >= count) break;
    const remaining = shuffleArray(
      (byDept[dept] || []).filter((s) => !usedIds.has(s.id))
    );
    if (remaining.length > 0) {
      usedIds.add(remaining[0].id);
      picked.push(remaining[0]);
    }
  }

  return picked;
}

function formatDayFr(isoDate: string, idx: number): string {
  if (idx === 0) return "Aujourd'hui";
  if (idx === 1) return "Demain";
  const d = new Date(`${isoDate}T12:00:00`);
  return d.toLocaleDateString("fr-FR", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

function isNightAtTime(
  timeHHMM: string,
  sunriseHHMM?: string,
  sunsetHHMM?: string
): boolean {
  const toMinutes = (hhmm?: string) => {
    if (!hhmm || !hhmm.includes(":")) return null;
    const [h, m] = hhmm.split(":").map(Number);
    if (Number.isNaN(h) || Number.isNaN(m)) return null;
    return h * 60 + m;
  };

  const current = toMinutes(timeHHMM);
  const sunrise = toMinutes(sunriseHHMM);
  const sunset = toMinutes(sunsetHHMM);

  if (current === null) return false;
  if (sunrise !== null && sunset !== null) {
    return current < sunrise || current >= sunset;
  }
  return current < 7 * 60 + 30 || current >= 18 * 60;
}

function degToCardinal(deg: number): string {
  const dirs = ["N", "NE", "E", "SE", "S", "SO", "O", "NO"];
  return dirs[Math.round((deg % 360) / 45) % 8];
}

function wmoToWeatherInfo(code: number): WeatherInfo {
  if (code === 0) return { label: "Ciel dégagé", icon: "clear" };
  if (code === 1 || code === 2) return { label: "Éclaircies", icon: "partly" };
  if (code === 3) return { label: "Couvert", icon: "cloud" };
  if (code === 45 || code === 48) return { label: "Brouillard", icon: "fog" };
  if (code >= 51 && code <= 57) return { label: "Bruine", icon: "drizzle" };
  if (code >= 61 && code <= 67) return { label: "Pluie", icon: "rain" };
  if (code >= 71 && code <= 77) return { label: "Neige", icon: "snow" };
  if (code >= 80 && code <= 82) return { label: "Averses", icon: "rain" };
  if (code >= 85 && code <= 86) return { label: "Averses de neige", icon: "snow" };
  if (code >= 95) return { label: "Orage", icon: "thunder" };
  return { label: "Variable", icon: "partly" };
}

function computeCreneauxSecs(
  times: string[],
  precipProb: number[],
  precipMm: number[]
): string[] {
  const todayStr = times[0]?.slice(0, 10) ?? "";
  const dryHours: number[] = [];

  times.forEach((iso, i) => {
    if (!iso.startsWith(todayStr)) return;
    const hour = Number(iso.slice(11, 13));
    if (hour >= 7 && hour <= 22) {
      const prob = precipProb[i] ?? 0;
      const mm = precipMm[i] ?? 0;
      if (prob < 35 && mm < 0.2) {
        dryHours.push(hour);
      }
    }
  });

  if (dryHours.length === 0) return [];

  const slots: string[] = [];
  let start = dryHours[0];
  let prev = dryHours[0];

  for (let i = 1; i <= dryHours.length; i++) {
    const curr = dryHours[i];
    if (curr === prev + 1) {
      prev = curr;
    } else {
      const endHour = Math.min(prev + 1, 23);
      slots.push(
        `${String(start).padStart(2, "0")}h–${String(endHour).padStart(2, "0")}h`
      );
      start = curr;
      prev = curr;
    }
  }

  return slots;
}

function getUpcomingHourly(hourly: HourlyItem[], count = 16): HourlyItem[] {
  if (!hourly || hourly.length === 0) return [];

  const now = new Date();
  const nextHour = new Date(now);
  nextHour.setMinutes(0, 0, 0);
  nextHour.setHours(nextHour.getHours() + 1);

  const targetMinutes = nextHour.getHours() * 60;

  const firstMatch = String(hourly[0]?.heure || "").match(/^(\d{1,2}):(\d{2})/);
  if (firstMatch && Number(firstMatch[1]) * 60 === targetMinutes) {
    return hourly.slice(0, count);
  }

  const filtered = hourly.filter((item) => {
    const match = String(item.heure || "").match(/^(\d{1,2}):(\d{2})/);
    if (!match) return false;
    const h = Number(match[1]);
    const m = Number(match[2]);
    return h * 60 + m >= targetMinutes;
  });

  if (filtered.length < count) {
    const remaining = count - filtered.length;
    return [...filtered, ...hourly.slice(0, remaining)];
  }

  return filtered.slice(0, count);
}

function buildDynamicVigilances(
  secteur: SecteurMeteo,
  maxRafaleZone: number,
  secteurMaxRafale: string
): Array<{ titre: string; conseil: string }> {
  const items: Array<{ titre: string; conseil: string }> = [];

  if (maxRafaleZone >= 65 || secteur.actuel.rafalesKmh >= 55) {
    items.push({
      titre: `Vent et rafales (${maxRafaleZone} km/h max repérés — ${secteurMaxRafale})`,
      conseil:
        "Prudence sur les zones exposées, en bord de mer, sur les ponts ou lors de déplacements en extérieur.",
    });
  } else {
    items.push({
      titre: `Vent modéré à ${secteur.nom} (${secteur.actuel.rafalesKmh} km/h en rafales)`,
      conseil:
        "Conditions de vent globalement maîtrisées ; restez attentif aux variations locales en cours de journée.",
    });
  }

  const minTemp = Math.min(
    secteur.daily[0]?.tempMin ?? secteur.actuel.temp,
    secteur.actuel.temp
  );
  if (minTemp <= 1) {
    items.push({
      titre: `Risque de fraîcheur marquée ou gel (${minTemp}°C min)`,
      conseil:
        "Vigilance sur les chaussées humides ou abritées tôt le matin et en soirée.",
    });
  }

  const maxPluie = Math.max(
    ...(secteur.daily.map((d) => d.pluieMm) || [0]),
    secteur.actuel.pluieMm
  );
  if (maxPluie >= 3 || secteur.actuel.pluieMm > 0) {
    items.push({
      titre: `Précipitations prévues (jusqu'à ${maxPluie.toFixed(1)} mm)`,
      conseil:
        "Anticipez vos déplacements et privilégiez un repli couvert si une sortie en plein air est prévue.",
    });
  }

  items.push({
    titre: `Qualité de l'air : ${secteur.air.niveau} (IQA ${secteur.air.aqi})`,
    conseil: `Concentrations mesurées : PM2.5 ${secteur.air.pm25} µg/m³ • PM10 ${secteur.air.pm10} µg/m³.`,
  });

  return items;
}

async function resolveCityInfo(
  lat: number,
  lon: number,
  signal?: AbortSignal
): Promise<{ name: string; dept: string }> {
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}&zoom=10`,
      { headers: { Accept: "application/json" }, cache: "no-store", signal }
    );
    if (!res.ok) return { name: "Ma position", dept: "" };
    const json = await res.json();
    const name =
      json?.address?.city ||
      json?.address?.town ||
      json?.address?.village ||
      json?.address?.municipality ||
      "Ma position";
    const dept = extractDeptCode(
      json?.address?.postcode || json?.address?.county || ""
    );
    return { name, dept };
  } catch {
    return { name: "Ma position", dept: "" };
  }
}

async function fetchWeatherAtCoords(
  id: string,
  nom: string,
  dept: string,
  zone: string,
  lat: number,
  lon: number,
  signal?: AbortSignal
): Promise<SecteurMeteo> {
  const query = `latitude=${lat}&longitude=${lon}&current=temperature_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m&hourly=temperature_2m,precipitation_probability,precipitation,weather_code,wind_gusts_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,wind_gusts_10m_max,uv_index_max,sunrise,sunset&timezone=Europe%2FParis&forecast_days=7`;

  const airQuery = `latitude=${lat}&longitude=${lon}&current=european_aqi,pm10,pm2_5&timezone=Europe%2FParis`;

  const weatherRes = await fetch(
    `https://api.open-meteo.com/v1/forecast?${query}`,
    { cache: "no-store", signal }
  );

  const airRes = await fetch(
    `https://air-quality-api.open-meteo.com/v1/air-quality?${airQuery}`,
    { cache: "no-store", signal }
  );

  if (!weatherRes.ok) {
    throw new Error("Impossible de récupérer la météo pour ce lieu.");
  }

  const wJson = await weatherRes.json();
  const aJson = airRes.ok ? await airRes.json() : null;

  const nextHour = new Date();
  nextHour.setMinutes(0, 0, 0);
  nextHour.setHours(nextHour.getHours() + 1);
  const pad = (n: number) => String(n).padStart(2, "0");
  const nextHourLocalPrefix = `${nextHour.getFullYear()}-${pad(
    nextHour.getMonth() + 1
  )}-${pad(nextHour.getDate())}T${pad(nextHour.getHours())}`;

  const hTimes: string[] = wJson.hourly?.time ?? [];
  const startIdx = Math.max(
    0,
    hTimes.findIndex((t) => t.slice(0, 13) >= nextHourLocalPrefix)
  );

  const hourly: HourlyItem[] = hTimes
    .slice(startIdx, startIdx + 24)
    .map((iso, offset) => {
      const idx = startIdx + offset;
      const code = wJson.hourly.weather_code?.[idx] ?? 0;
      return {
        heure: iso.slice(11, 16),
        temp: Math.round(wJson.hourly.temperature_2m?.[idx] ?? 0),
        pluieProb: Math.round(wJson.hourly.precipitation_probability?.[idx] ?? 0),
        pluieMm: Number((wJson.hourly.precipitation?.[idx] ?? 0).toFixed(1)),
        rafales: Math.round(wJson.hourly.wind_gusts_10m?.[idx] ?? 0),
        weather: wmoToWeatherInfo(code),
      };
    });

  const dDates: string[] = wJson.daily?.time ?? [];
  const daily: DailyItem[] = dDates
    .map((date, idx) => {
      const code = wJson.daily?.weather_code?.[idx];
      const tMin = wJson.daily?.temperature_2m_min?.[idx];
      const tMax = wJson.daily?.temperature_2m_max?.[idx];
      if (
        code === null ||
        code === undefined ||
        tMin === null ||
        tMin === undefined ||
        tMax === null ||
        tMax === undefined
      ) {
        return null;
      }

      return {
        date,
        weather: wmoToWeatherInfo(code),
        tempMin: Math.round(tMin),
        tempMax: Math.round(tMax),
        pluieMm: Number((wJson.daily.precipitation_sum?.[idx] ?? 0).toFixed(1)),
        pluieProb: Math.round(
          wJson.daily.precipitation_probability_max?.[idx] ?? 0
        ),
        ventMax: Math.round(wJson.daily.wind_speed_10m_max?.[idx] ?? 0),
        rafalesMax: Math.round(wJson.daily.wind_gusts_10m_max?.[idx] ?? 0),
        uvMax: Math.round(wJson.daily.uv_index_max?.[idx] ?? 0),
        leverSoleil: (wJson.daily.sunrise?.[idx] ?? "").slice(11, 16) || "--:--",
        coucherSoleil: (wJson.daily.sunset?.[idx] ?? "").slice(11, 16) || "--:--",
      };
    })
    .filter((d): d is DailyItem => d !== null);

  const aqi = Math.round(aJson?.current?.european_aqi ?? 30);
  const niveau =
    aqi <= 20 ? "Bon" : aqi <= 40 ? "Correct" : aqi <= 60 ? "Moyen" : "Dégradé";

  const currentCode = wJson.current?.weather_code ?? 0;
  const windDeg = wJson.current?.wind_direction_10m ?? 0;

  return {
    id,
    nom,
    dept,
    zone,
    littoral: false,
    observationTime: wJson.current?.time,
    actuel: {
      temp: Math.round(wJson.current?.temperature_2m ?? 0),
      ressenti: Math.round(wJson.current?.apparent_temperature ?? 0),
      pluieMm: Number((wJson.current?.precipitation ?? 0).toFixed(1)),
      ventKmh: Math.round(wJson.current?.wind_speed_10m ?? 0),
      rafalesKmh: Math.round(wJson.current?.wind_gusts_10m ?? 0),
      direction: degToCardinal(windDeg),
      weather: wmoToWeatherInfo(currentCode),
    },
    air: {
      aqi,
      niveau,
      couleur: "emerald",
      pm10: Math.round(aJson?.current?.pm10 ?? 12),
      pm25: Math.round(aJson?.current?.pm2_5 ?? 8),
    },
    creneauxSecs: computeCreneauxSecs(
      hTimes,
      wJson.hourly?.precipitation_probability ?? [],
      wJson.hourly?.precipitation ?? []
    ),
    hourly,
    daily,
  };
}

async function fetchGeolocSecteur(
  lat: number,
  lon: number,
  signal?: AbortSignal
): Promise<SecteurMeteo> {
  const { name, dept } = await resolveCityInfo(lat, lon, signal);
  return fetchWeatherAtCoords(
    GEO_ID,
    name,
    dept,
    `Géolocalisation (${lat.toFixed(2)}°, ${lon.toFixed(2)}°)`,
    lat,
    lon,
    signal
  );
}

async function searchCommunesFr(
  query: string,
  signal?: AbortSignal
): Promise<CommuneSuggestion[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  const res = await fetch(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
      trimmed
    )}&count=6&language=fr&countryCode=FR`,
    { cache: "no-store", signal }
  );
  if (!res.ok) return [];
  const json = await res.json();
  const list: CommuneSuggestion[] = Array.isArray(json?.results) ? json.results : [];

  return [...list].sort((a, b) => {
    const aDept = extractDeptCode(a.postcode || a.admin2);
    const bDept = extractDeptCode(b.postcode || b.admin2);
    const aHdf = aDept ? 0 : 1;
    const bHdf = bDept ? 0 : 1;
    return aHdf - bHdf;
  });
}

function formatSuggestionMeta(item: CommuneSuggestion): string {
  const parts: string[] = [];
  if (item.admin2) parts.push(item.admin2);
  else if (item.admin1) parts.push(item.admin1);
  if (item.postcode) parts.push(item.postcode);
  return parts.join(" • ") || "France";
}

export default function MeteoPage() {
  const { localisation } = useLocalisation();

  const [spots, setSpots] = useState<SpotTarget[]>([]);
  const [secteurs, setSecteurs] = useState<SecteurMeteo[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [loadingInitial, setLoadingInitial] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [geoSecteur, setGeoSecteur] = useState<SecteurMeteo | null>(null);
  const [geoCoords, setGeoCoords] = useState<{ lat: number; lon: number } | null>(
    null
  );
  const [geoLoading, setGeoLoading] = useState<boolean>(false);
  const [geoError, setGeoError] = useState<string | null>(null);

  const [cityQuery, setCityQuery] = useState<string>("");
  const [suggestions, setSuggestions] = useState<CommuneSuggestion[]>([]);
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [searchLoading, setSearchLoading] = useState<boolean>(false);
  const [cityLoading, setCityLoading] = useState<boolean>(false);
  const [cityError, setCityError] = useState<string | null>(null);
  const [searchedSecteur, setSearchedSecteur] = useState<SecteurMeteo | null>(
    null
  );
  const [searchedTarget, setSearchedTarget] = useState<SpotTarget | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const loadSpotsAndWeather = useCallback(
    async (isManualRefresh = false) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      if (isManualRefresh) {
        setRefreshing(true);
      } else {
        setLoadingInitial(true);
      }
      setError(null);

      const excludedKeys = new Set<string>();
      let portalSpot: SpotTarget | null = null;
      let portalSpotId = "";

      if (
        localisation?.commune &&
        typeof localisation.lat === "number" &&
        typeof localisation.lon === "number"
      ) {
        const clean = localisation.commune.trim();
        const key = normalizeKey(clean);
        portalSpotId = `${PORTAL_ID}-${slugifySector(clean) || "local"}`;

        let portalDept = extractDeptCode(
          (localisation as { codePostal?: string; departement?: string })
            .codePostal ||
            (localisation as { codePostal?: string; departement?: string })
              .departement
        );

        const knownMatch = COMMUNES_REPERES_HDF.find(
          (c) => normalizeKey(c.nom) === key
        );
        if (!portalDept && knownMatch) {
          portalDept = knownMatch.dept;
        }

        if (!portalDept && supabase) {
          try {
            const { data: comRow } = await supabase
              .from("communes")
              .select("code_postal, departement, code_insee")
              .ilike("name", clean)
              .limit(1)
              .maybeSingle();

            if (comRow) {
              portalDept = extractDeptCode(
                (comRow as { code_postal?: string; departement?: string; code_insee?: string })
                  .code_postal ||
                  (comRow as { code_postal?: string; departement?: string; code_insee?: string })
                    .code_insee ||
                  (comRow as { code_postal?: string; departement?: string; code_insee?: string })
                    .departement
              );
            }
          } catch {
            // Repli silencieux
          }
        }

        if (key) {
          excludedKeys.add(key);
          portalSpot = {
            id: portalSpotId,
            nom: clean,
            dept: portalDept,
            zone: `Commune active • ${localisation.lat.toFixed(
              2
            )}°, ${localisation.lon.toFixed(2)}°`,
            lat: localisation.lat,
            lon: localisation.lon,
          };
        }
      }

      const famousPicks = selectBalancedFamousSpots(excludedKeys, 6);
      const list: SpotTarget[] = [
        ...(portalSpot ? [portalSpot] : []),
        ...famousPicks,
      ];

      if (controller.signal.aborted) return;

      setSpots(list);

      if (list.length === 0) {
        setLoadingInitial(false);
        setRefreshing(false);
        return;
      }

      const defaultId = portalSpotId || list[0].id;
      setSelectedId((prev) =>
        prev &&
        (list.some((s) => s.id === prev) ||
          prev === GEO_ID ||
          prev === SEARCH_ID)
          ? prev
          : defaultId
      );

      try {
        const extraPromises: Promise<void>[] = [];
        if (geoCoords) {
          extraPromises.push(
            fetchGeolocSecteur(geoCoords.lat, geoCoords.lon, controller.signal)
              .then((built) => {
                if (!controller.signal.aborted) setGeoSecteur(built);
              })
              .catch(() => {})
          );
        }
        if (searchedTarget) {
          extraPromises.push(
            fetchWeatherAtCoords(
              searchedTarget.id,
              searchedTarget.nom,
              searchedTarget.dept,
              searchedTarget.zone,
              searchedTarget.lat,
              searchedTarget.lon,
              controller.signal
            )
              .then((built) => {
                if (!controller.signal.aborted) setSearchedSecteur(built);
              })
              .catch(() => {})
          );
        }

        const [fetched] = await Promise.all([
          Promise.all(
            list.map((sp) =>
              fetchWeatherAtCoords(
                sp.id,
                sp.nom,
                sp.dept,
                sp.zone,
                sp.lat,
                sp.lon,
                controller.signal
              )
            )
          ),
          ...extraPromises,
        ]);

        if (!controller.signal.aborted) {
          setSecteurs(fetched);
        }
      } catch (e) {
        if (!controller.signal.aborted) {
          setError(
            e instanceof Error
              ? e.message
              : "Données météo indisponibles pour le moment."
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoadingInitial(false);
          setRefreshing(false);
        }
      }
    },
    [localisation, geoCoords, searchedTarget]
  );

  useEffect(() => {
    loadSpotsAndWeather(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [loadSpotsAndWeather]);

  useEffect(() => {
    const q = cityQuery.trim();
    if (q.length < 2) {
      setSuggestions([]);
      setSearchLoading(false);
      return;
    }

    const controller = new AbortController();
    setSearchLoading(true);
    setCityError(null);

    const timer = setTimeout(async () => {
      try {
        const results = await searchCommunesFr(q, controller.signal);
        if (!controller.signal.aborted) {
          setSuggestions(results);
          setSearchOpen(true);
        }
      } catch {
        if (!controller.signal.aborted) {
          setSuggestions([]);
        }
      } finally {
        if (!controller.signal.aborted) {
          setSearchLoading(false);
        }
      }
    }, 280);

    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [cityQuery]);

  async function handleSelectSuggestion(item: CommuneSuggestion) {
    setSearchOpen(false);
    setCityError(null);
    setCityLoading(true);
    setCityQuery(item.name);

    const dept = extractDeptCode(item.postcode || item.admin2);
    const zoneLabel = `${formatSuggestionMeta(
      item
    )} • ${item.latitude.toFixed(2)}°, ${item.longitude.toFixed(2)}°`;

    const target: SpotTarget = {
      id: SEARCH_ID,
      nom: item.name,
      dept,
      zone: zoneLabel,
      lat: item.latitude,
      lon: item.longitude,
    };

    try {
      const built = await fetchWeatherAtCoords(
        target.id,
        target.nom,
        target.dept,
        target.zone,
        target.lat,
        target.lon
      );
      setSearchedTarget(target);
      setSearchedSecteur(built);
      setSelectedId(SEARCH_ID);
    } catch (err) {
      setCityError(
        err instanceof Error
          ? err.message
          : "Impossible de charger la météo de cette commune."
      );
    } finally {
      setCityLoading(false);
    }
  }

  async function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    const q = cityQuery.trim();
    if (q.length < 2) return;

    if (suggestions.length > 0) {
      await handleSelectSuggestion(suggestions[0]);
      return;
    }

    setCityLoading(true);
    setCityError(null);
    try {
      const results = await searchCommunesFr(q);
      if (results.length > 0) {
        await handleSelectSuggestion(results[0]);
      } else {
        setCityError(`Aucune commune trouvée pour « ${q} ».`);
      }
    } catch {
      setCityError("Erreur lors de la recherche de commune.");
    } finally {
      setCityLoading(false);
    }
  }

  function handleClearSearch() {
    setCityQuery("");
    setSuggestions([]);
    setSearchOpen(false);
    setCityError(null);
    setSearchedTarget(null);
    setSearchedSecteur(null);
    if (selectedId === SEARCH_ID) {
      setSelectedId(spots[0]?.id ?? "");
    }
  }

  function handleLocateMe() {
    setGeoError(null);

    if (typeof window === "undefined" || !("geolocation" in navigator)) {
      setGeoError(
        "La géolocalisation n'est pas prise en charge par ce navigateur."
      );
      return;
    }

    setGeoLoading(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const coords = { lat: pos.coords.latitude, lon: pos.coords.longitude };
        try {
          const built = await fetchGeolocSecteur(coords.lat, coords.lon);
          setGeoCoords(coords);
          setGeoSecteur(built);
          setSelectedId(GEO_ID);
        } catch (err) {
          setGeoError(
            err instanceof Error
              ? err.message
              : "Erreur lors de la récupération de la météo locale."
          );
        } finally {
          setGeoLoading(false);
        }
      },
      (err) => {
        setGeoLoading(false);
        if (err.code === err.PERMISSION_DENIED) {
          setGeoError(
            "Accès à la position refusé. Autorisez la géolocalisation dans votre navigateur pour utiliser ce mode."
          );
        } else {
          setGeoError("Impossible de déterminer votre position actuelle.");
        }
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 0 }
    );
  }

  const secteur: SecteurMeteo | null =
    selectedId === SEARCH_ID && searchedSecteur
      ? searchedSecteur
      : selectedId === GEO_ID && geoSecteur
        ? geoSecteur
        : secteurs.find((s) => s.id === selectedId) ?? secteurs[0] ?? null;

  const maxRafaleZone = useMemo(() => {
    const candidates = [
      ...secteurs.map((s) => ({
        val: s.actuel.rafalesKmh,
        nom: formatCommuneWithDept(s.nom, s.dept),
      })),
      ...(secteur
        ? [
            {
              val: secteur.actuel.rafalesKmh,
              nom: formatCommuneWithDept(secteur.nom, secteur.dept),
            },
          ]
        : []),
    ];
    if (candidates.length === 0) return { maxRafale: 0, secteurMax: "" };
    const top = candidates.reduce((best, cur) =>
      cur.val > best.val ? cur : best
    );
    return { maxRafale: top.val, secteurMax: top.nom };
  }, [secteurs, secteur]);

  const vigilances = useMemo(() => {
    if (!secteur) return [];
    return buildDynamicVigilances(
      secteur,
      maxRafaleZone.maxRafale,
      maxRafaleZone.secteurMax
    );
  }, [secteur, maxRafaleZone]);

  const nowHHMM = new Date().toTimeString().slice(0, 5);
  const isCurrentNight = secteur
    ? isNightAtTime(
        nowHHMM,
        secteur.daily[0]?.leverSoleil,
        secteur.daily[0]?.coucherSoleil
      )
    : false;

  const upcomingHourly = secteur ? getUpcomingHourly(secteur.hourly, 16) : [];
  const obsLabel = secteur ? formatObservationTime(secteur.observationTime) : "";

  return (
    <div className="bg-sable text-ink font-sans min-h-screen">
      {/* Bandeau compact en dégradé bleu azur (cohérent avec Agenda) */}
      <section className="bg-gradient-to-br from-[#0EA5E9] via-meteo to-[#0369A1] text-white shadow-sm">
        <div className="max-w-6xl mx-auto px-4 py-4 sm:py-6 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl sm:text-4xl font-extrabold tracking-tight text-white leading-tight">
              Votre météo locale
            </h1>
            <p className="text-white/90 mt-1 text-small sm:text-body max-w-2xl leading-snug">
              Prévisions, créneaux secs, vigilances et conditions au fil de la
              journée.
            </p>
          </div>

          <button
            type="button"
            onClick={() => loadSpotsAndWeather(true)}
            disabled={refreshing || loadingInitial}
            className="min-h-10 inline-flex items-center gap-2 px-4 py-2 rounded-control bg-white text-meteo hover:bg-meteo-tint disabled:opacity-60 text-small font-display font-extrabold shadow-card transition cursor-pointer shrink-0"
          >
            <RefreshCw
              className={`w-4 h-4 ${refreshing ? "animate-spin" : ""}`}
              aria-hidden
            />
            <span>{refreshing ? "Actualisation..." : "Actualiser"}</span>
          </button>
        </div>
        <div className="h-1 w-full bg-gradient-to-r from-[#38BDF8] via-white/70 to-[#0284C7]" />
      </section>

      <main className="max-w-6xl mx-auto px-4 py-5 sm:py-7 space-y-5">
        {error && (
          <div className="rounded-card bg-surface border border-amber/60 p-6 text-body text-ink font-semibold shadow-card">
            {error}
          </div>
        )}

        {loadingInitial && !secteur && !error && (
          <div className="rounded-card bg-surface p-8 text-body font-semibold text-ink shadow-card">
            Chargement du bulletin météorologique...
          </div>
        )}

        {secteur && (
          <>
            {/* Sélecteur de commune moderne */}
            <section className="rounded-card bg-surface p-4 sm:p-5 shadow-card space-y-4">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-small font-display font-bold text-ink flex items-center gap-1.5">
                  <MapPin className="w-4 h-4 text-meteo" aria-hidden />
                  <span>Commune repère ou recherche</span>
                </span>
                <span className="text-xs font-semibold text-ink-soft tabular-nums">
                  {secteur.zone}
                  {obsLabel ? ` • ${obsLabel}` : ""}
                </span>
              </div>

              <div className="relative max-w-xl">
                <form
                  onSubmit={handleSearchSubmit}
                  className="flex items-center gap-2"
                >
                  <div className="relative flex-1 flex items-center">
                    <Search
                      className="w-4 h-4 text-meteo absolute left-3.5 pointer-events-none"
                      aria-hidden
                    />
                    <input
                      type="text"
                      value={cityQuery}
                      onFocus={() => {
                        if (suggestions.length > 0) setSearchOpen(true);
                      }}
                      onChange={(e) => setCityQuery(e.target.value)}
                      placeholder="Rechercher une commune..."
                      aria-label="Rechercher une commune"
                      className="w-full min-h-11 pl-10 pr-9 py-2 rounded-control bg-sable border border-line/80 text-small font-semibold text-ink placeholder:text-ink-soft/75 focus:bg-surface focus:border-meteo focus:outline-none transition"
                    />
                    {cityQuery && (
                      <button
                        type="button"
                        onClick={handleClearSearch}
                        aria-label="Effacer la recherche de commune"
                        className="p-1.5 rounded-control text-ink-soft hover:text-ink cursor-pointer absolute right-1.5"
                      >
                        <X className="w-4 h-4" aria-hidden />
                      </button>
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={cityLoading || cityQuery.trim().length < 2}
                    className="min-h-11 px-4 py-2 rounded-control bg-meteo text-white hover:brightness-110 disabled:opacity-50 text-small font-display font-bold transition cursor-pointer shrink-0 shadow-xs"
                  >
                    {cityLoading ? "..." : "Voir"}
                  </button>
                </form>

                {searchOpen && (searchLoading || suggestions.length > 0) && (
                  <div
                    role="listbox"
                    aria-label="Suggestions de communes"
                    className="mt-1.5 rounded-control bg-surface border border-line shadow-card overflow-hidden z-20"
                  >
                    {searchLoading && suggestions.length === 0 ? (
                      <div className="px-4 py-2.5 text-small text-ink-soft">
                        Recherche de communes...
                      </div>
                    ) : (
                      suggestions.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => handleSelectSuggestion(item)}
                          className="w-full px-4 py-2.5 text-left flex items-center justify-between gap-2 text-small hover:bg-sable transition cursor-pointer border-b last:border-b-0 border-line/70"
                        >
                          <span className="font-display font-bold text-ink">
                            {item.name}
                          </span>
                          <span className="text-ink-soft shrink-0">
                            {formatSuggestionMeta(item)}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleLocateMe}
                  disabled={geoLoading}
                  className={`min-h-10 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs sm:text-small font-display font-bold transition cursor-pointer tabular-nums ${
                    selectedId === GEO_ID
                      ? "bg-meteo text-white shadow-sm"
                      : "bg-sable hover:bg-meteo-tint text-ink"
                  }`}
                >
                  <LocateFixed className="w-4 h-4" aria-hidden />
                  {geoLoading
                    ? "Localisation..."
                    : geoSecteur
                      ? `${formatCommuneWithDept(
                          geoSecteur.nom,
                          geoSecteur.dept
                        )} • ${geoSecteur.actuel.temp}°`
                      : "Ma position"}
                </button>

                {searchedSecteur && (
                  <button
                    type="button"
                    onClick={() => setSelectedId(SEARCH_ID)}
                    className={`min-h-10 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs sm:text-small font-display font-bold transition cursor-pointer tabular-nums ${
                      selectedId === SEARCH_ID
                        ? "bg-meteo text-white shadow-sm"
                        : "bg-sable hover:bg-meteo-tint text-ink"
                    }`}
                  >
                    <Search className="w-3.5 h-3.5" aria-hidden />
                    {formatCommuneWithDept(
                      searchedSecteur.nom,
                      searchedSecteur.dept
                    )}{" "}
                    • {searchedSecteur.actuel.temp}°
                  </button>
                )}

                {secteurs.map((s) => {
                  const active =
                    s.id === secteur.id &&
                    selectedId !== GEO_ID &&
                    selectedId !== SEARCH_ID;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setSelectedId(s.id)}
                      className={`min-h-10 px-3.5 py-1.5 rounded-full text-xs sm:text-small font-display font-bold transition cursor-pointer tabular-nums ${
                        active
                          ? "bg-meteo text-white shadow-sm"
                          : "bg-sable hover:bg-meteo-tint text-ink"
                      }`}
                    >
                      {formatCommuneWithDept(s.nom, s.dept)} • {s.actuel.temp}°
                    </button>
                  );
                })}
              </div>

              {cityError && (
                <p className="text-small font-semibold text-ink bg-amber-tint/60 border border-amber/40 rounded-control px-3.5 py-2.5">
                  {cityError}
                </p>
              )}

              {geoError && (
                <p className="text-small font-semibold text-ink bg-amber-tint/60 border border-amber/40 rounded-control px-3.5 py-2.5">
                  {geoError}
                </p>
              )}
            </section>

            {/* Carte météo actuelle */}
            <article className="rounded-card bg-gradient-to-br from-surface to-meteo-tint/50 p-6 sm:p-7 shadow-card">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                  <span className="text-xs font-display font-extrabold uppercase tracking-wider text-meteo">
                    En ce moment •{" "}
                    {formatCommuneWithDept(secteur.nom, secteur.dept)}
                    {obsLabel ? ` • ${obsLabel}` : ""}
                  </span>
                  <div className="mt-2 flex flex-wrap items-baseline gap-4">
                    <span className="font-display text-[56px] leading-none font-extrabold tracking-tight text-ink tabular-nums">
                      {secteur.actuel.temp}°C
                    </span>
                    <span className="text-body font-semibold text-ink-soft tabular-nums">
                      Ressenti {secteur.actuel.ressenti}°C
                    </span>
                  </div>
                  <p className="text-h2 font-display font-bold text-ink mt-2">
                    {secteur.actuel.weather.label}
                  </p>
                </div>

                <div className="flex h-20 w-20 items-center justify-center rounded-3xl bg-white shadow-card self-start sm:self-center">
                  <WeatherIcon
                    icon={secteur.actuel.weather.icon}
                    label={secteur.actuel.weather.label}
                    isNight={isCurrentNight}
                    className="h-14 w-14"
                  />
                </div>
              </div>

              <div className="mt-5 pt-4 border-t border-line/70 flex flex-wrap items-center justify-between gap-3 text-small text-ink-soft font-semibold tabular-nums">
                <span className="inline-flex items-center gap-1.5 text-ink">
                  <Sunrise className="w-4 h-4 text-amber" aria-hidden />
                  Lever {secteur.daily[0]?.leverSoleil}
                </span>
                <span className="inline-flex items-center gap-1.5 text-ink">
                  <Sunset className="w-4 h-4 text-meteo" aria-hidden />
                  Coucher {secteur.daily[0]?.coucherSoleil}
                </span>
                <span className="rounded-full bg-amber-tint px-3 py-0.5 text-xs font-display font-extrabold text-amber-ink">
                  UV max {secteur.daily[0]?.uvMax}
                </span>
              </div>
            </article>

            {/* Vent & Créneaux secs */}
            <section className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <article className="rounded-card bg-surface p-6 shadow-card flex flex-col justify-between">
                <div>
                  <h2 className="font-display text-h2 font-extrabold text-ink flex items-center gap-2">
                    <Wind className="w-5 h-5 text-meteo shrink-0" aria-hidden />
                    <span>Vent &amp; rafales</span>
                  </h2>
                  <div className="mt-3 flex items-baseline gap-2.5">
                    <span className="font-display text-3xl font-extrabold text-ink tabular-nums">
                      {secteur.actuel.rafalesKmh} km/h
                    </span>
                    <span className="text-small font-semibold text-ink-soft">
                      en rafales
                    </span>
                  </div>
                  <p className="text-body text-ink-soft mt-1.5 tabular-nums">
                    Vent moyen{" "}
                    <strong className="text-ink">
                      {secteur.actuel.ventKmh} km/h
                    </strong>{" "}
                    • Secteur{" "}
                    <strong className="text-ink">
                      {secteur.actuel.direction}
                    </strong>
                  </p>
                </div>

                {maxRafaleZone.maxRafale > 0 && (
                  <div className="mt-5 pt-4 border-t border-line/70 text-small text-ink-soft tabular-nums">
                    Pointe observée :{" "}
                    <strong className="text-ink">
                      {maxRafaleZone.maxRafale} km/h
                    </strong>{" "}
                    ({maxRafaleZone.secteurMax})
                  </div>
                )}
              </article>

              <article className="rounded-card bg-gradient-to-br from-[#10B981] via-territoire to-[#047857] p-6 shadow-[0_10px_24px_-6px_rgba(5,150,105,0.4)] flex flex-col justify-between text-white">
                <div>
                  <h2 className="font-display text-h2 font-extrabold text-white flex items-center gap-2">
                    <Sparkles className="w-5 h-5 text-white shrink-0" aria-hidden />
                    <span>Créneaux secs (7h – 22h)</span>
                  </h2>
                  {secteur.creneauxSecs.length > 0 ? (
                    <div className="mt-3.5 flex flex-wrap gap-2">
                      {secteur.creneauxSecs.map((slot) => (
                        <span
                          key={slot}
                          className="px-3.5 py-1.5 rounded-full bg-white/20 backdrop-blur-sm border border-white/25 text-white text-small font-display font-bold tabular-nums"
                        >
                          {slot}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-3 text-body font-semibold text-white/90">
                      Temps humide dominant aujourd&apos;hui sur ce secteur.
                    </p>
                  )}
                </div>

                <div className="mt-5 pt-4 border-t border-white/20">
                  <Link
                    href="/sortir/plan-b-meteo/"
                    className="min-h-10 inline-flex items-center gap-1.5 text-small font-display font-bold text-white hover:underline"
                  >
                    Idées de sorties adaptées{" "}
                    <ArrowUpRight className="w-4 h-4" aria-hidden />
                  </Link>
                </div>
              </article>
            </section>

            {/* Vigilances & Qualité de l'air */}
            <section className="rounded-card bg-surface border border-amber/40 p-6 shadow-card space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <h2 className="font-display text-h2 font-extrabold text-ink flex items-center gap-2">
                  <ShieldAlert
                    className="w-5 h-5 text-amber shrink-0"
                    aria-hidden
                  />
                  <span>
                    Vigilance, gel &amp; qualité de l&apos;air
                  </span>
                </h2>

                <div className="inline-flex items-center gap-2 rounded-full bg-sable px-3.5 py-1.5 text-xs sm:text-small text-ink-soft tabular-nums">
                  <Compass
                    className="w-4 h-4 text-meteo shrink-0"
                    aria-hidden
                  />
                  <span>
                    Air <strong className="text-ink">{secteur.air.niveau}</strong>{" "}
                    (IQA{" "}
                    <strong className="text-meteo">{secteur.air.aqi}</strong>)
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {vigilances.map((v, idx) => (
                  <div
                    key={idx}
                    className="rounded-control bg-sable p-4"
                  >
                    <p className="text-body font-display font-bold text-ink">
                      {v.titre}
                    </p>
                    <p className="text-small text-ink-soft mt-1 leading-relaxed">
                      {v.conseil}
                    </p>
                  </div>
                ))}
              </div>
            </section>

            {/* Évolution heure par heure */}
            <section className="rounded-card bg-surface p-6 shadow-card">
              <div className="flex items-center justify-between gap-2 mb-4 flex-wrap">
                <h2 className="font-display text-h2 font-extrabold text-ink flex items-center gap-2">
                  <Sun className="w-5 h-5 text-amber shrink-0" aria-hidden />
                  <span>
                    Évolution heure par heure —{" "}
                    {formatCommuneWithDept(secteur.nom, secteur.dept)}
                  </span>
                </h2>
                <span className="text-xs font-semibold text-ink-soft">
                  Prochaines 24h
                </span>
              </div>

              <div className="flex gap-3 overflow-x-auto pb-2">
                {upcomingHourly.map((h, idx) => (
                  <div
                    key={`${h.heure}-${idx}`}
                    className="min-w-[112px] shrink-0 rounded-2xl bg-sable p-3.5 text-center flex flex-col items-center tabular-nums"
                  >
                    <span className="text-small font-display font-bold text-ink">
                      {h.heure}
                    </span>
                    <div className="my-1.5 flex h-12 w-12 items-center justify-center rounded-2xl bg-white shadow-xs">
                      <WeatherIcon
                        icon={h.weather.icon}
                        label={h.weather.label}
                        isNight={isNightAtTime(
                          h.heure,
                          secteur.daily[0]?.leverSoleil,
                          secteur.daily[0]?.coucherSoleil
                        )}
                        className="h-9 w-9"
                      />
                    </div>
                    <span className="font-display text-h2 font-extrabold text-ink leading-tight">
                      {h.temp}°
                    </span>
                    <span className="text-xs text-ink-soft truncate w-full mt-0.5">
                      {h.weather.label}
                    </span>
                    <span className="text-xs font-display font-bold text-meteo inline-flex items-center gap-1 mt-1">
                      <Droplets className="w-3.5 h-3.5" aria-hidden />{" "}
                      {h.pluieProb}%
                    </span>
                  </div>
                ))}
              </div>
            </section>

            {/* Tendance sur 7 jours */}
            <section className="rounded-card bg-surface p-6 shadow-card">
              <h2 className="font-display text-h2 font-extrabold text-ink mb-4 flex items-center gap-2">
                <CloudRain
                  className="w-5 h-5 text-meteo shrink-0"
                  aria-hidden
                />
                <span>
                  Tendance sur 7 jours —{" "}
                  {formatCommuneWithDept(secteur.nom, secteur.dept)}
                </span>
              </h2>

              <div className="divide-y divide-line/70">
                {secteur.daily.map((d, idx) => (
                  <div
                    key={d.date}
                    className="py-3.5 flex flex-wrap items-center justify-between gap-3 text-body tabular-nums"
                  >
                    <div className="w-32 font-display font-bold text-ink capitalize">
                      {formatDayFr(d.date, idx)}
                    </div>
                    <div className="flex-1 min-w-[150px] text-ink font-semibold flex items-center gap-3">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sable">
                        <WeatherIcon
                          icon={d.weather.icon}
                          label={d.weather.label}
                          className="h-7 w-7"
                        />
                      </span>
                      <span>{d.weather.label}</span>
                    </div>
                    <div className="flex items-center gap-4 text-small font-semibold text-ink-soft">
                      <span className="inline-flex items-center gap-1 text-meteo">
                        <Droplets className="w-4 h-4" aria-hidden />{" "}
                        {d.pluieProb}% ({d.pluieMm} mm)
                      </span>
                      <span className="inline-flex items-center gap-1 text-ink">
                        <Wind
                          className="w-4 h-4 text-meteo"
                          aria-hidden
                        />{" "}
                        {d.rafalesMax} km/h
                      </span>
                    </div>
                    <div className="w-24 text-right font-display font-extrabold">
                      <span className="text-ink-soft mr-2">{d.tempMin}°</span>
                      <span className="text-ink">{d.tempMax}°</span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
