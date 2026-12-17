import { supabase } from "@/lib/supabase";

export type NotificationKind = "intro" | "workflow" | "weather_alert";
export type NotificationSeverity = "info" | "vigilance" | "alerte";
export type SourceBrique =
  | "portail"
  | "agenda"
  | "balades"
  | "meteo"
  | "services";

export type EventStatus =
  | "published"
  | "to_verify"
  | "cancelled"
  | "refused"
  | "expired";

export interface PortalNotificationRow {
  id: string;
  kind: NotificationKind;
  severity: NotificationSeverity;
  title: string;
  body: string;
  source_brique: SourceBrique;
  items_count: number | null;
  action_label: string | null;
  action_href: string | null;
  trigger_intro: boolean;
  is_active: boolean;
  starts_at?: string;
  expires_at: string | null;
  created_at: string;
}

export interface WorkflowRunRow {
  id: string;
  workflow_name: string;
  source_brique: Exclude<SourceBrique, "portail">;
  status: "success" | "warning" | "error";
  items_updated: number;
  summary: string | null;
  published_to_bell: boolean;
  ran_at: string;
}

export interface BriqueSnapshot {
  upcomingEventsCount: number;
  todayOrSoonEventsCount: number;
}

export interface CategoryOption {
  id: number;
  name: string;
  slug?: string;
}

export interface EventCategoryJoin {
  categories: CategoryOption | null;
}

export interface AdminEventRow {
  id: string;
  slug?: string;
  title: string;
  description?: string | null;
  commune_insee?: string | null;
  commune_name?: string | null;
  venue_name?: string | null;
  address?: string | null;
  latitude?: number | string | null;
  longitude?: number | string | null;
  is_exact_location?: boolean | null;
  start_date: string;
  end_date?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  schedule_details?: string | null;
  is_free?: boolean | null;
  price_info?: string | null;
  official_url?: string | null;
  image_url?: string | null;
  status: EventStatus | string;
  is_featured?: boolean | null;
  manual_override?: boolean | null;
  quality_alerts?: string[] | null;
  event_categories?: EventCategoryJoin[] | null;
}

export interface EditableEventState extends AdminEventRow {
  category_id: number | null;
  initial_category_id: number | null;
}

export function requireSupabase() {
  if (!supabase) {
    throw new Error("Client Supabase non configuré.");
  }
  return supabase;
}

export function parseCoord(val: unknown): number | null {
  if (typeof val === "number") {
    return Number.isFinite(val) ? val : null;
  }
  if (typeof val === "string") {
    const trimmed = val.trim().replace(",", ".");
    if (!trimmed) return null;
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

export function getLocalIso(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function getTodayIso(): string {
  return getLocalIso(new Date());
}

export function formatDateFr(iso?: string | null): string {
  if (!iso) return "Aucune expiration";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return new Intl.DateTimeFormat("fr-FR", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(parsed);
}

export function getDefaultHrefForBrique(brique: SourceBrique): string {
  switch (brique) {
    case "agenda":
      return "/agenda";
    case "balades":
      return "/balades";
    case "meteo":
      return "/meteo";
    case "services":
      return "/territoire";
    default:
      return "/";
  }
}

export function getDefaultLabelForBrique(brique: SourceBrique): string {
  switch (brique) {
    case "agenda":
      return "Voir l'agenda";
    case "balades":
      return "Voir les balades";
    case "meteo":
      return "Voir la météo";
    case "services":
      return "Voir les services";
    default:
      return "Ouvrir le portail";
  }
}

export async function publishWorkflowRunToBell(
  run: WorkflowRunRow
): Promise<{ error: string | null }> {
  try {
    const client = requireSupabase();
    const { error: insertErr } = await client
      .from("portal_notifications")
      .insert({
        kind: "workflow",
        severity: run.status === "error" ? "vigilance" : "info",
        source_brique: run.source_brique,
        title: `Mise à jour ${run.source_brique} (${run.items_updated} occurrence${
          run.items_updated > 1 ? "s" : ""
        })`,
        body:
          run.summary ||
          `Workflow « ${run.workflow_name} » exécuté avec ${run.items_updated} mise(s) à jour.`,
        items_count: run.items_updated,
        action_label: getDefaultLabelForBrique(run.source_brique),
        action_href: getDefaultHrefForBrique(run.source_brique),
        trigger_intro: false,
        is_active: true,
      });

    if (insertErr) {
      return { error: insertErr.message };
    }

    await client
      .from("workflow_runs")
      .update({ published_to_bell: true })
      .eq("id", run.id);

    return { error: null };
  } catch (err) {
    return { error: (err as Error).message };
  }
}
