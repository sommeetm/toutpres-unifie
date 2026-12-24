#!/usr/bin/env python3
"""Contrôle qualité et rapport téléphones pour la catégorie Commerces de proximité."""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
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


def normalize_phone_key(raw: Any, pattern: re.Pattern[str]) -> tuple[bool, str | None]:
    if raw is None or str(raw).strip() == "":
        return False, None
    digits = re.sub(r"[^\d+]", "", str(raw).strip())
    if digits.startswith("0033"):
        digits = "+33" + digits[4:]
    if not pattern.match(digits):
        return False, None
    national = "0" + digits[3:] if digits.startswith("+33") else digits
    if len(national) != 10:
        return False, None
    return True, national


def is_commerce_service(srv: dict[str, Any], commerce_label: str) -> bool:
    cat = str(srv.get("categorie") or "").strip().lower()
    col = str(srv.get("collecteur") or "").strip().lower()
    return cat == commerce_label.lower() or col == "commerces"


def load_dept_communes(
    dept: str,
    snapshot_root: Path,
    dept_prefix: str,
) -> tuple[str, list[dict[str, Any]], Path]:
    d = dept.lower()
    monolith_path = snapshot_root / f"{dept_prefix}{d}.json"
    communes_dir = snapshot_root / f"{dept_prefix}{d}" / "communes"

    if monolith_path.exists():
        snap = load_json(monolith_path, f"snapshot {dept_prefix}{d}.json")
        communes = snap.get("communes")
        if isinstance(communes, list):
            return "monolith", [c for c in communes if isinstance(c, dict)], monolith_path

    if communes_dir.is_dir():
        communes_docs: list[dict[str, Any]] = []
        for p in sorted(communes_dir.glob("*.json")):
            try:
                payload = load_json(p, f"commune {p.name}")
                if isinstance(payload.get("services"), list):
                    communes_docs.append(payload)
            except Exception as exc:
                print(f"[verify-phones] avertissement {p} : {exc}", file=sys.stderr)
        return "per-commune", communes_docs, communes_dir

    return "missing", [], monolith_path


def main() -> int:
    parser = argparse.ArgumentParser(description="Vérification téléphones Commerces")
    parser.add_argument("depts", nargs="*", help="Codes départements cibles")
    args = parser.parse_args()

    try:
        territoire_cfg, commerces_cfg = resolve_configs()
    except Exception as exc:
        print(f"[verify-phones] erreur critique configuration : {exc}", file=sys.stderr)
        return 1

    depts = resolve_departments(args.depts, territoire_cfg)
    if not depts:
        print("[verify-phones] aucun département cible résolu.", file=sys.stderr)
        return 1

    phone_cfg = commerces_cfg.get("phoneEnrichment", {})
    phone_re = re.compile(
        str(phone_cfg.get("frenchPhonePattern") or r"^(?:\+33|0033|0)[1-9]\d{8}$")
    )
    commerce_label = str(
        commerces_cfg.get("category", {}).get("label") or "Commerces de proximité"
    )

    paths_cfg = territoire_cfg.get("paths", {})
    snapshot_root = Path(
        os.environ.get("TERRITOIRE_SNAPSHOT_ROOT")
        or str(paths_cfg.get("snapshotRoot") or "public/data")
    )
    dept_prefix = str(paths_cfg.get("deptPrefix") or "dept-")
    cache_root = Path(
        os.environ.get("TERRITOIRE_CACHE_DIR") or str(DEFAULT_CACHE_DIR)
    )

    enrich_by_dept: dict[str, dict[str, Any]] = {}
    enrich_report_path = cache_root / "commerces" / "enrich-phones-report.json"
    if enrich_report_path.exists():
        try:
            enrich_payload = load_json(enrich_report_path, "rapport enrichissement")
            for rep in enrich_payload.get("reports") or []:
                if isinstance(rep, dict) and rep.get("dept"):
                    enrich_by_dept[str(rep["dept"]).upper()] = rep
        except Exception as exc:
            print(f"[verify-phones] avertissement rapport enrichissement : {exc}", file=sys.stderr)

    total_commerces = 0
    with_phone = 0
    invalid_phones = 0
    secondary_phones_total = 0
    phone_owners: dict[str, list[str]] = {}
    sources_count: dict[str, int] = {}
    by_dept: dict[str, dict[str, Any]] = {}

    for dept in depts:
        mode, communes, target_path = load_dept_communes(dept, snapshot_root, dept_prefix)
        if mode == "missing":
            print(f"[verify-phones] snapshot absent pour dept={dept} ({target_path}), ignoré.")
            continue

        d_total = 0
        d_with_phone = 0
        d_invalid = 0
        d_secondary = 0
        seen_ids: set[str] = set()

        for commune in communes:
            for srv in commune.get("services") or []:
                if not isinstance(srv, dict) or not is_commerce_service(srv, commerce_label):
                    continue
                srv_id = str(srv.get("idService") or srv.get("id") or "")
                if srv_id and srv_id in seen_ids:
                    continue
                if srv_id:
                    seen_ids.add(srv_id)

                total_commerces += 1
                d_total += 1

                raw_phone = srv.get("telephone")
                if raw_phone is not None and str(raw_phone).strip() != "":
                    valid, key = normalize_phone_key(raw_phone, phone_re)
                    if valid and key:
                        with_phone += 1
                        d_with_phone += 1
                        phone_owners.setdefault(key, []).append(f"{dept}:{srv_id or srv.get('nom')}")
                    else:
                        invalid_phones += 1
                        d_invalid += 1

                sec_list = srv.get("telephonesSecondaires") or []
                if isinstance(sec_list, list):
                    for sec in sec_list:
                        valid_sec, sec_key = normalize_phone_key(sec, phone_re)
                        if valid_sec and sec_key:
                            secondary_phones_total += 1
                            d_secondary += 1
                        elif sec is not None and str(sec).strip() != "":
                            invalid_phones += 1
                            d_invalid += 1

                for p_src in srv.get("phoneSources") or []:
                    if isinstance(p_src, dict):
                        src_name = str(p_src.get("source") or "inconnu")
                        sources_count[src_name] = sources_count.get(src_name, 0) + 1

        enrich_rep = enrich_by_dept.get(dept, {})
        by_dept[dept] = {
            "mode": mode,
            "total": d_total,
            "withPhone": d_with_phone,
            "coveragePct": round((d_with_phone / d_total) * 100, 2) if d_total else 0.0,
            "invalidPhones": d_invalid,
            "secondaryPhones": d_secondary,
            "enriched": enrich_rep.get("enriched", 0),
            "rejectedAmbiguous": enrich_rep.get("rejectedAmbiguous", 0),
        }

    shared_phones = {
        phone: owners for phone, owners in phone_owners.items() if len(owners) > 1
    }

    report = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "totalCommerces": total_commerces,
        "withPhone": with_phone,
        "coveragePct": round((with_phone / total_commerces) * 100, 2) if total_commerces else 0.0,
        "invalidPhones": invalid_phones,
        "sharedPhoneCount": len(shared_phones),
        "secondaryPhones": secondary_phones_total,
        "sources": sources_count,
        "enrichedSuccess": sum(int(r.get("enriched", 0)) for r in enrich_by_dept.values()),
        "enrichedRejected": sum(int(r.get("rejectedAmbiguous", 0)) for r in enrich_by_dept.values()),
        "byDepartment": by_dept,
        "sharedPhonesSample": dict(list(shared_phones.items())[:25]),
    }

    out_dir = cache_root / "commerces"
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / "verify-phones-report.json"
    with out_path.open("w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)
        fh.write("\n")

    print(
        f"[verify-phones] total={total_commerces}, avec_tel={with_phone} "
        f"({report['coveragePct']}%), invalides={invalid_phones}, "
        f"partages={len(shared_phones)}, secondaires={secondary_phones_total} -> {out_path}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
