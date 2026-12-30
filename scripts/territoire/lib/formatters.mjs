export function cleanText(val) {
  return String(val ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function slugify(str) {
  return cleanText(str)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function normalizeKeyPart(val) {
  return cleanText(val)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[-'’]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function formatPhoneFr(raw) {
  if (!raw) return "";
  const digits = String(raw).replace(/\D/g, "");
  let national = digits;
  if (digits.startsWith("0033") && digits.length === 13) {
    national = "0" + digits.slice(4);
  } else if (digits.startsWith("33") && digits.length === 11) {
    national = "0" + digits.slice(2);
  }
  if (national.length === 10 && national.startsWith("0")) {
    return national.match(/.{1,2}/g).join(" ");
  }
  return cleanText(raw);
}

function normalizeUrlCandidate(val) {
  const s = cleanText(val);
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  if (/^[\w.-]+\.[a-z]{2,}(\/.*)?$/i.test(s)) return `https://${s}`;
  return "";
}

export function extractSiteWeb(raw) {
  if (!raw) return "";
  if (typeof raw === "string") {
    const direct = normalizeUrlCandidate(raw);
    if (direct) return direct;
    try {
      return extractSiteWeb(JSON.parse(raw));
    } catch {
      return "";
    }
  }
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      const candidate = extractSiteWeb(entry);
      if (candidate) return candidate;
    }
    return "";
  }
  if (typeof raw === "object") {
    for (const key of ["valeur", "url", "lien", "site", "href"]) {
      if (typeof raw[key] === "string") {
        const candidate = normalizeUrlCandidate(raw[key]);
        if (candidate) return candidate;
      }
    }
  }
  return "";
}

export function extractEmail(raw) {
  if (!raw) return "";
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      return trimmed.toLowerCase();
    }
    try {
      return extractEmail(JSON.parse(trimmed));
    } catch {
      const match = trimmed.match(/[^\s@,;<>"]+@[^\s@,;<>"]+\.[a-z]{2,}/i);
      return match ? match[0].toLowerCase() : "";
    }
  }
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      const found = extractEmail(entry);
      if (found) return found;
    }
    return "";
  }
  if (typeof raw === "object") {
    for (const key of ["valeur", "courriel", "email", "mail", "adresse"]) {
      if (typeof raw[key] === "string") {
        const found = extractEmail(raw[key]);
        if (found) return found;
      }
    }
  }
  return "";
}

export function formatHeureCourte(val) {
  if (!val) return "";
  const m = cleanText(val).match(/^(\d{1,2})[:hH](\d{2})(?::\d{2})?$/);
  if (!m) return cleanText(val);
  return `${m[1].padStart(2, "0")}h${m[2]}`;
}

export function extractHoraires(raw) {
  if (!raw) return [];
  let parsed = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return trimmed
        .split(/\n|;|\|/)
        .map((s) => cleanText(s))
        .filter(Boolean)
        .slice(0, 12);
    }
  }

  const lines = [];
  const pushEntry = (entry) => {
    if (!entry) return;
    if (typeof entry === "string") {
      const c = cleanText(entry);
      if (c) lines.push(c);
      return;
    }
    if (Array.isArray(entry)) {
      for (const sub of entry) pushEntry(sub);
      return;
    }
    if (typeof entry === "object") {
      const jourDebut = cleanText(
        entry.nom_jour_debut ??
          entry.jour_debut ??
          entry.nom_jour ??
          entry.jour ??
          ""
      );
      const jourFinStr = cleanText(entry.nom_jour_fin ?? entry.jour_fin ?? "");
      const jourFin =
        jourFinStr && jourFinStr !== jourDebut ? `au ${jourFinStr}` : "";
      const jour = [jourDebut, jourFin].filter(Boolean).join(" ");

      const h1Debut = formatHeureCourte(
        entry.valeur_heure_debut_1 ?? entry.heure_debut_1 ?? entry.debut_1
      );
      const h1Fin = formatHeureCourte(
        entry.valeur_heure_fin_1 ?? entry.heure_fin_1 ?? entry.fin_1
      );
      const h2Debut = formatHeureCourte(
        entry.valeur_heure_debut_2 ?? entry.heure_debut_2 ?? entry.debut_2
      );
      const h2Fin = formatHeureCourte(
        entry.valeur_heure_fin_2 ?? entry.heure_fin_2 ?? entry.fin_2
      );

      const plage1 = h1Debut && h1Fin ? `${h1Debut} - ${h1Fin}` : "";
      const plage2 = h2Debut && h2Fin ? `${h2Debut} - ${h2Fin}` : "";
      const heures =
        [plage1, plage2].filter(Boolean).join(" / ") ||
        cleanText(entry.heures ?? entry.horaires ?? "");

      const txt = cleanText([jour, heures].filter(Boolean).join(" : "));
      if (txt) lines.push(txt);
    }
  };

  if (Array.isArray(parsed)) {
    for (const item of parsed) pushEntry(item);
  } else if (typeof parsed === "object") {
    pushEntry(parsed);
  }

  return Array.from(new Set(lines)).slice(0, 12);
}

export function formatServicePublicAddress(rawAdresse) {
  if (!rawAdresse) return "";
  try {
    const adresses =
      typeof rawAdresse === "string" ? JSON.parse(rawAdresse) : rawAdresse;
    const a = Array.isArray(adresses) ? adresses[0] : adresses;
    if (!a || typeof a !== "object") return "";
    const voie = cleanText(
      a.voie ??
        a.nom_voie ??
        [a.type_voie, a.libelle_voie].filter(Boolean).join(" ")
    );
    return cleanText(
      [
        a.numero_voie,
        voie,
        a.complement1,
        a.lieu_dit,
        a.code_postal,
        a.nom_commune,
      ]
        .filter(Boolean)
        .join(" ")
    );
  } catch {
    return "";
  }
}

export function isActiveSireneRecord(etab = {}, ent = {}) {
  const entEtat = cleanText(
    ent?.etat_administratif ?? ent?.etat_administratif_unite_legale ?? ""
  ).toUpperCase();
  if (entEtat !== "A") return false;
  if (cleanText(ent?.date_fermeture || ent?.date_cessation || "")) return false;

  const etabEtat = cleanText(
    etab?.etat_administratif ?? etab?.etat_administratif_etablissement ?? ""
  ).toUpperCase();
  if (etabEtat !== "A") return false;
  if (cleanText(etab?.date_fermeture || "")) return false;

  return true;
}

export function isClosedOsmTags(tags = {}) {
  if (!tags || typeof tags !== "object") return false;
  return Boolean(
    tags["disused:shop"] ||
      tags["abandoned:shop"] ||
      tags["demolished:shop"] ||
      tags["was:shop"] ||
      tags["disused:amenity"] ||
      tags["abandoned:amenity"] ||
      tags["demolished:amenity"] ||
      tags["was:amenity"] ||
      tags["disused:railway"] ||
      tags["abandoned:railway"] ||
      tags["demolished:railway"] ||
      tags["was:railway"] ||
      tags["disused:tourism"] ||
      tags["abandoned:tourism"] ||
      tags["demolished:tourism"] ||
      tags["was:tourism"] ||
      tags["disused:leisure"] ||
      tags["abandoned:leisure"] ||
      tags["demolished:leisure"] ||
      tags["was:leisure"] ||
      tags.disused === "yes" ||
      tags.abandoned === "yes" ||
      tags.closed === "yes" ||
      cleanText(tags.end_date || "")
  );
}
