#!/usr/bin/env python3
"""Pré-extraction des déchèteries officielles ADEME SINOE® par département."""

import json
import os
import sys
import urllib.parse
import urllib.request

CACHE_DIR = os.path.join(os.getcwd(), ".cache", "territoire")
USER_AGENT = "ToutPresTerritoire/0.4 (+https://github.com/sommeetm)"
BASE_URL = "https://data.ademe.fr/data-fair/api/v1/datasets/sinoe-(r)-annuaire-des-decheteries-dma/lines"


def resolve_dept_code() -> str:
    if len(sys.argv) > 1 and str(sys.argv[1]).strip():
        return str(sys.argv[1]).strip()
    env_dept = str(os.environ.get("TERRITOIRE_DEPT") or "").strip()
    return env_dept or "80"


def fetch_json(url: str, timeout: int = 30):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def collect_sinoe_dept(dept_code: str) -> list[dict]:
    by_service: dict[str, dict] = {}
    size = 200
    after = None
    pages = 0
    raw_dept_rows = 0

    while pages < 40:
        pages += 1
        params = {
            "q": dept_code,
            "size": str(size),
        }
        if after:
            params["after"] = after

        url = f"{BASE_URL}?{urllib.parse.urlencode(params)}"
        data = fetch_json(url, timeout=45)
        rows = data.get("results") or []
        if not rows:
            break

        for row in rows:
            c_dept = str(row.get("C_DEPT") or "").strip()
            c_comm = str(row.get("C_COMM") or "").strip()
            cp_site = str(row.get("CP_SITE") or "").strip()
            if (
                c_dept != dept_code
                and not c_comm.startswith(dept_code)
                and not cp_site.startswith(dept_code)
            ):
                continue

            raw_dept_rows += 1
            c_service = str(row.get("C_SERVICE") or "").strip()
            if not c_service:
                continue

            annee = int(row.get("ANNEE") or 0)
            d_modif = str(row.get("D_MODIF") or "")
            existing = by_service.get(c_service)

            if existing is None or (annee, d_modif) > (
                existing["_annee"],
                existing["_d_modif"],
            ):
                by_service[c_service] = {
                    "_annee": annee,
                    "_d_modif": d_modif,
                    "c_service": c_service,
                    "annee": annee,
                    "d_modif": d_modif,
                    "nom": str(row.get("N_SERVICE") or "").strip(),
                    "adresse_1": str(row.get("AD1_SITE") or "").strip(),
                    "adresse_2": str(row.get("AD2_SITE") or "").strip(),
                    "code_postal": cp_site,
                    "code_insee": c_comm,
                    "ville": str(row.get("L_VILLE_SITE") or "").strip(),
                    "telephone": str(row.get("TEL_SERVICE") or "").strip(),
                    "acteur_nom": str(row.get("N_ACTEUR") or "").strip(),
                    "acteur_type": str(row.get("L_TYP_ACTEUR") or "").strip(),
                    "origine_dechet": str(row.get("ORIGINE_DECHET_ACC") or "").strip(),
                    "types_dechets": str(row.get("LST_TYPE_DECHET") or "").strip(),
                    "latitude": row.get("GPS_LAT"),
                    "longitude": row.get("GPS_LONG"),
                }

        next_url = data.get("next")
        if not next_url:
            break
        parsed = urllib.parse.urlparse(next_url)
        qs_next = urllib.parse.parse_qs(parsed.query)
        after_vals = qs_next.get("after")
        if not after_vals:
            break
        after = after_vals[0]

    items = []
    for item in by_service.values():
        item.pop("_annee", None)
        item.pop("_d_modif", None)
        items.append(item)

    items.sort(key=lambda x: (x["code_insee"], x["nom"]))
    print(
        f"[Déchèteries Python] ADEME SINOE ({dept_code}) : {raw_dept_rows} lignes brutes, "
        f"{len(items)} déchèteries uniques retenues (sur {pages} pages)."
    )
    return items


def main() -> None:
    dept_code = resolve_dept_code()
    os.makedirs(CACHE_DIR, exist_ok=True)
    out_path = os.path.join(CACHE_DIR, f"decheteries-{dept_code.lower()}-raw.json")
    legacy_somme_path = os.path.join(CACHE_DIR, "decheteries-somme-raw.json")

    items = []
    try:
        items = collect_sinoe_dept(dept_code)
    except Exception as exc:
        print(f"[Déchèteries Python] Erreur ADEME SINOE : {exc}")

    if not items and os.path.exists(out_path):
        print("[Déchèteries Python] Source indisponible : conservation du cache existant.")
        return

    encoded = json.dumps(
        {"dept": dept_code, "decheteries": items},
        ensure_ascii=False,
        indent=2,
    )
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(encoded)
    print(f"[Déchèteries Python] Écrit {out_path} ({len(items)} sites).")

    if dept_code == "80":
        with open(legacy_somme_path, "w", encoding="utf-8") as f:
            f.write(encoded)


if __name__ == "__main__":
    main()
