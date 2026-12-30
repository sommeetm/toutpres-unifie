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
import {
  haversineKm,
  resolveCommuneByCoords,
} from "../lib/commune-resolver.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);
const CATEGORY_LABEL = "Service public & France Services";
const MAX_PROXIMITY_RADIUS_KM = 30;
const MAX_PROXIMITY_RESULTS = 8;
const MAX_PAGES = 250;
const CONCURRENCY = 6;

const INSEE_CODE_RE = /^(?:\d{5}|2[AB]\d{3})$/i;

const FRANCE_SERVICES_RE = /\bfrance\s+services?\b/i;
const ITINERANT_RE =
  /\b(itinerant|itineraire|bus|mobile|permanence|antenne)\b/;

// Exclure strictement tout ce qui relève de Police & Gendarmerie (ainsi que Mairies, La Poste, Santé, Déchèteries)
const EXCLUDED_OTHER_COLLECTORS_RE =
  /\b(gendarmerie|brigade\s+de\s+proximite|brigade\s+territoriale|brigade\s+motorisee|peloton\s+de\s+surveillance|commissariat|hotel\s+de\s+police|police\s+nationale|police\s+municipale|la\s+poste|bureau\s+de\s+poste|agence\s+postale|relais\s+poste|centre\s+hospitalier|hopital|ehpad|decheterie)\b/;

const MAIRIE_ONLY_RE = /\b(mairie|hotel\s+de\s+ville)\b/;

const SERVICE_TYPES = [
  {
    type: "prefecture",
    re: /\b(prefecture|sous\s+prefecture|point\s+d\s*accueil\s+numerique)\b/,
  },
  {
    type: "finances_publiques",
    re: /\b(finances\s+publiques|service\s+des\s+impots|service\s+de\s+gestion\s+comptable|tresorerie|centre\s+des\s+impots|\bsip\b|\bsie\b|\bsgc\b)\b/,
  },
  {
    type: "protection_sociale",
    re: /\b(caisse\s+d\s*allocations\s+familiales|\bcaf\b|assurance\s+maladie|\bcpam\b|\bcarsat\b|\bmsa\b|mutualite\s+sociale\s+agricole|\burssaf\b)\b/,
  },
  {
    type: "emploi",
    re: /\b(france\s+travail|pole\s+emploi|mission\s+locale|cap\s+emploi)\b/,
  },
  {
    type: "justice",
    re: /\b(tribunal|cour\s+d\s*appel|prud\s*hommes|maison\s+de\s+justice|point\s+justice|conseil\s+departemental\s+de\s+l\s*acces\s+au\s+droit)\b/,
  },
  {
    type: "administration_publique",
    re: /\b(direction\s+departementale|ddets|ddpp|ddtm|dsden|inspection\s+academique|onacvg|maison\s+departementale\s+des\s+personnes\s+handicapees|\bmdph\b|chambre\s+de\s+commerce|chambre\s+de\s+metiers|chambre\s+d\s*agriculture)\b/,
  },
];

const deptRunCache = new Map();

function getCommuneCode(c) {
  return cleanText(
    c?.code || c?.codeInsee || c?.code_commune || c?.insee || ""
  ).toUpperCase();
}

function shortHash(value) {
  return createHash("sha1").update(String(value)).digest("hex").slice(0, 6);
}

async function parseJsonSafe(res) {
  const text = await res.text();
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    throw new Error(
      `Réponse non-JSON (${trimmed.slice(0, 40).replace(/\s+/g, " ")})`
    );
  }
  return JSON.parse(trimmed);
}

function roundDistanceKm(dist) {
  return Number.isFinite(dist) ? Math.round(dist * 10) / 10 : null;
}

function detectItinerant(record) {
  const combinedNorm = normalizeKeyPart(
    [
      record?.nom || "",
      record?.mission || "",
      record?.information_complementaire || "",
      record?.type_organisme || "",
    ].join(" ")
  );
  return ITINERANT_RE.test(combinedNorm);
}

function classifyRecord(record) {
  const nom = cleanText(record?.nom || "");
  const nomNorm = normalizeKeyPart(nom);
  if (!nomNorm) return null;

  if (EXCLUDED_OTHER_COLLECTORS_RE.test(nomNorm)) {
    return null;
  }

  if (FRANCE_SERVICES_RE.test(nomNorm)) {
    return detectItinerant(record)
      ? "france_services_itinerant"
      : "france_services";
  }

  if (MAIRIE_ONLY_RE.test(nomNorm)) {
    return null;
  }

  for (const entry of SERVICE_TYPES) {
    if (entry.re.test(nomNorm)) {
      return entry.type;
    }
  }

  return null;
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

function parseCommuneCodes(rawInsee, deptCode) {
  const deptUpper = cleanText(deptCode).toUpperCase();
  const candidates = [];
  if (Array.isArray(rawInsee)) {
    for (const v of rawInsee) candidates.push(cleanText(v).toUpperCase());
  } else if (typeof rawInsee === "string") {
    for (const part of rawInsee.split(/[,;|]+/)) {
      const c = cleanText(part).toUpperCase();
      if (c) candidates.push(c);
    }
  }
  return Array.from(
    new Set(
      candidates.filter(
        (code) => INSEE_CODE_RE.test(code) && code.startsWith(deptUpper)
      )
    )
  );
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

async function fetchAllRecords(deptCode) {
  const records = [];
  const limit = 100;
  let offset = 0;
  let total = Infinity;
  let pages = 0;

  while (offset < total && pages < MAX_PAGES) {
    pages += 1;
    const where = encodeURIComponent(
      `startswith(code_insee_commune, "${deptCode}")`
    );
    const url = `https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?where=${where}&limit=${limit}&offset=${offset}`;

    const res = await fetchWithRetry(url, {
      retries: 2,
      timeoutMs: 12000,
      label: `Service-Public & France Services (${deptCode}, offset=${offset})`,
      cacheNamespace: "service-public-unified-v1",
      cacheMaxAgeMs: 24 * 3600 * 1000,
    });

    const json = await parseJsonSafe(res);
    total = json.total_count ?? 0;
    const pageRecords = Array.isArray(json.results) ? json.results : [];
    if (pageRecords.length === 0) break;

    for (const r of pageRecords) {
      const subType = classifyRecord(r);
      if (subType) {
        records.push({ record: r, subType });
      }
    }

    offset += limit;
  }

  return records;
}

async function buildServicePublicMap(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode).toUpperCase();
  const communesByCode = new Map(
    communesBase
      .map((c) => [getCommuneCode(c), c])
      .filter(([k]) => Boolean(k))
  );
  const byInsee = new Map();
  const seenKeys = new Set();
  const usedIds = new Set();
  const banCache = new Map();
  const coordCache = new Map();

  const fixedFranceServices = [];
  const fixedOtherServices = [];

  const rawEntries = await fetchAllRecords(cleanDept);

  const enrichedEntries = await mapWithConcurrency(
    rawEntries,
    CONCURRENCY,
    async ({ record: r, subType }) => {
      const nom = cleanText(r.nom || "");
      if (!nom) return null;

      const codesInsee = parseCommuneCodes(r.code_insee_commune, cleanDept);
      let primaryCommune =
        codesInsee.map((code) => communesByCode.get(code)).find(Boolean) || null;

      const rawLat = Number(r.latitude ?? r.geopoint?.lat);
      const rawLon = Number(r.longitude ?? r.geopoint?.lon);
      if (
        !primaryCommune &&
        Number.isFinite(rawLat) &&
        Number.isFinite(rawLon)
      ) {
        primaryCommune = await resolveCommuneByCoords(
          rawLat,
          rawLon,
          communesBase,
          coordCache
        );
      }

      if (!primaryCommune) return null;

      const primaryCode = getCommuneCode(primaryCommune);
      const telephone = extractPrimaryPhone(r.telephone);
      const email =
        extractEmail(r.adresse_courriel ?? r.courriel ?? r.email ?? r.mail) ||
        null;
      const siteWeb = extractSiteWeb(r.site_internet) || null;
      const horaires = extractHoraires(r.plage_ouverture ?? r.ouverture);
      const adresseServicePublic = formatServicePublicAddress(r.adresse);

      let adresse =
        adresseServicePublic ||
        `${primaryCommune.codePostal || ""} ${primaryCommune.nom}`.trim() ||
        null;
      let codePostal = primaryCommune.codePostal || null;
      let latitude = Number.isFinite(rawLat)
        ? rawLat
        : typeof primaryCommune.lat === "number"
          ? primaryCommune.lat
          : null;
      let longitude = Number.isFinite(rawLon)
        ? rawLon
        : typeof primaryCommune.lon === "number"
          ? primaryCommune.lon
          : null;

      if (adresse) {
        const banKey = `${primaryCode}|${adresse}|${codePostal || ""}`;
        if (!banCache.has(banKey)) {
          banCache.set(
            banKey,
            (async () => {
              try {
                return await geocodeAndVerifyCommune({
                  adresse,
                  codeInsee: primaryCode,
                  codePostalFallback: codePostal,
                });
              } catch {
                return null;
              }
            })()
          );
        }

        const banCheck = await banCache.get(banKey);
        if (banCheck) {
          adresse = banCheck.adresseNormalisee || adresse;
          codePostal = banCheck.codePostal || codePostal || null;
          if (typeof banCheck.latitude === "number") {
            latitude = banCheck.latitude;
          }
          if (typeof banCheck.longitude === "number") {
            longitude = banCheck.longitude;
          }
        }
      }

      return {
        r,
        subType,
        nom,
        codesInsee,
        primaryCommune,
        primaryCode,
        telephone,
        email,
        siteWeb,
        horaires,
        adresse,
        codePostal,
        latitude,
        longitude,
      };
    }
  );

  for (const entry of enrichedEntries) {
    if (!entry) continue;
    const {
      r,
      subType,
      nom,
      codesInsee,
      primaryCommune,
      primaryCode,
      telephone,
      email,
      siteWeb,
      horaires,
      adresse,
      codePostal,
      latitude,
      longitude,
    } = entry;

    const isItinerant = subType === "france_services_itinerant";
    const targetCommunes = isItinerant
      ? Array.from(
          new Map(
            [primaryCommune, ...codesInsee.map((code) => communesByCode.get(code))]
              .filter(Boolean)
              .map((c) => [getCommuneCode(c), c])
          ).values()
        )
      : [primaryCommune];

    const gestionnaire =
      cleanText(r.affectataire || "") ||
      (subType.startsWith("france_services")
        ? `Commune de ${primaryCommune.nom}`
        : "Administration publique");

    for (const targetCommune of targetCommunes) {
      const targetCode = getCommuneCode(targetCommune);
      if (!targetCode) continue;

      const dedupeKey = `${targetCode}|${normalizeKeyPart(nom)}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const communeStrict =
        !isItinerant && targetCode === primaryCode;

      const itemLat =
        targetCode === primaryCode
          ? latitude
          : typeof targetCommune.lat === "number"
            ? targetCommune.lat
            : null;
      const itemLon =
        targetCode === primaryCode
          ? longitude
          : typeof targetCommune.lon === "number"
            ? targetCommune.lon
            : null;

      const distanceKm = communeStrict
        ? 0
        : roundDistanceKm(
            haversineKm(
              targetCommune.lat,
              targetCommune.lon,
              latitude,
              longitude
            )
          );

      let id = `sp-fs-${targetCode}-${slugify(
        `${nom}-${primaryCode}`
      )}`;
      if (usedIds.has(id)) {
        id = `${id}-${shortHash(dedupeKey)}`;
      }
      usedIds.add(id);

      const item = {
        id,
        idService: id,
        categorie: CATEGORY_LABEL,
        categorieAffichage: CATEGORY_LABEL,
        type: subType,
        nom,
        commune: targetCommune.nom,
        codeInsee: targetCode,
        codePostal:
          targetCode === primaryCode
            ? codePostal
            : targetCommune.codePostal || null,
        adresse:
          targetCode === primaryCode
            ? adresse
            : `${targetCommune.codePostal || ""} ${targetCommune.nom}`.trim() ||
              adresse,
        implantationCommuneInsee: primaryCode,
        implantationCommuneNom: primaryCommune.nom,
        epciCode: primaryCommune.epciCode || null,
        communeStrict,
        distanceKm,
        gestionnaire,
        telephone,
        email,
        siteWeb,
        horaires,
        latitude: itemLat,
        longitude: itemLon,
        siret: null,
        osmId: null,
        statutVerification: "confirme",
        rattachement: communeStrict ? "confirme" : "itinerant_rattache",
        motifRattachement: communeStrict
          ? subType === "france_services"
            ? "Espace France Services implanté dans la commune (Annuaire Service-Public)"
            : "Administration ou service public implanté dans la commune (Annuaire Service-Public)"
          : `Service France Services itinérant / rattaché (implantation : ${primaryCommune.nom})`,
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
        preuves: [
          "Source : Annuaire Service-Public",
          `Code INSEE : ${targetCode}`,
          ...(isItinerant
            ? [
                `Commune d'implantation : ${primaryCommune.nom} (${primaryCode})`,
              ]
            : []),
          ...(horaires.length > 0
            ? [`Horaires : ${horaires.length} plage(s)`]
            : []),
        ],
      };

      const list = byInsee.get(targetCode) || [];
      list.push(item);
      byInsee.set(targetCode, list);

      if (communeStrict) {
        if (subType === "france_services") {
          fixedFranceServices.push(item);
        } else {
          fixedOtherServices.push(item);
        }
      }
    }
  }

  let proximityAttachedCommunes = 0;
  const allFixedServices = [...fixedFranceServices, ...fixedOtherServices];

  for (const commune of communesBase) {
    const communeCode = getCommuneCode(commune);
    if (!communeCode) continue;

    const existingList = byInsee.get(communeCode) || [];
    const existingImplantationKeys = new Set(
      existingList.map(
        (x) => `${x.implantationCommuneInsee}|${normalizeKeyPart(x.nom)}`
      )
    );

    const proximityCandidates = [];
    const nearbyRanked = allFixedServices
      .filter((srv) => srv.implantationCommuneInsee !== communeCode)
      .map((srv) => ({
        srv,
        sameEpci:
          Boolean(commune.epciCode) &&
          Boolean(srv.epciCode) &&
          commune.epciCode === srv.epciCode,
        dist: haversineKm(
          commune.lat,
          commune.lon,
          srv.latitude,
          srv.longitude
        ),
      }))
      .filter(
        ({ dist }) => Number.isFinite(dist) && dist <= MAX_PROXIMITY_RADIUS_KM
      )
      .sort((a, b) => {
        if (a.sameEpci !== b.sameEpci) return a.sameEpci ? -1 : 1;
        return a.dist - b.dist;
      });

    for (const { srv, dist, sameEpci } of nearbyRanked) {
      if (proximityCandidates.length >= MAX_PROXIMITY_RESULTS) break;
      const key = `${srv.implantationCommuneInsee}|${normalizeKeyPart(srv.nom)}`;
      if (existingImplantationKeys.has(key)) continue;
      existingImplantationKeys.add(key);

      const distanceKm = roundDistanceKm(dist);
      let proxId = `sp-fs-prox-${communeCode}-${slugify(
        `${srv.nom}-${srv.implantationCommuneInsee}`
      )}`;
      if (usedIds.has(proxId)) {
        proxId = `${proxId}-${shortHash(key)}`;
      }
      usedIds.add(proxId);

      const motif = `${
        sameEpci ? "Même intercommunalité" : "Service public de proximité"
      } situé à ${srv.implantationCommuneNom}${
        typeof distanceKm === "number" ? ` (${distanceKm} km)` : ""
      }`;

      proximityCandidates.push({
        ...srv,
        id: proxId,
        idService: proxId,
        commune: commune.nom,
        codeInsee: communeCode,
        communeStrict: false,
        distanceKm,
        rattachement: sameEpci ? "epci" : "proximite",
        motifRattachement: motif,
        preuves: [motif],
      });
    }

    if (proximityCandidates.length > 0) {
      byInsee.set(communeCode, [...existingList, ...proximityCandidates]);
      proximityAttachedCommunes += 1;
    }
  }

  let totalPublished = 0;
  for (const list of byInsee.values()) {
    list.sort((a, b) => {
      const distA =
        typeof a.distanceKm === "number"
          ? a.distanceKm
          : Number.POSITIVE_INFINITY;
      const distB =
        typeof b.distanceKm === "number"
          ? b.distanceKm
          : Number.POSITIVE_INFINITY;
      if (distA !== distB) {
        return distA - distB;
      }
      if (a.communeStrict !== b.communeStrict) {
        return a.communeStrict ? -1 : 1;
      }
      return a.nom.localeCompare(b.nom, "fr");
    });
    totalPublished += list.length;
  }

  console.log(
    `[${CATEGORY_LABEL}] ${totalPublished} fiches publiées sur ${byInsee.size} communes (${fixedFranceServices.length} France Services fixes, ${fixedOtherServices.length} administrations fixes, ${proximityAttachedCommunes} communes complétées par proximité — département ${cleanDept}).`
  );

  return byInsee;
}

export async function collectServicePublic(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode).toUpperCase();
  const firstCode = getCommuneCode(communesBase[0]);
  const lastCode = getCommuneCode(communesBase[communesBase.length - 1]);
  const cacheKey = `${cleanDept}:${communesBase.length}:${firstCode}:${lastCode}`;

  if (!deptRunCache.has(cacheKey)) {
    deptRunCache.set(cacheKey, buildServicePublicMap(cleanDept, communesBase));
  }

  return deptRunCache.get(cacheKey);
}
