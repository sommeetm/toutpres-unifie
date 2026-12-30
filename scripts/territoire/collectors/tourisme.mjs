// collectors/tourisme.mjs : Collecteur Tourisme multi-sources (DATAtourisme > OSM > SIRENE)
// Conforme au brief : 6 familles, statutActivite, niveauConfiance, nomCommercial/raisonSociale, gestionnaire réel.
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

const MAX_NEARBY_RADIUS_KM = Number(process.env.TERRITOIRE_TOURISME_MAX_RADIUS_KM || 20);
const MAJOR_SITE_RADIUS_KM = Number(process.env.TERRITOIRE_TOURISME_MAJOR_RADIUS_KM || 30);
const PUBLISH_LOW_CONFIDENCE = String(process.env.TERRITOIRE_TOURISME_PUBLISH_LOW ?? "0") === "1";
const GEO_DEDUPE_STRICT_KM = 0.03; // 30 m : même emplacement exact (même si l'enseigne diffère)
const GEO_DEDUPE_NAME_KM = 0.08;   // 80 m : même nom cœur

const NEARBY_QUOTAS_BY_FAMILY = {
  information: 3,
  hebergement: 10,
  patrimoine: 6,
  nature: 5,
  activite: 5,
  memoire: 5,
};

const MAJOR_TYPES = new Set([
  "office_tourisme",
  "maison_tourisme",
  "musee",
  "musee_memoire",
  "memorial",
  "chateau_visitable",
  "monument_historique",
  "jardin_remarquable",
  "site_naturel",
  "champ_bataille",
]);

const SIRENE_TOURISME_NAF = [
  "55.10Z", // Hôtels et hébergement similaire
  "55.20Z", // Hébergement touristique et autre hébergement de courte durée
  "55.30Z", // Terrains de camping et parcs pour caravanes ou véhicules de loisirs
  "79.90Z", // Offices / syndicats d'initiative / maisons du tourisme
];

const EXCLUDED_TOURISME_RE =
  /\b(monument aux morts|definitivement ferme|ferme definitivement|en liquidation|liquidation judiciaire|radie|radiation|cesse)\b/i;

const EXCLUDED_SIRENE_ENTITY_RE =
  /\b(indivision|copropriete|syndicat de coproprietaires|sci|scp|scm|gfa|gf|groupement foncier|scea|gaec|earl|fiducie|succession|hoirie)\b/i;

const EXCLUDED_SIRENE_SHORT_NAME_RE =
  /^(monsieur|madame|mme|mr|m\.|indivision|sci|sarl|sas|eurl)\b/i;

const OFFICE_TOURISME_RE =
  /\b(office|tourisme|syndicat|maison du tourisme|accueil|point info|destination)\b/i;

const SEASONAL_RE =
  /\b(saisonnier|saison|avril|mai|juin|juillet|aout|septembre|octobre|ete|fermeture hivernale)\b/i;

const STRICT_SIRENE_NAME_RE =
  /\b(camping|camp\s+site|hotel|h\u00f4tel|auberge|gite|g\u00eete|chambre\s+d\s*hote|chambres\s+d\s*hotes|meuble|residence|village\s+vacances|office\s+de\s+tourisme|maison\s+du\s+tourisme|syndicat\s+d\s*initiative|point\s+info)\b/i;

const SIRENE_MIN_INTERVAL_MS = 220;
let lastSireneCallAt = 0;

const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const overpassDeadEndpoints = new Set();

function formatErrorMessage(err) {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === "object" && "message" in err && err.message) {
    return String(err.message);
  }
  return String(err ?? "erreur inconnue");
}

async function paceSireneRequest() {
  const now = Date.now();
  const waitMs = Math.max(0, SIRENE_MIN_INTERVAL_MS - (now - lastSireneCallAt));
  if (waitMs > 0) await sleep(waitMs);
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

function cleanTourismeUrl(raw) {
  const url = extractSiteWeb(raw || "");
  if (!url) return null;
  if (/datatourisme\.fr\/ontology\//i.test(url)) return null;
  if (/^https?:\/\/data\.datatourisme\.fr\//i.test(url)) return null;
  return url;
}

function isActiveSireneRecord(record) {
  if (!record || typeof record !== "object") return false;
  const etat = cleanText(record.etat_administratif || "").toUpperCase();
  if (etat !== "A") return false;
  if (cleanText(record.date_fermeture || "")) return false;
  if (cleanText(record.date_cessation || "")) return false;
  return true;
}

function isExcludedTourisme(raw = "", nom = "") {
  return EXCLUDED_TOURISME_RE.test(normalizeKeyPart(`${raw} ${nom}`));
}

function isExcludedSireneEntity(ent, etab, nom) {
  const natureJuridique = cleanText(
    ent?.nature_juridique ||
      ent?.categorie_juridique ||
      etab?.categorie_juridique ||
      ""
  );
  if (/^(29|65|91)/.test(natureJuridique)) return true;

  const haystack = normalizeKeyPart(
    `${nom} ${ent?.nom_raison_sociale || ""} ${ent?.nom_complet || ""} ${etab?.enseigne_1 || ""}`
  );
  return EXCLUDED_SIRENE_ENTITY_RE.test(haystack);
}

function hasCommercialDesignation(nom, etab) {
  const clean = cleanText(nom);
  if (clean.length < 4) return false;
  if (EXCLUDED_SIRENE_SHORT_NAME_RE.test(clean)) return false;

  const hasEnseigne =
    (Array.isArray(etab?.liste_enseignes) &&
      etab.liste_enseignes.some((e) => cleanText(e))) ||
    Boolean(cleanText(etab?.enseigne_1 || etab?.nom_commercial || ""));

  if (hasEnseigne) return true;
  return STRICT_SIRENE_NAME_RE.test(normalizeKeyPart(clean));
}

function isAcceptableSireneTourisme(nom, naf, ent, etab) {
  const norm = normalizeKeyPart(nom);
  if (!norm) return false;
  if (isExcludedSireneEntity(ent, etab, nom)) return false;

  if (naf === "79.90Z") {
    return OFFICE_TOURISME_RE.test(norm);
  }
  return hasCommercialDesignation(nom, etab);
}

function extractSireneNames(ent, etab) {
  const enseignes = Array.isArray(etab?.liste_enseignes)
    ? etab.liste_enseignes.map((e) => cleanText(e)).filter(Boolean)
    : [];
  const enseigne =
    cleanText(enseignes[0] || etab?.enseigne_1 || etab?.nom_commercial || "") ||
    null;
  const raisonSociale =
    cleanText(ent?.nom_raison_sociale || ent?.nom_complet || "") || null;

  return {
    nom: enseigne || raisonSociale || "",
    nomCommercial: enseigne,
    raisonSociale,
  };
}

function classifyTourismeType(raw = "", nom = "") {
  const n = normalizeKeyPart(`${raw} ${nom}`);

  if (/\b(office de tourisme|offices de tourisme|tourist information|office)\b/.test(n)) {
    return { family: "information", type: "office_tourisme", sousType: "Office de tourisme" };
  }
  if (/\b(maison du tourisme|maison tourisme)\b/.test(n)) {
    return { family: "information", type: "maison_tourisme", sousType: "Maison du tourisme" };
  }
  if (/\b(bureau d information|point info|syndicat d initiative|accueil touristique)\b/.test(n)) {
    return {
      family: "information",
      type: "point_information_touristique",
      sousType: "Point d'information touristique",
    };
  }

  if (/\b(cimetiere militaire|war cemetery|military cemetery)\b/.test(n)) {
    return { family: "memoire", type: "cimetiere_militaire", sousType: "Cimetière militaire" };
  }
  if (/\b(memorial|monument commemoratif)\b/.test(n)) {
    return { family: "memoire", type: "memorial", sousType: "Mémorial" };
  }
  if (/\b(musee de la memoire|musee memoire|historial|musee de la grande guerre)\b/.test(n)) {
    return { family: "memoire", type: "musee_memoire", sousType: "Musée de mémoire" };
  }
  if (/\b(champ de bataille|circuit de memoire|site memoriel|tranchee)\b/.test(n)) {
    return { family: "memoire", type: "site_memoriel", sousType: "Site mémoriel" };
  }

  if (/\b(aire de camping car|aire camping car)\b/.test(n)) {
    return { family: "hebergement", type: "aire_camping_car", sousType: "Aire camping-car" };
  }
  if (/\b(camping|camp site|caravane|mobil home|bungalow)\b/.test(n)) {
    return { family: "hebergement", type: "camping", sousType: "Camping" };
  }
  if (/\b(chambre d hote|chambres d hote|maison d hote|guest house)\b/.test(n)) {
    return { family: "hebergement", type: "chambre_hotes", sousType: "Chambre d'hôtes" };
  }
  if (/\b(hotel|motel|hostel)\b/.test(n)) {
    return { family: "hebergement", type: "hotel", sousType: "Hôtel" };
  }
  if (/\b(auberge|ferme auberge)\b/.test(n)) {
    return { family: "hebergement", type: "auberge", sousType: "Auberge" };
  }
  if (/\b(residence de tourisme|village vacances)\b/.test(n)) {
    return { family: "hebergement", type: "residence_tourisme", sousType: "Résidence de tourisme" };
  }
  if (/\b(hebergement insolite|cabane|yourte|roulotte|bulle)\b/.test(n)) {
    return { family: "hebergement", type: "hebergement_insolite", sousType: "Hébergement insolite" };
  }
  if (/\b(gite|meuble|hebergement|chalet|refuge|location de vacances|relais|domaine)\b/.test(n)) {
    return { family: "hebergement", type: "gite", sousType: "Gîte / Hébergement" };
  }

  if (/\b(musee|museum)\b/.test(n)) {
    return { family: "patrimoine", type: "musee", sousType: "Musée" };
  }
  if (/\b(chateau|castle|manoir)\b/.test(n)) {
    return { family: "patrimoine", type: "chateau_visitable", sousType: "Château / Manoir" };
  }
  if (/\b(jardin remarquable)\b/.test(n)) {
    return { family: "patrimoine", type: "jardin_remarquable", sousType: "Jardin remarquable" };
  }
  if (/\b(eglise|cathedrale|basilique|abbaye|chapelle)\b/.test(n)) {
    return { family: "patrimoine", type: "eglise_remarquable", sousType: "Patrimoine religieux" };
  }
  if (/\b(monument historique|monument|patrimoine|site patrimonial)\b/.test(n)) {
    return { family: "patrimoine", type: "monument_historique", sousType: "Site patrimonial" };
  }

  if (/\b(point de vue|belvedere|panorama|viewpoint)\b/.test(n)) {
    return { family: "nature", type: "point_vue", sousType: "Point de vue" };
  }
  if (/\b(circuit velo|piste cyclable|voie verte)\b/.test(n)) {
    return { family: "nature", type: "circuit_velo", sousType: "Circuit vélo" };
  }
  if (/\b(sentier|randonnee|boucle|parcours|itineraire)\b/.test(n)) {
    return { family: "nature", type: "sentier_randonnee", sousType: "Sentier / Randonnée" };
  }
  if (/\b(parc|jardin|arboretum)\b/.test(n)) {
    return { family: "nature", type: "parc", sousType: "Parc / Jardin" };
  }
  if (/\b(site naturel|reserve naturelle|marais|etang|foret)\b/.test(n)) {
    return { family: "nature", type: "site_naturel", sousType: "Site naturel" };
  }

  if (/\b(visite guidee)\b/.test(n)) {
    return { family: "activite", type: "visite_guidee", sousType: "Visite guidée" };
  }
  if (/\b(nautique|canoe|kayak|bateau|croisiere)\b/.test(n)) {
    return { family: "activite", type: "activite_nautique", sousType: "Activité nautique" };
  }
  if (/\b(equestre|cheval|poney|haras)\b/.test(n)) {
    return { family: "activite", type: "activite_equestre", sousType: "Activité équestre" };
  }
  if (/\b(parc de loisirs|loisirs)\b/.test(n)) {
    return { family: "activite", type: "parc_loisirs", sousType: "Loisirs / Parc" };
  }

  return null;
}

function inferStatutActivite(sourceType, rawPeriod = "", isClosed = false) {
  if (isClosed) return "ferme_definitivement";
  if (rawPeriod && SEASONAL_RE.test(normalizeKeyPart(rawPeriod))) return "saisonnier";
  if (sourceType === "datatourisme" || sourceType === "openstreetmap") return "ouvert";
  return "a_verifier";
}

function computeConfidenceLevel({ sourceType, hasPhone, hasSite, hasHours, hasCommercialName }) {
  if (sourceType === "datatourisme") return "elevee";
  if (sourceType === "openstreetmap") {
    return hasPhone || hasSite || hasHours ? "elevee" : "moyenne";
  }
  if (sourceType === "sirene") {
    return hasPhone || hasSite || hasHours || hasCommercialName ? "moyenne" : "faible";
  }
  return "faible";
}

function computeRelevanceScore(item, distKm) {
  let score = 0;
  if (item.niveauConfiance === "elevee") score += 40;
  else if (item.niveauConfiance === "moyenne") score += 20;

  if (MAJOR_TYPES.has(item.type)) score += 30;
  if (item.family === "memoire" || item.family === "patrimoine") score += 15;
  if (item.family === "information") score += 20;

  if (item.telephone) score += 8;
  if (item.siteWeb) score += 6;
  if (item.horairesTexte || (Array.isArray(item.horaires) && item.horaires.length > 0)) score += 6;

  score -= Math.min(distKm, 35) * 1.2;
  return score;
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

function buildTourismeRecord({
  id,
  idService,
  nom,
  nomCommercial = null,
  raisonSociale = null,
  nomVerifie = false,
  family,
  type,
  sousType,
  commune,
  adresse,
  codePostal,
  description = null,
  telephone = null,
  email = null,
  siteWeb = null,
  reservationUrl = null,
  accessibilite = null,
  horaires = [],
  horairesTexte = null,
  periodeOuverture = null,
  gestionnaire = null,
  lat,
  lon,
  sourceType,
  sourceId = null,
  sourceUrl,
  dateMiseAJourSource = null,
  extra = {},
}) {
  const communeCode = getCommuneCode(commune);
  const cp = cleanText(codePostal) || commune.codePostal;
  const resolvedAdresse = cleanText(adresse) || `${cp} ${commune.nom}`.trim();
  const phone = normalizePhoneSafe(telephone);
  const statutActivite = inferStatutActivite(
    sourceType,
    periodeOuverture || horairesTexte || "",
    false
  );
  const niveauConfiance = computeConfidenceLevel({
    sourceType,
    hasPhone: Boolean(phone),
    hasSite: Boolean(siteWeb),
    hasHours: Boolean(horairesTexte || (Array.isArray(horaires) && horaires.length > 0)),
    hasCommercialName: Boolean(nomCommercial),
  });

  const sourceObj = {
    type: sourceType,
    ...(sourceId ? { id: sourceId } : {}),
    url: sourceUrl,
    dateConsultation: COLLECT_DATE,
    ...(dateMiseAJourSource ? { dateMiseAJour: dateMiseAJourSource } : {}),
  };

  return {
    id,
    idService,
    categorie: "Tourisme",
    family,
    type,
    sousType,
    nom,
    ...(nomCommercial ? { nomCommercial } : {}),
    ...(raisonSociale ? { raisonSociale } : {}),
    nomVerifie: Boolean(nomVerifie),
    ...(description ? { description } : {}),
    commune: commune.nom,
    codeInsee: communeCode,
    codePostal: cp,
    adresse: resolvedAdresse,
    implantationCommuneInsee: communeCode,
    implantationCommuneNom: commune.nom,
    epciCode: commune.epciCode || null,
    communeStrict: true,
    distanceKm: 0,
    ...(gestionnaire ? { gestionnaire } : {}),
    collecteur: "tourisme",
    telephone: phone,
    email: email || null,
    siteWeb: siteWeb || null,
    ...(reservationUrl ? { reservationUrl } : {}),
    ...(accessibilite ? { accessibilite } : {}),
    ...(Array.isArray(horaires) && horaires.length > 0 ? { horaires } : {}),
    ...(horairesTexte ? { horairesTexte } : {}),
    ...(periodeOuverture ? { periodeOuverture } : {}),
    statutActivite,
    niveauConfiance,
    dateDerniereVerification: COLLECT_DATE,
    latitude: typeof lat === "number" && Number.isFinite(lat) ? lat : commune.lat,
    longitude: typeof lon === "number" && Number.isFinite(lon) ? lon : commune.lon,
    ...extra,
    source: sourceObj,
    sources: [sourceObj],
    dateCollecte: COLLECT_DATE,
  };
}

async function loadPrecollectedDatatourisme(deptCode, communesBase, communesByCode) {
  const envCacheDir = cleanText(process.env.TERRITOIRE_CACHE_DIR || "");
  const candidates = [
    ...(envCacheDir
      ? [path.join(envCacheDir, `tourisme-${deptCode.toLowerCase()}-raw.json`)]
      : []),
    path.join(
      process.cwd(),
      ".cache",
      "territoire",
      `tourisme-${deptCode.toLowerCase()}-raw.json`
    ),
    path.join(
      process.cwd(),
      "data",
      "cache",
      `tourisme-${deptCode.toLowerCase()}-raw.json`
    ),
  ];

  for (const filePath of candidates) {
    try {
      const raw = JSON.parse(await readFile(filePath, "utf8"));
      const rows = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : [];
      if (rows.length === 0) continue;

      const items = [];
      for (const r of rows) {
        const nom = cleanText(r.nom || r.label || r.name || "");
        if (!nom) continue;

        const rawCat = `${r.type || ""} ${r.sousType || ""} ${r.categories || ""}`;
        if (isExcludedTourisme(rawCat, nom)) continue;

        const classified = classifyTourismeType(rawCat, nom);
        if (!classified) continue;

        const lat = Number(r.latitude ?? r.lat);
        const lon = Number(r.longitude ?? r.lon ?? r.lng);
        const commune = resolveCommune(
          {
            codeInsee: r.codeInsee || r.insee || r.implantationCommuneInsee,
            postcode: r.codePostal || r.postalcode || r.cp,
            city: r.commune || r.city,
            lat: Number.isFinite(lat) ? lat : null,
            lon: Number.isFinite(lon) ? lon : null,
          },
          communesBase,
          communesByCode
        );
        if (!commune) continue;

        const communeCode = getCommuneCode(commune);
        const rawId = cleanText(r.id || r.idService || "");
        const id = rawId
          ? `dt-${slugify(rawId)}`
          : `dt-${communeCode}-${slugify(nom)}`;

        items.push(
          buildTourismeRecord({
            id,
            idService: id,
            nom,
            nomCommercial: nom,
            nomVerifie: true,
            family: classified.family,
            type: classified.type,
            sousType: cleanText(r.sousType || classified.sousType),
            commune,
            adresse: r.adresse || r.street || "",
            codePostal: r.codePostal || r.postalcode || "",
            description: cleanText(r.description || "") || null,
            telephone: r.telephone || r.phone || "",
            email: extractEmail(r.email || ""),
            siteWeb: cleanTourismeUrl(r.siteWeb || r.website || r.url || ""),
            reservationUrl: cleanTourismeUrl(r.reservationUrl || ""),
            accessibilite: cleanText(r.accessibilite || "") || null,
            horaires: Array.isArray(r.horaires) ? r.horaires : [],
            horairesTexte: cleanText(r.horairesTexte || "") || null,
            periodeOuverture: cleanText(r.periodeOuverture || "") || null,
            lat: Number.isFinite(lat) ? lat : null,
            lon: Number.isFinite(lon) ? lon : null,
            sourceType: "datatourisme",
            sourceId: rawId || null,
            sourceUrl:
              cleanText(r.sourceUrl || "") ||
              "https://www.data.gouv.fr/datasets/datatourisme-la-plateforme-nationale-des-donnees-touristiques/",
            dateMiseAJourSource: cleanText(r.dateMiseAJourSource || "") || null,
          })
        );
      }

      if (items.length > 0) {
        console.log(`[Tourisme DT] ${items.length} fiches retenues depuis ${filePath}`);
        return items;
      }
    } catch {
      // Absent ou invalide
    }
  }

  return [];
}

async function fetchSireneTourisme(deptCode, communesBase, communesByCode) {
  const items = [];
  const seenSiret = new Set();

  for (const naf of SIRENE_TOURISME_NAF) {
    for (let page = 1; page <= 100; page++) {
      const url = `https://recherche-entreprises.api.gouv.fr/search?activite_principale=${encodeURIComponent(
        naf
      )}&departement=${encodeURIComponent(deptCode)}&etat_administratif=A&per_page=25&page=${page}`;

      let json = null;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          await paceSireneRequest();
          const res = await fetchWithRetry(url, {
            retries: 1,
            timeoutMs: 12000,
            label: `Tourisme SIRENE ${naf} p.${page}`,
            cacheNamespace: "tourisme-sirene-v7",
            cacheMaxAgeMs: 24 * 3600 * 1000,
          });
          json = await res.json();
          break;
        } catch (err) {
          const msg = formatErrorMessage(err);
          if (attempt < 2 && /\b429\b/.test(msg)) {
            await sleep(2000);
            continue;
          }
          console.warn(`[Tourisme SIRENE] ${naf} p.${page} : ${msg}`);
          json = null;
          break;
        }
      }

      if (!json) break;
      const results = Array.isArray(json?.results) ? json.results : [];
      if (results.length === 0) break;

      for (const ent of results) {
        if (!isActiveSireneRecord(ent)) continue;

        const etabs = [
          ...(ent.siege ? [ent.siege] : []),
          ...(Array.isArray(ent.matching_etablissements)
            ? ent.matching_etablissements
            : []),
        ];

        for (const etab of etabs) {
          if (!isActiveSireneRecord(etab)) continue;

          const siret = cleanText(etab.siret || "");
          if (siret && seenSiret.has(siret)) continue;

          const { nom, nomCommercial, raisonSociale } = extractSireneNames(ent, etab);
          if (!nom || isExcludedTourisme("", nom)) continue;
          if (!isAcceptableSireneTourisme(nom, naf, ent, etab)) continue;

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
          const classified =
            naf === "55.30Z"
              ? { family: "hebergement", type: "camping", sousType: "Camping" }
              : naf === "79.90Z"
                ? {
                    family: "information",
                    type: "office_tourisme",
                    sousType: "Office / Maison du tourisme",
                  }
                : { family: "hebergement", type: "gite", sousType: "Gîte / Hébergement" };

          const communeCode = getCommuneCode(commune);
          const id = siret
            ? `sirene-tourisme-${siret}`
            : `sirene-tourisme-${communeCode}-${slugify(nom)}`;

          items.push(
            buildTourismeRecord({
              id,
              idService: siret ? `siret:${siret}` : id,
              nom,
              nomCommercial,
              raisonSociale,
              nomVerifie: false,
              family: classified.family,
              type: classified.type,
              sousType: classified.sousType,
              commune,
              adresse: etab.adresse || "",
              codePostal: etab.code_postal || "",
              lat: Number.isFinite(lat) ? lat : null,
              lon: Number.isFinite(lon) ? lon : null,
              sourceType: "sirene",
              sourceId: siret || null,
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
  }

  return items;
}

async function fetchOsmTourismeOptional(deptCode, communesBase, communesByCode) {
  const query = `[out:json][timeout:30];area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="${deptCode}"]->.d;(nwr["tourism"~"^(information|camp_site|hotel|guest_house|chalet|alpine_hut|hostel|motel|apartment|museum|viewpoint|attraction)$"](area.d);nwr["historic"~"^(memorial|castle|monument|battlefield|cemetery)$"](area.d););out center tags;`;

  for (const endpoint of OVERPASS_ENDPOINTS) {
    if (overpassDeadEndpoints.has(endpoint)) continue;
    try {
      const res = await fetchWithRetry(endpoint, {
        retries: 0,
        timeoutMs: 20000,
        label: `Tourisme OSM (${deptCode})`,
        fetchOptions: {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            "User-Agent": "ToutPres-Territoire/1.0 (contact@sanaterrastudio.org)",
          },
          body: `data=${encodeURIComponent(query)}`,
        },
        cacheNamespace: "tourisme-osm-v6",
        cacheMaxAgeMs: 24 * 3600 * 1000,
      });
      const text = await res.text();
      const trimmed = text.trim();
      if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
        overpassDeadEndpoints.add(endpoint);
        continue;
      }
      const json = JSON.parse(trimmed);
      const items = [];
      for (const el of Array.isArray(json?.elements) ? json.elements : []) {
        const tags = el.tags || {};
        if (isClosedOsmTags(tags)) continue;
        const nom = cleanText(tags.name || "");
        const rawCat = `${tags.tourism || ""} ${tags.historic || ""}`.trim();
        if (!nom || isExcludedTourisme(rawCat, nom)) continue;

        const classified = classifyTourismeType(rawCat, nom);
        if (!classified) continue;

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

        const communeCode = getCommuneCode(commune);
        const osmId = `${el.type}/${el.id}`;
        const id = `osm-tourisme-${communeCode}-${slugify(`${nom}-${osmId}`)}`;
        const rawHours = cleanText(tags.opening_hours || "");
        items.push(
          buildTourismeRecord({
            id,
            idService: `osm:${osmId}`,
            nom,
            nomCommercial: nom,
            nomVerifie: true,
            family: classified.family,
            type: classified.type,
            sousType: classified.sousType,
            commune,
            adresse: cleanText(tags["addr:street"] || ""),
            codePostal: cleanText(tags["addr:postcode"] || ""),
            telephone: tags.phone || tags["contact:phone"] || null,
            email: extractEmail(tags.email || tags["contact:email"] || ""),
            siteWeb: extractSiteWeb(tags.website || tags["contact:website"] || ""),
            horaires: rawHours ? extractHoraires(rawHours) : [],
            horairesTexte: rawHours || null,
            periodeOuverture: rawHours || null,
            lat: Number.isFinite(lat) ? lat : null,
            lon: Number.isFinite(lon) ? lon : null,
            sourceType: "openstreetmap",
            sourceId: osmId,
            sourceUrl: `https://www.openstreetmap.org/${osmId}`,
            extra: { osmId },
          })
        );
      }
      return items;
    } catch (err) {
      const msg = formatErrorMessage(err);
      console.warn(`[Tourisme OSM] ${endpoint} : ${msg}`);
      if (/\b(429|502|503|504|non-json|timeout|aborted)\b/i.test(msg)) {
        overpassDeadEndpoints.add(endpoint);
      }
    }
  }
  return [];
}

function coreTourismeName(nom) {
  return normalizeKeyPart(nom || "")
    .replace(/\b(le|la|les|l|de|du|des|d|sarl|sas|eurl)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function mergeTourisme(base, incoming) {
  const mergedSources = [...(base.sources || [])];
  for (const s of incoming.sources || []) {
    if (!mergedSources.some((x) => x.type === s.type && x.url === s.url)) {
      mergedSources.push(s);
    }
  }

  const baseIsSirene = base.source?.type === "sirene";
  const incomingIsEditorial =
    incoming.source?.type === "datatourisme" ||
    incoming.source?.type === "openstreetmap";

  const bestNom =
    baseIsSirene && incomingIsEditorial && incoming.nom ? incoming.nom : base.nom;
  const bestNomCommercial =
    (incomingIsEditorial && incoming.nomCommercial) ||
    base.nomCommercial ||
    incoming.nomCommercial ||
    undefined;
  const bestRaisonSociale = base.raisonSociale || incoming.raisonSociale || undefined;
  const bestConfiance =
    base.niveauConfiance === "elevee" || incoming.niveauConfiance === "elevee"
      ? "elevee"
      : base.niveauConfiance === "moyenne" || incoming.niveauConfiance === "moyenne"
        ? "moyenne"
        : "faible";

  return {
    ...base,
    nom: bestNom,
    ...(bestNomCommercial ? { nomCommercial: bestNomCommercial } : {}),
    ...(bestRaisonSociale ? { raisonSociale: bestRaisonSociale } : {}),
    nomVerifie: Boolean(base.nomVerifie || incoming.nomVerifie),
    description: base.description || incoming.description || undefined,
    telephone: base.telephone || incoming.telephone || null,
    email: base.email || incoming.email || null,
    siteWeb: base.siteWeb || incoming.siteWeb || null,
    reservationUrl: base.reservationUrl || incoming.reservationUrl || undefined,
    accessibilite: base.accessibilite || incoming.accessibilite || undefined,
    horaires: base.horaires?.length > 0 ? base.horaires : incoming.horaires || undefined,
    horairesTexte: base.horairesTexte || incoming.horairesTexte || null,
    periodeOuverture: base.periodeOuverture || incoming.periodeOuverture || undefined,
    niveauConfiance: bestConfiance,
    statutActivite:
      base.statutActivite === "saisonnier" || incoming.statutActivite === "saisonnier"
        ? "saisonnier"
        : base.statutActivite === "ouvert" || incoming.statutActivite === "ouvert"
          ? "ouvert"
          : base.statutActivite,
    siret: base.siret || incoming.siret || null,
    osmId: base.osmId || incoming.osmId || null,
    sources: mergedSources,
  };
}

export async function collectTourisme(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode).toUpperCase();
  const communesByCode = new Map(
    communesBase.map((c) => [getCommuneCode(c), c]).filter(([k]) => Boolean(k))
  );

  const [dtItems, osmItems, sireneItems] = await Promise.all([
    loadPrecollectedDatatourisme(cleanDept, communesBase, communesByCode),
    fetchOsmTourismeOptional(cleanDept, communesBase, communesByCode),
    fetchSireneTourisme(cleanDept, communesBase, communesByCode),
  ]);

  const orderedItems = [...dtItems, ...osmItems, ...sireneItems];
  const dedupeMap = new Map();

  for (const item of orderedItems) {
    const coreNom = coreTourismeName(item.nom);
    const key = item.siret
      ? `siret:${item.siret}|${item.type}`
      : `tourisme|${item.codeInsee}|${item.type}|${coreNom || normalizeKeyPart(item.nom)}`;

    let matchedKey = null;
    if (dedupeMap.has(key)) {
      matchedKey = key;
    } else if (typeof item.latitude === "number" && typeof item.longitude === "number") {
      for (const [existingKey, existing] of dedupeMap.entries()) {
        if (existing.codeInsee !== item.codeInsee || existing.family !== item.family) continue;
        if (typeof existing.latitude !== "number" || typeof existing.longitude !== "number") continue;

        const sameSiret = Boolean(item.siret && existing.siret && item.siret === existing.siret);
        const distKm = haversineKm(
          existing.latitude,
          existing.longitude,
          item.latitude,
          item.longitude
        );
        const sameCoreName =
          Boolean(coreNom) && coreNom === coreTourismeName(existing.nom);

        if (
          sameSiret ||
          distKm <= GEO_DEDUPE_STRICT_KM ||
          (sameCoreName && distKm <= GEO_DEDUPE_NAME_KM)
        ) {
          matchedKey = existingKey;
          break;
        }
      }
    }

    if (matchedKey) {
      dedupeMap.set(matchedKey, mergeTourisme(dedupeMap.get(matchedKey), item));
    } else {
      dedupeMap.set(key, item);
    }
  }

  const allDirect = Array.from(dedupeMap.values());
  const publishableDirect = allDirect.filter((item) => {
    if (item.statutActivite === "ferme_definitivement") return false;
    if (!PUBLISH_LOW_CONFIDENCE && item.niveauConfiance === "faible") return false;
    return true;
  });

  const byInsee = new Map();

  for (const commune of communesBase) {
    const communeCode = getCommuneCode(commune);
    if (!communeCode) continue;

    const localItems = publishableDirect
      .filter((item) => item.codeInsee === communeCode)
      .map((item) => ({ ...item, communeStrict: true, distanceKm: 0 }));

    const countsByFamily = {};
    const nearbyItems = publishableDirect
      .filter(
        (item) =>
          item.codeInsee !== communeCode &&
          typeof item.latitude === "number" &&
          typeof item.longitude === "number"
      )
      .map((item) => {
        const dist = haversineKm(commune.lat, commune.lon, item.latitude, item.longitude);
        return {
          item,
          dist,
          score: computeRelevanceScore(item, dist),
        };
      })
      .filter(({ item, dist }) => {
        if (!Number.isFinite(dist)) return false;
        const maxR = MAJOR_TYPES.has(item.type)
          ? MAJOR_SITE_RADIUS_KM
          : MAX_NEARBY_RADIUS_KM;
        return dist <= maxR;
      })
      .sort((a, b) => b.score - a.score)
      .flatMap(({ item, dist }) => {
        const family = item.family || "hebergement";
        const quota = NEARBY_QUOTAS_BY_FAMILY[family] ?? 3;
        if ((countsByFamily[family] || 0) >= quota) return [];
        countsByFamily[family] = (countsByFamily[family] || 0) + 1;

        const id = `tourisme-prox-${communeCode}-${item.id}`;
        return [
          {
            ...item,
            id,
            idService: id,
            commune: commune.nom,
            codeInsee: communeCode,
            communeStrict: false,
            distanceKm: roundDistanceKm(dist),
          },
        ];
      });

    const combined = [...localItems, ...nearbyItems];
    if (combined.length > 0) byInsee.set(communeCode, combined);
  }

  console.log(
    `[Tourisme] ${allDirect.length} directs (${publishableDirect.length} publiables, DT=${dtItems.length}, OSM=${osmItems.length}, SIRENE=${sireneItems.length}), ${byInsee.size} communes couvertes.`
  );
  return byInsee;
}
