"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Calendar,
  CalendarPlus,
  Clock,
  CloudRain,
  Compass,
  ExternalLink,
  Mail,
  MapPin,
  Navigation,
  Phone,
  Search,
  Sparkles,
  Tag,
  X,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useLocalisation } from "@/lib/useLocalisation";
import type { EventCategory, ToutPresEvent } from "@/types/event";

type PeriodeFiltre =
  | "tous"
  | "aujourd-hui"
  | "demain"
  | "weekend"
  | "semaine"
  | "mois";

const focusClass =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

const PAGE_SIZE = 24;

function distanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getIsoOffset(daysOffset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + daysOffset);
  return d.toISOString().slice(0, 10);
}

function formatBadgeDates(startDate: string, endDate: string): {
  top: string;
  bottom: string;
} {
  const s = new Date(`${startDate}T12:00:00`);
  const e = new Date(`${(endDate || startDate)}T12:00:00`);
  if (Number.isNaN(s.getTime())) {
    return { top: startDate, bottom: "" };
  }
  const sDay = s.getDate();
  const sMonth = s
    .toLocaleDateString("fr-FR", { month: "short" })
    .replace(".", "")
    .toUpperCase();

  if (!endDate || endDate === startDate || Number.isNaN(e.getTime())) {
    const weekday = s
      .toLocaleDateString("fr-FR", { weekday: "short" })
      .replace(".", "")
      .toUpperCase();
    return { top: `${weekday} ${sDay}`, bottom: sMonth };
  }

  const eDay = e.getDate();
  const eMonth = e
    .toLocaleDateString("fr-FR", { month: "short" })
    .replace(".", "")
    .toUpperCase();

  return {
    top: `${sDay} ${sMonth}`,
    bottom: `AU ${eDay} ${eMonth}`,
  };
}

function formatDateLongue(dateStr: string): string {
  const d = new Date(`${dateStr}T12:00:00`);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function isPlanBMeteo(ev: ToutPresEvent): boolean {
  const env = (ev.location_environment || "").toLowerCase();
  if (env === "indoor" || env === "interieur" || env === "mixed") {
    return true;
  }
  const text = [ev.title, ev.description, ev.venue_name]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return /(musée|musee|exposition|expo|cinéma|cinema|théâtre|theatre|salle|médiathèque|mediatheque|bibliothèque|bibliotheque|concert|atelier|église|eglise|gymnase|evs|foyer)/.test(
    text
  );
}

function slugify(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export default function SortirPage() {
  const { localisation, attacheTerritoriale } = useLocalisation();

  const [events, setEvents] = useState<ToutPresEvent[]>([]);
  const [categories, setCategories] = useState<EventCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Raccourcis & filtres
  const [autourDeMoi, setAutourDeMoi] = useState(false);
  const [planBMeteo, setPlanBMeteo] = useState(false);
  const [periode, setPeriode] = useState<PeriodeFiltre>("tous");
  const [selectedCategory, setSelectedCategory] = useState<string>("tous");
  const [selectedCommune, setSelectedCommune] = useState<string>("toutes");
  const [dateExacte, setDateExacte] = useState<string>("");
  const [gratuitOnly, setGratuitOnly] = useState(false);
  const [query, setQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  // Modales : Détail événement / Sortie surprise / Proposer un événement
  const [selectedEvent, setSelectedEvent] = useState<ToutPresEvent | null>(
    null
  );
  const [surpriseEvent, setSurpriseEvent] = useState<ToutPresEvent | null>(
    null
  );
  const [showProposer, setShowProposer] = useState(false);

  // Formulaire de proposition d'événement
  const [propTitle, setPropTitle] = useState("");
  const [propDate, setPropDate] = useState("");
  const [propEndDate, setPropEndDate] = useState("");
  const [propTime, setPropTime] = useState("");
  const [propCommune, setPropCommune] = useState("");
  const [propVenue, setPropVenue] = useState("");
  const [propDesc, setPropDesc] = useState("");
  const [propFree, setPropFree] = useState(true);
  const [propOrganizer, setPropOrganizer] = useState("");
  const [propContact, setPropContact] = useState("");
  const [propSending, setPropSending] = useState(false);
  const [propFeedback, setPropFeedback] = useState<string | null>(null);

  // Lecture des paramètres d'URL éventuels (?periode=weekend, ?q=...)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const qParam = params.get("q");
    const pParam = params.get("periode") as PeriodeFiltre | null;
    if (qParam) setQuery(qParam);
    if (
      pParam &&
      ["tous", "aujourd-hui", "demain", "weekend", "semaine", "mois"].includes(
        pParam
      )
    ) {
      setPeriode(pParam);
    }
  }, []);

  // Chargement des catégories + événements publiés depuis Supabase
  useEffect(() => {
    if (!supabase) {
      setErrorMsg(
        "La connexion Supabase n'est pas configurée (NEXT_PUBLIC_SUPABASE_URL / ANON_KEY)."
      );
      setLoading(false);
      return;
    }

    let cancelled = false;

    async function loadData() {
      setLoading(true);
      setErrorMsg(null);
      try {
        const todayIso = getIsoOffset(0);

        const [catRes, evRes] = await Promise.all([
          supabase!
            .from("categories")
            .select("id, slug, name, icon, color, display_order")
            .order("display_order", { ascending: true }),
          supabase!
            .from("events")
            .select(
              `
              id, slug, title, description, start_date, end_date,
              start_time, end_time, schedule_details,
              commune_insee, commune_name, venue_name, address,
              latitude, longitude, is_exact_location,
              is_free, price_details, price_info, price_min,
              is_family_friendly, location_environment, is_featured,
              image_url, image_copyright, official_url,
              organizer_name, organizer_contact, status,
              event_categories (
                categories ( id, slug, name, icon, color, display_order )
              )
            `
            )
            .gte("end_date", todayIso)
            .neq("status", "rejected")
            .neq("status", "archived")
            .order("start_date", { ascending: true })
            .limit(400),
        ]);

        if (cancelled) return;

        if (!catRes.error && catRes.data) {
          setCategories(catRes.data as EventCategory[]);
        }

        if (evRes.error) {
          setErrorMsg("Impossible de charger l'agenda pour le moment.");
          setEvents([]);
        } else {
          const normalized: ToutPresEvent[] = (evRes.data || []).map(
            (row: Record<string, unknown>) => {
              const rawLinks = Array.isArray(row.event_categories)
                ? row.event_categories
                : [];
              const cats: EventCategory[] = rawLinks
                .map((link: Record<string, unknown>) => link.categories)
                .filter(Boolean) as EventCategory[];

              return {
                ...(row as unknown as ToutPresEvent),
                categories: cats,
              };
            }
          );
          setEvents(normalized);
        }
      } catch {
        if (!cancelled) {
          setErrorMsg("Erreur réseau lors du chargement des événements.");
          setEvents([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadData();
    return () => {
      cancelled = true;
    };
  }, []);

  // Liste des communes distinctes présentes dans l'agenda
  const communesDisponibles = useMemo(() => {
    const map = new Map<string, number>();
    for (const ev of events) {
      if (!ev.commune_name) continue;
      const nom = ev.commune_name.trim();
      map.set(nom, (map.get(nom) || 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) =>
      a[0].localeCompare(b[0], "fr")
    );
  }, [events]);

  // Filtrage complet
  const filteredEvents = useMemo(() => {
    const todayIso = getIsoOffset(0);
    const tomorrowIso = getIsoOffset(1);
    const in7DaysIso = getIsoOffset(7);
    const currentMonthPrefix = todayIso.slice(0, 7);
    const q = query.trim().toLowerCase();

    return events
      .map((ev) => {
        const hasCoords =
          typeof ev.latitude === "number" && typeof ev.longitude === "number";
        const dist = hasCoords
          ? distanceKm(
              localisation.lat,
              localisation.lon,
              ev.latitude!,
              ev.longitude!
            )
          : null;
        return { ...ev, _distKm: dist };
      })
      .filter((ev) => {
        // Raccourci "Autour de moi" : <= 25 km
        if (autourDeMoi) {
          if (ev._distKm === null || ev._distKm > 25) return false;
        }

        // Raccourci "Plan B météo" : lieux couverts / abrités
        if (planBMeteo && !isPlanBMeteo(ev)) {
          return false;
        }

        // Filtre commune
        if (
          selectedCommune !== "toutes" &&
          ev.commune_name?.trim().toLowerCase() !==
            selectedCommune.toLowerCase()
        ) {
          return false;
        }

        // Filtre date exacte
        if (dateExacte) {
          const end = ev.end_date || ev.start_date;
          if (!(ev.start_date <= dateExacte && end >= dateExacte)) return false;
        }

        // Pastilles temporelles
        const end = ev.end_date || ev.start_date;
        if (periode === "aujourd-hui") {
          if (!(ev.start_date <= todayIso && end >= todayIso)) return false;
        } else if (periode === "demain") {
          if (!(ev.start_date <= tomorrowIso && end >= tomorrowIso))
            return false;
        } else if (periode === "weekend") {
          // Prochain samedi / dimanche dans les 7 jours
          const now = new Date();
          const day = now.getDay();
          const diffSat = day === 0 ? -1 : 6 - day;
          const satIso = getIsoOffset(diffSat);
          const sunIso = getIsoOffset(diffSat + 1);
          const overlapsWeekend = ev.start_date <= sunIso && end >= satIso;
          if (!overlapsWeekend) return false;
        } else if (periode === "semaine") {
          if (!(ev.start_date <= in7DaysIso && end >= todayIso)) return false;
        } else if (periode === "mois") {
          if (
            !ev.start_date.startsWith(currentMonthPrefix) &&
            !end.startsWith(currentMonthPrefix)
          ) {
            return false;
          }
        }

        // Filtre catégorie
        if (selectedCategory !== "tous") {
          const matchCat = ev.categories.some(
            (c) => c.slug === selectedCategory
          );
          if (!matchCat) return false;
        }

        // Filtre gratuit
        if (gratuitOnly && !ev.is_free) {
          return false;
        }

        // Recherche texte
        if (q) {
          const hay = [
            ev.title,
            ev.description,
            ev.commune_name,
            ev.venue_name,
            ev.organizer_name,
            ...ev.categories.map((c) => c.name),
          ]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }

        return true;
      })
      .sort((a, b) => {
        if (autourDeMoi && a._distKm !== null && b._distKm !== null) {
          if (Math.abs(a._distKm - b._distKm) > 1) {
            return a._distKm - b._distKm;
          }
        }
        return a.start_date.localeCompare(b.start_date);
      });
  }, [
    events,
    localisation.lat,
    localisation.lon,
    autourDeMoi,
    planBMeteo,
    selectedCommune,
    dateExacte,
    periode,
    selectedCategory,
    gratuitOnly,
    query,
  ]);

  const visibleEvents = useMemo(
    () => filteredEvents.slice(0, visibleCount),
    [filteredEvents, visibleCount]
  );

  function lancerSortieSurprise() {
    const pool = filteredEvents.length > 0 ? filteredEvents : events;
    if (pool.length === 0) return;
    const random = pool[Math.floor(Math.random() * pool.length)];
    setSurpriseEvent(random);
  }

  function resetAllFilters() {
    setAutourDeMoi(false);
    setPlanBMeteo(false);
    setPeriode("tous");
    setSelectedCategory("tous");
    setSelectedCommune("toutes");
    setDateExacte("");
    setGratuitOnly(false);
    setQuery("");
    setVisibleCount(PAGE_SIZE);
  }

  async function handleProposerSubmit(e: FormEvent) {
    e.preventDefault();
    if (!supabase || !propTitle.trim() || !propDate || !propCommune.trim())
      return;

    setPropSending(true);
    setPropFeedback(null);

    try {
      const slug = `${propDate}-${slugify(propCommune)}-${slugify(
        propTitle
      )}-${Math.floor(1000 + Math.random() * 9000)}`;

      const { error } = await supabase.from("events").insert({
        slug,
        title: propTitle.trim(),
        description:
          propDesc.trim() ||
          `Événement proposé par un habitant à ${propCommune.trim()}.`,
        start_date: propDate,
        end_date: propEndDate || propDate,
        start_time: propTime ? `${propTime}:00` : null,
        commune_name: propCommune.trim(),
        venue_name: propVenue.trim() || null,
        is_free: propFree,
        price_info: propFree ? "Gratuit" : null,
        organizer_name: propOrganizer.trim() || null,
        organizer_contact: propContact.trim() || null,
        status: "to_verify",
        manual_override: true,
      });

      if (error) {
        setPropFeedback(
          "Impossible d'enregistrer votre proposition pour le moment. Vérifiez les champs."
        );
      } else {
        setPropFeedback(
          "Merci ! Votre événement a bien été transmis et sera publié après vérification."
        );
        setPropTitle("");
        setPropDate("");
        setPropEndDate("");
        setPropTime("");
        setPropVenue("");
        setPropDesc("");
        setPropOrganizer("");
        setPropContact("");
      }
    } catch {
      setPropFeedback("Erreur réseau lors de l'envoi.");
    } finally {
      setPropSending(false);
    }
  }

  return (
    <div className="bg-sable text-ink">
      {/* En-tête éditorial façon sortir.toutpres.org */}
      <section className="bg-gradient-to-r from-primary via-meteo to-territoire text-white border-b border-primary/20">
        <div className="max-w-7xl lg:max-w-[1440px] mx-auto px-4 lg:px-8 py-6 lg:py-8">
          <h1 className="font-display text-2xl sm:text-3xl lg:text-4xl font-extrabold tracking-tight">
            L&apos;agenda des événements
          </h1>
          <p className="text-xs sm:text-sm lg:text-base text-white/90 mt-1.5">
            Réderies, marchés, festivals, concerts, expositions, balades … il
            se passe toujours quelque chose
            {attacheTerritoriale ? ` (${attacheTerritoriale})` : ""} !
          </p>
        </div>
      </section>

      <div className="max-w-7xl lg:max-w-[1440px] mx-auto px-4 lg:px-8 py-5 space-y-5">
        {/* Ligne 1 : Raccourcis intelligents + bouton + Proposer un événement */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setAutourDeMoi((v) => !v);
                setVisibleCount(PAGE_SIZE);
              }}
              className={`min-h-9 inline-flex items-center gap-1.5 px-3.5 rounded-full text-xs font-display font-bold border transition cursor-pointer ${focusClass} ${
                autourDeMoi
                  ? "bg-primary text-white border-primary shadow-xs"
                  : "bg-surface text-ink border-line hover:border-primary"
              }`}
            >
              <Navigation className="w-3.5 h-3.5" aria-hidden />
              <span>Autour de moi ({localisation.commune})</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setPeriode((p) => (p === "weekend" ? "tous" : "weekend"));
                setVisibleCount(PAGE_SIZE);
              }}
              className={`min-h-9 inline-flex items-center gap-1.5 px-3.5 rounded-full text-xs font-display font-bold border transition cursor-pointer ${focusClass} ${
                periode === "weekend"
                  ? "bg-amber text-white border-amber shadow-xs"
                  : "bg-surface text-ink border-line hover:border-amber"
              }`}
            >
              <Calendar className="w-3.5 h-3.5 text-amber" aria-hidden />
              <span>Ce week-end</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setPlanBMeteo((v) => !v);
                setVisibleCount(PAGE_SIZE);
              }}
              className={`min-h-9 inline-flex items-center gap-1.5 px-3.5 rounded-full text-xs font-display font-bold border transition cursor-pointer ${focusClass} ${
                planBMeteo
                  ? "bg-meteo text-white border-meteo shadow-xs"
                  : "bg-surface text-ink border-line hover:border-meteo"
              }`}
            >
              <CloudRain className="w-3.5 h-3.5 text-meteo" aria-hidden />
              <span>Plan B météo</span>
            </button>

            <button
              type="button"
              onClick={lancerSortieSurprise}
              disabled={events.length === 0}
              className={`min-h-9 inline-flex items-center gap-1.5 px-3.5 rounded-full text-xs font-display font-bold border border-line bg-surface text-ink hover:border-amber hover:bg-agenda-tint/50 disabled:opacity-50 transition cursor-pointer ${focusClass}`}
            >
              <Sparkles className="w-3.5 h-3.5 text-amber" aria-hidden />
              <span>Sortie surprise</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              setPropCommune(localisation.commune);
              setPropFeedback(null);
              setShowProposer(true);
            }}
            className={`min-h-10 inline-flex items-center gap-1.5 px-4 rounded-full bg-primary text-white text-xs font-display font-extrabold shadow-xs hover:brightness-95 transition cursor-pointer ${focusClass}`}
          >
            <CalendarPlus className="w-4 h-4" aria-hidden />
            <span>+ Proposer un événement</span>
          </button>
        </div>

        {/* Ligne 2 : Barre de recherche + Commune + Date */}
        <section className="rounded-card border border-line bg-surface p-3.5 sm:p-4 shadow-card">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 sm:gap-3">
            {/* Mot-clé */}
            <div className="relative flex items-center">
              <Search
                className="w-4 h-4 text-ink-soft absolute left-3.5 pointer-events-none"
                aria-hidden
              />
              <input
                type="search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setVisibleCount(PAGE_SIZE);
                }}
                placeholder="Mot-clé (ex: réderie, concert, baie...)"
                aria-label="Mot-clé"
                className={`w-full min-h-10 pl-10 pr-8 rounded-control bg-sable text-ink placeholder:text-ink-soft text-xs sm:text-small border border-line ${focusClass}`}
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label="Effacer le mot-clé"
                  className="p-1 text-ink-soft hover:text-ink absolute right-2 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" aria-hidden />
                </button>
              )}
            </div>

            {/* Sélecteur de commune */}
            <div className="relative flex items-center">
              <MapPin
                className="w-4 h-4 text-primary absolute left-3.5 pointer-events-none"
                aria-hidden
              />
              <select
                value={selectedCommune}
                onChange={(e) => {
                  setSelectedCommune(e.target.value);
                  setVisibleCount(PAGE_SIZE);
                }}
                aria-label="Filtrer par commune"
                className={`w-full min-h-10 pl-10 pr-3 rounded-control bg-sable text-ink text-xs sm:text-small border border-line cursor-pointer ${focusClass}`}
              >
                <option value="toutes">
                  Toutes les communes ({communesDisponibles.length})
                </option>
                {communesDisponibles.map(([nom, count]) => (
                  <option key={nom} value={nom}>
                    {nom} ({count})
                  </option>
                ))}
              </select>
            </div>

            {/* Sélecteur de date */}
            <div className="relative flex items-center">
              <Calendar
                className="w-4 h-4 text-amber absolute left-3.5 pointer-events-none"
                aria-hidden
              />
              <input
                type="date"
                value={dateExacte}
                onChange={(e) => {
                  setDateExacte(e.target.value);
                  if (e.target.value) setPeriode("tous");
                  setVisibleCount(PAGE_SIZE);
                }}
                aria-label="Choisir une date"
                className={`w-full min-h-10 pl-10 pr-3 rounded-control bg-sable text-ink text-xs sm:text-small border border-line ${focusClass}`}
              />
            </div>
          </div>
        </section>

        {/* Ligne 3 : Pastilles temporelles */}
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              ["tous", "Tout l'agenda"],
              ["aujourd-hui", "Aujourd'hui"],
              ["demain", "Demain"],
              ["weekend", "Ce week-end"],
              ["semaine", "Cette semaine"],
              ["mois", "Ce mois-ci"],
            ] as [PeriodeFiltre, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                setPeriode(key);
                setDateExacte("");
                setVisibleCount(PAGE_SIZE);
              }}
              className={`min-h-9 px-3.5 rounded-full text-xs font-display font-bold border transition cursor-pointer ${focusClass} ${
                periode === key && !dateExacte
                  ? "bg-amber text-white border-amber shadow-xs"
                  : "bg-surface text-ink border-line hover:border-amber"
              }`}
            >
              {label}
            </button>
          ))}

          <button
            type="button"
            onClick={() => {
              setGratuitOnly((v) => !v);
              setVisibleCount(PAGE_SIZE);
            }}
            className={`min-h-9 px-3.5 rounded-full text-xs font-display font-bold border transition cursor-pointer ${focusClass} ${
              gratuitOnly
                ? "bg-territoire text-white border-territoire shadow-xs"
                : "bg-surface text-ink border-line hover:border-territoire"
            }`}
          >
            Gratuit uniquement
          </button>
        </div>

        {/* Ligne 4 : Pastilles de catégories (dynamiques depuis Supabase) */}
        {categories.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setSelectedCategory("tous");
                setVisibleCount(PAGE_SIZE);
              }}
              className={`min-h-8 px-3.5 rounded-full text-xs font-display font-bold border transition cursor-pointer ${focusClass} ${
                selectedCategory === "tous"
                  ? "bg-primary text-white border-primary shadow-xs"
                  : "bg-primary-tint/50 text-ink border-line hover:border-primary"
              }`}
            >
              Tous
            </button>

            {categories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => {
                  setSelectedCategory(
                    selectedCategory === cat.slug ? "tous" : cat.slug
                  );
                  setVisibleCount(PAGE_SIZE);
                }}
                className={`min-h-8 px-3.5 rounded-full text-xs font-display font-bold border transition cursor-pointer ${focusClass} ${
                  selectedCategory === cat.slug
                    ? "bg-primary text-white border-primary shadow-xs"
                    : "bg-primary-tint/40 text-ink border-line hover:border-primary"
                }`}
              >
                {cat.name}
              </button>
            ))}
          </div>
        )}

        {/* Compteur d'événements */}
        {!loading && !errorMsg && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <h2 className="font-display text-lg sm:text-xl font-extrabold text-ink">
              Prochains événements ({filteredEvents.length})
            </h2>
            {filteredEvents.length > 0 && (
              <span className="text-xs text-ink-soft font-medium">
                {visibleEvents.length} affichés sur {filteredEvents.length}
              </span>
            )}
          </div>
        )}

        {/* États chargement / erreur / vide */}
        {loading && (
          <div className="rounded-card border border-line bg-surface p-8 text-center text-small text-ink-soft shadow-card">
            Chargement de l&apos;agenda...
          </div>
        )}

        {!loading && errorMsg && (
          <div className="rounded-card border border-danger/30 bg-surface p-6 text-center text-small text-danger shadow-card">
            {errorMsg}
          </div>
        )}

        {!loading && !errorMsg && filteredEvents.length === 0 && (
          <div className="rounded-card border border-line bg-surface p-8 text-center space-y-3 shadow-card">
            <p className="font-display text-card font-bold text-ink">
              Aucun événement ne correspond à ces filtres
            </p>
            <button
              type="button"
              onClick={resetAllFilters}
              className={`min-h-9 inline-flex items-center gap-1.5 px-4 rounded-full bg-primary text-white text-xs font-display font-bold cursor-pointer ${focusClass}`}
            >
              Réinitialiser tous les filtres
            </button>
          </div>
        )}

        {/* Grille des cartes façon sortir.toutpres.org */}
        {!loading && !errorMsg && visibleEvents.length > 0 && (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 lg:gap-6">
              {visibleEvents.map((ev) => {
                const badgeDate = formatBadgeDates(ev.start_date, ev.end_date);
                const mainCat = ev.categories[0]?.name;

                return (
                  <article
                    key={ev.id}
                    onClick={() => setSelectedEvent(ev)}
                    className="group rounded-card border border-line bg-surface shadow-card hover:border-primary/60 transition overflow-hidden flex flex-col justify-between cursor-pointer"
                  >
                    {/* Visuel + badges superposés */}
                    <div className="relative h-44 w-full bg-gradient-to-br from-primary/15 via-meteo/15 to-amber/15 overflow-hidden border-b border-line">
                      {ev.image_url ? (
                        <img
                          src={ev.image_url}
                          alt={ev.title}
                          className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-300"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-primary/40">
                          <Compass className="w-10 h-10" aria-hidden />
                        </div>
                      )}

                      {/* Badge catégorie en haut à gauche */}
                      {mainCat && (
                        <span className="absolute top-2.5 left-2.5 max-w-[68%] truncate rounded-full bg-white/95 text-ink px-2.5 py-1 text-[11px] font-display font-extrabold shadow-xs">
                          {mainCat}
                        </span>
                      )}

                      {/* Badge Gratuit en haut à droite */}
                      {ev.is_free && (
                        <span className="absolute top-2.5 right-2.5 rounded-full bg-territoire text-white px-2.5 py-1 text-[11px] font-display font-extrabold shadow-xs">
                          Gratuit
                        </span>
                      )}
                    </div>

                    {/* Pied de carte avec vignette date à gauche + commune & titre à droite */}
                    <div className="p-3.5 sm:p-4 flex items-start gap-3 flex-1">
                      <div className="shrink-0 w-16 rounded-control bg-agenda-tint border border-amber/30 px-1.5 py-2 text-center">
                        <span className="block text-[10px] font-display font-extrabold text-amber-ink leading-tight">
                          {badgeDate.top}
                        </span>
                        {badgeDate.bottom && (
                          <span className="block text-[10px] font-display font-bold text-amber-ink/90 leading-tight mt-0.5">
                            {badgeDate.bottom}
                          </span>
                        )}
                      </div>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center justify-between gap-2 text-[11px] font-display font-extrabold uppercase tracking-wide text-ink-soft">
                          <span className="inline-flex items-center gap-1 truncate">
                            <MapPin
                              className="w-3.5 h-3.5 text-primary shrink-0"
                              aria-hidden
                            />
                            {ev.commune_name}
                          </span>
                          {typeof ev._distKm === "number" && (
                            <span className="shrink-0 text-primary">
                              {Math.round(ev._distKm)} km
                            </span>
                          )}
                        </div>

                        <h3 className="font-display text-[15px] font-extrabold text-ink leading-snug line-clamp-2 group-hover:text-primary transition-colors">
                          {ev.title}
                        </h3>

                        {ev.venue_name && (
                          <p className="text-xs text-ink-soft truncate">
                            {ev.venue_name}
                          </p>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>

            {visibleEvents.length < filteredEvents.length && (
              <div className="pt-2 text-center">
                <button
                  type="button"
                  onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
                  className={`min-h-10 inline-flex items-center gap-2 px-5 rounded-full border border-line bg-surface text-xs font-display font-extrabold text-ink hover:border-primary shadow-card cursor-pointer ${focusClass}`}
                >
                  Afficher plus d&apos;événements (
                  {filteredEvents.length - visibleEvents.length} restants)
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* MODALE : Sortie surprise */}
      {surpriseEvent && (
        <div
          className="fixed inset-0 z-50 bg-ink/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setSurpriseEvent(null)}
        >
          <div
            className="w-full max-w-lg rounded-card bg-surface border border-line shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bg-gradient-to-r from-amber to-primary text-white px-5 py-3.5 flex items-center justify-between">
              <div className="flex items-center gap-2 font-display font-extrabold text-sm">
                <Sparkles className="w-4 h-4" aria-hidden />
                <span>Idée de sortie surprise !</span>
              </div>
              <button
                type="button"
                onClick={() => setSurpriseEvent(null)}
                className="p-1 rounded-full hover:bg-white/15 cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {surpriseEvent.image_url && (
              <img
                src={surpriseEvent.image_url}
                alt={surpriseEvent.title}
                className="w-full h-48 object-cover border-b border-line"
              />
            )}

            <div className="p-5 space-y-3">
              <p className="text-xs font-display font-bold text-amber-ink">
                {formatDateLongue(surpriseEvent.start_date)} •{" "}
                {surpriseEvent.commune_name}
              </p>
              <h3 className="font-display text-lg font-extrabold text-ink">
                {surpriseEvent.title}
              </h3>
              <p className="text-xs sm:text-small text-ink-soft line-clamp-4">
                {surpriseEvent.description}
              </p>

              <div className="pt-2 flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={lancerSortieSurprise}
                  className="min-h-9 px-3.5 rounded-full border border-line bg-sable text-xs font-display font-bold text-ink hover:border-amber cursor-pointer"
                >
                  Une autre idée
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const ev = surpriseEvent;
                    setSurpriseEvent(null);
                    setSelectedEvent(ev);
                  }}
                  className="min-h-9 px-4 rounded-full bg-primary text-white text-xs font-display font-extrabold cursor-pointer"
                >
                  Voir la fiche complète
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODALE : Fiche détaillée d'un événement */}
      {selectedEvent && (
        <div
          className="fixed inset-0 z-50 bg-ink/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setSelectedEvent(null)}
        >
          <div
            className="w-full max-w-2xl max-h-[88dvh] overflow-y-auto rounded-card bg-surface border border-line shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            {selectedEvent.image_url && (
              <div className="relative h-56 w-full bg-sable border-b border-line">
                <img
                  src={selectedEvent.image_url}
                  alt={selectedEvent.title}
                  className="w-full h-full object-cover"
                />
                <button
                  type="button"
                  onClick={() => setSelectedEvent(null)}
                  aria-label="Fermer la fiche"
                  className="absolute top-3 right-3 w-9 h-9 rounded-full bg-ink/70 text-white flex items-center justify-center hover:bg-ink cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            <div className="p-5 sm:p-6 space-y-4">
              {!selectedEvent.image_url && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => setSelectedEvent(null)}
                    aria-label="Fermer la fiche"
                    className="w-9 h-9 rounded-full bg-sable text-ink flex items-center justify-center border border-line cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                {selectedEvent.categories.map((cat) => (
                  <span
                    key={cat.id}
                    className="inline-flex items-center gap-1 rounded-full bg-primary-tint text-primary px-3 py-1 text-xs font-display font-bold"
                  >
                    <Tag className="w-3 h-3" aria-hidden />
                    {cat.name}
                  </span>
                ))}
                {selectedEvent.is_free && (
                  <span className="rounded-full bg-territoire-tint text-territoire px-3 py-1 text-xs font-display font-extrabold">
                    Gratuit
                  </span>
                )}
              </div>

              <h2 className="font-display text-xl sm:text-2xl font-extrabold text-ink">
                {selectedEvent.title}
              </h2>

              <div className="rounded-control bg-sable border border-line p-3.5 space-y-2 text-xs sm:text-small">
                <div className="flex items-start gap-2">
                  <Calendar
                    className="w-4 h-4 text-amber shrink-0 mt-0.5"
                    aria-hidden
                  />
                  <div>
                    <span className="font-bold text-ink">
                      {formatDateLongue(selectedEvent.start_date)}
                    </span>
                    {selectedEvent.end_date &&
                      selectedEvent.end_date !== selectedEvent.start_date && (
                        <span>
                          {" "}
                          au {formatDateLongue(selectedEvent.end_date)}
                        </span>
                      )}
                  </div>
                </div>

                {(selectedEvent.start_time ||
                  selectedEvent.schedule_details) && (
                  <div className="flex items-start gap-2">
                    <Clock
                      className="w-4 h-4 text-primary shrink-0 mt-0.5"
                      aria-hidden
                    />
                    <span>
                      {selectedEvent.schedule_details ||
                        `${selectedEvent.start_time?.slice(0, 5)}${
                          selectedEvent.end_time
                            ? ` - ${selectedEvent.end_time.slice(0, 5)}`
                            : ""
                        }`}
                    </span>
                  </div>
                )}

                <div className="flex items-start gap-2">
                  <MapPin
                    className="w-4 h-4 text-territoire shrink-0 mt-0.5"
                    aria-hidden
                  />
                  <span>
                    {[
                      selectedEvent.venue_name,
                      selectedEvent.address,
                      selectedEvent.commune_name,
                    ]
                      .filter(Boolean)
                      .join(" — ")}
                  </span>
                </div>

                {(selectedEvent.price_details || selectedEvent.price_info) && (
                  <div className="text-ink-soft">
                    <strong>Tarif :</strong>{" "}
                    {selectedEvent.price_details || selectedEvent.price_info}
                  </div>
                )}
              </div>

              <p className="text-xs sm:text-small text-ink leading-relaxed whitespace-pre-line">
                {selectedEvent.description}
              </p>

              {(selectedEvent.organizer_name ||
                selectedEvent.organizer_contact ||
                selectedEvent.official_url) && (
                <div className="pt-2 border-t border-line flex flex-wrap items-center justify-between gap-3 text-xs text-ink-soft">
                  <div className="space-y-1">
                    {selectedEvent.organizer_name && (
                      <p>
                        <strong>Organisateur :</strong>{" "}
                        {selectedEvent.organizer_name}
                      </p>
                    )}
                    {selectedEvent.organizer_contact && (
                      <p className="inline-flex items-center gap-1.5">
                        {selectedEvent.organizer_contact.includes("@") ? (
                          <Mail className="w-3.5 h-3.5 text-primary" />
                        ) : (
                          <Phone className="w-3.5 h-3.5 text-primary" />
                        )}
                        <span>{selectedEvent.organizer_contact}</span>
                      </p>
                    )}
                  </div>

                  {selectedEvent.official_url && (
                    <a
                      href={selectedEvent.official_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-9 inline-flex items-center gap-1.5 px-4 rounded-full bg-primary text-white font-display font-bold"
                    >
                      <span>Site / Billetterie</span>
                      <ExternalLink className="w-3.5 h-3.5" aria-hidden />
                    </a>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODALE : + Proposer un événement */}
      {showProposer && (
        <div
          className="fixed inset-0 z-50 bg-ink/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowProposer(false)}
        >
          <div
            className="w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-card bg-surface border border-line shadow-xl p-5 sm:p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-extrabold text-ink">
                Proposer un événement
              </h2>
              <button
                type="button"
                onClick={() => setShowProposer(false)}
                className="p-1.5 rounded-full bg-sable text-ink border border-line cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleProposerSubmit} className="space-y-3 text-xs">
              <div>
                <label className="block font-bold mb-1">
                  Titre de l&apos;événement *
                </label>
                <input
                  type="text"
                  required
                  value={propTitle}
                  onChange={(e) => setPropTitle(e.target.value)}
                  placeholder="Ex. Réderie de printemps, Concert à l'église..."
                  className="w-full min-h-9 px-3 rounded-control bg-sable border border-line"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-bold mb-1">Date début *</label>
                  <input
                    type="date"
                    required
                    value={propDate}
                    onChange={(e) => setPropDate(e.target.value)}
                    className="w-full min-h-9 px-3 rounded-control bg-sable border border-line"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">
                    Date fin (optionnel)
                  </label>
                  <input
                    type="date"
                    value={propEndDate}
                    onChange={(e) => setPropEndDate(e.target.value)}
                    className="w-full min-h-9 px-3 rounded-control bg-sable border border-line"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-bold mb-1">Commune *</label>
                  <input
                    type="text"
                    required
                    value={propCommune}
                    onChange={(e) => setPropCommune(e.target.value)}
                    className="w-full min-h-9 px-3 rounded-control bg-sable border border-line"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">Heure début</label>
                  <input
                    type="time"
                    value={propTime}
                    onChange={(e) => setPropTime(e.target.value)}
                    className="w-full min-h-9 px-3 rounded-control bg-sable border border-line"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold mb-1">
                  Lieu / Salle / Adresse
                </label>
                <input
                  type="text"
                  value={propVenue}
                  onChange={(e) => setPropVenue(e.target.value)}
                  placeholder="Salle des fêtes, place de la mairie..."
                  className="w-full min-h-9 px-3 rounded-control bg-sable border border-line"
                />
              </div>

              <div>
                <label className="block font-bold mb-1">Description</label>
                <textarea
                  rows={3}
                  value={propDesc}
                  onChange={(e) => setPropDesc(e.target.value)}
                  placeholder="Programme, horaires détaillés, tarifs..."
                  className="w-full p-3 rounded-control bg-sable border border-line"
                />
              </div>

              <label className="inline-flex items-center gap-2 font-bold cursor-pointer">
                <input
                  type="checkbox"
                  checked={propFree}
                  onChange={(e) => setPropFree(e.target.checked)}
                />
                <span>Entrée gratuite</span>
              </label>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-bold mb-1">Organisateur</label>
                  <input
                    type="text"
                    value={propOrganizer}
                    onChange={(e) => setPropOrganizer(e.target.value)}
                    className="w-full min-h-9 px-3 rounded-control bg-sable border border-line"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">
                    Contact (tél ou email)
                  </label>
                  <input
                    type="text"
                    value={propContact}
                    onChange={(e) => setPropContact(e.target.value)}
                    className="w-full min-h-9 px-3 rounded-control bg-sable border border-line"
                  />
                </div>
              </div>

              {propFeedback && (
                <p className="p-2.5 rounded-control bg-primary-tint text-primary font-bold">
                  {propFeedback}
                </p>
              )}

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowProposer(false)}
                  className="min-h-9 px-4 rounded-full border border-line bg-sable font-display font-bold cursor-pointer"
                >
                  Fermer
                </button>
                <button
                  type="submit"
                  disabled={propSending}
                  className="min-h-9 px-4 rounded-full bg-primary text-white font-display font-extrabold disabled:opacity-50 cursor-pointer"
                >
                  {propSending ? "Envoi..." : "Envoyer la proposition"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
