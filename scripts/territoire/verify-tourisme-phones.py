#!/usr/bin/env python3
"""Rapport avant/après + contrôle de non-régression par rapport à une référence git.

Usage : python3 scripts/territoire/verify-tourisme-phones.py 80 [ref=HEAD]
"""
import collections
import json
import os
import re
import subprocess
import sys
from pathlib import Path


def resolve_data_root() -> Path:
    explicit = os.environ.get("TERRITOIRE_DATA_DIR")
    if explicit:
        return Path(explicit)
    for candidate in ("public/data", "Public/data"):
        p = Path(candidate)
        if p.is_dir():
            return p
    return Path("public/data")


args = [a for a in sys.argv[1:] if not a.startswith("--")]
dept = args[0] if args else "80"
ref = args[1] if len(args) > 1 else "HEAD"
strict = "--strict" in sys.argv
MUTABLE = {"telephone", "siteWeb", "sources"}
BAD = re.compile(r"(schema\.org|purl\.org|w3\.org|xmlns\.com|data\.datatourisme)", re.I)
cov = collections.defaultdict(lambda: [0, 0, 0])
numbers = collections.defaultdict(set)
errors, bad_sites = [], 0
root = resolve_data_root()

for path in sorted((root / f"dept-{dept.lower()}" / "communes").glob("*.json")):
    new = json.loads(path.read_text("utf-8")).get("services", [])
    r = subprocess.run(["git", "show", f"{ref}:{path.as_posix()}"], capture_output=True, text=True)
    old = json.loads(r.stdout).get("services", []) if r.returncode == 0 else []
    old_by_id = {s.get("idService"): s for s in old}
    if [s.get("idService") for s in old] != [s.get("idService") for s in new]:
        errors.append(f"{path.name}: liste ou ordre des services différent")
    for s in old:
        if s.get("telephone"):
            cov[s.get("collecteur")][1] += 1
    for s in new:
        c = cov[s.get("collecteur")]
        c[0] += 1
        c[2] += bool(s.get("telephone"))
        bad_sites += bool(BAD.search(str(s.get("siteWeb") or "")))
        if s.get("collecteur") == "tourisme" and s.get("telephone"):
            numbers[s["telephone"]].add(s.get("nom"))
        o = old_by_id.get(s.get("idService"))
        if not o:
            continue
        if o.get("telephone") and re.sub(r"\D", "", o["telephone"]) != re.sub(r"\D", "", s.get("telephone") or ""):
            errors.append(f"{path.name}: téléphone modifié ({s.get('nom')})")
        if strict:
            for k in (set(o) | set(s)) - MUTABLE:
                if o.get(k) != s.get(k):
                    errors.append(f"{path.name}: champ {k} modifié ({s.get('nom')})")

print("collecteur           total  avant  après  couverture")
for name, (t, a, b) in sorted(cov.items(), key=lambda x: str(x[0])):
    print(f"{str(name):20}{t:6}{a:7}{b:7}{b / t if t else 0:11.0%}")
shared = {n: v for n, v in numbers.items() if len(v) > 1}
print(f"Numéros partagés par plusieurs noms (à relire) : {len(shared)}")
for n, v in list(shared.items())[:15]:
    print(f"  {n} : {', '.join(sorted(map(str, v)))}")
print(f"siteWeb invalides restants : {bad_sites}")
print(f"Écarts : {len(errors)}")
for e in errors[:20]:
    print("  " + e)
sys.exit(1 if errors and strict else 0)
