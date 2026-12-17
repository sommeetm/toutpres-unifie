export interface SearchableServiceLike {
  id?: string | number;
  name?: string | null;
  title?: string | null;
  subtitle?: string | null;
  description?: string | null;
  category?: string | null;
  category_name?: string | null;
  subcategory?: string | null;
  specialty?: string | null;
  specialties?: string[] | string | null;
  profession?: string | null;
  professions?: string[] | string | null;
  trade?: string | null;
  naf_label?: string | null;
  code_naf?: string | null;
  tags?: string[] | string | null;
  keywords?: string[] | string | null;
  services_offered?: string[] | string | null;
  commune_name?: string | null;
  city?: string | null;
  address?: string | null;
  postal_code?: string | null;
  notes?: string | null;
  [key: string]: unknown;
}

export function normalizeSearchText(input: unknown): string {
  if (input == null) return "";
  const raw = Array.isArray(input) ? input.join(" ") : String(input);
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function collectExtraStrings(item: SearchableServiceLike): string {
  const parts: string[] = [];
  for (const [key, val] of Object.entries(item)) {
    if (
      key === "id" ||
      key === "lat" ||
      key === "lng" ||
      key === "latitude" ||
      key === "longitude" ||
      val == null
    ) {
      continue;
    }
    if (typeof val === "string" || typeof val === "number") {
      parts.push(String(val));
    } else if (Array.isArray(val)) {
      parts.push(val.map((v) => String(v ?? "")).join(" "));
    } else if (typeof val === "object") {
      try {
        parts.push(JSON.stringify(val));
      } catch {
        // ignorer
      }
    }
  }
  return parts.join(" ");
}

export function scoreServiceQuery(
  item: SearchableServiceLike,
  rawQuery: string
): number {
  const qNorm = normalizeSearchText(rawQuery);
  if (!qNorm) return 1;

  const tokens = qNorm.split(/\s+/).filter(Boolean);

  const highPriority = normalizeSearchText([
    item.profession,
    item.professions,
    item.trade,
    item.specialty,
    item.specialties,
    item.subcategory,
    item.category,
    item.category_name,
    item.naf_label,
    item.tags,
    item.keywords,
  ]);

  const mediumPriority = normalizeSearchText([
    item.name,
    item.title,
    item.subtitle,
    item.services_offered,
    item.commune_name,
    item.city,
    item.postal_code,
  ]);

  const fullText = normalizeSearchText(
    `${highPriority} ${mediumPriority} ${item.description ?? ""} ${item.address ?? ""} ${item.notes ?? ""} ${collectExtraStrings(item)}`
  );

  for (const token of tokens) {
    if (!fullText.includes(token)) {
      return 0;
    }
  }

  let score = 0;
  for (const token of tokens) {
    if (highPriority.includes(token)) score += 30;
    else if (mediumPriority.includes(token)) score += 15;
    else score += 5;
  }

  if (highPriority.includes(qNorm)) score += 40;
  else if (mediumPriority.includes(qNorm)) score += 20;

  return score;
}

export function filterAndRankServices<T extends SearchableServiceLike>(
  items: T[],
  rawQuery: string
): T[] {
  const qNorm = normalizeSearchText(rawQuery);
  if (!qNorm) return items;

  return items
    .map((item) => ({ item, score: scoreServiceQuery(item, rawQuery) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.item);
}
