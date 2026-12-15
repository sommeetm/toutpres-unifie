"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Compass,
  Droplets,
  MapPin,
  Thermometer,
  Wind,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useLocalisation } from "@/lib/useLocalisation";
import { describeWmoCode, type WeatherCity } from "@/lib/weather";
import { normalizeKey, slugifySector } from "@/lib/sectors";
import WeatherIcon from "@/components/WeatherIcon";

interface DailyWeatherItem {
  date: string;
  weatherCode: number;
  tempMin: number;
  tempMax: number;
  precipProbMax: number;
  windMaxKmh: number;
}

interface CurrentWeatherItem {
  temperature: number;
  apparentTemp: number;
  weatherCode: number;
  windSpeedKmh: number;
  humidity: number;
}

interface SpotForecast {
  city: WeatherCity;
  current: CurrentWeatherItem | null;
  daily: DailyWeatherItem[];
}

function formatDayLabel(isoDate: string, index: number): string {
  if (index === 0) return "Aujourd'hui";
  if (index === 1) return "Demain";
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(y || 2026, (m || 1) - 1, d || 1);
  return dt.toLocaleDateString("fr-FR", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

export default function MeteoPage() {
  const { localisation } = useLocalisation();

  const [spots, setSpots] = useState<WeatherCity[]>([]);
  const [selectedSpotId, setSelectedSpotId] = useState<string>("");
  const [forecasts, setForecasts] = useState<Record<string, SpotForecast>>({});
  const [loadingSpots, setLoadingSpots] = useState(true);
  const [loadingForecast, setLoadingForecast] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoadingSpots(true);

    async function loadSpots() {
      const map = new Map<string, WeatherCity>();

      if (
        localisation?.commune &&
        typeof localisation.lat === "number" &&
        typeof localisation.lon === "number"
      ) {
        const clean = localisation.commune.trim();
        const key = normalizeKey(clean);
        if (key) {
          map.set(key, {
            id: slugifySector(clean) || "active",
            name: clean,
            lat: localisation.lat,
            lon: localisation.lon,
            sectorId: "active",
          });
        }
      }

      if (supabase) {
        try {
          const { data, error } = await supabase
            .from("communes")
            .select("name, latitude, longitude, territoire")
            .not("latitude", "is", null)
            .not("longitude", "is", null)
            .limit(12);

          if (!error && Array.isArray(data)) {
            for (const row of data as Array<{
              name?: string;
              latitude?: number;
              longitude?: number;
              territoire?: string | null;
            }>) {
              if (
                row.name &&
                typeof row.latitude === "number" &&
                typeof row.longitude === "number"
              ) {
                const clean = row.name.trim();
                const key = normalizeKey(clean);
                if (key && !map.has(key)) {
                  map.set(key, {
                    id: slugifySector(clean) || key,
                    name: clean,
                    lat: row.latitude,
                    lon: row.longitude,
                    sectorId: row.territoire
                      ? slugifySector(row.territoire)
                      : "autres",
                  });
                }
              }
            }
          }
        } catch {
          // Repli silencieux
        }
      }

      const list = Array.from(map.values()).slice(0, 8);
      if (cancelled) return;

      setSpots(list);
      if (list.length > 0) {
        const activeKey = localisation?.commune
          ? normalizeKey(localisation.commune)
          : "";
        const matchedActive = activeKey
          ? list.find((s) => normalizeKey(s.name) === activeKey)
          : undefined;
        setSelectedSpotId(matchedActive?.id ?? list[0].id);
      }
      setLoadingSpots(false);
    }

    loadSpots();
    return () => {
      cancelled = true;
    };
  }, [localisation?.commune, localisation?.lat, localisation?.lon]);

  const activeSpot = useMemo<WeatherCity | null>(() => {
    if (spots.length > 0) {
      return spots.find((s) => s.id === selectedSpotId) ?? spots[0];
    }
    if (
      localisation?.commune &&
      typeof localisation.lat === "number" &&
      typeof localisation.lon === "number"
    ) {
      const clean = localisation.commune.trim();
      return {
        id: slugifySector(clean) || "active",
        name: clean,
        lat: localisation.lat,
        lon: localisation.lon,
        sectorId: "active",
      };
    }
    return null;
  }, [spots, selectedSpotId, localisation]);

  useEffect(() => {
    if (!activeSpot) return;
    if (forecasts[activeSpot.id]) return;

    let cancelled = false;
    setLoadingForecast(true);

    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(
        activeSpot.lat
      )}&longitude=${encodeURIComponent(
        activeSpot.lon
      )}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m` +
      `&daily=weather_code,temperature_2m_min,temperature_2m_max,precipitation_probability_max,wind_speed_10m_max` +
      `&timezone=Europe%2FParis&forecast_days=7`;

    fetch(url)
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            current?: {
              temperature_2m?: number;
              apparent_temperature?: number;
              relative_humidity_2m?: number;
              weather_code?: number;
              wind_speed_10m?: number;
            };
            daily?: {
              time?: string[];
              weather_code?: number[];
              temperature_2m_min?: number[];
              temperature_2m_max?: number[];
              precipitation_probability_max?: number[];
              wind_speed_10m_max?: number[];
            };
          } | null
        ) => {
          if (cancelled || !data) return;

          const current: CurrentWeatherItem | null = data.current
            ? {
                temperature: Math.round(Number(data.current.temperature_2m ?? 0)),
                apparentTemp: Math.round(
                  Number(
                    data.current.apparent_temperature ??
                      data.current.temperature_2m ??
                      0
                  )
                ),
                weatherCode: Number(data.current.weather_code ?? 2),
                windSpeedKmh: Math.round(Number(data.current.wind_speed_10m ?? 0)),
                humidity: Math.round(
                  Number(data.current.relative_humidity_2m ?? 0)
                ),
              }
            : null;

          const times = data.daily?.time || [];
          const codes = data.daily?.weather_code || [];
          const mins = data.daily?.temperature_2m_min || [];
          const maxs = data.daily?.temperature_2m_max || [];
          const probs = data.daily?.precipitation_probability_max || [];
          const winds = data.daily?.wind_speed_10m_max || [];

          const daily: DailyWeatherItem[] = times.map((date, idx) => ({
            date,
            weatherCode: Number(codes[idx] ?? 2),
            tempMin: Math.round(Number(mins[idx] ?? 0)),
            tempMax: Math.round(Number(maxs[idx] ?? 0)),
            precipProbMax: Math.round(Number(probs[idx] ?? 0)),
            windMaxKmh: Math.round(Number(winds[idx] ?? 0)),
          }));

          setForecasts((prev) => ({
            ...prev,
            [activeSpot.id]: { city: activeSpot, current, daily },
          }));
        }
      )
      .catch(() => {
        // Repli silencieux
      })
      .finally(() => {
        if (!cancelled) setLoadingForecast(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeSpot, forecasts]);

  const activeForecast = activeSpot ? forecasts[activeSpot.id] : undefined;
  const currentInfo = activeForecast?.current
    ? describeWmoCode(activeForecast.current.weatherCode)
    : null;

  return (
    <div className="bg-sable min-h-screen">
      <section className="bg-gradient-to-br from-primary via-meteo to-territoire text-white border-b border-primary/30 shadow-sm">
        <div className="max-w-6xl mx-auto px-4 py-5 sm:py-7 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-h1 sm:text-4xl font-extrabold tracking-tight text-white leading-tight">
              Météo locale
            </h1>
            <p className="text-body text-white/90 mt-1.5 flex items-center gap-2">
              <MapPin className="w-4 h-4 text-amber-tint shrink-0" aria-hidden />
              <span>
                Prévisions centrées sur{" "}
                <strong className="text-amber-tint font-extrabold">
                  {activeSpot?.name || localisation?.commune || "votre commune"}
                </strong>
              </span>
            </p>
          </div>

          <Link
            href="/sortir/plan-b-meteo/"
            className="min-h-11 inline-flex items-center gap-2 px-4 py-2 rounded-control bg-surface/95 hover:bg-surface text-ink text-small font-display font-bold transition shadow-xs self-start sm:self-auto"
          >
            <Compass className="w-4 h-4 text-meteo" aria-hidden />
            <span>Idées sorties selon météo</span>
          </Link>
        </div>
        <div className="h-1 w-full bg-gradient-to-r from-amber via-amber-tint to-meteo" />
      </section>

      <div className="max-w-6xl mx-auto px-4 py-6 space-y-6">
        {spots.length > 1 && (
          <div className="bg-surface rounded-card border border-line p-3.5 shadow-card flex items-center gap-2 flex-wrap">
            <span className="text-small font-display font-bold text-ink-soft mr-1">
              Communes :
            </span>
            {spots.map((spot) => {
              const isSelected = activeSpot?.id === spot.id;
              return (
                <button
                  key={spot.id}
                  type="button"
                  onClick={() => setSelectedSpotId(spot.id)}
                  aria-pressed={isSelected}
                  className={`min-h-10 px-3.5 py-1.5 rounded-full font-display text-small font-bold transition cursor-pointer ${
                    isSelected
                      ? "bg-primary text-white shadow-card"
                      : "bg-sable text-ink border border-line hover:bg-primary-tint"
                  }`}
                >
                  {spot.name}
                </button>
              );
            })}
          </div>
        )}

        {loadingSpots || (loadingForecast && !activeForecast) ? (
          <div className="bg-surface rounded-card border border-line p-12 text-center text-body text-ink-soft shadow-card">
            Chargement des prévisions météorologiques...
          </div>
        ) : !activeSpot || !activeForecast ? (
          <div className="bg-surface rounded-card border border-line p-10 text-center space-y-3 shadow-card">
            <p className="font-display text-body font-bold text-ink">
              Aucune donnée météo disponible pour le moment.
            </p>
            <p className="text-small text-ink-soft">
              Sélectionnez ou activez une commune dans le bandeau supérieur pour afficher les prévisions locales.
            </p>
          </div>
        ) : (
          <>
            {activeForecast.current && (
              <div className="bg-surface rounded-card border border-line p-6 shadow-card grid grid-cols-1 md:grid-cols-12 gap-6 items-center">
                <div className="md:col-span-6 flex items-center gap-4">
                  <div className="w-16 h-16 rounded-card bg-meteo-tint flex items-center justify-center shrink-0">
                    <WeatherIcon
                      code={activeForecast.current.weatherCode}
                      className="w-9 h-9 text-meteo"
                    />
                  </div>
                  <div>
                    <div className="text-small font-display font-bold text-primary">
                      {activeSpot.name} • Maintenant
                    </div>
                    <div className="flex items-baseline gap-3 mt-0.5">
                      <span className="font-display text-4xl font-extrabold text-ink">
                        {activeForecast.current.temperature}°C
                      </span>
                      <span className="text-body font-display font-bold text-ink-soft">
                        {currentInfo?.emoji} {currentInfo?.label}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="md:col-span-6 grid grid-cols-3 gap-3 text-small">
                  <div className="rounded-control bg-sable border border-line p-3">
                    <div className="flex items-center gap-1.5 text-ink-soft font-medium">
                      <Thermometer className="w-4 h-4 text-amber" aria-hidden />
                      <span>Ressenti</span>
                    </div>
                    <div className="mt-1 font-display text-lg font-extrabold text-ink">
                      {activeForecast.current.apparentTemp}°C
                    </div>
                  </div>

                  <div className="rounded-control bg-sable border border-line p-3">
                    <div className="flex items-center gap-1.5 text-ink-soft font-medium">
                      <Wind className="w-4 h-4 text-primary" aria-hidden />
                      <span>Vent</span>
                    </div>
                    <div className="mt-1 font-display text-lg font-extrabold text-ink">
                      {activeForecast.current.windSpeedKmh} km/h
                    </div>
                  </div>

                  <div className="rounded-control bg-sable border border-line p-3">
                    <div className="flex items-center gap-1.5 text-ink-soft font-medium">
                      <Droplets className="w-4 h-4 text-meteo" aria-hidden />
                      <span>Humidité</span>
                    </div>
                    <div className="mt-1 font-display text-lg font-extrabold text-ink">
                      {activeForecast.current.humidity}%
                    </div>
                  </div>
                </div>
              </div>
            )}

            <section className="space-y-3">
              <h2 className="font-display text-h2 font-extrabold text-primary">
                Prévisions sur 7 jours
              </h2>

              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
                {activeForecast.daily.map((day, idx) => {
                  const info = describeWmoCode(day.weatherCode);
                  return (
                    <div
                      key={day.date}
                      className="bg-surface rounded-card border border-line p-4 shadow-card flex flex-col items-center text-center gap-2"
                    >
                      <span className="text-small font-display font-bold text-ink">
                        {formatDayLabel(day.date, idx)}
                      </span>
                      <WeatherIcon
                        code={day.weatherCode}
                        className="w-7 h-7 text-meteo"
                      />
                      <span className="text-xs text-ink-soft line-clamp-1">
                        {info.label}
                      </span>
                      <div className="font-display text-small font-extrabold text-ink">
                        {day.tempMin}° / {day.tempMax}°C
                      </div>
                      <div className="text-xs text-meteo font-display font-bold">
                        Pluie {day.precipProbMax}% • {day.windMaxKmh} km/h
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
