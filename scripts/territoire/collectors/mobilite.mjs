// collectors/mobilite.mjs : Mobilité (SIRENE actif SIREN+SIRET + Overpass avec repli bbox + fusion tél OSM)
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

const ALLOWED_MOBILITE_TYPES = new Set([
  "gare",
  "station_bus",
  "station_service",
  "borne_recharge",
  "garage",
  "controle_technique",
  "covoiturage",
]);

const MOBILITE_NAF_PREFIXES = [
  "45.20A", // Entretien et réparation de véhicules automobiles légers
  "45.20B", // Entretien et réparation d'autres véhicules automobiles
  "47.30Z", // Commerce de détail de carburants en magasin spécialisé
  "49.10Z", // Transport ferroviaire interurbain de voyageurs
  "49.31Z", // Transports urbains et suburbains de voyageurs
  "49.39A", // Transports routiers réguliers de voyageurs
  "49.39B", // Autres transports routiers de voyageurs
  "52.21Z", // Services auxiliaires des transports terrestres
  "71.20A", // Contrôle technique automobile
];

const OSM_CLOSED_TEXT_PATTERN =
  /\b(ferme|fermee|ferme definitivement|fermee definitivement|radie|radiee|cessation|liquidation|closed\s+permanently|permanently\s+closed|defunct)\b/i;

const MAX_NEARBY_RADIUS_KM = 20;
const NEARBY_QUOTAS_BY_TYPE = {
  gare: 2,
  station_service: 2,
  borne_recharge: 2,
  garage: 2,
  controle_technique: 2,
  station_bus: 2,
  covoiturage: 2,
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
  if (etat !== "A") return false; // "C" = cessée ou absent => rejeté
  if (cleanText(ent.date_fermeture || ent.date_cessation || "")) return false;
  return true;
}

function isEtablissementActive(etab, ent) {
  if (!etab || typeof etab !== "object") return false;
  const etat = cleanText(
    etab.etat_administratif ?? etab.etat_administratif_etablissement ?? ""
  ).toUpperCase();
  if (etat !== "A") return false; // "F" = fermé ou absent => rejeté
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
  return findNearestCommune(lat, lon, communesBase, 4);
}

function classifyMobiliteType({
  nom = "",
  naf = "",
  amenity = "",
  railway = "",
  shop = "",
}) {
  const normNom = normalizeKeyPart(nom);
  const normNaf = cleanText(naf).toUpperCase().replace(/\s+/g, "");
  const normAmenity = normalizeKeyPart(amenity);
  const normRailway = normalizeKeyPart(railway);
  const normShop = normalizeKeyPart(shop);

  if (
    normNaf.startsWith("49.10") ||
    ["station", "halt"].includes(normRailway) ||
    /\b(gare|halte\s+ferroviaire|ter\b|sncf)\b/.test(normNom)
  ) {
    return "gare";
  }
  if (
    normNaf.startsWith("49.31") ||
    normNaf.startsWith("49.39") ||
    normAmenity === "bus_station" ||
    /\b(gare\s+routiere|arret\s+de\s+car|station\s+de\s+bus)\b/.test(normNom)
  ) {
    return "station_bus";
  }
  if (
    ["car_pooling", "car_sharing"].includes(normAmenity) ||
    /\b(covoiturage|aire\s+de\s+covoiturage)\b/.test(normNom)
  ) {
    return "covoiturage";
  }
  if (
    normNaf.startsWith("71.20") ||
    /\b(controle\s+technique|autosur|dekra|securitest|verif\s+auto)\b/.test(normNom)
  ) {
    return "controle_technique";
  }
  if (
    normAmenity === "charging_station" ||
    /\b(borne\s+de\s+recharge|irve|superchargeur|ionity|electra)\b/.test(normNom)
  ) {
    return "borne_recharge";
  }
  if (
    normNaf.startsWith("47.30") ||
    normAmenity === "fuel" ||
    /\b(station\s+service|carburant|totalenergies|esso|avia|bp\b|shell)\b/.test(normNom)
  ) {
    return "station_service";
  }
  if (
    normNaf.startsWith("45.20") ||
    ["car_repair", "tyres"].includes(normShop) ||
    /\b(garage|mecanicien|carrosserie|pneus|norauto|midas|feu\s+vert)\b/.test(normNom)
  ) {
    return "garage";
  }
  return null;
}

function sousTypeLabel(type) {
  const labels = {
    gare: "Gare / Halte ferroviaire",
    station_bus: "Gare routière / Arrêt car",
    station_service: "Station-service",
    borne_recharge: "Borne de recharge électrique",
    garage: "Garage / Réparation auto",
    controle_technique: "Contrôle technique",
    covoiturage: "Aire de covoiturage",
  };
  return labels[type] || "Mobilité";
}

function isAllowedSireneMobiliteNaf(etab, ent) {
  const raw = cleanText(
    etab?.activite_principale || ent?.activite_principale || ""
  )
    .toUpperCase()
    .replace(/\s+/g, "");
  if (!raw) return false;
  return MOBILITE_NAF_PREFIXES.some((prefix) => raw.startsWith(prefix));
}

async function fetchSireneMobilite(deptCode, communesBase, communesByCode) {
  const items = [];
  const seenSiret = new Set();

  for (const naf of MOBILITE_NAF_PREFIXES) {
    for (let page = 1; page <= 25; page++) {
      try {
        const url = `https://recherche-entreprises.api.gouv.fr/search?activite_principale=${encodeURIComponent(
          naf
        )}&departement=${encodeURIComponent(
          deptCode
        )}&etat_administratif=A&per_page=25&page=${page}`;
        const res = await fetchWithRetry(url, {
          retries: 2,
          timeoutMs: 12000,
          label: `SIRENE Mobilité (${deptCode}, ${naf}, p=${page})`,
          cacheNamespace: "sirene-mobilite-v6",
          cacheMaxAgeMs: 24 * 3600 * 1000,
        });
        const json = await res.json();
        const results = Array.isArray(json?.results) ? json.results : [];
        if (results.length === 0) break;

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
            if (!isAllowedSireneMobiliteNaf(etab, ent)) continue;

            const siret = cleanText(etab.siret || "");
            if (siret && seenSiret.has(siret)) continue;

            const enseigne =
              (Array.isArray(etab.liste_enseignes) && etab.liste_enseignes[0]) ||
              etab.enseigne_1 ||
              etab.nom_commercial ||
              "";
            const nom = cleanText(
              enseigne || ent.nom_raison_sociale || ent.nom_complet || ""
            );
            const nafCode = cleanText(
              etab.activite_principale || ent.activite_principale || naf
            );
            const type = classifyMobiliteType({ nom, naf: nafCode });
            if (!type || !ALLOWED_MOBILITE_TYPES.has(type)) continue;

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
              ? `sirene-mobilite-${siret}`
              : `sirene-mobilite-${communeCode}-${slugify(nom)}`;

            items.push({
              id,
              idService: siret ? `siret:${siret}` : id,
              categorie: "Mobilité",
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

        if (results.length < 25) break;
        await sleep(120);
      } catch (err) {
        console.warn(
          `[Mobilité SIRENE] ${naf} p.${page} : ${formatErrorMessage(err)}`
        );
        break;
      }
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
      console.warn(`[Overpass Mobilité] ${endpoint} : ${msg}`);
      if (/\b(429|502|503|504|non-json|timeout|aborted)\b/i.test(msg)) {
        overpassDeadEndpoints.add(endpoint);
      }
    }
  }
  return null;
}

async function fetchOsmMobilite(deptCode, communesBase, communesByCode) {
  const areaQuery = `[out:json][timeout:45];area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="${deptCode}"]->.d;(nwr["amenity"~"^(fuel|charging_station|bus_station|car_rental|car_pooling|car_sharing)$"](area.d);nwr["railway"~"^(station|halt)$"](area.d);nwr["shop"~"^(car_repair|tyres)$"](area.d););out center tags;`;

  let json = await runOverpassQuery(
    areaQuery,
    `Overpass Mobilité (${deptCode})`,
    "overpass-mobilite-v6"
  );

  if (!json || !Array.isArray(json.elements) || json.elements.length === 0) {
    const bbox = computeDeptBbox(communesBase);
    if (bbox) {
      const b = `${bbox.south},${bbox.west},${bbox.north},${bbox.east}`;
      const bboxQuery = `[out:json][timeout:45];(nwr["amenity"~"^(fuel|charging_station|bus_station|car_rental|car_pooling|car_sharing)$"](${b});nwr["railway"~"^(station|halt)$"](${b});nwr["shop"~"^(car_repair|tyres)$"](${b}););out center tags;`;
      json = await runOverpassQuery(
        bboxQuery,
        `Overpass Mobilité bbox (${deptCode})`,
        "overpass-mobilite-bbox-v6"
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

    const nom = cleanText(
      tags.name || tags.operator || tags.brand || tags.official_name || ""
    );
    const type = classifyMobiliteType({
      nom,
      amenity: tags.amenity || "",
      railway: tags.railway || "",
      shop: tags.shop || "",
    });
    if (!type || !ALLOWED_MOBILITE_TYPES.has(type)) continue;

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
    const id = `osm-mobilite-${communeCode}-${slugify(`${nom}-${osmId}`)}`;
    const rawHours = cleanText(tags.opening_hours || "");
    const horaires = rawHours ? extractHoraires(rawHours) : [];

    items.push({
      id,
      idService: `osm:${osmId}`,
      categorie: "Mobilité",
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
      gestionnaire:
        cleanText(tags.operator || "") || `Commune de ${commune.nom}`,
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
    "garage",
    "station",
    "service",
    "controle",
    "technique",
    "auto",
    "le",
    "la",
    "les",
    "de",
    "du",
    "des",
  ]);
  const tokens = normalizeKeyPart(nom || "")
    .split(" ")
    .filter((t) => t.length >= 2 && !stop.has(t));
  return tokens.slice(0, 2).join("-") || normalizeKeyPart(nom || "");
}

function mergeMobilite(base, incoming) {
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

export async function collectMobilite(deptCode, communesBase) {
  const cleanDept = cleanText(deptCode);
  const communesByCode = new Map(
    communesBase
      .map((c) => [getCommuneCode(c), c])
      .filter(([k]) => Boolean(k))
  );

  const [sireneItems, osmItems] = await Promise.all([
    fetchSireneMobilite(cleanDept, communesBase, communesByCode),
    fetchOsmMobilite(cleanDept, communesBase, communesByCode),
  ]);

  const dedupeMap = new Map();
  const fuzzyIndex = new Map();

  for (const item of [...sireneItems, ...osmItems]) {
    const siret = cleanText(item.siret || "");
    const strictKey = siret
      ? `mobilite|${item.codeInsee}|siret:${siret}`
      : `mobilite|${item.codeInsee}|${item.type}|${normalizeKeyPart(item.nom)}`;
    const fuzzyKey = `fuzzy|${item.codeInsee}|${item.type}|${normalizeNameToken(item.nom)}`;

    const existingFuzzyKey = fuzzyIndex.get(fuzzyKey);
    const targetKey =
      existingFuzzyKey && dedupeMap.has(existingFuzzyKey)
        ? existingFuzzyKey
        : strictKey;

    if (dedupeMap.has(targetKey)) {
      dedupeMap.set(targetKey, mergeMobilite(dedupeMap.get(targetKey), item));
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
        const id = `mobilite-prox-${communeCode}-${item.id}`;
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
    `[Mobilité] ${directItems.length} directs (SIRENE=${sireneItems.length}, OSM=${osmItems.length}), ${byInsee.size} communes couvertes.`
  );
  return byInsee;
}
