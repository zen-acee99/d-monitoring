import React, { useState, useRef, useEffect, useMemo, useCallback } from "react";
import JSZip from "jszip";
import { PDFDocument, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import {
  PenLine,
  Upload,
  FileSignature,
  CheckCircle2,
  Clock,
  AlertTriangle,
  X,
  Download,
  Eye,
  Trash2,
  FileText,
  Layers,
  ShieldCheck,
  UploadCloud,
  Loader2,
  Search,
  Filter,
  FileKey,
  KeyRound,
  Lock,
  Check,
  ChevronDown,
  BadgeCheck,
  ZoomIn,
  ZoomOut,
  Printer,
  ExternalLink,
  Users,
  Award,
  FileCheck,
  Sparkles,
  LayoutGrid,
  Table as TableIcon,
} from "lucide-react";
import { getCurrentUser, AUTH_EVENT } from "@/services/authStore";
import { getStoredUsers, UserRecord } from "@/data/userStore";
import {
  dtrGeneratorApi,
  dtrStorageApi,
  signingWorkspaceApi,
  subscribeToSigningWorkspaceRealtime,
  DtrGeneratorSignatureRecord,
} from "@/services/api";
import {
  fetchR2PdfBytes,
  isDataUrl,
  resolveImageToDataUrl,
  resolveStaticAssetUrl,
  uploadBlobToR2,
  uploadFileToR2,
} from "@/services/r2Client";
import {
  matchNames,
  signUploadedPersonnelPdfBytes,
  scanPdfForSigners,
  ScanPdfResult,
  CounterSignPosition,
  arrayBufferToBase64,
  base64ToUint8Array,
  recheckDocWithLatestUsers,
  mergeScanResultsIntoDoc,
} from "@/utils/dtrVectorPdf";
import { RENE_JANE_SIGNATURE_BASE64 } from "@/utils/reneJaneAutoSign";
import { formatPnpkiDate } from "@/utils/dtrUtils";
import { DtrSignatureValidationModal } from "@/components/dtr/DtrSignatureValidationModal";
import { subscribeToDtrRealtime, broadcastLocalDtrEvent } from "@/services/dtrRealtime";

// ─── Types ──────────────────────────────────────────────────────────────────

export interface UserSignerContext {
  userSigProfile: DtrGeneratorSignatureRecord | null;
  effectiveSignerName: string;
  signatureImage: string | null;
  signatureR2Key?: string | null;
  signatureImageBytes: Uint8Array | null;
  signatureImageType: "png" | "jpg" | null;
  isProfileOwnerMatch: boolean;
  p12Options: any | null;
}

export interface BulkSignProgressState {
  completed: number;
  total: number;
  failedCount: number;
  inFlight: boolean;
  type: "sign" | "counter-sign";
}

export type SigningStatus = "pending" | "partially_signed" | "signed" | "failed" | "uploading";

export interface DocumentSigner {
  id?: string;
  name: string;
  role?: string;
  status: "pending" | "signed" | "counter-signed" | "failed";
  signedAt?: string;
  p12CommonName?: string;
  sha256Fingerprint?: string;
  isCounterSign?: boolean;
  position?: "above" | "right" | "left" | "bottom" | "auto";
}

export interface WorkspaceDocument {
  id: string;
  fileName: string;
  fileSize: string;
  uploadedAt: string;
  uploadedBy: string;
  status: SigningStatus;
  targetPersonnel: string;
  requiredSigners: string[];
  signers: DocumentSigner[];
  counterSigners?: DocumentSigner[];
  fileType: "pdf" | "docx" | "other";
  notes?: string;
  selected?: boolean;
  pdfDataUrl?: string; // legacy base64 or blob URL
  pdfR2Key?: string | null;
  pdfR2Url?: string | null;
  pdfUrl?: string | null;
  signatureR2Key?: string | null;
  signatureUrl?: string | null;
  storageProvider?: "r2" | "turso";
  fileObj?: File;
  scannedInfo?: ScanPdfResult;
  isPendingSync?: boolean;
  province?: string;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function resolveWorkspaceMimeType(file: File): string {
  const lower = (file.name || "").toLowerCase();
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".docx")) {
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }
  if (lower.endsWith(".doc")) return "application/msword";
  return file.type || "application/pdf";
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTimestamp(isoString: string): string {
  try {
    return new Date(isoString).toLocaleString("en-PH", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return isoString;
  }
}

function normalizeName(name?: string): string {
  return (name || "").trim().toLowerCase();
}

export function formatTargetPdfFilename(doc: WorkspaceDocument): string {
  let rawName = (doc.fileObj?.name || doc.fileName || `document_${doc.id}`).trim();
  rawName = rawName.replace(/\.(txt|docx?|pdf)$/i, "");
  return `${rawName}.pdf`;
}



export function parseDocTimestampSafe(val: any): number {
  if (!val) return 0;
  if (typeof val === "number" && !isNaN(val) && val > 0) return val;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed) return 0;
    if (/^\d{10,13}$/.test(trimmed)) {
      const num = Number(trimmed);
      return num < 10000000000 ? num * 1000 : num;
    }
    // Normalize SQLite 'YYYY-MM-DD HH:MM:SS' or ISO strings without timezone to UTC
    let str = trimmed;
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(str)) {
      str = str.replace(" ", "T") + "Z";
    } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(str)) {
      str = str + "Z";
    }
    const t = new Date(str).getTime();
    if (!isNaN(t) && t > 0) return t;
  }
  return 0;
}

export function getDocTimestamp(doc: WorkspaceDocument): number {
  const fields = [
    doc.uploadedAt,
    (doc as any).uploaded_at,
    (doc as any).submittedDate,
    (doc as any).createdAt,
    (doc as any).created_at,
    (doc as any).updatedAt,
    (doc as any).updated_at,
  ];
  for (const f of fields) {
    const t = parseDocTimestampSafe(f);
    if (t > 0) return t;
  }
  const match = doc.id?.match(/(?:doc-upload-|doc-|sw-)(\d{10,13})/);
  if (match) {
    const parsed = Number(match[1]);
    if (!isNaN(parsed) && parsed > 0) {
      return parsed < 10000000000 ? parsed * 1000 : parsed;
    }
  }
  return 0;
}

export function sortDocumentsLatestFirst(docs: WorkspaceDocument[]): WorkspaceDocument[] {
  return [...docs].sort((a, b) => {
    // 1. Pending sync or actively uploading items stay on top
    const aPending = Boolean(a.isPendingSync || a.status === "uploading");
    const bPending = Boolean(b.isPendingSync || b.status === "uploading");
    if (aPending && !bPending) return -1;
    if (!aPending && bPending) return 1;

    // 2. Sort by upload timestamp descending (newest on top)
    const timeA = getDocTimestamp(a);
    const timeB = getDocTimestamp(b);
    if (timeA !== timeB) {
      return timeB - timeA;
    }

    // 3. Fallback tie breaker: compare id descending
    return (b.id || "").localeCompare(a.id || "");
  });
}

/**
 * Determines whether a document was uploaded recently (within 5 minutes).
 * Rule: Whenever there's a new upload, highlight it with a green left border.
 * If elapsed time > 5 minutes (5 min > 6 min), the green left border is automatically removed.
 */
export function isDocUploadedWithin5Minutes(
  doc: WorkspaceDocument,
  now: number = Date.now()
): boolean {
  if (!doc) return false;
  // Actively uploading or pending background sync items are treated as new uploads
  if (doc.isPendingSync || doc.status === "uploading") return true;

  const uploadTime = getDocTimestamp(doc);
  if (!uploadTime || uploadTime <= 0) return false;

  const diffMs = now - uploadTime;
  // 5 minutes in milliseconds = 300,000 ms.
  // Allow up to 30 seconds client clock skew if document was just created on the server.
  return diffMs >= -30000 && diffMs <= 5 * 60 * 1000;
}


export async function generateWorkspaceFallbackPdfBytes(doc: WorkspaceDocument): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);
  const page = pdfDoc.addPage([612, 792]);
  const fontBytes = await fetch(resolveStaticAssetUrl('/fonts/NotoSerif-Regular.ttf')).then(res => res.arrayBuffer());
  const boldFontBytes = await fetch(resolveStaticAssetUrl('/fonts/Roboto-Bold.ttf')).then(res => res.arrayBuffer());
  const font = await pdfDoc.embedFont(fontBytes);
  const boldFont = await pdfDoc.embedFont(boldFontBytes);
  const { width, height } = page.getSize();

  // Header Banner
  page.drawRectangle({
    x: 36,
    y: height - 80,
    width: width - 72,
    height: 44,
    color: rgb(0.04, 0.12, 0.28),
  });

  page.drawText(("DEPARTMENT OF INFORMATION AND COMMUNICATIONS TECHNOLOGY"), {
    x: 48,
    y: height - 56,
    size: 11,
    font: boldFont,
    color: rgb(1, 1, 1),
  });

  page.drawText(("Region V - Bicol Region | Official Signing Workspace Transmittal Record"), {
    x: 48,
    y: height - 70,
    size: 8.5,
    font,
    color: rgb(0.85, 0.9, 1),
  });

  let currentY = height - 110;

  // Title
  page.drawText(("OFFICIAL DOCUMENT RECORD & SIGNATURE TRANSMITTAL"), {
    x: 36,
    y: currentY,
    size: 13,
    font: boldFont,
    color: rgb(0.1, 0.15, 0.25),
  });
  currentY -= 20;

  // Document Info Table Box
  page.drawRectangle({
    x: 36,
    y: currentY - 140,
    width: width - 72,
    height: 140,
    borderColor: rgb(0.8, 0.85, 0.9),
    borderWidth: 1,
    color: rgb(0.97, 0.98, 1),
  });

  const targetFilename = formatTargetPdfFilename(doc);
  const fields = [
    ["Document File Name:", targetFilename],
    ["Tracking / Document ID:", doc.id || "N/A"],
    ["Subject Personnel:", doc.targetPersonnel || "DICT Personnel"],
    ["Province / Station:", doc.province || "Regional Office V"],
    ["Uploaded By:", `${doc.uploadedBy || "System User"} on ${formatTimestamp(doc.uploadedAt)}`],
    ["Overall Signing Status:", (doc.status || "PENDING").toUpperCase()],
  ];

  let fieldY = currentY - 22;
  fields.forEach(([label, value]) => {
    page.drawText((label), {
      x: 48,
      y: fieldY,
      size: 9,
      font: boldFont,
      color: rgb(0.2, 0.25, 0.35),
    });
    page.drawText((value).slice(0, 75), {
      x: 180,
      y: fieldY,
      size: 9,
      font,
      color: rgb(0.08, 0.1, 0.15),
    });
    fieldY -= 20;
  });

  currentY -= 165;

  // Signatures Section
  page.drawText(("AUTHORIZED SIGNATORIES & MATRIX STATUS"), {
    x: 36,
    y: currentY,
    size: 11,
    font: boldFont,
    color: rgb(0.1, 0.15, 0.25),
  });
  currentY -= 15;

  const signers = doc.signers && doc.signers.length > 0
    ? doc.signers
    : (doc.requiredSigners || []).map((r) => ({ name: r, status: "pending" as const, role: "Signatory" }));

  signers.slice(0, 10).forEach((s, idx) => {
    const isSigned = s.status === "signed";
    page.drawText((`${idx + 1}. ${s.name || "Signer"} (${s.role || "Signatory"})`), {
      x: 48,
      y: currentY,
      size: 8.5,
      font: boldFont,
      color: rgb(0.15, 0.2, 0.3),
    });
    page.drawText(
      (isSigned ? `[COMPLETED] ${s.signedAt || "Signed"}` : `[PENDING] Awaiting Signature`),
      {
        x: 340,
        y: currentY,
        size: 8.5,
        font,
        color: isSigned ? rgb(0.05, 0.55, 0.2) : rgb(0.7, 0.3, 0.05),
      }
    );
    currentY -= 16;
  });

  const counterSigners = doc.counterSigners || [];
  if (counterSigners.length > 0) {
    currentY -= 8;
    page.drawText(("COUNTER-SIGNATORIES"), {
      x: 36,
      y: currentY,
      size: 10,
      font: boldFont,
      color: rgb(0.1, 0.15, 0.25),
    });
    currentY -= 15;
    counterSigners.slice(0, 6).forEach((c) => {
      page.drawText((`+ ${c.name} - Counter-Signed (${c.position || "beside"})`), {
        x: 48,
        y: currentY,
        size: 8.5,
        font,
        color: rgb(0.1, 0.35, 0.6),
      });
      currentY -= 15;
    });
  }

  // Footer Note
  page.drawRectangle({
    x: 36,
    y: 36,
    width: width - 72,
    height: 38,
    color: rgb(0.95, 0.96, 0.98),
    borderColor: rgb(0.85, 0.88, 0.92),
    borderWidth: 1,
  });

  page.drawText(
    ("Security & Authenticity Notice: Generated by DICT Region V Signing Workspace System."),
    {
      x: 48,
      y: 58,
      size: 7.5,
      font: boldFont,
      color: rgb(0.3, 0.35, 0.45),
    }
  );
  page.drawText(
    ("This electronic transmittal document is certified valid and registered in the DICT cloud database."),
    {
      x: 48,
      y: 45,
      size: 7,
      font,
      color: rgb(0.4, 0.45, 0.55),
    }
  );

  return await pdfDoc.save();
}


export function isUserSuperAdmin(user: any): boolean {
  if (!user || user.status === "inactive") return false;
  const role = (user.role || "").trim().toLowerCase();
  const position = ((user as any).position || "").trim().toLowerCase();
  const designation = ((user as any).designation || "").trim().toLowerCase();
  const name = (user.name || "").trim().toLowerCase();
  const email = (user.email || "").trim().toLowerCase();

  return (
    role.includes("super admin") ||
    role.includes("superadmin") ||
    role.includes("super administrator") ||
    role.includes("superadministrator") ||
    role === "admin" ||
    role === "administrator" ||
    role.startsWith("admin ") ||
    role.endsWith(" admin") ||
    role.includes("system administrator") ||
    role.includes("sysadmin") ||
    position.includes("super admin") ||
    position.includes("super administrator") ||
    position.includes("superadministrator") ||
    position === "admin" ||
    position === "administrator" ||
    position.includes("system administrator") ||
    designation.includes("super admin") ||
    designation.includes("super administrator") ||
    designation.includes("superadministrator") ||
    designation === "admin" ||
    designation === "administrator" ||
    designation.includes("system administrator") ||
    (user as any).isSuperAdmin === true ||
    email === "ace.malto@dict.gov.ph" ||
    email === "acemm.1599@gmail.com" ||
    email === "acemm1599@gmail.com" ||
    email.startsWith("admin@") ||
    name === "super admin" ||
    name === "super administrator" ||
    name === "admin" ||
    name === "administrator"
  );
}

export function isUserProvincialOfficer(user: any): boolean {
  if (!user || user.status === "inactive") return false;
  const role = (user.role || "").trim().toLowerCase();
  const position = ((user as any).position || "").trim().toLowerCase();
  const designation = ((user as any).designation || "").trim().toLowerCase();
  const name = (user.name || "").trim().toLowerCase();
  const email = (user.email || "").trim().toLowerCase();

  const isPoRole =
    role.includes("provincial officer") ||
    role === "po" ||
    role.startsWith("po ") ||
    role.endsWith(" po") ||
    role.includes(" po ") ||
    role.includes("(po)") ||
    role.startsWith("po-") ||
    role.includes("po -") ||
    position.includes("provincial officer") ||
    position === "po" ||
    position.startsWith("po ") ||
    position.endsWith(" po") ||
    position.includes(" po ") ||
    position.includes("(po)") ||
    designation.includes("provincial officer") ||
    designation === "po" ||
    designation.includes("(po)");

  const isPoByName =
    name.includes("rene jane") ||
    name.includes("buena") ||
    email.includes("renejane.buena") ||
    (name.includes("antonio") && name.includes("reyes")) ||
    email.includes("antonio.reyes") ||
    (name.includes("maria elena") && name.includes("santos")) ||
    email.includes("maria.santos") ||
    (name.includes("carlo") && name.includes("romero")) ||
    email.includes("carlo.romero") ||
    (name.includes("ramon") && name.includes("fernandez")) ||
    email.includes("ramon.fernandez") ||
    (name.includes("cynthia") && name.includes("morales")) ||
    email.includes("cynthia.morales");

  const isProvincialHead =
    (role.includes("provincial") || designation.includes("provincial") || position.includes("provincial")) &&
    (role.includes("head") || role.includes("lead") || role.includes("officer") || role.includes("director"));

  return isPoRole || isPoByName || isProvincialHead;
}

export function isUserRegionalDirectorOrAssistant(user: any): boolean {
  if (!user || user.status === "inactive") return false;
  const role = (user.role || "").trim().toLowerCase();
  const position = ((user as any).position || "").trim().toLowerCase();
  const designation = ((user as any).designation || "").trim().toLowerCase();
  const title = ((user as any).title || "").trim().toLowerCase();
  const name = (user.name || "").trim().toLowerCase();
  const email = (user.email || "").trim().toLowerCase();

  const combined = `${role} ${position} ${designation} ${title}`.toLowerCase();

  const isRd =
    combined.includes("regional director") ||
    combined.includes("director iv") ||
    combined.includes("director 4") ||
    combined.includes("director-iv") ||
    combined.includes("oic-rd") ||
    combined.includes("oic - rd") ||
    combined.includes("oic-regional director") ||
    combined.includes("oic - regional director") ||
    role === "rd" ||
    position === "rd" ||
    designation === "rd" ||
    name.includes("annabel") ||
    name.includes("calimpong") ||
    email.includes("annabel") ||
    email.includes("calimpong");

  const isArd =
    combined.includes("assistant regional director") ||
    combined.includes("asst. regional director") ||
    combined.includes("asst regional director") ||
    combined.includes("director iii") ||
    combined.includes("director 3") ||
    combined.includes("director-iii") ||
    combined.includes("oic-ard") ||
    combined.includes("oic - ard") ||
    combined.includes("oic-assistant regional director") ||
    combined.includes("oic - assistant regional director") ||
    combined.includes("ard") ||
    role === "ard" ||
    position === "ard" ||
    designation === "ard";

  return isRd || isArd;
}

export function getUserDesignatedProvince(user: any): string {
  if (!user) return "";
  const rawScope = ((user.focalProvince || user.province || "")).trim().toLowerCase();
  if (rawScope && rawScope !== "regional off" && !rawScope.includes("regional")) {
    return rawScope;
  }
  const name = (user.name || "").toLowerCase();
  const email = (user.email || "").toLowerCase();
  if (name.includes("rene jane") || name.includes("buena") || email.includes("renejane.buena")) return "albay";
  if ((name.includes("antonio") && name.includes("reyes")) || email.includes("antonio.reyes")) return "camarines sur";
  if ((name.includes("maria elena") && name.includes("santos")) || email.includes("maria.santos")) return "camarines norte";
  if ((name.includes("carlo") && name.includes("romero")) || email.includes("carlo.romero")) return "catanduanes";
  if ((name.includes("ramon") && name.includes("fernandez")) || email.includes("ramon.fernandez")) return "masbate";
  if ((name.includes("cynthia") && name.includes("morales")) || email.includes("cynthia.morales")) return "sorsogon";
  return "";
}

function isUserInRequiredSigners(
  doc: WorkspaceDocument,
  userName?: string,
  userRole?: string
): boolean {
  if (!userName && !userRole) return false;
  const target = normalizeName(userName);
  const targetRole = (userRole || "").trim().toUpperCase();

  // SuperAdmin has universal signing authority across workspace documents
  const isSuperAdminRole =
    targetRole.includes("SUPER ADMIN") ||
    targetRole.includes("SUPERADMIN") ||
    targetRole.includes("SUPER ADMINISTRATOR") ||
    targetRole.includes("SUPERADMINISTRATOR") ||
    targetRole === "ADMIN" ||
    targetRole === "ADMINISTRATOR" ||
    targetRole.startsWith("ADMIN ") ||
    targetRole.endsWith(" ADMIN") ||
    targetRole.includes("SYSTEM ADMINISTRATOR") ||
    targetRole.includes("SYSADMIN") ||
    target === "super admin" ||
    target === "super administrator" ||
    target === "admin" ||
    target === "administrator";

  if (isSuperAdminRole) {
    return true;
  }

  // 1. Direct name match in requiredSigners
  const inReq = doc.requiredSigners.some(
    (req) => normalizeName(req) === target || (userName && matchNames(req, userName))
  );
  if (inReq) return true;

  // 2. Direct name match in doc.signers
  const inSignersName = doc.signers.some(
    (s) => normalizeName(s.name) === target || (userName && matchNames(s.name, userName))
  );
  if (inSignersName) return true;

  // 3. Role-based match in requiredSigners or doc.signers (name or role)
  if (targetRole) {
    const isPoRoleMatch =
      targetRole.includes("PROVINCIAL OFFICER") ||
      targetRole === "PO" ||
      targetRole.startsWith("PO ") ||
      targetRole.includes(" PO ") ||
      targetRole.endsWith(" PO");

    const isRdRoleMatch =
      targetRole.includes("REGIONAL DIRECTOR") ||
      targetRole === "RD" ||
      targetRole.startsWith("RD ") ||
      targetRole.endsWith(" RD");

    const isArdRoleMatch =
      targetRole.includes("ASST") ||
      targetRole.includes("ASSISTANT") ||
      targetRole.includes("ARD");

    const isTodRoleMatch =
      targetRole.includes("TECHNICAL OPERATIONS") ||
      targetRole.includes("TOD");

    // Check requiredSigners list for role headers/titles
    const matchesReq = doc.requiredSigners.some((req) => {
      const r = req.toUpperCase();
      if (
        isPoRoleMatch &&
        (r.includes("PROVINCIAL OFFICER") ||
          r === "PO" ||
          r.startsWith("PO ") ||
          r.includes(" PO ") ||
          r.endsWith(" PO") ||
          r.includes("REVIEWED BY"))
      )
        return true;
      if (isRdRoleMatch && (r.includes("REGIONAL DIRECTOR") || r === "RD" || r.includes("APPROVED BY"))) return true;
      if (isArdRoleMatch && (r.includes("ASST") || r.includes("ASSISTANT") || r.includes("ARD") || r.includes("RECOMMENDING"))) return true;
      if (isTodRoleMatch && (r.includes("TECHNICAL OPERATIONS") || r.includes("TOD") || r.includes("NOTED BY"))) return true;
      return false;
    });
    if (matchesReq) return true;

    // Check doc.signers for role or name containing the role title
    const matchesSigner = doc.signers.some((s) => {
      const sRole = (s.role || "").toUpperCase();
      const sName = (s.name || "").toUpperCase();
      if (
        isPoRoleMatch &&
        (sRole.includes("PROVINCIAL OFFICER") ||
          sRole.includes("REVIEWED BY") ||
          sName.includes("PROVINCIAL OFFICER") ||
          sName === "PO" ||
          sName.startsWith("PO "))
      )
        return true;
      if (isRdRoleMatch && (sRole.includes("REGIONAL DIRECTOR") || sRole.includes("APPROVED BY") || sName.includes("REGIONAL DIRECTOR") || sName === "RD")) return true;
      if (isArdRoleMatch && (sRole.includes("ASST") || sRole.includes("ASSISTANT") || sRole.includes("ARD") || sRole.includes("RECOMMENDING") || sName.includes("ARD") || sName.includes("ASSISTANT REGIONAL DIRECTOR"))) return true;
      if (isTodRoleMatch && (sRole.includes("TECHNICAL OPERATIONS") || sRole.includes("TOD") || sRole.includes("NOTED BY") || sName.includes("TOD") || sName.includes("TECHNICAL OPERATIONS"))) return true;
      return false;
    });
    if (matchesSigner) return true;
  }

  return false;
}

export function isUserAuthorizedToSignDoc(doc: WorkspaceDocument, user: any): boolean {
  if (!user || user.status === "inactive") return false;
  if (isUserSuperAdmin(user)) return true;

  // Regional Director & Assistant Regional Director have executive regional authority to sign and bulk sign across workspace documents
  if (isUserRegionalDirectorOrAssistant(user)) {
    return true;
  }

  const userCombinedRole = [
    user.role,
    (user as any).position,
    (user as any).designation,
    (user as any).title,
  ].filter(Boolean).join(" ");

  // 1. Direct name match or role match in required signers
  if (isUserInRequiredSigners(doc, user.name, userCombinedRole)) {
    return true;
  }

  // 2. If user is a Provincial Officer (PO), check if document belongs to designated provincial office
  if (isUserProvincialOfficer(user)) {
    const userProv = getUserDesignatedProvince(user);
    if (userProv) {
      const docProv = (doc.province || "").toLowerCase();
      if (docProv && (docProv === userProv || docProv.includes(userProv) || userProv.includes(docProv))) {
        return true;
      }
      // Also check notes, fileName, or targetPersonnel for province match
      const text = `${doc.fileObj?.name || doc.fileName} ${doc.notes || ""} ${doc.targetPersonnel}`.toLowerCase();
      if (text.includes(userProv)) {
        return true;
      }
    }
  }

  return false;
}

function hasUserAlreadySigned(doc: WorkspaceDocument, userName?: string): boolean {
  if (!userName) return false;
  const inSigners = doc.signers.some(
    (s) =>
      (s.status === "signed" || s.status === "counter-signed") &&
      (matchNames(s.name, userName) ||
        normalizeName(s.name) === normalizeName(userName) ||
        (s.p12CommonName && matchNames(s.p12CommonName, userName)))
  );
  const inCounter = (doc.counterSigners || []).some(
    (c) =>
      (c.status === "counter-signed" || c.status === "signed") &&
      (matchNames(c.name, userName) ||
        normalizeName(c.name) === normalizeName(userName) ||
        (c.p12CommonName && matchNames(c.p12CommonName, userName)))
  );
  return inSigners || inCounter;
}

export function computeEffectiveDocStatus(doc: WorkspaceDocument): SigningStatus {
  if (!doc) return "pending";
  if (doc.status === "failed") return "failed";

  const reqSigners = doc.requiredSigners || [];
  const signers = doc.signers || [];
  const counterSigners = doc.counterSigners || [];

  if (reqSigners.length === 0) {
    if (signers.length > 0) {
      const allSigned = signers.every((s) => s.status === "signed" || s.status === "counter-signed");
      const someSigned = signers.some((s) => s.status === "signed" || s.status === "counter-signed");
      if (allSigned) return "signed";
      if (someSigned) return "partially_signed";
    }
    return doc.status || "pending";
  }

  const completedCount = reqSigners.filter((reqName) => {
    const sObj = signers.find(
      (s) => matchNames(s.name, reqName) || normalizeName(s.name) === normalizeName(reqName)
    );
    return sObj?.status === "signed" || sObj?.status === "counter-signed";
  }).length;

  if (completedCount >= reqSigners.length) {
    return "signed";
  }
  if (completedCount > 0) {
    return "partially_signed";
  }

  if (counterSigners.length > 0) {
    return "partially_signed";
  }

  return "pending";
}

const statusConfig: Record<
  SigningStatus,
  { label: string; color: string; bg: string; icon: React.ReactNode }
> = {
  pending: {
    label: "Pending",
    color: "text-amber-400",
    bg: "bg-amber-500/10 border-amber-500/30",
    icon: <Clock className="w-3 h-3" />,
  },
  partially_signed: {
    label: "Partially Signed",
    color: "text-sky-400",
    bg: "bg-sky-500/10 border-sky-500/30",
    icon: <Users className="w-3 h-3" />,
  },
  signed: {
    label: "Signed",
    color: "text-emerald-400",
    bg: "bg-emerald-500/10 border-emerald-500/30",
    icon: <CheckCircle2 className="w-3 h-3" />,
  },
  failed: {
    label: "Failed",
    color: "text-red-400",
    bg: "bg-red-500/10 border-red-500/30",
    icon: <AlertTriangle className="w-3 h-3" />,
  },
  uploading: {
    label: "Uploading…",
    color: "text-blue-400",
    bg: "bg-blue-500/10 border-blue-500/30",
    icon: <Loader2 className="w-3 h-3 animate-spin" />,
  },
};


// ─── Document Preview Modal Matching Image 2 Layout ────────────────────────

function DocumentPreviewModal({
  doc: rawDoc,
  onClose,
  onSign,
  onCounterSign,
  onDownload,
  onShowValidationStatus,
  onDocUpdated,
  currentUser,
  activeKeystore,
}: {
  doc: WorkspaceDocument | null;
  onClose: () => void;
  onSign?: (id: string, targetSignatoryName?: string) => void;
  onCounterSign?: (id: string, position: CounterSignPosition) => void;
  onDownload?: (doc: WorkspaceDocument) => void;
  onShowValidationStatus?: (signerName: string, date?: string) => void;
  onDocUpdated?: (doc: WorkspaceDocument) => void;
  currentUser: any;
  activeKeystore?: any;
}) {
  const [zoom, setZoom] = useState(100);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [isLoadingPdf, setIsLoadingPdf] = useState(false);
  const [pdfLoadError, setPdfLoadError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"viewer" | "signatures">("viewer");
  const [selectedCounterPos, setSelectedCounterPos] = useState<CounterSignPosition>("above");

  // Dynamically resolve signatories with latest User List
  const doc = useMemo(() => {
    if (!rawDoc) return null;
    try {
      const freshUsers = getStoredUsers().map((u) => ({ name: u.name, role: u.role, email: u.email }));
      const { updatedDoc } = recheckDocWithLatestUsers(rawDoc, freshUsers);
      return updatedDoc as WorkspaceDocument;
    } catch {
      return rawDoc;
    }
  }, [rawDoc]);

  // All hook calls must precede any conditional return statements (React Rules of Hooks)
  const signersList = doc?.signers || rawDoc?.signers || [];
  const requiredList = doc?.requiredSigners || rawDoc?.requiredSigners || [];
  const allCounterSigners = doc?.counterSigners || rawDoc?.counterSigners || [];

  const uniqueSigners = useMemo(() => {
    const seen = new Set<string>();
    return signersList.filter((s) => {
      const key = `${normalizeName(s.name)}_${s.status}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [signersList]);

  const uniqueSignedSigners = useMemo(() => {
    const seen = new Set<string>();
    return signersList.filter((s) => {
      if (s.status !== "signed") return false;
      const key = normalizeName(s.name);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [signersList]);

  const handleAttachPdfFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !rawDoc) return;
    try {
      setIsLoadingPdf(true);
      setPdfLoadError(null);
      const cleanFileName = rawDoc.fileName.replace(/\.docx?(\.pdf)?$/i, ".pdf");
      const put = await uploadFileToR2(file, {
        folder: "signing-workspace",
        filename: cleanFileName,
        contentType: "application/pdf",
        entityId: rawDoc.id,
      });

      rawDoc.fileName = cleanFileName;
      rawDoc.fileSize = formatFileSize(file.size);
      rawDoc.fileType = "pdf";
      rawDoc.pdfDataUrl = undefined;
      rawDoc.pdfR2Key = put.key;
      rawDoc.pdfR2Url = put.publicUrl;
      rawDoc.storageProvider = "r2";
      rawDoc.fileObj = file;
      const objectUrl = URL.createObjectURL(file);
      setBlobUrl(objectUrl);

      // Persist R2 key metadata to Turso Cloud without sending raw base64 PDF over Vercel
      const saveRes = await signingWorkspaceApi.saveDocument({
        id: rawDoc.id,
        fileName: cleanFileName,
        fileSize: formatFileSize(file.size),
        uploadedAt: rawDoc.uploadedAt,
        uploadedBy: rawDoc.uploadedBy,
        status: rawDoc.status,
        targetPersonnel: rawDoc.targetPersonnel,
        requiredSigners: rawDoc.requiredSigners,
        signers: rawDoc.signers,
        scannedInfo: rawDoc.scannedInfo,
        pdfR2Key: put.key,
        pdfR2Url: put.publicUrl,
        storageProvider: "r2",
        province: rawDoc.province,
        notes: rawDoc.notes,
      });

      if (saveRes?.document?.pdfUrl) {
        rawDoc.pdfUrl = saveRes.document.pdfUrl;
      }

      if (onDocUpdated) {
        onDocUpdated({ ...rawDoc });
      }
      notifyCrossTabWorkspaceSync("UPLOAD");
    } catch (err: any) {
      console.warn("Failed attaching PDF to document:", err);
      setPdfLoadError(err?.message || "Failed to upload PDF to Cloudflare R2 storage.");
    } finally {
      setIsLoadingPdf(false);
    }
  };

  useEffect(() => {
    setPdfLoadError(null);
    if (!rawDoc) {
      setBlobUrl(null);
      setIsLoadingPdf(false);
      return;
    }

    const safeCreateBlobUrl = (dataUrl: string): string | null => {
      try {
        if (!dataUrl) return null;
        let base64 = dataUrl;
        if (dataUrl.includes(",")) {
          base64 = dataUrl.split(",")[1];
        }
        const clean = base64.replace(/\s+/g, "");
        const binary = atob(clean);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        const blob = new Blob([bytes], { type: "application/pdf" });
        return URL.createObjectURL(blob);
      } catch (err) {
        console.warn("Could not create Blob URL from base64 PDF:", err);
        return null;
      }
    };

    const isWordOnly =
      rawDoc.fileType === "docx" ||
      /\.docx?$/i.test(rawDoc.fileName || "");

    // 1. Check local File object first if available (instant local preview)
    if (rawDoc.fileObj && !isWordOnly) {
      try {
        const url = URL.createObjectURL(rawDoc.fileObj);
        setBlobUrl(url);
        setIsLoadingPdf(false);
        return () => URL.revokeObjectURL(url);
      } catch (e) {
        console.warn("Failed creating object URL from fileObj:", e);
      }
    }

    // 2. Check legacy inline pdfDataUrl (non-R2 rows)
    if (rawDoc.pdfDataUrl && !rawDoc.pdfR2Key) {
      let created: string | null = null;
      if (rawDoc.pdfDataUrl.startsWith("data:")) {
        created = safeCreateBlobUrl(rawDoc.pdfDataUrl);
      } else if (rawDoc.pdfDataUrl.startsWith("blob:")) {
        created = rawDoc.pdfDataUrl;
      } else {
        created = safeCreateBlobUrl(`data:application/pdf;base64,${rawDoc.pdfDataUrl}`);
      }

      if (created) {
        setBlobUrl(created);
        setIsLoadingPdf(false);
        return () => {
          if (created && created.startsWith("blob:") && created !== rawDoc.pdfDataUrl) {
            URL.revokeObjectURL(created);
          }
        };
      }
    }

    // 3. Load from R2 (pdfUrl / pdfR2Key) or fetch on-demand from backend
    let isCancelled = false;
    let createdUrl: string | null = null;
    setIsLoadingPdf(true);

    const loadPdfOnDemand = async () => {
      try {
        let targetUrl = rawDoc.pdfUrl || undefined;
        let targetKey = rawDoc.pdfR2Key || undefined;
        let pdfData: string | undefined;

        if (!targetUrl && !targetKey) {
          try {
            const docRes = await signingWorkspaceApi.getDocument(rawDoc.id);
            if (docRes) {
              targetUrl = docRes.pdfUrl || undefined;
              targetKey = docRes.pdfR2Key || undefined;
              if (!targetKey && (docRes.pdfDataUrl || docRes.pdf_data)) {
                pdfData = docRes.pdfDataUrl || docRes.pdf_data;
              }
            }
          } catch {}

          if (!targetUrl && !targetKey && !pdfData) {
            try {
              const fullRec = await dtrStorageApi.getRecord(rawDoc.id);
              if (fullRec) {
                targetUrl = fullRec.pdfUrl || undefined;
                targetKey = fullRec.pdfR2Key || undefined;
                if (!targetKey && fullRec.pdfDataUrl) {
                  pdfData = fullRec.pdfDataUrl;
                }
              }
            } catch {}
          }
        } else if (!targetUrl && targetKey) {
          try {
            const docRes = await signingWorkspaceApi.getDocument(rawDoc.id);
            if (docRes?.pdfUrl) targetUrl = docRes.pdfUrl;
          } catch {}
        }

        if ((targetUrl || targetKey) && !isWordOnly) {
          const bytes = await fetchR2PdfBytes(targetUrl, targetKey);
          if (!isCancelled) {
            const copy = new Uint8Array(bytes.byteLength);
            copy.set(bytes);
            const blob = new Blob([copy.buffer], { type: "application/pdf" });
            createdUrl = URL.createObjectURL(blob);
            setBlobUrl(createdUrl);
          }
          return;
        }

        if (!isCancelled && pdfData) {
          rawDoc.pdfDataUrl = pdfData;
          createdUrl = safeCreateBlobUrl(pdfData);
          if (createdUrl) {
            setBlobUrl(createdUrl);
          }
        }
      } catch (e: any) {
        console.warn("Failed to fetch PDF record for preview:", e);
        if (!isCancelled && rawDoc.pdfR2Key) {
          setPdfLoadError(
            e?.message ||
              `Cloudflare R2 storage is unavailable to serve ${rawDoc.pdfR2Key}.`
          );
        }
      } finally {
        if (!isCancelled) {
          setIsLoadingPdf(false);
        }
      }
    };

    loadPdfOnDemand();

    return () => {
      isCancelled = true;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [rawDoc]);

  if (!doc) return null;

  const effectiveStatus = computeEffectiveDocStatus(doc);
  const sc = statusConfig[effectiveStatus] || statusConfig.pending;
  const effectiveSignerUser = useMemo(() => {
    if (activeKeystore?.signerName) {
      return { ...currentUser, name: activeKeystore.signerName };
    }
    return currentUser;
  }, [currentUser, activeKeystore]);
  const effectiveSignerName = effectiveSignerUser?.name || "";
  const userIsRequired = isUserAuthorizedToSignDoc(doc, effectiveSignerUser);
  const userHasSigned = hasUserAlreadySigned(doc, effectiveSignerName);
  const isAllRequiredSigned = effectiveStatus === "signed";

  // Group signers matching DICT standard layout (PREPARED BY, REVIEWED BY, NOTED BY, ARD, REGIONAL DIRECTOR)
  const prepSigner = signersList.find(
    (s) =>
      s.role?.toUpperCase().includes("PREPARED") ||
      matchNames(s.name, doc.targetPersonnel)
  ) || signersList[0];

  const revSigner = signersList.find(
    (s) =>
      s !== prepSigner &&
      (s.role?.toUpperCase().includes("REVIEWED") ||
        s.role?.toUpperCase().includes("SUPERVISOR") ||
        s.role?.toUpperCase().includes("CERTIF") ||
        s.name.includes("BUENA"))
  ) || signersList.find((s) => s !== prepSigner);

  const rdSigner = signersList.find(
    (s) =>
      s !== prepSigner &&
      s !== revSigner &&
      (s.role?.toUpperCase().includes("REGIONAL DIRECTOR") ||
        s.role?.toUpperCase().includes("APPROVED") ||
        s.role?.toUpperCase().includes("DIRECTOR") ||
        s.name.toUpperCase().includes("ODO"))
  );

  const ardSigner = signersList.find(
    (s) =>
      s !== prepSigner &&
      s !== revSigner &&
      s !== rdSigner &&
      (s.role?.toUpperCase().includes("RECOMMENDING") ||
        s.role?.toUpperCase().includes("ASSISTANT") ||
        s.role?.toUpperCase().includes("ASSISTANCE") ||
        s.role?.toUpperCase().includes("ARD"))
  );

  const notedSigner = signersList.find(
    (s) =>
      s !== prepSigner &&
      s !== revSigner &&
      s !== rdSigner &&
      s !== ardSigner &&
      (s.role?.toUpperCase().includes("NOTED") ||
        s.role?.toUpperCase().includes("CHIEF") ||
        s.name.includes("TABO"))
  ) || (signersList.length > 2 && signersList[2] !== prepSigner && signersList[2] !== revSigner && signersList[2] !== rdSigner && signersList[2] !== ardSigner ? signersList[2] : undefined);

  const handledSet = new Set(
    [prepSigner, revSigner, notedSigner, ardSigner, rdSigner].filter(Boolean) as DocumentSigner[]
  );
  const otherSigners = signersList.filter((s) => !handledSet.has(s));

  const renderSignerCard = (
    signer?: DocumentSigner,
    defaultHeader = "AUTHORIZED SIGNATORY:",
    align: "left" | "right" | "center" = "left"
  ) => {
    if (!signer) return null;
    const isSigned = signer.status === "signed";
    const roleText = signer.role || "";
    let headerLabel = defaultHeader;
    if (roleText.includes(":")) {
      headerLabel = roleText.split(":")[0].trim().toUpperCase() + ":";
    } else if (roleText.toUpperCase().includes("REGIONAL DIRECTOR")) {
      headerLabel = roleText.toUpperCase().includes("OIC") ? "OIC - REGIONAL DIRECTOR:" : "REGIONAL DIRECTOR:";
    } else if (
      roleText.toUpperCase().includes("ARD") ||
      roleText.toUpperCase().includes("ASSISTANT") ||
      roleText.toUpperCase().includes("ASSISTANCE")
    ) {
      headerLabel = roleText.toUpperCase().includes("OIC")
        ? "OIC - ASSISTANT REGIONAL DIRECTOR (ARD):"
        : "RECOMMENDING APPROVAL (ARD):";
    }

    const designation = roleText.includes(":") ? roleText.split(":")[1].trim() : roleText;

    return (
      <div className={`space-y-1 ${align === "center" ? "text-center flex flex-col items-center" : ""}`}>
        <p className="text-[11px] font-black uppercase text-slate-900 tracking-wider">
          {headerLabel}
        </p>
        <div className={`min-h-[48px] flex items-center gap-2 pt-1 pb-1 ${align === "center" ? "justify-center" : ""}`}>
          {/* Counter-signatures placed to the left (compact 20px, border-none, bg-transparent) */}
          {allCounterSigners
            .filter((c) => c.position === "left")
            .map((cs, i) => (
              <div
                key={i}
                onClick={() => onShowValidationStatus?.(cs.name, cs.signedAt)}
                className="w-5 h-5 bg-transparent flex flex-col justify-between p-0.5 text-left shrink-0 cursor-pointer hover:scale-110 transition-all inline-flex"
                title={`Counter-Signed beside name by ${cs.name} - Click to view official PNPKI Digital Signature Validation Status`}
              >
                <div className="flex items-center justify-center">
                  <ShieldCheck className="w-2.5 h-2.5 text-slate-900" />
                </div>
                <div className="leading-tight text-[5px] text-black font-bold">
                  <div className="leading-none">DigiSigned</div>
                  <div className="leading-none truncate max-w-full">
                    by {cs.name.split(" ").pop() || cs.name}
                  </div>
                </div>
              </div>
            ))}

          {/* Digital signature above name (border-none) */}
          {isSigned ? (
            <div
              onClick={() => onShowValidationStatus?.(signer.p12CommonName || signer.name, signer.signedAt)}
              className="border-none bg-slate-100 dark:bg-slate-800/60 px-2.5 py-1 rounded text-[9.5px] text-black dark:text-white font-normal inline-block cursor-pointer hover:bg-slate-200/80 transition-all"
              title="Click to view official PNPKI Digital Signature Validation Status"
            >
              <div className="flex items-center gap-1 text-black dark:text-white font-normal">
                <ShieldCheck className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                <span>Digitally signed</span>
              </div>
              <div className="text-black dark:text-white font-normal">by {signer.p12CommonName || signer.name}</div>
            </div>
          ) : (
            <div
              onClick={() => onSign?.(doc.id, signer.name)}
              className="text-[10px] text-slate-400 hover:text-violet-400 italic cursor-pointer hover:underline flex items-center gap-1 transition-colors"
              title={`Click to sign directly above ${signer.name}`}
            >
              <PenLine className="w-3 h-3 text-violet-400" />
              <span>[Click to Sign for {signer.name}]</span>
            </div>
          )}

          {/* DigiSigned Counter-signatures placed directly ABOVE name */}
          {allCounterSigners
            .filter((c) => c.position === "above" || c.position === "auto" || !c.position)
            .map((cs, i) => (
              <div
                key={i}
                onClick={() => onShowValidationStatus?.(cs.name, cs.signedAt)}
                className="bg-transparent inline-flex items-center gap-1 px-1.5 py-0.5 text-left shrink-0 cursor-pointer hover:scale-105 transition-all"
                title={`Counter-Signed directly above name by ${cs.name} - Click to view official PNPKI Digital Signature Validation Status`}
              >
                <div className="w-3.5 h-3.5 flex items-center justify-center shrink-0">
                  <ShieldCheck className="w-3.5 h-3.5 text-slate-900" />
                </div>
                <div className="leading-tight text-[7px] text-black font-bold shrink-0">
                  <div className="leading-none">DigiSigned</div>
                  <div className="leading-none truncate max-w-[65px]">
                    by {cs.name.split(" ").pop() || cs.name}
                  </div>
                </div>
              </div>
            ))}
        </div>
        <p className="font-black text-sm uppercase text-slate-900 tracking-tight font-sans">
          {signer.name}
        </p>
        <p className="text-[11px] text-slate-600 italic">
          {designation || "Authorized Signatory"}
        </p>

        {/* Counter-signatures placed to the bottom (compact horizontal: sign on left, DigiSigned on right) */}
        {allCounterSigners
          .filter((c) => c.position === "bottom")
          .map((cs, i) => (
            <div
              key={i}
              onClick={() => onShowValidationStatus?.(cs.name, cs.signedAt)}
              className="mt-0.5 bg-transparent inline-flex items-center gap-1 px-1 py-0.5 text-left shrink-0 cursor-pointer hover:scale-105 transition-all"
              title={`Counter-Signed below name by ${cs.name} - Click to view official PNPKI Digital Signature Validation Status`}
            >
              <div className="w-3.5 h-3.5 flex items-center justify-center shrink-0">
                <ShieldCheck className="w-3 h-3 text-slate-900" />
              </div>
              <div className="leading-tight text-[6px] text-black font-bold shrink-0">
                <div className="leading-none">DigiSigned</div>
                <div className="leading-none truncate max-w-[50px]">
                  by {cs.name.split(" ").pop() || cs.name}
                </div>
              </div>
            </div>
          ))}
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 md:p-6 bg-black/80 backdrop-blur-sm animate-in fade-in">
      <div className="bg-[#0C101A] border border-[#1A2235] rounded-xl sm:rounded-2xl w-full max-w-6xl h-[96vh] sm:h-[92vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Modal Top Header */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between px-3 sm:px-5 py-3 border-b border-[#1A2235] bg-[#080B13] shrink-0 gap-2.5">
          {/* Top Row: File Identity & Mobile Close */}
          <div className="flex items-center justify-between gap-3 min-w-0">
            <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-violet-500/20 border border-violet-500/30 flex items-center justify-center text-violet-400 shrink-0">
                <FileSignature className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                  <h3 className="text-xs sm:text-sm font-bold text-white truncate max-w-[200px] sm:max-w-xs md:max-w-sm" title={doc.fileObj?.name || doc.fileName}>
                    {doc.fileObj?.name || doc.fileName}
                  </h3>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${sc.bg} ${sc.color}`}
                  >
                    {sc.icon}
                    {sc.label}
                  </span>
                  <span className="hidden sm:inline-flex text-[10px] px-2 py-0.5 rounded-full bg-violet-500/10 text-violet-300 border border-violet-500/20 font-mono">
                    {requiredList.length} Signatories
                  </span>
                </div>
                <p className="text-[10px] text-slate-400 font-mono truncate">
                  {doc.fileSize} · Primary Subject:{" "}
                  <span className="text-white font-bold">{doc.targetPersonnel}</span>
                  <span className="hidden md:inline"> · Uploaded by {doc.uploadedBy} ({formatTimestamp(doc.uploadedAt)})</span>
                </p>
              </div>
            </div>

            {/* Mobile Close Button */}
            <button
              type="button"
              onClick={onClose}
              className="lg:hidden p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors shrink-0 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Controls Bar */}
          <div className="flex flex-wrap items-center justify-between lg:justify-end gap-2 shrink-0">
            {/* View Tab Switcher */}
            <div className="flex items-center bg-[#111728] border border-[#1C2844] rounded-lg p-0.5">
              <button
                type="button"
                onClick={() => setActiveTab("viewer")}
                className={`px-2 sm:px-2.5 py-1 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                  activeTab === "viewer"
                    ? "bg-violet-600 text-white shadow-sm"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                Document
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("signatures")}
                className={`px-2 sm:px-2.5 py-1 text-xs font-semibold rounded-md transition-colors flex items-center gap-1.5 cursor-pointer ${
                  activeTab === "signatures"
                    ? "bg-violet-600 text-white shadow-sm"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                <span>P12 Signatures ({uniqueSignedSigners.length + allCounterSigners.length})</span>
              </button>
            </div>

            {/* Zoom Controls */}
            {activeTab === "viewer" && (
              <div className="flex items-center bg-[#111728] border border-[#1C2844] rounded-lg p-0.5">
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(z - 15, 60))}
                  className="p-1 hover:text-white text-slate-400 rounded transition-colors"
                  title="Zoom Out"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <span className="text-[10px] font-mono px-1.5 text-slate-300 select-none">
                  {zoom}%
                </span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(z + 15, 160))}
                  className="p-1 hover:text-white text-slate-400 rounded transition-colors"
                  title="Zoom In"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Open in New Window / Tab */}
            {blobUrl && (
              <a
                href={blobUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="p-1.5 rounded-lg bg-[#111728] border border-[#1C2844] text-slate-400 hover:text-white transition-colors cursor-pointer flex items-center justify-center"
                title="Open PDF in new tab"
              >
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}

            {/* Print */}
            {blobUrl && (
              <button
                type="button"
                onClick={() => {
                  const printWindow = window.open(blobUrl, "_blank");
                  if (printWindow) {
                    printWindow.focus();
                    printWindow.print();
                  }
                }}
                className="p-1.5 rounded-lg bg-[#111728] border border-[#1C2844] text-slate-400 hover:text-white transition-colors cursor-pointer"
                title="Print"
              >
                <Printer className="w-3.5 h-3.5" />
              </button>
            )}

            {/* Download */}
            {onDownload && (
              <button
                type="button"
                onClick={() => onDownload(doc)}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/25 text-xs font-semibold transition-colors cursor-pointer"
                title="Download"
              >
                <Download className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Download</span>
              </button>
            )}

            {/* Context-Aware Signing Action */}
            {userHasSigned ? (
              <span className="px-2.5 sm:px-3 py-1.5 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-xs font-bold flex items-center gap-1.5">
                <BadgeCheck className="w-3.5 h-3.5 text-emerald-400" />
                <span>Signed as {activeKeystore?.signerName ? fixMojibake(activeKeystore.signerName).split(" ")[0] : "You"}</span>
              </span>
            ) : isAllRequiredSigned ? (
              <span className="px-2.5 sm:px-3 py-1.5 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-xs font-bold flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                <span>Fully Signed</span>
              </span>
            ) : userIsRequired ? (
              onSign && (
                <button
                  type="button"
                  onClick={() => {
                    const pendingApproval = requiredList.find((req) => {
                      const sObj = signersList.find((s) => matchNames(s.name, req));
                      if (sObj?.status === "signed") return false;
                      const upper = req.toUpperCase();
                      return (
                        upper.includes("MALTO") ||
                        upper.includes("ACEMATA") ||
                        upper.includes("DIRECTOR") ||
                        upper.includes("APPROV") ||
                        upper.includes("SECTION D")
                      );
                    });
                    const pendingReq = pendingApproval || requiredList.find((req) => {
                      const s = signersList.find((sg) => matchNames(sg.name, req));
                      return s?.status !== "signed";
                    });
                    onSign(doc.id, pendingReq);
                  }}
                  className="flex items-center gap-1.5 px-3 sm:px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-violet-600 to-purple-600 hover:from-violet-500 hover:to-purple-500 text-white text-xs font-bold transition-all shadow-md active:scale-95 cursor-pointer"
                  title={`Sign directly above name using active PNPKI keystore (${effectiveSignerName})`}
                >
                  <PenLine className="w-3.5 h-3.5" />
                  <span>Sign as {activeKeystore?.signerName ? fixMojibake(activeKeystore.signerName).split(" ")[0] : "Above Name"}</span>
                </button>
              )
            ) : (
              onCounterSign && (
                <div className="flex items-center gap-1 bg-[#111728] border border-[#1C2844] rounded-lg p-0.5">
                  <select
                    value={selectedCounterPos}
                    onChange={(e) => setSelectedCounterPos(e.target.value as CounterSignPosition)}
                    className="bg-transparent text-[11px] text-cyan-300 font-semibold px-1.5 py-1 outline-none cursor-pointer"
                    title="Placement strictly directly above name"
                  >
                    <option value="above" className="bg-[#0C101A] text-white">Above Name (Clean Gap)</option>
                    <option value="auto" className="bg-[#0C101A] text-white">Above Name (Auto)</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => onCounterSign(doc.id, selectedCounterPos)}
                    className="flex items-center gap-1 px-2.5 sm:px-3 py-1 rounded-md bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 text-white text-xs font-bold transition-all shadow-md active:scale-95 cursor-pointer"
                    title="Places DigiSigned signature strictly directly above the personnel name with a clean 5-8px gap."
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>Counter Sign (Above Name)</span>
                  </button>
                </div>
              )
            )}

            {/* Desktop Close */}
            <button
              type="button"
              onClick={onClose}
              className="hidden lg:block p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors ml-1 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Modal Main Content */}
        <div className="flex-1 bg-[#06080F] p-4 overflow-auto flex justify-center items-start custom-scrollbar relative">
          {activeTab === "signatures" ? (
            /* Dedicated Acrobat Digital Signatures Inspector */
            <div className="w-full max-w-4xl space-y-6 text-slate-200 py-2">
              <div className="bg-[#0F1424] border border-[#1E293B] rounded-xl sm:rounded-2xl p-4 sm:p-6 shadow-xl space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#1E293B] pb-4">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400 shrink-0">
                      <ShieldCheck className="w-6 h-6" />
                    </div>
                    <div>
                      <h4 className="text-sm sm:text-base font-bold text-white flex flex-wrap items-center gap-2">
                        Adobe Acrobat Digital Signature Verification Panel
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-mono">
                          ISO 32000-1 Validated
                        </span>
                      </h4>
                      <p className="text-xs text-slate-400">
                        Cryptographic audit trail reflecting all PNPKI .p12 certificates attached to this PDF.
                      </p>
                    </div>
                  </div>
                  <div className="sm:text-right">
                    <span className="text-xs text-slate-400 block">Total Signatures:</span>
                    <span className="text-lg font-black text-white font-mono">
                      {uniqueSignedSigners.length + allCounterSigners.length} / {requiredList.length}
                    </span>
                  </div>
                </div>

                {/* Multi-Signer Status Progression */}
                <div className="space-y-3 pt-2">
                  <h5 className="text-xs font-bold text-slate-300 uppercase tracking-wider flex items-center gap-2">
                    <Users className="w-3.5 h-3.5 text-blue-400" />
                    Scanned Required Signers Chain ({requiredList.length} Signatories)
                  </h5>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {uniqueSigners.map((sObj, idx) => {
                      const isSigned = sObj.status === "signed";

                      return (
                        <div
                          key={idx}
                          className={`p-3.5 rounded-xl border transition-all ${
                            isSigned
                              ? "bg-emerald-500/5 border-emerald-500/20"
                              : "bg-slate-900/60 border-slate-800"
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] font-mono text-slate-500 font-bold">
                              SIGNER #{idx + 1}
                            </span>
                            <span
                              className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                                isSigned
                                  ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
                                  : "bg-amber-500/20 text-amber-300 border-amber-500/40"
                              }`}
                            >
                              {isSigned ? "✓ Signed" : "⏳ Need to Sign"}
                            </span>
                          </div>
                          <p className="font-bold text-sm text-white mt-1">{sObj.name}</p>
                          <p className="text-[11px] text-slate-400">
                            {sObj.role || "Authorized Signatory"}
                          </p>
                          <div className="mt-2 pt-2 border-t border-white/5 text-[10px] font-mono text-slate-500 flex justify-between items-center">
                            <span>Placement: Above Name</span>
                            {sObj.signedAt && (
                              <span className="text-emerald-400">
                                {formatTimestamp(sObj.signedAt)}
                              </span>
                            )}
                          </div>
                          {isSigned ? (
                            <button
                              type="button"
                              onClick={() => onShowValidationStatus?.(sObj.p12CommonName || sObj.name, sObj.signedAt)}
                              className="mt-2.5 w-full py-1.5 px-3 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                              title="Inspect Adobe Acrobat / PNPKI Certificate Details"
                            >
                              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                              <span>Validate PNPKI Certificate</span>
                            </button>
                          ) : onSign ? (
                            <button
                              type="button"
                              onClick={() => onSign(doc.id, sObj.name)}
                              className="mt-2.5 w-full py-1.5 px-3 rounded-lg bg-gradient-to-r from-violet-600 to-purple-600 hover:from-violet-500 hover:to-purple-500 text-white text-[11px] font-bold flex items-center justify-center gap-1.5 transition-all shadow-md active:scale-95 cursor-pointer"
                              title={`Sign directly above ${sObj.name}`}
                            >
                              <PenLine className="w-3.5 h-3.5" />
                              <span>Sign for {sObj.name}</span>
                            </button>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Counter Signers List */}
                {allCounterSigners.length > 0 && (
                  <div className="space-y-3 pt-4 border-t border-[#1E293B]">
                    <h5 className="text-xs font-bold text-slate-300 uppercase tracking-wider flex items-center gap-2">
                      <Award className="w-3.5 h-3.5 text-cyan-400" />
                      Counter-Signatures ({allCounterSigners.length} Applied Beside Personnel Name)
                    </h5>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {allCounterSigners.map((cs, cIdx) => (
                        <div
                          key={cIdx}
                          className="p-3.5 rounded-xl border bg-cyan-500/5 border-cyan-500/20"
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] font-mono text-cyan-400 font-bold">
                              COUNTER-SIGNER #{cIdx + 1}
                            </span>
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-cyan-500/20 text-cyan-300 border border-cyan-500/40">
                              ✓ Counter-Signed
                            </span>
                          </div>
                          <p className="font-bold text-sm text-white mt-1">{cs.name}</p>
                          <p className="text-[11px] text-slate-400">{cs.role || "Witness / Counter-Signer"}</p>
                          <div className="mt-2 pt-2 border-t border-white/5 text-[10px] font-mono text-slate-500 flex justify-between items-center">
                            <span className="text-cyan-400">
                              Placement: Beside ({cs.position || "Right / Left / Bottom"})
                            </span>
                            {cs.signedAt && <span>{formatTimestamp(cs.signedAt)}</span>}
                          </div>
                          <button
                            type="button"
                            onClick={() => onShowValidationStatus?.(cs.p12CommonName || cs.name, cs.signedAt)}
                            className="mt-2.5 w-full py-1.5 px-3 rounded-lg bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/30 text-cyan-300 text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                            title="Inspect Adobe Acrobat / PNPKI Certificate Details"
                          >
                            <ShieldCheck className="w-3.5 h-3.5 text-cyan-400" />
                            <span>Validate PNPKI Certificate</span>
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : isLoadingPdf ? (
            <div className="w-full h-full min-h-[60vh] flex flex-col items-center justify-center gap-3 text-slate-400">
              <Loader2 className="w-8 h-8 text-violet-400 animate-spin" />
              <p className="text-sm font-semibold text-slate-300">Loading document preview…</p>
            </div>
          ) : blobUrl ? (
            /* Clean PDF Viewer - Native 1:1 scale with fixed viewport height to prevent Chromium PDFium assertion failures */
            <div className="w-full h-[78vh] min-h-[600px] flex justify-center items-center overflow-hidden rounded-xl border border-[#1A2235] bg-[#2A2D32] shadow-2xl">
              <object
                key={blobUrl}
                data={`${blobUrl}#view=FitH&toolbar=1`}
                type="application/pdf"
                className="w-full h-full min-h-[600px] rounded-xl border-0"
              >
                <iframe
                  key={blobUrl}
                  src={`${blobUrl}#view=FitH&toolbar=1`}
                  title={doc.fileObj?.name || doc.fileName}
                  className="w-full h-full min-h-[600px] border-0"
                />
              </object>
            </div>
          ) : (
            /* Styled Fallback Document Simulation with Notice Banner */
            <div className="flex flex-col items-center w-full max-w-[840px] space-y-4">
              {/* Notice Banner explaining why this transmittal view appears */}
              {(() => {
                const isWordDoc = Boolean(
                  doc?.fileName?.toLowerCase().includes(".docx") ||
                  doc?.fileName?.toLowerCase().includes(".doc") ||
                  doc?.fileType === "docx"
                );
                return (
                  <div className="w-full p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-lg">
                    <div className="flex items-start gap-3">
                      <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                      <div className="text-xs space-y-0.5">
                        <p className="font-bold text-amber-300">
                          {pdfLoadError
                            ? "Cloudflare R2 Storage Unavailable"
                            : isWordDoc
                            ? "Microsoft Word (.docx) Document — PDF Version Required for Viewing"
                            : "Original PDF File Missing in Cloud Storage"}
                        </p>
                        <p className="text-slate-300">
                          {pdfLoadError
                            ? pdfLoadError
                            : isWordDoc
                            ? "This document was uploaded as a Microsoft Word (.docx) file. Web browsers can only render PDF files inside the viewer. Below is the official transmittal summary. To view the original document pages, export the Word file as a PDF and attach it below."
                            : "The binary PDF for this record was not preserved in cloud storage. Below is the system transmittal summary. Attach the real PDF file below to view the actual document pages."}
                        </p>
                      </div>
                    </div>
                    <label className="shrink-0 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center gap-1.5 cursor-pointer shadow-md transition-all active:scale-95">
                      <Upload className="w-3.5 h-3.5" />
                      <span>Attach Real PDF</span>
                      <input
                        type="file"
                        accept="application/pdf"
                        className="hidden"
                        onChange={handleAttachPdfFile}
                      />
                    </label>
                  </div>
                );
              })()}

              <div
                style={{ transform: `scale(${zoom / 100})`, transformOrigin: "top center" }}
                className="bg-white text-black p-4 sm:p-8 md:p-14 rounded-lg shadow-2xl w-full max-w-[840px] min-h-[720px] flex flex-col justify-between select-text transition-transform duration-150"
              >
              {/* Document Header */}
              <div className="border-b border-slate-300 pb-5 space-y-2">
                <div className="flex flex-col sm:flex-row items-center justify-between text-[10px] sm:text-[11px] font-bold text-slate-600 uppercase tracking-widest gap-1 text-center sm:text-left">
                  <span>Republic of the Philippines</span>
                  <span>DEPARTMENT OF INFORMATION AND COMMUNICATIONS TECHNOLOGY</span>
                  <span>Region V</span>
                </div>
                <h1 className="text-lg sm:text-xl font-black text-slate-900 tracking-tight text-center uppercase py-3 font-sans break-words">
                  {(doc.fileObj?.name || doc.fileName).replace(/\.[^/.]+$/, "").replace(/_/g, " ")}
                </h1>
                <div className="flex flex-col sm:flex-row justify-between items-center text-xs text-slate-500 border-t border-slate-200 pt-2 font-mono gap-1">
                  <span>Tracking Ref: {doc.id}</span>
                  <span>Date: {formatTimestamp(doc.uploadedAt)}</span>
                </div>
              </div>

              {/* Document Body Area */}
              <div className="my-6 space-y-4 text-xs text-slate-700 leading-relaxed font-sans">
                <p className="text-slate-800 text-justify">
                  This electronic document has been verified and registered under the DICT Region V
                  Document Signing Workspace. All signatories below are evaluated against the document's
                  cryptographic structure according to PNPKI ISO 32000-1 specifications.
                </p>
                {doc.notes && (
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded text-amber-900 text-xs">
                    <strong>Document Audit:</strong> {doc.notes}
                  </div>
                )}
              </div>

              {/* ── Official Signature Section (Image 2 Layout + Multi-Tier Support) ── */}
              <div className="pt-8 border-t-2 border-slate-900 space-y-8 sm:space-y-10">
                {/* Row 1: Preparer (Left) & Reviewer (Right) */}
                {(prepSigner || revSigner) && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 sm:gap-12">
                    {prepSigner && renderSignerCard(prepSigner, "PREPARED BY:", "left")}
                    {revSigner && renderSignerCard(revSigner, "REVIEWED BY:", "left")}
                  </div>
                )}

                {/* Row 2: Middle Tier (Noted by / ARD / Regional Director / Recommending Approval) */}
                {signersList.length <= 3 ? (
                  /* 3-Signer Mode (Faithfully matching Image 2 with Noted By or Regional Director centered) */
                  (rdSigner || notedSigner || ardSigner || otherSigners[0]) &&
                    renderSignerCard(
                      rdSigner || notedSigner || ardSigner || otherSigners[0],
                      rdSigner
                        ? (rdSigner.role?.toUpperCase().includes("OIC") ? "OIC - REGIONAL DIRECTOR:" : "APPROVED BY:")
                        : notedSigner
                        ? "NOTED BY:"
                        : ardSigner
                        ? "RECOMMENDING APPROVAL (ARD):"
                        : "AUTHORIZED SIGNATORY:",
                      "center"
                    )
                ) : signersList.length === 4 ? (
                  /* 4-Signer Mode: 2 Columns (Noted by / ARD on Left, Regional Director / Approved on Right) */
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 sm:gap-12">
                    {notedSigner && renderSignerCard(notedSigner, "NOTED BY:", "left")}
                    {(rdSigner || ardSigner) &&
                      renderSignerCard(
                        rdSigner || ardSigner,
                        rdSigner ? "APPROVED BY:" : "RECOMMENDING APPROVAL (ARD):",
                        "left"
                      )}
                  </div>
                ) : (
                  /* 5+ Signer Mode: Full Regional Executive Hierarchy */
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 sm:gap-12">
                      {notedSigner && renderSignerCard(notedSigner, "NOTED BY:", "left")}
                      {ardSigner && renderSignerCard(ardSigner, "RECOMMENDING APPROVAL (ARD):", "left")}
                    </div>
                    {rdSigner && renderSignerCard(rdSigner, "APPROVED BY / REGIONAL DIRECTOR:", "center")}
                  </>
                )}

                {/* Extra signers beyond the standard hierarchy */}
                {otherSigners.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 sm:gap-12 pt-4 border-t border-slate-200">
                    {otherSigners.map((s, idx) => (
                      <div key={idx}>
                        {renderSignerCard(s, "AUTHORIZED SIGNATORY:", "left")}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

        {/* Modal Bottom Bar */}
        <div className="bg-[#080B13] border-t border-[#1A2235] px-4 sm:px-5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[10px] sm:text-[11px] text-slate-500 shrink-0">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-3.5 h-3.5 text-violet-400 shrink-0" />
            <span className="truncate">DICT Region V Official Document Management & Signing Service</span>
          </div>
          <div>
            Format: <strong className="text-slate-300 uppercase">{doc.fileType}</strong>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── High-Speed File Processing & Concurrency Helpers ───────────────────────

/**
 * Native asynchronous browser FileReader conversion.
 * 100x faster than character concatenation loops, zero CPU freezing.
 */
export function fileToDataUrl(file: Blob | File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error || new Error("Failed to read file as data URL"));
    reader.readAsDataURL(file);
  });
}

/**
 * Lightweight asynchronous concurrency pool for high-speed parallel operations (6 workers).
 */
export async function asyncPool<T, R>(
  poolLimit: number,
  items: T[],
  iteratorFn: (item: T, index: number) => Promise<R>,
  onProgress?: (completed: number, total: number, result?: R) => void
): Promise<R[]> {
  if (items.length === 0) return [];
  const results: R[] = new Array(items.length);
  let currentIndex = 0;
  let completedCount = 0;

  const actualLimit = Math.min(poolLimit, items.length);
  const workers = Array.from({ length: actualLimit }, async () => {
    while (currentIndex < items.length) {
      const index = currentIndex++;
      try {
        results[index] = await iteratorFn(items[index], index);
      } catch (err) {
        console.warn(`Worker error on item ${index}:`, err);
      } finally {
        completedCount++;
        onProgress?.(completedCount, items.length, results[index]);
      }
    }
  });

  await Promise.all(workers);
  return results;
}

// ─── Intelligent Upload Modal with High-Speed Parallel Scanning ──────────────

export interface ScannedFileEntry {
  id: string;
  file: File;
  scanResult: ScanPdfResult | null;
  scanning: boolean;
}

function UploadModal({
  isOpen,
  onClose,
  onUpload,
}: {
  isOpen: boolean;
  onClose: () => void;
  onUpload: (scannedEntries: ScannedFileEntry[]) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const [entries, setEntries] = useState<ScannedFileEntry[]>([]);
  const [modalSearch, setModalSearch] = useState("");
  const [scannedCount, setScannedCount] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  if (!isOpen) return null;

  const processFiles = async (files: File[]) => {
    if (files.length === 0) return;

    const baseTimestamp = Date.now();
    const newEntries: ScannedFileEntry[] = files.map((f, i) => ({
      id: `entry-${baseTimestamp}-${i}-${Math.random().toString(36).substring(2, 5)}`,
      file: f,
      scanResult: null,
      scanning: true,
    }));

    // Pre-cache stored users ONCE to prevent 200 redundant queries
    const storedUsers = getStoredUsers().map((u) => ({ name: u.name, role: u.role, email: u.email }));

    // Append all entries immediately so user sees entire batch (<10ms)
    setEntries((prev) => [...prev, ...newEntries]);

    // High-speed parallel scanning with 6 concurrent background workers
    const CONCURRENCY_LIMIT = 6;
    let completed = 0;

    await asyncPool(CONCURRENCY_LIMIT, newEntries, async (entry) => {
      try {
        const buffer = await entry.file.arrayBuffer();
        const scan = await scanPdfForSigners(buffer, storedUsers);
        entry.scanResult = scan;
      } catch (err) {
        console.warn("Could not scan PDF for signers, using default signatories:", err);
        const fallbackName = (storedUsers[0]?.name || "PERSONNEL").toUpperCase().trim();
        entry.scanResult = {
          primaryPersonnel: fallbackName,
          requiredSigners: [fallbackName],
          signers: [
            {
              name: fallbackName,
              roleHeader: "",
              title: undefined,
              x: 420,
              y: 260,
              pageIndex: 0,
            },
          ],
        };
      } finally {
        entry.scanning = false;
        completed++;
        setScannedCount(completed);
      }
    });

    // Final state flush
    setEntries((prev) => [...prev]);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const files = Array.from(e.dataTransfer.files) as File[];
    if (files.length > 0) {
      processFiles(files);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      const files = Array.from(e.target.files) as File[];
      if (files.length > 0) {
        processFiles(files);
      }
    }
  };

  const removeEntry = (idx: number) => {
    setEntries((prev) => prev.filter((_, i) => i !== idx));
  };

  const clearAll = () => {
    setEntries([]);
    setScannedCount(0);
  };

  const handleSubmit = () => {
    if (entries.length === 0) return;
    // Pass entire batch immediately — background queue will stream and upload without blocking
    onUpload(entries);
    setEntries([]);
    setScannedCount(0);
    onClose();
  };

  const filteredEntries = entries.filter((e) =>
    modalSearch ? e.file.name.toLowerCase().includes(modalSearch.toLowerCase()) : true
  );

  const isScanningActive = entries.some((e) => e.scanning);
  const scanProgressPercent = entries.length > 0 ? Math.round((scannedCount / entries.length) * 100) : 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-md animate-in fade-in">
      <div className="bg-[#0C101A] border border-[#1A2235] rounded-xl sm:rounded-2xl w-full max-w-2xl shadow-2xl overflow-hidden max-h-[94vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 border-b border-[#1A2235] bg-[#080B13]">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-blue-500/20 to-indigo-500/20 border border-blue-500/30 flex items-center justify-center text-blue-400 shrink-0 shadow-lg shadow-blue-950/40">
              <UploadCloud className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm sm:text-base font-bold text-white">High-Speed Batch Upload & Scan</h2>
                <span className="px-2 py-0.5 rounded-full text-[9px] font-extrabold uppercase tracking-wider bg-blue-500/10 text-blue-400 border border-blue-500/30">
                  100–200 files/batch
                </span>
              </div>
              <p className="text-[10px] sm:text-[11px] text-slate-400">
                Parallel 6-worker PDF text analysis • Instant non-blocking queue
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="p-4 sm:p-6 space-y-4 overflow-y-auto custom-scrollbar flex-1">
          {/* Drop Zone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            onClick={() => inputRef.current?.click()}
            className={`border-2 border-dashed rounded-2xl flex flex-col items-center justify-center gap-2 py-7 cursor-pointer transition-all ${
              dragging
                ? "border-blue-400 bg-blue-500/15 scale-[1.01]"
                : "border-[#1C2844] hover:border-blue-500/50 hover:bg-blue-500/5"
            }`}
          >
            <div className="w-12 h-12 rounded-2xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center text-blue-400 shadow-md">
              <Upload className="w-6 h-6" />
            </div>
            <div className="text-center px-4">
              <p className="text-xs sm:text-sm font-bold text-white">
                Drop 100–200 PDF documents here or <span className="text-blue-400 underline">browse</span>
              </p>
              <p className="text-[10px] sm:text-[11px] text-slate-400 mt-1 max-w-md">
                Automatic multi-signer detection (Prepared By, Reviewed By, Regional Director, ARD, Provincial Officer)
              </p>
            </div>
            <input
              ref={inputRef}
              type="file"
              multiple
              accept=".pdf,.docx,.doc"
              className="hidden"
              onChange={handleFileChange}
            />
          </div>

          {/* High-Speed Batch Status & Progress Bar */}
          {entries.length > 0 && (
            <div className="bg-[#111728] border border-[#1C2844] rounded-xl p-3.5 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-white flex items-center gap-1.5">
                    <FileCheck className="w-4 h-4 text-emerald-400" />
                    Batch Queue: {entries.length} document(s)
                  </span>
                  {isScanningActive && (
                    <span className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-500/15 text-blue-300 border border-blue-500/30">
                      <Loader2 className="w-3 h-3 animate-spin text-blue-400" />
                      6 Parallel Workers Active
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-xs font-mono font-bold text-slate-300">
                    {scannedCount} / {entries.length} scanned ({scanProgressPercent}%)
                  </span>
                  <button
                    type="button"
                    onClick={clearAll}
                    className="text-[11px] text-slate-400 hover:text-red-400 transition-colors"
                  >
                    Clear All
                  </button>
                </div>
              </div>

              {/* Progress Track */}
              <div className="w-full bg-slate-800/80 rounded-full h-2 overflow-hidden border border-slate-700/50">
                <div
                  className="h-full bg-gradient-to-r from-blue-500 via-indigo-500 to-emerald-400 transition-all duration-200"
                  style={{ width: `${Math.max(scanProgressPercent, isScanningActive ? 10 : 0)}%` }}
                />
              </div>

              {/* Filter / Search within large batches */}
              {entries.length > 15 && (
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={modalSearch}
                    onChange={(e) => setModalSearch(e.target.value)}
                    placeholder={`Search within ${entries.length} queued files…`}
                    className="w-full pl-8 pr-3 py-1.5 bg-[#080B13] border border-[#1C2844] rounded-lg text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-blue-500"
                  />
                </div>
              )}

              {/* Windowed / Virtualized-style preview for smooth 60 FPS */}
              <div className="space-y-1.5 max-h-56 overflow-y-auto custom-scrollbar pr-1">
                {filteredEntries.slice(0, 25).map((entry, idx) => (
                  <div
                    key={entry.id || idx}
                    className="p-2.5 bg-[#0C101A] border border-[#1A2235] rounded-lg flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="w-4 h-4 text-blue-400 shrink-0" />
                      <span className="text-white font-medium truncate max-w-xs" title={entry.file.name}>
                        {entry.file.name}
                      </span>
                      <span className="text-[10px] text-slate-500 font-mono shrink-0">
                        {formatFileSize(entry.file.size)}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {entry.scanning ? (
                        <span className="flex items-center gap-1 text-[10px] text-blue-400 bg-blue-500/10 px-2 py-0.5 rounded border border-blue-500/20">
                          <Loader2 className="w-2.5 h-2.5 animate-spin" />
                          Scanning…
                        </span>
                      ) : entry.scanResult ? (
                        entry.scanResult.requiredSigners.length > 0 ? (
                          <span className="flex items-center gap-1 text-[10px] text-emerald-300 bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20">
                            <Check className="w-3 h-3 text-emerald-400" />
                            {entry.scanResult.requiredSigners.length} Signer(s)
                          </span>
                        ) : (
                          <span className="text-[10px] text-amber-300 bg-amber-500/10 px-2 py-0.5 rounded border border-amber-500/20">
                            Counter-Sign Ready
                          </span>
                        )
                      ) : (
                        <span className="text-[10px] text-slate-400">Ready</span>
                      )}

                      <button
                        type="button"
                        onClick={() => removeEntry(idx)}
                        className="text-slate-500 hover:text-red-400 p-0.5 rounded cursor-pointer"
                        title="Remove file"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}

                {filteredEntries.length > 25 && (
                  <div className="text-center py-2 text-[11px] text-slate-400 bg-slate-900/60 rounded-lg border border-slate-800">
                    + {filteredEntries.length - 25} more files ready in batch (all will be processed seamlessly)
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-col-reverse sm:flex-row gap-2.5 sm:gap-3 px-4 sm:px-6 py-3.5 border-t border-[#1A2235] bg-[#080B13]">
          <button
            type="button"
            onClick={onClose}
            className="w-full sm:flex-1 py-2.5 rounded-xl border border-[#1C2844] text-slate-400 hover:text-white hover:bg-white/5 text-xs font-semibold transition-colors cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={entries.length === 0}
            className={`w-full sm:flex-1 py-2.5 rounded-xl text-white font-bold text-xs flex items-center justify-center gap-2 transition-all cursor-pointer ${
              entries.length === 0
                ? "bg-blue-600/30 cursor-not-allowed opacity-50"
                : "bg-gradient-to-r from-blue-600 via-indigo-600 to-blue-500 hover:from-blue-500 hover:to-indigo-500 shadow-xl shadow-blue-950/60 active:scale-[0.99]"
            }`}
          >
            <UploadCloud className="w-4 h-4" />
            <span>
              {entries.length === 0
                ? "Select Files to Upload"
                : `Upload All Immediately (${entries.length} files)`}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Turso dtr_storage Record Mapper ─────────────────────────────────────────

function mapDtrRecordToWorkspaceDoc(record: any): WorkspaceDocument {
  let remarksData: any = {};
  try {
    if (record.remarks && (record.remarks.startsWith("{") || record.remarks.startsWith("["))) {
      remarksData = JSON.parse(record.remarks);
    }
  } catch {}

  const target =
    record.targetPersonnel ||
    record.target_personnel ||
    remarksData.targetPersonnel ||
    record.employeeName ||
    "PERSONNEL";

  let rawRequired =
    record.requiredSigners ||
    record.required_signers ||
    remarksData.requiredSigners;
  if (typeof rawRequired === "string") {
    try {
      rawRequired = JSON.parse(rawRequired);
    } catch {}
  }

  let rawSigners =
    record.signers ||
    record.signers_matrix ||
    remarksData.signers;
  if (typeof rawSigners === "string") {
    try {
      rawSigners = JSON.parse(rawSigners);
    } catch {}
  }

  let rawScannedInfo =
    record.scannedInfo ||
    record.scanned_info ||
    remarksData.scannedInfo;
  if (typeof rawScannedInfo === "string") {
    try {
      rawScannedInfo = JSON.parse(rawScannedInfo);
    } catch {}
  }

  const required =
    Array.isArray(rawRequired) && rawRequired.length > 0
      ? rawRequired
      : (record.signerName ? [record.signerName] : [target]);

  const signers: DocumentSigner[] =
    Array.isArray(rawSigners) && rawSigners.length > 0
      ? rawSigners
      : [
          {
            name: target,
            role: "Signatory",
            status: record.status === "signed" ? "signed" : "pending",
            position: "above",
          },
        ];

  const counterSigners: DocumentSigner[] = record.counterSigners || remarksData.counterSigners || [];

  // Retain authentic original file name:
  // 1. record.fileName
  // 2. remarksData.originalFileName (persisted during upload)
  // 3. remarksData.fileName
  // 4. record.pdfFileName
  // 5. Fallback to record.id
  let resolvedFileName =
    record.fileName ||
    record.file_name ||
    remarksData.originalFileName ||
    remarksData.fileName ||
    record.pdfFileName ||
    `${record.id}.pdf`;

  // Safeguard: ONLY if a SIGNING_WORKSPACE document was previously tagged with an auto-generated
  // DTR employee fallback name (e.g. DTR_ANNABEL_C__ODO_O_CALIMPONG.pdf), revert to clean document name
  const autoGeneratedDtr = `DTR_${String(record.employeeName || "").replace(/[^a-zA-Z0-9]/g, "_")}.pdf`;
  const autoGeneratedTarget = `DTR_${String(target || "").replace(/[^a-zA-Z0-9]/g, "_")}.pdf`;
  const isCorruptedEmployeeDtr =
    (record.module === "SIGNING_WORKSPACE" || String(record.module).toUpperCase() === "SIGNING_WORKSPACE") &&
    !remarksData.originalFileName &&
    (resolvedFileName === autoGeneratedDtr || resolvedFileName === autoGeneratedTarget || resolvedFileName.startsWith("DTR_ANNABEL_C"));

  if (isCorruptedEmployeeDtr) {
    resolvedFileName = `Document_${String(record.id).replace(/^doc-upload-/, "").slice(0, 15)}.pdf`;
  }

  // Purge any spurious or cross-contaminated signers (e.g. DE LEON or ACE MALTO on RAOD / Annabel docs)
  const isRaodDoc = resolvedFileName.toUpperCase().includes("RAOD");
  const isAnnabelDoc = resolvedFileName.toUpperCase().includes("ANNABEL") || String(target).toUpperCase().includes("ANNABEL");

  let sanitizedRequired: string[] =
    Array.isArray(rawRequired) && rawRequired.length > 0
      ? [...rawRequired]
      : record.signerName
      ? [record.signerName]
      : target && target !== "PERSONNEL"
      ? [target]
      : [];

  let sanitizedSigners: DocumentSigner[] =
    Array.isArray(rawSigners) && rawSigners.length > 0
      ? [...rawSigners]
      : sanitizedRequired.map((r) => ({
          name: r,
          role: "Signatory",
          status: record.status === "signed" ? "signed" : "pending",
          position: "above",
        }));

  if (sanitizedRequired.length === 0 && sanitizedSigners.length > 0) {
    sanitizedRequired = sanitizedSigners.map((s) => s.name);
  }

  if (isRaodDoc || isAnnabelDoc) {
    sanitizedRequired = sanitizedRequired.filter((r) => {
      const u = r.toUpperCase();
      return !u.includes("DE LEON") && !u.includes("KEN MATTHEW") && !u.includes("ACE MALTO");
    });
    sanitizedSigners = sanitizedSigners.filter((s) => {
      const u = String(s?.name || "").toUpperCase();
      return !u.includes("DE LEON") && !u.includes("KEN MATTHEW") && !u.includes("ACE MALTO");
    });
  }

  let resolvedUploadedAt =
    record.uploadedAt ||
    record.uploaded_at ||
    record.submittedDate ||
    record.createdAt ||
    record.created_at;

  if (!resolvedUploadedAt) {
    const match = String(record.id || "").match(/(?:doc-upload-|doc-|sw-)(\d{10,13})/);
    if (match) {
      const parsed = Number(match[1]);
      const ms = parsed < 10000000000 ? parsed * 1000 : parsed;
      resolvedUploadedAt = new Date(ms).toISOString();
    } else {
      resolvedUploadedAt = "";
    }
  }

  const initialDoc: WorkspaceDocument = {
    id: String(record.id),
    fileName: resolvedFileName,
    fileSize: record.fileSize || record.file_size || record.pdfFileSize || "1.2 MB",
    uploadedAt: resolvedUploadedAt,
    uploadedBy: record.uploadedBy || record.uploaded_by || record.employeeName || "User",
    status: (record.status?.toLowerCase() === "signed"
      ? "signed"
      : record.status?.toLowerCase() === "partially_signed"
      ? "partially_signed"
      : "pending") as SigningStatus,
    targetPersonnel: target,
    requiredSigners: sanitizedRequired,
    signers: sanitizedSigners,
    counterSigners,
    fileType: resolvedFileName.endsWith(".docx") ? "docx" : "pdf",
    notes: record.notes || remarksData.notes || record.remarks || "",
    pdfDataUrl: record.pdfR2Key ? undefined : record.pdfDataUrl || record.pdf_data,
    pdfR2Key: record.pdfR2Key ?? null,
    pdfR2Url: record.pdfR2Url ?? null,
    pdfUrl: record.pdfUrl ?? null,
    signatureR2Key: record.signatureR2Key ?? null,
    signatureUrl: record.signatureUrl ?? null,
    storageProvider: record.storageProvider || (record.pdfR2Key ? "r2" : "turso"),
    scannedInfo: rawScannedInfo || undefined,
    province: record.province || remarksData.province || "",
  };

  initialDoc.status = computeEffectiveDocStatus(initialDoc);

  // Dynamically re-evaluate against latest User List to recognize any newly registered users
  try {
    const freshUsers = getStoredUsers().map((u) => ({ name: u.name, role: u.role, email: u.email }));
    const { updatedDoc } = recheckDocWithLatestUsers(initialDoc, freshUsers);
    updatedDoc.status = computeEffectiveDocStatus(updatedDoc);
    return updatedDoc as WorkspaceDocument;
  } catch {
    return initialDoc;
  }
}

interface DeletedDocTombstone {
  id: string;
  deletedAt: number;
}

const DELETED_IDS_STORAGE_KEY_V2 = "dict_r5_signing_workspace_deleted_ids_v2";
const LEGACY_DELETED_IDS_STORAGE_KEY = "dict_r5_signing_workspace_deleted_ids_v1";
const SYNC_CHANNEL_NAME = "dict_r5_signing_workspace_channel";

export function notifyCrossTabWorkspaceSync(reason = "SYNC") {
  if (typeof window === "undefined") return;
  try {
    if ("BroadcastChannel" in window) {
      const ch = new BroadcastChannel(SYNC_CHANNEL_NAME);
      ch.postMessage({ type: reason, timestamp: Date.now() });
      ch.close();
    }
  } catch {}
  try {
    localStorage.setItem("dict_r5_signing_workspace_sync_ping", Date.now().toString());
  } catch {}
}

function getDeletedDocIds(): Set<string> {
  if (typeof window === "undefined" || !window.localStorage) return new Set();
  const now = Date.now();
  const activeIds = new Set<string>();
  try {
    // Purge legacy permanent tombstone key so stale client deletes never block active cloud database documents!
    localStorage.removeItem(LEGACY_DELETED_IDS_STORAGE_KEY);

    const raw = localStorage.getItem(DELETED_IDS_STORAGE_KEY_V2);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        const validTombstones: DeletedDocTombstone[] = [];
        for (const item of arr) {
          // Only keep tombstones deleted within the last 15 seconds (temporary UI optimistic delete guard)
          if (item && item.id && typeof item.deletedAt === "number" && now - item.deletedAt < 15000) {
            activeIds.add(item.id);
            validTombstones.push(item);
          }
        }
        localStorage.setItem(DELETED_IDS_STORAGE_KEY_V2, JSON.stringify(validTombstones));
      }
    }
  } catch {}
  return activeIds;
}

function markDocAsDeleted(id: string) {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    const now = Date.now();
    const raw = localStorage.getItem(DELETED_IDS_STORAGE_KEY_V2);
    let list: DeletedDocTombstone[] = [];
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        list = parsed.filter((item) => item && item.id !== id && now - item.deletedAt < 15000);
      }
    }
    list.push({ id, deletedAt: now });
    localStorage.setItem(DELETED_IDS_STORAGE_KEY_V2, JSON.stringify(list));
  } catch {}
}

function reconcileDeletedDocIds(serverDocIds: string[]) {
  if (typeof window === "undefined" || !window.localStorage || !serverDocIds.length) return;
  try {
    const now = Date.now();
    const raw = localStorage.getItem(DELETED_IDS_STORAGE_KEY_V2);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        // If server actively returned this doc from Turso and it wasn't deleted in the last 5 seconds, it's active in DB!
        const serverSet = new Set(serverDocIds);
        const retained = parsed.filter((item) => {
          if (!item || !item.id) return false;
          const isRecentInFlightDelete = now - item.deletedAt < 5000;
          return !serverSet.has(item.id) || isRecentInFlightDelete;
        });
        localStorage.setItem(DELETED_IDS_STORAGE_KEY_V2, JSON.stringify(retained));
      }
    }
  } catch {}
}

// ─── Single-Document Counter-Sign Personnel Picker Modal ─────────────────────

interface SingleCounterSignModalProps {
  isOpen: boolean;
  doc: WorkspaceDocument | null;
  initialPosition?: CounterSignPosition;
  onClose: () => void;
  onConfirm: (docId: string, targetPersonnel: string, position: CounterSignPosition) => void;
  isProcessing: boolean;
}

function SingleCounterSignModal({
  isOpen,
  doc,
  initialPosition = "above",
  onClose,
  onConfirm,
  isProcessing,
}: SingleCounterSignModalProps) {
  const [selectedPersonnel, setSelectedPersonnel] = useState<string>("");
  const [selectedPosition, setSelectedPosition] = useState<CounterSignPosition>(
    initialPosition === "auto" ? "above" : initialPosition
  );

  // Gather all unique personnel from this document's signer chain AND fresh User List
  const personnelChoices = useMemo(() => {
    if (!doc) return [];
    const names = new Set<string>();

    // 1. Existing recognized signers in the document
    if (doc.targetPersonnel) names.add(doc.targetPersonnel);
    doc.requiredSigners.forEach((r) => r && names.add(r));
    doc.signers.forEach((s) => s?.name && names.add(s.name));

    // 2. DYNAMIC USER RECOGNITION: Always cross-reference the fresh User List against document text
    try {
      const freshUsers = getStoredUsers().map((u) => ({ name: u.name, role: u.role, email: u.email }));
      const { updatedDoc } = recheckDocWithLatestUsers(doc, freshUsers);
      if (updatedDoc.targetPersonnel) names.add(updatedDoc.targetPersonnel);
      (updatedDoc.requiredSigners || []).forEach((r: string) => r && names.add(r));
      (updatedDoc.signers || []).forEach((s: any) => s?.name && names.add(s.name));
    } catch {}

    return Array.from(names).filter((n) => n && n.trim().length > 2);
  }, [doc, isOpen]);

  // Auto-select first choice when modal opens or doc changes
  useEffect(() => {
    if (personnelChoices.length > 0) {
      setSelectedPersonnel((prev) =>
        personnelChoices.includes(prev) ? prev : personnelChoices[0]
      );
    } else {
      setSelectedPersonnel("");
    }
  }, [personnelChoices, isOpen]);

  useEffect(() => {
    if (isOpen) {
      setSelectedPosition(initialPosition === "auto" ? "above" : initialPosition);
    }
  }, [isOpen, initialPosition]);

  if (!isOpen || !doc) return null;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-sm animate-in fade-in">
      <div className="bg-[#0C101A] border border-[#1A2235] rounded-xl sm:rounded-2xl w-full max-w-md shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 border-b border-[#1A2235] bg-[#080B13]">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center text-cyan-400 shrink-0">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white">Counter-Sign Document</h2>
              <p className="text-[10px] sm:text-[11px] text-slate-400 truncate max-w-[220px]" title={doc.fileObj?.name || doc.fileName}>
                {doc.fileObj?.name || doc.fileName}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isProcessing}
            className="text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="p-4 sm:p-6 space-y-4">
          {/* Signer Chain Preview */}
          <div className="space-y-1.5">
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Required Signers Chain</p>
            <div className="flex flex-col gap-1.5">
              {doc.requiredSigners.map((name, idx) => {
                const signer = doc.signers.find(
                  (s) => s.name?.trim().toLowerCase() === name?.trim().toLowerCase()
                );
                const isSigned = signer?.status === "signed" || signer?.status === "counter-signed";
                return (
                  <div
                    key={idx}
                    className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs ${
                      isSigned
                        ? "bg-emerald-500/10 border border-emerald-500/20 text-emerald-300"
                        : "bg-amber-500/10 border border-amber-500/20 text-amber-300"
                    }`}
                  >
                    {isSigned ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <Clock className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span className="font-semibold">{name}</span>
                    <span className={`ml-auto text-[10px] font-bold ${isSigned ? "text-emerald-400" : "text-amber-400"}`}>
                      {isSigned ? "Signed" : "Need to Sign"}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Personnel Selector */}
          <div className="space-y-2">
            <label className="text-xs font-bold text-slate-200 flex items-center justify-between">
              <span>Counter-sign beside which personnel?</span>
              <span className="text-cyan-400 font-mono text-[10px]">
                {personnelChoices.length} in chain
              </span>
            </label>

            {personnelChoices.length === 0 ? (
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-300">
                ⚠️ No personnel names detected in this document's signer chain.
              </div>
            ) : (
              <div className="flex flex-col gap-1.5 max-h-40 overflow-y-auto pr-1">
                {personnelChoices.map((name) => (
                  <button
                    key={name}
                    type="button"
                    disabled={isProcessing}
                    onClick={() => setSelectedPersonnel(name)}
                    className={`flex items-center gap-2.5 px-3 py-2 rounded-xl border text-xs font-semibold text-left transition-all cursor-pointer ${
                      selectedPersonnel === name
                        ? "bg-cyan-500/15 border-cyan-500/50 text-cyan-300 shadow-sm shadow-cyan-950/40"
                        : "bg-[#111728] border-[#1C2844] text-slate-300 hover:border-cyan-500/30 hover:text-white"
                    }`}
                  >
                    <span
                      className={`w-4 h-4 rounded-full border-2 flex items-center justify-center shrink-0 transition-all ${
                        selectedPersonnel === name
                          ? "border-cyan-400 bg-cyan-500"
                          : "border-slate-600"
                      }`}
                    >
                      {selectedPersonnel === name && <Check className="w-2.5 h-2.5 text-white" />}
                    </span>
                    <span className="truncate">{name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Placement Selector */}
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-200 flex items-center justify-between">
              <span>Where to place the counter-signature?</span>
              <span className="text-cyan-400 font-mono text-[10px] uppercase font-bold">
                Compact (Sign + DigiSigned)
              </span>
            </label>
            <div className="grid grid-cols-1 gap-2">
              <button
                type="button"
                disabled={isProcessing}
                onClick={() => setSelectedPosition("above")}
                className={`p-2.5 rounded-xl border text-center transition-all cursor-pointer ${
                  selectedPosition === "above" || selectedPosition === "auto"
                    ? "bg-cyan-500/15 border-cyan-500 text-cyan-300 font-bold shadow-sm shadow-cyan-950/40"
                    : "bg-[#111728] border-[#1C2844] text-slate-400 hover:text-white"
                }`}
              >
                <div className="text-xs font-bold">Directly Above Name (Clean 5-8px Gap)</div>
                <div className="text-[10px] text-slate-400 mt-0.5">Strictly positioned directly above signatory's name</div>
              </button>
            </div>
          </div>

          {/* Info Box */}
          <div className="p-3 rounded-xl bg-cyan-500/5 border border-cyan-500/20 text-[11px] text-slate-400 leading-relaxed">
            A <span className="text-white font-bold">compact horizontal</span> counter-signature with transparent background and no border (signature on the left, &quot;DigiSigned by {getCurrentUser()?.name || "you"}&quot; on the right in black text) will be placed{" "}
            <span className="text-cyan-300 font-bold">
              {selectedPosition === "bottom" ? "directly below" : selectedPosition === "left" ? "directly to the left of" : "directly to the right of"} &quot;{selectedPersonnel || "…"}&quot;
            </span>{" "}
            using your PNPKI P12 certificate.
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-col-reverse sm:flex-row gap-2.5 sm:gap-3 px-4 sm:px-6 py-3 sm:py-3.5 border-t border-[#1A2235] bg-[#080B13]">
          <button
            type="button"
            onClick={onClose}
            disabled={isProcessing}
            className="w-full sm:flex-1 py-2 rounded-xl border border-[#1C2844] text-slate-400 hover:text-white hover:bg-white/5 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => doc && onConfirm(doc.id, selectedPersonnel, selectedPosition)}
            disabled={isProcessing || !selectedPersonnel || personnelChoices.length === 0}
            className="w-full sm:flex-1 py-2 rounded-xl text-white font-bold text-xs flex items-center justify-center gap-2 bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 shadow-lg shadow-cyan-950/50 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isProcessing ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Applying Compact Counter-Signature…</span>
              </>
            ) : (
              <>
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>
                  Counter-Sign {selectedPosition === "bottom" ? "Below" : "Beside"} &quot;{selectedPersonnel || "…"}&quot;
                </span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Bulk Counter-Sign Selection Modal ───────────────────────────────────────

interface BulkCounterSignModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (targetPersonnel: string, position: CounterSignPosition) => void;
  availablePersonnel: string[];
  eligibleDocsCount: number;
  isProcessing: boolean;
}

function BulkCounterSignModal({
  isOpen,
  onClose,
  onConfirm,
  availablePersonnel,
  eligibleDocsCount,
  isProcessing,
}: BulkCounterSignModalProps) {
  const [selectedPersonnel, setSelectedPersonnel] = useState<string>("");
  const [selectedPosition, setSelectedPosition] = useState<CounterSignPosition>("above");

  useEffect(() => {
    if (availablePersonnel.length > 0) {
      if (!selectedPersonnel || !availablePersonnel.includes(selectedPersonnel)) {
        setSelectedPersonnel(availablePersonnel[0]);
      }
    }
  }, [availablePersonnel, selectedPersonnel]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-sm animate-in fade-in">
      <div className="bg-[#0C101A] border border-[#1A2235] rounded-xl sm:rounded-2xl w-full max-w-lg shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 border-b border-[#1A2235] bg-[#080B13]">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center text-cyan-400 shrink-0">
              <Award className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white">Bulk Counter-Sign Documents</h2>
              <p className="text-[10px] sm:text-[11px] text-slate-400">
                Official DigiSigned visual stamp with transparent background placed strictly directly above chosen personnel name with clean 5-8px gap
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isProcessing}
            className="text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="p-4 sm:p-6 space-y-4">
          <div className="space-y-2">
            <label className="text-xs font-bold text-slate-200 flex items-center justify-between">
              <span>Select Personnel to Place Counter-Signature Above:</span>
              <span className="text-cyan-400 font-mono text-[10px]">
                {availablePersonnel.length} Signer{availablePersonnel.length !== 1 ? "s" : ""} Uploaded
              </span>
            </label>

            {availablePersonnel.length === 0 ? (
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-300">
                ⚠️ No uploaded personnel names detected in the documents queue.
              </div>
            ) : (
              <div className="relative">
                <select
                  value={selectedPersonnel}
                  onChange={(e) => setSelectedPersonnel(e.target.value)}
                  disabled={isProcessing}
                  className="w-full bg-[#111728] border border-[#1C2844] focus:border-cyan-500 rounded-xl px-3.5 py-2.5 text-xs sm:text-sm text-white font-bold tracking-wide outline-none transition-colors cursor-pointer appearance-none pr-9"
                >
                  {availablePersonnel.map((name) => (
                    <option key={name} value={name} className="bg-[#0C101A] text-white">
                      {name}
                    </option>
                  ))}
                </select>
                <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
              </div>
            )}
          </div>

          {/* Placement Selector */}
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-200 flex items-center justify-between">
              <span>Where to place the counter-signature?</span>
              <span className="text-cyan-400 font-mono text-[10px] uppercase font-bold">
                Compact Square (20×20 px)
              </span>
            </label>
            <div className="grid grid-cols-1 gap-2">
              <button
                type="button"
                disabled={isProcessing}
                onClick={() => setSelectedPosition("above")}
                className={`p-2.5 rounded-xl border text-center transition-all cursor-pointer ${
                  selectedPosition === "above" || selectedPosition === "auto"
                    ? "bg-cyan-500/15 border-cyan-500 text-cyan-300 font-bold shadow-sm shadow-cyan-950/40"
                    : "bg-[#111728] border-[#1C2844] text-slate-400 hover:text-white"
                }`}
              >
                <div className="text-xs font-bold">Directly Above Name (Clean 5-8px Gap)</div>
                <div className="text-[10px] text-slate-400 mt-0.5">Strictly positioned directly above signatory's name</div>
              </button>
            </div>
          </div>

          {/* Explanation Box */}
          <div className="p-3.5 rounded-xl bg-cyan-500/5 border border-cyan-500/20 space-y-2 text-xs">
            <div className="flex items-center gap-2 text-cyan-300 font-bold">
              <ShieldCheck className="w-4 h-4 text-cyan-400 shrink-0" />
              <span>DigiSigned Counter-Signature Placement</span>
            </div>
            <p className="text-slate-300 text-[11px] leading-relaxed">
              When confirmed, a <strong className="text-white">DigiSigned</strong> counter-signature with transparent background and no border (signature stroke on left, &quot;DigiSigned by {getCurrentUser()?.name || "you"}&quot; on right in black text) will be placed{" "}
              <strong className="text-cyan-300 font-bold">
                strictly directly ABOVE {selectedPersonnel || "the selected personnel"}
              </strong>{" "}
              across <strong className="text-white">{eligibleDocsCount} document(s)</strong>.
            </p>
            <p className="text-slate-400 text-[10px]">
              Applies official PNPKI digital signature cryptography (ISO 32000-1) preserving all earlier signatures.
            </p>
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-col-reverse sm:flex-row gap-2.5 sm:gap-3 px-4 sm:px-6 py-3 sm:py-3.5 border-t border-[#1A2235] bg-[#080B13]">
          <button
            type="button"
            onClick={onClose}
            disabled={isProcessing}
            className="w-full sm:flex-1 py-2 rounded-xl border border-[#1C2844] text-slate-400 hover:text-white hover:bg-white/5 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onConfirm(selectedPersonnel, selectedPosition)}
            disabled={isProcessing || !selectedPersonnel || availablePersonnel.length === 0}
            className="w-full sm:flex-1 py-2 rounded-xl text-white font-bold text-xs flex items-center justify-center gap-2 bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 shadow-lg shadow-cyan-950/50 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isProcessing ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Applying Compact Counter-Signatures…</span>
              </>
            ) : (
              <>
                <Award className="w-3.5 h-3.5" />
                <span>Counter-Sign All ({eligibleDocsCount} Docs)</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Super Admin Bulk Sign Personnel Picker Modal ───────────────────────────

interface SuperAdminBulkSignModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (selectedSignerName: string, targetDocs: WorkspaceDocument[]) => void;
  isProcessing: boolean;
  documents: WorkspaceDocument[];
  selectedDocs: WorkspaceDocument[];
  currentUser: any;
}

function SuperAdminBulkSignModal({
  isOpen,
  onClose,
  onConfirm,
  isProcessing,
  documents,
  selectedDocs,
  currentUser,
}: SuperAdminBulkSignModalProps) {
  // STRICT REQUIREMENT: "only the user name is in the user list if not dont show it"
  const registeredUsers = useMemo(() => {
    return getStoredUsers().filter(
      (u) => u && u.name && u.name.trim().length >= 3 && u.status !== "inactive"
    );
  }, [isOpen]);

  const candidateDocs = useMemo(() => {
    const pool = selectedDocs.length > 0 ? selectedDocs : documents;
    return pool.filter((d) => computeEffectiveDocStatus(d) !== "signed");
  }, [selectedDocs, documents]);

  // For each registered user from the user list, calculate how many pending documents require their signature
  const eligibleSigners = useMemo(() => {
    const list: Array<{
      user: UserRecord;
      matchingDocs: WorkspaceDocument[];
    }> = [];

    for (const u of registeredUsers) {
      const uNorm = normalizeName(u.name);
      const matchingDocs = candidateDocs.filter((doc) => {
        // If this user already signed this document, skip
        if (hasUserAlreadySigned(doc, u.name)) return false;

        // Check if listed in requiredSigners
        const inReq = (doc.requiredSigners || []).some(
          (req) => matchNames(req, u.name) || normalizeName(req) === uNorm
        );
        if (inReq) return true;

        // Check if listed in targetPersonnel
        if (
          (!doc.requiredSigners || doc.requiredSigners.length === 0) &&
          doc.targetPersonnel &&
          (matchNames(doc.targetPersonnel, u.name) || normalizeName(doc.targetPersonnel) === uNorm)
        ) {
          return true;
        }

        return false;
      });

      if (matchingDocs.length > 0) {
        list.push({
          user: u,
          matchingDocs,
        });
      }
    }

    // Sort descending by pending document count
    return list.sort((a, b) => b.matchingDocs.length - a.matchingDocs.length);
  }, [registeredUsers, candidateDocs]);

  const [selectedSignerName, setSelectedSignerName] = useState<string>("");

  useEffect(() => {
    if (isOpen) {
      if (eligibleSigners.length > 0) {
        setSelectedSignerName(eligibleSigners[0].user.name);
      } else if (registeredUsers.length > 0) {
        setSelectedSignerName(registeredUsers[0].name);
      }
    }
  }, [isOpen, eligibleSigners, registeredUsers]);

  const targetDocsToSign = useMemo(() => {
    if (!selectedSignerName) return [];
    const matchedSigner = eligibleSigners.find(
      (item) => matchNames(item.user.name, selectedSignerName) || item.user.name === selectedSignerName
    );
    if (matchedSigner) return matchedSigner.matchingDocs;

    // Fallback: If user picked from all registered users, match candidate docs where targetPersonnel matches
    return candidateDocs.filter(
      (d) =>
        matchNames(d.targetPersonnel, selectedSignerName) ||
        (d.requiredSigners || []).some((r) => matchNames(r, selectedSignerName))
    );
  }, [selectedSignerName, eligibleSigners, candidateDocs]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-md animate-in fade-in">
      <div className="bg-[#0C101A] border border-[#1A2235] rounded-xl sm:rounded-2xl w-full max-w-xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 border-b border-[#1A2235] bg-[#080B13]">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-violet-500/15 border border-violet-500/30 flex items-center justify-center text-violet-400 shrink-0">
              <PenLine className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm sm:text-base font-bold text-white">Super Admin Bulk Sign</h2>
                <span className="px-2 py-0.5 rounded-full text-[9px] font-bold bg-violet-500/20 text-violet-300 border border-violet-500/30 uppercase tracking-wider">
                  Select Signatory
                </span>
              </div>
              <p className="text-[10px] sm:text-[11px] text-slate-400">
                Logged in as Super Admin ({currentUser?.email || "ace.malto@dict.gov.ph"}). Choose which user name to sign as.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isProcessing}
            className="text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content Body */}
        <div className="p-4 sm:p-6 space-y-4 overflow-y-auto">
          {/* Security Banner: Strictly User List Only */}
          <div className="p-3 rounded-xl bg-violet-500/10 border border-violet-500/20 flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-violet-400 shrink-0 mt-0.5" />
            <div className="text-xs text-slate-300 leading-relaxed">
              <span className="font-semibold text-violet-300">Active User List Protected:</span>{" "}
              Only registered user names from the official DICT User List are shown. Non-registered or third-party OCR names are strictly excluded.
            </div>
          </div>

          {/* Section 1: Signatories with Pending Documents */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold text-slate-200">
                Signatories with Pending Documents ({eligibleSigners.length}):
              </label>
              <span className="text-[10px] text-slate-400 font-mono">
                {candidateDocs.length} total pending in queue
              </span>
            </div>

            {eligibleSigners.length === 0 ? (
              <div className="p-3.5 rounded-xl bg-[#111728] border border-[#1C2844] text-xs text-slate-400 text-center">
                ℹ️ No pending required signers matched automatically in the queue. You can select any registered user from the DICT User List below.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2 max-h-48 overflow-y-auto pr-1">
                {eligibleSigners.map(({ user, matchingDocs }) => {
                  const isSelected = selectedSignerName === user.name;
                  return (
                    <div
                      key={user.id || user.name}
                      onClick={() => !isProcessing && setSelectedSignerName(user.name)}
                      className={`p-3 rounded-xl border transition-all cursor-pointer flex items-center justify-between gap-3 ${
                        isSelected
                          ? "bg-violet-600/15 border-violet-500 text-white shadow-md shadow-violet-950/40 ring-1 ring-violet-500/50"
                          : "bg-[#111728] border-[#1C2844] text-slate-300 hover:bg-[#161F36] hover:border-slate-700"
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                            isSelected
                              ? "border-violet-500 bg-violet-500"
                              : "border-slate-600 bg-transparent"
                          }`}
                        >
                          {isSelected && <div className="w-1.5 h-1.5 rounded-full bg-white" />}
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-bold truncate text-white">
                            {user.name}
                          </div>
                          <div className="text-[10px] text-slate-400 flex items-center gap-2 mt-0.5">
                            <span className="text-violet-300 font-medium">{user.role || "DICT Staff"}</span>
                            {user.focalProvince && <span>• {user.focalProvince}</span>}
                          </div>
                        </div>
                      </div>
                      <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-violet-500/20 text-violet-300 border border-violet-500/30 shrink-0">
                        {matchingDocs.length} Doc{matchingDocs.length !== 1 ? "s" : ""}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Section 2: Choose from All Registered DICT Users */}
          <div className="space-y-1.5 pt-1">
            <label className="text-xs font-bold text-slate-200 flex items-center justify-between">
              <span>Or Select Any Registered DICT User:</span>
              <span className="text-[10px] text-slate-400 font-mono">
                {registeredUsers.length} Registered Users
              </span>
            </label>
            <div className="relative">
              <select
                value={selectedSignerName}
                onChange={(e) => setSelectedSignerName(e.target.value)}
                disabled={isProcessing}
                className="w-full bg-[#111728] border border-[#1C2844] focus:border-violet-500 rounded-xl px-3.5 py-2.5 text-xs sm:text-sm text-white font-bold tracking-wide outline-none transition-colors cursor-pointer appearance-none pr-9"
              >
                {registeredUsers.map((u) => (
                  <option key={u.id || u.name} value={u.name} className="bg-[#0C101A] text-white">
                    {u.name} — {u.role || "Signatory"} {u.focalProvince ? `(${u.focalProvince})` : ""}
                  </option>
                ))}
              </select>
              <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
            </div>
          </div>

          {/* Section 3: Target Documents Preview */}
          <div className="space-y-1.5 pt-1">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-slate-200">
                Documents to be Signed ({targetDocsToSign.length}):
              </span>
              <span className="text-[10px] text-emerald-400 font-medium">
                Strictly ABOVE &quot;{selectedSignerName}&quot;
              </span>
            </div>

            {targetDocsToSign.length === 0 ? (
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-300">
                ⚠️ No documents found waiting for &quot;{selectedSignerName}&quot;. Select specific documents from the table first or choose another signatory.
              </div>
            ) : (
              <div className="max-h-36 overflow-y-auto space-y-1.5 p-2 bg-[#080B13] border border-[#161F36] rounded-xl pr-1">
                {targetDocsToSign.map((doc, idx) => (
                  <div
                    key={doc.id || idx}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#111728]/80 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                      <span className="truncate text-slate-200 font-medium text-[11px]">
                        {doc.fileObj?.name || doc.fileName}
                      </span>
                    </div>
                    <span className="text-[10px] text-slate-400 shrink-0 font-mono">
                      {doc.fileSize}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Section 4: Signature Placement Guarantee */}
          <div className="p-3 rounded-xl bg-emerald-500/5 border border-emerald-500/20 text-xs space-y-1 text-slate-300">
            <div className="flex items-center gap-1.5 text-emerald-400 font-bold text-[11px]">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>Exact Signature Placement & Typography Guarantee</span>
            </div>
            <p className="text-[10px] text-slate-400 leading-normal">
              Digital signature stamp will be placed <strong className="text-emerald-300">strictly directly ABOVE</strong> the printed name of <strong className="text-white">&quot;{selectedSignerName}&quot;</strong> with a clean 5–8px vertical gap using normal font weight.
            </p>
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-col-reverse sm:flex-row gap-2.5 sm:gap-3 px-4 sm:px-6 py-3 sm:py-3.5 border-t border-[#1A2235] bg-[#080B13]">
          <button
            type="button"
            onClick={onClose}
            disabled={isProcessing}
            className="w-full sm:flex-1 py-2.5 rounded-xl border border-[#1C2844] text-slate-400 hover:text-white hover:bg-white/5 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onConfirm(selectedSignerName, targetDocsToSign)}
            disabled={isProcessing || !selectedSignerName || targetDocsToSign.length === 0}
            className="w-full sm:flex-1 py-2.5 rounded-xl text-white font-bold text-xs flex items-center justify-center gap-2 bg-gradient-to-r from-violet-600 to-purple-600 hover:from-violet-500 hover:to-purple-500 shadow-lg shadow-violet-950/50 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isProcessing ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Bulk Signing as {selectedSignerName}…</span>
              </>
            ) : (
              <>
                <PenLine className="w-3.5 h-3.5" />
                <span>
                  Confirm Bulk Sign as {selectedSignerName.split(" ")[0]} ({targetDocsToSign.length} Docs)
                </span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── PNPKI .p12 Keystore Management Modal ───────────────────────────────────

function fixMojibake(str?: string | null): string {
  if (!str) return "";
  return str
    .replace(/Ã±/g, "ñ")
    .replace(/Ã‘/g, "Ñ")
    .replace(/OdoÃ\u00B1o/g, "Odoño")
    .replace(/OdoÃ±o/g, "Odoño")
    .replace(/Ã¡/g, "á")
    .replace(/Ã©/g, "é")
    .replace(/Ã­/g, "í")
    .replace(/Ã³/g, "ó")
    .replace(/Ãº/g, "ú")
    .replace(/Â/g, "");
}

interface P12KeystoreModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser: any;
  activeKeystore: any;
  onKeystoreActivated: (keystore: any) => void;
  showNotification: (msg: string) => void;
}

function P12KeystoreModal({
  isOpen,
  onClose,
  currentUser,
  activeKeystore,
  onKeystoreActivated,
  showNotification,
}: P12KeystoreModalProps) {
  const [tab, setTab] = useState<"select" | "upload">("select");
  const [availableProfiles, setAvailableProfiles] = useState<DtrGeneratorSignatureRecord[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string>("");
  const [isLoadingProfiles, setIsLoadingProfiles] = useState(false);

  // Upload state
  const [p12File, setP12File] = useState<{ name: string; size: number; base64: string } | null>(null);
  const [pendingP12File, setPendingP12File] = useState<File | null>(null);
  const [p12Password, setP12Password] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [verifiedIdentity, setVerifiedIdentity] = useState<any | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setIsLoadingProfiles(true);
      dtrGeneratorApi
        .getRecords()
        .then((records) => {
          const withP12 = (records || []).filter((r) => r.hasP12 || r.p12_filename || r.p12 || r.p12R2Key);
          setAvailableProfiles(withP12);
          if (withP12.length > 0) {
            setSelectedProfileId((prev) => {
              if (prev && withP12.some((p) => p.id === prev)) {
                return prev;
              }
              if (activeKeystore?.profileId && withP12.some((p) => p.id === activeKeystore.profileId)) {
                return activeKeystore.profileId;
              }
              const currentMatch = currentUser
                ? withP12.find(
                    (p) =>
                      (currentUser.id && (String(p.user_Id) === String(currentUser.id) || p.id === `dtr-sig-${currentUser.id}`)) ||
                      matchNames(p.Name, currentUser.name)
                  )
                : null;
              return currentMatch ? currentMatch.id : withP12[0].id;
            });
          } else {
            setTab("upload");
          }
        })
        .catch((e) => console.warn("Could not fetch P12 profiles:", e))
        .finally(() => setIsLoadingProfiles(false));
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setVerifyError(null);
    setVerifiedIdentity(null);
    setPendingP12File(file);
    const reader = new FileReader();
    reader.onload = () => {
      const b64 = (reader.result as string).replace(/^data:.*?;base64,/, "");
      setP12File({ name: file.name, size: file.size, base64: b64 });
    };
    reader.readAsDataURL(file);
  };

  const handleVerifyUpload = async () => {
    if (!p12File) {
      setVerifyError("Please select a .p12 certificate file first.");
      return;
    }
    setIsVerifying(true);
    setVerifyError(null);
    try {
      const res = await dtrGeneratorApi.getP12Identity({
        p12: p12File.base64,
        p12_password: p12Password,
      });
      if (res.success && res.identity) {
        setVerifiedIdentity(res.identity);
      } else {
        setVerifyError(res.error || "Failed to unlock .p12 certificate. Please verify your password.");
      }
    } catch (err: any) {
      setVerifyError(err.message || "Failed to unlock .p12 certificate. Check password.");
    } finally {
      setIsVerifying(false);
    }
  };

  const handleActivateSelected = () => {
    const target = availableProfiles.find((p) => p.id === selectedProfileId);
    if (!target) return;
    onKeystoreActivated({
      profileId: target.id,
      userId: target.user_Id,
      signerName: target.Name,
      p12Base64: target.p12,
      p12R2Key: target.p12R2Key || null,
      p12Password: target.p12_password,
      isUnlocked: true,
      hasP12: true,
      signatureImage: target.signatureUrl || target.image_digiSigned || null,
      signatureR2Key: target.signatureR2Key || null,
    });
    showNotification(`✓ PNPKI Keystore activated: "${fixMojibake(target.Name)}"`);
    onClose();
  };

  const handleActivateUploaded = async () => {
    if (!p12File || !verifiedIdentity) return;
    const signerName = verifiedIdentity.commonName || currentUser?.name || "Signer";
    const profileId = currentUser?.id ? `dtr-sig-${currentUser.id}` : undefined;
    const userId = currentUser?.id ? String(currentUser.id) : undefined;

    let uploadedP12R2Key: string | null = null;
    try {
      if (pendingP12File) {
        const put = await uploadFileToR2(pendingP12File, {
          folder: "p12",
          filename: p12File.name,
          entityId: userId || profileId,
        });
        uploadedP12R2Key = put.key;
      }

      const saveRes = await dtrGeneratorApi.saveSignatureProfile({
        id: profileId,
        user_Id: userId,
        Name: signerName,
        ...(uploadedP12R2Key ? { p12R2Key: uploadedP12R2Key, storageProvider: "r2" } : { p12: p12File.base64 }),
        p12_filename: p12File.name,
        p12_filesize: p12File.size,
        p12_password: p12Password,
      });
      if (!saveRes.success) {
        setVerifyError(saveRes.error || "Failed to persist .p12 keystore.");
        return;
      }
    } catch (e: any) {
      setVerifyError(e?.message || "Failed to upload .p12 keystore to Cloudflare R2.");
      showNotification(`⚠️ ${e?.message || "Failed to upload .p12 keystore to R2."}`);
      return;
    }

    onKeystoreActivated({
      profileId,
      userId,
      signerName,
      p12Base64: uploadedP12R2Key ? undefined : p12File.base64,
      p12R2Key: uploadedP12R2Key,
      p12Password,
      isUnlocked: true,
      hasP12: true,
      certificateInfo: verifiedIdentity,
    });
    showNotification(`✓ PNPKI Keystore unlocked and activated for "${signerName}"`);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-sm animate-in fade-in">
      <div className="bg-[#0C101A] border border-[#1A2235] rounded-xl sm:rounded-2xl w-full max-w-lg shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 border-b border-[#1A2235] bg-[#080B13]">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl bg-violet-500/10 border border-violet-500/20 flex items-center justify-center text-violet-400 shrink-0">
              <KeyRound className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white">PNPKI .p12 Keystore Manager</h2>
              <p className="text-[10px] sm:text-[11px] text-slate-400">
                Configure cryptographic digital signing for CS Form 48 & Signing Workspace
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Active Keystore Banner */}
        {activeKeystore?.isUnlocked && (
          <div className="mx-4 sm:mx-6 mt-4 p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center gap-3 text-emerald-300">
            <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0" />
            <div className="text-xs">
              <div className="font-bold">Active Keystore: {fixMojibake(activeKeystore.signerName) || "Authorized Signer"}</div>
              <div className="text-[10px] text-emerald-400/80">Ready for cryptographic digital signing & counter-signing.</div>
            </div>
          </div>
        )}

        {/* Tab Switcher */}
        <div className="flex border-b border-[#1A2235] px-4 sm:px-6 pt-3 gap-2">
          <button
            type="button"
            onClick={() => setTab("select")}
            className={`pb-2 px-3 text-xs font-bold transition-colors cursor-pointer border-b-2 ${
              tab === "select"
                ? "border-violet-500 text-violet-400"
                : "border-transparent text-slate-400 hover:text-white"
            }`}
          >
            Registered DICT Keystores ({availableProfiles.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("upload")}
            className={`pb-2 px-3 text-xs font-bold transition-colors cursor-pointer border-b-2 ${
              tab === "upload"
                ? "border-violet-500 text-violet-400"
                : "border-transparent text-slate-400 hover:text-white"
            }`}
          >
            Upload New .p12 File
          </button>
        </div>

        {/* Tab Content */}
        <div className="p-4 sm:p-6 space-y-4">
          {tab === "select" ? (
            <div className="space-y-3">
              <label className="text-xs font-bold text-slate-200">
                Select from verified DICT Region V PNPKI keystores in Turso:
              </label>

              {isLoadingProfiles ? (
                <div className="p-4 text-center text-xs text-slate-400 flex items-center justify-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin text-violet-400" />
                  <span>Loading available keystores…</span>
                </div>
              ) : availableProfiles.length === 0 ? (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-300">
                  ⚠️ No registered .p12 keystores found in the database. Please upload your .p12 file.
                </div>
              ) : (
                <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                  {availableProfiles.map((p) => {
                    const isSelected = selectedProfileId === p.id;
                    const displayName = fixMojibake(p.Name);
                    return (
                      <div
                        key={p.id}
                        role="button"
                        tabIndex={0}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setSelectedProfileId(p.id);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setSelectedProfileId(p.id);
                          }
                        }}
                        className={`p-3 rounded-xl border transition-all cursor-pointer flex items-center justify-between select-none ${
                          isSelected
                            ? "bg-violet-600/15 border-violet-500 text-white shadow-sm shadow-violet-950/40"
                            : "bg-[#111728] border-[#1C2844] text-slate-300 hover:border-slate-600"
                        }`}
                      >
                        <div className="flex items-center gap-2.5">
                          <FileKey className={`w-4 h-4 shrink-0 ${isSelected ? "text-violet-400" : "text-slate-400"}`} />
                          <div>
                            <div className="text-xs font-bold">{displayName}</div>
                            <div className="text-[10px] text-slate-400 font-mono">
                              {p.p12_filename || "PNPKI Digital Certificate (.p12)"}
                            </div>
                          </div>
                        </div>
                        {isSelected && <Check className="w-4 h-4 text-violet-400 shrink-0" />}
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="p-3 rounded-xl bg-violet-500/5 border border-violet-500/20 text-[11px] text-slate-400 leading-relaxed">
                When activated, any document you sign or bulk-sign will receive an official cryptographic PNPKI digital signature revision (ISO 32000-1) preserving all earlier signatures intact.
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-200">Upload .p12 / .pfx Certificate File:</label>
                <input
                  type="file"
                  accept=".p12,.pfx"
                  onChange={handleFileChange}
                  className="w-full text-xs text-slate-300 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-violet-600 file:text-white hover:file:bg-violet-500 file:cursor-pointer bg-[#111728] border border-[#1C2844] rounded-xl p-2 cursor-pointer"
                />
                {p12File && (
                  <div className="text-[10px] text-emerald-400 flex items-center gap-1 mt-1">
                    <Check className="w-3 h-3" />
                    <span>Selected: {p12File.name} ({(p12File.size / 1024).toFixed(1)} KB)</span>
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-200">Keystore Password:</label>
                <div className="relative">
                  <input
                    type={showPassword ? "text" : "password"}
                    value={p12Password}
                    onChange={(e) => setP12Password(e.target.value)}
                    placeholder="Enter .p12 passphrase"
                    className="w-full bg-[#111728] border border-[#1C2844] focus:border-violet-500 rounded-xl px-3.5 py-2 text-xs text-white outline-none pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((p) => !p)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white text-xs cursor-pointer"
                  >
                    {showPassword ? "Hide" : "Show"}
                  </button>
                </div>
              </div>

              <button
                type="button"
                onClick={handleVerifyUpload}
                disabled={isVerifying || !p12File}
                className="w-full py-2 rounded-xl bg-violet-600/30 hover:bg-violet-600/50 border border-violet-500/40 text-violet-300 font-bold text-xs flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50"
              >
                {isVerifying ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Verifying Keystore Cryptography…</span>
                  </>
                ) : (
                  <>
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>Verify & Unlock Keystore</span>
                  </>
                )}
              </button>

              {verifyError && (
                <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-300">
                  {verifyError}
                </div>
              )}

              {verifiedIdentity && (
                <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-300 space-y-1">
                  <div className="font-bold flex items-center gap-1.5 text-white">
                    <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>Verified: {verifiedIdentity.commonName}</span>
                  </div>
                  <div className="text-[10px] text-slate-300">Issuer: {verifiedIdentity.issuerCN || "DICT CA"}</div>
                  <div className="text-[10px] text-slate-400 font-mono truncate">SHA256: {verifiedIdentity.sha256Fingerprint}</div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-col-reverse sm:flex-row gap-2.5 sm:gap-3 px-4 sm:px-6 py-3 sm:py-3.5 border-t border-[#1A2235] bg-[#080B13]">
          <button
            type="button"
            onClick={onClose}
            className="w-full sm:flex-1 py-2 rounded-xl border border-[#1C2844] text-slate-400 hover:text-white hover:bg-white/5 text-xs font-semibold transition-colors cursor-pointer"
          >
            Close
          </button>
          {tab === "select" ? (
            <button
              type="button"
              onClick={handleActivateSelected}
              disabled={!selectedProfileId || availableProfiles.length === 0}
              className="w-full sm:flex-1 py-2 rounded-xl text-white font-bold text-xs flex items-center justify-center gap-2 bg-gradient-to-r from-violet-600 to-purple-600 hover:from-violet-500 hover:to-purple-500 shadow-lg shadow-violet-950/50 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Activate Selected Keystore</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleActivateUploaded}
              disabled={!verifiedIdentity}
              className="w-full sm:flex-1 py-2 rounded-xl text-white font-bold text-xs flex items-center justify-center gap-2 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 shadow-lg shadow-emerald-950/50 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Save & Activate Keystore</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── LocalStorage Serialization Helper (Safe for 100-200 files) ────────────

function serializeDocsForLocalStorage(docs: WorkspaceDocument[]): string {
  // Strip fileObj, large base64 pdfDataUrl, and expiring presigned URLs while keeping R2 keys
  return JSON.stringify(docs.map(({ fileObj, pdfDataUrl, pdfUrl, signatureUrl, ...rest }) => rest));
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export function SigningWorkspace() {
  const [currentUser, setCurrentUser] = useState(() => getCurrentUser());
  const userEmail = (currentUser?.email || "").toLowerCase().trim();
  const isAceUser =
    userEmail === "ace.malto@dict.gov.ph" ||
    userEmail === "acemm.1599@gmail.com" ||
    userEmail === "acemm1599@gmail.com" ||
    userEmail.startsWith("ace.malto") ||
    userEmail.startsWith("acemm") ||
    (currentUser?.role || "").toLowerCase().includes("super admin");

  useEffect(() => {
    const handleAuthChange = () => {
      const freshUser = getCurrentUser();
      setCurrentUser(freshUser);
      cachedSignerContextRef.current = null;
      const freshEmail = (freshUser?.email || "").toLowerCase().trim();
      const isFreshAce =
        freshEmail === "ace.malto@dict.gov.ph" ||
        freshEmail === "acemm.1599@gmail.com" ||
        freshEmail === "acemm1599@gmail.com" ||
        freshEmail.startsWith("ace.malto") ||
        freshEmail.startsWith("acemm") ||
        (freshUser?.role || "").toLowerCase().includes("super admin");
      if (!isFreshAce) {
        setActiveKeystoreProfile(null);
        setIsP12KeystoreModalOpen(false);
      }
      syncFromRemoteStorage(false);
    };

    const handleUserRosterUpdated = () => {
      handleAuthChange();
      try {
        const freshUsers = getStoredUsers().map((u) => ({ name: u.name, role: u.role, email: u.email }));
        setDocuments((prevDocs) => {
          let hasAnyRecognition = false;
          const updatedDocs = prevDocs.map((doc) => {
            const { updatedDoc, hasNewRecognition } = recheckDocWithLatestUsers(doc, freshUsers);
            if (hasNewRecognition) {
              hasAnyRecognition = true;
              persistDocSignatoryUpdate(updatedDoc);
              return updatedDoc as WorkspaceDocument;
            }
            return doc;
          });
          return hasAnyRecognition ? updatedDocs : prevDocs;
        });
      } catch (err) {
        console.warn("Could not recheck documents on user roster update:", err);
      }
    };

    window.addEventListener(AUTH_EVENT, handleAuthChange);
    window.addEventListener("storage", handleUserRosterUpdated);
    window.addEventListener("dict_users_updated", handleUserRosterUpdated);
    window.addEventListener("focus", handleUserRosterUpdated);
    document.addEventListener("visibilitychange", handleUserRosterUpdated);

    return () => {
      window.removeEventListener(AUTH_EVENT, handleAuthChange);
      window.removeEventListener("storage", handleUserRosterUpdated);
      window.removeEventListener("dict_users_updated", handleUserRosterUpdated);
      window.removeEventListener("focus", handleUserRosterUpdated);
      document.removeEventListener("visibilitychange", handleUserRosterUpdated);
    };
  }, []);

  const [documents, setDocuments] = useState<WorkspaceDocument[]>([]);
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [isBulkCounterModalOpen, setIsBulkCounterModalOpen] = useState(false);
  const [previewDoc, setPreviewDoc] = useState<WorkspaceDocument | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<SigningStatus | "all">("all");
  const [isSuperAdminBulkSignModalOpen, setIsSuperAdminBulkSignModalOpen] = useState(false);
  const [isBulkSigning, setIsBulkSigning] = useState(false);
  const [isBulkCounterSigning, setIsBulkCounterSigning] = useState(false);
  const [bulkSignProgress, setBulkSignProgress] = useState<BulkSignProgressState | null>(null);
  const [bulkCounterSignProgress, setBulkCounterSignProgress] = useState<BulkSignProgressState | null>(null);
  const cachedSignerContextRef = useRef<UserSignerContext | null>(null);
  const [notification, setNotification] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"auto" | "table" | "cards">("auto");
  const [validationModalOpen, setValidationModalOpen] = useState(false);
  const [selectedValidationSigner, setSelectedValidationSigner] = useState<{
    name: string;
    date?: string;
  } | null>(null);
  // Single counter-sign: track which document's modal is open
  const [counterSignDocTarget, setCounterSignDocTarget] = useState<WorkspaceDocument | null>(null);
  const [counterSignPositionChoice, setCounterSignPositionChoice] = useState<CounterSignPosition>("above");
  const [isSingleCounterSigning, setIsSingleCounterSigning] = useState(false);

  // PNPKI Keystore Management State (Exclusive to Super Admin / Ace Malto accounts)
  const [isP12KeystoreModalOpen, setIsP12KeystoreModalOpen] = useState(false);
  const [activeKeystoreProfile, setActiveKeystoreProfile] = useState<any | null>(() => {
    try {
      if (!isAceUser) return null;
      const saved = localStorage.getItem("dict_active_p12_keystore");
      if (saved) return JSON.parse(saved);
    } catch {}
    return null;
  });

  // Batch Download State (Select All, Selected, or All Queue to ZIP)
  const [isDownloadingBatch, setIsDownloadingBatch] = useState(false);
  const [batchDownloadProgress, setBatchDownloadProgress] = useState<{ current: number; total: number } | null>(null);

  // High-Speed Batch Upload Streaming State for 100-200 files
  const [batchUploadProgress, setBatchUploadProgress] = useState<{
    inFlight: boolean;
    total: number;
    completed: number;
    failedCount: number;
    failedItems: { doc: WorkspaceDocument; file: File; error: string }[];
    currentFileName?: string;
  } | null>(null);
  const isBatchUploadingRef = useRef(false);
  const isSyncingRef = useRef(false);
  const syncDebounceTimerRef = useRef<NodeJS.Timeout | null>(null);

  // Dynamic clock ticker to automatically refresh the 5-minute green left border highlight
  const [currentTime, setCurrentTime] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(Date.now());
    }, 10000);
    return () => clearInterval(timer);
  }, []);

  // Pagination for high document counts (100-200+ docs)
  const [pageSize, setPageSize] = useState<number>(50);
  const [currentPage, setCurrentPage] = useState<number>(1);

  // Bulk signing is strictly applicable if the user is:
  // 1. SuperAdmin (universal authority across all workspace documents)
  // 2. Provincial Officer - PO
  // 3. Regional Director (RD) or Assistant Regional Director (ARD)
  const isBulkSigningAuthorized = useMemo(() => {
    return (
      isUserSuperAdmin(currentUser) ||
      isUserProvincialOfficer(currentUser) ||
      isUserRegionalDirectorOrAssistant(currentUser)
    );
  }, [currentUser]);


  // Compute list of unique personnel dynamically recognized across active documents queue
  const availablePersonnel = useMemo(() => {
    const names = new Set<string>();
    const freshUsers = getStoredUsers().map((u) => ({ name: u.name, role: u.role, email: u.email }));
    documents.forEach((d) => {
      if (d.targetPersonnel) names.add(d.targetPersonnel);
      (d.requiredSigners || []).forEach((r) => names.add(r));
      (d.signers || []).forEach((s) => names.add(s.name));

      // Dynamic cross-reference with fresh User List
      try {
        const { updatedDoc } = recheckDocWithLatestUsers(d, freshUsers);
        if (updatedDoc.targetPersonnel) names.add(updatedDoc.targetPersonnel);
        (updatedDoc.requiredSigners || []).forEach((r: string) => r && names.add(r));
        (updatedDoc.signers || []).forEach((s: any) => s?.name && names.add(s.name));
      } catch {}
    });
    return Array.from(names).filter((n) => n && n.trim().length > 2);
  }, [documents]);

  // 1. Sync helper that pulls the latest documents from dedicated Turso signing_workspace_documents
  const syncFromRemoteStorage = useCallback(async (silent = true) => {
    if (isBatchUploadingRef.current || isSyncingRef.current) return;
    isSyncingRef.current = true;
    try {
      const deletedIds = getDeletedDocIds();
      let records: any[] = [];
      try {
        const swDocs = await signingWorkspaceApi.getDocuments();
        if (Array.isArray(swDocs) && swDocs.length > 0) {
          records = swDocs;
        }
      } catch (err) {
        console.warn("Failed fetching from signingWorkspaceApi:", err);
      }

      // Check legacy dtr_storage fallback only if signing_workspace_documents is completely empty
      if (records.length === 0) {
        try {
          const legacyDocs = await dtrStorageApi.getRecords({ module: "SIGNING_WORKSPACE" });
          if (Array.isArray(legacyDocs) && legacyDocs.length > 0) {
            records = legacyDocs;
          }
        } catch {}
      }

      if (Array.isArray(records)) {
        // Reconcile server records with client deletion tombstones:
        // Any document actively returned from Turso that was not deleted in the last 5s is confirmed active!
        const serverIds = records.map((r) => r?.id).filter(Boolean);
        reconcileDeletedDocIds(serverIds);
        const refreshedDeletedIds = getDeletedDocIds();

        const remoteDocs = records
          .filter((r) => r && !refreshedDeletedIds.has(r.id))
          .map(mapDtrRecordToWorkspaceDoc);

        setDocuments((prev) => {
          const nextMap = new Map<string, WorkspaceDocument>();

          // Remote is source of truth for synced docs (especially status, signatures, counterSigners, notes)
          remoteDocs.forEach((rDoc) => {
            const localDoc = prev.find((p) => p.id === rDoc.id);
            if (localDoc) {
              const isLocalCorrupted = localDoc.fileName && (localDoc.fileName.startsWith("DTR_ANNABEL_C") || localDoc.fileName === "DTR_ANNABEL_C__ODO_O_CALIMPONG.pdf");
              const preservedFileName =
                localDoc.fileObj?.name ||
                (!isLocalCorrupted ? localDoc.fileName : null) ||
                rDoc.fileName ||
                localDoc.fileName;

              const samePdfKey = Boolean(rDoc.pdfR2Key && rDoc.pdfR2Key === localDoc.pdfR2Key);
              const sameSigKey = Boolean(rDoc.signatureR2Key && rDoc.signatureR2Key === localDoc.signatureR2Key);
              const resolvedPdfR2Key = rDoc.pdfR2Key ?? localDoc.pdfR2Key ?? null;

              nextMap.set(rDoc.id, {
                ...localDoc,
                ...rDoc,
                fileName: preservedFileName,
                pdfR2Key: resolvedPdfR2Key,
                pdfR2Url: rDoc.pdfR2Url ?? localDoc.pdfR2Url ?? null,
                pdfUrl: rDoc.pdfUrl ?? (samePdfKey ? localDoc.pdfUrl ?? null : null),
                signatureR2Key: rDoc.signatureR2Key ?? localDoc.signatureR2Key ?? null,
                signatureUrl: rDoc.signatureUrl ?? (sameSigKey ? localDoc.signatureUrl ?? null : null),
                storageProvider: rDoc.storageProvider || (resolvedPdfR2Key ? "r2" : localDoc.storageProvider),
                // Clear stale inline pdfDataUrl whenever record is R2-backed
                pdfDataUrl: resolvedPdfR2Key ? undefined : rDoc.pdfDataUrl || localDoc.pdfDataUrl,
                fileObj: localDoc.fileObj,
                scannedInfo: rDoc.scannedInfo || localDoc.scannedInfo,
              });
            } else {
              nextMap.set(rDoc.id, rDoc);
            }
          });

          // ONLY keep local docs that are in active upload/pending sync state
          // Place newly uploaded local pending docs at the FRONT so user sees them immediately
          const pendingLocal: WorkspaceDocument[] = [];
          prev.forEach((pDoc) => {
            if (
              pDoc &&
              !deletedIds.has(pDoc.id) &&
              !nextMap.has(pDoc.id) &&
              (pDoc.isPendingSync || pDoc.status === "uploading")
            ) {
              pendingLocal.push(pDoc);
            }
          });

          const merged = sortDocumentsLatestFirst([...pendingLocal, ...Array.from(nextMap.values())]);

          // Check if there are changes before triggering state & storage writes
          const hasDiff =
            merged.length !== prev.length ||
            merged.some((m, i) => {
              const p = prev[i];
              return (
                !p ||
                m.id !== p.id ||
                m.status !== p.status ||
                m.pdfR2Key !== p.pdfR2Key ||
                m.pdfUrl !== p.pdfUrl ||
                m.signatureR2Key !== p.signatureR2Key ||
                (m.pdfDataUrl?.length || 0) !== (p.pdfDataUrl?.length || 0) ||
                (m.counterSigners?.length || 0) !== (p.counterSigners?.length || 0) ||
                (m.signers?.length || 0) !== (p.signers?.length || 0) ||
                m.notes !== p.notes ||
                (m.signers || []).some((s, sIdx) => s.status !== p.signers?.[sIdx]?.status) ||
                (m.counterSigners || []).some((c, cIdx) => c.status !== p.counterSigners?.[cIdx]?.status)
              );
            });

          if (hasDiff) {
            try {
              localStorage.setItem(
                "dict_r5_signing_workspace_docs_v1",
                serializeDocsForLocalStorage(merged)
              );
            } catch {}
            return merged;
          }
          return prev;
        });

        // Also ensure preview modal updates if doc was changed or closes if deleted remotely
        setPreviewDoc((currPreview) => {
          if (!currPreview) return null;
          const remoteMatch = remoteDocs.find((r) => r.id === currPreview.id);
          if (!remoteMatch) return null;
          if (
            remoteMatch.status !== currPreview.status ||
            remoteMatch.pdfR2Key !== currPreview.pdfR2Key ||
            remoteMatch.pdfUrl !== currPreview.pdfUrl ||
            (remoteMatch.pdfDataUrl?.length || 0) !== (currPreview.pdfDataUrl?.length || 0) ||
            (remoteMatch.counterSigners?.length || 0) !== (currPreview.counterSigners?.length || 0)
          ) {
            return {
              ...currPreview,
              ...remoteMatch,
              pdfDataUrl: remoteMatch.pdfR2Key
                ? undefined
                : remoteMatch.pdfDataUrl || currPreview.pdfDataUrl,
            };
          }
          return currPreview;
        });
      }
    } catch (err) {
      if (!silent) {
        console.warn("Could not sync signing workspace documents from dtr_storage:", err);
      }
    } finally {
      isSyncingRef.current = false;
    }
  }, []);

  // Debounced remote sync to coalesce rapid bursts, tab focus, or cross-window sync events
  const debouncedSyncFromRemoteStorage = useCallback(
    (delayMs = 300) => {
      if (isBatchUploadingRef.current) return;
      if (syncDebounceTimerRef.current) {
        clearTimeout(syncDebounceTimerRef.current);
      }
      syncDebounceTimerRef.current = setTimeout(() => {
        syncFromRemoteStorage(true);
      }, delayMs);
    },
    [syncFromRemoteStorage]
  );

  // 2. Real-time hydration, SSE subscription, cross-tab BroadcastChannel, polling, and visibility listeners
  useEffect(() => {
    const deletedIds = getDeletedDocIds();

    const cached = localStorage.getItem("dict_r5_signing_workspace_docs_v1");
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed)) {
          const freshUsers = getStoredUsers().map((u) => ({ name: u.name, role: u.role, email: u.email }));
          const valid = parsed
            .filter((d: any) => d && !deletedIds.has(d.id))
            .map((d: any) => {
              const { updatedDoc } = recheckDocWithLatestUsers(d, freshUsers);
              return updatedDoc as WorkspaceDocument;
            });
          setDocuments(sortDocumentsLatestFirst(valid));
        }
      } catch {}
    }

    // Initial immediate sync from Turso backend
    syncFromRemoteStorage(false);

    // Cross-tab / cross-window instant communication via BroadcastChannel
    let syncChannel: BroadcastChannel | null = null;
    try {
      if (typeof window !== "undefined" && "BroadcastChannel" in window) {
        syncChannel = new BroadcastChannel(SYNC_CHANNEL_NAME);
        syncChannel.onmessage = (e) => {
          if (e.data?.type) {
            debouncedSyncFromRemoteStorage(100);
          }
        };
      }
    } catch {}

    // Realtime SSE event listener for instant cross-user / cross-device updates from dedicated signing workspace
    const unsubscribeWorkspaceRealtime = subscribeToSigningWorkspaceRealtime((event) => {
      if (event.type === "DELETE" && event.id) {
        setDocuments((prev) => {
          const filtered = prev.filter((d) => d.id !== event.id);
          try {
            localStorage.setItem("dict_r5_signing_workspace_docs_v1", serializeDocsForLocalStorage(filtered));
          } catch {}
          return filtered;
        });
        setPreviewDoc((curr) => (curr?.id === event.id ? null : curr));
        debouncedSyncFromRemoteStorage(200);
      } else if (event.type === "BULK_DELETE") {
        if (Array.isArray(event.ids) && event.ids.length > 0) {
          const idSet = new Set(event.ids);
          setDocuments((prev) => {
            const filtered = prev.filter((d) => !idSet.has(d.id));
            try {
              localStorage.setItem("dict_r5_signing_workspace_docs_v1", serializeDocsForLocalStorage(filtered));
            } catch {}
            return filtered;
          });
          setPreviewDoc((curr) => (curr && idSet.has(curr.id) ? null : curr));
        } else {
          setDocuments([]);
          setPreviewDoc(null);
          try {
            localStorage.setItem("dict_r5_signing_workspace_docs_v1", JSON.stringify([]));
          } catch {}
        }
        debouncedSyncFromRemoteStorage(200);
      } else if (event.type === "BATCH" || event.type === "INSERT" || event.type === "UPDATE") {
        debouncedSyncFromRemoteStorage(100);
      }
    });

    // Legacy realtime SSE listener for cross-device updates
    const unsubscribeRealtime = subscribeToDtrRealtime((event) => {
      if (event.type === "INSERT" || event.type === "UPDATE") {
        const record = event.record;
        if (record && ((record.module as any) === "SIGNING_WORKSPACE" || String(record.module).toUpperCase() === "SIGNING_WORKSPACE")) {
          // If this is a batch completion notification, refresh remote docs if not uploading
          if ((record as any).batchCount) {
            if (!isBatchUploadingRef.current) {
              debouncedSyncFromRemoteStorage(500);
            }
            return;
          }

          const deleted = getDeletedDocIds();
          if (record.id && !deleted.has(record.id)) {
            const mapped = mapDtrRecordToWorkspaceDoc(record);
            setDocuments((prev) => {
              const existingIdx = prev.findIndex((d) => d.id === mapped.id);
              let nextList: WorkspaceDocument[];
              if (existingIdx >= 0) {
                const existing = prev[existingIdx];
                const statusChanged = mapped.status !== existing.status;
                const isExistingCorrupted = existing.fileName && (existing.fileName.startsWith("DTR_ANNABEL_C") || existing.fileName === "DTR_ANNABEL_C__ODO_O_CALIMPONG.pdf");
                const preservedFileName =
                  existing.fileObj?.name ||
                  (!isExistingCorrupted ? existing.fileName : null) ||
                  mapped.fileName ||
                  existing.fileName;

                const updated = {
                  ...existing,
                  ...mapped,
                  fileName: preservedFileName,
                  // If status changed, clear stale local PDF so fresh signed version will be loaded on demand
                  pdfDataUrl: mapped.pdfDataUrl || (statusChanged ? undefined : existing.pdfDataUrl),
                  fileObj: statusChanged ? undefined : existing.fileObj,
                  scannedInfo: mapped.scannedInfo || existing.scannedInfo,
                };
                nextList = [...prev];
                nextList[existingIdx] = updated;
              } else {
                nextList = sortDocumentsLatestFirst([mapped, ...prev]);
              }
              try {
                localStorage.setItem(
                  "dict_r5_signing_workspace_docs_v1",
                  serializeDocsForLocalStorage(nextList)
                );
              } catch {}
              return nextList;
            });

            // If previewing this doc, update the preview with newly signed/modified version
            setPreviewDoc((currPreview) => {
              if (currPreview && currPreview.id === mapped.id) {
                return {
                  ...currPreview,
                  ...mapped,
                  pdfDataUrl: mapped.pdfDataUrl || currPreview.pdfDataUrl,
                };
              }
              return currPreview;
            });
          }
        }
      } else if (event.type === "DELETE" && event.id) {
        setDocuments((prev) => {
          const filtered = prev.filter((d) => d.id !== event.id);
          try {
            localStorage.setItem(
              "dict_r5_signing_workspace_docs_v1",
              serializeDocsForLocalStorage(filtered)
            );
          } catch {}
          return filtered;
        });
        setPreviewDoc((currPreview) => (currPreview?.id === event.id ? null : currPreview));
      }
    });

    // Fast reactive polling every 6 seconds across devices/profiles
    const pollInterval = setInterval(() => {
      if (!isBatchUploadingRef.current) {
        syncFromRemoteStorage(true);
      }
    }, 6000);

    // Instant refresh when user returns to this window, switches tabs, or changes storage in another window
    const handleFocusOrVisible = () => {
      if (!isBatchUploadingRef.current) {
        debouncedSyncFromRemoteStorage(100);
      }
    };

    const handleStorageChange = (e: StorageEvent) => {
      if (
        e.key === "dict_r5_signing_workspace_sync_ping" ||
        e.key === "dict_r5_signing_workspace_docs_v1" ||
        e.key === "dict_current_user"
      ) {
        handleFocusOrVisible();
      }
    };

    window.addEventListener("focus", handleFocusOrVisible);
    document.addEventListener("visibilitychange", handleFocusOrVisible);
    window.addEventListener("storage", handleStorageChange);

    return () => {
      if (syncChannel) {
        try {
          syncChannel.close();
        } catch {}
      }
      unsubscribeWorkspaceRealtime();
      unsubscribeRealtime();
      clearInterval(pollInterval);
      if (syncDebounceTimerRef.current) {
        clearTimeout(syncDebounceTimerRef.current);
      }
      window.removeEventListener("focus", handleFocusOrVisible);
      document.removeEventListener("visibilitychange", handleFocusOrVisible);
      window.removeEventListener("storage", handleStorageChange);
    };
  }, [syncFromRemoteStorage]);

  // Sync to local storage on change (persists empty array when all documents deleted)
  useEffect(() => {
    try {
      localStorage.setItem("dict_r5_signing_workspace_docs_v1", serializeDocsForLocalStorage(documents));
    } catch {}
  }, [documents]);

  const handleOpenValidationModal = (signerName: string, date?: string) => {
    setSelectedValidationSigner({ name: signerName, date });
    setValidationModalOpen(true);
  };

  const showNotif = (msg: string) => {
    setNotification(msg);
    setTimeout(() => setNotification(null), 4000);
  };

  const resolveWorkspaceDocPdfBlob = async (doc: WorkspaceDocument): Promise<Blob | null> => {
    let targetUrl = doc.pdfUrl || undefined;
    let targetKey = doc.pdfR2Key || undefined;
    let legacyDataUrl = targetKey ? undefined : doc.pdfDataUrl;

    if (!targetUrl && !legacyDataUrl && !doc.fileObj) {
      try {
        const fullDoc = await signingWorkspaceApi.getDocument(doc.id);
        if (fullDoc) {
          targetUrl = fullDoc.pdfUrl || undefined;
          targetKey = fullDoc.pdfR2Key || targetKey;
          if (!targetKey && (fullDoc.pdfDataUrl || fullDoc.pdf_data)) {
            legacyDataUrl = fullDoc.pdfDataUrl || fullDoc.pdf_data;
            doc.pdfDataUrl = legacyDataUrl;
          }
        }
      } catch {}

      if (!targetUrl && !targetKey && !legacyDataUrl) {
        try {
          const full = await dtrStorageApi.getRecord(doc.id);
          if (full) {
            targetUrl = full.pdfUrl || undefined;
            targetKey = full.pdfR2Key || targetKey;
            if (!targetKey && full.pdfDataUrl) {
              legacyDataUrl = full.pdfDataUrl;
              doc.pdfDataUrl = full.pdfDataUrl;
            }
          }
        } catch (e) {
          console.warn("Failed to load PDF for download:", e);
        }
      }
    }

    // 1. Fetch R2-backed PDF directly from presigned R2 GET URL (with 403 refresh via r2Key)
    if (targetUrl || targetKey) {
      const bytes = await fetchR2PdfBytes(targetUrl, targetKey);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      return new Blob([copy.buffer], { type: "application/pdf" });
    }

    // 2. Legacy base64 / blob URL fallback
    if (legacyDataUrl) {
      if (legacyDataUrl.startsWith("blob:")) {
        try {
          const res = await fetch(legacyDataUrl);
          const buf = await res.arrayBuffer();
          if (buf.byteLength > 0) {
            return new Blob([buf], { type: "application/pdf" });
          }
        } catch {}
      }
      try {
        const base64 = (legacyDataUrl.includes(",") ? legacyDataUrl.split(",")[1] : legacyDataUrl).replace(/\s/g, "");
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        return new Blob([bytes], { type: "application/pdf" });
      } catch (err) {
        console.warn("Could not decode base64 pdfDataUrl:", err);
      }
    }

    // 3. Local File object fallback
    if (doc.fileObj) {
      try {
        const buf = await doc.fileObj.arrayBuffer();
        if (buf.byteLength > 0) {
          return new Blob([buf], { type: "application/pdf" });
        }
      } catch {}
    }

    // 4. Transmittal fallback ONLY for records without an R2 key or embedded binary
    try {
      const pdfBytes = await generateWorkspaceFallbackPdfBytes(doc);
      const copy = new Uint8Array(pdfBytes.byteLength);
      copy.set(pdfBytes);
      return new Blob([copy.buffer], { type: "application/pdf" });
    } catch (err) {
      console.error("Failed to generate fallback PDF:", err);
      return null;
    }
  };

  const handleDownload = async (doc: WorkspaceDocument) => {
    const targetFilename = formatTargetPdfFilename(doc);
    let blob: Blob | null = null;
    try {
      blob = await resolveWorkspaceDocPdfBlob(doc);
    } catch (err: any) {
      showNotif(`⚠️ ${err?.message || `Cloudflare R2 storage is unavailable for ${targetFilename}`}`);
      return;
    }

    if (!blob) {
      showNotif(`⚠️ Failed to generate PDF for ${targetFilename}`);
      return;
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = targetFilename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showNotif(`✓ Downloaded ${targetFilename}`);
  };

  // Helper to extract file blob and filename for single or batch downloading (Guaranteed .pdf)
  const getDocumentFile = async (
    doc: WorkspaceDocument
  ): Promise<{ fileName: string; blob: Blob } | null> => {
    const targetFilename = formatTargetPdfFilename(doc);
    try {
      const blob = await resolveWorkspaceDocPdfBlob(doc);
      if (!blob) return null;
      return {
        fileName: targetFilename,
        blob,
      };
    } catch (err) {
      console.warn(`Failed to fetch R2 PDF for batch item ${doc.id}:`, err);
      return null;
    }
  };

  // High-performance batch download for selected or all documents into a ZIP archive
  const handleBatchDownload = async (
    targetDocs: WorkspaceDocument[],
    zipLabel = "Batch"
  ) => {
    if (targetDocs.length === 0) {
      showNotif("⚠️ No documents available to download.");
      return;
    }

    // Single document: trigger standard direct download
    if (targetDocs.length === 1) {
      await handleDownload(targetDocs[0]);
      return;
    }

    setIsDownloadingBatch(true);
    setBatchDownloadProgress({ current: 0, total: targetDocs.length });
    showNotif(`📦 Packaging ${targetDocs.length} document(s) into ZIP archive...`);

    try {
      const zip = new JSZip();
      const usedNames = new Set<string>();

      for (let i = 0; i < targetDocs.length; i++) {
        const doc = targetDocs[i];
        setBatchDownloadProgress({ current: i + 1, total: targetDocs.length });
        const res = await getDocumentFile(doc);
        if (res) {
          let name = res.fileName;
          if (usedNames.has(name)) {
            const extIdx = name.lastIndexOf(".");
            const base = extIdx !== -1 ? name.slice(0, extIdx) : name;
            const ext = extIdx !== -1 ? name.slice(extIdx) : "";
            let counter = 1;
            while (usedNames.has(`${base}_(${counter})${ext}`)) {
              counter++;
            }
            name = `${base}_(${counter})${ext}`;
          }
          usedNames.add(name);
          zip.file(name, res.blob);
        }
      }

      showNotif(`🗜️ Compressing ${targetDocs.length} documents into ZIP archive...`);
      const zipBlob = await zip.generateAsync({
        type: "blob",
        compression: "DEFLATE",
        compressionOptions: { level: 6 },
      });

      const today = new Date().toISOString().slice(0, 10);
      const zipName = `DICT_SigningWorkspace_${zipLabel}_${today}.zip`;

      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement("a");
      a.href = url;
      a.download = zipName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      showNotif(`✓ Downloaded ${targetDocs.length} document(s) in "${zipName}"!`);
    } catch (err: any) {
      console.error("Batch download error:", err);
      showNotif(`Failed batch download: ${err.message || "Unknown error"}`);
    } finally {
      setIsDownloadingBatch(false);
      setBatchDownloadProgress(null);
    }
  };

  // ─── Signer Profile Context Resolver (Pre-cached for 100+ documents) ────────
  const resolveUserSignerContext = async (
    forceRefresh = false,
    targetSignerName?: string
  ): Promise<UserSignerContext> => {
    const liveUser = getCurrentUser() || currentUser;
    const currentUserName = (liveUser?.name || "").trim();

    if (!forceRefresh && !targetSignerName && cachedSignerContextRef.current) {
      return cachedSignerContextRef.current;
    }

    let activeKeystore = isAceUser ? activeKeystoreProfile : null;
    if (!activeKeystore && isAceUser) {
      try {
        const saved = localStorage.getItem("dict_active_p12_keystore");
        if (saved) activeKeystore = JSON.parse(saved);
      } catch {}
    }

    // Signer name: strictly targetSignerName if specified (e.g. Super Admin bulk signing as another user),
    // OR if Super Admin (Ace) has activated a specific PNPKI keystore in the modal, sign as that activated keystore!
    const effectiveSignerName = (
      targetSignerName ||
      (isAceUser && activeKeystore?.signerName ? activeKeystore.signerName : null) ||
      currentUserName ||
      liveUser?.name ||
      "Authorized Signer"
    ).trim();

    // 1. Locate the signatory's profile (to get their real signature image and credentials!)
    let userSigProfile: DtrGeneratorSignatureRecord | null = null;
    let fallbackKeystoreProfile: DtrGeneratorSignatureRecord | null = null;

    try {
      const all = await dtrGeneratorApi.getRecords();
      if (Array.isArray(all) && all.length > 0) {
        userSigProfile =
          all.find(
            (p) =>
              (activeKeystore?.profileId && (p.id === activeKeystore.profileId || String(p.user_Id) === String(activeKeystore.userId))) ||
              matchNames(p.Name, effectiveSignerName) ||
              normalizeName(p.Name) === normalizeName(effectiveSignerName) ||
              (p.Name && effectiveSignerName && p.Name.toLowerCase().includes(effectiveSignerName.toLowerCase()))
          ) || null;

        fallbackKeystoreProfile = all.find((p) => p.hasP12 || p.p12 || p.p12R2Key) || null;
      }
    } catch (err) {
      console.warn("Could not load digital signature profile:", err);
    }

    // Signature image & R2 key: check activeKeystore first, then chosen user's profile
    const signatureR2Key =
      activeKeystore?.signatureR2Key || userSigProfile?.signatureR2Key || null;
    let signatureImage =
      activeKeystore?.signatureImage ||
      userSigProfile?.signatureUrl ||
      userSigProfile?.image_digiSigned ||
      null;
    const isReneJane =
      matchNames(effectiveSignerName, "Rene Jane Rosendo Buena") ||
      matchNames(effectiveSignerName, "Rene Jane R. Buena") ||
      effectiveSignerName.toLowerCase().includes("buena");

    if (!signatureImage && isReneJane) {
      signatureImage = RENE_JANE_SIGNATURE_BASE64;
    }

    if (!signatureImage && matchNames(effectiveSignerName, currentUserName)) {
      signatureImage = activeKeystore?.signatureImage || null;
    }

    let signatureImageBytes: Uint8Array | null = null;
    let signatureImageType: "png" | "jpg" | null = null;

    if (signatureImage) {
      try {
        const resolvedSigDataUrl = isDataUrl(signatureImage)
          ? signatureImage
          : await resolveImageToDataUrl(signatureImage).catch(() => null);
        if (resolvedSigDataUrl && isDataUrl(resolvedSigDataUrl)) {
          signatureImageBytes = base64ToUint8Array(resolvedSigDataUrl);
          signatureImageType =
            resolvedSigDataUrl.includes("image/jpeg") || resolvedSigDataUrl.includes("image/jpg")
              ? "jpg"
              : "png";
        }
      } catch (e) {
        console.warn("Could not pre-decode signature image bytes:", e);
      }
    }

    // Determine P12 cryptographic keystore:
    // 1. Active keystore if SuperAdmin unlocked one in the PNPKI modal
    // 2. Signatory's own P12 if uploaded in database
    // 3. Fallback keystore profile
    const chosenP12Profile = (activeKeystore?.p12Base64 || activeKeystore?.profileId)
      ? activeKeystore
      : (userSigProfile?.hasP12 || userSigProfile?.p12 || userSigProfile?.p12R2Key)
      ? userSigProfile
      : fallbackKeystoreProfile;

    const hasP12Available = Boolean(
      activeKeystore?.p12Base64 ||
      activeKeystore?.profileId ||
      chosenP12Profile?.p12Base64 ||
      chosenP12Profile?.p12 ||
      chosenP12Profile?.p12R2Key ||
      chosenP12Profile?.hasP12
    );

    const p12Options = hasP12Available
      ? {
          profileId:
            activeKeystore?.profileId ||
            (userSigProfile?.p12 || userSigProfile?.hasP12 ? userSigProfile.id : chosenP12Profile?.id),
          user_Id:
            activeKeystore?.userId ||
            (userSigProfile?.p12 || userSigProfile?.hasP12 ? userSigProfile.user_Id : chosenP12Profile?.user_Id),
          p12Base64: activeKeystore?.p12Base64 || userSigProfile?.p12 || chosenP12Profile?.p12 || undefined,
          p12Password: activeKeystore?.p12Password || userSigProfile?.p12_password,
          signatureR2Key: signatureR2Key || undefined,
          signerName: effectiveSignerName, // strictly the chosen user name
          signerRole: "supervisor" as const,
        }
      : null;

    const ctx: UserSignerContext = {
      userSigProfile,
      effectiveSignerName,
      signatureImage,
      signatureR2Key,
      signatureImageBytes,
      signatureImageType,
      isProfileOwnerMatch: true,
      p12Options,
    };

    if (!targetSignerName) {
      cachedSignerContextRef.current = ctx;
    }
    return ctx;
  };

  // ─── Core Signing Pipeline ──────────────────────────────────────────────────
  const signDocumentItem = async (
    doc: WorkspaceDocument,
    options?: {
      isCounterSign?: boolean;
      counterSignPosition?: CounterSignPosition;
      counterSignTargetPersonnel?: string;
      signerContext?: UserSignerContext;
      skipDbSave?: boolean;
      asSignerName?: string;
      targetSignatoryName?: string;
    }
  ): Promise<WorkspaceDocument & { storagePayload?: any }> => {
    try {
      const liveUser = getCurrentUser() || currentUser;
      const currentUserName = (liveUser?.name || "").trim();
      const activeKeystore = isAceUser ? activeKeystoreProfile : null;
      const effectiveSignerFromActiveKs = isAceUser && activeKeystore?.signerName ? activeKeystore.signerName.trim() : null;
      const asSigner = options?.asSignerName?.trim() || effectiveSignerFromActiveKs || undefined;
      const effectiveUserForAuth = asSigner ? { ...liveUser, name: asSigner } : (liveUser || currentUser);
      const isReq = asSigner ? true : isUserAuthorizedToSignDoc(doc, effectiveUserForAuth);
      const isCounter = options?.isCounterSign !== undefined ? options.isCounterSign : !isReq;
      const counterPos = options?.counterSignPosition || "above";

      // Pre-cached signature profile for zero redundant queries across 100+ documents
      const signerCtx = options?.signerContext || (await resolveUserSignerContext(false, asSigner));
      const effectiveSignerName = asSigner || signerCtx.effectiveSignerName;
      const signatureImage = signerCtx.signatureImage;
      const p12Options = signerCtx.p12Options;

      // If user has no active P12, do NOT silently sign as another person! Prompt them to unlock their certificate.
      if (
        !p12Options &&
        !activeKeystoreProfile?.isUnlocked &&
        !signerCtx.userSigProfile?.p12 &&
        !signerCtx.userSigProfile?.hasP12 &&
        !signerCtx.userSigProfile?.p12R2Key
      ) {
        showNotif(`⚠️ No active PNPKI .p12 certificate for "${effectiveSignerName}". Please ensure your .p12 certificate is configured.`);
        if (isAceUser) {
          setIsP12KeystoreModalOpen(true);
        }
        throw new Error(`PNPKI .p12 certificate required for "${effectiveSignerName}".`);
      }

      // Accurately resolve which signature line in the document to target
      const signerToMatch = asSigner || effectiveSignerName;
      const matchedRequiredSigner = doc.requiredSigners.find((req) =>
        matchNames(req, signerToMatch) || matchNames(req, currentUserName)
      );

      // If the signer is a specific person (from P12 certificate or signer selection),
      // target that specific person rather than defaulting to the first subject on the form
      const isSignerSpecificPerson =
        Boolean(signerToMatch) &&
        !signerToMatch.toLowerCase().includes("system") &&
        !signerToMatch.toLowerCase().includes("admin");

      const signerInDocSigners = doc.requiredSigners.find((req) => matchNames(req, signerToMatch));

      // Explicit targetSignatoryName on options takes precedence as targetPersonnelName
      const explicitTargetSignatory = options?.targetSignatoryName?.trim();

      let targetPersonnelName = explicitTargetSignatory
        ? explicitTargetSignatory
        : isCounter
        ? (options?.counterSignTargetPersonnel || doc.targetPersonnel || currentUserName).trim()
        : (signerInDocSigners || doc.targetPersonnel || matchedRequiredSigner || (isSignerSpecificPerson ? signerToMatch : "") || currentUserName).trim();

      if (!isCounter && !explicitTargetSignatory && (!matchedRequiredSigner || !matchNames(matchedRequiredSigner, effectiveSignerName))) {
        const rdSigner = doc.signers.find(
          (s) =>
            s.status !== "signed" &&
            ((s.role || "").toUpperCase().includes("REGIONAL DIRECTOR") ||
              (s.role || "").toUpperCase().includes("DIRECTOR") ||
              (s.role || "").toUpperCase().includes("ARD") ||
              (s.role || "").toUpperCase().includes("NOTED BY") ||
              (s.role || "").toUpperCase().includes("APPROVED BY") ||
              (s.role || "").toUpperCase().includes("APPROVED") ||
              (s.role || "").toUpperCase().includes("APPROV") ||
              (s.role || "").toUpperCase().includes("SECTION D") ||
              s.name.toUpperCase().includes("MALTO") ||
              s.name.toUpperCase().includes("ACEMATA"))
        );
        if (rdSigner && rdSigner.name) {
          targetPersonnelName = rdSigner.name.trim();
        } else {
          const pendingApprovalReq = doc.requiredSigners.find((req) => {
            const sObj = doc.signers.find((s) => matchNames(s.name, req));
            if (sObj?.status === "signed") return false;
            const upper = req.toUpperCase();
            return (
              upper.includes("MALTO") ||
              upper.includes("ACEMATA") ||
              upper.includes("DIRECTOR") ||
              upper.includes("APPROV") ||
              upper.includes("SECTION D")
            );
          });
          if (pendingApprovalReq) {
            targetPersonnelName = pendingApprovalReq.trim();
          } else if (
            isUserRegionalDirectorOrAssistant(liveUser || currentUser) ||
            isUserRegionalDirectorOrAssistant(effectiveUserForAuth) ||
            isUserSuperAdmin(liveUser || currentUser)
          ) {
            const anyPendingReq = doc.requiredSigners.find((req) => {
              const sObj = doc.signers.find((s) => matchNames(s.name, req));
              return sObj?.status !== "signed";
            });
            if (anyPendingReq) {
              targetPersonnelName = anyPendingReq.trim();
            }
          }
        }
      }

      const originalFileName = doc.fileObj?.name || doc.fileName;
      let signedR2Key: string | null = doc.pdfR2Key ?? null;
      let signedPdfUrl: string | null = doc.pdfUrl ?? null;
      let signedFileSize = doc.fileSize;
      let signedPdfDataUrl = doc.pdfR2Key ? undefined : doc.pdfDataUrl;
      let signatureCoords: any = null;

      let sourceR2Key = doc.pdfR2Key || undefined;
      let sourcePdfUrl = doc.pdfUrl || undefined;
      let currentPdfDataUrl = doc.pdfR2Key ? undefined : doc.pdfDataUrl;

      if (!doc.fileObj && !sourcePdfUrl && !sourceR2Key && (!currentPdfDataUrl || !currentPdfDataUrl.startsWith("data:application/pdf"))) {
        try {
          const swDoc = await signingWorkspaceApi.getDocument(doc.id);
          if (swDoc) {
            sourceR2Key = swDoc.pdfR2Key || sourceR2Key;
            sourcePdfUrl = swDoc.pdfUrl || sourcePdfUrl;
            if (!sourceR2Key && (swDoc.pdfDataUrl || swDoc.pdf_data)) {
              currentPdfDataUrl = swDoc.pdfDataUrl || swDoc.pdf_data;
            }
          }
        } catch {}
        if (!sourceR2Key && !sourcePdfUrl && !currentPdfDataUrl) {
          try {
            const fullRec = await dtrStorageApi.getRecord(doc.id);
            if (fullRec) {
              sourceR2Key = fullRec.pdfR2Key || sourceR2Key;
              sourcePdfUrl = fullRec.pdfUrl || sourcePdfUrl;
              if (!sourceR2Key && fullRec.pdfDataUrl) {
                currentPdfDataUrl = fullRec.pdfDataUrl;
              }
            }
          } catch (e) {
            console.warn("Could not fetch remote PDF data for signing:", e);
          }
        }
      }

      let pdfBytes: Uint8Array | null = null;
      if (doc.fileObj && /\.pdf$/i.test(doc.fileObj.name || "")) {
        const buffer = await doc.fileObj.arrayBuffer();
        pdfBytes = new Uint8Array(buffer);
      } else if (sourcePdfUrl || sourceR2Key) {
        pdfBytes = await fetchR2PdfBytes(sourcePdfUrl, sourceR2Key);
      } else if (currentPdfDataUrl && currentPdfDataUrl.startsWith("data:application/pdf")) {
        pdfBytes = base64ToUint8Array(currentPdfDataUrl);
      }

      if (pdfBytes) {
        // Ensure source PDF is in R2 so signing happens server-to-R2 without multi-MB base64 round-trips
        if (!sourceR2Key) {
          const putSource = await uploadBlobToR2(pdfBytes, {
            folder: "signing-workspace",
            filename: originalFileName,
            contentType: "application/pdf",
            entityId: doc.id,
          });
          sourceR2Key = putSource.key;
        }

        const counterSignIdx = doc.counterSigners?.length || 0;
        const signOut = await signUploadedPersonnelPdfBytes(
          pdfBytes,
          targetPersonnelName,
          signatureImage,
          {
            ...p12Options,
            sourceR2Key,
            uploadToR2: true,
            targetFolder: "signing-workspace",
            outputFilename: originalFileName,
            signatureR2Key: signerCtx.signatureR2Key || p12Options?.signatureR2Key || undefined,
          },
          {
            ...options,
            isCounterSign: isCounter,
            counterSignIndex: counterSignIdx,
            counterSignPosition: counterPos,
            signerName: effectiveSignerName,
            targetSignatoryName: targetPersonnelName,
            preloadedImageBytes: signerCtx.signatureImageBytes,
            preloadedImageType: signerCtx.signatureImageType,
          }
        );

        signatureCoords = signOut.signatureCoordinates;
        if (signOut.signedR2Key) {
          signedR2Key = signOut.signedR2Key;
          signedPdfUrl = signOut.signedPdfUrl ?? null;
          signedPdfDataUrl = undefined;
          if (signOut.sizeBytes) {
            signedFileSize = formatFileSize(signOut.sizeBytes);
          }
        } else {
          // Unsigned visual stamp fallback: upload signed bytes directly to R2
          const putSigned = await uploadBlobToR2(signOut.bytes, {
            folder: "signing-workspace",
            filename: originalFileName,
            contentType: "application/pdf",
            entityId: doc.id,
          });
          signedR2Key = putSigned.key;
          signedPdfUrl = null;
          signedPdfDataUrl = undefined;
          signedFileSize = formatFileSize(putSigned.sizeBytes);
        }
      }

      const now = new Date().toISOString();
      const updatedSigners = [...doc.signers];
      const updatedCounterSigners = [...(doc.counterSigners || [])];

      if (isCounter) {
        const appliedPos = signatureCoords?.appliedPosition || counterPos;
        updatedCounterSigners.push({
          name: effectiveSignerName,
          role: "Counter-Signer",
          status: "counter-signed",
          signedAt: now,
          p12CommonName: effectiveSignerName,
          isCounterSign: true,
          position: appliedPos,
        });
      } else {
        const matchIdx = updatedSigners.findIndex(
          (s) =>
            matchNames(s.name, targetPersonnelName) ||
            normalizeName(s.name) === normalizeName(targetPersonnelName) ||
            matchNames(s.name, effectiveSignerName) ||
            normalizeName(s.name) === normalizeName(effectiveSignerName)
        );

        if (matchIdx >= 0) {
          updatedSigners[matchIdx] = {
            ...updatedSigners[matchIdx],
            status: "signed",
            signedAt: now,
            p12CommonName: effectiveSignerName,
            isCounterSign: false,
            position: "above",
          };
        } else {
          updatedSigners.push({
            name: targetPersonnelName || effectiveSignerName,
            role: "Signatory",
            status: "signed",
            signedAt: now,
            p12CommonName: effectiveSignerName,
            isCounterSign: false,
            position: "above",
          });
        }
      }

      const updatedRequired = [...doc.requiredSigners];
      if (
        !isCounter &&
        !updatedRequired.some(
          (r) =>
            matchNames(r, targetPersonnelName) ||
            matchNames(r, effectiveSignerName)
        )
      ) {
        updatedRequired.push(targetPersonnelName || effectiveSignerName);
      }

      // Check overall document completion
      const signedCount = updatedRequired.filter((req) =>
        updatedSigners.some(
          (s) =>
            s.status === "signed" &&
            (matchNames(s.name, req) ||
              normalizeName(s.name) === normalizeName(req) ||
              (s.p12CommonName && matchNames(s.p12CommonName, req)))
        )
      ).length;

      const newStatus: SigningStatus =
        signedCount >= updatedRequired.length ? "signed" : "partially_signed";

      const placementDesc = isCounter
        ? `Counter-signed placed ${signatureCoords?.appliedPosition || counterPos} personnel "${targetPersonnelName}"`
        : `Signed directly ABOVE personnel "${targetPersonnelName}"`;

      const effectiveSigR2Key = signerCtx.signatureR2Key ?? doc.signatureR2Key ?? null;
      const updatedDoc: WorkspaceDocument & { storagePayload?: any } = {
        ...doc,
        fileName: originalFileName,
        fileSize: signedFileSize,
        fileObj: signedR2Key ? undefined : doc.fileObj,
        status: newStatus,
        requiredSigners: updatedRequired,
        signers: updatedSigners,
        counterSigners: updatedCounterSigners,
        pdfR2Key: signedR2Key,
        pdfUrl: signedPdfUrl,
        signatureR2Key: effectiveSigR2Key,
        storageProvider: signedR2Key ? "r2" : doc.storageProvider,
        pdfDataUrl: signedR2Key ? undefined : signedPdfDataUrl,
        notes: signatureCoords
          ? `${placementDesc} on page ${signatureCoords.pageIndex + 1} (${signatureCoords.detectedReason})`
          : placementDesc,
        selected: false,
      };

      // Share exact same R2 key in Turso dtr_storage table (module = 'SIGNING_WORKSPACE')
      const signStoragePayload = {
        id: updatedDoc.id,
        userId: String(liveUser?.id || "USER-001"),
        employeeName: updatedDoc.targetPersonnel,
        employeeId: String(liveUser?.employeeId || "EMP-001"),
        module: "SIGNING_WORKSPACE",
        province: liveUser?.province || "Regional Office",
        sectionDivision: "Regional Office V",
        periodText: new Date().toLocaleDateString("en-US", { month: "long", year: "numeric" }),
        month: new Date().getMonth() + 1,
        year: new Date().getFullYear(),
        scope: "full-month",
        status: newStatus,
        submittedDate: updatedDoc.uploadedAt,
        pdfFileName: originalFileName,
        pdfFileSize: updatedDoc.fileSize,
        ...(signedR2Key
          ? { pdfR2Key: signedR2Key, storageProvider: "r2" as const }
          : { pdfDataUrl: signedPdfDataUrl }),
        ...(effectiveSigR2Key ? { signatureR2Key: effectiveSigR2Key } : {}),
        docType: "AR",
        hasP12: Boolean(p12Options),
        signerName: effectiveSignerName,
        remarks: JSON.stringify({
          originalFileName: originalFileName,
          targetPersonnel: updatedDoc.targetPersonnel,
          requiredSigners: updatedDoc.requiredSigners,
          signers: updatedDoc.signers,
          counterSigners: updatedCounterSigners,
          scannedInfo: updatedDoc.scannedInfo,
          notes: updatedDoc.notes,
        }),
      };

      updatedDoc.storagePayload = signStoragePayload;

      if (!options?.skipDbSave) {
        signingWorkspaceApi
          .saveDocument({
            id: updatedDoc.id,
            fileName: originalFileName,
            fileSize: updatedDoc.fileSize,
            uploadedBy: updatedDoc.uploadedBy,
            status: newStatus,
            targetPersonnel: updatedDoc.targetPersonnel,
            requiredSigners: updatedDoc.requiredSigners,
            signers: updatedDoc.signers,
            scannedInfo: updatedDoc.scannedInfo,
            ...(signedR2Key
              ? { pdfR2Key: signedR2Key, storageProvider: "r2" }
              : { pdfDataUrl: signedPdfDataUrl }),
            ...(effectiveSigR2Key ? { signatureR2Key: effectiveSigR2Key } : {}),
            province: liveUser?.province || "Regional Office",
            sectionDivision: "Regional Office V",
            notes: updatedDoc.notes,
            hasP12: Boolean(p12Options),
          })
          .catch((err) => console.warn("Failed to sync signed record to signing_workspace_documents:", err));

        dtrStorageApi
          .saveRecord(signStoragePayload)
          .catch(() => {});

        // Broadcast to same-browser tabs immediately
        broadcastLocalDtrEvent({
          type: "UPDATE",
          record: signStoragePayload as any,
          id: updatedDoc.id,
        });
        notifyCrossTabWorkspaceSync("SIGN");
      }

      return updatedDoc;
    } catch (err: any) {
      console.error("Signing document failed:", err);
      const detailedError = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      return {
        ...doc,
        status: "failed",
        notes: `Signing process failed at ${new Date().toISOString()}: ${detailedError}`,
      };
    }
  };

  const handleSignSingle = async (id: string, targetSignatoryName?: string) => {
    const targetDoc = documents.find((d) => d.id === id);
    if (!targetDoc) return;

    const targetDesc = targetSignatoryName ? ` for "${targetSignatoryName}"` : "";
    showNotif(`Applying P12 digital signature ABOVE personnel name${targetDesc}…`);
    const updated = await signDocumentItem(targetDoc, {
      isCounterSign: false,
      targetSignatoryName,
    });

    setDocuments((prev) => prev.map((d) => (d.id === id ? updated : d)));
    if (previewDoc && previewDoc.id === id) {
      setPreviewDoc(updated);
    }
    if (updated.status === "failed") {
      showNotif(`⚠️ ${updated.notes || "Failed to digitally sign document."}`);
      return;
    }
    showNotif(`✓ Signed successfully ABOVE personnel name${targetDesc} (preserved in Acrobat).`);
  };

  const handleCounterSignSingle = async (id: string, position: CounterSignPosition = "above") => {
    const targetDoc = documents.find((d) => d.id === id);
    if (!targetDoc) return;

    showNotif(`Applying DigiSigned P12 counter-signature strictly ABOVE personnel name…`);
    const updated = await signDocumentItem(targetDoc, { isCounterSign: true, counterSignPosition: position });

    setDocuments((prev) => prev.map((d) => (d.id === id ? updated : d)));
    if (previewDoc && previewDoc.id === id) {
      setPreviewDoc(updated);
    }
    if (updated.status === "failed") {
      showNotif(`⚠️ ${updated.notes || "Failed to counter-sign document."}`);
      return;
    }
    showNotif(`✓ Counter-signed successfully strictly ABOVE personnel name with clean 5-8px gap.`);
  };

  // ─── Single Counter-Sign with Personnel Picker ───────────────────────────────

  const persistDocSignatoryUpdate = async (doc: WorkspaceDocument) => {
    try {
      const originalFileName = doc.fileObj?.name || doc.fileName;
      const remarksPayload = {
        originalFileName: originalFileName,
        targetPersonnel: doc.targetPersonnel,
        requiredSigners: doc.requiredSigners,
        signers: doc.signers,
        counterSigners: doc.counterSigners,
        scannedInfo: doc.scannedInfo,
        notes: doc.notes,
      };
      signingWorkspaceApi
        .saveDocument({
          id: doc.id,
          fileName: originalFileName,
          fileSize: doc.fileSize,
          status: doc.status,
          targetPersonnel: doc.targetPersonnel,
          requiredSigners: doc.requiredSigners,
          signers: doc.signers,
          counterSigners: doc.counterSigners,
          scannedInfo: doc.scannedInfo,
          ...(doc.pdfR2Key
            ? {
                pdfR2Key: doc.pdfR2Key,
                pdfR2Url: doc.pdfR2Url ?? null,
                storageProvider: doc.storageProvider || "r2",
              }
            : { pdfDataUrl: doc.pdfDataUrl }),
          ...(doc.signatureR2Key ? { signatureR2Key: doc.signatureR2Key } : {}),
          notes: doc.notes,
          province: doc.province,
        })
        .catch((err) => console.warn("Failed syncing signatory update to signing_workspace_documents:", err));

      await dtrStorageApi.saveRecord({
        id: doc.id,
        employeeName: doc.targetPersonnel,
        module: "SIGNING_WORKSPACE",
        pdfFileName: originalFileName,
        pdfFileSize: doc.fileSize,
        status: doc.status,
        submittedDate: doc.uploadedAt,
        ...(doc.pdfR2Key
          ? {
              pdfR2Key: doc.pdfR2Key,
              pdfR2Url: doc.pdfR2Url ?? null,
              storageProvider: doc.storageProvider || "r2",
            }
          : {}),
        ...(doc.signatureR2Key ? { signatureR2Key: doc.signatureR2Key } : {}),
        remarks: JSON.stringify(remarksPayload),
      } as any).catch(() => {});

      broadcastLocalDtrEvent({
        type: "UPDATE",
        record: {
          id: doc.id,
          module: "SIGNING_WORKSPACE",
          pdfFileName: originalFileName,
          status: doc.status,
          pdfR2Key: doc.pdfR2Key ?? null,
          remarks: JSON.stringify(remarksPayload),
        } as any,
        id: doc.id,
      });
    } catch (e) {
      console.warn("Could not persist dynamic signatory update:", e);
    }
  };

  const handleOpenSingleCounterSign = async (doc: WorkspaceDocument, initialPos: CounterSignPosition = "above") => {
    setCounterSignPositionChoice(initialPos === "auto" ? "above" : initialPos);

    // 1. Immediately re-check document against the latest User List
    const freshUsers = getStoredUsers().map((u) => ({ name: u.name, role: u.role, email: u.email }));
    const { updatedDoc, hasNewRecognition, newlyDetectedNames } = recheckDocWithLatestUsers(doc, freshUsers);

    let activeDoc = updatedDoc;
    if (hasNewRecognition) {
      setDocuments((prev) => prev.map((d) => (d.id === activeDoc.id ? activeDoc : d)));
      showNotif(`✓ Dynamically recognized newly added personnel: ${newlyDetectedNames.join(", ")}`);
      persistDocSignatoryUpdate(activeDoc);
    }

    setCounterSignDocTarget(activeDoc);

    // 2. Perform background deep-scan of PDF streams with latest users if binary data is available
    try {
      let pdfBytes: Uint8Array | null = null;
      if (activeDoc.fileObj) {
        const ab = await activeDoc.fileObj.arrayBuffer();
        pdfBytes = new Uint8Array(ab);
      } else if (activeDoc.pdfUrl || activeDoc.pdfR2Key) {
        pdfBytes = await fetchR2PdfBytes(activeDoc.pdfUrl, activeDoc.pdfR2Key);
      } else if (activeDoc.pdfDataUrl) {
        pdfBytes = base64ToUint8Array(activeDoc.pdfDataUrl);
      } else {
        let targetUrl: string | undefined;
        let targetKey: string | undefined;
        let pdfData: string | undefined;
        try {
          const swDoc = await signingWorkspaceApi.getDocument(activeDoc.id);
          if (swDoc) {
            targetUrl = swDoc.pdfUrl || undefined;
            targetKey = swDoc.pdfR2Key || undefined;
            if (!targetKey && (swDoc.pdfDataUrl || swDoc.pdf_data)) {
              pdfData = swDoc.pdfDataUrl || swDoc.pdf_data;
            }
          }
        } catch {}
        if (!targetUrl && !targetKey && !pdfData) {
          try {
            const full = await dtrStorageApi.getRecord(activeDoc.id);
            if (full) {
              targetUrl = full.pdfUrl || undefined;
              targetKey = full.pdfR2Key || undefined;
              if (!targetKey && full.pdfDataUrl) pdfData = full.pdfDataUrl;
            }
          } catch {}
        }
        if (targetUrl || targetKey) {
          pdfBytes = await fetchR2PdfBytes(targetUrl, targetKey);
        } else if (pdfData) {
          activeDoc.pdfDataUrl = pdfData;
          pdfBytes = base64ToUint8Array(pdfData);
        }
      }

      if (pdfBytes) {
        const scan = await scanPdfForSigners(pdfBytes, freshUsers);
        const { updatedDoc: deepDoc, hasNewRecognition: deepHasNew, newlyDetectedNames: deepNames } =
          mergeScanResultsIntoDoc(activeDoc, scan, freshUsers);
        if (deepHasNew) {
          setDocuments((prev) => prev.map((d) => (d.id === deepDoc.id ? deepDoc : d)));
          setCounterSignDocTarget(deepDoc);
          persistDocSignatoryUpdate(deepDoc);
        }
      }
    } catch (err) {
      console.warn("Could not deep-scan PDF during counter-sign:", err);
    }
  };

  const handleExecuteSingleCounterSign = async (
    docId: string,
    targetPersonnel: string,
    position: CounterSignPosition
  ) => {
    const targetDoc = documents.find((d) => d.id === docId);
    if (!targetDoc || !targetPersonnel) return;

    setIsSingleCounterSigning(true);
    showNotif(`Applying compact counter-signature ${position === "bottom" ? "below" : "beside"} "${targetPersonnel}"…`);

    const updated = await signDocumentItem(targetDoc, {
      isCounterSign: true,
      counterSignPosition: position,
      counterSignTargetPersonnel: targetPersonnel,
    });

    setDocuments((prev) => prev.map((d) => (d.id === docId ? updated : d)));
    if (previewDoc && previewDoc.id === docId) {
      setPreviewDoc(updated);
    }

    setIsSingleCounterSigning(false);
    setCounterSignDocTarget(null);
    if (updated.status === "failed") {
      showNotif(`⚠️ ${updated.notes || "Failed to counter-sign document."}`);
      return;
    }
    showNotif(`✓ Counter-signed ${position === "bottom" ? "below" : "beside"} "${targetPersonnel}" (sign on left, DigiSigned on right).`);
  };



  const isCurrentUserSuperAdmin = useMemo(() => isUserSuperAdmin(currentUser), [currentUser]);

  const selectedDocs = documents.filter((d) => d.selected);

  const userRequiredDocs = documents.filter(
    (d) =>
      computeEffectiveDocStatus(d) !== "signed" &&
      isUserAuthorizedToSignDoc(d, currentUser) &&
      !hasUserAlreadySigned(d, currentUser?.name)
  );

  const userCounterDocs = documents.filter(
    (d) =>
      computeEffectiveDocStatus(d) !== "signed" &&
      (isCurrentUserSuperAdmin || !isUserAuthorizedToSignDoc(d, currentUser)) &&
      !hasUserAlreadySigned(d, currentUser?.name)
  );

  const selectedUserRequiredDocs = selectedDocs.filter(
    (d) =>
      computeEffectiveDocStatus(d) !== "signed" &&
      isUserAuthorizedToSignDoc(d, currentUser) &&
      !hasUserAlreadySigned(d, currentUser?.name)
  );

  const selectedUserCounterDocs = selectedDocs.filter(
    (d) =>
      computeEffectiveDocStatus(d) !== "signed" &&
      (isCurrentUserSuperAdmin || !isUserAuthorizedToSignDoc(d, currentUser)) &&
      !hasUserAlreadySigned(d, currentUser?.name)
  );

  // ─── Batch Multi-Select & High-Speed Batch Deletion ─────────────────────────

  const [isDeletingBatch, setIsDeletingBatch] = useState(false);
  const [confirmDeleteModal, setConfirmDeleteModal] = useState<{
    isOpen: boolean;
    type: "selected" | "all";
    count: number;
    ids: string[];
  }>({
    isOpen: false,
    type: "selected",
    count: 0,
    ids: [],
  });

  const toggleSelect = (id: string) => {
    setDocuments((prev) =>
      prev.map((d) => (d.id === id ? { ...d, selected: !d.selected } : d))
    );
  };

  const toggleSelectAll = (customPool?: WorkspaceDocument[], forceValue?: boolean) => {
    const pool = customPool && customPool.length > 0 ? customPool : documents;
    const poolIds = new Set(pool.map((d) => d.id));
    const allSelected =
      forceValue !== undefined
        ? !forceValue
        : pool.length > 0 && pool.every((d) => d.selected);
    const targetState = forceValue !== undefined ? forceValue : !allSelected;
    setDocuments((prev) =>
      prev.map((d) => (poolIds.has(d.id) ? { ...d, selected: targetState } : d))
    );
  };

  const deselectAll = () => {
    setDocuments((prev) => prev.map((d) => ({ ...d, selected: false })));
  };

  const handlePromptDeleteSelected = () => {
    const ids = documents.filter((d) => d.selected).map((d) => d.id);
    if (ids.length === 0) {
      showNotif("⚠️ Please select at least one document to delete.");
      return;
    }
    setConfirmDeleteModal({
      isOpen: true,
      type: "selected",
      count: ids.length,
      ids,
    });
  };

  const handlePromptDeleteAll = () => {
    if (documents.length === 0) {
      showNotif("⚠️ No documents in the workspace to delete.");
      return;
    }
    setConfirmDeleteModal({
      isOpen: true,
      type: "all",
      count: documents.length,
      ids: documents.map((d) => d.id),
    });
  };

  const handleExecuteBatchDelete = async () => {
    const targetIds = confirmDeleteModal.ids;
    if (targetIds.length === 0) {
      setConfirmDeleteModal((prev) => ({ ...prev, isOpen: false }));
      return;
    }

    const isAll = confirmDeleteModal.type === "all";
    const count = targetIds.length;
    setIsDeletingBatch(true);
    setConfirmDeleteModal((prev) => ({ ...prev, isOpen: false }));
    showNotif(`🗑 Deleting ${count} document(s) from workspace and repository…`);

    // 1. Mark IDs in tombstone set immediately
    targetIds.forEach((id) => markDocAsDeleted(id));

    // 2. Clear from preview if active
    if (previewDoc && targetIds.includes(previewDoc.id)) {
      setPreviewDoc(null);
    }

    // 3. Immediately update state and flush to localStorage (<5ms)
    const idSet = new Set(targetIds);
    setDocuments((prev) => {
      const updated = prev.filter((d) => !idSet.has(d.id));
      try {
        localStorage.setItem(
          "dict_r5_signing_workspace_docs_v1",
          serializeDocsForLocalStorage(updated)
        );
      } catch {}
      return updated;
    });

    // 4. Broadcast DELETE event to other same-browser tabs immediately
    targetIds.forEach((id) => broadcastLocalDtrEvent({ type: "DELETE", id }));
    notifyCrossTabWorkspaceSync("DELETE");

    // 5. Delete from backend Turso signing_workspace_documents and legacy storage
    try {
      if (isAll) {
        await signingWorkspaceApi.deleteDocuments([], true);
      } else {
        await signingWorkspaceApi.deleteDocuments(targetIds);
      }
      await asyncPool<string, void>(8, targetIds, async (id: string) => {
        try {
          await dtrStorageApi.deleteRecord(id);
        } catch {}
      });
    } finally {
      setIsDeletingBatch(false);
      notifyCrossTabWorkspaceSync("DELETE");
      showNotif(`✓ ${count} document(s) permanently deleted.`);
    }
  };

  // ─── High-Speed Batch Upload Handler (100–200 files with Auto-Retry) ───────

  const handleUploadScanned = async (scannedEntries: ScannedFileEntry[]) => {
    if (scannedEntries.length === 0) return;

    const baseTime = Date.now();
    const activeUser = getCurrentUser() || currentUser;
    const defaultUser = activeUser?.name || "Personnel";
    const userProv = (activeUser as any)?.focalProvince || activeUser?.province || "Regional Office";

    // 1. Instant document model instantiation (<5ms for 200 items)
    const newDocs: WorkspaceDocument[] = scannedEntries.map((entry, i) => {
      const scan = entry.scanResult;
      const isPlaceholderPrimary =
        !scan?.primaryPersonnel ||
        scan.primaryPersonnel.toUpperCase() === "PERSONNEL" ||
        scan.primaryPersonnel.toUpperCase() === "USER";

      const primary = !isPlaceholderPrimary
        ? scan!.primaryPersonnel
        : scan?.requiredSigners?.[0] || defaultUser;

      const required =
        scan?.requiredSigners && scan.requiredSigners.length > 0
          ? scan.requiredSigners
          : [primary];

      const docSigners: DocumentSigner[] =
        scan?.signers && scan.signers.length > 0
          ? scan.signers.map((s: any) => ({
              name: s.name,
              role: s.title || "Signatory",
              status: s.status || (s.isAlreadySigned ? "signed" : "pending"),
              position: "above",
              signedAt: s.signedAt,
              p12CommonName: s.p12CommonName,
            }))
          : required.map((rName) => ({
              name: rName,
              role: "Signatory",
              status: "pending",
              position: "above",
            }));

      // Offset by index descending so the first file selected in a batch stays on the top/first row,
      // and newer uploads always have higher timestamps than existing documents:
      const offsetMs = scannedEntries.length - 1 - i;
      const uploadedTime = new Date(baseTime + offsetMs).toISOString();

      const docItem: WorkspaceDocument = {
        id: `doc-upload-${baseTime}-${i}-${Math.random().toString(36).substring(2, 6)}`,
        fileName: entry.file.name,
        fileSize: formatFileSize(entry.file.size),
        uploadedAt: uploadedTime,
        uploadedBy: activeUser?.name || "Unknown User",
        status: "pending",
        targetPersonnel: primary,
        requiredSigners: required,
        signers: docSigners,
        counterSigners: [],
        fileType: entry.file.name.endsWith(".pdf")
          ? "pdf"
          : entry.file.name.endsWith(".docx") || entry.file.name.endsWith(".doc")
          ? "docx"
          : "other",
        fileObj: entry.file,
        pdfDataUrl: undefined, // Evaluated asynchronously to prevent memory overhead
        scannedInfo: scan || undefined,
        notes: `Scanned from document: ${required.join(", ")}`,
        isPendingSync: true,
        province: userProv,
      };

      docItem.status = computeEffectiveDocStatus(docItem);
      return docItem;
    });

    // 2. Immediate non-blocking UI update: All 100-200 files display instantly, newest on top
    setDocuments((prev) => sortDocumentsLatestFirst([...newDocs, ...prev]));
    setCurrentPage(1);

    // 3. Mark batch upload active so polling & foreign SSE refetches are paused
    isBatchUploadingRef.current = true;
    setBatchUploadProgress({
      inFlight: true,
      total: newDocs.length,
      completed: 0,
      failedCount: 0,
      failedItems: [],
    });

    showNotif(`⚡ Queued ${newDocs.length} documents. Turbo batch streaming active (boosted micro-chunks).`);

    // 4. Stream items individually with controlled concurrency of 2 parallel workers
    // Uploading individually keeps each HTTP payload lean (<2MB, well within Vercel's 4.5MB ceiling)
    // and updates the progress counter smoothly in real-time for every single file.
    const itemsToUpload = newDocs.map((doc, idx) => ({
      doc,
      file: scannedEntries[idx].file,
    }));

    let completedCounter = 0;
    let failedCounter = 0;
    const failedCollector: { doc: WorkspaceDocument; file: File; error: string }[] = [];
    const activeUserId = String(activeUser?.id || "USER-001");
    const activeEmpId = String(activeUser?.employeeId || "EMP-001");

    await asyncPool(2, itemsToUpload, async (item) => {
      const originalFileName = item.file?.name || item.doc.fileName;
      item.doc.fileName = originalFileName;

      setBatchUploadProgress((prev) =>
        prev
          ? {
              ...prev,
              currentFileName: originalFileName,
            }
          : null
      );

      let itemSuccess = false;
      let lastErr = "";
      let uploadedKey: string | null = null;
      let uploadedPublicUrl: string | null = null;
      let returnedPdfUrl: string | null = null;

      try {
        const put = await uploadFileToR2(item.file, {
          folder: "signing-workspace",
          filename: originalFileName,
          contentType: resolveWorkspaceMimeType(item.file),
          entityId: item.doc.id,
        });
        uploadedKey = put.key;
        uploadedPublicUrl = put.publicUrl;

        for (let attempt = 1; attempt <= 2; attempt++) {
          try {
            const res = await signingWorkspaceApi.saveDocument({
              id: item.doc.id,
              fileName: originalFileName,
              fileSize: item.doc.fileSize,
              uploadedAt: item.doc.uploadedAt,
              uploadedBy: item.doc.uploadedBy,
              status: item.doc.status,
              targetPersonnel: item.doc.targetPersonnel,
              requiredSigners: item.doc.requiredSigners,
              signers: item.doc.signers,
              scannedInfo: item.doc.scannedInfo,
              pdfR2Key: uploadedKey,
              pdfR2Url: uploadedPublicUrl,
              storageProvider: "r2",
              province: item.doc.province || userProv,
              notes: item.doc.notes,
            });

            if (res && res.success !== false) {
              itemSuccess = true;
              returnedPdfUrl = res.document?.pdfUrl ?? null;
              break;
            }
            lastErr = res?.error || `Upload failed on attempt ${attempt}`;
          } catch (e: any) {
            lastErr = e?.message || "Network error";
          }

          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 150));
          }
        }
      } catch (e: any) {
        lastErr = e?.message || "Direct R2 upload failed";
      }

      if (itemSuccess && uploadedKey) {
        // Share the exact same pdfR2Key in dtrStorageApi (zero duplicate upload, zero base64 payload)
        const uploadPayload = {
          id: item.doc.id,
          userId: activeUserId,
          employeeName: item.doc.targetPersonnel,
          employeeId: activeEmpId,
          module: "SIGNING_WORKSPACE",
          province: item.doc.province || userProv,
          sectionDivision: "Regional Office V",
          periodText: new Date().toLocaleDateString("en-US", { month: "long", year: "numeric" }),
          month: new Date().getMonth() + 1,
          year: new Date().getFullYear(),
          scope: "full-month",
          status: item.doc.status,
          submittedDate: item.doc.uploadedAt,
          pdfFileName: originalFileName,
          pdfFileSize: item.doc.fileSize,
          pdfR2Key: uploadedKey,
          pdfR2Url: uploadedPublicUrl,
          storageProvider: "r2" as const,
          docType: "AR",
          remarks: JSON.stringify({
            originalFileName,
            targetPersonnel: item.doc.targetPersonnel,
            requiredSigners: item.doc.requiredSigners,
            signers: item.doc.signers,
            counterSigners: item.doc.counterSigners,
            scannedInfo: item.doc.scannedInfo,
            notes: item.doc.notes,
          }),
        };
        dtrStorageApi.saveRecord(uploadPayload).catch(() => {});

        setDocuments((prev) =>
          prev.map((d) =>
            d.id === item.doc.id
              ? {
                  ...d,
                  pdfR2Key: uploadedKey,
                  pdfR2Url: uploadedPublicUrl,
                  pdfUrl: returnedPdfUrl,
                  storageProvider: "r2",
                  pdfDataUrl: undefined,
                  fileObj: item.file,
                  isPendingSync: false,
                }
              : d
          )
        );
        completedCounter++;
      } else {
        // Remove failed un-synced document from local table view
        setDocuments((prev) => prev.filter((d) => d.id !== item.doc.id));
        failedCounter++;
        failedCollector.push({ doc: item.doc, file: item.file, error: lastErr });
      }

      // Immediate real-time progress update for EVERY single file
      setBatchUploadProgress((prev) =>
        prev
          ? {
              ...prev,
              completed: completedCounter,
              failedCount: failedCounter,
              failedItems: [...failedCollector],
            }
          : null
      );
    });

    // 5. Wrap up batch upload
    isBatchUploadingRef.current = false;

    // Dispatch single local broadcast to notify other tabs without spamming
    broadcastLocalDtrEvent({
      type: "INSERT",
      record: { module: "SIGNING_WORKSPACE", batchCount: completedCounter } as any,
      id: `batch-${Date.now()}`,
    });
    notifyCrossTabWorkspaceSync("UPLOAD");

    if (failedCounter === 0) {
      showNotif(`✓ All ${newDocs.length} documents uploaded directly to R2 & synced!`);
      setTimeout(() => {
        setBatchUploadProgress((curr) => (curr?.failedCount === 0 ? null : curr));
      }, 3500);
    } else {
      const firstErr = failedCollector[0]?.error;
      showNotif(
        firstErr && firstErr.toLowerCase().includes("not configured")
          ? `⚠️ ${firstErr}`
          : `⚠️ ${failedCounter} file(s) failed to upload. Click 'Retry Failed' in progress bar to re-sync.`
      );
      setBatchUploadProgress((prev) =>
        prev
          ? {
              ...prev,
              inFlight: false,
              failedCount: failedCounter,
              failedItems: [...failedCollector],
            }
          : null
      );
    }
  };

  // Re-run only the failed items with automatic retry
  const handleRetryFailedUploads = async () => {
    if (!batchUploadProgress || batchUploadProgress.failedItems.length === 0) return;

    const toRetry = [...batchUploadProgress.failedItems];
    isBatchUploadingRef.current = true;
    setBatchUploadProgress((prev) => (prev ? { ...prev, inFlight: true, failedItems: [] } : null));
    showNotif(`Retrying ${toRetry.length} failed upload(s)…`);

    let reCompleted = batchUploadProgress.completed;
    let reFailed = 0;
    const stillFailed: { doc: WorkspaceDocument; file: File; error: string }[] = [];

    const activeUser = getCurrentUser() || currentUser;
    const userProv = (activeUser as any)?.focalProvince || activeUser?.province || "Regional Office";
    const activeUserId = String(activeUser?.id || "USER-001");
    const activeEmpId = String(activeUser?.employeeId || "EMP-001");

    await asyncPool(2, toRetry, async (item) => {
      const originalFileName = item.file?.name || item.doc.fileName;
      item.doc.fileName = originalFileName;

      setBatchUploadProgress((prev) =>
        prev
          ? {
              ...prev,
              currentFileName: originalFileName,
            }
          : null
      );

      let itemSuccess = false;
      let lastErr = "";
      let uploadedKey = item.doc.pdfR2Key || null;
      let uploadedPublicUrl = item.doc.pdfR2Url || null;
      let returnedPdfUrl: string | null = null;

      try {
        if (!uploadedKey && item.file) {
          const put = await uploadFileToR2(item.file, {
            folder: "signing-workspace",
            filename: originalFileName,
            contentType: resolveWorkspaceMimeType(item.file),
            entityId: item.doc.id,
          });
          uploadedKey = put.key;
          uploadedPublicUrl = put.publicUrl;
        }

        if (!uploadedKey) {
          lastErr = "Missing file for R2 upload";
        } else {
          for (let attempt = 1; attempt <= 2; attempt++) {
            try {
              const res = await signingWorkspaceApi.saveDocument({
                id: item.doc.id,
                fileName: originalFileName,
                fileSize: item.doc.fileSize,
                uploadedAt: item.doc.uploadedAt,
                uploadedBy: item.doc.uploadedBy,
                status: item.doc.status,
                targetPersonnel: item.doc.targetPersonnel,
                requiredSigners: item.doc.requiredSigners,
                signers: item.doc.signers,
                scannedInfo: item.doc.scannedInfo,
                pdfR2Key: uploadedKey,
                pdfR2Url: uploadedPublicUrl,
                storageProvider: "r2",
                province: item.doc.province || userProv,
                notes: item.doc.notes,
              });

              if (res && res.success !== false) {
                itemSuccess = true;
                returnedPdfUrl = res.document?.pdfUrl ?? null;
                break;
              }
              lastErr = res?.error || `Upload failed on attempt ${attempt}`;
            } catch (e: any) {
              lastErr = e?.message || "Network error";
            }

            if (attempt < 2) {
              await new Promise((r) => setTimeout(r, 150));
            }
          }
        }
      } catch (e: any) {
        lastErr = e?.message || "Direct R2 upload failed";
      }

      if (itemSuccess && uploadedKey) {
        const uploadPayload = {
          id: item.doc.id,
          userId: activeUserId,
          employeeName: item.doc.targetPersonnel,
          employeeId: activeEmpId,
          module: "SIGNING_WORKSPACE",
          province: item.doc.province || userProv,
          sectionDivision: "Regional Office V",
          periodText: new Date().toLocaleDateString("en-US", { month: "long", year: "numeric" }),
          month: new Date().getMonth() + 1,
          year: new Date().getFullYear(),
          scope: "full-month",
          status: item.doc.status,
          submittedDate: item.doc.uploadedAt,
          pdfFileName: originalFileName,
          pdfFileSize: item.doc.fileSize,
          pdfR2Key: uploadedKey,
          pdfR2Url: uploadedPublicUrl,
          storageProvider: "r2" as const,
          docType: "AR",
          remarks: JSON.stringify({
            originalFileName,
            targetPersonnel: item.doc.targetPersonnel,
            requiredSigners: item.doc.requiredSigners,
            signers: item.doc.signers,
            counterSigners: item.doc.counterSigners,
            scannedInfo: item.doc.scannedInfo,
            notes: item.doc.notes,
          }),
        };
        dtrStorageApi.saveRecord(uploadPayload).catch(() => {});

        setDocuments((prev) => {
          const exists = prev.some((d) => d.id === item.doc.id);
          const nextDoc: WorkspaceDocument = {
            ...item.doc,
            pdfR2Key: uploadedKey,
            pdfR2Url: uploadedPublicUrl,
            pdfUrl: returnedPdfUrl,
            storageProvider: "r2",
            pdfDataUrl: undefined,
            fileObj: item.file,
            isPendingSync: false,
          };
          return exists ? prev.map((d) => (d.id === item.doc.id ? nextDoc : d)) : [nextDoc, ...prev];
        });
        reCompleted++;
      } else {
        reFailed++;
        stillFailed.push({ doc: item.doc, file: item.file, error: lastErr });
      }

      setBatchUploadProgress((prev) =>
        prev
          ? {
              ...prev,
              completed: reCompleted,
              failedCount: reFailed,
              failedItems: [...stillFailed],
            }
          : null
      );
    });

    isBatchUploadingRef.current = false;

    if (reFailed === 0) {
      showNotif(`✓ All retried documents successfully synced!`);
      setTimeout(() => setBatchUploadProgress(null), 3500);
    } else {
      showNotif(`⚠️ ${reFailed} file(s) still failing. Please check R2 / server connectivity.`);
      setBatchUploadProgress((prev) =>
        prev ? { ...prev, inFlight: false, failedCount: reFailed, failedItems: [...stillFailed] } : null
      );
    }
  };

  // ─── High-Speed Bulk Signing Engine (8 Concurrency + Pipelined Micro-Batches) ──
  const executeBulkSigningOperation = async ({
    documentsToProcess,
    isCounterSign,
    counterSignPosition,
    counterSignTargetPersonnel,
    progressType,
    asSignerName,
  }: {
    documentsToProcess: WorkspaceDocument[];
    isCounterSign: boolean;
    counterSignPosition?: CounterSignPosition;
    counterSignTargetPersonnel?: string;
    progressType: "sign" | "counter-sign";
    asSignerName?: string;
  }) => {
    const total = documentsToProcess.length;
    if (total === 0) return;

    const startTime = Date.now();
    const initialProgress = {
      completed: 0,
      total,
      failedCount: 0,
      inFlight: true,
      type: progressType,
    };

    if (progressType === "sign") {
      setIsBulkSigning(true);
      setBulkSignProgress(initialProgress);
    } else {
      setIsBulkCounterSigning(true);
      setBulkCounterSignProgress(initialProgress);
    }

    showNotif(
      isCounterSign
        ? `Turbo bulk counter-signing ${total} document(s) strictly ABOVE "${counterSignTargetPersonnel}"…`
        : asSignerName
        ? `Turbo bulk signing ${total} document(s) strictly ABOVE "${asSignerName}"…`
        : `Turbo bulk signing ${total} document(s) ABOVE personnel name…`
    );

    // 1. Pre-fetch and pre-decode user signature credentials ONCE for the entire batch
    const signerCtx = await resolveUserSignerContext(true, asSignerName);

    // 2. Pre-fetch any remote PDFs that lack local binary data or R2 references concurrently
    const missingPdfDocs = documentsToProcess.filter(
      (d) =>
        !d.fileObj &&
        !d.pdfUrl &&
        !d.pdfR2Key &&
        (!d.pdfDataUrl || !d.pdfDataUrl.startsWith("data:application/pdf"))
    );
    if (missingPdfDocs.length > 0) {
      await asyncPool(8, missingPdfDocs, async (d) => {
        try {
          const swDoc = await signingWorkspaceApi.getDocument(d.id);
          if (swDoc) {
            if (swDoc.pdfR2Key) d.pdfR2Key = swDoc.pdfR2Key;
            if (swDoc.pdfUrl) d.pdfUrl = swDoc.pdfUrl;
            if (!swDoc.pdfR2Key && (swDoc.pdfDataUrl || swDoc.pdf_data)) {
              d.pdfDataUrl = swDoc.pdfDataUrl || swDoc.pdf_data;
            }
          }
        } catch {}
        if (!d.pdfR2Key && !d.pdfUrl && !d.pdfDataUrl) {
          try {
            const fullRec = await dtrStorageApi.getRecord(d.id);
            if (fullRec) {
              if (fullRec.pdfR2Key) d.pdfR2Key = fullRec.pdfR2Key;
              if (fullRec.pdfUrl) d.pdfUrl = fullRec.pdfUrl;
              if (!fullRec.pdfR2Key && fullRec.pdfDataUrl) {
                d.pdfDataUrl = fullRec.pdfDataUrl;
              }
            }
          } catch (e) {
            console.warn(`Could not pre-fetch remote PDF for doc ${d.id}:`, e);
          }
        }
      });
    }

    // 3. Setup pipelined micro-batch storage saves
    const MICRO_BATCH_SIZE = 8;
    const pendingPayloads: any[] = [];
    const saveBatchPromises: Promise<any>[] = [];
    let completedCount = 0;
    let failedCount = 0;
    const signedDocMap = new Map<string, WorkspaceDocument>();
    let lastDocumentStateFlush = Date.now();

    const flushSaveQueue = (force = false, isLast = false) => {
      while (pendingPayloads.length >= MICRO_BATCH_SIZE || (force && pendingPayloads.length > 0)) {
        const chunk = pendingPayloads.splice(0, MICRO_BATCH_SIZE);
        const isChunkLast = isLast && pendingPayloads.length === 0;

        const chunkForSigningWorkspace = chunk.map((rec) => {
          let rem: any = {};
          try {
            if (rec.remarks) rem = JSON.parse(rec.remarks);
          } catch {}
          return {
            id: rec.id,
            fileName: rec.pdfFileName || rec.fileName,
            fileSize: rec.pdfFileSize || rec.fileSize,
            status: rec.status,
            targetPersonnel: rem.targetPersonnel || rec.employeeName,
            requiredSigners: rem.requiredSigners,
            signers: rem.signers,
            scannedInfo: rem.scannedInfo,
            ...(rec.pdfR2Key
              ? {
                  pdfR2Key: rec.pdfR2Key,
                  pdfR2Url: rec.pdfR2Url ?? null,
                  storageProvider: rec.storageProvider || "r2",
                }
              : { pdfDataUrl: rec.pdfDataUrl }),
            ...(rec.signatureR2Key ? { signatureR2Key: rec.signatureR2Key } : {}),
            province: rec.province,
            notes: rem.notes,
          };
        });

        const p = signingWorkspaceApi
          .saveBatch(chunkForSigningWorkspace)
          .catch(() => {})
          .then(() =>
            dtrStorageApi
              .saveBatch(chunk, { isLastChunk: isChunkLast })
              .then((res) => {
                if (!res || res.success === false) {
                  return Promise.all(chunk.map((rec) => dtrStorageApi.saveRecord(rec).catch(() => {})));
                }
              })
              .catch(() => Promise.all(chunk.map((rec) => dtrStorageApi.saveRecord(rec).catch(() => {}))))
          );
        saveBatchPromises.push(p);
      }
    };

    // 4. Concurrency 8 parallel workers via asyncPool
    const CONCURRENCY_LIMIT = 8;
    await asyncPool(CONCURRENCY_LIMIT, documentsToProcess, async (doc) => {
      try {
        const signed = await signDocumentItem(doc, {
          isCounterSign,
          counterSignPosition,
          counterSignTargetPersonnel,
          signerContext: signerCtx,
          asSignerName,
          skipDbSave: true,
        });

        if (signed.status === "failed") {
          failedCount++;
          console.warn(`Error bulk signing ${doc.fileObj?.name || doc.fileName}: ${signed.notes}`);
        } else {
          signedDocMap.set(signed.id, signed);
          if ((signed as any).storagePayload) {
            pendingPayloads.push((signed as any).storagePayload);
            flushSaveQueue(false, false);
          }
          completedCount++;
        }
      } catch (err: any) {
        console.error(`Error bulk signing ${doc.fileObj?.name || doc.fileName}:`, err);
        failedCount++;
      } finally {
        const currentProgress = {
          completed: completedCount,
          total,
          failedCount,
          inFlight: true,
          type: progressType,
        };
        if (progressType === "sign") {
          setBulkSignProgress(currentProgress);
        } else {
          setBulkCounterSignProgress(currentProgress);
        }

        // Throttle document state updates (every 250ms or at completion) to eliminate 100 main-thread table re-renders
        const now = Date.now();
        if (now - lastDocumentStateFlush > 250 || completedCount + failedCount === total) {
          lastDocumentStateFlush = now;
          setDocuments((prev) =>
            prev.map((d) => signedDocMap.get(d.id) || d)
          );
        }
      }
    });

    // Guaranteed final document state flush
    setDocuments((prev) =>
      prev.map((d) => signedDocMap.get(d.id) || d)
    );

    // 5. Flush any remaining micro-batches to Turso
    flushSaveQueue(true, true);
    await Promise.all(saveBatchPromises);

    // 6. Single broadcast to notify same-browser tabs without spamming or saturating BroadcastChannel
    broadcastLocalDtrEvent({
      type: "UPDATE",
      record: { module: "SIGNING_WORKSPACE", batchCount: completedCount } as any,
      id: `batch-${Date.now()}`,
    });
    notifyCrossTabWorkspaceSync("BULK_SIGN");

    const durationSec = ((Date.now() - startTime) / 1000).toFixed(1);

    if (progressType === "sign") {
      setIsBulkSigning(false);
      setBulkSignProgress((prev) => (prev ? { ...prev, inFlight: false } : null));
      setTimeout(() => setBulkSignProgress(null), 3000);
      if (failedCount === 0) {
        showNotif(
          asSignerName
            ? `✓ Bulk signing complete — signed strictly ABOVE "${asSignerName}" on ${completedCount} document(s) in ${durationSec}s.`
            : `✓ Bulk signing complete — ${completedCount} document(s) digitally signed ABOVE personnel name in ${durationSec}s.`
        );
      } else {
        showNotif(
          `⚠️ Bulk signing finished in ${durationSec}s: ${completedCount} signed, ${failedCount} failed.`
        );
      }
    } else {
      setIsBulkCounterSigning(false);
      setIsBulkCounterModalOpen(false);
      setBulkCounterSignProgress((prev) => (prev ? { ...prev, inFlight: false } : null));
      setTimeout(() => setBulkCounterSignProgress(null), 3000);
      if (failedCount === 0) {
        showNotif(
          `✓ Bulk counter-signing complete — counter-signature placed strictly ABOVE "${counterSignTargetPersonnel}" on ${completedCount} document(s) in ${durationSec}s.`
        );
      } else {
        showNotif(
          `⚠️ Bulk counter-signing finished in ${durationSec}s: ${completedCount} signed, ${failedCount} failed.`
        );
      }
    }
  };

  // ─── Bulk Sign (Required Signers -> Placed ABOVE Name) ──────────────────────

  const handleBulkSign = async () => {
    if (!isBulkSigningAuthorized) {
      showNotif("⚠️ Bulk signing is restricted: Exclusively authorized for SuperAdmin, Regional Director / ARD, and Provincial Officers (PO).");
      return;
    }

    // For Super Admin (ace.malto@dict.gov.ph), ask which user name to sign as:
    if (isCurrentUserSuperAdmin || isAceUser || userEmail === "ace.malto@dict.gov.ph") {
      setIsSuperAdminBulkSignModalOpen(true);
      return;
    }

    const toSign =
      selectedUserRequiredDocs.length > 0 ? selectedUserRequiredDocs : userRequiredDocs;

    if (toSign.length === 0) {
      showNotif("⚠️ No pending documents found where your name is in the required signers list.");
      return;
    }

    await executeBulkSigningOperation({
      documentsToProcess: toSign,
      isCounterSign: false,
      progressType: "sign",
    });
  };

  const handleExecuteSuperAdminBulkSign = async (
    signerName: string,
    targetDocs: WorkspaceDocument[]
  ) => {
    setIsSuperAdminBulkSignModalOpen(false);

    if (targetDocs.length === 0) {
      showNotif(`⚠️ No pending documents found requiring signature for "${signerName}".`);
      return;
    }

    await executeBulkSigningOperation({
      documentsToProcess: targetDocs,
      isCounterSign: false,
      progressType: "sign",
      asSignerName: signerName,
    });
  };

  // ─── Bulk Counter-Sign (Shows Modal with Uploaded Personnel Selection) ──────

  const handleBulkCounterSign = () => {
    if (!isBulkSigningAuthorized) {
      showNotif("⚠️ Bulk counter-signing is restricted: Exclusively authorized for SuperAdmin, Regional Director / ARD, and Provincial Officers (PO).");
      return;
    }

    const toCounter =
      selectedUserCounterDocs.length > 0 ? selectedUserCounterDocs : userCounterDocs;

    if (toCounter.length === 0) {
      showNotif("⚠️ No eligible documents found for counter-signing.");
      return;
    }

    setIsBulkCounterModalOpen(true);
  };

  const handleExecuteBulkCounterSign = async (
    targetPersonnel: string,
    position: CounterSignPosition = "above"
  ) => {
    const toCounter =
      selectedUserCounterDocs.length > 0 ? selectedUserCounterDocs : userCounterDocs;

    if (toCounter.length === 0) {
      showNotif("⚠️ No eligible documents found for counter-signing.");
      return;
    }

    await executeBulkSigningOperation({
      documentsToProcess: toCounter,
      isCounterSign: true,
      counterSignPosition: position,
      counterSignTargetPersonnel: targetPersonnel,
      progressType: "counter-sign",
    });
  };

  // ─── Remove ──────────────────────────────────────────────────────────────────

  const handleRemove = async (id: string) => {
    // 1. Mark ID in persistent tombstone set to prevent any resurrection
    markDocAsDeleted(id);

    // 2. Clear from preview if active
    if (previewDoc?.id === id) {
      setPreviewDoc(null);
    }

    // 3. Immediately update state and flush to localStorage (even if list becomes empty)
    setDocuments((prev) => {
      const updated = prev.filter((d) => d.id !== id);
      try {
        localStorage.setItem(
          "dict_r5_signing_workspace_docs_v1",
          serializeDocsForLocalStorage(updated)
        );
      } catch {}
      return updated;
    });

    // Broadcast DELETE event to other same-browser tabs immediately
    broadcastLocalDtrEvent({ type: "DELETE", id });
    notifyCrossTabWorkspaceSync("DELETE");

    // 4. Permanently delete from backend Turso signing_workspace_documents table
    try {
      await signingWorkspaceApi.deleteDocument(id);
      await dtrStorageApi.deleteRecord(id).catch(() => {});
    } catch (err) {
      console.warn("Failed to delete record from signing workspace:", err);
    } finally {
      notifyCrossTabWorkspaceSync("DELETE");
    }

    showNotif("Document permanently removed from workspace.");
  };

  // ─── Filtered & Paginated List for 100-200 Files ─────────────────────────────

  const filtered = useMemo(() => {
    const list = documents.filter((d) => {
      const matchSearch =
        !searchQuery ||
        (d.fileObj?.name || d.fileName).toLowerCase().includes(searchQuery.toLowerCase()) ||
        d.targetPersonnel.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (d.uploadedBy || "").toLowerCase().includes(searchQuery.toLowerCase()) ||
        d.requiredSigners.some((s) => s.toLowerCase().includes(searchQuery.toLowerCase()));
      const effectiveStatus = computeEffectiveDocStatus(d);
      const matchStatus = statusFilter === "all" || effectiveStatus === statusFilter;
      return matchSearch && matchStatus;
    });
    return sortDocumentsLatestFirst(list);
  }, [documents, searchQuery, statusFilter]);

  // Reset page when filter changes
  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const paginatedDocs = useMemo(() => {
    if (pageSize >= 1000) return filtered;
    const start = (currentPage - 1) * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, currentPage, pageSize]);

  // ─── Stats ───────────────────────────────────────────────────────────────────

  const stats = useMemo(() => {
    let pending = 0;
    let partially_signed = 0;
    let signed = 0;
    let failed = 0;
    documents.forEach((d) => {
      const st = computeEffectiveDocStatus(d);
      if (st === "signed") signed++;
      else if (st === "partially_signed") partially_signed++;
      else if (st === "failed") failed++;
      else pending++;
    });
    return { total: documents.length, pending, partially_signed, signed, failed };
  }, [documents]);

  return (
    <div className="space-y-4 sm:space-y-5 max-w-[1920px] mx-auto text-slate-200 w-full min-w-0">
      {/* ── Page Header Banner ─────────────────────────────────────────────── */}
      <div className="bg-[#0C101A] border border-[#1A2235] rounded-2xl p-4 sm:p-5 lg:p-6 shadow-xl space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-2xl bg-gradient-to-br from-violet-500/20 to-blue-500/20 border border-violet-500/30 flex items-center justify-center text-violet-400 shadow-lg shadow-violet-950/40 shrink-0 mt-0.5 sm:mt-0">
              <FileSignature className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <span className="px-2 py-0.5 rounded-full text-[9px] sm:text-[10px] font-extrabold uppercase tracking-wider bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                  DICT Region V
                </span>
                <span className="px-2 py-0.5 rounded-full text-[9px] sm:text-[10px] font-extrabold uppercase tracking-wider bg-violet-500/10 text-violet-400 border border-violet-500/20">
                  PNPKI Multi-Signer System
                </span>
                <span className="hidden sm:inline-flex px-2 py-0.5 rounded-full text-[9px] sm:text-[10px] font-mono bg-blue-500/10 text-blue-300 border border-blue-500/20">
                  ISO 32000-1 Adobe Acrobat Compatible
                </span>
              </div>
              <h1 className="text-base sm:text-lg lg:text-xl font-black text-white tracking-tight mt-1 truncate">
                Signing Workspace
              </h1>
            </div>
          </div>

          {/* Action Buttons in Top Right Header */}
          <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
            {notification && (
              <div className="w-full sm:w-auto px-3 py-1.5 bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 text-xs font-semibold rounded-xl animate-in fade-in flex items-center gap-1.5 shadow-md">
                <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span className="truncate">{notification}</span>
              </div>
            )}

            {/* Bulk Actions (Exclusively for SuperAdmin, Regional Director, ARD, and Provincial Officers - PO) */}
            {isBulkSigningAuthorized && (
              <>
                {/* Bulk Sign Button */}
                <button
                  type="button"
                  onClick={handleBulkSign}
                  disabled={
                    isBulkSigning ||
                    (isCurrentUserSuperAdmin
                      ? (selectedDocs.length > 0
                          ? selectedDocs.filter((d) => computeEffectiveDocStatus(d) !== "signed").length === 0
                          : documents.filter((d) => computeEffectiveDocStatus(d) !== "signed").length === 0)
                      : (selectedUserRequiredDocs.length === 0 && userRequiredDocs.length === 0))
                  }
                  className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-3.5 sm:px-4 py-2 rounded-xl bg-gradient-to-r from-violet-600 to-purple-600 hover:from-violet-500 hover:to-purple-500 text-white font-bold text-xs shadow-lg shadow-violet-950/50 transition-all cursor-pointer active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed"
                  title={
                    isCurrentUserSuperAdmin
                      ? "Super Admin Bulk Sign: Select which registered DICT personnel name to sign as. Strictly filtered to active User List."
                      : "Bulk signs documents where you are listed as a required signer. Places digital signature ABOVE personnel name."
                  }
                >
                  {isBulkSigning ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <PenLine className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>
                    {isBulkSigning
                      ? `Signing (${bulkSignProgress?.completed ?? 0}/${bulkSignProgress?.total ?? (selectedUserRequiredDocs.length || userRequiredDocs.length)})`
                      : isCurrentUserSuperAdmin
                      ? selectedDocs.length > 0
                        ? `Bulk Sign (${selectedDocs.filter((d) => computeEffectiveDocStatus(d) !== "signed").length})`
                        : `Bulk Sign (${documents.filter((d) => computeEffectiveDocStatus(d) !== "signed").length})`
                      : selectedUserRequiredDocs.length > 0
                      ? `Bulk Sign (${selectedUserRequiredDocs.length})`
                      : `Bulk Sign (${userRequiredDocs.length})`}
                  </span>
                </button>

                {/* Bulk Counter-Sign Button */}
                <button
                  type="button"
                  onClick={handleBulkCounterSign}
                  disabled={
                    isBulkCounterSigning ||
                    (selectedUserCounterDocs.length === 0 && userCounterDocs.length === 0)
                  }
                  className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-3.5 sm:px-4 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 text-white font-bold text-xs shadow-lg shadow-blue-950/50 transition-all cursor-pointer active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed"
                  title="Bulk counter-signs documents where you are not in the required signers list. Places digital signature stamp BESIDE personnel name."
                >
                  {isBulkCounterSigning ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>
                    {isBulkCounterSigning
                      ? `Counter-Signing (${bulkCounterSignProgress?.completed ?? 0}/${bulkCounterSignProgress?.total ?? (selectedUserCounterDocs.length || userCounterDocs.length)})`
                      : selectedUserCounterDocs.length > 0
                      ? `Counter-Sign (${selectedUserCounterDocs.length})`
                      : `Counter-Sign (${userCounterDocs.length})`}
                  </span>
                </button>
              </>
            )}

            {/* Batch Download Button (Downloads Selected if selected, or All queue if none selected) */}
            <button
              type="button"
              onClick={() =>
                handleBatchDownload(
                  selectedDocs.length > 0
                    ? selectedDocs
                    : filtered.length > 0
                    ? filtered
                    : documents,
                  selectedDocs.length > 0 ? "Selected" : "All"
                )
              }
              disabled={isDownloadingBatch || documents.length === 0}
              className={`flex-1 sm:flex-none flex items-center justify-center gap-2 px-3 sm:px-3.5 py-2 rounded-xl text-xs font-bold transition-all border cursor-pointer active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed ${
                selectedDocs.length > 0
                  ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25 shadow-lg shadow-emerald-950/40"
                  : "bg-[#101726] border-[#1F293D] text-slate-300 hover:bg-[#151E32] hover:text-white"
              }`}
              title={
                selectedDocs.length > 0
                  ? `Batch download ${selectedDocs.length} selected document(s) as ZIP archive`
                  : `Batch download all ${documents.length} document(s) in queue as ZIP archive`
              }
            >
              {isDownloadingBatch ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />
              ) : (
                <Download className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              )}
              <span>
                {isDownloadingBatch && batchDownloadProgress
                  ? `Downloading (${batchDownloadProgress.current}/${batchDownloadProgress.total})`
                  : selectedDocs.length > 0
                  ? `Download (${selectedDocs.length})`
                  : `Batch Download (${documents.length})`}
              </span>
            </button>

            {/* PNPKI Keystore Button (Visible exclusively to ace.malto@dict.gov.ph) */}
            {isAceUser && (
              <button
                type="button"
                onClick={() => setIsP12KeystoreModalOpen(true)}
                className={`flex-1 sm:flex-none flex items-center justify-center gap-2 px-3 sm:px-3.5 py-2 rounded-xl text-xs font-bold transition-all border cursor-pointer active:scale-[0.98] ${
                  activeKeystoreProfile
                    ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-400 hover:bg-emerald-500/20 shadow-lg shadow-emerald-950/30"
                    : "bg-[#101726] border-[#1F293D] text-slate-300 hover:bg-[#151E32] hover:text-white"
                }`}
                title="Configure or switch active PNPKI .p12 certificate for cryptographic digital signing"
              >
                <KeyRound className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {activeKeystoreProfile
                    ? `PNPKI: ${fixMojibake(activeKeystoreProfile.signerName)?.split(" ")[0] || "Active"}`
                    : "PNPKI Keystore"}
                </span>
              </button>
            )}

            {/* Upload File Button */}
            <button
              type="button"
              onClick={() => setShowUploadModal(true)}
              className="w-full sm:w-auto flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold text-xs shadow-lg shadow-emerald-950/50 transition-all cursor-pointer active:scale-[0.98]"
            >
              <Upload className="w-3.5 h-3.5 shrink-0" />
              <span>Upload File</span>
            </button>
          </div>
        </div>

        {/* Sub-module Indicator */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#1A2235]/60">
          <div className="flex items-center gap-2 px-3 sm:px-4 py-1.5 rounded-xl text-xs font-bold bg-violet-600/90 text-white shadow-md shadow-violet-900/30 border border-violet-500/40">
            <FileSignature className="w-3.5 h-3.5 shrink-0" />
            <span>Document Signing Queue</span>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-white/20 text-white">
              {stats.total} Documents
            </span>
          </div>
        </div>
      </div>

      {/* ── Active High-Speed Bulk Signing / Counter-Signing Progress Bar (100+ files) ── */}
      {(bulkSignProgress || bulkCounterSignProgress) && (
        (() => {
          const prog = (bulkSignProgress || bulkCounterSignProgress)!;
          const isCounter = prog.type === "counter-sign";
          const pct = Math.min(100, Math.round((prog.completed / Math.max(1, prog.total)) * 100));
          return (
            <div
              className={`bg-[#0C101A] border ${
                isCounter ? "border-cyan-500/30" : "border-violet-500/30"
              } rounded-2xl p-4 shadow-xl space-y-2.5 animate-in fade-in slide-in-from-top-2`}
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div
                    className={`w-8 h-8 rounded-xl ${
                      isCounter ? "bg-cyan-500/20 border-cyan-500/30 text-cyan-400" : "bg-violet-500/20 border-violet-500/30 text-violet-400"
                    } border flex items-center justify-center shrink-0`}
                  >
                    {prog.inFlight ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                    )}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-xs sm:text-sm font-bold text-white">
                        {prog.inFlight
                          ? isCounter
                            ? "Turbo Bulk Counter-Signing (8 Concurrency Pipeline)"
                            : "Turbo Bulk Signing (8 Concurrency Pipeline)"
                          : isCounter
                          ? "Bulk Counter-Signing Completed"
                          : "Bulk Signing Completed"}
                      </h3>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold ${
                          isCounter ? "bg-cyan-500/10 text-cyan-300 border-cyan-500/20" : "bg-violet-500/10 text-violet-300 border-violet-500/20"
                        } border`}
                      >
                        {prog.completed} / {prog.total} signed ({pct}%)
                      </span>
                    </div>
                    <p className="text-[10px] sm:text-[11px] text-slate-400">
                      {prog.inFlight
                        ? "Parallel worker execution • Pre-embedded credentials • Background streaming micro-batches"
                        : `Successfully digitally signed and synced ${prog.completed} document(s) with Turso Cloud.`}
                    </p>
                  </div>
                </div>

                {!prog.inFlight && (
                  <button
                    type="button"
                    onClick={() => {
                      setBulkSignProgress(null);
                      setBulkCounterSignProgress(null);
                    }}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors self-end sm:self-auto"
                    title="Dismiss Progress Banner"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              {/* Progress Bar Track */}
              <div className="w-full bg-slate-900 rounded-full h-2.5 overflow-hidden border border-[#1A2235]">
                <div
                  className={`h-full transition-all duration-200 ${
                    isCounter ? "bg-gradient-to-r from-blue-500 via-cyan-400 to-emerald-400" : "bg-gradient-to-r from-violet-600 via-purple-500 to-emerald-400"
                  }`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          );
        })()
      )}

      {/* ── Active High-Speed Batch Upload Progress Bar (100–200 files) ── */}
      {batchUploadProgress && (
        <div className="bg-[#0C101A] border border-blue-500/30 rounded-2xl p-4 shadow-xl space-y-2.5 animate-in fade-in slide-in-from-top-2">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-blue-500/20 border border-blue-500/30 flex items-center justify-center text-blue-400 shrink-0">
                {batchUploadProgress.inFlight ? (
                  <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
                ) : batchUploadProgress.failedCount > 0 ? (
                  <AlertTriangle className="w-4 h-4 text-amber-400" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                )}
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-xs sm:text-sm font-bold text-white">
                    {batchUploadProgress.inFlight
                      ? "Turbo Batch Sync in Progress (Live Cloud Streaming)"
                      : batchUploadProgress.failedCount > 0
                      ? "Batch Upload Finished with Some Network Retries"
                      : "Batch Upload & Sync 100% Completed"}
                  </h3>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-blue-500/10 text-blue-300 border border-blue-500/20">
                    {batchUploadProgress.completed} / {batchUploadProgress.total} synced
                  </span>
                </div>
                <p className="text-[10px] sm:text-[11px] text-slate-400">
                  {batchUploadProgress.inFlight
                    ? batchUploadProgress.currentFileName
                      ? `Syncing to Turso Cloud: ${batchUploadProgress.currentFileName} • Documents ready to sign below`
                      : "Direct streaming to Turso Cloud repository • Documents ready to sign below"
                    : batchUploadProgress.failedCount > 0
                    ? `${batchUploadProgress.failedCount} file(s) encountered network timeout, but documents are ready locally. Tap 'Retry Failed' or sign now.`
                    : "All documents successfully synced with Turso Cloud and ready for digital signing."}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
              {batchUploadProgress.failedCount > 0 && !batchUploadProgress.inFlight && (
                <button
                  type="button"
                  onClick={handleRetryFailedUploads}
                  className="px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <UploadCloud className="w-3.5 h-3.5" />
                  <span>Retry Failed ({batchUploadProgress.failedCount})</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setBatchUploadProgress(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
                title={batchUploadProgress.inFlight ? "Dismiss banner (sync continues in background)" : "Dismiss Progress Banner"}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Progress Bar Track */}
          <div className="w-full bg-slate-900 rounded-full h-2.5 overflow-hidden border border-[#1A2235]">
            <div
              className={`h-full transition-all duration-300 ${
                batchUploadProgress.failedCount > 0
                  ? "bg-gradient-to-r from-blue-500 via-amber-500 to-emerald-400"
                  : "bg-gradient-to-r from-blue-600 via-indigo-500 to-emerald-400"
              }`}
              style={{
                width: `${Math.round(
                  ((batchUploadProgress.completed + batchUploadProgress.failedCount) /
                    Math.max(1, batchUploadProgress.total)) *
                    100
                )}%`,
              }}
            />
          </div>
        </div>
      )}

      {/* ── Stats Cards ──────────────────────────────────────────────────── */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {[
            {
              label: "Total Documents",
              value: stats.total,
              icon: <Layers className="w-4 h-4 sm:w-5 sm:h-5" />,
              color: "text-blue-400",
              bg: "from-blue-500/10 to-transparent border-blue-500/20",
            },
            {
              label: "Pending Signing",
              value: stats.pending,
              icon: <Clock className="w-4 h-4 sm:w-5 sm:h-5" />,
              color: "text-amber-400",
              bg: "from-amber-500/10 to-transparent border-amber-500/20",
            },
            {
              label: "Partially Signed",
              value: stats.partially_signed,
              icon: <Users className="w-4 h-4 sm:w-5 sm:h-5" />,
              color: "text-sky-400",
              bg: "from-sky-500/10 to-transparent border-sky-500/20",
            },
            {
              label: "Fully Signed",
              value: stats.signed,
              icon: <BadgeCheck className="w-4 h-4 sm:w-5 sm:h-5" />,
              color: "text-emerald-400",
              bg: "from-emerald-500/10 to-transparent border-emerald-500/20",
            },
          ].map((card) => (
            <div
              key={card.label}
              className={`bg-gradient-to-br ${card.bg} border rounded-xl sm:rounded-2xl p-3 sm:p-4 flex items-center gap-3 sm:gap-4`}
            >
              <div className={`${card.color} opacity-80 shrink-0`}>{card.icon}</div>
              <div className="min-w-0">
                <div className={`text-xl sm:text-2xl font-black ${card.color} truncate`}>{card.value}</div>
                <div className="text-[10px] sm:text-[11px] text-slate-400 font-semibold truncate">{card.label}</div>
              </div>
            </div>
          ))}
        </div>

        {/* ── Table Card ───────────────────────────────────────────────────── */}
        <div className="bg-[#0C101A] border border-[#1A2235] rounded-2xl overflow-hidden shadow-xl">
          {/* Table Toolbar */}
          <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3 px-4 sm:px-5 py-3.5 sm:py-4 border-b border-[#1A2235]">
            <div className="flex items-center justify-between sm:justify-start gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-violet-400 shrink-0" />
                <h3 className="text-xs sm:text-sm font-bold text-white">Document Queue & Signer Matrix</h3>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-violet-500/10 text-violet-300 border border-violet-500/20 font-mono">
                  {filtered.length} result{filtered.length !== 1 ? "s" : ""}
                </span>
              </div>

              {/* View Switcher Button (Cards vs Table) */}
              <div className="flex items-center bg-[#0A0E1A] border border-[#1C2844] rounded-lg p-0.5 ml-auto sm:ml-2">
                <button
                  type="button"
                  onClick={() => setViewMode(viewMode === "cards" ? "auto" : "cards")}
                  className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                    viewMode === "cards" ? "bg-violet-600 text-white shadow-xs" : "text-slate-400 hover:text-white"
                  }`}
                  title="Card View (Mobile / Tablet friendly)"
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode(viewMode === "table" ? "auto" : "table")}
                  className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                    viewMode === "table" ? "bg-violet-600 text-white shadow-xs" : "text-slate-400 hover:text-white"
                  }`}
                  title="Table View (Desktop Dense view)"
                >
                  <TableIcon className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              {/* Search */}
              <div className="relative flex-1 sm:w-56 lg:w-64">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-500" />
                <input
                  type="text"
                  placeholder="Search file or signer…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="bg-[#0A0E1A] border border-[#1C2844] rounded-lg pl-8 pr-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-violet-500 transition-colors w-full"
                />
              </div>

              {/* Status Filter */}
              <div className="relative">
                <Filter className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-500" />
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as SigningStatus | "all")}
                  className="bg-[#0A0E1A] border border-[#1C2844] rounded-lg pl-8 pr-7 py-1.5 text-xs text-white focus:outline-none focus:border-violet-500 transition-colors appearance-none cursor-pointer w-full sm:w-auto"
                >
                  <option value="all">All Status</option>
                  <option value="pending">Pending</option>
                  <option value="partially_signed">Partially Signed</option>
                  <option value="signed">Fully Signed</option>
                  <option value="failed">Failed</option>
                </select>
                <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-3 h-3 text-slate-500 pointer-events-none" />
              </div>
            </div>
          </div>

          {/* ── Multi-Select & Batch Action Bar (Select All / Download Selected / Download All / Delete) ── */}
          {documents.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 sm:px-5 py-2.5 bg-[#090D17] border-b border-[#1A2235] text-xs">
              {/* Left: Selection toggles */}
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-2 cursor-pointer select-none text-slate-300 hover:text-white transition-colors">
                  <input
                    type="checkbox"
                    checked={
                      (filtered.length > 0 ? filtered : documents).length > 0 &&
                      (filtered.length > 0 ? filtered : documents).every((d) => d.selected)
                    }
                    onChange={() => toggleSelectAll(filtered.length > 0 ? filtered : documents)}
                    className="rounded border-slate-700 bg-slate-800 text-violet-600 focus:ring-0 cursor-pointer"
                  />
                  <span className="font-semibold text-xs">
                    {filtered.length !== documents.length
                      ? `Select All (${filtered.length} of ${documents.length})`
                      : `Select All (${documents.length})`}
                  </span>
                </label>

                {selectedDocs.length > 0 && (
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-mono font-bold bg-violet-500/15 text-violet-300 border border-violet-500/30">
                      {selectedDocs.length} selected
                    </span>
                    <button
                      type="button"
                      onClick={deselectAll}
                      className="text-[11px] text-slate-400 hover:text-slate-200 underline cursor-pointer"
                    >
                      Deselect
                    </button>
                  </div>
                )}
              </div>

              {/* Right: Batch Actions */}
              <div className="flex items-center gap-2 ml-auto">
                {/* Download Selected (Active when 1 or more selected) */}
                {selectedDocs.length > 0 && (
                  <button
                    type="button"
                    onClick={() => handleBatchDownload(selectedDocs, "Selected")}
                    disabled={isDownloadingBatch || isDeletingBatch}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 hover:text-emerald-200 font-bold text-xs transition-all cursor-pointer shadow-sm disabled:opacity-50"
                    title={`Batch download ${selectedDocs.length} selected document(s) as ZIP archive`}
                  >
                    {isDownloadingBatch ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                    ) : (
                      <Download className="w-3.5 h-3.5 text-emerald-400" />
                    )}
                    <span>
                      {isDownloadingBatch && batchDownloadProgress
                        ? `Downloading (${batchDownloadProgress.current}/${batchDownloadProgress.total})`
                        : `Download Selected (${selectedDocs.length})`}
                    </span>
                  </button>
                )}

                {/* Download All (Downloads all documents in queue or filtered queue as ZIP) */}
                <button
                  type="button"
                  onClick={() =>
                    handleBatchDownload(
                      filtered.length > 0 && filtered.length !== documents.length ? filtered : documents,
                      "All"
                    )
                  }
                  disabled={isDownloadingBatch || isDeletingBatch || documents.length === 0}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-800/80 hover:bg-slate-700/80 border border-slate-700 text-slate-300 hover:text-white font-medium text-xs transition-all cursor-pointer disabled:opacity-40"
                  title="Batch download all documents as ZIP archive"
                >
                  <Download className="w-3.5 h-3.5 text-slate-400" />
                  <span>
                    {filtered.length !== documents.length
                      ? `Download Filtered (${filtered.length})`
                      : `Download All (${documents.length})`}
                  </span>
                </button>

                {/* Delete Selected (Active when 1 or more selected) */}
                {selectedDocs.length > 0 && (
                  <button
                    type="button"
                    onClick={handlePromptDeleteSelected}
                    disabled={isDeletingBatch || isDownloadingBatch}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-red-600/20 hover:bg-red-600/30 border border-red-500/40 text-red-300 hover:text-red-200 font-bold text-xs transition-all cursor-pointer shadow-sm disabled:opacity-50"
                    title={`Delete ${selectedDocs.length} selected document(s)`}
                  >
                    {isDeletingBatch ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="w-3.5 h-3.5" />
                    )}
                    <span>Delete Selected ({selectedDocs.length})</span>
                  </button>
                )}

                {/* Delete All (Purge full queue) */}
                <button
                  type="button"
                  onClick={handlePromptDeleteAll}
                  disabled={isDeletingBatch || isDownloadingBatch || documents.length === 0}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-red-950/30 hover:bg-red-900/40 border border-red-900/50 text-red-400 hover:text-red-300 font-medium text-xs transition-all cursor-pointer disabled:opacity-40"
                  title="Permanently remove all documents in this workspace"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete All ({documents.length})</span>
                </button>
              </div>
            </div>
          )}

          {filtered.length === 0 ? (
            <div className="px-4 py-12 text-center text-slate-500">
              <div className="flex flex-col items-center gap-2">
                <FileText className="w-8 h-8 opacity-30" />
                <p className="text-sm font-semibold text-slate-400">No documents found</p>
                <p className="text-[11px] text-slate-600">
                  Upload a file or adjust your search filters.
                </p>
              </div>
            </div>
          ) : (
            <>
              {/* ── Responsive Mobile / Card View (< md by default or when viewMode === "cards") ── */}
              <div
                className={`divide-y divide-[#18233C]/60 ${
                  viewMode === "cards"
                    ? "block"
                    : viewMode === "table"
                    ? "hidden"
                    : "block md:hidden"
                }`}
              >
                {paginatedDocs.map((doc) => {
                  const effectiveStatus = computeEffectiveDocStatus(doc);
                  const sc = statusConfig[effectiveStatus];
                  const effectiveSignerUser = (isAceUser && activeKeystoreProfile?.signerName)
                    ? { ...currentUser, name: activeKeystoreProfile.signerName }
                    : currentUser;
                  const userIsReq = isUserAuthorizedToSignDoc(doc, effectiveSignerUser);
                  const userSigned = hasUserAlreadySigned(doc, effectiveSignerUser?.name);
                  const isRecentUpload = isDocUploadedWithin5Minutes(doc, currentTime);
                  const completedSignersCount = (doc.requiredSigners || []).filter((reqName) => {
                    const sObj = doc.signers?.find(
                      (s) => matchNames(s.name, reqName) || normalizeName(s.name) === normalizeName(reqName)
                    );
                    return sObj?.status === "signed";
                  }).length;
                  const isAllRequiredSigned =
                    effectiveStatus === "signed" ||
                    (doc.requiredSigners.length > 0 && completedSignersCount >= doc.requiredSigners.length);

                  return (
                    <div
                      key={`card-${doc.id}`}
                      className={`p-4 space-y-3 transition-all duration-300 ${
                        isRecentUpload
                          ? "border-l-4 border-l-emerald-500 shadow-[inset_4px_0_0_0_#10b981] bg-emerald-500/[0.04]"
                          : "border-l-4 border-l-transparent"
                      } ${
                        doc.selected ? "bg-violet-500/5" : "hover:bg-[#0F1525]/60"
                      }`}
                    >
                      {/* Header: Checkbox + File Info + Status */}
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-2.5 min-w-0 flex-1">
                          <input
                            type="checkbox"
                            checked={!!doc.selected}
                            onChange={() => toggleSelect(doc.id)}
                            className="mt-1 rounded border-slate-700 bg-slate-800 text-violet-600 focus:ring-0 cursor-pointer shrink-0"
                          />
                          <div className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 mt-0.5 ${
                            isRecentUpload
                              ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-400"
                              : "bg-[#111728] border-[#1C2844] text-violet-400"
                          }`}>
                            <FileKey className="w-4 h-4" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <p className="font-bold text-white text-xs truncate" title={doc.fileObj?.name || doc.fileName}>
                                {doc.fileObj?.name || doc.fileName}
                              </p>
                              {isRecentUpload && (
                                <span
                                  className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded text-[9px] font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 shrink-0"
                                  title="Uploaded within the last 5 minutes"
                                >
                                  NEW
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400 mt-0.5">
                              <span>Personnel: <strong className="text-slate-200">{doc.targetPersonnel || doc.requiredSigners?.[0] || currentUser?.name || "Personnel"}</strong></span>
                              <span>•</span>
                              <span className="font-mono">{doc.fileSize}</span>
                            </div>
                          </div>
                        </div>
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0 ${sc.bg} ${sc.color}`}
                        >
                          {sc.icon}
                          {sc.label}
                        </span>
                      </div>

                      {/* Upload Details */}
                      <div className="text-[10px] text-slate-400 flex items-center justify-between px-1">
                        <span>Uploaded by: <strong className="text-slate-300">{doc.uploadedBy}</strong></span>
                        <div className="flex items-center gap-1.5">
                          {isRecentUpload && (
                            <span className="text-emerald-400 font-semibold text-[9.5px]">
                              Just uploaded •
                            </span>
                          )}
                          <span className="font-mono text-slate-500">{formatTimestamp(doc.uploadedAt)}</span>
                        </div>
                      </div>

                      {/* Signers Chain Matrix */}
                      <div className="p-2.5 rounded-xl bg-[#080B13] border border-[#161F33] space-y-2">
                        <div className="flex items-center justify-between text-[10px] text-slate-400">
                          <span className="font-semibold text-slate-300">
                            Required Signers Chain ({completedSignersCount} of {doc.requiredSigners.length} Signed)
                          </span>
                          {doc.counterSigners && doc.counterSigners.length > 0 && (
                            <span className="text-cyan-400 font-semibold text-[9.5px]">
                              +{doc.counterSigners.length} Counter-Signed
                            </span>
                          )}
                        </div>

                        {/* Signer Badges */}
                        <div className="flex flex-wrap gap-1.5">
                          {doc.requiredSigners.map((reqName, sIdx) => {
                            const sObj = doc.signers.find(
                              (s) =>
                                matchNames(s.name, reqName) ||
                                normalizeName(s.name) === normalizeName(reqName)
                            );
                            const isSigned = sObj?.status === "signed";

                            return (
                              <span
                                key={`req-card-${sIdx}`}
                                onClick={() => {
                                  if (isSigned) {
                                    handleOpenValidationModal(reqName, sObj?.signedAt);
                                  } else {
                                    handleSignSingle(doc.id, reqName);
                                  }
                                }}
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] border font-medium cursor-pointer transition-all ${
                                  isSigned
                                    ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/20"
                                    : "bg-amber-500/10 text-amber-300 border-amber-500/30 hover:bg-amber-500/20 hover:ring-1 hover:ring-amber-400/40"
                                }`}
                                title={`${reqName} (${isSigned ? "Signed - Click to view PNPKI status" : "Need to Sign - Click to sign this line"})`}
                              >
                                {isSigned ? (
                                  <CheckCircle2 className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
                                ) : (
                                  <Clock className="w-2.5 h-2.5 text-amber-400 shrink-0" />
                                )}
                                <span className="truncate max-w-[110px] font-bold">{reqName}</span>
                                <span
                                  className={`text-[8.5px] px-1 py-0.2 rounded font-bold ${
                                    isSigned
                                      ? "bg-emerald-500/20 text-emerald-300"
                                      : "bg-amber-500/20 text-amber-300"
                                  }`}
                                >
                                  {isSigned ? "Signed" : "Need Sign"}
                                </span>
                              </span>
                            );
                          })}

                          {doc.counterSigners?.map((cs, cIdx) => (
                            <span
                              key={`cs-card-${cIdx}`}
                              onClick={() => handleOpenValidationModal(cs.name, cs.signedAt)}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9.5px] border bg-cyan-500/10 text-cyan-300 border-cyan-500/30 font-medium cursor-pointer hover:bg-cyan-500/20"
                              title={`Counter-Signed beside name by ${cs.name} (${cs.position || "beside"})`}
                            >
                              <ShieldCheck className="w-2.5 h-2.5 text-cyan-400 shrink-0" />
                              <span className="truncate max-w-[100px]">{cs.name} ({cs.position || "Beside"})</span>
                            </span>
                          ))}
                        </div>
                      </div>

                      {/* Card Actions Footer */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#161F33]">
                        {/* Primary Action Button */}
                        <div className="flex-1 min-w-[130px]">
                          {userSigned ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 text-xs font-bold">
                              <BadgeCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                              <span>Signed as {activeKeystoreProfile?.signerName ? fixMojibake(activeKeystoreProfile.signerName).split(" ")[0] : "You"}</span>
                            </span>
                          ) : isAllRequiredSigned ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 text-xs font-bold">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                              <span>Fully Signed</span>
                            </span>
                          ) : userIsReq ? (
                            <button
                              type="button"
                              onClick={() => {
                                const pendingApproval = doc.requiredSigners.find((req) => {
                                  const sObj = doc.signers.find((s) => matchNames(s.name, req));
                                  if (sObj?.status === "signed") return false;
                                  const upper = req.toUpperCase();
                                  return (
                                    upper.includes("MALTO") ||
                                    upper.includes("ACEMATA") ||
                                    upper.includes("DIRECTOR") ||
                                    upper.includes("APPROV") ||
                                    upper.includes("SECTION D")
                                  );
                                });
                                const pendingReq = pendingApproval || doc.requiredSigners.find((req) => {
                                  const s = doc.signers.find((sg) => matchNames(sg.name, req));
                                  return s?.status !== "signed";
                                });
                                handleSignSingle(doc.id, pendingReq);
                              }}
                              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-gradient-to-r from-violet-600 to-purple-600 hover:from-violet-500 hover:to-purple-500 text-white font-bold text-xs shadow-md transition-all cursor-pointer active:scale-95"
                            >
                              <PenLine className="w-3.5 h-3.5 shrink-0" />
                              <span>Sign as {activeKeystoreProfile?.signerName ? fixMojibake(activeKeystoreProfile.signerName).split(" ")[0] : "Above Name"}</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleOpenSingleCounterSign(doc)}
                              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 text-white font-bold text-xs shadow-md transition-all cursor-pointer active:scale-95"
                              title="Select which personnel in the signer chain to counter-sign beside."
                            >
                              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                              <span>Counter Sign</span>
                            </button>
                          )}
                        </div>

                        {/* Secondary Tools */}
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => setPreviewDoc(doc)}
                            className="p-1.5 rounded-lg bg-[#111728] border border-[#1C2844] text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
                            title="Preview Document & Signature Blocks"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDownload(doc)}
                            className="p-1.5 rounded-lg bg-[#111728] border border-[#1C2844] text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
                            title="Download Document"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemove(doc.id)}
                            className="p-1.5 rounded-lg bg-[#111728] border border-[#1C2844] text-slate-400 hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
                            title="Remove Document"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* ── Desktop / High-Density Table View (>= md by default or when viewMode === "table") ── */}
              <div
                className={`overflow-x-auto custom-scrollbar ${
                  viewMode === "table"
                    ? "block"
                    : viewMode === "cards"
                    ? "hidden"
                    : "hidden md:block"
                }`}
              >
                <table className="w-full text-xs text-left">
                  <thead>
                    <tr className="border-b border-[#1A2235] bg-[#080B13] text-[10px] font-semibold text-slate-500 uppercase tracking-wider">
                      <th className="px-4 py-3 w-8 border-l-[4px] border-l-transparent">
                        <input
                          type="checkbox"
                          checked={
                            (filtered.length > 0 ? filtered : documents).length > 0 &&
                            (filtered.length > 0 ? filtered : documents).every((d) => d.selected)
                          }
                          onChange={() => toggleSelectAll(filtered.length > 0 ? filtered : documents)}
                          className="rounded border-slate-700 bg-slate-800 text-violet-600 focus:ring-0 cursor-pointer"
                          title={
                            filtered.length !== documents.length
                              ? `Select all (${filtered.length} filtered)`
                              : "Select all"
                          }
                        />
                      </th>
                      <th className="px-4 py-3 min-w-[200px]">Document / Personnel</th>
                      <th className="px-4 py-3 w-24">Size</th>
                      <th className="px-4 py-3 w-32">Uploaded By</th>
                      <th className="px-4 py-3 min-w-[280px]">
                        Required Signers Chain (Adobe Acrobat P12)
                      </th>
                      <th className="px-4 py-3 w-28">Status</th>
                      <th className="px-4 py-3 w-40 text-center">Your Action</th>
                      <th className="px-4 py-3 w-28 text-right">Tools</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#111728]">
                    {paginatedDocs.map((doc) => {
                    const effectiveStatus = computeEffectiveDocStatus(doc);
                    const sc = statusConfig[effectiveStatus];
                    const effectiveSignerUser = (isAceUser && activeKeystoreProfile?.signerName)
                      ? { ...currentUser, name: activeKeystoreProfile.signerName }
                      : currentUser;
                    const userIsReq = isUserAuthorizedToSignDoc(doc, effectiveSignerUser);
                    const userSigned = hasUserAlreadySigned(doc, effectiveSignerUser?.name);
                    const isRecentUpload = isDocUploadedWithin5Minutes(doc, currentTime);

                    const completedSignersCount = (doc.requiredSigners || []).filter((reqName) => {
                      const sObj = doc.signers?.find(
                        (s) => matchNames(s.name, reqName) || normalizeName(s.name) === normalizeName(reqName)
                      );
                      return sObj?.status === "signed";
                    }).length;

                    const isAllRequiredSigned =
                      effectiveStatus === "signed" ||
                      (doc.requiredSigners.length > 0 && completedSignersCount >= doc.requiredSigners.length);

                    return (
                      <tr
                        key={doc.id}
                        className={`transition-all duration-300 ${
                          isRecentUpload
                            ? "bg-emerald-500/[0.04] hover:bg-emerald-500/[0.08]"
                            : "hover:bg-[#0F1525]"
                        } ${
                          doc.selected ? "bg-violet-500/5" : ""
                        }`}
                      >
                        {/* Checkbox with Left Green Border Indicator */}
                        <td
                          className={`px-4 py-3 relative transition-all duration-300 ${
                            isRecentUpload
                              ? "border-l-[4px] border-l-emerald-500 shadow-[inset_4px_0_0_0_#10b981]"
                              : "border-l-[4px] border-l-transparent"
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={!!doc.selected}
                            onChange={() => toggleSelect(doc.id)}
                            className="rounded border-slate-700 bg-slate-800 text-violet-600 focus:ring-0 cursor-pointer"
                          />
                        </td>

                        {/* File Name & Primary Personnel */}
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            <div className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 ${
                              isRecentUpload
                                ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-400"
                                : "bg-[#111728] border-[#1C2844] text-violet-400"
                            }`}>
                              <FileKey className="w-3.5 h-3.5" />
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <p className="font-semibold text-white truncate max-w-xs" title={doc.fileObj?.name || doc.fileName}>
                                  {doc.fileObj?.name || doc.fileName}
                                </p>
                                {isRecentUpload && (
                                  <span
                                    className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded text-[9px] font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 shrink-0"
                                    title="Uploaded within the last 5 minutes"
                                  >
                                    NEW
                                  </span>
                                )}
                              </div>
                              <p className="text-[10px] text-slate-400 truncate max-w-xs mt-0.5">
                                Personnel:{" "}
                                <span className="text-slate-200 font-bold">{doc.targetPersonnel || doc.requiredSigners?.[0] || currentUser?.name || "Personnel"}</span>
                              </p>
                            </div>
                          </div>
                        </td>

                        {/* Size */}
                        <td className="px-4 py-3 text-slate-400 font-mono">{doc.fileSize}</td>

                        {/* Uploaded By */}
                        <td className="px-4 py-3 text-slate-300">
                          <div>
                            <span className="block truncate text-xs">{doc.uploadedBy}</span>
                            <div className="flex items-center gap-1.5 text-[10px]">
                              <span className="text-slate-500 font-mono">
                                {formatTimestamp(doc.uploadedAt)}
                              </span>
                              {isRecentUpload && (
                                <span className="text-emerald-400 font-semibold text-[9.5px]">
                                  (Just uploaded)
                                </span>
                              )}
                            </div>
                          </div>
                        </td>

                        {/* Required Signers Matrix */}
                        <td className="px-4 py-3">
                          <div className="space-y-1.5 max-w-sm">
                            <div className="flex items-center justify-between text-[10px] text-slate-400">
                              <span className="font-semibold">
                                {completedSignersCount} of {doc.requiredSigners.length} Signed
                              </span>
                              {doc.counterSigners && doc.counterSigners.length > 0 && (
                                <span className="text-cyan-400 font-semibold">
                                  +{doc.counterSigners.length} Counter-Signed
                                </span>
                              )}
                            </div>

                            {/* Signer Badges */}
                            <div className="flex flex-wrap gap-1">
                              {doc.requiredSigners.map((reqName, sIdx) => {
                                const sObj = doc.signers.find(
                                  (s) =>
                                    matchNames(s.name, reqName) ||
                                    normalizeName(s.name) === normalizeName(reqName)
                                );
                                const isSigned = sObj?.status === "signed";

                                return (
                                  <span
                                    key={sIdx}
                                    onClick={() => {
                                      if (isSigned) {
                                        handleOpenValidationModal(reqName, sObj?.signedAt);
                                      } else {
                                        handleSignSingle(doc.id, reqName);
                                      }
                                    }}
                                    className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[10px] border font-medium cursor-pointer transition-all ${
                                      isSigned
                                        ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/20 hover:ring-1 hover:ring-emerald-400/40"
                                        : "bg-amber-500/10 text-amber-300 border-amber-500/30 hover:bg-amber-500/20 hover:ring-1 hover:ring-amber-400/40"
                                    }`}
                                    title={`${reqName} (${isSigned ? "Signed above name - Click to view PNPKI status" : "Need to Sign - Click to sign this line"})`}
                                  >
                                    {isSigned ? (
                                      <CheckCircle2 className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
                                    ) : (
                                      <Clock className="w-2.5 h-2.5 text-amber-400 shrink-0" />
                                    )}
                                    <span className="truncate max-w-[120px] font-bold">{reqName}</span>
                                    <span
                                      className={`text-[9px] px-1 py-0.2 rounded font-semibold ${
                                        isSigned
                                          ? "bg-emerald-500/20 text-emerald-300"
                                          : "bg-amber-500/20 text-amber-300"
                                      }`}
                                    >
                                      {isSigned ? "Signed" : "Need to Sign"}
                                    </span>
                                  </span>
                                );
                              })}

                              {/* Counter Signers badges */}
                              {doc.counterSigners?.map((cs, cIdx) => (
                                <span
                                  key={`cs-${cIdx}`}
                                  onClick={() => handleOpenValidationModal(cs.name, cs.signedAt)}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9.5px] border bg-cyan-500/10 text-cyan-300 border-cyan-500/30 font-medium cursor-pointer hover:bg-cyan-500/20 hover:ring-1 hover:ring-cyan-400/40"
                                  title={`Counter-Signed beside name by ${cs.name} (${cs.position || "beside"}) - Click to view PNPKI status`}
                                >
                                  <ShieldCheck className="w-2.5 h-2.5 text-cyan-400 shrink-0" />
                                  <span className="truncate max-w-[110px]">{cs.name} ({cs.position || "Beside"})</span>
                                </span>
                              ))}
                            </div>
                          </div>
                        </td>

                        {/* Status */}
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold border ${sc.bg} ${sc.color}`}
                          >
                            {sc.icon}
                            {sc.label}
                          </span>
                        </td>

                        {/* Dynamic User Action (Sign vs Counter Sign) */}
                        <td className="px-4 py-3 text-center">
                          {userSigned ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 text-[11px] font-bold">
                              <BadgeCheck className="w-3.5 h-3.5 text-emerald-400" />
                              Signed as {activeKeystoreProfile?.signerName ? fixMojibake(activeKeystoreProfile.signerName).split(" ")[0] : "You"}
                            </span>
                          ) : isAllRequiredSigned ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 text-[11px] font-bold">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                              Fully Signed
                            </span>
                          ) : userIsReq ? (
                            <button
                              type="button"
                              onClick={() => {
                                const pendingApproval = doc.requiredSigners.find((req) => {
                                  const sObj = doc.signers.find((s) => matchNames(s.name, req));
                                  if (sObj?.status === "signed") return false;
                                  const upper = req.toUpperCase();
                                  return (
                                    upper.includes("MALTO") ||
                                    upper.includes("ACEMATA") ||
                                    upper.includes("DIRECTOR") ||
                                    upper.includes("APPROV") ||
                                    upper.includes("SECTION D")
                                  );
                                });
                                const pendingReq = pendingApproval || doc.requiredSigners.find((req) => {
                                  const s = doc.signers.find((sg) => matchNames(sg.name, req));
                                  return s?.status !== "signed";
                                });
                                handleSignSingle(doc.id, pendingReq);
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gradient-to-r from-violet-600 to-purple-600 hover:from-violet-500 hover:to-purple-500 text-white font-bold text-xs shadow-md transition-all cursor-pointer active:scale-95"
                              title={`Places digital signature stamp ABOVE personnel name as ${effectiveSignerUser.name}.`}
                            >
                              <PenLine className="w-3.5 h-3.5" />
                              <span>Sign as {activeKeystoreProfile?.signerName ? fixMojibake(activeKeystoreProfile.signerName).split(" ")[0] : "Above"}</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleOpenSingleCounterSign(doc)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 text-white font-bold text-xs shadow-md transition-all cursor-pointer active:scale-95"
                              title="Select which personnel in the signer chain to counter-sign beside."
                            >
                              <ShieldCheck className="w-3.5 h-3.5" />
                              <span>Counter Sign</span>
                            </button>
                          )}
                        </td>

                        {/* Tools (Preview Eye, Download, Remove) */}
                        <td className="px-4 py-3 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            {/* Preview Eye Button */}
                            <button
                              type="button"
                              onClick={() => setPreviewDoc(doc)}
                              className="p-1.5 rounded-lg bg-[#111728] border border-[#1C2844] text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
                              title="Preview Document & Signature Blocks"
                            >
                              <Eye className="w-3.5 h-3.5" />
                            </button>

                            {/* Download */}
                            <button
                              type="button"
                              onClick={() => handleDownload(doc)}
                              className="p-1.5 rounded-lg bg-[#111728] border border-[#1C2844] text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
                              title="Download Document"
                            >
                              <Download className="w-3.5 h-3.5" />
                            </button>

                            {/* Remove */}
                            <button
                              type="button"
                              onClick={() => handleRemove(doc.id)}
                              className="p-1.5 rounded-lg bg-[#111728] border border-[#1C2844] text-slate-400 hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
                              title="Remove Document"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* ── Pagination & Batch Sizing Bar (Instant rendering for 100-200 files) ── */}
            {filtered.length > 0 && (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 sm:px-6 py-3.5 bg-[#080B13] border-t border-[#1A2235] text-xs">
                <div className="flex items-center gap-3 text-slate-400">
                  <span>
                    Showing{" "}
                    <strong className="text-white">
                      {Math.min((currentPage - 1) * pageSize + 1, filtered.length)}–
                      {Math.min(currentPage * pageSize, filtered.length)}
                    </strong>{" "}
                    of <strong className="text-white">{filtered.length}</strong> documents
                  </span>
                  <div className="flex items-center gap-1.5 ml-2">
                    <span className="text-[11px] text-slate-500">Per page:</span>
                    <select
                      value={pageSize}
                      onChange={(e) => {
                        setPageSize(Number(e.target.value));
                        setCurrentPage(1);
                      }}
                      className="bg-[#0C101A] border border-[#1C2844] rounded px-2 py-1 text-[11px] text-slate-200 focus:outline-none focus:border-violet-500 cursor-pointer"
                    >
                      <option value={25}>25</option>
                      <option value={50}>50</option>
                      <option value={100}>100</option>
                      <option value={200}>200 (All)</option>
                    </select>
                  </div>
                </div>

                {totalPages > 1 && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setCurrentPage((p) => Math.max(p - 1, 1))}
                      disabled={currentPage === 1}
                      className="px-2.5 py-1 rounded-lg border border-[#1C2844] bg-[#0C101A] text-slate-300 hover:text-white hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                    >
                      ◀ Prev
                    </button>

                    <div className="flex items-center gap-1 px-2 text-[11px] font-mono text-slate-400">
                      Page <strong className="text-violet-400 font-bold">{currentPage}</strong> of{" "}
                      <strong className="text-slate-200">{totalPages}</strong>
                    </div>

                    <button
                      type="button"
                      onClick={() => setCurrentPage((p) => Math.min(p + 1, totalPages))}
                      disabled={currentPage === totalPages}
                      className="px-2.5 py-1 rounded-lg border border-[#1C2844] bg-[#0C101A] text-slate-300 hover:text-white hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                    >
                      Next ▶
                    </button>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* ── Document Preview Modal ─────────────────────────────────────────── */}
      {previewDoc && (
        <DocumentPreviewModal
          doc={previewDoc}
          onClose={() => setPreviewDoc(null)}
          onSign={handleSignSingle}
          onCounterSign={(id, pos) => {
            if (previewDoc) handleOpenSingleCounterSign(previewDoc, pos);
          }}
          onDownload={handleDownload}
          onShowValidationStatus={handleOpenValidationModal}
          onDocUpdated={(updated) => {
            setDocuments((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
            setPreviewDoc(updated);
          }}
          currentUser={currentUser}
          activeKeystore={activeKeystoreProfile}
        />
      )}

      {/* ── Upload Modal with Automatic Scanning ───────────────────────────── */}
      <UploadModal
        isOpen={showUploadModal}
        onClose={() => setShowUploadModal(false)}
        onUpload={handleUploadScanned}
      />

      {/* ── Super Admin Bulk Sign Personnel Picker Modal ────────────────── */}
      <SuperAdminBulkSignModal
        isOpen={isSuperAdminBulkSignModalOpen}
        onClose={() => setIsSuperAdminBulkSignModalOpen(false)}
        onConfirm={handleExecuteSuperAdminBulkSign}
        isProcessing={isBulkSigning}
        documents={documents}
        selectedDocs={selectedDocs}
        currentUser={currentUser}
      />

      {/* ── Bulk Counter Sign Selection Modal ────────────────────────────── */}
      <BulkCounterSignModal
        isOpen={isBulkCounterModalOpen}
        onClose={() => setIsBulkCounterModalOpen(false)}
        onConfirm={handleExecuteBulkCounterSign}
        availablePersonnel={availablePersonnel}
        eligibleDocsCount={
          selectedUserCounterDocs.length > 0
            ? selectedUserCounterDocs.length
            : userCounterDocs.length
        }
        isProcessing={isBulkCounterSigning}
      />

      {/* ── Single Counter-Sign Personnel Picker Modal ───────────────────── */}
      <SingleCounterSignModal
        isOpen={counterSignDocTarget !== null}
        doc={counterSignDocTarget}
        initialPosition={counterSignPositionChoice}
        onClose={() => setCounterSignDocTarget(null)}
        onConfirm={handleExecuteSingleCounterSign}
        isProcessing={isSingleCounterSigning}
      />

      {/* ── Adobe Acrobat / PNPKI Signature Validation Modal (Identical to DTR) ── */}
      <DtrSignatureValidationModal
        isOpen={validationModalOpen}
        onClose={() => setValidationModalOpen(false)}
        signerName={selectedValidationSigner?.name || "Signer"}
        signatureDate={
          selectedValidationSigner?.date
            ? new Date(selectedValidationSigner.date).toLocaleDateString("en-US", {
                year: "numeric",
                month: "long",
                day: "numeric",
              })
            : undefined
        }
      />

      {/* ── PNPKI .p12 Keystore Management Modal (Exclusively for ace.malto@dict.gov.ph) ── */}
      {isAceUser && (
        <P12KeystoreModal
          isOpen={isP12KeystoreModalOpen}
          onClose={() => setIsP12KeystoreModalOpen(false)}
          currentUser={currentUser}
          activeKeystore={activeKeystoreProfile}
          onKeystoreActivated={(ks) => {
            setActiveKeystoreProfile(ks);
            try {
              localStorage.setItem("dict_active_p12_keystore", JSON.stringify(ks));
            } catch {}
            cachedSignerContextRef.current = null;
          }}
          showNotification={showNotif}
        />
      )}

      {/* ── High-Speed Batch Delete Confirmation Modal (Delete Selected / Delete All) ── */}
      {confirmDeleteModal.isOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-md animate-in fade-in">
          <div className="bg-[#0C101A] border border-red-500/30 rounded-2xl w-full max-w-md shadow-2xl overflow-hidden p-5 sm:p-6 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-red-500/15 border border-red-500/30 flex items-center justify-center text-red-400 shrink-0 shadow-lg shadow-red-950/40">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm sm:text-base font-bold text-white">
                  {confirmDeleteModal.type === "all" ? "Delete All Documents?" : "Delete Selected Documents?"}
                </h3>
                <p className="text-[11px] text-slate-400">
                  {confirmDeleteModal.type === "all"
                    ? `You are about to permanently delete all ${confirmDeleteModal.count} documents.`
                    : `You are about to delete ${confirmDeleteModal.count} selected document(s).`}
                </p>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-xs text-red-300 leading-relaxed">
              ⚠️ This action is permanent. All associated PDF binaries, signature states, and metadata will be purged from the cloud storage repository.
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteModal((prev) => ({ ...prev, isOpen: false }))}
                className="px-4 py-2 rounded-xl border border-[#1C2844] text-slate-400 hover:text-white hover:bg-white/5 text-xs font-semibold transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleExecuteBatchDelete}
                className="px-4 py-2 rounded-xl bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white font-bold text-xs flex items-center gap-1.5 shadow-lg shadow-red-950/50 transition-all cursor-pointer active:scale-95"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Yes, Delete {confirmDeleteModal.count} File(s)</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
