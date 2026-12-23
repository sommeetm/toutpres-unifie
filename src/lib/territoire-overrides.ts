import { supabase } from "@/lib/supabase";

export interface ValidatedServiceSuggestion {
  id: string;
  dept: string;
  commune_insee: string | null;
  id_service: string;
  nom_service: string;
  categorie: string | null;
  sous_type: string | null;
  telephone: string | null;
  telephones_secondaires: string | null;
  email: string | null;
  site_web: string | null;
  commentaire: string | null;
  statut?: string | null;
  updated_at: string;
  created_at: string;
}

export type ValidatedSuggestionsMap = Record<string, ValidatedServiceSuggestion>;

function normalizeOverrideKey(raw?: string | null): string {
  return String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function buildSuggestionLookupKeys(params: {
  idService?: string | null;
  canonicalKey?: string | null;
  nom?: string | null;
  communeInsee?: string | null;
}): string[] {
  const keys: string[] = [];
  const idService = (params.idService || "").trim();
  const canonicalKey = (params.canonicalKey || "").trim();
  const normNom = normalizeOverrideKey(params.nom);
  const insee = (params.communeInsee || "").trim();

  if (idService) keys.push(`id:${idService}`);
  if (canonicalKey) keys.push(`key:${canonicalKey}`);
  if (normNom && insee) keys.push(`nom:${normNom}|${insee}`);
  if (normNom) keys.push(`nom:${normNom}`);

  return keys;
}

export async function fetchValidatedSuggestionsByDept(
  dept: string
): Promise<ValidatedSuggestionsMap> {
  const overrides: ValidatedSuggestionsMap = {};
  const cleanDept = (dept || "").trim().toUpperCase();
  if (!cleanDept || !supabase) return overrides;

  const { data, error } = await supabase
    .from("territoire_suggestions")
    .select(
      "id, dept, commune_insee, id_service, nom_service, categorie, sous_type, telephone, telephones_secondaires, email, site_web, commentaire, statut, updated_at, created_at"
    )
    .eq("dept", cleanDept)
    .eq("statut", "validee")
    .order("updated_at", { ascending: false });

  if (error || !Array.isArray(data)) {
    return overrides;
  }

  const rows = data as ValidatedServiceSuggestion[];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const keys = buildSuggestionLookupKeys({
      idService: row.id_service,
      nom: row.nom_service,
      communeInsee: row.commune_insee,
    });

    for (let j = 0; j < keys.length; j += 1) {
      const key = keys[j];
      if (!overrides[key]) {
        overrides[key] = row;
      }
    }
  }

  return overrides;
}

export function parseSecondaryPhonesList(raw?: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(/[,;\n|]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}
