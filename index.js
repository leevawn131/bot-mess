const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
if (isMainThread && typeof process.chdir === 'function') {
  try {
    process.chdir(__dirname);
  } catch (_) {}
}
process.env.TZ = "Asia/Ho_Chi_Minh";
process.on('unhandledRejection', (reason, promise) => {
  const detail = reason instanceof Error ? `${reason.stack || reason.message}` : String(reason);
  console.error('[⚠️] Unhandled Promise Rejection caught:', detail);
});
if (!isMainThread) {
  let workerCrashExiting = false;
  process.on('uncaughtException', (err) => {
    const detail = err instanceof Error ? `${err.stack || err.message}` : String(err);
    const cId = workerData?.clusterId || '?';
    console.error(`[WORKER CỤM ${cId}] ❌ Uncaught Exception:`, detail);
    if (workerCrashExiting) return;
    workerCrashExiting = true;
    if (typeof global.flushStatsToDisk === "function") {
      try {
        global.flushStatsToDisk();
      } catch (_) {}
    }
    process.exit(1);
  });
}
const fs = require("fs");
const path = require("path");
const { installFcaRuntimeGuard } = require(path.resolve(__dirname, "./src/utils/fcaRuntimeGuard"));
installFcaRuntimeGuard();
const login = require(path.resolve(__dirname, "./includes/f"));
const deviceVault = require(path.resolve(__dirname, "./src/utils/deviceVault"));
const fbHttpSessionEngine = require(path.resolve(__dirname, "./src/utils/fbHttpSessionEngine"));

// Helper yêu cầu Master khởi động lại RIÊNG luồng con của Cụm này (không ảnh hưởng các Cụm khác)
const requestWorkerRestart = (reason) => {
  if (typeof global.flushStatsToDisk === "function") {
    try {
      global.flushStatsToDisk();
    } catch (e) {}
  }
  if (!isMainThread && parentPort) {
    const cId = workerData?.clusterId || 1;
    const pName = workerData?.profileName || 'Default';
    console.warn(`[WORKER CỤM ${cId}] 🔄 Yêu cầu Master khởi động lại RIÊNG luồng Cụm ${cId} (${reason})...`);
    parentPort.postMessage({
      type: "restart_worker",
      clusterId: cId,
      profileName: pName
    });
  } else {
    scheduleLoginRetry(reason, 5000);
  }
};

// Hook bắt lỗi Appstate / Cookie / Blocked từ FCA Logger để tự động cào lại cookie khi cookie die
const fcaFailureInFlight = new Set();
if (global.Fca && global.Fca.Require && global.Fca.Require.logger) {
  const origLoggerError = global.Fca.Require.logger.Error;
  const origLoggerWarning = global.Fca.Require.logger.Warning;

  const handleFcaFailure = (msg) => {
    const isFatal = msg.includes('Appstate') || 
                    msg.includes('Cookie Của Bạn Đã Bị Lỗi') || 
                    msg.includes('ErrAppState');

    if (isFatal) {
      const activeProf = global.current_logging_profile || (!isMainThread && workerData && workerData.profileName ? workerData.profileName : 'Default');
      if (fcaFailureInFlight.has(activeProf)) return;
      fcaFailureInFlight.add(activeProf);
      console.warn(`[🚨 CẢNH BÁO FCA] Cookie của Profile "${activeProf}" bị lỗi / checkpoint / block! Đang kiểm tra & làm mới qua tầng HTTP/TLS nhẹ...`);

      recoverOrRefreshProfileSession(activeProf, `FCA logger failure: ${msg.slice(0, 120)}`, { rotateOnFailure: true })
        .catch(() => {
          requestWorkerRestart(`khôi phục sau lỗi FCA cho ${activeProf}`);
        })
        .finally(() => {
          fcaFailureInFlight.delete(activeProf);
        });
    }
  };

  global.Fca.Require.logger.Error = function(...args) {
    const msg = args.map(a => String(a || '')).join(' ');
    handleFcaFailure(msg);
    return origLoggerError.apply(this, args);
  };

  global.Fca.Require.logger.Warning = function(...args) {
    const msg = args.map(a => String(a || '')).join(' ');
    handleFcaFailure(msg);
    return origLoggerWarning.apply(this, args);
  };
}
const {
  checkPermission,
  getGroupMode,
} = require(path.resolve(__dirname, "./modules/utils/checkPermission"));
const { startModeScheduler } = require(path.resolve(__dirname, "./modules/utils/modeScheduler"));
const {
  runAiConversation,
  normalizeText,
} = require(path.resolve(__dirname, "./modules/utils/aiAssistant"));
const {
  ensureMentionsFromHistory: ensureMentionsResolved,
} = require(path.resolve(__dirname, "./modules/utils/mentionResolver"));
const {
  getThreadInfoCached,
  clearThreadInfoCache,
  syncThreadAdminRealtime,
  syncThreadNameRealtime,
  syncThreadNicknameRealtime,
  syncThreadParticipantRealtime,
  syncThreadImageRealtime,
  syncThreadThemeRealtime,
} = require(path.resolve(__dirname, "./modules/utils/threadInfo"));
const accountProfilesManager = require(path.resolve(__dirname, "./src/managers/accountProfilesManager"));
const clusterGroupTracker = require(path.resolve(__dirname, "./src/managers/clusterGroupTracker"));
const { execute } = require(path.resolve(__dirname, "./modules/utils/database"));
// Tạm tắt console.error khi gọi getThreadHistory để ws3-fca không spam log (dùng ref-counter an toàn đa bất đồng bộ)
let _quietDepth = 0;
let _realConsoleError = null;
async function _quietGetThreadHistory(api, threadID, limit) {
  if (_quietDepth === 0) {
    _realConsoleError = console.error;
    console.error = () => { };
  }
  _quietDepth++;
  try {
    return await api.getThreadHistory(threadID, limit);
  } finally {
    _quietDepth = Math.max(0, _quietDepth - 1);
    if (_quietDepth === 0 && _realConsoleError) {
      console.error = _realConsoleError;
      _realConsoleError = null;
    }
  }
}

global._quietGetThreadHistory = _quietGetThreadHistory;

const DAILY_TOP_STATE_PATH = path.join(
  __dirname,
  "cache",
  "checktt_daily_top_state.json",
);
const MONTHLY_TOP_STATE_PATH = path.join(
  __dirname,
  "cache",
  "checktt_monthly_top_state.json",
);

// 1. LOAD CONFIG
let config;
try {
  config = require(path.resolve(__dirname, "./config.json"));
} catch {
  config = { prefix: "!", adminIDs: [] };
}

// Add database config
const { getDatabaseConfig } = require(path.resolve(__dirname, "./modules/utils/envConfig"));
config.database = {
  ...getDatabaseConfig(),
  name: getDatabaseConfig().database, // Add 'name' field for compatibility
};

// Set global config
global.config = config;

// Global client & data initialization for compatibility
if (!global.client) global.client = {};
if (!global.client.handleReply) global.client.handleReply = [];
if (!global.client.handleReaction) global.client.handleReaction = [];
if (!global.data) global.data = { threadData: new Map(), threadInfo: new Map(), allThreadID: [], allUserID: [], userBanned: new Map(), threadBanned: new Map(), commandBanned: new Map() };
if (!global.data.threadData) global.data.threadData = new Map();

// 🧹 TTL Eviction Cleaner: Quét và dọn dẹp context reply/reaction quá hạn (TTL = 10 phút) định kỳ mỗi 5 phút để chống rò rỉ RAM
const HANDLE_CONTEXT_TTL_MS = 10 * 60 * 1000;
const _handleCleanerTimer = setInterval(() => {
  const now = Date.now();
  if (Array.isArray(global.client.handleReply)) {
    global.client.handleReply = global.client.handleReply.filter((item) => {
      if (!item || typeof item !== "object") return false;
      let createdAt = item.createdAt || item.timestamp || (item.time ? new Date(item.time).getTime() : 0) || item._seenAt;
      if (!createdAt) {
        item._seenAt = now;
        return true;
      }
      return (now - createdAt) < HANDLE_CONTEXT_TTL_MS;
    });
  }
  if (Array.isArray(global.client.handleReaction)) {
    global.client.handleReaction = global.client.handleReaction.filter((item) => {
      if (!item || typeof item !== "object") return false;
      let createdAt = item.createdAt || item.timestamp || item._seenAt;
      if (!createdAt) {
        item._seenAt = now;
        return true;
      }
      return (now - createdAt) < HANDLE_CONTEXT_TTL_MS;
    });
  }
}, 5 * 60 * 1000);
if (typeof _handleCleanerTimer.unref === "function") _handleCleanerTimer.unref();

// 2. LOAD APPSTATE
const APPSTATE_PATH = path.join(__dirname, "runtime", "appstate.json");
const LEGACY_APPSTATE_PATH = path.join(__dirname, "appstate.json");

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

// Acquire lockdir nguyên tử (mkdir) — chờ ASYNC để không block event loop worker.
// Lock rác (tiến trình giữ lock đã chết) cũ hơn 5 phút sẽ bị phá bỏ.
async function acquireExtractorLock(lockDir, profileName) {
  let waitCount = 0;
  for (;;) {
    try {
      fs.mkdirSync(lockDir);
      return true;
    } catch (e) {
      if (e.code === 'EEXIST') {
        try {
          const st = fs.statSync(lockDir);
          if (Date.now() - st.mtimeMs > 5 * 60 * 1000) {
            console.log(`[!] Phá khóa extractor.lock rác (tồn tại quá 5 phút)...`);
            try { fs.rmdirSync(lockDir); } catch (ex) {}
            continue;
          }
        } catch (ex) {}
        waitCount++;
        if (waitCount > 240) { // Chờ tối đa 12 phút rồi bỏ cuộc -> xoay sang nick dự phòng
          console.log(`[!] Chờ khóa extractor quá lâu (12 phút) cho Profile ${profileName}. Bỏ qua chờ...`);
          return false;
        }
        if (waitCount === 1 || waitCount % 10 === 0) {
          console.log(`[⏳] Đang chờ tiến trình lấy cookie khác hoàn tất (đợi tới lượt Profile: ${profileName})...`);
        }
        await sleepMs(3000);
      } else {
        return true; // Lỗi khác: cứ chạy để không chết tính năng
      }
    }
  }
}

// Trả về Promise<boolean>. Dùng spawn ASYNC với --http-only (Zero-Browser) để bảo vệ RAM/CPU VPS.
const runAutoExtractor = async (profileName = "") => {
  const lockDir = path.resolve(__dirname, "runtime", "extractor.lock");
  const gotLock = await acquireExtractorLock(lockDir, profileName);

  try {
    console.log(`🔄 Đang làm mới AppState qua tầng HTTP/TLS nhẹ (--http-only) cho Profile: ${profileName || "Tất cả"}...`);
    const args = [path.resolve(__dirname, "export-appstate.js")];
    if (profileName) args.push(profileName);
    args.push("--http-only", "--no-restart");

    await new Promise((resolve) => {
      const { spawn } = require("child_process");
      const child = spawn("node", args, { stdio: "inherit" });
      child.on("error", (e) => {
        console.error("❌ Không khởi chạy được export-appstate.js:", e.message);
        resolve();
      });
      child.on("exit", () => resolve());
    });

    let checkPath = null;
    if (profileName) {
      checkPath = path.resolve(__dirname, "runtime", "appstates", `appstate_${profileName}.json`);
    } else {
      checkPath = fs.existsSync(APPSTATE_PATH) ? APPSTATE_PATH : LEGACY_APPSTATE_PATH;
    }
    if (fs.existsSync(checkPath)) {
      const content = fs.readFileSync(checkPath, "utf8").trim();
      if (content && content !== "[]" && content !== "{}") {
        try {
          const parsed = JSON.parse(content);
          if (Array.isArray(parsed) && parsed.length > 0) {
            const lastCheckPath = path.resolve(__dirname, "cache", "top_reports_last_check.json");
            if (fs.existsSync(lastCheckPath)) fs.unlinkSync(lastCheckPath);
            return true;
          }
        } catch (ex) {}
      }
    }
  } catch (e) {
    console.error("❌ Lỗi khi chạy script làm mới AppState (--http-only):", e.message);
  } finally {
    if (gotLock) { try { fs.rmdirSync(lockDir); } catch (e) {} }
  }
  return false;
};

const sessionRecoveryInFlight = new Set();

function writeProfileAppstateAtomic(profileName, appStateArray) {
  const targetPath = path.resolve(__dirname, "runtime", "appstates", `appstate_${profileName}.json`);
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(appStateArray, null, 2), "utf8");
  fs.renameSync(tmpPath, targetPath);
}

/**
 * Bảo toàn cookie thiết bị (`datr`/`sb`) trước khi kiểm tra phiên qua HTTP/2 + Chrome TLS.
 * Chỉ xóa `appstate` và gọi `--http-only` extractor khi phiên thực sự hết hạn.
 */
const recoverOrRefreshProfileSession = async (profileName, reason = "lỗi phiên", options = {}) => {
  const targetProfile = String(profileName || "").trim() || "Default";
  if (sessionRecoveryInFlight.has(targetProfile)) {
    return false;
  }
  sessionRecoveryInFlight.add(targetProfile);

  const rotateOnFailure = options.rotateOnFailure !== false;
  const profileAppstatePath = path.resolve(__dirname, "runtime", "appstates", `appstate_${targetProfile}.json`);

  try {
    // Bước 1: Bảo tồn ngay datr/sb từ appstate hiện tại vào deviceVault trước khi probe hoặc xóa
    if (fs.existsSync(profileAppstatePath)) {
      try {
        const existingParsed = JSON.parse(fs.readFileSync(profileAppstatePath, "utf8"));
        if (Array.isArray(existingParsed) && existingParsed.length > 0 && typeof existingParsed[0] === "object") {
          deviceVault.harvestDeviceCookies(targetProfile, existingParsed, {
            userAgent: config.fca?.userAgent || deviceVault.getProfileFingerprint(targetProfile).userAgent,
          });
        }
      } catch (_) {}
    }

    // Bước 2: Probe & làm mới nhẹ qua HTTP/2 + Chrome TLS (~12MB RAM)
    const probe = await fbHttpSessionEngine.probeAndRefreshAppState(targetProfile);

    if (probe.ok && Array.isArray(probe.appState) && probe.appState.length > 0) {
      writeProfileAppstateAtomic(targetProfile, probe.appState);
      console.log(`[✅ TẦNG 1] AppState của "${targetProfile}" vẫn sống & đã được làm mới qua HTTP/TLS (${reason}). Không cần mở trình duyệt!`);
      requestWorkerRestart(`làm mới AppState qua HTTP/TLS cho ${targetProfile}`);
      return true;
    }

    if (probe.status === "network_error") {
      console.warn(`[⚠️ MẠNG] Lỗi mạng khi kiểm tra "${targetProfile}" (${probe.error || reason}). Giữ nguyên AppState & thử kết nối lại.`);
      requestWorkerRestart(`kết nối lại sau lỗi mạng cho ${targetProfile}`);
      return false;
    }

    // Nếu thực sự bị checkpoint hoặc captcha -> Xóa appstate hỏng (datr/sb đã lưu ở Bước 1) & xoay ca ngay
    if (probe.status === "checkpoint" || probe.status === "captcha") {
      try {
        if (fs.existsSync(profileAppstatePath)) fs.unlinkSync(profileAppstatePath);
      } catch (_) {}
      console.warn(`[🛑 ${probe.status.toUpperCase()}] Profile "${targetProfile}" bị dính ${probe.status} (${probe.url || ""}). Dừng thử lại & chuyển sang xoay ca!`);
      if (rotateOnFailure) {
        const rotated = await handleProfileCheckpointAndRotate(targetProfile, `Phát hiện ${probe.status}: ${reason}`);
        if (!rotated) {
          requestWorkerRestart(`chờ khôi phục sau ${probe.status} cho ${targetProfile}`);
        }
      } else {
        requestWorkerRestart(`tạm dừng sau ${probe.status} cho ${targetProfile}`);
      }
      return false;
    }

    // Bước 3: Session thực sự đã logout / thiếu / lỗi định dạng -> Xóa file cũ & gọi --http-only extractor (Tầng 1b + Tầng 2)
    try {
      if (fs.existsSync(profileAppstatePath)) {
        fs.unlinkSync(profileAppstatePath);
        console.log(`[🗑️] Đã xóa appstate hết hạn của "${targetProfile}" (đã bảo tồn datr/sb) để khôi phục qua tầng HTTP/TLS.`);
      }
    } catch (_) {}

    const extracted = await runAutoExtractor(targetProfile);
    if (extracted) {
      requestWorkerRestart(`khôi phục AppState mới cho ${targetProfile}`);
      return true;
    }

    if (rotateOnFailure) {
      const rotated = await handleProfileCheckpointAndRotate(targetProfile, reason);
      if (!rotated) {
        requestWorkerRestart(`thử lại đăng nhập cho ${targetProfile}`);
      }
    } else {
      requestWorkerRestart(`thử lại đăng nhập cho ${targetProfile}`);
    }
    return false;
  } catch (err) {
    console.error(`❌ Lỗi trong recoverOrRefreshProfileSession("${targetProfile}"):`, err.message);
    requestWorkerRestart(`lỗi khôi phục phiên cho ${targetProfile}`);
    return false;
  } finally {
    sessionRecoveryInFlight.delete(targetProfile);
  }
};

const loadAppStateCredentials = () => {
  let appStatePath = fs.existsSync(APPSTATE_PATH)
    ? APPSTATE_PATH
    : LEGACY_APPSTATE_PATH;

  let hasAppState = false;
  if (fs.existsSync(appStatePath)) {
    try {
      const content = fs.readFileSync(appStatePath, "utf8").trim();
      if (content && content !== "[]" && content !== "{}") {
        const parsed = JSON.parse(content);
        if (Array.isArray(parsed)) {
          // Định dạng chưa mã hóa (có key c_user / i_user)
          const hasRawCookies = parsed.some(c => typeof c === 'object' && c !== null && (c.key === 'c_user' || c.key === 'i_user'));
          // Định dạng đã bị FCA mã hóa (mảng các chuỗi hex dài)
          const isEncrypted = parsed.length > 0 && typeof parsed[0] === 'string' && parsed[0].length > 50;

          if (hasRawCookies || isEncrypted) {
            hasAppState = true;
          }
        }
      }
    } catch (e) {
      // Invalid JSON
    }
  }

  if (!hasAppState) {
    console.log("⚠️  Không tìm thấy appstate.json hợp lệ. Sẽ dựa vào cơ chế multi-profile để tự động lấy từng Profile...");
    if (fs.existsSync(APPSTATE_PATH)) {
      appStatePath = APPSTATE_PATH;
    } else if (fs.existsSync(LEGACY_APPSTATE_PATH)) {
      appStatePath = LEGACY_APPSTATE_PATH;
    }
  }

  try {
    const rawContent = fs.readFileSync(appStatePath, "utf8");
    const parsed = JSON.parse(rawContent);
    const hasRawCookies = Array.isArray(parsed) && parsed.some(c => typeof c === 'object' && c !== null && (c.key === 'c_user' || c.key === 'i_user'));
    const isEncrypted = Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === 'string' && parsed[0].length > 50;

    if (!hasRawCookies && !isEncrypted) {
      console.error("❌ File appstate.json không chứa cookie đăng nhập c_user hoặc i_user hợp lệ.");
      return null;
    }
    return {
      appState: parsed,
    };
  } catch (err) {
    console.error("❌ Thiếu hoặc lỗi định dạng file appstate.json");
    return null;
  }
};

function resolveCommand(commandName) {
  const key = String(commandName || "").trim().toLowerCase();
  if (!key || !global.commands || !(global.commands instanceof Map)) return null;

  const direct = global.commands.get(commandName) || global.commands.get(key);
  if (direct) return direct;

  for (const command of global.commands.values()) {
    const names = [command?.name, command?.config?.name]
      .concat(command?.aliases || [])
      .concat(command?.config?.aliases || [])
      .map((value) => String(value || "").trim().toLowerCase())
      .filter(Boolean);

    if (names.includes(key)) {
      return command;
    }
  }

  return null;
}

const RETRY_BASE_DELAY_MS = 5 * 20 * 1000;
const VERIFY_RETRY_DELAY_MS = 60 * 1000;
let loginRetryTimer = null;

const isUserIdRetrievalError = (err) => {
  const message = String(err?.message || err || "").toLowerCase();
  return message.includes("retrieving userid");
};

const scheduleLoginRetry = (reason, delayMs = RETRY_BASE_DELAY_MS) => {
  if (loginRetryTimer) clearTimeout(loginRetryTimer);

  const nextAttemptAt = new Date(Date.now() + delayMs).toLocaleString("vi-VN");
  console.error(
    `⏳ Sẽ thử đăng nhập lại sau ${Math.ceil(delayMs / 1000)} giây (${nextAttemptAt}): ${reason}`,
  );

  loginRetryTimer = setTimeout(() => {
    loginRetryTimer = null;
    attemptLogin();
  }, delayMs);
};

// --- FIX MENTIONS HELPER ---
const ensureMentions = async (api, event) => {
  return ensureMentionsResolved(api, event);
};

// --- HÀM QUÉT FILE ĐỆ QUY ---
const getAllFiles = (dirPath, arrayOfFiles) => {
  try {
    const files = fs.readdirSync(dirPath);
    arrayOfFiles = arrayOfFiles || [];
    files.forEach((file) => {
      const fullPath = path.join(dirPath, file);
      if (fs.statSync(fullPath).isDirectory()) {
        arrayOfFiles = getAllFiles(fullPath, arrayOfFiles);
      } else {
        if (file.endsWith(".js")) arrayOfFiles.push(fullPath);
      }
    });
    return arrayOfFiles;
  } catch {
    return [];
  }
};

console.log("⏳ Đang kết nối tới Facebook...");

const fcaOptions = {
  online: config.fca?.online ?? true,
  listenEvents: config.fca?.listenEvents ?? true,
  selfListen: config.fca?.selfListen ?? true,
  autoReconnect: config.fca?.autoReconnect ?? true, // Cho phép FCA tự kết nối lại MQTT khi mạng lắc nhẹ
  updatePresence: config.fca?.updatePresence ?? false,
  autoMarkDelivery: config.fca?.autoMarkDelivery ?? false,
  // Tắt autoMarkRead mặc định để tránh bắn hàng trăm request "đã xem" tức thì (<50ms) gây checkpoint
  autoMarkRead: String(process.env.FORCE_AUTO_MARK_READ || "").toLowerCase() === "true",
  enableE2EE: String(process.env.ENABLE_E2EE || "").toLowerCase() === "true",
  forceLogin: config.fca?.forceLogin ?? false,
  emitReady: config.fca?.emitReady ?? false,
  listenTyping: config.fca?.listenTyping ?? false,
  userAgent:
    config.fca?.userAgent ||
    deviceVault.DEFAULT_LINUX_CHROME_UA,
};

if (config.fca?.bypassRegion) {
  fcaOptions.bypassRegion = config.fca.bypassRegion;
}

// Initialize database pool
const { initializePool } = require("./modules/utils/database");
try {
  initializePool();
  console.log("✅ Database pool initialized");
  const { initAgentTables } = require(path.resolve(__dirname, "./src/agent/database/initAgentTables"));
  initAgentTables();
} catch (e) {
  console.error("❌ Failed to initialize database pool or agent tables:", e);
}

// =================================================================
// 🚀 QUẢN LÝ TIẾN TRÌNH MASTER & WORKER THREADS
// =================================================================
const activeWorkers = {};
const activeClusterUids = new Map(); // clusterId -> { uid, profileName }

if (isMainThread) {
  console.log("👑 [MASTER] Đang khởi động luồng Tổng Quản...");

  // 🚀 SERVER WEBHOOK SEPAY (CHỈ CHẠY TRÊN THREAD MASTER)
  const express = require("express");
  const crypto = require("crypto");
  const app = express();
  app.use(express.json());

  // Xác thực webhook SePay bằng API key từ header "Authorization: Apikey <token>" (so khớp constant-time).
  // Lấy key tại SePay -> Cài đặt -> API rồi set biến môi trường SEPAY_API_KEY.
  const SEPAY_API_KEY = String(process.env.SEPAY_API_KEY || "").trim();
  const verifySepayAuth = (req) => {
    if (!SEPAY_API_KEY) return false;
    const presented = String(req.headers["authorization"] || "")
      .replace(/^\s*apikey\s+/i, "")
      .replace(/^\s*bearer\s+/i, "")
      .trim();
    const a = Buffer.from(presented);
    const b = Buffer.from(SEPAY_API_KEY);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };

  app.post("/webhook/sepay", async (req, res) => {
    if (!verifySepayAuth(req)) {
      if (!SEPAY_API_KEY) {
        console.error("🚨 [SePay] Từ chối webhook: chưa cấu hình SEPAY_API_KEY trong .env (SePay → Cài đặt → API). Khởi động lại bot sau khi thêm key để kích hoạt nhận tiền tự động!");
      } else {
        console.error("🚨 [SePay] Từ chối webhook: API key không hợp lệ!");
      }
      return res.status(401).send({ success: false, message: "Unauthorized" });
    }
    console.log("💳 Nhận Webhook từ SePay:", req.body);
    const { transferAmount, content } = req.body;
    if (!content) return res.status(200).send({ success: false, message: "No content" });

    try {
      const { execute } = require("./modules/utils/database");
      const { ensureRentedGroupsSchema } = require("./modules/utils/rentalSchema");
      await ensureRentedGroupsSchema();

      const pendingTx = await execute(
        "SELECT * FROM transactions WHERE status = 'pending' AND ? LIKE ('%' || transaction_code || '%') LIMIT 1",
        [content],
      );

      if (pendingTx && pendingTx.length > 0) {
        const tx = pendingTx[0];
        if (transferAmount >= tx.amount) {
          await execute("UPDATE transactions SET status = 'success', updated_at = datetime('now') WHERE id = ?", [tx.id]);

          let months = Number(tx.months || 0);
          const isAdminPlan = tx.transaction_code.startsWith("ADM");

          if (!months || months <= 0) {
            if (isAdminPlan) {
              if (tx.amount >= 550000) months = 12;
              else if (tx.amount >= 280000) months = 6;
              else if (tx.amount >= 140000) months = 3;
              else months = 1;
            } else {
              if (tx.amount >= 275000) months = 12;
              else if (tx.amount >= 140000) months = 6;
              else if (tx.amount >= 70000) months = 3;
              else months = 1;
            }
          }

          const daysToAdd = months * 30;
          const existingGroup = await execute(
            "SELECT is_stopped, paused_remaining_ms FROM rented_groups WHERE thread_id = ?",
            [tx.thread_id]
          );

          if (existingGroup && existingGroup.length > 0 && existingGroup[0].is_stopped) {
            const addMs = daysToAdd * 24 * 60 * 60 * 1000;
            const newPausedMs = Number(existingGroup[0].paused_remaining_ms || 0) + addMs;
            await execute(
              "UPDATE rented_groups SET paused_remaining_ms = ?, renter_id = ?, rented_at = datetime('now'), is_admin_rental = ? WHERE thread_id = ?",
              [newPausedMs, tx.user_id, isAdminPlan ? 1 : 0, tx.thread_id]
            );
          } else {
            await execute(
              `INSERT INTO rented_groups (thread_id, expire_date, renter_id, rented_at, is_admin_rental, is_stopped, paused_remaining_ms)
              VALUES (?, datetime('now', '+' || ? || ' day'), ?, datetime('now'), ?, 0, 0)
              ON CONFLICT(thread_id) DO UPDATE SET
                expire_date = datetime(max(coalesce(expire_date, datetime('now')), datetime('now')), '+' || ? || ' day'),
                renter_id = ?, rented_at = datetime('now'), is_admin_rental = ?`,
              [tx.thread_id, daysToAdd, tx.user_id, isAdminPlan ? 1 : 0, daysToAdd, tx.user_id, isAdminPlan ? 1 : 0],
            );
          }

          console.log(`✅ Đã cộng ${daysToAdd} ngày cho nhóm ${tx.thread_id}`);
          try {
            const { clearRentalCache } = require("./modules/utils/rental");
            clearRentalCache(tx.thread_id);
          } catch (rentalCacheErr) { }

          // Tìm Cụm đang quản lý nhóm này để gửi tin nhắn thông báo thông qua Worker
          const binding = await execute("SELECT cluster_id FROM group_profile_bindings WHERE thread_id = ?", [tx.thread_id]);
          let clusterId = 1;
          if (binding && binding.length > 0) clusterId = binding[0].cluster_id;

          const adminGrantedMsg = isAdminPlan ? "\n👑 Quyền đổi mode đã được mở khóa cho tất cả QTV nhóm!" : "";
          const planName = isAdminPlan ? "ADMIN-BOT" : "THƯỜNG";
          const messageBody = `🎉 [ THANH TOÁN THÀNH CÔNG ] 🎉\n\nHệ thống đã nhận được ${transferAmount.toLocaleString("vi-VN")} VNĐ.\nNhóm của bạn đã được gia hạn thêm ${months} tháng sử dụng gói ${planName}!${adminGrantedMsg}\nCảm ơn bạn đã ủng hộ!`;

          if (activeWorkers[clusterId]) {
            activeWorkers[clusterId].postMessage({
              type: "send_message",
              threadID: tx.thread_id,
              body: messageBody
            });
          }
        }
      }
      res.status(200).send({ success: true });
    } catch (err) {
      console.error("❌ Lỗi xử lý webhook:", err);
      res.status(500).send({ success: false });
    }
  });

  const WEBHOOK_PORT = process.env.PORT || 3000;
  app.listen(WEBHOOK_PORT, () => {
    console.log(`🌐 Webhook Server đang chạy ở cổng ${WEBHOOK_PORT}`);
  });

  // 🎮 KHỞI ĐỘNG WEB GAME HUB & API BACKEND (CHỈ CHẠY TRÊN MASTER THREAD)
  try {
    const webApp = require(path.resolve(__dirname, "web/backend/app"));
    const webDb = require(path.resolve(__dirname, "web/backend/config/db"));
    const WEB_PORT = process.env.WEB_PORT || 3001;
    const WEB_HOST = process.env.WEB_HOST || "0.0.0.0";

    webDb.getDatabase();
    const webServer = webApp.listen(WEB_PORT, WEB_HOST, () => {
      console.log(`🎮 [Web Game Hub] Đang chạy tại: http://${WEB_HOST === "0.0.0.0" ? "localhost" : WEB_HOST}:${WEB_PORT}`);
    });

    webServer.on("error", (err) => {
      console.error("❌ [Web Game Hub] Lỗi khởi động Web Server:", err.message);
    });
  } catch (webErr) {
    console.error("❌ [Web Game Hub] Không thể nạp module Web Backend:", webErr.message);
  }

  // 🚀 KHỞI ĐỘNG CÁC WORKER (CÁC CỤM) CÓ GIÃN CÁCH (STAGGERED SPAWN)
  const TARGET_ALERT_THREAD = String(process.env.ALERT_THREAD_ID || '1523319575522034').trim();
  const PENDING_ALERTS_PATH = path.join(__dirname, 'runtime', 'pending_alerts.json');

  function savePendingAlert(body, threadID = TARGET_ALERT_THREAD) {
    try {
      let alerts = [];
      if (fs.existsSync(PENDING_ALERTS_PATH)) {
        alerts = JSON.parse(fs.readFileSync(PENDING_ALERTS_PATH, 'utf8') || '[]');
      }
      alerts.push({ body, threadID, createdAt: Date.now() });
      const dir = path.dirname(PENDING_ALERTS_PATH);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(PENDING_ALERTS_PATH, JSON.stringify(alerts, null, 2), 'utf8');
    } catch (e) {}
  }

  function flushPendingAlerts(worker) {
    if (!fs.existsSync(PENDING_ALERTS_PATH)) return;
    try {
      const raw = fs.readFileSync(PENDING_ALERTS_PATH, 'utf8');
      const alerts = JSON.parse(raw || '[]');
      if (Array.isArray(alerts) && alerts.length > 0) {
        alerts.forEach(item => {
          worker.postMessage({
            type: "send_message",
            threadID: item.threadID || TARGET_ALERT_THREAD,
            body: item.body
          });
        });
        fs.unlinkSync(PENDING_ALERTS_PATH);
        console.log(`[MASTER 🚀] Đã gửi vét ${alerts.length} cảnh báo tồn đọng qua luồng vừa online!`);
      }
    } catch (e) {}
  }

  function dispatchAlertMessage(alertBody, threadID = TARGET_ALERT_THREAD, failedClusterId = null) {
    let sent = false;
    for (const [cId, worker] of Object.entries(activeWorkers)) {
      if (worker && String(cId) !== String(failedClusterId)) {
        worker.postMessage({ type: "send_message", threadID, body: alertBody });
        console.log(`[MASTER 📢] Đã gửi thông báo Checkpoint qua Cụm ${cId} tới nhóm ${threadID}`);
        sent = true;
        break;
      }
    }
    if (!sent) {
      for (const [cId, worker] of Object.entries(activeWorkers)) {
        if (worker) {
          worker.postMessage({ type: "send_message", threadID, body: alertBody });
          console.log(`[MASTER 📢] Đã gửi thông báo Checkpoint qua Cụm ${cId} tới nhóm ${threadID}`);
          sent = true;
          break;
        }
      }
    }
    if (!sent) {
      savePendingAlert(alertBody, threadID);
      console.log(`[MASTER ⏳] Đã lưu cảnh báo Checkpoint vào hàng đợi chờ Cụm online để gửi tới nhóm ${threadID}.`);
    }
  }

  const clusterRestartAttempts = new Map();
  // 🫀 Heartbeat: worker báo sống mỗi 30s. Master phát hiện worker treo (event loop block)
  // khi quá 90s không có heartbeat -> terminate để cơ chế respawn tự xử lý.
  const workerHeartbeats = new Map();
  const HEARTBEAT_TIMEOUT_MS = 90000;
  setInterval(() => {
    const now = Date.now();
    for (const [cId, worker] of Object.entries(activeWorkers)) {
      const lastBeat = workerHeartbeats.get(cId) || 0;
      if (worker && lastBeat && now - lastBeat > HEARTBEAT_TIMEOUT_MS) {
        console.warn(`[MASTER 🫀] Worker Cụm ${cId} không gửi heartbeat trong ${Math.round((now - lastBeat) / 1000)}s (event loop bị treo). Đang khởi động lại...`);
        workerHeartbeats.delete(cId);
        try { worker.terminate(); } catch (_) {}
      }
    }
  }, 30000);
  const activeProfiles = accountProfilesManager.getActiveProfilesToRun();
  accountProfilesManager.loadConfig();
  const clusters = accountProfilesManager.config.clusters || [];

  function spawnWorkerForCluster(clusterId, profileName) {
    if (activeWorkers[clusterId]) {
      console.warn(`[MASTER] ⚠️ Cụm ${clusterId} đã có luồng con đang chạy, không khởi tạo thêm luồng trùng lặp.`);
      return;
    }
    console.log(`[MASTER] Đang khởi tạo luồng con cho Cụm ${clusterId} (Profile: ${profileName})...`);
    const worker = new Worker(__filename, { workerData: { clusterId, profileName } });

    activeWorkers[clusterId] = worker;
    workerHeartbeats.set(clusterId, Date.now());

    worker.on('message', async (msg) => {
      if (msg.type === "log") console.log(`[WORKER CỤM ${clusterId}] ${msg.text}`);
      if (msg.type === "heartbeat") {
        workerHeartbeats.set(clusterId, Date.now());
      }
      if (msg.type === "checkpoint_alert") {
        dispatchAlertMessage(msg.alertBody, msg.threadID || TARGET_ALERT_THREAD, msg.clusterId);
      }
      if (msg.type === "restart_worker") {
        console.log(`[MASTER] 🔄 Nhận yêu cầu khởi động lại RIÊNG cho Cụm ${clusterId} (Profile: ${msg.profileName || profileName})...`);
        if (activeWorkers[clusterId]) {
          activeWorkers[clusterId].terminate();
        }
      }
      if (msg.type === "worker_login_verify") {
        const { clusterId: cId, profileName: pName, botUid } = msg;
        const botUidStr = String(botUid);

        // 1. Kiểm tra xem UID này có đang chạy ở Cụm khác không
        let conflictCluster = null;
        let conflictProfile = null;
        for (const [existingCId, info] of activeClusterUids.entries()) {
          if (existingCId !== cId && String(info.uid) === botUidStr) {
            conflictCluster = existingCId;
            conflictProfile = info.profileName;
            break;
          }
        }

        if (conflictCluster) {
          console.error(`\n[MASTER 🚨 LỖI TRÙNG TÀI KHOẢN] Cụm ${cId} (Profile: ${pName}) vừa đăng nhập trùng UID ${botUidStr} với Cụm ${conflictCluster} (Profile: ${conflictProfile})!`);
          console.error(`[MASTER 🛑] Đã từ chối kết nối Cụm ${cId} để tránh xung đột session và Facebook khóa spam!`);
          worker.postMessage({
            type: "login_rejected",
            reason: "duplicate_uid",
            botUid: botUidStr,
            conflictCluster,
            conflictProfile
          });
          return;
        }

        // 2. Kiểm tra xem UID này có đúng với Cụm phân công không
        const validation = await accountProfilesManager.verifyAccountCluster(pName, botUidStr, cId);
        if (!validation.valid) {
          console.error(`\n[MASTER ⚠️ SAI CỤM PHÂN CÔNG] Cụm ${cId} (Profile: ${pName}) đăng nhập UID ${botUidStr} nhưng tài khoản này thuộc Cụm ${validation.registeredCluster}! (${validation.message || ""})`);
          worker.postMessage({
            type: "login_rejected",
            reason: "wrong_cluster",
            botUid: botUidStr,
            expectedCluster: validation.registeredCluster,
            message: validation.message
          });
          return;
        }

        // 3. Hợp lệ -> Đăng ký vào Master và reset bộ đếm thử lại
        activeClusterUids.set(cId, { uid: botUidStr, profileName: pName });
        clusterRestartAttempts.delete(cId);
        console.log(`[MASTER ✅ XÁC THỰC THÀNH CÔNG] Cụm ${cId} (Profile: ${pName}) ➡️ UID: ${botUidStr}`);
        worker.postMessage({
          type: "login_approved",
          clusterId: cId,
          profileName: pName,
          botUid: botUidStr
        });
        flushPendingAlerts(worker);
      }
    });

    worker.on('error', (err) => {
      const detail = err instanceof Error ? `${err.stack || err.message}` : String(err);
      console.error(`[MASTER 🚨] Worker Cụm ${clusterId} (Profile: ${profileName}) gặp lỗi uncaught:`, detail);
    });

    worker.on('exit', (code) => {
      activeClusterUids.delete(clusterId);
      workerHeartbeats.delete(clusterId);
      delete activeWorkers[clusterId];
      const attempts = (clusterRestartAttempts.get(clusterId) || 0) + 1;
      clusterRestartAttempts.set(clusterId, attempts);
      // Exponential backoff + random jitter: min 4s, max 60s
      const baseDelay = Math.min(60000, 3000 * Math.pow(1.4, Math.min(attempts, 8)));
      const jitter = Math.floor(Math.random() * 2000);
      const delay = Math.floor(baseDelay + jitter);
      console.log(`[MASTER] ⚠️ Worker Cụm ${clusterId} đã thoát (code ${code}). Tự động khởi động lại sau ${(delay / 1000).toFixed(1)}s (lần thử ${attempts})...`);
      setTimeout(() => {
        // Lấy lại cấu hình phòng trường hợp Master đã cập nhật lại active_profile qua tính năng Xoay vòng
        accountProfilesManager.loadConfig();
        const currentConfig = accountProfilesManager.config.clusters?.find(c => c.cluster_id === clusterId);
        if (currentConfig && currentConfig.enabled !== false && currentConfig.status !== 'paused') {
          spawnWorkerForCluster(clusterId, currentConfig.active_profile);
        }
      }, delay);
    });
  }

  // Khởi động các Cụm theo thứ tự giãn cách 3.5s - 5s (đánh dấu pendingSpawns để checkAndRotateClusters không spawn đè tức thì)
  const pendingSpawns = new Set();
  let spawnDelayMs = 0;
  for (const c of clusters) {
    if (c.enabled !== false && c.status !== 'paused') {
      const clusterIdToRun = c.cluster_id;
      const curDelay = spawnDelayMs;
      pendingSpawns.add(clusterIdToRun);
      setTimeout(() => {
        pendingSpawns.delete(clusterIdToRun);
        // Đọc lại active_profile mới nhất phòng trường hợp checkAndRotateClusters() vừa xoay ca trước khi timer chạy
        accountProfilesManager.loadConfig();
        const latestCluster = (accountProfilesManager.config.clusters || []).find(
          (item) => item.cluster_id === clusterIdToRun
        );
        if (!latestCluster || latestCluster.enabled === false || latestCluster.status === 'paused' || latestCluster.status === 'disabled') {
          return;
        }
        spawnWorkerForCluster(clusterIdToRun, latestCluster.active_profile || c.active_profile);
      }, curDelay);
      const jitter = Math.floor(Math.random() * 1500);
      spawnDelayMs += 3500 + jitter;
    }
  }

  // 🚀 BỘ ĐẾM GIỜ LUÂN PHIÊN CA LÀM VIỆC (LƯU VẾT TRÊN Ổ CỨNG, KHÔNG BỊ MẤT KHI RESTART PM2)
  const ROTATE_INTERVAL_MS = 2 * 60 * 60 * 1000; // 2 tiếng đổi ca 1 lần

  async function checkAndRotateClusters() {
    accountProfilesManager.loadConfig();
    const now = Date.now();
    const clusters = accountProfilesManager.config.clusters || [];

    for (const c of clusters) {
      // 1. Kiểm tra hẹn giờ tự động bật lại (enable_at)
      if ((c.enabled === false || c.status === 'paused' || c.status === 'disabled') && c.enable_at) {
        if (now >= new Date(c.enable_at).getTime()) {
          console.log(`[MASTER ⏰] Đã đến giờ hẹn bật lại cho Cụm ${c.cluster_id} ("${c.name}"). Tự động khôi phục hoạt động...`);
          c.enabled = true;
          c.status = 'active';
          delete c.enable_at;
          accountProfilesManager.saveConfig();
        }
      }

      // Nếu cụm vẫn đang bị tạm ngưng -> Tự động dừng luồng con nếu đang chạy
      if (c.enabled === false || c.status === 'paused' || c.status === 'disabled') {
        if (activeWorkers[c.cluster_id]) {
          console.log(`[MASTER ⏸️] Cụm ${c.cluster_id} ("${c.name}") đang TẠM NGƯNG. Đang tắt luồng con...`);
          activeWorkers[c.cluster_id].terminate();
        }
        continue;
      }

      // 2. Nếu cụm được bật lại (enabled: true) mà chưa chạy -> Tự động khởi tạo luồng con ngay mà không cần restart
      if (!activeWorkers[c.cluster_id] && !pendingSpawns.has(c.cluster_id) && c.active_profile) {
        console.log(`[MASTER 🚀] Phát hiện Cụm ${c.cluster_id} ("${c.name}") được BẬT LẠI (enabled: true). Tự động khởi tạo luồng con cho Profile "${c.active_profile}"...`);
        spawnWorkerForCluster(c.cluster_id, c.active_profile);
      }

      if (!c.profiles || c.profiles.length <= 1) continue;

      const lastRotated = c.last_rotated_at ? new Date(c.last_rotated_at).getTime() : 0;
      if (!lastRotated) {
        c.last_rotated_at = new Date().toISOString();
        accountProfilesManager.saveConfig();
        const remainMins = Math.round(ROTATE_INTERVAL_MS / 60000);
        console.log(`[MASTER] ⏳ Cụm ${c.cluster_id} (hiện chạy "${c.active_profile}") sẽ đổi ca sau: ${remainMins} phút`);
        continue;
      }

      const elapsed = now - lastRotated;
      if (elapsed >= ROTATE_INTERVAL_MS) {
        console.log(`\n[MASTER ⏰] Đã đến giờ xoay ca làm việc cho Cụm ${c.cluster_id} (đã chạy liên tục ${Math.round(elapsed / 60000)} phút)!`);
        const newProfile = accountProfilesManager.rotateClusterProfile(c.cluster_id);
        if (newProfile) {
          if (activeWorkers[c.cluster_id]) {
            console.log(`[MASTER 🔄] Đang tắt luồng Cụm ${c.cluster_id} để nhường phiên cho "${newProfile}"...`);
            activeWorkers[c.cluster_id].terminate();
          }
        }
      }
    }
  }

  // Chạy kiểm tra ngay khi khởi động và lặp lại mỗi 60 giây (tự động spawn đúng 1 worker cho mỗi cụm enabled)
  checkAndRotateClusters();
  setInterval(checkAndRotateClusters, 60000);

  // DỪNG MASTER Ở ĐÂY, KHÔNG CHO CHẠY CODE BOT BÊN DƯỚI
  return;
}

// =================================================================
// 🚀 LUỒNG WORKER (CHỈ CHẠY CODE BOT CHO CỤM TƯƠNG ỨNG)
// =================================================================
if (!isMainThread) {
  // Lắng nghe tin nhắn từ Master (chẳng hạn webhook SePay gọi gửi tin nhắn)
  parentPort.on('message', (msg) => {
    if (msg.type === "send_message" && global.api_instance) {
      global.api_instance.sendMessage(msg.body, msg.threadID);
    }
  });

  // 🫀 Heartbeat gửi lên Master mỗi 30s. Nếu event loop của worker bị block bởi
  // hàm sync nặng, heartbeat ngừng gửi và Master sẽ terminate + respawn worker này.
  setInterval(() => {
    try { parentPort.postMessage({ type: "heartbeat", ts: Date.now() }); } catch (_) {}
  }, 30000);
}


const TARGET_ALERT_THREAD = String(process.env.ALERT_THREAD_ID || '1523319575522034').trim();
// Các box test được đặc cách: mọi Cụm đều được xử lý, không tính giới hạn (cấu hình qua TEST_THREAD_IDS)
const TEST_THREAD_IDS = new Set(
  String(process.env.TEST_THREAD_IDS || '1523319575522034,844251878447942')
    .split(',').map(s => s.trim()).filter(Boolean)
);

function formatCheckpointAlert({ failedProfile, failedUid, failedName, clusterId, newProfile, reason }) {
  const nowStr = new Date().toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
  
  let msg = `🚨 [ CẢNH BÁO TÀI KHOẢN BỊ CHECKPOINT ] 🚨\n`;
  msg += `━━━━━━━━━━━━━━━━━━━━━\n`;
  msg += `👤 Tên tài khoản: ${failedName && failedName.trim() ? failedName : "Chưa xác định tên"}\n`;
  msg += `🆔 UID: ${failedUid || "Không rõ"}\n`;
  msg += `📁 Profile: ${failedProfile}\n`;
  msg += `🏷️ Cụm phụ trách: Cụm ${clusterId}\n`;
  msg += `⏰ Thời gian: ${nowStr}\n`;
  msg += `⚠️ Lý do: ${reason || "Bị checkpoint / Phiên Facebook hết hạn"}\n`;
  msg += `━━━━━━━━━━━━━━━━━━━━━\n`;
  if (newProfile) {
    msg += `🔄 Hệ thống đã tự động chuyển sang nick dự phòng: "${newProfile}" cho Cụm ${clusterId}.`;
  } else {
    msg += `❌ Cụm ${clusterId} hiện KHÔNG còn nick dự phòng nào khả dụng! Cụm có thể tạm ngừng hoạt động.`;
  }
  return msg;
}

const CHECKPOINT_ALERT_COOLDOWN_MS = 30 * 60 * 1000;
const lastCheckpointAlertSent = new Map();
let missingAppstateRetryCount = 0;

const sendCheckpointAlert = (info) => {
  const dedupeKey = `${info.clusterId || 1}:${info.failedProfile || 'unknown'}:${info.newProfile || 'none'}`;
  const now = Date.now();
  const lastSentAt = lastCheckpointAlertSent.get(dedupeKey) || 0;
  if (now - lastSentAt < CHECKPOINT_ALERT_COOLDOWN_MS) {
    return;
  }
  lastCheckpointAlertSent.set(dedupeKey, now);

  const alertBody = formatCheckpointAlert(info);
  if (!isMainThread && parentPort) {
    try {
      parentPort.postMessage({
        type: "checkpoint_alert",
        alertBody,
        threadID: TARGET_ALERT_THREAD,
        clusterId: info.clusterId
      });
    } catch (e) {
      console.error("Lỗi gửi checkpoint_alert từ Worker lên Master:", e);
    }
  } else if (global.api_instance && typeof global.api_instance.sendMessage === "function") {
    global.api_instance.sendMessage(alertBody, TARGET_ALERT_THREAD, () => {});
  }
};

const handleProfileCheckpointAndRotate = async (failedProfileName, reason = "Bị khóa Checkpoint / Hết hạn phiên Facebook") => {
  let myClusterId = (!isMainThread && workerData && workerData.clusterId) ? workerData.clusterId : 1;
  try {
    accountProfilesManager.loadConfig();
    for (const c of accountProfilesManager.config?.clusters || []) {
      if (c.profiles && c.profiles.includes(failedProfileName)) {
        myClusterId = c.cluster_id;
        break;
      }
    }

    // 1. Lấy thông tin Tên và UID của tài khoản bị lỗi từ SQLite
    let failedUid = null;
    let failedAccName = null;
    try {
      const rows = await execute(
        `SELECT uid, account_name FROM profile_accounts WHERE profile_name = ?`,
        [failedProfileName]
      );
      if (rows && rows.length > 0) {
        failedUid = rows[0].uid;
        failedAccName = rows[0].account_name;
      }
    } catch (e) {}

    const newProf = await accountProfilesManager.switchProfileOnCheckpoint(failedProfileName, myClusterId);

    // 2. Gửi cảnh báo về nhóm 1523319575522034 kèm Tên và UID
    sendCheckpointAlert({
      failedProfile: failedProfileName,
      failedUid,
      failedName: failedAccName,
      clusterId: myClusterId,
      newProfile: newProf,
      reason
    });

    if (newProf) {
      console.log(`[🔄] Đã tự động đổi sang acc dự phòng "${newProf}" cho Cụm ${myClusterId} do "${failedProfileName}" bị lỗi/checkpoint.`);
      requestWorkerRestart(`đổi sang acc dự phòng ${newProf}`);
      return true;
    }
  } catch (e) {
    console.error(`❌ Lỗi khi tự động xoay acc dự phòng cho Cụm ${myClusterId}:`, e.message);
  }
  return false;
};

const attemptLogin = () => {
  let activeProfiles = accountProfilesManager.getActiveProfilesToRun();
  if (!isMainThread && workerData && workerData.profileName) {
    activeProfiles = [workerData.profileName];
  }

  const appstatesDir = path.join(__dirname, "runtime", "appstates");
  const credentialList = [];
  let missingAppstate = false;

  for (const profileName of activeProfiles) {
    const pPath = path.join(appstatesDir, `appstate_${profileName}.json`);
    let targetPath = null;

    if (fs.existsSync(pPath)) {
      targetPath = pPath;
    }

    if (targetPath && fs.existsSync(targetPath)) {
      try {
        const raw = fs.readFileSync(targetPath, "utf8");
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          credentialList.push({
            profileName,
            appState: parsed
          });
          continue;
        }
      } catch (e) { }
    }
  }

  const missingProfilesList = activeProfiles.filter(p => !credentialList.some(c => c.profileName === p));

  if (missingProfilesList.length > 0) {
    const targetProfile = missingProfilesList[0];
    const loginGate = deviceVault.canAttemptHttpLogin(targetProfile);
    const hasLocalBrave = fbHttpSessionEngine.hasLocalBraveCookieDb(targetProfile);

    // Kiểm tra xem có acc dự phòng nào trong cùng cụm đã có sẵn file appstate trên ổ cứng chưa
    let reserveHasFile = false;
    try {
      accountProfilesManager.loadConfig();
      const myClusterId = !isMainThread && workerData?.clusterId ? workerData.clusterId : 1;
      const myCluster = (accountProfilesManager.config.clusters || []).find(
        (c) => c.cluster_id === myClusterId || (c.profiles && c.profiles.includes(targetProfile))
      );
      if (myCluster && Array.isArray(myCluster.profiles)) {
        reserveHasFile = myCluster.profiles.some(
          (p) => p !== targetProfile && accountProfilesManager.hasAppstateFile(p)
        );
      }
    } catch (_) {}

    // Nếu HTTP Login đang cooldown, không có Brave local và cũng không có acc dự phòng có sẵn file appstate -> chờ nhẹ nhàng, không spawn process liên tục
    if (!loginGate.allowed && !hasLocalBrave && !reserveHasFile) {
      missingAppstateRetryCount++;
      const waitMs = Math.min(60000, 15000 * Math.pow(2, Math.min(missingAppstateRetryCount - 1, 2)));
      const remainMin = Math.ceil((loginGate.remainMs || 0) / 60000);
      scheduleLoginRetry(
        `chờ file appstate_${targetProfile}.json mới (HTTP Login đang cooldown ${remainMin} phút, không spam extractor)`,
        waitMs
      );
      return;
    }

    console.log(`⚠️ Profile "${targetProfile}" chưa có appstate hợp lệ. Đang khởi chạy tiến trình khôi phục nhẹ qua HTTP/TLS (--http-only)...`);
    runAutoExtractor(targetProfile).then(async (success) => {
      if (!success) {
        const rotated = await handleProfileCheckpointAndRotate(targetProfile);
        if (!rotated) {
          missingAppstateRetryCount++;
          const backoffMs = Math.min(120000, 15000 * Math.pow(2, Math.min(missingAppstateRetryCount - 1, 3)));
          scheduleLoginRetry(
            `chờ cập nhật appstate mới (chạy node export-appstate.js "${targetProfile}" --gui nếu cần đăng nhập tay) cho ${targetProfile}`,
            backoffMs
          );
        }
        return;
      }
      missingAppstateRetryCount = 0;
      scheduleLoginRetry(`đang nạp appstate mới cho ${targetProfile}`, 3000);
    }).catch(() => {
      missingAppstateRetryCount++;
      const backoffMs = Math.min(120000, 15000 * Math.pow(2, Math.min(missingAppstateRetryCount - 1, 3)));
      scheduleLoginRetry(`lỗi trình lấy cookie cho ${targetProfile}`, backoffMs);
    });
    return;
  }

  missingAppstateRetryCount = 0;

  if (credentialList.length === 0) {
    scheduleLoginRetry("thiếu appstate.json hợp lệ", RETRY_BASE_DELAY_MS);
    return;
  }

  console.log(`🔁 Tìm thấy ${credentialList.length} Profile có appstate hợp lệ (${credentialList.map(c => c.profileName).join(", ")}). Tiến hành đăng nhập...`);

  for (let idx = 0; idx < credentialList.length; idx++) {
    const cred = credentialList[idx];
    setTimeout(() => {
      console.log(`[🚀] Đang tiến hành đăng nhập Profile "${cred.profileName}"...`);
      global.current_logging_profile = cred.profileName;

      const profileFp = deviceVault.getProfileFingerprint(cred.profileName);
      const persistentMqttGuid = deviceVault.getOrCreateMqttGuid(cred.profileName);
      const profileFcaOptions = {
        ...fcaOptions,
        mqttGuid: persistentMqttGuid,
        userAgent: config.fca?.userAgent || profileFp.userAgent || deviceVault.DEFAULT_LINUX_CHROME_UA,
      };
      deviceVault.harvestDeviceCookies(cred.profileName, cred.appState, {
        userAgent: profileFcaOptions.userAgent,
      });

      let callbackCalled = false;
      let watchdogTriggered = false;
      // Watchdog 30s: đủ khoan dưỡng cho Facebook chậm phản hồi, kiểm tra lại qua tầng HTTP/TLS nhẹ thay vì xóa mù quáng
      const loginWatchdog = setTimeout(() => {
        if (!callbackCalled) {
          watchdogTriggered = true;
          console.warn(`[⏳ WATCHDOG] Đăng nhập Profile "${cred.profileName}" không nhận được phản hồi sau 30s. Đang kiểm tra phiên qua tầng HTTP/TLS nhẹ...`);
          recoverOrRefreshProfileSession(cred.profileName, "login timeout 30s", { rotateOnFailure: true })
            .catch(() => {
              requestWorkerRestart(`tự động kiểm tra cookie do login timeout cho ${cred.profileName}`);
            });
        }
      }, 30000);

      login(
        { appState: cred.appState },
        profileFcaOptions,
        async (err, api) => {
          callbackCalled = true;
          clearTimeout(loginWatchdog);
          if (watchdogTriggered) return;
          if (err) {
            const errStr = String(err.message || err);
            const isCtxErr = errStr.includes("reading 'ctx'") || errStr.includes("ctx");
            const errReason = isCtxErr ? "Cookie hết hạn hoặc tài khoản bị văng checkpoint Facebook" : errStr;
            console.error(`❌ LỖI ĐĂNG NHẬP cho Profile "${cred.profileName}": ${errReason}`);
            console.warn(`[🚨 CẢNH BÁO] Profile "${cred.profileName}" lỗi đăng nhập FCA. Đang kiểm tra & khôi phục qua tầng HTTP/TLS nhẹ...`);

            recoverOrRefreshProfileSession(cred.profileName, errReason, { rotateOnFailure: true })
              .catch(() => {
                requestWorkerRestart(`thử lại đăng nhập cho ${cred.profileName}`);
              });
            return;
          }

          if (typeof api.setOptions === "function") {
            api.setOptions(profileFcaOptions);
          }

          // === BỘ GIÃN NHỊP GỬI TIN TỰ NHIÊN (ANTI-BURST / HUMANIZED SEND PACER) ===
          // Xếp hàng FIFO và chèn jitter 750ms–1450ms giữa các lần gửi liên tiếp (hoặc 250ms–500ms khi rảnh)
          // để tránh pattern gửi tức thì <50ms / burst nhiều nhóm đồng thời gây checkpoint 282.
          if (api && !api.__outboundPacerInstalled) {
            api.__outboundPacerInstalled = true;
            let outboundQueueTail = Promise.resolve();
            let lastOutboundSentAt = 0;

            const scheduleOutboundSend = (executorFn) => {
              const runTask = async () => {
                const now = Date.now();
                const minGapMs = 750 + Math.floor(Math.random() * 700); // 750ms - 1449ms
                const elapsed = now - lastOutboundSentAt;
                let waitMs = 0;
                if (lastOutboundSentAt > 0 && elapsed < minGapMs) {
                  waitMs = minGapMs - elapsed;
                } else {
                  waitMs = 250 + Math.floor(Math.random() * 250); // 250ms - 499ms phản xạ tự nhiên
                }
                if (waitMs > 0) {
                  await sleepMs(waitMs);
                }
                lastOutboundSentAt = Date.now();
                return await executorFn();
              };

              const next = outboundQueueTail.then(runTask, runTask);
              outboundQueueTail = next.catch(() => {});
              return next;
            };

            if (typeof api.sendMessage === "function") {
              const origSendMessage = api.sendMessage.bind(api);
              api.sendMessage = function (msg, threadID, callback, replyToMessage, isGroup) {
                if (!callback && typeof threadID === "function") {
                  return origSendMessage(msg, threadID);
                }
                if (!replyToMessage && typeof callback === "string") {
                  replyToMessage = callback;
                  callback = undefined;
                }
                const userCb = typeof callback === "function" ? callback : null;

                return scheduleOutboundSend(() => new Promise((resolve, reject) => {
                  let settled = false;
                  const done = (err, info) => {
                    if (settled) return;
                    settled = true;
                    if (userCb) {
                      try { userCb(err, info); } catch (_) {}
                      resolve(info);
                    } else if (err) {
                      reject(err);
                    } else {
                      resolve(info);
                    }
                  };
                  try {
                    const maybePromise = origSendMessage(msg, threadID, done, replyToMessage, isGroup);
                    if (maybePromise && typeof maybePromise.catch === "function") {
                      maybePromise.catch((pErr) => done(pErr));
                    }
                  } catch (syncErr) {
                    done(syncErr);
                  }
                }));
              };
            }

            if (typeof api.sendMessageEffect === "function") {
              const origSendMessageEffect = api.sendMessageEffect.bind(api);
              api.sendMessageEffect = function (msg, threadID, callback, replyToMessage, isGroup) {
                if (!replyToMessage && typeof callback === "string") {
                  replyToMessage = callback;
                  callback = undefined;
                }
                const userCb = typeof callback === "function" ? callback : null;

                return scheduleOutboundSend(() => new Promise((resolve, reject) => {
                  let settled = false;
                  const done = (err, info) => {
                    if (settled) return;
                    settled = true;
                    if (userCb) {
                      try { userCb(err, info); } catch (_) {}
                      resolve(info);
                    } else if (err) {
                      reject(err);
                    } else {
                      resolve(info);
                    }
                  };
                  try {
                    const maybePromise = origSendMessageEffect(msg, threadID, done, replyToMessage, isGroup);
                    if (maybePromise && typeof maybePromise.catch === "function") {
                      maybePromise.catch((pErr) => done(pErr));
                    }
                  } catch (syncErr) {
                    done(syncErr);
                  }
                }));
              };
            }
          }

          // === BỌC HÀM HỖ TRỢ E2EE (REACTION, TYPING INDICATOR, UNSEND) ===
          if (api) {
            const origSetReaction = api.setMessageReaction;
            api.setMessageReaction = function (reaction, messageID, callback, forceCustomReaction, threadID, senderJid) {
              if (typeof callback !== "function") callback = () => {};
              const threadStr = threadID ? String(threadID) : "";
              const isE2EEThread = (api.e2eeThreads && api.e2eeThreads.has(threadStr)) || (api.e2eeClient && threadStr && (threadStr.includes("@msgr") || threadStr.includes("@g.us")));
              if (api.e2eeClient && (isE2EEThread || (threadStr && !/^\d{15,16}$/.test(threadStr)))) {
                const targetThread = (api.threadToUserMap && api.threadToUserMap.get(threadStr)) || threadStr;
                return api.e2eeClient.sendReaction({
                  threadId: targetThread,
                  messageId: String(messageID),
                  senderJid: senderJid || undefined,
                  reaction: reaction
                }).then((res) => {
                  callback(null, res);
                }).catch(() => {
                  origSetReaction.call(api, reaction, messageID, callback, forceCustomReaction);
                });
              }
              return origSetReaction.call(api, reaction, messageID, callback, forceCustomReaction);
            };

            const origSendTyping = api.sendTypingIndicator;
            api.sendTypingIndicator = function (threadID, callback, isTyping = true) {
              if (typeof callback !== "function") callback = () => {};
              const threadStr = threadID ? String(threadID) : "";
              const isE2EEThread = (api.e2eeThreads && api.e2eeThreads.has(threadStr)) || (api.e2eeClient && threadStr && (threadStr.includes("@msgr") || threadStr.includes("@g.us")));
              if (api.e2eeClient && (isE2EEThread || (threadStr && !/^\d{15,16}$/.test(threadStr)))) {
                const targetThread = (api.threadToUserMap && api.threadToUserMap.get(threadStr)) || threadStr;
                return api.e2eeClient.sendTyping({
                  threadId: targetThread,
                  isTyping: !!isTyping
                }).then((res) => {
                  callback(null, res);
                }).catch(() => {
                  origSendTyping.call(api, threadID, callback, isTyping);
                });
              }
              return origSendTyping.call(api, threadID, callback, isTyping);
            };

            const origUnsend = api.unsendMessage;
            api.unsendMessage = function (messageID, arg2, arg3) {
              let threadID = undefined;
              let callback = null;
              if (typeof arg2 === "function") {
                callback = arg2;
                threadID = arg3;
              } else if (typeof arg3 === "function") {
                callback = arg3;
                threadID = arg2;
              } else {
                threadID = arg2;
                callback = null;
              }

              const threadStr = threadID ? String(threadID) : "";
              const msgIdStr = String(messageID || "");
              const isE2EEMsg = /^\d{10,20}$/.test(msgIdStr);

              if (api.e2eeClient && (isE2EEMsg || (api.e2eeThreads && api.e2eeThreads.has(threadStr)) || (threadStr && threadStr.includes("@msgr")))) {
                const targetThread = (api.threadToUserMap && api.threadToUserMap.get(threadStr)) || threadStr;
                const p = api.e2eeClient.unsendMessage({
                  messageId: msgIdStr,
                  threadId: targetThread || undefined,
                  fromMe: true
                }).then((res) => {
                  if (typeof callback === "function") callback(null, res);
                  return res;
                }).catch((err) => {
                  if (typeof callback === "function") callback(err);
                  throw err;
                });
                return p;
              }

              if (typeof callback === "function") {
                return origUnsend.call(api, messageID, threadID, callback);
              } else {
                return new Promise((resolve, reject) => {
                  origUnsend.call(api, messageID, threadID, (err, res) => {
                    if (err) return reject(err);
                    resolve(res);
                  });
                });
              }
            };
          }

          const botID = api.getCurrentUserID();
          const currentClusterId = !isMainThread && workerData?.clusterId ? workerData.clusterId : 1;

          // XÁC THỰC VỚI MASTER TRÁNH TRÙNG TÀI KHOẢN VÀ SAI CỤM
          if (!isMainThread && parentPort) {
            const verifyPromise = new Promise((resolve) => {
              const handler = (msg) => {
                if (msg && msg.type === "login_approved") {
                  parentPort.off('message', handler);
                  resolve({ approved: true });
                } else if (msg && msg.type === "login_rejected") {
                  parentPort.off('message', handler);
                  resolve({
                    approved: false,
                    reason: msg.reason,
                    conflictCluster: msg.conflictCluster,
                    conflictProfile: msg.conflictProfile,
                    expectedCluster: msg.expectedCluster,
                    message: msg.message
                  });
                }
              };
              parentPort.on('message', handler);
              parentPort.postMessage({
                type: "worker_login_verify",
                clusterId: currentClusterId,
                profileName: cred.profileName,
                botUid: botID
              });
            });

            const verifyResult = await verifyPromise;
            if (!verifyResult.approved) {
              console.error(`\n[WORKER CỤM ${currentClusterId} 🛑] DỪNG ĐĂNG NHẬP: Tài khoản UID ${botID} bị Master từ chối!`);
              if (verifyResult.reason === "duplicate_uid") {
                console.error(`[WORKER CỤM ${currentClusterId} 🚨] Tài khoản UID ${botID} đang chạy ở Cụm ${verifyResult.conflictCluster} (Profile: ${verifyResult.conflictProfile}). Không thể chạy 1 nick ở nhiều Cụm!`);
              } else if (verifyResult.reason === "wrong_cluster") {
                console.error(`[WORKER CỤM ${currentClusterId} ⚠️] Tài khoản UID ${botID} không thuộc Cụm ${currentClusterId}! (${verifyResult.message || ""})`);
              }

              // Xóa file appstate trùng lặp
              const brokenAppstatePath = path.join(__dirname, 'runtime', 'appstates', `appstate_${cred.profileName}.json`);
              try {
                if (fs.existsSync(brokenAppstatePath)) fs.unlinkSync(brokenAppstatePath);
                console.log(`[🗑️] Đã xóa appstate không đúng/trùng lặp của Profile "${cred.profileName}".`);
              } catch (e) {}

              // Đóng session FCA
              try {
                if (typeof api.logout === "function") api.logout();
              } catch (e) {}

              return; // DỪNG LUỒNG, KHÔNG CHẠY LISTENMQTT
            }
          } else {
            // Trường hợp chạy đơn luồng (main thread): kiểm tra trực tiếp qua DB
            const validation = await accountProfilesManager.verifyAccountCluster(cred.profileName, botID, currentClusterId);
            if (!validation.valid) {
              console.warn(`[⚠️ CẢNH BÁO PHÂN BỔ CỤM] ${validation.message}`);
            }
          }

          console.log(`✅ [Profile ${cred.profileName}] Đăng nhập thành công ID: ${botID} (Cụm ${currentClusterId})`);

          if (!global.api_instance) global.api_instance = api;
          if (!global.botID) global.botID = botID;
          global.current_profile = cred.profileName;

          // Lấy tên tài khoản Facebook để lưu trữ phục vụ cảnh báo Checkpoint
          let botName = "";
          try {
            const uInfo = await new Promise((resolve) => {
              if (typeof api.getUserInfo === "function") {
                api.getUserInfo(botID, (err, ret) => {
                  if (!err && ret && ret[botID] && ret[botID].name) {
                    resolve(ret[botID].name);
                  } else {
                    resolve("");
                  }
                });
              } else {
                resolve("");
              }
            });
            botName = uInfo || "";
          } catch (e) {}

          // Đồng bộ phân bổ rải nhóm thuê adminbot & tự đếm/rời nhóm thừa (Slot Tracker)
          try {
            await accountProfilesManager.registerActiveAccount(cred.profileName, botID, botName);
            await clusterGroupTracker.syncAndBalanceClusterGroups();
            await clusterGroupTracker.checkAndLeaveExcessGroups(api, botID, cred.profileName);
          } catch (clusterErr) {
            console.error(`❌ Lỗi khi tự đếm/rời nhóm thừa và đồng bộ cụm cho Profile "${cred.profileName}":`, clusterErr.message);
          }

          // --- BẮT LỖI TÍNH NĂNG BỊ KHÓA HOẶC PHIÊN LỖI (ACTION BLOCKED 1390008 / BROWSER REOPEN REQUIRED 1357004) ---
          let handlingSessionBlock = false;
          const getLiveAppStateSafe = () => {
            try {
              if (typeof api.getAppState === "function") {
                const live = api.getAppState(false);
                if (Array.isArray(live) && live.length > 0 && typeof live[0] === "object") {
                  return live;
                }
              }
            } catch (_) {}
            return null;
          };

          const handleAccountBlocked = (err) => {
            const errStr = JSON.stringify(err || {}).toLowerCase() + " " + String(err || "").toLowerCase();
            const is1357004 = errStr.includes("1357004") || errStr.includes("đóng và mở lại cửa sổ trình duyệt") || (err && err.error === 1357004);
            const isBlocked = errStr.includes("1390008") || errStr.includes("bảo vệ cộng đồng khỏi spam") || errStr.includes("bị giới hạn tần suất") || (err && (err.error === 1390008 || err.blockedAction));

            if (!isBlocked && !is1357004) return false;

            const targetProfile = cred.profileName || global.current_logging_profile || "Default";
            if (handlingSessionBlock || sessionRecoveryInFlight.has(targetProfile)) {
              return true;
            }
            handlingSessionBlock = true;

            if (is1357004) {
              console.warn(`\n[🔄 1357004] Tài khoản "${targetProfile}" (ID: ${botID}) hết hạn fb_dtsg / phiên trình duyệt. Đang tự làm mới nóng qua HTTP/TLS (GIỮ NGUYÊN AppState)...`);
              (async () => {
                try {
                  const liveCookies = getLiveAppStateSafe();
                  const probe = await fbHttpSessionEngine.probeAndRefreshAppState(targetProfile, liveCookies);

                  if (probe.ok && Array.isArray(probe.appState) && probe.appState.length > 0) {
                    writeProfileAppstateAtomic(targetProfile, probe.appState);
                    if (probe.fb_dtsg && typeof api.applyRefreshedSession === "function") {
                      const syncInfo = api.applyRefreshedSession(probe.appState, probe.fb_dtsg, probe.jazoest);
                      console.log(`[✅ 1357004] Đã làm mới nóng fb_dtsg & đồng bộ ${syncInfo.cookiesSynced} cookie cho "${targetProfile}" (không cần restart, không mất session)!`);
                      return;
                    }
                    console.log(`[✅ 1357004] Đã làm mới file AppState cho "${targetProfile}" (thiếu fb_dtsg mới). Khởi động lại luồng để nạp phiên mới...`);
                    requestWorkerRestart(`nạp lại phiên sau làm mới 1357004 cho ${targetProfile}`);
                    return;
                  }

                  if (probe.status === "network_error") {
                    console.warn(`[⚠️ 1357004] Lỗi mạng khi làm mới "${targetProfile}" (${probe.error || "unknown"}). Giữ nguyên AppState, thử lại ở request sau.`);
                    return;
                  }

                  await recoverOrRefreshProfileSession(
                    targetProfile,
                    `Lỗi 1357004 -> xác nhận phiên ${probe.status || "expired"}`,
                    { rotateOnFailure: true }
                  );
                } catch (refreshErr) {
                  console.error(`❌ Lỗi khi tự làm mới nóng 1357004 cho "${targetProfile}":`, refreshErr.message);
                } finally {
                  handlingSessionBlock = false;
                }
              })();
              return true;
            }

            // Nhánh 1390008 (block spam tạm 1 tiếng): TUYỆT ĐỐI KHÔNG xóa file appstate_<profile>.json
            console.error(`\n[🚫 1390008] TÀI KHOẢN (ID: ${botID}) bị Facebook khóa tính năng tạm thời 1 tiếng!`);
            try {
              const blockedPath = path.resolve(__dirname, "runtime", "blocked_accounts.json");
              let blockedData = {};
              if (fs.existsSync(blockedPath)) {
                try { blockedData = JSON.parse(fs.readFileSync(blockedPath, "utf8")); } catch (_) {}
              }
              blockedData[targetProfile] = {
                blockedAt: Date.now(),
                unblockAt: Date.now() + (1 * 60 * 60 * 1000),
                botID: botID
              };
              const blockedDir = path.dirname(blockedPath);
              if (!fs.existsSync(blockedDir)) fs.mkdirSync(blockedDir, { recursive: true });
              fs.writeFileSync(blockedPath, JSON.stringify(blockedData, null, 2), "utf8");
            } catch (e) {
              console.error("❌ Lỗi khi ghi blocked_accounts.json:", e.message);
            }

            (async () => {
              let hasReserveProfile = false;
              try {
                accountProfilesManager.loadConfig();
                const cluster = (accountProfilesManager.config?.clusters || []).find(
                  (c) => c.cluster_id === currentClusterId || (Array.isArray(c.profiles) && c.profiles.includes(targetProfile))
                );
                if (cluster && Array.isArray(cluster.profiles)) {
                  hasReserveProfile = cluster.profiles.some(
                    (p) => p !== targetProfile && !accountProfilesManager.isProfileBlocked(p) && !accountProfilesManager.isProfileCheckpointed(p)
                  );
                }

                if (hasReserveProfile) {
                  console.log(`[🔄 1390008] Giữ nguyên AppState "${targetProfile}" và xoay sang nick dự phòng trong Cụm ${currentClusterId}...`);
                  const rotated = await handleProfileCheckpointAndRotate(
                    targetProfile,
                    "Tài khoản bị Facebook khóa tính năng tạm thời 1 tiếng (1390008)"
                  );
                  if (!rotated) {
                    console.warn(`[ℹ️ 1390008] Không xoay được sang nick dự phòng. Giữ nguyên AppState "${targetProfile}" và tạm nghỉ tránh spam.`);
                  }
                } else {
                  console.warn(`[ℹ️ 1390008] Cụm ${currentClusterId} chỉ có 1 nick "${targetProfile}". Giữ nguyên AppState và tạm nghỉ 1 tiếng tránh spam (KHÔNG xóa session).`);
                }
              } catch (e) {
                console.error("❌ Lỗi khi xử lý block 1390008:", e.message);
              } finally {
                handlingSessionBlock = false;
              }
            })();

            return true;
          };

          // --- TỰ GIA HẠN COOKIE & fb_dtsg ĐỊNH KỲ ~12 GIỜ (CHỐNG HẾT HẠN 1357004) ---
          const SESSION_KEEPALIVE_INTERVAL_MS = 12 * 60 * 60 * 1000;
          if (global._sessionKeepAliveTimer) {
            clearTimeout(global._sessionKeepAliveTimer);
            global._sessionKeepAliveTimer = null;
          }
          const keepAliveProfile = cred.profileName || global.current_logging_profile || "Default";
          const scheduleSessionKeepAlive = () => {
            const jitterMs = Math.floor(Math.random() * 15 * 60 * 1000);
            global._sessionKeepAliveTimer = setTimeout(async () => {
              let shouldReschedule = true;
              try {
                if (sessionRecoveryInFlight.has(keepAliveProfile) || handlingSessionBlock) {
                  return;
                }
                const liveCookies = getLiveAppStateSafe();
                const probe = await fbHttpSessionEngine.probeAndRefreshAppState(keepAliveProfile, liveCookies);
                if (probe.ok && Array.isArray(probe.appState) && probe.appState.length > 0) {
                  writeProfileAppstateAtomic(keepAliveProfile, probe.appState);
                  if (typeof api.applyRefreshedSession === "function") {
                    api.applyRefreshedSession(probe.appState, probe.fb_dtsg, probe.jazoest);
                  }
                  console.log(`[🔄 KEEP-ALIVE 12H] Đã tự làm mới AppState & fb_dtsg cho "${keepAliveProfile}"`);
                } else if (probe.status === "checkpoint" || probe.status === "captcha") {
                  shouldReschedule = false;
                  await recoverOrRefreshProfileSession(
                    keepAliveProfile,
                    `Keep-alive 12h phát hiện ${probe.status}`,
                    { rotateOnFailure: true }
                  );
                  return;
                }
              } catch (_) {
                // Giữ nguyên session và thử lại ở chu kỳ tiếp theo
              } finally {
                if (shouldReschedule) scheduleSessionKeepAlive();
              }
            }, SESSION_KEEPALIVE_INTERVAL_MS + jitterMs);
            if (typeof global._sessionKeepAliveTimer.unref === "function") {
              global._sessionKeepAliveTimer.unref();
            }
          };
          scheduleSessionKeepAlive();

          if (!global.knownGroupThreads) global.knownGroupThreads = new Set();

          function isGroupThreadId(threadID) {
            if (!threadID) return false;
            const str = String(threadID);
            if (global.knownGroupThreads.has(str)) return true;
            return str.length >= 15;
          }

          function calculateHumanTypingDelay(msg) {
            if (msg && typeof msg === "object" && (msg.noTyping || msg.skipTyping)) {
              return 0;
            }
            let len = 0;
            if (typeof msg === "string") {
              len = msg.length;
            } else if (msg && typeof msg === "object") {
              if (typeof msg.body === "string") len = msg.body.length;
              if (msg.attachment) len += 40;
            }
            if (len === 0) return 0;

            // Độ trễ tự nhiên tối thiểu 1.2s - 3.5s để người dùng nhìn thấy rõ dấu 3 chấm nhảy múa
            const base = 1200 + Math.min(len * 15, 2300);
            const jitter = Math.floor(Math.random() * 300) - 150;
            return Math.max(1200, Math.min(base + jitter, 3800));
          }

          const MessagePacer = require(path.resolve(__dirname, "./src/agent/queue/MessagePacer"));
          const messagePacer = new MessagePacer();
          api._messagePacer = messagePacer;

          const originalSendMessage = api.sendMessage;
          if (typeof originalSendMessage === "function") {
            api.sendMessage = function (msg, threadID, arg3, arg4) {
              let callback = null;
              let replyToMessage = undefined;

              if (typeof arg3 === "function") {
                callback = arg3;
                replyToMessage = arg4;
              } else if (typeof arg4 === "function") {
                callback = arg4;
                replyToMessage = arg3;
              } else {
                replyToMessage = arg3;
                callback = null;
              }

              return messagePacer.sendMessage({
                api,
                originalSendFn: originalSendMessage,
                msg,
                threadID,
                replyToMessage,
                callback,
                handleAccountBlocked
              });
            };
          }

          if (typeof api.sendMessageEffect === "function") {
            const originalSendMessageEffect = api.sendMessageEffect;
            api.sendMessageEffect = function (msg, threadID, arg3, arg4) {
              let callback = null;
              let replyToMessage = undefined;

              if (typeof arg3 === "function") {
                callback = arg3;
                replyToMessage = arg4;
              } else if (typeof arg4 === "function") {
                callback = arg4;
                replyToMessage = arg3;
              } else {
                replyToMessage = arg3;
                callback = null;
              }

              return messagePacer.sendMessageEffect({
                api,
                originalSendFn: originalSendMessageEffect,
                msg,
                threadID,
                replyToMessage,
                callback,
                handleAccountBlocked
              });
            };
          }

          // Ghi nhận và lưu trữ botID vào file runtime/bot_info.json (tách biệt hoàn toàn với adminIDs)
          if (!global.botID) global.botID = String(botID);
          try {
            const { saveBotIdentity } = require(path.resolve(__dirname, "./modules/utils/botIdentity"));
            saveBotIdentity({
              botID,
              clusterId: currentClusterId,
              profileName: cred.profileName || "Default",
            });
          } catch (err) {
            console.error("❌ Lỗi lưu thông tin UID bot vào bot_info.json:", err.message);
          }

          // Tự động kiểm tra và tiếp tục gửi thông báo sendallbox còn dở dang (nếu bot bị ngắt giữa chừng trước đó)
          try {
            const { resumeBroadcastIfPending } = require(path.resolve(__dirname, "./modules/commands/adminbot/sendallbox"));
            if (typeof resumeBroadcastIfPending === "function") {
              resumeBroadcastIfPending(api);
            }
          } catch (e) {
            console.error("❌ Lỗi tự động tiếp tục đợt gửi sendallbox:", e.message);
          }

          // --- ADAPTER: đảm bảo `changeNickname` có sẵn trên `api` ---
          if (!api.changeNickname) {
            api.changeNickname = async (nickname, threadID, userID, callback) => {
              const tried = [];

              // Candidate known method names
              const candidates = [
                "setNickname",
                "setThreadNickname",
                "setUserNickname",
                "change_thread_nick",
              ];

              // Add any api method that mentions 'nick' or 'nickname'
              const dynamic = Object.keys(api || {}).filter(
                (k) => /nick/i.test(k) && typeof api[k] === "function",
              );

              const names = Array.from(new Set([...candidates, ...dynamic]));

              const tryCall = (fn) => {
                // Try several common argument orders
                const attempts = [
                  () => fn(nickname, threadID, userID, callback),
                  () => fn(threadID, userID, nickname, callback),
                  () => fn(threadID, nickname, userID, callback),
                  () => fn(userID, nickname, threadID, callback),
                  () => fn(nickname, userID, threadID, callback),
                ];

                for (const attempt of attempts) {
                  try {
                    const res = attempt();
                    return res;
                  } catch (e) {
                    tried.push(e.message || String(e));
                  }
                }
                throw new Error("All call signatures failed for this candidate");
              };

              for (const name of names) {
                const f = api[name];
                if (typeof f !== "function") continue;
                try {
                  const res = tryCall(f);
                  // If function used callback style, assume success and return
                  if (typeof callback === "function") return;
                  return res;
                } catch (err) {
                  // continue to next candidate
                }
              }

              const err = new Error(
                `changeNickname is not supported by this ws3-fca instance; tried: ${names.join(", ")}`,
              );
              if (typeof callback === "function") return callback(err);
              throw err;
            };
          }

          // Luôn ghi appstate theo đúng Profile này (tránh nhiều worker ghi đè file dùng chung của nhau)
          const profileAppstatePath = path.join(__dirname, "runtime", "appstates", `appstate_${cred.profileName}.json`);
          const appState = JSON.stringify(api.getAppState(), null, 2);
          fs.mkdirSync(path.dirname(profileAppstatePath), { recursive: true });
          fs.writeFileSync(profileAppstatePath, appState);

          // --- TỰ ĐỘNG CẬP NHẬT APPSTATE ĐỊNH KỲ ---
          // Fix lỗi: Cookie Facebook thay đổi theo thời gian nhưng bot không lưu lại,
          // dẫn đến việc mỗi khi "pm2 restart" bot đọc lại file cũ rích và bị văng Checkpoint.
          const saveAppState = () => {
            try {
              if (api && typeof api.getAppState === 'function') {
                const currentState = JSON.stringify(api.getAppState(), null, 2);
                fs.writeFileSync(profileAppstatePath, currentState);
              }
            } catch (err) { }
          };

          // Lưu mỗi 10 phút (chống chồng lấp timer khi re-login)
          global._latestSaveAppState = saveAppState;
          if (global._saveAppStateTimer) clearInterval(global._saveAppStateTimer);
          global._saveAppStateTimer = setInterval(() => {
            if (typeof global._latestSaveAppState === "function") global._latestSaveAppState();
          }, 10 * 60 * 1000);

          // Đảm bảo flush thống kê tin nhắn trước, rồi mới lưu appstate và thoát an toàn khi nhận SIGINT/SIGTERM
          if (!global._gracefulExitRegistered) {
            global._gracefulExitRegistered = true;
            const handleWorkerShutdown = () => {
              if (typeof global.flushStatsToDisk === "function") {
                try { global.flushStatsToDisk(); } catch (_) {}
              }
              if (typeof global._latestSaveAppState === "function") {
                try { global._latestSaveAppState(); } catch (_) {}
              }
              process.exit(0);
            };
            process.on('SIGINT', handleWorkerShutdown);
            process.on('SIGTERM', handleWorkerShutdown);
          }

          // =================================================================
          // ĐOẠN MỚI: KIỂM TRA THÔNG BÁO RESET THÀNH CÔNG
          // =================================================================
          const resetPath = path.join(__dirname, "reset_data.json");
          if (fs.existsSync(resetPath)) {
            try {
              const data = JSON.parse(fs.readFileSync(resetPath, "utf8"));
              const timeTaken = ((Date.now() - data.time) / 1000).toFixed(2);

              api.sendMessage(
                `✅ Bot đã khởi động lại thành công!\n` +
                `⏱ Thời gian reload: ${timeTaken} giây.\n` +
                `🚀 Các module lệnh đã được làm mới hoàn toàn.`,
                data.threadID,
              );

              // Xóa file tạm sau khi đã báo thành công
              fs.unlinkSync(resetPath);
            } catch (e) {
              console.error("❌ Lỗi xử lý file reset_data:", e);
            }
          }

          // --- NẠP COMMANDS VÀ EVENTS ---
          global.commands = new Map();
          const commandsDir = path.join(__dirname, "modules", "commands");
          if (!fs.existsSync(commandsDir))
            fs.mkdirSync(commandsDir, { recursive: true });

          getAllFiles(commandsDir).forEach((file) => {
            try {
              const cmd = require(file);
              if (cmd && !cmd.name && cmd.config?.name) {
                cmd.name = cmd.config.name;
              }
              if (cmd && !cmd.aliases && cmd.config?.aliases) {
                cmd.aliases = cmd.config.aliases;
              }
              // Backwards compatibility: some commands export `run` instead of `execute`.
              if (cmd && !cmd.execute && typeof cmd.run === 'function') {
                cmd.execute = cmd.run;
              }
              if (cmd && cmd.name) {
                cmd.__filePath = file;

                // Tự động phân quyền dựa trên thư mục chứa file
                const parentDirName = path.basename(path.dirname(file));
                const currentPerm = cmd.hasPermission ?? cmd.hasPermssion ?? cmd.config?.hasPermission ?? cmd.config?.hasPermssion ?? 0;

                if (parentDirName === "qtv" && currentPerm < 1) {
                  cmd.hasPermission = 1;
                } else if (parentDirName === "adminbot" && currentPerm < 2) {
                  cmd.hasPermission = 2;
                } else if (!cmd.hasOwnProperty('hasPermission')) {
                  cmd.hasPermission = currentPerm;
                }

                global.commands.set(cmd.name, cmd);
              }
            } catch (e) {
              console.error(`❌ Lỗi nạp module ${path.basename(file)}: ${e.message}`);
            }
          });

          global.events = new Map();
          const eventsDir = path.join(__dirname, "modules", "events");
          if (!fs.existsSync(eventsDir)) fs.mkdirSync(eventsDir, { recursive: true });
          getAllFiles(eventsDir).forEach((file) => {
            try {
              const ev = require(file);
              if (!ev.name) return;

              global.events.set(ev.name, ev);
            } catch { }
          });

          console.log(
            `📂 Đã nạp ${global.commands.size} lệnh và ${global.events.size} sự kiện.`,
          );

          // --- BẬT HẸN GIỜ TỰ ĐỘNG ĐỔI MODE ---
          startModeScheduler(api);

          // --- BẬT HẸN GIỜ GỬI TIN NHẮN TỰ ĐỘNG (AUTOSEND) ---
          try {
            if (!global.client) global.client = {};
            global.client.api = api;
            require("./modules/utils/autosendScheduler");
          } catch (err) {
            console.error("❌ Lỗi khi khởi động Autosend Scheduler:", err);
          }

          // --- BẬT HẸN GIỜ GỬI TOP TƯƠNG TÁC ---
          // --- BẬT HẸN GIỜ GỬI TOP TƯƠNG TÁC THEO CỤM ---
          const clusterLastTopCheckPath = path.resolve(__dirname, "cache", `top_reports_last_check_cluster_${currentClusterId}.json`);
          const legacyLastTopCheckPath = path.resolve(__dirname, "cache", "top_reports_last_check.json");

          const readLastTopCheckState = () => {
            try {
              if (fs.existsSync(clusterLastTopCheckPath)) {
                const parsed = JSON.parse(fs.readFileSync(clusterLastTopCheckPath, "utf8"));
                if (parsed && typeof parsed === "object") return parsed;
              }
              if (fs.existsSync(legacyLastTopCheckPath)) {
                const parsed = JSON.parse(fs.readFileSync(legacyLastTopCheckPath, "utf8"));
                if (parsed && typeof parsed === "object") return parsed;
              }
            } catch (e) {}
            return {};
          };

          const writeLastTopCheckState = (dailyDate, monthlyDate, streakResetDate) => {
            try {
              const dir = path.dirname(clusterLastTopCheckPath);
              if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
              const state = readLastTopCheckState();
              if (dailyDate !== undefined) state.daily = dailyDate;
              if (monthlyDate !== undefined) state.monthly = monthlyDate;
              if (streakResetDate !== undefined) state.streakReset = streakResetDate;
              fs.writeFileSync(clusterLastTopCheckPath, JSON.stringify(state, null, 2));
            } catch (e) {}
          };

          const savedLastCheck = readLastTopCheckState();
          let lastDailyCheckDate = savedLastCheck.daily || null;
          let lastMonthlyCheckDate = savedLastCheck.monthly || null;
          let lastStreakResetDate = savedLastCheck.streakReset || null;

          // Hàm lấy giờ/phút theo Việt Nam (UTC+7) dưới dạng số
          const getVNTimeComponents = (date) => {
            const vnTime = new Date(date.getTime() + 7 * 60 * 60 * 1000);
            return {
              hours: vnTime.getUTCHours(),
              minutes: vnTime.getUTCMinutes(),
            };
          };

          // --- HÀM ĐẾM TIN NHẮN & ĐỌC TRẠNG THÁI TOP THEO CỤM (RAM DEBOUNCE BUFFER) ---
          const { getAllMessageStats } = require("./modules/utils/messageStats");
          const statsPath = path.resolve(__dirname, "cache", `message_stats_cluster_${currentClusterId}.json`);
          const legacyStatsPath = path.resolve(__dirname, "message_stats.json");
          let inMemoryMessageStats = null;
          let isStatsDirty = false;

          const loadMessageStatsToRam = () => {
            if (inMemoryMessageStats !== null) return inMemoryMessageStats;
            try {
              if (fs.existsSync(statsPath)) {
                const parsed = JSON.parse(fs.readFileSync(statsPath, "utf8"));
                inMemoryMessageStats = parsed && typeof parsed === "object" ? parsed : {};
              } else if (fs.existsSync(legacyStatsPath)) {
                try {
                  const legacyData = JSON.parse(fs.readFileSync(legacyStatsPath, "utf8")) || {};
                  inMemoryMessageStats = {};
                  for (const [tid, tData] of Object.entries(legacyData)) {
                    inMemoryMessageStats[tid] = tData;
                  }
                  const dir = path.dirname(statsPath);
                  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
                  fs.writeFileSync(statsPath, JSON.stringify(inMemoryMessageStats, null, 2));
                  console.log(`[WORKER CỤM ${currentClusterId}] ✅ Đã nạp và khởi tạo ${path.basename(statsPath)} từ message_stats.json.`);
                } catch (migErr) {
                  console.error(`[WORKER CỤM ${currentClusterId}] ❌ Lỗi nạp từ message_stats.json:`, migErr.message);
                  inMemoryMessageStats = {};
                }
              } else {
                inMemoryMessageStats = {};
              }
            } catch (e) {
              console.error(`❌ Lỗi nạp message_stats_cluster_${currentClusterId}.json vào RAM:`, e.message);
              inMemoryMessageStats = {};
            }

            // Gán các hàm và RAM buffer vào global để checktt.js và các module khác truy cập realtime
            global.inMemoryMessageStats = inMemoryMessageStats;
            global.currentClusterId = currentClusterId;
            global.flushStatsToDisk = flushStatsToDisk;
            global.markStatsDirty = () => { isStatsDirty = true; };
            global.getAllMessageStats = getAllMessageStats;

            return inMemoryMessageStats;
          };

          const flushStatsToDisk = () => {
            if (!isStatsDirty || !inMemoryMessageStats) return;
            try {
              const dir = path.dirname(statsPath);
              if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
              fs.writeFileSync(statsPath, JSON.stringify(inMemoryMessageStats, null, 2));
              isStatsDirty = false;
            } catch (err) {
              console.error(`❌ Lỗi ghi message_stats_cluster_${currentClusterId}.json xuống đĩa:`, err.message);
            }
          };

          // Tự động flush dữ liệu định kỳ mỗi 15 giây nếu có tin nhắn mới (chống chồng lấp timer khi re-login)
          global.flushStatsToDisk = flushStatsToDisk;
          if (global._flushStatsTimer) clearInterval(global._flushStatsTimer);
          global._flushStatsTimer = setInterval(flushStatsToDisk, 15000);

          if (!global._exitFlushRegistered) {
            global._exitFlushRegistered = true;
            process.on("exit", () => {
              if (typeof global.flushStatsToDisk === "function") {
                try { global.flushStatsToDisk(); } catch (_) {}
              }
            });
          }

          // Kích hoạt nạp vào RAM và phơi bày global ngay lập tức
          loadMessageStatsToRam();

          let dailyTopStateCache = null;
          let monthlyTopStateCache = null;
          const clusterDailyTopStatePath = path.resolve(__dirname, "cache", `checktt_daily_top_state_cluster_${currentClusterId}.json`);
          const clusterMonthlyTopStatePath = path.resolve(__dirname, "cache", `checktt_monthly_top_state_cluster_${currentClusterId}.json`);

          const readDailyTopState = () => {
            if (dailyTopStateCache) return dailyTopStateCache;

            try {
              if (fs.existsSync(clusterDailyTopStatePath)) {
                const parsed = JSON.parse(
                  fs.readFileSync(clusterDailyTopStatePath, "utf8"),
                );
                dailyTopStateCache =
                  parsed && typeof parsed === "object" ? parsed : {};
                return dailyTopStateCache;
              }
              if (fs.existsSync(DAILY_TOP_STATE_PATH)) {
                const parsed = JSON.parse(
                  fs.readFileSync(DAILY_TOP_STATE_PATH, "utf8"),
                );
                dailyTopStateCache =
                  parsed && typeof parsed === "object" ? parsed : {};
                return dailyTopStateCache;
              }
            } catch { }

            dailyTopStateCache = {};
            return dailyTopStateCache;
          };

          const writeDailyTopState = (state) => {
            dailyTopStateCache = state;
            const dir = path.dirname(clusterDailyTopStatePath);
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(clusterDailyTopStatePath, JSON.stringify(state, null, 2));
          };

          const readMonthlyTopState = () => {
            if (monthlyTopStateCache) return monthlyTopStateCache;

            try {
              if (fs.existsSync(clusterMonthlyTopStatePath)) {
                const parsed = JSON.parse(
                  fs.readFileSync(clusterMonthlyTopStatePath, "utf8"),
                );
                monthlyTopStateCache =
                  parsed && typeof parsed === "object" ? parsed : {};
                return monthlyTopStateCache;
              }
              if (fs.existsSync(MONTHLY_TOP_STATE_PATH)) {
                const parsed = JSON.parse(
                  fs.readFileSync(MONTHLY_TOP_STATE_PATH, "utf8"),
                );
                monthlyTopStateCache =
                  parsed && typeof parsed === "object" ? parsed : {};
                return monthlyTopStateCache;
              }
            } catch { }

            monthlyTopStateCache = {};
            return monthlyTopStateCache;
          };

          const writeMonthlyTopState = (state) => {
            monthlyTopStateCache = state;
            const dir = path.dirname(clusterMonthlyTopStatePath);
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(clusterMonthlyTopStatePath, JSON.stringify(state, null, 2));
          };

          // Hàm lấy ngày theo Việt Nam (UTC+7)
          const getDateStamp = (date) => {
            const vnTime = new Date(date.getTime() + 7 * 60 * 60 * 1000);
            const y = vnTime.getUTCFullYear();
            const m = String(vnTime.getUTCMonth() + 1).padStart(2, "0");
            const d = String(vnTime.getUTCDate()).padStart(2, "0");
            return `${y}-${m}-${d}`;
          };

          const getTimeKeys = (now = new Date()) => {
            // Chuyển sang giờ Việt Nam (UTC+7)
            const vnTime = new Date(now.getTime() + 7 * 60 * 60 * 1000);
            const year = vnTime.getUTCFullYear();
            const month = String(vnTime.getUTCMonth() + 1).padStart(2, "0");
            const day = String(vnTime.getUTCDate()).padStart(2, "0");
            const dayKey = `${year}-${month}-${day}`;
            const monthKey = `${year}-${month}`;

            const weekDate = new Date(Date.UTC(year, vnTime.getUTCMonth(), vnTime.getUTCDate()));
            const weekDay = (weekDate.getUTCDay() + 6) % 7;
            weekDate.setUTCDate(weekDate.getUTCDate() - weekDay + 3);

            const firstThursday = new Date(Date.UTC(weekDate.getUTCFullYear(), 0, 4));
            const firstWeekDay = (firstThursday.getUTCDay() + 6) % 7;
            firstThursday.setUTCDate(firstThursday.getUTCDate() - firstWeekDay + 3);

            const weekNumber =
              1 + Math.round((weekDate - firstThursday) / (7 * 24 * 60 * 60 * 1000));
            const weekKey = `${weekDate.getUTCFullYear()}-W${String(weekNumber).padStart(2, "0")}`;

            return { dayKey, weekKey, monthKey };
          };

          const trimMapByNewestKeys = (mapObj, limit) => {
            const keys = Object.keys(mapObj || {}).sort();
            if (keys.length <= limit) return;
            const toDelete = keys.slice(0, keys.length - limit);
            toDelete.forEach((k) => {
              delete mapObj[k];
            });
          };

          const normalizeEntry = (raw) => {
            if (typeof raw === "number") {
              return {
                total: Number(raw) || 0,
                daily: {},
                weekly: {},
                monthly: {},
                streak: { current: 0, lastDate: null, lastTime: 0, longest: 0, brokenCount: 0 }
              };
            }

            if (!raw || typeof raw !== "object") {
              return {
                total: 0,
                daily: {},
                weekly: {},
                monthly: {},
                streak: { current: 0, lastDate: null, lastTime: 0, longest: 0, brokenCount: 0 }
              };
            }

            return {
              total: Number(raw.total) || 0,
              daily: raw.daily && typeof raw.daily === "object" ? raw.daily : {},
              weekly: raw.weekly && typeof raw.weekly === "object" ? raw.weekly : {},
              monthly: raw.monthly && typeof raw.monthly === "object" ? raw.monthly : {},
              streak: {
                current: Number(raw.streak?.current) || 0,
                lastDate: raw.streak?.lastDate || null,
                lastTime: Number(raw.streak?.lastTime) || 0,
                longest: Number(raw.streak?.longest) || 0,
                brokenCount: Number(raw.streak?.brokenCount) || 0
              }
            };
          };

          const formatDayLabel = (dayKey) => {
            const [year, month, day] = String(dayKey || "").split("-");
            if (!year || !month || !day) return String(dayKey || "");
            return `${day}/${month}/${year}`;
          };

          const formatMonthLabel = (monthKey) => {
            const [year, month] = String(monthKey || "").split("-");
            if (!year || !month) return String(monthKey || "");
            return `${month}/${year}`;
          };

          const formatDateTime = (timestamp) => {
            if (!timestamp) return "Chưa có dữ liệu";
            const date = new Date(timestamp);
            const vnTime = new Date(date.getTime() + 7 * 60 * 60 * 1000);
            const hours = String(vnTime.getUTCHours()).padStart(2, "0");
            const minutes = String(vnTime.getUTCMinutes()).padStart(2, "0");
            const seconds = String(vnTime.getUTCSeconds()).padStart(2, "0");
            const day = String(vnTime.getUTCDate()).padStart(2, "0");
            const month = String(vnTime.getUTCMonth() + 1).padStart(2, "0");
            const year = vnTime.getUTCFullYear();
            return `${hours}:${minutes}:${seconds} ${day}/${month}/${year}`;
          };

          const getPreviousDayKey = (now = new Date()) => {
            const d = new Date(now);
            d.setDate(d.getDate() - 1);
            return getTimeKeys(d).dayKey;
          };

          const getPreviousMonthKey = (now = new Date()) => {
            const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
            return getTimeKeys(d).monthKey;
          };

          // maybeSendDailyTop10 đã bị xóa — top 10 chỉ gửi theo lịch 6:00 sáng qua sendDailyTop10ToAllGroups

          // Khóa Mutex chống gửi lặp đồng thời giữa các vòng lặp interval
          let isSendingDailyTop = false;
          let isSendingMonthlyTop = false;
          let isResettingDailyStreak = false;

          const dailyTopFailureCooldowns = new Map(); // threadID -> timestamp
          const dailyTopRetryCounts = new Map(); // threadID -> count
          const monthlyTopFailureCooldowns = new Map(); // threadID -> timestamp
          const monthlyTopRetryCounts = new Map(); // threadID -> count

          /**
           * Hàm phân giải tên người dùng 3 lớp (Tránh lỗi User XXXXXX)
           * Lớp 1: threadInfo.userInfo
           * Lớp 2: global.data.userName & SQLite bảng messenger_users
           * Lớp 3: Batch api.getUserInfo (có timeout)
           */
          const getUserNames = async (api, uids, threadInfo) => {
            const userMap = new Map();
            if (threadInfo?.userInfo && Array.isArray(threadInfo.userInfo)) {
              for (const u of threadInfo.userInfo) {
                if (u && u.id && u.name) userMap.set(String(u.id), u.name);
              }
            }

            const missingUids = uids.map(String).filter((id) => !userMap.has(id));
            if (missingUids.length === 0) return userMap;

            // 1. Tìm trong global.data.userName
            if (global.data?.userName instanceof Map) {
              for (const id of missingUids) {
                if (global.data.userName.has(id)) {
                  userMap.set(id, global.data.userName.get(id));
                }
              }
            }

            const stillMissing = missingUids.filter((id) => !userMap.has(id));
            if (stillMissing.length === 0) return userMap;

            // 2. Tìm trong SQLite (messenger_users)
            try {
              const { execute } = require("./modules/utils/database");
              const placeholders = stillMissing.map(() => "?").join(",");
              const rows = await execute(
                `SELECT psid, name FROM messenger_users WHERE psid IN (${placeholders}) AND name IS NOT NULL AND name != 'Người dùng' AND name != ''`,
                stillMissing
              );
              if (Array.isArray(rows)) {
                for (const row of rows) {
                  if (row && row.psid && row.name) {
                    userMap.set(String(row.psid), row.name);
                  }
                }
              }
            } catch (e) {}

            const finalMissing = stillMissing.filter((id) => !userMap.has(id));
            if (finalMissing.length === 0) return userMap;

            // 3. Batch gọi api.getUserInfo từ Facebook (timeout tối đa 5 giây)
            if (typeof api?.getUserInfo === "function") {
              try {
                const info = await new Promise((resolve) => {
                  const timer = setTimeout(() => resolve(null), 5000);
                  api.getUserInfo(finalMissing, (err, data) => {
                    clearTimeout(timer);
                    if (err || !data) return resolve(null);
                    resolve(data);
                  });
                });
                if (info && typeof info === "object") {
                  if (Array.isArray(info)) {
                    for (const item of info) {
                      if (item && typeof item === "object") {
                        for (const [id, u] of Object.entries(item)) {
                          if (u && u.name) userMap.set(String(id), u.name);
                        }
                      }
                    }
                  } else {
                    for (const [id, u] of Object.entries(info)) {
                      if (u && u.name) userMap.set(String(id), u.name);
                    }
                  }
                }
              } catch (e) {}
            }

            return userMap;
          };

          const performDailyStreakReset = async (api) => {
            if (isResettingDailyStreak) return;
            isResettingDailyStreak = true;
            try {
              const stats = loadMessageStatsToRam();

              const yesterdayKey = getPreviousDayKey();
              const state = readDailyTopState();

              // CHỈ kiểm tra và reset cho các nhóm thuộc quyền quản lý của Cụm hiện tại
              let myClusterThreadIds = new Set();
              try {
                const { execute } = require("./modules/utils/database");
                const clusterRows = await execute(
                  "SELECT thread_id FROM group_profile_bindings WHERE cluster_id = ?",
                  [currentClusterId]
                );
                myClusterThreadIds = new Set((clusterRows || []).map((r) => String(r.thread_id)));
              } catch (dbErr) {
                console.error(`[WORKER CỤM ${currentClusterId}] ❌ Lỗi truy vấn bindings khi reset streak:`, dbErr.message);
              }

              for (const threadID of Object.keys(stats)) {
                if (!myClusterThreadIds.has(String(threadID))) continue;
                const threadStats = stats[threadID];
                const lostUsers = [];

                try {
                  const { checkRentalStatus } = require("./modules/utils/rental");
                  const isRented = await checkRentalStatus(threadID);
                  if (!isRented) continue;

                  const threadInfo = await getThreadInfoCached(api, threadID);
                  if (!threadInfo || !threadInfo.isGroup) continue;

                  const participantIDs = Array.isArray(threadInfo.participantIDs)
                    ? threadInfo.participantIDs.map((id) => String(id))
                    : [];
                  const participantSet = new Set(participantIDs);

                  const activeUids = Object.keys(threadStats).filter(
                    (uid) => /^\d+$/.test(uid) && (participantSet.size === 0 || participantSet.has(uid))
                  );
                  const userMap = await getUserNames(api, activeUids, threadInfo);

                  for (const uid of activeUids) {
                    const entry = normalizeEntry(threadStats[uid]);
                    if (entry.streak.current > 0) {
                      const yesterdayMsgCount = Number(entry.daily?.[yesterdayKey] || 0);
                      if (yesterdayMsgCount === 0) {
                        lostUsers.push({
                          uid,
                          name: userMap.get(uid) || `User ${uid.slice(-6)}`,
                          lostStreak: entry.streak.current,
                        });

                        entry.streak.brokenCount = (entry.streak.brokenCount || 0) + 1;
                        entry.streak.current = 0;

                        stats[threadID][uid] = entry;
                        isStatsDirty = true;
                      }
                    }
                  }

                  state[threadID + "_lostUsers"] = lostUsers;
                } catch (err) {
                  console.error(`❌ Lỗi reset chuỗi cho nhóm ${threadID}:`, err.message);
                }
              }

              flushStatsToDisk();
              writeDailyTopState(state);
              console.log(`[WORKER CỤM ${currentClusterId}] ✅ Hoàn thành quét reset chuỗi tương tác hàng ngày.`);
            } catch (e) {
              console.error(`[WORKER CỤM ${currentClusterId}] ❌ Lỗi quét reset chuỗi tương tác hàng ngày:`, e);
            } finally {
              isResettingDailyStreak = false;
            }
          };

          const sendDailyTop10ToAllGroups = async (api) => {
            if (isSendingDailyTop) return;
            isSendingDailyTop = true;
            try {
              const stats = loadMessageStatsToRam();

              const yesterdayKey = getPreviousDayKey();
              const todayKey = getTimeKeys().dayKey;
              const state = readDailyTopState();
              const nowTs = Date.now();

              // CHỈ gửi báo cáo ngày cho các nhóm thuộc quyền quản lý của Cụm hiện tại
              let myClusterThreadIds = new Set();
              try {
                const { execute } = require("./modules/utils/database");
                const clusterRows = await execute(
                  "SELECT thread_id FROM group_profile_bindings WHERE cluster_id = ?",
                  [currentClusterId]
                );
                myClusterThreadIds = new Set((clusterRows || []).map((r) => String(r.thread_id)));
              } catch (dbErr) {
                console.error(`[WORKER CỤM ${currentClusterId}] ❌ Lỗi truy vấn bindings khi gửi top ngày:`, dbErr.message);
              }

              for (const threadID of Object.keys(stats)) {
                if (!myClusterThreadIds.has(String(threadID))) continue;
                if (state[threadID] === yesterdayKey) continue;

                const retryKey = `${threadID}:${yesterdayKey}`;

                // Kiểm tra cooldown nếu nhóm này vừa bị lỗi
                const cooldownUntil = dailyTopFailureCooldowns.get(retryKey) || 0;
                if (nowTs < cooldownUntil) continue;

                // Kiểm tra số lần thử lại tối đa (3 lần/ngày)
                const retries = dailyTopRetryCounts.get(retryKey) || 0;
                if (retries >= 3) continue;

                // Kiểm tra trạng thái thuê bot
                try {
                  const { checkRentalStatus } = require("./modules/utils/rental");
                  const isRented = await checkRentalStatus(threadID);
                  if (!isRented) {
                    state[threadID] = yesterdayKey;
                    writeDailyTopState(state);
                    continue;
                  }
                } catch (e) {
                  console.error(`❌ Lỗi check rental cho top ngày nhóm ${threadID}:`, e.message);
                }

                const threadStats = stats[threadID];
                const ranked = Object.entries(threadStats)
                  .filter(([uid]) => /^\d+$/.test(String(uid)))
                  .map(([uid, raw]) => {
                    const entry = normalizeEntry(raw);
                    let yesterdayStreak = 0;
                    if (entry.streak) {
                      if (entry.streak.lastDate === todayKey) {
                        yesterdayStreak = entry.streak.current > 1 ? entry.streak.current - 1 : 0;
                      } else if (entry.streak.lastDate === yesterdayKey) {
                        yesterdayStreak = entry.streak.current;
                      }
                    }
                    return {
                      uid: String(uid),
                      count: Number(entry.daily?.[yesterdayKey] || 0),
                      total: Number(entry.total || 0),
                      streakValue: yesterdayStreak
                    };
                  })
                  .filter((item) => item.count > 0)
                  .sort((a, b) => {
                    const dayDiff = b.count - a.count;
                    if (dayDiff !== 0) return dayDiff;
                    return b.total - a.total;
                  });

                if (ranked.length === 0) {
                  state[threadID] = yesterdayKey;
                  writeDailyTopState(state);
                  continue;
                }

                try {
                  let threadInfo = await getThreadInfoCached(api, threadID);
                  if (!threadInfo) {
                    console.warn(`[sendDailyTop10] Không lấy được threadInfo cho nhóm ${threadID} (có thể bị rate-limit), dùng fallback.`);
                    threadInfo = { isGroup: true, userInfo: [] };
                  }
                  if (threadInfo.isGroup === false) continue;

                  const top10 = ranked.slice(0, 10);
                  const userMap = await getUserNames(api, top10.map((item) => item.uid), threadInfo);

                  const lines = [
                    `📊 TOP 10 TƯƠNG TÁC NGÀY ${formatDayLabel(yesterdayKey)}`,
                    "━".repeat(13),
                    ...top10.map((item, idx) => {
                      const name =
                        userMap.get(item.uid) || `User ${item.uid.slice(-6)}`;
                      const currentStreak = item.streakValue || 0;
                      return `${idx + 1}. ${name} - ${item.count} tin | ${currentStreak} ngày 🔥`;
                    }),
                  ];

                  const totalMessages = ranked.reduce((acc, item) => acc + item.count, 0);
                  lines.push('━'.repeat(13));
                  lines.push(`💬 Tổng tin nhắn trong ngày: ${totalMessages}`);

                  const lostUsers = state[threadID + "_lostUsers"] || [];
                  if (lostUsers.length > 0) {
                    lines.push("");
                    lines.push("❄️ THÀNH VIÊN ĐÃ MẤT CHUỖI");
                    lines.push("━".repeat(13));
                    lostUsers.forEach((user) => {
                      lines.push(`- ${user.name} (đứt chuỗi ${user.lostStreak} ngày)`);
                    });
                    delete state[threadID + "_lostUsers"];
                  }

                  const sendResult = await new Promise((resolve, reject) => {
                    const bodyMsg = lines.join("\n");
                    const sendFallback = () => {
                      api.sendMessage(bodyMsg, threadID, (err, info) => {
                        if (err) return reject(err);
                        resolve(info);
                      });
                    };

                    if (typeof api.sendMessageEffect === "function") {
                      try {
                        const effects = ["LOVE", "GIFTWRAP", "CELEBRATION", "FIRE"];
                        const randomEffect = effects[Math.floor(Math.random() * effects.length)];
                        api.sendMessageEffect({ body: bodyMsg, effect: randomEffect }, threadID, (err, info) => {
                          if (err) return sendFallback();
                          resolve(info);
                        });
                      } catch (e) {
                        sendFallback();
                      }
                    } else {
                      sendFallback();
                    }
                  });

                  // Chỉ ghi nhận thành công khi Facebook trả về messageID THẬT.
                  // Bỏ qua offline-ID giả (unconfirmed) của MessagePacer để tránh mất báo cáo khi FB gửi trễ.
                  const realMid = sendResult && (
                    sendResult.messageID ||
                    (Array.isArray(sendResult.messageIDs) && sendResult.messageIDs.length > 0 && sendResult.messageIDs[0])
                  );
                  const isFakeOfflineId = !realMid || String(realMid).startsWith("offline_") || sendResult.unconfirmed === true;
                  if (sendResult && !isFakeOfflineId) {
                    state[threadID] = yesterdayKey;
                    writeDailyTopState(state);
                    dailyTopFailureCooldowns.delete(retryKey);
                    dailyTopRetryCounts.delete(retryKey);
                    console.log(`✅ Đã gửi TOP 10 tương tác ngày cho nhóm ${threadID}`);
                  } else {
                    throw new Error("Không nhận được messageID xác nhận từ Facebook");
                  }

                  // Delay 2 giây giữa các nhóm để tránh bị Facebook throttle
                  await new Promise((r) => setTimeout(r, 2000));
                } catch (e) {
                  const errMsg = e?.message || String(e || "");
                  console.error(`❌ Lỗi gửi TOP 10 cho nhóm ${threadID}:`, errMsg);

                  if (errMsg.includes("1545012")) {
                    console.warn(`⚠️ [sendDailyTop10] Bot không còn trong nhóm ${threadID} (bị kick hoặc nhóm khóa). Bỏ qua báo cáo.`);
                    state[threadID] = yesterdayKey;
                    writeDailyTopState(state);
                  } else {
                    // Lỗi tạm thời: KHÔNG đánh dấu đã gửi (tránh fake status), thiết lập cooldown 5 phút
                    const currentRetries = (dailyTopRetryCounts.get(retryKey) || 0) + 1;
                    dailyTopRetryCounts.set(retryKey, currentRetries);
                    dailyTopFailureCooldowns.set(retryKey, Date.now() + 5 * 60 * 1000);
                    console.log(`⏳ Sẽ thử lại gửi TOP 10 cho nhóm ${threadID} sau 5 phút (Lần thử: ${currentRetries}/3)`);
                  }
                }
              }

              writeDailyTopState(state);
            } catch (e) {
              console.error("❌ Lỗi gửi TOP 10 tương tác ngày cho tất cả nhóm:", e);
            } finally {
              isSendingDailyTop = false;
            }
          };

          const sendMonthlyTop10ToAllGroups = async (api) => {
            if (isSendingMonthlyTop) return;
            isSendingMonthlyTop = true;
            try {
              const stats = loadMessageStatsToRam();

              const previousMonthKey = getPreviousMonthKey();
              const state = readMonthlyTopState();
              const nowTs = Date.now();

              // CHỈ gửi báo cáo tháng cho các nhóm thuộc quyền quản lý của Cụm hiện tại
              let myClusterThreadIds = new Set();
              try {
                const { execute } = require("./modules/utils/database");
                const clusterRows = await execute(
                  "SELECT thread_id FROM group_profile_bindings WHERE cluster_id = ?",
                  [currentClusterId]
                );
                myClusterThreadIds = new Set((clusterRows || []).map((r) => String(r.thread_id)));
              } catch (dbErr) {
                console.error(`[WORKER CỤM ${currentClusterId}] ❌ Lỗi truy vấn bindings khi gửi top tháng:`, dbErr.message);
              }

              for (const threadID of Object.keys(stats)) {
                if (!myClusterThreadIds.has(String(threadID))) continue;
                if (state[threadID] === previousMonthKey) continue;

                const monthRetryKey = `${threadID}:${previousMonthKey}`;

                // Kiểm tra cooldown nếu nhóm này vừa bị lỗi
                const cooldownUntil = monthlyTopFailureCooldowns.get(monthRetryKey) || 0;
                if (nowTs < cooldownUntil) continue;

                // Kiểm tra số lần thử lại tối đa (3 lần)
                const retries = monthlyTopRetryCounts.get(monthRetryKey) || 0;
                if (retries >= 3) continue;

                // Skip sending monthly stats if the group's rental has expired
                try {
                  const { checkRentalStatus } = require("./modules/utils/rental");
                  const isRented = await checkRentalStatus(threadID);
                  if (!isRented) {
                    state[threadID] = previousMonthKey;
                    writeMonthlyTopState(state);
                    continue;
                  }
                } catch (e) {
                  console.error(`❌ Lỗi check rental cho top tháng nhóm ${threadID}:`, e.message);
                }

                const threadStats = stats[threadID];
                const ranked = Object.entries(threadStats)
                  .filter(([uid]) => /^\d+$/.test(String(uid)))
                  .map(([uid, raw]) => {
                    const entry = normalizeEntry(raw);
                    return {
                      uid: String(uid),
                      count: Number(entry.monthly?.[previousMonthKey] || 0),
                      total: Number(entry.total || 0),
                      streak: entry.streak
                    };
                  })
                  .filter((item) => item.count > 0)
                  .sort((a, b) => {
                    const monthDiff = b.count - a.count;
                    if (monthDiff !== 0) return monthDiff;
                    return b.total - a.total;
                  });

                if (ranked.length === 0) {
                  state[threadID] = previousMonthKey;
                  writeMonthlyTopState(state);
                  continue;
                }

                // Top 10 longest streaks
                const rankedStreaks = Object.entries(threadStats)
                  .filter(([uid]) => /^\d+$/.test(String(uid)))
                  .map(([uid, raw]) => {
                    const entry = normalizeEntry(raw);
                    return {
                      uid: String(uid),
                      longest: Number(entry.streak?.longest || 0)
                    };
                  })
                  .filter((item) => item.longest > 0)
                  .sort((a, b) => b.longest - a.longest);

                try {
                  let threadInfo = await getThreadInfoCached(api, threadID);
                  if (!threadInfo) {
                    console.warn(`[sendMonthlyTop10] Không lấy được threadInfo cho nhóm ${threadID} (có thể bị rate-limit), dùng fallback.`);
                    threadInfo = { isGroup: true, userInfo: [] };
                  }
                  if (threadInfo.isGroup === false) continue;

                  const top10 = ranked.slice(0, 10);
                  const streakTop10 = rankedStreaks.slice(0, 10);
                  const allNeededUids = Array.from(new Set([...top10.map(i => i.uid), ...streakTop10.map(i => i.uid)]));
                  const userMap = await getUserNames(api, allNeededUids, threadInfo);

                  const lines = [
                    `📊 TOP 10 TƯƠNG TÁC THÁNG ${formatMonthLabel(previousMonthKey)}`,
                    "━".repeat(13),
                    ...top10.map((item, idx) => {
                      const name =
                        userMap.get(item.uid) || `User ${item.uid.slice(-6)}`;
                      const longest = item.streak?.longest || 0;
                      const broken = item.streak?.brokenCount || 0;
                      const streakText = longest > 0 ? ` (Kỷ lục: ${longest} ngày${broken > 0 ? `, đứt chuỗi: ${broken} lần` : ""})` : "";
                      return `${idx + 1}. ${name} — ${item.count}${streakText}`;
                    }),
                  ];

                  const totalMessages = ranked.reduce((acc, item) => acc + item.count, 0);
                  lines.push('━'.repeat(13));
                  lines.push(`💬 Tổng tin nhắn trong tháng: ${totalMessages}`);

                  if (rankedStreaks.length > 0) {
                    lines.push("");
                    lines.push("🔥 TOP 10 GIỮ CHUỖI TƯƠNG TÁC LÂU NHẤT THÁNG");
                    lines.push("━".repeat(13));
                    streakTop10.forEach((item, idx) => {
                      const name = userMap.get(item.uid) || `User ${item.uid.slice(-6)}`;
                      lines.push(`${idx + 1}. ${name} — ${item.longest} ngày`);
                    });
                  }

                  const sendResult = await new Promise((resolve, reject) => {
                    const bodyMsg = lines.join("\n");
                    const sendFallback = () => {
                      api.sendMessage(bodyMsg, threadID, (err, info) => {
                        if (err) return reject(err);
                        resolve(info);
                      });
                    };

                    if (typeof api.sendMessageEffect === "function") {
                      try {
                        const copyEffects = ["LOVE", "GIFTWRAP", "CELEBRATION", "FIRE"];
                        const randomEffect = copyEffects[Math.floor(Math.random() * copyEffects.length)];
                        api.sendMessageEffect({ body: bodyMsg, effect: randomEffect }, threadID, (err, info) => {
                          if (err) return sendFallback();
                          resolve(info);
                        });
                      } catch (e) {
                        sendFallback();
                      }
                    } else {
                      sendFallback();
                    }
                  });

                  const realMonthMid = sendResult && (
                    sendResult.messageID ||
                    (Array.isArray(sendResult.messageIDs) && sendResult.messageIDs.length > 0 && sendResult.messageIDs[0])
                  );
                  const isFakeMonthOfflineId = !realMonthMid || String(realMonthMid).startsWith("offline_") || sendResult.unconfirmed === true;
                  if (sendResult && !isFakeMonthOfflineId) {
                    // Reset brokenCount cho toàn bộ thành viên nhóm sau khi báo cáo tháng được xác nhận gửi thật
                    for (const uid of Object.keys(threadStats)) {
                      if (/^\d+$/.test(uid)) {
                        if (stats[threadID][uid] && stats[threadID][uid].streak) {
                          stats[threadID][uid].streak.brokenCount = 0;
                          isStatsDirty = true;
                        }
                      }
                    }

                    state[threadID] = previousMonthKey;
                    writeMonthlyTopState(state);
                    monthlyTopFailureCooldowns.delete(monthRetryKey);
                    monthlyTopRetryCounts.delete(monthRetryKey);
                    console.log(
                      `✅ Đã gửi TOP 10 tương tác tháng cho nhóm ${threadID}`,
                    );
                  } else {
                    throw new Error("Không nhận được messageID xác nhận từ Facebook");
                  }

                  // Delay 2 giây giữa các nhóm để tránh bị Facebook throttle
                  await new Promise((r) => setTimeout(r, 2000));
                } catch (e) {
                  const errMsg = e?.message || String(e || "");
                  console.error(
                    `❌ Lỗi gửi TOP 10 tháng cho nhóm ${threadID}:`,
                    errMsg,
                  );

                  if (errMsg.includes("1545012")) {
                    console.warn(`⚠️ [sendMonthlyTop10] Bot không còn trong nhóm ${threadID}. Bỏ qua báo cáo.`);
                    state[threadID] = previousMonthKey;
                    writeMonthlyTopState(state);
                  } else {
                    // Lỗi tạm thời: KHÔNG đánh dấu đã gửi, thiết lập cooldown 5 phút
                    const currentRetries = (monthlyTopRetryCounts.get(monthRetryKey) || 0) + 1;
                    monthlyTopRetryCounts.set(monthRetryKey, currentRetries);
                    monthlyTopFailureCooldowns.set(monthRetryKey, Date.now() + 5 * 60 * 1000);
                    console.log(`⏳ Sẽ thử lại gửi TOP 10 tháng cho nhóm ${threadID} sau 5 phút (Lần thử: ${currentRetries}/3)`);
                  }
                }
              }

              flushStatsToDisk();
              writeMonthlyTopState(state);
            } catch (e) {
              console.error("❌ Lỗi gửi TOP 10 tương tác tháng cho tất cả nhóm:", e);
            } finally {
              isSendingMonthlyTop = false;
            }
          };

          const checkAndSendTopStats = async () => {
            const now = new Date();
            const { hours, minutes } = getVNTimeComponents(now);
            const currentDate = getDateStamp(now);
            const currentDay = parseInt(currentDate.split("-")[2]);

            // Quét và reset chuỗi lúc 00:00-00:04 hàng ngày (giờ Việt Nam)
            if (
              hours === 0 &&
              minutes >= 0 &&
              minutes <= 4 &&
              lastStreakResetDate !== currentDate &&
              !isResettingDailyStreak
            ) {
              console.log(`🕗 [CỤM ${currentClusterId}] Đang quét và reset chuỗi tương tác (00:00)...`);
              lastStreakResetDate = currentDate;
              writeLastTopCheckState(undefined, undefined, currentDate);
              await performDailyStreakReset(api);
            }

            // Đọc trạng thái per-group
            const dailyState = readDailyTopState();
            const monthlyState = readMonthlyTopState();
            const yesterdayKey = getPreviousDayKey(now);
            const previousMonthKey = getPreviousMonthKey(now);
            const stats = loadMessageStatsToRam();

            let myClusterThreadIds = new Set();
            try {
              const { execute } = require("./modules/utils/database");
              const clusterRows = await execute(
                "SELECT thread_id FROM group_profile_bindings WHERE cluster_id = ?",
                [currentClusterId]
              );
              myClusterThreadIds = new Set((clusterRows || []).map((r) => String(r.thread_id)));
            } catch (e) {}

            // Kiểm tra xem còn nhóm nào thuộc Cụm hiện tại chưa nhận báo cáo ngày hôm qua không
            const hasPendingDaily = Object.keys(stats).some(
              (tid) => myClusterThreadIds.has(String(tid)) && dailyState[tid] !== yesterdayKey
            );

            // Kiểm tra gửi top ngày từ 6:00 sáng trở đi nếu còn ít nhất 1 nhóm thuộc Cụm chưa nhận hoặc chưa gửi hôm nay
            if (
              (hours > 6 || (hours === 6 && minutes >= 0)) &&
              (lastDailyCheckDate !== currentDate || hasPendingDaily) &&
              !isSendingDailyTop
            ) {
              console.log(`🕗 [CỤM ${currentClusterId}] Đang gửi TOP 10 tương tác ngày cho các nhóm chưa nhận...`);
              lastDailyCheckDate = currentDate; // Đánh dấu trước để tránh gọi lặp lại
              writeLastTopCheckState(currentDate, undefined, undefined);
              await sendDailyTop10ToAllGroups(api);
            }

            // Kiểm tra xem còn nhóm nào thuộc Cụm hiện tại chưa nhận báo cáo tháng không (chỉ gửi vào ngày 1)
            const isFirstDayOfMonth = currentDay === 1;
            const hasPendingMonthly = isFirstDayOfMonth && Object.keys(stats).some(
              (tid) => myClusterThreadIds.has(String(tid)) && monthlyState[tid] !== previousMonthKey
            );

            // Kiểm tra gửi top tháng vào ngày 1 hàng tháng từ 6:00 sáng trở đi
            if (
              isFirstDayOfMonth &&
              (hours > 6 || (hours === 6 && minutes >= 0)) &&
              (lastMonthlyCheckDate !== currentDate || hasPendingMonthly) &&
              !isSendingMonthlyTop
            ) {
              console.log(`🕗 [CỤM ${currentClusterId}] Đang gửi TOP 10 tương tác tháng cho các nhóm chưa nhận...`);
              lastMonthlyCheckDate = currentDate;
              writeLastTopCheckState(undefined, currentDate, undefined);
              await sendMonthlyTop10ToAllGroups(api);
            }
          };

          // Kiểm tra mỗi 30 giây để tránh miss thời điểm gửi
          setInterval(checkAndSendTopStats, 30000);
          console.log("✅ Đã bật hẹn giờ gửi TOP tương tác (6:00 sáng mỗi ngày)");

          // Chạy kiểm tra ngay lập tức khi vừa đăng nhập / vừa lấy lại appstate mới
          checkAndSendTopStats().catch((err) =>
            console.error("❌ Lỗi kiểm tra TOP ngay sau khi có appstate/đăng nhập:", err.message)
          );

          // maybeSendMonthlyTop10 đã bị xóa — top tháng chỉ gửi theo lịch ngày 1 lúc 6:00 sáng qua sendMonthlyTop10ToAllGroups

          // --- HÀM XÁC ĐỊNH LOẠI TIN NHẮN ---
          const getMessageType = (event) => {
            if (!event.attachments || event.attachments.length === 0) {
              return "text";
            }

            const attachment = event.attachments[0];
            const type = attachment.type || "";

            switch (type) {
              case "sticker":
                return "sticker";
              case "animated_image":
                return "gif";
              case "video":
                return "video";
              case "image":
                return "image";
              case "audio":
                return "audio";
              case "file":
                return "file";
              default:
                return "attachment";
            }
          };

          const updateMessageStats = (senderID, threadID, event = null, isRented = true) => {
            try {
              const stats = loadMessageStatsToRam();

              if (!stats[threadID]) {
                const allStats = getAllMessageStats();
                stats[threadID] = (allStats && allStats[threadID]) ? allStats[threadID] : {};
              }

              const uid = String(senderID);
              const entry = normalizeEntry(stats[threadID][uid]);
              const { dayKey, weekKey, monthKey } = getTimeKeys();

              // Cập nhật chuỗi tương tác (Streak) - Chỉ tính khi nhóm đang thuê bot hợp lệ
              if (isRented) {
                entry.streak.lastTime = Date.now();

                const hasNotUpdatedStreakToday = entry.streak.lastDate !== dayKey;
                if (hasNotUpdatedStreakToday) {
                  const yesterdayKey = getPreviousDayKey();
                  if (entry.streak.lastDate === null) {
                    entry.streak.current = 1;
                    entry.streak.lastDate = dayKey;
                    entry.streak.longest = Math.max(entry.streak.longest, 1);
                  } else if (entry.streak.lastDate === yesterdayKey) {
                    entry.streak.current += 1;
                    entry.streak.lastDate = dayKey;
                    entry.streak.longest = Math.max(entry.streak.longest, entry.streak.current);
                  } else {
                    if (entry.streak.current > 0) {
                      entry.streak.brokenCount = (entry.streak.brokenCount || 0) + 1;
                    }
                    entry.streak.current = 1;
                    entry.streak.lastDate = dayKey;
                    entry.streak.longest = Math.max(entry.streak.longest, 1);
                  }
                }
              }

              // Cập nhật tổng số tin nhắn
              entry.total = Number(entry.total || 0) + 1;
              entry.daily[dayKey] = Number(entry.daily[dayKey] || 0) + 1;
              entry.weekly[weekKey] = Number(entry.weekly[weekKey] || 0) + 1;
              entry.monthly[monthKey] = Number(entry.monthly[monthKey] || 0) + 1;

              // Giữ file stats gọn để tránh phình theo thời gian.
              trimMapByNewestKeys(entry.daily, 45);
              trimMapByNewestKeys(entry.weekly, 26);
              trimMapByNewestKeys(entry.monthly, 18);

              stats[threadID][uid] = entry;
              isStatsDirty = true; // Đánh dấu dữ liệu đã thay đổi để flush định kỳ 15s

              return stats[threadID];
            } catch (e) {
              console.error("❌ Lỗi cập nhật thống kê tin nhắn trên RAM:", e);
              return null;
            }
          };

          // --- LISTENER CHÍNH ---
          api.listenMqtt(async (err, event) => {
            if (err) {
              const errStrFull = JSON.stringify(err || {}).toLowerCase() + " " + String(err.message || err.error || err).toLowerCase();
              const isSessionError = errStrFull.includes('not logged in') || 
                                     errStrFull.includes('account blocked') || 
                                     errStrFull.includes('checkpoint') || 
                                     errStrFull.includes('13570') || 
                                     errStrFull.includes('đóng và mở lại cửa sổ trình duyệt') ||
                                     errStrFull.includes('"code":21') ||
                                     errStrFull.includes('code: 21') ||
                                     (err && (err.code === 21 || err.code === "21")) ||
                                     errStrFull.includes('eauth') ||
                                     errStrFull.includes('invalid session') ||
                                     errStrFull.includes('session expired') ||
                                     errStrFull.includes('ctx') ||
                                     errStrFull.includes('please login');

              const isNetworkDrop = errStrFull.includes('connection refused') ||
                                    errStrFull.includes('connack') ||
                                    errStrFull.includes('client disconnecting') ||
                                    errStrFull.includes('econnreset') ||
                                    errStrFull.includes('etimedout');

              const errMessage = String(err.error || err.message || err);

              if (isSessionError) {
                console.error(`❌ Listen Error (Phiên hết hạn / Checkpoint / Logout) cho Profile "${cred.profileName}":`, errMessage);
                recoverOrRefreshProfileSession(cred.profileName, `Listen Error: ${errMessage}`, { rotateOnFailure: true })
                  .catch(() => {
                    requestWorkerRestart(`tự động kiểm tra lại phiên cho ${cred.profileName}`);
                  });
                return;
              }

              if (isNetworkDrop) {
                console.warn(`[⚠️ MẠNG MQTT] Profile "${cred.profileName}" rớt kết nối tạm thời (${errMessage}). Giữ nguyên AppState & kết nối lại Worker...`);
                requestWorkerRestart(`kết nối lại MQTT sau lỗi mạng cho ${cred.profileName}`);
                return;
              }

              // Gián đoạn MQTT tạm thời (Server unavailable / Connection lost / stop_listen) -> Khởi động lại riêng luồng này
              console.warn(`[⚠️] Kết nối MQTT của Profile "${cred.profileName}" bị gián đoạn tạm thời (${errMessage}). Khởi động lại riêng luồng này...`);
              requestWorkerRestart(`kết nối lại MQTT cho ${cred.profileName}`);
              return;
            }



            if (event && event.threadID) {
              // console.log(`[DEBUG-EVENT] Profile: ${cred.profileName} | Type: ${event.type} | ThreadID: ${event.threadID} | Body: ${event.body}`);
              accountProfilesManager.loadConfig();
              const clusters = accountProfilesManager.config ? accountProfilesManager.config.clusters : [];
              let myClusterId = 1;
              for (const c of clusters) {
                if (c.profiles && c.profiles.includes(cred.profileName)) {
                  myClusterId = c.cluster_id;
                  break;
                }
              }

              if (!global.cluster_apis) global.cluster_apis = new Map();
              global.cluster_apis.set(myClusterId, api);
              global.api_instance = api;

              try {
                let assignedClusterId = null;
                if (TEST_THREAD_IDS.has(String(event.threadID))) {
                  assignedClusterId = myClusterId; // Đặc cách box test: Mọi Cụm đều được quyền xử lý và không bị tính giới hạn
                } else {
                  const row = await execute(`SELECT cluster_id FROM group_profile_bindings WHERE thread_id = ?`, [String(event.threadID)]);
                  
                  let isBotBeingAdded = false;
                  if (event.type === "log:subscribe" && event.logMessageData && event.logMessageData.addedParticipants) {
                      isBotBeingAdded = event.logMessageData.addedParticipants.some(i => String(i.userFbId) === String(api.getCurrentUserID()));
                  }

                  if (isBotBeingAdded) {
                      // Nếu chính bot này vừa được thêm vào, nó sẽ CƯỚP lại nhóm từ Cụm cũ (trường hợp Cụm cũ bị ban/kick offline)
                      assignedClusterId = myClusterId;
                      // Cố tình gán row rỗng để nó chạy vào nhánh tạo 1 tiếng dùng thử bên dưới
                      row.length = 0; 
                      await execute(`DELETE FROM group_profile_bindings WHERE thread_id = ?`, [String(event.threadID)]).catch(() => {});
                  } else if (row && row.length > 0) {
                    assignedClusterId = row[0].cluster_id;
                  } else {
                    const isGroupEvent = event.isGroup === true || (event.threadID && event.senderID && String(event.threadID) !== String(event.senderID));
                    if (isGroupEvent) {
                      // Nhóm mới chưa phân bổ -> BẮT BUỘC phải gán cho myClusterId
                      // (Vì mỗi Cụm dùng 1 nick Facebook khác nhau, nick nào được add vào nhóm thì nick đó phải làm)
                      const bestCluster = myClusterId;

                      // Luôn phân bổ tạm thời cho bestCluster để bot hoạt động trải nghiệm trong 1 tiếng
                      const profilesJson = JSON.stringify(clusters.find(c => c.cluster_id === bestCluster)?.profiles || []);
                      await execute(`INSERT OR IGNORE INTO group_profile_bindings (thread_id, cluster_id, is_admin_rental, assigned_profiles) VALUES (?, ?, 0, ?)`, [String(event.threadID), bestCluster, profilesJson]);

                      // Đọc lại từ DB để đảm bảo lấy đúng cluster_id do bot nào chèn vào trước (nếu 2 luồng cùng xử lý)
                      const freshRow = await execute(`SELECT cluster_id FROM group_profile_bindings WHERE thread_id = ?`, [String(event.threadID)]);
                      assignedClusterId = freshRow && freshRow.length > 0 ? freshRow[0].cluster_id : bestCluster;

                      console.log(`[+] Nhóm mới ${event.threadID} tạm giao cho Cụm ${assignedClusterId} (1 tiếng trải nghiệm)`);

                      // Đã bỏ cơ chế tự out sau 1 tiếng theo yêu cầu của user.
                      // Nhóm sẽ vĩnh viễn nằm trong Sổ đỏ với is_admin_rental = 0 cho đến khi khách thuê bot hoặc admin tự kích.
                    } else {
                      assignedClusterId = myClusterId; // Inbox riêng tư (1-1 / E2EE): Nick nào nhận được tin nhắn trực tiếp thì nick đó tự xử lý
                    }
                  }
                } // Close the 'else' block for test boxes
                if (assignedClusterId !== myClusterId) {
                  // Nhóm này thuộc về Cụm khác -> Bỏ qua event để tránh trùng lặp tin nhắn (ĐÃ BỎ CƠ CHẾ TỰ OUT)
                  return; // Bỏ qua hoàn toàn event
                }
              } catch (bindErr) {
                console.error("Lỗi khi kiểm tra phân bổ cụm:", bindErr);
                return; // Nếu có lỗi DB (như lock), bỏ qua event để tránh 2 bot cùng trả lời
              }

              if (event.logMessageType || event.type === "change_thread_image") {
                const lmt = event.logMessageType || event.type;
                const lmd = event.logMessageData || {};
                const tid = event.threadID;

                if (lmt === "log:thread-admins" && lmd) {
                  const targetID = lmd.TARGET_ID || lmd.target_id || lmd.targetId || lmd.participant_id;
                  const adminEvent = lmd.ADMIN_EVENT || lmd.admin_event;
                  if (targetID && adminEvent) {
                    syncThreadAdminRealtime(tid, targetID, adminEvent).catch(() => {});
                  }
                } else if (lmt === "log:thread-name" && lmd?.name) {
                  syncThreadNameRealtime(tid, lmd.name).catch(() => {});
                } else if (lmt === "log:user-nickname" && lmd?.participant_id) {
                  syncThreadNicknameRealtime(tid, lmd.participant_id, lmd.nickname !== undefined ? lmd.nickname : "").catch(() => {});
                } else if (lmt === "log:subscribe" && lmd?.addedParticipants) {
                  syncThreadParticipantRealtime(tid, lmd.addedParticipants, "add").catch(() => {});
                } else if (lmt === "log:unsubscribe" && lmd?.leftParticipantFbId) {
                  syncThreadParticipantRealtime(tid, lmd.leftParticipantFbId, "remove").catch(() => {});
                } else if (lmt === "change_thread_image" || lmt === "log:thread-image") {
                  const imgUrl = event.image?.url || lmd?.url || "";
                  if (imgUrl) syncThreadImageRealtime(tid, imgUrl).catch(() => {});
                } else if (lmt === "log:thread-color" || lmt === "log:thread-icon") {
                  syncThreadThemeRealtime(tid, { emoji: lmd.theme_emoji || lmd.thread_icon, color: lmd.theme_color }).catch(() => {});
                }
              }
            }

            const shouldAllowEvent = async (ev, threadID) => {
              if (!threadID) return true;

              const adminList = Array.isArray(config?.adminIDs) ? config.adminIDs : (Array.isArray(global.config?.adminIDs) ? global.config.adminIDs : []);
              const isAdmin = adminList.includes(event.senderID) || String(event.senderID) === String(botID);
              if (isAdmin) return true;

              if (ev.name === "greetingSticker") return true;

              if (
                ev.name === "welcome" &&
                event.logMessageType === "log:subscribe" &&
                Array.isArray(event.logMessageData?.addedParticipants) &&
                event.logMessageData.addedParticipants.some(i => String(i.userFbId) === String(botID))
              ) {
                return true;
              }

              try {
                const { checkRentalStatus } = require(path.resolve(__dirname, "./modules/utils/rental"));
                return await checkRentalStatus(threadID);
              } catch (err) {
                console.error("Lỗi kiểm tra trạng thái thuê bot cho event:", err);
                return true;
              }
            };

            // 1. Xử lý Event hệ thống & Event theo event.type (khử trùng lặp nếu khớp cả hai)
            const dispatchedEvents = new Set();
            const dispatchMatchingEvents = (typeValue) => {
              if (!typeValue) return;
              global.events.forEach(async (ev) => {
                if (ev && !dispatchedEvents.has(ev) && ev.eventType && ev.eventType.includes(typeValue)) {
                  dispatchedEvents.add(ev);
                  try {
                    if (await shouldAllowEvent(ev, event.threadID)) {
                      await ev.execute({ api, event, config });
                    }
                  } catch (e) {
                    console.error(`❌ Lỗi thực thi event ${ev.name}:`, e.message);
                  }
                }
              });
            };
            dispatchMatchingEvents(event.logMessageType);
            dispatchMatchingEvents(event.type);

            // 1c. Dispatch handleEvent cho tất cả các command (anti, antiSpamBot, resend...)
            if (global.commands && global.commands.size > 0) {
              const uniqueEventCommands = new Set(global.commands.values());
              uniqueEventCommands.forEach(async (cmd) => {
                if (cmd && typeof cmd.handleEvent === "function") {
                  try {
                    await cmd.handleEvent({ api, event, config });
                  } catch (e) {
                    console.error(`❌ Lỗi handleEvent của lệnh "${cmd.config?.name || cmd.name || "?"}":`, e.message);
                  }
                }
              });
            }

            // 2. Đếm tin nhắn (bao gồm cả tin nhắn có attachments)
            if (
              (event.body || event.attachments) &&
              event.senderID &&
              event.senderID != botID &&
              event.threadID
            ) {
              const { checkRentalStatus } = require("./modules/utils/rental");
              let isRented = true;
              try {
                isRented = await checkRentalStatus(event.threadID);
              } catch (rentalErr) {
                // Tránh lỗi kết nối database làm gián đoạn việc đếm tin nhắn
              }
              updateMessageStats(event.senderID, event.threadID, event, isRented);

              // 2c. Cộng EXP Chat (nếu là nhóm, đã thuê bot và tin nhắn hợp lệ)
              try {
                if (isRented) {
                  const threadInfo = await getThreadInfoCached(api, event.threadID);
                  if (threadInfo && threadInfo.isGroup) {
                    const { isLevelEnabled } = require("./modules/utils/levelSettings");
                    const levelEnabled = await isLevelEnabled(event.threadID);
                    if (levelEnabled) {
                      const LevelSystem = require("./modules/utils/LevelSystem");
                      // Chỉ cộng EXP cho các sự kiện là tin nhắn hoặc reply (không phải unsend/logs)
                      if (event.type === "message" || event.type === "message_reply") {
                        const bodyStr = (event.body || "").trim();
                        const { getCustomPrefix } = require("./modules/utils/customPrefix");
                        const customPrefix = await getCustomPrefix(event.threadID);
                        const prefix = customPrefix || config.prefix || "!";

                        let textToParse = bodyStr;
                        if (!textToParse && event.attachments && event.attachments.length > 0) {
                          const firstAttach = event.attachments[0];
                          const type = firstAttach.type || "";
                          const id = firstAttach.ID || firstAttach.stickerID || firstAttach.attachmentID || (firstAttach.fileMap && firstAttach.fileMap.attachmentID) || "media";
                          textToParse = `[attachment_${type}_${id}]`;
                        }

                        // Loại trừ các tin nhắn bắt đầu bằng prefix (lệnh của bot)
                        if (!bodyStr.startsWith(prefix) && !bodyStr.startsWith("!") && !bodyStr.startsWith("/")) {
                          const userMap = new Map((threadInfo.userInfo || []).map((u) => [String(u.id), u.name]));
                          let userName = userMap.get(event.senderID);
                          if (!userName || userName === "Người dùng" || userName.startsWith("User ")) {
                            userName = global.data?.userName?.get(event.senderID);
                          }
                          if (!userName || userName === "Người dùng" || userName.startsWith("User ")) {
                            try {
                              const dbRows = await execute("SELECT name FROM messenger_users WHERE thread_id = ? AND psid = ?", [String(event.threadID), String(event.senderID)]);
                              if (dbRows && dbRows[0] && dbRows[0].name && dbRows[0].name !== "Người dùng") {
                                userName = dbRows[0].name;
                              }
                            } catch (e) {}
                          }
                          if (!userName || userName === "Người dùng" || userName.startsWith("User ")) {
                            try {
                              const userObj = await new Promise((resolve) => {
                                api.getUserInfo(event.senderID, (err, ret) => {
                                  if (err || !ret) return resolve(null);
                                  resolve(ret[event.senderID]);
                                });
                              });
                              if (userObj?.name) {
                                userName = userObj.name;
                                if (global.data?.userName) global.data.userName.set(event.senderID, userName);
                                execute("UPDATE messenger_users SET name = ? WHERE thread_id = ? AND psid = ?", [userName, String(event.threadID), String(event.senderID)]).catch(() => {});
                              }
                            } catch (e) {}
                          }
                          userName = userName || "Người dùng";
                          const res = await LevelSystem.addChatExp(event.senderID, textToParse, event.threadID, userName);
                          if (res && res.didLevelUp) {
                            const { isLevelNotiEnabled } = require("./modules/utils/levelSettings");
                            if (await isLevelNotiEnabled(event.threadID)) {
                              const formatNum = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
                              const reqExpForNext = LevelSystem.getRequiredExp(res.newLevel);
                              const oldTitle = LevelSystem.getTitle(res.oldLevel);
                              const newTitle = LevelSystem.getTitle(res.newLevel);

                              const nextLevel = res.newLevel + 1;
                              let levelUpMsg =
                                `=== ✨ LÊN CẤP ✨ ===\n` +
                                `🎉 Chúc mừng ${userName}!\n` +
                                `⭐ Đạt cấp ${res.newLevel}!!!\n` +
                                `🏷️ Danh hiệu: ${newTitle.icon} ${newTitle.title}\n` +
                                `📈 Cấp ${nextLevel} cần: ` +
                                `${formatNum(res.currentExp)} / ${formatNum(reqExpForNext)} EXP\n`;

                              if (oldTitle.title !== newTitle.title) {
                                levelUpMsg +=
                                  `🎊 Bạn đã mở khóa danh hiệu mới: ` +
                                  `${newTitle.icon} ${newTitle.title}\n`;
                              }
                              levelUpMsg += `===================`;

                              const LEVEL_UP_EFFECTS = ["LOVE", "GIFTWRAP", "CELEBRATION", "FIRE"];
                              const randomEffect = LEVEL_UP_EFFECTS[Math.floor(Math.random() * LEVEL_UP_EFFECTS.length)];
                              const unsendDelayMs = 15000 + Math.floor(Math.random() * 15001); // Random 15s - 30s

                              const sendCb = (err, info) => {
                                if (!err && info && info.messageID) {
                                  setTimeout(() => {
                                    try {
                                      const maybePromise = api.unsendMessage(info.messageID, () => {});
                                      if (maybePromise && typeof maybePromise.catch === "function") {
                                        maybePromise.catch(() => {});
                                      }
                                    } catch (_) {}
                                  }, unsendDelayMs);
                                }
                              };

                              if (typeof api.sendMessageEffect === "function") {
                                api.sendMessageEffect(
                                  { body: levelUpMsg, effect: randomEffect },
                                  event.threadID,
                                  sendCb
                                );
                              } else {
                                api.sendMessage(levelUpMsg, event.threadID, sendCb);
                              }
                            }
                          }
                        }
                      }
                    }
                  }
                }
              } catch (err) {
                console.error("❌ Lỗi LevelSystem.addChatExp:", err.message);
              }



              // 2b. ANTITHUHOI: Đã được module hóa và xử lý bất đồng bộ qua modules/events/antithuhoi.js (0ms, 0 Network API Call trên hot path)
            }

            if (!event.body) return;

            const body = String(event.body || "").trim();
            const senderID = String(event.senderID || "");
            const threadID = String(event.threadID || "");
            const { getCustomPrefix } = require("./modules/utils/customPrefix");
            const customPrefix = await getCustomPrefix(threadID);
            const prefix = customPrefix || config.prefix || "!";

            if (body) {
              console.log(
                `📩 [MSG] type=${event.type || "unknown"} tid=${threadID} sid=${senderID} body=${body.slice(0, 120)} tags=${JSON.stringify(event.tags || [])}`,
              );
            }

            const isBotSender = senderID === String(botID);
            const isInbox = (threadID && senderID && threadID === senderID) || event.isGroup === false;
            const normalizedBody = normalizeText(body);

            const { checkRentalStatus, getRentalExpiry, isRentalStopped } = require("./modules/utils/rental");
            const adminList = Array.isArray(config?.adminIDs) ? config.adminIDs : (Array.isArray(global.config?.adminIDs) ? global.config.adminIDs : []);
            const isAdmin = adminList.includes(event.senderID) || String(event.senderID) === String(botID);

            const sendRentalNotice = async () => {
              try {
                if (await isRentalStopped(event.threadID)) {
                  return api.sendMessage(
                    "⏸️ Nhóm này đang bị TẠM DỪNG TÍNH NGÀY (Bot tạm thời bị vô hiệu hóa).\n" +
                    `Vui lòng dùng ${prefix}thuebot để xem thời gian bảo lưu hoặc liên hệ admin bot!`,
                    event.threadID,
                    event.messageID,
                  );
                }
              } catch (e) { }
              return api.sendMessage(
                "⚠️ Nhóm này chưa thuê bot hoặc đã hết hạn thuê.\n" +
                `Vui lòng dùng ${prefix}adminbot để liên hệ admin\nHoặc dùng lệnh ${prefix}thuebot để tự động gia hạn!`,
                event.threadID,
                event.messageID,
              );
            };

            const sendHelpHint = () =>
              api.sendMessage(
                `Bố mày đây, gõ ${prefix}help mà xem danh sách lệnh`,
                event.threadID,
                event.messageID,
              );

            const sendPrefix = () =>
              api.sendMessage(
                `Prefix của bot là: ${prefix}` +
                `\nDùng lệnh ${prefix}setprefix <prefix> để đổi prefix cho nhóm`,
                event.threadID,
                event.messageID,
              );

            if (normalizedBody === "bot dau") {
              if (!isAdmin && !isInbox) {
                const isRented = await checkRentalStatus(event.threadID);
                if (!isRented) return sendRentalNotice();
              }
              return sendHelpHint();
            }

            if (normalizedBody === "prefix") {
              if (!isAdmin && !isInbox) {
                const isRented = await checkRentalStatus(event.threadID);
                if (!isRented) return sendRentalNotice();
              }
              return sendPrefix();
            }

            // Lệnh không cần check quyền (tự trong lệnh xử lý)
            const FREE_COMMANDS = ["mode"];

            // =================================================================
            // XỬ LÝ LỆNH CÓ PREFIX (VD: !ve, !taixiu, !reset)
            // =================================================================
            if (event.body.startsWith(prefix)) {
              if (global.spamBotCooldown && global.spamBotCooldown.has(String(event.senderID))) {
                const unblockAt = global.spamBotCooldown.get(String(event.senderID));
                if (Date.now() < unblockAt) {
                  return; // Block execution while user is in anti-spam cooldown
                } else {
                  global.spamBotCooldown.delete(String(event.senderID));
                }
              }

              event = await ensureMentions(api, event);

              const commandText = event.body.slice(prefix.length).trim();
              const rawArgs = commandText ? commandText.split(/ +/) : [];
              const firstWord = rawArgs.length > 0 ? rawArgs[0].toLowerCase() : "";

              // =================================================================
              // 🛡️ KIỂM TRA HẠN THUÊ BOT (RENTAL CHECK)
              // =================================================================
              const isFreeCommand = ["thuebot", "adminbot", "gopy", "dangky", "matkhau", "register", "password", "webpass"].includes(firstWord);

              if (!isAdmin && !isFreeCommand && !isInbox) {
                const isRented = await checkRentalStatus(event.threadID);

                if (!isRented) {
                  return sendRentalNotice();
                }

                // Cảnh báo hạn thuê bot còn <= 3 ngày (Chỉ cảnh báo 1 lần mỗi 12 tiếng)
                try {
                  const expireDate = await getRentalExpiry(event.threadID);
                  if (expireDate) {
                    const diffMs = expireDate - Date.now();
                    const diffDays = diffMs / (1000 * 60 * 60 * 24);
                    if (diffDays > 0 && diffDays <= 3) {
                      if (!global.lastExpiryWarned) global.lastExpiryWarned = new Map();
                      const lastWarned = global.lastExpiryWarned.get(event.threadID) || 0;
                      if (Date.now() - lastWarned > 12 * 60 * 60 * 1000) {
                        global.lastExpiryWarned.set(event.threadID, Date.now());
                        const diffHours = Math.floor((diffMs % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
                        const diffMinutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
                        let timeText = `${Math.floor(diffDays)} ngày`;
                        if (diffHours > 0) timeText += ` ${diffHours} giờ`;
                        if (diffMinutes > 0) timeText += ` ${diffMinutes} phút`;

                        api.sendMessage(
                          `⚠️ [CẢNH BÁO HẠN DÙNG BOT]\n` +
                          `Nhóm của bạn chỉ còn ${timeText} hạn sử dụng bot.\n` +
                          `👉 Vui lòng gõ \`${prefix}thuebot giahan\` để tự gia hạn tự động và không bị ngắt quãng!`,
                          event.threadID
                        );
                      }
                    }
                  }
                } catch (err) {
                  console.error("Lỗi kiểm tra hạn thuê bot còn 3 ngày:", err);
                }
              }

              if (!commandText || commandText.toLowerCase() === "bot") {
                return sendHelpHint();
              }

              const args = [...rawArgs];
              const commandName = args.shift().toLowerCase();
              const command = resolveCommand(commandName);

              if (!command) {
                return api.sendMessage(
                  `❌ Lệnh không tồn tại: ${commandName}\n💡 Dùng ${prefix}help để xem danh sách lệnh.`,
                  event.threadID,
                  event.messageID,
                );
              }

              if (command) {
                try {
                  console.log(`🚀 [CMD] ${commandName} | UID: ${event.senderID}`);

                  const permCheck = await checkPermission(
                    event.threadID,
                    event.senderID,
                    api,
                    commandName,
                  );
                  if (!permCheck.allowed && !isFreeCommand) {
                    // Fetch threadInfo for debugging (do not expose to chat, only server log)
                    let threadInfoDebug = null;
                    try {
                      threadInfoDebug = await getThreadInfoCached(api, event.threadID);
                    } catch (tiErr) {
                      threadInfoDebug = { error: String(tiErr && tiErr.message ? tiErr.message : tiErr) };
                    }
                    console.error(`Permission denied for command ${commandName} | thread=${event.threadID} | sender=${event.senderID}`, { permCheck, threadInfo: threadInfoDebug });

                    // Provide the reason from permission check to help debugging in chat
                    const reasonText = permCheck.reason ? `\n🔍 Lý do: ${permCheck.reason}` : "";
                    return api.sendMessage(
                      `❌ Bạn không được dùng lệnh này trong mode hiện tại.${reasonText}`,
                      event.threadID,
                    );
                  }

                  // Pre-fetch threadInfo to debug cases where commands see non-group
                  let preThreadInfo = null;
                  try {
                    preThreadInfo = await getThreadInfoCached(api, event.threadID);
                  } catch (preErr) {
                    preThreadInfo = { error: String(preErr && preErr.message ? preErr.message : preErr) };
                  }

                  if (!preThreadInfo || !preThreadInfo.isGroup) {
                    console.error(`Command ${commandName} running but thread not a group according to getThreadInfo`, { threadID: event.threadID, sender: event.senderID, preThreadInfo });
                  }

                  try {
                    await command.execute({ api, event, args, config: { ...config, prefix } });
                  } catch (cmdErr) {
                    // Log full stack for debugging and send a short message to chat
                    console.error(`Error executing command ${commandName}:`, cmdErr);
                    try {
                      api.sendMessage(
                        `❌ Lỗi thực thi lệnh: ${commandName}\n⚠️ ${cmdErr.message || 'Xem logs server để biết chi tiết'}`,
                        event.threadID,
                      );
                    } catch (sendErr) {
                      console.error('Failed to send error message to thread:', sendErr);
                    }
                  }
                } catch (error) {
                  console.error(`Unexpected error handling command ${commandName}:`, error);
                  try {
                    api.sendMessage(
                      `❌ Lỗi thực thi lệnh: ${commandName}\n⚠️ ${error.message || 'Xem logs server để biết chi tiết'}`,
                      event.threadID,
                    );
                  } catch (sendErr) {
                    console.error('Failed to send fallback error message:', sendErr);
                  }
                }
              }
            }

            // =================================================================
            // XỬ LÝ REPLY (Tài Xỉu, Bầu Cua, AI Confirmation...)
            // =================================================================
            let replyHandled = false;
            if (event.type === "message_reply") {
              // Bỏ qua nếu tin nhắn được reply là của bot khác trong cùng box test
              if (event.messageReply?.senderID && String(event.messageReply.senderID) !== String(botID)) {
                return;
              }

              const replyRouter = require(path.resolve(__dirname, "./src/agent/routing/ReplyRouter"));
              const routeResult = await replyRouter.routeReply({
                api,
                event,
                config: { ...config, prefix },
                legacyHandlerFn: async () => {
                  const { checkRentalStatus } = require(path.resolve(__dirname, "./modules/utils/rental"));
                  const isRented = await checkRentalStatus(event.threadID);
                  const adminList = Array.isArray(config?.adminIDs) ? config.adminIDs : (Array.isArray(global.config?.adminIDs) ? global.config.adminIDs : []);
                  const isAdmin = adminList.includes(event.senderID) || String(event.senderID) === String(botID);
                  const repliedText = String(event.messageReply?.body || "");
                  const isThuebotMenuReply = repliedText.includes("BẢNG GIÁ THUÊ BOT") || repliedText.includes("DANH SÁCH NHÓM THUÊ BOT") || repliedText.includes("DANH SÁCH NHÓM") || repliedText.includes("LỊCH SỬ ĐƠN HÀNG");

                  let handled = false;
                  if (global.commands && global.commands.size > 0) {
                    const uniqueReplyCommands = new Set(global.commands.values());
                    for (const cmd of uniqueReplyCommands) {
                      if (cmd && typeof cmd.handleReply === "function") {
                        let handleReplyObj = null;
                        if (global.client && Array.isArray(global.client.handleReply)) {
                          const index = global.client.handleReply.findIndex(
                            (item) => String(item.messageID) === String(event.messageReply?.messageID) && item.name === cmd.name
                          );
                          if (index !== -1) {
                            handleReplyObj = global.client.handleReply[index];
                          }
                        }

                        try {
                          if (!isRented && !isAdmin && !(isThuebotMenuReply && cmd.name === "thuebot") && cmd.name !== "help") {
                            continue;
                          }
                          await cmd.handleReply({ api, event, config: { ...config, prefix }, handleReply: handleReplyObj });
                          if (handleReplyObj) {
                            handled = true;
                          }
                        } catch (e) {
                          console.error(`❌ Lỗi handleReply [${cmd.name}]:`, e);
                        }
                      }
                    }
                  }
                  return { handled };
                }
              });

              if (routeResult && routeResult.handled) {
                replyHandled = true;
              }
            }

            // =================================================================
            // XỬ LÝ REACTION (Khai trừ thành viên spam, xỏ nút,...)
            // =================================================================
            if (event.type === "message_reaction" || event.type === "reaction") {
              if (global.client && Array.isArray(global.client.handleReaction)) {
                const index = global.client.handleReaction.findIndex(
                  (item) => String(item.messageID) === String(event.messageID)
                );
                if (index !== -1) {
                  const handleReactionObj = global.client.handleReaction[index];
                  const cmd = global.commands.get(handleReactionObj.name);
                  if (cmd && typeof cmd.handleReaction === "function") {
                    try {
                      await cmd.handleReaction({ api, event, config: { ...config, prefix }, handleReaction: handleReactionObj });
                    } catch (e) {
                      console.error(`❌ Lỗi handleReaction [${handleReactionObj.name}]:`, e);
                    }
                  }
                }
              }
            }

            // =================================================================
            // XỬ LÝ AI AGENT (DM, MENTION, HOẶC REPLY TIN NHẮN BOT)
            // =================================================================
            if (!replyHandled && event.body && !event.body.startsWith(prefix)) {
              try {
                const aiGateway = require(path.resolve(__dirname, "./src/agent/AIGateway"));
                if (aiGateway.isTriggered({ event, prefix, botID })) {
                  aiGateway.handleIncomingMessage({
                    api,
                    event,
                    config: { ...config, prefix },
                    botID,
                    prefix
                  }).catch(err => {
                    console.error("❌ Lỗi AIGateway unhandled:", err);
                  });
                }
              } catch (aiErr) {
                console.error("❌ Lỗi khởi tạo AIGateway trong listener:", aiErr);
              }
            }

          });
        });
    }, idx * 2500);
  }
};

attemptLogin();
