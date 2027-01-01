export interface EphemerideData {
  dateLabel: string;
  fete: string | null;
}

const CACHE_KEY = "toutpres_ephemeride_v4";

interface CachedEphemeride {
  dateKey: string;
  fete: string;
}

const NON_NAME_DAY_PATTERN =
  /^(jour de l['’]an|no[eë]l|p[aâ]ques|lundi de p[aâ]ques|ascension|pentec[oô]te|lundi de pentec[oô]te|assomption|toussaint|armistice|victoire|f[eê]te|chandeleur|[eé]piphanie|rameaux|mardi gras|saint-sylvestre|saint sylvestre|beaujolais|saint-valentin|halloween)/i;

function formatFeteLabel(rawFete: string): string {
  const clean = rawFete.trim();
  if (!clean) return "";

  if (
    NON_NAME_DAY_PATTERN.test(clean) ||
    /\b(de|du|des|la|le|l['’]|d['’])\b/i.test(clean)
  ) {
    return clean;
  }

  return `Bonne fête : ${clean}`;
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

  const data = obj.data as Record<string, unknown> | undefined;
  const namedays = data?.namedays as Record<string, unknown> | undefined;
  if (typeof namedays?.fr === "string" && namedays.fr.trim()) {
    return namedays.fr.trim();
  }

  if (typeof data?.fr === "string" && data.fr.trim()) {
    return data.fr.trim();
  }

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
  const day = now.getDate();
  const month = now.getMonth() + 1;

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

  // On force le fuseau horaire Europe/Paris (ou la date locale exacte) pour éviter le décalage UTC après minuit
  const endpoints = [
    `https://nameday.abalin.net/api/V2/today?country=fr&timezone=Europe/Paris`,
    `https://nameday.abalin.net/api/V1/today?country=fr&timezone=Europe/Paris`,
    `https://nameday.abalin.net/api/V2/getdate?day=${day}&month=${month}&country=fr`,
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

      const fete = formatFeteLabel(rawFete);
      if (!fete) continue;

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
