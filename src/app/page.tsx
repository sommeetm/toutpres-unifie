"use client";

import { useMemo } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  Calendar,
  CloudSun,
  Compass,
  MapPin,
  Sparkles,
} from "lucide-react";
import { BRIQUES, type BriqueItem } from "@/data/briques";
import { useLocalisation } from "@/lib/useLocalisation";
import { WeeklyRituals } from "@/components/WeeklyRituals";

const UNIVERS_STYLES: Record<
  BriqueItem["accentColor"],
  {
    card: string;
    iconBox: string;
    ctaButton: string;
  }
> = {
  sea: {
    card: "bg-agenda-tint/70 border-amber/50 hover:border-amber",
    iconBox: "bg-amber text-white border-amber-ink/15",
    ctaButton: "bg-amber text-white hover:brightness-95",
  },
  lagoon: {
    card: "bg-meteo-tint/75 border-meteo/40 hover:border-meteo",
    iconBox: "bg-meteo text-white border-meteo/20",
    ctaButton: "bg-meteo text-white hover:brightness-95",
  },
  marsh: {
    card: "bg-territoire-tint/75 border-territoire/40 hover:border-territoire",
    iconBox: "bg-territoire text-white border-territoire/20",
    ctaButton: "bg-territoire text-white hover:brightness-95",
  },
  amber: {
    card: "bg-balades-tint/75 border-balades/40 hover:border-balades",
    iconBox: "bg-balades text-white border-balades/20",
    ctaButton: "bg-balades text-white hover:brightness-95",
  },
};

const focusClass =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

function BriqueIcon({
  name,
  className,
}: {
  name: BriqueItem["iconName"];
  className?: string;
}) {
  switch (name) {
    case "calendar":
      return <Calendar className={className} aria-hidden />;
    case "cloud":
      return <CloudSun className={className} aria-hidden />;
    case "map":
      return <MapPin className={className} aria-hidden />;
    case "compass":
      return <Compass className={className} aria-hidden />;
  }
}

export default function PortailHomePage() {
  const { localisation, attacheTerritoriale } = useLocalisation();

  const briqueHrefs = new Set(
    BRIQUES.map((b) => b.href.replace(/\/+$/, "").toLowerCase())
  );

  const quickTiles = BRIQUES.flatMap((brique) =>
    brique.status === "active" && brique.tiles
      ? brique.tiles.filter((tile) => {
          const h = tile.href.replace(/\/+$/, "").trim().toLowerCase();
          return !briqueHrefs.has(h);
        })
      : []
  );

  const deptCode = useMemo(() => {
    const locRecord = localisation as unknown as
      | Record<string, unknown>
      | undefined;
    const rawDept =
      typeof locRecord?.codeDepartement === "string"
        ? locRecord.codeDepartement.trim()
        : typeof locRecord?.departement === "string"
          ? locRecord.departement.trim()
          : "";
    if (/^[0-9A-Za-z]{2,3}$/.test(rawDept)) return rawDept;
    const rawCp =
      typeof locRecord?.codePostal === "string"
        ? locRecord.codePostal.trim()
        : typeof locRecord?.cp === "string"
          ? locRecord.cp.trim()
          : "";
    if (/^(97|98)\d{3}$/.test(rawCp)) return rawCp.slice(0, 3);
    if (/^\d{5}$/.test(rawCp)) return rawCp.slice(0, 2);
    return undefined;
  }, [localisation]);

  const communeNom =
    localisation?.commune?.replace(/\(\s*\d{5}\s*\)/g, "").trim() ||
    "votre secteur";

  return (
    <div className="bg-sable text-ink">
      <div className="max-w-7xl lg:max-w-[1440px] mx-auto px-4 lg:px-8 pt-3.5 pb-4 lg:py-6 space-y-3.5 lg:space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-line bg-surface px-4 py-2.5 shadow-card">
          <div className="flex items-center gap-2 text-xs sm:text-small">
            <MapPin className="w-4 h-4 text-primary shrink-0" aria-hidden />
            <span className="font-display font-extrabold text-ink">
              Autour de {localisation.commune}
            </span>
            {attacheTerritoriale && (
              <span className="text-ink-soft">• {attacheTerritoriale}</span>
            )}
          </div>
          <span className="text-[11px] font-display font-bold text-ink-soft">
            Données chargées selon votre position
          </span>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 lg:gap-6">
          {BRIQUES.map((brique) => {
            const style = UNIVERS_STYLES[brique.accentColor];
            const isActive = brique.status === "active";

            return (
              <article
                key={brique.id}
                className={`rounded-card border p-3.5 sm:p-5 lg:p-6 shadow-card flex flex-col justify-between transition ${
                  style.card
                } ${!isActive ? "opacity-75" : ""}`}
              >
                <div>
                  <div
                    className={`w-10 h-10 lg:w-12 lg:h-12 rounded-control border flex items-center justify-center shrink-0 shadow-xs ${style.iconBox}`}
                  >
                    <BriqueIcon
                      name={brique.iconName}
                      className="w-5 h-5 lg:w-6 lg:h-6"
                    />
                  </div>

                  <h2 className="font-display text-[15px] sm:text-[17px] lg:text-[19px] leading-snug font-extrabold text-ink mt-2.5 lg:mt-4">
                    {brique.title}
                  </h2>
                </div>

                <div className="mt-3 lg:mt-5">
                  {isActive ? (
                    <Link
                      href={brique.href}
                      className={`w-full min-h-9 lg:min-h-11 inline-flex items-center justify-center gap-1.5 px-3 lg:px-4 py-1.5 lg:py-2.5 rounded-control text-xs lg:text-sm font-display font-extrabold shadow-xs transition ${style.ctaButton} ${focusClass}`}
                    >
                      <span>Ouvrir</span>
                      <ArrowUpRight
                        className="w-3.5 h-3.5 lg:w-4 lg:h-4 shrink-0"
                        aria-hidden
                      />
                    </Link>
                  ) : (
                    <span className="block text-center text-xs lg:text-sm font-display font-bold text-ink-soft py-1.5 lg:py-2.5">
                      Bientôt disponible
                    </span>
                  )}
                </div>
              </article>
            );
          })}
        </div>

        <section className="rounded-card border border-line bg-surface p-3.5 sm:p-4 lg:p-5 shadow-card">
          <p className="text-[11px] lg:text-xs font-display font-extrabold uppercase tracking-wider text-ink-soft mb-2.5 lg:mb-3.5">
            Accès rapides
          </p>
          <div className="flex flex-wrap gap-2 lg:gap-3">
            {quickTiles.map((tile, idx) => (
              <Link
                key={`${tile.href}-${idx}`}
                href={tile.href}
                className={`min-h-8 lg:min-h-10 inline-flex items-center gap-1.5 px-3 lg:px-4 py-1 lg:py-2 rounded-full border border-line bg-sable text-xs lg:text-sm font-display font-bold text-ink hover:border-primary hover:bg-primary-tint/50 transition ${focusClass}`}
              >
                <span>{tile.label}</span>
                <ArrowUpRight
                  className="w-3.5 h-3.5 lg:w-4 lg:h-4 shrink-0 text-primary"
                  aria-hidden
                />
              </Link>
            ))}

            <Link
              href="/balades/?generer-idee=1"
              className={`min-h-8 lg:min-h-10 inline-flex items-center gap-1.5 px-3 lg:px-4 py-1 lg:py-2 rounded-full border border-balades/40 bg-balades-tint/60 text-xs lg:text-sm font-display font-bold text-ink hover:border-balades hover:bg-balades-tint transition ${focusClass}`}
            >
              <Sparkles
                className="w-3.5 h-3.5 lg:w-4 lg:h-4 shrink-0 text-balades"
                aria-hidden
              />
              <span>Générer une idée de balade</span>
            </Link>
          </div>
        </section>

        <WeeklyRituals
          communeNom={communeNom}
          deptCode={deptCode}
          showShareLink={true}
        />
      </div>
    </div>
  );
}
