import { DtrRow } from "@/utils/dtrUtils";
import { dtrStorageApi, DtrStorageRecord } from "@/services/api";
import {
  getR2StorageStatus,
  isDataUrl,
  requestPresignedDownload,
  R2StorageClientError,
  uploadBlobToR2,
  uploadDataUrlToR2,
} from "@/services/r2Client";

export type DtrModuleCategory = "HRM" | "TOD" | "PROVINCIAL";

export type ProvincialTab =
  | "Regional Off"
  | "Albay"
  | "Sorsogon"
  | "Catanduanes"
  | "Camarines Sur"
  | "Camarines Norte"
  | "Masbate";

export const PROVINCIAL_TABS: ProvincialTab[] = [
  "Regional Off",
  "Albay",
  "Sorsogon",
  "Catanduanes",
  "Camarines Sur",
  "Camarines Norte",
  "Masbate",
];

export interface DtrStorageItem {
  id: string;
  userId?: string;
  employeeName: string;
  employeeId: string;
  position: string;
  employmentStatus: "Regular" | "COS" | "Job Order" | "Contractual";
  module: DtrModuleCategory;
  province?: ProvincialTab;
  sectionDivision: string;
  periodText: string;
  month: number; // 0-11
  year: number;
  scope: "full" | "first-half" | "second-half";
  regularHours: string;
  saturdayHours: string;
  supervisorName: string;
  supervisorTitle: string;
  totalDaysRendered: number;
  totalHoursRendered: number;
  undertimeHours: number;
  undertimeMinutes: number;
  lateMinutes?: number;
  lateHours?: number;
  status: "Submitted" | "Verified" | "Approved" | "For Revision";
  submittedDate: string;
  pdfFileName: string;
  pdfFileSize: string;
  pdfDataUrl?: string; // Legacy base64/dataUrl from older Turso rows
  pdfR2Key?: string | null;
  pdfR2Url?: string | null;
  pdfUrl?: string | null;
  signatureImage?: string;
  signatureR2Key?: string | null;
  signatureUrl?: string | null;
  hasP12?: boolean;
  signerName?: string;
  employeeSignatureImage?: string;
  employeeSignatureR2Key?: string | null;
  employeeSignatureUrl?: string | null;
  employeeHasP12?: boolean;
  employeeSignerName?: string;
  supervisorSignatureImage?: string;
  supervisorSignatureR2Key?: string | null;
  supervisorSignatureUrl?: string | null;
  supervisorHasP12?: boolean;
  storageProvider?: "r2" | "turso";
  rows: DtrRow[];
  docType?: "DTR" | "AR";
  remarks?: string;
  createdAt?: number;
}

const STORAGE_KEY = "dict_r5_dtr_storage_records_v1";

// Clean initial state (no hardcoded sample data)
export const INITIAL_DTR_RECORDS: DtrStorageItem[] = [];

// In-memory binary cache for legacy PDF base64 payloads to keep localStorage under the 5MB quota
const inMemoryPdfCache = new Map<string, string>();

// In-memory session cache for short-lived presigned R2 URLs (never persisted across reloads)
interface CachedPresignedUrls {
  pdfUrl?: string | null;
  signatureUrl?: string | null;
  employeeSignatureUrl?: string | null;
  supervisorSignatureUrl?: string | null;
}
const inMemoryUrlCache = new Map<string, CachedPresignedUrls>();

export function getCachedPdfDataUrl(id: string): string | undefined {
  return inMemoryPdfCache.get(id);
}

export function setCachedPdfDataUrl(id: string, dataUrl: string) {
  if (id && dataUrl) {
    inMemoryPdfCache.set(id, dataUrl);
  }
}

export function resolveDtrPdfSource(item?: Partial<DtrStorageItem> | null): string | undefined {
  if (!item) return undefined;
  return (
    item.pdfUrl ||
    (item.id ? getCachedPdfDataUrl(item.id) : undefined) ||
    item.pdfDataUrl ||
    item.pdfR2Url ||
    undefined
  );
}

export function resolveDtrSignatureSource(
  item?: Partial<DtrStorageItem> | null,
  role?: "employee" | "supervisor"
): string | undefined {
  if (!item) return undefined;
  if (role === "employee") {
    return item.employeeSignatureUrl || item.employeeSignatureImage || undefined;
  }
  if (role === "supervisor") {
    return item.supervisorSignatureUrl || item.supervisorSignatureImage || undefined;
  }
  return item.signatureUrl || item.signatureImage || undefined;
}

export async function ensureFreshDtrPdfUrl(
  item: DtrStorageItem,
  options?: { forceRefresh?: boolean }
): Promise<string | undefined> {
  if (!item.pdfR2Key) {
    return resolveDtrPdfSource(item);
  }
  if (!options?.forceRefresh && item.pdfUrl) {
    return item.pdfUrl;
  }
  const presigned = await requestPresignedDownload(item.pdfR2Key, item.pdfFileName);
  const existing = getDtrStorage();
  const updated = existing.map((r) =>
    r.id === item.id ? { ...r, pdfUrl: presigned.downloadUrl } : r
  );
  if (updated.some((r) => r.id === item.id)) {
    saveDtrStorage(updated);
  } else {
    const cur = inMemoryUrlCache.get(item.id) || {};
    inMemoryUrlCache.set(item.id, { ...cur, pdfUrl: presigned.downloadUrl });
  }
  return presigned.downloadUrl;
}

export function getDtrStorage(): DtrStorageItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed: DtrStorageItem[] = JSON.parse(raw);
    const clean = parsed.filter(
      (r) =>
        r &&
        typeof r.id === "string" &&
        !r.id.startsWith("DTR-HRM-00") &&
        !r.id.startsWith("DTR-TOD-00") &&
        !r.id.startsWith("DTR-PROV-ALB-00") &&
        !r.id.startsWith("DTR-PROV-SOR-00") &&
        !r.id.startsWith("DTR-PROV-CAT-00") &&
        !r.id.startsWith("DTR-PROV-CAS-00") &&
        !r.id.startsWith("DTR-PROV-CAN-00") &&
        !r.id.startsWith("DTR-PROV-MAS-00") &&
        !r.id.startsWith("DTR-PROV-RO-00")
    );

    return clean.map((r) => {
      const urls = inMemoryUrlCache.get(r.id);
      const cachedPdf = !r.pdfR2Key && !r.pdfDataUrl ? inMemoryPdfCache.get(r.id) : undefined;
      return {
        ...r,
        ...(cachedPdf ? { pdfDataUrl: cachedPdf } : {}),
        ...(urls?.pdfUrl ? { pdfUrl: urls.pdfUrl } : {}),
        ...(urls?.signatureUrl ? { signatureUrl: urls.signatureUrl } : {}),
        ...(urls?.employeeSignatureUrl ? { employeeSignatureUrl: urls.employeeSignatureUrl } : {}),
        ...(urls?.supervisorSignatureUrl ? { supervisorSignatureUrl: urls.supervisorSignatureUrl } : {}),
      };
    });
  } catch (e) {
    console.error("Error reading DTR storage:", e);
    return [];
  }
}

function mergeRemoteRecord(
  item: DtrStorageRecord,
  existing?: DtrStorageItem
): DtrStorageItem {
  const isVerified = item.status === "Verified" || item.status === "Approved";
  const nextPdfR2Key = item.pdfR2Key ?? null;
  const r2KeyChanged = Boolean(nextPdfR2Key && nextPdfR2Key !== existing?.pdfR2Key);

  if (r2KeyChanged || (nextPdfR2Key && !item.pdfDataUrl)) {
    inMemoryPdfCache.delete(item.id);
  }
  if (item.pdfDataUrl && !nextPdfR2Key) {
    inMemoryPdfCache.set(item.id, item.pdfDataUrl);
  }

  const samePdfKey = Boolean(nextPdfR2Key && nextPdfR2Key === existing?.pdfR2Key);
  const sameSigKey = Boolean(item.signatureR2Key && item.signatureR2Key === existing?.signatureR2Key);
  const sameEmpSigKey = Boolean(
    item.employeeSignatureR2Key && item.employeeSignatureR2Key === existing?.employeeSignatureR2Key
  );
  const sameSupSigKey = Boolean(
    item.supervisorSignatureR2Key && item.supervisorSignatureR2Key === existing?.supervisorSignatureR2Key
  );

  return {
    ...(item as unknown as DtrStorageItem),
    module: (item.module as DtrModuleCategory) || "HRM",
    employmentStatus: (item.employmentStatus as DtrStorageItem["employmentStatus"]) || "Regular",
    scope: (item.scope as DtrStorageItem["scope"]) || "full",
    status: (item.status as DtrStorageItem["status"]) || "Submitted",
    rows: Array.isArray(item.rows) ? item.rows : [],
    hasP12: Boolean(item.hasP12 || item.employeeHasP12),
    employeeHasP12: Boolean(item.employeeHasP12 ?? item.hasP12),
    supervisorHasP12: Boolean(item.supervisorHasP12 && isVerified),
    pdfR2Key: nextPdfR2Key,
    pdfR2Url: item.pdfR2Url ?? null,
    pdfUrl: item.pdfUrl ?? (samePdfKey ? existing?.pdfUrl ?? null : null),
    signatureR2Key: item.signatureR2Key ?? existing?.signatureR2Key ?? null,
    signatureUrl: item.signatureUrl ?? (sameSigKey ? existing?.signatureUrl ?? null : null),
    employeeSignatureR2Key: item.employeeSignatureR2Key ?? existing?.employeeSignatureR2Key ?? null,
    employeeSignatureUrl:
      item.employeeSignatureUrl ?? (sameEmpSigKey ? existing?.employeeSignatureUrl ?? null : null),
    supervisorSignatureR2Key:
      item.supervisorSignatureR2Key ?? existing?.supervisorSignatureR2Key ?? null,
    supervisorSignatureUrl:
      item.supervisorSignatureUrl ?? (sameSupSigKey ? existing?.supervisorSignatureUrl ?? null : null),
    storageProvider: item.storageProvider || (nextPdfR2Key ? "r2" : "turso"),
    signatureImage: item.signatureR2Key ? undefined : item.signatureImage || existing?.signatureImage,
    employeeSignatureImage: item.employeeSignatureR2Key
      ? undefined
      : item.employeeSignatureImage || existing?.employeeSignatureImage,
    supervisorSignatureImage: item.supervisorSignatureR2Key
      ? undefined
      : item.supervisorSignatureImage || existing?.supervisorSignatureImage,
    signerName: item.signerName || existing?.signerName,
    pdfDataUrl: nextPdfR2Key
      ? undefined
      : item.pdfDataUrl || existing?.pdfDataUrl || inMemoryPdfCache.get(item.id),
  };
}

export async function loadDtrRecords(filters?: {
  module?: string;
  province?: string;
  user_id?: string;
  status?: string;
  search?: string;
  include_pdf?: boolean;
}): Promise<DtrStorageItem[]> {
  const isUnfiltered =
    !filters ||
    (!filters.module &&
      !filters.province &&
      !filters.user_id &&
      (!filters.status || filters.status === "All") &&
      !filters.search);

  const remoteRecords = await dtrStorageApi.getRecords(filters);
  const local = getDtrStorage();
  const localMap = new Map<string, DtrStorageItem>();
  local.forEach((item) => localMap.set(item.id, item));

  const synced = remoteRecords.map((item) => mergeRemoteRecord(item, localMap.get(item.id)));
  if (isUnfiltered) {
    saveDtrStorage(synced);
  }
  return synced;
}

export async function syncDtrStorageWithBackend(): Promise<DtrStorageItem[]> {
  try {
    const remoteRecords = await dtrStorageApi.getRecords();
    if (Array.isArray(remoteRecords)) {
      const local = getDtrStorage();
      const localMap = new Map<string, DtrStorageItem>();
      local.forEach((item) => localMap.set(item.id, item));

      const synced: DtrStorageItem[] = remoteRecords.map((item) =>
        mergeRemoteRecord(item, localMap.get(item.id))
      );

      saveDtrStorage(synced);
      return synced;
    }
  } catch (err) {
    console.warn("Could not sync DTR storage from backend:", err);
  }
  return getDtrStorage();
}

export function saveDtrStorage(records: DtrStorageItem[]) {
  try {
    records.forEach((r) => {
      if (r.pdfDataUrl && !r.pdfR2Key) {
        inMemoryPdfCache.set(r.id, r.pdfDataUrl);
      } else if (r.pdfR2Key) {
        inMemoryPdfCache.delete(r.id);
      }
      if (r.pdfUrl || r.signatureUrl || r.employeeSignatureUrl || r.supervisorSignatureUrl) {
        inMemoryUrlCache.set(r.id, {
          pdfUrl: r.pdfUrl ?? null,
          signatureUrl: r.signatureUrl ?? null,
          employeeSignatureUrl: r.employeeSignatureUrl ?? null,
          supervisorSignatureUrl: r.supervisorSignatureUrl ?? null,
        });
      }
    });

    // Sanitize records to keep localStorage lightweight and never persist expiring presigned URLs or inline PDFs
    const sanitized = records.map((r) => {
      const {
        pdfDataUrl,
        pdfUrl,
        signatureUrl,
        employeeSignatureUrl,
        supervisorSignatureUrl,
        ...lightweight
      } = r;
      return lightweight;
    });

    localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitized));
    window.dispatchEvent(new Event("dict_dtr_storage_updated"));
  } catch (e) {
    console.warn("localStorage quota exceeded or failed, fallback to ultra-light storage:", e);
    try {
      const minimal = records.map((r) => ({
        id: r.id,
        userId: r.userId,
        employeeName: r.employeeName,
        employeeId: r.employeeId,
        position: r.position,
        employmentStatus: r.employmentStatus,
        module: r.module,
        province: r.province,
        sectionDivision: r.sectionDivision,
        periodText: r.periodText,
        month: r.month,
        year: r.year,
        scope: r.scope,
        status: r.status,
        submittedDate: r.submittedDate,
        pdfFileName: r.pdfFileName,
        pdfFileSize: r.pdfFileSize,
        pdfR2Key: r.pdfR2Key ?? null,
        pdfR2Url: r.pdfR2Url ?? null,
        signatureR2Key: r.signatureR2Key ?? null,
        employeeSignatureR2Key: r.employeeSignatureR2Key ?? null,
        supervisorSignatureR2Key: r.supervisorSignatureR2Key ?? null,
        storageProvider: r.storageProvider,
        docType: r.docType,
        rows: [],
      }));
      localStorage.setItem(STORAGE_KEY, JSON.stringify(minimal));
      window.dispatchEvent(new Event("dict_dtr_storage_updated"));
    } catch {
      window.dispatchEvent(new Event("dict_dtr_storage_updated"));
    }
  }
}

async function prepareDtrR2Payload(
  record: Partial<DtrStorageItem>,
  options?: { pdfBlob?: Blob | File }
): Promise<Partial<DtrStorageItem>> {
  const prepared: Partial<DtrStorageItem> = { ...record };
  const needsPdfUpload = Boolean(!prepared.pdfR2Key && (options?.pdfBlob || isDataUrl(prepared.pdfDataUrl)));
  const needsSigUpload = Boolean(
    (!prepared.signatureR2Key && isDataUrl(prepared.signatureImage)) ||
      (!prepared.employeeSignatureR2Key && isDataUrl(prepared.employeeSignatureImage)) ||
      (!prepared.supervisorSignatureR2Key && isDataUrl(prepared.supervisorSignatureImage))
  );

  if (needsPdfUpload || needsSigUpload) {
    const status = await getR2StorageStatus();
    if (!status.configured) {
      throw new R2StorageClientError(
        status.missingVars.length > 0
          ? `Cloudflare R2 storage is not configured (missing: ${status.missingVars.join(", ")})`
          : "Cloudflare R2 storage is not configured",
        503,
        status.missingVars
      );
    }

    if (needsPdfUpload) {
      const pdfName = prepared.pdfFileName || `${prepared.id || "document"}.pdf`;
      const put = options?.pdfBlob
        ? await uploadBlobToR2(options.pdfBlob, {
            folder: "dtr-pdfs",
            filename: pdfName,
            contentType: "application/pdf",
            entityId: prepared.id,
          })
        : await uploadDataUrlToR2(prepared.pdfDataUrl!, {
            folder: "dtr-pdfs",
            filename: pdfName,
            contentType: "application/pdf",
            entityId: prepared.id,
          });
      prepared.pdfR2Key = put.key;
      prepared.pdfR2Url = put.publicUrl;
      prepared.storageProvider = "r2";
    }

    if (!prepared.signatureR2Key && isDataUrl(prepared.signatureImage)) {
      const put = await uploadDataUrlToR2(prepared.signatureImage!, {
        folder: "signatures",
        filename: `${prepared.id || "sig"}-signature.png`,
        entityId: prepared.userId || prepared.id,
      });
      prepared.signatureR2Key = put.key;
      prepared.storageProvider = "r2";
    }

    if (!prepared.employeeSignatureR2Key && isDataUrl(prepared.employeeSignatureImage)) {
      if (
        prepared.signatureR2Key &&
        prepared.employeeSignatureImage === prepared.signatureImage
      ) {
        prepared.employeeSignatureR2Key = prepared.signatureR2Key;
      } else {
        const put = await uploadDataUrlToR2(prepared.employeeSignatureImage!, {
          folder: "signatures",
          filename: `${prepared.id || "emp"}-employee-signature.png`,
          entityId: prepared.userId || prepared.id,
        });
        prepared.employeeSignatureR2Key = put.key;
      }
      prepared.storageProvider = "r2";
    }

    if (!prepared.supervisorSignatureR2Key && isDataUrl(prepared.supervisorSignatureImage)) {
      if (
        prepared.signatureR2Key &&
        prepared.supervisorSignatureImage === prepared.signatureImage
      ) {
        prepared.supervisorSignatureR2Key = prepared.signatureR2Key;
      } else {
        const put = await uploadDataUrlToR2(prepared.supervisorSignatureImage!, {
          folder: "signatures",
          filename: `${prepared.id || "sup"}-supervisor-signature.png`,
          entityId: prepared.userId || prepared.id,
        });
        prepared.supervisorSignatureR2Key = put.key;
      }
      prepared.storageProvider = "r2";
    }
  }

  if (prepared.pdfR2Key) {
    delete prepared.pdfDataUrl;
    prepared.storageProvider = "r2";
  }
  if (prepared.signatureR2Key) delete prepared.signatureImage;
  if (prepared.employeeSignatureR2Key) delete prepared.employeeSignatureImage;
  if (prepared.supervisorSignatureR2Key) delete prepared.supervisorSignatureImage;

  return prepared;
}

async function persistDtrRecordToBackend(
  record: DtrStorageItem,
  options?: { pdfBlob?: Blob | File }
): Promise<DtrStorageItem> {
  const prepared = (await prepareDtrR2Payload(record, options)) as DtrStorageItem;
  const res = await dtrStorageApi.saveRecord(prepared);
  if (!res.success) {
    throw new R2StorageClientError(
      res.error || "Failed to save DTR record to backend",
      res.error?.toLowerCase().includes("not configured") ? 503 : undefined
    );
  }

  const merged: DtrStorageItem = res.record
    ? mergeRemoteRecord(res.record, { ...record, ...prepared })
    : { ...record, ...prepared };

  const existing = getDtrStorage();
  const updated = [merged, ...existing.filter((r) => r.id !== merged.id)];
  saveDtrStorage(updated);
  return merged;
}

export async function saveDtrRecord(
  record: Omit<DtrStorageItem, "id" | "submittedDate"> | DtrStorageItem,
  options?: { pdfBlob?: Blob | File }
): Promise<DtrStorageItem> {
  const prefix = record.docType === "AR" ? "AR" : "DTR";
  const newId =
    "id" in record && record.id
      ? record.id
      : `${prefix}-${record.module}-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;
  const nowStr =
    "submittedDate" in record && record.submittedDate
      ? record.submittedDate
      : new Date().toLocaleString("en-US", {
          month: "short",
          day: "2-digit",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          hour12: true,
        });

  const fullRecord: DtrStorageItem = {
    ...record,
    id: newId,
    submittedDate: nowStr,
    createdAt: record.createdAt ?? Date.now(),
  };

  return persistDtrRecordToBackend(fullRecord, options);
}

export function addDtrRecord(
  record: Omit<DtrStorageItem, "id" | "submittedDate">,
  options?: { skipRemoteSync?: boolean }
): DtrStorageItem {
  const existing = getDtrStorage();
  const prefix = record.docType === "AR" ? "AR" : "DTR";
  const newId = `${prefix}-${record.module}-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;
  const nowStr = new Date().toLocaleString("en-US", {
    month: "short",
    day: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });

  const newRecord: DtrStorageItem = {
    ...record,
    id: newId,
    submittedDate: nowStr,
    createdAt: Date.now(),
  };

  const updated = [newRecord, ...existing.filter((r) => r.id !== newId)];
  saveDtrStorage(updated);

  if (!options?.skipRemoteSync) {
    persistDtrRecordToBackend(newRecord).catch((err) => {
      console.warn("Backend dtr_storage sync failed (will retain locally):", err);
    });
  }

  return newRecord;
}

export async function updateDtrRecordAsync(
  id: string,
  updates: Partial<DtrStorageItem>,
  options?: { pdfBlob?: Blob | File }
): Promise<DtrStorageItem | null> {
  const existing = getDtrStorage();
  const current = existing.find((r) => r.id === id);

  const preparedUpdates = await prepareDtrR2Payload(
    { id, userId: current?.userId, pdfFileName: current?.pdfFileName, ...updates },
    options
  );

  const res = await dtrStorageApi.patchRecord(id, preparedUpdates);
  let merged: DtrStorageItem | null = null;
  if (res.success && res.record) {
    merged = mergeRemoteRecord(res.record, current ? { ...current, ...preparedUpdates } : undefined);
  } else if (current) {
    const saveRes = await dtrStorageApi.saveRecord({ ...current, ...preparedUpdates });
    if (!saveRes.success) {
      throw new Error(saveRes.error || res.error || "Failed to update DTR record");
    }
    merged = saveRes.record
      ? mergeRemoteRecord(saveRes.record, { ...current, ...preparedUpdates })
      : { ...current, ...preparedUpdates };
  }

  if (merged) {
    const updated = existing.map((r) => (r.id === id ? merged! : r));
    saveDtrStorage(updated);
  }
  return merged;
}

export function updateDtrRecord(id: string, updates: Partial<DtrStorageItem>) {
  const existing = getDtrStorage();
  const updated = existing.map((r) => (r.id === id ? { ...r, ...updates } : r));
  saveDtrStorage(updated);

  const hasBinaryOrR2Changes = Boolean(
    updates.pdfDataUrl ||
      updates.pdfR2Key ||
      updates.signatureImage ||
      updates.signatureR2Key ||
      updates.employeeSignatureImage ||
      updates.employeeSignatureR2Key ||
      updates.supervisorSignatureImage ||
      updates.supervisorSignatureR2Key
  );

  if (hasBinaryOrR2Changes) {
    updateDtrRecordAsync(id, updates).catch((err) => {
      console.warn("Backend R2 record update failed (retained locally):", err);
    });
  } else {
    dtrStorageApi.patchRecord(id, updates).catch((err) => {
      console.warn("Backend patchRecord failed (retained locally):", err);
    });
  }
}

export function deleteDtrRecord(id: string) {
  const existing = getDtrStorage();
  const updated = existing.filter((r) => r.id !== id);
  saveDtrStorage(updated);

  dtrStorageApi.deleteRecord(id).catch((err) => {
    console.warn("Backend delete record failed:", err);
  });
}
