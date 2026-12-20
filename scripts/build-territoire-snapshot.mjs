import fs from "node:fs/promises";
import path from "node:path";

const ROOT_DIR = process.cwd();
const CONFIG_CANDIDATES = [
  path.join(ROOT_DIR, "src", "config", "territoire.config.json"),
  path.join(ROOT_DIR, "config", "territoire.config.json"),
];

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
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...init, signal: ctrl.signal });
      if (res.status === 429 || res.status >= 500) {
        throw new Error(`HTTP ${res.status}`);
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} sur ${url}`);
      }
      return await res.json();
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

async function fetchServicePublicDept(deptCode, filterExpr, category, sourceLabel, cfg) {
  const items = [];
  const limit = cfg.limits.servicePublicPageLimit;
  const maxOffset = cfg.limits.servicePublicMaxOffset;
  let offset = 0;

  while (true) {
    const where = `startswith(code_insee_commune, "${deptCode}") AND (${filterExpr})`;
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
          adresse: typeof r.adresse === "string" ? r.adresse.trim() : "",
          commune: String(r.nom_commune || "").trim(),
          codeInsee,
          telephone: typeof r.telephone === "string" ? r.telephone.trim() : null,
          siteWeb: typeof r.site_internet === "string" ? r.site_internet.trim() : null,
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

async function fetchOverpassDept(communes, selectors, category, sourceLabel, cfg) {
  const tiles = splitCommunesIntoTiles(communes, cfg.limits.overpassTileMaxCommunes);
  if (tiles.length === 0) return [];

  const byInsee = new Map(communes.map((c) => [c.insee, c]));
  const items = [];

  for (const tile of tiles) {
    const bbox = computeBbox(tile, cfg.limits.overpassBboxPaddingDeg);
    const timeoutSec = Math.max(10, Math.round(cfg.limits.overpassTimeoutMs / 1000) - 10);
    const query = `[out:json][timeout:${timeoutSec}];(${selectors
      .map((sel) => `${sel}(${bbox});`)
      .join("")});out center tags;`;

    try {
      const json = await fetchJsonWithRetry(
        cfg.endpoints.overpassInterpreter,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: `data=${encodeURIComponent(query)}`,
        },
        cfg.limits.overpassTimeoutMs,
        cfg.limits.overpassRetries
      );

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

async function fetchSireneHealthForCommune(commune, allowedInsee, cfg) {
  if (!commune.codePostal) return [];
  const out = [];

  for (const naf of cfg.healthNafs) {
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
            id: `sirene-${etab.siret || ent.siren}-${naf}`,
            category: "sante",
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

function dedupeItems(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const key = [
      item.category,
      normalizeText(item.nom),
      item.codeInsee || "",
      normalizeText(item.adresse).slice(0, 28),
    ].join("|");
    if (!item.nom || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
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
  const allowedInsee = new Set(communes.map((c) => c.insee));

  await fs.mkdir(communesDir, { recursive: true });

  const updatedAt = new Date().toISOString();
  await fs.writeFile(
    path.join(deptDir, cfg.paths.indexFile),
    JSON.stringify({ updatedAt, departementCode: deptCode, communes }),
    "utf8"
  );

  const collected = [];

  for (const [category, filterExpr] of Object.entries(cfg.servicePublicFilters)) {
    try {
      const rows = await fetchServicePublicDept(
        deptCode,
        filterExpr,
        category,
        "Service-Public",
        cfg
      );
      collected.push(...rows);
    } catch (err) {
      console.warn(`[territoire] ${deptCode} · sp-${category} ignoré: ${err.message}`);
    }
  }

  for (const [category, selectors] of Object.entries(cfg.overpassSelectors)) {
    try {
      const rows = await fetchOverpassDept(
        communes,
        selectors,
        category,
        "OpenStreetMap",
        cfg
      );
      collected.push(...rows);
    } catch (err) {
      console.warn(`[territoire] ${deptCode} · osm-${category} ignoré: ${err.message}`);
    }
  }

  const cpTargets = new Map();
  for (const c of communes) {
    if (c.codePostal && !cpTargets.has(c.codePostal)) {
      cpTargets.set(c.codePostal, c);
    }
  }
  const cpList = Array.from(cpTargets.values());
  let cursor = 0;

  async function sireneWorker() {
    while (cursor < cpList.length) {
      const c = cpList[cursor++];
      const rows = await fetchSireneHealthForCommune(c, allowedInsee, cfg);
      collected.push(...rows);
      await sleep(cfg.limits.sireneWorkerDelayMs);
    }
  }

  await Promise.all(
    Array.from(
      { length: Math.min(cfg.limits.sireneConcurrency, cpList.length) },
      () => sireneWorker()
    )
  );

  const grouped = new Map(communes.map((c) => [c.insee, []]));
  const epciByInsee = new Map(communes.map((c) => [c.insee, c.epciCode]));

  for (const item of dedupeItems(collected)) {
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
  const cfg = await loadConfig();
  const departments = await resolveDepartments(cfg);
  for (const deptCode of departments) {
    await buildDepartment(deptCode, cfg);
  }
}

main().catch((err) => {
  console.error("[territoire] Échec de génération :", err);
  process.exitCode = 1;
});
