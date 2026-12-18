"use client";

import { useEffect, useState } from "react";
import { Check, Smartphone, X } from "lucide-react";
import { useLocalisation } from "@/lib/useLocalisation";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

interface InstallTopBannerProps {
  commune?: string;
}

const DISMISS_KEY = "toutpres_install_banner_dismissed_until";
const DISMISS_DAYS = 7;

function formatDeCommune(commune?: string | null): string {
  const clean = String(commune || "").trim();
  if (!clean) return "";

  const normalized = clean
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

  // Élision devant voyelle ou h muet (ex. Amiens -> d'Amiens, Hangest -> d'Hangest)
  const startsWithVowelOrH = /^[aeiouyh]/.test(normalized);
  return startsWithVowelOrH ? `d'${clean}` : `de ${clean}`;
}

export function InstallTopBanner({ commune }: InstallTopBannerProps) {
  const { localisation } = useLocalisation();

  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(false);
  const [visible, setVisible] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [showGuide, setShowGuide] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const isStandalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone ===
        true;

    if (isStandalone) {
      setInstalled(true);
      return;
    }

    const dismissedUntil = Number(localStorage.getItem(DISMISS_KEY) || "0");
    if (dismissedUntil > Date.now()) {
      return;
    }

    setVisible(true);
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setExpanded(true));
    });

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const onAppInstalled = () => {
      setInstalled(true);
      setDeferredPrompt(null);
      setExpanded(false);
      setShowGuide(false);
      setTimeout(() => setVisible(false), 320);
    };

    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onAppInstalled);

    return () => {
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onAppInstalled);
    };
  }, []);

  function handleDismiss() {
    localStorage.setItem(
      DISMISS_KEY,
      String(Date.now() + DISMISS_DAYS * 24 * 60 * 60 * 1000)
    );
    setExpanded(false);
    setShowGuide(false);
    setTimeout(() => setVisible(false), 320);
  }

  async function handleInstallClick() {
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === "accepted") {
        setInstalled(true);
        setExpanded(false);
        setShowGuide(false);
        setTimeout(() => setVisible(false), 320);
      }
      setDeferredPrompt(null);
      return;
    }

    setShowGuide((prev) => !prev);
  }

  if (installed || !visible) return null;

  const activeCommune =
    commune ??
    (localisation.source !== "defaut" ? localisation.commune : undefined);
  const deCommune = formatDeCommune(activeCommune);
  const brandLabel = deCommune ? `Tout près ${deCommune}` : "Tout près !";

  return (
    <div
      role="region"
      aria-label={`Installation de l'application ${brandLabel}`}
      className={`md:hidden grid transition-[grid-template-rows,opacity] duration-500 ease-out ${
        expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
      }`}
    >
      <div className="overflow-hidden">
        <div className="bg-primary-tint/90 border-b border-line text-ink">
          <div className="max-w-6xl mx-auto px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 shrink-0 rounded-control bg-surface border border-line flex items-center justify-center text-primary shadow-card">
                <Smartphone className="w-5 h-5" aria-hidden />
              </div>
              <div className="min-w-0">
                <p className="font-display font-extrabold text-small sm:text-body text-ink leading-snug">
                  Installer {brandLabel} sur votre téléphone
                </p>
                <p className="text-small text-ink-soft hidden sm:block">
                  Accès direct à l&apos;agenda, la météo, les services et les
                  balades depuis votre écran d&apos;accueil.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleInstallClick}
                className="min-h-10 px-4 py-2 rounded-control bg-primary hover:bg-primary/90 text-white font-display font-bold text-small shadow-card transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                Installer
              </button>

              <button
                type="button"
                onClick={handleDismiss}
                aria-label="Masquer le bandeau d'installation"
                className="min-h-10 min-w-10 inline-flex items-center justify-center rounded-control bg-surface hover:bg-sable border border-line text-ink-soft hover:text-ink transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <X className="w-4 h-4" aria-hidden />
              </button>
            </div>
          </div>

          {showGuide && (
            <div className="max-w-6xl mx-auto px-4 pb-3">
              <div className="bg-surface border border-line rounded-control px-3.5 py-2.5 text-small text-ink-soft leading-relaxed flex items-start gap-2">
                <Check
                  className="w-4 h-4 text-primary shrink-0 mt-0.5"
                  aria-hidden
                />
                <span>
                  Sur iPhone / Safari : appuyez sur <strong>Partager</strong>{" "}
                  puis <strong>Sur l&apos;écran d&apos;accueil</strong>. Sur
                  Android / Chrome : ouvrez le menu <strong>⋮</strong> puis{" "}
                  <strong>Installer l&apos;application</strong>.
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default InstallTopBanner;
