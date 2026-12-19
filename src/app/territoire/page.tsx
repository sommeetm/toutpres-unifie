"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ChevronDown, MapPin, Plus, Search, X } from "lucide-react";
import { useLocalisation } from "@/lib/useLocalisation";
import { CATEGORIES } from "./sources.library";
import { fetchServicesByCategory, normalizeText } from "./fetcher";
import { ServiceCard } from "./ServiceCard";
import type { CategoryId, CommuneRef, ServiceItem } from "./types";

const PAGE_SIZE = 12;

interface GeoCommune {
  code: string;
  nom: string;
  codesPostaux?: string[];
  centre?: { coordinates?: [number, number] };
  epci?: { code?: string; nom?: string };
  departement?: { code?: string };
}

function mapGeoCommune(g: GeoCommune): CommuneRef {
  const dept =
    g.departement?.code ||
    (/^(97|98)/.test(g.code) ? g.code.slice(0, 3) : g.code.slice(0, 2));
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
  const [radiusKm, setRadiusKm] = useState(15);
  const [searchQuery, setSearchQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const [services, setServices] = useState<ServiceItem[]>([]);
  const [loading, setLoading] = useState(false);

  // Synchronisation avec la position du bandeau (AppHeader)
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
    fetch(`https://geo.api.gouv.fr/communes?${params.toString()}`)
      .then((r) => (r.ok ? r.json() : []))
      .then((list: GeoCommune[]) => {
        if (!active || !Array.isArray(list) || !list[0]) return;
        const mapped = mapGeoCommune(list[0]);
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

  // Recherche de commune (autocomplétion)
  useEffect(() => {
    const q = communeQuery.trim();
    if (normalizeText(q).length < 2) {
      setCommuneSuggestions([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          fields: "code,nom,codesPostaux,centre,epci,departement",
          limit: "6",
        });
        if (/^\d{4,5}$/.test(q)) params.set("codePostal", q);
        else {
          params.set("nom", q);
          params.set("boost", "population");
        }
        const res = await fetch(
          `https://geo.api.gouv.fr/communes?${params.toString()}`
        );
        if (!res.ok) return;
        const list = (await res.json()) as GeoCommune[];
        setCommuneSuggestions((Array.isArray(list) ? list : []).map(mapGeoCommune));
      } catch {
        // ignorer
      }
    }, 180);
    return () => clearTimeout(timer);
  }, [communeQuery]);

  // Communes membres de l'EPCI (pour prioriser les déchèteries de la communauté de communes)
  useEffect(() => {
    if (!commune?.epciCode) {
      setEpciInseeSet(new Set());
      return;
    }
    let active = true;
    fetch(
      `https://geo.api.gouv.fr/epcis/${encodeURIComponent(commune.epciCode)}/communes?fields=code`
    )
      .then((r) => (r.ok ? r.json() : []))
      .then((rows: { code?: string }[]) => {
        if (!active || !Array.isArray(rows)) return;
        setEpciInseeSet(
          new Set(rows.map((r) => r.code).filter((c): c is string => Boolean(c)))
        );
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [commune?.epciCode]);

  // Chargement des services
  useEffect(() => {
    if (!commune) return;
    let active = true;
    setLoading(true);
    setVisibleCount(PAGE_SIZE);
    fetchServicesByCategory(commune, category, radiusKm, epciInseeSet)
      .then((rows) => {
        if (active) setServices(rows);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [commune, category, radiusKm, epciInseeSet]);

  const filtered = useMemo(() => {
    const q = normalizeText(searchQuery);
    if (!q) return services;
    return services.filter((s) =>
      normalizeText(`${s.nom} ${s.sousType || ""} ${s.adresse} ${s.commune}`).includes(q)
    );
  }, [services, searchQuery]);

  const visible = filtered.slice(0, visibleCount);

  return (
    <div className="bg-sable text-ink font-sans min-h-screen">
      <section className="bg-surface border-b border-line">
        <div className="max-w-6xl mx-auto px-4 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-h1 sm:text-4xl font-extrabold text-ink">
              Les services près de chez vous
            </h1>
            <p className="text-body text-ink-soft mt-1">
              Santé, mairies, déchèteries, France Services, sécurité, poste, tourisme et culture.
            </p>
          </div>
          <Link
            href="/territoire/proposer/"
            className="min-h-10 w-fit inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-amber text-white text-small font-display font-bold hover:brightness-95 transition"
          >
            <Plus className="w-4 h-4" aria-hidden />
            <span>Proposer un service</span>
          </Link>
        </div>
      </section>

      <div className="max-w-6xl mx-auto px-4 py-5 space-y-4">
        <div className="flex items-center justify-between gap-2 rounded-control bg-surface border border-line px-3.5 py-2.5 shadow-card">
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
            className="min-h-9 px-3 rounded-full text-xs font-display font-bold text-primary hover:bg-primary-tint inline-flex items-center gap-1 cursor-pointer"
          >
            <span>Changer</span>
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
          <Search className="w-5 h-5 text-ink-soft absolute left-4 top-1/2 -translate-y-1/2" aria-hidden />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filtrer par nom, métier, adresse..."
            className="h-12 w-full pl-11 pr-4 rounded-full bg-surface border border-line text-body text-ink shadow-card"
          />
        </div>

        <div className="flex flex-wrap gap-2">
          {CATEGORIES.map((cat) => {
            const active = category === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategory(cat.id)}
                className={`min-h-10 px-4 rounded-full text-small font-display font-bold border transition cursor-pointer ${
                  active
                    ? "bg-primary text-white border-primary"
                    : "bg-surface text-ink border-line hover:bg-primary-tint"
                }`}
              >
                {cat.label}
              </button>
            );
          })}
        </div>

        <div className="rounded-card bg-surface border border-line p-4 shadow-card flex items-center justify-between gap-4">
          <label htmlFor="radius-select" className="text-small font-display font-bold">
            Rayon de recherche
          </label>
          <select
            id="radius-select"
            value={radiusKm}
            onChange={(e) => setRadiusKm(Number(e.target.value))}
            className="min-h-10 px-3 rounded-control bg-sable border border-line text-small font-display font-bold"
          >
            {[5, 10, 15, 20, 30].map((km) => (
              <option key={km} value={km}>
                ≤ {km} km
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center justify-between">
          <h2 className="font-display text-h2 text-ink">
            {commune ? `Résultats autour de ${commune.nom}` : "Résultats"}
          </h2>
          <span className="text-small font-display font-bold text-ink-soft">
            {loading ? "Chargement…" : `${filtered.length} résultat(s)`}
          </span>
        </div>

        {loading ? (
          <div className="rounded-card bg-surface border border-line p-6 text-body text-ink-soft">
            Recherche des services publics…
          </div>
        ) : visible.length === 0 ? (
          <div className="rounded-card bg-surface border border-line p-6 text-center text-body text-ink-soft">
            Aucun service trouvé dans ce périmètre.
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {visible.map((srv) => (
                <ServiceCard key={srv.id} srv={srv} />
              ))}
            </div>
            {filtered.length > visibleCount && (
              <div className="flex justify-center pt-2">
                <button
                  type="button"
                  onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
                  className="min-h-11 px-6 rounded-full bg-surface border border-line text-small font-display font-bold hover:bg-primary-tint cursor-pointer"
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
