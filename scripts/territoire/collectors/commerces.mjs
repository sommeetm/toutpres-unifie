// collectors/commerces.mjs : Commerces de proximité stricts (SIRENE actif SIREN+SIRET + Overpass + fusion tél OSM)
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

const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const overpassDeadEndpoints = new Set();

const ALLOWED_COMMERCE_TYPES = new Set([
  "boulangerie",
  "boucherie",
  "epicerie",
  "tabac_presse",
  "fleuriste",
  "caviste",
  "primeur",
  "poissonnerie",
  "fromagerie",
  "charcuterie",
]);

const COMMERCE_NAF_PREFIXES = [
  "10.71A",
  "10.71B",
  "10.71C",
  "10.71D",
  "47.11A",
  "47.11B", // Commerce d'alimentation générale
  "47.11C", // Supérettes
  "47.11D",
  "47.11E",
  "47.11F",
  "47.21Z",
  "47.22Z",
  "47.23Z",
  "47.24Z",
  "47.25Z",
  "47.26Z",
  "47.29Z",
  "47.76Z",
];

const STRICT_COMMERCE_SHOPS = new Set([
  "bakery",
  "pastry",
  "butcher",
  "deli",
  "greengrocer",
  "supermarket",
  "convenience",
  "grocery",
  "cheese",
  "seafood",
  "beverages",
  "wine",
  "newsagent",
  "tobacco",
  "florist",
]);

const EXCLUDED_COMMERCE_PATTERN =
  /\b(mairie|hotel\s+de\s+ville|hôtel\s+de\s+ville|prefecture|sous\s+prefecture|conseil\s+departemental|conseil\s+regional|communaute\s+de\s+communes|administration|service\s+public|france\s+services|poste|gendarmerie|commissariat|police|tribunal|bibliotheque|mediatheque|musee|office\s+de\s+tourisme|syndicat\s+d\s+initiative|ecole|college|lycee|universite|hopital|clinique|pharmacie|phie|phcie|dentiste|medecin|docteur|veterinaire|garage|carrosserie|controle\s+technique|station\s+service|carburant|banque|assurance|immobilier|notaire|avocat|coiffeur|estheticienne|auto\s+ecole|pompes\s+funebres)\b/i;

const OSM_CLOSED_TEXT_PATTERN =
  /\b(ferme|fermee|ferme définitivement|fermee definitivement|radie|radiee|cessation|liquidation|closed\s+permanently|permanently\s+closed|defunct)\b/i;

const MAX_NEARBY_RADIUS_KM = 15;
const NEARBY_QUOTAS_BY_TYPE = {
  boulangerie: 3,
  epicerie: 5,
  boucherie: 3,
  charcuterie: 2,
  tabac_presse: 3,
  primeur: 2,
  fleuriste: 2,
  caviste: 2,
  poissonnerie: 2,
  fromagerie: 2,
};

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
  );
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
    etab.etat_administratif ??
      etab.etat_administratif_etablissement ??
      ""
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

function computeDeptBbox(communesBase, padDeg = 0.05) {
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
  const cleanInsee = cleanText(codeInsee || "");
  if (cleanInsee && communesByCode.has(cleanInsee)) {
    return communesByCode.get(cleanInsee);
  }
  const cleanCp = cleanText(postcode || "");
  const normCity = normalizeKeyPart(city || "");
  if (cleanCp) {
    const matches = communesBase.filter(
      (c) =>
        c.codePostal === cleanCp ||
        (Array.isArray(c.codesPostaux) && c.codesPostaux.includes(cleanCp))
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

function isExcludedCommerce({
  nom = "",
  amenity = "",
  shop = "",
  tourism = "",
  office = "",
}) {
  if (amenity || tourism || office) {
    if (amenity !== "marketplace") return true;
  }
  const normNom = normalizeKeyPart(nom);
  if (!normNom) return true;
  return EXCLUDED_COMMERCE_PATTERN.test(normNom);
}

function classifyCommerceType({
  nom = "",
  naf = "",
  shop = "",
  amenity = "",
  tourism = "",
  office = "",
}) {
  if (isExcludedCommerce({ nom, amenity, shop, tourism, office })) {
    return null;
  }

  const normNom = normalizeKeyPart(nom);
  const normNaf = cleanText(naf).toUpperCase().replace(/\s+/g, "");
  const normShop = normalizeKeyPart(shop);
  const normAmenity = normalizeKeyPart(amenity);

  if (
    normNaf.startsWith("10.71") ||
    normNaf.startsWith("47.24") ||
    ["bakery", "pastry"].includes(normShop) ||
    /\b(boulangerie|patisserie|fournil)\b/.test(normNom)
  ) {
    return "boulangerie";
  }
  if (normShop === "deli" || /\b(charcuterie|traiteur)\b/.test(normNom)) {
    return "charcuterie";
  }
  if (
    normNaf.startsWith("47.22") ||
    normShop === "butcher" ||
    /\b(boucherie|triperie)\b/.test(normNom)
  ) {
    return "boucherie";
  }
  if (
    normNaf.startsWith("47.26") ||
    ["tobacco", "newsagent"].includes(normShop) ||
    /\b(tabac|presse|journaux|bimbeloterie)\b/.test(normNom)
  ) {
    return "tabac_presse";
  }
  if (
    normNaf.startsWith("47.76") ||
    normShop === "florist" ||
    /\b(fleuriste|jardinerie|horticulteur)\b/.test(normNom)
  ) {
    return "fleuriste";
  }
  if (
    normNaf.startsWith("47.25") ||
    ["wine", "beverages"].includes(normShop) ||
    /\b(caviste|cave\s+a\s+vins|spiritueux)\b/.test(normNom)
  ) {
    return "caviste";
  }
  if (
    normNaf.startsWith("47.21") ||
    normShop === "greengrocer" ||
    /\b(primeur|fruits\s+et\s+legumes)\b/.test(normNom)
  ) {
    return "primeur";
  }
  if (
    normNaf.startsWith("47.23") ||
    normShop === "seafood" ||
    /\b(poissonnerie|maree)\b/.test(normNom)
  ) {
    return "poissonnerie";
  }
  if (normShop === "cheese" || /\b(fromagerie|cremerie)\b/.test(normNom)) {
    return "fromagerie";
  }
  if (
    normNaf.startsWith("47.11") ||
    normNaf.startsWith("47.29") ||
    ["supermarket", "convenience", "grocery"].includes(normShop) ||
    normAmenity === "marketplace" ||
    /\b(epicerie|suprette|alimentation|marche|multi\s+services|cocci|proxy|spar|sherpa|utilette|carrefour\s+city|carrefour\s+express|vival|proxi|8\s+a\s+huit|aldi|lidl|intermarche|netto)\b/.test(
      normNom
    )
  ) {
    return "epicerie";
  }
  return null;
}

function sousTypeLabel(type, naf = "") {
  const normNaf = cleanText(naf).toUpperCase().replace(/\s+/g, "");
  if (type === "epicerie") {
    if (normNaf.startsWith("47.11C")) return "Supérette";
    if (normNaf.startsWith("47.11B")) return "Alimentation générale";
    return "Épicerie / Suprette";
  }
  const labels = {
    boulangerie: "Boulangerie / Pâtisserie",
    boucherie: "Boucherie",
    charcuterie: "Charcuterie / Traiteur",
    tabac_presse: "Tabac / Presse",
    fleuriste: "Fleuriste",
    caviste: "Caviste",
    primeur: "Primeur",
    poissonnerie: "Poissonnerie",
    fromagerie: "Fromagerie / Crémerie",
  };
  return labels[type] || "Épicerie / Suprette";
}

function isAllowedSireneCommerceNaf(etab, ent) {
  const raw = cleanText(
    etab?.activite_principale || ent?.activite_principale || ""
  )
    .toUpperCase()
    .replace(/\s+/g, "");
  if (!raw) return false;
  return COMMERCE_NAF_PREFIXES.some((prefix) => raw.startsWith(prefix));
}

async function fetchSireneCommerces(deptCode, communesBase, communesByCode) {
  const items = [];
  const seenSiret = new Set();

  const ingestResults = (results, fallbackNaf = "") => {
    for (const ent of results) {
      if (!isUniteLegaleActive(ent)) continue;

      const etabs = [
        ...(ent.siege ? [ent.siege] : []),
        ...(Array.isArray(ent.matching_etablissements)
          ? ent.matching_etablissements
          : []),
      ];

      for (const etab of etabs) {
        if (!isEtablissementActive(etab, ent)) continue;
        if (fallbackNaf && !isAllowedSireneCommerceNaf(etab, ent)) continue;

        const siret = cleanText(etab.siret || "");
        if (siret && seenSiret.has(siret)) continue;

        const enseignes = Array.isArray(etab.liste_enseignes)
          ? etab.liste_enseignes.map((e) => cleanText(e)).filter(Boolean)
          : [];
        const enseigne =
          enseignes[0] ||
          cleanText(etab.enseigne_1 || etab.nom_commercial || "");
        const nom = cleanText(
          enseigne || ent.nom_raison_sociale || ent.nom_complet || ""
        );
        const nafCode = cleanText(
          etab.activite_principale || ent.activite_principale || fallbackNaf
        );
        const type = classifyCommerceType({ nom, naf: nafCode });
        if (!type || !ALLOWED_COMMERCE_TYPES.has(type)) continue;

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
          categorie: "Commerces de proximité",
          type,
          sousType: sousTypeLabel(type, nafCode),
          nom,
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
          gestionnaire:
            cleanText(ent.nom_complet) || `Commune de ${commune.nom}`,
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
              : "https://recherche-entreprises.api.gouv.fr/",
          },
          sources: [
            {
              type: "sirene",
              url: siret
                ? `https://annuaire-entreprises.data.gouv.fr/etablissement/${siret}`
                : "https://recherche-entreprises.api.gouv.fr/",
              dateCollecte: COLLECT_DATE,
            },
          ],
          dateCollecte: COLLECT_DATE,
        });
      }
    }
  };

  for (const naf of COMMERCE_NAF_PREFIXES) {
    for (let page = 1; page <= 40; page++) {
      let succeeded = false;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const url = `https://recherche-entreprises.api.gouv.fr/search?activite_principale=${encodeURIComponent(
            naf
          )}&departement=${encodeURIComponent(
            deptCode
          )}&etat_administratif=A&per_page=25&page=${page}`;
          const res = await fetchWithRetry(url, {
            retries: 1,
            timeoutMs: 12000,
            label: `SIRENE Commerces (${deptCode}, ${naf}, p=${page})`,
            cacheNamespace: "sirene-commerces-v8",
            cacheMaxAgeMs: 24 * 3600 * 1000,
          });
          const json = await res.json();
          const results = Array.isArray(json?.results) ? json.results : [];
          succeeded = true;
          if (results.length === 0) {
            page = 999;
            break;
          }
          ingestResults(results, naf);
          if (results.length < 25) {
            page = 999;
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
      await sleep(300);
    }
  }

  // Passe de secours ciblée sur les enseignes de supérettes (contourne la troncature pagination NAF)
  const enseigneQueries = [
    "coccimarket",
    "cocci market",
    "proxi",
    "vival",
    "spar",
    "8 a huit",
  ];
  for (const q of enseigneQueries) {
    try {
      const url = `https://recherche-entreprises.api.gouv.fr/search?q=${encodeURIComponent(
        q
      )}&departement=${encodeURIComponent(deptCode)}&etat_administratif=A&per_page=25&page=1`;
      const res = await fetchWithRetry(url, {
        retries: 1,
        timeoutMs: 12000,
        label: `SIRENE Commerces enseigne (${deptCode}, q=${q})`,
        cacheNamespace: "sirene-commerces-enseignes-v1",
        cacheMaxAgeMs: 24 * 3600 * 1000,
      });
      const json = await res.json();
      const results = Array.isArray(json?.results) ? json.results : [];
      if (results.length > 0) ingestResults(results);
      await sleep(300);
    } catch (err) {
      console.warn(
        `[Commerces SIRENE enseigne] q=${q} : ${formatErrorMessage(err)}`
      );
    }
  }

  return items;
}

async function runOverpassQuery(query, label, cacheNamespace) {
  for (const endpoint of OVERPASS_ENDPOINTS) {
    if (overpassDeadEndpoints.has(endpoint)) continue;
    try {
      const res = await fetchWithRetry(endpoint, {
        retries: 2,
        timeoutMs: 35000,
        label,
        fetchOptions: {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          },
          body: `data=${encodeURIComponent(query)}`,
        },
        cacheNamespace,
        cacheMaxAgeMs: 24 * 3600 * 1000,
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

async function fetchOsmCommerces(deptCode, communesBase, communesByCode) {
  const shopRegex = Array.from(STRICT_COMMERCE_SHOPS).join("|");
  const areaQuery = `[out:json][timeout:45];area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="${deptCode}"]->.d;(nwr["shop"~"^(${shopRegex})$"](area.d);nwr["amenity"="marketplace"](area.d););out center tags;`;

  let json = await runOverpassQuery(
    areaQuery,
    `Overpass Commerces (${deptCode})`,
    "overpass-commerces-v7"
  );

  if (!json || !Array.isArray(json.elements) || json.elements.length === 0) {
    const bbox = computeDeptBbox(communesBase);
    if (bbox) {
      const b = `${bbox.south},${bbox.west},${bbox.north},${bbox.east}`;
      const bboxQuery = `[out:json][timeout:45];(nwr["shop"~"^(${shopRegex})$"](${b});nwr["amenity"="marketplace"](${b}););out center tags;`;
      json = await runOverpassQuery(
        bboxQuery,
        `Overpass Commerces bbox (${deptCode})`,
        "overpass-commerces-bbox-v7"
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
    if (noteText && OSM_CLOSED_TEXT_PATTERN.test(noteText)) continue;

    const nom = cleanText(tags.name || tags.official_name || "");
    const type = classifyCommerceType({
      nom,
      shop: tags.shop || "",
      amenity: tags.amenity || "",
      tourism: tags.tourism || "",
      office: tags.office || "",
    });
    if (!type || !ALLOWED_COMMERCE_TYPES.has(type)) continue;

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
      categorie: "Commerces de proximité",
      type,
      sousType: sousTypeLabel(type),
      nom: nom || sousTypeLabel(type),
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

function normalizeNameToken(nom) {
  const stop = new Set([
    "sarl",
    "sas",
    "eurl",
    "sa",
    "societe",
    "ets",
    "etablissements",
    "boulangerie",
    "boucherie",
    "charcuterie",
    "epicerie",
    "suprette",
    "traiteur",
    "le",
    "la",
    "les",
    "de",
    "du",
    "des",
    "au",
    "aux",
  ]);
  const tokens = normalizeKeyPart(nom || "")
    .split(" ")
    .filter((t) => t.length >= 2 && !stop.has(t));
  return tokens.slice(0, 2).join("-") || normalizeKeyPart(nom || "");
}

function mergeCommerce(base, incoming) {
  const mergedSources = [...(base.sources || [])];
  for (const s of incoming.sources || []) {
    if (!mergedSources.some((x) => x.type === s.type && x.url === s.url)) {
      mergedSources.push(s);
    }
  }
  return {
    ...base,
    nom:
      incoming.nom && incoming.nom.length > (base.nom || "").length
        ? incoming.nom
        : base.nom,
    telephone: base.telephone || incoming.telephone || null,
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
  const cleanDept = cleanText(deptCode);
  const communesByCode = new Map(
    communesBase
      .map((c) => [getCommuneCode(c), c])
      .filter(([k]) => Boolean(k))
  );

  const [sireneItems, osmItems] = await Promise.all([
    fetchSireneCommerces(cleanDept, communesBase, communesByCode),
    fetchOsmCommerces(cleanDept, communesBase, communesByCode),
  ]);

  const dedupeMap = new Map();
  const fuzzyIndex = new Map();

  for (const item of [...sireneItems, ...osmItems]) {
    const siret = cleanText(item.siret || "");
    const strictKey = siret
      ? `commerce|${item.codeInsee}|siret:${siret}`
      : `commerce|${item.codeInsee}|${item.type}|${normalizeKeyPart(item.nom)}`;
    const fuzzyKey = `fuzzy|${item.codeInsee}|${item.type}|${normalizeNameToken(item.nom)}`;

    const existingFuzzyKey = fuzzyIndex.get(fuzzyKey);
    const targetKey =
      existingFuzzyKey && dedupeMap.has(existingFuzzyKey)
        ? existingFuzzyKey
        : strictKey;

    if (dedupeMap.has(targetKey)) {
      dedupeMap.set(targetKey, mergeCommerce(dedupeMap.get(targetKey), item));
    } else {
      dedupeMap.set(targetKey, item);
      if (!fuzzyIndex.has(fuzzyKey)) {
        fuzzyIndex.set(fuzzyKey, targetKey);
      }
    }
  }

  const directItems = Array.from(dedupeMap.values());
  const byInsee = new Map();

  for (const commune of communesBase) {
    const communeCode = getCommuneCode(commune);
    if (!communeCode) continue;

    const localItems = directItems
      .filter((item) => item.codeInsee === communeCode)
      .map((item) => ({
        ...item,
        commune: commune.nom,
        codeInsee: communeCode,
        communeStrict: true,
        distanceKm: 0,
      }));

    const countsByType = {};
    const nearbyItems = directItems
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
      .filter(({ dist }) => Number.isFinite(dist) && dist <= MAX_NEARBY_RADIUS_KM)
      .sort((a, b) => a.dist - b.dist)
      .flatMap(({ item, dist }) => {
        const quota = NEARBY_QUOTAS_BY_TYPE[item.type] ?? 1;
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
    `[Commerces] ${directItems.length} directs (SIRENE=${sireneItems.length}, OSM=${osmItems.length}), ${byInsee.size} communes couvertes.`
  );
  return byInsee;
}
