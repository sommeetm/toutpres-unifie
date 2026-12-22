"use client";

import {
  BookOpen,
  Building2,
  Cross,
  ExternalLink,
  Info,
  Mail,
  MapPin,
  Navigation,
  Phone,
  Shield,
  Trash2,
} from "lucide-react";
import territoryConfig from "../../config/territoire.config.json";
import { CATEGORIES } from "./sources.library";
import type { CategoryId, ServiceItem } from "./types";

export function CategoryIcon({ id, className }: { id: "ALL" | CategoryId; className?: string }) {
  switch (id) {
    case "mairie":
      return <Building2 className={className} aria-hidden />;
    case "decheterie":
      return <Trash2 className={className} aria-hidden />;
    case "sante":
      return <Cross className={className} aria-hidden />;
    case "poste":
      return <Mail className={className} aria-hidden />;
    case "securite":
      return <Shield className={className} aria-hidden />;
    case "service_public":
      return <Info className={className} aria-hidden />;
    case "culture":
      return <BookOpen className={className} aria-hidden />;
    default:
      return <MapPin className={className} aria-hidden />;
  }
}

export function ServiceCard({ srv }: { srv: ServiceItem }) {
  const cat = CATEGORIES.find((c) => c.id === srv.category) ?? CATEGORIES[0];
  const telDigits = srv.telephone ? srv.telephone.replace(/[^+\d]/g, "") : "";
  const telHref = telDigits.length >= 8 ? `tel:${telDigits}` : null;
  const query = srv.adresse ? `${srv.nom}, ${srv.adresse}` : `${srv.nom}, ${srv.commune}`;
  const baseMaps = territoryConfig.endpoints.googleMapsSearch;
  const mapsUrl = baseMaps.includes("query=")
    ? `${baseMaps}${encodeURIComponent(query)}`
    : `${baseMaps}?api=1&query=${encodeURIComponent(query)}`;

  return (
    <article className="rounded-card bg-surface border border-line p-5 shadow-card space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <span
            className={`w-11 h-11 rounded-[14px] ${cat.bg} ${cat.text} flex items-center justify-center shrink-0`}
          >
            <CategoryIcon id={srv.category} className="w-5 h-5" />
          </span>
          <div className="min-w-0">
            <h3 className="font-display text-card font-bold text-ink leading-snug">
              {srv.nom}
            </h3>
            {srv.sousType && (
              <p className="text-small font-semibold text-territoire mt-0.5">{srv.sousType}</p>
            )}
            {srv.adresse && <p className="text-small text-ink-soft mt-0.5">{srv.adresse}</p>}
          </div>
        </div>

        <div className="flex flex-col items-end gap-1 shrink-0">
          <span className="px-3 py-1 rounded-full bg-primary-tint text-primary text-[13px] font-display font-bold">
            {typeof srv.distanceKm === "number"
              ? `${srv.distanceKm.toFixed(1).replace(".", ",")} km`
              : "Sur place"}
          </span>
          {srv.prioriteEpci && (
            <span className="px-2 py-0.5 rounded-full bg-territoire/15 text-territoire text-[11px] font-display font-bold">
              EPCI
            </span>
          )}
        </div>
      </div>

      {srv.horairesTexte && (
        <p className="rounded-control bg-sable border border-line px-3 py-2 text-small text-ink-soft">
          {srv.horairesTexte}
        </p>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {telHref ? (
          <a
            href={telHref}
            className="min-h-11 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-control bg-primary text-white text-small font-display font-bold hover:brightness-110 transition"
          >
            <Phone className="w-4 h-4" aria-hidden />
            <span>Appeler</span>
          </a>
        ) : (
          <span className="min-h-11 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-control bg-sable border border-line text-ink-soft text-small font-display font-bold">
            <Phone className="w-4 h-4 opacity-60" aria-hidden />
            <span>N° indisponible</span>
          </span>
        )}
        <a
          href={mapsUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="min-h-11 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-control bg-primary-tint text-primary text-small font-display font-bold hover:opacity-95 transition"
        >
          <Navigation className="w-4 h-4" aria-hidden />
          <span>Itinéraire</span>
        </a>
      </div>

      <div className="pt-2 border-t border-line flex items-center justify-between text-xs text-ink-soft">
        <span>{srv.sourceLabel}</span>
        {srv.siteWeb && (
          <a
            href={srv.siteWeb}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
          >
            <span>Site officiel</span>
            <ExternalLink className="w-3.5 h-3.5" aria-hidden />
          </a>
        )}
      </div>
    </article>
  );
}
