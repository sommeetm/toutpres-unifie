import fs from "node:fs/promises";
import path from "node:path";

const ROOT_DIR = process.cwd();
const OUT_ROOT = path.join(ROOT_DIR, "public", "data", "territoire");

const DEPARTEMENTS = (process.env.DEPARTEMENTS || "80")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const REQUEST_TIMEOUT_MS = 20000;
const SIRENE_CONCURRENCY = 4;
const MAX_SIRENE_PER_NAF_PER_COMMUNE = 12;

const HEALTH_NAFS = [
  "86.10Z", // Hôpitaux / cliniques
  "86.21Z", // Médecins généralistes
  "86.22A",
  "86.22B",
  "86.22C", // Spécialistes
  "86.23Z", // Dentistes
  "86.90E",
  "86.90F", // Paramédical / kinés
  "47.73Z", // Pharmacies
  "75.00Z", // Vétérinaires
];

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

async function fetchJson(url, init = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} sur ${url}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchCommunesDept(deptCode) {
  const url =
    `https://geo.api.gouv.fr/departements/${encodeURIComponent(deptCode)}/communes?` +
    new URLSearchParams({
      fields: "code,nom,codesPostaux,centre,epci",
      format: "json",
    }).toString();
  const rows = await fetchJson(url);
  return (Array.isArray(rows) ? rows : [])
    .map((c) => ({
      insee: String(c.code || "").trim(),
      nom: String(c.nom || "").trim(),
      codePostal: Array.isArray(c.codesPostaux) ? String(c.codesPostaux[0] || "") : "",
      epciCode: c.epci?.code ? String(c.epci.code) : undefined,
      lat: Number(c.centre?.coordinates?.[1] ?? 0),
      lon: Number(c.centre?.coordinates?.[0] ?? 0),
    }))
    .filter((c) => /^\d{5}$/.test(c.insee) && c.nom);
}

function extractInsee(raw, fallbackInsee) {
  const m = String(raw || "").match(/\b\d{5}\b/);
  return m ? m[0] : fallbackInsee;
}

async function fetchServicePublicDept(deptCode, filterExpr, category, sourceLabel) {
  const items = [];
  const limit = 100;
  let offset = 0;

  while (true) {
    const where = `startswith(code_insee_commune, "${deptCode}") AND (${filterExpr})`;
    const url =
      "https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?" +
      new URLSearchParams({
        where,
        limit: String(limit),
        offset: String(offset),
      }).toString();

    const json = await fetchJson(url);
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
    if (rows.length < limit || offset >= 1000) break;
  }

  return items;
}

function computeDeptBbox(communes) {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const c of communes) {
    if (!Number.isFinite(c.lat) || !Number.isFinite(c.lon)) continue;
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
  if (communes.length === 0) return [];
  const bbox = computeDeptBbox(communes);
  const query = `[out:json][timeout:45];(${selectors
    .map((sel) => `${sel}(${bbox});`)
    .join("")});out center tags;`;

  const json = await fetchJson(
    "https://overpass-api.de/api/interpreter",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `data=${encodeURIComponent(query)}`,
    },
    50000
  );

  const els = Array.isArray(json?.elements) ? json.elements : [];
  const byInsee = new Map(communes.map((c) => [c.insee, c]));
  const items = [];

  for (const el of els) {
    const t = el?.tags || {};
    const nom = String(t.name || t.official_name || "").trim();
    if (!nom) continue;
    const lat = Number(el.lat ?? el.center?.lat);
    const lon = Number(el.lon ?? el.center?.lon);
    const codeInsee =
      (t["ref:INSEE"] && /^\d{5}$/.test(t["ref:INSEE"]) ? t["ref:INSEE"] : null) ||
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
      const json = await fetchJson(url, {}, 12000);
      const results = Array.isArray(json?.results) ? json.results : [];
      for (const ent of results) {
        const etab = ent?.siege;
        if (!etab) continue;
        const codeInsee = String(etab.commune || "").trim();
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

async function buildDepartment(deptCode) {
  console.log(`[territoire] Département ${deptCode} : récupération des communes...`);
  const communes = await fetchCommunesDept(deptCode);
  const allowedInsee = new Set(communes.map((c) => c.insee));

  const deptDir = path.join(OUT_ROOT, `dept-${deptCode.toLowerCase()}`);
  const communesDir = path.join(deptDir, "communes");
  await fs.mkdir(communesDir, { recursive: true });

  // 1. Index léger du département
  const indexPayload = {
    updatedAt: new Date().toISOString(),
    departementCode: deptCode,
    communes,
  };
  await fs.writeFile(
    path.join(deptDir, "index.json"),
    JSON.stringify(indexPayload),
    "utf8"
  );

  // 2. Collecte Service-Public & Overpass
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

  // 3. Collecte Santé (SIRENE) dédupliquée par code postal avec concurrence limitée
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
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(SIRENE_CONCURRENCY, cpList.length) }, () => sireneWorker())
  );

  // 4. Regroupement et écriture d'un JSON compact par commune
  const grouped = new Map(communes.map((c) => [c.insee, []]));
  const epciByInsee = new Map(communes.map((c) => [c.insee, c.epciCode]));

  for (const item of dedupeItems(collected)) {
    const insee = item.codeInsee;
    if (!insee || !grouped.has(insee)) continue;
    const epciCode = epciByInsee.get(insee);
    grouped.get(insee).push(compactObject({ ...item, epciCode }));
  }

  for (const c of communes) {
    const payload = {
      insee: c.insee,
      updatedAt: indexPayload.updatedAt,
      services: grouped.get(c.insee) || [],
    };
    await fs.writeFile(
      path.join(communesDir, `${c.insee}.json`),
      JSON.stringify(payload),
      "utf8"
    );
  }

  console.log(
    `[territoire] Département ${deptCode} terminé : ${communes.length} communes écrites.`
  );
}

async function main() {
  for (const deptCode of DEPARTEMENTS) {
    await buildDepartment(deptCode);
  }
}

main().catch((err) => {
  console.error("[territoire] Échec de génération :", err);
  process.exitCode = 1;
});
