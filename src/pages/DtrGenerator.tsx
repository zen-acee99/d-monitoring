import React, { useState, useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import {
  FileSpreadsheet,
  Sparkles,
  Calendar,
  Printer,
  Trash2,
  Clock,
  Check,
  Info,
  Download,
  FileText,
  Building2,
  Users2,
  MapPin,
  Save,
  PlusCircle,
  FolderLock,
  Layers,
  Archive,
  FileDown,
  Merge,
  Split,
  ShieldCheck,
  FileKey,
  UploadCloud,
  Lock,
  Image as ImageIcon,
  Eye,
  EyeOff,
  KeyRound,
  ShieldAlert,
  UserCheck,
  Bookmark,
  BookmarkCheck,
  Cloud,
  Loader2,
  X,
  Ticket,
  Zap,
  WifiOff
} from "lucide-react";
import {
  dtrGeneratorApi,
  DtrGeneratorSignatureRecord,
  administrationApi,
  dtrUserSetupApi,
  DtrUserSetup,
  dtrScheduleSettingsApi,
  DtrWorkScheduleSetting,
  openTimeClockApi
} from "@/services/api";
import { getCurrentUser } from "@/services/authStore";
import { UserRecord, normalizeUserAssignment } from "@/data/userStore";
import {
  DtrRow,
  DtrConfig,
  MONTH_NAMES,
  DTR_PROVINCE_OPTIONS,
  createEmptyDtrRows,
  autoFillWeekendsAndHolidays,
  parseOtcLogStream,
  exportDtrToExcel,
  calculateDtrMetrics,
  formatPnpkiDate,
  formatTo12Hour
} from "@/utils/dtrUtils";

import { downloadDtrVectorPdf, generateDtrVectorPdf, getSignedDtrVectorPdfBytes, preloadFonts, matchNames } from "@/utils/dtrVectorPdf";
import { DtrStorageView } from "@/components/dtr/DtrStorageView";
import {
  DtrModuleCategory,
  ProvincialTab,
  PROVINCIAL_TABS,
  saveDtrRecord,
  getDtrStorage,
  syncDtrStorageWithBackend
} from "@/data/dtrStorage";
import {
  getR2StorageStatus,
  resolveImageToDataUrl,
  R2StorageClientError,
  uploadBlobToR2,
  uploadFileToR2,
} from "@/services/r2Client";
import { DtrPdfModal } from "@/components/dtr/DtrPdfModal";
import { DtrSignatureValidationModal } from "@/components/dtr/DtrSignatureValidationModal";
import { subscribeToDtrRealtime } from "@/services/dtrRealtime";
import { GatePassModule } from "@/components/gatepass/GatePassModule";
import {
  getGatePassRegistry,
  findMatchingGatePasses,
  mergeGatePassIntoDtrRows,
  mergeAllGatePassesIntoDtrRows,
  GatePassRecord,
} from "@/utils/gatePassStorage";

type ActiveSubModule = "generator" | "hrm" | "tod" | "provincial" | "gatepass";

export function isOtcNetworkError(errObj?: { isNetworkError?: boolean; error?: string; message?: string } | any): boolean {
  if (!errObj) return false;
  if (errObj.isNetworkError) return true;
  const msg = String(errObj.error || errObj.message || errObj || "").toLowerCase();
  return /failed to fetch|fetch failed|network|connect|timeout|unreachable|offline|load failed|net::err|enotfound|econnreset|abort|cancelled|502|503|504|econnrefused/i.test(msg);
}

export function formatOtcErrorMessage(err?: string, isNetErr?: boolean): string {
  if (!err) return isNetErr ? "Open Time Clock service is currently unreachable." : "Authentication failed.";
  if (/failed to fetch|fetch failed|networkerror|load failed|net::err|enotfound|econnreset|abort|cancelled|connect econnrefused/i.test(err)) {
    return "Unable to establish a connection to Open Time Clock (Company ID: 94324). Please check your internet connection or verify that the local server is running.";
  }
  return err;
}

export function DtrGenerator() {
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get("tab") as ActiveSubModule | null;

  // Sub-module navigation state (synced with URL tab parameter)
  const [activeSubModule, setActiveSubModule] = useState<ActiveSubModule>(() => {
    if (tabParam && ["generator", "hrm", "tod", "provincial", "gatepass"].includes(tabParam)) {
      return tabParam;
    }
    return "generator";
  });
  const [activeProvinceTab, setActiveProvinceTab] = useState<ProvincialTab>(() => {
    const provParam = searchParams.get("province");
    if (provParam && PROVINCIAL_TABS.includes(provParam as ProvincialTab)) {
      return provParam as ProvincialTab;
    }
    const u = getCurrentUser();
    if (u) {
      const norm = normalizeUserAssignment(u);
      const fp = (norm.focalProvince || "").trim();
      const matchedTab = PROVINCIAL_TABS.find(
        (t) => t.toLowerCase() === fp.toLowerCase()
      );
      if (matchedTab) return matchedTab;
    }
    return "Regional Off";
  });

  // Keep activeSubModule and activeProvinceTab synchronized when URL query param changes
  useEffect(() => {
    if (tabParam && ["generator", "hrm", "tod", "provincial", "gatepass"].includes(tabParam)) {
      setActiveSubModule(tabParam);
    }
    const provParam = searchParams.get("province");
    if (provParam && PROVINCIAL_TABS.includes(provParam as ProvincialTab)) {
      setActiveProvinceTab(provParam as ProvincialTab);
    }
  }, [tabParam, searchParams]);

  const handleSubModuleChange = (sub: ActiveSubModule) => {
    setActiveSubModule(sub);
    setSearchParams(sub === "provincial" ? { tab: sub, province: activeProvinceTab } : { tab: sub });
  };

  // Saved Personnel Setups from Turso Database (dtr_user_setup table)
  const [savedUserSetups, setSavedUserSetups] = useState<DtrUserSetup[]>([]);
  const [selectedSavedSetupId, setSelectedSavedSetupId] = useState<string>("");
  const [isSavingUserSetup, setIsSavingUserSetup] = useState<boolean>(false);
  const [isLoadingUserSetup, setIsLoadingUserSetup] = useState<boolean>(false);

  // Storage record counts for badges
  const [storageCounts, setStorageCounts] = useState<{
    hrm: number;
    tod: number;
    provincial: Record<ProvincialTab, number>;
  }>({
    hrm: 0,
    tod: 0,
    provincial: {
      "Regional Off": 0,
      "Albay": 0,
      "Sorsogon": 0,
      "Catanduanes": 0,
      "Camarines Sur": 0,
      "Camarines Norte": 0,
      "Masbate": 0
    }
  });

  const refreshCounts = () => {
    const all = getDtrStorage();
    const hrmCount = all.filter((r) => r.module === "HRM").length;
    const todCount = all.filter((r) => r.module === "TOD").length;
    const provCounts: Record<ProvincialTab, number> = {
      "Regional Off": 0,
      "Albay": 0,
      "Sorsogon": 0,
      "Catanduanes": 0,
      "Camarines Sur": 0,
      "Camarines Norte": 0,
      "Masbate": 0
    };

    all.filter((r) => r.module === "PROVINCIAL").forEach((r) => {
      if (r.province && provCounts[r.province] !== undefined) {
        provCounts[r.province]++;
      }
    });

    setStorageCounts({
      hrm: hrmCount,
      tod: todCount,
      provincial: provCounts
    });
  };

  useEffect(() => {
    refreshCounts();
    syncDtrStorageWithBackend().then(() => refreshCounts()).catch(() => { });

    // Realtime Event Subscription for instant badge updates
    const unsubscribeRealtime = subscribeToDtrRealtime(() => {
      refreshCounts();
    });

    // Fallback background polling every 3 seconds
    const pollInterval = setInterval(() => {
      syncDtrStorageWithBackend().then(() => refreshCounts()).catch(() => { });
    }, 3000);

    const handleFocus = () => {
      refreshCounts();
      syncDtrStorageWithBackend().then(() => refreshCounts()).catch(() => { });
    };

    window.addEventListener("dict_dtr_storage_updated", refreshCounts);
    window.addEventListener("storage", refreshCounts);
    window.addEventListener("focus", handleFocus);

    return () => {
      unsubscribeRealtime();
      clearInterval(pollInterval);
      window.removeEventListener("dict_dtr_storage_updated", refreshCounts);
      window.removeEventListener("storage", refreshCounts);
      window.removeEventListener("focus", handleFocus);
    };
  }, []);

  // ==========================================
  // GENERATOR SUB-MODULE STATE & HANDLERS
  // ==========================================
  // Strictly 2-week quincena period (same as in AR: 1st Half 01-15, 2nd Half 16-30/31)
  const initialDate = new Date();
  const initialScope: "first-half" | "second-half" = initialDate.getDate() <= 15 ? "first-half" : "second-half";
  const initialMonth = initialDate.getMonth();
  const initialYear = initialDate.getFullYear();
  const initialDaysInMonth = new Date(initialYear, initialMonth + 1, 0).getDate();
  const initialPeriodText = initialScope === "first-half"
    ? `${MONTH_NAMES[initialMonth].toUpperCase()} 01-15, ${initialYear}`
    : `${MONTH_NAMES[initialMonth].toUpperCase()} 16-${initialDaysInMonth}, ${initialYear}`;

  const [config, setConfig] = useState<DtrConfig>({
    employeeName: "PERSONNEL",
    province: "Regional Office (RO)",
    supervisorName: "NORLY A. TABO",
    supervisorTitle: "OIC Chief - Technical Operations Division",
    periodText: initialPeriodText,
    regularHours: "",
    saturdayHours: "",
    month: initialMonth,
    year: initialYear,
    scope: initialScope,
  });

  const [otcRawText, setOtcRawText] = useState("");
  const [rows, setRows] = useState<DtrRow[]>(() => {
    const empty = createEmptyDtrRows();
    return autoFillWeekendsAndHolidays(empty, initialMonth, initialYear, initialScope);
  });

  const [notification, setNotification] = useState<string | null>(null);

  // PNPKI Digital Signature & .p12 KeyStore state (connected to Turso dtr_generator table)
  const [signatureProfiles, setSignatureProfiles] = useState<DtrGeneratorSignatureRecord[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string>("");
  const [selectedUserId, setSelectedUserId] = useState<string>("");
  const [p12File, setP12File] = useState<{ name: string; size: number; base64: string } | null>(null);
  const [p12R2Key, setP12R2Key] = useState<string | null>(null);
  const [pendingP12File, setPendingP12File] = useState<File | null>(null);
  const [p12Password, setP12Password] = useState("");
  const [showP12Password, setShowP12Password] = useState(false);
  const [isP12Unlocked, setIsP12Unlocked] = useState(false);
  const [isP12PasswordSaved, setIsP12PasswordSaved] = useState<boolean>(false);
  const [savePasswordToDb, setSavePasswordToDb] = useState(false);
  const [signatureImage, setSignatureImage] = useState<string | null>(null);
  const [signatureR2Key, setSignatureR2Key] = useState<string | null>(null);
  const [pendingSignatureFile, setPendingSignatureFile] = useState<File | null>(null);
  const [signatureCleared, setSignatureCleared] = useState(false);
  const [isSavingSig, setIsSavingSig] = useState(false);

  // Include Date and Time on PNPKI Digital Signature (radio button toggle)
  const [includeDateTime, setIncludeDateTime] = useState<boolean>(() => {
    const saved = localStorage.getItem("dict_dtr_include_datetime");
    return saved !== null ? saved === "true" : true;
  });

  useEffect(() => {
    localStorage.setItem("dict_dtr_include_datetime", String(includeDateTime));
    setConfig((prev) => ({
      ...prev,
      includeDateTime,
      signingDateTime: formatPnpkiDate(new Date()),
    }));
  }, [includeDateTime]);

  // Gate Pass active matching detection for active month/year and employee
  const matchingGatePasses = findMatchingGatePasses(config.month, config.year, config.employeeName);
  const activeGatePass = matchingGatePasses[0] || null;

  // Digital Signer Identity strictly derived from P12 certificate

  const [p12SignerIdentity, setP12SignerIdentity] = useState<{
    commonName: string;
    subjectDN: string;
    organization?: string;
    issuerCN?: string;
    issuerDN?: string;
    serialNumber?: string;
    sha256Fingerprint: string;
    validFrom: string;
    validTo: string;
  } | null>(null);

  // Open Time Clock (OTC) Cloud Integration State
  const [otcUsername, setOtcUsername] = useState<string>(() => localStorage.getItem("dict_otc_username") || "");
  const [otcPassword, setOtcPassword] = useState<string>(() => localStorage.getItem("dict_otc_password") || "");
  const [showOtcPassword, setShowOtcPassword] = useState<boolean>(false);
  const [rememberOtcCreds, setRememberOtcCreds] = useState<boolean>(true);
  const [isOtcFetching, setIsOtcFetching] = useState<boolean>(false);
  const [isOtcConnected, setIsOtcConnected] = useState<boolean>(() => Boolean(localStorage.getItem("dict_otc_username")));
  const [isOtcHidden, setIsOtcHidden] = useState<boolean>(() => Boolean(localStorage.getItem("dict_otc_hidden") === "true"));
  const [showOtcDialog, setShowOtcDialog] = useState<boolean>(false);
  const [otcDialogData, setOtcDialogData] = useState<{
    success: boolean;
    employeeName: string;
    userName: string;
    employeeNumber?: string;
    departmentName?: string;
    totalPunches: number;
    scope: string;
    message: string;
    error?: string;
    isNetworkError?: boolean;
  } | null>(null);

  // Active user session & authentication provider
  const [currentUser, setCurrentUserState] = useState<UserRecord | null>(() => getCurrentUser());
  useEffect(() => {
    setCurrentUserState(getCurrentUser());
  }, []);

  // DTR Work Schedule Policy (e.g. Mon-Fri 8hrs vs Mon-Thu 10hrs 4-day workweek)
  const [scheduleSetting, setScheduleSetting] = useState<DtrWorkScheduleSetting | null>(null);

  useEffect(() => {
    dtrScheduleSettingsApi.getSettings().then((s) => {
      setScheduleSetting(s);
    }).catch(() => {});

    const handleScheduleChange = (e: any) => {
      if (e?.detail) setScheduleSetting(e.detail);
      else dtrScheduleSettingsApi.getSettings().then(setScheduleSetting).catch(() => {});
    };
    window.addEventListener("dict_dtr_schedule_settings_updated", handleScheduleChange);
    return () => window.removeEventListener("dict_dtr_schedule_settings_updated", handleScheduleChange);
  }, []);

  const isGovMailAuth = Boolean(
    currentUser?.authProvider === "google" ||
    currentUser?.authProvider === "govmail" ||
    currentUser?.lastLogin?.toLowerCase().includes("govmail") ||
    currentUser?.lastLogin?.toLowerCase().includes("sso") ||
    currentUser?.lastLogin?.toLowerCase().includes("google") ||
    currentUser?.lastLogin?.toLowerCase().includes("gmail") ||
    currentUser?.email?.toLowerCase().endsWith(".gov.ph") ||
    currentUser?.email?.toLowerCase().includes("dict.gov.ph") ||
    currentUser?.email?.toLowerCase().endsWith("@gmail.com")
  );

  const isGoogleAuth = isGovMailAuth;

  const isNormalAuth = Boolean(currentUser && !isGovMailAuth);

  // Password requirement modal state
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [passwordModalReason, setPasswordModalReason] = useState<"save" | "sign" | "apply" | "account_sign">("sign");
  const [pendingApplyProfile, setPendingApplyProfile] = useState<DtrGeneratorSignatureRecord | null>(null);
  const [modalPasswordInput, setModalPasswordInput] = useState("");
  const [modalPasswordError, setModalPasswordError] = useState("");
  const [showValidationStatusModal, setShowValidationStatusModal] = useState(false);

  // Registered personnel list for Verifying Officer (Supervisor) dropdown (PO, TOD, RD, ARD)
  const [personnelList, setPersonnelList] = useState<any[]>([]);
  const [selectedOfficerOption, setSelectedOfficerOption] = useState<string>("norly-tabo");

  useEffect(() => {
    administrationApi.getAdministrators()
      .then((list) => {
        if (Array.isArray(list)) {
          setPersonnelList(list);
        }
      })
      .catch((err) => {
        console.warn("Could not load administrators list for DTR supervisor dropdown:", err);
      });
  }, []);

  // Filtered supervisor personnel lists by role
  const registeredRd = personnelList.filter(
    (u) => u.role === "Regional Director" || (u.role && u.role.toLowerCase().includes("regional director") && !u.role.toLowerCase().includes("asst"))
  );
  const registeredArd = personnelList.filter(
    (u) => u.role === "Asst. Regional Director" || u.role === "Assistant Regional Director" || (u.role && u.role.toLowerCase().includes("asst"))
  );
  const registeredTod = personnelList.filter(
    (u) => u.role === "OIC Chief - Technical Operations Division" || u.role === "Technical Operations Division" || (u.role && u.role.toLowerCase().includes("technical operations"))
  );
  const registeredPo = personnelList.filter(
    (u) => u.role === "Provincial Officer" || (u.role && u.role.toLowerCase().includes("provincial officer"))
  );
  const registeredHrm = personnelList.filter(
    (u) =>
      u.role &&
      (u.role.toLowerCase().includes("admin") ||
        u.role.toLowerCase().includes("hrm") ||
        u.role.toLowerCase().includes("human resource")) &&
      u.role !== "Super Admin"
  );

  const handleSelectSupervisorOption = (val: string) => {
    setSelectedOfficerOption(val);
    if (!val || val === "custom") return;

    if (val === "norly-tabo") {
      setConfig((prev) => ({
        ...prev,
        supervisorName: "NORLY A. TABO",
        supervisorTitle: "OIC Chief - Technical Operations Division",
      }));
      return;
    }

    if (val.startsWith("u-")) {
      const uId = val.replace("u-", "");
      const found = personnelList.find((p) => String(p.id) === uId);
      if (found) {
        setConfig((prev) => ({
          ...prev,
          supervisorName: found.name,
          supervisorTitle: found.role || "Officer in Charge",
        }));
      }
      return;
    }

    if (val.startsWith("po-")) {
      const provName = val.replace("po-", "").replace(/-/g, " ").toUpperCase();
      setConfig((prev) => ({
        ...prev,
        supervisorName: "Provincial Officer",
        supervisorTitle: `Provincial Officer - ${provName}`,
      }));
      return;
    }

    if (val === "default-rd") {
      setConfig((prev) => ({
        ...prev,
        supervisorName: "Regional Director",
        supervisorTitle: "Regional Director - DICT Region V",
      }));
      return;
    }

    if (val === "default-ard") {
      setConfig((prev) => ({
        ...prev,
        supervisorName: "Asst. Regional Director",
        supervisorTitle: "Assistant Regional Director - DICT Region V",
      }));
      return;
    }
  };

  // Load signature profiles from Turso (STRICT USER ISOLATION)
  const loadSignatureProfiles = async () => {
    try {
      const user = getCurrentUser();
      if (!user || !user.id) {
        setSignatureProfiles([]);
        return;
      }

      // Query database ONLY for the active user's signature profile
      const records = await dtrGeneratorApi.getRecords({
        user_Id: String(user.id),
      });
      setSignatureProfiles(records);

      // Auto-load and bind active user's own profile if available and not yet manually loaded
      const userProfile = records.find(
        (r) => r.user_Id === String(user.id) || r.id === `dtr-sig-${user.id}`
      ) || records[0];

      if (userProfile && !p12File && !signatureImage) {
        let activeProfile = userProfile;
        if (!activeProfile.p12 && !activeProfile.p12R2Key && (activeProfile.hasP12 || activeProfile.p12_filename)) {
          const fullRecord = await dtrGeneratorApi.getRecord(activeProfile.id);
          if (fullRecord) activeProfile = fullRecord;
        }
        setSelectedProfileId(activeProfile.id);
        setSelectedUserId(String(user.id));
        const resolvedSig = activeProfile.signatureUrl || activeProfile.image_digiSigned || null;
        if (resolvedSig) {
          setSignatureImage(resolvedSig);
        }
        setSignatureR2Key(activeProfile.signatureR2Key ?? null);
        setP12R2Key(activeProfile.p12R2Key ?? null);
        setSignatureCleared(false);
        if ((activeProfile.p12 || activeProfile.p12R2Key || activeProfile.hasP12) && activeProfile.p12_filename) {
          setP12File({
            name: activeProfile.p12_filename,
            size: activeProfile.p12_filesize || 0,
            base64: activeProfile.p12 || "",
          });

          if (activeProfile.hasP12Password) {
            setIsP12Unlocked(true);
            setIsP12PasswordSaved(true);
            dtrGeneratorApi.getP12Identity({
              profileId: activeProfile.id,
              user_Id: String(user.id),
            }).then((idRes) => {
              if (idRes.success && idRes.identity) {
                setP12SignerIdentity(idRes.identity);
              }
            }).catch(() => { });
          } else {
            setIsP12PasswordSaved(false);
          }
        }
      }
    } catch (err) {
      console.warn("Failed to load signature profiles:", err);
    }
  };

  // Helper to reliably resolve active user's ID
  const resolveCurrentUserId = (empName?: string): string => {
    const user = currentUser || getCurrentUser();
    if (user?.id) return String(user.id);
    if (selectedUserId) return String(selectedUserId);
    const targetName = (empName || config.employeeName || user?.name || "").trim();
    if (targetName) {
      const matchedP = personnelList.find((p) => matchNames(p.name, targetName));
      if (matchedP && matchedP.id) return String(matchedP.id);
      const matchedS = savedUserSetups.find((s) => matchNames(s.employeeName || s.employee_name, targetName));
      if (matchedS && (matchedS.userId || matchedS.user_id)) return String(matchedS.userId || matchedS.user_id);
    }
    return `usr-${Date.now()}`;
  };

  // Load saved user setups from Turso on mount and auto-fill for current user
  const loadSavedUserSetups = async () => {
    try {
      const setups = await dtrUserSetupApi.getAllSetups();
      setSavedUserSetups(setups);

      const user = getCurrentUser();
      if (user) {
        let matched = setups.find(
          (s) => (user.id && (s.userId === String(user.id) || s.user_id === String(user.id))) || matchNames(s.employeeName || s.employee_name, user.name)
        );

        if (matched && !(matched.otcPassword || matched.otc_password) && (matched.hasOtcPassword || matched.otcUsername || matched.otc_username)) {
          const fullSetup = await dtrUserSetupApi.getSetup(String(matched.userId || matched.user_id || matched.id));
          if (fullSetup) matched = fullSetup;
        } else if (!matched && user.id) {
          matched = (await dtrUserSetupApi.getSetup(String(user.id))) || undefined;
        }

        if (matched) {
          setConfig((prev) => ({
            ...prev,
            employeeName: matched!.employeeName || matched!.employee_name || prev.employeeName,
            province: matched!.province || prev.province,
            supervisorName: matched!.supervisorName || matched!.supervisor_name || prev.supervisorName,
            supervisorTitle: matched!.supervisorTitle || matched!.supervisor_title || prev.supervisorTitle,
            regularHours: matched!.regularHours || matched!.regular_hours || prev.regularHours,
            saturdayHours: matched!.saturdayHours || matched!.saturday_hours || prev.saturdayHours,
          }));
          if (matched.selectedOfficerOption || matched.selected_officer_option) {
            setSelectedOfficerOption(matched.selectedOfficerOption || matched.selected_officer_option);
          }
          if (matched.otcUsername || matched.otc_username) {
            setOtcUsername(matched.otcUsername || matched.otc_username);
            if (matched.otcPassword || matched.otc_password) {
              setOtcPassword(matched.otcPassword || matched.otc_password);
            }
            setIsOtcConnected(true);
            setIsOtcHidden(true);
            localStorage.setItem("dict_otc_hidden", "true");
          }
          setSelectedSavedSetupId(matched.id || `setup-${matched.userId}`);
        } else if (user.name) {
          setConfig((prev) => ({
            ...prev,
            employeeName: prev.employeeName === "PERSONNEL" ? user.name : prev.employeeName,
          }));
        }
      }
    } catch (err) {
      console.warn("Could not load saved user setups:", err);
    }
  };

  const handleSaveUserSetup = async () => {
    const user = currentUser || getCurrentUser();
    const employeeName = (config.employeeName || user?.name || "").trim();

    if (!employeeName || employeeName === "PERSONNEL") {
      showNotification("⚠️ Please enter a valid Employee Full Name before saving your setup.");
      return;
    }

    const userId = resolveCurrentUserId(employeeName);

    setIsSavingUserSetup(true);
    try {
      // If Open Time Clock username is provided, verify credentials first before saving to Turso
      if (otcUsername.trim()) {
        const verifyRes = await openTimeClockApi.verifyAccount(otcUsername.trim(), otcPassword, employeeName);
        const isNetErr = Boolean(isOtcNetworkError(verifyRes));
        if (!verifyRes.success && !isNetErr) {
          setIsOtcConnected(false);
          setIsOtcHidden(false); // Keep credentials fields visible for user to edit
          setOtcDialogData({
            success: false,
            isNetworkError: false,
            employeeName: employeeName,
            userName: otcUsername.trim(),
            totalPunches: 0,
            scope: "",
            message: formatOtcErrorMessage(verifyRes.error || `Invalid credentials for Open Time Clock account "${otcUsername.trim()}".`, false),
            error: formatOtcErrorMessage(verifyRes.error || "Incorrect username or password. Please verify your Open Time Clock credentials.", false),
          });
          setShowOtcDialog(true);
          showNotification(verifyRes.error || "❌ Incorrect Open Time Clock credentials. Setup was NOT saved to Turso.");
          setIsSavingUserSetup(false);
          return; // STOP! DO NOT PROCEED TO SAVE TO TURSO!
        } else if (!verifyRes.success && isNetErr) {
          showNotification("⚠️ Network offline: Profile saved, Open Time Clock verification deferred.");
        }
      }

      const res = await dtrUserSetupApi.saveSetup({
        userId,
        employeeName,
        province: config.province,
        supervisorName: config.supervisorName,
        supervisorTitle: config.supervisorTitle,
        selectedOfficerOption,
        regularHours: config.regularHours,
        saturdayHours: config.saturdayHours,
        periodText: config.periodText,
        otcUsername: otcUsername.trim() || undefined,
        otcPassword: otcPassword.trim() || undefined,
      });

      if (res.success && res.setup) {
        showNotification(`✓ Saved setup and linked Open Time Clock account for "${employeeName}" in Turso!`);
        setIsOtcHidden(true);
        localStorage.setItem("dict_otc_hidden", "true");
        if (otcUsername.trim()) {
          setIsOtcConnected(true);
        }
        const updatedList = await dtrUserSetupApi.getAllSetups();
        setSavedUserSetups(updatedList);
        setSelectedSavedSetupId(res.setup.id || `setup-${userId}`);
      } else {
        showNotification(`⚠️ Failed to save setup: ${res.error || "Unknown error"}`);
      }
    } catch (err: any) {
      showNotification(`⚠️ Error saving setup: ${err.message || "Failed"}`);
    } finally {
      setIsSavingUserSetup(false);
    }
  };

  const handleSelectSavedSetup = async (setupIdOrUserId: string) => {
    if (!setupIdOrUserId) return;
    setIsLoadingUserSetup(true);
    try {
      let setup = savedUserSetups.find(
        (s) => s.id === setupIdOrUserId || s.userId === setupIdOrUserId || s.user_id === setupIdOrUserId
      );
      if (!setup || (!(setup.otcPassword || setup.otc_password) && (setup.hasOtcPassword || setup.otcUsername || setup.otc_username))) {
        const fullSetup = await dtrUserSetupApi.getSetup(setup?.userId || setup?.user_id || setupIdOrUserId);
        if (fullSetup) setup = fullSetup;
      }
      if (setup) {
        setConfig((prev) => ({
          ...prev,
          employeeName: setup!.employeeName || setup!.employee_name || prev.employeeName,
          province: setup!.province || prev.province,
          supervisorName: setup!.supervisorName || setup!.supervisor_name || prev.supervisorName,
          supervisorTitle: setup!.supervisorTitle || setup!.supervisor_title || prev.supervisorTitle,
          regularHours: setup!.regularHours || setup!.regular_hours || prev.regularHours,
          saturdayHours: setup!.saturdayHours || setup!.saturday_hours || prev.saturdayHours,
        }));
        if (setup.selectedOfficerOption || setup.selected_officer_option) {
          setSelectedOfficerOption(setup.selectedOfficerOption || setup.selected_officer_option);
        }
        if (setup.otcUsername || setup.otc_username) {
          setOtcUsername(setup.otcUsername || setup.otc_username);
          if (setup.otcPassword || setup.otc_password) {
            setOtcPassword(setup.otcPassword || setup.otc_password);
          }
          setIsOtcConnected(true);
          setIsOtcHidden(true);
          localStorage.setItem("dict_otc_hidden", "true");
        }
        setSelectedSavedSetupId(setup.id || `setup-${setup.userId}`);
        showNotification(`✓ Loaded setup for "${setup.employeeName || setup.employee_name}" from Turso!`);
      }
    } catch (err: any) {
      showNotification(`⚠️ Failed to load setup: ${err.message || "Failed"}`);
    } finally {
      setIsLoadingUserSetup(false);
    }
  };

  useEffect(() => {
    loadSignatureProfiles();
    loadSavedUserSetups();
    preloadFonts().catch((err) => console.warn("Failed to preload fonts:", err));
  }, []);

  // Handle .p12 / .pfx file upload (re-upload resets saved password state to prompt entry)
  const handleP12Upload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setPendingP12File(file);
    setP12R2Key(null);
    const reader = new FileReader();
    reader.onload = () => {
      const base64 = reader.result as string;
      setP12File({
        name: file.name,
        size: file.size,
        base64,
      });
      setP12SignerIdentity(null);
      setIsP12Unlocked(false);
      setIsP12PasswordSaved(false);
      setP12Password("");
      setSavePasswordToDb(true);
      // Immediately prompt for password to inspect and extract registered certificate identity
      setPasswordModalReason("unlock");
      setModalPasswordInput("");
      setModalPasswordError("");
      setShowPasswordModal(true);
    };
    reader.readAsDataURL(file);
  };

  // Handle digital signature image upload (PNG / JPEG / WEBP only; SVG rejected by R2 signatures folder)
  const handleSignatureImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const allowedMimes = ["image/png", "image/jpeg", "image/webp"];
    if (!allowedMimes.includes(file.type)) {
      showNotification("⚠️ Unsupported signature format. Please upload a PNG, JPG, or WEBP image.");
      e.target.value = "";
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      showNotification("⚠️ Signature image exceeds 5 MB limit.");
      e.target.value = "";
      return;
    }
    setPendingSignatureFile(file);
    setSignatureR2Key(null);
    setSignatureCleared(false);
    const reader = new FileReader();
    reader.onload = () => {
      const base64 = reader.result as string;
      setSignatureImage(base64);
      showNotification("Digital signature image loaded! Click Save Profile to persist to R2.");
    };
    reader.readAsDataURL(file);
  };

  // Save digital signature profile to Turso database (dtr_generator table) + Cloudflare R2
  const handleSaveSignatureProfile = async () => {
    const user = getCurrentUser();
    // Prioritize the actual verified signer name from the P12 certificate!
    const nameToSave = (p12SignerIdentity?.commonName || config.employeeName || user?.name || "PERSONNEL").trim();
    if (!nameToSave) {
      showNotification("Please enter or select Employee Full Name first.");
      return;
    }
    if (!p12File && !p12R2Key && !signatureImage && !signatureR2Key && !signatureCleared) {
      showNotification("Please upload a .p12 certificate file or a digital signature image first.");
      return;
    }

    // If .p12 is attached and no password has been entered yet (and not already saved in DB), require password before saving!
    if ((p12File || p12R2Key) && !p12Password.trim() && !isP12PasswordSaved) {
      setPasswordModalReason("save");
      setModalPasswordInput("");
      setModalPasswordError("");
      setShowPasswordModal(true);
      return;
    }

    proceedSaveSignatureProfile(p12Password);
  };

  const proceedSaveSignatureProfile = async (pwdToSave?: string) => {
    const user = getCurrentUser();
    // Prioritize the verified certificate Common Name (CN) from P12!
    const nameToSave = (p12SignerIdentity?.commonName || config.employeeName || user?.name || "PERSONNEL").trim();
    const targetId = user?.id ? `dtr-sig-${user.id}` : selectedProfileId || undefined;
    const targetUserId = user?.id ? String(user.id) : selectedUserId || undefined;
    setIsSavingSig(true);
    try {
      const effectivePwd = pwdToSave || p12Password;
      let nextP12R2Key = p12R2Key;
      let nextSigR2Key = signatureCleared ? null : signatureR2Key;

      const r2Status = await getR2StorageStatus();
      const needsR2Upload = Boolean(pendingP12File || pendingSignatureFile);
      if (needsR2Upload && !r2Status.configured) {
        throw new R2StorageClientError(
          r2Status.missingVars.length > 0
            ? `Cloudflare R2 storage is not configured (missing: ${r2Status.missingVars.join(", ")})`
            : "Cloudflare R2 storage is not configured",
          503,
          r2Status.missingVars
        );
      }

      if (pendingP12File) {
        const putP12 = await uploadFileToR2(pendingP12File, {
          folder: "p12",
          filename: pendingP12File.name,
          entityId: targetUserId || targetId,
        });
        nextP12R2Key = putP12.key;
        setP12R2Key(putP12.key);
        setPendingP12File(null);
      }

      if (pendingSignatureFile && !signatureCleared) {
        const putSig = await uploadFileToR2(pendingSignatureFile, {
          folder: "signatures",
          filename: pendingSignatureFile.name,
          entityId: targetUserId || targetId,
        });
        nextSigR2Key = putSig.key;
        setSignatureR2Key(putSig.key);
        setPendingSignatureFile(null);
      }

      const useR2 = Boolean(nextP12R2Key || nextSigR2Key || r2Status.configured);
      const res = await dtrGeneratorApi.saveSignatureProfile({
        id: targetId,
        user_Id: targetUserId,
        Name: nameToSave,
        ...(nextP12R2Key
          ? { p12R2Key: nextP12R2Key }
          : { p12: p12File?.base64 || undefined }),
        p12_filename: p12File?.name,
        p12_filesize: p12File?.size,
        p12_password: (savePasswordToDb || pwdToSave) && effectivePwd ? effectivePwd : undefined,
        ...(signatureCleared
          ? { clear_signature: true, signatureR2Key: null }
          : nextSigR2Key
          ? { signatureR2Key: nextSigR2Key }
          : { image_digiSigned: signatureImage }),
        ...(useR2 ? { storageProvider: "r2" as const } : {}),
      });

      if (res.success) {
        setSignatureCleared(false);
        showNotification(`✅ Digital signature profile for "${nameToSave}" saved to R2 & linked to your account!`);
        if (effectivePwd || savePasswordToDb) {
          setIsP12Unlocked(true);
          setIsP12PasswordSaved(true);
          setP12Password("");
        }
        setShowPasswordModal(false);
        await loadSignatureProfiles();
      } else {
        showNotification(`⚠️ Error saving signature profile: ${res.error}`);
      }
    } catch (err: any) {
      showNotification(`⚠️ Error saving signature profile: ${err?.message || "Upload failed"}`);
    } finally {
      setIsSavingSig(false);
    }
  };

  // Trigger vector PDF download (Supports generating WITH or WITHOUT .p12 digital signature)
  const handleRequestPdfExport = async () => {
    // Determine whether an actual .p12 certificate is loaded in memory or saved in user's profile
    const isCurrentUserTheEmployee = matchNames(currentUser?.name, config.employeeName);
    const matchedProfile = signatureProfiles.find(
      (p) =>
        matchNames(p.Name, config.employeeName) ||
        (selectedProfileId && p.id === selectedProfileId) ||
        (selectedUserId && p.user_Id === selectedUserId) ||
        (isCurrentUserTheEmployee && currentUser?.id && p.user_Id === String(currentUser.id))
    );

    const hasP12Keystore = Boolean(p12File?.base64 || p12File?.name || (matchedProfile && (matchedProfile.hasP12 || matchedProfile.p12_filename)));
    const hasDbPassword = Boolean(matchedProfile?.hasP12Password || isP12PasswordSaved);

    // =========================================================================
    // SCENARIO 1: NO .P12 KEYSTORE -> INSTANT CLEAN CS FORM 48 VECTOR PDF
    // Users WITHOUT a .p12 can freely export authentic CS Form 48 vector PDFs
    // (with or without signature image, official manual signature line).
    // No password prompt required!
    // =========================================================================
    if (!hasP12Keystore) {
      try {
        await downloadDtrVectorPdf(
          config,
          rows,
          signatureImage,
          false, // hasP12 = false
          null   // p12Options = null
        );
        showNotification("✓ Generated Civil Service Form 48 vector PDF (Standard / Manual Mode)!");
        return;
      } catch (err: any) {
        console.error("PDF Export error:", err);
        showNotification(`⚠️ PDF Generation Failed: ${err.message || "Error creating document"}`);
        return;
      }
    }

    // =========================================================================
    // SCENARIO 2: USER HAS .P12 KEYSTORE -> PNPKI CRYPTOGRAPHIC DIGITAL SIGNING
    // =========================================================================
    // Rule 1: GovMail / Google Account (GovMail SSO / Google Auth)
    // Once authenticated via GovMail or Google, GovMail users do NOT need to enter any account password!
    if (isGovMailAuth) {
      if (hasDbPassword || isP12Unlocked || p12Password.trim()) {
        const p12Options = {
          profileId: selectedProfileId || matchedProfile?.id || (currentUser?.id ? `dtr-sig-${currentUser.id}` : undefined),
          user_Id: selectedUserId || matchedProfile?.user_Id || (currentUser?.id ? String(currentUser.id) : undefined),
          p12Base64: p12File?.base64 || undefined,
          p12Password: p12Password || undefined,
          isGoogleAuth: true,
          signerName: p12SignerIdentity?.commonName,
          signerRole: "employee" as const,
        };

        try {
          await downloadDtrVectorPdf(
            config,
            rows,
            signatureImage,
            true,
            p12Options
          );
          showNotification("✓ GovMail authenticated! Digitally signed & exported DTR vector PDF.");
          return;
        } catch (err: any) {
          console.error("PDF Export error:", err);
          showNotification(`⚠️ Signing Failed: ${err.message || "Invalid certificate"}`);
          return;
        }
      } else {
        // If a newly uploaded raw .p12 file is not yet unlocked and has no saved password,
        // prompt for certificate keystore password/PIN (NOT account password)
        setPasswordModalReason("sign");
        setModalPasswordInput("");
        setModalPasswordError("");
        setShowPasswordModal(true);
        return;
      }
    }

    // Rule 2: Normal Account (Email + Password) - Only for non-GovMail local accounts
    if (isNormalAuth) {
      setPasswordModalReason("account_sign");
      setModalPasswordInput("");
      setModalPasswordError("");
      setShowPasswordModal(true);
      return;
    }

    // Rule 3: Guest / Unregistered user with .p12 needing password
    if (!hasDbPassword && !isP12Unlocked && !p12Password.trim()) {
      setPasswordModalReason("sign");
      setModalPasswordInput("");
      setModalPasswordError("");
      setShowPasswordModal(true);
      return;
    }

    const p12Options = {
      profileId: selectedProfileId || (selectedUserId ? `dtr-sig-${selectedUserId}` : undefined),
      user_Id: selectedUserId || (currentUser?.id ? String(currentUser.id) : undefined),
      p12Base64: p12File?.base64 || undefined,
      p12Password: p12Password || undefined,
      isGoogleAuth,
      signerName: p12SignerIdentity?.commonName,
      signerRole: "employee" as const,
    };

    try {
      await downloadDtrVectorPdf(
        config,
        rows,
        signatureImage,
        true,
        p12Options
      );
      showNotification("✓ Generated authentic vector PDF! Digitally signed with PNPKI .p12 certificate.");
    } catch (err: any) {
      console.error("PDF Export error:", err);
      if (err.message && (err.message.includes("password") || err.message.includes("MAC") || err.message.includes("Private Key"))) {
        setPasswordModalReason("sign");
        setModalPasswordInput("");
        setModalPasswordError(err.message);
        setShowPasswordModal(true);
      } else {
        showNotification(`⚠️ Signing Failed: ${err.message || "Invalid certificate or password"}`);
      }
    }
  };

  // Confirm password in modal
  const handleConfirmPasswordModal = async () => {
    if (!modalPasswordInput.trim()) {
      setModalPasswordError(
        passwordModalReason === "account_sign"
          ? "Account login password is required to authorize signing."
          : "Password / PIN is required to unlock this PNPKI .p12 keystore."
      );
      return;
    }

    // Handle normal account password signing
    if (passwordModalReason === "account_sign") {
      const isCurrentUserTheEmployee = matchNames(currentUser?.name, config.employeeName);
      const matchedProfile = signatureProfiles.find(
        (p) =>
          matchNames(p.Name, config.employeeName) ||
          (selectedProfileId && p.id === selectedProfileId) ||
          (selectedUserId && p.user_Id === selectedUserId) ||
          (isCurrentUserTheEmployee && currentUser?.id && p.user_Id === String(currentUser.id))
      );
      const hasP12Keystore = Boolean(p12File?.base64 || p12File?.name || (matchedProfile && (matchedProfile.hasP12 || matchedProfile.p12_filename)));

      const p12Options = hasP12Keystore
        ? {
          profileId: selectedProfileId || matchedProfile?.id || (currentUser?.id ? `dtr-sig-${currentUser.id}` : undefined),
          user_Id: selectedUserId || matchedProfile?.user_Id || (currentUser?.id ? String(currentUser.id) : undefined),
          p12Base64: p12File?.base64 || undefined,
          account_password: modalPasswordInput,
          isGoogleAuth: false,
          signerName: p12SignerIdentity?.commonName,
          signerRole: "employee" as const,
        }
        : null;

      try {
        await downloadDtrVectorPdf(
          config,
          rows,
          signatureImage,
          hasP12Keystore,
          p12Options
        );
        setShowPasswordModal(false);
        setModalPasswordInput("");
        showNotification("✓ Account authorized! Digitally signed & exported DTR vector PDF.");
      } catch (err: any) {
        console.error("Account sign error:", err);
        setModalPasswordError(err.message || "Incorrect account password. Please enter your valid web login password.");
      }
      return;
    }

    // Validate password and inspect identity from certificate
    let inspectedCertName: string | undefined;
    const hasP12Source = Boolean(p12File?.base64 || p12File?.name || pendingApplyProfile?.p12 || pendingApplyProfile?.hasP12 || selectedProfileId || selectedUserId);

    if (hasP12Source) {
      const idRes = await dtrGeneratorApi.getP12Identity({
        p12: p12File?.base64 || undefined,
        p12_password: modalPasswordInput,
        profileId: pendingApplyProfile?.id || selectedProfileId,
        user_Id: pendingApplyProfile?.user_Id || selectedUserId,
      });

      if (!idRes.success || !idRes.identity) {
        setModalPasswordError(idRes.error || "Incorrect password / PIN for this .p12 keystore. Please try again.");
        return;
      }

      setP12SignerIdentity(idRes.identity);
      inspectedCertName = idRes.identity.commonName;
    }

    setP12Password(modalPasswordInput);
    setIsP12Unlocked(true);
    setShowPasswordModal(false);

    if (passwordModalReason === "unlock" || passwordModalReason === "apply") {
      const certSigner = inspectedCertName || p12SignerIdentity?.commonName || pendingApplyProfile?.Name || config.employeeName;
      showNotification(`✓ PNPKI .p12 unlocked & verified (Signer: ${certSigner})!`);
      setPendingApplyProfile(null);
    } else if (passwordModalReason === "save") {
      proceedSaveSignatureProfile(modalPasswordInput);
    } else {
      const p12Options = (p12File || selectedProfileId || selectedUserId)
        ? {
          profileId: selectedProfileId || (selectedUserId ? `dtr-sig-${selectedUserId}` : undefined),
          user_Id: selectedUserId || undefined,
          p12Base64: p12File?.base64 || undefined,
          p12Password: modalPasswordInput,
          signerName: inspectedCertName || p12SignerIdentity?.commonName,
          signerRole: "employee" as const,
        }
        : null;

      try {
        await downloadDtrVectorPdf(
          config,
          rows,
          signatureImage,
          Boolean(p12File?.base64 || p12File?.name || selectedProfileId || selectedUserId),
          p12Options
        );
        showNotification("✓ PNPKI .p12 Keystore unlocked! Generated digitally signed vector PDF.");
      } catch (err: any) {
        console.error("PDF Export error:", err);
        showNotification(`⚠️ Signing Failed: ${err.message || "Invalid certificate or password"}`);
      }
    }
  };

  // Apply a saved signature profile from Turso
  const handleApplySavedProfile = async (initialProfile: DtrGeneratorSignatureRecord) => {
    let profile = initialProfile;
    if (!profile.p12 && !profile.p12R2Key && (profile.hasP12 || profile.p12_filename)) {
      const fullRecord = await dtrGeneratorApi.getRecord(profile.id);
      if (fullRecord) profile = fullRecord;
    }
    setSelectedProfileId(profile.id);
    if (profile.Name) {
      setConfig((prev) => ({ ...prev, employeeName: profile.Name }));
    }
    if (profile.user_Id) {
      setSelectedUserId(profile.user_Id);
    } else {
      setSelectedUserId("");
    }
    const resolvedSig = profile.signatureUrl || profile.image_digiSigned || null;
    if (resolvedSig) {
      setSignatureImage(resolvedSig);
    }
    setSignatureR2Key(profile.signatureR2Key ?? null);
    setP12R2Key(profile.p12R2Key ?? null);
    setPendingP12File(null);
    setPendingSignatureFile(null);
    setSignatureCleared(false);
    if ((profile.p12 || profile.p12R2Key || profile.hasP12) && profile.p12_filename) {
      setP12File({
        name: profile.p12_filename,
        size: profile.p12_filesize || 0,
        base64: profile.p12 || "",
      });

      // If password was saved in Turso DB, auto-unlock and fetch certificate identity seamlessly
      if (profile.hasP12Password) {
        setIsP12Unlocked(true);
        setIsP12PasswordSaved(true);
        setP12Password("");
        try {
          const idRes = await dtrGeneratorApi.getP12Identity({
            profileId: profile.id,
            user_Id: profile.user_Id,
          });
          if (idRes.success && idRes.identity) {
            setP12SignerIdentity(idRes.identity);
            showNotification(`✅ Applied PNPKI profile for ${profile.Name} (Signer: ${idRes.identity.commonName})!`);
            return;
          }
        } catch (e) {
          console.warn("Could not pre-fetch identity for saved profile:", e);
        }
        showNotification(`✅ Applied saved PNPKI profile for ${profile.Name} (Keystore unlocked)!`);
        return;
      }

      // If no password saved in DB, staged for signing
      setIsP12Unlocked(false);
      setIsP12PasswordSaved(false);
      setP12SignerIdentity(null);
      showNotification(`✅ Applied profile for ${profile.Name}.`);
      return;
    }
    showNotification(`✅ Applied digital signature profile for ${profile.Name}!`);
  };

  // Delete .p12 certificate from active state and database profile
  const handleDeleteP12Certificate = async () => {
    const user = getCurrentUser();
    setP12File(null);
    setP12R2Key(null);
    setPendingP12File(null);
    setP12Password("");
    setIsP12Unlocked(false);
    setIsP12PasswordSaved(false);
    setP12SignerIdentity(null);

    const targetId = selectedProfileId || (user?.id ? `dtr-sig-${user.id}` : undefined);
    const targetUserId = selectedUserId || (user?.id ? String(user.id) : undefined);

    if (targetId || targetUserId) {
      try {
        await dtrGeneratorApi.saveSignatureProfile({
          id: targetId,
          user_Id: targetUserId,
          Name: config.employeeName || user?.name || "PERSONNEL",
          p12: null,
          p12_filename: null,
          p12_filesize: 0,
          p12_password: null,
          clear_p12: true,
          ...(signatureCleared
            ? { clear_signature: true, signatureR2Key: null }
            : signatureR2Key
            ? { signatureR2Key }
            : { image_digiSigned: signatureImage || null }),
        });
        await loadSignatureProfiles();
      } catch (err) {
        console.warn("Could not remove .p12 from database:", err);
      }
    }

    showNotification("Deleted .p12 certificate from profile and database. Upload re-enabled.");
  };

  // Delete signature profile from Turso
  const handleDeleteSavedProfile = async (id: string, name: string) => {
    if (!window.confirm(`Are you sure you want to delete signature profile for "${name}" from Turso?`)) return;
    const ok = await dtrGeneratorApi.deleteRecord(id);
    if (ok) {
      if (selectedProfileId === id || selectedUserId === id.replace(/^dtr-sig-/, "")) {
        setP12File(null);
        setP12Password("");
        setIsP12Unlocked(false);
        setIsP12PasswordSaved(false);
        setP12SignerIdentity(null);
        setSelectedProfileId("");
      }
      showNotification(`Deleted signature profile for "${name}".`);
      await loadSignatureProfiles();
    }
  };

  const showNotification = (msg: string) => {
    setNotification(msg);
    setTimeout(() => setNotification(null), 8000);
  };

  // Update Period text when month, year, or scope changes (Full 1-30 day, 1st Half, or 2nd Half)
  const handleMonthYearChange = (newMonth: number, newYear: number, newScope: "full" | "first-half" | "second-half") => {
    const resolvedScope: "full" | "first-half" | "second-half" = newScope;
    const mName = MONTH_NAMES[newMonth].toUpperCase();
    const daysInMonth = new Date(newYear, newMonth + 1, 0).getDate();
    const pText = resolvedScope === "full"
      ? `${mName} 01-${daysInMonth}, ${newYear}`
      : resolvedScope === "first-half"
      ? `${mName} 01-15, ${newYear}`
      : `${mName} 16-${daysInMonth}, ${newYear}`;

    setConfig((prev) => ({
      ...prev,
      month: newMonth,
      year: newYear,
      scope: resolvedScope,
      periodText: pText,
    }));

    // Auto-update smart tags and cleanly blank out-of-scope days
    setRows((prev) => autoFillWeekendsAndHolidays(prev, newMonth, newYear, resolvedScope, scheduleSetting || undefined));

    // Automatically fetch and place time in/out in Form 48 whenever scope, month, or year changes
    if (otcUsername.trim() || isOtcConnected) {
      handleOtcLoginAndFetch(resolvedScope, newMonth, newYear, true);
    }
  };

  // Open Time Clock Cloud API Login & Fetch Handler
  const handleOtcLoginAndFetch = async (
    scopeOverride?: "full" | "first-half" | "second-half",
    monthOverride?: number,
    yearOverride?: number,
    silentModal: boolean = false
  ) => {
    let userQuery = otcUsername.trim();
    if (!userQuery && config.employeeName.trim() && config.employeeName.trim().toUpperCase() !== "PERSONNEL") {
      userQuery = config.employeeName.trim();
    }
    if (!userQuery && currentUser?.email) {
      userQuery = currentUser.email.trim();
    }
    if (!userQuery && currentUser?.name && currentUser.name.toUpperCase() !== "PERSONNEL") {
      userQuery = currentUser.name.trim();
    }

    if (!userQuery || userQuery.toUpperCase() === "PERSONNEL") {
      if (!silentModal) {
        showNotification("⚠️ Please enter your Open Time Clock Username (e.g. Ace M.) or Employee Name.");
      }
      return;
    }

    if (rememberOtcCreds) {
      if (otcUsername.trim()) localStorage.setItem("dict_otc_username", otcUsername.trim());
      if (otcPassword) localStorage.setItem("dict_otc_password", otcPassword);
    }

    setIsOtcFetching(true);
    try {
      // Step 1: Verify username / account against Open Time Clock
      const verifyRes = await openTimeClockApi.verifyAccount(userQuery, otcPassword, config.employeeName.trim() || undefined);

      if (!verifyRes.success) {
        const isNetErr = Boolean(isOtcNetworkError(verifyRes));
        setIsOtcConnected(false);
        setOtcDialogData({
          success: false,
          isNetworkError: isNetErr,
          employeeName: userQuery,
          userName: userQuery,
          totalPunches: 0,
          scope: "",
          message: formatOtcErrorMessage(verifyRes.error || (isNetErr ? "Unable to connect to Open Time Clock synchronization service." : `Invalid account "${userQuery}". Please check your Open Time Clock username.`), isNetErr),
          error: formatOtcErrorMessage(verifyRes.error || (isNetErr ? "Connection to Open Time Clock timed out or could not be established." : "User account not found in Open Time Clock (Company ID: 94324)."), isNetErr),
        });
        if (!silentModal) {
          setShowOtcDialog(true);
        }
        showNotification(formatOtcErrorMessage(verifyRes.error || (isNetErr ? "⚠️ Could not connect to Open Time Clock service." : "❌ Invalid Open Time Clock username or credentials."), isNetErr));
        return;
      }

      setIsOtcConnected(true);

      if (verifyRes.employeeName && verifyRes.employeeName !== "ALL USERS") {
        setConfig((prev) => ({
          ...prev,
          employeeName: verifyRes.employeeName!,
        }));
      }

      if (verifyRes.userName && !otcUsername.trim()) {
        setOtcUsername(verifyRes.userName);
        if (rememberOtcCreds) {
          localStorage.setItem("dict_otc_username", verifyRes.userName);
        }
      }

      // Step 2: Fetch Punches for active period & scope
      const activeScope = scopeOverride || config.scope;
      const activeMonth = monthOverride !== undefined ? monthOverride : config.month;
      const activeYear = yearOverride !== undefined ? yearOverride : config.year;

      const res = await openTimeClockApi.fetchTimeCards({
        username: otcUsername.trim() || verifyRes.userName,
        password: otcPassword,
        month: activeMonth,
        year: activeYear,
        scope: activeScope,
        employeeName: verifyRes.employeeName || config.employeeName.trim() || undefined,
      });

      if (res.success && res.rows && res.rows.length > 0) {
        // Apply schedule-based smart tags (e.g. non-working day tags for weekends and 4-day workweek) to empty days
        const updatedRows: DtrRow[] = autoFillWeekendsAndHolidays(
          res.rows as DtrRow[],
          activeMonth,
          activeYear,
          activeScope,
          scheduleSetting || undefined
        );

        setRows(updatedRows);

        const effectiveEmpName = res.employeeName || verifyRes.employeeName || userQuery;
        const effectiveUserName = res.userName || verifyRes.userName || userQuery;

        if (effectiveEmpName && effectiveEmpName !== "ALL USERS") {
          setConfig((prev) => ({
            ...prev,
            employeeName: effectiveEmpName,
          }));
        }

        const scopeLabel =
          activeScope === "full"
            ? "Full Month (1-31)"
            : activeScope === "first-half"
            ? "1st Half (1-15)"
            : "2nd Half (16-31)";

        setOtcDialogData({
          success: true,
          employeeName: effectiveEmpName,
          userName: effectiveUserName,
          employeeNumber: res.employeeNumber || (verifyRes as any).employeeNumber,
          departmentName: (verifyRes as any).departmentName,
          totalPunches: res.totalPunches || 0,
          scope: scopeLabel,
          message: res.message || `Credentials verified! Synced ${res.totalPunches || 0} time punches.`,
        });

        if (!silentModal) {
          setShowOtcDialog(true);
        }

        showNotification(
          `✅ Open Time Clock: Synced ${res.totalPunches || 0} time punches for ${effectiveEmpName} (${scopeLabel})!`
        );
      } else if (res.success) {
        const effectiveEmpName = verifyRes.employeeName || userQuery;
        const effectiveUserName = verifyRes.userName || userQuery;
        const scopeLabel =
          activeScope === "full"
            ? "Full Month (1-31)"
            : activeScope === "first-half"
            ? "1st Half (1-15)"
            : "2nd Half (16-31)";

        setOtcDialogData({
          success: true,
          employeeName: effectiveEmpName,
          userName: effectiveUserName,
          employeeNumber: (verifyRes as any).employeeNumber,
          departmentName: (verifyRes as any).departmentName,
          totalPunches: 0,
          scope: scopeLabel,
          message: `✓ Credentials verified for ${effectiveEmpName}. (No punches logged in Open Time Clock for ${MONTH_NAMES[activeMonth]} ${activeYear})`,
        });

        if (!silentModal) {
          setShowOtcDialog(true);
        }

        showNotification(
          `✓ Connected to Open Time Clock (${effectiveEmpName}), but 0 punch logs recorded for ${MONTH_NAMES[activeMonth]} ${activeYear}.`
        );
      } else {
        const isNetErr = Boolean(isOtcNetworkError(res));
        const formattedErr = formatOtcErrorMessage(res.error, isNetErr);
        setOtcDialogData({
          success: false,
          isNetworkError: isNetErr,
          employeeName: userQuery,
          userName: userQuery,
          totalPunches: 0,
          scope: "",
          message: formattedErr || (isNetErr ? "Unable to connect to Open Time Clock synchronization service." : "Failed to fetch punches."),
          error: formattedErr || "Unable to fetch punches from Open Time Clock.",
        });
        if (!silentModal) {
          setShowOtcDialog(true);
        }
        showNotification(formattedErr || (isNetErr ? "⚠️ Could not connect to Open Time Clock service." : "❌ Failed to fetch punches from Open Time Clock."));
        return;
      }
    } catch (err: any) {
      const isNetErr = Boolean(isOtcNetworkError(err));
      const formattedErr = formatOtcErrorMessage(err?.message, isNetErr);
      if (!silentModal) {
        setOtcDialogData({
          success: false,
          isNetworkError: isNetErr,
          employeeName: userQuery,
          userName: userQuery,
          totalPunches: 0,
          scope: "",
          message: formattedErr || (isNetErr ? "Unable to connect to Open Time Clock synchronization service." : "Failed to connect to Open Time Clock."),
          error: formattedErr || "Open Time Clock service unreachable.",
        });
        setShowOtcDialog(true);
      }
      showNotification(`⚠️ Failed to connect to Open Time Clock: ${formattedErr}`);
    } finally {
      setIsOtcFetching(false);
    }
  };

  // Execute OTC Input Parser
  const handleExecuteParse = () => {
    if (!otcRawText.trim()) {
      showNotification("⚠️ No text detected — paste OTC data into the text box first.");
      return;
    }
    const textLen = otcRawText.trim().split("\n").filter(Boolean).length;
    const result = parseOtcLogStream(otcRawText, rows, config.year, config.scope);

    // Debug to browser console — press F12 → Console to inspect
    console.log("[DTR Parse] Input lines:", textLen, "| Detected days:", result.detectedCount, "| Month:", result.detectedMonth, "| Name:", result.detectedEmployeeName);
    console.log("[DTR Parse] Updated rows:", result.rows.filter(r => r.amArrival || r.pmArrival).map(r => `Day${r.day}: ${r.amArrival}-${r.amDeparture} / ${r.pmArrival}-${r.pmDeparture}`));

    setRows(result.rows);

    let infoMsg = result.detectedCount > 0
      ? `✅ Parsed ${result.detectedCount} day(s) from ${textLen} lines!`
      : `⚠️ Parsed 0 days from ${textLen} lines — check format.`;

    if (result.detectedEmployeeName) {
      setConfig((prev) => ({
        ...prev,
        employeeName: result.detectedEmployeeName!,
      }));
      infoMsg += ` Name: ${result.detectedEmployeeName}.`;
    }

    if (result.detectedMonth !== undefined) {
      handleMonthYearChange(result.detectedMonth, config.year, config.scope);
    }

    showNotification(infoMsg);
  };

  // Apply Holiday / Weekend / Non-Working Day Smart Tags
  const handleApplySmartTags = () => {
    const updated = autoFillWeekendsAndHolidays(rows, config.month, config.year, config.scope, scheduleSetting || undefined);
    setRows(updated);
    showNotification(`Smart tags applied for ${MONTH_NAMES[config.month]} ${config.year} (${scheduleSetting?.scheduleName || "Standard Schedule"})!`);
  };

  // Fill Standard Official Hours (8:00 AM - 12:00 PM, 1:00 PM - 5:00 PM / 10-hr) for active work days
  const handleFillStandardTimes = () => {
    const daysInMonth = new Date(config.year, config.month + 1, 0).getDate();
    const amIn = formatTo12Hour(scheduleSetting?.standardAmArrival || "7:55");
    const amOut = formatTo12Hour(scheduleSetting?.standardAmDeparture || "12:00");
    const pmIn = formatTo12Hour(scheduleSetting?.standardPmArrival || "12:58");
    const pmOut = formatTo12Hour(scheduleSetting?.standardPmDeparture || (scheduleSetting?.hoursPerDay === 10 ? "7:00" : "6:00"));

    const updated = rows.map((row) => {
      if (row.day > daysInMonth) return row;
      if (row.isCustomLabel) return row; // skip weekends & holidays & no-work days

      return {
        ...row,
        amArrival: amIn,
        amDeparture: amOut,
        pmArrival: pmIn,
        pmDeparture: pmOut,
        undertimeHours: "",
        undertimeMinutes: "",
      };
    });
    setRows(updated);
    showNotification(`Standard working hours (${scheduleSetting?.regularHoursLabel || "8:00 AM - 5:00 PM"}) filled for active working days!`);
  };

  // Clear All
  const handleClearEntries = () => {
    setRows(createEmptyDtrRows());
    showNotification("All entries cleared.");
  };

  // Direct cell editing
  const handleCellChange = (dayIndex: number, field: keyof DtrRow, value: string) => {
    setRows((prev) => {
      const copy = [...prev];
      copy[dayIndex] = {
        ...copy[dayIndex],
        [field]: value,
      };
      return copy;
    });
  };

  // Toggle Custom Label (e.g. toggle SATURDAY / SUNDAY / LEAVE / NO WORK)
  const handleToggleRowType = (dayIndex: number) => {
    setRows((prev) => {
      const copy = [...prev];
      const current = copy[dayIndex];
      if (current.isCustomLabel) {
        copy[dayIndex] = {
          ...current,
          isCustomLabel: false,
          customLabel: "",
        };
      } else {
        copy[dayIndex] = {
          ...current,
          isCustomLabel: true,
          customLabel: scheduleSetting?.noWorkDayLabel || "NO WORK: 4-DAY WORKWEEK",
          amArrival: "",
          amDeparture: "",
          pmArrival: "",
          pmDeparture: "",
        };
      }
      return copy;
    });
  };

  // Merge a Gate Pass record into CS Form 48
  const handleMergeGatePassToCs48 = (passRecord: GatePassRecord) => {
    const { year, monthIndex, days, controlNo } = passRecord;

    const daysInM = new Date(year, monthIndex + 1, 0).getDate();
    const hasFirstHalf = days.some((d) => d <= 15);
    const hasSecondHalf = days.some((d) => d > 15);
    const resolvedScope: "full" | "first-half" | "second-half" =
      hasFirstHalf && hasSecondHalf ? "full" : hasFirstHalf ? "first-half" : "second-half";
    const periodText =
      resolvedScope === "first-half"
        ? `${MONTH_NAMES[monthIndex].toUpperCase()} 01-15, ${year}`
        : `${MONTH_NAMES[monthIndex].toUpperCase()} 16-${daysInM}, ${year}`;

    setConfig((prev) => ({
      ...prev,
      month: monthIndex,
      year,
      scope: resolvedScope,
      periodText,
    }));

    setRows((prev) => {
      let base = prev;
      if (config.month !== monthIndex || config.year !== year) {
        base = autoFillWeekendsAndHolidays(
          createEmptyDtrRows(),
          monthIndex,
          year,
          resolvedScope,
          scheduleSetting || undefined
        );
      }
      const { updatedRows } = mergeGatePassIntoDtrRows(base, { controlNo, days });
      return updatedRows;
    });

    handleSubModuleChange("generator");
    const dayText = days.length > 1 ? `Days ${days.join(", ")}` : `Day ${days[0]}`;
    showNotification(
      `✓ Gate Pass ${controlNo} automatically merged into CS Form 48 for ${MONTH_NAMES[monthIndex]} ${year} (${dayText})!`
    );
  };

  // Merge multiple Gate Pass records into CS Form 48 simultaneously
  const handleMergeAllGatePassesToCs48 = (passesToMerge?: GatePassRecord[]) => {
    const list = passesToMerge || getGatePassRegistry();
    if (!list || list.length === 0) {
      showNotification("No Gate Passes found in storage to merge.");
      return;
    }

    const matching = list.filter((p) => p.monthIndex === config.month && p.year === config.year);
    const targetPasses = matching.length > 0 ? matching : list;

    const allDays = Array.from(new Set(targetPasses.flatMap((p) => p.days))).sort((a, b) => a - b);
    const hasFirstHalf = allDays.some((d) => d <= 15);
    const hasSecondHalf = allDays.some((d) => d > 15);
    const resolvedScope: "full" | "first-half" | "second-half" =
      hasFirstHalf && hasSecondHalf ? "full" : hasFirstHalf ? "first-half" : "second-half";

    const firstPass = targetPasses[0];
    if (config.month !== firstPass.monthIndex || config.year !== firstPass.year) {
      const daysInM = new Date(firstPass.year, firstPass.monthIndex + 1, 0).getDate();
      const periodText =
        resolvedScope === "first-half"
          ? `${MONTH_NAMES[firstPass.monthIndex].toUpperCase()} 01-15, ${firstPass.year}`
          : `${MONTH_NAMES[firstPass.monthIndex].toUpperCase()} 16-${daysInM}, ${firstPass.year}`;

      setConfig((prev) => ({
        ...prev,
        month: firstPass.monthIndex,
        year: firstPass.year,
        scope: resolvedScope,
        periodText,
      }));
    }

    setRows((prev) => {
      let base = prev;
      if (config.month !== firstPass.monthIndex || config.year !== firstPass.year) {
        base = autoFillWeekendsAndHolidays(
          createEmptyDtrRows(),
          firstPass.monthIndex,
          firstPass.year,
          resolvedScope,
          scheduleSetting || undefined
        );
      }
      const { updatedRows } = mergeAllGatePassesIntoDtrRows(base, targetPasses);
      return updatedRows;
    });

    handleSubModuleChange("generator");
    showNotification(
      `✓ Successfully merged all ${targetPasses.length} Gate Pass(es) (Days: ${allDays.join(", ")}) into CS Form 48!`
    );
  };

  // Automatically check for pending Gate Pass merges or listen to gate pass updates
  useEffect(() => {
    try {
      const allPendingRaw = localStorage.getItem("dict_auto_merge_all_pending");
      if (allPendingRaw) {
        localStorage.removeItem("dict_auto_merge_all_pending");
        const pendingList: GatePassRecord[] = JSON.parse(allPendingRaw);
        if (Array.isArray(pendingList) && pendingList.length > 0) {
          handleMergeAllGatePassesToCs48(pendingList);
          return;
        }
      }

      const pendingRaw = localStorage.getItem("dict_auto_merge_pending");
      if (pendingRaw) {
        localStorage.removeItem("dict_auto_merge_pending");
        const pendingPass: GatePassRecord = JSON.parse(pendingRaw);
        if (pendingPass && pendingPass.controlNo && pendingPass.days) {
          handleMergeGatePassToCs48(pendingPass);
          return;
        }
      }
    } catch {}

    const handleGatePassEvent = (e: any) => {
      const detail: GatePassRecord = e.detail;
      if (detail && detail.controlNo && detail.days) {
        // If it matches currently active month, year, and target employee, auto-merge live!
        if (detail.monthIndex === config.month && detail.year === config.year) {
          const norm = (str: string) => str.toLowerCase().replace(/[^a-z0-9]/g, "");
          const targetEmp = config.employeeName ? norm(config.employeeName) : "";
          const passEmp = detail.requestedByName ? norm(detail.requestedByName) : "";
          if (!targetEmp || !passEmp || passEmp.includes(targetEmp) || targetEmp.includes(passEmp)) {
            setRows((prev) => {
              const { updatedRows } = mergeGatePassIntoDtrRows(prev, {
                controlNo: detail.controlNo,
                days: detail.days,
              });
              return updatedRows;
            });
            showNotification(`✓ Live synced Gate Pass ${detail.controlNo} into CS Form 48!`);
          }
        }
      }
    };

    window.addEventListener("dict_gatepass_updated", handleGatePassEvent);
    return () => {
      window.removeEventListener("dict_gatepass_updated", handleGatePassEvent);
    };
  }, [config.month, config.year, activeSubModule]);

  // Helper to generate/sign CS Form 48 PDF and upload directly to R2 without sending pdfDataUrl through Vercel API
  const generateAndUploadDtrPdf = async (params: {
    fileName: string;
    recordId: string;
    empHasP12: boolean;
    matchedProfile?: DtrGeneratorSignatureRecord;
    hasDbPassword: boolean;
    empSignerName: string;
    userAuditId?: string;
  }): Promise<{
    pdfR2Key: string;
    pdfR2Url?: string | null;
    pdfUrl?: string | null;
    pdfFileSize: string;
    signatureR2Key?: string | null;
    resolvedSignatureDataUrl?: string;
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

    const resolvedSigDataUrl = await resolveImageToDataUrl(signatureImage).catch(
      () => (signatureImage?.startsWith("data:") ? signatureImage : undefined)
    );

    let activeSigR2Key = signatureCleared
      ? null
      : signatureR2Key || params.matchedProfile?.signatureR2Key || null;
    if (!activeSigR2Key && pendingSignatureFile && !signatureCleared) {
      const putSig = await uploadFileToR2(pendingSignatureFile, {
        folder: "signatures",
        filename: pendingSignatureFile.name,
        entityId: params.userAuditId || params.recordId,
      });
      activeSigR2Key = putSig.key;
      setSignatureR2Key(putSig.key);
      setPendingSignatureFile(null);
    }

    let pdfBytes: Uint8Array | undefined;
    let pdfR2Key: string | undefined;
    let pdfR2Url: string | null | undefined;
    let pdfUrl: string | null | undefined;
    let sizeBytes: number | undefined;

    if (
      params.empHasP12 &&
      (p12File?.base64 ||
        p12R2Key ||
        params.matchedProfile?.p12 ||
        params.matchedProfile?.p12R2Key ||
        isGovMailAuth ||
        params.hasDbPassword ||
        p12Password)
    ) {
      try {
        const p12Options = {
          profileId:
            selectedProfileId ||
            params.matchedProfile?.id ||
            (currentUser?.id ? `dtr-sig-${currentUser.id}` : undefined),
          user_Id:
            selectedUserId ||
            params.matchedProfile?.user_Id ||
            (currentUser?.id ? String(currentUser.id) : undefined),
          p12Base64: p12File?.base64 || (params.matchedProfile as any)?.p12,
          p12Password: p12Password || undefined,
          isGoogleAuth: isGovMailAuth || isGoogleAuth,
          signerName: params.empSignerName,
          signerRole: "employee" as const,
          signatureR2Key: activeSigR2Key || undefined,
          uploadToR2: true,
          targetFolder: "dtr-pdfs" as const,
          outputFilename: params.fileName,
        };
        const signedOut = await getSignedDtrVectorPdfBytes(
          {
            ...config,
            status: "Submitted",
            employeeSignatureImage: resolvedSigDataUrl,
            employeeHasP12: true,
            employeeSignerName: params.empSignerName,
            supervisorSignatureImage: undefined,
            supervisorHasP12: false,
          },
          rows,
          resolvedSigDataUrl,
          true,
          p12Options
        );
        pdfBytes = signedOut.bytes;
        pdfR2Key = signedOut.signedR2Key;
        pdfUrl = signedOut.signedPdfUrl ?? null;
        sizeBytes = signedOut.sizeBytes ?? signedOut.bytes.byteLength;
      } catch (e) {
        console.warn("Could not cryptographically sign DTR during R2 storage:", e);
      }
    }

    if (!pdfR2Key) {
      if (!pdfBytes) {
        const { doc } = generateDtrVectorPdf(
          {
            ...config,
            status: "Submitted",
            employeeSignatureImage: resolvedSigDataUrl,
            employeeHasP12: params.empHasP12,
            employeeSignerName: params.empSignerName,
            supervisorSignatureImage: undefined,
            supervisorHasP12: false,
          },
          rows,
          resolvedSigDataUrl,
          params.empHasP12,
          null,
          params.empSignerName
        );
        pdfBytes = new Uint8Array(doc.output("arraybuffer"));
      }
      const putPdf = await uploadBlobToR2(pdfBytes, {
        folder: "dtr-pdfs",
        filename: params.fileName,
        contentType: "application/pdf",
        entityId: params.recordId,
      });
      pdfR2Key = putPdf.key;
      pdfR2Url = putPdf.publicUrl;
      sizeBytes = putPdf.sizeBytes;
    }

    const pdfFileSize = `${Math.max(1, Math.round((sizeBytes || 332800) / 1024))} KB`;
    return {
      pdfR2Key,
      pdfR2Url,
      pdfUrl,
      pdfFileSize,
      signatureR2Key: activeSigR2Key,
      resolvedSignatureDataUrl: resolvedSigDataUrl,
    };
  };

  // Move current generated DTR to Provincial Office (PO) Archive
  const handleMoveToPo = async () => {
    const safeName = (config.employeeName || "PERSONNEL").trim().toUpperCase();
    const metrics = calculateDtrMetrics(rows, scheduleSetting || undefined, config.scope);
    const daysInMonth = new Date(config.year, config.month + 1, 0).getDate();
    const cutoffTag = config.scope === "full" ? `01-${daysInMonth}` : config.scope === "first-half" ? "01-15" : `16-${daysInMonth}`;
    const fileName = `DTR_${safeName.replace(/[^a-zA-Z0-9]/g, "_")}_${MONTH_NAMES[config.month]}_${cutoffTag}_${config.year}.pdf`;

    const selectedProv = config.province || "Regional Office (RO)";
    const isTodSelected = selectedProv === "TOD" || selectedProv.startsWith("TOD");
    const isHrmSelected = selectedProv === "HRM" || selectedProv.startsWith("HRM");
    const targetModule: DtrModuleCategory = isTodSelected ? "TOD" : isHrmSelected ? "HRM" : "PROVINCIAL";

    let targetProvinceTab: ProvincialTab = "Regional Off";
    if (selectedProv === "Regional Office (RO)" || selectedProv === "RO" || isTodSelected || isHrmSelected) {
      targetProvinceTab = "Regional Off";
    } else if (PROVINCIAL_TABS.includes(selectedProv as ProvincialTab)) {
      targetProvinceTab = selectedProv as ProvincialTab;
    }

    const activeUser = getCurrentUser();
    const userAuditId = activeUser?.id || currentUser?.id || "";

    const isCurrentUserTheEmployee = matchNames(currentUser?.name, config.employeeName);
    const matchedProfile = signatureProfiles.find(
      (p) =>
        matchNames(p.Name, config.employeeName) ||
        (selectedProfileId && p.id === selectedProfileId) ||
        (selectedUserId && p.user_Id === selectedUserId) ||
        (isCurrentUserTheEmployee && currentUser?.id && p.user_Id === String(currentUser.id))
    );
    const empHasP12 = Boolean(
      p12File?.base64 ||
        p12R2Key ||
        matchedProfile?.hasP12 ||
        matchedProfile?.p12R2Key ||
        (matchedProfile && (matchedProfile as any).p12)
    );
    const hasDbPassword = Boolean(matchedProfile?.hasP12Password);
    const empSignerName = p12SignerIdentity?.commonName || config.employeeName;
    const recordId = `DTR-${targetModule}-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;

    try {
      const r2Upload = await generateAndUploadDtrPdf({
        fileName,
        recordId,
        empHasP12,
        matchedProfile,
        hasDbPassword,
        empSignerName,
        userAuditId: userAuditId ? String(userAuditId) : undefined,
      });

      await saveDtrRecord({
        id: recordId,
        userId: userAuditId ? String(userAuditId) : undefined,
        employeeName: safeName,
        employeeId: `DICT-R5-${config.year}-${Math.floor(100 + Math.random() * 900)}`,
        position: "Technical Specialist / Engineer",
        employmentStatus: "Regular",
        module: targetModule,
        province: targetModule === "PROVINCIAL" ? targetProvinceTab : undefined,
        sectionDivision: isTodSelected
          ? "Technical Operations Division (TOD)"
          : isHrmSelected
          ? "Human Resource Management (HRM)"
          : targetProvinceTab === "Regional Off"
          ? "Regional Operations (RO)"
          : `${targetProvinceTab} Provincial Office`,
        periodText: config.periodText,
        month: config.month,
        year: config.year,
        scope: config.scope,
        regularHours: config.regularHours,
        saturdayHours: config.saturdayHours,
        supervisorName: config.supervisorName,
        supervisorTitle: config.supervisorTitle,
        totalDaysRendered: metrics.totalDaysRendered,
        totalHoursRendered: metrics.totalHoursRendered,
        undertimeHours: metrics.undertimeHours,
        undertimeMinutes: metrics.undertimeMinutes,
        lateMinutes: metrics.lateMinutes,
        status: "Submitted",
        pdfFileName: fileName,
        pdfFileSize: r2Upload.pdfFileSize,
        pdfR2Key: r2Upload.pdfR2Key,
        pdfR2Url: r2Upload.pdfR2Url ?? null,
        pdfUrl: r2Upload.pdfUrl ?? null,
        storageProvider: "r2",
        hasP12: empHasP12,
        signatureR2Key: r2Upload.signatureR2Key ?? null,
        employeeSignatureR2Key: r2Upload.signatureR2Key ?? null,
        ...(!r2Upload.signatureR2Key && r2Upload.resolvedSignatureDataUrl
          ? {
              signatureImage: r2Upload.resolvedSignatureDataUrl,
              employeeSignatureImage: r2Upload.resolvedSignatureDataUrl,
            }
          : {}),
        employeeHasP12: empHasP12,
        employeeSignerName: p12SignerIdentity?.commonName || config.employeeName,
        supervisorSignatureImage: undefined,
        supervisorHasP12: false,
        signerName: undefined,
        rows: rows,
        remarks: isTodSelected
          ? `Moved to TOD Archive by ${activeUser?.name || "User"}`
          : isHrmSelected
          ? `Moved to HRM Archive by ${activeUser?.name || "User"}`
          : `Moved to ${targetProvinceTab} Provincial Archive by ${activeUser?.name || "User"}`
      });

      refreshCounts();
      if (isTodSelected) {
        setActiveSubModule("tod");
        showNotification(`✓ Moved DTR for "${safeName}" to TOD Module! (Rendered: ${metrics.totalHoursRendered}h • Late: ${metrics.lateMinutes}m)`);
      } else if (isHrmSelected) {
        setActiveSubModule("hrm");
        showNotification(`✓ Moved DTR for "${safeName}" to HRM Module! (Rendered: ${metrics.totalHoursRendered}h • Late: ${metrics.lateMinutes}m)`);
      } else {
        setActiveSubModule("provincial");
        setActiveProvinceTab(targetProvinceTab);
        showNotification(`✓ Moved DTR for "${safeName}" to ${targetProvinceTab} Provincial Module! (Rendered: ${metrics.totalHoursRendered}h • Late: ${metrics.lateMinutes}m)`);
      }
    } catch (err: any) {
      showNotification(`⚠️ Failed to move DTR to archive: ${err?.message || "R2 storage error"}`);
    }
  };

  // Save current generated DTR to Storage Repository
  const handleSaveToStorage = async () => {
    const safeName = (config.employeeName || "PERSONNEL").trim().toUpperCase();
    const metrics = calculateDtrMetrics(rows, scheduleSetting || undefined, config.scope);
    const daysInMonth = new Date(config.year, config.month + 1, 0).getDate();
    const cutoffTag = config.scope === "full" ? `01-${daysInMonth}` : config.scope === "first-half" ? "01-15" : `16-${daysInMonth}`;
    const fileName = `DTR_${safeName.replace(/[^a-zA-Z0-9]/g, "_")}_${MONTH_NAMES[config.month]}_${cutoffTag}_${config.year}.pdf`;

    const selectedProv = config.province || "Regional Office (RO)";
    const isTodSelected = selectedProv === "TOD" || selectedProv.startsWith("TOD");
    const isHrmSelected = selectedProv === "HRM" || selectedProv.startsWith("HRM");
    const targetModule: DtrModuleCategory = isTodSelected ? "TOD" : isHrmSelected ? "HRM" : "PROVINCIAL";

    let targetProvinceTab: ProvincialTab = "Regional Off";
    if (selectedProv === "Regional Office (RO)" || selectedProv === "RO" || isTodSelected || isHrmSelected) {
      targetProvinceTab = "Regional Off";
    } else {
      targetProvinceTab = selectedProv as ProvincialTab;
    }

    const isCurrentUserTheEmployee = matchNames(currentUser?.name, config.employeeName);
    const matchedProfile = signatureProfiles.find(
      (p) =>
        matchNames(p.Name, config.employeeName) ||
        (selectedProfileId && p.id === selectedProfileId) ||
        (selectedUserId && p.user_Id === selectedUserId) ||
        (isCurrentUserTheEmployee && currentUser?.id && p.user_Id === String(currentUser.id))
    );
    const empHasP12 = Boolean(
      p12File?.base64 ||
        p12R2Key ||
        matchedProfile?.hasP12 ||
        matchedProfile?.p12R2Key ||
        (matchedProfile && (matchedProfile as any).p12)
    );
    const hasDbPassword = Boolean(matchedProfile?.hasP12Password);
    const empSignerName = p12SignerIdentity?.commonName || config.employeeName;
    const resolvedUserId = resolveCurrentUserId(safeName);
    const recordId = `DTR-${targetModule}-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;

    try {
      const r2Upload = await generateAndUploadDtrPdf({
        fileName,
        recordId,
        empHasP12,
        matchedProfile,
        hasDbPassword,
        empSignerName,
        userAuditId: resolvedUserId,
      });

      await saveDtrRecord({
        id: recordId,
        userId: resolvedUserId,
        employeeName: safeName,
        employeeId: `DICT-R5-${config.year}-${Math.floor(100 + Math.random() * 900)}`,
        position: "Technical Specialist / Engineer",
        employmentStatus: "Regular",
        module: targetModule,
        province: targetModule === "PROVINCIAL" ? targetProvinceTab : undefined,
        sectionDivision: isTodSelected
          ? "Technical Operations Division (TOD)"
          : isHrmSelected
          ? "Human Resource Management (HRM)"
          : selectedProv === "Regional Office (RO)"
          ? "Regional Operations (RO)"
          : `${selectedProv} Provincial Office`,
        periodText: config.periodText,
        month: config.month,
        year: config.year,
        scope: config.scope,
        regularHours: config.regularHours,
        saturdayHours: config.saturdayHours,
        supervisorName: config.supervisorName,
        supervisorTitle: config.supervisorTitle,
        totalDaysRendered: metrics.totalDaysRendered,
        totalHoursRendered: metrics.totalHoursRendered,
        undertimeHours: metrics.undertimeHours,
        undertimeMinutes: metrics.undertimeMinutes,
        lateMinutes: metrics.lateMinutes,
        status: "Submitted",
        pdfFileName: fileName,
        pdfFileSize: r2Upload.pdfFileSize,
        pdfR2Key: r2Upload.pdfR2Key,
        pdfR2Url: r2Upload.pdfR2Url ?? null,
        pdfUrl: r2Upload.pdfUrl ?? null,
        storageProvider: "r2",
        hasP12: empHasP12,
        signatureR2Key: r2Upload.signatureR2Key ?? null,
        employeeSignatureR2Key: r2Upload.signatureR2Key ?? null,
        ...(!r2Upload.signatureR2Key && r2Upload.resolvedSignatureDataUrl
          ? {
              signatureImage: r2Upload.resolvedSignatureDataUrl,
              employeeSignatureImage: r2Upload.resolvedSignatureDataUrl,
            }
          : {}),
        employeeHasP12: empHasP12,
        employeeSignerName: p12SignerIdentity?.commonName || config.employeeName,
        supervisorSignatureImage: undefined,
        supervisorHasP12: false,
        signerName: undefined,
        rows: rows,
        remarks: `Generated via CS Form 48 Interactive Generator for ${selectedProv}`
      });

      // Also persist personnel setup and Open Time Clock credentials to Turso dtr_user_setup
      if (resolvedUserId && (otcUsername.trim() || safeName)) {
        if (otcUsername.trim()) {
          openTimeClockApi.verifyAccount(otcUsername.trim(), otcPassword, safeName).then((verifyRes) => {
            const isNetErr = Boolean(isOtcNetworkError(verifyRes));
            if (verifyRes.success || isNetErr) {
              dtrUserSetupApi.saveSetup({
                userId: resolvedUserId,
                employeeName: safeName,
                province: config.province,
                supervisorName: config.supervisorName,
                supervisorTitle: config.supervisorTitle,
                selectedOfficerOption,
                regularHours: config.regularHours,
                saturdayHours: config.saturdayHours,
                periodText: config.periodText,
                otcUsername: otcUsername.trim(),
                otcPassword: otcPassword.trim() || undefined,
              }).then(() => {
                if (verifyRes.success) {
                  setIsOtcHidden(true);
                  localStorage.setItem("dict_otc_hidden", "true");
                  setIsOtcConnected(true);
                }
              }).catch((e) => console.warn("Failed to sync setup on Save Record:", e));
            } else {
              setIsOtcHidden(false);
              setIsOtcConnected(false);
              showNotification("⚠️ Notice: DTR saved to archive, but Open Time Clock credentials could not be verified.");
            }
          }).catch((err) => console.warn("Could not verify OTC during save record:", err));
        } else {
          dtrUserSetupApi.saveSetup({
            userId: resolvedUserId,
            employeeName: safeName,
            province: config.province,
            supervisorName: config.supervisorName,
            supervisorTitle: config.supervisorTitle,
            selectedOfficerOption,
            regularHours: config.regularHours,
            saturdayHours: config.saturdayHours,
            periodText: config.periodText,
          }).catch((e) => console.warn("Failed to background sync user setup on Save Record:", e));
        }
      }

      refreshCounts();
      showNotification(`DTR for ${safeName} saved to ${selectedProv} Archive & R2! (Rendered: ${metrics.totalHoursRendered}h • Late: ${metrics.lateMinutes}m)`);
    } catch (err: any) {
      showNotification(`⚠️ Failed to save DTR to archive: ${err?.message || "R2 storage error"}`);
    }
  };

  // Calculate totals strictly for the active 2-week quincena (same as in AR)
  const totalUndertime = rows.reduce(
    (acc, r) => {
      if (config.scope === "first-half" && r.day > 15) return acc;
      if (config.scope === "second-half" && r.day <= 15) return acc;
      const h = parseInt(r.undertimeHours, 10) || 0;
      const m = parseInt(r.undertimeMinutes, 10) || 0;
      return { hours: acc.hours + h, minutes: acc.minutes + m };
    },
    { hours: 0, minutes: 0 }
  );

  const totalProvincialCount = (Object.values(storageCounts.provincial) as number[]).reduce((a, b) => a + b, 0);

  return (
    <div className="min-h-screen bg-[#07090E] text-slate-200 flex flex-col max-w-[1920px] mx-auto print:min-h-0 print:h-auto print:bg-white print:text-black print:m-0 print:p-0 print:block">

      {/* Top Bar Banner & Sub-Module Selector */}
      <div className="bg-[#0C101A] border-b border-[#1A2235] px-6 py-4 space-y-4 print:hidden">

        {/* Header Title Bar */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-emerald-500/20 to-blue-500/20 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shadow-lg shadow-emerald-950/40">
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                  DICT Region V
                </span>
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-blue-500/10 text-blue-400 border border-blue-500/20">
                  Civil Service Form No. 48 System
                </span>
              </div>
              <h1 className="text-lg font-black text-white tracking-tight mt-0.5">
                Daily Time Record Management & Generator Module
              </h1>
            </div>
          </div>

          {notification && (
            <div className="px-3.5 py-1.5 bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 text-xs font-semibold rounded-xl animate-in fade-in flex items-center gap-1.5 shadow-md">
              <Check className="w-3.5 h-3.5 text-emerald-400" />
              {notification}
            </div>
          )}
        </div>

        {/* Sub-Module Navigation Bar */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => handleSubModuleChange("generator")}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer border ${
              activeSubModule === "generator"
                ? "bg-emerald-600 text-white shadow-lg shadow-emerald-900/40 border-emerald-500/50"
                : "bg-[#111728] text-slate-300 border-[#1C2844] hover:text-white hover:bg-slate-800"
            }`}
          >
            <Sparkles className="w-4 h-4 text-emerald-400" />
            <span>CS Form 48 Builder</span>
            {activeSubModule === "generator" && (
              <span className="text-[10px] px-2 py-0.5 rounded bg-white/20 text-white font-mono uppercase tracking-wider">
                Active
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => handleSubModuleChange("gatepass")}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer border ${
              activeSubModule === "gatepass"
                ? "bg-cyan-600 text-white shadow-lg shadow-cyan-900/40 border-cyan-500/50"
                : "bg-[#111728] text-slate-300 border-[#1C2844] hover:text-white hover:bg-slate-800"
            }`}
          >
            <Ticket className="w-4 h-4 text-cyan-400" />
            <span>Gate Pass Module</span>
            <span className="text-[10px] px-2 py-0.5 rounded-full font-mono bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 font-bold">
              Official Pass
            </span>
          </button>

          <button
            type="button"
            onClick={() => handleSubModuleChange("hrm")}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer border ${
              activeSubModule === "hrm"
                ? "bg-blue-600 text-white shadow-lg shadow-blue-900/40 border-blue-500/50"
                : "bg-[#111728] text-slate-300 border-[#1C2844] hover:text-white hover:bg-slate-800"
            }`}
          >
            <Users2 className="w-4 h-4 text-blue-400" />
            <span>HRM Module</span>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-blue-500/20 text-blue-300 border border-blue-500/30 font-bold">
              {storageCounts.hrm}
            </span>
          </button>

          <button
            type="button"
            onClick={() => handleSubModuleChange("tod")}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer border ${
              activeSubModule === "tod"
                ? "bg-purple-600 text-white shadow-lg shadow-purple-900/40 border-purple-500/50"
                : "bg-[#111728] text-slate-300 border-[#1C2844] hover:text-white hover:bg-slate-800"
            }`}
          >
            <Building2 className="w-4 h-4 text-purple-400" />
            <span>TOD Module</span>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-purple-500/20 text-purple-300 border border-purple-500/30 font-bold">
              {storageCounts.tod}
            </span>
          </button>

          <button
            type="button"
            onClick={() => handleSubModuleChange("provincial")}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer border ${
              activeSubModule === "provincial"
                ? "bg-amber-600 text-white shadow-lg shadow-amber-900/40 border-amber-500/50"
                : "bg-[#111728] text-slate-300 border-[#1C2844] hover:text-white hover:bg-slate-800"
            }`}
          >
            <MapPin className="w-4 h-4 text-amber-400" />
            <span>Provincial Offices</span>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-amber-500/20 text-amber-300 border border-amber-500/30 font-bold">
              {totalProvincialCount}
            </span>
          </button>
        </div>

        {/* Nested Tabs inside Provincial - module */}
        {activeSubModule === "provincial" && (
          <div className="pt-2 border-t border-[#1A2235] flex flex-wrap items-center gap-1.5 animate-in fade-in">
            <span className="text-[11px] font-bold text-amber-400 uppercase tracking-wider mr-2 flex items-center gap-1">
              <MapPin className="w-3.5 h-3.5" /> Provincial Units:
            </span>
            {PROVINCIAL_TABS.map((p) => {
              const isActive = activeProvinceTab === p;
              const count = storageCounts.provincial[p] || 0;
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => {
                    setActiveProvinceTab(p);
                    setSearchParams({ tab: "provincial", province: p });
                  }}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer border ${isActive
                      ? "bg-amber-500/20 border-amber-500/50 text-amber-300 shadow-md shadow-amber-950/40"
                      : "bg-[#111728] border-[#1C2844] text-slate-400 hover:text-white hover:border-slate-700"
                    }`}
                >
                  <span>{p}</span>
                  <span
                    className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono ${isActive ? "bg-amber-400/20 text-amber-300" : "bg-slate-800 text-slate-500"
                      }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        )}

      </div>

      {/* ========================================================================= */}
      {/* SUB-MODULE VIEW 1: HRM - MODULE (STORAGE & VERIFICATION)                 */}
      {/* ========================================================================= */}
      {activeSubModule === "hrm" && (
        <div className="p-6">
          <DtrStorageView
            module="HRM"
            title="Human Resource Management (HRM) DTR Storage Archive"
            description="Centralized daily time record document repository for DICT Region 5 HR personnel, administrative officers, and regional plantilla submissions. View official PDF Form 48 documents, download archives, or verify compliance."
          />
        </div>
      )}

      {/* ========================================================================= */}
      {/* SUB-MODULE VIEW 2: TOD - MODULE (STORAGE & VERIFICATION)                 */}
      {/* ========================================================================= */}
      {activeSubModule === "tod" && (
        <div className="p-6">
          <DtrStorageView
            module="TOD"
            title="Technical Operations Division (TOD) DTR Storage Archive"
            description="Official daily time record storage for Technical Operations Division engineers, project focal leads (Free Wi-Fi, GovNet, GECS, Cybersecurity), and technical field specialists under TOD supervision."
          />
        </div>
      )}

      {/* ========================================================================= */}
      {/* SUB-MODULE VIEW 3: PROVINCIAL - MODULE (7 PROVINCIAL TABS)               */}
      {/* ========================================================================= */}
      {activeSubModule === "provincial" && (
        <div className="p-6">
          <DtrStorageView
            module="PROVINCIAL"
            province={activeProvinceTab}
            title={`Provincial Field DTR Archive • ${activeProvinceTab}`}
            description={`Dedicated DTR document storage and verification queue for personnel stationed in ${activeProvinceTab}. Browse submitted Form 48s, preview authentic PDF formats with official signatures, and trigger instant PDF downloads.`}
          />
        </div>
      )}

      {/* ========================================================================= */}
      {/* SUB-MODULE VIEW 4: GATE PASS MODULE (OFFICIAL DICT FORM & PO INTEGRATION) */}
      {/* ========================================================================= */}
      {activeSubModule === "gatepass" && (
        <GatePassModule
          onMergeToCs48={handleMergeGatePassToCs48}
          onMergeAllToCs48={handleMergeAllGatePassesToCs48}
        />
      )}

      {/* ========================================================================= */}
      {/* SUB-MODULE VIEW 5: DTR GENERATOR (INTERACTIVE CS FORM 48 BUILDER)         */}
      {/* ========================================================================= */}
      {activeSubModule === "generator" && (
        <div className="flex-1 flex flex-col lg:flex-row overflow-x-auto">

          {/* LEFT COLUMN: DTR GENERATOR CONTROLS */}
          <div className="w-full lg:w-[380px] xl:w-[410px] bg-[#0C101A] border-r border-[#1A2235] p-5 space-y-6 shrink-0 print:hidden overflow-y-auto custom-scrollbar">

            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-black tracking-wide text-white uppercase">
                  DTR GENERATOR FOR PERSONNEL
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Civil Service Form No. 48 Dual Strip Builder
                </p>
              </div>

              <button
                type="button"
                onClick={handleSaveToStorage}
                className="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-bold flex items-center gap-1.5 transition-all shadow-md shadow-blue-900/30 cursor-pointer"
                title="Save current generated DTR into Storage repository"
              >
                <Save className="w-3.5 h-3.5" />
                Save Record
              </button>
            </div>

            {/* Section 0: OPEN TIME CLOCK (OTC) CLOUD INTEGRATION & FETCH (Collapsible / Compact when Saved) */}
            {isOtcHidden ? (
              <div className="flex items-center justify-between bg-gradient-to-r from-[#111A30]/80 to-[#0D1426]/80 border border-blue-500/30 px-3.5 py-2.5 rounded-xl shadow-md transition-all">
                <div className="flex items-center gap-2.5">
                  <div className="w-7 h-7 rounded-lg bg-blue-500/20 border border-blue-500/40 flex items-center justify-center text-blue-400 shrink-0">
                    <Cloud className="w-3.5 h-3.5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] font-bold text-white uppercase tracking-wider">
                        Open Time Clock
                      </span>
                      {isOtcConnected && (
                        <span className="px-1.5 py-0.2 rounded-full text-[9px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 flex items-center gap-0.5">
                          <Check className="w-2 h-2" /> Linked
                        </span>
                      )}
                    </div>
                    <p className="text-[10px] text-slate-400 font-mono">
                      {otcUsername ? `Account: ${otcUsername}` : "Cloud API Integrated"}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleOtcLoginAndFetch(config.scope)}
                    disabled={isOtcFetching}
                    className="px-2.5 py-1 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/40 text-blue-300 text-[10px] font-bold flex items-center gap-1 cursor-pointer transition-all disabled:opacity-50"
                    title="Sync / Fetch punches from Open Time Clock"
                  >
                    {isOtcFetching ? <Loader2 className="w-2.5 h-2.5 animate-spin" /> : <Cloud className="w-2.5 h-2.5" />}
                    <span>Fetch</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsOtcHidden(false)}
                    className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] font-medium border border-slate-700 transition-colors cursor-pointer"
                    title="Show Open Time Clock configuration inputs"
                  >
                    Edit
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3 bg-gradient-to-b from-[#111A30] to-[#0D1426] border border-blue-500/40 p-3.5 rounded-xl shadow-lg relative overflow-hidden">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div className="w-7 h-7 rounded-lg bg-blue-500/20 border border-blue-500/40 flex items-center justify-center text-blue-400 shrink-0">
                      <Cloud className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="text-[11px] font-black tracking-wider text-white uppercase flex items-center gap-1.5">
                        Open Time Clock API
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                      </h3>
                      <p className="text-[9.5px] text-slate-400">Company ID: 94324 • Automatic DTR Fetch</p>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {isOtcConnected && (
                      <span className="px-2 py-0.5 rounded-full text-[9.5px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 flex items-center gap-1">
                        <Check className="w-2.5 h-2.5" /> Connected
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setIsOtcHidden(true);
                        localStorage.setItem("dict_otc_hidden", "true");
                      }}
                      className="text-slate-400 hover:text-slate-200 p-1 rounded-md hover:bg-slate-800 transition-colors cursor-pointer"
                      title="Hide Open Time Clock form"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-0.5">
                  <div className="space-y-1">
                    <label className="text-[10px] font-semibold text-slate-300 flex items-center gap-1">
                      <span>Username</span>
                      <span className="text-blue-400">*</span>
                    </label>
                    <input
                      type="text"
                      value={otcUsername}
                      onChange={(e) => setOtcUsername(e.target.value)}
                      placeholder="username:"
                      className="w-full bg-[#090D18] border border-[#232F4D] focus:border-blue-500 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder:text-slate-600 focus:outline-none transition-colors font-medium"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-semibold text-slate-300 flex items-center justify-between">
                      <span>Password</span>
                      <button
                        type="button"
                        onClick={() => setShowOtcPassword(!showOtcPassword)}
                        className="text-[9px] text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
                      >
                        {showOtcPassword ? "Hide" : "Show"}
                      </button>
                    </label>
                    <div className="relative">
                      <input
                        type={showOtcPassword ? "text" : "password"}
                        value={otcPassword}
                        onChange={(e) => setOtcPassword(e.target.value)}
                        placeholder="••••••••"
                        className="w-full bg-[#090D18] border border-[#232F4D] focus:border-blue-500 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder:text-slate-600 focus:outline-none transition-colors pr-7"
                      />
                      <button
                        type="button"
                        onClick={() => setShowOtcPassword(!showOtcPassword)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 cursor-pointer"
                      >
                        {showOtcPassword ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                      </button>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-1 gap-2">
                  <label className="flex items-center gap-1.5 text-[10px] text-slate-400 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={rememberOtcCreds}
                      onChange={(e) => setRememberOtcCreds(e.target.checked)}
                      className="rounded border-slate-700 bg-slate-800 text-blue-600 focus:ring-0 cursor-pointer"
                    />
                    <span>Remember login</span>
                  </label>

                  <button
                    type="button"
                    onClick={() => handleOtcLoginAndFetch(config.scope)}
                    disabled={isOtcFetching}
                    className="px-3 py-1.5 rounded-lg bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white text-[10.5px] font-bold flex items-center gap-1.5 transition-all shadow-md shadow-blue-900/40 cursor-pointer disabled:opacity-50"
                    title="Authenticate and fetch time records for current Action Scope"
                  >
                    {isOtcFetching ? (
                      <Loader2 className="w-3 h-3 animate-spin text-white" />
                    ) : (
                      <Cloud className="w-3 h-3 text-white" />
                    )}
                    <span>{isOtcFetching ? "Fetching Logs..." : "Login & Fetch OTC Logs"}</span>
                  </button>
                </div>
              </div>
            )}

            {/* Section 1: PERSONNEL CONFIGURATIONS */}
            <div className="space-y-3.5 bg-[#0F1422] border border-[#1A2235] p-3.5 rounded-xl">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <h3 className="text-[11px] font-bold tracking-wider text-slate-300 uppercase flex items-center gap-1.5">
                    <Cloud className="w-3.5 h-3.5 text-blue-400" />
                    1. PERSONNEL CONFIGURATIONS
                  </h3>
                </div>

                <button
                  type="button"
                  onClick={handleSaveUserSetup}
                  disabled={isSavingUserSetup}
                  className="px-2.5 py-1 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 hover:text-white text-[10.5px] font-bold flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50 shadow-sm"
                  title="Save this configuration (Employee Name, Station/Province, Supervisor) to Turso Database"
                >
                  {isSavingUserSetup ? (
                    <Loader2 className="w-3 h-3 animate-spin text-emerald-400" />
                  ) : (
                    <BookmarkCheck className="w-3 h-3 text-emerald-400" />
                  )}
                  <span>Save Setup</span>
                </button>
              </div>

              <div className="space-y-3">
                <div>
                  <label className="block text-[11px] font-medium text-slate-400 mb-1">
                    Employee Full Name
                  </label>
                  <input
                    type="text"
                    value={config.employeeName}
                    onChange={(e) => setConfig({ ...config, employeeName: e.target.value })}
                    placeholder="PERSONNEL"
                    className="w-full bg-[#151D2F] border border-[#232F4D] rounded-lg px-3 py-2 text-xs font-semibold text-white focus:outline-none focus:border-blue-500 transition-colors"
                  />
                </div>

                {/* Province / Station Assignment Dropdown */}
                <div>
                  <label className="block text-[11px] font-medium text-slate-400 mb-1 flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-amber-400 font-semibold">
                      <MapPin className="w-3.5 h-3.5" />
                      Station / Province Location
                    </span>
                    <span className="text-[10px] text-amber-400/90 font-mono px-1.5 py-0.5 rounded bg-amber-400/10 border border-amber-400/20">
                      RO • TOD • HRM • PO
                    </span>
                  </label>
                  <select
                    value={config.province || "Regional Office (RO)"}
                    onChange={(e) => setConfig({ ...config, province: e.target.value })}
                    className="w-full bg-[#151D2F] border border-amber-500/40 rounded-lg px-3 py-2 text-xs font-semibold text-amber-200 focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400/30 transition-colors cursor-pointer"
                  >
                    {DTR_PROVINCE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value} className="bg-[#0C101A] text-slate-200">
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-400 mb-1 flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-blue-400 font-semibold">
                      <UserCheck className="w-3.5 h-3.5" />
                      Select Verifying Officer / Supervisor
                    </span>
                    <span className="text-[9.5px] text-blue-400/90 font-mono px-1.5 py-0.5 rounded bg-blue-500/10 border border-blue-500/20">
                      PO • TOD • HRM • RD • ARD
                    </span>
                  </label>
                  <select
                    value={selectedOfficerOption}
                    onChange={(e) => handleSelectSupervisorOption(e.target.value)}
                    className="w-full bg-[#151D2F] border border-blue-500/40 rounded-lg px-3 py-2 text-xs font-semibold text-white focus:outline-none focus:border-blue-400 focus:ring-1 focus:ring-blue-400/30 transition-colors cursor-pointer"
                  >
                    <option value="">-- Choose Verifying Officer (PO / TOD / HRM / RD / ARD) --</option>
                    <optgroup label="Technical Operations Division (TOD)">
                      <option value="norly-tabo">NORLY A. TABO — OIC Chief, TOD (Default)</option>
                      {registeredTod.map((u) => (
                        <option key={u.id} value={`u-${u.id}`}>{u.name} — {u.role}</option>
                      ))}
                    </optgroup>
                    <optgroup label="Human Resource Management / Admin (HRM)">
                      {registeredHrm.map((u) => (
                        <option key={u.id} value={`u-${u.id}`}>{u.name} — {u.role}</option>
                      ))}
                    </optgroup>
                    <optgroup label="Regional Director (RD)">
                      {registeredRd.map((u) => (
                        <option key={u.id} value={`u-${u.id}`}>{u.name} — Regional Director</option>
                      ))}
                      {registeredRd.length === 0 && (
                        <option value="default-rd">Regional Director — Regional Office (RO)</option>
                      )}
                    </optgroup>
                    <optgroup label="Asst. Regional Director (ARD)">
                      {registeredArd.map((u) => (
                        <option key={u.id} value={`u-${u.id}`}>{u.name} — Asst. Regional Director</option>
                      ))}
                      {registeredArd.length === 0 && (
                        <option value="default-ard">Asst. Regional Director — Regional Office (RO)</option>
                      )}
                    </optgroup>
                    <optgroup label="Provincial Officers (PO)">
                      {registeredPo.map((u) => (
                        <option key={u.id} value={`u-${u.id}`}>
                          {u.name} — Provincial Officer {u.focalProvince || u.region ? `(${u.focalProvince || u.region})` : ""}
                        </option>
                      ))}
                      <option value="po-albay">Provincial Officer — Albay</option>
                      <option value="po-cam-sur">Provincial Officer — Camarines Sur</option>
                      <option value="po-cam-norte">Provincial Officer — Camarines Norte</option>
                      <option value="po-catanduanes">Provincial Officer — Catanduanes</option>
                      <option value="po-masbate">Provincial Officer — Masbate</option>
                      <option value="po-sorsogon">Provincial Officer — Sorsogon</option>
                    </optgroup>
                    <option value="custom">✎ Custom / Type Manually...</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-400 mb-1">
                    Supervisor Name
                  </label>
                  <input
                    type="text"
                    value={config.supervisorName}
                    onChange={(e) => {
                      setSelectedOfficerOption("custom");
                      setConfig({ ...config, supervisorName: e.target.value });
                    }}
                    placeholder="NORLY A. TABO"
                    className="w-full bg-[#151D2F] border border-[#232F4D] rounded-lg px-3 py-2 text-xs font-semibold text-white focus:outline-none focus:border-blue-500 transition-colors"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-400 mb-1">
                    Supervisor Title
                  </label>
                  <input
                    type="text"
                    value={config.supervisorTitle}
                    onChange={(e) => {
                      setSelectedOfficerOption("custom");
                      setConfig({ ...config, supervisorTitle: e.target.value });
                    }}
                    placeholder="OIC Chief - Technical Operations Division"
                    className="w-full bg-[#151D2F] border border-[#232F4D] rounded-lg px-3 py-2 text-xs font-semibold text-white focus:outline-none focus:border-blue-500 transition-colors"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-400 mb-1">
                    Period / Target Month Range
                  </label>
                  <input
                    type="text"
                    value={config.periodText}
                    onChange={(e) => setConfig({ ...config, periodText: e.target.value })}
                    placeholder="MM DD-DD YYYY"
                    className="w-full bg-[#151D2F] border border-[#232F4D] rounded-lg px-3 py-2 text-xs font-semibold text-white focus:outline-none focus:border-blue-500 transition-colors"
                  />
                </div>
              </div>
            </div>

            {/* Section 2: OTC INPUT PARSER */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-[11px] font-bold tracking-wider text-slate-400 uppercase">
                    2. OTC INPUT PARSER
                  </h3>
                  <span className="text-[10px] text-blue-400 font-semibold uppercase block">
                    SELECT ALL IN THE OTC AND PASTE HERE !!
                  </span>
                </div>

                <button
                  onClick={handleExecuteParse}
                  className="px-3 py-1.5 rounded-lg bg-[#1B263E] hover:bg-blue-600 text-blue-300 hover:text-white border border-blue-500/30 text-[11px] font-bold flex items-center gap-1.5 transition-all cursor-pointer shadow-sm"
                >
                  <Sparkles className="w-3.5 h-3.5 text-blue-400" />
                  Execute Parse
                </button>
              </div>

              <textarea
                rows={4}
                value={otcRawText}
                onChange={(e) => setOtcRawText(e.target.value)}
                placeholder={`Paste log stream here...\nExample:\n104-06 07:34 am 12:03 pm\n104-07 07:45 am 12:00 pm 01:00 pm 05:00 pm`}
                className="w-full bg-[#080B12] border border-[#1A2235] rounded-lg p-3 text-[11px] font-mono text-slate-300 placeholder-slate-600 focus:outline-none focus:border-blue-500 resize-none transition-colors"
              />
            </div>

            {/* Section 3: HOLIDAY / WEEKEND AUTO-FILL */}
            <div className="space-y-3.5">
              <h3 className="text-[11px] font-bold tracking-wider text-slate-400 uppercase">
                3. HOLIDAY / WEEKEND AUTO-FILL
              </h3>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[10px] font-medium text-slate-400 mb-1">
                    Month Target
                  </label>
                  <select
                    value={config.month}
                    onChange={(e) => {
                      const m = parseInt(e.target.value, 10);
                      handleMonthYearChange(m, config.year, config.scope);
                    }}
                    className="w-full bg-[#151D2F] border border-[#232F4D] rounded-lg px-2.5 py-2 text-xs font-semibold text-white focus:outline-none focus:border-blue-500 transition-colors"
                  >
                    {MONTH_NAMES.map((m, idx) => (
                      <option key={m} value={idx}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-medium text-slate-400 mb-1">
                    Year Target
                  </label>
                  <input
                    type="number"
                    value={config.year}
                    onChange={(e) => {
                      const y = parseInt(e.target.value, 10) || 2026;
                      handleMonthYearChange(config.month, y, config.scope);
                    }}
                    className="w-full bg-[#151D2F] border border-[#232F4D] rounded-lg px-2.5 py-2 text-xs font-semibold text-white focus:outline-none focus:border-blue-500 transition-colors"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-medium text-slate-400 mb-1 flex items-center justify-between">
                  <span>Action Scope</span>
                  <span className="text-[9px] text-blue-400 font-mono">1-30 Day / Quincena</span>
                </label>
                <select
                  value={config.scope}
                  onChange={(e) => {
                    const sc = e.target.value as "full" | "first-half" | "second-half";
                    handleMonthYearChange(config.month, config.year, sc);
                  }}
                  className="w-full bg-[#151D2F] border border-[#232F4D] rounded-lg px-2.5 py-2 text-xs font-semibold text-white focus:outline-none focus:border-blue-500 transition-colors cursor-pointer"
                >
                  <option value="full">Full (1-30 Day)</option>
                  <option value="first-half">1st Half (01-15) • 2 Weeks</option>
                  <option value="second-half">2nd Half (16-End) • 2 Weeks</option>
                </select>
              </div>

              <button
                onClick={handleApplySmartTags}
                className="w-full py-2 rounded-lg bg-[#151D2F] hover:bg-[#1E293B] border border-[#232F4D] text-slate-200 text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <Calendar className="w-4 h-4 text-amber-400" />
                Apply Smart Tags
              </button>
            </div>

            {/* Quick Tools */}
            <div className="pt-2 border-t border-[#1A2235] space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={handleFillStandardTimes}
                  className="py-1.5 px-2 rounded-lg bg-[#111827] hover:bg-[#1F2937] border border-[#1F2937] text-[11px] font-semibold text-slate-300 flex items-center justify-center gap-1 transition-colors cursor-pointer"
                  title="Fill 8am-12pm and 1pm-5pm on working days"
                >
                  <Clock className="w-3.5 h-3.5 text-emerald-400" />
                  Fill 8AM-5PM
                </button>

                <button
                  onClick={handleClearEntries}
                  className="py-1.5 px-2 rounded-lg bg-[#111827] hover:bg-red-950/40 border border-[#1F2937] hover:border-red-800 text-[11px] font-semibold text-slate-400 hover:text-red-400 flex items-center justify-center gap-1 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear Entries
                </button>
              </div>

              {/* Gate Pass Auto-Merge Quick Action */}
              {matchingGatePasses.length > 1 ? (
                <div className="space-y-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => handleMergeAllGatePassesToCs48(matchingGatePasses)}
                    className="w-full py-2 px-2.5 rounded-lg bg-gradient-to-r from-indigo-600/30 via-blue-600/30 to-cyan-600/30 hover:from-indigo-600/40 hover:to-cyan-600/40 border border-blue-500/50 text-white font-bold text-[11px] flex items-center justify-between transition-all cursor-pointer shadow-sm group"
                    title={`Merge all ${matchingGatePasses.length} Gate Passes into CS Form 48 for this month`}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Zap className="w-3.5 h-3.5 text-amber-300 shrink-0 group-hover:scale-110 transition-transform" />
                      <span className="truncate">Merge All Gate Passes ({matchingGatePasses.length})</span>
                    </div>
                    <span className="font-mono text-[9px] bg-blue-500/30 text-blue-200 px-1.5 py-0.5 rounded border border-blue-500/40 shrink-0">
                      Days {Array.from(new Set(matchingGatePasses.flatMap(p => p.days))).sort((a,b)=>a-b).join(", ")}
                    </span>
                  </button>

                  {activeGatePass && (
                    <button
                      type="button"
                      onClick={() => handleMergeGatePassToCs48(activeGatePass)}
                      className="w-full py-1.5 px-2.5 rounded-lg bg-blue-600/15 hover:bg-blue-600/25 border border-blue-500/30 text-blue-300 font-semibold text-[10.5px] flex items-center justify-between transition-all cursor-pointer"
                      title={`Merge current active Gate Pass ${activeGatePass.controlNo}`}
                    >
                      <span className="truncate">Merge Single: {activeGatePass.controlNo.split(" ")[0]}</span>
                      <span className="font-mono text-[9px] text-blue-300">
                        Day {activeGatePass.days.join(", ")}
                      </span>
                    </button>
                  )}
                </div>
              ) : activeGatePass ? (
                <button
                  type="button"
                  onClick={() => handleMergeGatePassToCs48(activeGatePass)}
                  className="w-full py-2 px-2.5 rounded-lg bg-gradient-to-r from-blue-600/20 to-indigo-600/20 hover:from-blue-600/30 hover:to-indigo-600/30 border border-blue-500/40 text-blue-300 font-bold text-[11px] flex items-center justify-between transition-all cursor-pointer shadow-sm group"
                  title={`Auto-merge ${activeGatePass.controlNo} into CS Form 48 for ${MONTH_NAMES[activeGatePass.monthIndex]} ${activeGatePass.year} on Day(s) ${activeGatePass.days.join(", ")}`}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Sparkles className="w-3.5 h-3.5 text-blue-400 shrink-0 group-hover:rotate-12 transition-transform" />
                    <span className="truncate">Auto-Merge Gate Pass</span>
                  </div>
                  <span className="font-mono text-[9.5px] bg-blue-500/25 text-blue-200 px-1.5 py-0.5 rounded border border-blue-500/30 shrink-0">
                    {activeGatePass.controlNo.split(" ")[0]} • Day {activeGatePass.days.join(", ")}
                  </span>
                </button>
              ) : null}
            </div>

            {/* Section 4: PNPKI DIGITAL SIGNATURE & .P12 KEYSTORE */}
            <div className="pt-2 space-y-3 border-t border-[#1A2235]">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  <h3 className="text-[11px] font-bold tracking-wider text-emerald-400 uppercase">
                    4. PNPKI DIGITAL SIGNATURE
                  </h3>
                </div>
                {signatureProfiles.length > 0 && (
                  <span className="text-[10px] text-slate-400 bg-[#151D2F] px-1.5 py-0.5 rounded font-mono border border-slate-700">
                    {signatureProfiles.length} in Turso
                  </span>
                )}
              </div>

              {/* Upload .p12 File */}
              <div>
                <label className="block text-[10px] font-medium text-slate-400 mb-1 flex items-center justify-between">
                  <span className="flex items-center gap-1 text-slate-300 font-semibold">
                    <FileKey className="w-3.5 h-3.5 text-blue-400" />
                    PNPKI .p12 Certificate File
                  </span>
                  <span className="text-[9px] text-blue-400/90 font-mono">
                    .p12 / .pfx
                  </span>
                </label>

                <div className="relative">
                  <input
                    type="file"
                    accept=".p12,.pfx,application/x-pkcs12"
                    onChange={handleP12Upload}
                    disabled={Boolean(p12File)}
                    className="hidden"
                    id="p12-upload-input"
                  />
                  <label
                    htmlFor={p12File ? undefined : "p12-upload-input"}
                    className={
                      p12File
                        ? "w-full py-2 px-3 rounded-lg bg-[#111624] border border-dashed border-slate-700/60 text-slate-500 text-xs font-medium flex items-center justify-between cursor-not-allowed select-none opacity-50"
                        : "w-full py-2 px-3 rounded-lg bg-[#151D2F] hover:bg-[#1C263D] border border-[#232F4D] hover:border-blue-500/60 text-slate-300 text-xs font-semibold flex items-center justify-between transition-colors cursor-pointer"
                    }
                    title={p12File ? "Certificate active. Delete below to upload another." : "Upload .p12 certificate file"}
                  >
                    <span className="truncate max-w-[220px]">
                      {p12File ? "Upload Disabled (.p12 active)" : "Choose .p12 certificate file..."}
                    </span>
                    <UploadCloud className={p12File ? "w-4 h-4 text-slate-600 shrink-0" : "w-4 h-4 text-blue-400 shrink-0"} />
                  </label>
                </div>

                {p12File && (
                  <>
                    {/* Small active certificate box with hover delete action */}
                    <div className="group relative mt-2 p-2.5 rounded-lg bg-[#0F1626] border border-blue-500/30 hover:border-red-500/50 transition-all shadow-sm">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <div className="w-7 h-7 rounded-md bg-blue-500/15 border border-blue-500/30 flex items-center justify-center shrink-0">
                            <FileKey className="w-3.5 h-3.5 text-blue-400" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-white truncate max-w-[180px]" title={p12File.name}>
                              {p12File.name}
                            </p>
                            <p className="text-[10px] text-emerald-400 font-mono flex items-center gap-1">
                              <Lock className="w-2.5 h-2.5" /> {(p12File.size / 1024).toFixed(1)} KB
                              {p12SignerIdentity?.commonName ? ` • Signer: ${p12SignerIdentity.commonName}` : " • Certificate Active"}
                            </p>
                          </div>
                        </div>

                        {/* Delete button: deletes from memory & clears from database profile */}
                        <button
                          type="button"
                          onClick={handleDeleteP12Certificate}
                          className="px-2 py-1 rounded-md bg-red-500/10 hover:bg-red-600 text-red-400 hover:text-white border border-red-500/30 text-[10px] font-bold transition-all flex items-center gap-1 cursor-pointer shrink-0 shadow-sm"
                          title="Delete .p12 certificate from profile and database"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Delete .p12</span>
                        </button>
                      </div>
                    </div>

                    {/* .p12 Keystore Password / PIN input - Hidden once password is already saved; only shows on fresh/re-upload */}
                    {!isP12PasswordSaved && (
                      <div className="mt-2 p-2.5 rounded-lg bg-[#0F1626] border border-blue-500/30 space-y-2">
                        <div className="flex items-center justify-between">
                          <label className="text-[10px] font-semibold text-blue-300 flex items-center gap-1.5">
                            <KeyRound className="w-3.5 h-3.5 text-blue-400" />
                            PNPKI .p12 Keystore Password:
                          </label>
                          {isP12Unlocked ? (
                            <span className="text-[9px] font-mono text-emerald-400 bg-emerald-950/60 px-1.5 py-0.5 rounded border border-emerald-700/60 flex items-center gap-1">
                              <Check className="w-2.5 h-2.5 text-emerald-400" /> Keystore Unlocked
                            </span>
                          ) : (
                            <span className="text-[9px] font-mono text-amber-400 bg-amber-950/50 px-1.5 py-0.5 rounded border border-amber-700/50 flex items-center gap-1">
                              <ShieldAlert className="w-2.5 h-2.5 text-amber-400" /> Password Required
                            </span>
                          )}
                        </div>

                        <div className="relative flex items-center">
                          <input
                            type={showP12Password ? "text" : "password"}
                            value={p12Password}
                            onChange={(e) => {
                              const val = e.target.value;
                              setP12Password(val);
                              setIsP12Unlocked(Boolean(val.trim()));
                            }}
                            placeholder="Enter .p12 keystore password..."
                            className="w-full bg-[#151D2F] border border-[#232F4D] focus:border-blue-500 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 pr-10 focus:outline-none transition-colors"
                          />
                          <button
                            type="button"
                            onClick={() => setShowP12Password(!showP12Password)}
                            className="absolute right-2 text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
                            title={showP12Password ? "Hide Password" : "Show Password"}
                          >
                            {showP12Password ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          </button>
                        </div>

                        <label className="flex items-center gap-1.5 text-[9.5px] text-slate-400 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={savePasswordToDb}
                            onChange={(e) => setSavePasswordToDb(e.target.checked)}
                            className="rounded border-slate-700 bg-slate-800 text-blue-600 focus:ring-0 cursor-pointer"
                          />
                          <span>Save password in Turso profile for quick signing</span>
                        </label>
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* Upload Digital Signature Image */}
              <div>
                <label className="block text-[10px] font-medium text-slate-400 mb-1 flex items-center justify-between">
                  <span className="flex items-center gap-1 text-slate-300 font-semibold">
                    <ImageIcon className="w-3.5 h-3.5 text-purple-400" />
                    Digital Signature Image
                  </span>
                  <span className="text-[9px] text-purple-400/90 font-mono">
                    PNG / JPG
                  </span>
                </label>

                <div className="relative">
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={handleSignatureImageUpload}
                    disabled={Boolean(signatureImage)}
                    className="hidden"
                    id="signature-image-input"
                  />
                  <label
                    htmlFor={signatureImage ? undefined : "signature-image-input"}
                    className={
                      signatureImage
                        ? "w-full py-2 px-3 rounded-lg bg-[#111624] border border-dashed border-slate-700/60 text-slate-500 text-xs font-medium flex items-center justify-between cursor-not-allowed select-none opacity-50"
                        : "w-full py-2 px-3 rounded-lg bg-[#151D2F] hover:bg-[#1C263D] border border-[#232F4D] hover:border-purple-500/60 text-slate-300 text-xs font-semibold flex items-center justify-between transition-colors cursor-pointer"
                    }
                    title={signatureImage ? "Signature image active. Delete below to upload another." : "Upload signature image"}
                  >
                    <span className="truncate max-w-[220px]">
                      {signatureImage ? "Upload Disabled (Image active)" : "Upload Signature Image..."}
                    </span>
                    <UploadCloud className={signatureImage ? "w-4 h-4 text-slate-600 shrink-0" : "w-4 h-4 text-purple-400 shrink-0"} />
                  </label>
                </div>

                {signatureImage && (
                  <div className="mt-2 p-2 rounded-lg bg-white/95 border border-slate-300 flex items-center justify-between shadow-sm">
                    <img
                      src={signatureImage}
                      alt="Signature Preview"
                      crossOrigin="anonymous"
                      className="h-9 max-w-[180px] object-contain mix-blend-multiply"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setSignatureImage(null);
                        setSignatureR2Key(null);
                        setPendingSignatureFile(null);
                        setSignatureCleared(true);
                      }}
                      className="text-slate-600 hover:text-red-600 p-1 transition-colors cursor-pointer"
                      title="Clear Signature Image"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>

              {/* Radio Button: Add Date and Time in PNPKI Signature */}
              <div className="bg-[#111728] p-3 rounded-xl border border-[#1C2844] space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold text-slate-300 flex items-center gap-1.5 uppercase tracking-wider font-mono">
                    <Clock className="w-3.5 h-3.5 text-blue-400" />
                    PNPKI Signature Timestamp
                  </span>
                  {includeDateTime ? (
                    <span className="text-[9px] font-mono text-emerald-400 bg-emerald-950/60 px-1.5 py-0.2 rounded border border-emerald-700/50">
                      Date & Time Active
                    </span>
                  ) : (
                    <span className="text-[9px] font-mono text-slate-400 bg-slate-900/60 px-1.5 py-0.2 rounded border border-slate-700">
                      Timestamp Off
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label
                    className={`flex items-center gap-2 p-2 rounded-lg border text-xs font-semibold cursor-pointer transition-all select-none ${
                      includeDateTime
                        ? "bg-emerald-500/15 border-emerald-500/50 text-emerald-300 shadow-sm"
                        : "bg-[#151D2F] border-[#222E4A] text-slate-400 hover:border-slate-600 hover:text-slate-300"
                    }`}
                  >
                    <input
                      type="radio"
                      name="p12IncludeDateTime"
                      value="yes"
                      checked={includeDateTime === true}
                      onChange={() => setIncludeDateTime(true)}
                      className="w-3.5 h-3.5 text-emerald-500 focus:ring-emerald-500 cursor-pointer"
                    />
                    <span>Add Date and Time</span>
                  </label>

                  <label
                    className={`flex items-center gap-2 p-2 rounded-lg border text-xs font-semibold cursor-pointer transition-all select-none ${
                      !includeDateTime
                        ? "bg-blue-500/15 border-blue-500/50 text-blue-300 shadow-sm"
                        : "bg-[#151D2F] border-[#222E4A] text-slate-400 hover:border-slate-600 hover:text-slate-300"
                    }`}
                  >
                    <input
                      type="radio"
                      name="p12IncludeDateTime"
                      value="no"
                      checked={includeDateTime === false}
                      onChange={() => setIncludeDateTime(false)}
                      className="w-3.5 h-3.5 text-blue-500 focus:ring-blue-500 cursor-pointer"
                    />
                    <span>No Date and Time</span>
                  </label>
                </div>

                {includeDateTime ? (
                  <div className="text-[9px] font-mono text-slate-400 bg-[#0A0E1A] px-2 py-1.5 rounded-lg border border-[#182236] flex items-center gap-1.5">
                    <span className="text-emerald-400 font-bold">Preview:</span>
                    <span className="text-slate-300 truncate">Date: {formatPnpkiDate(new Date())}</span>
                  </div>
                ) : (
                  <p className="text-[9.5px] text-slate-500 italic pl-0.5">
                    Signature renders "Digitally signed by [Name]" without timestamp.
                  </p>
                )}
              </div>

              {/* Save Signature to Turso button */}

              <button
                type="button"
                onClick={handleSaveSignatureProfile}
                disabled={isSavingSig}
                className="w-full py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-all shadow-md shadow-emerald-950/40 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                {isSavingSig ? "Saving to Turso..." : "Save Signature to Turso Database"}
              </button>
            </div>

            {/* Section 5: EXPORT & ACTIONS */}
            <div className="pt-2 space-y-2.5">
              <h3 className="text-[11px] font-bold tracking-wider text-slate-400 uppercase">
                5. EXPORT & ACTIONS
              </h3>

              {/* Save as Real Vector PDF */}
              <button
                type="button"
                onClick={handleRequestPdfExport}
                className="w-full py-3 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white font-bold text-xs tracking-wider flex items-center justify-center gap-2 shadow-lg shadow-blue-950/50 transition-all cursor-pointer active:scale-[0.99]"
                title={Boolean(p12File?.base64 || signatureProfiles.find(p => p.id === selectedProfileId || (selectedUserId && p.user_Id === selectedUserId) || (currentUser?.id && p.user_Id === String(currentUser.id)))?.hasP12) ? "Generate real vector PDF with PNPKI cryptographic digital signature" : "Generate authentic Civil Service Form 48 vector PDF"}
              >
                <FileDown className="w-4 h-4 text-white" />
                {Boolean(p12File?.base64 || signatureProfiles.find(p => p.id === selectedProfileId || (selectedUserId && p.user_Id === selectedUserId) || (currentUser?.id && p.user_Id === String(currentUser.id)))?.hasP12)
                  ? "Save as PDF (PNPKI Digitally Signed)"
                  : "Save as PDF (Civil Service Form 48)"}
              </button>

              {/* Move to PO / TOD / HRM Button (Transfers PDF to target Module under selected Station/Province) */}
              <button
                type="button"
                onClick={handleMoveToPo}
                className="w-full py-2.5 rounded-xl bg-gradient-to-r from-amber-600 to-orange-600 hover:from-amber-500 hover:to-orange-500 text-white font-bold text-xs tracking-wider flex items-center justify-center gap-2 shadow-lg shadow-amber-950/40 transition-all cursor-pointer active:scale-[0.99]"
                title={`Move generated PDF to ${config.province === "TOD" ? "TOD Module" : config.province === "HRM" ? "HRM Module" : `Provincial Module under ${config.province || "selected province"}`}`}
              >
                <MapPin className="w-4 h-4 text-amber-200" />
                {config.province === "TOD" ? "Move to TOD" : config.province === "HRM" ? "Move to HRM" : "Move to PO"}
              </button>

              {/* Option to export standard PDF even if P12 profile is attached */}
              {Boolean(p12File?.base64 || signatureProfiles.find(p => p.id === selectedProfileId || (selectedUserId && p.user_Id === selectedUserId) || (currentUser?.id && p.user_Id === String(currentUser.id)))?.hasP12) && (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await downloadDtrVectorPdf(config, rows, signatureImage, false, null);
                      showNotification("✓ Exported standard CS Form 48 vector PDF (Unsigned Mode)!");
                    } catch (e: any) {
                      showNotification(`⚠️ Export failed: ${e.message}`);
                    }
                  }}
                  className="w-full py-1.5 px-3 rounded-lg bg-[#0F1422] hover:bg-[#182035] border border-dashed border-slate-700/70 text-slate-400 hover:text-slate-200 text-[10px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  title="Export standard CS Form 48 without applying digital certificate"
                >
                  <FileText className="w-3 h-3 text-slate-400" />
                  Save as Standard PDF (Without Digital Signature)
                </button>
              )}

              {/* Print Layout */}
              <button
                type="button"
                onClick={() => window.print()}
                className="w-full py-2.5 rounded-xl bg-[#151D2F] hover:bg-[#1C263D] border border-[#232F4D] text-slate-200 font-semibold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
                title="Trigger browser print dialog with optimized side-by-side 8.5x11 layout"
              >
                <Printer className="w-4 h-4 text-emerald-400" />
                Print Layout (Browser Print Dialog)
              </button>

              {/* Export XLSX */}
              <button
                type="button"
                onClick={() => exportDtrToExcel(config, rows)}
                className="w-full py-2 rounded-xl bg-[#111827] hover:bg-[#1E293B] border border-[#1E293B] text-slate-300 font-semibold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-emerald-400" />
                Export Document ( XLSX )
              </button>
            </div>

          </div>

          {/* RIGHT COLUMN: DUAL CS FORM NO. 48 PREVIEW */}
          <div className="flex-1 bg-[#07090E] p-4 lg:p-8 flex justify-center items-start overflow-x-auto print:p-0 print:m-0 print:bg-white print:overflow-visible print:block">

            {/* Printable White Sheet Container (Contains 2 identical side-by-side Form 48s) */}
            <div className="bg-white text-black p-6 rounded shadow-2xl w-full max-w-[1050px] min-w-[860px] grid grid-cols-2 gap-6 print:shadow-none print:p-0 print:m-0 print:max-w-none print:w-full print:gap-4 print:grid-cols-2 select-text">

              {/* COPY 1 (LEFT FORM) */}
              <DtrFormCopy
                config={config}
                rows={rows}
                totalUndertime={totalUndertime}
                signatureImage={signatureImage}
                hasP12={Boolean(p12File?.base64 || signatureProfiles.find(p => p.id === selectedProfileId || (selectedUserId && p.user_Id === selectedUserId) || (currentUser?.id && p.user_Id === String(currentUser.id)))?.hasP12)}
                p12SignerName={p12SignerIdentity?.commonName}
                onCellChange={handleCellChange}
                onToggleRowType={handleToggleRowType}
                onShowValidationStatus={() => setShowValidationStatusModal(true)}
              />

              {/* COPY 2 (RIGHT FORM) */}
              <DtrFormCopy
                config={config}
                rows={rows}
                totalUndertime={totalUndertime}
                signatureImage={signatureImage}
                hasP12={Boolean(p12File?.base64 || signatureProfiles.find(p => p.id === selectedProfileId || (selectedUserId && p.user_Id === selectedUserId) || (currentUser?.id && p.user_Id === String(currentUser.id)))?.hasP12)}
                p12SignerName={p12SignerIdentity?.commonName}
                onCellChange={handleCellChange}
                onToggleRowType={handleToggleRowType}
                onShowValidationStatus={() => setShowValidationStatusModal(true)}
              />

            </div>

          </div>

        </div>
      )}

      {/* Signature Validation Status Modal (Matching Image 2) */}
      <DtrSignatureValidationModal
        isOpen={showValidationStatusModal}
        onClose={() => setShowValidationStatusModal(false)}
        signerName={config.employeeName}
      />

      {/* ========================================================================= */}
      {/* OPEN TIME CLOCK (OTC) LOGIN & READY DIALOG MODAL                          */}
      {/* ========================================================================= */}
      {showOtcDialog && otcDialogData && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in">
          <div className="bg-[#0D1322] border border-blue-500/40 rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl relative">
            
            {otcDialogData.success ? (
              <>
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-2xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400 shadow-md shrink-0">
                      <Check className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-white uppercase tracking-wide">
                        Open Time Clock Connected
                      </h3>
                      <p className="text-[11px] text-emerald-400 font-semibold mt-0.5">
                        Credentials verified & time punches loaded
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowOtcDialog(false)}
                    className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="bg-[#111728] border border-[#1E293B] p-4 rounded-xl space-y-2.5 text-xs text-slate-300">
                  <div className="flex justify-between items-center pb-2 border-b border-[#1E293B]">
                    <span className="text-slate-400">Employee Profile:</span>
                    <span className="font-bold text-white text-right">{otcDialogData.employeeName}</span>
                  </div>
                  <div className="flex justify-between items-center pb-2 border-b border-[#1E293B]">
                    <span className="text-slate-400">OTC Username:</span>
                    <span className="font-mono font-semibold text-blue-300">{otcDialogData.userName}</span>
                  </div>
                  {otcDialogData.departmentName && (
                    <div className="flex justify-between items-center pb-2 border-b border-[#1E293B]">
                      <span className="text-slate-400">Department / Unit:</span>
                      <span className="text-slate-200 font-medium">{otcDialogData.departmentName}</span>
                    </div>
                  )}
                  <div className="flex justify-between items-center pb-2 border-b border-[#1E293B]">
                    <span className="text-slate-400">Target Period:</span>
                    <span className="font-bold text-amber-300">
                      {MONTH_NAMES[config.month]} {config.year}
                    </span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-slate-400">Action Scope:</span>
                    <span className="px-2 py-0.5 rounded bg-blue-500/20 text-blue-300 border border-blue-500/30 font-semibold text-[10.5px]">
                      {otcDialogData.scope}
                    </span>
                  </div>
                </div>

                <div className="p-3 bg-blue-950/40 border border-blue-500/30 rounded-xl text-xs text-blue-200 leading-relaxed space-y-1">
                  <p className="font-semibold text-white flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-blue-400" />
                    Live Synchronization Complete
                  </p>
                  <p className="text-[11px] text-slate-300">
                    <strong>{otcDialogData.totalPunches} punch logs</strong> were parsed into daily morning and afternoon slots for <strong className="text-white">{otcDialogData.scope}</strong>. Off-days and weekends have been automatically adapted.
                  </p>
                </div>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#1E293B]">
                  <button
                    type="button"
                    onClick={() => setShowOtcDialog(false)}
                    className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold transition-all shadow-md shadow-blue-900/40 cursor-pointer"
                  >
                    Review CS Form 48
                  </button>
                </div>
              </>
            ) : isOtcNetworkError(otcDialogData) ? (
              <>
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-2xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-400 shadow-md shrink-0">
                      <WifiOff className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-white uppercase tracking-wide">
                        Connection Notice
                      </h3>
                      <p className="text-[11px] text-amber-400 font-semibold mt-0.5">
                        Open Time Clock service unreachable
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowOtcDialog(false)}
                    className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="bg-[#191411] border border-amber-500/30 p-4 rounded-xl space-y-2.5 text-xs text-slate-300">
                  <p className="text-amber-200 font-medium">
                    {formatOtcErrorMessage(otcDialogData.error || otcDialogData.message, true)}
                  </p>
                  <ul className="list-disc list-inside text-[11px] text-slate-400 space-y-1 pt-1 border-t border-amber-500/20">
                    <li>Your Open Time Clock credentials may be valid, but the system could not reach the synchronization server.</li>
                    <li>If testing locally, ensure the backend server is running (<code>npm run server</code> or <code>npm run dev</code>).</li>
                    <li>You can continue editing, reviewing, and exporting your DTR in manual mode at any time.</li>
                  </ul>
                </div>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#1E293B]">
                  <button
                    type="button"
                    onClick={() => {
                      setShowOtcDialog(false);
                      handleOtcLoginAndFetch();
                    }}
                    className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold transition-all shadow-md shadow-amber-900/40 cursor-pointer"
                  >
                    Retry Connection
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowOtcDialog(false);
                      setIsOtcHidden(false);
                    }}
                    className="px-4 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-white text-xs font-bold transition-all cursor-pointer"
                  >
                    Edit Credentials
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowOtcDialog(false)}
                    className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold transition-all shadow-md cursor-pointer"
                  >
                    Manual Mode
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-2xl bg-red-500/20 border border-red-500/40 flex items-center justify-center text-red-400 shadow-md shrink-0">
                      <ShieldAlert className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-white uppercase tracking-wide">
                        Authentication Failed
                      </h3>
                      <p className="text-[11px] text-red-400 font-semibold mt-0.5">
                        Open Time Clock credentials not recognized
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowOtcDialog(false)}
                    className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="bg-[#181119] border border-red-500/30 p-4 rounded-xl space-y-2.5 text-xs text-slate-300">
                  <p className="text-red-200 font-medium">
                    {formatOtcErrorMessage(otcDialogData.error || otcDialogData.message, false)}
                  </p>
                  <ul className="list-disc list-inside text-[11px] text-slate-400 space-y-1 pt-1 border-t border-red-500/20">
                    <li>Verify your Open Time Clock account username (e.g. <code>Ace M.</code> or full name).</li>
                    <li>Ensure your company account is registered under Company ID <code>94324</code>.</li>
                    <li>Check that your credentials are typed accurately.</li>
                  </ul>
                </div>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#1E293B]">
                  <button
                    type="button"
                    onClick={() => {
                      setShowOtcDialog(false);
                      setIsOtcHidden(false);
                    }}
                    className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-bold transition-all shadow-md shadow-red-900/40 cursor-pointer"
                  >
                    Re-enter Credentials
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowOtcDialog(false)}
                    className="px-4 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-white text-xs font-bold transition-all cursor-pointer"
                  >
                    Continue in Manual Mode
                  </button>
                </div>
              </>
            )}

          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* PNPKI .P12 PASSWORD REQUIREMENT MODAL                                     */}
      {/* ========================================================================= */}
      {showPasswordModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#0D1322] border border-blue-500/40 rounded-2xl w-full max-w-md shadow-2xl overflow-hidden p-6 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-blue-500/10 border border-blue-500/30 flex items-center justify-center shrink-0">
                <ShieldAlert className="w-5 h-5 text-blue-400" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-white uppercase tracking-wide">
                  {passwordModalReason === "account_sign"
                    ? "Account Password Required"
                    : "PNPKI .p12 Password Required"}
                </h3>
                <p className="text-xs text-slate-400">
                  {passwordModalReason === "account_sign"
                    ? "Enter your web application login password to authorize and digitally sign this DTR."
                    : passwordModalReason === "save"
                      ? "Enter password before saving your .p12 certificate profile."
                      : passwordModalReason === "apply"
                        ? "Enter your .p12 password to unlock and apply this digital signature to your DTR."
                        : "Enter your .p12 password to authorize and digitally sign this DTR."}
                </p>
              </div>
            </div>

            {p12File && passwordModalReason !== "account_sign" && (
              <div className="px-3 py-2 rounded-lg bg-[#151D2F] border border-[#232F4D] flex items-center justify-between text-xs">
                <span className="text-slate-300 font-mono truncate max-w-[260px] flex items-center gap-1.5">
                  <FileKey className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                  {p12File.name}
                </span>
                <span className="text-[10px] text-emerald-400 font-mono">
                  {(p12File.size / 1024).toFixed(1)} KB
                </span>
              </div>
            )}

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-300">
                {passwordModalReason === "account_sign"
                  ? `Account Login Password (${currentUser?.email || currentUser?.name || "User"}):`
                  : "Keystore Passphrase / PIN:"}
              </label>
              <div className="relative flex items-center">
                <input
                  type={showP12Password ? "text" : "password"}
                  value={modalPasswordInput}
                  onChange={(e) => {
                    setModalPasswordInput(e.target.value);
                    setModalPasswordError("");
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleConfirmPasswordModal();
                  }}
                  autoFocus
                  placeholder={
                    passwordModalReason === "account_sign"
                      ? "Enter your account login password..."
                      : "Enter certificate password..."
                  }
                  className="w-full bg-[#151D2F] border border-[#232F4D] focus:border-blue-500 rounded-xl px-3 py-2 text-xs text-white placeholder:text-slate-500 pr-10 focus:outline-none transition-colors"
                />
                <button
                  type="button"
                  onClick={() => setShowP12Password(!showP12Password)}
                  className="absolute right-3 text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
                >
                  {showP12Password ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>

              {modalPasswordError && (
                <p className="text-[11px] text-red-400 font-medium pt-0.5">
                  {modalPasswordError}
                </p>
              )}
            </div>

            {passwordModalReason !== "account_sign" && (
              <label className="flex items-center gap-2 text-xs text-slate-400 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={savePasswordToDb}
                  onChange={(e) => setSavePasswordToDb(e.target.checked)}
                  className="rounded border-slate-700 bg-slate-800 text-blue-600 focus:ring-0 cursor-pointer"
                />
                <span>Remember and save password in Turso profile</span>
              </label>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#1A2235]">
              <button
                type="button"
                onClick={() => {
                  setShowPasswordModal(false);
                  setModalPasswordError("");
                  setPendingApplyProfile(null);
                }}
                className="px-4 py-2 rounded-xl bg-[#151D2F] hover:bg-[#1E293B] text-slate-300 hover:text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmPasswordModal}
                className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold transition-colors cursor-pointer flex items-center gap-1.5 shadow-lg shadow-blue-900/40"
              >
                <Check className="w-3.5 h-3.5" />
                {passwordModalReason === "account_sign"
                  ? "Authorize & Sign"
                  : passwordModalReason === "save"
                    ? "Save Profile"
                    : passwordModalReason === "apply"
                      ? "Unlock & Apply"
                      : "Authorize & Sign"}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}

interface DtrFormCopyProps {
  config: DtrConfig;
  rows: DtrRow[];
  totalUndertime: { hours: number; minutes: number };
  signatureImage?: string | null;
  hasP12?: boolean;
  p12SignerName?: string;
  onCellChange: (dayIndex: number, field: keyof DtrRow, value: string) => void;
  onToggleRowType: (dayIndex: number) => void;
  onShowValidationStatus?: () => void;
}

function DtrFormCopy({
  config,
  rows,
  totalUndertime,
  signatureImage,
  hasP12,
  p12SignerName,
  onCellChange,
  onToggleRowType,
  onShowValidationStatus,
}: DtrFormCopyProps) {
  return (
    <div className="p-2 flex flex-col justify-between font-sans text-[11px] leading-tight bg-white select-text">

      {/* Header */}
      <div className="text-center space-y-0.5">
        <div className="text-[9px] italic text-left tracking-tight font-sans">
          Civil Service Form No. 48
        </div>

        <h2 className="text-xs font-bold tracking-wider uppercase font-sans mt-0.5">
          DAILY TIME RECORD
        </h2>
        <div className="text-[9px] tracking-widest text-slate-700">----- oOo -----</div>

        {/* Employee Name */}
        <div className="pt-2">
          <div className="border-b border-black text-center font-bold text-xs uppercase tracking-wide px-2 pb-0.5 min-h-[18px]">
            {config.employeeName || "PERSONNEL"}
          </div>
          <div className="text-[8px] text-slate-600 font-sans tracking-tight pt-0.5">
            (Name)
          </div>
        </div>

        {/* Period */}
        <div className="flex items-center justify-between pt-1 text-[9.5px]">
          <span className="italic font-sans">For the month of</span>
          <span className="font-bold border-b border-black flex-1 text-center font-sans tracking-wide ml-1 uppercase">
            {config.periodText || "AUGUST 01-31, 2026"}
          </span>
        </div>

        {/* Office Hours (Matching Image 1 & Image 2) */}
        <div className="text-[8px] text-left pt-1.5 flex items-start justify-between">
          <div className="italic font-sans leading-tight">
            Office hours for arrival<br />
            and departure
          </div>
          <div className="space-y-1 text-right flex-1 pl-3">
            <div className="flex items-center justify-end gap-1 text-[8px]">
              <span className="italic font-sans">Regular days</span>
              <span className="border-b border-black inline-block min-w-[100px] text-center font-sans font-bold px-1">
                {config.regularHours && config.regularHours.trim().toLowerCase() !== "regular days" ? config.regularHours : "\u00A0"}
              </span>
            </div>
            <div className="flex items-center justify-end gap-1 text-[8px]">
              <span className="italic font-sans">Saturdays</span>
              <span className="border-b border-black inline-block min-w-[100px] text-center font-sans font-bold px-1">
                {config.saturdayHours && config.saturdayHours.trim().toLowerCase() !== "saturdays" ? config.saturdayHours : "\u00A0"}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Grid Table */}
      <div className="my-2 border border-black">
        <table className="w-full text-center border-collapse text-[8.5px]">
          <thead>
            <tr className="border-b border-black bg-slate-100/90 font-bold">
              <th rowSpan={2} className="border-r border-black w-6 py-0.5">Days</th>
              <th colSpan={2} className="border-r border-black py-0.5">A.M.</th>
              <th colSpan={2} className="border-r border-black py-0.5">P.M.</th>
              <th colSpan={2} className="py-0.5">Undertime</th>
            </tr>
            <tr className="border-b border-black bg-slate-100/90 text-[7.5px] font-semibold">
              <th className="border-r border-black w-10 py-0.5">Arrival</th>
              <th className="border-r border-black w-10 py-0.5">Departure</th>
              <th className="border-r border-black w-10 py-0.5">Arrival</th>
              <th className="border-r border-black w-10 py-0.5">Departure</th>
              <th className="border-r border-black w-8 py-0.5">Hours</th>
              <th className="w-8 py-0.5">Minutes</th>
            </tr>
          </thead>

          <tbody className="divide-y divide-black text-[9px]">
            {rows.map((row, idx) => {
              if (row.isCustomLabel) {
                const labelUpper = (row.customLabel || "").trim().toUpperCase();
                const isWeekend = labelUpper.includes("SATURDAY") || labelUpper.includes("SUNDAY");
                const isNoWork = labelUpper.includes("NO WORK");
                const rowBg = isWeekend ? "#e5e7eb" : "#ffffff";
                const rowClass = isWeekend
                  ? "h-[14px] bg-gray-200 hover:bg-gray-300/80 transition-colors group"
                  : "h-[14px] bg-white hover:bg-slate-50 transition-colors group";
                const cellBgClass = isWeekend ? "bg-gray-200" : "bg-white";

                return (
                  <tr
                    key={row.day}
                    style={{ backgroundColor: rowBg }}
                    className={rowClass}
                  >
                    <td
                      style={{ backgroundColor: rowBg }}
                      className={`border-r border-black font-bold text-center px-0.5 py-0 ${cellBgClass}`}
                    >
                      <div className="flex items-center justify-between px-0.5 min-h-[14px]">
                        <span className="text-[9px] font-bold text-black">{row.day}</span>
                        <button
                          type="button"
                          onClick={() => onToggleRowType(idx)}
                          title="Split into time columns"
                          className="p-0.5 rounded transition-all cursor-pointer bg-amber-200 hover:bg-amber-300 text-amber-900 print:hidden"
                        >
                          <Split className="w-2.5 h-2.5 text-amber-800" />
                        </button>
                      </div>
                    </td>
                    <td
                      colSpan={6}
                      style={{ backgroundColor: rowBg }}
                      className={`text-center tracking-wider text-[8.5px] uppercase py-0 px-1 ${cellBgClass} ${
                        isNoWork ? "italic font-semibold text-gray-400" : "font-bold text-black"
                      }`}
                    >
                      <div className="flex items-center justify-center gap-1 w-full">
                        {labelUpper.startsWith("GP-") && (
                          <span className="inline-flex items-center gap-0.5 px-1 py-0.2 rounded text-[7.5px] font-mono font-bold bg-blue-100 text-blue-800 border border-blue-300 print:hidden shrink-0 select-none">
                            <Ticket className="w-2 h-2 text-blue-600" />
                            GATE PASS
                          </span>
                        )}
                        <input
                          type="text"
                          value={row.customLabel || ""}
                          onChange={(e) => onCellChange(idx, "customLabel", e.target.value)}
                          placeholder="SATURDAY / SUNDAY / HOLIDAY"
                          className={`w-full text-center bg-transparent focus:bg-white focus:outline-none uppercase tracking-wider placeholder:text-slate-400 py-0 ${
                            isNoWork
                              ? "italic font-semibold text-gray-400 text-[8px]"
                              : "font-bold text-[8.5px] text-black"
                          }`}
                        />
                      </div>
                    </td>
                  </tr>
                );
              }

              return (
                <tr
                  key={row.day}
                  className="h-[14px] hover:bg-blue-50/50 transition-colors group"
                >
                  <td
                    className="border-r border-black font-bold text-center px-0.5 py-0 bg-slate-50/30"
                  >
                    <div className="flex items-center justify-between px-0.5 min-h-[14px]">
                      <span className="text-[9px] font-bold text-black">{row.day}</span>
                      <button
                        type="button"
                        onClick={() => onToggleRowType(idx)}
                        title="Merge into single Note column (e.g. Saturday, Sunday, Holiday)"
                        className="p-0.5 rounded transition-all cursor-pointer text-slate-300 hover:text-blue-700 hover:bg-blue-100 opacity-40 group-hover:opacity-100 print:hidden"
                      >
                        <Merge className="w-2.5 h-2.5 text-blue-600" />
                      </button>
                    </div>
                  </td>
                  <td className="border-r border-black py-0 px-0.5">
                    <input
                      type="text"
                      value={row.amArrival}
                      onChange={(e) => onCellChange(idx, "amArrival", e.target.value)}
                      onBlur={(e) => onCellChange(idx, "amArrival", formatTo12Hour(e.target.value))}
                      className="w-full text-center bg-transparent focus:bg-white focus:outline-none font-medium"
                    />
                  </td>
                  <td className="border-r border-black py-0 px-0.5">
                    <input
                      type="text"
                      value={row.amDeparture}
                      onChange={(e) => onCellChange(idx, "amDeparture", e.target.value)}
                      onBlur={(e) => onCellChange(idx, "amDeparture", formatTo12Hour(e.target.value))}
                      className="w-full text-center bg-transparent focus:bg-white focus:outline-none font-medium"
                    />
                  </td>
                  <td className="border-r border-black py-0 px-0.5">
                    <input
                      type="text"
                      value={row.pmArrival}
                      onChange={(e) => onCellChange(idx, "pmArrival", e.target.value)}
                      onBlur={(e) => onCellChange(idx, "pmArrival", formatTo12Hour(e.target.value))}
                      className="w-full text-center bg-transparent focus:bg-white focus:outline-none font-medium"
                    />
                  </td>
                  <td className="border-r border-black py-0 px-0.5">
                    <input
                      type="text"
                      value={row.pmDeparture}
                      onChange={(e) => onCellChange(idx, "pmDeparture", e.target.value)}
                      onBlur={(e) => onCellChange(idx, "pmDeparture", formatTo12Hour(e.target.value))}
                      className="w-full text-center bg-transparent focus:bg-white focus:outline-none font-medium"
                    />
                  </td>
                  <td className="border-r border-black py-0 px-0.5">
                    <input
                      type="text"
                      value={row.undertimeHours}
                      onChange={(e) => onCellChange(idx, "undertimeHours", e.target.value)}
                      className="w-full text-center bg-transparent focus:bg-white focus:outline-none font-medium text-slate-700"
                    />
                  </td>
                  <td className="py-0 px-0.5">
                    <input
                      type="text"
                      value={row.undertimeMinutes}
                      onChange={(e) => onCellChange(idx, "undertimeMinutes", e.target.value)}
                      className="w-full text-center bg-transparent focus:bg-white focus:outline-none font-medium text-slate-700"
                    />
                  </td>
                </tr>
              );
            })}

            {/* Total Row */}
            <tr className="border-t-2 border-black font-bold bg-slate-50 text-[9px]">
              <td colSpan={5} className="border-r border-black text-right pr-2 py-0.5 uppercase tracking-wider">
                TOTAL
              </td>
              <td className="border-r border-black text-center py-0.5">
                {totalUndertime.hours || "0"}
              </td>
              <td className="text-center py-0.5">
                {totalUndertime.minutes || "0"}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* Certification Footer (Strictly matching Image 2 - Fully stretched across table) */}
      <div className="mt-3.5 space-y-2.5 font-sans leading-tight">
        <div className="italic text-[11px] leading-[1.35] w-full select-text">
          <div className="flex justify-between w-full">
            {"I certify on my honor that the above is a true and correct report of the".split(" ").map((w, i) => (
              <span key={i}>{w}</span>
            ))}
          </div>
          <div className="flex justify-between w-full">
            {"hours of work performed, record of which was made daily at the time of".split(" ").map((w, i) => (
              <span key={i}>{w}</span>
            ))}
          </div>
          <div className="text-left">
            arrival and departure from office.
          </div>
        </div>

        {/* Employee Signature Area */}
        <div className="pt-2 flex flex-col items-center">
          {hasP12 ? (
            <div
              onClick={() => onShowValidationStatus?.()}
              className="bg-transparent px-2.5 py-1 flex items-center gap-2 cursor-pointer hover:bg-blue-500/10 hover:ring-1 hover:ring-blue-400/40 rounded transition-all mb-1"
              title="Click to view official PNPKI Digital Signature Validation Status"
            >
              {signatureImage && (
                <img
                  src={signatureImage}
                  alt="Signature"
                  className="h-6 max-w-[65px] object-contain mix-blend-multiply"
                />
              )}
              <div className="text-[7.5px] font-sans text-left leading-tight text-black">
                <div className="font-normal text-[8px]">Digitally signed</div>
                <div>by {(p12SignerName || config.employeeName || "PERSONNEL").trim()}</div>
                {config.includeDateTime !== false && (
                  <div className="text-[6.5px] font-mono text-slate-800">
                    Date: {config.signingDateTime || formatPnpkiDate(new Date())}
                  </div>
                )}
              </div>

            </div>
          ) : signatureImage ? (
            <div className="flex flex-col items-center mb-1">
              <img
                src={signatureImage}
                alt="PNPKI Digital Signature"
                className="h-8 max-w-[130px] object-contain mix-blend-multiply drop-shadow-sm"
              />
            </div>
          ) : (
            <div className="h-6" />
          )}
          <div className="border-b border-black text-center font-bold uppercase tracking-wider text-[11px] font-sans pb-0.5 w-full">
            {config.employeeName || "PERSONNEL"}
          </div>
        </div>

        <p className="italic text-left pt-1.5 leading-tight text-[11px]">
          VERIFIED as to the prescribed office hours:
        </p>

        {/* Supervisor Signature Area with Space for Applying Digital Signature */}
        <div className="pt-2 flex flex-col items-center">
          {/* Space / Container for applying Supervisor Digital Signature */}
          <div className="h-8 min-h-[32px] flex items-center justify-center mb-1 w-full" />
          <div className="border-b border-black text-center font-bold uppercase tracking-wider text-[11px] font-sans pb-0.5 w-full">
            {config.supervisorName || "NORLY A. TABO"}
          </div>
          <div className="text-[9px] italic text-center font-sans text-black pt-1">
            {config.supervisorTitle || "OIC Chief - Technical Operations Division"}
          </div>
        </div>
      </div>

    </div>
  );
}
