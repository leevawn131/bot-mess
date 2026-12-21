"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { threadId } = require("worker_threads");

const BOT_ROOT = path.resolve(__dirname, "../..");
const DEFAULT_VAULT_PATH = path.resolve(BOT_ROOT, "runtime", "device_fingerprints.json");
const DEFAULT_LINUX_CHROME_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const DEFAULT_HTTP_LOGIN_COOLDOWN_MS = 30 * 60 * 1000;
const DEVICE_COOKIE_KEYS = new Set(["datr", "sb", "wd", "locale"]);

/**
 * Normalizes a Brave/bot profile name for consistent vault lookup.
 * @param {string | null | undefined} profileName
 * @returns {string}
 */
function normalizeProfileName(profileName) {
  const trimmed = String(profileName || "").trim();
  return trimmed || "Default";
}

/**
 * Resolves the device vault path safely, defaulting to `<BOT_ROOT>/runtime/device_fingerprints.json`.
 * @param {string} [customVaultPath]
 * @returns {string}
 */
function resolveVaultPath(customVaultPath) {
  if (typeof customVaultPath === "string" && customVaultPath.trim()) {
    return path.resolve(customVaultPath);
  }
  return DEFAULT_VAULT_PATH;
}

/**
 * Checks whether a cookie value is usable and not marked deleted/expired.
 * @param {any} value
 * @returns {boolean}
 */
function isValidCookieValue(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  const upper = trimmed.toUpperCase();
  return trimmed !== "deleted" && upper !== "EXPIRED" && upper !== "DELETED";
}

/**
 * Loads the persisted device vault JSON safely.
 * @param {string} [vaultPath]
 * @returns {Record<string, any>}
 */
function loadVault(vaultPath) {
  const targetPath = resolveVaultPath(vaultPath);
  try {
    if (!fs.existsSync(targetPath)) return {};
    const raw = fs.readFileSync(targetPath, "utf8");
    if (!raw || !raw.trim()) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (_) {
    return {};
  }
}

/**
 * Atomically writes the device vault JSON to disk using a unique temp file + rename.
 * @param {Record<string, any>} data
 * @param {string} [vaultPath]
 */
function saveVaultAtomic(data, vaultPath) {
  const targetPath = resolveVaultPath(vaultPath);
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const suffix = `${process.pid}.${threadId}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`;
  const tmpPath = `${targetPath}.${suffix}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(data || {}, null, 2), "utf8");
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch (_) {}
    throw err;
  }
}

function createDefaultEntry() {
  return {
    datr: "",
    sb: "",
    wd: "1440x900",
    locale: "vi_VN",
    userAgent: DEFAULT_LINUX_CHROME_UA,
    mqttGuid: "",
    uid: null,
    lastHttpLoginAt: 0,
    lastLoginOutcome: null,
    updatedAt: null,
  };
}

/**
 * Generates or returns a stable per-profile UUID v4 for MQTT `cid` / `d` device identity
 * so restarts and reconnects never rotate the device GUID on Facebook MQTT.
 * @param {string} profileName
 * @param {string} [vaultPath]
 * @returns {string}
 */
function getOrCreateMqttGuid(profileName, vaultPath) {
  const key = normalizeProfileName(profileName);
  const vault = loadVault(vaultPath);
  const existing = vault[key] && typeof vault[key] === "object" ? vault[key] : null;
  if (existing && typeof existing.mqttGuid === "string" && /^[0-9a-f-]{32,40}$/i.test(existing.mqttGuid.trim())) {
    return existing.mqttGuid.trim();
  }
  const guid = typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = crypto.randomBytes(1)[0] % 16;
        const v = c === "x" ? r : (r & 0x3) | 0x8;
        return v.toString(16);
      });
  const entry = {
    ...createDefaultEntry(),
    ...(existing || {}),
    mqttGuid: guid,
    updatedAt: new Date().toISOString(),
  };
  vault[key] = entry;
  saveVaultAtomic(vault, vaultPath);
  return guid;
}

/**
 * Returns the stored device fingerprint & cooldown state for a profile.
 * @param {string} profileName
 * @param {string} [vaultPath]
 */
function getProfileFingerprint(profileName, vaultPath) {
  const key = normalizeProfileName(profileName);
  const vault = loadVault(vaultPath);
  const existing = vault[key] && typeof vault[key] === "object" ? vault[key] : {};
  return {
    ...createDefaultEntry(),
    ...existing,
    userAgent:
      typeof existing.userAgent === "string" && existing.userAgent.trim()
        ? existing.userAgent
        : DEFAULT_LINUX_CHROME_UA,
  };
}

/**
 * Extracts and preserves trusted device cookies (`datr`, `sb`, `wd`, `locale`, `uid`)
 * without overwriting existing valid `datr`/`sb` values with missing or deleted entries.
 * @param {string} profileName
 * @param {Array<Record<string, any>>} cookiesList
 * @param {{ userAgent?: string, uid?: string }} [extraMeta]
 * @param {string} [vaultPath]
 */
function harvestDeviceCookies(profileName, cookiesList, extraMeta = {}, vaultPath) {
  const key = normalizeProfileName(profileName);
  const vault = loadVault(vaultPath);
  const entry = {
    ...createDefaultEntry(),
    ...(vault[key] && typeof vault[key] === "object" ? vault[key] : {}),
  };

  let cUserVal = null;
  let iUserVal = null;

  if (Array.isArray(cookiesList)) {
    for (const cookie of cookiesList) {
      if (!cookie || typeof cookie !== "object") continue;
      const name = String(cookie.key || cookie.name || "").trim();
      const value = typeof cookie.value === "string" ? cookie.value : String(cookie.value ?? "");
      if (!name || !isValidCookieValue(value)) continue;

      if (DEVICE_COOKIE_KEYS.has(name)) {
        entry[name] = value;
      } else if (name === "c_user") {
        cUserVal = value;
      } else if (name === "i_user") {
        iUserVal = value;
      }
    }
  }

  const resolvedUid = extraMeta?.uid || iUserVal || cUserVal;
  if (resolvedUid && isValidCookieValue(String(resolvedUid))) {
    entry.uid = String(resolvedUid);
  }
  if (extraMeta && typeof extraMeta.userAgent === "string" && extraMeta.userAgent.trim()) {
    entry.userAgent = extraMeta.userAgent.trim();
  } else if (!entry.userAgent) {
    entry.userAgent = DEFAULT_LINUX_CHROME_UA;
  }

  entry.updatedAt = new Date().toISOString();
  vault[key] = entry;
  saveVaultAtomic(vault, vaultPath);
  return entry;
}

/**
 * Builds FCA-compatible seed cookies (`datr`, `sb`, `wd`, `locale`) from the vault
 * so HTTP re-login preserves trusted device identity.
 * @param {string} profileName
 * @param {string} [vaultPath]
 * @returns {Array<Record<string, any>>}
 */
function buildSeedCookiesForLogin(profileName, vaultPath) {
  const entry = getProfileFingerprint(profileName, vaultPath);
  const nowIso = new Date().toISOString();
  const expiresUtc = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toUTCString();
  const seeds = [];

  for (const cookieName of ["datr", "sb", "wd", "locale"]) {
    const val = entry[cookieName];
    if (!isValidCookieValue(val)) continue;
    seeds.push({
      key: cookieName,
      value: val,
      domain: "facebook.com",
      path: "/",
      hostOnly: false,
      creation: nowIso,
      lastAccessed: nowIso,
      expires: expiresUtc,
    });
  }
  return seeds;
}

/**
 * Checks whether an HTTP re-login attempt is permitted under the per-profile cooldown.
 * @param {string} profileName
 * @param {number} [cooldownMs]
 * @param {string} [vaultPath]
 */
function canAttemptHttpLogin(profileName, cooldownMs = DEFAULT_HTTP_LOGIN_COOLDOWN_MS, vaultPath) {
  const entry = getProfileFingerprint(profileName, vaultPath);
  const lastAttemptAt = Number(entry.lastHttpLoginAt || 0);
  const elapsed = Date.now() - lastAttemptAt;
  const remainMs = lastAttemptAt > 0 ? Math.max(0, cooldownMs - elapsed) : 0;
  return {
    allowed: lastAttemptAt <= 0 || elapsed >= cooldownMs,
    remainMs,
    lastAttemptAt,
  };
}

/**
 * Records an HTTP re-login attempt timestamp and outcome to enforce the circuit breaker.
 * @param {string} profileName
 * @param {string} outcome
 * @param {string} [vaultPath]
 */
function recordHttpLoginAttempt(profileName, outcome, vaultPath) {
  const key = normalizeProfileName(profileName);
  const vault = loadVault(vaultPath);
  const entry = {
    ...createDefaultEntry(),
    ...(vault[key] && typeof vault[key] === "object" ? vault[key] : {}),
  };
  entry.lastHttpLoginAt = Date.now();
  entry.lastLoginOutcome = String(outcome || "unknown");
  entry.updatedAt = new Date().toISOString();
  vault[key] = entry;
  saveVaultAtomic(vault, vaultPath);
  return entry;
}

module.exports = {
  BOT_ROOT,
  DEFAULT_VAULT_PATH,
  DEFAULT_LINUX_CHROME_UA,
  DEFAULT_HTTP_LOGIN_COOLDOWN_MS,
  isValidCookieValue,
  loadVault,
  saveVaultAtomic,
  getProfileFingerprint,
  getOrCreateMqttGuid,
  harvestDeviceCookies,
  buildSeedCookiesForLogin,
  canAttemptHttpLogin,
  recordHttpLoginAttempt,
};
