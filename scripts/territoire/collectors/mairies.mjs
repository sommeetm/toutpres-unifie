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

const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://lz4.overpass-api.fr/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];

function normalizeText(value) {
  return cleanText(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function detectMairieSousType(nom) {
  const n = normalizeText(nom);
  if (n.includes("hotel de ville")) return "Hôtel de Ville";
  if (n.includes("proximite")) return "Mairie de proximité";
  if (n.includes("quartier")) return "Mairie de quartier";
  if (n.includes("secteur")) return "Mairie de secteur";
  if (n.includes("deleguee")) return "Mairie déléguée";
  if (n.includes("annexe") || n.includes("antenne")) return "Mairie annexe";
  if (n.includes("arrondissement")) return "Mairie d'arrondissement";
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

function isMairieRecord(r) {
  const nomNorm = normalizeText(r?.nom);
  if (!nomNorm) return false;

  const pivotNorm = normalizeText(
    Array.isArray(r?.pivot)
      ? r.pivot
          .map((p) =>
            typeof p === "string" ? p : p?.type_service_local || ""
          )
          .join(" ")
      : r?.pivot || ""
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

  return /\b(mairie|hotel de ville|mairie annexe|mairie de quartier|mairie de secteur|mairie de proximite|mairie deleguee|mairie d arrondissement|antenne mairie|antenne de mairie|bureau municipal|annexe municipale)\b/.test(
    nomNorm
  );
}

async function fetchMairiesRecords(deptCode) {
  const records = [];
  const limit = 100;
  let offset = 0;
  let total = Infinity;
  let pages = 0;

  while (offset < total && pages < 120) {
    pages += 1;
    const where = encodeURIComponent(
      `startswith(code_insee_commune, "${deptCode}")`
    );
    const url = `https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?where=${where}&limit=${limit}&offset=${offset}`;

    const res = await fetchWithRetry(url, {
      retries: 2,
      timeoutMs: 12000,
      label: `Mairies (${deptCode}, offset=${offset})`,
      cacheNamespace: "service-public-mairies-v3",
      cacheMaxAgeMs: 24 * 3600 * 1000,
    });

    const json = await res.json();
    total = json.total_count ?? 0;
    const pageRecords = Array.isArray(json.results) ? json.results : [];
    if (pageRecords.length === 0) break;

    for (const r of pageRecords) {
      if (isMairieRecord(r)) {
        records.push(r);
      }
    }

    offset += limit;
  }

  return records;
}

function buildOverpassQuery(deptCode) {
  const safeDept = String(deptCode).replace(/[^0-9A-Za-z]/g, "");
  return `
[out:json][timeout:30];
area["admin_level"="6"]["ref:INSEE"="${safeDept}"]->.dept;
(
  nwr["amenity"="townhall"](area.dept);
  nwr["office"="government"]["name"~"(mairie|hôtel de ville|hotel de ville|annexe|proximité|proximite|quartier|secteur|déléguée|deleguee)",i](area.dept);
);
out center tags;
`.trim();
}

async function fetchOsmMairiesRecords(deptCode) {
  const query = buildOverpassQuery(deptCode);

  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30000);
      let res;
      try {
        res = await fetch(endpoint, {
          method: "POST",
          signal: controller.signal,
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": "toutpres-unifie-territoire/1.0",
          },
          body: `data=${encodeURIComponent(query)}`,
        });
      } finally {
        clearTimeout(timer);
      }

      if (!res.ok) continue;
      const json = await res.json();
      const elements = Array.isArray(json?.elements) ? json.elements : [];

      return elements
        .map((el) => {
          const tags = el?.tags || {};
          const nom = cleanText(tags.name || "");
          if (!nom) return null;
          if (!isMairieRecord({ nom })) return null;

          const lat = Number(el?.lat ?? el?.center?.lat);
          const lon = Number(el?.lon ?? el?.center?.lon);
          const street = [tags["addr:housenumber"], tags["addr:street"]]
            .filter(Boolean)
            .join(" ");
          const cityPart = [tags["addr:postcode"], tags["addr:city"]]
            .filter(Boolean)
            .join(" ");
          const adresse = [street, cityPart].filter(Boolean).join(", ");

          return {
            nom,
            code_insee_commune:
              tags["ref:INSEE"] || tags["addr:insee"] || null,
            latitude: Number.isFinite(lat) ? lat : null,
            longitude: Number.isFinite(lon) ? lon : null,
            telephone: tags.phone || tags["contact:phone"] || null,
            adresse_courriel: tags.email || tags["contact:email"] || null,
            site_internet: tags.website || tags["contact:website"] || null,
            plage_ouverture: tags.opening_hours || null,
            adresse: adresse || null,
            osmId: `${el.type}/${el.id}`,
            sourceType: "openstreetmap",
          };
        })
        .filter(Boolean);
    } catch {
      // Essayer le miroir Overpass suivant
    }
  }

  return [];
}

export async function collectMairies(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode);
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  const byInsee = new Map();
  const seenKeys = new Set();
  const banCache = new Map();
  const coordCache = new Map();

  const [spRecords, osmRecords] = await Promise.all([
    fetchMairiesRecords(cleanDept),
    fetchOsmMairiesRecords(cleanDept),
  ]);

  const records = [...spRecords, ...osmRecords];

  const enriched = await mapWithConcurrency(records, CONCURRENCY, async (r) => {
    const rawCodes = Array.isArray(r.code_insee_commune)
      ? r.code_insee_commune
      : String(r.code_insee_commune || "").split(/[,;|]+/);
    const codeInsee = rawCodes
      .map((c) => cleanText(c))
      .find((c) => /^\d{5}$/.test(c) && communesByCode.has(c));

    let commune = codeInsee ? communesByCode.get(codeInsee) : null;
    const rawLat = Number(r.latitude ?? r.geopoint?.lat);
    const rawLon = Number(r.longitude ?? r.geopoint?.lon);

    if (!commune && Number.isFinite(rawLat) && Number.isFinite(rawLon)) {
      commune = await resolveCommuneByCoords(
        rawLat,
        rawLon,
        communesBase,
        coordCache
      );
    }
    if (!commune) return null;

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
    let latitude = Number.isFinite(rawLat)
      ? rawLat
      : typeof commune.lat === "number"
        ? commune.lat
        : null;
    let longitude = Number.isFinite(rawLon)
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
      osmId: r.osmId || null,
      sourceType: r.sourceType || "service_public",
    };
  });

  for (const entry of enriched) {
    if (!entry) continue;
    const {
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
      osmId,
      sourceType,
    } = entry;

    const dedupeKey = `${commune.code}|${normalizeKeyPart(nom)}|${normalizeKeyPart(adresse)}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const sousType = detectMairieSousType(nom);
    const id = `mairie-${commune.code}-${slugify(nom)}`;
    const sourceUrl =
      sourceType === "openstreetmap"
        ? "https://www.openstreetmap.org/"
        : "https://api-lannuaire.service-public.fr/";

    const item = {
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
      statutVerification: "confirme",
      rattachement: "confirme",
      motifRattachement: `${sousType} implantée dans la commune`,
      source: { type: sourceType, url: sourceUrl },
      sources: [{ type: sourceType, url: sourceUrl, dateCollecte: COLLECT_DATE }],
      dateCollecte: COLLECT_DATE,
      preuves: [`Code INSEE : ${commune.code}`],
    };

    const list = byInsee.get(commune.code) || [];
    list.push(item);
    byInsee.set(commune.code, list);
  }

  for (const commune of communesBase) {
    if (byInsee.has(commune.code)) continue;
    const nom = `Mairie de ${commune.nom}`;
    const id = `mairie-${commune.code}-${slugify(nom)}`;
    byInsee.set(commune.code, [
      {
        id,
        idService: id,
        collecteur: "mairies",
        categorie: CATEGORY_LABEL,
        categorieAffichage: CATEGORY_LABEL,
        type: "mairie",
        sousType: "Mairie",
        nom,
        commune: commune.nom,
        codeInsee: commune.code,
        codePostal: commune.codePostal || null,
        adresse: `${commune.codePostal || ""} ${commune.nom}`.trim(),
        implantationCommuneInsee: commune.code,
        implantationCommuneNom: commune.nom,
        epciCode: commune.epciCode || null,
        communeStrict: true,
        distanceKm: 0,
        gestionnaire: `Commune de ${commune.nom}`,
        telephone: null,
        email: null,
        siteWeb: null,
        horaires: [],
        latitude: commune.lat ?? null,
        longitude: commune.lon ?? null,
        siret: null,
        osmId: null,
        statutVerification: "a_verifier",
        rattachement: "confirme",
        motifRattachement: "Commune référencée (API Géo)",
        source: { type: "geo_api_gouv", url: "https://geo.api.gouv.fr/" },
        sources: [
          {
            type: "geo_api_gouv",
            url: "https://geo.api.gouv.fr/",
            dateCollecte: COLLECT_DATE,
          },
        ],
        dateCollecte: COLLECT_DATE,
        preuves: [`Code INSEE : ${commune.code}`],
      },
    ]);
  }

  console.log(
    `[${CATEGORY_LABEL}] ${byInsee.size} communes couvertes (SP: ${spRecords.length}, OSM: ${osmRecords.length}).`
  );
  return byInsee;
}
