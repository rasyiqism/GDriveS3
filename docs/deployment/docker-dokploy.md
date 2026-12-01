# Self-Hosted Deployment (Dokploy, Coolify, Docker & VPS)

Deploy GDriveS3 on your own server with persistent SQLite metadata storage, HTTPS termination, and dual-port routing (`:8787` for Admin Panel + REST API, `:9000` for the S3-compatible API).

> [!IMPORTANT]
> **Routing Rules for Reverse Proxies**
> Because GDriveS3 uses **Path-Style** S3 addressing (`forcePathStyle: true`), you **do not need wildcard DNS** (`*.s3.yourdomain.com`). Simply map two standard subdomains:
> - `drive.yourdomain.com` (or `panel.yourdomain.com`) &rarr; container port **`8787`**
> - `s3.yourdomain.com` &rarr; container port **`9000`**
>
> Always set `GDRIVES3_S3_PUBLIC_URL="https://s3.yourdomain.com"` (or configure **Public S3 Endpoint URL** in **Pengaturan** inside the Admin Panel) so Dashboard snippets and Presigned URLs point to `https://s3.yourdomain.com` instead of `https://drive.yourdomain.com:9000`.

---

## Pre-Deploy Environment Checklist

Generate a 32-byte AES-GCM encryption key once and keep it safe alongside your backups:

```bash
openssl rand -base64 32
```

Required production environment variables:

```env
NODE_ENV=production
GDRIVES3_HOST=0.0.0.0
GDRIVES3_PORT=8787
GDRIVES3_S3_PORT=9000
GDRIVES3_DATA_DIR=/var/lib/gdrives3-data
GDRIVES3_TRUST_PROXY=true

GDRIVES3_ADMIN_EMAIL=admin@yourdomain.com
GDRIVES3_ADMIN_PASSWORD=your-strong-password
GDRIVES3_ENCRYPTION_KEY=<base64-32-byte-key>

GDRIVES3_GOOGLE_CLIENT_ID=<client-id>.apps.googleusercontent.com
GDRIVES3_GOOGLE_CLIENT_SECRET=<client-secret>
GDRIVES3_GOOGLE_REDIRECT_URI=https://drive.yourdomain.com/api/accounts/callback
GDRIVES3_S3_PUBLIC_URL=https://s3.yourdomain.com
```

> [!WARNING]
> **Persistent Storage Warning**: Never leave `GDRIVES3_DATA_DIR=./gdrives3-data` when running Docker with a volume mounted at `/var/lib/gdrives3-data`. Always set `GDRIVES3_DATA_DIR=/var/lib/gdrives3-data` (and attach a persistent volume to `/var/lib/gdrives3-data`) so `gdrives3.db` survives container rebuilds and upgrades.

---

## 1. Dokploy

### Option A: Dokploy Compose (Recommended)

1. In Dokploy, create a **Compose** service linked to the repository `crediblemark-official/GDriveS3` (or paste `docker-compose.dokploy.yml`).
2. Set **Compose Path** to:
   ```text
   docker-compose.dokploy.yml
   ```
   This uses the prebuilt `ghcr.io/crediblemark-official/gdrives3:latest` image and automatically mounts `gdrives3_data:/var/lib/gdrives3-data`.
3. Open **Environment** and paste the variables from the [Pre-Deploy Environment Checklist](#pre-deploy-environment-checklist).
4. Open **Domains** and add **two domains** on the `gdrives3` service:
   - Domain 1: `drive.yourdomain.com` | Path: `/` | Container Port: **`8787`** | HTTPS: **Enabled** (`letsencrypt`)
   - Domain 2: `s3.yourdomain.com` | Path: `/` | Container Port: **`9000`** | HTTPS: **Enabled** (`letsencrypt`)
5. Click **Validate DNS** on both domains, then click **Deploy** (and **Redeploy** whenever changing domains or environment variables).

### Option B: Dokploy Application (Docker Provider)

1. Create an **Application** &rarr; Provider **Docker** &rarr; Image:
   ```text
   ghcr.io/crediblemark-official/gdrives3:latest
   ```
2. Open **Advanced &rarr; Mounts** and add a **Volume Mount**:
   - Volume Name: `gdrives3_data`
   - Mount Path: `/var/lib/gdrives3-data`
3. Fill in the **Environment** variables (`GDRIVES3_DATA_DIR=/var/lib/gdrives3-data`, `GDRIVES3_S3_PUBLIC_URL=https://s3.yourdomain.com`, `GDRIVES3_TRUST_PROXY=true`, etc.).
4. Under **Domains**, map `drive.yourdomain.com` &rarr; port `8787` and `s3.yourdomain.com` &rarr; port `9000` (both HTTPS).
5. Verify health: `curl https://drive.yourdomain.com/api/health` &rarr; `{"ok":true,"status":"healthy"}`.

### Upgrading in Dokploy
Whenever a new image is pushed to `ghcr.io/crediblemark-official/gdrives3:latest`, click **Deploy / Redeploy** in Dokploy so Traefik routes traffic to the newly pulled container while preserving `/var/lib/gdrives3-data`.

---

## 2. Coolify

1. Create a new resource &rarr; **Docker Image** (`ghcr.io/crediblemark-official/gdrives3:latest`) or **Docker Compose** using `docker-compose.dokploy.yml`.
2. Under **Storages**, add a persistent volume mounted to:
   - Destination Path: `/var/lib/gdrives3-data`
3. Under **Ports Exposes**, expose `8787,9000`.
4. Under **Domains** (Traefik/Caddy proxy in Coolify), configure dual FQDN routing with explicit ports:
   ```text
   https://drive.yourdomain.com:8787,https://s3.yourdomain.com:9000
   ```
5. Set the **Environment Variables** from the checklist (`GDRIVES3_DATA_DIR=/var/lib/gdrives3-data`, `GDRIVES3_S3_PUBLIC_URL=https://s3.yourdomain.com`, `GDRIVES3_TRUST_PROXY=true`) and click **Deploy**.

---

## 3. Portainer (Stacks)

Create a new **Stack** in Portainer using the Web Editor:

```yaml
services:
  gdrives3:
    image: ghcr.io/crediblemark-official/gdrives3:latest
    container_name: gdrives3
    restart: unless-stopped
    ports:
      - "8787:8787"
      - "9000:9000"
    environment:
      NODE_ENV: production
      GDRIVES3_HOST: 0.0.0.0
      GDRIVES3_PORT: 8787
      GDRIVES3_S3_PORT: 9000
      GDRIVES3_DATA_DIR: /var/lib/gdrives3-data
      GDRIVES3_TRUST_PROXY: "true"
      GDRIVES3_ADMIN_EMAIL: admin@yourdomain.com
      GDRIVES3_ADMIN_PASSWORD: change-this-strong-password
      GDRIVES3_ENCRYPTION_KEY: ${GDRIVES3_ENCRYPTION_KEY}
      GDRIVES3_GOOGLE_CLIENT_ID: ${GDRIVES3_GOOGLE_CLIENT_ID}
      GDRIVES3_GOOGLE_CLIENT_SECRET: ${GDRIVES3_GOOGLE_CLIENT_SECRET}
      GDRIVES3_GOOGLE_REDIRECT_URI: https://drive.yourdomain.com/api/accounts/callback
      GDRIVES3_S3_PUBLIC_URL: https://s3.yourdomain.com
    volumes:
      - gdrives3_data:/var/lib/gdrives3-data

volumes:
  gdrives3_data:
```

Put a reverse proxy (Caddy or Nginx below) in front of ports `8787` and `9000`.

---

## 4. Linux VPS (Docker Compose + Reverse Proxy)

Start the container locally on the VPS:

```bash
git clone https://github.com/crediblemark-official/GDriveS3.git
cd GDriveS3
cp .env.example .env
# Edit .env with your secrets and domain URLs
docker compose -f docker-compose.dokploy.yml up -d
```

> [!TIP]
> To avoid exposing `:8787` and `:9000` directly on public interfaces when using a local reverse proxy, bind ports to loopback (`127.0.0.1:8787:8787` and `127.0.0.1:9000:9000`) or allow only your proxy through `ufw`.

### Option A: Caddy (Automatic HTTPS)

```caddyfile
drive.yourdomain.com {
    reverse_proxy localhost:8787
}

s3.yourdomain.com {
    reverse_proxy localhost:9000
}
```

### Option B: Nginx (Zero-Buffering Streaming for Large S3 Uploads)

Disable request body buffering and size caps on the S3 vhost so multi-gigabyte `PutObject` / `UploadPart` requests stream straight to Google Drive instead of hitting HTTP `413` or buffering to VPS disk:

```nginx
server {
    listen 443 ssl http2;
    server_name drive.yourdomain.com;

    client_max_body_size 512M;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_request_buffering off;
    }
}

server {
    listen 443 ssl http2;
    server_name s3.yourdomain.com;

    client_max_body_size 0;
    proxy_read_timeout 600s;
    proxy_send_timeout 600s;

    location / {
        proxy_pass http://127.0.0.1:9000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_request_buffering off;
        proxy_buffering off;
    }
}
```

---

## 5. Cloudflare Tunnel (`cloudflared` — Zero Open Ports)

Ideal for homelabs, NATed home servers, or private VPS setups without opening firewall ports:

1. Run GDriveS3 locally (`docker compose -f docker-compose.dokploy.yml up -d` or `systemd`).
2. Create a tunnel in Cloudflare Zero Trust (**Networks &rarr; Tunnels**) and map two **Public Hostnames**:
   - `drive.yourdomain.com` &rarr; `HTTP` `localhost:8787`
   - `s3.yourdomain.com` &rarr; `HTTP` `localhost:9000`
3. Set `GDRIVES3_GOOGLE_REDIRECT_URI=https://drive.yourdomain.com/api/accounts/callback`, `GDRIVES3_S3_PUBLIC_URL=https://s3.yourdomain.com`, and `GDRIVES3_TRUST_PROXY=true`.

> [!NOTE]
> Cloudflare Free plans enforce a 100 MB per-request upload limit through Cloudflare's proxy. Use **S3 Multipart Upload** (for example `partSize: 10–50 MB` in AWS SDK / `rclone --s3-chunk-size 32M`, or the Admin Panel's built-in sliced upload) to upload multi-gigabyte files cleanly through Cloudflare Tunnel.

---

## 6. Bare-Metal VPS (Bun + `systemd`)

For running directly on Ubuntu/Debian without Docker:

```bash
curl -fsSL https://bun.sh/install | bash
git clone https://github.com/crediblemark-official/GDriveS3.git /opt/gdrives3
cd /opt/gdrives3
bun install
cp .env.example .env
# Edit .env (set GDRIVES3_DATA_DIR=/var/lib/gdrives3-data, GDRIVES3_S3_PUBLIC_URL, etc.)
bun run build
```

Create `/etc/systemd/system/gdrives3.service`:

```ini
[Unit]
Description=GDriveS3 Object Storage Gateway
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/gdrives3
EnvironmentFile=/opt/gdrives3/.env
Environment=NODE_ENV=production
ExecStart=/root/.bun/bin/bun run start
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

Enable and start the service:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now gdrives3
sudo systemctl status gdrives3
```

---

## Post-Deploy Verification

1. **Health check**: `curl https://drive.yourdomain.com/api/health` &rarr; `{"ok":true,"status":"healthy"}`.
2. **Google Cloud Console**: Verify `https://drive.yourdomain.com/api/accounts/callback` is listed under **Authorized redirect URIs**.
3. **Dashboard check**: Open `https://drive.yourdomain.com`, sign in, change the default password if prompted, and verify **Endpoint AWS S3** shows `https://s3.yourdomain.com` (without `:9000`). If needed, update **Public S3 Endpoint URL** directly under **Pengaturan**.
