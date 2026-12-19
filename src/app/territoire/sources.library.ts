import type { CategoryId } from "./types";

export interface CategoryMeta {
  id: "ALL" | CategoryId;
  label: string;
  bg: string;
  text: string;
}

export const CATEGORIES: CategoryMeta[] = [
  { id: "ALL", label: "Tous les services", bg: "bg-primary-tint", text: "text-primary" },
  { id: "mairie", label: "Mairie & quartiers", bg: "bg-cat-mairie-tint", text: "text-cat-mairie" },
  { id: "decheterie", label: "Déchèterie", bg: "bg-cat-dechet-tint", text: "text-cat-dechet" },
  { id: "service_public", label: "France Services", bg: "bg-cat-services-tint", text: "text-cat-services" },
  { id: "securite", label: "Police & Gendarmerie", bg: "bg-cat-ordre-tint", text: "text-cat-ordre" },
  { id: "poste", label: "La Poste", bg: "bg-cat-poste-tint", text: "text-cat-poste" },
  { id: "sante", label: "Santé", bg: "bg-cat-sante-tint", text: "text-cat-sante" },
  { id: "tourisme", label: "Tourisme", bg: "bg-territoire-tint", text: "text-territoire" },
  { id: "culture", label: "Culture", bg: "bg-cat-culture-tint", text: "text-cat-culture" },
];

export const API_SOURCES_LIBRARY = [
  {
    id: "sante-sirene",
    category: "sante" as CategoryId,
    label: "SIRENE (Santé & Vétérinaires)",
    adapter: "sirene" as const,
    nafs: ["86.10Z", "86.21Z", "86.22A", "86.22B", "86.22C", "86.23Z", "86.90E", "86.90F", "47.73Z", "75.00Z"],
  },
  {
    id: "sante-osm",
    category: "sante" as CategoryId,
    label: "OpenStreetMap (Soins)",
    adapter: "overpass" as const,
    selectors: [
      'nwr["amenity"~"hospital|clinic|doctors|dentist|pharmacy|veterinary"]',
      'nwr["healthcare"~"hospital|clinic|doctor|dentist|physiotherapist|pharmacy|centre|psychotherapist"]',
    ],
  },
  {
    id: "mairie-sp",
    category: "mairie" as CategoryId,
    label: "Service-Public (Mairies)",
    adapter: "service_public" as const,
    whereFilter: 'search(nom, "mairie") OR search(nom, "hôtel de ville") OR search(nom, "proximité") OR search(nom, "quartier")',
  },
  {
    id: "decheterie-osm",
    category: "decheterie" as CategoryId,
    label: "OpenStreetMap (Déchèteries)",
    adapter: "overpass" as const,
    selectors: ['nwr["amenity"="recycling"]["recycling_type"="centre"]'],
  },
  {
    id: "franceservices-sp",
    category: "service_public" as CategoryId,
    label: "Service-Public (France Services)",
    adapter: "service_public" as const,
    whereFilter: 'search(nom, "France Services") OR search(nom, "MSAP")',
  },
  {
    id: "securite-sp",
    category: "securite" as CategoryId,
    label: "Service-Public (Sécurité)",
    adapter: "service_public" as const,
    whereFilter: 'search(nom, "gendarmerie") OR search(nom, "commissariat") OR search(nom, "police municipale")',
  },
  {
    id: "poste-sp",
    category: "poste" as CategoryId,
    label: "Service-Public (La Poste)",
    adapter: "service_public" as const,
    whereFilter: 'search(nom, "La Poste") OR search(nom, "agence postale") OR search(nom, "relais poste")',
  },
  {
    id: "tourisme-osm",
    category: "tourisme" as CategoryId,
    label: "OpenStreetMap (Tourisme)",
    adapter: "overpass" as const,
    selectors: ['nwr["tourism"~"hotel|guest_house|chalet|camp_site|information"]'],
  },
  {
    id: "culture-osm",
    category: "culture" as CategoryId,
    label: "OpenStreetMap (Culture)",
    adapter: "overpass" as const,
    selectors: ['nwr["amenity"~"library|theatre|cinema|arts_centre|music_school"]'],
  },
];
