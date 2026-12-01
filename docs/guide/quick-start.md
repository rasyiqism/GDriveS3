# Quick Start

Get GDriveS3 running locally or on a VPS in under 5 minutes.

---

## Prerequisites

- **Bun** `>= 1.2` (`curl -fsSL https://bun.sh/install | bash`)
- A **Google Cloud** project with **Google Drive API** enabled ([Google OAuth Setup](/guide/google-oauth))

---

## 1. Install Dependencies & Configure `.env`

```bash
git clone https://github.com/crediblemark-official/GDriveS3.git
cd GDriveS3
bun install
cp .env.example .env
```

Edit `.env` with a strong admin password, an encryption key (`openssl rand -base64 32`), and your Google OAuth credentials:

```env
GDRIVES3_ADMIN_EMAIL="admin@yourdomain.com"
GDRIVES3_ADMIN_PASSWORD="use-a-strong-password"
GDRIVES3_ENCRYPTION_KEY="<output-of-openssl-rand-base64-32>"

GDRIVES3_GOOGLE_CLIENT_ID="xxx.apps.googleusercontent.com"
GDRIVES3_GOOGLE_CLIENT_SECRET="GOCSPX-xxx"
GDRIVES3_GOOGLE_REDIRECT_URI="http://localhost:8787/api/accounts/callback"
```

> [!IMPORTANT]
> If you leave `GDRIVES3_ENCRYPTION_KEY` empty, GDriveS3 auto-generates `<dataDir>/.enckey` on first boot. Back up either the env var or `.enckey` alongside `gdrives3.db`.

---

## 2. Run in Development or Production

### Development Mode (Backend + Vite HMR)

```bash
# Terminal 1: Backend server (S3 :9000 & API/Panel :8787)
bun run dev

# Terminal 2: Vue 3 panel dev server (:5173 proxied to :8787)
bun run dev:panel
```

### Production Build & Start

```bash
bun run build
bun run server/index.ts
```

The compiled static panel in `panel/dist/` is served directly by Elysia on `http://localhost:8787`.

---

## 3. First Login & Security Check

1. Open `http://localhost:8787` in your browser.
2. Sign in with the `GDRIVES3_ADMIN_EMAIL` and `GDRIVES3_ADMIN_PASSWORD` configured in `.env` (or default `admin@gdrives3.local` / `change-me-now`).
3. If you started with the default password, GDriveS3 flags `mustChangePassword` and blocks mutating API calls until you update your password via the top banner (**Ubah Password**).

---

## Next Steps

1. Link your first Google account in [Google Drive Pool](/features/drive-pool).
2. Optionally configure free backup providers in [Layer 2 S3 Pool](/features/layer2-s3).
3. Create a bucket and an S3 Access Key, then test with [Client Integrations](/clients/integrations).
