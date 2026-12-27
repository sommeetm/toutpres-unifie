import { collectServicePublic } from "./service-public.mjs";

function formatErrorMessage(err) {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === "object" && "message" in err && err.message) {
    return String(err.message);
  }
  return String(err ?? "erreur inconnue");
}

// Délègue vers le collecteur unifié Service-Public & France Services (réutilise le cache départemental)
export async function collectFranceServices(deptCode, communesBase) {
  const filtered = new Map();

  try {
    const fullMap = await collectServicePublic(deptCode, communesBase);
    if (!(fullMap instanceof Map)) {
      return filtered;
    }

    for (const [insee, list] of fullMap.entries()) {
      if (!Array.isArray(list) || list.length === 0) continue;
      const fsOnly = list.filter(
        (item) =>
          item?.type === "france_services" ||
          item?.type === "france_services_itinerant"
      );
      if (fsOnly.length > 0) {
        const normalizedInsee = String(insee || "").trim().toUpperCase();
        filtered.set(
          normalizedInsee,
          fsOnly.map((item) => ({ ...item, collecteur: "france-services" }))
        );
      }
    }
  } catch (err) {
    console.warn(
      `[france-services] Délégation Service-Public en échec (${deptCode}) : ${formatErrorMessage(err)}`
    );
  }

  return filtered;
}
