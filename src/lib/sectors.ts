import { supabase } from "@/lib/supabase";

export interface SectorDefinition {
  id: string;
  label: string;
  emoji: string;
}

const DEFAULT_EMOJIS = ["📍", "🌿", "🌊", "🏛️", "✨", "🧭"];

export function normalizeKey(value?: string | null): string {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export function slugifySector(label: string): string {
  return (
    normalizeKey(label)
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "autres"
  );
}

export function buildSectorsFromTerritories(
  territories: string[]
): SectorDefinition[] {
  const unique = Array.from(
    new Set(territories.map((t) => t.trim()).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b, "fr"));

  return unique.map((label, idx) => ({
    id: slugifySector(label),
    label,
    emoji: DEFAULT_EMOJIS[idx % DEFAULT_EMOJIS.length],
  }));
}

export async function fetchDynamicCommuneSectorMap(): Promise<{
  sectors: SectorDefinition[];
  communeToSector: Record<string, string>;
}> {
  if (!supabase) {
    return { sectors: [], communeToSector: {} };
  }

  try {
    const { data, error } = await supabase
      .from("communes")
      .select("name, territoire")
      .limit(2000);

    if (error || !Array.isArray(data)) {
      return { sectors: [], communeToSector: {} };
    }

    const rows = data as Array<{ name?: string; territoire?: string | null }>;
    const territories = rows
      .map((r) => (r.territoire || "").trim())
      .filter(Boolean);

    const sectors = buildSectorsFromTerritories(territories);
    const communeToSector: Record<string, string> = {};

    for (const row of rows) {
      const cKey = normalizeKey(row.name);
      const tLabel = (row.territoire || "").trim();
      if (cKey && tLabel) {
        communeToSector[cKey] = slugifySector(tLabel);
      }
    }

    return { sectors, communeToSector };
  } catch {
    return { sectors: [], communeToSector: {} };
  }
}

export function classifySector(
  communeName: string | null | undefined,
  communeToSector: Record<string, string>
): string {
  const key = normalizeKey(communeName);
  if (key && communeToSector[key]) {
    return communeToSector[key];
  }
  return "autres";
}
