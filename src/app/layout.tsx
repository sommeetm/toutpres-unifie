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
    "Portail local : sorties, météo, balades et services autour de vous.",
  inLanguage: "fr-FR",
};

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
        url: "/icon-512.png",
        width: 512,
        height: 512,
        alt: "Tout près !",
      },
    ],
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

        <WelcomeSlides />
        <BottomNav active="accueil" />
      </body>
    </html>
  );
}
