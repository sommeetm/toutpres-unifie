"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  BookOpen,
  Building2,
  ChevronDown,
  Clock,
  Cross,
  ExternalLink,
  Info,
  LayoutGrid,
  LocateFixed,
  Mail,
  MapPin,
  Navigation,
  Phone,
  Plus,
  Search,
  Shield,
  Trash2,
  X,
} from "lucide-react";
import { supabase } from "@/lib/supabase";

type RattachementStatut =
  | "confirme"
  | "epci"
  | "a_verifier"
  | "non_confirme"
  | "inconnu";

type SourceInfo = string | { type?: string; url?: string };

interface ServiceItem {
  idService?: string;
  categorie: string;
  type?: string;
  famille?: string;
  sousType?: string | null;
  nom: string;
  adresse: string;
  implantationCommuneInsee?: string;
  implantationCommuneNom?: string;
  communeStrict?: boolean;
  perimetreDesserte?: string;
  telephone?: string | null;
  siteWeb?: string | null;
  imageUrl?: string | null;
  horaires?: string[];
  horairesTexte?: string | null;
  horairesOuverture?: string | string[] | null;
  collectiviteCompetente?: string;
  gestionnaire?: string;
  latitude?: number | null;
  longitude?: number | null;
  rattachement?: RattachementStatut;
  motifRattachement?: string;
  source?: SourceInfo;
  urlSource?: string;
  dateVerification?: string;
  fiabilite?: string;
  preuves?: string[];
}

interface SupabaseServiceRow {
  id: string;
  commune_insee: string | null;
  commune_nom: string;
  categorie: string;
  sous_type: string | null;
  nom: string;
  adresse: string | null;
  perimetre_desserte: string | null;
  telephone: string | null;
  site_web: string | null;
  horaires_texte: string | null;
  latitude: number | null;
  longitude: number | null;
}

interface DisplayServiceItem extends ServiceItem {
  communeOrigineNom: string;
  communeOrigineCp: string;
  communeOrigineInsee: string;
  niveauAffichage: 1 | 2 | 3;
  isIntercommunalManaged?: boolean;
  distanceDepuisSelectionKm?: number;
}

interface GroupementTerritoire {
  id?: string;
  nom: string;
  nature?: string;
  competences?: string[];
}

interface CommuneIndexItem {
  id: string;
  insee: string;
  nom: string;
  codePostal: string;
  epciCode?: string;
  epciNom?: string;
  groupements?: GroupementTerritoire[];
  population?: number;
  secteur?: string;
  lat: number;
  lon: number;
}

interface CommuneDetailPayload {
  insee: string;
  nom: string;
  codePostal: string;
  epciCode?: string | null;
  epciNom?: string | null;
  lat: number;
  lon: number;
  services: ServiceItem[];
}

interface EpciTerritoire {
  code: string;
  nom: string;
  nature?: string;
  communesMembresInsee?: string[];
  competences?: string[];
  servicesIntercommunaux?: ServiceItem[];
}

interface TerritoireIndexPayload {
  updatedAt: string;
  departement: {
    code: string;
    nom: string;
    totalCommunes: number;
  };
  communes: CommuneIndexItem[];
  epcis?: Record<string, EpciTerritoire>;
}

const SERVICES_PAGE_SIZE = 12;

const DISTANCE_OPTIONS: { value: number | null; label: string; shortLabel: string }[] = [
  { value: null, label: "Tous", shortLabel: "Tous" },
  { value: 5, label: "≤ 5 km", shortLabel: "5 km" },
  { value: 10, label: "≤ 10 km", shortLabel: "10 km" },
  { value: 20, label: "≤ 20 km", shortLabel: "20 km" },
  { value: 30, label: "≤ 30 km", shortLabel: "30 km" },
];

const QUICK_CATEGORIES = [
  { id: "ALL", label: "Tous les services" },
  { id: "Mairie & démarches", label: "Mairie & quartiers" },
  { id: "Déchèterie", label: "Déchèterie" },
  {
    id: "Service public & France Services",
    label: "Service public & France Services",
  },
  { id: "Police & Gendarmerie", label: "Police & Gendarmerie" },
  { id: "La Poste", label: "La Poste" },
  { id: "Santé & urgences", label: "Santé" },
  { id: "Tourisme", label: "Tourisme" },
  { id: "Culture", label: "Culture" },
];

const SYNONYM_GROUPS: string[][] = [
  [
    "decheterie",
    "dechetter",
    "dechets",
    "dechet",
    "environnement",
    "ordures",
    "recyclage",
  ],
  [
    "gendarmerie",
    "commissariat",
    "police",
    "police municipale",
    "securite",
    "brigade",
  ],
  [
    "mairie",
    "quartier",
    "annexe",
    "antenne",
    "demarches",
    "etat civil",
    "hotel de ville",
  ],
  [
    "bibliotheque",
    "mediatheque",
    "bibliobus",
    "point lecture",
    "culture",
    "musee",
    "cinema",
    "theatre",
    "livres",
  ],
  ["poste", "courrier", "postal", "colis", "agence postale", "relais poste"],
  [
    "tourisme",
    "syndicat d'initiative",
    "accueil",
    "office de tourisme",
    "maison du tourisme",
    "chambres d'hotes",
    "gite",
    "hotel",
    "camping",
  ],
  [
    "service public",
    "france services",
    "msap",
    "aide aux demarches",
    "administration",
    "prefecture",
    "impots",
    "caf",
    "cpam",
    "france travail",
  ],
  [
    "sante",
    "urgences",
    "hopital",
    "clinique",
    "maison de sante",
    "medecin",
    "pharmacie",
  ],
];

const UPPER_ACRONYMS = new Set([
  "EPCI",
  "CC",
  "CA",
  "CU",
  "SNCF",
  "RATP",
  "CHU",
  "CHS",
  "EHPAD",
  "MSAP",
  "INSEE",
  "CPAM",
  "CAF",
  "URSSAF",
  "ZAC",
  "RN",
  "RD",
  "CD",
]);

const LOWER_WORDS = new Set([
  "le",
  "la",
  "les",
  "un",
  "une",
  "des",
  "du",
  "de",
  "d",
  "l",
  "au",
  "aux",
  "a",
  "en",
  "sur",
  "sous",
  "dans",
  "par",
  "pour",
  "avec",
  "et",
  "ou",
]);

const focusClass =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

function getBasePath(): string {
  return (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/$/, "");
}

function formatDisplayTitle(raw?: string | null): string {
  const cleaned = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!cleaned) return "";

  const isAllUpper =
    cleaned === cleaned.toUpperCase() && /[A-ZÀ-ÖØ-Þ]/.test(cleaned);

  const fixPart = (part: string, isFirst: boolean, isLast: boolean): string => {
    const upper = part.toUpperCase();
    if (UPPER_ACRONYMS.has(upper)) return upper;

    const base = isAllUpper ? part.toLowerCase() : part;
    const normWord = base
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();

    if (!isFirst && !isLast && LOWER_WORDS.has(normWord)) {
      return base.toLowerCase();
    }
    return base.charAt(0).toUpperCase() + base.slice(1);
  };

  const out = cleaned
    .split(/\s+/)
    .map((token, idx, arr) => {
      const isFirst = idx === 0;
      const isLast = idx === arr.length - 1;
      const elision = token.match(/^([a-zA-ZÀ-ÿ]+['’])(.+)$/);
      if (elision) {
        const prefix = elision[1];
        const rest = elision[2];
        const prefixNorm = prefix
          .slice(0, -1)
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase();
        const fixedPrefix =
          !isFirst && LOWER_WORDS.has(prefixNorm)
            ? `${prefixNorm}${prefix.slice(-1)}`
            : `${prefix.charAt(0).toUpperCase()}${prefix.slice(1).toLowerCase()}`;
        const fixedRest = rest
          .split("-")
          .map((p, pIdx, pArr) =>
            fixPart(p, false, isLast && pIdx === pArr.length - 1)
          )
          .join("-");
        return `${fixedPrefix}${fixedRest}`;
      }

      return token
        .split("-")
        .map((p, pIdx, pArr) =>
          fixPart(p, isFirst && pIdx === 0, isLast && pIdx === pArr.length - 1)
        )
        .join("-");
    })
    .join(" ");

  return out.charAt(0).toUpperCase() + out.slice(1);
}

function isNonServiceNaturalArea(srv: ServiceItem): boolean {
  const normFam = normalizeSearch(srv.famille || srv.type || "");
  const normSousType = normalizeSearch(srv.sousType || "");
  const normNom = normalizeSearch(srv.nom);
  if (normFam === "nature" || normSousType === "espace nature") return true;
  if (
    /\b(reserve naturelle|espace naturel sensible)\b/.test(normNom) &&
    !/\b(office|maison du tourisme|maison de la baie|camping|gite|hotel|chambres? d hotes?)\b/.test(
      normNom
    )
  ) {
    return true;
  }
  return false;
}

function resolveSousType(srv: ServiceItem): string | null {
  if (srv.sousType && srv.sousType.trim()) {
    return formatDisplayTitle(srv.sousType);
  }
  const normCat = normalizeSearch(srv.categorie);
  if (normCat.includes("tourisme")) {
    return "Lieu touristique";
  }
  return null;
}

function formatCleanAddress(raw?: string | null): string {
  if (!raw) return "";
  const trimmed = String(raw).trim();
  if (!trimmed) return "";

  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      const formatted = list
        .map((entry) => {
          if (!entry || typeof entry !== "object") return "";
          return [
            entry.numero_voie,
            entry.type_voie,
            entry.nom_voie,
            entry.complement1,
            entry.complement2,
            entry.code_postal,
            entry.nom_commune,
          ]
            .filter((part) => typeof part === "string" && part.trim().length > 0)
            .join(" ")
            .trim();
        })
        .filter(Boolean)
        .join(" — ");

      if (formatted) {
        return formatted.replace(/\s+/g, " ").trim();
      }
    } catch {
      // ignore
    }
  }

  return trimmed.replace(/\s+/g, " ").trim();
}

function distanceKm(
  lat1?: number | null,
  lon1?: number | null,
  lat2?: number | null,
  lon2?: number | null
): number {
  if (
    typeof lat1 !== "number" ||
    typeof lon1 !== "number" ||
    typeof lat2 !== "number" ||
    typeof lon2 !== "number"
  ) {
    return Number.POSITIVE_INFINITY;
  }
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatDistanceLabel(km?: number): string | null {
  if (typeof km !== "number" || !Number.isFinite(km) || km < 0.1) return null;
  if (km < 1) {
    return `${Math.round(km * 1000)} m`;
  }
  return `${km.toFixed(1).replace(".", ",")} km`;
}

function normalizeSearch(str: string): string {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/dechetterr+/g, "decheter")
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeCategoryKey(cat: string): string {
  const norm = normalizeSearch(cat);
  if (!norm) return "";
  if (norm === "all") return "all";
  if (norm.includes("decheter") || norm.includes("recycl")) {
    return "decheterie";
  }
  if (norm.includes("sante") || norm.includes("urgence")) {
    return "sante";
  }
  if (norm.includes("gendarmerie") || norm.includes("police")) {
    return "gendarmerie";
  }
  if (norm.includes("tourisme")) {
    return "tourisme";
  }
  if (norm.includes("mairie")) {
    return "mairie";
  }
  if (
    norm.includes("bibliotheque") ||
    norm.includes("mediatheque") ||
    norm.includes("culture")
  ) {
    return "bibliotheque-culture";
  }
  if (norm.includes("service public") || norm.includes("france services")) {
    return "service-public-france-services";
  }
  return norm.replace(/s\b/g, "");
}

function serviceMatchesCategory(
  serviceCategorie: string,
  filterCategory: string
): boolean {
  if (!filterCategory || filterCategory === "ALL") return true;
  const srvKey = normalizeCategoryKey(serviceCategorie);
  const filterKey = normalizeCategoryKey(filterCategory);
  if (!srvKey || !filterKey) return false;
  if (srvKey === filterKey) return true;
  return srvKey.startsWith(filterKey) || filterKey.startsWith(srvKey);
}

function getServiceCanonicalKey(
  srv: ServiceItem,
  fallbackIndex = 0
): string {
  const nomKey = normalizeSearch(srv.nom) || "service";
  const addrKey = normalizeSearch(formatCleanAddress(srv.adresse));
  const inseeKey = (srv.implantationCommuneInsee || "").trim() || "sans-insee";
  if (addrKey) {
    return `${nomKey}|${addrKey}|${inseeKey}`;
  }
  if (srv.idService && srv.idService.trim()) {
    return `${nomKey}|${inseeKey}|${srv.idService.trim()}`;
  }
  return `${nomKey}|${inseeKey}|${normalizeSearch(
    srv.telephone || ""
  )}|${normalizeSearch(srv.siteWeb || "")}|${fallbackIndex}`;
}

function expandTokenWithSynonyms(token: string): string[] {
  const clean = normalizeSearch(token);
  if (!clean) return [];
  const expanded = new Set<string>([clean]);

  for (const group of SYNONYM_GROUPS) {
    const normalizedGroup = group.map((g) => normalizeSearch(g));
    if (normalizedGroup.some((g) => g.startsWith(clean))) {
      for (const g of normalizedGroup) {
        expanded.add(g);
      }
    }
  }

  return Array.from(expanded);
}

function includesTermAsWord(haystack: string, term: string): boolean {
  const cleanTerm = normalizeSearch(term);
  if (!cleanTerm) return false;

  const words = haystack.split(/[\s-]+/).filter(Boolean);

  if (/^\d+$/.test(cleanTerm)) {
    return words.some((w) => /^\d+$/.test(w) && w.startsWith(cleanTerm));
  }

  const termWords = cleanTerm.split(" ").filter(Boolean);
  return termWords.every((tw) => words.some((w) => w.startsWith(tw)));
}

function matchesQueryTokens(haystack: string, rawQuery: string): boolean {
  const normQuery = normalizeSearch(rawQuery);
  if (!normQuery) return true;
  if (includesTermAsWord(haystack, normQuery)) return true;

  const tokens = normQuery.split(" ").filter(Boolean);
  return tokens.every((tok) => {
    const variants = expandTokenWithSynonyms(tok);
    return variants.some((v) => includesTermAsWord(haystack, v));
  });
}

function dedupeDisplayServices(
  items: DisplayServiceItem[]
): DisplayServiceItem[] {
  const seen = new Set<string>();
  const out: DisplayServiceItem[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const key = getServiceCanonicalKey(item, i);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }

  return out;
}

function normalizeExternalUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return trimmed;
  }
  try {
    const parsed = JSON.parse(trimmed);
    const val = Array.isArray(parsed) ? parsed[0]?.valeur : parsed?.valeur;
    if (
      typeof val === "string" &&
      (val.startsWith("http://") || val.startsWith("https://"))
    ) {
      return val;
    }
  } catch {
    // ignore
  }
  return null;
}

function buildDirectionsUrl(
  serviceName: string,
  address?: string
): string | null {
  const cleanAddress = formatCleanAddress(address);
  const query = cleanAddress
    ? `${serviceName}, ${cleanAddress}`
    : (serviceName || "").trim();
  if (!query) return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
    query
  )}`;
}

function renderHoraireLigne(ligne: string) {
  const sepIndex = ligne.indexOf(" : ");
  if (sepIndex > 0) {
    const jour = ligne.slice(0, sepIndex).trim();
    const heures = ligne.slice(sepIndex + 3).trim();
    return (
      <>
        <span className="font-bold text-ink">{jour}</span>
        <span className="text-ink-soft"> : </span>
        <span className="text-ink-soft">{heures}</span>
      </>
    );
  }
  return <span className="text-ink-soft">{ligne}</span>;
}

function getCategoryVisual(categorie: string) {
  const key = normalizeCategoryKey(categorie);

  if (key === "all") {
    return {
      bg: "bg-primary-tint",
      text: "text-primary",
      Icon: LayoutGrid,
    };
  }
  if (key.includes("mairie")) {
    return {
      bg: "bg-cat-mairie-tint",
      text: "text-cat-mairie",
      Icon: Building2,
    };
  }
  if (key.includes("decheter")) {
    return {
      bg: "bg-cat-dechet-tint",
      text: "text-cat-dechet",
      Icon: Trash2,
    };
  }
  if (key.includes("sante")) {
    return {
      bg: "bg-cat-sante-tint",
      text: "text-cat-sante",
      Icon: Cross,
    };
  }
  if (key.includes("poste")) {
    return {
      bg: "bg-cat-poste-tint",
      text: "text-cat-poste",
      Icon: Mail,
    };
  }
  if (key.includes("gendarmerie") || key.includes("police")) {
    return {
      bg: "bg-cat-ordre-tint",
      text: "text-cat-ordre",
      Icon: Shield,
    };
  }
  if (key.includes("service-public") || key.includes("france")) {
    return {
      bg: "bg-cat-services-tint",
      text: "text-cat-services",
      Icon: Info,
    };
  }
  if (key.includes("bibliotheque") || key.includes("culture")) {
    return {
      bg: "bg-cat-culture-tint",
      text: "text-cat-culture",
      Icon: BookOpen,
    };
  }
  return {
    bg: "bg-territoire-tint",
    text: "text-territoire",
    Icon: MapPin,
  };
}

function HorairesAccordion({
  horaires,
  horairesTexte,
  horairesOuverture,
}: {
  horaires?: string[];
  horairesTexte?: string | null;
  horairesOuverture?: string | string[] | null;
}) {
  const structuredFromFallback = Array.isArray(horairesOuverture)
    ? horairesOuverture
    : [];
  const structured =
    Array.isArray(horaires) && horaires.length > 0
      ? horaires
      : structuredFromFallback;

  const fallbackText =
    typeof horairesOuverture === "string" ? horairesOuverture : "";
  const rawText = (horairesTexte || fallbackText || "").trim();
  const splitLines =
    structured.length === 0 && rawText.includes(" · ")
      ? rawText
          .split(" · ")
          .map((s) => s.trim())
          .filter(Boolean)
      : structured;

  const hasStructured = splitLines.length > 0;
  if (!hasStructured && !rawText) return null;

  return (
    <details className="pt-1 group">
      <summary
        className={`min-h-11 inline-flex items-center gap-1.5 px-3 py-2 rounded-control bg-sable hover:bg-primary-tint border border-line text-small font-display font-bold text-ink transition cursor-pointer list-none ${focusClass}`}
      >
        <span className="w-2 h-2 rounded-full bg-ok shrink-0" aria-hidden />
        <Clock className="w-4 h-4 text-territoire shrink-0" aria-hidden />
        <span>Horaires d&apos;ouverture</span>
        <ChevronDown
          className="w-4 h-4 text-ink-soft transition-transform duration-200 group-open:rotate-180"
          aria-hidden
        />
      </summary>

      {hasStructured ? (
        <ul className="mt-2 rounded-control bg-sable border border-line px-3.5 py-2.5 space-y-1 text-small text-ink-soft">
          {splitLines.map((ligne, i) => (
            <li key={i} className="leading-snug">
              {renderHoraireLigne(ligne)}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 rounded-control bg-sable border border-line px-3.5 py-2.5 text-small text-ink-soft leading-snug">
          {rawText}
        </p>
      )}
    </details>
  );
}

function DetailsAccordion({
  communeImplantation,
  implantationCommuneInsee,
  gestionnaire,
  sourceText,
  sourceUrl,
}: {
  communeImplantation?: string;
  implantationCommuneInsee?: string;
  gestionnaire?: string;
  sourceText?: string;
  sourceUrl?: string | null;
}) {
  if (!communeImplantation && !gestionnaire && !sourceText) return null;

  return (
    <details className="group">
      <summary
        className={`min-h-11 inline-flex items-center gap-1.5 px-3 py-2 rounded-control bg-sable hover:bg-primary-tint border border-line text-small font-display font-bold text-ink-soft transition cursor-pointer list-none ${focusClass}`}
      >
        <span>Détails</span>
        <ChevronDown
          className="w-4 h-4 text-ink-soft transition-transform duration-200 group-open:rotate-180"
          aria-hidden
        />
      </summary>

      <div className="mt-2 rounded-control bg-sable border border-line px-3.5 py-2.5 text-small text-ink-soft space-y-1">
        {communeImplantation && (
          <p>
            <span>Implantation :</span>{" "}
            <strong className="text-ink">
              {formatDisplayTitle(communeImplantation)}
              {implantationCommuneInsee ? ` (${implantationCommuneInsee})` : ""}
            </strong>
          </p>
        )}
        {gestionnaire && (
          <p>
            <span>Gestionnaire :</span>{" "}
            <strong className="text-ink">{formatDisplayTitle(gestionnaire)}</strong>
          </p>
        )}
        {sourceText && (
          <p className="text-small text-ink-soft">
            Source :{" "}
            {sourceUrl ? (
              <a
                href={sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={`underline text-primary hover:text-ink rounded ${focusClass}`}
              >
                {sourceText}
              </a>
            ) : (
              sourceText
            )}
          </p>
        )}
      </div>
    </details>
  );
}

function ServiceCard({ srv }: { srv: DisplayServiceItem }) {
  const [imgFailed, setImgFailed] = useState(false);
  const displayTitle = formatDisplayTitle(srv.nom);
  const displaySousType = resolveSousType(srv);
  const cleanUrl = normalizeExternalUrl(srv.siteWeb);
  const thumbUrl = !imgFailed ? normalizeExternalUrl(srv.imageUrl) : null;
  const cleanAddress = formatCleanAddress(srv.adresse);
  const directionsUrl = buildDirectionsUrl(displayTitle, cleanAddress);
  const communeImplantation =
    srv.implantationCommuneNom || srv.communeOrigineNom || "";
  const distLabel = formatDistanceLabel(srv.distanceDepuisSelectionKm);
  const { bg, text, Icon } = getCategoryVisual(srv.categorie);

  const sourceText =
    typeof srv.source === "string"
      ? srv.source
      : srv.source && typeof srv.source === "object"
        ? srv.source.type || ""
        : "";

  const sourceUrl =
    typeof srv.source === "object" && srv.source !== null
      ? normalizeExternalUrl(srv.source.url)
      : normalizeExternalUrl(srv.urlSource);

  return (
    <article className="rounded-card bg-surface border border-line p-5 shadow-card space-y-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          {thumbUrl ? (
            <img
              src={thumbUrl}
              alt={displayTitle}
              loading="lazy"
              decoding="async"
              onError={() => setImgFailed(true)}
              className="w-14 h-14 rounded-[14px] object-cover border border-line shrink-0 bg-sable"
            />
          ) : (
            <span
              className={`w-11 h-11 rounded-[14px] ${bg} ${text} flex items-center justify-center shrink-0`}
            >
              <Icon className="w-5 h-5" aria-hidden />
            </span>
          )}
          <div className="min-w-0">
            <h3 className="font-display text-card font-bold text-ink leading-snug">
              {displayTitle}
            </h3>
            {displaySousType && (
              <p className="text-small font-semibold text-territoire mt-0.5">
                {displaySousType}
              </p>
            )}
            {cleanAddress && (
              <p className="text-small text-ink-soft mt-0.5">{cleanAddress}</p>
            )}
          </div>
        </div>

        <span className="px-3 py-1 rounded-full bg-primary-tint text-primary text-[13px] font-display font-bold shrink-0">
          {distLabel ?? "Sur place"}
        </span>
      </div>

      <HorairesAccordion
        horaires={srv.horaires}
        horairesTexte={srv.horairesTexte}
        horairesOuverture={srv.horairesOuverture}
      />

      {(srv.telephone || directionsUrl) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-0.5">
          {srv.telephone && (
            <a
              href={`tel:${srv.telephone.replace(/\s+/g, "")}`}
              className={`min-h-12 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-control bg-primary text-white text-small font-display font-bold hover:brightness-110 transition ${focusClass}`}
            >
              <Phone className="w-4 h-4 shrink-0" aria-hidden />
              <span>Appeler</span>
            </a>
          )}
          {directionsUrl && (
            <a
              href={directionsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={`min-h-12 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-control bg-primary-tint text-primary text-small font-display font-bold hover:opacity-95 transition ${focusClass}`}
            >
              <Navigation className="w-4 h-4 shrink-0" aria-hidden />
              <span>Itinéraire</span>
            </a>
          )}
        </div>
      )}

      {(cleanUrl || communeImplantation || srv.gestionnaire || sourceText) && (
        <div className="pt-2 border-t border-line flex flex-wrap items-center gap-4 text-small">
          {cleanUrl && (
            <a
              href={cleanUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={`min-h-11 inline-flex items-center gap-1 font-semibold text-primary hover:underline rounded ${focusClass}`}
            >
              <span>Site officiel</span>
              <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden />
            </a>
          )}
          <DetailsAccordion
            communeImplantation={communeImplantation}
            implantationCommuneInsee={srv.implantationCommuneInsee}
            gestionnaire={srv.gestionnaire}
            sourceText={sourceText}
            sourceUrl={sourceUrl}
          />
        </div>
      )}
    </article>
  );
}

export default function TerritoireSommePage() {
  const [indexData, setIndexData] = useState<TerritoireIndexPayload | null>(null);
  const [selectedId, setSelectedId] = useState<string>("");
  const [communeDetail, setCommuneDetail] = useState<CommuneDetailPayload | null>(null);
  const [communeLoading, setCommuneLoading] = useState<boolean>(false);
  const [communeError, setCommuneError] = useState<string | null>(null);

  const [communeQuery, setCommuneQuery] = useState<string>("");
  const [serviceQuery, setServiceQuery] = useState<string>("");
  const [selectedCategory, setSelectedCategory] = useState<string>("ALL");
  const [maxDistanceKm, setMaxDistanceKm] = useState<number | null>(5);
  const [visibleCount, setVisibleCount] = useState<number>(SERVICES_PAGE_SIZE);

  const [userCoords, setUserCoords] = useState<{
    lat: number;
    lon: number;
  } | null>(null);
  const [geoLoading, setGeoLoading] = useState<boolean>(false);
  const [geoInfo, setGeoInfo] = useState<string | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const communeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setVisibleCount(SERVICES_PAGE_SIZE);
  }, [selectedId, selectedCategory, serviceQuery, maxDistanceKm, userCoords]);

  useEffect(() => {
    const controller = new AbortController();
    const basePath = getBasePath();
    fetch(`${basePath}/data/somme/index.json`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((res) => {
        if (!res.ok) throw new Error("Données territoriales indisponibles");
        return res.json();
      })
      .then((json: TerritoireIndexPayload) => {
        setIndexData(json);
      })
      .catch((e) => {
        if (e?.name === "AbortError") return;
        setError(e.message);
      });

    return () => controller.abort();
  }, []);

  const commune = useMemo(() => {
    if (!indexData || !selectedId) return null;
    return indexData.communes.find((c) => c.id === selectedId) ?? null;
  }, [indexData, selectedId]);

  const communeByInsee = useMemo(() => {
    const map = new Map<string, CommuneIndexItem>();
    for (const c of indexData?.communes || []) {
      map.set(c.insee, c);
    }
    return map;
  }, [indexData]);

  useEffect(() => {
    if (communeAbortRef.current) {
      communeAbortRef.current.abort();
      communeAbortRef.current = null;
    }

    if (!commune) {
      setCommuneDetail(null);
      setCommuneLoading(false);
      setCommuneError(null);
      return;
    }

    const controller = new AbortController();
    communeAbortRef.current = controller;
    setCommuneLoading(true);
    setCommuneError(null);

    const basePath = getBasePath();

    Promise.all([
      fetch(`${basePath}/data/somme/communes/${commune.insee}.json`, {
        cache: "no-store",
        signal: controller.signal,
      }).then((res) => {
        if (!res.ok) {
          throw new Error(`Impossible de charger les services de ${commune.nom}`);
        }
        return res.json() as Promise<CommuneDetailPayload>;
      }),
      (async (): Promise<SupabaseServiceRow[]> => {
        if (!supabase) return [];
        try {
          const { data: dbRows, error: dbError } = await supabase
            .from("territoire_services")
            .select(
              "id, commune_insee, commune_nom, categorie, sous_type, nom, adresse, perimetre_desserte, telephone, site_web, horaires_texte, latitude, longitude"
            )
            .eq("commune_insee", commune.insee)
            .eq("status", "published");

          if (dbError) return [];
          return (dbRows || []) as SupabaseServiceRow[];
        } catch {
          return [];
        }
      })(),
    ])
      .then(([json, dbRows]) => {
        if (controller.signal.aborted) return;

        const extraServices: ServiceItem[] = dbRows.map((row) => ({
          idService: row.id,
          categorie: row.categorie,
          sousType: row.sous_type,
          nom: row.nom,
          adresse: row.adresse || "",
          implantationCommuneInsee: row.commune_insee || commune.insee,
          implantationCommuneNom: row.commune_nom || commune.nom,
          perimetreDesserte: row.perimetre_desserte || undefined,
          telephone: row.telephone,
          siteWeb: row.site_web,
          horairesTexte: row.horaires_texte,
          latitude: row.latitude,
          longitude: row.longitude,
          source: "Contribution locale vérifiée",
        }));

        setCommuneDetail({
          ...json,
          services: [...(json.services || []), ...extraServices],
        });
        setCommuneLoading(false);
      })
      .catch((e) => {
        if (e?.name === "AbortError") return;
        setCommuneError(e.message);
        setCommuneLoading(false);
      });

    return () => controller.abort();
  }, [commune]);

  const activeEpci = useMemo(() => {
    if (!indexData || !commune?.epciCode) return null;
    return indexData.epcis?.[commune.epciCode] ?? null;
  }, [indexData, commune]);

  const communeSuggestions = useMemo(() => {
    if (!indexData) return [];
    const norm = normalizeSearch(communeQuery);
    if (norm.length < 2) return [];
    return indexData.communes
      .filter((c) =>
        includesTermAsWord(
          normalizeSearch(`${c.nom} ${c.codePostal} ${c.insee}`),
          norm
        )
      )
      .slice(0, 8);
  }, [indexData, communeQuery]);

  const matchesServiceFilters = (srv: ServiceItem) => {
    if (isNonServiceNaturalArea(srv)) {
      return false;
    }
    if (!serviceMatchesCategory(srv.categorie, selectedCategory)) {
      return false;
    }
    if (serviceQuery.trim().length > 0) {
      const cleanAddr = formatCleanAddress(srv.adresse);
      const haystack = normalizeSearch(
        `${srv.categorie} ${resolveSousType(srv) || ""} ${srv.nom} ${cleanAddr} ${
          srv.implantationCommuneNom || ""
        } ${srv.perimetreDesserte || ""} ${srv.collectiviteCompetente || ""} ${
          srv.gestionnaire || ""
        }`
      );
      return matchesQueryTokens(haystack, serviceQuery);
    }
    return true;
  };

  const communeServices = useMemo(() => {
    if (!commune || !communeDetail || communeDetail.insee !== commune.insee) {
      return [] as DisplayServiceItem[];
    }

    const refLat = userCoords?.lat ?? commune.lat;
    const refLon = userCoords?.lon ?? commune.lon;

    const rawInterco = activeEpci?.servicesIntercommunaux || [];
    const intercoKeys = new Set<string>();
    for (let i = 0; i < rawInterco.length; i++) {
      intercoKeys.add(getServiceCanonicalKey(rawInterco[i], i));
    }

    const directItems: DisplayServiceItem[] = [];
    for (let i = 0; i < (communeDetail.services || []).length; i++) {
      const srv = communeDetail.services[i];
      if (!matchesServiceFilters(srv)) continue;

      const implInsee = srv.implantationCommuneInsee || commune.insee;
      const implCommune = communeByInsee.get(implInsee);
      const targetLat =
        typeof srv.latitude === "number"
          ? srv.latitude
          : (implCommune?.lat ?? commune.lat);
      const targetLon =
        typeof srv.longitude === "number"
          ? srv.longitude
          : (implCommune?.lon ?? commune.lon);

      const isOnCommune = implInsee === commune.insee;
      const distKm =
        !userCoords && isOnCommune
          ? 0
          : distanceKm(refLat, refLon, targetLat, targetLon);

      if (typeof maxDistanceKm === "number") {
        if (!Number.isFinite(distKm) || distKm > maxDistanceKm) {
          continue;
        }
      }

      directItems.push({
        ...srv,
        implantationCommuneInsee: implInsee,
        implantationCommuneNom:
          srv.implantationCommuneNom || implCommune?.nom || commune.nom,
        communeOrigineNom: commune.nom,
        communeOrigineCp: commune.codePostal,
        communeOrigineInsee: commune.insee,
        niveauAffichage: 1,
        isIntercommunalManaged: intercoKeys.has(
          getServiceCanonicalKey(srv, i)
        ),
        distanceDepuisSelectionKm: distKm,
      });
    }

    const deduped = dedupeDisplayServices(directItems);

    deduped.sort((a, b) => {
      const dA = a.distanceDepuisSelectionKm ?? Number.POSITIVE_INFINITY;
      const dB = b.distanceDepuisSelectionKm ?? Number.POSITIVE_INFINITY;
      if (Math.abs(dA - dB) > 0.05) {
        return dA - dB;
      }
      return formatDisplayTitle(a.nom).localeCompare(
        formatDisplayTitle(b.nom),
        "fr"
      );
    });

    return deduped;
  }, [
    commune,
    communeDetail,
    communeByInsee,
    activeEpci,
    userCoords,
    selectedCategory,
    serviceQuery,
    maxDistanceKm,
  ]);

  const visibleServices = useMemo(
    () => communeServices.slice(0, visibleCount),
    [communeServices, visibleCount]
  );

  const remainingCount = Math.max(0, communeServices.length - visibleCount);

  const activeDistanceIdx = Math.max(
    0,
    DISTANCE_OPTIONS.findIndex((opt) => opt.value === maxDistanceKm)
  );
  const activeDistanceOption =
    DISTANCE_OPTIONS[activeDistanceIdx] ?? DISTANCE_OPTIONS[0];
  const distancePct =
    DISTANCE_OPTIONS.length > 1
      ? (activeDistanceIdx / (DISTANCE_OPTIONS.length - 1)) * 100
      : 0;

  function handleSelectCommune(id: string) {
    setSelectedId(id);
    setCommuneQuery("");
    setServiceQuery("");
    setMaxDistanceKm(5);
    setUserCoords(null);
    setGeoInfo(null);
  }

  function handleResetAll() {
    if (communeAbortRef.current) {
      communeAbortRef.current.abort();
      communeAbortRef.current = null;
    }
    setSelectedId("");
    setCommuneDetail(null);
    setCommuneError(null);
    setCommuneQuery("");
    setServiceQuery("");
    setSelectedCategory("ALL");
    setMaxDistanceKm(5);
    setUserCoords(null);
    setGeoInfo(null);
    setGeoError(null);
  }

  function selectCommuneByCoords(lat: number, lon: number) {
    if (!indexData) return;
    let nearest: CommuneIndexItem | null = null;
    let minDist = Infinity;

    for (const c of indexData.communes) {
      const d = distanceKm(lat, lon, c.lat, c.lon);
      if (d < minDist) {
        minDist = d;
        nearest = c;
      }
    }

    if (nearest) {
      setUserCoords({ lat, lon });
      setSelectedId(nearest.id);
      setCommuneQuery("");
      setServiceQuery("");
      setMaxDistanceKm(5);
      setGeoInfo(
        `Commune sélectionnée par position : ${nearest.nom} (${nearest.codePostal})`
      );
    }
  }

  async function fallbackIpGeolocation() {
    try {
      const res = await fetch("https://ipwho.is/");
      if (!res.ok) throw new Error("IP geoloc indisponible");
      const json = await res.json();
      if (
        json?.success &&
        typeof json.latitude === "number" &&
        typeof json.longitude === "number"
      ) {
        selectCommuneByCoords(json.latitude, json.longitude);
        return true;
      }
    } catch {
      // ignore
    }
    return false;
  }

  function handleLocateMe() {
    setGeoError(null);
    setGeoInfo(null);
    if (!indexData) return;

    if (typeof window === "undefined" || !("geolocation" in navigator)) {
      setGeoLoading(true);
      fallbackIpGeolocation().then((ok) => {
        setGeoLoading(false);
        if (!ok) {
          setGeoError(
            "La géolocalisation n'est pas prise en charge par ce navigateur."
          );
        }
      });
      return;
    }

    setGeoLoading(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGeoLoading(false);
        selectCommuneByCoords(pos.coords.latitude, pos.coords.longitude);
      },
      async (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          setGeoLoading(false);
          setGeoError(
            "Accès à la position refusé. Autorisez la localisation ou saisissez votre commune ci-dessus."
          );
          return;
        }
        const ok = await fallbackIpGeolocation();
        setGeoLoading(false);
        if (!ok) {
          setGeoError(
            "Position GPS/Wi-Fi indisponible. Saisissez le nom de votre commune ci-dessus."
          );
        }
      },
      { enableHighAccuracy: false, timeout: 20000, maximumAge: 600000 }
    );
  }

  const hasActiveServiceFilter =
    selectedCategory !== "ALL" ||
    serviceQuery.trim().length > 0 ||
    maxDistanceKm !== null;

  return (
    <div className="bg-sable text-ink font-sans">
      <section className="bg-surface border-b border-line">
        <div className="max-w-6xl mx-auto px-4 py-4 sm:py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-h1 sm:text-4xl font-extrabold tracking-tight text-ink leading-tight">
              Les services près de chez vous
            </h1>
            <p className="text-body text-ink-soft mt-1 max-w-2xl leading-relaxed">
              Mairies, santé, services, démarches… retrouvez tous les services du quotidien près de chez vous.
            </p>
          </div>

          <div className="flex flex-col items-start sm:items-end gap-1 shrink-0 w-fit self-start sm:self-end">
            <span className="text-[12px] text-ink-soft leading-tight">
              Vous êtes un professionnel ou une association ?
            </span>
            <Link
              href="/territoire/proposer/"
              className={`min-h-10 w-fit inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-amber hover:brightness-95 text-white text-small font-display font-bold transition shrink-0 shadow-xs ${focusClass}`}
            >
              <Plus className="w-4 h-4 shrink-0" aria-hidden />
              <span>Proposer votre service</span>
            </Link>
          </div>
        </div>
      </section>

      <div className="max-w-6xl mx-auto px-4 py-6 sm:py-8 space-y-6">
        {error && (
          <div className="rounded-card bg-surface border-2 border-danger p-6 text-body text-danger font-semibold shadow-card">
            {error}
          </div>
        )}

        {!indexData && !error && (
          <div className="rounded-card bg-surface border border-line p-8 text-body font-semibold text-ink shadow-card">
            Chargement des communes de la Somme...
          </div>
        )}

        {indexData && (
          <>
            <section className="space-y-5">
              <div className="space-y-2">
                {commune ? (
                  <div className="min-h-14 w-full rounded-full bg-surface border border-line px-5 py-2.5 shadow-card flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <MapPin
                        className="w-5 h-5 text-territoire shrink-0"
                        aria-hidden
                      />
                      <div className="min-w-0">
                        <p className="font-display text-[17px] leading-tight font-bold text-ink truncate">
                          {formatDisplayTitle(commune.nom)}
                        </p>
                        <p className="text-[13px] text-ink-soft truncate">
                          {commune.codePostal} · Somme (80) · INSEE {commune.insee}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={handleResetAll}
                      className={`min-h-11 px-3.5 rounded-full text-small font-display font-bold text-primary hover:bg-primary-tint transition shrink-0 cursor-pointer ${focusClass}`}
                    >
                      Changer
                    </button>
                  </div>
                ) : (
                  <div className="min-h-14 w-full rounded-full bg-surface border border-line px-5 py-2.5 shadow-card flex items-center gap-3">
                    <MapPin
                      className="w-5 h-5 text-territoire shrink-0"
                      aria-hidden
                    />
                    <div>
                      <p className="font-display text-[17px] leading-tight font-bold text-ink">
                        Aucune commune choisie
                      </p>
                      <p className="text-[13px] text-ink-soft">
                        Saisissez un nom, code postal ou code INSEE, ou géolocalisez-vous
                      </p>
                    </div>
                  </div>
                )}

                {commune &&
                  (commune.epciNom ||
                    (commune.groupements && commune.groupements.length > 0)) && (
                    <details className="rounded-control bg-surface border border-line px-4 py-2.5 shadow-card group">
                      <summary
                        className={`min-h-11 flex items-center justify-between gap-2 text-small font-display font-bold text-ink cursor-pointer list-none ${focusClass}`}
                      >
                        <span>Détails du territoire</span>
                        <ChevronDown
                          className="w-4 h-4 text-ink-soft transition-transform duration-200 group-open:rotate-180"
                          aria-hidden
                        />
                      </summary>
                      <div className="pt-2 mt-1 border-t border-line space-y-1.5 text-small text-ink-soft">
                        {commune.epciNom && (
                          <p>
                            Communauté de communes / EPCI :{" "}
                            <strong className="text-ink">
                              {formatDisplayTitle(commune.epciNom)}
                            </strong>
                          </p>
                        )}
                        {commune.groupements && commune.groupements.length > 0 && (
                          <p>
                            Groupements / syndicats référencés :{" "}
                            <strong className="text-ink">
                              {commune.groupements
                                .map((g) => formatDisplayTitle(g.nom))
                                .filter(Boolean)
                                .join(" • ")}
                            </strong>
                          </p>
                        )}
                      </div>
                    </details>
                  )}

                {geoInfo && (
                  <p className="text-[14px] font-semibold text-ok px-2">
                    {geoInfo}
                  </p>
                )}

                {geoError && (
                  <p className="text-[14px] font-semibold text-danger px-2">
                    {geoError}
                  </p>
                )}
              </div>

              <div className="space-y-3">
                <div className="flex items-center gap-2.5">
                  <div className="relative flex-1">
                    <Search
                      className="w-5 h-5 text-ink-soft absolute left-4 top-1/2 -translate-y-1/2"
                      aria-hidden
                    />
                    <input
                      type="text"
                      value={commune ? serviceQuery : communeQuery}
                      onChange={(e) =>
                        commune
                          ? setServiceQuery(e.target.value)
                          : setCommuneQuery(e.target.value)
                      }
                      placeholder={
                        commune
                          ? "Rechercher un service (déchèterie, mairie, poste...)"
                          : "Commune, code postal ou code INSEE..."
                      }
                      className={`h-14 w-full pl-12 pr-11 rounded-full bg-surface border border-line text-body text-ink placeholder:text-ink-soft shadow-card focus:outline-none focus:border-primary ${focusClass}`}
                    />
                    {(commune ? serviceQuery : communeQuery) && (
                      <button
                        type="button"
                        onClick={() =>
                          commune ? setServiceQuery("") : setCommuneQuery("")
                        }
                        aria-label={
                          commune ? "Effacer le service" : "Effacer la commune"
                        }
                        className={`min-h-11 min-w-11 flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 text-ink-soft hover:text-ink rounded-full cursor-pointer ${focusClass}`}
                      >
                        <X className="w-4 h-4" aria-hidden />
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={handleLocateMe}
                    disabled={geoLoading}
                    aria-label="Me géolocaliser"
                    className={`w-14 h-14 shrink-0 rounded-full bg-territoire text-white flex items-center justify-center shadow-card hover:brightness-105 transition cursor-pointer ${focusClass}`}
                  >
                    <LocateFixed className="w-5 h-5" aria-hidden />
                  </button>
                </div>

                {!commune && communeSuggestions.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {communeSuggestions.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => handleSelectCommune(c.id)}
                        className={`min-h-11 px-4 py-2 rounded-control bg-surface hover:bg-primary-tint border border-line text-small font-display font-bold text-ink transition cursor-pointer ${focusClass}`}
                      >
                        {formatDisplayTitle(c.nom)} ({c.codePostal})
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-display text-h2 text-ink">Catégories</h2>
                  {hasActiveServiceFilter && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedCategory("ALL");
                        setServiceQuery("");
                        setMaxDistanceKm(null);
                      }}
                      className={`min-h-11 px-3 text-small font-display font-bold text-primary hover:underline rounded-control cursor-pointer ${focusClass}`}
                    >
                      Tout afficher
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-4 gap-3">
                  {QUICK_CATEGORIES.map((cat) => {
                    const active = selectedCategory === cat.id;
                    const { bg, text, Icon } = getCategoryVisual(cat.id);
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => setSelectedCategory(cat.id)}
                        aria-pressed={active}
                        className={`flex flex-col items-center text-center gap-1.5 p-1.5 rounded-control transition cursor-pointer ${focusClass}`}
                      >
                        <span
                          className={`w-14 h-14 rounded-[20px] ${bg} ${text} flex items-center justify-center transition ${
                            active ? "ring-2 ring-primary" : ""
                          }`}
                        >
                          <Icon className="w-6 h-6" aria-hidden />
                        </span>
                        <span className="text-[13px] leading-tight font-display font-bold text-ink">
                          {cat.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>

            {!commune && (
              <section className="rounded-card bg-sable border border-line p-6 text-center space-y-2">
                <p className="text-[16px] font-display font-bold text-ink">
                  Sélectionnez une commune pour afficher les services disponibles.
                </p>
                <p className="text-small text-ink-soft max-w-xl mx-auto">
                  Vous verrez directement les services rattachés à la commune
                  choisie, classés du plus proche au plus éloigné.
                </p>
              </section>
            )}

            {commune && (
              <section className="space-y-4">
                <div className="rounded-card bg-surface border border-line p-4 sm:p-5 shadow-card space-y-2.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <label
                      htmlFor="territoire-radius-range"
                      className="font-display text-small font-bold text-ink"
                    >
                      Rayon de recherche autour de {formatDisplayTitle(commune.nom)} (
                      {commune.codePostal})
                    </label>
                    <span className="px-3 py-1 rounded-full bg-territoire text-white text-small font-display font-extrabold shadow-xs">
                      {activeDistanceOption.label}
                    </span>
                  </div>

                  <div className="pt-1 pb-0.5">
                    <input
                      id="territoire-radius-range"
                      type="range"
                      min={0}
                      max={DISTANCE_OPTIONS.length - 1}
                      step={1}
                      value={activeDistanceIdx}
                      onChange={(e) => {
                        const idx = Number(e.target.value);
                        const next = DISTANCE_OPTIONS[idx];
                        if (next) setMaxDistanceKm(next.value);
                      }}
                      aria-valuetext={activeDistanceOption.label}
                      style={{
                        background: `linear-gradient(to right, var(--color-territoire, #0f766e) 0%, var(--color-territoire, #0f766e) ${distancePct}%, var(--color-line, #e2ddd2) ${distancePct}%, var(--color-line, #e2ddd2) 100%)`,
                      }}
                      className={`w-full h-2.5 rounded-full appearance-none cursor-pointer accent-territoire ${focusClass}`}
                    />
                    <div className="flex items-center justify-between text-[11px] font-display font-bold text-ink-soft mt-1.5 px-0.5">
                      {DISTANCE_OPTIONS.map((opt, idx) => (
                        <button
                          key={String(opt.value ?? "all")}
                          type="button"
                          onClick={() => setMaxDistanceKm(opt.value)}
                          className={`cursor-pointer transition hover:text-territoire ${
                            idx === activeDistanceIdx
                              ? "text-territoire font-extrabold"
                              : ""
                          }`}
                        >
                          {opt.shortLabel}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <h2 className="font-display text-h2 text-ink">
                    Services rattachés à {formatDisplayTitle(commune.nom)} (
                    {commune.codePostal})
                  </h2>
                  <span className="text-small font-display font-bold text-ink-soft">
                    {communeServices.length}{" "}
                    {communeServices.length > 1 ? "résultats" : "résultat"}
                  </span>
                </div>

                {communeLoading && (
                  <div className="rounded-card bg-surface border border-line p-6 text-body font-semibold text-ink shadow-card">
                    Chargement des services de {formatDisplayTitle(commune.nom)}...
                  </div>
                )}

                {!communeLoading && communeError && (
                  <div className="rounded-card bg-surface border-2 border-danger p-6 text-body text-danger font-semibold shadow-card">
                    {communeError}
                  </div>
                )}

                {!communeLoading && !communeError && visibleServices.length > 0 && (
                  <>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {visibleServices.map((srv, idx) => (
                        <ServiceCard
                          key={`commune-${commune.insee}-${idx}`}
                          srv={srv}
                        />
                      ))}
                    </div>

                    {remainingCount > 0 && (
                      <div className="pt-2 flex justify-center">
                        <button
                          type="button"
                          onClick={() =>
                            setVisibleCount((prev) => prev + SERVICES_PAGE_SIZE)
                          }
                          className={`min-h-12 px-6 py-3 rounded-full bg-surface hover:bg-primary-tint border border-line text-small font-display font-bold text-ink shadow-card transition cursor-pointer ${focusClass}`}
                        >
                          Afficher plus de résultats ({remainingCount}{" "}
                          {remainingCount > 1 ? "restants" : "restant"})
                        </button>
                      </div>
                    )}
                  </>
                )}

                {!communeLoading &&
                  !communeError &&
                  communeServices.length === 0 && (
                    <div className="rounded-card bg-sable border border-line p-6 text-center space-y-3">
                      <p className="text-[16px] font-semibold text-ink">
                        Aucun service correspondant dans ce périmètre autour de{" "}
                        {formatDisplayTitle(commune.nom)}.
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedCategory("ALL");
                          setServiceQuery("");
                          setMaxDistanceKm(null);
                        }}
                        className={`min-h-12 px-5 py-2.5 rounded-control bg-primary text-white text-small font-display font-bold hover:brightness-110 transition cursor-pointer ${focusClass}`}
                      >
                        Voir tous les services
                      </button>
                    </div>
                  )}
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
