import { requireSupabase } from "@/lib/admin-notifications";

export interface ValidatedServiceSuggestion {
  id: string;
  dept: string;
  commune_insee: string;
  id_service: string;
  nom_service: string;
  categorie: string | null;
  telephone: string | null;
  telephones_secondaires: string | null;
  email: string | null;
  site_web: string | null;
  commentaire: string | null;
  updated_at: string;
  created_at: string;
}

export interface ServiceContactFields {
  id?: string;
  telephone?: string | null;
  telephonesSecondaires?: string[] | null;
  email?: string | null;
  siteWeb?: string | null;
  site_web?: string | null;
  noteModeration?: string | null;
  updatedFromSuggestion?: boolean;
}

function parseSecondaryPhones(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[,;\n|]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function normalizeUrl(raw: string | null | undefined): string | null {
  const trimmed = (raw || "").trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export async function fetchValidatedSuggestionsByDept(
  dept: string
): Promise> {
  const map = new Map<string, ValidatedServiceSuggestion>();
  const cleanDept = (dept || "").trim().toUpperCase();
  if (!cleanDept) return map;

  try {
    const client = requireSupabase();
    const { data, error } = await client
      .from("territoire_suggestions")
      .select(
        "id, dept, commune_insee, id_service, nom_service, categorie, telephone, telephones_secondaires, email, site_web, commentaire, updated_at, created_at"
      )
      .eq("dept", cleanDept)
      .eq("statut", "validee")
      .order("updated_at", { ascending: false });

    if (error || !Array.isArray(data)) return map;

    for (const row of data as ValidatedServiceSuggestion[]) {
      if (!row.id_service) continue;
      // Comme trié par updated_at DESC, on garde la validation la plus récente
      if (!map.has(row.id_service)) {
        map.set(row.id_service, row);
      }
    }
  } catch {
    // En cas d'erreur réseau/Supabase, on garde les données locales intactes
  }

  return map;
}

export function mergeServiceWithSuggestion<T extends ServiceContactFields>(
  service: T,
  suggestion?: ValidatedServiceSuggestion | null
): T & ServiceContactFields {
  if (!suggestion) return service;

  const mergedSecondary = suggestion.telephones_secondaires?.trim()
    ? parseSecondaryPhones(suggestion.telephones_secondaires)
    : service.telephonesSecondaires ?? [];

  const mergedSite =
    normalizeUrl(suggestion.site_web) ??
    normalizeUrl(service.siteWeb ?? service.site_web);

  const mergedEmail =
    suggestion.email?.trim() || service.email?.trim() || null;

  const mergedPhone =
    suggestion.telephone?.trim() || service.telephone?.trim() || null;

  return {
    ...service,
    telephone: mergedPhone,
    telephonesSecondaires: mergedSecondary,
    email: mergedEmail,
    siteWeb: mergedSite,
    site_web: mergedSite,
    noteModeration: suggestion.commentaire?.trim() || service.noteModeration || null,
    updatedFromSuggestion: true,
  };
}
