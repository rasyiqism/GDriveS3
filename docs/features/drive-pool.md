# Google Drive Storage Pool

The **Google Drive Pool** lets you combine multiple Google Drive accounts into a unified S3 storage pool with automatic load balancing, quota tracking, and failover.

![Google Drive Pool](/screenshots/drive-pool.png)

---

## How Accounts Work

- When an account is linked via OAuth, GDriveS3 creates (or reuses) a top-level `GDriveS3` folder in that account's Google Drive.
- Inside `GDriveS3/`, each S3 bucket maps to its own subfolder: `GDriveS3/<bucket-name>/`.
- Refresh tokens are encrypted at rest with **AES-256-GCM**.
- Each Google Drive account enforces a **750 GB/day** upload cap (`DAILY_UPLOAD_LIMIT`); once reached for the current UTC day, the balancer skips that account until the next day.

---

## Account Weight & Pool Controls

On the **Google Drive Pool** page:
- **Bobot (Weight, `0–100`)**: Controls proportional selection in **Round Robin** mode. Setting `weight = 0` temporarily excludes an account from receiving new uploads without disconnecting it.
- **Sinkronisasi**: Queries Google Drive `about` API to refresh `storageUsage` and `storageLimit` and evaluates webhook quota alerts.
- **Putuskan**: Removes the account from the SQLite pool.

---

## Balancing Strategies

Select the active strategy directly on the **Dashboard**:

![Dashboard & Balancing Strategy](/screenshots/dashboard.jpg)

| Strategy | ID | Behavior |
|---|---|---|
| **Round Robin** | `round_robin` | Cycles deterministically across eligible accounts weighted by each account's `weight` (`1–20` slots). |
| **Least Used** | `least_used` | Selects the eligible account with the largest remaining free storage (`storageLimit - storageUsage`). |
| **Fill First** | `fill_first` | Writes to the oldest connected account until full before moving to the next account. |
| **Hash Key** | `hash` | Hashes `objectKey` so uploads with the same key consistently route to the same account. |

---

## Automatic Token Failover

If refreshing an account's access token fails with `invalid_grant` or a token refresh error:
1. `Balancer` marks that account as `revoked` in SQLite.
2. Optionally dispatches an `auth_error` webhook notification.
3. Automatically fails over to the next eligible account in the pool before falling back to [Layer 2 S3 Pool](/features/layer2-s3).
