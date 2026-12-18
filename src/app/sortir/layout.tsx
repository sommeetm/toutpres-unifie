import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Sorties et agenda",
  description:
    "Agenda des sorties, marchés, concerts, réderies et animations près de chez vous.",
  alternates: {
    canonical: "/sortir/",
  },
  openGraph: {
    title: "Sorties et agenda | Tout près !",
    description:
      "Agenda des sorties, marchés, concerts, réderies et animations près de chez vous.",
    url: "https://toutpres.org/sortir/",
    type: "website",
  },
};

export default function SortirLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
