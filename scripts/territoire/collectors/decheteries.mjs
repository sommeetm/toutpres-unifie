import fs from "node:fs/promises";
import path from "node:path";
import {
  cleanText,
  formatPhoneFr,
  normalizeKeyPart,
  slugify,
} from "../lib/formatters.mjs";
import { fetchWithRetry } from "../lib/io.mjs";
import {
  haversineKm,
  resolveCommuneByCoords,
} from "../lib/commune-resolver.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);
const CATEGORY_LABEL = "Déchèterie";
const CACHE_DIR = path.join(process.cwd(), ".cache", "territoire");
const MAX_PROXIMITY_RADIUS_KM = 30;
const MAX_PROXIMITY_RESULTS = 4;
const CONCURRENCY = 6;

function roundDistanceKm(dist) {
  return Number.isFinite(dist) ? Math.round(dist * 10) / 10 : null;
}

function normalizeNameForDedupe(rawName) {
  return normalizeKeyPart(rawName || "")
    .replace(/\b(decheterie|centre de recyclage|dechetterie|le|la|les|de|du|des|d|l)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isSameDecheterie(a, b) {
  if (a.implantationCommuneInsee !== b.implantationCommuneInsee) return false;
  const dist = haversineKm(a.latitude, a.longitude, b.latitude, b.longitude);
  if (dist <= 0.15) return true;
  const na = normalizeNameForDedupe(a.nom);
  const nb = normalizeNameForDedupe(b.nom);
  return Boolean(na && nb) && na === nb && dist <= 0.5;
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;

  async function runWorker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    () => runWorker()
  );
  await Promise.all(workers);
  return results;
}

function getDecheteriesCachePath(deptCode) {
  return path.join(
    CACHE_DIR,
    `decheteries-osm-${String(deptCode || "").toLowerCase()}.json`
  );
}

async function readDecheteriesCache(deptCode) {
  try {
    const raw = await fs.readFile(getDecheteriesCachePath(deptCode), "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeDecheteriesCache(deptCode, elements) {
  try {
    await fs.mkdir(CACHE_DIR, { recursive: true });
    await fs.writeFile(
      getDecheteriesCachePath(deptCode),
      JSON.stringify(elements, null, 2),
      "utf8"
    );
  } catch {
    // Cache optionnel
  }
}

async function fetchOsmDecheteries(deptCode) {
  const query = `[out:json][timeout:60];area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="${deptCode}"]->.d;(nwr["amenity"="recycling"]["recycling_type"="centre"](area.d);nwr["amenity"="waste_disposal"](area.d););out center tags;`;
  const body = new URLSearchParams({ data: query }).toString();

  for (const url of [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
  ]) {
    try {
      const res = await fetchWithRetry(url, {
        retries: 1,
        timeoutMs: 70000,
        label: `Déchèteries OSM (${deptCode})`,
        fetchOptions: {
          method: "POST",
          body,
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
        },
        cacheNamespace: "decheteries-osm-v1",
        cacheMaxAgeMs: 24 * 3600 * 1000,
      });
      const json = await res.json();
      if (Array.isArray(json.elements) && json.elements.length > 0) {
        await writeDecheteriesCache(deptCode, json.elements);
        return json.elements;
      }
    } catch {
      // Essayer l'instance suivante
    }
  }

  const cached = await readDecheteriesCache(deptCode);
  if (cached.length > 0) {
    console.warn(
      `[${CATEGORY_LABEL}] Overpass indisponible -> repli sur cache local (${cached.length} éléments).`
    );
    return cached;
  }

  return [];
}

export async function collectDecheteries(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode);
  const byInsee = new Map();
  const directItems = [];
  const coordCache = new Map();

  const elements = await fetchOsmDecheteries(cleanDept);

  const resolved = await mapWithConcurrency(elements, CONCURRENCY, async (el) => {
    const tags = el.tags || {};
    const lat = typeof el.lat === "number" ? el.lat : el.center?.lat;
    const lon = typeof el.lon === "number" ? el.lon : el.center?.lon;
    if (typeof lat !== "number" || typeof lon !== "number") return null;

    const commune = await resolveCommuneByCoords(
      lat,
      lon,
      communesBase,
      coordCache
    );
    if (!commune) return null;

    return { el, tags, lat, lon, commune };
  });

  for (const entry of resolved) {
    if (!entry) continue;
    const { el, tags, lat, lon, commune } = entry;

    const nom = cleanText(tags.name || `Déchèterie de ${commune.nom}`);
    const rue = cleanText(
      [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" ")
    );
    const adresse = [
      rue,
      `${commune.codePostal || ""} ${commune.nom}`.trim(),
    ]
      .filter(Boolean)
      .join(", ");

    const id = `decheterie-${commune.code}-${slugify(`${nom}-${el.id}`)}`;
    const candidate = {
      id,
      idService: id,
      collecteur: "decheteries",
      categorie: CATEGORY_LABEL,
      categorieAffichage: CATEGORY_LABEL,
      type: "decheterie",
      sousType: "Déchèterie",
      nom,
      commune: commune.nom,
      codeInsee: commune.code,
      codePostal: commune.codePostal || null,
      adresse,
      implantationCommuneInsee: commune.code,
      implantationCommuneNom: commune.nom,
      epciCode: commune.epciCode || null,
      communeStrict: true,
      distanceKm: 0,
      gestionnaire: cleanText(tags.operator || "") || commune.epciNom || null,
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
      motifRattachement: "Déchèterie implantée dans la commune",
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

    const existing = directItems.find((item) => isSameDecheterie(item, candidate));
    if (existing) {
      existing.telephone ||= candidate.telephone;
      existing.siteWeb ||= candidate.siteWeb;
      existing.horairesTexte ||= candidate.horairesTexte;
      existing.gestionnaire ||= candidate.gestionnaire;
      if (candidate.nom.length > existing.nom.length) {
        existing.nom = candidate.nom;
      }
      existing.preuves = [
        ...(existing.preuves || []),
        `Fusionné avec OpenStreetMap (${el.type}/${el.id})`,
      ];
      continue;
    }

    directItems.push(candidate);
  }

  for (const item of directItems) {
    const list = byInsee.get(item.implantationCommuneInsee) || [];
    list.push(item);
    byInsee.set(item.implantationCommuneInsee, list);
  }

  for (const commune of communesBase) {
    const current = byInsee.get(commune.code) || [];
    const seen = new Set(current.map((x) => x.idService));

    const nearby = directItems
      .filter((d) => d.implantationCommuneInsee !== commune.code)
      .map((d) => {
        const dist = haversineKm(commune.lat, commune.lon, d.latitude, d.longitude);
        const sameEpci =
          Boolean(commune.epciCode) &&
          Boolean(d.epciCode) &&
          commune.epciCode === d.epciCode;
        return { d, dist, sameEpci };
      })
      .filter((x) => Number.isFinite(x.dist) && (x.dist <= MAX_PROXIMITY_RADIUS_KM || x.sameEpci))
      .sort((a, b) => {
        if (a.sameEpci !== b.sameEpci) return a.sameEpci ? -1 : 1;
        return a.dist - b.dist;
      })
      .slice(0, MAX_PROXIMITY_RESULTS);

    for (const { d, dist, sameEpci } of nearby) {
      const distanceKm = roundDistanceKm(dist);
      const proxId = `decheterie-prox-${commune.code}-${slugify(`${d.nom}-${d.implantationCommuneInsee}`)}`;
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
        rattachement: sameEpci ? "epci" : "proximite",
        motifRattachement: `${sameEpci ? "Même intercommunalité" : "À proximité"} : ${d.implantationCommuneNom} (${distanceKm} km)`,
        preuves: [
          ...(d.preuves || []),
          `Rattachement de proximité : ${d.implantationCommuneNom} (${distanceKm} km)`,
        ],
      });
    }

    if (current.length > 0) {
      byInsee.set(commune.code, current);
    }
  }

  console.log(
    `[${CATEGORY_LABEL}] ${directItems.length} déchèteries directes, ${byInsee.size} communes couvertes.`
  );
  return byInsee;
}
```[cite: 4]

### 2. `scripts/territoire/collectors/culture.mjs`

```js
import fs from "node:fs/promises";
import path from "node:path";
import {
  cleanText,
  formatPhoneFr,
  normalizeKeyPart,
  slugify,
} from "../lib/formatters.mjs";
import { fetchTextWithRetry, fetchWithRetry } from "../lib/io.mjs";
import {
  haversineKm,
  resolveCommuneByCoords,
} from "../lib/commune-resolver.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);
const CATEGORY_LABEL = "Culture";
const CACHE_DIR = path.join(process.cwd(), ".cache", "territoire");
const MAX_PROXIMITY_RADIUS_KM = 25;
const MAX_PROXIMITY_RESULTS = 4;
const CONCURRENCY = 6;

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
  return haversineKm(lat1, lon1, lat2, lon2);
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

function normalizeNameForDedupe(rawName) {
  return normalizeKeyPart(rawName || "")
    .replace(
      /\b(bibliotheque|mediatheque|musee|cinema|theatre|lieu culturel|le|la|les|de|du|des|d|l)\b/g,
      " "
    )
    .replace(/\s+/g, " ")
    .trim();
}

function isSameCulturePlace(a, b) {
  if (a.implantationCommuneInsee !== b.implantationCommuneInsee) return false;
  const dist = haversineKm(a.latitude, a.longitude, b.latitude, b.longitude);
  if (dist <= 0.12) return true;
  const na = normalizeNameForDedupe(a.nom);
  const nb = normalizeNameForDedupe(b.nom);
  return Boolean(na && nb) && na === nb && dist <= 0.4;
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;

  async function runWorker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    () => runWorker()
  );
  await Promise.all(workers);
  return results;
}

function getCultureCachePath(deptCode) {
  return path.join(
    CACHE_DIR,
    `culture-osm-${String(deptCode || "").toLowerCase()}.json`
  );
}

async function readCultureCache(deptCode) {
  try {
    const raw = await fs.readFile(getCultureCachePath(deptCode), "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeCultureCache(deptCode, elements) {
  try {
    await fs.mkdir(CACHE_DIR, { recursive: true });
    await fs.writeFile(
      getCultureCachePath(deptCode),
      JSON.stringify(elements, null, 2),
      "utf8"
    );
  } catch {
    // Cache optionnel
  }
}

async function fetchOsmCulture(deptCode) {
  const query = `[out:json][timeout:60];area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="${deptCode}"]->.d;(nwr["amenity"~"^(library|theatre|cinema|arts_centre)$"](area.d);nwr["tourism"="museum"](area.d););out center tags;`;
  const body = new URLSearchParams({ data: query }).toString();

  for (const url of [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
  ]) {
    try {
      const json = await getJson(url, {
        body,
        retries: 1,
        timeoutMs: 70000,
        label: `Culture OSM (${deptCode})`,
      });
      if (Array.isArray(json.elements) && json.elements.length > 0) {
        await writeCultureCache(deptCode, json.elements);
        return json.elements;
      }
    } catch {
      // Essayer l'instance suivante
    }
  }

  const cached = await readCultureCache(deptCode);
  if (cached.length > 0) {
    console.warn(
      `[${CATEGORY_LABEL}] Overpass indisponible -> repli sur cache local (${cached.length} éléments).`
    );
    return cached;
  }

  return [];
}

export async function collectCulture(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode);
  const byInsee = new Map();
  const directItems = [];
  const coordCache = new Map();

  const elements = await fetchOsmCulture(cleanDept);

  const resolved = await mapWithConcurrency(elements, CONCURRENCY, async (el) => {
    const tags = el.tags || {};
    const lat = typeof el.lat === "number" ? el.lat : el.center?.lat;
    const lon = typeof el.lon === "number" ? el.lon : el.center?.lon;
    if (typeof lat !== "number" || typeof lon !== "number") return null;

    const commune = await resolveCommuneByCoords(
      lat,
      lon,
      communesBase,
      coordCache
    );
    if (!commune) return null;

    return { el, tags, lat, lon, commune };
  });

  for (const entry of resolved) {
    if (!entry) continue;
    const { el, tags, lat, lon, commune } = entry;

    const sousType =
      tags.amenity === "library"
        ? "Bibliothèque / Médiathèque"
        : tags.tourism === "museum"
          ? "Musée"
          : tags.amenity === "cinema"
            ? "Cinéma"
            : tags.amenity === "theatre"
              ? "Théâtre"
              : "Lieu culturel";

    const nom = cleanText(tags.name || `${sousType} — ${commune.nom}`);
    const rue = cleanText(
      [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" ")
    );
    const adresse = [
      rue,
      `${commune.codePostal || ""} ${commune.nom}`.trim(),
    ]
      .filter(Boolean)
      .join(", ");

    const id = `culture-${commune.code}-${slugify(`${nom}-${el.id}`)}`;
    const candidate = {
      id,
      idService: id,
      collecteur: "culture",
      categorie: CATEGORY_LABEL,
      categorieAffichage: CATEGORY_LABEL,
      type: "culture",
      sousType,
      nom,
      commune: commune.nom,
      codeInsee: commune.code,
      codePostal: commune.codePostal || null,
      adresse,
      implantationCommuneInsee: commune.code,
      implantationCommuneNom: commune.nom,
      epciCode: commune.epciCode || null,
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

    const existing = directItems.find((item) => isSameCulturePlace(item, candidate));
    if (existing) {
      existing.telephone ||= candidate.telephone;
      existing.siteWeb ||= candidate.siteWeb;
      existing.horairesTexte ||= candidate.horairesTexte;
      if (candidate.nom.length > existing.nom.length) {
        existing.nom = candidate.nom;
      }
      existing.preuves = [
        ...(existing.preuves || []),
        `Fusionné avec OpenStreetMap (${el.type}/${el.id})`,
      ];
      continue;
    }

    directItems.push(candidate);
  }

  for (const item of directItems) {
    const list = byInsee.get(item.implantationCommuneInsee) || [];
    list.push(item);
    byInsee.set(item.implantationCommuneInsee, list);
  }

  for (const commune of communesBase) {
    const current = byInsee.get(commune.code) || [];
    const seen = new Set(current.map((x) => x.idService));

    const nearby = directItems
      .filter((d) => d.implantationCommuneInsee !== commune.code)
      .map((d) => ({
        d,
        dist: haversineKm(commune.lat, commune.lon, d.latitude, d.longitude),
      }))
      .filter((x) => Number.isFinite(x.dist) && x.dist <= MAX_PROXIMITY_RADIUS_KM)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, MAX_PROXIMITY_RESULTS);

    for (const { d, dist } of nearby) {
      const distanceKm = Math.round(dist * 10) / 10;
      const proxId = `culture-prox-${commune.code}-${slugify(
        `${d.nom}-${d.implantationCommuneInsee}`
      )}`;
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
          ...(d.preuves || []),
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
