import { fetchWithRetry } from "./io.mjs";

function getCommuneCode(c) {
  return String(c?.code || c?.codeInsee || c?.insee || "")
    .trim()
    .toUpperCase();
}

export function haversineKm(lat1, lon1, lat2, lon2) {
  if (
    typeof lat1 !== "number" ||
    typeof lon1 !== "number" ||
    typeof lat2 !== "number" ||
    typeof lon2 !== "number" ||
    !Number.isFinite(lat1) ||
    !Number.isFinite(lon1) ||
    !Number.isFinite(lat2) ||
    !Number.isFinite(lon2)
  ) {
    return Infinity;
  }
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function findNearestCommuneByCentroid(lat, lon, communesBase) {
  let nearest = null;
  let minDist = Infinity;
  for (const c of communesBase || []) {
    const d = haversineKm(lat, lon, c.lat, c.lon);
    if (d < minDist) {
      minDist = d;
      nearest = c;
    }
  }
  return nearest;
}

/**
 * Résout la commune exacte à partir de coordonnées (lat, lon) via geo.api.gouv.fr
 * avec mise en cache par grille arrondie (~100 m), et repli sur le centroïde le plus proche.
 */
export async function resolveCommuneByCoords(
  lat,
  lon,
  communesBase,
  cache = new Map()
) {
  if (
    typeof lat !== "number" ||
    typeof lon !== "number" ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon)
  ) {
    return null;
  }

  const byCode = new Map(
    (communesBase || [])
      .map((c) => [getCommuneCode(c), c])
      .filter(([k]) => Boolean(k))
  );
  const key = `${lat.toFixed(3)},${lon.toFixed(3)}`;

  if (!cache.has(key)) {
    const task = (async () => {
      try {
        const res = await fetchWithRetry(
          `https://geo.api.gouv.fr/communes?lat=${encodeURIComponent(
            lat
          )}&lon=${encodeURIComponent(lon)}&fields=code&limit=1`,
          {
            retries: 1,
            timeoutMs: 8000,
            label: `Geo commune coords (${key})`,
            cacheNamespace: "geo-commune-coords-v1",
            cacheMaxAgeMs: 7 * 24 * 3600 * 1000,
          }
        );
        const list = await res.json();
        return Array.isArray(list) && list[0]?.code
          ? String(list[0].code).trim().toUpperCase()
          : null;
      } catch {
        return null;
      }
    })();
    cache.set(key, task);
  }

  const resolvedCode = await cache.get(key);
  if (resolvedCode && byCode.has(resolvedCode)) {
    return byCode.get(resolvedCode);
  }

  return findNearestCommuneByCentroid(lat, lon, communesBase);
}
