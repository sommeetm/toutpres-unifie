#!/usr/bin/env python3
"""Enrichissement prudent des téléphones pour la catégorie Commerces de proximité."""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
import unicodedata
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

    phone_cfg = commerces_cfg.get("phoneEnrichment")
    if not isinstance(phone_cfg, dict):
        raise ValueError(
            "Configuration commerces invalide : 'phoneEnrichment' manquant."
        )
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


def normalize_phone_fr(raw: Any, pattern: re.Pattern[str]) -> str | None:
    if not raw:
        return None
    text = str(raw).strip()
    digits = re.sub(r"[^\d+]", "", text)
    if digits.startswith("0033"):
        digits = "+33" + digits[4:]
    if not pattern.match(digits):
        return None
    national = "0" + digits[3:] if digits.startswith("+33") else digits
    if len(national) != 10:
        return None
    return " ".join(national[i : i + 2] for i in range(0, 10, 2))


def normalize_siret(raw: Any) -> str:
    digits = re.sub(r"\D", "", str(raw or ""))
    return digits if len(digits) == 14 else ""


def norm_text(val: Any) -> str:
    s = unicodedata.normalize("NFD", str(val or ""))
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    s = re.sub(r"[^a-zA-Z0-9\s]", " ", s.lower())
    return re.sub(r"\s+", " ", s).strip()


def haversine_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6_371_000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = (
        math.sin(dp / 2) ** 2
        + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    )
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def is_commerce_service(srv: dict[str, Any], commerce_label: str) -> bool:
    cat = str(srv.get("categorie") or "").strip().lower()
    col = str(srv.get("collecteur") or "").strip().lower()
    return cat == commerce_label.lower() or col == "commerces"


def extract_records_from_payload(payload: Any) -> list[dict[str, Any]]:
    if isinstance(payload, list):
        return [r for r in payload if isinstance(r, dict)]
    if isinstance(payload, dict):
        for key in ("records", "items", "services", "elements", "features"):
            val = payload.get(key)
            if isinstance(val, list):
                return [r for r in val if isinstance(r, dict)]
    return []


def collect_donor_phones(
    communes: list[dict[str, Any]],
    donor_records: list[dict[str, Any]],
    commerce_label: str,
    phone_re: re.Pattern[str],
) -> tuple[dict[str, list[tuple[str, str]]], dict[str, list[dict[str, Any]]]]:
    by_siret: dict[str, list[tuple[str, str]]] = {}
    by_commune: dict[str, list[dict[str, Any]]] = {}

    def register(
        siret: Any,
        insee: Any,
        nom: Any,
        lat: Any,
        lon: Any,
        phone_raw: Any,
        source_name: str,
    ) -> None:
        formatted = normalize_phone_fr(phone_raw, phone_re)
        if not formatted:
            return
        clean_siret = normalize_siret(siret)
        if clean_siret:
            entries = by_siret.setdefault(clean_siret, [])
            if (formatted, source_name) not in entries:
                entries.append((formatted, source_name))
        clean_insee = str(insee or "").strip()
        if clean_insee:
            by_commune.setdefault(clean_insee, []).append(
                {
                    "nom": norm_text(nom),
                    "lat": lat,
                    "lon": lon,
                    "phone": formatted,
                    "source": source_name,
                }
            )

    for rec in donor_records:
        tags = rec.get("tags") if isinstance(rec.get("tags"), dict) else {}
        phone_val = (
            rec.get("telephone")
            or rec.get("phone")
            or rec.get("tel")
            or tags.get("phone")
            or tags.get("contact:phone")
        )
        insee_val = (
            rec.get("commune_insee")
            or rec.get("implantationCommuneInsee")
            or rec.get("codeInsee")
            or rec.get("insee")
        )
        nom_val = (
            rec.get("nom_commercial")
            or rec.get("raison_sociale")
            or rec.get("nom")
            or rec.get("name")
            or tags.get("name")
            or ""
        )
        lat_val = rec.get("latitude") if rec.get("latitude") is not None else rec.get("lat")
        lon_val = rec.get("longitude") if rec.get("longitude") is not None else rec.get("lon")
        src_val = (
            rec.get("source_name")
            or (rec.get("source") or {}).get("type")
            if isinstance(rec.get("source"), dict)
            else rec.get("source")
        ) or "cache-donneur"
        register(rec.get("siret"), insee_val, nom_val, lat_val, lon_val, phone_val, str(src_val))

    for commune in communes:
        insee = str(commune.get("insee") or "").strip()
        for srv in commune.get("services") or []:
            if not isinstance(srv, dict):
                continue
            src_obj = srv.get("source")
            src_type = (
                str(src_obj.get("type") or "").strip()
                if isinstance(src_obj, dict)
                else str(src_obj or "").strip()
            ) or str(srv.get("collecteur") or "snapshot")

            # On accepte aussi les fiches non-commerce de la même commune (ex: DataTourisme/OSM)
            # comme donneurs potentiels si nom + coordonnées concordent.
            register(
                srv.get("siret"),
                srv.get("implantationCommuneInsee") or srv.get("codeInsee") or insee,
                srv.get("nomCommercial") or srv.get("nom") or "",
                srv.get("latitude"),
                srv.get("longitude"),
                srv.get("telephone"),
                src_type,
            )
            if is_commerce_service(srv, commerce_label):
                for sec in srv.get("telephonesSecondaires") or []:
                    register(
                        srv.get("siret"),
                        srv.get("implantationCommuneInsee") or srv.get("codeInsee") or insee,
                        srv.get("nomCommercial") or srv.get("nom") or "",
                        srv.get("latitude"),
                        srv.get("longitude"),
                        sec,
                        f"{src_type}:secondaire",
                    )

    return by_siret, by_commune


def load_donor_cache_records(cache_dir: Path, dept: str) -> list[dict[str, Any]]:
    d = dept.lower()
    candidates = [
        cache_dir / "commerces" / f"commerces-{d}-raw.json",
        cache_dir / "commerces" / f"suggestions-validees-{d}.json",
        cache_dir / "tourisme" / f"tourisme-{d}-raw.json",
        cache_dir / "osm" / f"osm-{d}-raw.json",
    ]
    records: list[dict[str, Any]] = []
    for p in candidates:
        if not p.exists():
            continue
        try:
            with p.open("r", encoding="utf-8") as fh:
                payload = json.load(fh)
            records.extend(extract_records_from_payload(payload))
        except Exception as exc:
            print(f"[enrich-phones] avertissement lecture donneur {p} : {exc}", file=sys.stderr)
    return records


def find_unambiguous_geo_phone(
    srv: dict[str, Any],
    insee: str,
    by_commune: dict[str, list[dict[str, Any]]],
    max_dist_m: float,
    phone_re: re.Pattern[str],
) -> tuple[str | None, str | None, str | None]:
    candidates = by_commune.get(insee, [])
    if not candidates:
        return None, None, None

    srv_nom = norm_text(srv.get("nomCommercial") or srv.get("nom") or "")
    srv_lat = srv.get("latitude")
    srv_lon = srv.get("longitude")
    if (
        not srv_nom
        or not isinstance(srv_lat, (int, float))
        or not isinstance(srv_lon, (int, float))
    ):
        return None, None, None

    matched_phones: dict[str, str] = {}
    for cand in candidates:
        c_lat, c_lon = cand.get("lat"), cand.get("lon")
        if not isinstance(c_lat, (int, float)) or not isinstance(c_lon, (int, float)):
            continue
        dist = haversine_meters(float(srv_lat), float(srv_lon), float(c_lat), float(c_lon))
        if dist > max_dist_m:
            continue
        c_nom = cand.get("nom") or ""
        if c_nom and (c_nom == srv_nom or srv_nom in c_nom or c_nom in srv_nom):
            phone = normalize_phone_fr(cand.get("phone"), phone_re)
            if phone:
                matched_phones[phone] = str(cand.get("source") or "correspondance-geo")

    if len(matched_phones) == 1:
        phone, src = next(iter(matched_phones.items()))
        return phone, src, None
    if len(matched_phones) > 1:
        return None, None, "ambiguite-multiples-numeros"
    return None, None, None


def load_dept_communes_targets(
    dept: str,
    snapshot_root: Path,
    dept_prefix: str,
) -> tuple[str, dict[str, Any] | None, list[tuple[Path, dict[str, Any]]]]:
    d = dept.lower()
    monolith_path = snapshot_root / f"{dept_prefix}{d}.json"
    communes_dir = snapshot_root / f"{dept_prefix}{d}" / "communes"

    if monolith_path.exists():
        snap = load_json(monolith_path, f"snapshot {dept_prefix}{d}.json")
        communes = snap.get("communes")
        if isinstance(communes, list):
            targets = [
                (monolith_path, c) for c in communes if isinstance(c, dict)
            ]
            return "monolith", snap, targets

    if communes_dir.is_dir():
        targets = []
        for p in sorted(communes_dir.glob("*.json")):
            try:
                payload = load_json(p, f"commune {p.name}")
                if isinstance(payload.get("services"), list):
                    targets.append((p, payload))
            except Exception as exc:
                print(f"[enrich-phones] avertissement {p} : {exc}", file=sys.stderr)
        return "per-commune", None, targets

    return "missing", None, []


def enrich_dept(
    dept: str,
    snapshot_root: Path,
    dept_prefix: str,
    cache_dir: Path,
    commerces_cfg: dict[str, Any],
) -> dict[str, Any] | None:
    mode, monolith_snap, targets = load_dept_communes_targets(dept, snapshot_root, dept_prefix)
    if mode == "missing":
        return None

    phone_cfg = commerces_cfg["phoneEnrichment"]
    phone_re = re.compile(
        str(phone_cfg.get("frenchPhonePattern") or r"^(?:\+33|0033|0)[1-9]\d{8}$")
    )
    overwrite_valid = bool(phone_cfg.get("overwriteExistingValid", False))
    keep_secondary = bool(phone_cfg.get("keepSecondaryPhones", True))
    max_dist_m = float(phone_cfg.get("maxGeoDistanceMetersForMatch", 60))
    commerce_label = str(
        commerces_cfg.get("category", {}).get("label") or "Commerces de proximité"
    )

    communes_docs = [doc for _, doc in targets]
    donor_records = load_donor_cache_records(cache_dir, dept)
    by_siret, by_commune = collect_donor_phones(
        communes_docs, donor_records, commerce_label, phone_re
    )

    total_commerces = 0
    already_valid = 0
    enriched_count = 0
    rejected_ambiguous = 0
    secondary_added = 0
    modified_files: set[Path] = set()

    for file_path, commune in targets:
        insee = str(commune.get("insee") or "").strip()
        for srv in commune.get("services") or []:
            if not isinstance(srv, dict) or not is_commerce_service(srv, commerce_label):
                continue
            total_commerces += 1

            current_phone = normalize_phone_fr(srv.get("telephone"), phone_re)
            if current_phone and not overwrite_valid:
                if srv.get("telephone") != current_phone:
                    srv["telephone"] = current_phone
                    modified_files.add(file_path)
                already_valid += 1
                continue

            siret = normalize_siret(srv.get("siret"))
            candidate_phone: str | None = None
            candidate_source: str | None = None

            if siret and siret in by_siret:
                phones_for_siret = by_siret[siret]
                distinct_phones = {p for p, _ in phones_for_siret}
                if len(distinct_phones) == 1:
                    candidate_phone, candidate_source = phones_for_siret[0]
                elif len(distinct_phones) > 1:
                    rejected_ambiguous += 1
                    if keep_secondary:
                        sec_list = [
                            str(x).strip()
                            for x in (srv.get("telephonesSecondaires") or [])
                            if str(x).strip()
                        ]
                        for p, _ in phones_for_siret:
                            if p not in sec_list:
                                sec_list.append(p)
                                secondary_added += 1
                        if sec_list:
                            srv["telephonesSecondaires"] = sec_list
                            modified_files.add(file_path)

            if not candidate_phone:
                geo_phone, geo_src, reason = find_unambiguous_geo_phone(
                    srv,
                    str(srv.get("implantationCommuneInsee") or srv.get("codeInsee") or insee),
                    by_commune,
                    max_dist_m,
                    phone_re,
                )
                if reason:
                    rejected_ambiguous += 1
                else:
                    candidate_phone, candidate_source = geo_phone, geo_src

            if candidate_phone:
                srv["telephone"] = candidate_phone
                provenance = list(srv.get("phoneSources") or [])
                entry = {
                    "telephone": candidate_phone,
                    "source": candidate_source or "enrichissement-local",
                    "enrichedAt": datetime.now(timezone.utc).isoformat(),
                }
                if not any(
                    p.get("telephone") == entry["telephone"]
                    and p.get("source") == entry["source"]
                    for p in provenance
                    if isinstance(p, dict)
                ):
                    provenance.append(entry)
                srv["phoneSources"] = provenance
                enriched_count += 1
                modified_files.add(file_path)

    if mode == "monolith" and monolith_snap is not None and modified_files:
        monolith_path = snapshot_root / f"{dept_prefix}{dept.lower()}.json"
        with monolith_path.open("w", encoding="utf-8") as fh:
            json.dump(monolith_snap, fh, ensure_ascii=False, indent=2)
            fh.write("\n")
    elif mode == "per-commune":
        for file_path, commune in targets:
            if file_path not in modified_files:
                continue
            with file_path.open("w", encoding="utf-8") as fh:
                json.dump(commune, fh, ensure_ascii=False, indent=2)
                fh.write("\n")

    return {
        "dept": dept,
        "mode": mode,
        "filesUpdated": len(modified_files),
        "totalCommerces": total_commerces,
        "alreadyValid": already_valid,
        "enriched": enriched_count,
        "secondaryAdded": secondary_added,
        "rejectedAmbiguous": rejected_ambiguous,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Enrichissement téléphones Commerces")
    parser.add_argument("depts", nargs="*", help="Codes départements cibles")
    args = parser.parse_args()

    try:
        territoire_cfg, commerces_cfg = resolve_configs()
    except Exception as exc:
        print(f"[enrich-phones] erreur critique configuration : {exc}", file=sys.stderr)
        return 1

    depts = resolve_departments(args.depts, territoire_cfg)
    if not depts:
        print("[enrich-phones] aucun département cible résolu.", file=sys.stderr)
        return 1

    paths_cfg = territoire_cfg.get("paths", {})
    snapshot_root = Path(str(paths_cfg.get("snapshotRoot") or "public/data"))
    dept_prefix = str(paths_cfg.get("deptPrefix") or "dept-")
    cache_root = Path(
        os.environ.get("TERRITOIRE_CACHE_DIR") or str(DEFAULT_CACHE_DIR)
    )

    reports = []
    for dept in depts:
        rep = enrich_dept(dept, snapshot_root, dept_prefix, cache_root, commerces_cfg)
        if rep is None:
            print(f"[enrich-phones] snapshot absent pour dept={dept}, ignoré.")
            continue
        reports.append(rep)
        print(
            f"[enrich-phones] dept={dept} ({rep['mode']}) : total={rep['totalCommerces']}, "
            f"valides={rep['alreadyValid']}, enrichis={rep['enriched']}, "
            f"secondaires={rep['secondaryAdded']}, ambigus={rep['rejectedAmbiguous']}, "
            f"fichiers={rep['filesUpdated']}."
        )

    report_dir = cache_root / "commerces"
    report_dir.mkdir(parents=True, exist_ok=True)
    report_path = report_dir / "enrich-phones-report.json"
    with report_path.open("w", encoding="utf-8") as fh:
        json.dump(
            {
                "generatedAt": datetime.now(timezone.utc).isoformat(),
                "reports": reports,
            },
            fh,
            ensure_ascii=False,
            indent=2,
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
