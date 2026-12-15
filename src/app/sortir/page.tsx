"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Calendar,
  Clock,
  Euro,
  MapPin,
  Search,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useLocalisation } from "@/lib/useLocalisation";
import type { ToutPresEvent } from "@/types/event";

type PeriodeFiltre = "tous" | "aujourd-hui" | "weekend" | "avenir";

const focusClass =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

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

function formatDateFr(dateStr: string): string {
  const d = new Date(`${dateStr}T12:00:00`);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString("fr-FR", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

function isWeekendDate(dateStr: string): boolean {
  const d = new Date(`${dateStr}T12:00:00`);
  if (Number.isNaN(d.getTime())) return false;
  const day = d.getDay();
  return day === 0 || day === 6;
}

export default function SortirPage() {
  const { localisation, attacheTerritoriale } = useLocalisation();

  const [events, setEvents] = useState<ToutPresEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [periode, setPeriode] = useState<PeriodeFiltre>("tous");
  const [gratuitOnly, setGratuitOnly] = useState(false);
  const [familleOnly, setFamilleOnly] = useState(false);
  const [rayonKm, setRayonKm] = useState<number>(35);
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const qParam = params.get("q");
    const pParam = params.get("periode") as PeriodeFiltre | null;
    if (qParam) setQuery(qParam);
    if (
      pParam &&
      ["tous", "aujourd-hui", "weekend", "avenir"].includes(pParam)
    ) {
      setPeriode(pParam);
    }
  }, []);

  useEffect(() => {
    if (!supabase) {
      setErrorMsg(
        "La connexion Supabase n'est pas encore configurée (NEXT_PUBLIC_SUPABASE_URL / ANON_KEY)."
      );
      setLoading(false);
      return;
    }

    let cancelled = false;

    async function fetchEvents() {
      setLoading(true);
      setErrorMsg(null);
      try {
        const todayIso = new Date().toISOString().slice(0, 10);
        const { data, error } = await supabase!
          .from("events")
          .select(
            "id, slug, title, description, start_date, end_date, start_time, end_time, schedule_details, commune_insee, commune_name, venue_name, address, latitude, longitude, is_exact_location, is_free, price_details, price_info, price_min, is_family_friendly, is_featured, image_url, organizer_name, organizer_contact, status"
          )
          .or(`end_date.gte.${todayIso},and(end_date.is.null,start_date.gte.${todayIso})`)
          .order("start_date", { ascending: true })
          .limit(120);

        if (cancelled) return;

        if (error) {
          setErrorMsg("Impossible de charger les événements pour le moment.");
          setEvents([]);
        } else {
          setEvents((data as ToutPresEvent[]) || []);
        }
      } catch {
        if (!cancelled) {
          setErrorMsg("Erreur réseau lors du chargement des événements.");
          setEvents([]);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    fetchEvents();
    return () => {
      cancelled = true;
    };
  }, []);

  const filteredEvents = useMemo(() => {
    const todayIso = new Date().toISOString().slice(0, 10);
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
        if (ev._distKm !== null && ev._distKm > rayonKm) {
          return false;
        }
        if (gratuitOnly && !ev.is_free) {
          return false;
        }
        if (familleOnly && !ev.is_family_friendly) {
          return false;
        }
        if (periode === "aujourd-hui") {
          const end = ev.end_date || ev.start_date;
          if (!(ev.start_date <= todayIso && end >= todayIso)) return false;
        } else if (periode === "weekend") {
          if (!isWeekendDate(ev.start_date)) return false;
        } else if (periode === "avenir") {
          if (ev.start_date < todayIso) return false;
        }

        if (q) {
          const hay = [
            ev.title,
            ev.description,
            ev.commune_name,
            ev.venue_name,
            ev.organizer_name,
          ]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }

        return true;
      })
      .sort((a, b) => {
        if (a.start_date !== b.start_date) {
          return a.start_date.localeCompare(b.start_date);
        }
        if (a._distKm !== null && b._distKm !== null) {
          return a._distKm - b._distKm;
        }
        return 0;
      });
  }, [
    events,
    localisation.lat,
    localisation.lon,
    rayonKm,
    gratuitOnly,
    familleOnly,
    periode,
    query,
  ]);

  return (
    <div className="bg-sable text-ink">
      <div className="max-w-7xl lg:max-w-[1440px] mx-auto px-4 lg:px-8 pt-4 pb-8 space-y-5">
        <section className="rounded-card border border-line bg-surface p-4 lg:p-6 shadow-card space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1 className="font-display text-h2 lg:text-h1 font-extrabold text-ink">
                Sortir & Agenda autour de {localisation.commune}
              </h1>
              {attacheTerritoriale && (
                <p className="text-xs sm:text-small text-ink-soft">
                  {attacheTerritoriale} • Rayon de {rayonKm} km
                </p>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {[20, 35, 60].map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRayonKm(r)}
                  className={`min-h-9 px-3 rounded-control text-xs font-display font-bold border transition cursor-pointer ${focusClass} ${
                    rayonKm === r
                      ? "bg-amber text-white border-amber"
                      : "bg-sable text-ink border-line hover:border-amber"
                  }`}
                >
                  {r} km
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                ["tous", "Toutes les dates"],
                ["aujourd-hui", "Aujourd'hui"],
                ["weekend", "Ce week-end"],
                ["avenir", "À venir"],
              ] as [PeriodeFiltre, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setPeriode(key)}
                className={`min-h-9 px-3.5 rounded-full text-xs font-display font-bold border transition cursor-pointer ${focusClass} ${
                  periode === key
                    ? "bg-primary text-white border-primary"
                    : "bg-sable text-ink border-line hover:border-primary"
                }`}
              >
                {label}
              </button>
            ))}

            <button
              type="button"
              onClick={() => setGratuitOnly((v) => !v)}
              className={`min-h-9 inline-flex items-center gap-1.5 px-3.5 rounded-full text-xs font-display font-bold border transition cursor-pointer ${focusClass} ${
                gratuitOnly
                  ? "bg-territoire text-white border-territoire"
                  : "bg-sable text-ink border-line hover:border-territoire"
              }`}
            >
              <Euro className="w-3.5 h-3.5" aria-hidden />
              <span>Gratuit</span>
            </button>

            <button
              type="button"
              onClick={() => setFamilleOnly((v) => !v)}
              className={`min-h-9 inline-flex items-center gap-1.5 px-3.5 rounded-full text-xs font-display font-bold border transition cursor-pointer ${focusClass} ${
                familleOnly
                  ? "bg-balades text-white border-balades"
                  : "bg-sable text-ink border-line hover:border-balades"
              }`}
            >
              <Users className="w-3.5 h-3.5" aria-hidden />
              <span>Famille</span>
            </button>
          </div>

          <div className="relative flex items-center">
            <Search
              className="w-4 h-4 text-ink-soft absolute left-3.5 pointer-events-none"
              aria-hidden
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filtrer par mot-clé, commune, lieu (ex. Moreuil, concert, marché)..."
              aria-label="Filtrer les événements"
              className={`w-full min-h-10 pl-10 pr-9 rounded-control bg-sable text-ink placeholder:text-ink-soft text-xs sm:text-small border border-line ${focusClass}`}
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Effacer le filtre"
                className={`p-1 rounded text-ink-soft hover:text-ink absolute right-2.5 cursor-pointer ${focusClass}`}
              >
                <X className="w-4 h-4" aria-hidden />
              </button>
            )}
          </div>
        </section>

        {loading && (
          <div className="rounded-card border border-line bg-surface p-6 text-center text-small text-ink-soft shadow-card">
            Chargement des sorties autour de {localisation.commune}...
          </div>
        )}

        {!loading && errorMsg && (
          <div className="rounded-card border border-danger/30 bg-surface p-6 text-center text-small text-danger shadow-card">
            {errorMsg}
          </div>
        )}

        {!loading && !errorMsg && filteredEvents.length === 0 && (
          <div className="rounded-card border border-line bg-surface p-6 text-center space-y-2 shadow-card">
            <p className="font-display text-card font-bold text-ink">
              Aucun événement trouvé dans ce périmètre
            </p>
            <p className="text-xs sm:text-small text-ink-soft">
              Essaie d&apos;élargir le rayon (ex. 60 km), de changer de commune
              dans le bandeau ou de réinitialiser les filtres.
            </p>
          </div>
        )}

        {!loading && !errorMsg && filteredEvents.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 lg:gap-6">
            {filteredEvents.map((ev) => (
              <article
                key={ev.id}
                className="rounded-card border border-line bg-surface shadow-card overflow-hidden flex flex-col justify-between"
              >
                <div>
                  {ev.image_url && (
                    <div className="h-44 w-full bg-sable overflow-hidden border-b border-line">
                      <img
                        src={ev.image_url}
                        alt={ev.title}
                        className="w-full h-full object-cover"
                      />
                    </div>
                  )}

                  <div className="p-4 lg:p-5 space-y-2.5">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs font-display font-bold">
                      <span className="inline-flex items-center gap-1 rounded-full bg-agenda-tint text-amber-ink px-2.5 py-0.5">
                        <Calendar className="w-3.5 h-3.5" aria-hidden />
                        {formatDateFr(ev.start_date)}
                      </span>

                      {ev.start_time && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-sable border border-line text-ink-soft px-2.5 py-0.5">
                          <Clock className="w-3.5 h-3.5" aria-hidden />
                          {ev.start_time.slice(0, 5)}
                        </span>
                      )}

                      {ev.is_free && (
                        <span className="rounded-full bg-territoire-tint text-territoire px-2.5 py-0.5">
                          Gratuit
                        </span>
                      )}

                      {ev.is_featured && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-primary-tint text-primary px-2.5 py-0.5">
                          <Sparkles className="w-3 h-3" aria-hidden />
                          À la une
                        </span>
                      )}
                    </div>

                    <h2 className="font-display text-card font-extrabold text-ink leading-snug">
                      {ev.title}
                    </h2>

                    {ev.description && (
                      <p className="text-xs sm:text-small text-ink-soft line-clamp-3">
                        {ev.description}
                      </p>
                    )}
                  </div>
                </div>

                <div className="px-4 lg:px-5 pb-4 pt-2 border-t border-line/70 flex items-center justify-between gap-2 text-xs text-ink-soft">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <MapPin
                      className="w-4 h-4 text-primary shrink-0"
                      aria-hidden
                    />
                    <span className="truncate font-medium text-ink">
                      {[ev.venue_name, ev.commune_name]
                        .filter(Boolean)
                        .join(" • ") || "Lieu à préciser"}
                    </span>
                  </div>

                  {typeof ev._distKm === "number" && (
                    <span className="shrink-0 font-display font-bold text-primary">
                      {Math.round(ev._distKm)} km
                    </span>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
