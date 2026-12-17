import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { collectMairies } from "./collectors/mairies.mjs";
import { collectSante } from "./collectors/sante.mjs";
import { collectDecheteries } from "./collectors/decheteries.mjs";
import { collectGendarmerie } from "./collectors/gendarmerie.mjs";
import { collectLaPoste } from "./collectors/laposte.mjs";
import { collectFranceServices } from "./collectors/france-services.mjs";
import { collectServicePublic } from "./collectors/service-public.mjs";
import { collectCulture } from "./collectors/culture.mjs";
import { collectTourisme } from "./collectors/tourisme.mjs";

const GEO_BASE = "https://geo.api.gouv.fr";
const COLLECT_DATE = new Date().toISOString().slice(0, 10);

const COLLECTORS = [
  { name: "mairies", run: collectMairies, critical: true },
  { name: "sante", run: collectSante, critical: false },
  { name: "decheteries", run: collectDecheteries, critical: false },
  { name: "gendarmerie", run: collectGendarmerie, critical: false },
  { name: "laposte", run: collectLaPoste, critical: false },
  { name: "france-services", run: collectFranceServices, critical: false },
  { name: "service-public", run: collectServicePublic, critical: false },
  { name: "culture", run: collectCulture, critical: false },
  { name: "tourisme", run: collectTourisme, critical: false },
];

function cleanText(v) {
  return String(v ?? "").replace(/\s+/g, " ").trim();
}

function normalizeComparable(v) {
  return cleanText(v)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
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

async function fetchJson(url, { retries = 4, timeoutMs = 20000 } = {}) {
  let lastError = null;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          "User-Agent": "toutpres-unifie-territoire/1.0",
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
          console.warn(
            `[fetchJson] tentative ${attempt + 1}/${retries + 1} échouée (${err.message}), nouvel essai dans ${delayMs} ms`
          );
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
        console.warn(
          `[fetchJson] tentative ${attempt + 1}/${retries + 1} échouée (${wrapped.message}), nouvel essai dans ${delayMs} ms`
        );
        await sleep(delayMs);
        continue;
      }

      throw wrapped || lastError;
    }
  }

  throw lastError || new Error(`Échec fetchJson sur ${url}`);
}

async function writeJsonAtomic(filePath, data) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmpPath, JSON.stringify(data, null, 2) + "\n", "utf8");
  await rename(tmpPath, filePath);
}

async function resolveTargetDepartments(args) {
  const rawList = args.length > 0 ? args : [process.env.TERRITOIRE_DEPT || "80"];
  const cleaned = rawList
    .flatMap((a) => String(a).split(/[\s,]+/))
    .map((a) => cleanText(a))
    .filter(Boolean);

  if (cleaned.length === 0) {
    throw new Error("Indiquez au moins un code département (ex: 80, 62 59) ou 'all'.");
  }

  if (cleaned.some((a) => a.toLowerCase() === "all")) {
    const list = await fetchJson(`${GEO_BASE}/departements?fields=code,nom`);
    if (!Array.isArray(list) || list.length === 0) {
      throw new Error("Impossible de récupérer la liste des départements.");
    }
    return list.map((d) => cleanText(d.code)).filter(Boolean);
  }

  return Array.from(new Set(cleaned));
}

function compactSource(src) {
  if (!src) return undefined;
  if (typeof src === "string") return { type: src };
  if (typeof src === "object") {
    const out = {};
    if (src.type) out.type = src.type;
    if (src.url) out.url = src.url;
    return Object.keys(out).length ? out : undefined;
  }
  return undefined;
}

function compactServiceForPublic(srv) {
  const item = {};
  if (srv.idService || srv.id) item.idService = srv.idService || srv.id;
  if (srv.categorie) item.categorie = srv.categorie;
  if (srv.sousType) item.sousType = srv.sousType;
  if (srv.nom) item.nom = srv.nom;
  if (srv.adresse) item.adresse = srv.adresse;
  if (srv.implantationCommuneInsee) item.implantationCommuneInsee = srv.implantationCommuneInsee;
  if (srv.implantationCommuneNom) item.implantationCommuneNom = srv.implantationCommuneNom;
  if (srv.perimetreDesserte) item.perimetreDesserte = srv.perimetreDesserte;
  if (srv.telephone) item.telephone = srv.telephone;
  if (srv.siteWeb) item.siteWeb = srv.siteWeb;
  if (Array.isArray(srv.horaires) && srv.horaires.length > 0) item.horaires = srv.horaires;
  if (srv.horairesTexte) item.horairesTexte = srv.horairesTexte;
  if (srv.collectiviteCompetente) item.collectiviteCompetente = srv.collectiviteCompetente;
  if (srv.gestionnaire) item.gestionnaire = srv.gestionnaire;
  if (typeof srv.latitude === "number" && Number.isFinite(srv.latitude)) item.latitude = srv.latitude;
  if (typeof srv.longitude === "number" && Number.isFinite(srv.longitude)) item.longitude = srv.longitude;
  const src = compactSource(srv.source);
  if (src) item.source = src;
  return item;
}

function buildFallbackMairie(c) {
  return {
    id: `mairie-principale-${c.code}`,
    idService: `mairie-principale-${c.code}`,
    categorie: "Mairie & démarches",
    type: "mairie_principale",
    nom: `Mairie - ${c.nom}`,
    commune: c.nom,
    codeInsee: c.code,
    codePostal: c.codePostal || null,
    adresse: `${c.codePostal || ""} ${c.nom}`.trim(),
    implantationCommuneInsee: c.code,
    implantationCommuneNom: c.nom,
    communeStrict: true,
    gestionnaire: `Commune de ${c.nom}`,
    telephone: null,
    email: null,
    siteWeb: null,
    latitude: c.lat,
    longitude: c.lon,
    source: { type: "api_geo", url: "https://geo.api.gouv.fr/" },
    dateCollecte: COLLECT_DATE,
  };
}

function dedupeServices(items) {
  const seen = new Set();
  const out = [];
  for (const srv of items) {
    const key = [
      normalizeComparable(srv.nom),
      normalizeComparable(srv.adresse),
      cleanText(srv.implantationCommuneInsee || srv.codeInsee || ""),
    ].join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(srv);
  }
  return out;
}

async function fetchDeptBase(deptCode) {
  const [deptInfo, rawCommunes] = await Promise.all([
    fetchJson(`${GEO_BASE}/departements/${encodeURIComponent(deptCode)}?fields=code,nom`),
    fetchJson(
      `${GEO_BASE}/departements/${encodeURIComponent(
        deptCode
      )}/communes?fields=code,nom,codesPostaux,population,centre,codeEpci,epci&format=json`
    ),
  ]);

  const communesBase = (Array.isArray(rawCommunes) ? rawCommunes : []).map((c) => ({
    code: cleanText(c.code),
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
    deptInfo: deptInfo || { code: deptCode, nom: `Département ${deptCode}` },
    communesBase,
  };
}

async function processDepartment(deptCode) {
  const outDir = path.join(
    process.cwd(),
    "public",
    "data",
    `dept-${deptCode.toLowerCase()}`
  );
  const communesDir = path.join(outDir, "communes");

  console.log(`Mise à jour territoriale (département ${deptCode})...`);
  const { deptInfo, communesBase } = await fetchDeptBase(deptCode);

  const results = new Map();
  for (const collector of COLLECTORS) {
    try {
      const res = await collector.run(deptCode, communesBase);
      if (res instanceof Map) {
        results.set(collector.name, res);
      } else if (Array.isArray(res)) {
        const byInsee = new Map();
        for (const item of res) {
          const code = cleanText(item?.codeInsee || item?.implantationCommuneInsee || "");
          if (!code) continue;
          const list = byInsee.get(code) || [];
          list.push(item);
          byInsee.set(code, list);
        }
        results.set(collector.name, byInsee);
      } else {
        results.set(collector.name, new Map());
      }

      const mapRef = results.get(collector.name);
      let countItems = 0;
      for (const arr of mapRef.values()) {
        if (Array.isArray(arr)) countItems += arr.length;
      }
      console.log(
        `[${collector.name}] ${countItems} fiches rattachées sur ${mapRef.size} communes.`
      );
    } catch (err) {
      console.warn(
        `[${collector.name}] Erreur :`,
        err instanceof Error ? err.message : err
      );
      if (collector.critical) throw err;
      results.set(collector.name, new Map());
    }
  }

  await rm(communesDir, { recursive: true, force: true });
  await mkdir(communesDir, { recursive: true });

  const updatedAt = new Date().toISOString();
  const departementMeta = {
    code: deptInfo.code || deptCode,
    nom: deptInfo.nom || `Département ${deptCode}`,
    totalCommunes: communesBase.length,
  };

  let totalServices = 0;
  const communesIndex = [];

  const sortedCommunes = [...communesBase].sort((a, b) =>
    a.nom.localeCompare(b.nom, "fr")
  );

  for (const c of sortedCommunes) {
    const mergedRaw = [];
    for (const [collectorName, byInsee] of results.entries()) {
      let items = byInsee.get(c.code) || [];
      if (collectorName === "mairies" && items.length === 0) {
        items = [buildFallbackMairie(c)];
      }
      for (const item of items) {
        mergedRaw.push({
          ...item,
          collecteur: item.collecteur || collectorName,
        });
      }
    }

    const services = dedupeServices(mergedRaw);
    totalServices += services.length;

    await writeJsonAtomic(path.join(communesDir, `${c.code}.json`), {
      insee: c.code,
      nom: c.nom,
      codePostal: c.codePostal,
      departementCode: departementMeta.code,
      departementNom: departementMeta.nom,
      epciCode: c.epciCode || null,
      epciNom: c.epciNom || null,
      lat: c.lat,
      lon: c.lon,
      services: services.map(compactServiceForPublic),
    });

    communesIndex.push({
      id: `${slugify(c.nom)}-${c.code}`,
      insee: c.code,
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

  await writeJsonAtomic(path.join(outDir, "index.json"), {
    updatedAt,
    departement: {
      ...departementMeta,
      totalServices,
    },
    communes: communesIndex,
  });

  console.log(
    `Département ${deptCode} terminé : ${communesIndex.length} communes, ${totalServices} services.`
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
