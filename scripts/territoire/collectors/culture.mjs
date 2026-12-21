// collectors/culture.mjs : Bibliothèques, Médiathèques, Musées, Cinémas, Théâtres & Lieux culturels
import fs from "node:fs/promises";
import path from "node:path";
import {
  cleanText,
  extractEmail,
  extractHoraires,
  extractSiteWeb,
  formatPhoneFr,
  formatServicePublicAddress,
  normalizeKeyPart,
  slugify,
} from "../lib/formatters.mjs";
import { fetchTextWithRetry, fetchWithRetry, sleep } from "../lib/io.mjs";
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

const SCHEMA_LEAK_PATTERN =
  /\b(type\s+adresse|complement\s*1|complement\s*2|numero\s+voie|service\s+distribution|code\s+postal|nom\s+commune|pays\s+france|continent\s+europe)\b/i;

const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://lz4.overpass-api.fr/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const overpassDeadEndpoints = new Set();

function formatErrorMessage(err) {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === "object" && "message" in err && err.message) {
    return String(err.message);
  }
  return String(err ?? "erreur inconnue");
}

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
    cacheNamespace: options.cacheNamespace || "culture-text-v3",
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
    cacheNamespace: options.cacheNamespace || "culture-json-v3",
    cacheMaxAgeMs: options.cacheMaxAgeMs ?? 24 * 3600 * 1000,
    fetchOptions,
  });
  const text = await res.text();
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    throw new Error(
      `Réponse non-JSON (${trimmed.slice(0, 40).replace(/\s+/g, " ")})`
    );
  }
  return JSON.parse(trimmed);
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

function getCommuneCode(c) {
  return cleanText(c?.code || c?.codeInsee || c?.code_commune || c?.insee || "");
}

function sanitizeAddress(raw, fallback) {
  const s = cleanText(raw || "");
  if (!s || SCHEMA_LEAK_PATTERN.test(s)) return fallback;
  return s;
}

function computeDeptBbox(communesBase) {
  const coords = (communesBase || []).filter(
    (c) => typeof c.lat === "number" && typeof c.lon === "number"
  );
  if (coords.length === 0) return null;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const c of coords) {
    if (c.lat < minLat) minLat = c.lat;
    if (c.lat > maxLat) maxLat = c.lat;
    if (c.lon < minLon) minLon = c.lon;
    if (c.lon > maxLon) maxLon = c.lon;
  }
  const pad = 0.12;
  return `${(minLat - pad).toFixed(4)},${(minLon - pad).toFixed(4)},${(maxLat + pad).toFixed(4)},${(maxLon + pad).toFixed(4)}`;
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
  if (
    typeof a.latitude === "number" &&
    typeof a.longitude === "number" &&
    typeof b.latitude === "number" &&
    typeof b.longitude === "number"
  ) {
    const dist = haversineKm(a.latitude, a.longitude, b.latitude, b.longitude);
    if (dist <= 0.12) return true;
    const na = normalizeNameForDedupe(a.nom);
    const nb = normalizeNameForDedupe(b.nom);
    return Boolean(na && nb) && na === nb && dist <= 0.4;
  }
  return normalizeNameForDedupe(a.nom) === normalizeNameForDedupe(b.nom);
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

async function queryOverpass(query, label) {
  const body = new URLSearchParams({ data: query }).toString();
  for (const url of OVERPASS_ENDPOINTS) {
    if (overpassDeadEndpoints.has(url)) continue;
    try {
      const json = await getJson(url, {
        body,
        retries: 0,
        timeoutMs: 35000,
        label,
        cacheNamespace: "culture-overpass-v3",
        cacheMaxAgeMs: 24 * 3600 * 1000,
      });
      if (Array.isArray(json.elements) && json.elements.length > 0) {
        return json.elements;
      }
    } catch (err) {
      const msg = formatErrorMessage(err);
      console.warn(`[${CATEGORY_LABEL} OSM] ${url} : ${msg}`);
      if (/\b(429|502|503|504|non-json|timeout|aborted|fetch failed)\b/i.test(msg)) {
        overpassDeadEndpoints.add(url);
      }
      await sleep(400);
    }
  }
  return [];
}

async function fetchOsmCulture(deptCode, communesBase) {
  const selectors = [
    `area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="${deptCode}"]->.d;(nwr["amenity"~"^(library|theatre|cinema|arts_centre)$"](area.d);nwr["tourism"="museum"](area.d););out center tags;`,
    `area["boundary"="administrative"]["admin_level"="6"]["ISO3166-2"~"FR-${deptCode}$"]->.d;(nwr["amenity"~"^(library|theatre|cinema|arts_centre)$"](area.d);nwr["tourism"="museum"](area.d););out center tags;`,
  ];

  const bbox = computeDeptBbox(communesBase);
  if (bbox) {
    selectors.push(
      `(nwr["amenity"~"^(library|theatre|cinema|arts_centre)$"](${bbox});nwr["tourism"="museum"](${bbox}););out center tags;`
    );
  }

  for (let i = 0; i < selectors.length; i++) {
    if (overpassDeadEndpoints.size >= OVERPASS_ENDPOINTS.length) break;
    const elements = await queryOverpass(
      `[out:json][timeout:30];${selectors[i]}`,
      `Culture OSM (${deptCode}, stratégie ${i + 1})`
    );
    if (elements.length > 0) {
      await writeCultureCache(deptCode, elements);
      return elements;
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

function classifyCultureServicePublic(record) {
  const pivotStr = Array.isArray(record?.pivot)
    ? record.pivot
        .map((p) => (typeof p === "string" ? p : p?.type_service_local || ""))
        .join(" ")
    : record?.pivot || "";

  const text = norm(
    `${record?.nom || ""} ${record?.type_organisme || ""} ${record?.pivot_local || ""} ${pivotStr}`
  );
  if (!text) return null;
  if (/\b(bibliotheque|mediatheque|ludotheque)\b/.test(text)) {
    return "Bibliothèque / Médiathèque";
  }
  if (/\b(musee|ecomusee|chateau\s+musee)\b/.test(text)) {
    return "Musée";
  }
  if (/\b(cinema|cine)\b/.test(text)) {
    return "Cinéma";
  }
  if (/\b(theatre|scene\s+nationale|opera)\b/.test(text)) {
    return "Théâtre";
  }
  if (/\b(culturel|conservatoire|archives|centre\s+culturel)\b/.test(text)) {
    return "Lieu culturel";
  }
  return null;
}

function extractInseeFromRecord(record, communesByCode) {
  const raw = record?.code_insee_commune;
  const candidates = Array.isArray(raw)
    ? raw
    : String(raw || "").split(/[,;|]+/);
  for (const cand of candidates) {
    const m = cleanText(cand).match(/\b\d{5}\b/);
    if (m && communesByCode.has(m[0])) return m[0];
  }
  return "";
}

async function fetchServicePublicCulture(deptCode, communesByCode) {
  const items = [];
  const limit = 100;
  let offset = 0;
  let total = Infinity;
  let pages = 0;

  while (offset < total && pages < 50 && offset + limit <= 10000) {
    pages += 1;
    const where = encodeURIComponent(
      `startswith(code_insee_commune, "${deptCode}")`
    );
    const url = `https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?where=${where}&limit=${limit}&offset=${offset}`;

    try {
      const json = await getJson(url, {
        retries: 1,
        timeoutMs: 15000,
        label: `Culture Service-Public (${deptCode}, offset=${offset})`,
        cacheNamespace: "culture-sp-v3",
        cacheMaxAgeMs: 24 * 3600 * 1000,
      });

      total = json.total_count ?? 0;
      const records = Array.isArray(json.results) ? json.results : [];
      if (records.length === 0) break;

      for (const r of records) {
        const sousType = classifyCultureServicePublic(r);
        if (!sousType) continue;

        const insee = extractInseeFromRecord(r, communesByCode);
        const commune = communesByCode.get(insee);
        if (!commune) continue;
        const communeCode = getCommuneCode(commune);

        const nom = cleanText(r.nom || "");
        if (!nom) continue;

        const horaires = extractHoraires(r.plage_ouverture ?? r.ouverture);
        const fallbackAddr = `${commune.codePostal || ""} ${commune.nom}`.trim();
        const adresse = sanitizeAddress(
          formatServicePublicAddress(r.adresse),
          fallbackAddr
        );

        let telephone = null;
        try {
          const tels =
            typeof r.telephone === "string"
              ? JSON.parse(r.telephone)
              : r.telephone;
          if (Array.isArray(tels) && tels[0]?.valeur) {
            telephone = formatPhoneFr(tels[0].valeur) || null;
          }
        } catch {
          telephone = null;
        }

        const id = `sp-culture-${communeCode}-${slugify(nom)}`;
        items.push({
          id,
          idService: id,
          collecteur: "culture",
          categorie: CATEGORY_LABEL,
          categorieAffichage: CATEGORY_LABEL,
          type: "culture",
          sousType,
          nom,
          commune: commune.nom,
          codeInsee: communeCode,
          codePostal: commune.codePostal || null,
          adresse,
          implantationCommuneInsee: communeCode,
          implantationCommuneNom: commune.nom,
          epciCode: commune.epciCode || null,
          communeStrict: true,
          distanceKm: 0,
          gestionnaire: cleanText(r.affectataire || "") || null,
          telephone,
          email:
            extractEmail(
              r.adresse_courriel ?? r.courriel ?? r.email ?? r.mail
            ) || null,
          siteWeb: extractSiteWeb(r.site_internet) || null,
          horaires,
          horairesTexte: horaires.length === 0 ? null : horaires.join(" · "),
          latitude: commune.lat,
          longitude: commune.lon,
          siret: null,
          osmId: null,
          statutVerification: "confirme",
          rattachement: "confirme",
          motifRattachement: "Équipement culturel recensé par Service-Public",
          source: {
            type: "service_public",
            url: "https://api-lannuaire.service-public.fr/",
          },
          sources: [
            {
              type: "service_public",
              url: "https://api-lannuaire.service-public.fr/",
              dateCollecte: COLLECT_DATE,
            },
          ],
          dateCollecte: COLLECT_DATE,
          preuves: ["Source : Annuaire Service-Public"],
        });
      }

      offset += limit;
    } catch (err) {
      console.warn(
        `[${CATEGORY_LABEL} SP] offset=${offset} : ${formatErrorMessage(err)}`
      );
      break;
    }
  }

  return items;
}

export async function collectCulture(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode);
  const byInsee = new Map();
  const directItems = [];
  const coordCache = new Map();

  const communesByCode = new Map(
    (communesBase || [])
      .map((c) => [getCommuneCode(c), c])
      .filter(([k]) => Boolean(k))
  );

  const [elements, spItems] = await Promise.all([
    fetchOsmCulture(cleanDept, communesBase),
    fetchServicePublicCulture(cleanDept, communesByCode),
  ]);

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

  const pushDeduped = (candidate) => {
    const existing = directItems.find((item) =>
      isSameCulturePlace(item, candidate)
    );
    if (existing) {
      existing.telephone ||= candidate.telephone;
      existing.email ||= candidate.email;
      existing.siteWeb ||= candidate.siteWeb;
      if (!existing.horaires?.length && candidate.horaires?.length) {
        existing.horaires = candidate.horaires;
      }
      existing.horairesTexte ||= candidate.horairesTexte;
      if (candidate.nom.length > existing.nom.length) {
        existing.nom = candidate.nom;
      }
      existing.preuves = [
        ...(existing.preuves || []),
        `Fusionné avec ${(candidate.source && candidate.source.type) || "source"}`,
      ];
      return;
    }
    directItems.push(candidate);
  };

  let osmResolvedCount = 0;
  for (const entry of resolved) {
    if (!entry) continue;
    const { el, tags, lat, lon, commune } = entry;
    const communeCode = getCommuneCode(commune);
    if (!communeCode) continue;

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
    const fallbackAddr = `${commune.codePostal || ""} ${commune.nom}`.trim();
    const adresse = sanitizeAddress(
      [rue, fallbackAddr].filter(Boolean).join(", "),
      fallbackAddr
    );

    const rawOpeningHours = cleanText(tags.opening_hours || "");
    const horaires = rawOpeningHours ? extractHoraires(rawOpeningHours) : [];

    const id = `culture-${communeCode}-${slugify(`${nom}-${el.id}`)}`;
    osmResolvedCount += 1;
    pushDeduped({
      id,
      idService: id,
      collecteur: "culture",
      categorie: CATEGORY_LABEL,
      categorieAffichage: CATEGORY_LABEL,
      type: "culture",
      sousType,
      nom,
      commune: commune.nom,
      codeInsee: communeCode,
      codePostal: commune.codePostal || null,
      adresse,
      implantationCommuneInsee: communeCode,
      implantationCommuneNom: commune.nom,
      epciCode: commune.epciCode || null,
      communeStrict: true,
      distanceKm: 0,
      gestionnaire: null,
      telephone:
        formatPhoneFr(tags.phone || tags["contact:phone"] || "") || null,
      email:
        extractEmail(tags.email || tags["contact:email"] || "") || null,
      siteWeb: extractSiteWeb(tags.website || tags["contact:website"] || "") || null,
      horaires,
      horairesTexte: rawOpeningHours || null,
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
    });
  }

  for (const spItem of spItems) {
    pushDeduped(spItem);
  }

  for (const item of directItems) {
    const list = byInsee.get(item.implantationCommuneInsee) || [];
    list.push(item);
    byInsee.set(item.implantationCommuneInsee, list);
  }

  for (const commune of communesBase) {
    const communeCode = getCommuneCode(commune);
    if (!communeCode) continue;

    const current = byInsee.get(communeCode) || [];
    const seen = new Set(current.map((x) => x.idService));

    const nearby = directItems
      .filter((d) => d.implantationCommuneInsee !== communeCode)
      .map((d) => ({
        d,
        dist: haversineKm(commune.lat, commune.lon, d.latitude, d.longitude),
      }))
      .filter((x) => Number.isFinite(x.dist) && x.dist <= MAX_PROXIMITY_RADIUS_KM)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, MAX_PROXIMITY_RESULTS);

    for (const { d, dist } of nearby) {
      const distanceKm = Math.round(dist * 10) / 10;
      const proxId = `culture-prox-${communeCode}-${slugify(
        `${d.nom}-${d.implantationCommuneInsee}`
      )}`;
      if (seen.has(proxId)) continue;
      seen.add(proxId);
      current.push({
        ...d,
        id: proxId,
        idService: proxId,
        commune: commune.nom,
        codeInsee: communeCode,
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
      byInsee.set(communeCode, current);
    }
  }

  console.log(
    `[${CATEGORY_LABEL}] ${directItems.length} lieux culturels directs (OSM=${osmResolvedCount}, SP=${spItems.length}), ${byInsee.size} communes couvertes.`
  );
  return byInsee;
}
