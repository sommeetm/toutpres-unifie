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
      `${primaryCommune.codePostal || ""} ${primaryCommune.nom}`.trim() ||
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
      const dedupeKey = `${targetCommune.code}|${normalizeKeyPart(nom)}`;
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
            : `${targetCommune.codePostal || ""} ${targetCommune.nom}`.trim() ||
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
            ? [`Horaires : ${horaires.length} plage(s)`]
            : []),
        ],
      };

      const list = byInsee.get(targetCommune.code) || [];
      list.push(item);
      byInsee.set(targetCommune.code, list);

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
    const existingList = byInsee.get(commune.code) || [];
    const existingImplantationKeys = new Set(
      existingList.map(
        (x) => `${x.implantationCommuneInsee}|${normalizeKeyPart(x.nom)}`
      )
    );

    const proximityCandidates = [];
    const nearbyRanked = allFixedServices
      .filter((srv) => srv.implantationCommuneInsee !== commune.code)
      .map((srv) => ({
        srv,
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
      .sort((a, b) => a.dist - b.dist);

    for (const { srv, dist } of nearbyRanked) {
      if (proximityCandidates.length >= MAX_PROXIMITY_RESULTS) break;
      const key = `${srv.implantationCommuneInsee}|${normalizeKeyPart(srv.nom)}`;
      if (existingImplantationKeys.has(key)) continue;
      existingImplantationKeys.add(key);

      const distanceKm = roundDistanceKm(dist);
      const sameEpci =
        Boolean(commune.epciCode) &&
        Boolean(srv.epciCode) &&
        commune.epciCode === srv.epciCode;
      const proxId = `sp-fs-prox-${commune.code}-${slugify(
        `${srv.nom}-${srv.implantationCommuneInsee}`
      )}`;

      proximityCandidates.push({
        ...srv,
        id: proxId,
        idService: proxId,
        commune: commune.nom,
        codeInsee: commune.code,
        communeStrict: false,
        distanceKm,
        rattachement: sameEpci ? "epci" : "proximite",
        motifRattachement: `${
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
    `[${CATEGORY_LABEL}] ${totalPublished} fiches publiées sur ${byInsee.size} communes (${fixedFranceServices.length} France Services fixes, ${fixedOtherServices.length} administrations fixes, ${proximityAttachedCommunes} communes complétées par proximité — département ${cleanDept}).`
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
        s = s.replace(new RegExp(`\\b${en}\\b`, "g"), fr);
      }
      s = s
        .replace(/\boff\b|\bclosed\b/gi, "Fermé")
        .replace(/(\d{1,2}):(\d{2})/g, "$1h$2")
        .replace(/\s*-\s*/g, "–")
        .replace(/,/g, ", ");
      return s;
    });

  return parts.length ? parts.join(" · ") : cleaned;
}

// Exclut les réserves naturelles sans structure d'accueil (ex. Réserve Naturelle Nationale de l'Étang Saint-Ladre)
function isExcludedNatureArea(nom, classes = "") {
  const n = norm(nom);
  const c = norm(classes);
  if (/nature_reserve/.test(c) && !/visitor_centre|information|office/.test(c)) {
    return true;
  }
  if (
    /\b(reserve naturelle|site naturel|espace naturel sensible|marais|etang)\b/.test(n) &&
    !/\b(office|maison du tourisme|maison de la baie|centre d accueil|bureau d information|camping|gite|hotel|chambres? d hotes?)\b/.test(n)
  ) {
    return true;
  }
  return false;
}

function famille(nom, classes = "") {
  if (isExcludedNatureArea(nom, classes)) return null;
  const n = norm(nom);
  if (/\bmaison du tourisme\b/.test(n)) return "maison_tourisme";
  if (
    /\b(office (de |du )?tourisme|bureau d (information touristique|accueil touristique)|maison de la baie)\b/.test(n) ||
    /TouristInformationCenter|LocalTouristOffice|visitor_centre/.test(classes)
  ) {
    return "office";
  }
  if (/\b(Camping|CampingAndCaravanning|camp_site)\b|\bCAMPING\b/.test(classes)) {
    return "camping";
  }
  if (
    /\b(Guesthouse|SelfCateringAccommodation|RentalAccommodation|Hotel|guest_house|chalet|apartment|hotel)\b|HÔTEL/.test(classes)
  ) {
    return "hebergement";
  }
  return null;
}

function detectSousType(nom, classes = "", fam = null) {
  const combined = `${norm(nom)} ${norm(classes)}`;
  if (/\bmaison du tourisme\b/.test(combined)) return "Maison du tourisme";
  if (
    /\b(office (de |du )?tourisme|bureau d (information|accueil) touristique|maison de la baie)\b/.test(combined) ||
    /touristinformationcenter|localtouristoffice|visitor_centre/.test(norm(classes))
  ) {
    return "Office de tourisme";
  }
  if (/\bcamping\b|camp_site/.test(combined)) return "Camping";
  if (/\b(chambres? d hotes?|guesthouse|guest_house)\b/.test(combined)) {
    return "Chambres d'hôtes";
  }
  if (/\b(gite|meuble|selfcatering|rentalaccommodation|chalet|apartment)\b/.test(combined)) {
    return "Gîte / Meublé";
  }
  if (/\b(hotel|hotellerie)\b/.test(combined)) return "Hôtel";

  if (fam === "hebergement") return "Hébergement touristique";
  if (fam === "camping") return "Camping";
  if (fam === "office") return "Office de tourisme";
  if (fam === "maison_tourisme") return "Maison du tourisme";
  return null;
}

const nomCommune = (s) =>
  norm(s).replace(/\bst\b/g, "saint").replace(/\bste\b/g, "sainte").replace(/ cedex.*$/, "");
const num = (v) => (String(v ?? "").trim() && Number.isFinite(Number(v)) ? Number(v) : null);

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

// Récupère une vignette libre de droits (320px) depuis Wikimedia Commons via tag OSM image/wikimedia_commons ou Wikidata
async function resolveFreeThumbnail({ osmImage, wikimediaCommons, wikidata }, cache) {
  const rawRef = cleanText(osmImage || wikimediaCommons || "");
  let fileTitle = null;

  if (rawRef) {
    const fileMatch = rawRef.match(/(?:File|Fichier):([^#|?]+)/i);
    if (fileMatch) {
      fileTitle = `File:${decodeURIComponent(fileMatch[1]).replace(/_/g, " ").trim()}`;
    } else if (/^https?:\/\/commons\.wikimedia\.org\/wiki\/File:/i.test(rawRef)) {
      const name = rawRef.split("/wiki/")[1]?.split("?")[0];
      if (name) fileTitle = decodeURIComponent(name).replace(/_/g, " ");
    }
  }

  const cacheKey = fileTitle || (wikidata ? `wd:${wikidata}` : null);
  if (!cacheKey) return null;
  if (cache.has(cacheKey)) return cache.get(cacheKey);

  const task = (async () => {
    try {
      let resolvedFile = fileTitle;
      if (!resolvedFile && wikidata && /^Q\d+$/i.test(wikidata.trim())) {
        const wdId = wikidata.trim().toUpperCase();
        const wd = await getJson(
          `https://www.wikidata.org/wiki/Special:EntityData/${wdId}.json`,
          { retries: 0, timeoutMs: 6000 }
        );
        const imgName =
          wd?.entities?.[wdId]?.claims?.P18?.[0]?.mainsnak?.datavalue?.value;
        if (typeof imgName === "string" && imgName.trim()) {
          resolvedFile = `File:${imgName.trim()}`;
        }
      }
      if (!resolvedFile) return null;

      const apiUrl = `https://commons.wikimedia.org/w/api.php?action=query&titles=${encodeURIComponent(
        resolvedFile
      )}&prop=imageinfo&iiprop=url&iiurlwidth=320&format=json&origin=*`;
      const data = await getJson(apiUrl, { retries: 0, timeoutMs: 6000 });
      const pages = data?.query?.pages || {};
      const page = Object.values(pages)[0];
      const thumbUrl = page?.imageinfo?.[0]?.thumburl || null;
      return typeof thumbUrl === "string" && thumbUrl.startsWith("https://")
        ? thumbUrl
        : null;
    } catch {
      return null;
    }
  })();

  cache.set(cacheKey, task);
  return task;
}

async function fromDatatourisme(dept) {
  const meta = await getJson(
    "https://www.data.gouv.fr/api/1/datasets/datatourisme-la-plateforme-nationale-des-donnees-touristiques/",
    { timeoutMs: 30000 }
  );
  const url = meta.resources?.find((r) => r.title === "datatourisme-reg-hdf.csv")?.url;
  if (!url) throw new Error("fichier datatourisme-reg-hdf.csv introuvable");
  const rows = parseCsv(await getText(url, { timeoutMs: 180000 }));
  const keys = Object.keys(rows[0] || {});
  const col = (re) => keys.find((k) => re.test(k));
  const c = {
    nom: col(/^nom/),
    types: col(/categorie/),
    lat: col(/^latitude/),
    lon: col(/^longitude/),
    adresse: col(/^adresse/),
    lieu: col(/code_postal/),
    contacts: col(/contact/),
    horaires: col(/ouverture|horaire/i),
    photo: col(/photo|media|illustration|image/i),
  };
  if (!c.nom || !c.types || !c.lieu) {
    throw new Error(`colonnes inattendues : ${keys.join(", ")}`);
  }
  return rows.flatMap((r) => {
    const [codePostal = "", ville = ""] = (r[c.lieu] || "").split("#");
    if (!codePostal.startsWith(dept)) return [];
    const contacts = r[c.contacts] || "";
    const rawPhoto = c.photo ? (r[c.photo] || "").match(/https?:\/\/[^\s#|<>]+/)?.[0] : null;
    return [{
      nom: formatTitleCaseFr(r[c.nom]),
      classes: r[c.types],
      codePostal,
      ville,
      adresse: cleanText((r[c.adresse] || "").replace(/<>|\||#/g, " ")),
      latitude: num(r[c.lat]),
      longitude: num(r[c.lon]),
      telephone: contacts.match(/(\+33|\b0)[\d .]{8,}\d/)?.[0],
      email: contacts.match(/[\w.+-]+@[\w-]+\.[\w.-]+/)?.[0],
      siteWeb: contacts.match(/https?:\/\/[^\s#|<>]+/)?.[0],
      horairesTexte: c.horaires ? cleanText((r[c.horaires] || "").replace(/<>|\||#/g, " ")) || null : null,
      imageUrl: rawPhoto || null,
      source: "datatourisme",
      url: DT_PAGE,
    }];
  });
}

async function fromAtout(dept) {
  let text = await getText(ATOUT, { timeoutMs: 45000 });
  if (text.includes("\uFFFD")) {
    const res = await fetch(ATOUT, { signal: AbortSignal.timeout(45000) });
    text = new TextDecoder("latin1").decode(await res.arrayBuffer());
  }
  const rows = parseCsv(text);
  const keys = Object.keys(rows[0] || {});
  const col = (re) => keys.find((k) => re.test(k));
  const c = {
    type: col(/typologie/),
    nom: col(/nom_commercial/),
    adresse: col(/^adresse/),
    cp: col(/code_postal/),
    ville: col(/^commune/),
    site: col(/site/),
  };
  if (!c.type || !c.nom || !c.cp) {
    throw new Error(`colonnes inattendues : ${keys.join(", ")}`);
  }
  return rows
    .filter((r) => r[c.cp].startsWith(dept) && /CAMPING|HÔTEL/.test(r[c.type]))
    .map((r) => ({
      nom: formatTitleCaseFr(r[c.nom]),
      classes: r[c.type],
      codePostal: r[c.cp],
      ville: r[c.ville],
      adresse: cleanText(r[c.adresse]),
      siteWeb: r[c.site] === "-" ? null : r[c.site],
      source: "atout_france",
      url: "https://www.data.gouv.fr/datasets/hebergements-touristiques-classes-en-france",
    }));
}

async function fromOsm(dept) {
  const query = `[out:json][timeout:60];area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="${dept}"]->.d;(nwr["tourism"="information"]["information"~"^(office|visitor_centre)$"](area.d);nwr["tourism"~"^(camp_site|hotel|guest_house|chalet|apartment)$"]["name"](area.d););out center tags;`;
  const body = new URLSearchParams({ data: query }).toString();
  let json, last;
  for (const url of [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
  ]) {
    try {
      json = await getJson(url, { body, retries: 1, timeoutMs: 75000 });
      break;
    } catch (err) {
      last = err;
    }
  }
  if (!json) throw last;
  return (json.elements || []).flatMap((el) => {
    const t = el.tags || {};
    if (!t.name || ["private", "no"].includes(t.access)) return [];
    return [{
      nom: formatTitleCaseFr(t.name),
      classes: t.information === "office" ? "TouristInformationCenter" : t.tourism || "",
      adresse: cleanText([t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" ")),
      latitude: el.lat ?? el.center?.lat,
      longitude: el.lon ?? el.center?.lon,
      telephone: t.phone || t["contact:phone"],
      email: t.email || t["contact:email"],
      siteWeb: t.website || t["contact:website"],
      horairesTexte: formatOpeningHoursFr(t.opening_hours),
      osmImage: t.image || null,
      wikimediaCommons: t.wikimedia_commons || null,
      wikidata: t.wikidata || null,
      osmId: `${el.type}/${el.id}`,
      source: "openstreetmap",
      url: `https://www.openstreetmap.org/${el.type}/${el.id}`,
    }];
  });
}

const coeur = (s) =>
  norm(s)
    .replace(/\b(le|la|les|l|de|du|des|d|hotel|camping|gite|chambres?|hotes?)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export async function collectTourisme(deptCode, communesBase) {
  const tStart = Date.now();
  const dept = cleanText(deptCode);
  const parCode = new Map(communesBase.map((c) => [c.code, c]));
  const parNom = new Map(communesBase.map((c) => [nomCommune(c.nom), c]));

  const tCollect = Date.now();
  const raw = [];
  for (const [name, fn] of [
    ["DATAtourisme", fromDatatourisme],
    ["Atout France", fromAtout],
    ["OpenStreetMap", fromOsm],
  ]) {
    const sStart = Date.now();
    try {
      const rows = (await fn(dept)).filter((r) => r.nom && famille(r.nom, r.classes));
      console.log(`[${LABEL}] ${name} : ${rows.length} lieux retenus (${Date.now() - sStart} ms)`);
      raw.push(...rows);
    } catch (err) {
      console.warn(`[${LABEL}] ${name} indisponible (${Date.now() - sStart} ms) : ${err.message}`);
    }
  }
  console.log(`[${LABEL}] Phase collecte terminée en ${Date.now() - tCollect} ms`);

  const tGeo = Date.now();
  const geoCoordCache = new Map();
  const banCache = new Map();
  const thumbCache = new Map();

  const resolvedRows = await mapWithConcurrency(raw, CONCURRENCY, async (r) => {
    const fam = famille(r.nom, r.classes);
    if (!fam) return null;
    const sType = detectSousType(r.nom, r.classes, fam);
    let commune = r.ville && parNom.get(nomCommune(r.ville));

    if (!commune && Number.isFinite(r.latitude) && Number.isFinite(r.longitude)) {
      const coordKey = `${r.latitude.toFixed(3)},${r.longitude.toFixed(3)}`;
      if (!geoCoordCache.has(coordKey)) {
        geoCoordCache.set(
          coordKey,
          (async () => {
            try {
              const found = await getJson(
                `https://geo.api.gouv.fr/communes?lat=${r.latitude}&lon=${r.longitude}&fields=code`,
                { retries: 0, timeoutMs: 8000 }
              );
              return found[0]?.code || null;
            } catch {
              return null;
            }
          })()
        );
      }
      const code = await geoCoordCache.get(coordKey);
      if (code) commune = parCode.get(code);
    }

    if (!commune) return null;

    let { adresse, codePostal, latitude, longitude } = r;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      const banKey = `${commune.code}|${cleanText(adresse || commune.nom)}|${codePostal || commune.codePostal || ""}`;
      if (!banCache.has(banKey)) {
        banCache.set(
          banKey,
          (async () => {
            try {
              return await geocodeAndVerifyCommune({
                adresse: adresse || commune.nom,
                codeInsee: commune.code,
                codePostalFallback: codePostal || commune.codePostal,
              });
            } catch {
              return null;
            }
          })()
        );
      }
      const ban = await banCache.get(banKey);
      if (ban) {
        codePostal = ban.codePostal || codePostal;
        latitude = ban.latitude;
        longitude = ban.longitude;
      }
      latitude = Number.isFinite(latitude) ? latitude : commune.lat;
      longitude = Number.isFinite(longitude) ? longitude : commune.lon;
    }

    const imageUrl =
      r.imageUrl ||
      (await resolveFreeThumbnail(
        {
          osmImage: r.osmImage,
          wikimediaCommons: r.wikimediaCommons,
          wikidata: r.wikidata,
        },
        thumbCache
      ));

    return {
      r,
      fam,
      sType,
      commune,
      adresse,
      codePostal,
      latitude,
      longitude,
      imageUrl,
    };
  });

  const direct = [];
  for (const entry of resolvedRows) {
    if (!entry) continue;
    let { r, fam, sType, commune, adresse, codePostal, latitude, longitude, imageUrl } = entry;
    const formattedNom = formatTitleCaseFr(r.nom);
    codePostal ||= commune.codePostal || "";
    const rue = cleanText((adresse || "").split(codePostal || "§")[0]).replace(/[ ,]+$/, "");
    const adresseComplete = [rue, `${codePostal} ${commune.nom}`.trim()].filter(Boolean).join(", ");

    const infos = {
      sousType: sType,
      telephone: formatPhoneFr(r.telephone || "") || null,
      email: extractEmail(r.email || "") || null,
      siteWeb: extractSiteWeb(r.siteWeb || "") || null,
      horairesTexte: r.horairesTexte || null,
      imageUrl: imageUrl || null,
      osmId: r.osmId || null,
    };
    const src = { type: r.source, url: r.url, dateCollecte: TODAY };
    const nom = coeur(formattedNom);
    const twin = direct.find((d) => {
      if (d.famille !== fam || d.codeInsee !== commune.code) return false;
      const autre = coeur(d.nom);
      const proches = km(d.latitude, d.longitude, latitude, longitude) < 0.25;
      return (
        (nom && nom === autre) ||
        (proches && (fam === "office" || (nom && autre && (nom.includes(autre) || autre.includes(nom)))))
      );
    });
    if (twin) {
      if (formattedNom.length > twin.nom.length) twin.nom = formattedNom;
      for (const [k, v] of Object.entries(infos)) twin[k] ||= v;
      if (rue && twin.adresse.startsWith(twin.codePostal)) twin.adresse = adresseComplete;
      if (!twin.sources.some((s) => s.type === src.type)) twin.sources.push(src);
      continue;
    }

    const id = `tourisme-${commune.code}-${slugify(formattedNom)}-${direct.length}`;
    direct.push({
      id,
      idService: id,
      categorie: LABEL,
      categorieAffichage: LABEL,
      type: fam,
      famille: fam,
      sousType: sType,
      nom: formattedNom,
      commune: commune.nom,
      codeInsee: commune.code,
      codePostal,
      adresse: adresseComplete,
      implantationCommuneInsee: commune.code,
      implantationCommuneNom: commune.nom,
      epciCode: commune.epciCode || null,
      communeStrict: true,
      distanceKm: 0,
      gestionnaire: null,
      ...infos,
      horaires: [],
      latitude,
      longitude,
      siret: null,
      statutVerification: r.source === "openstreetmap" ? "a_verifier" : "confirme",
      rattachement: "confirme",
      motifRattachement: "Lieu implanté dans la commune",
      source: { type: r.source, url: r.url },
      sources: [src],
      dateCollecte: TODAY,
      preuves: [`Code INSEE : ${commune.code}`],
    });
  }
  console.log(`[${LABEL}] Phase géocodage/dédup terminée en ${Date.now() - tGeo} ms`);

  if (direct.length < MIN_DIRECT) {
    throw new Error(`[${LABEL}] collecte dégradée : ${direct.length} lieux directs (< ${MIN_DIRECT})`);
  }

  const tAttach = Date.now();
  const byInsee = new Map();
  for (const commune of communesBase) {
    const count = {};
    const list = direct
      .map((d) => ({
        d,
        local: d.codeInsee === commune.code,
        dist: d.codeInsee === commune.code ? 0 : km(commune.lat, commune.lon, d.latitude, d.longitude),
      }))
      .sort((a, b) => a.dist - b.dist)
      .flatMap(({ d, dist, local }) => {
        const [max, rayon] = QUOTAS[d.famille];
        if (!local && ((count[d.famille] || 0) >= max || dist > rayon)) return [];
        count[d.famille] = (count[d.famille] || 0) + 1;
        if (local) return [d];
        const epci = Boolean(commune.epciCode) && commune.epciCode === d.epciCode;
        const distanceKm = Math.round(dist * 10) / 10;
        const id = `tourisme-prox-${commune.code}-${d.id.slice(9)}`;
        const motif = `${epci ? "Même intercommunalité" : "À proximité"} : ${d.implantationCommuneNom} (${distanceKm} km)`;
        return [{
          ...d,
          id,
          idService: id,
          commune: commune.nom,
          codeInsee: commune.code,
          communeStrict: false,
          distanceKm,
          rattachement: epci ? "epci" : "proximite",
          motifRattachement: motif,
          preuves: [motif],
        }];
      });
    if (list.length) byInsee.set(commune.code, list);
  }
  console.log(`[${LABEL}] Phase rattachement terminée en ${Date.now() - tAttach} ms (total : ${Date.now() - tStart} ms)`);

  const parFamille = direct.reduce((a, d) => ({ ...a, [d.famille]: (a[d.famille] || 0) + 1 }), {});
  console.log(`[${LABEL}] ${direct.length} lieux directs, ${byInsee.size} communes couvertes`, parFamille);
  return byInsee;
}
