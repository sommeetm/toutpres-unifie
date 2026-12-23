#!/usr/bin/env python3
"""Enrichissement post-build des fiches Tourisme dans Public/data/dept-*/communes/*.json :
- ajoute `telephone` (normalisé FR) quand il est absent via Recherche d'entreprises (SIRET)
  puis Overpass/OSM (lat/lon) en repli ;
- supprime les faux `siteWeb` pointant vers des ontologies (schema.org, purl.org, w3.org).
"""

from __future__ import annotations

import json
import re
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

USER_AGENT = "ToutPres-Enrich/1.0 (contact@sanaterrastudio.org)"
PHONE_RE = re.compile(r"(?:(?:\+|00)\s*33|0)\s*[1-9](?:[\s.\-]?\d{2}){4}")
BLOCKED_SITE_RE = re.compile(
    r"^https?://(?:www\.)?(?:schema\.org|purl\.org|w3\.org)(?:/|#|$)",
    re.IGNORECASE,
)

# Caches mémoire pour éviter les appels répétés sur un même département
_siret_phone_cache: dict[str, str | None] = {}
_osm_phone_cache: dict[tuple[float, float], str | None] = {}


def norm_fr_phone(raw: object) -> str | None:
    if not raw or not isinstance(raw, str):
        return None
    m = PHONE_RE.search(raw)
    if not m:
        return None
    digits = re.sub(r"\D", "", m.group(0))
    if digits.startswith("0033") and len(digits) == 13:
        digits = "0" + digits[4:]
    elif digits.startswith("33") and len(digits) == 11:
        digits = "0" + digits[2:]
    if len(digits) != 10 or not digits.startswith("0"):
        return None
    return " ".join(digits[i : i + 2] for i in range(0, 10, 2))


def fetch_json(url: str, timeout: int = 10) -> dict | None:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, ValueError, OSError):
        return None


def lookup_phone_by_siret(siret: str) -> str | None:
    if siret in _siret_phone_cache:
        return _siret_phone_cache[siret]

    phone = None
    url = f"https://recherche-entreprises.api.gouv.fr/search?q={urllib.parse.quote(siret)}"
    payload = fetch_json(url, timeout=10)
    results = (payload or {}).get("results") or []
    if results and isinstance(results[0], dict):
        siege = results[0].get("siege") or {}
        phone = norm_fr_phone(
            siege.get("telephone") or results[0].get("telephone")
        )

    _siret_phone_cache[siret] = phone
    time.sleep(0.15)
    return phone


def lookup_phone_by_osm(lat: float, lon: float) -> str | None:
    key = (round(lat, 5), round(lon, 5))
    if key in _osm_phone_cache:
        return _osm_phone_cache[key]

    phone = None
    query = (
        f'[out:json][timeout:8];('
        f'node(around:120,{lat},{lon})["phone"];'
        f'node(around:120,{lat},{lon})["contact:phone"];'
        f'way(around:120,{lat},{lon})["phone"];'
        f'way(around:120,{lat},{lon})["contact:phone"];'
        f");out tags;"
    )
    req = urllib.request.Request(
        "https://overpass-api.de/api/interpreter",
        data=urllib.parse.urlencode({"data": query}).encode("utf-8"),
        headers={"User-Agent": USER_AGENT},
    )
    try:
        with urllib.request.urlopen(req, timeout=12) as resp:
            osm = json.loads(resp.read().decode("utf-8"))
        for el in osm.get("elements") or []:
            tags = el.get("tags") or {}
            phone = norm_fr_phone(tags.get("phone") or tags.get("contact:phone"))
            if phone:
                break
    except (urllib.error.URLError, TimeoutError, ValueError, OSError):
        phone = None

    _osm_phone_cache[key] = phone
    time.sleep(0.4)
    return phone


def enrich_commune_file(path: Path) -> tuple[int, int, int]:
    """Retourne (tourisme_sans_tel_verifies, telephones_ajoutes, siteweb_nettoyes)."""
    data = json.loads(path.read_text(encoding="utf-8"))
    services = data.get("services")
    if not isinstance(services, list):
        return 0, 0, 0

    checked = 0
    added = 0
    cleaned_sites = 0
    dirty = False

    for srv in services:
        if not isinstance(srv, dict):
            continue

        # Nettoyage des faux siteWeb d'ontologie
        site_web = srv.get("siteWeb")
        if isinstance(site_web, str) and BLOCKED_SITE_RE.match(site_web.strip()):
            srv.pop("siteWeb", None)
            cleaned_sites += 1
            dirty = True

        if srv.get("collecteur") != "tourisme":
            continue

        existing_phone = norm_fr_phone(srv.get("telephone"))
        if existing_phone:
            if srv.get("telephone") != existing_phone:
                srv["telephone"] = existing_phone
                dirty = True
            continue

        checked += 1
        phone = None

        siret = str(srv.get("siret") or "").strip()
        if re.fullmatch(r"\d{14}", siret):
            phone = lookup_phone_by_siret(siret)

        lat, lon = srv.get("latitude"), srv.get("longitude")
        if not phone and isinstance(lat, (int, float)) and isinstance(lon, (int, float)):
            phone = lookup_phone_by_osm(float(lat), float(lon))

        if phone:
            srv["telephone"] = phone
            added += 1
            dirty = True

    if dirty:
        with tempfile.NamedTemporaryFile(
            "w", encoding="utf-8", dir=path.parent, delete=False
        ) as tf:
            json.dump(data, tf, ensure_ascii=False, indent=2)
            tf.write("\n")
            tmp_path = Path(tf.name)
        tmp_path.replace(path)

    return checked, added, cleaned_sites


def main() -> int:
    dept = (sys.argv[1] if len(sys.argv) > 1 else "80").strip()
    communes_dir = Path(f"Public/data/dept-{dept}/communes")
    if not communes_dir.is_dir():
        print(f"Dossier introuvable : {communes_dir}", file=sys.stderr)
        return 1

    total_checked = 0
    total_added = 0
    total_cleaned = 0

    for p in sorted(communes_dir.glob("*.json")):
        c, a, s = enrich_commune_file(p)
        total_checked += c
        total_added += a
        total_cleaned += s

    print(
        f"[Enrich Tourisme] dept={dept} — vérifiés sans tél: {total_checked}, "
        f"téléphones ajoutés: {total_added}, faux siteWeb supprimés: {total_cleaned}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
