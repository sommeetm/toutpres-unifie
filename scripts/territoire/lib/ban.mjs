// lib/ban.mjs : Géocodage, géocodage inverse et vérification d'adresse via Géoplateforme (BAN)
import { cleanText } from "./formatters.mjs";
import { fetchWithRetry } from "./io.mjs";

const BAN_SEARCH_ENDPOINT = "https://data.geopf.fr/geocodage/search";
const BAN_REVERSE_ENDPOINT = "https://data.geopf.fr/geocodage/reverse";
const BAN_CACHE_NAMESPACE = "ban-geocodage-v3";
const BAN_CACHE_MAX_AGE_MS = 14 * 24 * 3600 * 1000;

function sanitizeBanQuery(raw) {
  const cleaned = cleanText(raw || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[^\p{L}\p{N}\s,'’./-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);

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

function normalizeForCheck(raw) {
  return cleanText(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function hasStreetAddress(address, communeNom = "") {
  const norm = normalizeForCheck(address);
  if (!norm) return false;
  const withoutCp = norm.replace(/\b\d{5}\b/g, " ").trim();
  const normCommune = normalizeForCheck(communeNom);
  const withoutCommune = normCommune
    ? withoutCp.replace(new RegExp(`\\b${normCommune}\\b`, "g"), " ").trim()
    : withoutCp;
  if (!withoutCommune) return false;
  return /\b(rue|avenue|av|boulevard|bd|bvd|route|rte|place|pl|chemin|chem|impasse|imp|allee|all|quai|qu|square|sq|cours|passage|clos|sentier|voie|lotissement|za|zi|parc)\b/.test(
    withoutCommune
  );
}

function hasValidCoords(lat, lon) {
  return (
    typeof lat === "number" &&
    typeof lon === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    (lat !== 0 || lon !== 0)
  );
}

function emptyResult(adresseNormalisee, codePostalFallback) {
  return {
    valide: false,
    hasStreet: false,
    score: 0,
    adresseNormalisee: adresseNormalisee || null,
    codePostal: codePostalFallback || null,
    latitude: null,
    longitude: null,
  };
}

async function queryBanSearch({ q, citycode, postcode, label }) {
  const params = new URLSearchParams({
    q,
    limit: "3",
  });
  if (citycode) {
    params.set("citycode", citycode);
  } else if (postcode) {
    params.set("postcode", postcode);
  }

  const url = `${BAN_SEARCH_ENDPOINT}?${params.toString()}`;
  const res = await fetchWithRetry(url, {
    retries: 0,
    timeoutMs: 6000,
    label,
    cacheNamespace: BAN_CACHE_NAMESPACE,
    cacheMaxAgeMs: BAN_CACHE_MAX_AGE_MS,
  });
  return res.json();
}

export async function reverseGeocodeBan({
  lat,
  lon,
  communeNom = "",
  codePostalFallback = null,
}) {
  if (!hasValidCoords(lat, lon)) {
    return emptyResult(null, codePostalFallback);
  }

  const label = `BAN Reverse (${lat.toFixed(4)},${lon.toFixed(4)})`;

  try {
    const params = new URLSearchParams({
      lat: String(lat),
      lon: String(lon),
      limit: "1",
    });
    const url = `${BAN_REVERSE_ENDPOINT}?${params.toString()}`;
    const res = await fetchWithRetry(url, {
      retries: 0,
      timeoutMs: 6000,
      label,
      cacheNamespace: BAN_CACHE_NAMESPACE,
      cacheMaxAgeMs: BAN_CACHE_MAX_AGE_MS,
    });
    const json = await res.json();
    const first = Array.isArray(json?.features) ? json.features[0] : null;
    const props = first?.properties || {};
    const adresseNormalisee = cleanText(props.label || "") || null;
    const streetOk = Boolean(
      adresseNormalisee && hasStreetAddress(adresseNormalisee, communeNom)
    );

    return {
      valide: streetOk,
      hasStreet: streetOk,
      score: 1,
      adresseNormalisee,
      codePostal: cleanText(props.postcode || codePostalFallback || "") || null,
      latitude: Number(lat.toFixed(6)),
      longitude: Number(lon.toFixed(6)),
    };
  } catch {
    return emptyResult(null, codePostalFallback);
  }
}

export async function geocodeAndVerifyCommune({
  adresse,
  codeInsee,
  codePostalFallback = null,
  communeNom = "",
  minScore = 0.55,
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
      json = await queryBanSearch({ q: query, citycode, postcode, label });
    } catch (err) {
      const isBadRequest = /\bHTTP 400\b/.test(String(err?.message || ""));
      if (!isBadRequest || !citycode) {
        throw err;
      }
      json = await queryBanSearch({ q: query, citycode: "", postcode, label });
    }

    const features = Array.isArray(json?.features) ? json.features : [];
    const matching = features.find((f) => {
      const props = f?.properties || {};
      const cityOk = !citycode || cleanText(props.citycode) === citycode;
      const score = typeof props.score === "number" ? props.score : 0;
      return cityOk && score >= minScore;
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
    const adresseNormalisee = cleanText(props.label || query);
    const streetOk = hasStreetAddress(adresseNormalisee, communeNom);
    const score = typeof props.score === "number" ? props.score : 0;

    return {
      valide: streetOk,
      hasStreet: streetOk,
      score,
      adresseNormalisee,
      codePostal: cleanText(props.postcode || codePostalFallback || "") || null,
      latitude: lat !== null ? Number(lat.toFixed(6)) : null,
      longitude: lon !== null ? Number(lon.toFixed(6)) : null,
    };
  } catch {
    return emptyResult(query, codePostalFallback);
  }
}

export async function enrichItemAddressWithBan(item, commune = null) {
  const communeNom = item?.commune || commune?.nom || "";
  if (hasStreetAddress(item?.adresse, communeNom)) {
    return item?.adresse || "";
  }

  if (hasValidCoords(item?.lat, item?.lon)) {
    const rev = await reverseGeocodeBan({
      lat: item.lat,
      lon: item.lon,
      communeNom,
      codePostalFallback: commune?.codePostal || null,
    });
    if (rev.hasStreet && rev.adresseNormalisee) {
      return rev.adresseNormalisee;
    }
  }

  if (item?.nom && communeNom) {
    const res = await geocodeAndVerifyCommune({
      adresse: `${item.nom} ${communeNom}`,
      codeInsee: item?.codeInsee || commune?.insee || null,
      codePostalFallback: commune?.codePostal || null,
      communeNom,
    });
    if (res.hasStreet && res.adresseNormalisee) {
      return res.adresseNormalisee;
    }
  }

  return item?.adresse || "";
}
