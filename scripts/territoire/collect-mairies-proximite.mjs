/**
 * scripts/territoire/collect-mairies-proximite.mjs
 *
 * Collecte et sonde les mairies annexes / de secteur / de proximité / de quartier
 * (départements 80, 60, 02, 59, 62) depuis l'Annuaire du service public
 * (API Explore v2.1, dataset api-lannuaire-administration).
 *
 * Node 20+, aucune dépendance. Écritures atomiques.
 *
 * Usage :
 *   node collect-mairies-proximite.mjs --probe
 *   node collect-mairies-proximite.mjs
 *   node collect-mairies-proximite.mjs --dept 80
 *
 * Variables d'environnement :
 *   TERRITOIRE_DEPTS   "80,60,02,59,62" (défaut)
 *   OUT_DIR            "public/data" (défaut)
 *   MIN_ITEMS          seuil sous lequel on n'écrase pas les fichiers (défaut 10)
 *   OFFICIAL_HOSTS     hôtes officiels supplémentaires, séparés par des virgules
 *   ASSOCIATED_HINTS   noms de communes associées connues, "lomme,hellemmes" (défaut)
 */
import { writeFile, rename, mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const API =
  "https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records";
const GEO = "https://geo.api.gouv.fr";
const PAGE = 100;
const MAX_WINDOW = 10000;
const BBOX = { latMin: 48.8, latMax: 51.2, lonMin: 1.3, lonMax: 4.4 };

const cliDepts = (() => {
  const idx = process.argv.indexOf("--dept");
  if (idx !== -1 && process.argv[idx + 1]) {
    return process.argv[idx + 1].split(",").map((s) => s.trim()).filter(Boolean);
  }
  return null;
})();

const DEPTS = (cliDepts ?? (process.env.TERRITOIRE_DEPTS ?? "80,60,02,59,62").split(","))
  .map((s) => s.trim())
  .filter(Boolean);
const OUT_DIR = process.env.OUT_DIR ?? "public/data";
const MIN_ITEMS = Number(process.env.MIN_ITEMS ?? 10);
const EXTRA_HOSTS = (process.env.OFFICIAL_HOSTS ?? "")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const ASSOCIATED_HINTS = (process.env.ASSOCIATED_HINTS ?? "lomme,hellemmes")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

const BLOCKED_HOSTS = [
  "facebook.com", "instagram.com", "linkedin.com", "twitter.com", "x.com", "youtube.com", "tiktok.com",
  "pagesjaunes.fr", "mappy.com", "annuaire-mairie.fr", "la-mairie.com", "horaire-mairie.fr", "mairie.biz",
  "communes.com", "adresses-mairies.fr", "vos-demarches.com", "demarchesadministratives.fr", "annuaire-administration.com",
  "google.com", "goo.gl", "wikipedia.org", "tripadvisor.fr", "yelp.fr", "linktr.ee", "wixsite.com", "jimdofree.com", "weebly.com",
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const norm = (s) =>
  String(s ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

export function jsonField(v) {
  if (v == null || v === "") return null;
  if (typeof v !== "string") return v;
  const t = v.trim();
  if (!t.startsWith("[") && !t.startsWith("{")) return v;
  try {
    return JSON.parse(t);
  } catch {
    return v;
  }
}

const asArray = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);

export async function fetchJson(url, { retries = 3 } = {}) {
  let last;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, {
        headers: {
          accept: "application/json",
          "user-agent": "toutpres-unifie-territoire/1.1",
        },
        signal: AbortSignal.timeout(30000),
      });
      if (res.ok) return await res.json();
      const body = await res.text().catch(() => "");
      if (res.status < 500 && res.status !== 429) {
        throw Object.assign(
          new Error(`HTTP ${res.status} ${url}\n${body.slice(0, 500)}`),
          { fatal: true }
        );
      }
      last = new Error(`HTTP ${res.status} ${url}`);
    } catch (e) {
      if (e.fatal) throw e;
      last = e;
    }
    await sleep(1000 * 2 ** i);
  }
  throw last;
}

async function writeJsonAtomic(file, data) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  await rename(tmp, file);
}

function getRecordId(rec, fallbackIdx = 0) {
  return String(
    rec?.id ??
      rec?.pivot_local ??
      rec?.identifiant ??
      `${rec?.code_insee_commune ?? "inconnu"}-${norm(rec?.nom ?? "").replace(/\s+/g, "-")}-${fallbackIdx}`
  );
}

function assertSchema(rec) {
  const missing = ["nom", "code_insee_commune"].filter((k) => !(k in rec));
  if (missing.length) {
    throw new Error(
      `Schéma API inattendu : champs absents ${missing.join(", ")}. Clés reçues : ${Object.keys(rec).join(", ")}.`
    );
  }
}

async function fetchAll(where) {
  const rows = [];
  for (let offset = 0; offset < MAX_WINDOW; offset += PAGE) {
    const qs = new URLSearchParams({
      where,
      limit: String(PAGE),
      offset: String(offset),
    });
    const data = await fetchJson(`${API}?${qs}`);
    const batch = data.results ?? [];
    if (offset === 0 && batch.length) assertSchema(batch[0]);
    rows.push(...batch);
    if (batch.length < PAGE) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}

async function collectDept(dept) {
  const base = `startswith(code_insee_commune,"${dept}")`;
  const queries = [
    `${base} AND search(nom,"mairie")`,
    `${base} AND (search(nom,"annexe") OR search(nom,"proximite") OR search(nom,"quartier") OR search(nom,"secteur") OR search(nom,"antenne"))`,
  ];
  const byKey = new Map();
  let truncated = false;
  let idx = 0;
  for (const where of queries) {
    const r = await fetchAll(where);
    truncated ||= r.truncated;
    for (const rec of r.rows) {
      const k = getRecordId(rec, idx++);
      if (!byKey.has(k)) byKey.set(k, { annuaireId: k, rec });
    }
  }
  return { entries: [...byKey.values()], truncated };
}

async function loadCommunes(dept) {
  try {
    const list = await fetchJson(`${GEO}/departements/${encodeURIComponent(dept)}/communes?fields=code,nom`);
    return new Map(list.map((c) => [c.code, c.nom]));
  } catch (e) {
    console.warn(`[geo] communes ${dept} indisponibles (${e.message}) : contrôle INSEE dégradé`);
    return null;
  }
}

export function classify(rec) {
  const n = norm(rec.nom);
  const pivot = norm(JSON.stringify(jsonField(rec.pivot) ?? ""));
  const mairieLike =
    /\bmairie\b|\bhotel de ville\b|\bannexe\b|\bantenne\b/.test(n) || /\bmairie\b/.test(pivot);
  if (!mairieLike) return null;
  if (/\b(deleguee|associee)\b/.test(n)) return "deleguee";
  if (/\bsecteur\b/.test(n)) return "secteur";
  if (/\bproximite\b/.test(n)) return "proximite";
  if (/\bquartier\b/.test(n)) return "quartier";
  if (/\b(annexe|antenne)\b/.test(n)) return "annexe";
  return "principal";
}

const SOUS_TYPE = {
  secteur: "Mairie de secteur",
  proximite: "Mairie de proximité",
  quartier: "Mairie de quartier",
  annexe: "Mairie annexe",
  deleguee: "Mairie annexe",
};

export function pickAddress(rec) {
  const list = asArray(jsonField(rec.adresse)).filter((a) => a && typeof a === "object");
  if (!list.length) return null;
  const physical = list.find((a) => !/cedex/i.test(a.commune ?? "")) ?? list[0];
  const rue = [physical.numero_voie, physical.adresse, physical.complement1, physical.complement2]
    .filter(Boolean)
    .join(", ")
    .replace(/^, /, "");
  const cp = String(physical.code_postal ?? "").trim();
  const ville = String(physical.commune ?? "").trim();
  const text = [rue, [cp, ville].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const lat = Number.parseFloat(physical.latitude);
  const lon = Number.parseFloat(physical.longitude);
  return {
    text,
    cp,
    ville,
    lat: Number.isFinite(lat) ? lat : null,
    lon: Number.isFinite(lon) ? lon : null,
  };
}

export function pickPhone(rec) {
  const v = jsonField(rec.telephone);
  if (typeof v === "string") return v.trim() || null;
  const first = asArray(v).find((t) => t && (t.valeur || typeof t === "string"));
  const val = typeof first === "string" ? first : first?.valeur;
  return val ? String(val).trim() : null;
}

export function pickEmail(rec) {
  const v = jsonField(rec.adresse_courriel);
  const cands = asArray(v).map((x) => (typeof x === "string" ? x : x?.valeur)).filter(Boolean);
  const ok = cands.find((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
  return ok ? ok.trim().toLowerCase() : null;
}

export function pickSite(rec) {
  const v = jsonField(rec.site_internet);
  const first = asArray(v).find((x) => x && (typeof x === "string" || x.valeur));
  const val = typeof first === "string" ? first : first?.valeur;
  return val ? String(val).trim() : null;
}

export function pickSourceUrl(rec) {
  const candidates = [rec.url_service_public, rec.url, rec.lien_service_public];
  for (const raw of candidates) {
    const v = jsonField(raw);
    const val =
      typeof v === "string"
        ? v
        : asArray(v).map((x) => (typeof x === "string" ? x : x?.valeur)).find(Boolean);
    if (val && String(val).trim()) return String(val).trim();
  }
  return null;
}

export function formatHours(rec) {
  const raw = jsonField(rec.plage_ouverture);
  if (raw == null) return { value: null, parsed: true };
  const plages = asArray(raw).filter((p) => p && typeof p === "object" && p.nom_jour_debut);
  if (!plages.length) {
    return { value: typeof raw === "string" ? raw : JSON.stringify(raw), parsed: false };
  }
  const t = (h) => (h ? String(h).slice(0, 5).replace(":", "h") : null);
  const parts = plages.map((p) => {
    const jours =
      p.nom_jour_fin && p.nom_jour_fin !== p.nom_jour_debut
        ? `${p.nom_jour_debut}-${p.nom_jour_fin}`
        : p.nom_jour_debut;
    const slots = [
      [p.valeur_heure_debut_1, p.valeur_heure_fin_1],
      [p.valeur_heure_debut_2, p.valeur_heure_fin_2],
    ]
      .filter(([a, b]) => a && b)
      .map(([a, b]) => `${t(a)}-${t(b)}`);
    return `${jours} ${slots.join(", ")}${p.commentaire ? ` (${p.commentaire})` : ""}`.trim();
  });
  return { value: parts.join(" ; "), parsed: true };
}

export function isOfficialSource(url) {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return (
      h === "lannuaire.service-public.gouv.fr" ||
      h.endsWith(".service-public.gouv.fr") ||
      h.endsWith("service-public.fr")
    );
  } catch {
    return false;
  }
}

export function checkSite(url, communeName) {
  let u;
  try {
    u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
  } catch {
    return { ok: false, reason: "url_invalide" };
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (BLOCKED_HOSTS.some((b) => host === b || host.endsWith(`.${b}`))) {
    return { ok: false, reason: `url_tiers:${host}` };
  }
  if (host.endsWith("gouv.fr") || EXTRA_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) {
    return { ok: true, url: u.href };
  }
  const tokens = norm(communeName).split(" ").filter((t) => t.length >= 4);
  const hostFlat = host.replace(/[^a-z0-9]/g, "");
  if (tokens.some((t) => hostFlat.includes(t))) {
    return { ok: true, url: u.href };
  }
  return { ok: false, reason: `hote_non_reconnu:${host}` };
}

function inBbox(lat, lon) {
  return (
    lat != null &&
    lon != null &&
    lat >= BBOX.latMin &&
    lat <= BBOX.latMax &&
    lon >= BBOX.lonMin &&
    lon <= BBOX.lonMax
  );
}

function buildId(insee, kind, nom, communeName, annuaireId, used) {
  const stop = new Set([
    "mairie", "de", "du", "des", "la", "le", "les", "d", "l",
    "secteur", "proximite", "quartier", "annexe", "antenne", "et", "hotel", "ville",
  ]);
  const communeTokens = new Set(norm(communeName).split(" "));
  const name = norm(nom)
    .split(" ")
    .filter((t) => t && !stop.has(t) && !communeTokens.has(t))
    .join("-");
  let id = `mairie-${insee}-${kind === "deleguee" ? "annexe" : kind}${name ? `-${name}` : ""}`;
  if (used.has(id)) id += `-${norm(annuaireId).replace(/\s+/g, "").slice(0, 8)}`;
  used.add(id);
  return id;
}

export function processDept(dept, entries, communes) {
  const items = [];
  const queue = [];
  const principals = new Map();
  const classified = entries
    .map(({ annuaireId, rec }) => ({ annuaireId, rec, kind: classify(rec) }))
    .filter((x) => x.kind);

  for (const { rec, kind } of classified) {
    if (kind !== "principal") continue;
    const a = pickAddress(rec);
    if (!a) continue;
    const set = principals.get(rec.code_insee_commune) ?? new Set();
    set.add(norm(a.text));
    principals.set(rec.code_insee_commune, set);
  }

  const used = new Set();
  const seenName = new Map();
  const seenAddr = new Map();

  for (const { annuaireId, rec, kind } of classified) {
    if (kind === "principal") continue;
    const reasons = [];
    const block = (code) => reasons.push({ sev: "blocking", code });
    const warn = (code) => reasons.push({ sev: "warning", code });

    const insee = String(rec.code_insee_commune ?? "").trim();
    if (!/^\d[0-9AB]\d{3}$/.test(insee)) block("insee_invalide");
    else if (!insee.startsWith(dept)) block(`insee_hors_departement:${insee}`);

    const communeName = communes?.get(insee) ?? "";
    if (communes && insee && !communes.has(insee)) {
      block("insee_hors_communes_actuelles");
    }
    const nomNorm = norm(rec.nom);
    if (kind === "deleguee") block("mairie_deleguee_ou_associee");
    if (ASSOCIATED_HINTS.some((h) => new RegExp(`\\b${norm(h)}\\b`).test(nomNorm))) {
      block("commune_associee_connue");
    }

    const addr = pickAddress(rec);
    if (!addr) block("adresse_absente");
    else if (addr.cp && !addr.cp.startsWith(dept)) warn(`cp_incoherent:${addr.cp}`);

    // Même adresse que la mairie principale : mis en revue (warning) pour ne pas perdre
    // les mairies de secteur hébergées à l'Hôtel de Ville (ex. Amiens Centre).
    if (addr && principals.get(insee)?.has(norm(addr.text))) {
      warn("meme_adresse_que_mairie_principale");
    }

    const srcUrl = pickSourceUrl(rec);
    const sources =
      srcUrl && isOfficialSource(srcUrl)
        ? [{ type: "service_public", url: srcUrl }]
        : [];
    if (!sources.length) block("sans_source_officielle");

    let siteWeb = null;
    const siteRaw = pickSite(rec);
    if (siteRaw) {
      const chk = checkSite(siteRaw, communeName || addr?.ville || "");
      if (chk.ok) siteWeb = chk.url;
      else warn(`site_rejete:${chk.reason}`);
    }

    let lat = addr?.lat ?? null;
    let lon = addr?.lon ?? null;
    if ((lat != null || lon != null) && !inBbox(lat, lon)) {
      warn("coordonnees_hors_zone");
      lat = lon = null;
    }

    const hours = formatHours(rec);
    if (!hours.parsed) warn("horaires_non_parses");

    const telephone = pickPhone(rec);
    const idService = insee
      ? buildId(insee, kind, rec.nom, communeName || addr?.ville || "", annuaireId, used)
      : null;

    const candidate = {
      id: idService,
      idService,
      categorie: "Mairie & démarches",
      communeInsee: insee || null,
      implantationCommuneInsee: insee || null,
      type: "Mairie",
      sousType: SOUS_TYPE[kind],
      nom: String(rec.nom ?? "").trim(),
      perimetre: null,
      adresse: addr?.text ?? null,
      coordonnees: { lat, lon },
      latitude: lat,
      longitude: lon,
      telephone,
      courriel: pickEmail(rec),
      siteWeb,
      horaires: hours.value,
      horairesTexte: hours.value,
      collecteur: "mairies-proximite-annuaire",
      sources,
    };

    const kName = `${insee}|${nomNorm}`;
    const kAddr = `${insee}|${norm(addr?.text ?? "")}|${(telephone ?? "").replace(/\D/g, "")}`;
    const dupOf = seenName.get(kName) ?? (addr ? seenAddr.get(kAddr) : null);
    if (dupOf) block(`doublon_de:${dupOf}`);
    else {
      seenName.set(kName, candidate.id);
      if (addr) seenAddr.set(kAddr, candidate.id);
    }

    const blocking = reasons.some((r) => r.sev === "blocking");
    if (blocking) {
      queue.push({
        severity: "blocking",
        annuaireId,
        communeInsee: insee || null,
        nom: candidate.nom,
        reasons: reasons.map((r) => r.code),
        candidate,
      });
    } else {
      items.push(candidate);
      if (reasons.length) {
        queue.push({
          severity: "warning",
          annuaireId,
          communeInsee: insee,
          nom: candidate.nom,
          reasons: reasons.map((r) => r.code),
          candidate,
        });
      }
    }
  }
  return { items, queue };
}

export function perimetreEntries(items) {
  const byInsee = new Map();
  for (const it of items) {
    if (it.sousType === "Mairie annexe") continue;
    const list = byInsee.get(it.communeInsee) ?? [];
    list.push(it.id);
    byInsee.set(it.communeInsee, list);
  }
  return [...byInsee].map(([insee, ids]) => ({
    severity: "info",
    communeInsee: insee,
    reasons: ["perimetre_a_renseigner"],
    ids,
  }));
}

async function probe() {
  const qs = new URLSearchParams({
    where: `startswith(code_insee_commune,"80") AND search(nom,"annexe")`,
    limit: "5",
  });
  const data = await fetchJson(`${API}?${qs}`);
  console.log("Total (annexe, 80) :", data.total_count);
  console.log("Clés du premier enregistrement :", Object.keys(data.results?.[0] ?? {}).join(", "));
  console.log("Exemple :", JSON.stringify(data.results?.[0], null, 2));
  const all = await fetchAll(`startswith(code_insee_commune,"80") AND search(nom,"mairie")`);
  const pivots = new Map();
  for (const r of all.rows) {
    const k = JSON.stringify(jsonField(r.pivot));
    pivots.set(k, (pivots.get(k) ?? 0) + 1);
  }
  console.log("Valeurs de `pivot` observées (nom ~ mairie, dép. 80) :");
  for (const [k, n] of pivots) console.log(`  ${n} × ${k}`);
}

async function main() {
  if (process.argv.includes("--probe")) return probe();

  const allItems = [];
  const allQueue = [];
  const stats = {};
  for (const dept of DEPTS) {
    console.log(`[${dept}] collecte…`);
    const communes = await loadCommunes(dept);
    const { entries, truncated } = await collectDept(dept);
    if (truncated) {
      console.warn(`[${dept}] ATTENTION : fenêtre ODS de 10 000 résultats atteinte, collecte tronquée`);
    }
    const { items, queue } = processDept(dept, entries, communes);
    allItems.push(...items);
    allQueue.push(...queue);
    stats[dept] = {
      annuaire: entries.length,
      injectables: items.length,
      aRevoir: queue.filter((q) => q.severity === "blocking").length,
      avertissements: queue.filter((q) => q.severity === "warning").length,
    };
    console.log(`[${dept}]`, stats[dept]);
  }

  if (allItems.length < MIN_ITEMS) {
    throw new Error(
      `Seulement ${allItems.length} fiches (< MIN_ITEMS=${MIN_ITEMS}) : fichiers existants conservés.`
    );
  }

  const ids = new Set();
  for (const it of allItems) {
    if (ids.has(it.id)) throw new Error(`id dupliqué : ${it.id}`);
    ids.add(it.id);
  }

  const generatedAt = new Date().toISOString();
  const queueAll = [...allQueue, ...perimetreEntries(allItems)];

  await writeJsonAtomic(path.join(OUT_DIR, "mairies-proximite-hdf.json"), {
    generatedAt,
    source: "https://api-lannuaire.service-public.fr (api-lannuaire-administration)",
    departements: DEPTS,
    total: allItems.length,
    items: allItems,
  });
  await writeJsonAtomic(path.join(OUT_DIR, "review-queue.json"), {
    generatedAt,
    total: queueAll.length,
    parSeverite: Object.fromEntries(
      ["blocking", "warning", "info"].map((s) => [s, queueAll.filter((q) => q.severity === s).length])
    ),
    entries: queueAll,
  });

  const lines = [
    "## Mairies de proximité (annuaire)",
    `Injectables : **${allItems.length}** — à revoir : **${queueAll.filter((q) => q.severity === "blocking").length}**`,
    "",
    "| Dép. | Annuaire | Injectables | À revoir | Avert. |",
    "|---|---|---|---|---|",
    ...Object.entries(stats).map(
      ([d, s]) => `| ${d} | ${s.annuaire} | ${s.injectables} | ${s.aRevoir} | ${s.avertissements} |`
    ),
  ];
  console.log(lines.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) {
    await writeFile(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n", { flag: "a" });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
