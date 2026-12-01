# S3 Access Keys & Policies

Create scoped **AWS Signature V4** credentials for CLI tools, SDKs, and external apps.

![S3 Access Keys](/screenshots/access-keys.png)

---

## Key Structure & Encryption

- Generated Access Key IDs start with `GDS3...` (36 uppercase hex-suffixed characters).
- Secret Access Keys are 32-byte random `base64url` tokens displayed **once** upon creation and stored in SQLite encrypted with **AES-256-GCM**.

---

## Permissions & Bucket Scoping

When creating an Access Key in **S3 Access Keys → + Buat Key**:

| Option | Values | Enforcement |
|---|---|---|
| **Permissions** | `read_write` / `read_only` | `read_only` rejects all `PUT`, `POST`, and `DELETE` S3 requests with `403 AccessDenied` (allowing `GET` and `HEAD`). |
| **Allowed Buckets** | `null` (all) or list of bucket names | Restricts `ListBuckets`, object operations, and `x-amz-copy-source` reads to the specified buckets only. |

---

## Presign Compatibility

When generating Presigned URLs from the panel (`POST /api/buckets/:id/presign`), GDriveS3 automatically selects an Access Key whose `permissions` and `allowedBuckets` authorize both the target bucket and HTTP method (`GET`, `PUT`, `HEAD`).
