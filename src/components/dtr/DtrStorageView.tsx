import React, { useState, useEffect } from "react";
import {
  FileText,
  Search,
  Filter,
  Eye,
  Download,
  Plus,
  Trash2,
  CheckCircle2,
  Clock,
  Building,
  User,
  Calendar,
  Layers,
  FileSpreadsheet,
  Printer,
  ChevronRight,
  ShieldCheck,
  Check,
  X,
  FileSignature,
  Loader2,
  AlertCircle,
  AlertTriangle,
  Upload,
  Timer,
  Clock3,
  CalendarClock,
  Lock,
  MapPin
} from "lucide-react";
import {
  DtrModuleCategory,
  ProvincialTab,
  DtrStorageItem,
  getDtrStorage,
  saveDtrStorage,
  deleteDtrRecord,
  updateDtrRecord,
  updateDtrRecordAsync,
  syncDtrStorageWithBackend,
  getCachedPdfDataUrl,
  setCachedPdfDataUrl
} from "@/data/dtrStorage";
import { DtrPdfModal } from "./DtrPdfModal";
import { DtrUploadModal } from "./DtrUploadModal";
import { exportDtrToExcel, calculateDtrMetrics } from "@/utils/dtrUtils";
import { getSignedDtrVectorPdfBytes, downloadDtrVectorPdf, signUploadedArPdfBytes, matchNames } from "@/utils/dtrVectorPdf";
import { dtrGeneratorApi, dtrStorageApi, DtrGeneratorSignatureRecord, dtrScheduleSettingsApi, DtrWorkScheduleSetting, administrationApi } from "@/services/api";
import { fetchR2PdfBytes, getR2StorageStatus, resolveImageToDataUrl, R2StorageClientError, uploadBlobToR2 } from "@/services/r2Client";
import { getCurrentUser, AUTH_EVENT } from "@/services/authStore";
import { UserRecord, normalizeUserAssignment } from "@/data/userStore";
import { subscribeToDtrRealtime, broadcastLocalDtrEvent } from "@/services/dtrRealtime";

interface DtrStorageViewProps {
  module: DtrModuleCategory;
  province?: ProvincialTab;
  title: string;
  description: string;
}

export function DtrStorageView({
  module,
  province,
  title,
  description
}: DtrStorageViewProps) {
  const [records, setRecords] = useState<DtrStorageItem[]>([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [selectedRecordForPdf, setSelectedRecordForPdf] = useState<DtrStorageItem | null>(null);
  const [isPdfModalOpen, setIsPdfModalOpen] = useState(false);
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);
  const [uploadDocType, setUploadDocType] = useState<"DTR" | "AR">("AR");
  const [currentUser, setCurrentUser] = useState<UserRecord | null>(() => getCurrentUser());
  const [personnelList, setPersonnelList] = useState<UserRecord[]>([]);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [notification, setNotification] = useState<string | null>(null);

  // User signing credentials state
  const [userSigProfile, setUserSigProfile] = useState<DtrGeneratorSignatureRecord | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(false);

  // Selected records for bulk signing
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [isBulkSigning, setIsBulkSigning] = useState(false);
  const [bulkSignProgress, setBulkSignProgress] = useState<{ current: number; total: number } | null>(null);

  // Active work schedule setting (Mon-Fri 8hrs vs 4-day 10hrs vs custom)
  const [scheduleSetting, setScheduleSetting] = useState<DtrWorkScheduleSetting | null>(null);

  useEffect(() => {
    dtrScheduleSettingsApi.getSettings().then(setScheduleSetting).catch(() => {});
    const handleScheduleChange = (e: any) => {
      if (e?.detail) setScheduleSetting(e.detail);
      else dtrScheduleSettingsApi.getSettings().then(setScheduleSetting).catch(() => {});
    };
    window.addEventListener("dict_dtr_schedule_settings_updated", handleScheduleChange);
    return () => window.removeEventListener("dict_dtr_schedule_settings_updated", handleScheduleChange);
  }, []);

  const loadPersonnelList = async () => {
    try {
      const list = await administrationApi.getAdministrators();
      if (Array.isArray(list) && list.length > 0) {
        setPersonnelList(list.map((u: any) => normalizeUserAssignment(u)));
      }
    } catch (e) {
      console.warn("Could not load personnel list for DTR signing authority:", e);
    }
  };

  const showNotification = (msg: string) => {
    setNotification(msg);
    setTimeout(() => setNotification(null), 4000);
  };

  const loadData = () => {
    const all = getDtrStorage();
    setRecords(all);
  };

  // Load active user's PNPKI and DigiSigned profile
  const loadUserSigningProfile = async (user: UserRecord | null) => {
    if (!user) {
      setUserSigProfile(null);
      return;
    }
    setLoadingProfile(true);
    try {
      let match: DtrGeneratorSignatureRecord | null = null;
      if (user.id) {
        const list = await dtrGeneratorApi.getRecords({ user_Id: String(user.id) });
        if (Array.isArray(list) && list.length > 0) {
          match = list.find((p) => p.user_Id === String(user.id) || p.id === `dtr-sig-${user.id}`) || list[0];
        }
      }
      if (!match && user.name) {
        const list = await dtrGeneratorApi.getRecords({ Name: user.name });
        if (Array.isArray(list) && list.length > 0) {
          match = list.find((p) => p.Name.toLowerCase() === user.name.toLowerCase()) || list[0];
        }
      }
      if (!match) {
        const all = await dtrGeneratorApi.getRecords();
        if (Array.isArray(all) && all.length > 0) {
          match =
            all.find(
              (p) =>
                p.user_Id === String(user.id) ||
                (p.Name && user.name && p.Name.toLowerCase() === user.name.toLowerCase()) ||
                (p.Name && user.name && (p.Name.toLowerCase().includes(user.name.toLowerCase()) || user.name.toLowerCase().includes(p.Name.toLowerCase())))
            ) || null;
        }
      }
      setUserSigProfile(match);
    } catch (e) {
      console.warn("Could not load user signing profile:", e);
    } finally {
      setLoadingProfile(false);
    }
  };

  useEffect(() => {
    loadData();
    loadPersonnelList();
    loadUserSigningProfile(currentUser);
    syncDtrStorageWithBackend().then((synced) => {
      if (Array.isArray(synced)) setRecords(synced);
    }).catch(() => {});

    const handleAuthChange = () => {
      const u = getCurrentUser();
      setCurrentUser(u);
      loadUserSigningProfile(u);
      loadPersonnelList();
    };

    const handleStorageUpdate = () => {
      loadData();
    };

    // Realtime Event Subscription (SSE & BroadcastChannel for instant cross-tab / cross-browser sync)
    const unsubscribeRealtime = subscribeToDtrRealtime((event) => {
      if (event.type === "INSERT" && event.record) {
        setRecords((prev) => [event.record, ...prev.filter((r) => r.id !== event.record.id)]);
      } else if (event.type === "UPDATE" && event.record) {
        setRecords((prev) =>
          prev.map((r) => (r.id === event.record.id ? { ...r, ...event.record } : r))
        );
      } else if (event.type === "DELETE" && event.id) {
        setRecords((prev) => prev.filter((r) => r.id !== event.id));
        setSelectedIds((prev) => prev.filter((id) => id !== event.id));
      }
    });

    // Secondary background sync polling every 3s as fallback
    const pollInterval = setInterval(() => {
      syncDtrStorageWithBackend().then((synced) => {
        if (Array.isArray(synced)) {
          setRecords(synced);
        }
      }).catch(() => {});
    }, 3000);

    const handleFocus = () => {
      loadData();
      loadPersonnelList();
      syncDtrStorageWithBackend().then((synced) => {
        if (Array.isArray(synced)) setRecords(synced);
      }).catch(() => {});
    };

    window.addEventListener("dict_dtr_storage_updated", handleStorageUpdate);
    window.addEventListener(AUTH_EVENT, handleAuthChange);
    window.addEventListener("dict_users_updated", handleAuthChange);
    window.addEventListener("storage", handleStorageUpdate);
    window.addEventListener("focus", handleFocus);

    return () => {
      unsubscribeRealtime();
      clearInterval(pollInterval);
      window.removeEventListener("dict_dtr_storage_updated", handleStorageUpdate);
      window.removeEventListener(AUTH_EVENT, handleAuthChange);
      window.removeEventListener("dict_users_updated", handleAuthChange);
      window.removeEventListener("storage", handleStorageUpdate);
      window.removeEventListener("focus", handleFocus);
    };
  }, [module, province]);

  // Filter records specifically for this module and province
  const scopedRecords = React.useMemo(() => {
    return records.filter((r) => {
      if (r.module?.toUpperCase() !== module?.toUpperCase()) return false;
      if (module === "PROVINCIAL" && province) {
        const p1 = (r.province || "").toLowerCase().trim();
        const p2 = province.toLowerCase().trim();
        if (p2.includes("regional") || p2 === "ro") {
          return p1.includes("regional") || p1 === "ro" || p1.includes("office");
        }
        return p1 === p2 || p1.includes(p2) || p2.includes(p1);
      }
      return true;
    });
  }, [records, module, province]);

  // Resolve the active user's latest record (merged with Turso DB personnelList & normalized)
  const resolvedCurrentUser = React.useMemo(() => {
    if (!currentUser) return null;
    const dbMatch = personnelList.find(
      (u) =>
        (currentUser.id && String(u.id) === String(currentUser.id)) ||
        (currentUser.email && u.email && u.email.toLowerCase() === currentUser.email.toLowerCase()) ||
        (currentUser.name && u.name && matchNames(u.name, currentUser.name))
    );
    const merged: UserRecord = dbMatch
      ? {
          ...currentUser,
          ...dbMatch,
          role: dbMatch.role || currentUser.role,
          focalProvince: dbMatch.focalProvince || currentUser.focalProvince,
        }
      : currentUser;
    return normalizeUserAssignment(merged);
  }, [currentUser, personnelList]);

  // Helper to check if a user is assigned to a specific province/module
  const isUserAssignedToScope = React.useCallback(
    (user: UserRecord | null, targetModule: DtrModuleCategory, targetProvince?: ProvincialTab): boolean => {
      if (!user || user.status === "inactive") return false;
      const normUser = normalizeUserAssignment(user);
      const role = (normUser.role || "").trim().toLowerCase();
      const position = ((normUser as any).position || "").trim().toLowerCase();
      const designation = ((normUser as any).designation || "").trim().toLowerCase();
      const name = (normUser.name || "").trim().toLowerCase();
      const email = (normUser.email || "").trim().toLowerCase();
      const rawScope = (normUser.focalProvince || "").trim();
      const userScope = rawScope.toLowerCase();

      // 1. Provincial Officer - PO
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
        designation.includes("(po)") ||
        name.includes("rene jane") ||
        name.includes("buena") ||
        (name.includes("antonio") && name.includes("reyes")) ||
        (name.includes("maria elena") && name.includes("santos")) ||
        (name.includes("carlo") && name.includes("romero")) ||
        (name.includes("ramon") && name.includes("fernandez")) ||
        (name.includes("cynthia") && name.includes("morales"));

      // 2. TOD - Technical Operations Division
      const isTodRole =
        role.includes("technical operations") ||
        role.includes("tod") ||
        position.includes("technical operations") ||
        position.includes("tod");

      // 3. ARD or RD (Assistant Regional Director or Regional Director)
      const isRdOrArdRole =
        role.includes("regional director") ||
        role.includes("asst. regional director") ||
        role.includes("assistant regional director") ||
        role.includes("ard") ||
        position.includes("regional director") ||
        position.includes("assistant regional director") ||
        position.includes("ard");

      // 4. Super Admin
      const isSuperAdmin =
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
        (normUser as any).isSuperAdmin === true ||
        email.startsWith("admin@") ||
        name === "super admin" ||
        name === "super administrator" ||
        name === "admin" ||
        name === "administrator";

      // 1. PROVINCIAL MODULE (Strictly Provincial Officer - PO only; Regional Off is RD/ARD/Admin)
      if (targetModule === "PROVINCIAL") {
        const tabProv = (targetProvince || "Regional Off").trim().toLowerCase();

        if (tabProv === "regional off" || tabProv.includes("regional")) {
          return isSuperAdmin || isRdOrArdRole;
        }

        if (!isPoRole) return false;

        if (userScope && userScope !== "tod" && userScope !== "hrm" && !userScope.includes("regional")) {
          if (userScope === tabProv || userScope.includes(tabProv) || tabProv.includes(userScope)) {
            return true;
          }
        }

        // Direct PO known province fallbacks
        if (tabProv === "albay" && (name.includes("rene jane") || name.includes("buena") || email.includes("renejane.buena"))) {
          return true;
        }
        if (tabProv === "camarines sur" && (name.includes("antonio") && name.includes("reyes") || email.includes("antonio.reyes"))) {
          return true;
        }
        if (tabProv === "camarines norte" && (name.includes("maria elena") && name.includes("santos") || email.includes("maria.santos"))) {
          return true;
        }
        if (tabProv === "catanduanes" && (name.includes("carlo") && name.includes("romero") || email.includes("carlo.romero"))) {
          return true;
        }
        if (tabProv === "masbate" && (name.includes("ramon") && name.includes("fernandez") || email.includes("ramon.fernandez"))) {
          return true;
        }
        if (tabProv === "sorsogon" && (name.includes("cynthia") && name.includes("morales") || email.includes("cynthia.morales"))) {
          return true;
        }

        return false;
      }

      // Super Admin, RD, and ARD have regional authority across central archives
      if (isSuperAdmin || isRdOrArdRole) {
        return true;
      }

      const focalProj = (normUser.focalProject || "").trim().toLowerCase();

      // 2. TOD MODULE (Strictly Technical Operations Division only)
      if (targetModule === "TOD") {
        if (!isTodRole) return false;
        if (userScope === "tod" || focalProj === "tod") return true;
        return userScope === "tod";
      }

      // 3. HRM MODULE
      if (targetModule === "HRM") {
        const isHrmRole =
          role.includes("hrm") ||
          role.includes("human resource");
        if (!isHrmRole) return false;
        if (userScope === "hrm" || focalProj === "hrm") return true;
        return userScope === "hrm";
      }

      return false;
    },
    []
  );

  // Resolve who is the assigned Officer for this specific tab
  const assignedSignerInfo = React.useMemo(() => {
    const matchingPersonnel = personnelList.filter((u) => isUserAssignedToScope(u, module, province));
    if (matchingPersonnel.length > 0) {
      const names = matchingPersonnel.map((u) => u.name).join(" / ");
      const primary = matchingPersonnel[0];
      return {
        names,
        primaryName: primary.name,
        primaryTitle:
          module === "PROVINCIAL" && province && province !== "Regional Off"
            ? `Provincial Officer - ${province}`
            : primary.role || "Verifying Officer",
      };
    }

    // Fallback defaults based on module & province
    if (module === "PROVINCIAL") {
      if (province === "Albay") {
        return {
          names: "Rene Jane R. Buena",
          primaryName: "RENE JANE R. BUENA",
          primaryTitle: "Provincial Officer - Albay",
        };
      }
      if (province === "Camarines Sur") {
        return {
          names: "Engr. Antonio Reyes",
          primaryName: "ENGR. ANTONIO REYES",
          primaryTitle: "Provincial Officer - Camarines Sur",
        };
      }
      if (province === "Camarines Norte") {
        return {
          names: "Maria Elena D. Santos",
          primaryName: "MARIA ELENA D. SANTOS",
          primaryTitle: "Provincial Officer - Camarines Norte",
        };
      }
      if (province === "Catanduanes") {
        return {
          names: "Engr. Carlo V. Romero",
          primaryName: "ENGR. CARLO V. ROMERO",
          primaryTitle: "Provincial Officer - Catanduanes",
        };
      }
      if (province === "Masbate") {
        return {
          names: "Ramon T. Fernandez",
          primaryName: "RAMON T. FERNANDEZ",
          primaryTitle: "Provincial Officer - Masbate",
        };
      }
      if (province === "Sorsogon") {
        return {
          names: "Cynthia P. Morales",
          primaryName: "CYNTHIA P. MORALES",
          primaryTitle: "Provincial Officer - Sorsogon",
        };
      }
      if (province === "Regional Off") {
        return {
          names: "Annabel C. Odoño-Calimpong / Christian Roy N. Melad",
          primaryName: "ANNABEL C. ODOÑO-CALIMPONG",
          primaryTitle: "Regional Director",
        };
      }
      const provStr = (province as string) || "";
      return {
        names: `Provincial Officer (${provStr})`,
        primaryName: `PROVINCIAL OFFICER - ${provStr.toUpperCase()}`,
        primaryTitle: `Provincial Officer - ${provStr}`,
      };
    }

    if (module === "TOD") {
      return {
        names: "Norly A. Tabo",
        primaryName: "NORLY A. TABO",
        primaryTitle: "OIC Chief - Technical Operations Division",
      };
    }

    return {
      names: "HRM Verifying Officer",
      primaryName: "HRM VERIFYING OFFICER",
      primaryTitle: "Human Resource Management Officer",
    };
  }, [personnelList, module, province, isUserAssignedToScope]);

  // Determine if the current user has authority to use Bulk Signing in THIS specific tab
  // Bulk signing in CS Form 48 is authorized for:
  // 1. SuperAdmin (universal authority across all provincial archives & Regional Off)
  // 2. Provincial Officers ("Provincial Officer - PO") for their respective designated Provincial Office scope.
  const canBulkSign = React.useMemo(() => {
    if (!resolvedCurrentUser) return false;
    if (resolvedCurrentUser.status === "inactive") return false;

    const role = (resolvedCurrentUser.role || "").trim().toLowerCase();
    const position = ((resolvedCurrentUser as any).position || "").trim().toLowerCase();
    const designation = ((resolvedCurrentUser as any).designation || "").trim().toLowerCase();
    const name = (resolvedCurrentUser.name || "").trim().toLowerCase();
    const email = (resolvedCurrentUser.email || "").trim().toLowerCase();
    const rawScope = (resolvedCurrentUser.focalProvince || "").trim();
    const userScope = rawScope.toLowerCase();

    // 1. SuperAdmin check (universal authority across provincial archives and storage modules)
    const isSuperAdmin =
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
      (resolvedCurrentUser as any).isSuperAdmin === true ||
      email.startsWith("admin@") ||
      name === "super admin" ||
      name === "super administrator" ||
      name === "admin" ||
      name === "administrator";

    // SuperAdmin has universal bulk-signing authority across provincial archives
    if (isSuperAdmin) {
      return true;
    }

    // 2. Non-SuperAdmin: Bulk signing in CS Form 48 is strictly restricted to Provincial Offices module
    if (module !== "PROVINCIAL") {
      return false;
    }

    // Regional Off is Regional Director scope, not a Provincial Officer queue
    const tabProv = (province || "").trim().toLowerCase();
    if (!tabProv || tabProv === "regional off" || tabProv.includes("regional")) {
      return false;
    }

    // 3. Strictly check if user is a Provincial Officer (PO)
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

    // Known / explicit Provincial Officers by name
    const isPoByName =
      name.includes("rene jane") ||
      name.includes("buena") ||
      (name.includes("antonio") && name.includes("reyes")) ||
      (name.includes("maria elena") && name.includes("santos")) ||
      (name.includes("carlo") && name.includes("romero")) ||
      (name.includes("ramon") && name.includes("fernandez")) ||
      (name.includes("cynthia") && name.includes("morales"));

    // Provincial head / lead designation with provincial scope (never generic engineers or staff)
    const isProvincialHead =
      (role.includes("provincial") || designation.includes("provincial") || position.includes("provincial")) &&
      (role.includes("head") || role.includes("lead") || role.includes("officer") || role.includes("director"));

    const isPo = isPoRole || isPoByName || isProvincialHead;

    // Strictly enforce: Non-authorized roles CANNOT perform bulk signing in CS Form 48
    if (!isPo) {
      return false;
    }

    // 4. Check provincial scope alignment:
    // A PO can ONLY bulk sign in their designated provincial office!
    if (userScope && (userScope === tabProv || userScope.includes(tabProv) || tabProv.includes(userScope))) {
      return true;
    }

    // Check if PO name matches assigned officer for this provincial tab
    if (
      assignedSignerInfo.primaryName &&
      (matchNames(resolvedCurrentUser.name, assignedSignerInfo.primaryName) ||
        matchNames(resolvedCurrentUser.name, assignedSignerInfo.names))
    ) {
      return true;
    }

    // Specific PO known province fallbacks if focalProvince was omitted
    if (tabProv === "albay" && (name.includes("rene jane") || name.includes("buena") || email.includes("renejane.buena"))) {
      return true;
    }
    if (tabProv === "camarines sur" && (name.includes("antonio") && name.includes("reyes") || email.includes("antonio.reyes"))) {
      return true;
    }
    if (tabProv === "camarines norte" && (name.includes("maria elena") && name.includes("santos") || email.includes("maria.santos"))) {
      return true;
    }
    if (tabProv === "catanduanes" && (name.includes("carlo") && name.includes("romero") || email.includes("carlo.romero"))) {
      return true;
    }
    if (tabProv === "masbate" && (name.includes("ramon") && name.includes("fernandez") || email.includes("ramon.fernandez"))) {
      return true;
    }
    if (tabProv === "sorsogon" && (name.includes("cynthia") && name.includes("morales") || email.includes("cynthia.morales"))) {
      return true;
    }

    return false;
  }, [resolvedCurrentUser, module, province, assignedSignerInfo]);

  // Check user's signing assets requirements - strictly based on user's actual uploaded profile assets
  const hasP12Cert = Boolean(userSigProfile?.hasP12 || userSigProfile?.p12 || userSigProfile?.p12R2Key);
  const hasDigiSignedImg = Boolean(
    userSigProfile?.hasImageDigiSigned ||
      userSigProfile?.signatureUrl ||
      userSigProfile?.signatureR2Key ||
      userSigProfile?.image_digiSigned
  );
  const isSigningAssetsReady = hasP12Cert && hasDigiSignedImg;

  // Compute disabled tooltip explanation
  const signingAssetsTooltip = React.useMemo(() => {
    if (!hasP12Cert && !hasDigiSignedImg) {
      return "You haven't uploaded your PNPKI .p12 certificate and DigiSigned image.";
    }
    if (!hasP12Cert) {
      return "You haven't uploaded your PNPKI .p12 certificate.";
    }
    if (!hasDigiSignedImg) {
      return "You haven't uploaded your DigiSigned image.";
    }
    return "";
  }, [hasP12Cert, hasDigiSignedImg]);

  // Helper to extract timestamp for descending sorting (newest upload first)
  const getRecordTimestamp = (r: DtrStorageItem): number => {
    if (r.createdAt && typeof r.createdAt === "number" && !isNaN(r.createdAt)) {
      return r.createdAt;
    }
    if (r.submittedDate) {
      const parsed = Date.parse(r.submittedDate);
      if (!isNaN(parsed)) return parsed;
    }
    // Attempt extraction from ID if it contains a timestamp snippet
    const idParts = (r.id || "").split("-");
    for (const part of idParts) {
      const num = Number(part);
      if (!isNaN(num) && num > 100000) {
        return num;
      }
    }
    return 0;
  };

  // Helper to evaluate and compute attendance & compliance metrics for each record
  const evaluateRecordMetrics = (r: DtrStorageItem) => {
    let lateMins = typeof r.lateMinutes === "number" ? r.lateMinutes : 0;
    let utHours = typeof r.undertimeHours === "number" ? r.undertimeHours : 0;
    let utMinutes = typeof r.undertimeMinutes === "number" ? r.undertimeMinutes : 0;
    let renderedHours = typeof r.totalHoursRendered === "number" ? r.totalHoursRendered : 0;
    let renderedDays = typeof r.totalDaysRendered === "number" ? r.totalDaysRendered : 0;

    if (r.rows && Array.isArray(r.rows) && r.rows.length > 0) {
      const calc = calculateDtrMetrics(r.rows, scheduleSetting || undefined);
      if (r.lateMinutes === undefined) {
        lateMins = calc.lateMinutes;
      }
      if (r.undertimeHours === undefined && r.undertimeMinutes === undefined && calc.totalUndertimeMinutes > 0) {
        utHours = calc.undertimeHours;
        utMinutes = calc.undertimeMinutes;
      }
      if (!renderedHours && calc.totalHoursRendered > 0) {
        renderedHours = calc.totalHoursRendered;
      }
      if (!renderedDays && calc.totalDaysRendered > 0) {
        renderedDays = calc.totalDaysRendered;
      }
    }

    const hasLate = lateMins > 0;
    const totalUtMins = utHours * 60 + utMinutes;
    const hasUndertime = totalUtMins > 0;

    return {
      ...r,
      lateMinutes: lateMins,
      undertimeHours: utHours,
      undertimeMinutes: utMinutes,
      totalHoursRendered: renderedHours,
      totalDaysRendered: renderedDays,
      hasLate,
      hasUndertime,
      totalUtMins,
    };
  };

  // Sort scoped records descending so the newest upload appears in the first row
  const sortedScopedRecords = [...scopedRecords]
    .map(evaluateRecordMetrics)
    .sort((a, b) => {
      const timeA = getRecordTimestamp(a);
      const timeB = getRecordTimestamp(b);
      if (timeA !== timeB) {
        return timeB - timeA; // Descending
      }
      return (b.id || "").localeCompare(a.id || "");
    });

  const filteredRecords = sortedScopedRecords.filter((r) => {
    const matchesSearch =
      r.employeeName.toLowerCase().includes(search.toLowerCase()) ||
      r.position.toLowerCase().includes(search.toLowerCase()) ||
      r.employeeId.toLowerCase().includes(search.toLowerCase()) ||
      r.periodText.toLowerCase().includes(search.toLowerCase()) ||
      (r.pdfFileName && r.pdfFileName.toLowerCase().includes(search.toLowerCase()));

    const matchesStatus = statusFilter === "All" || r.status === statusFilter;

    return matchesSearch && matchesStatus;
  });

  // Eligible records for signing (records that are not already Approved or Verified)
  const eligibleRecords = filteredRecords.filter((r) => r.status === "Submitted" || r.status === "For Revision");

  // Selection handlers
  const handleSelectAll = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.checked) {
      // Select all eligible records in the current view
      const eligibleIds = eligibleRecords.map((r) => r.id);
      setSelectedIds(eligibleIds.length > 0 ? eligibleIds : filteredRecords.map((r) => r.id));
    } else {
      setSelectedIds([]);
    }
  };

  const handleToggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  // Calculate statistics across scoped records in this view
  const totalCount = sortedScopedRecords.length;
  const approvedCount = sortedScopedRecords.filter((r) => r.status === "Approved").length;
  const verifiedCount = sortedScopedRecords.filter((r) => r.status === "Verified").length;
  const pendingCount = sortedScopedRecords.filter((r) => r.status === "Submitted").length;
  const totalHours = sortedScopedRecords.reduce((acc, r) => acc + (r.totalHoursRendered || 0), 0);

  // Late users & records
  const lateRecords = sortedScopedRecords.filter((r) => r.hasLate);
  const totalLateMinutes = lateRecords.reduce((acc, r) => acc + (r.lateMinutes || 0), 0);
  const uniqueLateUsers = new Set(lateRecords.map((r) => r.employeeName.trim().toLowerCase())).size;

  // Undertime users & records
  const undertimeRecords = sortedScopedRecords.filter((r) => r.hasUndertime);
  const totalUndertimeMins = undertimeRecords.reduce((acc, r) => acc + (r.totalUtMins || 0), 0);
  const uniqueUndertimeUsers = new Set(undertimeRecords.map((r) => r.employeeName.trim().toLowerCase())).size;

  // Handlers
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  const handleOpenPdf = (record: DtrStorageItem) => {
    setSelectedRecordForPdf(record);
    setIsPdfModalOpen(true);
  };

  const handleDownloadRecord = async (item: DtrStorageItem) => {
    setDownloadingId(item.id);
    try {
      const isAR = item.docType === "AR" || (item.pdfFileName && item.pdfFileName.startsWith("AR_"));
      const isSupervisor = item.status === "Verified" || item.status === "Approved";

      if (isAR || (isSupervisor && (item.pdfUrl || item.pdfR2Key))) {
        let targetUrl = item.pdfUrl || undefined;
        let targetKey = item.pdfR2Key || undefined;
        let dataUrl = item.pdfDataUrl || getCachedPdfDataUrl(item.id);

        if (!targetUrl && !dataUrl) {
          try {
            const full = await dtrStorageApi.getRecord(item.id);
            if (full) {
              targetUrl = full.pdfUrl || undefined;
              targetKey = full.pdfR2Key || targetKey;
              if (full.pdfDataUrl) {
                dataUrl = full.pdfDataUrl;
                setCachedPdfDataUrl(item.id, full.pdfDataUrl);
              }
            }
          } catch {}
        }

        if (targetUrl || targetKey) {
          const bytes = await fetchR2PdfBytes(targetUrl, targetKey);
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          const blob = new Blob([copy.buffer], { type: "application/pdf" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download =
            item.pdfFileName ||
            (isAR ? `AR_${item.employeeName}_${item.year}.pdf` : `DTR_${item.employeeName}_${item.year}.pdf`);
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          showNotification(`✓ Downloaded ${item.pdfFileName || "signed PDF"}`);
          return;
        }

        if (isAR && dataUrl && dataUrl.startsWith("data:application/pdf;base64,")) {
          const base64 = dataUrl.split(",")[1];
          const binary = atob(base64);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
          }
          const blob = new Blob([bytes], { type: "application/pdf" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = item.pdfFileName || `AR_${item.employeeName}_${item.year}.pdf`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          showNotification(`✓ Downloaded ${item.pdfFileName || "signed Accomplishment Report"}`);
          return;
        }
      }

      const supervisorName = (item.supervisorName || "RENE JANE R. BUENA").trim();
      const supervisorTitle = (item.supervisorTitle || (item.province ? `Provincial Officer - ${item.province}` : "Provincial Officer")).trim();
      const signerName = (item.signerName || supervisorName).trim();

      let p12Options: any = null;

      let empProf: any = null;
      if (item.employeeHasP12 || item.hasP12) {
        try {
          if (item.userId) {
            const profs = await dtrGeneratorApi.getRecords({ user_Id: String(item.userId) });
            empProf = profs.find((p) => p.user_Id === String(item.userId) || p.id === `dtr-sig-${item.userId}`);
          }
          if (!empProf && item.employeeName) {
            const profs = await dtrGeneratorApi.getRecords();
            empProf = profs.find((p) => matchNames(p.Name, item.employeeName));
          }
        } catch {}
      }

      let supProf: any = null;
      if (isSupervisor) {
        try {
          const allProfs = await dtrGeneratorApi.getRecords();
          if (item.signerName) {
            supProf = allProfs.find((p) => matchNames(p.Name, item.signerName) && (p.hasP12 || p.p12));
          }
          if (!supProf && supervisorName) {
            supProf = allProfs.find((p) => matchNames(p.Name, supervisorName) && (p.hasP12 || p.p12));
          }
          if (
            !supProf &&
            userSigProfile &&
            (userSigProfile.hasP12 || userSigProfile.p12) &&
            !matchNames(userSigProfile.Name, item.employeeName) &&
            (matchNames(userSigProfile.Name, item.signerName) || matchNames(userSigProfile.Name, supervisorName))
          ) {
            supProf = userSigProfile;
          }
        } catch {}

        p12Options = {
          profileId: supProf?.id,
          user_Id: supProf?.user_Id,
          p12Base64: supProf?.p12 || undefined,
          signerName: supProf?.Name || signerName,
          signerRole: "supervisor" as const,
          employeeProfileId: empProf?.id,
          employeeUserId: empProf?.user_Id,
          employeeP12Base64: empProf?.p12 || undefined,
          employeeSignerName: empProf?.Name || item.employeeName,
        };
      } else if (empProf && (empProf.hasP12 || empProf.p12)) {
        p12Options = {
          profileId: empProf.id,
          user_Id: empProf.user_Id,
          p12Base64: empProf.p12 || undefined,
          signerName: empProf.Name,
          signerRole: "employee" as const,
        };
      }

      const effectiveSignerName = isSupervisor ? (supProf?.Name || signerName) : (item.employeeSignerName || item.employeeName);
      const rawEmpSig = item.employeeSignatureUrl || item.employeeSignatureImage || item.signatureUrl || item.signatureImage;
      const rawSupSig =
        item.supervisorSignatureUrl ||
        item.supervisorSignatureImage ||
        (item.status !== "Submitted" ? (supProf?.signatureUrl || supProf?.image_digiSigned || item.signatureUrl || item.signatureImage) : undefined);

      const [resolvedEmpSig, resolvedSupSig] = await Promise.all([
        resolveImageToDataUrl(rawEmpSig).catch(() => rawEmpSig),
        resolveImageToDataUrl(rawSupSig).catch(() => rawSupSig),
      ]);

      await downloadDtrVectorPdf(
        {
          employeeName: item.employeeName,
          supervisorName,
          supervisorTitle,
          periodText: item.periodText,
          regularHours: item.regularHours,
          saturdayHours: item.saturdayHours,
          month: item.month,
          year: item.year,
          scope: item.scope,
          status: item.status,
          employeeSignatureImage: resolvedEmpSig,
          employeeHasP12: item.employeeHasP12 ?? item.hasP12,
          employeeSignerName: item.employeeSignerName || item.employeeName,
          supervisorSignatureImage: resolvedSupSig,
          supervisorHasP12: Boolean((item.supervisorHasP12 || supProf) && (item.status === "Verified" || item.status === "Approved")),
          signerName: effectiveSignerName,
          fileName: item.pdfFileName,
          pdfFileName: item.pdfFileName,
        } as any,
        item.rows,
        isSupervisor ? resolvedSupSig : resolvedEmpSig,
        Boolean(isSupervisor ? (item.supervisorHasP12 || supProf?.hasP12) : (item.employeeHasP12 && Boolean(p12Options))),
        p12Options
      );

      showNotification(`✓ Downloaded ${item.pdfFileName || "signed DTR PDF"}`);
    } catch (err: any) {
      console.error("Failed to download PDF with p12:", err);
      showNotification(`Failed to download PDF: ${err.message || "Error"}`);
    } finally {
      setDownloadingId(null);
    }
  };

  // Helper to digitally sign a single record (DTR or AR) directly via R2
  const signSingleItem = async (
    item: DtrStorageItem,
    supervisorName: string,
    supervisorTitle: string,
    signerName: string,
    p12Options: any
  ): Promise<{
    pdfR2Key: string;
    pdfUrl?: string;
    pdfFileSize?: string;
    resolvedSignerName: string;
  }> => {
    const r2Status = await getR2StorageStatus();
    if (!r2Status.configured) {
      throw new R2StorageClientError(
        r2Status.missingVars.length > 0
          ? `Cloudflare R2 storage is not configured (missing: ${r2Status.missingVars.join(", ")})`
          : "Cloudflare R2 storage is not configured",
        503,
        r2Status.missingVars
      );
    }

    const isAR = item.docType === "AR" || (item.pdfFileName && item.pdfFileName.startsWith("AR_"));
    const userSigUrl = userSigProfile?.signatureUrl || userSigProfile?.image_digiSigned;

    if (isAR) {
      let sourceR2Key = item.pdfR2Key || undefined;
      let pdfUrl = item.pdfUrl || undefined;
      let arDataUrl = item.pdfDataUrl || getCachedPdfDataUrl(item.id);

      if (!sourceR2Key && !pdfUrl && !arDataUrl) {
        try {
          const full = await dtrStorageApi.getRecord(item.id);
          if (full) {
            sourceR2Key = full.pdfR2Key || undefined;
            pdfUrl = full.pdfUrl || undefined;
            if (full.pdfDataUrl) {
              arDataUrl = full.pdfDataUrl;
              setCachedPdfDataUrl(item.id, full.pdfDataUrl);
            }
          }
        } catch {}
      }

      if (sourceR2Key || pdfUrl || arDataUrl) {
        const pdfBytes = await fetchR2PdfBytes(pdfUrl || arDataUrl, sourceR2Key);

        const signedRes = await signUploadedArPdfBytes(
          pdfBytes,
          signerName,
          userSigUrl || item.supervisorSignatureUrl || item.supervisorSignatureImage,
          {
            ...p12Options,
            sourceR2Key: sourceR2Key || undefined,
            signatureR2Key: userSigProfile?.signatureR2Key || undefined,
            uploadToR2: true,
            targetFolder: "dtr-pdfs",
            outputFilename: item.pdfFileName,
          },
          supervisorTitle
        );

        let finalKey = signedRes.signedR2Key;
        const finalUrl = signedRes.signedPdfUrl;
        let finalSizeBytes = signedRes.sizeBytes ?? signedRes.bytes.byteLength;

        if (!finalKey) {
          const put = await uploadBlobToR2(signedRes.bytes, {
            folder: "dtr-pdfs",
            filename: item.pdfFileName || `${item.id}.pdf`,
            contentType: "application/pdf",
            entityId: item.id,
          });
          finalKey = put.key;
          finalSizeBytes = put.sizeBytes;
        }

        return {
          pdfR2Key: finalKey,
          pdfUrl: finalUrl,
          pdfFileSize: `${Math.max(1, Math.round(finalSizeBytes / 1024))} KB`,
          resolvedSignerName: signedRes.resolvedSignerName || signerName,
        };
      }
    }

    // Lookup employee profile for dual signing
    let empP12Opts: any = {};
    if (item.employeeHasP12 || item.hasP12) {
      try {
        let empProf = null;
        if (item.userId) {
          const profs = await dtrGeneratorApi.getRecords({ user_Id: String(item.userId) });
          empProf = profs.find((p) => p.user_Id === String(item.userId) || p.id === `dtr-sig-${item.userId}`);
        }
        if (!empProf && item.employeeName) {
          const profs = await dtrGeneratorApi.getRecords();
          empProf = profs.find((p) => matchNames(p.Name, item.employeeName));
        }
        if (empProf && (empProf.hasP12 || empProf.p12)) {
          empP12Opts = {
            employeeProfileId: empProf.id,
            employeeUserId: empProf.user_Id,
            employeeP12Base64: empProf.p12 || undefined,
            employeeSignerName: empProf.Name,
          };
        }
      } catch {}
    }

    // Standard DTR document signing -> write directly to R2
    const signedRes = await getSignedDtrVectorPdfBytes(
      {
        employeeName: item.employeeName,
        supervisorName,
        supervisorTitle,
        periodText: item.periodText,
        regularHours: item.regularHours,
        saturdayHours: item.saturdayHours,
        month: item.month,
        year: item.year,
        scope: item.scope,
        status: "Verified",
        employeeSignatureImage:
          item.employeeSignatureUrl || item.employeeSignatureImage || item.signatureUrl || item.signatureImage,
        employeeHasP12: item.employeeHasP12 ?? item.hasP12,
        employeeSignerName: item.employeeSignerName || item.employeeName,
        supervisorSignatureImage:
          userSigUrl || item.supervisorSignatureUrl || item.supervisorSignatureImage,
        supervisorHasP12: true,
        signerName: signerName,
        fileName: item.pdfFileName,
        pdfFileName: item.pdfFileName,
      } as any,
      item.rows,
      userSigUrl || item.supervisorSignatureUrl || item.supervisorSignatureImage || item.signatureImage,
      hasP12Cert,
      {
        ...p12Options,
        ...empP12Opts,
        signerRole: "supervisor",
        signatureR2Key: userSigProfile?.signatureR2Key || undefined,
        uploadToR2: true,
        targetFolder: "dtr-pdfs",
        outputFilename: item.pdfFileName,
      }
    );

    let finalKey = signedRes.signedR2Key;
    const finalUrl = signedRes.signedPdfUrl;
    let finalSizeBytes = signedRes.sizeBytes ?? signedRes.bytes.byteLength;

    if (!finalKey) {
      const put = await uploadBlobToR2(signedRes.bytes, {
        folder: "dtr-pdfs",
        filename: item.pdfFileName || `${item.id}.pdf`,
        contentType: "application/pdf",
        entityId: item.id,
      });
      finalKey = put.key;
      finalSizeBytes = put.sizeBytes;
    }

    return {
      pdfR2Key: finalKey,
      pdfUrl: finalUrl,
      pdfFileSize: `${Math.max(1, Math.round(finalSizeBytes / 1024))} KB`,
      resolvedSignerName: signedRes.resolvedSignerName || signerName,
    };
  };

  // Single Record Signing with user's credentials
  const handleSignRecord = async (item: DtrStorageItem) => {
    if (item.status === "Approved" || item.status === "Verified") {
      return;
    }

    const isRecordSupervisor = Boolean(
      resolvedCurrentUser?.name &&
      item.supervisorName &&
      matchNames(resolvedCurrentUser.name, item.supervisorName) &&
      !matchNames(resolvedCurrentUser.name, item.employeeName)
    );

    const isScopeOfficer = isUserAssignedToScope(resolvedCurrentUser, module, province);
    const canSignThisRecord = canBulkSign || isRecordSupervisor || isScopeOfficer;

    if (!canSignThisRecord) {
      showNotification(
        `Signing authority required: Only SuperAdmin and the assigned officer (${assignedSignerInfo.names}) can sign documents in ${
          module === "PROVINCIAL" ? province : `${module} Module`
        }.`
      );
      return;
    }

    if (!isSigningAssetsReady) {
      showNotification(`Cannot sign: ${signingAssetsTooltip}`);
      return;
    }

    try {
      const supervisorName = (
        item.supervisorName ||
        resolvedCurrentUser?.name ||
        assignedSignerInfo.primaryName ||
        "RENE JANE R. BUENA"
      ).trim();
      const supervisorTitle = (
        item.supervisorTitle ||
        (module === "PROVINCIAL" && province && province !== "Regional Off"
          ? `Provincial Officer - ${province}`
          : resolvedCurrentUser?.role || assignedSignerInfo.primaryTitle || "Verifying Officer")
      ).trim();
      const signerName = (userSigProfile?.Name || resolvedCurrentUser?.name || currentUser?.name || supervisorName).trim();

      const p12Options = userSigProfile
        ? {
            profileId: userSigProfile.id,
            user_Id: userSigProfile.user_Id || String(currentUser?.id || ""),
            p12Base64: userSigProfile.p12 || undefined,
            signerName,
          }
        : {
            signerName,
          };

      const signOut = await signSingleItem(
        item,
        supervisorName,
        supervisorTitle,
        signerName,
        p12Options
      );

      const supSigR2Key = userSigProfile?.signatureR2Key ?? item.supervisorSignatureR2Key ?? null;
      const supSigUrl = userSigProfile?.signatureUrl ?? item.supervisorSignatureUrl ?? null;

      const updatedFields: Partial<DtrStorageItem> = {
        status: "Verified",
        supervisorName,
        supervisorTitle,
        signerName: signOut.resolvedSignerName || signerName,
        supervisorHasP12: true,
        hasP12: true,
        pdfR2Key: signOut.pdfR2Key,
        pdfUrl: signOut.pdfUrl ?? null,
        pdfFileSize: signOut.pdfFileSize || item.pdfFileSize,
        storageProvider: "r2",
        supervisorSignatureR2Key: supSigR2Key,
        supervisorSignatureUrl: supSigUrl,
        signatureR2Key: supSigR2Key ?? item.signatureR2Key ?? null,
        signatureUrl: supSigUrl ?? item.signatureUrl ?? null,
        ...(!supSigR2Key && (userSigProfile?.image_digiSigned || item.supervisorSignatureImage)
          ? {
              supervisorSignatureImage: userSigProfile?.image_digiSigned || item.supervisorSignatureImage,
              signatureImage: userSigProfile?.image_digiSigned || item.signatureImage,
            }
          : {}),
      };

      // Optimistic update in state immediately
      setRecords((prev) =>
        prev.map((r) => (r.id === item.id ? { ...r, ...updatedFields, pdfDataUrl: undefined } : r))
      );

      await updateDtrRecordAsync(item.id, updatedFields);

      const docLabel = item.docType === "AR" ? "Accomplishment Report" : "DTR";
      showNotification(`✓ ${docLabel} for ${item.employeeName} digitally verified & signed by ${signOut.resolvedSignerName || signerName}!`);
    } catch (err: any) {
      console.error("Single document signing failed:", err);
      showNotification(`Failed to digitally sign document: ${err.message || "Error"}`);
    }
  };

  // Bulk Signing Execution (Batch signing of selected or pending records)
  const handleBulkSignExecute = async () => {
    if (!canBulkSign) {
      showNotification(
        `Bulk Signing Restricted: Bulk signing in CS Form 48 is exclusively authorized for SuperAdmin and Provincial Officers (PO) for their designated Provincial Office.`
      );
      return;
    }

    if (!isSigningAssetsReady) {
      showNotification(`Cannot proceed: ${signingAssetsTooltip}`);
      return;
    }

    // Determine target records: if user selected specific records, sign those; otherwise sign all eligible pending records
    let targets = filteredRecords.filter((r) => selectedIds.includes(r.id));
    if (targets.length === 0) {
      targets = eligibleRecords;
    }

    // Filter out records that are already signed/verified/approved to prevent duplicate signing
    const recordsToSign = targets.filter((r) => r.status !== "Approved" && r.status !== "Verified");

    if (recordsToSign.length === 0) {
      showNotification("All selected documents are already digitally signed.");
      return;
    }

    setIsBulkSigning(true);
    setBulkSignProgress({ current: 0, total: recordsToSign.length });

    let successCount = 0;
    let failCount = 0;
    let lastErrorMsg = "";

    for (let i = 0; i < recordsToSign.length; i++) {
      const item = recordsToSign[i];
      setBulkSignProgress({ current: i + 1, total: recordsToSign.length });

      const supervisorName = (
        item.supervisorName ||
        resolvedCurrentUser?.name ||
        assignedSignerInfo.primaryName ||
        "RENE JANE R. BUENA"
      ).trim();
      const supervisorTitle = (
        item.supervisorTitle ||
        (module === "PROVINCIAL" && province && province !== "Regional Off"
          ? `Provincial Officer - ${province}`
          : resolvedCurrentUser?.role || assignedSignerInfo.primaryTitle || "Verifying Officer")
      ).trim();
      const signerName = (userSigProfile?.Name || resolvedCurrentUser?.name || currentUser?.name || supervisorName).trim();

      const p12Options = userSigProfile
        ? {
            profileId: userSigProfile.id,
            user_Id: userSigProfile.user_Id || String(currentUser?.id || ""),
            p12Base64: userSigProfile.p12 || undefined,
            signerName,
          }
        : {
            signerName,
          };

      try {
        const signOut = await signSingleItem(
          item,
          supervisorName,
          supervisorTitle,
          signerName,
          p12Options
        );

        const supSigR2Key = userSigProfile?.signatureR2Key ?? item.supervisorSignatureR2Key ?? null;
        const supSigUrl = userSigProfile?.signatureUrl ?? item.supervisorSignatureUrl ?? null;

        const updatedFields: Partial<DtrStorageItem> = {
          status: "Verified",
          supervisorName,
          supervisorTitle,
          signerName: signOut.resolvedSignerName || signerName,
          supervisorHasP12: true,
          hasP12: true,
          pdfR2Key: signOut.pdfR2Key,
          pdfUrl: signOut.pdfUrl ?? null,
          pdfFileSize: signOut.pdfFileSize || item.pdfFileSize,
          storageProvider: "r2",
          supervisorSignatureR2Key: supSigR2Key,
          supervisorSignatureUrl: supSigUrl,
          signatureR2Key: supSigR2Key ?? item.signatureR2Key ?? null,
          signatureUrl: supSigUrl ?? item.signatureUrl ?? null,
          ...(!supSigR2Key && (userSigProfile?.image_digiSigned || item.supervisorSignatureImage)
            ? {
                supervisorSignatureImage: userSigProfile?.image_digiSigned || item.supervisorSignatureImage,
                signatureImage: userSigProfile?.image_digiSigned || item.signatureImage,
              }
            : {}),
        };

        // Instant optimistic update per item as it finishes signing
        setRecords((prev) =>
          prev.map((r) => (r.id === item.id ? { ...r, ...updatedFields, pdfDataUrl: undefined } : r))
        );

        await updateDtrRecordAsync(item.id, updatedFields);

        successCount++;
      } catch (err: any) {
        console.error(`Failed to bulk sign document for ${item.employeeName}:`, err);
        lastErrorMsg = err?.message || "Error";
        failCount++;
      }
    }

    setIsBulkSigning(false);
    setBulkSignProgress(null);
    setSelectedIds([]);

    if (failCount === 0) {
      showNotification(`✓ ${successCount} document(s) successfully signed.`);
    } else {
      showNotification(
        `${successCount} document(s) successfully signed. ${failCount} failed${lastErrorMsg ? ` (${lastErrorMsg})` : ""}.`
      );
    }
  };

  const handleDelete = async (id: string) => {
    setRecords((prev) => prev.filter((item) => item !== id));
    deleteDtrRecord(id);
    setSelectedIds((prev) => prev.filter((item) => item !== id));
    setDeleteConfirmId(null);
    showNotification("DTR record deleted from storage.");
    try {
      await dtrStorageApi.deleteRecord(id);
      await syncDtrStorageWithBackend();
    } catch {}
  };

  const handleStatusChange = (id: string, newStatus: "Submitted" | "Verified" | "Approved") => {
    setRecords((prev) => prev.map((r) => (r.id === id ? { ...r, status: newStatus } : r)));
    updateDtrRecord(id, { status: newStatus });
    showNotification(`Status updated to ${newStatus}`);
  };

  return (
    <div className="space-y-6">
      
      {/* Top Banner with Stats */}
      <div className="bg-[#0C101D] border border-[#18233C] p-6 rounded-2xl shadow-xl flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-3 py-1 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-blue-500/10 text-blue-400 border border-blue-500/20">
              DTR Document Storage
            </span>
            <span className="px-3 py-1 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-purple-500/10 text-purple-400 border border-purple-500/20">
              {module === "PROVINCIAL" ? `Provincial: ${province}` : `${module} Module`}
            </span>
          </div>
          <h2 className="text-xl font-black text-white tracking-tight flex items-center gap-2">
            <FileText className="w-5 h-5 text-blue-400" />
            {title}
          </h2>
          <p className="text-xs text-slate-400 max-w-2xl leading-relaxed">
            {description}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {notification && (
            <div className="px-3.5 py-2 bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 text-xs font-semibold rounded-xl animate-in fade-in flex items-center gap-1.5 shadow-lg">
              <Check className="w-4 h-4 text-emerald-400" />
              {notification}
            </div>
          )}

          {canBulkSign ? (
            <div className="relative group/bulk">
              <button
                type="button"
                onClick={handleBulkSignExecute}
                disabled={!isSigningAssetsReady || isBulkSigning || (eligibleRecords.length === 0 && selectedIds.length === 0)}
                title={!isSigningAssetsReady ? signingAssetsTooltip : isBulkSigning ? "Signing documents with PNPKI keystore..." : `Digitally sign ${selectedIds.length > 0 ? selectedIds.length : eligibleRecords.length} pending document(s)`}
                className={`flex items-center gap-2 font-bold px-4 py-2.5 rounded-xl text-xs transition-all shadow-lg select-none shrink-0 ${
                  isSigningAssetsReady && (eligibleRecords.length > 0 || selectedIds.length > 0) && !isBulkSigning
                    ? "bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white shadow-blue-900/40 cursor-pointer active:scale-95"
                    : "bg-slate-800/80 text-slate-400 border border-slate-700/60 cursor-not-allowed opacity-60 shadow-none"
                }`}
              >
                {isBulkSigning ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
                    <span>Signing... ({bulkSignProgress ? `${bulkSignProgress.current} of ${bulkSignProgress.total}` : "processing"})</span>
                  </>
                ) : (
                  <>
                    <Layers className="w-4 h-4" />
                    <span>
                      Bulk Signing
                      {selectedIds.length > 0
                        ? ` (${selectedIds.length})`
                        : eligibleRecords.length > 0
                        ? ` (${eligibleRecords.length})`
                        : ""}
                    </span>
                  </>
                )}
              </button>

              {/* Explanatory Tooltip when credentials are not configured */}
              {!isSigningAssetsReady && (
                <div className="absolute right-0 top-full mt-2 hidden group-hover/bulk:flex flex-col z-50 w-72 p-2.5 bg-[#080B14] border border-amber-500/40 rounded-xl shadow-2xl text-[11px] text-amber-200 pointer-events-none animate-in fade-in slide-in-from-top-1">
                  <div className="flex items-center gap-1.5 font-bold text-amber-300 mb-1">
                    <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span>Signing Assets Required</span>
                  </div>
                  <p className="leading-snug text-slate-300">
                    {signingAssetsTooltip}
                  </p>
                  <p className="text-[10px] text-slate-400 mt-1.5 pt-1.5 border-t border-slate-800">
                    Configure your credentials in the <strong>DTR Generator</strong> profile.
                  </p>
                </div>
              )}
            </div>
          ) : null}

          {/* Upload AR (Accomplishment Report) Button */}
          <button
            type="button"
            onClick={() => {
              setUploadDocType("AR");
              setIsUploadModalOpen(true);
            }}
            className="flex items-center gap-2 font-bold px-4 py-2.5 rounded-xl text-xs bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white shadow-lg shadow-purple-900/40 transition-all cursor-pointer select-none active:scale-95 shrink-0"
            title="Upload Personnel Accomplishment Report (AR) PDF"
          >
            <Upload className="w-4 h-4" />
            <span>Upload AR</span>
          </button>
        </div>
      </div>

      {/* KPI Cards (Including Late & Undertime Counts & Hours) */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3.5">
        <div className="bg-[#0C101D] border border-[#18233C] p-3.5 rounded-2xl">
          <div className="text-[10.5px] font-semibold text-slate-400 uppercase tracking-wider">
            Total DTR Records
          </div>
          <div className="text-2xl font-black text-white font-mono mt-1">
            {totalCount}
          </div>
          <div className="text-[10px] text-slate-500 mt-0.5">
            Archived personnel submissions
          </div>
        </div>

        <div className="bg-[#0C101D] border border-[#18233C] p-3.5 rounded-2xl">
          <div className="text-[10.5px] font-semibold text-emerald-400 uppercase tracking-wider flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5" /> Approved & Verified
          </div>
          <div className="text-2xl font-black text-emerald-400 font-mono mt-1">
            {approvedCount + verifiedCount}
          </div>
          <div className="text-[10px] text-slate-400 mt-0.5">
            {approvedCount} Approved • {verifiedCount} Verified
          </div>
        </div>

        <div className="bg-[#0C101D] border border-[#18233C] p-3.5 rounded-2xl">
          <div className="text-[10.5px] font-semibold text-amber-400 uppercase tracking-wider flex items-center gap-1">
            <Clock className="w-3.5 h-3.5" /> Pending Review
          </div>
          <div className="text-2xl font-black text-amber-400 font-mono mt-1">
            {pendingCount}
          </div>
          <div className="text-[10px] text-slate-400 mt-0.5">
            Awaiting focal verification
          </div>
        </div>

        <div className="bg-[#0C101D] border border-[#18233C] p-3.5 rounded-2xl">
          <div className="text-[10.5px] font-semibold text-purple-400 uppercase tracking-wider flex items-center gap-1">
            <CalendarClock className="w-3.5 h-3.5" /> Total Rendered Hours
          </div>
          <div className="text-2xl font-black text-purple-400 font-mono mt-1">
            {totalHours.toLocaleString()} hrs
          </div>
          <div className="text-[10px] text-slate-400 mt-0.5">
            Official regular working time
          </div>
        </div>

        {/* Late Personnel & Records Count */}
        <div className="bg-[#0C101D] border border-amber-500/30 bg-gradient-to-b from-amber-500/5 to-transparent p-3.5 rounded-2xl">
          <div className="text-[10.5px] font-semibold text-amber-400 uppercase tracking-wider flex items-center gap-1">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400" /> Late Personnel
          </div>
          <div className="text-2xl font-black text-amber-400 font-mono mt-1 flex items-baseline gap-1.5">
            <span>{uniqueLateUsers}</span>
            <span className="text-xs font-normal text-amber-300/80">user{uniqueLateUsers !== 1 ? "s" : ""}</span>
            <span className="text-xs font-bold text-slate-500">•</span>
            <span className="text-sm font-semibold text-amber-300 font-mono">{lateRecords.length} DTR{lateRecords.length !== 1 ? "s" : ""}</span>
          </div>
          <div className="text-[10px] text-amber-400/80 mt-0.5">
            {totalLateMinutes > 0 ? `${Math.floor(totalLateMinutes / 60)}h ${totalLateMinutes % 60}m tardiness` : "0 mins late (All on time)"}
          </div>
        </div>

        {/* Undertime Records Count */}
        <div className="bg-[#0C101D] border border-rose-500/30 bg-gradient-to-b from-rose-500/5 to-transparent p-3.5 rounded-2xl">
          <div className="text-[10.5px] font-semibold text-rose-400 uppercase tracking-wider flex items-center gap-1">
            <Clock3 className="w-3.5 h-3.5 text-rose-400" /> Undertime Records
          </div>
          <div className="text-2xl font-black text-rose-400 font-mono mt-1 flex items-baseline gap-1.5">
            <span>{uniqueUndertimeUsers}</span>
            <span className="text-xs font-normal text-rose-300/80">user{uniqueUndertimeUsers !== 1 ? "s" : ""}</span>
            <span className="text-xs font-bold text-slate-500">•</span>
            <span className="text-sm font-semibold text-rose-300 font-mono">{undertimeRecords.length} DTR{undertimeRecords.length !== 1 ? "s" : ""}</span>
          </div>
          <div className="text-[10px] text-rose-400/80 mt-0.5">
            {totalUndertimeMins > 0 ? `${Math.floor(totalUndertimeMins / 60)}h ${totalUndertimeMins % 60}m undertime` : "0 hrs undertime (Full hours)"}
          </div>
        </div>
      </div>

      {/* Main Table Card */}
      <div className="bg-[#0C101D] border border-[#18233C] rounded-2xl overflow-hidden shadow-xl flex flex-col">
        
        {/* Search & Filter Toolbar */}
        <div className="p-4 border-b border-[#18233C] bg-[#080B14] flex flex-col md:flex-row gap-3 justify-between items-stretch md:items-center">
          <div className="relative flex-1 md:max-w-md">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-500" />
            <input
              type="search"
              placeholder="Search by personnel name, position, ID, or period..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-xl border border-[#1C2844] bg-[#111728] pl-10 pr-4 py-2 text-xs text-slate-200 focus:border-blue-500 focus:outline-none placeholder:text-slate-500 transition-colors"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="bg-[#111728] border border-[#1C2844] rounded-xl px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-blue-500 cursor-pointer"
            >
              <option value="All">All Statuses</option>
              <option value="Approved">Approved</option>
              <option value="Verified">Verified</option>
              <option value="Submitted">Submitted (Pending)</option>
              <option value="For Revision">For Revision</option>
            </select>
          </div>
        </div>

        {/* Table of Stored DTR Documents */}
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="text-[10px] font-extrabold text-slate-400 uppercase bg-[#111728] border-b border-[#18233C] tracking-wider">
              <tr>
                {canBulkSign && (
                  <th className="px-4 py-4 w-10 text-center">
                    <input
                      type="checkbox"
                      checked={
                        filteredRecords.length > 0 &&
                        selectedIds.length > 0 &&
                        (selectedIds.length === filteredRecords.length || (eligibleRecords.length > 0 && selectedIds.length === eligibleRecords.length))
                      }
                      onChange={handleSelectAll}
                      title="Select all eligible pending DTR records"
                      className="rounded border-[#1C2844] bg-[#0C101D] text-blue-600 focus:ring-blue-500/30 cursor-pointer w-4 h-4"
                    />
                  </th>
                )}
                <th className="px-6 py-4">Personnel Profile</th>
                <th className="px-5 py-4">Designation & Unit</th>
                <th className="px-5 py-4">Attendance & Compliance</th>
                <th className="px-5 py-4">Attached Document</th>
                <th className="px-5 py-4">Status</th>
                <th className="px-6 py-4 text-right">PDF Actions</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-[#18233C]/60 text-xs">
              {filteredRecords.map((item) => {
                const isSelected = selectedIds.includes(item.id);
                const isSigned = item.status === "Approved" || item.status === "Verified";
                const displayStatus = item.status || "Submitted";
                const statusBadge =
                  displayStatus === "Approved"
                    ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/30"
                    : displayStatus === "Verified"
                    ? "bg-blue-500/15 text-blue-400 border-blue-500/30"
                    : displayStatus === "For Revision"
                    ? "bg-amber-500/15 text-amber-400 border-amber-500/30"
                    : "bg-slate-700/40 text-slate-300 border-slate-600/40";

                const isAR = item.docType === "AR" || (item.pdfFileName && item.pdfFileName.startsWith("AR_"));

                return (
                  <tr
                    key={item.id}
                    className={`hover:bg-[#111728]/40 transition-colors group ${
                      isSelected ? "bg-blue-900/15" : ""
                    }`}
                  >
                    {/* Select Checkbox */}
                    {canBulkSign && (
                      <td className="px-4 py-4 text-center">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => handleToggleSelect(item.id)}
                          title={isSigned ? "Record already signed" : "Select for bulk signing"}
                          className="rounded border-[#1C2844] bg-[#0C101D] text-blue-600 focus:ring-blue-500/30 cursor-pointer w-4 h-4"
                        />
                      </td>
                    )}
                    {/* Personnel Profile */}
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-2xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center font-bold text-sm text-blue-400 shrink-0">
                          {item.employeeName.charAt(0)}
                        </div>
                        <div>
                          <div className="font-bold text-white flex items-center gap-1.5">
                            {item.employeeName}
                          </div>
                          <div className="text-[11px] text-slate-400 font-mono">
                            {item.employeeId}
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Designation & Unit */}
                    <td className="px-5 py-4 space-y-1">
                      <div className="font-semibold text-slate-200">
                        {item.position}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-[#111728] border border-[#1C2844] text-slate-400">
                          {item.employmentStatus}
                        </span>
                        <span className="text-[10px] text-slate-500">
                          {item.sectionDivision}
                        </span>
                      </div>
                    </td>

                    {/* Attendance & Compliance (Rendered Hours & Days) */}
                    <td className="px-5 py-4">
                      <div className="flex items-center gap-2 text-[11px] text-slate-300">
                        <span className="font-mono font-bold text-slate-200">
                          {item.totalHoursRendered} hrs rendered
                        </span>
                        <span className="text-slate-500">•</span>
                        <span className="text-slate-400">{item.totalDaysRendered || 0} days active</span>
                      </div>
                    </td>

                    {/* Attached Document info */}
                    <td className="px-5 py-4 space-y-1">
                      <div className="flex items-center gap-1.5 text-xs text-slate-300">
                        {isAR ? (
                          <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-purple-500/20 text-purple-300 border border-purple-500/30">
                            AR
                          </span>
                        ) : (
                          <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-red-500/20 text-red-400 border border-red-500/30">
                            PDF
                          </span>
                        )}
                        <span className="font-mono text-[11px] truncate max-w-[170px]" title={item.pdfFileName}>
                          {item.pdfFileName}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-500">
                        Size: {item.pdfFileSize} • {item.submittedDate}
                      </div>
                    </td>

                    {/* Status Badge */}
                    <td className="px-5 py-4">
                      <span className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border inline-flex items-center gap-1 ${statusBadge}`}>
                        {displayStatus === "Approved" && <CheckCircle2 className="w-3 h-3 text-emerald-400" />}
                        {displayStatus === "Verified" && <ShieldCheck className="w-3 h-3 text-blue-400" />}
                        {displayStatus === "Submitted" && <Clock className="w-3 h-3 text-slate-400" />}
                        {displayStatus}
                      </span>
                    </td>

                    {/* PDF Actions (View PDF Modal, Sign, or Delete) */}
                    <td className="px-6 py-4 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        
                        {/* View PDF Button (Opens Modal Viewer) */}
                        <button
                          type="button"
                          onClick={() => handleOpenPdf(item)}
                          className="px-3 py-1.5 rounded-lg bg-blue-600/20 hover:bg-blue-600 border border-blue-500/30 hover:border-blue-500 text-blue-300 hover:text-white font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer shadow-sm"
                          title="Open PDF in Modal Viewer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>View PDF</span>
                        </button>

                        {/* Download button when Verified / Approved, or Sign button when Submitted */}
                        {isSigned ? (
                          <button
                            type="button"
                            onClick={() => handleDownloadRecord(item)}
                            disabled={downloadingId === item.id}
                            className="px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600 border border-emerald-500/30 hover:border-emerald-500 text-emerald-300 hover:text-white font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer shadow-sm disabled:opacity-50"
                            title="Download PDF with embedded P12 digital signature"
                          >
                            {downloadingId === item.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Download className="w-3.5 h-3.5" />
                            )}
                            <span>Download</span>
                          </button>
                        ) : canBulkSign ||
                          Boolean(
                            resolvedCurrentUser?.name &&
                            item.supervisorName &&
                            matchNames(resolvedCurrentUser.name, item.supervisorName) &&
                            !matchNames(resolvedCurrentUser.name, item.employeeName)
                          ) ||
                          isUserAssignedToScope(resolvedCurrentUser, module, province) ? (
                          <button
                            type="button"
                            onClick={() => handleSignRecord(item)}
                            className="px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600 border border-emerald-500/30 hover:border-emerald-500 text-emerald-300 hover:text-white font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer shadow-sm"
                            title={item.docType === "AR" || item.pdfFileName.startsWith("AR_") ? "Sign Accomplishment Report with PNPKI .p12 Keystore" : "Sign DTR with PNPKI .p12 Keystore"}
                          >
                            <FileSignature className="w-3.5 h-3.5" />
                            <span>{item.docType === "AR" || item.pdfFileName.startsWith("AR_") ? "Sign AR" : "Sign DTR"}</span>
                          </button>
                        ) : (
                          <span
                            className="px-2.5 py-1.5 rounded-lg bg-slate-800/50 border border-slate-700/50 text-slate-500 font-semibold text-[10px] inline-flex items-center gap-1 select-none"
                            title={`Only SuperAdmin and the assigned officer (${item.supervisorName || assignedSignerInfo.names}) can sign this document`}
                          >
                            <Lock className="w-3 h-3 text-slate-500" />
                            <span>Assigned Signer Only</span>
                          </span>
                        )}

                        {/* Delete Record */}
                        <button
                          type="button"
                          onClick={() => setDeleteConfirmId(item.id)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
                          title="Delete Record"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>

                      </div>
                    </td>

                  </tr>
                );
              })}

              {filteredRecords.length === 0 && (
                <tr>
                  <td colSpan={canBulkSign ? 6 : 5} className="px-6 py-12 text-center text-slate-500">
                    <FileText className="w-8 h-8 text-slate-600 mx-auto mb-2 opacity-60" />
                    <p className="text-sm font-semibold text-slate-400">
                      No document records found
                    </p>
                    <p className="text-xs text-slate-500 mt-1">
                      {search ? `No records matching "${search}"` : "No pending submissions in this storage archive."}
                    </p>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

      </div>

      {/* Delete Confirmation Dialog */}
      {deleteConfirmId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in">
          <div className="bg-[#0C101D] border border-[#18233C] p-6 rounded-2xl max-w-sm w-full space-y-4 shadow-2xl">
            <h3 className="text-sm font-bold text-white">Delete Document Record</h3>
            <p className="text-xs text-slate-400 leading-relaxed">
              Are you sure you want to remove this record and attached document from the storage archive?
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteConfirmId(null)}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleDelete(deleteConfirmId)}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-red-600 hover:bg-red-500 text-white shadow-lg shadow-red-900/30 transition-colors"
              >
                Delete Record
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PDF Modal Viewer */}
      <DtrPdfModal
        isOpen={isPdfModalOpen}
        onClose={() => {
          setIsPdfModalOpen(false);
          setSelectedRecordForPdf(null);
        }}
        record={selectedRecordForPdf}
      />

      {/* Bulk Signing / Add DTR / Upload AR Modal */}
      <DtrUploadModal
        isOpen={isUploadModalOpen}
        onClose={() => setIsUploadModalOpen(false)}
        defaultModule={module}
        defaultProvince={province}
        defaultDocType={uploadDocType}
        onRecordSaved={(newRec) => {
          const label = newRec.docType === "AR" ? "Accomplishment Report" : "DTR record";
          showNotification(`✓ ${label} added for ${newRec.employeeName}`);
          setRecords((prev) => [newRec, ...prev.filter((r) => r.id !== newRec.id)]);
          loadData();
          syncDtrStorageWithBackend().then((synced) => {
            if (synced && synced.length > 0) setRecords(synced);
          }).catch(() => {});
        }}
      />

    </div>
  );
}
