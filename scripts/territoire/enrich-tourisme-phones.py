#!/usr/bin/env python3
"""Complète `telephone` sur les fiches Tourisme APRÈS la collecte (nombre et ordre inchangés).

Sources : 1) API DATAtourisme v1 (jointure par UUID, sinon nom identique à <= 150 m)
          2) OpenStreetMap (<= 75 m + nom concordant + objet touristique + numéro unique)
Usage : python3 scripts/territoire/enrich-tourisme-phones.py 80
"""
from __future__ import annotations

import datetime as dt
import json
import math
import os
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

UA = "ToutPres-Territoire/1.0 (contact@sanaterrastudio.org)"
TODAY = dt.date.today().isoformat()
CACHE = Path(os.environ.get("TERRITOIRE_CACHE_DIR") or ".cache/territoire")
TTL = float(os.environ.get("TERRITOIRE_PHONES_CACHE_HOURS", "144")) * 3600
API = "https://api.datatourisme.fr/v1/catalog"
UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
BAD_SITE_RE = re.compile(
    r"^https?://(?:[\w-]+\.)?(?:schema\.org|purl\.org|w3\.org|xmlns\.com)(?:[/#?]|$)"
    r"|^https?://(?:data\.|www\.)?datatourisme(?:\.gouv)?\.fr/",
    re.I,
)
PHONE_RE = re.compile(r"(?<!\d)(?:(?:\+|00)\s*33\s*(?:\(0\))?|0)\s*[1-9](?:[\s.\-]*\d{2}){4}(?!\d)")
STOP = set(
    "le la les l de du des d a au aux en et sur sous sarl sas eurl hotel camping gite gites "
    "chambre chambres hote hotes auberge restaurant office tourisme maison meuble residence".split()
)


def resolve_data_root() -> Path:
    explicit = os.environ.get("TERRITOIRE_DATA_DIR") or os.environ.get("TERRITOIRE_SNAPSHOT_ROOT")
    if explicit:
        return Path(explicit)
    for candidate in ("public/data", "Public/data"):
        p = Path(candidate)
        if p.is_dir():
            return p
    return Path("public/data")


def phone_fr(raw: object) -> str | None:
    m = PHONE_RE.search(str(raw or ""))
    if not m:
        return None
    d = re.sub(r"\D", "", m.group(0).replace("(0)", ""))
    if d.startswith("0033"):
        d = d[4:]
    elif d.startswith("33"):
        d = d[2:]
    d = d if d.startswith("0") and len(d) == 10 else "0" + d
    return " ".join(d[i : i + 2] for i in range(0, 10, 2)) if len(d) == 10 else None


def words(name: object) -> frozenset[str]:
    s = unicodedata.normalize("NFD", str(name or "").lower())
    s = "".join(c for c in s if not unicodedata.combining(c))
    return frozenset(w for w in re.findall(r"[a-z0-9]+", s) if w not in STOP)


def same_name(a: object, b: object, strict: bool) -> bool:
    x, y = words(a), words(b)
    if not x or not y:
        return False
    return x == y if strict else len(x & y) / len(x | y) >= 0.75


def meters(a, b, c, d) -> float:
    try:
        a, b, c, d = map(lambda v: math.radians(float(v)), (a, b, c, d))
    except (TypeError, ValueError):
        return math.inf
    h = math.sin((c - a) / 2) ** 2 + math.cos(a) * math.cos(c) * math.sin((d - b) / 2) ** 2
    return 12742000 * math.asin(math.sqrt(h))


def http_json(url: str, headers=None, data=None, tries=4):
    for n in range(tries):
        try:
            req = urllib.request.Request(url, data=data, headers={"User-Agent": UA, **(headers or {})})
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code not in (429, 500, 502, 503, 504) or n == tries - 1:
                raise
            retry = e.headers.get("Retry-After", "")
            time.sleep(min(int(retry) if retry.isdigit() else 30 * (n + 1), 600))
        except (urllib.error.URLError, TimeoutError):
            if n == tries - 1:
                raise
            time.sleep(10 * (n + 1))


def cached(name: str, loader) -> list[dict]:
    path = CACHE / name
    if path.exists():
        try:
            payload = json.loads(path.read_text("utf-8"))
            items = payload.get("items") or []
            if time.time() - float(payload.get("at") or 0) < TTL:
                return items
        except Exception:
            items = []
    else:
        items = []

    try:
        fresh = loader()
        if not fresh:
            raise ValueError("réponse vide")
        save(path, {"at": time.time(), "items": fresh}, indent=None)
        return fresh
    except Exception as e:
        print(f"::warning::{name} indisponible ({e})")
        if items:
            print(f"[Cache repli] Réutilisation de {path} ({len(items)} entrées)")
        return items


def save(path: Path, data, indent=2) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=indent) + "\n", "utf-8")
    tmp.replace(path)


def walk(node):
    if isinstance(node, dict):
        for k, v in node.items():
            yield k, v
            yield from walk(v)
    elif isinstance(node, list):
        for v in node:
            yield from walk(v)


def extract_geo(node) -> tuple[object, object]:
    if isinstance(node, dict):
        geo = node.get("geo")
        if isinstance(geo, list) and geo:
            geo = geo[0]
        if isinstance(geo, dict):
            lat = geo.get("lat") if geo.get("lat") is not None else geo.get("latitude")
            lon = geo.get("lon") if geo.get("lon") is not None else geo.get("longitude")
            if lat is not None and lon is not None:
                return lat, lon
        for v in node.values():
            lat, lon = extract_geo(v)
            if lat is not None and lon is not None:
                return lat, lon
    elif isinstance(node, list):
        for v in node:
            lat, lon = extract_geo(v)
            if lat is not None and lon is not None:
                return lat, lon
    return None, None


def first_phone(node) -> str | None:
    for k, v in walk(node):
        if k.split(":")[-1].split("/")[-1] == "telephone":
            for raw in v if isinstance(v, list) else [v]:
                if p := phone_fr(raw.get("@value") if isinstance(raw, dict) else raw):
                    return p
    return None


def load_datatourisme(dept: str) -> list[dict]:
    key = (os.environ.get("DATATOURISME_API_KEY") or "").strip()
    if not key:
        raise RuntimeError("DATATOURISME_API_KEY absente")
    url = API + "?" + urllib.parse.urlencode({
        "page_size": 100,
        "lang": "fr",
        "fields": "uuid,uri,label,isLocatedAt.geo,hasContact,hasCommunicationContact,hasBookingContact",
        "filters": f"isLocatedAt.address.hasAddressCity.isPartOfDepartment.insee[eq]={dept}",
    })
    out = []
    while url:
        page = http_json(url, {"X-API-Key": key})
        for o in page.get("objects") or []:
            tel = next(
                (p for f in ("hasContact", "hasCommunicationContact", "hasBookingContact")
                 if (p := first_phone(o.get(f)))),
                None,
            )
            lat, lon = extract_geo(o.get("isLocatedAt"))
            label = o.get("label")
            if isinstance(label, dict):
                label = next(iter(label.values()), "")
            if isinstance(label, list):
                label = label[0] if label else ""
            if tel and o.get("uuid"):
                out.append({
                    "id": o["uuid"].lower(),
                    "uri": o.get("uri"),
                    "nom": label,
                    "tel": tel,
                    "lat": lat,
                    "lon": lon,
                })
        nxt = (page.get("meta") or {}).get("next")
        url = None
        if nxt:
            u = urllib.parse.urlsplit(urllib.parse.urljoin(API, nxt))
            q = [(k, v) for k, v in urllib.parse.parse_qsl(u.query) if k != "api_key"]
            url = urllib.parse.urlunsplit(("https", u.netloc, u.path, urllib.parse.urlencode(q), ""))
            time.sleep(3.7)
    print(f"[API DATAtourisme] {len(out)} POI avec téléphone (dept {dept})")
    return out


def load_osm(dept: str) -> list[dict]:
    q = f'[out:json][timeout:90];area["boundary"="administrative"]["admin_level"="6"]["ref:INSEE"="{dept}"]->.d;('
    for tel in ("phone", "contact:phone"):
        for kind in ('["tourism"]', '["historic"]', '["leisure"]', '["amenity"~"^(restaurant|arts_centre)$"]'):
            q += f'nwr["{tel}"]{kind}(area.d);'
    q += ");out center tags;"
    res = http_json("https://overpass-api.de/api/interpreter", data=urllib.parse.urlencode({"data": q}).encode())
    out = []
    for el in res.get("elements") or []:
        t = el.get("tags") or {}
        tel = phone_fr(t.get("phone") or t.get("contact:phone"))
        if tel and t.get("name"):
            c = el.get("center") or el
            out.append({
                "id": f"{el['type']}/{el['id']}",
                "nom": t["name"],
                "tel": tel,
                "lat": c.get("lat"),
                "lon": c.get("lon"),
            })
    print(f"[OSM Tourisme] {len(out)} POI avec téléphone (dept {dept})")
    return out


def find(srv: dict, dt_items: list, dt_by_id: dict, osm_items: list):
    def trace(kind, ident, url, conf, how):
        return {
            "type": kind,
            "id": ident,
            "url": url,
            "champ": "telephone",
            "confiance": conf,
            "methode": how,
            "dateConsultation": TODAY,
        }

    for s in [srv.get("source") or {}, *(srv.get("sources") or [])]:
        if isinstance(s, dict) and s.get("type") == "datatourisme" and (m := UUID_RE.search(str(s.get("id") or ""))):
            if hit := dt_by_id.get(m.group(0).lower()):
                return hit["tel"], trace("datatourisme-api", hit["id"], hit["uri"], "elevee", "uuid")

    for items, kind, radius, strict in (
        (dt_items, "datatourisme-api", 150, True),
        (osm_items, "openstreetmap", 75, False),
    ):
        hits = [
            h for h in items
            if meters(srv.get("latitude"), srv.get("longitude"), h["lat"], h["lon"]) <= radius
            and same_name(srv.get("nom"), h["nom"], strict)
        ]
        if len({h["tel"] for h in hits}) == 1:
            h = hits[0]
            url = h.get("uri") or f"https://www.openstreetmap.org/{h['id']}"
            return h["tel"], trace(kind, h["id"], url, "moyenne", f"nom+distance<={radius}m")
    return None


def main() -> int:
    dept = (sys.argv[1] if len(sys.argv) > 1 else os.environ.get("TERRITOIRE_DEPT", "80")).strip().upper()
    folder = resolve_data_root() / f"dept-{dept.lower()}" / "communes"
    if not folder.is_dir():
        print(f"Dossier introuvable : {folder}", file=sys.stderr)
        return 1
    dt_items = cached(f"phones-dt-{dept}.json", lambda: load_datatourisme(dept))
    osm_items = cached(f"phones-osm-{dept}.json", lambda: load_osm(dept))
    dt_by_id = {h["id"]: h for h in dt_items}
    added = cleaned = missing = 0
    for path in sorted(folder.glob("*.json")):
        data = json.loads(path.read_text("utf-8"))
        dirty = False
        for srv in data.get("services") or []:
            if not isinstance(srv, dict) or srv.get("collecteur") != "tourisme":
                continue
            site = str(srv.get("siteWeb") or "").strip()
            if site and BAD_SITE_RE.match(site):
                srv["siteWeb"] = None
                dirty = True
                cleaned += 1
            if str(srv.get("telephone") or "").strip():
                continue
            if found := find(srv, dt_items, dt_by_id, osm_items):
                srv["telephone"] = found[0]
                srv["sources"] = [*(srv.get("sources") or []), found[1]]
                dirty = True
                added += 1
            else:
                missing += 1
        if dirty:
            save(path, data)
    print(f"[Téléphones] dept={dept} : +{added} ajoutés, {missing} toujours sans numéro, {cleaned} faux siteWeb vidés")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
