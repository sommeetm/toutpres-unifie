export interface CommunePoint {
  name: string;
  lat: number;
  lng: number;
}

export interface IcsEventInput {
  slug?: string | null;
  title: string;
  description?: string | null;
  start_date: string;
  end_date?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  commune_name?: string | null;
  venue_name?: string | null;
}

export const REFERENCE_COMMUNES_80: CommunePoint[] = [
  { name: "Abbeville", lat: 50.1055, lng: 1.8364 },
  { name: "Albert", lat: 50.0022, lng: 2.6503 },
  { name: "Amiens", lat: 49.8941, lng: 2.2958 },
  { name: "Ault", lat: 50.1014, lng: 1.4486 },
  { name: "Béhencourt", lat: 49.9922, lng: 2.4567 },
  { name: "Bray-sur-Somme", lat: 49.9394, lng: 2.7167 },
  { name: "Cayeux-sur-Mer", lat: 50.1836, lng: 1.5033 },
  { name: "Chaulnes", lat: 49.8825, lng: 2.8072 },
  { name: "Conty", lat: 49.7386, lng: 2.1489 },
  { name: "Corbie", lat: 49.9089, lng: 2.5072 },
  { name: "Crécy-en-Ponthieu", lat: 50.2533, lng: 1.8819 },
  { name: "Doullens", lat: 50.1567, lng: 2.3408 },
  { name: "Flixecourt", lat: 50.0028, lng: 2.0739 },
  { name: "Fort-Mahon-Plage", lat: 50.3372, lng: 1.5736 },
  { name: "Friville-Escarbotin", lat: 50.0872, lng: 1.5553 },
  { name: "Gamaches", lat: 49.9889, lng: 1.5647 },
  { name: "Ham", lat: 49.7469, lng: 3.0736 },
  { name: "Hangest-en-Santerre", lat: 49.856, lng: 2.078 },
  { name: "Longueau", lat: 49.8781, lng: 2.3578 },
  { name: "Le Crotoy", lat: 50.2156, lng: 1.6256 },
  { name: "Mers-les-Bains", lat: 50.0669, lng: 1.3875 },
  { name: "Montdidier", lat: 49.6489, lng: 2.5706 },
  { name: "Moreuil", lat: 49.7722, lng: 2.4875 },
  { name: "Péronne", lat: 49.9289, lng: 2.9353 },
  { name: "Poix-de-Picardie", lat: 49.775, lng: 1.9889 },
  { name: "Roye", lat: 49.7014, lng: 2.7908 },
  { name: "Rue", lat: 50.2719, lng: 1.6708 },
  { name: "Saint-Valery-sur-Somme", lat: 50.1881, lng: 1.6308 },
  { name: "Villers-Bocage", lat: 50.0156, lng: 2.3236 },
  { name: "Villers-Bretonneux", lat: 49.8658, lng: 2.5214 },
];

export function haversineKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function estimateDriveMinutes(distanceKm: number): number {
  if (!Number.isFinite(distanceKm) || distanceKm <= 0) return 1;
  const estimated = Math.round((distanceKm / 55) * 60);
  return Math.max(2, estimated);
}

export async function reverseGeocodeFrance(
  lat: number,
  lon: number
): Promise<string> {
  try {
    const url = `https://geo.api.gouv.fr/communes?lat=${encodeURIComponent(
      lat
    )}&lon=${encodeURIComponent(lon)}&fields=nom,codesPostaux&format=json&geometry=centre`;
    const res = await fetch(url);
    if (!res.ok) return "Position actuelle";
    const data = (await res.json()) as Array<{
      nom?: string;
      codesPostaux?: string[];
    }>;
    const first = data?.[0];
    if (first?.nom) {
      const cp = first.codesPostaux?.[0];
      return cp ? `${cp} ${first.nom}` : first.nom;
    }
    return "Position actuelle";
  } catch {
    return "Position actuelle";
  }
}

function escapeIcsText(value: string): string {
  return String(value || "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

function toIcsDate(dateIso: string, timeStr?: string | null): string {
  const cleanDate = String(dateIso || "").slice(0, 10).replace(/-/g, "");
  if (!timeStr) {
    return cleanDate;
  }
  const parts = timeStr.split(":");
  const hh = String(parts[0] || "09").padStart(2, "0");
  const mm = String(parts[1] || "00").padStart(2, "0");
  return `${cleanDate}T${hh}${mm}00`;
}

export function downloadEventsIcs(
  events: IcsEventInput[],
  filename = "sorties-toutpres.ics"
): void {
  if (typeof window === "undefined" || events.length === 0) return;

  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Tout Pres//Agenda//FR",
    "CALSCALE:GREGORIAN",
  ];

  for (const ev of events) {
    const uid = `${ev.slug || ev.title.slice(0, 16)}-${ev.start_date}@toutpres.org`;
    const dtStart = toIcsDate(ev.start_date, ev.start_time);
    const endDate = ev.end_date || ev.start_date;
    const dtEnd = toIcsDate(endDate, ev.end_time || ev.start_time);
    const location = [ev.venue_name, ev.commune_name]
      .filter(Boolean)
      .join(" - ");

    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${escapeIcsText(uid)}`);
    lines.push(
      ev.start_time ? `DTSTART:${dtStart}` : `DTSTART;VALUE=DATE:${dtStart}`
    );
    lines.push(
      ev.start_time || ev.end_time
        ? `DTEND:${dtEnd}`
        : `DTEND;VALUE=DATE:${dtEnd}`
    );
    lines.push(`SUMMARY:${escapeIcsText(ev.title)}`);
    if (location) {
      lines.push(`LOCATION:${escapeIcsText(location)}`);
    }
    if (ev.description) {
      lines.push(`DESCRIPTION:${escapeIcsText(ev.description)}`);
    }
    lines.push("END:VEVENT");
  }

  lines.push("END:VCALENDAR");

  const blob = new Blob([lines.join("\r\n")], {
    type: "text/calendar;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
