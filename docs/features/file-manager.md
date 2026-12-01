# Buckets & File Manager

Manage S3 buckets, virtual folders, multipart uploads, client-side image optimization, and 1-click Presigned URLs directly from the Web Panel.

![File Manager](/screenshots/file-manager.png)

---

## Bucket Rules & Drive Mapping

- Bucket names must match S3 DNS rules: `3–63` characters using lowercase `a-z`, `0-9`, `.`, and `-`.
- Deleting a bucket via the panel or S3 API requires the bucket to have **0 objects** (`409 Conflict` / `BucketNotEmpty` if non-empty); any dangling in-progress multipart uploads are cleaned up automatically when deleting a bucket from the panel.
- Each bucket maps to `GDriveS3/<bucket-name>/` inside connected Google Drive accounts.

---

## File Manager Features

- **Virtual Folder Navigation**: Create `application/x-directory` folder markers (`prefix/`) and navigate nested prefixes via breadcrumbs.
- **Drag & Drop + Sliced Multipart Uploads**:
  - Files `<= 10 MB` upload in a single stream.
  - Files `> 10 MB` automatically split into `10 MB` chunks via `/api/buckets/:id/multipart/*` with live progress feedback and automatic `abort` on failure.
- **Client-Side Image Optimization**:
  - Optional toggle (**Optimasi Gambar**) resizes large raster images (`PNG`, `JPEG`, `WebP`) in the browser and converts them to `.webp` before upload, skipping `SVG` and `GIF` files automatically.
- **File Previews**:
  - Inline image preview and syntax-friendly text/code preview (for text files `< 500 KB`, with explicit status for 0-byte or oversized files).
- **1-Click Presigned URLs**:
  - Generate time-limited S3 SigV4 presigned links (`1 Hour`, `24 Hours`, or `7 Days`) using an Access Key whose policy allows the target bucket.
