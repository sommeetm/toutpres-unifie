import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Services de proximité",
  description:
    "Mairies, déchèteries, France Services, santé, La Poste, gendarmerie et démarches autour de votre commune.",
  alternates: {
    canonical: "/services/",
  },
  openGraph: {
    title: "Services de proximité | Tout près !",
    description:
      "Retrouvez mairies, déchèteries, santé, La Poste et démarches du quotidien près de chez vous.",
    url: "https://toutpres.org/services/",
    type: "website",
  },
};

export default function ServicesLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
