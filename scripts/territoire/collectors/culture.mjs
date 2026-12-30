// collectors/culture.mjs : Basilic + Muséofile + CNC + SIRENE (59.14Z filtré) + Overpass + fallback local optionnel
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  cleanText,
  extractEmail,
  extractHoraires,
  extractSiteWeb,
  formatPhoneFr,
  isClosedOsmTags,
  normalizeKeyPart,
  slugify,
} from "../lib/formatters.mjs";
import { fetchWithRetry, sleep } from "../lib/io.mjs";
import { haversineKm, roundDistanceKm } from "../lib/proximite.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);

const ODS_BASE =
  "https://data.culture.gouv.fr/api/explore/v2.0/catalog/datasets";
const DATASET_BASILIC = "base-des-lieux-et-des-equipements-culturels";
const DATASET_MUSEOFILE = "musees-de-france-base-museofile";
const DATASET_CNC = "etablissements-cinematographiques";

// Cadence SIRENE : max 7 req/s côté administration -> ~5,5 req/s (180 ms min)
const SIRENE_MIN_INTERVAL_MS = 180;
let lastSireneCallAt = 0;

const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const overpassDeadEndpoints = new Set();

const MAX_NEARBY_RADIUS_KM = 20;
const NEARBY_QUOTAS_BY_TYPE = {
  bibliotheque: 5,
  cinema: 4,
  theatre: 3,
  musee: 4,
  patrimoine: 4,
  culture: 5,
};

const OSM_CLOSED_TEXT_PATTERN =
  /\b(ferme|fermee|ferme definitivement|fermee definitivement|closed\s+permanently|permanently\s+closed|defunct)\b/i;

const SIRENE_CINEMA_KEYWORD_RE =
  /\b(cinema|cine|cgr|pathe|gaumont|ugc|mk2|megarama|majestic|etoile|studio|rex|eden|vox|aries|hollywood|lumiere|capitol|capitole|palace|odeon|trianon|colisee|concert|theatre)\b/i;

function formatErrorMessage(err) {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === "object" && "message" in err && err.message) {
    return String(err.message);
  }
  return String(err ?? "erreur inconnue");
}

function isHtmlOrNonJsonMessage(msg) {
  return /non-json|<!doctype|<html/i.test(String(msg || ""));
}

async function paceSireneRequest() {
  const now = Date.now();
  const waitMs = Math.max(0, SIRENE_MIN_INTERVAL_MS - (now - lastSireneCallAt));
  if (waitMs > 0) {
    await sleep(waitMs);
  }
  lastSireneCallAt = Date.now();
}

function getCommuneCode(c) {
  return cleanText(
    c?.code || c?.codeInsee || c?.code_commune || c?.insee || ""
  ).toUpperCase();
}

function normalizePhoneSafe(raw) {
  const cleaned = cleanText(raw || "");
  if (!cleaned) return null;
  const formatted = formatPhoneFr(cleaned);
  if (formatted) return formatted;
  const digits = cleaned.replace(/[^\d+]/g, "");
  if (/^(?:\+33|0033|0)[1-9]\d{8}$/.test(digits)) {
    const national = digits.startsWith("+33")
      ? `0${digits.slice(3)}`
      : digits.startsWith("0033")
        ? `0${digits.slice(4)}`
        : digits;
    return national.replace(/(\d{2})(?=\d)/g, "$1 ").trim();
  }
  return null;
}

function extractCoords(record) {
  if (!record || typeof record !== "object") return { lat: null, lon: null };
  const geo =
    record.geolocalisation ||
    record.coordonnees ||
    record.geo_point_2d ||
    record.position ||
    null;

  if (geo && typeof geo === "object") {
    const lat = Number(geo.lat ?? geo.latitude);
    const lon = Number(geo.lon ?? geo.lng ?? geo.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lon)) return { lat, lon };
  }
  if (Array.isArray(geo) && geo.length >= 2) {
    const lat = Number(geo[0]);
    const lon = Number(geo[1]);
    if (Number.isFinite(lat) && Number.isFinite(lon)) return { lat, lon };
  }

  const lat = Number(record.latitude ?? record.lat);
  const lon = Number(record.longitude ?? record.lon ?? record.lng);
  return {
    lat: Number.isFinite(lat) ? lat : null,
    lon: Number.isFinite(lon) ? lon : null,
  };
}

function findNearestCommune(lat, lon, communesBase, maxKm = 8) {
  if (typeof lat !== "number" || typeof lon !== "number") return null;
  let best = null;
  let bestDist = Infinity;
  for (const c of communesBase) {
    if (typeof c.lat !== "number" || typeof c.lon !== "number") continue;
    const dist = haversineKm(c.lat, c.lon, lat, lon);
    if (dist < bestDist) {
      bestDist = dist;
      best = c;
    }
  }
  return bestDist <= maxKm ? best : null;
}

function resolveCommune(
  { codeInsee = null, postcode = null, city = null, lat = null, lon = null },
  communesBase,
  communesByCode
) {
  const cleanInsee = cleanText(codeInsee || "").toUpperCase();
  if (cleanInsee && communesByCode.has(cleanInsee)) {
    return communesByCode.get(cleanInsee);
  }
  const cleanCp = cleanText(postcode || "").toUpperCase();
  const normCity = normalizeKeyPart(city || "");
  if (cleanCp) {
    const matches = communesBase.filter(
      (c) =>
        String(c.codePostal || "").toUpperCase() === cleanCp ||
        (Array.isArray(c.codesPostaux) &&
          c.codesPostaux.some((cp) => String(cp || "").toUpperCase() === cleanCp))
    );
    if (matches.length === 1) return matches[0];
    if (matches.length > 1 && normCity) {
      const exact = matches.find((c) => normalizeKeyPart(c.nom) === normCity);
      if (exact) return exact;
    }
    if (matches.length > 0) {
      return findNearestCommune(lat, lon, matches, 20) || matches[0];
    }
  }
  if (normCity) {
    const match = communesBase.find((c) => normalizeKeyPart(c.nom) === normCity);
    if (match) return match;
  }
  return findNearestCommune(lat, lon, communesBase, 6);
}

function classifyCultureType({ rawType = "", nom = "", osmTag = "" }) {
  const norm = normalizeKeyPart(`${rawType} ${nom} ${osmTag}`);
  if (/\b(cinema|salle de projection|multiplexe|59\.14z)\b/.test(norm)) {
    return { type: "cinema", sousType: "Cinéma" };
  }
  if (/\b(bibliotheque|mediatheque|point lecture|bibliobus)\b/.test(norm)) {
    return { type: "bibliotheque", sousType: "Bibliothèque / Médiathèque" };
  }
  if (/\b(musee|museofile)\b/.test(norm)) {
    return { type: "musee", sousType: "Musée" };
  }
  if (/\b(theatre|scene nationale|opera)\b/.test(norm)) {
    return { type: "theatre", sousType: "Théâtre" };
  }
  if (
    /\b(monument|chateau|abbaye|patrimoine|cathedrale|eglise|site historique|archive)\b/.test(
      norm
    )
  ) {
    return { type: "patrimoine", sousType: "Monument & patrimoine" };
  }
  if (
    /\b(galerie|arts centre|centre culturel|conservatoire|spectacle|concert)\b/.test(
      norm
    )
  ) {
    return { type: "culture", sousType: "Équipement culturel" };
  }
  return { type: "culture", sousType: "Lieu culturel" };
}

function computeDeptBbox(communesBase, padDeg = 0.05) {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const c of communesBase) {
    if (typeof c.lat !== "number" || typeof c.lon !== "number") continue;
    if (c.lat < minLat) minLat = c.lat;
    if (c.lat > maxLat) maxLat = c.lat;
    if (c.lon < minLon) minLon = c.lon;
    if (c.lon > maxLon) maxLon = c.lon;
  }
  if (!Number.isFinite(minLat)) return null;
  return {
    south: minLat - padDeg,
    west: minLon - padDeg,
    north: maxLat + padDeg,
    east: maxLon + padDeg,
  };
}

async function fetchOdsDatasetAll({
  dataset,
  whereClauses,
  label,
  cacheNamespace,
}) {
  const limit = 100;
  const maxPages = 30;
  const allRows = [];

  for (const where of whereClauses) {
    let offset = 0;
    let okForClause = false;
    let blockedByHtml = false;

    for (let page = 0; page < maxPages; page++) {
      const params = new URLSearchParams({
        limit: String(limit),
        offset: String(offset),
        where,
      });
      const url = `${ODS_BASE}/${dataset}/records?${params.toString()}`;
      try {
        const res = await fetchWithRetry(url, {
          retries: 1,
          timeoutMs: 15000,
          label: `${label} (${where}, offset=${offset})`,
          fetchOptions: {
            headers: {
              Accept: "application/json, text/plain;q=0.9, */*;q=0.8",
              "User-Agent":
                "ToutPres-Territoire/1.0 (contact@sanaterrastudio.org)",
            },
          },
          cacheNamespace,
          cacheMaxAgeMs: 24 * 3600 * 1000,
        });
        const text = await res.text();
        const trimmed = text.trim();
        if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
          throw new Error(`Réponse non-JSON (${trimmed.slice(0, 40)})`);
        }
        const json = JSON.parse(trimmed);
        const rows = Array.isArray(json?.results) ? json.results : [];
        okForClause = true;
        allRows.push(...rows);
        if (rows.length < limit) break;
        offset += limit;
        await sleep(150);
      } catch (err) {
        const msg = formatErrorMessage(err);
        console.warn(`[Culture ODS] ${label} : ${msg}`);
        if (isHtmlOrNonJsonMessage(msg)) {
          blockedByHtml = true;
        }
        break;
      }
    }

    if (blockedByHtml) break;
    if (okForClause && allRows.length > 0) break;
  }

  return allRows;
}

function buildCultureRecord({
  id,
  idService,
  nom,
  type,
  sousType,
  commune,
  adresse,
  codePostal,
  telephone,
  email,
  siteWeb,
  horaires,
  horairesTexte,
  lat,
  lon,
  sourceType,
  sourceUrl,
  extra = {},
}) {
  const communeCode = getCommuneCode(commune);
  const cp = cleanText(codePostal) || commune.codePostal;
  const resolvedAdresse =
    cleanText(adresse) || `${cp} ${commune.nom}`.trim();

  return {
    id,
    idService,
    categorie: "Culture",
    type,
    sousType,
    nom,
    commune: commune.nom,
    codeInsee: communeCode,
    codePostal: cp,
    adresse: resolvedAdresse,
    implantationCommuneInsee: communeCode,
    implantationCommuneNom: commune.nom,
    epciCode: commune.epciCode || null,
    communeStrict: true,
    distanceKm: 0,
    gestionnaire: `Commune de ${commune.nom}`,
    telephone: normalizePhoneSafe(telephone),
    email: email || null,
    siteWeb: siteWeb || null,
    ...(Array.isArray(horaires) && horaires.length > 0 ? { horaires } : {}),
    ...(horairesTexte ? { horairesTexte } : {}),
    latitude: typeof lat === "number" && Number.isFinite(lat) ? lat : commune.lat,
    longitude:
      typeof lon === "number" && Number.isFinite(lon) ? lon : commune.lon,
    ...extra,
    source: { type: sourceType, url: sourceUrl },
    sources: [{ type: sourceType, url: sourceUrl, dateCollecte: COLLECT_DATE }],
    dateCollecte: COLLECT_DATE,
  };
}

async function fetchBasilic(deptCode, communesBase, communesByCode) {
  const rows = await fetchOdsDatasetAll({
    dataset: DATASET_BASILIC,
    whereClauses: [
      `code_departement="${deptCode}"`,
      `departement="${deptCode}"`,
      `startswith(code_insee,"${deptCode}")`,
    ],
    label: `Basilic (${deptCode})`,
    cacheNamespace: "culture-basilic-v2",
  });

  const items = [];
  for (const r of rows) {
    const nom = cleanText(r.nom || r.nom_lieu || r.appellation || "");
    if (!nom) continue;

    const { lat, lon } = extractCoords(r);
    const codeInsee = cleanText(
      r.code_insee || r.insee || r.code_commune || ""
    ).toUpperCase();
    const commune = resolveCommune(
      {
        codeInsee,
        postcode: r.code_postal || r.cp,
        city: r.commune || r.nom_commune,
        lat,
        lon,
      },
      communesBase,
      communesByCode
    );
    if (!commune) continue;

    const rawType = cleanText(
      r.type_equipement_ou_lieu || r.categorie || r.domaine || ""
    );
    const { type, sousType } = classifyCultureType({ rawType, nom });
    const communeCode = getCommuneCode(commune);
    const refId = cleanText(r.identifiant || r.id || r.ref || "");
    const id = refId
      ? `basilic-${slugify(refId)}`
      : `basilic-${communeCode}-${slugify(nom)}`;

    items.push(
      buildCultureRecord({
        id,
        idService: refId ? `basilic:${refId}` : id,
        nom,
        type,
        sousType,
        commune,
        adresse: r.adresse || r.adresse_complete || "",
        codePostal: r.code_postal || r.cp || "",
        telephone: r.telephone || r.tel || "",
        email: extractEmail(r.email || r.courriel || ""),
        siteWeb: extractSiteWeb(r.site_web || r.url || r.site_internet || ""),
        horairesTexte:
          cleanText(r.horaires || r.horaires_ouverture || "") || null,
        lat,
        lon,
        sourceType: "basilic",
        sourceUrl:
          "https://data.culture.gouv.fr/explore/dataset/base-des-lieux-et-des-equipements-culturels/",
      })
    );
  }
  return items;
}

async function fetchMuseofile(deptCode, communesBase, communesByCode) {
  const cpPrefix =
    deptCode === "2A" || deptCode === "2B" ? "20" : deptCode;
  const rows = await fetchOdsDatasetAll({
    dataset: DATASET_MUSEOFILE,
    whereClauses: [
      `departement="${deptCode}"`,
      `startswith(cp_m,"${cpPrefix}")`,
    ],
    label: `Muséofile (${deptCode})`,
    cacheNamespace: "culture-museofile-v2",
  });

  const items = [];
  for (const r of rows) {
    const nom = cleanText(r.nomoff || r.nom_officiel || r.nom || "");
    if (!nom) continue;

    const { lat, lon } = extractCoords(r);
    const commune = resolveCommune(
      {
        codeInsee: r.code_insee || r.insee,
        postcode: r.cp_m || r.code_postal,
        city: r.ville_m || r.commune,
        lat,
        lon,
      },
      communesBase,
      communesByCode
    );
    if (!commune) continue;

    const communeCode = getCommuneCode(commune);
    const ref = cleanText(r.ref || "");
    const id = ref
      ? `museofile-${slugify(ref)}`
      : `museofile-${communeCode}-${slugify(nom)}`;

    items.push(
      buildCultureRecord({
        id,
        idService: ref ? `museofile:${ref}` : id,
        nom,
        type: "musee",
        sousType: "Musée de France",
        commune,
        adresse: r.adrl1_m || r.adresse || "",
        codePostal: r.cp_m || "",
        telephone: r.tel_m || "",
        email: null,
        siteWeb: extractSiteWeb(r.url_m || ""),
        lat,
        lon,
        sourceType: "museofile",
        sourceUrl:
          "https://data.culture.gouv.fr/explore/dataset/musees-de-france-base-museofile/",
        extra: { refMuseofile: ref || null },
      })
    );
  }
  return items;
}

async function fetchCncCinemas(deptCode, communesBase, communesByCode) {
  const rows = await fetchOdsDatasetAll({
    dataset: DATASET_CNC,
    whereClauses: [
      `departement="${deptCode}"`,
      `dep="${deptCode}"`,
      `code_departement="${deptCode}"`,
      `startswith(code_insee,"${deptCode}")`,
    ],
    label: `CNC Cinémas (${deptCode})`,
    cacheNamespace: "culture-cnc-v2",
  });

  const items = [];
  for (const r of rows) {
    const nom = cleanText(r.nom || "");
    if (!nom) continue;

    const { lat, lon } = extractCoords(r);
    const commune = resolveCommune(
      {
        codeInsee: r.code_insee || r.insee,
        postcode: r.code_postal || r.cp,
        city: r.commune,
        lat,
        lon,
      },
      communesBase,
      communesByCode
    );
    if (!commune) continue;

    const communeCode = getCommuneCode(commune);
    const cncId = cleanText(r.nd || r.id || r.numero_auto || "");
    const id = cncId
      ? `cnc-${slugify(cncId)}`
      : `cnc-${communeCode}-${slugify(nom)}`;

    items.push(
      buildCultureRecord({
        id,
        idService: cncId ? `cnc:${cncId}` : id,
        nom,
        type: "cinema",
        sousType:
          cleanText(r.multiplexe) === "Oui" ? "Cinéma multiplexe" : "Cinéma",
        commune,
        adresse: r.adresse || "",
        codePostal: r.code_postal || r.cp || "",
        telephone: r.telephone || null,
        email: null,
        siteWeb: extractSiteWeb(r.site_web || r.url || ""),
        lat,
        lon,
        sourceType: "cnc",
        sourceUrl:
          "https://data.culture.gouv.fr/explore/dataset/etablissements-cinematographiques/",
        extra: {
          ecrans: Number.isFinite(Number(r.ecrans)) ? Number(r.ecrans) : null,
          fauteuils: Number.isFinite(Number(r.fauteuils))
            ? Number(r.fauteuils)
            : null,
          artEtEssai: cleanText(r.categorie_art_et_essai || "") || null,
        },
      })
    );
  }
  return items;
}

async function fetchSireneCinemas(deptCode, communesBase, communesByCode) {
  const items = [];
  const seenSiret = new Set();

  for (let page = 1; page <= 15; page++) {
    const url = `https://recherche-entreprises.api.gouv.fr/search?activite_principale=59.14Z&departement=${encodeURIComponent(
      deptCode
    )}&etat_administratif=A&per_page=25&page=${page}`;

    let json = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await paceSireneRequest();
        const res = await fetchWithRetry(url, {
          retries: 1,
          timeoutMs: 12000,
          label: `Culture SIRENE 59.14Z (${deptCode}, p=${page})`,
          cacheNamespace: "culture-sirene-5914z-v1",
          cacheMaxAgeMs: 24 * 3600 * 1000,
        });
        json = await res.json();
        break;
      } catch (err) {
        const msg = formatErrorMessage(err);
        if (attempt < 2 && /\b429\b/.test(msg)) {
          await sleep(1500);
          continue;
        }
        console.warn(`[Culture SIRENE 59.14Z] p.${page} : ${msg}`);
        json = null;
        break;
      }
    }

    if (!json) break;
    const results = Array.isArray(json?.results) ? json.results : [];
    if (results.length === 0) break;

    for (const ent of results) {
      if (cleanText(ent?.etat_administratif).toUpperCase() !== "A") continue;
      const etabs = [
        ...(ent.siege ? [ent.siege] : []),
        ...(Array.isArray(ent.matching_etablissements)
          ? ent.matching_etablissements
          : []),
      ];

      for (const etab of etabs) {
        if (cleanText(etab?.etat_administratif).toUpperCase() !== "A") continue;
        const siret = cleanText(etab.siret || "");
        if (siret && seenSiret.has(siret)) continue;

        const enseigne =
          (Array.isArray(etab.liste_enseignes) && etab.liste_enseignes[0]) ||
          etab.enseigne_1 ||
          etab.nom_commercial ||
          "";
        const nom = cleanText(
          enseigne || ent.nom_raison_sociale || ent.nom_complet || ""
        );
        if (!nom) continue;

        const searchable = normalizeKeyPart(
          `${nom} ${ent.nom_raison_sociale || ""} ${ent.nom_complet || ""}`
        );
        if (!SIRENE_CINEMA_KEYWORD_RE.test(searchable)) continue;

        const lat = Number(etab.latitude);
        const lon = Number(etab.longitude);
        const commune = resolveCommune(
          {
            codeInsee: etab.commune || ent.siege?.commune,
            postcode: etab.code_postal,
            city: etab.libelle_commune,
            lat: Number.isFinite(lat) ? lat : null,
            lon: Number.isFinite(lon) ? lon : null,
          },
          communesBase,
          communesByCode
        );
        if (!commune) continue;

        if (siret) seenSiret.add(siret);
        const communeCode = getCommuneCode(commune);
        const id = siret
          ? `sirene-cinema-${siret}`
          : `sirene-cinema-${communeCode}-${slugify(nom)}`;

        items.push(
          buildCultureRecord({
            id,
            idService: siret ? `siret:${siret}` : id,
            nom,
            type: "cinema",
            sousType: "Cinéma",
            commune,
            adresse: etab.adresse || "",
            codePostal: etab.code_postal || "",
            telephone: null,
            email: null,
            siteWeb: null,
            lat: Number.isFinite(lat) ? lat : null,
            lon: Number.isFinite(lon) ? lon : null,
            sourceType: "sirene",
            sourceUrl: siret
              ? `https://annuaire-entreprises.data.gouv.fr/etablissement/${siret}`
              : "https://recherche-entreprises.api.gouv.fr/",
            extra: { siret: siret || null },
          })
        );
      }
    }

    if (results.length < 25) break;
  }

  return items;
}

async function runOverpassQuery(query, label, cacheNamespace) {
  for (const endpoint of OVERPASS_ENDPOINTS) {
    if (overpassDeadEndpoints.has(endpoint)) continue;
    try {
      const res = await fetchWithRetry(endpoint, {
        retries: 1,
        timeoutMs: 30000,
        label,
        fetchOptions: {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            "User-Agent":
              "ToutPres-Territoire/1.0 (contact@sanaterrastudio.org)",
          },
          body: `data=${encodeURIComponent(query)}`,
        },
        cacheNamespace,
        cacheMaxAgeMs: 24 * 3600 * 1000,
      });
      const text = await res.text();
      const trimmed = text.trim();
      if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
        throw new Error(`Réponse non-JSON (${trimmed.slice(0, 40)})`);
      }
      return JSON.parse(trimmed);
    } catch (err) {
      const msg = formatErrorMessage(err);
      console.warn(`[Culture OSM] ${endpoint} : ${msg}`);
      if (/\b(429|502|503|504|non-json|timeout|aborted)\b/i.test(msg)) {
        overpassDeadEndpoints.add(endpoint);
      }
    }
  }
  return null;
}

async function fetchOsmCulture(deptCode, communesBase, communesByCode) {
  const unionBody = `
    nwr["amenity"~"^(cinema|theatre|library|arts_centre)$"](area.d);
    nwr["tourism"~"^(museum|gallery)$"](area.d);
  `;
  const areaQuery = `[out:json][timeout:40];area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="${deptCode}"]->.d;(${unionBody});out center tags;`;

  let json = await runOverpassQuery(
    areaQuery,
    `Culture OSM (${deptCode})`,
    "culture-osm-v1"
  );

  if (!json || !Array.isArray(json.elements) || json.elements.length === 0) {
    const bbox = computeDeptBbox(communesBase);
    if (bbox) {
      const b = `${bbox.south},${bbox.west},${bbox.north},${bbox.east}`;
      const bboxQuery = `[out:json][timeout:40];(nwr["amenity"~"^(cinema|theatre|library|arts_centre)$"](${b});nwr["tourism"~"^(museum|gallery)$"](${b}););out center tags;`;
      json = await runOverpassQuery(
        bboxQuery,
        `Culture OSM bbox (${deptCode})`,
        "culture-osm-bbox-v1"
      );
    }
  }

  if (!json) return [];

  const items = [];
  for (const el of Array.isArray(json.elements) ? json.elements : []) {
    const tags = el.tags || {};
    if (isClosedOsmTags(tags)) continue;

    const noteText = normalizeKeyPart(
      [tags.note, tags.description, tags.remark].filter(Boolean).join(" ")
    );
    if (noteText && OSM_CLOSED_TEXT_PATTERN.test(noteText)) continue;

    const nom = cleanText(tags.name || tags.official_name || "");
    if (!nom) continue;

    const lat = Number(el.lat ?? el.center?.lat);
    const lon = Number(el.lon ?? el.center?.lon);
    const commune = resolveCommune(
      {
        codeInsee: tags["ref:INSEE"],
        postcode: tags["addr:postcode"],
        city: tags["addr:city"],
        lat: Number.isFinite(lat) ? lat : null,
        lon: Number.isFinite(lon) ? lon : null,
      },
      communesBase,
      communesByCode
    );
    if (!commune) continue;

    const osmTag = tags.amenity || tags.tourism || "";
    const { type, sousType } = classifyCultureType({ nom, osmTag });
    const communeCode = getCommuneCode(commune);
    const osmId = `${el.type}/${el.id}`;
    const id = `osm-culture-${communeCode}-${slugify(`${nom}-${osmId}`)}`;
    const rue = cleanText(
      [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" ")
    );
    const cp = cleanText(tags["addr:postcode"] || "") || commune.codePostal;
    const adresse =
      cleanText([rue, cp, commune.nom].filter(Boolean).join(", ")) ||
      `${cp} ${commune.nom}`;
    const rawHours = cleanText(tags.opening_hours || "");
    const horaires = rawHours ? extractHoraires(rawHours) : [];

    items.push(
      buildCultureRecord({
        id,
        idService: `osm:${osmId}`,
        nom,
        type,
        sousType,
        commune,
        adresse,
        codePostal: cp,
        telephone: tags.phone || tags["contact:phone"] || null,
        email: extractEmail(tags.email || tags["contact:email"] || ""),
        siteWeb: extractSiteWeb(tags.website || tags["contact:website"] || ""),
        horaires,
        horairesTexte: rawHours || null,
        lat: Number.isFinite(lat) ? lat : null,
        lon: Number.isFinite(lon) ? lon : null,
        sourceType: "openstreetmap",
        sourceUrl: `https://www.openstreetmap.org/${osmId}`,
        extra: { osmId },
      })
    );
  }

  return items;
}

async function loadLocalCultureFallback(deptCode, communesBase, communesByCode) {
  const candidates = [
    path.join(
      process.cwd(),
      "data",
      "fallback",
      `culture-${deptCode.toLowerCase()}.json`
    ),
    path.join(
      process.cwd(),
      "scripts",
      "territoire",
      "data",
      "fallback",
      `culture-${deptCode.toLowerCase()}.json`
    ),
  ];

  for (const filePath of candidates) {
    try {
      const raw = JSON.parse(await readFile(filePath, "utf8"));
      const list = Array.isArray(raw)
        ? raw
        : Array.isArray(raw?.items)
          ? raw.items
          : [];
      if (list.length === 0) continue;

      const items = [];
      for (const r of list) {
        const nom = cleanText(r.nom || "");
        if (!nom) continue;
        const lat = Number(r.latitude ?? r.lat);
        const lon = Number(r.longitude ?? r.lon);
        const commune = resolveCommune(
          {
            codeInsee: r.codeInsee || r.implantationCommuneInsee,
            postcode: r.codePostal,
            city: r.commune,
            lat: Number.isFinite(lat) ? lat : null,
            lon: Number.isFinite(lon) ? lon : null,
          },
          communesBase,
          communesByCode
        );
        if (!commune) continue;
        const { type, sousType } = classifyCultureType({
          rawType: r.type || r.sousType || "",
          nom,
        });
        const communeCode = getCommuneCode(commune);
        const id = cleanText(
          r.id || r.idService || `fallback-${communeCode}-${slugify(nom)}`
        );
        items.push(
          buildCultureRecord({
            id,
            idService: id,
            nom,
            type,
            sousType: cleanText(r.sousType || sousType),
            commune,
            adresse: r.adresse || "",
            codePostal: r.codePostal || "",
            telephone: r.telephone || null,
            email: r.email || null,
            siteWeb: r.siteWeb || null,
            horaires: Array.isArray(r.horaires) ? r.horaires : [],
            horairesTexte: r.horairesTexte || null,
            lat: Number.isFinite(lat) ? lat : null,
            lon: Number.isFinite(lon) ? lon : null,
            sourceType: "fallback_local",
            sourceUrl: r.source?.url || "local://fallback-culture",
          })
        );
      }
      if (items.length > 0) {
        console.warn(
          `[Culture fallback] Chargé ${items.length} fiches depuis ${filePath}`
        );
        return items;
      }
    } catch {
      // Fichier absent ou invalide : ignoré
    }
  }
  return [];
}

function coreCultureName(nom) {
  return normalizeKeyPart(nom || "")
    .replace(/\b(le|la|les|l|de|du|des|d|cinema|cine|theatre|musee)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function distMetersBetween(a, b) {
  if (
    typeof a.latitude !== "number" ||
    typeof a.longitude !== "number" ||
    typeof b.latitude !== "number" ||
    typeof b.longitude !== "number"
  ) {
    return null;
  }
  return haversineKm(a.latitude, a.longitude, b.latitude, b.longitude) * 1000;
}

function areCultureCompatible(a, b) {
  if (a.refMuseofile && b.refMuseofile && a.refMuseofile === b.refMuseofile) {
    return true;
  }
  if (
    a.idService?.startsWith("cnc:") &&
    b.idService?.startsWith("cnc:") &&
    a.idService === b.idService
  ) {
    return true;
  }
  if (a.codeInsee !== b.codeInsee || a.type !== b.type) return false;

  const distM = distMetersBetween(a, b);
  const coreA = coreCultureName(a.nom);
  const coreB = coreCultureName(b.nom);

  // 1. Même nom cœur + proximité GPS (<= 80 m) ou absence de GPS
  if (coreA && coreA === coreB && (distM === null || distM <= 80)) {
    return true;
  }

  // 2. Même emplacement exact (<= 30 m) même si l'intitulé diffère entre sources
  if (distM !== null && distM <= 30) {
    return true;
  }

  return false;
}

function mergeCultureRecords(base, incoming) {
  const mergedSources = [...(base.sources || [])];
  for (const s of incoming.sources || []) {
    if (!mergedSources.some((x) => x.type === s.type && x.url === s.url)) {
      mergedSources.push(s);
    }
  }
  return {
    ...base,
    nom:
      incoming.nom && incoming.nom.length > (base.nom || "").length
        ? incoming.nom
        : base.nom,
    sousType: base.sousType || incoming.sousType,
    telephone: base.telephone || incoming.telephone || null,
    email: base.email || incoming.email || null,
    siteWeb: base.siteWeb || incoming.siteWeb || null,
    horaires:
      base.horaires?.length > 0 ? base.horaires : incoming.horaires || undefined,
    horairesTexte: base.horairesTexte || incoming.horairesTexte || null,
    ecrans: base.ecrans ?? incoming.ecrans ?? null,
    fauteuils: base.fauteuils ?? incoming.fauteuils ?? null,
    artEtEssai: base.artEtEssai || incoming.artEtEssai || null,
    refMuseofile: base.refMuseofile || incoming.refMuseofile || null,
    siret: base.siret || incoming.siret || null,
    osmId: base.osmId || incoming.osmId || null,
    sources: mergedSources,
  };
}

export async function collectCulture(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode).toUpperCase();
  const communesByCode = new Map(
    communesBase
      .map((c) => [getCommuneCode(c), c])
      .filter(([k]) => Boolean(k))
  );

  const [basilicItems, museofileItems, cncItems, sireneItems, osmItems] =
    await Promise.all([
      fetchBasilic(cleanDept, communesBase, communesByCode),
      fetchMuseofile(cleanDept, communesBase, communesByCode),
      fetchCncCinemas(cleanDept, communesBase, communesByCode),
      fetchSireneCinemas(cleanDept, communesBase, communesByCode),
      fetchOsmCulture(cleanDept, communesBase, communesByCode),
    ]);

  const odsAndOsmCount =
    basilicItems.length +
    museofileItems.length +
    cncItems.length +
    osmItems.length;
  const fallbackItems =
    odsAndOsmCount === 0
      ? await loadLocalCultureFallback(cleanDept, communesBase, communesByCode)
      : [];

  const directItems = [];
  const indexByExactKey = new Map();

  for (const item of [
    ...basilicItems,
    ...museofileItems,
    ...cncItems,
    ...sireneItems,
    ...osmItems,
    ...fallbackItems,
  ]) {
    const exactKey = item.refMuseofile
      ? `museofile:${item.refMuseofile}`
      : item.idService?.startsWith("cnc:")
        ? item.idService
        : item.siret
          ? `siret:${item.siret}`
          : item.osmId
            ? `osm:${item.osmId}`
            : `exact:${item.codeInsee}|${item.type}|${coreCultureName(item.nom) || normalizeKeyPart(item.nom)}`;

    if (indexByExactKey.has(exactKey)) {
      const idx = indexByExactKey.get(exactKey);
      directItems[idx] = mergeCultureRecords(directItems[idx], item);
      continue;
    }

    const matchIdx = directItems.findIndex((existing) =>
      areCultureCompatible(existing, item)
    );
    if (matchIdx >= 0) {
      directItems[matchIdx] = mergeCultureRecords(directItems[matchIdx], item);
      indexByExactKey.set(exactKey, matchIdx);
      continue;
    }

    const idx = directItems.length;
    directItems.push(item);
    indexByExactKey.set(exactKey, idx);
  }

  const byInsee = new Map();

  for (const commune of communesBase) {
    const communeCode = getCommuneCode(commune);
    if (!communeCode) continue;

    const localItems = directItems
      .filter((item) => item.codeInsee === communeCode)
      .map((item) => ({
        ...item,
        commune: commune.nom,
        codeInsee: communeCode,
        communeStrict: true,
        distanceKm: 0,
      }));

    const countsByType = {};
    const nearbyItems = directItems
      .filter(
        (item) =>
          item.codeInsee !== communeCode &&
          typeof item.latitude === "number" &&
          typeof item.longitude === "number"
      )
      .map((item) => ({
        item,
        dist: haversineKm(
          commune.lat,
          commune.lon,
          item.latitude,
          item.longitude
        ),
      }))
      .filter(({ dist }) => Number.isFinite(dist) && dist <= MAX_NEARBY_RADIUS_KM)
      .sort((a, b) => a.dist - b.dist)
      .flatMap(({ item, dist }) => {
        const quota = NEARBY_QUOTAS_BY_TYPE[item.type] ?? 1;
        if ((countsByType[item.type] || 0) >= quota) return [];
        countsByType[item.type] = (countsByType[item.type] || 0) + 1;

        const rounded = roundDistanceKm(dist);
        const sameEpci =
          Boolean(commune.epciCode) &&
          Boolean(item.epciCode) &&
          commune.epciCode === item.epciCode;
        const id = `culture-prox-${communeCode}-${item.id}`;
        return [
          {
            ...item,
            id,
            idService: id,
            commune: commune.nom,
            codeInsee: communeCode,
            communeStrict: false,
            distanceKm: rounded,
            rattachement: sameEpci ? "epci" : "proximite",
          },
        ];
      });

    const combined = [...localItems, ...nearbyItems];
    if (combined.length > 0) {
      byInsee.set(communeCode, combined);
    }
  }

  const hangest = byInsee.get("80415") || [];
  console.log(
    `[CULTURE-DEBUG] basilic=${basilicItems.length} museofile=${museofileItems.length} cnc=${cncItems.length} sirene=${sireneItems.length} osm=${osmItems.length} fallback=${fallbackItems.length} directs=${directItems.length} communes=${byInsee.size} hangest=${hangest.length} (${hangest
      .map((x) => `${x.type}:${x.nom}`)
      .join(" | ")})`
  );

  return byInsee;
}
