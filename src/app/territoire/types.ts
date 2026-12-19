export type CategoryId =
  | "sante"
  | "mairie"
  | "decheterie"
  | "service_public"
  | "securite"
  | "poste"
  | "tourisme"
  | "culture";

export interface CommuneRef {
  insee: string;
  nom: string;
  codePostal: string;
  departementCode: string;
  epciCode?: string;
  epciNom?: string;
  lat: number;
  lon: number;
}

export interface ServiceItem {
  id: string;
  category: CategoryId;
  sousType?: string;
  nom: string;
  adresse: string;
  commune: string;
  codeInsee?: string;
  epciCode?: string;
  telephone?: string | null;
  siteWeb?: string | null;
  horairesTexte?: string | null;
  lat?: number | null;
  lon?: number | null;
  sourceLabel: string;
  sourceUrl?: string;
  distanceKm?: number;
  prioriteEpci?: boolean;
  isManual?: boolean;
}

export type SourceAdapter = "service_public" | "sirene" | "overpass";

export interface ApiSourceConfig {
  id: string;
  category: CategoryId;
  label: string;
  enabled: boolean;
  adapter: SourceAdapter;
  params: Record<string, unknown>;
}
