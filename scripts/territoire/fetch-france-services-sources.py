#!/usr/bin/env python3
"""Pré-extraction des espaces France Services (Annuaire Service Public) par département."""

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sys
import urllib.parse
import urllib.request

CACHE_DIR = Path.cwd() / ".cache" / "territoire"
USER_AGENT = "ToutPresTerritoire-Collector/1.1 (+https://github.com/sommeetm)"


def resolve_dept_code() -> str:
    if len(sys.argv) > 1 and str(sys.argv[1]).strip():
        return str(sys.argv[1]).strip()
    env_dept = str(os.environ.get("TERRITOIRE_DEPT") or "").strip()
    return env_dept or "80"


def fetch_service_public_france_services(dept_code: str) -> list[dict]:
    records: list[dict] = []
    limit = 100
    offset = 0
    total = None

    while total is None or offset < total:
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
            nom = str(row.get("nom") or "").lower()
            if "france services" in nom or "france service" in nom:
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
        records = fetch_service_public_france_services(dept_code)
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
