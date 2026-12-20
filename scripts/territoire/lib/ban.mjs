// lib/ban.mjs : Géocodage et vérification d'adresse via l'API Géocodage Géoplateforme (BAN)
import { cleanText } from "./formatters.mjs";
import { fetchWithRetry } from "./io.mjs";

const BAN_ENDPOINT = "https://data.geopf.fr/geocodage/search";
const BAN_CACHE_NAMESPACE = "ban-geocodage-v2";
const BAN_CACHE_MAX_AGE_MS = 14 * 24 * 3600 * 1000;

function sanitizeBanQuery(raw) {
  const cleaned = cleanText(raw || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[^\p{L}\p{N}\s,'’./-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);

  // Évite les requêtes purement numériques courtes ou trop courtes pour l'autocomplete/search BAN
  if (cleaned.length < 3) return "";
  if (/^\d+$/.test(cleaned) && cleaned.length < 5) return "";
  return cleaned;
}

function normalizeCitycode(raw) {
  const code = cleanText(raw || "").toUpperCase();
  if (/^(?:\d{5}|2[AB]\d{3})$/.test(code)) return code;
  return "";
}

function normalizePostcode(raw) {
  const cp = cleanText(raw || "");
  return /^\d{5}$/.test(cp) ? cp : "";
}

function emptyResult(adresseNormalisee, codePostalFallback) {
  return {
    valide: false,
    adresseNormalisee: adresseNormalisee || null,
    codePostal: codePostalFallback || null,
    latitude: null,
    longitude: null,
  };
}

async function queryBan({ q, citycode, postcode, label }) {
  const params = new URLSearchParams({
    q,
    limit: "3",
  });
  if (citycode) {
    params.set("citycode", citycode);
  } else if (postcode) {
    params.set("postcode", postcode);
  }

  const url = `${BAN_ENDPOINT}?${params.toString()}`;
  const res = await fetchWithRetry(url, {
    retries: 0,
    timeoutMs: 6000,
    label,
    cacheNamespace: BAN_CACHE_NAMESPACE,
    cacheMaxAgeMs: BAN_CACHE_MAX_AGE_MS,
  });
  return res.json();
}

export async function geocodeAndVerifyCommune({
  adresse,
  codeInsee,
  codePostalFallback = null,
}) {
  const rawQuery = cleanText(adresse || "");
  const query = sanitizeBanQuery(rawQuery);
  const citycode = normalizeCitycode(codeInsee);
  const postcode = normalizePostcode(codePostalFallback);

  if (!query) {
    return emptyResult(rawQuery, codePostalFallback);
  }

  const label = `BAN Geocodage (${citycode || "sans-insee"})`;

  try {
    let json = null;
    try {
      json = await queryBan({ q: query, citycode, postcode, label });
    } catch (err) {
      const isBadRequest = /\bHTTP 400\b/.test(String(err?.message || ""));
      if (!isBadRequest || !citycode) {
        throw err;
      }
      // Repli sans citycode (avec code postal si disponible) si Géoplateforme rejette le filtre commune
      json = await queryBan({ q: query, citycode: "", postcode, label });
    }

    const features = Array.isArray(json?.features) ? json.features : [];
    const matching = features.find((f) => {
      const props = f?.properties || {};
      return !citycode || cleanText(props.citycode) === citycode;
    });

    if (!matching) {
      return emptyResult(query, codePostalFallback);
    }

    const props = matching.properties || {};
    const coords = matching.geometry?.coordinates;
    const lon =
      Array.isArray(coords) && typeof coords[0] === "number" ? coords[0] : null;
    const lat =
      Array.isArray(coords) && typeof coords[1] === "number" ? coords[1] : null;

    return {
      valide: true,
      adresseNormalisee: cleanText(props.label || query),
      codePostal: cleanText(props.postcode || codePostalFallback || "") || null,
      latitude: lat !== null ? Number(lat.toFixed(6)) : null,
      longitude: lon !== null ? Number(lon.toFixed(6)) : null,
    };
  } catch {
    return emptyResult(query, codePostalFallback);
  }
}
