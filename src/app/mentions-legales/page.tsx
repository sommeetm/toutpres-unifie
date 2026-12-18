import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Mentions légales",
  description:
    "Informations légales de l'éditeur et de l'hébergement de Tout près !.",
  alternates: { canonical: "/mentions-legales/" },
};

export default function MentionsLegalesPage() {
  return (
    <div className="bg-sable text-ink font-sans">
      <main className="max-w-3xl mx-auto px-4 py-8 space-y-6">
        <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-ink">
          Mentions légales
        </h1>

        <section className="rounded-card bg-surface border border-line p-5 space-y-2 text-small text-ink-soft leading-relaxed">
          <h2 className="font-display text-base font-bold text-ink">Éditeur</h2>
          <p>
            Le portail <strong className="text-ink">Tout près !</strong>{" "}
            (https://toutpres.org) est un site d&apos;information locale édité à
            titre non commercial et bénévole.
          </p>
          <p>
            Contact :{" "}
            <a
              href="mailto:toutpres80@gmail.com"
              className="text-primary font-semibold hover:underline"
            >
              toutpres80@gmail.com
            </a>
          </p>
        </section>

        <section className="rounded-card bg-surface border border-line p-5 space-y-2 text-small text-ink-soft leading-relaxed">
          <h2 className="font-display text-base font-bold text-ink">
            Hébergement &amp; données
          </h2>
          <p>
            Interface statique hébergée sur{" "}
            <strong className="text-ink">GitHub Pages</strong> (GitHub, Inc.,
            88 Colin P. Kelly Jr. Street, San Francisco, CA 94107, États-Unis).
            Les contributions soumises et données applicatives peuvent être
            stockées via <strong className="text-ink">Supabase</strong>, et
            certaines données météo ou géographiques proviennent d&apos;API
            publiques/tierces (Open-Meteo, geo.api.gouv.fr).
          </p>
        </section>

        <section className="rounded-card bg-surface border border-line p-5 space-y-2 text-small text-ink-soft leading-relaxed">
          <h2 className="font-display text-base font-bold text-ink">
            Propriété intellectuelle
          </h2>
          <p>
            Les contenus originaux du portail sont protégés. Les données
            publiques, tracés et contributions restent soumis à leurs licences
            ou droits respectifs.
          </p>
        </section>

        <div className="flex gap-4 text-small font-semibold text-primary">
          <Link href="/confidentialite/" className="hover:underline">
            Politique de confidentialité
          </Link>
          <Link href="/" className="hover:underline">
            Retour à l&apos;accueil
          </Link>
        </div>
      </main>
    </div>
  );
}
