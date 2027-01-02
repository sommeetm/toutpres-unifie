export interface EphemerideData {
  dateLabel: string;
  fete: string | null;
}

type SaintEntry = [string, string];
type SaintsCalendar = Record<string, SaintEntry[]>;

const MONTH_KEYS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
] as const;

let cachedCalendar: SaintsCalendar | null = null;

function getBasePath(): string {
  return (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/$/, "");
}

function fixTypos(text: string): string {
  return text
    .replace(/\bSao,te\b/gi, "Sainte")
    .replace(/\bPrésention\b/gi, "Présentation")
    .trim();
}

function formatSaintEntry([rawName, rawPrefix]: SaintEntry): string {
  const name = fixTypos(rawName);
  const prefix = fixTypos(rawPrefix);

  if (!name) return "";

  // Pas de préfixe => fête civile ou religieuse (ex: "Jour de l'An", "Noël")
  if (!prefix) {
    return name;
  }

  return `Bonne fête : ${name}`;
}

export function getTodayDateLabel(date = new Date()): string {
  const formatted = new Intl.DateTimeFormat("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(date);

  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

export async function fetchEphemerideDuJour(
  date = new Date()
): Promise<EphemerideData> {
  const dateLabel = getTodayDateLabel(date);

  try {
    if (!cachedCalendar) {
      const url = `${getBasePath()}/data/saints.json`;
      const res = await fetch(url, { cache: "force-cache" });
      if (!res.ok) return { dateLabel, fete: null };
      cachedCalendar = (await res.json()) as SaintsCalendar;
    }

    const monthKey = MONTH_KEYS[date.getMonth()];
    const dayIndex = date.getDate() - 1;
    const entry = cachedCalendar[monthKey]?.[dayIndex];

    if (!entry || !Array.isArray(entry)) {
      return { dateLabel, fete: null };
    }

    return {
      dateLabel,
      fete: formatSaintEntry(entry) || null,
    };
  } catch {
    return { dateLabel, fete: null };
  }
}
