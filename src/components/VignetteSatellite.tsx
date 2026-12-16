"use client";

import { useEffect, useMemo, useState } from "react";
import { Route, Satellite } from "lucide-react";
import type { LieuOuBalade } from "@/types/balade";

const TILE_SIZE = 256;
const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/$/, "");

function resolveGpxUrl(gpxPath: string): string {
  if (/^https?:\/\//i.test(gpxPath)) return gpxPath;
  if (BASE_PATH && (gpxPath === BASE_PATH || gpxPath.startsWith(`${BASE_PATH}/`))) {
    return gpxPath;
  }
  const clean = gpxPath.startsWith("/") ? gpxPath : `/${gpxPath}`;
  return `${BASE_PATH}${clean}`;
}

function lonToWorldX(lon: number, z: number): number {
  return ((lon + 180) / 360) * TILE_SIZE * Math.pow(2, z);
}

function latToWorldY(lat: number, z: number): number {
  const rad = (lat * Math.PI) / 180;
  return (
    ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) *
    TILE_SIZE *
    Math.pow(2, z)
  );
}

function parseGpxSegments(xmlText: string): [number, number][][] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, "application/xml");
  const segments: [number, number][][] = [];

  const trksegs = Array.from(doc.querySelectorAll("trkseg"));
  for (const seg of trksegs) {
    const pts: [number, number][] = [];
    for (const pt of Array.from(seg.querySelectorAll("trkpt"))) {
      const lat = Number.parseFloat(pt.getAttribute("lat") || "");
      const lon = Number.parseFloat(pt.getAttribute("lon") || "");
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        pts.push([lat, lon]);
      }
    }
    if (pts.length >= 2) segments.push(pts);
  }

  if (segments.length === 0) {
    const rtepts = Array.from(doc.querySelectorAll("rtept"));
    const pts: [number, number][] = [];
    for (const pt of rtepts) {
      const lat = Number.parseFloat(pt.getAttribute("lat") || "");
      const lon = Number.parseFloat(pt.getAttribute("lon") || "");
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        pts.push([lat, lon]);
      }
    }
    if (pts.length >= 2) segments.push(pts);
  }

  return segments;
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

export default function VignetteSatellite({
  item,
  className = "aspect-[16/9] w-full",
  showBadge = true,
}: {
  item: LieuOuBalade;
  className?: string;
  showBadge?: boolean;
}) {
  const [traceSegments, setTraceSegments] = useState<[number, number][][] | null>(
    null
  );
  const [tileError, setTileError] = useState(false);
  const [fallbackError, setFallbackError] = useState(false);

  useEffect(() => {
    setTileError(false);
    setFallbackError(false);
  }, [item.id, item.image, item.gpx]);

  useEffect(() => {
    let cancelled = false;
    setTraceSegments(null);

    if (!item.gpx) return;

    const gpxUrl = resolveGpxUrl(item.gpx);

    fetch(gpxUrl)
      .then((res) => (res.ok ? res.text() : null))
      .then((xml) => {
        if (cancelled || !xml) return;
        const parsed = parseGpxSegments(xml);
        const flat = parsed.flat();
        if (flat.length >= 2 && !isArtificialCircle(flat)) {
          setTraceSegments(parsed);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [item.id, item.gpx]);

  const scene = useMemo(() => {
    const VIEW_W = 640;
    const VIEW_H = 360;
    const PAD_X = 48;
    const PAD_Y = 38;

    const flatPoints = traceSegments?.flat() ?? [];
    const hasPolyline = flatPoints.length >= 2;
    const sourcePoints: [number, number][] = hasPolyline
      ? flatPoints
      : [[item.lat, item.lon]];

    let bestZoom = hasPolyline ? 13 : 14;
    if (hasPolyline) {
      for (let z = 15; z >= 9; z--) {
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;

        for (const [lat, lon] of sourcePoints) {
          const wx = lonToWorldX(lon, z);
          const wy = latToWorldY(lat, z);
          if (wx < minX) minX = wx;
          if (wx > maxX) maxX = wx;
          if (wy < minY) minY = wy;
          if (wy > maxY) maxY = wy;
        }

        if (
          Math.max(maxX - minX, 1) <= VIEW_W - PAD_X * 2 &&
          Math.max(maxY - minY, 1) <= VIEW_H - PAD_Y * 2
        ) {
          bestZoom = z;
          break;
        }
        bestZoom = z;
      }
    }

    let minWx = Infinity;
    let maxWx = -Infinity;
    let minWy = Infinity;
    let maxWy = -Infinity;

    for (const [lat, lon] of sourcePoints) {
      const wx = lonToWorldX(lon, bestZoom);
      const wy = latToWorldY(lat, bestZoom);
      if (wx < minWx) minWx = wx;
      if (wx > maxWx) maxWx = wx;
      if (wy < minWy) minWy = wy;
      if (wy > maxWy) maxWy = wy;
    }

    const centerWx = (minWx + maxWx) / 2;
    const centerWy = (minWy + maxWy) / 2;
    const topLeftWx = centerWx - VIEW_W / 2;
    const topLeftWy = centerWy - VIEW_H / 2;

    const startTileX = Math.floor(topLeftWx / TILE_SIZE);
    const endTileX = Math.floor((topLeftWx + VIEW_W) / TILE_SIZE);
    const startTileY = Math.floor(topLeftWy / TILE_SIZE);
    const endTileY = Math.floor((topLeftWy + VIEW_H) / TILE_SIZE);

    const tiles: {
      key: string;
      url: string;
      leftPct: number;
      topPct: number;
      widthPct: number;
      heightPct: number;
    }[] = [];

    for (let ty = startTileY; ty <= endTileY; ty++) {
      for (let tx = startTileX; tx <= endTileX; tx++) {
        tiles.push({
          key: `${bestZoom}-${tx}-${ty}`,
          url: `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${bestZoom}/${ty}/${tx}`,
          leftPct: ((tx * TILE_SIZE - topLeftWx) / VIEW_W) * 100,
          topPct: ((ty * TILE_SIZE - topLeftWy) / VIEW_H) * 100,
          widthPct: (TILE_SIZE / VIEW_W) * 100,
          heightPct: (TILE_SIZE / VIEW_H) * 100,
        });
      }
    }

    const segmentStrings: string[] = [];
    let startPt: readonly [number, number] = [VIEW_W / 2, VIEW_H / 2];

    if (hasPolyline && traceSegments) {
      for (const seg of traceSegments) {
        if (seg.length < 2) continue;
        const pts = seg.map(([lat, lon]) => [
          (lonToWorldX(lon, bestZoom) - topLeftWx).toFixed(1),
          (latToWorldY(lat, bestZoom) - topLeftWy).toFixed(1),
        ]);
        segmentStrings.push(pts.map((p) => p.join(",")).join(" "));
      }
      const firstPt = traceSegments[0]?.[0];
      if (firstPt) {
        startPt = [
          lonToWorldX(firstPt[1], bestZoom) - topLeftWx,
          latToWorldY(firstPt[0], bestZoom) - topLeftWy,
        ];
      }
    } else {
      startPt = [
        lonToWorldX(item.lon, bestZoom) - topLeftWx,
        latToWorldY(item.lat, bestZoom) - topLeftWy,
      ];
    }

    return { viewW: VIEW_W, viewH: VIEW_H, tiles, segmentStrings, startPt };
  }, [traceSegments, item.lat, item.lon]);

  const canShowSatellite = !tileError;
  const canShowFallbackImage = Boolean(item.image && !fallbackError);

  return (
    <div className={`relative overflow-hidden bg-[#1D2D2A] ${className}`}>
      {canShowSatellite ? (
        <div className="relative h-full w-full">
          {scene.tiles.map((t) => (
            <img
              key={t.key}
              src={t.url}
              alt=""
              aria-hidden
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() => setTileError(true)}
              style={{
                left: `${t.leftPct}%`,
                top: `${t.topPct}%`,
                width: `${t.widthPct}%`,
                height: `${t.heightPct}%`,
              }}
              className="absolute max-w-none object-cover"
            />
          ))}
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/55 via-black/10 to-black/20" />
        </div>
      ) : canShowFallbackImage ? (
        <img
          src={item.image}
          alt={item.titre}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFallbackError(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <div className="h-full w-full bg-gradient-to-br from-[#0B6B5D]/30 via-[#1B3A4B]/25 to-[#E8F3F0]" />
      )}

      <svg
        viewBox={`0 0 ${scene.viewW} ${scene.viewH}`}
        preserveAspectRatio="xMidYMid slice"
        className="pointer-events-none absolute inset-0 h-full w-full"
        aria-hidden
      >
        {scene.segmentStrings.length > 0 ? (
          <>
            {scene.segmentStrings.map((pts, i) => (
              <polyline
                key={`halo-${i}`}
                fill="none"
                stroke="#FFFFFF"
                strokeWidth="8.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray={item.traceApproximatif ? "12 10" : undefined}
                points={pts}
                opacity="0.88"
              />
            ))}
            {scene.segmentStrings.map((pts, i) => (
              <polyline
                key={`line-${i}`}
                fill="none"
                stroke={item.type === "balade" ? "#10B981" : "#A78BFA"}
                strokeWidth="4.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray={item.traceApproximatif ? "12 10" : undefined}
                points={pts}
              />
            ))}
            <circle
              cx={scene.startPt[0]}
              cy={scene.startPt[1]}
              r="7.5"
              fill="#22C55E"
              stroke="#FFFFFF"
              strokeWidth="2.8"
            />
          </>
        ) : (
          <circle
            cx={scene.startPt[0]}
            cy={scene.startPt[1]}
            r="10"
            fill={item.type === "balade" ? "#10B981" : "#A78BFA"}
            stroke="#FFFFFF"
            strokeWidth="3.5"
          />
        )}
      </svg>

      {showBadge && (
        <div className="pointer-events-none absolute bottom-2 left-2 right-2 flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1 rounded-full bg-black/65 px-2.5 py-0.5 text-[11px] font-bold text-white backdrop-blur-[2px]">
            <Satellite size={12} aria-hidden />
            Satellite
          </span>
          {(item.gpx || item.type === "balade") && (
            <span className="inline-flex items-center gap-1 rounded-full bg-[#0B6B5D]/90 px-2.5 py-0.5 text-[11px] font-bold text-white shadow-sm">
              <Route size={12} aria-hidden />
              {item.distanceKm
                ? `${item.distanceKm.toString().replace(".", ",")} km`
                : "Point de départ"}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
