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
const CATEGORY_LABEL = "Gendarmerie & police";
const MAX_PROXIMITY_RADIUS_KM = 25;
const MAX_PROXIMITY_RESULTS = 4;
const CONCURRENCY = 6;
const INSEE_CODE_RE = /^(?:\d{5}|2[AB]\d{3})$/i;

const POLICE_RE =
  /\b(commissariat|police\s+municipale|police\s+nationale|hotel\s+de\s+police|poste\s+de\s+police|direction\s+(inter)?departementale\s+de\s+la\s+police|ddsp|dipn|police\s+aux\s+frontieres|\bpaf\b|\bcrs\b|\bpolice\b)\b/i;

const GENDARMERIE_RE =
  /\b(gendarmerie|brigade\s+(de\s+proximite|territoriale|motorisee|fluviale|aerienne|de\s+recherches)|peloton\s+de\s+surveillance|escadron\s+de\s+gendarmerie|groupement\s+de\s+gendarmerie|maison\s+de\s+protection\s+des\s+familles)\b/i;

function getCommuneCode(c) {
  return cleanText(
    c?.code || c?.codeInsee || c?.code_commune || c?.insee || ""
  ).toUpperCase();
}

function formatErrorMessage(err) {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === "object" && "message" in err && err.message) {
    return String(err.message);
  }
  return String(err ?? "erreur inconnue");
}

function shortHash(value) {
  return createHash("sha1").update(String(value)).digest("hex").slice(0, 6);
}

function roundDistanceKm(dist) {
  return Number.isFinite(dist) ? Math.round(dist * 10) / 10 : null;
}

function classifySecurityUnit(nom = "") {
  const cleaned = cleanText(nom);
  const nomNorm = normalizeKeyPart(cleaned);
  if (!nomNorm) return null;

  const isPolice = POLICE_RE.test(nomNorm);
  const isGendarmerie = GENDARMERIE_RE.test(nomNorm);

  if (!isPolice && !isGendarmerie) return null;

  if (isPolice && !isGendarmerie) {
    return { type: "police", sousType: "Police" };
  }
  return { type: "gendarmerie", sousType: "Gendarmerie" };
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

async function fetchSecuriteRecords(deptCode) {
  const deptUpper = cleanText(deptCode).toUpperCase();
  const records = [];
  const limit = 100;
  let offset = 0;
  let total = Infinity;
  let pages = 0;

  while (offset < total && pages < 200) {
    pages += 1;
    const where = encodeURIComponent(
      `startswith(code_insee_commune, "${deptUpper}")`
    );
    const url = `https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?where=${where}&limit=${limit}&offset=${offset}`;

    const res = await fetchWithRetry(url, {
      retries: 2,
      timeoutMs: 12000,
      label: `Gendarmerie & Police (${deptUpper}, offset=${offset})`,
      cacheNamespace: "service-public-securite-v1",
      cacheMaxAgeMs: 24 * 3600 * 1000,
    });

    const json = await parseJsonSafe(res);
    total = json.total_count ?? 0;
    const pageRecords = Array.isArray(json.results) ? json.results : [];
    if (pageRecords.length === 0) break;

    for (const r of pageRecords) {
      if (classifySecurityUnit(r?.nom || "")) {
        records.push(r);
      }
    }

    offset += limit;
  }

  return records;
}

export async function collectGendarmerie(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode).toUpperCase();
  const communesByCode = new Map(
    communesBase
      .map((c) => [getCommuneCode(c), c])
      .filter(([k]) => Boolean(k))
  );
  const byInsee = new Map();
  const directItems = [];
  const seenKeys = new Set();
  const usedIds = new Set();
  const banCache = new Map();
  const coordCache = new Map();

  let records = [];
  try {
    records = await fetchSecuriteRecords(cleanDept);
  } catch (err) {
    console.warn(
      `[${CATEGORY_LABEL}] Service-Public en échec : ${formatErrorMessage(err)}`
    );
    return byInsee;
  }

  const enriched = await mapWithConcurrency(records, CONCURRENCY, async (r) => {
    const rawCodes = Array.isArray(r.code_insee_commune)
      ? r.code_insee_commune
      : String(r.code_insee_commune || "").split(/[,;|]+/);
    const codeInsee = rawCodes
      .map((c) => cleanText(c).toUpperCase())
      .find((c) => INSEE_CODE_RE.test(c) && communesByCode.has(c));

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

    const communeCode = getCommuneCode(commune);
    if (!communeCode) return null;

    const nom = cleanText(r.nom || "");
    const classified = classifySecurityUnit(nom);
    if (!nom || !classified) return null;

    const { type, sousType } = classified;

    let adresse =
      formatServicePublicAddress(r.adresse) ||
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

    if (adresse) {
      const banKey = `${communeCode}|${adresse}|${codePostal || ""}`;
      if (!banCache.has(banKey)) {
        banCache.set(
          banKey,
          (async () => {
            try {
              return await geocodeAndVerifyCommune({
                adresse,
                codeInsee: communeCode,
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
      communeCode,
      nom,
      type,
      sousType,
      adresse,
      codePostal,
      latitude,
      longitude,
      telephone: extractPrimaryPhone(r.telephone),
      email:
        extractEmail(r.adresse_courriel ?? r.courriel ?? r.email ?? r.mail) ||
        null,
      siteWeb: extractSiteWeb(r.site_internet) || null,
      horaires: extractHoraires(r.plage_ouverture ?? r.ouverture),
    };
  });

  for (const entry of enriched) {
    if (!entry) continue;
    const {
      commune,
      communeCode,
      nom,
      type,
      sousType,
      adresse,
      codePostal,
      latitude,
      longitude,
      telephone,
      email,
      siteWeb,
      horaires,
    } = entry;

    const dedupeKey = `${communeCode}|${normalizeKeyPart(nom)}|${normalizeKeyPart(adresse)}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    let id = `secu-${communeCode}-${slugify(nom)}`;
    if (usedIds.has(id)) {
      id = `${id}-${shortHash(dedupeKey)}`;
    }
    usedIds.add(id);

    const item = {
      id,
      idService: id,
      collecteur: "gendarmerie",
      categorie: CATEGORY_LABEL,
      categorieAffichage: CATEGORY_LABEL,
      type,
      sousType,
      nom,
      commune: commune.nom,
      codeInsee: communeCode,
      codePostal,
      adresse,
      implantationCommuneInsee: communeCode,
      implantationCommuneNom: commune.nom,
      epciCode: commune.epciCode || null,
      communeStrict: true,
      distanceKm: 0,
      gestionnaire: null,
      telephone,
      email,
      siteWeb,
      horaires,
      latitude,
      longitude,
      siret: null,
      osmId: null,
      statutVerification: "confirme",
      rattachement: "confirme",
      motifRattachement: `${sousType} implantée dans la commune`,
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
      preuves: [`Code INSEE : ${communeCode}`],
    };

    directItems.push(item);
    const list = byInsee.get(communeCode) || [];
    list.push(item);
    byInsee.set(communeCode, list);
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
        sameEpci:
          Boolean(commune.epciCode) &&
          Boolean(d.epciCode) &&
          commune.epciCode === d.epciCode,
      }))
      .filter((x) => Number.isFinite(x.dist) && x.dist <= MAX_PROXIMITY_RADIUS_KM)
      .sort((a, b) => {
        if (a.sameEpci !== b.sameEpci) return a.sameEpci ? -1 : 1;
        return a.dist - b.dist;
      })
      .slice(0, MAX_PROXIMITY_RESULTS);

    for (const { d, dist, sameEpci } of nearby) {
      const distanceKm = roundDistanceKm(dist);
      let proxId = `secu-prox-${communeCode}-${slugify(
        `${d.nom}-${d.implantationCommuneInsee}`
      )}`;
      if (usedIds.has(proxId)) {
        proxId = `${proxId}-${shortHash(`${communeCode}|${d.idService}`)}`;
      }
      if (seen.has(proxId)) continue;
      seen.add(proxId);
      usedIds.add(proxId);

      const motif = `${sameEpci ? "Même intercommunalité" : "À proximité"} : ${d.implantationCommuneNom} (${distanceKm} km)`;
      current.push({
        ...d,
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

    if (current.length > 0) {
      byInsee.set(communeCode, current);
    }
  }

  const policeCount = directItems.filter((x) => x.type === "police").length;
  const gendarmerieCount = directItems.filter(
    (x) => x.type === "gendarmerie"
  ).length;
  console.log(
    `[${CATEGORY_LABEL}] ${directItems.length} unités directes (${gendarmerieCount} gendarmerie, ${policeCount} police), ${byInsee.size} communes couvertes.`
  );
  return byInsee;
}
