"use client";

import React from "react";
import { Globe, Mail, Navigation, Pencil, Phone, Volume2 } from "lucide-react";

export interface ServiceCardProps {
  id: string;
  nom: string;
  categorie?: string | null;
  commune?: string | null;
  adresse?: string | null;
  distanceKm?: number | null;
  telephone?: string | null;
  telephonesSecondaires?: string[] | null;
  email?: string | null;
  siteWeb?: string | null;
  itineraireHref?: string | null;
  updatedFromSuggestion?: boolean;
  onListen?: () => void;
  onSuggestEdit?: () => void;
}

function cleanTelHref(tel: string): string {
  return `tel:${tel.replace(/[^+\d]/g, "")}`;
}

export function ServiceCard({
  nom,
  categorie,
  commune,
  adresse,
  distanceKm,
  telephone,
  telephonesSecondaires,
  email,
  siteWeb,
  itineraireHref,
  updatedFromSuggestion,
  onListen,
  onSuggestEdit,
}: ServiceCardProps) {
  const secondaires = (telephonesSecondaires || []).filter(Boolean);

  return (
    <article className="bg-white rounded-3xl border border-slate-200 p-5 shadow-sm space-y-3.5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-xl font-extrabold text-slate-900 leading-snug">
            {nom}
          </h3>
          {categorie && (
            <p className="text-sm font-semibold text-teal-800 mt-0.5">
              {categorie}
            </p>
          )}
          {adresse && (
            <p className="text-sm text-slate-600 mt-0.5">{adresse}</p>
          )}
          {updatedFromSuggestion && (
            <span className="inline-block mt-1.5 text-[11px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 px-2.5 py-0.5 rounded-full">
              Infos mises à jour (validées)
            </span>
          )}
        </div>

        <div className="text-right shrink-0 space-y-1">
          {typeof distanceKm === "number" && (
            <span className="inline-block text-xs font-bold bg-slate-100 text-slate-700 px-3 py-1 rounded-full">
              {distanceKm.toFixed(1).replace(".", ",")} km
            </span>
          )}
          {commune && (
            <p className="text-xs text-slate-500">À {commune}</p>
          )}
        </div>
      </div>

      {onListen && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={onListen}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-amber-50/70 border border-amber-200/80 text-slate-800 text-sm font-semibold cursor-pointer"
          >
            <Volume2 className="w-4 h-4" />
            <span>Écouter</span>
          </button>
        </div>
      )}

      {telephone && (
        <a
          href={cleanTelHref(telephone)}
          className="w-full inline-flex items-center justify-center gap-2 bg-teal-900 hover:bg-teal-950 text-white font-bold py-3.5 px-4 rounded-2xl text-base transition"
        >
          <Phone className="w-4 h-4" />
          <span>Appeler · {telephone}</span>
        </a>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {itineraireHref && (
          <a
            href={itineraireHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center gap-2 bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold py-3 px-4 rounded-2xl text-sm transition"
          >
            <Navigation className="w-4 h-4" />
            <span>Itinéraire</span>
          </a>
        )}

        {siteWeb && (
          <a
            href={siteWeb}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center gap-2 bg-sky-50 hover:bg-sky-100 border border-sky-200 text-sky-900 font-bold py-3 px-4 rounded-2xl text-sm transition"
          >
            <Globe className="w-4 h-4" />
            <span>Site web</span>
          </a>
        )}

        {email && (
          <a
            href={`mailto:${email}`}
            className="sm:col-span-2 inline-flex items-center justify-center gap-2 bg-amber-50/60 hover:bg-amber-100/70 border border-amber-200 text-slate-900 font-semibold py-2.5 px-4 rounded-2xl text-sm transition break-all"
          >
            <Mail className="w-4 h-4 shrink-0" />
            <span>{email}</span>
          </a>
        )}
      </div>

      {secondaires.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
          <span className="text-slate-500 font-medium">Autres numéros :</span>
          {secondaires.map((num) => (
            <a
              key={num}
              href={cleanTelHref(num)}
              className="px-3 py-1.5 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold"
            >
              {num}
            </a>
          ))}
        </div>
      )}

      {onSuggestEdit && (
        <div className="flex justify-end pt-1">
          <button
            type="button"
            onClick={onSuggestEdit}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-2xl bg-amber-50/60 border border-amber-200/80 text-slate-800 text-sm font-medium cursor-pointer"
          >
            <Pencil className="w-3.5 h-3.5" />
            <span>Proposer une modification</span>
          </button>
        </div>
      )}
    </article>
  );
}
