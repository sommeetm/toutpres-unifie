import fs from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import BaladesExplorer from "@/components/BaladesExplorer";
import WalkGenerator from "@/components/WalkGenerator";
import type { DonneesBalades, LieuOuBalade, TypeEntite } from "@/types/balade";

export const metadata: Metadata = {
  title: "Balades et patrimoine",
  description:
    "Sentiers, sites naturels, belvédères et lieux patrimoniaux accessibles toute l'année dans la Somme (80), l'Oise (60) et l'Aisne (02).",
  alternates: {
    canonical: "/balades/",
  },
  openGraph: {
    title: "Balades et patrimoine | Tout près !",
    description:
      "Sentiers, sites naturels, belvédères et lieux patrimoniaux accessibles toute l'année dans la Somme, l'Oise et l'Aisne.",
    url: "https://toutpres.org/balades/",
    type: "website",
  },
};

const CATEGORIES_BALADE_KEYWORDS = [
  "sentier",
  "randonnée",
  "randonnee",
  "vélo",
  "velo",
  "vtt",
  "voie verte",
  "nautique",
  "sur l'eau",
  "site naturel",
  "réserve",
  "reserve",
  "marais",
  "forêt",
  "foret",
  "balade",
];

function inferType(rawType?: string, categorie = ""): TypeEntite {
  const t = (rawType || "").trim().toLowerCase();
  if (t === "balade" || t === "balades") return "balade";
  if (t === "patrimoine") return "patrimoine";

  const catLower = categorie.toLowerCase();
  if (CATEGORIES_BALADE_KEYWORDS.some((kw) => catLower.includes(kw))) {
    return "balade";
  }
  return "patrimoine";
}

function normalizeImageUrl(url?: string): string | undefined {
  if (!url) return undefined;
  const trimmed = url.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("http://commons.wikimedia.org/")) {
    return trimmed.replace("http://", "https://");
  }
  return trimmed;
}

function loadInitialData(): DonneesBalades {
  const filePath = path.join(
    process.cwd(),
    "public",
    "data",
    "balades-patrimoine-somme.json"
  );
  if (!fs.existsSync(filePath)) {
    return {
      departement: "Somme (80) • Oise (60) • Aisne (02)",
      misAJourLe: new Date().toISOString(),
      total: 0,
      items: [],
    };
  }
  const raw = fs.readFileSync(filePath, "utf8");
  const parsed = JSON.parse(raw) as DonneesBalades;

  const items: LieuOuBalade[] = (parsed.items || [])
    .filter(
      (it) =>
        it &&
        typeof it.lat === "number" &&
        typeof it.lon === "number" &&
        Number.isFinite(it.lat) &&
        Number.isFinite(it.lon)
    )
    .map((it) => {
      const categorie = (it.categorie || "Curiosité & patrimoine").trim();
      const type = inferType(it.type, categorie);
      return {
        ...it,
        type,
        categorie,
        commune: (it.commune || "Territoire").trim(),
        image: normalizeImageUrl(it.image),
        source: (it.source || "Territoire").trim(),
      };
    });

  return {
    departement: parsed.departement || "Somme (80) • Oise (60) • Aisne (02)",
    departements: parsed.departements,
    misAJourLe: parsed.misAJourLe || new Date().toISOString(),
    total: items.length,
    items,
  };
}

export default function BaladesPage() {
  const data = loadInitialData();

  const communesDisponibles = Array.from(
    new Set(
      data.items
        .map((it) => it.commune)
        .filter(
          (c): c is string =>
            Boolean(c && c !== "Somme" && c !== "Territoire")
        )
    )
  ).sort((a, b) => a.localeCompare(b, "fr"));

  const defaultCommune =
    communesDisponibles.find((c) => c.toLowerCase().startsWith("amiens")) ||
    communesDisponibles[0] ||
    "";

  return (
    <div className="bg-sable text-ink font-sans">
      <section className="bg-surface border-b border-line">
        <div className="mx-auto max-w-6xl px-4 py-5 sm:py-6">
          <h1 className="font-display text-h1 sm:text-4xl font-extrabold tracking-tight text-ink leading-tight">
            Balades &amp; Patrimoine
          </h1>
          <p className="text-body text-ink-soft mt-1.5 max-w-2xl leading-relaxed">
            Sentiers, sites naturels, belvédères et lieux patrimoniaux
            accessibles toute l&apos;année dans la Somme (80), l&apos;Oise (60)
            et l&apos;Aisne (02).
          </p>
        </div>
      </section>

      <main className="mx-auto max-w-6xl px-4 py-6 sm:py-8 space-y-6">
        <WalkGenerator
          items={data.items}
          communes={communesDisponibles}
          defaultCommune={defaultCommune}
        />

        <BaladesExplorer
          initialItems={data.items}
          misAJourLe={data.misAJourLe}
        />
      </main>
    </div>
  );
}
