import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { cleanText, normalizeKeyPart } from "./formatters.mjs";

const DEFAULT_CACHE_DIR = path.resolve(
  process.env.TERRITOIRE_CACHE_DIR || path.join(process.cwd(), ".cache", "territoire")
);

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
        const retryable = [408, 429, 500, 502, 503, 504].includes(res.status);
        const err = new Error(`${label} HTTP ${res.status}`);
        if (retryable && attempt < retries) {
          lastError = err;
          const retryAfter = Number(res.headers.get("retry-after")) * 1000;
          const delay =
            Number.isFinite(retryAfter) && retryAfter > 0
              ? retryAfter
              : 3000 * 2 ** (attempt - 1);
          const cappedDelay = Math.min(delay, 30000) + Math.floor(Math.random() * 500);
          console.warn(`${label} HTTP ${res.status} : nouvel essai dans ${cappedDelay} ms`);
          await sleep(cappedDelay);
          continue;
        }
        throw err;
      }

      const rawText = await res.text();
      const trimmed = rawText.trim();
      if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
        throw new Error(`${label} réponse non-JSON (${trimmed.slice(0, 60)})`);
      }

      const data = JSON.parse(trimmed);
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
        await sleep(1500 * attempt);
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
  const cleanDept = cleanText(deptCode).toUpperCase();
  const [deptInfo, rawCommunes] = await Promise.all([
    fetchWithRetry(
      `https://geo.api.gouv.fr/departements/${encodeURIComponent(
        cleanDept
      )}?fields=nom,code`,
      {
        label: `API Géo (dept ${cleanDept})`,
        cacheNamespace: "geo-dept",
        cacheMaxAgeMs: 7 * 24 * 3600 * 1000,
      }
    )
      .then((r) => r.json())
      .catch(() => ({ code: cleanDept, nom: `Département ${cleanDept}` })),
    fetchWithRetry(
      `https://geo.api.gouv.fr/departements/${encodeURIComponent(
        cleanDept
      )}/communes?fields=nom,code,codesPostaux,population,centre,epci&format=json`,
      {
        label: `API Géo (communes ${cleanDept})`,
        cacheNamespace: "geo-communes",
        cacheMaxAgeMs: 7 * 24 * 3600 * 1000,
      }
    ).then((r) => r.json()),
  ]);

  if (!Array.isArray(rawCommunes) || rawCommunes.length === 0) {
    throw new Error(
      `API Géo : aucune commune reçue pour le département ${cleanDept}`
    );
  }

  const epcisCatalog = new Map();
  const groupementsByInsee = new Map();

  const communesBase = rawCommunes.map((c) => {
    const code = cleanText(c.code).toUpperCase();
    const lon = c.centre?.coordinates?.[0] ?? null;
    const lat = c.centre?.coordinates?.[1] ?? null;
    const codesPostaux =
      Array.isArray(c.codesPostaux) && c.codesPostaux.length > 0
        ? c.codesPostaux
        : [`${cleanDept}000`];

    const epciCode = cleanText(c.epci?.code || "");
    const epciNom = cleanText(c.epci?.nom || "");

    if (epciCode) {
      const existingGroupements = groupementsByInsee.get(code) || [];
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
        groupementsByInsee.set(code, existingGroupements);
      }

      if (!epcisCatalog.has(epciCode)) {
        epcisCatalog.set(epciCode, {
          code: epciCode,
          nom: epciNom,
          nature: "EPCI",
          communesMembresInsee: [code],
          competences: [],
          servicesIntercommunaux: [],
        });
      } else {
        const entry = epcisCatalog.get(epciCode);
        if (!entry.nom && epciNom) entry.nom = epciNom;
        if (!entry.communesMembresInsee.includes(code)) {
          entry.communesMembresInsee.push(code);
        }
      }
    }

    return {
      code,
      nom: cleanText(c.nom),
      codePostal: codesPostaux[0],
      codesPostaux,
      epciCode,
      epciNom,
      groupements: groupementsByInsee.get(code) || [],
      population: c.population || 0,
      lat: typeof lat === "number" ? Number(lat.toFixed(5)) : null,
      lon: typeof lon === "number" ? Number(lon.toFixed(5)) : null,
    };
  });

  return {
    deptInfo: deptInfo
      ? { ...deptInfo, code: cleanText(deptInfo.code || cleanDept).toUpperCase() }
      : { code: cleanDept, nom: `Département ${cleanDept}` },
    communesBase,
    epcisCatalog,
  };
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
