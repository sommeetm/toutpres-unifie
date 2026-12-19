/**
 * scripts/territoire/merge-mairies-proximite.mjs
 *
 * Pont OPT-IN : fusionne un fichier mairies-proximite-hdf.json (issu d'un artefact
 * ou d'une revue validée) dans les JSON communaux existants sans toucher au
 * pipeline principal si le fichier n'est pas explicitement passé.
 *
 * Usage :
 *   MAIRIES_PROX_FILE=artifacts-out/mairies-proximite/mairies-proximite-hdf.json \
 *   node scripts/territoire/merge-mairies-proximite.mjs --dept 80 --dry-run
 */
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import path from "node:path";

const proxFile = process.env.MAIRIES_PROX_FILE;
const dryRun = process.argv.includes("--dry-run");
const deptIdx = process.argv.indexOf("--dept");
const dept = deptIdx !== -1 ? process.argv[deptIdx + 1] : process.env.TERRITOIRE_DEPT || "80";

if (!proxFile) {
  console.log("[merge-mairies-proximite] Aucun MAIRIES_PROX_FILE fourni : rien modifié.");
  process.exit(0);
}

function normKey(s) {
  return String(s ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

async function writeJsonAtomic(filePath, data) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  await rename(tmp, filePath);
}

async function main() {
  const rawProx = JSON.parse(await readFile(proxFile, "utf8"));
  const proxItems = Array.isArray(rawProx?.items) ? rawProx.items : [];
  const byInsee = new Map();

  for (const it of proxItems) {
    const insee = String(it?.communeInsee ?? it?.implantationCommuneInsee ?? "").trim();
    if (!insee.startsWith(dept)) continue;
    const list = byInsee.get(insee) ?? [];
    list.push(it);
    byInsee.set(insee, list);
  }

  const baseDir = path.join(process.cwd(), "public", "data", `dept-${dept.toLowerCase()}`, "communes");
  let updatedCommunes = 0;
  let addedServices = 0;

  for (const [insee, candidates] of byInsee.entries()) {
    const communePath = path.join(baseDir, `${insee}.json`);
    let payload;
    try {
      payload = JSON.parse(await readFile(communePath, "utf8"));
    } catch {
      continue;
    }

    const services = Array.isArray(payload.services) ? [...payload.services] : [];
    const existingIds = new Set(services.map((s) => s.idService || s.id).filter(Boolean));
    const existingNames = new Set(services.map((s) => normKey(s.nom)).filter(Boolean));

    let changed = false;
    for (const c of candidates) {
      const id = c.idService || c.id;
      const nameKey = normKey(c.nom);
      if ((id && existingIds.has(id)) || (nameKey && existingNames.has(nameKey))) continue;

      services.push({
        idService: id,
        categorie: c.categorie || "Mairie & démarches",
        type: c.type || "Mairie",
        sousType: c.sousType,
        nom: c.nom,
        adresse: c.adresse,
        implantationCommuneInsee: insee,
        implantationCommuneNom: payload.nom,
        perimetreDesserte: c.perimetre ?? null,
        telephone: c.telephone ?? null,
        siteWeb: c.siteWeb ?? null,
        horairesTexte: c.horaires ?? null,
        collecteur: "mairies-proximite-annuaire",
        latitude: c.latitude ?? c.coordonnees?.lat ?? null,
        longitude: c.longitude ?? c.coordonnees?.lon ?? null,
        sources: Array.isArray(c.sources) ? c.sources : [],
      });
      if (id) existingIds.add(id);
      if (nameKey) existingNames.add(nameKey);
      changed = true;
      addedServices += 1;
    }

    if (changed) {
      updatedCommunes += 1;
      if (!dryRun) {
        await writeJsonAtomic(communePath, { ...payload, services });
      }
    }
  }

  console.log(
    `[merge-mairies-proximite] dept=${dept} dryRun=${dryRun} communes=${updatedCommunes} ajouts=${addedServices}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
