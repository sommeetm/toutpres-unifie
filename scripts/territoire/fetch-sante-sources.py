#!/usr/bin/env python3
"""Pré-extraction des données officielles Santé (Ameli + FINESS) par département."""

import csv
import gzip
import io
import json
import os
import sys
import urllib.request

CACHE_DIR = os.path.join(os.getcwd(), ".cache", "territoire")
USER_AGENT = "ToutPresTerritoire/0.4 (+https://github.com/sommeetm)"


def resolve_dept_code() -> str:
    if len(sys.argv) > 1 and str(sys.argv[1]).strip():
        return str(sys.argv[1]).strip()
    env_dept = str(os.environ.get("TERRITOIRE_DEPT") or "").strip()
    return env_dept or "80"


def fetch_json(url: str, timeout: int = 30):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def open_url(url: str, timeout: int = 180):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    return urllib.request.urlopen(req, timeout=timeout)


def is_retained_ameli_profession(spec_code: str, spec_libelle: str) -> bool:
    """Retient médecins généralistes, pharmaciens, chirurgiens-dentistes et pédicures-podologues."""
    if spec_code in ("01", "19", "50"):
        return True
    lib = (spec_libelle or "").lower()
    return any(
        kw in lib
        for kw in (
            "podolog",
            "pédicure",
            "pedicure",
            "chirurgien-dentiste",
            "chirurgien dentiste",
            "dentiste",
            "médecin généraliste",
            "medecin generaliste",
            "pharmacien",
        )
    )


def collect_ameli_dept(dept_code: str) -> list[dict]:
    ds = fetch_json("https://www.data.gouv.fr/api/1/datasets/annuaire-sante-ameli/")
    resources = ds.get("resources") or []
    ps_res = next(
        (
            r
            for r in resources
            if (r.get("format") or "").lower() == "csv"
            and "professionnel" in (r.get("title") or "").lower()
        ),
        None,
    )
    if not ps_res or not ps_res.get("url"):
        print("[Santé Python] Ressource CSV PS Ameli introuvable.")
        return []

    records: list[dict] = []
    with open_url(ps_res["url"], timeout=180) as resp:
        wrapper = io.TextIOWrapper(resp, encoding="utf-8-sig", errors="replace")
        reader = csv.DictReader(wrapper, delimiter=";")
        for row in reader:
            cp = (row.get("coordonnees_code_postal") or "").strip()
            if not cp.startswith(dept_code):
                continue

            spec_code = (row.get("specialite_code") or "").strip()
            spec_libelle = (row.get("specialite_libelle") or "").strip()

            if not is_retained_ameli_profession(spec_code, spec_libelle):
                continue

            records.append(
                {
                    "source_type": "ameli",
                    "specialite_code": spec_code,
                    "specialite_libelle": spec_libelle,
                    "nom": (row.get("ps_activite_nom") or "").strip(),
                    "prenom": (row.get("ps_activite_prenom") or "").strip(),
                    "civilite": (row.get("ps_activite_civilite") or "").strip(),
                    "raison_sociale": (row.get("ps_activite_raison_sociale") or "").strip(),
                    "telephone": (row.get("coordonnees_num_tel") or "").strip(),
                    "voie": (row.get("coordonnees_voie") or "").strip(),
                    "complement": (row.get("coordonnees_complement") or "").strip(),
                    "lieu_dit": (row.get("coordonnees_lieu_dit") or "").strip(),
                    "code_postal": cp,
                    "ville": (row.get("coordonnees_ville") or "").strip(),
                }
            )

    print(
        f"[Santé Python] Ameli ({dept_code}) : {len(records)} lignes retenues "
        f"(médecins généralistes, dentistes, pédicures-podologues & pharmaciens)."
    )
    return records


def collect_finess_dept(dept_code: str) -> list[dict]:
    ds = fetch_json("https://www.data.gouv.fr/api/1/datasets/finess-structures-1/")
    resources = ds.get("resources") or []
    gz_res = next(
        (
            r
            for r in resources
            if ".json.gz" in (r.get("url") or "").lower()
            or "json.gz" in (r.get("format") or "").lower()
        ),
        None,
    )
    if not gz_res or not gz_res.get("url"):
        print("[Santé Python] Ressource FINESS json.gz introuvable.")
        return []

    records: list[dict] = []
    try:
        with open_url(gz_res["url"], timeout=180) as resp:
            with gzip.GzipFile(fileobj=resp) as gz:
                data = json.load(gz)

        for rec in data.get("pmej") or []:
            info = rec.get("informationsGeneralesPMEJ") or {}
            num_finess = str(info.get("numFinessPm") or "").strip()
            if info.get("dateFermeture"):
                continue

            adresses = rec.get("adresse") or []
            adr = adresses[0] if isinstance(adresses, list) and adresses else {}
            cp = str(adr.get("codePostal") or adr.get("cp") or "").strip()
            if not num_finess.startswith(dept_code) and not cp.startswith(dept_code):
                continue

            voie = " ".join(
                part.strip()
                for part in (
                    str(adr.get("numeroVoie") or ""),
                    str(adr.get("typeVoie") or ""),
                    str(adr.get("libelleVoie") or ""),
                )
                if part and str(part).strip()
            )
            ville = str(adr.get("commune") or adr.get("libelleCommune") or "").strip()

            records.append(
                {
                    "source_type": "finess",
                    "num_finess": num_finess,
                    "denomination": (
                        info.get("denominationLonguePmSmsse")
                        or info.get("denominationPm")
                        or ""
                    ).strip(),
                    "code_ape": str(info.get("codeApe") or "").strip(),
                    "categorie_geo": str(info.get("categorieentiteGeographiqueExercice") or "").strip(),
                    "voie": voie,
                    "code_postal": cp,
                    "ville": ville,
                }
            )
    except Exception as exc:
        print(f"[Santé Python] Erreur lecture FINESS : {exc}")

    print(f"[Santé Python] FINESS ({dept_code}) : {len(records)} structures actives retenues.")
    return records


def main() -> None:
    dept_code = resolve_dept_code()
    os.makedirs(CACHE_DIR, exist_ok=True)
    out_path = os.path.join(CACHE_DIR, f"sante-{dept_code.lower()}-raw.json")
    legacy_somme_path = os.path.join(CACHE_DIR, "sante-somme-raw.json")

    ameli_items = []
    finess_items = []

    try:
        ameli_items = collect_ameli_dept(dept_code)
    except Exception as exc:
        print(f"[Santé Python] Erreur Ameli : {exc}")

    try:
        finess_items = collect_finess_dept(dept_code)
    except Exception as exc:
        print(f"[Santé Python] Erreur FINESS : {exc}")

    if not ameli_items and not finess_items and os.path.exists(out_path):
        print("[Santé Python] Sources indisponibles : conservation du cache existant.")
        return

    payload = {
        "dept": dept_code,
        "ameli": ameli_items,
        "finess": finess_items,
    }
    encoded = json.dumps(payload, ensure_ascii=False, indent=2)

    with open(out_path, "w", encoding="utf-8") as f:
        f.write(encoded)
    print(f"[Santé Python] Écrit {out_path} ({len(ameli_items)} Ameli, {len(finess_items)} FINESS).")

    if dept_code == "80":
        with open(legacy_somme_path, "w", encoding="utf-8") as f:
            f.write(encoded)


if __name__ == "__main__":
    main()
