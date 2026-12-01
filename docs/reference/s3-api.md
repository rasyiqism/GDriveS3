# S3 API Compatibility Reference

GDriveS3 implements a practical Path-Style subset of the AWS S3 REST API on `GDRIVES3_S3_PORT` (default `:9000`) authenticated with **AWS Signature V4**.

---

## Supported Operations

### Service & Buckets

| Operation | HTTP Request | Notes |
|---|---|---|
| `ListBuckets` | `GET /` | Filtered by Access Key `allowedBuckets` when scoped |
| `CreateBucket` | `PUT /:bucket` | Validates S3 DNS bucket names (`^[a-z0-9.-]{3,63}$`) |
| `HeadBucket` | `HEAD /:bucket` | `200` if exists, `404` otherwise |
| `DeleteBucket` | `DELETE /:bucket` | Returns `409 BucketNotEmpty` if objects exist |
| `ListObjectsV2` | `GET /:bucket` | Supports `prefix`, `delimiter`, `max-keys`, `start-after`, `continuation-token` |

### Objects

| Operation | HTTP Request | Notes |
|---|---|---|
| `PutObject` | `PUT /:bucket/*` | Supports 0-byte objects, `aws-chunked` framing, `x-amz-content-sha256` verification, and `x-amz-meta-*` headers |
| `GetObject` | `GET /:bucket/*` | Supports `Range` (`206 Partial Content`), multipart stitched streaming, and emits `x-amz-meta-*` |
| `HeadObject` | `HEAD /:bucket/*` | Returns `ETag`, `Content-Type`, `Content-Length`, `Last-Modified`, `Accept-Ranges`, and `x-amz-meta-*` |
| `CopyObject` | `PUT /:bucket/*` + `x-amz-copy-source` | Independent copy (multipart & Layer 2 supported); supports `x-amz-metadata-directive: REPLACE` |
| `DeleteObject` | `DELETE /:bucket/*` | Removes Drive/Layer 2 file (queues retries on failure) and decrements usage |
| `DeleteObjects` | `POST /:bucket?delete` | Batch delete up to 1000 keys with bounded concurrency and `<Quiet>true</Quiet>` support |

### Multipart Upload

| Operation | HTTP Request | Notes |
|---|---|---|
| `CreateMultipartUpload` | `POST /:bucket/*?uploads` | Stores `contentType` and `x-amz-meta-*` |
| `UploadPart` | `PUT /:bucket/*?uploadId=...&partNumber=...` | Validates `partNumber` (`1–10000`) and `x-amz-content-sha256` |
| `CompleteMultipartUpload` | `POST /:bucket/*?uploadId=...` | Validates `bucketId`, `objectKey`, and `<Part>` list/ETags when provided |
| `AbortMultipartUpload` | `DELETE /:bucket/*?uploadId=...` | Deletes uploaded Drive/Layer 2 parts and decrements usage |
| `ListParts` | `GET /:bucket/*?uploadId=...` | Supports `max-parts` and `part-number-marker` pagination |
| `ListMultipartUploads` | `GET /:bucket?uploads` | Supports `max-uploads` and `key-marker` pagination |

---

## Unsupported S3 Features

The following S3 capabilities are outside GDriveS3's scope:
- Virtual-hosted-style bucket URLs (`<bucket>.s3.domain.com`)
- Object versioning, Object Lock, ACLs, and Bucket Policies
- Presigned `POST` browser form uploads (Presigned `GET` / `PUT` / `HEAD` query URLs are supported)
- `PutBucketWebsite` / static website hosting
