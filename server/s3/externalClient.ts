import { Buffer } from "node:buffer";
import { encodeRfc3986 } from "./sigv4";

export interface ExternalS3ProviderConfig {
  id: string;
  name: string;
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  accessKeyId: string;
  forcePathStyle: number | boolean;
}

export function validateExternalS3Endpoint(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return "URL endpoint S3 tidak valid";
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return "Endpoint S3 harus menggunakan protokol http:// atau https://";
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "169.254.169.254" ||
    host === "metadata.google.internal" ||
    host.endsWith(".internal")
  ) {
    return "Endpoint metadata cloud tidak diizinkan";
  }

  return null;
}

function encodePathSegments(key: string): string {
  return key
    .split("/")
    .map((seg) => encodeRfc3986(seg))
    .join("/");
}

export function buildExternalS3Url(
  endpoint: string,
  bucket: string,
  key: string,
  forcePathStyle: boolean | number = true
): URL {
  const base = endpoint.trim().replace(/\/+$/, "");
  const parsed = new URL(base);
  const cleanKey = key.replace(/^\/+/, "");
  const basePath = parsed.pathname.replace(/\/+$/, "");

  if (Boolean(forcePathStyle)) {
    const keyPart = cleanKey ? `/${encodePathSegments(cleanKey)}` : "";
    parsed.pathname = `${basePath}/${encodeRfc3986(bucket)}${keyPart}`;
  } else {
    parsed.hostname = `${bucket}.${parsed.hostname}`;
    parsed.pathname = cleanKey ? `${basePath}/${encodePathSegments(cleanKey)}` : `${basePath || "/"}`;
  }
  return parsed;
}

async function hmacSHA256(key: string | ArrayBuffer, data: string): Promise<ArrayBuffer> {
  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    typeof key === "string" ? enc.encode(key) : key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return crypto.subtle.sign("HMAC", cryptoKey, enc.encode(data));
}

export async function signExternalS3Headers(params: {
  method: string;
  url: URL;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  extraHeaders?: Record<string, string>;
  payloadHash?: string;
}): Promise<Record<string, string>> {
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const region = (params.region || "auto").trim() || "auto";
  const payloadHash = params.payloadHash || "UNSIGNED-PAYLOAD";

  const headers: Record<string, string> = {
    host: params.url.host,
    "x-amz-date": amzDate,
    "x-amz-content-sha256": payloadHash,
  };
  if (params.extraHeaders) {
    for (const [k, v] of Object.entries(params.extraHeaders)) {
      headers[k.toLowerCase()] = v;
    }
  }

  const sortedHeaderKeys = Object.keys(headers).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const canonicalHeaders = sortedHeaderKeys
    .map((k) => `${k}:${headers[k].trim().replace(/\s+/g, " ")}\n`)
    .join("");
  const signedHeaders = sortedHeaderKeys.join(";");

  const queryParams: [string, string][] = [];
  for (const [k, v] of params.url.searchParams.entries()) {
    queryParams.push([encodeRfc3986(k), encodeRfc3986(v)]);
  }
  queryParams.sort(([ak, av], [bk, bv]) =>
    ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0
  );
  const canonicalQuery = queryParams.map(([k, v]) => `${k}=${v}`).join("&");

  const canonicalRequest = [
    params.method.toUpperCase(),
    params.url.pathname || "/",
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const canonicalHash = new Bun.CryptoHasher("sha256").update(canonicalRequest).digest("hex");
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, canonicalHash].join("\n");

  const kDate = await hmacSHA256(`AWS4${params.secretAccessKey}`, dateStamp);
  const kRegion = await hmacSHA256(kDate, region);
  const kService = await hmacSHA256(kRegion, "s3");
  const kSigning = await hmacSHA256(kService, "aws4_request");
  const signature = Buffer.from(await hmacSHA256(kSigning, stringToSign)).toString("hex");

  const finalHeaders: Record<string, string> = { ...headers };
  delete finalHeaders.host;
  finalHeaders["Authorization"] =
    `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return finalHeaders;
}

export class ExternalS3Client {
  static async putObject(
    provider: ExternalS3ProviderConfig,
    secretAccessKey: string,
    remoteKey: string,
    body: ReadableStream<Uint8Array> | Uint8Array,
    contentType: string = "application/octet-stream"
  ): Promise<void> {
    const url = buildExternalS3Url(provider.endpoint, provider.bucket, remoteKey, provider.forcePathStyle);
    const payloadHash =
      body instanceof Uint8Array
        ? new Bun.CryptoHasher("sha256").update(body).digest("hex")
        : "UNSIGNED-PAYLOAD";

    const headers = await signExternalS3Headers({
      method: "PUT",
      url,
      region: provider.region,
      accessKeyId: provider.accessKeyId,
      secretAccessKey,
      extraHeaders: { "content-type": contentType || "application/octet-stream" },
      payloadHash,
    });

    const res = await fetch(url.toString(), {
      method: "PUT",
      headers,
      body: body as BodyInit,
      // @ts-expect-error Bun supports duplex streaming on native fetch
      duplex: "half",
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`External S3 PUT (${provider.name}) HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    await res.body?.cancel().catch(() => {});
  }

  static async getObject(
    provider: ExternalS3ProviderConfig,
    secretAccessKey: string,
    remoteKey: string,
    rangeHeader?: string | null
  ): Promise<Response> {
    const url = buildExternalS3Url(provider.endpoint, provider.bucket, remoteKey, provider.forcePathStyle);
    const extraHeaders: Record<string, string> = {};
    if (rangeHeader) {
      extraHeaders["range"] = rangeHeader;
    }

    const headers = await signExternalS3Headers({
      method: "GET",
      url,
      region: provider.region,
      accessKeyId: provider.accessKeyId,
      secretAccessKey,
      extraHeaders,
    });

    return fetch(url.toString(), { method: "GET", headers });
  }

  static async deleteObject(
    provider: ExternalS3ProviderConfig,
    secretAccessKey: string,
    remoteKey: string
  ): Promise<void> {
    const url = buildExternalS3Url(provider.endpoint, provider.bucket, remoteKey, provider.forcePathStyle);
    const headers = await signExternalS3Headers({
      method: "DELETE",
      url,
      region: provider.region,
      accessKeyId: provider.accessKeyId,
      secretAccessKey,
    });

    const res = await fetch(url.toString(), { method: "DELETE", headers });
    if (!res.ok && res.status !== 204 && res.status !== 404) {
      const text = await res.text().catch(() => "");
      throw new Error(`External S3 DELETE (${provider.name}) HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    await res.body?.cancel().catch(() => {});
  }

  static async copyObject(
    provider: ExternalS3ProviderConfig,
    secretAccessKey: string,
    srcRemoteKey: string,
    dstRemoteKey: string
  ): Promise<void> {
    const url = buildExternalS3Url(provider.endpoint, provider.bucket, dstRemoteKey, provider.forcePathStyle);
    const copySource = `/${encodeRfc3986(provider.bucket)}/${encodePathSegments(srcRemoteKey.replace(/^\/+/, ""))}`;
    const headers = await signExternalS3Headers({
      method: "PUT",
      url,
      region: provider.region,
      accessKeyId: provider.accessKeyId,
      secretAccessKey,
      extraHeaders: { "x-amz-copy-source": copySource },
    });

    const res = await fetch(url.toString(), { method: "PUT", headers });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`External S3 COPY (${provider.name}) HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    await res.body?.cancel().catch(() => {});
  }

  static async testConnection(
    provider: ExternalS3ProviderConfig,
    secretAccessKey: string
  ): Promise<{ ok: boolean; status: number; message: string }> {
    const headUrl = buildExternalS3Url(provider.endpoint, provider.bucket, "", provider.forcePathStyle);
    const headHeaders = await signExternalS3Headers({
      method: "HEAD",
      url: headUrl,
      region: provider.region,
      accessKeyId: provider.accessKeyId,
      secretAccessKey,
    });

    const headRes = await fetch(headUrl.toString(), {
      method: "HEAD",
      headers: headHeaders,
      signal: AbortSignal.timeout(10_000),
    });
    if (headRes.ok) {
      return { ok: true, status: headRes.status, message: "Koneksi ke bucket S3 Layer 2 berhasil!" };
    }

    // Fallback ke ListObjectsV2 max-keys=1 jika provider menolak HEAD bucket
    const listUrl = buildExternalS3Url(provider.endpoint, provider.bucket, "", provider.forcePathStyle);
    listUrl.searchParams.set("list-type", "2");
    listUrl.searchParams.set("max-keys", "1");
    const listHeaders = await signExternalS3Headers({
      method: "GET",
      url: listUrl,
      region: provider.region,
      accessKeyId: provider.accessKeyId,
      secretAccessKey,
    });
    const listRes = await fetch(listUrl.toString(), {
      method: "GET",
      headers: listHeaders,
      signal: AbortSignal.timeout(10_000),
    });
    if (listRes.ok) {
      await listRes.body?.cancel().catch(() => {});
      return { ok: true, status: listRes.status, message: "Koneksi ke bucket S3 Layer 2 berhasil!" };
    }
    const errText = await listRes.text().catch(() => "");
    return {
      ok: false,
      status: listRes.status,
      message: `Gagal terhubung (HTTP ${listRes.status}): ${errText.slice(0, 150) || listRes.statusText}`,
    };
  }
}
