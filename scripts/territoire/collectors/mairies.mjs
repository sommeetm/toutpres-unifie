import {
  cleanText,
  extractEmail,
  extractHoraires,
  extractSiteWeb,
  formatPhoneFr,
  formatServicePublicAddress,
  slugify,
} from "../lib/formatters.mjs";
import { fetchWithRetry } from "../lib/io.mjs";
import { geocodeAndVerifyCommune } from "../lib/ban.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);
const CATEGORY_LABEL = "Mairie & démarches";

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
      cacheNamespace: "service-public-mairies-v1",
      cacheMaxAgeMs: 24 * 3600 * 1000,
    });

    const json = await res.json();
    total = json.total_count ?? 0;
    const pageRecords = Array.isArray(json.results) ? json.results : [];
    if (pageRecords.length === 0) break;

    for (const r of pageRecords) {
      const nomNorm = cleanText(r?.nom || "").toLowerCase();
      if (
        /\b(mairie|hotel de ville|mairie annexe|mairie de quartier)\b/.test(
          nomNorm
        ) &&
        !/\b(france services|gendarmerie|police|poste)\b/.test(nomNorm)
      ) {
        records.push(r);
      }
    }

    offset += limit;
  }

  return records;
}

export async function collectMairies(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode);
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  const byInsee = new Map();
  const records = await fetchMairiesRecords(cleanDept);

  for (const r of records) {
    const rawCodes = Array.isArray(r.code_insee_commune)
      ? r.code_insee_commune
      : String(r.code_insee_commune || "").split(/[,;|]+/);
    const codeInsee = rawCodes
      .map((c) => cleanText(c))
      .find((c) => /^\d{5}$/.test(c) && communesByCode.has(c));

    const commune = codeInsee ? communesByCode.get(codeInsee) : null;
    if (!commune) continue;

    const nom = cleanText(r.nom || `Mairie de ${commune.nom}`);
    const telephone = extractPrimaryPhone(r.telephone);
    const email =
      extractEmail(r.adresse_courriel ?? r.courriel ?? r.email ?? r.mail) ||
      null;
    const siteWeb = extractSiteWeb(r.site_internet) || null;
    const horaires = extractHoraires(r.plage_ouverture ?? r.ouverture);

    let adresse =
      formatServicePublicAddress(r.adresse) ||
      `${commune.codePostal || ""} ${commune.nom}`.trim();
    let codePostal = commune.codePostal || null;
    let latitude = typeof commune.lat === "number" ? commune.lat : null;
    let longitude = typeof commune.lon === "number" ? commune.lon : null;

    if (adresse) {
      try {
        const ban = await geocodeAndVerifyCommune({
          adresse,
          codeInsee: commune.code,
          codePostalFallback: codePostal,
        });
        adresse = ban.adresseNormalisee || adresse;
        codePostal = ban.codePostal || codePostal || null;
        if (typeof ban.latitude === "number") latitude = ban.latitude;
        if (typeof ban.longitude === "number") longitude = ban.longitude;
      } catch {
        // Conserver les données initiales
      }
    }

    const id = `mairie-${commune.code}-${slugify(nom)}`;
    const item = {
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
      osmId: null,
      statutVerification: "confirme",
      rattachement: "confirme",
      motifRattachement: "Mairie implantée dans la commune",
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
      preuves: [`Code INSEE : ${commune.code}`],
    };

    const list = byInsee.get(commune.code) || [];
    list.push(item);
    byInsee.set(commune.code, list);
  }

  // Repli minimal pour toute commune sans fiche trouvée dans l'annuaire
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
        source: {
          type: "geo_api_gouv",
          url: "https://geo.api.gouv.fr/",
        },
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

  console.log(`[${CATEGORY_LABEL}] ${byInsee.size} communes couvertes.`);
  return byInsee;
}
