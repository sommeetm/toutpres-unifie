export interface EphemerideData {
  dateLabel: string;
  fete: string | null;
}

const CACHE_KEY = "toutpres_ephemeride_v2";

interface CachedEphemeride {
  dateKey: string;
  fete: string;
}

export function getTodayDateLabel(date = new Date()): string {
  const formatted = new Intl.DateTimeFormat("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(date);

  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

function getDateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function extractFrenchName(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const obj = payload as Record<string, unknown>;

  // Format V1: { data: { namedays: { fr: "..." } } }
  const data = obj.data as Record<string, unknown> | undefined;
  const namedays = data?.namedays as Record<string, unknown> | undefined;
  if (typeof namedays?.fr === "string" && namedays.fr.trim()) {
    return namedays.fr.trim();
  }

  // Format V2: { data: { fr: "..." } }
  if (typeof data?.fr === "string" && data.fr.trim()) {
    return data.fr.trim();
  }

  // Format direct: { nameday: { fr: "..." } }
  const nameday = obj.nameday as Record<string, unknown> | undefined;
  if (typeof nameday?.fr === "string" && nameday.fr.trim()) {
    return nameday.fr.trim();
  }

  return null;
}

export async function fetchEphemerideDuJour(): Promise<EphemerideData> {
  const now = new Date();
  const dateLabel = getTodayDateLabel(now);
  const dateKey = getDateKey(now);

  // Lecture du cache uniquement si une fête valide a déjà été trouvée aujourd'hui
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(CACHE_KEY);
      if (raw) {
        const cached = JSON.parse(raw) as CachedEphemeride;
        if (cached?.dateKey === dateKey && cached.fete) {
          return { dateLabel, fete: cached.fete };
        }
      }
    } catch {
      // Ignorer
    }
  }

  const endpoints = [
    "https://nameday.abalin.net/api/V2/today?country=fr",
    "https://nameday.abalin.net/api/V1/today?country=fr",
  ];

  for (const url of endpoints) {
    try {
      const res = await fetch(url, {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) continue;

      const json = await res.json();
      const rawFete = extractFrenchName(json);
      if (!rawFete) continue;

      const fete = `Bonne fête : ${rawFete}`;

      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(
            CACHE_KEY,
            JSON.stringify({ dateKey, fete } satisfies CachedEphemeride)
          );
        } catch {
          // Ignorer
        }
      }

      return { dateLabel, fete };
    } catch {
      // Essayer le endpoint suivant
    }
  }

  return { dateLabel, fete: null };
}
