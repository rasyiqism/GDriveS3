# External S3 Layer 2 Pool

**Layer 2 S3 Pool** replaces local disk fallback with a prioritized pool of external **S3-compatible providers**—such as **Cloudflare R2**, **Backblaze B2**, **Storj DCS**, **Neon Object Storage**, **Supabase Storage**, or **MinIO**—preserving **zero local disk storage** on your VPS.

![Layer 2 S3 Pool](/screenshots/layer2-pool.png)

---

## How Layer 2 Works

1. **Primary Write to Google Drive**: Every `PutObject` and `UploadPart` streams straight to Google Drive first.
2. **Automatic Failover on Drive Errors**: If Drive fails (no eligible accounts, 750 GB/day cap reached, revoked token, or upstream `429`/`5xx`) and Layer 2 is enabled, GDriveS3 fails over across active Layer 2 providers ordered by **`priority ASC, storageUsage ASC`**.
3. **Multi-Provider Failover**: If Provider #1 returns an error or reaches its configured `storageLimit`, GDriveS3 automatically tries Provider #2, #3, and so on.
4. **Transparent Reads & Copies**: Objects residing on Layer 2 serve `GetObject`, byte-range `206` requests, `HeadObject`, `CopyObject`, and `DeleteObject` seamlessly through your normal GDriveS3 endpoint.
5. **Auto-Migration Back to Drive**: When **Auto-migrasi ke Google Drive tiap 1 jam** is enabled, the background sweeper streams Layer 2 objects back to Google Drive, updates SQLite pointers, deletes the temporary copies from Layer 2, and frees your free-tier S3 quota. You can also trigger migration on demand via **Migrasikan ke Drive**.

---

## Supported Providers & Presets

Any S3-compatible provider using **AWS Signature V4** (`path-style` or `virtual-hosted-style`) works out of the box. Built-in quick presets in **Layer 2 S3 Pool → + Tambah Provider S3**:

| Preset | Typical Endpoint | Region | Path-Style |
|---|---|---|---|
| **Cloudflare R2** | `https://<ACCOUNT_ID>.r2.cloudflarestorage.com` | `auto` | Yes |
| **Backblaze B2** | `https://s3.us-west-004.backblazeb2.com` | `us-west-004` | Yes |
| **Storj DCS** | `https://gateway.storjshare.io` | `us1` | Yes |
| **Neon Object Storage** | `https://<BRANCH_S3_ENDPOINT>` (`AWS_ENDPOINT_URL_S3`) | `us-east-2` | Yes (Required) |
| **Supabase Storage** | `https://<PROJECT_REF>.supabase.co/storage/v1/s3` | `ap-southeast-1` | Yes |
| **MinIO / Custom** | `https://s3.example.com` | `us-east-1` | Configurable |

---

## Security & Quota Safeguards

- **Encrypted Credentials**: `secretAccessKey` is encrypted at rest using **AES-256-GCM**.
- **Delete Guard (`409 Conflict`)**: A Layer 2 provider cannot be deleted while objects in SQLite still reference it (`Migrasikan ke Drive` first).
- **SSRF Protection**: Provider endpoints block cloud metadata addresses (`169.254.169.254`, `metadata.google.internal`, `*.internal`).
- **Connection Test**: Click **Uji Koneksi** (`HEAD` bucket with `ListObjectsV2 max-keys=1` fallback) to validate credentials before relying on failover.
