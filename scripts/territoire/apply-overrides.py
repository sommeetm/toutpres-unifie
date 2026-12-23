#!/usr/bin/env python3
"""Applique les overrides validés (toutes catégories) par département."""
from __future__ import annotations

import datetime as dt
import json
import os
import sys
from pathlib import Path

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

    updated_services = 0
    updated_files = 0

    for path in sorted(communes_dir.glob("*.json")):
        data = json.loads(path.read_text("utf-8"))
        dirty = False

        for srv in data.get("services") or []:
            sid = srv.get("idService")
            patch = items.get(sid)
            if not isinstance(patch, dict):
                continue

            force = bool(patch.get("force", False))
            patch_date = str(patch.get("updatedAt") or payload.get("updatedAt") or TODAY).strip()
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
                dirty = True
                updated_services += 1

        if dirty:
            tmp = path.with_suffix(".tmp")
            tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", "utf-8")
            tmp.replace(path)
            updated_files += 1

    print(f"[Overrides] dept={dept} : {updated_services} fiches mises à jour dans {updated_files} communes")
    return 0


def main() -> int:
    dept = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("TERRITOIRE_DEPT", "80")
    return apply_for_dept(dept)


if __name__ == "__main__":
    raise SystemExit(main())
