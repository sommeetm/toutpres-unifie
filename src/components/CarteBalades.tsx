"use client";

import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { LieuOuBalade } from "@/types/balade";

interface CarteBaladesProps {
  items: LieuOuBalade[];
  selectedId?: string | null;
  onSelect?: (id: string) => void;
}

type MapMode = "plan" | "satellite";

const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/$/, "");

function resolveGpxUrl(gpxPath: string): string {
  if (/^https?:\/\//i.test(gpxPath)) return gpxPath;
  if (BASE_PATH && (gpxPath === BASE_PATH || gpxPath.startsWith(`${BASE_PATH}/`))) {
    return gpxPath;
  }
  const clean = gpxPath.startsWith("/") ? gpxPath : `/${gpxPath}`;
  return `${BASE_PATH}${clean}`;
}

function parseGpxPoints(xmlText: string): [number, number][] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, "application/xml");
  const pts = Array.from(doc.querySelectorAll("trkpt, rtept, wpt"));
  const coords: [number, number][] = [];

  for (const pt of pts) {
    const lat = Number.parseFloat(pt.getAttribute("lat") || "");
    const lon = Number.parseFloat(pt.getAttribute("lon") || "");
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      coords.push([lat, lon]);
    }
  }
  return coords;
}

function isArtificialCircle(pts: [number, number][]): boolean {
  if (pts.length < 6) return true;
  if (pts.length > 60) return false;

  const avgLat = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const avgLon = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const cosLat = Math.cos((avgLat * Math.PI) / 180);

  const radii = pts.map(([lat, lon]) =>
    Math.hypot(lat - avgLat, (lon - avgLon) * cosLat)
  );
  const meanR = radii.reduce((s, r) => s + r, 0) / radii.length;
  if (meanR === 0) return true;

  const variance =
    radii.reduce((s, r) => s + Math.pow((r - meanR) / meanR, 2), 0) / radii.length;
  return Math.sqrt(variance) < 0.18;
}

function cleanCommuneName(commune = ""): string {
  return commune.replace(/\s*\(\d{5}\)\s*$/, "").trim();
}

export default function CarteBalades({
  items,
  selectedId,
  onSelect,
}: CarteBaladesProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const planLayerRef = useRef<L.TileLayer | null>(null);
  const satelliteLayerRef = useRef<L.TileLayer | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const villagesLayerRef = useRef<L.LayerGroup | null>(null);
  const routeLayerRef = useRef<L.LayerGroup | null>(null);
  const gpxCacheRef = useRef<Record<string, [number, number][]>>({});

  const [mapMode, setMapMode] = useState<MapMode>("plan");
  const [showVillages, setShowVillages] = useState<boolean>(true);
  const [traceNotice, setTraceNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [49.75, 2.75],
      zoom: 8,
      scrollWheelZoom: false,
    });

    const planLayer = L.tileLayer(
      "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
      {
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
        maxZoom: 18,
      }
    );

    const satelliteLayer = L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      {
        attribution:
          "Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics",
        maxZoom: 18,
      }
    );

    planLayer.addTo(map);

    planLayerRef.current = planLayer;
    satelliteLayerRef.current = satelliteLayer;
    villagesLayerRef.current = L.layerGroup().addTo(map);
    routeLayerRef.current = L.layerGroup().addTo(map);
    markersLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const planLayer = planLayerRef.current;
    const satelliteLayer = satelliteLayerRef.current;
    if (!map || !planLayer || !satelliteLayer) return;

    if (mapMode === "satellite") {
      if (map.hasLayer(planLayer)) map.removeLayer(planLayer);
      if (!map.hasLayer(satelliteLayer)) satelliteLayer.addTo(map);
    } else {
      if (map.hasLayer(satelliteLayer)) map.removeLayer(satelliteLayer);
      if (!map.hasLayer(planLayer)) planLayer.addTo(map);
    }
  }, [mapMode]);

  useEffect(() => {
    const map = mapRef.current;
    const vLayer = villagesLayerRef.current;
    if (!map || !vLayer) return;

    vLayer.clearLayers();
    if (!showVillages) return;

    const byCommune = new Map<
      string,
      { latSum: number; lonSum: number; count: number }
    >();
    for (const it of items) {
      if (typeof it.lat !== "number" || typeof it.lon !== "number") continue;
      const name = cleanCommuneName(it.commune);
      if (!name || name.toLowerCase() === "somme" || name.toLowerCase() === "territoire") {
        continue;
      }
      const entry = byCommune.get(name) || { latSum: 0, lonSum: 0, count: 0 };
      entry.latSum += it.lat;
      entry.lonSum += it.lon;
      entry.count += 1;
      byCommune.set(name, entry);
    }

    const placed: [number, number][] = [];
    const minDegDist = 0.04;

    for (const [name, info] of byCommune.entries()) {
      const lat = info.latSum / info.count;
      const lon = info.lonSum / info.count;

      const tooClose = placed.some(
        ([pLat, pLon]) => Math.hypot(lat - pLat, lon - pLon) < minDegDist
      );
      if (tooClose) continue;
      placed.push([lat, lon]);

      const labelStyle =
        mapMode === "satellite"
          ? "background:rgba(15,23,42,0.78);color:#FFFFFF;border:1px solid rgba(255,255,255,0.32);"
          : "background:rgba(255,255,255,0.92);color:#1B2A3A;border:1px solid rgba(27,42,58,0.18);";

      const icon = L.divIcon({
        className: "",
        iconSize: [0, 0],
        html: `<div style="transform:translate(-50%,-135%);white-space:nowrap;pointer-events:none;font-size:11px;font-weight:700;padding:1px 6px;border-radius:8px;box-shadow:0 1px 3px rgba(0,0,0,0.16);${labelStyle}">${name}</div>`,
      });

      L.marker([lat, lon], { icon, interactive: false, keyboard: false }).addTo(
        vLayer
      );
    }
  }, [items, showVillages, mapMode]);

  useEffect(() => {
    const map = mapRef.current;
    const layer = markersLayerRef.current;
    if (!map || !layer) return;

    layer.clearLayers();

    const validItems = items.filter(
      (it) => typeof it.lat === "number" && typeof it.lon === "number"
    );

    for (const item of validItems) {
      const isSelected = item.id === selectedId;
      const color = item.type === "balade" ? "#0B6B5D" : "#6B4E9B";

      const marker = L.circleMarker([item.lat, item.lon], {
        radius: isSelected ? 10 : 7,
        fillColor: color,
        color: "#FFFFFF",
        weight: 2,
        opacity: 1,
        fillOpacity: 0.92,
      });

      const deptTag = item.departement ? ` (${item.departement})` : "";

      marker.bindPopup(
        `<div style="min-width:170px">
          <div style="font-size:11px;font-weight:700;color:${color};text-transform:uppercase">${item.categorie}</div>
          <div style="font-weight:800;font-size:14px;color:#1B2A3A;margin:2px 0">${item.titre}</div>
          <div style="font-size:12px;color:#566273">${item.commune}${deptTag}${item.distanceKm ? ` • ${item.distanceKm} km` : ""}</div>
        </div>`
      );

      marker.on("click", () => {
        onSelect?.(item.id);
      });

      marker.addTo(layer);
    }

    if (validItems.length > 0 && !selectedId) {
      const bounds = L.latLngBounds(validItems.map((it) => [it.lat, it.lon]));
      map.fitBounds(bounds, { padding: [32, 32], maxZoom: 12 });
    }
  }, [items, selectedId, onSelect]);

  useEffect(() => {
    const map = mapRef.current;
    const routeLayer = routeLayerRef.current;
    if (!map || !routeLayer) return;

    routeLayer.clearLayers();
    setTraceNotice(null);

    if (!selectedId) return;
    const found = items.find((it) => it.id === selectedId);
    if (!found) return;

    let cancelled = false;

    const drawTrace = async () => {
      if (found.type !== "balade") {
        map.setView([found.lat, found.lon], Math.max(map.getZoom(), 13), {
          animate: true,
        });
        return;
      }

      let coords: [number, number][] | null = null;
      const isApprox = Boolean(found.traceApproximatif);

      if (found.gpx) {
        if (gpxCacheRef.current[found.gpx]) {
          coords = gpxCacheRef.current[found.gpx];
        } else {
          try {
            const gpxUrl = resolveGpxUrl(found.gpx);
            const res = await fetch(gpxUrl);
            if (res.ok) {
              const xml = await res.text();
              const parsed = parseGpxPoints(xml);
              if (parsed.length >= 2 && !isArtificialCircle(parsed)) {
                gpxCacheRef.current[found.gpx] = parsed;
                coords = parsed;
              }
            }
          } catch {
            // Pas de tracé exploitable
          }
        }
      }

      if (cancelled) return;

      if (!coords || coords.length < 2) {
        L.circleMarker([found.lat, found.lon], {
          radius: 9,
          fillColor: "#16A34A",
          color: "#FFFFFF",
          weight: 2.5,
          fillOpacity: 1,
        })
          .bindTooltip("Point de départ")
          .addTo(routeLayer);

        setTraceNotice(
          `Point de départ affiché pour « ${found.titre} » (tracé GPX détaillé non disponible).`
        );
        map.setView([found.lat, found.lon], 13, { animate: true });
        return;
      }

      L.polyline(coords, {
        color: "#FFFFFF",
        weight: 7,
        opacity: 0.85,
        dashArray: isApprox ? "8 6" : undefined,
      }).addTo(routeLayer);

      const polyline = L.polyline(coords, {
        color: mapMode === "satellite" ? "#10B981" : "#0B6B5D",
        weight: 4.5,
        opacity: 0.95,
        dashArray: isApprox ? "8 6" : undefined,
      }).addTo(routeLayer);

      L.circleMarker(coords[0], {
        radius: 6,
        fillColor: "#16A34A",
        color: "#FFFFFF",
        weight: 2,
        fillOpacity: 1,
      })
        .bindTooltip("Départ")
        .addTo(routeLayer);

      const endPt = coords[coords.length - 1];
      const distEnd = Math.hypot(
        endPt[0] - coords[0][0],
        endPt[1] - coords[0][1]
      );
      if (distEnd > 0.002) {
        L.circleMarker(endPt, {
          radius: 6,
          fillColor: "#DC2626",
          color: "#FFFFFF",
          weight: 2,
          fillOpacity: 1,
        })
          .bindTooltip("Arrivée")
          .addTo(routeLayer);
      }

      setTraceNotice(
        isApprox
          ? `Tracé indicatif affiché pour « ${found.titre} » (itinéraire approximatif).`
          : `Tracé GPX affiché pour « ${found.titre} ».`
      );

      map.fitBounds(polyline.getBounds(), { padding: [36, 36], maxZoom: 14 });
    };

    drawTrace();

    return () => {
      cancelled = true;
    };
  }, [selectedId, items, mapMode]);

  return (
    <div className="space-y-2">
      {traceNotice && (
        <div className="rounded-control bg-territoire-tint px-3.5 py-2 text-small font-semibold text-territoire">
          {traceNotice}
        </div>
      )}

      <div className="relative">
        <div
          className="absolute right-3 top-3 z-[800] flex flex-wrap items-center gap-1.5 rounded-control border border-line bg-surface/95 p-1 shadow-card backdrop-blur-sm"
          role="group"
          aria-label="Calques de la carte"
        >
          <button
            type="button"
            onClick={() => setMapMode("plan")}
            className={`rounded-[10px] px-3 py-1.5 text-xs font-bold transition ${
              mapMode === "plan"
                ? "bg-primary text-white"
                : "text-ink-soft hover:bg-sable hover:text-ink"
            }`}
          >
            Plan
          </button>
          <button
            type="button"
            onClick={() => setMapMode("satellite")}
            className={`rounded-[10px] px-3 py-1.5 text-xs font-bold transition ${
              mapMode === "satellite"
                ? "bg-primary text-white"
                : "text-ink-soft hover:bg-sable hover:text-ink"
            }`}
          >
            Satellite
          </button>
          <span className="h-4 w-px bg-line" aria-hidden />
          <button
            type="button"
            onClick={() => setShowVillages((prev) => !prev)}
            className={`rounded-[10px] px-2.5 py-1.5 text-xs font-bold transition ${
              showVillages
                ? "bg-territoire-tint text-territoire"
                : "text-ink-soft hover:bg-sable hover:text-ink"
            }`}
          >
            Villages
          </button>
        </div>

        <div
          ref={containerRef}
          className="h-[360px] w-full overflow-hidden rounded-card border border-line bg-surface shadow-card sm:h-[440px]"
          aria-label="Carte des balades et sites patrimoniaux"
        />
      </div>
    </div>
  );
}
