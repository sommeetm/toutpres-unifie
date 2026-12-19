import { MANUAL_SERVICES } from "./manual.services";
import type { CategoryId, CommuneRef, ServiceItem, TerritorySnapshot } from "./types";

const memoryCache = new Map<string, TerritorySnapshot>();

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

async function loadDeptSnapshot(deptCode: string): Promise<ServiceItem[]> {
  const key = deptCode.toLowerCase();
  if (memoryCache.has(key)) return memoryCache.get(key)!.services;

  try {
    const res = await fetch(`${getBasePath()}/data/territoire/dept-${key}.json`, {
      cache: "force-cache",
    });
    if (!res.ok) return [];
    const data = (await res.json()) as TerritorySnapshot;
    if (!Array.isArray(data?.services)) return [];
    memoryCache.set(key, data);
    return data.services;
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
  const snapshotRows = await loadDeptSnapshot(commune.departementCode);
  const raw = [...MANUAL_SERVICES, ...snapshotRows];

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

  return { items: filtered, fromSnapshot: snapshotRows.length > 0 };
}
