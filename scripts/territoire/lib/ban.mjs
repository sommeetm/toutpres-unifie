import { cleanText } from "./formatters.mjs";
import { fetchWithRetry } from "./io.mjs";

export async function geocodeAndVerifyCommune({
  adresse,
  codeInsee,
  codePostalFallback = null,
}) {
  const query = cleanText(adresse);
  if (!query) {
    return {
      valide: false,
      adresseNormalisee: null,
      codePostal: codePostalFallback,
      latitude: null,
      longitude: null,
    };
  }

  try {
    const params = new URLSearchParams({
      q: query,
      limit: "3",
    });
    if (codeInsee) {
      params.set("citycode", codeInsee);
    }
    const url = `https://data.geopf.fr/geocodage/search?${params.toString()}`;
    const res = await fetchWithRetry(url, {
      retries: 1,
      timeoutMs: 6000,
      label: `BAN Geocodage (${codeInsee || "sans-insee"})`,
      cacheNamespace: "ban-geocodage",
      cacheMaxAgeMs: 14 * 24 * 3600 * 1000,
    });
    const json = await res.json();
    const features = Array.isArray(json.features) ? json.features : [];
    const matching = features.find((f) => {
      const props = f?.properties || {};
      return !codeInsee || cleanText(props.citycode) === cleanText(codeInsee);
    });

    if (!matching) {
      return {
        valide: false,
        adresseNormalisee: query,
        codePostal: codePostalFallback,
        latitude: null,
        longitude: null,
      };
    }

    const props = matching.properties || {};
    const coords = matching.geometry?.coordinates;
    const lon =
      Array.isArray(coords) && typeof coords[0] === "number" ? coords[0] : null;
    const lat =
      Array.isArray(coords) && typeof coords[1] === "number" ? coords[1] : null;

    return {
      valide: true,
      adresseNormalisee: cleanText(props.label || query),
      codePostal: cleanText(props.postcode || codePostalFallback || "") || null,
      latitude: lat !== null ? Number(lat.toFixed(6)) : null,
      longitude: lon !== null ? Number(lon.toFixed(6)) : null,
    };
  } catch {
    return {
      valide: false,
      adresseNormalisee: query,
      codePostal: codePostalFallback,
      latitude: null,
      longitude: null,
    };
  }
}
