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
import { resolveCommuneByCoords } from "../lib/commune-resolver.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);
const CATEGORY_LABEL = "Mairie & démarches";
const CONCURRENCY = 6;

const SP_BASE =
  "https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records";
const SP_CACHE_NS = "service-public-mairies-v4";
const SP_CACHE_MS = 6 * 3600 * 1000;

const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://lz4.overpass-api.fr/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];

const log = (...args) => console.log("[mairies]", ...args);
const warn = (...args) => console.warn("[mairies]", ...args);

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

async function fetchMairiesRecords(deptCode) {
  const records = [];
  const seenIds = new Set();
  const limit = 100;
  let offset = 0;
  let total = Infinity;
  let pages = 0;
  let accepted = 0;
  let rejected = 0;
  let partial = false;

  while (offset < total && pages < 120) {
    if (offset + limit > 10000) {
      warn(
        `SP : fenêtre Opendatasoft (10 000) atteinte pour le département ${deptCode}.`
      );
      break;
    }
    pages += 1;
    const where = encodeURIComponent(
      `startswith(code_insee_commune, "${deptCode}")`
    );
    const url = `${SP_BASE}?where=${where}&limit=${limit}&offset=${offset}`;

    let json;
    try {
      const res = await fetchWithRetry(url, {
        retries: 2,
        timeoutMs: 12000,
        label: `Mairies (${deptCode}, offset=${offset})`,
        cacheNamespace: SP_CACHE_NS,
        cacheMaxAgeMs: SP_CACHE_MS,
      });
      json = await res.json();
    } catch (err) {
      if (pages === 1) throw err;
      partial = true;
      warn(`SP : arrêt partiel à offset=${offset} (${err?.message || err}).`);
      break;
    }

    total = json.total_count ?? 0;
    const pageRecords = Array.isArray(json.results) ? json.results : [];
    if (pageRecords.length === 0) break;

    for (const r of pageRecords) {
      const rid = r?.id ?? r?._id ?? null;
      if (rid) {
        if (seenIds.has(rid)) continue;
        seenIds.add(rid);
      }

      if (isMairieRecord(r)) {
        accepted += 1;
        records.push(r);
      } else {
        rejected += 1;
      }
    }

    offset += limit;
  }

  log(
    `SP : ${accepted} retenues, ${rejected} rejetées, ${pages} pages${partial ? " [PARTIEL]" : ""}.`
  );
  return records;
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
  const query = buildOverpassDeptQuery(deptCode, 30);
  let bestElements = null;

  for (const endpoint of OVERPASS_ENDPOINTS) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const t0 = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 35000);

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
          warn(
            `Overpass KO (${endpoint}, essai ${attempt + 1}/2) : HTTP ${res.status} en ${Date.now() - t0} ms.`
          );
          if ([429, 502, 503, 504].includes(res.status) && attempt === 0) {
            await sleep(2500 + Math.floor(Math.random() * 1500));
            continue;
          }
          break;
        }

        let json;
        try {
          json = JSON.parse(rawText);
        } catch {
          warn(
            `Overpass réponse non-JSON (${endpoint}) : ${rawText.slice(0, 80).replace(/\s+/g, " ")}`
          );
          break;
        }

        const elements = Array.isArray(json?.elements) ? json.elements : [];
        const remark = json?.remark ? String(json.remark).slice(0, 200) : null;

        if (remark) {
          warn(
            `Overpass remark (${endpoint}) : ${remark} (${elements.length} éléments).`
          );
          if (!bestElements || elements.length > bestElements.length) {
            bestElements = elements;
          }
          break;
        }

        log(
          `Overpass OK (${endpoint}) : ${elements.length} éléments en ${Date.now() - t0} ms.`
        );
        return mapOsmElements(elements);
      } catch (err) {
        warn(
          `Overpass erreur (${endpoint}, essai ${attempt + 1}/2) : ${err?.name === "AbortError" ? "timeout client" : err?.message || err}`
        );
        if (attempt === 0) {
          await sleep(1500);
          continue;
        }
        break;
      } finally {
        clearTimeout(timer);
      }
    }
  }

  if (bestElements && bestElements.length > 0) {
    warn(
      `Overpass : utilisation d'un résultat partiel (${bestElements.length} éléments).`
    );
    return mapOsmElements(bestElements);
  }

  return [];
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
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  const byInsee = new Map();
  const seenKeys = new Set();
  const usedIds = new Set();
  const banCache = new Map();
  const coordCache = new Map();

  const [spRes, osmRes] = await Promise.allSettled([
    fetchMairiesRecords(cleanDept),
    fetchOsmMairiesRecords(cleanDept),
  ]);

  const spRecords =
    spRes.status === "fulfilled"
      ? spRes.value
      : (warn("SP en échec :", spRes.reason?.message || spRes.reason), []);
  const osmRecords =
    osmRes.status === "fulfilled"
      ? osmRes.value
      : (warn("OSM en échec :", osmRes.reason?.message || osmRes.reason), []);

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
      .map((c) => cleanText(c))
      .find((c) => /^\d{5}$/.test(c) && communesByCode.has(c));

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
      commune = await resolveCommuneByCoords(
        rawLat,
        rawLon,
        communesBase,
        coordCache
      );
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
    const horaires = Array.isArray(r.plage_ouverture)
      ? r.plage_ouverture
      : extractHoraires(r.plage_ouverture ?? r.ouverture);

    let adresse =
      (typeof r.adresse === "string"
        ? cleanText(r.adresse)
        : formatServicePublicAddress(r.adresse)) ||
      `${commune.codePostal || ""} ${commune.nom}`.trim();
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

    if (sourceType === "openstreetmap") {
      const nomKey = normalizeKeyPart(nom);
      const near = siblings.find(
        (s) =>
          normalizeKeyPart(s.nom) === nomKey ||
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
        continue;
      }
    }

    const sousType = detectMairieSousType(nom);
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

  const sousTypeSummary = [...sousTypeCounts.entries()]
    .map(([k, v]) => `${k}:${v}`)
    .join(", ");

  log(
    `${byInsee.size} communes couvertes (SP: ${spRecords.length}, OSM: ${osmRecords.length}, rejetées sans commune: ${droppedNoCommune}) [${sousTypeSummary}].`
  );
  return byInsee;
}
