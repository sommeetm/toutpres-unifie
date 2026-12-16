"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  Send,
  AlertTriangle,
  Sparkles,
  Calendar,
  MapPin,
  Tag,
  ImagePlus,
  X,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useLocalisation } from "@/lib/useLocalisation";

interface SimilarEvent {
  id: string;
  title: string;
  commune_name: string;
  code_departement?: string | null;
  start_date: string;
  end_date: string | null;
  status: string;
}

interface CommuneMatchRow {
  code_insee: string | null;
  name: string;
  code_departement?: string | null;
  latitude: number | null;
  longitude: number | null;
}

const DEPT_OPTIONS = [
  { code: "80", label: "Somme (80)" },
  { code: "60", label: "Oise (60)" },
  { code: "02", label: "Aisne (02)" },
] as const;

const STORAGE_BUCKET = "events-images";
const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024; // 5 Mo
const ALLOWED_IMAGE_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

function normalizeDeptCode(raw: string): string {
  const clean = String(raw || "").trim();
  if (!clean) return "";
  return clean.length === 1 ? `0${clean}` : clean;
}

function formatDateCompact(dateStr: string): string {
  const digits = String(dateStr || "").replace(/\D/g, "").slice(0, 8);
  return digits.length === 8 ? digits : "00000000";
}

function sanitizePart(raw: string, maxLen = 60): string {
  return String(raw || "")
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen)
    .trim();
}

function buildPosterFileName(
  startDate: string,
  commune: string,
  deptCode: string,
  title: string,
  mimeType: string
): string {
  const ext = ALLOWED_IMAGE_TYPES[mimeType] || "jpg";
  const yyyymmdd = formatDateCompact(startDate);
  const deptPart = normalizeDeptCode(deptCode) || "XX";
  const cleanCommune = sanitizePart(commune, 35) || "Commune";
  const cleanTitle = sanitizePart(title, 60) || "Evenement";
  return `${yyyymmdd}-${deptPart}-${cleanCommune}-${cleanTitle}.${ext}`;
}

function PageHeroHeader({
  title,
  subtitle,
}: {
  title: string;
  subtitle: string;
}) {
  return (
    <section className="bg-gradient-to-br from-primary via-meteo to-territoire text-white border-b border-primary/30 shadow-sm">
      <div className="max-w-3xl mx-auto px-4 py-5 sm:py-7">
        <h1 className="font-display text-h1 sm:text-3xl font-extrabold text-white tracking-tight leading-tight">
          {title}
        </h1>
        <p className="text-body text-white/90 mt-1.5 leading-relaxed">
          {subtitle}
        </p>
      </div>
      <div className="h-1 w-full bg-gradient-to-r from-amber via-amber-tint to-meteo" />
    </section>
  );
}

export default function ProposerEvenementPage() {
  const { localisation } = useLocalisation();
  const mountedAtRef = useRef<number>(Date.now());
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [categories, setCategories] = useState<{ id: number; name: string }[]>([]);
  const [categoryId, setCategoryId] = useState<string>("");

  const [title, setTitle] = useState("");
  const [departement, setDepartement] = useState<string>("80");
  const [commune, setCommune] = useState("");
  const [communePrefilled, setCommunePrefilled] = useState(false);
  const [venueName, setVenueName] = useState("");
  const [address, setAddress] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [isFree, setIsFree] = useState<string>("true");
  const [priceInfo, setPriceInfo] = useState("");
  const [description, setDescription] = useState("");
  const [organizerContact, setOrganizerContact] = useState("");

  const [posterFile, setPosterFile] = useState<File | null>(null);
  const [posterPreviewUrl, setPosterPreviewUrl] = useState<string | null>(null);

  const [honeypotWebsite, setHoneypotWebsite] = useState("");

  const [similarEvents, setSimilarEvents] = useState<SimilarEvent[]>([]);
  const [confirmDistinct, setConfirmDistinct] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [submittedSuccess, setSubmittedSuccess] = useState(false);

  useEffect(() => {
    mountedAtRef.current = Date.now();
    if (!supabase) return;

    supabase
      .from("categories")
      .select("id, name")
      .order("display_order")
      .then(({ data }) => {
        if (data && data.length > 0) {
          setCategories(data);
          setCategoryId(String(data[0].id));
        }
      });
  }, []);

  useEffect(() => {
    if (!communePrefilled && !commune && localisation?.commune) {
      setCommune(localisation.commune);
      setCommunePrefilled(true);
    }
  }, [communePrefilled, commune, localisation?.commune]);

  useEffect(() => {
    return () => {
      if (posterPreviewUrl) {
        URL.revokeObjectURL(posterPreviewUrl);
      }
    };
  }, [posterPreviewUrl]);

  useEffect(() => {
    setSimilarEvents([]);
    setConfirmDistinct(false);
  }, [title, departement, commune, startDate, endDate]);

  function handlePosterChange(e: React.ChangeEvent<HTMLInputElement>) {
    setErrorMsg("");
    const file = e.target.files?.[0] || null;

    if (!file) {
      clearPoster();
      return;
    }

    if (!ALLOWED_IMAGE_TYPES[file.type]) {
      setErrorMsg(
        "Format d'image non autorisé. Utilisez uniquement un fichier JPG, PNG ou WEBP."
      );
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    if (file.size > MAX_IMAGE_SIZE_BYTES) {
      setErrorMsg("L'affiche dépasse la taille maximale autorisée de 5 Mo.");
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    if (posterPreviewUrl) {
      URL.revokeObjectURL(posterPreviewUrl);
    }

    setPosterFile(file);
    setPosterPreviewUrl(URL.createObjectURL(file));
  }

  function clearPoster() {
    if (posterPreviewUrl) {
      URL.revokeObjectURL(posterPreviewUrl);
    }
    setPosterFile(null);
    setPosterPreviewUrl(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }

  async function uploadPosterIfNeeded(
    resolvedCommune: string,
    resolvedDept: string
  ): Promise<string | null> {
    if (!posterFile || !supabase) return null;

    const baseFileName = buildPosterFileName(
      startDate,
      resolvedCommune,
      resolvedDept,
      title,
      posterFile.type
    );

    const { error: uploadError } = await supabase.storage
      .from(STORAGE_BUCKET)
      .upload(baseFileName, posterFile, {
        contentType: posterFile.type,
        cacheControl: "3600",
        upsert: false,
      });

    if (uploadError) {
      throw new Error(
        `Impossible d'envoyer l'affiche (${uploadError.message}). Vérifiez que le fichier n'existe pas déjà ou réessayez.`
      );
    }

    const { data: publicData } = supabase.storage
      .from(STORAGE_BUCKET)
      .getPublicUrl(baseFileName);

    return publicData?.publicUrl || null;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg("");

    if (!supabase) {
      setErrorMsg("Service d'enregistrement indisponible pour le moment.");
      return;
    }

    if (honeypotWebsite.trim() !== "") {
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
      sessionStorage.getItem("last_event_submit_at") || "0"
    );
    if (Date.now() - lastSubmit < 60000) {
      setErrorMsg(
        "Vous venez déjà d'envoyer une proposition. Patientez une minute avant d'en ajouter une autre."
      );
      return;
    }

    const cleanDept = normalizeDeptCode(departement);

    if (
      !title.trim() ||
      !cleanDept ||
      !commune.trim() ||
      !startDate ||
      !description.trim()
    ) {
      setErrorMsg(
        "Veuillez renseigner le titre, le département, la commune, la date de début et la description."
      );
      return;
    }

    if (posterFile) {
      if (!ALLOWED_IMAGE_TYPES[posterFile.type]) {
        setErrorMsg("Format d'affiche invalide (JPG, PNG ou WEBP uniquement).");
        return;
      }
      if (posterFile.size > MAX_IMAGE_SIZE_BYTES) {
        setErrorMsg("L'affiche dépasse la limite de 5 Mo.");
        return;
      }
    }

    setSubmitting(true);

    try {
      if (!confirmDistinct) {
        const { data: matches, error: simError } = await supabase.rpc(
          "find_similar_events",
          {
            p_title: title.trim(),
            p_commune: commune.trim(),
            p_start_date: startDate,
            p_end_date: endDate || startDate,
          }
        );

        if (!simError && matches && matches.length > 0) {
          setSimilarEvents(matches);
          setSubmitting(false);
          return;
        }
      }

      // Recherche prioritaire sur la commune dans le département choisi
      const { data: deptMatch } = await supabase
        .from("communes")
        .select("code_insee, name, code_departement, latitude, longitude")
        .ilike("name", commune.trim())
        .eq("code_departement", cleanDept)
        .limit(1)
        .maybeSingle();

      let communeMatch: CommuneMatchRow | null = deptMatch ?? null;

      // Repli si la colonne code_departement n'existe pas sur communes ou si la saisie est un peu différente
      if (!communeMatch) {
        const { data: fallbackMatch } = await supabase
          .from("communes")
          .select("code_insee, name, latitude, longitude")
          .ilike("name", commune.trim())
          .limit(1)
          .maybeSingle();
        communeMatch = fallbackMatch ?? null;
      }

      const resolvedCommuneName = communeMatch?.name || commune.trim();
      const uploadedImageUrl = await uploadPosterIfNeeded(
        resolvedCommuneName,
        cleanDept
      );

      const eventId = crypto.randomUUID();

      const slug = `${title
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")}-${startDate}-${Date.now().toString().slice(-4)}`;

      const finalDescription = organizerContact.trim()
        ? `${description.trim()}\n\nContact organisateur : ${organizerContact.trim()}`
        : description.trim();

      const { error: insertError } = await supabase.from("events").insert({
        id: eventId,
        slug,
        title: title.trim(),
        description: finalDescription,
        start_date: startDate,
        end_date: endDate || startDate,
        start_time: startTime ? `${startTime}:00` : null,
        end_time: endTime ? `${endTime}:00` : null,
        commune_insee: communeMatch?.code_insee || null,
        commune_name: resolvedCommuneName,
        code_departement: cleanDept,
        venue_name: venueName.trim() || null,
        address: address.trim() || null,
        latitude: communeMatch?.latitude || null,
        longitude: communeMatch?.longitude || null,
        is_exact_location: false,
        is_free: isFree === "true" ? true : isFree === "false" ? false : null,
        price_info: priceInfo.trim() || null,
        image_url: uploadedImageUrl,
        status: "to_verify",
        manual_override: false,
      });

      if (insertError) {
        throw new Error(
          insertError.message || "Impossible d'enregistrer l'événement."
        );
      }

      if (categoryId) {
        await supabase.from("event_categories").insert({
          event_id: eventId,
          category_id: Number(categoryId),
        });
      }

      sessionStorage.setItem("last_event_submit_at", String(Date.now()));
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
    setTitle("");
    setDepartement("80");
    setCommune(localisation?.commune || "");
    setVenueName("");
    setAddress("");
    setStartDate("");
    setEndDate("");
    setStartTime("");
    setEndTime("");
    setIsFree("true");
    setPriceInfo("");
    setDescription("");
    setOrganizerContact("");
    clearPoster();
    setHoneypotWebsite("");
    setSimilarEvents([]);
    setConfirmDistinct(false);
    setErrorMsg("");
    setSubmittedSuccess(false);
    mountedAtRef.current = Date.now();
  }

  const inputClass =
    "w-full min-h-11 px-3.5 py-2.5 rounded-control bg-sable border border-line text-ink placeholder:text-ink-soft focus:outline-none focus:bg-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary transition";

  const previewFileName = posterFile
    ? buildPosterFileName(
        startDate || "2026-01-01",
        commune || "Commune",
        departement,
        title || "Evenement",
        posterFile.type
      )
    : null;

  if (submittedSuccess) {
    return (
      <div className="bg-sable">
        <PageHeroHeader
          title="Proposition envoyée !"
          subtitle="Votre sortie a bien été transmise pour relecture et publication dans l'agenda local."
        />
        <div className="max-w-xl mx-auto px-4 py-10">
          <div className="bg-surface p-8 rounded-card border border-line shadow-card text-center space-y-4">
            <div className="w-14 h-14 rounded-control bg-territoire/15 border border-territoire/30 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-8 h-8 text-territoire" aria-hidden />
            </div>
            <h2 className="font-display text-h2 font-extrabold text-ink">
              Merci pour votre contribution locale
            </h2>
            <p className="text-body text-ink-soft leading-relaxed">
              Votre événement a bien été transmis pour vérification et sera publié
              prochainement dans <strong className="text-primary">Sortir</strong>.
            </p>
            <div className="pt-4 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={resetForm}
                className="min-h-12 px-5 py-2.5 rounded-control bg-amber hover:brightness-95 text-white font-display text-small font-extrabold transition shadow-card cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                Proposer un autre événement
              </button>
              <Link
                href="/sortir/"
                className="min-h-12 px-5 py-2.5 rounded-control bg-sable hover:bg-primary-tint border border-line text-ink font-display text-small font-bold inline-flex items-center justify-center transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                Retour à l&apos;agenda
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-sable">
      <PageHeroHeader
        title="Proposer un événement"
        subtitle="Vous organisez une réderie, un concert, un marché, une expo ou une animation locale dans la Somme, l'Oise ou l'Aisne ? Partagez votre date en quelques clics : elle sera relue et publiée gratuitement."
      />

      <div className="max-w-3xl mx-auto px-4 py-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link
            href="/sortir/"
            className="min-h-10 px-3.5 py-2 rounded-full bg-surface border border-line text-ink hover:border-primary font-display text-small font-bold inline-flex items-center transition"
          >
            ← Retour à l&apos;agenda
          </Link>
          <Link
            href="/"
            className="min-h-10 px-3.5 py-2 rounded-full bg-surface border border-line text-ink-soft hover:text-primary font-display text-small font-bold inline-flex items-center transition"
          >
            Portail Tout près
          </Link>
        </div>

        <div className="bg-surface border border-line rounded-card p-5 sm:p-6 shadow-card space-y-1.5">
          <h2 className="font-display text-card font-extrabold text-primary leading-snug">
            À vous de jouer
          </h2>
          <p className="text-body text-ink-soft leading-relaxed">
            Remplissez les champs ci-dessous en quelques minutes pour ajouter votre
            sortie : après une rapide relecture, elle rejoindra l&apos;agenda.
          </p>
        </div>

        <form
          onSubmit={handleSubmit}
          className="bg-surface p-6 sm:p-7 rounded-card border border-line shadow-card space-y-6 text-small"
        >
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
            <label htmlFor="website_fax_check">Site web de secours</label>
            <input
              id="website_fax_check"
              type="text"
              tabIndex={-1}
              autoComplete="off"
              value={honeypotWebsite}
              onChange={(e) => setHoneypotWebsite(e.target.value)}
            />
          </div>

          <div className="space-y-4">
            <h2 className="font-display text-small font-extrabold uppercase tracking-wide text-primary flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-amber" aria-hidden /> Compléter le
              formulaire
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label
                  htmlFor="event-title"
                  className="block text-small font-display font-bold text-ink mb-1.5"
                >
                  Nom de l&apos;événement *
                </label>
                <input
                  id="event-title"
                  type="text"
                  required
                  maxLength={140}
                  placeholder="ex: Marché de Noël, Réderie du Printemps, Concert d'hiver..."
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className={inputClass}
                />
              </div>

              <div>
                <label
                  htmlFor="event-departement"
                  className="block text-small font-display font-bold text-ink mb-1.5"
                >
                  Département *
                </label>
                <select
                  id="event-departement"
                  required
                  value={departement}
                  onChange={(e) => setDepartement(e.target.value)}
                  className={inputClass}
                >
                  {DEPT_OPTIONS.map((d) => (
                    <option key={d.code} value={d.code}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="event-commune"
                  className="block text-small font-display font-bold text-ink mb-1.5"
                >
                  Commune *
                </label>
                <input
                  id="event-commune"
                  type="text"
                  required
                  maxLength={100}
                  placeholder="ex: Amiens, Beauvais, Saint-Quentin..."
                  value={commune}
                  onChange={(e) => setCommune(e.target.value)}
                  className={inputClass}
                />
              </div>

              <div className="sm:col-span-2">
                <label
                  htmlFor="event-category"
                  className="block text-small font-display font-bold text-ink mb-1.5"
                >
                  Catégorie *
                </label>
                <select
                  id="event-category"
                  required
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className={inputClass}
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div className="pt-5 border-t border-line space-y-4">
            <h2 className="font-display text-small font-extrabold uppercase tracking-wide text-primary flex items-center gap-1.5">
              <Calendar className="w-4 h-4 text-amber" aria-hidden /> Dates et
              horaires
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="event-start-date"
                  className="block text-small font-display font-bold text-ink mb-1.5"
                >
                  Date de début *
                </label>
                <input
                  id="event-start-date"
                  type="date"
                  required
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className={inputClass}
                />
              </div>

              <div>
                <label
                  htmlFor="event-end-date"
                  className="block text-small font-display font-bold text-ink mb-1.5"
                >
                  Date de fin (si plusieurs jours)
                </label>
                <input
                  id="event-end-date"
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className={inputClass}
                />
              </div>

              <div>
                <label
                  htmlFor="event-start-time"
                  className="block text-small font-display font-bold text-ink mb-1.5"
                >
                  Heure de début
                </label>
                <input
                  id="event-start-time"
                  type="time"
                  value={startTime}
                  onChange={(e) => setStartTime(e.target.value)}
                  className={inputClass}
                />
              </div>

              <div>
                <label
                  htmlFor="event-end-time"
                  className="block text-small font-display font-bold text-ink mb-1.5"
                >
                  Heure de fin
                </label>
                <input
                  id="event-end-time"
                  type="time"
                  value={endTime}
                  onChange={(e) => setEndTime(e.target.value)}
                  className={inputClass}
                />
              </div>
            </div>
          </div>

          <div className="pt-5 border-t border-line space-y-4">
            <h2 className="font-display text-small font-extrabold uppercase tracking-wide text-primary flex items-center gap-1.5">
              <MapPin className="w-4 h-4 text-primary" aria-hidden /> Lieu du
              rendez-vous
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="event-venue"
                  className="block text-small font-display font-bold text-ink mb-1.5"
                >
                  Lieu / Salle / Place
                </label>
                <input
                  id="event-venue"
                  type="text"
                  maxLength={140}
                  placeholder="ex: Salle des fêtes, Place du Marché..."
                  value={venueName}
                  onChange={(e) => setVenueName(e.target.value)}
                  className={inputClass}
                />
              </div>

              <div>
                <label
                  htmlFor="event-address"
                  className="block text-small font-display font-bold text-ink mb-1.5"
                >
                  Adresse (optionnel)
                </label>
                <input
                  id="event-address"
                  type="text"
                  maxLength={180}
                  placeholder="ex: Rue des Halles"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  className={inputClass}
                />
              </div>
            </div>
          </div>

          <div className="pt-5 border-t border-line space-y-4">
            <h2 className="font-display text-small font-extrabold uppercase tracking-wide text-primary flex items-center gap-1.5">
              <Tag className="w-4 h-4 text-territoire" aria-hidden /> Tarif,
              visuel et présentation
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="event-is-free"
                  className="block text-small font-display font-bold text-ink mb-1.5"
                >
                  Tarif
                </label>
                <select
                  id="event-is-free"
                  value={isFree}
                  onChange={(e) => setIsFree(e.target.value)}
                  className={inputClass}
                >
                  <option value="true">Gratuit / Entrée libre</option>
                  <option value="false">Payant</option>
                  <option value="unknown">Non précisé</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="event-price-info"
                  className="block text-small font-display font-bold text-ink mb-1.5"
                >
                  Précision tarifaire (optionnel)
                </label>
                <input
                  id="event-price-info"
                  type="text"
                  maxLength={100}
                  placeholder="ex: 5 €, participation libre..."
                  value={priceInfo}
                  onChange={(e) => setPriceInfo(e.target.value)}
                  className={inputClass}
                />
              </div>

              <div className="sm:col-span-2">
                <span className="block text-small font-display font-bold text-ink mb-1.5">
                  Affiche ou visuel de l&apos;événement (optionnel • JPG, PNG,
                  WEBP • 5 Mo max)
                </span>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handlePosterChange}
                  className="hidden"
                  id="poster-upload-input"
                />

                {!posterFile ? (
                  <label
                    htmlFor="poster-upload-input"
                    className="min-h-12 flex flex-col sm:flex-row items-center justify-between gap-3 p-4 rounded-card bg-sable hover:bg-amber-tint border border-dashed border-line hover:border-amber cursor-pointer transition focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-control bg-surface border border-line flex items-center justify-center text-primary shrink-0">
                        <ImagePlus className="w-5 h-5" aria-hidden />
                      </div>
                      <div>
                        <div className="text-small font-display font-bold text-ink">
                          Choisir une affiche ou une photo
                        </div>
                        <div className="text-small text-ink-soft">
                          Formats acceptés : JPG, PNG, WEBP — 5 Mo maximum
                        </div>
                      </div>
                    </div>
                    <span className="min-h-11 px-4 py-2 rounded-control bg-surface border border-line text-small font-display font-bold text-primary inline-flex items-center shrink-0">
                      Parcourir
                    </span>
                  </label>
                ) : (
                  <div className="p-3.5 rounded-card bg-sable border border-line flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      {posterPreviewUrl && (
                        <img
                          src={posterPreviewUrl}
                          alt="Aperçu de l'affiche"
                          className="w-14 h-14 rounded-control object-cover border border-line shrink-0 bg-surface"
                        />
                      )}
                      <div className="min-w-0">
                        <div className="text-small font-display font-bold text-ink truncate">
                          {previewFileName}
                        </div>
                        <div className="text-small text-ink-soft mt-0.5">
                          {(posterFile.size / (1024 * 1024)).toFixed(2)} Mo •
                          Prêt pour l&apos;envoi
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={clearPoster}
                      className="min-h-11 min-w-11 p-2 rounded-control bg-surface hover:bg-danger/10 text-ink-soft hover:text-danger border border-line inline-flex items-center justify-center transition cursor-pointer shrink-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                      title="Retirer le visuel"
                      aria-label="Retirer le visuel"
                    >
                      <X className="w-4 h-4" aria-hidden />
                    </button>
                  </div>
                )}
              </div>

              <div className="sm:col-span-2">
                <label
                  htmlFor="event-description"
                  className="block text-small font-display font-bold text-ink mb-1.5"
                >
                  Description de l&apos;événement *
                </label>
                <textarea
                  id="event-description"
                  required
                  rows={4}
                  maxLength={1500}
                  placeholder="Animations, programme, buvette, restauration, infos pratiques..."
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className={inputClass}
                />
              </div>

              <div className="sm:col-span-2">
                <label
                  htmlFor="event-organizer-contact"
                  className="block text-small font-display font-bold text-ink mb-1.5"
                >
                  Contact organisateur ou lien de l&apos;affiche (optionnel)
                </label>
                <input
                  id="event-organizer-contact"
                  type="text"
                  maxLength={200}
                  placeholder="Téléphone, e-mail ou lien Facebook / site de l'organisateur"
                  value={organizerContact}
                  onChange={(e) => setOrganizerContact(e.target.value)}
                  className={inputClass}
                />
              </div>
            </div>
          </div>

          {similarEvents.length > 0 && (
            <div className="p-4 rounded-card bg-amber-tint border border-amber space-y-2.5">
              <div className="flex items-center gap-2 text-amber-ink font-display font-bold text-small">
                <AlertTriangle
                  className="w-4 h-4 text-amber-ink shrink-0"
                  aria-hidden
                />
                <span>Un ou plusieurs événements similaires existent déjà :</span>
              </div>
              <ul className="space-y-1 text-small text-amber-ink list-disc pl-5">
                {similarEvents.map((sim) => (
                  <li key={sim.id}>
                    <strong>{sim.title}</strong> — {sim.commune_name}
                    {sim.code_departement ? ` (${sim.code_departement})` : ""} (
                    {sim.start_date}
                    {sim.end_date && sim.end_date !== sim.start_date
                      ? ` au ${sim.end_date}`
                      : ""}
                    )
                  </li>
                ))}
              </ul>
              <label className="min-h-11 flex items-center gap-2 text-small text-amber-ink pt-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmDistinct}
                  onChange={(e) => setConfirmDistinct(e.target.checked)}
                  className="w-4 h-4 rounded border-line focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                />
                <span>
                  Je confirme qu&apos;il s&apos;agit bien d&apos;un événement
                  distinct à soumettre pour vérification.
                </span>
              </label>
            </div>
          )}

          {errorMsg && (
            <p className="text-small font-display font-bold text-danger">
              {errorMsg}
            </p>
          )}

          <div className="pt-3 border-t border-line flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <p className="text-small text-ink-soft">
              Votre proposition est enregistrée en attente de relecture avant
              publication.
            </p>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-12 inline-flex items-center justify-center gap-2 bg-amber hover:brightness-95 text-white font-display font-extrabold px-6 py-3 rounded-control text-small transition shadow-card disabled:opacity-60 cursor-pointer shrink-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              <Send className="w-4 h-4" aria-hidden />
              {submitting
                ? "Envoi en cours..."
                : similarEvents.length > 0 && !confirmDistinct
                  ? "Vérifier et envoyer"
                  : "Envoyer ma proposition"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
