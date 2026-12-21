// collectors/commerces.mjs : Commerces de proximité (SIRENE + Overpass)
import {
  cleanText,
  extractEmail,
  extractHoraires,
  extractSiteWeb,
  formatPhoneFr,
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
  "commerce_proximite",
]);

const COMMERCE_NAF_PREFIXES = [
  "10.71", // Boulangerie-pâtisserie artisanale
  "47.11", // Commerce de détail en magasin non spécialisé (supérettes, alimentation)
  "47.21", // Fruits et légumes
  "47.22", // Viandes et produits à base de viande
  "47.23", // Poissons, crustacés et mollusques
  "47.24", // Pain, pâtisserie et confiserie
  "47.25", // Boissons / caviste
  "47.26", // Produits à base de tabac
  "47.29", // Autres commerces alimentaires
  "47.76", // Fleurs, plantes, graines, engrais
];

const EXCLUDED_COMMERCE_PATTERN =
  /\b(pharmacie|phie|phcie|dentiste|medecin|docteur|veterinaire|clinique|hopital|garage|carrosserie|controle\s+technique|station\s+service|carburant|banque|assurance|immobilier|notaire|avocat|coiffeur|salon\s+de\s+coiffure|estheticienne|auto\s+ecole|pompes\s+funebres)\b/i;

const MAX_NEARBY_RADIUS_KM = 15;
const NEARBY_QUOTAS_BY_TYPE = {
  boulangerie: 2,
  epicerie: 2,
  boucherie: 2,
  tabac_presse: 2,
  commerce_proximite: 2,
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
        const exact = matches.find((c) => normalizeKeyPart(c.nom) === normCity);
        if (exact) return exact;
      }
      return findNearestCommune(lat, lon, matches, 15) || matches[0];
    }
  }
  if (normCity) {
    const match = communesBase.find((c) => normalizeKeyPart(c.nom) === normCity);
    if (match) return match;
  }
  return null;
}

function classifyCommerceType({ nom = "", naf = "", shop = "", amenity = "" }) {
  const normNom = normalizeKeyPart(nom);
  if (!normNom || EXCLUDED_COMMERCE_PATTERN.test(normNom)) return null;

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
  if (
    normNaf.startsWith("47.22") ||
    ["butcher", "deli"].includes(normShop) ||
    /\b(boucherie|charcuterie|triperie)\b/.test(normNom)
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
    /\b(epicerie|suprette|alimentation|marche|multi\s+services)\b/.test(normNom)
  ) {
    return "epicerie";
  }
  if (normShop) {
    return "commerce_proximite";
  }
  return null;
}

function sousTypeLabel(type) {
  const labels = {
    boulangerie: "Boulangerie / Pâtisserie",
    boucherie: "Boucherie / Charcuterie",
    epicerie: "Épicerie / Suprette",
    tabac_presse: "Tabac / Presse",
    fleuriste: "Fleuriste",
    caviste: "Caviste",
    primeur: "Primeur",
    poissonnerie: "Poissonnerie",
    fromagerie: "Fromagerie / Crémerie",
    commerce_proximite: "Commerce de proximité",
  };
  return labels[type] || "Commerce de proximité";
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
  const queries = [
    { q: "boulangerie", naf: "10.71C", maxPages: 8 },
    { q: "epicerie", naf: "47.11B", maxPages: 6 },
    { q: "suprette", naf: "47.11C", maxPages: 5 },
    { q: "boucherie", naf: "47.22Z", maxPages: 6 },
    { q: "tabac presse", naf: "47.26Z", maxPages: 5 },
    { q: "fleuriste", naf: "47.76Z", maxPages: 5 },
  ];

  for (const { q, naf, maxPages } of queries) {
    for (let page = 1; page <= maxPages; page++) {
      try {
        const url = `https://recherche-entreprises.api.gouv.fr/search?q=${encodeURIComponent(
          q
        )}&activite_principale=${encodeURIComponent(
          naf
        )}&departement=${encodeURIComponent(
          deptCode
        )}&etat_administratif=A&per_page=25&page=${page}`;
        const res = await fetchWithRetry(url, {
          retries: 1,
          timeoutMs: 10000,
          label: `SIRENE Commerces (${deptCode}, ${naf}, p=${page})`,
          cacheNamespace: "sirene-commerces-v1",
          cacheMaxAgeMs: 24 * 3600 * 1000,
        });
        const json = await res.json();
        const results = Array.isArray(json?.results) ? json.results : [];
        if (results.length === 0) break;

        for (const ent of results) {
          const etabs = [
            ...(ent.siege ? [ent.siege] : []),
            ...(Array.isArray(ent.matching_etablissements)
              ? ent.matching_etablissements
              : []),
          ];

          for (const etab of etabs) {
            if (etab.etat_administratif && etab.etat_administratif !== "A") {
              continue;
            }
            if (!isAllowedSireneCommerceNaf(etab, ent)) continue;

            const siret = cleanText(etab.siret || "");
            if (siret && seenSiret.has(siret)) continue;

            const enseigne =
              (Array.isArray(etab.liste_enseignes) && etab.liste_enseignes[0]) ||
              etab.enseigne_1 ||
              etab.nom_commercial ||
              "";
            const nom = cleanText(enseigne || ent.nom_raison_sociale || ent.nom_complet || "");
            const nafCode = cleanText(
              etab.activite_principale || ent.activite_principale || naf
            );
            const type = classifyCommerceType({ nom, naf: nafCode });
            if (!type || !ALLOWED_COMMERCE_TYPES.has(type)) continue;

            const commune = resolveCommune(
              {
                codeInsee: etab.commune || ent.siege?.commune,
                postcode: etab.code_postal,
                city: etab.libelle_commune,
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
            const lat = Number(etab.latitude);
            const lon = Number(etab.longitude);
            const id = siret
              ? `sirene-commerce-${siret}`
              : `sirene-commerce-${communeCode}-${slugify(nom)}`;

            items.push({
              id,
              idService: siret ? `siret:${siret}` : id,
              categorie: "Commerces de proximité",
              type,
              sousType: sousTypeLabel(type),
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
              gestionnaire: cleanText(ent.nom_complet) || `Commune de ${commune.nom}`,
              telephone: normalizePhoneSafe(pickRawPhone(etab) || pickRawPhone(ent)),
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

        if (results.length < 25) break;
        await sleep(120);
      } catch (err) {
        console.warn(
          `[Commerces SIRENE] ${q} p.${page} : ${formatErrorMessage(err)}`
        );
        break;
      }
    }
  }

  return items;
}

async function fetchOsmCommerces(deptCode, communesBase, communesByCode) {
  const query = `[out:json][timeout:45];area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="${deptCode}"]->.d;(nwr["shop"~"^(bakery|pastry|butcher|greengrocer|supermarket|convenience|deli|cheese|seafood|beverages|newsagent|tobacco|florist|wine)$"](area.d);nwr["amenity"="marketplace"](area.d););out center tags;`;

  let json = null;
  for (const endpoint of OVERPASS_ENDPOINTS) {
    if (overpassDeadEndpoints.has(endpoint)) continue;
    try {
      const res = await fetchWithRetry(endpoint, {
        retries: 1,
        timeoutMs: 25000,
        label: `Overpass Commerces (${deptCode})`,
        fetchOptions: {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          },
          body: `data=${encodeURIComponent(query)}`,
        },
        cacheNamespace: "overpass-commerces-v1",
        cacheMaxAgeMs: 24 * 3600 * 1000,
      });
      const text = await res.text();
      const trimmed = text.trim();
      if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
        throw new Error(`Réponse non-JSON (${trimmed.slice(0, 40)})`);
      }
      json = JSON.parse(trimmed);
      break;
    } catch (err) {
      const msg = formatErrorMessage(err);
      console.warn(`[Overpass Commerces] ${endpoint} : ${msg}`);
      if (/\b(429|502|503|504|non-json|timeout|aborted)\b/i.test(msg)) {
        overpassDeadEndpoints.add(endpoint);
      }
    }
  }

  if (!json) return [];

  const items = [];
  for (const el of Array.isArray(json.elements) ? json.elements : []) {
    const tags = el.tags || {};
    const nom = cleanText(tags.name || tags.official_name || "");
    const type = classifyCommerceType({
      nom,
      shop: tags.shop || "",
      amenity: tags.amenity || "",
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

function buildDedupeKey(item) {
  const siret = cleanText(item.siret || "");
  if (siret) return `commerce|${item.codeInsee}|siret:${siret}`;
  const street = normalizeKeyPart(item.adresse || "").split(" ").slice(0, 4).join(" ");
  return `commerce|${item.codeInsee}|${item.type}|${normalizeKeyPart(item.nom)}|${street}`;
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
  for (const item of [...sireneItems, ...osmItems]) {
    const key = buildDedupeKey(item);
    dedupeMap.set(
      key,
      dedupeMap.has(key) ? mergeCommerce(dedupeMap.get(key), item) : item
    );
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
        dist: haversineKm(commune.lat, commune.lon, item.latitude, item.longitude),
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
