# Arus-SAMS — Agent Guide

School Asset Management and Flood Mitigation System (FYP for SK Rantau Panjang). Two apps share one Supabase backend, alongside a Python iHYDRO Sarawak telemetry scraper.

> When working inside `mobile/`, also read `mobile/AGENTS.md` and `mobile/CLAUDE.md`.

## Folder Layout & Tech Stack

| Path | Role | Tech Stack |
|---|---|---|
| `src/` | Web dashboard (PWA): asset registration, SPPA CSV import, Location Manager & Room QR labels, move/disposal approvals, staff management, Ministry (`superadmin`) portal, flood telemetry, offline-capable evacuation tracker | React 19, Vite 8, Tailwind CSS v4, `@supabase/supabase-js`, `html5-qrcode`, `qrcode`, `jsPDF` |
| `src/ihydro/` | iHYDRO Sarawak telemetry scraper (`sync_stations.py`, `sync_coordinates.py`, `live_telemetry_worker.py`) | Python 3.11+, `requests`, `beautifulsoup4`, `python-dotenv`, `supabase` |
| `mobile/` | Native field app (school staff only; `superadmin` is web-only): Master Asset List, QR Audit, Move/Return Assets, School Profile + Telemetry, Live Evacuation Task Board | Expo SDK 58, React Native 0.88, TypeScript 6, Expo Router, `expo-camera`, `expo-secure-store` |
| `supabase/` | Deno Edge Functions (`create-staff-user`, `update-staff-user`, `_shared/` RBAC & key helpers) and SQL migrations (`supabase/migrations/`) | Supabase (PostgreSQL + RLS + RPCs/Triggers, Auth, Realtime, Storage, Deno Edge Functions) |
| `.github/workflows/` | `ihydro_scraper.yml` — manual (`workflow_dispatch`) runner for the Python scraper (`--once`) | GitHub Actions |
| `public/` | Static web assets & PWA `manifest.json` | Static |

### Shared Supabase Backend
- **Tables:** `schools`, `staff`, `locations`, `assets`, `asset_categories`, `asset_subcategories`, `asset_type_refs`, `asset_inspection`, `asset_move_requests`, `log_history`, `stations`, `school_station`, `water_data`, `evacuation_orders`.
- **RPCs:** `assign_nearest_stations`, `generate_evacuation_plan`, `execute_approved_asset_move`, `delete_old_water_data`.
- **Storage buckets:** `asset-images` (photos, `qr/`, `audit/`), `disposal-evidence` (512 KB max), `avatar`.

## Run & Test Commands

### Web Dashboard (repo root)
```bash
npm install
npm run dev          # Vite dev server
npm run build        # Production build
npm run preview      # Preview built bundle
npm run lint         # ESLint on src/ (ignores dist/ and mobile/)
```

### Mobile App (`mobile/`)
Copy `mobile/.env.example` to `mobile/.env` and set `EXPO_PUBLIC_SUPABASE_ANON_KEY` first.
```bash
cd mobile
npm install
npx expo start       # Expo dev server (or npm run android / npm run ios)
npm run typecheck    # tsc --noEmit
npm test             # Node native test runner (tests/*.test.ts)
npm run doctor       # npx expo-doctor
```

### Python iHYDRO Scraper (repo root)
Requires `SUPABASE_URL` and `SUPABASE_KEY` (secret/service key) in `.env` (see `.env.example`).
```bash
pip install -r requirements.txt
python src/ihydro/sync_stations.py               # Upsert station catalog & thresholds
python src/ihydro/sync_coordinates.py            # Update station GPS coordinates
python src/ihydro/live_telemetry_worker.py --once  # Single telemetry scrape (CI mode)
python src/ihydro/live_telemetry_worker.py       # Local worker + Force Sync polling daemon
```

### Supabase Edge Function Tests (repo root)
```bash
node --experimental-strip-types --test supabase/functions/_shared/staffAccess.test.ts
node --experimental-strip-types --test supabase/functions/_shared/adminKey.test.ts
```

## Key Conventions & Guardrails

- **Database migrations:** Do **not** run database migrations or create, edit, or delete files in `supabase/migrations/` without asking the user first.
- **Mirror Room QR format:** Room QRs use `{school_code}-LOC-{5-digit location_id}` (e.g., `YBA1346-LOC-00012`). Keep `src/utils/roomQr.js` and `mobile/src/features/move/roomQr.ts` strictly in sync—never change one without updating the other.
- **Asset QR format:** Asset QRs encode `assets.qr_code_id` only (`{branch_code}-{00001}`), never `registration_no`.
- **Telemetry scope:** Only **water-level** telemetry (`latest-waterlevel.jsp`) is scraped currently—rainfall is not scraped or stored yet. On-demand Force Sync uses the `schools.sync_requested` flag polled by `src/ihydro/live_telemetry_worker.py`.
- **Shared database:** Web and mobile share one Supabase schema and RLS policy set; any DB or RPC change must remain compatible with both apps.
- **Separate dependencies:** Root and `mobile/` have separate `package.json` files—install packages in the app that needs them, and always use `npx expo install <pkg>` inside `mobile/`.
- **Secrets:** Never commit `.env` / `.env.local`, and never put a Supabase `service_role` or secret key (`sb_secret_...`) in `src/` or `mobile/`.
