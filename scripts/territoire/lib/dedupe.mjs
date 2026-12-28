// scripts/territoire/lib/dedupe.mjs : Dédoublonnage et fusion par richesse d'information
import { cleanText, normalizeKeyPart } from "./formatters.mjs";
import { haversineKm } from "./proximite.mjs";

const DEFAULT_STOP_WORDS = new Set([
  "le", "la", "les", "de", "du", "des", "d", "l", "et", "a", "au", "aux",
  "sarl", "sas", "sasu", "eurl", "sa", "sci", "selarl", "scp", "scm",
  "boulangerie", "patisserie", "epicerie", "superette", "supermarche",
  "garage", "station", "service", "services", "centre", "maison",
  "pharmacie", "cabinet", "docteur", "dr", "mairie", "decheterie", "dechetterie",
]);

export function phoneDigitsOnly(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("33") && digits.length === 11) {
    return `0${digits.slice(2)}`;
  }
  if (digits.startsWith("0033") && digits.length === 13) {
    return `0${digits.slice(4)}`;
  }
  return digits.length === 10 ? digits : "";
}

export function normalizeAddressStreetKey(rawAdresse) {
  const norm = normalizeKeyPart(rawAdresse || "");
  if (!norm) return "";
  const stripped = norm.replace(/\b\d{5}\b.*$/, "").trim();
  const parts = stripped.split(" ").filter(Boolean);
  if (parts.length < 2) return "";
  return parts.slice(0, 4).join(" ");
}

export function significantNameTokens(nom, stopWords = DEFAULT_STOP_WORDS) {
  return normalizeKeyPart(nom || "")
    .split(" ")
    .filter((t) => t.length >= 2 && !stopWords.has(t));
}

export function scoreServiceRichness(item) {
  let score = 0;
  if (Array.isArray(item?.horaires) && item.horaires.length > 0) score += 4;
  else if (cleanText(item?.horairesTexte || "")) score += 2;
  if (cleanText(item?.siteWeb || "")) score += 3;
  if (cleanText(item?.telephone || "")) score += 2;
  if (cleanText(item?.email || "")) score += 2;
  if (cleanText(item?.osmId || "")) score += 1;
  if (cleanText(item?.siret || "")) score += 1;
  if (cleanText(item?.adresse || "").length > 10) score += 1;
  return score;
}

export function areServicesDuplicates(a, b, options = {}) {
  const {
    maxGeoMeters = 80,
    maxPhoneGeoMeters = 150,
    minSharedTokens = 2,
    stopWords = DEFAULT_STOP_WORDS,
  } = options;

  const codeA = cleanText(a?.implantationCommuneInsee || a?.codeInsee || "").toUpperCase();
  const codeB = cleanText(b?.implantationCommuneInsee || b?.codeInsee || "").toUpperCase();
  if (codeA && codeB && codeA !== codeB) return false;

  const hasCoordsA = typeof a?.latitude === "number" && typeof a?.longitude === "number";
  const hasCoordsB = typeof b?.latitude === "number" && typeof b?.longitude === "number";
  const distMeters =
    hasCoordsA && hasCoordsB
      ? haversineKm(a.latitude, a.longitude, b.latitude, b.longitude) * 1000
      : null;

  // 1. Même numéro de téléphone normalisé dans la même commune (+ proximité si GPS dispo)
  const telA = phoneDigitsOnly(a?.telephone);
  const telB = phoneDigitsOnly(b?.telephone);
  if (telA && telB && telA === telB && (distMeters === null || distMeters <= maxPhoneGeoMeters)) {
    return true;
  }

  // 2. Même adresse (numéro + rue) et au moins 1 mot significatif commun
  const streetA = normalizeAddressStreetKey(a?.adresse);
  const streetB = normalizeAddressStreetKey(b?.adresse);
  const tokensA = new Set(significantNameTokens(a?.nom, stopWords));
  const tokensB = significantNameTokens(b?.nom, stopWords);
  const sharedTokens = tokensB.filter((t) => tokensA.has(t));

  if (streetA && streetB && streetA === streetB && sharedTokens.length >= 1) {
    return true;
  }

  // 3. Même nom normalisé + proximité GPS
  const normA = normalizeKeyPart(a?.nom || "");
  const normB = normalizeKeyPart(b?.nom || "");
  if (normA && normA === normB) {
    return distMeters === null || distMeters <= maxGeoMeters;
  }

  // 4. Noms proches + proximité GPS stricte
  if (sharedTokens.length >= minSharedTokens && distMeters !== null && distMeters <= maxGeoMeters) {
    return true;
  }

  return false;
}

export function mergeServices(a, b) {
  const scoreA = scoreServiceRichness(a);
  const scoreB = scoreServiceRichness(b);
  const base = scoreB > scoreA ? b : a;
  const incoming = scoreB > scoreA ? a : b;

  const mergedSources = [...(Array.isArray(base.sources) ? base.sources : [])];
  for (const s of Array.isArray(incoming.sources) ? incoming.sources : []) {
    if (!mergedSources.some((x) => x.type === s.type && x.url === s.url)) {
      mergedSources.push(s);
    }
  }

  const secondaryPhones = Array.from(
    new Set([
      ...(Array.isArray(base.telephonesSecondaires) ? base.telephonesSecondaires : []),
      ...(Array.isArray(incoming.telephonesSecondaires) ? incoming.telephonesSecondaires : []),
      ...(base.telephone && incoming.telephone && base.telephone !== incoming.telephone
        ? [incoming.telephone]
        : []),
    ])
  );

  const mergedPreuves = Array.from(
    new Set([
      ...(Array.isArray(base.preuves) ? base.preuves : []),
      ...(Array.isArray(incoming.preuves) ? incoming.preuves : []),
    ])
  );

  return {
    ...base,
    nom: base.nomCommercial || base.nom || incoming.nomCommercial || incoming.nom,
    ...(base.nomCommercial || incoming.nomCommercial
      ? { nomCommercial: base.nomCommercial || incoming.nomCommercial }
      : {}),
    ...(base.raisonSociale || incoming.raisonSociale
      ? { raisonSociale: base.raisonSociale || incoming.raisonSociale }
      : {}),
    telephone: base.telephone || incoming.telephone || null,
    ...(secondaryPhones.length > 0 ? { telephonesSecondaires: secondaryPhones } : {}),
    email: base.email || incoming.email || null,
    siteWeb: base.siteWeb || incoming.siteWeb || null,
    horaires:
      Array.isArray(base.horaires) && base.horaires.length > 0
        ? base.horaires
        : Array.isArray(incoming.horaires)
          ? incoming.horaires
          : [],
    horairesTexte: base.horairesTexte || incoming.horairesTexte || null,
    siret: base.siret || incoming.siret || null,
    osmId: base.osmId || incoming.osmId || null,
    gestionnaire: base.gestionnaire || incoming.gestionnaire || null,
    sources: mergedSources,
    ...(mergedPreuves.length > 0 ? { preuves: mergedPreuves } : {}),
  };
}

export function dedupeAndMergeServices(items, options = {}) {
  const deduped = [];
  const indexByExactKey = new Map();

  for (const item of items) {
    if (!item || typeof item !== "object") continue;

    const siret = cleanText(item.siret || "");
    const osmId = cleanText(item.osmId || "");
    const codeInsee = cleanText(item.implantationCommuneInsee || item.codeInsee || "");
    const exactKey = siret
      ? `siret:${siret}`
      : osmId
        ? `osm:${osmId}`
        : `exact:${codeInsee}|${item.type || ""}|${normalizeKeyPart(item.nom || "")}`;

    if (indexByExactKey.has(exactKey)) {
      const idx = indexByExactKey.get(exactKey);
      deduped[idx] = mergeServices(deduped[idx], item);
      continue;
    }

    const matchIdx = deduped.findIndex((existing) =>
      areServicesDuplicates(existing, item, options)
    );
    if (matchIdx >= 0) {
      deduped[matchIdx] = mergeServices(deduped[matchIdx], item);
      indexByExactKey.set(exactKey, matchIdx);
      continue;
    }

    const idx = deduped.length;
    deduped.push(item);
    indexByExactKey.set(exactKey, idx);
  }

  return deduped;
}
