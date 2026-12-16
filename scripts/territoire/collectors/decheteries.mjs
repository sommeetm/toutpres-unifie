import {
  cleanText,
  formatPhoneFr,
  slugify,
} from "../lib/formatters.mjs";
import { fetchWithRetry } from "../lib/io.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);
const CATEGORY_LABEL = "Déchèterie";
const MAX_PROXIMITY_RADIUS_KM = 25;
const MAX_PROXIMITY_RESULTS = 4;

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

async function fetchOsmDecheteries(deptCode) {
  const query = `[out:json][timeout:60];area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="${deptCode}"]->.d;(nwr["amenity"="recycling"]["recycling_type"="centre"](area.d);nwr["amenity"="waste_disposal"](area.d););out center tags;`;
  const body = new URLSearchParams({ data: query }).toString();

  for (const url of [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
  ]) {
    try {
      const res = await fetchWithRetry(url, {
        retries: 1,
        timeoutMs: 70000,
        label: `Déchèteries OSM (${deptCode})`,
        fetchOptions: {
          method: "POST",
          body,
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
        },
        cacheNamespace: "decheteries-osm-v1",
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

export async function collectDecheteries(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode);
  const byInsee = new Map();
  const directItems = [];

  const elements = await fetchOsmDecheteries(cleanDept);

  for (const el of elements) {
    const tags = el.tags || {};
    const lat = typeof el.lat === "number" ? el.lat : el.center?.lat;
    const lon = typeof el.lon === "number" ? el.lon : el.center?.lon;
    if (typeof lat !== "number" || typeof lon !== "number") continue;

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

    const nom = cleanText(tags.name || `Déchèterie de ${nearest.nom}`);
    const rue = cleanText(
      [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" ")
    );
    const adresse = [
      rue,
      `${nearest.codePostal || ""} ${nearest.nom}`.trim(),
    ]
      .filter(Boolean)
      .join(", ");

    const id = `decheterie-${nearest.code}-${slugify(`${nom}-${el.id}`)}`;
    const item = {
      id,
      idService: id,
      collecteur: "decheteries",
      categorie: CATEGORY_LABEL,
      categorieAffichage: CATEGORY_LABEL,
      type: "decheterie",
      sousType: "Déchèterie",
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
      gestionnaire: cleanText(tags.operator || "") || nearest.epciNom || null,
      telephone:
        formatPhoneFr(tags.phone || tags["contact:phone"] || "") || null,
      email: null,
      siteWeb: cleanText(tags.website || tags["contact:website"] || "") || null,
      horaires: [],
      horairesTexte: cleanText(tags.opening_hours || "") || null,
      latitude: Number(lat.toFixed(6)),
      longitude: Number(lon.toFixed(6)),
      siret: null,
      osmId: `${el.type}/${el.id}`,
      statutVerification: "a_verifier",
      rattachement: "confirme",
      motifRattachement: "Déchèterie implantée dans la commune",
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
      const proxId = `decheterie-prox-${commune.code}-${slugify(`${d.nom}-${d.implantationCommuneInsee}`)}`;
      if (seen.has(proxId)) continue;
      seen.add(proxId);
      const sameEpci =
        Boolean(commune.epciCode) &&
        Boolean(d.epciCode) &&
        commune.epciCode === d.epciCode;
      current.push({
        ...d,
        id: proxId,
        idService: proxId,
        commune: commune.nom,
        codeInsee: commune.code,
        communeStrict: false,
        distanceKm,
        rattachement: sameEpci ? "epci" : "proximite",
        motifRattachement: `${sameEpci ? "Même intercommunalité" : "À proximité"} : ${d.implantationCommuneNom} (${distanceKm} km)`,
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
    `[${CATEGORY_LABEL}] ${directItems.length} déchèteries directes, ${byInsee.size} communes couvertes.`
  );
  return byInsee;
}
