import { cleanText } from "./formatters.mjs";
import { fetchWithRetry } from "./io.mjs";

const REGION_SLUG_BY_CODE = {
  "11": "idf",
  "24": "cvl",
  "27": "bfc",
  "28": "nor",
  "32": "hdf",
  "44": "ges",
  "52": "pdl",
  "53": "bre",
  "75": "naq",
  "76": "occ",
  "84": "ara",
  "93": "pac",
  "94": "cor",
};

const deptMetaCache = new Map();

export function normalizeDeptCode(deptCode) {
  return cleanText(String(deptCode ?? "")).toUpperCase();
}

export async function resolveDepartementMeta(deptCode) {
  const code = normalizeDeptCode(deptCode);
  if (!code) {
    throw new Error("Code département manquant");
  }
  if (deptMetaCache.has(code)) {
    return deptMetaCache.get(code);
  }

  const task = (async () => {
    try {
      const res = await fetchWithRetry(
        `https://geo.api.gouv.fr/departements/${encodeURIComponent(
          code
        )}?fields=code,nom,codeRegion`,
        {
          retries: 2,
          timeoutMs: 10000,
          label: `Geo departement (${code})`,
          cacheNamespace: "geo-departements-v1",
          cacheMaxAgeMs: 7 * 24 * 3600 * 1000,
        }
      );
      const json = await res.json();
      const regionCode = String(json?.codeRegion || "").trim();
      const regionSlug = REGION_SLUG_BY_CODE[regionCode] || null;
      return {
        code,
        nom: json?.nom || `Département ${code}`,
        regionCode: regionCode || null,
        regionSlug,
        datatourismeCsvTitle: regionSlug
          ? `datatourisme-reg-${regionSlug}.csv`
          : null,
      };
    } catch {
      return {
        code,
        nom: `Département ${code}`,
        regionCode: null,
        regionSlug: null,
        datatourismeCsvTitle: null,
      };
    }
  })();

  deptMetaCache.set(code, task);
  return task;
}

export const COLLECTOR_DEFAULTS = {
  proximityRadiusKm: 25,
  maxProximityItems: 8,
  tourismeMinDirect: 60,
  tourismeQuotas: {
    office: [2, 45],
    maison_tourisme: [1, 45],
    hebergement: [3, 25],
    camping: [2, 35],
  },
};
