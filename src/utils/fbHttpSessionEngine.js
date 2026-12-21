"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const sqlite3 = require("sqlite3");
const sealedbox = require("tweetnacl-sealedbox-js");

const BOT_ROOT = path.resolve(__dirname, "../..");
const cheerio = require(path.resolve(BOT_ROOT, "includes/f/node_modules/cheerio"));
const totp = require(path.resolve(BOT_ROOT, "includes/f/node_modules/totp-generator"));

const deviceVault = require("./deviceVault");
const { FbCookieJar, createFbTlsClient } = require("./fbTlsClient");

const WINDOWS_EPOCH_OFFSET_MS = 11644473600000;

/**
 * Encrypts a Facebook password using `#PWD_BROWSER:5` envelope encryption
 * (Curve25519 NaCl SealedBox wrapping an ephemeral AES-256-GCM key).
 * @param {number} keyId
 * @param {string} publicKeyHex
 * @param {string} plainPassword
 * @param {number} [timestampSec]
 * @returns {Promise<string>}
 */
async function encryptFacebookPassword(
  keyId,
  publicKeyHex,
  plainPassword,
  timestampSec = Math.floor(Date.now() / 1000)
) {
  const numericKeyId = Number(keyId);
  if (!Number.isInteger(numericKeyId) || numericKeyId < 0 || numericKeyId > 255) {
    throw new Error(`Invalid Facebook encryption keyId: ${keyId}`);
  }
  const cleanHex = String(publicKeyHex || "").trim();
  if (!/^[0-9a-fA-F]{64}$/.test(cleanHex)) {
    throw new Error("Invalid Facebook Curve25519 publicKey hex string");
  }

  const timeStr = String(timestampSec);
  const publicKeyBytes = new Uint8Array(Buffer.from(cleanHex, "hex"));
  const plaintext = new TextEncoder().encode(String(plainPassword || ""));
  const additionalData = new TextEncoder().encode(timeStr);

  const aesKey = await crypto.webcrypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt"]
  );
  const aesKeyRaw = new Uint8Array(await crypto.webcrypto.subtle.exportKey("raw", aesKey));
  const iv = new Uint8Array(12); // Meta web login uses zero-filled 12-byte IV with unique ephemeral key

  const encryptedBuffer = await crypto.webcrypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData },
    aesKey,
    plaintext
  );
  const encryptedBytes = new Uint8Array(encryptedBuffer);
  const authTag = encryptedBytes.subarray(encryptedBytes.length - 16);
  const ciphertext = encryptedBytes.subarray(0, encryptedBytes.length - 16);

  const sealedKey = sealedbox.seal(aesKeyRaw, publicKeyBytes);
  const payload = new Uint8Array(1 + 1 + 2 + sealedKey.length + authTag.length + ciphertext.length);

  let offset = 0;
  payload[offset++] = 1;
  payload[offset++] = numericKeyId & 0xff;
  payload[offset++] = sealedKey.length & 0xff;
  payload[offset++] = (sealedKey.length >> 8) & 0xff;
  payload.set(sealedKey, offset);
  offset += sealedKey.length;
  payload.set(authTag, offset);
  offset += authTag.length;
  payload.set(ciphertext, offset);

  return `#PWD_BROWSER:5:${timeStr}:${Buffer.from(payload).toString("base64")}`;
}

function openSqliteReadOnlyAsync(dbPath) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(dbPath, sqlite3.OPEN_READONLY, (err) => {
      if (err) return reject(err);
      resolve(db);
    });
  });
}

function sqliteAllAsync(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) return reject(err);
      resolve(rows || []);
    });
  });
}

function closeSqliteAsync(db) {
  return new Promise((resolve) => {
    if (!db) return resolve();
    db.close(() => resolve());
  });
}

/**
 * Decrypts Chromium/Brave `v10` encrypted cookie values on Linux and strips
 * Chromium 130+ 32-byte SHA-256 domain-binding prefixes when present.
 * @param {Buffer} encryptedBuf
 * @param {string} hostKey
 * @returns {{ value: string | null, isV11: boolean }}
 */
function decryptBraveCookieValue(encryptedBuf, hostKey) {
  if (!Buffer.isBuffer(encryptedBuf) || encryptedBuf.length < 3) {
    return { value: null, isV11: false };
  }
  const prefix = encryptedBuf.subarray(0, 3).toString("utf8");
  if (prefix === "v11") {
    return { value: null, isV11: true };
  }
  if (prefix !== "v10") {
    return { value: null, isV11: false };
  }

  try {
    const key = crypto.pbkdf2Sync("peanuts", "saltysalt", 1, 16, "sha1");
    const iv = Buffer.alloc(16, " ");
    const decipher = crypto.createDecipheriv("aes-128-cbc", key, iv);
    let decrypted = Buffer.concat([decipher.update(encryptedBuf.subarray(3)), decipher.final()]);

    // Chromium 130+ (cookies DB version >= 24) prepends SHA256(host_key) before the cookie value.
    if (decrypted.length >= 32 && hostKey) {
      const hostHash = crypto.createHash("sha256").update(String(hostKey)).digest();
      if (decrypted.subarray(0, 32).equals(hostHash)) {
        decrypted = decrypted.subarray(32);
      }
    }

    return { value: decrypted.toString("utf8"), isV11: false };
  } catch (_) {
    return { value: null, isV11: false };
  }
}

/**
 * Asynchronously reads and decrypts Facebook/Messenger cookies from Brave's SQLite DB
 * without launching Chromium/Brave or blocking the Node.js event loop.
 * @param {string} profileDir
 * @param {string} userDataDir
 * @param {{ cookieDbPath?: string, vaultPath?: string }} [options]
 */
async function extractOfflineBraveCookiesAsync(profileDir, userDataDir, options = {}) {
  const candidates = [];
  if (options.cookieDbPath) {
    candidates.push(path.resolve(options.cookieDbPath));
  } else if (userDataDir && profileDir) {
    candidates.push(path.join(userDataDir, profileDir, "Cookies"));
    candidates.push(path.join(userDataDir, profileDir, "Network", "Cookies"));
  }

  const sourceDbPath = candidates.find((p) => fs.existsSync(p));
  if (!sourceDbPath) {
    return { cookies: [], hasV11KeyringCookies: false, hasSession: false, sourceFound: false };
  }

  const stamp = `${process.pid}_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
  const tmpBase = path.join(os.tmpdir(), `fb_cookies_${stamp}.db`);
  const tempFilesToClean = [tmpBase];
  let db = null;

  try {
    fs.copyFileSync(sourceDbPath, tmpBase);
    for (const suffix of ["-wal", "-shm"]) {
      const auxSrc = `${sourceDbPath}${suffix}`;
      if (fs.existsSync(auxSrc)) {
        const auxTmp = `${tmpBase}${suffix}`;
        fs.copyFileSync(auxSrc, auxTmp);
        tempFilesToClean.push(auxTmp);
      }
    }

    db = await openSqliteReadOnlyAsync(tmpBase);
    const rows = await sqliteAllAsync(
      db,
      `SELECT name, encrypted_value, value, host_key, path, expires_utc
       FROM cookies
       WHERE host_key LIKE '%facebook.com%' OR host_key LIKE '%messenger.com%'`
    );

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const cookies = [];
    let hasV11KeyringCookies = false;

    for (const row of rows) {
      const name = String(row.name || "").trim();
      const hostKey = String(row.host_key || "").trim().toLowerCase();
      if (!name || !hostKey) continue;

      let value = typeof row.value === "string" && row.value.length > 0 ? row.value : "";
      if (!value && row.encrypted_value) {
        const encBuf = Buffer.isBuffer(row.encrypted_value)
          ? row.encrypted_value
          : Buffer.from(row.encrypted_value);
        const decRes = decryptBraveCookieValue(encBuf, hostKey);
        if (decRes.isV11) hasV11KeyringCookies = true;
        if (decRes.value) value = decRes.value;
      }

      if (!deviceVault.isValidCookieValue(value)) continue;

      const expiresUtc = Number(row.expires_utc || 0);
      let expiresDateMs = nowMs + 180 * 86400000;
      if (expiresUtc > 0) {
        const unixMs = expiresUtc / 1000 - WINDOWS_EPOCH_OFFSET_MS;
        if (unixMs <= nowMs) continue;
        expiresDateMs = unixMs;
      }

      cookies.push({
        key: name,
        value,
        domain: hostKey.startsWith(".") ? hostKey.slice(1) : hostKey,
        path: String(row.path || "/") || "/",
        hostOnly: !hostKey.startsWith("."),
        creation: nowIso,
        lastAccessed: nowIso,
        expires: new Date(expiresDateMs).toUTCString(),
      });
    }

    const hasCUser = cookies.some((c) => c.key === "c_user" || c.key === "i_user");
    const hasXs = cookies.some((c) => c.key === "xs" && c.value.length > 5);

    if (cookies.length > 0) {
      deviceVault.harvestDeviceCookies(profileDir, cookies, {}, options.vaultPath);
    }

    return {
      cookies,
      hasV11KeyringCookies,
      hasSession: hasCUser && hasXs,
      sourceFound: true,
    };
  } catch (err) {
    return {
      cookies: [],
      hasV11KeyringCookies: false,
      hasSession: false,
      sourceFound: true,
      error: err.message,
    };
  } finally {
    await closeSqliteAsync(db);
    for (const f of tempFilesToClean) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch (_) {}
    }
  }
}

/**
 * Extracts `fb_dtsg`, `lsd`, and `jazoest` tokens from Facebook HTML responses.
 * @param {string} html
 * @returns {{ fb_dtsg: string, lsd: string, jazoest: string }}
 */
function extractHiddenTokens(html) {
  const body = String(html || "");
  let fbDtsg = "";
  const dtsgPatterns = [
    /\["DTSGInitData",\[\],\{"token":"([^"]+)"/,
    /"dtsg":\{"token":"([^"]+)"/,
    /name="fb_dtsg"\s+value="([^"]+)"/,
    /value="([^"]+)"\s+name="fb_dtsg"/,
  ];
  for (const re of dtsgPatterns) {
    const m = body.match(re);
    if (m && m[1]) {
      fbDtsg = m[1];
      break;
    }
  }

  let lsd = "";
  const lsdPatterns = [
    /\["LSD",\[\],\{"token":"([^"]+)"\}/,
    /name="lsd"\s+value="([^"]+)"/,
    /value="([^"]+)"\s+name="lsd"/,
  ];
  for (const re of lsdPatterns) {
    const m = body.match(re);
    if (m && m[1]) {
      lsd = m[1];
      break;
    }
  }

  let jazoest = "";
  const jazoestMatch =
    body.match(/name="jazoest"\s+value="([^"]+)"/) ||
    body.match(/value="([^"]+)"\s+name="jazoest"/) ||
    body.match(/jazoest=(\d+)/);
  if (jazoestMatch && jazoestMatch[1]) {
    jazoest = jazoestMatch[1];
  } else if (fbDtsg) {
    jazoest = "2";
    for (let i = 0; i < fbDtsg.length; i++) {
      jazoest += fbDtsg.charCodeAt(i);
    }
  }

  return { fb_dtsg: fbDtsg, lsd, jazoest };
}

/**
 * Classifies CAPTCHA, Hard Checkpoint (`956`/`282`), or Soft Scraping Warning (`601051028565049`).
 * @param {string} url
 * @param {string} html
 */
function detectSecurityBlock(url, html) {
  const currentUrl = String(url || "");
  const body = String(html || "");

  if (
    currentUrl.includes("601051028565049") ||
    (currentUrl.includes("/checkpoint") &&
      (body.includes("FBScrapingWarningMutation") || body.includes("6339492849481770")))
  ) {
    return { blocked: true, type: "scraping_warning_601" };
  }

  const hasCaptchaUrl = /recaptcha|arkose|funcaptcha|\/captcha\b|security_check/i.test(currentUrl);
  const hasCaptchaDom =
    /<iframe[^>]+src=["'][^"']*(?:recaptcha|captcha|arkose|funcaptcha)/i.test(body) ||
    /g-recaptcha|captcha_persist_data|arkose-enforcement/i.test(body) ||
    /I'm not a robot|Tôi không phải là người máy|verify you're a human|Complete a challenge to verify/i.test(
      body
    );

  if (hasCaptchaUrl || hasCaptchaDom) {
    return { blocked: true, type: "captcha" };
  }

  const isHardCpUrl =
    currentUrl.includes("828281030927956") ||
    currentUrl.includes("1501092823525282") ||
    /\/disabled\b|\/account_status\b/i.test(currentUrl);
  const isHardCpText =
    /We locked your account|Tài khoản của bạn đã bị khóa|We suspended your account|Upload a video selfie|Tải lên video selfie|Your account has been disabled|Tài khoản của bạn đã bị vô hiệu hóa|Confirm your identity|Xác nhận danh tính/i.test(
      body
    );

  if (isHardCpUrl || isHardCpText) {
    return { blocked: true, type: "checkpoint" };
  }

  return { blocked: false, type: null };
}

/**
 * Dismisses Meta's automated-behavior soft warning (`601051028565049`) over TLS GraphQL.
 */
async function solveScrapingWarning601(client, jar, html, uid) {
  const tokens = extractHiddenTokens(html);
  if (!tokens.fb_dtsg || !uid) {
    return { dismissed: false, reason: "missing_dtsg_or_uid" };
  }

  const form = {
    av: uid,
    fb_dtsg: tokens.fb_dtsg,
    jazoest: tokens.jazoest,
    lsd: tokens.lsd,
    fb_api_caller_class: "RelayModern",
    fb_api_req_friendly_name: "FBScrapingWarningMutation",
    variables: "{}",
    server_timestamps: "true",
    doc_id: "6339492849481770",
  };

  await client.request("https://www.facebook.com/api/graphql/", {
    method: "POST",
    form,
    jar,
    mode: "cors",
    referer: "https://www.facebook.com/checkpoint/601051028565049/",
  });

  const followRes = await client.request("https://www.facebook.com/", {
    method: "GET",
    jar,
    mode: "navigate",
    referer: "https://www.facebook.com/checkpoint/601051028565049/",
  });

  return { dismissed: true, response: followRes };
}

function getAppstateFilePath(profileName) {
  return path.resolve(BOT_ROOT, "runtime", "appstates", `appstate_${profileName}.json`);
}

function readCandidateAppstate(profileName, customAppstatePath) {
  const targetPath = customAppstatePath
    ? path.resolve(customAppstatePath)
    : getAppstateFilePath(profileName);
  if (!fs.existsSync(targetPath)) {
    return { exists: false, cookies: null };
  }
  try {
    const raw = fs.readFileSync(targetPath, "utf8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return { exists: true, cookies: null };
    }
    if (typeof parsed[0] === "string") {
      return { exists: true, encrypted: true, cookies: null };
    }
    return { exists: true, cookies: parsed };
  } catch (_) {
    return { exists: true, cookies: null };
  }
}

/**
 * Probes Meta over HTTP/2 + Chrome TLS using existing cookies, harvests refreshed
 * `Set-Cookie` tokens (`xs`, `fr`, `datr`, `sb`), and auto-dismisses soft checkpoint 601.
 * @param {string} profileName
 * @param {Array<Record<string, any>> | null} [candidateCookies]
 * @param {{ appstatePath?: string, vaultPath?: string, timeoutMs?: number, client?: any }} [options]
 */
async function probeAndRefreshAppState(profileName, candidateCookies = null, options = {}) {
  let cookiesToTest = Array.isArray(candidateCookies) ? candidateCookies : null;
  if (!cookiesToTest) {
    const disk = readCandidateAppstate(profileName, options.appstatePath);
    if (!disk.exists || !disk.cookies) {
      return {
        ok: false,
        status: disk.encrypted ? "encrypted_appstate" : "missing_appstate",
      };
    }
    cookiesToTest = disk.cookies;
  }

  // Always preserve trusted device cookies BEFORE sending any network request.
  const fp = deviceVault.harvestDeviceCookies(profileName, cookiesToTest, {}, options.vaultPath);

  const jar = new FbCookieJar(deviceVault.buildSeedCookiesForLogin(profileName, options.vaultPath));
  jar.importAppState(cookiesToTest);

  const client =
    options.client ||
    createFbTlsClient({
      userAgent: fp.userAgent,
      timeoutMs: options.timeoutMs || 15000,
    });

  let res;
  try {
    res = await client.request("https://www.facebook.com/", {
      method: "GET",
      jar,
      mode: "navigate",
    });
  } catch (err) {
    return { ok: false, status: "network_error", error: err.message };
  }

  if (res.status >= 500 || res.status === 429) {
    return {
      ok: false,
      status: "network_error",
      error: `HTTP ${res.status}`,
    };
  }

  let block = detectSecurityBlock(res.url, res.body);
  if (block.type === "scraping_warning_601") {
    const uidGuess = jar.getCookieValue("i_user") || jar.getCookieValue("c_user") || fp.uid;
    try {
      const solved = await solveScrapingWarning601(client, jar, res.body, uidGuess);
      if (solved.dismissed && solved.response) {
        res = solved.response;
        block = detectSecurityBlock(res.url, res.body);
      }
    } catch (_) {}
  }

  if (block.blocked) {
    deviceVault.harvestDeviceCookies(profileName, jar.exportAppState(), {}, options.vaultPath);
    return {
      ok: false,
      status: block.type === "scraping_warning_601" ? "checkpoint" : block.type,
      url: res.url,
    };
  }

  const uid = jar.getCookieValue("i_user") || jar.getCookieValue("c_user");
  const xs = jar.getCookieValue("xs");
  const isLoginOrCpUrl = /\/login|\/checkpoint|\/disabled|\/account_status|two_step_verification/i.test(
    res.url || ""
  );
  const tokens = extractHiddenTokens(res.body);
  const hasSessionMarker =
    Boolean(tokens.fb_dtsg) ||
    /MqttWebConfig|iris_seq_id|irisSeqID|MPageLoadClientMetrics/i.test(res.body || "");
  const isZeroUserHtml = /"USER_ID":"0"/.test(res.body || "") && !tokens.fb_dtsg;

  if (uid && xs && xs.length > 5 && !isLoginOrCpUrl && hasSessionMarker && !isZeroUserHtml) {
    const appState = jar.exportAppState();
    deviceVault.harvestDeviceCookies(
      profileName,
      appState,
      { userAgent: client.userAgent, uid },
      options.vaultPath
    );
    return {
      ok: true,
      status: "alive",
      uid,
      appState,
      fb_dtsg: tokens.fb_dtsg || null,
      jazoest: tokens.jazoest || null,
      url: res.url,
    };
  }

  deviceVault.harvestDeviceCookies(profileName, jar.exportAppState(), {}, options.vaultPath);
  return {
    ok: false,
    status: "logged_out",
    url: res.url,
  };
}

function extractEncryptionConfig(html) {
  const body = String(html || "");

  // 1. Classic Facebook Web Login encryption config (camelCase)
  const m1 = body.match(/"keyId"\s*:\s*"?(\d+)"?[^}]{0,120}"publicKey"\s*:\s*"([0-9a-fA-F]{64})"/);
  if (m1) return { keyId: parseInt(m1[1], 10), publicKey: m1[2] };

  const m2 = body.match(/"publicKey"\s*:\s*"([0-9a-fA-F]{64})"[^}]{0,120}"keyId"\s*:\s*"?(\d+)"?/);
  if (m2) return { keyId: parseInt(m2[2], 10), publicKey: m2[1] };

  // 2. Facebook CAA Feta / Comet Login encryption config (snake_case)
  // Scoped strictly to Facebook CAA blocks so InstagramPasswordEncryption is never picked by mistake.
  const caa1 = body.match(
    /"(?:caa_password_encryption_data|password_encryption)"\s*:\s*\{\s*"encryption_data"\s*:\s*\{[^}]{0,160}"key_id"\s*:\s*"?(\d+)"?[^}]{0,120}"public_key"\s*:\s*"([0-9a-fA-F]{64})"/
  );
  if (caa1) return { keyId: parseInt(caa1[1], 10), publicKey: caa1[2] };

  const caa2 = body.match(
    /"(?:caa_password_encryption_data|password_encryption)"\s*:\s*\{\s*"encryption_data"\s*:\s*\{[^}]{0,160}"public_key"\s*:\s*"([0-9a-fA-F]{64})"[^}]{0,120}"key_id"\s*:\s*"?(\d+)"?/
  );
  if (caa2) return { keyId: parseInt(caa2[2], 10), publicKey: caa2[1] };

  return null;
}

/**
 * Checks whether a local Chromium/Brave SQLite Cookies DB exists for the given profile.
 * Helps avoid spawning redundant child processes on headless VPS servers with no Brave installed.
 */
function hasLocalBraveCookieDb(profileName) {
  const prof = String(profileName || "Default").trim() || "Default";
  const home = os.homedir();
  const baseDirs = [];
  if (process.env.CHROME_PROFILE_PATH) baseDirs.push(path.resolve(process.env.CHROME_PROFILE_PATH));
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    baseDirs.push(path.join(localAppData, "BraveSoftware", "Brave-Browser", "User Data"));
  } else if (process.platform === "darwin") {
    baseDirs.push(path.join(home, "Library", "Application Support", "BraveSoftware", "Brave-Browser"));
  } else {
    baseDirs.push(path.join(home, ".config", "BraveSoftware", "Brave-Browser"));
  }

  for (const dir of baseDirs) {
    if (
      fs.existsSync(path.join(dir, prof, "Cookies")) ||
      fs.existsSync(path.join(dir, prof, "Network", "Cookies"))
    ) {
      return true;
    }
  }
  return false;
}

function extractJsCookiesFromHtml(html, jar) {
  const body = String(html || "");
  const matches = body.matchAll(/\["_js_([a-zA-Z0-9_]+)","([^"]+)"(?:,\d+,\d+)?,"([^"]*)"/g);
  for (const m of matches) {
    const name = m[1];
    const value = m[2];
    const cookiePath = m[3] || "/";
    if (name && deviceVault.isValidCookieValue(value)) {
      jar.setFromHeader(
        `${name}=${value}; Domain=.facebook.com; Path=${cookiePath}; Secure`,
        "https://www.facebook.com/"
      );
    }
  }
}

function parseFormInputs(html, selectorList) {
  const $ = cheerio.load(String(html || ""));
  let formEl = null;
  for (const sel of selectorList) {
    const candidate = $(sel).first();
    if (candidate.length > 0) {
      formEl = candidate;
      break;
    }
  }
  const scope = formEl && formEl.length > 0 ? formEl : $("form").first();
  const action = scope.attr("action") || "";
  const form = {};
  scope.find("input").each((_, el) => {
    const name = $(el).attr("name");
    const val = $(el).attr("value");
    if (name && val !== undefined && val !== "") {
      form[name] = val;
    }
  });
  return { action, form, $ };
}

/**
 * Performs lightweight Tier-2 HTTP/2 + TLS login using `#PWD_BROWSER:5` encryption
 * and classic TOTP 2FA submission with strict per-profile circuit-breaker cooldown.
 */
async function httpReLoginWith2FA(profileName, creds = {}, options = {}) {
  const email = String(creds.email || "").trim();
  const password = String(creds.password || "");
  if (!email || !password) {
    return { ok: false, status: "missing_credentials" };
  }

  const gate = deviceVault.canAttemptHttpLogin(profileName, options.cooldownMs, options.vaultPath);
  if (!gate.allowed) {
    return {
      ok: false,
      status: "cooldown",
      remainMs: gate.remainMs,
    };
  }

  deviceVault.recordHttpLoginAttempt(profileName, "started", options.vaultPath);

  const fp = deviceVault.getProfileFingerprint(profileName, options.vaultPath);
  const jar = new FbCookieJar(deviceVault.buildSeedCookiesForLogin(profileName, options.vaultPath));
  const client =
    options.client ||
    createFbTlsClient({
      userAgent: fp.userAgent,
      timeoutMs: options.timeoutMs || 15000,
    });

  try {
    const loginPageRes = await client.request("https://www.facebook.com/login/", {
      method: "GET",
      jar,
      mode: "navigate",
    });

    const preBlock = detectSecurityBlock(loginPageRes.url, loginPageRes.body);
    if (preBlock.blocked) {
      deviceVault.recordHttpLoginAttempt(profileName, preBlock.type, options.vaultPath);
      return { ok: false, status: preBlock.type, url: loginPageRes.url };
    }

    extractJsCookiesFromHtml(loginPageRes.body, jar);
    const encCfg = extractEncryptionConfig(loginPageRes.body);
    if (!encCfg) {
      deviceVault.recordHttpLoginAttempt(profileName, "unsupported_login_flow", options.vaultPath);
      return { ok: false, status: "unsupported_login_flow", url: loginPageRes.url };
    }

    const { action, form } = parseFormInputs(loginPageRes.body, [
      "#login_form",
      'form[action*="/login"]',
    ]);
    const tokens = extractHiddenTokens(loginPageRes.body);
    if (tokens.lsd && !form.lsd) form.lsd = tokens.lsd;
    if (tokens.jazoest && !form.jazoest) form.jazoest = tokens.jazoest;

    form.email = email;
    form.encpass = await encryptFacebookPassword(encCfg.keyId, encCfg.publicKey, password);
    delete form.pass;
    form.lgndim = Buffer.from(
      JSON.stringify({ w: 1440, h: 900, aw: 1440, ah: 850, c: 24 })
    ).toString("base64");
    form.lgnjs = String(Math.floor(Date.now() / 1000));
    form.locale = fp.locale || "vi_VN";
    form.timezone = "-420";
    form.default_persistent = "1";

    const postUrl = action
      ? new URL(action, loginPageRes.url).toString()
      : "https://www.facebook.com/login/device-based/regular/login/?login_attempt=1&lwv=110";

    let curRes = await client.request(postUrl, {
      method: "POST",
      form,
      jar,
      mode: "navigate",
      referer: loginPageRes.url,
    });

    const postBlock = detectSecurityBlock(curRes.url, curRes.body);
    if (postBlock.blocked) {
      deviceVault.harvestDeviceCookies(profileName, jar.exportAppState(), {}, options.vaultPath);
      deviceVault.recordHttpLoginAttempt(profileName, postBlock.type, options.vaultPath);
      return { ok: false, status: postBlock.type, url: curRes.url };
    }

    const isInvalidCreds =
      (curRes.url.includes("/login") &&
        /incorrect|wrong password|invalid password|mật khẩu.*không đúng|không chính xác|login_error/i.test(
          curRes.body || ""
        )) ||
      curRes.url.includes("login/identify");
    if (isInvalidCreds) {
      deviceVault.harvestDeviceCookies(profileName, jar.exportAppState(), {}, options.vaultPath);
      deviceVault.recordHttpLoginAttempt(profileName, "invalid_credentials", options.vaultPath);
      return { ok: false, status: "invalid_credentials", url: curRes.url };
    }

    if (
      jar.getCookieValue("c_user") &&
      jar.getCookieValue("xs") &&
      !/\/checkpoint|two_step_verification|two_factor/i.test(curRes.url)
    ) {
      const verified = await probeAndRefreshAppState(profileName, jar.exportAppState(), {
        ...options,
        client,
      });
      if (verified.ok) {
        deviceVault.recordHttpLoginAttempt(profileName, "success", options.vaultPath);
        return { ...verified, status: "relogged_in" };
      }
    }

    // Classic HTML /checkpoint/ 2FA form handling
    const hasClassic2FA =
      curRes.url.includes("/checkpoint") &&
      (/name="approvals_code"|id="approvals_code"|name="name_action_selected"/i.test(
        curRes.body || ""
      ));

    if (hasClassic2FA) {
      const secret = String(creds.twoFactorSecret || "").replace(/\s+/g, "");
      if (/name="approvals_code"|id="approvals_code"/i.test(curRes.body || "")) {
        if (!secret) {
          deviceVault.recordHttpLoginAttempt(profileName, "missing_2fa_secret", options.vaultPath);
          return { ok: false, status: "missing_2fa_secret", url: curRes.url };
        }
        const code2FA = totp(secret);
        const cpParsed = parseFormInputs(curRes.body, ['form[action*="checkpoint"]', "form"]);
        const cpForm = { ...cpParsed.form };
        cpForm.approvals_code = code2FA;
        cpForm["submit[Continue]"] = cpParsed.$("#checkpointSubmitButton").text().trim() || "Continue";
        const cpUrl = cpParsed.action
          ? new URL(cpParsed.action, curRes.url).toString()
          : "https://www.facebook.com/checkpoint/?next=https%3A%2F%2Fwww.facebook.com%2Fhome.php";

        curRes = await client.request(cpUrl, {
          method: "POST",
          form: cpForm,
          jar,
          mode: "navigate",
          referer: curRes.url,
        });

        const afterCodeBlock = detectSecurityBlock(curRes.url, curRes.body);
        if (afterCodeBlock.blocked) {
          deviceVault.recordHttpLoginAttempt(profileName, afterCodeBlock.type, options.vaultPath);
          return { ok: false, status: afterCodeBlock.type, url: curRes.url };
        }
      }

      for (let step = 0; step < 3; step++) {
        if (
          jar.getCookieValue("c_user") &&
          jar.getCookieValue("xs") &&
          !/\/checkpoint/i.test(curRes.url)
        ) {
          break;
        }
        if (/name="approvals_code"|id="approvals_code"/i.test(curRes.body || "")) {
          deviceVault.recordHttpLoginAttempt(profileName, "invalid_2fa_code", options.vaultPath);
          return { ok: false, status: "invalid_2fa_code", url: curRes.url };
        }

        const stepParsed = parseFormInputs(curRes.body, ['form[action*="checkpoint"]', "form"]);
        const stepForm = { ...stepParsed.form };
        delete stepForm.approvals_code;
        delete stepForm.no_fido;

        if (/Review Recent Login|Suspicious Login Attempt|Đây có phải bạn không/i.test(curRes.body || "")) {
          stepForm["submit[This was me]"] = "This was me";
        } else if (/name_action_selected|save_device/i.test(curRes.body || "")) {
          stepForm.name_action_selected = "save_device";
          stepForm["submit[Continue]"] =
            stepParsed.$("#checkpointSubmitButton").text().trim() || "Continue";
        } else {
          break;
        }

        const stepUrl = stepParsed.action
          ? new URL(stepParsed.action, curRes.url).toString()
          : "https://www.facebook.com/checkpoint/?next=https%3A%2F%2Fwww.facebook.com%2Fhome.php";

        curRes = await client.request(stepUrl, {
          method: "POST",
          form: stepForm,
          jar,
          mode: "navigate",
          referer: curRes.url,
        });

        const stepBlock = detectSecurityBlock(curRes.url, curRes.body);
        if (stepBlock.blocked) {
          deviceVault.recordHttpLoginAttempt(profileName, stepBlock.type, options.vaultPath);
          return { ok: false, status: stepBlock.type, url: curRes.url };
        }
      }

      const verified2FA = await probeAndRefreshAppState(profileName, jar.exportAppState(), {
        ...options,
        client,
      });
      if (verified2FA.ok) {
        deviceVault.recordHttpLoginAttempt(profileName, "success_2fa", options.vaultPath);
        return { ...verified2FA, status: "relogged_in_2fa" };
      }
    }

    deviceVault.harvestDeviceCookies(profileName, jar.exportAppState(), {}, options.vaultPath);
    deviceVault.recordHttpLoginAttempt(profileName, "unsupported_2fa_challenge", options.vaultPath);
    return {
      ok: false,
      status: "unsupported_2fa_challenge",
      url: curRes.url,
    };
  } catch (err) {
    deviceVault.harvestDeviceCookies(profileName, jar.exportAppState(), {}, options.vaultPath);
    deviceVault.recordHttpLoginAttempt(profileName, "network_error", options.vaultPath);
    return {
      ok: false,
      status: "network_error",
      error: err.message,
    };
  }
}

module.exports = {
  BOT_ROOT,
  encryptFacebookPassword,
  decryptBraveCookieValue,
  extractOfflineBraveCookiesAsync,
  extractEncryptionConfig,
  hasLocalBraveCookieDb,
  extractHiddenTokens,
  detectSecurityBlock,
  solveScrapingWarning601,
  probeAndRefreshAppState,
  httpReLoginWith2FA,
  getAppstateFilePath,
};
