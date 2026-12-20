"use client";

import { Suspense, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, Check, Share2 } from "lucide-react";
import { WeeklyRituals } from "@/components/WeeklyRituals";
import { useLocalisation } from "@/lib/useLocalisation";
import { getRitualEdition } from "@/lib/rituels";

const focusClass =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

function RituelContent() {
  const searchParams = useSearchParams();
  const { localisation } = useLocalisation();
  const [copied, setCopied] = useState(false);

  const edition = useMemo(() => getRitualEdition(), []);

  const communeParam = searchParams.get("commune")?.trim();
  const communeNom =
    communeParam ||
    localisation?.commune?.replace(/\(\s*\d{5}\s*\)/g, "").trim() ||
    "votre secteur";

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

  async function handleShareEdition() {
    if (typeof window === "undefined") return;
    const url = window.location.href;
    const title = `Tout près ! — ${edition.badge} près de ${communeNom}`;
    const text = `${edition.badge} (${edition.subtitle.toLowerCase()}) autour de ${communeNom}.`;

    if (navigator.share) {
      try {
        await navigator.share({ title, text, url });
        return;
      } catch {
        return;
      }
    }

    try {
      await navigator.clipboard.writeText(`${title}\n${url}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  }

  return (
    <div className="bg-sable text-ink font-sans min-h-[70vh]">
      <section className="bg-surface border-b border-line">
        <div className="max-w-6xl mx-auto px-4 py-4 sm:py-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <Link
              href="/"
              className={`inline-flex items-center gap-1.5 text-small font-display font-bold text-primary hover:underline rounded ${focusClass}`}
            >
              <ArrowLeft className="w-4 h-4" aria-hidden />
              <span>Retour à l&apos;accueil</span>
            </Link>
            <h1 className="font-display text-h1 sm:text-3xl font-extrabold text-ink">
              {edition.badge} près de {communeNom}
            </h1>
            <p className="text-body text-ink-soft">{edition.subtitle}</p>
          </div>

          <button
            type="button"
            onClick={handleShareEdition}
            className={`min-h-11 px-4 py-2 rounded-full bg-primary text-white text-small font-display font-bold inline-flex items-center gap-2 hover:brightness-110 transition cursor-pointer self-start sm:self-center shrink-0 ${focusClass}`}
          >
            {copied ? (
              <>
                <Check className="w-4 h-4" aria-hidden />
                <span>Lien copié</span>
              </>
            ) : (
              <>
                <Share2 className="w-4 h-4" aria-hidden />
                <span>Partager l&apos;édition</span>
              </>
            )}
          </button>
        </div>
      </section>

      <div className="max-w-6xl mx-auto px-4 py-6 space-y-6">
        <WeeklyRituals
          communeNom={communeNom}
          deptCode={deptCode}
          showShareLink={false}
        />
      </div>
    </div>
  );
}

export default function RituelPage() {
  return (
    <Suspense
      fallback={
        <div className="max-w-6xl mx-auto px-4 py-8 text-body text-ink-soft">
          Chargement de l&apos;édition…
        </div>
      }
    >
      <RituelContent />
    </Suspense>
  );
}
