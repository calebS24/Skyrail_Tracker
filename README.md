# SkyRail Tracker

SkyRail Tracker is a React + Vite web app for:
- Worldwide flight tracking
- India train tracking
- Live status updates (arrival/departure/progress/delay)
- Search by flight/train/station/airport/city/state/country
- Interactive live maps with Mapbox

The app includes:
- Frontend UI (`src/App.jsx`)
- Local mock live backend (`mock-server.mjs`) for local testing
- Vercel serverless API routes (`api/...`) for deployed usage

## Tech Stack

- React
- Vite
- Mapbox (`mapbox-gl`, `react-map-gl`)
- Node.js

## Prerequisites

- Node.js 20+
- npm 10+
- Mapbox account/token (public `pk...` token)

## Install

```bash
npm install
```

## Environment Variables

Create `.env` (local) from `.env.example`.

Example:

```env
VITE_MAPBOX_TOKEN=pk.your_mapbox_token
VITE_API_BASE_URL=http://localhost:3000
VITE_FLIGHT_LIVE_ENDPOINT=
VITE_TRAIN_LIVE_ENDPOINT=
VITE_AVIATIONSTACK_API_KEY=
VITE_AMADEUS_API_KEY=
VITE_AMADEUS_API_SECRET=
```

Notes:
- Local mock mode uses `VITE_API_BASE_URL=http://localhost:3000`
- On Vercel, you can leave `VITE_API_BASE_URL` empty and use same-origin `/api/...`

## Run Locally

### Option A: Frontend + local mock live backend (recommended)

```bash
npm run dev:full
```

This runs:
- Vite frontend
- Mock API server (`mock-server.mjs`) at `http://localhost:3000`

Open:
- `http://localhost:5173`

### Option B: Frontend only

```bash
npm run dev
```

If frontend-only mode is used, make sure APIs are reachable via env config.

## Build

```bash
npm run build
```

## API Endpoints

Local mock server:
- `GET /api/flights/live`
- `GET /api/trains/india/live`

Vercel serverless routes:
- `api/flights/live.js`
- `api/trains/india/live.js`

Query param supported:
- `query` (search text)

## Deploy on Vercel

1. Push repo to GitHub
2. Import project in Vercel
3. Set Environment Variables in Vercel:
   - `VITE_MAPBOX_TOKEN` (required for maps)
   - Optional external provider keys if you use them
4. Deploy

The app will use Vercel serverless endpoints at `/api/...`.

## Project Structure

```text
.
├─ api/
│  ├─ _lib/liveData.js
│  ├─ flights/live.js
│  └─ trains/india/live.js
├─ src/
│  ├─ App.jsx
│  └─ main.jsx
├─ mock-server.mjs
├─ package.json
└─ README.md
```

## Security Note

- Do not commit `.env` (already ignored in `.gitignore`).
- Keep private API keys in Vercel Environment Variables for production.
