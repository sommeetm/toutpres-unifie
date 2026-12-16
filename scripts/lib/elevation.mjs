// scripts/lib/elevation.mjs
// Dénivelés (D+ / D−) des itinéraires. ESM, Node 20+, sans dépendance.
//
// Ordre de préférence pour obtenir les altitudes d'un tracé réel :
//   1. <ele> du GPX source (si présent, complet et plausible)
//   2. IGN RGE ALTI (Géoplateforme, gratuit, sans clé, précision métrique en France)
//   3. Open-Meteo Elevation (Copernicus 90 m, gratuit, sans clé)
//   4. rien : dénivelés = null (jamais de valeur inventée)
//
// Les tracés « indicatifs » (reconstitués depuis des noms d'étapes ou un cercle
// autour d'un point) ne reçoivent AUCUN dénivelé : le profil d'une ligne fictive
// n'a pas de sens.
//
// Le service ne lève jamais d'exception : en cas de problème il renvoie des null
// et journalise la cause.

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';

/** À incrémenter si l'algorithme change : invalide le cache par itinéraire. */
export const ALGO_VERSION = 2;

const DAY = 24 * 3600e3;
const NULL_METRICS = Object.freeze({
  denivelePositifM: null, deniveleNegatifM: null, altitudeMinM: null, altitudeMaxM: null,
});

/* ───────────────────────── Paramètres ───────────────────────── */

export const SOURCES = {
  gpx: { label: 'GPX', stepM: 25, maxPoints: 3000, thresholdM: 4, smoothM: 100 },
  ign: { label: 'IGN RGE ALTI', stepM: 30, maxPoints: 1200, thresholdM: 2, smoothM: 90, chunk: 150 },
  openmeteo: { label: 'Open-Meteo', stepM: 90, maxPoints: 1000, thresholdM: 3, smoothM: 270, chunk: 100 },
};

// Garde-fous élargis aux départements 80, 60 et 02 + marges limitrophes
const ALT_MIN_OK = -15;
const ALT_MAX_OK = 450;
const MAX_DPLUS_PER_KM = 85;
const MAX_MISSING_RATIO = 0.1;
const BREAKER_AFTER = 5;

/* ───────────────────────── Géométrie ───────────────────────── */

const R_EARTH = 6371008.8;
const RAD = Math.PI / 180;

export function distM(a, b) {
  const dLat = (b[1] - a[1]) * RAD;
  const dLon = (b[0] - a[0]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(h));
}

const validPoint = (p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]);
const cleanSegs = (segs) => (Array.isArray(segs) ? segs : [])
  .map((s) => (Array.isArray(s) ? s.filter(validPoint) : []))
  .filter((s) => s.length > 1);

function segLengthM(seg) {
  let l = 0;
  for (let i = 1; i < seg.length; i++) l += distM(seg[i - 1], seg[i]);
  return l;
}

function resampleSegment(seg, n) {
  const cum = [0];
  for (let i = 1; i < seg.length; i++) cum.push(cum[i - 1] + distM(seg[i - 1], seg[i]));
  const total = cum.at(-1);
  const out = [];
  let j = 1;
  for (let k = 0; k < n; k++) {
    const t = (total * k) / (n - 1);
    while (j < seg.length - 1 && cum[j] < t) j++;
    const a = seg[j - 1], b = seg[j];
    const span = cum[j] - cum[j - 1];
    const f = span > 0 ? Math.min(1, Math.max(0, (t - cum[j - 1]) / span)) : 0;
    const ea = Number.isFinite(a[2]) ? a[2] : null;
    const eb = Number.isFinite(b[2]) ? b[2] : null;
    out.push({
      lon: a[0] + (b[0] - a[0]) * f,
      lat: a[1] + (b[1] - a[1]) * f,
      ele: ea !== null && eb !== null ? ea + (eb - ea) * f : (ea ?? eb),
    });
  }
  return out;
}

function resampleAll(segs, stepM, maxPoints) {
  const lengths = segs.map(segLengthM);
  const total = lengths.reduce((a, b) => a + b, 0);
  const step = Math.max(stepM, total / maxPoints);
  const out = [];
  segs.forEach((seg, i) => {
    if (lengths[i] < 1) return;
    const n = Math.max(2, Math.ceil(lengths[i] / step) + 1);
    out.push(resampleSegment(seg, n));
  });
  return { profiles: out, totalM: total, stepM: step };
}

/* ───────────────────────── Lecture GPX (avec <ele>) ───────────────────────── */

export function parseGpxSegments(xmlText) {
  const segs = [];
  for (const block of String(xmlText).split(/<\/trkseg>|<\/rte>/)) {
    const seg = [];
    for (const m of block.matchAll(/<(trkpt|rtept)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/g)) {
      const lat = Number(m[2].match(/\blat\s*=\s*["']([-+\d.eE]+)["']/)?.[1]);
      const lon = Number(m[2].match(/\blon\s*=\s*["']([-+\d.eE]+)["']/)?.[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const ele = Number(m[3]?.match(/<ele>\s*([-+\d.eE]+)\s*<\/ele>/)?.[1]);
      seg.push(Number.isFinite(ele) ? [lon, lat, ele] : [lon, lat]);
    }
    if (seg.length > 1) segs.push(seg);
  }
  return segs;
}

/* ───────────────────────── Traitement du signal d'altitude ───────────────────────── */

export function fillGaps(values, maxMissing = MAX_MISSING_RATIO) {
  const miss = values.filter((v) => !Number.isFinite(v)).length;
  if (miss === 0) return values.slice();
  if (miss / values.length > maxMissing || miss === values.length) return null;
  const out = values.slice();
  let i = 0;
  while (i < out.length) {
    if (Number.isFinite(out[i])) { i++; continue; }
    let j = i;
    while (j < out.length && !Number.isFinite(out[j])) j++;
    const left = i > 0 ? out[i - 1] : null;
    const right = j < out.length ? out[j] : null;
    for (let k = i; k < j; k++) {
      if (left === null) out[k] = right;
      else if (right === null) out[k] = left;
      else out[k] = left + ((right - left) * (k - i + 1)) / (j - i + 1);
    }
    i = j;
  }
  return out;
}

function windowed(values, win, fn) {
  const half = Math.floor(win / 2);
  return values.map((_, i) => fn(values.slice(Math.max(0, i - half), Math.min(values.length, i + half + 1))));
}
const medianOf = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const meanOf = (a) => a.reduce((x, y) => x + y, 0) / a.length;

export function smoothProfile(values, effStepM, smoothM) {
  const med = windowed(values, 5, medianOf);
  const win = Math.max(3, Math.round(smoothM / Math.max(effStepM, 1)) | 1);
  return windowed(med, win % 2 ? win : win + 1, meanOf);
}

export function gainLoss(values, thr) {
  if (values.length < 2) return { gain: 0, loss: 0 };
  let gain = 0, loss = 0;
  let dir = 0, pivot = values[0], ext = values[0], lo = values[0], hi = values[0];
  for (let i = 1; i < values.length; i++) {
    const v = values[i];
    if (dir === 0) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
      if (v - lo >= thr) { dir = 1; pivot = lo; ext = v; }
      else if (hi - v >= thr) { dir = -1; pivot = hi; ext = v; }
    } else if (dir === 1) {
      if (v > ext) ext = v;
      else if (ext - v >= thr) { gain += ext - pivot; pivot = ext; dir = -1; ext = v; }
    } else {
      if (v < ext) ext = v;
      else if (v - ext >= thr) { loss += pivot - ext; pivot = ext; dir = 1; ext = v; }
    }
  }
  if (dir === 1) gain += ext - pivot;
  else if (dir === -1) loss += pivot - ext;
  return { gain, loss };
}

export function metricsFromProfiles(profiles, { thresholdM, smoothM, effStepM }) {
  let gain = 0, loss = 0, min = Infinity, max = -Infinity;
  for (const raw of profiles) {
    if (raw.length < 2) continue;
    const s = smoothProfile(raw, effStepM, smoothM);
    const gl = gainLoss(s, thresholdM);
    gain += gl.gain; loss += gl.loss;
    for (const v of s) { if (v < min) min = v; if (v > max) max = v; }
  }
  if (!Number.isFinite(min)) return null;
  return {
    denivelePositifM: Math.round(gain),
    deniveleNegatifM: Math.round(loss),
    altitudeMinM: Math.round(min),
    altitudeMaxM: Math.round(max),
  };
}

/* ───────────────────────── Fournisseurs d'altitude ───────────────────────── */

const chunksOf = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n));
const ELEV_TTL = 365 * DAY;

async function fetchIgn(points, cached) {
  const out = [];
  for (const part of chunksOf(points, SOURCES.ign.chunk)) {
    const lon = encodeURIComponent(part.map((p) => p.lon.toFixed(6)).join('|'));
    const lat = encodeURIComponent(part.map((p) => p.lat.toFixed(6)).join('|'));
    const url = 'https://data.geopf.fr/altimetrie/1.0/calcul/alti/rest/elevation.json'
      + `?lon=${lon}&lat=${lat}&resource=ign_rge_alti_wld&delimiter=%7C&indent=false&measures=false&zonly=true`;
    const res = await cached(url, { gap: 120, retries: 2, timeout: 25000 }, ELEV_TTL);
    const arr = res?.elevations;
    if (!Array.isArray(arr) || arr.length !== part.length) throw new Error('réponse IGN inattendue');
    out.push(...arr.map((v) => { const z = typeof v === 'number' ? v : v?.z; return Number.isFinite(z) && z > -1000 ? z : null; }));
  }
  return out;
}

async function fetchOpenMeteo(points, cached) {
  const out = [];
  for (const part of chunksOf(points, SOURCES.openmeteo.chunk)) {
    const lat = part.map((p) => p.lat.toFixed(5)).join(',');
    const lon = part.map((p) => p.lon.toFixed(5)).join(',');
    const url = `https://api.open-meteo.com/v1/elevation?latitude=${lat}&longitude=${lon}`;
    const res = await cached(url, { gap: 300, retries: 2, timeout: 25000 }, ELEV_TTL);
    const arr = res?.elevation;
    if (!Array.isArray(arr) || arr.length !== part.length) throw new Error('réponse Open-Meteo inattendue');
    out.push(...arr.map((v) => (Number.isFinite(v) ? v : null)));
  }
  return out;
}

const FETCHERS = { ign: fetchIgn, openmeteo: fetchOpenMeteo };

/* ───────────────────────── Service ───────────────────────── */

async function writeAtomic(file, content) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, content, 'utf8');
  await rename(tmp, file);
}

const sha1 = (s) => createHash('sha1').update(s).digest('hex');
const r1 = (n) => Math.round(n * 10) / 10;

export function createElevationService({
  cached, cacheDir, log = console, providers = ['ign', 'openmeteo'], routeCacheDays = 180,
}) {
  const breaker = Object.fromEntries(providers.map((p) => [p, { fails: 0, off: false }]));
  const stats = { routes: 0, ok: 0, approx: 0, noTrace: 0, unavailable: 0, fromCache: 0, anomalies: 0, bySource: {} };
  const providersKey = providers.join(',');

  async function readRouteCache(key) {
    try {
      const raw = JSON.parse(await readFile(path.join(cacheDir, `elev-${key}.json`), 'utf8'));
      if (raw.v === ALGO_VERSION && Date.now() - raw.at < routeCacheDays * DAY) return raw.result;
    } catch { /* pas de cache */ }
    return null;
  }
  const writeRouteCache = (key, result) => writeAtomic(
    path.join(cacheDir, `elev-${key}.json`),
    JSON.stringify({ v: ALGO_VERSION, at: Date.now(), result }),
  ).catch(() => {});

  function signature(segs) {
    const h = createHash('sha1');
    for (const s of segs) {
      h.update('|');
      for (const p of s) h.update(`${p[0].toFixed(5)},${p[1].toFixed(5)}${Number.isFinite(p[2]) ? `,${p[2].toFixed(1)}` : ''};`);
    }
    return sha1(`${ALGO_VERSION}|${providersKey}|${h.digest('hex')}`);
  }

  function nativeProfiles(segs) {
    let total = 0, withEle = 0, min = Infinity, max = -Infinity;
    for (const s of segs) for (const p of s) {
      total++;
      if (Number.isFinite(p[2])) { withEle++; min = Math.min(min, p[2]); max = Math.max(max, p[2]); }
    }
    if (!total || withEle / total < 0.9) return null;
    if (min < ALT_MIN_OK || max > ALT_MAX_OK) return { reject: `<ele> hors plage plausible (${Math.round(min)}…${Math.round(max)} m)` };
    if (max - min < 0.5 && total > 20) return { reject: '<ele> constant (altitudes factices)' };
    const cfg = SOURCES.gpx;
    const { profiles, totalM, stepM } = resampleAll(segs, cfg.stepM, cfg.maxPoints);
    const series = profiles.map((pr) => fillGaps(pr.map((p) => p.ele)));
    if (series.some((s) => s === null)) return { reject: '<ele> lacunaires' };
    return { series, totalM, stepM };
  }

  async function demProfiles(segs, provider) {
    const cfg = SOURCES[provider];
    const { profiles, totalM, stepM } = resampleAll(segs, cfg.stepM, cfg.maxPoints);
    const flat = profiles.flat();
    const z = await FETCHERS[provider](flat, cached);
    let k = 0;
    const series = profiles.map((pr) => fillGaps(z.slice(k, (k += pr.length))));
    if (series.some((s) => s === null)) throw new Error(`trop de points sans altitude (${provider})`);
    return { series, totalM, stepM, points: flat.length };
  }

  function sanity(segs, m, totalM, cfg) {
    const warnings = [];
    if (m.altitudeMinM < ALT_MIN_OK || m.altitudeMaxM > ALT_MAX_OK) {
      warnings.push(`altitudes hors plage plausible (${m.altitudeMinM}…${m.altitudeMaxM} m)`);
    }
    if (totalM > 500 && m.denivelePositifM / (totalM / 1000) > MAX_DPLUS_PER_KM) {
      warnings.push(`D+ très élevé pour le territoire (${r1(m.denivelePositifM / (totalM / 1000))} m/km)`);
    }
    if (segs.length === 1 && distM(segs[0][0], segs[0].at(-1)) < 150) {
      const gap = Math.abs(m.denivelePositifM - m.deniveleNegatifM);
      if (gap > Math.max(3 * cfg.thresholdM, 0.2 * Math.max(m.denivelePositifM, m.deniveleNegatifM))) {
        warnings.push(`boucle asymétrique (D+ ${m.denivelePositifM} / D− ${m.deniveleNegatifM})`);
      }
    }
    return warnings;
  }

  async function compute(segs) {
    const errors = [];

    const nat = nativeProfiles(segs);
    if (nat?.series) {
      const cfg = SOURCES.gpx;
      const metrics = metricsFromProfiles(nat.series, { ...cfg, effStepM: nat.stepM });
      if (metrics) {
        return { metrics, info: { status: 'ok', source: 'gpx', lengthKm: r1(nat.totalM / 1000), points: nat.series.flat().length, warnings: sanity(segs, metrics, nat.totalM, cfg) } };
      }
    } else if (nat?.reject) errors.push(`GPX : ${nat.reject}`);

    for (const provider of providers) {
      const br = breaker[provider];
      if (br.off) { errors.push(`${SOURCES[provider].label} : désactivé (échecs répétés)`); continue; }
      try {
        const dem = await demProfiles(segs, provider);
        br.fails = 0;
        const cfg = SOURCES[provider];
        const metrics = metricsFromProfiles(dem.series, { ...cfg, effStepM: dem.stepM });
        if (!metrics) throw new Error('profil vide');
        return { metrics, info: { status: 'ok', source: provider, lengthKm: r1(dem.totalM / 1000), points: dem.points, warnings: sanity(segs, metrics, dem.totalM, cfg) } };
      } catch (e) {
        errors.push(`${SOURCES[provider].label} : ${e.message}`);
        if (++br.fails >= BREAKER_AFTER) {
          br.off = true;
          log.warn(`⚠ Altitude : ${SOURCES[provider].label} coupé pour la suite du run (${BREAKER_AFTER} échecs consécutifs)`);
        }
      }
    }
    return { metrics: { ...NULL_METRICS }, info: { status: 'unavailable', source: null, warnings: [], errors } };
  }

  async function forRoute(trace, ctx = {}) {
    stats.routes++;
    const tag = `${ctx.index != null ? `[${ctx.index}/${ctx.total ?? '?'}] ` : ''}${ctx.label ?? 'itinéraire'}`;
    try {
      const segs = cleanSegs(trace?.segs);
      if (!segs.length) {
        stats.noTrace++;
        log.log(`  ⛰ ${tag} : aucun tracé → dénivelé non calculé`);
        return { metrics: { ...NULL_METRICS }, info: { status: 'no-trace', warnings: [] } };
      }
      if (trace.approx) {
        stats.approx++;
        log.log(`  ⛰ ${tag} : tracé indicatif → dénivelé non calculé`);
        return { metrics: { ...NULL_METRICS }, info: { status: 'approx', warnings: [] } };
      }

      const key = signature(segs);
      let result = await readRouteCache(key);
      const fromCache = Boolean(result);
      if (!result) {
        result = await compute(segs);
        if (result.info.status === 'ok') await writeRouteCache(key, result);
      } else stats.fromCache++;

      const { metrics, info } = result;
      if (info.status === 'ok') {
        stats.ok++;
        stats.bySource[info.source] = (stats.bySource[info.source] || 0) + 1;
        log.log(`  ⛰ ${tag} : D+ ${metrics.denivelePositifM} m / D− ${metrics.deniveleNegatifM} m, alt ${metrics.altitudeMinM}–${metrics.altitudeMaxM} m `
          + `[${SOURCES[info.source].label} · ${info.lengthKm} km · ${info.points} pts${fromCache ? ' · cache' : ''}]`);
        for (const w of info.warnings) { stats.anomalies++; log.warn(`  ⚠ ${tag} : ${w}`); }
      } else {
        stats.unavailable++;
        log.warn(`  ⚠ ${tag} : dénivelé indisponible → null (${(info.errors || []).join(' ; ')})`);
      }
      return result;
    } catch (e) {
      stats.unavailable++;
      log.warn(`  ⚠ ${tag} : erreur inattendue dans le calcul de dénivelé (${e.message}) → null`);
      return { metrics: { ...NULL_METRICS }, info: { status: 'unavailable', warnings: [], errors: [e.message] } };
    }
  }

  function summary() {
    const src = Object.entries(stats.bySource).map(([k, v]) => `${SOURCES[k].label} ${v}`).join(' · ') || '—';
    const eligible = stats.ok + stats.unavailable;
    let out = `Dénivelés : ${stats.ok}/${eligible} calculés (${src}), ${stats.fromCache} depuis le cache, `
      + `${stats.approx} tracés indicatifs ignorés, ${stats.noTrace} sans tracé, ${stats.unavailable} indisponibles, ${stats.anomalies} anomalies`;
    if (eligible >= 10 && stats.unavailable / eligible > 0.25) {
      out += `\n::warning::Dénivelés indisponibles pour ${stats.unavailable}/${eligible} itinéraires réels (fournisseurs d'altitude en échec ?)`;
    }
    return out;
  }

  return { forRoute, summary, stats };
}
