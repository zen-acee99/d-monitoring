import crypto from "node:crypto";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export const REQUIRED_R2_ENV_VARS = [
  "R2_ACCOUNT_ID",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_BUCKET_NAME",
  "R2_PUBLIC_URL",
] as const;

export const R2_ALLOWED_FOLDERS = [
  "dtr-pdfs",
  "signing-workspace",
  "signatures",
  "p12",
  "assets",
] as const;

export type R2Folder = (typeof R2_ALLOWED_FOLDERS)[number];

export const R2_PRIVATE_FOLDERS: ReadonlySet<R2Folder> = new Set([
  "dtr-pdfs",
  "signing-workspace",
  "signatures",
  "p12",
]);

export const DEFAULT_PRESIGN_EXPIRES_SECONDS = 900;
export const MAX_PRESIGN_EXPIRES_SECONDS = 604800; // 7 days (S3 v4 limit)
export const MAX_PRESIGN_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB safety ceiling

const CONTENT_TYPE_REGEX =
  /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(?:\s*;\s*[a-z0-9!#$&^_.+-]+\s*=\s*(?:"[^"\r\n]*"|[a-z0-9!#$&^_.+-]+))*\s*$/i;
const R2_ACCOUNT_ID_REGEX = /^[a-zA-Z0-9-]+$/;
const ASCII_CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
const ENCODED_TRAVERSAL_REGEX = /(%2e%2e|\.%2e|%2e\.|%2f|%5c)/i;

export const R2_BLOCKED_CONTENT_TYPES: ReadonlySet<string> = new Set([
  "text/html",
  "application/xhtml+xml",
  "application/javascript",
  "text/javascript",
  "application/ecmascript",
  "text/ecmascript",
  "application/x-javascript",
  "application/x-msdownload",
  "application/x-dosexec",
  "application/x-executable",
  "application/x-sh",
  "application/x-shellscript",
  "application/x-csh",
  "application/x-bat",
  "application/x-msi",
  "application/vnd.microsoft.portable-executable",
  "application/x-elf",
  "application/x-mach-binary",
  "application/x-httpd-php",
  "text/x-php",
  "application/x-python-code",
  "text/x-python",
  "application/xml",
  "text/xml",
]);

export const R2_ALLOWED_CONTENT_TYPES_BY_FOLDER: Record<R2Folder, ReadonlySet<string>> = {
  "dtr-pdfs": new Set(["application/pdf"]),
  "signing-workspace": new Set([
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/msword",
  ]),
  signatures: new Set(["image/png", "image/jpeg", "image/webp"]),
  p12: new Set([
    "application/x-pkcs12",
    "application/pkcs12",
    "application/octet-stream",
  ]),
  assets: new Set([
    "application/pdf",
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/x-icon",
    "image/vnd.microsoft.icon",
    "font/ttf",
    "font/woff",
    "font/woff2",
    "font/otf",
    "application/font-woff",
    "application/x-font-ttf",
    "application/json",
  ]),
};

export interface ValidateContentTypeOptions {
  allowSvgInAssets?: boolean;
}

export function validateContentType(
  folder: R2Folder,
  rawContentType: unknown,
  options: ValidateContentTypeOptions = {}
): string {
  if (typeof rawContentType !== "string" || !rawContentType.trim()) {
    throw new R2StorageError("contentType is required and must be a valid MIME type.", 400);
  }

  const trimmed = rawContentType.trim();
  if (ASCII_CONTROL_CHAR_REGEX.test(trimmed) || !CONTENT_TYPE_REGEX.test(trimmed)) {
    throw new R2StorageError(`Invalid contentType "${trimmed}".`, 400);
  }

  const baseMime = trimmed.split(";")[0].trim().toLowerCase();

  if (R2_BLOCKED_CONTENT_TYPES.has(baseMime)) {
    throw new R2StorageError(
      `Disallowed contentType "${baseMime}": executable, script, HTML, and active XML types are forbidden.`,
      400
    );
  }

  if (baseMime === "image/svg+xml") {
    if (folder === "assets" && options.allowSvgInAssets === true) {
      return baseMime;
    }
    throw new R2StorageError(
      `Disallowed contentType "image/svg+xml" for folder "${folder}".`,
      400
    );
  }

  const allowedSet = R2_ALLOWED_CONTENT_TYPES_BY_FOLDER[folder];
  if (!allowedSet || !allowedSet.has(baseMime)) {
    throw new R2StorageError(
      `Disallowed contentType "${baseMime}" for folder "${folder}". Allowed: ${Array.from(allowedSet).join(", ")}`,
      400
    );
  }

  return baseMime;
}

export class R2StorageError extends Error {
  readonly statusCode: number;
  readonly missingVars?: string[];

  constructor(message: string, statusCode = 500, missingVars?: string[]) {
    super(message);
    this.name = "R2StorageError";
    this.statusCode = statusCode;
    this.missingVars = missingVars;
  }
}

export interface R2ConfigStatus {
  configured: boolean;
  provider: "cloudflare-r2";
  bucket: string | null;
  publicUrlConfigured: boolean;
  missingVars: string[];
}

export interface ResolvedR2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  publicUrl: string;
  endpoint: string;
  customEndpoint: boolean;
  presignExpiresSeconds: number;
}

export interface PresignUploadInput {
  filename: unknown;
  contentType: unknown;
  folder?: unknown;
  sizeBytes?: unknown;
  entityId?: unknown;
  expiresIn?: number;
}

export interface PresignUploadResult {
  uploadUrl: string;
  key: string;
  publicUrl: string | null;
  expiresIn: number;
  method: "PUT";
  headers: {
    "Content-Type": string;
  };
}

export interface PresignDownloadInput {
  key: unknown;
  downloadFilename?: unknown;
  expiresIn?: number;
}

export interface PresignDownloadResult {
  downloadUrl: string;
  key: string;
  expiresIn: number;
}

export interface PutObjectBufferInput {
  key: string;
  body: Buffer | Uint8Array;
  contentType: string;
  cacheControl?: string;
  metadata?: Record<string, string>;
  allowSvgInAssets?: boolean;
}

export interface PutObjectBufferResult {
  key: string;
  etag: string | null;
  sizeBytes: number;
  publicUrl: string | null;
}

export interface GetObjectBufferResult {
  buffer: Buffer;
  key: string;
  contentType?: string;
  contentLength?: number;
  etag?: string;
}

export interface HeadObjectResult {
  exists: boolean;
  key: string;
  contentType?: string;
  contentLength?: number;
  etag?: string;
  lastModified?: string;
}

export interface DeleteObjectResult {
  deleted: boolean;
  key: string;
}

export function normalizeR2Url(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

export function parsePresignExpiresSeconds(raw?: string | number | null): number {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return DEFAULT_PRESIGN_EXPIRES_SECONDS;
  }
  const parsed = typeof raw === "number" ? Math.floor(raw) : parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_PRESIGN_EXPIRES_SECONDS;
  }
  return Math.min(parsed, MAX_PRESIGN_EXPIRES_SECONDS);
}

export function getR2ConfigStatus(): R2ConfigStatus {
  const missingVars: string[] = [];
  for (const envVar of REQUIRED_R2_ENV_VARS) {
    const val = (process.env[envVar] || "").trim();
    if (!val) {
      missingVars.push(envVar);
    }
  }

  const accountId = (process.env.R2_ACCOUNT_ID || "").trim();
  const bucket = (process.env.R2_BUCKET_NAME || "").trim() || null;
  const normalizedPublicUrl = normalizeR2Url(process.env.R2_PUBLIC_URL);
  const rawEndpoint = (process.env.R2_ENDPOINT || "").trim();
  const endpointValid = !rawEndpoint || Boolean(normalizeR2Url(rawEndpoint));
  const accountIdValid =
    Boolean(rawEndpoint) ||
    (Boolean(accountId) &&
      R2_ACCOUNT_ID_REGEX.test(accountId) &&
      Boolean(normalizeR2Url(`https://${accountId}.r2.cloudflarestorage.com`)));
  const publicUrlConfigured = Boolean(normalizedPublicUrl);
  const configured =
    missingVars.length === 0 && publicUrlConfigured && endpointValid && accountIdValid;

  return {
    configured,
    provider: "cloudflare-r2",
    bucket,
    publicUrlConfigured,
    missingVars,
  };
}

export function isR2Configured(): boolean {
  return getR2ConfigStatus().configured;
}

export function requireR2Config(): ResolvedR2Config {
  const status = getR2ConfigStatus();
  if (status.missingVars.length > 0) {
    throw new R2StorageError(
      `Cloudflare R2 storage is not configured. Missing required environment variables: ${status.missingVars.join(", ")}`,
      503,
      status.missingVars
    );
  }

  const publicUrl = normalizeR2Url(process.env.R2_PUBLIC_URL);
  if (!publicUrl) {
    throw new R2StorageError(
      "Invalid R2_PUBLIC_URL: must be a valid http(s) URL.",
      503
    );
  }

  const rawEndpoint = (process.env.R2_ENDPOINT || "").trim();
  const customEndpointUrl = rawEndpoint ? normalizeR2Url(rawEndpoint) : null;
  if (rawEndpoint && !customEndpointUrl) {
    throw new R2StorageError(
      "Invalid R2_ENDPOINT: must be a valid http(s) URL.",
      503
    );
  }

  const accountId = (process.env.R2_ACCOUNT_ID || "").trim();
  if (
    !customEndpointUrl &&
    (!R2_ACCOUNT_ID_REGEX.test(accountId) ||
      !normalizeR2Url(`https://${accountId}.r2.cloudflarestorage.com`))
  ) {
    throw new R2StorageError(
      "Invalid R2_ACCOUNT_ID: must contain only alphanumeric characters and hyphens when R2_ENDPOINT is unset.",
      503
    );
  }
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || "").trim();
  const bucket = (process.env.R2_BUCKET_NAME || "").trim();
  const endpoint = customEndpointUrl || `https://${accountId}.r2.cloudflarestorage.com`;

  return {
    accountId,
    accessKeyId,
    secretAccessKey,
    bucket,
    publicUrl,
    endpoint,
    customEndpoint: Boolean(customEndpointUrl),
    presignExpiresSeconds: parsePresignExpiresSeconds(process.env.R2_PRESIGN_EXPIRES_SECONDS),
  };
}

let cachedClient: S3Client | null = null;
let cachedFingerprint: string | null = null;

export function getR2Client(): { client: S3Client; config: ResolvedR2Config } {
  const config = requireR2Config();
  const forcePathStyle = config.customEndpoint;
  const fingerprint = `${config.endpoint}|${config.accessKeyId}|${config.secretAccessKey}|${forcePathStyle}`;

  if (!cachedClient || cachedFingerprint !== fingerprint) {
    if (cachedClient) {
      try {
        cachedClient.destroy();
      } catch {
        // Ignore cleanup errors on rotated client
      }
    }
    cachedClient = new S3Client({
      region: "auto",
      endpoint: config.endpoint,
      forcePathStyle,
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
    cachedFingerprint = fingerprint;
  }

  return { client: cachedClient, config };
}

export function resetR2ClientCache(): void {
  if (cachedClient) {
    try {
      cachedClient.destroy();
    } catch {
      // Ignore cleanup errors
    }
  }
  cachedClient = null;
  cachedFingerprint = null;
}

export function validateFolder(folder?: unknown): R2Folder {
  if (folder === undefined || folder === null || folder === "") {
    return "dtr-pdfs";
  }
  if (typeof folder !== "string") {
    throw new R2StorageError(
      `Invalid storage folder. Allowed: ${R2_ALLOWED_FOLDERS.join(", ")}`,
      400
    );
  }
  const trimmed = folder.trim();
  if (!trimmed) {
    return "dtr-pdfs";
  }
  if (!R2_ALLOWED_FOLDERS.includes(trimmed as R2Folder)) {
    throw new R2StorageError(
      `Invalid storage folder "${trimmed}". Allowed: ${R2_ALLOWED_FOLDERS.join(", ")}`,
      400
    );
  }
  return trimmed as R2Folder;
}

function sanitizeSegment(rawSegment: string, label: string): string {
  const cleaned = rawSegment
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");

  if (!cleaned || cleaned === "." || cleaned === "..") {
    throw new R2StorageError(`Invalid ${label}: contains no usable characters.`, 400);
  }
  return cleaned;
}

function clampFilenameLength(filename: string, maxLength = 180): string {
  if (filename.length <= maxLength) return filename;
  const lastDot = filename.lastIndexOf(".");
  if (lastDot > 0 && filename.length - lastDot <= 16) {
    const ext = filename.slice(lastDot);
    const stem = filename.slice(0, maxLength - ext.length).replace(/\.+$/, "");
    return `${stem || "file"}${ext}`;
  }
  return filename.slice(0, maxLength);
}

function validateSafeInputString(value: string, label: string): void {
  if (
    ASCII_CONTROL_CHAR_REGEX.test(value) ||
    ENCODED_TRAVERSAL_REGEX.test(value) ||
    value.includes("\\") ||
    value.includes("?") ||
    value.includes("#") ||
    value.includes("..")
  ) {
    throw new R2StorageError(
      `Invalid ${label}: path traversal or disallowed characters are not allowed.`,
      400
    );
  }
}

export function buildObjectKey(
  folderInput: unknown,
  filenameInput: unknown,
  entityIdInput?: unknown
): string {
  const folder = validateFolder(folderInput);

  if (typeof filenameInput !== "string" || !filenameInput.trim()) {
    throw new R2StorageError("filename is required and must be a non-empty string.", 400);
  }
  if (ASCII_CONTROL_CHAR_REGEX.test(filenameInput)) {
    throw new R2StorageError(
      "Invalid filename: path traversal or disallowed characters are not allowed.",
      400
    );
  }

  const rawFilename = filenameInput.trim();
  validateSafeInputString(rawFilename, "filename");

  if (rawFilename.startsWith("/") || rawFilename.endsWith("/")) {
    throw new R2StorageError(
      "Invalid filename: leading or trailing slashes are not allowed.",
      400
    );
  }

  let safeEntityId: string | null = null;
  if (entityIdInput !== undefined && entityIdInput !== null) {
    if (typeof entityIdInput !== "string" && typeof entityIdInput !== "number") {
      throw new R2StorageError("Invalid entityId: must be a string or number.", 400);
    }
    if (typeof entityIdInput === "string" && ASCII_CONTROL_CHAR_REGEX.test(entityIdInput)) {
      throw new R2StorageError(
        "Invalid entityId: path traversal or disallowed characters are not allowed.",
        400
      );
    }
    const rawEntity = String(entityIdInput).trim();
    if (rawEntity) {
      validateSafeInputString(rawEntity, "entityId");
      if (rawEntity.includes("/")) {
        throw new R2StorageError("Invalid entityId: slashes are not allowed.", 400);
      }
      safeEntityId = sanitizeSegment(rawEntity, "entityId");
    }
  }

  const segments = rawFilename.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      throw new R2StorageError("Invalid filename: invalid path segment.", 400);
    }
  }

  if (folder === "assets") {
    const sanitizedSegments = segments.map((seg) => sanitizeSegment(seg, "filename segment"));
    const relPath = sanitizedSegments.join("/");
    return safeEntityId ? `assets/${safeEntityId}/${relPath}` : `assets/${relPath}`;
  }

  const joined = segments.map((seg) => sanitizeSegment(seg, "filename")).join("_");
  const safeFilename = clampFilenameLength(joined);
  const uniqueToken = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;

  if (safeEntityId) {
    return `${folder}/${safeEntityId}/${uniqueToken}-${safeFilename}`;
  }
  return `${folder}/${uniqueToken}-${safeFilename}`;
}

export function validateObjectKey(rawKey: unknown): string {
  if (typeof rawKey !== "string" || !rawKey) {
    throw new R2StorageError("key is required and must be a non-empty string.", 400);
  }
  if (rawKey.length > 1024) {
    throw new R2StorageError("Invalid key: exceeds maximum length of 1024 characters.", 400);
  }
  if (rawKey !== rawKey.trim()) {
    throw new R2StorageError("Invalid key: leading or trailing whitespace is not allowed.", 400);
  }
  if (
    ASCII_CONTROL_CHAR_REGEX.test(rawKey) ||
    ENCODED_TRAVERSAL_REGEX.test(rawKey) ||
    rawKey.includes("\\") ||
    rawKey.includes("?") ||
    rawKey.includes("#") ||
    rawKey.includes("..") ||
    rawKey.startsWith("/") ||
    rawKey.includes("//")
  ) {
    throw new R2StorageError(
      "Invalid key: path traversal or disallowed characters are not allowed.",
      400
    );
  }

  const segments = rawKey.split("/");
  if (segments.length < 2) {
    throw new R2StorageError(
      "Invalid key: must include an allowed folder prefix and object name.",
      400
    );
  }

  const folder = segments[0];
  if (!R2_ALLOWED_FOLDERS.includes(folder as R2Folder)) {
    throw new R2StorageError(
      `Invalid key folder "${folder}". Allowed: ${R2_ALLOWED_FOLDERS.join(", ")}`,
      400
    );
  }

  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      throw new R2StorageError("Invalid key: empty or relative path segment.", 400);
    }
  }

  return rawKey;
}

export async function createPresignedUploadUrl(
  input: PresignUploadInput
): Promise<PresignUploadResult> {
  const folder = validateFolder(input.folder);
  const contentType = validateContentType(folder, input.contentType);

  if (input.sizeBytes !== undefined && input.sizeBytes !== null) {
    if (
      typeof input.sizeBytes !== "number" ||
      !Number.isInteger(input.sizeBytes) ||
      input.sizeBytes <= 0 ||
      input.sizeBytes > MAX_PRESIGN_UPLOAD_BYTES
    ) {
      throw new R2StorageError(
        `Invalid sizeBytes: must be a positive integer up to ${MAX_PRESIGN_UPLOAD_BYTES} bytes.`,
        400
      );
    }
  }

  const key = buildObjectKey(folder, input.filename, input.entityId);
  const { client, config } = getR2Client();

  const ttl =
    input.expiresIn !== undefined
      ? parsePresignExpiresSeconds(input.expiresIn)
      : config.presignExpiresSeconds;

  const command = new PutObjectCommand({
    Bucket: config.bucket,
    Key: key,
    ContentType: contentType,
  });

  const uploadUrl = await getSignedUrl(client, command, { expiresIn: ttl });
  const publicUrl = folder === "assets" ? `${config.publicUrl}/${key}` : null;

  return {
    uploadUrl,
    key,
    publicUrl,
    expiresIn: ttl,
    method: "PUT",
    headers: {
      "Content-Type": contentType,
    },
  };
}

export async function createPresignedDownloadUrl(
  input: PresignDownloadInput
): Promise<PresignDownloadResult> {
  const key = validateObjectKey(input.key);

  if (key.startsWith("p12/")) {
    throw new R2StorageError(
      "Direct client download of private p12 keystores is forbidden.",
      403
    );
  }

  let responseContentDisposition: string | undefined;
  if (input.downloadFilename !== undefined && input.downloadFilename !== null) {
    if (typeof input.downloadFilename !== "string") {
      throw new R2StorageError("Invalid downloadFilename: must be a string.", 400);
    }
    const trimmedName = input.downloadFilename.trim();
    if (trimmedName) {
      const safeName = trimmedName.replace(/[\x00-\x1f\x7f"\\/]/g, "_");
      responseContentDisposition = `attachment; filename="${safeName}"`;
    }
  }

  const { client, config } = getR2Client();
  const ttl =
    input.expiresIn !== undefined
      ? parsePresignExpiresSeconds(input.expiresIn)
      : config.presignExpiresSeconds;

  const command = new GetObjectCommand({
    Bucket: config.bucket,
    Key: key,
    ...(responseContentDisposition
      ? { ResponseContentDisposition: responseContentDisposition }
      : {}),
  });

  const downloadUrl = await getSignedUrl(client, command, { expiresIn: ttl });

  return {
    downloadUrl,
    key,
    expiresIn: ttl,
  };
}

export async function putObjectBuffer(
  input: PutObjectBufferInput
): Promise<PutObjectBufferResult> {
  const key = validateObjectKey(input.key);
  const folder = key.split("/")[0] as R2Folder;
  if (!input.body || !(input.body instanceof Uint8Array)) {
    throw new R2StorageError("body must be a Buffer or Uint8Array.", 400);
  }
  const contentType = validateContentType(folder, input.contentType, {
    allowSvgInAssets: input.allowSvgInAssets,
  });

  const { client, config } = getR2Client();
  const res = await client.send(
    new PutObjectCommand({
      Bucket: config.bucket,
      Key: key,
      Body: input.body,
      ContentType: contentType,
      ...(input.cacheControl ? { CacheControl: input.cacheControl } : {}),
      ...(input.metadata ? { Metadata: input.metadata } : {}),
    })
  );

  return {
    key,
    etag: res.ETag ?? null,
    sizeBytes: input.body.byteLength,
    publicUrl: key.startsWith("assets/") ? `${config.publicUrl}/${key}` : null,
  };
}

function isNotFoundS3Error(err: unknown): boolean {
  const anyErr = err as any;
  const status = anyErr?.$metadata?.httpStatusCode;
  const name = String(anyErr?.name || anyErr?.Code || "");
  return status === 404 || name === "NoSuchKey" || name === "NotFound";
}

async function bodyToBuffer(body: unknown): Promise<Buffer> {
  if (!body) return Buffer.alloc(0);
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  const anyBody = body as any;
  if (typeof anyBody.transformToByteArray === "function") {
    const bytes: Uint8Array = await anyBody.transformToByteArray();
    return Buffer.from(bytes);
  }
  if (Symbol.asyncIterator in Object(anyBody)) {
    const chunks: Buffer[] = [];
    for await (const chunk of anyBody as AsyncIterable<Uint8Array | Buffer | string>) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  throw new R2StorageError("Unsupported S3 response body stream.", 500);
}

export async function getObjectBuffer(rawKey: string): Promise<GetObjectBufferResult> {
  const key = validateObjectKey(rawKey);
  const { client, config } = getR2Client();

  try {
    const res = await client.send(
      new GetObjectCommand({
        Bucket: config.bucket,
        Key: key,
      })
    );
    const buffer = await bodyToBuffer(res.Body);
    return {
      buffer,
      key,
      contentType: res.ContentType,
      contentLength: res.ContentLength,
      etag: res.ETag,
    };
  } catch (err) {
    if (isNotFoundS3Error(err)) {
      throw new R2StorageError(`Object not found: ${key}`, 404);
    }
    throw err;
  }
}

export async function headObject(rawKey: string): Promise<HeadObjectResult> {
  const key = validateObjectKey(rawKey);
  const { client, config } = getR2Client();

  try {
    const res = await client.send(
      new HeadObjectCommand({
        Bucket: config.bucket,
        Key: key,
      })
    );
    return {
      exists: true,
      key,
      contentType: res.ContentType,
      contentLength: res.ContentLength,
      etag: res.ETag,
      lastModified: res.LastModified?.toISOString(),
    };
  } catch (err) {
    if (isNotFoundS3Error(err)) {
      return {
        exists: false,
        key,
      };
    }
    throw err;
  }
}

export async function deleteObject(rawKey: string): Promise<DeleteObjectResult> {
  const key = validateObjectKey(rawKey);
  const { client, config } = getR2Client();

  await client.send(
    new DeleteObjectCommand({
      Bucket: config.bucket,
      Key: key,
    })
  );

  return {
    deleted: true,
    key,
  };
}

export function getPublicAssetUrl(assetPath: string): string | null {
  if (typeof assetPath !== "string") return null;
  if (ASCII_CONTROL_CHAR_REGEX.test(assetPath)) return null;
  const trimmed = assetPath.trim().replace(/^\/+/, "");
  if (
    !trimmed ||
    ENCODED_TRAVERSAL_REGEX.test(trimmed) ||
    trimmed.includes("..") ||
    trimmed.includes("\\") ||
    trimmed.includes("?") ||
    trimmed.includes("#")
  ) {
    return null;
  }

  for (const privFolder of R2_PRIVATE_FOLDERS) {
    if (trimmed === privFolder || trimmed.startsWith(`${privFolder}/`)) {
      return null;
    }
  }

  const normalizedKey = trimmed.startsWith("assets/") ? trimmed : `assets/${trimmed}`;
  const publicUrl = normalizeR2Url(process.env.R2_PUBLIC_URL);
  if (!publicUrl) return null;

  return `${publicUrl}/${normalizedKey}`;
}
