# Introduction

**GDriveS3** is a lightweight, self-hosted **AWS S3-compatible object storage gateway** backed by a multi-account **Google Drive** storage pool and an optional **External S3 Layer 2 Pool** (Cloudflare R2, Backblaze B2, Storj, Neon Object Storage, Supabase Storage, MinIO).

Built on the **Bun** runtime with **ElysiaJS**, **Drizzle ORM (`bun:sqlite`)**, and a **Vue 3 + Tailwind CSS v4** Admin Panel, GDriveS3 turns pooled Google Drive space into a standard Path-Style S3 endpoint without storing object payloads on your server's local disk.

---

## Core Architecture Highlights

| Component | Default Port | Purpose |
|---|---|---|
| **S3 API Gateway** | `:9000` (`GDRIVES3_S3_PORT`) | AWS SigV4 authenticated S3 endpoint for CLI, SDKs, and rclone |
| **Admin Web Panel & REST API** | `:8787` (`GDRIVES3_PORT`) | Web management UI, OAuth callback, File Manager, Layer 2 Pool, & Settings |
| **SQLite Metadata Store** | `gdrives3-data/gdrives3.db` | Buckets, object manifests, multipart parts, encrypted tokens & S3 keys |

---

## Key Capabilities

- **Zero Local Object Storage**: Objects stream straight between clients, Google Drive API v3, and External S3 Layer 2 providers. Your VPS disk only holds lightweight SQLite metadata.
- **Multi-Account Google Drive Pool**: Combine multiple Google accounts with **Round Robin** (weighted), **Least Used**, **Fill First**, or **Hash Key** balancing, plus automatic failover when an account token is revoked or hits quota.
- **External S3 Layer 2 Failover**: When Google Drive accounts fail or exhaust their 750 GB/day upload cap, uploads fail over seamlessly to prioritized free-tier S3 providers and can automatically migrate back to Drive every hour.
- **Encrypted at Rest**: OAuth refresh tokens, S3 Access Key secrets, and Layer 2 S3 credentials are encrypted in SQLite using **AES-256-GCM**.
- **Built-In Admin Panel**: Virtual folder browser, text/image previews, >10 MB sliced multipart uploads, optional client-side WebP optimization, 1-click Presigned URLs, audit/reconciliation, and webhook alerts.

---

## Ideal Use Cases

GDriveS3 is designed for:
- Personal and team backups (`rclone`, `restic`, `kopia`, `aws s3 sync`)
- Media and document archives for homelabs and internal apps
- Pooling multiple free Google Drive & free-tier S3 accounts under a single S3 endpoint

> [!NOTE]
> GDriveS3 uses **Path-Style** addressing (`forcePathStyle: true`). Virtual-hosted-style buckets (`bucket.s3.domain.com`), object versioning, ACLs, and Presigned POST are not part of the implemented S3 subset.
