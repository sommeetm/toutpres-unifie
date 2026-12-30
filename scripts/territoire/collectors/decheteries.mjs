// collectors/decheteries.mjs : Déchèteries (OpenStreetMap + cache local + fusion ADEME SINOE + enrichissement ciblé)
import fs from "node:fs/promises";
import path from "node:path";
import {
  cleanText,
  extractEmail,
  extractHoraires,
  extractSiteWeb,
  formatPhoneFr,
  normalizeKeyPart,
  slugify,
} from "../lib/formatters.mjs";
import { fetchWithRetry, sleep } from "../lib/io.mjs";
import { haversineKm } from "../lib/commune-resolver.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);
const CATEGORY_LABEL = "Déchèterie";
const CACHE_DIR =
  cleanText(process.env.TERRITOIRE_CACHE_DIR || "") ||
  path.join(process.cwd(), ".cache", "territoire");
const OSM_ENRICH_TTL_MS = 30 * 24 * 3600 * 1000;
const OSM_ENRICH_MAX_QUERIES = 40;
const MAX_PROXIMITY_RADIUS_KM = 30;
const MAX_PROXIMITY_RESULTS = 4;
const CONCURRENCY = 6;
const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const overpassDeadEndpoints = new Set();

function getCommuneCode(c) {
  return cleanText(
    c?.code || c?.codeInsee || c?.code_commune || c?.insee || ""
  ).toUpperCase();
}

function formatErrorMessage(err) {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === "object" && "message" in err && err.message) {
    return String(err.message);
  }
  return String(err ?? "erreur inconnue");
}

function roundDistanceKm(dist) {
  return Number.isFinite(dist) ? Math.round(dist * 10) / 10 : null;
}

function findNearestCommuneLocal(lat, lon, communesBase, maxKm = 6) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  let best = null;
  let bestDist = Infinity;
  for (const c of communesBase) {
    if (typeof c.lat !== "number" || typeof c.lon !== "number") continue;
    const dist = haversineKm(lat, lon, c.lat, c.lon);
    if (dist < bestDist) {
      bestDist = dist;
      best = c;
    }
  }
  return bestDist <= maxKm ? best : null;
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

function pickRawPhone(tags) {
  if (!tags || typeof tags !== "object") return "";
  return (
    tags.phone ||
    tags["contact:phone"] ||
    tags.telephone ||
    tags.tel ||
    ""
  );
}

function normalizeNameForDedupe(rawName) {
  return normalizeKeyPart(rawName || "")
    .replace(
      /\b(decheterie|centre de recyclage|dechetterie|le|la|les|de|du|des|d|l)\b/g,
      " "
    )
    .replace(/\s+/g, " ")
    .trim();
}

function isSameDecheterie(a, b) {
  if (a.implantationCommuneInsee !== b.implantationCommuneInsee) return false;
  const dist = haversineKm(a.latitude, a.longitude, b.latitude, b.longitude);
  if (dist <= 0.15) return true;
  const na = normalizeNameForDedupe(a.nom);
  const nb = normalizeNameForDedupe(b.nom);
  return Boolean(na && nb) && na === nb && dist <= 0.5;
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

function getDecheteriesCachePath(deptCode) {
  return path.join(
    CACHE_DIR,
    `decheteries-osm-${String(deptCode || "").toLowerCase()}.json`
  );
}

async function readDecheteriesCache(deptCode) {
  try {
    const raw = await fs.readFile(getDecheteriesCachePath(deptCode), "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeDecheteriesCache(deptCode, elements) {
  try {
    await fs.mkdir(CACHE_DIR, { recursive: true });
    await fs.writeFile(
      getDecheteriesCachePath(deptCode),
      JSON.stringify(elements, null, 2),
      "utf8"
    );
  } catch {
    // Cache optionnel
  }
}

async function fetchOverpassWithFallback(query, label, options = {}) {
  const body = new URLSearchParams({ data: query }).toString();

  for (const endpoint of OVERPASS_ENDPOINTS) {
    if (overpassDeadEndpoints.has(endpoint)) continue;
    try {
      const res = await fetchWithRetry(endpoint, {
        retries: options.retries ?? 0,
        timeoutMs: options.timeoutMs ?? 20000,
        label,
        fetchOptions: {
          method: "POST",
          body,
          headers: {
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          },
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

async function readSinoeFallback(deptCode, communesBase) {
  const cleanDept = String(deptCode || "").toLowerCase();
  const cacheDirs = Array.from(
    new Set([
      CACHE_DIR,
      path.join(process.cwd(), ".cache", "territoire"),
      path.join(process.cwd(), "data", "cache"),
    ])
  );
  const candidates = cacheDirs.map((dir) =>
    path.join(dir, `decheteries-${cleanDept}-raw.json`)
  );

  let rows = [];
  for (const filePath of candidates) {
    try {
      const raw = await fs.readFile(filePath, "utf8");
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.decheteries) && parsed.decheteries.length > 0) {
        rows = parsed.decheteries;
        console.log(
          `[${CATEGORY_LABEL}] ADEME SINOE chargé depuis ${path.basename(filePath)} (${rows.length} sites).`
        );
        break;
      }
    } catch {
      // Essayer le fichier suivant
    }
  }

  if (rows.length === 0) return [];

  const byInsee = new Map(
    communesBase
      .map((c) => [getCommuneCode(c), c])
      .filter(([k]) => Boolean(k))
  );
  const items = [];

  for (const r of rows) {
    const insee = cleanText(r.code_insee || "").toUpperCase();
    const commune = byInsee.get(insee);
    const communeCode = commune ? getCommuneCode(commune) : insee;
    const lat = Number(r.latitude);
    const lon = Number(r.longitude);
    const validCoords =
      Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      lat !== 0 &&
      lon !== 0;

    const finalLat = validCoords ? lat : commune?.lat;
    const finalLon = validCoords ? lon : commune?.lon;
    if (
      typeof finalLat !== "number" ||
      !Number.isFinite(finalLat) ||
      typeof finalLon !== "number" ||
      !Number.isFinite(finalLon)
    ) {
      continue;
    }

    const communeNom = cleanText(r.ville || commune?.nom || "");
    const communeCp = cleanText(r.code_postal || commune?.codePostal || "");
    const nom = cleanText(r.nom || `Déchèterie de ${communeNom}`);
    const rue = cleanText([r.adresse_1, r.adresse_2].filter(Boolean).join(" "));
    const adresse = [rue, `${communeCp} ${communeNom}`.trim()]
      .filter(Boolean)
      .join(", ");
    const cService = cleanText(r.c_service || slugify(`${nom}-${communeCode}`));
    const id = `decheterie-sinoe-${communeCode || cleanDept}-${slugify(cService)}`;

    items.push({
      id,
      idService: id,
      collecteur: "decheteries",
      categorie: CATEGORY_LABEL,
      categorieAffichage: CATEGORY_LABEL,
      type: "decheterie",
      sousType: "Déchèterie",
      nom,
      commune: commune?.nom || communeNom,
      codeInsee: communeCode,
      codePostal: communeCp || null,
      adresse,
      implantationCommuneInsee: communeCode,
      implantationCommuneNom: commune?.nom || communeNom,
      epciCode: commune?.epciCode || null,
      communeStrict: true,
      distanceKm: 0,
      gestionnaire: cleanText(r.acteur_nom || "") || commune?.epciNom || null,
      telephone: normalizePhoneSafe(r.telephone || ""),
      email: null,
      siteWeb: null,
      horaires: [],
      horairesTexte: null,
      latitude: Number(finalLat.toFixed(6)),
      longitude: Number(finalLon.toFixed(6)),
      siret: null,
      statutVerification: "confirme",
      rattachement: "confirme",
      motifRattachement: "Déchèterie officielle ADEME SINOE",
      source: {
        type: "ademe_sinoe",
        url: "https://data.ademe.fr/datasets/sinoe-(r)-annuaire-des-decheteries-dma",
      },
      sources: [
        {
          type: "ademe_sinoe",
          url: "https://data.ademe.fr/datasets/sinoe-(r)-annuaire-des-decheteries-dma",
          dateCollecte: COLLECT_DATE,
        },
      ],
      dateCollecte: COLLECT_DATE,
      preuves: [`Source : ADEME SINOE (${cService})`],
    });
  }

  return items;
}

async function fetchOsmDecheteries(deptCode) {
  const deptUpper = cleanText(deptCode).toUpperCase();
  const query = `[out:json][timeout:60];area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="${deptUpper}"]->.d;(nwr["amenity"="recycling"]["recycling_type"="centre"](area.d);nwr["amenity"="waste_disposal"](area.d););out center tags;`;

  const json = await fetchOverpassWithFallback(
    query,
    `Déchèteries OSM (${deptUpper})`,
    {
      retries: 1,
      timeoutMs: 70000,
      cacheNamespace: "decheteries-osm-v1",
      cacheMaxAgeMs: 24 * 3600 * 1000,
    }
  );

  if (Array.isArray(json?.elements) && json.elements.length > 0) {
    await writeDecheteriesCache(deptUpper, json.elements);
    return json.elements;
  }

  const cached = await readDecheteriesCache(deptUpper);
  if (cached.length > 0) {
    console.warn(
      `[${CATEGORY_LABEL}] Overpass indisponible -> repli sur cache local (${cached.length} éléments).`
    );
    return cached;
  }

  return [];
}

async function enrichMissingDecheteriesFromOverpass(directItems, deptCode) {
  if (overpassDeadEndpoints.size >= OVERPASS_ENDPOINTS.length) {
    return;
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

  if (candidates.length === 0) return;

  const cachePath = path.join(
    CACHE_DIR,
    `decheteries-enrich-${String(deptCode || "").toLowerCase()}.json`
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
    const target = normalizeNameForDedupe(item.nom || "");
    const key = `${item.implantationCommuneInsee}|${target}|${item.latitude.toFixed(3)},${item.longitude.toFixed(3)}`;
    const cached = cache[key];
    let tags = cached && now - cached.ts < OSM_ENRICH_TTL_MS ? cached.tags : null;

    if (
      !tags &&
      queriesDone < OSM_ENRICH_MAX_QUERIES &&
      consecutiveFailures < 3 &&
      overpassDeadEndpoints.size < OVERPASS_ENDPOINTS.length
    ) {
      queriesDone += 1;
      const query = `[out:json][timeout:15];(nwr(around:300,${item.latitude},${item.longitude})["amenity"~"recycling|waste_disposal"];nwr(around:300,${item.latitude},${item.longitude})["name"];);out center tags;`;
      const json = await fetchOverpassWithFallback(
        query,
        `Déchèteries Enrich (${item.nom})`,
        {
          retries: 0,
          timeoutMs: 12000,
        }
      );

      if (json) {
        consecutiveFailures = 0;
        const elements = Array.isArray(json?.elements) ? json.elements : [];
        const best = elements.find((el) => {
          const candName = normalizeNameForDedupe(
            el?.tags?.name || el?.tags?.official_name || ""
          );
          if (
            el?.tags?.amenity === "recycling" &&
            el?.tags?.recycling_type === "centre"
          ) {
            return true;
          }
          if (!candName || !target) return false;
          return candName.includes(target) || target.includes(candName);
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
    if (!item.email) {
      item.email =
        extractEmail(tags.email || tags["contact:email"] || "") || null;
    }
  }

  await fs.mkdir(CACHE_DIR, { recursive: true });
  await fs.writeFile(cachePath, JSON.stringify(cache), "utf8");

  if (enrichedPhones > 0 || enrichedHours > 0) {
    console.log(
      `[${CATEGORY_LABEL} Enrich] +${enrichedPhones} tél., +${enrichedHours} horaires (${queriesDone} requêtes).`
    );
  }
}

export async function collectDecheteries(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode).toUpperCase();
  const byInsee = new Map();
  const directItems = [];

  const elements = await fetchOsmDecheteries(cleanDept);

  const resolved = await mapWithConcurrency(elements, CONCURRENCY, async (el) => {
    const tags = el.tags || {};
    const lat = typeof el.lat === "number" ? el.lat : el.center?.lat;
    const lon = typeof el.lon === "number" ? el.lon : el.center?.lon;
    if (typeof lat !== "number" || typeof lon !== "number") return null;

    const commune = findNearestCommuneLocal(lat, lon, communesBase, 6);
    if (!commune) return null;

    return { el, tags, lat, lon, commune };
  });

  for (const entry of resolved) {
    if (!entry) continue;
    const { el, tags, lat, lon, commune } = entry;
    const communeCode = getCommuneCode(commune);
    if (!communeCode) continue;

    const nom = cleanText(tags.name || `Déchèterie de ${commune.nom}`);
    const rue = cleanText(
      [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" ")
    );
    const adresse = [
      rue,
      `${commune.codePostal || ""} ${commune.nom}`.trim(),
    ]
      .filter(Boolean)
      .join(", ");

    const rawHours = cleanText(tags.opening_hours || "");
    const horaires = rawHours ? extractHoraires(rawHours) : [];
    const telephone = normalizePhoneSafe(pickRawPhone(tags));
    const siteWeb =
      extractSiteWeb(tags.website || tags["contact:website"] || "") || null;
    const email =
      extractEmail(tags.email || tags["contact:email"] || "") || null;

    const id = `decheterie-${communeCode}-${slugify(`${nom}-${el.id}`)}`;
    const candidate = {
      id,
      idService: id,
      collecteur: "decheteries",
      categorie: CATEGORY_LABEL,
      categorieAffichage: CATEGORY_LABEL,
      type: "decheterie",
      sousType: "Déchèterie",
      nom,
      commune: commune.nom,
      codeInsee: communeCode,
      codePostal: commune.codePostal || null,
      adresse,
      implantationCommuneInsee: communeCode,
      implantationCommuneNom: commune.nom,
      epciCode: commune.epciCode || null,
      communeStrict: true,
      distanceKm: 0,
      gestionnaire: cleanText(tags.operator || "") || commune.epciNom || null,
      telephone,
      email,
      siteWeb,
      horaires,
      horairesTexte: rawHours || null,
      latitude: Number(lat.toFixed(6)),
      longitude: Number(lon.toFixed(6)),
      siret: null,
      osmId: `${el.type}/${el.id}`,
      statutVerification: "confirme",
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

    const existing = directItems.find((item) => isSameDecheterie(item, candidate));
    if (existing) {
      existing.telephone ||= candidate.telephone;
      existing.email ||= candidate.email;
      existing.siteWeb ||= candidate.siteWeb;
      if (!existing.horaires?.length && candidate.horaires?.length) {
        existing.horaires = candidate.horaires;
      }
      existing.horairesTexte ||= candidate.horairesTexte;
      existing.gestionnaire ||= candidate.gestionnaire;
      if (candidate.nom.length > existing.nom.length) {
        existing.nom = candidate.nom;
      }
      existing.preuves = [
        ...(existing.preuves || []),
        `Fusionné avec OpenStreetMap (${el.type}/${el.id})`,
      ];
      continue;
    }

    directItems.push(candidate);
  }

  // Compléter / fusionner systématiquement avec ADEME SINOE (meilleurs téléphones)
  const sinoeItems = await readSinoeFallback(cleanDept, communesBase);
  for (const item of sinoeItems) {
    const existing = directItems.find((d) => isSameDecheterie(d, item));
    if (existing) {
      existing.telephone ||= item.telephone;
      existing.gestionnaire ||= item.gestionnaire;
      if (
        (!existing.adresse || existing.adresse.length < (item.adresse || "").length) &&
        item.adresse
      ) {
        existing.adresse = item.adresse;
      }
      if (Array.isArray(item.sources)) {
        for (const s of item.sources) {
          if (!existing.sources.some((x) => x.type === s.type && x.url === s.url)) {
            existing.sources.push(s);
          }
        }
      }
      existing.preuves = [
        ...(existing.preuves || []),
        ...(item.preuves || []),
      ];
      continue;
    }
    directItems.push(item);
  }

  await enrichMissingDecheteriesFromOverpass(directItems, cleanDept);

  for (const item of directItems) {
    const list = byInsee.get(item.implantationCommuneInsee) || [];
    list.push(item);
    byInsee.set(item.implantationCommuneInsee, list);
  }

  for (const commune of communesBase) {
    const communeCode = getCommuneCode(commune);
    if (!communeCode) continue;

    const current = byInsee.get(communeCode) || [];
    const seen = new Set(current.map((x) => x.idService));

    const nearby = directItems
      .filter((d) => d.implantationCommuneInsee !== communeCode)
      .map((d) => {
        const dist = haversineKm(
          commune.lat,
          commune.lon,
          d.latitude,
          d.longitude
        );
        const sameEpci =
          Boolean(commune.epciCode) &&
          Boolean(d.epciCode) &&
          commune.epciCode === d.epciCode;
        return { d, dist, sameEpci };
      })
      .filter(
        (x) =>
          Number.isFinite(x.dist) &&
          (x.dist <= MAX_PROXIMITY_RADIUS_KM || x.sameEpci)
      )
      .sort((a, b) => {
        if (a.sameEpci !== b.sameEpci) return a.sameEpci ? -1 : 1;
        return a.dist - b.dist;
      })
      .slice(0, MAX_PROXIMITY_RESULTS);

    for (const { d, dist, sameEpci } of nearby) {
      const distanceKm = roundDistanceKm(dist);
      const proxId = `decheterie-prox-${communeCode}-${slugify(`${d.nom}-${d.implantationCommuneInsee}`)}`;
      if (seen.has(proxId)) continue;
      seen.add(proxId);
      current.push({
        ...d,
        id: proxId,
        idService: proxId,
        commune: commune.nom,
        codeInsee: communeCode,
        communeStrict: false,
        distanceKm,
        rattachement: sameEpci ? "epci" : "proximite",
        motifRattachement: `${sameEpci ? "Même intercommunalité" : "À proximité"} : ${d.implantationCommuneNom} (${distanceKm} km)`,
        preuves: [
          ...(d.preuves || []),
          `Rattachement de proximité : ${d.implantationCommuneNom} (${distanceKm} km)`,
        ],
      });
    }

    if (current.length > 0) {
      byInsee.set(communeCode, current);
    }
  }

  console.log(
    `[${CATEGORY_LABEL}] ${directItems.length} déchèteries directes, ${byInsee.size} communes couvertes.`
  );
  return byInsee;
}
