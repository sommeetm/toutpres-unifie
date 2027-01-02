"use client";

import { useEffect, useRef, useState } from "react";
import { LocateFixed, MapPin, Navigation, X } from "lucide-react";

export interface DepartPoint {
  label: string;
  lat: number;
  lon: number;
  commune?: string;
  codePostal?: string;
  source: "commune" | "adresse" | "gps" | "geoloc";
}

interface AdresseFeature {
  geometry: {
    coordinates: [number, number]; // [lon, lat]
  };
  properties: {
    label: string;
    name?: string;
    city?: string;
    postcode?: string;
    type?: string; // "municipality" | "housenumber" | "street" | "locality"
  };
}

/**
 * Détecte si l'utilisateur a saisi ou collé une paire de coordonnées GPS
 * (ex: "49.7541, 2.5186" ou "49.7541 2.5186").
 */
function parseGpsInput(raw: string): { lat: number; lon: number } | null {
  const cleaned = raw.trim().replace(/\s+/g, " ");
  const match = cleaned.match(
    /^(-?\d{1,2}(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:[.,]\d+)?)$/
  );
  if (!match) return null;

  const lat = Number(match[1].replace(",", "."));
  const lon = Number(match[2].replace(",", "."));

  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  ) {
    return null;
  }

  return { lat, lon };
}

export function PointDeDepartPicker({
  value,
  onChange,
  placeholder = "Commune, adresse ou coordonnées GPS...",
}: {
  value: DepartPoint | null;
  onChange: (point: DepartPoint | null) => void;
  placeholder?: string;
}) {
  const [query, setQuery] = useState(value?.label ?? "");
  const [suggestions, setSuggestions] = useState<DepartPoint[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [geoLoading, setGeoLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Synchronise le champ si la valeur change depuis l'extérieur
  useEffect(() => {
    if (value?.label) {
      setQuery(value.label);
    }
  }, [value?.label]);

  // Ferme la liste au clic en dehors
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Recherche semi-automatique (GPS direct ou API Adresse)
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2 || (value && trimmed === value.label)) {
      setSuggestions([]);
      return;
    }

    const gps = parseGpsInput(trimmed);
    const controller = new AbortController();

    const timer = setTimeout(async () => {
      setLoading(true);
      setError(null);

      try {
        if (gps) {
          // Géocodage inverse pour enrichir l'affichage des coordonnées
          const res = await fetch(
            `https://api-adresse.data.gouv.fr/reverse/?lon=${encodeURIComponent(
              gps.lon
            )}&lat=${encodeURIComponent(gps.lat)}`,
            { signal: controller.signal }
          );
          let label = `${gps.lat.toFixed(5)}, ${gps.lon.toFixed(5)}`;
          let commune: string | undefined;
          let codePostal: string | undefined;

          if (res.ok) {
            const json = await res.json();
            const first = json?.features?.[0] as AdresseFeature | undefined;
            if (first?.properties?.label) {
              label = `${first.properties.label} (${gps.lat.toFixed(4)}, ${gps.lon.toFixed(4)})`;
              commune = first.properties.city;
              codePostal = first.properties.postcode;
            }
          }

          setSuggestions([
            {
              label,
              lat: gps.lat,
              lon: gps.lon,
              commune,
              codePostal,
              source: "gps",
            },
          ]);
          setOpen(true);
          return;
        }

        const res = await fetch(
          `https://api-adresse.data.gouv.fr/search/?q=${encodeURIComponent(
            trimmed
          )}&limit=6&autocomplete=1`,
          { signal: controller.signal }
        );
        if (!res.ok) return;

        const json = await res.json();
        const features: AdresseFeature[] = Array.isArray(json?.features)
          ? json.features
          : [];

        const mapped: DepartPoint[] = features.map((f) => {
          const [lon, lat] = f.geometry.coordinates;
          const isCommune = f.properties.type === "municipality";
          return {
            label: f.properties.label,
            lat,
            lon,
            commune: f.properties.city || f.properties.name,
            codePostal: f.properties.postcode,
            source: isCommune ? "commune" : "adresse",
          };
        });

        setSuggestions(mapped);
        setOpen(mapped.length > 0);
      } catch {
        // Annulation ou erreur réseau ponctuelle
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 220);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, value]);

  function handleSelect(point: DepartPoint) {
    setQuery(point.label);
    setOpen(false);
    setSuggestions([]);
    setError(null);
    onChange(point);
  }

  function handleClear() {
    setQuery("");
    setSuggestions([]);
    setOpen(false);
    setError(null);
    onChange(null);
  }

  function handleLocateMe() {
    if (typeof window === "undefined" || !("geolocation" in navigator)) {
      setError("La géolocalisation n'est pas disponible sur ce navigateur.");
      return;
    }

    setGeoLoading(true);
    setError(null);

    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = pos.coords.latitude;
        const lon = pos.coords.longitude;
        let label = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
        let commune: string | undefined;
        let codePostal: string | undefined;

        try {
          const res = await fetch(
            `https://api-adresse.data.gouv.fr/reverse/?lon=${encodeURIComponent(
              lon
            )}&lat=${encodeURIComponent(lat)}`
          );
          if (res.ok) {
            const json = await res.json();
            const first = json?.features?.[0] as AdresseFeature | undefined;
            if (first?.properties?.label) {
              label = first.properties.label;
              commune = first.properties.city;
              codePostal = first.properties.postcode;
            }
          }
        } catch {
          // On garde les coordonnées brutes si le reverse geocoding échoue
        }

        handleSelect({
          label,
          lat,
          lon,
          commune,
          codePostal,
          source: "geoloc",
        });
        setGeoLoading(false);
      },
      () => {
        setGeoLoading(false);
        setError("Position indisponible. Saisissez une commune ou des coordonnées.");
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 }
    );
  }

  return (
    <div ref={containerRef} className="relative space-y-1.5">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <input
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (value && e.target.value !== value.label) {
                onChange(null);
              }
            }}
            onFocus={() => {
              if (suggestions.length > 0) setOpen(true);
            }}
            placeholder={placeholder}
            autoComplete="off"
            aria-autocomplete="list"
            aria-expanded={open}
            className="min-h-11 w-full pl-4 pr-10 rounded-full bg-surface border border-balades text-small font-semibold text-ink placeholder:text-ink-soft/80 focus:outline-none focus:ring-2 focus:ring-balades/30"
          />

          {query && (
            <button
              type="button"
              onClick={handleClear}
              aria-label="Effacer le point de départ"
              className="absolute right-2 top-1/2 -translate-y-1/2 min-h-8 min-w-8 flex items-center justify-center rounded-full text-ink-soft hover:text-ink cursor-pointer"
            >
              <X className="w-4 h-4" aria-hidden />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={handleLocateMe}
          disabled={geoLoading}
          aria-label="Me géolocaliser"
          className="min-h-11 min-w-11 shrink-0 rounded-full bg-balades-tint text-balades flex items-center justify-center hover:brightness-95 transition cursor-pointer disabled:opacity-60"
        >
          <LocateFixed
            className={`w-5 h-5 ${geoLoading ? "animate-pulse" : ""}`}
            aria-hidden
          />
        </button>
      </div>

      {open && suggestions.length > 0 && (
        <ul
          role="listbox"
          className="absolute z-30 left-0 right-12 mt-1 rounded-card bg-surface shadow-card border border-line/70 overflow-hidden divide-y divide-line/60"
        >
          {suggestions.map((s, idx) => (
            <li key={`${s.source}-${s.lat}-${s.lon}-${idx}`}>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  handleSelect(s);
                }}
                className="w-full px-4 py-2.5 text-left hover:bg-balades-tint transition flex items-center justify-between gap-2 cursor-pointer"
              >
                <span className="flex items-center gap-2 min-w-0">
                  {s.source === "gps" ? (
                    <Navigation
                      className="w-4 h-4 text-balades shrink-0"
                      aria-hidden
                    />
                  ) : (
                    <MapPin
                      className="w-4 h-4 text-balades shrink-0"
                      aria-hidden
                    />
                  )}
                  <span className="text-small font-semibold text-ink truncate">
                    {s.label}
                  </span>
                </span>
                <span className="shrink-0 text-[10px] font-display font-bold uppercase text-balades bg-balades-tint px-2 py-0.5 rounded-full">
                  {s.source === "gps"
                    ? "GPS"
                    : s.source === "adresse"
                      ? "Adresse"
                      : "Commune"}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {loading && (
        <p className="text-xs text-ink-soft px-2">Recherche en cours…</p>
      )}
      {error && <p className="text-xs font-semibold text-danger px-2">{error}</p>}
    </div>
  );
}
