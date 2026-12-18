import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Politique de confidentialité",
  description:
    "Gestion des données personnelles, de la localisation et des cookies sur Tout près !.",
  alternates: { canonical: "/confidentialite/" },
};

export default function ConfidentialitePage() {
  return (
    <div className="bg-sable text-ink font-sans">
      <main className="max-w-3xl mx-auto px-4 py-8 space-y-6">
        <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-ink">
          Politique de confidentialité
        </h1>

        <section className="rounded-card bg-surface border border-line p-5 space-y-2 text-small text-ink-soft leading-relaxed">
          <h2 className="font-display text-base font-bold text-ink">
            Localisation &amp; stockage local
          </h2>
          <p>
            L&apos;accès à l&apos;application ne requiert pas de création de
            compte. La commune choisie et vos préférences d&apos;affichage (ex.
            masquage de l&apos;intro) sont conservées localement dans votre
            navigateur. La géolocalisation n&apos;est activée qu&apos;à votre
            initiative.
          </p>
        </section>

        <section className="rounded-card bg-surface border border-line p-5 space-y-2 text-small text-ink-soft leading-relaxed">
          <h2 className="font-display text-base font-bold text-ink">
            Propositions d&apos;événements ou services
          </h2>
          <p>
            Les informations saisies lors d&apos;une proposition sont utilisées
            uniquement pour la relecture et la publication éventuelle sur le
            portail.
          </p>
        </section>

        <section className="rounded-card bg-surface border border-line p-5 space-y-2 text-small text-ink-soft leading-relaxed">
          <h2 className="font-display text-base font-bold text-ink">
            Vos droits
          </h2>
          <p>
            Vous pouvez demander l&apos;accès, la rectification ou la
            suppression d&apos;une information publiée à l&apos;adresse :{" "}
            <a
              href="mailto:toutpres80@gmail.com"
              className="text-primary font-semibold hover:underline"
            >
              toutpres80@gmail.com
            </a>
            .
          </p>
        </section>

        <div className="flex gap-4 text-small font-semibold text-primary">
          <Link href="/mentions-legales/" className="hover:underline">
            Mentions légales
          </Link>
          <Link href="/" className="hover:underline">
            Retour à l&apos;accueil
          </Link>
        </div>
      </main>
    </div>
  );
}
