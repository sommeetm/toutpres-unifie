import fs from "node:fs";
import path from "node:path";

const INPUT_DIR = "data/communes_raw";
const OUTPUT_DIR = "data/communes_clean";
const REPORT_PATH = "_rapport_nettoyage.json";

const SOURCE_PRIORITY = [
  ["service_public", 100],
  ["ameli", 95],
  ["finess", 90],
  ["sirene", 85],
  ["datatourisme", 80],
  ["osm", 60],
];

const TYPO_REPLACEMENTS = [
  [/CENTRE COMMMERCIAL/gi, "CENTRE COMMERCIAL"],
  [/POLYCLINIQ\b/gi, "POLYCLINIQUE"],
];

const normText = (v) =>
  typeof v === "string"
    ? v
        .normalize("NFD")
        .replace(/\p{Diacritic}/gu, "")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase()
    : "";

const normAddr = (addr) =>
  normText(addr)
    .replace(/[,;]+/g, " ")
    .replace(/\b(rue|av|avenue|bd|boulevard|pl|place|imp|impasse|all|allee)\b/g, " ")
    .replace(/\b\d{5}\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

function cleanText(v) {
  if (typeof v !== "string") return null;
  let s = v.replace(/\s+/g, " ").trim();
  for (const [rx, rep] of TYPO_REPLACEMENTS) s = s.replace(rx, rep);
  return s || null;
}

function cleanWebsite(v) {
  if (!v) return null;
  if (Array.isArray(v)) {
    for (const item of v) {
      const url = cleanWebsite(item);
      if (url) return url;
    }
    return null;
  }
  if (typeof v === "object") {
    for (const k of ["valeur", "url", "href", "siteWeb"]) {
      const url = cleanWebsite(v[k]);
      if (url) return url;
    }
    return null;
  }
  if (typeof v === "string") {
    const s = v.trim();
    if (s.startsWith("[") || s.startsWith("{")) {
      try {
        return cleanWebsite(JSON.parse(s));
      } catch {
        // ignore JSON mal formé
      }
    }
    const m = s.match(/https?:\/\/[^\s"'\]\}]+/);
    return m ? m[0] : null;
  }
  return null;
}

function sourceScore(item) {
  const sources = Array.isArray(item.sources) ? item.sources : [];
  let best = 0;
  for (const src of sources) {
    const name = normText(typeof src === "object" && src ? src.source : src);
    for (const [key, score] of SOURCE_PRIORITY) {
      if (name.includes(key) && score > best) best = score;
    }
  }
  return best;
}

function dedupKey(item) {
  for (const f of ["siret", "finess", "osmId"]) {
    if (item[f]) return `${f}:${String(item[f]).trim()}`;
  }
  const type = normText(item.type);
  const addr = normAddr(item.adresse);
  return addr ? `addr:${type}:${addr}` : `name:${type}:${normText(item.nom)}`;
}

function detectCentroid(items) {
  const counts = new Map();
  for (const it of items) {
    if (typeof it.lat === "number" && typeof it.lon === "number") {
      const key = `${it.lat.toFixed(4)},${it.lon.toFixed(4)}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  let best = null;
  let max = 0;
  for (const [key, count] of counts.entries()) {
    if (count >= 3 && count > max) {
      max = count;
      best = key;
    }
  }
  return best;
}

fs.mkdirSync(OUTPUT_DIR, { recursive: true });

const files = fs.existsSync(INPUT_DIR)
  ? fs.readdirSync(INPUT_DIR).filter((f) => f.endsWith(".json")).sort()
  : [];

const report = [];

for (const file of files) {
  const raw = fs.readFileSync(path.join(INPUT_DIR, file), "utf8");
  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    report.push({ fichier: file, statut: "ERREUR_JSON_TRONQUE", detail: err.message });
    continue;
  }

  const isArray = Array.isArray(data);
  const listKey = !isArray && data && typeof data === "object"
    ? Object.keys(data).find((k) => Array.isArray(data[k]))
    : null;

  const items = isArray ? data : listKey ? data[listKey] : null;
  if (!Array.isArray(items)) {
    report.push({ fichier: file, statut: "IGNORE_FORMAT" });
    continue;
  }

  const cleaned = items
    .filter((it) => it && typeof it === "object")
    .map((it) => {
      const copy = { ...it };
      if ("nom" in copy) copy.nom = cleanText(copy.nom);
      if ("adresse" in copy) copy.adresse = cleanText(copy.adresse);
      if ("siteWeb" in copy) copy.siteWeb = cleanWebsite(copy.siteWeb);
      return copy;
    });

  const buckets = new Map();
  for (const it of cleaned) {
    const key = dedupKey(it);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(it);
  }

  let removed = 0;
  const merged = [];
  for (const group of buckets.values()) {
    if (group.length === 1) {
      merged.push(group[0]);
      continue;
    }
    group.sort((a, b) => sourceScore(b) - sourceScore(a));
    const base = { ...group[0] };
    const sources = Array.isArray(base.sources) ? [...base.sources] : [];
    for (const other of group.slice(1)) {
      removed += 1;
      for (const s of other.sources || []) {
        if (!sources.some((x) => JSON.stringify(x) === JSON.stringify(s))) sources.push(s);
      }
      for (const [k, v] of Object.entries(other)) {
        if (k === "sources") continue;
        if (base[k] === undefined || base[k] === null || base[k] === "") {
          if (v !== undefined && v !== null && v !== "") base[k] = v;
        }
      }
    }
    base.sources = sources;
    merged.push(base);
  }

  const centroid = detectCentroid(merged);
  let approxCount = 0;
  for (const it of merged) {
    if (centroid && typeof it.lat === "number" && typeof it.lon === "number") {
      if (`${it.lat.toFixed(4)},${it.lon.toFixed(4)}` === centroid) {
        it.coordApproximate = true;
        approxCount += 1;
      }
    }
  }

  const output = isArray ? merged : { ...data, [listKey]: merged };
  fs.writeFileSync(path.join(OUTPUT_DIR, file), JSON.stringify(output, null, 2), "utf8");

  report.push({
    fichier: file,
    statut: "OK",
    avant: items.length,
    apres: merged.length,
    doublons_fusionnes: removed,
    coords_centroide_marquees: approxCount,
  });
}

fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
console.log(`Terminé : ${files.length} fichiers traités.`);
