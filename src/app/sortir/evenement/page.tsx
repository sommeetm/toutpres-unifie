"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  ArrowLeft,
  Calendar,
  MapPin,
  Clock,
  Tag,
  ExternalLink,
  Share2,
  Navigation,
  Info,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import EventDescription from "@/components/EventDescription";

const EventMap = dynamic(() => import("@/components/EventMap"), {
  ssr: false,
  loading: () => (
    <div className="w-full h-[250px] sm:h-[290px] rounded-card bg-sable border border-line animate-pulse flex items-center justify-center text-small text-ink-soft">
      Chargement de la carte...
    </div>
  ),
});

interface EventDetailItem {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  start_date: string;
  end_date: string | null;
  start_time: string | null;
  end_time: string | null;
  commune_name: string;
  venue_name: string | null;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  is_free: boolean | null;
  price_info?: string | null;
  price_details?: string | null;
  price_min?: number | null;
  schedule_details?: string | null;
  image_url: string | null;
  official_url: string | null;
  source_url?: string | null;
  event_categories?: Array<{
    categories:
      | {
          id?: string | number;
          slug?: string;
          name?: string;
        }
      | Array<{
          id?: string | number;
          slug?: string;
          name?: string;
        }>
      | null;
  }>;
}

const SHARE_WORKER_URL = "https://og-somme.somme-etm.workers.dev";

function formatFullDateRange(startStr: string, endStr: string): string {
  const start = new Date(`${String(startStr || "").slice(0, 10)}T12:00:00`);
  const end = new Date(`${String(endStr || "").slice(0, 10)}T12:00:00`);
  const fmt = new Intl.DateTimeFormat("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });

  if (!startStr || !endStr || startStr === endStr) {
    return fmt.format(start);
  }
  return `Du ${fmt.format(start)} au ${fmt.format(end)}`;
}

function EventHeroBanner({
  title,
  subtitle,
}: {
  title: string;
  subtitle?: string;
}) {
  return (
    <section className="bg-gradient-to-br from-primary via-meteo to-territoire text-white border-b border-primary/30 shadow-sm">
      <div className="max-w-4xl mx-auto px-4 py-5 sm:py-7">
        <h1 className="font-display text-h1 sm:text-3xl font-extrabold tracking-tight text-white leading-tight">
          {title}
        </h1>
        {subtitle && (
          <p className="text-small sm:text-body text-white/90 mt-1.5 font-medium">
            {subtitle}
          </p>
        )}
      </div>
      <div className="h-1 w-full bg-gradient-to-r from-amber via-amber-tint to-meteo" />
    </section>
  );
}

function EventDetailContent() {
  const searchParams = useSearchParams();
  const slug = searchParams.get("slug") || "";

  const [event, setEvent] = useState<EventDetailItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);

  useEffect(() => {
    async function fetchEvent() {
      if (!supabase) {
        setNotFound(true);
        setLoading(false);
        return;
      }

      if (!slug) {
        setNotFound(true);
        setLoading(false);
        return;
      }

      setLoading(true);
      const { data, error } = await supabase
        .from("events")
        .select(`
          *,
          event_categories (
            categories ( id, slug, name )
          )
        `)
        .eq("slug", slug)
        .eq("status", "published")
        .maybeSingle();

      if (error || !data) {
        setNotFound(true);
      } else {
        setEvent(data as EventDetailItem);
      }
      setLoading(false);
    }

    fetchEvent();
  }, [slug]);

  if (loading) {
    return (
      <div className="bg-sable">
        <EventHeroBanner
          title="Fiche événement"
          subtitle="Chargement des informations de la sortie..."
        />
        <div className="max-w-4xl mx-auto px-4 py-16 text-center text-body text-ink-soft">
          Chargement de l’événement...
        </div>
      </div>
    );
  }

  if (notFound || !event) {
    return (
      <div className="bg-sable">
        <EventHeroBanner
          title="Événement introuvable"
          subtitle="Cette fiche n’est plus disponible ou l’adresse est incomplète."
        />
        <div className="max-w-3xl mx-auto px-4 py-12 text-center">
          <div className="bg-surface rounded-card border border-line p-10 shadow-card">
            <h2 className="font-display text-h2 font-extrabold text-ink">
              Aucune sortie correspondante
            </h2>
            <p className="text-ink-soft text-body mt-2">
              Cet événement n’est plus disponible ou le lien est invalide.
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <Link
                href="/sortir/"
                className="min-h-12 inline-flex items-center justify-center gap-2 bg-amber hover:brightness-95 text-white font-display text-small font-extrabold px-5 py-2.5 rounded-control transition shadow-card focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <ArrowLeft className="w-4 h-4" aria-hidden /> Retour à l’agenda
              </Link>
              <Link
                href="/"
                className="min-h-12 inline-flex items-center justify-center gap-2 bg-sable hover:bg-primary-tint text-ink border border-line font-display text-small font-bold px-5 py-2.5 rounded-control transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                Retour au portail
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const categoryNames =
    event.event_categories
      ?.map((ec) => {
        const rel = ec.categories as
          | { name?: string }
          | Array<{ name?: string }>
          | null
          | undefined;
        return Array.isArray(rel) ? rel[0]?.name : rel?.name;
      })
      .filter((n): n is string => Boolean(n)) || [];

  const hasCoords =
    typeof event.latitude === "number" &&
    typeof event.longitude === "number" &&
    !Number.isNaN(event.latitude) &&
    !Number.isNaN(event.longitude);

  const canShowMap = hasCoords || Boolean(event.commune_name?.trim());

  const itineraryTarget = hasCoords
    ? `${event.latitude},${event.longitude}`
    : encodeURIComponent(
        `${event.venue_name || ""} ${event.address || ""} ${event.commune_name} France`.trim()
      );

  const itineraryUrl = hasCoords
    ? `https://www.google.com/maps/dir/?api=1&destination=${itineraryTarget}`
    : `https://www.google.com/maps/search/?api=1&query=${itineraryTarget}`;

  const ogShareUrl = `${SHARE_WORKER_URL}?slug=${encodeURIComponent(event.slug)}`;

  const facebookShareHref = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(
    ogShareUrl
  )}`;

  const tariffText =
    (typeof event.price_info === "string" && event.price_info.trim()) ||
    (typeof event.price_details === "string" && event.price_details.trim()) ||
    (event.is_free === true
      ? "Gratuit"
      : typeof event.price_min === "number" && event.price_min > 0
        ? `À partir de ${event.price_min} €`
        : "Tarif non précisé");

  return (
    <div className="bg-sable">
      <EventHeroBanner
        title={event.title}
        subtitle={`${event.commune_name}${
          event.venue_name ? ` — ${event.venue_name}` : ""
        }`}
      />

      <div className="max-w-4xl mx-auto px-4 py-6 sm:py-8">
        <Link
          href="/sortir/"
          className="min-h-11 inline-flex items-center gap-1.5 text-small font-display font-bold text-ink hover:bg-primary-tint bg-surface border border-line px-3.5 py-2 rounded-control shadow-card transition mb-6 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          <ArrowLeft className="w-4 h-4 text-primary" aria-hidden /> Retour à l’agenda
        </Link>

        <article className="bg-surface rounded-card border border-line overflow-hidden shadow-card">
          {event.image_url && (
            <div className="h-64 sm:h-80 w-full bg-sable border-b border-line overflow-hidden">
              <img
                src={event.image_url}
                alt={event.title}
                className="w-full h-full object-cover"
              />
            </div>
          )}

          <div className="p-6 sm:p-8">
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <span className="inline-flex items-center gap-1 text-small font-display font-bold text-primary bg-primary-tint border border-line px-3 py-1 rounded-full">
                <MapPin className="w-3.5 h-3.5" aria-hidden /> {event.commune_name}
              </span>

              {categoryNames.map((name, idx) => (
                <span
                  key={`${name}-${idx}`}
                  className="text-small font-display font-semibold text-ink bg-sable border border-line px-3 py-1 rounded-full"
                >
                  {name}
                </span>
              ))}

              {event.is_free === true && (
                <span className="text-small font-display font-bold text-white bg-territoire px-3 py-1 rounded-full shadow-card">
                  Gratuit
                </span>
              )}
            </div>

            <h2 className="font-display text-h1 sm:text-3xl font-extrabold text-ink leading-tight">
              {event.title}
            </h2>

            <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-4 bg-sable p-4 sm:p-5 rounded-card border border-line text-small">
              <div className="flex items-start gap-2.5">
                <Calendar className="w-4 h-4 text-amber mt-0.5 shrink-0" aria-hidden />
                <div>
                  <div className="font-display font-bold text-ink">Dates</div>
                  <div className="text-ink-soft mt-0.5">
                    {formatFullDateRange(event.start_date, event.end_date || event.start_date)}
                  </div>
                </div>
              </div>

              {(event.start_time || event.end_time || event.schedule_details) && (
                <div className="flex items-start gap-2.5">
                  <Clock className="w-4 h-4 text-primary mt-0.5 shrink-0" aria-hidden />
                  <div>
                    <div className="font-display font-bold text-ink">Horaires</div>
                    <div className="text-ink-soft mt-0.5">
                      {event.start_time && event.end_time
                        ? `${event.start_time.slice(0, 5)} – ${event.end_time.slice(0, 5)}`
                        : event.start_time
                          ? `À partir de ${event.start_time.slice(0, 5)}`
                          : event.schedule_details}
                    </div>
                  </div>
                </div>
              )}

              <div className="flex items-start gap-2.5">
                <MapPin className="w-4 h-4 text-territoire mt-0.5 shrink-0" aria-hidden />
                <div>
                  <div className="font-display font-bold text-ink">Lieu</div>
                  <div className="text-ink-soft mt-0.5">
                    {[event.venue_name, event.address, event.commune_name]
                      .filter(Boolean)
                      .join(" • ")}
                  </div>
                </div>
              </div>

              <div className="flex items-start gap-2.5">
                <Tag className="w-4 h-4 text-primary mt-0.5 shrink-0" aria-hidden />
                <div>
                  <div className="font-display font-bold text-ink">Tarifs</div>
                  <div className="text-ink-soft mt-0.5">{tariffText}</div>
                </div>
              </div>
            </div>

            {event.description && <EventDescription text={event.description} />}

            {canShowMap && (
              <div className="mt-7">
                <h3 className="font-display text-card font-extrabold text-primary flex items-center gap-1.5 mb-2.5">
                  <MapPin className="w-4 h-4 text-primary" aria-hidden /> Localisation sur la carte
                </h3>
                <EventMap events={[event]} singleEventMode />
              </div>
            )}

            <div className="mt-8 pt-6 border-t border-line flex flex-wrap gap-3">
              <a
                href={itineraryUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-11 inline-flex items-center gap-2 bg-primary hover:brightness-110 text-white font-display font-bold px-5 py-2.5 rounded-control text-small transition shadow-card focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <Navigation className="w-4 h-4" aria-hidden /> Voir l’itinéraire
              </a>

              {event.official_url && (
                <a
                  href={event.official_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-11 inline-flex items-center gap-2 bg-sable hover:bg-primary-tint text-ink border border-line font-display font-bold px-5 py-2.5 rounded-control text-small transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                >
                  <ExternalLink className="w-4 h-4 text-primary" aria-hidden /> Site officiel / Source
                </a>
              )}

              <a
                href={facebookShareHref}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-11 inline-flex items-center gap-2 bg-[#1877F2] hover:bg-[#166FE5] text-white font-display font-bold px-5 py-2.5 rounded-control text-small transition sm:ml-auto shadow-card focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <Share2 className="w-4 h-4" aria-hidden /> Partager sur Facebook
              </a>
            </div>

            <div className="mt-6 bg-sable border border-line rounded-control p-3.5 text-small text-ink-soft flex items-start gap-2">
              <Info className="w-4 h-4 text-primary shrink-0 mt-0.5" aria-hidden />
              <span>
                Information vérifiée auprès de la source d’origine. Avant de vous déplacer, nous vous
                recommandons de vérifier les éventuels changements de dernière minute auprès de
                l’organisateur.
              </span>
            </div>
          </div>
        </article>
      </div>
    </div>
  );
}

export default function EventDetailPage() {
  return (
    <Suspense
      fallback={
        <div className="bg-sable">
          <EventHeroBanner
            title="Fiche événement"
            subtitle="Chargement..."
          />
          <div className="max-w-4xl mx-auto px-4 py-16 text-center text-body text-ink-soft">
            Chargement...
          </div>
        </div>
      }
    >
      <EventDetailContent />
    </Suspense>
  );
}
