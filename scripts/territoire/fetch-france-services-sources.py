#!/usr/bin/env python3
"""Pré-extraction des services publics essentiels (Annuaire Service Public) par département."""

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import sys
import unicodedata
import urllib.parse
import urllib.request

CACHE_DIR = Path.cwd() / ".cache" / "territoire"
USER_AGENT = "ToutPresTerritoire-Collector/1.2 (+https://github.com/sommeetm)"

# Mots-clés recherchés dans le nom normalisé (sans accents, minuscules)
NAME_KEYWORDS = (
    "france services",
    "france service",
    "maison de services au public",
    "msap",
    "caisse d allocations familiales",
    "caisse primaire d assurance maladie",
    "cpam",
    "assurance maladie",
    "carsat",
    "msa",
    "mutualite sociale agricole",
    "urssaf",
    "france travail",
    "pole emploi",
    "conseil departemental",
    "conseil regional",
    "prefecture",
    "sous-prefecture",
    "sous prefecture",
    "service des impots",
    "finances publiques",
    "tresorerie",
    "maison de justice",
    "point-justice",
    "point justice",
    "tribunal judiciaire",
    "tribunal de proximite",
    "conseil de prud",
    "mdph",
    "maison departementale des personnes handicapees",
    "ccas",
    "centre communal d action sociale",
    "cias",
    "mission locale",
    "pmi",
    "protection maternelle et infantile",
)

# Codes pivot fréquents dans l'API api-lannuaire-administration
PIVOT_KEYWORDS = (
    "france_services",
    "msap",
    "caf",
    "cpam",
    "carsat",
    "msa",
    "urssaf",
    "pole_emploi",
    "france_travail",
    "cg",
    "cr",
    "conseil_departemental",
    "conseil_regional",
    "prefecture",
    "sous_prefecture",
    "sip",
    "sie",
    "tresorerie",
    "ddfip",
    "drfip",
    "mjd",
    "ti",
    "tgi",
    "tj",
    "cph",
    "mdph",
    "ccas",
    "mission_locale",
)

# Regex stricte pour les sigles courts dans le nom (évite les faux positifs)
SHORT_ACRONYM_RE = re.compile(r"\b(caf|cpam|msa|sip|sie|mdph|mjd|ccas|cias|pmi)\b")


def normalize_text(value: object) -> str:
    s = unicodedata.normalize("NFD", str(value or "").lower())
    s = "".join(c for c in s if not unicodedata.combining(c))
    s = re.sub(r"['’]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def extract_pivot_text(pivot_raw: object) -> str:
    if isinstance(pivot_raw, list):
        parts = [
            str(p.get("type_service_local") or p) if isinstance(p, dict) else str(p)
            for p in pivot_raw
        ]
        return normalize_text(" ".join(parts))
    return normalize_text(pivot_raw)


def is_target_service_public(row: dict) -> bool:
    nom = normalize_text(row.get("nom"))
    pivot_txt = extract_pivot_text(row.get("pivot"))

    if any(k in nom for k in NAME_KEYWORDS):
        return True
    if SHORT_ACRONYM_RE.search(nom):
        return True
    if pivot_txt and any(k in pivot_txt for k in PIVOT_KEYWORDS):
        return True
    return False


def resolve_dept_code() -> str:
    if len(sys.argv) > 1 and str(sys.argv[1]).strip():
        return str(sys.argv[1]).strip()
    env_dept = str(os.environ.get("TERRITOIRE_DEPT") or "").strip()
    return env_dept or "80"


def fetch_service_public_sources(dept_code: str) -> list[dict]:
    records: list[dict] = []
    seen_ids: set[str] = set()
    limit = 100
    offset = 0
    total = None

    while (total is None or offset < total) and offset + limit <= 10000:
        where = urllib.parse.quote(f'startswith(code_insee_commune, "{dept_code}")')
        url = (
            "https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/"
            f"api-lannuaire-administration/records?where={where}&limit={limit}&offset={offset}"
        )
        req = urllib.request.Request(
            url,
            headers={"User-Agent": USER_AGENT},
        )
        with urllib.request.urlopen(req, timeout=20) as resp:
            payload = json.loads(resp.read().decode("utf-8"))

        total = payload.get("total_count", 0)
        page_results = payload.get("results") or []
        if not page_results:
            break

        for row in page_results:
            if not is_target_service_public(row):
                continue
            rid = str(row.get("id") or row.get("_id") or "")
            if rid:
                if rid in seen_ids:
                    continue
                seen_ids.add(rid)
            records.append(row)

        offset += limit

    return records


def main() -> None:
    dept_code = resolve_dept_code()
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    out_path = CACHE_DIR / f"france-services-{dept_code.lower()}-raw.json"
    legacy_somme_path = CACHE_DIR / "france-services-somme-raw.json"

    records: list[dict] = []
    try:
        records = fetch_service_public_sources(dept_code)
    except Exception as exc:
        print(f"[France Services PY] Erreur extraction : {exc}")

    if not records and out_path.exists():
        print("[France Services PY] Source indisponible ou vide : conservation du cache existant.")
        return

    out = {
        "departement": dept_code,
        "collectedAt": datetime.now(timezone.utc).isoformat(),
        "count": len(records),
        "records": records,
    }
    encoded = json.dumps(out, ensure_ascii=False, indent=2)

    out_path.write_text(encoded, encoding="utf-8")
    print(f"[France Services PY] {len(records)} enregistrements sauvegardés dans {out_path}")

    if dept_code == "80":
        legacy_somme_path.write_text(encoded, encoding="utf-8")


if __name__ == "__main__":
    main()
