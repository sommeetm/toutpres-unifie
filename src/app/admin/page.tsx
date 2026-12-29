"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { Session } from "@supabase/supabase-js";
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  Calendar,
  CheckCircle2,
  CloudSun,
  Compass,
  Copy,
  Database,
  Eye,
  Lock,
  LogOut,
  Network,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Sparkles,
  Star,
  Trash2,
  Wrench,
  XCircle,
} from "lucide-react";
import {
  getDefaultHrefForBrique,
  getDefaultLabelForBrique,
  getLocalIso,
  getTodayIso,
  parseCoord,
  publishWorkflowRunToBell,
  requireSupabase,
  type AdminEventRow,
  type BriqueSnapshot,
  type CategoryOption,
  type EditableEventState,
  type EventStatus,
  type NotificationKind,
  type NotificationSeverity,
  type PortalNotificationRow,
  type SourceBrique,
  type WorkflowRunRow,
} from "@/lib/admin-notifications";

type AdminTab = "notifications" | "events" | "suggestions";
type SuggestionStatus = "to_verify" | "verified" | "rejected";
type SuggestionActivityStatus =
  | "actif"
  | "ferme_definitivement"
  | "ferme_temporairement"
  | "demenage";

interface TerritoireServiceRow {
  id: string;
  created_at: string;
  updated_at: string;
  departement_code: string;
  commune_insee: string | null;
  commune_nom: string;
  code_postal?: string | null;
  id_service: string | null;
  siret?: string | null;
  nom: string;
  categorie: string;
  sous_type?: string | null;
  statut_activite?: SuggestionActivityStatus | string | null;
  adresse?: string | null;
  telephone: string | null;
  telephones_secondaires: string | null;
  email_contact: string | null;
  site_web: string | null;
  horaires_texte?: string | null;
  commentaire: string | null;
  status: SuggestionStatus;
}

const btnPrimary =
  "inline-flex items-center gap-1.5 bg-sky-700 hover:bg-sky-800 text-white font-semibold px-4 py-2 rounded-xl text-sm transition cursor-pointer";
const btnSecondary =
  "inline-flex items-center gap-1.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 font-semibold px-3.5 py-2 rounded-xl text-sm transition cursor-pointer";
const btnSuccess =
  "inline-flex items-center gap-1.5 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold px-4 py-2 rounded-xl text-sm transition cursor-pointer";

function resolveSuggestionActivityStatus(
  row: TerritoireServiceRow
): SuggestionActivityStatus {
  const raw = String(row.statut_activite || "").trim().toLowerCase();
  if (
    raw === "ferme_definitivement" ||
    raw === "ferme_temporairement" ||
    raw === "demenage" ||
    raw === "actif"
  ) {
    return raw;
  }

  const comment = String(row.commentaire || "");
  const tagMatch = comment.match(
    /\[statut:(ferme_definitivement|ferme_temporairement|demenage|actif)\]/i
  );
  if (tagMatch) {
    return tagMatch[1].toLowerCase() as SuggestionActivityStatus;
  }

  const normComment = comment
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  if (
    /\b(ferme definitivement|plus en activite|cessation d activite|radiation|en liquidation)\b/.test(
      normComment
    )
  ) {
    return "ferme_definitivement";
  }

  return "actif";
}

function getActivityBadge(status: SuggestionActivityStatus): {
  label: string;
  className: string;
} {
  switch (status) {
    case "ferme_definitivement":
      return {
        label: "Plus en activité (fermé)",
        className: "bg-red-100 text-red-800",
      };
    case "ferme_temporairement":
      return {
        label: "Fermeture temporaire",
        className: "bg-orange-100 text-orange-800",
      };
    case "demenage":
      return {
        label: "Déménagé",
        className: "bg-purple-100 text-purple-800",
      };
    default:
      return {
        label: "Actif",
        className: "bg-sky-50 text-sky-800",
      };
  }
}

function buildOverrideSnippet(row: TerritoireServiceRow): string {
  const activity = resolveSuggestionActivityStatus(row);
  const isClosed = activity === "ferme_definitivement";
  const secondaryList = (row.telephones_secondaires || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const today = getTodayIso();
  const key = row.id_service || (row.siret ? `siret:${row.siret}` : row.id);

  const patch: Record<string, unknown> = isClosed
    ? {
        actif: false,
        estActif: false,
        statutActivite: "ferme_definitivement",
        updatedAt: today,
        note:
          row.commentaire?.trim() ||
          `Fermeture définitive validée (${row.nom})`,
      }
    : {
        statutActivite: activity,
        sousType: row.sous_type?.trim() || null,
        telephone: row.telephone?.trim() || null,
        telephonesSecondaires: secondaryList,
        email: row.email_contact?.trim() || null,
        siteWeb: row.site_web?.trim() || null,
        horairesTexte: row.horaires_texte?.trim() || null,
        updatedAt: today,
        note:
          row.commentaire?.trim() || `Validé via modération (${row.nom})`,
      };

  return JSON.stringify({ [key]: patch }, null, 2);
}

export default function AdminPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [loggingIn, setLoggingIn] = useState(false);

  const [activeTab, setActiveTab] = useState<AdminTab>("notifications");
  const [feedback, setFeedback] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  // --- ÉTAT NOTIFICATIONS & WORKFLOWS ---
  const [notifications, setNotifications] = useState<PortalNotificationRow[]>([]);
  const [workflowRuns, setWorkflowRuns] = useState<WorkflowRunRow[]>([]);
  const [pendingBaladesCount, setPendingBaladesCount] = useState<number>(0);
  const [briqueSnapshot, setBriqueSnapshot] = useState<BriqueSnapshot>({
    upcomingEventsCount: 0,
    todayOrSoonEventsCount: 0,
  });
  const [loadingNotifs, setLoadingNotifs] = useState(false);
  const [submittingNotif, setSubmittingNotif] = useState(false);

  const [kind, setKind] = useState<NotificationKind>("weather_alert");
  const [severity, setSeverity] = useState<NotificationSeverity>("vigilance");
  const [sourceBrique, setSourceBrique] = useState<SourceBrique>("meteo");
  const [notifTitle, setNotifTitle] = useState("");
  const [notifBody, setNotifBody] = useState("");
  const [itemsCount, setItemsCount] = useState("");
  const [actionLabel, setActionLabel] = useState("Voir les prévisions");
  const [actionHref, setActionHref] = useState("/meteo");
  const [expiresAt, setExpiresAt] = useState("");
  const [isActive, setIsActive] = useState(true);

  // --- ÉTAT ÉVÉNEMENTS ---
  const [events, setEvents] = useState<AdminEventRow[]>([]);
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  const [editingEvent, setEditingEvent] = useState<EditableEventState | null>(
    null
  );
  const [savingEdit, setSavingEdit] = useState(false);

  // --- ÉTAT MODIFICATION SERVICES (TABLE UNIQUE territoire_services) ---
  const [suggestions, setSuggestions] = useState<TerritoireServiceRow[]>([]);
  const [suggestionStatusFilter, setSuggestionStatusFilter] =
    useState<string>("to_verify");
  const [suggestionDeptFilter, setSuggestionDeptFilter] =
    useState<string>("all");
  const [suggestionSearch, setSuggestionSearch] = useState<string>("");
  const [pendingSuggestionDeleteId, setPendingSuggestionDeleteId] = useState<
    string | null
  >(null);
  const [busySuggestionId, setBusySuggestionId] = useState<string | null>(null);

  const [newTitle, setNewTitle] = useState("");
  const [newCommune, setNewCommune] = useState("");
  const [newVenueName, setNewVenueName] = useState("");
  const [newAddress, setNewAddress] = useState("");
  const [newLatitude, setNewLatitude] = useState("");
  const [newLongitude, setNewLongitude] = useState("");
  const [newStartDate, setNewStartDate] = useState("");
  const [newEndDate, setNewEndDate] = useState("");
  const [newStartTime, setNewStartTime] = useState("");
  const [newEndTime, setNewEndTime] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newOfficialUrl, setNewOfficialUrl] = useState("");
  const [newImageUrl, setNewImageUrl] = useState("");
  const [newIsFree, setNewIsFree] = useState<string>("true");
  const [newPriceInfo, setNewPriceInfo] = useState("");
  const [newCategoryId, setNewCategoryId] = useState<number>(1);
  const [saving, setSaving] = useState(false);

  const loadAllAdminData = useCallback(async () => {
    setLoadingNotifs(true);
    const todayStr = getTodayIso();

    try {
      const client = requireSupabase();
      const [evRes, catRes, notifRes, runsRes, proposalsRes, suggRes] =
        await Promise.all([
          client
            .from("events")
            .select("*, event_categories(categories(id, slug, name))")
            .order("start_date", { ascending: true }),
          client.from("categories").select("id, name, slug").order("display_order"),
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
            .from("balade_proposals")
            .select("id", { count: "exact", head: true })
            .eq("status", "pending"),
          client
            .from("territoire_services")
            .select("*")
            .order("created_at", { ascending: false }),
        ]);

      if (evRes.error) {
        setFeedback({ type: "err", text: evRes.error.message });
      } else if (evRes.data) {
        const list = evRes.data as AdminEventRow[];
        setEvents(list);

        const in7Days = new Date();
        in7Days.setDate(in7Days.getDate() + 7);
        const limit7Str = getLocalIso(in7Days);

        const upcoming = list.filter(
          (e) =>
            e.status === "published" && String(e.start_date || "") >= todayStr
        );
        const soon = upcoming.filter(
          (e) => String(e.start_date || "").slice(0, 10) <= limit7Str
        );

        setBriqueSnapshot({
          upcomingEventsCount: upcoming.length,
          todayOrSoonEventsCount: soon.length,
        });
      }

      if (catRes.data) {
        const cats = catRes.data as CategoryOption[];
        setCategories(cats);
        if (cats[0]) {
          setNewCategoryId((prev) => prev || cats[0].id);
        }
      }

      if (notifRes.data) {
        setNotifications(notifRes.data as PortalNotificationRow[]);
      }

      if (runsRes.data) {
        setWorkflowRuns(runsRes.data as WorkflowRunRow[]);
      }

      if (!proposalsRes.error && typeof proposalsRes.count === "number") {
        setPendingBaladesCount(proposalsRes.count);
      }

      if (!suggRes.error && Array.isArray(suggRes.data)) {
        setSuggestions(suggRes.data as TerritoireServiceRow[]);
      }
    } catch (err) {
      setFeedback({ type: "err", text: (err as Error).message });
    } finally {
      setLoadingNotifs(false);
    }
  }, []);

  useEffect(() => {
    let mounted = true;

    try {
      const client = requireSupabase();
      client.auth.getSession().then(({ data }) => {
        if (!mounted) return;
        const sess = data.session ?? null;
        setSession(sess);
        setAuthChecking(false);
        if (sess) {
          loadAllAdminData();
        }
      });

      const { data: listener } = client.auth.onAuthStateChange(
        (_event, sess) => {
          if (!mounted) return;
          setSession(sess);
          setAuthChecking(false);
          if (sess) {
            loadAllAdminData();
          } else {
            setEvents([]);
            setNotifications([]);
            setWorkflowRuns([]);
            setSuggestions([]);
            setPendingBaladesCount(0);
          }
        }
      );

      return () => {
        mounted = false;
        listener.subscription.unsubscribe();
      };
    } catch (err) {
      if (mounted) {
        setAuthError((err as Error).message);
        setAuthChecking(false);
      }
    }
  }, [loadAllAdminData]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setAuthError("");
    setLoggingIn(true);
    try {
      const client = requireSupabase();
      const { error } = await client.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (error) {
        setAuthError("Identifiants incorrects.");
      } else {
        setPassword("");
      }
    } catch (err) {
      setAuthError((err as Error).message);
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

  function applyNotifPreset(preset: "weather" | "workflow" | "agenda_digest") {
    if (preset === "weather") {
      setKind("weather_alert");
      setSeverity("vigilance");
      setSourceBrique("meteo");
      setNotifTitle("Alerte vents forts / conditions sensibles");
      setNotifBody(
        "Rafales annoncées dans le département : prudence sur le littoral, les plans d'eau et les parcours exposés."
      );
      setItemsCount("");
      setActionLabel(getDefaultLabelForBrique("meteo"));
      setActionHref(getDefaultHrefForBrique("meteo"));
    } else if (preset === "workflow") {
      setKind("workflow");
      setSeverity("info");
      setSourceBrique("balades");
      setNotifTitle("Mise à jour des données balades");
      setNotifBody(
        "Synchronisation des parcours, lieux et itinéraires terminée."
      );
      setItemsCount("12");
      setActionLabel(getDefaultLabelForBrique("balades"));
      setActionHref(getDefaultHrefForBrique("balades"));
    } else {
      setKind("workflow");
      setSeverity("info");
      setSourceBrique("agenda");
      setNotifTitle(
        `${briqueSnapshot.todayOrSoonEventsCount} sorties à venir sous 7 jours`
      );
      setNotifBody(
        `${briqueSnapshot.upcomingEventsCount} événements publiés au total dans l'agenda local.`
      );
      setItemsCount(String(briqueSnapshot.todayOrSoonEventsCount));
      setActionLabel(getDefaultLabelForBrique("agenda"));
      setActionHref(getDefaultHrefForBrique("agenda"));
    }
  }

  async function handleCreateNotification(e: React.FormEvent) {
    e.preventDefault();
    if (!notifTitle.trim() || !notifBody.trim()) return;

    setSubmittingNotif(true);
    setFeedback(null);

    try {
      const client = requireSupabase();
      const parsedCount =
        itemsCount.trim() !== "" && Number.isFinite(Number(itemsCount))
          ? Math.max(0, Math.floor(Number(itemsCount)))
          : null;

      const { error } = await client.from("portal_notifications").insert({
        kind,
        severity,
        source_brique: sourceBrique,
        title: notifTitle.trim(),
        body: notifBody.trim(),
        items_count: parsedCount,
        action_label: actionLabel.trim() || null,
        action_href: actionHref.trim() || null,
        trigger_intro: kind === "intro",
        is_active: isActive,
        expires_at: expiresAt ? new Date(expiresAt).toISOString() : null,
      });

      if (error) {
        setFeedback({ type: "err", text: error.message });
        return;
      }

      setNotifTitle("");
      setNotifBody("");
      setItemsCount("");
      setExpiresAt("");
      setFeedback({ type: "ok", text: "Notification publiée dans la cloche." });
      await loadAllAdminData();
    } catch (err) {
      setFeedback({ type: "err", text: (err as Error).message });
    } finally {
      setSubmittingNotif(false);
    }
  }

  async function handlePublishWorkflowRun(run: WorkflowRunRow) {
    setSubmittingNotif(true);
    setFeedback(null);
    const { error } = await publishWorkflowRunToBell(run);
    setSubmittingNotif(false);

    if (error) {
      setFeedback({ type: "err", text: error });
      return;
    }

    setFeedback({
      type: "ok",
      text: `Mise à jour « ${run.workflow_name} » ajoutée à la cloche.`,
    });
    await loadAllAdminData();
  }

  async function handleToggleNotifActive(row: PortalNotificationRow) {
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
      await loadAllAdminData();
    } catch (err) {
      setFeedback({ type: "err", text: (err as Error).message });
    }
  }

  async function handleDeleteNotif(id: string) {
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
      await loadAllAdminData();
    } catch (err) {
      setFeedback({ type: "err", text: (err as Error).message });
    }
  }

  async function updateSuggestionStatus(
    id: string,
    status: SuggestionStatus
  ) {
    setBusySuggestionId(id);
    setFeedback(null);
    try {
      const client = requireSupabase();
      const { data, error } = await client
        .from("territoire_services")
        .update({ status, updated_at: new Date().toISOString() })
        .eq("id", id)
        .select("id");

      if (error) {
        setFeedback({ type: "err", text: error.message });
        return;
      }
      if (!data || data.length === 0) {
        setFeedback({
          type: "err",
          text: "Mise à jour bloquée par RLS (politique UPDATE manquante sur territoire_services).",
        });
        return;
      }
      setFeedback({
        type: "ok",
        text:
          status === "verified"
            ? "Service validé et publié immédiatement sur le portail."
            : status === "rejected"
              ? "Service refusé."
              : "Service remis en attente de vérification.",
      });
      await loadAllAdminData();
    } catch (err) {
      setFeedback({ type: "err", text: (err as Error).message });
    } finally {
      setBusySuggestionId(null);
    }
  }

  async function confirmDeleteSuggestion(id: string) {
    setBusySuggestionId(id);
    setFeedback(null);
    try {
      const client = requireSupabase();
      const { data, error } = await client
        .from("territoire_services")
        .delete()
        .eq("id", id)
        .select("id");
      setPendingSuggestionDeleteId(null);
      if (error) {
        setFeedback({ type: "err", text: error.message });
        return;
      }
      if (!data || data.length === 0) {
        setFeedback({
          type: "err",
          text: "Suppression bloquée par RLS (politique DELETE manquante sur territoire_services).",
        });
        return;
      }
      setFeedback({ type: "ok", text: "Service supprimé." });
      await loadAllAdminData();
    } catch (err) {
      setPendingSuggestionDeleteId(null);
      setFeedback({ type: "err", text: (err as Error).message });
    } finally {
      setBusySuggestionId(null);
    }
  }

  async function handleCopyOverride(row: TerritoireServiceRow) {
    const snippet = buildOverrideSnippet(row);
    try {
      await navigator.clipboard.writeText(snippet);
      setFeedback({
        type: "ok",
        text: `JSON override copié pour ${row.nom} (dept-${row.departement_code.toLowerCase()}.json).`,
      });
    } catch {
      setFeedback({
        type: "err",
        text: "Copie impossible dans le presse-papiers.",
      });
    }
  }

  async function updateStatus(id: string, status: EventStatus) {
    try {
      const client = requireSupabase();
      const { error } = await client
        .from("events")
        .update({ status, updated_at: new Date().toISOString() })
        .eq("id", id);
      if (error) {
        setFeedback({ type: "err", text: error.message });
        return;
      }
      await loadAllAdminData();
    } catch (err) {
      setFeedback({ type: "err", text: (err as Error).message });
    }
  }

  async function toggleFeatured(id: string, current: boolean) {
    try {
      const client = requireSupabase();
      const { error } = await client
        .from("events")
        .update({ is_featured: !current })
        .eq("id", id);
      if (error) {
        setFeedback({ type: "err", text: error.message });
        return;
      }
      await loadAllAdminData();
    } catch (err) {
      setFeedback({ type: "err", text: (err as Error).message });
    }
  }

  async function confirmDeleteEvent(id: string) {
    try {
      const client = requireSupabase();
      const { error } = await client.from("events").delete().eq("id", id);
      setPendingDeleteId(null);
      if (error) {
        setFeedback({ type: "err", text: error.message });
        return;
      }
      setFeedback({ type: "ok", text: "Événement supprimé." });
      await loadAllAdminData();
    } catch (err) {
      setPendingDeleteId(null);
      setFeedback({ type: "err", text: (err as Error).message });
    }
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingEvent) return;
    setSavingEdit(true);
    setFeedback(null);

    try {
      const client = requireSupabase();
      const lat = parseCoord(editingEvent.latitude);
      const lon = parseCoord(editingEvent.longitude);

      const { error } = await client
        .from("events")
        .update({
          title: editingEvent.title.trim(),
          commune_name: (editingEvent.commune_name || "").trim(),
          venue_name: editingEvent.venue_name?.trim() || null,
          address: editingEvent.address?.trim() || null,
          latitude: lat,
          longitude: lon,
          is_exact_location: Boolean(editingEvent.is_exact_location),
          start_date: editingEvent.start_date,
          end_date: editingEvent.end_date || editingEvent.start_date,
          start_time: editingEvent.start_time || null,
          end_time: editingEvent.end_time || null,
          schedule_details: editingEvent.schedule_details?.trim() || null,
          is_free: editingEvent.is_free ?? null,
          price_info: editingEvent.price_info?.trim() || null,
          official_url: editingEvent.official_url?.trim() || null,
          image_url: editingEvent.image_url?.trim() || null,
          description: (editingEvent.description || "").trim(),
          manual_override: true,
          updated_at: new Date().toISOString(),
        })
        .eq("id", editingEvent.id);

      if (error) {
        setFeedback({
          type: "err",
          text: `Erreur lors de la mise à jour : ${error.message}`,
        });
        return;
      }

      const nextCategoryId = editingEvent.category_id ?? null;
      const prevCategoryId = editingEvent.initial_category_id ?? null;

      if (nextCategoryId !== prevCategoryId) {
        const { error: delCatError } = await client
          .from("event_categories")
          .delete()
          .eq("event_id", editingEvent.id);

        if (delCatError) {
          setFeedback({
            type: "err",
            text: `Événement enregistré, mais impossible de réinitialiser la catégorie : ${delCatError.message}`,
          });
          return;
        }

        if (nextCategoryId !== null) {
          const { error: insCatError } = await client
            .from("event_categories")
            .insert({
              event_id: editingEvent.id,
              category_id: nextCategoryId,
            });

          if (insCatError) {
            setFeedback({
              type: "err",
              text: `Événement enregistré, mais erreur lors de l'ajout de la catégorie : ${insCatError.message}`,
            });
            return;
          }
        }
      }

      setEditingEvent(null);
      setFeedback({ type: "ok", text: "Événement enregistré et verrouillé." });
      await loadAllAdminData();
    } catch (err) {
      setFeedback({ type: "err", text: (err as Error).message });
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleCreateEvent(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);

    try {
      const client = requireSupabase();
      const { data: communeMatch } = await client
        .from("communes")
        .select("code_insee, name, latitude, longitude")
        .ilike("name", newCommune.trim())
        .limit(1)
        .single();

      const manualLat = parseCoord(newLatitude);
      const manualLon = parseCoord(newLongitude);
      const hasManualCoords = manualLat !== null && manualLon !== null;

      const finalLat = hasManualCoords
        ? manualLat
        : communeMatch?.latitude ?? null;
      const finalLon = hasManualCoords
        ? manualLon
        : communeMatch?.longitude ?? null;

      const slug = `${newTitle
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, "-")}-${newStartDate}-${Date.now()
        .toString()
        .slice(-4)}`;

      const { data: created, error } = await client
        .from("events")
        .insert({
          slug,
          title: newTitle.trim(),
          description: newDescription.trim(),
          start_date: newStartDate,
          end_date: newEndDate || newStartDate,
          start_time: newStartTime || null,
          end_time: newEndTime || null,
          commune_insee: communeMatch?.code_insee || null,
          commune_name: communeMatch?.name || newCommune.trim(),
          venue_name: newVenueName.trim() || null,
          address: newAddress.trim() || null,
          latitude: finalLat,
          longitude: finalLon,
          is_exact_location: hasManualCoords,
          is_free:
            newIsFree === "true" ? true : newIsFree === "false" ? false : null,
          price_info: newPriceInfo.trim() || null,
          image_url: newImageUrl.trim() || null,
          official_url: newOfficialUrl.trim() || null,
          status: "published",
          manual_override: true,
        })
        .select("id")
        .single();

      if (!error && created) {
        await client
          .from("event_categories")
          .insert({ event_id: created.id, category_id: newCategoryId });

        setNewTitle("");
        setNewCommune("");
        setNewVenueName("");
        setNewAddress("");
        setNewLatitude("");
        setNewLongitude("");
        setNewStartDate("");
        setNewEndDate("");
        setNewStartTime("");
        setNewEndTime("");
        setNewDescription("");
        setNewOfficialUrl("");
        setNewImageUrl("");
        setNewPriceInfo("");
        setShowCreateForm(false);
        setFeedback({ type: "ok", text: "Événement publié." });
        await loadAllAdminData();
      } else if (error) {
        setFeedback({
          type: "err",
          text: `Erreur lors de la création : ${error.message}`,
        });
      }
    } catch (err) {
      setFeedback({ type: "err", text: (err as Error).message });
    } finally {
      setSaving(false);
    }
  }

  const activeNotifsCount = useMemo(
    () => notifications.filter((n) => n.is_active).length,
    [notifications]
  );

  const suggestionStats = useMemo(
    () => ({
      to_verify: suggestions.filter((s) => s.status === "to_verify").length,
      verified: suggestions.filter((s) => s.status === "verified").length,
      rejected: suggestions.filter((s) => s.status === "rejected").length,
    }),
    [suggestions]
  );

  const suggestionDepts = useMemo(() => {
    const set = new Set<string>();
    for (const s of suggestions) {
      if (s.departement_code) set.add(s.departement_code.toUpperCase());
    }
    return Array.from(set).sort();
  }, [suggestions]);

  const displayedSuggestions = useMemo(() => {
    const q = suggestionSearch.toLowerCase().trim();
    return suggestions.filter((s) => {
      const matchesStatus =
        suggestionStatusFilter === "all" || s.status === suggestionStatusFilter;
      const matchesDept =
        suggestionDeptFilter === "all" ||
        (s.departement_code || "").toUpperCase() === suggestionDeptFilter;
      const activity = resolveSuggestionActivityStatus(s);
      const matchesQuery =
        !q ||
        s.nom?.toLowerCase().includes(q) ||
        (s.commune_insee || "").toLowerCase().includes(q) ||
        (s.commune_nom || "").toLowerCase().includes(q) ||
        (s.categorie || "").toLowerCase().includes(q) ||
        activity.toLowerCase().includes(q) ||
        (s.telephone || "").toLowerCase().includes(q) ||
        (s.email_contact || "").toLowerCase().includes(q) ||
        (s.commentaire || "").toLowerCase().includes(q);
      return matchesStatus && matchesDept && matchesQuery;
    });
  }, [
    suggestions,
    suggestionStatusFilter,
    suggestionDeptFilter,
    suggestionSearch,
  ]);

  if (authChecking) {
    return (
      <div className="max-w-6xl mx-auto px-4 py-12">
        <p className="text-sm text-slate-600">Vérification de la session...</p>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="max-w-md mx-auto px-4 py-16">
        <div className="bg-white p-8 rounded-3xl border border-slate-200 shadow-sm">
          <h1 className="text-2xl font-bold text-slate-900">
            Espace Administrateur
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Connectez-vous pour gérer les notifications et les événements.
          </p>

          <form onSubmit={handleLogin} className="mt-6 space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Email
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm bg-white text-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Mot de passe
              </label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm bg-white text-slate-900"
              />
            </div>
            {authError && (
              <p className="text-xs text-red-600 font-medium">{authError}</p>
            )}
            <button
              type="submit"
              disabled={loggingIn}
              className={`${btnPrimary} w-full justify-center py-2.5`}
            >
              {loggingIn ? "Connexion..." : "Se connecter"}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const stats = {
    published: events.filter((e) => e.status === "published").length,
    to_verify: events.filter((e) => e.status === "to_verify").length,
    cancelled: events.filter((e) => e.status === "cancelled").length,
    expired: events.filter((e) => e.status === "expired").length,
  };

  const displayedEvents = events.filter((e) => {
    const matchesStatus = statusFilter === "all" || e.status === statusFilter;
    const q = searchQuery.toLowerCase().trim();
    const categoryName = e.event_categories?.[0]?.categories?.name || "";
    const matchesQuery =
      !q ||
      e.title?.toLowerCase().includes(q) ||
      e.commune_name?.toLowerCase().includes(q) ||
      categoryName.toLowerCase().includes(q);
    return matchesStatus && matchesQuery;
  });

  return (
    <div className="max-w-6xl mx-auto px-4 py-8 space-y-8 text-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-700 hover:underline mb-1"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Retour au portail</span>
          </Link>
          <h1 className="text-2xl font-extrabold text-slate-900">
            Tableau de bord Administrateur
          </h1>
          <p className="text-sm text-slate-600">
            Notifications, alertes météo, workflows, propositions balades,
            modération services et événements
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={loadAllAdminData}
            className={btnSecondary}
          >
            <RefreshCw
              className={`w-4 h-4 ${loadingNotifs ? "animate-spin" : ""}`}
            />
            <span>Actualiser</span>
          </button>
          <Link href="/admin/balades" className={btnSecondary}>
            <Compass className="w-4 h-4" />
            <span>
              Propositions balades
              {pendingBaladesCount > 0 ? ` (${pendingBaladesCount})` : ""}
            </span>
          </Link>
          <Link href="/admin/kit-reseaux" className={btnSecondary}>
            <Network className="w-4 h-4" />
            <span>Kit réseaux</span>
          </Link>
          <Link href="/admin/notifications" className={btnSecondary}>
            <Bell className="w-4 h-4" />
            <span>Page notifications</span>
          </Link>
          {activeTab === "events" && (
            <button
              type="button"
              onClick={() => {
                setEditingEvent(null);
                setShowCreateForm(!showCreateForm);
              }}
              className={btnSuccess}
            >
              <Plus className="w-4 h-4" />
              <span>Ajouter un événement</span>
            </button>
          )}
          <button type="button" onClick={handleLogout} className={btnSecondary}>
            <LogOut className="w-4 h-4" />
            <span>Déconnexion</span>
          </button>
        </div>
      </div>

      {/* Onglets principaux en style bouton */}
      <div className="flex flex-wrap items-center gap-2.5 border-b border-slate-200 pb-4">
        <button
          type="button"
          onClick={() => setActiveTab("notifications")}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold transition cursor-pointer ${
            activeTab === "notifications"
              ? "bg-sky-700 text-white shadow-sm hover:bg-sky-800"
              : "bg-white text-slate-800 border border-slate-300 hover:bg-slate-50"
          }`}
        >
          <Bell className="w-4 h-4" />
          <span>Notifications &amp; Workflows ({activeNotifsCount} actives)</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("events")}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold transition cursor-pointer ${
            activeTab === "events"
              ? "bg-sky-700 text-white shadow-sm hover:bg-sky-800"
              : "bg-white text-slate-800 border border-slate-300 hover:bg-slate-50"
          }`}
        >
          <Calendar className="w-4 h-4" />
          <span>Événements ({events.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("suggestions")}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold transition cursor-pointer ${
            activeTab === "suggestions"
              ? "bg-sky-700 text-white shadow-sm hover:bg-sky-800"
              : "bg-white text-slate-800 border border-slate-300 hover:bg-slate-50"
          }`}
        >
          <Wrench className="w-4 h-4" />
          <span>
            Modifications services
            {suggestionStats.to_verify > 0
              ? ` (${suggestionStats.to_verify})`
              : ""}
          </span>
        </button>
      </div>

      {feedback && (
        <div
          className={`rounded-xl border px-4 py-3 text-sm font-medium ${
            feedback.type === "ok"
              ? "bg-emerald-50 border-emerald-300 text-emerald-900"
              : "bg-red-50 border-red-300 text-red-900"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {activeTab === "suggestions" && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-white p-4 rounded-2xl border border-slate-200">
              <span className="text-xs text-slate-500">En attente</span>
              <p className="text-2xl font-extrabold text-amber-600 mt-1">
                {suggestionStats.to_verify}
              </p>
            </div>
            <div className="bg-white p-4 rounded-2xl border border-slate-200">
              <span className="text-xs text-slate-500">Validées</span>
              <p className="text-2xl font-extrabold text-emerald-700 mt-1">
                {suggestionStats.verified}
              </p>
            </div>
            <div className="bg-white p-4 rounded-2xl border border-slate-200">
              <span className="text-xs text-slate-500">Refusées</span>
              <p className="text-2xl font-extrabold text-slate-600 mt-1">
                {suggestionStats.rejected}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {[
                {
                  id: "to_verify",
                  label: `En attente (${suggestionStats.to_verify})`,
                },
                {
                  id: "verified",
                  label: `Validées (${suggestionStats.verified})`,
                },
                {
                  id: "rejected",
                  label: `Refusées (${suggestionStats.rejected})`,
                },
                { id: "all", label: `Toutes (${suggestions.length})` },
              ].map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setSuggestionStatusFilter(st.id)}
                  className={`px-3.5 py-1.5 rounded-full font-semibold transition cursor-pointer ${
                    suggestionStatusFilter === st.id
                      ? "bg-sky-700 text-white"
                      : "bg-white border border-slate-300 text-slate-800 hover:bg-slate-50"
                  }`}
                >
                  {st.label}
                </button>
              ))}

              {suggestionDepts.length > 0 && (
                <select
                  value={suggestionDeptFilter}
                  onChange={(e) => setSuggestionDeptFilter(e.target.value)}
                  aria-label="Filtrer par département"
                  className="px-3 py-1.5 rounded-full border border-slate-300 bg-white text-slate-800 font-semibold"
                >
                  <option value="all">Tous départements</option>
                  {suggestionDepts.map((d) => (
                    <option key={d} value={d}>
                      Dept {d}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                placeholder="Rechercher service, INSEE, tél..."
                value={suggestionSearch}
                onChange={(e) => setSuggestionSearch(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 text-sm rounded-xl border border-slate-300 bg-white text-slate-900"
              />
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 overflow-x-auto">
            {displayedSuggestions.length === 0 ? (
              <p className="p-6 text-sm text-slate-500 text-center">
                Aucun service ou modification ne correspond à ces filtres.
              </p>
            ) : (
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500 uppercase">
                  <tr>
                    <th className="p-4">Service &amp; ID</th>
                    <th className="p-4">Dept / INSEE</th>
                    <th className="p-4">Coordonnées</th>
                    <th className="p-4">Statut</th>
                    <th className="p-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {displayedSuggestions.map((row) => {
                    const isBusy = busySuggestionId === row.id;
                    const isConfirmingDel =
                      pendingSuggestionDeleteId === row.id;
                    const activityStatus = resolveSuggestionActivityStatus(row);
                    const activityBadge = getActivityBadge(activityStatus);
                    const displayId =
                      row.id_service || (row.siret ? `siret:${row.siret}` : row.id);

                    return (
                      <tr key={row.id} className="hover:bg-slate-50/70 align-top">
                        <td className="p-4 max-w-xs">
                          <p className="font-semibold text-slate-900">
                            {row.nom}
                          </p>
                          <p className="text-xs text-slate-500">
                            {row.categorie || "Catégorie non précisée"}
                            {row.sous_type ? ` · ${row.sous_type}` : ""}
                          </p>
                          <p className="text-[11px] font-mono text-slate-400 break-all mt-1">
                            {displayId}
                          </p>
                          {row.commentaire && (
                            <p className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 mt-2">
                              {row.commentaire}
                            </p>
                          )}
                        </td>
                        <td className="p-4 text-xs text-slate-700 whitespace-nowrap">
                          <p className="font-bold">Dept {row.departement_code}</p>
                          <p className="font-mono text-slate-500">
                            {row.commune_insee || "—"}
                          </p>
                          <p className="text-[11px] text-slate-400 mt-1">
                            {new Date(row.created_at).toLocaleDateString("fr-FR")}
                          </p>
                        </td>
                        <td className="p-4 text-xs text-slate-700 space-y-1">
                          {row.telephone && (
                            <p>
                              <span className="font-semibold">Tél :</span>{" "}
                              {row.telephone}
                            </p>
                          )}
                          {row.telephones_secondaires && (
                            <p>
                              <span className="font-semibold">Autres :</span>{" "}
                              {row.telephones_secondaires}
                            </p>
                          )}
                          {row.email_contact && (
                            <p>
                              <span className="font-semibold">Email :</span>{" "}
                              {row.email_contact}
                            </p>
                          )}
                          {row.site_web && (
                            <p className="break-all">
                              <span className="font-semibold">Site :</span>{" "}
                              {row.site_web}
                            </p>
                          )}
                          {!row.telephone &&
                            !row.telephones_secondaires &&
                            !row.email_contact &&
                            !row.site_web && (
                              <span className="italic text-slate-400">
                                Aucun champ renseigné
                              </span>
                            )}
                        </td>
                        <td className="p-4 whitespace-nowrap space-y-1.5">
                          <span
                            className={`inline-block text-xs font-semibold px-2.5 py-1 rounded-full ${
                              row.status === "verified"
                                ? "bg-emerald-100 text-emerald-800"
                                : row.status === "to_verify"
                                  ? "bg-amber-100 text-amber-800"
                                  : "bg-slate-100 text-slate-700"
                            }`}
                          >
                            {row.status}
                          </span>
                          <div>
                            <span
                              className={`inline-block text-[11px] font-semibold px-2 py-0.5 rounded-full ${activityBadge.className}`}
                            >
                              {activityBadge.label}
                            </span>
                          </div>
                        </td>
                        <td className="p-4">
                          <div className="flex items-center justify-end gap-1.5 flex-wrap">
                            <button
                              type="button"
                              disabled={isBusy}
                              title="Copier le bloc JSON override"
                              onClick={() => handleCopyOverride(row)}
                              className="p-1.5 rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200 cursor-pointer disabled:opacity-50"
                            >
                              <Copy className="w-4 h-4" />
                            </button>
                            {row.status !== "verified" && (
                              <button
                                type="button"
                                disabled={isBusy}
                                title="Valider"
                                onClick={() =>
                                  updateSuggestionStatus(row.id, "verified")
                                }
                                className="p-1.5 rounded-lg bg-emerald-50 text-emerald-700 hover:bg-emerald-100 cursor-pointer disabled:opacity-50"
                              >
                                <CheckCircle2 className="w-4 h-4" />
                              </button>
                            )}
                            {row.status !== "rejected" && (
                              <button
                                type="button"
                                disabled={isBusy}
                                title="Refuser"
                                onClick={() =>
                                  updateSuggestionStatus(row.id, "rejected")
                                }
                                className="p-1.5 rounded-lg bg-amber-50 text-amber-700 hover:bg-amber-100 cursor-pointer disabled:opacity-50"
                              >
                                <XCircle className="w-4 h-4" />
                              </button>
                            )}
                            {row.status !== "to_verify" && (
                              <button
                                type="button"
                                disabled={isBusy}
                                title="Remettre en attente"
                                onClick={() =>
                                  updateSuggestionStatus(row.id, "to_verify")
                                }
                                className="p-1.5 rounded-lg bg-sky-50 text-sky-700 hover:bg-sky-100 cursor-pointer disabled:opacity-50"
                              >
                                <RotateCcw className="w-4 h-4" />
                              </button>
                            )}
                            {isConfirmingDel ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => confirmDeleteSuggestion(row.id)}
                                  className="px-2 py-1 rounded-lg bg-red-600 text-white text-xs font-bold cursor-pointer"
                                >
                                  Confirmer
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPendingSuggestionDeleteId(null)
                                  }
                                  className="px-2 py-1 rounded-lg bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer"
                                >
                                  Non
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={isBusy}
                                title="Supprimer"
                                onClick={() =>
                                  setPendingSuggestionDeleteId(row.id)
                                }
                                className="p-1.5 rounded-lg bg-red-50 text-red-600 hover:bg-red-100 cursor-pointer disabled:opacity-50"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {activeTab === "notifications" && (
        <div className="space-y-8">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-white p-4 rounded-2xl border border-slate-200">
              <span className="text-xs text-slate-500">
                Notifications actives
              </span>
              <p className="text-2xl font-extrabold text-sky-700 mt-1">
                {activeNotifsCount} / {notifications.length}
              </p>
            </div>
            <div className="bg-white p-4 rounded-2xl border border-slate-200">
              <span className="text-xs text-slate-500">
                Aperçu brique Événements
              </span>
              <p className="text-2xl font-extrabold text-slate-900 mt-1">
                {briqueSnapshot.todayOrSoonEventsCount} sous 7j
              </p>
              <p className="text-xs text-slate-500 mt-0.5">
                {briqueSnapshot.upcomingEventsCount} publiés au total
              </p>
            </div>
            <div className="bg-white p-4 rounded-2xl border border-slate-200">
              <span className="text-xs text-slate-500 flex items-center gap-1">
                <Database className="w-3.5 h-3.5" /> Retours de workflows
              </span>
              <p className="text-2xl font-extrabold text-slate-900 mt-1">
                {workflowRuns.length} exécutions
              </p>
            </div>
          </div>

          <form
            onSubmit={handleCreateNotification}
            className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-bold text-lg text-slate-900 flex items-center gap-2">
                <Plus className="w-5 h-5 text-sky-700" />
                <span>Publier dans la cloche</span>
              </h2>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => applyNotifPreset("weather")}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-sky-50 text-sky-900 border border-sky-200 text-xs font-semibold cursor-pointer hover:bg-sky-100"
                >
                  <CloudSun className="w-3.5 h-3.5" /> Alerte météo
                </button>
                <button
                  type="button"
                  onClick={() => applyNotifPreset("workflow")}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-50 text-emerald-900 border border-emerald-200 text-xs font-semibold cursor-pointer hover:bg-emerald-100"
                >
                  <Sparkles className="w-3.5 h-3.5" /> Mise à jour workflow
                </button>
                <button
                  type="button"
                  onClick={() => applyNotifPreset("agenda_digest")}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-amber-50 text-amber-900 border border-amber-200 text-xs font-semibold cursor-pointer hover:bg-amber-100"
                >
                  <Calendar className="w-3.5 h-3.5" /> Point agenda auto
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
              <div>
                <label className="text-xs font-semibold text-slate-600 block mb-1">
                  Type
                </label>
                <select
                  value={kind}
                  onChange={(e) => setKind(e.target.value as NotificationKind)}
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                >
                  <option value="weather_alert">Alerte météo</option>
                  <option value="workflow">Mise à jour workflow</option>
                  <option value="intro">Découvrir Tout près (slides)</option>
                </select>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-600 block mb-1">
                  Niveau
                </label>
                <select
                  value={severity}
                  onChange={(e) =>
                    setSeverity(e.target.value as NotificationSeverity)
                  }
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                >
                  <option value="info">Info</option>
                  <option value="vigilance">Vigilance</option>
                  <option value="alerte">Alerte forte</option>
                </select>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-600 block mb-1">
                  Brique source
                </label>
                <select
                  value={sourceBrique}
                  onChange={(e) =>
                    setSourceBrique(e.target.value as SourceBrique)
                  }
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                >
                  <option value="meteo">Météo</option>
                  <option value="agenda">Événements / Agenda</option>
                  <option value="balades">Balades</option>
                  <option value="services">Services</option>
                  <option value="portail">Portail</option>
                </select>
              </div>

              <div className="sm:col-span-2">
                <label className="text-xs font-semibold text-slate-600 block mb-1">
                  Titre *
                </label>
                <input
                  type="text"
                  required
                  value={notifTitle}
                  onChange={(e) => setNotifTitle(e.target.value)}
                  placeholder="Ex. : Vents forts jusqu'à 80 km/h sur le littoral"
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-600 block mb-1">
                  Occurrences mises à jour
                </label>
                <input
                  type="number"
                  min={0}
                  value={itemsCount}
                  onChange={(e) => setItemsCount(e.target.value)}
                  placeholder="Ex. : 18"
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                />
              </div>

              <div className="sm:col-span-3">
                <label className="text-xs font-semibold text-slate-600 block mb-1">
                  Message *
                </label>
                <textarea
                  rows={2}
                  required
                  value={notifBody}
                  onChange={(e) => setNotifBody(e.target.value)}
                  placeholder="Détails de l'alerte ou de la mise à jour..."
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-600 block mb-1">
                  Libellé du lien
                </label>
                <input
                  type="text"
                  value={actionLabel}
                  onChange={(e) => setActionLabel(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-600 block mb-1">
                  URL cible
                </label>
                <input
                  type="text"
                  value={actionHref}
                  onChange={(e) => setActionHref(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-600 block mb-1">
                  Expiration (optionnel)
                </label>
                <input
                  type="datetime-local"
                  value={expiresAt}
                  onChange={(e) => setExpiresAt(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <label className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300"
                />
                <span>Activer immédiatement</span>
              </label>

              <button
                type="submit"
                disabled={submittingNotif}
                className={`${btnPrimary} px-5 py-2.5`}
              >
                <Send className="w-4 h-4" />
                <span>Publier dans la cloche</span>
              </button>
            </div>
          </form>

          <div className="bg-white p-6 rounded-2xl border border-slate-200 space-y-3">
            <h2 className="font-bold text-lg text-slate-900">
              Derniers workflows (mises à jour de données)
            </h2>
            {workflowRuns.length === 0 ? (
              <p className="text-sm text-slate-500">
                Aucun retour de workflow enregistré pour l&apos;instant.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
                {workflowRuns.map((run) => (
                  <div
                    key={run.id}
                    className="p-3.5 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div>
                      <p className="text-sm font-bold text-slate-900">
                        {run.workflow_name}{" "}
                        <span className="text-sky-700">
- {run.items_updated} occurrence
                          {run.items_updated > 1 ? "s" : ""}
                        </span>
                      </p>
                      <p className="text-xs text-slate-500">
                        Brique : <strong>{run.source_brique}</strong> •{" "}
                        {new Date(run.ran_at).toLocaleString("fr-FR")}
                        {run.summary ? ` — ${run.summary}` : ""}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={submittingNotif || run.published_to_bell}
                      onClick={() => handlePublishWorkflowRun(run)}
                      className={`px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer ${
                        run.published_to_bell
                          ? "bg-emerald-50 text-emerald-800 border border-emerald-200 cursor-default"
                          : "bg-sky-700 text-white hover:bg-sky-800"
                      }`}
                    >
                      {run.published_to_bell
                        ? "Publié dans la cloche"
                        : "Ajouter à la cloche"}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white p-6 rounded-2xl border border-slate-200 space-y-3">
            <h2 className="font-bold text-lg text-slate-900">
              Notifications enregistrées ({notifications.length})
            </h2>
            <div className="space-y-2.5">
              {notifications.map((row) => (
                <div
                  key={row.id}
                  className="p-4 rounded-xl border border-slate-200 bg-slate-50/60 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="px-2.5 py-0.5 rounded-full bg-white border border-slate-300 font-bold text-slate-800">
                        {row.kind}
                      </span>
                      <span className="px-2.5 py-0.5 rounded-full bg-sky-100 font-bold text-sky-900">
                        {row.source_brique}
                      </span>
                      {typeof row.items_count === "number" && (
                        <span className="px-2.5 py-0.5 rounded-full bg-amber-100 font-bold text-amber-900">
                          {row.items_count} occurrence
                          {row.items_count > 1 ? "s" : ""}
                        </span>
                      )}
                      <span
                        className={`font-bold ${
                          row.is_active ? "text-emerald-700" : "text-slate-500"
                        }`}
                      >
                        {row.is_active ? "Active" : "Masquée"}
                      </span>
                    </div>
                    <p className="text-sm font-bold text-slate-900">
                      {row.title}
                    </p>
                    <p className="text-xs text-slate-600">{row.body}</p>
                    <p className="text-[11px] text-slate-400">
                      Expiration :{" "}
                      {row.expires_at
                        ? new Date(row.expires_at).toLocaleString("fr-FR")
                        : "Aucune expiration"}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleToggleNotifActive(row)}
                      className={`${btnSecondary} px-3 py-1.5 text-xs`}
                    >
                      {row.is_active ? "Désactiver" : "Activer"}
                    </button>
                    {!row.trigger_intro && (
                      <button
                        type="button"
                        onClick={() => handleDeleteNotif(row.id)}
                        title="Supprimer"
                        className="p-2 rounded-xl bg-red-50 text-red-700 hover:bg-red-100 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {activeTab === "events" && (
        <div className="space-y-8">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="bg-white p-4 rounded-2xl border border-slate-200">
              <span className="text-xs text-slate-500">Événements publiés</span>
              <p className="text-2xl font-extrabold text-emerald-700 mt-1">
                {stats.published}
              </p>
            </div>
            <div className="bg-white p-4 rounded-2xl border border-slate-200">
              <span className="text-xs text-slate-500">À vérifier</span>
              <p className="text-2xl font-extrabold text-amber-600 mt-1">
                {stats.to_verify}
              </p>
            </div>
            <div className="bg-white p-4 rounded-2xl border border-slate-200">
              <span className="text-xs text-slate-500">Annulés</span>
              <p className="text-2xl font-extrabold text-red-600 mt-1">
                {stats.cancelled}
              </p>
            </div>
            <div className="bg-white p-4 rounded-2xl border border-slate-200">
              <span className="text-xs text-slate-500">Expirés / Archivés</span>
              <p className="text-2xl font-extrabold text-slate-600 mt-1">
                {stats.expired}
              </p>
            </div>
          </div>

          {editingEvent && (
            <form
              onSubmit={handleSaveEdit}
              className="bg-amber-50/40 p-6 rounded-2xl border-2 border-amber-300 shadow-sm space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-bold text-lg text-slate-900">
                  Modifier : {editingEvent.title}
                </h2>
                <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-900 bg-amber-100 px-2.5 py-1 rounded-full">
                  <Lock className="w-3 h-3" /> Sera verrouillé contre
                  l&apos;écrasement automatique
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                <div>
                  <label className="text-xs font-semibold text-slate-600 block mb-1">
                    Titre *
                  </label>
                  <input
                    type="text"
                    required
                    value={editingEvent.title || ""}
                    onChange={(e) =>
                      setEditingEvent({ ...editingEvent, title: e.target.value })
                    }
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-600 block mb-1">
                    Commune *
                  </label>
                  <input
                    type="text"
                    required
                    value={editingEvent.commune_name || ""}
                    onChange={(e) =>
                      setEditingEvent({
                        ...editingEvent,
                        commune_name: e.target.value,
                      })
                    }
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-600 block mb-1">
                    Catégorie
                  </label>
                  <select
                    value={editingEvent.category_id ?? ""}
                    onChange={(e) =>
                      setEditingEvent({
                        ...editingEvent,
                        category_id: e.target.value
                          ? Number(e.target.value)
                          : null,
                      })
                    }
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                  >
                    <option value="">-- Aucune catégorie --</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-600 block mb-1">
                    Nom du lieu / Salle
                  </label>
                  <input
                    type="text"
                    value={editingEvent.venue_name || ""}
                    onChange={(e) =>
                      setEditingEvent({
                        ...editingEvent,
                        venue_name: e.target.value,
                      })
                    }
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="text-xs font-semibold text-slate-600 block mb-1">
                    Adresse complète
                  </label>
                  <input
                    type="text"
                    value={editingEvent.address || ""}
                    onChange={(e) =>
                      setEditingEvent({
                        ...editingEvent,
                        address: e.target.value,
                      })
                    }
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-600 block mb-1">
                    Latitude GPS (ex. : 49.9412)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={editingEvent.latitude ?? ""}
                    onChange={(e) =>
                      setEditingEvent({
                        ...editingEvent,
                        latitude: e.target.value,
                      })
                    }
                    placeholder="Ex. : 49.9412"
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-600 block mb-1">
                    Longitude GPS (ex. : 2.4876)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={editingEvent.longitude ?? ""}
                    onChange={(e) =>
                      setEditingEvent({
                        ...editingEvent,
                        longitude: e.target.value,
                      })
                    }
                    placeholder="Ex. : 2.4876"
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900 font-mono text-xs"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(editingEvent.is_exact_location)}
                      onChange={(e) =>
                        setEditingEvent({
                          ...editingEvent,
                          is_exact_location: e.target.checked,
                        })
                      }
                      className="h-4 w-4 rounded border-slate-300"
                    />
                    <span>Coordonnées GPS vérifiées sur le lieu précis</span>
                  </label>
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-600 block mb-1">
                    Date de début *
                  </label>
                  <input
                    type="date"
                    required
                    value={editingEvent.start_date || ""}
                    onChange={(e) =>
                      setEditingEvent({
                        ...editingEvent,
                        start_date: e.target.value,
                      })
                    }
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-600 block mb-1">
                    Date de fin
                  </label>
                  <input
                    type="date"
                    value={editingEvent.end_date || ""}
                    onChange={(e) =>
                      setEditingEvent({
                        ...editingEvent,
                        end_date: e.target.value,
                      })
                    }
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-600 block mb-1">
                    Heure de début
                  </label>
                  <input
                    type="time"
                    value={
                      editingEvent.start_time
                        ? editingEvent.start_time.slice(0, 5)
                        : ""
                    }
                    onChange={(e) =>
                      setEditingEvent({
                        ...editingEvent,
                        start_time: e.target.value
                          ? `${e.target.value}:00`
                          : null,
                      })
                    }
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-600 block mb-1">
                    Heure de fin
                  </label>
                  <input
                    type="time"
                    value={
                      editingEvent.end_time
                        ? editingEvent.end_time.slice(0, 5)
                        : ""
                    }
                    onChange={(e) =>
                      setEditingEvent({
                        ...editingEvent,
                        end_time: e.target.value
                          ? `${e.target.value}:00`
                          : null,
                      })
                    }
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-600 block mb-1">
                    Gratuité
                  </label>
                  <select
                    value={
                      editingEvent.is_free === true
                        ? "true"
                        : editingEvent.is_free === false
                          ? "false"
                          : "unknown"
                    }
                    onChange={(e) =>
                      setEditingEvent({
                        ...editingEvent,
                        is_free:
                          e.target.value === "true"
                            ? true
                            : e.target.value === "false"
                              ? false
                              : null,
                      })
                    }
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                  >
                    <option value="true">Gratuit</option>
                    <option value="false">Payant</option>
                    <option value="unknown">Non précisé</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-600 block mb-1">
                    Libellé tarif
                  </label>
                  <input
                    type="text"
                    value={editingEvent.price_info || ""}
                    onChange={(e) =>
                      setEditingEvent({
                        ...editingEvent,
                        price_info: e.target.value,
                      })
                    }
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-600 block mb-1">
                    Lien officiel
                  </label>
                  <input
                    type="url"
                    value={editingEvent.official_url || ""}
                    onChange={(e) =>
                      setEditingEvent({
                        ...editingEvent,
                        official_url: e.target.value,
                      })
                    }
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-600 block mb-1">
                    URL de l&apos;image
                  </label>
                  <input
                    type="url"
                    value={editingEvent.image_url || ""}
                    onChange={(e) =>
                      setEditingEvent({
                        ...editingEvent,
                        image_url: e.target.value,
                      })
                    }
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="text-xs font-semibold text-slate-600 block mb-1">
                    Précisions horaires affichées sur la fiche
                  </label>
                  <input
                    type="text"
                    value={editingEvent.schedule_details || ""}
                    onChange={(e) =>
                      setEditingEvent({
                        ...editingEvent,
                        schedule_details: e.target.value,
                      })
                    }
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="text-xs font-semibold text-slate-600 block mb-1">
                    Description
                  </label>
                  <textarea
                    rows={3}
                    value={editingEvent.description || ""}
                    onChange={(e) =>
                      setEditingEvent({
                        ...editingEvent,
                        description: e.target.value,
                      })
                    }
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingEvent(null)}
                  className="px-4 py-2 text-sm text-slate-600 cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className={btnPrimary}
                >
                  {savingEdit
                    ? "Enregistrement..."
                    : "Enregistrer et verrouiller"}
                </button>
              </div>
            </form>
          )}

          {showCreateForm && (
            <form
              onSubmit={handleCreateEvent}
              className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm space-y-4"
            >
              <h2 className="font-bold text-lg text-slate-900">
                Publier un événement vérifié
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                <input
                  type="text"
                  required
                  placeholder="Nom de l'événement *"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                />
                <select
                  value={newCategoryId}
                  onChange={(e) => setNewCategoryId(Number(e.target.value))}
                  className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  required
                  placeholder="Commune *"
                  value={newCommune}
                  onChange={(e) => setNewCommune(e.target.value)}
                  className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                />
                <input
                  type="text"
                  placeholder="Nom du lieu"
                  value={newVenueName}
                  onChange={(e) => setNewVenueName(e.target.value)}
                  className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                />
                <input
                  type="text"
                  placeholder="Adresse postale complète"
                  value={newAddress}
                  onChange={(e) => setNewAddress(e.target.value)}
                  className="sm:col-span-2 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                />
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="Latitude GPS (optionnel, défaut : commune)"
                  value={newLatitude}
                  onChange={(e) => setNewLatitude(e.target.value)}
                  className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900 font-mono text-xs"
                />
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="Longitude GPS (optionnel, défaut : commune)"
                  value={newLongitude}
                  onChange={(e) => setNewLongitude(e.target.value)}
                  className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900 font-mono text-xs"
                />
                <div>
                  <label className="text-xs text-slate-500 block mb-1">
                    Date de début *
                  </label>
                  <input
                    type="date"
                    required
                    value={newStartDate}
                    onChange={(e) => setNewStartDate(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-500 block mb-1">
                    Date de fin
                  </label>
                  <input
                    type="date"
                    value={newEndDate}
                    onChange={(e) => setNewEndDate(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-500 block mb-1">
                    Horaire de début
                  </label>
                  <input
                    type="time"
                    value={newStartTime}
                    onChange={(e) => setNewStartTime(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-500 block mb-1">
                    Horaire de fin
                  </label>
                  <input
                    type="time"
                    value={newEndTime}
                    onChange={(e) => setNewEndTime(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-500 block mb-1">
                    Gratuité
                  </label>
                  <select
                    value={newIsFree}
                    onChange={(e) => setNewIsFree(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                  >
                    <option value="true">Gratuit</option>
                    <option value="false">Payant</option>
                    <option value="unknown">Non précisé</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs text-slate-500 block mb-1">
                    Détails tarif
                  </label>
                  <input
                    type="text"
                    value={newPriceInfo}
                    onChange={(e) => setNewPriceInfo(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                  />
                </div>
                <input
                  type="url"
                  placeholder="Lien officiel"
                  value={newOfficialUrl}
                  onChange={(e) => setNewOfficialUrl(e.target.value)}
                  className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                />
                <input
                  type="url"
                  placeholder="URL d'une photo ou affiche"
                  value={newImageUrl}
                  onChange={(e) => setNewImageUrl(e.target.value)}
                  className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                />
                <textarea
                  required
                  rows={3}
                  placeholder="Description factuelle de l'événement *"
                  value={newDescription}
                  onChange={(e) => setNewDescription(e.target.value)}
                  className="sm:col-span-2 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-900"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateForm(false)}
                  className="px-4 py-2 text-sm text-slate-600 cursor-pointer"
                >
                  Annuler
                </button>
                <button type="submit" disabled={saving} className={btnPrimary}>
                  {saving ? "Enregistrement..." : "Publier immédiatement"}
                </button>
              </div>
            </form>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2 text-xs">
              {[
                { id: "all", label: `Tous (${events.length})` },
                { id: "to_verify", label: `À vérifier (${stats.to_verify})` },
                { id: "published", label: `Publiés (${stats.published})` },
                { id: "cancelled", label: `Annulés (${stats.cancelled})` },
                { id: "refused", label: "Refusés" },
              ].map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setStatusFilter(st.id)}
                  className={`px-3.5 py-1.5 rounded-full font-semibold transition cursor-pointer ${
                    statusFilter === st.id
                      ? "bg-sky-700 text-white"
                      : "bg-white border border-slate-300 text-slate-800 hover:bg-slate-50"
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                placeholder="Rechercher titre, ville, catégorie..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 text-sm rounded-xl border border-slate-300 bg-white text-slate-900"
              />
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500 uppercase">
                <tr>
                  <th className="p-4">Événement</th>
                  <th className="p-4">Catégorie</th>
                  <th className="p-4">Commune &amp; Date</th>
                  <th className="p-4">Statut</th>
                  <th className="p-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {displayedEvents.map((ev) => {
                  const currentCategory =
                    ev.event_categories?.[0]?.categories ?? null;
                  const currentCategoryId = currentCategory?.id ?? null;
                  const currentCategoryName = currentCategory?.name ?? null;
                  const isConfirmingDelete = pendingDeleteId === ev.id;

                  return (
                    <tr key={ev.id} className="hover:bg-slate-50/70">
                      <td className="p-4">
                        <div className="flex items-center gap-2 font-semibold text-slate-900">
                          <span>{ev.title}</span>
                          {ev.manual_override && (
                            <span
                              title="Fiche verrouillée manuellement (protégée du cron)"
                              className="inline-flex items-center text-amber-600"
                            >
                              <Lock className="w-3.5 h-3.5" />
                            </span>
                          )}
                        </div>
                        {ev.quality_alerts && ev.quality_alerts.length > 0 && (
                          <div className="flex items-center gap-1 text-xs text-amber-600 mt-1">
                            <AlertTriangle className="w-3.5 h-3.5" />
                            <span>
                              Alertes : {ev.quality_alerts.join(", ")}
                            </span>
                          </div>
                        )}
                      </td>
                      <td className="p-4">
                        {currentCategoryName ? (
                          <span className="inline-block text-xs font-medium bg-slate-100 text-slate-700 px-2.5 py-1 rounded-full">
                            {currentCategoryName}
                          </span>
                        ) : (
                          <span className="text-xs italic text-slate-400">
                            Non classé
                          </span>
                        )}
                      </td>
                      <td className="p-4 text-slate-600">
                        <div className="font-medium text-slate-800">
                          {ev.commune_name}
                        </div>
                        <div className="text-xs">
                          {ev.start_date}{" "}
                          {ev.start_time
                            ? `· ${ev.start_time.slice(0, 5)}`
                            : ""}
                        </div>
                      </td>
                      <td className="p-4">
                        <span
                          className={`inline-block text-xs font-semibold px-2.5 py-1 rounded-full ${
                            ev.status === "published"
                              ? "bg-emerald-100 text-emerald-800"
                              : ev.status === "to_verify"
                                ? "bg-amber-100 text-amber-800"
                                : "bg-slate-100 text-slate-700"
                          }`}
                        >
                          {ev.status}
                        </span>
                      </td>
                      <td className="p-4">
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            title="Modifier la fiche"
                            onClick={() => {
                              setShowCreateForm(false);
                              setEditingEvent({
                                ...ev,
                                category_id: currentCategoryId,
                                initial_category_id: currentCategoryId,
                              });
                              window.scrollTo({ top: 0, behavior: "smooth" });
                            }}
                            className="p-1.5 rounded-lg bg-blue-50 text-blue-700 hover:bg-blue-100 cursor-pointer"
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            title="Mettre à la une (À ne pas manquer)"
                            onClick={() =>
                              toggleFeatured(ev.id, Boolean(ev.is_featured))
                            }
                            className={`p-1.5 rounded-lg border cursor-pointer ${
                              ev.is_featured
                                ? "bg-amber-50 border-amber-300 text-amber-600"
                                : "border-slate-200 text-slate-400"
                            }`}
                          >
                            <Star className="w-4 h-4" />
                          </button>
                          {ev.status !== "published" && (
                            <button
                              type="button"
                              title="Valider et publier"
                              onClick={() => updateStatus(ev.id, "published")}
                              className="p-1.5 rounded-lg bg-emerald-50 text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                            >
                              <CheckCircle2 className="w-4 h-4" />
                            </button>
                          )}
                          {ev.status === "published" && (
                            <button
                              type="button"
                              title="Repasser en vérification"
                              onClick={() => updateStatus(ev.id, "to_verify")}
                              className="p-1.5 rounded-lg bg-amber-50 text-amber-700 hover:bg-amber-100 cursor-pointer"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                          )}
                          <button
                            type="button"
                            title="Marquer comme annulé"
                            onClick={() => updateStatus(ev.id, "cancelled")}
                            className="p-1.5 rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200 cursor-pointer"
                          >
                            <XCircle className="w-4 h-4" />
                          </button>
                          {isConfirmingDelete ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => confirmDeleteEvent(ev.id)}
                                className="px-2 py-1 rounded-lg bg-red-600 text-white text-xs font-bold cursor-pointer"
                              >
                                Confirmer
                              </button>
                              <button
                                type="button"
                                onClick={() => setPendingDeleteId(null)}
                                className="px-2 py-1 rounded-lg bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer"
                              >
                                Non
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              title="Supprimer"
                              onClick={() => setPendingDeleteId(ev.id)}
                              className="p-1.5 rounded-lg bg-red-50 text-red-600 hover:bg-red-100 cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
