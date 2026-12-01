import { Elysia } from "elysia";
import { asc, eq, sql } from "drizzle-orm";
import type { AppDatabase } from "../db/client";
import { externalS3Providers, objects } from "../db/schema";
import type { TokenCipher } from "../core/crypto";
import type { S3Engine } from "../s3/engine";
import {
  getLayer2Config,
  saveLayer2Config,
  toLayer2AccountId,
  type Layer2Config,
} from "../core/layer2Config";
import { ExternalS3Client, validateExternalS3Endpoint } from "../s3/externalClient";

export function createLayer2Routes(
  db: AppDatabase,
  cipher: TokenCipher,
  engine: S3Engine
) {
  const router = new Elysia();

  // List External S3 Layer 2 Providers
  router.get("/layer2/providers", async () => {
    const rows = db
      .select()
      .from(externalS3Providers)
      .orderBy(asc(externalS3Providers.priority), asc(externalS3Providers.createdAt))
      .all();

    return rows.map((p) => ({
      id: p.id,
      name: p.name,
      endpoint: p.endpoint,
      region: p.region,
      bucket: p.bucket,
      prefix: p.prefix,
      accessKeyId: p.accessKeyId,
      hasSecret: Boolean(p.secretAccessKey),
      forcePathStyle: Boolean(p.forcePathStyle),
      storageLimit: p.storageLimit,
      storageUsage: p.storageUsage,
      priority: p.priority,
      status: p.status,
      lastError: p.lastError,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    }));
  });

  // Add External S3 Layer 2 Provider
  router.post("/layer2/providers", async ({ body, set }) => {
    const payload = (body as {
      name?: string;
      endpoint?: string;
      region?: string;
      bucket?: string;
      prefix?: string;
      accessKeyId?: string;
      secretAccessKey?: string;
      forcePathStyle?: boolean;
      storageLimit?: number;
      priority?: number;
    }) || {};

    const name = (payload.name || "").trim();
    const endpoint = (payload.endpoint || "").trim().replace(/\/+$/, "");
    const bucket = (payload.bucket || "").trim();
    const accessKeyId = (payload.accessKeyId || "").trim();
    const secretAccessKey = (payload.secretAccessKey || "").trim();

    if (!name || !endpoint || !bucket || !accessKeyId || !secretAccessKey) {
      set.status = 400;
      return { error: "Nama, Endpoint, Bucket, Access Key, dan Secret Key wajib diisi" };
    }

    const endpointErr = validateExternalS3Endpoint(endpoint);
    if (endpointErr) {
      set.status = 400;
      return { error: endpointErr };
    }

    const region = (payload.region || "auto").trim() || "auto";
    const prefix = (payload.prefix ?? "gdrives3/").trim();
    const forcePathStyle = payload.forcePathStyle !== false ? 1 : 0;
    const rawLimit = Number(payload.storageLimit ?? 0);
    const storageLimit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : 0;
    const rawPriority = Number(payload.priority ?? 1);
    const priority = Number.isFinite(rawPriority)
      ? Math.min(100, Math.max(1, Math.floor(rawPriority)))
      : 1;

    const encryptedSecret = await cipher.encrypt(secretAccessKey);
    const now = new Date().toISOString();
    const id = crypto.randomUUID();

    db.insert(externalS3Providers)
      .values({
        id,
        name,
        endpoint,
        region,
        bucket,
        prefix,
        accessKeyId,
        secretAccessKey: encryptedSecret,
        forcePathStyle,
        storageLimit,
        storageUsage: 0,
        priority,
        status: "active",
        lastError: null,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    return {
      success: true,
      id,
      name,
      endpoint,
      region,
      bucket,
      prefix,
      accessKeyId,
      forcePathStyle: Boolean(forcePathStyle),
      storageLimit,
      storageUsage: 0,
      priority,
      status: "active",
    };
  });

  // Update Provider (status, priority, limit, credentials)
  router.patch("/layer2/providers/:id", async ({ params, body, set }) => {
    const existing = db
      .select()
      .from(externalS3Providers)
      .where(eq(externalS3Providers.id, params.id))
      .get();
    if (!existing) {
      set.status = 404;
      return { error: "Provider S3 Layer 2 tidak ditemukan" };
    }

    const payload = (body as {
      name?: string;
      endpoint?: string;
      region?: string;
      bucket?: string;
      prefix?: string;
      accessKeyId?: string;
      secretAccessKey?: string;
      forcePathStyle?: boolean;
      storageLimit?: number;
      priority?: number;
      status?: string;
    }) || {};

    if (payload.endpoint !== undefined) {
      const endpointErr = validateExternalS3Endpoint(payload.endpoint);
      if (endpointErr) {
        set.status = 400;
        return { error: endpointErr };
      }
    }

    const updates: Partial<typeof externalS3Providers.$inferInsert> = {
      updatedAt: new Date().toISOString(),
    };
    if (payload.name !== undefined) updates.name = payload.name.trim() || existing.name;
    if (payload.endpoint !== undefined) updates.endpoint = payload.endpoint.trim().replace(/\/+$/, "");
    if (payload.region !== undefined) updates.region = payload.region.trim() || "auto";
    if (payload.bucket !== undefined) updates.bucket = payload.bucket.trim() || existing.bucket;
    if (payload.prefix !== undefined) updates.prefix = payload.prefix.trim();
    if (payload.accessKeyId !== undefined && payload.accessKeyId.trim()) {
      updates.accessKeyId = payload.accessKeyId.trim();
    }
    if (payload.secretAccessKey !== undefined && payload.secretAccessKey.trim()) {
      updates.secretAccessKey = await cipher.encrypt(payload.secretAccessKey.trim());
    }
    if (payload.forcePathStyle !== undefined) {
      updates.forcePathStyle = payload.forcePathStyle ? 1 : 0;
    }
    if (payload.storageLimit !== undefined) {
      const lim = Number(payload.storageLimit);
      updates.storageLimit = Number.isFinite(lim) && lim > 0 ? Math.floor(lim) : 0;
    }
    if (payload.priority !== undefined) {
      const prio = Number(payload.priority);
      if (Number.isFinite(prio)) {
        updates.priority = Math.min(100, Math.max(1, Math.floor(prio)));
      }
    }
    if (payload.status !== undefined && ["active", "disabled"].includes(payload.status)) {
      updates.status = payload.status;
      if (payload.status === "active") updates.lastError = null;
    }

    db.update(externalS3Providers)
      .set(updates)
      .where(eq(externalS3Providers.id, params.id))
      .run();

    return { success: true };
  });

  // Delete Provider
  router.delete("/layer2/providers/:id", async ({ params, set }) => {
    const existing = db
      .select()
      .from(externalS3Providers)
      .where(eq(externalS3Providers.id, params.id))
      .get();
    if (!existing) {
      set.status = 404;
      return { error: "Provider S3 Layer 2 tidak ditemukan" };
    }

    const l2AccountId = toLayer2AccountId(params.id);
    const refRow = db
      .select({ count: sql<number>`count(*)` })
      .from(objects)
      .where(
        sql`${objects.accountId} = ${l2AccountId} OR (${objects.isMultipart} = 1 AND ${objects.parts} LIKE ${`%${l2AccountId}%`})`
      )
      .get();

    if (Number(refRow?.count || 0) > 0) {
      set.status = 409;
      return {
        error: "Provider tidak dapat dihapus karena masih menyimpan objek. Migrasikan ke Drive terlebih dahulu.",
      };
    }

    db.delete(externalS3Providers).where(eq(externalS3Providers.id, params.id)).run();
    return { success: true };
  });

  // Test Connection to External S3 Provider
  router.post("/layer2/providers/:id/test", async ({ params, set }) => {
    const provider = db
      .select()
      .from(externalS3Providers)
      .where(eq(externalS3Providers.id, params.id))
      .get();
    if (!provider) {
      set.status = 404;
      return { error: "Provider S3 Layer 2 tidak ditemukan" };
    }

    try {
      const secretKey = await cipher.decrypt(provider.secretAccessKey);
      const res = await ExternalS3Client.testConnection(provider, secretKey);
      db.update(externalS3Providers)
        .set({
          lastError: res.ok ? null : res.message,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(externalS3Providers.id, provider.id))
        .run();

      if (!res.ok) {
        set.status = 502;
        return { error: res.message, status: res.status };
      }
      return { success: true, message: res.message, status: res.status };
    } catch (err: any) {
      const msg = String(err?.message || "Gagal menghubungi endpoint S3");
      db.update(externalS3Providers)
        .set({ lastError: msg, updatedAt: new Date().toISOString() })
        .where(eq(externalS3Providers.id, provider.id))
        .run();
      set.status = 502;
      return { error: msg };
    }
  });

  // Layer 2 Config, Stats & Sync to Drive
  router.get("/layer2/status", async () => {
    return {
      config: getLayer2Config(db),
      stats: engine.getLayer2Stats(),
    };
  });

  router.put("/settings/layer2", async ({ body }) => {
    const payload = (body as Partial<Layer2Config>) || {};
    const current = getLayer2Config(db);
    const next: Layer2Config = {
      enabled: payload.enabled !== undefined ? Boolean(payload.enabled) : current.enabled,
      autoSyncToDrive:
        payload.autoSyncToDrive !== undefined ? Boolean(payload.autoSyncToDrive) : current.autoSyncToDrive,
      notifyOnFallback:
        payload.notifyOnFallback !== undefined ? Boolean(payload.notifyOnFallback) : current.notifyOnFallback,
    };
    saveLayer2Config(db, next);
    return { success: true, config: next };
  });

  router.post("/layer2/sync", async () => {
    const res = await engine.syncLayer2ToDrive();
    return { success: true, ...res };
  });

  return router;
}
