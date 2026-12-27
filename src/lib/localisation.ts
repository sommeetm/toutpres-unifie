"use client";

import type { LocalisationActive } from "@/types/localisation";

export const STORAGE_LOC_KEY = "toutpres_localisation_v1";
export const LOC_EVENT_NAME = "toutpres:localisation-changed";

export const LOCALISATION_DEFAUT: LocalisationActive = {
  lat: 49.8941,
  lon: 2.2958,
  commune: "Amiens",
  codePostal: "80000",
  codeDepartement: "80",
  departement: "Somme",
  region: "Hauts-de-France",
  source: "defaut",
};

export function formatAttacheTerritoriale(loc: LocalisationActive): string {
  if (loc.source === "defaut") {
    return "Aisne · Nord · Oise · Pas-de-Calais · Somme";
  }
  const parts = [loc.departement, loc.region].filter(Boolean);
  return parts.join(" / ");
}

export function formatTitreBandeau(loc: LocalisationActive): string {
  if (loc.source !== "defaut" && loc.commune) {
    return `Tout près ! à ${loc.commune}`;
  }
  return "Tout près !";
}

export function lireLocalisationSauvegardee(): LocalisationActive | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_LOC_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LocalisationActive;
    if (
      typeof parsed?.lat === "number" &&
      typeof parsed?.lon === "number" &&
      typeof parsed?.commune === "string"
    ) {
      return parsed;
    }
  } catch {
    // Ignorer
  }
  return null;
}

export function sauvegarderLocalisation(loc: LocalisationActive): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_LOC_KEY, JSON.stringify(loc));
    window.dispatchEvent(new CustomEvent(LOC_EVENT_NAME, { detail: loc }));
  } catch {
    // Ignorer
  }
}

export async function resoudreDepuisCoordonnees(
  lat: number,
  lon: number,
  source: "gps" | "manuel" = "gps"
): Promise<LocalisationActive | null> {
  try {
    const res = await fetch(
      `https://api-adresse.data.gouv.fr/reverse/?lon=${lon}&lat=${lat}`
    );
    if (!res.ok) return null;
    const json = await res.json();
    const props = json?.features?.[0]?.properties;
    if (!props) return null;

    // context : "80, Somme, Hauts-de-France"
    const contextParts = String(props.context || "")
      .split(",")
      .map((s) => s.trim());

    return {
      lat,
      lon,
      commune: String(props.city || props.municipality || "").trim(),
      codePostal: String(props.postcode || "").trim(),
      codeDepartement: contextParts[0] || "",
      departement: contextParts[1] || "",
      region: contextParts[2] || "",
      source,
    };
  } catch {
    return null;
  }
}

export async function rechercherCommunes(query: string): Promise<LocalisationActive[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  try {
    const res = await fetch(
      `https://api-adresse.data.gouv.fr/search/?q=${encodeURIComponent(q)}&type=municipality&limit=6`
    );
    if (!res.ok) return [];
    const json = await res.json();
    const features = Array.isArray(json?.features) ? json.features : [];

    return features
      .map(
        (f: {
          geometry?: { coordinates?: [number, number] };
          properties?: Record<string, string>;
        }) => {
          const coords = f?.geometry?.coordinates;
          const props = f?.properties;
          if (!coords || !props) return null;

          const contextParts = String(props.context || "")
            .split(",")
            .map((s) => s.trim());

          return {
            lat: coords[1],
            lon: coords[0],
            commune: String(props.city || props.name || "").trim(),
            codePostal: String(props.postcode || "").trim(),
            codeDepartement: contextParts[0] || "",
            departement: contextParts[1] || "",
            region: contextParts[2] || "",
            source: "manuel" as const,
          };
        }
      )
      .filter(
        (item: LocalisationActive | null): item is LocalisationActive =>
          Boolean(item && item.commune)
      );
  } catch {
    return [];
  }
}
