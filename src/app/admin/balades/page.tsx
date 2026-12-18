"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import type { Session } from "@supabase/supabase-js";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Compass,
  Copy,
  Lock,
  LogOut,
  RefreshCw,
  Trash2,
  XCircle,
} from "lucide-react";
import { requireSupabase } from "@/lib/admin-notifications";

type ProposalStatus = "pending" | "approved" | "rejected";

interface BaladeProposalRow {
  id: string;
  title: string;
  category: string;
  commune_name: string;
  commune_insee: string | null;
  departement_code: string | null;
  latitude: number | null;
  longitude: number | null;
  distance_km: number | null;
  duration_minutes: number | null;
  pmr: "yes" | "limited" | "no" | null;
  pmr_note: string | null;
  description: string;
  gpx_url: string | null;
  official_url: string | null;
  submitter_name: string | null;
  submitter_email: string | null;
  status: ProposalStatus;
  review_note: string | null;
  created_at: string;
  reviewed_at: string | null;
}

const focusClass =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber";

const STATUS_LABELS: Record<ProposalStatus, string> = {
  pending: "En attente",
  approved: "Validée",
  rejected: "Refusée",
};

export default function AdminBaladesPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loggingIn, setLoggingIn] = useState(false);

  const [proposals, setProposals] = useState<BaladeProposalRow[]>([]);
  const [filterStatus, setFilterStatus] = useState<"all" | ProposalStatus>(
    "pending"
  );
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  useEffect(() => {
    let active = true;
    try {
      const client = requireSupabase();
      client.auth.getSession().then(({ data }) => {
        if (!active) return;
        setSession(data.session ?? null);
        setAuthChecking(false);
      });

      const { data: listener } = client.auth.onAuthStateChange(
        (_event, nextSession) => {
          if (!active) return;
          setSession(nextSession);
          setAuthChecking(false);
        }
      );

      return () => {
        active = false;
        listener.subscription.unsubscribe();
      };
    } catch (err) {
      if (active) {
        setFeedback({ type: "err", text: (err as Error).message });
        setAuthChecking(false);
      }
    }
  }, []);

  const loadProposals = useCallback(async () => {
    setLoading(true);
    setFeedback(null);
    try {
      const client = requireSupabase();
      const { data, error } = await client
        .from("balade_proposals")
        .select("*")
        .order("created_at", { ascending: false });

      if (error) throw error;
      setProposals((data || []) as BaladeProposalRow[]);
    } catch (err) {
      setFeedback({
        type: "err",
        text:
          (err as Error).message ||
          "Erreur lors du chargement des propositions de balades.",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (session) {
      loadProposals();
    } else {
      setProposals([]);
    }
  }, [session, loadProposals]);

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setLoggingIn(true);
    setFeedback(null);
    try {
      const client = requireSupabase();
      const { data, error } = await client.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (error) {
        setFeedback({ type: "err", text: error.message });
        return;
      }
      setSession(data.session);
      setPassword("");
      setFeedback({ type: "ok", text: "Connexion administrateur réussie." });
    } catch (err) {
      setFeedback({ type: "err", text: (err as Error).message });
    } finally {
      setLoggingIn(false);
    }
  }

  async function handleLogout() {
    setFeedback(null);
    try {
      const client = requireSupabase();
      await client.auth.signOut();
    } catch {
      // ignorer
    }
    setSession(null);
  }

  async function handleModerate(row: BaladeProposalRow, nextStatus: ProposalStatus) {
    setFeedback(null);
    try {
      const client = requireSupabase();
      const note = (reviewNotes[row.id] ?? row.review_note ?? "").trim() || null;
      const { error } = await client
        .from("balade_proposals")
        .update({
          status: nextStatus,
          review_note: note,
          reviewed_at: new Date().toISOString(),
        })
        .eq("id", row.id);

      if (error) {
        setFeedback({ type: "err", text: error.message });
        return;
      }

      setFeedback({
        type: "ok",
        text:
          nextStatus === "approved"
            ? `« ${row.title} » a été validée.`
            : `« ${row.title} » a été refusée.`,
      });
      await loadProposals();
    } catch (err) {
      setFeedback({ type: "err", text: (err as Error).message });
    }
  }

  async function handleDelete(row: BaladeProposalRow) {
    setFeedback(null);
    try {
      const client = requireSupabase();
      const { error } = await client
        .from("balade_proposals")
        .delete()
        .eq("id", row.id);

      if (error) {
        setFeedback({ type: "err", text: error.message });
        return;
      }

      setFeedback({ type: "ok", text: `« ${row.title} » supprimée.` });
      await loadProposals();
    } catch (err) {
      setFeedback({ type: "err", text: (err as Error).message });
    }
  }

  async function handleCopyJson(row: BaladeProposalRow) {
    const jsonPayload = {
      id: `prop-${row.id.slice(0, 8)}`,
      titre: row.title,
      categorie: row.category,
      commune: row.commune_name,
      insee: row.commune_insee || undefined,
      departement: row.departement_code || undefined,
      lat: row.latitude ?? undefined,
      lon: row.longitude ?? undefined,
      distanceKm: row.distance_km ?? undefined,
      dureeMinutes: row.duration_minutes ?? undefined,
      pmr: row.pmr ?? undefined,
      pmrNote: row.pmr_note ?? undefined,
      description: row.description,
      gpxUrl: row.gpx_url ?? undefined,
      url: row.official_url ?? undefined,
    };

    try {
      await navigator.clipboard.writeText(JSON.stringify(jsonPayload, null, 2));
      setFeedback({
        type: "ok",
        text: `JSON de « ${row.title} » copié dans le presse-papiers.`,
      });
    } catch {
      setFeedback({
        type: "err",
        text: "Impossible de copier automatiquement dans le presse-papiers.",
      });
    }
  }

  const counts = useMemo(
    () => ({
      all: proposals.length,
      pending: proposals.filter((p) => p.status === "pending").length,
      approved: proposals.filter((p) => p.status === "approved").length,
      rejected: proposals.filter((p) => p.status === "rejected").length,
    }),
    [proposals]
  );

  const filtered = useMemo(
    () =>
      filterStatus === "all"
        ? proposals
        : proposals.filter((p) => p.status === filterStatus),
    [proposals, filterStatus]
  );

  return (
    <div className="bg-sable min-h-screen text-ink pb-16">
      <div className="max-w-6xl mx-auto px-4 pt-5 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <Link
              href="/admin"
              className={`inline-flex items-center gap-1.5 text-small font-display font-bold text-primary hover:underline ${focusClass}`}
            >
              <ArrowLeft className="w-4 h-4" aria-hidden />
              <span>Retour au tableau de bord admin</span>
            </Link>
            <h1 className="font-display text-h1 font-extrabold text-ink flex items-center gap-2.5">
              <Compass className="w-6 h-6 text-balades shrink-0" aria-hidden />
              <span>Modération des propositions de balades</span>
            </h1>
            <p className="text-small text-ink-soft">
              Validez, refusez ou exportez en JSON les lieux et sentiers soumis
              par les visiteurs.
            </p>
          </div>

          {session && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={loadProposals}
                disabled={loading}
                className={`min-h-11 inline-flex items-center gap-2 px-4 py-2 rounded-control bg-surface border border-line text-small font-display font-bold text-ink hover:bg-primary-tint/40 transition cursor-pointer ${focusClass}`}
              >
                <RefreshCw
                  className={`w-4 h-4 ${loading ? "animate-spin" : ""}`}
                  aria-hidden
                />
                <span>Actualiser</span>
              </button>

              <button
                type="button"
                onClick={handleLogout}
                className={`min-h-11 inline-flex items-center gap-2 px-4 py-2 rounded-control bg-surface border border-line text-small font-display font-bold text-ink-soft hover:text-ink hover:bg-sable transition cursor-pointer ${focusClass}`}
              >
                <LogOut className="w-4 h-4" aria-hidden />
                <span>Déconnexion</span>
              </button>
            </div>
          )}
        </div>

        {feedback && (
          <div
            role="status"
            className={`rounded-control border p-3.5 text-small font-semibold flex items-center gap-2 ${
              feedback.type === "ok"
                ? "bg-territoire-tint/70 border-territoire text-territoire"
                : "bg-amber-tint border-warn text-warn"
            }`}
          >
            {feedback.type === "ok" ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        {authChecking ? (
          <section className="rounded-card border border-line bg-surface p-6 shadow-card">
            <p className="text-small text-ink-soft">
              Vérification de la session administrateur...
            </p>
          </section>
        ) : !session ? (
          <section className="rounded-card border border-line bg-surface p-5 sm:p-6 shadow-card max-w-md space-y-4">
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-control bg-primary-tint text-primary flex items-center justify-center shrink-0">
                <Lock className="w-5 h-5" aria-hidden />
              </div>
              <div>
                <h2 className="font-display text-h2 font-extrabold text-ink">
                  Connexion administrateur
                </h2>
                <p className="text-xs text-ink-soft">
                  Authentification Supabase requise pour modérer les balades.
                </p>
              </div>
            </div>

            <form onSubmit={handleLogin} className="space-y-3.5">
              <label className="block space-y-1 text-small font-display font-bold text-ink">
                <span>Adresse e-mail</span>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="admin@exemple.fr"
                  className={`w-full min-h-11 px-3.5 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
                />
              </label>

              <label className="block space-y-1 text-small font-display font-bold text-ink">
                <span>Mot de passe</span>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className={`w-full min-h-11 px-3.5 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
                />
              </label>

              <button
                type="submit"
                disabled={loggingIn}
                className={`w-full min-h-11 inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-control bg-primary text-white font-display font-bold text-small shadow-card hover:brightness-110 transition cursor-pointer ${focusClass}`}
              >
                <Lock className="w-4 h-4" aria-hidden />
                <span>{loggingIn ? "Connexion..." : "Se connecter"}</span>
              </button>
            </form>
          </section>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              {(["pending", "approved", "rejected", "all"] as const).map(
                (key) => {
                  const active = filterStatus === key;
                  const label =
                    key === "all" ? "Toutes" : STATUS_LABELS[key];
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setFilterStatus(key)}
                      className={`min-h-10 px-4 py-1.5 rounded-full text-xs font-display font-bold border transition cursor-pointer ${
                        active
                          ? "bg-primary text-white border-primary"
                          : "bg-surface text-ink border-line hover:bg-primary-tint/40"
                      } ${focusClass}`}
                    >
                      {label} ({counts[key]})
                    </button>
                  );
                }
              )}
            </div>

            {loading ? (
              <p className="text-small text-ink-soft">Chargement...</p>
            ) : filtered.length === 0 ? (
              <section className="rounded-card border border-line bg-surface p-6 text-small text-ink-soft shadow-card">
                Aucune proposition dans cette rubrique.
              </section>
            ) : (
              <div className="space-y-4">
                {filtered.map((row) => (
                  <article
                    key={row.id}
                    className="rounded-card border border-line bg-surface p-5 shadow-card space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-full bg-balades-tint text-balades px-2.5 py-0.5 text-[11px] font-display font-bold">
                            {row.category}
                          </span>
                          <span className="rounded-full bg-sable border border-line px-2.5 py-0.5 text-[11px] font-display font-bold text-ink">
                            {STATUS_LABELS[row.status]}
                          </span>
                        </div>
                        <h2 className="font-display text-h2 font-extrabold text-ink">
                          {row.title}
                        </h2>
                        <p className="text-small text-ink-soft">
                          {row.commune_name}
                          {row.departement_code ? ` (${row.departement_code})` : ""}
                          {row.distance_km ? ` • ${row.distance_km} km` : ""}
                          {row.duration_minutes
                            ? ` • ${row.duration_minutes} min`
                            : ""}
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleCopyJson(row)}
                        className={`min-h-10 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-control bg-sable border border-line text-xs font-display font-bold text-ink hover:bg-primary-tint/40 cursor-pointer ${focusClass}`}
                      >
                        <Copy className="w-3.5 h-3.5" aria-hidden />
                        <span>Copier JSON</span>
                      </button>
                    </div>

                    <p className="text-body text-ink-soft">{row.description}</p>

                    {(row.gpx_url || row.official_url || row.pmr_note) && (
                      <div className="flex flex-wrap gap-3 text-xs text-ink-soft">
                        {row.gpx_url && (
                          <a
                            href={row.gpx_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-primary font-bold hover:underline"
                          >
                            Lien GPX
                          </a>
                        )}
                        {row.official_url && (
                          <a
                            href={row.official_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-primary font-bold hover:underline"
                          >
                            Fiche / site officiel
                          </a>
                        )}
                        {row.pmr_note && <span>PMR : {row.pmr_note}</span>}
                      </div>
                    )}

                    {(row.submitter_name || row.submitter_email) && (
                      <p className="text-xs text-ink-soft">
                        Soumis par :{" "}
                        <strong className="text-ink">
                          {row.submitter_name || "Anonyme"}
                        </strong>
                        {row.submitter_email ? ` (${row.submitter_email})` : ""}
                      </p>
                    )}

                    <div className="pt-2 border-t border-line flex flex-col sm:flex-row sm:items-center gap-2.5">
                      <input
                        type="text"
                        value={reviewNotes[row.id] ?? row.review_note ?? ""}
                        onChange={(e) =>
                          setReviewNotes((prev) => ({
                            ...prev,
                            [row.id]: e.target.value,
                          }))
                        }
                        placeholder="Note de modération (optionnel)"
                        className={`flex-1 min-h-10 px-3 rounded-control bg-sable border border-line text-xs text-ink ${focusClass}`}
                      />

                      <div className="flex items-center gap-2 shrink-0">
                        {row.status !== "approved" && (
                          <button
                            type="button"
                            onClick={() => handleModerate(row, "approved")}
                            className={`min-h-10 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-control bg-ok text-white text-xs font-display font-bold hover:brightness-110 cursor-pointer ${focusClass}`}
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" aria-hidden />
                            <span>Valider</span>
                          </button>
                        )}
                        {row.status !== "rejected" && (
                          <button
                            type="button"
                            onClick={() => handleModerate(row, "rejected")}
                            className={`min-h-10 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-control bg-amber text-white text-xs font-display font-bold hover:brightness-105 cursor-pointer ${focusClass}`}
                          >
                            <XCircle className="w-3.5 h-3.5" aria-hidden />
                            <span>Refuser</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDelete(row)}
                          aria-label={`Supprimer ${row.title}`}
                          className={`min-h-10 min-w-10 inline-flex items-center justify-center rounded-control bg-surface border border-line text-danger hover:bg-amber-tint/40 cursor-pointer ${focusClass}`}
                        >
                          <Trash2 className="w-4 h-4" aria-hidden />
                        </button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
