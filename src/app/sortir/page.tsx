"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Calendar,
  MapPin,
  Search,
  Sparkles,
  Tag,
  Info,
  ArrowRight,
  Clock,
  Plus,
  Navigation,
  CloudRain,
  SlidersHorizontal,
  ChevronDown,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useLocalisation } from "@/lib/useLocalisation";

export interface EventCategoryLink {
  categories?:
    | { id?: number | string; slug?: string; name?: string }
    | Array<{ id?: number | string; slug?: string; name?: string }>
    | null;
}

export interface EventItem {
  id: string;
  slug: string;
  title: string;
  description?: string | null;
  start_date: string;
  end_date?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  commune_name: string;
  code_departement?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  venue_name?: string | null;
  image_url?: string | null;
  is_free?: boolean | null;
  price_details?: string | null;
  price_info?: string | null;
  price_min?: number | null;
  is_featured?: boolean | null;
  event_categories?: EventCategoryLink[] | null;
}

interface Category {
  id: number | string;
  slug: string;
  name: string;
}

interface CategoryFamily {
  id: string;
  label: string;
  matchTokens: string[];
}

type DateFilterType = "all" | "today" | "tomorrow" | "weekend" | "week" | "month";
type SortModeType = "date" | "proximity";
type RadiusFilterType = "all" | "10" | "20" | "30" | "50";
type TariffDisplayKind = "price" | "info" | "none";

interface TariffBadgeData {
  kind: TariffDisplayKind;
  text: string;
}

const LONG_EVENT_THRESHOLD_DAYS = 30;
const INITIAL_VISIBLE_COUNT = 24;
const LOAD_MORE_STEP = 24;
const MISSING_COORD_PENALTY_KM = 80;
const TIME_WEIGHT_KM_PER_DAY = 1.5;
const LONG_EVENT_PENALTY_KM = 20;
const DEFAULT_RADIUS_KM: RadiusFilterType = "20";
const MIN_EVENTS_AUTO_EXPAND = 10;
const RADIUS_STEPS: RadiusFilterType[] = ["10", "20", "30", "50"];

const DEPT_ORDER = ["80", "60", "02", "59", "62"] as const;
const DEPT_NAMES: Record<string, string> = {
  "02": "Aisne",
  "59": "Nord",
  "60": "Oise",
  "62": "Pas-de-Calais",
  "80": "Somme",
};

function normalizeDept(code?: string | null): string {
  const clean = String(code ?? "").trim();
  if (!clean) return "";
  return clean.length === 1 ? `0${clean}` : clean;
}

function isValidCoord(val: unknown): val is number {
  return typeof val === "number" && Number.isFinite(val) && val !== 0;
}

function haversineKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function formatDistanceLabel(km: number): string {
  if (!Number.isFinite(km) || km < 0) return "";
  if (km < 1) return "à < 1 km";
  if (km < 10) return `à ${km.toFixed(1).replace(".", ",")} km`;
  return `à ${Math.round(km)} km`;
}

function getDaysUntilEvent(ev: EventItem, todayStr: string): number {
  const today = parseLocalDate(todayStr);
  const start = parseLocalDate(ev.start_date);
  const end = parseLocalDate(getEffectiveEndDate(ev));

  if (start.getTime() <= today.getTime() && end.getTime() >= today.getTime()) {
    return 0;
  }
  return Math.max(
    0,
    Math.round((start.getTime() - today.getTime()) / (1000 * 60 * 60 * 24))
  );
}

function getProximityAndTimeScore(
  ev: EventItem,
  distKm: number | undefined,
  todayStr: string
): number {
  const effectiveDist =
    typeof distKm === "number" && Number.isFinite(distKm)
      ? distKm
      : MISSING_COORD_PENALTY_KM;
  const daysUntil = getDaysUntilEvent(ev, todayStr);
  const isLong =
    getDurationDays(ev.start_date, ev.end_date) > LONG_EVENT_THRESHOLD_DAYS;

  return (
    effectiveDist +
    daysUntil * TIME_WEIGHT_KM_PER_DAY +
    (isLong ? LONG_EVENT_PENALTY_KM : 0)
  );
}

function compareByDateFallback(a: EventItem, b: EventItem): number {
  const aEnd = a.end_date || a.start_date;
  const bEnd = b.end_date || b.start_date;
  const aLong = getDurationDays(a.start_date, aEnd) > LONG_EVENT_THRESHOLD_DAYS;
  const bLong = getDurationDays(b.start_date, bEnd) > LONG_EVENT_THRESHOLD_DAYS;

  if (aLong !== bLong) return aLong ? 1 : -1;
  if (!aLong && !bLong) return a.start_date.localeCompare(b.start_date);
  return aEnd.localeCompare(bEnd);
}

const CATEGORY_FAMILIES: CategoryFamily[] = [
  {
    id: "marches-brocantes",
    label: "Marchés & brocantes",
    matchTokens: ["marche", "noel", "brocante", "rederie", "vide-grenier", "vide grenier"],
  },
  {
    id: "concerts-fetes",
    label: "Concerts & fêtes",
    matchTokens: ["festival", "fete", "concert", "spectacle"],
  },
  {
    id: "culture-patrimoine",
    label: "Culture & patrimoine",
    matchTokens: ["exposition", "expo", "culturel", "patrimoine", "visite", "monument"],
  },
  {
    id: "nature-sport",
    label: "Nature & sport",
    matchTokens: ["nature", "randonnee", "plein air", "sport", "sportif"],
  },
  {
    id: "famille",
    label: "Famille & enfants",
    matchTokens: ["familial", "famille", "enfant"],
  },
  {
    id: "terroir",
    label: "Terroir & gastronomie",
    matchTokens: ["gastronomie", "terroir"],
  },
  {
    id: "vie-locale",
    label: "Vie locale & salons",
    matchTokens: ["salon", "professionnel", "associatif", "association", "autre"],
  },
];

function getLocalIsoDate(d = new Date()): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getEffectiveEndDate(ev: Pick<EventItem, "start_date" | "end_date">): string {
  return ev.end_date || ev.start_date;
}

function parseLocalDate(dateStr: string): Date {
  const clean = String(dateStr || "").slice(0, 10);
  const [y, m, d] = clean.split("-").map(Number);
  return new Date(y || 2026, (m || 1) - 1, d || 1);
}

function getDurationDays(startStr: string, endStr?: string | null): number {
  const start = parseLocalDate(startStr);
  const end = parseLocalDate(endStr || startStr);
  return Math.max(0, Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)));
}

function formatEventDateDisplay(
  startStr: string,
  endStr?: string | null
): {
  label: string;
  isLongTerm: boolean;
  isRange: boolean;
  badgeTop?: string;
  badgeMain: string;
  badgeBottom?: string;
  weekdayShort?: string;
} {
  const effectiveEnd = endStr || startStr;
  const start = parseLocalDate(startStr);
  const end = parseLocalDate(effectiveEnd);
  const diffDays = getDurationDays(startStr, effectiveEnd);

  const fmtFull = new Intl.DateTimeFormat("fr-FR", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

  const fmtWeekdayFull = new Intl.DateTimeFormat("fr-FR", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });

  const fmtDayMonth = new Intl.DateTimeFormat("fr-FR", {
    day: "numeric",
    month: "short",
  });

  const getShortMonth = (d: Date) =>
    d.toLocaleDateString("fr-FR", { month: "short" }).replace(".", "").toUpperCase();

  const getShortWeekday = (d: Date) =>
    d.toLocaleDateString("fr-FR", { weekday: "short" }).replace(".", "").toUpperCase();

  const startDay = String(start.getDate());
  const startMonth = getShortMonth(start);
  const startWeekday = getShortWeekday(start);

  const endDay = String(end.getDate());
  const endMonth = getShortMonth(end);

  if (diffDays === 0) {
    return {
      label: fmtWeekdayFull.format(start),
      isLongTerm: false,
      isRange: false,
      badgeMain: startDay,
      badgeBottom: startMonth,
      weekdayShort: startWeekday,
    };
  }

  if (diffDays > LONG_EVENT_THRESHOLD_DAYS) {
    return {
      label: `Jusqu'au ${fmtFull.format(end)}`,
      isLongTerm: true,
      isRange: true,
      badgeTop: "JUSQU'",
      badgeMain: `AU ${endDay}`,
      badgeBottom: endMonth,
    };
  }

  const sameMonthAndYear =
    start.getFullYear() === end.getFullYear() && start.getMonth() === end.getMonth();

  if (sameMonthAndYear) {
    return {
      label: `Du ${start.getDate()} au ${fmtFull.format(end)}`,
      isLongTerm: false,
      isRange: true,
      badgeTop: `DU ${startDay}`,
      badgeMain: `AU ${endDay}`,
      badgeBottom: endMonth,
    };
  }

  const startPart =
    start.getFullYear() === end.getFullYear() ? fmtDayMonth.format(start) : fmtFull.format(start);

  return {
    label: `Du ${startPart} au ${fmtFull.format(end)}`,
    isLongTerm: false,
    isRange: true,
    badgeTop: `${startDay} ${startMonth}`,
    badgeMain: "AU",
    badgeBottom: `${endDay} ${endMonth}`,
  };
}

function cleanTariffText(raw: string): string {
  return raw
    .replace(/^\s*fr\b[:\s-]*/i, "")
    .replace(/\s+/g, " ")
    .replace(/\s*\|\s*/g, " • ")
    .trim();
}

function extractMinEuroAmount(text: string): string | null {
  const regex = /(\d+(?:[.,]\d{1,2})?)\s*(?:€|eur|euros?)\b/gi;
  let minVal: number | null = null;
  let minRaw: string | null = null;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const num = Number.parseFloat(match[1].replace(",", "."));
    if (Number.isFinite(num) && num >= 0 && num < 10000) {
      if (minVal === null || num < minVal) {
        minVal = num;
        minRaw = match[1].replace(".", ",");
      }
    }
  }

  return minRaw;
}

function isShortCleanPrice(text: string): boolean {
  if (!text || text.length > 36) return false;
  if (
    /,|enfants|etudiants|eleves|beneficiaires|demandeurs|personnes|groupes|conventionnee|reduit|special|billetterie|en savoir plus|plans des salles|visitez le|production exclusive|venir a/i.test(
      text
    )
  ) {
    return false;
  }

  return /(\d+(?:[.,]\d{1,2})?\s*(?:€|eur)|\bgratuit\b|\bentree libre\b|\bentrée libre\b)/i.test(
    text
  );
}

function resolveTariffDisplay(event: EventItem): TariffBadgeData {
  const raw =
    (typeof event.price_info === "string" && event.price_info.trim()) ||
    (typeof event.price_details === "string" && event.price_details.trim()) ||
    "";

  const cleaned = cleanTariffText(raw);

  if (cleaned && isShortCleanPrice(cleaned)) {
    return { kind: "price", text: cleaned };
  }

  if (event.is_free === true) {
    return { kind: "price", text: "Entrée libre" };
  }

  if (
    typeof event.price_min === "number" &&
    Number.isFinite(event.price_min) &&
    event.price_min > 0
  ) {
    return { kind: "price", text: `À partir de ${event.price_min} €` };
  }

  if (cleaned) {
    const isWebMenuNoise =
      /billetterie agendas|plans des salles|visitez le|production exclusive|en savoir plus|venir a/i.test(
        cleaned
      );

    if (isWebMenuNoise) {
      return { kind: "info", text: "Voir billetterie / infos" };
    }

    const minAmount = extractMinEuroAmount(cleaned);
    if (minAmount) {
      return { kind: "info", text: `Tarifs dès ${minAmount} € (conditions)` };
    }

    const shortInfo =
      cleaned.length > 44 ? `${cleaned.slice(0, 41).trimEnd()}…` : cleaned;
    return { kind: "info", text: shortInfo };
  }

  return { kind: "none", text: "Tarif non précisé" };
}

function normalizeText(value: string): string {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function getLinkedCategory(
  ec: unknown
): { id?: number | string; slug?: string; name?: string } | undefined {
  if (!ec || typeof ec !== "object") return undefined;
  const rel = (
    ec as {
      categories?:
        | { id?: number | string; slug?: string; name?: string }
        | Array<{ id?: number | string; slug?: string; name?: string }>;
    }
  ).categories;
  if (Array.isArray(rel)) return rel[0];
  return rel;
}

function categoryMatchesFamily(
  catNameOrSlug: string,
  family: CategoryFamily
): boolean {
  const norm = normalizeText(catNameOrSlug);
  if (!norm) return false;
  return family.matchTokens.some((tok) => norm.includes(normalizeText(tok)));
}

const STRICT_CATEGORY_RULES: Array<{
  matchAny: string[];
  titleOrLeadRegex: RegExp;
  excludeRegex?: RegExp;
}> = [
  {
    matchAny: ["sport", "sportif"],
    titleOrLeadRegex:
      /\b(trail|marathon|semi-marathon|course a pied|tournoi|match|championnat|competition sportive|judo|karate|tennis|football|rugby|basket|cyclisme|vtt|natation|athlé|athletisme|randonnee pedestre|marche nordique)\b/i,
    excludeRegex: /\b(noel|feeries|theatre|concert|exposition|musee|chateau)\b/i,
  },
  {
    matchAny: ["concert", "spectacle"],
    titleOrLeadRegex:
      /\b(concert|spectacle|theatre|one man|humour|danse|cirque|chorale|opera|recital|musique)\b/i,
  },
  {
    matchAny: ["exposition", "culturel"],
    titleOrLeadRegex:
      /\b(exposition|expo|galerie|vernissage|conference|projection|cinema|salon du livre)\b/i,
  },
  {
    matchAny: ["festival", "fete"],
    titleOrLeadRegex:
      /\b(festival|fete patronale|fete locale|carnaval|kermesse|corso)\b/i,
  },
  {
    matchAny: ["marche", "noel"],
    titleOrLeadRegex:
      /\b(marche de noel|marche artisanal|marche aux fleurs|marche du terroir|feeries de noel)\b/i,
  },
  {
    matchAny: ["nature", "plein air", "randonnee"],
    titleOrLeadRegex:
      /\b(randonnee|balade nature|sortie nature|baie de somme|marais|reserve naturelle|observation des oiseaux)\b/i,
  },
  {
    matchAny: ["patrimoine", "monument", "visite"],
    titleOrLeadRegex:
      /\b(visite guidee|patrimoine|monument|chateau|abbaye|cathedrale|beffroi|musee)\b/i,
  },
  {
    matchAny: ["gastronomie", "terroir"],
    titleOrLeadRegex:
      /\b(gastronomie|terroir|degustation|producteurs|saveurs|biere|cidre)\b/i,
  },
  {
    matchAny: ["associatif", "association"],
    titleOrLeadRegex:
      /\b(telethon|loto|bingo|assemblee generale|benevoles|associatif)\b/i,
  },
  {
    matchAny: ["salon", "professionnel"],
    titleOrLeadRegex:
      /\b(salon|forum|colloque|seminaire|emploi|congres)\b/i,
  },
];

function matchesStrictCategoryFallback(
  ev: EventItem,
  categories: Category[]
): boolean {
  if (ev.event_categories && ev.event_categories.length > 0) {
    return false;
  }

  const titleNorm = normalizeText(ev.title || "");
  const leadNorm = normalizeText((ev.description || "").slice(0, 220));
  const combined = `${titleNorm} — ${leadNorm}`;

  return categories.some((category) => {
    const catNorm = normalizeText(`${category.slug || ""} ${category.name || ""}`);
    for (const rule of STRICT_CATEGORY_RULES) {
      if (rule.matchAny.some((token) => catNorm.includes(token))) {
        if (rule.excludeRegex && rule.excludeRegex.test(titleNorm)) {
          return false;
        }
        if (rule.titleOrLeadRegex.test(combined)) return true;
      }
    }
    return false;
  });
}

export default function SortirAgendaPage() {
  const { localisation } = useLocalisation();

  const [events, setEvents] = useState<EventItem[]>([]);
  const [dbCategories, setDbCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [selectedDept, setSelectedDept] = useState<string>("all");
  const [selectedCommune, setSelectedCommune] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [dateFilter, setDateFilter] = useState<DateFilterType>("all");
  const [sortMode, setSortMode] = useState<SortModeType>("date");
  const [radiusFilter, setRadiusFilter] =
    useState<RadiusFilterType>(DEFAULT_RADIUS_KM);
  const [radiusManuallySet, setRadiusManuallySet] = useState(false);
  const [autoExpandedFrom, setAutoExpandedFrom] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE_COUNT);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const eventsSectionRef = useRef<HTMLElement | null>(null);
  const pendingAutoScrollRef = useRef<boolean>(false);

  const hasAnchorCoords =
    isValidCoord(localisation?.lat) && isValidCoord(localisation?.lon);

  const hasExplicitLocation =
    hasAnchorCoords &&
    (localisation?.source === "manuel" || localisation?.source === "gps");

  useEffect(() => {
    if (!hasAnchorCoords) {
      setRadiusFilter("all");
      setSortMode("date");
      setAutoExpandedFrom(null);
    } else {
      setRadiusManuallySet(false);
      setAutoExpandedFrom(null);
      setRadiusFilter(DEFAULT_RADIUS_KM);
    }
  }, [hasAnchorCoords, localisation?.source, localisation?.commune]);

  const handleSelectCategory = (nextCategory: string) => {
    setSelectedCategory(nextCategory);
    requestAnimationFrame(() => {
      eventsSectionRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    });
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const initialQ =
      params.get("q") || params.get("search") || params.get("recherche") || "";
    if (initialQ.trim()) {
      setSearchQuery(initialQ.trim());
    }

    const periode = params.get("periode");
    if (
      periode === "today" ||
      periode === "tomorrow" ||
      periode === "weekend" ||
      periode === "week" ||
      periode === "month"
    ) {
      setDateFilter(periode);
      pendingAutoScrollRef.current = true;
    } else if (periode === "avenir" || periode === "all") {
      setDateFilter("all");
      pendingAutoScrollRef.current = true;
    }
  }, []);

  useEffect(() => {
    async function loadData() {
      if (!supabase) {
        setErrorMsg("Configuration Supabase manquante.");
        setLoading(false);
        return;
      }

      setLoading(true);
      setErrorMsg(null);
      const todayStr = getLocalIsoDate();

      try {
        const PAGE_SIZE = 1000;
        const allEvents: EventItem[] = [];
        let from = 0;

        const catPromise = supabase
          .from("categories")
          .select("id, slug, name")
          .order("display_order");

        while (true) {
          const { data, error } = await supabase
            .from("events")
            .select(`
              *,
              event_categories (
                categories ( id, slug, name )
              )
            `)
            .eq("status", "published")
            .or(`end_date.gte.${todayStr},and(end_date.is.null,start_date.gte.${todayStr})`)
            .order("start_date", { ascending: true })
            .range(from, from + PAGE_SIZE - 1);

          if (error) {
            setErrorMsg("Impossible de charger les événements pour le moment.");
            return;
          }

          if (!data || data.length === 0) break;

          allEvents.push(...(data as EventItem[]));

          if (data.length < PAGE_SIZE) break;
          from += PAGE_SIZE;
        }

        const catRes = await catPromise;
        if (catRes.data) setDbCategories(catRes.data);
        setEvents(allEvents);
      } catch {
        setErrorMsg("Erreur réseau lors du chargement des événements.");
      } finally {
        setLoading(false);
      }
    }

    loadData();
  }, []);

  useEffect(() => {
    setVisibleCount(INITIAL_VISIBLE_COUNT);
  }, [
    searchQuery,
    selectedDept,
    selectedCommune,
    selectedCategory,
    dateFilter,
    sortMode,
    radiusFilter,
    localisation?.lat,
    localisation?.lon,
    localisation?.source,
  ]);

  const distanceByEventId = useMemo(() => {
    const map = new Map<string, number>();
    if (!hasAnchorCoords) return map;

    for (const ev of events) {
      if (isValidCoord(ev.latitude) && isValidCoord(ev.longitude)) {
        map.set(
          ev.id,
          haversineKm(localisation.lat, localisation.lon, ev.latitude, ev.longitude)
        );
      }
    }
    return map;
  }, [events, hasAnchorCoords, localisation?.lat, localisation?.lon]);

  const availableCategories = useMemo<Category[]>(() => {
    const seen = new Set<string>();
    const list: Category[] = [];

    for (const c of dbCategories) {
      if (!c?.name) continue;
      const key = String(c.id ?? c.slug ?? normalizeText(c.name));
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({
        id: key,
        slug: c.slug || normalizeText(c.name).replace(/[^a-z0-9]+/g, "-"),
        name: c.name.trim(),
      });
    }

    return list;
  }, [dbCategories]);

  const visibleFamilies = useMemo(() => {
    return CATEGORY_FAMILIES.filter((fam) =>
      availableCategories.some((cat) =>
        categoryMatchesFamily(`${cat.slug} ${cat.name}`, fam)
      )
    );
  }, [availableCategories]);

  const communeGroups = useMemo(() => {
    const map = new Map<string, Set<string>>();

    for (const ev of events) {
      if (!ev.commune_name) continue;
      const dept = normalizeDept(ev.code_departement);
      if (selectedDept !== "all" && dept !== selectedDept) continue;
      const key = dept || "autre";
      if (!map.has(key)) map.set(key, new Set());
      map.get(key)!.add(ev.commune_name.trim());
    }

    const orderedKeys = [
      ...DEPT_ORDER.filter((d) => map.has(d)),
      ...Array.from(map.keys()).filter(
        (k) => !(DEPT_ORDER as readonly string[]).includes(k)
      ),
    ];

    return orderedKeys.map((deptCode) => ({
      deptCode,
      label: DEPT_NAMES[deptCode]
        ? `${DEPT_NAMES[deptCode]} (${deptCode})`
        : "Autres communes",
      communes: Array.from(map.get(deptCode)!).sort((a, b) => a.localeCompare(b, "fr")),
    }));
  }, [events, selectedDept]);

  const totalCommunesCount = useMemo(
    () => communeGroups.reduce((acc, g) => acc + g.communes.length, 0),
    [communeGroups]
  );

  const getWeekendBounds = () => {
    const now = new Date();
    const day = now.getDay();
    const diffToSat = day === 0 ? -1 : 6 - day;
    const sat = new Date(now);
    sat.setDate(now.getDate() + diffToSat);
    const sun = new Date(sat);
    sun.setDate(sat.getDate() + 1);
    return {
      satStr: getLocalIsoDate(sat),
      sunStr: getLocalIsoDate(sun),
    };
  };

  const filteredEvents = useMemo(() => {
    const now = new Date();
    const todayStr = getLocalIsoDate(now);
    const tomorrow = new Date(now);
    tomorrow.setDate(now.getDate() + 1);
    const tomorrowStr = getLocalIsoDate(tomorrow);
    const nextWeek = new Date(now);
    nextWeek.setDate(now.getDate() + 7);
    const nextWeekStr = getLocalIsoDate(nextWeek);
    const { satStr, sunStr } = getWeekendBounds();

    const activeFamily =
      selectedCategory !== "all"
        ? CATEGORY_FAMILIES.find((f) => f.id === selectedCategory)
        : undefined;

    const matchingDbCategories = activeFamily
      ? availableCategories.filter((c) =>
          categoryMatchesFamily(`${c.slug} ${c.name}`, activeFamily)
        )
      : [];

    const maxRadiusKm =
      radiusFilter !== "all" && hasAnchorCoords ? Number(radiusFilter) : null;

    const matches = events.filter((ev) => {
      const effectiveEnd = getEffectiveEndDate(ev);

      if (searchQuery.trim()) {
        const q = normalizeText(searchQuery);
        const matchText =
          normalizeText(ev.title || "").includes(q) ||
          normalizeText(ev.commune_name || "").includes(q) ||
          normalizeText(ev.description || "").includes(q);
        if (!matchText) return false;
      }

      if (
        selectedDept !== "all" &&
        normalizeDept(ev.code_departement) !== selectedDept
      ) {
        return false;
      }

      if (selectedCommune && ev.commune_name?.trim() !== selectedCommune) {
        return false;
      }

      if (maxRadiusKm !== null) {
        const dist = distanceByEventId.get(ev.id);
        if (typeof dist !== "number" || dist > maxRadiusKm) {
          return false;
        }
      }

      if (selectedCategory !== "all" && activeFamily) {
        const hasExplicitCat = ev.event_categories?.some((ec) => {
          const linked = getLinkedCategory(ec);
          if (!linked) return false;
          const label = `${linked.slug || ""} ${linked.name || ""}`;
          return categoryMatchesFamily(label, activeFamily);
        });

        const hasCategoryLinks = Boolean(
          ev.event_categories && ev.event_categories.length > 0
        );
        if (hasCategoryLinks) {
          if (!hasExplicitCat) return false;
        } else if (!matchesStrictCategoryFallback(ev, matchingDbCategories)) {
          return false;
        }
      }

      if (
        dateFilter === "today" &&
        !(ev.start_date <= todayStr && effectiveEnd >= todayStr)
      ) {
        return false;
      }
      if (
        dateFilter === "tomorrow" &&
        !(ev.start_date <= tomorrowStr && effectiveEnd >= tomorrowStr)
      ) {
        return false;
      }
      if (
        dateFilter === "weekend" &&
        !(ev.start_date <= sunStr && effectiveEnd >= satStr)
      ) {
        return false;
      }
      if (
        dateFilter === "week" &&
        !(ev.start_date <= nextWeekStr && effectiveEnd >= todayStr)
      ) {
        return false;
      }
      if (dateFilter === "month") {
        const currentMonth = todayStr.slice(0, 7);
        if (
          !ev.start_date.startsWith(currentMonth) &&
          !effectiveEnd.startsWith(currentMonth)
        ) {
          return false;
        }
      }

      return true;
    });

    const effectiveSortMode: SortModeType =
      sortMode === "proximity" && hasAnchorCoords ? "proximity" : "date";

    return [...matches].sort((a, b) => {
      if (effectiveSortMode === "proximity") {
        const scoreA = getProximityAndTimeScore(
          a,
          distanceByEventId.get(a.id),
          todayStr
        );
        const scoreB = getProximityAndTimeScore(
          b,
          distanceByEventId.get(b.id),
          todayStr
        );
        if (Math.abs(scoreA - scoreB) > 0.5) return scoreA - scoreB;
        return compareByDateFallback(a, b);
      }

      return compareByDateFallback(a, b);
    });
  }, [
    events,
    searchQuery,
    selectedDept,
    selectedCommune,
    selectedCategory,
    availableCategories,
    dateFilter,
    sortMode,
    radiusFilter,
    hasAnchorCoords,
    distanceByEventId,
  ]);

  useEffect(() => {
    if (!pendingAutoScrollRef.current || loading) return;
    pendingAutoScrollRef.current = false;
    const timer = setTimeout(() => {
      eventsSectionRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    }, 150);
    return () => clearTimeout(timer);
  }, [loading, filteredEvents.length]);

  useEffect(() => {
    if (
      loading ||
      !hasAnchorCoords ||
      radiusManuallySet ||
      radiusFilter === "all" ||
      selectedCommune ||
      selectedDept !== "all" ||
      searchQuery.trim()
    ) {
      return;
    }

    if (filteredEvents.length < MIN_EVENTS_AUTO_EXPAND) {
      const currentIdx = RADIUS_STEPS.indexOf(radiusFilter);
      const nextRadius =
        currentIdx !== -1 && currentIdx < RADIUS_STEPS.length - 1
          ? RADIUS_STEPS[currentIdx + 1]
          : null;

      if (nextRadius) {
        setAutoExpandedFrom((prev) => prev ?? radiusFilter);
        setRadiusFilter(nextRadius);
      }
    }
  }, [
    loading,
    hasAnchorCoords,
    radiusManuallySet,
    radiusFilter,
    filteredEvents.length,
    selectedCommune,
    selectedDept,
    searchQuery,
  ]);

  const visibleEvents = useMemo(
    () => filteredEvents.slice(0, visibleCount),
    [filteredEvents, visibleCount]
  );

  const featuredEvents = useMemo(() => {
    const base = events.filter((e) => e.is_featured);
    if (!hasAnchorCoords) return base.slice(0, 3);
    const todayStr = getLocalIsoDate();

    return [...base]
      .sort((a, b) => {
        const scoreA = getProximityAndTimeScore(
          a,
          distanceByEventId.get(a.id),
          todayStr
        );
        const scoreB = getProximityAndTimeScore(
          b,
          distanceByEventId.get(b.id),
          todayStr
        );
        if (Math.abs(scoreA - scoreB) > 0.5) return scoreA - scoreB;
        return compareByDateFallback(a, b);
      })
      .slice(0, 3);
  }, [events, hasAnchorCoords, distanceByEventId]);

  const activeFilterCount =
    (selectedCategory !== "all" ? 1 : 0) +
    (selectedDept !== "all" ? 1 : 0) +
    (selectedCommune ? 1 : 0) +
    (dateFilter !== "all" ? 1 : 0) +
    (hasAnchorCoords && radiusManuallySet && radiusFilter !== DEFAULT_RADIUS_KM
      ? 1
      : 0);

  const hasActiveFilters = activeFilterCount > 0 || Boolean(searchQuery.trim());

  const resetFilters = () => {
    setSearchQuery("");
    setSelectedDept("all");
    setSelectedCommune("");
    setSelectedCategory("all");
    setDateFilter("all");
    setRadiusManuallySet(false);
    setAutoExpandedFrom(null);
    setRadiusFilter(hasAnchorCoords ? DEFAULT_RADIUS_KM : "all");
    setSortMode("date");
    setVisibleCount(INITIAL_VISIBLE_COUNT);
  };

  const activeCategoryName = useMemo(() => {
    if (selectedCategory === "all") return null;
    return (
      CATEGORY_FAMILIES.find((f) => f.id === selectedCategory)?.label || null
    );
  }, [selectedCategory]);

  const dateFilterLabels: Record<Exclude<DateFilterType, "all">, string> = {
    today: "aujourd'hui",
    tomorrow: "demain",
    weekend: "ce week-end",
    week: "cette semaine",
    month: "ce mois-ci",
  };

  const locationLabel = localisation?.commune || "votre position";

  const resultsContextText = useMemo(() => {
    const parts: string[] = [];
    if (activeCategoryName) parts.push(`pour le thème « ${activeCategoryName} »`);
    if (selectedCommune) {
      parts.push(`à ${selectedCommune}`);
    } else if (selectedDept !== "all" && DEPT_NAMES[selectedDept]) {
      parts.push(`dans le ${selectedDept} (${DEPT_NAMES[selectedDept]})`);
    } else if (hasAnchorCoords) {
      parts.push(
        radiusFilter !== "all"
          ? `≤ ${radiusFilter} km autour de ${locationLabel}`
          : `autour de ${locationLabel}`
      );
    }
    if (dateFilter !== "all") parts.push(dateFilterLabels[dateFilter]);
    if (searchQuery.trim()) parts.push(`contenant « ${searchQuery.trim()} »`);
    return parts.join(" • ");
  }, [
    activeCategoryName,
    selectedCommune,
    selectedDept,
    hasAnchorCoords,
    locationLabel,
    radiusFilter,
    dateFilter,
    searchQuery,
  ]);

  const quickShortcuts = [
    {
      href: "/sortir/autour-de-moi/",
      label: hasExplicitLocation
        ? `Autour (${localisation.commune})`
        : "Autour de moi",
      icon: Navigation,
    },
    {
      href: "/sortir/plan-b-meteo/",
      label: "Plan B météo",
      icon: CloudRain,
    },
    {
      href: "/sortir/sortie-surprise/",
      label: "Surprise",
      icon: Sparkles,
    },
  ];

  return (
    <div>
      {/* En-tête compact */}
      <section className="bg-gradient-to-br from-primary via-meteo to-territoire text-white border-b border-primary/30 shadow-sm">
        <div className="max-w-6xl mx-auto px-4 py-3.5 sm:py-6 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h1 className="font-display text-2xl sm:text-4xl font-extrabold tracking-tight text-white leading-tight">
              L&apos;agenda des événements
            </h1>
            <p className="text-white/90 mt-1 text-small sm:text-body max-w-2xl leading-snug">
              Réderies, marchés, concerts, balades… près de chez vous.
            </p>
          </div>
          <Link
            href="/sortir/proposer/"
            className="inline-flex items-center gap-1.5 min-h-10 px-3.5 py-2 rounded-control bg-surface text-ink hover:bg-sable font-display font-bold text-small shadow-card transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            <Plus className="w-4 h-4 text-primary shrink-0" aria-hidden />
            <span>Proposer</span>
          </Link>
        </div>
        <div className="h-1 w-full bg-gradient-to-r from-amber via-amber-tint to-meteo" />
      </section>

      {/* Barre de recherche compacte + panneau Filtres repliable */}
      <section className="pt-4 pb-2 px-4">
        <div className="max-w-6xl mx-auto space-y-2.5">
          <div className="bg-surface rounded-card p-2.5 shadow-card border border-line text-ink flex flex-col sm:flex-row gap-2">
            <div className="flex items-center gap-2 min-h-11 px-3 py-2 bg-sable rounded-control border border-line focus-within:border-primary focus-within:bg-surface transition flex-1">
              <Search className="w-4 h-4 text-primary shrink-0" aria-hidden />
              <input
                type="text"
                placeholder="Mot-clé (réderie, concert, baie...)"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="bg-transparent w-full text-body text-ink focus:outline-none placeholder:text-ink-soft"
              />
            </div>

            <div className="grid grid-cols-2 sm:flex gap-2">
              <button
                type="button"
                onClick={() =>
                  setDateFilter((prev) => (prev === "weekend" ? "all" : "weekend"))
                }
                aria-pressed={dateFilter === "weekend"}
                className={`inline-flex items-center justify-center gap-1.5 min-h-11 px-3.5 py-2 rounded-control font-display text-small font-bold transition cursor-pointer ${
                  dateFilter === "weekend"
                    ? "bg-amber text-white shadow-card"
                    : "bg-sable text-ink border border-line hover:bg-agenda-tint"
                }`}
              >
                <Calendar className="w-4 h-4 shrink-0" aria-hidden />
                <span>Ce week-end</span>
              </button>

              <button
                type="button"
                onClick={() => setFiltersOpen((prev) => !prev)}
                aria-expanded={filtersOpen}
                className={`inline-flex items-center justify-center gap-1.5 min-h-11 px-3.5 py-2 rounded-control font-display text-small font-bold border transition cursor-pointer ${
                  filtersOpen || activeFilterCount > 0
                    ? "bg-primary text-white border-primary shadow-card"
                    : "bg-surface text-ink border-line hover:bg-sable"
                }`}
              >
                <SlidersHorizontal className="w-4 h-4 shrink-0" aria-hidden />
                <span>
                  Filtres{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
                </span>
                <ChevronDown
                  className={`w-4 h-4 transition-transform ${
                    filtersOpen ? "rotate-180" : ""
                  }`}
                  aria-hidden
                />
              </button>
            </div>
          </div>

          {/* Raccourcis compacts */}
          <div className="flex flex-wrap items-center gap-1.5">
            {quickShortcuts.map(({ href, label, icon: Icon }) => (
              <Link
                key={href}
                href={href}
                className="inline-flex items-center gap-1.5 min-h-9 px-3 py-1.5 rounded-full bg-surface border border-line text-ink hover:border-primary font-display text-xs font-bold transition"
              >
                <Icon className="w-3.5 h-3.5 text-primary shrink-0" aria-hidden />
                <span>{label}</span>
              </Link>
            ))}
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center min-h-9 px-3 py-1.5 rounded-full bg-primary-tint text-primary font-display text-xs font-bold hover:bg-primary/15 transition cursor-pointer"
              >
                Réinitialiser
              </button>
            )}
          </div>

          {/* Panneau dépliable */}
          {filtersOpen && (
            <div className="bg-surface rounded-card p-3.5 shadow-card border border-line space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="grid grid-cols-2 sm:col-span-2 gap-2">
                  <select
                    aria-label="Filtrer par département"
                    value={selectedDept}
                    onChange={(e) => {
                      setSelectedDept(e.target.value);
                      setSelectedCommune("");
                    }}
                    className="min-h-11 px-3 py-2 bg-sable rounded-control border border-line text-small text-ink focus:outline-none focus:border-primary"
                  >
                    <option value="all">Tous dép.</option>
                    <option value="02">Aisne (02)</option>
                    <option value="59">Nord (59)</option>
                    <option value="60">Oise (60)</option>
                    <option value="62">Pas-de-Calais (62)</option>
                    <option value="80">Somme (80)</option>
                  </select>

                  <select
                    aria-label="Filtrer par commune"
                    value={selectedCommune}
                    onChange={(e) => setSelectedCommune(e.target.value)}
                    className="min-h-11 px-3 py-2 bg-sable rounded-control border border-line text-small text-ink focus:outline-none focus:border-primary"
                  >
                    <option value="">
                      {selectedDept === "all"
                        ? `Communes (${totalCommunesCount})`
                        : `Communes (${selectedDept})`}
                    </option>
                    {communeGroups.map((group) =>
                      selectedDept === "all" ? (
                        <optgroup key={group.deptCode} label={group.label}>
                          {group.communes.map((c) => (
                            <option key={`${group.deptCode}-${c}`} value={c}>
                              {DEPT_NAMES[group.deptCode]
                                ? `${c} (${group.deptCode})`
                                : c}
                            </option>
                          ))}
                        </optgroup>
                      ) : (
                        group.communes.map((c) => (
                          <option key={`${group.deptCode}-${c}`} value={c}>
                            {c}
                          </option>
                        ))
                      )
                    )}
                  </select>
                </div>

                <select
                  aria-label="Filtrer par période"
                  value={dateFilter}
                  onChange={(e) => setDateFilter(e.target.value as DateFilterType)}
                  className="min-h-11 px-3 py-2 bg-sable rounded-control border border-line text-small text-ink focus:outline-none focus:border-primary"
                >
                  <option value="all">Toutes les dates</option>
                  <option value="today">Aujourd’hui</option>
                  <option value="tomorrow">Demain</option>
                  <option value="weekend">Ce week-end</option>
                  <option value="week">Cette semaine</option>
                  <option value="month">Ce mois-ci</option>
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleSelectCategory("all")}
                  aria-pressed={selectedCategory === "all"}
                  className={`min-h-10 px-3.5 py-1.5 rounded-full font-display text-xs font-bold transition cursor-pointer ${
                    selectedCategory === "all"
                      ? "bg-primary text-white"
                      : "bg-primary-tint text-primary hover:bg-primary/15"
                  }`}
                >
                  Tous thèmes
                </button>

                {visibleFamilies.map((fam) => {
                  const isSelected = selectedCategory === fam.id;
                  return (
                    <button
                      key={fam.id}
                      type="button"
                      onClick={() =>
                        handleSelectCategory(isSelected ? "all" : fam.id)
                      }
                      aria-pressed={isSelected}
                      className={`min-h-10 px-3.5 py-1.5 rounded-full font-display text-xs font-bold transition cursor-pointer ${
                        isSelected
                          ? "bg-primary text-white"
                          : "bg-primary-tint text-primary hover:bg-primary/15"
                      }`}
                    >
                      {fam.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </section>

      <div className="max-w-6xl mx-auto px-4 mt-4 space-y-9">
        <section ref={eventsSectionRef} className="scroll-mt-20">
          <div className="flex items-center justify-between flex-wrap gap-2 mb-3.5">
            <div className="flex items-center flex-wrap gap-2">
              <h2 className="font-display text-h2 font-extrabold text-ink">
                Prochains événements ({filteredEvents.length})
                {resultsContextText && (
                  <span className="font-semibold text-primary">
                    {" "}
                    {resultsContextText}
                  </span>
                )}
              </h2>
              {autoExpandedFrom && radiusFilter !== "all" && (
                <span className="text-xs font-semibold text-primary bg-primary-tint px-2.5 py-0.5 rounded-full">
                  Rayon élargi de {autoExpandedFrom} à {radiusFilter} km
                </span>
              )}
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="text-xs font-semibold text-primary hover:text-ink bg-surface border border-line px-3 py-1 rounded-full transition cursor-pointer"
                >
                  Effacer
                </button>
              )}
            </div>

            <div className="flex items-center flex-wrap gap-2">
              {hasAnchorCoords && (
                <select
                  aria-label="Filtrer par rayon kilométrique"
                  value={radiusFilter}
                  onChange={(e) => {
                    setRadiusManuallySet(true);
                    setAutoExpandedFrom(null);
                    setRadiusFilter(e.target.value as RadiusFilterType);
                  }}
                  className="min-h-10 px-3 py-1.5 rounded-control bg-surface border border-line text-small text-ink focus:outline-none focus:border-primary"
                >
                  <option value="10">≤ 10 km</option>
                  <option value="20">≤ 20 km</option>
                  <option value="30">≤ 30 km</option>
                  <option value="50">≤ 50 km</option>
                </select>
              )}

              <select
                aria-label="Trier les événements"
                value={hasAnchorCoords ? sortMode : "date"}
                onChange={(e) => setSortMode(e.target.value as SortModeType)}
                className="min-h-10 px-3 py-1.5 rounded-control bg-surface border border-line text-small text-ink focus:outline-none focus:border-primary"
              >
                <option value="date">Plus proches dates</option>
                {hasAnchorCoords && (
                  <option value="proximity">
                    Plus proches &amp; dates ({locationLabel})
                  </option>
                )}
              </select>
            </div>
          </div>

          {loading ? (
            <div className="text-center py-12 text-ink-soft text-body">
              Chargement des événements...
            </div>
          ) : errorMsg ? (
            <div className="bg-surface rounded-card border border-line p-8 text-center shadow-card text-danger text-small">
              {errorMsg}
            </div>
          ) : filteredEvents.length === 0 ? (
            <div className="bg-surface rounded-card border border-line p-8 text-center shadow-card">
              <p className="text-ink text-body font-semibold">
                Aucun événement publié ne correspond à ces critères pour le moment.
              </p>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="mt-4 inline-flex items-center justify-center min-h-11 px-5 py-2.5 rounded-control bg-primary text-white font-display text-small font-bold hover:brightness-110 transition cursor-pointer"
                >
                  Réinitialiser les filtres
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                {visibleEvents.map((ev) => (
                  <EventCard
                    key={ev.id}
                    event={ev}
                    distanceKm={distanceByEventId.get(ev.id)}
                  />
                ))}
              </div>

              {filteredEvents.length > visibleCount && (
                <div className="mt-7 flex flex-col items-center gap-3">
                  <p className="text-small text-ink-soft">
                    Affichage de {visibleEvents.length} sur {filteredEvents.length}{" "}
                    événements
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() =>
                        setVisibleCount((prev) => prev + LOAD_MORE_STEP)
                      }
                      className="min-h-11 px-5 py-2.5 rounded-control bg-primary text-white font-display text-small font-bold hover:brightness-110 transition shadow-card cursor-pointer"
                    >
                      Afficher plus ({filteredEvents.length - visibleCount} restants)
                    </button>

                    <button
                      type="button"
                      onClick={() => setVisibleCount(filteredEvents.length)}
                      className="min-h-11 px-4 py-2.5 rounded-control bg-surface border border-line text-ink text-small font-semibold hover:bg-sable transition cursor-pointer"
                    >
                      Tout afficher
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </section>

        {featuredEvents.length > 0 && (
          <section>
            <div className="flex items-center gap-2 mb-3.5">
              <Sparkles className="w-5 h-5 text-amber" aria-hidden />
              <h2 className="font-display text-h2 font-extrabold text-ink">
                À ne pas manquer
              </h2>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {featuredEvents.map((ev) => (
                <EventCard
                  key={ev.id}
                  event={ev}
                  featured
                  distanceKm={distanceByEventId.get(ev.id)}
                />
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

function EventCard({
  event,
  featured = false,
  distanceKm,
}: {
  event: EventItem;
  featured?: boolean;
  distanceKm?: number;
}) {
  const dateDisplay = formatEventDateDisplay(event.start_date, event.end_date);
  const rawCat = event.event_categories?.[0]?.categories;
  const mainCategory = Array.isArray(rawCat) ? rawCat[0]?.name : rawCat?.name;
  const tariff = resolveTariffDisplay(event);
  const dept = normalizeDept(event.code_departement);
  const distanceLabel =
    typeof distanceKm === "number" ? formatDistanceLabel(distanceKm) : "";

  return (
    <article
      className={`bg-surface rounded-card overflow-hidden border transition hover:-translate-y-0.5 flex flex-col shadow-card ${
        featured ? "border-amber ring-2 ring-amber/50" : "border-line"
      }`}
    >
      <div className="relative max-h-44 sm:max-h-none sm:aspect-video bg-agenda-tint flex items-center justify-center overflow-hidden">
        {event.image_url ? (
          <img
            src={event.image_url}
            alt={event.title}
            loading="lazy"
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="text-center p-4">
            <Calendar
              className="w-8 h-8 text-primary mx-auto opacity-75"
              aria-hidden
            />
            <span className="text-small text-primary font-display font-bold mt-1 block">
              {event.commune_name}
            </span>
          </div>
        )}

        {mainCategory && (
          <span className="absolute top-3 left-3 bg-surface text-ink border border-line text-small font-display font-bold px-3 py-1 rounded-[14px] shadow-card">
            {mainCategory}
          </span>
        )}

        {event.is_free === true && (
          <span className="absolute top-3 right-3 bg-territoire text-white text-small font-display font-bold px-3 py-1 rounded-[14px] shadow-card">
            Gratuit
          </span>
        )}
      </div>

      <div className="p-4 sm:p-5 flex-1 flex flex-col">
        <div className="flex items-start gap-3">
          <div className="w-16 shrink-0 overflow-hidden rounded-control bg-amber-tint text-amber-ink text-center py-1.5 px-1 leading-tight flex flex-col justify-center min-h-[58px]">
            {dateDisplay.isRange ? (
              <>
                {dateDisplay.badgeTop && (
                  <div className="text-[10px] font-display font-extrabold uppercase tracking-tight leading-tight whitespace-nowrap">
                    {dateDisplay.badgeTop}
                  </div>
                )}
                <div className="text-[11px] font-display font-extrabold uppercase tracking-tight leading-tight mt-0.5 whitespace-nowrap">
                  {dateDisplay.badgeMain}
                </div>
                {dateDisplay.badgeBottom && (
                  <div className="text-[10px] font-display font-bold uppercase tracking-wider mt-0.5 leading-none whitespace-nowrap">
                    {dateDisplay.badgeBottom}
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="text-base font-display font-extrabold leading-none whitespace-nowrap">
                  {dateDisplay.badgeMain}
                </div>
                {dateDisplay.badgeBottom && (
                  <div className="text-[10px] font-display font-bold uppercase tracking-wider mt-0.5 leading-none whitespace-nowrap">
                    {dateDisplay.badgeBottom}
                  </div>
                )}
                {dateDisplay.weekdayShort && (
                  <div className="text-[10px] font-display font-bold uppercase tracking-wide mt-0.5 leading-none whitespace-nowrap">
                    {dateDisplay.weekdayShort}
                  </div>
                )}
              </>
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-small font-semibold text-primary uppercase tracking-wide truncate">
                <MapPin className="w-4 h-4 shrink-0" aria-hidden />
                <span className="truncate">
                  {event.commune_name}
                  {dept ? ` (${dept})` : ""}
                </span>
                {distanceLabel && (
                  <span className="normal-case font-medium text-ink-soft shrink-0">
                    · {distanceLabel}
                  </span>
                )}
              </div>
              {dateDisplay.isLongTerm && (
                <span className="text-small font-semibold bg-amber-tint text-amber-ink px-2.5 py-0.5 rounded-full shrink-0">
                  Longue durée
                </span>
              )}
            </div>

            <h3 className="font-display text-card font-extrabold text-ink mt-1 line-clamp-2">
              {event.title}
            </h3>
          </div>
        </div>

        <div className="mt-3 space-y-1 text-small text-ink-soft">
          <div className="flex items-center gap-1.5 font-medium text-ink">
            <Calendar className="w-4 h-4 text-primary shrink-0" aria-hidden />
            <span>{dateDisplay.label}</span>
          </div>
          {event.start_time && (
            <div className="flex items-center gap-1.5">
              <Clock className="w-4 h-4 text-ink-soft shrink-0" aria-hidden />
              <span>À partir de {event.start_time.slice(0, 5)}</span>
            </div>
          )}
        </div>

        <p className="text-small text-ink-soft mt-3 line-clamp-2 flex-1">
          {event.description || ""}
        </p>

        <div className="mt-4 pt-3 border-t border-line flex items-center justify-between gap-3">
          <span
            className={`text-small flex items-center gap-1.5 min-w-0 flex-1 ${
              tariff.kind === "price"
                ? "text-ink font-display font-extrabold"
                : "text-ink-soft"
            }`}
            title={tariff.text}
          >
            {tariff.kind === "price" ? (
              <Tag className="w-4 h-4 text-primary shrink-0" aria-hidden />
            ) : (
              <Info className="w-4 h-4 text-ink-soft shrink-0" aria-hidden />
            )}
            <span className="truncate">{tariff.text}</span>
          </span>

          <Link
            href={`/sortir/evenement?slug=${encodeURIComponent(event.slug)}`}
            className="inline-flex items-center justify-center gap-1.5 min-h-11 px-3.5 py-2 rounded-control bg-primary text-white font-display text-small font-bold hover:brightness-110 transition shrink-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            Détails <ArrowRight className="w-4 h-4" aria-hidden />
          </Link>
        </div>
      </div>
    </article>
  );
}
