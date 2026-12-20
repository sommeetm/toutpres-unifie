"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ChevronDown, LayoutGrid, MapPin, Plus, Search, X } from "lucide-react";
import territoryConfig from "../../../config/territoire.config.json";
import { useLocalisation } from "@/lib/useLocalisation";
import { CATEGORIES } from "./sources.library";
import { getTerritoryServices, normalizeText } from "./fetcher";
import { CategoryIcon, ServiceCard } from "./ServiceCard";
import type { CategoryId, CommuneRef, ServiceItem } from "./types";

const PAGE_SIZE = territoryConfig.limits.pageSize;

const DISTANCE_OPTIONS: { value: number | null; label: string; shortLabel: string }[] =
  territoryConfig.limits.distanceOptionsKm.map((v) => ({
    value: v,
    label: v === null ? "Tous" : `≤ ${v} km`,
    shortLabel: v === null ? "Tous" : `${v} km`,
  }));

const focusClass =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

interface GeoCommune {
  code: string;
  nom: string;
  codesPostaux?: string[];
  centre?: { coordinates?: [number, number] };
  epci?: { code?: string; nom?: string };
  departement?: { code?: string };
}

function mapGeo(g: GeoCommune): CommuneRef {
  const overseasRe = new RegExp(`^(${territoryConfig.departments.overseasPrefixes.join("|")})`);
  const dept =
    g.departement?.code ||
    (overseasRe.test(g.code) ? g.code.slice(0, 3) : g.code.slice(0, 2));
  return {
    insee: g.code,
    nom: g.nom,
    codePostal: g.codesPostaux?.[0] || "",
    departementCode: dept,
    epciCode: g.epci?.code,
    epciNom: g.epci?.nom,
    lon: g.centre?.coordinates?.[0] ?? 0,
    lat: g.centre?.coordinates?.[1] ?? 0,
  };
}

export default function TerritoirePage() {
  const { localisation } = useLocalisation();

  const [commune, setCommune] = useState<CommuneRef | null>(null);
  const [epciInseeSet, setEpciInseeSet] = useState<Set<string>>(new Set());
  const [pickerOpen, setPickerOpen] = useState(false);
  const [communeQuery, setCommuneQuery] = useState("");
  const [communeSuggestions, setCommuneSuggestions] = useState<CommuneRef[]>([]);

  const [category, setCategory] = useState<"ALL" | CategoryId>("ALL");
  const [maxDistanceKm, setMaxDistanceKm] = useState<number | null>(
    territoryConfig.limits.defaultRadiusKm
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const [services, setServices] = useState<ServiceItem[]>([]);
  const [fromSnapshot, setFromSnapshot] = useState(true);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const name = localisation?.commune?.trim();
    if (!name) return;
    let active = true;
    const params = new URLSearchParams({
      nom: name.replace(/\(\s*\d{5}\s*\)/g, "").trim(),
      fields: "code,nom,codesPostaux,centre,epci,departement",
      boost: "population",
      limit: "1",
    });
    fetch(`${territoryConfig.endpoints.geoApiBase}/communes?${params.toString()}`)
      .then((r) => (r.ok ? r.json() : []))
      .then((list: GeoCommune[]) => {
        if (!active || !Array.isArray(list) || !list[0]) return;
        const mapped = mapGeo(list[0]);
        if (
          typeof localisation?.lat === "number" &&
          typeof localisation?.lon === "number" &&
          localisation.lat !== 0
        ) {
          mapped.lat = localisation.lat;
          mapped.lon = localisation.lon;
        }
        setCommune(mapped);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [localisation]);

  useEffect(() => {
    const q = communeQuery.trim();
    if (normalizeText(q).length < 2) {
      setCommuneSuggestions([]);
      return;
    }
    const cpRe = new RegExp(territoryConfig.departments.postalCodePattern);
    const timer = setTimeout(async () => {
      const params = new URLSearchParams({
        fields: "code,nom,codesPostaux,centre,epci,departement",
        limit: String(territoryConfig.limits.communeAutocompleteLimit),
      });
      if (cpRe.test(q)) params.set("codePostal", q);
      else {
        params.set("nom", q);
        params.set("boost", "population");
      }
      try {
        const res = await fetch(`${territoryConfig.endpoints.geoApiBase}/communes?${params.toString()}`);
        if (!res.ok) return;
        const list = (await res.json()) as GeoCommune[];
        setCommuneSuggestions((Array.isArray(list) ? list : []).map(mapGeo));
      } catch {
        // ignorer
      }
    }, territoryConfig.limits.communeAutocompleteDebounceMs);
    return () => clearTimeout(timer);
  }, [communeQuery]);

  useEffect(() => {
    if (!commune?.epciCode) {
      setEpciInseeSet(new Set());
      return;
    }
    let active = true;
    fetch(
      `${territoryConfig.endpoints.geoApiBase}/epcis/${encodeURIComponent(commune.epciCode)}/communes?fields=code`
    )
      .then((r) => (r.ok ? r.json() : []))
      .then((rows: { code?: string }[]) => {
        if (!active || !Array.isArray(rows)) return;
        setEpciInseeSet(new Set(rows.map((r) => r.code).filter((c): c is string => Boolean(c))));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [commune?.epciCode]);

  useEffect(() => {
    if (!commune) return;
    let active = true;
    setLoading(true);
    setVisibleCount(PAGE_SIZE);
    getTerritoryServices(commune, category, maxDistanceKm, epciInseeSet)
      .then(({ items, fromSnapshot: snap }) => {
        if (!active) return;
        setServices(items);
        setFromSnapshot(snap);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [commune, category, maxDistanceKm, epciInseeSet]);

  const filtered = useMemo(() => {
    const q = normalizeText(searchQuery);
    if (!q) return services;
    return services.filter((s) =>
      normalizeText(`${s.nom} ${s.sousType || ""} ${s.adresse} ${s.commune}`).includes(q)
    );
  }, [services, searchQuery]);

  const activeIdx = Math.max(
    0,
    DISTANCE_OPTIONS.findIndex((o) => o.value === maxDistanceKm)
  );
  const activeOpt = DISTANCE_OPTIONS[activeIdx] ?? DISTANCE_OPTIONS[0];
  const distancePct =
    DISTANCE_OPTIONS.length > 1 ? (activeIdx / (DISTANCE_OPTIONS.length - 1)) * 100 : 0;

  return (
    <div className="bg-sable text-ink font-sans min-h-screen">
      <section className="bg-surface border-b border-line">
        <div className="max-w-6xl mx-auto px-4 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-h1 sm:text-4xl font-extrabold text-ink">
              Les services près de chez vous
            </h1>
            <p className="text-body text-ink-soft mt-1">
              Mairies, santé, services, démarches… retrouvez tous les services du quotidien.
            </p>
          </div>
          <Link
            href={territoryConfig.paths.proposeRoute}
            className={`min-h-10 w-fit inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-amber text-white text-small font-display font-bold hover:brightness-95 transition ${focusClass}`}
          >
            <Plus className="w-4 h-4" aria-hidden />
            <span>Proposer votre service</span>
          </Link>
        </div>
      </section>

      <div className="max-w-6xl mx-auto px-4 py-5 space-y-5">
        <div className="flex items-center justify-between gap-2 rounded-control bg-surface border border-line px-3.5 py-2 shadow-card">
          <div className="flex items-center gap-2 min-w-0">
            <MapPin className="w-4 h-4 text-territoire shrink-0" aria-hidden />
            <span className="text-small font-display font-bold text-ink truncate">
              {commune
                ? `${commune.nom}${commune.codePostal ? ` (${commune.codePostal})` : ""}`
                : "Position du bandeau"}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setPickerOpen((v) => !v)}
            className={`min-h-9 px-3 rounded-full text-xs font-display font-bold text-primary hover:bg-primary-tint inline-flex items-center gap-1 cursor-pointer ${focusClass}`}
          >
            <span>{commune ? "Autre commune" : "Choisir"}</span>
            <ChevronDown
              className={`w-3.5 h-3.5 transition-transform ${pickerOpen ? "rotate-180" : ""}`}
              aria-hidden
            />
          </button>
        </div>

        {pickerOpen && (
          <div className="rounded-card bg-surface border border-line p-3.5 shadow-card space-y-2">
            <div className="relative">
              <Search className="w-4 h-4 text-ink-soft absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden />
              <input
                type="text"
                value={communeQuery}
                onChange={(e) => setCommuneQuery(e.target.value)}
                placeholder="Commune ou code postal..."
                className="min-h-11 w-full pl-10 pr-9 rounded-control bg-sable border border-line text-small text-ink"
              />
              {communeQuery && (
                <button
                  type="button"
                  onClick={() => setCommuneQuery("")}
                  aria-label="Effacer"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-ink-soft"
                >
                  <X className="w-4 h-4" aria-hidden />
                </button>
              )}
            </div>
            {communeSuggestions.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {communeSuggestions.map((c) => (
                  <button
                    key={c.insee}
                    type="button"
                    onClick={() => {
                      setCommune(c);
                      setCommuneQuery("");
                      setCommuneSuggestions([]);
                      setPickerOpen(false);
                    }}
                    className="min-h-9 px-3 rounded-control bg-sable hover:bg-primary-tint border border-line text-xs font-display font-bold cursor-pointer"
                  >
                    {c.nom} ({c.codePostal})
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="relative">
          <Search className="w-5 h-5 text-ink-soft absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Rechercher un service, métier (kiné, mairie, médiathèque...)"
            className="h-12 w-full pl-11 pr-4 rounded-full bg-surface border border-line text-body text-ink shadow-card"
          />
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-h2 text-ink">Catégories</h2>
            {(category !== "ALL" || searchQuery || maxDistanceKm !== null) && (
              <button
                type="button"
                onClick={() => {
                  setCategory("ALL");
                  setSearchQuery("");
                  setMaxDistanceKm(null);
                }}
                className="min-h-9 px-3 text-small font-display font-bold text-primary hover:underline cursor-pointer"
              >
                Tout afficher
              </button>
            )}
          </div>

          <div className="grid grid-cols-4 gap-2.5">
            {CATEGORIES.map((cat) => {
              const active = category === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setCategory(cat.id)}
                  aria-pressed={active}
                  className={`flex flex-col items-center text-center gap-1 p-1 rounded-control transition cursor-pointer ${focusClass}`}
                >
                  <span
                    className={`w-12 h-12 sm:w-14 sm:h-14 rounded-[18px] ${cat.bg} ${cat.text} flex items-center justify-center transition ${
                      active ? "ring-2 ring-primary" : ""
                    }`}
                  >
                    {cat.id === "ALL" ? (
                      <LayoutGrid className="w-5 h-5 sm:w-6 sm:h-6" aria-hidden />
                    ) : (
                      <CategoryIcon id={cat.id} className="w-5 h-5 sm:w-6 sm:h-6" />
                    )}
                  </span>
                  <span className="text-[12px] sm:text-[13px] leading-tight font-display font-bold text-ink">
                    {cat.label}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {commune && (
          <div className="rounded-card bg-surface border border-line p-4 sm:p-5 shadow-card space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <label htmlFor="territoire-radius-range" className="font-display text-small font-bold text-ink">
                Rayon autour de {commune.nom}
              </label>
              <span className="px-3 py-1 rounded-full bg-territoire text-white text-small font-display font-extrabold shadow-xs">
                {activeOpt.label}
              </span>
            </div>

            <div className="pt-1 pb-0.5">
              <input
                id="territoire-radius-range"
                type="range"
                min={0}
                max={DISTANCE_OPTIONS.length - 1}
                step={1}
                value={activeIdx}
                onChange={(e) => {
                  const next = DISTANCE_OPTIONS[Number(e.target.value)];
                  if (next) setMaxDistanceKm(next.value);
                }}
                aria-valuetext={activeOpt.label}
                style={{
                  background: `linear-gradient(to right, var(--color-territoire, #0f766e) 0%, var(--color-territoire, #0f766e) ${distancePct}%, var(--color-line, #e2ddd2) ${distancePct}%, var(--color-line, #e2ddd2) 100%)`,
                }}
                className={`w-full h-2.5 rounded-full appearance-none cursor-pointer accent-territoire ${focusClass}`}
              />
              <div className="flex items-center justify-between text-[11px] font-display font-bold text-ink-soft mt-1.5 px-0.5">
                {DISTANCE_OPTIONS.map((opt, idx) => (
                  <button
                    key={String(opt.value ?? "all")}
                    type="button"
                    onClick={() => setMaxDistanceKm(opt.value)}
                    className={`cursor-pointer transition hover:text-territoire ${
                      idx === activeIdx ? "text-territoire font-extrabold" : ""
                    }`}
                  >
                    {opt.shortLabel}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="font-display text-h2 text-ink">
            {commune ? `Services rattachés à ${commune.nom}` : "Services"}
          </h2>
          <span className="text-small font-display font-bold text-ink-soft">
            {loading
              ? "Chargement…"
              : `${filtered.length} ${filtered.length > 1 ? "résultats" : "résultat"}${
                  !fromSnapshot ? " · repli direct" : ""
                }`}
          </span>
        </div>

        {loading ? (
          <div className="rounded-card bg-surface border border-line p-6 text-body text-ink-soft">
            Chargement des services…
          </div>
        ) : filtered.length === 0 ? (
          <div className="rounded-card bg-sable border border-line p-6 text-center text-body text-ink-soft">
            Aucun service trouvé dans ce périmètre.
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filtered.slice(0, visibleCount).map((srv) => (
                <ServiceCard key={srv.id} srv={srv} />
              ))}
            </div>
            {filtered.length > visibleCount && (
              <div className="flex justify-center pt-2">
                <button
                  type="button"
                  onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
                  className="min-h-12 px-6 py-3 rounded-full bg-surface hover:bg-primary-tint border border-line text-small font-display font-bold text-ink shadow-card cursor-pointer"
                >
                  Afficher plus ({filtered.length - visibleCount} restants)
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
