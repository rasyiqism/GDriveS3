# Docker, Dokploy & Reverse Proxy

Deploy GDriveS3 in production with persistent SQLite storage, HTTPS, and dual-port domain routing.

---

## 1. Reverse Proxy (Caddy + HTTPS)

Because GDriveS3 uses **Path-Style** S3 addressing, you **do not need wildcard DNS** (`*.s3.yourdomain.com`). Point two standard subdomains at ports `8787` and `9000`:

```caddyfile
panel.yourdomain.com {
    reverse_proxy localhost:8787
}

s3.yourdomain.com {
    reverse_proxy localhost:9000
}
```

Set these matching production env vars:
```env
GDRIVES3_GOOGLE_REDIRECT_URI="https://panel.yourdomain.com/api/accounts/callback"
GDRIVES3_S3_PUBLIC_URL="https://s3.yourdomain.com"
GDRIVES3_TRUST_PROXY="true"
```

---

## 2. Docker Compose

Use the repository's `docker-compose.yml` for standard Docker hosts:

```bash
cp .env.example .env
# Edit .env with your credentials and encryption key
docker compose up -d
```

---

## 3. Deploying on Dokploy

### Option A: Dokploy Compose (Recommended)

1. Create a **Compose** service in Dokploy from this GitHub repository and set **Compose Path** to:
   ```text
   docker-compose.dokploy.yml
   ```
2. Dokploy pulls `ghcr.io/crediblemark-official/gdrives3:latest` and mounts the persistent `gdrives3_data` volume at `/var/lib/gdrives3-data`.
3. Fill in the **Environment** variables (`GDRIVES3_ADMIN_EMAIL`, `GDRIVES3_ADMIN_PASSWORD`, `GDRIVES3_ENCRYPTION_KEY`, `GDRIVES3_GOOGLE_CLIENT_ID`, `GDRIVES3_GOOGLE_CLIENT_SECRET`, `GDRIVES3_GOOGLE_REDIRECT_URI`, `GDRIVES3_S3_PUBLIC_URL`, `GDRIVES3_TRUST_PROXY=true`).

### Option B: Dokploy Application (Docker Provider)

1. Create an **Application** in Dokploy with provider **Docker** and image:
   ```text
   ghcr.io/crediblemark-official/gdrives3:latest
   ```
2. Add a named **Volume Mount** pointing to `/var/lib/gdrives3-data`.
3. Add **two Domains**:
   - `panel.yourdomain.com` → Container Port `8787` (HTTPS enabled)
   - `s3.yourdomain.com` → Container Port `9000` (HTTPS enabled)
4. Verify health after deploy: `https://panel.yourdomain.com/api/health` → `{"ok":true,"status":"healthy"}`.
