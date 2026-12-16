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
const CATEGORY_LABEL = "Service public & France Services";
const MAX_PROXIMITY_RADIUS_KM = 30;
const MAX_PROXIMITY_RESULTS = 8;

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

function haversineKm(lat1, lon1, lat2, lon2) {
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
  const candidates = [];
  if (Array.isArray(rawInsee)) {
    for (const v of rawInsee) candidates.push(cleanText(v));
  } else if (typeof rawInsee === "string") {
    for (const part of rawInsee.split(/[,;|]+/)) {
      const c = cleanText(part);
      if (c) candidates.push(c);
    }
  }
  return Array.from(
    new Set(
      candidates.filter(
        (code) => /^\d{5}$/.test(code) && code.startsWith(deptCode)
      )
    )
  );
}

async function fetchAllRecords(deptCode) {
  const records = [];
  const limit = 100;
  let offset = 0;
  let total = Infinity;
  let pages = 0;

  while (offset < total && pages < 120) {
    pages += 1;
    const where = encodeURIComponent(
      `startswith(code_insee_commune, "${deptCode}")` ); const url = `https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?where=${where}&limit=${limit}&offset=${offset}`;

    const res = await fetchWithRetry(url, {
      retries: 2,
      timeoutMs: 12000,
      label: `Service-Public & France Services (${deptCode}, offset=${offset})`,
      cacheNamespace: "service-public-unified-v1",
      cacheMaxAgeMs: 24 * 3600 * 1000,
    });

    const json = await res.json();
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

export async function collectServicePublic(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode);
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  const byInsee = new Map();
  const seenKeys = new Set();

  const fixedFranceServices = [];
  const fixedOtherServices = [];

  const rawEntries = await fetchAllRecords(cleanDept);

  for (const { record: r, subType } of rawEntries) {
    const nom = cleanText(r.nom || "");
    if (!nom) continue;

    const codesInsee = parseCommuneCodes(r.code_insee_commune, cleanDept);
    const primaryCommune =
      codesInsee.map((code) => communesByCode.get(code)).find(Boolean) || null;
    if (!primaryCommune) continue;

    const telephone = extractPrimaryPhone(r.telephone);
    const email =
      extractEmail(r.adresse_courriel ?? r.courriel ?? r.email ?? r.mail) ||
      null;
    const siteWeb = extractSiteWeb(r.site_internet) || null;
    const horaires = extractHoraires(r.plage_ouverture ?? r.ouverture);
    const adresseServicePublic = formatServicePublicAddress(r.adresse);

    let adresse =
      adresseServicePublic ||
      `${primaryCommune.codePostal \vert{}\vert{} ""} ${primaryCommune.nom}`.trim() ||
      null;
    let codePostal = primaryCommune.codePostal || null;
    let latitude =
      typeof primaryCommune.lat === "number" ? primaryCommune.lat : null;
    let longitude =
      typeof primaryCommune.lon === "number" ? primaryCommune.lon : null;

    if (adresse) {
      try {
        const banCheck = await geocodeAndVerifyCommune({
          adresse,
          codeInsee: primaryCommune.code,
          codePostalFallback: codePostal,
        });
        adresse = banCheck.adresseNormalisee || adresse;
        codePostal = banCheck.codePostal || codePostal || null;
        if (typeof banCheck.latitude === "number") latitude = banCheck.latitude;
        if (typeof banCheck.longitude === "number") {
          longitude = banCheck.longitude;
        }
      } catch {
        // Conserver les données initiales sans inventer de valeur
      }
    }

    const isItinerant = subType === "france_services_itinerant";
    const targetCommunes = isItinerant
      ? codesInsee.map((code) => communesByCode.get(code)).filter(Boolean)
      : [primaryCommune];

    const gestionnaire =
      cleanText(r.affectataire || "") ||
      (subType.startsWith("france_services")
        ? `Commune de ${primaryCommune.nom}`
        : "Administration publique");

    for (const targetCommune of targetCommunes) {
      const dedupeKey = `${targetCommune.code}\vert{}${normalizeKeyPart(nom)}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const communeStrict =
        !isItinerant && targetCommune.code === primaryCommune.code;

      const itemLat =
        targetCommune.code === primaryCommune.code
          ? latitude
          : typeof targetCommune.lat === "number"
            ? targetCommune.lat
            : null;
      const itemLon =
        targetCommune.code === primaryCommune.code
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

      const id = `sp-fs-${targetCommune.code}-${slugify(
        `${nom}-${primaryCommune.code}`
      )}`;

      const item = {
        id,
        idService: id,
        categorie: CATEGORY_LABEL,
        categorieAffichage: CATEGORY_LABEL,
        type: subType,
        nom,
        commune: targetCommune.nom,
        codeInsee: targetCommune.code,
        codePostal:
          targetCommune.code === primaryCommune.code
            ? codePostal
            : targetCommune.codePostal || null,
        adresse:
          targetCommune.code === primaryCommune.code
            ? adresse
            : `${targetCommune.codePostal \vert{}\vert{} ""} ${targetCommune.nom}`.trim() ||
              adresse,
        implantationCommuneInsee: primaryCommune.code,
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
          `Code INSEE : ${targetCommune.code}`,
          ...(isItinerant
            ? [
                `Commune d'implantation : ${primaryCommune.nom} (${primaryCommune.code})`,
              ]
            : []),
          ...(horaires.length > 0
            ? [`Horaires : ${horaires.length} plage(s)`] : []), ], };  const list = byInsee.get(targetCommune.code) \vert{}\vert{} []; list.push(item); byInsee.set(targetCommune.code, list);  if (communeStrict) { if (subType === "france_services") { fixedFranceServices.push(item); } else { fixedOtherServices.push(item); } } } }  let proximityAttachedCommunes = 0; const allFixedServices = [...fixedFranceServices, ...fixedOtherServices];  for (const commune of communesBase) { const existingList = byInsee.get(commune.code) \vert{}\vert{} []; const existingImplantationKeys = new Set( existingList.map( (x) => `${x.implantationCommuneInsee}|${normalizeKeyPart(x.nom)}` ) );  const proximityCandidates = []; const nearbyRanked = allFixedServices .filter((srv) => srv.implantationCommuneInsee !== commune.code) .map((srv) => ({ srv, dist: haversineKm( commune.lat, commune.lon, srv.latitude, srv.longitude ), })) .filter( ({ dist }) => Number.isFinite(dist) && dist <= MAX_PROXIMITY_RADIUS_KM ) .sort((a, b) => a.dist - b.dist);  for (const { srv, dist } of nearbyRanked) { if (proximityCandidates.length >= MAX_PROXIMITY_RESULTS) break; const key = `${srv.implantationCommuneInsee}|${normalizeKeyPart(srv.nom)}`; if (existingImplantationKeys.has(key)) continue; existingImplantationKeys.add(key);  const distanceKm = roundDistanceKm(dist); const sameEpci = Boolean(commune.epciCode) && Boolean(srv.epciCode) && commune.epciCode === srv.epciCode; const proxId = `sp-fs-prox-${commune.code}-${slugify( `${srv.nom}-${srv.implantationCommuneInsee}` )}`;  proximityCandidates.push({ ...srv, id: proxId, idService: proxId, commune: commune.nom, codeInsee: commune.code, communeStrict: false, distanceKm, rattachement: sameEpci ? "epci" : "proximite", motifRattachement: `${
          sameEpci ? "Même intercommunalité" : "Service public de proximité"
        } situé à ${srv.implantationCommuneNom}${
          typeof distanceKm === "number" ? ` (${distanceKm} km)` : ""
        }`,
        preuves: [
          ...(srv.preuves || []),
          `Rattachement de proximité : ${srv.implantationCommuneNom}${
            typeof distanceKm === "number" ? ` (${distanceKm} km)` : ""
          }`,
        ],
      });
    }

    if (proximityCandidates.length > 0) {
      byInsee.set(commune.code, [...existingList, ...proximityCandidates]);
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
    `[${CATEGORY_LABEL}]${totalPublished} fiches publiées sur ${byInsee.size} communes (${fixedFranceServices.length} France Services fixes, ${fixedOtherServices.length} administrations fixes,${proximityAttachedCommunes} communes complétées par proximité — département ${cleanDept}).`
  );

  return byInsee;
}
```[cite: 22]

---

### 2. Collecteur `tourisme.mjs` (`scripts/territoire/collectors/tourisme.mjs`)

```js
// collectors/tourisme.mjs : DATAtourisme + Atout France + OpenStreetMap + vignettes libres Wikimedia Commons
import { cleanText, extractEmail, extractSiteWeb, formatPhoneFr, slugify } from "../lib/formatters.mjs";
import { geocodeAndVerifyCommune } from "../lib/ban.mjs";
import { norm, km, getText, getJson, parseCsv } from "./culture.mjs";

const LABEL = "Tourisme";
const TODAY = new Date().toISOString().slice(0, 10);
const MIN_DIRECT = 60;
const CONCURRENCY = 5;
// [nombre maximal par commune, rayon en km]
const QUOTAS = {
  office: [2, 45],
  maison_tourisme: [1, 45],
  hebergement: [3, 25],
  camping: [2, 35],
};
const ATOUT = "https://data.classement.atout-france.fr/static/exportHebergementsClasses/hebergements_classes.csv";
const DT_PAGE = "https://www.data.gouv.fr/datasets/datatourisme-la-plateforme-nationale-des-donnees-touristiques";

const ACRONYMS = new Set([
  "EPCI", "CC", "CA", "CU", "SNCF", "RATP", "CHU", "CHS", "EHPAD",
  "MSAP", "INSEE", "CPAM", "CAF", "URSSAF", "ZAC", "RN", "RD", "CD",
]);
const MINOR_WORDS = new Set([
  "le", "la", "les", "un", "une", "des", "du", "de", "d", "l",
  "au", "aux", "a", "en", "sur", "sous", "dans", "par", "pour", "avec", "et", "ou",
]);

export function formatTitleCaseFr(raw) {
  const cleaned = cleanText(String(raw ?? ""));
  if (!cleaned) return "";

  const isAllUpper =
    cleaned === cleaned.toUpperCase() && /[A-ZÀ-ÖØ-Þ]/.test(cleaned);

  const normalizeWord = (word, isFirst, isLast) => {
    const upper = word.toUpperCase();
    if (ACRONYMS.has(upper)) return upper;

    const lower = isAllUpper ? word.toLowerCase() : word;
    const lowerClean = lower
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();

    if (!isFirst && !isLast && MINOR_WORDS.has(lowerClean)) {
      return lower.toLowerCase();
    }
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  };

  const formatted = cleaned
    .split(/\s+/)
    .map((token, idx, arr) => {
      const isFirst = idx === 0;
      const isLast = idx === arr.length - 1;
      const elisionMatch = token.match(/^([a-zA-ZÀ-ÿ]+['’])(.+)$/);
      if (elisionMatch) {
        const prefix = elisionMatch[1];
        const rest = elisionMatch[2];
        const prefixNorm = prefix
          .slice(0, -1)
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase();
        const formattedPrefix =
          !isFirst && MINOR_WORDS.has(prefixNorm)
            ? `${prefixNorm}${prefix.slice(-1)}`
            : `${prefix.charAt(0).toUpperCase()}${prefix.slice(1).toLowerCase()}`;
        const formattedRest = rest
          .split("-")
          .map((part, pIdx, pArr) =>
            normalizeWord(part, false, isLast && pIdx === pArr.length - 1)
          )
          .join("-");
        return `${formattedPrefix}${formattedRest}`;
      }

      return token
        .split("-")
        .map((part, pIdx, pArr) =>
          normalizeWord(part, isFirst && pIdx === 0, isLast && pIdx === pArr.length - 1)
        )
        .join("-");
    })
    .join(" ");

  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

const OSM_DAYS = {
  Mo: "Lundi",
  Tu: "Mardi",
  We: "Mercredi",
  Th: "Jeudi",
  Fr: "Vendredi",
  Sa: "Samedi",
  Su: "Dimanche",
  PH: "Jours fériés",
};

function formatOpeningHoursFr(raw) {
  const cleaned = cleanText(String(raw ?? ""));
  if (!cleaned) return null;
  if (/^24\/7$/i.test(cleaned)) return "Ouvert 24h/24, 7j/7";

  const parts = cleaned
    .split(";")
    .map((segment) => segment.trim())
    .filter(Boolean)
    .map((segment) => {
      let s = segment;
      for (const [en, fr] of Object.entries(OSM_DAYS)) {
        s = s.replace(new RegExp(`\\b${en}\\b`, "g"), fr); } s = s .replace(/\boff\b\vert{}\bclosed\b/gi, "Fermé") .replace(/(\d{1,2}):(\d{2})/g, "$1h$2") .replace(/\s*-\s*/g, "–") .replace(/,/g, ", "); return s; });  return parts.length ? parts.join(" · ") : cleaned; }  // Exclut les réserves naturelles sans structure d'accueil (ex. Réserve Naturelle Nationale de l'Étang Saint-Ladre) function isExcludedNatureArea(nom, classes = "") { const n = norm(nom); const c = norm(classes); if (/nature_reserve/.test(c) && !/visitor_centre\vert{}information\vert{}office/.test(c)) { return true; } if ( /\b(reserve naturelle\vert{}site naturel\vert{}espace naturel sensible\vert{}marais\vert{}etang)\b/.test(n) && !/\b(office\vert{}maison du tourisme\vert{}maison de la baie\vert{}centre d accueil\vert{}bureau d information\vert{}camping\vert{}gite\vert{}hotel\vert{}chambres? d hotes?)\b/.test(n) ) { return true; } return false; }  function famille(nom, classes = "") { if (isExcludedNatureArea(nom, classes)) return null; const n = norm(nom); if (/\bmaison du tourisme\b/.test(n)) return "maison_tourisme"; if ( /\b(office (de \vert{}du )?tourisme\vert{}bureau d (information touristique\vert{}accueil touristique)\vert{}maison de la baie)\b/.test(n) \vert{}\vert{} /TouristInformationCenter\vert{}LocalTouristOffice\vert{}visitor_centre/.test(classes) ) { return "office"; } if (/\b(Camping\vert{}CampingAndCaravanning\vert{}camp_site)\b\vert{}\bCAMPING\b/.test(classes)) { return "camping"; } if ( /\b(Guesthouse\vert{}SelfCateringAccommodation\vert{}RentalAccommodation\vert{}Hotel\vert{}guest_house\vert{}chalet\vert{}apartment\vert{}hotel)\b\vert{}HÔTEL/.test(classes) ) { return "hebergement"; } return null; }  function detectSousType(nom, classes = "", fam = null) { const combined = `${norm(nom)} ${norm(classes)}`; if (/\bmaison du tourisme\b/.test(combined)) return "Maison du tourisme"; if ( /\b(office (de \vert{}du )?tourisme\vert{}bureau d (information\vert{}accueil) touristique\vert{}maison de la baie)\b/.test(combined) \vert{}\vert{} /touristinformationcenter\vert{}localtouristoffice\vert{}visitor_centre/.test(norm(classes)) ) { return "Office de tourisme"; } if (/\bcamping\b\vert{}camp_site/.test(combined)) return "Camping"; if (/\b(chambres? d hotes?\vert{}guesthouse\vert{}guest_house)\b/.test(combined)) { return "Chambres d'hôtes"; } if (/\b(gite\vert{}meuble\vert{}selfcatering\vert{}rentalaccommodation\vert{}chalet\vert{}apartment)\b/.test(combined)) { return "Gîte / Meublé"; } if (/\b(hotel\vert{}hotellerie)\b/.test(combined)) return "Hôtel";  if (fam === "hebergement") return "Hébergement touristique"; if (fam === "camping") return "Camping"; if (fam === "office") return "Office de tourisme"; if (fam === "maison_tourisme") return "Maison du tourisme"; return null; }  const nomCommune = (s) => norm(s).replace(/\bst\b/g, "saint").replace(/\bste\b/g, "sainte").replace(/ cedex.*$/, ""); const num = (v) => (String(v ?? "").trim() && Number.isFinite(Number(v)) ? Number(v) : null);  async function mapWithConcurrency(items, limit, worker) { const results = new Array(items.length); let cursor = 0;  async function runWorker() { while (cursor < items.length) { const idx = cursor++; results[idx] = await worker(items[idx], idx); } }  const workers = Array.from( { length: Math.min(limit, items.length) }, () => runWorker() ); await Promise.all(workers); return results; }  // Récupère une vignette libre de droits (320px) depuis Wikimedia Commons via tag OSM image/wikimedia_commons ou Wikidata async function resolveFreeThumbnail({ osmImage, wikimediaCommons, wikidata }, cache) { const rawRef = cleanText(osmImage \vert{}\vert{} wikimediaCommons \vert{}\vert{} ""); let fileTitle = null;  if (rawRef) { const fileMatch = rawRef.match(/(?:File\vert{}Fichier):([^#\vert{}?]+)/i); if (fileMatch) { fileTitle = `File:${decodeURIComponent(fileMatch[1]).replace(/_/g, " ").trim()}`;
    } else if (/^https?:\/\/commons\.wikimedia\.org\/wiki\/File:/i.test(rawRef)) {
      const name = rawRef.split("/wiki/")[1]?.split("?")[0];
      if (name) fileTitle = decodeURIComponent(name).replace(/_/g, " ");
    }
  }

  const cacheKey = fileTitle || (wikidata ? `wd:${wikidata}` : null); if (!cacheKey) return null; if (cache.has(cacheKey)) return cache.get(cacheKey);  const task = (async () => { try { let resolvedFile = fileTitle; if (!resolvedFile && wikidata && /^Q\d+$/i.test(wikidata.trim())) { const wdId = wikidata.trim().toUpperCase(); const wd = await getJson( `https://www.wikidata.org/wiki/Special:EntityData/${wdId}.json`,
          { retries: 0, timeoutMs: 6000 }
        );
        const imgName =
          wd?.entities?.[wdId]?.claims?.P18?.[0]?.mainsnak?.datavalue?.value;
        if (typeof imgName === "string" && imgName.trim()) {
          resolvedFile = `File:${imgName.trim()}`; } } if (!resolvedFile) return null;  const apiUrl = `https://commons.wikimedia.org/w/api.php?action=query&titles=${encodeURIComponent(
        resolvedFile
      )}&prop=imageinfo&iiprop=url&iiurlwidth=320&
