import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { dedupeAndSortServices } from "../lib/runner.mjs";
import { collectTourisme } from "../collectors/tourisme.mjs";

const COMMUNES_SAMPLE = [
  {
    code: "80415",
    nom: "Hangest-en-Santerre",
    codePostal: "80134",
    epciCode: "200070969",
    population: 1000,
    lat: 49.7523,
    lon: 2.6031,
  },
  {
    code: "80570",
    nom: "Moreuil",
    codePostal: "80110",
    epciCode: "200070969",
    population: 4000,
    lat: 49.772,
    lon: 2.483,
  },
];

test("dedupeAndSortServices exclut les établissements explicitement fermés ou radiés", () => {
  const out = dedupeAndSortServices([
    {
      idService: "1",
      categorie: "Tourisme",
      type: "camping",
      nom: "Camping Définitivement Fermé",
      etatAdministratif: "F",
      communeStrict: true,
      distanceKm: 0,
    },
    {
      idService: "2",
      categorie: "Tourisme",
      type: "musee",
      nom: "Musée Local",
      etatAdministratif: "A",
      communeStrict: true,
      distanceKm: 0,
    },
  ]);

  assert.equal(out.length, 1);
  assert.equal(out[0].nom, "Musée Local");
});

test("dedupeAndSortServices fusionne les doublons Améli sans SIRET et SIRENE avec SIRET", () => {
  const out = dedupeAndSortServices([
    {
      idService: "ameli-pharma-1",
      categorie: "Santé",
      type: "pharmacie",
      nom: "Pharmacie Centrale",
      codeInsee: "80415",
      implantationCommuneInsee: "80415",
      telephone: "03 22 00 00 00",
      communeStrict: true,
      distanceKm: 0,
      source: { type: "ameli", url: "https://example.test/ameli" },
      sources: [{ type: "ameli", url: "https://example.test/ameli" }],
    },
    {
      idService: "siret:12345678900012",
      categorie: "Santé",
      type: "pharmacie",
      nom: "PHARMACIE CENTRALE",
      siret: "12345678900012",
      codeInsee: "80415",
      implantationCommuneInsee: "80415",
      adresse: "1 Place Centrale 80134 Hangest-en-Santerre",
      communeStrict: true,
      distanceKm: 0,
      source: { type: "sirene", url: "https://example.test/sirene" },
      sources: [{ type: "sirene", url: "https://example.test/sirene" }],
    },
  ]);

  assert.equal(out.length, 1);
  assert.equal(out[0].siret, "12345678900012");
  assert.equal(out[0].telephone, "03 22 00 00 00");
  assert.equal(out[0].sources.length, 2);
});

test("collectTourisme charge DATAtourisme, détecte le saisonnier et n'impose pas de gestionnaire communal", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "territoire-dt-test-"));
  const prevCacheDir = process.env.TERRITOIRE_CACHE_DIR;

  try {
    process.env.TERRITOIRE_CACHE_DIR = tmpDir;
    const rawDt = [
      {
        id: "POI-001",
        nom: "Camping Au Paradis des Oiseaux",
        type: "Camping",
        adresse: "62 Route d'Ailly",
        codePostal: "80500",
        commune: "Moreuil",
        codeInsee: "80570",
        latitude: 49.772,
        longitude: 2.483,
        telephone: "03 22 00 00 01",
        siteWeb: "https://example.test/camping",
        periodeOuverture: "Ouverture saisonnière d'avril à octobre",
        dateMiseAJourSource: "2026-06-01",
        sourceUrl: "https://www.datatourisme.fr/",
      },
      {
        id: "POI-002",
        nom: "Monument aux morts de Hangest",
        type: "Monument",
        codeInsee: "80415",
        latitude: 49.7523,
        longitude: 2.6031,
      },
    ];
    await writeFile(
      path.join(tmpDir, "tourisme-80-raw.json"),
      JSON.stringify(rawDt),
      "utf8"
    );

    const byInsee = await collectTourisme("80", COMMUNES_SAMPLE);
    const moreuil = byInsee.get("80570") || [];
    const camping = moreuil.find((s) => s.nom === "Camping Au Paradis des Oiseaux");

    assert.ok(camping, "Le POI DATAtourisme doit être présent");
    assert.equal(camping.niveauConfiance, "elevee");
    assert.equal(camping.statutActivite, "saisonnier");
    assert.equal(camping.gestionnaire, undefined);
    assert.ok(camping.sources.some((src) => src.type === "datatourisme"));

    const hangest = byInsee.get("80415") || [];
    assert.equal(
      hangest.some((s) => /monument aux morts/i.test(s.nom)),
      false,
      "Les monuments aux morts génériques doivent être exclus"
    );
  } finally {
    if (prevCacheDir === undefined) {
      delete process.env.TERRITOIRE_CACHE_DIR;
    } else {
      process.env.TERRITOIRE_CACHE_DIR = prevCacheDir;
    }
    await rm(tmpDir, { recursive: true, force: true });
  }
});
