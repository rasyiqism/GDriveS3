# Maintenance, Backups & Troubleshooting

Operational procedures for keeping SQLite metadata, Google Drive quotas, and Layer 2 S3 pools healthy.

---

## Database Persistence & Backups

GDriveS3 stores all bucket/object metadata, encrypted tokens, and S3 Access Keys in SQLite (`gdrives3.db` in WAL mode with `busy_timeout=5000`).

### 1-Click Snapshot Backup
In the Admin Panel, open **Pengaturan → Unduh Snapshot .db** (`GET /api/storage/backup`). GDriveS3 executes `VACUUM INTO` to produce a consistent, hot-safe SQLite snapshot even during active traffic.

### CLI Online Backup
```bash
sqlite3 /var/lib/gdrives3-data/gdrives3.db ".backup '/path/backup/gdrives3.db'"
```

> [!CAUTION]
> Always store `GDRIVES3_ENCRYPTION_KEY` (or `<dataDir>/.enckey`) separately from `gdrives3.db`. Without the encryption key, restored snapshots cannot decrypt Drive tokens or S3 secrets.

---

## Background Sweeper & Garbage Collection

Every 1 hour automatically (or on demand via **Dashboard → Garbage Collect**):
1. **Stale Multipart Uploads**: Aborts `multipart_uploads` older than 24 hours, removes uploaded parts from Drive/Layer 2, and decrements usage counters.
2. **Pending Delete Queue**: Retries failed Drive/Layer 2 file deletions stored in `pending_drive_deletes`.
3. **Layer 2 Auto-Migration**: If `autoSyncToDrive` is enabled, streams Layer 2 objects back to Google Drive and cleans up the external S3 copies.

---

## Drive ↔ SQLite Audit & Reconcile

Open **Pengaturan → Audit & Rekonsiliasi Google Drive** and click **Audit Drive**:
- **Missing in Drive**: Objects recorded in SQLite whose Drive file no longer exists—can be cleaned from SQLite (with usage counters decremented automatically).
- **Orphan in Drive**: Files inside `GDriveS3/` folders on Drive that are not referenced in SQLite—can be permanently deleted from Drive to reclaim quota.

![Settings — Webhook, S3 CORS, Audit & Snapshot Backup](/screenshots/settings.jpg)

---

## Live Activity Logs

Open **Log Aktivitas** in the sidebar to inspect live HTTP requests hitting both the Admin Panel API (`:8787`) and the S3 Endpoint (`:9000`) with response status codes, latency, and filter tabs (`Semua`, `S3 API`, `Panel API`, `Error / 4xx-5xx`).

![Live Activity Logs](/screenshots/activity-logs.png)

---

## Common Issues

| Symptom | Cause | Resolution |
|---|---|---|
| Account turns `revoked` after 7 days | Google OAuth app is still in *Testing* mode | Switch OAuth consent screen to *In Production* and re-link the account |
| `403 PasswordChangeRequired` on API mutations | Still using default `change-me-now` password | Change password in the panel banner (`Ubah Password`) |
| S3 client gets `403 SignatureDoesNotMatch` | Clock skew > 15 min or wrong `forcePathStyle` | Sync server NTP clock and ensure `forcePathStyle: true` |
| `409 Conflict` deleting bucket or Layer 2 provider | Bucket still contains objects, or provider holds failover objects | Empty the bucket or click **Migrasikan ke Drive** in **Layer 2 S3 Pool** |
