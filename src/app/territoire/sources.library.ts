import type { ApiSourceConfig, CategoryId } from "./types";

export const CATEGORIES: { id: "ALL" | CategoryId; label: string }[] = [
  { id: "ALL", label: "Tous les services" },
  { id: "sante", label: "Santé" },
  { id: "mairie", label: "Mairies" },
  { id: "decheterie", label: "Déchèteries" },
  { id: "service_public", label: "France Services" },
  { id: "securite", label: "Police & Gendarmerie" },
  { id: "poste", label: "La Poste" },
  { id: "tourisme", label: "Tourisme" },
  { id: "culture", label: "Culture" },
];

export const API_SOURCES_LIBRARY: ApiSourceConfig[] = [
  // --- SANTÉ (hôpitaux, médecins, dentistes, kinés, vétérinaires, pharmacies...) ---
  {
    id: "sante-sirene",
    category: "sante",
    label: "SIRENE (Santé & Vétérinaires)",
    enabled: true,
    adapter: "sirene",
    params: {
      // Codes NAF officiels : hôpitaux, généralistes, spécialistes, dentistes, paramédical/kinés, pharmacies, vétérinaires
      nafs: ["86.10Z", "86.21Z", "86.22A", "86.22B", "86.22C", "86.23Z", "86.90E", "86.90F", "47.73Z", "75.00Z"],
    },
  },
  {
    id: "sante-osm",
    category: "sante",
    label: "OpenStreetMap (Structures de soins)",
    enabled: true,
    adapter: "overpass",
    params: {
      selectors: [
        'nwr["amenity"~"hospital|clinic|doctors|dentist|pharmacy|veterinary"]',
        'nwr["healthcare"~"hospital|clinic|doctor|dentist|physiotherapist|pharmacy|centre|psychotherapist"]',
      ],
    },
  },

  // --- MAIRIES (+ mairies de proximité / annexes / quartiers) ---
  {
    id: "mairie-sp",
    category: "mairie",
    label: "Annuaire Service-Public (Mairies)",
    enabled: true,
    adapter: "service_public",
    params: {
      whereFilter: 'search(nom, "mairie") OR search(nom, "hôtel de ville") OR search(nom, "proximité") OR search(nom, "quartier")',
    },
  },
  {
    id: "mairie-osm",
    category: "mairie",
    label: "OpenStreetMap (Mairies)",
    enabled: true,
    adapter: "overpass",
    params: {
      selectors: ['nwr["amenity"="townhall"]'],
    },
  },

  // --- DÉCHÈTERIES (priorité EPCI de la commune) ---
  {
    id: "decheterie-osm",
    category: "decheterie",
    label: "OpenStreetMap (Déchèteries)",
    enabled: true,
    adapter: "overpass",
    params: {
      selectors: ['nwr["amenity"="recycling"]["recycling_type"="centre"]'],
    },
  },
  {
    id: "decheterie-sp",
    category: "decheterie",
    label: "Annuaire Service-Public (Déchèteries)",
    enabled: true,
    adapter: "service_public",
    params: {
      whereFilter: 'search(nom, "déchèterie") OR search(nom, "dechetterie")',
    },
  },

  // --- SERVICES PUBLICS / FRANCE SERVICES ---
  {
    id: "franceservices-sp",
    category: "service_public",
    label: "Annuaire Service-Public (France Services)",
    enabled: true,
    adapter: "service_public",
    params: {
      whereFilter: 'search(nom, "France Services") OR search(nom, "MSAP")',
    },
  },

  // --- POLICE & GENDARMERIE ---
  {
    id: "securite-sp",
    category: "securite",
    label: "Annuaire Service-Public (Police & Gendarmerie)",
    enabled: true,
    adapter: "service_public",
    params: {
      whereFilter: 'search(nom, "gendarmerie") OR search(nom, "commissariat") OR search(nom, "police municipale")',
    },
  },
  {
    id: "securite-osm",
    category: "securite",
    label: "OpenStreetMap (Police & Gendarmerie)",
    enabled: true,
    adapter: "overpass",
    params: {
      selectors: ['nwr["amenity"="police"]'],
    },
  },

  // --- LA POSTE & AGENCES POSTALES ---
  {
    id: "poste-sp",
    category: "poste",
    label: "Annuaire Service-Public (La Poste / APC)",
    enabled: true,
    adapter: "service_public",
    params: {
      whereFilter: 'search(nom, "La Poste") OR search(nom, "agence postale") OR search(nom, "relais poste")',
    },
  },
  {
    id: "poste-osm",
    category: "poste",
    label: "OpenStreetMap (Bureaux de poste)",
    enabled: true,
    adapter: "overpass",
    params: {
      selectors: ['nwr["amenity"="post_office"]'],
    },
  },

  // --- TOURISME (Hôtels, chambres d'hôtes, gîtes, offices / maisons du tourisme) ---
  {
    id: "tourisme-osm",
    category: "tourisme",
    label: "OpenStreetMap (Tourisme & Hébergements)",
    enabled: true,
    adapter: "overpass",
    params: {
      selectors: [
        'nwr["tourism"~"hotel|guest_house|chalet|camp_site|information"]',
      ],
    },
  },
  {
    id: "tourisme-sp",
    category: "tourisme",
    label: "Annuaire Service-Public (Offices de tourisme)",
    enabled: true,
    adapter: "service_public",
    params: {
      whereFilter: 'search(nom, "office de tourisme") OR search(nom, "maison du tourisme")',
    },
  },

  // --- CULTURE (Bibliothèques, médiathèques, théâtres, cinémas, musique, conservatoires) ---
  {
    id: "culture-osm",
    category: "culture",
    label: "OpenStreetMap (Culture & Musique)",
    enabled: true,
    adapter: "overpass",
    params: {
      selectors: [
        'nwr["amenity"~"library|theatre|cinema|arts_centre|music_school"]',
      ],
    },
  },
  {
    id: "culture-sp",
    category: "culture",
    label: "Annuaire Service-Public (Bibliothèques & Culture)",
    enabled: true,
    adapter: "service_public",
    params: {
      whereFilter: 'search(nom, "bibliothèque") OR search(nom, "médiathèque") OR search(nom, "conservatoire") OR search(nom, "école de musique")',
    },
  },
];
