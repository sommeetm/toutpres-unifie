import { collectServicePublic } from "./service-public.mjs";

// Délègue vers le collecteur unifié Service-Public & France Services (réutilise le cache départemental)
export async function collectFranceServices(deptCode, communesBase) {
  const fullMap = await collectServicePublic(deptCode, communesBase);
  const filtered = new Map();

  for (const [insee, list] of fullMap.entries()) {
    const fsOnly = (list || []).filter(
      (item) =>
        item?.type === "france_services" ||
        item?.type === "france_services_itinerant"
    );
    if (fsOnly.length > 0) {
      filtered.set(
        insee,
        fsOnly.map((item) => ({ ...item, collecteur: "france-services" }))
      );
    }
  }

  return filtered;
}
