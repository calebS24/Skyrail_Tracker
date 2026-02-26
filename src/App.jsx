import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import MapboxMap, { Marker, Source, Layer } from "react-map-gl/mapbox";
import "mapbox-gl/dist/mapbox-gl.css";
/* ═══════════════════════════════════════════════════════════════
   LIVE DATA ENGINE
   - Worldwide flights: custom backend endpoint OR Aviationstack
   - India trains: custom backend endpoint (recommended)
   - Price tracking: Amadeus lowest-fare lookup + local history
═══════════════════════════════════════════════════════════════ */
const LIVE_REFRESH_MS = 45000;
const PRICE_HISTORY_KEY = "skyrail.priceHistory.v1";

const ENV = (typeof import.meta !== "undefined" && import.meta?.env)
  ? import.meta.env
  : ((typeof process !== "undefined" && process?.env) ? process.env : {});

function env(name, fallback = "") {
  const v = ENV[name];
  return (v === undefined || v === null || `${v}`.trim() === "") ? fallback : `${v}`.trim();
}

const CFG = {
  apiBaseUrl: env("VITE_API_BASE_URL"),
  flightEndpoint: env("VITE_FLIGHT_LIVE_ENDPOINT"),
  trainEndpoint: env("VITE_TRAIN_LIVE_ENDPOINT"),
  aviationstackKey: env("VITE_AVIATIONSTACK_API_KEY"),
  aviationstackBaseUrl: env("VITE_AVIATIONSTACK_BASE_URL", "https://api.aviationstack.com/v1"),
  amadeusKey: env("VITE_AMADEUS_API_KEY"),
  amadeusSecret: env("VITE_AMADEUS_API_SECRET"),
  amadeusBaseUrl: env("VITE_AMADEUS_BASE_URL", "https://test.api.amadeus.com"),
  mapboxToken: env("VITE_MAPBOX_TOKEN"),
};

let amadeusTokenCache = { token: "", expMs: 0 };

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const CABIN_CLASSES = ["Economy", "Business", "First"];
const DEFAULT_AMENITIES = ["Meals", "Entertainment", "USB"];
const WEATHER_CACHE = new Map();
const WEATHER_CODE_LABEL = {
  0: "Clear",
  1: "Mainly clear",
  2: "Partly cloudy",
  3: "Overcast",
  45: "Fog",
  48: "Rime fog",
  51: "Light drizzle",
  53: "Drizzle",
  55: "Dense drizzle",
  56: "Freezing drizzle",
  57: "Dense freezing drizzle",
  61: "Light rain",
  63: "Rain",
  65: "Heavy rain",
  66: "Freezing rain",
  67: "Heavy freezing rain",
  71: "Light snow",
  73: "Snow",
  75: "Heavy snow",
  77: "Snow grains",
  80: "Rain showers",
  81: "Heavy rain showers",
  82: "Violent rain showers",
  85: "Snow showers",
  86: "Heavy snow showers",
  95: "Thunderstorm",
  96: "Thunderstorm hail",
  99: "Severe thunderstorm hail",
};

function nowUtc() {
  return Date.now();
}

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function str(v, fallback = "—") {
  const s = `${v ?? ""}`.trim();
  return s || fallback;
}

function hhmmFromIso(isoLike) {
  if (!isoLike) return "—";
  const d = new Date(isoLike);
  if (!Number.isFinite(d.getTime())) return str(isoLike, "—").slice(0, 5);
  return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function minsBetween(startIso, endIso) {
  const s = new Date(startIso).getTime();
  const e = new Date(endIso).getTime();
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return 0;
  return Math.round((e - s) / 60000);
}

function durationLabel(mins) {
  const m = Math.max(0, Math.round(mins || 0));
  const h = Math.floor(m / 60);
  const r = m % 60;
  return `${h}h ${r}m`;
}

function formatUsd(v) {
  return Number.isFinite(num(v, NaN)) && num(v) > 0 ? `$${Math.round(num(v)).toLocaleString()}` : "Live fare N/A";
}

function routeDistanceKm(lat1, lon1, lat2, lon2) {
  const la1 = num(lat1, NaN), lo1 = num(lon1, NaN), la2 = num(lat2, NaN), lo2 = num(lon2, NaN);
  if (![la1, lo1, la2, lo2].every(Number.isFinite)) return 0;
  const toRad = deg => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(la2 - la1);
  const dLon = toRad(lo2 - lo1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(la1)) * Math.cos(toRad(la2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function validCoord(lat, lng) {
  return Number.isFinite(num(lat, NaN)) && Number.isFinite(num(lng, NaN));
}

function isInIndia(lat, lng) {
  const la = num(lat, NaN);
  const lo = num(lng, NaN);
  if (!Number.isFinite(la) || !Number.isFinite(lo)) return true;
  return la >= 6 && la <= 38 && lo >= 68 && lo <= 98;
}

function getPriceHistory() {
  try {
    const raw = localStorage.getItem(PRICE_HISTORY_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function setPriceHistory(obj) {
  try {
    localStorage.setItem(PRICE_HISTORY_KEY, JSON.stringify(obj));
  } catch {}
}

function updatePriceTrack(key, priceUSD) {
  if (!key || !Number.isFinite(priceUSD) || priceUSD <= 0) return { prev: null, delta: 0 };
  const all = getPriceHistory();
  const prev = all[key]?.price ?? null;
  all[key] = { price: priceUSD, at: nowUtc() };
  setPriceHistory(all);
  return { prev, delta: prev === null ? 0 : priceUSD - prev };
}

function parseRunDays(days) {
  if (Array.isArray(days)) return days.filter(Boolean);
  if (typeof days === "string") {
    const set = new Set(days.split(/[,\s/|]+/).map(x => x.slice(0, 3)).filter(Boolean));
    return DAY_NAMES.filter(d => set.has(d));
  }
  return [];
}

function normalizeFlightStatus(status, delayMins) {
  const s = `${status ?? ""}`.toLowerCase();
  if (s === "active" || s === "in_flight" || s === "in flight") return "In Flight";
  if (s === "landed") return "Landed";
  if (s === "scheduled") return delayMins > 0 ? "Delayed" : "Scheduled";
  if (s === "diverted") return "Diverted";
  if (s === "cancelled") return "Cancelled";
  if (delayMins > 0) return "Delayed";
  return "Scheduled";
}

function normalizeTrainStatus(status, delayMins) {
  const s = `${status ?? ""}`.toLowerCase();
  if (s.includes("cancel")) return "Cancelled";
  if (s.includes("resched")) return "Rescheduled";
  if (s.includes("arriv")) return "Arrived";
  if (s.includes("depart")) return "Departed";
  if (delayMins > 0 || s.includes("late") || s.includes("delay")) return "Running Late";
  return "On Time";
}

function withQuery(url, queryObj = {}) {
  const u = new URL(url, window.location.origin);
  Object.entries(queryObj).forEach(([k, v]) => {
    if (v !== undefined && v !== null && `${v}` !== "") u.searchParams.set(k, `${v}`);
  });
  return u.toString();
}

async function httpGetJson(url, headers = {}) {
  const res = await fetch(url, { headers });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status} from ${url}: ${body.slice(0, 180)}`);
  }
  return res.json();
}

function uiFilter(query, row, fields) {
  if (!query) return true;
  const q = query.toLowerCase();
  return fields.some(k => `${row?.[k] ?? ""}`.toLowerCase().includes(q));
}

async function fetchLiveWeather(lat, lng) {
  if (!validCoord(lat, lng)) return "Weather unavailable";
  const key = `${Number(lat).toFixed(2)},${Number(lng).toFixed(2)}`;
  const cached = WEATHER_CACHE.get(key);
  if (cached && (Date.now() - cached.at) < 5 * 60 * 1000) return cached.value;

  const url = withQuery("https://api.open-meteo.com/v1/forecast", {
    latitude: Number(lat).toFixed(4),
    longitude: Number(lng).toFixed(4),
    current: "temperature_2m,weather_code,wind_speed_10m",
    timezone: "auto",
  });
  const data = await httpGetJson(url);
  const cur = data?.current || {};
  const temp = Number.isFinite(num(cur.temperature_2m, NaN)) ? `${Math.round(num(cur.temperature_2m))}°C` : "";
  const codeLabel = WEATHER_CODE_LABEL[num(cur.weather_code)] || "Weather";
  const wind = Number.isFinite(num(cur.wind_speed_10m, NaN)) ? `${Math.round(num(cur.wind_speed_10m))} km/h wind` : "";
  const value = [codeLabel, temp, wind].filter(Boolean).join(" · ");
  WEATHER_CACHE.set(key, { value, at: Date.now() });
  return value || "Weather unavailable";
}

function norm(s) {
  return `${s ?? ""}`.toLowerCase().trim();
}

function matchRouteToken(input, fields = []) {
  const q = norm(input);
  if (!q) return true;
  const codeMatch = q.match(/\(([^)]+)\)\s*$/);
  const code = codeMatch ? norm(codeMatch[1]) : "";
  return fields.some(f => {
    const v = norm(f);
    return code ? (v === code || v.includes(q)) : v.includes(q);
  });
}

function normalizeAviationFlight(row) {
  const dep = row?.departure || {};
  const arr = row?.arrival || {};
  const live = row?.live || {};
  const fl = row?.flight || {};
  const airline = row?.airline || {};

  const delayMins = Math.max(0, num(dep.delay), num(arr.delay));
  const status = normalizeFlightStatus(row?.flight_status, delayMins);
  const scheduledDepIso = dep.scheduled || dep.estimated || dep.actual;
  const scheduledArrIso = arr.scheduled || arr.estimated || arr.actual;
  const durationMins = minsBetween(scheduledDepIso, scheduledArrIso);
  const now = nowUtc();
  const start = new Date(scheduledDepIso || 0).getTime();
  const end = new Date(scheduledArrIso || 0).getTime();
  const progress = (Number.isFinite(start) && Number.isFinite(end) && end > start)
    ? Math.max(0, Math.min(100, Math.round(((now - start) / (end - start)) * 100)))
    : (status === "Landed" ? 100 : (status === "In Flight" ? 50 : 0));

  const minsToArrival = Number.isFinite(end) ? Math.max(0, Math.round((end - now) / 60000)) : 0;
  const distKm = routeDistanceKm(dep.latitude, dep.longitude, arr.latitude, arr.longitude);
  const carbonKg = Math.max(15, Math.round((distKm || 900) * 0.115));
  const id = str(fl.iata || `${airline.iata || ""}${fl.number || ""}`, "UNKNOWN");

  return {
    id,
    airline: str(airline.name, "Unknown Airline"),
    iata: str(airline.iata, id.slice(0, 2)),
    from: str(dep.iata || dep.icao, "—"),
    fromCity: str(dep.airport, "Unknown Departure"),
    fromState: str(dep.state || dep.subdivision || row?.fromState, ""),
    fromCountry: str(dep.timezone?.split("/")[0]?.replace(/_/g, " "), "Unknown Country"),
    to: str(arr.iata || arr.icao, "—"),
    toCity: str(arr.airport, "Unknown Arrival"),
    toState: str(arr.state || arr.subdivision || row?.toState, ""),
    toCountry: str(arr.timezone?.split("/")[0]?.replace(/_/g, " "), "Unknown Country"),
    scheduledDep: hhmmFromIso(scheduledDepIso),
    scheduledArr: hhmmFromIso(scheduledArrIso),
    actualArr: hhmmFromIso(arr.estimated || arr.actual || scheduledArrIso),
    duration: durationLabel(durationMins),
    durationMins,
    status,
    delayMins,
    gate: str(dep.gate),
    terminal: str(dep.terminal || arr.terminal),
    aircraft: str(live?.aircraft || row?.aircraft?.registration || "Aircraft N/A"),
    seatsLeft: 0,
    cabinClass: CABIN_CLASSES[Math.abs(id.length) % CABIN_CLASSES.length],
    altitude: Number.isFinite(num(live.altitude, NaN)) ? `${Math.round(num(live.altitude)).toLocaleString()} ft` : "—",
    speed: Number.isFinite(num(live.speed_horizontal, NaN)) ? `${Math.round(num(live.speed_horizontal))} km/h` : "—",
    lat: num(live.latitude, 0),
    lng: num(live.longitude, 0),
    originLat: num(dep.latitude),
    originLng: num(dep.longitude),
    destLat: num(arr.latitude),
    destLng: num(arr.longitude),
    progress,
    minsToArrival,
    distanceKm: distKm || Math.max(300, Math.round(durationMins * 12)),
    carbonKg,
    priceUSD: null,
    priceTrack: { prev: null, delta: 0 },
    amenities: DEFAULT_AMENITIES,
    weatherDep: "Live met data unavailable",
    weatherArr: "Live met data unavailable",
  };
}

function normalizeFlightRecord(row) {
  if (row?.scheduledDep && row?.scheduledArr) {
    return {
      ...row,
      fromState: str(row?.fromState, ""),
      toState: str(row?.toState, ""),
      delayMins: Math.max(0, num(row?.delayMins)),
      durationMins: Math.max(0, num(row?.durationMins)),
      progress: Math.max(0, Math.min(100, num(row?.progress))),
      minsToArrival: Math.max(0, num(row?.minsToArrival)),
      distanceKm: Math.max(0, num(row?.distanceKm)),
      carbonKg: Math.max(0, num(row?.carbonKg)),
      priceUSD: Number.isFinite(num(row?.priceUSD, NaN)) ? Math.round(num(row.priceUSD)) : null,
      amenities: Array.isArray(row?.amenities) && row.amenities.length ? row.amenities : DEFAULT_AMENITIES,
      priceTrack: row?.priceTrack || { prev: null, delta: 0 },
      originLat: num(row?.originLat || row?.fromLat),
      originLng: num(row?.originLng || row?.fromLng),
      destLat: num(row?.destLat || row?.toLat),
      destLng: num(row?.destLng || row?.toLng),
    };
  }
  return normalizeAviationFlight(row);
}

async function getAmadeusToken() {
  if (!CFG.amadeusKey || !CFG.amadeusSecret) return "";
  if (amadeusTokenCache.token && amadeusTokenCache.expMs > nowUtc() + 10000) return amadeusTokenCache.token;
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: CFG.amadeusKey,
    client_secret: CFG.amadeusSecret,
  });
  const res = await fetch(`${CFG.amadeusBaseUrl}/v1/security/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) throw new Error(`Amadeus auth failed (${res.status})`);
  const data = await res.json();
  amadeusTokenCache = {
    token: data.access_token || "",
    expMs: nowUtc() + (num(data.expires_in, 1200) * 1000),
  };
  return amadeusTokenCache.token;
}

async function getAmadeusLowestFareUSD(fromIata, toIata) {
  if (!fromIata || !toIata || !CFG.amadeusKey || !CFG.amadeusSecret) return null;
  const token = await getAmadeusToken();
  if (!token) return null;
  const departDate = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const url = withQuery(`${CFG.amadeusBaseUrl}/v2/shopping/flight-offers`, {
    originLocationCode: fromIata,
    destinationLocationCode: toIata,
    departureDate: departDate,
    adults: 1,
    max: 1,
    currencyCode: "USD",
  });
  const data = await httpGetJson(url, { Authorization: `Bearer ${token}` });
  const amount = num(data?.data?.[0]?.price?.grandTotal, NaN);
  return Number.isFinite(amount) ? Math.round(amount) : null;
}

async function enrichFlightPrices(flights) {
  if (!Array.isArray(flights) || !flights.length) return [];
  const limit = Math.min(flights.length, 24);
  const priced = await Promise.all(flights.map(async (f, i) => {
    if (i >= limit) return f;
    let livePrice = Number.isFinite(num(f.priceUSD, NaN)) ? Math.round(num(f.priceUSD)) : null;
    try {
      const amadeusPrice = await getAmadeusLowestFareUSD(f.from, f.to);
      if (Number.isFinite(num(amadeusPrice, NaN)) && num(amadeusPrice) > 0) livePrice = Math.round(num(amadeusPrice));
    } catch {}
    const finalPrice = Number.isFinite(num(livePrice, NaN)) && num(livePrice) > 0 ? Math.round(num(livePrice)) : null;
    const priceTrack = updatePriceTrack(`${f.from}-${f.to}-${f.id}`, finalPrice || NaN);
    return { ...f, priceUSD: finalPrice, priceTrack };
  }));
  return priced;
}

async function fetchFlightsFromAviationstack(query = "") {
  const base = `${CFG.aviationstackBaseUrl.replace(/\/$/, "")}/flights`;
  const isFlight = /^[A-Za-z]{2}\d{1,4}$/.test(query.trim());
  const isAirport = /^[A-Za-z]{3,4}$/.test(query.trim());
  const params = {
    access_key: CFG.aviationstackKey,
    limit: query ? 40 : 60,
  };
  if (isFlight) params.flight_iata = query.trim().toUpperCase();
  else if (isAirport) params.dep_iata = query.trim().toUpperCase();
  else if (query) params.airline_name = query.trim();
  const json = await httpGetJson(withQuery(base, params));
  const raw = Array.isArray(json?.data) ? json.data : [];
  const mapped = raw.map(normalizeAviationFlight).filter(f => f.id !== "UNKNOWN");
  const filtered = query
    ? mapped.filter(f => uiFilter(query, f, ["id", "airline", "from", "to", "fromCity", "toCity", "fromCountry", "toCountry"]))
    : mapped;
  return filtered;
}

function normalizeTrainRecord(row) {
  const stationsRaw = Array.isArray(row?.stations) ? row.stations : [];
  const delayMins = Math.max(0, num(row?.delayMins ?? row?.delay ?? row?.delay_in_arrival));
  const st = stationsRaw.length ? stationsRaw : [];
  const stations = st.map((s, i) => ({
    code: str(s.code || s.station_code, "---"),
    name: str(s.name || s.station_name, "Unknown Station"),
    scheduledArr: str(s.scheduledArr || s.scheduled_arrival || s.sch_arrival_time, "—"),
    scheduledDep: str(s.scheduledDep || s.scheduled_departure || s.sch_departure_time, "—"),
    actualArr: str(s.actualArr || s.actual_arrival || s.actual_arrival_time, "—"),
    actualDep: str(s.actualDep || s.actual_departure || s.actual_departure_time, "—"),
    day: Math.max(1, num(s.day, 1)),
    haltMins: Math.max(0, num(s.haltMins || s.halt_minutes)),
    platform: str(s.platform, "—"),
    distanceFromOrigin: Math.max(0, num(s.distanceFromOrigin || s.distance_from_origin || s.distance)),
    status: str(s.status, i === stationsRaw.length - 1 ? "Terminus" : "Upcoming"),
  }));

  return {
    id: str(row?.id || row?.trainNo || row?.train_number || row?.number, "00000"),
    name: str(row?.name || row?.trainName || row?.train_name, "Unknown Train"),
    from: str(row?.from || row?.fromCode || row?.from_station_code, "---"),
    fromCity: str(row?.fromCity || row?.fromCityName || row?.source, "Unknown"),
    to: str(row?.to || row?.toCode || row?.to_station_code, "---"),
    toCity: str(row?.toCity || row?.toCityName || row?.destination, "Unknown"),
    departure: str(row?.departure || row?.scheduledDeparture || row?.start_time, "—"),
    arrival: str(row?.arrival || row?.scheduledArrival || row?.end_time, "—"),
    actualArr: str(row?.actualArr || row?.actualArrival, str(row?.arrival || row?.scheduledArrival, "—")),
    duration: str(row?.duration, durationLabel(num(row?.durationMins, 0))),
    durationMins: Math.max(0, num(row?.durationMins)),
    status: normalizeTrainStatus(row?.status, delayMins),
    delayMins,
    runDays: parseRunDays(row?.runDays || row?.run_days),
    classes: Array.isArray(row?.classes) ? row.classes : [],
    distanceKm: Math.max(0, num(row?.distanceKm || row?.distance_km)),
    distance: str(row?.distance || `${Math.max(0, num(row?.distanceKm || row?.distance_km)).toLocaleString()} km`, "—"),
    trainType: str(row?.trainType || row?.train_type || row?.type, "Express"),
    zone: str(row?.zone, "IR"),
    currentStation: str(row?.currentStation || row?.current_station || row?.current_station_name, "Live location unavailable"),
    nextStation: str(row?.nextStation || row?.next_station || row?.next_station_name, "—"),
    minsToNext: Math.max(0, num(row?.minsToNext || row?.minutes_to_next)),
    delayReason: row?.delayReason || row?.delay_reason || null,
    progress: Math.max(0, Math.min(100, num(row?.progress))),
    minsToArrival: Math.max(0, num(row?.minsToArrival || row?.minutes_to_arrival)),
    lat: num(row?.lat || row?.latitude),
    lng: num(row?.lng || row?.longitude),
    fromLat: num(row?.fromLat),
    fromLng: num(row?.fromLng),
    toLat: num(row?.toLat),
    toLng: num(row?.toLng),
    stations,
  };
}

function LiveMap({
  currentLat,
  currentLng,
  fromLat,
  fromLng,
  toLat,
  toLng,
  markerEmoji = "✈",
  bottomLabel = "Live map",
}) {
  if (!CFG.mapboxToken) {
    return (
      <div style={{ height: 195, background: "linear-gradient(180deg,#0c1e32,#091625)", borderRadius: 14, display: "flex", alignItems: "center", justifyContent: "center", color: "rgba(255,255,255,.42)", border: "1px solid rgba(255,255,255,.07)" }}>
        Add VITE_MAPBOX_TOKEN in .env to enable live map
      </div>
    );
  }

  const hasCurrent = validCoord(currentLat, currentLng);
  const hasFrom = validCoord(fromLat, fromLng);
  const hasTo = validCoord(toLat, toLng);
  if (!hasCurrent && !hasFrom && !hasTo) {
    return (
      <div style={{ height: 195, background: "linear-gradient(180deg,#0c1e32,#091625)", borderRadius: 14, display: "flex", alignItems: "center", justifyContent: "center", color: "rgba(255,255,255,.42)", border: "1px solid rgba(255,255,255,.07)" }}>
        Live location unavailable
      </div>
    );
  }

  const points = [
    hasFrom ? [num(fromLng), num(fromLat)] : null,
    hasCurrent ? [num(currentLng), num(currentLat)] : null,
    hasTo ? [num(toLng), num(toLat)] : null,
  ].filter(Boolean);
  const avgLng = points.reduce((a, p) => a + p[0], 0) / points.length;
  const avgLat = points.reduce((a, p) => a + p[1], 0) / points.length;
  const maxDelta = points.reduce((m, p) => Math.max(m, Math.abs(p[0] - avgLng), Math.abs(p[1] - avgLat)), 0);
  const zoom = maxDelta > 35 ? 1.6 : maxDelta > 18 ? 2.2 : maxDelta > 10 ? 3 : maxDelta > 5 ? 4 : 5;

  const routeCoords = (hasFrom && hasTo)
    ? [[num(fromLng), num(fromLat)], [num(toLng), num(toLat)]]
    : (hasCurrent ? [[num(currentLng), num(currentLat)]] : []);

  return (
    <div style={{ height: 195, borderRadius: 14, overflow: "hidden", border: "1px solid rgba(255,255,255,.07)", position: "relative" }}>
      <MapboxMap
        mapboxAccessToken={CFG.mapboxToken}
        initialViewState={{ latitude: avgLat, longitude: avgLng, zoom }}
        style={{ width: "100%", height: "100%" }}
        mapStyle="mapbox://styles/mapbox/dark-v11"
      >
        {routeCoords.length >= 2 && (
          <Source
            id="route-line"
            type="geojson"
            data={{ type: "Feature", geometry: { type: "LineString", coordinates: routeCoords } }}
          >
            <Layer
              id="route-layer"
              type="line"
              paint={{ "line-color": "#c9a84c", "line-width": 3, "line-opacity": 0.8 }}
            />
          </Source>
        )}

        {hasFrom && <Marker longitude={num(fromLng)} latitude={num(fromLat)} color="#c9a84c" />}
        {hasTo && <Marker longitude={num(toLng)} latitude={num(toLat)} color="#7c6b3b" />}
        {hasCurrent && (
          <Marker longitude={num(currentLng)} latitude={num(currentLat)}>
            <div style={{ fontSize: 18, filter: "drop-shadow(0 0 6px rgba(201,168,76,.8))" }}>{markerEmoji}</div>
          </Marker>
        )}
      </MapboxMap>
      <div style={{ position: "absolute", bottom: 8, right: 10, fontSize: 10, color: "rgba(255,255,255,.58)", background: "rgba(8,13,28,.45)", padding: "2px 7px", borderRadius: 9 }}>
        {bottomLabel}
      </div>
    </div>
  );
}

function defaultFlightsEndpoint() {
  if (CFG.flightEndpoint) return CFG.flightEndpoint;
  if (CFG.apiBaseUrl) return `${CFG.apiBaseUrl.replace(/\/$/, "")}/api/flights/live`;
  return "/api/flights/live";
}

function defaultTrainsEndpoint() {
  if (CFG.trainEndpoint) return CFG.trainEndpoint;
  if (CFG.apiBaseUrl) return `${CFG.apiBaseUrl.replace(/\/$/, "")}/api/trains/india/live`;
  return "/api/trains/india/live";
}

/* ─── WORLDWIDE FLIGHT FETCHER ─── */
async function fetchFlights(query = "") {
  const customEndpoint = defaultFlightsEndpoint();
  let flights = [];
  if (customEndpoint) {
    const json = await httpGetJson(withQuery(customEndpoint, { query, scope: "worldwide", live: 1 }));
    const raw = Array.isArray(json) ? json : (Array.isArray(json?.data) ? json.data : []);
    flights = raw.map(normalizeFlightRecord);
  } else if (CFG.aviationstackKey) {
    flights = await fetchFlightsFromAviationstack(query);
  } else {
    throw new Error("Live flight source is not configured. Set VITE_FLIGHT_LIVE_ENDPOINT or VITE_AVIATIONSTACK_API_KEY.");
  }

  const filtered = query
    ? flights.filter(f => uiFilter(query, f, ["id", "airline", "from", "to", "fromCity", "toCity", "fromState", "toState", "fromCountry", "toCountry"]))
    : flights;
  return enrichFlightPrices(filtered);
}

/* ─── INDIA TRAIN FETCHER ─── */
async function fetchTrains(query = "") {
  const endpoint = defaultTrainsEndpoint();
  const json = await httpGetJson(withQuery(endpoint, { query, country: "IN", live: 1 }));
  const raw = Array.isArray(json) ? json : (Array.isArray(json?.data) ? json.data : []);
  const trains = raw.map(normalizeTrainRecord).filter(t => isInIndia(t.lat, t.lng));
  const filtered = query
    ? trains.filter(t => {
        const stationHit = (t.stations || []).some(s =>
          `${s?.code ?? ""}`.toLowerCase().includes(query.toLowerCase()) ||
          `${s?.name ?? ""}`.toLowerCase().includes(query.toLowerCase())
        );
        return stationHit || uiFilter(query, t, ["id", "name", "from", "to", "fromCity", "toCity", "currentStation", "nextStation"]);
      })
    : trains;
  return filtered;
}

/* ═══════════════════════════════════════════════════════════════
   VISUAL HELPERS
═══════════════════════════════════════════════════════════════ */
const S_COLOR = {
  "On Time":"#22c55e","Scheduled":"#94a3b8","Boarding":"#a78bfa","In Flight":"#38bdf8",
  "Landed":"#64748b","Delayed":"#f59e0b","Diverted":"#f97316","Cancelled":"#ef4444",
  "Running Late":"#f59e0b","Arrived":"#64748b","Departed":"#38bdf8","Rescheduled":"#f97316",
};
const S_BG = {
  "On Time":"rgba(34,197,94,.12)","Scheduled":"rgba(148,163,184,.1)","Boarding":"rgba(167,139,250,.13)",
  "In Flight":"rgba(56,189,248,.12)","Landed":"rgba(100,116,139,.1)","Delayed":"rgba(245,158,11,.12)",
  "Diverted":"rgba(249,115,22,.12)","Cancelled":"rgba(239,68,68,.12)",
  "Running Late":"rgba(245,158,11,.12)","Arrived":"rgba(100,116,139,.1)",
  "Departed":"rgba(56,189,248,.12)","Rescheduled":"rgba(249,115,22,.12)",
};
const sc = s => S_COLOR[s] || "#94a3b8";
const sb = s => S_BG[s] || "rgba(148,163,184,.1)";

function Badge({ status, delayMins = 0 }) {
  const label = delayMins > 0 && (status === "Delayed" || status === "Running Late")
    ? `${status === "Running Late" ? "LATE" : "DELAYED"} +${delayMins}m`
    : (status || "").toUpperCase();
  return (
    <span style={{
      padding: "3px 10px", borderRadius: 20, fontSize: 10, fontWeight: 700,
      letterSpacing: ".07em", background: sb(status), color: sc(status), whiteSpace: "nowrap",
    }}>{label}</span>
  );
}

function Arc({ pct = 0, size = 56, color = "#c9a84c", stroke = 5 }) {
  const r = (size - stroke * 2) / 2;
  const c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} style={{ transform: "rotate(-90deg)", flexShrink: 0 }}>
      <circle cx={size/2} cy={size/2} r={r} fill="none" stroke="rgba(255,255,255,.07)" strokeWidth={stroke}/>
      <circle cx={size/2} cy={size/2} r={r} fill="none" stroke={color} strokeWidth={stroke}
        strokeDasharray={`${Math.max(0,(pct/100)*c)} ${c}`} strokeLinecap="round"
        style={{ transition: "stroke-dasharray .9s ease" }}/>
    </svg>
  );
}

function FlightArc({ pct = 0 }) {
  const p = Math.max(0, Math.min(100, pct));
  const px = 22 + (p / 100) * 236;
  const py = 58 - Math.sin((p / 100) * Math.PI) * 40;
  return (
    <svg viewBox="0 0 280 72" style={{ width: "100%", height: 72 }}>
      <defs>
        <linearGradient id="flg" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#c9a84c" stopOpacity=".18"/>
          <stop offset="100%" stopColor="#c9a84c"/>
        </linearGradient>
      </defs>
      <path d="M22,58 Q141,10 258,58" fill="none" stroke="rgba(201,168,76,.14)" strokeWidth="1.5" strokeDasharray="5 6"/>
      {p > 1 && (
        <path
          d={`M22,58 Q${22+(p/100)*59.5},${58-Math.sin((p/200)*Math.PI)*40} ${px},${py}`}
          fill="none" stroke="url(#flg)" strokeWidth="2.5" strokeLinecap="round"/>
      )}
      <circle cx="22" cy="58" r="4" fill="#c9a84c" opacity=".85"/>
      <circle cx="258" cy="58" r="4" fill="#c9a84c" opacity=".22"/>
      <text x={px} y={py - 11} fontSize="15" textAnchor="middle"
        style={{ filter: "drop-shadow(0 0 5px rgba(201,168,76,.75))" }}>✈</text>
    </svg>
  );
}

function TrainLine({ stations = [], pct = 0 }) {
  const n = Math.max(stations.length, 2);
  const pts = Array.from({ length: n }, (_, i) => [22 + (i / (n - 1)) * 236, 36]);
  const passed = Math.round((pct / 100) * (n - 1));
  return (
    <svg viewBox="0 0 280 72" style={{ width: "100%", height: 72 }}>
      <polyline points={pts.map(p => p.join(",")).join(" ")} fill="none" stroke="rgba(201,168,76,.14)" strokeWidth="2"/>
      {pts.slice(0, passed).map((p, i) => (
        <line key={i} x1={p[0]} y1={p[1]} x2={pts[i+1][0]} y2={pts[i+1][1]}
          stroke="#c9a84c" strokeWidth="2.5" opacity=".7"/>
      ))}
      {pts.map((p, i) => (
        <g key={i}>
          <circle cx={p[0]} cy={p[1]} r={i === passed ? 6 : 4}
            fill={i <= passed ? "#c9a84c" : "rgba(201,168,76,.2)"}
            stroke={i === passed ? "white" : "none"} strokeWidth="2"/>
          <text x={p[0]} y={p[1]+16} fontSize="7" fill="rgba(255,255,255,.38)" textAnchor="middle">
            {stations[i]?.code || ""}
          </text>
        </g>
      ))}
      {pts[passed] && (
        <text x={pts[passed][0]} y={pts[passed][1]-13} fontSize="15" textAnchor="middle">🚆</text>
      )}
    </svg>
  );
}

function Skeleton() {
  return (
    <div style={{ background: "rgba(255,255,255,.025)", border: "1px solid rgba(255,255,255,.05)", borderRadius: 18, padding: "22px 26px", position: "relative", overflow: "hidden" }}>
      <div style={{ position: "absolute", inset: 0, background: "linear-gradient(90deg,transparent,rgba(255,255,255,.04),transparent)", backgroundSize: "200% 100%", animation: "shimmer 1.6s infinite" }}/>
      {[72, 52, 88, 38, 60].map((w, i) => (
        <div key={i} style={{ height: 11, background: "rgba(255,255,255,.07)", borderRadius: 6, width: `${w}%`, marginBottom: 13 }}/>
      ))}
    </div>
  );
}

function TimeLeft({ mins }) {
  if (!mins || mins <= 0) return <span style={{ color: "#4ade80" }}>Arrived</span>;
  const h = Math.floor(mins / 60), m = mins % 60;
  return <span>{h > 0 ? `${h}h ` : ""}{m}m left</span>;
}

/* ═══════════════════════════════════════════════════════════════
   FLIGHT CARD
═══════════════════════════════════════════════════════════════ */
function FlightCard({ f, onClick }) {
  return (
    <div onClick={() => onClick(f)} style={{
      background: "linear-gradient(145deg,rgba(255,255,255,.036) 0%,rgba(255,255,255,.008) 100%)",
      border: "1px solid rgba(201,168,76,.12)", borderRadius: 18, padding: "20px 24px",
      cursor: "pointer", transition: "all .22s ease",
    }}
      onMouseEnter={e => { e.currentTarget.style.border = "1px solid rgba(201,168,76,.48)"; e.currentTarget.style.transform = "translateY(-2px)"; e.currentTarget.style.boxShadow = "0 18px 52px rgba(0,0,0,.46)"; }}
      onMouseLeave={e => { e.currentTarget.style.border = "1px solid rgba(201,168,76,.12)"; e.currentTarget.style.transform = "none"; e.currentTarget.style.boxShadow = "none"; }}>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 14 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ width: 38, height: 38, borderRadius: 10, background: "rgba(201,168,76,.1)", border: "1px solid rgba(201,168,76,.22)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 900, color: "#c9a84c", fontFamily: "monospace" }}>
            {(f.iata || f.id || "").slice(0, 2).toUpperCase()}
          </div>
          <div>
            <div style={{ fontSize: 10, color: "rgba(255,255,255,.38)", letterSpacing: ".1em" }}>{f.airline}</div>
            <div style={{ fontSize: 18, fontWeight: 800, color: "#c9a84c", fontFamily: "'Space Mono',monospace" }}>{f.id}</div>
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", justifyContent: "flex-end" }}>
          <span style={{ fontSize: 14, fontWeight: 700, color: "#e2e8f0" }}>{formatUsd(f.priceUSD)}</span>
          <Badge status={f.status} delayMins={f.delayMins}/>
        </div>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
        <div style={{ minWidth: 64 }}>
          <div style={{ fontSize: 26, fontWeight: 900, color: "white", fontFamily: "'Space Mono',monospace", lineHeight: 1 }}>{f.scheduledDep}</div>
          <div style={{ fontSize: 13, fontWeight: 700, color: "rgba(255,255,255,.72)", marginTop: 3 }}>{f.from}</div>
          <div style={{ fontSize: 10, color: "rgba(255,255,255,.35)" }}>{f.fromCity}</div>
          <div style={{ fontSize: 9, color: "rgba(255,255,255,.2)" }}>{f.fromCountry}</div>
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <FlightArc pct={f.progress || 0}/>
          <div style={{ textAlign: "center", fontSize: 11, color: "#c9a84c", fontWeight: 600, marginTop: -5 }}>
            {f.duration} · {f.distanceKm?.toLocaleString()} km
          </div>
        </div>
        <div style={{ minWidth: 64, textAlign: "right" }}>
          <div style={{ fontSize: 26, fontWeight: 900, color: "white", fontFamily: "'Space Mono',monospace", lineHeight: 1 }}>{f.scheduledArr}</div>
          <div style={{ fontSize: 13, fontWeight: 700, color: "rgba(255,255,255,.72)", marginTop: 3 }}>{f.to}</div>
          <div style={{ fontSize: 10, color: "rgba(255,255,255,.35)" }}>{f.toCity}</div>
          <div style={{ fontSize: 9, color: "rgba(255,255,255,.2)" }}>{f.toCountry}</div>
        </div>
      </div>

      <div style={{ display: "flex", gap: 14, paddingTop: 12, borderTop: "1px solid rgba(255,255,255,.055)", flexWrap: "wrap" }}>
        <span style={{ fontSize: 11, color: "rgba(255,255,255,.32)" }}>✈ <span style={{ color: "rgba(255,255,255,.6)" }}>{f.aircraft}</span></span>
        <span style={{ fontSize: 11, color: "rgba(255,255,255,.32)" }}>🛫 Gate <span style={{ color: "white" }}>{f.gate}</span></span>
        <span style={{ fontSize: 11, color: "rgba(255,255,255,.32)" }}>🌿 <span style={{ color: "#4ade80" }}>{f.carbonKg} kg CO₂</span></span>
        {f.minsToArrival > 0 && <span style={{ fontSize: 11, color: "rgba(255,255,255,.32)" }}>⏳ <span style={{ color: "#c9a84c" }}><TimeLeft mins={f.minsToArrival}/></span></span>}
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════
   TRAIN CARD
═══════════════════════════════════════════════════════════════ */
function TrainCard({ t, onClick }) {
  const effStatus = t.delayMins > 0 ? "Running Late" : t.status;
  return (
    <div onClick={() => onClick(t)} style={{
      background: "linear-gradient(145deg,rgba(255,255,255,.036) 0%,rgba(255,255,255,.008) 100%)",
      border: "1px solid rgba(201,168,76,.12)", borderRadius: 18, padding: "20px 24px",
      cursor: "pointer", transition: "all .22s ease",
    }}
      onMouseEnter={e => { e.currentTarget.style.border = "1px solid rgba(201,168,76,.48)"; e.currentTarget.style.transform = "translateY(-2px)"; e.currentTarget.style.boxShadow = "0 18px 52px rgba(0,0,0,.46)"; }}
      onMouseLeave={e => { e.currentTarget.style.border = "1px solid rgba(201,168,76,.12)"; e.currentTarget.style.transform = "none"; e.currentTarget.style.boxShadow = "none"; }}>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 14 }}>
        <div>
          <div style={{ fontSize: 10, color: "rgba(255,255,255,.32)", letterSpacing: ".1em" }}>#{t.id} · {t.trainType} · {t.zone}</div>
          <div style={{ fontSize: 18, fontWeight: 800, color: "white", marginTop: 3, letterSpacing: "-.01em" }}>{t.name}</div>
        </div>
        <Badge status={effStatus} delayMins={t.delayMins}/>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
        <div style={{ minWidth: 58 }}>
          <div style={{ fontSize: 23, fontWeight: 900, color: "white", fontFamily: "'Space Mono',monospace", lineHeight: 1 }}>{t.departure}</div>
          <div style={{ fontSize: 12, fontWeight: 700, color: "rgba(255,255,255,.68)", marginTop: 3 }}>{t.from}</div>
          <div style={{ fontSize: 10, color: "rgba(255,255,255,.32)" }}>{t.fromCity}</div>
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <TrainLine stations={t.stations || []} pct={t.progress || 0}/>
          <div style={{ textAlign: "center", fontSize: 11, color: "#c9a84c", fontWeight: 600, marginTop: -5 }}>{t.duration} · {t.distance}</div>
        </div>
        <div style={{ minWidth: 58, textAlign: "right" }}>
          <div style={{ fontSize: 23, fontWeight: 900, color: "white", fontFamily: "'Space Mono',monospace", lineHeight: 1 }}>{t.arrival}</div>
          <div style={{ fontSize: 12, fontWeight: 700, color: "rgba(255,255,255,.68)", marginTop: 3 }}>{t.to}</div>
          <div style={{ fontSize: 10, color: "rgba(255,255,255,.32)" }}>{t.toCity}</div>
        </div>
      </div>

      <div style={{ display: "flex", gap: 14, paddingTop: 12, borderTop: "1px solid rgba(255,255,255,.055)", flexWrap: "wrap" }}>
        <span style={{ fontSize: 11, color: "rgba(255,255,255,.32)" }}>📍 <span style={{ color: "white" }}>{t.currentStation}</span></span>
        <span style={{ fontSize: 11, color: "rgba(255,255,255,.32)" }}>→ <span style={{ color: "rgba(255,255,255,.55)" }}>{t.nextStation}</span></span>
        {t.minsToArrival > 0 && <span style={{ fontSize: 11, color: "rgba(255,255,255,.32)" }}>⏳ <span style={{ color: "#c9a84c" }}><TimeLeft mins={t.minsToArrival}/></span></span>}
        <span style={{ fontSize: 11, color: "rgba(255,255,255,.32)" }}>{(t.classes || []).map(c => <span key={c} style={{ color: "#c9a84c", marginRight: 5 }}>{c}</span>)}</span>
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════
   FLIGHT DETAIL MODAL
═══════════════════════════════════════════════════════════════ */
function FlightModal({ f, onClose }) {
  const [tab, setTab] = useState("overview");
  const [depWeatherLive, setDepWeatherLive] = useState("");
  const [arrWeatherLive, setArrWeatherLive] = useState("");
  const ml = f?.minsToArrival || 0;
  const hl = Math.floor(ml / 60), ml2 = ml % 60;

  useEffect(() => {
    if (!f) return;
    let mounted = true;
    setDepWeatherLive(f.weatherDep || "Loading weather...");
    setArrWeatherLive(f.weatherArr || "Loading weather...");
    (async () => {
      try {
        const [dw, aw] = await Promise.all([
          fetchLiveWeather(f.originLat, f.originLng),
          fetchLiveWeather(f.destLat, f.destLng),
        ]);
        if (mounted) {
          setDepWeatherLive(dw);
          setArrWeatherLive(aw);
        }
      } catch {
        if (mounted) {
          setDepWeatherLive(f.weatherDep || "Weather unavailable");
          setArrWeatherLive(f.weatherArr || "Weather unavailable");
        }
      }
    })();
    return () => { mounted = false; };
  }, [f]);

  if (!f) return null;

  return (
    <div onClick={e => e.target === e.currentTarget && onClose()}
      style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,.84)", backdropFilter: "blur(10px)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div style={{ width: "min(680px,100%)", maxHeight: tab === "details" ? "none" : "90vh", overflowY: tab === "details" ? "hidden" : "auto", background: "linear-gradient(170deg,#080d1c,#0b1226)", border: "1px solid rgba(201,168,76,.28)", borderRadius: 24, boxShadow: "0 50px 140px rgba(0,0,0,.85)" }}>

        {/* Modal header */}
        <div style={{ background: "linear-gradient(135deg,rgba(201,168,76,.13),rgba(201,168,76,.04))", padding: "26px 30px 0", borderRadius: "24px 24px 0 0" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 20 }}>
            <div>
              <div style={{ fontSize: 11, color: "rgba(255,255,255,.4)", letterSpacing: ".14em" }}>{f.airline} · {f.aircraft}</div>
              <div style={{ fontSize: 32, fontWeight: 900, color: "#c9a84c", fontFamily: "'Space Mono',monospace" }}>{f.id}</div>
            </div>
            <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
              <Badge status={f.status} delayMins={f.delayMins}/>
              <button onClick={onClose} style={{ width: 34, height: 34, borderRadius: "50%", border: "1px solid rgba(255,255,255,.14)", background: "rgba(255,255,255,.06)", color: "rgba(255,255,255,.7)", cursor: "pointer", fontSize: 17, display: "flex", alignItems: "center", justifyContent: "center" }}>✕</button>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 14, marginBottom: 20 }}>
            <div>
              <div style={{ fontSize: 36, fontWeight: 900, color: "white", fontFamily: "'Space Mono',monospace", lineHeight: 1 }}>{f.from}</div>
              <div style={{ fontSize: 12, color: "rgba(255,255,255,.5)", marginTop: 3 }}>{f.fromCity}</div>
              <div style={{ fontSize: 10, color: "rgba(255,255,255,.28)" }}>{f.fromCountry}</div>
              <div style={{ fontSize: 26, fontWeight: 800, color: "#c9a84c", marginTop: 6, fontFamily: "'Space Mono',monospace" }}>{f.scheduledDep}</div>
            </div>
            <div style={{ flex: 1 }}>
              <FlightArc pct={f.progress || 0}/>
              <div style={{ textAlign: "center", color: "#c9a84c", fontSize: 13, fontWeight: 600, marginTop: -5 }}>⏱ {f.duration}</div>
              <div style={{ textAlign: "center", color: "rgba(255,255,255,.32)", fontSize: 11, marginTop: 2 }}>
                {f.progress}% flown · {f.distanceKm?.toLocaleString()} km
              </div>
            </div>
            <div style={{ textAlign: "right" }}>
              <div style={{ fontSize: 36, fontWeight: 900, color: "white", fontFamily: "'Space Mono',monospace", lineHeight: 1 }}>{f.to}</div>
              <div style={{ fontSize: 12, color: "rgba(255,255,255,.5)", marginTop: 3 }}>{f.toCity}</div>
              <div style={{ fontSize: 10, color: "rgba(255,255,255,.28)" }}>{f.toCountry}</div>
              <div style={{ fontSize: 26, fontWeight: 800, color: f.delayMins > 0 ? "#f59e0b" : "#c9a84c", marginTop: 6, fontFamily: "'Space Mono',monospace" }}>{f.actualArr}</div>
            </div>
          </div>

          <div style={{ display: "flex", borderBottom: "1px solid rgba(255,255,255,.08)" }}>
            {["overview","live","emissions","weather"].map(t => (
              <button key={t} onClick={() => setTab(t)} style={{
                padding: "9px 18px", border: "none", background: "none", cursor: "pointer", fontSize: 12,
                fontWeight: 600, letterSpacing: ".06em", textTransform: "capitalize",
                color: tab === t ? "#c9a84c" : "rgba(255,255,255,.38)",
                borderBottom: tab === t ? "2px solid #c9a84c" : "2px solid transparent",
                transition: "all .18s ease", fontFamily: "inherit",
              }}>{t}</button>
            ))}
          </div>
        </div>

        <div style={{ padding: "20px 24px 24px" }}>
          {tab === "overview" && (
            <div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(4,minmax(0,1fr))", gap: 10, marginBottom: 12 }}>
                {[
                  { icon: "🛫", l: "Gate", v: f.gate },
                  { icon: "🏛", l: "Terminal", v: f.terminal },
                  { icon: "💺", l: "Class", v: f.cabinClass },
                  { icon: "🪑", l: "Seats Left", v: f.seatsLeft },
                  { icon: "✈", l: "Aircraft", v: (f.aircraft || "").split(" ").slice(0,2).join(" ") },
                  { icon: "💵", l: "Price", v: formatUsd(f.priceUSD) },
                ].map((x, i) => (
                  <div key={i} style={{ background: "rgba(255,255,255,.03)", border: "1px solid rgba(255,255,255,.07)", borderRadius: 10, padding: "10px 11px" }}>
                    <div style={{ fontSize: 18, marginBottom: 6 }}>{x.icon}</div>
                    <div style={{ fontSize: 10, color: "rgba(255,255,255,.36)", marginBottom: 2 }}>{x.l}</div>
                    <div style={{ fontSize: 14, fontWeight: 700, color: "white", lineHeight: 1.25 }}>{x.v}</div>
                  </div>
                ))}
                <div style={{ background: "rgba(255,255,255,.03)", border: "1px solid rgba(255,255,255,.07)", borderRadius: 10, padding: "10px 11px", gridColumn: "span 2" }}>
                  <div style={{ fontSize: 10, color: "rgba(255,255,255,.36)", letterSpacing: ".1em", marginBottom: 8 }}>AMENITIES</div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {(f.amenities || []).map((a, i) => (
                    <span key={i} style={{ padding: "4px 10px", background: "rgba(201,168,76,.09)", border: "1px solid rgba(201,168,76,.24)", borderRadius: 20, fontSize: 11, color: "#c9a84c" }}>
                      {{"WiFi":"📶","Meals":"🍽","Lounge":"🛋","USB":"🔌","Entertainment":"🎬","Blanket":"🛏","Bar":"🥂"}[a]||"✓"} {a}
                    </span>
                  ))}
                  </div>
                </div>
              </div>
              {f.delayMins > 0 && (
                <div style={{ background: "rgba(245,158,11,.08)", border: "1px solid rgba(245,158,11,.22)", borderRadius: 12, padding: "13px 17px" }}>
                  <div style={{ fontSize: 11, color: "#f59e0b", fontWeight: 700, marginBottom: 4 }}>⚠ DELAY NOTICE</div>
                  <div style={{ fontSize: 13, color: "rgba(255,255,255,.65)" }}>
                    Flight delayed by <strong style={{ color: "#f59e0b" }}>{f.delayMins} minutes</strong>. New arrival: <strong style={{ color: "#f59e0b" }}>{f.actualArr}</strong>
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === "live" && (
            <div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(280px,1fr))", gap: 10, marginBottom: 10 }}>
                <div style={{ background: "linear-gradient(135deg,rgba(56,189,248,.1),rgba(56,189,248,.04))", border: "1px solid rgba(56,189,248,.2)", borderRadius: 16, padding: 16 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
                    <div style={{ width: 8, height: 8, borderRadius: "50%", background: "#22c55e", animation: "pulse 1.2s infinite" }}/>
                    <span style={{ fontSize: 11, color: "#22c55e", fontWeight: 700, letterSpacing: ".1em" }}>LIVE TRACKING</span>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                    {[
                      { l: "Altitude", v: f.altitude, c: "#38bdf8" },
                      { l: "Ground Speed", v: f.speed, c: "#38bdf8" },
                      { l: "Latitude", v: `${f.lat}°`, c: "#c9a84c" },
                      { l: "Longitude", v: `${f.lng}°`, c: "#c9a84c" },
                    ].map((x, i) => (
                      <div key={i}>
                        <div style={{ fontSize: 10, color: "rgba(255,255,255,.36)" }}>{x.l}</div>
                        <div style={{ fontSize: 18, fontWeight: 800, color: x.c, fontFamily: "'Space Mono',monospace", marginTop: 3 }}>{x.v}</div>
                      </div>
                    ))}
                  </div>
                </div>

                <div style={{ background: "rgba(255,255,255,.03)", border: "1px solid rgba(255,255,255,.07)", borderRadius: 14, padding: 14 }}>
                  <div style={{ fontSize: 10, color: "rgba(255,255,255,.36)", letterSpacing: ".1em", marginBottom: 14 }}>JOURNEY PROGRESS</div>
                  <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 10 }}>
                    <Arc pct={f.progress || 0} size={52}/>
                    <div>
                      <div style={{ fontSize: 24, fontWeight: 800, color: "white" }}>{f.progress}% complete</div>
                      <div style={{ fontSize: 13, color: "rgba(255,255,255,.42)", marginTop: 3 }}>{f.duration} total journey</div>
                      <div style={{ fontSize: 13, color: "#c9a84c", marginTop: 3 }}>
                        {hl > 0 ? `${hl}h ` : ""}{ml2}m remaining to {f.toCity}
                      </div>
                    </div>
                  </div>
                  <div style={{ height: 6, background: "rgba(255,255,255,.07)", borderRadius: 3, overflow: "hidden" }}>
                    <div style={{ height: "100%", width: `${f.progress || 0}%`, background: "linear-gradient(90deg,#c9a84c,#f5d376)", borderRadius: 3, transition: "width .9s ease" }}/>
                  </div>
                </div>
              </div>

              <LiveMap
                currentLat={f.lat}
                currentLng={f.lng}
                fromLat={f.originLat}
                fromLng={f.originLng}
                toLat={f.destLat}
                toLng={f.destLng}
                markerEmoji="✈"
                bottomLabel="Live flight map"
              />
            </div>
          )}

          {tab === "emissions" && (
            <div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 12 }}>
                <div style={{ background: "linear-gradient(135deg,rgba(34,197,94,.1),rgba(34,197,94,.03))", border: "1px solid rgba(34,197,94,.2)", borderRadius: 16, padding: 16, textAlign: "center", display: "flex", flexDirection: "column", justifyContent: "center" }}>
                  <div style={{ fontSize: 34, marginBottom: 4 }}>🌿</div>
                  <div style={{ fontSize: 52, fontWeight: 900, color: "#4ade80", fontFamily: "'Space Mono',monospace", lineHeight: 1 }}>{f.carbonKg}<span style={{ fontSize: 20 }}> kg</span></div>
                  <div style={{ fontSize: 14, color: "rgba(255,255,255,.48)", marginTop: 4 }}>CO₂ equivalent · per passenger seat</div>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  {[
                    { icon: "🚗", l: "vs Driving", v: `${Math.abs(Math.round(f.carbonKg*0.28))}kg ${f.carbonKg>80?"less":"more"}`, c: f.carbonKg>80?"#4ade80":"#f87171" },
                    { icon: "🚆", l: "vs Train", v: `+${Math.round(f.carbonKg*1.85)}kg more`, c: "#f87171" },
                    { icon: "🌳", l: "Trees to offset", v: `${Math.ceil(f.carbonKg/21)} trees/yr`, c: "#c9a84c" },
                    { icon: "💳", l: "Offset cost", v: `~$${Math.round(f.carbonKg*.014)}`, c: "white" },
                  ].map((x, i) => (
                    <div key={i} style={{ background: "rgba(255,255,255,.03)", border: "1px solid rgba(255,255,255,.07)", borderRadius: 12, padding: 12 }}>
                      <div style={{ fontSize: 18, marginBottom: 6 }}>{x.icon}</div>
                      <div style={{ fontSize: 10, color: "rgba(255,255,255,.36)" }}>{x.l}</div>
                      <div style={{ fontSize: 17, fontWeight: 700, color: x.c, marginTop: 4 }}>{x.v}</div>
                    </div>
                  ))}
                </div>
              </div>
              <div style={{ background: "rgba(255,255,255,.03)", border: "1px solid rgba(255,255,255,.07)", borderRadius: 12, padding: 12 }}>
                <div style={{ fontSize: 10, color: "rgba(255,255,255,.36)", letterSpacing: ".1em", marginBottom: 10 }}>EMISSION SOURCES</div>
                {[{l:"Fuel combustion",p:68},{l:"Contrails & altitude effects",p:22},{l:"Aircraft manufacturing",p:7},{l:"Ground ops",p:3}].map((x, i) => (
                  <div key={i} style={{ marginBottom: 8 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "rgba(255,255,255,.52)", marginBottom: 4 }}>
                      <span>{x.l}</span><span>{x.p}%</span>
                    </div>
                    <div style={{ height: 4, background: "rgba(255,255,255,.07)", borderRadius: 2 }}>
                      <div style={{ height: "100%", width: `${x.p}%`, background: "linear-gradient(90deg,#4ade80,#22c55e)", borderRadius: 2 }}/>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === "weather" && (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
              {[
                { title: "Departure", city: `${f.fromCity}, ${f.fromCountry}`, weather: depWeatherLive, icon: "🛫" },
                { title: "Arrival", city: `${f.toCity}, ${f.toCountry}`, weather: arrWeatherLive, icon: "🛬" },
              ].map((x, i) => (
                <div key={i} style={{ background: "rgba(255,255,255,.03)", border: "1px solid rgba(255,255,255,.07)", borderRadius: 16, padding: 22 }}>
                  <div style={{ fontSize: 30, marginBottom: 10 }}>{x.icon}</div>
                  <div style={{ fontSize: 10, color: "rgba(255,255,255,.36)", letterSpacing: ".1em", marginBottom: 4 }}>{x.title.toUpperCase()}</div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: "white", marginBottom: 10 }}>{x.city}</div>
                  <div style={{ fontSize: 20, color: "#c9a84c", fontWeight: 700 }}>{x.weather}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════
   TRAIN DETAIL MODAL
═══════════════════════════════════════════════════════════════ */
function TrainModal({ t, onClose }) {
  const [tab, setTab] = useState("schedule");
  if (!t) return null;
  const passedIdx = Math.round(((t.progress||0)/100)*((t.stations?.length||2)-1));

  return (
    <div onClick={e => e.target === e.currentTarget && onClose()}
      style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,.84)", backdropFilter: "blur(10px)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div style={{ width: "min(680px,100%)", maxHeight: "90vh", overflowY: "auto", background: "linear-gradient(170deg,#080d1c,#0b1226)", border: "1px solid rgba(201,168,76,.28)", borderRadius: 24, boxShadow: "0 50px 140px rgba(0,0,0,.85)" }}>

        <div style={{ background: "linear-gradient(135deg,rgba(201,168,76,.13),rgba(201,168,76,.04))", padding: "26px 30px 0", borderRadius: "24px 24px 0 0" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 18 }}>
            <div>
              <div style={{ fontSize: 10, color: "rgba(255,255,255,.38)", letterSpacing: ".12em" }}>#{t.id} · {t.trainType} · {t.zone}</div>
              <div style={{ fontSize: 24, fontWeight: 900, color: "white", marginTop: 3, letterSpacing: "-.02em" }}>{t.name}</div>
            </div>
            <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
              <Badge status={t.delayMins>0?"Running Late":t.status} delayMins={t.delayMins}/>
              <button onClick={onClose} style={{ width: 34, height: 34, borderRadius: "50%", border: "1px solid rgba(255,255,255,.14)", background: "rgba(255,255,255,.06)", color: "rgba(255,255,255,.7)", cursor: "pointer", fontSize: 17, display: "flex", alignItems: "center", justifyContent: "center" }}>✕</button>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 14, marginBottom: 20 }}>
            <div>
              <div style={{ fontSize: 32, fontWeight: 900, color: "white", fontFamily: "'Space Mono',monospace", lineHeight: 1 }}>{t.from}</div>
              <div style={{ fontSize: 12, color: "rgba(255,255,255,.48)", marginTop: 3 }}>{t.fromCity}</div>
              <div style={{ fontSize: 24, fontWeight: 800, color: "#c9a84c", marginTop: 5, fontFamily: "'Space Mono',monospace" }}>{t.departure}</div>
            </div>
            <div style={{ flex: 1 }}>
              <TrainLine stations={t.stations||[]} pct={t.progress||0}/>
              <div style={{ textAlign: "center", color: "#c9a84c", fontSize: 12, fontWeight: 600, marginTop: -5 }}>⏱ {t.duration} · {t.distance}</div>
              {t.minsToArrival>0 && <div style={{ textAlign: "center", color: "rgba(255,255,255,.32)", fontSize: 11, marginTop: 2 }}><TimeLeft mins={t.minsToArrival}/> to {t.toCity}</div>}
            </div>
            <div style={{ textAlign: "right" }}>
              <div style={{ fontSize: 32, fontWeight: 900, color: "white", fontFamily: "'Space Mono',monospace", lineHeight: 1 }}>{t.to}</div>
              <div style={{ fontSize: 12, color: "rgba(255,255,255,.48)", marginTop: 3 }}>{t.toCity}</div>
              <div style={{ fontSize: 24, fontWeight: 800, color: t.delayMins>0?"#f59e0b":"#c9a84c", marginTop: 5, fontFamily: "'Space Mono',monospace" }}>{t.actualArr}</div>
            </div>
          </div>

          <div style={{ display: "flex", borderBottom: "1px solid rgba(255,255,255,.08)" }}>
            {["schedule","live","details"].map(tb => (
              <button key={tb} onClick={() => setTab(tb)} style={{
                padding: "9px 18px", border: "none", background: "none", cursor: "pointer", fontSize: 12,
                fontWeight: 600, letterSpacing: ".06em", textTransform: "capitalize",
                color: tab === tb ? "#c9a84c" : "rgba(255,255,255,.36)",
                borderBottom: tab === tb ? "2px solid #c9a84c" : "2px solid transparent",
                transition: "all .18s ease", fontFamily: "inherit",
              }}>{tb}</button>
            ))}
          </div>
        </div>

        <div style={{ padding: "26px 30px 30px" }}>
          {tab === "schedule" && (
            <div>
              <div style={{ marginBottom: 20 }}>
                <div style={{ fontSize: 10, color: "rgba(255,255,255,.36)", letterSpacing: ".1em", marginBottom: 10 }}>RUNS ON</div>
                <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
                  {["Mon","Tue","Wed","Thu","Fri","Sat","Sun"].map(d => {
                    const on = (t.runDays||[]).includes(d);
                    return (
                      <span key={d} style={{
                        padding: "5px 12px", borderRadius: 20, fontSize: 11, fontWeight: 600,
                        background: on ? "rgba(201,168,76,.12)" : "rgba(255,255,255,.03)",
                        border: `1px solid ${on ? "rgba(201,168,76,.34)" : "rgba(255,255,255,.07)"}`,
                        color: on ? "#c9a84c" : "rgba(255,255,255,.2)",
                      }}>{d}</span>
                    );
                  })}
                </div>
              </div>

              <div style={{ fontSize: 10, color: "rgba(255,255,255,.36)", letterSpacing: ".1em", marginBottom: 14 }}>STATION-BY-STATION SCHEDULE</div>
              {(t.stations||[]).map((s, i) => {
                const isCur = s.status === "At Station";
                const isPast = s.status === "Departed";
                return (
                  <div key={i} style={{ display: "flex" }}>
                    <div style={{ width: 36, display: "flex", flexDirection: "column", alignItems: "center", flexShrink: 0 }}>
                      <div style={{
                        width: isCur ? 14 : 9, height: isCur ? 14 : 9,
                        borderRadius: "50%", marginTop: 16, flexShrink: 0, zIndex: 1,
                        background: isCur||isPast ? "#c9a84c" : "rgba(201,168,76,.2)",
                        border: isCur ? "2px solid white" : "none",
                        boxShadow: isCur ? "0 0 14px rgba(201,168,76,.75)" : "none",
                        transition: "all .3s",
                      }}/>
                      {i < (t.stations.length-1) && (
                        <div style={{ width: 2, flex: 1, minHeight: 32, marginBlock: 2, background: isPast ? "rgba(201,168,76,.44)" : "rgba(255,255,255,.07)" }}/>
                      )}
                    </div>
                    <div style={{
                      flex: 1, padding: "12px 12px 12px 8px", marginBottom: 4, borderRadius: 10,
                      background: isCur ? "rgba(201,168,76,.06)" : "transparent",
                      border: isCur ? "1px solid rgba(201,168,76,.18)" : "1px solid transparent",
                    }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                        <div>
                          <div style={{ fontSize: 10, color: isCur ? "#c9a84c" : "rgba(255,255,255,.32)", letterSpacing: ".09em" }}>
                            {s.code}{isCur && " · 🔴 CURRENT"}
                          </div>
                          <div style={{ fontSize: 14, fontWeight: 700, color: isPast ? "rgba(255,255,255,.55)" : "white", marginTop: 2 }}>{s.name}</div>
                          <div style={{ fontSize: 10, color: "rgba(255,255,255,.26)", marginTop: 2 }}>
                            Day {s.day} · Pf {s.platform} · {s.distanceFromOrigin} km{s.haltMins > 0 ? ` · ${s.haltMins}min halt` : ""}
                          </div>
                        </div>
                        <div style={{ textAlign: "right", flexShrink: 0, marginLeft: 10 }}>
                          <div style={{ fontSize: 10, color: "rgba(255,255,255,.32)" }}>Sch Arr / Dep</div>
                          <div style={{ fontSize: 12, fontWeight: 700, color: "#c9a84c", fontFamily: "'Space Mono',monospace", marginTop: 2 }}>
                            {s.scheduledArr} / {s.scheduledDep}
                          </div>
                          <div style={{ fontSize: 10, color: "rgba(255,255,255,.32)", marginTop: 4 }}>Act Arr / Dep</div>
                          <div style={{ fontSize: 12, fontWeight: 700, color: "white", fontFamily: "'Space Mono',monospace", marginTop: 2 }}>
                            {s.actualArr || "—"} / {s.actualDep || "—"}
                          </div>
                          {t.delayMins > 0 && s.status === "Upcoming" && (
                            <div style={{ fontSize: 10, color: "#f59e0b", marginTop: 2 }}>+{t.delayMins}m late</div>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {tab === "live" && (
            <div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(2,minmax(0,1fr))", gap: 10, marginBottom: 14 }}>
                <div style={{ background: "linear-gradient(135deg,rgba(56,189,248,.1),rgba(56,189,248,.04))", border: "1px solid rgba(56,189,248,.2)", borderRadius: 16, padding: 22 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
                    <div style={{ width: 8, height: 8, borderRadius: "50%", background: "#22c55e", animation: "pulse 1.2s infinite" }}/>
                    <span style={{ fontSize: 11, color: "#22c55e", fontWeight: 700, letterSpacing: ".1em" }}>LIVE RUNNING STATUS</span>
                  </div>
                  <div style={{ fontSize: 20, fontWeight: 800, color: "white" }}>{t.currentStation}</div>
                  <div style={{ fontSize: 13, color: "rgba(255,255,255,.48)", marginTop: 4 }}>
                    Next: <span style={{ color: "white" }}>{t.nextStation}</span> in ~{t.minsToNext} min
                  </div>
                  {t.delayMins > 0 && (
                    <div style={{ marginTop: 12, padding: "8px 14px", background: "rgba(245,158,11,.1)", border: "1px solid rgba(245,158,11,.22)", borderRadius: 8, display: "inline-block" }}>
                      <span style={{ fontSize: 12, color: "#f59e0b", fontWeight: 600 }}>
                        ⚠ {t.delayMins} min late{t.delayReason ? ` — ${t.delayReason}` : ""}
                      </span>
                    </div>
                  )}
                </div>

                <div style={{ background: "rgba(255,255,255,.03)", border: "1px solid rgba(255,255,255,.07)", borderRadius: 14, padding: 20 }}>
                  <div style={{ fontSize: 10, color: "rgba(255,255,255,.36)", letterSpacing: ".1em", marginBottom: 14 }}>JOURNEY PROGRESS</div>
                  <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 14 }}>
                    <Arc pct={t.progress||0} size={60}/>
                    <div>
                      <div style={{ fontSize: 24, fontWeight: 800, color: "white" }}>{t.progress}% complete</div>
                      <div style={{ fontSize: 13, color: "rgba(255,255,255,.42)", marginTop: 3 }}>{t.distanceKm} km · ~{Math.round((t.distanceKm||0)*(t.progress||0)/100)} km covered</div>
                      {t.minsToArrival > 0 && <div style={{ fontSize: 13, color: "#c9a84c", marginTop: 3 }}><TimeLeft mins={t.minsToArrival}/> to {t.toCity}</div>}
                    </div>
                  </div>
                  <div style={{ height: 6, background: "rgba(255,255,255,.07)", borderRadius: 3, overflow: "hidden" }}>
                    <div style={{ height: "100%", width: `${t.progress||0}%`, background: "linear-gradient(90deg,#c9a84c,#f5d376)", borderRadius: 3, transition: "width .9s ease" }}/>
                  </div>
                </div>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
                {[
                  { icon: "📍", l: "Latitude", v: `${t.lat}°N` },
                  { icon: "📍", l: "Longitude", v: `${t.lng}°E` },
                  { icon: "🚉", l: "Stops Passed", v: `${passedIdx} / ${(t.stations?.length||2)-1}` },
                ].map((x, i) => (
                  <div key={i} style={{ background: "rgba(255,255,255,.03)", border: "1px solid rgba(255,255,255,.07)", borderRadius: 12, padding: 16, textAlign: "center" }}>
                    <div style={{ fontSize: 20, marginBottom: 6 }}>{x.icon}</div>
                    <div style={{ fontSize: 10, color: "rgba(255,255,255,.36)" }}>{x.l}</div>
                    <div style={{ fontSize: 13, fontWeight: 700, color: "#c9a84c", marginTop: 3 }}>{x.v}</div>
                  </div>
                ))}
              </div>

              <div style={{ marginTop: 14 }}>
                <LiveMap
                  currentLat={t.lat}
                  currentLng={t.lng}
                  fromLat={t.fromLat}
                  fromLng={t.fromLng}
                  toLat={t.toLat}
                  toLng={t.toLng}
                  markerEmoji="🚆"
                  bottomLabel="Live train map"
                />
              </div>
            </div>
          )}

          {tab === "details" && (
            <div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))", gap: 10, marginBottom: 14 }}>
                {[
                  { icon: "🚆", l: "Train No.", v: `#${t.id}` },
                  { icon: "⚡", l: "Category", v: t.trainType },
                  { icon: "🗺", l: "Zone", v: t.zone },
                  { icon: "📏", l: "Total Distance", v: t.distance },
                  { icon: "⏱", l: "Duration", v: t.duration },
                  { icon: "🚉", l: "Stations", v: `${t.stations?.length||0} stops` },
                  { icon: "📅", l: "Frequency", v: t.runDays?.length===7?"Daily":`${t.runDays?.length}×/week` },
                  { icon: "💺", l: "Classes", v: (t.classes||[]).join(", ") },
                ].map((x, i) => (
                  <div key={i} style={{ background: "rgba(255,255,255,.03)", border: "1px solid rgba(255,255,255,.07)", borderRadius: 10, padding: "10px 11px" }}>
                    <div style={{ fontSize: 15, marginBottom: 5 }}>{x.icon}</div>
                    <div style={{ fontSize: 9, color: "rgba(255,255,255,.36)", marginBottom: 2 }}>{x.l}</div>
                    <div style={{ fontSize: 12, fontWeight: 700, color: "white", lineHeight: 1.25 }}>{x.v}</div>
                  </div>
                ))}
              </div>
              <div style={{ background: "rgba(255,255,255,.03)", border: "1px solid rgba(255,255,255,.07)", borderRadius: 12, padding: 14 }}>
                <div style={{ fontSize: 10, color: "rgba(255,255,255,.36)", letterSpacing: ".1em", marginBottom: 12 }}>CLASS GUIDE</div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {(t.classes||[]).map((c, i) => (
                    <div key={i} style={{ padding: "8px 12px", minWidth: 82, background: "rgba(201,168,76,.07)", border: "1px solid rgba(201,168,76,.22)", borderRadius: 10, textAlign: "center" }}>
                      <div style={{ fontSize: 14, fontWeight: 800, color: "#c9a84c" }}>{c}</div>
                      <div style={{ fontSize: 8, color: "rgba(255,255,255,.32)", marginTop: 2 }}>
                        {{"1A":"AC First","2A":"AC 2-Tier","3A":"AC 3-Tier","SL":"Sleeper","CC":"Chair Car","EC":"Exec Chair","GN":"General"}[c]||c}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════
   SEARCH BOX
═══════════════════════════════════════════════════════════════ */
function RouteSearchBox({
  textValue,
  onTextChange,
  fromValue,
  onFromChange,
  toValue,
  onToChange,
  onSearch,
  textPlaceholder,
  fromPlaceholder,
  toPlaceholder,
  loading,
  fromOptions = [],
  toOptions = [],
  fromListId,
  toListId,
}) {
  const inputStyle = {
    width: "100%", padding: "13px 17px 13px 44px",
    background: "rgba(255,255,255,.04)", border: "1px solid rgba(201,168,76,.2)",
    borderRadius: 12, color: "white", fontSize: 14, outline: "none", fontFamily: "inherit",
    transition: "border .2s",
  };

  return (
    <div style={{ display: "grid", gap: 10, marginBottom: 22 }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))", gap: 10 }}>
        <div style={{ position: "relative" }}>
          <span style={{ position: "absolute", left: 15, top: "50%", transform: "translateY(-50%)", fontSize: 16, opacity: .4, pointerEvents: "none" }}>🛫</span>
          <input
            value={fromValue}
            list={fromListId}
            onChange={e => onFromChange(e.target.value)}
            onKeyDown={e => e.key === "Enter" && onSearch()}
            placeholder={fromPlaceholder}
            style={inputStyle}
            onFocus={e => e.target.style.border = "1px solid rgba(201,168,76,.5)"}
            onBlur={e => e.target.style.border = "1px solid rgba(201,168,76,.2)"}
          />
          <datalist id={fromListId}>
            {fromOptions.map(v => <option key={`f-${v}`} value={v} />)}
          </datalist>
        </div>

        <div style={{ position: "relative" }}>
          <span style={{ position: "absolute", left: 15, top: "50%", transform: "translateY(-50%)", fontSize: 16, opacity: .4, pointerEvents: "none" }}>🛬</span>
          <input
            value={toValue}
            list={toListId}
            onChange={e => onToChange(e.target.value)}
            onKeyDown={e => e.key === "Enter" && onSearch()}
            placeholder={toPlaceholder}
            style={inputStyle}
            onFocus={e => e.target.style.border = "1px solid rgba(201,168,76,.5)"}
            onBlur={e => e.target.style.border = "1px solid rgba(201,168,76,.2)"}
          />
          <datalist id={toListId}>
            {toOptions.map(v => <option key={`t-${v}`} value={v} />)}
          </datalist>
        </div>

        <div style={{ position: "relative" }}>
          <span style={{ position: "absolute", left: 15, top: "50%", transform: "translateY(-50%)", fontSize: 16, opacity: .4, pointerEvents: "none" }}>🔍</span>
          <input
            value={textValue}
            onChange={e => onTextChange(e.target.value)}
            onKeyDown={e => e.key === "Enter" && onSearch()}
            placeholder={textPlaceholder}
            style={inputStyle}
            onFocus={e => e.target.style.border = "1px solid rgba(201,168,76,.5)"}
            onBlur={e => e.target.style.border = "1px solid rgba(201,168,76,.2)"}
          />
        </div>

        <button onClick={onSearch} disabled={loading} style={{
          padding: "0 22px", borderRadius: 12, border: "none", cursor: loading ? "wait" : "pointer",
          background: loading ? "rgba(201,168,76,.3)" : "linear-gradient(135deg,#c9a84c,#e8c66d)",
          color: "#080d1c", fontWeight: 800, fontSize: 13, fontFamily: "inherit",
          letterSpacing: ".03em", opacity: loading ? .7 : 1, whiteSpace: "nowrap", transition: "all .2s",
        }}>
          {loading ? "Fetching…" : "Search"}
        </button>
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════
   LIVE STATUS BAR
═══════════════════════════════════════════════════════════════ */
function LiveBar({ lastUpdated, nextIn, loading }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 22, padding: "9px 15px", background: "rgba(255,255,255,.022)", border: "1px solid rgba(255,255,255,.058)", borderRadius: 10 }}>
      <div style={{ width: 7, height: 7, borderRadius: "50%", background: loading ? "#f59e0b" : "#22c55e", animation: "pulse 1.8s infinite", flexShrink: 0 }}/>
      <div style={{ fontSize: 12, color: "rgba(255,255,255,.42)", flex: 1 }}>
        {loading
          ? "Fetching live provider data…"
          : <>Updated <span style={{ color: "rgba(255,255,255,.7)" }}>{lastUpdated}</span> · Next refresh in <span style={{ color: "#c9a84c" }}>{nextIn}s</span></>
        }
      </div>
      <span style={{ fontSize: 10, color: "rgba(255,255,255,.22)" }}>Auto-refresh every {LIVE_REFRESH_MS / 1000}s</span>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════
   FLIGHTS PAGE
═══════════════════════════════════════════════════════════════ */
function FlightsPage() {
  const [flights, setFlights] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [selected, setSelected] = useState(null);
  const [textInput, setTextInput] = useState("");
  const [fromInput, setFromInput] = useState("");
  const [toInput, setToInput] = useState("");
  const [activeFilters, setActiveFilters] = useState({ text: "", from: "", to: "" });
  const [lastUpdated, setLastUpdated] = useState("");
  const [countdown, setCountdown] = useState(LIVE_REFRESH_MS / 1000);
  const refreshRef = useRef(null);
  const cdRef = useRef(null);

  const load = useCallback(async (filters = { text: "", from: "", to: "" }) => {
    setLoading(true); setError(null);
    try {
      const q = `${filters.text} ${filters.from} ${filters.to}`.trim();
      const data = await fetchFlights(q);
      setFlights(Array.isArray(data) ? data : []);
      setLastUpdated(new Date().toLocaleTimeString());
      setCountdown(LIVE_REFRESH_MS / 1000);
    } catch (e) {
      setError(e?.message || "Live data fetch failed. Retrying on next cycle…");
    } finally { setLoading(false); }
  }, []);

  useEffect(() => {
    load(activeFilters);
    clearInterval(refreshRef.current);
    refreshRef.current = setInterval(() => load(activeFilters), LIVE_REFRESH_MS);
    return () => clearInterval(refreshRef.current);
  }, [activeFilters, load]);

  useEffect(() => {
    cdRef.current = setInterval(() => setCountdown(p => p <= 1 ? LIVE_REFRESH_MS / 1000 : p - 1), 1000);
    return () => clearInterval(cdRef.current);
  }, []);

  const fromOptions = useMemo(() => {
    const s = new Set();
    flights.forEach(f => s.add(`${f.fromCity} (${f.from})`));
    return Array.from(s).sort();
  }, [flights]);

  const toOptions = useMemo(() => {
    const s = new Set();
    flights.forEach(f => s.add(`${f.toCity} (${f.to})`));
    return Array.from(s).sort();
  }, [flights]);

  const visibleFlights = useMemo(() => {
    return flights.filter(f => {
      const textOk = !activeFilters.text || uiFilter(activeFilters.text, f, ["id", "airline", "from", "to", "fromCity", "toCity", "fromState", "toState", "fromCountry", "toCountry"]);
      const fromOk = matchRouteToken(activeFilters.from, [f.from, f.fromCity, f.fromState, f.fromCountry, `${f.fromCity} (${f.from})`]);
      const toOk = matchRouteToken(activeFilters.to, [f.to, f.toCity, f.toState, f.toCountry, `${f.toCity} (${f.to})`]);
      return textOk && fromOk && toOk;
    });
  }, [flights, activeFilters]);

  const handleSearch = () => {
    setActiveFilters({
      text: textInput.trim(),
      from: fromInput.trim(),
      to: toInput.trim(),
    });
  };

  return (
    <div style={{ maxWidth: 900, margin: "0 auto", padding: "44px 28px" }}>
      <div style={{ marginBottom: 26 }}>
        <div style={{ fontSize: 11, color: "#c9a84c", letterSpacing: ".15em", marginBottom: 6 }}>🌍 WORLDWIDE FLIGHT TRACKER</div>
        <h2 style={{ fontSize: 30, fontWeight: 900, letterSpacing: "-.02em", marginBottom: 5 }}>Live Flights</h2>
        <p style={{ fontSize: 13, color: "rgba(255,255,255,.38)" }}>Search any flight number, airline, airport, or city — updates every 45 seconds with live delays</p>
      </div>

      <RouteSearchBox
        textValue={textInput}
        onTextChange={setTextInput}
        fromValue={fromInput}
        onFromChange={setFromInput}
        toValue={toInput}
        onToChange={setToInput}
        onSearch={handleSearch}
        textPlaceholder="Flight code / airline / country"
        fromPlaceholder="Departure (e.g. New York (JFK))"
        toPlaceholder="Arrival (e.g. Dubai (DXB))"
        loading={loading}
        fromOptions={fromOptions}
        toOptions={toOptions}
        fromListId="flight-from-list"
        toListId="flight-to-list"
      />

      <LiveBar lastUpdated={lastUpdated} nextIn={countdown} loading={loading}/>

      {error && <div style={{ padding: "12px 17px", background: "rgba(239,68,68,.08)", border: "1px solid rgba(239,68,68,.2)", borderRadius: 12, color: "#f87171", fontSize: 13, marginBottom: 16 }}>{error}</div>}

      <div style={{ display: "grid", gap: 13 }}>
        {loading && !visibleFlights.length
          ? Array.from({ length: 5 }).map((_, i) => <Skeleton key={i}/>)
          : !visibleFlights.length
            ? <div style={{ textAlign: "center", padding: 60, color: "rgba(255,255,255,.28)" }}>
                <div style={{ fontSize: 48, marginBottom: 14 }}>✈️</div>
                <div style={{ fontSize: 15 }}>No flights found for selected departure/arrival filters.</div>
                <div style={{ fontSize: 12, marginTop: 6 }}>Try a different search.</div>
              </div>
            : visibleFlights.map((f, i) => (
                <div key={f.id+i} style={{ animation: "slideUp .35s ease forwards", animationDelay: `${i*.04}s`, opacity: 0 }}>
                  <FlightCard f={f} onClick={setSelected}/>
                </div>
              ))
        }
      </div>

      <FlightModal f={selected} onClose={() => setSelected(null)}/>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════
   TRAINS PAGE
═══════════════════════════════════════════════════════════════ */
function TrainsPage() {
  const [trains, setTrains] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [selected, setSelected] = useState(null);
  const [textInput, setTextInput] = useState("");
  const [fromInput, setFromInput] = useState("");
  const [toInput, setToInput] = useState("");
  const [activeFilters, setActiveFilters] = useState({ text: "", from: "", to: "" });
  const [lastUpdated, setLastUpdated] = useState("");
  const [countdown, setCountdown] = useState(LIVE_REFRESH_MS / 1000);
  const refreshRef = useRef(null);
  const cdRef = useRef(null);

  const load = useCallback(async (filters = { text: "", from: "", to: "" }) => {
    setLoading(true); setError(null);
    try {
      const q = `${filters.text} ${filters.from} ${filters.to}`.trim();
      const data = await fetchTrains(q);
      setTrains(Array.isArray(data) ? data : []);
      setLastUpdated(new Date().toLocaleTimeString());
      setCountdown(LIVE_REFRESH_MS / 1000);
    } catch (e) {
      setError(e?.message || "Live data fetch failed. Retrying on next cycle…");
    } finally { setLoading(false); }
  }, []);

  useEffect(() => {
    load(activeFilters);
    clearInterval(refreshRef.current);
    refreshRef.current = setInterval(() => load(activeFilters), LIVE_REFRESH_MS);
    return () => clearInterval(refreshRef.current);
  }, [activeFilters, load]);

  useEffect(() => {
    cdRef.current = setInterval(() => setCountdown(p => p <= 1 ? LIVE_REFRESH_MS / 1000 : p - 1), 1000);
    return () => clearInterval(cdRef.current);
  }, []);

  const stationOptions = useMemo(() => {
    const s = new Set();
    trains.forEach(t => {
      s.add(`${t.fromCity} (${t.from})`);
      s.add(`${t.toCity} (${t.to})`);
      (t.stations || []).forEach(st => s.add(`${st.name} (${st.code})`));
    });
    return Array.from(s).sort();
  }, [trains]);

  const trainRoutes = useMemo(() => {
    return trains.map((t) => {
      const rawStops = [
        { code: t.from, name: t.fromCity },
        ...((t.stations || []).map((s) => ({ code: s.code, name: s.name }))),
        { code: t.to, name: t.toCity },
      ];
      const seen = new Set();
      const stops = rawStops.filter((s) => {
        const code = str(s?.code, "");
        const name = str(s?.name, "");
        if (!code || !name) return false;
        const key = `${name}|${code}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      return { stops };
    });
  }, [trains]);

  const toOptions = useMemo(() => {
    if (!fromInput.trim()) return stationOptions;
    const out = new Set();
    trainRoutes.forEach(({ stops }) => {
      const fromIndexes = stops
        .map((s, i) => (
          matchRouteToken(fromInput, [s.code, s.name, `${s.name} (${s.code})`]) ? i : -1
        ))
        .filter((i) => i >= 0);
      fromIndexes.forEach((idx) => {
        for (let j = idx + 1; j < stops.length; j += 1) {
          const s = stops[j];
          out.add(`${s.name} (${s.code})`);
        }
      });
    });
    return Array.from(out).sort();
  }, [fromInput, trainRoutes, stationOptions]);

  const fromOptions = useMemo(() => {
    if (!toInput.trim()) return stationOptions;
    const out = new Set();
    trainRoutes.forEach(({ stops }) => {
      const toIndexes = stops
        .map((s, i) => (
          matchRouteToken(toInput, [s.code, s.name, `${s.name} (${s.code})`]) ? i : -1
        ))
        .filter((i) => i >= 0);
      toIndexes.forEach((idx) => {
        for (let j = 0; j < idx; j += 1) {
          const s = stops[j];
          out.add(`${s.name} (${s.code})`);
        }
      });
    });
    return Array.from(out).sort();
  }, [toInput, trainRoutes, stationOptions]);

  const visibleTrains = useMemo(() => {
    return trains.filter(t => {
      const textOk = !activeFilters.text || (
        uiFilter(activeFilters.text, t, ["id", "name", "from", "to", "fromCity", "toCity", "currentStation", "nextStation"]) ||
        (t.stations || []).some(s => uiFilter(activeFilters.text, s, ["code", "name"]))
      );
      const fromOk = matchRouteToken(activeFilters.from, [
        t.from,
        t.fromCity,
        `${t.fromCity} (${t.from})`,
        ...(t.stations || []).flatMap(s => [s.code, s.name, `${s.name} (${s.code})`]),
      ]);
      const toOk = matchRouteToken(activeFilters.to, [
        t.to,
        t.toCity,
        `${t.toCity} (${t.to})`,
        ...(t.stations || []).flatMap(s => [s.code, s.name, `${s.name} (${s.code})`]),
      ]);
      return textOk && fromOk && toOk;
    });
  }, [trains, activeFilters]);

  const handleSearch = () => {
    setActiveFilters({
      text: textInput.trim(),
      from: fromInput.trim(),
      to: toInput.trim(),
    });
  };

  return (
    <div style={{ maxWidth: 900, margin: "0 auto", padding: "44px 28px" }}>
      <div style={{ marginBottom: 26 }}>
        <div style={{ fontSize: 11, color: "#c9a84c", letterSpacing: ".15em", marginBottom: 6 }}>🇮🇳 INDIAN RAILWAYS · LIVE TRACKER</div>
        <h2 style={{ fontSize: 30, fontWeight: 900, letterSpacing: "-.02em", marginBottom: 5 }}>Live Trains</h2>
        <p style={{ fontSize: 13, color: "rgba(255,255,255,.38)" }}>Search by train number, name, station code, or city — live delay updates every 45 seconds</p>
      </div>

      <RouteSearchBox
        textValue={textInput}
        onTextChange={setTextInput}
        fromValue={fromInput}
        onFromChange={setFromInput}
        toValue={toInput}
        onToChange={setToInput}
        onSearch={handleSearch}
        textPlaceholder="Train no / train name"
        fromPlaceholder="From station (e.g. Kayamkulam (KYJ))"
        toPlaceholder="To station (e.g. New Delhi (NDLS))"
        loading={loading}
        fromOptions={fromOptions}
        toOptions={toOptions}
        fromListId="train-from-list"
        toListId="train-to-list"
      />

      <LiveBar lastUpdated={lastUpdated} nextIn={countdown} loading={loading}/>

      {error && <div style={{ padding: "12px 17px", background: "rgba(239,68,68,.08)", border: "1px solid rgba(239,68,68,.2)", borderRadius: 12, color: "#f87171", fontSize: 13, marginBottom: 16 }}>{error}</div>}

      <div style={{ display: "grid", gap: 13 }}>
        {loading && !visibleTrains.length
          ? Array.from({ length: 4 }).map((_, i) => <Skeleton key={i}/>)
          : !visibleTrains.length
            ? <div style={{ textAlign: "center", padding: 60, color: "rgba(255,255,255,.28)" }}>
                <div style={{ fontSize: 48, marginBottom: 14 }}>🚆</div>
                <div style={{ fontSize: 15 }}>No trains found for selected station filters.</div>
                <div style={{ fontSize: 12, marginTop: 6 }}>Try a different search.</div>
              </div>
            : visibleTrains.map((t, i) => (
                <div key={t.id+i} style={{ animation: "slideUp .35s ease forwards", animationDelay: `${i*.04}s`, opacity: 0 }}>
                  <TrainCard t={t} onClick={setSelected}/>
                </div>
              ))
        }
      </div>

      <TrainModal t={selected} onClose={() => setSelected(null)}/>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════
   HOME PAGE
═══════════════════════════════════════════════════════════════ */
function HomePage({ setPage }) {
  return (
    <div style={{ maxWidth: 1060, margin: "0 auto", padding: "80px 28px" }}>
      <div style={{ textAlign: "center", marginBottom: 80 }}>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "6px 18px", background: "rgba(201,168,76,.08)", border: "1px solid rgba(201,168,76,.22)", borderRadius: 20, fontSize: 11, color: "#c9a84c", letterSpacing: ".15em", marginBottom: 28 }}>
          <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#22c55e", animation: "pulse 2s infinite", display: "inline-block" }}/>
          LIVE TRACKING PLATFORM · REAL-TIME API FEEDS
        </div>
        <h1 style={{ fontSize: "clamp(36px,5.5vw,68px)", fontWeight: 900, lineHeight: 1.04, letterSpacing: "-.03em", marginBottom: 20 }}>
          Track every flight<br/>
          <span style={{ background: "linear-gradient(135deg,#c9a84c,#f5d376)", WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent" }}>
            & every train
          </span>
        </h1>
        <p style={{ fontSize: 16, color: "rgba(255,255,255,.4)", maxWidth: 520, margin: "0 auto 44px", lineHeight: 1.65 }}>
          Worldwide live flight tracking and Indian Railways live status — real-time delays, positions, schedules, and carbon emissions, refreshed automatically.
        </p>
        <div style={{ display: "flex", gap: 14, justifyContent: "center", flexWrap: "wrap" }}>
          <button onClick={() => setPage("flights")} style={{ padding: "14px 32px", borderRadius: 12, border: "none", cursor: "pointer", background: "linear-gradient(135deg,#c9a84c,#e8c66d)", color: "#080d1c", fontWeight: 800, fontSize: 15, fontFamily: "inherit" }}>
            ✈ Worldwide Flights
          </button>
          <button onClick={() => setPage("trains")} style={{ padding: "14px 32px", borderRadius: 12, border: "1px solid rgba(201,168,76,.28)", cursor: "pointer", background: "rgba(201,168,76,.06)", color: "#c9a84c", fontWeight: 800, fontSize: 15, fontFamily: "inherit" }}>
            🚆 Indian Railways
          </button>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: 16 }}>
        {[
          { icon: "📡", t: "Live Auto-Refresh", d: "Data fetched fresh every 45 seconds — delays, diversions and cancellations update in real time" },
          { icon: "🌍", t: "Worldwide Flights", d: "Every major airline and route worldwide — from JFK↔LHR to DEL↔DXB to SYD↔LAX" },
          { icon: "🚂", t: "India Train Network", d: "Rajdhani, Vande Bharat, Shatabdi, Duronto, Express — all zones, all classes" },
          { icon: "🔍", t: "Smart Search", d: "Flights: number, airline, airport, city, country. Trains: number, name, station, city" },
          { icon: "🌿", t: "Carbon Tracker", d: "CO₂ per seat, offset cost, vs train/car comparison for every flight" },
          { icon: "⏱", t: "Live Countdown", d: "Exact time remaining to destination, updated every refresh cycle" },
        ].map((x, i) => (
          <div key={i} style={{ background: "rgba(255,255,255,.02)", border: "1px solid rgba(255,255,255,.055)", borderRadius: 16, padding: "22px 20px" }}>
            <div style={{ fontSize: 30, marginBottom: 12 }}>{x.icon}</div>
            <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 7, letterSpacing: "-.01em" }}>{x.t}</div>
            <div style={{ fontSize: 12, color: "rgba(255,255,255,.36)", lineHeight: 1.6 }}>{x.d}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════
   ROOT
═══════════════════════════════════════════════════════════════ */
export default function App() {
  const [page, setPage] = useState("home");
  const [theme, setTheme] = useState(() => localStorage.getItem("skyrail.theme") || "dark");
  useEffect(() => { localStorage.setItem("skyrail.theme", theme); }, [theme]);

  return (
    <div className={theme === "light" ? "theme-light" : ""} style={{ minHeight: "100vh", background: "#070c1a", color: "white", fontFamily: "'DM Sans','Segoe UI',sans-serif" }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Sans:opsz,wght@9..40,400;9..40,500;9..40,600;9..40,700;9..40,800;9..40,900&family=Space+Mono:wght@400;700&display=swap');
        * { box-sizing: border-box; margin: 0; padding: 0; }
        ::-webkit-scrollbar { width: 5px; }
        ::-webkit-scrollbar-track { background: #0a0f1e; }
        ::-webkit-scrollbar-thumb { background: rgba(201,168,76,.3); border-radius: 3px; }
        input::placeholder { color: rgba(255,255,255,.26); }
        .theme-light { filter: invert(1) hue-rotate(180deg); }
        .theme-light .mapboxgl-canvas, .theme-light .mapboxgl-map { filter: invert(1) hue-rotate(180deg); }
        @keyframes shimmer { 0%{background-position:-200% 0} 100%{background-position:200% 0} }
        @keyframes pulse { 0%,100%{opacity:1} 50%{opacity:.3} }
        @keyframes ping { 0%{transform:scale(1);opacity:.7} 100%{transform:scale(2.4);opacity:0} }
        @keyframes slideUp { from{opacity:0;transform:translateY(14px)} to{opacity:1;transform:translateY(0)} }
      `}</style>

      {/* ── NAV ── */}
      <nav style={{ borderBottom: "1px solid rgba(201,168,76,.1)", padding: "0 28px", height: 60, display: "flex", alignItems: "center", position: "sticky", top: 0, background: "rgba(7,12,26,.95)", backdropFilter: "blur(20px)", zIndex: 200 }}>
        <button onClick={() => setPage("home")} style={{ background: "none", border: "none", cursor: "pointer", display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ width: 34, height: 34, borderRadius: 9, background: "linear-gradient(135deg,#c9a84c,#f5d376)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 17 }}>✈</div>
          <span style={{ fontSize: 17, fontWeight: 900, color: "white", letterSpacing: "-.02em" }}>SkyRail</span>
          <span style={{ fontSize: 17, fontWeight: 400, color: "#c9a84c", marginLeft: -2 }}>Tracker</span>
        </button>

        <div style={{ marginLeft: 44, display: "flex", gap: 3 }}>
          {[{ id: "home", l: "Home" }, { id: "flights", l: "✈ Flights" }, { id: "trains", l: "🚆 Trains" }].map(n => (
            <button key={n.id} onClick={() => setPage(n.id)} style={{
              padding: "7px 16px", borderRadius: 8, border: "none", cursor: "pointer", fontSize: 13, fontWeight: 600,
              background: page === n.id ? "rgba(201,168,76,.11)" : "transparent",
              color: page === n.id ? "#c9a84c" : "rgba(255,255,255,.44)",
              transition: "all .18s ease", fontFamily: "inherit",
            }}>{n.l}</button>
          ))}
        </div>

        <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
          <button
            onClick={() => setTheme(t => t === "dark" ? "light" : "dark")}
            style={{
              border: "1px solid rgba(201,168,76,.28)",
              background: "rgba(201,168,76,.08)",
              color: "#c9a84c",
              borderRadius: 8,
              padding: "6px 10px",
              fontSize: 11,
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            {theme === "dark" ? "☀ Light" : "🌙 Dark"}
          </button>
          <div style={{ width: 7, height: 7, borderRadius: "50%", background: "#22c55e", animation: "pulse 2.5s infinite" }}/>
          <span style={{ fontSize: 11, color: "rgba(255,255,255,.32)" }}>Live · {LIVE_REFRESH_MS / 1000}s refresh</span>
        </div>
      </nav>

      {page === "home"    && <HomePage setPage={setPage}/>}
      {page === "flights" && <FlightsPage/>}
      {page === "trains"  && <TrainsPage/>}
    </div>
  );
}
