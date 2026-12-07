import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import {
  requireR2Config,
  putObjectBuffer,
  headObject,
  getPublicAssetUrl,
  validateObjectKey,
  validateContentType,
  R2StorageError,
} from "../server/services/r2Storage.js";

dotenv.config();

const MIME_TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".otf": "font/otf",
  ".json": "application/json",
};

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || "application/octet-stream";
}

function getCacheControl(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if ([".ttf", ".woff", ".woff2", ".otf"].includes(ext)) {
    return "public, max-age=31536000, immutable";
  }
  return "public, max-age=86400, stale-while-revalidate=604800";
}

function collectPublicFiles(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) {
    return [];
  }
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));

  const results: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) {
      continue;
    }
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectPublicFiles(fullPath));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const dryRun = args.has("--dry-run");
  const skipExisting = args.has("--skip-existing");

  const publicDir = path.resolve(process.cwd(), "public");
  if (!fs.existsSync(publicDir)) {
    console.error(`[R2 Asset Sync] public/ directory not found at: ${publicDir}`);
    process.exit(1);
  }

  if (!dryRun) {
    try {
      const config = requireR2Config();
      console.log(
        `[R2 Asset Sync] Target bucket="${config.bucket}", endpoint="${config.endpoint}", publicUrl="${config.publicUrl}"`
      );
    } catch (err) {
      if (err instanceof R2StorageError) {
        console.error(`[R2 Asset Sync] Configuration error: ${err.message}`);
        if (err.missingVars?.length) {
          console.error(`[R2 Asset Sync] Missing variables: ${err.missingVars.join(", ")}`);
        }
      } else {
        console.error("[R2 Asset Sync] Configuration error:", err);
      }
      process.exit(1);
    }
  } else {
    console.log("[R2 Asset Sync] Running in --dry-run mode (no uploads will be performed).");
  }

  const files = collectPublicFiles(publicDir);
  if (files.length === 0) {
    console.log("[R2 Asset Sync] No files found under public/.");
    return;
  }

  let uploaded = 0;
  let skipped = 0;
  let failed = 0;
  let totalBytes = 0;

  for (const absPath of files) {
    const relPosix = path.relative(publicDir, absPath).split(path.sep).join("/");
    const key = `assets/${relPosix}`;
    const contentType = getMimeType(absPath);
    const cacheControl = getCacheControl(absPath);
    const body = fs.readFileSync(absPath);
    const sizeBytes = body.byteLength;
    const publicUrl = getPublicAssetUrl(key);

    try {
      const validatedKey = validateObjectKey(key);
      const validatedContentType = validateContentType("assets", contentType, {
        allowSvgInAssets: true,
      });

      if (dryRun) {
        console.log(
          `[DRY-RUN] ${validatedKey} | ${sizeBytes} B | ${validatedContentType} | Cache-Control: ${cacheControl} | URL: ${publicUrl ?? "(R2_PUBLIC_URL not set)"}`
        );
        totalBytes += sizeBytes;
        continue;
      }

      if (skipExisting) {
        const existing = await headObject(validatedKey);
        if (existing.exists && existing.contentLength === sizeBytes) {
          console.log(
            `[SKIPPED] ${validatedKey} (${sizeBytes} B, matches existing) -> ${publicUrl ?? validatedKey}`
          );
          skipped += 1;
          totalBytes += sizeBytes;
          continue;
        }
      }

      const res = await putObjectBuffer({
        key: validatedKey,
        body,
        contentType: validatedContentType,
        cacheControl,
        allowSvgInAssets: true,
      });
      console.log(
        `[UPLOADED] ${validatedKey} (${res.sizeBytes} B, ${validatedContentType}) -> ${res.publicUrl ?? validatedKey}`
      );
      uploaded += 1;
      totalBytes += sizeBytes;
    } catch (err: any) {
      console.error(`[FAILED] ${key}: ${err?.message || err}`);
      failed += 1;
    }
  }

  console.log(
    `[R2 Asset Sync] Summary: totalFiles=${files.length}, uploaded=${uploaded}, skipped=${skipped}, failed=${failed}, totalBytes=${totalBytes}`
  );

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("[R2 Asset Sync] Unhandled error:", err);
  process.exit(1);
});
