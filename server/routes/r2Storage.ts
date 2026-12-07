import { Router, Request, Response } from "express";
import {
  getR2ConfigStatus,
  createPresignedUploadUrl,
  createPresignedDownloadUrl,
  headObject,
  deleteObject,
  validateObjectKey,
  R2StorageError,
} from "../services/r2Storage.js";

export const r2StorageRouter = Router();

function handleR2RouteError(res: Response, error: unknown, fallbackMessage: string) {
  if (error instanceof R2StorageError) {
    return res.status(error.statusCode).json({
      success: false,
      error: error.message,
      ...(error.missingVars ? { missingVars: error.missingVars } : {}),
    });
  }
  const err = error as any;
  console.error(`[R2 Storage Route Error] ${fallbackMessage}:`, err);
  return res.status(500).json({
    success: false,
    error: err?.message || fallbackMessage,
  });
}

// GET /api/storage/status
r2StorageRouter.get("/status", (_req: Request, res: Response) => {
  try {
    const status = getR2ConfigStatus();
    return res.json({
      success: true,
      ...status,
    });
  } catch (error) {
    return handleR2RouteError(res, error, "Failed to read R2 storage status");
  }
});

// POST /api/storage/presign-upload
r2StorageRouter.post("/presign-upload", async (req: Request, res: Response) => {
  try {
    const { filename, contentType, folder, sizeBytes, entityId } = req.body || {};
    const result = await createPresignedUploadUrl({
      filename,
      contentType,
      folder,
      sizeBytes,
      entityId,
    });
    return res.json({
      success: true,
      ...result,
    });
  } catch (error) {
    return handleR2RouteError(res, error, "Failed to generate presigned upload URL");
  }
});

// POST /api/storage/presign-download
r2StorageRouter.post("/presign-download", async (req: Request, res: Response) => {
  try {
    const { key, downloadFilename } = req.body || {};
    const result = await createPresignedDownloadUrl({
      key,
      downloadFilename,
    });
    return res.json({
      success: true,
      ...result,
    });
  } catch (error) {
    return handleR2RouteError(res, error, "Failed to generate presigned download URL");
  }
});

// GET /api/storage/presign-download?key=...&downloadFilename=...
r2StorageRouter.get("/presign-download", async (req: Request, res: Response) => {
  try {
    const rawKey = req.query.key;
    const rawDownloadFilename = req.query.downloadFilename;

    if (Array.isArray(rawKey)) {
      throw new R2StorageError("Invalid key query parameter.", 400);
    }
    if (Array.isArray(rawDownloadFilename)) {
      throw new R2StorageError("Invalid downloadFilename query parameter.", 400);
    }

    const result = await createPresignedDownloadUrl({
      key: rawKey,
      downloadFilename: rawDownloadFilename,
    });
    return res.json({
      success: true,
      ...result,
    });
  } catch (error) {
    return handleR2RouteError(res, error, "Failed to generate presigned download URL");
  }
});

// GET /api/storage/object?key=...
r2StorageRouter.get("/object", async (req: Request, res: Response) => {
  try {
    const rawKey = req.query.key;
    if (Array.isArray(rawKey)) {
      throw new R2StorageError("Invalid key query parameter.", 400);
    }
    const key = validateObjectKey(rawKey);
    if (key.startsWith("p12/")) {
      throw new R2StorageError(
        "Direct client access to private p12 keystores is forbidden.",
        403
      );
    }

    const meta = await headObject(key);
    if (!meta.exists) {
      return res.status(404).json({
        success: false,
        ...meta,
        error: `Object not found: ${key}`,
      });
    }
    return res.json({
      success: true,
      ...meta,
    });
  } catch (error) {
    return handleR2RouteError(res, error, "Failed to inspect R2 object");
  }
});

// DELETE /api/storage/object?key=... (or JSON body { key })
r2StorageRouter.delete("/object", async (req: Request, res: Response) => {
  try {
    const rawKey = req.query.key !== undefined ? req.query.key : req.body?.key;
    if (Array.isArray(rawKey)) {
      throw new R2StorageError("Invalid key query parameter.", 400);
    }
    const key = validateObjectKey(rawKey);
    if (key.startsWith("p12/")) {
      throw new R2StorageError(
        "Direct client deletion of private p12 keystores is forbidden.",
        403
      );
    }

    const result = await deleteObject(key);
    return res.json({
      success: true,
      ...result,
    });
  } catch (error) {
    return handleR2RouteError(res, error, "Failed to delete R2 object");
  }
});
