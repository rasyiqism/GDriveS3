# Environment Variables

GDriveS3 reads configuration from environment variables and `.env` in the project root. Legacy `G3_*` prefixes are also supported as fallbacks for `GDRIVES3_*`.

---

## Full Reference

| Variable | Default | Description |
|---|---|---|
| `GDRIVES3_PORT` | `8787` | Web Panel & REST API listening port (`PORT` also accepted as fallback) |
| `GDRIVES3_S3_PORT` | `9000` | AWS S3 API gateway listening port |
| `GDRIVES3_S3_PUBLIC_URL` | *(empty)* | Public S3 URL (e.g. `https://s3.yourdomain.com`) used for startup banner, presigned URLs & snippets (can also be set in **Pengaturan** UI or auto-detected from S3 traffic) |
| `GDRIVES3_PANEL_PUBLIC_URL` | *(auto from OAuth URI)* | Optional public Admin Panel URL for the startup banner (auto-derived from `GDRIVES3_GOOGLE_REDIRECT_URI` when non-localhost) |
| `GDRIVES3_HOST` | `0.0.0.0` | Network interface bind address |
| `GDRIVES3_DATA_DIR` | `./gdrives3-data` | Persistent directory for `gdrives3.db` and `.enckey` |
| `GDRIVES3_ADMIN_EMAIL` | `admin@gdrives3.local` | Initial/synced admin login email |
| `GDRIVES3_ADMIN_PASSWORD` | `change-me-now` | Initial/synced admin password |
| `GDRIVES3_ENCRYPTION_KEY` | *(auto-generated)* | Base64-encoded 32-byte key for AES-256-GCM encryption (`openssl rand -base64 32`) |
| `GDRIVES3_GOOGLE_CLIENT_ID` | *(empty)* | Google Cloud OAuth 2.0 Web Client ID |
| `GDRIVES3_GOOGLE_CLIENT_SECRET` | *(empty)* | Google Cloud OAuth 2.0 Client Secret |
| `GDRIVES3_GOOGLE_REDIRECT_URI` | `http://localhost:8787/api/accounts/callback` | Authorized OAuth callback URL matching your panel domain |
| `GDRIVES3_TRUST_PROXY` | `false` | Set `true` behind Caddy/Nginx/Traefik so login rate-limiting reads `X-Forwarded-For` / `X-Real-IP` |
| `GDRIVES3_COOKIE_SECURE` | `false` | Force `Secure` flag on `gdrives3_session` cookie (also auto-enabled on HTTPS requests) |
| `GDRIVES3_ENFORCE_PASSWORD_CHANGE` | `true` | Set `false` to allow API mutations even while `mustChangePassword` is `1` |
| `GDRIVES3_DEV` | `true` (unless `NODE_ENV=production`) | Enables Vite dev origin (`localhost:5173`) CORS on the panel server |

---

## Example Production `.env`

```env
NODE_ENV=production
GDRIVES3_PORT=8787
GDRIVES3_S3_PORT=9000
GDRIVES3_S3_PUBLIC_URL=https://s3.yourdomain.com
GDRIVES3_DATA_DIR=/var/lib/gdrives3-data
GDRIVES3_TRUST_PROXY=true

GDRIVES3_ADMIN_EMAIL=admin@yourdomain.com
GDRIVES3_ADMIN_PASSWORD=your-strong-admin-password
GDRIVES3_ENCRYPTION_KEY=replace-with-32-byte-base64-key

GDRIVES3_GOOGLE_CLIENT_ID=xxx.apps.googleusercontent.com
GDRIVES3_GOOGLE_CLIENT_SECRET=GOCSPX-xxx
GDRIVES3_GOOGLE_REDIRECT_URI=https://panel.yourdomain.com/api/accounts/callback
```
