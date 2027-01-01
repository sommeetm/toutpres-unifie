export interface EphemerideData {
  dateLabel: string;
  fete: string | null;
}

const CACHE_KEY = "toutpres_ephemeride_v1";

interface CachedEphemeride {
  dateKey: string;
  fete: string | null;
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

export async function fetchEphemerideDuJour(): Promise<EphemerideData> {
  const now = new Date();
  const dateLabel = getTodayDateLabel(now);
  const dateKey = getDateKey(now);

  // Cache journalier côté client
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(CACHE_KEY);
      if (raw) {
        const cached = JSON.parse(raw) as CachedEphemeride;
        if (cached?.dateKey === dateKey) {
          return { dateLabel, fete: cached.fete };
        }
      }
    } catch {
      // Ignorer
    }
  }

  try {
    const res = await fetch(
      "https://nameday.abalin.net/api/V1/today?country=fr",
      {
        headers: { Accept: "application/json" },
      }
    );
    if (!res.ok) {
      return { dateLabel, fete: null };
    }

    const json = (await res.json()) as {
      nameday?: { fr?: string };
      data?: { namedays?: { fr?: string } };
    };

    const rawFete =
      json?.nameday?.fr || json?.data?.namedays?.fr || null;
    const fete =
      typeof rawFete === "string" && rawFete.trim()
        ? `Bonne fête : ${rawFete.trim()}`
        : null;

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
    return { dateLabel, fete: null };
  }
}
