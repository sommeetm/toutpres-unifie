export function cleanText(val) {
  return String(val ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function slugify(str) {
  return cleanText(str)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function normalizeKeyPart(val) {
  return cleanText(val)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[-'’]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function formatPhoneFr(raw) {
  if (!raw) return "";
  const digits = String(raw).replace(/\D/g, "");
  let national = digits;
  if (digits.startsWith("33") && digits.length === 11) {
    national = "0" + digits.slice(2);
  }
  if (national.length === 10) {
    return national.match(/.{1,2}/g).join(" ");
  }
  return cleanText(raw);
}

function normalizeUrlCandidate(val) {
  const s = cleanText(val);
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  if (/^[\w.-]+\.[a-z]{2,}(\/.*)?$/i.test(s)) return `https://${s}`;
  return "";
}

export function extractSiteWeb(raw) {
  if (!raw) return "";
  if (typeof raw === "string") {
    const direct = normalizeUrlCandidate(raw);
    if (direct) return direct;
    try {
      return extractSiteWeb(JSON.parse(raw));
    } catch {
      return "";
    }
  }
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      const candidate = extractSiteWeb(entry);
      if (candidate) return candidate;
    }
    return "";
  }
  if (typeof raw === "object") {
    for (const key of ["valeur", "url", "lien", "site", "href"]) {
      if (typeof raw[key] === "string") {
        const candidate = normalizeUrlCandidate(raw[key]);
        if (candidate) return candidate;
      }
    }
  }
  return "";
}

export function extractEmail(raw) {
  if (!raw) return "";
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      return trimmed.toLowerCase();
    }
    try {
      return extractEmail(JSON.parse(trimmed));
    } catch {
      const match = trimmed.match(/[^\s@,;<>"]+@[^\s@,;<>"]+\.[a-z]{2,}/i);
      return match ? match[0].toLowerCase() : "";
    }
  }
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      const found = extractEmail(entry);
      if (found) return found;
    }
    return "";
  }
  if (typeof raw === "object") {
    for (const key of ["valeur", "courriel", "email", "mail", "adresse"]) {
      if (typeof raw[key] === "string") {
        const found = extractEmail(raw[key]);
        if (found) return found;
      }
    }
  }
  return "";
}

export function formatHeureCourte(val) {
  if (!val) return "";
  const m = cleanText(val).match(/^(\d{1,2})[:hH](\d{2})(?::\d{2})?$/);
  if (!m) return cleanText(val);
  return `${m[1].padStart(2, "0")}h${m[2]}`;
}

export function extractHoraires(raw) {
  if (!raw) return [];
  let parsed = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return trimmed
        .split(/\n|;|\|/)
        .map((s) => cleanText(s))
        .filter(Boolean)
        .slice(0, 12);
    }
  }

  const lines = [];
  const pushEntry = (entry) => {
    if (!entry) return;
    if (typeof entry === "string") {
      const c = cleanText(entry);
      if (c) lines.push(c);
      return;
    }
    if (Array.isArray(entry)) {
      for (const sub of entry) pushEntry(sub);
      return;
    }
    if (typeof entry === "object") {
      const jourDebut = cleanText(
        entry.nom_jour_debut ??
          entry.jour_debut ??
          entry.nom_jour ??
          entry.jour ??
          ""
      );
      const jourFinStr = cleanText(entry.nom_jour_fin ?? entry.jour_fin ?? "");
      const jourFin =
        jourFinStr && jourFinStr !== jourDebut ? `au ${jourFinStr}` : "";
      const jour = [jourDebut, jourFin].filter(Boolean).join(" ");

      const h1Debut = formatHeureCourte(
        entry.valeur_heure_debut_1 ?? entry.heure_debut_1 ?? entry.debut_1
      );
      const h1Fin = formatHeureCourte(
        entry.valeur_heure_fin_1 ?? entry.heure_fin_1 ?? entry.fin_1
      );
      const h2Debut = formatHeureCourte(
        entry.valeur_heure_debut_2 ?? entry.heure_debut_2 ?? entry.debut_2
      );
      const h2Fin = formatHeureCourte(
        entry.valeur_heure_fin_2 ?? entry.heure_fin_2 ?? entry.fin_2
      );

      const plage1 = h1Debut && h1Fin ? `${h1Debut} - ${h1Fin}` : "";
      const plage2 = h2Debut && h2Fin ? `${h2Debut} - ${h2Fin}` : "";
      const heures =
        [plage1, plage2].filter(Boolean).join(" / ") ||
        cleanText(entry.heures ?? entry.horaires ?? "");

      const txt = cleanText([jour, heures].filter(Boolean).join(" : "));
      if (txt) lines.push(txt);
    }
  };

  if (Array.isArray(parsed)) {
    for (const item of parsed) pushEntry(item);
  } else if (typeof parsed === "object") {
    pushEntry(parsed);
  }

  return Array.from(new Set(lines)).slice(0, 12);
}

export function formatServicePublicAddress(rawAdresse) {
  if (!rawAdresse) return "";
  try {
    const adresses =
      typeof rawAdresse === "string" ? JSON.parse(rawAdresse) : rawAdresse;
    const a = Array.isArray(adresses) ? adresses[0] : adresses;
    if (!a || typeof a !== "object") return "";
    const voie = cleanText(
      a.voie ??
        a.nom_voie ??
        [a.type_voie, a.libelle_voie].filter(Boolean).join(" ")
    );
    return cleanText(
      [
        a.numero_voie,
        voie,
        a.complement1,
        a.lieu_dit,
        a.code_postal,
        a.nom_commune,
      ]
        .filter(Boolean)
        .join(" ")
    );
  } catch {
    return "";
  }
}
```[cite: 19]

---

### `scripts/territoire/lib/io.mjs`

```js
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { cleanText, normalizeKeyPart } from "./formatters.mjs";

const DEFAULT_CACHE_DIR = path.join(process.cwd(), ".cache", "territoire");

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getCacheFilePath(namespace, key, cacheDir = DEFAULT_CACHE_DIR) {
  const hash = crypto.createHash("sha256").update(key).digest("hex");
  return path.join(cacheDir, namespace, `${hash}.json`);
}

export async function readCache(
  namespace,
  key,
  { maxAgeMs = 24 * 3600 * 1000, cacheDir = DEFAULT_CACHE_DIR } = {}
) {
  const filePath = getCacheFilePath(namespace, key, cacheDir);
  try {
    const raw = await fs.readFile(filePath, "utf-8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.savedAt !== "number" || !("data" in parsed)) {
      return null;
    }
    if (Date.now() - parsed.savedAt > maxAgeMs) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

export async function writeCache(
  namespace,
  key,
  data,
  { cacheDir = DEFAULT_CACHE_DIR } = {}
) {
  const filePath = getCacheFilePath(namespace, key, cacheDir);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const payload = JSON.stringify({ savedAt: Date.now(), data });
  await fs.writeFile(filePath, payload, "utf-8");
}

export async function fetchWithRetry(
  url,
  {
    retries = 3,
    timeoutMs = 20000,
    label = "API",
    fetchOptions = {},
    cacheNamespace = null,
    cacheKey = null,
    cacheMaxAgeMs = 24 * 3600 * 1000,
  } = {}
) {
  if (cacheNamespace) {
    const effectiveKey =
      cacheKey ||
      `${fetchOptions.method || "GET"}:${url}:${fetchOptions.body || ""}`;
    const cached = await readCache(cacheNamespace, effectiveKey, {
      maxAgeMs: cacheMaxAgeMs,
    });
    if (cached !== null) {
      return {
        ok: true,
        fromCache: true,
        json: async () => cached,
        text: async () => JSON.stringify(cached),
      };
    }
  }

  let lastError;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        ...fetchOptions,
        headers: {
          Accept: "application/json",
          "User-Agent": "ToutPresTerritoire/0.2",
          ...(fetchOptions.headers || {}),
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        if (res.status === 429 && attempt < retries) {
          await sleep(2000 * attempt);
        }
        throw new Error(`${label} HTTP ${res.status}`);
      }
      const data = await res.json();
      if (cacheNamespace) {
        const effectiveKey =
          cacheKey ||
          `${fetchOptions.method || "GET"}:${url}:${fetchOptions.body || ""}`;
        await writeCache(cacheNamespace, effectiveKey, data);
      }
      return {
        ok: true,
        fromCache: false,
        json: async () => data,
        text: async () => JSON.stringify(data),
      };
    } catch (err) {
      lastError = err;
      console.warn(
        `${label} : tentative ${attempt}/${retries} échouée (${err.message})`
      );
      if (attempt < retries) {
        await sleep(1200 * attempt);
      }
    }
  }
  throw lastError;
}

export async function fetchTextWithRetry(
  url,
  {
    retries = 3,
    timeoutMs = 45000,
    label = "CSV/Text",
    fetchOptions = {},
    cacheNamespace = null,
    cacheKey = null,
    cacheMaxAgeMs = 7 * 24 * 3600 * 1000,
  } = {}
) {
  if (cacheNamespace) {
    const effectiveKey =
      cacheKey ||
      `${fetchOptions.method || "GET"}:${url}:${fetchOptions.body || ""}`;
    const cached = await readCache(cacheNamespace, effectiveKey, {
      maxAgeMs: cacheMaxAgeMs,
    });
    if (typeof cached === "string") {
      return {
        ok: true,
        fromCache: true,
        text: async () => cached,
      };
    }
  }

  let lastError;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        ...fetchOptions,
        headers: {
          Accept: "text/csv,text/plain,*/*",
          "User-Agent": "ToutPresTerritoire/0.2",
          ...(fetchOptions.headers || {}),
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        if (res.status === 429 && attempt < retries) {
          await sleep(2000 * attempt);
        }
        throw new Error(`${label} HTTP ${res.status}`);
      }
      const text = await res.text();
      if (cacheNamespace) {
        const effectiveKey =
          cacheKey ||
          `${fetchOptions.method || "GET"}:${url}:${fetchOptions.body || ""}`;
        await writeCache(cacheNamespace, effectiveKey, text);
      }
      return {
        ok: true,
        fromCache: false,
        text: async () => text,
      };
    } catch (err) {
      lastError = err;
      console.warn(
        `${label} : tentative ${attempt}/${retries} échouée (${err.message})`
      );
      if (attempt < retries) {
        await sleep(1500 * attempt);
      }
    }
  }
  throw lastError;
}

export async function fetchTerritoireBase(deptCode) {
  const [deptInfo, rawCommunes] = await Promise.all([
    fetchWithRetry(
      `https://geo.api.gouv.fr/departements/${encodeURIComponent(
        deptCode
      )}?fields=nom,code`,
      {
        label: `API Géo (dept ${deptCode})`,
        cacheNamespace: "geo-dept",
        cacheMaxAgeMs: 7 * 24 * 3600 * 1000,
      }
    )
      .then((r) => r.json())
      .catch(() => ({ code: deptCode, nom: `Département ${deptCode}` })),
    fetchWithRetry(
      `https://geo.api.gouv.fr/departements/${encodeURIComponent(
        deptCode
      )}/communes?fields=nom,code,codesPostaux,population,centre,epci&format=json`,
      {
        label: `API Géo (communes ${deptCode})`,
        cacheNamespace: "geo-communes",
        cacheMaxAgeMs: 7 * 24 * 3600 * 1000,
      }
    ).then((r) => r.json()),
  ]);

  if (!Array.isArray(rawCommunes) || rawCommunes.length === 0) {
    throw new Error(
      `API Géo : aucune commune reçue pour le département ${deptCode}`
    );
  }

  const epcisCatalog = new Map();
  const groupementsByInsee = new Map();

  const communesBase = rawCommunes.map((c) => {
    const lon = c.centre?.coordinates?.[0] ?? null;
    const lat = c.centre?.coordinates?.[1] ?? null;
    const codesPostaux =
      Array.isArray(c.codesPostaux) && c.codesPostaux.length > 0
        ? c.codesPostaux
        : [`${deptCode}000`];

    const epciCode = cleanText(c.epci?.code || "");
    const epciNom = cleanText(c.epci?.nom || "");

    if (epciCode) {
      const existingGroupements = groupementsByInsee.get(c.code) || [];
      if (
        !existingGroupements.some(
          (g) =>
            g.id === epciCode ||
            normalizeKeyPart(g.nom) === normalizeKeyPart(epciNom)
        )
      ) {
        existingGroupements.unshift({
          id: epciCode,
          nom: epciNom,
          nature: "EPCI",
          competences: [],
        });
        groupementsByInsee.set(c.code, existingGroupements);
      }

      if (!epcisCatalog.has(epciCode)) {
        epcisCatalog.set(epciCode, {
          code: epciCode,
          nom: epciNom,
          nature: "EPCI",
          communesMembresInsee: [c.code],
          competences: [],
          servicesIntercommunaux: [],
        });
      } else {
        const entry = epcisCatalog.get(epciCode);
        if (!entry.nom && epciNom) entry.nom = epciNom;
        if (!entry.communesMembresInsee.includes(c.code)) {
          entry.communesMembresInsee.push(c.code);
        }
      }
    }

    return {
      code: c.code,
      nom: cleanText(c.nom),
      codePostal: codesPostaux[0],
      codesPostaux,
      epciCode,
      epciNom,
      groupements: groupementsByInsee.get(c.code) || [],
      population: c.population || 0,
      lat: typeof lat === "number" ? Number(lat.toFixed(5)) : null,
      lon: typeof lon === "number" ? Number(lon.toFixed(5)) : null,
    };
  });

  return { deptInfo, communesBase, epcisCatalog };
}

export async function writeJsonAtomic(targetPath, payload) {
  const serialized = JSON.stringify(payload, null, 2) + "\n";
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;

  try {
    await fs.writeFile(tempPath, serialized, "utf-8");
    const tmpContent = await fs.readFile(tempPath, "utf-8");
    const tmpParsed = JSON.parse(tmpContent);
    if (
      !Array.isArray(tmpParsed.communes) ||
      tmpParsed.communes.length !== payload.communes.length
    ) {
      throw new Error(
        "Échec de vérification d'intégrité sur le fichier temporaire."
      );
    }
    await fs.rename(tempPath, targetPath);
  } catch (err) {
    await fs.unlink(tempPath).catch(() => {});
    throw err;
  }
}
```[cite: 18]

---

### `scripts/territoire/lib/runner.mjs`

```js
import { readFile } from "node:fs/promises";
import { slugify } from "./formatters.mjs";

const PRIORITE_CATEGORIES = {
  "Mairie & démarches": 0,
  "Santé": 1,
  "Santé & urgences": 1,
  "France Services": 2,
  "Gendarmerie & police": 3,
  "La Poste": 4,
  "Déchèterie": 5,
  "Bibliothèque & culture": 6,
  "Culture": 6,
  "Tourisme": 7,
  "Tourisme & accueil": 7,
  "Service public": 8,
};

function withTimeout(promise, ms, name) {
  let timerId;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(
      () => reject(new Error(`${name} : délai dépassé (${ms} ms)`)),
      ms
    );
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    clearTimeout(timerId);
  });
}

function countMapItems(mapByInsee) {
  if (!(mapByInsee instanceof Map)) return 0;
  let total = 0;
  for (const list of mapByInsee.values()) {
    if (Array.isArray(list)) total += list.length;
  }
  return total;
}

export async function loadPreviousByCollector(sourceJsonPath) {
  const byCollector = new Map();
  try {
    const raw = await readFile(sourceJsonPath, "utf8");
    const prev = JSON.parse(raw);

    for (const commune of prev.communes || []) {
      const insee = commune?.insee;
      if (!insee) continue;

      for (const srv of commune.services || []) {
        const collectorName = srv?.collecteur;
        if (!collectorName) continue;

        if (!byCollector.has(collectorName)) {
          byCollector.set(collectorName, new Map());
        }
        const byInsee = byCollector.get(collectorName);
        if (!byInsee.has(insee)) {
          byInsee.set(insee, []);
        }
        byInsee.get(insee).push(srv);
      }
    }
  } catch {
    // Fichier complet absent : pas de repli disponible
  }
  return byCollector;
}

export async function runCollectors(
  collectors,
  deptCode,
  communesBase,
  previousByCollector
) {
  const settled = await Promise.allSettled(
    collectors.map((collector) =>
      withTimeout(
        collector.run(deptCode, communesBase),
        collector.timeoutMs ?? 300_000,
        collector.name
      )
    )
  );

  const results = new Map();
  const report = [];

  settled.forEach((outcome, index) => {
    const { name, critical } = collectors[index];
    const prevMap = previousByCollector.get(name) || new Map();
    const prevCount = countMapItems(prevMap);

    if (outcome.status === "rejected") {
      if (prevCount === 0) {
        throw new Error(
          `[${name}] échec sans cache de repli disponible : ${outcome.reason?.message || "erreur"}`
        );
      }
      if (critical && prevCount === 0) {
        throw outcome.reason;
      }
      console.warn(
        `[Runner] ${name} en échec (${outcome.reason?.message || "erreur"}) -> repli sur cache précédent (${prevCount} entrées).`
      );
      results.set(name, prevMap);
      report.push({ name, statut: "repli-erreur", count: prevCount });
      return;
    }

    const currentMap = outcome.value instanceof Map ? outcome.value : new Map();
    const currentCount = countMapItems(currentMap);

    const skipVolumeGuard =
      name === "laposte" || name === "culture" || name === "tourisme";

    if (
      !skipVolumeGuard &&
      prevCount > 50 &&
      currentCount < prevCount * 0.7
    ) {
      console.warn(
        `[Runner] ${name} : volume anormal (${currentCount} vs ${prevCount} précédents, baisse > 30 %) -> repli sur cache précédent.`
      );
      results.set(name, prevMap);
      report.push({ name, statut: "repli-volume", count: prevCount });
      return;
    }

    results.set(name, currentMap);
    report.push({ name, statut: "ok", count: currentCount });
  });

  return { results, report };
}

export function dedupeAndSortServices(services) {
  const seen = new Map();

  for (const srv of services) {
    const key =
      (srv.idService && String(srv.idService).trim()) ||
      [
        srv.categorie || "",
        srv.codeInsee || "",
        slugify(srv.nom || ""),
        srv.codePostal || "",
      ].join("|");

    const existing = seen.get(key);
    if (!existing) {
      seen.set(key, srv);
    } else {
      const existingSources = Array.isArray(existing.sources) ? existing.sources : [];
      const incomingSources = Array.isArray(srv.sources) ? srv.sources : [];
      const mergedSources = [...existingSources];

      for (const src of incomingSources) {
        if (
          !mergedSources.some(
            (s) => s?.type === src?.type && s?.url === src?.url
          )
        ) {
          mergedSources.push(src);
        }
      }

      const preferred =
        incomingSources.length > existingSources.length ? srv : existing;

      seen.set(key, {
        ...existing,
        ...preferred,
        telephone: existing.telephone || srv.telephone || null,
        siteWeb: existing.siteWeb || srv.siteWeb || null,
        horaires:
          existing.horaires && existing.horaires.length > 0
            ? existing.horaires
            : srv.horaires,
        horairesTexte: existing.horairesTexte || srv.horairesTexte || null,
        sousType: existing.sousType || srv.sousType || null,
        sources: mergedSources,
      });
    }
  }

  return Array.from(seen.values()).sort((a, b) => {
    const prioA = PRIORITE_CATEGORIES[a.categorie] ?? 50;
    const prioB = PRIORITE_CATEGORIES[b.categorie] ?? 50;
    if (prioA !== prioB) return prioA - prioB;

    const typeCmp = String(a.type || "").localeCompare(String(b.type || ""), "fr");
    if (typeCmp !== 0) return typeCmp;

    return String(a.nom || "").localeCompare(String(b.nom || ""), "fr");
  });
}
```[cite: 17]

---

### `scripts/territoire/lib/ban.mjs`

```js
import { cleanText } from "./formatters.mjs";
import { fetchWithRetry } from "./io.mjs";

export async function geocodeAndVerifyCommune({
  adresse,
  codeInsee,
  codePostalFallback = null,
}) {
  const query = cleanText(adresse);
  if (!query) {
    return {
      valide: false,
      adresseNormalisee: null,
      codePostal: codePostalFallback,
      latitude: null,
      longitude: null,
    };
  }

  try {
    const params = new URLSearchParams({
      q: query,
      limit: "3",
    });
    if (codeInsee) {
      params.set("citycode", codeInsee);
    }
    const url = `https://data.geopf.fr/geocodage/search?${params.toString()}`;
    const res = await fetchWithRetry(url, {
      retries: 1,
      timeoutMs: 6000,
      label: `BAN Geocodage (${codeInsee || "sans-insee"})`,
      cacheNamespace: "ban-geocodage",
      cacheMaxAgeMs: 14 * 24 * 3600 * 1000,
    });
    const json = await res.json();
    const features = Array.isArray(json.features) ? json.features : [];
    const matching = features.find((f) => {
      const props = f?.properties || {};
      return !codeInsee || cleanText(props.citycode) === cleanText(codeInsee);
    });

    if (!matching) {
      return {
        valide: false,
        adresseNormalisee: query,
        codePostal: codePostalFallback,
        latitude: null,
        longitude: null,
      };
    }

    const props = matching.properties || {};
    const coords = matching.geometry?.coordinates;
    const lon =
      Array.isArray(coords) && typeof coords[0] === "number" ? coords[0] : null;
    const lat =
      Array.isArray(coords) && typeof coords[1] === "number" ? coords[1] : null;

    return {
      valide: true,
      adresseNormalisee: cleanText(props.label || query),
      codePostal: cleanText(props.postcode || codePostalFallback || "") || null,
      latitude: lat !== null ? Number(lat.toFixed(6)) : null,
      longitude: lon !== null ? Number(lon.toFixed(6)) : null,
    };
  } catch {
    return {
      valide: false,
      adresseNormalisee: query,
      codePostal: codePostalFallback,
      latitude: null,
      longitude: null,
    };
  }
}
