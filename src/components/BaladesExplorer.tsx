"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Compass,
  Landmark,
  MapPin,
  Navigation,
  Search,
  CalendarDays,
  PlusCircle,
  Info,
  Map as MapIcon,
  CheckCircle2,
  Bike,
  Footprints,
  Waves,
  Trees,
  Castle,
  Route,
  SlidersHorizontal,
  ChevronDown,
  RotateCcw,
  Accessibility,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useLocalisation } from "@/lib/useLocalisation";
import VignetteSatellite from "@/components/VignetteSatellite";
import type {
  AccessibilitePmr,
  LieuOuBalade,
  ModePratique,
  TypeEntite,
} from "@/types/balade";

const CarteBalades = dynamic(() => import("@/components/CarteBalades"), {
  ssr: false,
  loading: () => (
    <div className="flex h-[340px] w-full items-center justify-center rounded-card border border-line bg-surface text-small text-ink-soft shadow-card sm:h-[420px]">
      Chargement de la carte...
    </div>
  ),
});

const FicheDetailModal = dynamic(
  () => import("@/components/BaladeModals").then((m) => m.FicheDetailModal),
  { ssr: false }
);

const HDF_DEPTS = ["80", "60", "02", "59", "62"] as const;
type HdfDeptCode = (typeof HDF_DEPTS)[number];

const DEPT_LABELS: Record<HdfDeptCode, string> = {
  "80": "Somme",
  "60": "Oise",
  "02": "Aisne",
  "59": "Nord",
  "62": "Pas-de-Calais",
};

function isHdfDept(code: string): code is HdfDeptCode {
  return (HDF_DEPTS as readonly string[]).includes(code);
}

function inferDeptFromCommune(commune = ""): string {
  const m = commune.match(/\((02|59|60|62|80)\d{3}\)/);
  return m ? m[1] : "";
}

function capFirst(str = ""): string {
  const s = str.trim();
  if (!s) return "";
  return s.charAt(0).toLocaleUpperCase("fr") + s.slice(1);
}

function normalizeText(str = ""): string {
  return str
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function normalizePmrValue(raw: unknown): AccessibilitePmr | undefined {
  if (raw === "yes" || raw === "limited" || raw === "no") return raw;
  return undefined;
}

function mapProposalCategory(category?: string | null): {
  type: TypeEntite;
  categorie: string;
  pratique: LieuOuBalade["pratique"];
  modes: ModePratique[];
} {
  const c = (category || "").toLowerCase();
  if (c === "velo") {
    return {
      type: "balade",
      categorie: "Itinéraire vélo",
      pratique: "velo",
      modes: ["velo"],
    };
  }
  if (c === "patrimoine") {
    return {
      type: "patrimoine",
      categorie: "Patrimoine & mémoire",
      pratique: "mixte",
      modes: ["pedestre", "velo"],
    };
  }
  if (c === "nature") {
    return {
      type: "balade",
      categorie: "Site naturel",
      pratique: "pedestre",
      modes: ["pedestre"],
    };
  }
  return {
    type: "balade",
    categorie: "Randonnée pédestre",
    pratique: "pedestre",
    modes: ["pedestre"],
  };
}

function getEffectiveModes(item: LieuOuBalade): ModePratique[] {
  if (item.type === "patrimoine") {
    return ["pedestre", "velo"];
  }

  const cat = (item.categorie || "").toLowerCase();
  if (
    item.pratique === "autre" ||
    cat.includes("nautique") ||
    cat.includes("sur l'eau") ||
    cat.includes("canoë") ||
    cat.includes("canoe") ||
    cat.includes("kayak") ||
    cat.includes("aviron") ||
    cat.includes("voile")
  ) {
    return ["eau"];
  }

  if (Array.isArray(item.modes) && item.modes.length > 0) {
    const normalized = item.modes.filter(
      (m): m is ModePratique => m === "pedestre" || m === "velo" || m === "eau"
    );
    if (normalized.length > 0) {
      return normalized;
    }
  }
  if (item.pratique === "mixte") return ["pedestre", "velo"];
  if (item.pratique === "velo") return ["velo"];

  if (
    cat.includes("vélo") ||
    cat.includes("velo") ||
    cat.includes("vtt") ||
    cat.includes("voie verte") ||
    cat.includes("véloroute") ||
    cat.includes("veloroute")
  ) {
    return ["velo"];
  }

  return ["pedestre"];
}

function PratiqueBadge({ item }: { item: LieuOuBalade }) {
  const modes = getEffectiveModes(item);
  const hasWalk = modes.includes("pedestre");
  const hasBike = modes.includes("velo");
  const hasWater = modes.includes("eau");

  if (hasWater && !hasWalk && !hasBike) {
    return (
      <span className="inline-flex items-center gap-1 rounded-[12px] bg-[#E6F4F8] px-2.5 py-1 text-[11px] font-bold text-[#0E7490]">
        <Waves size={12} aria-hidden />
        Sur l&apos;eau
      </span>
    );
  }

  if (hasWalk && hasBike) {
    return (
      <span className="inline-flex items-center gap-1 rounded-[12px] bg-primary-tint px-2.5 py-1 text-[11px] font-bold text-primary">
        <Footprints size={12} aria-hidden />
        <Bike size={12} aria-hidden />
        À pied &amp; vélo
      </span>
    );
  }

  if (hasBike) {
    return (
      <span className="inline-flex items-center gap-1 rounded-[12px] bg-amber-tint px-2.5 py-1 text-[11px] font-bold text-amber-ink">
        <Bike size={12} aria-hidden />
        À vélo
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1 rounded-[12px] bg-sable px-2.5 py-1 text-[11px] font-bold text-ink">
      <Footprints size={12} aria-hidden />
      À pied
    </span>
  );
}

function PmrBadge({ item }: { item: LieuOuBalade }) {
  if (item.pmr !== "yes" && item.pmr !== "limited") return null;
  const isFull = item.pmr === "yes";
  const label = isFull ? "PMR" : "PMR partiel";
  const title = item.pmrNote
    ? `${isFull ? "Accessible PMR" : "Accès PMR partiel"} — ${item.pmrNote}`
    : isFull
    ? "Aménagement ou accès PMR signalé"
    : "Accès PMR partiel ou sous conditions";

  return (
    <span
      title={title}
      aria-label={title}
      className={`inline-flex items-center gap-1 rounded-[12px] px-2 py-0.5 text-[11px] font-bold ${
        isFull
          ? "bg-meteo-tint text-meteo"
          : "bg-sable text-ink-soft ring-1 ring-line"
      }`}
    >
      <Accessibility size={12} aria-hidden />
      {label}
    </span>
  );
}

function distanceHaversineKm(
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

function FallbackCover({ item }: { item: LieuOuBalade }) {
  const cat = item.categorie.toLowerCase();
  const isBalade = item.type === "balade";

  let IconComponent = isBalade ? Compass : Landmark;
  let gradientClass = isBalade
    ? "from-[#0B6B5D]/15 via-[#0B6B5D]/8 to-[#E8F3F0]"
    : "from-[#6B4E9B]/15 via-[#6B4E9B]/8 to-[#F1ECF8]";
  let accentClass = isBalade ? "text-[#0B6B5D]" : "text-[#6B4E9B]";

  if (
    cat.includes("vélo") ||
    cat.includes("velo") ||
    cat.includes("vtt") ||
    cat.includes("voie verte")
  ) {
    IconComponent = Bike;
  } else if (
    cat.includes("nautique") ||
    cat.includes("sur l'eau") ||
    cat.includes("canoë") ||
    cat.includes("canoe") ||
    cat.includes("kayak")
  ) {
    IconComponent = Waves;
    gradientClass = "from-[#0E7490]/15 via-[#0E7490]/8 to-[#E6F4F8]";
    accentClass = "text-[#0E7490]";
  } else if (
    cat.includes("naturel") ||
    cat.includes("réserve") ||
    cat.includes("marais") ||
    cat.includes("jardin")
  ) {
    IconComponent = Trees;
    gradientClass = "from-[#15803D]/15 via-[#15803D]/8 to-[#EAF6EE]";
    accentClass = "text-[#15803D]";
  } else if (
    cat.includes("château") ||
    cat.includes("abbaye") ||
    cat.includes("église") ||
    cat.includes("édifice")
  ) {
    IconComponent = Castle;
  }

  return (
    <div
      className={`relative flex aspect-[16/9] w-full flex-col justify-between overflow-hidden bg-gradient-to-br ${gradientClass} p-4`}
    >
      <div className="flex items-center justify-between">
        <span
          className={`inline-flex items-center gap-1.5 text-xs font-bold ${accentClass}`}
        >
          <IconComponent size={16} aria-hidden />
          {item.commune}
        </span>
        {item.gpx && (
          <span className="inline-flex items-center gap-1 rounded-full bg-white/80 px-2 py-0.5 text-[11px] font-bold text-[#0B6B5D]">
            <Route size={12} aria-hidden />
            Tracé GPX
          </span>
        )}
      </div>
      <div className="flex items-end justify-between">
        <span className="line-clamp-1 font-display text-xs font-extrabold uppercase tracking-wide text-ink/55">
          {item.categorie}
        </span>
        <IconComponent
          size={40}
          aria-hidden
          className={`${accentClass} opacity-20`}
        />
      </div>
    </div>
  );
}

const DISTANCE_OPTIONS = [
  { value: 5, label: "≤ 5 km", shortLabel: "5" },
  { value: 10, label: "≤ 10 km", shortLabel: "10" },
  { value: 15, label: "≤ 15 km", shortLabel: "15" },
  { value: 20, label: "≤ 20 km", shortLabel: "20" },
  { value: 25, label: "≤ 25 km", shortLabel: "25" },
  { value: 30, label: "≤ 30 km", shortLabel: "30" },
] as const;

const DEFAULT_RAYON_KM = 20;
const MAX_RAYON_KM = 30;
const PAGE_SIZE = 24;

export default function BaladesExplorer({
  initialItems,
  misAJourLe,
}: {
  initialItems: LieuOuBalade[];
  misAJourLe: string;
}) {
  const { localisation } = useLocalisation();
  const [communityItems, setCommunityItems] = useState<LieuOuBalade[]>([]);
  const [approvedProposals, setApprovedProposals] = useState<LieuOuBalade[]>([]);
  const [query, setQuery] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [deptFiltre, setDeptFiltre] = useState<string>("tous");
  const [typeFiltre, setTypeFiltre] = useState<"tous" | TypeEntite>("tous");
  const [modeFiltre, setModeFiltre] = useState<"tous" | ModePratique>("tous");
  const [pmrOnly, setPmrOnly] = useState<boolean>(false);
  const [categorieFiltre, setCategorieFiltre] = useState<string>("toutes");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailItem, setDetailItem] = useState<LieuOuBalade | null>(null);
  const [rayonKm, setRayonKm] = useState<number>(DEFAULT_RAYON_KM);
  const [visibleCount, setVisibleCount] = useState<number>(PAGE_SIZE);
  const [brokenImages, setBrokenImages] = useState<Record<string, true>>({});
  const [brokenSatellite, setBrokenSatellite] = useState<Record<string, true>>(
    {}
  );
  const mapSectionRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!supabase) return;

    supabase
      .from("balades_patrimoine_somme")
      .select(
        "id, titre, type, categorie, commune, lat, lon, distance_km, description, pmr, pmr_note"
      )
      .eq("statut", "publie")
      .then(({ data }) => {
        if (!Array.isArray(data)) return;
        setCommunityItems(
          data.map((row) => {
            const isBaladeRow = row.type === "balade";
            const dept = inferDeptFromCommune(row.commune);
            const pmr = normalizePmrValue(row.pmr);
            return {
              id: `sb-${row.id}`,
              titre: capFirst(row.titre),
              type: (isBaladeRow ? "balade" : "patrimoine") as TypeEntite,
              categorie: row.categorie,
              pratique: isBaladeRow ? "pedestre" : "mixte",
              modes: isBaladeRow ? ["pedestre"] : ["pedestre", "velo"],
              commune: row.commune,
              ...(dept ? { departement: dept } : {}),
              lat: row.lat,
              lon: row.lon,
              ...(typeof row.distance_km === "number"
                ? { distanceKm: row.distance_km }
                : {}),
              ...(pmr ? { pmr } : {}),
              ...(typeof row.pmr_note === "string" && row.pmr_note.trim()
                ? { pmrNote: row.pmr_note.trim() }
                : {}),
              ...(row.description ? { description: row.description } : {}),
              source: "Contribution locale",
            };
          })
        );
      });

    supabase
      .from("balade_proposals")
      .select(
        "id, title, category, commune_name, departement_code, latitude, longitude, distance_km, pmr, pmr_note, description, gpx_url, official_url"
      )
      .eq("status", "approved")
      .then(({ data }) => {
        if (!Array.isArray(data)) return;
        const mapped: LieuOuBalade[] = [];
        for (const row of data) {
          if (
            typeof row.latitude !== "number" ||
            typeof row.longitude !== "number" ||
            !Number.isFinite(row.latitude) ||
            !Number.isFinite(row.longitude)
          ) {
            continue;
          }
          const meta = mapProposalCategory(row.category);
          const dept =
            row.departement_code || inferDeptFromCommune(row.commune_name);
          const pmr = normalizePmrValue(row.pmr);
          mapped.push({
            id: `prop-${row.id}`,
            titre: capFirst(row.title),
            type: meta.type,
            categorie: meta.categorie,
            pratique: meta.pratique,
            modes: meta.modes,
            commune: row.commune_name,
            ...(dept ? { departement: dept } : {}),
            lat: row.latitude,
            lon: row.longitude,
            ...(typeof row.distance_km === "number"
              ? { distanceKm: row.distance_km }
              : {}),
            ...(pmr ? { pmr } : {}),
            ...(typeof row.pmr_note === "string" && row.pmr_note.trim()
              ? { pmrNote: row.pmr_note.trim() }
              : {}),
            ...(row.description ? { description: row.description } : {}),
            ...(row.gpx_url ? { gpx: row.gpx_url } : {}),
            ...(row.official_url ? { url: row.official_url } : {}),
            source: "Proposition validée",
          });
        }
        setApprovedProposals(mapped);
      });
  }, []);

  const allItems = useMemo(() => {
    const merged = [...approvedProposals, ...communityItems, ...initialItems];
    const seen = new Set<string>();
    const deduped: LieuOuBalade[] = [];

    for (const it of merged) {
      const key = `${normalizeText(it.titre)}|${normalizeText(
        (it.commune || "").replace(/\(\s*\d{5}\s*\)/g, "")
      )}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push({
        ...it,
        departement: it.departement || inferDeptFromCommune(it.commune),
      });
    }

    return deduped;
  }, [approvedProposals, communityItems, initialItems]);

  const activeLocation = useMemo(() => {
    const rawCommune = (localisation?.commune || "").trim();
    const cleanCommune = rawCommune.replace(/\(\s*\d{5}\s*\)/g, "").trim();
    const normCommune = normalizeText(cleanCommune);

    const hasDirectCoords =
      typeof localisation?.lat === "number" &&
      typeof localisation?.lon === "number" &&
      Number.isFinite(localisation.lat) &&
      Number.isFinite(localisation.lon);

    if (hasDirectCoords) {
      return {
        hasLocation: true,
        lat: localisation.lat as number,
        lon: localisation.lon as number,
        label: rawCommune || "Position active",
        normCommune,
        fromCoords: true,
      };
    }

    if (normCommune) {
      const matching = allItems.filter((it) => {
        const itemCommune = normalizeText(
          (it.commune || "").replace(/\(\s*\d{5}\s*\)/g, "")
        );
        return (
          itemCommune === normCommune || itemCommune.includes(normCommune)
        );
      });

      if (matching.length > 0) {
        const avgLat =
          matching.reduce((acc, it) => acc + it.lat, 0) / matching.length;
        const avgLon =
          matching.reduce((acc, it) => acc + it.lon, 0) / matching.length;
        return {
          hasLocation: true,
          lat: avgLat,
          lon: avgLon,
          label: rawCommune,
          normCommune,
          fromCoords: true,
        };
      }

      return {
        hasLocation: true,
        lat: null,
        lon: null,
        label: rawCommune,
        normCommune,
        fromCoords: false,
      };
    }

    return {
      hasLocation: false,
      lat: null,
      lon: null,
      label: "",
      normCommune: "",
      fromCoords: false,
    };
  }, [localisation, allItems]);

  // 1. On filtre d'abord par le rayon actif (si position active)
  const radiusScopedItems = useMemo(() => {
    const hasCoords =
      activeLocation.fromCoords &&
      typeof activeLocation.lat === "number" &&
      typeof activeLocation.lon === "number";

    if (!hasCoords) return allItems;

    return allItems.filter((it) => {
      const dist = distanceHaversineKm(
        activeLocation.lat as number,
        activeLocation.lon as number,
        it.lat,
        it.lon
      );
      return dist <= rayonKm;
    });
  }, [allItems, activeLocation, rayonKm]);

  // 2. Les départements proposés et leurs compteurs reflètent UNIQUEMENT le rayon actif
  const availableDepts = useMemo(() => {
    const countsByDept = new Map<string, number>();
    for (const it of radiusScopedItems) {
      const dept = it.departement || inferDeptFromCommune(it.commune);
      if (!dept || !isHdfDept(dept)) continue;
      countsByDept.set(dept, (countsByDept.get(dept) || 0) + 1);
    }

    return HDF_DEPTS.map((code) => ({
      code,
      label: DEPT_LABELS[code],
      count: countsByDept.get(code) || 0,
    })).filter((d) => d.count > 0);
  }, [radiusScopedItems]);

  // 3. Si le département sélectionné n'existe plus dans le nouveau rayon, on repasse sur "tous"
  useEffect(() => {
    if (
      deptFiltre !== "tous" &&
      !availableDepts.some((d) => d.code === deptFiltre)
    ) {
      setDeptFiltre("tous");
    }
  }, [availableDepts, deptFiltre]);

  // 4. deptScopedItems part désormais de radiusScopedItems (et non plus de allItems)
  const deptScopedItems = useMemo(() => {
    if (deptFiltre === "tous") return radiusScopedItems;
    return radiusScopedItems.filter(
      (it) => (it.departement || inferDeptFromCommune(it.commune)) === deptFiltre
    );
  }, [radiusScopedItems, deptFiltre]);

  const counts = useMemo(() => {
    let balades = 0;
    let patrimoine = 0;
    let pedestre = 0;
    let velo = 0;
    let eau = 0;
    let pmr = 0;

    for (const item of deptScopedItems) {
      if (item.type === "balade") balades += 1;
      else patrimoine += 1;

      if (item.pmr === "yes" || item.pmr === "limited") pmr += 1;

      if (typeFiltre !== "tous" && item.type !== typeFiltre) continue;

      const modes = getEffectiveModes(item);
      if (modes.includes("pedestre")) pedestre += 1;
      if (modes.includes("velo")) velo += 1;
      if (modes.includes("eau")) eau += 1;
    }

    return {
      total: deptScopedItems.length,
      balades,
      patrimoine,
      pedestre,
      velo,
      eau,
      pmr,
    };
  }, [deptScopedItems, typeFiltre]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const item of deptScopedItems) {
      if (typeFiltre === "tous" || item.type === typeFiltre) {
        set.add(item.categorie);
      }
    }
    return [
      "toutes",
      ...Array.from(set).sort((a, b) => a.localeCompare(b, "fr")),
    ];
  }, [deptScopedItems, typeFiltre]);

  const activeFiltersCount = useMemo(() => {
    return [
      deptFiltre !== "tous",
      typeFiltre !== "tous",
      modeFiltre !== "tous",
      pmrOnly,
      categorieFiltre !== "toutes",
    ].filter(Boolean).length;
  }, [deptFiltre, typeFiltre, modeFiltre, pmrOnly, categorieFiltre]);

  const enrichedItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    const hasCoords =
      activeLocation.fromCoords &&
      typeof activeLocation.lat === "number" &&
      typeof activeLocation.lon === "number";

    const list = deptScopedItems
      .map((item) => {
        const titre = capFirst(item.titre);
        if (!hasCoords) return { ...item, titre };
        const dist = Number(
          distanceHaversineKm(
            activeLocation.lat as number,
            activeLocation.lon as number,
            item.lat,
            item.lon
          ).toFixed(1)
        );
        return { ...item, titre, distanceFromUserKm: dist };
      })
      .filter((item) => {
        if (typeFiltre !== "tous" && item.type !== typeFiltre) return false;
        if (modeFiltre !== "tous") {
          const modes = getEffectiveModes(item);
          if (!modes.includes(modeFiltre)) return false;
        }
        if (pmrOnly && item.pmr !== "yes" && item.pmr !== "limited") {
          return false;
        }
        if (categorieFiltre !== "toutes" && item.categorie !== categorieFiltre)
          return false;
        if (!q) return true;
        return (
          item.titre.toLowerCase().includes(q) ||
          item.commune.toLowerCase().includes(q) ||
          item.categorie.toLowerCase().includes(q) ||
          (item.description && item.description.toLowerCase().includes(q))
        );
      });

    if (hasCoords) {
      return [...list].sort(
        (a, b) =>
          (("distanceFromUserKm" in a ? a.distanceFromUserKm : 999) ?? 999) -
          (("distanceFromUserKm" in b ? b.distanceFromUserKm : 999) ?? 999)
      );
    }

    if (activeLocation.normCommune) {
      const target = activeLocation.normCommune;
      return [...list].sort((a, b) => {
        const aMatch = normalizeText(a.commune).includes(target) ? 0 : 1;
        const bMatch = normalizeText(b.commune).includes(target) ? 0 : 1;
        return aMatch - bMatch;
      });
    }

    return list;
  }, [
    deptScopedItems,
    query,
    typeFiltre,
    modeFiltre,
    pmrOnly,
    categorieFiltre,
    activeLocation,
  ]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [
    query,
    deptFiltre,
    typeFiltre,
    modeFiltre,
    pmrOnly,
    categorieFiltre,
    activeLocation,
    rayonKm,
  ]);

  const handleSelectFromMap = (id: string) => {
    setSelectedId(id);
    const found =
      enrichedItems.find((it) => it.id === id) ||
      allItems.find((it) => it.id === id);
    if (found) setDetailItem(found);
  };

  const handleFocusOnMap = (id: string) => {
    setSelectedId(id);
    mapSectionRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  const scrollToTopHeader = () => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const resetFilters = () => {
    setQuery("");
    setDeptFiltre("tous");
    setTypeFiltre("tous");
    setModeFiltre("tous");
    setPmrOnly(false);
    setCategorieFiltre("toutes");
    setRayonKm(DEFAULT_RAYON_KM);
  };

  const displayedItems = enrichedItems.slice(0, visibleCount);
  const hasCoords =
    activeLocation.fromCoords &&
    typeof activeLocation.lat === "number" &&
    typeof activeLocation.lon === "number";

  const activeDistanceIdx = Math.max(
    0,
    DISTANCE_OPTIONS.findIndex((opt) => opt.value === rayonKm)
  );
  const activeDistanceOption =
    DISTANCE_OPTIONS[activeDistanceIdx] ?? DISTANCE_OPTIONS[0];
  const distancePct =
    DISTANCE_OPTIONS.length > 1
      ? (activeDistanceIdx / (DISTANCE_OPTIONS.length - 1)) * 100
      : 0;

  return (
    <div className="space-y-4">
      <section className="rounded-card border border-line bg-surface p-3.5 shadow-card sm:p-4">
        <label className="relative block w-full">
          <span className="sr-only">
            Rechercher un lieu, un parc, un zoo, une balade ou une commune
          </span>
          <Search
            size={18}
            aria-hidden
            className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-soft"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Rechercher un lieu, parc, zoo, balade, ville..."
            className="min-h-11 w-full rounded-full border border-line bg-sable pl-10 pr-4 text-small text-ink placeholder:text-ink-soft focus:border-primary focus:outline-none"
          />
        </label>

        {activeLocation.hasLocation ? (
          <div className="mt-2.5 space-y-2.5 rounded-control bg-primary-tint px-3.5 py-3 text-xs sm:text-small text-primary">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="balades-radius-range"
                className="flex items-center gap-1.5 font-display font-bold"
              >
                <CheckCircle2 size={15} aria-hidden className="flex-none" />
                <span>
                  Rayon autour de{" "}
                  <strong className="font-extrabold">
                    {activeLocation.label}
                  </strong>
                </span>
              </label>

              {hasCoords && (
                <span className="rounded-full bg-primary px-3 py-1 font-display text-xs font-extrabold text-white shadow-xs">
                  {activeDistanceOption.label}
                </span>
              )}
            </div>

            {hasCoords && (
              <div className="pt-0.5">
                <input
                  id="balades-radius-range"
                  type="range"
                  min={0}
                  max={DISTANCE_OPTIONS.length - 1}
                  step={1}
                  value={activeDistanceIdx}
                  onChange={(e) => {
                    const idx = Number(e.target.value);
                    const next = DISTANCE_OPTIONS[idx];
                    if (next) setRayonKm(next.value);
                  }}
                  aria-valuetext={activeDistanceOption.label}
                  style={{
                    background: `linear-gradient(to right, var(--color-primary, #0f766e) 0%, var(--color-primary, #0f766e) ${distancePct}%, var(--color-line, #cbd5e1) ${distancePct}%, var(--color-line, #cbd5e1) 100%)`,
                  }}
                  className="h-2.5 w-full cursor-pointer appearance-none rounded-full accent-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                />
                <div className="mt-1.5 flex items-center justify-between px-0.5 font-display text-[11px] font-bold text-primary/75">
                  {DISTANCE_OPTIONS.map((opt, idx) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setRayonKm(opt.value)}
                      className={`min-w-6 cursor-pointer text-center transition hover:text-primary ${
                        idx === activeDistanceIdx
                          ? "font-extrabold text-primary"
                          : ""
                      }`}
                    >
                      {opt.shortLabel}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div
            role="status"
            className="mt-2.5 flex flex-col justify-between gap-2 rounded-control border border-amber/40 bg-amber-tint px-3.5 py-2 text-xs sm:text-small text-ink sm:flex-row sm:items-center"
          >
            <div className="flex items-center gap-2">
              <MapPin
                size={16}
                aria-hidden
                className="flex-none text-amber-ink"
              />
              <p className="leading-snug">
                Aucune commune active : utilisez le bandeau du haut pour trier
                par proximité.
              </p>
            </div>
            <button
              type="button"
              onClick={scrollToTopHeader}
              className="min-h-9 shrink-0 self-start rounded-control bg-surface px-2.5 py-1 text-xs font-bold text-ink ring-1 ring-line hover:bg-white cursor-pointer sm:self-center"
            >
              Haut de page
            </button>
          </div>
        )}

        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            aria-pressed={typeFiltre === "tous"}
            onClick={() => {
              setTypeFiltre("tous");
              setCategorieFiltre("toutes");
            }}
            className={`min-h-9 rounded-full px-3 text-xs font-bold transition cursor-pointer ${
              typeFiltre === "tous"
                ? "bg-primary text-white shadow-xs ring-2 ring-primary/20"
                : "border border-line bg-sable text-ink-soft hover:bg-line/50 hover:text-ink"
            }`}
          >
            Tout ({counts.total})
          </button>
          <button
            type="button"
            aria-pressed={typeFiltre === "balade"}
            onClick={() => {
              setTypeFiltre("balade");
              setCategorieFiltre("toutes");
            }}
            className={`flex min-h-9 items-center gap-1 rounded-full px-3 text-xs font-bold transition cursor-pointer ${
              typeFiltre === "balade"
                ? "bg-territoire text-white shadow-xs ring-2 ring-territoire/25"
                : "border border-line bg-sable text-ink-soft hover:bg-line/50 hover:text-ink"
            }`}
          >
            <Compass size={14} aria-hidden />
            Balades ({counts.balades})
          </button>
          <button
            type="button"
            aria-pressed={typeFiltre === "patrimoine"}
            onClick={() => {
              setTypeFiltre("patrimoine");
              setCategorieFiltre("toutes");
              if (modeFiltre === "eau") setModeFiltre("tous");
            }}
            className={`flex min-h-9 items-center gap-1 rounded-full px-3 text-xs font-bold transition cursor-pointer ${
              typeFiltre === "patrimoine"
                ? "bg-balades text-white shadow-xs ring-2 ring-balades/25"
                : "border border-line bg-sable text-ink-soft hover:bg-line/50 hover:text-ink"
            }`}
          >
            <Landmark size={14} aria-hidden />
            Patrimoine ({counts.patrimoine})
          </button>

          <button
            type="button"
            onClick={() => setFiltersOpen((prev) => !prev)}
            aria-expanded={filtersOpen}
            className={`ml-auto inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-xs font-display font-bold transition cursor-pointer ${
              filtersOpen || activeFiltersCount > 0
                ? "border-primary bg-primary text-white"
                : "border-primary/40 bg-primary-tint text-primary hover:bg-primary/15"
            }`}
          >
            <SlidersHorizontal size={14} aria-hidden />
            <span>{filtersOpen ? "Moins de filtres" : "Plus de filtres"}</span>
            {activeFiltersCount > 0 && (
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-white px-1 text-[10px] font-extrabold text-primary">
                {activeFiltersCount}
              </span>
            )}
            <ChevronDown
              size={14}
              aria-hidden
              className={`transition-transform duration-200 ${
                filtersOpen ? "rotate-180" : ""
              }`}
            />
          </button>
        </div>

        {filtersOpen && (
          <div className="mt-3 space-y-2.5 border-t border-line pt-3">
            {availableDepts.length > 1 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setDeptFiltre("tous");
                    setCategorieFiltre("toutes");
                  }}
                  className={`min-h-9 rounded-full px-3 text-xs font-bold transition cursor-pointer ${
                    deptFiltre === "tous"
                      ? "bg-ink text-white"
                      : "bg-sable text-ink border border-line hover:bg-line/40"
                  }`}
                >
                  Tous dépts ({radiusScopedItems.length})
                </button>
                {availableDepts.map((d) => (
                  <button
                    key={d.code}
                    type="button"
                    onClick={() => {
                      setDeptFiltre(d.code);
                      setCategorieFiltre("toutes");
                    }}
                    className={`min-h-9 rounded-full px-3 text-xs font-bold transition cursor-pointer ${
                      deptFiltre === d.code
                        ? "bg-primary text-white"
                        : "bg-sable text-ink border border-line hover:bg-primary-tint"
                    }`}
                  >
                    {d.label} ({d.count})
                  </button>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  setModeFiltre(modeFiltre === "pedestre" ? "tous" : "pedestre")
                }
                aria-pressed={modeFiltre === "pedestre"}
                className={`flex min-h-9 items-center gap-1 rounded-full px-3 text-xs font-bold transition cursor-pointer ${
                  modeFiltre === "pedestre"
                    ? "bg-primary text-white"
                    : "bg-sable text-ink border border-line hover:bg-primary-tint"
                }`}
              >
                <Footprints size={13} aria-hidden />
                À pied ({counts.pedestre})
              </button>
              <button
                type="button"
                onClick={() =>
                  setModeFiltre(modeFiltre === "velo" ? "tous" : "velo")
                }
                aria-pressed={modeFiltre === "velo"}
                className={`flex min-h-9 items-center gap-1 rounded-full px-3 text-xs font-bold transition cursor-pointer ${
                  modeFiltre === "velo"
                    ? "bg-amber text-ink"
                    : "bg-sable text-ink border border-line hover:bg-amber-tint"
                }`}
              >
                <Bike size={13} aria-hidden />
                À vélo ({counts.velo})
              </button>
              {counts.eau > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setModeFiltre(modeFiltre === "eau" ? "tous" : "eau")
                  }
                  aria-pressed={modeFiltre === "eau"}
                  className={`flex min-h-9 items-center gap-1 rounded-full px-3 text-xs font-bold transition cursor-pointer ${
                    modeFiltre === "eau"
                      ? "bg-[#0E7490] text-white"
                      : "bg-sable text-ink border border-line hover:bg-[#E6F4F8]"
                  }`}
                >
                  <Waves size={13} aria-hidden />
                  Sur l&apos;eau ({counts.eau})
                </button>
              )}

              {counts.pmr > 0 && (
                <button
                  type="button"
                  onClick={() => setPmrOnly((prev) => !prev)}
                  aria-pressed={pmrOnly}
                  className={`flex min-h-9 items-center gap-1 rounded-full px-3 text-xs font-bold transition cursor-pointer ${
                    pmrOnly
                      ? "bg-meteo text-white"
                      : "bg-meteo-tint text-meteo border border-meteo/25 hover:brightness-95"
                  }`}
                >
                  <Accessibility size={13} aria-hidden />
                  PMR ({counts.pmr})
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategorieFiltre(cat)}
                  className={`rounded-[12px] px-2.5 py-1 text-xs font-semibold cursor-pointer ${
                    categorieFiltre === cat
                      ? "bg-amber-tint text-amber-ink ring-1 ring-amber"
                      : "bg-sable text-ink-soft hover:text-ink"
                  }`}
                >
                  {cat === "toutes" ? "Toutes catégories" : cat}
                </button>
              ))}
            </div>

            {(activeFiltersCount > 0 || query.trim().length > 0) && (
              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={resetFilters}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-control px-2.5 text-xs font-bold text-primary hover:bg-primary-tint cursor-pointer"
                >
                  <RotateCcw size={13} aria-hidden />
                  Réinitialiser les filtres
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      <section className="flex flex-col justify-between gap-2.5 rounded-card border border-line bg-surface px-4 py-3 shadow-card sm:flex-row sm:items-center">
        <div className="text-xs sm:text-small text-ink-soft">
          <span className="font-bold text-ink">
            {enrichedItems.length} lieu{enrichedItems.length > 1 ? "x" : ""}{" "}
            &amp; itinéraire{enrichedItems.length > 1 ? "s" : ""}
          </span>
          {hasCoords ? ` (≤ ${rayonKm} km)` : ""} •{" "}
          {new Date(misAJourLe).toLocaleDateString("fr-FR")}
        </div>

        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() =>
              mapSectionRef.current?.scrollIntoView({ behavior: "smooth" })
            }
            className="flex min-h-9 items-center gap-1.5 rounded-control bg-primary-tint px-3 text-xs font-bold text-primary cursor-pointer"
          >
            <MapIcon size={14} aria-hidden />
            Carte
          </button>
          <Link
            href="/balades/proposer/"
            className="flex min-h-9 items-center gap-1.5 rounded-control bg-balades-tint px-3 text-xs font-bold text-balades"
          >
            <PlusCircle size={14} aria-hidden />
            Proposer
          </Link>
          <Link
            href="/sortir/"
            className="flex min-h-9 items-center gap-1.5 rounded-control bg-agenda-tint px-3 text-xs font-bold text-agenda"
          >
            <CalendarDays size={14} aria-hidden />
            Sorties datées
          </Link>
        </div>
      </section>

      {displayedItems.length === 0 ? (
        <section className="rounded-card bg-surface p-6 text-center shadow-card">
          <p className="font-display text-card font-extrabold text-ink">
            Aucun lieu trouvé dans ce périmètre
          </p>
          <p className="mt-1 text-small text-ink-soft">
            Essayez d&apos;élargir le rayon de recherche ou de réinitialiser les
            filtres.
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {hasCoords && rayonKm < MAX_RAYON_KM && (
              <button
                type="button"
                onClick={() => setRayonKm(MAX_RAYON_KM)}
                className="min-h-10 rounded-control bg-primary px-4 text-small font-bold text-white cursor-pointer"
              >
                Élargir à {MAX_RAYON_KM} km
              </button>
            )}
            <button
              type="button"
              onClick={resetFilters}
              className="min-h-10 rounded-control border border-line bg-sable px-4 text-small font-bold text-ink cursor-pointer"
            >
              Réinitialiser
            </button>
          </div>
        </section>
      ) : (
        <section className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {displayedItems.map((item) => {
              const isBalade = item.type === "balade";
              const routeUrl = `https://www.google.com/maps/dir/?api=1&destination=${item.lat},${item.lon}`;
              const isSelected = item.id === selectedId;
              const isSvgFallback = Boolean(
                item.image && item.image.endsWith(".svg")
              );
              const showImage = Boolean(
                item.image && !isSvgFallback && !brokenImages[item.id]
              );
              const isRoute = Boolean(item.gpx);
              const useSatellite = !brokenSatellite[item.id] && isRoute;

              return (
                <article
                  key={item.id}
                  onClick={() => {
                    setSelectedId(item.id);
                    setDetailItem(item);
                  }}
                  className={`flex cursor-pointer flex-col justify-between overflow-hidden rounded-card bg-surface shadow-card transition ${
                    isSelected
                      ? "ring-2 ring-primary"
                      : "hover:translate-y-[-1px]"
                  }`}
                >
                  <div>
                    {useSatellite ? (
                      <div
                        onError={() =>
                          setBrokenSatellite((prev) => ({
                            ...prev,
                            [item.id]: true,
                          }))
                        }
                      >
                        <VignetteSatellite
                          item={item}
                          className="aspect-[16/9] w-full"
                        />
                      </div>
                    ) : showImage ? (
                      <div className="relative aspect-[16/9] w-full overflow-hidden bg-sable">
                        <img
                          src={item.image}
                          alt={capFirst(item.titre)}
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          onError={() =>
                            setBrokenImages((prev) => ({
                              ...prev,
                              [item.id]: true,
                            }))
                          }
                          className="h-full w-full object-cover"
                        />
                        {item.gpx && (
                          <span className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-full bg-white/90 px-2.5 py-0.5 text-[11px] font-bold text-[#0B6B5D] shadow-sm">
                            <Route size={12} aria-hidden />
                            Tracé GPX
                          </span>
                        )}
                      </div>
                    ) : (
                      <FallbackCover item={item} />
                    )}

                    <div className="p-4 pb-0">
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`rounded-[14px] px-3 py-1 text-xs font-bold ${
                            isBalade
                              ? "bg-territoire-tint text-territoire"
                              : "bg-balades-tint text-balades"
                          }`}
                        >
                          {item.categorie}
                        </span>
                        {typeof item.distanceKm === "number" && (
                          <span className="rounded-[14px] bg-primary-tint px-2.5 py-1 font-display text-xs font-extrabold text-primary">
                            {item.distanceKm.toString().replace(".", ",")} km
                          </span>
                        )}
                      </div>

                      <h2 className="mt-3 font-display text-card font-extrabold text-ink">
                        {capFirst(item.titre)}
                      </h2>
                      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                        <p className="flex items-center gap-1.5 text-small font-medium text-ink-soft">
                          <MapPin
                            size={16}
                            aria-hidden
                            className="flex-none text-primary"
                          />
                          {item.commune}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <PmrBadge item={item} />
                          <PratiqueBadge item={item} />
                        </div>
                      </div>

                      {item.description && (
                        <p className="mt-2 line-clamp-3 text-small text-ink-soft">
                          {item.description}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="p-4 pt-3">
                    <div className="flex items-center justify-between gap-2 border-t border-line pt-3">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedId(item.id);
                            setDetailItem(item);
                          }}
                          className="flex min-h-10 items-center gap-1.5 rounded-control bg-sable px-3 text-small font-bold text-ink hover:bg-line/50 cursor-pointer"
                        >
                          <Info size={15} aria-hidden />
                          Détails
                        </button>
                        {item.gpx && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleFocusOnMap(item.id);
                            }}
                            title="Afficher le tracé sur la carte"
                            className="flex min-h-10 items-center gap-1 rounded-control bg-territoire-tint px-2.5 text-xs font-bold text-territoire hover:opacity-90 cursor-pointer"
                          >
                            <Route size={14} aria-hidden />
                            Tracé
                          </button>
                        )}
                      </div>

                      <a
                        href={routeUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="flex min-h-10 items-center gap-1.5 rounded-control bg-primary px-3.5 text-small font-bold text-white"
                      >
                        <Navigation size={15} aria-hidden />
                        Y aller
                      </a>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          {visibleCount < enrichedItems.length && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                onClick={() => setVisibleCount((prev) => prev + PAGE_SIZE)}
                className="min-h-11 rounded-control bg-surface px-5 text-small font-bold text-primary shadow-card ring-1 ring-line hover:bg-primary-tint cursor-pointer"
              >
                Afficher plus de résultats (
                {enrichedItems.length - visibleCount} restants)
              </button>
            </div>
          )}
        </section>
      )}

      <section
        ref={mapSectionRef}
        aria-label="Carte des lieux"
        className="scroll-mt-6"
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-h2 font-extrabold text-ink">
            Carte des lieux &amp; parcours
          </h2>
          {selectedId && (
            <button
              type="button"
              onClick={() => setSelectedId(null)}
              className="text-small font-bold text-primary underline cursor-pointer"
            >
              Réinitialiser le zoom carte
            </button>
          )}
        </div>
        <CarteBalades
          items={enrichedItems}
          selectedId={selectedId}
          onSelect={handleSelectFromMap}
        />
      </section>

      <FicheDetailModal
        item={detailItem}
        allItems={allItems}
        onClose={() => setDetailItem(null)}
        onShowTrace={(id) => {
          setDetailItem(null);
          handleFocusOnMap(id);
        }}
        onSelectPlace={(place) => {
          setSelectedId(place.id);
          setDetailItem(place);
        }}
      />
    </div>
  );
}
