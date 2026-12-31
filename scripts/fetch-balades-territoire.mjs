#!/usr/bin/env node
// scripts/fetch-balades-territoire.mjs — Collecte unifiée balades & patrimoine + tracés GPX/SVG
// Node 20+, aucune dépendance externe.

import { mkdir, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElevationService, parseGpxSegments } from './lib/elevation.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const OUT = path.join(ROOT, env.OUT_PATH || 'public/data/balades-patrimoine-somme.json');
const MAPS = path.join(ROOT, 'public/maps');
const GPX = path.join(ROOT, 'public/gpx');
const CACHE = path.join(ROOT, 'scripts/.cache');

const DEFAULT_DEPTS = '80,60,02,59,62';
const DEPT_CODES = Array.from(new Set(
  (env.DEPTS || DEFAULT_DEPTS)
    .split(',')
    .map((s) => s.trim())
    .map((s) => (s.length === 1 ? `0${s}` : s))
    .filter(Boolean)
));

const DEPT_LABELS = {
  '80': 'Somme (80)',
  '60': 'Oise (60)',
  '02': 'Aisne (02)',
  '59': 'Nord (59)',
  '62': 'Pas-de-Calais (62)',
};

// Emprise initiale large couvrant les 5 départements (affinée dynamiquement dans loadGeo)
let BBOX = { s: 48.75, w: 1.3, n: 51.15, e: 4.35 };
let geoLoadedDepts = 0;

const MIN_ITEMS = Number(env.MIN_ITEMS || 40);
const MAX_ITEMS = Number(env.MAX_ITEMS || 3500);
const MAX_ROUTES = Number(env.MAX_ROUTES || 750);
const DT_MAX_PAGES = Number(env.DT_MAX_PAGES || 60);
const DT_DETAIL_LIMIT = Number(env.DT_DETAIL_LIMIT || 300);
const COMMONS_LIMIT = Number(env.COMMONS_LIMIT || 300);
const TTL = Number(env.CACHE_TTL_H || 144) * 3600e3;
const UA = `ToutPresTerritoire/3.2 (${env.CONTACT || 'https://toutpres.org'}) node/${process.versions.node}`;

const CAT = {
  unesco: 'Site UNESCO & patrimoine majeur',
  chateau: 'Château, abbaye & monument',
  musee: 'Musée & lieu culturel',
  memoire: 'Lieu de mémoire & mémorial',
  vue: 'Belvédère & point de vue',
  rando: 'Sentier & randonnée',
  velo: 'Itinéraire vélo, VTT & voie verte',
  eau: "Balade nautique & sur l'eau",
  nature: 'Site naturel & réserve',
  parc: 'Parc & jardin',
  zoo: 'Zoo, aquarium & ferme pédagogique',
  loisirs: 'Parc de loisirs & attractions',
};
const CAT_ORDER = Object.values(CAT);
const BALADE = new Set([
  CAT.rando,
  CAT.velo,
  CAT.eau,
  CAT.nature,
  CAT.parc,
  CAT.zoo,
  CAT.loisirs,
]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arr = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
const sha = (s) => createHash('sha1').update(s).digest('hex');
const norm = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/œ/g, 'oe').replace(/[^a-z0-9]+/g, ' ').trim();
const clean = (s) => String(s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const cap = (s) => { const t = clean(s); return t ? t[0].toLocaleUpperCase('fr') + t.slice(1) : ''; };
const makeId = (title, key) => `${norm(title).replace(/ /g, '-').slice(0, 60) || 'lieu'}-${sha(key).slice(0, 6)}`;
const xml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const inBox = ([lon, lat]) => lat >= BBOX.s && lat <= BBOX.n && lon >= BBOX.w && lon <= BBOX.e;
const summarize = (s) => (s.length <= 220 ? s : `${s.slice(0, 219).replace(/\s+\S*$/, '')}…`);

function normalizePmr(raw) {
  const v = norm(raw);
  if (!v) return undefined;
  if (v === 'yes' || v === 'oui' || v === 'true' || v === 'accessible') return 'yes';
  if (v === 'limited' || v === 'partiel' || v === 'partial') return 'limited';
  if (v === 'no' || v === 'non' || v === 'false') return 'no';
  return undefined;
}

function extractDatatourismePmr(node) {
  let pmr;
  let note = '';
  walk(node, (n) => {
    if (typeof n !== 'object' || n === null || Array.isArray(n)) return;
    for (const [k, v] of Object.entries(n)) {
      if (!/disability|handicap|wheelchair|accessibil/i.test(k)) continue;
      const raw = typeof v === 'string' ? v : text(v?.label ?? v?.['rdfs:label'] ?? v);
      const mapped = normalizePmr(raw);
      if (mapped) {
        pmr ||= mapped;
      } else if (/moteur|fauteuil|pmr|mobilite reduite|tourisme et handicap/i.test(`${k} ${raw}`)) {
        pmr ||= 'yes';
      }
      if (!note && raw && raw.length <= 160 && !/^(true|false|yes|no)$/i.test(raw.trim())) {
        note = clean(raw);
      }
    }
  });
  return { pmr, pmrNote: note || undefined };
}

function hashSeed(str = '') {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return (h % 360) * (Math.PI / 180);
}

async function runPool(list, concurrency, fn) {
  const results = new Array(list.length);
  let idx = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, list.length) }, async () => {
      while (idx < list.length) {
        const cur = idx++;
        results[cur] = await fn(list[cur], cur);
      }
    })
  );
  return results;
}

function parseNum(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (typeof v === 'string') {
    const m = v.replace(',', '.').match(/-?\d+(?:\.\d+)?/);
    return m ? Number(m[0]) : NaN;
  }
  if (v && typeof v === 'object') return parseNum(v['@value'] ?? v.value ?? v['#text']);
  return NaN;
}

function extractTourDistanceKm(node) {
  let foundKm = null;
  walk(node, (n) => {
    if (foundKm !== null || typeof n !== 'object' || Array.isArray(n)) return;
    for (const [k, v] of Object.entries(n)) {
      if (/tourdistance|distance/i.test(k)) {
        const num = parseNum(Array.isArray(v) ? v[0] : v);
        if (Number.isFinite(num) && num > 0) {
          foundKm = num > 300 ? num / 1000 : num;
          return;
        }
      }
    }
  });
  return foundKm;
}

function km(a, b) {
  const R = 6371, d = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * d) / 2) ** 2
    + Math.cos(a.lat * d) * Math.cos(b.lat * d) * Math.sin(((b.lon - a.lon) * d) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function traceLengthKm(segs = []) {
  let total = 0;
  for (const seg of arr(segs)) {
    for (let i = 1; i < seg.length; i++) {
      const a = seg[i - 1], b = seg[i];
      if (Array.isArray(a) && Array.isArray(b) && a.length >= 2 && b.length >= 2) {
        const d = km({ lon: a[0], lat: a[1] }, { lon: b[0], lat: b[1] });
        if (Number.isFinite(d)) total += d;
      }
    }
  }
  return total;
}

async function writeAtomic(file, content) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, content, 'utf8');
  await rename(tmp, file);
}

const lastCall = new Map();

async function http(url, { method = 'GET', headers = {}, body, timeout = 25000, retries = 1, gap = 120 } = {}) {
  const host = new URL(url).host;
  let error;
  for (let i = 0; i <= retries; i++) {
    const wait = (lastCall.get(host) || 0) + gap - Date.now();
    if (wait > 0) await sleep(wait);
    lastCall.set(host, Date.now());
    try {
      const res = await fetch(url, {
        method, body, signal: AbortSignal.timeout(timeout),
        headers: { 'User-Agent': UA, Accept: 'application/json', 'Accept-Language': 'fr', ...headers },
      });
      const text = await res.text();
      if (!res.ok) {
        const e = new Error(`HTTP ${res.status} ${text.slice(0, 160).replace(/\s+/g, ' ')}`);
        e.fatal = res.status >= 400 && res.status < 500 && res.status !== 429;
        throw e;
      }
      try { return JSON.parse(text); } catch {
        throw new Error(`Réponse non JSON (${res.headers.get('content-type')})`);
      }
    } catch (e) {
      error = e;
      if (e.fatal || i === retries) break;
      await sleep(900 * 2 ** i);
    } finally {
      lastCall.set(host, Date.now());
    }
  }
  throw error;
}

async function cached(url, opts = {}, ttl = TTL) {
  const file = path.join(CACHE, `${sha(`${url}|${opts.body || ''}`)}.json`);
  let old;
  try { old = JSON.parse(await readFile(file, 'utf8')); } catch { /* pas encore de cache */ }
  if (old && Date.now() - old.at < ttl) return old.data;
  try {
    const data = await http(url, opts);
    await writeAtomic(file, JSON.stringify({ at: Date.now(), data }));
    return data;
  } catch (e) {
    if (old) return old.data;
    throw e;
  }
}

async function attempt(label, fn, fallback) {
  try { return await fn(); } catch (e) { console.warn(`⚠ ${label} : ${e.message}`); return fallback; }
}

const elevation = createElevationService({ cached, cacheDir: CACHE });

function classifyDifficulty(denivelePositifM, distanceKm, categorie) {
  const isVelo = categorie === CAT.velo;
  if (typeof denivelePositifM === 'number' && Number.isFinite(denivelePositifM)) {
    if (isVelo) {
      if (denivelePositifM >= 550 || (distanceKm ?? 0) >= 45) return 'soutenu';
      if (denivelePositifM >= 200 || (distanceKm ?? 0) >= 20) return 'modere';
      return 'facile';
    }
    if (denivelePositifM >= 350 || (distanceKm ?? 0) >= 15) return 'soutenu';
    if (denivelePositifM >= 120 || (distanceKm ?? 0) >= 6) return 'modere';
    return 'facile';
  }
  if (typeof distanceKm === 'number' && Number.isFinite(distanceKm)) {
    if (isVelo) return distanceKm >= 40 ? 'soutenu' : distanceKm >= 18 ? 'modere' : 'facile';
    return distanceKm >= 14 ? 'soutenu' : distanceKm >= 6 ? 'modere' : 'facile';
  }
  return 'facile';
}

/* ───────────────────────── Géographie multi-départements ───────────────────────── */

let communes = [];
let communeByName = new Map();
let polygonsByDept = [];

function extractRings(geom) {
  if (!geom) return [];
  if (geom.type === 'Polygon') return [geom.coordinates[0]];
  if (geom.type === 'MultiPolygon') return geom.coordinates.map((p) => p[0]);
  return [];
}

async function loadGeo() {
  const loadedCommunes = [];
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  let loadedDepts = 0;

  for (const code of DEPT_CODES) {
    const list = await attempt(`Communes ${code}`, () => cached(
      `https://geo.api.gouv.fr/departements/${encodeURIComponent(code)}/communes?fields=nom,code,codesPostaux,centre&format=json`), []);
    if (Array.isArray(list) && list.length > 0) loadedDepts++;
    for (const c of arr(list)) {
      if (!c.centre?.coordinates) continue;
      const [lon, lat] = c.centre.coordinates;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      loadedCommunes.push({
        nom: c.nom,
        code: c.code,
        dept: code,
        cps: c.codesPostaux || [],
        lon,
        lat,
      });
    }

    const geo = await attempt(`Contour ${code}`, () => cached(
      `https://geo.api.gouv.fr/departements/${encodeURIComponent(code)}?fields=contour&format=geojson`, { retries: 1 }), null);
    const geom = geo?.geometry || geo?.features?.[0]?.geometry || geo?.contour;
    const rings = extractRings(geom);
    if (rings.length) polygonsByDept.push({ code, rings });
  }

  geoLoadedDepts = loadedDepts;
  communes = loadedCommunes;
  communeByName = new Map(communes.map((c) => [norm(c.nom), c]));

  if (Number.isFinite(minLat) && loadedDepts === DEPT_CODES.length) {
    BBOX = {
      s: Number((minLat - 0.08).toFixed(4)),
      n: Number((maxLat + 0.08).toFixed(4)),
      w: Number((minLon - 0.1).toFixed(4)),
      e: Number((maxLon + 0.1).toFixed(4)),
    };
  }
  console.log(`Départements : ${DEPT_CODES.join(', ')} (${loadedDepts}/${DEPT_CODES.length} géo) · communes : ${communes.length} · bbox : ${JSON.stringify(BBOX)}`);
}

const nearestCommune = (lat, lon) => communes.reduce((best, c) => {
  if (Math.abs(c.lat - lat) > 0.25 || Math.abs(c.lon - lon) > 0.35) return best;
  const d = km({ lat, lon }, c);
  return d < best.d ? { c, d } : best;
}, { c: null, d: Infinity });

const labelCommune = (c) => `${c.nom} (${c.cps[0] || c.code})`;

function labelCommuneNear({ lat, lon }, maxKm = 12) {
  const near = nearestCommune(lat, lon);
  return near.c && near.d < maxKm ? { label: labelCommune(near.c), dept: near.c.dept } : null;
}

let revGeoFails = 0;
let revGeoDisabled = false;

async function resolveCommuneAndDept(lat, lon) {
  const near = nearestCommune(lat, lon);
  if (near.c && near.d < 6) {
    return { label: labelCommune(near.c), dept: near.c.dept };
  }
  if (!revGeoDisabled) {
    const url = `https://geo.api.gouv.fr/communes?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&fields=nom,code,codesPostaux,codeDepartement`;
    try {
      const res = await cached(url, { gap: 80, retries: 0, timeout: 7000 }, TTL * 5);
      revGeoFails = 0;
      if (res?.[0]) {
        const c = res[0];
        const d = c.codeDepartement || c.code?.slice(0, 2) || '';
        if (DEPT_CODES.includes(d)) {
          return { label: labelCommune({ nom: c.nom, code: c.code, cps: c.codesPostaux || [] }), dept: d };
        }
      }
    } catch (e) {
      revGeoFails++;
      console.warn(`⚠ Géocodage inverse : ${e.message}`);
      if (revGeoFails >= 4) {
        revGeoDisabled = true;
        console.warn('⚠ Géocodage inverse coupé pour la suite du run (4 échecs consécutifs)');
      }
    }
  }
  if (near.c && near.d < 15) {
    return { label: labelCommune(near.c), dept: near.c.dept };
  }
  return null;
}

async function geocodeName(name) {
  const n = norm(name);
  if (!n) return null;
  const local = communeByName.get(n);
  if (local) return [local.lon, local.lat];
  return null;
}

/* ───────────────────────── Lecture & classification ───────────────────────── */

function text(v) {
  if (v == null) return '';
  if (typeof v === 'string') return clean(v);
  if (Array.isArray(v)) {
    const fr = v.find((x) => x?.['@language'] === 'fr');
    return text(fr ?? v.map(text).find(Boolean));
  }
  if (typeof v === 'object') return text(v['@fr'] ?? v.fr ?? v['fr-FR'] ?? v['@value'] ?? v.value);
  return '';
}

const SKIP = /creat|publish|contact|owner|booking|contributor|producer/i;

function walk(node, visit, depth = 0) {
  if (node == null || depth > 12) return;
  visit(node);
  if (typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) if (!SKIP.test(k)) walk(v, visit, depth + 1);
  }
}

function findCoords(node) {
  let found = null;
  walk(node, (n) => {
    if (found || typeof n !== 'object' || Array.isArray(n)) return;
    const lat = parseNum(n.latitude ?? n['schema:latitude'] ?? n.lat);
    const lon = parseNum(n.longitude ?? n['schema:longitude'] ?? n.lon ?? n.lng);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      found = { lat, lon };
      return;
    }
    if (Array.isArray(n.coordinates) && n.coordinates.length >= 2) {
      const cLon = parseNum(n.coordinates[0]);
      const cLat = parseNum(n.coordinates[1]);
      if (Number.isFinite(cLat) && Number.isFinite(cLon) && Math.abs(cLat) <= 90 && Math.abs(cLon) <= 180) {
        found = { lat: cLat, lon: cLon };
      }
    }
  });
  return found;
}

const deptCpRegex = new RegExp(`^(${DEPT_CODES.join('|')})\\d{3}$`);

function findPlace(node) {
  let cp = '', city = '';
  walk(node, (n) => {
    if (typeof n !== 'object' || Array.isArray(n)) return;
    for (const [k, v] of Object.entries(n)) {
      if (/postalcode/i.test(k)) cp ||= arr(v).map(String).find((x) => deptCpRegex.test(x)) || '';
      if (/addresslocality|^commune$|hasaddresscity/i.test(k)) city ||= text(v?.label ?? v?.['rdfs:label'] ?? v);
    }
  });
  const c = communeByName.get(norm(city)) || communes.find((x) => x.cps.includes(cp));
  return c && (!cp || c.cps.includes(cp)) ? c : null;
}

const ROUTE_RE = /^(circuit|itin[ée]raire|boucle|sentier|randonn[ée]e|rando|parcours|voie verte|v[ée]loroute|r[ée]seau|chemin d.+ [àa] |grp? ?\d|pr ?\d|eurovelo|tour (de|du|des) .*(pied|v[ée]lo))|\b(voie verte|v[ée]loroute|circuit (p[ée]destre|v[ée]lo|vtt))\b/i;
const NOT_ROUTE = /accrobranche|aventure|golf|karting|mus[ée]e/i;
const isRouteTitle = (t) => ROUTE_RE.test(t) && !NOT_ROUTE.test(t);

function routeCategory(hint) {
  const h = norm(hint);
  if (/canoe|kayak|nautique|fluvial|barque|bateau|paddle/.test(h)) return CAT.eau;
  if (/velo|cycl|vtt|mtb|bicycle|voie verte|bike/.test(h)) return CAT.velo;
  return CAT.rando;
}

function placeCategory(title, hint = '') {
  const h = norm(`${title} ${hint}`);
  if (/memorial|memoire|remembrance|necropole|monument aux morts|cimetiere (militaire|britannique|allemand|francais|australien|chinois)|military/.test(h)) return CAT.memoire;
  if (/viewpoint|pointofview|belvedere|point de vue/.test(h)) return CAT.vue;
  if (/museum|musee|historial|centre d interpretation|culturalsite theater|maison de jules verne/.test(h)) return CAT.musee;
  if (/zoo|zooparc|aquarium|ferme pedagogique|ferme animaliere|parc animalier|animalpark/.test(h)) return CAT.zoo;
  if (/parc de loisirs|parc d attractions|amusementpark|themepark|waterpark|labyrinthe|accrobranche/.test(h)) return CAT.loisirs;
  if (/parkandgarden|botanicalgarden|jardin botanique|arboretum|parc ornithologique|jardin|parc\b/.test(h)) return CAT.parc;
  if (/naturalheritage|nature reserve|reserve naturelle|marais|baie de|foret/.test(h)) return CAT.nature;
  return CAT.chateau;
}

function frenchTitle(t) {
  const rules = [
    [/^(.*) Communal Cemetery Extension$/i, 'Extension du cimetière communal de $1'],
    [/^(.*) Communal Cemetery$/i, 'Cimetière communal de $1'],
    [/^(.*) Military Cemetery$/i, 'Cimetière militaire $1'],
    [/^(.*) British Cemetery$/i, 'Cimetière britannique $1'],
    [/^(.*) (?:War )?Memorial$/i, 'Mémorial $1'],
    [/^(.*) Cemetery$/i, 'Cimetière $1'],
  ];
  const rule = rules.find(([re]) => re.test(t));
  return cap(rule ? t.replace(rule[0], rule[1]) : t);
}

function inferPratique(item) {
  const cat = item.categorie;
  const hay = ` ${norm(`${item.titre || ''} ${item.short || ''} ${item.long || ''} ${item.theme || ''}`)} `;
  if (!BALADE.has(cat)) return { pratique: 'mixte', modes: ['pedestre', 'velo'] };
  if (cat === CAT.eau) return { pratique: 'autre', modes: [] };
  const hasVelo = cat === CAT.velo || item.theme === 'cycling' || item.theme === 'mtb'
    || /\b(velo|veloroute|voie verte|vtt|mtb|cyclable|a velo|vtc|eurovelo)\b/.test(hay);
  const hasPedestre = cat === CAT.rando || item.theme === 'hiking'
    || /\b(pedestre|randonnee|rando|sentier|a pied|marche|promenade)\b/.test(hay);
  if (hasVelo && hasPedestre) return { pratique: 'mixte', modes: ['pedestre', 'velo'] };
  if (hasVelo) return { pratique: 'velo', modes: ['velo'] };
  if (hasPedestre) return { pratique: 'pedestre', modes: ['pedestre'] };
  return { pratique: 'pedestre', modes: ['pedestre'] };
}

/* ───────────────────────── Images ───────────────────────── */

const WIDTH = 500;
const PHOTO_RE = /\.(jpe?g|png|webp)$/i;
const filePath = (name) => (PHOTO_RE.test(name)
  ? `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(name.replace(/ /g, '_'))}?width=${WIDTH}` : null);

async function wikipediaImages(items) {
  const todo = items.filter((i) => !i.image && i.wpTitle);
  for (let i = 0; i < todo.length; i += 50) {
    const batch = todo.slice(i, i + 50);
    const url = 'https://fr.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&redirects=1'
      + `&prop=pageimages&piprop=thumbnail%7Cname&pithumbsize=${WIDTH}&pilimit=50`
      + `&titles=${encodeURIComponent(batch.map((b) => b.wpTitle).join('|'))}`;
    const res = await attempt('Pageimages', () => cached(url, { gap: 300, retries: 0 }), null);
    if (!res?.query) continue;
    const alias = new Map([...arr(res.query.normalized), ...arr(res.query.redirects)].map((r) => [r.from, r.to]));
    const pages = new Map(arr(res.query.pages).map((p) => [p.title, p]));
    for (const item of batch) {
      let t = item.wpTitle;
      for (let k = 0; k < 3 && alias.has(t); k++) t = alias.get(t);
      const p = pages.get(t);
      if (p?.thumbnail && PHOTO_RE.test(p.pageimage || '')) item.image = p.thumbnail.source;
    }
  }
}

const STOP = new Set(
  'de du des la le les en sur sous aux saint sainte eglise chateau chapelle monument musee maison ancien ancienne parc jardin ferme site espace'.split(' ')
);

async function commonsImage(item) {
  const commune = item.commune.replace(/ \(.*/, '');
  const communeNorm = norm(commune);
  const allWords = norm(item.titre).split(' ').filter((w) => w.length > 2);
  const keywords = allWords.filter((w) => !STOP.has(w));
  const targetWords = keywords.length ? keywords : allWords;
  if (!targetWords.length) return null;

  // Requête souple sans guillemets stricts pour matcher "Zoo d'Amiens", "Parc de la Hotoie", etc.
  const q = `${targetWords.slice(0, 4).join(' ')} ${commune}`;
  const url = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&formatversion=2&generator=search'
    + `&gsrnamespace=6&gsrlimit=12&prop=imageinfo&iiprop=url%7Csize&iiurlwidth=${WIDTH}&gsrsearch=${encodeURIComponent(q)}`;
  const res = await attempt('Commons', () => cached(url, { gap: 350, retries: 0, timeout: 15000 }), null);

  const candidates = arr(res?.query?.pages)
    .filter((p) => PHOTO_RE.test(p.title))
    .map((p) => {
      const n = norm(p.title);
      const info = p.imageinfo?.[0];
      const matchesCommune = n.includes(communeNorm) ? 1 : 0;
      const matchedWords = targetWords.filter((w) => n.includes(w)).length;
      const isLandscape = info?.width && info?.height && info.width >= info.height ? 1 : 0;
      const isPlanOrDoc = /plan|carte|map|logo|blason|armoiries|affiche|ticket|pdf|panneau/.test(n) ? -2 : 0;
      const score = matchedWords * 3 + matchesCommune * 4 + isLandscape + isPlanOrDoc;
      return { p, info, matchedWords, matchesCommune, score };
    })
    // On accepte si la commune + au moins 1 mot-clé fort matchent, OU au moins 2 mots-clés forts
    .filter((c) => c.info?.thumburl && ((c.matchesCommune && c.matchedWords >= 1) || c.matchedWords >= 2))
    .sort((a, b) => b.score - a.score || (a.p.index ?? 99) - (b.p.index ?? 99));

  return candidates[0]?.info?.thumburl || null;
}

/* ───────────────────────── Sources multi-départements ───────────────────────── */

const DT = 'https://api.datatourisme.fr/v1';

async function fromDatatourisme() {
  const key = env.DATATOURISME_API_KEY;
  if (!key) { console.warn('⚠ DATATOURISME_API_KEY absente : source ignorée'); return []; }
  const opts = { headers: { 'X-API-Key': key }, gap: 120, retries: 1 };
  const filters = [`geo_bounding=${BBOX.n},${BBOX.w},${BBOX.s},${BBOX.e}`];
  let objects = [];
  for (const f of filters) {
    let url = `${DT}/catalog?page_size=100&lang=fr&${f}`;
    for (let page = 0; url && page < DT_MAX_PAGES; page++) {
      const res = await attempt('DATAtourisme', () => cached(url, opts), null);
      if (!res) break;
      objects.push(...arr(res.objects ?? res['@graph'] ?? res.results));
      let next = res.meta?.next;
      if (next) {
        const u = new URL(next, DT);
        u.protocol = 'https:';
        u.searchParams.delete('api_key');
        next = u.href;
      }
      url = next;
    }
    if (objects.length) break;
  }
  console.log(`DATAtourisme : ${objects.length} objets reçus`);

  const items = [];
  for (const o of objects) {
    const titre = cap(text(o.label ?? o['rdfs:label'] ?? o.nom ?? o.title ?? o.name));
    if (!titre) continue;
    const types = arr(o.type ?? o['@type']).map((t) => String(t).replace(/^.*[:/#]/, '')).join(' ');
    if (/Accommodation|FoodEstablishment|Restaurant|EntertainmentAndEvent|Store|ServiceProvider|RoadTour/.test(types)) continue;
    const route = /\w*Tour\b/.test(types) || isRouteTitle(titre);
    const isPlace = /CulturalSite|Museum|Castle|Religious|Church|Cathedral|Abbey|Remembrance|MilitaryCemetery|NaturalHeritage|PointOfView|ParkAndGarden|BotanicalGarden|RemarkableBuilding|InterpretationCentre|Zoo|AnimalPark|Aquarium|AmusementPark|ThemePark|WaterPark|LeisureComplex|TouristAttraction|EducationalFarm/.test(types);
    if (!route && !isPlace) continue;

    const place = findPlace(o.isLocatedAt ?? o);
    const pos = findCoords(o.isLocatedAt ?? o) ?? (place && { lat: place.lat, lon: place.lon });
    if (!pos || !inBox([pos.lon, pos.lat])) continue;

    const descs = arr(o.hasDescription ?? o['dc:description']);
    const long = descs.map((d) => text(d.description ?? d)).find(Boolean) || '';
    const short = descs.map((d) => text(d.shortDescription)).find(Boolean) || long;

    let image = null, gpxUrl = null;
    walk(o.hasMainRepresentation ?? o.hasRepresentation, (n) => {
      if (typeof n === 'string' && /^https:\/\/.*\.(jpe?g|png|webp)(\?|$)/i.test(n)) image ||= n;
    });
    walk(o, (n) => { if (typeof n === 'string' && /^https?:\/\/.*\.gpx(\?|$)/i.test(n)) gpxUrl ||= n; });

    const { pmr, pmrNote } = extractDatatourismePmr(o);
    const longueurKm = extractTourDistanceKm(o);
    items.push({
      key: `dt:${o.uuid ?? o.uri ?? o['@id'] ?? titre}`,
      uuid: o.uuid,
      titre,
      route,
      categorie: route ? routeCategory(`${types} ${titre}`) : placeCategory(titre, types),
      lat: pos.lat, lon: pos.lon, short, long, image: route ? null : image, gpxUrl,
      longueurKm,
      pmr,
      pmrNote,
      sources: ['DATAtourisme / Offices de Tourisme'], rank: 80,
    });
  }

  const routeItems = items.filter((i) => i.route && i.uuid).slice(0, DT_DETAIL_LIMIT);
  await runPool(routeItems, 6, async (item) => {
    const full = await attempt(`Détail ${item.titre}`, () => cached(`${DT}/catalog/${item.uuid}?lang=fr`, { ...opts, retries: 0, timeout: 15000 }), null);
    if (!full) return;
    const descs = arr(full.hasDescription ?? full['dc:description']);
    const long = descs.map((d) => text(d.description ?? d)).find(Boolean) || '';
    const short = descs.map((d) => text(d.shortDescription)).find(Boolean) || long;
    if (long) item.long ||= long;
    if (short) item.short ||= short;
    walk(full, (n) => { if (typeof n === 'string' && /^https?:\/\/.*\.gpx(\?|$)/i.test(n)) item.gpxUrl ||= n; });
    const distKm = extractTourDistanceKm(full);
    if (distKm && !item.longueurKm) item.longueurKm = distKm;
    const dtPmr = extractDatatourismePmr(full);
    if (dtPmr.pmr && !item.pmr) item.pmr = dtPmr.pmr;
    if (dtPmr.pmrNote && !item.pmrNote) item.pmrNote = dtPmr.pmrNote;
  });

  return items;
}

const MERC = 20037508.342789244;
const toMerc = (lon, lat) => [(lon * MERC) / 180, (Math.log(Math.tan(((90 + lat) * Math.PI) / 360)) / Math.PI) * MERC];
const fromMerc = ([x, y]) => (Math.abs(x) <= 180 && Math.abs(y) <= 90 ? [x, y]
  : [(x / MERC) * 180, (Math.atan(Math.exp((y / MERC) * Math.PI)) * 360) / Math.PI - 90]);

async function wmtList(theme, box, depth, found) {
  const [x1, y1] = toMerc(box.w, box.s), [x2, y2] = toMerc(box.e, box.n);
  const url = `https://${theme}.waymarkedtrails.org/api/v1/list/by_area?limit=100&bbox=${[x1, y1, x2, y2].map(Math.round).join(',')}`;
  const res = await attempt(`Waymarked ${theme}`, () => cached(url, { gap: 300, retries: 0 }), null);
  const results = arr(res?.results);
  for (const r of results) found.set(r.id, { ...r, theme });
  if (results.length >= 100 && depth < 2) {
    const mx = (box.w + box.e) / 2, my = (box.s + box.n) / 2;
    for (const q of [{ w: box.w, s: box.s, e: mx, n: my }, { w: mx, s: box.s, e: box.e, n: my },
      { w: box.w, s: my, e: mx, n: box.n }, { w: mx, s: my, e: box.e, n: box.n }]) {
      await wmtList(theme, q, depth + 1, found);
    }
  }
}

async function fromWaymarked() {
  const items = [];
  for (const theme of ['hiking', 'cycling', 'mtb']) {
    const found = new Map();
    await wmtList(theme, BBOX, 0, found);
    for (const r of found.values()) {
      const titre = cap(r.name || (r.ref ? `Itinéraire ${r.ref}` : ''));
      if (!titre) continue;
      items.push({
        key: `osm:${r.id}`, relationId: r.id, theme, titre, route: true,
        categorie: theme === 'hiking' ? CAT.rando : CAT.velo,
        sources: ['OpenStreetMap', 'Waymarked Trails'], rank: 75,
      });
    }
  }
  return items;
}

function lineStrings(node) {
  const segs = [];
  walk(node, (n) => {
    if (n?.type === 'LineString') segs.push(n.coordinates.map(fromMerc));
    if (n?.type === 'MultiLineString') for (const s of n.coordinates) segs.push(s.map(fromMerc));
  });
  return segs;
}

async function wmtGeometry(item) {
  const base = `https://${item.theme}.waymarkedtrails.org/api/v1/details/relation/${item.relationId}`;
  const info = await attempt(`Détail ${item.relationId}`, () => cached(base, { gap: 250, retries: 0, timeout: 15000 }), null);
  if (info) {
    const meters = parseNum(info.official_length ?? info.route?.length);
    if (meters > 0) item.longueurKm = meters / 1000;
    item.short ||= clean(info.description || info.tags?.description);
    const segs = lineStrings(info.route);
    if (segs.length) return segs;
  }
  const geo = await attempt(`Géométrie ${item.relationId}`, () => cached(`${base}/geometry/geojson`, { gap: 250, retries: 0, timeout: 15000 }), null);
  return geo ? lineStrings(geo) : [];
}

const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

async function overpass(query) {
  let error;
  for (const url of OVERPASS) {
    try {
      const res = await cached(url, {
        method: 'POST', body: `data=${encodeURIComponent(`[out:json][timeout:25];${query}`)}`,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 30000, retries: 0, gap: 1200,
      });
      if (res.remark && /error|timed out/i.test(res.remark) && !res.elements?.length) throw new Error(res.remark);
      return res.elements || [];
    } catch (e) { error = e; }
  }
  throw error;
}

async function fromOverpass() {
  const b = `(${BBOX.s},${BBOX.w},${BBOX.n},${BBOX.e})`;
  const queries = [
    ['route_rando', `relation["route"~"^(hiking|foot|walking)$"]["name"]${b};out center tags 300;`],
    ['route', `relation["route"~"^(bicycle|mtb|canoe)$"]["name"]${b};out center tags 200;`],
    ['rando_way', `way["highway"~"^(path|footway|track)$"]["name"]["foot"~"^(yes|designated)$"]${b};out center tags 300;`],
    ['nature', `nwr["leisure"="nature_reserve"]["name"]${b};out center tags 200;`],
    ['parc', `nwr["leisure"~"^(park|garden)$"]["name"]${b};out center tags 300;`],
    ['zoo', `nwr["tourism"~"^(zoo|aquarium)$"]["name"]${b};out center tags 150;`],
    ['loisirs', `nwr["tourism"="theme_park"]["name"]${b};out center tags 150;`],
    ['vue', `node["tourism"="viewpoint"]["name"]${b};out tags center 200;`],
  ];

  const items = [];
  const waysByName = new Map();

  for (const [kind, q] of queries) {
    const elements = await attempt(`Overpass ${kind}`, () => overpass(q), []);
    for (const e of elements) {
      const t = e.tags || {};
      const titre = cap(t['name:fr'] || t.name);
      const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
      if (!titre || lat == null) continue;
      const pmr = normalizePmr(t.wheelchair);
      const pmrNote = clean(t['wheelchair:description:fr'] || t['wheelchair:description']) || undefined;

      if (kind === 'rando_way') {
        const groupKey = norm(titre);
        const entry = waysByName.get(groupKey) || {
          key: `osm-way:${groupKey}`, wayIds: [], titre, route: true, lat, lon,
          categorie: CAT.rando, short: clean(t['description:fr'] || t.description),
          longueurKm: parseFloat(t.distance) || null, pmr, pmrNote, sources: ['OpenStreetMap'], rank: 62,
        };
        if (pmr && !entry.pmr) entry.pmr = pmr;
        if (pmrNote && !entry.pmrNote) entry.pmrNote = pmrNote;
        entry.wayIds.push(e.id);
        waysByName.set(groupKey, entry);
        continue;
      }

      const isRandoRel = kind === 'route_rando';
      const route = isRandoRel || kind === 'route';
      items.push({
        key: `osm:${e.id}`,
        relationId: route ? e.id : undefined,
        titre,
        route,
        lat,
        lon,
        categorie: isRandoRel
          ? CAT.rando
          : route
            ? routeCategory(`${t.route} ${titre}`)
            : kind === 'vue'
              ? CAT.vue
              : kind === 'zoo'
                ? CAT.zoo
                : kind === 'loisirs'
                  ? CAT.loisirs
                  : kind === 'parc'
                    ? CAT.parc
                    : CAT.nature,
        short: clean(t['description:fr'] || t.description),
        longueurKm: parseFloat(t.distance) || null,
        pmr,
        pmrNote,
        sources: ['OpenStreetMap'],
        rank: isRandoRel ? 65 : (kind === 'zoo' || kind === 'loisirs') ? 70 : 55,
      });
    }
  }
  return [...items, ...waysByName.values()];
}

async function overpassGeometry(id) {
  const q = `(relation(${id});rel(r););out geom(${BBOX.s},${BBOX.w},${BBOX.n},${BBOX.e});`;
  const elements = await attempt(`Tracé OSM ${id}`, () => overpass(q), []);
  const segs = [];
  for (const rel of elements) {
    for (const m of arr(rel.members)) {
      const pts = arr(m.geometry).filter(Boolean).map((p) => [p.lon, p.lat]);
      if (m.type === 'way' && pts.length > 1) segs.push(pts);
    }
  }
  return segs;
}

async function overpassWaysGeometry(wayIds) {
  if (!wayIds?.length) return [];
  const ids = wayIds.slice(0, 80).join(',');
  const q = `way(id:${ids});out geom(${BBOX.s},${BBOX.w},${BBOX.n},${BBOX.e});`;
  const elements = await attempt(`Tracé chemins OSM (${wayIds.length})`, () => overpass(q), []);
  const segs = [];
  for (const el of elements) {
    const pts = arr(el.geometry).filter(Boolean).map((p) => [p.lon, p.lat]);
    if (el.type === 'way' && pts.length > 1) segs.push(pts);
  }
  return segs;
}

async function sparqlForDept(deptCode, clause) {
  const query = `SELECT ?item ?label ?desc ?coord ?img ?merimee ?museo ?unesco ?wp WHERE {
    ?c wdt:P374 ?insee . FILTER(STRSTARTS(?insee, "${deptCode}"))
    ?item wdt:P131 ?c ; wdt:P625 ?coord ; rdfs:label ?label . FILTER(LANG(?label) = "fr")
    ${clause}
    OPTIONAL { ?item schema:description ?desc FILTER(LANG(?desc) = "fr") }
    OPTIONAL { ?item wdt:P18 ?img }
    OPTIONAL { ?item wdt:P380 ?merimee }
    OPTIONAL { ?item wdt:P539 ?museo }
    OPTIONAL { ?item wdt:P757 ?unesco }
    OPTIONAL { ?wp schema:about ?item ; schema:isPartOf <https://fr.wikipedia.org/> }
  }`;
  const res = await cached('https://query.wikidata.org/sparql', {
    method: 'POST', body: `query=${encodeURIComponent(query)}`, timeout: 75000, gap: 1500,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/sparql-results+json' },
  });
  return res.results.bindings;
}

async function fromWikidata() {
  const clauses = {
    monuments: '{ ?item wdt:P1435 [] } UNION { ?item wdt:P380 [] }',
    musees: '{ ?item wdt:P539 [] } UNION { ?item wdt:P31/wdt:P279* wd:Q33506 }',
    memoire: '?item wdt:P31/wdt:P279* wd:Q5003624 .',
  };
  const byId = new Map();
  for (const deptCode of DEPT_CODES) {
    for (const [name, clause] of Object.entries(clauses)) {
      const rows = await attempt(`Wikidata ${deptCode} ${name}`, () => sparqlForDept(deptCode, clause), []);
      for (const r of rows) {
        const qid = r.item.value.split('/').pop();
        const m = r.coord.value.match(/Point\(([-\d.]+) ([-\d.]+)\)/);
        const titre = frenchTitle(r.label.value);
        if (!m || /^(calvaire|croix|oratoire)\b/i.test(titre)) continue;
        const item = byId.get(qid) || {
          key: `wd:${qid}`, titre, route: false, lon: Number(m[1]), lat: Number(m[2]),
          short: cap(r.desc?.value), sources: ['Wikidata'], rank: 60,
          categorie: name === 'musees' ? CAT.musee : name === 'memoire' ? CAT.memoire : placeCategory(titre),
        };
        if (r.img && !item.image) item.image = filePath(decodeURIComponent(r.img.value.split('/Special:FilePath/')[1] || ''));
        if (r.wp) { item.wpTitle = decodeURIComponent(r.wp.value.split('/wiki/')[1]).replace(/_/g, ' '); item.rank = 90; }
        if (r.merimee) item.merimee = r.merimee.value;
        if (r.museo) item.museo = r.museo.value;
        if (r.museo && item.categorie === CAT.chateau) item.categorie = CAT.musee;
        if (r.unesco) { item.categorie = CAT.unesco; item.rank = 100; }
        byId.set(qid, item);
      }
    }
  }
  for (const i of byId.values()) {
    if (i.merimee) i.sources.push('Base Mérimée');
    if (i.museo) i.sources.push('Muséofile');
  }
  return [...byId.values()];
}

async function fromCulture() {
  const items = [];
  const headers = {
    'User-Agent': `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 ${UA}`,
  };
  const deptNames = DEPT_CODES.map((d) => (DEPT_LABELS[d] || d).replace(/\s*\(.*\)/, '')).filter(Boolean);

  for (const deptName of deptNames) {
    for (const [dataset, source] of [
      ['liste-des-immeubles-proteges-au-titre-des-monuments-historiques', 'Base Mérimée'],
      ['musees-de-france-base-museofile', 'Muséofile'],
    ]) {
      for (let offset = 0; offset < 2000; offset += 100) {
        const url = `https://data.culture.gouv.fr/api/explore/v2.1/catalog/datasets/${dataset}/records?limit=100&offset=${offset}&where=${encodeURIComponent(`search("${deptName}")`)}`;
        const res = await attempt(`${source} ${deptName}`, () => cached(url, { headers, retries: 0, gap: 600, timeout: 15000 }), null);
        for (const r of arr(res?.results)) {
          const titre = cap(r.titre_editorial_de_la_notice || r.appellation_courante || r.nom_officiel || r.denomination_de_l_edifice || r.tico);
          const geo = r.coordonnees_au_format_wgs84 || r.coordonnees || r.geolocalisation || r.geo_point_2d;
          const pos = findCoords(geo);
          if (!titre || !pos || /^(calvaire|croix|oratoire)\b/i.test(titre)) continue;
          const ref = r.reference || r.ref || r.identifiant;
          const museum = source === 'Muséofile';
          items.push({
            key: `${museum ? 'mu' : 'mh'}:${ref || titre}`, titre, route: false, ...pos,
            categorie: museum ? CAT.musee : placeCategory(titre),
            short: clean(r.historique || r.description_de_l_edifice || r.histoire),
            [museum ? 'museo' : 'merimee']: ref, sources: [source], rank: 55,
          });
        }
        if (arr(res?.results).length < 100) break;
      }
    }
  }
  return items;
}

/* ───────────────────────── Assemblage & génération OSRM/Overpass des tracés ───────────────────────── */

function stitch(segments) {
  const rest = segments.filter((s) => s.length > 1).map((s) => [...s]);
  const near = (a, b) => km({ lon: a[0], lat: a[1] }, { lon: b[0], lat: b[1] }) < 0.06;
  const out = [];
  while (rest.length) {
    let line = rest.shift();
    for (let i = 0; i < rest.length; i++) {
      const s = rest[i];
      if (near(line.at(-1), s[0])) line = line.concat(s.slice(1));
      else if (near(line.at(-1), s.at(-1))) line = line.concat(s.reverse().slice(1));
      else if (near(line[0], s.at(-1))) line = s.concat(line.slice(1));
      else if (near(line[0], s[0])) line = line.reverse().concat(line.slice(1));
      else continue;
      rest.splice(i, 1);
      i = -1;
    }
    out.push(line);
  }
  return out.sort((a, b) => b.length - a.length);
}

function clip(segments) {
  const out = [];
  for (const s of segments) {
    let cur = [];
    for (const p of s) {
      if (inBox(p)) cur.push(p);
      else { if (cur.length > 1) out.push(cur); cur = []; }
    }
    if (cur.length > 1) out.push(cur);
  }
  return out;
}

async function stagesFromText(item) {
  const title = item.titre
    .replace(/^.*?\b(?:chemin|itinéraire|randonnée|circuit|boucle|voie verte|véloroute|sentier|parcours)\s+(?=d['’]|de |entre |à |autour )/i, '')
    .replace(/^(?:d['’]|de |entre |à |autour de |autour d['’])/i, '');
  const parts = title.split(/\s+(?:[-–—>→]|à|et|vers)\s+|\s*[:,/()]\s*/i)
    .map((p) => p.replace(/^(?:d['’]|de |du |à )/i, '').trim()).filter(Boolean);
  const points = [];
  for (const part of parts) {
    const p = await geocodeName(part);
    if (p) points.push(p);
  }
  if (points.length >= 2) return points;
  const hay = ` ${norm(`${item.titre} ${item.long || item.short || ''}`)} `;
  const mentioned = communes
    .filter((c) => c.nom.length >= 5 && hay.includes(` ${norm(c.nom)} `))
    .sort((a, b) => hay.indexOf(` ${norm(a.nom)} `) - hay.indexOf(` ${norm(b.nom)} `))
    .slice(0, 8).map((c) => [c.lon, c.lat]);
  return mentioned.length > points.length ? mentioned : points;
}

async function fetchWaterwaySegment(lat, lon, distanceKm = 6) {
  const radiusM = Math.max(2000, Math.min(Math.round((distanceKm || 6) * 700), 7000));
  const query = `[out:json][timeout:18];(way["waterway"~"river|canal|stream|ditch|drain"](around:${radiusM},${lat},${lon});way["natural"="water"](around:${radiusM},${lat},${lon}););out geom;`;
  const elements = await attempt('Tracé nautique OSM', () => overpass(query), []);
  const segs = elements
    .filter((el) => el.type === 'way' && Array.isArray(el.geometry) && el.geometry.length >= 2)
    .map((w) => w.geometry.map((pt) => [Number(pt.lon.toFixed(6)), Number(pt.lat.toFixed(6))]));
  const stitched = stitch(segs);
  return stitched[0] && stitched[0].length >= 6 ? stitched[0] : null;
}

async function fetchOsrmLoopSegment(lat, lon, distanceKm = 6, seedAngle = 0, profile = 'foot') {
  const maxRadius = profile === 'foot' ? 4.5 : 11;
  const radiusKm = Math.max(0.5, Math.min((distanceKm || 6) / 4.2, maxRadius));
  const dLat = radiusKm / 111.32;
  const dLon = radiusKm / (111.32 * Math.cos((lat * Math.PI) / 180));

  const angles = [seedAngle, seedAngle + (2 * Math.PI) / 3, seedAngle + (4 * Math.PI) / 3];
  const wp0 = [lon, lat];
  const waypoints = [wp0];
  for (const a of angles) {
    waypoints.push([
      lon + dLon * (Math.cos(a) - Math.cos(seedAngle) * 0.5),
      lat + dLat * (Math.sin(a) - Math.sin(seedAngle) * 0.5),
    ]);
  }
  waypoints.push(wp0);

  const coordsParam = waypoints.map((p) => `${p[0].toFixed(5)},${p[1].toFixed(5)}`).join(';');
  const profiles = profile === 'foot' ? ['foot', 'driving'] : ['driving'];

  for (const prof of profiles) {
    const url = `https://router.project-osrm.org/route/v1/${prof}/${coordsParam}?overview=full&geometries=geojson`;
    const data = await attempt(`OSRM ${prof}`, () => cached(url, { gap: 450, retries: 1, timeout: 10000 }), null);
    const geom = data?.routes?.[0]?.geometry?.coordinates;
    if (Array.isArray(geom) && geom.length >= 6) {
      return geom.map(([gLon, gLat]) => [Number(gLon.toFixed(6)), Number(gLat.toFixed(6))]);
    }
  }
  return null;
}

function loopAround([lon, lat], lengthTarget) {
  const r = Math.min(Math.max((lengthTarget || 6) / (2 * Math.PI), 0.6), 6);
  return Array.from({ length: 25 }, (_, i) => {
    const a = (i / 24) * 2 * Math.PI;
    return [lon + (r * Math.sin(a)) / (111.32 * Math.cos((lat * Math.PI) / 180)), lat + (r * (Math.cos(a) - 1)) / 110.57];
  });
}

async function buildTrace(item) {
  let segs = [];
  if (item.theme) segs = await wmtGeometry(item);
  if (!segs.length && item.gpxUrl) segs = await attempt('GPX DATAtourisme', async () => {
    const res = await fetch(item.gpxUrl, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return parseGpxSegments(await res.text());
  }, []);
  if (!segs.length && item.relationId) segs = await overpassGeometry(item.relationId);
  if (!segs.length && item.wayIds?.length) segs = await overpassWaysGeometry(item.wayIds);

  segs = clip(stitch(segs));
  if (segs.length && traceLengthKm(segs) >= 0.3) return { segs, approx: false };

  const points = await stagesFromText(item);
  if (points.length >= 2) return { segs: clip([points]), approx: true };

  const start = item.lat != null ? [item.lon, item.lat] : points[0];
  if (!start) return { segs: [], approx: true };

  const isNautique = item.categorie === CAT.eau;
  const isPedestre = item.categorie === CAT.rando || item.categorie === CAT.nature;
  const generated = isNautique
    ? await fetchWaterwaySegment(start[1], start[0], item.longueurKm || 6)
    : await fetchOsrmLoopSegment(start[1], start[0], item.longueurKm || (isPedestre ? 6 : 12), hashSeed(item.key || item.titre), isPedestre ? 'foot' : 'driving');

  if (generated && generated.length >= 6) {
    return { segs: clip([generated]), approx: true };
  }

  return { segs: clip([loopAround(start, item.longueurKm)]), approx: true };
}

function svgMap(title, trace, distanceKm = null) {
  const pts = trace?.segs?.flat() || [];
  if (pts.length < 2) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" role="img" aria-label="${xml(title)}">`
      + `<title>${xml(title)}</title><rect width="640" height="360" fill="#FBF6EC"/>`
      + `<circle cx="320" cy="180" r="8" fill="#0F4C5C" stroke="#fff" stroke-width="2"/></svg>\n`;
  }
  const lons = pts.map((p) => p[0]);
  const lats = pts.map((p) => p[1]);
  const minLon = Math.min(...lons), maxLon = Math.max(...lons);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats);
  const spanLon = Math.max(maxLon - minLon, 0.004);
  const spanLat = Math.max(maxLat - minLat, 0.004);
  const W = 640, H = 360, pad = 44;

  const svgPoints = pts
    .map(([lon, lat]) => {
      const x = pad + ((lon - minLon) / spanLon) * (W - pad * 2);
      const y = H - pad - ((lat - minLat) / spanLat) * (H - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const start = svgPoints.split(' ')[0].split(',');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`
    + `<rect width="${W}" height="${H}" fill="#F6F3EC"/>`
    + `<polyline fill="none" stroke="#0B6B5D" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" points="${svgPoints}"/>`
    + `<circle cx="${start[0]}" cy="${start[1]}" r="7" fill="#16A34A" stroke="#FFFFFF" stroke-width="2.5"/>`
    + `<rect x="20" y="20" rx="10" ry="10" width="600" height="44" fill="#FFFFFF" fill-opacity="0.9"/>`
    + `<text x="34" y="47" font-family="system-ui, sans-serif" font-size="16" font-weight="700" fill="#1B2A3A">${xml(title.slice(0, 56))}</text>`
    + (distanceKm ? `<text x="606" y="47" text-anchor="end" font-family="system-ui, sans-serif" font-size="14" font-weight="700" fill="#0B6B5D">${distanceKm} km</text>` : '')
    + `</svg>\n`;
}

function gpxDoc(title, segs, approx) {
  const pt = (tag, [lon, lat, ele]) => (Number.isFinite(ele)
    ? `<${tag} lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"><ele>${ele.toFixed(1)}</ele></${tag}>`
    : `<${tag} lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"/>`);
  const warning = approx ? 'Tracé indicatif reconstitué : ne pas utiliser pour la navigation.' : 'Données © contributeurs OpenStreetMap / offices de tourisme.';
  const body = approx
    ? segs.map((s) => `<rte><name>${xml(title)}</name>${s.map((p) => pt('rtept', p)).join('')}</rte>`).join('')
    : `<trk><name>${xml(title)}</name>${segs.map((s) => `<trkseg>${s.map((p) => pt('trkpt', p)).join('')}</trkseg>`).join('')}</trk>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Tout pres - Hauts-de-France" xmlns="http://www.topografix.com/GPX/1/1">`
    + `<metadata><name>${xml(title)}</name><desc>${xml(warning)}</desc></metadata>${body}</gpx>\n`;
}

function dedupe(items) {
  const out = [], byName = new Map(), byRef = new Map();
  for (const item of [...items].sort((a, b) => b.rank - a.rank)) {
    const name = `${item.route}|${norm(item.titre)}`;
    const refs = [item.relationId && `r${item.relationId}`, item.merimee && `m${item.merimee}`, item.museo && `u${item.museo}`].filter(Boolean);
    const twin = refs.map((r) => byRef.get(r)).find(Boolean)
      || (byName.get(name) || []).find((o) => o.lat == null || item.lat == null || km(o, item) < (item.route ? 8 : 1.5));
    if (twin) {
      for (const f of ['relationId', 'theme', 'lat', 'lon', 'image', 'wpTitle', 'merimee', 'museo', 'long', 'short', 'longueurKm', 'gpxUrl', 'pmr', 'pmrNote']) twin[f] ||= item[f];
      if (item.wayIds?.length) twin.wayIds = [...new Set([...(twin.wayIds || []), ...item.wayIds])];
      twin.sources = [...new Set([...twin.sources, ...item.sources])];
      refs.forEach((r) => byRef.set(r, twin));
      continue;
    }
    out.push(item);
    byName.set(name, [...(byName.get(name) || []), item]);
    refs.forEach((r) => byRef.set(r, item));
  }
  return out;
}

function selectBalancedItems(items, limit) {
  if (items.length <= limit) return items;
  const byDept = new Map();
  for (const item of items) {
    const d = item.dept || 'OTHER';
    if (!byDept.has(d)) byDept.set(d, []);
    byDept.get(d).push(item);
  }
  const orderedDepts = [...DEPT_CODES, ...[...byDept.keys()].filter((d) => !DEPT_CODES.includes(d))];
  const selected = [];
  let added = true;
  while (selected.length < limit && added) {
    added = false;
    for (const d of orderedDepts) {
      const bucket = byDept.get(d);
      if (bucket && bucket.length > 0) {
        selected.push(bucket.shift());
        added = true;
        if (selected.length >= limit) break;
      }
    }
  }
  return selected;
}

async function main() {
  const t0 = Date.now();
  await Promise.all([path.dirname(OUT), MAPS, GPX, CACHE].map((d) => mkdir(d, { recursive: true })));
  await loadGeo();

  const raw = [];
  for (const [name, source] of [['DATAtourisme', fromDatatourisme], ['Waymarked', fromWaymarked], ['Overpass', fromOverpass], ['Wikidata', fromWikidata], ['Culture', fromCulture]]) {
    raw.push(...await attempt(name, source, []));
  }

  const deduped = dedupe(raw);
  const routeCandidates = deduped.filter((c) => c.route).sort((a, b) => b.rank - a.rank).slice(0, MAX_ROUTES);
  const placeCandidates = deduped.filter((c) => !c.route).sort((a, b) => b.rank - a.rank);

  const resolvedRoutes = await runPool(routeCandidates, 4, async (c, idx) => {
    const trace = await buildTrace(c);
    const start = trace.segs.flat().find(inBox);
    if (!start) return null;
    const info = await resolveCommuneAndDept(start[1], start[0]) || labelCommuneNear({ lat: start[1], lon: start[0] });
    if (!info) return null;

    const { metrics: elevationMetrics } = await elevation.forRoute(trace, {
      label: c.titre, index: idx + 1, total: routeCandidates.length,
    });

    return { ...c, trace, lon: start[0], lat: start[1], commune: info.label, dept: info.dept, ...elevationMetrics };
  });

  const resolvedPlaces = await runPool(placeCandidates, 8, async (c) => {
    if (c.lat == null || c.lon == null || !inBox([c.lon, c.lat])) return null;
    const info = await resolveCommuneAndDept(c.lat, c.lon);
    if (!info) return null;
    return { ...c, commune: info.label, dept: info.dept };
  });

  const allResolved = [...resolvedRoutes.filter(Boolean), ...resolvedPlaces.filter(Boolean)];
  if (allResolved.length > MAX_ITEMS) {
    console.warn(`⚠ Plafonnement MAX_ITEMS (${MAX_ITEMS}) sur ${allResolved.length} fiches : répartition équilibrée par département.`);
  }
  const items = selectBalancedItems(allResolved, MAX_ITEMS);

  const deptCounts = Object.fromEntries(DEPT_CODES.map((d) => [d, items.filter((i) => i.dept === d).length]));
  console.log('Répartition par département :', deptCounts);

  await wikipediaImages(items.filter((i) => !i.route));
  let searches = 0;
  const needCommons = items.filter((i) => !i.route && !i.image).slice(0, COMMONS_LIMIT);
  await runPool(needCommons, 6, async (item) => {
    if (searches >= COMMONS_LIMIT) return;
    searches++;
    item.image = await commonsImage(item);
  });

  const files = [];
  const output = items.map((c) => {
    const id = makeId(c.titre, c.key);
    const long = clean(c.long || c.short);
    const computedTraceKm = c.route ? traceLengthKm(c.trace?.segs) : 0;
    const rawRouteKm = c.route
      ? (typeof c.longueurKm === 'number' && Number.isFinite(c.longueurKm) && c.longueurKm > 0
        ? c.longueurKm
        : computedTraceKm >= 0.3
          ? computedTraceKm
          : null)
      : null;
    const distanceKm = rawRouteKm !== null && rawRouteKm > 0 ? Number(rawRouteKm.toFixed(1)) : null;
    const deptLabel = DEPT_LABELS[c.dept] || c.dept || 'Territoire';
    const fallbackText = `${c.categorie} à ${c.commune.replace(/ \(.*/, '')} (${deptLabel})${distanceKm ? `, environ ${Math.round(distanceKm)} km` : ''}.`;
    const description = summarize(clean(c.short) || fallbackText);
    const { pratique, modes } = inferPratique(c);
    const denivelePositifM = c.route ? (c.denivelePositifM ?? null) : null;
    const deniveleNegatifM = c.route ? (c.deniveleNegatifM ?? null) : null;
    const difficulte = classifyDifficulty(denivelePositifM, distanceKm, c.categorie);
    const pmr = normalizePmr(c.pmr);
    const pmrNote = clean(c.pmrNote) || undefined;

    let image = c.route ? null : c.image;
    if (!image) {
      files.push([path.join(MAPS, `${id}.svg`), svgMap(c.titre, c.trace, distanceKm)]);
      image = `/maps/${id}.svg`;
    }
    if (c.route) files.push([path.join(GPX, `${id}.gpx`), gpxDoc(c.titre, c.trace.segs, c.trace.approx)]);

    return {
      id,
      titre: c.titre,
      type: BALADE.has(c.categorie) ? 'balade' : 'patrimoine',
      categorie: c.categorie,
      pratique,
      modes,
      commune: c.commune,
      departement: c.dept,
      lat: Number(c.lat.toFixed(5)),
      lon: Number(c.lon.toFixed(5)),
      ...(distanceKm !== null ? { distanceKm } : {}),
      ...(denivelePositifM !== null ? { denivelePositifM } : {}),
      ...(deniveleNegatifM !== null ? { deniveleNegatifM } : {}),
      difficulte,
      ...(pmr ? { pmr } : {}),
      ...(pmrNote ? { pmrNote } : {}),
      description,
      ...(long.length > description.length ? { descriptionDetaillee: long } : {}),
      image,
      ...(c.route ? { gpx: `/gpx/${id}.gpx` } : {}),
      ...(c.route && c.trace.approx ? { traceApproximatif: true } : {}),
      source: c.sources.join(' + '),
    };
  }).sort((a, b) => CAT_ORDER.indexOf(a.categorie) - CAT_ORDER.indexOf(b.categorie) || a.titre.localeCompare(b.titre, 'fr'));

  let previous = [];
  try { previous = JSON.parse(await readFile(OUT, 'utf8')).items || []; } catch { /* premier passage */ }
  const balades = (list) => list.filter((i) => i.type === 'balade').length;
  const degraded = output.length < MIN_ITEMS
    || (balades(previous) > 0 && balades(output) < balades(previous) * 0.5)
    || (previous.length >= MIN_ITEMS && output.length < previous.length * 0.5);
  if (degraded) {
    console.log(`::warning::Collecte dégradée (${output.length} fiches, ${balades(output)} balades) : fichier précédent conservé.`);
    if (previous.length < MIN_ITEMS) process.exitCode = 1;
    return;
  }

  for (const [file, content] of files) await writeAtomic(file, content);
  await writeAtomic(OUT, `${JSON.stringify({
    departement: DEPT_CODES.map((d) => DEPT_LABELS[d] || d).join(' • '),
    departements: DEPT_CODES,
    geoLoadedDepts,
    misAJourLe: new Date().toISOString(),
    total: output.length,
    items: output,
  }, null, 2)}\n`);

  const kept = new Set(output.flatMap((i) => [i.image, i.gpx]));
  for (const ref of previous.flatMap((i) => [i.image, i.gpx])) {
    if (/^\/(maps|gpx)\/[\w-]+\.(svg|gpx)$/.test(ref || '') && !kept.has(ref)) {
      await unlink(path.join(ROOT, 'public', ref)).catch(() => {});
    }
  }

  console.log(`✔ ${output.length} fiches écrites en ${Math.round((Date.now() - t0) / 1000)}s (${DEPT_CODES.join(', ')})`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
