<div align="center">
  <img src="docs/public/logo.svg" alt="GDriveS3 Logo" width="84" height="84" />
  <h1>GDriveS3</h1>
  <p>
    <strong>Open-Source S3-Compatible Object Storage Gateway over Google Drive.</strong><br />
    Multi-account Drive pooling, zero local object storage, Layer 2 external S3 failover, AES-256-GCM encryption at rest, and a modern Vue 3 Admin Panel — powered by Bun + ElysiaJS + SQLite.
  </p>

  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
    <a href="https://github.com/crediblemark-official/GDriveS3/actions/workflows/ci.yml"><img src="https://github.com/crediblemark-official/GDriveS3/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="https://github.com/crediblemark-official/GDriveS3/actions/workflows/docker.yml"><img src="https://github.com/crediblemark-official/GDriveS3/actions/workflows/docker.yml/badge.svg" alt="Docker" /></a>
    <a href="https://gdrives3.crediblemark.com/"><img src="https://img.shields.io/badge/docs-gdrives3.crediblemark.com-10b981" alt="Documentation" /></a>
    <img src="https://img.shields.io/badge/built%20with-Bun%20%2B%20TypeScript-18181b" alt="Built with Bun + TypeScript" />
  </p>

  <p>
    <a href="https://gdrives3.crediblemark.com/">Documentation</a> &bull;
    <a href="#quick-start">Quick Start</a> &bull;
    <a href="#screenshots">Screenshots</a> &bull;
    <a href="https://gdrives3.crediblemark.com/ARCHITECTURE">Architecture</a> &bull;
    <a href="https://github.com/crediblemark-official/GDriveS3/issues">Report Issue</a>
  </p>
</div>

---

## Key Features

- **S3-Compatible API (`:9000`)**: Supports AWS Signature V4 (`Authorization` header & Presigned URLs), `ListBuckets`, `CreateBucket`, `DeleteBucket`, `HeadBucket`, `PutObject`, `GetObject` (byte-range streaming), `HeadObject`, `CopyObject`, `DeleteObject`, `Multi-Object Delete`, and **S3 Multipart Upload**.
- **Google Drive Storage Pool**: Combine multiple Google Drive accounts into a single storage pool with load-balancing strategies (*Round Robin*, *Least Used*, *Fill First*, *Hash Key*) and clean folder mapping under `GDriveS3/<bucket>/`.
- **Layer 2 External S3 Pool (Zero Local Storage)**: Automatically fails over when Google Drive hits quotas or rate limits across a prioritized pool of external S3 providers (**Cloudflare R2**, **Backblaze B2**, **Storj**, **Neon Object Storage**, **Supabase S3**, **MinIO**) without touching local VPS disk, with hourly or manual migration back to Google Drive.
- **Zero Local Object Storage**: Files stream directly to Google Drive API v3 (or Layer 2 S3) via resumable/streaming uploads; only metadata lives in local SQLite (`gdrives3-data/gdrives3.db`).
- **Encrypted at Rest**: Google OAuth refresh tokens, S3 Secret Access Keys, and Layer 2 credentials are encrypted in SQLite using **AES-256-GCM**.
- **Admin Web Panel (`:8787`)**: File Manager with virtual folder navigation, file previews, *sliced multipart upload* (>10 MB), optional client-side image optimization, 1-click Presigned URL generator, webhook alerts, dynamic S3 CORS settings, Drive ↔ SQLite audit/reconcile, 1-click `.db` snapshot backup, and real-time HTTP **Activity Logs**.

---

## Screenshots

### Dashboard & Balancing Strategy
![GDriveS3 Dashboard](docs/public/screenshots/dashboard.jpg)

### File Manager
![GDriveS3 File Manager](docs/public/screenshots/file-manager.png)

### Google Drive Pool
![Google Drive Pool](docs/public/screenshots/drive-pool.png)

### Layer 2 External S3 Pool
![Layer 2 S3 Pool](docs/public/screenshots/layer2-pool.png)

### S3 Access Keys
![S3 Access Keys](docs/public/screenshots/access-keys.png)

### Live Activity Logs
![Live Activity Logs](docs/public/screenshots/activity-logs.png)

### Settings (Webhook, CORS, Audit & Backup)
![Settings](docs/public/screenshots/settings.jpg)

---

## Directory Structure

```text
.
├── server/                 # Backend (Bun + Elysia + Drizzle ORM)
│   ├── api/                # Panel REST API (auth, accounts, layer2, buckets, keys, settings, logs)
│   ├── core/               # Config, AES-256-GCM cipher, CORS, Layer 2 config, webhook & logger
│   ├── db/                 # SQLite schema & bun:sqlite connection
│   ├── drive/              # Google Drive OAuth2, Resumable Client, & Balancer
│   ├── s3/                 # SigV4 auth, XML serializer, Multipart, External S3 Client, & Engine
│   └── index.ts            # Main entrypoint dual listener (:9000 & :8787)
├── panel/                  # Frontend Admin Panel (Vue 3 + Vite + Tailwind v4)
│   └── src/
│       ├── components/     # AppLayout, AppIcon, BottomSheet, Modals, Snippets
│       ├── composables/    # useTheme & useToast
│       ├── lib/            # Formatters, clipboard helper & client-side image optimizer
│       └── views/          # Dashboard, Buckets, FileManager, Accounts, Layer2, Keys, Logs, Settings, Login
├── docs/                   # Documentation & VitePress Live Docs
│   ├── .vitepress/         # VitePress configuration
│   ├── guide/              # Introduction, Quick Start, Google OAuth setup
│   ├── features/           # Drive Pool, Layer 2 S3 Pool, File Manager, Access Keys
│   ├── clients/            # AWS CLI, rclone, Node.js, Python integration guides
│   ├── reference/          # S3 API compatibility & Panel REST API reference
│   ├── deployment/         # Environment variables, Docker, Dokploy & HTTPS
│   ├── operations/         # Security model, backups, audit & troubleshooting
│   ├── USER_GUIDE.md       # Consolidated user guide
│   └── ARCHITECTURE.md     # Architecture & cryptography reference
├── tests/                  # Unit & integration tests (bun test)
├── package.json            # Root dependencies & scripts
├── build.ts                # Production build pipeline
└── tsconfig.json           # Strict TypeScript configuration
```

---

## Quick Start

### 1. Installation & Environment Setup
```bash
bun install
cp .env.example .env
```
Configure your **Google OAuth 2.0** credentials in `.env` (`GDRIVES3_GOOGLE_CLIENT_ID`, `GDRIVES3_GOOGLE_CLIENT_SECRET`, `GDRIVES3_GOOGLE_REDIRECT_URI`). See the [User Guide](docs/USER_GUIDE.md) for step-by-step instructions.

### 2. Development Mode
```bash
# Terminal 1: Backend Server (S3 on :9000 & API/Panel on :8787)
bun run dev

# Terminal 2: Vite Panel HMR (on :5173 proxied to :8787)
bun run dev:panel
```

### 3. Production Build
```bash
bun run build
```
The compiled static panel from `panel/dist` is automatically served by Elysia on port `8787` (`http://localhost:8787`).

### 4. Docker / Dokploy Deployment
Prebuilt container images and deployment templates are documented in the [Docker & Dokploy Guide](https://gdrives3.crediblemark.com/deployment/docker-dokploy).

### 5. Live Documentation (VitePress)
```bash
# Preview documentation locally
bun run docs:dev

# Build static documentation site to docs/.vitepress/dist
bun run docs:build
```

---

## Testing with AWS CLI

After creating a **Bucket** and an **S3 Access Key** in the web panel:

```bash
export AWS_ACCESS_KEY_ID="GDS3..."
export AWS_SECRET_ACCESS_KEY="..."

# Create a bucket
aws s3 mb s3://my-bucket --endpoint-url http://localhost:9000

# Upload a file directly to Google Drive
aws s3 cp ./file.pdf s3://my-bucket/ --endpoint-url http://localhost:9000

# List bucket contents
aws s3 ls s3://my-bucket/ --endpoint-url http://localhost:9000
```

---

## Limitations & Ideal Use Cases

GDriveS3 is built for **personal/team backups, media archives, and homelab storage** over Google Drive. Keep these architectural boundaries in mind before deploying:

- **Google Drive API Limits & Double-Hop Proxy**: All object transfers stream through the GDriveS3 server and are subject to Google Drive's API rate limits and 750 GB/day per-account upload cap. Built-in exponential backoff retries `429`/`5xx` responses, and Drive telemetry is exposed on the Dashboard.
- **External S3 Layer 2 Pool (Zero Local Storage)**: When Google Drive uploads fail (quota exceeded, rate limit, revoked token, or empty pool), GDriveS3 can automatically failover to a prioritized pool of free/external S3-compatible providers (Cloudflare R2, Backblaze B2, Storj, Neon Object Storage, Supabase S3, MinIO) with zero local VPS disk storage and migrate them back to Google Drive automatically or on demand from the **Layer 2 S3 Pool** menu.
- **Single-Node SQLite State**: Bucket/object metadata and multipart manifests live in local SQLite (`gdrives3.db`). Always back up both `gdrives3.db` (via the 1-click Snapshot button in Settings) and `GDRIVES3_ENCRYPTION_KEY` / `.enckey`.
- **Google OAuth Testing Mode Expiry**: Unverified Google Cloud OAuth apps in *Testing* mode expire refresh tokens every 7 days. Switch your consent screen to *In Production* (or *Internal* for Workspace) for long-running pools.
- **S3 Subset**: Uses **Path-Style** addressing (`forcePathStyle: true`) and supports scoped per-bucket/read-only Access Keys, but does not implement virtual-hosted-style buckets, object versioning, ACLs, or Presigned POST.

---

## Contributing

Contributions, bug reports, and feature ideas are welcome!

1. Fork this repository and create a feature branch (`git checkout -b feat/my-feature`).
2. Make your changes and run type checks and tests before opening a pull request:
   ```bash
   bun run typecheck
   bun test
   ```
3. Open a [Pull Request](https://github.com/crediblemark-official/GDriveS3/pulls) or report issues via [GitHub Issues](https://github.com/crediblemark-official/GDriveS3/issues).

---

## License

Open-source software released under the [MIT License](LICENSE).
