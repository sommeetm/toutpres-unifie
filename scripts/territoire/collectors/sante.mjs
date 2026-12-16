import {
  cleanText,
  formatPhoneFr,
  normalizeKeyPart,
  slugify,
} from "../lib/formatters.mjs";
import { fetchWithRetry } from "../lib/io.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);
const CATEGORY_LABEL = "Santé & urgences";
const MAX_PROXIMITY_RADIUS_KM = 25;
const MAX_PROXIMITY_RESULTS = 6;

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
  return { type: "sante_proximite", sousType: "Professionnel de santé" };
}

async function fetchOsmSante(deptCode) {
  const query = `[out:json][timeout:60];area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="${deptCode}"]->.d;(nwr["amenity"~"^(pharmacy|hospital|clinic|doctors)$"](area.d);nwr["healthcare"~"^(pharmacy|hospital|clinic|centre)$"](area.d););out center tags;`;
  const body = new URLSearchParams({ data: query }).toString();

  for (const url of [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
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

export async function collectSante(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode);
  const byInsee = new Map();
  const directItems = [];

  const elements = await fetchOsmSante(cleanDept);

  for (const el of elements) {
    const tags = el.tags || {};
    const lat = typeof el.lat === "number" ? el.lat : el.center?.lat;
    const lon = typeof el.lon === "number" ? el.lon : el.center?.lon;
    if (typeof lat !== "number" || typeof lon !== "number") continue;

    // Associer à la commune la plus proche
    let nearest = null;
    let minDist = Infinity;
    for (const c of communesBase) {
      const d = haversineKm(lat, lon, c.lat, c.lon);
      if (d < minDist) {
        minDist = d;
        nearest = c;
      }
    }
    if (!nearest) continue;

    const { type, sousType } = classifySanteType(
      tags.amenity || "",
      tags.healthcare || ""
    );
    const nom = cleanText(tags.name || `${sousType} — ${nearest.nom}`);
    const rue = cleanText(
      [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" ")
    );
    const adresse = [
      rue,
      `${nearest.codePostal || ""} ${nearest.nom}`.trim(),
    ]
      .filter(Boolean)
      .join(", ");

    const telephone =
      formatPhoneFr(tags.phone || tags["contact:phone"] || "") || null;
    const siteWeb =
      cleanText(tags.website || tags["contact:website"] || "") || null;
    const horairesTexte = cleanText(tags.opening_hours || "") || null;

    const id = `sante-${nearest.code}-${slugify(`${nom}-${el.id}`)}`;
    const item = {
      id,
      idService: id,
      collecteur: "sante",
      categorie: CATEGORY_LABEL,
      categorieAffichage: CATEGORY_LABEL,
      type,
      sousType,
      nom,
      commune: nearest.nom,
      codeInsee: nearest.code,
      codePostal: nearest.codePostal || null,
      adresse,
      implantationCommuneInsee: nearest.code,
      implantationCommuneNom: nearest.nom,
      epciCode: nearest.epciCode || null,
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
    const list = byInsee.get(nearest.code) || [];
    list.push(item);
    byInsee.set(nearest.code, list);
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
