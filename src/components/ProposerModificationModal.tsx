"use client";

import React, { useState } from "react";

export type StatutActiviteProposition =
  | "actif"
  | "ferme_definitivement"
  | "ferme_temporairement"
  | "demenage";

export interface ServiceSuggestionTarget {
  idService: string;
  nom: string;
  categorie?: string;
  implantationCommuneInsee: string;
  departementCode?: string;
  telephone?: string | null;
  telephonesSecondaires?: string[];
  email?: string | null;
  siteWeb?: string | null;
  dateDerniereVerification?: string | null;
}

interface Props {
  service: ServiceSuggestionTarget;
  deptCode: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
  suggestionsTable?: string;
  onClose: () => void;
}

const STATUT_OPTIONS: ReadonlyArray<{
  value: StatutActiviteProposition;
  label: string;
}> = [
  { value: "actif", label: "Toujours en activité (mise à jour d'infos)" },
  { value: "ferme_definitivement", label: "Ce service n'est plus en activité" },
  { value: "ferme_temporairement", label: "Fermeture temporaire" },
  { value: "demenage", label: "Déménagé / remplacé" },
];

export default function ProposerModificationModal({
  service,
  deptCode,
  supabaseUrl,
  supabaseAnonKey,
  suggestionsTable = "territoire_suggestions",
  onClose,
}: Props) {
  const [statutActivite, setStatutActivite] =
    useState<StatutActiviteProposition>("actif");
  const [telephone, setTelephone] = useState(service.telephone || "");
  const [telephonesSecondaires, setTelephonesSecondaires] = useState(
    (service.telephonesSecondaires || []).join(", ")
  );
  const [email, setEmail] = useState(service.email || "");
  const [siteWeb, setSiteWeb] = useState(service.siteWeb || "");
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
      const cleanUrl = supabaseUrl.replace(/\/+$/, "");
      const endpoint = `${cleanUrl}/rest/v1/${suggestionsTable}`;

      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: supabaseAnonKey,
          Authorization: `Bearer ${supabaseAnonKey}`,
          Prefer: "return=minimal",
        },
        body: JSON.stringify({
          dept: deptCode,
          commune_insee: service.implantationCommuneInsee,
          id_service: service.idService,
          nom_service: service.nom,
          categorie: service.categorie || null,
          statut_activite: statutActivite,
          est_actif: !isClosed,
          telephone: isClosed ? null : telephone.trim() || null,
          telephones_secondaires: isClosed
            ? null
            : telephonesSecondaires.trim() || null,
          email: isClosed ? null : email.trim() || null,
          site_web: isClosed ? null : siteWeb.trim() || null,
          commentaire: commentaire.trim() || null,
          statut: "en_attente",
        }),
      });

      if (!res.ok) {
        throw new Error(`Erreur serveur (${res.status})`);
      }
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Envoi impossible.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl">
        <div className="mb-3 flex items-start justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Proposer une modification
            </h2>
            <p className="text-sm text-slate-600">{service.nom}</p>
            {service.dateDerniereVerification && (
              <p className="mt-1 text-xs text-slate-400">
                Dernière mise à jour de la fiche : {service.dateDerniereVerification}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-slate-500 hover:bg-slate-100"
            aria-label="Fermer"
          >
            ✕
          </button>
        </div>

        {done ? (
          <div className="space-y-4 py-4 text-center">
            <p className="text-sm font-medium text-emerald-700">
              Merci ! Votre proposition a bien été envoyée et sera vérifiée avant publication.
            </p>
            <button
              type="button"
              onClick={onClose}
              className="w-full rounded-xl bg-slate-900 px-4 py-2 text-sm font-medium text-white"
            >
              Fermer
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3">
            <div>
              <label
                htmlFor="statut-activite"
                className="mb-1 block text-xs font-medium text-slate-700"
              >
                État de l&apos;activité
              </label>
              <select
                id="statut-activite"
                value={statutActivite}
                onChange={(e) =>
                  setStatutActivite(e.target.value as StatutActiviteProposition)
                }
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {STATUT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            {!isClosed && (
              <>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Téléphone principal
                  </label>
                  <input
                    type="tel"
                    value={telephone}
                    onChange={(e) => setTelephone(e.target.value)}
                    placeholder="06 73 93 75 93"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Autres téléphones (séparés par une virgule)
                  </label>
                  <input
                    type="text"
                    value={telephonesSecondaires}
                    onChange={(e) => setTelephonesSecondaires(e.target.value)}
                    placeholder="06 79 97 86 71, 03 22 72 76 47"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Email
                  </label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="contact@exemple.fr"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Site internet
                  </label>
                  <input
                    type="url"
                    value={siteWeb}
                    onChange={(e) => setSiteWeb(e.target.value)}
                    placeholder="https://exemple.fr"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </>
            )}

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Précision / commentaire (optionnel)
              </label>
              <textarea
                rows={2}
                value={commentaire}
                onChange={(e) => setCommentaire(e.target.value)}
                placeholder={
                  isClosed
                    ? "Ex : fermeture définitive, liquidation, reprise sous un autre nom..."
                    : "Ex : nouveau numéro, horaire modifié..."
                }
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            {error && <p className="text-xs text-red-600">{error}</p>}

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="w-1/3 rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-700"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={sending}
                className="w-2/3 rounded-xl bg-teal-800 px-3 py-2 text-sm font-medium text-white disabled:opacity-60"
              >
                {sending ? "Envoi..." : "Envoyer la proposition"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
