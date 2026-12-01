---
layout: home

hero:
  name: "GDriveS3"
  text: "Object Storage over Google Drive"
  tagline: Pool multiple Google Drive accounts and external S3 Layer 2 providers into a lightweight, encrypted, Bun-powered AWS S3-compatible endpoint.
  image:
    src: /logo.svg
    alt: GDriveS3
  actions:
    - theme: brand
      text: Quick Start
      link: /guide/quick-start
    - theme: alt
      text: Layer 2 S3 Pool
      link: /features/layer2-s3
    - theme: alt
      text: Architecture
      link: /ARCHITECTURE

features:
  - title: AWS S3 & SigV4 Compatible
    details: Works with AWS CLI, rclone, AWS SDK v3, boto3, Presigned URLs, x-amz-meta-* headers, and Multipart Uploads on port 9000.
  - title: Multi-Account Drive Pool
    details: Combine Google Drive accounts with weighted Round Robin, Least Used, Fill First, or Hash Key balancing and automatic token failover.
  - title: External S3 Layer 2 Pool
    details: Automatic failover to Cloudflare R2, Backblaze B2, Storj, Neon Object Storage, Supabase, or MinIO with zero local VPS disk storage.
  - title: Zero Local Object Storage
    details: Object bytes stream straight to Google Drive API v3 or Layer 2 S3; local disk only stores lightweight SQLite WAL metadata.
  - title: Encrypted with AES-256-GCM
    details: Google Drive refresh tokens, S3 Secret Access Keys, and Layer 2 S3 credentials are encrypted at rest in SQLite.
  - title: Scoped Keys, Audit & Webhooks
    details: Enforce read-only and per-bucket S3 keys, reconcile Drive vs SQLite orphans, and send SSRF-protected Discord/Slack webhook alerts.
---
