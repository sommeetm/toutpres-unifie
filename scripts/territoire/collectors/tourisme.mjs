// collectors/tourisme.mjs : DATAtourisme + Atout France + SIRENE (55.xx + chambres d'hôtes) + OpenStreetMap + vignettes Wikimedia Commons
import fs from "node:fs/promises";
import path from "node:path";
import {
  cleanText,
  extractEmail,
  extractSiteWeb,
  formatPhoneFr,
  normalizeKeyPart as norm,
  slugify,
} from "../lib/formatters.mjs";
import { geocodeAndVerifyCommune } from "../lib/ban.mjs";
import { fetchWithRetry, sleep } from "../lib/io.mjs";
import { resolveCommuneByCoords } from "../lib/commune-resolver.mjs";
import { haversineKm } from "../lib/proximite.mjs";

const LABEL = "Tourisme";
const TODAY = new Date().toISOString().slice(0, 10);
const CACHE_DIR = path.join(process.cwd(), ".cache", "territoire");
const MIN_DIRECT = 60;
const CONCURRENCY = 5;

const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const overpassDeadEndpoints = new Set();

function km(lat1, lon1, lat2, lon2) {
  if (
    typeof lat1 !== "number" ||
    typeof lon1 !== "number" ||
    typeof lat2 !== "number" ||
    typeof lon2 !== "number" ||
    !Number.isFinite(lat1) ||
    !Number.isFinite(lon1) ||
    !Number.isFinite(lat2) ||
    !Number.isFinite(lon2)
  ) {
    return Number.POSITIVE_INFINITY;
  }
  return haversineKm(lat1, lon1, lat2, lon2);
}

async function getText(url, opts = {}) {
  const fetchOptions = opts.body
    ? {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          "User-Agent": "ToutPres-Territoire/1.0",
        },
        body: opts.body,
      }
    : undefined;

  const res = await fetchWithRetry(url, {
    retries: opts.retries ?? 2,
    timeoutMs: opts.timeoutMs ?? 15000,
    label: opts.label ?? url,
    ...(fetchOptions ? { fetchOptions } : {}),
    ...(opts.cacheNamespace ? { cacheNamespace: opts.cacheNamespace } : {}),
    ...(opts.cacheMaxAgeMs ? { cacheMaxAgeMs: opts.cacheMaxAgeMs } : {}),
  });
  return res.text();
}

async function getJson(url, opts = {}) {
  const text = await getText(url, opts);
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    throw new Error(
      `Réponse non-JSON (${trimmed.slice(0, 40).replace(/\s+/g, " ")})`
    );
  }
  return JSON.parse(trimmed);
}

function parseCsv(content, delimiter = ";") {
  const lines = String(content || "")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  if (lines.length === 0) return [];

  const splitLine = (line) => {
    const out = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delimiter && !inQuotes) {
        out.push(cur);
        cur = "";
      } else {
        cur += ch;
      }
    }
    out.push(cur);
    return out;
  };

  const firstLine = lines[0];
  const sep =
    delimiter === ";" && !firstLine.includes(";") && firstLine.includes(",")
      ? ","
      : delimiter;

  const headers = splitLine(firstLine).map((h) => h.trim());
  if (sep !== delimiter) {
    const splitWithSep = (line) => {
      const out = [];
      let cur = "";
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          if (inQuotes && line[i + 1] === '"') {
            cur += '"';
            i++;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (ch === sep && !inQuotes) {
          out.push(cur);
          cur = "";
        } else {
          cur += ch;
        }
      }
      out.push(cur);
      return out;
    };
    const h = splitWithSep(firstLine).map((x) => x.trim());
    return lines.slice(1).map((line) => {
      const cols = splitWithSep(line);
      const row = {};
      h.forEach((key, idx) => {
        row[key] = cols[idx] ?? "";
      });
      return row;
    });
  }

  return lines.slice(1).map((line) => {
    const cols = splitLine(line);
    const row = {};
    headers.forEach((h, idx) => {
      row[h] = cols[idx] ?? "";
    });
    return row;
  });
}

function formatErrorMessage(err) {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === "object" && "message" in err && err.message) {
    return String(err.message);
  }
  return String(err ?? "erreur inconnue");
}

// [nombre maximal par commune, rayon en km]
const QUOTAS = {
  office: [2, 45],
  maison_tourisme: [1, 45],
  hebergement: [3, 25],
  camping: [2, 35],
};

const ATOUT =
  "https://data.classement.atout-france.fr/static/exportHebergementsClasses/hebergements_classes.csv";
const DT_PAGE =
  "https://www.data.gouv.fr/datasets/datatourisme-la-plateforme-nationale-des-donnees-touristiques";

const SIRENE_TOURISME_NAF = [
  "55.10Z", // Hôtels et hébergement similaire
  "55.20Z", // Hébergement touristique et autre hébergement de courte durée
  "55.30Z", // Terrains de camping et parcs pour caravanes ou véhicules de loisirs
];

const SIRENE_EXTRA_QUERIES = [
  "chambres d hotes",
  "chambres d'hotes",
  "maison d hotes",
];

const ACRONYMS = new Set([
  "EPCI", "CC", "CA", "CU", "SNCF", "RATP", "CHU", "CHS", "EHPAD",
  "MSAP", "INSEE", "CPAM", "CAF", "URSSAF", "ZAC", "RN", "RD", "CD",
]);
const MINOR_WORDS = new Set([
  "le", "la", "les", "un", "une", "des", "du", "de", "d", "l",
  "au", "aux", "a", "en", "sur", "sous", "dans", "par", "pour", "avec", "et", "ou",
]);

export function formatTitleCaseFr(raw) {
  const cleaned = cleanText(String(raw ?? ""));
  if (!cleaned) return "";

  const isAllUpper =
    cleaned === cleaned.toUpperCase() && /[A-ZÀ-ÖØ-Þ]/.test(cleaned);

  const normalizeWord = (word, isFirst, isLast) => {
    const upper = word.toUpperCase();
    if (ACRONYMS.has(upper)) return upper;

    const lower = isAllUpper ? word.toLowerCase() : word;
    const lowerClean = lower
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();

    if (!isFirst && !isLast && MINOR_WORDS.has(lowerClean)) {
      return lower.toLowerCase();
    }
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  };

  const formatted = cleaned
    .split(/\s+/)
    .map((token, idx, arr) => {
      const isFirst = idx === 0;
      const isLast = idx === arr.length - 1;
      const elisionMatch = token.match(/^([a-zA-ZÀ-ÿ]+['’])(.+)$/);
      if (elisionMatch) {
        const prefix = elisionMatch[1];
        const rest = elisionMatch[2];
        const prefixNorm = prefix
          .slice(0, -1)
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase();
        const formattedPrefix =
          !isFirst && MINOR_WORDS.has(prefixNorm)
            ? `${prefixNorm}${prefix.slice(-1)}`
            : `${prefix.charAt(0).toUpperCase()}${prefix.slice(1).toLowerCase()}`;
        const formattedRest = rest
          .split("-")
          .map((part, pIdx, pArr) =>
            normalizeWord(part, false, isLast && pIdx === pArr.length - 1)
          )
          .join("-");
        return `${formattedPrefix}${formattedRest}`;
      }

      return token
        .split("-")
        .map((part, pIdx, pArr) =>
          normalizeWord(part, isFirst && pIdx === 0, isLast && pIdx === pArr.length - 1)
        )
        .join("-");
    })
    .join(" ");

  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

const OSM_DAYS = {
  Mo: "Lundi",
  Tu: "Mardi",
  We: "Mercredi",
  Th: "Jeudi",
  Fr: "Vendredi",
  Sa: "Samedi",
  Su: "Dimanche",
  PH: "Jours fériés",
};

function formatOpeningHoursFr(raw) {
  const cleaned = cleanText(String(raw ?? ""));
  if (!cleaned) return null;
  if (/^24\/7$/i.test(cleaned)) return "Ouvert 24h/24, 7j/7";

  const parts = cleaned
    .split(";")
    .map((segment) => segment.trim())
    .filter(Boolean)
    .map((segment) => {
      let s = segment;
      for (const [en, fr] of Object.entries(OSM_DAYS)) {
        s = s.replace(new RegExp(`\\b${en}\\b`, "g"), fr);
      }
      s = s
        .replace(/\boff\b|\bclosed\b/gi, "Fermé")
        .replace(/(\d{1,2}):(\d{2})/g, "$1h$2")
        .replace(/\s*-\s*/g, "–")
        .replace(/,/g, ", ");
      return s;
    });

  return parts.length ? parts.join(" · ") : cleaned;
}

// Exclut les réserves naturelles sans structure d'accueil
function isExcludedNatureArea(nom, classes = "") {
  const n = norm(nom);
  const c = norm(classes);
  if (/nature_reserve/.test(c) && !/visitor_centre|information|office/.test(c)) {
    return true;
  }
  if (
    /\b(reserve naturelle|site naturel|espace naturel sensible|marais|etang)\b/.test(n) &&
    !/\b(office|maison du tourisme|maison de la baie|centre d accueil|bureau d information|camping|gite|hotel|chambres? d hotes?)\b/.test(n)
  ) {
    return true;
  }
  return false;
}

function famille(nom, classes = "") {
  if (isExcludedNatureArea(nom, classes)) return null;
  const n = norm(nom);
  const c = norm(classes);
  if (/\bmaison du tourisme\b/.test(n)) return "maison_tourisme";
  if (
    /\b(office (de |du )?tourisme|bureau d (information touristique|accueil touristique)|maison de la baie)\b/.test(n) ||
    /touristinformationcenter|localtouristoffice|visitor_centre/.test(c)
  ) {
    return "office";
  }
  if (/\bcamping|campingandcaravanning|camp_site|55\.30z\b/.test(c) || /\bcamping\b/.test(n)) {
    return "camping";
  }
  if (
    /\b(guesthouse|selfcateringaccommodation|rentalaccommodation|hotel|guest_house|chalet|apartment|55\.10z|55\.20z|chambres d hotes|maison d hotes)\b|h[oô]tel/.test(c) ||
    /\b(hotel|gite|chambres? d hotes?|maison d hotes?|meuble de tourisme|residence de tourisme)\b/.test(n)
  ) {
    return "hebergement";
  }
  return null;
}

function detectSousType(nom, classes = "", fam = null) {
  const combined = `${norm(nom)} ${norm(classes)}`;
  if (/\bmaison du tourisme\b/.test(combined)) return "Maison du tourisme";
  if (
    /\b(office (de |du )?tourisme|bureau d (information|accueil) touristique|maison de la baie)\b/.test(combined) ||
    /touristinformationcenter|localtouristoffice|visitor_centre/.test(combined)
  ) {
    return "Office de tourisme";
  }
  if (/\bcamping\b|camp_site|55\.30z/.test(combined)) return "Camping";
  if (/\b(chambres? d hotes?|maison d hotes?|guesthouse|guest_house)\b/.test(combined)) {
    return "Chambres d'hôtes";
  }
  if (/\b(gite|meuble|selfcatering|rentalaccommodation|chalet|apartment|55\.20z)\b/.test(combined)) {
    return "Gîte / Meublé";
  }
  if (/\b(hotel|hotellerie|55\.10z)\b/.test(combined)) return "Hôtel";

  if (fam === "hebergement") return "Hébergement touristique";
  if (fam === "camping") return "Camping";
  if (fam === "office") return "Office de tourisme";
  if (fam === "maison_tourisme") return "Maison du tourisme";
  return null;
}

const nomCommune = (s) =>
  norm(s).replace(/\bst\b/g, "saint").replace(/\bste\b/g, "sainte").replace(/ cedex.*$/, "");
const num = (v) => (String(v ?? "").trim() && Number.isFinite(Number(v)) ? Number(v) : null);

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

async function resolveFreeThumbnail({ osmImage, wikimediaCommons, wikidata }, cache) {
  const rawRef = cleanText(osmImage || wikimediaCommons || "");
  let fileTitle = null;

  if (rawRef) {
    const fileMatch = rawRef.match(/(?:File|Fichier):([^#|?]+)/i);
    if (fileMatch) {
      fileTitle = `File:${decodeURIComponent(fileMatch[1]).replace(/_/g, " ").trim()}`;
    } else if (/^https?:\/\/commons\.wikimedia\.org\/wiki\/File:/i.test(rawRef)) {
      const name = rawRef.split("/wiki/")[1]?.split("?")[0];
      if (name) fileTitle = decodeURIComponent(name).replace(/_/g, " ");
    }
  }

  const cacheKey = fileTitle || (wikidata ? `wd:${wikidata}` : null);
  if (!cacheKey) return null;
  if (cache.has(cacheKey)) return cache.get(cacheKey);

  const task = (async () => {
    try {
      let resolvedFile = fileTitle;
      if (!resolvedFile && wikidata && /^Q\d+$/i.test(wikidata.trim())) {
        const wdId = wikidata.trim().toUpperCase();
        const wd = await getJson(
          `https://www.wikidata.org/wiki/Special:EntityData/${wdId}.json`,
          { retries: 0, timeoutMs: 6000 }
        );
        const imgName =
          wd?.entities?.[wdId]?.claims?.P18?.[0]?.mainsnak?.datavalue?.value;
        if (typeof imgName === "string" && imgName.trim()) {
          resolvedFile = `File:${imgName.trim()}`;
        }
      }
      if (!resolvedFile) return null;

      const apiUrl = `https://commons.wikimedia.org/w/api.php?action=query&titles=${encodeURIComponent(
        resolvedFile
      )}&prop=imageinfo&iiprop=url&iiurlwidth=320&format=json&origin=*`;
      const data = await getJson(apiUrl, { retries: 0, timeoutMs: 6000 });
      const pages = data?.query?.pages || {};
      const page = Object.values(pages)[0];
      const thumbUrl = page?.imageinfo?.[0]?.thumburl || null;
      return typeof thumbUrl === "string" && thumbUrl.startsWith("https://")
        ? thumbUrl
        : null;
    } catch {
      return null;
    }
  })();

  cache.set(cacheKey, task);
  return task;
}

async function fromDatatourisme(dept) {
  const meta = await getJson(
    "https://www.data.gouv.fr/api/1/datasets/datatourisme-la-plateforme-nationale-des-donnees-touristiques/",
    { timeoutMs: 30000 }
  );
  const url = meta.resources?.find((r) => /datatourisme.*hdf.*\.csv$/i.test(r.title || r.name || ""))?.url;
  if (!url) throw new Error("fichier DATAtourisme HDF introuvable");
  const rows = parseCsv(await getText(url, { timeoutMs: 180000 }));
  const keys = Object.keys(rows[0] || {});
  const col = (re) => keys.find((k) => re.test(k));
  const c = {
    nom: col(/^nom/i),
    types: col(/categorie/i),
    lat: col(/^latitude/i),
    lon: col(/^longitude/i),
    adresse: col(/^adresse/i),
    lieu: col(/code[_\s]postal/i),
    contacts: col(/contact/i),
    horaires: col(/ouverture|horaire|periode/i),
    photo: col(/photo|media|illustration|image/i),
  };
  if (!c.nom || !c.types || !c.lieu) {
    throw new Error(`colonnes inattendues : ${keys.join(", ")}`);
  }
  return rows.flatMap((r) => {
    const [codePostal = "", ville = ""] = String(r[c.lieu] || "").split("#");
    if (!codePostal.trim().startsWith(dept)) return [];
    const contacts = String(r[c.contacts] || "");
    const rawPhoto = c.photo ? String(r[c.photo] || "").match(/https?:\/\/[^\s#|<>]+/)?.[0] : null;
    return [{
      nom: formatTitleCaseFr(r[c.nom]),
      classes: r[c.types],
      codePostal: codePostal.trim(),
      ville: ville.trim(),
      adresse: cleanText(String(r[c.adresse] || "").replace(/<>|\||#/g, " ")),
      latitude: num(r[c.lat]),
      longitude: num(r[c.lon]),
      telephone: contacts.match(/(\+33|\b0)[\d .]{8,}\d/)?.[0],
      email: contacts.match(/[\w.+-]+@[\w-]+\.[\w.-]+/)?.[0],
      siteWeb: contacts.match(/https?:\/\/[^\s#|<>]+/)?.[0],
      horairesTexte: c.horaires ? cleanText(String(r[c.horaires] || "").replace(/<>|\||#/g, " ")) || null : null,
      imageUrl: rawPhoto || null,
      source: "datatourisme",
      url: DT_PAGE,
    }];
  });
}

async function fromAtout(dept) {
  let text = await getText(ATOUT, { timeoutMs: 45000 });
  if (text.includes("\uFFFD")) {
    const res = await fetch(ATOUT, { signal: AbortSignal.timeout(45000) });
    text = new TextDecoder("latin1").decode(await res.arrayBuffer());
  }
  const rows = parseCsv(text);
  const keys = Object.keys(rows[0] || {});
  const col = (re) => keys.find((k) => re.test(k));
  const c = {
    type: col(/typologie/i),
    nom: col(/nom[_\s]commercial/i),
    adresse: col(/^adresse/i),
    cp: col(/code[_\s]postal/i),
    ville: col(/^commune/i),
    site: col(/site/i),
  };
  if (!c.type || !c.nom || !c.cp) {
    throw new Error(`colonnes inattendues : ${keys.join(", ")}`);
  }
  return rows
    .filter((r) => String(r[c.cp] || "").trim().startsWith(dept) && /CAMPING|HÔTEL|HOTEL|HÉBERGEMENT|CHAMBRES/i.test(String(r[c.type] || "")))
    .map((r) => ({
      nom: formatTitleCaseFr(r[c.nom]),
      classes: r[c.type],
      codePostal: String(r[c.cp] || "").trim(),
      ville: r[c.ville],
      adresse: cleanText(r[c.adresse]),
      siteWeb: r[c.site] === "-" ? null : r[c.site],
      source: "atout_france",
      url: "https://www.data.gouv.fr/datasets/hebergements-touristiques-classes-en-france",
    }));
}

function extractSireneEtablissements(json, dept, seenKeys) {
  const out = [];
  const results = Array.isArray(json?.results) ? json.results : [];
  for (const unite of results) {
    const siege = unite.siege || {};
    const matchingList =
      Array.isArray(unite.matching_etablissements) &&
      unite.matching_etablissements.length > 0
        ? unite.matching_etablissements
        : [siege];

    for (const etab of matchingList) {
      if (etab.etat_administratif && etab.etat_administratif !== "A") continue;
      const deptEtab = cleanText(etab.departement || siege.departement || "");
      if (deptEtab && deptEtab !== dept) continue;

      const nomBrut = cleanText(
        etab.nom_commercial ||
          (Array.isArray(etab.liste_enseignes) && etab.liste_enseignes[0]) ||
          etab.enseigne ||
          unite.nom_complet ||
          unite.nom_raison_sociale ||
          ""
      );
      if (!nomBrut) continue;

      const naf = cleanText(
        etab.activite_principale || unite.activite_principale || ""
      );
      const codePostal = cleanText(etab.code_postal || siege.code_postal || "");
      const ville = cleanText(etab.libelle_commune || siege.libelle_commune || "");
      const adresse = cleanText(etab.adresse || siege.adresse || "");
      const siret = cleanText(etab.siret || "");
      const dedupeKey = siret || `${nomBrut.toLowerCase()}|${codePostal}|${ville.toLowerCase()}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      out.push({
        nom: formatTitleCaseFr(nomBrut),
        classes: `${naf} ${nomBrut}`.trim(),
        codePostal,
        ville,
        codeInsee: cleanText(etab.commune || siege.commune || ""),
        adresse,
        latitude: num(etab.latitude ?? siege.latitude),
        longitude: num(etab.longitude ?? siege.longitude),
        source: "sirene",
        url: siret
          ? `https://annuaire-entreprises.data.gouv.fr/etablissement/${siret}`
          : "https://recherche-entreprises.api.gouv.fr/",
      });
    }
  }
  return out;
}

async function fromSireneTourisme(dept) {
  const resultsOut = [];
  const seenKeys = new Set();
  const perPage = 25;
  const nafParam = SIRENE_TOURISME_NAF.join(",");

  for (let page = 1; page <= 40; page += 1) {
    const url = `https://recherche-entreprises.api.gouv.fr/search?departement=${encodeURIComponent(
      dept
    )}&activite_principale=${encodeURIComponent(
      nafParam
    )}&etat_administratif=A&page=${page}&per_page=${perPage}`;

    try {
      const res = await fetchWithRetry(url, {
        retries: 2,
        timeoutMs: 12000,
        label: `Tourisme SIRENE (${dept}, page=${page})`,
        cacheNamespace: "tourisme-sirene-v2",
        cacheMaxAgeMs: 24 * 3600 * 1000,
      });
      const json = await res.json();
      const extracted = extractSireneEtablissements(json, dept, seenKeys);
      resultsOut.push(...extracted);

      const totalPages = Number(json.total_pages || 1);
      const batchLen = Array.isArray(json.results) ? json.results.length : 0;
      if (batchLen === 0 || page >= totalPages) break;
    } catch {
      break;
    }
  }

  for (const q of SIRENE_EXTRA_QUERIES) {
    for (let page = 1; page <= 5; page += 1) {
      const url = `https://recherche-entreprises.api.gouv.fr/search?q=${encodeURIComponent(
        q
      )}&departement=${encodeURIComponent(
        dept
      )}&etat_administratif=A&page=${page}&per_page=${perPage}`;
      try {
        const res = await fetchWithRetry(url, {
          retries: 1,
          timeoutMs: 12000,
          label: `Tourisme SIRENE q="${q}" (${dept}, page=${page})`,
          cacheNamespace: "tourisme-sirene-q-v1",
          cacheMaxAgeMs: 24 * 3600 * 1000,
        });
        const json = await res.json();
        const extracted = extractSireneEtablissements(json, dept, seenKeys);
        resultsOut.push(...extracted);

        const totalPages = Number(json.total_pages || 1);
        const batchLen = Array.isArray(json.results) ? json.results.length : 0;
        if (batchLen === 0 || page >= totalPages) break;
      } catch {
        break;
      }
    }
  }

  return resultsOut;
}

function getOsmFallbackCachePath(dept) {
  return path.join(CACHE_DIR, `tourisme-osm-${String(dept || "").toLowerCase()}.json`);
}

async function readOsmFallbackCache(dept) {
  try {
    const raw = await fs.readFile(getOsmFallbackCachePath(dept), "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeOsmFallbackCache(dept, items) {
  try {
    await fs.mkdir(CACHE_DIR, { recursive: true });
    await fs.writeFile(
      getOsmFallbackCachePath(dept),
      JSON.stringify(items, null, 2),
      "utf8"
    );
  } catch {
    // Cache optionnel : ne pas faire échouer la collecte
  }
}

async function fromOsm(dept) {
  const query = `[out:json][timeout:45];area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="${dept}"]->.d;(nwr["tourism"="information"]["information"~"^(office|visitor_centre)$"](area.d);nwr["tourism"~"^(camp_site|hotel|guest_house|chalet|apartment)$"]["name"](area.d););out center tags;`;
  const body = new URLSearchParams({ data: query }).toString();
  let json = null;
  let last = null;

  for (const url of OVERPASS_ENDPOINTS) {
    if (overpassDeadEndpoints.has(url)) continue;
    try {
      json = await getJson(url, {
        body,
        retries: 0,
        timeoutMs: 55000,
        label: `Tourisme OSM (${dept})`,
        cacheNamespace: "tourisme-osm-v2",
        cacheMaxAgeMs: 24 * 3600 * 1000,
      });
      if (json && Array.isArray(json.elements)) break;
      json = null;
    } catch (err) {
      last = err;
      const msg = formatErrorMessage(err);
      console.warn(`[${LABEL} OSM] ${url} : ${msg}`);
      if (/\b(429|502|503|504|non-json|timeout|aborted|fetch failed)\b/i.test(msg)) {
        overpassDeadEndpoints.add(url);
      }
      await sleep(400);
    }
  }

  if (!json) {
    const cached = await readOsmFallbackCache(dept);
    if (cached.length > 0) {
      console.warn(
        `[${LABEL}] OpenStreetMap en échec (${formatErrorMessage(last)}) -> repli sur cache local (${cached.length} lieux)`
      );
      return cached;
    }
    throw last || new Error("Overpass indisponible");
  }

  const mapped = (json.elements || []).flatMap((el) => {
    const t = el.tags || {};
    if (!t.name || ["private", "no"].includes(t.access)) return [];
    return [{
      nom: formatTitleCaseFr(t.name),
      classes: t.information === "office" ? "TouristInformationCenter" : t.tourism || "",
      codePostal: cleanText(t["addr:postcode"] || ""),
      ville: cleanText(t["addr:city"] || ""),
      adresse: cleanText([t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" ")),
      latitude: el.lat ?? el.center?.lat,
      longitude: el.lon ?? el.center?.lon,
      telephone: t.phone || t["contact:phone"],
      email: t.email || t["contact:email"],
      siteWeb: t.website || t["contact:website"],
      horairesTexte: formatOpeningHoursFr(t.opening_hours),
      osmImage: t.image || null,
      wikimediaCommons: t.wikimedia_commons || null,
      wikidata: t.wikidata || null,
      osmId: `${el.type}/${el.id}`,
      source: "openstreetmap",
      url: `https://www.openstreetmap.org/${el.type}/${el.id}`,
    }];
  });

  if (mapped.length > 0) {
    await writeOsmFallbackCache(dept, mapped);
  }

  return mapped;
}

const coeur = (s) =>
  norm(s)
    .replace(/\b(le|la|les|l|de|du|des|d|hotel|camping|gite|chambres?|maison|hotes?)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

function resolveCommuneForTourisme(r, parCode, parNom, communesBase) {
  if (r.codeInsee && parCode.has(r.codeInsee)) {
    return parCode.get(r.codeInsee);
  }
  if (r.ville && parNom.has(nomCommune(r.ville))) {
    return parNom.get(nomCommune(r.ville));
  }
  if (r.codePostal) {
    const cpMatches = communesBase.filter(
      (c) =>
        c.codePostal === r.codePostal ||
        (Array.isArray(c.codesPostaux) && c.codesPostaux.includes(r.codePostal))
    );
    if (cpMatches.length === 1) return cpMatches[0];
    if (cpMatches.length > 1 && r.ville) {
      const exact = cpMatches.find((c) => nomCommune(c.nom) === nomCommune(r.ville));
      if (exact) return exact;
    }
  }
  return null;
}

export async function collectTourisme(deptCode, communesBase) {
  const tStart = Date.now();
  const dept = cleanText(deptCode);
  const parCode = new Map(communesBase.map((c) => [c.code, c]));
  const parNom = new Map(communesBase.map((c) => [nomCommune(c.nom), c]));

  const tCollect = Date.now();
  const raw = [];
  for (const [name, fn] of [
    ["DATAtourisme", fromDatatourisme],
    ["Atout France", fromAtout],
    ["SIRENE", fromSireneTourisme],
    ["OpenStreetMap", fromOsm],
  ]) {
    const sStart = Date.now();
    try {
      const rows = (await fn(dept)).filter((r) => r.nom && famille(r.nom, r.classes));
      console.log(`[${LABEL}] ${name} : ${rows.length} lieux retenus (${Date.now() - sStart} ms)`);
      raw.push(...rows);
    } catch (err) {
      console.warn(`[${LABEL}] ${name} indisponible (${Date.now() - sStart} ms) : ${formatErrorMessage(err)}`);
    }
  }
  console.log(`[${LABEL}] Phase collecte terminée en ${Date.now() - tCollect} ms`);

  const tGeo = Date.now();
  const geoCoordCache = new Map();
  const banCache = new Map();
  const thumbCache = new Map();

  const resolvedRows = await mapWithConcurrency(raw, CONCURRENCY, async (r) => {
    const fam = famille(r.nom, r.classes);
    if (!fam) return null;
    const sType = detectSousType(r.nom, r.classes, fam);

    let commune = resolveCommuneForTourisme(r, parCode, parNom, communesBase);

    if (!commune && Number.isFinite(r.latitude) && Number.isFinite(r.longitude)) {
      commune = await resolveCommuneByCoords(
        r.latitude,
        r.longitude,
        communesBase,
        geoCoordCache
      );
    }

    let { adresse, codePostal, latitude, longitude } = r;

    if (!commune && (adresse || r.ville || codePostal)) {
      const probeKey = `probe|${cleanText(adresse || "")}|${cleanText(r.ville || "")}|${cleanText(codePostal || "")}`;
      if (!banCache.has(probeKey)) {
        banCache.set(
          probeKey,
          (async () => {
            try {
              const queryText = [adresse, codePostal, r.ville].filter(Boolean).join(" ").trim();
              if (!queryText) return null;
              return await geocodeAndVerifyCommune({
                adresse: queryText,
                codePostalFallback: codePostal,
              });
            } catch {
              return null;
            }
          })()
        );
      }
      const probeBan = await banCache.get(probeKey);
      if (probeBan?.codeInsee && parCode.has(probeBan.codeInsee)) {
        commune = parCode.get(probeBan.codeInsee);
        codePostal = probeBan.codePostal || codePostal;
        latitude = Number.isFinite(probeBan.latitude) ? probeBan.latitude : latitude;
        longitude = Number.isFinite(probeBan.longitude) ? probeBan.longitude : longitude;
      }
    }

    if (!commune) return null;

    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      const banKey = `${commune.code}|${cleanText(adresse || commune.nom)}|${codePostal || commune.codePostal || ""}`;
      if (!banCache.has(banKey)) {
        banCache.set(
          banKey,
          (async () => {
            try {
              return await geocodeAndVerifyCommune({
                adresse: adresse || commune.nom,
                codeInsee: commune.code,
                codePostalFallback: codePostal || commune.codePostal,
              });
            } catch {
              return null;
            }
          })()
        );
      }
      const ban = await banCache.get(banKey);
      if (ban) {
        codePostal = ban.codePostal || codePostal;
        latitude = ban.latitude;
        longitude = ban.longitude;
      }
      latitude = Number.isFinite(latitude) ? latitude : commune.lat;
      longitude = Number.isFinite(longitude) ? longitude : commune.lon;
    }

    const imageUrl =
      r.imageUrl ||
      (await resolveFreeThumbnail(
        {
          osmImage: r.osmImage,
          wikimediaCommons: r.wikimediaCommons,
          wikidata: r.wikidata,
        },
        thumbCache
      ));

    return {
      r,
      fam,
      sType,
      commune,
      adresse,
      codePostal,
      latitude,
      longitude,
      imageUrl,
    };
  });

  const direct = [];
  for (const entry of resolvedRows) {
    if (!entry) continue;
    const { r, fam, sType, commune, adresse, latitude, longitude, imageUrl } = entry;
    const formattedNom = formatTitleCaseFr(r.nom);
    const codePostal = entry.codePostal || commune.codePostal || "";
    const rue = cleanText((adresse || "").split(codePostal || "§")[0]).replace(/[ ,]+$/, "");
    const adresseComplete = [rue, `${codePostal} ${commune.nom}`.trim()].filter(Boolean).join(", ");

    const infos = {
      sousType: sType,
      telephone: formatPhoneFr(r.telephone || "") || null,
      email: extractEmail(r.email || "") || null,
      siteWeb: extractSiteWeb(r.siteWeb || "") || null,
      horairesTexte: r.horairesTexte || null,
      imageUrl: imageUrl || null,
      osmId: r.osmId || null,
    };
    const src = { type: r.source, url: r.url, dateCollecte: TODAY };
    const nom = coeur(formattedNom);
    const twin = direct.find((d) => {
      if (d.famille !== fam || d.codeInsee !== commune.code) return false;
      const autre = coeur(d.nom);
      const proches = km(d.latitude, d.longitude, latitude, longitude) < 0.25;
      return (
        (nom && nom === autre) ||
        (proches && (fam === "office" || (nom && autre && (nom.includes(autre) || autre.includes(nom)))))
      );
    });
    if (twin) {
      if (formattedNom.length > twin.nom.length) twin.nom = formattedNom;
      for (const [k, v] of Object.entries(infos)) twin[k] ||= v;
      if (rue && twin.adresse.startsWith(twin.codePostal)) twin.adresse = adresseComplete;
      if (!twin.sources.some((s) => s.type === src.type)) twin.sources.push(src);
      continue;
    }

    const id = `tourisme-${commune.code}-${slugify(formattedNom)}-${direct.length}`;
    direct.push({
      id,
      idService: id,
      categorie: LABEL,
      categorieAffichage: LABEL,
      type: fam,
      famille: fam,
      sousType: sType,
      nom: formattedNom,
      commune: commune.nom,
      codeInsee: commune.code,
      codePostal,
      adresse: adresseComplete,
      implantationCommuneInsee: commune.code,
      implantationCommuneNom: commune.nom,
      epciCode: commune.epciCode || null,
      communeStrict: true,
      distanceKm: 0,
      gestionnaire: null,
      ...infos,
      horaires: [],
      latitude,
      longitude,
      siret: null,
      statutVerification: r.source === "openstreetmap" ? "a_verifier" : "confirme",
      rattachement: "confirme",
      motifRattachement: "Lieu implanté dans la commune",
      source: { type: r.source, url: r.url },
      sources: [src],
      dateCollecte: TODAY,
      preuves: [`Code INSEE : ${commune.code}`],
    });
  }
  console.log(`[${LABEL}] Phase géocodage/dédup terminée en ${Date.now() - tGeo} ms`);

  if (direct.length < MIN_DIRECT) {
    throw new Error(`[${LABEL}] collecte dégradée : ${direct.length} lieux directs (< ${MIN_DIRECT})`);
  }

  const tAttach = Date.now();
  const byInsee = new Map();
  for (const commune of communesBase) {
    const count = {};
    const list = direct
      .map((d) => ({
        d,
        local: d.codeInsee === commune.code,
        dist: d.codeInsee === commune.code ? 0 : km(commune.lat, commune.lon, d.latitude, d.longitude),
      }))
      .sort((a, b) => a.dist - b.dist)
      .flatMap(({ d, dist, local }) => {
        const [max, rayon] = QUOTAS[d.famille];
        if (!local && ((count[d.famille] || 0) >= max || dist > rayon)) return [];
        count[d.famille] = (count[d.famille] || 0) + 1;
        if (local) return [d];
        const epci = Boolean(commune.epciCode) && Boolean(d.epciCode) && commune.epciCode === d.epciCode;
        const distanceKm = Math.round(dist * 10) / 10;
        const id = `tourisme-prox-${commune.code}-${d.id.slice(9)}`;
        const motif = `${epci ? "Même intercommunalité" : "À proximité"} : ${d.implantationCommuneNom} (${distanceKm} km)`;
        return [{
          ...d,
          id,
          idService: id,
          commune: commune.nom,
          codeInsee: commune.code,
          communeStrict: false,
          distanceKm,
          rattachement: epci ? "epci" : "proximite",
          motifRattachement: motif,
          preuves: [motif],
        }];
      });
    if (list.length) byInsee.set(commune.code, list);
  }
  console.log(`[${LABEL}] Phase rattachement terminée en ${Date.now() - tAttach} ms (total : ${Date.now() - tStart} ms)`);

  const parFamille = direct.reduce((a, d) => ({ ...a, [d.famille]: (a[d.famille] || 0) + 1 }), {});
  console.log(`[${LABEL}] ${direct.length} lieux directs, ${byInsee.size} communes couvertes`, parFamille);
  return byInsee;
}
