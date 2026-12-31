"use client";

import { useEffect, useState } from "react";
import { Compass, MapPin, X } from "lucide-react";

const STORAGE_KEY = "toutpres_onboarding_tour_seen_v1";

interface LocationOnboardingTipProps {
  /** ID HTML du bouton position dans le bandeau du haut */
  targetId?: string;
  /** ID HTML de la barre de navigation du bas */
  bottomNavId?: string;
}

type RectBox = {
  top: number;
  left: number;
  width: number;
  height: number;
  arrowRight: number;
};

export function LocationOnboardingTip({
  targetId = "header-location-btn",
  bottomNavId = "bottom-nav-bar",
}: LocationOnboardingTipProps) {
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [topRect, setTopRect] = useState<RectBox | null>(null);
  const [bottomRect, setBottomRect] = useState<{
    top: number;
    left: number;
    width: number;
    height: number;
  } | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (localStorage.getItem(STORAGE_KEY) === "1") return;

    const updatePositions = () => {
      const target = document.getElementById(targetId);
      if (target) {
        const rect = target.getBoundingClientRect();
        const centerX = rect.left + rect.width / 2;
        const rightEdgeOfTooltip = 16;
        const arrowRight = Math.max(
          20,
          window.innerWidth - centerX - rightEdgeOfTooltip - 8
        );
        setTopRect({
          top: rect.top,
          left: rect.left,
          width: rect.width,
          height: rect.height,
          arrowRight,
        });
      }

      const nav =
        document.getElementById(bottomNavId) ||
        document.querySelector("nav[class*='fixed'][class*='bottom-0']");
      if (nav) {
        const rect = nav.getBoundingClientRect();
        setBottomRect({
          top: rect.top,
          left: rect.left,
          width: rect.width,
          height: rect.height,
        });
      }
    };

    const timer = setTimeout(() => {
      updatePositions();
      setStep(1);
    }, 500);

    window.addEventListener("resize", updatePositions);
    window.addEventListener("scroll", updatePositions, { passive: true });

    return () => {
      clearTimeout(timer);
      window.removeEventListener("resize", updatePositions);
      window.removeEventListener("scroll", updatePositions);
    };
  }, [targetId, bottomNavId]);

  function finish() {
    setStep(0);
    try {
      localStorage.setItem(STORAGE_KEY, "1");
    } catch {
      // ignore
    }
  }

  function handleNext() {
    if (!bottomRect || bottomRect.height === 0) {
      finish();
      return;
    }
    setStep(2);
  }

  if (step === 0) return null;

  return (
    <div
      className="fixed inset-0 z-[100] pointer-events-none"
      role="dialog"
      aria-live="polite"
      aria-label="Guide de démarrage"
    >
      {/* Voile sombre */}
      <div
        onClick={finish}
        className="absolute inset-0 bg-black/45 pointer-events-auto transition-opacity duration-300"
      />

      {/* ÉTAPE 1 : Icône position en haut */}
      {step === 1 && topRect && (
        <>
          <div
            style={{
              top: topRect.top - 4,
              left: topRect.left - 4,
              width: topRect.width + 8,
              height: topRect.height + 8,
            }}
            className="absolute rounded-full ring-4 ring-white/90 shadow-[0_0_24px_rgba(255,255,255,0.85)] animate-pulse pointer-events-none"
            aria-hidden
          />

          <div
            style={{ top: topRect.top + topRect.height + 16 }}
            className="absolute right-4 w-[min(320px,calc(100vw-32px))] pointer-events-auto animate-bounce-once"
          >
            <div
              style={{ right: topRect.arrowRight }}
              className="absolute -top-2 w-4 h-4 bg-white border-t border-l border-line rotate-45"
              aria-hidden
            />

            <div className="relative rounded-card bg-white border border-line shadow-xl p-4 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="w-9 h-9 rounded-full bg-territoire-tint text-territoire flex items-center justify-center shrink-0">
                    <MapPin className="w-5 h-5" aria-hidden />
                  </span>
                  <div>
                    <span className="block text-[11px] font-display font-bold text-ink-soft">
                      Étape 1 sur 2
                    </span>
                    <h3 className="font-display text-[15px] font-extrabold text-ink leading-tight">
                      Commencez par votre position
                    </h3>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={finish}
                  aria-label="Fermer le guide"
                  className="min-h-8 min-w-8 rounded-full flex items-center justify-center text-ink-soft hover:bg-sable cursor-pointer"
                >
                  <X className="w-4 h-4" aria-hidden />
                </button>
              </div>

              <p className="text-small text-ink-soft leading-relaxed">
                Appuyez sur cette icône en haut pour{" "}
                <strong className="text-ink">vous géolocaliser</strong> ou{" "}
                <strong className="text-ink">renseigner votre commune</strong>,
                et afficher instantanément les services, l&apos;agenda, les
                balades et la météo près de chez vous.
              </p>

              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={finish}
                  className="text-xs font-display font-bold text-ink-soft hover:text-ink px-2 py-1 cursor-pointer"
                >
                  Passer
                </button>
                <button
                  type="button"
                  onClick={handleNext}
                  className="min-h-10 px-4 rounded-full bg-primary text-white text-small font-display font-bold hover:brightness-110 transition cursor-pointer"
                >
                  Suivant
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* ÉTAPE 2 : Barre de navigation du bas */}
      {step === 2 && bottomRect && (
        <>
          <div
            style={{
              top: bottomRect.top - 4,
              left: bottomRect.left + 4,
              width: bottomRect.width - 8,
              height: bottomRect.height + 4,
            }}
            className="absolute rounded-t-[24px] ring-4 ring-white/90 shadow-[0_0_24px_rgba(255,255,255,0.85)] animate-pulse pointer-events-none"
            aria-hidden
          />

          <div
            style={{
              bottom: window.innerHeight - bottomRect.top + 16,
            }}
            className="absolute inset-x-4 flex justify-center pointer-events-none"
          >
            <div className="relative w-full max-w-[340px] pointer-events-auto animate-bounce-once">
              <div className="relative rounded-card bg-white border border-line shadow-xl p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <span className="w-9 h-9 rounded-full bg-primary-tint text-primary flex items-center justify-center shrink-0">
                      <Compass className="w-5 h-5" aria-hidden />
                    </span>
                    <div>
                      <span className="block text-[11px] font-display font-bold text-ink-soft">
                        Étape 2 sur 2
                      </span>
                      <h3 className="font-display text-[15px] font-extrabold text-ink leading-tight">
                        Tout à portée de main
                      </h3>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={finish}
                    aria-label="Fermer le guide"
                    className="min-h-8 min-w-8 rounded-full flex items-center justify-center text-ink-soft hover:bg-sable cursor-pointer"
                  >
                    <X className="w-4 h-4" aria-hidden />
                  </button>
                </div>

                <p className="text-small text-ink-soft leading-relaxed">
                  Utilisez la barre en bas de l&apos;écran pour passer en un geste
                  de l&apos;<strong className="text-ink">Accueil</strong> aux{" "}
                  <strong className="text-ink">Services</strong>,{" "}
                  <strong className="text-ink">Balades</strong>,{" "}
                  <strong className="text-ink">Agenda</strong> et{" "}
                  <strong className="text-ink">Météo</strong>.
                </p>

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={finish}
                    className="min-h-10 px-4 rounded-full bg-primary text-white text-small font-display font-bold hover:brightness-110 transition cursor-pointer"
                  >
                    C&apos;est compris !
                  </button>
                </div>

                <div
                  className="absolute -bottom-2 left-1/2 -translate-x-1/2 w-4 h-4 bg-white border-b border-r border-line rotate-45"
                  aria-hidden
                />
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
