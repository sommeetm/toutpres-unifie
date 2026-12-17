import { supabase } from "@/lib/supabase";

export interface SectorDefinition {
  id: string;
  label: string;
  emoji: string;
}

export const SECTORS: SectorDefinition[] = [
  { id: "littoral", label: "Littoral & Baie de Somme", emoji: "🌊" },
  { id: "ponthieu", label: "Ponthieu & Abbevillois", emoji: "🌾" },
  { id: "amiens", label: "Amiens & Métropole", emoji: "🏛️" },
  { id: "val-de-somme", label: "Val de Somme & Coquelicots", emoji: " poppies".trim() === "poppies" ? "🌻" : "🌻" },
  { id: "haute-somme", label: "Haute-Somme & Est", emoji: "🏰" },
  { id: "sud-somme", label: "Sud Somme & Santerre", emoji: "🌳" },
];

const COMMUNE_SECTOR_FALLBACK: Record<string, string> = {
  abbeville: "ponthieu",
  albert: "val-de-somme",
  amiens: "amiens",
  berck: "littoral",
  bray: "val-de-somme",
  corbie: "val-de-somme",
  crecy: "ponthieu",
  doullens: "val-de-somme",
  fortmahon: "littoral",
  ham: "haute-somme",
  lecrotoy: "littoral",
  mers: "littoral",
  montdidier: "sud-somme",
  peronne: "haute-somme",
  roye: "sud-somme",
  rue: "ponthieu",
  saintvalery: "littoral",
};

function normalizeKey(value?: string | null): string {
  if (!value) return "";
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "");
}

export function createEmptySectorGroups<T>(): Record<string, T[]> {
  const groups: Record<string, T[]> = {};
  for (const sector of SECTORS) {
    groups[sector.id] = [];
  }
  return groups;
}

export function classifySector(
  communeName?: string | null,
  explicitSector?: string | null,
  dynamicMap?: Record<string, string>,
  address?: string | null
): string {
  if (explicitSector && SECTORS.some((s) => s.id === explicitSector)) {
    return explicitSector;
  }

  const key = normalizeKey(communeName);
  if (key && dynamicMap?.[key]) {
    const mapped = dynamicMap[key];
    if (SECTORS.some((s) => s.id === mapped)) return mapped;
  }
  if (key && COMMUNE_SECTOR_FALLBACK[key]) {
    return COMMUNE_SECTOR_FALLBACK[key];
  }

  const addrKey = normalizeKey(address);
  if (addrKey.includes("80100") || addrKey.includes("80230") || addrKey.includes("80550")) {
    return "littoral";
  }
  if (addrKey.includes("80000") || addrKey.includes("80080") || addrKey.includes("80480")) {
    return "amiens";
  }
  if (addrKey.includes("80200") || addrKey.includes("80300")) {
    return "haute-somme";
  }
  if (addrKey.includes("80500") || addrKey.includes("80700")) {
    return "sud-somme";
  }

  return SECTORS[2]?.id ?? "amiens";
}

export async function fetchDynamicCommuneSectorMap(): Promise<Record<string, string>> {
  const map: Record<string, string> = { ...COMMUNE_SECTOR_FALLBACK };
  if (!supabase) return map;

  try {
    const { data, error } = await supabase
      .from("communes")
      .select("name, sector")
      .not("sector", "is", null);

    if (error || !data) return map;

    for (const row of data as { name?: string | null; sector?: string | null }[]) {
      const k = normalizeKey(row.name);
      if (k && row.sector && SECTORS.some((s) => s.id === row.sector)) {
        map[k] = row.sector;
      }
    }
  } catch {
    // Garder le repli local si la colonne `sector` n'existe pas encore
  }

  return map;
}
