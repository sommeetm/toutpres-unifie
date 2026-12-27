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

const DEFAULT_DEPARTEMENTS = ["80", "60", "02", "59", "62"];

export const metadata: Metadata = {
  title: "Balades & Patrimoine — France",
  description:
    "Carte interactive des sentiers, boucles vélo, sites naturels et lieux de patrimoine, avec tracés GPX et suggestions locales.",
};

function normalizePmr(raw: unknown): AccessibilitePmr | undefined {
  if (raw === "yes" || raw === "limited" || raw === "no") return raw;
  return undefined;
}

function normalizeDepartements(raw: unknown): string[] {
  if (!Array.isArray(raw)) return DEFAULT_DEPARTEMENTS;
  const cleaned = Array.from(
    new Set(
      raw
        .map((d) => String(d ?? "").trim().toUpperCase())
        .filter(Boolean)
    )
  );
  return cleaned.length > 0 ? cleaned : DEFAULT_DEPARTEMENTS;
}

async function loadBalades(): Promise<DonneesBalades> {
  const dataRelPath = "public/data/balades-patrimoine-somme.json";
  const filePath = path.join(process.cwd(), dataRelPath);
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
      departements: normalizeDepartements(parsed.departements),
      misAJourLe: parsed.misAJourLe || new Date().toISOString(),
      total: items.length,
      items,
    };
  } catch {
    return {
      departement: "",
      departements: DEFAULT_DEPARTEMENTS,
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
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6">
      <header className="space-y-2">
        <h1 className="font-display text-h1 font-extrabold text-ink">
          Balades &amp; Patrimoine
        </h1>
        <p className="max-w-3xl text-body text-ink-soft">
          Sentiers de randonnée, itinéraires vélo, sites naturels, lieux de
          mémoire et monuments référencés sur le territoire, avec tracés GPX
          et accès direct à la navigation.
        </p>
      </header>

      <WalkGenerator
        items={data.items}
        communes={communes}
        dataUrl="/data/balades-patrimoine-somme.json"
      />

      <BaladesExplorer
        initialItems={data.items}
        misAJourLe={data.misAJourLe}
        departements={data.departements}
        departementActif={data.departement}
      />
    </main>
  );
}
