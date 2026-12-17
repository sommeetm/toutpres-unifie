import {
  cleanText,
  formatPhoneFr,
  normalizeKeyPart,
  slugify,
} from "../lib/formatters.mjs";
import { fetchWithRetry } from "../lib/io.mjs";
import {
  haversineKm,
  resolveCommuneByCoords,
} from "../lib/commune-resolver.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);
const CATEGORY_LABEL = "Santé & urgences";
const MAX_PROXIMITY_RADIUS_KM = 25;
const MAX_PROXIMITY_RESULTS = 6;
const CONCURRENCY = 6;
const DEDUPE_DISTANCE_KM = 0.15;

const SIRENE_NAF_CODES = [
  "47.73Z", // Commerce de détail de produits pharmaceutiques en magasin spécialisé
  "86.21Z", // Activité des médecins généralistes
  "86.22A", // Activités de radiodiagnostic et de radiothérapie
  "86.22B", // Activités chirurgicales
  "86.22C", // Autres activités des médecins spécialistes
  "86.23Z", // Pratique dentaire
  "86.10Z", // Activités hospitalières
  "86.90A", // Ambulances
  "86.90D", // Activités des infirmiers et des sages-femmes
  "86.90E", // Activités des professionnels de la rééducation, de l'appareillage et des pédicures-podologues
  "86.90F", // Activités de santé humaine non classées ailleurs
];

function roundDistanceKm(dist) {
  return Number.isFinite(dist) ? Math.round(dist * 10) / 10 : null;
}

function classifySanteFromOsm(amenity, healthcare) {
  const a = normalizeKeyPart(amenity);
  const h = normalizeKeyPart(healthcare);
  if (a === "pharmacy" || h === "pharmacy") {
    return { type: "pharmacie", sousType: "Pharmacie" };
  }
  if (a === "hospital" || h === "hospital") {
    return { type: "hopital", sousType: "Hôpital / Clinique" };
  }
  if (h === "centre" || h === "clinic" || a === "clinic") {
    return { type: "maison_de_sante", sousType: "Centre / Maison de santé" };
  }
  if (a === "doctors" || h === "doctor") {
    return { type: "medecin", sousType: "Médecin / Cabinet médical" };
  }
  if (a === "dentist" || h === "dentist") {
    return { type: "dentaire", sousType: "Chirurgien-dentiste" };
  }
  return { type: "sante_proximite", sousType: "Professionnel de santé" };
}

function classifySanteFromNaf(nafCode, nom = "") {
  const code = cleanText(nafCode || "").toUpperCase();
  const n = normalizeKeyPart(nom);

  if (code === "47.73Z" || /\bpharmacie\b/.test(n)) {
    return { type: "pharmacie", sousType: "Pharmacie" };
  }
  if (code === "86.10Z" || /\b(hopital|clinique|centre hospitalier)\b/.test(n)) {
    return { type: "hopital", sousType: "Hôpital / Clinique" };
  }
  if (/\b(maison de sante|centre de sante|maison medicale|pole de sante)\b/.test(n)) {
    return { type: "maison_de_sante", sousType: "Centre / Maison de santé" };
  }
  if (code === "86.21Z" || code === "86.22A" || code === "86.22B" || code === "86.22C") {
    return { type: "medecin", sousType: "Médecin / Cabinet médical" };
  }
  if (code === "86.23Z" || /\bdentaire|dentiste\b/.test(n)) {
    return { type: "dentaire", sousType: "Chirurgien-dentiste" };
  }
  return { type: "sante_proximite", sousType: "Professionnel de santé" };
}

function normalizeNameForDedupe(rawName) {
  return normalizeKeyPart(rawName || "")
    .replace(
      /\b(pharmacie|maison de sante|centre de sante|maison medicale|cabinet medical|docteur|dr|medecin|chirurgien dentiste|dentiste|selarl|scp|scm|le|la|les|de|du|des|d|l)\b/g,
      " "
    )
    .replace(/\s+/g, " ")
    .trim();
}

function isSameHealthPlace(a, b) {
  if (a.implantationCommuneInsee !== b.implantationCommuneInsee) return false;

  const na = normalizeNameForDedupe(a.nom);
  const nb = normalizeNameForDedupe(b.nom);
  const sameCoreName =
    Boolean(na && nb) && (na === nb || na.includes(nb) || nb.includes(na));

  const hasCoords =
    typeof a.latitude === "number" &&
    typeof a.longitude === "number" &&
    typeof b.latitude === "number" &&
    typeof b.longitude === "number";

  const dist = hasCoords
    ? haversineKm(a.latitude, a.longitude, b.latitude, b.longitude)
    : Infinity;

  if (sameCoreName && dist <= 0.5) return true;
  if (dist <= DEDUPE_DISTANCE_KM && a.type === b.type) return true;
  return false;
}

async function fetchOsmSante(deptCode) {
  const query = `[out:json][timeout:60];area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="${deptCode}"]->.d;(nwr["amenity"~"^(pharmacy|hospital|clinic|doctors|dentist)$"](area.d);nwr["healthcare"~"^(pharmacy|hospital|clinic|centre|doctor|dentist|physiotherapist|midwife|nurse|psychotherapist)$"](area.d););out center tags;`;
  const body = new URLSearchParams({ data: query }).toString();

  for (const url of [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
  ]) {
    try {
      const res = await fetchWithRetry(url, {
        retries: 1,
        timeoutMs: 70000,
        label: `Santé OSM (${deptCode})`,
        fetchOptions: {
          method: "POST",
          body,
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
        },
        cacheNamespace: "sante-osm-v1",
        cacheMaxAgeMs: 24 * 3600 * 1000,
      });
      const json = await res.json();
      if (Array.isArray(json.elements)) return json.elements;
    } catch {
      // Essayer le miroir suivant
    }
  }
  return [];
}

async function fetchSireneSante(deptCode) {
  const items = [];
  const perPage = 25;
  const nafParam = SIRENE_NAF_CODES.join(",");

  for (let page = 1; page <= 40; page += 1) {
    const url = `https://recherche-entreprises.api.gouv.fr/search?departement=${encodeURIComponent(
      deptCode
    )}&activite_principale=${encodeURIComponent(
      nafParam
    )}&etat_administratif=A&page=${page}&per_page=${perPage}`;

    try {
      const res = await fetchWithRetry(url, {
        retries: 2,
        timeoutMs: 12000,
        label: `Santé SIRENE (${deptCode}, page=${page})`,
        cacheNamespace: "sante-sirene-v1",
        cacheMaxAgeMs: 24 * 3600 * 1000,
      });
      const json = await res.json();
      const results = Array.isArray(json.results) ? json.results : [];
      if (results.length === 0) break;

      for (const unite of results) {
        const siege = unite.siege || {};
        const matchingList =
          Array.isArray(unite.matching_etablissements) &&
          unite.matching_etablissements.length > 0
            ? unite.matching_etablissements
            : [siege];

        for (const etab of matchingList) {
          const deptEtab = cleanText(etab.departement || siege.departement || "");
          if (deptEtab && deptEtab !== deptCode) continue;

          const nom = cleanText(
            etab.nom_commercial ||
              etab.enseigne ||
              unite.nom_complet ||
              unite.nom_raison_sociale ||
              ""
          );
          if (!nom) continue;

          const naf = cleanText(
            etab.activite_principale || unite.activite_principale || ""
          );
          const codeInsee = cleanText(etab.commune || siege.commune || "");
          const codePostal = cleanText(
            etab.code_postal || siege.code_postal || ""
          );
          const adresse = cleanText(etab.adresse || siege.adresse || "");
          const latRaw = Number(etab.latitude ?? siege.latitude);
          const lonRaw = Number(etab.longitude ?? siege.longitude);

          items.push({
            nom,
            naf,
            codeInsee,
            codePostal,
            adresse,
            latitude: Number.isFinite(latRaw) ? latRaw : null,
            longitude: Number.isFinite(lonRaw) ? lonRaw : null,
            siret: cleanText(etab.siret || siege.siret || "") || null,
          });
        }
      }

      const totalPages = Number(json.total_pages || 1);
      if (page >= totalPages) break;
    } catch {
      break;
    }
  }

  return items;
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

export async function collectSante(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode);
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  const coordCache = new Map();

  const [osmElements, sireneRows] = await Promise.all([
    fetchOsmSante(cleanDept),
    fetchSireneSante(cleanDept),
  ]);

  // 1. Entrées officielles (SIRENE / Recherche d'entreprises)
  const sireneItems = [];
  for (let i = 0; i < sireneRows.length; i += 1) {
    const row = sireneRows[i];
    let commune =
      (row.codeInsee && communesByCode.get(row.codeInsee)) || null;

    if (
      !commune &&
      typeof row.latitude === "number" &&
      typeof row.longitude === "number"
    ) {
      commune = await resolveCommuneByCoords(
        row.latitude,
        row.longitude,
        communesBase,
        coordCache
      );
    }
    if (!commune) continue;

    const { type, sousType } = classifySanteFromNaf(row.naf, row.nom);
    const lat =
      typeof row.latitude === "number"
        ? Number(row.latitude.toFixed(6))
        : typeof commune.lat === "number"
          ? commune.lat
          : null;
    const lon =
      typeof row.longitude === "number"
        ? Number(row.longitude.toFixed(6))
        : typeof commune.lon === "number"
          ? commune.lon
          : null;

    const adresse =
      row.adresse || `${commune.codePostal || ""} ${commune.nom}`.trim();
    const id = `sante-sirene-${commune.code}-${slugify(`${row.nom}-${row.siret || i}`)}`;

    sireneItems.push({
      id,
      idService: id,
      collecteur: "sante",
      categorie: CATEGORY_LABEL,
      categorieAffichage: CATEGORY_LABEL,
      type,
      sousType,
      nom: row.nom,
      commune: commune.nom,
      codeInsee: commune.code,
      codePostal: row.codePostal || commune.codePostal || null,
      adresse,
      implantationCommuneInsee: commune.code,
      implantationCommuneNom: commune.nom,
      epciCode: commune.epciCode || null,
      communeStrict: true,
      distanceKm: 0,
      gestionnaire: null,
      telephone: null,
      email: null,
      siteWeb: null,
      horaires: [],
      horairesTexte: null,
      latitude: lat,
      longitude: lon,
      siret: row.siret,
      osmId: null,
      statutVerification: "confirme",
      rattachement: "confirme",
      motifRattachement: `Établissement de santé actif (${row.naf || "SIRENE"}) implanté dans la commune`,
      source: {
        type: "sirene",
        url: "https://recherche-entreprises.api.gouv.fr/",
      },
      sources: [
        {
          type: "sirene",
          url: "https://recherche-entreprises.api.gouv.fr/",
          dateCollecte: COLLECT_DATE,
        },
      ],
      dateCollecte: COLLECT_DATE,
      preuves: [
        `Source : API Recherche d'entreprises / SIRENE${row.naf ? ` (NAF ${row.naf})` : ""}`,
        ...(row.siret ? [`SIRET : ${row.siret}`] : []),
      ],
    });
  }

  // 2. Entrées OpenStreetMap résolues par coordonnées
  const resolvedOsm = await mapWithConcurrency(
    osmElements,
    CONCURRENCY,
    async (el) => {
      const tags = el.tags || {};
      const lat = typeof el.lat === "number" ? el.lat : el.center?.lat;
      const lon = typeof el.lon === "number" ? el.lon : el.center?.lon;
      if (typeof lat !== "number" || typeof lon !== "number") return null;

      const commune = await resolveCommuneByCoords(
        lat,
        lon,
        communesBase,
        coordCache
      );
      if (!commune) return null;

      return { el, tags, lat, lon, commune };
    }
  );

  const mergedDirect = [...sireneItems];

  for (const entry of resolvedOsm) {
    if (!entry) continue;
    const { el, tags, lat, lon, commune } = entry;
    const { type, sousType } = classifySanteFromOsm(
      tags.amenity || "",
      tags.healthcare || ""
    );
    const nom = cleanText(tags.name || `${sousType} — ${commune.nom}`);
    const rue = cleanText(
      [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" ")
    );
    const adresse = [rue, `${commune.codePostal || ""} ${commune.nom}`.trim()]
      .filter(Boolean)
      .join(", ");

    const telephone =
      formatPhoneFr(tags.phone || tags["contact:phone"] || "") || null;
    const siteWeb =
      cleanText(tags.website || tags["contact:website"] || "") || null;
    const horairesTexte = cleanText(tags.opening_hours || "") || null;
    const osmUrl = `https://www.openstreetmap.org/${el.type}/${el.id}`;

    const candidate = {
      id: `sante-osm-${commune.code}-${slugify(`${nom}-${el.id}`)}`,
      idService: `sante-osm-${commune.code}-${slugify(`${nom}-${el.id}`)}`,
      collecteur: "sante",
      categorie: CATEGORY_LABEL,
      categorieAffichage: CATEGORY_LABEL,
      type,
      sousType,
      nom,
      commune: commune.nom,
      codeInsee: commune.code,
      codePostal: commune.codePostal || null,
      adresse,
      implantationCommuneInsee: commune.code,
      implantationCommuneNom: commune.nom,
      epciCode: commune.epciCode || null,
      communeStrict: true,
      distanceKm: 0,
      gestionnaire: null,
      telephone,
      email: null,
      siteWeb,
      horaires: [],
      horairesTexte,
      latitude: Number(lat.toFixed(6)),
      longitude: Number(lon.toFixed(6)),
      siret: null,
      osmId: `${el.type}/${el.id}`,
      statutVerification: "a_verifier",
      rattachement: "confirme",
      motifRattachement: "Lieu de santé implanté dans la commune",
      source: {
        type: "openstreetmap",
        url: osmUrl,
      },
      sources: [
        {
          type: "openstreetmap",
          url: osmUrl,
          dateCollecte: COLLECT_DATE,
        },
      ],
      dateCollecte: COLLECT_DATE,
      preuves: [`Source : OpenStreetMap (${el.type}/${el.id})`],
    };

    const existing = mergedDirect.find((item) => isSameHealthPlace(item, candidate));
    if (existing) {
      existing.telephone ||= candidate.telephone;
      existing.siteWeb ||= candidate.siteWeb;
      existing.horairesTexte ||= candidate.horairesTexte;
      existing.osmId ||= candidate.osmId;
      if (
        (typeof existing.latitude !== "number" ||
          typeof existing.longitude !== "number") &&
        typeof candidate.latitude === "number" &&
        typeof candidate.longitude === "number"
      ) {
        existing.latitude = candidate.latitude;
        existing.longitude = candidate.longitude;
      }
      if (!existing.sources.some((s) => s.type === "openstreetmap")) {
        existing.sources.push({
          type: "openstreetmap",
          url: osmUrl,
          dateCollecte: COLLECT_DATE,
        });
      }
      existing.preuves = [
        ...(existing.preuves || []),
        `Complété par OpenStreetMap (${el.type}/${el.id})`,
      ];
    } else {
      mergedDirect.push(candidate);
    }
  }

  // 3. Indexation directe par commune
  const byInsee = new Map();
  for (const item of mergedDirect) {
    const list = byInsee.get(item.implantationCommuneInsee) || [];
    list.push(item);
    byInsee.set(item.implantationCommuneInsee, list);
  }

  // 4. Rattachement de proximité (<= 25 km, max 6)
  for (const commune of communesBase) {
    const current = byInsee.get(commune.code) || [];
    const seen = new Set(current.map((x) => x.idService));

    const nearby = mergedDirect
      .filter((d) => d.implantationCommuneInsee !== commune.code)
      .map((d) => ({
        d,
        dist: haversineKm(commune.lat, commune.lon, d.latitude, d.longitude),
      }))
      .filter((x) => Number.isFinite(x.dist) && x.dist <= MAX_PROXIMITY_RADIUS_KM)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, MAX_PROXIMITY_RESULTS);

    for (const { d, dist } of nearby) {
      const distanceKm = roundDistanceKm(dist);
      const proxId = `sante-prox-${commune.code}-${slugify(
        `${d.nom}-${d.implantationCommuneInsee}`
      )}`;
      if (seen.has(proxId)) continue;
      seen.add(proxId);
      current.push({
        ...d,
        id: proxId,
        idService: proxId,
        commune: commune.nom,
        codeInsee: commune.code,
        communeStrict: false,
        distanceKm,
        rattachement: "proximite",
        motifRattachement: `À proximité : ${d.implantationCommuneNom} (${distanceKm} km)`,
        preuves: [
          ...(d.preuves || []),
          `Rattachement de proximité : ${d.implantationCommuneNom} (${distanceKm} km)`,
        ],
      });
    }

    if (current.length > 0) {
      byInsee.set(commune.code, current);
    }
  }

  console.log(
    `[${CATEGORY_LABEL}] ${mergedDirect.length} lieux directs (${sireneItems.length} SIRENE, ${resolvedOsm.filter(Boolean).length} OSM), ${byInsee.size} communes couvertes.`
  );
  return byInsee;
}
