export interface LocalisationActive {
  lat: number;
  lon: number;
  commune: string;
  codePostal?: string;
  codeDepartement: string;
  departement: string; // ex. "Somme"
  region: string;      // ex. "Hauts-de-France"
  source: "gps" | "manuel" | "defaut";
}

export interface ZoneDataIndex {
  id: string;          // ex. "somme-centre", "somme-littoral"
  label: string;
  lat: number;
  lon: number;
  rayonKm: number;
  fichiers: {
    balades?: string;
    meteo?: string;
    sortir?: string;
    services?: string;
  };
}
