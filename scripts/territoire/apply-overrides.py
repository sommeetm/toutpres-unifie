#!/usr/bin/env python3
"""Applique les overrides validés (toutes catégories) par département."""
from __future__ import annotations

import datetime as dt
import json
import os
import re
import sys
import unicodedata
from pathlib import Path
from typing import Any

TODAY = dt.date.today().isoformat()


def resolve_data_root() -> Path:
    explicit = os.environ.get("TERRITOIRE_DATA_DIR")
    if explicit:
        return Path(explicit)
    for candidate in ("public/data", "Public/data"):
        p = Path(candidate)
        if p.is_dir():
            return p
    return Path("public/data")


def norm_text(val: Any) -> str:
    s = unicodedata.normalize("NFD", str(val or ""))
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    s = re.sub(r"[^a-zA-Z0-9\s]", " ", s.lower())
    return re.sub(r"\s+", " ", s).strip()


def norm_siret(val: Any) -> str:
    return re.sub(r"\D", "", str(val or ""))


def canonical_key(srv: dict[str, Any]) -> str:
    cat = norm_text(srv.get("categorie") or "")
    insee = str(srv.get("implantationCommuneInsee") or srv.get("codeInsee") or "").strip()
    nom = norm_text(srv.get("nomCommercial") or srv.get("nom") or "")
    if not (cat and insee and nom):
        return ""
    return f"canon:{cat}|{insee}|{nom}"


def nom_insee_key(srv: dict[str, Any]) -> str:
    insee = str(srv.get("implantationCommuneInsee") or srv.get("codeInsee") or "").strip()
    nom = norm_text(srv.get("nomCommercial") or srv.get("nom") or "")
    if not (insee and nom):
        return ""
    return f"ni:{insee}|{nom}"


def build_override_indexes(items: dict[str, Any]) -> dict[str, dict[str, tuple[str, dict[str, Any]]]]:
    by_id: dict[str, tuple[str, dict[str, Any]]] = {}
    by_siret: dict[str, tuple[str, dict[str, Any]]] = {}
    by_canon: dict[str, tuple[str, dict[str, Any]]] = {}
    by_nom_insee: dict[str, tuple[str, dict[str, Any]]] = {}

    for key, patch in items.items():
        if not isinstance(patch, dict):
            continue
        k = str(key).strip()
        if k:
            by_id[k] = (k, patch)

        siret = norm_siret(patch.get("siret"))
        if len(siret) == 14:
            by_siret[siret] = (k, patch)
        elif k.startswith("siret:"):
            ks = norm_siret(k[6:])
            if len(ks) == 14:
                by_siret[ks] = (k, patch)

        cat = norm_text(patch.get("categorie") or "")
        insee = str(patch.get("codeInsee") or patch.get("insee") or "").strip()
        nom = norm_text(patch.get("nomCommercial") or patch.get("nom") or "")
        if cat and insee and nom:
            by_canon[f"canon:{cat}|{insee}|{nom}"] = (k, patch)
        if insee and nom:
            by_nom_insee[f"ni:{insee}|{nom}"] = (k, patch)

    return {
        "by_id": by_id,
        "by_siret": by_siret,
        "by_canon": by_canon,
        "by_nom_insee": by_nom_insee,
    }


def apply_patch_to_service(
    srv: dict[str, Any],
    patch: dict[str, Any],
    default_date: str,
) -> bool:
    force = bool(patch.get("force", False))
    patch_date = str(patch.get("updatedAt") or default_date).strip()
    changed = False

    for field in ("telephone", "email", "siteWeb"):
        val = patch.get(field)
        if not val or not isinstance(val, str):
            continue
        current = str(srv.get(field) or "").strip()
        if not current or force:
            srv[field] = val.strip()
            changed = True

    sec_phones = patch.get("telephonesSecondaires")
    if isinstance(sec_phones, list) and sec_phones:
        cleaned = [str(p).strip() for p in sec_phones if str(p).strip()]
        if cleaned and (not srv.get("telephonesSecondaires") or force):
            srv["telephonesSecondaires"] = cleaned
            changed = True

    if changed:
        srv["dateDerniereVerification"] = patch_date
        sources = list(srv.get("sources") or [])
        if not any(s.get("type") == "moderation-locale" for s in sources):
            sources.append({
                "type": "moderation-locale",
                "champ": "contact",
                "confiance": "verifiee",
                "dateConsultation": patch_date,
            })
        srv["sources"] = sources

    return changed


def apply_for_dept(dept: str) -> int:
    dept_lc = dept.strip().lower()
    override_file = resolve_data_root() / "territoire" / "overrides" / f"dept-{dept_lc}.json"
    communes_dir = resolve_data_root() / f"dept-{dept_lc}" / "communes"

    if not override_file.is_file() or not communes_dir.is_dir():
        print(f"[Overrides] Aucun fichier ou dossier pour dept={dept} ({override_file})")
        return 0

    payload = json.loads(override_file.read_text("utf-8"))
    items = payload.get("items") or {}
    if not isinstance(items, dict) or not items:
        return 0

    default_date = str(payload.get("updatedAt") or TODAY).strip()
    indexes = build_override_indexes(items)

    updated_services = 0
    updated_files = 0
    skipped_ambiguous = 0

    for path in sorted(communes_dir.glob("*.json")):
        data = json.loads(path.read_text("utf-8"))
        services = data.get("services") or []
        if not isinstance(services, list) or not services:
            continue

        # Comptage local pour éviter toute collision sur les clés de repli
        siret_counts: dict[str, int] = {}
        canon_counts: dict[str, int] = {}
        ni_counts: dict[str, int] = {}
        for srv in services:
            if not isinstance(srv, dict):
                continue
            s = norm_siret(srv.get("siret"))
            if s:
                siret_counts[s] = siret_counts.get(s, 0) + 1
            ck = canonical_key(srv)
            if ck:
                canon_counts[ck] = canon_counts.get(ck, 0) + 1
            nk = nom_insee_key(srv)
            if nk:
                ni_counts[nk] = ni_counts.get(nk, 0) + 1

        dirty = False

        for srv in services:
            if not isinstance(srv, dict):
                continue

            matched: tuple[str, dict[str, Any]] | None = None

            # 1. idService exact
            sid = str(srv.get("idService") or "").strip()
            if sid and sid in indexes["by_id"]:
                matched = indexes["by_id"][sid]

            # 2. SIRET identique (non ambigu)
            if matched is None:
                s = norm_siret(srv.get("siret"))
                if s and s in indexes["by_siret"]:
                    if siret_counts.get(s, 0) == 1:
                        matched = indexes["by_siret"][s]
                    else:
                        skipped_ambiguous += 1
                        print(f"[Overrides] Ambiguïté SIRET ({s}) dans {path.name}, override ignoré.", file=sys.stderr)

            # 3. Clé canonique (categorie|insee|nom, non ambiguë)
            if matched is None:
                ck = canonical_key(srv)
                if ck and ck in indexes["by_canon"]:
                    if canon_counts.get(ck, 0) == 1:
                        matched = indexes["by_canon"][ck]
                    else:
                        skipped_ambiguous += 1
                        print(f"[Overrides] Ambiguïté clé canonique ({ck}) dans {path.name}, override ignoré.", file=sys.stderr)

            # 4. Nom + INSEE uniquement si unique dans la commune
            if matched is None:
                nk = nom_insee_key(srv)
                if nk and nk in indexes["by_nom_insee"]:
                    if ni_counts.get(nk, 0) == 1:
                        matched = indexes["by_nom_insee"][nk]
                    else:
                        skipped_ambiguous += 1
                        print(f"[Overrides] Ambiguïté nom+insee ({nk}) dans {path.name}, override ignoré.", file=sys.stderr)

            if matched is None:
                continue

            _, patch = matched
            if apply_patch_to_service(srv, patch, default_date):
                dirty = True
                updated_services += 1

        if dirty:
            tmp = path.with_suffix(".tmp")
            tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", "utf-8")
            tmp.replace(path)
            updated_files += 1

    print(
        f"[Overrides] dept={dept} : {updated_services} fiches mises à jour "
        f"dans {updated_files} communes (ambigus ignorés : {skipped_ambiguous})"
    )
    return 0


def main() -> int:
    dept = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("TERRITOIRE_DEPT", "80")
    return apply_for_dept(dept)


if __name__ == "__main__":
    raise SystemExit(main())
