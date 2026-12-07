import { Router, Request, Response } from "express";
import { db } from "../db.js";
import {
  R2StorageError,
  buildObjectKey,
  createPresignedDownloadUrl,
  deleteObject,
  isR2Configured,
  normalizeR2Url,
  putObjectBuffer,
  requireR2Config,
  validateObjectKey,
} from "../services/r2Storage.js";

export const signingWorkspaceRouter = Router();

// Connected clients for Realtime SSE across all browser tabs
const sseClients = new Set<Response>();

export function broadcastSigningWorkspaceEvent(event: {
  type: "INSERT" | "UPDATE" | "DELETE" | "BULK_DELETE" | "BATCH";
  record?: any;
  id?: string;
  ids?: string[];
  batchCount?: number;
}) {
  let eventToSend = event;
  if (
    event.record &&
    (event.record.pdfDataUrl ||
      event.record.pdf_data ||
      (typeof event.record.signatureImage === "string" &&
        event.record.signatureImage.startsWith("data:")))
  ) {
    const { pdfDataUrl, pdf_data, signatureImage, ...leanRecord } = event.record;
    eventToSend = { ...event, record: leanRecord };
  }
  const payload = `data: ${JSON.stringify(eventToSend)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

function handleSigningWorkspaceError(res: Response, error: unknown, context: string) {
  if (error instanceof R2StorageError) {
    return res.status(error.statusCode).json({
      success: false,
      error: error.message,
      ...(error.missingVars ? { missingVars: error.missingVars } : {}),
    });
  }
  console.error(context, error);
  return res.status(500).json({
    success: false,
    error: (error as any)?.message || context,
  });
}

function validateSigningR2Key(rawKey: unknown, fieldName: string): string | null {
  if (rawKey === undefined || rawKey === null || String(rawKey).trim() === "") {
    return null;
  }
  const key = validateObjectKey(rawKey);
  if (key.startsWith("p12/")) {
    throw new R2StorageError(
      `Invalid ${fieldName}: private 'p12/' keys are forbidden in signing workspace.`,
      403
    );
  }
  return key;
}

function validateOptionalR2Url(rawUrl: unknown, fieldName: string): string | null {
  if (rawUrl === undefined || rawUrl === null || String(rawUrl).trim() === "") {
    return null;
  }
  if (typeof rawUrl !== "string") {
    throw new R2StorageError(`Invalid ${fieldName}: must be a URL string.`, 400);
  }
  const normalized = normalizeR2Url(rawUrl);
  if (!normalized) {
    throw new R2StorageError(`Invalid ${fieldName}: must be a valid http(s) URL.`, 400);
  }
  return normalized;
}

function normalizeStorageProvider(rawProvider: unknown, hasR2Key: boolean): "r2" | "turso" | null {
  if (hasR2Key) return "r2";
  if (rawProvider === undefined || rawProvider === null || String(rawProvider).trim() === "") {
    return null;
  }
  const normalized = String(rawProvider).trim().toLowerCase();
  if (normalized === "r2" || normalized === "cloudflare-r2") return "r2";
  if (normalized === "turso") return "turso";
  throw new R2StorageError(`Invalid storageProvider "${rawProvider}".`, 400);
}

function parseDataUrlToBuffer(
  raw: unknown,
  defaultMime = "application/pdf"
): { buffer: Buffer; contentType: string } | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || /^(https?:|blob:)/i.test(trimmed)) return null;
  if (/^(dtr-pdfs|signing-workspace|signatures|p12|assets)\//i.test(trimmed)) return null;

  const dataUrlMatch = trimmed.match(/^data:([^;,]+)(?:;[^,]*)?;base64,([A-Za-z0-9+/=\s]+)$/i);
  if (dataUrlMatch) {
    let mime = dataUrlMatch[1].trim().toLowerCase();
    if (mime === "image/jpg") mime = "image/jpeg";
    if (mime === "application/octet-stream") {
      mime = defaultMime;
    }
    const cleanB64 = dataUrlMatch[2].replace(/\s+/g, "");
    const buffer = Buffer.from(cleanB64, "base64");
    if (buffer.byteLength === 0) return null;
    return { buffer, contentType: mime };
  }

  if (trimmed.startsWith("data:")) {
    return null;
  }

  const compact = trimmed.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/=]+$/.test(compact)) return null;
  const buffer = Buffer.from(compact, "base64");
  if (buffer.byteLength === 0) return null;

  if (defaultMime.startsWith("image/")) {
    if (buffer.length >= 4 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
      return { buffer, contentType: "image/png" };
    }
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return { buffer, contentType: "image/jpeg" };
    }
    if (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
      buffer.subarray(8, 12).toString("ascii") === "WEBP"
    ) {
      return { buffer, contentType: "image/webp" };
    }
    return null;
  }

  return { buffer, contentType: defaultMime };
}

function extensionForMime(mime: string, fallback = "png"): string {
  switch (mime.toLowerCase()) {
    case "image/png":
      return "png";
    case "image/jpeg":
      return "jpg";
    case "image/webp":
      return "webp";
    case "application/pdf":
      return "pdf";
    default:
      return fallback;
  }
}

async function tryPresignDownloadUrl(
  rawKey?: string | null,
  downloadFilename?: string
): Promise<string | null> {
  if (!rawKey) return null;
  try {
    const key = validateObjectKey(rawKey);
    if (key.startsWith("p12/") || !isR2Configured()) {
      return null;
    }
    const { downloadUrl } = await createPresignedDownloadUrl({ key, downloadFilename });
    return downloadUrl;
  } catch {
    return null;
  }
}

async function isR2KeyReferenced(key: string): Promise<boolean> {
  const [swRef, dtrRef, genRef] = await Promise.all([
    db.execute({
      sql: `SELECT 1 FROM signing_workspace_documents
            WHERE pdf_r2_key = ? OR signature_r2_key = ? LIMIT 1`,
      args: [key, key],
    }),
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
      sql: `SELECT 1 FROM dtr_generator WHERE signature_r2_key = ? OR p12_r2_key = ? LIMIT 1`,
      args: [key, key],
    }),
  ]);
  return swRef.rows.length > 0 || dtrRef.rows.length > 0 || genRef.rows.length > 0;
}

async function cleanupUnreferencedR2Keys(
  rawKeys: Iterable<string | null | undefined>
): Promise<{ deleted: string[]; retained: string[] }> {
  const keys = new Set<string>();
  for (const rawKey of rawKeys) {
    if (typeof rawKey === "string" && rawKey.trim()) {
      keys.add(rawKey.trim());
    }
  }
  if (keys.size === 0 || !isR2Configured()) {
    return { deleted: [], retained: Array.from(keys) };
  }

  const deleted: string[] = [];
  const retained: string[] = [];

  for (const rawKey of keys) {
    let key: string;
    try {
      key = validateObjectKey(rawKey);
    } catch {
      continue;
    }
    if (key.startsWith("p12/")) {
      retained.push(key);
      continue;
    }

    try {
      if (await isR2KeyReferenced(key)) {
        retained.push(key);
        continue;
      }
      await deleteObject(key);
      deleted.push(key);
    } catch (err) {
      console.warn(`[signing-workspace] Failed deleting R2 object "${key}":`, err);
      retained.push(key);
    }
  }

  return { deleted, retained };
}

async function offloadPdfAndSignatureToR2(input: {
  id: string;
  fileName: string;
  isPdfDoc: boolean;
  pdfR2Key: unknown;
  pdfR2Url: unknown;
  pdfData: unknown;
  signatureR2Key: unknown;
  signatureImage: unknown;
  storageProvider: unknown;
}): Promise<{
  pdfR2Key: string | null;
  pdfR2Url: string | null;
  pdfData: string | null;
  signatureR2Key: string | null;
  signatureImage: string | null;
  storageProvider: "r2" | "turso" | null;
}> {
  const validatedPdfR2Key = validateSigningR2Key(input.pdfR2Key, "pdfR2Key");
  const validatedSignatureR2Key = validateSigningR2Key(input.signatureR2Key, "signatureR2Key");
  const validatedPdfR2Url = validateOptionalR2Url(input.pdfR2Url, "pdfR2Url");
  const explicitProvider = normalizeStorageProvider(
    input.storageProvider,
    Boolean(validatedPdfR2Key || validatedSignatureR2Key)
  );

  const hasPdfData =
    typeof input.pdfData === "string" && input.pdfData.trim().length > 0;
  const hasSigImage =
    typeof input.signatureImage === "string" && input.signatureImage.trim().length > 0;
  const sigIsDataOrBase64 =
    hasSigImage &&
    !/^(https?:|blob:|dtr-pdfs\/|signing-workspace\/|signatures\/|p12\/|assets\/)/i.test(
      String(input.signatureImage).trim()
    );

  if (
    validatedPdfR2Key ||
    validatedSignatureR2Key ||
    explicitProvider === "r2" ||
    (!validatedPdfR2Key && hasPdfData) ||
    (!validatedSignatureR2Key && sigIsDataOrBase64)
  ) {
    requireR2Config();
  }

  let finalPdfR2Key: string | null = validatedPdfR2Key;
  let finalPdfR2Url: string | null = validatedPdfR2Url;
  let finalPdfData: string | null = null;
  let finalSignatureR2Key: string | null = validatedSignatureR2Key;
  let finalSignatureImage: string | null = null;
  let finalStorageProvider: "r2" | "turso" | null = explicitProvider;

  if (!finalPdfR2Key && hasPdfData) {
    const parsed = parseDataUrlToBuffer(input.pdfData, "application/pdf");
    if (!parsed) {
      throw new R2StorageError(
        "Invalid pdfDataUrl: expected valid base64 PDF payload.",
        400
      );
    }
    const targetKey = buildObjectKey("signing-workspace", input.fileName || "Document.pdf", input.id);
    const putRes = await putObjectBuffer({
      key: targetKey,
      body: parsed.buffer,
      contentType: parsed.contentType,
    });
    finalPdfR2Key = putRes.key;
    finalPdfR2Url = putRes.publicUrl;
    finalPdfData = null;
    finalStorageProvider = "r2";
  } else if (finalPdfR2Key) {
    finalPdfData = null;
    finalStorageProvider = "r2";
  }

  if (!finalSignatureR2Key && sigIsDataOrBase64) {
    const parsedSig = parseDataUrlToBuffer(input.signatureImage, "image/png");
    if (!parsedSig) {
      throw new R2StorageError("Invalid signatureImage data URL.", 400);
    }
    const sigKey = buildObjectKey(
      "signatures",
      `${input.id}-signature.${extensionForMime(parsedSig.contentType)}`,
      input.id
    );
    const putSig = await putObjectBuffer({
      key: sigKey,
      body: parsedSig.buffer,
      contentType: parsedSig.contentType,
    });
    finalSignatureR2Key = putSig.key;
    finalSignatureImage = null;
    finalStorageProvider = "r2";
  } else if (finalSignatureR2Key) {
    finalSignatureImage = null;
    finalStorageProvider = "r2";
  }

  return {
    pdfR2Key: finalPdfR2Key,
    pdfR2Url: finalPdfR2Url,
    pdfData: finalPdfData,
    signatureR2Key: finalSignatureR2Key,
    signatureImage: finalSignatureImage,
    storageProvider: finalStorageProvider,
  };
}

// GET /api/signing-workspace/events - Realtime SSE stream
signingWorkspaceRouter.get("/events", (req: Request, res: Response) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  sseClients.add(res);
  res.write(`data: ${JSON.stringify({ type: "CONNECTED", timestamp: new Date().toISOString() })}\n\n`);

  const heartbeat = setInterval(() => {
    try {
      res.write(": heartbeat\n\n");
    } catch {
      clearInterval(heartbeat);
      sseClients.delete(res);
    }
  }, 15000);

  req.on("close", () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  });
});

async function formatSigningDocRowAsync(row: any, includePdf = false) {
  let requiredSigners: string[] = [];
  try {
    if (row.required_signers) {
      requiredSigners = JSON.parse(row.required_signers);
    }
  } catch {}

  let signers: any[] = [];
  try {
    if (row.signers_matrix) {
      signers = JSON.parse(row.signers_matrix);
    }
  } catch {}

  let scannedInfo: any = null;
  try {
    if (row.scanned_info) {
      scannedInfo = JSON.parse(row.scanned_info);
    }
  } catch {}

  const pdfR2Key = row.pdf_r2_key ? String(row.pdf_r2_key) : null;
  const pdfR2Url = row.pdf_r2_url ? String(row.pdf_r2_url) : null;
  const signatureR2Key = row.signature_r2_key ? String(row.signature_r2_key) : null;

  const rawProvider = row.storage_provider ? String(row.storage_provider).trim().toLowerCase() : "";
  const isR2Row =
    rawProvider === "r2" ||
    rawProvider === "cloudflare-r2" ||
    Boolean(pdfR2Key || signatureR2Key);
  const storageProvider: "r2" | "turso" = isR2Row ? "r2" : "turso";

  const [presignedPdfUrl, signatureUrl] = await Promise.all([
    tryPresignDownloadUrl(pdfR2Key),
    tryPresignDownloadUrl(signatureR2Key),
  ]);
  const pdfUrl = pdfR2Key ? (presignedPdfUrl ?? pdfR2Url) : null;

  return {
    id: String(row.id),
    fileName: String(row.file_name || "Document.pdf"),
    fileSize: String(row.file_size || ""),
    uploadedAt: row.uploaded_at || row.created_at,
    uploadedBy: row.uploaded_by || "System",
    status: row.status || "pending",
    targetPersonnel: row.target_personnel || "PERSONNEL",
    requiredSigners,
    signers,
    scannedInfo,
    pdfR2Key,
    pdfR2Url,
    pdfUrl,
    pdfDataUrl: includePdf && !isR2Row && !pdfR2Key ? (row.pdf_data || undefined) : undefined,
    province: row.province || "Regional Office",
    sectionDivision: row.section_division || "Regional Office V",
    notes: row.notes || "",
    hasP12: Boolean(row.has_p12),
    signatureR2Key,
    signatureUrl,
    signatureImage: !signatureR2Key ? (row.signature_image || undefined) : undefined,
    storageProvider,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// 1. GET /api/signing-workspace - List all documents (supports query filters)
signingWorkspaceRouter.get("/", async (req: Request, res: Response) => {
  try {
    const { status, target_personnel, search } = req.query;
    const includePdf = req.query.include_pdf === "true";
    const pdfField = includePdf
      ? "CASE WHEN (pdf_r2_key IS NULL OR pdf_r2_key = '') AND LOWER(COALESCE(storage_provider, '')) NOT IN ('r2', 'cloudflare-r2') THEN pdf_data ELSE NULL END AS pdf_data,"
      : "";

    let sql = `SELECT
      id, file_name, file_size, uploaded_at, uploaded_by,
      status, target_personnel, required_signers, signers_matrix, scanned_info, ${pdfField}
      pdf_r2_key, pdf_r2_url, signature_r2_key, storage_provider,
      province, section_division, notes, has_p12, signature_image,
      created_at, updated_at
    FROM signing_workspace_documents`;

    const args: any[] = [];
    const conditions: string[] = [];

    if (status && status !== "All") {
      conditions.push("status = ?");
      args.push(String(status));
    }

    if (target_personnel) {
      conditions.push("(target_personnel LIKE ? OR file_name LIKE ?)");
      const q = `%${String(target_personnel).trim()}%`;
      args.push(q, q);
    }

    if (search) {
      const q = `%${String(search).trim()}%`;
      conditions.push(
        "(file_name LIKE ? OR target_personnel LIKE ? OR uploaded_by LIKE ? OR notes LIKE ?)"
      );
      args.push(q, q, q, q);
    }

    if (conditions.length > 0) {
      sql += " WHERE " + conditions.join(" AND ");
    }

    sql += " ORDER BY COALESCE(uploaded_at, created_at) DESC, created_at DESC, id DESC";

    const result = await db.execute({ sql, args });
    const documents = await Promise.all(
      result.rows.map((r) => formatSigningDocRowAsync(r, includePdf))
    );
    return res.json({ success: true, documents });
  } catch (error: any) {
    console.error("Error fetching signing workspace documents:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// 2. GET /api/signing-workspace/:id - Get single document with R2 presigned URL or legacy PDF
signingWorkspaceRouter.get("/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const result = await db.execute({
      sql: `SELECT * FROM signing_workspace_documents WHERE id = ? LIMIT 1`,
      args: [id],
    });

    if (result.rows.length === 0) {
      // Check legacy/mirrored dtr_storage if not in signing_workspace_documents
      try {
        const dtrRes = await db.execute({
          sql: `SELECT * FROM dtr_storage WHERE id = ? LIMIT 1`,
          args: [id],
        });
        if (dtrRes.rows.length > 0) {
          const dtrRow = dtrRes.rows[0];
          const dtrPdfR2Key = dtrRow.pdf_r2_key ? String(dtrRow.pdf_r2_key) : null;
          const dtrPdfR2Url = dtrRow.pdf_r2_url ? String(dtrRow.pdf_r2_url) : null;
          const dtrSigR2Key = dtrRow.signature_r2_key
            ? String(dtrRow.signature_r2_key)
            : dtrRow.employee_signature_r2_key
              ? String(dtrRow.employee_signature_r2_key)
              : null;

          const [presignedPdfUrl, signatureUrl] = await Promise.all([
            tryPresignDownloadUrl(dtrPdfR2Key),
            tryPresignDownloadUrl(dtrSigR2Key),
          ]);
          const rawProvider = dtrRow.storage_provider
            ? String(dtrRow.storage_provider).trim().toLowerCase()
            : "";
          const isR2 =
            rawProvider === "r2" ||
            rawProvider === "cloudflare-r2" ||
            Boolean(dtrPdfR2Key || dtrSigR2Key);

          const restoredDoc = {
            id: String(dtrRow.id),
            fileName: String(dtrRow.pdf_filename || "Document.pdf"),
            fileSize: String(dtrRow.pdf_filesize || ""),
            uploadedAt: dtrRow.submitted_date || dtrRow.created_at,
            uploadedBy: dtrRow.employee_name || "System",
            status: dtrRow.status || "pending",
            targetPersonnel: dtrRow.employee_name || "PERSONNEL",
            requiredSigners: [dtrRow.employee_name || "PERSONNEL"],
            signers: [],
            scannedInfo: null,
            pdfR2Key: dtrPdfR2Key,
            pdfR2Url: dtrPdfR2Url,
            pdfUrl: dtrPdfR2Key ? (presignedPdfUrl ?? dtrPdfR2Url) : null,
            pdfDataUrl: !isR2 && !dtrPdfR2Key ? (dtrRow.pdf_data || undefined) : undefined,
            province: dtrRow.province || "Regional Office",
            sectionDivision: dtrRow.section_division || "Regional Office V",
            notes: dtrRow.remarks || "",
            hasP12: Boolean(dtrRow.has_p12),
            signatureR2Key: dtrSigR2Key,
            signatureUrl,
            signatureImage: dtrSigR2Key
              ? undefined
              : dtrRow.signature_image || dtrRow.employee_signature_image || undefined,
            storageProvider: isR2 ? ("r2" as const) : ("turso" as const),
          };
          return res.json({ success: true, document: restoredDoc });
        }
      } catch {}
      return res.status(404).json({ success: false, error: "Document not found" });
    }

    const document = await formatSigningDocRowAsync(result.rows[0], true);

    // If PDF reference/binary is missing in signing_workspace_documents, attempt fallback to dtr_storage and self-heal
    if (!document.pdfR2Key && !document.pdfDataUrl) {
      try {
        const dtrFallback = await db.execute({
          sql: `SELECT pdf_r2_key, pdf_r2_url, pdf_data, signature_r2_key, signature_image, storage_provider
                FROM dtr_storage WHERE id = ? LIMIT 1`,
          args: [id],
        });
        if (dtrFallback.rows.length > 0) {
          const dtrRow = dtrFallback.rows[0];
          if (dtrRow.pdf_r2_key) {
            const recoveredKey = String(dtrRow.pdf_r2_key);
            const recoveredUrl = dtrRow.pdf_r2_url ? String(dtrRow.pdf_r2_url) : null;
            document.pdfR2Key = recoveredKey;
            document.pdfR2Url = recoveredUrl;
            document.pdfUrl = (await tryPresignDownloadUrl(recoveredKey)) ?? recoveredUrl;
            document.storageProvider = "r2";
            document.pdfDataUrl = undefined;
            db.execute({
              sql: `UPDATE signing_workspace_documents SET pdf_r2_key = ?, pdf_r2_url = ?, storage_provider = 'r2' WHERE id = ?`,
              args: [recoveredKey, recoveredUrl, id],
            }).catch(() => {});
          } else if (dtrRow.pdf_data && String(dtrRow.pdf_data).length > 0) {
            const recoveredPdf = String(dtrRow.pdf_data);
            document.pdfDataUrl = recoveredPdf;
            db.execute({
              sql: `UPDATE signing_workspace_documents SET pdf_data = ? WHERE id = ?`,
              args: [recoveredPdf, id],
            }).catch(() => {});
          }

          if (!document.signatureR2Key && !document.signatureImage && dtrRow.signature_r2_key) {
            document.signatureR2Key = String(dtrRow.signature_r2_key);
            document.signatureUrl = await tryPresignDownloadUrl(document.signatureR2Key);
          }
        }
      } catch {}
    }

    return res.json({ success: true, document });
  } catch (error: any) {
    console.error("Error fetching document:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// 3. POST /api/signing-workspace - Create or Upsert single document
signingWorkspaceRouter.post("/", async (req: Request, res: Response) => {
  try {
    const body = req.body;
    const id = String(body.id || `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
    const fileName = String(body.fileName || body.file_name || body.pdfFileName || "Document.pdf");
    const fileSize = String(body.fileSize || body.file_size || body.pdfFileSize || "");
    const uploadedAt = body.uploadedAt || body.uploaded_at || null;
    const uploadedBy = String(body.uploadedBy || body.uploaded_by || "System");
    const status = String(body.status || "pending");
    const targetPersonnel = String(
      body.targetPersonnel || body.target_personnel || body.employeeName || "PERSONNEL"
    );
    const requiredSignersStr = JSON.stringify(body.requiredSigners || body.required_signers || []);
    const signersMatrixStr = JSON.stringify(body.signers || body.signers_matrix || []);
    const scannedInfoStr =
      body.scannedInfo || body.scanned_info
        ? JSON.stringify(body.scannedInfo || body.scanned_info)
        : null;
    const pdfData = body.pdfDataUrl || body.pdf_data || body.pdfData || null;
    const province = String(body.province || "Regional Office");
    const sectionDivision = String(
      body.sectionDivision || body.section_division || "Regional Office V"
    );
    const notes = String(body.notes || "");
    const hasP12 = body.hasP12 || body.has_p12 ? 1 : 0;
    const signatureImage = body.signatureImage || body.signature_image || null;
    const rawPdfR2Key = body.pdfR2Key ?? body.pdf_r2_key;
    const rawPdfR2Url = body.pdfR2Url ?? body.pdf_r2_url;
    const rawSignatureR2Key = body.signatureR2Key ?? body.signature_r2_key;
    const rawStorageProvider = body.storageProvider ?? body.storage_provider;

    // Validate incoming R2 keys/URLs BEFORE .pdf & config checks (400 / 403)
    const validatedPdfR2Key = validateSigningR2Key(rawPdfR2Key, "pdfR2Key");
    validateSigningR2Key(rawSignatureR2Key, "signatureR2Key");
    validateOptionalR2Url(rawPdfR2Url, "pdfR2Url");
    normalizeStorageProvider(rawStorageProvider, Boolean(validatedPdfR2Key));

    const existingRes = await db.execute({
      sql: `SELECT id, pdf_data, pdf_r2_key, signature_r2_key FROM signing_workspace_documents WHERE id = ? LIMIT 1`,
      args: [id],
    });
    const existingRow = existingRes.rows.length > 0 ? existingRes.rows[0] : null;

    // Strict validation: Require either pdfR2Key, binary pdfDataUrl, or existing PDF reference/data
    const isPdfDoc = fileName.toLowerCase().endsWith(".pdf");
    const hasIncomingPdfBinary = typeof pdfData === "string" && pdfData.trim().length >= 50;
    const hasExistingPdf = Boolean(existingRow?.pdf_r2_key || existingRow?.pdf_data);
    if (isPdfDoc && !validatedPdfR2Key && !hasIncomingPdfBinary && !hasExistingPdf) {
      return res.status(400).json({
        success: false,
        error:
          "A valid pdfR2Key or binary PDF stream (pdfDataUrl) is required when registering a new PDF document.",
      });
    }

    const r2Result = await offloadPdfAndSignatureToR2({
      id,
      fileName,
      isPdfDoc,
      pdfR2Key: rawPdfR2Key,
      pdfR2Url: rawPdfR2Url,
      pdfData,
      signatureR2Key: rawSignatureR2Key,
      signatureImage,
      storageProvider: rawStorageProvider,
    });

    await db.execute({
      sql: `INSERT INTO signing_workspace_documents (
        id, file_name, file_size, uploaded_at, uploaded_by, status, target_personnel,
        required_signers, signers_matrix, scanned_info, pdf_data,
        pdf_r2_key, pdf_r2_url, signature_r2_key, storage_provider,
        province, section_division, notes, has_p12, signature_image,
        created_at, updated_at
      ) VALUES (?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT(id) DO UPDATE SET
        file_name = excluded.file_name,
        file_size = excluded.file_size,
        uploaded_at = COALESCE(excluded.uploaded_at, signing_workspace_documents.uploaded_at),
        status = excluded.status,
        target_personnel = excluded.target_personnel,
        required_signers = excluded.required_signers,
        signers_matrix = excluded.signers_matrix,
        scanned_info = COALESCE(excluded.scanned_info, signing_workspace_documents.scanned_info),
        pdf_r2_key = COALESCE(excluded.pdf_r2_key, signing_workspace_documents.pdf_r2_key),
        pdf_r2_url = CASE
          WHEN excluded.pdf_r2_key IS NOT NULL AND excluded.pdf_r2_key != '' THEN excluded.pdf_r2_url
          ELSE COALESCE(excluded.pdf_r2_url, signing_workspace_documents.pdf_r2_url)
        END,
        pdf_data = CASE
          WHEN excluded.pdf_r2_key IS NOT NULL AND excluded.pdf_r2_key != '' THEN NULL
          WHEN excluded.pdf_data IS NOT NULL AND length(excluded.pdf_data) > 0 THEN excluded.pdf_data
          ELSE signing_workspace_documents.pdf_data
        END,
        signature_r2_key = COALESCE(excluded.signature_r2_key, signing_workspace_documents.signature_r2_key),
        signature_image = CASE
          WHEN excluded.signature_r2_key IS NOT NULL AND excluded.signature_r2_key != '' THEN NULL
          ELSE COALESCE(excluded.signature_image, signing_workspace_documents.signature_image)
        END,
        storage_provider = CASE
          WHEN (excluded.pdf_r2_key IS NOT NULL AND excluded.pdf_r2_key != '')
            OR (excluded.signature_r2_key IS NOT NULL AND excluded.signature_r2_key != '')
            OR LOWER(COALESCE(excluded.storage_provider, '')) IN ('r2', 'cloudflare-r2') THEN 'r2'
          ELSE COALESCE(signing_workspace_documents.storage_provider, excluded.storage_provider, 'turso')
        END,
        province = excluded.province,
        section_division = excluded.section_division,
        notes = excluded.notes,
        has_p12 = excluded.has_p12,
        updated_at = CURRENT_TIMESTAMP`,
      args: [
        id,
        fileName,
        fileSize,
        uploadedAt,
        uploadedBy,
        status,
        targetPersonnel,
        requiredSignersStr,
        signersMatrixStr,
        scannedInfoStr,
        r2Result.pdfData,
        r2Result.pdfR2Key,
        r2Result.pdfR2Url,
        r2Result.signatureR2Key,
        r2Result.storageProvider ?? "turso",
        province,
        sectionDivision,
        notes,
        hasP12,
        r2Result.signatureImage,
      ],
    });

    if (existingRow) {
      const displacedKeys: string[] = [];
      if (
        existingRow.pdf_r2_key &&
        r2Result.pdfR2Key &&
        String(existingRow.pdf_r2_key) !== r2Result.pdfR2Key
      ) {
        displacedKeys.push(String(existingRow.pdf_r2_key));
      }
      if (
        existingRow.signature_r2_key &&
        r2Result.signatureR2Key &&
        String(existingRow.signature_r2_key) !== r2Result.signatureR2Key
      ) {
        displacedKeys.push(String(existingRow.signature_r2_key));
      }
      if (displacedKeys.length > 0) {
        await cleanupUnreferencedR2Keys(displacedKeys);
      }
    }

    const savedRes = await db.execute({
      sql: `SELECT * FROM signing_workspace_documents WHERE id = ? LIMIT 1`,
      args: [id],
    });
    const savedDoc =
      savedRes.rows.length > 0
        ? await formatSigningDocRowAsync(savedRes.rows[0], false)
        : {
            id,
            fileName,
            fileSize,
            uploadedAt: uploadedAt || new Date().toISOString(),
            uploadedBy,
            status,
            targetPersonnel,
            requiredSigners: JSON.parse(requiredSignersStr),
            signers: JSON.parse(signersMatrixStr),
            notes,
            pdfR2Key: r2Result.pdfR2Key,
            pdfR2Url: r2Result.pdfR2Url,
            pdfUrl: await tryPresignDownloadUrl(r2Result.pdfR2Key),
            signatureR2Key: r2Result.signatureR2Key,
            signatureUrl: await tryPresignDownloadUrl(r2Result.signatureR2Key),
            storageProvider: r2Result.storageProvider ?? "turso",
          };

    broadcastSigningWorkspaceEvent({ type: "INSERT", record: savedDoc });
    return res.json({ success: true, document: savedDoc });
  } catch (error: any) {
    return handleSigningWorkspaceError(res, error, "Error saving document:");
  }
});

// 4. POST /api/signing-workspace/batch - Micro-batch insertion/update
signingWorkspaceRouter.post("/batch", async (req: Request, res: Response) => {
  try {
    const { documents } = req.body;
    if (!Array.isArray(documents) || documents.length === 0) {
      return res.status(400).json({ success: false, error: "Empty or invalid documents array" });
    }

    const savedRecords: any[] = [];
    for (const doc of documents) {
      const id = String(doc.id || `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
      const fileName = String(doc.fileName || doc.file_name || doc.pdfFileName || "Document.pdf");
      const fileSize = String(doc.fileSize || doc.file_size || doc.pdfFileSize || "");
      const uploadedAt = doc.uploadedAt || doc.uploaded_at || null;
      const uploadedBy = String(doc.uploadedBy || doc.uploaded_by || "System");
      const status = String(doc.status || "pending");
      const targetPersonnel = String(
        doc.targetPersonnel || doc.target_personnel || doc.employeeName || "PERSONNEL"
      );
      const requiredSignersStr = JSON.stringify(doc.requiredSigners || doc.required_signers || []);
      const signersMatrixStr = JSON.stringify(doc.signers || doc.signers_matrix || []);
      const scannedInfoStr =
        doc.scannedInfo || doc.scanned_info
          ? JSON.stringify(doc.scannedInfo || doc.scanned_info)
          : null;
      const pdfData = doc.pdfDataUrl || doc.pdf_data || doc.pdfData || null;
      const province = String(doc.province || "Regional Office");
      const sectionDivision = String(
        doc.sectionDivision || doc.section_division || "Regional Office V"
      );
      const notes = String(doc.notes || "");
      const hasP12 = doc.hasP12 || doc.has_p12 ? 1 : 0;
      const signatureImage = doc.signatureImage || doc.signature_image || null;
      const rawPdfR2Key = doc.pdfR2Key ?? doc.pdf_r2_key;
      const rawPdfR2Url = doc.pdfR2Url ?? doc.pdf_r2_url;
      const rawSignatureR2Key = doc.signatureR2Key ?? doc.signature_r2_key;
      const rawStorageProvider = doc.storageProvider ?? doc.storage_provider;

      const validatedPdfR2Key = validateSigningR2Key(rawPdfR2Key, "pdfR2Key");
      validateSigningR2Key(rawSignatureR2Key, "signatureR2Key");
      validateOptionalR2Url(rawPdfR2Url, "pdfR2Url");
      normalizeStorageProvider(rawStorageProvider, Boolean(validatedPdfR2Key));

      const existingRes = await db.execute({
        sql: `SELECT id, pdf_data, pdf_r2_key, signature_r2_key FROM signing_workspace_documents WHERE id = ? LIMIT 1`,
        args: [id],
      });
      const existingRow = existingRes.rows.length > 0 ? existingRes.rows[0] : null;

      // Strict validation: Skip batch item if new PDF document has neither pdfR2Key nor binary PDF data
      const isPdfDoc = fileName.toLowerCase().endsWith(".pdf");
      const hasIncomingPdfBinary = typeof pdfData === "string" && pdfData.trim().length >= 50;
      const hasExistingPdf = Boolean(existingRow?.pdf_r2_key || existingRow?.pdf_data);
      if (isPdfDoc && !validatedPdfR2Key && !hasIncomingPdfBinary && !hasExistingPdf) {
        console.warn(
          `[signing-workspace] Skipping batch insert for ${fileName} (${id}) - missing pdfR2Key and binary PDF stream`
        );
        continue;
      }

      const r2Result = await offloadPdfAndSignatureToR2({
        id,
        fileName,
        isPdfDoc,
        pdfR2Key: rawPdfR2Key,
        pdfR2Url: rawPdfR2Url,
        pdfData,
        signatureR2Key: rawSignatureR2Key,
        signatureImage,
        storageProvider: rawStorageProvider,
      });

      await db.execute({
        sql: `INSERT INTO signing_workspace_documents (
          id, file_name, file_size, uploaded_at, uploaded_by, status, target_personnel,
          required_signers, signers_matrix, scanned_info, pdf_data,
          pdf_r2_key, pdf_r2_url, signature_r2_key, storage_provider,
          province, section_division, notes, has_p12, signature_image,
          created_at, updated_at
        ) VALUES (?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        ON CONFLICT(id) DO UPDATE SET
          file_name = excluded.file_name,
          file_size = excluded.file_size,
          uploaded_at = COALESCE(excluded.uploaded_at, signing_workspace_documents.uploaded_at),
          status = excluded.status,
          target_personnel = excluded.target_personnel,
          required_signers = excluded.required_signers,
          signers_matrix = excluded.signers_matrix,
          scanned_info = COALESCE(excluded.scanned_info, signing_workspace_documents.scanned_info),
          pdf_r2_key = COALESCE(excluded.pdf_r2_key, signing_workspace_documents.pdf_r2_key),
          pdf_r2_url = CASE
            WHEN excluded.pdf_r2_key IS NOT NULL AND excluded.pdf_r2_key != '' THEN excluded.pdf_r2_url
            ELSE COALESCE(excluded.pdf_r2_url, signing_workspace_documents.pdf_r2_url)
          END,
          pdf_data = CASE
            WHEN excluded.pdf_r2_key IS NOT NULL AND excluded.pdf_r2_key != '' THEN NULL
            WHEN excluded.pdf_data IS NOT NULL AND length(excluded.pdf_data) > 0 THEN excluded.pdf_data
            ELSE signing_workspace_documents.pdf_data
          END,
          signature_r2_key = COALESCE(excluded.signature_r2_key, signing_workspace_documents.signature_r2_key),
          signature_image = CASE
            WHEN excluded.signature_r2_key IS NOT NULL AND excluded.signature_r2_key != '' THEN NULL
            ELSE COALESCE(excluded.signature_image, signing_workspace_documents.signature_image)
          END,
          storage_provider = CASE
            WHEN (excluded.pdf_r2_key IS NOT NULL AND excluded.pdf_r2_key != '')
              OR (excluded.signature_r2_key IS NOT NULL AND excluded.signature_r2_key != '')
              OR LOWER(COALESCE(excluded.storage_provider, '')) IN ('r2', 'cloudflare-r2') THEN 'r2'
            ELSE COALESCE(signing_workspace_documents.storage_provider, excluded.storage_provider, 'turso')
          END,
          province = excluded.province,
          section_division = excluded.section_division,
          notes = excluded.notes,
          has_p12 = excluded.has_p12,
          updated_at = CURRENT_TIMESTAMP`,
        args: [
          id,
          fileName,
          fileSize,
          uploadedAt,
          uploadedBy,
          status,
          targetPersonnel,
          requiredSignersStr,
          signersMatrixStr,
          scannedInfoStr,
          r2Result.pdfData,
          r2Result.pdfR2Key,
          r2Result.pdfR2Url,
          r2Result.signatureR2Key,
          r2Result.storageProvider ?? "turso",
          province,
          sectionDivision,
          notes,
          hasP12,
          r2Result.signatureImage,
        ],
      });

      if (existingRow) {
        const displacedKeys: string[] = [];
        if (
          existingRow.pdf_r2_key &&
          r2Result.pdfR2Key &&
          String(existingRow.pdf_r2_key) !== r2Result.pdfR2Key
        ) {
          displacedKeys.push(String(existingRow.pdf_r2_key));
        }
        if (
          existingRow.signature_r2_key &&
          r2Result.signatureR2Key &&
          String(existingRow.signature_r2_key) !== r2Result.signatureR2Key
        ) {
          displacedKeys.push(String(existingRow.signature_r2_key));
        }
        if (displacedKeys.length > 0) {
          await cleanupUnreferencedR2Keys(displacedKeys);
        }
      }

      const [pdfUrl, signatureUrl] = await Promise.all([
        tryPresignDownloadUrl(r2Result.pdfR2Key),
        tryPresignDownloadUrl(r2Result.signatureR2Key),
      ]);

      savedRecords.push({
        id,
        fileName,
        status,
        uploadedAt: uploadedAt || new Date().toISOString(),
        pdfR2Key: r2Result.pdfR2Key,
        pdfR2Url: r2Result.pdfR2Url,
        pdfUrl: r2Result.pdfR2Key ? (pdfUrl ?? r2Result.pdfR2Url) : null,
        signatureR2Key: r2Result.signatureR2Key,
        signatureUrl,
        storageProvider: r2Result.storageProvider ?? "turso",
      });
    }

    broadcastSigningWorkspaceEvent({ type: "BATCH", batchCount: savedRecords.length });
    return res.json({ success: true, count: savedRecords.length, saved: savedRecords });
  } catch (error: any) {
    return handleSigningWorkspaceError(res, error, "Error in batch save:");
  }
});

// 5. PUT / PATCH /api/signing-workspace/:id - Update document (status, signers, notes, R2 keys/binaries)
async function handleUpdateSigningDoc(req: Request, res: Response) {
  try {
    const { id } = req.params;
    const body = req.body || {};

    const existingRes = await db.execute({
      sql: `SELECT * FROM signing_workspace_documents WHERE id = ? LIMIT 1`,
      args: [id],
    });
    if (existingRes.rows.length === 0) {
      return res.status(404).json({ success: false, error: "Document not found" });
    }
    const existing = existingRes.rows[0];

    const rawPdfR2Key = body.pdfR2Key ?? body.pdf_r2_key;
    const rawPdfR2Url = body.pdfR2Url ?? body.pdf_r2_url;
    const rawSignatureR2Key = body.signatureR2Key ?? body.signature_r2_key;
    const rawStorageProvider = body.storageProvider ?? body.storage_provider;
    const rawPdfData = body.pdfDataUrl ?? body.pdf_data ?? body.pdfData;
    const rawSigImage = body.signatureImage ?? body.signature_image;

    const validatedPdfR2Key = validateSigningR2Key(rawPdfR2Key, "pdfR2Key");
    const validatedSignatureR2Key = validateSigningR2Key(rawSignatureR2Key, "signatureR2Key");
    const validatedPdfR2Url = validateOptionalR2Url(rawPdfR2Url, "pdfR2Url");
    const explicitProvider = normalizeStorageProvider(
      rawStorageProvider,
      Boolean(validatedPdfR2Key || validatedSignatureR2Key)
    );

    const hasIncomingPdfData = typeof rawPdfData === "string" && rawPdfData.trim().length > 0;
    const hasIncomingSigData =
      typeof rawSigImage === "string" &&
      rawSigImage.trim().length > 0 &&
      !/^(https?:|blob:|dtr-pdfs\/|signing-workspace\/|signatures\/|p12\/|assets\/)/i.test(
        rawSigImage.trim()
      );

    if (
      validatedPdfR2Key ||
      validatedSignatureR2Key ||
      explicitProvider === "r2" ||
      (!validatedPdfR2Key && hasIncomingPdfData) ||
      (!validatedSignatureR2Key && hasIncomingSigData)
    ) {
      requireR2Config();
    }

    const fileName = String(
      body.fileName || body.file_name || existing.file_name || "Document.pdf"
    );

    let nextPdfR2Key: string | null | undefined =
      rawPdfR2Key !== undefined ? validatedPdfR2Key : undefined;
    let nextPdfR2Url: string | null | undefined =
      rawPdfR2Url !== undefined ? validatedPdfR2Url : undefined;
    let nextSignatureR2Key: string | null | undefined =
      rawSignatureR2Key !== undefined ? validatedSignatureR2Key : undefined;
    let offloadTriggeredR2 = Boolean(validatedPdfR2Key || validatedSignatureR2Key);

    if (!validatedPdfR2Key && hasIncomingPdfData) {
      const parsed = parseDataUrlToBuffer(rawPdfData, "application/pdf");
      if (!parsed) {
        throw new R2StorageError(
          "Invalid pdfDataUrl: expected valid base64 PDF payload.",
          400
        );
      }
      const targetKey = buildObjectKey("signing-workspace", fileName, id);
      const putRes = await putObjectBuffer({
        key: targetKey,
        body: parsed.buffer,
        contentType: parsed.contentType,
      });
      nextPdfR2Key = putRes.key;
      nextPdfR2Url = putRes.publicUrl;
      offloadTriggeredR2 = true;
    }

    if (!validatedSignatureR2Key && hasIncomingSigData) {
      const parsedSig = parseDataUrlToBuffer(rawSigImage, "image/png");
      if (!parsedSig) {
        throw new R2StorageError("Invalid signatureImage data URL.", 400);
      }
      const sigKey = buildObjectKey(
        "signatures",
        `${id}-signature.${extensionForMime(parsedSig.contentType)}`,
        id
      );
      const putSig = await putObjectBuffer({
        key: sigKey,
        body: parsedSig.buffer,
        contentType: parsedSig.contentType,
      });
      nextSignatureR2Key = putSig.key;
      offloadTriggeredR2 = true;
    }

    const updates: string[] = ["updated_at = CURRENT_TIMESTAMP"];
    const args: any[] = [];

    if (body.fileName !== undefined || body.file_name !== undefined) {
      updates.push("file_name = ?");
      args.push(fileName);
    }
    if (body.fileSize !== undefined || body.file_size !== undefined) {
      updates.push("file_size = ?");
      args.push(String(body.fileSize ?? body.file_size ?? ""));
    }
    if (body.uploadedBy !== undefined || body.uploaded_by !== undefined) {
      updates.push("uploaded_by = ?");
      args.push(String(body.uploadedBy ?? body.uploaded_by));
    }
    if (body.status !== undefined) {
      updates.push("status = ?");
      args.push(String(body.status));
    }
    if (body.targetPersonnel !== undefined || body.target_personnel !== undefined) {
      updates.push("target_personnel = ?");
      args.push(String(body.targetPersonnel ?? body.target_personnel));
    }
    if (body.requiredSigners !== undefined || body.required_signers !== undefined) {
      updates.push("required_signers = ?");
      args.push(JSON.stringify(body.requiredSigners ?? body.required_signers));
    }
    if (body.signers !== undefined || body.signers_matrix !== undefined) {
      updates.push("signers_matrix = ?");
      args.push(JSON.stringify(body.signers ?? body.signers_matrix));
    }
    if (body.scannedInfo !== undefined || body.scanned_info !== undefined) {
      const si = body.scannedInfo ?? body.scanned_info;
      updates.push("scanned_info = ?");
      args.push(si ? JSON.stringify(si) : null);
    }
    if (body.province !== undefined) {
      updates.push("province = ?");
      args.push(String(body.province));
    }
    if (body.sectionDivision !== undefined || body.section_division !== undefined) {
      updates.push("section_division = ?");
      args.push(String(body.sectionDivision ?? body.section_division));
    }
    if (body.hasP12 !== undefined || body.has_p12 !== undefined) {
      updates.push("has_p12 = ?");
      args.push(body.hasP12 ?? body.has_p12 ? 1 : 0);
    }
    if (body.notes !== undefined) {
      updates.push("notes = ?");
      args.push(String(body.notes));
    }

    if (nextPdfR2Key !== undefined) {
      updates.push("pdf_r2_key = ?", "pdf_data = NULL");
      args.push(nextPdfR2Key);
    }
    if (nextPdfR2Url !== undefined) {
      updates.push("pdf_r2_url = ?");
      args.push(nextPdfR2Url);
    }
    if (nextSignatureR2Key !== undefined) {
      updates.push("signature_r2_key = ?", "signature_image = NULL");
      args.push(nextSignatureR2Key);
    }

    if (offloadTriggeredR2) {
      updates.push("storage_provider = 'r2'");
    } else if (explicitProvider !== null) {
      updates.push("storage_provider = ?");
      args.push(explicitProvider);
    }

    args.push(id);
    const sql = `UPDATE signing_workspace_documents SET ${updates.join(", ")} WHERE id = ?`;
    await db.execute({ sql, args });

    const displacedKeys: string[] = [];
    if (
      existing.pdf_r2_key &&
      nextPdfR2Key !== undefined &&
      String(existing.pdf_r2_key) !== (nextPdfR2Key || "")
    ) {
      displacedKeys.push(String(existing.pdf_r2_key));
    }
    if (
      existing.signature_r2_key &&
      nextSignatureR2Key !== undefined &&
      String(existing.signature_r2_key) !== (nextSignatureR2Key || "")
    ) {
      displacedKeys.push(String(existing.signature_r2_key));
    }
    if (displacedKeys.length > 0) {
      await cleanupUnreferencedR2Keys(displacedKeys);
    }

    const updatedRes = await db.execute({
      sql: `SELECT * FROM signing_workspace_documents WHERE id = ? LIMIT 1`,
      args: [id],
    });
    const document =
      updatedRes.rows.length > 0
        ? await formatSigningDocRowAsync(updatedRes.rows[0], true)
        : null;

    broadcastSigningWorkspaceEvent({
      type: "UPDATE",
      id,
      record: document || { id, status: body.status },
    });
    return res.json({ success: true, id, document });
  } catch (error: any) {
    return handleSigningWorkspaceError(res, error, "Error updating document:");
  }
}

signingWorkspaceRouter.put("/:id", handleUpdateSigningDoc);
signingWorkspaceRouter.patch("/:id", handleUpdateSigningDoc);

// 6. DELETE /api/signing-workspace/:id - Delete single document and clean up unreferenced R2 objects
signingWorkspaceRouter.delete("/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const existingRes = await db.execute({
      sql: `SELECT pdf_r2_key, signature_r2_key FROM signing_workspace_documents WHERE id = ? LIMIT 1`,
      args: [id],
    });
    const candidateKeys: Array<string | null | undefined> = [];
    if (existingRes.rows.length > 0) {
      const row = existingRes.rows[0];
      candidateKeys.push(
        row.pdf_r2_key ? String(row.pdf_r2_key) : null,
        row.signature_r2_key ? String(row.signature_r2_key) : null
      );
    }

    await db.execute({
      sql: `DELETE FROM signing_workspace_documents WHERE id = ?`,
      args: [id],
    });

    const r2Cleanup = await cleanupUnreferencedR2Keys(candidateKeys);

    broadcastSigningWorkspaceEvent({ type: "DELETE", id });
    return res.json({ success: true, deleted: id, r2Cleanup });
  } catch (error: any) {
    return handleSigningWorkspaceError(res, error, "Error deleting document:");
  }
});

// 7. POST /api/signing-workspace/bulk-delete - Delete multiple or all documents and clean up unreferenced R2 objects
signingWorkspaceRouter.post("/bulk-delete", async (req: Request, res: Response) => {
  try {
    const { ids, all } = req.body;
    if (all) {
      const keysRes = await db.execute(
        `SELECT pdf_r2_key, signature_r2_key FROM signing_workspace_documents
         WHERE (pdf_r2_key IS NOT NULL AND pdf_r2_key != '')
            OR (signature_r2_key IS NOT NULL AND signature_r2_key != '')`
      );
      const candidateKeys: string[] = [];
      for (const row of keysRes.rows) {
        if (row.pdf_r2_key) candidateKeys.push(String(row.pdf_r2_key));
        if (row.signature_r2_key) candidateKeys.push(String(row.signature_r2_key));
      }

      await db.execute("DELETE FROM signing_workspace_documents");
      const r2Cleanup = await cleanupUnreferencedR2Keys(candidateKeys);
      broadcastSigningWorkspaceEvent({ type: "BULK_DELETE" });
      return res.json({ success: true, message: "All documents deleted", r2Cleanup });
    }

    if (Array.isArray(ids) && ids.length > 0) {
      const cleanIds = ids.map((x) => String(x)).filter(Boolean);
      if (cleanIds.length === 0) {
        return res.status(400).json({ success: false, error: "Missing valid ids" });
      }
      const placeholders = cleanIds.map(() => "?").join(",");
      const keysRes = await db.execute({
        sql: `SELECT pdf_r2_key, signature_r2_key FROM signing_workspace_documents WHERE id IN (${placeholders})`,
        args: cleanIds,
      });
      const candidateKeys: string[] = [];
      for (const row of keysRes.rows) {
        if (row.pdf_r2_key) candidateKeys.push(String(row.pdf_r2_key));
        if (row.signature_r2_key) candidateKeys.push(String(row.signature_r2_key));
      }

      await db.execute({
        sql: `DELETE FROM signing_workspace_documents WHERE id IN (${placeholders})`,
        args: cleanIds,
      });
      const r2Cleanup = await cleanupUnreferencedR2Keys(candidateKeys);
      broadcastSigningWorkspaceEvent({ type: "BULK_DELETE", ids: cleanIds });
      return res.json({ success: true, count: cleanIds.length, r2Cleanup });
    }

    return res.status(400).json({ success: false, error: "Missing ids or all flag" });
  } catch (error: any) {
    return handleSigningWorkspaceError(res, error, "Error bulk deleting documents:");
  }
});
