import { Router, Request, Response } from "express";
import { db } from "../db.js";
import {
  buildObjectKey,
  createPresignedDownloadUrl,
  deleteObject,
  getR2ConfigStatus,
  isR2Configured,
  normalizeR2Url,
  putObjectBuffer,
  requireR2Config,
  R2StorageError,
  validateObjectKey,
} from "../services/r2Storage.js";

export const dtrStorageRouter = Router();

// Realtime SSE connected clients across all browser tabs and profiles
const realtimeClients = new Set<Response>();

export const DTR_STORAGE_LEAN_FIELDS = `
  id, user_id, employee_name, employee_id, position, employment_status,
  module, province, section_division, period_text, month, year, scope,
  regular_hours, saturday_hours, supervisor_name, supervisor_title,
  total_days_rendered, total_hours_rendered, undertime_hours, undertime_minutes, late_minutes,
  status, submitted_date, pdf_filename, pdf_filesize,
  pdf_r2_key, pdf_r2_url,
  has_p12, signature_image, signature_r2_key, signer_name,
  employee_signature_image, employee_signature_r2_key, employee_has_p12, employee_signer_name,
  supervisor_signature_image, supervisor_signature_r2_key, supervisor_has_p12,
  storage_provider,
  rows_json, doc_type, remarks, created_at, updated_at
`;

export function broadcastDtrRealtimeEvent(event: {
  type: "INSERT" | "UPDATE" | "DELETE";
  record?: any;
  id?: string;
}) {
  let eventToSend = event;
  if (event.record && (event.record.pdfDataUrl || event.record.pdf_data)) {
    const { pdfDataUrl, pdf_data, ...leanRecord } = event.record;
    eventToSend = { ...event, record: leanRecord };
  }
  const payload = `data: ${JSON.stringify(eventToSend)}\n\n`;
  for (const client of realtimeClients) {
    try {
      client.write(payload);
    } catch {
      realtimeClients.delete(client);
    }
  }
}

function handleDtrRouteError(res: Response, error: unknown, fallbackMessage: string): Response {
  if (error instanceof R2StorageError) {
    return res.status(error.statusCode).json({
      success: false,
      error: error.message,
      ...(error.missingVars ? { missingVars: error.missingVars } : {}),
    });
  }
  console.error(fallbackMessage, error);
  return res.status(500).json({
    success: false,
    error: (error as any)?.message || fallbackMessage,
  });
}

function parseIncomingR2Key(rawKey: unknown, fieldLabel: string): string | null | undefined {
  if (rawKey === undefined) return undefined;
  if (rawKey === null || (typeof rawKey === "string" && rawKey.trim() === "")) return null;
  const key = validateObjectKey(rawKey);
  if (key.startsWith("p12/")) {
    throw new R2StorageError(`Forbidden private p12/ key in ${fieldLabel}.`, 403);
  }
  return key;
}

function parseOptionalR2Url(rawUrl: unknown, fieldLabel: string): string | null | undefined {
  if (rawUrl === undefined) return undefined;
  if (rawUrl === null || (typeof rawUrl === "string" && rawUrl.trim() === "")) return null;
  if (typeof rawUrl !== "string") {
    throw new R2StorageError(`Invalid ${fieldLabel}: must be a string URL.`, 400);
  }
  const normalized = normalizeR2Url(rawUrl);
  if (!normalized) {
    throw new R2StorageError(`Invalid ${fieldLabel}: must be a valid http(s) URL.`, 400);
  }
  return normalized;
}

function parseStorageProvider(raw: unknown): "r2" | "turso" | undefined {
  if (raw === undefined || raw === null || String(raw).trim() === "") return undefined;
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === "cloudflare-r2" || normalized === "r2") return "r2";
  if (normalized === "turso") return "turso";
  throw new R2StorageError(
    `Invalid storageProvider "${raw}". Allowed: r2, cloudflare-r2, turso.`,
    400
  );
}

function parseDataUrlOrBase64(
  rawValue: unknown,
  kind: "pdf" | "image"
): { buffer: Buffer; contentType: string; extension: string } | null {
  if (typeof rawValue !== "string") return null;
  const trimmed = rawValue.trim();
  if (!trimmed || /^(https?:|blob:)/i.test(trimmed)) return null;
  if (/^(dtr-pdfs|signing-workspace|signatures|p12|assets)\//i.test(trimmed)) return null;

  const dataUrlMatch = trimmed.match(/^data:([^;,]+)(?:;[^,]*)?;base64,([A-Za-z0-9+/=\s]+)$/i);
  if (dataUrlMatch) {
    let mime = dataUrlMatch[1].trim().toLowerCase();
    if (mime === "image/jpg") mime = "image/jpeg";
    if (mime === "application/octet-stream") {
      mime = kind === "pdf" ? "application/pdf" : "image/png";
    }
    const cleanB64 = dataUrlMatch[2].replace(/\s+/g, "");
    const buffer = Buffer.from(cleanB64, "base64");
    if (buffer.length === 0) {
      throw new R2StorageError(`Invalid empty base64 ${kind} payload.`, 400);
    }
    const extMap: Record<string, string> = {
      "application/pdf": "pdf",
      "image/png": "png",
      "image/jpeg": "jpg",
      "image/webp": "webp",
    };
    return {
      buffer,
      contentType: mime,
      extension: extMap[mime] || "bin",
    };
  }

  if (trimmed.startsWith("data:")) {
    throw new R2StorageError(`Unsupported ${kind} data URL encoding; base64 is required.`, 400);
  }

  const compact = trimmed.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/=]+$/.test(compact)) {
    throw new R2StorageError(`Invalid ${kind} base64 payload.`, 400);
  }
  const buffer = Buffer.from(compact, "base64");
  if (buffer.length === 0) {
    throw new R2StorageError(`Invalid empty base64 ${kind} payload.`, 400);
  }

  if (kind === "pdf") {
    return { buffer, contentType: "application/pdf", extension: "pdf" };
  }

  if (buffer.length >= 4 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { buffer, contentType: "image/png", extension: "png" };
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { buffer, contentType: "image/jpeg", extension: "jpg" };
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { buffer, contentType: "image/webp", extension: "webp" };
  }

  throw new R2StorageError("Unsupported raw base64 signature image format.", 400);
}

function formatBytesReadable(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function parseReadableFileSizeToBytes(raw?: string | null): number {
  if (!raw) return 0;
  const match = String(raw).trim().match(/^([\d.,]+)\s*(B|KB|MB|GB)$/i);
  if (!match) return 0;
  const num = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(num) || num <= 0) return 0;
  const unit = match[2].toUpperCase();
  const mult =
    unit === "GB" ? 1024 * 1024 * 1024 :
    unit === "MB" ? 1024 * 1024 :
    unit === "KB" ? 1024 : 1;
  return Math.round(num * mult);
}

async function safePresignUrl(key?: string | null): Promise<string | undefined> {
  if (!key || key.startsWith("p12/") || !isR2Configured()) return undefined;
  try {
    const res = await createPresignedDownloadUrl({ key });
    return res.downloadUrl;
  } catch (err) {
    console.warn(`[dtrStorage] Failed generating presigned URL for "${key}":`, err);
    return undefined;
  }
}

interface ResolvedDtrWriteFields {
  pdfR2Key: string | null | undefined;
  pdfR2Url: string | null | undefined;
  pdfData: string | null | undefined;
  pdfFileSizeOverride?: string;
  signatureR2Key: string | null | undefined;
  signatureImage: string | null | undefined;
  employeeSignatureR2Key: string | null | undefined;
  employeeSignatureImage: string | null | undefined;
  supervisorSignatureR2Key: string | null | undefined;
  supervisorSignatureImage: string | null | undefined;
  storageProvider: "r2" | "turso" | undefined;
}

async function resolveDtrR2WriteFields(params: {
  recordId: string;
  fileName: string;
  isSigningWorkspace: boolean;
  body: any;
  mode: "upsert" | "patch";
}): Promise<ResolvedDtrWriteFields> {
  const { body, mode, recordId, fileName, isSigningWorkspace } = params;

  let pdfR2Key = parseIncomingR2Key(body.pdfR2Key ?? body.pdf_r2_key, "pdfR2Key");
  let pdfR2Url = parseOptionalR2Url(body.pdfR2Url ?? body.pdf_r2_url, "pdfR2Url");
  let signatureR2Key = parseIncomingR2Key(body.signatureR2Key ?? body.signature_r2_key, "signatureR2Key");
  let employeeSignatureR2Key = parseIncomingR2Key(
    body.employeeSignatureR2Key ?? body.employee_signature_r2_key,
    "employeeSignatureR2Key"
  );
  let supervisorSignatureR2Key = parseIncomingR2Key(
    body.supervisorSignatureR2Key ?? body.supervisor_signature_r2_key,
    "supervisorSignatureR2Key"
  );
  const explicitProvider = parseStorageProvider(body.storageProvider ?? body.storage_provider);

  const rawPdfInput = body.pdfDataUrl ?? body.pdf_data;
  const parsedPdf = !pdfR2Key ? parseDataUrlOrBase64(rawPdfInput, "pdf") : null;
  if (typeof rawPdfInput === "string" && rawPdfInput.trim().length > 0 && !pdfR2Key && !parsedPdf && !/^(https?:|blob:|dtr-pdfs\/|signing-workspace\/|signatures\/|p12\/|assets\/)/i.test(rawPdfInput.trim())) {
    throw new R2StorageError("Invalid pdfDataUrl payload.", 400);
  }

  const rawSig = body.signatureImage ?? body.signature_image;
  const parsedSig = !signatureR2Key ? parseDataUrlOrBase64(rawSig, "image") : null;
  const rawEmpSig = body.employeeSignatureImage ?? body.employee_signature_image;
  const parsedEmpSig = !employeeSignatureR2Key ? parseDataUrlOrBase64(rawEmpSig, "image") : null;
  const rawSupSig = body.supervisorSignatureImage ?? body.supervisor_signature_image;
  const parsedSupSig = !supervisorSignatureR2Key ? parseDataUrlOrBase64(rawSupSig, "image") : null;

  const needsR2 = Boolean(
    pdfR2Key ||
      signatureR2Key ||
      employeeSignatureR2Key ||
      supervisorSignatureR2Key ||
      explicitProvider === "r2" ||
      parsedPdf ||
      parsedSig ||
      parsedEmpSig ||
      parsedSupSig
  );

  if (needsR2) {
    requireR2Config();
  }

  let pdfFileSizeOverride: string | undefined;

  if (parsedPdf) {
    const folder = isSigningWorkspace ? "signing-workspace" : "dtr-pdfs";
    const key = buildObjectKey(folder, fileName || `${recordId}.pdf`, recordId);
    const putRes = await putObjectBuffer({
      key,
      body: parsedPdf.buffer,
      contentType: parsedPdf.contentType,
    });
    pdfR2Key = putRes.key;
    pdfR2Url = putRes.publicUrl;
    pdfFileSizeOverride = formatBytesReadable(putRes.sizeBytes);
  }

  if (parsedSig) {
    const key = buildObjectKey("signatures", `${recordId}-sig.${parsedSig.extension}`, recordId);
    const putRes = await putObjectBuffer({
      key,
      body: parsedSig.buffer,
      contentType: parsedSig.contentType,
    });
    signatureR2Key = putRes.key;
  }

  if (!employeeSignatureR2Key) {
    if (
      parsedEmpSig &&
      typeof rawEmpSig === "string" &&
      typeof rawSig === "string" &&
      rawEmpSig.trim() === rawSig.trim() &&
      signatureR2Key
    ) {
      employeeSignatureR2Key = signatureR2Key;
    } else if (parsedEmpSig) {
      const key = buildObjectKey("signatures", `${recordId}-emp-sig.${parsedEmpSig.extension}`, recordId);
      const putRes = await putObjectBuffer({
        key,
        body: parsedEmpSig.buffer,
        contentType: parsedEmpSig.contentType,
      });
      employeeSignatureR2Key = putRes.key;
    } else if (mode === "upsert" && rawEmpSig === undefined && signatureR2Key) {
      employeeSignatureR2Key = signatureR2Key;
    }
  }

  if (parsedSupSig) {
    const key = buildObjectKey("signatures", `${recordId}-sup-sig.${parsedSupSig.extension}`, recordId);
    const putRes = await putObjectBuffer({
      key,
      body: parsedSupSig.buffer,
      contentType: parsedSupSig.contentType,
    });
    supervisorSignatureR2Key = putRes.key;
  }

  const pdfData = pdfR2Key ? null : mode === "upsert" ? null : undefined;
  const signatureImage =
    signatureR2Key || (typeof rawSig === "string" && /^(https?:|blob:)/i.test(rawSig.trim()))
      ? signatureR2Key
        ? null
        : undefined
      : mode === "upsert"
        ? null
        : undefined;
  const employeeSignatureImage =
    employeeSignatureR2Key || (typeof rawEmpSig === "string" && /^(https?:|blob:)/i.test(rawEmpSig.trim()))
      ? employeeSignatureR2Key
        ? null
        : undefined
      : mode === "upsert"
        ? null
        : undefined;
  const supervisorSignatureImage =
    supervisorSignatureR2Key || (typeof rawSupSig === "string" && /^(https?:|blob:)/i.test(rawSupSig.trim()))
      ? supervisorSignatureR2Key
        ? null
        : undefined
      : mode === "upsert"
        ? null
        : undefined;

  const hasAnyR2 = Boolean(
    pdfR2Key || signatureR2Key || employeeSignatureR2Key || supervisorSignatureR2Key || explicitProvider === "r2"
  );
  const storageProvider: "r2" | "turso" | undefined = hasAnyR2
    ? "r2"
    : mode === "upsert"
      ? explicitProvider || "turso"
      : explicitProvider;

  return {
    pdfR2Key,
    pdfR2Url,
    pdfData,
    pdfFileSizeOverride,
    signatureR2Key,
    signatureImage,
    employeeSignatureR2Key,
    employeeSignatureImage,
    supervisorSignatureR2Key,
    supervisorSignatureImage,
    storageProvider,
  };
}

async function cleanupUnusedDtrR2Keys(
  candidateKeys: Iterable<string | null | undefined>
): Promise<{ deleted: string[]; retained: string[] }> {
  const uniqueKeys = new Set<string>();
  for (const raw of candidateKeys) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      const validated = validateObjectKey(trimmed);
      if (!validated.startsWith("p12/")) {
        uniqueKeys.add(validated);
      }
    } catch {
      // Ignore invalid legacy key strings during cleanup
    }
  }

  const validKeys = Array.from(uniqueKeys);
  if (validKeys.length === 0 || !isR2Configured()) {
    return { deleted: [], retained: validKeys };
  }

  const deleted: string[] = [];
  const retained: string[] = [];

  for (const key of validKeys) {
    try {
      const [dtrRef, swRef, genRef] = await Promise.all([
        db.execute({
          sql: `SELECT 1 FROM dtr_storage
                WHERE pdf_r2_key = ?
                   OR signature_r2_key = ?
                   OR employee_signature_r2_key = ?
                   OR supervisor_signature_r2_key = ?
                LIMIT 1`,
          args: [key, key, key, key],
        }),
        db.execute({
          sql: `SELECT 1 FROM signing_workspace_documents
                WHERE pdf_r2_key = ?
                   OR signature_r2_key = ?
                LIMIT 1`,
          args: [key, key],
        }),
        db.execute({
          sql: `SELECT 1 FROM dtr_generator WHERE signature_r2_key = ? OR p12_r2_key = ? LIMIT 1`,
          args: [key, key],
        }),
      ]);

      const stillReferenced =
        dtrRef.rows.length > 0 || swRef.rows.length > 0 || genRef.rows.length > 0;
      if (stillReferenced) {
        retained.push(key);
        continue;
      }

      await deleteObject(key);
      deleted.push(key);
    } catch (err) {
      console.warn(`[dtrStorage] Failed deleting unused R2 object "${key}":`, err);
      retained.push(key);
    }
  }

  return { deleted, retained };
}

// GET /api/dtr-storage/events - Realtime SSE stream for instant multi-tab & multi-client sync
dtrStorageRouter.get("/events", (req: Request, res: Response) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  realtimeClients.add(res);

  // Initial connection handshake
  res.write(`data: ${JSON.stringify({ type: "CONNECTED", timestamp: new Date().toISOString() })}\n\n`);

  // Periodic heartbeat to prevent timeout
  const heartbeat = setInterval(() => {
    try {
      res.write(": heartbeat\n\n");
    } catch {
      clearInterval(heartbeat);
      realtimeClients.delete(res);
    }
  }, 15000);

  req.on("close", () => {
    clearInterval(heartbeat);
    realtimeClients.delete(res);
  });
});

async function formatDtrStorageRow(row: any, options?: { includePdf?: boolean }) {
  const includePdf = options?.includePdf === true;
  let parsedRows: any[] = [];
  try {
    if (row.rows_json) {
      parsedRows = JSON.parse(row.rows_json);
    }
  } catch {}

  const pdfR2Key = row.pdf_r2_key ? String(row.pdf_r2_key) : undefined;
  const pdfR2Url = row.pdf_r2_url ? String(row.pdf_r2_url) : undefined;
  const signatureR2Key = row.signature_r2_key ? String(row.signature_r2_key) : undefined;
  const employeeSignatureR2Key = row.employee_signature_r2_key ? String(row.employee_signature_r2_key) : undefined;
  const supervisorSignatureR2Key = row.supervisor_signature_r2_key ? String(row.supervisor_signature_r2_key) : undefined;

  const hasAnyR2Key = Boolean(
    pdfR2Key || signatureR2Key || employeeSignatureR2Key || supervisorSignatureR2Key
  );
  const rawProvider = row.storage_provider ? String(row.storage_provider).trim().toLowerCase() : "";
  const isR2Row = rawProvider === "r2" || rawProvider === "cloudflare-r2" || hasAnyR2Key;
  const storageProvider: "r2" | "turso" = isR2Row ? "r2" : "turso";

  const [presignedPdfUrl, rawSigUrl, employeeSignatureUrl, supervisorSignatureUrl] = await Promise.all([
    safePresignUrl(pdfR2Key),
    safePresignUrl(signatureR2Key),
    safePresignUrl(employeeSignatureR2Key),
    safePresignUrl(supervisorSignatureR2Key),
  ]);

  const pdfUrl = pdfR2Key ? (presignedPdfUrl ?? pdfR2Url) : undefined;
  const signatureUrl = rawSigUrl ?? employeeSignatureUrl;

  return {
    id: row.id,
    userId: row.user_id || "",
    employeeName: row.employee_name || "",
    employeeId: row.employee_id || "",
    position: row.position || "",
    employmentStatus: row.employment_status || "Regular",
    module: row.module || "PROVINCIAL",
    province: row.province || undefined,
    sectionDivision: row.section_division || "",
    periodText: row.period_text || "",
    month: Number(row.month) || 0,
    year: Number(row.year) || 2026,
    scope: row.scope || "full",
    regularHours: row.regular_hours || "",
    saturdayHours: row.saturday_hours || "",
    supervisorName: row.supervisor_name || "",
    supervisorTitle: row.supervisor_title || "",
    signerName: row.signer_name || undefined,
    employeeSignatureImage: employeeSignatureR2Key ? undefined : (row.employee_signature_image || undefined),
    employeeSignatureR2Key,
    employeeSignatureUrl,
    employeeHasP12: Boolean(row.employee_has_p12),
    employeeSignerName: row.employee_signer_name || undefined,
    supervisorSignatureImage: supervisorSignatureR2Key ? undefined : (row.supervisor_signature_image || undefined),
    supervisorSignatureR2Key,
    supervisorSignatureUrl,
    supervisorHasP12: Boolean(row.supervisor_has_p12),
    totalDaysRendered: Number(row.total_days_rendered) || 0,
    totalHoursRendered: Number(row.total_hours_rendered) || 0,
    undertimeHours: Number(row.undertime_hours) || 0,
    undertimeMinutes: Number(row.undertime_minutes) || 0,
    lateMinutes: Number(row.late_minutes) || 0,
    status: row.status || "Submitted",
    submittedDate: row.submitted_date || "",
    pdfFileName: (() => {
      let resolved = row.pdf_filename || "";
      if (!resolved && row.remarks && typeof row.remarks === "string" && (row.remarks.startsWith("{") || row.remarks.startsWith("["))) {
        try {
          const rObj = JSON.parse(row.remarks);
          if (rObj && (rObj.originalFileName || rObj.fileName)) {
            resolved = String(rObj.originalFileName || rObj.fileName).trim();
          }
        } catch {}
      }
      return resolved;
    })(),
    pdfFileSize: row.pdf_filesize || "",
    pdfR2Key,
    pdfR2Url,
    pdfUrl,
    pdfDataUrl: includePdf && !isR2Row && !pdfR2Key ? (row.pdf_data || undefined) : undefined,
    hasP12: Boolean(row.has_p12 || row.employee_has_p12),
    signatureImage: (signatureR2Key || employeeSignatureR2Key) ? undefined : (row.signature_image || row.employee_signature_image || undefined),
    signatureR2Key,
    signatureUrl,
    storageProvider,
    rows: parsedRows,
    docType: row.doc_type || (row.pdf_filename?.toUpperCase().startsWith("AR_") ? "AR" : "DTR"),
    remarks: row.remarks || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// GET /api/dtr-storage - List stored DTR records
dtrStorageRouter.get("/", async (req: Request, res: Response) => {
  try {
    const { module, province, user_id, status, search } = req.query;
    const includePdf = req.query.include_pdf === "true";
    const pdfField = includePdf
      ? "CASE WHEN LOWER(COALESCE(storage_provider, '')) IN ('r2', 'cloudflare-r2') OR (pdf_r2_key IS NOT NULL AND pdf_r2_key != '') THEN NULL ELSE pdf_data END AS pdf_data,"
      : "";
    let sql = `SELECT ${pdfField} ${DTR_STORAGE_LEAN_FIELDS} FROM dtr_storage`;
    const args: any[] = [];
    const conditions: string[] = [];

    if (module) {
      conditions.push("module = ?");
      args.push(String(module).toUpperCase());
    }

    if (province && province !== "ALL") {
      if (String(province).toLowerCase().includes("regional")) {
        conditions.push("(province LIKE '%Regional%' OR province LIKE '%RO%' OR province = 'Regional Off' OR province = 'Regional Office')");
      } else {
        conditions.push("LOWER(province) = LOWER(?)");
        args.push(String(province).trim());
      }
    }

    if (user_id) {
      conditions.push("user_id = ?");
      args.push(String(user_id));
    }

    if (status && status !== "All") {
      conditions.push("status = ?");
      args.push(String(status));
    }

    if (search) {
      const q = `%${String(search).trim()}%`;
      conditions.push("(employee_name LIKE ? OR employee_id LIKE ? OR position LIKE ? OR period_text LIKE ? OR pdf_filename LIKE ?)");
      args.push(q, q, q, q, q);
    }

    if (conditions.length > 0) {
      sql += " WHERE " + conditions.join(" AND ");
    }

    sql += " ORDER BY COALESCE(submitted_date, created_at) DESC, created_at DESC, id DESC";

    const result = await db.execute({ sql, args });
    const records = await Promise.all(
      result.rows.map((row) => formatDtrStorageRow(row, { includePdf }))
    );
    return res.json({ success: true, records });
  } catch (error: any) {
    console.error("Error fetching dtr_storage records:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// GET /api/dtr-storage/database-capacity - Live storage metrics, page usage, and capacity quota
dtrStorageRouter.get("/database-capacity", async (_req: Request, res: Response) => {
  try {
    const pcRes = await db.execute("PRAGMA page_count;");
    const psRes = await db.execute("PRAGMA page_size;");
    const flRes = await db.execute("PRAGMA freelist_count;");

    const pageCount = Number(pcRes.rows[0]?.page_count) || 0;
    const pageSize = Number(psRes.rows[0]?.page_size) || 4096;
    const freelistCount = Number(flRes.rows[0]?.freelist_count) || 0;

    const allocatedBytes = pageCount * pageSize;
    const freelistBytes = freelistCount * pageSize;
    const activeDataBytes = Math.max(0, (pageCount - freelistCount) * pageSize);

    // Turso Starter Allowance is 9.0 GB (9,663,676,416 bytes)
    const maxStorageGb = Number(process.env.TURSO_MAX_STORAGE_GB) || 9.0;
    const maxStorageBytes = maxStorageGb * 1024 * 1024 * 1024;
    const remainingBytes = Math.max(0, maxStorageBytes - allocatedBytes);
    const usagePercent = Number(((allocatedBytes / maxStorageBytes) * 100).toFixed(2));

    let dtrStorageRecordCount = 0;
    let dtrStoragePdfBytes = 0;
    let dtrStorageR2RecordCount = 0;
    let dtrStorageTursoRecordCount = 0;
    let r2PdfObjectCount = 0;
    let r2SignatureObjectCount = 0;
    let estimatedR2Bytes = 0;
    try {
      const dtrStat = await db.execute(`
        SELECT
          COUNT(*) as count,
          COALESCE(SUM(length(pdf_data)), 0) as total_pdf_bytes,
          COALESCE(SUM(CASE WHEN LOWER(COALESCE(storage_provider, '')) IN ('r2', 'cloudflare-r2') OR (pdf_r2_key IS NOT NULL AND pdf_r2_key != '') THEN 1 ELSE 0 END), 0) as r2_count,
          COALESCE(SUM(CASE WHEN NOT (LOWER(COALESCE(storage_provider, '')) IN ('r2', 'cloudflare-r2') OR (pdf_r2_key IS NOT NULL AND pdf_r2_key != '')) THEN 1 ELSE 0 END), 0) as turso_count,
          COALESCE(SUM(CASE WHEN pdf_r2_key IS NOT NULL AND pdf_r2_key != '' THEN 1 ELSE 0 END), 0) as r2_pdf_count,
          COALESCE(SUM(
            (CASE WHEN signature_r2_key IS NOT NULL AND signature_r2_key != '' THEN 1 ELSE 0 END) +
            (CASE WHEN employee_signature_r2_key IS NOT NULL AND employee_signature_r2_key != '' THEN 1 ELSE 0 END) +
            (CASE WHEN supervisor_signature_r2_key IS NOT NULL AND supervisor_signature_r2_key != '' THEN 1 ELSE 0 END)
          ), 0) as r2_sig_count
        FROM dtr_storage
      `);
      const row = (dtrStat.rows[0] || {}) as Record<string, any>;
      dtrStorageRecordCount = Number(row.count) || 0;
      dtrStoragePdfBytes = Number(row.total_pdf_bytes) || 0;
      dtrStorageR2RecordCount = Number(row.r2_count) || 0;
      dtrStorageTursoRecordCount = Number(row.turso_count) || 0;
      r2PdfObjectCount = Number(row.r2_pdf_count) || 0;
      r2SignatureObjectCount = Number(row.r2_sig_count) || 0;

      const r2Sizes = await db.execute(`
        SELECT pdf_filesize FROM dtr_storage
        WHERE pdf_r2_key IS NOT NULL AND pdf_r2_key != ''
      `);
      for (const r of r2Sizes.rows) {
        estimatedR2Bytes += parseReadableFileSizeToBytes(
          r.pdf_filesize ? String(r.pdf_filesize) : null
        );
      }
    } catch {}
    const r2Status = getR2ConfigStatus();

    return res.json({
      success: true,
      databaseType: "Turso Cloud (libSQL / SQLite)",
      pageSize,
      pageCount,
      freelistCount,
      allocatedBytes,
      allocatedMb: Number((allocatedBytes / (1024 * 1024)).toFixed(2)),
      allocatedGb: Number((allocatedBytes / (1024 * 1024 * 1024)).toFixed(4)),
      activeDataBytes,
      activeDataMb: Number((activeDataBytes / (1024 * 1024)).toFixed(2)),
      freelistBytes,
      freelistMb: Number((freelistBytes / (1024 * 1024)).toFixed(2)),
      maxStorageGb,
      maxStorageMb: Number((maxStorageGb * 1024).toFixed(2)),
      maxStorageBytes,
      remainingBytes,
      remainingMb: Number((remainingBytes / (1024 * 1024)).toFixed(2)),
      remainingGb: Number((remainingBytes / (1024 * 1024 * 1024)).toFixed(3)),
      usagePercent,
      dtrStorageRecordCount,
      dtrStoragePdfBytes,
      dtrStoragePdfMb: Number((dtrStoragePdfBytes / (1024 * 1024)).toFixed(2)),
      dtrStorageR2RecordCount,
      dtrStorageTursoRecordCount,
      r2Storage: {
        configured: r2Status.configured,
        provider: r2Status.provider,
        bucket: r2Status.bucket,
        r2RecordCount: dtrStorageR2RecordCount,
        tursoRecordCount: dtrStorageTursoRecordCount,
        pdfObjectCount: r2PdfObjectCount,
        signatureObjectCount: r2SignatureObjectCount,
        estimatedBytes: estimatedR2Bytes,
        estimatedMb: Number((estimatedR2Bytes / (1024 * 1024)).toFixed(2)),
      },
      storageBreakdown: {
        turso: {
          allocatedBytes,
          allocatedMb: Number((allocatedBytes / (1024 * 1024)).toFixed(2)),
          recordCount: dtrStorageTursoRecordCount,
          inlinePdfBytes: dtrStoragePdfBytes,
          inlinePdfMb: Number((dtrStoragePdfBytes / (1024 * 1024)).toFixed(2)),
        },
        r2: {
          configured: r2Status.configured,
          bucket: r2Status.bucket,
          recordCount: dtrStorageR2RecordCount,
          pdfObjectCount: r2PdfObjectCount,
          signatureObjectCount: r2SignatureObjectCount,
          estimatedBytes: estimatedR2Bytes,
          estimatedMb: Number((estimatedR2Bytes / (1024 * 1024)).toFixed(2)),
        },
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    console.error("Error computing database capacity:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// GET /api/dtr-storage/:id - Get single record
dtrStorageRouter.get("/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const result = await db.execute({
      sql: "SELECT * FROM dtr_storage WHERE id = ?",
      args: [id],
    });

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: "Record not found" });
    }

    return res.json({
      success: true,
      record: await formatDtrStorageRow(result.rows[0], { includePdf: true }),
    });
  } catch (error: any) {
    console.error("Error fetching dtr_storage record:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// POST /api/dtr-storage/batch - High-speed micro-batch upsert for 100-200 files
dtrStorageRouter.post("/batch", async (req: Request, res: Response) => {
  try {
    const records = req.body.records;
    if (!Array.isArray(records) || records.length === 0) {
      return res.status(400).json({ success: false, error: "Invalid records array" });
    }

    const isLastChunk = req.body.isLastChunk !== false;
    const headerUserId = req.headers["x-user-id"] ? String(req.headers["x-user-id"]).trim() : null;

    const savedRecords: { id: string; fileName?: string }[] = [];
    const errors: { id: string; error: string }[] = [];

    // Pre-fetch any existing records for these IDs so we preserve pdf_filename and track replaced R2 keys
    const recordIds = records.map((b: any) => b?.id).filter(Boolean);
    const existingFileNamesMap = new Map<string, string>();
    const existingR2KeysMap = new Map<
      string,
      {
        pdf_r2_key: string | null;
        signature_r2_key: string | null;
        employee_signature_r2_key: string | null;
        supervisor_signature_r2_key: string | null;
      }
    >();
    if (recordIds.length > 0) {
      try {
        const placeholders = recordIds.map(() => "?").join(",");
        const existingRows = await db.execute({
          sql: `SELECT id, pdf_filename, pdf_r2_key, signature_r2_key, employee_signature_r2_key, supervisor_signature_r2_key
                FROM dtr_storage WHERE id IN (${placeholders})`,
          args: recordIds,
        });
        for (const row of existingRows.rows) {
          if (row.id) {
            const rid = String(row.id);
            if (row.pdf_filename) {
              existingFileNamesMap.set(rid, String(row.pdf_filename));
            }
            existingR2KeysMap.set(rid, {
              pdf_r2_key: row.pdf_r2_key ? String(row.pdf_r2_key) : null,
              signature_r2_key: row.signature_r2_key ? String(row.signature_r2_key) : null,
              employee_signature_r2_key: row.employee_signature_r2_key
                ? String(row.employee_signature_r2_key)
                : null,
              supervisor_signature_r2_key: row.supervisor_signature_r2_key
                ? String(row.supervisor_signature_r2_key)
                : null,
            });
          }
        }
      } catch (e) {
        console.warn("Failed pre-fetching existing metadata for batch:", e);
      }
    }

    // Prepare items (with bounded concurrency for any R2 server-side offloading)
    const preparedItems: Array<{
      recordId: string;
      body: any;
      stmt: { sql: string; args: any[] };
      resolvedBatchFileName: string;
      r2Fields: ResolvedDtrWriteFields;
    }> = [];

    for (let i = 0; i < records.length; i += 5) {
      const chunk = records.slice(i, i + 5);
      const chunkPrepared = await Promise.all(
        chunk.map(async (body: any) => {
          const employeeName = (body.employeeName || body.employee_name || "PERSONNEL")
            .trim()
            .toUpperCase();
          const cleanUserId =
            body.userId || body.user_id
              ? String(body.userId || body.user_id).trim()
              : headerUserId;
          const recordId =
            body.id ||
            `DTR-${body.module || "PROV"}-${Date.now().toString().slice(-6)}-${Math.random()
              .toString(36)
              .substring(2, 6)}`;
          const submittedDate =
            body.submittedDate || body.submitted_date || new Date().toISOString();
          const rowsJson = body.rows ? JSON.stringify(body.rows) : body.rows_json || "[]";

          const isSigningWorkspace =
            String(body.module || "").toUpperCase() === "SIGNING_WORKSPACE";

          const explicitFileName = body.pdfFileName || body.pdf_filename || null;

          let remarksFileName: string | null = null;
          if (
            body.remarks &&
            typeof body.remarks === "string" &&
            (body.remarks.startsWith("{") || body.remarks.startsWith("["))
          ) {
            try {
              const rObj = JSON.parse(body.remarks);
              if (rObj && (rObj.originalFileName || rObj.fileName)) {
                remarksFileName = String(rObj.originalFileName || rObj.fileName).trim();
              }
            } catch {}
          }

          const existingDbFileName = existingFileNamesMap.get(recordId) || null;
          let resolvedBatchFileName =
            explicitFileName || remarksFileName || existingDbFileName;
          if (!resolvedBatchFileName) {
            resolvedBatchFileName = isSigningWorkspace
              ? `${recordId}.pdf`
              : `DTR_${employeeName.replace(/[^a-zA-Z0-9]/g, "_")}.pdf`;
          }

          const r2Fields = await resolveDtrR2WriteFields({
            recordId,
            fileName: resolvedBatchFileName,
            isSigningWorkspace,
            body,
            mode: "upsert",
          });

          const resolvedFileSize =
            body.pdfFileSize ||
            body.pdf_filesize ||
            r2Fields.pdfFileSizeOverride ||
            "325 KB";

          const stmt = {
            sql: `INSERT INTO dtr_storage (
                    id, user_id, employee_name, employee_id, position, employment_status,
                    module, province, section_division, period_text, month, year, scope,
                    regular_hours, saturday_hours, supervisor_name, supervisor_title,
                    total_days_rendered, total_hours_rendered, undertime_hours, undertime_minutes, late_minutes,
                    status, submitted_date, pdf_filename, pdf_filesize, pdf_data,
                    pdf_r2_key, pdf_r2_url,
                    has_p12, signature_image, signature_r2_key, signer_name,
                    employee_signature_image, employee_signature_r2_key, employee_has_p12, employee_signer_name,
                    supervisor_signature_image, supervisor_signature_r2_key, supervisor_has_p12,
                    storage_provider,
                    rows_json, doc_type, remarks, created_at, updated_at
                  ) VALUES (
                    ?, ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?, ?, ?,
                    ?, ?, ?, ?,
                    ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?,
                    ?, ?,
                    ?, ?, ?, ?,
                    ?, ?, ?, ?,
                    ?, ?, ?,
                    ?,
                    ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
                  )
                  ON CONFLICT(id) DO UPDATE SET
                    user_id = COALESCE(excluded.user_id, dtr_storage.user_id),
                    employee_name = excluded.employee_name,
                    employee_id = excluded.employee_id,
                    position = excluded.position,
                    employment_status = excluded.employment_status,
                    module = excluded.module,
                    province = excluded.province,
                    section_division = excluded.section_division,
                    period_text = excluded.period_text,
                    month = excluded.month,
                    year = excluded.year,
                    scope = excluded.scope,
                    regular_hours = excluded.regular_hours,
                    saturday_hours = excluded.saturday_hours,
                    supervisor_name = excluded.supervisor_name,
                    supervisor_title = excluded.supervisor_title,
                    total_days_rendered = excluded.total_days_rendered,
                    total_hours_rendered = excluded.total_hours_rendered,
                    undertime_hours = excluded.undertime_hours,
                    undertime_minutes = excluded.undertime_minutes,
                    late_minutes = excluded.late_minutes,
                    status = excluded.status,
                    submitted_date = excluded.submitted_date,
                    pdf_filename = CASE
                      WHEN excluded.pdf_filename IS NOT NULL AND excluded.pdf_filename != '' THEN excluded.pdf_filename
                      ELSE dtr_storage.pdf_filename
                    END,
                    pdf_filesize = COALESCE(excluded.pdf_filesize, dtr_storage.pdf_filesize),
                    pdf_r2_key = COALESCE(excluded.pdf_r2_key, dtr_storage.pdf_r2_key),
                    pdf_r2_url = COALESCE(excluded.pdf_r2_url, dtr_storage.pdf_r2_url),
                    pdf_data = CASE
                      WHEN LOWER(COALESCE(excluded.storage_provider, '')) IN ('r2', 'cloudflare-r2') OR (excluded.pdf_r2_key IS NOT NULL AND excluded.pdf_r2_key != '') THEN NULL
                      ELSE COALESCE(excluded.pdf_data, dtr_storage.pdf_data)
                    END,
                    has_p12 = excluded.has_p12,
                    signature_r2_key = COALESCE(excluded.signature_r2_key, dtr_storage.signature_r2_key),
                    signature_image = CASE
                      WHEN excluded.signature_r2_key IS NOT NULL AND excluded.signature_r2_key != '' THEN NULL
                      ELSE COALESCE(excluded.signature_image, dtr_storage.signature_image)
                    END,
                    signer_name = COALESCE(excluded.signer_name, dtr_storage.signer_name),
                    employee_signature_r2_key = COALESCE(excluded.employee_signature_r2_key, dtr_storage.employee_signature_r2_key),
                    employee_signature_image = CASE
                      WHEN excluded.employee_signature_r2_key IS NOT NULL AND excluded.employee_signature_r2_key != '' THEN NULL
                      ELSE COALESCE(excluded.employee_signature_image, dtr_storage.employee_signature_image)
                    END,
                    employee_has_p12 = COALESCE(excluded.employee_has_p12, dtr_storage.employee_has_p12),
                    employee_signer_name = COALESCE(excluded.employee_signer_name, dtr_storage.employee_signer_name),
                    supervisor_signature_r2_key = COALESCE(excluded.supervisor_signature_r2_key, dtr_storage.supervisor_signature_r2_key),
                    supervisor_signature_image = CASE
                      WHEN excluded.supervisor_signature_r2_key IS NOT NULL AND excluded.supervisor_signature_r2_key != '' THEN NULL
                      ELSE COALESCE(excluded.supervisor_signature_image, dtr_storage.supervisor_signature_image)
                    END,
                    supervisor_has_p12 = COALESCE(excluded.supervisor_has_p12, dtr_storage.supervisor_has_p12),
                    storage_provider = CASE
                      WHEN (excluded.pdf_r2_key IS NOT NULL AND excluded.pdf_r2_key != '')
                        OR (excluded.signature_r2_key IS NOT NULL AND excluded.signature_r2_key != '')
                        OR (excluded.employee_signature_r2_key IS NOT NULL AND excluded.employee_signature_r2_key != '')
                        OR (excluded.supervisor_signature_r2_key IS NOT NULL AND excluded.supervisor_signature_r2_key != '')
                        OR LOWER(COALESCE(excluded.storage_provider, '')) IN ('r2', 'cloudflare-r2') THEN 'r2'
                      ELSE COALESCE(dtr_storage.storage_provider, excluded.storage_provider, 'turso')
                    END,
                    rows_json = excluded.rows_json,
                    doc_type = COALESCE(excluded.doc_type, dtr_storage.doc_type),
                    remarks = excluded.remarks,
                    updated_at = CURRENT_TIMESTAMP`,
            args: [
              recordId,
              cleanUserId,
              employeeName,
              body.employeeId ||
                body.employee_id ||
                `DICT-R5-${body.year || 2026}-${Math.floor(100 + Math.random() * 900)}`,
              body.position || "Technical Specialist / Engineer",
              body.employmentStatus || body.employment_status || "Regular",
              (body.module || "PROVINCIAL").toUpperCase(),
              body.province || null,
              body.sectionDivision ||
                body.section_division ||
                (body.province
                  ? `${body.province} Provincial Operations`
                  : "Regional Operations (RO)"),
              body.periodText || body.period_text || "AUGUST 01-31, 2026",
              body.month !== undefined ? Number(body.month) : 7,
              body.year !== undefined ? Number(body.year) : 2026,
              body.scope || "full",
              body.regularHours || body.regular_hours || "",
              body.saturdayHours || body.saturday_hours || "",
              body.supervisorName || body.supervisor_name || "NORLY A. TABO",
              body.supervisorTitle ||
                body.supervisor_title ||
                "OIC Chief - Technical Operations Division",
              Number(body.totalDaysRendered || body.total_days_rendered) || 0,
              Number(body.totalHoursRendered || body.total_hours_rendered) || 0,
              Number(body.undertimeHours || body.undertime_hours) || 0,
              Number(body.undertimeMinutes || body.undertime_minutes) || 0,
              Number(body.lateMinutes || body.late_minutes) || 0,
              body.status || "Submitted",
              submittedDate,
              resolvedBatchFileName,
              resolvedFileSize,
              r2Fields.pdfData ?? null,
              r2Fields.pdfR2Key ?? null,
              r2Fields.pdfR2Url ?? null,
              body.hasP12 ? 1 : 0,
              r2Fields.signatureImage ?? null,
              r2Fields.signatureR2Key ?? null,
              body.signerName || body.signer_name || null,
              r2Fields.employeeSignatureImage ?? null,
              r2Fields.employeeSignatureR2Key ?? null,
              body.employeeHasP12 !== undefined
                ? body.employeeHasP12
                  ? 1
                  : 0
                : body.hasP12
                  ? 1
                  : 0,
              body.employeeSignerName || body.employee_signer_name || employeeName,
              r2Fields.supervisorSignatureImage ?? null,
              r2Fields.supervisorSignatureR2Key ?? null,
              body.supervisorHasP12 ? 1 : 0,
              r2Fields.storageProvider ?? "turso",
              rowsJson,
              body.docType ||
                body.doc_type ||
                (resolvedBatchFileName.toUpperCase().startsWith("AR_")
                  ? "AR"
                  : isSigningWorkspace
                    ? "AR"
                    : "DTR"),
              body.remarks || `Generated for ${body.province || "Regional Office"}`,
            ],
          };

          return { recordId, body, stmt, resolvedBatchFileName, r2Fields };
        })
      );
      preparedItems.push(...chunkPrepared);
    }

    const succeededIds = new Set<string>();

    // Strategy: First attempt fast atomic transaction via db.batch() in a single network roundtrip
    try {
      await db.batch(
        preparedItems.map((item) => item.stmt),
        "write"
      );
      for (const item of preparedItems) {
        savedRecords.push({ id: item.recordId, fileName: item.resolvedBatchFileName });
        succeededIds.add(item.recordId);
      }
    } catch (batchErr: any) {
      console.warn(
        "db.batch atomic execution failed, falling back to individual inserts:",
        batchErr?.message
      );
      // Fallback: Individual inserts with error isolation
      await Promise.all(
        preparedItems.map(async (item) => {
          try {
            await db.execute(item.stmt);
            savedRecords.push({ id: item.recordId, fileName: item.resolvedBatchFileName });
            succeededIds.add(item.recordId);
          } catch (err: any) {
            errors.push({ id: item.recordId, error: err.message });
          }
        })
      );
    }

    // Best-effort cleanup of replaced R2 keys for succeeded items
    const replacedKeys: string[] = [];
    for (const item of preparedItems) {
      if (!succeededIds.has(item.recordId)) continue;
      const oldKeys = existingR2KeysMap.get(item.recordId);
      if (!oldKeys) continue;
      if (
        oldKeys.pdf_r2_key &&
        item.r2Fields.pdfR2Key &&
        oldKeys.pdf_r2_key !== item.r2Fields.pdfR2Key
      ) {
        replacedKeys.push(oldKeys.pdf_r2_key);
      }
      if (
        oldKeys.signature_r2_key &&
        item.r2Fields.signatureR2Key &&
        oldKeys.signature_r2_key !== item.r2Fields.signatureR2Key
      ) {
        replacedKeys.push(oldKeys.signature_r2_key);
      }
      if (
        oldKeys.employee_signature_r2_key &&
        item.r2Fields.employeeSignatureR2Key &&
        oldKeys.employee_signature_r2_key !== item.r2Fields.employeeSignatureR2Key
      ) {
        replacedKeys.push(oldKeys.employee_signature_r2_key);
      }
      if (
        oldKeys.supervisor_signature_r2_key &&
        item.r2Fields.supervisorSignatureR2Key &&
        oldKeys.supervisor_signature_r2_key !== item.r2Fields.supervisorSignatureR2Key
      ) {
        replacedKeys.push(oldKeys.supervisor_signature_r2_key);
      }
    }
    if (replacedKeys.length > 0) {
      await cleanupUnusedDtrR2Keys(replacedKeys);
    }

    // Only broadcast SSE event on the last chunk (or standalone batch) to prevent thundering herds on other clients
    if (savedRecords.length > 0 && isLastChunk) {
      broadcastDtrRealtimeEvent({
        type: "INSERT",
        record: { module: "SIGNING_WORKSPACE", batchCount: savedRecords.length } as any,
        id: `batch-${Date.now()}`,
      });
    }

    return res.json({
      success: errors.length === 0,
      savedCount: savedRecords.length,
      errorsCount: errors.length,
      savedRecords,
      errors,
    });
  } catch (error: any) {
    return handleDtrRouteError(res, error, "Batch save error in dtr_storage:");
  }
});

// POST /api/dtr-storage - Create or upsert record with audit user_id tracking
dtrStorageRouter.post("/", async (req: Request, res: Response) => {
  try {
    const body = req.body;
    const employeeName = (body.employeeName || body.employee_name || "PERSONNEL")
      .trim()
      .toUpperCase();

    const headerUserId = req.headers["x-user-id"] ? String(req.headers["x-user-id"]).trim() : null;
    let cleanUserId =
      body.userId || body.user_id ? String(body.userId || body.user_id).trim() : headerUserId;

    // Audit Trailing: If cleanUserId is missing, attempt to look up from administration by name
    if (!cleanUserId && employeeName && employeeName !== "PERSONNEL") {
      try {
        const match = await db.execute({
          sql: "SELECT id FROM administration WHERE LOWER(name) = LOWER(?) OR LOWER(name) LIKE ? LIMIT 1",
          args: [employeeName, `%${employeeName}%`],
        });
        if (match.rows.length > 0) {
          cleanUserId = String(match.rows[0].id);
        }
      } catch {}
    }

    const recordId =
      body.id || `DTR-${body.module || "PROV"}-${Date.now().toString().slice(-6)}`;
    const nowStr = new Date().toLocaleString("en-US", {
      month: "short",
      day: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });

    const submittedDate = body.submittedDate || body.submitted_date || nowStr;
    const rowsJson = body.rows ? JSON.stringify(body.rows) : body.rows_json || "[]";

    const isSigningWorkspace = String(body.module || "").toUpperCase() === "SIGNING_WORKSPACE";

    // 1. Explicitly provided filename on body
    const explicitFileName = body.pdfFileName || body.pdf_filename || null;

    // 2. Filename embedded in remarks JSON (e.g. originalFileName)
    let remarksFileName: string | null = null;
    if (
      body.remarks &&
      typeof body.remarks === "string" &&
      (body.remarks.startsWith("{") || body.remarks.startsWith("["))
    ) {
      try {
        const rObj = JSON.parse(body.remarks);
        if (rObj && (rObj.originalFileName || rObj.fileName)) {
          remarksFileName = String(rObj.originalFileName || rObj.fileName).trim();
        }
      } catch {}
    }

    let existingRow: any = null;
    try {
      const existingRes = await db.execute({
        sql: `SELECT pdf_filename, pdf_r2_key, signature_r2_key, employee_signature_r2_key, supervisor_signature_r2_key
              FROM dtr_storage WHERE id = ?`,
        args: [recordId],
      });
      if (existingRes.rows.length > 0) {
        existingRow = existingRes.rows[0];
      }
    } catch {}

    let finalFileName =
      explicitFileName ||
      remarksFileName ||
      (existingRow?.pdf_filename ? String(existingRow.pdf_filename) : null);
    if (!finalFileName) {
      finalFileName = isSigningWorkspace
        ? `${recordId}.pdf`
        : `DTR_${employeeName.replace(/[^a-zA-Z0-9]/g, "_")}.pdf`;
    }

    const r2Fields = await resolveDtrR2WriteFields({
      recordId,
      fileName: finalFileName,
      isSigningWorkspace,
      body,
      mode: "upsert",
    });

    const resolvedFileSize =
      body.pdfFileSize || body.pdf_filesize || r2Fields.pdfFileSizeOverride || "325 KB";

    await db.execute({
      sql: `INSERT INTO dtr_storage (
              id, user_id, employee_name, employee_id, position, employment_status,
              module, province, section_division, period_text, month, year, scope,
              regular_hours, saturday_hours, supervisor_name, supervisor_title,
              total_days_rendered, total_hours_rendered, undertime_hours, undertime_minutes, late_minutes,
              status, submitted_date, pdf_filename, pdf_filesize, pdf_data,
              pdf_r2_key, pdf_r2_url,
              has_p12, signature_image, signature_r2_key, signer_name,
              employee_signature_image, employee_signature_r2_key, employee_has_p12, employee_signer_name,
              supervisor_signature_image, supervisor_signature_r2_key, supervisor_has_p12,
              storage_provider,
              rows_json, doc_type, remarks, created_at, updated_at
            ) VALUES (
              ?, ?, ?, ?, ?, ?,
              ?, ?, ?, ?, ?, ?, ?,
              ?, ?, ?, ?,
              ?, ?, ?, ?, ?,
              ?, ?, ?, ?, ?,
              ?, ?,
              ?, ?, ?, ?,
              ?, ?, ?, ?,
              ?, ?, ?,
              ?,
              ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
            )
            ON CONFLICT(id) DO UPDATE SET
              user_id = COALESCE(excluded.user_id, dtr_storage.user_id),
              employee_name = excluded.employee_name,
              employee_id = excluded.employee_id,
              position = excluded.position,
              employment_status = excluded.employment_status,
              module = excluded.module,
              province = excluded.province,
              section_division = excluded.section_division,
              period_text = excluded.period_text,
              month = excluded.month,
              year = excluded.year,
              scope = excluded.scope,
              regular_hours = excluded.regular_hours,
              saturday_hours = excluded.saturday_hours,
              supervisor_name = excluded.supervisor_name,
              supervisor_title = excluded.supervisor_title,
              total_days_rendered = excluded.total_days_rendered,
              total_hours_rendered = excluded.total_hours_rendered,
              undertime_hours = excluded.undertime_hours,
              undertime_minutes = excluded.undertime_minutes,
              late_minutes = excluded.late_minutes,
              status = excluded.status,
              submitted_date = excluded.submitted_date,
              pdf_filename = CASE
                WHEN excluded.pdf_filename IS NOT NULL AND excluded.pdf_filename != '' THEN excluded.pdf_filename
                ELSE dtr_storage.pdf_filename
              END,
              pdf_filesize = COALESCE(excluded.pdf_filesize, dtr_storage.pdf_filesize),
              pdf_r2_key = COALESCE(excluded.pdf_r2_key, dtr_storage.pdf_r2_key),
              pdf_r2_url = COALESCE(excluded.pdf_r2_url, dtr_storage.pdf_r2_url),
              pdf_data = CASE
                WHEN LOWER(COALESCE(excluded.storage_provider, '')) IN ('r2', 'cloudflare-r2') OR (excluded.pdf_r2_key IS NOT NULL AND excluded.pdf_r2_key != '') THEN NULL
                ELSE COALESCE(excluded.pdf_data, dtr_storage.pdf_data)
              END,
              has_p12 = excluded.has_p12,
              signature_r2_key = COALESCE(excluded.signature_r2_key, dtr_storage.signature_r2_key),
              signature_image = CASE
                WHEN excluded.signature_r2_key IS NOT NULL AND excluded.signature_r2_key != '' THEN NULL
                ELSE COALESCE(excluded.signature_image, dtr_storage.signature_image)
              END,
              signer_name = COALESCE(excluded.signer_name, dtr_storage.signer_name),
              employee_signature_r2_key = COALESCE(excluded.employee_signature_r2_key, dtr_storage.employee_signature_r2_key),
              employee_signature_image = CASE
                WHEN excluded.employee_signature_r2_key IS NOT NULL AND excluded.employee_signature_r2_key != '' THEN NULL
                ELSE COALESCE(excluded.employee_signature_image, dtr_storage.employee_signature_image)
              END,
              employee_has_p12 = COALESCE(excluded.employee_has_p12, dtr_storage.employee_has_p12),
              employee_signer_name = COALESCE(excluded.employee_signer_name, dtr_storage.employee_signer_name),
              supervisor_signature_r2_key = COALESCE(excluded.supervisor_signature_r2_key, dtr_storage.supervisor_signature_r2_key),
              supervisor_signature_image = CASE
                WHEN excluded.supervisor_signature_r2_key IS NOT NULL AND excluded.supervisor_signature_r2_key != '' THEN NULL
                ELSE COALESCE(excluded.supervisor_signature_image, dtr_storage.supervisor_signature_image)
              END,
              supervisor_has_p12 = COALESCE(excluded.supervisor_has_p12, dtr_storage.supervisor_has_p12),
              storage_provider = CASE
                WHEN (excluded.pdf_r2_key IS NOT NULL AND excluded.pdf_r2_key != '')
                  OR (excluded.signature_r2_key IS NOT NULL AND excluded.signature_r2_key != '')
                  OR (excluded.employee_signature_r2_key IS NOT NULL AND excluded.employee_signature_r2_key != '')
                  OR (excluded.supervisor_signature_r2_key IS NOT NULL AND excluded.supervisor_signature_r2_key != '')
                  OR LOWER(COALESCE(excluded.storage_provider, '')) IN ('r2', 'cloudflare-r2') THEN 'r2'
                ELSE COALESCE(dtr_storage.storage_provider, excluded.storage_provider, 'turso')
              END,
              rows_json = excluded.rows_json,
              doc_type = COALESCE(excluded.doc_type, dtr_storage.doc_type),
              remarks = excluded.remarks,
              updated_at = CURRENT_TIMESTAMP`,
      args: [
        recordId,
        cleanUserId,
        employeeName,
        body.employeeId ||
          body.employee_id ||
          `DICT-R5-${body.year || 2026}-${Math.floor(100 + Math.random() * 900)}`,
        body.position || "Technical Specialist / Engineer",
        body.employmentStatus || body.employment_status || "Regular",
        (body.module || "PROVINCIAL").toUpperCase(),
        body.province || null,
        body.sectionDivision ||
          body.section_division ||
          (body.province ? `${body.province} Provincial Operations` : "Regional Operations (RO)"),
        body.periodText || body.period_text || "AUGUST 01-31, 2026",
        body.month !== undefined ? Number(body.month) : 7,
        body.year !== undefined ? Number(body.year) : 2026,
        body.scope || "full",
        body.regularHours || body.regular_hours || "",
        body.saturdayHours || body.saturday_hours || "",
        body.supervisorName || body.supervisor_name || "NORLY A. TABO",
        body.supervisorTitle ||
          body.supervisor_title ||
          "OIC Chief - Technical Operations Division",
        Number(body.totalDaysRendered || body.total_days_rendered) || 0,
        Number(body.totalHoursRendered || body.total_hours_rendered) || 0,
        Number(body.undertimeHours || body.undertime_hours) || 0,
        Number(body.undertimeMinutes || body.undertime_minutes) || 0,
        Number(body.lateMinutes || body.late_minutes) || 0,
        body.status || "Submitted",
        submittedDate,
        finalFileName,
        resolvedFileSize,
        r2Fields.pdfData ?? null,
        r2Fields.pdfR2Key ?? null,
        r2Fields.pdfR2Url ?? null,
        body.hasP12 ? 1 : 0,
        r2Fields.signatureImage ?? null,
        r2Fields.signatureR2Key ?? null,
        body.signerName || body.signer_name || null,
        r2Fields.employeeSignatureImage ?? null,
        r2Fields.employeeSignatureR2Key ?? null,
        body.employeeHasP12 !== undefined
          ? body.employeeHasP12
            ? 1
            : 0
          : body.hasP12
            ? 1
            : 0,
        body.employeeSignerName || body.employee_signer_name || employeeName,
        r2Fields.supervisorSignatureImage ?? null,
        r2Fields.supervisorSignatureR2Key ?? null,
        body.supervisorHasP12 ? 1 : 0,
        r2Fields.storageProvider ?? "turso",
        rowsJson,
        body.docType ||
          body.doc_type ||
          (finalFileName?.toUpperCase().startsWith("AR_")
            ? "AR"
            : isSigningWorkspace
              ? "AR"
              : "DTR"),
        body.remarks || `Generated for ${body.province || "Regional Office"}`,
      ],
    });

    if (existingRow) {
      const replacedKeys: string[] = [];
      if (
        existingRow.pdf_r2_key &&
        r2Fields.pdfR2Key &&
        String(existingRow.pdf_r2_key) !== r2Fields.pdfR2Key
      ) {
        replacedKeys.push(String(existingRow.pdf_r2_key));
      }
      if (
        existingRow.signature_r2_key &&
        r2Fields.signatureR2Key &&
        String(existingRow.signature_r2_key) !== r2Fields.signatureR2Key
      ) {
        replacedKeys.push(String(existingRow.signature_r2_key));
      }
      if (
        existingRow.employee_signature_r2_key &&
        r2Fields.employeeSignatureR2Key &&
        String(existingRow.employee_signature_r2_key) !== r2Fields.employeeSignatureR2Key
      ) {
        replacedKeys.push(String(existingRow.employee_signature_r2_key));
      }
      if (
        existingRow.supervisor_signature_r2_key &&
        r2Fields.supervisorSignatureR2Key &&
        String(existingRow.supervisor_signature_r2_key) !== r2Fields.supervisorSignatureR2Key
      ) {
        replacedKeys.push(String(existingRow.supervisor_signature_r2_key));
      }
      if (replacedKeys.length > 0) {
        await cleanupUnusedDtrR2Keys(replacedKeys);
      }
    }

    const savedRes = await db.execute({
      sql: `SELECT ${DTR_STORAGE_LEAN_FIELDS} FROM dtr_storage WHERE id = ?`,
      args: [recordId],
    });

    const formattedRecord =
      savedRes.rows.length > 0
        ? await formatDtrStorageRow(savedRes.rows[0], { includePdf: false })
        : await formatDtrStorageRow(
            {
              id: recordId,
              user_id: cleanUserId || "",
              employee_name: employeeName,
              employee_id: body.employeeId || body.employee_id || "",
              position: body.position || "Technical Specialist / Engineer",
              employment_status: body.employmentStatus || body.employment_status || "Regular",
              module: (body.module || "PROVINCIAL").toUpperCase(),
              province: body.province || undefined,
              section_division: body.sectionDivision || body.section_division || "",
              period_text: body.periodText || body.period_text || "AUGUST 01-31, 2026",
              month: body.month !== undefined ? Number(body.month) : 7,
              year: body.year !== undefined ? Number(body.year) : 2026,
              scope: body.scope || "full",
              regular_hours: body.regularHours || body.regular_hours || "",
              saturday_hours: body.saturdayHours || body.saturday_hours || "",
              supervisor_name: body.supervisorName || body.supervisor_name || "NORLY A. TABO",
              supervisor_title:
                body.supervisorTitle ||
                body.supervisor_title ||
                "OIC Chief - Technical Operations Division",
              signer_name: body.signerName || body.signer_name || undefined,
              employee_signature_r2_key: r2Fields.employeeSignatureR2Key || null,
              employee_has_p12:
                body.employeeHasP12 !== undefined ? body.employeeHasP12 : body.hasP12,
              employee_signer_name: body.employeeSignerName || employeeName,
              supervisor_signature_r2_key: r2Fields.supervisorSignatureR2Key || null,
              supervisor_has_p12: body.supervisorHasP12,
              total_days_rendered: Number(body.totalDaysRendered || body.total_days_rendered) || 0,
              total_hours_rendered:
                Number(body.totalHoursRendered || body.total_hours_rendered) || 0,
              undertime_hours: Number(body.undertimeHours || body.undertime_hours) || 0,
              undertime_minutes: Number(body.undertimeMinutes || body.undertime_minutes) || 0,
              late_minutes: Number(body.lateMinutes || body.late_minutes) || 0,
              status: body.status || "Submitted",
              submitted_date: submittedDate,
              pdf_filename: finalFileName,
              pdf_filesize: resolvedFileSize,
              pdf_r2_key: r2Fields.pdfR2Key || null,
              pdf_r2_url: r2Fields.pdfR2Url || null,
              has_p12: body.hasP12 || body.employeeHasP12,
              signature_r2_key: r2Fields.signatureR2Key || null,
              storage_provider: r2Fields.storageProvider || "turso",
              rows_json: rowsJson,
              doc_type: body.docType || body.doc_type,
              remarks: body.remarks || `Generated for ${body.province || "Regional Office"}`,
              created_at: nowStr,
              updated_at: nowStr,
            },
            { includePdf: false }
          );

    // Broadcast INSERT realtime event to all connected browser clients & profiles
    broadcastDtrRealtimeEvent({
      type: "INSERT",
      record: formattedRecord,
      id: formattedRecord.id,
    });

    return res.json({
      success: true,
      message: "DTR record saved to storage repository with audit tracking",
      record: formattedRecord,
    });
  } catch (error: any) {
    return handleDtrRouteError(res, error, "Error saving dtr_storage record:");
  }
});

// PATCH /api/dtr-storage/:id - Update status, remarks, or R2 keys/binaries
dtrStorageRouter.patch("/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const body = req.body || {};

    const existingRes = await db.execute({
      sql: `SELECT id, pdf_filename, module, pdf_r2_key, signature_r2_key, employee_signature_r2_key, supervisor_signature_r2_key
            FROM dtr_storage WHERE id = ? LIMIT 1`,
      args: [id],
    });
    if (existingRes.rows.length === 0) {
      return res.status(404).json({ success: false, error: "Record not found" });
    }
    const existingRow = existingRes.rows[0];

    const fileName = String(
      body.pdfFileName || body.pdf_filename || existingRow.pdf_filename || `${id}.pdf`
    );
    const isSigningWorkspace =
      String(body.module || existingRow.module || "").toUpperCase() === "SIGNING_WORKSPACE";

    const r2Fields = await resolveDtrR2WriteFields({
      recordId: id,
      fileName,
      isSigningWorkspace,
      body,
      mode: "patch",
    });

    const updates: string[] = ["updated_at = CURRENT_TIMESTAMP"];
    const args: any[] = [];

    if (body.status !== undefined && body.status !== null) {
      updates.push("status = ?");
      args.push(String(body.status));
    }
    if (body.remarks !== undefined && body.remarks !== null) {
      updates.push("remarks = ?");
      args.push(String(body.remarks));
    }
    if (body.pdfFileName !== undefined || body.pdf_filename !== undefined) {
      const nextFileName = body.pdfFileName ?? body.pdf_filename;
      if (nextFileName) {
        updates.push("pdf_filename = ?");
        args.push(String(nextFileName));
      }
    }
    const nextFileSize = body.pdfFileSize ?? body.pdf_filesize ?? r2Fields.pdfFileSizeOverride;
    if (nextFileSize !== undefined && nextFileSize !== null) {
      updates.push("pdf_filesize = ?");
      args.push(String(nextFileSize));
    }
    if (body.hasP12 !== undefined) {
      updates.push("has_p12 = ?");
      args.push(body.hasP12 ? 1 : 0);
    }
    if (body.signerName !== undefined || body.signer_name !== undefined) {
      updates.push("signer_name = ?");
      args.push(body.signerName ?? body.signer_name ?? null);
    }
    if (body.employeeHasP12 !== undefined || body.employee_has_p12 !== undefined) {
      const v = body.employeeHasP12 ?? body.employee_has_p12;
      updates.push("employee_has_p12 = ?");
      args.push(v ? 1 : 0);
    }
    if (body.employeeSignerName !== undefined || body.employee_signer_name !== undefined) {
      updates.push("employee_signer_name = ?");
      args.push(body.employeeSignerName ?? body.employee_signer_name ?? null);
    }
    if (body.supervisorHasP12 !== undefined || body.supervisor_has_p12 !== undefined) {
      const v = body.supervisorHasP12 ?? body.supervisor_has_p12;
      updates.push("supervisor_has_p12 = ?");
      args.push(v ? 1 : 0);
    }

    let forcedR2Provider = false;
    if (r2Fields.pdfR2Key !== undefined) {
      updates.push("pdf_r2_key = ?", "pdf_data = NULL");
      args.push(r2Fields.pdfR2Key);
      if (r2Fields.pdfR2Key) forcedR2Provider = true;
    }
    if (r2Fields.pdfR2Url !== undefined) {
      updates.push("pdf_r2_url = ?");
      args.push(r2Fields.pdfR2Url);
    }
    if (r2Fields.signatureR2Key !== undefined) {
      updates.push("signature_r2_key = ?", "signature_image = NULL");
      args.push(r2Fields.signatureR2Key);
      if (r2Fields.signatureR2Key) forcedR2Provider = true;
    }
    if (r2Fields.employeeSignatureR2Key !== undefined) {
      updates.push("employee_signature_r2_key = ?", "employee_signature_image = NULL");
      args.push(r2Fields.employeeSignatureR2Key);
      if (r2Fields.employeeSignatureR2Key) forcedR2Provider = true;
    }
    if (r2Fields.supervisorSignatureR2Key !== undefined) {
      updates.push("supervisor_signature_r2_key = ?", "supervisor_signature_image = NULL");
      args.push(r2Fields.supervisorSignatureR2Key);
      if (r2Fields.supervisorSignatureR2Key) forcedR2Provider = true;
    }

    if (forcedR2Provider) {
      updates.push("storage_provider = 'r2'");
    } else if (r2Fields.storageProvider !== undefined) {
      updates.push("storage_provider = ?");
      args.push(r2Fields.storageProvider);
    }

    args.push(id);
    await db.execute({
      sql: `UPDATE dtr_storage SET ${updates.join(", ")} WHERE id = ?`,
      args,
    });

    const replacedKeys: string[] = [];
    if (
      existingRow.pdf_r2_key &&
      r2Fields.pdfR2Key !== undefined &&
      String(existingRow.pdf_r2_key) !== (r2Fields.pdfR2Key || "")
    ) {
      replacedKeys.push(String(existingRow.pdf_r2_key));
    }
    if (
      existingRow.signature_r2_key &&
      r2Fields.signatureR2Key !== undefined &&
      String(existingRow.signature_r2_key) !== (r2Fields.signatureR2Key || "")
    ) {
      replacedKeys.push(String(existingRow.signature_r2_key));
    }
    if (
      existingRow.employee_signature_r2_key &&
      r2Fields.employeeSignatureR2Key !== undefined &&
      String(existingRow.employee_signature_r2_key) !== (r2Fields.employeeSignatureR2Key || "")
    ) {
      replacedKeys.push(String(existingRow.employee_signature_r2_key));
    }
    if (
      existingRow.supervisor_signature_r2_key &&
      r2Fields.supervisorSignatureR2Key !== undefined &&
      String(existingRow.supervisor_signature_r2_key) !== (r2Fields.supervisorSignatureR2Key || "")
    ) {
      replacedKeys.push(String(existingRow.supervisor_signature_r2_key));
    }
    if (replacedKeys.length > 0) {
      await cleanupUnusedDtrR2Keys(replacedKeys);
    }

    const updated = await db.execute({
      sql: `SELECT ${DTR_STORAGE_LEAN_FIELDS} FROM dtr_storage WHERE id = ?`,
      args: [id],
    });

    if (updated.rows.length === 0) {
      return res.status(404).json({ success: false, error: "Record not found" });
    }

    const formattedRecord = await formatDtrStorageRow(updated.rows[0], { includePdf: false });

    // Broadcast UPDATE realtime event to all connected browser clients & profiles
    broadcastDtrRealtimeEvent({
      type: "UPDATE",
      record: formattedRecord,
      id: formattedRecord.id,
    });

    return res.json({
      success: true,
      record: formattedRecord,
    });
  } catch (error: any) {
    return handleDtrRouteError(res, error, "Error updating dtr_storage record:");
  }
});

// DELETE /api/dtr-storage/:id - Delete record and clean up unreferenced R2 objects
dtrStorageRouter.delete("/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const existingRes = await db.execute({
      sql: `SELECT pdf_r2_key, signature_r2_key, employee_signature_r2_key, supervisor_signature_r2_key
            FROM dtr_storage WHERE id = ? LIMIT 1`,
      args: [id],
    });

    const candidateKeys: string[] = [];
    if (existingRes.rows.length > 0) {
      const row = existingRes.rows[0];
      for (const col of [
        row.pdf_r2_key,
        row.signature_r2_key,
        row.employee_signature_r2_key,
        row.supervisor_signature_r2_key,
      ]) {
        if (typeof col === "string" && col.trim()) {
          candidateKeys.push(col.trim());
        }
      }
    }

    await db.execute({
      sql: "DELETE FROM dtr_storage WHERE id = ?",
      args: [id],
    });

    const r2Cleanup =
      candidateKeys.length > 0
        ? await cleanupUnusedDtrR2Keys(candidateKeys)
        : { deleted: [], retained: [] };

    // Broadcast DELETE realtime event to all connected browser clients & profiles
    broadcastDtrRealtimeEvent({
      type: "DELETE",
      id,
    });

    return res.json({
      success: true,
      message: "DTR storage record deleted successfully",
      r2Cleanup,
    });
  } catch (error: any) {
    return handleDtrRouteError(res, error, "Error deleting dtr_storage record:");
  }
});
