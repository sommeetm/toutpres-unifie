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
  prioriteEpci?: boolean; // Utilisé pour mettre en avant les déchèteries de l'EPCI
}

export interface ApiSourceConfig {
  id: string;
  category: CategoryId;
  label: string;
  enabled: boolean;
  /** Type de connecteur supporté par fetcher.ts */
  adapter: "service_public" | "sirene" | "overpass" | "geodata";
  /** Paramètres propres à l'adapter (librement modifiables) */
  params: Record<string, unknown>;
}
