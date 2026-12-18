"use client";

import { useCallback, useEffect, useRef, useState, type TouchEvent } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  Bike,
  Building2,
  Calendar,
  ChevronLeft,
  ChevronRight,
  CloudSun,
  Compass,
  Footprints,
  MapPin,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";

const STORAGE_KEY = "toutpres_hide_intro";
const OPEN_INTRO_EVENT = "toutpres:open-intro";
const SWIPE_THRESHOLD_PX = 50;

const focusClass =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber";

type HighlightIcon =
  | "compass"
  | "footprints"
  | "bike"
  | "calendar"
  | "cloud"
  | "map"
  | "building"
  | "shield";

interface SlideHighlight {
  label: string;
  detail: string;
  icon: HighlightIcon;
  iconBox: string;
}

interface SlideItem {
  id: number;
  badge: string;
  accentBar: string;
  headerBg: string;
  badgeStyle: string;
  dotActive: string;
  title: string;
  subtitle: string;
  highlights: SlideHighlight[];
  quickLinks?: { label: string; href: string }[];
}

const SLIDES: SlideItem[] = [
  {
    id: 1,
    badge: "Bienvenue sur toutpres.org",
    accentBar: "from-primary via-meteo to-territoire",
    headerBg: "bg-primary-tint/80 border-primary/20",
    badgeStyle: "bg-surface text-primary border-primary/25",
    dotActive: "bg-primary",
    title: "Votre territoire, au même endroit",
    subtitle:
      "Un portail local conçu pour la Somme (80), l'Oise (60) et l'Aisne (02) : sorties, balades, météo et services du quotidien.",
    highlights: [
      {
        label: "100 % gratuit & sans inscription",
        detail:
          "Aucun compte à créer : ouvrez l'appli, choisissez votre commune et accédez directement aux infos.",
        icon: "shield",
        iconBox: "bg-territoire text-white border-territoire/20",
      },
      {
        label: "Pensé mobile & grand écran",
        detail:
          "Position locale, filtres rapides et accès direct aux 4 rubriques essentielles.",
        icon: "map",
        iconBox: "bg-primary text-white border-primary/20",
      },
    ],
  },
  {
    id: 2,
    badge: "Sortir & Balades",
    accentBar: "from-amber via-amber-tint to-balades",
    headerBg: "bg-amber-tint/70 border-amber/30",
    badgeStyle: "bg-surface text-amber-ink border-amber/35",
    dotActive: "bg-amber",
    title: "Tout près de chez vous",
    subtitle:
      "Sorties, balades, météo et services du quotidien : tout ce qu'il faut près de votre commune, au même endroit.",
    highlights: [
      {
        label: "Sortir & Agenda",
        detail:
          "Événements datés, proximité kilométrique et proposition gratuite en 2 minutes.",
        icon: "calendar",
        iconBox: "bg-amber text-white border-amber-ink/15",
      },
      {
        label: "Balades & Patrimoine",
        detail:
          "Sentiers, sites naturels, générateur de boucles et repères à explorer toute l'année.",
        icon: "footprints",
        iconBox: "bg-balades text-white border-balades/20",
      },
    ],
    quickLinks: [
      { label: "Voir l'agenda", href: "/sortir/" },
      { label: "Explorer les balades", href: "/balades/" },
    ],
  },
  {
    id: 3,
    badge: "Météo & Services",
    accentBar: "from-meteo via-primary to-territoire",
    headerBg: "bg-meteo-tint/80 border-meteo/25",
    badgeStyle: "bg-surface text-meteo border-meteo/30",
    dotActive: "bg-meteo",
    title: "Utile au quotidien, minute par minute",
    subtitle:
      "Anticipez vos déplacements avec la météo locale et gardez les coordonnées essentielles à portée de main.",
    highlights: [
      {
        label: "Météo locale",
        detail:
          "Créneaux secs, rafales, vigilances et tendance sur 7 jours autour de votre commune.",
        icon: "cloud",
        iconBox: "bg-meteo text-white border-meteo/20",
      },
      {
        label: "Services de proximité",
        detail:
          "Mairies, déchèteries, santé, La Poste et démarches rattachées à votre secteur.",
        icon: "building",
        iconBox: "bg-territoire text-white border-territoire/20",
      },
    ],
    quickLinks: [
      { label: "Météo locale", href: "/meteo/" },
      { label: "Services", href: "/territoire/" },
    ],
  },
];

function SlideIcon({ name }: { name: HighlightIcon }) {
  switch (name) {
    case "footprints":
      return <Footprints className="h-4 w-4 shrink-0" aria-hidden />;
    case "bike":
      return <Bike className="h-4 w-4 shrink-0" aria-hidden />;
    case "calendar":
      return <Calendar className="h-4 w-4 shrink-0" aria-hidden />;
    case "cloud":
      return <CloudSun className="h-4 w-4 shrink-0" aria-hidden />;
    case "map":
      return <MapPin className="h-4 w-4 shrink-0" aria-hidden />;
    case "building":
      return <Building2 className="h-4 w-4 shrink-0" aria-hidden />;
    case "shield":
      return <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden />;
    default:
      return <Compass className="h-4 w-4 shrink-0" aria-hidden />;
  }
}

export default function WelcomeSlides() {
  const [visible, setVisible] = useState(false);
  const [step, setStep] = useState(0);
  const [dontShowAgain, setDontShowAgain] = useState(false);
  const [logoFailed, setLogoFailed] = useState(false);

  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const dontShowRef = useRef(dontShowAgain);
  dontShowRef.current = dontShowAgain;

  const openSlidesForced = useCallback(() => {
    setStep(0);
    setDontShowAgain(false);
    setVisible(true);
  }, []);

  const handleDismiss = useCallback(() => {
    try {
      if (dontShowRef.current) {
        window.localStorage.setItem(STORAGE_KEY, "1");
      } else {
        window.localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // Ignorer si le stockage local est restreint
    }
    setVisible(false);
  }, []);

  useEffect(() => {
    let forceFromQuery = false;
    try {
      const params = new URLSearchParams(window.location.search);
      forceFromQuery = params.get("intro") === "1";
    } catch {
      forceFromQuery = false;
    }

    if (forceFromQuery) {
      openSlidesForced();
      return;
    }

    try {
      const hidden = window.localStorage.getItem(STORAGE_KEY);
      if (!hidden) {
        setVisible(true);
      }
    } catch {
      setVisible(true);
    }
  }, [openSlidesForced]);

  useEffect(() => {
    window.addEventListener(OPEN_INTRO_EVENT, openSlidesForced);
    return () => window.removeEventListener(OPEN_INTRO_EVENT, openSlidesForced);
  }, [openSlidesForced]);

  useEffect(() => {
    if (!visible) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        handleDismiss();
      } else if (e.key === "ArrowRight") {
        setStep((prev) => Math.min(SLIDES.length - 1, prev + 1));
      } else if (e.key === "ArrowLeft") {
        setStep((prev) => Math.max(0, prev - 1));
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, handleDismiss]);

  function handleTouchStart(e: TouchEvent<HTMLDivElement>) {
    const touch = e.touches[0];
    if (!touch) return;
    touchStartRef.current = { x: touch.clientX, y: touch.clientY };
  }

  function handleTouchEnd(e: TouchEvent<HTMLDivElement>) {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    const touch = e.changedTouches[0];
    if (!start || !touch) return;

    const deltaX = touch.clientX - start.x;
    const deltaY = touch.clientY - start.y;

    if (
      Math.abs(deltaX) < SWIPE_THRESHOLD_PX ||
      Math.abs(deltaX) <= Math.abs(deltaY) * 1.2
    ) {
      return;
    }

    if (deltaX < 0) {
      setStep((prev) => Math.min(SLIDES.length - 1, prev + 1));
    } else {
      setStep((prev) => Math.max(0, prev - 1));
    }
  }

  if (!visible) return null;

  const current = SLIDES[step];
  const isLast = step === SLIDES.length - 1;
  const progressPct = ((step + 1) / SLIDES.length) * 100;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="welcome-slide-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/55 p-3 pb-20 sm:p-4 sm:pb-4 backdrop-blur-[2px]"
    >
      <div
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        className="w-full max-w-xl max-h-[calc(100dvh-6rem)] sm:max-h-[90dvh] flex flex-col rounded-card border border-line bg-surface shadow-card overflow-hidden touch-pan-y select-none sm:select-auto"
      >
        <div
          className={`h-1.5 w-full bg-gradient-to-r ${current.accentBar} shrink-0`}
        />

        <div
          className={`flex items-center justify-between gap-2.5 border-b px-4 py-3 sm:px-5 sm:py-3.5 shrink-0 transition-colors ${current.headerBg}`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {!logoFailed ? (
              <img
                src="/logo-toutpres.svg"
                alt="Tout près !"
                onError={() => setLogoFailed(true)}
                className="h-9 w-9 rounded-full bg-surface p-0.5 border border-line object-contain shrink-0"
              />
            ) : (
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-primary text-white shrink-0">
                <MapPin className="h-4 w-4" aria-hidden />
              </span>
            )}
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-display font-extrabold border truncate ${current.badgeStyle}`}
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>{current.badge}</span>
            </span>
          </div>

          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Fermer la présentation"
            className={`min-h-11 min-w-11 inline-flex items-center justify-center rounded-control bg-surface border border-line text-ink hover:bg-sable transition cursor-pointer shrink-0 ${focusClass}`}
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        <div className="p-4 sm:p-6 space-y-4 sm:space-y-5 overflow-y-auto">
          <div className="space-y-1.5">
            <h2
              id="welcome-slide-title"
              className="font-display text-xl sm:text-2xl font-extrabold tracking-tight text-ink leading-snug"
            >
              {current.title}
            </h2>
            <p className="text-small sm:text-body text-ink-soft leading-relaxed">
              {current.subtitle}
            </p>
          </div>

          <ul className="space-y-2.5">
            {current.highlights.map((item) => (
              <li
                key={item.label}
                className="flex items-start gap-3 rounded-control border border-line bg-sable p-3"
              >
                <div
                  className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-control border shadow-xs ${item.iconBox}`}
                >
                  <SlideIcon name={item.icon} />
                </div>
                <div className="min-w-0">
                  <p className="text-small font-display font-bold text-ink">
                    {item.label}
                  </p>
                  <p className="text-xs sm:text-small text-ink-soft leading-snug mt-0.5">
                    {item.detail}
                  </p>
                </div>
              </li>
            ))}
          </ul>

          {current.quickLinks && current.quickLinks.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {current.quickLinks.map((ql) => (
                <Link
                  key={ql.href}
                  href={ql.href}
                  onClick={handleDismiss}
                  className={`inline-flex items-center gap-1 rounded-full bg-surface hover:bg-sable border border-line px-3 py-1.5 text-xs font-display font-bold text-primary transition ${focusClass}`}
                >
                  <span>{ql.label}</span>
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
                </Link>
              ))}
            </div>
          )}

          <div className="space-y-2 pt-0.5">
            <div className="h-1 w-full rounded-full bg-line overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-300 ${current.dotActive}`}
                style={{ width: `${progressPct}%` }}
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-display font-bold text-ink-soft">
                Étape {step + 1} sur {SLIDES.length}
              </span>

              <div
                className="flex items-center gap-2"
                role="tablist"
                aria-label="Slides de présentation"
              >
                {SLIDES.map((s, idx) => (
                  <button
                    key={s.id}
                    type="button"
                    role="tab"
                    aria-selected={idx === step}
                    aria-label={`Aller à la slide ${idx + 1}`}
                    onClick={() => setStep(idx)}
                    className={`h-2.5 rounded-full transition-all cursor-pointer ${focusClass} ${
                      idx === step
                        ? `w-7 ${current.dotActive}`
                        : "w-2.5 bg-line hover:bg-ink-soft/40"
                    }`}
                  />
                ))}
              </div>
            </div>
          </div>

          <label className="flex items-center gap-2.5 rounded-control bg-sable px-3.5 py-2.5 border border-line cursor-pointer select-none">
            <input
              type="checkbox"
              checked={dontShowAgain}
              onChange={(e) => setDontShowAgain(e.target.checked)}
              className="h-4 w-4 rounded border-line accent-primary cursor-pointer shrink-0"
            />
            <span className="text-xs sm:text-small font-medium text-ink">
              Ne plus afficher au prochain lancement
            </span>
          </label>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <button
              type="button"
              onClick={handleDismiss}
              className={`min-h-11 px-3.5 py-2 rounded-control bg-sable hover:bg-line/50 border border-line text-xs sm:text-small font-display font-bold text-ink-soft hover:text-ink transition cursor-pointer ${focusClass}`}
            >
              Ignorer
            </button>

            <div className="flex items-center gap-2">
              {step > 0 && (
                <button
                  type="button"
                  onClick={() => setStep((prev) => Math.max(0, prev - 1))}
                  className={`min-h-11 inline-flex items-center gap-1 px-3.5 py-2 rounded-control bg-surface hover:bg-sable border border-line text-xs sm:text-small font-display font-bold text-ink transition cursor-pointer ${focusClass}`}
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden />
                  <span>Précédent</span>
                </button>
              )}

              {!isLast ? (
                <button
                  type="button"
                  onClick={() =>
                    setStep((prev) => Math.min(SLIDES.length - 1, prev + 1))
                  }
                  className={`min-h-11 inline-flex items-center gap-1.5 px-4 py-2 rounded-control bg-primary hover:brightness-110 text-white text-xs sm:text-small font-display font-bold shadow-card transition cursor-pointer ${focusClass}`}
                >
                  <span>Suivant</span>
                  <ChevronRight className="h-4 w-4" aria-hidden />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleDismiss}
                  className={`min-h-11 inline-flex items-center gap-1.5 px-4 py-2 rounded-control bg-primary hover:brightness-110 text-white text-xs sm:text-small font-display font-bold shadow-card transition cursor-pointer ${focusClass}`}
                >
                  <span>Découvrir Tout près !</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
