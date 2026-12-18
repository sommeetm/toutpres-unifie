import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Météo locale",
  description:
    "Prévisions météo, créneaux secs, vigilances, qualité de l'air et tendances sur 7 jours dans la Somme (80), l'Oise (60) et l'Aisne (02).",
  alternates: {
    canonical: "/meteo/",
  },
  openGraph: {
    title: "Météo locale | Tout près !",
    description:
      "Prévisions météo, créneaux secs, vigilances et tendances sur 7 jours autour de votre commune.",
    url: "https://toutpres.org/meteo/",
    type: "website",
  },
};

export default function MeteoLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
