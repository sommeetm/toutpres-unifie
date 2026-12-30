// collectors/sante.mjs : Hôpitaux, Maisons de santé, Médecins, Dentistes, Pédicures-podologues, Vétérinaires & Pharmacies (SIRENE + Service-Public + Overpass + cache optionnel)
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
import { fetchWithRetry, sleep } from "../lib/io.mjs";
import { geocodeAndVerifyCommune } from "../lib/ban.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);
const CACHE_DIR = path.join(process.cwd(), ".cache", "territoire");
const MAX_BAN_BUDGET_MS = 45_000;
const OSM_ENRICH_TTL_MS = 30 * 24 * 3600 * 1000;
const OSM_ENRICH_MAX_QUERIES = 60;
const CODE_INSEE_OR_CP_RE = /^(?:\d{5}|2[AB]\d{3})$/i;
const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
];
const overpassDeadEndpoints = new Set();

const ALLOWED_HEALTH_TYPES = new Set([
  "hopital",
  "medecin",
  "dentiste",
  "podologue",
  "pharmacie",
  "maison_sante",
  "veterinaire",
]);

const STRUCTURE_HEALTH_TYPES = new Set([
  "hopital",
  "maison_sante",
  "pharmacie",
]);

const ALLOWED_SIRENE_NAF_PREFIXES = [
  "86.10", // Activités hospitalières
  "86.21", // Activité des médecins généralistes
  "86.22", // Activité des médecins spécialistes
  "86.23", // Pratique dentaire
  "86.90", // Autres activités pour la santé humaine (dont podologues / maisons / centres / soins / psy)
  "47.73", // Commerce de détail de produits pharmaceutiques en magasin spécialisé
  "75.00", // Activités vétérinaires
];

const MAX_NEARBY_RADIUS_KM = 30;
const NEARBY_QUOTAS_BY_TYPE = {
  hopital: 2,
  maison_sante: 2,
  medecin: 3,
  dentiste: 3,
  podologue: 2,
  pharmacie: 3,
  veterinaire: 2,
};

const EXCLUDED_HEALTH_PATTERN =
  /\b(lotissement|ecole|primaire|maternelle|college|lycee|garderie|halte\s+garderie|creche|mairie|hotel\s+de\s+ville|communaute\s+de\s+communes|pole\s+performance|pole\s+ressources\s+humaines|pole\s+strategie|achats|finances|affaires\s+medicales|direction\s+generale|enseignement\s+et\s+soins|ars\b|agence\s+regionale|cpam\b|caisse\s+primaire|assurance\s+maladie|medecine\s+du\s+travail|sante\s+au\s+travail|interentreprises|laboratoire|infirmier|kinesitherapeute|orthophoniste|ehpad|maison\s+de\s+retraite|pmi\b|vaccination|cegidd|cmp\b|cooperative|agricole|exploitation\s+agricole|scea|gaec|earl)\b/i;

const HEALTH_ACRONYMS = new Set([
  "CHU",
  "CH",
  "CHS",
  "MSP",
  "SNCF",
  "EPCI",
  "CC",
  "CA",
  "CU",
  "SELARL",
  "SCP",
  "SCM",
  "SISA",
]);

const HEALTH_MINOR_WORDS = new Set([
  "le",
  "la",
  "les",
  "un",
  "une",
  "des",
  "du",
  "de",
  "d",
  "l",
  "au",
  "aux",
  "a",
  "en",
  "sur",
  "sous",
  "dans",
  "par",
  "pour",
  "avec",
  "et",
  "ou",
]);

function formatErrorMessage(err) {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === "object" && "message" in err && err.message) {
    return String(err.message);
  }
  return String(err ?? "erreur inconnue");
}

function pickRawPhone(record) {
  if (!record || typeof record !== "object") return "";
  const candidates = [
    record.telephone,
    record.tel,
    record.phone,
    record.telephone_standard,
    record.telephone_accueil,
    record["contact:phone"],
    record.num_tel,
    record.numero_telephone,
  ];
  for (const val of candidates) {
    if (typeof val === "string" && val.trim()) {
      const trimmed = val.trim();
      if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
        try {
          const parsed = JSON.parse(trimmed);
          const list = Array.isArray(parsed) ? parsed : [parsed];
          for (const entry of list) {
            const candidate =
              typeof entry === "string" ? entry : entry?.valeur || entry?.value;
            if (typeof candidate === "string" && candidate.trim()) {
              return candidate.trim();
            }
          }
        } catch {
          // ignore
        }
      }
      return trimmed;
    }
    if (Array.isArray(val) && val.length > 0) {
      for (const entry of val) {
        const candidate =
          typeof entry === "string" ? entry : entry?.valeur || entry?.value;
        if (typeof candidate === "string" && candidate.trim()) {
          return candidate.trim();
        }
      }
    }
  }
  return "";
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

function expandHealthAbbreviations(rawName) {
  let cleaned = cleanText(String(rawName || ""));
  if (!cleaned) return "";

  cleaned = cleaned
    .replace(/\bph(?:c)?ie\.?\b/gi, "Pharmacie")
    .replace(/^ph\.\s*/i, "Pharmacie ")
    .replace(/\s+/g, " ")
    .trim();

  return cleaned;
}

function formatHealthTitle(rawName) {
  const expanded = expandHealthAbbreviations(rawName);
  if (!expanded) return "";

  const isAllUpper =
    expanded === expanded.toUpperCase() && /[A-ZÀ-ÖØ-Þ]/.test(expanded);

  const normalizeWord = (word, isFirst, isLast) => {
    const upper = word.toUpperCase();
    if (HEALTH_ACRONYMS.has(upper)) return upper;

    const base = isAllUpper ? word.toLowerCase() : word;
    const normWord = base
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();

    if (!isFirst && !isLast && HEALTH_MINOR_WORDS.has(normWord)) {
      return base.toLowerCase();
    }
    return base.charAt(0).toUpperCase() + base.slice(1);
  };

  const formatted = expanded
    .split(/\s+/)
    .map((token, idx, arr) => {
      const isFirst = idx === 0;
      const isLast = idx === arr.length - 1;
      const elision = token.match(/^([a-zA-ZÀ-ÿ]+['’])(.+)$/);
      if (elision) {
        const prefix = elision[1];
        const rest = elision[2];
        const prefixNorm = prefix
          .slice(0, -1)
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase();
        const fixedPrefix =
          !isFirst && HEALTH_MINOR_WORDS.has(prefixNorm)
            ? `${prefixNorm}${prefix.slice(-1)}`
            : `${prefix.charAt(0).toUpperCase()}${prefix.slice(1).toLowerCase()}`;
        const fixedRest = rest
          .split("-")
          .map((part, pIdx, pArr) =>
            normalizeWord(part, false, isLast && pIdx === pArr.length - 1)
          )
          .join("-");
        return `${fixedPrefix}${fixedRest}`;
      }

      return token
        .split("-")
        .map((part, pIdx, pArr) =>
          normalizeWord(
            part,
            isFirst && pIdx === 0,
            isLast && pIdx === pArr.length - 1
          )
        )
        .join("-");
    })
    .join(" ");

  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

function inferHealthSpecialite(item) {
  const existing = cleanText(item?.sousType || "");
  if (existing) return existing;

  const rawSpec = cleanText(
    item?.specialite ||
      item?.libelle_specialite ||
      item?.healthcareSpeciality ||
      ""
  );
  if (rawSpec) return formatHealthTitle(rawSpec);

  const combinedNorm = normalizeKeyPart(
    `${item?.nom || ""} ${item?.motifRattachement || ""} ${item?.type || ""}`
  );

  if (
    item?.type === "dentiste" ||
    /\b(dentiste|chirurgien\s+dentiste|cabinet\s+dentaire|centre\s+dentaire|dentaire|orthodontiste)\b/.test(
      combinedNorm
    )
  ) {
    return "Chirurgien-dentiste";
  }
  if (
    item?.type === "podologue" ||
    /\b(pedicure|podologue|podologie)\b/.test(combinedNorm)
  ) {
    return "Pédicure-podologue";
  }
  if (/\b(psychotherapeute|psychotherapie|psychologue|psychologie)\b/.test(combinedNorm)) {
    return "Psychothérapeute / Psychologue";
  }
  if (/\b(psychiatre|psychiatrie)\b/.test(combinedNorm)) {
    return "Psychiatrie";
  }
  if (/\b(clinique\s+veterinaire)\b/.test(combinedNorm)) {
    return "Clinique vétérinaire";
  }
  if (item?.type === "veterinaire" || /\b(veterinaire|veto)\b/.test(combinedNorm)) {
    return "Vétérinaire";
  }
  if (item?.type === "pharmacie" || /\b(pharmacie|phie|phcie)\b/.test(combinedNorm)) {
    return "Pharmacie";
  }
  if (item?.type === "hopital" || /\b(chu\b|ch\b|centre\s+hospitalier|hopital|clinique)\b/.test(combinedNorm)) {
    return "Hôpital / Établissement de soins";
  }
  if (
    item?.type === "maison_sante" ||
    /\b(maison\s+de\s+sante|maison\s+medicale|msp\b|pole\s+de\s+sante)\b/.test(combinedNorm)
  ) {
    return "Maison de santé / Maison médicale";
  }
  if (/\b(generaliste|omnipraticien|cabinet\s+medical|medecin)\b/.test(combinedNorm)) {
    return "Médecin généraliste";
  }

  return "Professionnel / Structure de santé";
}

function distanceKm(lat1, lon1, lat2, lon2) {
  if (
    typeof lat1 !== "number" ||
    typeof lon1 !== "number" ||
    typeof lat2 !== "number" ||
    typeof lon2 !== "number"
  ) {
    return Number.POSITIVE_INFINITY;
  }
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function normalizeStreetKey(rawStreet) {
  return normalizeKeyPart(rawStreet || "")
    .replace(/\broute\s+departementale\b/g, "route")
    .replace(
      /\b(r|rue|av|avenue|bd|boulevard|pl|place|all|allee|che|chemin|imp|impasse|rte|route)\b/g,
      " "
    )
    .replace(/\b(de|du|des|la|le|les|l)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizePersonNameKey(rawNom) {
  return normalizeKeyPart(rawNom || "")
    .replace(/\([^)]*\)/g, " ")
    .replace(
      /\b(dr|docteur|m|mr|mme|mlle|pedicure|podologue|podologie|chirurgien|dentiste|dentaire|orthodontiste|cabinet|medical|medicaux|medecin|generaliste|omnipraticien|infirmier|infirmiere|soins\s+infirmiers|kine|kinesitherapeute|masseur|orthophoniste|sage\s+femme|psychologue|psychotherapeute|psychiatre|osteopathe|veterinaire|clinique|selarl|scp|scm|sisa)\b/g,
      " "
    )
    .replace(/\s+/g, " ")
    .trim();
}

function isExcludedHealthEntry(item) {
  const nomNorm = normalizeKeyPart(item.nom || "");
  if (!nomNorm || EXCLUDED_HEALTH_PATTERN.test(nomNorm)) {
    return true;
  }
  return false;
}

function classifyAllowedHealthType(nomNorm, hint = "") {
  const cleanNom = normalizeKeyPart(nomNorm || "");
  if (!cleanNom || EXCLUDED_HEALTH_PATTERN.test(cleanNom)) {
    return null;
  }

  const combined = `${cleanNom} ${normalizeKeyPart(hint || "")}`.trim();
  if (EXCLUDED_HEALTH_PATTERN.test(combined)) {
    return null;
  }

  if (
    /\b(dentiste|chirurgien\s+dentiste|cabinet\s+dentaire|centre\s+dentaire|dentaire|orthodontiste|dentist)\b/.test(
      combined
    )
  ) {
    return "dentiste";
  }

  if (/\b(pedicure|podologue|podologie)\b/.test(combined)) {
    return "podologue";
  }

  if (/\b(veterinaire|clinique\s+veterinaire|veto|univet)\b/.test(combined)) {
    return "veterinaire";
  }

  if (/\b(pharmacie|phie|phcie|pharmacy)\b/.test(combined)) {
    return "pharmacie";
  }

  if (/\b(chu\b|ch\b|centre\s+hospitalier|hopital|clinique)\b/.test(combined)) {
    return "hopital";
  }

  if (
    /\b(maison\s+de\s+sante|maison\s+medicale|msp\b|pole\s+de\s+sante)\b/.test(
      combined
    )
  ) {
    return "maison_sante";
  }

  if (
    /\b(medecin|docteur|cabinet\s+medical|cabinets\s+medicaux|omnipraticien|generaliste|psychotherapeute|psychologue|psychiatre|doctors)\b/.test(
      combined
    )
  ) {
    return "medecin";
  }

  return null;
}

function isAllowedSireneHealthNaf(etab, ent) {
  const rawNaf = cleanText(
    etab?.activite_principale || ent?.activite_principale || ""
  ).toUpperCase();
  if (!rawNaf) return false;
  const normalized = rawNaf.replace(/\s+/g, "");
  return ALLOWED_SIRENE_NAF_PREFIXES.some((prefix) =>
    normalized.startsWith(prefix)
  );
}

function normalizeHealthRecord(item) {
  const formattedNom = formatHealthTitle(item.nom);
  return {
    ...item,
    nom: formattedNom,
    sousType: inferHealthSpecialite({ ...item, nom: formattedNom }),
    telephone: item.telephone ? normalizePhoneSafe(item.telephone) : null,
  };
}

function getCommuneCode(c) {
  return cleanText(
    c?.code || c?.codeInsee || c?.code_commune || c?.insee || ""
  );
}

function findNearestCommune(lat, lon, communesBase, maxKm = 6) {
  if (typeof lat !== "number" || typeof lon !== "number") return null;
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

function resolveCommune(
  { postcode, city, codeInsee = null, lat = null, lon = null },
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
    const cpMatches = communesBase.filter(
      (c) =>
        String(c.codePostal || "").toUpperCase() === cleanCp ||
        (Array.isArray(c.codesPostaux) &&
          c.codesPostaux.some((cp) => String(cp || "").toUpperCase() === cleanCp))
    );
    if (cpMatches.length === 1) return cpMatches[0];
    if (cpMatches.length > 1) {
      if (normCity) {
        const exactCity = cpMatches.find(
          (c) => normalizeKeyPart(c.nom) === normCity
        );
        if (exactCity) return exactCity;
      }
      const nearestByCp = findNearestCommune(lat, lon, cpMatches, 15);
      if (nearestByCp) return nearestByCp;
      return cpMatches[0];
    }
  }

  if (normCity) {
    const match = communesBase.find(
      (c) => normalizeKeyPart(c.nom) === normCity
    );
    if (match) return match;
  }

  return null;
}

async function readPreExtractedSanteCache(deptCode) {
  const candidates = [
    path.join(
      CACHE_DIR,
      `sante-${String(deptCode || "").toLowerCase()}-raw.json`
    ),
    ...(String(deptCode) === "80"
      ? [path.join(CACHE_DIR, "sante-somme-raw.json")]
      : []),
  ];

  for (const filePath of candidates) {
    try {
      const raw = await fs.readFile(filePath, "utf-8");
      const parsed = JSON.parse(raw);
      return {
        ameli: Array.isArray(parsed?.ameli) ? parsed.ameli : [],
        finess: Array.isArray(parsed?.finess) ? parsed.finess : [],
      };
    } catch {
      // Essayer la candidate suivante
    }
  }

  return { ameli: [], finess: [] };
}

function resolveAmeliSpecialiteLabel(row) {
  const explicit = cleanText(
    row?.specialite_libelle || row?.libelle_specialite || row?.specialite || ""
  );
  if (explicit) return formatHealthTitle(explicit);

  const code = String(row?.specialite_code || "").trim();
  const mapByCode = {
    "01": "Médecin généraliste",
    "19": "Chirurgien-dentiste",
    "50": "Pharmacie",
    "73": "Psychiatrie",
    "75": "Psychologue",
    "76": "Psychothérapeute",
  };
  if (mapByCode[code]) return mapByCode[code];

  const textNorm = normalizeKeyPart(
    `${row?.raison_sociale || ""} ${row?.complement || ""} ${row?.profession || ""}`
  );
  if (/\b(dentiste|chirurgien\s+dentiste|dentaire|orthodontiste)\b/.test(textNorm)) {
    return "Chirurgien-dentiste";
  }
  if (/\b(pedicure|podologue|podologie)\b/.test(textNorm)) {
    return "Pédicure-podologue";
  }
  if (/\b(psychotherapeute|psychotherapie|psychologue|psychologie)\b/.test(textNorm)) {
    return "Psychothérapeute / Psychologue";
  }
  if (/\b(veterinaire|clinique\s+veterinaire)\b/.test(textNorm)) {
    return "Vétérinaire";
  }
  return "Médecin généraliste";
}

function buildItemsFromPreExtracted(
  { ameli, finess },
  communesBase,
  communesByCode
) {
  const items = [];
  const cabinetsByAddr = new Map();

  for (const row of ameli) {
    const commune = resolveCommune(
      {
        codeInsee: row.code_insee,
        postcode: row.code_postal,
        city: row.ville,
      },
      communesBase,
      communesByCode
    );
    if (!commune) continue;
    const communeCode = getCommuneCode(commune);

    const cp = cleanText(row.code_postal) || commune.codePostal;
    const voieClean = cleanText(row.voie || "");
    const complementClean = cleanText(row.complement || "");
    const raisonSocialeClean = formatHealthTitle(row.raison_sociale || "");
    const tel = normalizePhoneSafe(pickRawPhone(row));
    const specialiteLabel = resolveAmeliSpecialiteLabel(row);
    const rpps = cleanText(row.rpps || row.num_rpps || "");

    const adresseAffichee = cleanText(
      [voieClean, cp, commune.nom].filter(Boolean).join(", ")
    );

    const rowSpecNorm = normalizeKeyPart(
      `${specialiteLabel} ${row.raison_sociale || ""} ${row.complement || ""}`
    );

    if (String(row.specialite_code) === "50") {
      const nomPharma =
        raisonSocialeClean ||
        formatHealthTitle([row.prenom, row.nom].filter(Boolean).join(" ")) ||
        "Pharmacie";
      const id = `ameli-pharma-${communeCode}-${slugify(`${nomPharma}-${adresseAffichee}`)}`;

      items.push({
        id,
        idService: id,
        categorie: "Santé",
        categorieAffichage: "Santé",
        type: "pharmacie",
        sousType: "Pharmacie",
        nom: nomPharma,
        commune: commune.nom,
        codeInsee: communeCode,
        codePostal: cp,
        adresse: adresseAffichee || `${cp} ${commune.nom}`,
        implantationCommuneInsee: communeCode,
        implantationCommuneNom: commune.nom,
        epciCode: commune.epciCode || null,
        communeStrict: true,
        distanceKm: 0,
        gestionnaire: `Commune de ${commune.nom}`,
        telephone: tel,
        email: null,
        siteWeb: null,
        latitude: commune.lat,
        longitude: commune.lon,
        rpps: /^\d{11}$/.test(rpps) ? rpps : null,
        siret: null,
        osmId: null,
        statutVerification: "confirme",
        rattachement: "confirme",
        motifRattachement:
          "Pharmacie recensée dans l'Annuaire Santé Ameli (data.gouv.fr)",
        source: {
          type: "ameli",
          url: "https://www.data.gouv.fr/datasets/annuaire-sante-ameli",
        },
        sources: [
          {
            type: "ameli",
            url: "https://www.data.gouv.fr/datasets/annuaire-sante-ameli",
            dateCollecte: COLLECT_DATE,
          },
        ],
        dateCollecte: COLLECT_DATE,
        preuves: [
          "Source : Annuaire Santé Ameli (spécialité Pharmacien)",
          `Code INSEE : ${communeCode}`,
        ],
      });
    } else if (
      String(row.specialite_code) === "19" ||
      /\b(dentiste|chirurgien\s+dentiste|dentaire|orthodontiste)\b/.test(
        rowSpecNorm
      )
    ) {
      const praticien = cleanText(
        ["Dr", row.prenom, row.nom].filter(Boolean).join(" ")
      );
      const nomDentiste =
        praticien ||
        raisonSocialeClean ||
        `Cabinet dentaire — ${commune.nom}`;
      const id = `ameli-dentiste-${communeCode}-${slugify(`${nomDentiste}-${adresseAffichee}`)}`;

      items.push({
        id,
        idService: id,
        categorie: "Santé",
        categorieAffichage: "Santé",
        type: "dentiste",
        sousType: specialiteLabel || "Chirurgien-dentiste",
        nom: nomDentiste,
        commune: commune.nom,
        codeInsee: communeCode,
        codePostal: cp,
        adresse: adresseAffichee || `${cp} ${commune.nom}`,
        implantationCommuneInsee: communeCode,
        implantationCommuneNom: commune.nom,
        epciCode: commune.epciCode || null,
        communeStrict: true,
        distanceKm: 0,
        gestionnaire: `Commune de ${commune.nom}`,
        telephone: tel,
        email: null,
        siteWeb: null,
        latitude: commune.lat,
        longitude: commune.lon,
        rpps: /^\d{11}$/.test(rpps) ? rpps : null,
        siret: null,
        osmId: null,
        statutVerification: "confirme",
        rattachement: "confirme",
        motifRattachement:
          "Chirurgien-dentiste recensé dans l'Annuaire Santé Ameli (data.gouv.fr)",
        source: {
          type: "ameli",
          url: "https://www.data.gouv.fr/datasets/annuaire-sante-ameli",
        },
        sources: [
          {
            type: "ameli",
            url: "https://www.data.gouv.fr/datasets/annuaire-sante-ameli",
            dateCollecte: COLLECT_DATE,
          },
        ],
        dateCollecte: COLLECT_DATE,
        preuves: [
          "Source : Annuaire Santé Ameli (Chirurgien-dentiste)",
          `Code INSEE : ${communeCode}`,
        ],
      });
    } else if (/\b(pedicure|podologue|podologie)\b/.test(rowSpecNorm)) {
      const praticien = formatHealthTitle(
        [row.prenom, row.nom].filter(Boolean).join(" ")
      );
      const nomPodo =
        praticien ||
        raisonSocialeClean ||
        `Cabinet de podologie — ${commune.nom}`;
      const id = `ameli-podologue-${communeCode}-${slugify(`${nomPodo}-${adresseAffichee}`)}`;

      items.push({
        id,
        idService: id,
        categorie: "Santé",
        categorieAffichage: "Santé",
        type: "podologue",
        sousType: "Pédicure-podologue",
        nom: nomPodo,
        commune: commune.nom,
        codeInsee: communeCode,
        codePostal: cp,
        adresse: adresseAffichee || `${cp} ${commune.nom}`,
        implantationCommuneInsee: communeCode,
        implantationCommuneNom: commune.nom,
        epciCode: commune.epciCode || null,
        communeStrict: true,
        distanceKm: 0,
        gestionnaire: `Commune de ${commune.nom}`,
        telephone: tel,
        email: null,
        siteWeb: null,
        latitude: commune.lat,
        longitude: commune.lon,
        rpps: /^\d{11}$/.test(rpps) ? rpps : null,
        siret: null,
        osmId: null,
        statutVerification: "confirme",
        rattachement: "confirme",
        motifRattachement:
          "Pédicure-podologue recensé dans l'Annuaire Santé Ameli (data.gouv.fr)",
        source: {
          type: "ameli",
          url: "https://www.data.gouv.fr/datasets/annuaire-sante-ameli",
        },
        sources: [
          {
            type: "ameli",
            url: "https://www.data.gouv.fr/datasets/annuaire-sante-ameli",
            dateCollecte: COLLECT_DATE,
          },
        ],
        dateCollecte: COLLECT_DATE,
        preuves: [
          "Source : Annuaire Santé Ameli (Pédicure-podologue)",
          `Code INSEE : ${communeCode}`,
        ],
      });
    } else if (
      String(row.specialite_code) === "01" ||
      /\b(psychotherapeute|psychologue|psychiatre|medecin|docteur)\b/.test(
        rowSpecNorm
      )
    ) {
      const praticien = cleanText(
        ["Dr", row.prenom, row.nom].filter(Boolean).join(" ")
      );

      const streetNorm = normalizeStreetKey(voieClean || commune.nom);
      const isPsych = /\b(psychotherapeute|psychologue|psychiatre)\b/.test(
        normalizeKeyPart(specialiteLabel)
      );
      const cabKey = isPsych
        ? `${communeCode}|${streetNorm}|${slugify(praticien || raisonSocialeClean)}`
        : `${communeCode}|${streetNorm}`;

      if (!cabinetsByAddr.has(cabKey)) {
        cabinetsByAddr.set(cabKey, {
          commune,
          communeCode,
          cp,
          adresse: adresseAffichee || `${cp} ${commune.nom}`,
          voieClean,
          telephone: tel,
          specialite: specialiteLabel,
          praticiens: new Set(),
          structureLabels: new Set(),
        });
      }

      const cab = cabinetsByAddr.get(cabKey);
      if (!cab.telephone && tel) cab.telephone = tel;
      if (praticien) cab.praticiens.add(praticien);

      const combinedContext = `${complementClean} ${raisonSocialeClean}`.trim();
      const normContext = normalizeKeyPart(combinedContext);
      if (
        /\b(maison\s+de\s+sante|maison\s+medicale|msp|pole\s+de\s+sante)\b/.test(
          normContext
        )
      ) {
        cab.structureLabels.add(combinedContext);
      }
    }
  }

  for (const [cabKey, cab] of cabinetsByAddr.entries()) {
    const praticiensList = Array.from(cab.praticiens);
    const isPsych = /\b(psychotherapeute|psychologue|psychiatre)\b/.test(
      normalizeKeyPart(cab.specialite)
    );
    const nomCabinet = isPsych
      ? praticiensList[0] || `Cabinet — ${cab.commune.nom}`
      : praticiensList.length === 1
        ? `Cabinet médical — ${praticiensList[0]} (${cab.specialite})`
        : praticiensList.length > 1
          ? `Cabinet médical (${praticiensList.length} praticiens : ${praticiensList.slice(0, 3).join(", ")}${praticiensList.length > 3 ? "…" : ""})`
          : `Cabinet médical — ${cab.specialite} (${cab.commune.nom})`;

    const cabId = `ameli-cabinet-${cab.communeCode}-${slugify(cabKey)}`;

    items.push({
      id: cabId,
      idService: cabId,
      categorie: "Santé",
      categorieAffichage: "Santé",
      type: "medecin",
      sousType: cab.specialite,
      nom: nomCabinet,
      commune: cab.commune.nom,
      codeInsee: cab.communeCode,
      codePostal: cab.cp,
      adresse: cab.adresse,
      implantationCommuneInsee: cab.communeCode,
      implantationCommuneNom: cab.commune.nom,
      epciCode: cab.commune.epciCode || null,
      communeStrict: true,
      distanceKm: 0,
      gestionnaire: `Commune de ${cab.commune.nom}`,
      telephone: cab.telephone,
      email: null,
      siteWeb: null,
      latitude: cab.commune.lat,
      longitude: cab.commune.lon,
      rpps: null,
      siret: null,
      osmId: null,
      statutVerification: "confirme",
      rattachement: "confirme",
      motifRattachement: `Spécialité : ${cab.specialite} (Annuaire Santé Ameli)`,
      source: {
        type: "ameli",
        url: "https://www.data.gouv.fr/datasets/annuaire-sante-ameli",
      },
      sources: [
        {
          type: "ameli",
          url: "https://www.data.gouv.fr/datasets/annuaire-sante-ameli",
          dateCollecte: COLLECT_DATE,
        },
      ],
      dateCollecte: COLLECT_DATE,
      preuves: [
        `Source : Annuaire Santé Ameli (${cab.specialite})`,
        `Code INSEE : ${cab.communeCode}`,
        ...(praticiensList.length > 0
          ? [`Praticiens : ${praticiensList.join(", ")}`]
          : []),
      ],
    });

    if (cab.structureLabels.size > 0) {
      const labels = Array.from(cab.structureLabels);
      const maisonNom = formatHealthTitle(labels[0]);
      const maisonId = `maison-sante-${cab.communeCode}-${slugify(cabKey)}`;

      items.push({
        id: maisonId,
        idService: maisonId,
        categorie: "Santé",
        categorieAffichage: "Santé",
        type: "maison_sante",
        sousType: "Maison de santé / Maison médicale",
        nom: maisonNom,
        commune: cab.commune.nom,
        codeInsee: cab.communeCode,
        codePostal: cab.cp,
        adresse: cab.adresse,
        implantationCommuneInsee: cab.communeCode,
        implantationCommuneNom: cab.commune.nom,
        epciCode: cab.commune.epciCode || null,
        communeStrict: true,
        distanceKm: 0,
        gestionnaire: `Commune de ${cab.commune.nom}`,
        telephone: cab.telephone,
        email: null,
        siteWeb: null,
        latitude: cab.commune.lat,
        longitude: cab.commune.lon,
        rpps: null,
        siret: null,
        osmId: null,
        statutVerification: "confirme",
        rattachement: "confirme",
        motifRattachement:
          "Maison médicale / maison de santé identifiée via l'Annuaire Santé Ameli",
        source: {
          type: "ameli",
          url: "https://www.data.gouv.fr/datasets/annuaire-sante-ameli",
        },
        sources: [
          {
            type: "ameli",
            url: "https://www.data.gouv.fr/datasets/annuaire-sante-ameli",
            dateCollecte: COLLECT_DATE,
          },
        ],
        dateCollecte: COLLECT_DATE,
        preuves: [
          "Source : Annuaire Santé Ameli",
          `Code INSEE : ${cab.communeCode}`,
        ],
      });
    }
  }

  for (const row of finess) {
    const nomBrut = formatHealthTitle(row.denomination || "");
    const nomNorm = normalizeKeyPart(nomBrut);
    const type = classifyAllowedHealthType(
      nomNorm,
      row.categorie_libelle || row.libelle || ""
    );
    if (!type || !ALLOWED_HEALTH_TYPES.has(type)) continue;

    const commune = resolveCommune(
      {
        codeInsee: row.code_insee,
        postcode: row.code_postal,
        city: row.ville,
      },
      communesBase,
      communesByCode
    );
    if (!commune) continue;
    const communeCode = getCommuneCode(commune);

    const cp = cleanText(row.code_postal) || commune.codePostal;
    const voieClean = cleanText(row.voie || "");
    const adresseAffichee = cleanText(
      [voieClean, cp, commune.nom].filter(Boolean).join(", ")
    );
    const finessNum = cleanText(row.num_finess || "");
    const id = finessNum
      ? `finess-${finessNum}`
      : `finess-${communeCode}-${slugify(`${nomBrut}-${adresseAffichee}`)}`;

    const candidate = {
      id,
      idService: finessNum ? `finess:${finessNum}` : id,
      categorie: "Santé",
      categorieAffichage: "Santé",
      type,
      nom: nomBrut,
      commune: commune.nom,
      codeInsee: communeCode,
      codePostal: cp,
      adresse: adresseAffichee || `${cp} ${commune.nom}`,
      implantationCommuneInsee: communeCode,
      implantationCommuneNom: commune.nom,
      epciCode: commune.epciCode || null,
      communeStrict: true,
      distanceKm: 0,
      gestionnaire: `Commune de ${commune.nom}`,
      telephone: normalizePhoneSafe(pickRawPhone(row)),
      email: null,
      siteWeb: null,
      latitude: commune.lat,
      longitude: commune.lon,
      rpps: null,
      siret: null,
      osmId: null,
      statutVerification: "confirme",
      rattachement: "confirme",
      motifRattachement:
        "Structure de santé active recensée dans FINESS (data.gouv.fr)",
      source: {
        type: "finess",
        url: "https://www.data.gouv.fr/datasets/finess-structures-1",
      },
      sources: [
        {
          type: "finess",
          url: "https://www.data.gouv.fr/datasets/finess-structures-1",
          ...(finessNum ? { id: finessNum } : {}),
          dateCollecte: COLLECT_DATE,
        },
      ],
      dateCollecte: COLLECT_DATE,
      preuves: [
        "Source : FINESS Structures (data.gouv.fr)",
        ...(finessNum ? [`FINESS : ${finessNum}`] : []),
        `Code INSEE : ${communeCode}`,
      ],
    };

    items.push({
      ...candidate,
      sousType: inferHealthSpecialite(candidate),
    });
  }

  return items;
}

function ingestSireneResults(
  results,
  { naf, q, communesBase, communesByCode, seenSiret, items }
) {
  for (const ent of results) {
    const etabs = [
      ...(ent.siege ? [ent.siege] : []),
      ...(Array.isArray(ent.matching_etablissements)
        ? ent.matching_etablissements
        : []),
    ];

    for (const etab of etabs) {
      if (etab.etat_administratif && etab.etat_administratif !== "A") {
        continue;
      }
      if (!isAllowedSireneHealthNaf(etab, ent)) {
        continue;
      }

      const siret = cleanText(etab.siret || "");
      if (siret && seenSiret.has(siret)) continue;

      const enseigne =
        (Array.isArray(etab.liste_enseignes) && etab.liste_enseignes[0]) ||
        etab.enseigne_1 ||
        etab.nom_commercial ||
        "";
      const raisonSociale = ent.nom_raison_sociale || ent.nom_complet || "";
      const nom = formatHealthTitle(
        enseigne &&
          normalizeKeyPart(raisonSociale).includes("univet") &&
          !normalizeKeyPart(enseigne).includes("univet")
          ? `${enseigne} — ${raisonSociale}`
          : enseigne || raisonSociale
      );

      const nomNorm = normalizeKeyPart(`${nom} ${raisonSociale}`);
      const isMaisonSanteQuery =
        q === "maison de sante" || q === "maison medicale";
      const type =
        naf === "75.00Z"
          ? "veterinaire"
          : naf === "86.23Z"
            ? "dentiste"
            : classifyAllowedHealthType(
                nomNorm,
                isMaisonSanteQuery ? "" : q
              );
      if (!type || !ALLOWED_HEALTH_TYPES.has(type)) continue;

      const commune = resolveCommune(
        {
          codeInsee: etab.commune || ent.siege?.commune,
          postcode: etab.code_postal,
          city: etab.libelle_commune,
        },
        communesBase,
        communesByCode
      );
      if (!commune) continue;
      const communeCode = getCommuneCode(commune);

      if (siret) seenSiret.add(siret);
      const cp = cleanText(etab.code_postal) || commune.codePostal;
      const adresse =
        cleanText(etab.adresse || "") || `${cp} ${commune.nom}`.trim();
      const lat =
        typeof etab.latitude === "string"
          ? Number(etab.latitude)
          : typeof etab.latitude === "number"
            ? etab.latitude
            : commune.lat;
      const lon =
        typeof etab.longitude === "string"
          ? Number(etab.longitude)
          : typeof etab.longitude === "number"
            ? etab.longitude
            : commune.lon;

      const id = siret
        ? `sirene-sante-${siret}`
        : `sirene-sante-${communeCode}-${slugify(nom)}`;

      const rawPhone = pickRawPhone(etab) || pickRawPhone(ent);

      const candidate = {
        id,
        idService: siret ? `siret:${siret}` : id,
        categorie: "Santé",
        categorieAffichage: "Santé",
        type,
        nom,
        commune: commune.nom,
        codeInsee: communeCode,
        codePostal: cp,
        adresse,
        implantationCommuneInsee: communeCode,
        implantationCommuneNom: commune.nom,
        epciCode: commune.epciCode || null,
        communeStrict: true,
        distanceKm: 0,
        gestionnaire:
          cleanText(ent.nom_complet) || `Commune de ${commune.nom}`,
        telephone: normalizePhoneSafe(rawPhone),
        email: null,
        siteWeb: null,
        latitude: Number.isFinite(lat) ? lat : commune.lat,
        longitude: Number.isFinite(lon) ? lon : commune.lon,
        rpps: null,
        siret: siret || null,
        osmId: null,
        statutVerification: "confirme",
        rattachement: "confirme",
        motifRattachement:
          "Établissement de santé actif recensé dans SIRENE",
        source: {
          type: "sirene",
          url: siret
            ? `https://annuaire-entreprises.data.gouv.fr/etablissement/${siret}`
            : "https://recherche-entreprises.api.gouv.fr/",
        },
        sources: [
          {
            type: "sirene",
            url: siret
              ? `https://annuaire-entreprises.data.gouv.fr/etablissement/${siret}`
              : "https://recherche-entreprises.api.gouv.fr/",
            ...(siret ? { siret } : {}),
            dateCollecte: COLLECT_DATE,
          },
        ],
        dateCollecte: COLLECT_DATE,
        preuves: [
          "Source : Recherche Entreprises / SIRENE",
          `Code INSEE : ${communeCode}`,
          ...(siret ? [`SIRET : ${siret}`] : []),
        ],
      };

      if (isExcludedHealthEntry(candidate)) continue;
      items.push({
        ...candidate,
        sousType: inferHealthSpecialite(candidate),
      });
    }
  }
}

async function fetchSireneSante(deptCode, communesBase, communesByCode) {
  const items = [];
  const seenSiret = new Set();
  const queries = [
    { q: "pharmacie", naf: null, maxPages: 40 },
    { q: "dentiste", naf: "86.23Z", maxPages: 60 },
    { q: "chirurgien dentiste", naf: "86.23Z", maxPages: 60 },
    { q: "cabinet dentaire", naf: "86.23Z", maxPages: 40 },
    { q: "podologue", naf: "86.90E", maxPages: 40 },
    { q: "pedicure podologue", naf: "86.90E", maxPages: 40 },
    { q: "maison de sante", naf: null, maxPages: 20 },
    { q: "maison medicale", naf: null, maxPages: 20 },
    { q: "centre hospitalier", naf: null, maxPages: 20 },
    { q: "veterinaire", naf: "75.00Z", maxPages: 60 },
    { q: "clinique veterinaire", naf: "75.00Z", maxPages: 40 },
    { q: "univet", naf: "75.00Z", maxPages: 20 },
  ];

  for (const { q, naf, maxPages } of queries) {
    for (let page = 1; page <= maxPages; page++) {
      try {
        const nafParam = naf
          ? `&activite_principale=${encodeURIComponent(naf)}`
          : "";
        const url = `https://recherche-entreprises.api.gouv.fr/search?q=${encodeURIComponent(
          q
        )}${nafParam}&departement=${encodeURIComponent(deptCode)}&etat_administratif=A&per_page=25&page=${page}`;
        const res = await fetchWithRetry(url, {
          retries: 1,
          timeoutMs: 10000,
          label: `SIRENE Santé (${deptCode}, q=${q}, p=${page})`,
          cacheNamespace: "sirene-sante-naf-v6",
          cacheMaxAgeMs: 24 * 3600 * 1000,
        });
        const json = await res.json();
        const results = Array.isArray(json.results) ? json.results : [];
        if (results.length === 0) break;

        ingestSireneResults(results, {
          naf,
          q,
          communesBase,
          communesByCode,
          seenSiret,
          items,
        });

        if (results.length < 25) break;
        await sleep(120);
      } catch (err) {
        console.warn(`[Santé SIRENE] ${q} p.${page} : ${formatErrorMessage(err)}`);
        break;
      }
    }
  }

  const dentistePostcodes = Array.from(
    new Set(
      communesBase
        .flatMap((c) => [
          c?.codePostal,
          ...(Array.isArray(c?.codesPostaux) ? c.codesPostaux : []),
        ])
        .map((cp) => cleanText(cp || "").toUpperCase())
        .filter((cp) => CODE_INSEE_OR_CP_RE.test(cp))
    )
  );

  for (const cp of dentistePostcodes) {
    for (let page = 1; page <= 20; page++) {
      try {
        const url = `https://recherche-entreprises.api.gouv.fr/search?activite_principale=86.23Z&code_postal=${encodeURIComponent(
          cp
        )}&etat_administratif=A&per_page=25&page=${page}`;
        const res = await fetchWithRetry(url, {
          retries: 1,
          timeoutMs: 10000,
          label: `SIRENE Dentistes (${cp}, p=${page})`,
          cacheNamespace: "sirene-sante-naf-v6",
          cacheMaxAgeMs: 24 * 3600 * 1000,
        });
        const json = await res.json();
        const results = Array.isArray(json.results) ? json.results : [];
        if (results.length === 0) break;

        ingestSireneResults(results, {
          naf: "86.23Z",
          q: "dentiste",
          communesBase,
          communesByCode,
          seenSiret,
          items,
        });

        if (results.length < 25) break;
        await sleep(120);
      } catch (err) {
        console.warn(`[Santé SIRENE] cp=${cp} p.${page} : ${formatErrorMessage(err)}`);
        break;
      }
    }
  }

  return items;
}

async function fetchOverpassWithFallback(query, label, options = {}) {
  for (const endpoint of OVERPASS_ENDPOINTS) {
    if (overpassDeadEndpoints.has(endpoint)) continue;
    try {
      const res = await fetchWithRetry(endpoint, {
        retries: options.retries ?? 0,
        timeoutMs: options.timeoutMs ?? 20000,
        label,
        fetchOptions: {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          },
          body: `data=${encodeURIComponent(query)}`,
        },
        ...(options.cacheNamespace
          ? {
              cacheNamespace: options.cacheNamespace,
              cacheMaxAgeMs: options.cacheMaxAgeMs ?? 24 * 3600 * 1000,
            }
          : {}),
      });
      const text = await res.text();
      const trimmed = text.trim();
      if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
        throw new Error(`Réponse non-JSON (${trimmed.slice(0, 40)})`);
      }
      return JSON.parse(trimmed);
    } catch (err) {
      const msg = formatErrorMessage(err);
      console.warn(`[Overpass ${label}] ${endpoint} : ${msg}`);
      if (/\b(429|502|503|504|non-json|timeout|aborted)\b/i.test(msg)) {
        overpassDeadEndpoints.add(endpoint);
      }
    }
  }
  return null;
}

async function fetchOsmSante(deptCode, communesBase, communesByCode) {
  const query = `[out:json][timeout:45];area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="${deptCode}"]->.d;(nwr["amenity"~"pharmacy|veterinary|dentist"](area.d);nwr["healthcare"~"centre|clinic|doctor|dentist|hospital|psychotherapist|podiatrist"](area.d);nwr["name"~"pharmacie|dentiste|dentaire|podologue|pedicure|maison de sante|maison medicale|veterinaire|clinique veterinaire|univet",i](area.d););out center tags;`;
  const json = await fetchOverpassWithFallback(
    query,
    `Overpass Santé (${deptCode})`,
    {
      retries: 1,
      timeoutMs: 25000,
      cacheNamespace: "overpass-sante-v6",
      cacheMaxAgeMs: 24 * 3600 * 1000,
    }
  );
  if (!json) return [];

  const elements = Array.isArray(json.elements) ? json.elements : [];
  const items = [];

  for (const el of elements) {
    const tags = el.tags || {};
    const nom = formatHealthTitle(tags.name || tags.official_name || "");
    const hint =
      tags.amenity === "dentist" || tags.healthcare === "dentist"
        ? "dentiste"
        : tags.healthcare === "podiatrist"
          ? "podologue"
          : tags.amenity === "veterinary"
            ? "veterinaire"
            : tags.amenity === "pharmacy"
              ? "pharmacie"
              : tags.healthcare === "hospital"
                ? "hopital"
                : tags.healthcare === "centre" || tags.healthcare === "clinic"
                  ? "maison_sante"
                  : tags.healthcare === "psychotherapist"
                    ? "psychotherapeute"
                    : "";
    const type = classifyAllowedHealthType(normalizeKeyPart(nom), hint);
    if (!type || !ALLOWED_HEALTH_TYPES.has(type)) continue;

    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    const commune = resolveCommune(
      {
        codeInsee: tags["ref:INSEE"],
        postcode: tags["addr:postcode"],
        city: tags["addr:city"],
        lat,
        lon,
      },
      communesBase,
      communesByCode
    );
    if (!commune) continue;
    const communeCode = getCommuneCode(commune);

    const cp = cleanText(tags["addr:postcode"] || "") || commune.codePostal;
    const rue = cleanText(
      [tags["addr:housenumber"], tags["addr:street"]]
        .filter(Boolean)
        .join(" ")
    );
    const adresse =
      cleanText([rue, cp, commune.nom].filter(Boolean).join(", ")) ||
      `${cp} ${commune.nom}`;
    const osmId = `${el.type}/${el.id}`;
    const id = `osm-sante-${communeCode}-${slugify(`${nom}-${osmId}`)}`;

    const rawOpeningHours = cleanText(tags.opening_hours || "");
    const osmHoraires = rawOpeningHours
      ? extractHoraires(rawOpeningHours)
      : [];

    const candidate = {
      id,
      idService: `osm:${osmId}`,
      categorie: "Santé",
      categorieAffichage: "Santé",
      type,
      specialite:
        tags["healthcare:speciality"] ||
        (type === "dentiste"
          ? "Chirurgien-dentiste"
          : type === "podologue"
            ? "Pédicure-podologue"
            : tags.healthcare === "psychotherapist"
              ? "Psychothérapeute / Psychologue"
              : ""),
      nom,
      commune: commune.nom,
      codeInsee: communeCode,
      codePostal: cp,
      adresse,
      implantationCommuneInsee: communeCode,
      implantationCommuneNom: commune.nom,
      epciCode: commune.epciCode || null,
      communeStrict: true,
      distanceKm: 0,
      gestionnaire: `Commune de ${commune.nom}`,
      telephone: normalizePhoneSafe(pickRawPhone(tags)),
      email:
        extractEmail(tags.email || tags["contact:email"] || "") || null,
      siteWeb:
        extractSiteWeb(tags.website || tags["contact:website"] || "") ||
        null,
      ...(osmHoraires.length > 0 ? { horaires: osmHoraires } : {}),
      ...(rawOpeningHours ? { horairesTexte: rawOpeningHours } : {}),
      latitude: typeof lat === "number" ? lat : commune.lat,
      longitude: typeof lon === "number" ? lon : commune.lon,
      rpps: null,
      siret: null,
      osmId,
      statutVerification: "confirme",
      rattachement: "confirme",
      motifRattachement: "Structure de santé recensée via OpenStreetMap",
      source: {
        type: "openstreetmap",
        url: `https://www.openstreetmap.org/${osmId}`,
      },
      sources: [
        {
          type: "openstreetmap",
          url: `https://www.openstreetmap.org/${osmId}`,
          osmId,
          dateCollecte: COLLECT_DATE,
        },
      ],
      dateCollecte: COLLECT_DATE,
      preuves: [
        `Source : OpenStreetMap (${osmId})`,
        `Code INSEE : ${communeCode}`,
      ],
    };

    if (isExcludedHealthEntry(candidate)) continue;
    items.push({
      ...candidate,
      sousType: inferHealthSpecialite(candidate),
    });
  }

  return items;
}

async function fetchServicePublicSante(deptCode, communesByCode) {
  const items = [];
  const limit = 100;
  let offset = 0;
  let total = Infinity;
  let pages = 0;

  while (offset < total && pages < 200) {
    pages += 1;
    const where = encodeURIComponent(
      `startswith(code_insee_commune, "${deptCode}")`
    );
    const url = `https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?where=${where}&limit=${limit}&offset=${offset}`;

    try {
      const res = await fetchWithRetry(url, {
        retries: 2,
        timeoutMs: 12000,
        label: `Service-Public Santé (${deptCode}, offset=${offset})`,
        cacheNamespace: "service-public-sante-v7",
        cacheMaxAgeMs: 24 * 3600 * 1000,
      });

      const json = await res.json();
      total = json.total_count ?? 0;
      const records = json.results ?? [];
      if (records.length === 0) break;

      for (const r of records) {
        const inseeMatch = String(r.code_insee_commune || "")
          .toUpperCase()
          .match(/(?:\d{5}|2[AB]\d{3})/);
        const insee = inseeMatch ? inseeMatch[0] : "";
        const commune = communesByCode.get(insee);
        if (!commune) continue;

        const nom = formatHealthTitle(r.nom || "");
        const nomNorm = normalizeKeyPart(nom);
        if (!nomNorm) continue;

        const type = classifyAllowedHealthType(
          nomNorm,
          r.type_organisme || ""
        );
        if (!type || !ALLOWED_HEALTH_TYPES.has(type)) continue;

        const telephone = normalizePhoneSafe(pickRawPhone(r));
        const email =
          extractEmail(
            r.adresse_courriel ?? r.courriel ?? r.email ?? r.mail
          ) || null;
        const siteWeb = extractSiteWeb(r.site_internet) || null;
        const horaires = extractHoraires(r.plage_ouverture ?? r.ouverture);
        const adresseBrute =
          formatServicePublicAddress(r.adresse) ||
          `${commune.codePostal || ""} ${commune.nom}`.trim();

        const id = `sp-sante-${insee}-${slugify(nom)}`;

        const candidate = {
          id,
          idService: id,
          categorie: "Santé",
          categorieAffichage: "Santé",
          type,
          nom,
          commune: commune.nom,
          codeInsee: insee,
          codePostal: commune.codePostal || null,
          adresse: adresseBrute,
          implantationCommuneInsee: insee,
          implantationCommuneNom: commune.nom,
          epciCode: commune.epciCode || null,
          communeStrict: true,
          distanceKm: 0,
          gestionnaire:
            cleanText(r.affectataire || "") || `Commune de ${commune.nom}`,
          telephone,
          email,
          siteWeb,
          latitude: commune.lat,
          longitude: commune.lon,
          ...(horaires.length > 0 ? { horaires } : {}),
          rpps: null,
          siret: null,
          osmId: null,
          statutVerification: "confirme",
          rattachement: "confirme",
          motifRattachement:
            "Établissement de santé recensé par l'Annuaire Service-Public",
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
            `Code INSEE : ${insee}`,
            ...(email ? [`Courriel : ${email}`] : []),
          ],
        };

        if (isExcludedHealthEntry(candidate)) continue;
        items.push({
          ...candidate,
          sousType: inferHealthSpecialite(candidate),
        });
      }

      offset += limit;
    } catch (err) {
      console.warn(
        `[Santé Service-Public] offset=${offset} : ${formatErrorMessage(err)}`
      );
      break;
    }
  }

  return items;
}

async function enrichMissingHealthFromOverpass(directItems, deptCode) {
  if (overpassDeadEndpoints.size >= OVERPASS_ENDPOINTS.length) {
    return 0;
  }

  const candidates = directItems.filter((item) => {
    const hasPhone = Boolean(item.telephone);
    const hasHours =
      (Array.isArray(item.horaires) && item.horaires.length > 0) ||
      Boolean(cleanText(item.horairesTexte || ""));
    const hasCoords =
      typeof item.latitude === "number" &&
      Number.isFinite(item.latitude) &&
      typeof item.longitude === "number" &&
      Number.isFinite(item.longitude);
    return (!hasPhone || !hasHours) && hasCoords;
  });

  if (candidates.length === 0) return 0;

  const cachePath = path.join(
    CACHE_DIR,
    `osm-enrich-${String(deptCode || "").toLowerCase()}.json`
  );
  const now = Date.now();
  let cache = {};
  try {
    cache = JSON.parse(await fs.readFile(cachePath, "utf8"));
  } catch {
    cache = {};
  }

  let enrichedPhones = 0;
  let enrichedHours = 0;
  let queriesDone = 0;
  let consecutiveFailures = 0;

  for (const item of candidates) {
    const target = normalizeKeyPart(item.nom || "");
    const key = `${item.codeInsee}|${target}|${item.latitude.toFixed(3)},${item.longitude.toFixed(3)}`;
    const cached = cache[key];
    let tags = cached && now - cached.ts < OSM_ENRICH_TTL_MS ? cached.tags : null;

    if (
      !tags &&
      queriesDone < OSM_ENRICH_MAX_QUERIES &&
      consecutiveFailures < 3 &&
      overpassDeadEndpoints.size < OVERPASS_ENDPOINTS.length
    ) {
      queriesDone += 1;
      const query = `[out:json][timeout:15];(nwr(around:250,${item.latitude},${item.longitude})["name"];);out center tags;`;
      const json = await fetchOverpassWithFallback(
        query,
        `Enrich (${item.nom})`,
        {
          retries: 0,
          timeoutMs: 12000,
        }
      );

      if (json) {
        consecutiveFailures = 0;
        const elements = Array.isArray(json?.elements) ? json.elements : [];
        const best = elements.find((el) => {
          const candName = normalizeKeyPart(
            el?.tags?.name || el?.tags?.official_name || ""
          );
          if (!candName || !target) return false;
          return (
            candName.includes(target) ||
            target.includes(candName) ||
            (target.includes("univet") && candName.includes("univet"))
          );
        });
        tags = best?.tags || {};
        cache[key] = { ts: now, tags };
        await sleep(1800);
      } else {
        consecutiveFailures += 1;
        tags = {};
      }
    }

    if (!tags || typeof tags !== "object") continue;

    const phone = normalizePhoneSafe(pickRawPhone(tags));
    if (!item.telephone && phone) {
      item.telephone = phone;
      enrichedPhones += 1;
    }

    const rawHours = cleanText(tags.opening_hours || "");
    const hasHours =
      (Array.isArray(item.horaires) && item.horaires.length > 0) ||
      Boolean(cleanText(item.horairesTexte || ""));
    if (!hasHours && rawHours) {
      const parsedHours = extractHoraires(rawHours);
      if (parsedHours.length > 0) item.horaires = parsedHours;
      item.horairesTexte = rawHours;
      enrichedHours += 1;
    }

    if (!item.siteWeb) {
      item.siteWeb =
        extractSiteWeb(tags.website || tags["contact:website"] || "") || null;
    }
  }

  await fs.mkdir(CACHE_DIR, { recursive: true });
  await fs.writeFile(cachePath, JSON.stringify(cache), "utf8");

  if (enrichedPhones > 0 || enrichedHours > 0) {
    console.log(
      `[Santé Overpass Enrich] +${enrichedPhones} tél., +${enrichedHours} horaires (${queriesDone} requêtes).`
    );
  }
  return enrichedPhones;
}

function buildDedupeKey(item) {
  const rpps = cleanText(item.rpps || "");
  if (/^\d{11}$/.test(rpps)) {
    return `sante|rpps:${rpps}`;
  }

  const insee = cleanText(item.codeInsee || "");
  const streetKey = normalizeStreetKey(item.adresse || "")
    .replace(/\b(maison|sante|medicale|msp|pole|avre|centre)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const nomKey = normalizeKeyPart(item.nom || "");

  // Pour les pharmacies, on retire le préfixe titulaire éventuel (ex: "Arnaud Grossemy - Pharmacie de la Vallee")
  if (item.type === "pharmacie") {
    const pharmaNom = nomKey.replace(/^.*\b(pharmacie)\b/, "pharmacie").trim();
    return ["sante", insee, item.type, pharmaNom].join("|");
  }

  // Pour TOUS les praticiens / professionnels individuels (tout ce qui n'est pas une structure collective) :
  // on fusionne par commune + type + nom normalisé, même si une source (SIRENE) a un SIRET et l'autre (Ameli/OSM) n'en a pas.
  if (!STRUCTURE_HEALTH_TYPES.has(item.type)) {
    const personKey = normalizePersonNameKey(item.nom || "");
    if (personKey) {
      return `sante|${insee}|${item.type}|${personKey}`;
    }
  }

  // Pour les structures (hôpitaux, maisons de santé), on fusionne par commune + type + rue/nom
  return ["sante", insee, item.type, streetKey || nomKey, nomKey].join("|");
}

function mergeItems(existing, incoming) {
  const merged = { ...existing };
  merged.sources = [...(existing.sources || [])];
  for (const src of incoming.sources || []) {
    if (!merged.sources.some((s) => s.type === src.type && s.url === src.url)) {
      merged.sources.push(src);
    }
  }

  merged.preuves = Array.from(
    new Set([...(existing.preuves || []), ...(incoming.preuves || [])])
  );

  // Nom : on garde le nom le plus complet
  if (incoming.nom && incoming.nom.length > (merged.nom || "").length) {
    merged.nom = incoming.nom;
  }

  // Adresse : on conserve systématiquement la mention de Maison de santé / MSP / Pôle si présente dans l'une des deux fiches
  const mspRegex =
    /\b(maison\s+de\s+sante|maison\s+medicale|msp\b|pole\s+de\s+sante)\b/i;
  const existingHasMsp = mspRegex.test(merged.adresse || "");
  const incomingHasMsp = mspRegex.test(incoming.adresse || "");
  if (!existingHasMsp && incomingHasMsp && incoming.adresse) {
    merged.adresse = incoming.adresse;
  } else if (
    existingHasMsp === incomingHasMsp &&
    (incoming.adresse || "").length > (merged.adresse || "").length
  ) {
    merged.adresse = incoming.adresse;
  }

  // Coordonnées GPS : on privilégie le géocodage précis (SIRENE / OSM) plutôt que le centroïde de commune (Ameli)
  const existingIsAmeli = existing.source?.type === "ameli";
  const incomingIsAmeli = incoming.source?.type === "ameli";
  if (
    existingIsAmeli &&
    !incomingIsAmeli &&
    typeof incoming.latitude === "number" &&
    typeof incoming.longitude === "number"
  ) {
    merged.latitude = incoming.latitude;
    merged.longitude = incoming.longitude;
  }

  // Fusion de tous les champs complémentaires manquants
  if (!merged.sousType && incoming.sousType) {
    merged.sousType = incoming.sousType;
  }
  if (!merged.telephone && incoming.telephone) {
    merged.telephone = incoming.telephone;
  }
  if (!merged.email && incoming.email) merged.email = incoming.email;
  if (!merged.siteWeb && incoming.siteWeb) merged.siteWeb = incoming.siteWeb;
  if (!merged.rpps && incoming.rpps) merged.rpps = incoming.rpps;
  if (!merged.siret && incoming.siret) merged.siret = incoming.siret;
  if (
    (!merged.horaires || merged.horaires.length === 0) &&
    incoming.horaires?.length
  ) {
    merged.horaires = incoming.horaires;
  }
  if (!merged.horairesTexte && incoming.horairesTexte) {
    merged.horairesTexte = incoming.horairesTexte;
  }

  merged.statutVerification = "confirme";
  merged.rattachement = "confirme";

  return normalizeHealthRecord(merged);
}

function getHealthPriority(type) {
  const order = {
    hopital: 0,
    maison_sante: 1,
    medecin: 2,
    dentiste: 3,
    podologue: 4,
    pharmacie: 5,
    veterinaire: 6,
  };
  return order[type] ?? 99;
}

export async function collectSante(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode);
  const communesByCode = new Map(
    communesBase
      .map((c) => [getCommuneCode(c).toUpperCase(), c])
      .filter(([k]) => Boolean(k))
  );
  const byInsee = new Map();
  const dedupeMap = new Map();

  const [rawCache, sireneItems, osmItems, servicePublicItems] =
    await Promise.all([
      readPreExtractedSanteCache(cleanDept),
      fetchSireneSante(cleanDept, communesBase, communesByCode),
      fetchOsmSante(cleanDept, communesBase, communesByCode),
      fetchServicePublicSante(cleanDept, communesByCode),
    ]);

  const preExtractedItems = buildItemsFromPreExtracted(
    rawCache,
    communesBase,
    communesByCode
  );

  const allRaw = [
    ...preExtractedItems,
    ...sireneItems,
    ...osmItems,
    ...servicePublicItems,
  ].filter((item) => !isExcludedHealthEntry(item));

  console.log("[Santé sources]", {
    preExtracted: preExtractedItems.length,
    sirene: sireneItems.length,
    osm: osmItems.length,
    servicePublic: servicePublicItems.length,
    afterFilter: allRaw.length,
  });

  for (const rawItem of allRaw) {
    if (!ALLOWED_HEALTH_TYPES.has(rawItem.type)) continue;
    const normalizedItem = normalizeHealthRecord({ ...rawItem });
    if (isExcludedHealthEntry(normalizedItem)) continue;

    const key = buildDedupeKey(normalizedItem);
    if (dedupeMap.has(key)) {
      dedupeMap.set(key, mergeItems(dedupeMap.get(key), normalizedItem));
    } else {
      dedupeMap.set(key, normalizedItem);
    }
  }

  const banCache = new Map();
  const directItems = [];
  const banStartedAt = Date.now();
  let banBudgetExhausted = false;

  for (const item of dedupeMap.values()) {
    let enriched = item;
    const hasCoords =
      typeof enriched.latitude === "number" &&
      Number.isFinite(enriched.latitude) &&
      typeof enriched.longitude === "number" &&
      Number.isFinite(enriched.longitude);

    if (enriched.adresse && !hasCoords && !banBudgetExhausted) {
      if (Date.now() - banStartedAt > MAX_BAN_BUDGET_MS) {
        banBudgetExhausted = true;
      } else {
        const banKey = `${enriched.codeInsee}|${normalizeKeyPart(enriched.adresse)}`;
        if (!banCache.has(banKey)) {
          try {
            const banCheck = await geocodeAndVerifyCommune({
              adresse: enriched.adresse,
              codeInsee: enriched.codeInsee,
              codePostalFallback: enriched.codePostal,
            });
            banCache.set(banKey, banCheck);
            await sleep(80);
          } catch {
            banCache.set(banKey, null);
          }
        }

        const banCheck = banCache.get(banKey);
        if (banCheck) {
          enriched = {
            ...enriched,
            adresse: banCheck.adresseNormalisee || enriched.adresse,
            codePostal: banCheck.codePostal || enriched.codePostal || null,
            latitude: banCheck.latitude ?? enriched.latitude ?? null,
            longitude: banCheck.longitude ?? enriched.longitude ?? null,
          };
        }
      }
    }

    if (
      enriched.statutVerification !== "non_confirme" &&
      !isExcludedHealthEntry(enriched)
    ) {
      directItems.push({
        ...enriched,
        sousType: inferHealthSpecialite(enriched),
      });
    }
  }

  await enrichMissingHealthFromOverpass(directItems, cleanDept);

  const osmWithHours = osmItems.filter(
    (o) =>
      (Array.isArray(o.horaires) && o.horaires.length > 0) ||
      Boolean(cleanText(o.horairesTexte || ""))
  );

  for (const item of directItems) {
    const hasHours =
      (Array.isArray(item.horaires) && item.horaires.length > 0) ||
      Boolean(cleanText(item.horairesTexte || ""));
    if (hasHours) continue;

    const itemNom = normalizeKeyPart(item.nom || "");
    const match = osmWithHours.find((osm) => {
      if (osm.type !== item.type) return false;
      const dist = distanceKm(
        item.latitude,
        item.longitude,
        osm.latitude,
        osm.longitude
      );
      if (dist <= 0.15) return true;
      if (osm.codeInsee && item.codeInsee && osm.codeInsee === item.codeInsee) {
        const osmNom = normalizeKeyPart(osm.nom || "");
        return (
          (itemNom &&
            osmNom &&
            (itemNom.includes(osmNom) || osmNom.includes(itemNom))) ||
          dist <= 0.5
        );
      }
      return false;
    });

    if (match) {
      if (Array.isArray(match.horaires) && match.horaires.length > 0) {
        item.horaires = match.horaires;
      }
      if (match.horairesTexte) {
        item.horairesTexte = match.horairesTexte;
      }
    }
  }

  const phonePool = directItems.filter((d) => Boolean(d.telephone));
  let enrichedPhones = 0;

  for (const item of directItems) {
    if (item.telephone) continue;

    const itemStreet = normalizeStreetKey(item.adresse || "");
    const itemNom = normalizeKeyPart(item.nom || "");

    const isCompatiblePhoneType = (srcType, targetType) => {
      if (srcType === targetType) return true;
      // Une maison de santé et un cabinet de médecins à la même adresse partagent souvent le même standard
      if (
        (targetType === "maison_sante" && srcType === "medecin") ||
        (targetType === "medecin" && srcType === "maison_sante")
      ) {
        return true;
      }
      // On ne copie JAMAIS le numéro d'une pharmacie ou d'un vétérinaire sur un autre type
      return false;
    };

    const match = phonePool.find((src) => {
      if (src.codeInsee && item.codeInsee && src.codeInsee !== item.codeInsee) {
        return false;
      }
      if (!isCompatiblePhoneType(src.type, item.type)) {
        return false;
      }

      const sameStreet =
        Boolean(itemStreet) &&
        normalizeStreetKey(src.adresse || "") === itemStreet;
      const sameName =
        Boolean(itemNom) &&
        (normalizeKeyPart(src.nom || "").includes(itemNom) ||
          itemNom.includes(normalizeKeyPart(src.nom || "")));

      if (sameStreet && (sameName || isCompatiblePhoneType(src.type, item.type))) {
        return true;
      }

      const dist = distanceKm(
        item.latitude,
        item.longitude,
        src.latitude,
        src.longitude
      );
      return sameName && dist <= 0.08;
    });

    if (match?.telephone) {
      item.telephone = match.telephone;
      enrichedPhones += 1;
      item.preuves = Array.from(
        new Set([
          ...(item.preuves || []),
          `Téléphone rapproché depuis ${match.idService || match.nom}`,
        ])
      );
    }
  }

  let totalPublished = 0;
  let totalProximite = 0;

  for (const commune of communesBase) {
    const communeCode = getCommuneCode(commune);
    if (!communeCode) continue;

    const localList = directItems
      .filter((item) => item.codeInsee === communeCode)
      .map((item) => ({
        ...item,
        commune: commune.nom,
        codeInsee: communeCode,
        communeStrict: true,
        distanceKm: 0,
      }));

    const countByType = {};
    const nearbyList = directItems
      .filter(
        (item) =>
          item.codeInsee !== communeCode &&
          typeof item.latitude === "number" &&
          typeof item.longitude === "number"
      )
      .map((item) => ({
        item,
        dist: distanceKm(
          commune.lat,
          commune.lon,
          item.latitude,
          item.longitude
        ),
      }))
      .filter(
        ({ dist }) => Number.isFinite(dist) && dist <= MAX_NEARBY_RADIUS_KM
      )
      .sort((a, b) => a.dist - b.dist)
      .flatMap(({ item, dist }) => {
        const quota = NEARBY_QUOTAS_BY_TYPE[item.type] ?? 2;
        if ((countByType[item.type] || 0) >= quota) return [];
        countByType[item.type] = (countByType[item.type] || 0) + 1;

        const roundedDist = Math.round(dist * 10) / 10;
        const sameEpci =
          Boolean(commune.epciCode) &&
          Boolean(item.epciCode) &&
          commune.epciCode === item.epciCode;
        const id = `sante-prox-${communeCode}-${item.id}`;
        const motif = `${sameEpci ? "Même intercommunalité" : "À proximité"} : ${item.implantationCommuneNom || item.commune} (${roundedDist} km)`;

        return [
          {
            ...item,
            id,
            idService: id,
            commune: commune.nom,
            codeInsee: communeCode,
            communeStrict: false,
            distanceKm: roundedDist,
            rattachement: sameEpci ? "epci" : "proximite",
            motifRattachement: motif,
            preuves: [...(item.preuves || []), motif],
          },
        ];
      });

    const combined = [...localList, ...nearbyList];
    if (combined.length === 0) continue;

    combined.sort((a, b) => {
      if (a.communeStrict !== b.communeStrict) {
        return a.communeStrict ? -1 : 1;
      }
      if (!a.communeStrict && !b.communeStrict) {
        const distDiff = (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity);
        if (Math.abs(distDiff) > 0.05) return distDiff;
      }
      const prioDiff = getHealthPriority(a.type) - getHealthPriority(b.type);
      if (prioDiff !== 0) return prioDiff;
      return a.nom.localeCompare(b.nom, "fr");
    });

    byInsee.set(communeCode, combined);
    totalPublished += combined.length;
    totalProximite += nearbyList.length;
  }

  console.log(
    `[Santé] ${directItems.length} établissements directs (${enrichedPhones} tél. rapprochés), ${totalPublished} fiches publiées (${totalProximite} de proximité) sur ${byInsee.size} communes.`
  );

  return byInsee;
}
