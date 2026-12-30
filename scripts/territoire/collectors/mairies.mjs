import { createHash } from "node:crypto";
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
import { fetchWithRetry } from "../lib/io.mjs";
import { geocodeAndVerifyCommune } from "../lib/ban.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);
const CATEGORY_LABEL = "Mairie & démarches";
const CONCURRENCY = 6;
const INSEE_CODE_RE = /^(?:\d{5}|2[AB]\d{3})$/i;

const SP_BASE =
  "https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records";
const SP_CACHE_NS = "service-public-mairies-v6";
const SP_CACHE_MS = 6 * 3600 * 1000;

const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://lz4.overpass-api.fr/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const overpassDeadEndpoints = new Set();

const SCHEMA_LEAK_PATTERN =
  /\b(type\s+adresse|complement\s*1|complement\s*2|numero\s+voie|service\s+distribution|code\s+postal|nom\s+commune|pays\s+france|continent\s+europe)\b/i;

const log = (...args) => console.log("[mairies]", ...args);
const warn = (...args) => console.warn("[mairies]", ...args);

function formatErrorMessage(err) {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === "object" && "message" in err && err.message) {
    return String(err.message);
  }
  return String(err ?? "erreur inconnue");
}

function normalizeText(value) {
  return cleanText(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function shortHash(value) {
  return createHash("sha1").update(String(value)).digest("hex").slice(0, 6);
}

function distanceKm(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function findNearestCommuneLocal(lat, lon, communesBase, maxKm = 6) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  let best = null;
  let bestDist = Infinity;
  for (const c of communesBase) {
    if (typeof c.lat !== "number" || typeof c.lon !== "number") continue;
    const dist = distanceKm(lat, lon, c.lat, c.lon);
    if (dist < bestDist) {
      bestDist = dist;
      best = c;
    }
  }
  return bestDist <= maxKm ? best : null;
}

function toCoord(value) {
  if (value === null || value === undefined || value === "") return NaN;
  const num = Number(value);
  return Number.isFinite(num) && num !== 0 ? num : NaN;
}

function firstFinite(...values) {
  return values.find((v) => Number.isFinite(v)) ?? NaN;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function detectMairieSousType(nom) {
  const n = normalizeText(nom);
  if (n.includes("hotel de ville")) return "Hôtel de Ville";
  if (n.includes("proximite")) return "Mairie de proximité";
  if (n.includes("quartier")) return "Mairie de quartier";
  if (n.includes("secteur")) return "Mairie de secteur";
  if (n.includes("deleguee")) return "Mairie déléguée";
  if (n.includes("annexe") || n.includes("antenne")) return "Mairie annexe";
  if (/arrondissement/.test(n)) return "Mairie d'arrondissement";
  return "Mairie";
}

function resolveAddress(rawAdresse, sourceType, commune) {
  const fallback = `${commune.codePostal || ""} ${commune.nom}`.trim();
  if (!rawAdresse) return fallback;

  if (sourceType === "openstreetmap") {
    const clean = cleanText(rawAdresse);
    return clean && !SCHEMA_LEAK_PATTERN.test(clean) ? clean : fallback;
  }

  // Toujours passer par formatServicePublicAddress (gère aussi les chaînes JSON)
  const parsedSp = formatServicePublicAddress(rawAdresse);
  if (parsedSp && !SCHEMA_LEAK_PATTERN.test(parsedSp)) {
    return parsedSp;
  }

  if (typeof rawAdresse === "string") {
    const clean = cleanText(rawAdresse);
    if (
      clean &&
      !clean.startsWith("{") &&
      !clean.startsWith("[") &&
      !SCHEMA_LEAK_PATTERN.test(clean)
    ) {
      return clean;
    }
  }

  return fallback;
}

function extractPrimaryPhone(rawPhone) {
  if (!rawPhone) return null;
  try {
    const parsed =
      typeof rawPhone === "string" ? JSON.parse(rawPhone) : rawPhone;
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        const val =
          typeof entry === "string"
            ? entry
            : entry?.valeur ?? entry?.telephone ?? entry?.numero ?? "";
        const formatted = formatPhoneFr(val);
        if (formatted) return formatted;
      }
      return null;
    }
    if (typeof parsed === "object" && parsed !== null) {
      const val = parsed.valeur ?? parsed.telephone ?? parsed.numero ?? "";
      return formatPhoneFr(val) || null;
    }
    return formatPhoneFr(parsed) || null;
  } catch {
    return formatPhoneFr(rawPhone) || null;
  }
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

function isMairieRecord(record) {
  const nomNorm = normalizeText(record?.nom);
  if (!nomNorm) return false;

  const pivotNorm = normalizeText(
    Array.isArray(record?.pivot)
      ? record.pivot
          .map((p) =>
            typeof p === "string" ? p : p?.type_service_local || ""
          )
          .join(" ")
      : record?.pivot || ""
  );

  if (
    /\b(gendarmerie|commissariat|police nationale|la poste|bureau de poste|agence postale)\b/.test(
      nomNorm
    )
  ) {
    return false;
  }

  if (
    /\b(mairie|mairie_com|mairie_annexe|mairie_deleguee|mairie_secteur|mairie_quartier)\b/.test(
      pivotNorm
    )
  ) {
    return true;
  }

  return /\b(mairie|hotel de ville|mairie annexe|mairie de quartier|mairie de secteur|mairie de proximite|mairie deleguee|mairie d arrondissement|antenne mairie|antenne de mairie|bureau municipal|annexe municipale|maison de la proximite|espace mairie)\b/.test(
    nomNorm
  );
}

async function fetchSpPage(whereClause, deptCode, labelSuffix) {
  const records = [];
  const seenIds = new Set();
  const limit = 100;
  let offset = 0;
  let total = Infinity;
  let pages = 0;

  while (offset < total && pages < 120 && offset + limit <= 10000) {
    pages += 1;
    const url = `${SP_BASE}?where=${encodeURIComponent(whereClause)}&limit=${limit}&offset=${offset}`;
    const res = await fetchWithRetry(url, {
      retries: 2,
      timeoutMs: 12000,
      label: `Mairies ${labelSuffix} (${deptCode}, offset=${offset})`,
      cacheNamespace: SP_CACHE_NS,
      cacheMaxAgeMs: SP_CACHE_MS,
    });
    const json = await res.json();
    total = json.total_count ?? 0;
    const pageRecords = Array.isArray(json.results) ? json.results : [];
    if (pageRecords.length === 0) break;

    for (const r of pageRecords) {
      const rid = r?.id ?? r?._id ?? null;
      if (rid) {
        if (seenIds.has(rid)) continue;
        seenIds.add(rid);
      }
      if (isMairieRecord(r)) records.push(r);
    }
    offset += limit;
  }
  return records;
}

async function fetchMairiesRecords(deptCode) {
  const [deptRecords, annexRecords] = await Promise.allSettled([
    fetchSpPage(
      `startswith(code_insee_commune, "${deptCode}")`,
      deptCode,
      "dept"
    ),
    fetchSpPage(
      `startswith(code_insee_commune, "${deptCode}") AND (search(nom, "proximité") OR search(nom, "secteur") OR search(nom, "quartier") OR search(nom, "annexe") OR search(nom, "antenne"))`,
      deptCode,
      "annexes"
    ),
  ]);

  const merged = new Map();
  for (const res of [deptRecords, annexRecords]) {
    if (res.status !== "fulfilled") continue;
    for (const r of res.value) {
      const key = r?.id ?? r?._id ?? `${r?.nom}|${r?.code_insee_commune}`;
      if (!merged.has(key)) merged.set(key, r);
    }
  }

  if (merged.size === 0 && deptRecords.status === "rejected") {
    throw deptRecords.reason;
  }

  log(`SP : ${merged.size} fiches mairies/annexes retenues.`);
  return [...merged.values()];
}

function buildOverpassDeptQuery(deptCode, serverTimeoutS) {
  const safeDept = String(deptCode).replace(/[^0-9A-Za-z]/g, "");
  return `
[out:json][timeout:${serverTimeoutS}];
area["admin_level"="6"]["ref:INSEE"="${safeDept}"]->.dept;
(
  nwr["amenity"="townhall"](area.dept);
  nwr["office"="government"]["name"~"(mairie|hôtel de ville|hotel de ville|annexe|proximité|proximite|quartier|secteur|déléguée|deleguee|antenne|bureau municipal|maison de la proximité)",i](area.dept);
  nwr["amenity"="community_centre"]["name"~"mairie",i](area.dept);
);
out center tags;
`.trim();
}

async function fetchOsmMairiesRecords(deptCode) {
  const query = buildOverpassDeptQuery(deptCode, 25);
  let bestElements = null;

  for (const endpoint of OVERPASS_ENDPOINTS) {
    if (overpassDeadEndpoints.has(endpoint)) continue;
    const t0 = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);

    try {
      const res = await fetch(endpoint, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
          "User-Agent": "toutpres-unifie-territoire/1.0",
        },
        body: `data=${encodeURIComponent(query)}`,
      });

      const rawText = await res.text();
      if (!res.ok) {
        const msg = `HTTP ${res.status} en ${Date.now() - t0} ms`;
        warn(`Overpass KO (${endpoint}) : ${msg}`);
        if ([429, 502, 503, 504].includes(res.status)) {
          overpassDeadEndpoints.add(endpoint);
        }
        continue;
      }

      const trimmed = rawText.trim();
      if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
        warn(
          `Overpass non-JSON (${endpoint}) : ${trimmed.slice(0, 40).replace(/\s+/g, " ")}`
        );
        overpassDeadEndpoints.add(endpoint);
        continue;
      }

      const json = JSON.parse(trimmed);
      const elements = Array.isArray(json?.elements) ? json.elements : [];
      if (json?.remark) {
        if (!bestElements || elements.length > bestElements.length) {
          bestElements = elements;
        }
        continue;
      }

      log(
        `Overpass OK (${endpoint}) : ${elements.length} éléments en ${Date.now() - t0} ms.`
      );
      return mapOsmElements(elements);
    } catch (err) {
      const isAbort = err?.name === "AbortError";
      const msg = isAbort ? "timeout client" : formatErrorMessage(err);
      warn(`Overpass erreur (${endpoint}) : ${msg}`);
      if (
        isAbort ||
        /\b(fetch failed|429|502|503|504|timeout|aborted)\b/i.test(msg)
      ) {
        overpassDeadEndpoints.add(endpoint);
      }
      await sleep(500);
    } finally {
      clearTimeout(timer);
    }
  }

  return bestElements ? mapOsmElements(bestElements) : [];
}

function mapOsmElements(elements) {
  const byOsmId = new Map();

  for (const el of elements) {
    const tags = el?.tags || {};
    const nom = cleanText(
      tags.name || tags.official_name || tags.alt_name || ""
    );
    const isTownhall = tags.amenity === "townhall";
    if (!isTownhall && !isMairieRecord({ nom })) continue;

    const lat = toCoord(el?.lat ?? el?.center?.lat);
    const lon = toCoord(el?.lon ?? el?.center?.lon);
    const street = [tags["addr:housenumber"], tags["addr:street"]]
      .filter(Boolean)
      .join(" ");
    const cityPart = [tags["addr:postcode"], tags["addr:city"]]
      .filter(Boolean)
      .join(" ");
    const adresse = [street, cityPart].filter(Boolean).join(", ");
    const osmId = `${el.type}/${el.id}`;

    byOsmId.set(osmId, {
      nom,
      code_insee_commune: tags["ref:INSEE"] || tags["addr:insee"] || null,
      latitude: Number.isFinite(lat) ? lat : null,
      longitude: Number.isFinite(lon) ? lon : null,
      telephone: tags.phone || tags["contact:phone"] || null,
      adresse_courriel: tags.email || tags["contact:email"] || null,
      site_internet: tags.website || tags["contact:website"] || null,
      plage_ouverture: tags.opening_hours || null,
      adresse: adresse || null,
      osmId,
      sourceType: "openstreetmap",
    });
  }

  return [...byOsmId.values()];
}

function buildMairieItem({
  id,
  commune,
  nom,
  sousType,
  telephone = null,
  email = null,
  siteWeb = null,
  horaires = [],
  adresse,
  codePostal = null,
  latitude = null,
  longitude = null,
  osmId = null,
  sources,
  statutVerification = "confirme",
  motifRattachement,
}) {
  return {
    id,
    idService: id,
    collecteur: "mairies",
    categorie: CATEGORY_LABEL,
    categorieAffichage: CATEGORY_LABEL,
    type: "mairie",
    sousType,
    nom,
    commune: commune.nom,
    codeInsee: commune.code,
    codePostal,
    adresse,
    implantationCommuneInsee: commune.code,
    implantationCommuneNom: commune.nom,
    epciCode: commune.epciCode || null,
    communeStrict: true,
    distanceKm: 0,
    gestionnaire: `Commune de ${commune.nom}`,
    telephone,
    email,
    siteWeb,
    horaires,
    latitude,
    longitude,
    siret: null,
    osmId,
    statutVerification,
    rattachement: "confirme",
    motifRattachement:
      motifRattachement || `${sousType} implantée dans la commune`,
    source: sources[0],
    sources,
    dateCollecte: COLLECT_DATE,
    preuves: [`Code INSEE : ${commune.code}`],
  };
}

function sourceFor(sourceType, osmId) {
  const url =
    sourceType === "openstreetmap"
      ? osmId
        ? `https://www.openstreetmap.org/${osmId}`
        : "https://www.openstreetmap.org/"
      : "https://api-lannuaire.service-public.fr/";
  return { type: sourceType, url, dateCollecte: COLLECT_DATE };
}

export async function collectMairies(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode);
  const communesByCode = new Map(
    communesBase.map((c) => [cleanText(c.code).toUpperCase(), c])
  );
  const byInsee = new Map();
  const seenKeys = new Set();
  const usedIds = new Set();
  const banCache = new Map();

  const [spRes, osmRes] = await Promise.allSettled([
    fetchMairiesRecords(cleanDept),
    fetchOsmMairiesRecords(cleanDept),
  ]);

  const spRecords =
    spRes.status === "fulfilled"
      ? spRes.value
      : (warn("SP en échec :", formatErrorMessage(spRes.reason)), []);
  const osmRecords =
    osmRes.status === "fulfilled"
      ? osmRes.value
      : (warn("OSM en échec :", formatErrorMessage(osmRes.reason)), []);

  if (spRes.status === "rejected" && osmRes.status === "rejected") {
    throw spRes.reason;
  }

  const records = [...spRecords, ...osmRecords];
  let droppedNoCommune = 0;

  const enriched = await mapWithConcurrency(records, CONCURRENCY, async (r) => {
    const rawCodes = Array.isArray(r.code_insee_commune)
      ? r.code_insee_commune
      : String(r.code_insee_commune || "").split(/[,;|]+/);
    const codeInsee = rawCodes
      .map((c) => cleanText(c).toUpperCase())
      .find((c) => INSEE_CODE_RE.test(c) && communesByCode.has(c));

    let commune = codeInsee ? communesByCode.get(codeInsee) : null;
    const rawLat = firstFinite(
      toCoord(r.latitude),
      toCoord(r.geopoint?.lat),
      toCoord(r.lat)
    );
    const rawLon = firstFinite(
      toCoord(r.longitude),
      toCoord(r.geopoint?.lon),
      toCoord(r.lon)
    );
    const ownCoords = Number.isFinite(rawLat) && Number.isFinite(rawLon);

    if (!commune && ownCoords) {
      commune = findNearestCommuneLocal(rawLat, rawLon, communesBase, 6);
    }
    if (!commune) {
      droppedNoCommune += 1;
      return null;
    }

    const nom = cleanText(r.nom || `Mairie de ${commune.nom}`);
    const telephone = extractPrimaryPhone(r.telephone);
    const email =
      extractEmail(r.adresse_courriel ?? r.courriel ?? r.email ?? r.mail) ||
      null;
    const siteWeb = extractSiteWeb(r.site_internet) || null;
    const horaires = extractHoraires(r.plage_ouverture ?? r.ouverture);

    let adresse = resolveAddress(r.adresse, r.sourceType, commune);
    let codePostal = commune.codePostal || null;
    let latitude = ownCoords
      ? rawLat
      : typeof commune.lat === "number"
        ? commune.lat
        : null;
    let longitude = ownCoords
      ? rawLon
      : typeof commune.lon === "number"
        ? commune.lon
        : null;

    if (adresse && r.sourceType !== "openstreetmap") {
      const banKey = `${commune.code}|${adresse}|${codePostal || ""}`;
      if (!banCache.has(banKey)) {
        banCache.set(
          banKey,
          (async () => {
            try {
              return await geocodeAndVerifyCommune({
                adresse,
                codeInsee: commune.code,
                codePostalFallback: codePostal,
              });
            } catch {
              return null;
            }
          })()
        );
      }

      const ban = await banCache.get(banKey);
      if (ban) {
        adresse = ban.adresseNormalisee || adresse;
        codePostal = ban.codePostal || codePostal || null;
        if (typeof ban.latitude === "number") latitude = ban.latitude;
        if (typeof ban.longitude === "number") longitude = ban.longitude;
      }
    }

    return {
      commune,
      nom,
      telephone,
      email,
      siteWeb,
      horaires,
      adresse,
      codePostal,
      latitude,
      longitude,
      ownCoords,
      osmId: r.osmId || null,
      sourceType: r.sourceType || "service_public",
    };
  });

  const sousTypeCounts = new Map();

  for (const entry of enriched) {
    if (!entry) continue;
    const { commune, nom, adresse, sourceType, osmId } = entry;

    const dedupeKey = `${commune.code}|${normalizeKeyPart(nom)}|${normalizeKeyPart(adresse)}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const siblings = byInsee.get(commune.code) || [];
    const sousType = detectMairieSousType(nom);

    if (sourceType === "openstreetmap") {
      const nomKey = normalizeKeyPart(nom);
      const near = siblings.find(
        (s) =>
          normalizeKeyPart(s.nom) === nomKey ||
          (sousType === "Mairie" && s.sousType === "Mairie") ||
          (entry.ownCoords &&
            typeof s.latitude === "number" &&
            typeof s.longitude === "number" &&
            distanceKm(
              entry.latitude,
              entry.longitude,
              s.latitude,
              s.longitude
            ) < 0.08)
      );
      if (near) {
        near.sources.push(sourceFor("openstreetmap", osmId));
        near.osmId = near.osmId || osmId;
        if (!near.telephone && entry.telephone) near.telephone = entry.telephone;
        if (!near.email && entry.email) near.email = entry.email;
        if (!near.siteWeb && entry.siteWeb) near.siteWeb = entry.siteWeb;
        if (
          (!near.horaires || near.horaires.length === 0) &&
          entry.horaires?.length
        ) {
          near.horaires = entry.horaires;
        }
        continue;
      }
    }

    let id = `mairie-${commune.code}-${slugify(nom)}`;
    if (usedIds.has(id)) {
      id = `${id}-${shortHash(dedupeKey)}`;
    }
    usedIds.add(id);

    sousTypeCounts.set(sousType, (sousTypeCounts.get(sousType) || 0) + 1);

    siblings.push(
      buildMairieItem({
        id,
        commune,
        nom,
        sousType,
        telephone: entry.telephone,
        email: entry.email,
        siteWeb: entry.siteWeb,
        horaires: entry.horaires,
        adresse,
        codePostal: entry.codePostal,
        latitude: entry.latitude,
        longitude: entry.longitude,
        osmId,
        sources: [sourceFor(sourceType, osmId)],
      })
    );
    byInsee.set(commune.code, siblings);
  }

  for (const commune of communesBase) {
    if (byInsee.has(commune.code)) continue;
    const nom = `Mairie de ${commune.nom}`;
    const id = `mairie-${commune.code}-${slugify(nom)}`;
    sousTypeCounts.set("Mairie", (sousTypeCounts.get("Mairie") || 0) + 1);
    byInsee.set(commune.code, [
      buildMairieItem({
        id,
        commune,
        nom,
        sousType: "Mairie",
        adresse: `${commune.codePostal || ""} ${commune.nom}`.trim(),
        codePostal: commune.codePostal || null,
        latitude: commune.lat ?? null,
        longitude: commune.lon ?? null,
        sources: [
          {
            type: "geo_api_gouv",
            url: "https://geo.api.gouv.fr/",
            dateCollecte: COLLECT_DATE,
          },
        ],
        statutVerification: "a_verifier",
        motifRattachement: "Commune référencée (API Géo)",
      }),
    ]);
  }

  log(
    `${byInsee.size} communes couvertes (SP: ${spRecords.length}, OSM: ${osmRecords.length}, rejetées sans commune: ${droppedNoCommune}).`
  );
  return byInsee;
}
