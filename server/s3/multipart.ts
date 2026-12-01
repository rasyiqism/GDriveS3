import { eq, and, lt } from "drizzle-orm";
import type { AppDatabase } from "../db/client";
import {
  buckets,
  objects,
  multipartUploads,
  multipartParts,
  type ManifestPart,
} from "../db/schema";

export type UploadPayloadFn = (params: {
  bucketName: string;
  objectKey: string;
  driveFileName: string;
  contentType: string;
  body: ReadableStream;
  expectedSha256?: string;
}) => Promise<{ accountId: string; driveFileId: string; size: number; etag: string }>;

export class MultipartEngine {
  constructor(
    private db: AppDatabase,
    private deleteDriveFile: (accountId: string, driveFileId: string) => Promise<void>,
    private uploadPayload: UploadPayloadFn,
    private decrementAccountUsage: (accountId: string, bytes: number) => void = () => {}
  ) {}

  async initiate(
    bucketName: string,
    key: string,
    contentType: string,
    metadata: string
  ): Promise<string> {
    const bucket = this.db.select().from(buckets).where(eq(buckets.name, bucketName)).get();
    if (!bucket) throw new Error("NoSuchBucket");

    const uploadId = crypto.randomUUID().replace(/-/g, "");
    this.db
      .insert(multipartUploads)
      .values({
        uploadId,
        bucketId: bucket.id,
        objectKey: key,
        contentType,
        metadata,
        createdAt: new Date().toISOString(),
      })
      .run();

    return uploadId;
  }

  async uploadPart(
    uploadId: string,
    partNumber: number,
    body: ReadableStream,
    expectedSha256?: string
  ): Promise<{ etag: string }> {
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
      throw new Error("InvalidPartNumber");
    }

    const upload = this.db
      .select()
      .from(multipartUploads)
      .where(eq(multipartUploads.uploadId, uploadId))
      .get();
    if (!upload) throw new Error("NoSuchUpload");

    const bucket = this.db.select().from(buckets).where(eq(buckets.id, upload.bucketId)).get();
    if (!bucket) throw new Error("NoSuchBucket");

    const partFileName = `part-${uploadId}-${partNumber}`;
    const uploaded = await this.uploadPayload({
      bucketName: bucket.name,
      objectKey: upload.objectKey,
      driveFileName: partFileName,
      contentType: "application/octet-stream",
      body,
      expectedSha256,
    });

    // Pastikan uploadId masih aktif setelah payload selesai diunggah
    const stillExists = this.db
      .select()
      .from(multipartUploads)
      .where(eq(multipartUploads.uploadId, uploadId))
      .get();
    if (!stillExists) {
      this.deleteDriveFile(uploaded.accountId, uploaded.driveFileId).catch(() => {});
      this.decrementAccountUsage(uploaded.accountId, uploaded.size);
      throw new Error("NoSuchUpload");
    }

    // Ganti part lama jika partNumber diunggah ulang
    const existingPart = this.db
      .select()
      .from(multipartParts)
      .where(and(eq(multipartParts.uploadId, uploadId), eq(multipartParts.partNumber, partNumber)))
      .get();
    if (existingPart) {
      this.deleteDriveFile(existingPart.accountId, existingPart.driveFileId).catch(() => {});
      this.decrementAccountUsage(existingPart.accountId, existingPart.size);
      this.db.delete(multipartParts).where(eq(multipartParts.id, existingPart.id)).run();
    }

    this.db
      .insert(multipartParts)
      .values({
        id: crypto.randomUUID(),
        uploadId,
        partNumber,
        accountId: uploaded.accountId,
        driveFileId: uploaded.driveFileId,
        size: uploaded.size,
        etag: uploaded.etag,
      })
      .run();

    return { etag: uploaded.etag };
  }

  async complete(
    bucketName: string,
    key: string,
    uploadId: string,
    deleteObjectFn: (bName: string, oKey: string) => Promise<void>,
    requestedParts?: { partNumber: number; etag?: string }[]
  ): Promise<{ etag: string; size: number }> {
    const bucket = this.db.select().from(buckets).where(eq(buckets.name, bucketName)).get();
    if (!bucket) throw new Error("NoSuchBucket");

    const upload = this.db
      .select()
      .from(multipartUploads)
      .where(eq(multipartUploads.uploadId, uploadId))
      .get();
    if (!upload || upload.bucketId !== bucket.id || upload.objectKey !== key) {
      throw new Error("NoSuchUpload");
    }

    const allParts = this.db
      .select()
      .from(multipartParts)
      .where(eq(multipartParts.uploadId, uploadId))
      .all();
    if (allParts.length === 0) throw new Error("No parts uploaded");

    let parts = allParts;
    if (requestedParts && requestedParts.length > 0) {
      const byNum = new Map(allParts.map((p) => [p.partNumber, p]));
      const selected: typeof allParts = [];
      let prevNum = 0;
      for (const req of requestedParts) {
        if (!Number.isInteger(req.partNumber)) throw new Error("InvalidPart");
        if (req.partNumber <= prevNum) throw new Error("InvalidPartOrder");
        prevNum = req.partNumber;
        const found = byNum.get(req.partNumber);
        if (!found) throw new Error("InvalidPart");
        if (req.etag && req.etag.replace(/^"|"$/g, "") !== found.etag) {
          throw new Error("InvalidPart");
        }
        selected.push(found);
      }
      parts = selected;
    } else {
      parts.sort((a, b) => a.partNumber - b.partNumber);
    }

    const concatHasher = new Bun.CryptoHasher("md5");
    let totalSize = 0;
    const manifestParts: ManifestPart[] = [];

    for (const p of parts) {
      totalSize += p.size;
      const partMd5Buffer = Buffer.from(p.etag, "hex");
      concatHasher.update(partMd5Buffer);
      manifestParts.push({
        accountId: p.accountId,
        driveFileId: p.driveFileId,
        size: p.size,
        etag: p.etag,
      });
    }

    const etag = `${concatHasher.digest("hex")}-${parts.length}`;
    const now = new Date().toISOString();

    const existing = this.db
      .select()
      .from(objects)
      .where(and(eq(objects.bucketId, bucket.id), eq(objects.objectKey, key)))
      .get();
    if (existing) {
      await deleteObjectFn(bucketName, key);
    }

    this.db.transaction((tx) => {
      tx.insert(objects)
        .values({
          id: crypto.randomUUID(),
          bucketId: bucket.id,
          objectKey: key,
          size: totalSize,
          etag,
          contentType: upload.contentType || "application/octet-stream",
          metadata: upload.metadata,
          parts: JSON.stringify(manifestParts),
          isMultipart: 1,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      tx.delete(multipartParts).where(eq(multipartParts.uploadId, uploadId)).run();
      tx.delete(multipartUploads).where(eq(multipartUploads.uploadId, uploadId)).run();
    });

    return { etag, size: totalSize };
  }

  async abort(uploadId: string): Promise<void> {
    const parts = this.db
      .select()
      .from(multipartParts)
      .where(eq(multipartParts.uploadId, uploadId))
      .all();

    for (const p of parts) {
      this.deleteDriveFile(p.accountId, p.driveFileId).catch(() => {});
      this.decrementAccountUsage(p.accountId, p.size);
    }

    this.db.delete(multipartParts).where(eq(multipartParts.uploadId, uploadId)).run();
    this.db.delete(multipartUploads).where(eq(multipartUploads.uploadId, uploadId)).run();
  }

  listUploads(bucketName: string) {
    const bucket = this.db.select().from(buckets).where(eq(buckets.name, bucketName)).get();
    if (!bucket) throw new Error("NoSuchBucket");
    return this.db
      .select()
      .from(multipartUploads)
      .where(eq(multipartUploads.bucketId, bucket.id))
      .all();
  }

  listParts(uploadId: string) {
    const upload = this.db
      .select()
      .from(multipartUploads)
      .where(eq(multipartUploads.uploadId, uploadId))
      .get();
    if (!upload) throw new Error("NoSuchUpload");
    const parts = this.db
      .select()
      .from(multipartParts)
      .where(eq(multipartParts.uploadId, uploadId))
      .all();
    parts.sort((a, b) => a.partNumber - b.partNumber);
    return { upload, parts };
  }

  async sweepStale(maxAgeMs: number = 24 * 60 * 60 * 1000): Promise<number> {
    const cutoff = new Date(Date.now() - maxAgeMs).toISOString();
    const staleUploads = this.db
      .select()
      .from(multipartUploads)
      .where(lt(multipartUploads.createdAt, cutoff))
      .all();

    for (const u of staleUploads) {
      await this.abort(u.uploadId).catch(() => {});
    }
    return staleUploads.length;
  }
}
