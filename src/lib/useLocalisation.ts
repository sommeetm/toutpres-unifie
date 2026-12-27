"use client";

import { useCallback, useEffect, useState } from "react";
import type { LocalisationActive } from "@/types/localisation";
import {
  formatAttacheTerritoriale,
  formatTitreBandeau,
  lireLocalisationSauvegardee,
  LOC_EVENT_NAME,
  LOCALISATION_DEFAUT,
  rechercherCommunes,
  resoudreDepuisCoordonnees,
  sauvegarderLocalisation,
} from "@/lib/localisation";

export function useLocalisation() {
  const [localisation, setLocalisation] = useState<LocalisationActive>(() => {
    if (typeof window === "undefined") return LOCALISATION_DEFAUT;
    return lireLocalisationSauvegardee() ?? LOCALISATION_DEFAUT;
  });
  const [chargementGps, setChargementGps] = useState(false);

  useEffect(() => {
    const saved = lireLocalisationSauvegardee();
    if (saved) {
      setLocalisation(saved);
    }

    function onLocChanged(event: Event) {
      const customEvent = event as CustomEvent<LocalisationActive>;
      if (customEvent.detail) {
        setLocalisation(customEvent.detail);
        return;
      }
      const latest = lireLocalisationSauvegardee();
      if (latest) {
        setLocalisation(latest);
      }
    }

    function onStorage(event: StorageEvent) {
      if (event.key === null) return;
      const latest = lireLocalisationSauvegardee();
      if (latest) {
        setLocalisation(latest);
      }
    }

    window.addEventListener(LOC_EVENT_NAME, onLocChanged);
    window.addEventListener("storage", onStorage);

    let cancelled = false;

    async function trySilentGps() {
      const currentSaved = lireLocalisationSauvegardee();
      if (currentSaved?.source === "manuel") {
        return;
      }

      if (typeof window === "undefined" || !("geolocation" in navigator)) return;
      if (
        !("permissions" in navigator) ||
        typeof navigator.permissions.query !== "function"
      ) {
        return;
      }

      try {
        const perm = await navigator.permissions.query({
          name: "geolocation",
        });
        if (perm.state !== "granted") return;
      } catch {
        return;
      }

      setChargementGps(true);
      navigator.geolocation.getCurrentPosition(
        async (pos) => {
          if (cancelled) return;
          if (lireLocalisationSauvegardee()?.source === "manuel") {
            setChargementGps(false);
            return;
          }

          const resolved = await resoudreDepuisCoordonnees(
            pos.coords.latitude,
            pos.coords.longitude,
            "gps"
          );
          if (!cancelled && resolved) {
            setLocalisation(resolved);
            sauvegarderLocalisation(resolved);
          }
          if (!cancelled) setChargementGps(false);
        },
        () => {
          if (!cancelled) setChargementGps(false);
        },
        { enableHighAccuracy: false, timeout: 8000, maximumAge: 600_000 }
      );
    }

    trySilentGps();

    return () => {
      cancelled = true;
      window.removeEventListener(LOC_EVENT_NAME, onLocChanged);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const definirLocalisationManuelle = useCallback(
    (nouvelleLoc: LocalisationActive) => {
      const locManuelle: LocalisationActive = {
        ...nouvelleLoc,
        source: "manuel",
      };
      setLocalisation(locManuelle);
      sauvegarderLocalisation(locManuelle);
    },
    []
  );

  const definirLocalisationGps = useCallback(
    (nouvelleLoc: LocalisationActive) => {
      const locGps: LocalisationActive = {
        ...nouvelleLoc,
        source: "gps",
      };
      setLocalisation(locGps);
      sauvegarderLocalisation(locGps);
    },
    []
  );

  const demanderGeolocalisation = useCallback(() => {
    if (typeof window === "undefined" || !("geolocation" in navigator)) return;
    setChargementGps(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const resolved = await resoudreDepuisCoordonnees(
          pos.coords.latitude,
          pos.coords.longitude,
          "gps"
        );
        if (resolved) {
          setLocalisation(resolved);
          sauvegarderLocalisation(resolved);
        }
        setChargementGps(false);
      },
      () => {
        setChargementGps(false);
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 300_000 }
    );
  }, []);

  return {
    localisation,
    chargementGps,
    titreBandeau: formatTitreBandeau(localisation),
    attacheTerritoriale: formatAttacheTerritoriale(localisation),
    definirLocalisationManuelle,
    definirLocalisationGps,
    demanderGeolocalisation,
    rechercherCommunes,
  };
}
