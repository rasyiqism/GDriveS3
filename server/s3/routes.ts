import { Elysia } from "elysia";
import { eq, and, gt, asc, sql } from "drizzle-orm";
import type { AppDatabase } from "../db/client";
import { buckets, objects, s3AccessKeys } from "../db/schema";
import type { S3Engine } from "./engine";
import type { TokenCipher } from "../core/crypto";
import { recordObservedS3Origin } from "../core/config";
import { parseSigV4, verifySigV4 } from "./sigv4";
import {
  xmlListBuckets,
  xmlListObjectsV2,
  xmlError,
  xmlCompleteMultipart,
  xmlInitiateMultipart,
  xmlListMultipartUploads,
  xmlListParts,
  xmlCopyObjectResult,
  xmlDeleteResult,
} from "./xml";

const BUCKET_NAME_RE = /^[a-z0-9.-]{3,63}$/;

/**
 * Decodes AWS SigV4 streaming payload framing (`aws-chunked`) into raw bytes.
 */
function decodeAwsChunkedStream(
  body: ReadableStream<Uint8Array>,
  expectedDecodedLength?: number
): ReadableStream<Uint8Array> {
  let buffer: Uint8Array = new Uint8Array(0);
  let remainingChunkBytes = 0;
  let expectingCrlfAfterData = false;
  let finished = false;
  let decodedBytes = 0;

  const append = (a: Uint8Array, b: Uint8Array): Uint8Array => {
    const out = new Uint8Array(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    return out;
  };

  const findCrlf = (buf: Uint8Array): number => {
    for (let i = 0; i < buf.length - 1; i++) {
      if (buf[i] === 13 && buf[i + 1] === 10) return i;
    }
    return -1;
  };

  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        if (finished) return;
        buffer = append(buffer, chunk);

        while (buffer.length > 0 && !finished) {
          if (expectingCrlfAfterData) {
            if (buffer.length < 2) break;
            if (buffer[0] !== 13 || buffer[1] !== 10) {
              controller.error(new Error("Invalid aws-chunked framing: missing CRLF"));
              return;
            }
            buffer = buffer.subarray(2);
            expectingCrlfAfterData = false;
            continue;
          }

          if (remainingChunkBytes > 0) {
            const take = Math.min(remainingChunkBytes, buffer.length);
            controller.enqueue(buffer.subarray(0, take));
            decodedBytes += take;
            buffer = buffer.subarray(take);
            remainingChunkBytes -= take;
            if (remainingChunkBytes === 0) {
              expectingCrlfAfterData = true;
            }
            continue;
          }

          const lineEnd = findCrlf(buffer);
          if (lineEnd < 0) break;

          const headerLine = new TextDecoder().decode(buffer.subarray(0, lineEnd));
          buffer = buffer.subarray(lineEnd + 2);
          const hexLen = headerLine.split(";")[0].trim();
          if (!/^[0-9a-fA-F]+$/.test(hexLen)) {
            controller.error(new Error("Invalid aws-chunked framing"));
            return;
          }
          const parsedLen = parseInt(hexLen, 16);
          if (!Number.isFinite(parsedLen) || parsedLen < 0) {
            controller.error(new Error("Invalid aws-chunked framing"));
            return;
          }
          if (parsedLen === 0) {
            finished = true;
            buffer = new Uint8Array(0);
            break;
          }
          remainingChunkBytes = parsedLen;
        }
      },
      flush(controller) {
        if (!finished || remainingChunkBytes > 0 || expectingCrlfAfterData) {
          controller.error(new Error("Truncated aws-chunked stream"));
          return;
        }
        if (
          expectedDecodedLength !== undefined &&
          Number.isFinite(expectedDecodedLength) &&
          decodedBytes !== expectedDecodedLength
        ) {
          controller.error(new Error("IncompleteBody"));
        }
      },
    })
  );
}

function emptyStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.close();
    },
  });
}

function unwrapPayloadStream(request: Request): ReadableStream<Uint8Array> {
  if (!request.body) return emptyStream();
  const contentSha = request.headers.get("x-amz-content-sha256") || "";
  if (contentSha.startsWith("STREAMING-AWS4-HMAC-SHA256-PAYLOAD")) {
    const rawDecoded = request.headers.get("x-amz-decoded-content-length");
    const expectedLen = rawDecoded !== null ? Number(rawDecoded) : undefined;
    return decodeAwsChunkedStream(request.body, expectedLen);
  }
  return request.body;
}

function emitMetadataHeaders(headers: Record<string, string | number>, metadataJson?: string | null): void {
  if (!metadataJson) return;
  try {
    const parsed = JSON.parse(metadataJson) as Record<string, unknown>;
    if (parsed && typeof parsed === "object") {
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === "string" && /^[a-z0-9._-]+$/i.test(k)) {
          headers[`x-amz-meta-${k.toLowerCase()}`] = v;
        }
      }
    }
  } catch {
    // Abaikan metadata korup
  }
}

export interface S3KeyPolicy {
  permissions: "read_write" | "read_only";
  allowedBuckets: string[] | null;
}

function parseKeyPolicy(row: typeof s3AccessKeys.$inferSelect): S3KeyPolicy {
  const permissions = row.permissions === "read_only" ? "read_only" : "read_write";
  let allowedBuckets: string[] | null = null;
  if (row.allowedBuckets) {
    try {
      const parsed = JSON.parse(row.allowedBuckets);
      if (Array.isArray(parsed) && parsed.length > 0) {
        allowedBuckets = parsed;
      }
    } catch {
      allowedBuckets = null;
    }
  }
  return { permissions, allowedBuckets };
}

function extractSha256Header(request: Request): string | undefined {
  const header = (request.headers.get("x-amz-content-sha256") || "").trim();
  return /^[a-f0-9]{64}$/i.test(header) ? header : undefined;
}

export function createS3Router(
  db: AppDatabase,
  engine: S3Engine,
  cipher: TokenCipher
) {
  const router = new Elysia();
  const requestPolicies = new WeakMap<Request, S3KeyPolicy>();

  // Middleware Auth SigV4 + Key Policy Enforcement
  router.onRequest(async ({ request, set }) => {
    // 0. Allow CORS Preflight
    if (request.method === "OPTIONS") return;

    // 1. Parse Credential
    const cred = parseSigV4(request);
    if (!cred) {
      set.status = 403;
      set.headers["Content-Type"] = "application/xml";
      return xmlError("AccessDenied", "Missing or invalid AWS SigV4 credentials", request.url);
    }

    // 2. Cari Access Key di DB
    const keyRow = db
      .select()
      .from(s3AccessKeys)
      .where(eq(s3AccessKeys.accessKeyId, cred.accessKeyId))
      .get();

    if (!keyRow) {
      set.status = 403;
      set.headers["Content-Type"] = "application/xml";
      return xmlError("InvalidAccessKeyId", "Access Key ID tidak ditemukan", request.url);
    }

    // 3. Verifikasi Signature
    let secretKey: string;
    try {
      secretKey = await cipher.decrypt(keyRow.secretHash);
    } catch {
      set.status = 500;
      set.headers["Content-Type"] = "application/xml";
      return xmlError("InternalError", "Gagal mendekripsi kredensial Access Key", request.url);
    }
    const isValid = await verifySigV4(request, cred, secretKey);

    if (!isValid) {
      set.status = 403;
      set.headers["Content-Type"] = "application/xml";
      return xmlError("SignatureDoesNotMatch", "Signature tidak cocok", request.url);
    }

    // Catat custom domain S3 yang terverifikasi SigV4 agar presigned URL / Dashboard otomatis mengikuti domain
    recordObservedS3Origin(request, false);

    // 4. Terapkan Policy Access Key (read_only & allowedBuckets)
    const policy = parseKeyPolicy(keyRow);
    requestPolicies.set(request, policy);

    const pathname = new URL(request.url).pathname;
    const firstSegment = pathname.split("/").filter(Boolean)[0];
    const isWrite = request.method === "PUT" || request.method === "POST" || request.method === "DELETE";

    if (policy.permissions === "read_only" && isWrite) {
      set.status = 403;
      set.headers["Content-Type"] = "application/xml";
      return xmlError("AccessDenied", "Access Key bersifat read-only", pathname);
    }

    if (firstSegment && policy.allowedBuckets && !policy.allowedBuckets.includes(firstSegment)) {
      set.status = 403;
      set.headers["Content-Type"] = "application/xml";
      return xmlError("AccessDenied", "Access Key tidak diizinkan mengakses bucket ini", pathname);
    }
  });

  // 1. Root Operations (List Buckets)
  router.get("/", async ({ request, set }) => {
    const policy = requestPolicies.get(request);
    let allBuckets = db.select().from(buckets).all();
    if (policy?.allowedBuckets) {
      const allowed = new Set(policy.allowedBuckets);
      allBuckets = allBuckets.filter((b) => allowed.has(b.name));
    }
    set.headers["Content-Type"] = "application/xml";
    return xmlListBuckets(allBuckets);
  });

  // 2. Bucket Operations (Create, Delete, List Objects, List Multipart Uploads)
  router.get("/:bucket", async ({ params, query, set }) => {
    const bucketName = params.bucket;
    const bucket = db.select().from(buckets).where(eq(buckets.name, bucketName)).get();

    if (!bucket) {
      set.status = 404;
      set.headers["Content-Type"] = "application/xml";
      return xmlError("NoSuchBucket", "Bucket tidak ditemukan", bucketName);
    }

    if (query.uploads !== undefined) {
      const rawMaxUploads = Number(query["max-uploads"]);
      const maxUploads =
        Number.isFinite(rawMaxUploads) && rawMaxUploads > 0
          ? Math.min(1000, Math.floor(rawMaxUploads))
          : 1000;
      const keyMarker = (query["key-marker"] as string) || "";
      let uploads = engine.listMultipartUploads(bucketName);
      uploads.sort((a, b) => (a.objectKey < b.objectKey ? -1 : a.objectKey > b.objectKey ? 1 : 0));
      if (keyMarker) {
        uploads = uploads.filter((u) => u.objectKey > keyMarker);
      }
      const isTruncated = uploads.length > maxUploads;
      const sliced = uploads.slice(0, maxUploads);
      set.headers["Content-Type"] = "application/xml";
      return xmlListMultipartUploads(bucketName, sliced, {
        maxUploads,
        isTruncated,
        nextKeyMarker: isTruncated && sliced.length > 0 ? sliced[sliced.length - 1].objectKey : undefined,
      });
    }

    const prefix = (query.prefix as string) || "";
    const delimiter = (query.delimiter as string) || "";
    const rawMaxKeys = Number(query["max-keys"]);
    const maxKeys = Number.isFinite(rawMaxKeys) && rawMaxKeys > 0 ? Math.min(1000, Math.floor(rawMaxKeys)) : 1000;
    const continuationToken = (query["continuation-token"] as string) || "";
    const startAfter = (query["start-after"] as string) || "";

    let cursorKey = startAfter;
    if (continuationToken) {
      try {
        cursorKey = Buffer.from(continuationToken, "base64").toString("utf-8");
      } catch {
        cursorKey = continuationToken;
      }
    }

    const conditions = [eq(objects.bucketId, bucket.id)];
    if (prefix) {
      conditions.push(sql`substr(${objects.objectKey}, 1, ${prefix.length}) = ${prefix}`);
    }
    if (cursorKey) {
      conditions.push(gt(objects.objectKey, cursorKey));
    }

    type ListedItem =
      | { kind: "content"; sortKey: string; data: { key: string; size: number; etag: string; updatedAt: string } }
      | { kind: "prefix"; sortKey: string };

    let page: ListedItem[] = [];
    let isTruncated = false;

    if (!delimiter) {
      // Fast path: cursor pagination langsung di SQLite tanpa load seluruh bucket ke memori
      const rows = db
        .select({
          key: objects.objectKey,
          size: objects.size,
          etag: objects.etag,
          updatedAt: objects.updatedAt,
        })
        .from(objects)
        .where(and(...conditions))
        .orderBy(asc(objects.objectKey))
        .limit(maxKeys + 1)
        .all();

      isTruncated = rows.length > maxKeys;
      page = rows.slice(0, maxKeys).map((r) => ({
        kind: "content",
        sortKey: r.key,
        data: r,
      }));
    } else {
      const rows = db
        .select({
          key: objects.objectKey,
          size: objects.size,
          etag: objects.etag,
          updatedAt: objects.updatedAt,
        })
        .from(objects)
        .where(and(...conditions))
        .orderBy(asc(objects.objectKey))
        .all();

      const seenPrefixes = new Set<string>();
      const items: ListedItem[] = [];

      for (const obj of rows) {
        const afterPrefix = obj.key.slice(prefix.length);
        const idx = afterPrefix.indexOf(delimiter);
        if (idx >= 0) {
          const cp = prefix + afterPrefix.slice(0, idx + delimiter.length);
          if (!seenPrefixes.has(cp)) {
            seenPrefixes.add(cp);
            if (!cursorKey || cp > cursorKey) {
              items.push({ kind: "prefix", sortKey: cp });
            }
          }
          continue;
        }

        items.push({
          kind: "content",
          sortKey: obj.key,
          data: obj,
        });
      }

      items.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
      isTruncated = items.length > maxKeys;
      page = items.slice(0, maxKeys);
    }

    const nextContinuationToken =
      isTruncated && page.length > 0
        ? Buffer.from(page[page.length - 1].sortKey).toString("base64")
        : undefined;

    const contents = page
      .filter((item): item is Extract<ListedItem, { kind: "content" }> => item.kind === "content")
      .map((item) => item.data);
    const commonPrefixes = page
      .filter((item): item is Extract<ListedItem, { kind: "prefix" }> => item.kind === "prefix")
      .map((item) => item.sortKey);

    set.headers["Content-Type"] = "application/xml";
    return xmlListObjectsV2(bucketName, prefix, contents, commonPrefixes, {
      maxKeys,
      isTruncated,
      continuationToken: continuationToken || undefined,
      nextContinuationToken,
    });
  });

  router.put("/:bucket", async ({ params, set }) => {
    const bucketName = params.bucket;
    if (!BUCKET_NAME_RE.test(bucketName)) {
      set.status = 400;
      set.headers["Content-Type"] = "application/xml";
      return xmlError("InvalidBucketName", "Nama bucket tidak valid (3-63 karakter a-z, 0-9, dot, minus)", bucketName);
    }

    const existing = db.select().from(buckets).where(eq(buckets.name, bucketName)).get();

    if (existing) {
      set.status = 200;
      return "";
    }

    db.insert(buckets)
      .values({
        id: crypto.randomUUID(),
        name: bucketName,
        createdAt: new Date().toISOString(),
      })
      .run();

    set.status = 200;
    set.headers["Location"] = `/${bucketName}`;
    return "";
  });

  router.delete("/:bucket", async ({ params, set }) => {
    const bucketName = params.bucket;
    const bucket = db.select().from(buckets).where(eq(buckets.name, bucketName)).get();

    if (!bucket) {
      set.status = 404;
      set.headers["Content-Type"] = "application/xml";
      return xmlError("NoSuchBucket", "Bucket tidak ditemukan", bucketName);
    }

    const countRow = db
      .select({ count: sql<number>`count(*)` })
      .from(objects)
      .where(eq(objects.bucketId, bucket.id))
      .get();

    if (Number(countRow?.count || 0) > 0) {
      set.status = 409;
      set.headers["Content-Type"] = "application/xml";
      return xmlError("BucketNotEmpty", "Bucket masih berisi file", bucketName);
    }

    db.delete(buckets).where(eq(buckets.id, bucket.id)).run();
    set.status = 204;
    return "";
  });

  // HeadBucket
  router.head("/:bucket", async ({ params, set }) => {
    const bucketName = params.bucket;
    const bucket = db.select().from(buckets).where(eq(buckets.name, bucketName)).get();
    if (!bucket) {
      set.status = 404;
      return "";
    }
    set.status = 200;
    return "";
  });

  // S3 Multi-Object Delete (POST /:bucket?delete)
  router.post("/:bucket", async ({ params, query, request, set }) => {
    const bucketName = params.bucket;
    if (query.delete === undefined) {
      set.status = 400;
      set.headers["Content-Type"] = "application/xml";
      return xmlError("InvalidRequest", "Operasi POST pada bucket memerlukan parameter ?delete", bucketName);
    }

    const bucket = db.select().from(buckets).where(eq(buckets.name, bucketName)).get();
    if (!bucket) {
      set.status = 404;
      set.headers["Content-Type"] = "application/xml";
      return xmlError("NoSuchBucket", "Bucket tidak ditemukan", bucketName);
    }

    const bodyText = await request.text();
    const quiet = /<Quiet>\s*true\s*<\/Quiet>/i.test(bodyText);
    const matches = Array.from(bodyText.matchAll(/<Key>(.*?)<\/Key>/g));
    const keys = matches.map((m) =>
      m[1]
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
    );

    const deleted: string[] = [];
    const errors: { key: string; code: string; message: string }[] = [];

    const CONCURRENCY = 8;
    for (let i = 0; i < keys.length; i += CONCURRENCY) {
      const batch = keys.slice(i, i + CONCURRENCY);
      await Promise.all(
        batch.map(async (key) => {
          try {
            await engine.deleteObject(bucketName, key);
            deleted.push(key);
          } catch (err: any) {
            errors.push({ key, code: "InternalError", message: err.message });
          }
        })
      );
    }

    set.headers["Content-Type"] = "application/xml";
    return xmlDeleteResult(deleted, errors, quiet);
  });

  // 3. Object Operations (Put, Get, Delete, Copy, Multipart)
  router.put("/:bucket/*", async ({ params, query, request, set }) => {
    const bucketName = params.bucket;
    const key = params["*"];

    // S3 Multipart UploadPart (?uploadId=...&partNumber=...)
    if (query.uploadId && query.partNumber !== undefined) {
      const partBody = unwrapPayloadStream(request);
      try {
        const expectedSha = extractSha256Header(request);
        const { etag } = await engine.uploadPart(
          query.uploadId as string,
          Number(query.partNumber),
          partBody,
          expectedSha
        );
        set.headers["ETag"] = `"${etag}"`;
        set.status = 200;
        return "";
      } catch (err: any) {
        const msg = String(err?.message || "");
        if (msg === "XAmzContentSHA256Mismatch" || msg === "InvalidPartNumber" || msg === "InvalidArgument") {
          set.status = 400;
          set.headers["Content-Type"] = "application/xml";
          return xmlError(msg === "XAmzContentSHA256Mismatch" ? "XAmzContentSHA256Mismatch" : "InvalidArgument", msg, key);
        }
        if (msg === "NoSuchUpload" || msg === "NoSuchBucket") {
          set.status = 404;
          set.headers["Content-Type"] = "application/xml";
          return xmlError(msg, msg, key);
        }
        set.status = 500;
        set.headers["Content-Type"] = "application/xml";
        return xmlError("InternalError", msg, key);
      }
    }

    // Cek apakah ini CopyObject (x-amz-copy-source header)
    const copySource = request.headers.get("x-amz-copy-source");
    if (copySource) {
      let cleanSource: string;
      try {
        cleanSource = decodeURIComponent(copySource.startsWith("/") ? copySource.slice(1) : copySource);
      } catch {
        set.status = 400;
        set.headers["Content-Type"] = "application/xml";
        return xmlError("InvalidArgument", "x-amz-copy-source tidak valid", key);
      }
      const slashIdx = cleanSource.indexOf("/");
      if (slashIdx <= 0 || slashIdx >= cleanSource.length - 1) {
        set.status = 400;
        set.headers["Content-Type"] = "application/xml";
        return xmlError("InvalidArgument", "Format x-amz-copy-source harus <bucket>/<key>", key);
      }
      const srcBucket = cleanSource.slice(0, slashIdx);
      const srcKey = cleanSource.slice(slashIdx + 1);

      const policy = requestPolicies.get(request);
      if (policy?.allowedBuckets && !policy.allowedBuckets.includes(srcBucket)) {
        set.status = 403;
        set.headers["Content-Type"] = "application/xml";
        return xmlError("AccessDenied", "Access Key tidak diizinkan membaca bucket sumber", key);
      }

      const directive = (request.headers.get("x-amz-metadata-directive") || "COPY").toUpperCase();
      let override: { contentType?: string; metadata?: string } | undefined;
      if (directive === "REPLACE") {
        const replaceMeta: Record<string, string> = {};
        for (const [k, v] of request.headers.entries()) {
          if (k.startsWith("x-amz-meta-")) {
            replaceMeta[k.slice(11)] = v;
          }
        }
        override = {
          contentType: request.headers.get("content-type") || "application/octet-stream",
          metadata: JSON.stringify(replaceMeta),
        };
      }

      try {
        const { etag } = await engine.copyObject(srcBucket, srcKey, bucketName, key, override);
        set.headers["ETag"] = `"${etag}"`;
        set.headers["Content-Type"] = "application/xml";
        return xmlCopyObjectResult(etag, new Date().toISOString());
      } catch (err: any) {
        const msg = String(err?.message || "");
        const isNotFound = msg === "NoSuchBucket" || msg === "NoSuchKey";
        set.status = isNotFound ? 404 : 500;
        set.headers["Content-Type"] = "application/xml";
        return xmlError(isNotFound ? msg : "InternalError", msg, key);
      }
    }

    // Normal PUT Object streaming (termasuk 0-byte object)
    const contentType = request.headers.get("content-type") || "application/octet-stream";
    const metadata: Record<string, string> = {};
    for (const [k, v] of request.headers.entries()) {
      if (k.startsWith("x-amz-meta-")) {
        metadata[k.slice(11)] = v;
      }
    }

    const putBody = unwrapPayloadStream(request);

    try {
      const expectedSha = extractSha256Header(request);
      const { etag } = await engine.putObject(
        bucketName,
        key,
        contentType,
        JSON.stringify(metadata),
        putBody,
        expectedSha
      );
      set.headers["ETag"] = `"${etag}"`;
      set.status = 200;
      return "";
    } catch (err: any) {
      const msg = String(err?.message || "");
      const isBadRequest =
        msg === "XAmzContentSHA256Mismatch" ||
        msg === "IncompleteBody" ||
        msg.includes("aws-chunked");
      set.status = msg === "NoSuchBucket" ? 404 : isBadRequest ? 400 : 500;
      set.headers["Content-Type"] = "application/xml";
      return xmlError(
        msg === "NoSuchBucket"
          ? "NoSuchBucket"
          : msg === "XAmzContentSHA256Mismatch"
            ? "XAmzContentSHA256Mismatch"
            : isBadRequest
              ? "InvalidRequest"
              : "InternalError",
        msg,
        key
      );
    }
  });

  // HeadObject
  router.head("/:bucket/*", async ({ params, set }) => {
    const bucketName = params.bucket;
    const key = params["*"];
    const bucket = db.select().from(buckets).where(eq(buckets.name, bucketName)).get();
    if (!bucket) {
      set.status = 404;
      return "";
    }
    const obj = db
      .select()
      .from(objects)
      .where(and(eq(objects.bucketId, bucket.id), eq(objects.objectKey, key)))
      .get();
    if (!obj) {
      set.status = 404;
      return "";
    }
    set.headers["ETag"] = `"${obj.etag}"`;
    set.headers["Content-Type"] = obj.contentType || "application/octet-stream";
    set.headers["Content-Length"] = String(obj.size || 0);
    set.headers["Last-Modified"] = new Date(obj.updatedAt).toUTCString();
    set.headers["Accept-Ranges"] = "bytes";
    emitMetadataHeaders(set.headers, obj.metadata);
    set.status = 200;
    return "";
  });

  router.get("/:bucket/*", async ({ params, query, request, set }) => {
    const bucketName = params.bucket;
    const key = params["*"];

    // S3 ListParts (?uploadId=...)
    if (query.uploadId) {
      try {
        const rawMaxParts = Number(query["max-parts"]);
        const maxParts =
          Number.isFinite(rawMaxParts) && rawMaxParts > 0
            ? Math.min(1000, Math.floor(rawMaxParts))
            : 1000;
        const partNumberMarker = Number(query["part-number-marker"] || 0);
        const { parts } = engine.listParts(query.uploadId as string);
        const filtered = Number.isFinite(partNumberMarker) && partNumberMarker > 0
          ? parts.filter((p) => p.partNumber > partNumberMarker)
          : parts;
        const isTruncated = filtered.length > maxParts;
        const sliced = filtered.slice(0, maxParts);
        set.headers["Content-Type"] = "application/xml";
        return xmlListParts(bucketName, key, query.uploadId as string, sliced, {
          maxParts,
          isTruncated,
          nextPartNumberMarker:
            isTruncated && sliced.length > 0 ? sliced[sliced.length - 1].partNumber : undefined,
        });
      } catch (err: any) {
        set.status = 404;
        set.headers["Content-Type"] = "application/xml";
        return xmlError("NoSuchUpload", err.message, key);
      }
    }

    const rangeHeader = request.headers.get("range");

    try {
      const { obj, response: driveRes } = await engine.getObject(bucketName, key, rangeHeader);

      set.status = driveRes.status;
      set.headers["Content-Type"] = obj.contentType || "application/octet-stream";
      set.headers["ETag"] = `"${obj.etag}"`;
      set.headers["Accept-Ranges"] = "bytes";
      emitMetadataHeaders(set.headers, obj.metadata);

      if (driveRes.headers.get("Content-Range")) {
        set.headers["Content-Range"] = driveRes.headers.get("Content-Range")!;
      }
      if (driveRes.headers.get("Content-Length")) {
        set.headers["Content-Length"] = driveRes.headers.get("Content-Length")!;
      }

      return driveRes.body;
    } catch (err: any) {
      const msg = String(err?.message || "");
      if (msg === "InvalidRange") {
        set.status = 416;
        set.headers["Content-Type"] = "application/xml";
        return xmlError("InvalidRange", "Requested range not satisfiable", key);
      }
      if (msg === "NoSuchBucket" || msg === "NoSuchKey") {
        set.status = 404;
        set.headers["Content-Type"] = "application/xml";
        return xmlError(msg, msg, key);
      }
      set.status = 500;
      set.headers["Content-Type"] = "application/xml";
      return xmlError("InternalError", msg, key);
    }
  });

  // S3 Multipart Operations (Initiate & Complete)
  router.post("/:bucket/*", async ({ params, query, request, set }) => {
    const bucketName = params.bucket;
    const key = params["*"];

    // Initiate Multipart Upload (?uploads)
    if (query.uploads !== undefined) {
      const contentType = request.headers.get("content-type") || "application/octet-stream";
      const metadata: Record<string, string> = {};
      for (const [k, v] of request.headers.entries()) {
        if (k.startsWith("x-amz-meta-")) metadata[k.slice(11)] = v;
      }
      try {
        const uploadId = await engine.initiateMultipart(
          bucketName,
          key,
          contentType,
          JSON.stringify(metadata)
        );
        set.headers["Content-Type"] = "application/xml";
        return xmlInitiateMultipart(bucketName, key, uploadId);
      } catch (err: any) {
        set.status = 500;
        set.headers["Content-Type"] = "application/xml";
        return xmlError("InternalError", err.message, key);
      }
    }

    // Complete Multipart Upload (?uploadId=...)
    if (query.uploadId) {
      try {
        const bodyText = request.body ? await request.text() : "";
        let requestedParts: { partNumber: number; etag?: string }[] | undefined;
        if (bodyText.trim().length > 0) {
          const partBlocks = Array.from(bodyText.matchAll(/<Part>([\s\S]*?)<\/Part>/gi));
          if (partBlocks.length > 0) {
            requestedParts = partBlocks.map((m) => {
              const numMatch = m[1].match(/<PartNumber>\s*(\d+)\s*<\/PartNumber>/i);
              const etagMatch = m[1].match(/<ETag>\s*(?:&quot;|")?([^"<&]+)(?:&quot;|")?\s*<\/ETag>/i);
              return {
                partNumber: numMatch ? Number(numMatch[1]) : NaN,
                etag: etagMatch ? etagMatch[1].trim() : undefined,
              };
            });
          }
        }
        const { etag } = await engine.completeMultipart(
          bucketName,
          key,
          query.uploadId as string,
          requestedParts
        );
        set.headers["Content-Type"] = "application/xml";
        return xmlCompleteMultipart(bucketName, key, etag);
      } catch (err: any) {
        const msg = String(err?.message || "");
        if (msg === "NoSuchUpload" || msg === "NoSuchBucket") {
          set.status = 404;
          set.headers["Content-Type"] = "application/xml";
          return xmlError(msg, msg, key);
        }
        if (msg === "InvalidPart" || msg === "InvalidPartOrder" || msg === "No parts uploaded") {
          set.status = 400;
          set.headers["Content-Type"] = "application/xml";
          return xmlError(msg === "InvalidPartOrder" ? "InvalidPartOrder" : "InvalidPart", msg, key);
        }
        set.status = 500;
        set.headers["Content-Type"] = "application/xml";
        return xmlError("InternalError", msg, key);
      }
    }

    set.status = 400;
    set.headers["Content-Type"] = "application/xml";
    return xmlError("InvalidRequest", "Operasi POST tidak valid", key);
  });

  router.delete("/:bucket/*", async ({ params, query, set }) => {
    const bucketName = params.bucket;
    const key = params["*"];

    // S3 Abort Multipart Upload (?uploadId=...)
    if (query.uploadId) {
      await engine.abortMultipart(query.uploadId as string);
      set.status = 204;
      return "";
    }

    await engine.deleteObject(bucketName, key);
    set.status = 204;
    return "";
  });

  return router;
}
