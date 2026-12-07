import http, { IncomingMessage, Server, ServerResponse } from "node:http";
import crypto from "node:crypto";
import { URL } from "node:url";

export interface StoredR2Object {
  bucket: string;
  key: string;
  body: Buffer;
  contentType: string;
  etag: string;
  lastModified: Date;
  metadata: Record<string, string>;
}

export interface RecordedR2Request {
  id: number;
  method: string;
  rawUrl: string;
  bucket: string;
  key: string;
  headers: Record<string, string | string[] | undefined>;
  query: Record<string, string>;
  bodyBytes: number;
  statusCode: number;
  isPresigned: boolean;
  timestamp: string;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Decodes AWS S3 `aws-chunked` streaming payload bodies emitted by `@aws-sdk/client-s3`
 * when `x-amz-content-sha256: STREAMING-AWS4-HMAC-SHA256-PAYLOAD` or `content-encoding: aws-chunked`.
 */
function decodeAwsChunked(raw: Buffer): Buffer {
  const chunks: Buffer[] = [];
  let offset = 0;

  while (offset < raw.length) {
    const crlfIndex = raw.indexOf("\r\n", offset);
    if (crlfIndex === -1) {
      // Fallback: not valid chunk header, return remaining
      chunks.push(raw.subarray(offset));
      break;
    }

    const headerLine = raw.subarray(offset, crlfIndex).toString("utf8");
    const semiIdx = headerLine.indexOf(";");
    const hexLenStr = (semiIdx === -1 ? headerLine : headerLine.slice(0, semiIdx)).trim();
    const chunkLen = parseInt(hexLenStr, 16);

    if (Number.isNaN(chunkLen)) {
      return raw;
    }

    offset = crlfIndex + 2;
    if (chunkLen === 0) {
      break;
    }

    if (offset + chunkLen > raw.length) {
      chunks.push(raw.subarray(offset));
      break;
    }

    chunks.push(raw.subarray(offset, offset + chunkLen));
    offset += chunkLen + 2; // skip trailing \r\n
  }

  return Buffer.concat(chunks);
}

function readRawBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    req.on("data", (chunk: Buffer | string) => {
      parts.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    });
    req.on("end", () => resolve(Buffer.concat(parts)));
    req.on("error", reject);
  });
}

export class MockR2Server {
  private server: Server | null = null;
  private port = 0;
  private objects = new Map<string, StoredR2Object>();
  private requests: RecordedR2Request[] = [];
  private seq = 0;
  public readonly defaultBucket: string;

  constructor(defaultBucket = "dict-monitoring-test") {
    this.defaultBucket = defaultBucket;
  }

  get baseUrl(): string {
    if (!this.port) throw new Error("MockR2Server not started");
    return `http://127.0.0.1:${this.port}`;
  }

  get publicUrl(): string {
    return `${this.baseUrl}/${this.defaultBucket}`;
  }

  getPort(): number {
    return this.port;
  }

  async start(port = 0): Promise<number> {
    if (this.server) return this.port;

    this.server = http.createServer((req, res) => {
      this.handleRequest(req, res).catch((err) => {
        res.statusCode = 500;
        res.setHeader("Content-Type", "application/xml");
        res.end(
          `<?xml version="1.0" encoding="UTF-8"?><Error><Code>InternalError</Code><Message>${escapeXml(
            err?.message || "Mock R2 server error"
          )}</Message></Error>`
        );
      });
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.keepAliveTimeout = 100;
      this.server!.listen(port, "127.0.0.1", () => {
        const addr = this.server!.address();
        if (addr && typeof addr === "object") {
          this.port = addr.port;
        }
        resolve();
      });
    });

    return this.port;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    this.port = 0;
    srv.closeAllConnections?.();
    await new Promise<void>((resolve, reject) => {
      srv.close((err) => (err ? reject(err) : resolve()));
    });
  }

  reset(): void {
    this.objects.clear();
    this.requests = [];
    this.seq = 0;
  }

  clearRequests(): void {
    this.requests = [];
  }

  getRequests(): RecordedR2Request[] {
    return [...this.requests];
  }

  getRequestsByMethod(method: string): RecordedR2Request[] {
    const m = method.toUpperCase();
    return this.requests.filter((r) => r.method === m);
  }

  getTotalPutBytes(): number {
    return this.requests
      .filter((r) => r.method === "PUT" && r.statusCode >= 200 && r.statusCode < 300)
      .reduce((acc, r) => acc + r.bodyBytes, 0);
  }

  getTotalGetBytes(): number {
    return this.requests
      .filter((r) => r.method === "GET" && r.key && r.statusCode >= 200 && r.statusCode < 300)
      .reduce((acc, r) => acc + r.bodyBytes, 0);
  }

  private compositeKey(bucket: string, key: string): string {
    return `${bucket}::${key}`;
  }

  seedObject(key: string, body: Buffer | string, contentType = "application/octet-stream", bucket = this.defaultBucket): StoredR2Object {
    const buf = typeof body === "string" ? Buffer.from(body) : body;
    const etag = `"${crypto.createHash("md5").update(buf).digest("hex")}"`;
    const obj: StoredR2Object = {
      bucket,
      key: key.replace(/^\/+/, ""),
      body: buf,
      contentType,
      etag,
      lastModified: new Date(),
      metadata: {},
    };
    this.objects.set(this.compositeKey(bucket, obj.key), obj);
    return obj;
  }

  getObject(key: string, bucket = this.defaultBucket): StoredR2Object | undefined {
    return this.objects.get(this.compositeKey(bucket, key.replace(/^\/+/, "")));
  }

  hasObject(key: string, bucket = this.defaultBucket): boolean {
    return this.objects.has(this.compositeKey(bucket, key.replace(/^\/+/, "")));
  }

  listKeys(prefix = "", bucket = this.defaultBucket): string[] {
    const keys: string[] = [];
    for (const obj of this.objects.values()) {
      if (obj.bucket === bucket && obj.key.startsWith(prefix)) {
        keys.push(obj.key);
      }
    }
    return keys.sort();
  }

  private parseBucketAndKey(req: IncomingMessage, parsedUrl: URL): { bucket: string; key: string } {
    const rawPath = decodeURIComponent(parsedUrl.pathname).replace(/^\/+/, "");
    const host = String(req.headers.host || "").split(":")[0].toLowerCase();

    // Support virtual-hosted style: <bucket>.127.0.0.1 or <bucket>.localhost
    const vhostMatch = host.match(/^([a-z0-9._-]+)\.(127\.0\.0\.1|localhost)$/i);
    if (vhostMatch && vhostMatch[1]) {
      return {
        bucket: vhostMatch[1],
        key: rawPath,
      };
    }

    // Path-style: /<bucket>/<key>
    const slashIdx = rawPath.indexOf("/");
    if (slashIdx === -1) {
      return {
        bucket: rawPath || this.defaultBucket,
        key: "",
      };
    }

    return {
      bucket: rawPath.slice(0, slashIdx),
      key: rawPath.slice(slashIdx + 1),
    };
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method || "GET").toUpperCase();
    const rawUrl = req.url || "/";
    const parsedUrl = new URL(rawUrl, `http://127.0.0.1:${this.port}`);
    const query: Record<string, string> = {};
    parsedUrl.searchParams.forEach((v, k) => {
      query[k] = v;
    });

    const isPresigned = Boolean(query["X-Amz-Signature"] || query["x-amz-signature"]);
    const { bucket, key } = this.parseBucketAndKey(req, parsedUrl);

    // CORS headers for direct browser/fetch presigned transfers
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, PUT, HEAD, DELETE, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "*");
    res.setHeader("Access-Control-Expose-Headers", "ETag, Content-Length, Content-Type");
    res.setHeader("x-amz-request-id", `mock-r2-${Date.now()}-${this.seq + 1}`);

    if (method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }

    // Check presigned expiration if provided
    if (isPresigned && query["X-Amz-Date"] && query["X-Amz-Expires"]) {
      const amzDate = query["X-Amz-Date"]; // YYYYMMDDTHHMMSSZ
      const expiresSec = Number(query["X-Amz-Expires"]);
      const m = amzDate.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
      if (m && Number.isFinite(expiresSec)) {
        const signedAt = Date.UTC(
          Number(m[1]),
          Number(m[2]) - 1,
          Number(m[3]),
          Number(m[4]),
          Number(m[5]),
          Number(m[6])
        );
        if (Date.now() > signedAt + expiresSec * 1000) {
          const body = `<?xml version="1.0" encoding="UTF-8"?><Error><Code>AccessDenied</Code><Message>Request has expired</Message></Error>`;
          res.statusCode = 403;
          res.setHeader("Content-Type", "application/xml");
          res.end(body);
          this.record(method, rawUrl, bucket, key, req.headers, query, 0, 403, isPresigned);
          return;
        }
      }
    }

    const rawBody = await readRawBody(req);

    // 1. PUT /<bucket>/<key>
    if (method === "PUT" && key) {
      const shaHeader = String(req.headers["x-amz-content-sha256"] || "");
      const contentEncoding = String(req.headers["content-encoding"] || "");
      const isAwsChunked =
        shaHeader.startsWith("STREAMING-") || contentEncoding.toLowerCase().includes("aws-chunked");

      const decodedBody = isAwsChunked ? decodeAwsChunked(rawBody) : rawBody;
      const contentType = String(req.headers["content-type"] || "application/octet-stream");
      const etag = `"${crypto.createHash("md5").update(decodedBody).digest("hex")}"`;

      const metadata: Record<string, string> = {};
      for (const [hk, hv] of Object.entries(req.headers)) {
        if (hk.startsWith("x-amz-meta-") && typeof hv === "string") {
          metadata[hk.slice("x-amz-meta-".length)] = hv;
        }
      }

      this.objects.set(this.compositeKey(bucket, key), {
        bucket,
        key,
        body: decodedBody,
        contentType,
        etag,
        lastModified: new Date(),
        metadata,
      });

      res.statusCode = 200;
      res.setHeader("ETag", etag);
      res.setHeader("Content-Length", "0");
      res.end();
      this.record(method, rawUrl, bucket, key, req.headers, query, decodedBody.length, 200, isPresigned);
      return;
    }

    // 2. GET /<bucket>?list-type=2 (ListObjectsV2)
    if (method === "GET" && !key) {
      const prefix = query["prefix"] || "";
      const maxKeys = Math.max(1, Number(query["max-keys"] || "1000"));
      const matching = Array.from(this.objects.values())
        .filter((o) => o.bucket === bucket && o.key.startsWith(prefix))
        .sort((a, b) => a.key.localeCompare(b.key))
        .slice(0, maxKeys);

      const contentsXml = matching
        .map(
          (o) =>
            `<Contents><Key>${escapeXml(o.key)}</Key><LastModified>${o.lastModified.toISOString()}</LastModified><ETag>${escapeXml(
              o.etag
            )}</ETag><Size>${o.body.length}</Size><StorageClass>STANDARD</StorageClass></Contents>`
        )
        .join("");

      const xml = `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>${escapeXml(
        bucket
      )}</Name><Prefix>${escapeXml(prefix)}</Prefix><KeyCount>${matching.length}</KeyCount><MaxKeys>${maxKeys}</MaxKeys><IsTruncated>false</IsTruncated>${contentsXml}</ListBucketResult>`;

      res.statusCode = 200;
      res.setHeader("Content-Type", "application/xml");
      res.end(xml);
      this.record(method, rawUrl, bucket, "", req.headers, query, Buffer.byteLength(xml), 200, isPresigned);
      return;
    }

    // 3. GET or HEAD /<bucket>/<key>
    if ((method === "GET" || method === "HEAD") && key) {
      const obj = this.objects.get(this.compositeKey(bucket, key));
      if (!obj) {
        res.statusCode = 404;
        res.setHeader("Content-Type", "application/xml");
        if (method === "HEAD") {
          res.end();
        } else {
          res.end(
            `<?xml version="1.0" encoding="UTF-8"?><Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message><Key>${escapeXml(
              key
            )}</Key></Error>`
          );
        }
        this.record(method, rawUrl, bucket, key, req.headers, query, 0, 404, isPresigned);
        return;
      }

      const respContentType = query["response-content-type"] || obj.contentType || "application/octet-stream";
      const respDisposition = query["response-content-disposition"];

      res.setHeader("Content-Type", respContentType);
      res.setHeader("ETag", obj.etag);
      res.setHeader("Last-Modified", obj.lastModified.toUTCString());
      res.setHeader("Accept-Ranges", "bytes");
      if (respDisposition) {
        res.setHeader("Content-Disposition", respDisposition);
      }

      if (method === "HEAD") {
        res.statusCode = 200;
        res.setHeader("Content-Length", String(obj.body.length));
        res.end();
        this.record(method, rawUrl, bucket, key, req.headers, query, 0, 200, isPresigned);
        return;
      }

      // Optional byte-range support
      const rangeHeader = req.headers.range;
      if (typeof rangeHeader === "string" && rangeHeader.startsWith("bytes=")) {
        const [startStr, endStr] = rangeHeader.replace(/^bytes=/, "").split("-");
        const start = startStr ? parseInt(startStr, 10) : 0;
        const end = endStr ? Math.min(obj.body.length - 1, parseInt(endStr, 10)) : obj.body.length - 1;
        if (!Number.isNaN(start) && !Number.isNaN(end) && start <= end && start < obj.body.length) {
          const slice = obj.body.subarray(start, end + 1);
          res.statusCode = 206;
          res.setHeader("Content-Range", `bytes ${start}-${end}/${obj.body.length}`);
          res.setHeader("Content-Length", String(slice.length));
          res.end(slice);
          this.record(method, rawUrl, bucket, key, req.headers, query, slice.length, 206, isPresigned);
          return;
        }
      }

      res.statusCode = 200;
      res.setHeader("Content-Length", String(obj.body.length));
      res.end(obj.body);
      this.record(method, rawUrl, bucket, key, req.headers, query, obj.body.length, 200, isPresigned);
      return;
    }

    // 4. DELETE /<bucket>/<key>
    if (method === "DELETE" && key) {
      this.objects.delete(this.compositeKey(bucket, key));
      res.statusCode = 204;
      res.end();
      this.record(method, rawUrl, bucket, key, req.headers, query, 0, 204, isPresigned);
      return;
    }

    // 5. POST /<bucket>?delete (Batch DeleteObjects)
    if (method === "POST" && !key && "delete" in query) {
      const xmlStr = rawBody.toString("utf8");
      const deletedKeys: string[] = [];
      const keyRegex = /<Key>([\s\S]*?)<\/Key>/g;
      let match: RegExpExecArray | null;
      while ((match = keyRegex.exec(xmlStr)) !== null) {
        const k = match[1].trim();
        if (k) {
          this.objects.delete(this.compositeKey(bucket, k));
          deletedKeys.push(k);
        }
      }
      const deletedXml = deletedKeys.map((k) => `<Deleted><Key>${escapeXml(k)}</Key></Deleted>`).join("");
      const respXml = `<?xml version="1.0" encoding="UTF-8"?><DeleteResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${deletedXml}</DeleteResult>`;
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/xml");
      res.end(respXml);
      this.record(method, rawUrl, bucket, "", req.headers, query, rawBody.length, 200, isPresigned);
      return;
    }

    res.statusCode = 400;
    res.setHeader("Content-Type", "application/xml");
    res.end(
      `<?xml version="1.0" encoding="UTF-8"?><Error><Code>InvalidRequest</Code><Message>Unsupported S3 operation: ${escapeXml(
        method
      )} ${escapeXml(rawUrl)}</Message></Error>`
    );
    this.record(method, rawUrl, bucket, key, req.headers, query, rawBody.length, 400, isPresigned);
  }

  private record(
    method: string,
    rawUrl: string,
    bucket: string,
    key: string,
    headers: Record<string, string | string[] | undefined>,
    query: Record<string, string>,
    bodyBytes: number,
    statusCode: number,
    isPresigned: boolean
  ) {
    this.seq += 1;
    this.requests.push({
      id: this.seq,
      method,
      rawUrl,
      bucket,
      key,
      headers: { ...headers },
      query,
      bodyBytes,
      statusCode,
      isPresigned,
      timestamp: new Date().toISOString(),
    });
  }
}

export async function runMockR2SelfTest(): Promise<{ passed: number; total: number; details: string[] }> {
  const srv = new MockR2Server("self-test-bucket");
  const details: string[] = [];
  let passed = 0;
  const total = 6;

  try {
    await srv.start(0);
    const base = srv.publicUrl;

    // 1. PUT + GET roundtrip
    const payload = Buffer.from("%PDF-1.4\n%MockR2SelfTest\n");
    const putRes = await fetch(`${base}/dtr-pdfs/sample.pdf`, {
      method: "PUT",
      headers: { "Content-Type": "application/pdf" },
      body: payload,
    });
    if (putRes.status !== 200 || !putRes.headers.get("etag")) {
      throw new Error(`PUT failed: status=${putRes.status}`);
    }
    const getRes = await fetch(`${base}/dtr-pdfs/sample.pdf`);
    const gotBuf = Buffer.from(await getRes.arrayBuffer());
    if (getRes.status !== 200 || !gotBuf.equals(payload) || getRes.headers.get("content-type") !== "application/pdf") {
      throw new Error(`GET mismatch: status=${getRes.status}`);
    }
    passed++;
    details.push("PASS [T0-1] PUT/GET binary object roundtrip & ETag");

    // 2. HEAD metadata & 404 check
    const headOk = await fetch(`${base}/dtr-pdfs/sample.pdf`, { method: "HEAD" });
    const headMissing = await fetch(`${base}/dtr-pdfs/missing.pdf`, { method: "HEAD" });
    if (headOk.status !== 200 || Number(headOk.headers.get("content-length")) !== payload.length || headMissing.status !== 404) {
      throw new Error(`HEAD check failed: ok=${headOk.status}, missing=${headMissing.status}`);
    }
    passed++;
    details.push("PASS [T0-2] HEAD metadata & 404 on missing key");

    // 3. Presigned query flags & response-content-disposition reflection
    const presignedUrl = `${base}/dtr-pdfs/sample.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=deadbeef&response-content-disposition=attachment%3B%20filename%3D%22dl.pdf%22`;
    const presignedRes = await fetch(presignedUrl);
    if (
      presignedRes.status !== 200 ||
      presignedRes.headers.get("content-disposition") !== 'attachment; filename="dl.pdf"'
    ) {
      throw new Error(`Presigned GET failed: disp=${presignedRes.headers.get("content-disposition")}`);
    }
    passed++;
    details.push("PASS [T0-3] Presigned query tracking & response-content-disposition reflection");

    // 4. aws-chunked streaming PUT decoding
    const chunkBodyStr = `5;chunk-signature=abc\r\nhello\r\n6;chunk-signature=def\r\n world\r\n0;chunk-signature=000\r\n\r\n`;
    const chunkPut = await fetch(`${base}/assets/chunked.txt`, {
      method: "PUT",
      headers: {
        "Content-Type": "text/plain",
        "x-amz-content-sha256": "STREAMING-AWS4-HMAC-SHA256-PAYLOAD",
      },
      body: chunkBodyStr,
    });
    const chunkGet = await fetch(`${base}/assets/chunked.txt`);
    const chunkText = await chunkGet.text();
    if (chunkPut.status !== 200 || chunkText !== "hello world") {
      throw new Error(`aws-chunked decode failed: got "${chunkText}"`);
    }
    passed++;
    details.push("PASS [T0-4] aws-chunked streaming payload decoding");

    // 5. ListObjectsV2 XML
    const listRes = await fetch(`${srv.baseUrl}/self-test-bucket?list-type=2&prefix=dtr-pdfs/`);
    const listXml = await listRes.text();
    if (listRes.status !== 200 || !listXml.includes("<Key>dtr-pdfs/sample.pdf</Key>")) {
      throw new Error(`ListObjectsV2 failed: ${listXml}`);
    }
    passed++;
    details.push("PASS [T0-5] ListObjectsV2 XML listing with prefix filter");

    // 6. DELETE + telemetry verification
    const delRes = await fetch(`${base}/dtr-pdfs/sample.pdf`, { method: "DELETE" });
    const afterDel = await fetch(`${base}/dtr-pdfs/sample.pdf`);
    const reqs = srv.getRequests();
    if (delRes.status !== 204 || afterDel.status !== 404 || !reqs.some((r) => r.isPresigned)) {
      throw new Error(`DELETE or telemetry failed: del=${delRes.status}, after=${afterDel.status}`);
    }
    passed++;
    details.push("PASS [T0-6] DELETE 204 removal & request/byte telemetry tracking");
  } finally {
    await srv.stop();
  }

  return { passed, total, details };
}

// Allow running standalone: `npx tsx tests/r2/mockR2Server.ts --self-test`
const isDirectRun =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1]?.replace(/\\/g, "/").endsWith("tests/r2/mockR2Server.ts");

if (isDirectRun && process.argv.includes("--self-test")) {
  runMockR2SelfTest()
    .then((res) => {
      for (const line of res.details) console.log(line);
      console.log(`\nMockR2Server Self-Test: ${res.passed}/${res.total} passed`);
      process.exitCode = res.passed === res.total ? 0 : 1;
    })
    .catch((err) => {
      console.error("MockR2Server Self-Test FAILED:", err);
      process.exitCode = 1;
    });
}
