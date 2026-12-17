import { readFile } from "node:fs/promises";
import { slugify } from "./formatters.mjs";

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
};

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

export async function loadPreviousByCollector(sourceJsonPath) {
  const byCollector = new Map();
  try {
    const raw = await readFile(sourceJsonPath, "utf8");
    const prev = JSON.parse(raw);

    for (const commune of prev.communes || []) {
      const insee = commune?.insee;
      if (!insee) continue;

      for (const srv of commune.services || []) {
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
    const prevMap = previousByCollector.get(name) || new Map();
    const prevCount = countMapItems(prevMap);

    if (outcome.status === "rejected") {
      const errMsg = outcome.reason?.message || "erreur";
      if (prevCount === 0) {
        if (critical) {
          throw new Error(
            `[${name}] échec critique sans cache de repli disponible : ${errMsg}`
          );
        }
        console.warn(
          `[Runner] ${name} en échec (${errMsg}) sans cache précédent -> repli sur carte vide.`
        );
        results.set(name, new Map());
        report.push({ name, statut: "repli-vide", count: 0 });
        return;
      }
      console.warn(
        `[Runner] ${name} en échec (${errMsg}) -> repli sur cache précédent (${prevCount} entrées).`
      );
      results.set(name, prevMap);
      report.push({ name, statut: "repli-erreur", count: prevCount });
      return;
    }

    const currentMap = outcome.value instanceof Map ? outcome.value : new Map();
    const currentCount = countMapItems(currentMap);

    const skipVolumeGuard =
      name === "laposte" || name === "culture" || name === "tourisme";

    if (
      !skipVolumeGuard &&
      prevCount > 50 &&
      currentCount < prevCount * 0.7
    ) {
      console.warn(
        `[Runner] ${name} : volume anormal (${currentCount} vs ${prevCount} précédents, baisse > 30 %) -> repli sur cache précédent.`
      );
      results.set(name, prevMap);
      report.push({ name, statut: "repli-volume", count: prevCount });
      return;
    }

    results.set(name, currentMap);
    report.push({ name, statut: "ok", count: currentCount });
  });

  return { results, report };
}

export function dedupeAndSortServices(services) {
  const seen = new Map();

  for (const srv of services) {
    const key =
      (srv.idService && String(srv.idService).trim()) ||
      [
        srv.categorie || "",
        srv.codeInsee || "",
        slugify(srv.nom || ""),
        srv.codePostal || "",
      ].join("|");

    const existing = seen.get(key);
    if (!existing) {
      seen.set(key, srv);
    } else {
      const existingSources = Array.isArray(existing.sources) ? existing.sources : [];
      const incomingSources = Array.isArray(srv.sources) ? srv.sources : [];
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

      const preferred =
        incomingSources.length > existingSources.length ? srv : existing;

      seen.set(key, {
        ...existing,
        ...preferred,
        telephone: existing.telephone || srv.telephone || null,
        siteWeb: existing.siteWeb || srv.siteWeb || null,
        horaires:
          existing.horaires && existing.horaires.length > 0
            ? existing.horaires
            : srv.horaires,
        horairesTexte: existing.horairesTexte || srv.horairesTexte || null,
        sousType: existing.sousType || srv.sousType || null,
        sources: mergedSources,
      });
    }
  }

  return Array.from(seen.values()).sort((a, b) => {
    const prioA = PRIORITE_CATEGORIES[a.categorie] ?? 50;
    const prioB = PRIORITE_CATEGORIES[b.categorie] ?? 50;
    if (prioA !== prioB) return prioA - prioB;

    const typeCmp = String(a.type || "").localeCompare(String(b.type || ""), "fr");
    if (typeCmp !== 0) return typeCmp;

    return String(a.nom || "").localeCompare(String(b.nom || ""), "fr");
  });
}
