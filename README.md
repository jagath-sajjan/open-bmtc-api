# Open BMTC API

Fast, real-time GeoJSON API for Bengaluru BMTC bus routes, stops, live vehicle positions, and arrival ETAs.  
Powered directly by BMTC's official Namma BMTC 2.0 upstream (`production.zophop.com` & `crtslb.chalo.com`) — zero dependency on third-party GitHub mirrors.

## Endpoints

Base URL: `https://open-bmtc-api.vercel.app`

### Real-time & Search
| Endpoint | Description |
| --- | --- |
| `GET /api/bmtc/live?routeId=KIA-8` | Live bus positions, bearing, halted flag, next stop, and age (`&format=geojson` supported) |
| `GET /api/bmtc/eta?stopId=ZL5yEBlN&routeId=V-335E` | Live arrival ETAs (seconds, minutes, distance) |
| `GET /api/bmtc/search?q=500&limit=10` | Indexed prefix search across routes and stops (English + Kannada) |
| `GET /api/bmtc/nearby?lat=12.9716&lng=77.5946&radius=600` | Nearest stops sorted by spherical distance in meters |

### GeoJSON Datasets
| Endpoint | Description |
| --- | --- |
| `GET /api/bmtc/routes` | Road-snapped route `LineString` features (`routeId`, `bbox`, `service`, `simplify`, `includeStops`, `limit`) |
| `GET /api/bmtc/stops` | Individual stop `Point` features (`routeId`, `bbox`, `q`, `limit`) |
| `GET /api/bmtc/aggregated` | Stops grouped by name with merged `route_list` and centroid coordinates |

### System
| Endpoint | Description |
| --- | --- |
| `GET /api/meta` | Dataset counts, source metadata, sync timestamp, and feature flags |
| `GET /api/health` | MongoDB ping health check and latency |
| `POST /api/sync` | Protected manual sync endpoint (`Authorization: Bearer <SYNC_SECRET>`) |

## Architecture

- **Upstream source:** Direct sync from BMTC 2.0 production endpoints (`production.zophop.com`) and live Engine.IO v3 polling against `crtslb.chalo.com`.
- **Zero-downtime sync:** Inserts into staging collections, builds all indexes first, and swaps atomically via MongoDB `renameCollection`.
- **Speed:** Indexed lookups on `name`, `name_lower`, `id`, `chalo_route_id`, `chalo_stop_id`, `route_list`, and `2dsphere` geometry; in-memory LRU/TTL cache with request coalescing; CDN `s-maxage` + `stale-while-revalidate` headers; Ramer-Douglas-Peucker simplification.
- **CORS:** Enabled across all read endpoints.

## Environment Variables

```env
MONGO_DB=mongodb+srv://...
MONGO_DB_NAME=bmtc
BMTC_UPSTREAM_BASE=https://production.zophop.com
SYNC_SECRET=your-secret-for-http-sync
```

## Syncing Data

Run locally anytime:

```bash
npm run sync
```

For automated weekly updates, add `MONGO_DB` as a repository secret in GitHub Actions to enable [.github/workflows/sync.yml](./.github/workflows/sync.yml).

## Local Development

```bash
npm ci
npm run dev
```

## Used By

- [OPENBMTC](https://github.com/jagath-sajjan/OPENBMTC)
