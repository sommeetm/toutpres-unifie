#!/usr/bin/env python3
"""Exporte les suggestions validées (Supabase) en donneurs pour l'enrichissement."""
import json
import os
import re
import sys
import urllib.parse
import urllib.request
from pathlib import Path


def fetch_rows(base: str, key: str, dept: str) -> list:
    query = urllib.parse.urlencode({
        "select": "id_service,nom_service,commune_insee,telephone,updated_at",
        "dept": f"eq.{dept}",
        "statut": "eq.validee",
        "telephone": "not.is.null",
        "order": "updated_at.desc",
        "limit": "1000",
    })
    req = urllib.request.Request(
        f"{base.rstrip('/')}/rest/v1/territoire_suggestions?{query}",
        headers={"apikey": key, "Authorization": f"Bearer {key}"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.load(resp)


def resolve_snapshot_root() -> tuple[Path, str]:
    root_env = os.environ.get("TERRITOIRE_SNAPSHOT_ROOT", "").strip()
    prefix = "dept-"
    cfg_path = Path("src/config/territoire.config.json")
    if cfg_path.exists():
        try:
            cfg = json.loads(cfg_path.read_text("utf-8"))
            paths_cfg = cfg.get("paths") if isinstance(cfg, dict) else {}
            if isinstance(paths_cfg, dict):
                prefix = str(paths_cfg.get("deptPrefix") or "dept-")
                if not root_env:
                    root_env = str(paths_cfg.get("snapshotRoot") or "public/data")
        except Exception:
            pass
    return Path(root_env or "public/data"), prefix


def index_services(dept: str, snapshot_root: Path, dept_prefix: str) -> dict:
    out = {}
    communes_dir = snapshot_root / f"{dept_prefix}{dept.lower()}" / "communes"
    if not communes_dir.is_dir():
        return out
    for p in communes_dir.glob("*.json"):
        try:
            payload = json.loads(p.read_text("utf-8"))
        except Exception:
            continue
        for s in payload.get("services", []):
            if isinstance(s, dict):
                out[s.get("idService")] = s
    return out


def main() -> int:
    base = os.environ.get("SUPABASE_URL", "")
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
    if not (base and key):
        print("::warning::[export-suggestions] secrets Supabase absents")
        return 0
    cache = Path(os.environ.get("TERRITOIRE_CACHE_DIR") or ".cache/territoire") / "commerces"
    cache.mkdir(parents=True, exist_ok=True)
    snapshot_root, dept_prefix = resolve_snapshot_root()

    for dept in (d.upper() for d in sys.argv[1:]):
        try:
            rows = fetch_rows(base, key, dept)
        except Exception as exc:  # on garde le fichier du run précédent
            print(f"::warning::[export-suggestions] dept={dept} : {exc}")
            continue
        services = index_services(dept, snapshot_root, dept_prefix)
        records, seen = [], set()
        for row in rows:
            sid = str(row.get("id_service") or "")
            srv = services.get(sid, {})
            match = re.search(r"(?:siret:|sirene-commerce-)(\d{14})", sid)
            siret = srv.get("siret") or (match.group(1) if match else None)
            ident = siret or sid
            if ident in seen:  # la plus récente gagne
                continue
            seen.add(ident)
            records.append({
                "siret": siret,
                "codeInsee": srv.get("implantationCommuneInsee") or row.get("commune_insee"),
                "nom": srv.get("nomCommercial") or srv.get("nom") or row.get("nom_service"),
                "latitude": srv.get("latitude"),
                "longitude": srv.get("longitude"),
                "telephone": row.get("telephone"),
                "source": "suggestion-validee",
            })
        out = cache / f"suggestions-validees-{dept.lower()}.json"
        out.write_text(json.dumps({"records": records}, ensure_ascii=False, indent=2), "utf-8")
        print(f"[export-suggestions] dept={dept} : {len(records)} téléphones validés exportés")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
