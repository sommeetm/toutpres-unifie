#!/usr/bin/env python3
"""Pré-extraction des bureaux de poste et agences postales (laposte-poincont2 + laposte-ouvertur) par département."""

from datetime import date, datetime
import json
import os
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request

CACHE_DIR = os.path.join(os.getcwd(), ".cache", "territoire")
USER_AGENT = "ToutPresTerritoire/1.7 (+https://github.com/sommeetm)"
DATASET_LINES_URL = "https://data.laposte.fr/data-fair/api/v1/datasets/laposte-poincont2/lines"
OUVERTUR_LINES_URL = "https://data.laposte.fr/data-fair/api/v1/datasets/laposte-ouvertur/lines"

JOURS_FR = [
    "Lundi",
    "Mardi",
    "Mercredi",
    "Jeudi",
    "Vendredi",
    "Samedi",
    "Dimanche",
]


def resolve_dept_code() -> str:
    if len(sys.argv) > 1 and str(sys.argv[1]).strip():
        return str(sys.argv[1]).strip()
    env_dept = str(os.environ.get("TERRITOIRE_DEPT") or "").strip()
    return env_dept or "80"


def log(msg: str) -> None:
    print(msg, flush=True)


def fetch_json(url: str, timeout: int = 30, max_retries: int = 3):
    last_exc = None
    for attempt in range(max_retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            last_exc = exc
            if exc.code == 400:
                raise
            if exc.code == 429 or exc.code >= 500:
                time.sleep(2 * (2 ** attempt))
                continue
            raise
        except Exception as exc:
            last_exc = exc
            time.sleep(1.5 * (attempt + 1))
    raise last_exc


def normalize_str(val: str) -> str:
    s = unicodedata.normalize("NFD", str(val or ""))
    s = "".join(c for c in s if unicodedata.category(c) != "Mn")
    return " ".join(s.lower().split())


def pick_first(row: dict, candidates: list[str]) -> str:
    for key in candidates:
        if key in row and row[key] not in (None, ""):
            return str(row[key]).strip()
    return ""


def parse_float(val) -> float | None:
    if val in (None, ""):
        return None
    try:
        return float(str(val).replace(",", "."))
    except (ValueError, TypeError):
        return None


def is_dept(row: dict, dept_code: str) -> bool:
    insee = pick_first(row, ["code_insee", "_reverse_geoloc-commune.insee_com"])
    if insee.startswith(dept_code):
        return True
    cp = pick_first(row, ["code_postal"])
    if cp.startswith(dept_code):
        return True
    dep = pick_first(row, ["_reverse_geoloc-departement.insee_dep"])
    return dep == dept_code


def is_relais_point(raw_type: str, nom: str) -> bool:
    blob_type = normalize_str(raw_type)
    blob_nom = normalize_str(nom)
    if "relais" in blob_type or "relais" in blob_nom:
        return True
    if re.search(r"\brp\b", blob_type) or re.search(r"\brp\b", blob_nom):
        return True
    return False


def map_point_type(raw_type: str, nom: str) -> str | None:
    if is_relais_point(raw_type, nom):
        return None

    blob = normalize_str(f"{raw_type} {nom}")
    if (
        "agence postale" in blob
        or "agence communale" in blob
        or bool(re.search(r"\b(apc|ap)\b", blob))
    ):
        return "agence_postale_communale"

    return "bureau_de_poste"


def format_commune_display(commune_raw: str, commune_geoloc: str) -> str:
    if commune_geoloc:
        return commune_geoloc.strip()
    words = [w for w in str(commune_raw or "").strip().split() if w]
    particles = {"en", "sur", "les", "la", "le", "l'", "d'", "du", "des", "de", "aux", "au"}
    out = []
    for idx, w in enumerate(words):
        lw = w.lower()
        if idx > 0 and lw in particles:
            out.append(lw)
        else:
            out.append(lw.capitalize())
    return " ".join(out)


def format_nom_affiche(nom_brut: str, point_type: str, insee: str, commune_clean: str) -> str:
    norm_nom = normalize_str(nom_brut)
    if point_type == "agence_postale_communale":
        if re.search(r"\b(apc|ap)$", norm_nom):
            return f"La Poste Agence Communale - {commune_clean}".strip(" -")
        if "agence postale" in norm_nom or "agence communale" in norm_nom:
            return nom_brut
        return f"La Poste Agence Communale - {commune_clean or nom_brut}".strip(" -")

    if nom_brut:
        return nom_brut
    return f"La Poste - {commune_clean or insee}".strip(" -")


def format_adresse(voie: str, cp: str, commune_clean: str) -> str:
    voie_clean = " ".join(str(voie or "").split()).strip(" ,")
    cp_clean = " ".join(str(cp or "").split()).strip()
    commune_str = " ".join(str(commune_clean or "").split()).strip()

    cp_commune = " ".join(part for part in (cp_clean, commune_str) if part).strip()
    if not voie_clean:
        return cp_commune
    if not cp_commune:
        return voie_clean

    norm_voie = normalize_str(voie_clean)
    has_cp = cp_clean and cp_clean in voie_clean
    has_commune = commune_str and normalize_str(commune_str) in norm_voie

    if has_cp and has_commune:
        return voie_clean
    if has_commune and not has_cp and cp_clean:
        return voie_clean.replace(commune_str, cp_commune, 1)
    return f"{voie_clean}, {cp_commune}"


def format_plage_fr(raw_plage: str) -> str | None:
    txt = str(raw_plage or "").strip()
    if not txt or "ferme" in normalize_str(txt):
        return None
    m = re.match(r"^(\d{1,2})[:hH](\d{2})\s*[-–]\s*(\d{1,2})[:hH](\d{2})$", txt)
    if not m:
        return None
    h1, m1, h2, m2 = m.groups()
    return f"{int(h1):02d}h{m1} - {int(h2):02d}h{m2}"


def extract_plages_ligne(row: dict) -> list[str]:
    plages = []
    for key in ("plage_horaire_1", "plage_horaire_2", "plage_horaire_3"):
        val = format_plage_fr(row.get(key))
        if val and val not in plages:
            plages.append(val)
    return plages


def fetch_horaires_by_identifiant(identifiants: list[str]) -> dict[str, dict]:
    unique_ids = sorted({i.strip() for i in identifiants if i and i.strip()})
    if not unique_ids:
        return {}

    records_by_id: dict[str, list[dict]] = {i: [] for i in unique_ids}
    batch_size = 25

    for start in range(0, len(unique_ids), batch_size):
        batch = unique_ids[start : start + batch_size]
        qs = " OR ".join(f'identifiant:"{pid}"' for pid in batch)
        next_url = f"{OUVERTUR_LINES_URL}?" + urllib.parse.urlencode({
            "size": 1000,
            "qs": qs,
        })

        while next_url:
            try:
                data = fetch_json(next_url, timeout=30)
            except urllib.error.HTTPError as exc:
                if exc.code == 400:
                    break
                raise
            except Exception as exc:
                log(f"[La Poste Horaires] Avertissement lot {start // batch_size + 1} : {exc}")
                break

            results = data.get("results") if isinstance(data, dict) else None
            if not isinstance(results, list) or not results:
                break

            for row in results:
                if not isinstance(row, dict):
                    continue
                pid = str(row.get("identifiant") or "").strip()
                if pid in records_by_id:
                    records_by_id[pid].append(row)

            next_url = data.get("next") if isinstance(data, dict) else None
            if next_url:
                time.sleep(0.1)

    today_iso = date.today().isoformat()
    formatted_by_id: dict[str, dict] = {}

    for pid, rows in records_by_id.items():
        if not rows:
            continue

        by_date: dict[str, list[str]] = {}
        for row in rows:
            d_str = str(row.get("date_calendrier") or "").strip()[:10]
            if not re.match(r"^\d{4}-\d{2}-\d{2}$", d_str):
                continue
            by_date[d_str] = extract_plages_ligne(row)

        if not by_date:
            continue

        all_dates = sorted(by_date.keys())
        future_dates = [d for d in all_dates if d >= today_iso] or all_dates

        ref_dates = future_dates[:7]
        ref_by_weekday: dict[int, str] = {}
        for d_str in ref_dates:
            dt = datetime.strptime(d_str, "%Y-%m-%d").date()
            wd = dt.weekday()
            if wd not in ref_by_weekday:
                plages = by_date[d_str]
                ref_by_weekday[wd] = " / ".join(plages) if plages else ""

        freq_by_weekday: dict[int, dict[str, int]] = {i: {} for i in range(7)}
        for d_str in future_dates:
            dt = datetime.strptime(d_str, "%Y-%m-%d").date()
            wd = dt.weekday()
            sig = " / ".join(by_date[d_str])
            freq_by_weekday[wd][sig] = freq_by_weekday[wd].get(sig, 0) + 1

        usual_by_weekday: dict[int, str] = {}
        for wd in range(7):
            if freq_by_weekday[wd]:
                usual_by_weekday[wd] = max(
                    freq_by_weekday[wd].items(), key=lambda kv: kv[1]
                )[0]

        exceptions_ferme: list[str] = []
        for d_str in future_dates:
            dt = datetime.strptime(d_str, "%Y-%m-%d").date()
            wd = dt.weekday()
            sig = " / ".join(by_date[d_str])
            usual_sig = usual_by_weekday.get(wd, "")
            if usual_sig and not sig:
                exceptions_ferme.append(
                    f"{JOURS_FR[wd].lower()} {dt.strftime('%d/%m/%Y')}"
                )

        lignes_horaires: list[str] = []
        for wd in range(7):
            plage_str = ref_by_weekday.get(wd)
            if plage_str is None:
                plage_str = usual_by_weekday.get(wd, "")
            if plage_str:
                lignes_horaires.append(f"{JOURS_FR[wd]} : {plage_str}")

        if exceptions_ferme:
            apercu_exc = ", ".join(exceptions_ferme[:3])
            if len(exceptions_ferme) > 3:
                apercu_exc += f" (+{len(exceptions_ferme) - 3})"
            lignes_horaires.append(f"Fermeture exceptionnelle : {apercu_exc}")

        formatted_by_id[pid] = {
            "horaires": lignes_horaires,
            "horairesMeta": {
                "source": "laposte-ouvertur",
                "dateMiseAJour": today_iso,
                "periodeDebut": all_dates[0],
                "periodeFin": all_dates[-1],
                "fermeturesExceptionnelles": exceptions_ferme,
            },
        }

    log(
        f"[La Poste Horaires] Calendriers récupérés pour {len(formatted_by_id)}/{len(unique_ids)} points."
    )
    return formatted_by_id


def normalize_row(row: dict) -> dict | None:
    nom_brut = pick_first(row, ["libelle_du_site"])
    raw_type = pick_first(row, ["caracteristique_du_site"])
    insee = pick_first(row, ["code_insee", "_reverse_geoloc-commune.insee_com"])
    cp = pick_first(row, ["code_postal"])
    commune_raw = pick_first(row, ["localite"])
    commune_geoloc = pick_first(row, ["_reverse_geoloc-commune.nom_com"])
    commune_clean = format_commune_display(commune_raw, commune_geoloc)
    voie = pick_first(row, ["adresse"])

    identifiant = pick_first(row, ["identifiant_a", "_id"])
    if not nom_brut and not identifiant:
        return None

    point_type = map_point_type(raw_type, nom_brut)
    if point_type not in ("bureau_de_poste", "agence_postale_communale"):
        return None

    nom_affiche = format_nom_affiche(nom_brut, point_type, insee, commune_clean)
    adresse = format_adresse(voie, cp, commune_clean)

    lat = parse_float(row.get("latitude"))
    lon = parse_float(row.get("longitude"))
    if (lat is None or lon is None) and isinstance(row.get("_geopoint"), dict):
        lat = lat if lat is not None else parse_float(row["_geopoint"].get("lat"))
        lon = lon if lon is not None else parse_float(row["_geopoint"].get("lon"))

    tel = pick_first(row, ["numero_de_telephone"]) or None

    return {
        "siret": "",
        "laposte_id": identifiant,
        "type_point": point_type,
        "type_origine": raw_type or None,
        "nom": nom_affiche,
        "code_insee": insee,
        "code_postal": cp,
        "adresse": adresse,
        "latitude": lat,
        "longitude": lon,
        "telephone": tel,
        "horaires": [],
        "horairesMeta": None,
    }


def collect_laposte_dept(dept_code: str) -> list[dict]:
    page = 1
    size = 100
    items: list[dict] = []
    seen_keys: set[str] = set()
    qs_query = f"code_insee:{dept_code}* OR code_postal:{dept_code}*"

    while True:
        params = urllib.parse.urlencode({
            "size": size,
            "page": page,
            "qs": qs_query,
        })
        url = f"{DATASET_LINES_URL}?{params}"
        try:
            data = fetch_json(url, timeout=30)
        except urllib.error.HTTPError as exc:
            if exc.code == 400 and page > 1:
                log(f"[La Poste DataFair] Fin de pagination à la page {page} (400).")
                break
            raise

        results = data.get("results") if isinstance(data, dict) else None
        if not isinstance(results, list) or not results:
            break

        for row in results:
            if not isinstance(row, dict) or not is_dept(row, dept_code):
                continue
            norm = normalize_row(row)
            if not norm:
                continue
            dedupe_key = (
                norm["laposte_id"]
                or f"{normalize_str(norm['nom'])}|{normalize_str(norm['adresse'])}"
            )
            if dedupe_key in seen_keys:
                continue
            seen_keys.add(dedupe_key)
            items.append(norm)

        total = data.get("total")
        if len(results) < size or (isinstance(total, int) and page * size >= total):
            break
        page += 1
        time.sleep(0.15)

    horaires_map = fetch_horaires_by_identifiant([x["laposte_id"] for x in items])
    for item in items:
        h_info = horaires_map.get(item["laposte_id"])
        if h_info:
            item["horaires"] = h_info["horaires"]
            item["horairesMeta"] = h_info["horairesMeta"]

    items.sort(key=lambda x: (x["code_insee"], x["nom"]))
    counts = {
        "bureau_de_poste": sum(1 for x in items if x["type_point"] == "bureau_de_poste"),
        "agence_postale_communale": sum(
            1 for x in items if x["type_point"] == "agence_postale_communale"
        ),
    }
    log(
        f"[La Poste DataFair] Dept {dept_code} : {len(items)} points retenus "
        f"(Bureaux: {counts['bureau_de_poste']}, "
        f"Agences postales: {counts['agence_postale_communale']})."
    )
    return items


def main() -> None:
    dept_code = resolve_dept_code()
    os.makedirs(CACHE_DIR, exist_ok=True)
    out_path = os.path.join(CACHE_DIR, f"laposte-{dept_code.lower()}-raw.json")
    legacy_somme_path = os.path.join(CACHE_DIR, "laposte-somme-raw.json")

    items: list[dict] = []
    try:
        items = collect_laposte_dept(dept_code)
    except Exception as exc:
        log(f"[La Poste DataFair] Erreur extraction : {exc}")

    if not items and os.path.exists(out_path):
        log("[La Poste DataFair] Source indisponible : conservation du cache existant.")
        return

    encoded = json.dumps(
        {"dept": dept_code, "points_poste": items},
        ensure_ascii=False,
        indent=2,
    )
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(encoded)
    log(f"[La Poste DataFair] Écrit {out_path} ({len(items)} points).")

    if dept_code == "80":
        with open(legacy_somme_path, "w", encoding="utf-8") as f:
            f.write(encoded)


if __name__ == "__main__":
    main()
