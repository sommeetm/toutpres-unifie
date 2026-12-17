"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import type { Session } from "@supabase/supabase-js";
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  Calendar,
  CheckCircle2,
  CloudSun,
  Database,
  Lock,
  LogOut,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  formatDateFr,
  getDefaultHrefForBrique,
  getDefaultLabelForBrique,
  getLocalIso,
  getTodayIso,
  publishWorkflowRunToBell,
  requireSupabase,
  type BriqueSnapshot,
  type NotificationKind,
  type NotificationSeverity,
  type PortalNotificationRow,
  type SourceBrique,
  type WorkflowRunRow,
} from "@/lib/admin-notifications";

const focusClass =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber";

export default function AdminNotificationsPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loggingIn, setLoggingIn] = useState(false);

  const [notifications, setNotifications] = useState<PortalNotificationRow[]>([]);
  const [workflowRuns, setWorkflowRuns] = useState<WorkflowRunRow[]>([]);
  const [briqueSnapshot, setBriqueSnapshot] = useState<BriqueSnapshot>({
    upcomingEventsCount: 0,
    todayOrSoonEventsCount: 0,
  });

  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  const [kind, setKind] = useState<NotificationKind>("weather_alert");
  const [severity, setSeverity] = useState<NotificationSeverity>("vigilance");
  const [sourceBrique, setSourceBrique] = useState<SourceBrique>("meteo");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [itemsCount, setItemsCount] = useState<string>("");
  const [actionLabel, setActionLabel] = useState("Voir les prévisions");
  const [actionHref, setActionHref] = useState("/meteo");
  const [expiresAt, setExpiresAt] = useState("");
  const [isActive, setIsActive] = useState(true);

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

  const loadAdminData = useCallback(async () => {
    setLoading(true);
    setFeedback(null);
    const todayStr = getTodayIso();

    try {
      const client = requireSupabase();
      const [notifRes, runsRes, eventsRes] = await Promise.all([
        client
          .from("portal_notifications")
          .select("*")
          .order("created_at", { ascending: false }),
        client
          .from("workflow_runs")
          .select("*")
          .order("ran_at", { ascending: false })
          .limit(15),
        client
          .from("events")
          .select("id, start_date, end_date", { count: "exact" })
          .eq("status", "published")
          .gte("start_date", todayStr),
      ]);

      if (notifRes.error) throw notifRes.error;
      setNotifications((notifRes.data || []) as PortalNotificationRow[]);

      if (!runsRes.error && runsRes.data) {
        setWorkflowRuns(runsRes.data as WorkflowRunRow[]);
      }

      if (!eventsRes.error) {
        const rows = eventsRes.data || [];
        const in7Days = new Date();
        in7Days.setDate(in7Days.getDate() + 7);
        const limit7Str = getLocalIso(in7Days);

        const soonCount = rows.filter(
          (r) => String(r.start_date || "").slice(0, 10) <= limit7Str
        ).length;

        setBriqueSnapshot({
          upcomingEventsCount: eventsRes.count ?? rows.length,
          todayOrSoonEventsCount: soonCount,
        });
      }
    } catch (err) {
      setFeedback({
        type: "err",
        text:
          (err as Error).message ||
          "Erreur lors du chargement des notifications.",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (session) {
      loadAdminData();
    } else {
      setNotifications([]);
      setWorkflowRuns([]);
    }
  }, [session, loadAdminData]);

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

  function applyPreset(preset: "weather" | "workflow" | "agenda_digest") {
    if (preset === "weather") {
      setKind("weather_alert");
      setSeverity("vigilance");
      setSourceBrique("meteo");
      setTitle("Alerte vents forts / conditions sensibles");
      setBody(
        "Rafales annoncées dans le département : prudence sur le littoral, les plans d'eau et les parcours exposés."
      );
      setItemsCount("");
      setActionLabel(getDefaultLabelForBrique("meteo"));
      setActionHref(getDefaultHrefForBrique("meteo"));
    } else if (preset === "workflow") {
      setKind("workflow");
      setSeverity("info");
      setSourceBrique("balades");
      setTitle("Mise à jour des données balades");
      setBody(
        "Synchronisation des parcours, lieux et itinéraires terminée."
      );
      setItemsCount("12");
      setActionLabel(getDefaultLabelForBrique("balades"));
      setActionHref(getDefaultHrefForBrique("balades"));
    } else {
      setKind("workflow");
      setSeverity("info");
      setSourceBrique("agenda");
      setTitle(
        `${briqueSnapshot.todayOrSoonEventsCount} sorties à venir sous 7 jours`
      );
      setBody(
        `${briqueSnapshot.upcomingEventsCount} événements publiés au total dans l'agenda local.`
      );
      setItemsCount(String(briqueSnapshot.todayOrSoonEventsCount));
      setActionLabel(getDefaultLabelForBrique("agenda"));
      setActionHref(getDefaultHrefForBrique("agenda"));
    }
  }

  async function handleCreateNotification(e: FormEvent) {
    e.preventDefault();
    if (!title.trim() || !body.trim()) {
      setFeedback({
        type: "err",
        text: "Merci de renseigner au moins un titre et un message.",
      });
      return;
    }

    setSubmitting(true);
    setFeedback(null);

    try {
      const client = requireSupabase();
      const parsedCount =
        itemsCount.trim() !== "" && Number.isFinite(Number(itemsCount))
          ? Math.max(0, Math.floor(Number(itemsCount)))
          : null;

      const payload = {
        kind,
        severity,
        source_brique: sourceBrique,
        title: title.trim(),
        body: body.trim(),
        items_count: parsedCount,
        action_label: actionLabel.trim() || null,
        action_href: actionHref.trim() || null,
        trigger_intro: kind === "intro",
        is_active: isActive,
        expires_at: expiresAt ? new Date(expiresAt).toISOString() : null,
      };

      const { error } = await client
        .from("portal_notifications")
        .insert(payload);

      if (error) {
        setFeedback({ type: "err", text: error.message });
        return;
      }

      setTitle("");
      setBody("");
      setItemsCount("");
      setExpiresAt("");
      setFeedback({
        type: "ok",
        text: "Notification enregistrée et prise en compte par la cloche.",
      });
      await loadAdminData();
    } catch (err) {
      setFeedback({ type: "err", text: (err as Error).message });
    } finally {
      setSubmitting(false);
    }
  }

  async function handlePublishWorkflowRun(run: WorkflowRunRow) {
    setSubmitting(true);
    setFeedback(null);
    const { error } = await publishWorkflowRunToBell(run);
    setSubmitting(false);

    if (error) {
      setFeedback({ type: "err", text: error });
      return;
    }

    setFeedback({
      type: "ok",
      text: `Mise à jour « ${run.workflow_name} » publiée dans la cloche.`,
    });
    await loadAdminData();
  }

  async function handleToggleActive(row: PortalNotificationRow) {
    try {
      const client = requireSupabase();
      const { error } = await client
        .from("portal_notifications")
        .update({ is_active: !row.is_active })
        .eq("id", row.id);

      if (error) {
        setFeedback({ type: "err", text: error.message });
        return;
      }
      await loadAdminData();
    } catch (err) {
      setFeedback({ type: "err", text: (err as Error).message });
    }
  }

  async function handleDeleteNotification(id: string) {
    try {
      const client = requireSupabase();
      const { error } = await client
        .from("portal_notifications")
        .delete()
        .eq("id", id);

      if (error) {
        setFeedback({ type: "err", text: error.message });
        return;
      }
      setFeedback({ type: "ok", text: "Notification supprimée." });
      await loadAdminData();
    } catch (err) {
      setFeedback({ type: "err", text: (err as Error).message });
    }
  }

  const activeCount = useMemo(
    () => notifications.filter((n) => n.is_active).length,
    [notifications]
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
              <Bell className="w-6 h-6 text-primary shrink-0" aria-hidden />
              <span>Gestion des notifications &amp; alertes</span>
            </h1>
            <p className="text-small text-ink-soft">
              Pilotez les messages de la cloche : slides « Découvrir Tout
              près », retours de workflows (avec occurrences) et alertes météo.
            </p>
          </div>

          {session && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={loadAdminData}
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
                  Authentification Supabase requise pour gérer les
                  notifications.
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
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="rounded-card border border-line bg-surface p-4 shadow-card">
                <p className="text-xs font-display font-bold uppercase text-ink-soft">
                  Notifications actives
                </p>
                <p className="font-display text-2xl font-extrabold text-primary mt-1">
                  {activeCount} / {notifications.length}
                </p>
              </div>

              <div className="rounded-card border border-line bg-surface p-4 shadow-card">
                <p className="text-xs font-display font-bold uppercase text-ink-soft flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-agenda" aria-hidden />
                  <span>Brique Agenda (aperçu)</span>
                </p>
                <p className="font-display text-2xl font-extrabold text-ink mt-1">
                  {briqueSnapshot.todayOrSoonEventsCount} sous 7j
                </p>
                <p className="text-xs text-ink-soft mt-0.5">
                  {briqueSnapshot.upcomingEventsCount} événements publiés au
                  total
                </p>
              </div>

              <div className="rounded-card border border-line bg-surface p-4 shadow-card">
                <p className="text-xs font-display font-bold uppercase text-ink-soft flex items-center gap-1.5">
                  <Database className="w-3.5 h-3.5 text-balades" aria-hidden />
                  <span>Derniers workflows</span>
                </p>
                <p className="font-display text-2xl font-extrabold text-ink mt-1">
                  {workflowRuns.length} exécutions
                </p>
              </div>
            </div>

            <section className="rounded-card border border-line bg-surface p-4 sm:p-6 shadow-card space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-h2 font-extrabold text-ink flex items-center gap-2">
                  <Plus className="w-5 h-5 text-primary" aria-hidden />
                  <span>Publier une notification dans la cloche</span>
                </h2>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => applyPreset("weather")}
                    className={`min-h-9 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-meteo-tint text-meteo border border-meteo/30 text-xs font-display font-bold cursor-pointer ${focusClass}`}
                  >
                    <CloudSun className="w-3.5 h-3.5" aria-hidden />
                    <span>Modèle alerte météo</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => applyPreset("workflow")}
                    className={`min-h-9 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-balades-tint text-balades border border-balades/30 text-xs font-display font-bold cursor-pointer ${focusClass}`}
                  >
                    <Sparkles className="w-3.5 h-3.5" aria-hidden />
                    <span>Modèle mise à jour</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => applyPreset("agenda_digest")}
                    className={`min-h-9 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-agenda-tint text-agenda border border-amber/40 text-xs font-display font-bold cursor-pointer ${focusClass}`}
                  >
                    <Calendar className="w-3.5 h-3.5" aria-hidden />
                    <span>Point agenda auto</span>
                  </button>
                </div>
              </div>

              <form onSubmit={handleCreateNotification} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <label className="space-y-1 text-small font-display font-bold text-ink">
                    <span>Type de notification</span>
                    <select
                      value={kind}
                      onChange={(e) =>
                        setKind(e.target.value as NotificationKind)
                      }
                      className={`w-full min-h-11 px-3 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
                    >
                      <option value="weather_alert">Alerte météo</option>
                      <option value="workflow">Mise à jour workflow</option>
                      <option value="intro">Découvrir Tout près (slides)</option>
                    </select>
                  </label>

                  <label className="space-y-1 text-small font-display font-bold text-ink">
                    <span>Niveau</span>
                    <select
                      value={severity}
                      onChange={(e) =>
                        setSeverity(e.target.value as NotificationSeverity)
                      }
                      className={`w-full min-h-11 px-3 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
                    >
                      <option value="info">Info</option>
                      <option value="vigilance">Vigilance</option>
                      <option value="alerte">Alerte forte</option>
                    </select>
                  </label>

                  <label className="space-y-1 text-small font-display font-bold text-ink">
                    <span>Brique concernée</span>
                    <select
                      value={sourceBrique}
                      onChange={(e) =>
                        setSourceBrique(e.target.value as SourceBrique)
                      }
                      className={`w-full min-h-11 px-3 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
                    >
                      <option value="meteo">Météo</option>
                      <option value="agenda">Agenda / Sorties</option>
                      <option value="balades">Balades &amp; Patrimoine</option>
                      <option value="services">Services</option>
                      <option value="portail">Portail</option>
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <label className="sm:col-span-2 space-y-1 text-small font-display font-bold text-ink">
                    <span>Titre</span>
                    <input
                      type="text"
                      required
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="Ex. : Vents forts jusqu'à 80 km/h sur le littoral"
                      className={`w-full min-h-11 px-3.5 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
                    />
                  </label>

                  <label className="space-y-1 text-small font-display font-bold text-ink">
                    <span>Occurrences mises à jour</span>
                    <input
                      type="number"
                      min={0}
                      value={itemsCount}
                      onChange={(e) => setItemsCount(e.target.value)}
                      placeholder="Ex. : 24"
                      className={`w-full min-h-11 px-3.5 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
                    />
                  </label>
                </div>

                <label className="block space-y-1 text-small font-display font-bold text-ink">
                  <span>Message</span>
                  <textarea
                    rows={2}
                    required
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    placeholder="Détails utiles pour les visiteurs..."
                    className={`w-full p-3.5 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
                  />
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <label className="space-y-1 text-small font-display font-bold text-ink">
                    <span>Libellé du lien (optionnel)</span>
                    <input
                      type="text"
                      value={actionLabel}
                      onChange={(e) => setActionLabel(e.target.value)}
                      placeholder="Voir la météo"
                      className={`w-full min-h-11 px-3.5 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
                    />
                  </label>

                  <label className="space-y-1 text-small font-display font-bold text-ink">
                    <span>URL cible (optionnel)</span>
                    <input
                      type="text"
                      value={actionHref}
                      onChange={(e) => setActionHref(e.target.value)}
                      placeholder="/meteo"
                      className={`w-full min-h-11 px-3.5 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
                    />
                  </label>

                  <label className="space-y-1 text-small font-display font-bold text-ink">
                    <span>Expiration (optionnel)</span>
                    <input
                      type="datetime-local"
                      value={expiresAt}
                      onChange={(e) => setExpiresAt(e.target.value)}
                      className={`w-full min-h-11 px-3.5 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <label className="inline-flex items-center gap-2 text-small font-semibold text-ink cursor-pointer">
                    <input
                      type="checkbox"
                      checked={isActive}
                      onChange={(e) => setIsActive(e.target.checked)}
                      className="h-4 w-4 rounded border-line accent-primary"
                    />
                    <span>Activer immédiatement</span>
                  </label>

                  <button
                    type="submit"
                    disabled={submitting}
                    className={`min-h-11 inline-flex items-center gap-2 px-5 py-2.5 rounded-control bg-primary text-white font-display font-bold text-small shadow-card hover:brightness-110 transition cursor-pointer ${focusClass}`}
                  >
                    <Send className="w-4 h-4" aria-hidden />
                    <span>Publier dans la cloche</span>
                  </button>
                </div>
              </form>
            </section>

            <section className="rounded-card border border-line bg-surface p-4 sm:p-6 shadow-card space-y-3">
              <h2 className="font-display text-h2 font-extrabold text-ink">
                Derniers workflows (mises à jour de données)
              </h2>

              {workflowRuns.length === 0 ? (
                <p className="text-small text-ink-soft">
                  Aucun retour de workflow enregistré pour l&apos;instant.
                </p>
              ) : (
                <div className="divide-y divide-line rounded-control border border-line bg-sable">
                  {workflowRuns.map((run) => (
                    <div
                      key={run.id}
                      className="p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <p className="text-small font-display font-bold text-ink">
                          {run.workflow_name}{" "}
                          <span className="text-primary">
                            - {run.items_updated} occurrence
                            {run.items_updated > 1 ? "s" : ""}
                          </span>
                        </p>
                        <p className="text-xs text-ink-soft">
                          Brique : <strong>{run.source_brique}</strong> •{" "}
                          {formatDateFr(run.ran_at)}
                          {run.summary ? ` — ${run.summary}` : ""}
                        </p>
                      </div>

                      <button
                        type="button"
                        disabled={submitting || run.published_to_bell}
                        onClick={() => handlePublishWorkflowRun(run)}
                        className={`min-h-10 shrink-0 px-3.5 py-2 rounded-control text-xs font-display font-bold transition cursor-pointer ${
                          run.published_to_bell
                            ? "bg-territoire-tint text-territoire border border-territoire/30 cursor-default"
                            : "bg-primary text-white hover:brightness-110"
                        } ${focusClass}`}
                      >
                        {run.published_to_bell
                          ? "Publié dans la cloche"
                          : "Ajouter à la cloche"}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="rounded-card border border-line bg-surface p-4 sm:p-6 shadow-card space-y-3">
              <h2 className="font-display text-h2 font-extrabold text-ink">
                Notifications enregistrées ({notifications.length})
              </h2>

              {loading ? (
                <p className="text-small text-ink-soft">Chargement...</p>
              ) : (
                <div className="space-y-2.5">
                  {notifications.map((row) => (
                    <div
                      key={row.id}
                      className="rounded-control border border-line bg-sable p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-full bg-surface border border-line px-2.5 py-0.5 text-[11px] font-display font-bold text-ink">
                            {row.kind}
                          </span>
                          <span className="rounded-full bg-primary-tint px-2.5 py-0.5 text-[11px] font-display font-bold text-primary">
                            {row.source_brique}
                          </span>
                          {typeof row.items_count === "number" && (
                            <span className="rounded-full bg-amber-tint px-2.5 py-0.5 text-[11px] font-display font-bold text-amber-ink">
                              {row.items_count} occurrence
                              {row.items_count > 1 ? "s" : ""}
                            </span>
                          )}
                          <span
                            className={`text-xs font-bold ${
                              row.is_active ? "text-ok" : "text-ink-soft"
                            }`}
                          >
                            {row.is_active ? "Active" : "Masquée"}
                          </span>
                        </div>

                        <p className="text-small font-display font-bold text-ink">
                          {row.title}
                        </p>
                        <p className="text-xs text-ink-soft">{row.body}</p>
                        <p className="text-[11px] text-ink-soft">
                          Expiration : {formatDateFr(row.expires_at)}
                        </p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleToggleActive(row)}
                          className={`min-h-10 px-3 py-1.5 rounded-control bg-surface border border-line text-xs font-display font-bold text-ink hover:bg-primary-tint/30 cursor-pointer ${focusClass}`}
                        >
                          {row.is_active ? "Désactiver" : "Activer"}
                        </button>

                        {!row.trigger_intro && (
                          <button
                            type="button"
                            onClick={() => handleDeleteNotification(row.id)}
                            aria-label={`Supprimer ${row.title}`}
                            className={`min-h-10 min-w-10 inline-flex items-center justify-center rounded-control bg-surface border border-line text-danger hover:bg-amber-tint/40 cursor-pointer ${focusClass}`}
                          >
                            <Trash2 className="w-4 h-4" aria-hidden />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
