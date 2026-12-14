"use strict";

const { Impit } = require("impit");
const { DEFAULT_LINUX_CHROME_UA } = require("./deviceVault");

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const SUPPORTED_IMPIT_CHROME_VERSIONS = new Set([
  100, 101, 104, 107, 110, 116, 124, 125, 131, 136, 142, 151, 155, 156, 157,
]);

/**
 * Splits a potentially comma-joined `Set-Cookie` header string safely per RFC 6265
 * without breaking `Expires=Wed, 15 Dec 2027 12:00:00 GMT` date commas.
 * @param {string} headerValue
 * @returns {string[]}
 */
function splitCombinedSetCookieString(headerValue) {
  const str = String(headerValue || "");
  if (!str.trim()) return [];

  const result = [];
  let start = 0;
  let inQuotes = false;

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === '"' && str[i - 1] !== "\\") {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && ch === ",") {
      const remainder = str.slice(i + 1);
      // A new Set-Cookie entry starts with optional spaces + RFC-6265 token + '='
      if (/^\s*[!#$%&'*+\-.^_`|~0-9A-Za-z]+=/.test(remainder)) {
        const chunk = str.slice(start, i).trim();
        if (chunk) result.push(chunk);
        start = i + 1;
      }
    }
  }

  const tail = str.slice(start).trim();
  if (tail) result.push(tail);
  return result;
}

/**
 * Extracts all `Set-Cookie` header strings from Fetch `Headers`, plain objects, or arrays.
 * @param {any} headersObj
 * @returns {string[]}
 */
function splitSetCookieHeaders(headersObj) {
  if (!headersObj) return [];
  const rawList = [];

  if (typeof headersObj.getSetCookie === "function") {
    for (const item of headersObj.getSetCookie()) {
      if (item) rawList.push(String(item));
    }
  } else if (typeof headersObj.entries === "function") {
    for (const [key, val] of headersObj.entries()) {
      if (String(key).toLowerCase() === "set-cookie" && val) {
        rawList.push(String(val));
      }
    }
  } else if (typeof headersObj === "object") {
    for (const [key, val] of Object.entries(headersObj)) {
      if (String(key).toLowerCase() !== "set-cookie" || !val) continue;
      if (Array.isArray(val)) {
        for (const item of val) {
          if (item) rawList.push(String(item));
        }
      } else {
        rawList.push(String(val));
      }
    }
  }

  const cookies = [];
  for (const raw of rawList) {
    for (const splitItem of splitCombinedSetCookieString(raw)) {
      cookies.push(splitItem);
    }
  }
  return cookies;
}

function isFacebookOrMessengerDomain(normDomain) {
  return (
    normDomain === "facebook.com" ||
    normDomain.endsWith(".facebook.com") ||
    normDomain === "messenger.com" ||
    normDomain.endsWith(".messenger.com")
  );
}

function isDeletedCookieValue(value) {
  if (typeof value !== "string") return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  const upper = trimmed.toUpperCase();
  return trimmed === "deleted" || upper === "DELETED" || upper === "EXPIRED";
}

function parseExpirationMs(expiresAttr, maxAgeAttr) {
  if (maxAgeAttr !== undefined && maxAgeAttr !== null && maxAgeAttr !== "") {
    const sec = Number(maxAgeAttr);
    if (Number.isFinite(sec)) {
      return sec <= 0 ? 0 : Date.now() + sec * 1000;
    }
  }
  if (typeof expiresAttr === "string" && expiresAttr.trim()) {
    const parsed = Date.parse(expiresAttr.trim());
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  if (typeof expiresAttr === "number" && Number.isFinite(expiresAttr)) {
    return expiresAttr > 1e12 ? expiresAttr : expiresAttr * 1000;
  }
  return null;
}

/**
 * Lightweight RFC-6265 cookie jar compatible with FCA 8-field `appState` arrays.
 */
class FbCookieJar {
  constructor(initialCookies = []) {
    this.cookies = new Map();
    if (Array.isArray(initialCookies) && initialCookies.length > 0) {
      this.importAppState(initialCookies);
    }
  }

  _buildKey(normDomain, cookiePath, name) {
    return `${normDomain}|${cookiePath || "/"}|${name}`;
  }

  _deleteMatching(name, normDomain, cookiePath) {
    for (const [mapKey, entry] of this.cookies.entries()) {
      if (entry.key !== name) continue;
      const sameOrSubdomain =
        entry.domain === normDomain || entry.domain.endsWith(`.${normDomain}`);
      const samePath = !cookiePath || entry.path === cookiePath;
      if (sameOrSubdomain && samePath) {
        this.cookies.delete(mapKey);
      }
    }
  }

  /**
   * Imports an array of FCA or Playwright cookie objects into the jar.
   * @param {Array<Record<string, any>>} cookiesArray
   */
  importAppState(cookiesArray) {
    if (!Array.isArray(cookiesArray)) return;
    const now = Date.now();
    const nowIso = new Date(now).toISOString();

    for (const raw of cookiesArray) {
      if (!raw || typeof raw !== "object") continue;
      const name = String(raw.key || raw.name || "").trim();
      const value = typeof raw.value === "string" ? raw.value : String(raw.value ?? "");
      if (!name || isDeletedCookieValue(value)) continue;

      const rawDomain = String(raw.domain || "facebook.com").trim().toLowerCase();
      const hostOnly =
        typeof raw.hostOnly === "boolean" ? raw.hostOnly : !rawDomain.startsWith(".");
      const normDomain = rawDomain.replace(/^\./, "");
      const cookiePath = String(raw.path || "/").trim() || "/";
      const expiresMs = parseExpirationMs(raw.expires ?? raw.expirationDate, undefined);
      if (expiresMs !== null && expiresMs <= now) continue;

      const expiresStr =
        expiresMs !== null
          ? new Date(expiresMs).toUTCString()
          : new Date(now + 365 * 24 * 60 * 60 * 1000).toUTCString();

      const mapKey = this._buildKey(normDomain, cookiePath, name);
      this.cookies.delete(mapKey);
      this.cookies.set(mapKey, {
        key: name,
        value,
        domain: normDomain,
        path: cookiePath,
        hostOnly,
        creation: raw.creation || nowIso,
        lastAccessed: raw.lastAccessed || nowIso,
        expiresMs,
        expires: expiresStr,
      });
    }
  }

  /**
   * Parses a single `Set-Cookie` header and updates or deletes the cookie in the jar.
   * @param {string} setCookieStr
   * @param {string} requestUrl
   */
  setFromHeader(setCookieStr, requestUrl) {
    const raw = String(setCookieStr || "").trim();
    if (!raw) return false;

    const parts = raw.split(";");
    const firstPart = parts.shift();
    if (!firstPart) return false;

    const eqIdx = firstPart.indexOf("=");
    if (eqIdx <= 0) return false;

    const name = firstPart.slice(0, eqIdx).trim();
    const value = firstPart.slice(eqIdx + 1).trim();
    if (!name) return false;

    let reqHost = "www.facebook.com";
    try {
      reqHost = new URL(requestUrl).hostname.toLowerCase();
    } catch (_) {}

    let attrDomain = "";
    let attrPath = "/";
    let attrExpires = "";
    let attrMaxAge = undefined;

    for (const attr of parts) {
      const trimmed = attr.trim();
      if (!trimmed) continue;
      const aEq = trimmed.indexOf("=");
      const aKey = (aEq > -1 ? trimmed.slice(0, aEq) : trimmed).trim().toLowerCase();
      const aVal = aEq > -1 ? trimmed.slice(aEq + 1).trim() : "";

      if (aKey === "domain") attrDomain = aVal;
      else if (aKey === "path") attrPath = aVal || "/";
      else if (aKey === "expires") attrExpires = aVal;
      else if (aKey === "max-age") attrMaxAge = aVal;
    }

    let normDomain = reqHost;
    let hostOnly = true;
    if (attrDomain) {
      normDomain = attrDomain.replace(/^\./, "").toLowerCase();
      hostOnly = false;
      if (reqHost !== normDomain && !reqHost.endsWith(`.${normDomain}`)) {
        return false;
      }
    }

    const now = Date.now();
    const expiresMs = parseExpirationMs(attrExpires, attrMaxAge);
    const expired = expiresMs !== null && expiresMs <= now;

    if (isDeletedCookieValue(value) || expired) {
      this._deleteMatching(name, normDomain, attrPath);
      return false;
    }

    const nowIso = new Date(now).toISOString();
    const expiresStr =
      expiresMs !== null
        ? new Date(expiresMs).toUTCString()
        : new Date(now + 365 * 24 * 60 * 60 * 1000).toUTCString();

    const mapKey = this._buildKey(normDomain, attrPath, name);
    const existing = this.cookies.get(mapKey);
    this.cookies.delete(mapKey);
    this.cookies.set(mapKey, {
      key: name,
      value,
      domain: normDomain,
      path: attrPath,
      hostOnly,
      creation: existing?.creation || nowIso,
      lastAccessed: nowIso,
      expiresMs,
      expires: expiresStr,
    });
    return true;
  }

  /**
   * Builds the `Cookie` header string matching a target URL's host and path.
   * @param {string} targetUrl
   * @returns {string}
   */
  getCookieHeader(targetUrl) {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (_) {
      return "";
    }

    const targetHost = parsed.hostname.toLowerCase();
    const targetPath = parsed.pathname || "/";
    const now = Date.now();
    const matched = [];

    for (const [mapKey, entry] of this.cookies.entries()) {
      if (entry.expiresMs !== null && entry.expiresMs <= now) {
        this.cookies.delete(mapKey);
        continue;
      }
      const domainMatch = entry.hostOnly
        ? targetHost === entry.domain
        : targetHost === entry.domain || targetHost.endsWith(`.${entry.domain}`);
      if (!domainMatch) continue;

      const normalizedPath = entry.path.endsWith("/") ? entry.path : `${entry.path}/`;
      const pathMatch = targetPath === entry.path || targetPath.startsWith(normalizedPath);
      if (!pathMatch) continue;

      matched.push(entry);
    }

    // Order less-specific paths first and more-specific paths last, deduplicating cookie names
    matched.sort((a, b) => a.path.length - b.path.length);
    const byName = new Map();
    for (const item of matched) {
      byName.set(item.key, `${item.key}=${item.value}`);
    }
    return Array.from(byName.values()).join("; ");
  }

  /**
   * Reads a single cookie value by name across Facebook/Messenger domains.
   * @param {string} name
   * @param {string} [domainSuffix]
   * @returns {string | null}
   */
  getCookieValue(name, domainSuffix = "facebook.com") {
    const now = Date.now();
    for (const [mapKey, entry] of this.cookies.entries()) {
      if (entry.expiresMs !== null && entry.expiresMs <= now) {
        this.cookies.delete(mapKey);
        continue;
      }
      if (entry.key !== name) continue;
      if (
        !domainSuffix ||
        entry.domain === domainSuffix ||
        entry.domain.endsWith(`.${domainSuffix}`)
      ) {
        return entry.value;
      }
    }
    return null;
  }

  /**
   * Exports all valid Facebook & Messenger cookies in FCA's 8-field `appState` format.
   * @returns {Array<Record<string, any>>}
   */
  exportAppState() {
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const out = [];

    for (const [mapKey, entry] of this.cookies.entries()) {
      if (entry.expiresMs !== null && entry.expiresMs <= now) {
        this.cookies.delete(mapKey);
        continue;
      }
      if (!isFacebookOrMessengerDomain(entry.domain)) continue;
      if (isDeletedCookieValue(entry.value)) continue;

      out.push({
        key: entry.key,
        value: entry.value,
        domain: entry.domain,
        path: entry.path || "/",
        hostOnly: Boolean(entry.hostOnly),
        creation: entry.creation || nowIso,
        lastAccessed: nowIso,
        expires:
          entry.expires ||
          new Date(now + 365 * 24 * 60 * 60 * 1000).toUTCString(),
      });
    }
    return out;
  }
}

function resolveImpitBrowserFromUA(userAgent) {
  const match = String(userAgent || "").match(/Chrome\/(\d+)/i);
  if (match) {
    const ver = parseInt(match[1], 10);
    if (SUPPORTED_IMPIT_CHROME_VERSIONS.has(ver)) {
      return `chrome${ver}`;
    }
  }
  return "chrome";
}

function extractChromeMajor(userAgent) {
  const match = String(userAgent || "").match(/Chrome\/(\d+)/i);
  return match ? match[1] : "131";
}

function resolvePlatformFromUA(userAgent) {
  const ua = String(userAgent || "");
  if (/Windows/i.test(ua)) return '"Windows"';
  if (/Macintosh|Mac OS X/i.test(ua)) return '"macOS"';
  return '"Linux"';
}

/**
 * Creates a lightweight HTTP/2 + Chrome BoringSSL TLS client powered by `impit`
 * with manual redirect tracking so every hop updates `FbCookieJar`.
 * @param {{ userAgent?: string, timeoutMs?: number, proxyUrl?: string }} [options]
 */
function createFbTlsClient(options = {}) {
  const userAgent =
    typeof options.userAgent === "string" && options.userAgent.trim()
      ? options.userAgent.trim()
      : DEFAULT_LINUX_CHROME_UA;
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 15000;
  const browser = resolveImpitBrowserFromUA(userAgent);
  const chromeMajor = extractChromeMajor(userAgent);
  const platformHint = resolvePlatformFromUA(userAgent);

  const impit = new Impit({
    browser,
    followRedirects: false,
    timeout: timeoutMs,
    ...(options.proxyUrl ? { proxyUrl: options.proxyUrl } : {}),
  });

  function buildHeaders({ mode, currentUrl, referer, cookieHeader, customHeaders }) {
    const secChUa = `"Chromium";v="${chromeMajor}", "Not_A Brand";v="24", "Google Chrome";v="${chromeMajor}"`;
    const base = {
      "User-Agent": userAgent,
      "Accept-Language": "vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7",
      "Sec-CH-UA": secChUa,
      "Sec-CH-UA-Mobile": "?0",
      "Sec-CH-UA-Platform": platformHint,
    };

    if (mode === "cors") {
      Object.assign(base, {
        Accept: "*/*",
        "Content-Type": "application/x-www-form-urlencoded",
        Origin: "https://www.facebook.com",
        "Sec-Fetch-Dest": "empty",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Site": "same-origin",
      });
    } else {
      let fetchSite = "none";
      if (referer) {
        try {
          const refHost = new URL(referer).hostname;
          const curHost = new URL(currentUrl).hostname;
          fetchSite = refHost === curHost ? "same-origin" : "same-site";
        } catch (_) {
          fetchSite = "same-origin";
        }
      }
      Object.assign(base, {
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "Sec-Fetch-Dest": "document",
        "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Site": fetchSite,
        "Sec-Fetch-User": "?1",
        "Upgrade-Insecure-Requests": "1",
      });
    }

    if (referer) base.Referer = referer;
    if (cookieHeader) base.Cookie = cookieHeader;

    if (customHeaders && typeof customHeaders === "object") {
      for (const [k, v] of Object.entries(customHeaders)) {
        if (v !== undefined && v !== null) {
          base[k] = String(v);
        }
      }
    }
    return base;
  }

  /**
   * Executes an HTTP request with full manual redirect and per-hop `Set-Cookie` capture.
   */
  async function request(targetUrl, reqOpts = {}) {
    const jar = reqOpts.jar instanceof FbCookieJar ? reqOpts.jar : new FbCookieJar();
    const maxRedirects = Number.isInteger(reqOpts.maxRedirects) ? reqOpts.maxRedirects : 8;
    const mode = reqOpts.mode || "navigate";

    let currentUrl = String(targetUrl);
    let currentMethod = String(reqOpts.method || "GET").toUpperCase();
    let currentReferer = reqOpts.referer || null;
    let currentBody = undefined;

    if (reqOpts.form && typeof reqOpts.form === "object") {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(reqOpts.form)) {
        if (v !== undefined && v !== null) {
          params.append(k, String(v));
        }
      }
      currentBody = params.toString();
    } else if (reqOpts.body !== undefined && reqOpts.body !== null) {
      currentBody = reqOpts.body;
    }

    const redirectChain = [];

    for (let hop = 0; hop <= maxRedirects; hop++) {
      const cookieHeader = jar.getCookieHeader(currentUrl);
      const customHeaders =
        currentMethod === "POST" && reqOpts.form && mode === "navigate"
          ? { "Content-Type": "application/x-www-form-urlencoded", Origin: "https://www.facebook.com", ...(reqOpts.headers || {}) }
          : reqOpts.headers;

      const reqHeaders = buildHeaders({
        mode,
        currentUrl,
        referer: currentReferer,
        cookieHeader,
        customHeaders,
      });

      const res = await impit.fetch(currentUrl, {
        method: currentMethod,
        headers: reqHeaders,
        body: currentMethod === "GET" || currentMethod === "HEAD" ? undefined : currentBody,
        redirect: "manual",
        timeout: reqOpts.timeoutMs || timeoutMs,
      });

      const setCookies = splitSetCookieHeaders(res.headers);
      for (const sc of setCookies) {
        jar.setFromHeader(sc, currentUrl);
      }

      const location = res.headers && typeof res.headers.get === "function" ? res.headers.get("location") : null;
      if (REDIRECT_STATUSES.has(res.status) && location && hop < maxRedirects) {
        try {
          if (res.body && typeof res.body.cancel === "function") {
            await res.body.cancel().catch(() => {});
          }
        } catch (_) {}

        const nextUrl = new URL(location, currentUrl).toString();
        redirectChain.push({ status: res.status, from: currentUrl, to: nextUrl });

        if ((res.status === 301 || res.status === 302) && currentMethod === "POST") {
          currentMethod = "GET";
          currentBody = undefined;
        } else if (res.status === 303 && currentMethod !== "HEAD") {
          currentMethod = "GET";
          currentBody = undefined;
        }

        currentReferer = currentUrl;
        currentUrl = nextUrl;
        continue;
      }

      const body = await res.text();
      return {
        status: res.status,
        ok: res.ok,
        url: currentUrl,
        body,
        headers: res.headers,
        redirectChain,
      };
    }

    throw new Error(`Exceeded maximum redirects (${maxRedirects}) for ${targetUrl}`);
  }

  return {
    userAgent,
    browser,
    request,
  };
}

module.exports = {
  FbCookieJar,
  splitCombinedSetCookieString,
  splitSetCookieHeaders,
  createFbTlsClient,
};
