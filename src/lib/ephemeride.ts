export interface EphemerideData {
  dateLabel: string;
  fete: string | null;
  sunrise: string | null;
  sunset: string | null;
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
  return prefix ? `${prefix} ${name}` : name;
}

export function getTodayDateLabel(date = new Date()): string {
  const formatted = new Intl.DateTimeFormat("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(date);

  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

/**
 * Calcule les heures de lever et coucher du soleil (heure locale Europe/Paris)
 * sans appel API externe.
 */
export function computeSunTimes(
  lat: number,
  lon: number,
  date = new Date()
): { sunrise: string | null; sunset: string | null } {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return { sunrise: null, sunset: null };
  }

  const rad = Math.PI / 180;
  const deg = 180 / Math.PI;
  const start = new Date(date.getFullYear(), 0, 0);
  const dayOfYear = Math.floor(
    (date.getTime() - start.getTime()) / 86_400_000
  );

  const calcUtcMinutes = (isSunrise: boolean): number | null => {
    const lngHour = lon / 15;
    const t = dayOfYear + ((isSunrise ? 6 : 18) - lngHour) / 24;
    const M = 0.9856 * t - 3.289;
    let L =
      M +
      1.916 * Math.sin(M * rad) +
      0.02 * Math.sin(2 * M * rad) +
      282.634;
    L = ((L % 360) + 360) % 360;

    let RA = Math.atan(0.91764 * Math.tan(L * rad)) * deg;
    RA = ((RA % 360) + 360) % 360;
    const Lquad = Math.floor(L / 90) * 90;
    const RAquad = Math.floor(RA / 90) * 90;
    RA = (RA + (Lquad - RAquad)) / 15;

    const sinDec = 0.39782 * Math.sin(L * rad);
    const cosDec = Math.cos(Math.asin(sinDec));
    const cosH =
      (Math.cos(90.833 * rad) - sinDec * Math.sin(lat * rad)) /
      (cosDec * Math.cos(lat * rad));

    if (cosH > 1 || cosH < -1) return null;

    let H = isSunrise
      ? 360 - Math.acos(cosH) * deg
      : Math.acos(cosH) * deg;
    H /= 15;

    const T = H + RA - 0.06571 * t - 6.622;
    let UT = T - lngHour;
    UT = ((UT % 24) + 24) % 24;
    return UT * 60;
  };

  const formatUtcMinutesToFr = (minutes: number | null): string | null => {
    if (minutes === null) return null;
    const total = Math.round(minutes);
    const d = new Date(
      Date.UTC(
        date.getFullYear(),
        date.getMonth(),
        date.getDate(),
        Math.floor(total / 60),
        total % 60
      )
    );
    return new Intl.DateTimeFormat("fr-FR", {
      timeZone: "Europe/Paris",
      hour: "2-digit",
      minute: "2-digit",
    })
      .format(d)
      .replace(":", "h");
  };

  return {
    sunrise: formatUtcMinutesToFr(calcUtcMinutes(true)),
    sunset: formatUtcMinutesToFr(calcUtcMinutes(false)),
  };
}

export async function fetchEphemerideDuJour(
  date = new Date(),
  coords?: { lat?: number | null; lon?: number | null }
): Promise<EphemerideData> {
  const dateLabel = getTodayDateLabel(date);
  const { sunrise, sunset } =
    typeof coords?.lat === "number" && typeof coords?.lon === "number"
      ? computeSunTimes(coords.lat, coords.lon, date)
      : { sunrise: null, sunset: null };

  try {
    if (!cachedCalendar) {
      const url = `${getBasePath()}/data/saints.json`;
      const res = await fetch(url, { cache: "force-cache" });
      if (!res.ok) return { dateLabel, fete: null, sunrise, sunset };
      cachedCalendar = (await res.json()) as SaintsCalendar;
    }

    const monthKey = MONTH_KEYS[date.getMonth()];
    const dayIndex = date.getDate() - 1;
    const entry = cachedCalendar[monthKey]?.[dayIndex];

    if (!entry || !Array.isArray(entry)) {
      return { dateLabel, fete: null, sunrise, sunset };
    }

    return {
      dateLabel,
      fete: formatSaintEntry(entry) || null,
      sunrise,
      sunset,
    };
  } catch {
    return { dateLabel, fete: null, sunrise, sunset };
  }
}
