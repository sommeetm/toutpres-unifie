"use client";

import { useEffect, useState } from "react";
import { ExternalLink, MapPin } from "lucide-react";

interface MapEventItem {
  title: string;
  commune_name: string;
  venue_name?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

interface EventMapProps {
  events: MapEventItem[];
  singleEventMode?: boolean;
}

export default function EventMap({
  events,
  singleEventMode = false,
}: EventMapProps) {
  const primary = events[0];
  const [resolvedCoords, setResolvedCoords] = useState<{
    lat: number;
    lon: number;
  } | null>(() => {
    if (
      primary &&
      typeof primary.latitude === "number" &&
      typeof primary.longitude === "number" &&
      !Number.isNaN(primary.latitude) &&
      !Number.isNaN(primary.longitude)
    ) {
      return { lat: primary.latitude, lon: primary.longitude };
    }
    return null;
  });

  useEffect(() => {
    if (
      primary &&
      typeof primary.latitude === "number" &&
      typeof primary.longitude === "number" &&
      !Number.isNaN(primary.latitude) &&
      !Number.isNaN(primary.longitude)
    ) {
      setResolvedCoords({ lat: primary.latitude, lon: primary.longitude });
      return;
    }

    const query = [primary?.venue_name, primary?.commune_name]
      .filter(Boolean)
      .join(", ");

    if (!query) {
      setResolvedCoords(null);
      return;
    }

    let cancelled = false;
    fetch(
      `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(
        query
      )}`
    )
      .then((res) => (res.ok ? res.json() : []))
      .then((items: Array<{ lat?: string; lon?: string }>) => {
        if (
          cancelled ||
          !Array.isArray(items) ||
          !items[0]?.lat ||
          !items[0]?.lon
        ) {
          return;
        }
        const lat = Number(items[0].lat);
        const lon = Number(items[0].lon);
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
          setResolvedCoords({ lat, lon });
        }
      })
      .catch(() => {
        // Repli silencieux vers la recherche externe
      });

    return () => {
      cancelled = true;
    };
  }, [primary]);

  if (!primary) return null;

  const delta = singleEventMode ? 0.025 : 0.08;
  const embedUrl = resolvedCoords
    ? `https://www.openstreetmap.org/export/embed.html?bbox=${
        resolvedCoords.lon - delta
      }%2C${resolvedCoords.lat - delta}%2C${resolvedCoords.lon + delta}%2C${
        resolvedCoords.lat + delta
      }&layer=mapnik&marker=${resolvedCoords.lat}%2C${resolvedCoords.lon}`
    : null;

  const externalMapUrl = resolvedCoords
    ? `https://www.openstreetmap.org/?mlat=${resolvedCoords.lat}&mlon=${resolvedCoords.lon}#map=14/${resolvedCoords.lat}/${resolvedCoords.lon}`
    : `https://www.openstreetmap.org/search?query=${encodeURIComponent(
        [primary.venue_name, primary.commune_name].filter(Boolean).join(" ")
      )}`;

  return (
    <div className="rounded-card border border-line bg-sable overflow-hidden shadow-card">
      {embedUrl ? (
        <iframe
          title={`Carte — ${primary.title}`}
          src={embedUrl}
          className="w-full h-[250px] sm:h-[290px] border-0 block"
          loading="lazy"
        />
      ) : (
        <div className="w-full h-[200px] flex flex-col items-center justify-center p-6 text-center gap-2">
          <MapPin className="w-6 h-6 text-primary" aria-hidden />
          <p className="text-small font-display font-bold text-ink">
            {primary.venue_name
              ? `${primary.venue_name} — ${primary.commune_name}`
              : primary.commune_name}
          </p>
          <p className="text-xs text-ink-soft">
            Aperçu cartographique non disponible directement — ouvrez la carte externe.
          </p>
        </div>
      )}

      <div className="px-4 py-2.5 bg-surface border-t border-line flex items-center justify-between gap-2 text-small">
        <span className="text-ink-soft truncate">
          {primary.commune_name}
          {primary.venue_name ? ` • ${primary.venue_name}` : ""}
        </span>
        <a
          href={externalMapUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 font-display font-bold text-primary hover:underline shrink-0"
        >
          <span>Ouvrir la carte</span>
          <ExternalLink className="w-3.5 h-3.5" aria-hidden />
        </a>
      </div>
    </div>
  );
}
