"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Calendar,
  Check,
  CheckSquare,
  Copy,
  Link2,
  Link2Off,
  MapPin,
  RefreshCw,
  Sparkles,
  Square,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { type AdminEventRow } from "@/lib/admin-notifications";
import {
  SECTORS,
  classifySector,
  createEmptySectorGroups,
  fetchDynamicCommuneSectorMap,
} from "@/lib/somme-sectors";

type PostMode = "no-link" | "with-link";
type TargetRange = "this-weekend" | "next-weekend";

interface DepartmentMeta {
  code: string;
  label: string;
  hashtag: string;
}

const DEPARTMENTS_META: Record<string, DepartmentMeta> = {
  "80": { code: "80", label: "Somme (80)", hashtag: "#Somme" },
  "62": { code: "62", label: "Pas-de-Calais (62)", hashtag: "#PasDeCalais" },
  "59": { code: "59", label: "Nord (59)", hashtag: "#Nord" },
  "02": { code: "02", label: "Aisne (02)", hashtag: "#Aisne" },
  "60": { code: "60", label: "Oise (60)", hashtag: "#Oise" },
  other: { code: "other", label: "Autre département", hashtag: "#HautsDeFrance" },
};

type EventWithDept = AdminEventRow & {
  department_code?: string | null;
  code_departement?: string | null;
};

function detectDepartmentCode(ev: EventWithDept): string {
  const rawDept = String(ev.department_code ?? ev.code_departement ?? "").trim();
  if (rawDept) {
    const normalized = rawDept.toUpperCase() === "2A" || rawDept.toUpperCase() === "2B"
      ? rawDept.toUpperCase()
      : rawDept.replace(/\D/g, "").slice(0, 2);
    if (normalized && DEPARTMENTS_META[normalized]) {
      return normalized;
    }
    if (normalized) {
      return normalized;
    }
  }

  const addr = String(ev.address ?? "");
  const cpMatch = addr.match(/\b(0[1-9]|[1-8]\d|9[0-5])\d{3}\b/);
  if (cpMatch) {
    return cpMatch[1];
  }

  // Repli fréquent pour l'agenda local Somme si aucun CP n'est renseigné
  if (ev.commune_name) {
    return "80";
  }

  return "other";
}

function getDepartmentMeta(code: string): DepartmentMeta {
  if (DEPARTMENTS_META[code]) {
    return DEPARTMENTS_META[code];
  }
  const cleanTag = code.replace(/[^a-zA-Z0-9]/g, "");
  return {
    code,
    label: `Département ${code}`,
    hashtag: cleanTag ? `#Dept${cleanTag}` : "#HautsDeFrance",
  };
}

function toFacebookBold(text: string): string {
  return Array.from(text)
    .map((char) => {
      const code = char.codePointAt(0);
      if (code === undefined) return char;
      if (code >= 65 && code <= 90) {
        return String.fromCodePoint(0x1d5d4 + (code - 65));
      }
      if (code >= 97 && code <= 122) {
        return String.fromCodePoint(0x1d5ee + (code - 97));
      }
      if (code >= 48 && code <= 57) {
        return String.fromCodePoint(0x1d7ec + (code - 48));
      }
      return char;
    })
    .join("");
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

function formatShortWhen(
  ev: AdminEventRow,
  friStr: string,
  satStr: string,
  sunStr: string
): string | null {
  const start = ev.start_date;
  const end = ev.end_date || ev.start_date;

  if (start === friStr && end === friStr) return "Ven.";
  if (start === satStr && end === satStr) return "Sam.";
  if (start === sunStr && end === sunStr) return "Dim.";

  if (start === satStr && end >= sunStr) {
    return "Sam. & Dim.";
  }

  if (start < friStr && end >= friStr) {
    return null;
  }
  if (start <= friStr && end >= sunStr) {
    return null;
  }

  const [y, m, d] = start.split("-").map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  return dt.toLocaleDateString("fr-FR", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

export default function KitReseauxPage() {
  const [events, setEvents] = useState<EventWithDept[]>([]);
  const [sectorMap, setSectorMap] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [targetRange, setTargetRange] = useState<TargetRange>("this-weekend");
  const [postMode, setPostMode] = useState<PostMode>("no-link");
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [selectedDepartments, setSelectedDepartments] = useState<
    Record<string, boolean>
  >({ "80": true });
  const [customText, setCustomText] = useState("");
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const siteUrl = "https://toutpres.org/agenda";

  const weekend = useMemo(
    () => getWeekendDates(targetRange === "next-weekend" ? 1 : 0),
    [targetRange]
  );

  useEffect(() => {
    fetchDynamicCommuneSectorMap().then(setSectorMap).catch(() => {});
  }, []);

  useEffect(() => {
    let active = true;

    async function loadWeekendEvents() {
      setLoading(true);
      if (!supabase) {
        if (active) {
          setEvents([]);
          setLoading(false);
        }
        return;
      }

      const { data, error } = await supabase
        .from("events")
        .select(
          `
          *,
          event_categories (
            categories ( id, slug, name )
          )
        `
        )
        .eq("status", "published")
        .lte("start_date", weekend.sunStr)
        .or(
          `end_date.gte.${weekend.friStr},and(end_date.is.null,start_date.gte.${weekend.friStr})`
        )
        .order("start_date", { ascending: true });

      if (!active) return;

      if (!error && data) {
        const list = data as EventWithDept[];
        setEvents(list);

        const deptCounts: Record<string, number> = {};
        const initialSelection: Record<string, boolean> = {};
        for (const ev of list) {
          const dept = detectDepartmentCode(ev);
          deptCounts[dept] = (deptCounts[dept] || 0) + 1;
          initialSelection[String(ev.id)] = dept === "80";
        }
        setSelectedIds(initialSelection);

        setSelectedDepartments((prev) => {
          const next: Record<string, boolean> = {};
          const availableDepts = Object.keys(deptCounts);
          if (availableDepts.includes("80")) {
            next["80"] = prev["80"] ?? true;
            for (const d of availableDepts) {
              if (d !== "80") next[d] = prev[d] ?? false;
            }
          } else {
            for (const d of availableDepts) {
              next[d] = prev[d] ?? true;
            }
          }
          return next;
        });
      }
      setLoading(false);
    }

    loadWeekendEvents();
    return () => {
      active = false;
    };
  }, [weekend.friStr, weekend.sunStr]);

  const departmentCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const ev of events) {
      const dept = detectDepartmentCode(ev);
      counts[dept] = (counts[dept] || 0) + 1;
    }
    return Object.entries(counts).sort(([a], [b]) => {
      if (a === "80") return -1;
      if (b === "80") return 1;
      return a.localeCompare(b, "fr");
    });
  }, [events]);

  const toggleDepartment = (deptCode: string) => {
    const willSelect = !selectedDepartments[deptCode];
    setSelectedDepartments((prev) => ({ ...prev, [deptCode]: willSelect }));
    setSelectedIds((prev) => {
      const next = { ...prev };
      for (const ev of events) {
        if (detectDepartmentCode(ev) === deptCode) {
          next[String(ev.id)] = willSelect;
        }
      }
      return next;
    });
  };

  const setDepartmentsPreset = (mode: "all" | "80-only" | "none") => {
    const nextDepts: Record<string, boolean> = {};
    for (const [deptCode] of departmentCounts) {
      if (mode === "all") nextDepts[deptCode] = true;
      else if (mode === "80-only") nextDepts[deptCode] = deptCode === "80";
      else nextDepts[deptCode] = false;
    }
    setSelectedDepartments(nextDepts);

    const nextEvents: Record<string, boolean> = {};
    for (const ev of events) {
      const dept = detectDepartmentCode(ev);
      nextEvents[String(ev.id)] = Boolean(nextDepts[dept]);
    }
    setSelectedIds(nextEvents);
  };

  const visibleEvents = useMemo(
    () =>
      events.filter((ev) => Boolean(selectedDepartments[detectDepartmentCode(ev)])),
    [events, selectedDepartments]
  );

  const toggleEvent = (id: string) => {
    setSelectedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const selectAllVisible = (value: boolean) => {
    setSelectedIds((prev) => {
      const next = { ...prev };
      for (const ev of visibleEvents) {
        next[String(ev.id)] = value;
      }
      return next;
    });
  };

  const activeDepartmentsInPost = useMemo(() => {
    const set = new Set<string>();
    for (const ev of events) {
      const dept = detectDepartmentCode(ev);
      if (selectedDepartments[dept] && selectedIds[String(ev.id)]) {
        set.add(dept);
      }
    }
    return Array.from(set).sort((a, b) => {
      if (a === "80") return -1;
      if (b === "80") return 1;
      return a.localeCompare(b, "fr");
    });
  }, [events, selectedDepartments, selectedIds]);

  const generatedPost = useMemo(() => {
    const active = events.filter((ev) => {
      const dept = detectDepartmentCode(ev);
      return Boolean(selectedDepartments[dept]) && Boolean(selectedIds[String(ev.id)]);
    });

    const byDept: Record<string, EventWithDept[]> = {};
    for (const ev of active) {
      const dept = detectDepartmentCode(ev);
      if (!byDept[dept]) byDept[dept] = [];
      byDept[dept].push(ev);
    }

    const deptCodes = Object.keys(byDept).sort((a, b) => {
      if (a === "80") return -1;
      if (b === "80") return 1;
      return a.localeCompare(b, "fr");
    });

    const scopeTitle =
      deptCodes.length === 1
        ? `LES IDÉES SORTIES DE CE WEEK-END — ${getDepartmentMeta(deptCodes[0]).label.toUpperCase()}`
        : "LES IDÉES SORTIES DE CE WEEK-END (PAR DÉPARTEMENT)";

    const lines: string[] = [];
    lines.push(
      `📍 ${toFacebookBold(scopeTitle)} (${weekend.labelRange})`
    );
    lines.push("");
    lines.push(
      "Associations, marchés, concerts, brocantes ou balades : voici notre sélection triée par département 👇"
    );

    for (const deptCode of deptCodes) {
      const meta = getDepartmentMeta(deptCode);
      const deptEvents = byDept[deptCode] || [];
      if (deptEvents.length === 0) continue;

      lines.push("");
      lines.push(`🗺️ ${toFacebookBold(meta.label.toUpperCase())}`);

      if (deptCode === "80") {
        const grouped = createEmptySectorGroups<EventWithDept>();
        for (const ev of deptEvents) {
          const sec = classifySector(ev.commune_name, null, sectorMap, ev.address);
          const targetBucket = grouped[sec] ?? grouped[SECTORS[0].id];
          targetBucket.push(ev);
        }

        for (const sector of SECTORS) {
          const list = grouped[sector.id];
          if (!list || list.length === 0) continue;

          lines.push("");
          lines.push(`${sector.emoji} ${sector.label.toUpperCase()}`);
          for (const ev of list) {
            const when = formatShortWhen(
              ev,
              weekend.friStr,
              weekend.satStr,
              weekend.sunStr
            );
            const whenPart = when ? ` (${when})` : "";
            const boldTitle = toFacebookBold((ev.title || "").trim());
            const freeTag = ev.is_free ? " • Gratuit" : "";
            lines.push(
              `• ${ev.commune_name}${whenPart} : ${boldTitle}${freeTag}`
            );
          }
        }
      } else {
        for (const ev of deptEvents) {
          const when = formatShortWhen(
            ev,
            weekend.friStr,
            weekend.satStr,
            weekend.sunStr
          );
          const whenPart = when ? ` (${when})` : "";
          const boldTitle = toFacebookBold((ev.title || "").trim());
          const freeTag = ev.is_free ? " • Gratuit" : "";
          lines.push(
            `• ${ev.commune_name}${whenPart} : ${boldTitle}${freeTag}`
          );
        }
      }
    }

    lines.push("");
    if (postMode === "no-link") {
      lines.push(
        "🔎 Horaires complets, adresses précises, carte interactive et détails : retrouvez tout l’agenda via le lien épinglé en haut de notre page !"
      );
      lines.push(
        "📣 Vous organisez un événement associatif ou communal ? Signalez-le gratuitement sur l’agenda !"
      );
    } else {
      lines.push(
        `🔎 Horaires complets, adresses précises et carte interactive sur notre agenda local : ${siteUrl}`
      );
    }

    const tags = deptCodes.map((c) => getDepartmentMeta(c).hashtag);
    if (!tags.includes("#HautsDeFrance")) tags.push("#HautsDeFrance");
    tags.push("#SortirLocal", "#VieLocale");

    lines.push("");
    lines.push(tags.join(" "));

    return lines.join("\n");
  }, [events, selectedDepartments, selectedIds, weekend, postMode, sectorMap]);

  useEffect(() => {
    setCustomText(generatedPost);
  }, [generatedPost]);

  const handleCopy = async () => {
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(customText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopyError(
        "Copie automatique refusée : sélectionnez le texte dans la zone ci-dessous et faites Ctrl/Cmd + C."
      );
    }
  };

  const selectedVisibleCount = useMemo(
    () => visibleEvents.filter((ev) => selectedIds[String(ev.id)]).length,
    [visibleEvents, selectedIds]
  );

  return (
    <div className="max-w-6xl mx-auto px-4 py-8 space-y-6 text-slate-900">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <Link
            href="/admin"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-700 hover:underline mb-2"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Retour à l&apos;admin
          </Link>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 flex items-center gap-2">
            <Sparkles className="w-6 h-6 text-amber-500" />
            Kit Réseaux — Publications par département
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Cochez les départements à inclure sans les mélanger dans le post
            généré.
          </p>
        </div>

        <div className="flex items-center gap-2 bg-white p-1.5 rounded-xl border border-slate-300 self-start">
          <button
            type="button"
            onClick={() => setTargetRange("this-weekend")}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
              targetRange === "this-weekend"
                ? "bg-sky-700 text-white"
                : "text-slate-700 hover:bg-slate-100"
            }`}
          >
            Ce week-end
          </button>
          <button
            type="button"
            onClick={() => setTargetRange("next-weekend")}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
              targetRange === "next-weekend"
                ? "bg-sky-700 text-white"
                : "text-slate-700 hover:bg-slate-100"
            }`}
          >
            Week-end prochain
          </button>
        </div>
      </div>

      {/* Sélecteur des départements */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <MapPin className="w-4 h-4 text-sky-700" />
            Départements inclus dans le post
          </h2>
          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => setDepartmentsPreset("80-only")}
              className="text-sky-700 hover:underline font-semibold cursor-pointer"
            >
              Somme (80) seul
            </button>
            <span className="text-slate-300">|</span>
            <button
              type="button"
              onClick={() => setDepartmentsPreset("all")}
              className="text-sky-700 hover:underline font-semibold cursor-pointer"
            >
              Tous
            </button>
            <span className="text-slate-300">|</span>
            <button
              type="button"
              onClick={() => setDepartmentsPreset("none")}
              className="text-slate-500 hover:underline cursor-pointer"
            >
              Aucun
            </button>
          </div>
        </div>

        {departmentCounts.length === 0 ? (
          <p className="text-xs text-slate-500">
            Aucun département détecté sur cette période.
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {departmentCounts.map(([deptCode, count]) => {
              const meta = getDepartmentMeta(deptCode);
              const checked = Boolean(selectedDepartments[deptCode]);
              return (
                <button
                  key={deptCode}
                  type="button"
                  onClick={() => toggleDepartment(deptCode)}
                  className={`inline-flex items-center gap-2 px-3 py-2 rounded-xl border text-xs font-bold transition cursor-pointer ${
                    checked
                      ? "bg-sky-50 border-sky-700 text-sky-950"
                      : "bg-slate-50 border-slate-200 text-slate-500 hover:bg-slate-100"
                  }`}
                >
                  {checked ? (
                    <CheckSquare className="w-4 h-4 text-sky-700" />
                  ) : (
                    <Square className="w-4 h-4 text-slate-400" />
                  )}
                  <span>{meta.label}</span>
                  <span className="px-1.5 py-0.5 rounded-full bg-white border border-slate-200 text-[11px] text-slate-700">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Sélecteur de mode Facebook */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <button
          type="button"
          onClick={() => setPostMode("no-link")}
          className={`p-4 rounded-2xl border text-left transition cursor-pointer ${
            postMode === "no-link"
              ? "bg-emerald-50/80 border-emerald-600 ring-1 ring-emerald-600"
              : "bg-white border-slate-200 hover:border-slate-300"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 font-bold text-sm text-slate-900">
              <Link2Off className="w-4 h-4 text-emerald-700" />
              Mode 100 % Valeur — Sans lien (Recommandé)
            </span>
            <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
              0 quota utilisé
            </span>
          </div>
          <p className="text-xs text-slate-600 mt-1.5">
            Publie la sélection séparée par département et renvoie vers votre
            post épinglé.
          </p>
        </button>

        <button
          type="button"
          onClick={() => setPostMode("with-link")}
          className={`p-4 rounded-2xl border text-left transition cursor-pointer ${
            postMode === "with-link"
              ? "bg-amber-50/80 border-amber-500 ring-1 ring-amber-500"
              : "bg-white border-slate-200 hover:border-slate-300"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 font-bold text-sm text-slate-900">
              <Link2 className="w-4 h-4 text-amber-700" />
              Mode Temps Fort — Avec lien direct
            </span>
            <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900">
              Max 2 / mois
            </span>
          </div>
          <p className="text-xs text-slate-600 mt-1.5">
            Intègre l&apos;URL cliquable vers l&apos;agenda complet.
          </p>
        </button>
      </div>

      {copyError && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs font-semibold text-amber-950">
          {copyError}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Colonne gauche : sélection des événements */}
        <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-bold text-base text-slate-900 flex items-center gap-2">
              <Calendar className="w-4 h-4 text-sky-700" />
              Sorties ({selectedVisibleCount}/{visibleEvents.length})
            </h2>
            <div className="flex items-center gap-2 text-xs">
              <button
                type="button"
                onClick={() => selectAllVisible(true)}
                className="text-sky-700 hover:underline font-semibold cursor-pointer"
              >
                Tout
              </button>
              <span className="text-slate-300">|</span>
              <button
                type="button"
                onClick={() => selectAllVisible(false)}
                className="text-slate-500 hover:underline cursor-pointer"
              >
                Aucun
              </button>
            </div>
          </div>

          <p className="text-xs text-slate-500">
            Période :{" "}
            <span className="font-semibold text-slate-700">
              {weekend.labelRange}
            </span>
          </p>

          {loading ? (
            <div className="py-10 text-center text-sm text-slate-400">
              Chargement des événements du week-end...
            </div>
          ) : visibleEvents.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-500">
              Cochez au moins un département avec des événements publiés.
            </div>
          ) : (
            <div className="space-y-2 max-h-[520px] overflow-y-auto pr-1">
              {visibleEvents.map((ev) => {
                const checked = Boolean(selectedIds[String(ev.id)]);
                const dept = detectDepartmentCode(ev);
                return (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => toggleEvent(String(ev.id))}
                    className={`w-full text-left p-3 rounded-xl border transition flex items-start gap-2.5 cursor-pointer ${
                      checked
                        ? "bg-amber-50/40 border-slate-300"
                        : "bg-slate-50/60 border-slate-100 opacity-60"
                    }`}
                  >
                    {checked ? (
                      <CheckSquare className="w-4 h-4 text-sky-700 shrink-0 mt-0.5" />
                    ) : (
                      <Square className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] font-bold uppercase text-sky-700">
                        [{dept}] {ev.commune_name} • {ev.start_date}
                      </div>
                      <div className="text-xs font-semibold text-slate-900 line-clamp-2 mt-0.5">
                        {ev.title}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Colonne droite : aperçu et copie */}
        <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 p-5 flex flex-col space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <h2 className="font-bold text-base text-slate-900">
                Post Facebook prêt à publier
              </h2>
              <p className="text-[11px] text-slate-500">
                Sections générées :{" "}
                {activeDepartmentsInPost.length > 0
                  ? activeDepartmentsInPost
                      .map((d) => getDepartmentMeta(d).label)
                      .join(" + ")
                  : "aucun événement sélectionné"}
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setCustomText(generatedPost)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold text-slate-800 hover:bg-slate-50 transition cursor-pointer"
                title="Régénérer le texte"
              >
                <RefreshCw className="w-3.5 h-3.5" /> Réinitialiser
              </button>

              <button
                type="button"
                onClick={handleCopy}
                className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white shadow-xs transition cursor-pointer ${
                  copied
                    ? "bg-emerald-700"
                    : "bg-amber-600 hover:bg-amber-700"
                }`}
              >
                {copied ? (
                  <>
                    <Check className="w-4 h-4" /> Copié !
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4" /> Copier le post
                  </>
                )}
              </button>
            </div>
          </div>

          <textarea
            value={customText}
            onChange={(e) => setCustomText(e.target.value)}
            rows={18}
            className="w-full flex-1 rounded-xl border border-slate-300 bg-slate-50 p-4 text-sm text-slate-900 font-sans leading-relaxed focus:outline-none focus:border-sky-700 focus:bg-white"
          />

          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>{customText.length} caractères</span>
            <span>
              Astuce : pour une page locale (ex. Somme), gardez un seul
              département coché.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
