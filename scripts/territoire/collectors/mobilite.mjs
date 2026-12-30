// collectors/mobilite.mjs : Mobilité (config/env pilotés + SIRENE/OSM + lastgood + fusion tél)
import fs from "node:fs/promises";
import path from "node:path";
import {
  cleanText,
  extractEmail,
  extractHoraires,
  extractSiteWeb,
  formatPhoneFr,
  isActiveSireneRecord,
  isClosedOsmTags,
  normalizeKeyPart,
  slugify,
} from "../lib/formatters.mjs";
import { fetchWithRetry, sleep } from "../lib/io.mjs";
import { haversineKm, roundDistanceKm } from "../lib/proximite.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);
const DEFAULT_TERRITOIRE_CONFIG_PATH = "src/config/territoire.config.json";
const DEFAULT_MOBILITE_CONFIG_PATH = "src/config/mobilite.config.json";

const overpassDeadEndpoints = new Set();
let cachedRuntimeConfig = null;

async function readJsonOptional(relOrAbsPath) {
  if (!relOrAbsPath) return null;
  const fullPath = path.isAbsolute(relOrAbsPath)
    ? relOrAbsPath
    : path.join(process.cwd(), relOrAbsPath);
  try {
    const raw = await fs.readFile(fullPath, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function loadMobiliteRuntimeConfig() {
  if (cachedRuntimeConfig) return cachedRuntimeConfig;

  const territoireCfg = (await readJsonOptional(DEFAULT_TERRITOIRE_CONFIG_PATH)) || {};
  const mobiliteCfgPath =
    cleanText(process.env.TERRITOIRE_MOBILITE_CONFIG) ||
    cleanText(territoireCfg?.mobiliteConfigPath) ||
    DEFAULT_MOBILITE_CONFIG_PATH;
  const mobCfg = (await readJsonOptional(mobiliteCfgPath)) || {};

  const endpoints =
    Array.isArray(territoireCfg?.endpoints?.overpassInterpreters) &&
    territoireCfg.endpoints.overpassInterpreters.length > 0
      ? territoireCfg.endpoints.overpassInterpreters
      : territoireCfg?.endpoints?.overpassInterpreter
        ? [territoireCfg.endpoints.overpassInterpreter]
        : [];

  const sireneBaseUrl =
    cleanText(process.env.SIRENE_SEARCH_URL) ||
    cleanText(territoireCfg?.endpoints?.sireneSearch) ||
    "https://recherche-entreprises.api.gouv.fr/search";

  const nafPrefixes =
    Array.isArray(mobCfg?.nafs) && mobCfg.nafs.length > 0
      ? mobCfg.nafs.map((n) => cleanText(n).toUpperCase()).filter(Boolean)
      : [
          "45.20A",
          "45.20B",
          "47.30Z",
          "49.10Z",
          "49.31Z",
          "49.39A",
          "49.39B",
          "52.21Z",
          "71.20A",
        ];

  const allowedTypes =
    Array.isArray(mobCfg?.allowedTypes) && mobCfg.allowedTypes.length > 0
      ? mobCfg.allowedTypes.map((t) => cleanText(t)).filter(Boolean)
      : [
          "gare",
          "station_bus",
          "station_service",
          "borne_recharge",
          "garage",
          "controle_technique",
          "covoiturage",
        ];

  const cacheNs = mobCfg?.cacheNamespaces || {};
  const lastGoodRoot =
    cleanText(process.env.TERRITOIRE_LASTGOOD_DIR) ||
    cleanText(mobCfg?.lastGoodDir) ||
    path.join("data", "mobilite-lastgood");

  const envMaxPages = Number(process.env.TERRITOIRE_MOBILITE_SIRENE_MAX_PAGES);
  const sireneMaxPages =
    Number.isFinite(envMaxPages) && envMaxPages > 0
      ? envMaxPages
      : Number(mobCfg?.sirene?.maxPagesPerNaf) || 100;

  cachedRuntimeConfig = {
    endpoints,
    sireneBaseUrl,
    nafPrefixes,
    allowedTypesSet: new Set(allowedTypes),
    typeLabels: mobCfg?.typeLabels || {
      gare: "Gare / Halte ferroviaire",
      station_bus: "Gare routière / Arrêt car",
      station_service: "Station-service",
      borne_recharge: "Borne de recharge électrique",
      garage: "Garage / Réparation auto",
      controle_technique: "Contrôle technique",
      covoiturage: "Aire de covoiturage",
    },
    sireneCacheNs: cleanText(cacheNs.sirene) || "sirene-mobilite",
    osmAreaCacheNs: cleanText(cacheNs.osmArea) || "overpass-mobilite",
    osmBboxCacheNs: cleanText(cacheNs.osmBbox) || "overpass-mobilite-bbox",
    cacheMaxAgeMs: (Number(mobCfg?.cacheMaxAgeHours) || 24) * 3600 * 1000,
    sireneMaxPages,
    sirenePerPage: Number(mobCfg?.sirene?.perPage) || 25,
    sireneDelayMs: Number(mobCfg?.sirene?.workerDelayMs) || 120,
    osmTimeoutSec: Number(mobCfg?.osm?.timeoutSec) || 45,
    osmBboxPadDeg: Number(mobCfg?.osm?.bboxPaddingDeg) || 0.05,
    maxNearbyRadiusKm: Number(mobCfg?.proximity?.maxNearbyRadiusKm) || 20,
    quotasByType: mobCfg?.proximity?.quotasByType || {
      gare: 2,
      station_service: 2,
      borne_recharge: 2,
      garage: 2,
      controle_technique: 2,
      station_bus: 2,
      covoiturage: 2,
    },
    closedTextRe: new RegExp(
      mobCfg?.osm?.closedTextPattern ||
        "\\b(ferme|fermee|ferme definitivement|fermee definitivement|radie|radiee|cessation|liquidation|closed\\s+permanently|permanently\\s+closed|defunct)\\b",
      "i"
    ),
    lastGoodRoot,
    lastGoodMaxAgeDays: Number(mobCfg?.lastGood?.maxAgeDays) || 60,
    lastGoodMinRatio: Number(mobCfg?.lastGood?.minRatio) || 0.7,
    stopWords: new Set(
      Array.isArray(mobCfg?.dedupe?.stopWords)
        ? mobCfg.dedupe.stopWords.map((w) => normalizeKeyPart(w))
        : [
            "sarl",
            "sas",
            "eurl",
            "sa",
            "garage",
            "station",
            "service",
            "controle",
            "technique",
            "auto",
            "le",
            "la",
            "les",
            "de",
            "du",
            "des",
          ]
    ),
  };

  return cachedRuntimeConfig;
}

function formatErrorMessage(err) {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === "object" && "message" in err && err.message) {
    return String(err.message);
  }
  return String(err ?? "erreur inconnue");
}

function getCommuneCode(c) {
  return cleanText(
    c?.code || c?.codeInsee || c?.code_commune || c?.insee || ""
  ).toUpperCase();
}

function isUniteLegaleActive(ent) {
  if (!ent || typeof ent !== "object") return false;
  const etat = cleanText(
    ent.etat_administratif ?? ent.etat_administratif_unite_legale ?? ""
  ).toUpperCase();
  if (etat !== "A") return false;
  if (cleanText(ent.date_fermeture || ent.date_cessation || "")) return false;
  return true;
}

function isEtablissementActive(etab, ent) {
  if (!etab || typeof etab !== "object") return false;
  const etat = cleanText(
    etab.etat_administratif ?? etab.etat_administratif_etablissement ?? ""
  ).toUpperCase();
  if (etat !== "A") return false;
  if (cleanText(etab.date_fermeture || "")) return false;
  if (
    typeof isActiveSireneRecord === "function" &&
    !isActiveSireneRecord(etab, ent)
  ) {
    return false;
  }
  return true;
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

function pickRawPhone(record) {
  if (!record || typeof record !== "object") return "";
  const candidates = [
    record.telephone,
    record.tel,
    record.phone,
    record["contact:phone"],
    record.num_tel,
  ];
  for (const val of candidates) {
    if (typeof val === "string" && val.trim()) return val.trim();
    if (Array.isArray(val) && val.length > 0) {
      const first = val[0];
      if (typeof first === "string" && first.trim()) return first.trim();
      if (first?.valeur) return String(first.valeur).trim();
    }
  }
  return "";
}

function findNearestCommune(lat, lon, communesBase, maxKm = 6) {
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

function computeDeptBbox(communesBase, padDeg) {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;

  for (const c of communesBase) {
    if (typeof c.lat !== "number" || typeof c.lon !== "number") continue;
    if (c.lat < minLat) minLat = c.lat;
    if (c.lat > maxLat) maxLat = c.lat;
    if (c.lon < minLon) minLon = c.lon;
    if (c.lon > maxLon) maxLon = c.lon;
  }

  if (!Number.isFinite(minLat)) return null;
  return {
    south: minLat - padDeg,
    west: minLon - padDeg,
    north: maxLat + padDeg,
    east: maxLon + padDeg,
  };
}

function resolveCommune(
  { postcode, city, codeInsee = null, lat = null, lon = null },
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
    if (matches.length > 1) {
      if (normCity) {
        const exact = matches.find((c) => normalizeKeyPart(c.nom) === normCity);
        if (exact) return exact;
      }
      return findNearestCommune(lat, lon, matches, 15) || matches[0];
    }
  }
  if (normCity) {
    const match = communesBase.find((c) => normalizeKeyPart(c.nom) === normCity);
    if (match) return match;
  }
  return findNearestCommune(lat, lon, communesBase, 4);
}

function classifyMobiliteType({
  nom = "",
  naf = "",
  amenity = "",
  railway = "",
  shop = "",
}) {
  const normNom = normalizeKeyPart(nom);
  const normNaf = cleanText(naf).toUpperCase().replace(/\s+/g, "");
  const normAmenity = normalizeKeyPart(amenity);
  const normRailway = normalizeKeyPart(railway);
  const normShop = normalizeKeyPart(shop);

  if (
    normNaf.startsWith("49.10") ||
    ["station", "halt"].includes(normRailway) ||
    /\b(gare|halte\s+ferroviaire|ter\b|sncf)\b/.test(normNom)
  ) {
    return "gare";
  }
  if (
    normNaf.startsWith("49.31") ||
    normNaf.startsWith("49.39") ||
    normAmenity === "bus_station" ||
    /\b(gare\s+routiere|arret\s+de\s+car|station\s+de\s+bus)\b/.test(normNom)
  ) {
    return "station_bus";
  }
  if (
    ["car_pooling", "car_sharing"].includes(normAmenity) ||
    /\b(covoiturage|aire\s+de\s+covoiturage)\b/.test(normNom)
  ) {
    return "covoiturage";
  }
  if (
    normNaf.startsWith("71.20") ||
    /\b(controle\s+technique|autosur|dekra|securitest|verif\s+auto)\b/.test(normNom)
  ) {
    return "controle_technique";
  }
  if (
    normAmenity === "charging_station" ||
    /\b(borne\s+de\s+recharge|irve|superchargeur|ionity|electra)\b/.test(normNom)
  ) {
    return "borne_recharge";
  }
  if (
    normNaf.startsWith("47.30") ||
    normAmenity === "fuel" ||
    /\b(station\s+service|carburant|totalenergies|esso|avia|bp\b|shell)\b/.test(normNom)
  ) {
    return "station_service";
  }
  if (
    normNaf.startsWith("45.20") ||
    ["car_repair", "tyres"].includes(normShop) ||
    /\b(garage|mecanicien|carrosserie|pneus|norauto|midas|feu\s+vert)\b/.test(normNom)
  ) {
    return "garage";
  }
  return null;
}

function sousTypeLabel(cfg, type) {
  return cfg.typeLabels[type] || "Mobilité";
}

async function withLastGood(cfg, source, deptCode, fresh) {
  const root = path.isAbsolute(cfg.lastGoodRoot)
    ? cfg.lastGoodRoot
    : path.join(process.cwd(), cfg.lastGoodRoot);
  const file = path.join(root, `${source}-${deptCode}.json`);
  let prev = null;
  try {
    prev = JSON.parse(await fs.readFile(file, "utf8"));
  } catch {
    // premier passage
  }
  const ageDays = prev ? (Date.now() - Date.parse(prev.savedAt)) / 86400000 : Infinity;
  if (
    prev &&
    Array.isArray(prev.items) &&
    ageDays <= cfg.lastGoodMaxAgeDays &&
    fresh.length < prev.items.length * cfg.lastGoodMinRatio
  ) {
    console.warn(
      `[Mobilité repli] ${source} : ${fresh.length} frais, repli sur ${prev.items.length} du ${String(prev.savedAt || "").slice(0, 10)}`
    );
    return prev.items;
  }
  if (fresh.length > 0) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(
      file,
      JSON.stringify({ savedAt: new Date().toISOString(), items: fresh }) + "\n",
      "utf8"
    );
  }
  return fresh;
}

async function fetchSireneMobilite(cfg, deptCode, communesBase, communesByCode) {
  const items = [];
  const seenSiret = new Set();

  for (const naf of cfg.nafPrefixes) {
    for (let page = 1; page <= cfg.sireneMaxPages; page++) {
      try {
        const sep = cfg.sireneBaseUrl.includes("?") ? "&" : "?";
        const url = `${cfg.sireneBaseUrl}${sep}activite_principale=${encodeURIComponent(
          naf
        )}&departement=${encodeURIComponent(
          deptCode
        )}&etat_administratif=A&per_page=${cfg.sirenePerPage}&page=${page}`;
        const res = await fetchWithRetry(url, {
          retries: 2,
          timeoutMs: 12000,
          label: `SIRENE Mobilité (${deptCode}, ${naf}, p=${page})`,
          cacheNamespace: cfg.sireneCacheNs,
          cacheMaxAgeMs: cfg.cacheMaxAgeMs,
        });
        const json = await res.json();
        const results = Array.isArray(json?.results) ? json.results : [];
        if (results.length === 0) break;

        for (const ent of results) {
          if (!isUniteLegaleActive(ent)) continue;

          const etabs = [
            ...(ent.siege ? [ent.siege] : []),
            ...(Array.isArray(ent.matching_etablissements)
              ? ent.matching_etablissements
              : []),
          ];

          for (const etab of etabs) {
            if (!isEtablissementActive(etab, ent)) continue;
            const rawNaf = cleanText(etab?.activite_principale || ent?.activite_principale || "")
              .toUpperCase()
              .replace(/\s+/g, "");
            if (!cfg.nafPrefixes.some((p) => rawNaf.startsWith(p))) continue;

            const siret = cleanText(etab.siret || "");
            if (siret && seenSiret.has(siret)) continue;

            const enseigne =
              (Array.isArray(etab.liste_enseignes) && etab.liste_enseignes[0]) ||
              etab.enseigne_1 ||
              etab.nom_commercial ||
              "";
            const nom = cleanText(
              enseigne || ent.nom_raison_sociale || ent.nom_complet || ""
            );
            const type = classifyMobiliteType({ nom, naf: rawNaf || naf });
            if (!type || !cfg.allowedTypesSet.has(type)) continue;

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
            const communeCode = getCommuneCode(commune);

            if (siret) seenSiret.add(siret);
            const cp = cleanText(etab.code_postal) || commune.codePostal;
            const adresse =
              cleanText(etab.adresse || "") || `${cp} ${commune.nom}`.trim();
            const lat = Number(etab.latitude);
            const lon = Number(etab.longitude);
            const id = siret
              ? `sirene-mobilite-${siret}`
              : `sirene-mobilite-${communeCode}-${slugify(nom)}`;

            items.push({
              id,
              idService: siret ? `siret:${siret}` : id,
              categorie: "Mobilité",
              type,
              sousType: sousTypeLabel(cfg, type),
              nom,
              commune: commune.nom,
              codeInsee: communeCode,
              codePostal: cp,
              adresse,
              implantationCommuneInsee: communeCode,
              implantationCommuneNom: commune.nom,
              epciCode: commune.epciCode || null,
              communeStrict: true,
              distanceKm: 0,
              etatUniteLegale: "A",
              etatAdministratif: "A",
              dateFermeture: null,
              gestionnaire:
                cleanText(ent.nom_complet) || `Commune de ${commune.nom}`,
              telephone: normalizePhoneSafe(
                pickRawPhone(etab) || pickRawPhone(ent)
              ),
              email: null,
              siteWeb: null,
              latitude: Number.isFinite(lat) ? lat : commune.lat,
              longitude: Number.isFinite(lon) ? lon : commune.lon,
              siret: siret || null,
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
                  dateCollecte: COLLECT_DATE,
                },
              ],
              dateCollecte: COLLECT_DATE,
            });
          }
        }

        if (results.length < cfg.sirenePerPage) break;
        await sleep(cfg.sireneDelayMs);
      } catch (err) {
        console.warn(
          `[Mobilité SIRENE] ${naf} p.${page} : ${formatErrorMessage(err)}`
        );
        break;
      }
    }
  }

  return items;
}

async function runOverpassQuery(endpoints, query, label, cacheNamespace, cacheMaxAgeMs, timeoutSec) {
  for (const endpoint of endpoints) {
    if (overpassDeadEndpoints.has(endpoint)) continue;
    try {
      const res = await fetchWithRetry(endpoint, {
        retries: 2,
        timeoutMs: (timeoutSec + 5) * 1000,
        label,
        fetchOptions: {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          },
          body: `data=${encodeURIComponent(query)}`,
        },
        cacheNamespace,
        cacheMaxAgeMs,
      });
      const text = await res.text();
      const trimmed = text.trim();
      if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
        throw new Error(`Réponse non-JSON (${trimmed.slice(0, 40)})`);
      }
      return JSON.parse(trimmed);
    } catch (err) {
      const msg = formatErrorMessage(err);
      console.warn(`[Overpass Mobilité] ${endpoint} : ${msg}`);
      if (/\b(429|502|503|504|non-json|timeout|aborted)\b/i.test(msg)) {
        overpassDeadEndpoints.add(endpoint);
      }
    }
  }
  return null;
}

async function fetchOsmMobilite(cfg, deptCode, communesBase, communesByCode) {
  if (cfg.endpoints.length === 0) return [];
  const t = cfg.osmTimeoutSec;
  const areaQuery = `[out:json][timeout:${t}];area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="${deptCode}"]->.d;(nwr["amenity"~"^(fuel|charging_station|bus_station|car_rental|car_pooling|car_sharing)$"](area.d);nwr["railway"~"^(station|halt)$"](area.d);nwr["shop"~"^(car_repair|tyres)$"](area.d););out center tags;`;

  let json = await runOverpassQuery(
    cfg.endpoints,
    areaQuery,
    `Overpass Mobilité (${deptCode})`,
    cfg.osmAreaCacheNs,
    cfg.cacheMaxAgeMs,
    t
  );

  if (!json || !Array.isArray(json.elements) || json.elements.length === 0) {
    const bbox = computeDeptBbox(communesBase, cfg.osmBboxPadDeg);
    if (bbox) {
      const b = `${bbox.south},${bbox.west},${bbox.north},${bbox.east}`;
      const bboxQuery = `[out:json][timeout:${t}];(nwr["amenity"~"^(fuel|charging_station|bus_station|car_rental|car_pooling|car_sharing)$"](${b});nwr["railway"~"^(station|halt)$"](${b});nwr["shop"~"^(car_repair|tyres)$"](${b}););out center tags;`;
      json = await runOverpassQuery(
        cfg.endpoints,
        bboxQuery,
        `Overpass Mobilité bbox (${deptCode})`,
        cfg.osmBboxCacheNs,
        cfg.cacheMaxAgeMs,
        t
      );
    }
  }

  if (!json) return [];

  const items = [];
  for (const el of Array.isArray(json.elements) ? json.elements : []) {
    const tags = el.tags || {};
    if (isClosedOsmTags(tags)) continue;

    const noteText = normalizeKeyPart(
      [tags.note, tags.description, tags.remark].filter(Boolean).join(" ")
    );
    if (noteText && cfg.closedTextRe.test(noteText)) continue;

    const nom = cleanText(
      tags.name || tags.operator || tags.brand || tags.official_name || ""
    );
    const type = classifyMobiliteType({
      nom,
      amenity: tags.amenity || "",
      railway: tags.railway || "",
      shop: tags.shop || "",
    });
    if (!type || !cfg.allowedTypesSet.has(type)) continue;

    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    const commune = resolveCommune(
      {
        codeInsee: tags["ref:INSEE"],
        postcode: tags["addr:postcode"],
        city: tags["addr:city"],
        lat,
        lon,
      },
      communesBase,
      communesByCode
    );
    if (!commune) continue;
    const communeCode = getCommuneCode(commune);

    const cp = cleanText(tags["addr:postcode"] || "") || commune.codePostal;
    const rue = cleanText(
      [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" ")
    );
    const adresse =
      cleanText([rue, cp, commune.nom].filter(Boolean).join(", ")) ||
      `${cp} ${commune.nom}`;
    const osmId = `${el.type}/${el.id}`;
    const id = `osm-mobilite-${communeCode}-${slugify(`${nom}-${osmId}`)}`;
    const rawHours = cleanText(tags.opening_hours || "");
    const horaires = rawHours ? extractHoraires(rawHours) : [];

    items.push({
      id,
      idService: `osm:${osmId}`,
      categorie: "Mobilité",
      type,
      sousType: sousTypeLabel(cfg, type),
      nom: nom || sousTypeLabel(cfg, type),
      commune: commune.nom,
      codeInsee: communeCode,
      codePostal: cp,
      adresse,
      implantationCommuneInsee: communeCode,
      implantationCommuneNom: commune.nom,
      epciCode: commune.epciCode || null,
      communeStrict: true,
      distanceKm: 0,
      etatUniteLegale: "A",
      etatAdministratif: "A",
      dateFermeture: null,
      gestionnaire:
        cleanText(tags.operator || "") || `Commune de ${commune.nom}`,
      telephone: normalizePhoneSafe(pickRawPhone(tags)),
      email: extractEmail(tags.email || tags["contact:email"] || "") || null,
      siteWeb:
        extractSiteWeb(tags.website || tags["contact:website"] || "") || null,
      ...(horaires.length > 0 ? { horaires } : {}),
      ...(rawHours ? { horairesTexte: rawHours } : {}),
      latitude: typeof lat === "number" ? lat : commune.lat,
      longitude: typeof lon === "number" ? lon : commune.lon,
      osmId,
      source: {
        type: "openstreetmap",
        url: `https://www.openstreetmap.org/${osmId}`,
      },
      sources: [
        {
          type: "openstreetmap",
          url: `https://www.openstreetmap.org/${osmId}`,
          dateCollecte: COLLECT_DATE,
        },
      ],
      dateCollecte: COLLECT_DATE,
    });
  }

  return items;
}

function normalizeNameToken(cfg, nom) {
  const tokens = normalizeKeyPart(nom || "")
    .split(" ")
    .filter((t) => t.length >= 2 && !cfg.stopWords.has(t));
  return tokens.slice(0, 2).join("-") || normalizeKeyPart(nom || "");
}

function distMetersBetween(a, b) {
  if (
    typeof a.latitude !== "number" ||
    typeof a.longitude !== "number" ||
    typeof b.latitude !== "number" ||
    typeof b.longitude !== "number"
  ) {
    return null;
  }
  return haversineKm(a.latitude, a.longitude, b.latitude, b.longitude) * 1000;
}

function areMobiliteCompatible(cfg, a, b) {
  if (a.codeInsee !== b.codeInsee || a.type !== b.type) return false;

  const distM = distMetersBetween(a, b);
  const normA = normalizeKeyPart(a.nom || "");
  const normB = normalizeKeyPart(b.nom || "");

  // 1. Même nom exact + proximité GPS (<= 80 m)
  if (normA && normA === normB && (distM === null || distM <= 80)) {
    return true;
  }

  // 2. Même emplacement exact (<= 30 m) même si l'enseigne OSM diffère de la raison sociale SIRENE
  if (distM !== null && distM <= 30) {
    return true;
  }

  // 3. Nom proche (2 premiers tokens significatifs) + proximité GPS (<= 80 m)
  const tokA = normalizeNameToken(cfg, a.nom);
  const tokB = normalizeNameToken(cfg, b.nom);
  if (tokA && tokB && tokA === tokB && distM !== null && distM <= 80) {
    return true;
  }

  return false;
}

function mergeMobilite(base, incoming) {
  const mergedSources = [...(base.sources || [])];
  for (const s of incoming.sources || []) {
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

  return {
    ...base,
    nom:
      incoming.nom && incoming.nom.length > (base.nom || "").length
        ? incoming.nom
        : base.nom,
    telephone: base.telephone || incoming.telephone || null,
    ...(secondaryPhones.length > 0 ? { telephonesSecondaires: secondaryPhones } : {}),
    email: base.email || incoming.email || null,
    siteWeb: base.siteWeb || incoming.siteWeb || null,
    horaires:
      base.horaires?.length > 0 ? base.horaires : incoming.horaires || [],
    horairesTexte: base.horairesTexte || incoming.horairesTexte || null,
    siret: base.siret || incoming.siret || null,
    osmId: base.osmId || incoming.osmId || null,
    sources: mergedSources,
  };
}

export async function collectMobilite(deptCode, communesBase) {
  const cfg = await loadMobiliteRuntimeConfig();
  const cleanDept = cleanText(deptCode);
  const communesByCode = new Map(
    communesBase
      .map((c) => [getCommuneCode(c), c])
      .filter(([k]) => Boolean(k))
  );

  const [sireneFresh, osmFresh] = await Promise.all([
    fetchSireneMobilite(cfg, cleanDept, communesBase, communesByCode),
    fetchOsmMobilite(cfg, cleanDept, communesBase, communesByCode),
  ]);
  const sireneItems = await withLastGood(cfg, "sirene", cleanDept, sireneFresh);
  const osmItems = await withLastGood(cfg, "osm", cleanDept, osmFresh);

  const directItems = [];
  const indexByExactKey = new Map();

  for (const item of [...sireneItems, ...osmItems]) {
    const siret = cleanText(item.siret || "");
    const osmId = cleanText(item.osmId || "");
    const exactKey = siret
      ? `siret:${siret}`
      : osmId
        ? `osm:${osmId}`
        : `exact:${item.codeInsee}|${item.type}|${normalizeKeyPart(item.nom)}`;

    if (indexByExactKey.has(exactKey)) {
      const idx = indexByExactKey.get(exactKey);
      directItems[idx] = mergeMobilite(directItems[idx], item);
      continue;
    }

    const matchIdx = directItems.findIndex((existing) =>
      areMobiliteCompatible(cfg, existing, item)
    );
    if (matchIdx >= 0) {
      directItems[matchIdx] = mergeMobilite(directItems[matchIdx], item);
      indexByExactKey.set(exactKey, matchIdx);
      continue;
    }

    const idx = directItems.length;
    directItems.push(item);
    indexByExactKey.set(exactKey, idx);
  }

  const byInsee = new Map();

  for (const commune of communesBase) {
    const communeCode = getCommuneCode(commune);
    if (!communeCode) continue;

    const localItems = directItems
      .filter((item) => item.codeInsee === communeCode)
      .map((item) => ({
        ...item,
        commune: commune.nom,
        codeInsee: communeCode,
        communeStrict: true,
        distanceKm: 0,
      }));

    const countsByType = {};
    const nearbyItems = directItems
      .filter(
        (item) =>
          item.codeInsee !== communeCode &&
          typeof item.latitude === "number" &&
          typeof item.longitude === "number"
      )
      .map((item) => ({
        item,
        dist: haversineKm(
          commune.lat,
          commune.lon,
          item.latitude,
          item.longitude
        ),
      }))
      .filter(({ dist }) => Number.isFinite(dist) && dist <= cfg.maxNearbyRadiusKm)
      .sort((a, b) => a.dist - b.dist)
      .flatMap(({ item, dist }) => {
        const quota = cfg.quotasByType[item.type] ?? 1;
        if ((countsByType[item.type] || 0) >= quota) return [];
        countsByType[item.type] = (countsByType[item.type] || 0) + 1;

        const rounded = roundDistanceKm(dist);
        const sameEpci =
          Boolean(commune.epciCode) &&
          Boolean(item.epciCode) &&
          commune.epciCode === item.epciCode;
        const id = `mobilite-prox-${communeCode}-${item.id}`;
        return [
          {
            ...item,
            id,
            idService: id,
            commune: commune.nom,
            codeInsee: communeCode,
            communeStrict: false,
            distanceKm: rounded,
            rattachement: sameEpci ? "epci" : "proximite",
          },
        ];
      });

    const combined = [...localItems, ...nearbyItems];
    if (combined.length > 0) {
      byInsee.set(communeCode, combined);
    }
  }

  console.log(
    `[Mobilité] ${directItems.length} directs (SIRENE=${sireneItems.length}, OSM=${osmItems.length}), ${byInsee.size} communes couvertes.`
  );
  return byInsee;
}
