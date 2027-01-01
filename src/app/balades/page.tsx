import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Metadata } from "next";
import BaladesExplorer from "@/components/BaladesExplorer";
import WalkGenerator from "@/components/WalkGenerator";
import type {
  AccessibilitePmr,
  DonneesBalades,
  LieuOuBalade,
} from "@/types/balade";

const DEFAULT_HDF_DEPARTEMENTS = ["80", "60", "02", "59", "62"];

export const metadata: Metadata = {
  title: "Balades & Patrimoine — Hauts-de-France",
  description:
    "Carte interactive des sentiers, boucles vélo, sites naturels et lieux de patrimoine en Somme (80), Oise (60), Aisne (02), Nord (59) et Pas-de-Calais (62), avec tracés GPX et suggestions locales.",
};

function normalizePmr(raw: unknown): AccessibilitePmr | undefined {
  if (raw === "yes" || raw === "limited" || raw === "no") return raw;
  return undefined;
}

async function loadBalades(): Promise<DonneesBalades> {
  const filePath = path.join(
    process.cwd(),
    "public/data/balades-patrimoine-somme.json"
  );
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as DonneesBalades;
    const items: LieuOuBalade[] = Array.isArray(parsed.items)
      ? parsed.items.map((item) => {
          const pmr = normalizePmr(item.pmr);
          const pmrNote =
            typeof item.pmrNote === "string" && item.pmrNote.trim()
              ? item.pmrNote.trim()
              : undefined;
          return {
            ...item,
            ...(pmr ? { pmr } : {}),
            ...(pmrNote ? { pmrNote } : {}),
          };
        })
      : [];

    return {
      departement: parsed.departement || "",
      departements:
        Array.isArray(parsed.departements) && parsed.departements.length > 0
          ? parsed.departements
          : DEFAULT_HDF_DEPARTEMENTS,
      misAJourLe: parsed.misAJourLe || new Date().toISOString(),
      total: items.length,
      items,
    };
  } catch {
    return {
      departement: "",
      departements: DEFAULT_HDF_DEPARTEMENTS,
      misAJourLe: new Date().toISOString(),
      total: 0,
      items: [],
    };
  }
}

export default async function BaladesPage() {
  const data = await loadBalades();

  const communes = Array.from(
    new Set(
      data.items
        .map((it) => it.commune)
        .filter((c): c is string => Boolean(c && c !== "Territoire"))
    )
  ).sort((a, b) => a.localeCompare(b, "fr"));

  return (
    <div className="bg-sable text-ink font-sans min-h-screen">
      {/* Bandeau compact en dégradé violet / indigo (cohérent avec Agenda & Météo) */}
      <section className="bg-gradient-to-br from-[#8B5CF6] via-balades to-[#6D28D9] text-white shadow-sm">
        <div className="mx-auto max-w-6xl px-4 py-4 sm:py-6">
          <h1 className="font-display text-2xl sm:text-4xl font-extrabold tracking-tight text-white leading-tight">
            Balades &amp; Patrimoine
          </h1>
          <p className="mt-1 max-w-2xl text-small sm:text-body text-white/90 leading-snug">
            Sentiers de randonnée, boucles vélo, sites naturels et lieux de
            mémoire en Hauts-de-France (80, 60, 02, 59, 62), avec tracés GPX.
          </p>
        </div>
        <div className="h-1 w-full bg-gradient-to-r from-[#C4B5FD] via-white/70 to-[#7C3AED]" />
      </section>

      <main className="mx-auto max-w-6xl space-y-5 px-4 py-5 sm:py-7">
        <WalkGenerator
          items={data.items}
          communes={communes}
          dataUrl="/data/balades-patrimoine-somme.json"
        />

        <BaladesExplorer
          initialItems={data.items}
          misAJourLe={data.misAJourLe}
        />
      </main>
    </div>
  );
}
