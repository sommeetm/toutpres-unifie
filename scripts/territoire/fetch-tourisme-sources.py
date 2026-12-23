#!/usr/bin/env python3
"""Pré-collecte Tourisme (DATAtourisme) : information & hébergements, sans valeurs en dur."""

from __future__ import annotations

import csv
import datetime as dt
import gzip
import html
import io
import json
import os
import re
import sys
import tempfile
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

DATAGOUV_DATASET_API = (
    "https://www.data.gouv.fr/api/1/datasets/"
    "datatourisme-la-plateforme-nationale-des-donnees-touristiques/"
)
GEO_DEPT_API = "https://geo.api.gouv.fr/departements"
USER_AGENT = "ToutPres-Territoire/1.0 (contact@sanaterrastudio.org)"

SEP = r"[\s.\-/\u00a0\u202f]*"
TEL_SCHEME_RE = re.compile(r"tel:\s*([+\d\s().\-/\u00a0\u202f]{7,25})", re.IGNORECASE)
PHONE_CANDIDATE_RE = re.compile(
    rf"(?:(?:\+|00)\s*33\s*(?:\(0\))?{SEP}[1-9](?:{SEP}\d{{2}}){{4}}|0[1-9](?:{SEP}\d{{2}}){{4}})"
)
EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
URL_RE = re.compile(r"https?://[^\s|<>\"',;]+", re.IGNORECASE)
CP_RE = re.compile(r"\b(\d{5}|2[AB]\d{3}|97[1-6]\d{2})\b")
INSEE_RE = re.compile(r"\b((?:2[AB]|[0-9]{2})\d{3}|97[1-6]\d{2})\b")

# Motifs génériques d'exclusion (aucun nom d'établissement en dur)
EXCLUDE_RE = re.compile(
    r"\b(monument aux morts|definitivement ferme|ferme definitivement|en liquidation|radie)\b"
)

DEFAULT_EXCLUDED_FAMILIES_PATTERN = (
    r"\b("
    r"musee|musees|ecomusee|museum|"
    r"parc|parcs|parc naturel|parcs naturels|parc de loisirs|reserve naturelle|"
    r"jardin|jardins|jardin remarquable|jardins remarquables|"
    r"sentier|sentiers|randonnee|randonnees|circuit|circuits|itineraire|itineraires|"
    r"voie verte|voies vertes|piste cyclable|pistes cyclables|parcours de decouverte|"
    r"memorial|cimetiere militaire|champ de bataille|site memoriel"
    r")\b"
)

STATUS_KEY_TOKENS = (
    "etat",
    "statut",
    "disponibilite",
    "fermeture",
    "cessation",
    "radiation",
    "end_date",
    "date_fin",
    "valid_until",
)
CLOSED_VALUE_RE = re.compile(
    r"\b(ferme|fermee|ferme definitivement|definitivement ferme|clos|cloture|"
    r"radie|radiee|radiation|cesse|cessation|liquidation|inactif|inactive|supprime|supprimee)\b"
)

DATE_TOKEN_RE = re.compile(
    r"\b(20\d{2}-\d{2}-\d{2}|\d{2}/\d{2}/20\d{2}|20\d{2}-\d{2}-\d{2}t\d{2}:\d{2})"
)

INCLUDE_RE = re.compile(
    r"\b("
    # Information touristique
    r"office de tourisme|offices de tourisme|bureau d information|maison du tourisme|"
    r"syndicat d initiative|point info tourisme|point d accueil|accueil touristique|tourist information|"
    # Hébergements
    r"hotel|hotels|camping|campings|camp site|caravanning|aire de camping car|gite|gites|"
    r"chambre d hote|chambres d hote|maison d hote|maisons d hote|guest house|"
    r"meuble|meubles|location de vacances|location saisonniere|residence de tourisme|"
    r"village vacances|auberge|ferme auberge|hebergement|hebergements|hebergement insolite|"
    r"accommodation|refuge|chalet|bungalow|mobil home|relais|domaine|"
    # Activités touristiques hors nature/randonnée/musées
    r"visite guidee|activite nautique|loisirs|activite equestre|experience touristique"
    r")\b"
)

PHONE_HEADER_TOKENS = (
    "telephone",
    "tel",
    "phone",
    "mobile",
    "moyens_de_communication",
    "contacts_du_poi",
    "contact",
    "coordonnees",
)


def strip_accents(text: str) -> str:
    norm = unicodedata.normalize("NFD", text)
    return "".join(ch for ch in norm if unicodedata.category(ch) != "Mn")


def norm_text(val: object) -> str:
    cleaned = re.sub(r"[\s\u00a0\u202f]+", " ", str(val or "")).strip().lower()
    return re.sub(r"[^a-z0-9]+", " ", strip_accents(cleaned)).strip()


def clean_text(val: object) -> str:
    return re.sub(r"[\s\u00a0\u202f]+", " ", str(val or "")).strip()


def env_bool(name: str, default: bool = False) -> bool:
    raw = clean_text(os.environ.get(name, "")).lower()
    if not raw:
        return default
    return raw in {"1", "true", "yes", "on"}


def env_float(name: str, default: float) -> float:
    raw = clean_text(os.environ.get(name, "")).replace(",", ".")
    if not raw:
        return default
    try:
        val = float(raw)
        return val if val == val and val >= 0 else default
    except ValueError:
        return default


def compile_excluded_families_re() -> re.Pattern[str]:
    custom = clean_text(os.environ.get("TERRITOIRE_TOURISME_EXCLUDE_PATTERN", ""))
    pattern = custom or DEFAULT_EXCLUDED_FAMILIES_PATTERN
    try:
        return re.compile(pattern)
    except re.error as exc:
        print(f"[Tourisme DT] Motif d'exclusion invalide ({exc}), repli par défaut.")
        return re.compile(DEFAULT_EXCLUDED_FAMILIES_PATTERN)


def first_value(row: dict[str, str], keys: tuple[str, ...]) -> str:
    for k in keys:
        if k in row and clean_text(row[k]):
            return clean_text(row[k])
    return ""


def extract_insee(row: dict[str, str]) -> str | None:
    raw = first_value(
        row, ("insee", "code_insee", "codeinsee", "commune_insee", "code_commune")
    )
    if not raw:
        return None
    m = INSEE_RE.search(raw)
    return m.group(1) if m else None


def is_row_marked_closed(row: dict[str, str]) -> bool:
    for key, val in row.items():
        if not any(tok in key for tok in STATUS_KEY_TOKENS):
            continue
        norm_val = norm_text(val)
        if norm_val and CLOSED_VALUE_RE.search(norm_val):
            return True
    return False


def parse_source_date(raw: str | None) -> dt.date | None:
    s = clean_text(raw or "").lower()
    if not s:
        return None
    m = DATE_TOKEN_RE.search(s)
    if not m:
        return None
    token = m.group(1)[:10]
    for fmt in ("%Y-%m-%d", "%d/%m/%Y"):
        try:
            return dt.datetime.strptime(token, fmt).date()
        except ValueError:
            continue
    return None


def is_stale_source_date(date_maj: str | None, max_age_days: float) -> bool:
    if max_age_days <= 0:
        return False
    parsed = parse_source_date(date_maj)
    if not parsed:
        return False
    age_days = (dt.date.today() - parsed).days
    return age_days > max_age_days


def load_external_exclusions(
    env_var: str = "TERRITOIRE_EXCLUSIONS_FILE",
) -> tuple[set[str], set[tuple[str, str]], set[str]]:
    raw_path = clean_text(os.environ.get(env_var, ""))
    if not raw_path:
        return set(), set(), set()

    path = Path(raw_path)
    if not path.exists():
        print(f"[Tourisme DT] Fichier d'exclusions introuvable : {path}")
        return set(), set(), set()

    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        print(f"[Tourisme DT] Avertissement lecture exclusions ({path}) : {exc}")
        return set(), set(), set()

    entries = (
        payload.get("exclusions", payload)
        if isinstance(payload, dict)
        else payload
    )
    if not isinstance(entries, list):
        return set(), set(), set()

    ids: set[str] = set()
    commune_names: set[tuple[str, str]] = set()
    names_only: set[str] = set()

    for entry in entries:
        if not isinstance(entry, dict):
            continue
        poi_id = norm_text(entry.get("id") or entry.get("idService") or "")
        insee = clean_text(entry.get("codeInsee") or entry.get("insee") or "")
        nom = norm_text(entry.get("nom") or entry.get("name") or "")
        if poi_id:
            ids.add(poi_id)
        if nom and insee:
            commune_names.add((insee, nom))
        elif nom:
            names_only.add(nom)

    return ids, commune_names, names_only


def is_relevant_tourism_poi(
    category_raw: str,
    name_raw: str,
    excluded_families_re: re.Pattern[str],
) -> bool:
    cat = norm_text(category_raw)
    name = norm_text(name_raw)
    combined = f"{cat} {name}".strip()
    if not combined:
        return False
    if EXCLUDE_RE.search(combined) or excluded_families_re.search(combined):
        return False
    return bool(INCLUDE_RE.search(combined))


def _format_fr_phone(digits: str) -> str | None:
    if digits.startswith("+330"):
        digits = "0" + digits[4:]
    elif digits.startswith("+33"):
        digits = "0" + digits[3:]
    elif digits.startswith("00330"):
        digits = "0" + digits[5:]
    elif digits.startswith("0033"):
        digits = "0" + digits[4:]
    if re.fullmatch(r"0[1-9]\d{8}", digits):
        return " ".join(digits[i : i + 2] for i in range(0, 10, 2))
    return None


def normalize_phone(raw: object) -> str | None:
    if raw is None:
        return None
    text = raw if isinstance(raw, str) else json.dumps(raw, ensure_ascii=False)
    text = html.unescape(text)
    if not text:
        return None

    for m in TEL_SCHEME_RE.finditer(text):
        digits = re.sub(r"[^\d+]", "", m.group(1))
        formatted = _format_fr_phone(digits)
        if formatted:
            return formatted

    for m in PHONE_CANDIDATE_RE.finditer(text):
        digits = re.sub(r"[^\d+]", "", m.group(0))
        formatted = _format_fr_phone(digits)
        if formatted:
            return formatted

    for chunk in re.split(r"[|;\n\r]+", text):
        cleaned = re.sub(r"[^\d+]", " ", chunk)
        for token in cleaned.split():
            formatted = _format_fr_phone(token)
            if formatted:
                return formatted

    return None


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
    except Exception as exc:
        print(f"[Tourisme DT] Avertissement résolution région ({dept_code}) : {exc}")
        return None


def pick_datatourisme_resources(region_code: str | None) -> list[tuple[int, str, str]]:
    meta = json.loads(http_get_bytes(DATAGOUV_DATASET_API, timeout=30).decode("utf-8"))
    resources = meta.get("resources") if isinstance(meta, dict) else []
    if not isinstance(resources, list):
        return []

    scored: list[tuple[int, str, str]] = []
    reg_slug = f"reg-{region_code.lower()}" if region_code else ""

    for res in resources:
        if not isinstance(res, dict):
            continue
        fmt = clean_text(res.get("format")).lower()
        url = clean_text(res.get("url"))
        title = clean_text(res.get("title")).lower()
        if not url:
            continue
        haystack = f"{url.lower()} {title}"
        if fmt not in {"csv", "zip", "gz", "csv.gz"} and not any(
            ext in haystack for ext in (".csv", ".zip", ".gz")
        ):
            continue

        rid = clean_text(res.get("id") or title or url)
        score = 10 if "csv" in fmt or ".csv" in haystack else 5

        if reg_slug and (
            reg_slug in haystack.replace("_", "-")
            or (region_code and region_code in haystack)
        ):
            score += 100
        elif "reg-" not in haystack:
            score += 20

        scored.append((score, rid, url))

    scored.sort(key=lambda x: x[0], reverse=True)
    return scored


def download_cached_export(
    rid: str,
    url: str,
    cache_dir: Path,
    max_age_hours: float,
    force_refresh: bool,
) -> Path:
    safe_name = re.sub(r"[^A-Za-z0-9._-]+", "_", rid)[:80]
    lower_url = url.lower()
    if lower_url.endswith(".zip"):
        ext = ".zip"
    elif lower_url.endswith(".gz") or lower_url.endswith(".csv.gz"):
        ext = ".csv.gz"
    else:
        ext = ".csv"

    target = cache_dir / f"dt-export-{safe_name}{ext}"
    if target.exists() and target.stat().st_size > 0 and not force_refresh:
        age_hours = (time.time() - target.stat().st_mtime) / 3600.0
        if max_age_hours <= 0 or age_hours <= max_age_hours:
            return target

    data = http_get_bytes(url, timeout=180)
    tmp_path = target.with_suffix(target.suffix + ".part")
    tmp_path.write_bytes(data)
    tmp_path.replace(target)
    return target


def iter_csv_stream_rows(stream: io.TextIOBase):
    sample = stream.read(4096)
    stream.seek(0)
    delimiter = ";" if sample.count(";") > sample.count(",") else ","
    reader = csv.DictReader(stream, delimiter=delimiter)
    for row in reader:
        if isinstance(row, dict):
            yield {clean_text(k).lower(): v for k, v in row.items() if k}


def iter_csv_rows(export_path: Path):
    suffix = export_path.suffix.lower()
    if suffix == ".zip":
        with zipfile.ZipFile(export_path, "r") as zf:
            csv_names = [n for n in zf.namelist() if n.lower().endswith(".csv")]
            for name in csv_names:
                with zf.open(name, "r") as raw_bin:
                    text_stream = io.TextIOWrapper(
                        raw_bin, encoding="utf-8-sig", errors="replace"
                    )
                    yield from iter_csv_stream_rows(text_stream)
    elif suffix == ".gz":
        with gzip.open(export_path, "rt", encoding="utf-8-sig", errors="replace") as gf:
            yield from iter_csv_stream_rows(gf)
    else:
        with export_path.open("r", encoding="utf-8-sig", errors="replace") as f:
            yield from iter_csv_stream_rows(f)


def parse_cp_and_city(row: dict[str, str]) -> tuple[str | None, str | None]:
    postal_raw = first_value(row, ("postalcode", "code_postal", "cp"))
    postal_match = CP_RE.search(postal_raw) if postal_raw else None
    postal = postal_match.group(1) if postal_match else (postal_raw or None)
    city = first_value(row, ("city", "commune", "nom_commune")) or None

    combo = first_value(row, ("code_postal_et_commune",))
    if combo:
        m = CP_RE.search(combo)
        if m:
            postal = postal or m.group(1)
            rest = clean_text(combo[m.end() :])
            if rest and not city:
                city = rest
        elif not city:
            city = combo

    return postal, city


def matches_department(
    row: dict[str, str], insee: str | None, postal: str | None, dept_code: str
) -> bool:
    dept_field = first_value(row, ("departement", "code_departement", "dept"))

    if insee:
        return insee.startswith(dept_code)
    if dept_field:
        return dept_field == dept_code
    if postal:
        return postal.startswith(dept_code)
    return False


def extract_contacts(row: dict[str, str]) -> tuple[str | None, str | None, str | None]:
    phone = None
    email = None
    site = None

    priority_phone_keys = [
        k for k in row if any(t in k for t in PHONE_HEADER_TOKENS)
    ]
    web_keys = [
        k
        for k in row
        if any(t in k for t in ("mail", "web", "url", "site", "reservation"))
        and k not in priority_phone_keys
    ]
    desc_keys = [
        k
        for k in row
        if "description" in k
        and k not in priority_phone_keys
        and k not in web_keys
    ]
    other_keys = [
        k for k in row if k not in priority_phone_keys + web_keys + desc_keys
    ]

    for key in priority_phone_keys + web_keys + desc_keys + other_keys:
        val = clean_text(row.get(key))
        if not val:
            continue
        if not phone:
            phone = normalize_phone(val)
        if not email:
            m_mail = EMAIL_RE.search(html.unescape(val))
            if m_mail:
                email = m_mail.group(0).lower()
        if not site:
            for m_url in URL_RE.finditer(html.unescape(val)):
                candidate = m_url.group(0).rstrip(").]>")
                low = candidate.lower()
                if "mailto:" in low or any(
                    host in low
                    for host in (
                        "facebook.com",
                        "instagram.com",
                        "twitter.com",
                        "x.com",
                        "datatourisme.fr/ontology/",
                        "data.datatourisme.fr",
                    )
                ):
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


def make_dedupe_key(item: dict) -> str:
    raw_id = clean_text(item.get("id") or "")
    if raw_id:
        return f"id:{norm_text(raw_id)}"
    return (
        f"poi:{clean_text(item.get('codeInsee') or '')}|"
        f"{norm_text(item.get('nom') or '')}|"
        f"{norm_text(item.get('commune') or '')}"
    )


def merge_poi(existing: dict, incoming: dict) -> dict:
    merged = dict(existing)
    for field in (
        "description",
        "adresse",
        "codePostal",
        "commune",
        "codeInsee",
        "telephone",
        "email",
        "siteWeb",
        "reservationUrl",
        "accessibilite",
        "horairesTexte",
        "periodeOuverture",
        "dateMiseAJourSource",
    ):
        if not merged.get(field) and incoming.get(field):
            merged[field] = incoming[field]
    if merged.get("latitude") is None and incoming.get("latitude") is not None:
        merged["latitude"] = incoming["latitude"]
    if merged.get("longitude") is None and incoming.get("longitude") is not None:
        merged["longitude"] = incoming["longitude"]
    return merged


def main() -> int:
    dept_code = clean_text(
        sys.argv[1] if len(sys.argv) > 1 else os.environ.get("TERRITOIRE_DEPT", "")
    )
    if not dept_code:
        print("[Tourisme DT] Département manquant (arg ou TERRITOIRE_DEPT).", file=sys.stderr)
        return 1

    cache_dir = Path(
        os.environ.get("TERRITOIRE_CACHE_DIR") or Path.cwd() / ".cache" / "territoire"
    )
    cache_dir.mkdir(parents=True, exist_ok=True)
    out_path = cache_dir / f"tourisme-{dept_code.lower()}-raw.json"

    dt_cache_max_age_hours = env_float("TERRITOIRE_DT_CACHE_MAX_AGE_HOURS", 168.0)
    force_refresh = env_bool("TERRITOIRE_FORCE_REFRESH", False) or env_bool(
        "CLEAR_CACHE", False
    )
    max_age_days = env_float("TERRITOIRE_TOURISME_MAX_AGE_DAYS", 0.0)
    excluded_families_re = compile_excluded_families_re()
    excluded_ids, excluded_commune_names, excluded_names = load_external_exclusions()

    try:
        region_code = resolve_region_code(dept_code)
        candidates = pick_datatourisme_resources(region_code)
        if not candidates:
            print(f"[Tourisme DT] Aucune ressource CSV/ZIP trouvée pour dept={dept_code}.")
            return 0

        items_by_key: dict[str, dict] = {}
        used_urls: list[str] = []
        logged_phone_cols = False
        scanned_rows = 0
        filtered_out = 0

        for _, rid, url in candidates[:5]:
            try:
                export_path = download_cached_export(
                    rid,
                    url,
                    cache_dir,
                    max_age_hours=dt_cache_max_age_hours,
                    force_refresh=force_refresh,
                )
                before_count = len(items_by_key)
                for row in iter_csv_rows(export_path):
                    if not logged_phone_cols:
                        detected_cols = [
                            k for k in row if any(t in k for t in PHONE_HEADER_TOKENS)
                        ]
                        print(
                            f"[Tourisme DT] Colonnes téléphone/contact détectées : {detected_cols}"
                        )
                        logged_phone_cols = True

                    scanned_rows += 1
                    insee = extract_insee(row)
                    postal, city = parse_cp_and_city(row)
                    if not matches_department(row, insee, postal, dept_code):
                        continue

                    if is_row_marked_closed(row):
                        filtered_out += 1
                        continue

                    nom = first_value(
                        row, ("nom_du_poi", "label", "nom", "name", "titre", "nom_poi")
                    )
                    if not nom:
                        continue

                    poi_id_raw = first_value(
                        row, ("uri_id_du_poi", "id", "uri", "identifiant")
                    )
                    norm_nom = norm_text(nom)
                    if (
                        (poi_id_raw and norm_text(poi_id_raw) in excluded_ids)
                        or (insee and (insee, norm_nom) in excluded_commune_names)
                        or (norm_nom in excluded_names)
                    ):
                        filtered_out += 1
                        continue

                    cat_raw = first_value(
                        row, ("categories_de_poi", "type", "categorie", "categories")
                    )
                    if not is_relevant_tourism_poi(cat_raw, nom, excluded_families_re):
                        filtered_out += 1
                        continue

                    date_maj = first_value(
                        row,
                        (
                            "date_de_mise_a_jour",
                            "last_update",
                            "updated_at",
                            "date_mise_a_jour",
                        ),
                    )
                    if is_stale_source_date(date_maj, max_age_days):
                        filtered_out += 1
                        continue

                    phone, email, site = extract_contacts(row)
                    lat = parse_float(first_value(row, ("latitude", "lat", "y")))
                    lon = parse_float(first_value(row, ("longitude", "lon", "lng", "x")))
                    horaires_txt = first_value(
                        row, ("ouverture", "horaires", "opening_hours", "periodes_d_ouverture")
                    )
                    description = first_value(
                        row, ("description", "descriptif", "resume", "chapo")
                    )
                    accessibilite = first_value(
                        row, ("tourisme_adapte", "accessibilite", "handicap")
                    )
                    reservation_url = first_value(
                        row, ("reservation", "url_reservation", "booking_url")
                    )

                    poi = {
                        "id": poi_id_raw or None,
                        "nom": nom,
                        "type": cat_raw,
                        "description": description or None,
                        "adresse": first_value(
                            row, ("adresse_postale", "street", "adresse")
                        ),
                        "codePostal": postal,
                        "commune": city,
                        "codeInsee": insee,
                        "latitude": lat,
                        "longitude": lon,
                        "telephone": phone,
                        "email": email,
                        "siteWeb": site,
                        "reservationUrl": reservation_url or None,
                        "accessibilite": accessibilite or None,
                        "horairesTexte": horaires_txt or None,
                        "periodeOuverture": horaires_txt or None,
                        "dateMiseAJourSource": date_maj or None,
                        "sourceUrl": url,
                    }

                    key = make_dedupe_key(poi)
                    if key in items_by_key:
                        items_by_key[key] = merge_poi(items_by_key[key], poi)
                    else:
                        items_by_key[key] = poi

                if len(items_by_key) > before_count:
                    used_urls.append(url)
            except Exception as exc:
                print(f"[Tourisme DT] Ressource ignorée ({url}) : {exc}")
                continue

        items = list(items_by_key.values())

        with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=cache_dir, delete=False) as tf:
            json.dump(items, tf, ensure_ascii=False)
            tmp_out = Path(tf.name)
        tmp_out.replace(out_path)

        with_phone = sum(1 for x in items if x.get("telephone"))
        print(
            f"[Tourisme DT] dept={dept_code} (reg={region_code or '?'}, sources={len(used_urls)}, "
            f"lignes={scanned_rows}, exclus={filtered_out}) : "
            f"{len(items)} POI retenus, {with_phone} avec téléphone -> {out_path}"
        )
        return 0
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
        print(f"[Tourisme DT] Échec pré-collecte dept={dept_code} : {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
