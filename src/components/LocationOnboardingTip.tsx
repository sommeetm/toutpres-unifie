"use client";

import { useEffect, useState } from "react";
import { MapPin, X } from "lucide-react";

const STORAGE_KEY = "toutpres_location_tip_seen_v1";

interface LocationOnboardingTipProps {
  /** ID HTML du bouton position dans le bandeau du haut (ex: "header-location-btn") */
  targetId?: string;
}

export function LocationOnboardingTip({
  targetId = "header-location-btn",
}: LocationOnboardingTipProps) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    width: number;
    height: number;
    arrowRight: number;
  } | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (localStorage.getItem(STORAGE_KEY) === "1") return;

    const updatePosition = () => {
      const target = document.getElementById(targetId);
      if (!target) return;

      const rect = target.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      // Distance depuis le bord droit de la fenêtre pour aligner la flèche de la bulle
      const rightEdgeOfTooltip = 16; // right-4
      const arrowRight = Math.max(
        20,
        window.innerWidth - centerX - rightEdgeOfTooltip - 8
      );

      setCoords({
        top: rect.top,
        left: rect.left,
        width: rect.width,
        height: rect.height,
        arrowRight,
      });
      setOpen(true);
    };

    // Petit délai pour laisser le header finir son rendu
    const timer = setTimeout(updatePosition, 500);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, { passive: true });

    // Fermer automatiquement si l'utilisateur clique directement sur l'icône position
    const targetEl = document.getElementById(targetId);
    const handleTargetClick = () => dismiss();
    targetEl?.addEventListener("click", handleTargetClick);

    return () => {
      clearTimeout(timer);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition);
      targetEl?.removeEventListener("click", handleTargetClick);
    };
  }, [targetId]);

  function dismiss() {
    setOpen(false);
    try {
      localStorage.setItem(STORAGE_KEY, "1");
    } catch {
      // ignore
    }
  }

  if (!open || !coords) return null;

  return (
    <div
      className="fixed inset-0 z-[100] pointer-events-none"
      role="dialog"
      aria-live="polite"
      aria-label="Astuce de démarrage"
    >
      {/* Léger voile sombre pour faire ressortir le bandeau et l'icône */}
      <div
        onClick={dismiss}
        className="absolute inset-0 bg-black/45 pointer-events-auto transition-opacity duration-300"
      />

      {/* Halo pulsant qui entoure précisément l'icône position */}
      <div
        style={{
          top: coords.top - 4,
          left: coords.left - 4,
          width: coords.width + 8,
          height: coords.height + 8,
        }}
        className="absolute rounded-full ring-4 ring-white/90 shadow-[0_0_24px_rgba(255,255,255,0.85)] animate-pulse pointer-events-none"
        aria-hidden
      />

      {/* Bulle / mini-modale animée sous le bandeau */}
      <div
        style={{ top: coords.top + coords.height + 16 }}
        className="absolute right-4 w-[min(320px,calc(100vw-32px))] pointer-events-auto animate-bounce-once"
      >
        {/* Flèche pointant vers l'icône position */}
        <div
          style={{ right: coords.arrowRight }}
          className="absolute -top-2 w-4 h-4 bg-white border-t border-l border-line rotate-45"
          aria-hidden
        />

        <div className="relative rounded-card bg-white border border-line shadow-xl p-4 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <span className="w-9 h-9 rounded-full bg-territoire-tint text-territoire flex items-center justify-center shrink-0">
                <MapPin className="w-5 h-5" aria-hidden />
              </span>
              <h3 className="font-display text-[15px] font-extrabold text-ink leading-tight">
                Commencez par votre position
              </h3>
            </div>
            <button
              type="button"
              onClick={dismiss}
              aria-label="Fermer l'astuce"
              className="min-h-8 min-w-8 rounded-full flex items-center justify-center text-ink-soft hover:bg-sable cursor-pointer"
            >
              <X className="w-4 h-4" aria-hidden />
            </button>
          </div>

          <p className="text-small text-ink-soft leading-relaxed">
            Appuyez sur cette icône en haut pour{" "}
            <strong className="text-ink">choisir votre commune</strong> et
            afficher instantanément les services, l&apos;agenda, les balades et
            la météo près de chez vous.
          </p>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={dismiss}
              className="min-h-10 px-4 rounded-full bg-primary text-white text-small font-display font-bold hover:brightness-110 transition cursor-pointer"
            >
              C&apos;est compris !
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
