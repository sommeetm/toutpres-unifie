import { supabase } from "@/lib/supabase";

export interface ValidatedServiceSuggestion {
  id: string;
  dept: string;
  commune_insee: string | null;
  id_service: string;
  siret?: string | null;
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

function normalizeSiret(raw?: string | null): string {
  const digits = String(raw || "").replace(/\D/g, "");
  return digits.length === 14 ? digits : "";
}

export function buildSuggestionLookupKeys(params: {
  idService?: string | null;
  siret?: string | null;
  canonicalKey?: string | null;
  categorie?: string | null;
  nom?: string | null;
  communeInsee?: string | null;
}): string[] {
  const keys: string[] = [];
  const idService = (params.idService || "").trim();
  const explicitSiret = normalizeSiret(params.siret);
  const idSiret = idService.startsWith("siret:")
    ? normalizeSiret(idService.slice(6))
    : "";
  const siret = explicitSiret || idSiret;
  const canonicalKey = (params.canonicalKey || "").trim();
  const normCat = normalizeOverrideKey(params.categorie);
  const normNom = normalizeOverrideKey(params.nom);
  const insee = (params.communeInsee || "").trim();

  // 1. Identifiant exact
  if (idService) keys.push(`id:${idService}`);
  // 2. SIRET normalisé (14 chiffres)
  if (siret) keys.push(`siret:${siret}`);
  // 3. Clé canonique explicite ou reconstruite (categorie|insee|nom)
  if (canonicalKey) {
    keys.push(`key:${canonicalKey}`);
  } else if (normCat && insee && normNom) {
    keys.push(`key:canon:${normCat}|${insee}|${normNom}`);
  }
  // 4. Nom + commune INSEE (pas de repli sur le nom seul pour éviter les collisions inter-communes)
  if (normNom && insee) keys.push(`nom:${normNom}|${insee}`);

  return keys;
}

export async function fetchValidatedSuggestionsByDept(
  dept: string
): Promise<ValidatedSuggestionsMap> {
  const overrides: ValidatedSuggestionsMap = {};
  const ambiguousKeys = new Set<string>();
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
      siret: row.siret,
      categorie: row.categorie,
      nom: row.nom_service,
      communeInsee: row.commune_insee,
    });

    for (let j = 0; j < keys.length; j += 1) {
      const key = keys[j];
      const isFallbackKey = key.startsWith("nom:");

      if (!overrides[key] && !ambiguousKeys.has(key)) {
        overrides[key] = row;
      } else if (
        isFallbackKey &&
        overrides[key] &&
        overrides[key].id !== row.id &&
        overrides[key].id_service !== row.id_service
      ) {
        // Deux suggestions distinctes partagent le même nom+INSEE : on neutralise la clé ambiguë
        delete overrides[key];
        ambiguousKeys.add(key);
        console.warn(
          `[Overrides] Clé ambiguë ignorée (${key}) pour dept=${cleanDept}.`
        );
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
