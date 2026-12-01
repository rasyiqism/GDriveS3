# Security Model

GDriveS3 applies defense-in-depth across credential storage, S3 request signing, admin sessions, and outbound webhook/Layer 2 calls.

---

## Cryptography at Rest

- **AES-256-GCM** (`server/core/crypto.ts`) encrypts:
  - Google Drive OAuth `refresh_token` values (`drive_accounts`)
  - S3 Secret Access Keys (`s3_access_keys`)
  - External S3 Layer 2 Secret Access Keys (`external_s3_providers`)
- Passwords use `Bun.password.hashSync` / `verifySync` (Argon2id).

---

## S3 Signature V4 Hardening

- **Constant-Time Signature Comparison**: XOR timing-safe comparison prevents signature timing side-channels.
- **Replay Window Enforcement**:
  - Presigned URLs validate `X-Amz-Date` + `X-Amz-Expires` (`1–604800` seconds).
  - Standard `Authorization` requests validate `x-amz-date` formatting, `Credential` date matching, and a **±15 minute** clock skew window.
- **Payload Integrity**: When `x-amz-content-sha256` provides a 64-char hex digest, `S3Engine` verifies the streamed payload SHA-256 and deletes any uploaded Drive/Layer 2 object on mismatch (`XAmzContentSHA256Mismatch`).

---

## Panel Authentication & Rate Limiting

- **HttpOnly Session Cookie (`gdrives3_session`)**: 7-day expiry, `SameSite=Lax`, `Secure` on HTTPS or `GDRIVES3_COOKIE_SECURE=true`.
- **Login Brute-Force Protection**: 10 failed attempts per 5-minute window return `429` with `Retry-After`. Set `GDRIVES3_TRUST_PROXY=true` only when running behind a trusted reverse proxy so spoofed `X-Forwarded-For` headers cannot bypass rate limits.
- **Session Revocation**: Changing the admin password immediately invalidates all other active sessions in SQLite.
- **Default Password Guard**: When booted with the default `change-me-now` password, `mustChangePassword` blocks mutating panel API endpoints (`403 PasswordChangeRequired`) until changed.

---

## SSRF & CORS Protections

- **Webhooks**: Rejects non-HTTP(S) schemes, private/loopback/link-local IPs, IPv4-mapped IPv6 (`::ffff:...`), cloud metadata hosts, DNS resolutions pointing to internal IPs, and HTTP redirects (`redirect: "error"`), with a 10-second timeout.
- **Dynamic S3 CORS**: Configurable allowed origins, methods, headers, and `Access-Control-Max-Age` in **Pengaturan**, automatically emitting `Vary: Origin` for non-wildcard origins.
