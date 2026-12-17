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

function roundDistanceKm(dist) {
  return Number.isFinite(dist) ? Math.round(dist * 10) / 10 : null;
}

function classifySanteType(amenity, healthcare) {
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
      // Essayer l'instance suivante
    }
  }
  return [];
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
  const byInsee = new Map();
  const directItems = [];
  const coordCache = new Map();

  const elements = await fetchOsmSante(cleanDept);

  const resolved = await mapWithConcurrency(elements, CONCURRENCY, async (el) => {
    const tags = el.tags || {};
    const lat = typeof el.lat === "number" ? el.lat : el.center?.lat;
    const lon = typeof el.lon === "number" ? el.lon : el.center?.lon;
    if (typeof lat !== "number" || typeof lon !== "number") return null;

    const commune = await resolveCommuneByCoords(lat, lon, communesBase, coordCache);
    if (!commune) return null;

    return { el, tags, lat, lon, commune };
  });

  for (const entry of resolved) {
    if (!entry) continue;
    const { el, tags, lat, lon, commune } = entry;

    const { type, sousType } = classifySanteType(
      tags.amenity || "",
      tags.healthcare || ""
    );
    const nom = cleanText(tags.name || `${sousType} — ${commune.nom}`);
    const rue = cleanText(
      [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" ")
    );
    const adresse = [
      rue,
      `${commune.codePostal || ""} ${commune.nom}`.trim(),
    ]
      .filter(Boolean)
      .join(", ");

    const telephone =
      formatPhoneFr(tags.phone || tags["contact:phone"] || "") || null;
    const siteWeb =
      cleanText(tags.website || tags["contact:website"] || "") || null;
    const horairesTexte = cleanText(tags.opening_hours || "") || null;

    const id = `sante-${commune.code}-${slugify(`${nom}-${el.id}`)}`;
    const item = {
      id,
      idService: id,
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
        url: `https://www.openstreetmap.org/${el.type}/${el.id}`,
      },
      sources: [
        {
          type: "openstreetmap",
          url: `https://www.openstreetmap.org/${el.type}/${el.id}`,
          dateCollecte: COLLECT_DATE,
        },
      ],
      dateCollecte: COLLECT_DATE,
      preuves: [`Source : OpenStreetMap (${el.type}/${el.id})`],
    };

    directItems.push(item);
    const list = byInsee.get(commune.code) || [];
    list.push(item);
    byInsee.set(commune.code, list);
  }

  // Compléter les communes sans offre directe par proximité (<= 25 km)
  for (const commune of communesBase) {
    const current = byInsee.get(commune.code) || [];
    const seen = new Set(current.map((x) => x.idService));

    const nearby = directItems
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
      const proxId = `sante-prox-${commune.code}-${slugify(`${d.nom}-${d.implantationCommuneInsee}`)}`;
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
          ...d.preuves,
          `Rattachement de proximité : ${d.implantationCommuneNom} (${distanceKm} km)`,
        ],
      });
    }

    if (current.length > 0) {
      byInsee.set(commune.code, current);
    }
  }

  console.log(
    `[${CATEGORY_LABEL}] ${directItems.length} lieux directs, ${byInsee.size} communes couvertes.`
  );
  return byInsee;
}
