import {
  cleanText,
  formatPhoneFr,
  slugify,
} from "../lib/formatters.mjs";
import { fetchTextWithRetry, fetchWithRetry } from "../lib/io.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);
const CATEGORY_LABEL = "Culture";
const MAX_PROXIMITY_RADIUS_KM = 25;
const MAX_PROXIMITY_RESULTS = 4;

// Helpers partagés avec tourisme.mjs
export function norm(str) {
  return String(str ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function km(lat1, lon1, lat2, lon2) {
  if (
    typeof lat1 !== "number" ||
    typeof lon1 !== "number" ||
    typeof lat2 !== "number" ||
    typeof lon2 !== "number"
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

export async function getText(url, options = {}) {
  const res = await fetchTextWithRetry(url, {
    label: options.label || "Text/CSV",
    retries: options.retries ?? 2,
    timeoutMs: options.timeoutMs ?? 45000,
    cacheNamespace: options.cacheNamespace || "culture-text-v1",
    cacheMaxAgeMs: options.cacheMaxAgeMs ?? 24 * 3600 * 1000,
    fetchOptions: options.fetchOptions || {},
  });
  return res.text();
}

export async function getJson(url, options = {}) {
  const fetchOptions = { ...(options.fetchOptions || {}) };
  if (options.body !== undefined) {
    fetchOptions.method = fetchOptions.method || "POST";
    fetchOptions.body = options.body;
    fetchOptions.headers = {
      "Content-Type": "application/x-www-form-urlencoded",
      ...(fetchOptions.headers || {}),
    };
  }
  const res = await fetchWithRetry(url, {
    label: options.label || "JSON",
    retries: options.retries ?? 2,
    timeoutMs: options.timeoutMs ?? 30000,
    cacheNamespace: options.cacheNamespace || "culture-json-v1",
    cacheMaxAgeMs: options.cacheMaxAgeMs ?? 24 * 3600 * 1000,
    fetchOptions,
  });
  return res.json();
}

export function parseCsv(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];

  const delimiter =
    (lines[0].match(/;/g) || []).length > (lines[0].match(/,/g) || []).length
      ? ";"
      : ",";

  const splitRow = (line) => {
    const out = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delimiter && !inQuotes) {
        out.push(cur);
        cur = "";
      } else {
        cur += ch;
      }
    }
    out.push(cur);
    return out.map((v) => v.trim());
  };

  const headers = splitRow(lines[0]);
  return lines.slice(1).map((line) => {
    const vals = splitRow(line);
    const row = {};
    headers.forEach((h, idx) => {
      row[h] = vals[idx] ?? "";
    });
    return row;
  });
}

async function fetchOsmCulture(deptCode) {
  const query = `[out:json][timeout:60];area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="${deptCode}"]->.d;(nwr["amenity"~"^(library|theatre|cinema|arts_centre)$"](area.d);nwr["tourism"="museum"](area.d););out center tags;`;
  const body = new URLSearchParams({ data: query }).toString();

  for (const url of [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
  ]) {
    try {
      const json = await getJson(url, {
        body,
        retries: 1,
        timeoutMs: 70000,
        label: `Culture OSM (${deptCode})`,
      });
      if (Array.isArray(json.elements)) return json.elements;
    } catch {
      // Essayer l'instance suivante
    }
  }
  return [];
}

export async function collectCulture(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode);
  const byInsee = new Map();
  const directItems = [];

  const elements = await fetchOsmCulture(cleanDept);

  for (const el of elements) {
    const tags = el.tags || {};
    const lat = typeof el.lat === "number" ? el.lat : el.center?.lat;
    const lon = typeof el.lon === "number" ? el.lon : el.center?.lon;
    if (typeof lat !== "number" || typeof lon !== "number") continue;

    let nearest = null;
    let minDist = Infinity;
    for (const c of communesBase) {
      const d = km(lat, lon, c.lat, c.lon);
      if (d < minDist) {
        minDist = d;
        nearest = c;
      }
    }
    if (!nearest) continue;

    const sousType =
      tags.amenity === "library"
        ? "Bibliothèque / Médiathèque"
        : tags.tourism === "museum"
          ? "Musée"
          : tags.amenity === "cinema"
            ? "Cinéma"
            : "Lieu culturel";

    const nom = cleanText(tags.name || `${sousType} — ${nearest.nom}`);
    const rue = cleanText(
      [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" ")
    );
    const adresse = [
      rue,
      `${nearest.codePostal || ""} ${nearest.nom}`.trim(),
    ]
      .filter(Boolean)
      .join(", ");

    const id = `culture-${nearest.code}-${slugify(`${nom}-${el.id}`)}`;
    const item = {
      id,
      idService: id,
      collecteur: "culture",
      categorie: CATEGORY_LABEL,
      categorieAffichage: CATEGORY_LABEL,
      type: "culture",
      sousType,
      nom,
      commune: nearest.nom,
      codeInsee: nearest.code,
      codePostal: nearest.codePostal || null,
      adresse,
      implantationCommuneInsee: nearest.code,
      implantationCommuneNom: nearest.nom,
      epciCode: nearest.epciCode || null,
      communeStrict: true,
      distanceKm: 0,
      gestionnaire: null,
      telephone:
        formatPhoneFr(tags.phone || tags["contact:phone"] || "") || null,
      email: null,
      siteWeb: cleanText(tags.website || tags["contact:website"] || "") || null,
      horaires: [],
      horairesTexte: cleanText(tags.opening_hours || "") || null,
      latitude: Number(lat.toFixed(6)),
      longitude: Number(lon.toFixed(6)),
      siret: null,
      osmId: `${el.type}/${el.id}`,
      statutVerification: "a_verifier",
      rattachement: "confirme",
      motifRattachement: "Équipement culturel implanté dans la commune",
      source: {
        type: "openstreetmap",
        url: `https://www.openstreetmap.org/${el.type}/${el.id}`,
      },
      sources: [
        {
          type: "openstreetmap",
          url: `https://www.openstreetmap.org/${el.type}/${el.id}`,
          dateCollecte: COLLECT_DATE,
        },
      ],
      dateCollecte: COLLECT_DATE,
      preuves: [`Source : OpenStreetMap (${el.type}/${el.id})`],
    };

    directItems.push(item);
    const list = byInsee.get(nearest.code) || [];
    list.push(item);
    byInsee.set(nearest.code, list);
  }

  for (const commune of communesBase) {
    const current = byInsee.get(commune.code) || [];
    const seen = new Set(current.map((x) => x.idService));

    const nearby = directItems
      .filter((d) => d.implantationCommuneInsee !== commune.code)
      .map((d) => ({
        d,
        dist: km(commune.lat, commune.lon, d.latitude, d.longitude),
      }))
      .filter((x) => Number.isFinite(x.dist) && x.dist <= MAX_PROXIMITY_RADIUS_KM)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, MAX_PROXIMITY_RESULTS);

    for (const { d, dist } of nearby) {
      const distanceKm = Math.round(dist * 10) / 10;
      const proxId = `culture-prox-${commune.code}-${slugify(`${d.nom}-${d.implantationCommuneInsee}`)}`;
      if (seen.has(proxId)) continue;
      seen.add(proxId);
      current.push({
        ...d,
        id: proxId,
        idService: proxId,
        commune: commune.nom,
        codeInsee: commune.code,
        communeStrict: false,
        distanceKm,
        rattachement: "proximite",
        motifRattachement: `À proximité : ${d.implantationCommuneNom} (${distanceKm} km)`,
        preuves: [
          ...d.preuves,
          `Rattachement de proximité : ${d.implantationCommuneNom} (${distanceKm} km)`,
        ],
      });
    }

    if (current.length > 0) {
      byInsee.set(commune.code, current);
    }
  }

  console.log(
    `[${CATEGORY_LABEL}] ${directItems.length} lieux culturels directs, ${byInsee.size} communes couvertes.`
  );
  return byInsee;
}
