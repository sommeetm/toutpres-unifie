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

export function roundDistanceKm(dist) {
  return Number.isFinite(dist) ? Math.round(dist * 10) / 10 : null;
}

/**
 * Rattache à chaque commune les fiches situées à proximité (hors commune d'origine)
 * selon un rayon max (ou un quota par type/famille) et trie par distance croissante.
 */
export function attachProximityServices({
  communesBase,
  directItems,
  defaultRadiusKm = 25,
  maxItems = 8,
  quotasByFamily = null,
  getFamily = (item) => item.famille || item.type || "default",
  buildProximityItem,
}) {
  const byInsee = new Map();

  for (const commune of communesBase) {
    const communeCode = getCommuneCode(commune);
    if (!communeCode) continue;

    const localItems = directItems.filter(
      (item) =>
        String(item.implantationCommuneInsee || "").trim().toUpperCase() ===
        communeCode
    );

    const familyCounts = {};
    const candidates = directItems
      .filter(
        (item) =>
          String(item.implantationCommuneInsee || "").trim().toUpperCase() !==
          communeCode
      )
      .map((item) => ({
        item,
        dist: haversineKm(commune.lat, commune.lon, item.latitude, item.longitude),
      }))
      .filter((entry) => Number.isFinite(entry.dist))
      .sort((a, b) => a.dist - b.dist);

    const attached = [];
    for (const { item, dist } of candidates) {
      if (attached.length >= maxItems) break;
      const fam = getFamily(item);
      const quotaCfg = quotasByFamily?.[fam];
      const maxForFam = Array.isArray(quotaCfg) ? quotaCfg[0] : Infinity;
      const maxRadius = Array.isArray(quotaCfg) ? quotaCfg[1] : defaultRadiusKm;

      if (dist > maxRadius) continue;
      if ((familyCounts[fam] || 0) >= maxForFam) continue;

      familyCounts[fam] = (familyCounts[fam] || 0) + 1;
      const sameEpci =
        Boolean(commune.epciCode) &&
        Boolean(item.epciCode) &&
        commune.epciCode === item.epciCode;
      const distanceKm = roundDistanceKm(dist);

      attached.push(
        buildProximityItem({
          commune: { ...commune, code: communeCode },
          item,
          distanceKm,
          sameEpci,
        })
      );
    }

    const combined = [...localItems, ...attached].sort((a, b) => {
      const dA = typeof a.distanceKm === "number" ? a.distanceKm : Infinity;
      const dB = typeof b.distanceKm === "number" ? b.distanceKm : Infinity;
      if (dA !== dB) return dA - dB;
      if (Boolean(a.communeStrict) !== Boolean(b.communeStrict)) {
        return a.communeStrict ? -1 : 1;
      }
      return String(a.nom || "").localeCompare(String(b.nom || ""), "fr");
    });

    if (combined.length > 0) {
      byInsee.set(communeCode, combined);
    }
  }

  return byInsee;
}
