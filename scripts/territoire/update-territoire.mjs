import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  dedupeAndSortServices,
  loadPreviousByCollector,
  runCollectors,
} from "./lib/runner.mjs";
import { dedupeAndMergeServices } from "./lib/dedupe.mjs";
import { collectMairies } from "./collectors/mairies.mjs";
import { collectSante } from "./collectors/sante.mjs";
import { collectDecheteries } from "./collectors/decheteries.mjs";
import { collectGendarmerie } from "./collectors/gendarmerie.mjs";
import { collectLaPoste } from "./collectors/laposte.mjs";
import { collectFranceServices } from "./collectors/france-services.mjs";
import { collectServicePublic } from "./collectors/service-public.mjs";
import { collectCulture } from "./collectors/culture.mjs";
import { collectTourisme } from "./collectors/tourisme.mjs";
import { collectCommerces } from "./collectors/commerces.mjs";
import { collectMobilite } from "./collectors/mobilite.mjs";

const GEO_BASE = "https://geo.api.gouv.fr";
const STRICT_NO_FALLBACK =
  String(process.env.TERRITOIRE_NO_FALLBACK_TOURISME ?? "1") !== "0";
const NO_FALLBACK_COLLECTORS = new Set([
  "commerces",
  "mobilite",
  ...(STRICT_NO_FALLBACK ? ["tourisme"] : []),
]);

const COLLECTORS = [
  { name: "mairies", run: collectMairies, critical: true, timeoutMs: 300_000 },
  { name: "sante", run: collectSante, critical: false, timeoutMs: 300_000 },
  { name: "decheteries", run: collectDecheteries, critical: false, timeoutMs: 300_000 },
  { name: "gendarmerie", run: collectGendarmerie, critical: false, timeoutMs: 300_000 },
  { name: "laposte", run: collectLaPoste, critical: false, timeoutMs: 300_000 },
  { name: "france-services", run: collectFranceServices, critical: false, timeoutMs: 300_000 },
  { name: "service-public", run: collectServicePublic, critical: false, timeoutMs: 300_000 },
  { name: "culture", run: collectCulture, critical: false, timeoutMs: 300_000 },
  { name: "tourisme", run: collectTourisme, critical: false, timeoutMs: 300_000 },
  { name: "commerces", run: collectCommerces, critical: false, timeoutMs: 900_000 },
  { name: "mobilite", run: collectMobilite, critical: false, timeoutMs: 300_000 },
];

function cleanText(v) {
  return String(v ?? "").replace(/\s+/g, " ").trim();
}

function getCommuneCode(c) {
  return cleanText(c?.code || c?.codeInsee || c?.insee || "").toUpperCase();
}

function normalizeMatch(v) {
  return cleanText(v)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function slugify(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function dedupeAndMergeByCategory(items) {
  const groups = new Map();
  for (const item of items) {
    const key = normalizeMatch(item?.categorie || item?.collecteur || "autres");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const merged = [];
  for (const groupItems of groups.values()) {
    merged.push(...dedupeAndMergeServices(groupItems));
  }
  return merged;
}

async function fetchJson(url, { retries = 4, timeoutMs = 20000 } = {}) {
  let lastError = null;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          "User-Agent": "ToutPres-Territoire/1.0 (contact@sanaterrastudio.org)",
          Accept: "application/json",
        },
      });
      clearTimeout(timer);

      if (!res.ok) {
        const retryable = [408, 429, 500, 502, 503, 504].includes(res.status);
        const err = new Error(`HTTP ${res.status} sur ${url}`);
        if (retryable && attempt < retries) {
          lastError = err;
          const retryAfterHeader = res.headers.get("retry-after");
          const retryAfterMs = retryAfterHeader
            ? Number(retryAfterHeader) * 1000
            : NaN;
          const delayMs =
            Number.isFinite(retryAfterMs) && retryAfterMs > 0
              ? Math.min(retryAfterMs, 15000)
              : Math.min(1000 * 2 ** attempt, 10000) + Math.floor(Math.random() * 400);
          await sleep(delayMs);
          continue;
        }
        throw err;
      }

      return await res.json();
    } catch (err) {
      clearTimeout(timer);
      const isAbort = err?.name === "AbortError";
      const wrapped = isAbort
        ? new Error(`Timeout (${timeoutMs} ms) sur ${url}`)
        : err;

      if (attempt < retries) {
        lastError = wrapped;
        const delayMs =
          Math.min(1000 * 2 ** attempt, 10000) + Math.floor(Math.random() * 400);
        await sleep(delayMs);
        continue;
      }

      throw wrapped || lastError;
    }
  }

  throw lastError || new Error(`Échec fetchJson sur ${url}`);
}

async function readJsonIfExists(filePath) {
  try {
    const raw = await readFile(filePath, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function loadBlocklist() {
  const blocklistPath = path.join(process.cwd(), "data", "territoire-blocklist.json");
  const raw = await readJsonIfExists(blocklistPath);
  const sirets = new Set(
    (Array.isArray(raw?.sirets) ? raw.sirets : []).map((s) => cleanText(s)).filter(Boolean)
  );
  const ids = new Set(
    (Array.isArray(raw?.ids) ? raw.ids : []).map((s) => cleanText(s)).filter(Boolean)
  );
  const entries = Array.isArray(raw?.entries) ? raw.entries : [];
  return { sirets, ids, entries };
}

function isBlockedService(srv, blocklist) {
  if (!srv || !blocklist) return false;
  const siret = cleanText(srv.siret || "");
  if (siret && blocklist.sirets.has(siret)) return true;

  const id = cleanText(srv.idService || srv.id || "");
  if (id && blocklist.ids.has(id)) return true;

  const nomNorm = normalizeMatch(srv.nom || "");
  const codeInsee = cleanText(
    srv.codeInsee || srv.implantationCommuneInsee || ""
  ).toUpperCase();
  for (const entry of blocklist.entries) {
    if (!entry || typeof entry !== "object") continue;
    if (entry.siret && siret === cleanText(entry.siret)) return true;
    if (
      entry.codeInsee &&
      codeInsee &&
      codeInsee !== cleanText(entry.codeInsee).toUpperCase()
    ) {
      continue;
    }
    if (entry.nom && nomNorm && nomNorm.includes(normalizeMatch(entry.nom))) return true;
  }
  return false;
}

async function writeJsonAtomic(filePath, data) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmpPath, JSON.stringify(data, null, 2) + "\n", "utf8");
  await rename(tmpPath, filePath);
}

async function resolveTargetDepartments(args) {
  const rawList = args.length > 0 ? args : [process.env.TERRITOIRE_DEPT || ""];
  const cleaned = rawList
    .flatMap((a) => String(a).split(/[\s,]+/))
    .map((a) => cleanText(a).toUpperCase())
    .filter(Boolean);

  if (cleaned.length === 0) {
    throw new Error(
      "Indiquez au moins un code département (ex: 80, 62 59, 2A), TERRITOIRE_DEPT ou 'all'."
    );
  }

  if (cleaned.some((a) => a === "ALL")) {
    const list = await fetchJson(`${GEO_BASE}/departements?fields=code,nom`);
    if (!Array.isArray(list) || list.length === 0) {
      throw new Error("Impossible de récupérer la liste des départements.");
    }
    return list.map((d) => cleanText(d.code).toUpperCase()).filter(Boolean);
  }

  return Array.from(new Set(cleaned));
}

function compactSource(src) {
  if (!src) return undefined;
  if (typeof src === "string") return { type: src };
  if (typeof src === "object") {
    const out = {};
    if (src.type) out.type = src.type;
    if (src.id) out.id = src.id;
    if (src.url) out.url = src.url;
    if (src.dateConsultation) out.dateConsultation = src.dateConsultation;
    if (src.dateMiseAJour) out.dateMiseAJour = src.dateMiseAJour;
    return Object.keys(out).length ? out : undefined;
  }
  return undefined;
}

function compactServiceForPublic(srv) {
  const item = {};
  if (srv.idService || srv.id) item.idService = srv.idService || srv.id;
  if (srv.categorie) item.categorie = srv.categorie;
  if (srv.family) item.family = srv.family;
  if (srv.type) item.type = srv.type;
  if (srv.sousType) item.sousType = srv.sousType;
  if (srv.nom) item.nom = srv.nom;
  if (srv.nomCommercial) item.nomCommercial = srv.nomCommercial;
  if (srv.raisonSociale) item.raisonSociale = srv.raisonSociale;
  if (typeof srv.nomVerifie === "boolean") item.nomVerifie = srv.nomVerifie;
  if (srv.description) item.description = srv.description;
  if (srv.adresse) item.adresse = srv.adresse;
  if (srv.siret) item.siret = srv.siret;
  if (srv.rpps) item.rpps = srv.rpps;
  if (srv.implantationCommuneInsee) item.implantationCommuneInsee = srv.implantationCommuneInsee;
  if (srv.implantationCommuneNom) item.implantationCommuneNom = srv.implantationCommuneNom;
  if (srv.perimetreDesserte) item.perimetreDesserte = srv.perimetreDesserte;
  if (typeof srv.distanceKm === "number" && Number.isFinite(srv.distanceKm)) {
    item.distanceKm = srv.distanceKm;
  }
  if (srv.telephone) item.telephone = srv.telephone;
  if (srv.siteWeb) item.siteWeb = srv.siteWeb;
  if (srv.reservationUrl) item.reservationUrl = srv.reservationUrl;
  if (srv.accessibilite) item.accessibilite = srv.accessibilite;
  if (Array.isArray(srv.horaires) && srv.horaires.length > 0) item.horaires = srv.horaires;
  if (srv.horairesTexte) item.horairesTexte = srv.horairesTexte;
  if (srv.periodeOuverture) item.periodeOuverture = srv.periodeOuverture;
  if (srv.statutActivite) item.statutActivite = srv.statutActivite;
  if (srv.niveauConfiance) item.niveauConfiance = srv.niveauConfiance;
  if (srv.dateDerniereVerification) {
    item.dateDerniereVerification = srv.dateDerniereVerification;
  }
  if (srv.collectiviteCompetente) item.collectiviteCompetente = srv.collectiviteCompetente;
  if (srv.gestionnaire) item.gestionnaire = srv.gestionnaire;
  if (srv.collecteur) item.collecteur = srv.collecteur;
  if (typeof srv.latitude === "number" && Number.isFinite(srv.latitude)) item.latitude = srv.latitude;
  if (typeof srv.longitude === "number" && Number.isFinite(srv.longitude)) item.longitude = srv.longitude;
  const src = compactSource(srv.source);
  if (src) item.source = src;
  if (Array.isArray(srv.sources) && srv.sources.length > 0) {
    item.sources = srv.sources.map(compactSource).filter(Boolean);
  }
  return item;
}

function buildFallbackMairie(c, collectDate) {
  const code = getCommuneCode(c);
  return {
    id: `mairie-principale-${code}`,
    idService: `mairie-principale-${code}`,
    categorie: "Mairie & démarches",
    type: "mairie_principale",
    nom: `Mairie - ${c.nom}`,
    commune: c.nom,
    codeInsee: code,
    codePostal: c.codePostal || null,
    adresse: `${c.codePostal || ""} ${c.nom}`.trim(),
    implantationCommuneInsee: code,
    implantationCommuneNom: c.nom,
    communeStrict: true,
    gestionnaire: `Commune de ${c.nom}`,
    telephone: null,
    email: null,
    siteWeb: null,
    latitude: c.lat,
    longitude: c.lon,
    source: { type: "api_geo", url: "https://geo.api.gouv.fr/" },
    sources: [{ type: "api_geo", url: "https://geo.api.gouv.fr/" }],
    dateCollecte: collectDate,
  };
}

async function fetchDeptBase(deptCode) {
  const cleanDept = cleanText(deptCode).toUpperCase();
  const [deptInfo, rawCommunes] = await Promise.all([
    fetchJson(`${GEO_BASE}/departements/${encodeURIComponent(cleanDept)}?fields=code,nom`),
    fetchJson(
      `${GEO_BASE}/departements/${encodeURIComponent(
        cleanDept
      )}/communes?fields=code,nom,codesPostaux,population,centre,codeEpci,epci&format=json`
    ),
  ]);

  const communesBase = (Array.isArray(rawCommunes) ? rawCommunes : []).map((c) => ({
    code: cleanText(c.code).toUpperCase(),
    nom: cleanText(c.nom),
    codePostal: Array.isArray(c.codesPostaux) ? c.codesPostaux[0] || "" : "",
    codesPostaux: Array.isArray(c.codesPostaux) ? c.codesPostaux : [],
    epciCode: cleanText(c.codeEpci || c.epci?.code || "") || null,
    epciNom: cleanText(c.epci?.nom || "") || null,
    population: typeof c.population === "number" ? c.population : 0,
    lat: typeof c.centre?.coordinates?.[1] === "number" ? c.centre.coordinates[1] : 0,
    lon: typeof c.centre?.coordinates?.[0] === "number" ? c.centre.coordinates[0] : 0,
  }));

  return {
    deptInfo: deptInfo
      ? { ...deptInfo, code: cleanText(deptInfo.code || cleanDept).toUpperCase() }
      : { code: cleanDept, nom: `Département ${cleanDept}` },
    communesBase,
  };
}

async function processDepartment(deptCode) {
  const cleanDept = cleanText(deptCode).toUpperCase();
  const outDir = path.join(
    process.cwd(),
    "public",
    "data",
    `dept-${cleanDept.toLowerCase()}`
  );
  const communesDir = path.join(outDir, "communes");
  const indexPath = path.join(outDir, "index.json");
  const snapshotPath = path.join(
    process.cwd(),
    "data",
    "cache",
    `territoire-${cleanDept.toLowerCase()}.json`
  );

  const collectDate = new Date().toISOString().slice(0, 10);

  console.log(`Mise à jour territoriale (département ${cleanDept})...`);
  const [{ deptInfo, communesBase }, blocklist] = await Promise.all([
    fetchDeptBase(cleanDept),
    loadBlocklist(),
  ]);

  const previousByCollector = await loadPreviousByCollector(snapshotPath);
  // Commerces en dernier, seul : évite de cumuler les requêtes SIRENE/Overpass (429).
  const first = await runCollectors(
    COLLECTORS.filter((c) => c.name !== "commerces"),
    cleanDept,
    communesBase,
    previousByCollector
  );
  const last = await runCollectors(
    COLLECTORS.filter((c) => c.name === "commerces"),
    cleanDept,
    communesBase,
    previousByCollector
  );
  const results = new Map([...first.results, ...last.results]);
  const report = [...first.report, ...last.report];

  for (const col of COLLECTORS) {
    if (col.name === "mairies" || NO_FALLBACK_COLLECTORS.has(col.name)) continue;
    const currentMap = results.get(col.name);
    const prevMap = previousByCollector?.get(col.name);
    if ((!currentMap || currentMap.size === 0) && prevMap && prevMap.size > 0) {
      console.warn(
        `[${col.name}] résultat vide -> réutilisation du cache précédent (${prevMap.size} communes).`
      );
      results.set(col.name, prevMap);
    }
  }

  for (const r of report) {
    console.log(`[${r.name}] statut=${r.statut}, entrées=${r.count}`);
  }

  await rm(communesDir, { recursive: true, force: true });
  await mkdir(communesDir, { recursive: true });

  const nowIso = new Date().toISOString();
  const departementMeta = {
    code: cleanText(deptInfo.code || cleanDept).toUpperCase(),
    nom: deptInfo.nom || `Département ${cleanDept}`,
    totalCommunes: communesBase.length,
  };

  let totalServices = 0;
  const communesIndex = [];
  const snapshotCommunes = [];

  const sortedCommunes = [...communesBase].sort((a, b) =>
    a.nom.localeCompare(b.nom, "fr")
  );

  for (const c of sortedCommunes) {
    const communeCode = getCommuneCode(c);
    const mergedRaw = [];
    for (const [collectorName, byInsee] of results.entries()) {
      let items = byInsee.get(communeCode) || byInsee.get(c.code) || [];
      if (collectorName === "mairies" && items.length === 0) {
        items = [buildFallbackMairie(c, collectDate)];
      }
      for (const item of items) {
        const candidate = {
          ...item,
          codeInsee: cleanText(item.codeInsee || communeCode).toUpperCase(),
          collecteur: item.collecteur || collectorName,
        };
        if (isBlockedService(candidate, blocklist)) continue;
        mergedRaw.push(candidate);
      }
    }

    const dedupedRich = dedupeAndMergeByCategory(mergedRaw);
    const services = dedupeAndSortServices(dedupedRich);
    totalServices += services.length;

    const communePayload = {
      insee: communeCode,
      nom: c.nom,
      codePostal: c.codePostal,
      departementCode: departementMeta.code,
      departementNom: departementMeta.nom,
      epciCode: c.epciCode || null,
      epciNom: c.epciNom || null,
      lat: c.lat,
      lon: c.lon,
      services: services.map(compactServiceForPublic),
    };

    await writeJsonAtomic(
      path.join(communesDir, `${communeCode}.json`),
      communePayload
    );
    snapshotCommunes.push(communePayload);

    communesIndex.push({
      id: `${slugify(c.nom)}-${communeCode}`,
      insee: communeCode,
      nom: c.nom,
      codePostal: c.codePostal,
      departementCode: departementMeta.code,
      departementNom: departementMeta.nom,
      epciCode: c.epciCode || undefined,
      epciNom: c.epciNom || undefined,
      population: c.population,
      lat: c.lat,
      lon: c.lon,
      servicesCount: services.length,
    });
  }

  const nextDepartement = {
    ...departementMeta,
    totalServices,
  };

  const prevIndex = await readJsonIfExists(indexPath);
  const isSameIndex =
    prevIndex !== null &&
    JSON.stringify(prevIndex.departement ?? null) === JSON.stringify(nextDepartement) &&
    JSON.stringify(prevIndex.communes ?? null) === JSON.stringify(communesIndex);

  const indexUpdatedAt = isSameIndex && prevIndex?.updatedAt ? prevIndex.updatedAt : nowIso;

  if (!isSameIndex) {
    await writeJsonAtomic(indexPath, {
      updatedAt: indexUpdatedAt,
      departement: nextDepartement,
      communes: communesIndex,
    });
  } else {
    console.log(`[dept-${cleanDept}] index.json inchangé (updatedAt conservé).`);
  }

  const prevSnapshot = await readJsonIfExists(snapshotPath);
  const isSameSnapshot =
    prevSnapshot !== null &&
    JSON.stringify(prevSnapshot.departement ?? null) === JSON.stringify(departementMeta) &&
    JSON.stringify(prevSnapshot.communes ?? null) === JSON.stringify(snapshotCommunes);

  if (!isSameSnapshot) {
    await writeJsonAtomic(snapshotPath, {
      updatedAt: nowIso,
      departement: departementMeta,
      communes: snapshotCommunes,
    });
  } else {
    console.log(`[dept-${cleanDept}] snapshot cache inchangé.`);
  }

  console.log(
    `Département ${cleanDept} terminé : ${communesIndex.length} communes, ${totalServices} services.`
  );
}

async function main() {
  const departments = await resolveTargetDepartments(process.argv.slice(2));
  for (const deptCode of departments) {
    await processDepartment(deptCode);
  }
}

main().catch((err) => {
  console.error("Erreur fatale :", err);
  process.exit(1);
});
