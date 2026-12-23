#!/usr/bin/env python3
"""Pré-collecte des sources complémentaires Commerces de proximité."""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


DEFAULT_TERRITOIRE_CONFIG = Path("src/config/territoire.config.json")
DEFAULT_COMMERCES_CONFIG = Path("src/config/commerces.config.json")
DEFAULT_CACHE_DIR = Path(".cache/territoire")


def load_json(path: Path, label: str) -> dict[str, Any]:
    if not path.exists():
        raise FileNotFoundError(f"{label} introuvable : {path}")
    with path.open("r", encoding="utf-8") as fh:
        data = json.load(fh)
    if not isinstance(data, dict):
        raise ValueError(f"{label} invalide : objet JSON attendu ({path})")
    return data


def resolve_configs() -> tuple[dict[str, Any], dict[str, Any]]:
    territoire_cfg = load_json(DEFAULT_TERRITOIRE_CONFIG, "territoire.config.json")
    commerces_rel = str(
        territoire_cfg.get("commercesConfigPath") or DEFAULT_COMMERCES_CONFIG
    ).strip()
    commerces_path = Path(commerces_rel)
    if not commerces_path.is_absolute():
        commerces_path = Path.cwd() / commerces_path
    commerces_cfg = load_json(commerces_path, "commerces.config.json")

    nafs = commerces_cfg.get("nafs")
    if not isinstance(nafs, list) or not nafs:
        raise ValueError("Configuration commerces invalide : 'nafs' doit être non vide.")

    return territoire_cfg, commerces_cfg


def resolve_departments(cli_depts: list[str], territoire_cfg: dict[str, Any]) -> list[str]:
    raw_tokens: list[str] = []
    if cli_depts:
        raw_tokens.extend(cli_depts)
    elif os.environ.get("TERRITOIRE_DEPT", "").strip():
        raw_tokens.extend(os.environ["TERRITOIRE_DEPT"].replace(",", " ").split())
    else:
        enabled = territoire_cfg.get("departments", {}).get("enabled", [])
        if isinstance(enabled, list):
            raw_tokens.extend(str(d).strip() for d in enabled if str(d).strip())

    depts: list[str] = []
    for token in raw_tokens:
        for part in token.replace(",", " ").split():
            cleaned = part.strip().upper()
            if cleaned and cleaned not in depts:
                depts.append(cleaned)
    return depts


def fetch_json_with_retry(
    url: str,
    timeout_sec: float = 15.0,
    retries: int = 2,
    delay_sec: float = 1.5,
) -> dict[str, Any] | None:
    headers = {
        "User-Agent": "ToutPres-Territoire-Commerces/1.0",
        "Accept": "application/json",
    }
    for attempt in range(1, retries + 1):
        req = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
                raw = resp.read().decode("utf-8")
                parsed = json.loads(raw)
                return parsed if isinstance(parsed, dict) else None
        except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, json.JSONDecodeError) as exc:
            print(
                f"[fetch-commerces] avertissement requête ({attempt}/{retries}) : {exc}",
                file=sys.stderr,
            )
            if attempt < retries:
                time.sleep(delay_sec * attempt)
    return None


def extract_records_for_dept(
    dept_code: str,
    sirene_endpoint: str,
    commerces_cfg: dict[str, Any],
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    nafs = [str(n).strip() for n in commerces_cfg.get("nafs", []) if str(n).strip()]
    sirene_cfg = commerces_cfg.get("sirene", {})
    max_pages = int(sirene_cfg.get("maxPagesPerNaf", 40))
    per_page = int(sirene_cfg.get("perPage", 25))
    delay_ms = int(sirene_cfg.get("workerDelayMs", 300))

    records_by_siret: dict[str, dict[str, Any]] = {}
    naf_counts: dict[str, int] = {}
    errors = 0

    for naf in nafs:
        count_for_naf = 0
        for page in range(1, max_pages + 1):
            params = urllib.parse.urlencode(
                {
                    "activite_principale": naf,
                    "departement": dept_code,
                    "etat_administratif": "A",
                    "per_page": str(per_page),
                    "page": str(page),
                }
            )
            url = f"{sirene_endpoint}?{params}"
            payload = fetch_json_with_retry(url)
            if payload is None:
                errors += 1
                break

            results = payload.get("results")
            if not isinstance(results, list) or not results:
                break

            for ent in results:
                if not isinstance(ent, dict):
                    continue
                if str(ent.get("etat_administratif") or "").upper() != "A":
                    continue
                if str(ent.get("date_fermeture") or "").strip():
                    continue

                raison_sociale = str(
                    ent.get("nom_raison_sociale") or ent.get("nom_complet") or ""
                ).strip()
                etabs: list[dict[str, Any]] = []
                if isinstance(ent.get("siege"), dict):
                    etabs.append(ent["siege"])
                if isinstance(ent.get("matching_etablissements"), list):
                    etabs.extend(
                        e for e in ent["matching_etablissements"] if isinstance(e, dict)
                    )

                for etab in etabs:
                    if str(etab.get("etat_administratif") or "").upper() != "A":
                        continue
                    if str(etab.get("date_fermeture") or "").strip():
                        continue
                    siret = str(etab.get("siret") or "").strip()
                    if not siret:
                        continue

                    enseignes = etab.get("liste_enseignes")
                    enseigne = ""
                    if isinstance(enseignes, list) and enseignes:
                        enseigne = str(enseignes[0] or "").strip()
                    if not enseigne:
                        enseigne = str(
                            etab.get("enseigne_1") or etab.get("nom_commercial") or ""
                        ).strip()

                    records_by_siret[siret] = {
                        "siret": siret,
                        "siren": str(ent.get("siren") or siret[:9]).strip(),
                        "nom_commercial": enseigne or None,
                        "raison_sociale": raison_sociale or None,
                        "activite_principale": str(
                            etab.get("activite_principale")
                            or ent.get("activite_principale")
                            or naf
                        ).strip(),
                        "adresse": str(etab.get("adresse") or "").strip() or None,
                        "code_postal": str(etab.get("code_postal") or "").strip() or None,
                        "commune_insee": str(etab.get("commune") or "").strip() or None,
                        "commune_nom": str(etab.get("libelle_commune") or "").strip() or None,
                        "latitude": etab.get("latitude"),
                        "longitude": etab.get("longitude"),
                        "source": "recherche-entreprises",
                    }
                    count_for_naf += 1

            if len(results) < per_page:
                break
            time.sleep(max(delay_ms, 100) / 1000.0)

        naf_counts[naf] = count_for_naf

    records = list(records_by_siret.values())
    stats = {
        "dept": dept_code,
        "recordsCount": len(records),
        "nafCounts": naf_counts,
        "errors": errors,
    }
    return records, stats


def main() -> int:
    parser = argparse.ArgumentParser(description="Pré-collecte Commerces de proximité")
    parser.add_argument("depts", nargs="*", help="Codes départements cibles")
    args = parser.parse_args()

    try:
        territoire_cfg, commerces_cfg = resolve_configs()
    except Exception as exc:
        print(f"[fetch-commerces] erreur critique configuration : {exc}", file=sys.stderr)
        return 1

    depts = resolve_departments(args.depts, territoire_cfg)
    if not depts:
        print("[fetch-commerces] aucun département cible résolu.", file=sys.stderr)
        return 1

    sirene_endpoint = str(
        territoire_cfg.get("endpoints", {}).get("sireneSearch")
        or "https://recherche-entreprises.api.gouv.fr/search"
    ).strip()

    cache_root = Path(
        os.environ.get("TERRITOIRE_CACHE_DIR") or str(DEFAULT_CACHE_DIR)
    )
    commerces_cache_dir = cache_root / "commerces"
    commerces_cache_dir.mkdir(parents=True, exist_ok=True)

    now_iso = datetime.now(timezone.utc).isoformat()
    for dept in depts:
        records, stats = extract_records_for_dept(dept, sirene_endpoint, commerces_cfg)
        payload = {
            "dept": dept,
            "fetchedAt": now_iso,
            "source": "recherche-entreprises",
            "stats": stats,
            "records": records,
        }
        out_path = commerces_cache_dir / f"commerces-{dept.lower()}-raw.json"
        with out_path.open("w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False, indent=2)
        print(
            f"[fetch-commerces] dept={dept} : {len(records)} établissements actifs mis en cache ({out_path})."
        )

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
