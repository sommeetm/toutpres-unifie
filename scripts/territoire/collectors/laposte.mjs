// collectors/laposte.mjs : Bureaux de poste & Agences postales communales (API La Poste + Service-Public + repli cache par département)
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  cleanText,
  extractHoraires,
  formatPhoneFr,
  formatServicePublicAddress,
  normalizeKeyPart,
  slugify,
} from "../lib/formatters.mjs";
import { fetchWithRetry } from "../lib/io.mjs";
import { geocodeAndVerifyCommune } from "../lib/ban.mjs";
import { haversineKm } from "../lib/proximite.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);
const INSEE_CODE_RE = /^(?:\d{5}|2[AB]\d{3})$/i;

const ALLOWED_TYPES = new Set([
  "bureau_de_poste",
  "agence_postale_communale",
]);

const MAX_NEARBY_RADIUS_KM = 30;
const MAX_NEARBY_PER_COMMUNE = 8;
const GEO_CONCURRENCY = 6;

function getCommuneCode(c) {
  return cleanText(
    c?.code || c?.codeInsee || c?.code_commune || c?.insee || ""
  ).toUpperCase();
}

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

function formatErrorMessage(err) {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === "object" && "message" in err && err.message) {
    return String(err.message);
  }
  return String(err ?? "erreur inconnue");
}

function shortHash(value) {
  return createHash("sha1").update(String(value)).digest("hex").slice(0, 6);
}

async function parseJsonSafe(res) {
  const text = await res.text();
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    throw new Error(
      `Réponse non-JSON (${trimmed.slice(0, 40).replace(/\s+/g, " ")})`
    );
  }
  return JSON.parse(trimmed);
}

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

function getLaPosteCacheCandidates(deptCode) {
  const dept = cleanText(deptCode).toLowerCase();
  const envCacheDir = cleanText(process.env.TERRITOIRE_CACHE_DIR || "");
  const cacheDirs = Array.from(
    new Set(
      [
        envCacheDir,
        path.join(process.cwd(), ".cache", "territoire"),
        path.join(process.cwd(), "data", "cache"),
      ].filter(Boolean)
    )
  );

  const candidates = [];
  for (const dir of cacheDirs) {
    candidates.push(path.join(dir, `laposte-${dept}-raw.json`));
    candidates.push(path.join(dir, `laposte-${dept}.json`));
  }
  return candidates;
}

function extractPosteArrayFromParsed(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (!parsed || typeof parsed !== "object") return [];
  for (const key of [
    "points_poste",
    "points",
    "records",
    "results",
    "items",
    "data",
  ]) {
    if (Array.isArray(parsed[key])) return parsed[key];
  }
  return [];
}

function belongsToDepartment(item, deptCode) {
  const dept = cleanText(deptCode).toUpperCase();
  if (!dept || !item || typeof item !== "object") return true;
  const insee = cleanText(
    item.code_insee || item.codeInsee || item.insee || ""
  ).toUpperCase();
  const cp = cleanText(item.code_postal || item.codePostal || "").toUpperCase();

  if (dept === "2A" || dept === "2B") {
    if (insee && INSEE_CODE_RE.test(insee)) return insee.startsWith(dept);
    if (cp && INSEE_CODE_RE.test(cp)) return cp.startsWith("20");
    return true;
  }

  if (insee && INSEE_CODE_RE.test(insee)) {
    return insee.startsWith(dept);
  }
  if (cp && INSEE_CODE_RE.test(cp)) {
    return cp.startsWith(dept);
  }
  return true;
}

function classifyPosteType(rawType, rawName) {
  const tNorm = normalizeKeyPart(rawType || "");
  const nNorm = normalizeKeyPart(rawName || "");

  // Exclure strictement les relais commerciaux / points relais
  if (
    /\b(relais|point\s+relais|locker|consigne|pickup)\b/.test(tNorm) ||
    /\b(relais\s+poste|relais\s+colis|agence\s+relais)\b/.test(nNorm)
  ) {
    return null;
  }

  if (
    /\bagence\s+postale(\s+communale)?\b/.test(tNorm) ||
    /\bagence\s+postale(\s+communale)?\b/.test(nNorm) ||
    /\bapc\b/.test(tNorm)
  ) {
    return "agence_postale_communale";
  }

  if (
    /\bbureau\s+de\s+poste\b/.test(tNorm) ||
    /\bla\s+poste\b/.test(nNorm) ||
    /\bbureau\b/.test(tNorm)
  ) {
    return "bureau_de_poste";
  }

  return null;
}

function resolveCommuneForPoste(
  { codeInsee, codePostal, communeNom, lat = null, lon = null },
  communesBase,
  communesByCode
) {
  const cleanInsee = cleanText(codeInsee || "").toUpperCase();
  if (cleanInsee && communesByCode.has(cleanInsee)) {
    return communesByCode.get(cleanInsee);
  }

  const cleanCp = cleanText(codePostal || "").toUpperCase();
  const normCity = normalizeKeyPart(communeNom || "");

  if (cleanCp) {
    const cpMatches = communesBase.filter(
      (c) =>
        String(c.codePostal || "").toUpperCase() === cleanCp ||
        (Array.isArray(c.codesPostaux) &&
          c.codesPostaux.some((cp) => String(cp || "").toUpperCase() === cleanCp))
    );
    if (cpMatches.length === 1) return cpMatches[0];
    if (cpMatches.length > 1) {
      if (normCity) {
        const exact = cpMatches.find(
          (c) => normalizeKeyPart(c.nom) === normCity
        );
        if (exact) return exact;
      }
      if (typeof lat === "number" && typeof lon === "number") {
        let best = null;
        let bestDist = Infinity;
        for (const c of cpMatches) {
          const d = km(lat, lon, c.lat, c.lon);
          if (d < bestDist) {
            bestDist = d;
            best = c;
          }
        }
        if (best) return best;
      }
      return cpMatches[0];
    }
  }

  if (normCity) {
    const byName = communesBase.find(
      (c) => normalizeKeyPart(c.nom) === normCity
    );
    if (byName) return byName;
  }

  return null;
}

async function fetchLaPosteOpenData(deptCode) {
  const deptUpper = cleanText(deptCode).toUpperCase();
  const cpPrefix =
    deptUpper === "2A" || deptUpper === "2B" ? "20" : deptUpper;
  const points = [];
  const limit = 100;
  let offset = 0;
  let total = Infinity;
  let pages = 0;

  while (offset < total && pages < 100) {
    pages += 1;
    const where = encodeURIComponent(`startswith(code_postal, "${cpPrefix}")`);
    const url = `https://datanova.laposte.fr/api/explore/v2.1/catalog/datasets/laposte-poincont2/records?where=${where}&limit=${limit}&offset=${offset}`;

    try {
      const res = await fetchWithRetry(url, {
        retries: 2,
        timeoutMs: 12000,
        label: `La Poste poincont2 (${deptUpper}, offset=${offset})`,
        cacheNamespace: "laposte-poincont2-v1",
        cacheMaxAgeMs: 24 * 3600 * 1000,
      });
      const json = await parseJsonSafe(res);
      total = json.total_count ?? 0;
      const rows = Array.isArray(json.results) ? json.results : [];
      if (rows.length === 0) break;

      for (const r of rows) {
        const nom = cleanText(
          r.libelle_du_site || r.nom_du_site || r.nom || ""
        );
        const typeRaw = cleanText(
          r.caracteristique_du_site || r.type_de_site || r.type || ""
        );
        const pointType = classifyPosteType(typeRaw, nom);
        if (!pointType || !ALLOWED_TYPES.has(pointType)) continue;

        const coord = r.coordonnees_gps || r.position || r.geolocalisation;
        const lat =
          typeof coord?.lat === "number"
            ? coord.lat
            : Array.isArray(coord) && typeof coord[1] === "number"
              ? coord[1]
              : null;
        const lon =
          typeof coord?.lon === "number"
            ? coord.lon
            : Array.isArray(coord) && typeof coord[0] === "number"
              ? coord[0]
              : null;

        points.push({
          code_insee: cleanText(r.code_insee || "").toUpperCase(),
          code_postal: cleanText(r.code_postal || "").toUpperCase(),
          commune: cleanText(r.commune || r.localite || ""),
          type_point: pointType,
          nom,
          adresse: cleanText(
            [
              r.adresse_1 || r.adresse || "",
              r.adresse_2 || r.complement_adresse || "",
            ]
              .filter(Boolean)
              .join(", ")
          ),
          telephone: formatPhoneFr(r.telephone || "") || null,
          siret: cleanText(r.siret || "") || null,
          laposte_id: cleanText(r.identifiant_du_site || r.id || "") || null,
          latitude: lat,
          longitude: lon,
          horaires: [],
        });
      }

      offset += limit;
    } catch (err) {
      console.warn(
        `[La Poste] OpenData interrompu (${deptUpper}) : ${formatErrorMessage(err)}`
      );
      break;
    }
  }

  return points;
}

async function fetchServicePublicPoste(deptCode) {
  const deptUpper = cleanText(deptCode).toUpperCase();
  const points = [];
  const limit = 100;
  let offset = 0;
  let total = Infinity;
  let pages = 0;

  while (offset < total && pages < 200) {
    pages += 1;
    const where = encodeURIComponent(
      `startswith(code_insee_commune, "${deptUpper}")`
    );
    const url = `https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?where=${where}&limit=${limit}&offset=${offset}`;

    const res = await fetchWithRetry(url, {
      retries: 2,
      timeoutMs: 12000,
      label: `Service-Public La Poste (${deptUpper}, offset=${offset})`,
      cacheNamespace: "service-public-laposte-v1",
      cacheMaxAgeMs: 24 * 3600 * 1000,
    });

    const json = await parseJsonSafe(res);
    total = json.total_count ?? 0;
    const rows = Array.isArray(json.results) ? json.results : [];
    if (rows.length === 0) break;

    for (const r of rows) {
      const nom = cleanText(r.nom || "");
      const pointType = classifyPosteType(r.type_organisme || "", nom);
      if (!pointType || !ALLOWED_TYPES.has(pointType)) continue;

      let telephone = null;
      try {
        const tels =
          typeof r.telephone === "string"
            ? JSON.parse(r.telephone)
            : r.telephone;
        const first = Array.isArray(tels) ? tels[0] : tels;
        telephone =
          formatPhoneFr(first?.valeur ?? first?.telephone ?? first ?? "") ||
          null;
      } catch {
        telephone = formatPhoneFr(r.telephone || "") || null;
      }

      const inseeMatch = String(r.code_insee_commune || "")
        .toUpperCase()
        .match(/(?:\d{5}|2[AB]\d{3})/);
      points.push({
        code_insee: inseeMatch ? inseeMatch[0] : "",
        code_postal: "",
        commune: "",
        type_point: pointType,
        nom,
        adresse: formatServicePublicAddress(r.adresse) || "",
        telephone,
        siret: null,
        service_public_id: cleanText(r.id || r.pivot || "") || null,
        latitude: null,
        longitude: null,
        horaires: extractHoraires(r.plage_ouverture ?? r.ouverture),
      });
    }

    offset += limit;
  }

  return points;
}

async function readOptionalCachePoste(deptCode) {
  const candidates = getLaPosteCacheCandidates(deptCode);
  for (const filePath of candidates) {
    try {
      const raw = await fs.readFile(filePath, "utf-8");
      const parsed = JSON.parse(raw);
      const list = extractPosteArrayFromParsed(parsed).filter((item) =>
        belongsToDepartment(item, deptCode)
      );
      if (list.length > 0) {
        return list;
      }
    } catch {
      // Essayer le candidat suivant
    }
  }
  return [];
}

function buildFichePoste(pt, commune, { isLocal, distKm }, usedIds) {
  const communeCode = getCommuneCode(commune);
  const siteCode = getCommuneCode(pt.communeSite);
  const baseSlug = pt.siret || pt.spId || slugify(pt.nom);
  const roundedDist = isLocal ? 0 : Math.round(distKm * 10) / 10;
  let id = isLocal
    ? `poste-${baseSlug}-${communeCode}`
    : `poste-prox-${communeCode}-${baseSlug}-${siteCode}`;

  if (usedIds.has(id)) {
    id = `${id}-${shortHash(`${communeCode}|${pt.nom}|${pt.adresse}`)}`;
  }
  usedIds.add(id);

  const sameEpci =
    !isLocal &&
    Boolean(commune.epciCode) &&
    Boolean(pt.communeSite.epciCode) &&
    commune.epciCode === pt.communeSite.epciCode;

  const motifRattachement = isLocal
    ? `Point postal implanté sur ${commune.nom}`
    : `${sameEpci ? "Même intercommunalité" : "À proximité"} : ${pt.communeSite.nom} (${roundedDist} km)`;

  return {
    id,
    idService: isLocal
      ? pt.siret
        ? `siret:${pt.siret}`
        : pt.spId
          ? `poste:${pt.spId}`
          : id
      : id,
    categorie: "La Poste",
    categorieAffichage: "La Poste",
    type: pt.pointType,
    nom: pt.nom,
    commune: commune.nom,
    codeInsee: communeCode,
    codePostal: pt.codePostal,
    adresse: pt.adresse,
    implantationCommuneInsee: siteCode,
    implantationCommuneNom: pt.communeSite.nom,
    communeStrict: isLocal,
    distanceKm: roundedDist,
    gestionnaire: pt.gestionnaire,
    telephone: pt.telephone,
    email: null,
    siteWeb: "https://www.laposte.fr/",
    horaires: pt.horaires,
    ...(pt.horairesMeta ? { horairesMeta: pt.horairesMeta } : {}),
    latitude: pt.latitude,
    longitude: pt.longitude,
    siret: pt.siret || null,
    osmId: null,
    statutVerification: "confirme",
    rattachement: isLocal ? "confirme" : sameEpci ? "epci" : "proximite",
    motifRattachement,
    source: pt.source || {
      type: "service_public",
      url: "https://www.laposte.fr/",
    },
    sources: [
      {
        ...(pt.source || {
          type: "service_public",
          url: "https://www.laposte.fr/",
        }),
        ...(pt.siret ? { siret: pt.siret } : {}),
        dateCollecte: COLLECT_DATE,
      },
    ],
    dateCollecte: COLLECT_DATE,
    preuves: [
      "Source : La Poste & Annuaire officiel Service-Public",
      `Commune d'implantation : ${pt.communeSite.nom} (${siteCode})`,
      ...(isLocal ? [] : [motifRattachement]),
    ],
  };
}

export async function collectLaPoste(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode).toUpperCase();
  const communesByCode = new Map(
    communesBase
      .map((c) => [getCommuneCode(c), c])
      .filter(([k]) => Boolean(k))
  );

  const [odsRes, spRes, cachePoints] = await Promise.all([
    fetchLaPosteOpenData(cleanDept),
    fetchServicePublicPoste(cleanDept).catch((err) => {
      console.warn(
        `[La Poste] Service-Public en échec : ${formatErrorMessage(err)}`
      );
      return [];
    }),
    readOptionalCachePoste(cleanDept),
  ]);

  const rawPoints = [...odsRes, ...spRes, ...cachePoints];
  const dedupedPoints = new Map();
  const candidates = [];

  for (const raw of rawPoints) {
    const pointType = ALLOWED_TYPES.has(cleanText(raw.type_point || ""))
      ? cleanText(raw.type_point)
      : classifyPosteType(raw.type_point || "", raw.nom || "");

    const communeSite = resolveCommuneForPoste(
      {
        codeInsee: raw.code_insee,
        codePostal: raw.code_postal,
        communeNom: raw.commune,
        lat: typeof raw.latitude === "number" ? raw.latitude : null,
        lon: typeof raw.longitude === "number" ? raw.longitude : null,
      },
      communesBase,
      communesByCode
    );
    if (!communeSite) continue;

    const isApc = pointType === "agence_postale_communale";
    const nom =
      cleanText(raw.nom || "") ||
      (isApc
        ? `Agence postale communale - ${communeSite.nom}`
        : `La Poste - ${communeSite.nom}`);

    if (!pointType || !ALLOWED_TYPES.has(pointType)) continue;
    if (/\brelais\b/.test(normalizeKeyPart(nom))) {
      continue;
    }

    const cp = cleanText(raw.code_postal || "") || communeSite.codePostal;
    const adresse = cleanText(raw.adresse || "") || `${cp} ${communeSite.nom}`;
    const lat = typeof raw.latitude === "number" ? raw.latitude : null;
    const lon = typeof raw.longitude === "number" ? raw.longitude : null;

    candidates.push({
      raw,
      pointType,
      isApc,
      nom,
      communeSite,
      cp,
      adresse,
      lat,
      lon,
    });
  }

  const banCache = new Map();
  const geocoded = await mapWithConcurrency(
    candidates,
    GEO_CONCURRENCY,
    async (entry) => {
      let { adresse, lat, lon } = entry;
      const { communeSite, cp } = entry;
      const siteCode = getCommuneCode(communeSite);

      if (lat === null || lon === null) {
        const banKey = `${siteCode}|${adresse}|${cp || ""}`;
        if (!banCache.has(banKey)) {
          banCache.set(
            banKey,
            (async () => {
              try {
                return await geocodeAndVerifyCommune({
                  adresse,
                  codeInsee: siteCode,
                  codePostalFallback: cp,
                });
              } catch {
                return null;
              }
            })()
          );
        }
        const banCheck = await banCache.get(banKey);
        if (banCheck) {
          if (
            banCheck.adresseNormalisee &&
            (!banCheck.codeInsee ||
              cleanText(banCheck.codeInsee).toUpperCase() === siteCode)
          ) {
            adresse = banCheck.adresseNormalisee;
          }
          if (lat === null && typeof banCheck.latitude === "number") {
            lat = banCheck.latitude;
          }
          if (lon === null && typeof banCheck.longitude === "number") {
            lon = banCheck.longitude;
          }
        }
      }

      return { ...entry, adresse, lat, lon };
    }
  );

  for (const entry of geocoded) {
    const { raw, pointType, isApc, nom, communeSite, cp, adresse, lat, lon } =
      entry;
    const siteCode = getCommuneCode(communeSite);
    const siret = cleanText(raw.siret || "");
    const spId = cleanText(raw.service_public_id || raw.laposte_id || "");
    const horaires = Array.isArray(raw.horaires) ? raw.horaires : [];
    const horairesMeta =
      raw.horairesMeta && typeof raw.horairesMeta === "object"
        ? raw.horairesMeta
        : null;

    const normalized = {
      siret,
      spId,
      pointType,
      isApc,
      nom,
      communeSite,
      codePostal: cp,
      adresse,
      telephone: cleanText(raw.telephone || "") || null,
      gestionnaire: isApc ? `Commune de ${communeSite.nom}` : "La Poste",
      latitude: lat ?? communeSite.lat,
      longitude: lon ?? communeSite.lon,
      horaires,
      horairesMeta,
      source: {
        type: siret ? "laposte_datafair" : "service_public",
        url: "https://www.laposte.fr/",
      },
    };

    const dedupeKey = `${siteCode}|${pointType}|${normalizeKeyPart(nom)}`;
    const existing = dedupedPoints.get(dedupeKey);
    if (!existing) {
      dedupedPoints.set(dedupeKey, normalized);
    } else {
      dedupedPoints.set(dedupeKey, {
        ...existing,
        nom: nom.length > existing.nom.length ? nom : existing.nom,
        adresse:
          adresse.length > existing.adresse.length ? adresse : existing.adresse,
        telephone: existing.telephone || normalized.telephone,
        siret: existing.siret || normalized.siret,
        spId: existing.spId || normalized.spId,
        horaires:
          existing.horaires.length > 0 ? existing.horaires : normalized.horaires,
        horairesMeta: existing.horairesMeta || normalized.horairesMeta,
      });
    }
  }

  const normalizedPoints = Array.from(dedupedPoints.values());
  const byInsee = new Map();
  const usedIds = new Set();
  let totalFiches = 0;
  let totalProximite = 0;

  for (const commune of communesBase) {
    const communeCode = getCommuneCode(commune);
    if (!communeCode) continue;

    const localPoints = normalizedPoints.filter(
      (p) => getCommuneCode(p.communeSite) === communeCode
    );

    const nearbyPoints = normalizedPoints
      .filter((p) => getCommuneCode(p.communeSite) !== communeCode)
      .map((pt) => ({
        pt,
        sameEpci:
          Boolean(commune.epciCode) &&
          Boolean(pt.communeSite.epciCode) &&
          commune.epciCode === pt.communeSite.epciCode,
        dist: km(commune.lat, commune.lon, pt.latitude, pt.longitude),
      }))
      .filter(({ dist }) => Number.isFinite(dist) && dist <= MAX_NEARBY_RADIUS_KM)
      .sort((a, b) => {
        if (a.sameEpci !== b.sameEpci) return a.sameEpci ? -1 : 1;
        return a.dist - b.dist;
      })
      .slice(0, MAX_NEARBY_PER_COMMUNE);

    if (localPoints.length === 0 && nearbyPoints.length === 0) continue;

    const fichesCommune = [
      ...localPoints.map((pt) =>
        buildFichePoste(pt, commune, { isLocal: true, distKm: 0 }, usedIds)
      ),
      ...nearbyPoints.map(({ pt, dist }) =>
        buildFichePoste(pt, commune, { isLocal: false, distKm: dist }, usedIds)
      ),
    ];

    byInsee.set(communeCode, fichesCommune);
    totalFiches += fichesCommune.length;
    totalProximite += nearbyPoints.length;
  }

  console.log(
    `[La Poste] ${normalizedPoints.length} points retenus dans le ${cleanDept}, ${totalFiches} rattachements publiés (${totalProximite} de proximité) sur ${byInsee.size} communes.`
  );

  return byInsee;
}
