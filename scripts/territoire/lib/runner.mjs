import { readFile } from "node:fs/promises";
import { cleanText, normalizeKeyPart, slugify } from "./formatters.mjs";

const PRIORITE_CATEGORIES = {
  "Mairie & démarches": 0,
  "Santé": 1,
  "Santé & urgences": 1,
  "France Services": 2,
  "Gendarmerie & police": 3,
  "La Poste": 4,
  "Déchèterie": 5,
  "Bibliothèque & culture": 6,
  "Culture": 6,
  "Tourisme": 7,
  "Tourisme & accueil": 7,
  "Service public": 8,
  "Commerces de proximité": 9,
  "Mobilité": 10,
};

const CLOSED_STATUS_VALUES = new Set([
  "F",
  "C",
  "FERME",
  "FERMÉ",
  "INACTIF",
  "INACTIVE",
  "CESSE",
  "CESSATION",
  "RADIE",
  "RADIÉ",
]);

const CLOSED_LABEL_PATTERN =
  /\b(etablissement ferme|definitivement ferme|ferme definitivement|en liquidation|liquidation judiciaire|radie|radiation|cesse)\b/i;

const NO_HYDRATE_COLLECTORS = new Set(["commerces", "mobilite", "tourisme"]);

const SCHEMA_LEAK_PATTERN =
  /\b(type\s+adresse|complement\s*1|complement\s*2|numero\s+voie|service\s+distribution|code\s+postal|nom\s+commune|pays\s+france|continent\s+europe)\b/i;

function withTimeout(promise, ms, name) {
  let timerId;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(
      () => reject(new Error(`${name} : délai dépassé (${ms} ms)`)),
      ms
    );
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    clearTimeout(timerId);
  });
}

function countMapItems(mapByInsee) {
  if (!(mapByInsee instanceof Map)) return 0;
  let total = 0;
  for (const list of mapByInsee.values()) {
    if (Array.isArray(list)) total += list.length;
  }
  return total;
}

function isBrokenSchemaAddress(addr) {
  const s = cleanText(addr || "");
  if (!s) return true;
  return SCHEMA_LEAK_PATTERN.test(s);
}

function sanitizeAddress(addr) {
  const s = cleanText(addr || "");
  if (!s || isBrokenSchemaAddress(s)) return null;
  return s;
}

function completenessScore(srv) {
  if (!srv || typeof srv !== "object") return 0;
  let score = 0;
  if (cleanText(srv.nom)) score += 2;
  if (sanitizeAddress(srv.adresse)) score += 4;
  if (cleanText(srv.telephone)) score += 5;
  if (Array.isArray(srv.horaires) && srv.horaires.length > 0) score += 2;
  if (cleanText(srv.siteWeb)) score += 1;
  if (cleanText(srv.siret) || cleanText(srv.rpps)) score += 1;
  return score;
}

function isServiceClosedOrInactive(srv) {
  if (!srv || typeof srv !== "object") return true;

  const etatUnite = cleanText(
    srv.etatUniteLegale || srv.etat_administratif_unite_legale || ""
  ).toUpperCase();
  if (etatUnite && (etatUnite !== "A" || CLOSED_STATUS_VALUES.has(etatUnite))) {
    return true;
  }

  const etat = cleanText(
    srv.etatAdministratif || srv.etat_administratif || ""
  ).toUpperCase();
  if (etat && (etat !== "A" || CLOSED_STATUS_VALUES.has(etat))) {
    return true;
  }

  const statut = cleanText(srv.statut || srv.etat || "").toUpperCase();
  if (CLOSED_STATUS_VALUES.has(statut)) {
    return true;
  }

  if (
    cleanText(srv.dateFermeture || srv.date_fermeture || "") ||
    cleanText(srv.dateCessation || srv.date_cessation || "") ||
    cleanText(srv.endDate || srv.end_date || "")
  ) {
    return true;
  }

  const labelCheck = normalizeKeyPart(
    `${srv.nom || ""} ${srv.statutTexte || ""} ${srv.observation || ""}`
  );
  if (labelCheck && CLOSED_LABEL_PATTERN.test(labelCheck)) {
    return true;
  }

  return false;
}

function sanitizeMap(mapByInsee) {
  const cleaned = new Map();
  if (!(mapByInsee instanceof Map)) return cleaned;

  for (const [insee, list] of mapByInsee.entries()) {
    if (!Array.isArray(list)) continue;
    const activeList = list.filter((srv) => !isServiceClosedOrInactive(srv));
    if (activeList.length > 0) {
      cleaned.set(insee, activeList);
    }
  }
  return cleaned;
}

function canonicalDedupeKey(srv) {
  const siret = cleanText(srv?.siret || "");
  if (siret) return `siret:${siret}`;

  const insee = cleanText(
    srv?.codeInsee || srv?.implantationCommuneInsee || ""
  );
  const cat = normalizeKeyPart(srv?.categorie || "");
  const nom = normalizeKeyPart(srv?.nom || "");
  if (nom && (insee || cat)) {
    return `canon:${cat}|${insee}|${nom}`;
  }

  return (
    (srv?.idService && String(srv.idService).trim()) ||
    [
      srv?.categorie || "",
      insee,
      slugify(srv?.nom || ""),
      srv?.codePostal || "",
    ].join("|")
  );
}

function secondaryMatchKey(srv) {
  if (srv?.collecteur === "commerces") return null;

  const insee = cleanText(
    srv?.implantationCommuneInsee || srv?.codeInsee || ""
  );
  const type = normalizeKeyPart(srv?.type || srv?.categorie || "");
  const nom = normalizeKeyPart(srv?.nom || "")
    .replace(/\b(pharmacie|cabinet|medical|centre|maison de sante|selarl|scp|scm|dr)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!insee || !type || !nom) return null;
  return `sec:${insee}|${type}|${nom}`;
}

function mergeSecondaryPhones(base, incoming) {
  const primary = cleanText(base?.telephone || incoming?.telephone || "");
  const combined = [
    ...(Array.isArray(base?.telephonesSecondaires) ? base.telephonesSecondaires : []),
    ...(Array.isArray(incoming?.telephonesSecondaires) ? incoming.telephonesSecondaires : []),
  ]
    .map((t) => cleanText(t))
    .filter((t) => t && t !== primary);

  return Array.from(new Set(combined));
}

function mergeServiceFields(base, incoming) {
  if (!base) return incoming;
  if (!incoming) return base;

  const baseScore = completenessScore(base);
  const incScore = completenessScore(incoming);
  const winner = incScore > baseScore ? incoming : base;
  const loser = winner === incoming ? base : incoming;

  const existingSources = Array.isArray(base.sources) ? base.sources : [];
  const incomingSources = Array.isArray(incoming.sources) ? incoming.sources : [];
  const mergedSources = [...existingSources];

  for (const src of incomingSources) {
    if (
      !mergedSources.some(
        (s) => s?.type === src?.type && s?.url === src?.url
      )
    ) {
      mergedSources.push(src);
    }
  }

  const bestAdresse =
    sanitizeAddress(winner.adresse) || sanitizeAddress(loser.adresse) || null;

  const localCandidate = base.communeStrict ? base : incoming.communeStrict ? incoming : null;
  const bestDistanceKm = localCandidate
    ? 0
    : typeof winner.distanceKm === "number" && Number.isFinite(winner.distanceKm)
      ? winner.distanceKm
      : typeof loser.distanceKm === "number" && Number.isFinite(loser.distanceKm)
        ? loser.distanceKm
        : undefined;

  const mergedSecondary = mergeSecondaryPhones(winner, loser);

  return {
    ...loser,
    ...winner,
    nom: cleanText(winner.nom) || cleanText(loser.nom),
    ...(cleanText(winner.nomCommercial || loser.nomCommercial)
      ? { nomCommercial: cleanText(winner.nomCommercial || loser.nomCommercial) }
      : {}),
    ...(cleanText(winner.raisonSociale || loser.raisonSociale)
      ? { raisonSociale: cleanText(winner.raisonSociale || loser.raisonSociale) }
      : {}),
    adresse: bestAdresse,
    siret: cleanText(winner.siret) || cleanText(loser.siret) || undefined,
    rpps: cleanText(winner.rpps) || cleanText(loser.rpps) || undefined,
    communeStrict: Boolean(base.communeStrict || incoming.communeStrict),
    ...(bestDistanceKm !== undefined ? { distanceKm: bestDistanceKm } : {}),
    collecteur: winner.collecteur || loser.collecteur,
    telephone: cleanText(winner.telephone) || cleanText(loser.telephone) || null,
    ...(mergedSecondary.length > 0
      ? { telephonesSecondaires: mergedSecondary }
      : {}),
    siteWeb: cleanText(winner.siteWeb) || cleanText(loser.siteWeb) || null,
    horaires:
      Array.isArray(winner.horaires) && winner.horaires.length > 0
        ? winner.horaires
        : Array.isArray(loser.horaires) && loser.horaires.length > 0
          ? loser.horaires
          : [],
    horairesTexte: winner.horairesTexte || loser.horairesTexte || null,
    sousType: winner.sousType || loser.sousType || null,
    sources: mergedSources,
  };
}

function mergeMapWithFallback(currentMap, prevMap, { allowEmptyCommuneFallback }) {
  const merged = new Map();
  const allInsee = new Set([
    ...(allowEmptyCommuneFallback ? prevMap.keys() : []),
    ...currentMap.keys(),
  ]);

  for (const insee of allInsee) {
    const curList = currentMap.get(insee) || [];
    const prevList = prevMap.get(insee) || [];

    if (curList.length === 0) {
      if (allowEmptyCommuneFallback && prevList.length > 0) {
        merged.set(insee, prevList);
      }
      continue;
    }

    const prevByKey = new Map(
      prevList.map((srv) => [canonicalDedupeKey(srv), srv])
    );
    const hydrated = curList.map((srv) => {
      const prevSrv = prevByKey.get(canonicalDedupeKey(srv));
      return prevSrv ? mergeServiceFields(prevSrv, srv) : srv;
    });

    merged.set(insee, hydrated);
  }

  return merged;
}

function getDistanceValue(srv) {
  const raw =
    srv?.distanceKm ??
    srv?.distance_km ??
    srv?.distanceMeters ??
    srv?.distance ??
    null;

  if (raw === null || raw === undefined || raw === "") {
    return srv?.communeStrict ? 0 : Number.POSITIVE_INFINITY;
  }

  const num = Number(raw);
  if (!Number.isFinite(num)) {
    return srv?.communeStrict ? 0 : Number.POSITIVE_INFINITY;
  }

  if (srv?.distanceMeters !== undefined && srv?.distanceKm === undefined) {
    return num / 1000;
  }
  return num;
}

export async function loadPreviousByCollector(sourceJsonPath) {
  const byCollector = new Map();
  try {
    const raw = await readFile(sourceJsonPath, "utf8");
    const prev = JSON.parse(raw);

    for (const commune of prev.communes || []) {
      const insee = commune?.insee;
      if (!insee) continue;

      for (const srv of commune.services || []) {
        if (isServiceClosedOrInactive(srv)) continue;

        const collectorName = srv?.collecteur;
        if (!collectorName) continue;

        if (!byCollector.has(collectorName)) {
          byCollector.set(collectorName, new Map());
        }
        const byInsee = byCollector.get(collectorName);
        if (!byInsee.has(insee)) {
          byInsee.set(insee, []);
        }
        byInsee.get(insee).push(srv);
      }
    }
  } catch {
    // Fichier complet absent : pas de repli disponible
  }
  return byCollector;
}

export async function runCollectors(
  collectors,
  deptCode,
  communesBase,
  previousByCollector
) {
  const settled = await Promise.allSettled(
    collectors.map((collector) =>
      withTimeout(
        collector.run(deptCode, communesBase),
        collector.timeoutMs ?? 300_000,
        collector.name
      )
    )
  );

  const results = new Map();
  const report = [];

  settled.forEach((outcome, index) => {
    const { name, critical } = collectors[index];
    const prevMap = sanitizeMap(previousByCollector.get(name) || new Map());
    const prevCount = countMapItems(prevMap);
    const isNoHydrateCollector = NO_HYDRATE_COLLECTORS.has(name);

    if (outcome.status === "rejected") {
      const errMsg = outcome.reason?.message || "erreur";
      if (isNoHydrateCollector || prevCount === 0) {
        if (critical && prevCount === 0) {
          throw new Error(
            `[${name}] échec critique sans cache de repli disponible : ${errMsg}`
          );
        }
        console.warn(
          `[Runner] ${name} en échec (${errMsg}) -> pas de repli snapshot.`
        );
        results.set(name, new Map());
        report.push({ name, statut: "repli-vide", count: 0 });
        return;
      }
      console.warn(
        `[Runner] ${name} en échec (${errMsg}) -> repli sur cache précédent assaini (${prevCount} entrées).`
      );
      results.set(name, prevMap);
      report.push({ name, statut: "repli-erreur", count: prevCount });
      return;
    }

    const rawCurrentMap =
      outcome.value instanceof Map ? outcome.value : new Map();
    const currentMap = sanitizeMap(rawCurrentMap);
    const currentCount = countMapItems(currentMap);

    const skipVolumeGuard = name === "laposte" || isNoHydrateCollector;

    if (prevCount > 0 && currentCount === 0) {
      if (isNoHydrateCollector) {
        console.warn(
          `[Runner] ${name} : 0 entrée active collectée (vs ${prevCount} précédentes) -> pas de repli sur ancien snapshot.`
        );
        results.set(name, new Map());
        report.push({ name, statut: "vide-assaini", count: 0 });
        return;
      }
      console.warn(
        `[Runner] ${name} : 0 entrée collectée (vs ${prevCount} précédentes) -> repli sur cache précédent.`
      );
      results.set(name, prevMap);
      report.push({ name, statut: "repli-vide", count: prevCount });
      return;
    }

    if (
      !skipVolumeGuard &&
      prevCount > 20 &&
      currentCount < prevCount * 0.7
    ) {
      console.warn(
        `[Runner] ${name} : volume anormal (${currentCount} vs ${prevCount} précédents) -> repli sur cache précédent.`
      );
      results.set(name, prevMap);
      report.push({ name, statut: "repli-volume", count: prevCount });
      return;
    }

    const hydratedMap =
      prevCount > 0 && !isNoHydrateCollector
        ? mergeMapWithFallback(currentMap, prevMap, {
            allowEmptyCommuneFallback: true,
          })
        : currentMap;

    results.set(name, hydratedMap);
    report.push({ name, statut: "ok", count: countMapItems(hydratedMap) });
  });

  return { results, report };
}

export function dedupeAndSortServices(services) {
  const seen = new Map();

  for (const srv of services) {
    if (isServiceClosedOrInactive(srv)) continue;

    const key = canonicalDedupeKey(srv);
    const existing = seen.get(key);
    if (!existing) {
      seen.set(key, {
        ...srv,
        adresse: sanitizeAddress(srv.adresse),
      });
    } else {
      seen.set(key, mergeServiceFields(existing, srv));
    }
  }

  // Passe secondaire : fusionne les doublons inter-sources (hors commerces déjà dédoublonnés strictement)
  const secondarySeen = new Map();
  const finalList = [];

  for (const srv of seen.values()) {
    const secKey = secondaryMatchKey(srv);
    if (!secKey) {
      finalList.push(srv);
      continue;
    }
    const existingIdx = secondarySeen.get(secKey);
    if (existingIdx === undefined) {
      secondarySeen.set(secKey, finalList.length);
      finalList.push(srv);
    } else {
      finalList[existingIdx] = mergeServiceFields(finalList[existingIdx], srv);
    }
  }

  return finalList.sort((a, b) => {
    const distA = getDistanceValue(a);
    const distB = getDistanceValue(b);
    if (distA !== distB) return distA - distB;

    if (Boolean(a.communeStrict) !== Boolean(b.communeStrict)) {
      return a.communeStrict ? -1 : 1;
    }

    const prioA = PRIORITE_CATEGORIES[a.categorie] ?? 50;
    const prioB = PRIORITE_CATEGORIES[b.categorie] ?? 50;
    if (prioA !== prioB) return prioA - prioB;

    return String(a.nom || "").localeCompare(String(b.nom || ""), "fr");
  });
}

