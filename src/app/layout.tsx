import type { Metadata } from "next";
import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import "./globals.css";
import AppHeader from "@/components/layout/AppHeader";
import BottomNav from "@/components/layout/BottomNav";
import { InstallTopBanner } from "@/components/InstallTopBanner";
//import WelcomeSlides from "@/components/WelcomeSlides";

const websiteJsonLd = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: "Tout près !",
  url: "https://toutpres.org",
  description:
    "Portail local des Hauts-de-France : sorties, météo, balades et services de proximité dans la Somme (80), l'Oise (60), l'Aisne (02), le Nord (59) et le Pas-de-Calais (62).",
  areaServed: {
    "@type": "AdministrativeArea",
    name: "Hauts-de-France",
  },
  inLanguage: "fr-FR",
};

export const metadata: Metadata = {
  metadataBase: new URL("https://toutpres.org"),
  title: {
    default:
      "Tout près ! — Sorties, météo, balades et services en Hauts-de-France",
    template: "%s | Tout près !",
  },
  description:
    "Découvrez tout ce qui se passe autour de chez vous en Hauts-de-France (80, 60, 02, 59, 62) : agenda des sorties, idées de balades, météo locale et services utiles.",
  alternates: {
    canonical: "/",
  },
  openGraph: {
    type: "website",
    locale: "fr_FR",
    url: "https://toutpres.org",
    siteName: "Tout près !",
    title:
      "Tout près ! — Sorties, météo, balades et services en Hauts-de-France",
    description:
      "Agenda des sorties, idées de balades, météo et services de proximité dans la Somme, l'Oise, l'Aisne, le Nord et le Pas-de-Calais.",
    images: [
      {
        url: "/icon-512.png",
        width: 512,
        height: 512,
        alt: "Tout près ! — Hauts-de-France",
      },
    ],
  },
  twitter: {
    card: "summary",
    title:
      "Tout près ! — Sorties, météo, balades et services en Hauts-de-France",
    description:
      "Agenda des sorties, idées de balades, météo et services de proximité en Hauts-de-France (80, 60, 02, 59, 62).",
    images: ["/icon-512.png"],
  },
  manifest: "/manifest.json",
  icons: {
    icon: [
      { url: "/icon-192.png", type: "image/png", sizes: "192x192" },
      { url: "/icon-512.png", type: "image/png", sizes: "512x512" },
    ],
    apple: [{ url: "/icon-192.png", sizes: "192x192" }],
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
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(websiteJsonLd) }}
        />
      </head>
      <body className="flex min-h-dvh flex-col bg-sable pb-24 font-sans text-body text-ink antialiased">
        <InstallTopBanner />
        <AppHeader />

        <main className="flex-1">{children}</main>

        <footer className="border-t border-line/60 bg-sable px-4 py-2.5 text-center text-xs text-ink-soft">
          <nav
            aria-label="Informations légales"
            className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1"
          >
            <Link
              href="/mentions-legales/"
              className="hover:text-ink hover:underline"
            >
              Mentions légales
            </Link>
            <Link
              href="/confidentialite/"
              className="hover:text-ink hover:underline"
            >
              Confidentialité
            </Link>
          </nav>
        </footer>
        <BottomNav active="accueil" />
      </body>
    </html>
  );
}
