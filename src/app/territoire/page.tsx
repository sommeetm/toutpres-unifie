"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  BookOpen,
  Building2,
  CarFront,
  ChevronDown,
  Clock,
  Cross,
  ExternalLink,
  Globe,
  Info,
  LayoutGrid,
  LocateFixed,
  Mail,
  MapPin,
  Navigation,
  PencilLine,
  Phone,
  Plus,
  Search,
  Shield,
  Square,
  Store,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useLocalisation } from "@/lib/useLocalisation";
import { useVoice } from "@/lib/useVoice";
import territoireUiConfig from "@/config/territoire-ui.config.json";
import { VoiceMicButton, VoiceReadButton } from "@/components/VoiceControls";

type RattachementStatut =
  | "confirme"
  | "epci"
  | "a_verifier"
  | "non_confirme"
  | "inconnu";

type SourceInfo = string | { type?: string; url?: string };

interface ServiceItem {
  idService?: string;
  rpps?: string | null;
  siret?: string | null;
  categorie: string;
  type?: string;
  famille?: string;
  sousType?: string | null;
  nom: string;
  adresse: string;
  implantationCommuneInsee?: string;
  implantationCommuneNom?: string;
  communeStrict?: boolean;
  distanceKm?: number | null;
  perimetreDesserte?: string;
  telephone?: string | null;
  telephonesSecondaires?: string[];
  tel?: string | null;
  phone?: string | null;
  email?: string | null;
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
  dateDerniereVerification?: string;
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

interface ValidatedSuggestionRow {
  id: string;
  dept: string;
  commune_insee: string | null;
  id_service: string;
  siret?: string | null;
  nom_service: string;
  categorie: string | null;
  sous_type: string | null;
  statut_activite?: string | null;
  est_actif?: boolean | null;
  telephone: string | null;
  telephones_secondaires: string | null;
  email: string | null;
  site_web: string | null;
  commentaire: string | null;
  updated_at: string;
  created_at: string;
}

interface DisplayServiceItem extends ServiceItem {
  communeOrigineNom: string;
  communeOrigineCp: string;
  communeOrigineInsee: string;
  niveauAffichage: 1 | 2 | 3;
  isIntercommunalManaged?: boolean;
  distanceDepuisSelectionKm?: number;
  appliedSuggestionId?: string;
  _cleanAddress?: string;
  _searchHaystack?: string;
  _canonicalKey?: string;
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
  departementCode?: string;
  departementNom?: string;
  epciCode?: string;
  epciNom?: string;
  groupements?: GroupementTerritoire[];
  population?: number;
  secteur?: string;
  lat: number;
  lon: number;
}

interface DeptIndexPayload {
  updatedAt?: string;
  departement?: {
    code: string;
    nom: string;
    totalCommunes?: number;
    totalServices?: number;
  };
  communes: CommuneIndexItem[];
}

interface CommuneDetailPayload {
  insee: string;
  nom: string;
  codePostal: string;
  departementCode?: string;
  departementNom?: string;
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

interface DepartementOption {
  code: string;
  nom: string;
}

interface GeoCommuneResponseItem {
  code: string;
  nom: string;
  codesPostaux?: string[];
  population?: number;
  centre?: {
    coordinates?: [number, number];
  };
  epci?: {
    code?: string;
    nom?: string;
  };
  departement?: {
    code?: string;
    nom?: string;
  };
}

interface SuggestionItem {
  key: string;
  label: string;
  meta?: string;
  distanceLabel: string | null;
  distanceKm: number;
}

const UI_PATHS = territoireUiConfig.paths;
const UI_ENDPOINTS = territoireUiConfig.endpoints;
const UI_SUPABASE = territoireUiConfig.supabase;
const UI_LIMITS = territoireUiConfig.limits;
const UI_SEARCH = territoireUiConfig.searchConfig;
const UI_MAIRIES = territoireUiConfig.mairieMatchers;
const UI_COMMERCES = (
  territoireUiConfig as unknown as {
    commerceMatchers?: {
      excludedUiPattern?: string;
      closedLabelPattern?: string;
    };
  }
).commerceMatchers;

const SERVICES_PAGE_SIZE = UI_LIMITS.servicesPageSize;
const DEFAULT_MAX_DISTANCE_KM = UI_LIMITS.defaultMaxDistanceKm;
const MAX_SUGGESTIONS = UI_LIMITS.maxSuggestions;
const SERVICE_PUBLIC_MAIRIE_LIMIT =
  UI_LIMITS.servicePublicMairieLimit ?? UI_LIMITS.servicePublicLimit;
const DETAIL_FETCH_TIMEOUT_MS = UI_LIMITS.detailFetchTimeoutMs;
const NEIGHBOR_FETCH_CONCURRENCY = UI_LIMITS.neighborFetchConcurrency;
const MAX_NEIGHBOR_COMMUNES = UI_LIMITS.maxNeighborCommunes;
const CACHE_BUST_WINDOW_MS = UI_LIMITS.cacheBustWindowMs;
const SEARCH_DEBOUNCE_MS = 120;

const AUTO_EXPAND_CATEGORIES = new Set<string>(
  territoireUiConfig.autoExpandCategories
);

const DISTANCE_OPTIONS: {
  value: number | null;
  label: string;
  shortLabel: string;
}[] = territoireUiConfig.distanceOptions;

const QUICK_CATEGORIES: { id: string; label: string }[] =
  territoireUiConfig.quickCategories;

const SYNONYM_GROUPS: string[][] = territoireUiConfig.synonymGroups;
const UPPER_ACRONYMS = new Set<string>(
  territoireUiConfig.upperAcronyms.map((s) => s.toUpperCase())
);
const LOWER_WORDS = new Set<string>(
  territoireUiConfig.lowerWords.map((s) => s.toLowerCase())
);
const OSM_DAY_MAP: Record<string, string> = territoireUiConfig.osmDayMap;
const OSM_MONTH_MAP: Record<string, string> = territoireUiConfig.osmMonthMap;

const SEARCH_EXCLUDED_ORG_RE = new RegExp(UI_SEARCH.excludedOrgPattern, "i");
const IGNORED_CATEGORY_LABELS = new Set<string>(
  UI_SEARCH.ignoredCategoryLabels.map((s) => s.toLowerCase())
);

const MAIRIE_EXCLUDED_ORG_RE = new RegExp(UI_MAIRIES.excludedOrgPattern, "i");
const STRICT_MAIRIE_RE = new RegExp(UI_MAIRIES.strictMairiePattern, "i");
const PRIMARY_MAIRIE_PREFIX_RE = new RegExp(
  UI_MAIRIES.primaryMairiePrefixPattern
);
const ANTENNA_TOKENS_RE = new RegExp(UI_MAIRIES.antennaTokensPattern);
const MAIRIE_RANK_RULES = UI_MAIRIES.rankRules.map((r) => ({
  re: new RegExp(r.pattern),
  rank: r.rank,
}));
const MAIRIE_SOUSTYPE_RULES = UI_MAIRIES.sousTypeRules.map((r) => ({
  re: new RegExp(r.pattern),
  label: r.label,
}));

function compileConfigRegex(pattern: string | undefined, flags = "i"): RegExp {
  const raw = (pattern || "").trim();
  if (!raw) return /(?!)/;
  try {
    return new RegExp(raw, flags);
  } catch {
    return /(?!)/;
  }
}

const COMMERCE_EXCLUDED_UI_RE = compileConfigRegex(
  UI_COMMERCES?.excludedUiPattern,
  "i"
);

const CLOSED_LABEL_UI_RE = compileConfigRegex(
  UI_COMMERCES?.closedLabelPattern,
  "i"
);

const BLOCKED_ONTOLOGY_URL_RE =
  /^https?:\/\/(?:www\.)?(?:schema\.org|purl\.org|w3\.org)(?:\/|#|$)/i;

const focusClass =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-territoire";

function getBasePath(): string {
  return (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/$/, "");
}

function isInseeCode(val?: string | null): boolean {
  return typeof val === "string" && /^\d{5}$/.test(val.trim());
}

function normalizeSiretDigits(val?: string | null): string {
  const digits = String(val || "").replace(/\D/g, "");
  return digits.length === 14 ? digits : "";
}

function resolveDeptCodeFromCommune(
  insee?: string | null,
  codePostal?: string | null,
  explicitDept?: string | null
): string {
  if (explicitDept && /^[0-9A-Za-z]{2,3}$/.test(explicitDept.trim())) {
    return explicitDept.trim();
  }
  const cleanInsee = (insee || "").trim();
  if (/^(97|98)\d{3}$/.test(cleanInsee)) return cleanInsee.slice(0, 3);
  if (/^\d{5}$/.test(cleanInsee)) return cleanInsee.slice(0, 2);

  const cleanCp = (codePostal || "").trim();
  if (/^(97|98)\d{3}$/.test(cleanCp)) return cleanCp.slice(0, 3);
  if (/^\d{5}$/.test(cleanCp)) return cleanCp.slice(0, 2);

  return "";
}

function mapGeoCommune(item: GeoCommuneResponseItem): CommuneIndexItem {
  const deptCode = resolveDeptCodeFromCommune(
    item.code,
    item.codesPostaux?.[0],
    item.departement?.code
  );
  return {
    id: item.code,
    insee: item.code,
    nom: item.nom,
    codePostal: item.codesPostaux?.[0] || "",
    departementCode: deptCode,
    departementNom:
      item.departement?.nom || (deptCode ? `Département ${deptCode}` : ""),
    epciCode: item.epci?.code,
    epciNom: item.epci?.nom,
    population: item.population || 0,
    lon: item.centre?.coordinates?.[0] ?? 0,
    lat: item.centre?.coordinates?.[1] ?? 0,
  };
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

const normalizeCache = new Map<string, string>();

function normalizeSearch(str: string): string {
  if (!str) return "";
  const cached = normalizeCache.get(str);
  if (cached !== undefined) return cached;

  const out = String(str)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/dechetterr+/g, "decheter")
    .replace(/\broute\s+departementale\b/g, "route")
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (normalizeCache.size > 4000) normalizeCache.clear();
  normalizeCache.set(str, out);
  return out;
}

function slugifyLike(str: string): string {
  return normalizeSearch(str).replace(/\s+/g, "-");
}

function isStrictMairieService(srv: ServiceItem): boolean {
  const nom = normalizeSearch(srv.nom || "");
  const sousType = normalizeSearch(srv.sousType || "");
  const type = normalizeSearch(srv.type || "");
  const text = `${nom} ${sousType} ${type}`;

  if (MAIRIE_EXCLUDED_ORG_RE.test(nom)) return false;
  return STRICT_MAIRIE_RE.test(text);
}

function isExcludedFromCommerceUi(srv: ServiceItem): boolean {
  if (isStrictMairieService(srv)) return true;
  const text = normalizeSearch(
    `${srv.nom || ""} ${srv.sousType || ""} ${srv.type || ""} ${srv.famille || ""}`
  );
  return COMMERCE_EXCLUDED_UI_RE.test(text);
}

function getMairieRank(srv: ServiceItem): number {
  const text = normalizeSearch(
    `${srv.nom} ${srv.sousType || ""} ${srv.type || ""}`
  );
  if (MAIRIE_RANK_RULES[0]?.re.test(text)) return MAIRIE_RANK_RULES[0].rank;

  if (PRIMARY_MAIRIE_PREFIX_RE.test(text)) {
    return ANTENNA_TOKENS_RE.test(text)
      ? UI_MAIRIES.rankRules.find((r) => r.rank === 2)?.rank ?? 2
      : UI_MAIRIES.primaryMairieRank;
  }

  for (const rule of MAIRIE_RANK_RULES.slice(1)) {
    if (rule.re.test(text)) return rule.rank;
  }
  return UI_MAIRIES.fallbackMairieRank;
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

function isClosedSuggestionRow(
  row: ValidatedSuggestionRow | null | undefined
): boolean {
  if (!row) return false;
  if (row.est_actif === false) return true;
  const status = normalizeSearch(row.statut_activite || "");
  if (
    status === "ferme definitivement" ||
    status === "ferme_definitivement" ||
    status === "ferme" ||
    status === "inactive"
  ) {
    return true;
  }
  const comment = normalizeSearch(row.commentaire || "");
  return (
    /\[statut:ferme_definitivement\]/.test(comment) ||
    /\b(ferme definitivement|plus en activite|cessation d activite|radiation|en liquidation)\b/.test(
      comment
    )
  );
}

function isNonDiffusibleService(srv: ServiceItem): boolean {
  const combined = normalizeSearch(
    `${srv.nom || ""} ${srv.adresse || ""} ${srv.sousType || ""} ${srv.type || ""} ${srv.famille || ""}`
  );
  return (
    /\bnon[-\s]?diffusible\b/.test(combined) ||
    /\b(ferme definitivement|cessation d activite|radiation|en liquidation)\b/.test(
      combined
    ) ||
    CLOSED_LABEL_UI_RE.test(combined)
  );
}

function resolveSousType(
  srv: Pick<ServiceItem, "categorie" | "nom" | "sousType" | "type" | "adresse">
): string | null {
  if (srv.sousType && srv.sousType.trim()) {
    return formatDisplayTitle(srv.sousType);
  }

  const normNom = normalizeSearch(srv.nom);
  const normCat = normalizeSearch(srv.categorie);

  for (const rule of MAIRIE_SOUSTYPE_RULES) {
    if (rule.re.test(normNom)) return rule.label;
  }

  if (normCat.includes("tourisme")) {
    return UI_SEARCH.defaultTourismLabel;
  }
  return null;
}

function isPersonLikeTitle(raw?: string | null): boolean {
  const s = String(raw || "").trim();
  if (!s) return false;
  if (SEARCH_EXCLUDED_ORG_RE.test(normalizeSearch(s))) return false;
  const parts = s.split(/\s+/).filter(Boolean);
  return (
    parts.length >= UI_SEARCH.personNameMinParts &&
    parts.length <= UI_SEARCH.personNameMaxParts &&
    !/\d/.test(s)
  );
}

function formatCleanAddress(raw?: string | null): string {
  if (!raw) return "";
  const trimmed = String(raw).trim();
  if (
    !trimmed ||
    trimmed === '""' ||
    trimmed === "''" ||
    trimmed === "[]" ||
    trimmed === "{}"
  ) {
    return "";
  }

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
      return "";
    } catch {
      return "";
    }
  }

  return trimmed.replace(/^"+|"+$/g, "").replace(/\s+/g, " ").trim();
}

function buildServiceHaystack(srv: ServiceItem, cleanAddress: string): string {
  const sousType = resolveSousType(srv) || "";
  return normalizeSearch(
    `${srv.categorie} ${sousType} ${srv.type || ""} ${srv.famille || ""} ${srv.nom} ${cleanAddress} ${srv.implantationCommuneNom || ""}`
  );
}

function getMetierSearchLabel(srv: ServiceItem): string | null {
  if (isNonDiffusibleService(srv) || isPersonLikeTitle(srv.nom)) return null;
  const sousType = resolveSousType(srv);
  if (sousType && !isPersonLikeTitle(sousType)) {
    return sousType;
  }
  const cat = (srv.categorie || "").trim();
  if (cat && !IGNORED_CATEGORY_LABELS.has(normalizeSearch(cat))) {
    return formatDisplayTitle(cat);
  }
  return null;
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

function formatPhoneEntry(
  raw?: string | null
): { display: string; href: string } | null {
  if (!raw) return null;
  let cleaned = String(raw).replace(/^tel:/i, "").trim();
  if (!cleaned) return null;

  if (cleaned.startsWith("[") || cleaned.startsWith("{")) {
    try {
      const parsed = JSON.parse(cleaned);
      const first = Array.isArray(parsed) ? parsed[0] : parsed;
      if (typeof first === "string") {
        cleaned = first.trim();
      } else if (first && typeof first.valeur === "string") {
        cleaned = first.valeur.trim();
      } else {
        cleaned = "";
      }
    } catch {
      const match = cleaned.match(/"valeur"\s*:\s*"([^"]+)"/);
      cleaned = match?.[1]?.trim() || "";
    }
  }

  cleaned = cleaned.replace(/^"+|"+$/g, "").trim();
  const href = cleaned.replace(/[^+\d]/g, "");
  if (href.length < 4) return null;
  return { display: cleaned, href };
}

function parseSecondaryPhones(raw?: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(/[,;\n|]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function resolveServicePhone(
  srv: Pick<ServiceItem, "telephone" | "tel" | "phone">
): { display: string | null; href: string | null } {
  const entry = formatPhoneEntry(srv.telephone || srv.tel || srv.phone || "");
  if (!entry || entry.href.length < 4) return { display: null, href: null };
  return entry;
}

function isServiceOnSelectedCommune(
  srv: {
    implantationCommuneInsee?: string;
    implantationCommuneNom?: string;
    communeOrigineInsee?: string;
    communeOrigineNom?: string;
  },
  selectedCommune: CommuneIndexItem
): boolean {
  const implInsee = (srv.implantationCommuneInsee || "").trim();
  const originInsee = (srv.communeOrigineInsee || "").trim();
  if (
    isInseeCode(selectedCommune.insee) &&
    (implInsee === selectedCommune.insee ||
      (!implInsee && originInsee === selectedCommune.insee))
  ) {
    return true;
  }
  const normSelected = normalizeSearch(selectedCommune.nom);
  const normImpl = normalizeSearch(srv.implantationCommuneNom || "");
  const normOrigin = normalizeSearch(srv.communeOrigineNom || "");
  return Boolean(
    normSelected &&
      (normImpl === normSelected || (!normImpl && normOrigin === normSelected))
  );
}

function doesDetailMatchSelectedCommune(
  detail: CommuneDetailPayload,
  selected: CommuneIndexItem
): boolean {
  const detailInsee = detail.insee.trim();
  const selectedInsee = selected.insee.trim();
  if (isInseeCode(detailInsee) && isInseeCode(selectedInsee)) {
    return detailInsee === selectedInsee;
  }
  return (
    Boolean(detail.nom && selected.nom) &&
    normalizeSearch(detail.nom) === normalizeSearch(selected.nom)
  );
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
  if (
    norm.includes("mairie") ||
    norm.includes("hotel de ville") ||
    norm.includes("secteur") ||
    norm.includes("quartier")
  ) {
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
  if (
    norm.includes("commerce") ||
    norm.includes("epicerie") ||
    norm.includes("boulanger") ||
    norm.includes("boucher") ||
    norm.includes("charcut") ||
    norm.includes("primeur") ||
    norm.includes("tabac") ||
    norm.includes("presse")
  ) {
    return "commerce";
  }
  if (
    norm.includes("mobilite") ||
    norm.includes("transport") ||
    norm.includes("gare") ||
    norm.includes("station service") ||
    norm.includes("station-service") ||
    norm.includes("carburant") ||
    norm.includes("recharge") ||
    norm.includes("borne") ||
    norm.includes("irve") ||
    norm.includes("garage") ||
    norm.includes("controle technique")
  ) {
    return "mobilite";
  }
  return norm.replace(/s\b/g, "");
}

function serviceMatchesCategory(
  srv: ServiceItem,
  filterCategory: string
): boolean {
  if (!filterCategory || filterCategory === "ALL") return true;
  const filterKey = normalizeCategoryKey(filterCategory);
  if (filterKey === "mairie") {
    return isStrictMairieService(srv);
  }
  if (filterKey === "commerce") {
    if (isExcludedFromCommerceUi(srv)) return false;
    const byCat = normalizeCategoryKey(srv.categorie) === "commerce";
    const byType = normalizeCategoryKey(srv.type || "") === "commerce";
    const bySousType = normalizeCategoryKey(srv.sousType || "") === "commerce";
    const byFamille = normalizeCategoryKey(srv.famille || "") === "commerce";
    return byCat || byType || bySousType || byFamille;
  }
  if (filterKey === "mobilite") {
    if (isStrictMairieService(srv)) return false;
    const byCat = normalizeCategoryKey(srv.categorie) === "mobilite";
    const byType = normalizeCategoryKey(srv.type || "") === "mobilite";
    const bySousType = normalizeCategoryKey(srv.sousType || "") === "mobilite";
    const byFamille = normalizeCategoryKey(srv.famille || "") === "mobilite";
    return byCat || byType || bySousType || byFamille;
  }
  const srvKey = normalizeCategoryKey(srv.categorie);
  if (!srvKey || !filterKey) return false;
  if (srvKey === filterKey) return true;
  return srvKey.startsWith(filterKey) || filterKey.startsWith(srvKey);
}

function getServiceCanonicalKey(
  srv: ServiceItem,
  cleanAddress: string,
  fallbackIndex = 0
): string {
  const rpps = (srv.rpps || "").trim();
  if (/^\d{11}$/.test(rpps)) {
    return `rpps:${rpps}`;
  }

  const siret = normalizeSiretDigits(srv.siret);
  if (siret) {
    return `siret:${siret}`;
  }

  const inseeKey = (srv.implantationCommuneInsee || "").trim() || "sans-insee";
  const nomKey = normalizeSearch(srv.nom) || "service";
  const addrKey = normalizeSearch(cleanAddress);

  if (addrKey) {
    return `${nomKey}|${addrKey}|${inseeKey}`;
  }
  if (srv.idService && srv.idService.trim()) {
    return `${nomKey}|${inseeKey}|${srv.idService.trim()}`;
  }
  const phoneKey = resolveServicePhone(srv).href || "";
  return `${nomKey}|${inseeKey}|${normalizeSearch(
    phoneKey
  )}|${normalizeSearch(srv.siteWeb || "")}|${fallbackIndex}`;
}

function expandTokenWithSynonyms(token: string): string[] {
  const clean = normalizeSearch(token);
  if (!clean || clean.length < 2) return clean ? [clean] : [];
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

function matchesPrefixTokens(text: string, rawQuery: string): boolean {
  const normQuery = normalizeSearch(rawQuery);
  if (!normQuery) return true;

  const words = text.split(/[\s-]+/).filter(Boolean);
  const tokens = normQuery.split(" ").filter(Boolean);

  return tokens.every((tok) => {
    const variants = expandTokenWithSynonyms(tok);
    return variants.some((v) => {
      if (/^\d+$/.test(v)) {
        return words.some((w) => /^\d+$/.test(w) && w.startsWith(v));
      }
      const vParts = v.split(" ").filter(Boolean);
      return vParts.every((vp) => words.some((w) => w.startsWith(vp)));
    });
  });
}

function normalizePhoneForMatch(raw?: string | null): string {
  const digits = String(raw || "").replace(/\D/g, "");
  if (!digits) return "";
  // Convertit +33 3 22 94 30 03 (33322943003) en 0322943003
  if (digits.startsWith("33") && digits.length === 11) {
    return `0${digits.slice(2)}`;
  }
  return digits;
}

function getServiceCompletenessScore(item: DisplayServiceItem): number {
  let score = 0;
  const addr = (item._cleanAddress || formatCleanAddress(item.adresse)).trim();

  // Adresse complète (contient numéro ou type de voie, pas juste CP + ville)
  if (addr) {
    score += 1;
    if (
      /^\d+[\s,]|\b(rue|avenue|place|route|boulevard|impasse|chemin|all[eé]e)\b/i.test(
        addr
      )
    ) {
      score += 3;
    }
  }

  if (resolveServicePhone(item).href) score += 2;
  if (item.telephonesSecondaires && item.telephonesSecondaires.length > 0) {
    score += 1;
  }
  if (item.email && item.email.trim()) score += 1;
  if (normalizeExternalUrl(item.siteWeb)) score += 2;
  if (item.imageUrl && normalizeExternalUrl(item.imageUrl)) score += 1;

  const hasHoraires =
    (Array.isArray(item.horaires) && item.horaires.length > 0) ||
    Boolean(item.horairesTexte && item.horairesTexte.trim()) ||
    Boolean(
      item.horairesOuverture &&
        (Array.isArray(item.horairesOuverture)
          ? item.horairesOuverture.length > 0
          : item.horairesOuverture.trim())
    );
  if (hasHoraires) score += 2;

  if (resolveSousType(item)) score += 1;
  if (typeof item.latitude === "number" && typeof item.longitude === "number") {
    score += 1;
  }

  return score;
}

function getDedupeGroupKey(
  item: DisplayServiceItem,
  fallbackIndex = 0
): string {
  const inseeKey = (
    item.implantationCommuneInsee ||
    item.communeOrigineInsee ||
    "sans-insee"
  ).trim();

  // Une seule mairie principale par commune (hors mairies annexes/antennes)
  if (
    isStrictMairieService(item) &&
    getMairieRank(item) === UI_MAIRIES.primaryMairieRank
  ) {
    return `mairie-principale:${inseeKey}`;
  }

  const rpps = (item.rpps || "").trim();
  if (/^\d{11}$/.test(rpps)) {
    return `rpps:${rpps}`;
  }

  const siret = normalizeSiretDigits(item.siret);
  if (siret) {
    return `siret:${siret}`;
  }

  const phoneKey = normalizePhoneForMatch(resolveServicePhone(item).href);
  const nomLight = normalizeSearch(item.nom)
    .replace(/\b(de|du|des|la|le|l|d|et)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  // Même téléphone + même catégorie + même commune => doublon
  if (phoneKey && phoneKey.length >= 10 && inseeKey !== "sans-insee") {
    const catKey = normalizeCategoryKey(item.categorie);
    return `tel:${catKey}|${phoneKey}|${inseeKey}`;
  }

  if (nomLight && inseeKey !== "sans-insee") {
    return `nom:${nomLight}|${inseeKey}`;
  }

  return (
    item._canonicalKey ||
    getServiceCanonicalKey(item, item._cleanAddress || "", fallbackIndex)
  );
}

function dedupeDisplayServices(
  items: DisplayServiceItem[]
): DisplayServiceItem[] {
  const byGroup = new Map<string, DisplayServiceItem>();

  for (let i = 0; i < items.length; i++) {
    const current = items[i];
    const key = getDedupeGroupKey(current, i);
    const existing = byGroup.get(key);

    if (!existing) {
      byGroup.set(key, current);
      continue;
    }

    const scoreCurrent = getServiceCompletenessScore(current);
    const scoreExisting = getServiceCompletenessScore(existing);

    const winner = scoreCurrent > scoreExisting ? current : existing;
    const loser = scoreCurrent > scoreExisting ? existing : current;

    // On conserve la fiche la plus complète et on récupère les champs manquants de l'autre
    byGroup.set(key, {
      ...winner,
      sousType: winner.sousType || loser.sousType || null,
      telephone: winner.telephone || loser.telephone || null,
      email: winner.email || loser.email || null,
      siteWeb: winner.siteWeb || loser.siteWeb || null,
      horaires:
        (winner.horaires && winner.horaires.length > 0
          ? winner.horaires
          : loser.horaires) || undefined,
      horairesTexte: winner.horairesTexte || loser.horairesTexte || null,
      imageUrl: winner.imageUrl || loser.imageUrl || null,
      _cleanAddress:
        (winner._cleanAddress || "").length >= (loser._cleanAddress || "").length
          ? winner._cleanAddress
          : loser._cleanAddress,
    });
  }

  return Array.from(byGroup.values());
}

function normalizeExternalUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const candidate = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : /^[a-z0-9-]+(\.[a-z0-9-]+)+/i.test(trimmed)
      ? `https://${trimmed}`
      : trimmed;

  if (
    (candidate.startsWith("http://") || candidate.startsWith("https://")) &&
    !BLOCKED_ONTOLOGY_URL_RE.test(candidate)
  ) {
    return candidate;
  }
  try {
    const parsed = JSON.parse(trimmed);
    const val = Array.isArray(parsed) ? parsed[0]?.valeur : parsed?.valeur;
    if (
      typeof val === "string" &&
      (val.startsWith("http://") || val.startsWith("https://")) &&
      !BLOCKED_ONTOLOGY_URL_RE.test(val)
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
  return `${UI_ENDPOINTS.googleMapsSearch}${encodeURIComponent(query)}`;
}

function formatTimeTokenFr(raw: string): string {
  return raw
    .replace(/\b(\d{1,2}):(\d{2})\b/g, "$1h$2")
    .replace(/\s*-\s*/g, " - ")
    .replace(/\s*,\s*/g, " / ")
    .trim();
}

function formatHoraireLineFr(ligne: string): string {
  const clean = ligne.trim();
  if (!clean) return "";

  if (clean.includes(" : ")) return clean;

  if (/^24\/7$/i.test(clean)) {
    return "Ouvert 24h/24 et 7j/7";
  }

  const phMatch = clean.match(/^PH\s+(.+)$/i);
  if (phMatch) {
    const val = phMatch[1].trim();
    if (/^(off|closed)$/i.test(val)) return "Jours fériés : Fermé";
    return `Jours fériés : ${formatTimeTokenFr(val)}`;
  }

  const dateMatch = clean.match(
    /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\s+(.+)$/i
  );
  if (dateMatch) {
    const month = OSM_MONTH_MAP[dateMatch[1].toLowerCase()] || dateMatch[1];
    const day = dateMatch[2];
    const val = dateMatch[3].trim();
    const label = `${day} ${month}`;
    if (/^(off|closed)$/i.test(val)) return `${label} : Fermé`;
    return `${label} : ${formatTimeTokenFr(val)}`;
  }

  const dayMatch = clean.match(
    /^(Mo|Tu|We|Th|Fr|Sa|Su)(?:\s*-\s*(Mo|Tu|We|Th|Fr|Sa|Su))?\s+(.+)$/i
  );
  if (dayMatch) {
    const startDay = OSM_DAY_MAP[dayMatch[1].toLowerCase()];
    const endDay = dayMatch[2]
      ? OSM_DAY_MAP[dayMatch[2].toLowerCase()]
      : null;
    const val = dayMatch[3].trim();
    const label = endDay ? `${startDay} au ${endDay}` : startDay;
    if (/^(off|closed)$/i.test(val)) return `${label} : Fermé`;
    return `${label} : ${formatTimeTokenFr(val)}`;
  }

  return clean
    .replace(/\boff\b|\bclosed\b/gi, "Fermé")
    .replace(/\b(\d{1,2}):(\d{2})\b/g, "$1h$2");
}

function renderHoraireLigne(ligne: string) {
  const formatted = formatHoraireLineFr(ligne);
  const sepIndex = formatted.indexOf(" : ");
  if (sepIndex > 0) {
    const jour = formatted.slice(0, sepIndex).trim();
    const heures = formatted.slice(sepIndex + 3).trim();
    return (
      <>
        <span className="font-bold text-ink">{jour}</span>
        <span className="text-ink-soft"> : </span>
        <span className="text-ink-soft">{heures}</span>
      </>
    );
  }
  return <span className="text-ink-soft">{formatted}</span>;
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
  if (key === "commerce") {
    return {
      bg: "bg-amber-tint",
      text: "text-amber-ink",
      Icon: Store,
    };
  }
  if (key === "mobilite") {
    return {
      bg: "bg-meteo-tint",
      text: "text-meteo",
      Icon: CarFront,
    };
  }
  return {
    bg: "bg-territoire-tint",
    text: "text-territoire",
    Icon: MapPin,
  };
}

function buildServiceSpokenSummary(srv: DisplayServiceItem): string {
  const title = formatDisplayTitle(srv.nom);
  const subType = resolveSousType(srv);
  const commune = srv.implantationCommuneNom || srv.communeOrigineNom || "";
  const dist = formatDistanceLabel(srv.distanceDepuisSelectionKm);

  return [
    title,
    subType,
    commune ? `à ${formatDisplayTitle(commune)}` : "",
    dist ? `à ${dist}` : "",
  ]
    .filter(Boolean)
    .join(", ");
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
    structured.length === 0 && rawText
      ? rawText
          .split(/\s*(?:·|;)\s*/)
          .map((s) => s.trim())
          .filter(Boolean)
      : structured;

  const hasStructured = splitLines.length > 0;
  if (!hasStructured && !rawText) return null;

  return (
    <details className="pt-1 group">
      <summary
        className={`min-h-10 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-control bg-sable hover:bg-territoire-tint text-small font-display font-bold text-ink transition cursor-pointer list-none ${focusClass}`}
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
        <ul className="mt-2 rounded-control bg-sable px-4 py-3 space-y-1 text-small text-ink-soft">
          {splitLines.map((ligne, i) => (
            <li key={i} className="leading-snug tabular-nums">
              {renderHoraireLigne(ligne)}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 rounded-control bg-sable px-4 py-3 text-small text-ink-soft leading-snug tabular-nums">
          {formatHoraireLineFr(rawText)}
        </p>
      )}
    </details>
  );
}

type StatutActiviteProposition =
  | "actif"
  | "ferme_definitivement"
  | "ferme_temporairement"
  | "demenage";

function ProposerModificationModal({
  srv,
  deptCode,
  onClose,
}: {
  srv: DisplayServiceItem;
  deptCode: string;
  onClose: () => void;
}) {
  const lastUpdateDate =
    srv.dateDerniereVerification || srv.dateVerification || null;
  const [statutActivite, setStatutActivite] =
    useState<StatutActiviteProposition>("actif");
  const [sousType, setSousType] = useState(
    resolveSousType(srv) || srv.sousType || ""
  );
  const [telephone, setTelephone] = useState(
    resolveServicePhone(srv).display || ""
  );
  const [telephonesSecondaires, setTelephonesSecondaires] = useState(
    (srv.telephonesSecondaires || []).join(", ")
  );
  const [email, setEmail] = useState(srv.email || "");
  const [siteWeb, setSiteWeb] = useState(normalizeExternalUrl(srv.siteWeb) || "");
  const [commentaire, setCommentaire] = useState("");
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isClosed = statutActivite === "ferme_definitivement";

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSending(true);
    setError(null);
    try {
      if (!supabase) {
        throw new Error("Service de suggestion indisponible.");
      }

      const trimmedComment = commentaire.trim();
      const basePayload = {
        departement_code: (deptCode || "80").toUpperCase(),
        commune_insee:
          srv.implantationCommuneInsee || srv.communeOrigineInsee || null,
        commune_nom:
          srv.implantationCommuneNom || srv.communeOrigineNom || "Inconnue",
        id_service: srv.idService || srv._canonicalKey || srv.nom,
        nom: srv.nom,
        categorie: srv.categorie,
        sous_type: isClosed ? null : sousType.trim() || null,
        statut_activite: statutActivite,
        telephone: isClosed ? null : telephone.trim() || null,
        telephones_secondaires: isClosed
          ? null
          : telephonesSecondaires.trim() || null,
        email_contact: isClosed ? null : email.trim() || null,
        site_web: isClosed ? null : siteWeb.trim() || null,
        commentaire: trimmedComment || null,
        status: "to_verify",
      };

      const { error: dbErr } = await supabase
        .from("territoire_services")
        .insert(basePayload);

      if (dbErr) {
        throw new Error(dbErr.message || "Envoi impossible.");
      }
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Envoi impossible.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Proposer une modification"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
    >
      <div className="w-full max-w-md rounded-card bg-surface p-5 shadow-card space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="font-display text-h2 font-extrabold text-ink">
              Proposer une modification
            </h2>
            <p className="text-small text-ink-soft truncate">
              {formatDisplayTitle(srv.nom)} · {srv.categorie}
            </p>
            {lastUpdateDate && (
              <p className="text-xs text-ink-soft mt-0.5 tabular-nums">
                Dernière mise à jour de la fiche : {lastUpdateDate}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className={`min-h-9 min-w-9 rounded-full flex items-center justify-center text-ink-soft hover:bg-sable cursor-pointer ${focusClass}`}
          >
            <X className="w-4 h-4" aria-hidden />
          </button>
        </div>

        {done ? (
          <div className="space-y-4 py-3 text-center">
            <p className="text-small font-semibold text-ok">
              Merci ! Votre proposition a été enregistrée et sera vérifiée avant
              publication.
            </p>
            <button
              type="button"
              onClick={onClose}
              className={`min-h-11 w-full rounded-control bg-territoire text-white text-small font-display font-bold cursor-pointer ${focusClass}`}
            >
              Fermer
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3">
            <div>
              <label
                htmlFor="srv-statut-activite"
                className="block text-xs font-display font-bold text-ink mb-1"
              >
                État de l&apos;activité
              </label>
              <select
                id="srv-statut-activite"
                value={statutActivite}
                onChange={(e) =>
                  setStatutActivite(e.target.value as StatutActiviteProposition)
                }
                className={`min-h-10 w-full rounded-control bg-sable border border-line/80 px-3 text-small text-ink ${focusClass}`}
              >
                <option value="actif">
                  Toujours en activité (mise à jour d&apos;infos)
                </option>
                <option value="ferme_definitivement">
                  Ce service n&apos;est plus en activité
                </option>
                <option value="ferme_temporairement">
                  Fermeture temporaire
                </option>
                <option value="demenage">Déménagé / remplacé</option>
              </select>
            </div>

            {!isClosed && (
              <>
                <div>
                  <label className="block text-xs font-display font-bold text-ink mb-1">
                    Type de service
                  </label>
                  <input
                    type="text"
                    value={sousType}
                    onChange={(e) => setSousType(e.target.value)}
                    placeholder="Chambre d'hôtes, Gîte, Mairie..."
                    className={`min-h-10 w-full rounded-control bg-sable border border-line/80 px-3 text-small text-ink ${focusClass}`}
                  />
                </div>

                <div>
                  <label className="block text-xs font-display font-bold text-ink mb-1">
                    Téléphone principal
                  </label>
                  <input
                    type="tel"
                    value={telephone}
                    onChange={(e) => setTelephone(e.target.value)}
                    placeholder="06 73 93 75 93"
                    className={`min-h-10 w-full rounded-control bg-sable border border-line/80 px-3 text-small text-ink ${focusClass}`}
                  />
                </div>

                <div>
                  <label className="block text-xs font-display font-bold text-ink mb-1">
                    Autres téléphones (séparés par une virgule)
                  </label>
                  <input
                    type="text"
                    value={telephonesSecondaires}
                    onChange={(e) => setTelephonesSecondaires(e.target.value)}
                    placeholder="06 79 97 86 71, 03 22 72 76 47"
                    className={`min-h-10 w-full rounded-control bg-sable border border-line/80 px-3 text-small text-ink ${focusClass}`}
                  />
                </div>

                <div>
                  <label className="block text-xs font-display font-bold text-ink mb-1">
                    Email
                  </label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="contact@exemple.fr"
                    className={`min-h-10 w-full rounded-control bg-sable border border-line/80 px-3 text-small text-ink ${focusClass}`}
                  />
                </div>

                <div>
                  <label className="block text-xs font-display font-bold text-ink mb-1">
                    Site internet
                  </label>
                  <input
                    type="url"
                    value={siteWeb}
                    onChange={(e) => setSiteWeb(e.target.value)}
                    placeholder="https://exemple.fr"
                    className={`min-h-10 w-full rounded-control bg-sable border border-line/80 px-3 text-small text-ink ${focusClass}`}
                  />
                </div>
              </>
            )}

            <div>
              <label className="block text-xs font-display font-bold text-ink mb-1">
                Précision / commentaire
              </label>
              <textarea
                rows={2}
                value={commentaire}
                onChange={(e) => setCommentaire(e.target.value)}
                placeholder={
                  isClosed
                    ? "Fermeture définitive, reprise sous un autre nom..."
                    : "Numéro mis à jour, horaires, accueil..."
                }
                className={`w-full rounded-control bg-sable border border-line/80 p-3 text-small text-ink ${focusClass}`}
              />
            </div>

            {error && (
              <p className="text-xs font-semibold text-danger">{error}</p>
            )}

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className={`min-h-11 w-1/3 rounded-control bg-sable text-small font-display font-bold text-ink cursor-pointer ${focusClass}`}
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={sending}
                className={`min-h-11 w-2/3 rounded-control bg-territoire text-white text-small font-display font-bold disabled:opacity-60 cursor-pointer ${focusClass}`}
              >
                {sending ? "Envoi..." : "Envoyer"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function ServiceCard({
  srv,
  onSuggestEdit,
}: {
  srv: DisplayServiceItem;
  onSuggestEdit: (srv: DisplayServiceItem) => void;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const displayTitle = formatDisplayTitle(srv.nom);
  const displaySousType = resolveSousType(srv);
  const cleanUrl = normalizeExternalUrl(srv.siteWeb);
  const cleanEmail = (srv.email || "").trim() || null;
  const thumbUrl = !imgFailed ? normalizeExternalUrl(srv.imageUrl) : null;
  const cleanAddress = srv._cleanAddress ?? formatCleanAddress(srv.adresse);
  const directionsUrl = buildDirectionsUrl(displayTitle, cleanAddress);
  const phone = resolveServicePhone(srv);
  const secondaryPhones = (srv.telephonesSecondaires || [])
    .map((p) => formatPhoneEntry(p))
    .filter((p): p is { display: string; href: string } => Boolean(p));
  const communeImplantation =
    srv.implantationCommuneNom || srv.communeOrigineNom || "";
  const isNearbyService = Boolean(
    communeImplantation &&
      srv.implantationCommuneInsee &&
      srv.communeOrigineInsee &&
      srv.implantationCommuneInsee !== srv.communeOrigineInsee
  );
  const distLabel = formatDistanceLabel(srv.distanceDepuisSelectionKm);
  const { bg, text, Icon } = getCategoryVisual(
    isStrictMairieService(srv) ? "Mairie & démarches" : srv.categorie
  );

  const spokenSummary = [
    displayTitle,
    displaySousType,
    cleanAddress,
    communeImplantation ? `à ${formatDisplayTitle(communeImplantation)}` : "",
  ]
    .filter(Boolean)
    .join(". ");

  return (
    <article className="rounded-card bg-surface p-5 shadow-card hover:shadow-[0_12px_28px_-8px_rgba(15,23,42,0.12)] transition space-y-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          {thumbUrl ? (
            <img
              src={thumbUrl}
              alt={displayTitle}
              loading="lazy"
              decoding="async"
              onError={() => setImgFailed(true)}
              className="w-14 h-14 rounded-2xl object-cover shrink-0 bg-sable shadow-xs"
            />
          ) : (
            <span
              className={`w-12 h-12 rounded-2xl ${bg} ${text} flex items-center justify-center shrink-0`}
            >
              <Icon className="w-5 h-5" aria-hidden />
            </span>
          )}
          <div className="min-w-0">
            <h3 className="font-display text-card font-extrabold text-ink leading-snug">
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

        <div className="flex flex-col items-end gap-1.5 shrink-0">
          <span className="px-3 py-1 rounded-full bg-territoire-tint text-territoire text-xs font-display font-extrabold tabular-nums">
            {distLabel ?? "Sur place"}
          </span>
          {isNearbyService && (
            <span className="text-[12px] text-ink-soft">
              À {formatDisplayTitle(communeImplantation)}
            </span>
          )}
          <VoiceReadButton text={spokenSummary} compact />
        </div>
      </div>

      <HorairesAccordion
        horaires={srv.horaires}
        horairesTexte={srv.horairesTexte}
        horairesOuverture={srv.horairesOuverture}
      />

      {(phone.href || directionsUrl) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-0.5">
          {phone.href ? (
            <a
              href={`tel:${phone.href}`}
              className={`min-h-11 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-control bg-territoire text-white text-small font-display font-bold hover:brightness-110 transition shadow-sm tabular-nums ${focusClass}`}
            >
              <Phone className="w-4 h-4 shrink-0" aria-hidden />
              <span>Appeler · {phone.display}</span>
            </a>
          ) : (
            <span
              aria-disabled="true"
              className="min-h-11 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-control bg-sable text-ink-soft text-small font-display font-bold"
            >
              <Phone className="w-4 h-4 shrink-0 opacity-60" aria-hidden />
              <span>N° indisponible</span>
            </span>
          )}
          {directionsUrl && (
            <a
              href={directionsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={`min-h-11 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-control bg-territoire-tint text-territoire text-small font-display font-bold hover:opacity-90 transition ${focusClass}`}
            >
              <Navigation className="w-4 h-4 shrink-0" aria-hidden />
              <span>Itinéraire</span>
            </a>
          )}
        </div>
      )}

      {secondaryPhones.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
          <span className="text-ink-soft font-semibold">Autres numéros :</span>
          {secondaryPhones.map((sp) => (
            <a
              key={sp.href}
              href={`tel:${sp.href}`}
              className={`px-2.5 py-1 rounded-full bg-sable text-ink font-display font-bold hover:bg-territoire-tint ${focusClass}`}
            >
              {sp.display}
            </a>
          ))}
        </div>
      )}

      {cleanEmail && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <a
            href={`mailto:${cleanEmail}`}
            className={`min-h-9 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-sable hover:bg-territoire-tint font-display font-bold text-ink transition break-all ${focusClass}`}
          >
            <Mail className="w-3.5 h-3.5 text-territoire shrink-0" aria-hidden />
            <span>{cleanEmail}</span>
          </a>
        </div>
      )}

      <div className="pt-2.5 border-t border-line/70 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {cleanUrl && (
            <a
              href={cleanUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={`min-h-9 inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-sable hover:bg-territoire-tint text-xs font-display font-bold text-ink transition ${focusClass}`}
            >
              <Globe className="w-3.5 h-3.5 text-territoire shrink-0" aria-hidden />
              <span>Site internet</span>
              <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden />
            </a>
          )}
        </div>

        <button
          type="button"
          onClick={() => onSuggestEdit(srv)}
          className={`min-h-9 inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-sable hover:bg-territoire-tint text-xs font-display font-bold text-ink transition cursor-pointer ${focusClass}`}
        >
          <PencilLine className="w-3.5 h-3.5 text-territoire" aria-hidden />
          <span>Proposer une modification</span>
        </button>
      </div>
    </article>
  );
}

export default function TerritoirePage() {
  const { localisation } = useLocalisation();
  const { ttsSupported, speaking, speak, stopSpeaking } = useVoice();

  const [departementNames, setDepartementNames] = useState<
    Record<string, string>
  >({});
  const [selectedCommune, setSelectedCommune] = useState<CommuneIndexItem | null>(
    null
  );
  const [communeDetail, setCommuneDetail] = useState<CommuneDetailPayload | null>(
    null
  );
  const [liveCommuneMairies, setLiveCommuneMairies] =
    useState<CommuneDetailPayload | null>(null);
  const [deptIndexCommunes, setDeptIndexCommunes] = useState<CommuneIndexItem[]>(
    []
  );
  const [validatedSuggestions, setValidatedSuggestions] = useState<
    ValidatedSuggestionRow[]
  >([]);
  const [neighborDetails, setNeighborDetails] = useState<CommuneDetailPayload[]>(
    []
  );
  const [neighborLoading, setNeighborLoading] = useState<boolean>(false);
  const [communeLoading, setCommuneLoading] = useState<boolean>(false);
  const [communeError, setCommuneError] = useState<string | null>(null);
  const [serviceToEdit, setServiceToEdit] = useState<DisplayServiceItem | null>(
    null
  );

  const [pickerOpen, setPickerOpen] = useState<boolean>(false);
  const [communeQuery, setCommuneQuery] = useState<string>("");
  const [remoteCommunes, setRemoteCommunes] = useState<CommuneIndexItem[]>([]);
  const [serviceQuery, setServiceQuery] = useState<string>("");
  const [debouncedQuery, setDebouncedQuery] = useState<string>("");
  const [searchFocused, setSearchFocused] = useState<boolean>(false);
  const [selectedCategory, setSelectedCategory] = useState<string>("ALL");
  const [maxDistanceKm, setMaxDistanceKm] = useState<number | null>(
    DEFAULT_MAX_DISTANCE_KM
  );
  const [visibleCount, setVisibleCount] = useState<number>(SERVICES_PAGE_SIZE);

  const [userCoords, setUserCoords] = useState<{
    lat: number;
    lon: number;
  } | null>(null);
  const [geoLoading, setGeoLoading] = useState<boolean>(false);
  const [geoInfo, setGeoInfo] = useState<string | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);

  const communeAbortRef = useRef<AbortController | null>(null);
  const syncedLocKeyRef = useRef<string>("");
  const detailRequestIdRef = useRef<number>(0);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const resultsHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const pendingVoiceReadQueryRef = useRef<string | null>(null);
  const pendingAutoScrollRef = useRef<boolean>(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(serviceQuery);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [serviceQuery]);

  useEffect(() => {
    return () => {
      syncedLocKeyRef.current = "";
    };
  }, []);

  useEffect(() => {
    const lat = localisation?.lat;
    const lon = localisation?.lon;
    const commune = localisation?.commune?.trim();
    if (!commune) return;

    const hasCoords =
      typeof lat === "number" &&
      typeof lon === "number" &&
      Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      lat !== 0 &&
      lon !== 0;

    const locRecord = localisation as unknown as Record<string, unknown> | undefined;
    const rawInsee =
      typeof locRecord?.insee === "string"
        ? locRecord.insee.trim()
        : typeof locRecord?.code_insee === "string"
          ? locRecord.code_insee.trim()
          : "";
    const rawCp =
      typeof locRecord?.codePostal === "string"
        ? locRecord.codePostal.trim()
        : typeof locRecord?.cp === "string"
          ? locRecord.cp.trim()
          : "";
    const rawDept =
      typeof locRecord?.codeDepartement === "string"
        ? locRecord.codeDepartement.trim()
        : typeof locRecord?.departement === "string"
          ? locRecord.departement.trim()
          : "";

    const locKey = `${localisation?.source || ""}|${normalizeSearch(commune)}|${rawInsee}|${rawCp}|${rawDept}|${
      hasCoords ? `${lat.toFixed(4)}|${lon.toFixed(4)}` : "no-coords"
    }`;
    if (syncedLocKeyRef.current === locKey) return;

    const deptCode = resolveDeptCodeFromCommune(rawInsee, rawCp, rawDept);
    const cleanName = commune.replace(/\(\s*\d{5}\s*\)/g, "").trim();

    setPickerOpen(false);
    setCommuneError(null);

    setCommuneDetail((prev) =>
      prev &&
      isInseeCode(prev.insee) &&
      rawInsee &&
      prev.insee === rawInsee
        ? prev
        : null
    );

    setSelectedCommune((prev) => {
      const sameCommune =
        prev &&
        normalizeSearch(prev.nom) === normalizeSearch(cleanName) &&
        isInseeCode(prev.insee);
      return {
        id: isInseeCode(rawInsee)
          ? rawInsee
          : sameCommune
            ? prev.insee
            : cleanName,
        insee: isInseeCode(rawInsee)
          ? rawInsee
          : sameCommune
            ? prev.insee
            : cleanName,
        nom: cleanName,
        codePostal: rawCp || (sameCommune ? prev.codePostal : ""),
        departementCode: deptCode || (sameCommune ? prev.departementCode : ""),
        lat: hasCoords ? lat : sameCommune ? prev.lat : 0,
        lon: hasCoords ? lon : sameCommune ? prev.lon : 0,
      };
    });

    if (hasCoords) {
      setUserCoords({ lat, lon });
    }

    if (isInseeCode(rawInsee) && rawInsee !== rawCp) {
      syncedLocKeyRef.current = locKey;
    }

    const controller = new AbortController();
    const geoTimer = setTimeout(
      () => controller.abort(),
      DETAIL_FETCH_TIMEOUT_MS
    );

    const geoUrl = hasCoords
      ? `${UI_ENDPOINTS.geoApiBase}/communes?lat=${encodeURIComponent(
          lat
        )}&lon=${encodeURIComponent(
          lon
        )}&fields=code,nom,codesPostaux,population,centre,epci,departement&limit=1`
      : (() => {
          const params = new URLSearchParams({
            nom: cleanName,
            fields: "code,nom,codesPostaux,population,centre,epci,departement",
            boost: "population",
            limit: "1",
          });
          if (deptCode && /^\d{2,3}$/.test(deptCode)) {
            params.set("codeDepartement", deptCode);
          }
          return `${UI_ENDPOINTS.geoApiBase}/communes?${params.toString()}`;
        })();

    fetch(geoUrl, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : []))
      .then((list: GeoCommuneResponseItem[]) => {
        if (controller.signal.aborted) return;
        const first = Array.isArray(list) ? list[0] : null;
        if (!first) return;
        const mapped = mapGeoCommune(first);
        syncedLocKeyRef.current = locKey;
        const finalLat = hasCoords ? lat : mapped.lat;
        const finalLon = hasCoords ? lon : mapped.lon;

        setSelectedCommune((prev) => {
          if (prev && normalizeSearch(prev.nom) !== normalizeSearch(cleanName)) {
            return prev;
          }
          return { ...mapped, lat: finalLat, lon: finalLon };
        });
        if (finalLat && finalLon) {
          setUserCoords({ lat: finalLat, lon: finalLon });
        }
      })
      .catch(() => {
        // Ne pas verrouiller locKey si l'appel a été annulé ou a échoué
      })
      .finally(() => clearTimeout(geoTimer));

    return () => {
      clearTimeout(geoTimer);
      controller.abort();
    };
  }, [localisation]);

  useEffect(() => {
    setVisibleCount(SERVICES_PAGE_SIZE);
  }, [
    selectedCommune?.insee,
    selectedCategory,
    debouncedQuery,
    maxDistanceKm,
    userCoords,
  ]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const catParam = params.get("cat");
    const qParam = params.get("q");
    const scrollParam = params.get("scroll");

    if (scrollParam === "1" || Boolean(catParam) || Boolean(qParam)) {
      pendingAutoScrollRef.current = true;
    }

    if (catParam) {
      const matched = QUICK_CATEGORIES.find(
        (cat) =>
          cat.id !== "ALL" &&
          normalizeCategoryKey(cat.id) === normalizeCategoryKey(catParam)
      );
      if (matched) {
        setSelectedCategory(matched.id);
      }
    }

    if (qParam) {
      setServiceQuery(qParam);
      setDebouncedQuery(qParam);
    }
  }, []);

  useEffect(() => {
    if (!pickerOpen || Object.keys(departementNames).length > 0) return;
    const controller = new AbortController();
    fetch(`${UI_ENDPOINTS.geoApiBase}/departements?fields=code,nom`, {
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : []))
      .then((list: DepartementOption[]) => {
        if (!Array.isArray(list)) return;
        const map: Record<string, string> = {};
        for (const d of list) {
          if (d?.code && d?.nom) map[d.code] = d.nom;
        }
        setDepartementNames(map);
      })
      .catch(() => {
        // Chargement silencieux
      });

    return () => controller.abort();
  }, [pickerOpen, departementNames]);

  useEffect(() => {
    const raw = communeQuery.trim();
    if (normalizeSearch(raw).length < 2) {
      setRemoteCommunes([]);
      return;
    }

    const refLat = userCoords?.lat ?? selectedCommune?.lat;
    const refLon = userCoords?.lon ?? selectedCommune?.lon;
    const hasRefCoords =
      typeof refLat === "number" &&
      typeof refLon === "number" &&
      Number.isFinite(refLat) &&
      Number.isFinite(refLon) &&
      (refLat !== 0 || refLon !== 0);

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          fields: "code,nom,codesPostaux,population,centre,epci,departement",
          limit: String(UI_LIMITS.communeAutocompleteLimit),
        });

        if (/^\d{4,5}$/.test(raw)) {
          params.set("codePostal", raw);
        } else {
          params.set("nom", raw);
          params.set("boost", "population");
        }

        const res = await fetch(
          `${UI_ENDPOINTS.geoApiBase}/communes?${params.toString()}`,
          { signal: controller.signal }
        );
        if (!res.ok) return;
        const data = (await res.json()) as GeoCommuneResponseItem[];
        const mapped = (Array.isArray(data) ? data : []).map(mapGeoCommune);

        if (hasRefCoords) {
          mapped.sort((a, b) => {
            const dA = distanceKm(refLat, refLon, a.lat, a.lon);
            const dB = distanceKm(refLat, refLon, b.lat, b.lon);
            if (Math.abs(dA - dB) > UI_SEARCH.distanceTieThresholdKm) {
              return dA - dB;
            }
            return (b.population || 0) - (a.population || 0);
          });
        }

        setRemoteCommunes(mapped);
      } catch {
        // Ignorer les annulations ou erreurs réseau ponctuelles
      }
    }, UI_LIMITS.communeAutocompleteDebounceMs);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [communeQuery, userCoords, selectedCommune?.lat, selectedCommune?.lon]);

  useEffect(() => {
    const deptCode = selectedCommune
      ? resolveDeptCodeFromCommune(
          selectedCommune.insee,
          selectedCommune.codePostal,
          selectedCommune.departementCode
        )
      : "";

    if (!deptCode || !/^[0-9A-Za-z]{2,3}$/.test(deptCode)) {
      setDeptIndexCommunes([]);
      setValidatedSuggestions([]);
      return;
    }

    const controller = new AbortController();
    const basePath = getBasePath();
    const cacheBust = Math.floor(Date.now() / CACHE_BUST_WINDOW_MS);
    const url = `${basePath}${UI_PATHS.snapshotDataBase}/${UI_PATHS.deptPrefix}${deptCode.toLowerCase()}/${UI_PATHS.indexFile}?v=${cacheBust}`;

    fetch(url, { cache: "no-store", signal: controller.signal })
      .then((res) => (res.ok ? (res.json() as Promise<DeptIndexPayload>) : null))
      .then((payload) => {
        if (controller.signal.aborted) return;
        setDeptIndexCommunes(
          Array.isArray(payload?.communes) ? payload.communes : []
        );
      })
      .catch(() => {
        if (!controller.signal.aborted) setDeptIndexCommunes([]);
      });

    if (supabase) {
      const cols =
        "id, departement_code, commune_insee, id_service, nom, categorie, sous_type, statut_activite, telephone, telephones_secondaires, email_contact, site_web, commentaire, updated_at, created_at";

      (async () => {
        const res = await supabase
          .from("territoire_services")
          .select(cols)
          .eq("departement_code", deptCode.toUpperCase())
          .eq("status", UI_SUPABASE.statusPublished)
          .order("updated_at", { ascending: false });

        if (controller.signal.aborted) return;

        if (!res.error && Array.isArray(res.data)) {
          const mapped: ValidatedSuggestionRow[] = (
            res.data as unknown as Record<string, string | null>[]
          ).map((r) => ({
            id: String(r.id || ""),
            dept: String(r.departement_code || deptCode).toUpperCase(),
            commune_insee: r.commune_insee || null,
            id_service: String(r.id_service || r.id || ""),
            nom_service: String(r.nom || ""),
            categorie: r.categorie || null,
            sous_type: r.sous_type || null,
            statut_activite: r.statut_activite || null,
            telephone: r.telephone || null,
            telephones_secondaires: r.telephones_secondaires || null,
            email: r.email_contact || null,
            site_web: r.site_web || null,
            commentaire: r.commentaire || null,
            updated_at: String(r.updated_at || ""),
            created_at: String(r.created_at || ""),
          }));
          setValidatedSuggestions(mapped);
        } else {
          setValidatedSuggestions([]);
        }
      })();
    }

    return () => controller.abort();
  }, [selectedCommune]);

  useEffect(() => {
    if (communeAbortRef.current) {
      communeAbortRef.current.abort();
      communeAbortRef.current = null;
    }

    if (!selectedCommune) {
      detailRequestIdRef.current += 1;
      setCommuneDetail(null);
      setLiveCommuneMairies(null);
      setNeighborDetails([]);
      setCommuneLoading(false);
      setCommuneError(null);
      return;
    }

    const requestId = ++detailRequestIdRef.current;
    const controller = new AbortController();
    communeAbortRef.current = controller;
    const targetInsee = selectedCommune.insee.trim();
    setCommuneLoading(true);
    setCommuneError(null);

    const basePath = getBasePath();
    const deptCode = resolveDeptCodeFromCommune(
      targetInsee,
      selectedCommune.codePostal,
      selectedCommune.departementCode
    );

    const cacheBust = Math.floor(Date.now() / CACHE_BUST_WINDOW_MS);
    const staticUrl =
      deptCode && isInseeCode(targetInsee)
        ? `${basePath}${UI_PATHS.snapshotDataBase}/${UI_PATHS.deptPrefix}${deptCode.toLowerCase()}/${UI_PATHS.communesDir}/${targetInsee}.json?v=${cacheBust}`
        : null;

    const withTimeout = async <T,>(
      promise: Promise<T>,
      timeoutMs: number,
      fallback: T
    ): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        return await Promise.race([
          promise,
          new Promise<T>((resolve) => {
            timer = setTimeout(() => resolve(fallback), timeoutMs);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    const staticPromise = staticUrl
      ? withTimeout(
          fetch(staticUrl, { cache: "no-store", signal: controller.signal })
            .then((res) =>
              res.ok ? (res.json() as Promise<CommuneDetailPayload>) : null
            )
            .catch(() => null),
          DETAIL_FETCH_TIMEOUT_MS,
          null
        )
      : Promise.resolve(null);

    const supabasePromise = withTimeout(
      (async (): Promise<SupabaseServiceRow[]> => {
        if (!supabase || !isInseeCode(targetInsee)) return [];
        try {
          const { data: dbRows, error: dbError } = await supabase
            .from(UI_SUPABASE.table)
            .select(UI_SUPABASE.selectColumns)
            .eq("commune_insee", targetInsee)
            .eq("status", UI_SUPABASE.statusPublished);

          if (dbError || !Array.isArray(dbRows)) return [];
          return dbRows as unknown as SupabaseServiceRow[];
        } catch {
          return [];
        }
      })(),
      DETAIL_FETCH_TIMEOUT_MS,
      [] as SupabaseServiceRow[]
    );

    let disposed = false;

    Promise.all([staticPromise, supabasePromise])
      .then(([json, dbRows]) => {
        if (
          disposed ||
          controller.signal.aborted ||
          requestId !== detailRequestIdRef.current
        ) {
          return;
        }

        const extraServices: ServiceItem[] = dbRows.map((row) => ({
          idService: row.id,
          categorie: row.categorie,
          sousType: row.sous_type,
          nom: row.nom,
          adresse: row.adresse || "",
          implantationCommuneInsee: row.commune_insee || targetInsee,
          implantationCommuneNom: row.commune_nom || selectedCommune.nom,
          perimetreDesserte: row.perimetre_desserte || undefined,
          telephone: row.telephone,
          siteWeb: row.site_web,
          horairesTexte: row.horaires_texte,
          latitude: row.latitude,
          longitude: row.longitude,
          source: "Contribution locale vérifiée",
        }));

        const basePayload: CommuneDetailPayload = json || {
          insee: targetInsee,
          nom: selectedCommune.nom,
          codePostal: selectedCommune.codePostal,
          departementCode: deptCode,
          departementNom: selectedCommune.departementNom,
          epciCode: selectedCommune.epciCode || null,
          epciNom: selectedCommune.epciNom || null,
          lat: selectedCommune.lat,
          lon: selectedCommune.lon,
          services: [],
        };

        setCommuneDetail({
          ...basePayload,
          insee: (basePayload.insee || targetInsee).trim(),
          services: [...(basePayload.services || []), ...extraServices],
        });
      })
      .catch((e) => {
        if (
          disposed ||
          controller.signal.aborted ||
          e?.name === "AbortError" ||
          requestId !== detailRequestIdRef.current
        ) {
          return;
        }
        setCommuneDetail({
          insee: targetInsee,
          nom: selectedCommune.nom,
          codePostal: selectedCommune.codePostal,
          departementCode: deptCode,
          departementNom: selectedCommune.departementNom,
          epciCode: selectedCommune.epciCode || null,
          epciNom: selectedCommune.epciNom || null,
          lat: selectedCommune.lat,
          lon: selectedCommune.lon,
          services: [],
        });
        setCommuneError(
          typeof e?.message === "string" && e.message
            ? e.message
            : "Chargement incomplet des services."
        );
      })
      .finally(() => {
        if (!disposed && requestId === detailRequestIdRef.current) {
          setCommuneLoading(false);
        }
      });

    return () => {
      disposed = true;
      controller.abort();
    };
  }, [selectedCommune]);

  useEffect(() => {
    if (!selectedCommune || !isInseeCode(selectedCommune.insee)) {
      setLiveCommuneMairies(null);
      return;
    }

    const controller = new AbortController();
    const insee = selectedCommune.insee.trim();
    const hasCoords =
      typeof selectedCommune.lat === "number" &&
      typeof selectedCommune.lon === "number" &&
      Number.isFinite(selectedCommune.lat) &&
      Number.isFinite(selectedCommune.lon) &&
      (selectedCommune.lat !== 0 || selectedCommune.lon !== 0);

    const spKeywords = UI_MAIRIES.servicePublicWhereKeywords
      .map((kw) => `search(nom, "${kw}")`)
      .join(" OR ");

    const spUrl =
      `${UI_ENDPOINTS.servicePublicRecords}?` +
      new URLSearchParams({
        where: `code_insee_commune="${insee}" AND (${spKeywords})`,
        limit: String(SERVICE_PUBLIC_MAIRIE_LIMIT),
      }).toString();

    const overpassQuery = hasCoords
      ? `
[out:json][timeout:${UI_LIMITS.overpassTimeoutSec}];
(
  nwr["amenity"="townhall"](around:${UI_LIMITS.overpassRadiusMeters},${selectedCommune.lat},${selectedCommune.lon});
  nwr["office"="government"](around:${UI_LIMITS.overpassRadiusMeters},${selectedCommune.lat},${selectedCommune.lon});
  nwr["name"~"${UI_MAIRIES.overpassNameRegex}",i](around:${UI_LIMITS.overpassRadiusMeters},${selectedCommune.lat},${selectedCommune.lon});
);
out center tags;
`.trim()
      : null;

    const fallbackAddress =
      `${selectedCommune.codePostal} ${selectedCommune.nom}`.trim();

    (async () => {
      const items: ServiceItem[] = [];

      try {
        const spRes = await fetch(spUrl, { signal: controller.signal });
        if (spRes.ok) {
          const spJson = await spRes.json();
          const rows = Array.isArray(spJson?.results) ? spJson.results : [];
          for (const r of rows) {
            const nom = String(r?.nom || "").trim();
            const addr = formatCleanAddress(
              typeof r?.adresse === "string"
                ? r.adresse
                : JSON.stringify(r?.adresse || "")
            );
            const resolvedAddr = addr || fallbackAddress;
            const candidate: ServiceItem = {
              idService: String(r?.id || `sp-${insee}-${slugifyLike(nom)}`),
              categorie: "Mairie & démarches",
              adresse: resolvedAddr,
              sousType: resolveSousType({
                categorie: "Mairie & démarches",
                nom,
                adresse: resolvedAddr,
              }),
              nom,
              implantationCommuneInsee: insee,
              implantationCommuneNom: selectedCommune.nom,
              telephone:
                typeof r?.telephone === "string"
                  ? r.telephone.trim() || null
                  : null,
              siteWeb:
                normalizeExternalUrl(
                  typeof r?.site_internet === "string"
                    ? r.site_internet
                    : JSON.stringify(r?.site_internet || "")
                ) || undefined,
              horaires: Array.isArray(r?.plage_ouverture)
                ? r.plage_ouverture
                : undefined,
              latitude:
                typeof r?.latitude === "number"
                  ? r.latitude
                  : typeof r?.geopoint?.lat === "number"
                    ? r.geopoint.lat
                    : null,
              longitude:
                typeof r?.longitude === "number"
                  ? r.longitude
                  : typeof r?.geopoint?.lon === "number"
                    ? r.geopoint.lon
                    : null,
              source: "Service-Public (temps réel)",
            };

            if (!isStrictMairieService(candidate)) continue;
            items.push(candidate);
          }
        }
      } catch {
        // ignorer
      }

      if (overpassQuery) {
        try {
          const osmRes = await fetch(UI_ENDPOINTS.overpassInterpreter, {
            method: "POST",
            signal: controller.signal,
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: `data=${encodeURIComponent(overpassQuery)}`,
          });
          if (osmRes.ok) {
            const osmJson = await osmRes.json();
            const els = Array.isArray(osmJson?.elements)
              ? osmJson.elements
              : [];
            for (const el of els) {
              const tags = el?.tags || {};
              const nom = String(
                tags.name || tags.official_name || ""
              ).trim();
              if (!nom) continue;
              const lat = Number(el?.lat ?? el?.center?.lat);
              const lon = Number(el?.lon ?? el?.center?.lon);
              const addr = [
                [tags["addr:housenumber"], tags["addr:street"]]
                  .filter(Boolean)
                  .join(" "),
                [tags["addr:postcode"], tags["addr:city"]]
                  .filter(Boolean)
                  .join(" "),
              ]
                .filter(Boolean)
                .join(", ");
              const resolvedAddr = addr || fallbackAddress;

              const candidate: ServiceItem = {
                idService: `osm-${el.type}-${el.id}`,
                categorie: "Mairie & démarches",
                adresse: resolvedAddr,
                sousType: resolveSousType({
                  categorie: "Mairie & démarches",
                  nom,
                  adresse: resolvedAddr,
                }),
                nom,
                implantationCommuneInsee: insee,
                implantationCommuneNom: selectedCommune.nom,
                telephone:
                  typeof (tags.phone || tags["contact:phone"]) === "string"
                    ? String(tags.phone || tags["contact:phone"]).trim() || null
                    : null,
                siteWeb: normalizeExternalUrl(
                  tags.website || tags["contact:website"]
                ),
                horairesTexte: tags.opening_hours || null,
                latitude: Number.isFinite(lat) ? lat : null,
                longitude: Number.isFinite(lon) ? lon : null,
                source: "OpenStreetMap (temps réel)",
              };

              if (!isStrictMairieService(candidate)) continue;
              items.push(candidate);
            }
          }
        } catch {
          // ignorer
        }
      }

      if (!controller.signal.aborted) {
        setLiveCommuneMairies({
          insee,
          nom: selectedCommune.nom,
          codePostal: selectedCommune.codePostal,
          lat: selectedCommune.lat,
          lon: selectedCommune.lon,
          services: items,
        });
      }
    })();

    return () => controller.abort();
  }, [selectedCommune]);

  useEffect(() => {
    if (
      !selectedCommune ||
      typeof maxDistanceKm !== "number" ||
      deptIndexCommunes.length === 0
    ) {
      setNeighborDetails([]);
      setNeighborLoading(false);
      return;
    }

    const refLat = userCoords?.lat ?? selectedCommune.lat;
    const refLon = userCoords?.lon ?? selectedCommune.lon;
    if (
      !Number.isFinite(refLat) ||
      !Number.isFinite(refLon) ||
      (refLat === 0 && refLon === 0)
    ) {
      setNeighborDetails([]);
      return;
    }

    const targetInsee = selectedCommune.insee.trim();
    const candidates = deptIndexCommunes
      .filter((c) => isInseeCode(c.insee) && c.insee.trim() !== targetInsee)
      .map((c) => ({
        commune: c,
        dist: distanceKm(refLat, refLon, c.lat, c.lon),
      }))
      .filter(
        (entry) => Number.isFinite(entry.dist) && entry.dist <= maxDistanceKm
      )
      .sort((a, b) => a.dist - b.dist)
      .slice(0, MAX_NEIGHBOR_COMMUNES);

    if (candidates.length === 0) {
      setNeighborDetails([]);
      return;
    }

    const controller = new AbortController();
    const basePath = getBasePath();
    const cacheBust = Math.floor(Date.now() / CACHE_BUST_WINDOW_MS);
    let disposed = false;

    setNeighborLoading(true);

    (async () => {
      const loaded: CommuneDetailPayload[] = [];
      let cursor = 0;

      async function worker() {
        while (cursor < candidates.length && !controller.signal.aborted) {
          const { commune } = candidates[cursor++];
          const deptCode = resolveDeptCodeFromCommune(
            commune.insee,
            commune.codePostal,
            commune.departementCode
          );
          if (!deptCode) continue;
          const url = `${basePath}${UI_PATHS.snapshotDataBase}/${UI_PATHS.deptPrefix}${deptCode.toLowerCase()}/${UI_PATHS.communesDir}/${commune.insee}.json?v=${cacheBust}`;
          try {
            const res = await fetch(url, {
              cache: "no-store",
              signal: controller.signal,
            });
            if (!res.ok) continue;
            const payload = (await res.json()) as CommuneDetailPayload;
            if (payload && Array.isArray(payload.services)) {
              loaded.push(payload);
            }
          } catch {
            // Ignorer les erreurs ponctuelles sur une commune voisine
          }
        }
      }

      const workers = Array.from(
        { length: Math.min(NEIGHBOR_FETCH_CONCURRENCY, candidates.length) },
        () => worker()
      );
      await Promise.all(workers);

      if (!disposed && !controller.signal.aborted) {
        setNeighborDetails(loaded);
        setNeighborLoading(false);
      }
    })();

    return () => {
      disposed = true;
      controller.abort();
    };
  }, [selectedCommune, deptIndexCommunes, maxDistanceKm, userCoords]);

  const activeEpci = useMemo<EpciTerritoire | null>(() => {
    if (!selectedCommune?.epciCode) return null;
    return {
      code: selectedCommune.epciCode,
      nom: selectedCommune.epciNom || "",
      servicesIntercommunaux: [],
    };
  }, [selectedCommune]);

  const validatedOverrideMap = useMemo(() => {
    const byId = new Map<string, ValidatedSuggestionRow>();
    const bySiret = new Map<string, ValidatedSuggestionRow>();
    const byNomInsee = new Map<string, ValidatedSuggestionRow>();
    const byNomDept = new Map<string, ValidatedSuggestionRow>();
    const ambiguousNomInsee = new Set<string>();
    const ambiguousNomDept = new Set<string>();

    for (const row of validatedSuggestions) {
      const key = (row.id_service || "").trim();
      if (key && !byId.has(key)) {
        byId.set(key, row);
      }
      const siret =
        normalizeSiretDigits(row.siret) ||
        (key.startsWith("siret:") ? normalizeSiretDigits(key.slice(6)) : "");
      if (siret && !bySiret.has(siret)) {
        bySiret.set(siret, row);
      }
      const normNom = normalizeSearch(row.nom_service || "");
      const insee = (row.commune_insee || "").trim();
      const dept = (row.dept || "").trim().toUpperCase();

      if (normNom && insee) {
        const nameKey = `nom:${normNom}|${insee}`;
        if (!ambiguousNomInsee.has(nameKey)) {
          const prev = byNomInsee.get(nameKey);
          if (!prev) {
            byNomInsee.set(nameKey, row);
          } else if (prev.id !== row.id && prev.id_service !== row.id_service) {
            byNomInsee.delete(nameKey);
            ambiguousNomInsee.add(nameKey);
          }
        }
      }

      if (normNom && dept) {
        const deptKey = `nom:${normNom}|dept:${dept}`;
        if (!ambiguousNomDept.has(deptKey)) {
          const prev = byNomDept.get(deptKey);
          if (!prev) {
            byNomDept.set(deptKey, row);
          } else if (prev.id !== row.id && prev.id_service !== row.id_service) {
            byNomDept.delete(deptKey);
            ambiguousNomDept.add(deptKey);
          }
        }
      }
    }
    return { byId, bySiret, byNomInsee, byNomDept };
  }, [validatedSuggestions]);

  const matchesCategoryAndBaseFilters = useCallback(
    (srv: ServiceItem) => {
      if (isNonServiceNaturalArea(srv) || isNonDiffusibleService(srv)) {
        return false;
      }
      return serviceMatchesCategory(srv, selectedCategory);
    },
    [selectedCategory]
  );

  const baseRankedServices = useMemo(() => {
    if (
      !selectedCommune ||
      !communeDetail ||
      !doesDetailMatchSelectedCommune(communeDetail, selectedCommune)
    ) {
      return {
        items: [] as DisplayServiceItem[],
        effectiveMaxDistanceKm: maxDistanceKm,
        wasAutoExpanded: false,
      };
    }

    const refLat = userCoords?.lat ?? selectedCommune.lat;
    const refLon = userCoords?.lon ?? selectedCommune.lon;

    const rawInterco = activeEpci?.servicesIntercommunaux || [];
    const intercoKeys = new Set<string>();
    for (let i = 0; i < rawInterco.length; i++) {
      intercoKeys.add(
        getServiceCanonicalKey(
          rawInterco[i],
          formatCleanAddress(rawInterco[i].adresse),
          i
        )
      );
    }

    const payloads: CommuneDetailPayload[] = [
      communeDetail,
      ...(liveCommuneMairies &&
      doesDetailMatchSelectedCommune(liveCommuneMairies, selectedCommune)
        ? [liveCommuneMairies]
        : []),
      ...neighborDetails.filter((d) => d.insee !== communeDetail.insee),
    ];

    const candidates: DisplayServiceItem[] = [];
    for (const payload of payloads) {
      const originInsee = (payload.insee || "").trim();
      const originNom = payload.nom || "";
      const originCp = payload.codePostal || "";
      const payloadDept = resolveDeptCodeFromCommune(
        originInsee,
        originCp,
        payload.departementCode || selectedCommune.departementCode
      ).toUpperCase();

      for (let i = 0; i < (payload.services || []).length; i++) {
        const srv = payload.services[i];
        if (!matchesCategoryAndBaseFilters(srv)) continue;

        const implInsee = srv.implantationCommuneInsee || originInsee;
        const implNom = srv.implantationCommuneNom || originNom;

        if (originInsee !== communeDetail.insee && implInsee !== originInsee) {
          continue;
        }

        const isOnCommune = isServiceOnSelectedCommune(
          {
            implantationCommuneInsee: implInsee,
            implantationCommuneNom: implNom,
            communeOrigineInsee: originInsee,
            communeOrigineNom: originNom,
          },
          selectedCommune
        );

        const targetLat =
          typeof srv.latitude === "number" ? srv.latitude : payload.lat;
        const targetLon =
          typeof srv.longitude === "number" ? srv.longitude : payload.lon;

        const computedKm = distanceKm(refLat, refLon, targetLat, targetLon);
        const distKm = isOnCommune
          ? Number.isFinite(computedKm)
            ? Math.min(computedKm, 0.4)
            : 0
          : Number.isFinite(computedKm)
            ? computedKm
            : typeof srv.distanceKm === "number" && Number.isFinite(srv.distanceKm)
              ? srv.distanceKm
              : Number.POSITIVE_INFINITY;

        const cleanAddress = formatCleanAddress(srv.adresse);
        const canonicalKey = getServiceCanonicalKey(srv, cleanAddress, i);
        const srvSiret = normalizeSiretDigits(srv.siret);
        const normNom = normalizeSearch(srv.nom);

        const matchedSuggestion =
          (srv.idService && validatedOverrideMap.byId.get(srv.idService.trim())) ||
          validatedOverrideMap.byId.get(canonicalKey) ||
          (srvSiret && validatedOverrideMap.bySiret.get(srvSiret)) ||
          validatedOverrideMap.byNomInsee.get(`nom:${normNom}|${implInsee}`) ||
          (payloadDept
            ? validatedOverrideMap.byNomDept.get(`nom:${normNom}|dept:${payloadDept}`)
            : null) ||
          null;

        if (isClosedSuggestionRow(matchedSuggestion)) continue;

        const mergedSousType =
          matchedSuggestion?.sous_type?.trim() || srv.sousType || null;
        const mergedTelephone =
          matchedSuggestion?.telephone?.trim() || srv.telephone || null;
        const mergedSecondary = matchedSuggestion?.telephones_secondaires?.trim()
          ? parseSecondaryPhones(matchedSuggestion.telephones_secondaires)
          : srv.telephonesSecondaires;
        const mergedEmail =
          matchedSuggestion?.email?.trim() || srv.email || null;
        const mergedSiteWeb =
          normalizeExternalUrl(matchedSuggestion?.site_web) ||
          srv.siteWeb ||
          null;
        const mergedDateVerif = matchedSuggestion
          ? (matchedSuggestion.updated_at || matchedSuggestion.created_at || "").slice(
              0,
              10
            ) || srv.dateDerniereVerification
          : srv.dateDerniereVerification;

        candidates.push({
          ...srv,
          sousType: mergedSousType,
          telephone: mergedTelephone,
          telephonesSecondaires: mergedSecondary,
          email: mergedEmail,
          siteWeb: mergedSiteWeb,
          dateDerniereVerification: mergedDateVerif,
          appliedSuggestionId: matchedSuggestion?.id,
          implantationCommuneInsee: implInsee,
          implantationCommuneNom: implNom,
          communeOrigineNom: originNom,
          communeOrigineCp: originCp,
          communeOrigineInsee: originInsee,
          niveauAffichage: isOnCommune ? 1 : 2,
          isIntercommunalManaged: intercoKeys.has(canonicalKey),
          distanceDepuisSelectionKm: distKm,
          _cleanAddress: cleanAddress,
          _searchHaystack: buildServiceHaystack(
            { ...srv, sousType: mergedSousType },
            cleanAddress
          ),
          _canonicalKey: canonicalKey,
        });
      }
    }

    const dedupedAll = dedupeDisplayServices(candidates);
    const isMairieFilter = normalizeCategoryKey(selectedCategory) === "mairie";

    dedupedAll.sort((a, b) => {
      const dA = a.distanceDepuisSelectionKm ?? Number.POSITIVE_INFINITY;
      const dB = b.distanceDepuisSelectionKm ?? Number.POSITIVE_INFINITY;
      if (Math.abs(dA - dB) > 0.05) {
        return dA - dB;
      }

      if (isMairieFilter) {
        const mA = getMairieRank(a);
        const mB = getMairieRank(b);
        if (mA !== mB) return mA - mB;
      }

      return formatDisplayTitle(a.nom).localeCompare(
        formatDisplayTitle(b.nom),
        "fr"
      );
    });

    if (typeof maxDistanceKm !== "number") {
      return {
        items: dedupedAll,
        effectiveMaxDistanceKm: null,
        wasAutoExpanded: false,
      };
    }

    const catKey = normalizeCategoryKey(selectedCategory);
    const canAutoExpand = AUTO_EXPAND_CATEGORIES.has(catKey);
    let currentLimit = maxDistanceKm;
    const filterByLimit = (limit: number) =>
      dedupedAll.filter((item) => {
        if (isServiceOnSelectedCommune(item, selectedCommune)) return true;
        return (
          typeof item.distanceDepuisSelectionKm === "number" &&
          Number.isFinite(item.distanceDepuisSelectionKm) &&
          item.distanceDepuisSelectionKm <= limit
        );
      });

    let filtered = filterByLimit(currentLimit);

    if (filtered.length === 0 && canAutoExpand && dedupedAll.length > 0) {
      const maxExpandKm = UI_LIMITS.maxExpandDistanceKm;
      const stepKm = UI_LIMITS.expandStepKm;
      while (filtered.length === 0 && currentLimit < maxExpandKm) {
        currentLimit += stepKm;
        filtered = filterByLimit(currentLimit);
      }
    }

    return {
      items: filtered,
      effectiveMaxDistanceKm: currentLimit,
      wasAutoExpanded: currentLimit > maxDistanceKm && filtered.length > 0,
    };
  }, [
    selectedCommune,
    communeDetail,
    liveCommuneMairies,
    neighborDetails,
    activeEpci,
    validatedOverrideMap,
    userCoords,
    selectedCategory,
    maxDistanceKm,
    matchesCategoryAndBaseFilters,
  ]);

  const { effectiveMaxDistanceKm, wasAutoExpanded } = baseRankedServices;

  const metierIndex = useMemo(() => {
    const map = new Map<
      string,
      {
        label: string;
        normLabel: string;
        meta: string;
        distanceKm: number;
        count: number;
      }
    >();

    for (const item of baseRankedServices.items) {
      const label = getMetierSearchLabel(item);
      if (!label) continue;
      const normLabel = normalizeSearch(label);
      const dist = item.distanceDepuisSelectionKm ?? Number.POSITIVE_INFINITY;
      const prev = map.get(normLabel);
      if (!prev) {
        map.set(normLabel, {
          label,
          normLabel,
          meta: item.categorie,
          distanceKm: dist,
          count: 1,
        });
      } else {
        prev.count += 1;
        if (dist < prev.distanceKm) prev.distanceKm = dist;
      }
    }
    return Array.from(map.values());
  }, [baseRankedServices.items]);

  const searchSuggestions = useMemo<SuggestionItem[]>(() => {
    const qNorm = normalizeSearch(serviceQuery);
    if (qNorm.length < 2 || metierIndex.length === 0) return [];

    return metierIndex
      .filter((entry) => matchesPrefixTokens(entry.normLabel, serviceQuery))
      .sort((a, b) => {
        const aStarts = a.normLabel.startsWith(qNorm) ? 0 : 1;
        const bStarts = b.normLabel.startsWith(qNorm) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
        if (Math.abs(a.distanceKm - b.distanceKm) > UI_SEARCH.distanceTieThresholdKm) {
          return a.distanceKm - b.distanceKm;
        }
        return b.count - a.count;
      })
      .slice(0, MAX_SUGGESTIONS)
      .map((entry) => ({
        key: `metier:${entry.normLabel}`,
        label: entry.label,
        meta: `${entry.meta} · ${entry.count}`,
        distanceLabel: formatDistanceLabel(entry.distanceKm),
        distanceKm: entry.distanceKm,
      }));
  }, [metierIndex, serviceQuery]);

  const showSuggestions =
    searchFocused &&
    normalizeSearch(serviceQuery).length >= 2 &&
    searchSuggestions.length > 0;

  const filterServicesByQuery = useCallback(
    (items: DisplayServiceItem[], rawQuery: string) => {
      const q = rawQuery.trim();
      if (!q) return items;

      const qNorm = normalizeSearch(q);
      const matched = items.filter((item) => {
        const hay = item._searchHaystack || "";
        return (
          matchesPrefixTokens(hay, q) ||
          (qNorm.length >= 3 && hay.includes(qNorm))
        );
      });

      return [...matched].sort((a, b) => {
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
    },
    []
  );

  const communeServices = useMemo(
    () => filterServicesByQuery(baseRankedServices.items, debouncedQuery),
    [baseRankedServices.items, debouncedQuery, filterServicesByQuery]
  );

  const readTopTwoServices = useCallback(
    (items: DisplayServiceItem[], queryLabel?: string) => {
      if (!ttsSupported) return;
      const topTwo = items.slice(0, 2);
      if (topTwo.length === 0) {
        speak("Aucun service trouvé dans ce périmètre.");
        return;
      }

      const intro = queryLabel?.trim()
        ? `${items.length} résultat${items.length > 1 ? "s" : ""} pour ${queryLabel.trim()}. `
        : "";

      const lines = topTwo.map(
        (srv, idx) =>
          `${idx === 0 ? "Premier" : "Deuxième"} : ${buildServiceSpokenSummary(srv)}.`
      );

      speak(`${intro}${lines.join(" ")}`);
    },
    [ttsSupported, speak]
  );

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

  const scrollToResults = useCallback(() => {
    resultsHeadingRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  }, []);

  function handleSelectCommune(item: CommuneIndexItem) {
    pendingVoiceReadQueryRef.current = null;
    stopSpeaking();
    setSelectedCommune(item);
    setCommuneQuery("");
    setRemoteCommunes([]);
    setServiceQuery("");
    setDebouncedQuery("");
    setMaxDistanceKm(DEFAULT_MAX_DISTANCE_KM);
    setUserCoords(null);
    setGeoInfo(null);
    setPickerOpen(false);
  }

  function handlePickSuggestion(label: string) {
    pendingVoiceReadQueryRef.current = null;
    setServiceQuery(label);
    setDebouncedQuery(label);
    setSearchFocused(false);
    searchInputRef.current?.blur();
    requestAnimationFrame(() => {
      scrollToResults();
    });
  }

  async function selectCommuneByCoords(lat: number, lon: number) {
    try {
      const res = await fetch(
        `${UI_ENDPOINTS.geoApiBase}/communes?lat=${encodeURIComponent(
          lat
        )}&lon=${encodeURIComponent(
          lon
        )}&fields=code,nom,codesPostaux,population,centre,epci,departement&limit=1`
      );
      if (!res.ok) return;
      const list = (await res.json()) as GeoCommuneResponseItem[];
      const first = Array.isArray(list) ? list[0] : null;
      if (!first) return;
      const mapped = mapGeoCommune(first);
      setUserCoords({ lat, lon });
      setSelectedCommune(mapped);
      setCommuneQuery("");
      setRemoteCommunes([]);
      setServiceQuery("");
      setDebouncedQuery("");
      setMaxDistanceKm(DEFAULT_MAX_DISTANCE_KM);
      setPickerOpen(false);
      setGeoInfo(
        `Position mise à jour : ${mapped.nom} (${mapped.codePostal})`
      );
    } catch {
      // ignore
    }
  }

  async function fallbackIpGeolocation() {
    try {
      const res = await fetch(UI_ENDPOINTS.ipGeoFallback);
      if (!res.ok) throw new Error("IP geoloc indisponible");
      const json = await res.json();
      if (
        json?.success &&
        typeof json.latitude === "number" &&
        typeof json.longitude === "number"
      ) {
        await selectCommuneByCoords(json.latitude, json.longitude);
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
      async (pos) => {
        await selectCommuneByCoords(pos.coords.latitude, pos.coords.longitude);
        setGeoLoading(false);
      },
      async (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          setGeoLoading(false);
          setGeoError(
            "Accès à la position refusé. Utilisez le bandeau du haut ou saisissez une commune."
          );
          return;
        }
        const ok = await fallbackIpGeolocation();
        setGeoLoading(false);
        if (!ok) {
          setGeoError(
            "Position GPS/Wi-Fi indisponible. Saisissez le nom de votre commune."
          );
        }
      },
      {
        enableHighAccuracy: false,
        timeout: UI_LIMITS.geolocationTimeoutMs,
        maximumAge: UI_LIMITS.geolocationMaxAgeMs,
      }
    );
  }

  const hasActiveServiceFilter =
    selectedCategory !== "ALL" ||
    serviceQuery.trim().length > 0 ||
    maxDistanceKm !== null;

  const activeDeptCode = selectedCommune
    ? resolveDeptCodeFromCommune(
        selectedCommune.insee,
        selectedCommune.codePostal,
        selectedCommune.departementCode
      )
    : "";

  const activeDeptLabel =
    selectedCommune?.departementNom ||
    (activeDeptCode ? departementNames[activeDeptCode] : "") ||
    (activeDeptCode ? `Département ${activeDeptCode}` : "");

  const currentCommune = selectedCommune;
  const isWaitingForDetail =
    currentCommune !== null &&
    communeLoading &&
    (!communeDetail ||
      !doesDetailMatchSelectedCommune(communeDetail, currentCommune));

  useEffect(() => {
    const pendingQuery = pendingVoiceReadQueryRef.current;
    if (!pendingQuery || isWaitingForDetail) return;

    pendingVoiceReadQueryRef.current = null;
    readTopTwoServices(communeServices, pendingQuery);
  }, [communeServices, isWaitingForDetail, readTopTwoServices]);

  useEffect(() => {
    if (
      !pendingAutoScrollRef.current ||
      !selectedCommune ||
      isWaitingForDetail ||
      communeServices.length === 0
    ) {
      return;
    }

    pendingAutoScrollRef.current = false;
    const timer = setTimeout(() => {
      scrollToResults();
    }, 150);

    return () => clearTimeout(timer);
  }, [
    selectedCommune,
    isWaitingForDetail,
    communeServices.length,
    scrollToResults,
  ]);

  return (
    <div className="bg-sable text-ink font-sans min-h-screen">
      {/* Bandeau compact en dégradé vert émeraude (cohérent avec Agenda, Météo & Balades) */}
      <section className="bg-gradient-to-br from-[#10B981] via-territoire to-[#047857] text-white shadow-sm">
        <div className="max-w-6xl mx-auto px-4 py-4 sm:py-6 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl sm:text-4xl font-extrabold tracking-tight text-white leading-tight">
              Les services près de chez vous
            </h1>
            <p className="text-small sm:text-body text-white/90 mt-1 max-w-2xl leading-snug">
              Mairies, santé, commerces, démarches… tous les services du
              quotidien.
            </p>
          </div>

          <Link
            href={UI_PATHS.proposeRoute}
            className={`min-h-10 w-fit inline-flex items-center gap-1.5 px-4 py-2 rounded-control bg-white text-territoire hover:bg-territoire-tint text-small font-display font-extrabold transition shrink-0 shadow-card ${focusClass}`}
          >
            <Plus className="w-4 h-4 shrink-0" aria-hidden />
            <span>Proposer votre service</span>
          </Link>
        </div>
        <div className="h-1 w-full bg-gradient-to-r from-[#6EE7B7] via-white/70 to-[#059669]" />
      </section>

      <div className="max-w-6xl mx-auto px-4 py-5 sm:py-7 space-y-5">
        <section className="space-y-4">
          <div className="flex items-center justify-between gap-2 rounded-control bg-surface px-4 py-2.5 shadow-card">
            <div className="flex items-center gap-2 min-w-0">
              <MapPin className="w-4 h-4 text-territoire shrink-0" aria-hidden />
              <span className="text-small font-display font-bold text-ink truncate">
                {selectedCommune
                  ? `${formatDisplayTitle(selectedCommune.nom)}${
                      selectedCommune.codePostal
                        ? ` (${selectedCommune.codePostal})`
                        : ""
                    }`
                  : "Position du bandeau"}
              </span>
            </div>

            <button
              type="button"
              onClick={() => setPickerOpen((prev) => !prev)}
              aria-expanded={pickerOpen}
              className={`min-h-9 px-3 rounded-full text-xs font-display font-bold text-territoire hover:bg-territoire-tint inline-flex items-center gap-1 shrink-0 cursor-pointer ${focusClass}`}
            >
              <span>{selectedCommune ? "Autre commune" : "Choisir"}</span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform ${
                  pickerOpen ? "rotate-180" : ""
                }`}
                aria-hidden
              />
            </button>
          </div>

          {pickerOpen && (
            <div className="rounded-card bg-surface p-4 shadow-card space-y-3">
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search
                    className="w-4 h-4 text-territoire absolute left-3.5 top-1/2 -translate-y-1/2"
                    aria-hidden
                  />
                  <input
                    type="text"
                    value={communeQuery}
                    onChange={(e) => setCommuneQuery(e.target.value)}
                    placeholder="Commune ou code postal..."
                    className={`min-h-11 w-full pl-10 pr-9 rounded-control bg-sable border border-line/80 text-small font-semibold text-ink placeholder:text-ink-soft/75 focus:bg-surface focus:outline-none focus:border-territoire ${focusClass}`}
                  />
                  {communeQuery && (
                    <button
                      type="button"
                      onClick={() => setCommuneQuery("")}
                      aria-label="Effacer la commune"
                      className={`min-h-9 min-w-9 flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 text-ink-soft hover:text-ink rounded-full cursor-pointer ${focusClass}`}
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
                  className={`min-h-11 min-w-11 shrink-0 rounded-control bg-territoire text-white flex items-center justify-center hover:brightness-105 transition cursor-pointer shadow-xs ${focusClass}`}
                >
                  <LocateFixed className="w-4 h-4" aria-hidden />
                </button>
              </div>

              {remoteCommunes.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {remoteCommunes.map((c) => {
                    const refLat = userCoords?.lat ?? selectedCommune?.lat;
                    const refLon = userCoords?.lon ?? selectedCommune?.lon;
                    const distLabel =
                      typeof refLat === "number" &&
                      typeof refLon === "number" &&
                      (refLat !== 0 || refLon !== 0)
                        ? formatDistanceLabel(
                            distanceKm(refLat, refLon, c.lat, c.lon)
                          )
                        : null;

                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => handleSelectCommune(c)}
                        className={`min-h-9 px-3 py-1.5 rounded-full bg-sable hover:bg-territoire-tint text-xs font-display font-bold text-ink transition cursor-pointer tabular-nums ${focusClass}`}
                      >
                        {formatDisplayTitle(c.nom)}{" "}
                        {c.codePostal ? `(${c.codePostal})` : ""}
                        {c.departementCode ? ` (${c.departementCode})` : ""}
                        {distLabel ? ` · ${distLabel}` : ""}
                      </button>
                    );
                  })}
                </div>
              )}

              {selectedCommune &&
                (activeDeptLabel ||
                  selectedCommune.epciNom ||
                  (selectedCommune.groupements &&
                    selectedCommune.groupements.length > 0)) && (
                  <div className="pt-2 border-t border-line/70 text-xs text-ink-soft space-y-1">
                    {activeDeptLabel && (
                      <p>
                        Département :{" "}
                        <strong className="text-ink">
                          {activeDeptLabel}
                          {activeDeptCode ? ` (${activeDeptCode})` : ""}
                        </strong>
                      </p>
                    )}
                    {selectedCommune.epciNom && (
                      <p>
                        EPCI :{" "}
                        <strong className="text-ink">
                          {formatDisplayTitle(selectedCommune.epciNom)}
                        </strong>
                      </p>
                    )}
                  </div>
                )}
            </div>
          )}

          {geoInfo && (
            <p className="text-xs font-semibold text-ok px-1">{geoInfo}</p>
          )}
          {geoError && (
            <p className="text-xs font-semibold text-danger px-1">{geoError}</p>
          )}

          <div className="relative">
            <Search
              className="w-5 h-5 text-territoire absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden
            />
            <input
              ref={searchInputRef}
              type="text"
              value={serviceQuery}
              onChange={(e) => {
                setServiceQuery(e.target.value);
                setSearchFocused(true);
              }}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setTimeout(() => setSearchFocused(false), 150)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setSearchFocused(false);
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  pendingVoiceReadQueryRef.current = null;
                  setDebouncedQuery(serviceQuery);
                  setSearchFocused(false);
                  searchInputRef.current?.blur();
                  requestAnimationFrame(() => {
                    scrollToResults();
                  });
                }
              }}
              autoComplete="off"
              aria-autocomplete="list"
              aria-expanded={showSuggestions}
              placeholder="Rechercher un service (mairie, poste, kiné...)"
              className={`h-12 w-full pl-11 ${
                serviceQuery ? "pr-20" : "pr-12"
              } rounded-full bg-surface text-body text-ink placeholder:text-ink-soft shadow-card focus:outline-none focus:ring-2 focus:ring-territoire/30 ${focusClass}`}
            />
            <div className="flex items-center gap-0.5 absolute right-1.5 top-1/2 -translate-y-1/2">
              <VoiceMicButton
                onTranscript={(transcript) => {
                  stopSpeaking();
                  pendingVoiceReadQueryRef.current = transcript;
                  setServiceQuery(transcript);
                  setDebouncedQuery(transcript);
                  setSearchFocused(false);
                  requestAnimationFrame(() => scrollToResults());
                }}
              />
              {serviceQuery && (
                <button
                  type="button"
                  onClick={() => {
                    pendingVoiceReadQueryRef.current = null;
                    stopSpeaking();
                    setServiceQuery("");
                    setDebouncedQuery("");
                    setSearchFocused(false);
                  }}
                  aria-label="Effacer la recherche"
                  className={`min-h-10 min-w-10 flex items-center justify-center text-ink-soft hover:text-ink rounded-full cursor-pointer ${focusClass}`}
                >
                  <X className="w-4 h-4" aria-hidden />
                </button>
              )}
            </div>

            {showSuggestions && (
              <ul
                role="listbox"
                aria-label="Suggestions de services"
                className="absolute z-30 left-0 right-0 mt-1.5 rounded-card bg-surface shadow-card overflow-hidden divide-y divide-line/70 border border-line/70"
              >
                {searchSuggestions.map((s) => (
                  <li key={s.key} role="option" aria-selected={false}>
                    <button
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handlePickSuggestion(s.label);
                      }}
                      className={`w-full px-4 py-2.5 text-left hover:bg-territoire-tint transition flex items-center justify-between gap-3 cursor-pointer ${focusClass}`}
                    >
                      <div className="min-w-0">
                        <p className="text-small font-display font-bold text-ink truncate">
                          {s.label}
                        </p>
                        {s.meta && (
                          <p className="text-xs text-ink-soft truncate">
                            {s.meta}
                          </p>
                        )}
                      </div>
                      <span className="shrink-0 text-xs font-display font-bold text-territoire bg-territoire-tint px-2.5 py-0.5 rounded-full tabular-nums">
                        {s.distanceLabel ?? "Sur place"}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {selectedCommune &&
            (serviceQuery.trim().length > 0 || selectedCategory !== "ALL") && (
              <div className="flex items-center justify-between gap-2 rounded-control bg-surface px-4 py-2.5 shadow-card">
                <p className="text-small font-display font-bold text-ink truncate tabular-nums">
                  {isWaitingForDetail
                    ? "Recherche en cours…"
                    : `${communeServices.length} ${
                        communeServices.length > 1 ? "résultats" : "résultat"
                      }${
                        serviceQuery.trim()
                          ? ` pour « ${serviceQuery.trim()} »`
                          : ""
                      }`}
                </p>
                <div className="flex items-center gap-2 shrink-0">
                  {communeServices.length > 0 && (
                    <button
                      type="button"
                      onClick={scrollToResults}
                      className={`min-h-9 px-3 rounded-full bg-territoire text-white text-xs font-display font-bold hover:brightness-110 transition cursor-pointer ${focusClass}`}
                    >
                      Voir
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      pendingVoiceReadQueryRef.current = null;
                      stopSpeaking();
                      setSelectedCategory("ALL");
                      setServiceQuery("");
                      setDebouncedQuery("");
                    }}
                    className={`min-h-9 px-2.5 rounded-full text-xs font-display font-bold text-territoire hover:bg-territoire-tint transition cursor-pointer ${focusClass}`}
                  >
                    Effacer
                  </button>
                </div>
              </div>
            )}

          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-h2 font-extrabold text-ink">
                Catégories
              </h2>
              {hasActiveServiceFilter && (
                <button
                  type="button"
                  onClick={() => {
                    pendingVoiceReadQueryRef.current = null;
                    stopSpeaking();
                    setSelectedCategory("ALL");
                    setServiceQuery("");
                    setDebouncedQuery("");
                    setMaxDistanceKm(null);
                  }}
                  className={`min-h-9 px-3 text-small font-display font-bold text-territoire hover:underline rounded-control cursor-pointer ${focusClass}`}
                >
                  Tout afficher
                </button>
              )}
            </div>

            <div className="grid grid-cols-4 gap-2.5">
              {QUICK_CATEGORIES.map((cat) => {
                const active = selectedCategory === cat.id;
                const { bg, text, Icon } = getCategoryVisual(cat.id);
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setSelectedCategory(cat.id)}
                    aria-pressed={active}
                    className={`flex flex-col items-center text-center gap-1.5 p-1.5 rounded-2xl transition cursor-pointer ${focusClass}`}
                  >
                    <span
                      className={`w-12 h-12 sm:w-14 sm:h-14 rounded-2xl ${bg} ${text} flex items-center justify-center transition shadow-xs ${
                        active ? "ring-2 ring-territoire scale-105" : ""
                      }`}
                    >
                      <Icon className="w-5 h-5 sm:w-6 sm:h-6" aria-hidden />
                    </span>
                    <span className="text-[12px] sm:text-[13px] leading-tight font-display font-bold text-ink">
                      {cat.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {!selectedCommune && (
          <section className="rounded-card bg-surface p-6 text-center space-y-2 shadow-card">
            <p className="text-[16px] font-display font-bold text-ink">
              Chargement de votre position…
            </p>
            <p className="text-small text-ink-soft max-w-xl mx-auto">
              Si aucune commune ne s&apos;affiche, utilisez le bandeau en haut
              ou cliquez sur « Choisir » ci-dessus.
            </p>
          </section>
        )}

        {selectedCommune && (
          <section className="space-y-4">
            <div className="rounded-card bg-surface p-4 sm:p-5 shadow-card space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <label
                  htmlFor="territoire-radius-range"
                  className="font-display text-small font-bold text-ink"
                >
                  Rayon autour de {formatDisplayTitle(selectedCommune.nom)}
                </label>
                <span className="px-3 py-0.5 rounded-full bg-territoire text-white text-xs font-display font-extrabold tabular-nums">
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
                    background: `linear-gradient(to right, var(--color-territoire, #059669) 0%, var(--color-territoire, #059669) ${distancePct}%, var(--color-line, #E2E8F0) ${distancePct}%, var(--color-line, #E2E8F0) 100%)`,
                  }}
                  className={`w-full h-2 rounded-full appearance-none cursor-pointer accent-territoire ${focusClass}`}
                />
                <div className="flex items-center justify-between text-[11px] font-display font-bold text-ink-soft mt-1.5 px-0.5 tabular-nums">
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
              <h2
                id="resultats-territoire"
                ref={resultsHeadingRef}
                className="font-display text-h2 font-extrabold text-ink scroll-mt-24"
              >
                Services rattachés à {formatDisplayTitle(selectedCommune.nom)}
              </h2>
              <div className="flex items-center gap-2 flex-wrap">
                {!isWaitingForDetail && communeServices.length > 0 && ttsSupported && (
                  <button
                    type="button"
                    onClick={() =>
                      speaking
                        ? stopSpeaking()
                        : readTopTwoServices(communeServices, debouncedQuery)
                    }
                    aria-pressed={speaking}
                    className={`min-h-9 px-3 rounded-full text-xs font-display font-bold inline-flex items-center gap-1.5 transition cursor-pointer shadow-xs ${focusClass} ${
                      speaking
                        ? "bg-territoire text-white"
                        : "bg-surface text-ink hover:bg-territoire-tint hover:text-territoire"
                    }`}
                  >
                    {speaking ? (
                      <>
                        <Square className="w-3.5 h-3.5 fill-current" aria-hidden />
                        <span>Stop</span>
                      </>
                    ) : (
                      <>
                        <Volume2 className="w-3.5 h-3.5" aria-hidden />
                        <span>Lire les 2 premiers</span>
                      </>
                    )}
                  </button>
                )}
                <span className="text-small font-display font-bold text-ink-soft tabular-nums">
                  {isWaitingForDetail
                    ? "Chargement…"
                    : `${communeServices.length} ${
                        communeServices.length > 1 ? "résultats" : "résultat"
                      }${neighborLoading ? " · voisins…" : ""}`}
                </span>
              </div>
            </div>

            {wasAutoExpanded && (
              <p className="text-small text-ink-soft bg-surface rounded-control px-4 py-2.5 shadow-xs tabular-nums">
                Aucun résultat dans un rayon de {maxDistanceKm} km : recherche
                élargie automatiquement à{" "}
                <strong className="text-ink">
                  ≤ {effectiveMaxDistanceKm} km
                </strong>
                .
              </p>
            )}

            {isWaitingForDetail && (
              <div className="rounded-card bg-surface p-6 text-body font-semibold text-ink shadow-card">
                Chargement des services de{" "}
                {formatDisplayTitle(selectedCommune.nom)}...
              </div>
            )}

            {!isWaitingForDetail && communeError && (
              <div className="rounded-card bg-surface border border-danger p-6 text-body text-danger font-semibold shadow-card">
                {communeError}
              </div>
            )}

            {!isWaitingForDetail &&
              !communeError &&
              visibleServices.length > 0 && (
                <>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {visibleServices.map((srv, idx) => (
                      <ServiceCard
                        key={`${srv._canonicalKey || srv.idService || "srv"}-${srv.implantationCommuneInsee || srv.communeOrigineInsee || idx}-${idx}`}
                        srv={srv}
                        onSuggestEdit={(target) => setServiceToEdit(target)}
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
                        className={`min-h-12 px-6 py-3 rounded-full bg-surface hover:bg-territoire-tint text-small font-display font-bold text-ink shadow-card transition cursor-pointer tabular-nums ${focusClass}`}
                      >
                        Afficher plus de résultats ({remainingCount}{" "}
                        {remainingCount > 1 ? "restants" : "restant"})
                      </button>
                    </div>
                  )}
                </>
              )}

            {!isWaitingForDetail &&
              !communeError &&
              communeServices.length === 0 && (
                <div className="rounded-card bg-surface p-6 text-center space-y-3 shadow-card">
                  <p className="text-[16px] font-semibold text-ink">
                    Aucun service correspondant dans ce périmètre autour de{" "}
                    {formatDisplayTitle(selectedCommune.nom)}.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      pendingVoiceReadQueryRef.current = null;
                      stopSpeaking();
                      setSelectedCategory("ALL");
                      setServiceQuery("");
                      setDebouncedQuery("");
                      setMaxDistanceKm(null);
                    }}
                    className={`min-h-12 px-5 py-2.5 rounded-control bg-territoire text-white text-small font-display font-bold hover:brightness-110 transition cursor-pointer ${focusClass}`}
                  >
                    Voir tous les services
                  </button>
                </div>
              )}
          </section>
        )}
      </div>

      {serviceToEdit && (
        <ProposerModificationModal
          srv={serviceToEdit}
          deptCode={activeDeptCode}
          onClose={() => setServiceToEdit(null)}
        />
      )}
    </div>
  );
}
