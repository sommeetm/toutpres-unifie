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
const CATEGORY_LABEL = "La Poste";
const MAX_PROXIMITY_RADIUS_KM = 20;
const MAX_PROXIMITY_RESULTS = 5;
const CONCURRENCY = 6;

const LAPOSTE_API_BASE =
  "https://datanova.laposte.fr/data-fair/api/v1/datasets/laposte-poincont2/lines";

function roundDistanceKm(dist) {
  return Number.isFinite(dist) ? Math.round(dist * 10) / 10 : null;
}

function classifyLaPosteType(rawType = "", rawName = "") {
  const t = normalizeKeyPart(`${rawType} ${rawName}`);
  if (/\bagence\s+postale\s+communale|\bapc\b/.test(t)) {
    return { type: "agence_postale", sousType: "Agence postale communale" };
  }
  if (/\brelais\s+poste|\bcommercant|\bpoint\s+poste/.test(t)) {
    return { type: "relais_poste", sousType: "Relais Poste" };
  }
  if (/\bbureau\s+de\s+poste|\bcentre\s+courrier/.test(t)) {
    return { type: "bureau_de_poste", sousType: "Bureau de poste" };
  }
  return { type: "point_postal", sousType: "Point de contact postal" };
}

function extractHorairesLaPoste(record) {
  const lines = [];
  const days = [
    ["Lundi", record.lundi],
    ["Mardi", record.mardi],
    ["Mercredi", record.mercredi],
    ["Jeudi", record.jeudi],
    ["Vendredi", record.vendredi],
    ["Samedi", record.samedi],
    ["Dimanche", record.dimanche],
  ];

  for (const [label, val] of days) {
    const cleaned = cleanText(val || "");
    if (cleaned) {
      lines.push(`${label} : ${cleaned}`);
    }
  }

  return lines;
}

async function fetchLaPosteOpenData(deptCode) {
  const items = [];
  const size = 100;
  let after = null;

  for (let page = 0; page < 20; page += 1) {
    const qs = new URLSearchParams({
      size: String(size),
      q_fields: "code_postal",
      q: `${deptCode}*`,
    });
    if (after) qs.set("after", after);

    const url = `${LAPOSTE_API_BASE}?${qs.toString()}`;
    const res = await fetchWithRetry(url, {
      retries: 2,
      timeoutMs: 15000,
      label: `La Poste OpenData (${deptCode}, page=${page + 1})`,
      cacheNamespace: "laposte-opendata-v1",
      cacheMaxAgeMs: 24 * 3600 * 1000,
    });

    const json = await res.json();
    const results = Array.isArray(json.results) ? json.results : [];
    if (results.length === 0) break;

    for (const r of results) {
      const cp = cleanText(r.code_postal || "");
      if (!cp.startsWith(deptCode)) continue;

      const latRaw = Number(r.latitude ?? r.lat);
      const lonRaw = Number(r.longitude ?? r.lon);
      let lat = Number.isFinite(latRaw) ? latRaw : null;
      let lon = Number.isFinite(lonRaw) ? lonRaw : null;

      if ((lat === null || lon === null) && typeof r.coordonnees_gps === "string") {
        const parts = r.coordonnees_gps.split(",").map((v) => Number(v.trim()));
        if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
          lat = parts[0];
          lon = parts[1];
        }
      }

      const nom = cleanText(
        r.libelle_du_site || r.nom || r.caracteristique_du_site || ""
      );
      if (!nom) continue;

      const { type, sousType } = classifyLaPosteType(
        r.caracteristique_du_site || r.type_de_site || "",
        nom
      );

      const adresse = cleanText(
        [r.adresse, `${cp} ${r.localite || ""}`.trim()].filter(Boolean).join(", ")
      );

      const telephone =
        formatPhoneFr(r.numero_de_telephone || r.telephone || "") || null;
      const horaires = extractHorairesLaPoste(r);

      items.push({
        nom,
        type,
        sousType,
        codeInsee: cleanText(r.code_insee || "") || null,
        codePostal: cp || null,
        ville: cleanText(r.localite || "") || null,
        adresse,
        telephone,
        horaires,
        horairesTexte: horaires.length > 0 ? horaires.join(" · ") : null,
        latitude: lat,
        longitude: lon,
        identifiant: cleanText(r.identifiant || "") || null,
        source: "laposte_opendata",
        sourceUrl: "https://datanova.laposte.fr/datasets/laposte-poincont2",
      });
    }

    if (!json.next) break;
    try {
      const nextUrl = new URL(json.next);
      after = nextUrl.searchParams.get("after");
      if (!after) break;
    } catch {
      break;
    }
  }

  return items;
}

async function fetchOsmLaPosteFallback(deptCode) {
  const query = `[out:json][timeout:60];area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="${deptCode}"]->.d;(nwr["amenity"="post_office"](area.d););out center tags;`;
  const body = new URLSearchParams({ data: query }).toString();

  for (const url of [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
  ]) {
    try {
      const res = await fetchWithRetry(url, {
        retries: 1,
        timeoutMs: 65000,
        label: `La Poste OSM (${deptCode})`,
        fetchOptions: {
          method: "POST",
          body,
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
        },
        cacheNamespace: "laposte-osm-v1",
        cacheMaxAgeMs: 24 * 3600 * 1000,
      });
      const json = await res.json();
      if (!Array.isArray(json.elements)) continue;

      return json.elements.flatMap((el) => {
        const t = el.tags || {};
        const lat = typeof el.lat === "number" ? el.lat : el.center?.lat;
        const lon = typeof el.lon === "number" ? el.lon : el.center?.lon;
        if (typeof lat !== "number" || typeof lon !== "number") return [];

        const nom = cleanText(t.name || "Bureau de poste");
        const { type, sousType } = classifyLaPosteType(t.post_office || "", nom);
        const rue = cleanText(
          [t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" ")
        );

        return [
          {
            nom,
            type,
            sousType,
            codeInsee: null,
            codePostal: cleanText(t["addr:postcode"] || "") || null,
            ville: cleanText(t["addr:city"] || "") || null,
            adresse: rue,
            telephone: formatPhoneFr(t.phone || t["contact:phone"] || "") || null,
            horaires: [],
            horairesTexte: cleanText(t.opening_hours || "") || null,
            latitude: lat,
            longitude: lon,
            identifiant: `${el.type}/${el.id}`,
            source: "openstreetmap",
            sourceUrl: `https://www.openstreetmap.org/${el.type}/${el.id}`,
          },
        ];
      });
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

export async function collectLaPoste(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode);
  const communesByCode = new Map(communesBase.map((c) => [c.code, c]));
  const coordCache = new Map();

  let rawItems = [];
  try {
    rawItems = await fetchLaPosteOpenData(cleanDept);
  } catch (err) {
    console.warn(
      `[${CATEGORY_LABEL}] Open Data La Poste indisponible (${cleanDept}) : ${err.message}`
    );
  }

  if (rawItems.length === 0) {
    rawItems = await fetchOsmLaPosteFallback(cleanDept);
  }

  const resolved = await mapWithConcurrency(
    rawItems,
    CONCURRENCY,
    async (row) => {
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

      if (!commune) return null;
      return { row, commune };
    }
  );

  const directItems = [];
  const seenKeys = new Set();

  for (let i = 0; i < resolved.length; i += 1) {
    const entry = resolved[i];
    if (!entry) continue;
    const { row, commune } = entry;

    const dedupeKey = `${commune.code}|${normalizeKeyPart(row.nom)}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const cp = row.codePostal || commune.codePostal || null;
    const adresse =
      row.adresse || `${cp || ""} ${commune.nom}`.trim();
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

    const id = `laposte-${commune.code}-${slugify(`${row.nom}-${row.identifiant || i}`)}`;
    directItems.push({
      id,
      idService: id,
      collecteur: "laposte",
      categorie: CATEGORY_LABEL,
      categorieAffichage: CATEGORY_LABEL,
      type: row.type,
      sousType: row.sousType,
      nom: row.nom,
      commune: commune.nom,
      codeInsee: commune.code,
      codePostal: cp,
      adresse,
      implantationCommuneInsee: commune.code,
      implantationCommuneNom: commune.nom,
      epciCode: commune.epciCode || null,
      communeStrict: true,
      distanceKm: 0,
      gestionnaire: "La Poste",
      telephone: row.telephone,
      email: null,
      siteWeb: "https://www.laposte.fr/",
      horaires: row.horaires,
      horairesTexte: row.horairesTexte,
      latitude: lat,
      longitude: lon,
      siret: null,
      osmId: row.source === "openstreetmap" ? row.identifiant : null,
      statutVerification:
        row.source === "laposte_opendata" ? "confirme" : "a_verifier",
      rattachement: "confirme",
      motifRattachement: "Point de contact postal implanté dans la commune",
      source: {
        type: row.source,
        url: row.sourceUrl,
      },
      sources: [
        {
          type: row.source,
          url: row.sourceUrl,
          dateCollecte: COLLECT_DATE,
        },
      ],
      dateCollecte: COLLECT_DATE,
      preuves: [
        row.source === "laposte_opendata"
          ? "Source : Open Data La Poste (points de contact du réseau postal)"
          : `Source : OpenStreetMap (${row.identifiant})`,
      ],
    });
  }

  const byInsee = new Map();
  for (const item of directItems) {
    const list = byInsee.get(item.implantationCommuneInsee) || [];
    list.push(item);
    byInsee.set(item.implantationCommuneInsee, list);
  }

  // Compléter les communes par proximité (<= 20 km, max 5)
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
      const proxId = `laposte-prox-${commune.code}-${slugify(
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
    `[${CATEGORY_LABEL}] ${directItems.length} points postaux directs, ${byInsee.size} communes couvertes.`
  );
  return byInsee;
}
