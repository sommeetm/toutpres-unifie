"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Calendar,
  MapPin,
  Clock,
  Tag,
  ExternalLink,
  Sparkles,
  Share2,
  Check,
  Filter,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useLocalisation } from "@/lib/useLocalisation";
import {
  type SectorDefinition,
  classifySector,
  fetchDynamicCommuneSectorMap,
} from "@/lib/sectors";

interface WeekendEvent {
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
  is_free: boolean;
  price_info: string | null;
  image_url: string | null;
  official_url: string | null;
  source_url: string | null;
  event_categories?: Array<{
    categories:
      | {
          id: string | number;
          slug: string;
          name: string;
        }
      | Array<{
          id: string | number;
          slug: string;
          name: string;
        }>
      | null;
  }>;
}

type TargetRange = "this-weekend" | "next-weekend";

function ExpandableDescription({
  text,
  threshold = 135,
}: {
  text: string;
  threshold?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const cleanText = text.trim();
  if (!cleanText) return null;

  const isLong = cleanText.length > threshold;

  return (
    <div>
      <p
        className={`text-small text-ink-soft leading-relaxed whitespace-pre-line ${
          expanded ? "" : "line-clamp-3 min-h-[60px]"
        }`}
      >
        {cleanText}
      </p>

      {isLong ? (
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="mt-1 min-h-11 inline-flex items-center gap-1 text-small font-display font-bold text-primary hover:underline cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          <span>{expanded ? "Réduire" : "Lire la suite"}</span>
          {expanded ? (
            <ChevronUp className="w-4 h-4" aria-hidden />
          ) : (
            <ChevronDown className="w-4 h-4" aria-hidden />
          )}
        </button>
      ) : (
        <div className="mt-1 min-h-11" aria-hidden />
      )}
    </div>
  );
}

function getLocalIsoDate(d = new Date()): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getWeekendDates(offsetWeeks = 0): {
  friStr: string;
  satStr: string;
  sunStr: string;
  labelRange: string;
} {
  const now = new Date();
  const day = now.getDay();
  const diffToFri = day === 0 ? -2 : 5 - day;

  const fri = new Date(now);
  fri.setDate(now.getDate() + diffToFri + offsetWeeks * 7);

  const sat = new Date(fri);
  sat.setDate(fri.getDate() + 1);

  const sun = new Date(fri);
  sun.setDate(fri.getDate() + 2);

  const fmtDay = new Intl.DateTimeFormat("fr-FR", { day: "numeric" });
  const fmtMonthYear = new Intl.DateTimeFormat("fr-FR", {
    month: "long",
    year: "numeric",
  });

  const labelRange =
    fri.getMonth() === sun.getMonth()
      ? `du ${fmtDay.format(fri)} au ${fmtDay.format(sun)} ${fmtMonthYear.format(sun)}`
      : `du ${fri.toLocaleDateString("fr-FR", {
          day: "numeric",
          month: "short",
        })} au ${sun.toLocaleDateString("fr-FR", {
          day: "numeric",
          month: "long",
          year: "numeric",
        })}`;

  return {
    friStr: getLocalIsoDate(fri),
    satStr: getLocalIsoDate(sat),
    sunStr: getLocalIsoDate(sun),
    labelRange,
  };
}

function formatEventDateBadge(
  ev: WeekendEvent,
  friStr: string,
  satStr: string,
  sunStr: string
): string {
  const end = ev.end_date || ev.start_date;
  if (ev.start_date === friStr && end === friStr) return "Vendredi";
  if (ev.start_date === satStr && end === satStr) return "Samedi";
  if (ev.start_date === sunStr && end === sunStr) return "Dimanche";
  if (ev.start_date <= satStr && end >= sunStr && ev.start_date >= friStr) {
    return "Samedi & Dimanche";
  }

  const fmt = (iso: string) => {
    const [y, m, d] = iso.split("-").map(Number);
    return new Date(y, (m || 1) - 1, d || 1).toLocaleDateString("fr-FR", {
      weekday: "short",
      day: "numeric",
      month: "short",
    });
  };

  if (end && end !== ev.start_date) {
    return `Du ${fmt(ev.start_date)} au ${fmt(end)}`;
  }
  return fmt(ev.start_date);
}

function formatTimeRange(start: string | null, end: string | null): string | null {
  if (!start) return null;
  const s = start.slice(0, 5).replace(":", "h");
  if (!end) return `À partir de ${s}`;
  const e = end.slice(0, 5).replace(":", "h");
  return `${s} – ${e}`;
}

function getCategoryNames(
  eventCategories?: WeekendEvent["event_categories"]
): string[] {
  if (!Array.isArray(eventCategories)) return [];
  const names: string[] = [];
  for (const ec of eventCategories) {
    const c = ec?.categories;
    if (!c) continue;
    if (Array.isArray(c)) {
      for (const item of c) {
        if (item?.name) names.push(item.name);
      }
    } else if (c.name) {
      names.push(c.name);
    }
  }
  return names;
}

export default function SortirCeWeekEndPage() {
  const { localisation } = useLocalisation();

  const [events, setEvents] = useState<WeekendEvent[]>([]);
  const [sectors, setSectors] = useState<SectorDefinition[]>([]);
  const [communeToSector, setCommuneToSector] = useState<Record<string, string>>(
    {}
  );
  const [loading, setLoading] = useState(true);
  const [targetRange, setTargetRange] = useState<TargetRange>("this-weekend");
  const [selectedSector, setSelectedSector] = useState<string>("all");
  const [onlyFree, setOnlyFree] = useState<boolean>(false);
  const [copiedUrl, setCopiedUrl] = useState<boolean>(false);

  const weekend = useMemo(
    () => getWeekendDates(targetRange === "next-weekend" ? 1 : 0),
    [targetRange]
  );

  useEffect(() => {
    fetchDynamicCommuneSectorMap().then((res) => {
      setSectors(res.sectors);
      setCommuneToSector(res.communeToSector);
    });
  }, []);

  useEffect(() => {
    async function fetchWeekendEvents() {
      if (!supabase) {
        setLoading(false);
        return;
      }

      setLoading(true);
      const { data, error } = await supabase
        .from("events")
        .select(`
          id,
          slug,
          title,
          description,
          start_date,
          end_date,
          start_time,
          end_time,
          commune_name,
          venue_name,
          is_free,
          price_info,
          image_url,
          official_url,
          source_url,
          event_categories (
            categories ( id, slug, name )
          )
        `)
        .eq("status", "published")
        .lte("start_date", weekend.sunStr)
        .or(
          `end_date.gte.${weekend.friStr},and(end_date.is.null,start_date.gte.${weekend.friStr})`
        )
        .order("start_date", { ascending: true });

      if (!error && data) {
        setEvents(data as unknown as WeekendEvent[]);
      }
      setLoading(false);
    }

    fetchWeekendEvents();
  }, [weekend.friStr, weekend.sunStr]);

  const filteredEvents = useMemo(() => {
    return events.filter((ev) => {
      if (onlyFree && !ev.is_free) return false;
      if (selectedSector !== "all") {
        const sec = classifySector(ev.commune_name, communeToSector);
        if (sec !== selectedSector) return false;
      }
      return true;
    });
  }, [events, onlyFree, selectedSector, communeToSector]);

  const groupedBySector = useMemo(() => {
    const groups: Record<string, WeekendEvent[]> = { autres: [] };
    for (const s of sectors) {
      groups[s.id] = [];
    }
    for (const ev of filteredEvents) {
      const sec = classifySector(ev.commune_name, communeToSector);
      const bucket = groups[sec] ?? groups.autres;
      bucket.push(ev);
    }
    return groups;
  }, [filteredEvents, sectors, communeToSector]);

  const handleShare = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2500);
    } catch {
      alert("Copiez l'adresse dans la barre de votre navigateur.");
    }
  };

  const sectionsToRender: SectorDefinition[] = [
    ...sectors,
    { id: "autres", label: "Autres communes", emoji: "📌" },
  ];

  return (
    <div className="bg-sable">
      <section className="bg-gradient-to-br from-primary via-meteo to-territoire text-white border-b border-primary/30 shadow-sm">
        <div className="max-w-6xl mx-auto px-4 py-5 sm:py-7">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div>
              <h1 className="font-display text-h1 sm:text-4xl font-extrabold tracking-tight text-white leading-tight">
                Que faire ce week-end ?
              </h1>
              <p className="text-body text-white/90 mt-1.5 flex items-center gap-2">
                <Calendar className="w-4 h-4 text-amber-tint shrink-0" aria-hidden />
                <span>Sorties {weekend.labelRange}</span>
              </p>
            </div>

            <div className="flex items-center gap-2 flex-wrap self-start">
              <button
                type="button"
                onClick={handleShare}
                className="min-h-11 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-control bg-surface/95 hover:bg-surface text-ink text-small font-display font-bold whitespace-nowrap shrink-0 transition cursor-pointer shadow-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
              >
                {copiedUrl ? (
                  <>
                    <Check className="w-4 h-4 text-territoire shrink-0" aria-hidden /> Copié
                  </>
                ) : (
                  <>
                    <Share2 className="w-4 h-4 text-primary shrink-0" aria-hidden /> Partager
                  </>
                )}
              </button>

              <div className="flex items-center gap-1.5 bg-surface/95 border border-line p-1.5 rounded-control shadow-card">
                <button
                  type="button"
                  onClick={() => setTargetRange("this-weekend")}
                  className={`min-h-11 px-4 py-2 rounded-control font-display text-small font-extrabold transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                    targetRange === "this-weekend"
                      ? "bg-amber text-white shadow-card"
                      : "text-ink hover:bg-agenda-tint"
                  }`}
                >
                  Ce week-end
                </button>
                <button
                  type="button"
                  onClick={() => setTargetRange("next-weekend")}
                  className={`min-h-11 px-4 py-2 rounded-control font-display text-small font-extrabold transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                    targetRange === "next-weekend"
                      ? "bg-amber text-white shadow-card"
                      : "text-ink hover:bg-agenda-tint"
                  }`}
                >
                  Week-end prochain
                </button>
              </div>
            </div>
          </div>
        </div>
        <div className="h-1 w-full bg-gradient-to-r from-amber via-amber-tint to-meteo" />
      </section>

      <div className="max-w-6xl mx-auto px-4 pt-5 space-y-4">
        <nav
          aria-label="Navigation Agenda"
          className="flex flex-wrap items-center gap-2"
        >
          <Link
            href="/sortir/"
            className="min-h-10 px-3.5 py-2 rounded-full bg-surface border border-line text-ink hover:border-primary font-display text-small font-bold transition"
          >
            ← Tout l&apos;agenda
          </Link>
          <Link
            href="/sortir/autour-de-moi/"
            className="min-h-10 inline-flex items-center px-3.5 py-2 rounded-full bg-surface border border-line text-ink hover:border-primary font-display text-small font-bold transition"
          >
            Autour de moi ({localisation.commune})
          </Link>
          <span className="min-h-10 inline-flex items-center px-3.5 py-2 rounded-full bg-amber text-white font-display text-small font-bold shadow-card">
            Ce week-end
          </span>
          <Link
            href="/sortir/plan-b-meteo/"
            className="min-h-10 inline-flex items-center px-3.5 py-2 rounded-full bg-surface border border-line text-ink hover:border-meteo font-display text-small font-bold transition"
          >
            Plan B météo
          </Link>
          <Link
            href="/sortir/sortie-surprise/"
            className="min-h-10 inline-flex items-center px-3.5 py-2 rounded-full bg-surface border border-line text-ink hover:border-amber font-display text-small font-bold transition"
          >
            Sortie surprise
          </Link>
        </nav>

        <div className="bg-surface rounded-card border border-line p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 shadow-card">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-small font-display font-bold text-ink-soft inline-flex items-center gap-1 mr-1">
              <Filter className="w-4 h-4 text-primary" aria-hidden /> Territoire :
            </span>
            <button
              type="button"
              onClick={() => setSelectedSector("all")}
              className={`min-h-11 px-4 py-2 rounded-full font-display text-small font-bold transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                selectedSector === "all"
                  ? "bg-primary text-white shadow-card"
                  : "bg-primary-tint text-primary hover:bg-primary/15"
              }`}
            >
              Tous ({events.length})
            </button>
            {sectors.map((sec) => {
              const active = selectedSector === sec.id;
              return (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => setSelectedSector(sec.id)}
                  className={`min-h-11 px-4 py-2 rounded-full font-display text-small font-bold transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                    active
                      ? "bg-primary text-white shadow-card"
                      : "bg-primary-tint text-primary hover:bg-primary/15"
                  }`}
                >
                  {sec.emoji} {sec.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setOnlyFree((prev) => !prev)}
            className={`min-h-11 px-4 py-2 rounded-full font-display text-small font-bold border transition self-start md:self-auto cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
              onlyFree
                ? "bg-territoire text-white border-territoire shadow-card"
                : "bg-surface text-ink border-line hover:bg-sable"
            }`}
          >
            {onlyFree ? "✓ Gratuit uniquement" : "Sorties gratuites"}
          </button>
        </div>
      </div>

      <div className="max-w-6xl mx-auto px-4 py-6 space-y-10">
        {loading ? (
          <div className="bg-surface rounded-card border border-line p-12 text-center text-body text-ink-soft shadow-card">
            Chargement des sorties du week-end...
          </div>
        ) : filteredEvents.length === 0 ? (
          <div className="bg-surface rounded-card border border-line p-10 text-center space-y-3 shadow-card">
            <p className="font-display text-body font-bold text-ink">
              Aucune sortie ne correspond à ces filtres sur ce week-end.
            </p>
            <p className="text-small text-ink-soft">
              Essayez d&apos;afficher tous les territoires ou consultez le week-end prochain.
            </p>
            <div className="pt-2">
              <button
                type="button"
                onClick={() => {
                  setSelectedSector("all");
                  setOnlyFree(false);
                }}
                className="min-h-11 px-5 py-2.5 rounded-control bg-primary text-white font-display text-small font-bold hover:brightness-110 transition cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                Réinitialiser les filtres
              </button>
            </div>
          </div>
        ) : (
          sectionsToRender.map((section) => {
            const list = groupedBySector[section.id];
            if (!list || list.length === 0) return null;

            return (
              <section key={section.id} className="space-y-4">
                <div className="flex items-center justify-between border-b border-line pb-2.5">
                  <h2 className="font-display text-h2 font-extrabold text-primary flex items-center gap-2">
                    <span>{section.emoji}</span>
                    <span>{section.label}</span>
                  </h2>
                  <span className="text-small font-display font-bold px-3 py-1 rounded-full bg-surface border border-line text-ink-soft shadow-card">
                    {list.length} {list.length > 1 ? "sorties" : "sortie"}
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                  {list.map((ev) => {
                    const timeStr = formatTimeRange(ev.start_time, ev.end_time);
                    const dateBadge = formatEventDateBadge(
                      ev,
                      weekend.friStr,
                      weekend.satStr,
                      weekend.sunStr
                    );
                    const cats = getCategoryNames(ev.event_categories);
                    const infoUrl = ev.official_url || ev.source_url;

                    return (
                      <article
                        key={ev.id}
                        className="h-full bg-surface rounded-card border border-line overflow-hidden flex flex-col shadow-card transition"
                      >
                        <div className="relative aspect-video bg-agenda-tint overflow-hidden shrink-0">
                          {ev.image_url ? (
                            <img
                              src={ev.image_url}
                              alt={ev.title}
                              className="w-full h-full object-cover"
                              loading="lazy"
                            />
                          ) : (
                            <div className="w-full h-full flex flex-col items-center justify-center p-4 text-center">
                              <Sparkles className="w-8 h-8 text-primary opacity-75" aria-hidden />
                              <span className="text-small text-primary font-display font-bold mt-1.5">
                                {ev.commune_name}
                              </span>
                            </div>
                          )}

                          <span className="absolute top-3 left-3 px-3 py-1 rounded-[14px] bg-primary text-white font-display text-small font-bold shadow-card">
                            {dateBadge}
                          </span>
                          {ev.is_free && (
                            <span className="absolute top-3 right-3 px-3 py-1 rounded-[14px] bg-territoire text-white font-display text-small font-bold shadow-card">
                              Gratuit
                            </span>
                          )}
                        </div>

                        <div className="p-4 flex-1 flex flex-col gap-2.5">
                          <div className="flex items-start gap-1.5 text-small font-display font-bold text-primary min-h-[24px]">
                            <MapPin className="w-4 h-4 shrink-0 mt-0.5" aria-hidden />
                            <span className="truncate">
                              {ev.commune_name}
                              {ev.venue_name ? ` — ${ev.venue_name}` : ""}
                            </span>
                          </div>

                          <h3 className="font-display font-extrabold text-card text-ink line-clamp-2 min-h-[44px]">
                            {ev.title}
                          </h3>

                          <div className="flex items-center gap-1.5 text-small text-ink-soft min-h-[20px]">
                            <Clock className="w-4 h-4 text-ink-soft shrink-0" aria-hidden />
                            <span>{timeStr || "Horaire non précisé"}</span>
                          </div>

                          {ev.description ? (
                            <ExpandableDescription text={ev.description} />
                          ) : (
                            <div className="min-h-[108px]" aria-hidden />
                          )}

                          <div className="mt-auto pt-2 space-y-3">
                            <div className="flex flex-wrap gap-1.5 min-h-[28px] items-center">
                              {cats.map((catName) => (
                                <span
                                  key={catName}
                                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-sable border border-line text-small font-medium text-ink-soft"
                                >
                                  <Tag className="w-3 h-3 text-primary" aria-hidden />
                                  {catName}
                                </span>
                              ))}
                            </div>

                            <div className="pt-3 border-t border-line flex items-center justify-between gap-2">
                              <span className="text-small text-ink-soft line-clamp-1">
                                {ev.is_free
                                  ? "Entrée libre"
                                  : ev.price_info || "Voir infos"}
                              </span>

                              {infoUrl && (
                                <a
                                  href={infoUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="min-h-11 px-3 inline-flex items-center gap-1 rounded-control bg-primary-tint text-primary font-display text-small font-bold hover:bg-primary/15 transition shrink-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                                >
                                  Plus d&apos;infos <ExternalLink className="w-3.5 h-3.5" aria-hidden />
                                </a>
                              )}
                            </div>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            );
          })
        )}

        <div className="bg-surface rounded-card border border-line p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-card">
          <div>
            <h3 className="font-display text-card font-extrabold text-primary">
              Vous organisez un événement local ?
            </h3>
            <p className="text-small sm:text-body text-ink-soft mt-1">
              Associations, mairies, comités des fêtes : signalez gratuitement vos manifestations locales.
            </p>
          </div>
          <Link
            href="/sortir/proposer/"
            className="min-h-12 px-5 py-2.5 rounded-control bg-amber hover:brightness-95 text-white font-display text-small font-extrabold text-center inline-flex items-center justify-center transition shadow-card shrink-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            Proposer un événement
          </Link>
        </div>
      </div>
    </div>
  );
}
