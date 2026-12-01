import { eq, and, asc, sql } from "drizzle-orm";
import type { AppDatabase } from "../db/client";
import {
  buckets,
  driveAccounts,
  externalS3Providers,
  multipartParts,
  objects,
  pendingDriveDeletes,
  type ManifestPart,
} from "../db/schema";
import type { Balancer } from "../drive/balancer";
import { DriveClient } from "../drive/client";
import type { TokenCipher } from "../core/crypto";
import type { GoogleOAuth } from "../drive/oauth";
import { notifyWebhookIfEnabled } from "../core/webhook";
import { logger } from "../core/logger";
import {
  LAYER2_ACCOUNT_PREFIX,
  isLayer2Account,
  toLayer2AccountId,
  extractLayer2ProviderId,
  getLayer2Config,
} from "../core/layer2Config";
import { ExternalS3Client } from "./externalClient";
import { MultipartEngine, type UploadPayloadFn } from "./multipart";

function parseByteRange(
  rangeHeader: string,
  totalSize: number
): { start: number; end: number } {
  const match = rangeHeader.trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!match || totalSize <= 0) {
    throw new Error("InvalidRange");
  }
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) {
    throw new Error("InvalidRange");
  }

  let start: number;
  let end: number;
  if (!rawStart) {
    // Suffix byte range: bytes=-500
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) {
      throw new Error("InvalidRange");
    }
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Math.min(Number(rawEnd), totalSize - 1) : totalSize - 1;
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= totalSize) {
    throw new Error("InvalidRange");
  }
  return { start, end };
}

export class S3Engine {
  private multipart: MultipartEngine;

  constructor(
    private db: AppDatabase,
    private balancer: Balancer,
    private oauth: GoogleOAuth,
    private cipher: TokenCipher,
    private dataDir: string = "./gdrives3-data"
  ) {
    this.multipart = new MultipartEngine(
      this.db,
      this.deleteDriveFile.bind(this),
      this.uploadWithDriveOrLayer2.bind(this),
      this.decrementAccountUsage.bind(this)
    );
  }

  private async resolveLayer2Provider(accountId: string) {
    const providerId = extractLayer2ProviderId(accountId);
    const provider = this.db
      .select()
      .from(externalS3Providers)
      .where(eq(externalS3Providers.id, providerId))
      .get();
    if (!provider) {
      throw new Error(`Provider S3 Layer 2 (${providerId}) tidak ditemukan`);
    }
    const secretAccessKey = await this.cipher.decrypt(provider.secretAccessKey);
    return { provider, secretAccessKey };
  }

  private buildLayer2RemoteKey(prefix: string, bucketName: string, key: string): string {
    const cleanPrefix = (prefix || "").replace(/^\/+|\/+$/g, "");
    const safeKey = key.replace(/^\/+/, "");
    const base = cleanPrefix ? `${cleanPrefix}/${bucketName}` : bucketName;
    return `${base}/${crypto.randomUUID()}-${safeKey}`;
  }

  private incrementLayer2Usage(providerId: string, bytes: number) {
    if (bytes <= 0) return;
    this.db
      .update(externalS3Providers)
      .set({
        storageUsage: sql`coalesce(${externalS3Providers.storageUsage}, 0) + ${bytes}`,
        lastError: null,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(externalS3Providers.id, providerId))
      .run();
  }

  private async uploadWithDriveOrLayer2(params: {
    bucketName: string;
    objectKey: string;
    driveFileName: string;
    contentType: string;
    body: ReadableStream;
    expectedSha256?: string;
  }): Promise<{ accountId: string; driveFileId: string; size: number; etag: string }> {
    // 1. Coba Google Drive terlebih dahulu secara streaming (tanpa menyentuh body sebelum uploadUrl siap)
    try {
      const { account, accessToken } = await this.balancer.pickAccount(params.objectKey);
      const rootFolderId = account.folderId || "";
      const bucketFolderId = await DriveClient.ensureSubfolder(
        accessToken,
        params.bucketName,
        rootFolderId
      );
      const uploadUrl = await DriveClient.initiateResumableUpload(
        accessToken,
        bucketFolderId || rootFolderId,
        params.driveFileName
      );

      const hasher = new Bun.CryptoHasher("md5");
      const shaHasher = params.expectedSha256 ? new Bun.CryptoHasher("sha256") : null;
      let totalBytes = 0;

      const countingStream = params.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            hasher.update(chunk);
            if (shaHasher) shaHasher.update(chunk);
            totalBytes += chunk.byteLength;
            controller.enqueue(chunk);
          },
        })
      );

      const driveFileId = await DriveClient.putResumableStream(
        uploadUrl,
        params.contentType,
        countingStream
      );

      if (params.expectedSha256 && shaHasher) {
        const actualSha = shaHasher.digest("hex");
        if (actualSha !== params.expectedSha256.toLowerCase()) {
          await this.deleteDriveFile(account.id, driveFileId, params.objectKey).catch(() => {});
          throw new Error("XAmzContentSHA256Mismatch");
        }
      }

      this.balancer.recordUsage(account.id, totalBytes);
      return {
        accountId: account.id,
        driveFileId,
        size: totalBytes,
        etag: hasher.digest("hex"),
      };
    } catch (driveErr: any) {
      const errMsg = String(driveErr?.message || "");
      if (errMsg === "XAmzContentSHA256Mismatch") {
        throw driveErr;
      }

      const layer2Cfg = getLayer2Config(this.db);
      if (!layer2Cfg.enabled || params.body.locked) {
        throw driveErr;
      }

      // 2. Failover ke External S3 Layer 2 Pool (Zero Local Disk Storage)
      const candidates = this.db
        .select()
        .from(externalS3Providers)
        .where(eq(externalS3Providers.status, "active"))
        .orderBy(asc(externalS3Providers.priority), asc(externalS3Providers.storageUsage))
        .all();

      if (candidates.length === 0) {
        throw new Error(
          `Google Drive gagal (${errMsg}) & tidak ada provider S3 Layer 2 yang aktif`
        );
      }

      const payloadBytes = new Uint8Array(await new Response(params.body).arrayBuffer());
      const totalBytes = payloadBytes.byteLength;

      if (params.expectedSha256) {
        const actualSha = new Bun.CryptoHasher("sha256").update(payloadBytes).digest("hex");
        if (actualSha !== params.expectedSha256.toLowerCase()) {
          throw new Error("XAmzContentSHA256Mismatch");
        }
      }

      const etag = new Bun.CryptoHasher("md5").update(payloadBytes).digest("hex");
      const eligible = candidates.filter(
        (p) => p.storageLimit === 0 || (p.storageUsage || 0) + totalBytes <= p.storageLimit
      );

      if (eligible.length === 0) {
        throw new Error(
          `Google Drive gagal (${errMsg}) & seluruh kuota provider S3 Layer 2 penuh`
        );
      }

      let lastL2Err: unknown = null;
      for (const provider of eligible) {
        try {
          const secretKey = await this.cipher.decrypt(provider.secretAccessKey);
          const remoteKey = this.buildLayer2RemoteKey(
            provider.prefix,
            params.bucketName,
            params.driveFileName
          );
          await ExternalS3Client.putObject(
            provider,
            secretKey,
            remoteKey,
            payloadBytes,
            params.contentType
          );

          this.incrementLayer2Usage(provider.id, totalBytes);
          logger.warn(
            "layer2",
            `Drive gagal (${errMsg || "unknown"}), menyimpan ${params.bucketName}/${params.objectKey} ke S3 Layer 2 '${provider.name}'`
          );

          if (layer2Cfg.notifyOnFallback) {
            void notifyWebhookIfEnabled(
              this.db,
              "fallback_used",
              `Upload ${params.bucketName}/${params.objectKey} dialihkan ke S3 Layer 2 (${provider.name}) karena Google Drive gagal: ${errMsg}`,
              { bucket: params.bucketName, key: params.objectKey, size: totalBytes, provider: provider.name }
            );
          }

          return {
            accountId: toLayer2AccountId(provider.id),
            driveFileId: remoteKey,
            size: totalBytes,
            etag,
          };
        } catch (l2Err: any) {
          lastL2Err = l2Err;
          this.db
            .update(externalS3Providers)
            .set({
              lastError: String(l2Err?.message || "Upload Layer 2 gagal"),
              updatedAt: new Date().toISOString(),
            })
            .where(eq(externalS3Providers.id, provider.id))
            .run();
        }
      }

      throw new Error(
        `Google Drive gagal (${errMsg}) & seluruh provider S3 Layer 2 gagal (${(lastL2Err as Error)?.message || "unknown"})`
      );
    }
  }

  async putObject(
    bucketName: string,
    key: string,
    contentType: string,
    metadata: string,
    body: ReadableStream,
    expectedSha256?: string
  ): Promise<{ etag: string; size: number }> {
    const bucket = this.db.select().from(buckets).where(eq(buckets.name, bucketName)).get();
    if (!bucket) throw new Error("NoSuchBucket");

    const uploaded = await this.uploadWithDriveOrLayer2({
      bucketName,
      objectKey: key,
      driveFileName: key,
      contentType,
      body,
      expectedSha256,
    });

    const now = new Date().toISOString();

    // Update / Insert di DB (dengan proteksi race & decrement kuota lama)
    const upsertObject = () => {
      const existing = this.db
        .select()
        .from(objects)
        .where(and(eq(objects.bucketId, bucket.id), eq(objects.objectKey, key)))
        .get();

      if (existing) {
        if (existing.isMultipart && existing.parts) {
          const oldParts: ManifestPart[] = JSON.parse(existing.parts);
          for (const p of oldParts) {
            this.deleteDriveFile(p.accountId, p.driveFileId, key).catch(() => {});
            this.decrementAccountUsage(p.accountId, p.size);
          }
        } else if (existing.driveFileId && existing.accountId) {
          this.deleteDriveFile(existing.accountId, existing.driveFileId, key).catch(() => {});
          this.decrementAccountUsage(existing.accountId, existing.size || 0);
        }
        this.db
          .update(objects)
          .set({
            size: uploaded.size,
            etag: uploaded.etag,
            contentType,
            metadata,
            accountId: uploaded.accountId,
            driveFileId: uploaded.driveFileId,
            parts: null,
            isMultipart: 0,
            updatedAt: now,
          })
          .where(eq(objects.id, existing.id))
          .run();
        return;
      }

      this.db
        .insert(objects)
        .values({
          id: crypto.randomUUID(),
          bucketId: bucket.id,
          objectKey: key,
          size: uploaded.size,
          etag: uploaded.etag,
          contentType,
          metadata,
          accountId: uploaded.accountId,
          driveFileId: uploaded.driveFileId,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    };

    try {
      upsertObject();
    } catch (err: any) {
      if (String(err?.message || "").includes("UNIQUE")) {
        upsertObject();
      } else {
        throw err;
      }
    }

    return { etag: uploaded.etag, size: uploaded.size };
  }

  async getObject(
    bucketName: string,
    key: string,
    rangeHeader?: string | null
  ): Promise<{ obj: any; response: Response }> {
    const bucket = this.db.select().from(buckets).where(eq(buckets.name, bucketName)).get();
    if (!bucket) throw new Error("NoSuchBucket");

    const obj = this.db
      .select()
      .from(objects)
      .where(and(eq(objects.bucketId, bucket.id), eq(objects.objectKey, key)))
      .get();

    if (!obj) throw new Error("NoSuchKey");

    // Jika objek adalah multipart, gunakan stitched stream (dengan dukungan Range)
    if (obj.isMultipart && obj.parts) {
      const allParts: ManifestPart[] = JSON.parse(obj.parts);
      const totalSize = obj.size || allParts.reduce((sum, p) => sum + p.size, 0);
      const parsedRange = rangeHeader ? parseByteRange(rangeHeader, totalSize) : null;

      interface PartSlice {
        part: ManifestPart;
        rangeHeader?: string;
      }

      const slices: PartSlice[] = [];
      let offset = 0;
      for (const part of allParts) {
        const partStart = offset;
        const partEnd = offset + part.size - 1;
        offset += part.size;

        if (!parsedRange) {
          slices.push({ part });
        } else if (partEnd >= parsedRange.start && partStart <= parsedRange.end) {
          const localStart = Math.max(0, parsedRange.start - partStart);
          const localEnd = Math.min(part.size - 1, parsedRange.end - partStart);
          slices.push({
            part,
            rangeHeader: `bytes=${localStart}-${localEnd}`,
          });
        }
      }

      let currentSliceIdx = 0;
      let currentReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      const self = this;

      const stitchedStream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          while (currentSliceIdx < slices.length) {
            if (!currentReader) {
              const slice = slices[currentSliceIdx];
              if (isLayer2Account(slice.part.accountId)) {
                const { provider, secretAccessKey } = await self.resolveLayer2Provider(
                  slice.part.accountId
                );
                const partRes = await ExternalS3Client.getObject(
                  provider,
                  secretAccessKey,
                  slice.part.driveFileId,
                  slice.rangeHeader
                );
                if ((!partRes.ok && partRes.status !== 206) || !partRes.body) {
                  throw new Error(`Gagal membaca part stream dari S3 Layer 2 (HTTP ${partRes.status})`);
                }
                currentReader = partRes.body.getReader();
              } else {
                const { accessToken } = await self.getAccountToken(slice.part.accountId);
                const partRes = await DriveClient.downloadStream(
                  accessToken,
                  slice.part.driveFileId,
                  slice.rangeHeader
                );
                if ((!partRes.ok && partRes.status !== 206) || !partRes.body) {
                  throw new Error(`Gagal membaca part stream dari Drive (HTTP ${partRes.status})`);
                }
                currentReader = partRes.body.getReader();
              }
            }

            const { done, value } = await currentReader.read();
            if (done) {
              currentReader = null;
              currentSliceIdx++;
              continue;
            }

            controller.enqueue(value);
            return;
          }
          controller.close();
        },
        cancel() {
          if (currentReader) {
            currentReader.cancel().catch(() => {});
            currentReader = null;
          }
        },
      });

      const responseHeaders: Record<string, string> = {
        "Content-Type": obj.contentType || "application/octet-stream",
        ETag: `"${obj.etag}"`,
        "Accept-Ranges": "bytes",
      };

      if (parsedRange) {
        const contentLength = parsedRange.end - parsedRange.start + 1;
        responseHeaders["Content-Length"] = String(contentLength);
        responseHeaders["Content-Range"] = `bytes ${parsedRange.start}-${parsedRange.end}/${totalSize}`;
      } else {
        responseHeaders["Content-Length"] = String(totalSize);
      }

      return {
        obj,
        response: new Response(stitchedStream, {
          status: parsedRange ? 206 : 200,
          headers: responseHeaders,
        }),
      };
    }

    if (!obj.driveFileId || !obj.accountId) throw new Error("ObjectFileCorrupted");

    if (rangeHeader && (obj.size ?? 0) === 0) {
      throw new Error("InvalidRange");
    }

    if (isLayer2Account(obj.accountId)) {
      const { provider, secretAccessKey } = await this.resolveLayer2Provider(obj.accountId);
      const extRes = await ExternalS3Client.getObject(
        provider,
        secretAccessKey,
        obj.driveFileId,
        rangeHeader
      );
      if (!extRes.ok && extRes.status !== 206) {
        if (extRes.status === 416) throw new Error("InvalidRange");
        if (extRes.status === 404) throw new Error("NoSuchKey");
        throw new Error(`Gagal mengunduh file dari S3 Layer 2 (HTTP ${extRes.status})`);
      }
      return { obj, response: extRes };
    }

    const { accessToken } = await this.getAccountToken(obj.accountId);
    const driveRes = await DriveClient.downloadStream(accessToken, obj.driveFileId, rangeHeader);
    if (!driveRes.ok && driveRes.status !== 206) {
      if (driveRes.status === 416) throw new Error("InvalidRange");
      throw new Error(`Gagal mengunduh file dari Drive (HTTP ${driveRes.status})`);
    }

    return { obj, response: driveRes };
  }

  async deleteObject(bucketName: string, key: string): Promise<void> {
    const bucket = this.db.select().from(buckets).where(eq(buckets.name, bucketName)).get();
    if (!bucket) return;

    const obj = this.db
      .select()
      .from(objects)
      .where(and(eq(objects.bucketId, bucket.id), eq(objects.objectKey, key)))
      .get();

    if (!obj) return;

    if (obj.isMultipart && obj.parts) {
      const parts: ManifestPart[] = JSON.parse(obj.parts);
      await Promise.all(
        parts.map(async (p) => {
          await this.deleteDriveFile(p.accountId, p.driveFileId, key);
          this.decrementAccountUsage(p.accountId, p.size);
        })
      );
    } else if (obj.driveFileId && obj.accountId) {
      await this.deleteDriveFile(obj.accountId, obj.driveFileId, key);
      this.decrementAccountUsage(obj.accountId, obj.size || 0);
    }

    this.db.delete(objects).where(eq(objects.id, obj.id)).run();
  }

  async copyObject(
    srcBucketName: string,
    srcKey: string,
    dstBucketName: string,
    dstKey: string,
    override?: { contentType?: string; metadata?: string }
  ): Promise<{ etag: string }> {
    const srcBucket = this.db.select().from(buckets).where(eq(buckets.name, srcBucketName)).get();
    if (!srcBucket) throw new Error("NoSuchBucket");

    const dstBucket = this.db.select().from(buckets).where(eq(buckets.name, dstBucketName)).get();
    if (!dstBucket) throw new Error("NoSuchBucket");

    const srcObj = this.db
      .select()
      .from(objects)
      .where(and(eq(objects.bucketId, srcBucket.id), eq(objects.objectKey, srcKey)))
      .get();

    if (!srcObj) throw new Error("NoSuchKey");

    const nextContentType = override?.contentType || srcObj.contentType || "application/octet-stream";
    const nextMetadata = override?.metadata !== undefined ? override.metadata : srcObj.metadata;

    if (srcBucket.id === dstBucket.id && srcKey === dstKey) {
      if (override) {
        this.db
          .update(objects)
          .set({
            contentType: nextContentType,
            metadata: nextMetadata,
            updatedAt: new Date().toISOString(),
          })
          .where(eq(objects.id, srcObj.id))
          .run();
      }
      return { etag: srcObj.etag };
    }

    if (srcObj.isMultipart && srcObj.parts) {
      const srcParts: ManifestPart[] = JSON.parse(srcObj.parts);
      const copiedParts: ManifestPart[] = [];

      try {
        for (let idx = 0; idx < srcParts.length; idx++) {
          const part = srcParts[idx];
          if (isLayer2Account(part.accountId)) {
            const { provider, secretAccessKey } = await this.resolveLayer2Provider(part.accountId);
            const newRemoteKey = this.buildLayer2RemoteKey(
              provider.prefix,
              dstBucketName,
              `${dstKey}.part-${idx + 1}`
            );
            await ExternalS3Client.copyObject(
              provider,
              secretAccessKey,
              part.driveFileId,
              newRemoteKey
            );
            copiedParts.push({
              accountId: part.accountId,
              driveFileId: newRemoteKey,
              size: part.size,
              etag: part.etag,
            });
            this.incrementLayer2Usage(provider.id, part.size);
            continue;
          }
          const { account, accessToken } = await this.getAccountToken(part.accountId);
          const rootFolderId = account.folderId || "";
          const targetFolderId = await DriveClient.ensureSubfolder(
            accessToken,
            dstBucketName,
            rootFolderId
          );
          const newDriveFileId = await DriveClient.copyFile(
            accessToken,
            part.driveFileId,
            `${dstKey}.part-${idx + 1}`,
            targetFolderId || rootFolderId
          );
          copiedParts.push({
            accountId: part.accountId,
            driveFileId: newDriveFileId,
            size: part.size,
            etag: part.etag,
          });
          this.balancer.recordUsage(part.accountId, part.size);
        }
      } catch (err) {
        for (const cp of copiedParts) {
          await this.deleteDriveFile(cp.accountId, cp.driveFileId, dstKey).catch(() => {});
          this.decrementAccountUsage(cp.accountId, cp.size);
        }
        throw err;
      }

      await this.deleteObject(dstBucketName, dstKey);
      const now = new Date().toISOString();
      this.db
        .insert(objects)
        .values({
          id: crypto.randomUUID(),
          bucketId: dstBucket.id,
          objectKey: dstKey,
          size: srcObj.size,
          etag: srcObj.etag,
          contentType: nextContentType,
          metadata: nextMetadata,
          parts: JSON.stringify(copiedParts),
          isMultipart: 1,
          createdAt: now,
          updatedAt: now,
        })
        .run();
      return { etag: srcObj.etag };
    }

    if (isLayer2Account(srcObj.accountId) && srcObj.driveFileId) {
      const { provider, secretAccessKey } = await this.resolveLayer2Provider(srcObj.accountId!);
      const newRemoteKey = this.buildLayer2RemoteKey(provider.prefix, dstBucketName, dstKey);
      await ExternalS3Client.copyObject(provider, secretAccessKey, srcObj.driveFileId, newRemoteKey);
      await this.deleteObject(dstBucketName, dstKey);
      const now = new Date().toISOString();
      this.db
        .insert(objects)
        .values({
          id: crypto.randomUUID(),
          bucketId: dstBucket.id,
          objectKey: dstKey,
          size: srcObj.size,
          etag: srcObj.etag,
          contentType: nextContentType,
          metadata: nextMetadata,
          accountId: srcObj.accountId,
          driveFileId: newRemoteKey,
          createdAt: now,
          updatedAt: now,
        })
        .run();
      this.incrementLayer2Usage(provider.id, srcObj.size || 0);
      return { etag: srcObj.etag };
    }

    const { account, accessToken } = await this.getAccountToken(srcObj.accountId!);
    const rootFolderId = account.folderId || "";
    const targetFolderId = await DriveClient.ensureSubfolder(
      accessToken,
      dstBucketName,
      rootFolderId
    );

    const newDriveFileId = await DriveClient.copyFile(
      accessToken,
      srcObj.driveFileId!,
      dstKey,
      targetFolderId || rootFolderId
    );

    await this.deleteObject(dstBucketName, dstKey);
    const now = new Date().toISOString();
    this.db
      .insert(objects)
      .values({
        id: crypto.randomUUID(),
        bucketId: dstBucket.id,
        objectKey: dstKey,
        size: srcObj.size,
        etag: srcObj.etag,
        contentType: nextContentType,
        metadata: nextMetadata,
        accountId: srcObj.accountId,
        driveFileId: newDriveFileId,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    this.balancer.recordUsage(srcObj.accountId!, srcObj.size || 0);
    return { etag: srcObj.etag };
  }

  // --- Delegated Multipart Operations ---

  initiateMultipart(bucketName: string, key: string, contentType: string, metadata: string) {
    return this.multipart.initiate(bucketName, key, contentType, metadata);
  }

  uploadPart(uploadId: string, partNumber: number, body: ReadableStream, expectedSha256?: string) {
    return this.multipart.uploadPart(uploadId, partNumber, body, expectedSha256);
  }

  completeMultipart(
    bucketName: string,
    key: string,
    uploadId: string,
    requestedParts?: { partNumber: number; etag?: string }[]
  ) {
    return this.multipart.complete(bucketName, key, uploadId, this.deleteObject.bind(this), requestedParts);
  }

  abortMultipart(uploadId: string) {
    return this.multipart.abort(uploadId);
  }

  listMultipartUploads(bucketName: string) {
    return this.multipart.listUploads(bucketName);
  }

  listParts(uploadId: string) {
    return this.multipart.listParts(uploadId);
  }

  sweepStaleMultipartUploads(maxAgeMs?: number) {
    return this.multipart.sweepStale(maxAgeMs);
  }

  private decrementAccountUsage(accountId: string, bytes: number) {
    if (bytes <= 0) return;
    if (isLayer2Account(accountId)) {
      const providerId = extractLayer2ProviderId(accountId);
      this.db
        .update(externalS3Providers)
        .set({
          storageUsage: sql`max(0, coalesce(${externalS3Providers.storageUsage}, 0) - ${bytes})`,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(externalS3Providers.id, providerId))
        .run();
      return;
    }
    this.db
      .update(driveAccounts)
      .set({
        storageUsage: sql`max(0, coalesce(${driveAccounts.storageUsage}, 0) - ${bytes})`,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(driveAccounts.id, accountId))
      .run();
  }

  private async getAccountToken(accountId: string) {
    const account = this.db.select().from(driveAccounts).where(eq(driveAccounts.id, accountId)).get();
    if (!account) throw new Error("Account not found");

    try {
      const refresh = await this.cipher.decrypt(account.refreshToken);
      const accessToken = await this.oauth.refreshAccessToken(refresh);
      return { account, accessToken };
    } catch (err: any) {
      const msg = String(err?.message || "");
      if (msg.includes("token refresh") || msg.includes("invalid_grant")) {
        this.db
          .update(driveAccounts)
          .set({ status: "revoked", updatedAt: new Date().toISOString() })
          .where(eq(driveAccounts.id, account.id))
          .run();
      }
      void notifyWebhookIfEnabled(
        this.db,
        "auth_error",
        `Gagal refresh token OAuth untuk ${account.email}: ${msg}`,
        { email: account.email }
      );
      throw err;
    }
  }

  private async deleteDriveFile(accountId: string, driveFileId: string, objectKey?: string) {
    try {
      if (isLayer2Account(accountId)) {
        const { provider, secretAccessKey } = await this.resolveLayer2Provider(accountId);
        await ExternalS3Client.deleteObject(provider, secretAccessKey, driveFileId);
      } else {
        const { accessToken } = await this.getAccountToken(accountId);
        await DriveClient.deleteFile(accessToken, driveFileId);
      }
    } catch (err: any) {
      const now = new Date().toISOString();
      const errMsg = String(err?.message || "Delete failed");
      const existing = this.db
        .select()
        .from(pendingDriveDeletes)
        .where(
          and(
            eq(pendingDriveDeletes.accountId, accountId),
            eq(pendingDriveDeletes.driveFileId, driveFileId)
          )
        )
        .get();

      if (existing) {
        this.db
          .update(pendingDriveDeletes)
          .set({
            attempts: existing.attempts + 1,
            lastError: errMsg,
            updatedAt: now,
          })
          .where(eq(pendingDriveDeletes.id, existing.id))
          .run();
      } else {
        this.db
          .insert(pendingDriveDeletes)
          .values({
            id: crypto.randomUUID(),
            accountId,
            driveFileId,
            objectKey: objectKey || null,
            attempts: 1,
            lastError: errMsg,
            createdAt: now,
            updatedAt: now,
          })
          .run();
      }
    }
  }

  listPendingDeletes() {
    const rows = this.db.select().from(pendingDriveDeletes).all();
    const accMap = new Map(
      this.db
        .select({ id: driveAccounts.id, email: driveAccounts.email })
        .from(driveAccounts)
        .all()
        .map((a) => [a.id, a.email])
    );
    return rows.map((r) => ({
      ...r,
      accountEmail: accMap.get(r.accountId) || "(akun terhapus)",
    }));
  }

  async retryPendingDeletes(): Promise<{ retried: number; succeeded: number; remaining: number }> {
    const pending = this.db.select().from(pendingDriveDeletes).all();
    let succeeded = 0;

    for (const item of pending) {
      if (isLayer2Account(item.accountId)) {
        const providerId = extractLayer2ProviderId(item.accountId);
        const provider = this.db
          .select()
          .from(externalS3Providers)
          .where(eq(externalS3Providers.id, providerId))
          .get();
        if (!provider) {
          this.db.delete(pendingDriveDeletes).where(eq(pendingDriveDeletes.id, item.id)).run();
          succeeded++;
          continue;
        }
        try {
          const secretKey = await this.cipher.decrypt(provider.secretAccessKey);
          await ExternalS3Client.deleteObject(provider, secretKey, item.driveFileId);
          this.db.delete(pendingDriveDeletes).where(eq(pendingDriveDeletes.id, item.id)).run();
          succeeded++;
        } catch (err: any) {
          this.db
            .update(pendingDriveDeletes)
            .set({
              attempts: item.attempts + 1,
              lastError: String(err?.message || "Retry failed"),
              updatedAt: new Date().toISOString(),
            })
            .where(eq(pendingDriveDeletes.id, item.id))
            .run();
        }
        continue;
      }

      const acc = this.db
        .select()
        .from(driveAccounts)
        .where(eq(driveAccounts.id, item.accountId))
        .get();
      if (!acc) {
        // Akun sudah dihapus dari pool; tidak ada token untuk menghapus file di Drive
        this.db.delete(pendingDriveDeletes).where(eq(pendingDriveDeletes.id, item.id)).run();
        succeeded++;
        continue;
      }

      try {
        const { accessToken } = await this.getAccountToken(item.accountId);
        await DriveClient.deleteFile(accessToken, item.driveFileId);
        this.db.delete(pendingDriveDeletes).where(eq(pendingDriveDeletes.id, item.id)).run();
        succeeded++;
      } catch (err: any) {
        this.db
          .update(pendingDriveDeletes)
          .set({
            attempts: item.attempts + 1,
            lastError: String(err?.message || "Retry failed"),
            updatedAt: new Date().toISOString(),
          })
          .where(eq(pendingDriveDeletes.id, item.id))
          .run();
      }
    }

    const remaining = this.db.select().from(pendingDriveDeletes).all().length;
    return { retried: pending.length, succeeded, remaining };
  }

  async auditDrivePool() {
    const accounts = this.db.select().from(driveAccounts).all();
    const bucketRows = this.db.select().from(buckets).all();
    const bucketNameMap = new Map(bucketRows.map((b) => [b.id, b.name]));
    const allObjects = this.db.select().from(objects).all();
    const allMpParts = this.db.select().from(multipartParts).all();
    const pendingIds = new Set(
      this.db
        .select({ driveFileId: pendingDriveDeletes.driveFileId })
        .from(pendingDriveDeletes)
        .all()
        .map((p) => p.driveFileId)
    );

    const dbFileIds = new Set<string>();
    for (const obj of allObjects) {
      if (obj.driveFileId) dbFileIds.add(obj.driveFileId);
      if (obj.isMultipart && obj.parts) {
        try {
          const parsed: ManifestPart[] = JSON.parse(obj.parts);
          for (const p of parsed) dbFileIds.add(p.driveFileId);
        } catch {
          // ignore malformed json
        }
      }
    }
    for (const mp of allMpParts) {
      dbFileIds.add(mp.driveFileId);
    }

    const foundInDrive = new Map<
      string,
      { accountId: string; accountEmail: string; name: string; folderName: string; size: number }
    >();
    const scannedAccounts = new Set<string>();
    const accountErrors: { accountId: string; email: string; error: string }[] = [];

    for (const acc of accounts) {
      if (!acc.folderId) continue;
      try {
        const { accessToken } = await this.getAccountToken(acc.id);
        const topEntries = await DriveClient.listFolderFiles(accessToken, acc.folderId);
        scannedAccounts.add(acc.id);

        for (const entry of topEntries) {
          if (entry.mimeType === "application/vnd.google-apps.folder") {
            const subFiles = await DriveClient.listFolderFiles(accessToken, entry.id);
            for (const f of subFiles) {
              foundInDrive.set(f.id, {
                accountId: acc.id,
                accountEmail: acc.email,
                name: f.name,
                folderName: entry.name,
                size: f.size,
              });
            }
          } else {
            foundInDrive.set(entry.id, {
              accountId: acc.id,
              accountEmail: acc.email,
              name: entry.name,
              folderName: "(root)",
              size: entry.size,
            });
          }
        }
      } catch (err: any) {
        accountErrors.push({
          accountId: acc.id,
          email: acc.email,
          error: String(err?.message || "Gagal memindai Drive"),
        });
      }
    }

    const orphanInDrive: {
      accountId: string;
      accountEmail: string;
      driveFileId: string;
      name: string;
      folderName: string;
      size: number;
      isPendingDelete: boolean;
    }[] = [];

    for (const [driveFileId, info] of foundInDrive.entries()) {
      if (!dbFileIds.has(driveFileId)) {
        orphanInDrive.push({
          ...info,
          driveFileId,
          isPendingDelete: pendingIds.has(driveFileId),
        });
      }
    }

    const accountEmailMap = new Map(accounts.map((a) => [a.id, a.email]));
    const missingInDrive: {
      objectId: string;
      bucketName: string;
      key: string;
      driveFileId: string;
      accountEmail: string;
      size: number;
    }[] = [];

    for (const obj of allObjects) {
      const bName = bucketNameMap.get(obj.bucketId) || "(unknown)";
      if (obj.isMultipart && obj.parts) {
        try {
          const parsed: ManifestPart[] = JSON.parse(obj.parts);
          const missingPart = parsed.find(
            (p) =>
              !isLayer2Account(p.accountId) &&
              scannedAccounts.has(p.accountId) &&
              !foundInDrive.has(p.driveFileId)
          );
          if (missingPart) {
            missingInDrive.push({
              objectId: obj.id,
              bucketName: bName,
              key: obj.objectKey,
              driveFileId: missingPart.driveFileId,
              accountEmail: accountEmailMap.get(missingPart.accountId) || missingPart.accountId,
              size: obj.size,
            });
          }
        } catch {
          // ignore
        }
      } else if (obj.accountId && obj.driveFileId && !isLayer2Account(obj.accountId)) {
        const isMissing = scannedAccounts.has(obj.accountId) && !foundInDrive.has(obj.driveFileId);
        if (isMissing) {
          missingInDrive.push({
            objectId: obj.id,
            bucketName: bName,
            key: obj.objectKey,
            driveFileId: obj.driveFileId,
            accountEmail: accountEmailMap.get(obj.accountId) || obj.accountId,
            size: obj.size,
          });
        }
      }
    }

    return {
      scannedAt: new Date().toISOString(),
      accountsScanned: scannedAccounts.size,
      accountErrors,
      driveFilesCount: foundInDrive.size,
      dbObjectsCount: allObjects.length,
      missingInDrive,
      orphanInDrive,
      pendingDeletesCount: pendingIds.size,
    };
  }

  async cleanupAudit(input: {
    missingObjectIds?: string[];
    orphanItems?: { accountId: string; driveFileId: string }[];
  }): Promise<{ removedDbObjects: number; deletedDriveFiles: number }> {
    let removedDbObjects = 0;
    let deletedDriveFiles = 0;

    for (const objId of input.missingObjectIds || []) {
      const row = this.db.select().from(objects).where(eq(objects.id, objId)).get();
      if (row) {
        if (row.isMultipart && row.parts) {
          try {
            const parts: ManifestPart[] = JSON.parse(row.parts);
            for (const p of parts) {
              this.decrementAccountUsage(p.accountId, p.size);
            }
          } catch {
            // abaikan manifest korup
          }
        } else if (row.accountId) {
          this.decrementAccountUsage(row.accountId, row.size || 0);
        }
        this.db.delete(objects).where(eq(objects.id, objId)).run();
        removedDbObjects++;
      }
    }

    for (const orphan of input.orphanItems || []) {
      try {
        const { accessToken } = await this.getAccountToken(orphan.accountId);
        await DriveClient.deleteFile(accessToken, orphan.driveFileId);
        deletedDriveFiles++;
      } catch (err: any) {
        await this.deleteDriveFile(orphan.accountId, orphan.driveFileId, orphan.driveFileId);
      }
    }

    return { removedDbObjects, deletedDriveFiles };
  }

  getLayer2Stats(): {
    objectsCount: number;
    totalBytes: number;
    activeProvidersCount: number;
    items: {
      id: string;
      bucketName: string;
      key: string;
      size: number;
      isMultipart: boolean;
      providerName: string;
      updatedAt: string;
    }[];
  } {
    const bucketMap = new Map(
      this.db
        .select()
        .from(buckets)
        .all()
        .map((b) => [b.id, b.name])
    );
    const providers = this.db.select().from(externalS3Providers).all();
    const providerNameMap = new Map(providers.map((p) => [p.id, p.name]));
    const activeProvidersCount = providers.filter((p) => p.status === "active").length;

    const singleLayer2 = this.db
      .select()
      .from(objects)
      .where(sql`${objects.accountId} LIKE ${`${LAYER2_ACCOUNT_PREFIX}%`}`)
      .all();

    const multipartCandidates = this.db
      .select()
      .from(objects)
      .where(and(eq(objects.isMultipart, 1), sql`${objects.parts} LIKE ${`%${LAYER2_ACCOUNT_PREFIX}%`}`))
      .all();

    let totalBytes = 0;
    const items: {
      id: string;
      bucketName: string;
      key: string;
      size: number;
      isMultipart: boolean;
      providerName: string;
      updatedAt: string;
    }[] = [];

    for (const obj of singleLayer2) {
      totalBytes += obj.size || 0;
      const pid = extractLayer2ProviderId(obj.accountId || "");
      items.push({
        id: obj.id,
        bucketName: bucketMap.get(obj.bucketId) || "(unknown)",
        key: obj.objectKey,
        size: obj.size || 0,
        isMultipart: false,
        providerName: providerNameMap.get(pid) || pid,
        updatedAt: obj.updatedAt,
      });
    }

    for (const obj of multipartCandidates) {
      let l2Bytes = 0;
      let firstPid = "";
      try {
        const parts: ManifestPart[] = JSON.parse(obj.parts || "[]");
        for (const p of parts) {
          if (isLayer2Account(p.accountId)) {
            l2Bytes += p.size || 0;
            if (!firstPid) firstPid = extractLayer2ProviderId(p.accountId);
          }
        }
      } catch {
        // ignore
      }
      if (l2Bytes > 0) {
        totalBytes += l2Bytes;
        items.push({
          id: obj.id,
          bucketName: bucketMap.get(obj.bucketId) || "(unknown)",
          key: obj.objectKey,
          size: l2Bytes,
          isMultipart: true,
          providerName: providerNameMap.get(firstPid) || firstPid,
          updatedAt: obj.updatedAt,
        });
      }
    }

    return {
      objectsCount: items.length,
      totalBytes,
      activeProvidersCount,
      items,
    };
  }

  async syncLayer2ToDrive(): Promise<{ migrated: number; failed: number; remaining: number }> {
    const bucketMap = new Map(
      this.db
        .select()
        .from(buckets)
        .all()
        .map((b) => [b.id, b.name])
    );

    const singleLayer2 = this.db
      .select()
      .from(objects)
      .where(sql`${objects.accountId} LIKE ${`${LAYER2_ACCOUNT_PREFIX}%`}`)
      .all();

    let migrated = 0;
    let failed = 0;

    for (const obj of singleLayer2) {
      if (!obj.driveFileId || !obj.accountId) continue;
      const bucketName = bucketMap.get(obj.bucketId);
      if (!bucketName) continue;

      try {
        const { provider, secretAccessKey } = await this.resolveLayer2Provider(obj.accountId);
        const { account, accessToken } = await this.balancer.pickAccount(obj.objectKey);
        const rootFolderId = account.folderId || "";
        const bucketFolderId = await DriveClient.ensureSubfolder(accessToken, bucketName, rootFolderId);
        const uploadUrl = await DriveClient.initiateResumableUpload(
          accessToken,
          bucketFolderId || rootFolderId,
          obj.objectKey
        );

        const extRes = await ExternalS3Client.getObject(provider, secretAccessKey, obj.driveFileId);
        if (!extRes.ok || !extRes.body) {
          throw new Error(`External S3 GET gagal (HTTP ${extRes.status})`);
        }

        const newDriveFileId = await DriveClient.putResumableStream(
          uploadUrl,
          obj.contentType || "application/octet-stream",
          extRes.body
        );

        const oldAccountId = obj.accountId;
        const oldRemoteKey = obj.driveFileId;

        this.db
          .update(objects)
          .set({
            accountId: account.id,
            driveFileId: newDriveFileId,
            updatedAt: new Date().toISOString(),
          })
          .where(eq(objects.id, obj.id))
          .run();

        this.balancer.recordUsage(account.id, obj.size || 0);
        await ExternalS3Client.deleteObject(provider, secretAccessKey, oldRemoteKey).catch(() => {});
        this.decrementAccountUsage(oldAccountId, obj.size || 0);
        migrated++;
      } catch {
        failed++;
      }
    }

    const multipartCandidates = this.db
      .select()
      .from(objects)
      .where(and(eq(objects.isMultipart, 1), sql`${objects.parts} LIKE ${`%${LAYER2_ACCOUNT_PREFIX}%`}`))
      .all();

    for (const obj of multipartCandidates) {
      const bucketName = bucketMap.get(obj.bucketId);
      if (!bucketName || !obj.parts) continue;
      let parts: ManifestPart[];
      try {
        parts = JSON.parse(obj.parts);
      } catch {
        continue;
      }

      let changed = false;
      let objFailed = false;
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        if (!isLayer2Account(p.accountId)) continue;
        try {
          const { provider, secretAccessKey } = await this.resolveLayer2Provider(p.accountId);
          const { account, accessToken } = await this.balancer.pickAccount(obj.objectKey);
          const rootFolderId = account.folderId || "";
          const bucketFolderId = await DriveClient.ensureSubfolder(accessToken, bucketName, rootFolderId);
          const uploadUrl = await DriveClient.initiateResumableUpload(
            accessToken,
            bucketFolderId || rootFolderId,
            `${obj.objectKey}.part-${i + 1}`
          );

          const extRes = await ExternalS3Client.getObject(provider, secretAccessKey, p.driveFileId);
          if (!extRes.ok || !extRes.body) {
            throw new Error(`External S3 GET part gagal (HTTP ${extRes.status})`);
          }

          const newDriveFileId = await DriveClient.putResumableStream(
            uploadUrl,
            "application/octet-stream",
            extRes.body
          );

          const oldAccountId = p.accountId;
          const oldRemoteKey = p.driveFileId;

          parts[i] = {
            ...p,
            accountId: account.id,
            driveFileId: newDriveFileId,
          };
          this.balancer.recordUsage(account.id, p.size || 0);
          await ExternalS3Client.deleteObject(provider, secretAccessKey, oldRemoteKey).catch(() => {});
          this.decrementAccountUsage(oldAccountId, p.size || 0);
          changed = true;
        } catch {
          objFailed = true;
        }
      }

      if (changed) {
        this.db
          .update(objects)
          .set({
            parts: JSON.stringify(parts),
            updatedAt: new Date().toISOString(),
          })
          .where(eq(objects.id, obj.id))
          .run();
      }

      if (!objFailed && changed) migrated++;
      else if (objFailed) failed++;
    }

    const remaining = this.getLayer2Stats().objectsCount;
    return { migrated, failed, remaining };
  }
}
