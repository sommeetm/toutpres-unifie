export type TypeEntite = "balade" | "patrimoine";
export type ModePratique = "pedestre" | "velo" | "eau";
export type TypePratique = "pedestre" | "velo" | "mixte" | "autre";
export type AccessibilitePmr = "yes" | "limited" | "no";

export interface LieuOuBalade {
  id: string;
  titre: string;
  type: TypeEntite;
  categorie: string;
  pratique?: TypePratique;
  modes?: ModePratique[];
  commune: string;
  departement?: string;
  lat: number;
  lon: number;
  distanceKm?: number;
  denivelePositifM?: number | null;
  deniveleNegatifM?: number | null;
  difficulte?: "facile" | "modere" | "soutenu";
  pmr?: AccessibilitePmr;
  pmrNote?: string;
  description?: string;
  descriptionDetaillee?: string;
  image?: string;
  gpx?: string;
  traceApproximatif?: boolean;
  source: string;
}

export interface DonneesBalades {
  departement: string;
  departements?: string[];
  misAJourLe: string;
  total: number;
  items: LieuOuBalade[];
}

export type DonneesBaladesSomme = DonneesBalades;
