"use client";

import type { ZoneDataIndex } from "@/types/localisation";

type BriqueDataKey = keyof ZoneDataIndex["fichiers"];

const memoryCache = new Map<string, unknown>();
let indexPromise: Promise<ZoneDataIndex[]> | null = null;

function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export async function chargerIndexZones(): Promise<ZoneDataIndex[]> {
  if (indexPromise) return indexPromise;

  indexPromise = fetch("/data/zones.json")
    .then(async (res) => {
      if (!res.ok) return [];
      const data = await res.json();
      return Array.isArray(data) ? (data as ZoneDataIndex[]) : [];
    })
    .catch(() => []);

  return indexPromise;
}

export async function chargerDonneesProches<T extends { id?: string }>(params: {
  brique: BriqueDataKey;
  lat: number;
  lon: number;
  rayonRechercheKm?: number;
  extractItems?: (rawJson: unknown) => T[];
}): Promise<{ items: T[]; zonesChargees: ZoneDataIndex[] }> {
  const { brique, lat, lon, rayonRechercheKm = 50, extractItems } = params;
  const zones = await chargerIndexZones();

  // Sélectionne les zones qui intersectent le périmètre demandé
  const zonesPertinentes = zones.filter((zone) => {
    if (!zone.fichiers?.[brique]) return false;
    const dist = distanceKm(lat, lon, zone.lat, zone.lon);
    return dist <= zone.rayonKm + rayonRechercheKm;
  });

  // Fallback : si aucune zone n'est dans le rayon immédiat, charger la plus proche disponible
  const cibles =
    zonesPertinentes.length > 0
      ? zonesPertinentes
      : zones
          .filter((z) => Boolean(z.fichiers?.[brique]))
          .sort(
            (a, b) =>
              distanceKm(lat, lon, a.lat, a.lon) -
              distanceKm(lat, lon, b.lat, b.lon)
          )
          .slice(0, 1);

  const seenIds = new Set<string>();
  const items: T[] = [];

  for (const zone of cibles) {
    const url = zone.fichiers[brique];
    if (!url) continue;

    let raw = memoryCache.get(url);
    if (raw === undefined) {
      try {
        const res = await fetch(url);
        if (!res.ok) continue;
        raw = await res.json();
        memoryCache.set(url, raw);
      } catch {
        continue;
      }
    }

    const list = extractItems
      ? extractItems(raw)
      : Array.isArray(raw)
      ? (raw as T[])
      : [];

    for (const item of list) {
      if (item?.id) {
        if (seenIds.has(item.id)) continue;
        seenIds.add(item.id);
      }
      items.push(item);
    }
  }

  return { items, zonesChargees: cibles };
}
