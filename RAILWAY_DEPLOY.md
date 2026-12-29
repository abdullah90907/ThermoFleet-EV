# Deploying ThermoFleet EV on Railway (Current 2026/2027 Docs)

This repository is configured as an **isolated 2-service monorepo** on Railway using custom Dockerfiles (`backend/Dockerfile` for FastAPI and `frontend/Dockerfile` for Next.js standalone).

> **Important (Verified against `docs.railway.com`):**
> - **Legacy `railway.json` / `railway.toml` ("Config as Code") is deprecated** — new services can no longer opt into it, and the hard cutoff is **January 1, 2027**. Those files have been removed.
> - **Railpack** is now Railway's default zero-config builder (replacing Nixpacks). Because this repo ships explicit `Dockerfile`s inside `backend/` and `frontend/`, Railway automatically builds with Docker inside each service's **Root Directory**.
> - For declarative configuration, Railway now uses **Infrastructure as Code (`.railway/railway.ts`)** via `railway/iac` (`railway config init` / `plan` / `apply`).

---

## 1. Pre-Push Git Cleanup (Recommended)

Previously generated Python bytecode and OSMnx cache files are tracked in Git from before `.gitignore` was updated. Run these commands once locally before pushing (keeps files on disk, stops tracking them in Git):

```powershell
git rm -r --cached backend/cache
git rm -r --cached backend/app/__pycache__ backend/app/services/__pycache__
git status
```

> **Do NOT remove `frontend/public/maplibre/`** — those worker files are required at runtime by MapLibre GL v6 in production.

---

## 2. Option A — Deploy via Railway Dashboard (Fastest)

Connect your GitHub repo (`abdullah90907/ThermoFleet-EV`) and create **two services** inside one Railway project:

### Service A: `backend`
- **Root Directory:** `/backend` *(include the leading slash `/` — Railway isolates the build to `backend/` and auto-detects `backend/Dockerfile`)*
- **Settings → Deploy → Healthcheck Path:** `/api/v1/health`
- **Settings → Networking:** Click **Generate Domain** and copy the URL (e.g. `https://thermofleet-backend.up.railway.app`)
- **Variables:**
  | Variable | Value |
  | --- | --- |
  | `GROQ_API_KEY` | Your Groq API key (optional; falls back cleanly if omitted) |
  | `GROQ_MODEL` | `llama-3.3-70b-versatile` |
  | `FORTYGUARD_API_KEY` | Optional legacy client key |
  | `OPENCHARGEMAP_API_KEY` | Optional Open Charge Map key for higher rate limits |
  | `ALLOWED_ORIGINS` | Your deployed frontend URL (comma-separated, or `*` temporarily) |
  | `DEFAULT_CITY` | `Phoenix, AZ` |

> **Do NOT manually set `PORT`** — Railway injects `$PORT` dynamically at runtime. `backend/Dockerfile` runs `uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}`.
>
> **Chronos-2 ML Forecasting:** `chronos-forecasting` (~2.5 GB with PyTorch) is split into `backend/requirements-ml.txt` to keep Railway builds fast and small. Without it, `/api/v1/thermal/forecast` automatically uses the built-in statistical quantile fallback (`forecast_source: "FALLBACK"`).

### Service B: `frontend`
- **Root Directory:** `/frontend` *(include the leading slash `/` — Railway isolates the build to `frontend/` and auto-detects `frontend/Dockerfile`)*
- **Settings → Deploy → Healthcheck Path:** `/`
- **Settings → Networking:** Click **Generate Domain**, then paste that URL into the `backend` service's `ALLOWED_ORIGINS`.
- **Variables:**
  | Variable | Value |
  | --- | --- |
  | `NEXT_PUBLIC_API_URL` | Your backend public URL (trailing slash is stripped automatically) |

> **Build-time baking:** Railway automatically passes service variables as Docker build args. `frontend/Dockerfile` declares `ARG NEXT_PUBLIC_API_URL` + `ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL` before `npm run build`. **Redeploy `frontend`** whenever you change `NEXT_PUBLIC_API_URL`.

---

## 3. Option B — Declarative Railway IaC (`.railway/railway.ts`)

If you want config tracked in Git using Railway's current Infrastructure as Code API (instead of the deprecated `railway.json`), initialize it with the Railway CLI:

```powershell
railway config init
```

Reference structure using `railway/iac`:

```ts
import { defineRailway, github, project, service } from "railway/iac";

export default defineRailway(() => {
  const backend = service("backend", {
    source: github("abdullah90907/ThermoFleet-EV", { branch: "main" }),
    rootDirectory: "backend",
    build: {
      builder: "DOCKERFILE",
      dockerfilePath: "backend/Dockerfile",
      watchPatterns: ["backend/**"],
    },
    healthcheck: "/api/v1/health",
  });

  const frontend = service("frontend", {
    source: github("abdullah90907/ThermoFleet-EV", { branch: "main" }),
    rootDirectory: "frontend",
    build: {
      builder: "DOCKERFILE",
      dockerfilePath: "frontend/Dockerfile",
      watchPatterns: ["frontend/**"],
    },
    healthcheck: "/",
  });

  return project("thermofleet-ev", {
    resources: [backend, frontend],
  });
});
```

Preview and apply changes with:

```powershell
railway config plan
railway config apply
```

*(Adjust `branch` if your default branch differs from `main`, and keep secrets like `GROQ_API_KEY` in Railway service variables rather than committing them.)*

---

## 4. Post-Deploy Verification

1. Open `https://<backend-domain>/api/v1/health` → expect `{"status":"ok","data_source":"LIVE",...}`.
2. Open `https://<frontend-domain>` → confirm map tiles, 3D buildings, thermal layers, and route optimization load with no CORS errors in DevTools.
