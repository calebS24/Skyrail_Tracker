function hhmmFromMinutes(mins) {
  const m = ((mins % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

function localNowMinutes(offsetH = 0) {
  const now = new Date();
  const localMins = now.getHours() * 60 + now.getMinutes();
  return localMins + Math.round(offsetH * 60);
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function pseudo(seed) {
  const x = Math.sin(seed) * 10000;
  return x - Math.floor(x);
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const toRad = d => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.max(120, Math.round(2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))));
}

const flightSeeds = [
  { id: "EK202", airline: "Emirates", iata: "EK", from: "JFK", fromCity: "New York", fromState: "New York", fromCountry: "USA", to: "DXB", toCity: "Dubai", toState: "Dubai", toCountry: "UAE", distanceKm: 11000, latA: 40.64, lngA: -73.78, latB: 25.25, lngB: 55.36, tz: -5 },
  { id: "BA142", airline: "British Airways", iata: "BA", from: "DEL", fromCity: "Delhi", fromState: "Delhi", fromCountry: "India", to: "LHR", toCity: "London", toState: "England", toCountry: "UK", distanceKm: 6700, latA: 28.56, lngA: 77.1, latB: 51.47, lngB: -0.45, tz: 5.5 },
  { id: "SQ322", airline: "Singapore Airlines", iata: "SQ", from: "SIN", fromCity: "Singapore", fromState: "Singapore", fromCountry: "Singapore", to: "LHR", toCity: "London", toState: "England", toCountry: "UK", distanceKm: 10800, latA: 1.36, lngA: 103.99, latB: 51.47, lngB: -0.45, tz: 8 },
  { id: "QF12", airline: "Qantas", iata: "QF", from: "LAX", fromCity: "Los Angeles", fromState: "California", fromCountry: "USA", to: "SYD", toCity: "Sydney", toState: "New South Wales", toCountry: "Australia", distanceKm: 12000, latA: 33.94, lngA: -118.4, latB: -33.94, lngB: 151.18, tz: -8 },
];

const worldAirports = [
  { code: "JFK", city: "New York", state: "New York", country: "USA", lat: 40.64, lng: -73.78 },
  { code: "LAX", city: "Los Angeles", state: "California", country: "USA", lat: 33.94, lng: -118.4 },
  { code: "LHR", city: "London", state: "England", country: "UK", lat: 51.47, lng: -0.45 },
  { code: "CDG", city: "Paris", state: "Ile-de-France", country: "France", lat: 49.0, lng: 2.55 },
  { code: "FRA", city: "Frankfurt", state: "Hesse", country: "Germany", lat: 50.04, lng: 8.56 },
  { code: "IST", city: "Istanbul", state: "Istanbul", country: "Turkey", lat: 41.27, lng: 28.75 },
  { code: "DXB", city: "Dubai", state: "Dubai", country: "UAE", lat: 25.25, lng: 55.36 },
  { code: "DOH", city: "Doha", state: "Doha", country: "Qatar", lat: 25.27, lng: 51.61 },
  { code: "DEL", city: "Delhi", state: "Delhi", country: "India", lat: 28.56, lng: 77.1 },
  { code: "BOM", city: "Mumbai", state: "Maharashtra", country: "India", lat: 19.09, lng: 72.87 },
  { code: "BLR", city: "Bengaluru", state: "Karnataka", country: "India", lat: 13.2, lng: 77.71 },
  { code: "MAA", city: "Chennai", state: "Tamil Nadu", country: "India", lat: 12.99, lng: 80.17 },
  { code: "SIN", city: "Singapore", state: "Singapore", country: "Singapore", lat: 1.36, lng: 103.99 },
  { code: "NRT", city: "Tokyo", state: "Chiba", country: "Japan", lat: 35.77, lng: 140.39 },
  { code: "SYD", city: "Sydney", state: "New South Wales", country: "Australia", lat: -33.94, lng: 151.18 },
];

const airlinePool = [
  { iata: "EK", name: "Emirates" }, { iata: "BA", name: "British Airways" }, { iata: "SQ", name: "Singapore Airlines" },
  { iata: "QF", name: "Qantas" }, { iata: "AI", name: "Air India" }, { iata: "QR", name: "Qatar Airways" },
  { iata: "LH", name: "Lufthansa" }, { iata: "TK", name: "Turkish Airlines" }, { iata: "AF", name: "Air France" },
  { iata: "UA", name: "United Airlines" }, { iata: "AA", name: "American Airlines" }, { iata: "KL", name: "KLM" },
];

function buildGeneratedFlightSeeds(target = 260) {
  const out = [];
  for (let i = 0; i < target; i += 1) {
    const a = worldAirports[i % worldAirports.length];
    const b = worldAirports[(i * 7 + 5) % worldAirports.length];
    if (a.code === b.code) continue;
    const al = airlinePool[i % airlinePool.length];
    const number = 100 + ((i * 37) % 8900);
    out.push({
      id: `${al.iata}${number}`,
      airline: al.name,
      iata: al.iata,
      from: a.code,
      fromCity: a.city,
      fromState: a.state,
      fromCountry: a.country,
      to: b.code,
      toCity: b.city,
      toState: b.state,
      toCountry: b.country,
      distanceKm: haversineKm(a.lat, a.lng, b.lat, b.lng),
      latA: a.lat,
      lngA: a.lng,
      latB: b.lat,
      lngB: b.lng,
      tz: 0,
    });
  }
  return out;
}

const allFlightSeeds = [...flightSeeds, ...buildGeneratedFlightSeeds(260)];

const trainSeeds = [
  { id: "12301", name: "Howrah Rajdhani Express", from: "NDLS", fromCity: "New Delhi", to: "HWH", toCity: "Howrah", trainType: "Rajdhani", zone: "ER", distanceKm: 1450, latA: 28.64, lngA: 77.22, latB: 22.58, lngB: 88.36, stations: [["NDLS","New Delhi"],["CNB","Kanpur Central"],["PRYJ","Prayagraj"],["GAYA","Gaya Jn"],["HWH","Howrah Jn"]] },
  { id: "22439", name: "Vande Bharat Express", from: "NDLS", fromCity: "New Delhi", to: "BSB", toCity: "Varanasi", trainType: "Vande Bharat", zone: "NR", distanceKm: 760, latA: 28.64, lngA: 77.22, latB: 25.31, lngB: 82.97, stations: [["NDLS","New Delhi"],["CNB","Kanpur Central"],["PRYJ","Prayagraj"],["BSB","Varanasi Jn"]] },
  { id: "12627", name: "Karnataka Express", from: "SBC", fromCity: "Bengaluru", to: "NDLS", toCity: "New Delhi", trainType: "Superfast Express", zone: "SWR", distanceKm: 2400, latA: 12.98, lngA: 77.57, latB: 28.64, lngB: 77.22, stations: [["SBC","KSR Bengaluru"],["PUNE","Pune Jn"],["BPL","Bhopal Jn"],["NZM","Hazrat Nizamuddin"],["NDLS","New Delhi"]] },
  { id: "22633", name: "Thiruvananthapuram Rajdhani", from: "TVC", fromCity: "Thiruvananthapuram", to: "NZM", toCity: "New Delhi", trainType: "Rajdhani", zone: "SR", distanceKm: 2845, latA: 8.49, lngA: 76.95, latB: 28.59, lngB: 77.25, stations: [["TVC","Thiruvananthapuram Central"],["KYJ","Kayamkulam Jn"],["ERS","Ernakulam Jn"],["PUNE","Pune Jn"],["NZM","Hazrat Nizamuddin"]] },
  { id: "16332", name: "Kerala Express", from: "TVC", fromCity: "Thiruvananthapuram", to: "NZM", toCity: "New Delhi", trainType: "Express", zone: "SR", distanceKm: 3031, latA: 8.49, lngA: 76.95, latB: 28.59, lngB: 77.25, stations: [["TVC","Thiruvananthapuram Central"],["KYJ","Kayamkulam Jn"],["ERS","Ernakulam Jn"],["PUNE","Pune Jn"],["BPL","Bhopal Jn"],["NZM","Hazrat Nizamuddin"]] },
  { id: "12124", name: "Deccan Queen", from: "PUNE", fromCity: "Pune", to: "CSMT", toCity: "Mumbai", trainType: "Shatabdi", zone: "CR", distanceKm: 192, latA: 18.53, lngA: 73.87, latB: 18.94, lngB: 72.84, stations: [["PUNE","Pune Jn"],["LNL","Lonavala"],["KYN","Kalyan Jn"],["CSMT","Chhatrapati Shivaji Terminus"]] },
  { id: "16346", name: "Netravati Express", from: "TVC", fromCity: "Thiruvananthapuram", to: "LTT", toCity: "Mumbai", trainType: "Superfast Express", zone: "SR", distanceKm: 1800, latA: 8.49, lngA: 76.95, latB: 19.07, lngB: 72.88, stations: [["TVC","Thiruvananthapuram Central"],["KYJ","Kayamkulam Jn"],["ERS","Ernakulam Jn"],["MAQ","Mangaluru Central"],["LTT","Lokmanya Tilak Terminus"]] },
];

const indiaStations = [
  { code: "NDLS", name: "New Delhi", city: "New Delhi", zone: "NR", lat: 28.64, lng: 77.22 },
  { code: "NZM", name: "Hazrat Nizamuddin", city: "New Delhi", zone: "NR", lat: 28.59, lng: 77.25 },
  { code: "HWH", name: "Howrah Jn", city: "Howrah", zone: "ER", lat: 22.58, lng: 88.36 },
  { code: "MMCT", name: "Mumbai Central", city: "Mumbai", zone: "WR", lat: 18.97, lng: 72.82 },
  { code: "CSMT", name: "Chhatrapati Shivaji Terminus", city: "Mumbai", zone: "CR", lat: 18.94, lng: 72.84 },
  { code: "LTT", name: "Lokmanya Tilak Terminus", city: "Mumbai", zone: "CR", lat: 19.07, lng: 72.88 },
  { code: "MAS", name: "MGR Chennai Central", city: "Chennai", zone: "SR", lat: 13.08, lng: 80.27 },
  { code: "SBC", name: "KSR Bengaluru", city: "Bengaluru", zone: "SWR", lat: 12.98, lng: 77.57 },
  { code: "YPR", name: "Yesvantpur Jn", city: "Bengaluru", zone: "SWR", lat: 13.03, lng: 77.56 },
  { code: "BPL", name: "Bhopal Jn", city: "Bhopal", zone: "WCR", lat: 23.26, lng: 77.41 },
  { code: "PUNE", name: "Pune Jn", city: "Pune", zone: "CR", lat: 18.53, lng: 73.87 },
  { code: "CNB", name: "Kanpur Central", city: "Kanpur", zone: "NCR", lat: 26.45, lng: 80.35 },
  { code: "LKO", name: "Lucknow NR", city: "Lucknow", zone: "NR", lat: 26.84, lng: 80.92 },
  { code: "PRYJ", name: "Prayagraj Jn", city: "Prayagraj", zone: "NCR", lat: 25.44, lng: 81.84 },
  { code: "BSB", name: "Varanasi Jn", city: "Varanasi", zone: "NR", lat: 25.31, lng: 82.97 },
  { code: "TVC", name: "Thiruvananthapuram Central", city: "Thiruvananthapuram", zone: "SR", lat: 8.49, lng: 76.95 },
  { code: "KYJ", name: "Kayamkulam Jn", city: "Kayamkulam", zone: "SR", lat: 9.18, lng: 76.5 },
  { code: "ERS", name: "Ernakulam Jn", city: "Kochi", zone: "SR", lat: 9.97, lng: 76.29 },
  { code: "CLT", name: "Kozhikode", city: "Kozhikode", zone: "SR", lat: 11.25, lng: 75.78 },
  { code: "MAQ", name: "Mangaluru Central", city: "Mangaluru", zone: "SR", lat: 12.87, lng: 74.84 },
];

function buildGeneratedTrainSeeds(target = 320) {
  const out = [];
  const typePool = ["Rajdhani", "Vande Bharat", "Shatabdi", "Duronto", "Superfast Express", "Express", "Mail"];
  for (let i = 0; i < target; i += 1) {
    const a = indiaStations[i % indiaStations.length];
    const b = indiaStations[(i * 5 + 3) % indiaStations.length];
    if (a.code === b.code) continue;
    const m1 = indiaStations[(i * 3 + 4) % indiaStations.length];
    const m2 = indiaStations[(i * 7 + 2) % indiaStations.length];
    out.push({
      id: `${10000 + i}`,
      name: `${a.city}-${b.city} ${typePool[i % typePool.length]}`,
      from: a.code,
      fromCity: a.city,
      to: b.code,
      toCity: b.city,
      trainType: typePool[i % typePool.length],
      zone: a.zone,
      distanceKm: haversineKm(a.lat, a.lng, b.lat, b.lng),
      latA: a.lat,
      lngA: a.lng,
      latB: b.lat,
      lngB: b.lng,
      stations: [[a.code, a.name], [m1.code, m1.name], [m2.code, m2.name], [b.code, b.name]],
    });
  }
  return out;
}

const allTrainSeeds = [...trainSeeds, ...buildGeneratedTrainSeeds(320)];

function stationLine(seed, delayMins, progress, names) {
  const safeNames = Array.isArray(names) && names.length >= 2 ? names : [["NDLS", "New Delhi"], ["HWH", "Howrah Jn"]];
  const count = safeNames.length;
  const curIdx = Math.min(count - 2, Math.max(1, Math.round((progress / 100) * (count - 1))));
  const base = 320 + (seed % 150);
  const step = Math.max(90, Math.round(680 / Math.max(1, count - 1)));
  return Array.from({ length: count }, (_, i) => {
    const arr = i === 0 ? "—" : hhmmFromMinutes(base + i * step);
    const dep = i === count - 1 ? "—" : hhmmFromMinutes(base + i * step + 5);
    return {
      code: safeNames[i][0],
      name: safeNames[i][1],
      scheduledArr: arr,
      scheduledDep: dep,
      actualArr: arr === "—" ? "—" : hhmmFromMinutes(base + i * step + delayMins),
      actualDep: dep === "—" ? "—" : hhmmFromMinutes(base + i * step + 5 + delayMins),
      day: 1,
      haltMins: i === 0 || i === count - 1 ? 0 : 3 + (i % 3),
      platform: 1 + (i % 9),
      distanceFromOrigin: i * Math.round(1400 / Math.max(1, count - 1)),
      status: i < curIdx ? "Departed" : (i === curIdx ? "At Station" : (i === count - 1 ? "Terminus" : "Upcoming")),
    };
  });
}

export function createFlights() {
  const minuteTick = Math.floor(Date.now() / 60000);
  const nowLocalMins = localNowMinutes(0);
  return allFlightSeeds.map((f, idx) => {
    const seed = minuteTick + idx * 17;
    const durationMins = Math.round((f.distanceKm / 840) * 60);
    const delayed = pseudo(seed) > 0.72;
    const delayMins = delayed ? 15 + Math.floor(pseudo(seed + 9) * 90) : 0;
    const mode = (minuteTick + idx) % 4;
    let scheduledDepM; let scheduledArrM; let status; let progress; let minsToArrival;
    if (mode === 0) {
      const depIn = 15 + ((idx * 7) % 65);
      scheduledDepM = nowLocalMins + depIn;
      scheduledArrM = scheduledDepM + durationMins;
      status = "Scheduled"; progress = 0; minsToArrival = depIn + durationMins + delayMins;
    } else if (mode === 3) {
      const arrivedAgo = 10 + ((idx * 13) % 170);
      scheduledArrM = nowLocalMins - arrivedAgo;
      scheduledDepM = scheduledArrM - durationMins;
      status = "Landed"; progress = 100; minsToArrival = 0;
    } else {
      const elapsed = Math.floor(durationMins * (0.15 + pseudo(seed + 3) * 0.7));
      scheduledDepM = nowLocalMins - elapsed;
      scheduledArrM = scheduledDepM + durationMins;
      progress = clamp(Math.floor((elapsed / durationMins) * 100), 1, 99);
      minsToArrival = Math.max(1, scheduledArrM - nowLocalMins + delayMins);
      status = delayed ? "Delayed" : "In Flight";
    }
    const p = progress / 100;
    const lat = +(f.latA + (f.latB - f.latA) * p).toFixed(4);
    const lng = +(f.lngA + (f.lngB - f.lngA) * p).toFixed(4);
    const actualArrM = scheduledArrM + delayMins;
    if (actualArrM <= nowLocalMins && status !== "Scheduled") { status = "Landed"; progress = 100; minsToArrival = 0; }
    return {
      id: f.id, airline: f.airline, iata: f.iata, from: f.from, fromCity: f.fromCity, fromState: f.fromState, fromCountry: f.fromCountry,
      to: f.to, toCity: f.toCity, toState: f.toState, toCountry: f.toCountry,
      scheduledDep: hhmmFromMinutes(scheduledDepM), scheduledArr: hhmmFromMinutes(scheduledArrM), actualArr: hhmmFromMinutes(actualArrM),
      duration: `${Math.floor(durationMins / 60)}h ${durationMins % 60}m`, durationMins, status, delayMins, gate: `C${12 + (idx % 18)}`,
      terminal: `T${1 + (idx % 4)}`, aircraft: ["Boeing 777-300ER", "Airbus A350-900", "Boeing 787-9"][idx % 3], seatsLeft: 4 + (idx * 3),
      cabinClass: ["Economy", "Business", "First"][idx % 3], altitude: status === "Landed" ? "0 ft" : `${(33000 + idx * 700).toLocaleString()} ft`,
      speed: status === "Landed" ? "0 km/h" : `${850 + idx * 11} km/h`, lat, lng, originLat: f.latA, originLng: f.lngA, destLat: f.latB, destLng: f.lngB,
      progress, minsToArrival, distanceKm: f.distanceKm, carbonKg: Math.max(30, Math.round(f.distanceKm * 0.11)),
      priceUSD: 450 + (idx * 3) + (minuteTick % 23), amenities: ["WiFi", "Meals", "Entertainment", "USB"], weatherDep: "Live weather linked", weatherArr: "Live weather linked",
    };
  });
}

export function createTrains() {
  const minuteTick = Math.floor(Date.now() / 60000);
  const nowLocalMins = localNowMinutes(0);
  const runDays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  return allTrainSeeds.map((t, idx) => {
    const seed = minuteTick + idx * 13;
    const delayMins = pseudo(seed) > 0.62 ? 5 + Math.floor(pseudo(seed + 2) * 70) : 0;
    const durationMins = Math.round((t.distanceKm / 72) * 60);
    const mode = (minuteTick + idx + 1) % 4;
    let depM; let arrM; let progress; let minsToArrival; let status;
    if (mode === 0) {
      const depIn = 8 + ((idx * 11) % 50);
      depM = nowLocalMins + depIn; arrM = depM + durationMins; status = "On Time"; progress = 0; minsToArrival = depIn + durationMins + delayMins;
    } else if (mode === 3) {
      const arrivedAgo = 10 + ((idx * 17) % 180);
      arrM = nowLocalMins - arrivedAgo; depM = arrM - durationMins; status = "Arrived"; progress = 100; minsToArrival = 0;
    } else {
      const elapsed = Math.floor(durationMins * (0.12 + pseudo(seed + 4) * 0.74));
      depM = nowLocalMins - elapsed; arrM = depM + durationMins;
      progress = clamp(Math.floor((elapsed / durationMins) * 100), 1, 99);
      minsToArrival = Math.max(1, arrM - nowLocalMins + delayMins);
      status = delayMins > 0 ? "Running Late" : "On Time";
    }
    const actualArrM = arrM + delayMins;
    if (actualArrM <= nowLocalMins && mode !== 0) { status = "Arrived"; progress = 100; minsToArrival = 0; }
    const lat = +(t.latA + (t.latB - t.latA) * (progress / 100)).toFixed(4);
    const lng = +(t.lngA + (t.lngB - t.lngA) * (progress / 100)).toFixed(4);
    const stations = stationLine(seed, delayMins, progress, t.stations);
    const cur = stations.find(s => s.status === "At Station");
    const next = stations.find(s => s.status === "Upcoming") || stations[stations.length - 1];
    return {
      id: t.id, name: t.name, from: t.from, fromCity: t.fromCity, to: t.to, toCity: t.toCity,
      departure: hhmmFromMinutes(depM), arrival: hhmmFromMinutes(arrM), actualArr: hhmmFromMinutes(actualArrM),
      duration: `${Math.floor(durationMins / 60)}h${String(durationMins % 60).padStart(2, "0")}m`, durationMins, status, delayMins,
      runDays, classes: ["1A", "2A", "3A", "SL"], distanceKm: t.distanceKm, distance: `${t.distanceKm.toLocaleString()} km`,
      trainType: t.trainType, zone: t.zone, currentStation: cur?.name || "On Route", nextStation: next?.name || t.toCity,
      minsToNext: status === "Arrived" ? 0 : Math.max(2, 12 + (idx % 8)), delayReason: delayMins > 0 ? "Congestion on preceding section" : null,
      progress, minsToArrival, lat, lng, fromLat: t.latA, fromLng: t.lngA, toLat: t.latB, toLng: t.lngB, stations,
    };
  });
}

export function filterByQuery(list, q, keys) {
  if (!q) return list;
  const k = q.toLowerCase();
  return list.filter(item => keys.some(x => `${item[x] ?? ""}`.toLowerCase().includes(k)));
}

export function filterTrainsByQuery(list, q) {
  if (!q) return list;
  const k = q.toLowerCase();
  return list.filter(item => {
    const baseHit = ["id", "name", "from", "to", "fromCity", "toCity", "currentStation", "nextStation"]
      .some(x => `${item[x] ?? ""}`.toLowerCase().includes(k));
    if (baseHit) return true;
    return (item.stations || []).some(s => `${s.code || ""}`.toLowerCase().includes(k) || `${s.name || ""}`.toLowerCase().includes(k));
  });
}
