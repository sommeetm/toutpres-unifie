import type { Metadata } from "next";
import type { CSSProperties, ReactNode } from "react";
import "./globals.css";
import AppHeader from "@/components/layout/AppHeader";
import BottomNav from "@/components/layout/BottomNav";
import { InstallTopBanner } from "@/components/InstallTopBanner";

export const metadata: Metadata = {
  metadataBase: new URL("https://toutpres.org"),
  title: {
    default: "Tout près ! — Sorties, météo, balades et services autour de vous",
    template: "%s | Tout près !",
  },
  description:
    "Découvrez tout ce qui se passe autour de chez vous : agenda des sorties, idées de balades, météo locale et services utiles.",
  alternates: {
    canonical: "/",
  },
  openGraph: {
    type: "website",
    locale: "fr_FR",
    url: "https://toutpres.org",
    siteName: "Tout près !",
    title: "Tout près ! — Sorties, météo, balades et services locaux",
    description:
      "Agenda des sorties, idées de balades, météo et services de proximité autour de votre commune.",
    images: [
      {
        url: "/icon-512.png", // Idéalement une image 1200x630 dédiée plus tard
        width: 512,
        height: 512,
        alt: "Tout près !",
      },
    ],
  },
};
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="fr"
      style={
        {
          "--font-nunito": "'Nunito', sans-serif",
          "--font-inter": "'Inter', sans-serif",
        } as CSSProperties
      }
    >
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Nunito:wght@700;800&display=swap"
        />
      </head>
      <body className="flex min-h-dvh flex-col bg-sable pb-20 font-sans text-body text-ink antialiased">
        <InstallTopBanner />
        <AppHeader />

        <main className="flex-1">{children}</main>

        <BottomNav active="accueil" />
      </body>
    </html>
  );
}
