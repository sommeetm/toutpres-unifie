function getEnv(key: string): string {
  const val = typeof process !== "undefined" ? process.env?.[key] : undefined;
  return typeof val === "string" ? val.trim() : "";
}

const SUPABASE_URL = (
  getEnv("SUPABASE_URL") || getEnv("NEXT_PUBLIC_SUPABASE_URL")
).replace(/\/+$/, "");
const SUPABASE_SERVICE_ROLE_KEY = getEnv("SUPABASE_SERVICE_ROLE_KEY");
const SERPER_API_KEY = getEnv("SERPER_API_KEY");
const BATCH_SIZE = Math.max(1, Number(getEnv("BATCH_SIZE") || "50") || 50);
const MAX_BATCHES = Math.max(0, Number(getEnv("MAX_BATCHES") || "0") || 0);
const DRY_RUN = getEnv("DRY_RUN") === "true";

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error(
    "SUPABASE_URL (ou NEXT_PUBLIC_SUPABASE_URL) et SUPABASE_SERVICE_ROLE_KEY sont requis."
  );
}

interface EventRow {
  id: string | number;
  title: string;
  description: string | null;
  commune_name: string | null;
  code_departement: string | null;
  image_url: string | null;
}

const DEPT_LABELS: Record<string, string> = {
  "02": "Aisne",
  "59": "Nord",
  "60": "Oise",
  "62": "Pas-de-Calais",
  "80": "Somme",
};

const THEMATIC_IMAGES = {
  marche:
    "https://images.unsplash.com/photo-1513201099705-a9746e1e201f?auto=format&fit=crop&w=1000&q=80",
  concert:
    "https://images.unsplash.com/photo-1501281668745-f7f57925c3b4?auto=format&fit=crop&w=1000&q=80",
  sport:
    "https://images.unsplash.com/photo-1517649763962-0c623066013b?auto=format&fit=crop&w=1000&q=80",
  nature:
    "https://images.unsplash.com/photo-1507525428034-b723cf961d3e?auto=format&fit=crop&w=1000&q=80",
  patrimoine:
    "https://images.unsplash.com/photo-1467269204594-9661b134dd2b?auto=format&fit=crop&w=1000&q=80",
  default:
    "https://images.unsplash.com/photo-1492684223066-81342ee5ff30?auto=format&fit=crop&w=1000&q=80",
};

function normalizeDeptCode(code: string | null): string {
  const raw = String(code ?? "").trim();
  if (!raw) return "";
  return raw.length === 1 ? `0${raw}` : raw;
}

function parseDepartmentsFilter(): string[] {
  const raw = getEnv("DEPARTMENTS");
  if (!raw) return [];
  const items = raw
    .split(",")
    .map((s) => normalizeDeptCode(s))
    .filter(Boolean);
  return Array.from(new Set(items));
}

const DEPARTMENT_FILTER = parseDepartmentsFilter();

function getDeptLabel(code: string | null): string {
  const norm = normalizeDeptCode(code);
  return DEPT_LABELS[norm] || "";
}

function normalizeText(val: string): string {
  return String(val || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function isValidImageUrl(url: string): boolean {
  if (!url.startsWith("https://") && !url.startsWith("http://")) return false;
  const lower = url.toLowerCase();
  const forbiddenExt = [
    ".pdf",
    ".doc",
    ".docx",
    ".xls",
    ".xlsx",
    ".zip",
    ".mp4",
    ".mp3",
    ".svg",
  ];
  if (forbiddenExt.some((ext) => lower.includes(ext))) return false;
  const forbiddenHosts = ["lookaside.fbsbx.com", "instagram.com", "facebook.com"];
  if (forbiddenHosts.some((host) => lower.includes(host))) return false;
  return true;
}

function pickThematicImage(title: string, description = ""): string {
  const norm = normalizeText(`${title} ${description}`);

  if (norm.includes("marche") || norm.includes("noel")) {
    return THEMATIC_IMAGES.marche;
  }
  if (
    norm.includes("concert") ||
    norm.includes("spectacle") ||
    norm.includes("festival") ||
    norm.includes("danse") ||
    norm.includes("theatre")
  ) {
    return THEMATIC_IMAGES.concert;
  }
  if (
    norm.includes("sport") ||
    norm.includes("course") ||
    norm.includes("trail") ||
    norm.includes("tournoi") ||
    norm.includes("velo")
  ) {
    return THEMATIC_IMAGES.sport;
  }
  if (
    norm.includes("baie") ||
    norm.includes("nature") ||
    norm.includes("randonnee") ||
    norm.includes("balade") ||
    norm.includes("marais")
  ) {
    return THEMATIC_IMAGES.nature;
  }
  if (
    norm.includes("musee") ||
    norm.includes("chateau") ||
    norm.includes("archive") ||
    norm.includes("patrimoine") ||
    norm.includes("visite")
  ) {
    return THEMATIC_IMAGES.patrimoine;
  }
  return THEMATIC_IMAGES.default;
}

async function searchImageSerper(
  title: string,
  communeName: string | null,
  codeDepartement: string | null
): Promise<string | null> {
  if (!SERPER_API_KEY) return null;

  const cleanTitle = title.replace(/^(CONCERT|ATELIER|STAGE|EXPO)\s*:\s*/i, "").trim();
  const deptLabel = getDeptLabel(codeDepartement);
  const query = `${cleanTitle} ${communeName || ""} ${deptLabel}`.trim();

  try {
    const res = await fetch("https://google.serper.dev/images", {
      method: "POST",
      headers: {
        "X-API-KEY": SERPER_API_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ q: query, num: 6 }),
    });

    if (!res.ok) return null;
    const json = (await res.json()) as {
      images?: Array<{ imageUrl?: string; imageWidth?: number; imageHeight?: number }>;
    };

    for (const img of json.images ?? []) {
      const url = String(img.imageUrl || "").trim();
      const w = Number(img.imageWidth || 0);
      const h = Number(img.imageHeight || 0);
      if (!isValidImageUrl(url)) continue;
      if (w > 0 && h > 0 && (w < 250 || h < 180)) continue;
      return url;
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchMissingEvents(limit: number, offset = 0): Promise<EventRow[]> {
  let url =
    `${SUPABASE_URL}/rest/v1/events` +
    `?select=id,title,description,commune_name,code_departement,image_url` +
    `&or=(image_url.is.null,image_url.eq.)` +
    `&order=start_date.asc` +
    `&limit=${encodeURIComponent(String(limit))}` +
    `&offset=${encodeURIComponent(String(offset))}`;

  if (DEPARTMENT_FILTER.length > 0) {
    const encoded = DEPARTMENT_FILTER.map((d) => encodeURIComponent(d)).join(",");
    url += `&code_departement=in.(${encoded})`;
  }

  const res = await fetch(url, {
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
    },
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Erreur lecture events (${res.status}): ${text}`);
  }

  return (await res.json()) as EventRow[];
}

async function updateEventImage(id: string | number, imageUrl: string): Promise<void> {
  const url = `${SUPABASE_URL}/rest/v1/events?id=eq.${encodeURIComponent(String(id))}`;

  const res = await fetch(url, {
    method: "PATCH",
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify({
      image_url: imageUrl,
      updated_at: new Date().toISOString(),
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Erreur update ${id} (${res.status}): ${text}`);
  }
}

async function runBackfill() {
  let totalProcessed = 0;
  let fromSerper = 0;
  let fromFallback = 0;
  let errors = 0;
  let batchCount = 0;
  let dryRunOffset = 0;

  while (true) {
    if (MAX_BATCHES > 0 && batchCount >= MAX_BATCHES) {
      console.log(`Limite MAX_BATCHES (${MAX_BATCHES}) atteinte.`);
      break;
    }

    let rows: EventRow[];
    try {
      rows = await fetchMissingEvents(BATCH_SIZE, DRY_RUN ? dryRunOffset : 0);
    } catch (err) {
      console.error("Erreur lecture events :", err instanceof Error ? err.message : String(err));
      errors++;
      break;
    }

    if (!rows || rows.length === 0) {
      console.log("Plus aucun événement sans image_url.");
      break;
    }

    batchCount++;
    let batchErrors = 0;

    for (const ev of rows) {
      const deptNorm = normalizeDeptCode(ev.code_departement);
      let resolvedUrl = await searchImageSerper(
        ev.title,
        ev.commune_name,
        ev.code_departement
      );
      if (resolvedUrl) {
        fromSerper++;
      } else {
        resolvedUrl = pickThematicImage(ev.title, ev.description ?? "");
        fromFallback++;
      }

      if (DRY_RUN) {
        console.log(
          `[DRY_RUN] [${deptNorm || "??"}] ${ev.title} (${ev.commune_name || "-"}) -> ${resolvedUrl}`
        );
      } else {
        try {
          await updateEventImage(ev.id, resolvedUrl);
        } catch (err) {
          console.error(`Erreur update ${ev.id} :`, err instanceof Error ? err.message : String(err));
          errors++;
          batchErrors++;
        }
      }

      totalProcessed++;
      if (SERPER_API_KEY) {
        await new Promise((r) => setTimeout(r, 200));
      }
    }

    if (DRY_RUN) {
      dryRunOffset += rows.length;
      if (rows.length < BATCH_SIZE) break;
    } else if (batchErrors === rows.length) {
      console.error("Lot entier en échec, arrêt de sécurité.");
      break;
    }
  }

  console.log("Terminé :", {
    departmentsFilter: DEPARTMENT_FILTER.length > 0 ? DEPARTMENT_FILTER : "ALL",
    batchCount,
    totalProcessed,
    fromSerper,
    fromFallback,
    errors,
  });
}

runBackfill();
