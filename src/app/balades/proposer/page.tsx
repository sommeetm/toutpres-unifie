"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Compass,
  MapPin,
  Send,
} from "lucide-react";
import { supabase } from "@/lib/supabase";

interface GeoCommuneSuggestion {
  code: string;
  nom: string;
  codesPostaux?: string[];
  departement?: { code?: string };
  centre?: { coordinates?: [number, number] };
}

const focusClass =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

function parseNullableNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(",", ".");
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function normalizeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export default function ProposerBaladePage() {
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("rando");
  const [communeName, setCommuneName] = useState("");
  const [communeInsee, setCommuneInsee] = useState("");
  const [departementCode, setDepartementCode] = useState("80");
  const [geoSuggestions, setGeoSuggestions] = useState<GeoCommuneSuggestion[]>(
    []
  );

  const [distanceKm, setDistanceKm] = useState("");
  const [durationMinutes, setDurationMinutes] = useState("");
  const [pmr, setPmr] = useState<"" | "yes" | "limited" | "no">("");
  const [pmrNote, setPmrNote] = useState("");
  const [latitude, setLatitude] = useState("");
  const [longitude, setLongitude] = useState("");
  const [gpxUrl, setGpxUrl] = useState("");
  const [officialUrl, setOfficialUrl] = useState("");
  const [description, setDescription] = useState("");
  const [submitterName, setSubmitterName] = useState("");
  const [submitterEmail, setSubmitterEmail] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const q = communeName.trim();
    if (q.length < 2) {
      setGeoSuggestions([]);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          nom: q,
          fields: "code,nom,codesPostaux,departement,centre",
          boost: "population",
          limit: "6",
        });
        const res = await fetch(
          `https://geo.api.gouv.fr/communes?${params.toString()}`,
          { signal: controller.signal }
        );
        if (!res.ok) return;
        const rows = (await res.json()) as GeoCommuneSuggestion[];
        setGeoSuggestions(Array.isArray(rows) ? rows : []);
      } catch {
        // Ignorer l'annulation ou les erreurs réseau transitoires
      }
    }, 200);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [communeName]);

  function applyCommune(item: GeoCommuneSuggestion) {
    setCommuneName(item.nom);
    setCommuneInsee(item.code);
    const dept = item.departement?.code || item.code.slice(0, 2);
    if (dept) setDepartementCode(dept);
    const coords = item.centre?.coordinates;
    if (Array.isArray(coords) && coords.length === 2) {
      if (!longitude.trim()) setLongitude(String(coords[0]));
      if (!latitude.trim()) setLatitude(String(coords[1]));
    }
    setGeoSuggestions([]);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);

    if (!title.trim() || !communeName.trim() || !description.trim()) {
      setErrorMsg(
        "Merci de renseigner le nom du lieu/sentier, la commune et une description."
      );
      return;
    }

    if (!supabase) {
      setErrorMsg("Service d'envoi indisponible pour le moment.");
      return;
    }

    setSubmitting(true);
    try {
      const distVal = parseNullableNumber(distanceKm);
      const durRaw = parseNullableNumber(durationMinutes);
      const latVal = parseNullableNumber(latitude);
      const lonVal = parseNullableNumber(longitude);

      const { error } = await supabase.from("balade_proposals").insert({
        title: title.trim(),
        category,
        commune_name: communeName.trim(),
        commune_insee: communeInsee.trim() || null,
        departement_code: departementCode.trim() || null,
        latitude: latVal,
        longitude: lonVal,
        distance_km: distVal,
        duration_minutes:
          durRaw !== null ? Math.max(1, Math.round(durRaw)) : null,
        pmr: pmr || null,
        pmr_note: pmrNote.trim() || null,
        description: description.trim(),
        gpx_url: normalizeUrl(gpxUrl),
        official_url: normalizeUrl(officialUrl),
        submitter_name: submitterName.trim() || null,
        submitter_email: submitterEmail.trim() || null,
        status: "pending",
      });

      if (error) {
        setErrorMsg(error.message);
        return;
      }

      setSubmitted(true);
    } catch (err) {
      setErrorMsg((err as Error).message || "Erreur lors de l'envoi.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="mx-auto max-w-3xl space-y-6 px-4 py-6 sm:px-6">
      <div className="space-y-2">
        <Link
          href="/balades/"
          className={`inline-flex items-center gap-1.5 text-small font-display font-bold text-primary hover:underline ${focusClass}`}
        >
          <ArrowLeft className="w-4 h-4" aria-hidden />
          <span>Retour aux balades</span>
        </Link>

        <h1 className="font-display text-h1 font-extrabold text-ink flex items-center gap-2.5">
          <Compass className="w-7 h-7 text-balades shrink-0" aria-hidden />
          <span>Proposer un lieu ou une balade</span>
        </h1>
        <p className="text-body text-ink-soft">
          Partagez un sentier, une boucle vélo, un site naturel ou un point de
          patrimoine absent de la liste. Chaque proposition est relue avant
          publication.
        </p>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-control border border-warn bg-amber-tint p-3.5 text-small font-semibold text-warn flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden />
          <span>{errorMsg}</span>
        </div>
      )}

      {submitted ? (
        <section className="rounded-card border border-line bg-surface p-6 shadow-card space-y-4">
          <div className="flex items-start gap-3">
            <CheckCircle2
              className="w-6 h-6 text-ok shrink-0 mt-0.5"
              aria-hidden
            />
            <div className="space-y-1">
              <h2 className="font-display text-h2 font-extrabold text-ink">
                Proposition transmise
              </h2>
              <p className="text-body text-ink-soft">
                Merci pour votre contribution. Elle apparaît désormais dans la
                file de validation de l&apos;administration.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-3 pt-1">
            <button
              type="button"
              onClick={() => {
                setSubmitted(false);
                setTitle("");
                setDescription("");
                setDistanceKm("");
                setDurationMinutes("");
                setGpxUrl("");
                setOfficialUrl("");
              }}
              className={`min-h-11 px-4 py-2 rounded-control bg-primary text-white text-small font-display font-bold hover:brightness-110 transition cursor-pointer ${focusClass}`}
            >
              Proposer un autre lieu
            </button>
            <Link
              href="/balades/"
              className={`min-h-11 inline-flex items-center px-4 py-2 rounded-control bg-sable border border-line text-small font-display font-bold text-ink hover:bg-primary-tint/40 transition ${focusClass}`}
            >
              Revenir à Balades &amp; Patrimoine
            </Link>
          </div>
        </section>
      ) : (
        <form
          onSubmit={handleSubmit}
          className="rounded-card border border-line bg-surface p-5 sm:p-6 shadow-card space-y-4"
        >
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <label className="sm:col-span-2 space-y-1 text-small font-display font-bold text-ink">
              <span>Nom du lieu ou de la balade *</span>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ex. : Sentier des étangs de Hangest"
                className={`w-full min-h-11 px-3.5 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
              />
            </label>

            <label className="space-y-1 text-small font-display font-bold text-ink">
              <span>Catégorie</span>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className={`w-full min-h-11 px-3 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
              >
                <option value="rando">Randonnée pédestre</option>
                <option value="velo">Boucle / voie vélo</option>
                <option value="nature">Site naturel</option>
                <option value="patrimoine">Patrimoine / mémoire</option>
              </select>
            </label>
          </div>

          <div className="relative grid grid-cols-1 sm:grid-cols-3 gap-4">
            <label className="sm:col-span-2 space-y-1 text-small font-display font-bold text-ink">
              <span className="inline-flex items-center gap-1">
                <MapPin className="w-4 h-4 text-territoire" aria-hidden />
                <span>Commune *</span>
              </span>
              <input
                type="text"
                required
                value={communeName}
                onChange={(e) => {
                  setCommuneName(e.target.value);
                  setCommuneInsee("");
                }}
                placeholder="Ex. : Hangest-en-Santerre"
                className={`w-full min-h-11 px-3.5 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
              />
              {geoSuggestions.length > 0 && (
                <ul className="mt-1 rounded-control border border-line bg-surface shadow-card divide-y divide-line">
                  {geoSuggestions.map((item) => (
                    <li key={item.code}>
                      <button
                        type="button"
                        onClick={() => applyCommune(item)}
                        className={`w-full px-3 py-2 text-left text-xs hover:bg-primary-tint/50 cursor-pointer ${focusClass}`}
                      >
                        <span className="font-bold text-ink">{item.nom}</span>{" "}
                        <span className="text-ink-soft">
                          ({item.codesPostaux?.[0] || item.code})
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </label>

            <label className="space-y-1 text-small font-display font-bold text-ink">
              <span>Département</span>
              <input
                type="text"
                maxLength={3}
                value={departementCode}
                onChange={(e) => setDepartementCode(e.target.value)}
                placeholder="80"
                className={`w-full min-h-11 px-3.5 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
              />
            </label>
          </div>

          <label className="block space-y-1 text-small font-display font-bold text-ink">
            <span>Description &amp; points d&apos;intérêt *</span>
            <textarea
              required
              rows={4}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Décrivez le départ, le revêtement, les points remarquables ou les précautions..."
              className={`w-full p-3.5 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <label className="space-y-1 text-small font-display font-bold text-ink">
              <span>Distance (km)</span>
              <input
                type="text"
                inputMode="decimal"
                value={distanceKm}
                onChange={(e) => setDistanceKm(e.target.value)}
                placeholder="Ex. : 6.5"
                className={`w-full min-h-11 px-3.5 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
              />
            </label>

            <label className="space-y-1 text-small font-display font-bold text-ink">
              <span>Durée (minutes)</span>
              <input
                type="number"
                min={5}
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(e.target.value)}
                placeholder="Ex. : 90"
                className={`w-full min-h-11 px-3.5 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
              />
            </label>

            <label className="space-y-1 text-small font-display font-bold text-ink">
              <span>Accessibilité PMR</span>
              <select
                value={pmr}
                onChange={(e) =>
                  setPmr(e.target.value as "" | "yes" | "limited" | "no")
                }
                className={`w-full min-h-11 px-3 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
              >
                <option value="">Non précisé</option>
                <option value="yes">Accessible</option>
                <option value="limited">Partielle / limitée</option>
                <option value="no">Non accessible</option>
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="space-y-1 text-small font-display font-bold text-ink">
              <span>Latitude (optionnel)</span>
              <input
                type="text"
                inputMode="decimal"
                value={latitude}
                onChange={(e) => setLatitude(e.target.value)}
                placeholder="49.7523"
                className={`w-full min-h-11 px-3.5 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
              />
            </label>

            <label className="space-y-1 text-small font-display font-bold text-ink">
              <span>Longitude (optionnel)</span>
              <input
                type="text"
                inputMode="decimal"
                value={longitude}
                onChange={(e) => setLongitude(e.target.value)}
                placeholder="2.6031"
                className={`w-full min-h-11 px-3.5 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="space-y-1 text-small font-display font-bold text-ink">
              <span>Lien GPX / trace (optionnel)</span>
              <input
                type="url"
                value={gpxUrl}
                onChange={(e) => setGpxUrl(e.target.value)}
                placeholder="https://..."
                className={`w-full min-h-11 px-3.5 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
              />
            </label>

            <label className="space-y-1 text-small font-display font-bold text-ink">
              <span>Lien officiel / fiche (optionnel)</span>
              <input
                type="url"
                value={officialUrl}
                onChange={(e) => setOfficialUrl(e.target.value)}
                placeholder="https://..."
                className={`w-full min-h-11 px-3.5 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
              />
            </label>
          </div>

          <label className="block space-y-1 text-small font-display font-bold text-ink">
            <span>Précision accessibilité (optionnel)</span>
            <input
              type="text"
              value={pmrNote}
              onChange={(e) => setPmrNote(e.target.value)}
              placeholder="Ex. : chemin stabilisé sur les 800 premiers mètres"
              className={`w-full min-h-11 px-3.5 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-line">
            <label className="space-y-1 text-small font-display font-bold text-ink">
              <span>Votre prénom / pseudo (optionnel)</span>
              <input
                type="text"
                value={submitterName}
                onChange={(e) => setSubmitterName(e.target.value)}
                placeholder="Ex. : Claire"
                className={`w-full min-h-11 px-3.5 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
              />
            </label>

            <label className="space-y-1 text-small font-display font-bold text-ink">
              <span>E-mail de suivi (optionnel)</span>
              <input
                type="email"
                value={submitterEmail}
                onChange={(e) => setSubmitterEmail(e.target.value)}
                placeholder="vous@exemple.fr"
                className={`w-full min-h-11 px-3.5 rounded-control bg-sable border border-line text-body font-sans text-ink ${focusClass}`}
              />
            </label>
          </div>

          <div className="pt-2 flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              className={`min-h-11 inline-flex items-center gap-2 px-6 py-2.5 rounded-control bg-primary text-white font-display font-bold text-small shadow-card hover:brightness-110 transition cursor-pointer disabled:opacity-60 ${focusClass}`}
            >
              <Send className="w-4 h-4" aria-hidden />
              <span>{submitting ? "Envoi..." : "Envoyer la proposition"}</span>
            </button>
          </div>
        </form>
      )}
    </main>
  );
}
