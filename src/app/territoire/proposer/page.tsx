"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Building2,
  CheckCircle2,
  Clock,
  MapPin,
  Phone,
  Send,
  Sparkles,
} from "lucide-react";
import { supabase } from "@/lib/supabase";

interface CommuneOption {
  insee: string;
  nom: string;
  codePostal: string;
  lat: number;
  lon: number;
}

interface GeoCommuneApiItem {
  code: string;
  nom: string;
  codesPostaux?: string[];
  centre?: {
    coordinates?: [number, number];
  };
}

interface BanFeature {
  geometry?: {
    coordinates?: [number, number];
  };
  properties?: {
    label?: string;
    postcode?: string;
    citycode?: string;
  };
}

const SERVICE_CATEGORIES = [
  "Artisanat & dépannage",
  "Commerce & alimentation de proximité",
  "Santé & bien-être",
  "Aide à la personne & solidarité",
  "Mairie & démarches",
  "Service public & France Services",
  "La Poste & relais",
  "Culture & vie associative",
  "Tourisme & hébergement",
  "Autre service de proximité",
];

const focusClass =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

function getBasePath(): string {
  return (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/$/, "");
}

function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function deriveDepartementCode(
  insee: string | null,
  cp: string | null
): string | null {
  const cleanInsee = (insee || "").trim();
  if (/^(97|98)\d{3}$/.test(cleanInsee)) return cleanInsee.slice(0, 3);
  if (/^\d{5}$/.test(cleanInsee)) return cleanInsee.slice(0, 2);

  const cleanCp = (cp || "").trim();
  if (/^(97|98)\d{3}$/.test(cleanCp)) return cleanCp.slice(0, 3);
  if (/^\d{5}$/.test(cleanCp)) return cleanCp.slice(0, 2);

  return null;
}

function sanitizeWebsiteUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^(javascript|data|vbscript|file):/i.test(trimmed)) return null;

  const withProto = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;

  try {
    const parsed = new URL(withProto);
    if (!["http:", "https:"].includes(parsed.protocol)) return null;
    if (!parsed.hostname || !parsed.hostname.includes(".")) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

async function resolveCommuneFallback(
  communeNom: string,
  cp: string | null
): Promise<CommuneOption | null> {
  const cleanCp = (cp || "").trim();
  const cleanNom = communeNom.trim();

  try {
    const params = new URLSearchParams({
      fields: "code,nom,codesPostaux,centre",
      limit: "5",
    });
    if (/^\d{5}$/.test(cleanCp)) {
      params.set("codePostal", cleanCp);
    }
    if (cleanNom.length >= 2) {
      params.set("nom", cleanNom);
    }

    const res = await fetch(
      `https://geo.api.gouv.fr/communes?${params.toString()}`,
      { signal: AbortSignal.timeout(6000) }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as GeoCommuneApiItem[];
    if (!Array.isArray(data) || data.length === 0) return null;

    const exact =
      data.find(
        (d) =>
          normalizeText(d.nom) === normalizeText(cleanNom) &&
          (!cleanCp || (d.codesPostaux || []).includes(cleanCp))
      ) || data[0];

    return {
      insee: exact.code,
      nom: exact.nom,
      codePostal: exact.codesPostaux?.[0] || cleanCp || "",
      lon: exact.centre?.coordinates?.[0] ?? 0,
      lat: exact.centre?.coordinates?.[1] ?? 0,
    };
  } catch {
    return null;
  }
}

async function geocodeAddressBan(
  adresse: string,
  communeNom: string,
  cp: string | null,
  insee: string | null
): Promise<{
  lat: number | null;
  lon: number | null;
  postcode: string | null;
  citycode: string | null;
}> {
  const cleanAddr = adresse.trim();
  if (!cleanAddr) {
    return { lat: null, lon: null, postcode: null, citycode: null };
  }

  try {
    const query = [cleanAddr, cp || "", communeNom].filter(Boolean).join(" ");
    const params = new URLSearchParams({
      q: query,
      limit: "1",
    });
    if (insee && /^\d{5}$/.test(insee)) {
      params.set("citycode", insee);
    }

    const res = await fetch(
      `https://api-adresse.data.gouv.fr/search/?${params.toString()}`,
      { signal: AbortSignal.timeout(6000) }
    );
    if (!res.ok) {
      return { lat: null, lon: null, postcode: null, citycode: null };
    }

    const json = (await res.json()) as { features?: BanFeature[] };
    const first = json?.features?.[0];
    const lon = first?.geometry?.coordinates?.[0];
    const lat = first?.geometry?.coordinates?.[1];

    return {
      lat: typeof lat === "number" && Number.isFinite(lat) ? lat : null,
      lon: typeof lon === "number" && Number.isFinite(lon) ? lon : null,
      postcode: first?.properties?.postcode || null,
      citycode: first?.properties?.citycode || null,
    };
  } catch {
    return { lat: null, lon: null, postcode: null, citycode: null };
  }
}

export default function ProposerServicePage() {
  const mountedAtRef = useRef<number>(Date.now());
  const blurTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skipNextCommuneLookupRef = useRef<boolean>(false);

  const [communesList, setCommunesList] = useState<CommuneOption[]>([]);
  const [remoteSuggestions, setRemoteSuggestions] = useState<CommuneOption[]>([]);
  const [selectedCommune, setSelectedCommune] = useState<CommuneOption | null>(
    null
  );
  const [showCommuneDropdown, setShowCommuneDropdown] = useState(false);

  const [categorie, setCategorie] = useState(SERVICE_CATEGORIES[0]);
  const [sousType, setSousType] = useState("");
  const [nom, setNom] = useState("");
  const [commune, setCommune] = useState("");
  const [codePostal, setCodePostal] = useState("");
  const [adresse, setAdresse] = useState("");
  const [perimetreDesserte, setPerimetreDesserte] = useState("");
  const [telephone, setTelephone] = useState("");
  const [siteWeb, setSiteWeb] = useState("");
  const [horairesTexte, setHorairesTexte] = useState("");
  const [description, setDescription] = useState("");
  const [siret, setSiret] = useState("");
  const [emailContact, setEmailContact] = useState("");

  // Piège anti-robot (honeypot)
  const [honeypot, setHoneypot] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [submittedSuccess, setSubmittedSuccess] = useState(false);

  useEffect(() => {
    mountedAtRef.current = Date.now();
    const basePath = getBasePath();

    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const prefillNom = (params.get("nom") || "").trim();
      const prefillCommune = (params.get("commune") || "").trim();
      if (prefillNom) setNom(prefillNom);
      if (prefillCommune) {
        skipNextCommuneLookupRef.current = true;
        setCommune(prefillCommune);
      }
    }

    async function loadLocalCommunes() {
      for (const candidateUrl of [
        `${basePath}/data/somme/index.json`,
        `${basePath}/data/dept-80/index.json`,
      ]) {
        try {
          const res = await fetch(candidateUrl);
          if (!res.ok) continue;
          const json = (await res.json()) as { communes?: CommuneOption[] };
          if (Array.isArray(json?.communes) && json.communes.length > 0) {
            setCommunesList(json.communes);
            return;
          }
        } catch {
          // Essayer l'URL suivante
        }
      }
    }

    loadLocalCommunes();

    return () => {
      if (blurTimeoutRef.current) clearTimeout(blurTimeoutRef.current);
    };
  }, []);

  const localSuggestions = useMemo(() => {
    const q = normalizeText(commune);
    if (q.length < 2 || communesList.length === 0) return [];
    return communesList
      .filter(
        (c) =>
          normalizeText(c.nom).includes(q) || c.codePostal.startsWith(q)
      )
      .slice(0, 7);
  }, [commune, communesList]);

  useEffect(() => {
    if (skipNextCommuneLookupRef.current) {
      skipNextCommuneLookupRef.current = false;
      return;
    }

    const q = commune.trim();
    if (normalizeText(q).length < 2 || selectedCommune) {
      setRemoteSuggestions([]);
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const isPostal = /^\d{2,5}$/.test(q);
        const params = new URLSearchParams({
          fields: "code,nom,codesPostaux,centre",
          limit: "7",
        });
        if (isPostal) {
          params.set("codePostal", q);
        } else {
          params.set("nom", q);
          params.set("boost", "population");
        }

        const res = await fetch(
          `https://geo.api.gouv.fr/communes?${params.toString()}`,
          { signal: controller.signal }
        );
        if (!res.ok) return;
        const data = (await res.json()) as GeoCommuneApiItem[];
        const mapped: CommuneOption[] = (Array.isArray(data) ? data : []).map(
          (item) => ({
            insee: item.code,
            nom: item.nom,
            codePostal: item.codesPostaux?.[0] || "",
            lon: item.centre?.coordinates?.[0] ?? 0,
            lat: item.centre?.coordinates?.[1] ?? 0,
          })
        );
        setRemoteSuggestions(mapped);
      } catch {
        // Ignorer les annulations ou erreurs réseau ponctuelles
      }
    }, 200);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [commune, selectedCommune]);

  const communeSuggestions = useMemo(() => {
    const merged = [...localSuggestions, ...remoteSuggestions];
    const seen = new Set<string>();
    const out: CommuneOption[] = [];
    for (const item of merged) {
      if (seen.has(item.insee)) continue;
      seen.add(item.insee);
      out.push(item);
      if (out.length >= 7) break;
    }
    return out;
  }, [localSuggestions, remoteSuggestions]);

  function handlePickCommune(item: CommuneOption) {
    skipNextCommuneLookupRef.current = true;
    setSelectedCommune(item);
    setCommune(item.nom);
    if (item.codePostal) {
      setCodePostal(item.codePostal);
    }
    setShowCommuneDropdown(false);
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setErrorMsg("");

    if (honeypot.trim() !== "") {
      setSubmittedSuccess(true);
      return;
    }

    if (Date.now() - mountedAtRef.current < 3000) {
      setErrorMsg(
        "Merci de prendre quelques instants pour vérifier les informations."
      );
      return;
    }

    const lastSubmit = Number(
      sessionStorage.getItem("last_service_submit_at") || "0"
    );
    if (Date.now() - lastSubmit < 60000) {
      setErrorMsg(
        "Vous venez déjà d'envoyer une demande. Patientez une minute."
      );
      return;
    }

    if (!nom.trim() || !commune.trim() || !description.trim()) {
      setErrorMsg(
        "Veuillez renseigner le nom du service, la commune et la description."
      );
      return;
    }

    if (!supabase) {
      setErrorMsg(
        "Le service de soumission est temporairement indisponible (configuration Supabase manquante)."
      );
      return;
    }

    setSubmitting(true);

    try {
      const cleanCpInput = codePostal.trim() || null;
      let matched =
        selectedCommune ||
        communesList.find(
          (c) =>
            normalizeText(c.nom) === normalizeText(commune) &&
            (!cleanCpInput || c.codePostal === cleanCpInput)
        ) ||
        communeSuggestions.find(
          (c) =>
            normalizeText(c.nom) === normalizeText(commune) &&
            (!cleanCpInput || !c.codePostal || c.codePostal === cleanCpInput)
        ) ||
        null;

      if (!matched) {
        matched = await resolveCommuneFallback(commune, cleanCpInput);
      }

      const resolvedInsee = matched?.insee ?? null;
      const resolvedNomCommune = matched?.nom ?? commune.trim();
      const resolvedCp = cleanCpInput || matched?.codePostal || null;
      let resolvedLat =
        typeof matched?.lat === "number" && matched.lat !== 0
          ? matched.lat
          : null;
      let resolvedLon =
        typeof matched?.lon === "number" && matched.lon !== 0
          ? matched.lon
          : null;

      if (adresse.trim()) {
        const ban = await geocodeAddressBan(
          adresse,
          resolvedNomCommune,
          resolvedCp,
          resolvedInsee
        );
        if (ban.lat !== null && ban.lon !== null) {
          resolvedLat = ban.lat;
          resolvedLon = ban.lon;
        }
      }

      const resolvedDeptCode = deriveDepartementCode(resolvedInsee, resolvedCp);

      if (!resolvedDeptCode) {
        setErrorMsg(
          "Veuillez sélectionner une commune dans la liste ou renseigner un code postal valide (ex: 80134, 62000...)."
        );
        setSubmitting(false);
        return;
      }

      const cleanUrl = sanitizeWebsiteUrl(siteWeb);
      if (siteWeb.trim() && !cleanUrl) {
        setErrorMsg(
          "L'adresse du site web ou de la page semble invalide (ex: https://exemple.fr)."
        );
        setSubmitting(false);
        return;
      }

      const cleanSiret = siret.replace(/\s+/g, "").toUpperCase().trim();
      const validSiret =
        /^\d{14}$/.test(cleanSiret) || /^W\d{9}$/.test(cleanSiret)
          ? cleanSiret
          : null;

      const cleanPhone = telephone.replace(/\s+/g, " ").trim() || null;

      const { error: insertError } = await supabase
        .from("territoire_services")
        .insert({
          departement_code: resolvedDeptCode,
          commune_insee: resolvedInsee,
          commune_nom: resolvedNomCommune,
          code_postal: resolvedCp,
          categorie,
          sous_type: sousType.trim() || null,
          nom: nom.trim(),
          adresse: adresse.trim() || null,
          perimetre_desserte: perimetreDesserte.trim() || null,
          telephone: cleanPhone,
          site_web: cleanUrl,
          horaires_texte: horairesTexte.trim() || null,
          description: description.trim(),
          siret: validSiret,
          email_contact: emailContact.trim() || null,
          latitude: resolvedLat,
          longitude: resolvedLon,
          status: "to_verify",
        });

      if (insertError) {
        throw new Error(
          insertError.message || "Impossible d'enregistrer la demande."
        );
      }

      sessionStorage.setItem("last_service_submit_at", String(Date.now()));
      setSubmittedSuccess(true);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "réessayez plus tard.";
      setErrorMsg("Une erreur est survenue : " + message);
    } finally {
      setSubmitting(false);
    }
  }

  function resetForm() {
    setCategorie(SERVICE_CATEGORIES[0]);
    setSousType("");
    setNom("");
    setCommune("");
    setSelectedCommune(null);
    setCodePostal("");
    setAdresse("");
    setPerimetreDesserte("");
    setTelephone("");
    setSiteWeb("");
    setHorairesTexte("");
    setDescription("");
    setSiret("");
    setEmailContact("");
    setErrorMsg("");
    setSubmittedSuccess(false);
    mountedAtRef.current = Date.now();
  }

  const inputClass =
    "w-full min-h-11 px-3.5 py-2.5 rounded-control bg-sable border border-line text-ink placeholder:text-ink-soft focus:outline-none focus:bg-surface transition " +
    focusClass;

  return (
    <div className="bg-sable text-ink font-sans">
      <section className="bg-gradient-to-br from-primary via-somme-lagoon to-meteo text-white border-b border-primary/30 shadow-sm">
        <div className="max-w-3xl mx-auto px-4 py-5 sm:py-7">
          <h1 className="font-display text-h1 sm:text-3xl font-extrabold tracking-tight text-white leading-tight">
            Référencer un service de proximité
          </h1>
          <p className="text-body text-white/90 mt-1.5 leading-relaxed">
            Artisan, commerce local, professionnel de santé, association ou
            permanence : faites connaître votre activité aux habitants de votre
            commune.
          </p>
        </div>
        <div className="h-1 w-full bg-gradient-to-r from-amber via-amber-tint to-somme-lagoon" />
      </section>

      <div className="max-w-3xl mx-auto px-4 py-6 sm:py-8">
        {submittedSuccess ? (
          <div className="bg-surface p-8 rounded-card border border-line shadow-card text-center space-y-4">
            <div className="w-14 h-14 rounded-control bg-ok/15 border border-ok/30 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-8 h-8 text-ok" aria-hidden />
            </div>
            <h2 className="font-display text-h2 font-extrabold text-ink">
              Demande de référencement envoyée !
            </h2>
            <p className="text-body text-ink-soft leading-relaxed">
              Merci pour votre contribution. Votre fiche va être vérifiée par
              notre équipe avant publication sur{" "}
              <strong className="text-primary">
                Territoire &amp; Vie pratique
              </strong>
              .
            </p>
            <div className="pt-4 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={resetForm}
                className={`min-h-12 px-5 py-2.5 rounded-control bg-amber hover:brightness-95 text-white font-display text-small font-extrabold transition shadow-card cursor-pointer ${focusClass}`}
              >
                Ajouter un autre service
              </button>
              <Link
                href="/territoire/"
                className={`min-h-12 px-5 py-2.5 rounded-control bg-sable hover:bg-primary-tint border border-line text-ink font-display text-small font-bold inline-flex items-center justify-center transition ${focusClass}`}
              >
                Retour à l&apos;annuaire
              </Link>
            </div>
          </div>
        ) : (
          <form
            onSubmit={handleSubmit}
            className="bg-surface p-6 sm:p-7 rounded-card border border-line shadow-card space-y-6 text-small"
          >
            {/* Champ piège anti-robot */}
            <div
              aria-hidden="true"
              style={{
                position: "absolute",
                left: "-9999px",
                width: "1px",
                height: "1px",
                overflow: "hidden",
              }}
            >
              <label htmlFor="company_fax_check">Fax de secours</label>
              <input
                id="company_fax_check"
                type="text"
                tabIndex={-1}
                autoComplete="off"
                value={honeypot}
                onChange={(e) => setHoneypot(e.target.value)}
              />
            </div>

            <div className="space-y-4">
              <h2 className="font-display text-small font-extrabold uppercase tracking-wide text-primary flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-amber" aria-hidden />{" "}
                Identité du service
              </h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="srv-nom"
                    className="block font-display font-bold text-ink mb-1.5"
                  >
                    Nom de la structure ou du professionnel *
                  </label>
                  <input
                    id="srv-nom"
                    type="text"
                    required
                    maxLength={140}
                    placeholder="ex: Boulangerie du Val, Plomberie Martin, Épicerie solidaire..."
                    value={nom}
                    onChange={(e) => setNom(e.target.value)}
                    className={inputClass}
                  />
                </div>

                <div>
                  <label
                    htmlFor="srv-cat"
                    className="block font-display font-bold text-ink mb-1.5"
                  >
                    Catégorie *
                  </label>
                  <select
                    id="srv-cat"
                    value={categorie}
                    onChange={(e) => setCategorie(e.target.value)}
                    className={inputClass}
                  >
                    {SERVICE_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="srv-soustype"
                    className="block font-display font-bold text-ink mb-1.5"
                  >
                    Spécialité / métier (optionnel)
                  </label>
                  <input
                    id="srv-soustype"
                    type="text"
                    maxLength={100}
                    placeholder="ex: Plombier-chauffagiste, Kinésithérapeute, Épicerie..."
                    value={sousType}
                    onChange={(e) => setSousType(e.target.value)}
                    className={inputClass}
                  />
                </div>
              </div>
            </div>

            <div className="pt-5 border-t border-line space-y-4">
              <h2 className="font-display text-small font-extrabold uppercase tracking-wide text-primary flex items-center gap-1.5">
                <MapPin
                  className="w-4 h-4 text-territoire"
                  aria-hidden
                />{" "}
                Implantation &amp; secteur d&apos;intervention
              </h2>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="sm:col-span-2 relative">
                  <label
                    htmlFor="srv-commune"
                    className="block font-display font-bold text-ink mb-1.5"
                  >
                    Commune principale *
                  </label>
                  <input
                    id="srv-commune"
                    type="text"
                    required
                    maxLength={100}
                    autoComplete="off"
                    placeholder="ex: Hangest-en-Santerre, Arras, Lille, Beauvais..."
                    value={commune}
                    onFocus={() => setShowCommuneDropdown(true)}
                    onBlur={() => {
                      blurTimeoutRef.current = setTimeout(
                        () => setShowCommuneDropdown(false),
                        180
                      );
                    }}
                    onChange={(e) => {
                      setCommune(e.target.value);
                      setSelectedCommune(null);
                      setShowCommuneDropdown(true);
                    }}
                    className={inputClass}
                  />

                  {showCommuneDropdown && communeSuggestions.length > 0 && (
                    <ul className="absolute z-20 left-0 right-0 mt-1 rounded-control bg-surface border border-line shadow-card overflow-hidden">
                      {communeSuggestions.map((item) => (
                        <li key={item.insee}>
                          <button
                            type="button"
                            onMouseDown={() => handlePickCommune(item)}
                            className="w-full text-left px-3.5 py-2.5 text-small hover:bg-primary-tint flex items-center justify-between gap-2 cursor-pointer"
                          >
                            <span className="font-display font-bold text-ink">
                              {item.nom}
                            </span>
                            <span className="text-ink-soft">
                              {item.codePostal}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="srv-cp"
                    className="block font-display font-bold text-ink mb-1.5"
                  >
                    Code postal
                  </label>
                  <input
                    id="srv-cp"
                    type="text"
                    maxLength={10}
                    placeholder="ex: 80134"
                    value={codePostal}
                    onChange={(e) => setCodePostal(e.target.value)}
                    className={inputClass}
                  />
                </div>

                <div className="sm:col-span-2">
                  <label
                    htmlFor="srv-adresse"
                    className="block font-display font-bold text-ink mb-1.5"
                  >
                    Adresse (optionnel si déplacement à domicile)
                  </label>
                  <input
                    id="srv-adresse"
                    type="text"
                    maxLength={180}
                    placeholder="ex: 12 rue de la République"
                    value={adresse}
                    onChange={(e) => setAdresse(e.target.value)}
                    className={inputClass}
                  />
                </div>

                <div>
                  <label
                    htmlFor="srv-perimetre"
                    className="block font-display font-bold text-ink mb-1.5"
                  >
                    Rayon / secteur (optionnel)
                  </label>
                  <input
                    id="srv-perimetre"
                    type="text"
                    maxLength={120}
                    placeholder="ex: secteur local, +20 km"
                    value={perimetreDesserte}
                    onChange={(e) => setPerimetreDesserte(e.target.value)}
                    className={inputClass}
                  />
                </div>
              </div>
            </div>

            <div className="pt-5 border-t border-line space-y-4">
              <h2 className="font-display text-small font-extrabold uppercase tracking-wide text-primary flex items-center gap-1.5">
                <Phone className="w-4 h-4 text-primary" aria-hidden /> Contact
                &amp; horaires
              </h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="srv-tel"
                    className="block font-display font-bold text-ink mb-1.5"
                  >
                    Téléphone public
                  </label>
                  <input
                    id="srv-tel"
                    type="tel"
                    maxLength={30}
                    placeholder="ex: 03 22 00 00 00"
                    value={telephone}
                    onChange={(e) => setTelephone(e.target.value)}
                    className={inputClass}
                  />
                </div>

                <div>
                  <label
                    htmlFor="srv-web"
                    className="block font-display font-bold text-ink mb-1.5"
                  >
                    Site web ou page Facebook (optionnel)
                  </label>
                  <input
                    id="srv-web"
                    type="text"
                    maxLength={200}
                    placeholder="ex: https://..."
                    value={siteWeb}
                    onChange={(e) => setSiteWeb(e.target.value)}
                    className={inputClass}
                  />
                </div>

                <div className="sm:col-span-2">
                  <label
                    htmlFor="srv-horaires"
                    className="flex items-center gap-1.5 font-display font-bold text-ink mb-1.5"
                  >
                    <Clock
                      className="w-3.5 h-3.5 text-territoire"
                      aria-hidden
                    />{" "}
                    Horaires d&apos;ouverture ou de permanence
                  </label>
                  <input
                    id="srv-horaires"
                    type="text"
                    maxLength={240}
                    placeholder="ex: Du lundi au vendredi : 8h30–12h30 et 14h–18h · Samedi : 9h–12h"
                    value={horairesTexte}
                    onChange={(e) => setHorairesTexte(e.target.value)}
                    className={inputClass}
                  />
                </div>

                <div className="sm:col-span-2">
                  <label
                    htmlFor="srv-desc"
                    className="block font-display font-bold text-ink mb-1.5"
                  >
                    Présentation des prestations ou services proposés *
                  </label>
                  <textarea
                    id="srv-desc"
                    required
                    rows={4}
                    maxLength={1500}
                    placeholder="Décrivez votre activité, vos prestations, les modalités d'accueil ou de prise de rendez-vous..."
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    className={inputClass}
                  />
                </div>
              </div>
            </div>

            <div className="pt-5 border-t border-line space-y-4">
              <h2 className="font-display text-small font-extrabold uppercase tracking-wide text-primary flex items-center gap-1.5">
                <Building2 className="w-4 h-4 text-ink-soft" aria-hidden />{" "}
                Vérification (non affiché publiquement)
              </h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="srv-email"
                    className="block font-display font-bold text-ink mb-1.5"
                  >
                    E-mail de contact pour validation
                  </label>
                  <input
                    id="srv-email"
                    type="email"
                    maxLength={140}
                    placeholder="contact@exemple.fr"
                    value={emailContact}
                    onChange={(e) => setEmailContact(e.target.value)}
                    className={inputClass}
                  />
                </div>

                <div>
                  <label
                    htmlFor="srv-siret"
                    className="block font-display font-bold text-ink mb-1.5"
                  >
                    N° SIRET ou RNA (recommandé)
                  </label>
                  <input
                    id="srv-siret"
                    type="text"
                    maxLength={20}
                    placeholder="14 chiffres (entreprise) ou W... (association)"
                    value={siret}
                    onChange={(e) => setSiret(e.target.value)}
                    className={inputClass}
                  />
                </div>
              </div>
            </div>

            {errorMsg && (
              <p className="text-small font-display font-bold text-danger">
                {errorMsg}
              </p>
            )}

            <div className="pt-3 border-t border-line flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <p className="text-small text-ink-soft">
                Le référencement est 100 % gratuit. Chaque fiche est vérifiée
                avant mise en ligne.
              </p>
              <button
                type="submit"
                disabled={submitting}
                className={`min-h-12 inline-flex items-center justify-center gap-2 bg-amber hover:brightness-95 text-white font-display font-extrabold px-6 py-3 rounded-control text-small transition shadow-card disabled:opacity-60 cursor-pointer shrink-0 ${focusClass}`}
              >
                <Send className="w-4 h-4" aria-hidden />
                {submitting ? "Envoi en cours..." : "Envoyer ma fiche"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
