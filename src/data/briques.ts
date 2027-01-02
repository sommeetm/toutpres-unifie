export interface BriqueTile {
  label: string;
  href: string;
}

export interface BriqueItem {
  id: "agenda" | "meteo" | "services" | "balades";
  title: string;
  href: string;
  iconName: "calendar" | "cloud" | "map" | "compass";
  accentColor: "sea" | "lagoon" | "marsh" | "amber";
  status: "active" | "soon";
  tiles?: BriqueTile[];
}

export const BRIQUES: BriqueItem[] = [
  {
    id: "agenda",
    title: "Sortir & Agenda",
    href: "/sortir/",
    iconName: "calendar",
    accentColor: "sea",
    status: "active",
    tiles: [
      { label: "Ce week-end", href: "/sortir/?periode=weekend" },
      { label: "À venir", href: "/sortir/?periode=avenir" },
    ],
  },
  {
    id: "meteo",
    title: "Météo locale",
    href: "/meteo/",
    iconName: "cloud",
    accentColor: "lagoon",
    status: "active",
    tiles: [
      { label: "Prévisions & vigilance", href: "/meteo/" },
    ],
  },
  {
    id: "services",
    title: "Services de proximité",
    href: "/territoire/",
    iconName: "map",
    accentColor: "marsh",
    status: "active",
    tiles: [
      { label: "Mairies & démarches", href: "/territoire/?cat=mairie&scroll=1" },
      { label: "Santé & urgences", href: "/territoire/?cat=sante&scroll=1" },
    ],
  },
  {
    id: "balades",
    title: "Balades & Patrimoine",
    href: "/balades/",
    iconName: "compass",
    accentColor: "amber",
    status: "active",
    tiles: [
      { label: "Sentiers & idées", href: "/balades/" },
    ],
  },
];
