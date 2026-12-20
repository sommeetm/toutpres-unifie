import territoryConfig from "../../config/territoire.config.json";
import { MANUAL_SERVICES } from "./manual.services";
import type { CategoryId, CommuneRef, ServiceItem } from "./types";

interface DeptIndexEntry {
  insee: string;
  nom: string;
  codePostal: string;
  epciCode?: string;
  lat: number;
  lon: number;
}

interface DeptIndexPayload {
  updatedAt: string;
  communes: DeptIndexEntry[];
}

interface CommuneSnapshotPayload {
  insee: string;
  services: ServiceItem[];
}

interface ServicePublicAddressEntry {
  numero_voie?: string;
  complement1?: string;
  complement2?: string;
  code_postal?: string;
  nom_commune?: string;
}

interface ServicePublicPhoneEntry {
  valeur?: string;
}

const indexCache = new Map<string, DeptIndexEntry[]>();
const missingIndexCache = new Set<string>();
const communeCache = new Map<string, ServiceItem[]>();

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

function getPublicRoot(): string {
  const basePath = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/$/, "");
  const root = String(territoryConfig.paths.snapshotRoot || "").replace(/^public\//, "");
  return `${basePath}/${root}`;
}

function rememberCommune(cacheKey: string, services: ServiceItem[]) {
  const maxCache = territoryConfig.limits.maxCommuneCache;
  if (communeCache.size >= maxCache) {
    const firstKey = communeCache.keys().next().value;
    if (firstKey) communeCache.delete(firstKey);
  }
  communeCache.set(cacheKey, services);
}

function parseJsonArray<T>(raw: unknown): T[] | null {
  if (Array.isArray(raw)) return raw as T[];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? (parsed as T[]) : null;
  } catch {
    return null;
  }
}

function formatFallbackAddress(rawAddress: unknown): string {
  const entries = parseJsonArray<ServicePublicAddressEntry>(rawAddress);
  if (!entries || entries.length === 0) {
    return typeof rawAddress === "string" ? rawAddress.trim() : "";
  }
  const first = entries[0] || {};
  return [
    first.numero_voie,
    first.complement1,
    first.complement2,
    first.code_postal,
    first.nom_commune,
  ]
    .map((v) => String(v || "").trim())
    .filter(Boolean)
    .join(" ");
}

function formatFallbackPhone(rawPhone: unknown): string | null {
  const entries = parseJsonArray<ServicePublicPhoneEntry>(rawPhone);
  if (!entries || entries.length === 0) {
    return typeof rawPhone === "string" && !rawPhone.trim().startsWith("[")
      ? rawPhone.trim()
      : null;
  }
  const first = entries.find((entry) => entry && entry.valeur) || entries[0];
  const value = String(first?.valeur || "").trim();
  return value || null;
}

function inferCategoryFromServicePublic(nom: string, typeLabel?: string): CategoryId {
  const n = normalizeText(`${nom} ${typeLabel || ""}`);
  if (n.includes("decheter")) return "decheterie";
  if (n.includes("france services") || n.includes("msap")) return "service_public";
  if (n.includes("gendarmerie") || n.includes("commissariat") || n.includes("police")) {
    return "securite";
  }
  if (n.includes("poste") || n.includes("courrier")) return "poste";
  if (n.includes("office de tourisme") || n.includes("tourisme")) return "tourisme";
  if (n.includes("bibliotheque") || n.includes("mediatheque") || n.includes("conservatoire")) {
    return "culture";
  }
  if (n.includes("hopital") || n.includes("clinique") || n.includes("sante") || n.includes("ars")) {
    return "sante";
  }
  return "mairie";
}

async function loadDeptIndex(deptCode: string): Promise<DeptIndexEntry[]> {
  const key = deptCode.trim().toLowerCase();
  if (!key) return [];
  if (indexCache.has(key)) return indexCache.get(key)!;

  try {
    const url = `${getPublicRoot()}/${territoryConfig.paths.deptPrefix}${key}/${territoryConfig.paths.indexFile}`;
    const res = await fetch(url, {
      cache: missingIndexCache.has(key) ? "no-store" : "force-cache",
    });
    if (!res.ok) {
      missingIndexCache.add(key);
      return [];
    }
    missingIndexCache.delete(key);
    const data = (await res.json()) as DeptIndexPayload;
    const rows = Array.isArray(data?.communes) ? data.communes : [];
    indexCache.set(key, rows);
    return rows;
  } catch {
    return [];
  }
}

async function loadCommuneServices(deptCode: string, insee: string): Promise<ServiceItem[]> {
  const dept = deptCode.trim().toLowerCase();
  const code = insee.trim().toUpperCase();
  if (!dept || !code) return [];
  const cacheKey = `${dept}:${code}`;
  if (communeCache.has(cacheKey)) return communeCache.get(cacheKey)!;

  try {
    const url = `${getPublicRoot()}/${territoryConfig.paths.deptPrefix}${dept}/${territoryConfig.paths.communesDir}/${code}.json`;
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return [];
    const data = (await res.json()) as CommuneSnapshotPayload;
    const rows = Array.isArray(data?.services) ? data.services : [];
    if (rows.length > 0) {
      rememberCommune(cacheKey, rows);
    }
    return rows;
  } catch {
    return [];
  }
}

async function fetchFallbackServicePublicCommune(commune: CommuneRef): Promise<ServiceItem[]> {
  const inseeRe = new RegExp(territoryConfig.departments.inseePattern, "i");
  const code = commune.insee.trim().toUpperCase();
  if (!inseeRe.test(code)) return [];

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), territoryConfig.limits.fallbackTimeoutMs);
  try {
    const url =
      `${territoryConfig.endpoints.servicePublicRecords}?` +
      new URLSearchParams({
        where: `code_insee_commune="${code}"`,
        limit: String(territoryConfig.limits.fallbackServicePublicLimit),
      }).toString();
    const res = await fetch(url, { signal: ctrl.signal, cache: "no-store" });
    if (!res.ok) return [];
    const json = await res.json();
    const rows = Array.isArray(json?.results) ? json.results : [];
    return rows
      .map((r: Record<string, unknown>, i: number): ServiceItem | null => {
        const nom = String(r.nom || "").trim();
        if (!nom) return null;
        return {
          id: `live-sp-${String(r.id || i)}`,
          category: inferCategoryFromServicePublic(nom, String(r.pivot || "")),
          nom,
          adresse: formatFallbackAddress(r.adresse),
          commune: String(r.nom_commune || commune.nom),
          codeInsee: code,
          telephone: formatFallbackPhone(r.telephone),
          siteWeb: typeof r.site_internet === "string" ? r.site_internet : null,
          lat: typeof r.latitude === "number" ? r.latitude : null,
          lon: typeof r.longitude === "number" ? r.longitude : null,
          sourceLabel: territoryConfig.sources?.servicePublic?.label || "Service-Public",
        };
      })
      .filter((x: ServiceItem | null): x is ServiceItem => x !== null);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export async function getTerritoryServices(
  commune: CommuneRef,
  category: "ALL" | CategoryId,
  maxDistanceKm: number | null,
  epciInseeSet?: Set<string>
): Promise<{ items: ServiceItem[]; fromSnapshot: boolean }> {
  const dept = commune.departementCode;
  const ownServices = await loadCommuneServices(dept, commune.insee);

  let neighborServices: ServiceItem[] = [];
  if (typeof maxDistanceKm === "number" && maxDistanceKm > 0) {
    const index = await loadDeptIndex(dept);
    const neighborInsees = index
      .filter((c) => c.insee !== commune.insee)
      .map((c) => ({
        insee: c.insee,
        dist: distanceKm(commune.lat, commune.lon, c.lat, c.lon),
      }))
      .filter((c) => Number.isFinite(c.dist) && c.dist <= maxDistanceKm)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, territoryConfig.limits.maxNeighborCommunes)
      .map((c) => c.insee);

    const batches: ServiceItem[][] = [];
    let cursor = 0;
    async function worker() {
      while (cursor < neighborInsees.length) {
        const target = neighborInsees[cursor++];
        batches.push(await loadCommuneServices(dept, target));
      }
    }
    await Promise.all(
      Array.from(
        { length: Math.min(territoryConfig.limits.neighborConcurrency, neighborInsees.length) },
        () => worker()
      )
    );
    neighborServices = batches.flat();
  }

  const fromSnapshot = ownServices.length > 0 || neighborServices.length > 0;
  const fallbackServices = !fromSnapshot
    ? await fetchFallbackServicePublicCommune(commune)
    : [];

  const raw = [...MANUAL_SERVICES, ...ownServices, ...neighborServices, ...fallbackServices];
  const seen = new Set<string>();
  const out: ServiceItem[] = [];

  for (const item of raw) {
    if (category !== "ALL" && item.category !== category) continue;
    const key = [
      item.category,
      normalizeText(item.nom),
      item.codeInsee || "",
      normalizeText(item.adresse).slice(0, 28),
    ].join("|");
    if (!item.nom || seen.has(key)) continue;
    seen.add(key);

    const dist = distanceKm(commune.lat, commune.lon, item.lat, item.lon);
    const prioriteEpci =
      item.category === "decheterie" &&
      Boolean(
        (commune.epciCode && item.epciCode && commune.epciCode === item.epciCode) ||
          (item.codeInsee && epciInseeSet?.has(item.codeInsee))
      );

    out.push({
      ...item,
      distanceKm: Number.isFinite(dist) ? Math.round(dist * 10) / 10 : undefined,
      prioriteEpci,
    });
  }

  const filtered = out
    .filter((i) => {
      if (maxDistanceKm === null || i.isManual || i.codeInsee === commune.insee) return true;
      return typeof i.distanceKm === "number" && i.distanceKm <= maxDistanceKm;
    })
    .sort((a, b) => {
      if (a.isManual !== b.isManual) return a.isManual ? -1 : 1;
      if (a.prioriteEpci !== b.prioriteEpci) return a.prioriteEpci ? -1 : 1;
      const dA = a.distanceKm ?? 9999;
      const dB = b.distanceKm ?? 9999;
      if (Math.abs(dA - dB) > 0.05) return dA - dB;
      return a.nom.localeCompare(b.nom, "fr");
    });

  return { items: filtered, fromSnapshot };
}
