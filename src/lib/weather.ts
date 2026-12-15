import { supabase } from "@/lib/supabase";
import { normalizeKey, slugifySector } from "@/lib/sectors";

export type SettingType = "indoor" | "outdoor" | "mixed";

export interface WeatherCity {
  id: string;
  name: string;
  lat: number;
  lon: number;
  sectorId: string;
}

export interface DailyForecast {
  date: string;
  weatherCode: number;
  tempMin: number;
  tempMax: number;
  precipProbMax: number;
}

export interface CityForecast {
  city: WeatherCity;
  daily: DailyForecast[];
}

export async function fetchDynamicWeatherCities(fallbackCity?: {
  name?: string;
  lat?: number;
  lon?: number;
}): Promise<WeatherCity[]> {
  const map = new Map<string, WeatherCity>();

  if (
    fallbackCity?.name &&
    typeof fallbackCity.lat === "number" &&
    typeof fallbackCity.lon === "number"
  ) {
    const clean = fallbackCity.name.trim();
    const key = normalizeKey(clean);
    if (key) {
      map.set(key, {
        id: slugifySector(clean) || "local",
        name: clean,
        lat: fallbackCity.lat,
        lon: fallbackCity.lon,
        sectorId: "autres",
      });
    }
  }

  if (supabase) {
    try {
      const { data, error } = await supabase
        .from("communes")
        .select("name, latitude, longitude, territoire")
        .not("latitude", "is", null)
        .not("longitude", "is", null)
        .limit(30);

      if (!error && Array.isArray(data)) {
        for (const row of data as Array<{
          name?: string;
          latitude?: number;
          longitude?: number;
          territoire?: string | null;
        }>) {
          if (
            row.name &&
            typeof row.latitude === "number" &&
            typeof row.longitude === "number"
          ) {
            const clean = row.name.trim();
            const key = normalizeKey(clean);
            if (key && !map.has(key)) {
              map.set(key, {
                id: slugifySector(clean) || key,
                name: clean,
                lat: row.latitude,
                lon: row.longitude,
                sectorId: row.territoire ? slugifySector(row.territoire) : "autres",
              });
            }
          }
        }
      }
    } catch {
      // Ignorer en cas d'erreur réseau
    }
  }

  return Array.from(map.values()).slice(0, 10);
}

export async function fetchCitiesForecast(
  cities: WeatherCity[]
): Promise<CityForecast[]> {
  if (!cities.length) return [];

  const results = await Promise.all(
    cities.map(async (city): Promise<CityForecast | null> => {
      try {
        const url =
          `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(
            city.lat
          )}&longitude=${encodeURIComponent(
            city.lon
          )}&daily=weather_code,temperature_2m_min,temperature_2m_max,precipitation_probability_max&timezone=Europe%2FParis&forecast_days=7`;
        const res = await fetch(url);
        if (!res.ok) return null;

        const data = (await res.json()) as {
          daily?: {
            time?: string[];
            weather_code?: number[];
            temperature_2m_min?: number[];
            temperature_2m_max?: number[];
            precipitation_probability_max?: number[];
          };
        };

        const times = data.daily?.time || [];
        const codes = data.daily?.weather_code || [];
        const mins = data.daily?.temperature_2m_min || [];
        const maxs = data.daily?.temperature_2m_max || [];
        const probs = data.daily?.precipitation_probability_max || [];

        const daily: DailyForecast[] = times.map((date, idx) => ({
          date,
          weatherCode: Number(codes[idx] ?? 2),
          tempMin: Math.round(Number(mins[idx] ?? 6)),
          tempMax: Math.round(Number(maxs[idx] ?? 12)),
          precipProbMax: Math.round(Number(probs[idx] ?? 20)),
        }));

        return { city, daily };
      } catch {
        return null;
      }
    })
  );

  return results.filter((item): item is CityForecast => item !== null);
}

export function describeWmoCode(code: number): {
  label: string;
  emoji: string;
  isWetOrCold: boolean;
} {
  if (code === 0) {
    return { label: "Ciel dégagé", emoji: "☀️", isWetOrCold: false };
  }
  if (code === 1 || code === 2) {
    return { label: "Éclaircies", emoji: "⛅", isWetOrCold: false };
  }
  if (code === 3) {
    return { label: "Couvert", emoji: "☁️", isWetOrCold: false };
  }
  if (code === 45 || code === 48) {
    return { label: "Brouillard", emoji: "🌫️", isWetOrCold: true };
  }
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) {
    return { label: "Pluie / Averses", emoji: "🌧️", isWetOrCold: true };
  }
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) {
    return { label: "Neige / Giboulées", emoji: "❄️", isWetOrCold: true };
  }
  if (code >= 95) {
    return { label: "Orages", emoji: "⛈️", isWetOrCold: true };
  }
  return { label: "Temps variable", emoji: "⛅", isWetOrCold: false };
}

export function classifyEventSetting(input: {
  title: string;
  description: string | null;
  venue_name: string | null;
  categoryNames: string[];
}): SettingType {
  const haystack = normalizeKey(
    [
      input.title,
      input.description || "",
      input.venue_name || "",
      ...input.categoryNames,
    ].join(" ")
  );

  const indoorHints = [
    "musee",
    "exposition",
    "expo",
    "cinema",
    "theatre",
    "concert",
    "spectacle",
    "bibliotheque",
    "mediatheque",
    "atelier",
    "salle",
    "galerie",
    "conference",
    "visite guidee",
    "patinoire",
    "piscine",
  ];

  const outdoorHints = [
    "balade",
    "randonnee",
    "marche",
    "brocante",
    "rederie",
    "vide-grenier",
    "plage",
    "baie",
    "foret",
    "parc",
    "jardin",
    "plein air",
    "course",
    "velo",
    "kayak",
    "fete foraine",
    "feu d'artifice",
  ];

  const hasIndoor = indoorHints.some((k) => haystack.includes(k));
  const hasOutdoor = outdoorHints.some((k) => haystack.includes(k));

  if (hasIndoor && !hasOutdoor) return "indoor";
  if (hasOutdoor && !hasIndoor) return "outdoor";
  return "mixed";
}
