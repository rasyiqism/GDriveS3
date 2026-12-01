# Panel REST API Reference

The Web Panel REST API runs on `GDRIVES3_PORT` (default `:8787`) under `/api`. All endpoints except `/api/health`, `/api/auth/login`, `/api/auth/logout`, and `/api/accounts/callback` require a valid `gdrives3_session` HttpOnly cookie with `admin` role.

---

## Authentication

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/health` | Public healthcheck (`{ ok: true, status: "healthy" }`) |
| `POST` | `/api/auth/login` | Session login (rate-limited: 10 failures / 5 min) |
| `POST` | `/api/auth/logout` | Destroy current session cookie |
| `GET` | `/api/me` | Current authenticated user profile & `mustChangePassword` flag |
| `POST` | `/api/auth/change-password` | Update admin password & revoke all other sessions |

---

## Google Drive Pool

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/accounts` | List linked Google Drive accounts & quota telemetry |
| `GET` | `/api/accounts/connect` | Generate Google OAuth 2.0 consent URL (`gdrives3_oauth_state`) |
| `GET` | `/api/accounts/callback` | OAuth callback exchanging code for encrypted refresh token |
| `PATCH` | `/api/accounts/:id` | Update account balancing weight (`0–100`) |
| `POST` | `/api/accounts/:id/sync` | Refresh account quota from Google Drive API |
| `DELETE` | `/api/accounts/:id` | Disconnect Google Drive account from pool |

---

## External S3 Layer 2 Pool

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/layer2/providers` | List configured external S3 Layer 2 providers |
| `POST` | `/api/layer2/providers` | Add external S3 provider (encrypts `secretAccessKey`) |
| `PATCH` | `/api/layer2/providers/:id` | Update provider config, priority, limit, or `active`/`disabled` status |
| `DELETE` | `/api/layer2/providers/:id` | Delete provider (`409` if objects still reference it) |
| `POST` | `/api/layer2/providers/:id/test` | Test connectivity (`HEAD` / `ListObjectsV2`) to external S3 bucket |
| `GET` | `/api/layer2/status` | Get Layer 2 failover config and stored object stats |
| `PUT` | `/api/settings/layer2` | Update `enabled`, `autoSyncToDrive`, `notifyOnFallback` |
| `POST` | `/api/layer2/sync` | Migrate objects on Layer 2 S3 back to Google Drive |

---

## Buckets, Objects & Presigning

| Method | Path | Description |
|---|---|---|
| `GET` / `POST` / `DELETE` | `/api/buckets`, `/api/buckets/:id` | List, create, and delete empty buckets |
| `GET` | `/api/buckets/:id/objects` | List objects (optional `?prefix=`) |
| `POST` | `/api/buckets/:id/upload` | Direct browser upload (`?key=`) |
| `POST` | `/api/buckets/:id/multipart/initiate` | Start browser multipart upload |
| `POST` | `/api/buckets/:id/multipart/part` | Upload part (`?uploadId=&partNumber=`) |
| `POST` | `/api/buckets/:id/multipart/complete` | Complete browser multipart upload |
| `POST` | `/api/buckets/:id/multipart/abort` | Abort browser multipart upload |
| `POST` | `/api/buckets/:id/folder` | Create virtual folder marker |
| `GET` | `/api/buckets/:id/download` | Download object (`?key=`) |
| `DELETE` | `/api/buckets/:id/objects` | Delete object (`?key=`) |
| `POST` | `/api/buckets/:id/presign` | Generate S3 SigV4 Presigned URL (`GET`, `PUT`, `HEAD`) |

---

## Keys, Settings, Audit & Telemetry

| Method | Path | Description |
|---|---|---|
| `GET` / `POST` / `DELETE` | `/api/keys`, `/api/keys/:id` | Manage scoped S3 Access Keys |
| `GET` | `/api/stats` | Aggregate pool, Layer 2, Drive telemetry, and `s3Endpoint`/`s3Port` |
| `GET` / `PUT` | `/api/settings/balancing` | Read/update active balancing strategy |
| `GET` / `PUT` | `/api/settings/webhook` | Read/update webhook notifications |
| `POST` | `/api/settings/webhook/test` | Send test webhook payload |
| `GET` / `PUT` | `/api/settings/cors` | Read/update dynamic S3 CORS policy |
| `POST` | `/api/storage/gc` | Sweep stale multipart uploads & retry pending deletes |
| `GET` / `POST` | `/api/storage/pending-deletes`, `/retry` | Inspect and retry failed Drive/Layer 2 deletes |
| `POST` | `/api/storage/audit`, `/cleanup` | Reconcile Drive vs SQLite metadata and clean orphans |
| `GET` | `/api/storage/backup` | Download consistent SQLite snapshot (`VACUUM INTO`) |
| `GET` / `DELETE` | `/api/logs` | View or clear recent in-memory HTTP telemetry logs |
