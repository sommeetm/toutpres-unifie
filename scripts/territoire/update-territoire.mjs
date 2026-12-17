import fs from "node:fs/promises";
import path from "node:path";

const GEO_BASE = "https://geo.api.gouv.fr";
const ANNUAIRE_API =
  "https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records";

function cleanText(v) {
  return String(v ?? "").replace(/\s+/g, " ").trim();
}

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": "toutpres-unifie-territoire/1.0" },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} sur ${url}`);
  }
  return res.json();
}

async function writeJsonAtomic(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2) + "\n", "utf-8");
  await fs.rename(tmpPath, filePath);
}

async function resolveTargetDepartments(args) {
  const cleaned = args
    .flatMap((a) => String(a).split(","))
    .map((a) => cleanText(a))
    .filter(Boolean);

  if (cleaned.length === 0) {
    throw new Error(
      "Indiquez au moins un code département (ex: 80, 62 59) ou 'all'."
    );
  }

  if (cleaned.some((a) => a.toLowerCase() === "all")) {
    const list = await fetchJson(`${GEO_BASE}/departements?fields=code,nom`);
    if (!Array.isArray(list) || list.length === 0) {
      throw new Error("Impossible de récupérer la liste des départements.");
    }
    return list.map((d) => cleanText(d.code)).filter(Boolean);
  }

  return Array.from(new Set(cleaned));
}

function mapAnnuaireRecordToService(rec, fallbackCommune) {
  const nom = cleanText(rec.nom || rec.titre || "");
  if (!nom) return null;

  let adresse = "";
  if (Array.isArray(rec.adresse) && rec.adresse.length > 0) {
    const a = rec.adresse[0];
    adresse = [
      a.numero_voie,
      a.type_voie,
      a.nom_voie,
      a.code_postal,
      a.nom_commune,
    ]
      .map(cleanText)
      .filter(Boolean)
      .join(" ");
  } else if (typeof rec.adresse === "string") {
    adresse = cleanText(rec.adresse);
  }

  let telephone = null;
  if (Array.isArray(rec.telephone) && rec.telephone.length > 0) {
    telephone =
      cleanText(rec.telephone[0]?.valeur || rec.telephone[0] || "") || null;
  } else if (typeof rec.telephone === "string" && rec.telephone.trim()) {
    telephone = cleanText(rec.telephone);
  }

  let siteWeb = null;
  if (Array.isArray(rec.site_internet) && rec.site_internet.length > 0) {
    siteWeb =
      cleanText(rec.site_internet[0]?.valeur || rec.site_internet[0] || "") ||
      null;
  } else if (
    typeof rec.site_internet === "string" &&
    rec.site_internet.trim()
  ) {
    siteWeb = cleanText(rec.site_internet);
  }

  let horairesTexte = null;
  if (
    typeof rec.plages_ouverture === "string" &&
    rec.plages_ouverture.trim()
  ) {
    horairesTexte = cleanText(rec.plages_ouverture);
  } else if (
    Array.isArray(rec.plages_ouverture) &&
    rec.plages_ouverture.length > 0
  ) {
    horairesTexte = rec.plages_ouverture
      .map((p) => {
        if (typeof p === "string") return cleanText(p);
        const debut = cleanText(p?.nom_jour_debut || p?.jour_debut || "");
        const fin = cleanText(p?.nom_jour_fin || p?.jour_fin || "");
        const h1 = cleanText(
          p?.valeur_heure_debut_1 || p?.heure_debut_1 || ""
        );
        const f1 = cleanText(p?.valeur_heure_fin_1 || p?.heure_fin_1 || "");
        const jours = fin && fin !== debut ? `${debut}–${fin}` : debut;
        const heures = h1 && f1 ? `${h1}–${f1}` : "";
        return [jours, heures].filter(Boolean).join(" : ");
      })
      .filter(Boolean)
      .join(" · ");
  }

  const pivotList = Array.isArray(rec.pivot) ? rec.pivot : [];
  const pivotStr = pivotList
    .map((p) => JSON.stringify(p).toLowerCase())
    .join(" ");
  const lowerNom = nom.toLowerCase();

  let categorie = "Service public & France Services";
  if (lowerNom.includes("mairie") || pivotStr.includes("mairie")) {
    categorie = "Mairie & démarches";
  } else if (
    lowerNom.includes("gendarmerie") ||
    lowerNom.includes("commissariat") ||
    lowerNom.includes("police")
  ) {
    categorie = "Police & Gendarmerie";
  } else if (lowerNom.includes("poste") || pivotStr.includes("poste")) {
    categorie = "La Poste";
  } else if (
    lowerNom.includes("france services") ||
    pivotStr.includes("france_services")
  ) {
    categorie = "Service public & France Services";
  }

  const lat =
    typeof rec.latitude === "number"
      ? rec.latitude
      : typeof rec.geolocalisation?.lat === "number"
        ? rec.geolocalisation.lat
        : fallbackCommune.lat;
  const lon =
    typeof rec.longitude === "number"
      ? rec.longitude
      : typeof rec.geolocalisation?.lon === "number"
        ? rec.geolocalisation.lon
        : fallbackCommune.lon;

  return {
    idService: cleanText(rec.id || rec.pivot?.[0]?.id || "") || undefined,
    categorie,
    sousType: categorie,
    nom,
    adresse,
    implantationCommuneInsee: fallbackCommune.code,
    implantationCommuneNom: fallbackCommune.nom,
    telephone,
    siteWeb,
    horairesTexte,
    latitude: lat,
    longitude: lon,
    source: "Annuaire de l'administration",
  };
}

async function fetchDeptServicesFromAnnuaire(deptCode, communesMap) {
  const byInsee = new Map();
  for (const code of communesMap.keys()) {
    byInsee.set(code, []);
  }

  const allInsee = Array.from(communesMap.keys());
  const chunkSize = 40;
  const limit = 100;
  let totalFetched = 0;

  for (let i = 0; i < allInsee.length; i += chunkSize) {
    const chunk = allInsee.slice(i, i + chunkSize);
    const inList = chunk.map((c) => `"${c}"`).join(",");
    const whereClause = encodeURIComponent(
      `code_insee_commune in (${inList})`
    );

    let offset = 0;
    while (offset <= 1000) {
      const url = `${ANNUAIRE_API}?where=${whereClause}&limit=${limit}&offset=${offset}`;
      try {
        const payload = await fetchJson(url);
        const records = Array.isArray(payload?.results) ? payload.results : [];
        if (records.length === 0) break;

        for (const rec of records) {
          const rawInsee = rec.code_insee_commune;
          const insee = cleanText(
            Array.isArray(rawInsee) ? rawInsee[0] : rawInsee || ""
          );
          const commune = communesMap.get(insee);
          if (!commune) continue;
          const srv = mapAnnuaireRecordToService(rec, commune);
          if (srv) {
            byInsee.get(insee).push(srv);
            totalFetched += 1;
          }
        }

        if (records.length < limit) break;
        offset += limit;
      } catch (err) {
        console.warn(
          `  Avertissement annuaire (${deptCode}, lot ${
            Math.floor(i / chunkSize) + 1
          }, offset ${offset}) :`,
          err instanceof Error ? err.message : err
        );
        break;
      }
    }
  }

  console.log(
    `  ${totalFetched} fiches annuaire récupérées pour le ${deptCode}.`
  );
  return byInsee;
}

async function processDepartment(deptCode) {
  const outDir = path.join(
    process.cwd(),
    "public",
    "data",
    `dept-${deptCode.toLowerCase()}`
  );
  const communesDir = path.join(outDir, "communes");

  const [deptInfo, rawCommunes] = await Promise.all([
    fetchJson(
      `${GEO_BASE}/departements/${encodeURIComponent(deptCode)}?fields=code,nom`
    ),
    fetchJson(
      `${GEO_BASE}/departements/${encodeURIComponent(
        deptCode
      )}/communes?fields=code,nom,codesPostaux,population,centre,codeEpci,epci&format=json`
    ),
  ]);

  const communesBase = (Array.isArray(rawCommunes) ? rawCommunes : []).map(
    (c) => ({
      code: cleanText(c.code),
      nom: cleanText(c.nom),
      codePostal: Array.isArray(c.codesPostaux)
        ? c.codesPostaux[0] || ""
        : "",
      codesPostaux: Array.isArray(c.codesPostaux) ? c.codesPostaux : [],
      epciCode: cleanText(c.codeEpci || c.epci?.code || "") || null,
      epciNom: cleanText(c.epci?.nom || "") || null,
      population: typeof c.population === "number" ? c.population : 0,
      lat:
        typeof c.centre?.coordinates?.[1] === "number"
          ? c.centre.coordinates[1]
          : 0,
      lon:
        typeof c.centre?.coordinates?.[0] === "number"
          ? c.centre.coordinates[0]
          : 0,
    })
  );

  const communesMap = new Map(communesBase.map((c) => [c.code, c]));
  const servicesByInsee = await fetchDeptServicesFromAnnuaire(
    deptCode,
    communesMap
  );

  await fs.mkdir(communesDir, { recursive: true });

  const communesIndex = [];
  let totalServices = 0;

  for (const c of communesBase) {
    const services = servicesByInsee.get(c.code) || [];
    totalServices += services.length;

    await writeJsonAtomic(path.join(communesDir, `${c.code}.json`), {
      insee: c.code,
      nom: c.nom,
      codePostal: c.codePostal,
      departementCode: deptInfo?.code || deptCode,
      departementNom: deptInfo?.nom || `Département ${deptCode}`,
      epciCode: c.epciCode,
      epciNom: c.epciNom,
      lat: c.lat,
      lon: c.lon,
      services,
    });

    communesIndex.push({
      id: c.code,
      insee: c.code,
      nom: c.nom,
      codePostal: c.codePostal,
      epciCode: c.epciCode || undefined,
      epciNom: c.epciNom || undefined,
      population: c.population,
      lat: c.lat,
      lon: c.lon,
      servicesCount: services.length,
    });
  }

  communesIndex.sort((a, b) => a.nom.localeCompare(b.nom, "fr"));

  await writeJsonAtomic(path.join(outDir, "index.json"), {
    updatedAt: new Date().toISOString(),
    departement: {
      code: deptInfo?.code || deptCode,
      nom: deptInfo?.nom || `Département ${deptCode}`,
      totalCommunes: communesIndex.length,
      totalServices,
    },
    communes: communesIndex,
  });

  console.log(
    `Département ${deptCode} terminé : ${communesIndex.length} communes, ${totalServices} services.`
  );
}

async function main() {
  const departments = await resolveTargetDepartments(process.argv.slice(2));
  for (const deptCode of departments) {
    await processDepartment(deptCode);
  }
}

main().catch((err) => {
  console.error("Erreur fatale :", err);
  process.exit(1);
});
