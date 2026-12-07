import { apiFetch } from "@/services/api";

export type R2Folder = "dtr-pdfs" | "signing-workspace" | "signatures" | "p12" | "assets";

export const R2_ALLOWED_FOLDERS: readonly R2Folder[] = [
  "dtr-pdfs",
  "signing-workspace",
  "signatures",
  "p12",
  "assets",
] as const;

const PRIVATE_STATIC_PREFIXES = ["p12", "dtr-pdfs", "signing-workspace"] as const;
const STATIC_SIGNATURE_WHITELIST = new Set(["signatures/rene-jane-r-buena-signature.png"]);

export interface R2StorageStatus {
  success?: boolean;
  configured: boolean;
  provider: "cloudflare-r2";
  bucket: string | null;
  publicUrlConfigured: boolean;
  missingVars: string[];
}

export interface PresignUploadRequest {
  filename: string;
  contentType: string;
  folder?: R2Folder;
  sizeBytes?: number;
  entityId?: string;
}

export interface PresignUploadResponse {
  success?: boolean;
  uploadUrl: string;
  key: string;
  publicUrl: string | null;
  expiresIn: number;
  method: "PUT";
  headers: { "Content-Type": string };
}

export interface PresignDownloadResponse {
  success?: boolean;
  downloadUrl: string;
  key: string;
  expiresIn: number;
}

export interface UploadBlobToR2Options {
  folder?: R2Folder;
  filename?: string;
  contentType?: string;
  entityId?: string;
}

export interface R2UploadResult {
  key: string;
  publicUrl: string | null;
  sizeBytes: number;
  contentType: string;
  etag?: string | null;
}

export class R2StorageClientError extends Error {
  public readonly statusCode?: number;
  public readonly missingVars?: string[];

  constructor(message: string, statusCode?: number, missingVars?: string[]) {
    super(message);
    this.name = "R2StorageClientError";
    this.statusCode = statusCode;
    this.missingVars = missingVars;
  }
}

function readViteR2PublicUrl(): string | undefined {
  const metaEnv = (import.meta as any)?.env;
  if (metaEnv && typeof metaEnv.VITE_R2_PUBLIC_URL === "string") {
    return metaEnv.VITE_R2_PUBLIC_URL;
  }
  if (typeof process !== "undefined" && process?.env && typeof process.env.VITE_R2_PUBLIC_URL === "string") {
    return process.env.VITE_R2_PUBLIC_URL;
  }
  return undefined;
}

export function getPublicR2BaseUrl(overrideBaseUrl?: string): string | null {
  const rawBase = overrideBaseUrl !== undefined ? overrideBaseUrl : readViteR2PublicUrl();
  if (typeof rawBase !== "string") return null;
  const trimmed = rawBase.trim();
  if (!trimmed) return null;
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return null;
  if (trimmed.includes("?") || trimmed.includes("#")) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    if (parsed.search || parsed.hash) {
      return null;
    }
    const normalizedPath = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.origin}${normalizedPath}`;
  } catch {
    return null;
  }
}

export function resolveStaticAssetUrl(assetPath: string, overrideBaseUrl?: string): string {
  if (typeof assetPath !== "string") {
    throw new Error("Invalid static asset path: expected a non-empty string");
  }
  const trimmed = assetPath.trim();
  if (!trimmed) {
    throw new Error("Invalid static asset path: path cannot be empty");
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new Error(`Invalid static asset path (control characters): ${assetPath}`);
  }

  // Pass through external HTTP(S), data, and blob URLs cleanly
  if (/^https?:\/\//i.test(trimmed) || /^data:/i.test(trimmed) || /^blob:/i.test(trimmed)) {
    return trimmed;
  }

  if (
    /(%2e%2e|\.%2e|%2e\.|%2f|%5c)/i.test(trimmed) ||
    trimmed.includes("..") ||
    trimmed.includes("\\") ||
    trimmed.includes("?") ||
    trimmed.includes("#")
  ) {
    throw new Error(`Invalid static asset path: ${assetPath}`);
  }

  let rel = trimmed.replace(/^\/+/, "");
  if (!rel || rel.includes("//")) {
    throw new Error(`Invalid static asset path: ${assetPath}`);
  }

  if (rel === "public" || rel.startsWith("public/")) {
    rel = rel.slice("public".length).replace(/^\/+/, "");
  }
  if (!rel) {
    throw new Error(`Invalid static asset path: ${assetPath}`);
  }

  const relPath =
    rel === "assets" || rel.startsWith("assets/")
      ? rel.slice("assets".length).replace(/^\/+/, "")
      : rel;
  if (!relPath) {
    throw new Error(`Invalid static asset path: ${assetPath}`);
  }

  const firstSeg = relPath.split("/")[0];
  if (
    (PRIVATE_STATIC_PREFIXES as readonly string[]).includes(firstSeg) ||
    (firstSeg === "signatures" && !STATIC_SIGNATURE_WHITELIST.has(relPath))
  ) {
    throw new Error(`Private R2 folder cannot be resolved as a public static asset: ${assetPath}`);
  }

  const baseUrl = getPublicR2BaseUrl(overrideBaseUrl);
  if (!baseUrl) {
    return `/${relPath}`;
  }
  return `${baseUrl}/assets/${relPath}`;
}

export const getR2AssetUrl = resolveStaticAssetUrl;

export function isR2Key(val: unknown): val is string {
  if (typeof val !== "string") return false;
  if (!val || val !== val.trim() || val.length > 1024) return false;
  if (/[\x00-\x1f\x7f]/.test(val)) return false;
  if (
    val.startsWith("/") ||
    val.includes("\\") ||
    val.includes("?") ||
    val.includes("#") ||
    val.includes("//") ||
    val.includes("..")
  ) {
    return false;
  }
  const segments = val.split("/");
  if (segments.length < 2) return false;
  if (segments.some((s) => !s || s === "." || s === "..")) return false;
  return (R2_ALLOWED_FOLDERS as readonly string[]).includes(segments[0]);
}

export function isHttpOrBlobUrl(val: unknown): val is string {
  return typeof val === "string" && /^(https?:\/\/|blob:)/i.test(val.trim());
}

export function isDataUrl(val: unknown): val is string {
  return typeof val === "string" && /^data:/i.test(val.trim());
}

export function dataUrlToUint8Array(dataUrl: string): { bytes: Uint8Array; contentType: string } {
  if (typeof dataUrl !== "string") {
    throw new Error("Invalid data URL: expected string");
  }
  const trimmed = dataUrl.trim();
  const commaIdx = trimmed.indexOf(",");
  if (!/^data:/i.test(trimmed) || commaIdx === -1) {
    throw new Error("Invalid data URL format");
  }
  const meta = trimmed.slice(5, commaIdx);
  const payload = trimmed.slice(commaIdx + 1);
  const isBase64 = /;base64$/i.test(meta) || /;base64;/i.test(meta);
  if (!isBase64) {
    throw new Error("Unsupported non-base64 data URL");
  }
  const contentType = meta.replace(/;base64/gi, "").trim() || "application/octet-stream";
  const cleanB64 = payload.replace(/\s+/g, "");
  const binary = atob(cleanB64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return { bytes, contentType };
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const { bytes, contentType } = dataUrlToUint8Array(dataUrl);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type: contentType });
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function inferMimeFromFilename(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".docx")) {
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }
  if (lower.endsWith(".doc")) return "application/msword";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".p12") || lower.endsWith(".pfx")) return "application/x-pkcs12";
  if (lower.endsWith(".ttf")) return "font/ttf";
  if (lower.endsWith(".woff2")) return "font/woff2";
  if (lower.endsWith(".woff")) return "font/woff";
  if (lower.endsWith(".json")) return "application/json";
  return "application/octet-stream";
}

function defaultFilenameForMime(contentType: string, folder?: R2Folder): string {
  const ct = contentType.toLowerCase().split(";")[0].trim();
  if (ct === "application/pdf") return "document.pdf";
  if (ct === "image/png") return "signature.png";
  if (ct === "image/jpeg") return "signature.jpg";
  if (ct === "image/webp") return "signature.webp";
  if (ct === "application/x-pkcs12" || ct === "application/pkcs12" || folder === "p12") {
    return "certificate.p12";
  }
  if (ct === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    return "document.docx";
  }
  if (ct === "application/msword") return "document.doc";
  return folder === "signatures" ? "signature.png" : "document.pdf";
}

let cachedStatus: { value: R2StorageStatus; expiresAt: number } | null = null;

export function resetR2StatusCache(): void {
  cachedStatus = null;
}

export async function getR2StorageStatus(options?: {
  forceRefresh?: boolean;
  cacheTtlMs?: number;
}): Promise<R2StorageStatus> {
  const ttlMs = options?.cacheTtlMs ?? 30_000;
  if (!options?.forceRefresh && cachedStatus && Date.now() < cachedStatus.expiresAt) {
    return cachedStatus.value;
  }

  try {
    const res = await apiFetch("/api/storage/status");
    if (!res.ok) {
      return {
        configured: false,
        provider: "cloudflare-r2",
        bucket: null,
        publicUrlConfigured: false,
        missingVars: [],
      };
    }
    const data = await res.json();
    const status: R2StorageStatus = {
      success: Boolean(data?.success ?? true),
      configured: Boolean(data?.configured),
      provider: "cloudflare-r2",
      bucket: data?.bucket ?? null,
      publicUrlConfigured: Boolean(data?.publicUrlConfigured),
      missingVars: Array.isArray(data?.missingVars) ? data.missingVars : [],
    };
    cachedStatus = {
      value: status,
      expiresAt: Date.now() + ttlMs,
    };
    return status;
  } catch {
    return {
      configured: false,
      provider: "cloudflare-r2",
      bucket: null,
      publicUrlConfigured: false,
      missingVars: [],
    };
  }
}

async function parseR2ApiError(res: Response, fallbackMsg: string): Promise<R2StorageClientError> {
  try {
    const body = await res.json();
    const msg = body?.error || body?.message || `${fallbackMsg} (HTTP ${res.status})`;
    const missingVars = Array.isArray(body?.missingVars) ? body.missingVars : undefined;
    return new R2StorageClientError(msg, res.status, missingVars);
  } catch {
    return new R2StorageClientError(`${fallbackMsg} (HTTP ${res.status})`, res.status);
  }
}

export async function requestPresignedUpload(
  input: PresignUploadRequest
): Promise<PresignUploadResponse> {
  const res = await apiFetch("/api/storage/presign-upload", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw await parseR2ApiError(res, "Failed to request presigned R2 upload URL");
  }
  const data = await res.json();
  if (!data?.uploadUrl || !data?.key) {
    throw new R2StorageClientError("Invalid presign-upload response from server", res.status);
  }
  return data as PresignUploadResponse;
}

export async function uploadBlobToR2(
  blobOrFile: Blob | File | Uint8Array | ArrayBuffer,
  options?: UploadBlobToR2Options
): Promise<R2UploadResult> {
  const folder: R2Folder = options?.folder ?? "dtr-pdfs";
  const rawName =
    options?.filename ||
    (typeof File !== "undefined" && blobOrFile instanceof File ? blobOrFile.name : "") ||
    "";
  const rawType =
    options?.contentType ||
    (typeof Blob !== "undefined" && blobOrFile instanceof Blob ? blobOrFile.type : "") ||
    "";

  const contentType =
    rawType ||
    (rawName ? inferMimeFromFilename(rawName) : "") ||
    (folder === "signatures" ? "image/png" : folder === "p12" ? "application/x-pkcs12" : "application/pdf");

  const filename = rawName || defaultFilenameForMime(contentType, folder);

  let bodyBlob: Blob;
  if (typeof Blob !== "undefined" && blobOrFile instanceof Blob) {
    bodyBlob = blobOrFile.type === contentType ? blobOrFile : blobOrFile.slice(0, blobOrFile.size, contentType);
  } else if (blobOrFile instanceof Uint8Array) {
    const copy = new Uint8Array(blobOrFile.byteLength);
    copy.set(blobOrFile);
    bodyBlob = new Blob([copy.buffer], { type: contentType });
  } else if (blobOrFile instanceof ArrayBuffer) {
    const copy = new Uint8Array(blobOrFile.byteLength);
    copy.set(new Uint8Array(blobOrFile));
    bodyBlob = new Blob([copy.buffer], { type: contentType });
  } else {
    throw new R2StorageClientError("Unsupported upload payload type", 400);
  }

  const sizeBytes = bodyBlob.size;
  if (sizeBytes <= 0) {
    throw new R2StorageClientError("Cannot upload an empty file to R2", 400);
  }

  const presign = await requestPresignedUpload({
    folder,
    filename,
    contentType,
    sizeBytes,
    ...(options?.entityId ? { entityId: options.entityId } : {}),
  });

  const putContentType = presign.headers?.["Content-Type"] || contentType;
  const putRes = await fetch(presign.uploadUrl, {
    method: presign.method || "PUT",
    headers: {
      "Content-Type": putContentType,
    },
    body: bodyBlob,
  });

  if (!putRes.ok) {
    let errText = "";
    try {
      errText = await putRes.text();
    } catch {
      errText = "";
    }
    throw new R2StorageClientError(
      `Direct R2 upload failed (HTTP ${putRes.status})${errText ? `: ${errText.slice(0, 200)}` : ""}`,
      putRes.status
    );
  }

  return {
    key: presign.key,
    publicUrl: presign.publicUrl ?? null,
    sizeBytes,
    contentType: putContentType,
    etag: putRes.headers?.get?.("etag") ?? null,
  };
}

export const uploadFileToR2 = uploadBlobToR2;

export async function uploadDataUrlToR2(
  dataUrl: string,
  options?: UploadBlobToR2Options & { filename?: string }
): Promise<R2UploadResult> {
  const blob = dataUrlToBlob(dataUrl);
  return uploadBlobToR2(blob, {
    ...options,
    contentType: options?.contentType || blob.type || undefined,
  });
}

export async function requestPresignedDownload(
  key: string,
  downloadFilename?: string
): Promise<PresignDownloadResponse> {
  if (!isR2Key(key)) {
    throw new R2StorageClientError(`Invalid R2 object key: ${key}`, 400);
  }
  if (key.startsWith("p12/")) {
    throw new R2StorageClientError("Private .p12 keystores cannot be downloaded to the browser", 403);
  }

  const res = await apiFetch("/api/storage/presign-download", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      key,
      ...(downloadFilename ? { downloadFilename } : {}),
    }),
  });
  if (!res.ok) {
    throw await parseR2ApiError(res, "Failed to request presigned R2 download URL");
  }
  const data = await res.json();
  if (!data?.downloadUrl || !data?.key) {
    throw new R2StorageClientError("Invalid presign-download response from server", res.status);
  }
  return data as PresignDownloadResponse;
}

export const presignR2Download = requestPresignedDownload;

async function fetchBinaryResponse(targetUrl: string): Promise<Response> {
  const res = await fetch(targetUrl);
  return res;
}

function assertNotHtmlResponse(res: Response, sourceDesc: string): void {
  const ct = (res.headers?.get?.("content-type") || "").toLowerCase();
  if (ct.includes("text/html")) {
    throw new R2StorageClientError(
      `Unexpected HTML response when fetching binary asset from ${sourceDesc}`,
      502
    );
  }
}

function isDataUrlString(val: string): boolean {
  return isDataUrl(val);
}

function isR2KeyString(val: string): boolean {
  return isR2Key(val);
}

function isHttpOrBlobUrlString(val: string): boolean {
  return isHttpOrBlobUrl(val);
}

export async function fetchBytesFromUrlOrDataUrl(urlOrDataUrl: string): Promise<Uint8Array> {
  if (typeof urlOrDataUrl !== "string" || !urlOrDataUrl.trim()) {
    throw new R2StorageClientError("Empty asset URL or data URL", 400);
  }
  const trimmed = urlOrDataUrl.trim();
  if (isDataUrlString(trimmed)) {
    return dataUrlToUint8Array(trimmed).bytes;
  }

  let fetchUrl = trimmed;
  if (isR2KeyString(trimmed)) {
    const presigned = await requestPresignedDownload(trimmed);
    fetchUrl = presigned.downloadUrl;
  } else if (!isHttpOrBlobUrlString(trimmed)) {
    fetchUrl = resolveStaticAssetUrl(trimmed);
  }

  const res = await fetchBinaryResponse(fetchUrl);
  if (!res.ok) {
    throw new R2StorageClientError(`Failed to fetch binary object (HTTP ${res.status})`, res.status);
  }
  assertNotHtmlResponse(res, fetchUrl);
  return new Uint8Array(await res.arrayBuffer());
}

export async function fetchArrayBufferFromR2(keyOrUrl: string): Promise<ArrayBuffer> {
  const bytes = await fetchBytesFromUrlOrDataUrl(keyOrUrl);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export async function fetchR2PdfBytes(
  url?: string | null,
  r2Key?: string | null
): Promise<Uint8Array> {
  const trimmedUrl = typeof url === "string" ? url.trim() : "";
  const trimmedKey = typeof r2Key === "string" ? r2Key.trim() : "";

  if (!trimmedUrl && !trimmedKey) {
    throw new R2StorageClientError("No PDF URL or R2 key available", 400);
  }

  if (trimmedUrl && isDataUrlString(trimmedUrl)) {
    return dataUrlToUint8Array(trimmedUrl).bytes;
  }

  if (trimmedUrl && isR2KeyString(trimmedUrl) && !trimmedKey) {
    return fetchR2PdfBytes(undefined, trimmedUrl);
  }

  if (trimmedUrl) {
    const targetUrl = isHttpOrBlobUrlString(trimmedUrl)
      ? trimmedUrl
      : resolveStaticAssetUrl(trimmedUrl);

    const res = await fetchBinaryResponse(targetUrl);
    if (res.ok) {
      assertNotHtmlResponse(res, targetUrl);
      return new Uint8Array(await res.arrayBuffer());
    }

    // Auto-refresh once on expired presigned R2 GET URL (403 / 401) when r2Key is known
    if ((res.status === 403 || res.status === 401) && trimmedKey && isR2KeyString(trimmedKey)) {
      const refreshed = await requestPresignedDownload(trimmedKey);
      const retryRes = await fetchBinaryResponse(refreshed.downloadUrl);
      if (!retryRes.ok) {
        throw new R2StorageClientError(
          `Failed to fetch refreshed R2 PDF (HTTP ${retryRes.status})`,
          retryRes.status
        );
      }
      assertNotHtmlResponse(retryRes, refreshed.downloadUrl);
      return new Uint8Array(await retryRes.arrayBuffer());
    }

    throw new R2StorageClientError(`Failed to fetch PDF (HTTP ${res.status})`, res.status);
  }

  // No url provided, resolve via r2Key
  const presigned = await requestPresignedDownload(trimmedKey);
  const res = await fetchBinaryResponse(presigned.downloadUrl);
  if (!res.ok) {
    throw new R2StorageClientError(`Failed to fetch R2 PDF (HTTP ${res.status})`, res.status);
  }
  assertNotHtmlResponse(res, presigned.downloadUrl);
  return new Uint8Array(await res.arrayBuffer());
}

export async function resolveImageToDataUrl(urlOrDataUrl?: string | null): Promise<string | undefined> {
  if (!urlOrDataUrl || typeof urlOrDataUrl !== "string") return undefined;
  const trimmed = urlOrDataUrl.trim();
  if (!trimmed) return undefined;
  if (isDataUrlString(trimmed)) return trimmed;

  let fetchUrl = trimmed;
  if (isR2KeyString(trimmed)) {
    const presigned = await requestPresignedDownload(trimmed);
    fetchUrl = presigned.downloadUrl;
  } else if (!isHttpOrBlobUrlString(trimmed)) {
    fetchUrl = resolveStaticAssetUrl(trimmed);
  }

  const res = await fetchBinaryResponse(fetchUrl);
  if (!res.ok) {
    throw new R2StorageClientError(`Failed to fetch image (HTTP ${res.status})`, res.status);
  }
  assertNotHtmlResponse(res, fetchUrl);
  const rawCt = (res.headers?.get?.("content-type") || "").split(";")[0].trim();
  const mime = rawCt && rawCt.startsWith("image/") ? rawCt : "image/png";
  const bytes = new Uint8Array(await res.arrayBuffer());
  return `data:${mime};base64,${uint8ArrayToBase64(bytes)}`;
}

export async function deleteR2Object(key: string): Promise<boolean> {
  if (!isR2Key(key)) {
    throw new R2StorageClientError(`Invalid R2 object key: ${key}`, 400);
  }
  if (key.startsWith("p12/")) {
    throw new R2StorageClientError("Private .p12 keystores cannot be deleted from this endpoint", 403);
  }
  const res = await apiFetch(`/api/storage/object?key=${encodeURIComponent(key)}`, {
    method: "DELETE",
  });
  if (!res.ok) return false;
  try {
    const data = await res.json();
    return Boolean(data?.success ?? true);
  } catch {
    return true;
  }
}
