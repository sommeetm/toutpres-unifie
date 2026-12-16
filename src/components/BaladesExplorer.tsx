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
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useLocalisation } from "@/lib/useLocalisation";
import VignetteSatellite from "@/components/VignetteSatellite";
import type { LieuOuBalade, ModePratique, TypeEntite } from "@/types/balade";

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

const ProposerLieuModal = dynamic(
  () => import("@/components/BaladeModals").then((m) => m.ProposerLieuModal),
  { ssr: false }
);

const DEPT_LABELS: Record<string, string> = {
  "80": "Somme",
  "60": "Oise",
  "02": "Aisne",
};

function inferDeptFromCommune(commune = ""): string {
  const m = commune.match(/\((02|60|80)\d{3}\)/);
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

const RAYONS_OPTIONS = [10, 25, 50, 0] as const;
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
  const [query, setQuery] = useState("");
  const [deptFiltre, setDeptFiltre] = useState<string>("tous");
  const [typeFiltre, setTypeFiltre] = useState<"tous" | TypeEntite>("tous");
  const [modeFiltre, setModeFiltre] = useState<"tous" | ModePratique>("tous");
  const [categorieFiltre, setCategorieFiltre] = useState<string>("toutes");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailItem, setDetailItem] = useState<LieuOuBalade | null>(null);
  const [openSuggest, setOpenSuggest] = useState(false);
  const [rayonKm, setRayonKm] = useState<number>(25);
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
        "id, titre, type, categorie, commune, lat, lon, distance_km, description"
      )
      .eq("statut", "publie")
      .then(({ data }) => {
        if (!Array.isArray(data)) return;
        setCommunityItems(
          data.map((row) => {
            const isBaladeRow = row.type === "balade";
            const dept = inferDeptFromCommune(row.commune);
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
              ...(row.description ? { description: row.description } : {}),
              source: "Contribution locale",
            };
          })
        );
      });
  }, []);

  const allItems = useMemo(() => {
    return [...communityItems, ...initialItems].map((it) => ({
      ...it,
      departement: it.departement || inferDeptFromCommune(it.commune),
    }));
  }, [communityItems, initialItems]);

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

  const availableDepts = useMemo(() => {
    const countsByDept = new Map<string, number>();
    for (const it of allItems) {
      if (!it.departement) continue;
      countsByDept.set(
        it.departement,
        (countsByDept.get(it.departement) || 0) + 1
      );
    }
    const ordered = ["80", "60", "02"];
    const extras = Array.from(countsByDept.keys()).filter(
      (d) => !ordered.includes(d)
    );
    return [...ordered, ...extras]
      .filter((d) => (countsByDept.get(d) || 0) > 0)
      .map((code) => ({
        code,
        label: DEPT_LABELS[code] || `Département ${code}`,
        count: countsByDept.get(code) || 0,
      }));
  }, [allItems]);

  const deptScopedItems = useMemo(() => {
    if (deptFiltre === "tous") return allItems;
    return allItems.filter((it) => it.departement === deptFiltre);
  }, [allItems, deptFiltre]);

  const counts = useMemo(() => {
    let balades = 0;
    let patrimoine = 0;
    let pedestre = 0;
    let velo = 0;
    let eau = 0;

    for (const item of deptScopedItems) {
      if (item.type === "balade") balades += 1;
      else patrimoine += 1;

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
        if (categorieFiltre !== "toutes" && item.categorie !== categorieFiltre)
          return false;
        if (
          hasCoords &&
          rayonKm > 0 &&
          "distanceFromUserKm" in item &&
          typeof item.distanceFromUserKm === "number"
        ) {
          if (item.distanceFromUserKm > rayonKm) return false;
        }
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
    categorieFiltre,
    activeLocation,
    rayonKm,
  ]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [
    query,
    deptFiltre,
    typeFiltre,
    modeFiltre,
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

  const displayedItems = enrichedItems.slice(0, visibleCount);
  const hasCoords =
    activeLocation.fromCoords &&
    typeof activeLocation.lat === "number" &&
    typeof activeLocation.lon === "number";

  return (
    <div className="space-y-6">
      <section className="rounded-card bg-surface p-4 shadow-card sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row">
          <label className="relative flex-1">
            <span className="sr-only">
              Rechercher une balade, un lieu ou une commune
            </span>
            <Search
              size={20}
              aria-hidden
              className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-ink-soft"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Rechercher un sentier, un site UNESCO, une commune (80, 60, 02)..."
              className="min-h-12 w-full rounded-control border border-line bg-sable pl-11 pr-4 text-body text-ink placeholder:text-ink-soft focus:border-primary focus:outline-none"
            />
          </label>
        </div>

        {activeLocation.hasLocation ? (
          <div className="mt-3 flex flex-col justify-between gap-2.5 rounded-control bg-primary-tint px-3.5 py-2.5 text-small text-primary sm:flex-row sm:items-center">
            <span className="flex items-center gap-2 font-semibold">
              <CheckCircle2 size={16} aria-hidden className="flex-none" />
              <span>
                Localisation du bandeau active :{" "}
                <strong className="font-extrabold">{activeLocation.label}</strong>
              </span>
            </span>

            {hasCoords && (
              <div className="flex flex-wrap items-center gap-1.5">
                {RAYONS_OPTIONS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRayonKm(r)}
                    className={`rounded-[12px] px-2.5 py-1 text-xs font-bold cursor-pointer ${
                      rayonKm === r
                        ? "bg-primary text-white"
                        : "bg-surface text-primary hover:bg-white"
                    }`}
                  >
                    {r === 0 ? "Tout le territoire" : `≤ ${r} km`}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div
            role="status"
            className="mt-3 flex flex-col justify-between gap-2.5 rounded-control border border-amber/40 bg-amber-tint px-4 py-3 text-small text-ink sm:flex-row sm:items-center"
          >
            <div className="flex items-start gap-2.5">
              <MapPin
                size={18}
                aria-hidden
                className="mt-0.5 flex-none text-amber-ink"
              />
              <p className="leading-snug">
                Aucune position ou commune n&apos;est définie :{" "}
                <strong>géolocalisez-vous</strong> ou{" "}
                <strong>saisissez une commune depuis le bandeau du haut</strong>{" "}
                pour trier et filtrer les balades et sites autour de vous.
              </p>
            </div>
            <button
              type="button"
              onClick={scrollToTopHeader}
              className="min-h-10 shrink-0 self-start rounded-control bg-surface px-3 py-1.5 text-xs font-bold text-ink ring-1 ring-line hover:bg-white cursor-pointer sm:self-center"
            >
              Aller au bandeau du haut
            </button>
          </div>
        )}

        {/* Filtre par département */}
        {availableDepts.length > 1 && (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setDeptFiltre("tous");
                setCategorieFiltre("toutes");
              }}
              className={`min-h-10 rounded-full px-3.5 text-small font-bold transition cursor-pointer ${
                deptFiltre === "tous"
                  ? "bg-ink text-white"
                  : "bg-sable text-ink border border-line hover:bg-line/40"
              }`}
            >
              Tous départements ({allItems.length})
            </button>
            {availableDepts.map((d) => (
              <button
                key={d.code}
                type="button"
                onClick={() => {
                  setDeptFiltre(d.code);
                  setCategorieFiltre("toutes");
                }}
                className={`min-h-10 rounded-full px-3.5 text-small font-bold transition cursor-pointer ${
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

        {/* Onglets Balades vs Patrimoine */}
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              setTypeFiltre("tous");
              setCategorieFiltre("toutes");
            }}
            className={`min-h-11 rounded-control px-4 text-small font-bold cursor-pointer ${
              typeFiltre === "tous"
                ? "bg-primary text-white"
                : "bg-sable text-ink hover:bg-line/50"
            }`}
          >
            Tout ({counts.total})
          </button>
          <button
            type="button"
            onClick={() => {
              setTypeFiltre("balade");
              setCategorieFiltre("toutes");
            }}
            className={`flex min-h-11 items-center gap-1.5 rounded-control px-4 text-small font-bold cursor-pointer ${
              typeFiltre === "balade"
                ? "bg-territoire text-white"
                : "bg-territoire-tint text-territoire"
            }`}
          >
            <Compass size={16} aria-hidden />
            Balades &amp; nature ({counts.balades})
          </button>
          <button
            type="button"
            onClick={() => {
              setTypeFiltre("patrimoine");
              setCategorieFiltre("toutes");
              if (modeFiltre === "eau") setModeFiltre("tous");
            }}
            className={`flex min-h-11 items-center gap-1.5 rounded-control px-4 text-small font-bold cursor-pointer ${
              typeFiltre === "patrimoine"
                ? "bg-balades text-white"
                : "bg-balades-tint text-balades"
            }`}
          >
            <Landmark size={16} aria-hidden />
            Patrimoine &amp; sites ({counts.patrimoine})
          </button>
        </div>

        {/* Filtre par pratique */}
        <div className="mt-2.5 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() =>
              setModeFiltre(modeFiltre === "pedestre" ? "tous" : "pedestre")
            }
            aria-pressed={modeFiltre === "pedestre"}
            className={`flex min-h-10 items-center gap-1.5 rounded-full px-3.5 text-small font-bold transition cursor-pointer ${
              modeFiltre === "pedestre"
                ? "bg-primary text-white"
                : "bg-sable text-ink border border-line hover:bg-primary-tint"
            }`}
          >
            <Footprints size={15} aria-hidden />
            À pied ({counts.pedestre})
          </button>
          <button
            type="button"
            onClick={() =>
              setModeFiltre(modeFiltre === "velo" ? "tous" : "velo")
            }
            aria-pressed={modeFiltre === "velo"}
            className={`flex min-h-10 items-center gap-1.5 rounded-full px-3.5 text-small font-bold transition cursor-pointer ${
              modeFiltre === "velo"
                ? "bg-amber text-ink"
                : "bg-sable text-ink border border-line hover:bg-amber-tint"
            }`}
          >
            <Bike size={15} aria-hidden />
            À vélo ({counts.velo})
          </button>
          {counts.eau > 0 && (
            <button
              type="button"
              onClick={() =>
                setModeFiltre(modeFiltre === "eau" ? "tous" : "eau")
              }
              aria-pressed={modeFiltre === "eau"}
              className={`flex min-h-10 items-center gap-1.5 rounded-full px-3.5 text-small font-bold transition cursor-pointer ${
                modeFiltre === "eau"
                  ? "bg-[#0E7490] text-white"
                  : "bg-sable text-ink border border-line hover:bg-[#E6F4F8]"
              }`}
            >
              <Waves size={15} aria-hidden />
              Sur l&apos;eau ({counts.eau})
            </button>
          )}
        </div>

        {/* Filtre par catégorie */}
        <div className="mt-3 flex flex-wrap gap-2">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategorieFiltre(cat)}
              className={`rounded-[14px] px-3 py-1.5 text-small font-semibold cursor-pointer ${
                categorieFiltre === cat
                  ? "bg-amber-tint text-amber-ink ring-1 ring-amber"
                  : "bg-sable text-ink-soft hover:text-ink"
              }`}
            >
              {cat === "toutes" ? "Toutes catégories" : cat}
            </button>
          ))}
        </div>
      </section>

      {/* Bandeau actions */}
      <section className="flex flex-col justify-between gap-3 rounded-card border border-line bg-surface p-4 shadow-card sm:flex-row sm:items-center">
        <div className="text-small text-ink-soft">
          <span className="font-bold text-ink">
            {enrichedItems.length} lieu{enrichedItems.length > 1 ? "x" : ""}{" "}
            &amp; itinéraire{enrichedItems.length > 1 ? "s" : ""}
          </span>
          {hasCoords && rayonKm > 0 ? ` dans un rayon de ${rayonKm} km` : ""} •
          Mis à jour le {new Date(misAJourLe).toLocaleDateString("fr-FR")}
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() =>
              mapSectionRef.current?.scrollIntoView({ behavior: "smooth" })
            }
            className="flex min-h-11 items-center gap-1.5 rounded-control bg-primary-tint px-3.5 text-small font-bold text-primary cursor-pointer"
          >
            <MapIcon size={16} aria-hidden />
            Voir la carte
          </button>
          <button
            type="button"
            onClick={() => setOpenSuggest(true)}
            className="flex min-h-11 items-center gap-1.5 rounded-control bg-balades-tint px-3.5 text-small font-bold text-balades cursor-pointer"
          >
            <PlusCircle size={16} aria-hidden />
            Faire connaître un lieu
          </button>
          <Link
            href="/agenda"
            className="flex min-h-11 items-center gap-1.5 rounded-control bg-agenda-tint px-3.5 text-small font-bold text-agenda"
          >
            <CalendarDays size={16} aria-hidden />
            Sorties datées
          </Link>
        </div>
      </section>

      {/* Liste des fiches */}
      {displayedItems.length === 0 ? (
        <section className="rounded-card bg-surface p-6 text-center shadow-card">
          <p className="font-display text-card font-extrabold text-ink">
            Aucun lieu trouvé dans ce périmètre
          </p>
          <p className="mt-1 text-small text-ink-soft">
            Essayez d&apos;élargir le rayon de recherche ou de réinitialiser les
            filtres.
          </p>
          {hasCoords && rayonKm > 0 && (
            <button
              type="button"
              onClick={() => setRayonKm(0)}
              className="mt-4 min-h-11 rounded-control bg-primary px-4 text-small font-bold text-white cursor-pointer"
            >
              Afficher sur tout le territoire
            </button>
          )}
        </section>
      ) : (
        <section className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {displayedItems.map((item) => {
              const isBalade = item.type === "balade";
              const routeUrl = `https://www.google.com/maps/dir/?api=1&destination=${item.lat},${item.lon}`;
              const isSelected = item.id === selectedId;
              const showImage = Boolean(item.image && !brokenImages[item.id]);
              const useSatellite =
                !brokenSatellite[item.id] && (isBalade || !showImage);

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
                        <PratiqueBadge item={item} />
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

      {/* Carte interactive */}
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
      <ProposerLieuModal
        open={openSuggest}
        onClose={() => setOpenSuggest(false)}
      />
    </div>
  );
}
