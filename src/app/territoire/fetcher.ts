import { API_SOURCES_LIBRARY } from "./sources.library";
import { MANUAL_SERVICES } from "./manual.services";
import type {
  ApiSourceConfig,
  CategoryId,
  CommuneRef,
  ServiceItem,
} from "./types";

export function distanceKm(
  lat1: number,
  lon1: number,
  lat2?: number | null,
  lon2?: number | null
): number {
  if (typeof lat2 !== "number" || typeof lon2 !== "number") {
    return Number.POSITIVE_INFINITY;
  }
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function normalizeText(s: string): string {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 12000
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function runServicePublic(
  src: ApiSourceConfig,
  commune: CommuneRef
): Promise<ServiceItem[]> {
  const filter = String(src.params.whereFilter || "");
  const where = `startswith(code_insee_commune, "${commune.departementCode}")${
    filter ? ` AND (${filter})` : ""
  }`;
  const url =
    "https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?" +
    new URLSearchParams({ where, limit: "80" }).toString();

  const res = await fetchWithTimeout(url, { cache: "no-store" });
  if (!res.ok) return [];
  const json = await res.json();
  const rows = Array.isArray(json?.results) ? json.results : [];

  return rows.map((r: Record<string, unknown>, i: number) => {
    const nom = String(r.nom || "").trim();
    const lat = typeof r.latitude === "number" ? r.latitude : null;
    const lon = typeof r.longitude === "number" ? r.longitude : null;
    const insee = String(r.code_insee_commune || "").match(/\d{5}/)?.[0];
    return {
      id: `${src.id}-${String(r.id || i)}`,
      category: src.category,
      nom,
      adresse: typeof r.adresse === "string" ? r.adresse : "",
      commune: String(r.nom_commune || commune.nom),
      codeInsee: insee,
      telephone: typeof r.telephone === "string" ? r.telephone : null,
      siteWeb: typeof r.site_internet === "string" ? r.site_internet : null,
      lat,
      lon,
      sourceLabel: src.label,
    };
  });
}

async function runOverpass(
  src: ApiSourceConfig,
  commune: CommuneRef,
  radiusKm: number
): Promise<ServiceItem[]> {
  const selectors = (src.params.selectors as string[]) || [];
  if (selectors.length === 0) return [];
  const around = Math.round(Math.min(Math.max(radiusKm, 5), 35) * 1000);
  const query = `[out:json][timeout:20];(${selectors
    .map((s) => `${s}(around:${around},${commune.lat},${commune.lon});`)
    .join("")});out center tags;`;

  const res = await fetchWithTimeout(
    "https://overpass-api.de/api/interpreter",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `data=${encodeURIComponent(query)}`,
    },
    18000
  );
  if (!res.ok) return [];
  const json = await res.json();
  const els = Array.isArray(json?.elements) ? json.elements : [];

  return els
    .map(
      (el: {
        type: string;
        id: number;
        lat?: number;
        lon?: number;
        center?: { lat: number; lon: number };
        tags?: Record<string, string>;
      }) => {
        const t = el.tags || {};
        const nom = (t.name || t.official_name || "").trim();
        if (!nom) return null;
        const lat = el.lat ?? el.center?.lat ?? null;
        const lon = el.lon ?? el.center?.lon ?? null;
        const addr = [
          t["addr:housenumber"],
          t["addr:street"],
          t["addr:postcode"],
          t["addr:city"],
        ]
          .filter(Boolean)
          .join(" ");
        return {
          id: `${src.id}-${el.type}-${el.id}`,
          category: src.category,
          sousType:
            t["healthcare:speciality"] ||
            t.healthcare ||
            t.tourism ||
            t.amenity,
          nom,
          adresse: addr,
          commune: t["addr:city"] || commune.nom,
          telephone: t.phone || t["contact:phone"] || null,
          siteWeb: t.website || t["contact:website"] || null,
          horairesTexte: t.opening_hours || null,
          lat,
          lon,
          sourceLabel: src.label,
          sourceUrl: `https://www.openstreetmap.org/${el.type}/${el.id}`,
        };
      }
    )
    .filter(Boolean) as ServiceItem[];
}

async function runSirene(
  src: ApiSourceConfig,
  commune: CommuneRef
): Promise<ServiceItem[]> {
  const nafs = (src.params.nafs as string[]) || [];
  if (!commune.codePostal || nafs.length === 0) return [];

  const batches = await Promise.all(
    nafs.map(async (naf) => {
      try {
        const url =
          "https://recherche-entreprises.api.gouv.fr/search?" +
          new URLSearchParams({
            activite_principale: naf,
            code_postal: commune.codePostal,
            etat_administratif: "A",
            per_page: "25",
          }).toString();
        const res = await fetchWithTimeout(url, { cache: "no-store" });
        if (!res.ok) return [];
        const json = await res.json();
        const results = Array.isArray(json?.results) ? json.results : [];
        const rows: ServiceItem[] = [];
        for (const ent of results) {
          const etab = ent.siege;
          if (!etab) continue;
          const lat = Number(etab.latitude);
          const lon = Number(etab.longitude);
          rows.push({
            id: `${src.id}-${etab.siret || ent.siren}`,
            category: src.category,
            sousType: `NAF ${naf}`,
            nom: String(
              ent.nom_complet || ent.nom_raison_sociale || ""
            ).trim(),
            adresse: String(etab.adresse || "").trim(),
            commune: String(etab.libelle_commune || commune.nom),
            codeInsee: String(etab.commune || ""),
            lat: Number.isFinite(lat) ? lat : null,
            lon: Number.isFinite(lon) ? lon : null,
            sourceLabel: src.label,
            sourceUrl: etab.siret
              ? `https://annuaire-entreprises.data.gouv.fr/etablissement/${etab.siret}`
              : undefined,
          });
        }
        return rows;
      } catch {
        return [];
      }
    })
  );

  return batches.flat();
}

export async function fetchServicesByCategory(
  commune: CommuneRef,
  category: "ALL" | CategoryId,
  radiusKm = 15,
  epciInseeSet?: Set<string>
): Promise<ServiceItem[]> {
  const activeSources = API_SOURCES_LIBRARY.filter(
    (s) => s.enabled && (category === "ALL" || s.category === category)
  );

  const manual = MANUAL_SERVICES.filter(
    (m) => category === "ALL" || m.category === category
  );

  const apiBatches = await Promise.all(
    activeSources.map(async (src) => {
      try {
        if (src.adapter === "service_public") {
          return await runServicePublic(src, commune);
        }
        if (src.adapter === "overpass") {
          return await runOverpass(src, commune, radiusKm);
        }
        if (src.adapter === "sirene") {
          return await runSirene(src, commune);
        }
      } catch {
        return [];
      }
      return [];
    })
  );

  const seen = new Set<string>();
  const merged: ServiceItem[] = [];

  for (const item of [...manual, ...apiBatches.flat()]) {
    if (!item.nom) continue;
    const key = [
      item.category,
      normalizeText(item.nom),
      item.codeInsee || "",
      normalizeText(item.adresse).slice(0, 28),
    ].join("|");
    if (seen.has(key)) continue;
    seen.add(key);

    const dist = distanceKm(commune.lat, commune.lon, item.lat, item.lon);
    const sameEpci =
      item.category === "decheterie" &&
      Boolean(
        (commune.epciCode &&
          item.epciCode &&
          commune.epciCode === item.epciCode) ||
          (item.codeInsee && epciInseeSet?.has(item.codeInsee))
      );

    merged.push({
      ...item,
      distanceKm: Number.isFinite(dist) ? Math.round(dist * 10) / 10 : undefined,
      prioriteEpci: sameEpci,
    });
  }

  return merged
    .filter(
      (i) =>
        i.isManual ||
        i.distanceKm === undefined ||
        i.distanceKm <= radiusKm ||
        i.codeInsee === commune.insee
    )
    .sort((a, b) => {
      if (a.isManual !== b.isManual) return a.isManual ? -1 : 1;
      if (a.prioriteEpci !== b.prioriteEpci) return a.prioriteEpci ? -1 : 1;
      const dA = a.distanceKm ?? 9999;
      const dB = b.distanceKm ?? 9999;
      if (dA !== dB) return dA - dB;
      return a.nom.localeCompare(b.nom, "fr");
    });
}
