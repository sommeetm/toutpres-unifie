import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Sorties et agenda — Hauts-de-France",
  description:
    "Agenda des sorties, marchés, concerts, réderies et animations en Hauts-de-France (Somme 80, Oise 60, Aisne 02, Nord 59 et Pas-de-Calais 62).",
  alternates: {
    canonical: "/sortir/",
  },
  openGraph: {
    title: "Sorties et agenda — Hauts-de-France | Tout près !",
    description:
      "Agenda des sorties, marchés, concerts, réderies et animations dans la Somme, l'Oise, l'Aisne, le Nord et le Pas-de-Calais.",
    url: "https://toutpres.org/sortir/",
    type: "website",
  },
};

export default function SortirLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
