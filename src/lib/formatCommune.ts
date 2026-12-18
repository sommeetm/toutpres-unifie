export function formatDeCommune(commune?: string | null): string {
  const clean = String(commune || "").trim();
  if (!clean) return "";

  const normalized = clean
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

  // Élision devant voyelle ou h muet (ex. Amiens -> d'Amiens, Hangest -> d'Hangest)
  const startsWithVowelOrH = /^[aeiouyh]/.test(normalized);
  return startsWithVowelOrH ? `d'${clean}` : `de ${clean}`;
}
