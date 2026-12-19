import { MANUAL_SERVICES } from "./manual.services";
import type { CategoryId, CommuneRef, ServiceItem } from "./types";

interface DeptIndexEntry {
  insee: string;
  nom: string;
  codePostal: string;
  epciCode?: string;
  lat: number;
  lon: number;
}

interface DeptIndexPayload {
  updatedAt: string;
  communes: DeptIndexEntry[];
}

interface CommuneSnapshotPayload {
  insee: string;
  services: ServiceItem[];
}

const indexCache = new Map<string, DeptIndexEntry[]>();
const missingIndexCache = new Set<string>();
const communeCache = new Map<string, ServiceItem[]>();
const MAX_COMMUNE_CACHE = 120;
const NEIGHBOR_CONCURRENCY = 6;

export function distanceKm(
  lat1: number,
  lon1: number,
  lat2?: number | null,
  lon2?: number | null
): number {
  if (typeof lat2 !== "number" || typeof lon2 !== "number") return Number.POSITIVE_INFINITY;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function normalizeText(s: string): string {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function getBasePath(): string {
  return (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/$/, "");
}

function rememberCommune(cacheKey: string, services: ServiceItem[]) {
  if (communeCache.size >= MAX_COMMUNE_CACHE) {
    const firstKey = communeCache.keys().next().value;
    if (firstKey) communeCache.delete(firstKey);
  }
  communeCache.set(cacheKey, services);
}

async function loadDeptIndex(deptCode: string): Promise<DeptIndexEntry[]> {
  const key = deptCode.trim().toLowerCase();
  if (!key) return [];
  if (indexCache.has(key)) return indexCache.get(key)!;
  if (missingIndexCache.has(key)) return [];

  try {
    const res = await fetch(`${getBasePath()}/data/territoire/dept-${key}/index.json`, {
      cache: "force-cache",
    });
    if (!res.ok) {
      missingIndexCache.add(key);
      return [];
    }
    const data = (await res.json()) as DeptIndexPayload;
    const rows = Array.isArray(data?.communes) ? data.communes : [];
    indexCache.set(key, rows);
    return rows;
  } catch {
    missingIndexCache.add(key);
    return [];
  }
}

async function loadCommuneServices(deptCode: string, insee: string): Promise<ServiceItem[]> {
  const dept = deptCode.trim().toLowerCase();
  const code = insee.trim().toUpperCase();
  if (!dept || !code) return [];
  const cacheKey = `${dept}:${code}`;
  if (communeCache.has(cacheKey)) return communeCache.get(cacheKey)!;

  try {
    const res = await fetch(
      `${getBasePath()}/data/territoire/dept-${dept}/communes/${code}.json`,
      { cache: "force-cache" }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as CommuneSnapshotPayload;
    const rows = Array.isArray(data?.services) ? data.services : [];
    rememberCommune(cacheKey, rows);
    return rows;
  } catch {
    return [];
  }
}

export async function getTerritoryServices(
  commune: CommuneRef,
  category: "ALL" | CategoryId,
  maxDistanceKm: number | null,
  epciInseeSet?: Set<string>
): Promise<{ items: ServiceItem[]; fromSnapshot: boolean }> {
  const dept = commune.departementCode;
  const ownServices = await loadCommuneServices(dept, commune.insee);

  let neighborServices: ServiceItem[] = [];
  if (typeof maxDistanceKm === "number" && maxDistanceKm > 0) {
    const index = await loadDeptIndex(dept);
    const neighborInsees = index
      .filter((c) => c.insee !== commune.insee)
      .map((c) => ({
        insee: c.insee,
        dist: distanceKm(commune.lat, commune.lon, c.lat, c.lon),
      }))
      .filter((c) => Number.isFinite(c.dist) && c.dist <= maxDistanceKm)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 45)
      .map((c) => c.insee);

    const batches: ServiceItem[][] = [];
    let cursor = 0;
    async function worker() {
      while (cursor < neighborInsees.length) {
        const target = neighborInsees[cursor++];
        batches.push(await loadCommuneServices(dept, target));
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(NEIGHBOR_CONCURRENCY, neighborInsees.length) }, () => worker())
    );
    neighborServices = batches.flat();
  }

  const raw = [...MANUAL_SERVICES, ...ownServices, ...neighborServices];
  const seen = new Set<string>();
  const out: ServiceItem[] = [];

  for (const item of raw) {
    if (category !== "ALL" && item.category !== category) continue;
    const key = [
      item.category,
      normalizeText(item.nom),
      item.codeInsee || "",
      normalizeText(item.adresse).slice(0, 28),
    ].join("|");
    if (!item.nom || seen.has(key)) continue;
    seen.add(key);

    const dist = distanceKm(commune.lat, commune.lon, item.lat, item.lon);
    const prioriteEpci =
      item.category === "decheterie" &&
      Boolean(
        (commune.epciCode && item.epciCode && commune.epciCode === item.epciCode) ||
          (item.codeInsee && epciInseeSet?.has(item.codeInsee))
      );

    out.push({
      ...item,
      distanceKm: Number.isFinite(dist) ? Math.round(dist * 10) / 10 : undefined,
      prioriteEpci,
    });
  }

  const filtered = out
    .filter((i) => {
      if (maxDistanceKm === null || i.isManual || i.codeInsee === commune.insee) return true;
      return typeof i.distanceKm === "number" && i.distanceKm <= maxDistanceKm;
    })
    .sort((a, b) => {
      if (a.isManual !== b.isManual) return a.isManual ? -1 : 1;
      if (a.prioriteEpci !== b.prioriteEpci) return a.prioriteEpci ? -1 : 1;
      const dA = a.distanceKm ?? 9999;
      const dB = b.distanceKm ?? 9999;
      if (Math.abs(dA - dB) > 0.05) return dA - dB;
      return a.nom.localeCompare(b.nom, "fr");
    });

  return {
    items: filtered,
    fromSnapshot: ownServices.length > 0 || neighborServices.length > 0,
  };
}
