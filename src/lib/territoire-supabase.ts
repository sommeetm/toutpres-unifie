import { supabase } from "@/lib/supabase";

export interface TerritoireServiceRow {
  id: string;
  departement_code: string;
  commune_insee: string | null;
  commune_nom: string;
  code_postal: string | null;
  categorie: string;
  sous_type: string | null;
  nom: string;
  adresse: string | null;
  perimetre_desserte: string | null;
  telephone: string | null;
  site_web: string | null;
  horaires_texte: string | null;
  description: string;
  latitude: number | null;
  longitude: number | null;
}

export async function fetchPublishedServices(params: {
  departementCode?: string;
  communeInsee?: string;
}) {
  if (!supabase) return [];

  let query = supabase
    .from("territoire_services")
    .select(
      "id, departement_code, commune_insee, commune_nom, code_postal, categorie, sous_type, nom, adresse, perimetre_desserte, telephone, site_web, horaires_texte, description, latitude, longitude"
    )
    .eq("status", "published")
    .order("nom", { ascending: true });

  if (params.communeInsee) {
    query = query.eq("commune_insee", params.communeInsee);
  } else if (params.departementCode) {
    query = query.eq("departement_code", params.departementCode);
  }

  const { data, error } = await query;
  if (error || !Array.isArray(data)) return [];

  return (data as TerritoireServiceRow[]).map((row) => ({
    id: `sb-${row.id}`,
    idService: `sb-${row.id}`,
    categorie: row.categorie,
    categorieAffichage: row.categorie,
    type: "communautaire",
    sousType: row.sous_type || row.categorie,
    nom: row.nom,
    commune: row.commune_nom,
    codeInsee: row.commune_insee,
    codePostal: row.code_postal,
    adresse: row.adresse || `${row.code_postal || ""} ${row.commune_nom}`.trim(),
    perimetreDesserte: row.perimetre_desserte,
    telephone: row.telephone,
    siteWeb: row.site_web,
    horairesTexte: row.horaires_texte,
    description: row.description,
    latitude: row.latitude,
    longitude: row.longitude,
    communeStrict: true,
    distanceKm: 0,
    statutVerification: "confirme",
    source: { type: "supabase", url: null },
  }));
}
