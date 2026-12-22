#!/usr/bin/env python3
"""Pré-collecte Tourisme (DATAtourisme) multi-départements sans valeurs en dur."""

from __future__ import annotations

import csv
import io
import json
import os
import re
import sys
import tempfile
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

DATAGOUV_DATASET_API = (
    "https://www.data.gouv.fr/api/1/datasets/"
    "datatourisme-la-plateforme-nationale-des-donnees-touristiques/"
)
GEO_DEPT_API = "https://geo.api.gouv.fr/departements"
USER_AGENT = "toutpres-unifie-territoire/1.0"

PHONE_RE = re.compile(r"(?:(?:\+33|0033)\s*[1-9](?:[\s.\-]?\d{2}){4}|0[1-9](?:[\s.\-]?\d{2}){4})")
EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
URL_RE = re.compile(r"https?://[^\s|<>\"',;]+", re.IGNORECASE)


def clean_text(val: object) -> str:
    return re.sub(r"\s+", " ", str(val or "")).strip()


def normalize_phone(raw: str) -> str | None:
    m = PHONE_RE.search(raw or "")
    if not m:
        return None
    digits = re.sub(r"[^\d+]", "", m.group(0))
    if digits.startswith("+33"):
        digits = "0" + digits[3:]
    elif digits.startswith("0033"):
        digits = "0" + digits[4:]
    if not re.fullmatch(r"0[1-9]\d{8}", digits):
        return None
    return " ".join(digits[i : i + 2] for i in range(0, 10, 2))


def http_get_bytes(url: str, timeout: int = 60) -> bytes:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "*/*",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def resolve_region_code(dept_code: str) -> str | None:
    url = f"{GEO_DEPT_API}/{urllib.parse.quote(dept_code)}?fields=code,codeRegion"
    try:
        data = json.loads(http_get_bytes(url, timeout=20).decode("utf-8"))
        reg = clean_text(data.get("codeRegion"))
        return reg or None
    except Exception:
        return None


def pick_datatourisme_resource(region_code: str | None) -> tuple[str, str] | None:
    """Retourne (resource_id_ou_titre, url_csv) depuis l'API data.gouv.fr."""
    meta = json.loads(http_get_bytes(DATAGOUV_DATASET_API, timeout=30).decode("utf-8"))
    resources = meta.get("resources") if isinstance(meta, dict) else []
    if not isinstance(resources, list):
        return None

    csv_candidates: list[tuple[int, str, str]] = []
    reg_slug = f"reg-{region_code}" if region_code else ""

    for res in resources:
        if not isinstance(res, dict):
            continue
        fmt = clean_text(res.get("format")).lower()
        url = clean_text(res.get("url"))
        title = clean_text(res.get("title")).lower()
        if not url:
            continue
        if fmt not in {"csv", "zip"} and ".csv" not in url.lower():
            continue

        score = 0
        if reg_slug and (reg_slug in url.lower() or reg_slug in title):
            score += 100
        if "datatourisme" in url.lower() or "poi" in title:
            score += 10
        if "csv" in fmt or url.lower().endswith(".csv"):
            score += 5
        rid = clean_text(res.get("id") or title or url)
        csv_candidates.append((score, rid, url))

    if not csv_candidates:
        return None
    csv_candidates.sort(key=lambda x: x[0], reverse=True)
    _, rid, url = csv_candidates[0]
    return rid, url


def download_cached_export(rid: str, url: str, cache_dir: Path) -> Path:
    safe_name = re.sub(r"[^A-Za-z0-9._-]+", "_", rid)[:80]
    ext = ".zip" if url.lower().endswith(".zip") else ".csv"
    target = cache_dir / f"dt-export-{safe_name}{ext}"
    if target.exists() and target.stat().st_size > 0:
        return target

    data = http_get_bytes(url, timeout=180)
    tmp_path = target.with_suffix(target.suffix + ".part")
    tmp_path.write_bytes(data)
    tmp_path.replace(target)
    return target


def iter_csv_rows(export_path: Path):
    if export_path.suffix.lower() == ".zip":
        with zipfile.ZipFile(export_path, "r") as zf:
            csv_names = [n for n in zf.namelist() if n.lower().endswith(".csv")]
            if not csv_names:
                return
            raw = zf.read(csv_names[0]).decode("utf-8-sig", errors="replace")
    else:
        raw = export_path.read_text(encoding="utf-8-sig", errors="replace")

    sample = raw[:4096]
    delimiter = ";" if sample.count(";") > sample.count(",") else ","
    reader = csv.DictReader(io.StringIO(raw), delimiter=delimiter)
    for row in reader:
        if isinstance(row, dict):
            yield {clean_text(k).lower(): v for k, v in row.items() if k}


def first_value(row: dict[str, str], keys: tuple[str, ...]) -> str:
    for k in keys:
        if k in row and clean_text(row[k]):
            return clean_text(row[k])
    return ""


def extract_contacts(row: dict[str, str]) -> tuple[str | None, str | None, str | None]:
    phone = None
    email = None
    site = None

    priority_keys = [k for k in row if any(t in k for t in ("contact", "tel", "phone", "mail", "web", "url", "site"))]
    ordered_keys = priority_keys + [k for k in row if k not in priority_keys]

    for key in ordered_keys:
        val = clean_text(row.get(key))
        if not val:
            continue
        if not phone:
            phone = normalize_phone(val)
        if not email:
            m_mail = EMAIL_RE.search(val)
            if m_mail:
                email = m_mail.group(0).lower()
        if not site:
            for m_url in URL_RE.finditer(val):
                candidate = m_url.group(0).rstrip(").]>")
                if "mailto:" in candidate.lower():
                    continue
                site = candidate
                break
        if phone and email and site:
            break

    return phone, email, site


def parse_float(val: str) -> float | None:
    if not val:
        return None
    try:
        num = float(val.replace(",", "."))
        return num if num == num else None
    except ValueError:
        return None


def main() -> int:
    dept_code = clean_text(
        sys.argv[1] if len(sys.argv) > 1 else os.environ.get("TERRITOIRE_DEPT", "")
    )
    if not dept_code:
        print("[Tourisme DT] Département manquant (arg ou TERRITOIRE_DEPT).", file=sys.stderr)
        return 1

    cache_dir = Path(os.environ.get("TERRITOIRE_CACHE_DIR") or Path.cwd() / ".cache" / "territoire")
    cache_dir.mkdir(parents=True, exist_ok=True)
    out_path = cache_dir / f"tourisme-{dept_code.lower()}-raw.json"

    try:
        region_code = resolve_region_code(dept_code)
        picked = pick_datatourisme_resource(region_code)
        if not picked:
            print(f"[Tourisme DT] Aucune ressource CSV trouvée pour dept={dept_code}.")
            return 0

        rid, url = picked
        export_path = download_cached_export(rid, url, cache_dir)

        items = []
        for row in iter_csv_rows(export_path):
            insee = first_value(row, ("insee", "code_insee", "codeinsee", "commune_insee"))
            postal = first_value(row, ("postalcode", "code_postal", "cp"))
            matches_dept = (insee.startswith(dept_code)) or (not insee and postal.startswith(dept_code))
            if not matches_dept:
                continue

            nom = first_value(row, ("label", "nom", "name", "titre", "nom_du_poi"))
            if not nom:
                continue

            phone, email, site = extract_contacts(row)
            lat = parse_float(first_value(row, ("latitude", "lat", "y")))
            lon = parse_float(first_value(row, ("longitude", "lon", "lng", "x")))

            items.append(
                {
                    "id": first_value(row, ("id", "uri", "identifiant")) or None,
                    "nom": nom,
                    "type": first_value(row, ("type", "categories_de_poi", "categorie", "categories")),
                    "adresse": first_value(row, ("street", "adresse", "adresse_postale")),
                    "codePostal": postal or None,
                    "commune": first_value(row, ("city", "commune", "nom_commune")) or None,
                    "codeInsee": insee or None,
                    "latitude": lat,
                    "longitude": lon,
                    "telephone": phone,
                    "email": email,
                    "siteWeb": site,
                    "sourceUrl": url,
                }
            )

        with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=cache_dir, delete=False) as tf:
            json.dump(items, tf, ensure_ascii=False)
            tmp_out = Path(tf.name)
        tmp_out.replace(out_path)

        with_phone = sum(1 for x in items if x.get("telephone"))
        print(
            f"[Tourisme DT] dept={dept_code} (reg={region_code or '?'}) : "
            f"{len(items)} POI retenus, {with_phone} avec téléphone -> {out_path}"
        )
        return 0
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
        print(f"[Tourisme DT] Échec pré-collecte dept={dept_code} : {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
