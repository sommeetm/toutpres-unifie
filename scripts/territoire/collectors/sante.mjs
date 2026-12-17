// collectors/sante.mjs : Hôpitaux, Maisons de santé, Médecins & Pharmacies (SIRENE + Service-Public + Ameli/FINESS optionnel)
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
const RAW_SANTE_CACHE_PATH = path.join(
  process.cwd(),
  ".cache",
  "territoire",
  "sante-somme-raw.json"
);

const ALLOWED_HEALTH_TYPES = new Set([
  "hopital",
  "medecin",
  "pharmacie",
  "maison_sante",
]);

const MAX_NEARBY_RADIUS_KM = 30;
const NEARBY_QUOTAS_BY_TYPE = {
  hopital: 2,
  maison_sante: 2,
  medecin: 3,
  pharmacie: 3,
};

const EXCLUDED_HEALTH_PATTERN =
  /\b(pole\s+performance|pole\s+ressources\s+humaines|pole\s+strategie|achats|finances|affaires\s+medicales|direction\s+generale|enseignement\s+et\s+soins|ars\b|agence\s+regionale|cpam\b|caisse\s+primaire|assurance\s+maladie|medecine\s+du\s+travail|sante\s+au\s+travail|interentreprises|laboratoire|clinique|dentiste|chirurgien\s+dentiste|infirmier|kinesitherapeute|orthophoniste|veterinaire|ehpad|maison\s+de\s+retraite|pmi\b|vaccination|cegidd|cmp\b)\b/;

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
    .replace(
      /\b(rue|av|avenue|bd|boulevard|pl|place|all|allee|che|chemin|imp|impasse)\b/g,
      " "
    )
    .replace(/\b(de|du|des|la|le|les|l)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function classifyAllowedHealthType(nomNorm) {
  if (!nomNorm || EXCLUDED_HEALTH_PATTERN.test(nomNorm)) {
    return null;
  }

  if (/\b(pharmacie|phie|phcie)\b/.test(nomNorm)) {
    return "pharmacie";
  }

  if (/\b(chu\b|ch\b|centre\s+hospitalier|hopital)\b/.test(nomNorm)) {
    return "hopital";
  }

  if (
    /\b(maison\s+de\s+sante|maison\s+medicale|msp\b|pole\s+de\s+sante|sana\s+terra)\b/.test(
      nomNorm
    )
  ) {
    return "maison_sante";
  }

  if (
    /\b(medecin|docteur|cabinet\s+medical|cabinets\s+medicaux|omnipraticien|generaliste)\b/.test(
      nomNorm
    )
  ) {
    return "medecin";
  }

  return null;
}

function applyOfficialHealthOverrides(item) {
  const formattedItem = {
    ...item,
    nom: formatHealthTitle(item.nom),
  };
  const nomNorm = normalizeKeyPart(formattedItem.nom);

  // 1. CHU Amiens-Picardie : nom et adresse officiels
  if (
    formattedItem.codeInsee === "80021" &&
    formattedItem.type === "hopital" &&
    /\b(chu|centre\s+hospitalier\s+universitaire)\b/.test(nomNorm)
  ) {
    return {
      ...formattedItem,
      id: "chu-amiens-picardie-80021",
      idService: "chu-amiens-picardie-80021",
      nom: "Centre hospitalier universitaire (CHU) Amiens-Picardie",
      adresse: "1 Rue du Professeur Christian Cabrol, 80000 Amiens",
      codePostal: "80000",
      telephone: formattedItem.telephone || "03 22 08 80 00",
      siteWeb: formattedItem.siteWeb || "https://www.chu-amiens.fr/",
      latitude: 49.87324,
      longitude: 2.26348,
    };
  }

  // 2. Maison médicale Sana Terra à Hangest-en-Santerre (80413 / CP 80134)
  if (
    formattedItem.codeInsee === "80413" &&
    formattedItem.type === "maison_sante" &&
    /\bsana\s+terra\b/.test(nomNorm)
  ) {
    return {
      ...formattedItem,
      id: "maison-medicale-sana-terra-80413",
      idService: "maison-medicale-sana-terra-80413",
      nom: "Maison médicale Sana Terra",
      adresse: "11 Rue du Quesnel, 80134 Hangest-en-Santerre",
      codePostal: "80134",
    };
  }

  return formattedItem;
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
  const cleanInsee = cleanText(codeInsee || "");
  if (cleanInsee && communesByCode.has(cleanInsee)) {
    return communesByCode.get(cleanInsee);
  }

  const cleanCp = cleanText(postcode || "");
  if (cleanCp) {
    const cpMatches = communesBase.filter(
      (c) =>
        c.codePostal === cleanCp || (c.codesPostaux || []).includes(cleanCp)
    );
    if (cpMatches.length === 1) return cpMatches[0];
    if (cpMatches.length > 1) {
      const normCity = normalizeKeyPart(city || "");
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

  const normCity = normalizeKeyPart(city || "");
  if (normCity) {
    const match = communesBase.find((c) => normalizeKeyPart(c.nom) === normCity);
    if (match) return match;
  }

  return null;
}

async function readPreExtractedSanteCache() {
  try {
    const raw = await fs.readFile(RAW_SANTE_CACHE_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    return {
      ameli: Array.isArray(parsed?.ameli) ? parsed.ameli : [],
      finess: Array.isArray(parsed?.finess) ? parsed.finess : [],
    };
  } catch {
    return { ameli: [], finess: [] };
  }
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
      { postcode: row.code_postal, city: row.ville },
      communesBase,
      communesByCode
    );
    if (!commune) continue;

    const cp = cleanText(row.code_postal) || commune.codePostal;
    const voieClean = cleanText(row.voie || "");
    const complementClean = cleanText(row.complement || "");
    const raisonSocialeClean = formatHealthTitle(row.raison_sociale || "");
    const tel = formatPhoneFr(row.telephone || "") || null;

    const adresseAffichee = cleanText(
      [voieClean, cp, commune.nom].filter(Boolean).join(", ")
    );

    if (row.specialite_code === "50") {
      const nomPharma =
        raisonSocialeClean ||
        formatHealthTitle([row.prenom, row.nom].filter(Boolean).join(" ")) ||
        "Pharmacie";
      const id = `ameli-pharma-${commune.code}-${slugify(`${nomPharma}-${adresseAffichee}`)}`;

      items.push({
        id,
        idService: id,
        categorie: "Santé",
        categorieAffichage: "Santé",
        type: "pharmacie",
        nom: nomPharma,
        commune: commune.nom,
        codeInsee: commune.code,
        codePostal: cp,
        adresse: adresseAffichee || `${cp} ${commune.nom}`,
        implantationCommuneInsee: commune.code,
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
          `Code INSEE : ${commune.code}`,
        ],
      });
    } else if (row.specialite_code === "01") {
      const praticien = cleanText(
        ["Dr", row.prenom, row.nom].filter(Boolean).join(" ")
      );

      const streetNorm = normalizeStreetKey(voieClean || commune.nom);
      const cabKey = `${commune.code}|${streetNorm}`;

      if (!cabinetsByAddr.has(cabKey)) {
        cabinetsByAddr.set(cabKey, {
          commune,
          cp,
          adresse: adresseAffichee || `${cp} ${commune.nom}`,
          voieClean,
          telephone: tel,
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
        /\b(maison\s+de\s+sante|maison\s+medicale|msp|pole\s+de\s+sante|sana\s+terra)\b/.test(
          normContext
        )
      ) {
        cab.structureLabels.add(combinedContext);
      }
    }
  }

  for (const [cabKey, cab] of cabinetsByAddr.entries()) {
    const praticiensList = Array.from(cab.praticiens);
    const nomCabinet =
      praticiensList.length === 1
        ? `Cabinet médical — ${praticiensList[0]} (Médecin généraliste)`
        : praticiensList.length > 1
          ? `Cabinet médical (${praticiensList.length} médecins généralistes : ${praticiensList.slice(0, 3).join(", ")}${praticiensList.length > 3 ? "…" : ""})`
          : `Cabinet médical — Médecin généraliste (${cab.commune.nom})`;

    const cabId = `ameli-cabinet-${cab.commune.code}-${slugify(cabKey)}`;

    items.push({
      id: cabId,
      idService: cabId,
      categorie: "Santé",
      categorieAffichage: "Santé",
      type: "medecin",
      nom: nomCabinet,
      commune: cab.commune.nom,
      codeInsee: cab.commune.code,
      codePostal: cab.cp,
      adresse: cab.adresse,
      implantationCommuneInsee: cab.commune.code,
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
      siret: null,
      osmId: null,
      statutVerification: "confirme",
      rattachement: "confirme",
      motifRattachement:
        "Cabinet de médecine générale recensé dans l'Annuaire Santé Ameli",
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
        "Source : Annuaire Santé Ameli (spécialité Médecin généraliste)",
        `Code INSEE : ${cab.commune.code}`,
        ...(praticiensList.length > 0
          ? [`Praticiens : ${praticiensList.join(", ")}`]
          : []),
      ],
    });

    if (cab.structureLabels.size > 0) {
      const labels = Array.from(cab.structureLabels);
      const hasSanaTerra = labels.some((l) => /\bsana\s+terra\b/i.test(l));
      const maisonNom = hasSanaTerra
        ? "Maison médicale Sana Terra"
        : formatHealthTitle(labels[0]);
      const maisonId = `maison-sante-${cab.commune.code}-${slugify(cabKey)}`;

      items.push({
        id: maisonId,
        idService: maisonId,
        categorie: "Santé",
        categorieAffichage: "Santé",
        type: "maison_sante",
        nom: maisonNom,
        commune: cab.commune.nom,
        codeInsee: cab.commune.code,
        codePostal: cab.cp,
        adresse: cab.adresse,
        implantationCommuneInsee: cab.commune.code,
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
          `Code INSEE : ${cab.commune.code}`,
        ],
      });
    }
  }

  for (const row of finess) {
    const nomBrut = formatHealthTitle(row.denomination || "");
    const nomNorm = normalizeKeyPart(nomBrut);
    const type = classifyAllowedHealthType(nomNorm);
    if (!type || !ALLOWED_HEALTH_TYPES.has(type)) continue;

    const commune = resolveCommune(
      { postcode: row.code_postal, city: row.ville },
      communesBase,
      communesByCode
    );
    if (!commune) continue;

    const cp = cleanText(row.code_postal) || commune.codePostal;
    const voieClean = cleanText(row.voie || "");
    const adresseAffichee = cleanText(
      [voieClean, cp, commune.nom].filter(Boolean).join(", ")
    );
    const finessNum = cleanText(row.num_finess || "");
    const id = finessNum
      ? `finess-${finessNum}`
      : `finess-${commune.code}-${slugify(`${nomBrut}-${adresseAffichee}`)}`;

    items.push({
      id,
      idService: finessNum ? `finess:${finessNum}` : id,
      categorie: "Santé",
      categorieAffichage: "Santé",
      type,
      nom: nomBrut,
      commune: commune.nom,
      codeInsee: commune.code,
      codePostal: cp,
      adresse: adresseAffichee || `${cp} ${commune.nom}`,
      implantationCommuneInsee: commune.code,
      implantationCommuneNom: commune.nom,
      epciCode: commune.epciCode || null,
      communeStrict: true,
      distanceKm: 0,
      gestionnaire: `Commune de ${commune.nom}`,
      telephone: null,
      email: null,
      siteWeb: null,
      latitude: commune.lat,
      longitude: commune.lon,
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
        `Code INSEE : ${commune.code}`,
      ],
    });
  }

  return items;
}

async function fetchSireneSante(deptCode, communesBase, communesByCode) {
  const items = [];
  const seenSiret = new Set();
  const queries = [
    { q: "pharmacie", maxPages: 8 },
    { q: "maison de sante", maxPages: 4 },
    { q: "maison medicale", maxPages: 4 },
    { q: "sana terra", maxPages: 1 },
    { q: "centre hospitalier", maxPages: 3 },
  ];

  for (const { q, maxPages } of queries) {
    for (let page = 1; page <= maxPages; page++) {
      try {
        const url = `https://recherche-entreprises.api.gouv.fr/search?q=${encodeURIComponent(
          q
        )}&departement=${encodeURIComponent(deptCode)}&etat_administratif=A&per_page=25&page=${page}`;
        const res = await fetchWithRetry(url, {
          retries: 1,
          timeoutMs: 10000,
          label: `SIRENE Santé (${deptCode}, q=${q}, p=${page})`,
          cacheNamespace: "sirene-sante-v2",
          cacheMaxAgeMs: 24 * 3600 * 1000,
        });
        const json = await res.json();
        const results = Array.isArray(json.results) ? json.results : [];
        if (results.length === 0) break;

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
            const siret = cleanText(etab.siret || "");
            if (siret && seenSiret.has(siret)) continue;

            const nom = formatHealthTitle(
              (Array.isArray(etab.liste_enseignes) && etab.liste_enseignes[0]) ||
                etab.nom_commercial ||
                ent.nom_complet ||
                ""
            );
            const nomNorm = normalizeKeyPart(nom);
            const type = classifyAllowedHealthType(nomNorm);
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
              : `sirene-sante-${commune.code}-${slugify(nom)}`;

            items.push({
              id,
              idService: siret ? `siret:${siret}` : id,
              categorie: "Santé",
              categorieAffichage: "Santé",
              type,
              nom,
              commune: commune.nom,
              codeInsee: commune.code,
              codePostal: cp,
              adresse,
              implantationCommuneInsee: commune.code,
              implantationCommuneNom: commune.nom,
              epciCode: commune.epciCode || null,
              communeStrict: true,
              distanceKm: 0,
              gestionnaire: cleanText(ent.nom_complet) || `Commune de ${commune.nom}`,
              telephone: null,
              email: null,
              siteWeb: null,
              latitude: Number.isFinite(lat) ? lat : commune.lat,
              longitude: Number.isFinite(lon) ? lon : commune.lon,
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
                `Code INSEE : ${commune.code}`,
                ...(siret ? [`SIRET : ${siret}`] : []),
              ],
            });
          }
        }

        if (results.length < 25) break;
        await sleep(120);
      } catch {
        break;
      }
    }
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

    const res = await fetchWithRetry(url, {
      retries: 2,
      timeoutMs: 12000,
      label: `Service-Public Santé (${deptCode}, offset=${offset})`,
      cacheNamespace: "service-public-sante-v5",
      cacheMaxAgeMs: 24 * 3600 * 1000,
    });

    const json = await res.json();
    total = json.total_count ?? 0;
    const records = json.results ?? [];
    if (records.length === 0) break;

    for (const r of records) {
      const insee = cleanText(r.code_insee_commune);
      const commune = communesByCode.get(insee);
      if (!commune) continue;

      const nom = formatHealthTitle(r.nom || "");
      const nomNorm = normalizeKeyPart(nom);
      if (!nomNorm) continue;

      const type = classifyAllowedHealthType(nomNorm);
      if (!type || !ALLOWED_HEALTH_TYPES.has(type)) continue;

      let telephone = null;
      try {
        const tels =
          typeof r.telephone === "string"
            ? JSON.parse(r.telephone)
            : r.telephone;
        if (Array.isArray(tels) && tels[0]?.valeur) {
          telephone = formatPhoneFr(tels[0].valeur) || null;
        }
      } catch {
        telephone = null;
      }

      const email =
        extractEmail(r.adresse_courriel ?? r.courriel ?? r.email ?? r.mail) ||
        null;
      const siteWeb = extractSiteWeb(r.site_internet) || null;
      const horaires = extractHoraires(r.plage_ouverture ?? r.ouverture);
      const adresseBrute =
        formatServicePublicAddress(r.adresse) ||
        `${commune.codePostal || ""} ${commune.nom}`.trim();

      const id = `sp-sante-${insee}-${slugify(nom)}`;

      items.push({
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
      });
    }

    offset += limit;
  }

  return items;
}

function buildDedupeKey(item) {
  if (
    item.idService &&
    (String(item.idService).startsWith("chu-amiens-picardie") ||
      String(item.idService).startsWith("maison-medicale-sana-terra"))
  ) {
    return item.idService;
  }
  return [
    "sante",
    cleanText(item.codeInsee),
    item.type,
    normalizeStreetKey(item.adresse || item.nom),
  ].join("|");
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

  if (!merged.telephone && incoming.telephone)
    merged.telephone = incoming.telephone;
  if (!merged.email && incoming.email) merged.email = incoming.email;
  if (!merged.siteWeb && incoming.siteWeb) merged.siteWeb = incoming.siteWeb;
  if (!merged.siret && incoming.siret) merged.siret = incoming.siret;
  if (
    (!merged.horaires || merged.horaires.length === 0) &&
    incoming.horaires?.length
  ) {
    merged.horaires = incoming.horaires;
  }

  merged.statutVerification = "confirme";
  merged.rattachement = "confirme";

  return applyOfficialHealthOverrides(merged);
}

function getHealthPriority(type) {
  const order = {
    hopital: 0,
    maison_sante: 1,
    medecin: 2,
    pharmacie: 3,
  };
  return order[type] ?? 99;
}

export async function collectSante(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode);
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  const byInsee = new Map();
  const dedupeMap = new Map();

  const [rawCache, sireneItems, servicePublicItems] = await Promise.all([
    readPreExtractedSanteCache(),
    fetchSireneSante(cleanDept, communesBase, communesByCode),
    fetchServicePublicSante(cleanDept, communesByCode),
  ]);

  const preExtractedItems = buildItemsFromPreExtracted(
    rawCache,
    communesBase,
    communesByCode
  );
  const allRaw = [...preExtractedItems, ...sireneItems, ...servicePublicItems];

  for (const rawItem of allRaw) {
    if (!ALLOWED_HEALTH_TYPES.has(rawItem.type)) continue;
    let normalizedItem = applyOfficialHealthOverrides({ ...rawItem });

    const isProtectedOverride =
      normalizedItem.idService === "chu-amiens-picardie-80021" ||
      normalizedItem.idService === "maison-medicale-sana-terra-80413";

    if (normalizedItem.adresse && !isProtectedOverride) {
      try {
        const banCheck = await geocodeAndVerifyCommune({
          adresse: normalizedItem.adresse,
          codeInsee: normalizedItem.codeInsee,
          codePostalFallback: normalizedItem.codePostal,
        });

        normalizedItem = {
          ...normalizedItem,
          adresse: banCheck.adresseNormalisee || normalizedItem.adresse,
          codePostal: banCheck.codePostal || normalizedItem.codePostal || null,
          latitude: banCheck.latitude ?? normalizedItem.latitude ?? null,
          longitude: banCheck.longitude ?? normalizedItem.longitude ?? null,
        };
      } catch {
        // Conserver les coordonnées initiales si la BAN ne répond pas
      }
    }

    const key = buildDedupeKey(normalizedItem);
    if (dedupeMap.has(key)) {
      dedupeMap.set(key, mergeItems(dedupeMap.get(key), normalizedItem));
    } else {
      dedupeMap.set(key, normalizedItem);
    }
  }

  const directItems = Array.from(dedupeMap.values()).filter(
    (item) => item.statutVerification !== "non_confirme"
  );

  let totalPublished = 0;
  let totalProximite = 0;

  for (const commune of communesBase) {
    const localList = directItems
      .filter((item) => item.codeInsee === commune.code)
      .map((item) => ({
        ...item,
        commune: commune.nom,
        codeInsee: commune.code,
        communeStrict: true,
        distanceKm: 0,
      }));

    const countByType = {};
    const nearbyList = directItems
      .filter(
        (item) =>
          item.codeInsee !== commune.code &&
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
        const id = `sante-prox-${commune.code}-${item.id}`;
        const motif = `${sameEpci ? "Même intercommunalité" : "À proximité"} : ${item.implantationCommuneNom || item.commune} (${roundedDist} km)`;

        return [
          {
            ...item,
            id,
            idService: id,
            commune: commune.nom,
            codeInsee: commune.code,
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

    byInsee.set(commune.code, combined);
    totalPublished += combined.length;
    totalProximite += nearbyList.length;
  }

  console.log(
    `[Santé] ${directItems.length} établissements directs, ${totalPublished} fiches publiées (${totalProximite} de proximité) sur ${byInsee.size} communes (Ameli+FINESS: ${preExtractedItems.length}, SIRENE: ${sireneItems.length}, Service-Public: ${servicePublicItems.length}).`
  );

  return byInsee;
}
