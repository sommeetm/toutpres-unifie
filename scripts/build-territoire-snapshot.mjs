import fs from "node:fs/promises";
import path from "node:path";

const ROOT_DIR = process.cwd();
const OUT_ROOT = path.join(ROOT_DIR, "public", "data", "territoire");
const CONFIG_PATH = path.join(ROOT_DIR, "config", "territoires-departements.json");

const REQUEST_TIMEOUT_MS = 25000;
const MAX_RETRIES = 3;
const SIRENE_CONCURRENCY = 3;
const MAX_SIRENE_PER_NAF_PER_COMMUNE = 12;
const SKIP_EXISTING_DAYS = Math.max(0, Number(process.env.SKIP_EXISTING_DAYS || "0") || 0);

const HEALTH_NAFS = [
  "86.10Z",
  "86.21Z",
  "86.22A",
  "86.22B",
  "86.22C",
  "86.23Z",
  "86.90E",
  "86.90F",
  "47.73Z",
  "75.00Z",
];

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

async function resolveDepartments() {
  if (process.env.DEPARTEMENTS && process.env.DEPARTEMENTS.trim()) {
    return process.env.DEPARTEMENTS.split(",")
      .map(normalizeDeptCode)
      .filter(Boolean);
  }
  try {
    const raw = await fs.readFile(CONFIG_PATH, "utf8");
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.enabledDepartments)) {
      return parsed.enabledDepartments.map(normalizeDeptCode).filter(Boolean);
    }
  } catch {
    // repli par défaut
  }
  return ["80", "60", "02", "59", "62"];
}

async function fetchJsonWithRetry(url, init = {}, timeoutMs = REQUEST_TIMEOUT_MS, retries = MAX_RETRIES) {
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

async function shouldSkipDept(deptDir) {
  if (SKIP_EXISTING_DAYS <= 0) return false;
  try {
    const raw = await fs.readFile(path.join(deptDir, "index.json"), "utf8");
    const parsed = JSON.parse(raw);
    const ts = Date.parse(parsed?.updatedAt || "");
    if (!Number.isFinite(ts)) return false;
    const ageDays = (Date.now() - ts) / (1000 * 60 * 60 * 24);
    return ageDays < SKIP_EXISTING_DAYS;
  } catch {
    return false;
  }
}

async function fetchCommunesDept(deptCode) {
  const url =
    `https://geo.api.gouv.fr/departements/${encodeURIComponent(deptCode)}/communes?` +
    new URLSearchParams({
      fields: "code,nom,codesPostaux,centre,epci",
      format: "json",
    }).toString();
  const rows = await fetchJsonWithRetry(url);
  return (Array.isArray(rows) ? rows : [])
    .map((c) => ({
      insee: String(c.code || "").trim(),
      nom: String(c.nom || "").trim(),
      codePostal: Array.isArray(c.codesPostaux) ? String(c.codesPostaux[0] || "") : "",
      epciCode: c.epci?.code ? String(c.epci.code) : undefined,
      lat: Number(c.centre?.coordinates?.[1] ?? 0),
      lon: Number(c.centre?.coordinates?.[0] ?? 0),
    }))
    .filter((c) => /^[0-9A-Z]{5}$/.test(c.insee) && c.nom);
}

function extractInsee(raw, fallbackInsee) {
  const m = String(raw || "").match(/\b(?:2[AB]|[0-9]{2,3})[0-9A-Z]{2,3}\b/i);
  return m ? m[0].toUpperCase() : fallbackInsee;
}

function servicePublicWhere(deptCode, filterExpr) {
  if (/^97[1-6]$/.test(deptCode)) {
    return `startswith(code_insee_commune, "${deptCode}") AND (${filterExpr})`;
  }
  return `startswith(code_insee_commune, "${deptCode}") AND (${filterExpr})`;
}

async function fetchServicePublicDept(deptCode, filterExpr, category, sourceLabel) {
  const items = [];
  const limit = 100;
  let offset = 0;

  while (true) {
    const url =
      "https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?" +
      new URLSearchParams({
        where: servicePublicWhere(deptCode, filterExpr),
        limit: String(limit),
        offset: String(offset),
      }).toString();

    const json = await fetchJsonWithRetry(url);
    const rows = Array.isArray(json?.results) ? json.results : [];
    if (rows.length === 0) break;

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const nom = String(r.nom || "").trim();
      if (!nom) continue;
      const codeInsee = extractInsee(r.code_insee_commune, "");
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
    if (rows.length < limit || offset >= 1500) break;
  }

  return items;
}

function splitCommunesIntoTiles(communes, maxPerTile = 180) {
  const valid = communes.filter((c) => Number.isFinite(c.lat) && Number.isFinite(c.lon) && (c.lat !== 0 || c.lon !== 0));
  if (valid.length <= maxPerTile) return [valid];

  const sorted = [...valid].sort((a, b) => (a.lat - b.lat) || (a.lon - b.lon));
  const tiles = [];
  for (let i = 0; i < sorted.length; i += maxPerTile) {
    tiles.push(sorted.slice(i, i + maxPerTile));
  }
  return tiles;
}

function computeBbox(communes) {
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
  const pad = 0.08;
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

async function fetchOverpassDept(communes, selectors, category, sourceLabel) {
  const tiles = splitCommunesIntoTiles(communes, 180);
  if (tiles.length === 0) return [];

  const byInsee = new Map(communes.map((c) => [c.insee, c]));
  const items = [];

  for (const tile of tiles) {
    const bbox = computeBbox(tile);
    const query = `[out:json][timeout:45];(${selectors
      .map((sel) => `${sel}(${bbox});`)
      .join("")});out center tags;`;

    try {
      const json = await fetchJsonWithRetry(
        "https://overpass-api.de/api/interpreter",
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: `data=${encodeURIComponent(query)}`,
        },
        55000,
        2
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
            sourceUrl: `https://www.openstreetmap.org/${el.type}/${el.id}`,
          })
        );
      }
    } catch (err) {
      console.warn(`[territoire] Overpass ${category} tuile ignorée: ${err.message}`);
    }
    await sleep(600);
  }

  return items;
}

async function fetchSireneHealthForCommune(commune, allowedInsee) {
  if (!commune.codePostal) return [];
  const out = [];

  for (const naf of HEALTH_NAFS) {
    const url =
      "https://recherche-entreprises.api.gouv.fr/search?" +
      new URLSearchParams({
        activite_principale: naf,
        code_postal: commune.codePostal,
        etat_administratif: "A",
        per_page: String(MAX_SIRENE_PER_NAF_PER_COMMUNE),
      }).toString();

    try {
      const json = await fetchJsonWithRetry(url, {}, 15000, 1);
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
            sourceLabel: "SIRENE (Santé)",
            sourceUrl: etab.siret
              ? `https://annuaire-entreprises.data.gouv.fr/etablissement/${etab.siret}`
              : undefined,
          })
        );
      }
    } catch {
      // Ne bloque pas la commune si un code NAF échoue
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

async function buildDepartment(rawDeptCode) {
  const deptCode = normalizeDeptCode(rawDeptCode);
  const deptDir = path.join(OUT_ROOT, `dept-${deptCode.toLowerCase()}`);
  const communesDir = path.join(deptDir, "communes");

  if (await shouldSkipDept(deptDir)) {
    console.log(`[territoire] Département ${deptCode} ignoré (snapshot récent).`);
    return;
  }

  console.log(`[territoire] Département ${deptCode} : récupération des communes...`);
  const communes = await fetchCommunesDept(deptCode);
  const allowedInsee = new Set(communes.map((c) => c.insee));

  await fs.mkdir(communesDir, { recursive: true });

  const updatedAt = new Date().toISOString();
  await fs.writeFile(
    path.join(deptDir, "index.json"),
    JSON.stringify({ updatedAt, departementCode: deptCode, communes }),
    "utf8"
  );

  const sources = [
    {
      name: "mairies-sp",
      run: () =>
        fetchServicePublicDept(
          deptCode,
          'search(nom, "mairie") OR search(nom, "hôtel de ville") OR search(nom, "proximité") OR search(nom, "quartier")',
          "mairie",
          "Service-Public"
        ),
    },
    {
      name: "franceservices-sp",
      run: () =>
        fetchServicePublicDept(
          deptCode,
          'search(nom, "France Services") OR search(nom, "MSAP")',
          "service_public",
          "Service-Public"
        ),
    },
    {
      name: "securite-sp",
      run: () =>
        fetchServicePublicDept(
          deptCode,
          'search(nom, "gendarmerie") OR search(nom, "commissariat") OR search(nom, "police municipale")',
          "securite",
          "Service-Public"
        ),
    },
    {
      name: "poste-sp",
      run: () =>
        fetchServicePublicDept(
          deptCode,
          'search(nom, "La Poste") OR search(nom, "agence postale") OR search(nom, "relais poste")',
          "poste",
          "Service-Public"
        ),
    },
    {
      name: "decheteries-osm",
      run: () =>
        fetchOverpassDept(
          communes,
          ['nwr["amenity"="recycling"]["recycling_type"="centre"]'],
          "decheterie",
          "OpenStreetMap"
        ),
    },
    {
      name: "tourisme-osm",
      run: () =>
        fetchOverpassDept(
          communes,
          ['nwr["tourism"~"hotel|guest_house|chalet|camp_site|information"]'],
          "tourisme",
          "OpenStreetMap"
        ),
    },
    {
      name: "culture-osm",
      run: () =>
        fetchOverpassDept(
          communes,
          ['nwr["amenity"~"library|theatre|cinema|arts_centre|music_school"]'],
          "culture",
          "OpenStreetMap"
        ),
    },
  ];

  const collected = [];
  for (const src of sources) {
    try {
      const rows = await src.run();
      console.log(`[territoire] ${deptCode} · ${src.name}: ${rows.length} entrées`);
      collected.push(...rows);
    } catch (err) {
      console.warn(`[territoire] ${deptCode} · ${src.name} ignoré: ${err.message}`);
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
      const rows = await fetchSireneHealthForCommune(c, allowedInsee);
      collected.push(...rows);
      await sleep(120);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(SIRENE_CONCURRENCY, cpList.length) }, () => sireneWorker())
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

  console.log(`[territoire] Département ${deptCode} terminé : ${communes.length} communes écrites.`);
}

async function main() {
  const departments = await resolveDepartments();
  for (const deptCode of departments) {
    await buildDepartment(deptCode);
  }
}

main().catch((err) => {
  console.error("[territoire] Échec de génération :", err);
  process.exitCode = 1;
});
