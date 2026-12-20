"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Calendar, Compass, Share2, Sparkles, Vote } from "lucide-react";
import { supabase } from "@/lib/supabase";
import {
  FALLBACK_EPHEMERIDE,
  FALLBACK_POLL,
  getRitualEdition,
  type PollOption,
  type RitualEphemeride,
  type RitualFeaturedEvent,
  type RitualFeaturedWalk,
  type WeeklyPoll,
} from "@/lib/rituels";

interface WeeklyRitualsProps {
  communeNom?: string;
  deptCode?: string;
  weatherSummary?: string;
  featuredWalk?: RitualFeaturedWalk;
  featuredEvents?: RitualFeaturedEvent[];
  ephemeride?: RitualEphemeride;
  pollOverride?: WeeklyPoll;
  showShareLink?: boolean;
}

const focusClass =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

export function WeeklyRituals({
  communeNom = "votre secteur",
  deptCode,
  weatherSummary,
  featuredWalk,
  featuredEvents = [],
  ephemeride = FALLBACK_EPHEMERIDE,
  pollOverride,
  showShareLink = false,
}: WeeklyRitualsProps) {
  const edition = useMemo(() => getRitualEdition(), []);
  const [poll, setPoll] = useState<WeeklyPoll>(pollOverride ?? FALLBACK_POLL);
  const [selectedOption, setSelectedOption] = useState<string | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (pollOverride) {
      setPoll(pollOverride);
      return;
    }

    let cancelled = false;

    async function loadActivePoll() {
      if (!supabase) return;
      try {
        let query = supabase
          .from("weekly_polls")
          .select("id, week_key, question, options, dept_code, closes_at")
          .eq("is_active", true)
          .order("created_at", { ascending: false })
          .limit(5);

        if (deptCode) {
          query = query.or(`dept_code.eq.${deptCode},dept_code.is.null`);
        }

        const { data, error } = await query;
        if (cancelled || error || !Array.isArray(data) || data.length === 0) {
          return;
        }

        const picked =
          (deptCode ? data.find((row) => row.dept_code === deptCode) : null) ||
          data[0];

        const parsedOptions: PollOption[] = Array.isArray(picked.options)
          ? picked.options.filter(
              (o: unknown): o is PollOption =>
                Boolean(o) &&
                typeof o === "object" &&
                typeof (o as PollOption).id === "string" &&
                typeof (o as PollOption).label === "string"
            )
          : [];

        if (parsedOptions.length === 0) return;

        setPoll({
          id: String(picked.id),
          weekKey: String(picked.week_key || "courante"),
          question: String(picked.question),
          options: parsedOptions,
          closesLabel: picked.closes_at
            ? `Clôture ${new Date(picked.closes_at).toLocaleDateString("fr-FR", {
                weekday: "long",
              })}`
            : "Renouvelé chaque semaine",
        });
      } catch {
        // Repli silencieux sur FALLBACK_POLL
      }
    }

    loadActivePoll();
    return () => {
      cancelled = true;
    };
  }, [deptCode, pollOverride]);

  const storageKey = `toutpres_poll_${poll.id}`;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const saved = window.localStorage.getItem(storageKey);
    setSelectedOption(saved || null);
  }, [storageKey]);

  useEffect(() => {
    let cancelled = false;

    async function loadCounts() {
      if (!supabase || poll.id.startsWith("fallback-")) {
        setCounts({});
        return;
      }
      const { data, error } = await supabase
        .from("poll_vote_counts")
        .select("option_id, votes")
        .eq("poll_id", poll.id);

      if (cancelled || error || !Array.isArray(data)) return;
      const next: Record<string, number> = {};
      for (const row of data) {
        if (row?.option_id) {
          next[String(row.option_id)] = Number(row.votes) || 0;
        }
      }
      setCounts(next);
    }

    loadCounts();
    return () => {
      cancelled = true;
    };
  }, [poll.id]);

  const totalVotes = useMemo(
    () => Object.values(counts).reduce((sum, n) => sum + n, 0),
    [counts]
  );

  async function handleVote(optionId: string) {
    if (submitting) return;
    const previous = selectedOption;
    setSubmitting(true);
    setSelectedOption(optionId);

    if (typeof window !== "undefined") {
      window.localStorage.setItem(storageKey, optionId);
    }

    setCounts((prev) => {
      const next = { ...prev };
      if (previous && previous !== optionId && (next[previous] ?? 0) > 0) {
        next[previous] -= 1;
      }
      if (previous !== optionId) {
        next[optionId] = (next[optionId] ?? 0) + 1;
      }
      return next;
    });

    try {
      if (supabase && !poll.id.startsWith("fallback-")) {
        await supabase.rpc("vote_weekly_poll", {
          p_poll_id: poll.id,
          p_option_id: optionId,
          p_previous_option_id: previous,
        });
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section aria-label="Rituels du moment" className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h2 className="font-display text-h2 text-ink">
            {edition.badge} près de chez vous
          </h2>
          <p className="text-small text-ink-soft">{edition.subtitle}</p>
        </div>

        {showShareLink && (
          <Link
            href="/rituel"
            className={`min-h-9 px-3 rounded-full bg-surface border border-line text-xs font-display font-bold text-primary hover:bg-primary-tint inline-flex items-center gap-1.5 transition ${focusClass}`}
          >
            <Share2 className="w-3.5 h-3.5" aria-hidden />
            <span>Ouvrir la page</span>
          </Link>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* 1. Carte caméléon selon le jour */}
        <article className="rounded-card bg-surface border border-line p-4 shadow-card flex flex-col justify-between gap-3">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-display font-bold text-territoire">
                <Calendar className="w-4 h-4" aria-hidden />
                {edition.dayWindowLabel}
              </span>
              {weatherSummary && (
                <span className="text-xs font-semibold text-ink-soft bg-sable px-2.5 py-0.5 rounded-full border border-line">
                  {weatherSummary}
                </span>
              )}
            </div>

            <h3 className="font-display text-card font-bold text-ink">
              Autour de {communeNom}
            </h3>

            {featuredWalk ? (
              <Link
                href={featuredWalk.href}
                className={`block rounded-control bg-sable hover:bg-primary-tint border border-line p-2.5 transition ${focusClass}`}
              >
                <p className="text-[11px] font-display font-bold text-primary flex items-center gap-1">
                  <Compass className="w-3.5 h-3.5" aria-hidden />
                  Balade repérée
                </p>
                <p className="text-small font-bold text-ink mt-0.5">
                  {featuredWalk.title}
                </p>
                {featuredWalk.meta && (
                  <p className="text-xs text-ink-soft">{featuredWalk.meta}</p>
                )}
              </Link>
            ) : (
              <Link
                href="/balades"
                className={`block rounded-control bg-sable hover:bg-primary-tint border border-line p-2.5 transition ${focusClass}`}
              >
                <p className="text-[11px] font-display font-bold text-primary flex items-center gap-1">
                  <Compass className="w-3.5 h-3.5" aria-hidden />
                  Idée de sortie
                </p>
                <p className="text-small font-bold text-ink mt-0.5">
                  Explorer les balades à proximité
                </p>
              </Link>
            )}

            {featuredEvents.length > 0 && (
              <ul className="space-y-1.5 pt-1">
                {featuredEvents.slice(0, 2).map((ev) => (
                  <li key={`${ev.href}-${ev.title}`}>
                    <Link
                      href={ev.href}
                      className={`flex items-center justify-between gap-2 text-small text-ink hover:text-primary transition rounded ${focusClass}`}
                    >
                      <span className="truncate font-semibold">{ev.title}</span>
                      {ev.dateLabel && (
                        <span className="text-xs text-ink-soft shrink-0">
                          {ev.dateLabel}
                        </span>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </article>

        {/* 2. Sondage express de la semaine */}
        <article className="rounded-card bg-surface border border-line p-4 shadow-card flex flex-col justify-between gap-3">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-display font-bold text-primary">
                <Vote className="w-4 h-4" aria-hidden />
                Sondage de la semaine
              </span>
              {poll.closesLabel && (
                <span className="text-[11px] text-ink-soft">
                  {poll.closesLabel}
                </span>
              )}
            </div>

            <h3 className="font-display text-small font-bold text-ink leading-snug">
              {poll.question}
            </h3>

            <div className="space-y-1.5">
              {poll.options.map((opt) => {
                const isPicked = selectedOption === opt.id;
                const votes = counts[opt.id] ?? 0;
                const pct =
                  totalVotes > 0 ? Math.round((votes / totalVotes) * 100) : 0;

                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleVote(opt.id)}
                    aria-pressed={isPicked}
                    className={`w-full text-left rounded-control border px-3 py-2 transition cursor-pointer ${focusClass} ${
                      isPicked
                        ? "bg-primary-tint border-primary text-ink"
                        : "bg-sable border-line text-ink hover:border-primary/50"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-small font-display font-bold">
                      <span className="truncate">{opt.label}</span>
                      {selectedOption && (
                        <span className="text-xs text-primary shrink-0">
                          {pct}%
                        </span>
                      )}
                    </div>
                    {selectedOption && (
                      <div className="mt-1.5 h-1.5 w-full rounded-full bg-line overflow-hidden">
                        <div
                          className="h-full bg-primary transition-all duration-300"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <p className="text-[11px] text-ink-soft">
            {selectedOption
              ? `${totalVotes} vote${totalVotes > 1 ? "s" : ""} · Vous pouvez changer d'avis`
              : "Vote anonyme en 1 clic, sans inscription"}
          </p>
        </article>

        {/* 3. Éphéméride / clin d'œil du territoire */}
        <article className="rounded-card bg-surface border border-line p-4 shadow-card flex flex-col justify-between gap-3">
          <div className="space-y-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-display font-bold text-amber">
              <Sparkles className="w-4 h-4" aria-hidden />
              Le saviez-vous ?
            </span>
            <h3 className="font-display text-card font-bold text-ink">
              {ephemeride.title}
            </h3>
            <p className="text-small text-ink-soft leading-relaxed">
              {ephemeride.body}
            </p>
          </div>
          {ephemeride.href && (
            <Link
              href={ephemeride.href}
              className={`text-small font-display font-bold text-primary hover:underline w-fit rounded ${focusClass}`}
            >
              Découvrir →
            </Link>
          )}
        </article>
      </div>
    </section>
  );
}
