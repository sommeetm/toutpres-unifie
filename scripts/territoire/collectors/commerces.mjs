// collectors/commerces.mjs : Commerces de proximité pilotés par config/env
import fs from "node:fs/promises";
import path from "node:path";
import {
  cleanText,
  extractEmail,
  extractHoraires,
  extractSiteWeb,
  formatPhoneFr,
  isActiveSireneRecord,
  isClosedOsmTags,
  normalizeKeyPart,
  slugify,
} from "../lib/formatters.mjs";
import { fetchWithRetry, sleep } from "../lib/io.mjs";
import { haversineKm, roundDistanceKm } from "../lib/proximite.mjs";

const COLLECT_DATE = new Date().toISOString().slice(0, 10);
const DEFAULT_TERRITOIRE_CONFIG_PATH = "src/config/territoire.config.json";
const DEFAULT_COMMERCES_CONFIG_PATH = "src/config/commerces.config.json";

const overpassDeadEndpoints = new Set();
let cachedCommercesConfig = null;
let cachedEndpoints = null;

async function readJsonFile(relOrAbsPath, label) {
  const fullPath = path.isAbsolute(relOrAbsPath)
    ? relOrAbsPath
    : path.join(process.cwd(), relOrAbsPath);
  const raw = await fs.readFile(fullPath, "utf8");
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `JSON invalide dans ${label} (${fullPath}) : ${err.message}`
    );
  }
}

function assertNonEmptyArray(val, name) {
  if (!Array.isArray(val) || val.length === 0) {
    throw new Error(
      `Configuration commerces invalide : "${name}" doit être un tableau non vide.`
    );
  }
}

function assertPlainObject(val, name) {
  if (!val || typeof val !== "object" || Array.isArray(val)) {
    throw new Error(
      `Configuration commerces invalide : "${name}" doit être un objet.`
    );
  }
}

function compileRegex(pattern, name, flags = "i") {
  if (typeof pattern !== "string" || !pattern.trim()) {
    throw new Error(
      `Configuration commerces invalide : regex "${name}" manquante.`
    );
  }
  try {
    return new RegExp(pattern, flags);
  } catch (err) {
    throw new Error(
      `Configuration commerces invalide : regex "${name}" invalide (${err.message}).`
    );
  }
}

async function loadCommercesRuntimeConfig() {
  if (cachedCommercesConfig && cachedEndpoints) {
    return { cfg: cachedCommercesConfig, endpoints: cachedEndpoints };
  }

  const territoireCfg = await readJsonFile(
    cleanText(process.env.TERRITOIRE_CONFIG_PATH) ||
      DEFAULT_TERRITOIRE_CONFIG_PATH,
    "territoire.config.json"
  );
  const commercesConfigPath =
    cleanText(process.env.TERRITOIRE_COMMERCES_CONFIG) ||
    cleanText(territoireCfg?.commercesConfigPath) ||
    DEFAULT_COMMERCES_CONFIG_PATH;

  const cfg = await readJsonFile(commercesConfigPath, "commerces.config.json");

  assertNonEmptyArray(cfg?.nafs, "nafs");
  assertNonEmptyArray(cfg?.allowedTypes, "allowedTypes");
  assertPlainObject(cfg?.typeLabels, "typeLabels");
  assertPlainObject(cfg?.osm, "osm");
  assertNonEmptyArray(cfg?.osm?.shops, "osm.shops");
  assertNonEmptyArray(cfg?.classificationRules, "classificationRules");
  assertPlainObject(cfg?.exclusions, "exclusions");
  assertPlainObject(cfg?.sirene, "sirene");
  assertPlainObject(cfg?.proximity, "proximity");
  assertPlainObject(cfg?.dedupe, "dedupe");

  const collectExclusionRe = compileRegex(
    cfg.exclusions.collectPattern,
    "exclusions.collectPattern",
    "i"
  );
  const osmClosedTextRe = compileRegex(
    cfg.osm.closedTextPattern,
    "osm.closedTextPattern",
    "i"
  );

  const compiledRules = cfg.classificationRules.map((rule, idx) => ({
    type: cleanText(rule?.type),
    nafPrefixes: Array.isArray(rule?.nafPrefixes) ? rule.nafPrefixes : [],
    shops: new Set(
      (Array.isArray(rule?.shops) ? rule.shops : []).map((s) =>
        normalizeKeyPart(s)
      )
    ),
    amenities: new Set(
      (Array.isArray(rule?.amenities) ? rule.amenities : []).map((a) =>
        normalizeKeyPart(a)
      )
    ),
    nameRe: rule?.namePattern
      ? compileRegex(
          rule.namePattern,
          `classificationRules[${idx}].namePattern`,
          "i"
        )
      : null,
  }));

  const endpoints =
    Array.isArray(territoireCfg?.endpoints?.overpassInterpreters) &&
    territoireCfg.endpoints.overpassInterpreters.length > 0
      ? territoireCfg.endpoints.overpassInterpreters
      : territoireCfg?.endpoints?.overpassInterpreter
        ? [territoireCfg.endpoints.overpassInterpreter]
        : [];

  if (endpoints.length === 0) {
    throw new Error(
      "Configuration territoire invalide : aucun endpoint Overpass configuré."
    );
  }

  const sireneBaseUrl =
    cleanText(process.env.SIRENE_SEARCH_URL) ||
    cleanText(territoireCfg?.endpoints?.sireneSearch) ||
    "https://recherche-entreprises.api.gouv.fr/search";

  const cacheNs = cfg?.cacheNamespaces || {};
  const lastGoodRoot =
    cleanText(process.env.TERRITOIRE_COMMERCES_LASTGOOD_DIR) ||
    cleanText(process.env.TERRITOIRE_LASTGOOD_DIR) ||
    cleanText(cfg?.lastGoodDir) ||
    path.join("data", "commerces-lastgood");

  cachedCommercesConfig = {
    ...cfg,
    sireneBaseUrl,
    sireneCacheNs: cleanText(cacheNs.sirene) || "sirene-commerces",
    sireneEnseignesCacheNs:
      cleanText(cacheNs.sireneEnseignes) || "sirene-commerces-enseignes",
    osmAreaCacheNs: cleanText(cacheNs.osmArea) || "overpass-commerces",
    osmBboxCacheNs: cleanText(cacheNs.osmBbox) || "overpass-commerces-bbox",
    cacheMaxAgeMs: (Number(cfg?.cacheMaxAgeHours) || 24) * 3600 * 1000,
    lastGoodRoot,
    lastGoodMaxAgeDays: Number(cfg?.lastGood?.maxAgeDays) || 60,
    lastGoodMinRatio: Number(cfg?.lastGood?.minRatio) || 0.7,
    allowedTypesSet: new Set(cfg.allowedTypes.map((t) => cleanText(t))),
    strictShopsSet: new Set(cfg.osm.shops.map((s) => normalizeKeyPart(s))),
    allowedAmenitiesSet: new Set(
      (Array.isArray(cfg.osm.allowedAmenities) ? cfg.osm.allowedAmenities : []).map(
        (a) => normalizeKeyPart(a)
      )
    ),
    stopWordsSet: new Set(
      (Array.isArray(cfg.exclusions.nameStopWords)
        ? cfg.exclusions.nameStopWords
        : []
      ).map((w) => normalizeKeyPart(w))
    ),
    collectExclusionRe,
    osmClosedTextRe,
    compiledRules,
  };
  cachedEndpoints = endpoints;

  return { cfg: cachedCommercesConfig, endpoints: cachedEndpoints };
}

function formatErrorMessage(err) {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === "object" && "message" in err && err.message) {
    return String(err.message);
  }
  return String(err ?? "erreur inconnue");
}

function getCommuneCode(c) {
  return cleanText(
    c?.code || c?.codeInsee || c?.code_commune || c?.insee || ""
  ).toUpperCase();
}

function isUniteLegaleActive(ent) {
  if (!ent || typeof ent !== "object") return false;
  const etat = cleanText(
    ent.etat_administratif ?? ent.etat_administratif_unite_legale ?? ""
  ).toUpperCase();
  if (etat !== "A") return false;
  if (cleanText(ent.date_fermeture || ent.date_cessation || "")) return false;
  return true;
}

function isEtablissementActive(etab, ent) {
  if (!etab || typeof etab !== "object") return false;
  const etat = cleanText(
    etab.etat_administratif ?? etab.etat_administratif_etablissement ?? ""
  ).toUpperCase();
  if (etat !== "A") return false;
  if (cleanText(etab.date_fermeture || "")) return false;
  if (
    typeof isActiveSireneRecord === "function" &&
    !isActiveSireneRecord(etab, ent)
  ) {
    return false;
  }
  return true;
}

function normalizePhoneSafe(raw) {
  const cleaned = cleanText(raw || "");
  if (!cleaned) return null;
  const formatted = formatPhoneFr(cleaned);
  if (formatted) return formatted;
  const digits = cleaned.replace(/[^\d+]/g, "");
  if (/^(?:\+33|0033|0)[1-9]\d{8}$/.test(digits)) {
    const national = digits.startsWith("+33")
      ? `0${digits.slice(3)}`
      : digits.startsWith("0033")
        ? `0${digits.slice(4)}`
        : digits;
    return national.replace(/(\d{2})(?=\d)/g, "$1 ").trim();
  }
  return null;
}

function phoneDigitsOnly(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("33") && digits.length === 11) {
    return `0${digits.slice(2)}`;
  }
  if (digits.startsWith("0033") && digits.length === 13) {
    return `0${digits.slice(4)}`;
  }
  return digits.length === 10 ? digits : "";
}

function normalizeAddressStreetKey(rawAdresse) {
  const norm = normalizeKeyPart(rawAdresse || "");
  if (!norm) return "";
  const stripped = norm.replace(/\b\d{5}\b.*$/, "").trim();
  const parts = stripped.split(" ").filter(Boolean);
  if (parts.length < 2) return "";
  return parts.slice(0, 4).join(" ");
}

function pickRawPhone(record) {
  if (!record || typeof record !== "object") return "";
  const candidates = [
    record.telephone,
    record.tel,
    record.phone,
    record["contact:phone"],
    record.num_tel,
  ];
  for (const val of candidates) {
    if (typeof val === "string" && val.trim()) return val.trim();
    if (Array.isArray(val) && val.length > 0) {
      const first = val[0];
      if (typeof first === "string" && first.trim()) return first.trim();
      if (first?.valeur) return String(first.valeur).trim();
    }
  }
  return "";
}

function findNearestCommune(lat, lon, communesBase, maxKm = 6) {
  if (typeof lat !== "number" || typeof lon !== "number") return null;
  let best = null;
  let bestDist = Infinity;
  for (const c of communesBase) {
    if (typeof c.lat !== "number" || typeof c.lon !== "number") continue;
    const dist = haversineKm(c.lat, c.lon, lat, lon);
    if (dist < bestDist) {
      bestDist = dist;
      best = c;
    }
  }
  return bestDist <= maxKm ? best : null;
}

function computeDeptBbox(communesBase, padDeg) {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;

  for (const c of communesBase) {
    if (typeof c.lat !== "number" || typeof c.lon !== "number") continue;
    if (c.lat < minLat) minLat = c.lat;
    if (c.lat > maxLat) maxLat = c.lat;
    if (c.lon < minLon) minLon = c.lon;
    if (c.lon > maxLon) maxLon = c.lon;
  }

  if (!Number.isFinite(minLat)) return null;
  return {
    south: minLat - padDeg,
    west: minLon - padDeg,
    north: maxLat + padDeg,
    east: maxLon + padDeg,
  };
}

function resolveCommune(
  { postcode, city, codeInsee = null, lat = null, lon = null },
  communesBase,
  communesByCode
) {
  const cleanInsee = cleanText(codeInsee || "").toUpperCase();
  if (cleanInsee && communesByCode.has(cleanInsee)) {
    return communesByCode.get(cleanInsee);
  }
  const cleanCp = cleanText(postcode || "").toUpperCase();
  const normCity = normalizeKeyPart(city || "");
  if (cleanCp) {
    const matches = communesBase.filter(
      (c) =>
        String(c.codePostal || "").toUpperCase() === cleanCp ||
        (Array.isArray(c.codesPostaux) &&
          c.codesPostaux.some((cp) => String(cp || "").toUpperCase() === cleanCp))
    );
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      if (normCity) {
        const exact = matches.find(
          (c) => normalizeKeyPart(c.nom) === normCity
        );
        if (exact) return exact;
      }
      return findNearestCommune(lat, lon, matches, 15) || matches[0];
    }
  }
  if (normCity) {
    const match = communesBase.find(
      (c) => normalizeKeyPart(c.nom) === normCity
    );
    if (match) return match;
  }
  return findNearestCommune(lat, lon, communesBase, 4);
}

function isExcludedCommerce(
  cfg,
  { nom = "", amenity = "", shop = "", tourism = "", office = "" }
) {
  const normAmenity = normalizeKeyPart(amenity);
  if (normAmenity || tourism || office) {
    if (!cfg.allowedAmenitiesSet.has(normAmenity)) return true;
  }
  const normNom = normalizeKeyPart(nom);
  if (!normNom) return true;
  return cfg.collectExclusionRe.test(normNom);
}

function classifyCommerceType(
  cfg,
  { nom = "", naf = "", shop = "", amenity = "", tourism = "", office = "" }
) {
  if (isExcludedCommerce(cfg, { nom, amenity, shop, tourism, office })) {
    return null;
  }

  const normNom = normalizeKeyPart(nom);
  const normNaf = cleanText(naf).toUpperCase().replace(/\s+/g, "");
  const normShop = normalizeKeyPart(shop);
  const normAmenity = normalizeKeyPart(amenity);

  for (const rule of cfg.compiledRules) {
    const nafMatch =
      normNaf &&
      rule.nafPrefixes.some((prefix) =>
        normNaf.startsWith(cleanText(prefix).toUpperCase().replace(/\s+/g, ""))
      );
    const shopMatch = normShop && rule.shops.has(normShop);
    const amenityMatch = normAmenity && rule.amenities.has(normAmenity);
    const nameMatch = rule.nameRe ? rule.nameRe.test(normNom) : false;

    if (nafMatch || shopMatch || amenityMatch || nameMatch) {
      return rule.type;
    }
  }
  return null;
}

function sousTypeLabel(cfg, type, naf = "") {
  const normNaf = cleanText(naf).toUpperCase().replace(/\s+/g, "");
  if (cfg.nafSubTypeLabels && typeof cfg.nafSubTypeLabels === "object") {
    for (const [prefix, label] of Object.entries(cfg.nafSubTypeLabels)) {
      if (normNaf.startsWith(prefix.toUpperCase())) {
        return label;
      }
    }
  }
  return cfg.typeLabels[type] || cfg.category.label;
}

function isAllowedSireneCommerceNaf(cfg, etab, ent) {
  const raw = cleanText(
    etab?.activite_principale || ent?.activite_principale || ""
  )
    .toUpperCase()
    .replace(/\s+/g, "");
  if (!raw) return false;
  return cfg.nafs.some((prefix) =>
    raw.startsWith(cleanText(prefix).toUpperCase())
  );
}

async function fetchSireneCommerces(
  cfg,
  deptCode,
  communesBase,
  communesByCode
) {
  const deptUpper = cleanText(deptCode).toUpperCase();
  const items = [];
  const seenSiret = new Set();
  const maxPages = Number(cfg.sirene.maxPagesPerNaf) || 80;
  const perPage = Number(cfg.sirene.perPage) || 25;
  const delayMs = Number(cfg.sirene.workerDelayMs) || 300;
  const sep = cfg.sireneBaseUrl.includes("?") ? "&" : "?";

  const ingestResults = (results, fallbackNaf = "") => {
    for (const ent of results) {
      if (!isUniteLegaleActive(ent)) continue;

      const raisonSociale = cleanText(
        ent.nom_raison_sociale || ent.nom_complet || ""
      );

      const etabs = [
        ...(ent.siege ? [ent.siege] : []),
        ...(Array.isArray(ent.matching_etablissements)
          ? ent.matching_etablissements
          : []),
      ];

      for (const etab of etabs) {
        if (!isEtablissementActive(etab, ent)) continue;
        if (fallbackNaf && !isAllowedSireneCommerceNaf(cfg, etab, ent)) continue;

        const siret = cleanText(etab.siret || "");
        if (siret && seenSiret.has(siret)) continue;

        const enseignes = Array.isArray(etab.liste_enseignes)
          ? etab.liste_enseignes.map((e) => cleanText(e)).filter(Boolean)
          : [];
        const enseigne =
          enseignes[0] ||
          cleanText(etab.enseigne_1 || etab.nom_commercial || "");
        const nom = cleanText(enseigne || raisonSociale || "");
        const nafCode = cleanText(
          etab.activite_principale || ent.activite_principale || fallbackNaf
        );
        const type = classifyCommerceType(cfg, { nom, naf: nafCode });
        if (!type || !cfg.allowedTypesSet.has(type)) continue;

        const lat = Number(etab.latitude);
        const lon = Number(etab.longitude);
        const commune = resolveCommune(
          {
            codeInsee: etab.commune || ent.siege?.commune,
            postcode: etab.code_postal,
            city: etab.libelle_commune,
            lat: Number.isFinite(lat) ? lat : null,
            lon: Number.isFinite(lon) ? lon : null,
          },
          communesBase,
          communesByCode
        );
        if (!commune) continue;
        const communeCode = getCommuneCode(commune);

        if (siret) seenSiret.add(siret);
        const cp = cleanText(etab.code_postal) || commune.codePostal;
        const adresse =
          cleanText(etab.adresse || "") || `${cp} ${commune.nom}`.trim();
        const id = siret
          ? `sirene-commerce-${siret}`
          : `sirene-commerce-${communeCode}-${slugify(nom)}`;

        items.push({
          id,
          idService: siret ? `siret:${siret}` : id,
          categorie: cfg.category.label,
          type,
          sousType: sousTypeLabel(cfg, type, nafCode),
          nom,
          ...(enseigne ? { nomCommercial: enseigne } : {}),
          ...(raisonSociale ? { raisonSociale } : {}),
          commune: commune.nom,
          codeInsee: communeCode,
          codePostal: cp,
          adresse,
          implantationCommuneInsee: communeCode,
          implantationCommuneNom: commune.nom,
          epciCode: commune.epciCode || null,
          communeStrict: true,
          distanceKm: 0,
          etatUniteLegale: "A",
          etatAdministratif: "A",
          dateFermeture: null,
          gestionnaire: raisonSociale || `Commune de ${commune.nom}`,
          telephone: normalizePhoneSafe(
            pickRawPhone(etab) || pickRawPhone(ent)
          ),
          email: null,
          siteWeb: null,
          latitude: Number.isFinite(lat) ? lat : commune.lat,
          longitude: Number.isFinite(lon) ? lon : commune.lon,
          siret: siret || null,
          source: {
            type: "sirene",
            url: siret
              ? `https://annuaire-entreprises.data.gouv.fr/etablissement/${siret}`
              : cfg.sireneBaseUrl,
          },
          sources: [
            {
              type: "sirene",
              url: siret
                ? `https://annuaire-entreprises.data.gouv.fr/etablissement/${siret}`
                : cfg.sireneBaseUrl,
              dateCollecte: COLLECT_DATE,
            },
          ],
          dateCollecte: COLLECT_DATE,
        });
      }
    }
  };

  for (const naf of cfg.nafs) {
    for (let page = 1; page <= maxPages; page++) {
      let succeeded = false;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const url = `${cfg.sireneBaseUrl}${sep}activite_principale=${encodeURIComponent(
            naf
          )}&departement=${encodeURIComponent(
            deptUpper
          )}&etat_administratif=A&per_page=${perPage}&page=${page}`;
          const res = await fetchWithRetry(url, {
            retries: 3,
            timeoutMs: 12000,
            label: `SIRENE Commerces (${deptUpper}, ${naf}, p=${page})`,
            cacheNamespace: cfg.sireneCacheNs,
            cacheMaxAgeMs: cfg.cacheMaxAgeMs,
          });
          const json = await res.json();
          const results = Array.isArray(json?.results) ? json.results : [];
          succeeded = true;
          if (results.length === 0) {
            page = maxPages + 1;
            break;
          }
          ingestResults(results, naf);
          if (results.length < perPage) {
            page = maxPages + 1;
          }
          break;
        } catch (err) {
          const msg = formatErrorMessage(err);
          console.warn(
            `[Commerces SIRENE] ${naf} p.${page} (essai ${attempt}/2) : ${msg}`
          );
          if (attempt < 2) {
            await sleep(1500);
          }
        }
      }
      if (!succeeded) break;
      await sleep(delayMs);
    }
  }

  const enseigneQueries = Array.isArray(cfg.sirene.fallbackEnseigneQueries)
    ? cfg.sirene.fallbackEnseigneQueries
    : [];
  const fallbackMaxPages = Number(cfg.sirene.fallbackMaxPages) || 4;

  for (const q of enseigneQueries) {
    for (let page = 1; page <= fallbackMaxPages; page++) {
      try {
        const url = `${cfg.sireneBaseUrl}${sep}q=${encodeURIComponent(
          q
        )}&departement=${encodeURIComponent(deptUpper)}&etat_administratif=A&per_page=${perPage}&page=${page}`;
        const res = await fetchWithRetry(url, {
          retries: 1,
          timeoutMs: 12000,
          label: `SIRENE Commerces enseigne (${deptUpper}, q=${q}, p=${page})`,
          cacheNamespace: cfg.sireneEnseignesCacheNs,
          cacheMaxAgeMs: cfg.cacheMaxAgeMs,
        });
        const json = await res.json();
        const results = Array.isArray(json?.results) ? json.results : [];
        if (results.length > 0) ingestResults(results);
        if (results.length < perPage) break;
        await sleep(delayMs);
      } catch (err) {
        console.warn(
          `[Commerces SIRENE enseigne] q=${q} p.${page} : ${formatErrorMessage(err)}`
        );
        break;
      }
    }
  }

  return items;
}

// Charge une éventuelle source ouverte pré-collectée (ex: data.gouv.fr) depuis TERRITOIRE_CACHE_DIR.
async function loadPreCollectedCommerces(
  cfg,
  deptCode,
  communesBase,
  communesByCode
) {
  const cacheDir = cleanText(process.env.TERRITOIRE_CACHE_DIR || "");
  if (!cacheDir) return [];
  const filePath = path.join(
    cacheDir,
    `commerces-${cleanText(deptCode).toLowerCase()}-raw.json`
  );
  let rawList = [];
  try {
    const raw = JSON.parse(await fs.readFile(filePath, "utf8"));
    rawList = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : [];
  } catch {
    return [];
  }

  const items = [];
  for (const rec of rawList) {
    if (!rec || typeof rec !== "object") continue;
    const nom = cleanText(rec.nom || rec.nomCommercial || rec.name || "");
    const type =
      cleanText(rec.type || "") ||
      classifyCommerceType(cfg, {
        nom,
        naf: rec.naf || rec.activite_principale || "",
        shop: rec.shop || "",
        amenity: rec.amenity || "",
      });
    if (!type || !cfg.allowedTypesSet.has(type)) continue;

    const lat = Number(rec.latitude ?? rec.lat);
    const lon = Number(rec.longitude ?? rec.lon);
    const commune = resolveCommune(
      {
        codeInsee: rec.codeInsee || rec.insee,
        postcode: rec.codePostal || rec.postcode,
        city: rec.commune || rec.city,
        lat: Number.isFinite(lat) ? lat : null,
        lon: Number.isFinite(lon) ? lon : null,
      },
      communesBase,
      communesByCode
    );
    if (!commune) continue;
    const communeCode = getCommuneCode(commune);
    const siret = cleanText(rec.siret || "") || null;
    const cp = cleanText(rec.codePostal || "") || commune.codePostal;
    const adresse =
      cleanText(rec.adresse || "") || `${cp} ${commune.nom}`.trim();
    const id = siret
      ? `opendata-commerce-${siret}`
      : `opendata-commerce-${communeCode}-${slugify(nom || type)}`;

    items.push({
      id,
      idService: siret ? `siret:${siret}` : id,
      categorie: cfg.category.label,
      type,
      sousType: cleanText(rec.sousType || "") || sousTypeLabel(cfg, type),
      nom: nom || sousTypeLabel(cfg, type),
      ...(nom ? { nomCommercial: nom } : {}),
      commune: commune.nom,
      codeInsee: communeCode,
      codePostal: cp,
      adresse,
      implantationCommuneInsee: communeCode,
      implantationCommuneNom: commune.nom,
      epciCode: commune.epciCode || null,
      communeStrict: true,
      distanceKm: 0,
      etatUniteLegale: "A",
      etatAdministratif: "A",
      dateFermeture: null,
      gestionnaire: cleanText(rec.raisonSociale || "") || `Commune de ${commune.nom}`,
      telephone: normalizePhoneSafe(pickRawPhone(rec)),
      email: extractEmail(rec.email || "") || null,
      siteWeb: extractSiteWeb(rec.siteWeb || rec.website || "") || null,
      ...(Array.isArray(rec.horaires) && rec.horaires.length > 0
        ? { horaires: rec.horaires }
        : {}),
      ...(cleanText(rec.horairesTexte || "")
        ? { horairesTexte: cleanText(rec.horairesTexte) }
        : {}),
      latitude: Number.isFinite(lat) ? lat : commune.lat,
      longitude: Number.isFinite(lon) ? lon : commune.lon,
      siret,
      source: {
        type: "annuaire_public",
        url: cleanText(rec.sourceUrl || "") || null,
      },
      sources: [
        {
          type: "annuaire_public",
          url: cleanText(rec.sourceUrl || "") || null,
          dateCollecte: COLLECT_DATE,
        },
      ],
      dateCollecte: COLLECT_DATE,
    });
  }

  console.log(`[Commerces] source pré-collectée : ${items.length} fiches`);
  return items;
}

// Repli versionné : remplace une collecte dégradée par la dernière collecte saine.
async function withLastGood(cfg, source, deptCode, fresh) {
  const root = path.isAbsolute(cfg.lastGoodRoot)
    ? cfg.lastGoodRoot
    : path.join(process.cwd(), cfg.lastGoodRoot);
  const file = path.join(root, `${source}-${deptCode}.json`);
  let prev = null;
  try {
    prev = JSON.parse(await fs.readFile(file, "utf8"));
  } catch {
    // premier passage : pas encore de repli
  }
  const ageDays = prev
    ? (Date.now() - Date.parse(prev.savedAt)) / 86400000
    : Infinity;
  if (
    prev &&
    Array.isArray(prev.items) &&
    ageDays <= cfg.lastGoodMaxAgeDays &&
    fresh.length < prev.items.length * cfg.lastGoodMinRatio
  ) {
    console.warn(
      `[Commerces repli] ${source} : ${fresh.length} frais, repli sur ${prev.items.length} du ${String(prev.savedAt || "").slice(0, 10)}`
    );
    return prev.items;
  }
  if (fresh.length > 0) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(
      file,
      JSON.stringify({ savedAt: new Date().toISOString(), items: fresh }) + "\n",
      "utf8"
    );
  }
  console.log(`[Commerces] ${source} : ${fresh.length} fiches fraîches`);
  return fresh;
}

async function runOverpassQuery(
  endpoints,
  query,
  label,
  cacheNamespace,
  cacheMaxAgeMs,
  timeoutSec
) {
  for (const endpoint of endpoints) {
    if (overpassDeadEndpoints.has(endpoint)) continue;
    try {
      const res = await fetchWithRetry(endpoint, {
        retries: 2,
        timeoutMs: (timeoutSec + 5) * 1000,
        label,
        fetchOptions: {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          },
          body: `data=${encodeURIComponent(query)}`,
        },
        cacheNamespace,
        cacheMaxAgeMs,
      });
      const text = await res.text();
      const trimmed = text.trim();
      if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
        throw new Error(`Réponse non-JSON (${trimmed.slice(0, 40)})`);
      }
      return JSON.parse(trimmed);
    } catch (err) {
      const msg = formatErrorMessage(err);
      console.warn(`[Overpass Commerces] ${endpoint} : ${msg}`);
      if (/\b(429|502|503|504|non-json|timeout|aborted)\b/i.test(msg)) {
        overpassDeadEndpoints.add(endpoint);
      }
    }
  }
  return null;
}

async function fetchOsmCommerces(
  cfg,
  endpoints,
  deptCode,
  communesBase,
  communesByCode
) {
  const deptUpper = cleanText(deptCode).toUpperCase();
  const shopRegex = Array.from(cfg.strictShopsSet).join("|");
  const timeoutSec = Number(cfg.osm.timeoutSec) || 45;
  const areaQuery = `[out:json][timeout:${timeoutSec}];area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="${deptUpper}"]->.d;(nwr["shop"~"^(${shopRegex})$"](area.d);nwr["amenity"="marketplace"](area.d););out center tags;`;

  let json = await runOverpassQuery(
    endpoints,
    areaQuery,
    `Overpass Commerces (${deptUpper})`,
    cfg.osmAreaCacheNs,
    cfg.cacheMaxAgeMs,
    timeoutSec
  );

  if (!json || !Array.isArray(json.elements) || json.elements.length === 0) {
    const bbox = computeDeptBbox(
      communesBase,
      Number(cfg.osm.bboxPaddingDeg) || 0.05
    );
    if (bbox) {
      const b = `${bbox.south},${bbox.west},${bbox.north},${bbox.east}`;
      const bboxQuery = `[out:json][timeout:${timeoutSec}];(nwr["shop"~"^(${shopRegex})$"](${b});nwr["amenity"="marketplace"](${b}););out center tags;`;
      json = await runOverpassQuery(
        endpoints,
        bboxQuery,
        `Overpass Commerces bbox (${deptUpper})`,
        cfg.osmBboxCacheNs,
        cfg.cacheMaxAgeMs,
        timeoutSec
      );
    }
  }

  if (!json) return [];

  const items = [];
  for (const el of Array.isArray(json.elements) ? json.elements : []) {
    const tags = el.tags || {};
    if (isClosedOsmTags(tags)) continue;

    const noteText = normalizeKeyPart(
      [tags.note, tags.description, tags.remark].filter(Boolean).join(" ")
    );
    if (noteText && cfg.osmClosedTextRe.test(noteText)) continue;

    const nom = cleanText(tags.name || tags.official_name || "");
    const type = classifyCommerceType(cfg, {
      nom,
      shop: tags.shop || "",
      amenity: tags.amenity || "",
      tourism: tags.tourism || "",
      office: tags.office || "",
    });
    if (!type || !cfg.allowedTypesSet.has(type)) continue;

    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    const commune = resolveCommune(
      {
        codeInsee: tags["ref:INSEE"],
        postcode: tags["addr:postcode"],
        city: tags["addr:city"],
        lat,
        lon,
      },
      communesBase,
      communesByCode
    );
    if (!commune) continue;
    const communeCode = getCommuneCode(commune);

    const cp = cleanText(tags["addr:postcode"] || "") || commune.codePostal;
    const rue = cleanText(
      [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" ")
    );
    const adresse =
      cleanText([rue, cp, commune.nom].filter(Boolean).join(", ")) ||
      `${cp} ${commune.nom}`;
    const osmId = `${el.type}/${el.id}`;
    const id = `osm-commerce-${communeCode}-${slugify(`${nom}-${osmId}`)}`;
    const rawHours = cleanText(tags.opening_hours || "");
    const horaires = rawHours ? extractHoraires(rawHours) : [];

    items.push({
      id,
      idService: `osm:${osmId}`,
      categorie: cfg.category.label,
      type,
      sousType: sousTypeLabel(cfg, type),
      nom: nom || sousTypeLabel(cfg, type),
      ...(nom ? { nomCommercial: nom } : {}),
      commune: commune.nom,
      codeInsee: communeCode,
      codePostal: cp,
      adresse,
      implantationCommuneInsee: communeCode,
      implantationCommuneNom: commune.nom,
      epciCode: commune.epciCode || null,
      communeStrict: true,
      distanceKm: 0,
      etatUniteLegale: "A",
      etatAdministratif: "A",
      dateFermeture: null,
      gestionnaire: `Commune de ${commune.nom}`,
      telephone: normalizePhoneSafe(pickRawPhone(tags)),
      email: extractEmail(tags.email || tags["contact:email"] || "") || null,
      siteWeb:
        extractSiteWeb(tags.website || tags["contact:website"] || "") || null,
      ...(horaires.length > 0 ? { horaires } : {}),
      ...(rawHours ? { horairesTexte: rawHours } : {}),
      latitude: typeof lat === "number" ? lat : commune.lat,
      longitude: typeof lon === "number" ? lon : commune.lon,
      osmId,
      source: {
        type: "openstreetmap",
        url: `https://www.openstreetmap.org/${osmId}`,
      },
      sources: [
        {
          type: "openstreetmap",
          url: `https://www.openstreetmap.org/${osmId}`,
          dateCollecte: COLLECT_DATE,
        },
      ],
      dateCollecte: COLLECT_DATE,
    });
  }

  return items;
}

function scoreCommerceRichness(item) {
  let score = 0;
  if (Array.isArray(item.horaires) && item.horaires.length > 0) score += 4;
  else if (cleanText(item.horairesTexte || "")) score += 2;
  if (cleanText(item.siteWeb || "")) score += 3;
  if (cleanText(item.telephone || "")) score += 2;
  if (cleanText(item.email || "")) score += 2;
  if (cleanText(item.osmId || "")) score += 1;
  if (cleanText(item.siret || "")) score += 1;
  if (cleanText(item.adresse || "").length > 10) score += 1;
  return score;
}

function significantNameTokens(cfg, nom) {
  return normalizeKeyPart(nom || "")
    .split(" ")
    .filter((t) => t.length >= 2 && !cfg.stopWordsSet.has(t));
}

function areDistinctGeoAndNameCompatible(cfg, a, b) {
  if (a.codeInsee !== b.codeInsee) return false;

  const hasCoordsA =
    typeof a.latitude === "number" && typeof a.longitude === "number";
  const hasCoordsB =
    typeof b.latitude === "number" && typeof b.longitude === "number";
  const distMeters =
    hasCoordsA && hasCoordsB
      ? haversineKm(a.latitude, a.longitude, b.latitude, b.longitude) * 1000
      : null;

  // 1. Même numéro de téléphone normalisé dans la même commune (et proche si GPS dispo)
  const telA = phoneDigitsOnly(a.telephone);
  const telB = phoneDigitsOnly(b.telephone);
  if (telA && telB && telA === telB && (distMeters === null || distMeters <= 150)) {
    return true;
  }

  // 2. Même adresse (numéro + rue) dans la même commune et nom compatible
  const streetA = normalizeAddressStreetKey(a.adresse);
  const streetB = normalizeAddressStreetKey(b.adresse);
  const tokensA = new Set(significantNameTokens(cfg, a.nom));
  const tokensB = new Set(significantNameTokens(cfg, b.nom));
  const sharedTokens = tokensB.filter((t) => tokensA.has(t));

  if (streetA && streetB && streetA === streetB) {
    if (sharedTokens.length >= 1) return true;
  }

  // 3. Même nom exact + proximité GPS
  const normA = normalizeKeyPart(a.nom || "");
  const normB = normalizeKeyPart(b.nom || "");
  const maxGeo = Math.max(
    Number(cfg.dedupe.maxGeoDistanceMetersForMatch) || 60,
    80
  );

  if (normA && normA === normB) {
    return distMeters === null || distMeters <= maxGeo;
  }

  // 4. Même type de commerce dans la même commune à moins de 30 m
  //    (couvre les cas où l'enseigne OSM diffère de la raison sociale SIRENE, ex. L'Épicerie vs La Grange)
  if (a.type && b.type && a.type === b.type && distMeters !== null && distMeters <= 30) {
    return true;
  }

  // 5. Noms proches (tokens communs) + proximité GPS stricte
  const minTokens = Number(cfg.dedupe.minSharedNameTokens) || 2;
  if (
    sharedTokens.length >= minTokens &&
    distMeters !== null &&
    distMeters <= maxGeo
  ) {
    return true;
  }

  return false;
}

function mergeCommerce(a, b) {
  const scoreA = scoreCommerceRichness(a);
  const scoreB = scoreCommerceRichness(b);
  const base = scoreB > scoreA ? b : a;
  const incoming = scoreB > scoreA ? a : b;

  const mergedSources = [...(base.sources || [])];
  for (const s of incoming.sources || []) {
    if (!mergedSources.some((x) => x.type === s.type && x.url === s.url)) {
      mergedSources.push(s);
    }
  }
  const secondaryPhones = Array.from(
    new Set([
      ...(Array.isArray(base.telephonesSecondaires)
        ? base.telephonesSecondaires
        : []),
      ...(Array.isArray(incoming.telephonesSecondaires)
        ? incoming.telephonesSecondaires
        : []),
      ...(base.telephone &&
      incoming.telephone &&
      base.telephone !== incoming.telephone
        ? [incoming.telephone]
        : []),
    ])
  );

  return {
    ...base,
    nom: base.nomCommercial || base.nom || incoming.nomCommercial || incoming.nom,
    nomCommercial: base.nomCommercial || incoming.nomCommercial || null,
    raisonSociale: base.raisonSociale || incoming.raisonSociale || null,
    telephone: base.telephone || incoming.telephone || null,
    ...(secondaryPhones.length > 0
      ? { telephonesSecondaires: secondaryPhones }
      : {}),
    email: base.email || incoming.email || null,
    siteWeb: base.siteWeb || incoming.siteWeb || null,
    horaires:
      base.horaires?.length > 0 ? base.horaires : incoming.horaires || [],
    horairesTexte: base.horairesTexte || incoming.horairesTexte || null,
    siret: base.siret || incoming.siret || null,
    osmId: base.osmId || incoming.osmId || null,
    sources: mergedSources,
  };
}

export async function collectCommerces(deptCode, communesBase) {
  const { cfg, endpoints } = await loadCommercesRuntimeConfig();
  const cleanDept = cleanText(deptCode).toUpperCase();
  const communesByCode = new Map(
    communesBase
      .map((c) => [getCommuneCode(c), c])
      .filter(([k]) => Boolean(k))
  );

  const [sireneFresh, osmFresh, preCollected] = await Promise.all([
    fetchSireneCommerces(cfg, cleanDept, communesBase, communesByCode),
    fetchOsmCommerces(cfg, endpoints, cleanDept, communesBase, communesByCode),
    loadPreCollectedCommerces(cfg, cleanDept, communesBase, communesByCode),
  ]);
  const sireneItems = await withLastGood(cfg, "sirene", cleanDept, sireneFresh);
  const osmItems = await withLastGood(cfg, "osm", cleanDept, osmFresh);

  const deduped = [];
  const indexByExactKey = new Map();

  for (const item of [...sireneItems, ...osmItems, ...preCollected]) {
    const siret = cleanText(item.siret || "");
    const osmId = cleanText(item.osmId || "");
    const exactKey = siret
      ? `siret:${siret}`
      : osmId
        ? `osm:${osmId}`
        : `exact:${item.codeInsee}|${item.type}|${normalizeKeyPart(item.nom)}`;

    if (indexByExactKey.has(exactKey)) {
      const idx = indexByExactKey.get(exactKey);
      deduped[idx] = mergeCommerce(deduped[idx], item);
      continue;
    }

    const matchIdx = deduped.findIndex((existing) =>
      areDistinctGeoAndNameCompatible(cfg, existing, item)
    );
    if (matchIdx >= 0) {
      deduped[matchIdx] = mergeCommerce(deduped[matchIdx], item);
      indexByExactKey.set(exactKey, matchIdx);
      continue;
    }

    const idx = deduped.length;
    deduped.push(item);
    indexByExactKey.set(exactKey, idx);
  }

  const maxRadiusKm = Number(cfg.proximity.maxNearbyRadiusKm) || 15;
  const quotasByType = cfg.proximity.quotasByType || {};
  const byInsee = new Map();

  for (const commune of communesBase) {
    const communeCode = getCommuneCode(commune);
    if (!communeCode) continue;

    const localItems = deduped
      .filter((item) => item.codeInsee === communeCode)
      .map((item) => ({
        ...item,
        commune: commune.nom,
        codeInsee: communeCode,
        communeStrict: true,
        distanceKm: 0,
      }));

    const countsByType = {};
    const nearbyItems = deduped
      .filter(
        (item) =>
          item.codeInsee !== communeCode &&
          typeof item.latitude === "number" &&
          typeof item.longitude === "number"
      )
      .map((item) => ({
        item,
        dist: haversineKm(
          commune.lat,
          commune.lon,
          item.latitude,
          item.longitude
        ),
      }))
      .filter(({ dist }) => Number.isFinite(dist) && dist <= maxRadiusKm)
      .sort((a, b) => a.dist - b.dist)
      .flatMap(({ item, dist }) => {
        const quota = quotasByType[item.type] ?? 1;
        if ((countsByType[item.type] || 0) >= quota) return [];
        countsByType[item.type] = (countsByType[item.type] || 0) + 1;

        const rounded = roundDistanceKm(dist);
        const sameEpci =
          Boolean(commune.epciCode) &&
          Boolean(item.epciCode) &&
          commune.epciCode === item.epciCode;
        const id = `commerce-prox-${communeCode}-${item.id}`;
        return [
          {
            ...item,
            id,
            idService: id,
            commune: commune.nom,
            codeInsee: communeCode,
            communeStrict: false,
            distanceKm: rounded,
            rattachement: sameEpci ? "epci" : "proximite",
          },
        ];
      });

    const combined = [...localItems, ...nearbyItems];
    if (combined.length > 0) {
      byInsee.set(communeCode, combined);
    }
  }

  console.log(
    `[Commerces] ${deduped.length} directs (SIRENE=${sireneItems.length}, OSM=${osmItems.length}, preCollected=${preCollected.length}), ${byInsee.size} communes couvertes.`
  );
  return byInsee;
}
