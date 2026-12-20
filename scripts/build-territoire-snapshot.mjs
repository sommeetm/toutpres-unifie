import {
  enrichItemAddressWithBan,
  hasStreetAddress,
} from "./territoire/lib/ban.mjs";

import fs from "node:fs/promises";
import path from "node:path";

const ROOT_DIR = process.cwd();
const CACHE_DIR = path.join(ROOT_DIR, ".cache", "territoire");
const CONFIG_CANDIDATES = [
  path.join(ROOT_DIR, "src", "config", "territoire.config.json"),
  path.join(ROOT_DIR, "config", "territoire.config.json"),
];

const BAN_REVERSE_URL = "https://api-adresse.data.gouv.fr/reverse/";
const BAN_SEARCH_URL = "https://api-adresse.data.gouv.fr/search/";

async function loadConfig() {
  for (const candidate of CONFIG_CANDIDATES) {
    try {
      const raw = await fs.readFile(candidate, "utf8");
      return JSON.parse(raw);
    } catch (err) {
      if (err?.code !== "ENOENT") throw err;
    }
  }
  throw new Error(`Configuration introuvable : ${CONFIG_CANDIDATES.join(" ou ")}`);
}

function parseCliArgs(argv) {
  let checkInsee = "";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--check" && argv[i + 1]) {
      checkInsee = String(argv[++i]).trim().toUpperCase();
    } else if (arg.startsWith("--check=")) {
      checkInsee = arg.slice("--check=".length).trim().toUpperCase();
    }
  }
  return { checkInsee };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeDeptCode(code) {
  return String(code || "").trim().toUpperCase();
}

function normalizeText(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function compactObject(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== null && v !== "") {
      out[k] = v;
    }
  }
  return out;
}

function isSourceEnabled(cfg, sourceKey) {
  if (sourceKey === "ban") {
    if (process.env.SKIP_BAN === "1") return false;
    if (cfg?.sources?.ban?.enabled === false) return false;
    return true;
  }
  return Boolean(cfg?.sources?.[sourceKey]?.enabled);
}

function formatErrorDetail(err) {
  if (!err) return "erreur inconnue";
  const parts = [err.name, err.message];
  const cause = err.cause;
  if (cause && typeof cause === "object") {
    if (cause.code) parts.push(`code=${cause.code}`);
    if (cause.message && cause.message !== err.message) parts.push(cause.message);
  }
  return parts.filter(Boolean).join(" · ");
}

function parseJsonIfArrayString(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith("[")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function formatServicePublicAddress(rawAddress) {
  const list = parseJsonIfArrayString(rawAddress);
  if (!list || list.length === 0) {
    return typeof rawAddress === "string" ? rawAddress.trim() : "";
  }
  const first = list[0] || {};
  return [
    first.numero_voie,
    first.type_voie,
    first.nom_voie,
    first.complement1,
    first.complement2,
    first.code_postal,
    first.nom_commune,
  ]
    .map((v) => String(v || "").trim())
    .filter(Boolean)
    .join(" ");
}

function formatServicePublicPhone(rawPhone) {
  const list = parseJsonIfArrayString(rawPhone);
  if (!list || list.length === 0) {
    return typeof rawPhone === "string" && !rawPhone.trim().startsWith("[")
      ? rawPhone.trim()
      : null;
  }
  const first = list.find((entry) => entry && entry.valeur) || list[0];
  const val = String(first?.valeur || "").trim();
  return val || null;
}

function formatServicePublicWebsite(rawSite) {
  const list = parseJsonIfArrayString(rawSite);
  if (!list || list.length === 0) {
    return typeof rawSite === "string" && !rawSite.trim().startsWith("[")
      ? rawSite.trim()
      : null;
  }
  const first = list.find((entry) => entry && entry.valeur) || list[0];
  const val = String(first?.valeur || "").trim();
  return val || null;
}

function hasStreetAddress(address, communeNom = "") {
  const norm = normalizeText(address);
  if (!norm) return false;
  const withoutCp = norm.replace(/\b\d{5}\b/g, " ").trim();
  const normCommune = normalizeText(communeNom);
  const withoutCommune = normCommune
    ? withoutCp.replace(new RegExp(`\\b${normCommune}\\b`, "g"), " ").trim()
    : withoutCp;
  if (!withoutCommune) return false;
  return /\b(rue|avenue|av|boulevard|bd|bvd|route|rte|place|pl|chemin|chem|impasse|imp|allee|all|quai|qu|square|sq|cours|passage|clos|sentier|voie|lotissement|za|zi|parc)\b/.test(
    withoutCommune
  );
}

function hasValidCoords(lat, lon) {
  return (
    typeof lat === "number" &&
    typeof lon === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    (lat !== 0 || lon !== 0)
  );
}

function getItemCompletenessScore(item) {
  let score = 0;
  if (hasStreetAddress(item.adresse, item.commune)) score += 5;
  else if (item.adresse) score += 1;
  if (item.telephone) score += 3;
  if (item.siteWeb) score += 2;
  if (item.horairesTexte) score += 2;
  if (hasValidCoords(item.lat, item.lon)) score += 2;
  return score;
}

async function resolveDepartments(cfg) {
  if (process.env.DEPARTEMENTS && process.env.DEPARTEMENTS.trim()) {
    return process.env.DEPARTEMENTS.split(",")
      .map(normalizeDeptCode)
      .filter(Boolean);
  }
  const enabled = cfg?.departments?.enabled;
  return Array.isArray(enabled) ? enabled.map(normalizeDeptCode).filter(Boolean) : [];
}

async function fetchJsonWithRetry(url, init, timeoutMs, retries) {
  let lastErr;
  const headers = {
    Accept: "application/json",
    "User-Agent": "toutpres-unifie-snapshot/1.0 (contact@sanaterra.studio)",
    ...(init?.headers || {}),
  };

  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...init, headers, signal: ctrl.signal });
      if (res.status === 429 || res.status >= 500) {
        throw new Error(`HTTP ${res.status}`);
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} sur ${url}`);
      }
      const text = await res.text();
      try {
        return JSON.parse(text);
      } catch {
        throw new Error(`Réponse non-JSON sur ${url} (${text.slice(0, 80).replace(/\s+/g, " ")})`);
      }
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await sleep(800 * 2 ** attempt + Math.floor(Math.random() * 400));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

async function readLocalCacheJson(candidates) {
  for (const filePath of candidates) {
    try {
      const raw = await fs.readFile(filePath, "utf8");
      return JSON.parse(raw);
    } catch {
      // essayer le candidat suivant
    }
  }
  return null;
}

async function shouldSkipDept(deptDir, cfg) {
  const skipDays = Math.max(
    0,
    Number(process.env.SKIP_EXISTING_DAYS ?? cfg.limits.defaultSkipExistingDays) || 0
  );
  if (skipDays <= 0) return false;
  try {
    const raw = await fs.readFile(path.join(deptDir, cfg.paths.indexFile), "utf8");
    const parsed = JSON.parse(raw);
    const ts = Date.parse(parsed?.updatedAt || "");
    if (!Number.isFinite(ts)) return false;
    return (Date.now() - ts) / (1000 * 60 * 60 * 24) < skipDays;
  } catch {
    return false;
  }
}

async function fetchCommunesDept(deptCode, cfg) {
  const url =
    `${cfg.endpoints.geoApiBase}/departements/${encodeURIComponent(deptCode)}/communes?` +
    new URLSearchParams({
      fields: "code,nom,codesPostaux,centre,epci",
      format: "json",
    }).toString();
  const rows = await fetchJsonWithRetry(
    url,
    {},
    cfg.limits.requestTimeoutMs,
    cfg.limits.maxRetries
  );
  const inseeRe = new RegExp(cfg.departments.inseePattern);
  return (Array.isArray(rows) ? rows : [])
    .map((c) => ({
      insee: String(c.code || "").trim(),
      nom: String(c.nom || "").trim(),
      codePostal: Array.isArray(c.codesPostaux) ? String(c.codesPostaux[0] || "") : "",
      epciCode: c.epci?.code ? String(c.epci.code) : undefined,
      lat: Number(c.centre?.coordinates?.[1] ?? 0),
      lon: Number(c.centre?.coordinates?.[0] ?? 0),
    }))
    .filter((c) => inseeRe.test(c.insee) && c.nom);
}

function extractInsee(raw, fallbackInsee, pattern) {
  const m = String(raw || "").match(new RegExp(pattern, "i"));
  return m ? m[0].toUpperCase() : fallbackInsee;
}

async function fetchServicePublicDept(deptCode, filterExpr, category, sourceLabel, cfg, onlyInsee = "") {
  const items = [];
  const limit = cfg.limits.servicePublicPageLimit;
  const maxOffset = cfg.limits.servicePublicMaxOffset;
  let offset = 0;

  while (true) {
    const scopeExpr = onlyInsee
      ? `code_insee_commune="${onlyInsee}"`
      : `startswith(code_insee_commune, "${deptCode}")`;
    const where = `${scopeExpr} AND (${filterExpr})`;
    const url =
      `${cfg.endpoints.servicePublicRecords}?` +
      new URLSearchParams({
        where,
        limit: String(limit),
        offset: String(offset),
      }).toString();

    const json = await fetchJsonWithRetry(
      url,
      {},
      cfg.limits.requestTimeoutMs,
      cfg.limits.maxRetries
    );
    const rows = Array.isArray(json?.results) ? json.results : [];
    if (rows.length === 0) break;

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const nom = String(r.nom || "").trim();
      if (!nom) continue;
      const codeInsee = extractInsee(r.code_insee_commune, "", cfg.departments.inseeExtractPattern);
      const lat = typeof r.latitude === "number" ? r.latitude : r.geopoint?.lat ?? null;
      const lon = typeof r.longitude === "number" ? r.longitude : r.geopoint?.lon ?? null;

      items.push(
        compactObject({
          id: `sp-${category}-${r.id || `${offset}-${i}`}`,
          category,
          nom,
          adresse: formatServicePublicAddress(r.adresse),
          commune: String(r.nom_commune || "").trim(),
          codeInsee,
          telephone: formatServicePublicPhone(r.telephone),
          siteWeb: formatServicePublicWebsite(r.site_internet),
          lat: typeof lat === "number" && Number.isFinite(lat) ? lat : null,
          lon: typeof lon === "number" && Number.isFinite(lon) ? lon : null,
          sourceLabel,
        })
      );
    }

    offset += rows.length;
    if (rows.length < limit || offset >= maxOffset) break;
  }

  return items;
}

function splitCommunesIntoTiles(communes, maxPerTile) {
  const valid = communes.filter(
    (c) => Number.isFinite(c.lat) && Number.isFinite(c.lon) && (c.lat !== 0 || c.lon !== 0)
  );
  if (valid.length <= maxPerTile) return [valid];

  const sorted = [...valid].sort((a, b) => a.lat - b.lat || a.lon - b.lon);
  const tiles = [];
  for (let i = 0; i < sorted.length; i += maxPerTile) {
    tiles.push(sorted.slice(i, i + maxPerTile));
  }
  return tiles;
}

function computeBbox(communes, pad) {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const c of communes) {
    if (c.lat < minLat) minLat = c.lat;
    if (c.lat > maxLat) maxLat = c.lat;
    if (c.lon < minLon) minLon = c.lon;
    if (c.lon > maxLon) maxLon = c.lon;
  }
  return `${(minLat - pad).toFixed(4)},${(minLon - pad).toFixed(4)},${(maxLat + pad).toFixed(4)},${(maxLon + pad).toFixed(4)}`;
}

function nearestCommuneInsee(lat, lon, communes) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  let best = null;
  let bestD2 = Infinity;
  for (const c of communes) {
    const dLat = c.lat - lat;
    const dLon = c.lon - lon;
    const d2 = dLat * dLat + dLon * dLon;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = c.insee;
    }
  }
  return best;
}

function getOverpassEndpoints(cfg) {
  const list = Array.isArray(cfg?.endpoints?.overpassInterpreters)
    ? cfg.endpoints.overpassInterpreters
    : [];
  const single = cfg?.endpoints?.overpassInterpreter ? [cfg.endpoints.overpassInterpreter] : [];
  return Array.from(new Set([...list, ...single].filter(Boolean)));
}

function createOverpassState(cfg) {
  const streakLimit = Math.max(1, Number(cfg?.limits?.overpassDeadMirrorStreak ?? 3) || 3);
  return {
    streakLimit,
    failStreaks: new Map(),
    disabledMirrors: new Set(),
    loggedDisabled: new Set(),
  };
}

async function fetchOverpassTileWithFallback(endpoints, query, cfg, state) {
  const deadStreakLimit = state?.streakLimit ?? 3;
  const fallbackRetries = Math.max(0, Number(cfg?.limits?.overpassFallbackRetries ?? 0) || 0);
  const primaryRetries = Math.max(0, Number(cfg?.limits?.overpassRetries ?? 1) || 1);
  const timeoutMs = Math.min(Number(cfg?.limits?.overpassTimeoutMs ?? 35000) || 35000, 35000);
  const failures = [];

  for (let i = 0; i < endpoints.length; i++) {
    const endpoint = endpoints[i];
    if (state?.disabledMirrors.has(endpoint)) continue;

    const retries = i === 0 ? primaryRetries : fallbackRetries;
    try {
      const json = await fetchJsonWithRetry(
        endpoint,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "application/json",
          },
          body: `data=${encodeURIComponent(query)}`,
        },
        timeoutMs,
        retries
      );
      state?.failStreaks.set(endpoint, 0);
      return json;
    } catch (err) {
      const detail = formatErrorDetail(err);
      failures.push(`${new URL(endpoint).host}: ${detail}`);
      const nextStreak = (state?.failStreaks.get(endpoint) || 0) + 1;
      state?.failStreaks.set(endpoint, nextStreak);
      if (state && nextStreak >= deadStreakLimit) {
        state.disabledMirrors.add(endpoint);
        if (!state.loggedDisabled.has(endpoint)) {
          state.loggedDisabled.add(endpoint);
          console.warn(`[territoire] Miroir Overpass désactivé après ${nextStreak} échecs : ${endpoint}`);
        }
      }
    }
  }

  throw new Error(failures.length ? failures.join(" | ") : "Aucun miroir Overpass disponible");
}

async function fetchOverpassDept(communes, selectors, category, sourceLabel, cfg, state = null) {
  const tiles = splitCommunesIntoTiles(communes, cfg.limits.overpassTileMaxCommunes);
  if (tiles.length === 0) return [];
  const endpoints = getOverpassEndpoints(cfg);
  if (endpoints.length === 0) return [];

  const activeState = state || createOverpassState(cfg);
  if (activeState.disabledMirrors.size >= endpoints.length) {
    return [];
  }

  const byInsee = new Map(communes.map((c) => [c.insee, c]));
  const items = [];

  for (const tile of tiles) {
    if (activeState.disabledMirrors.size >= endpoints.length) {
      console.warn(`[territoire] Overpass ${category} : tous les miroirs sont hors service, abandon.`);
      break;
    }

    const bbox = computeBbox(tile, cfg.limits.overpassBboxPaddingDeg);
    const timeoutSec = Math.max(10, Math.round(Math.min(cfg.limits.overpassTimeoutMs, 35000) / 1000) - 5);
    const query = `[out:json][timeout:${timeoutSec}];(${selectors
      .map((sel) => `${sel}(${bbox});`)
      .join("")});out center tags;`;

    try {
      const json = await fetchOverpassTileWithFallback(endpoints, query, cfg, activeState);

      const els = Array.isArray(json?.elements) ? json.elements : [];
      for (const el of els) {
        const t = el?.tags || {};
        const nom = String(t.name || t.official_name || "").trim();
        if (!nom) continue;
        const lat = Number(el.lat ?? el.center?.lat);
        const lon = Number(el.lon ?? el.center?.lon);
        const refInsee = t["ref:INSEE"] ? String(t["ref:INSEE"]).trim().toUpperCase() : "";
        const codeInsee =
          (byInsee.has(refInsee) ? refInsee : null) ||
          nearestCommuneInsee(lat, lon, communes);
        if (!codeInsee || !byInsee.has(codeInsee)) continue;

        const addr = [t["addr:housenumber"], t["addr:street"], t["addr:postcode"], t["addr:city"]]
          .filter(Boolean)
          .join(" ");

        items.push(
          compactObject({
            id: `osm-${category}-${el.type}-${el.id}`,
            category,
            sousType: t["healthcare:speciality"] || t.healthcare || t.tourism || t.amenity,
            nom,
            adresse: addr,
            commune: t["addr:city"] || byInsee.get(codeInsee).nom,
            codeInsee,
            telephone: t.phone || t["contact:phone"] || null,
            siteWeb: t.website || t["contact:website"] || null,
            horairesTexte: t.opening_hours || null,
            lat: Number.isFinite(lat) ? lat : null,
            lon: Number.isFinite(lon) ? lon : null,
            sourceLabel,
            sourceUrl: `${cfg.endpoints.osmBase}/${el.type}/${el.id}`,
          })
        );
      }
    } catch (err) {
      console.warn(`[territoire] Overpass ${category} tuile ignorée: ${err.message}`);
    }
    await sleep(cfg.limits.overpassTileDelayMs);
  }

  return items;
}

async function fetchSireneByNafsForCommune(commune, allowedInsee, nafs, category, cfg) {
  if (!commune.codePostal || !Array.isArray(nafs) || nafs.length === 0) return [];
  const out = [];

  for (const naf of nafs) {
    const url =
      `${cfg.endpoints.sireneSearch}?` +
      new URLSearchParams({
        activite_principale: naf,
        code_postal: commune.codePostal,
        etat_administratif: "A",
        per_page: String(cfg.limits.maxSirenePerNafPerCommune),
      }).toString();

    try {
      const json = await fetchJsonWithRetry(
        url,
        {},
        cfg.limits.requestTimeoutMs,
        cfg.limits.sireneRetries
      );
      const results = Array.isArray(json?.results) ? json.results : [];
      for (const ent of results) {
        const etab = ent?.siege;
        if (!etab) continue;
        const codeInsee = String(etab.commune || "").trim().toUpperCase();
        if (codeInsee && !allowedInsee.has(codeInsee)) continue;
        const nom = String(ent.nom_complet || ent.nom_raison_sociale || "").trim();
        if (!nom) continue;
        const lat = Number(etab.latitude);
        const lon = Number(etab.longitude);

        out.push(
          compactObject({
            id: `sirene-${category}-${etab.siret || ent.siren}-${naf}`,
            category,
            sousType: `NAF ${naf}`,
            nom,
            adresse: String(etab.adresse || "").trim(),
            commune: String(etab.libelle_commune || commune.nom).trim(),
            codeInsee: codeInsee || commune.insee,
            lat: Number.isFinite(lat) ? lat : null,
            lon: Number.isFinite(lon) ? lon : null,
            sourceLabel: "SIRENE",
            sourceUrl: etab.siret
              ? `${cfg.endpoints.annuaireEntreprisesBase}/${etab.siret}`
              : undefined,
          })
        );
      }
    } catch {
      // ignorer l'erreur d'un NAF isolé
    }
  }

  return out;
}

async function fetchLaposteCommune(commune, cfg) {
  const src = cfg.sources?.laposte;
  if (!cfg.endpoints?.laposteRecords) return [];
  const field = src?.queryField || "code_postal";
  const value = field === "code_postal" ? commune.codePostal : commune.insee;
  if (!value) return [];

  const url =
    `${cfg.endpoints.laposteRecords}?` +
    new URLSearchParams({
      where: `${field}="${value}"`,
      limit: String(cfg.limits.servicePublicPageLimit),
    }).toString();

  const json = await fetchJsonWithRetry(url, {}, cfg.limits.requestTimeoutMs, cfg.limits.maxRetries);
  const rows = Array.isArray(json?.results) ? json.results : [];
  return rows
    .map((r, i) => {
      const nom = String(r.nom || r.libelle_du_site || r.nom_du_site || "").trim();
      if (!nom) return null;
      return compactObject({
        id: `laposte-${r.identifiant || r.identifiant_du_site || r.id || i}`,
        category: "poste",
        sousType: r.caracteristique_du_site || r.type_de_site || undefined,
        nom,
        adresse: String(r.adresse || r.adresse_1 || "").trim(),
        commune: String(r.commune || commune.nom).trim(),
        codeInsee: commune.insee,
        lat: typeof r.latitude === "number" ? r.latitude : null,
        lon: typeof r.longitude === "number" ? r.longitude : null,
        sourceLabel: src?.label || "La Poste",
      });
    })
    .filter(Boolean);
}

async function readLaposteLocalFallback(deptCode, communes) {
  const dept = normalizeDeptCode(deptCode).toLowerCase();
  const parsed = await readLocalCacheJson([
    path.join(CACHE_DIR, `laposte-${dept}-raw.json`),
    path.join(CACHE_DIR, `laposte-${dept}.json`),
  ]);
  const rows = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.points_poste)
      ? parsed.points_poste
      : [];
  const byInsee = new Map(communes.map((c) => [c.insee, c]));
  return rows
    .map((r, i) => {
      const insee = String(r.code_insee || r.codeInsee || "").trim();
      const commune = byInsee.get(insee);
      if (!commune) return null;
      const nom = String(r.nom || r.libelle_du_site || "").trim();
      if (!nom) return null;
      return compactObject({
        id: `laposte-cache-${insee}-${i}`,
        category: "poste",
        sousType: r.type_point || r.type_de_site || undefined,
        nom,
        adresse: String(r.adresse || r.adresse_1 || "").trim(),
        commune: commune.nom,
        codeInsee: commune.insee,
        sourceLabel: "La Poste (cache)",
      });
    })
    .filter(Boolean);
}

async function fetchSinoeCommune(commune, cfg) {
  const src = cfg.sources?.sinoe;
  const datasetId = src?.datasetId;
  if (!cfg.endpoints?.ademeDataFair || !datasetId) return [];
  const url =
    `${cfg.endpoints.ademeDataFair}/${encodeURIComponent(datasetId)}/lines?` +
    new URLSearchParams({
      size: String(cfg.limits.servicePublicPageLimit),
      q: commune.nom,
    }).toString();

  const json = await fetchJsonWithRetry(url, {}, cfg.limits.requestTimeoutMs, cfg.limits.maxRetries);
  const rows = Array.isArray(json?.results) ? json.results : [];
  return rows
    .map((r, i) => {
      const nom = String(r.Nom || r.nom || r.Libelle || "").trim();
      if (!nom) return null;
      return compactObject({
        id: `sinoe-${r._id || r.id || i}`,
        category: "decheterie",
        nom,
        adresse: String(r.Adresse || r.adresse || "").trim(),
        commune: commune.nom,
        codeInsee: commune.insee,
        sourceLabel: src?.label || "SINOE ADEME",
      });
    })
    .filter(Boolean);
}

async function readSinoeLocalFallback(deptCode, communes) {
  const dept = normalizeDeptCode(deptCode).toLowerCase();
  const parsed = await readLocalCacheJson([
    path.join(CACHE_DIR, `decheteries-${dept}-raw.json`),
    ...(dept === "80" ? [path.join(CACHE_DIR, "decheteries-somme-raw.json")] : []),
  ]);
  const rows = Array.isArray(parsed?.decheteries) ? parsed.decheteries : [];
  const byInsee = new Map(communes.map((c) => [c.insee, c]));
  return rows
    .map((r, i) => {
      const insee = String(r.code_insee || "").trim();
      const commune = byInsee.get(insee);
      if (!commune) return null;
      const nom = String(r.nom || `Déchèterie de ${commune.nom}`).trim();
      return compactObject({
        id: `sinoe-cache-${insee}-${i}`,
        category: "decheterie",
        nom,
        adresse: [r.adresse_1, r.adresse_2].filter(Boolean).join(" ").trim(),
        commune: commune.nom,
        codeInsee: commune.insee,
        sourceLabel: "SINOE ADEME (cache)",
      });
    })
    .filter(Boolean);
}

async function fetchCultureCommune(commune, cfg) {
  const src = cfg.sources?.culture;
  const datasetId = src?.datasetId;
  if (!cfg.endpoints?.cultureRecords || !datasetId) return [];
  const url =
    `${cfg.endpoints.cultureRecords}/${encodeURIComponent(datasetId)}/records?` +
    new URLSearchParams({
      where: `search(commune, "${commune.nom}")`,
      limit: String(cfg.limits.servicePublicPageLimit),
    }).toString();

  const json = await fetchJsonWithRetry(url, {}, cfg.limits.requestTimeoutMs, cfg.limits.maxRetries);
  const rows = Array.isArray(json?.results) ? json.results : [];
  return rows
    .map((r, i) => {
      const nom = String(r.nom_officiel || r.nom || "").trim();
      if (!nom) return null;
      const rawSite = r.url || r.site_web || r.site_internet || null;
      const siteWeb =
        typeof rawSite === "string" && /^https?:\/\//i.test(rawSite.trim())
          ? rawSite.trim()
          : null;
      const telephone =
        typeof r.telephone === "string" && r.telephone.trim()
          ? r.telephone.trim()
          : null;
      return compactObject({
        id: `culture-${r.identifiant || i}`,
        category: "culture",
        nom,
        adresse: String(r.adresse || "").trim(),
        commune: String(r.commune || commune.nom).trim(),
        codeInsee: commune.insee,
        telephone,
        siteWeb,
        sourceLabel: src?.label || "data.culture.gouv.fr",
      });
    })
    .filter(Boolean);
}

async function enrichItemsWithBan(items, communesByInsee, cfg) {
  if (!isSourceEnabled(cfg, "ban") || items.length === 0) return items;

  const cache = new Map();
  const timeoutMs = Math.min(Number(cfg?.limits?.requestTimeoutMs ?? 12000) || 12000, 12000);
  const concurrency = Math.max(1, Number(cfg?.limits?.banConcurrency ?? 6) || 6);
  let enrichedCount = 0;

  async function lookupBan(item) {
    const commune = communesByInsee.get(item.codeInsee);
    const communeNom = item.commune || commune?.nom || "";
    const cp = commune?.codePostal || "";

    if (hasValidCoords(item.lat, item.lon)) {
      const key = `rev:${item.lat.toFixed(5)},${item.lon.toFixed(5)}`;
      if (!cache.has(key)) {
        const url =
          `${BAN_REVERSE_URL}?` +
          new URLSearchParams({
            lat: String(item.lat),
            lon: String(item.lon),
          }).toString();
        const json = await fetchJsonWithRetry(url, {}, timeoutMs, 1).catch(() => null);
        const feat = Array.isArray(json?.features) ? json.features[0] : null;
        const props = feat?.properties || {};
        const label = props.label ? String(props.label).trim() : "";
        cache.set(key, label && hasStreetAddress(label, communeNom) ? label : "");
      }
      const revLabel = cache.get(key);
      if (revLabel) return revLabel;
    }

    if (communeNom) {
      const query = `${item.nom} ${communeNom}`.trim();
      const key = `srch:${normalizeText(query)}|${cp}`;
      if (!cache.has(key)) {
        const params = new URLSearchParams({ q: query, limit: "1" });
        if (cp) params.set("postcode", cp);
        const url = `${BAN_SEARCH_URL}?${params.toString()}`;
        const json = await fetchJsonWithRetry(url, {}, timeoutMs, 1).catch(() => null);
        const feat = Array.isArray(json?.features) ? json.features[0] : null;
        const props = feat?.properties || {};
        const score = typeof props.score === "number" ? props.score : 0;
        const label = props.label ? String(props.label).trim() : "";
        cache.set(
          key,
          score >= 0.55 && label && hasStreetAddress(label, communeNom) ? label : ""
        );
      }
      const srchLabel = cache.get(key);
      if (srchLabel) return srchLabel;
    }

    return "";
  }

  const targets = items.filter((it) => !hasStreetAddress(it.adresse, it.commune));
  let cursor = 0;

  async function worker() {
    while (cursor < targets.length) {
      const item = targets[cursor++];
      const resolved = await lookupBan(item);
      if (resolved) {
        item.adresse = resolved;
        enrichedCount++;
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, targets.length) }, () => worker())
  );

  if (enrichedCount > 0) {
    console.log(`[territoire] BAN : ${enrichedCount} adresse(s) complétée(s).`);
  }

  return items;
}

function dedupeItems(items) {
  const byKey = new Map();
  const out = [];

  for (const item of items) {
    if (!item.nom) continue;
    const addrNorm = normalizeText(item.adresse)
      .replace(/\b\d{5}\b/g, " ")
      .replace(/\b(route|rue|avenue|av|boulevard|bd|place|chemin|impasse|allee|quai)\b/g, "voie")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 32);

    const key = [
      item.category,
      normalizeText(item.nom),
      item.codeInsee || "",
      addrNorm,
    ].join("|");

    if (!byKey.has(key)) {
      byKey.set(key, out.length);
      out.push(item);
      continue;
    }

    const idx = byKey.get(key);
    const current = out[idx];
    const merged =
      getItemCompletenessScore(item) > getItemCompletenessScore(current)
        ? compactObject({ ...current, ...item })
        : compactObject({ ...item, ...current });
    out[idx] = merged;
  }
  return out;
}

async function runCheckMode(insee, cfg) {
  const deptCode = normalizeDeptCode(insee.slice(0, 2));
  const communes = await fetchCommunesDept(deptCode, cfg);
  const commune = communes.find((c) => c.insee === insee) || {
    insee,
    nom: insee,
    codePostal: "",
    lat: 0,
    lon: 0,
  };
  const allowedInsee = new Set(communes.map((c) => c.insee));
  const sampleLimit = cfg.limits?.checkSampleLimit || 5;
  const overpassState = createOverpassState(cfg);

  console.log(`[check] Commune cible : ${commune.nom} (${commune.insee}, CP ${commune.codePostal || "n/a"})`);

  const probes = [
    [
      "servicePublic",
      () =>
        fetchServicePublicDept(
          deptCode,
          cfg.servicePublicFilters.mairie,
          "mairie",
          "Service-Public",
          cfg,
          insee
        ),
    ],
    [
      "overpass",
      () =>
        fetchOverpassDept(
          [commune],
          cfg.overpassSelectors.decheterie,
          "decheterie",
          "OpenStreetMap",
          cfg,
          overpassState
        ),
    ],
    [
      "sirene",
      () => fetchSireneByNafsForCommune(commune, allowedInsee, cfg.healthNafs, "sante", cfg),
    ],
    ["laposte", () => fetchLaposteCommune(commune, cfg)],
    ["sinoe", () => fetchSinoeCommune(commune, cfg)],
    ["culture", () => fetchCultureCommune(commune, cfg)],
  ];

  for (const [key, fn] of probes) {
    const enabled = isSourceEnabled(cfg, key);
    const t0 = Date.now();
    try {
      const rows = await fn();
      const ms = Date.now() - t0;
      console.log(
        `[check] ${key} (enabled=${enabled}) : OK en ${ms}ms — ${rows.length} entrées | exemple=${JSON.stringify(
          rows.slice(0, Math.min(1, sampleLimit))[0] || null
        )}`
      );
    } catch (err) {
      const ms = Date.now() - t0;
      console.warn(`[check] ${key} (enabled=${enabled}) : ERREUR en ${ms}ms — ${formatErrorDetail(err)}`);
    }
  }
}

async function buildDepartment(rawDeptCode, cfg) {
  const deptCode = normalizeDeptCode(rawDeptCode);
  const deptDir = path.join(
    ROOT_DIR,
    cfg.paths.snapshotRoot,
    `${cfg.paths.deptPrefix}${deptCode.toLowerCase()}`
  );
  const communesDir = path.join(deptDir, cfg.paths.communesDir);

  if (await shouldSkipDept(deptDir, cfg)) {
    console.log(`[territoire] Département ${deptCode} ignoré (snapshot récent).`);
    return;
  }

  const communes = await fetchCommunesDept(deptCode, cfg);
  const communesByInsee = new Map(communes.map((c) => [c.insee, c]));
  const allowedInsee = new Set(communes.map((c) => c.insee));

  await fs.mkdir(communesDir, { recursive: true });

  const updatedAt = new Date().toISOString();
  await fs.writeFile(
    path.join(deptDir, cfg.paths.indexFile),
    JSON.stringify({ updatedAt, departementCode: deptCode, communes }),
    "utf8"
  );

  const collected = [];

  if (isSourceEnabled(cfg, "servicePublic")) {
    for (const [category, filterExpr] of Object.entries(cfg.servicePublicFilters)) {
      try {
        const rows = await fetchServicePublicDept(
          deptCode,
          filterExpr,
          category,
          cfg.sources.servicePublic?.label || "Service-Public",
          cfg
        );
        collected.push(...rows);
      } catch (err) {
        console.warn(`[territoire] ${deptCode} · sp-${category} ignoré: ${formatErrorDetail(err)}`);
      }
    }
  }

  if (isSourceEnabled(cfg, "overpass")) {
    const overpassState = createOverpassState(cfg);
    for (const [category, selectors] of Object.entries(cfg.overpassSelectors)) {
      try {
        const rows = await fetchOverpassDept(
          communes,
          selectors,
          category,
          cfg.sources.overpass?.label || "OpenStreetMap",
          cfg,
          overpassState
        );
        collected.push(...rows);
      } catch (err) {
        console.warn(`[territoire] ${deptCode} · osm-${category} ignoré: ${formatErrorDetail(err)}`);
      }
    }
  }

  if (isSourceEnabled(cfg, "sirene")) {
    const cpTargets = new Map();
    for (const c of communes) {
      if (c.codePostal && !cpTargets.has(c.codePostal)) {
        cpTargets.set(c.codePostal, c);
      }
    }
    const cpList = Array.from(cpTargets.values());
    const sireneCategories = Array.isArray(cfg.sources?.sirene?.categories)
      ? cfg.sources.sirene.categories
      : ["sante"];
    let cursor = 0;

    async function sireneWorker() {
      while (cursor < cpList.length) {
        const c = cpList[cursor++];
        if (sireneCategories.includes("sante")) {
          collected.push(
            ...(await fetchSireneByNafsForCommune(c, allowedInsee, cfg.healthNafs, "sante", cfg))
          );
        }
        if (sireneCategories.includes("tourisme") && Array.isArray(cfg.tourismNafs)) {
          collected.push(
            ...(await fetchSireneByNafsForCommune(c, allowedInsee, cfg.tourismNafs, "tourisme", cfg))
          );
        }
        if (sireneCategories.includes("culture") && Array.isArray(cfg.cultureNafs)) {
          collected.push(
            ...(await fetchSireneByNafsForCommune(c, allowedInsee, cfg.cultureNafs, "culture", cfg))
          );
        }
        await sleep(cfg.limits.sireneWorkerDelayMs);
      }
    }

    await Promise.all(
      Array.from(
        { length: Math.min(cfg.limits.sireneConcurrency, cpList.length) },
        () => sireneWorker()
      )
    );
  }

  const extraWorkers = [
    ["laposte", fetchLaposteCommune],
    ["sinoe", fetchSinoeCommune],
    ["culture", fetchCultureCommune],
  ].filter(([key]) => isSourceEnabled(cfg, key));

  for (const [key, fn] of extraWorkers) {
    let cursor = 0;
    async function worker() {
      while (cursor < communes.length) {
        const c = communes[cursor++];
        try {
          const rows = await fn(c, cfg);
          collected.push(...rows);
        } catch (err) {
          console.warn(`[territoire] ${deptCode} · ${key} (${c.insee}) ignoré: ${formatErrorDetail(err)}`);
        }
        await sleep(cfg.limits.sireneWorkerDelayMs);
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(cfg.limits.sireneConcurrency, communes.length) }, () => worker())
    );
  }

  // Replis cache locaux optionnels si déchèteries ou poste sont encore vides
  if (!collected.some((i) => i.category === "decheterie")) {
    collected.push(...(await readSinoeLocalFallback(deptCode, communes)));
  }
  if (!collected.some((i) => i.category === "poste")) {
    collected.push(...(await readLaposteLocalFallback(deptCode, communes)));
  }

  const deduped = dedupeItems(collected);
  await enrichItemsWithBan(deduped, communesByInsee, cfg);

  const grouped = new Map(communes.map((c) => [c.insee, []]));
  const epciByInsee = new Map(communes.map((c) => [c.insee, c.epciCode]));

  for (const item of dedupeItems(deduped)) {
    const insee = item.codeInsee;
    if (!insee || !grouped.has(insee)) continue;
    grouped.get(insee).push(compactObject({ ...item, epciCode: epciByInsee.get(insee) }));
  }

  for (const c of communes) {
    await fs.writeFile(
      path.join(communesDir, `${c.insee}.json`),
      JSON.stringify({ insee: c.insee, updatedAt, services: grouped.get(c.insee) || [] }),
      "utf8"
    );
  }
}

async function main() {
  const { checkInsee } = parseCliArgs(process.argv.slice(2));
  const cfg = await loadConfig();

  if (checkInsee) {
    await runCheckMode(checkInsee, cfg);
    return;
  }

  const departments = await resolveDepartments(cfg);
  for (const deptCode of departments) {
    await buildDepartment(deptCode, cfg);
  }
}

main().catch((err) => {
  console.error("[territoire] Échec de génération :", err);
  process.exitCode = 1;
});
