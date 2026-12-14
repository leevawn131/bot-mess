const path = require("path");
const axios = require("axios");
const qs = require("querystring");
const { execute } = require(path.resolve(__dirname, "./database"));
const { ensureDragonSchema } = require(path.resolve(__dirname, "./dragonSchema"));

const FB_PAGE_URL = "https://www.facebook.com/dragontravelerofficial";
const FB_GRAPHQL_URL = "https://www.facebook.com/api/graphql/";
const DEFAULT_PAGE_ID = "61579643955827";
const SYNC_META_KEY = "fb_codes";

// Ngưỡng an toàn cho tài khoản bot & tài nguyên VPS (1 vCPU / 2GB RAM)
const CACHE_TTL_MS = 60 * 60 * 1000; // 60 phút cache mặc định
const MIN_MANUAL_SYNC_MS = 10 * 60 * 1000; // Tối thiểu 10 phút giữa 2 lần ép sync
const AUTH_BACKOFF_MS = 6 * 60 * 60 * 1000; // Nếu gặp challenge/rate-limit, tạm ngưng auth 6 tiếng
const REQUEST_TIMEOUT_MS = 15000;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_WALK_DEPTH = 50;
const MAX_POSTS_PER_FETCH = 30;

const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CODE_STOPWORDS = new Set([
  "HTTP",
  "HTTPS",
  "CODE",
  "CODES",
  "GIFT",
  "GIFTCODE",
  "REDEEM",
  "PROMO",
  "COUPON",
  "LINK",
  "HERE",
  "NONE",
  "NULL",
  "CLAIM",
  "BELOW",
  "ABOVE",
  "EXPIRED",
  "ACTIVE",
  "REWARD",
  "REWARDS",
  "DIAMOND",
  "DIAMONDS",
  "DRAGON",
  "TRAVELER",
  "SERVER",
  "UPDATE",
  "EVENT",
  "GUIDE"
]);

const AUTH_ERROR_CODES = new Set([4, 17, 32, 190, 368, 613, 1357004, 1675004]);

// Single-flight lock chống gọi trùng đồng thời khi nhiều nhóm gõ lệnh cùng lúc
let syncInFlightPromise = null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getNavigateHeaders(cookieHeader = "") {
  const headers = {
    "User-Agent": BROWSER_USER_AGENT,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": "none",
    "Sec-Fetch-User": "?1",
    "Upgrade-Insecure-Requests": "1"
  };
  if (cookieHeader) {
    headers.Cookie = cookieHeader;
  }
  return headers;
}

function formatVNDate(unixSec) {
  const sec = Number(unixSec || 0);
  if (!Number.isFinite(sec) || sec <= 0) return "Chưa rõ ngày";
  const vn = new Date(sec * 1000 + 7 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(vn.getUTCDate())}/${pad(vn.getUTCMonth() + 1)}/${vn.getUTCFullYear()}`;
}

function formatVNDateTime(unixMs) {
  const ms = Number(unixMs || 0);
  if (!Number.isFinite(ms) || ms <= 0) return "Chưa cập nhật";
  const vn = new Date(ms + 7 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(vn.getUTCHours())}:${pad(vn.getUTCMinutes())} ${pad(vn.getUTCDate())}/${pad(vn.getUTCMonth() + 1)}/${vn.getUTCFullYear()}`;
}

/**
 * Chuẩn hóa & kiểm tra ngày ra mắt server (DD/MM/YYYY hoặc YYYY-MM-DD)
 */
function parseLaunchDate(rawDate) {
  const input = String(rawDate || "").trim();
  if (!input) return null;

  let day = 0;
  let month = 0;
  let year = 0;

  let match = input.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
  if (match) {
    day = parseInt(match[1], 10);
    month = parseInt(match[2], 10);
    year = parseInt(match[3], 10);
  } else {
    match = input.match(/^(\d{4})[\/.-](\d{1,2})[\/.-](\d{1,2})$/);
    if (!match) return null;
    year = parseInt(match[1], 10);
    month = parseInt(match[2], 10);
    day = parseInt(match[3], 10);
  }

  if (year < 2024 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }

  const pad = (n) => String(n).padStart(2, "0");
  return {
    formatted: `${pad(day)}/${pad(month)}/${year}`,
    timestampSec: Math.floor(check.getTime() / 1000)
  };
}

/**
 * Lấy cookie session Facebook trực tiếp trong RAM từ FCA api.getAppState()
 * KHÔNG đọc file appstate trên ổ đĩa, KHÔNG log/lưu cookie ra ngoài.
 */
function extractFacebookSession(api) {
  if (!api || typeof api.getAppState !== "function") return null;

  let appState;
  try {
    appState = api.getAppState();
  } catch (e) {
    return null;
  }

  // Nếu EncryptFeature + FBKEY đang bật, getAppState() trả về chuỗi mã hóa -> bỏ qua bước này để dùng Stage 1B
  if (!Array.isArray(appState) || appState.length === 0) return null;

  const cookieMap = new Map();
  for (const item of appState) {
    if (!item || typeof item !== "object") continue;
    const key = String(item.key || item.name || "").trim();
    const value = item.value !== undefined && item.value !== null ? String(item.value) : "";
    if (!key || !value) continue;

    const domain = String(item.domain || "").toLowerCase();
    // Chỉ nhận cookie thuộc facebook.com (bỏ qua cookie domain lạ)
    if (domain && !domain.endsWith("facebook.com")) continue;

    cookieMap.set(key, value);
  }

  const cUser = cookieMap.get("c_user");
  const xs = cookieMap.get("xs");
  if (!cUser || !xs) return null;

  const cookieHeader = Array.from(cookieMap.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");

  return {
    cookieHeader,
    userId: String(cUser)
  };
}

function mergeResponseCookies(baseCookieHeader, setCookieHeaders) {
  const map = new Map();
  if (baseCookieHeader) {
    for (const part of baseCookieHeader.split(";")) {
      const idx = part.indexOf("=");
      if (idx > 0) {
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        if (k) map.set(k, v);
      }
    }
  }
  if (Array.isArray(setCookieHeaders)) {
    for (const raw of setCookieHeaders) {
      const pair = String(raw || "").split(";")[0];
      const idx = pair.indexOf("=");
      if (idx > 0) {
        const k = pair.slice(0, idx).trim();
        const v = pair.slice(idx + 1).trim();
        if (k && v !== "deleted") map.set(k, v);
      }
    }
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

function computeJazoest(token) {
  if (!token) return "";
  let out = "2";
  for (let i = 0; i < token.length; i++) {
    out += token.charCodeAt(i);
  }
  return out;
}

function extractTokensFromHtml(html) {
  const text = String(html || "");
  const fbDtsg =
    text.match(/"DTSGInitialData",\[\],\{"token":"([^"]+)"/)?.[1] ||
    text.match(/"DTSGInitData",\[\],\{"token":"([^"]+)"/)?.[1] ||
    text.match(/name="fb_dtsg"\s+value="([^"]+)"/)?.[1] ||
    text.match(/"dtsg":\{"token":"([^"]+)"/)?.[1] ||
    "";

  const lsd =
    text.match(/"LSD",\[\],\{"token":"([^"]+)"\}/)?.[1] ||
    text.match(/name="lsd"\s+value="([^"]+)"/)?.[1] ||
    "";

  const rev =
    text.match(/"client_revision":(\d+)/)?.[1] ||
    text.match(/"server_revision":(\d+)/)?.[1] ||
    "1018000000";

  const hs = text.match(/"haste_session":"([^"]+)"/)?.[1] || "";
  const spinR = text.match(/"__spin_r":(\d+)/)?.[1] || rev;
  const spinB = text.match(/"__spin_b":"([^"]+)"/)?.[1] || "trunk";
  const spinT = text.match(/"__spin_t":(\d+)/)?.[1] || "";
  const accountId =
    text.match(/"ACCOUNT_ID":"(\d+)"/)?.[1] ||
    text.match(/"USER_ID":"(\d+)"/)?.[1] ||
    "";

  return {
    fbDtsg,
    jazoest: computeJazoest(fbDtsg),
    lsd,
    rev,
    hs,
    spinR,
    spinB,
    spinT,
    accountId
  };
}

function detectAuthChallenge(status, finalUrl, html, tokens) {
  if (status === 401 || status === 403 || status === 429) {
    return `HTTP ${status}`;
  }
  const urlStr = String(finalUrl || "").toLowerCase();
  if (
    urlStr.includes("/checkpoint") ||
    urlStr.includes("/login") ||
    urlStr.includes("two_step_verification") ||
    urlStr.includes("/recover")
  ) {
    return `Redirected to ${urlStr.split("?")[0]}`;
  }
  const text = String(html || "");
  if (/\/checkpoint\/\d+|checkpoint_title|two_step_verification/i.test(text)) {
    return "Checkpoint detected in HTML";
  }
  const title = text.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] || "";
  if (/log in to facebook|đăng nhập facebook|checkpoint/i.test(title)) {
    return `Login/checkpoint page (${title})`;
  }
  if (tokens && tokens.accountId === "0") {
    return "Session treated as logged-out (ACCOUNT_ID=0)";
  }
  return null;
}

function extractStoryFields(node) {
  if (!node || typeof node !== "object") return null;

  const contentStory = node.comet_sections?.content?.story || node;
  const messageText =
    contentStory?.message?.text ||
    contentStory?.comet_sections?.message?.story?.message?.text ||
    contentStory?.comet_sections?.message_container?.story?.message?.text ||
    node?.comet_sections?.message?.story?.message?.text ||
    node?.comet_sections?.message_container?.story?.message?.text ||
    node?.message?.text ||
    "";

  if (!messageText || typeof messageText !== "string") return null;

  const metadata = node.comet_sections?.context_layout?.story?.comet_sections?.metadata;
  let creationTime = Number(node.creation_time || contentStory?.creation_time || 0);
  if (!creationTime && Array.isArray(metadata)) {
    for (const meta of metadata) {
      const ts = Number(meta?.story?.creation_time || 0);
      if (ts > 0) {
        creationTime = ts;
        break;
      }
    }
  }
  if (!creationTime) {
    creationTime = Number(node.comet_sections?.timestamp?.story?.creation_time || 0);
  }

  const postId = String(node.post_id || contentStory?.post_id || node.id || "").trim();
  const rawUrl =
    node.wwwURL ||
    contentStory?.wwwURL ||
    node.url ||
    (postId && /^\d+$/.test(postId) ? `${FB_PAGE_URL}/posts/${postId}` : FB_PAGE_URL);

  return {
    postId: postId || `hash_${Buffer.from(messageText.slice(0, 64)).toString("base64").slice(0, 20)}`,
    creationTime: Number.isFinite(creationTime) ? creationTime : 0,
    text: messageText,
    url: String(rawUrl || FB_PAGE_URL)
  };
}

function walkJsonForTimeline(rootObj, result) {
  const visited = new WeakSet();

  function walk(obj, depth) {
    if (!obj || typeof obj !== "object" || depth > MAX_WALK_DEPTH) return;
    if (visited.has(obj)) return;
    visited.add(obj);

    if (Array.isArray(obj)) {
      for (let i = 0; i < obj.length; i++) {
        walk(obj[i], depth + 1);
      }
      return;
    }

    // Tìm preloader ProfileCometTimelineFeedQuery
    if (
      !result.timelinePreloader &&
      obj.queryID &&
      obj.variables &&
      typeof obj.variables === "object"
    ) {
      const preloaderId = String(obj.preloaderID || "");
      const isTimelinePreloader =
        preloaderId.includes("ProfileCometTimelineFeed") ||
        (obj.variables.feedLocation === "TIMELINE" && (obj.variables.userID || obj.variables.id));

      if (isTimelinePreloader) {
        const nameMatch = preloaderId.match(/adp_([A-Za-z0-9_]+Query)RelayPreloader/);
        result.timelinePreloader = {
          queryID: String(obj.queryID),
          variables: obj.variables,
          friendlyName: nameMatch ? nameMatch[1] : "ProfileCometTimelineFeedQuery"
        };
      }
    }

    // Trích xuất Story
    if (obj.__typename === "Story" || (obj.comet_sections && obj.comet_sections.content)) {
      const story = extractStoryFields(obj);
      if (story) {
        result.stories.push(story);
      }
    }

    const keys = Object.keys(obj);
    for (let i = 0; i < keys.length; i++) {
      walk(obj[keys[i]], depth + 1);
    }
  }

  walk(rootObj, 0);
}

function extractPreloaderAndStoriesFromHtml(html) {
  const text = String(html || "");
  const result = { timelinePreloader: null, stories: [] };
  const scriptRegex = /<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/gi;

  let match;
  while ((match = scriptRegex.exec(text)) !== null) {
    const rawJson = match[1];
    if (!rawJson || rawJson.length < 2) continue;
    try {
      const parsed = JSON.parse(rawJson);
      walkJsonForTimeline(parsed, result);
    } catch (e) {
      // Bỏ qua block JSON không hợp lệ
    }
  }

  return {
    timelinePreloader: result.timelinePreloader,
    stories: deduplicateStories(result.stories)
  };
}

function extractStoriesFromGraphQLPayload(rawText) {
  const cleaned = String(rawText || "").replace(/^\s*for\s*\(;;\);\s*/, "");
  const lines = cleaned.split("\n").filter((line) => line.trim().length > 0);
  const result = { timelinePreloader: null, stories: [] };
  let authError = null;

  for (const line of lines) {
    try {
      const parsed = JSON.parse(line);

      if (parsed.error && AUTH_ERROR_CODES.has(Number(parsed.error))) {
        authError = `FB error ${parsed.error}: ${parsed.errorSummary || parsed.errorDescription || "auth/rate-limit"}`;
      }
      if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
        for (const err of parsed.errors) {
          const code = Number(err?.code || 0);
          const msg = String(err?.message || err?.description || "");
          if (AUTH_ERROR_CODES.has(code) || /checkpoint|rate limit|temporarily blocked|login/i.test(msg)) {
            authError = `GraphQL error ${code || ""}: ${msg.slice(0, 120)}`.trim();
          }
        }
      }

      walkJsonForTimeline(parsed, result);
    } catch (e) {
      // Bỏ qua dòng không phải JSON
    }
  }

  return {
    stories: deduplicateStories(result.stories),
    authError
  };
}

function deduplicateStories(stories) {
  const byId = new Map();
  for (const story of stories) {
    if (!story || !story.text) continue;
    const existing = byId.get(story.postId);
    if (!existing || story.text.length > existing.text.length || story.creationTime > existing.creationTime) {
      byId.set(story.postId, story);
    }
  }
  return Array.from(byId.values()).sort((a, b) => (b.creationTime || 0) - (a.creationTime || 0));
}

function cleanPostTitle(rawText) {
  const lines = String(rawText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) return "Bài đăng Dragon Traveler";

  let title = lines[0]
    .replace(/^\(\s*(?:🎁\s*)?(?:gift|redeem|promo|coupon)\s*code\s*[:：]\s*[A-Za-z0-9_-]+\s*\)\s*/i, "")
    .replace(/^(?:🎁\s*)?(?:gift|redeem|promo|coupon)\s*code\s*[:：]\s*[A-Za-z0-9_-]+\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!title && lines.length > 1) {
    title = lines[1].replace(/\s+/g, " ").trim();
  }

  if (title.length > 72) {
    title = `${title.slice(0, 69)}...`;
  }
  return title || "Bài đăng Dragon Traveler";
}

/**
 * Trích xuất tất cả Gift Code thật từ nội dung 1 bài viết Facebook Dragon Traveler
 */
function extractGiftCodesFromPost(post) {
  if (!post || !post.text) return [];
  const text = String(post.text);
  const found = [];
  const seenInPost = new Set();

  const patterns = [
    /(?:🎁\s*)?(?:gift|redeem|promo|coupon|exchange)\s*codes?\s*[:：]\s*([A-Za-z0-9][A-Za-z0-9_-]{3,31})/gi,
    /🎁\s*codes?\s*[:：]\s*([A-Za-z0-9][A-Za-z0-9_-]{3,31})/gi
  ];

  const postTitle = cleanPostTitle(text);

  for (const regex of patterns) {
    let match;
    while ((match = regex.exec(text)) !== null) {
      const code = String(match[1] || "").trim().replace(/[.,;:!?)\]]+$/, "");
      const codeKey = code.toUpperCase();
      if (code.length < 4 || code.length > 32) continue;
      if (CODE_STOPWORDS.has(codeKey)) continue;
      if (/^\d+$/.test(code)) continue;
      if (seenInPost.has(codeKey)) continue;

      seenInPost.add(codeKey);
      found.push({
        code,
        codeKey,
        postId: post.postId || null,
        postTitle,
        postUrl: post.url || FB_PAGE_URL,
        postedAt: Number(post.creationTime || 0)
      });
    }
  }

  return found;
}

function extractAllCodesFromStories(stories) {
  const codeMap = new Map();
  for (const story of stories) {
    const items = extractGiftCodesFromPost(story);
    for (const item of items) {
      const existing = codeMap.get(item.codeKey);
      if (!existing || item.postedAt > existing.postedAt) {
        codeMap.set(item.codeKey, item);
      }
    }
  }
  return Array.from(codeMap.values()).sort((a, b) => (b.postedAt || 0) - (a.postedAt || 0));
}

async function getSyncMeta() {
  await ensureDragonSchema();
  const rows = await execute(`SELECT * FROM dragon_sync_meta WHERE key = ?`, [SYNC_META_KEY]);
  if (Array.isArray(rows) && rows.length > 0) {
    return rows[0];
  }
  return {
    key: SYNC_META_KEY,
    last_sync_at: 0,
    last_mode: null,
    last_error: null,
    auth_backoff_until: 0
  };
}

async function saveSyncMeta({ lastSyncAt, lastMode, lastError, authBackoffUntil }) {
  await ensureDragonSchema();
  const current = await getSyncMeta();
  const nextSyncAt = lastSyncAt !== undefined ? lastSyncAt : Number(current.last_sync_at || 0);
  const nextMode = lastMode !== undefined ? lastMode : current.last_mode;
  const nextError = lastError !== undefined ? lastError : current.last_error;
  const nextBackoff = authBackoffUntil !== undefined ? authBackoffUntil : Number(current.auth_backoff_until || 0);

  await execute(
    `INSERT INTO dragon_sync_meta (key, last_sync_at, last_mode, last_error, auth_backoff_until, updated_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET
       last_sync_at = excluded.last_sync_at,
       last_mode = excluded.last_mode,
       last_error = excluded.last_error,
       auth_backoff_until = excluded.auth_backoff_until,
       updated_at = datetime('now')`,
    [SYNC_META_KEY, nextSyncAt, nextMode, nextError, nextBackoff]
  );
}

/**
 * Stage 1A: Lấy bài viết từ Facebook bằng session cookie trong RAM của FCA (api.getAppState)
 */
async function fetchViaFcaSessionCookies(session) {
  const getRes = await axios.get(FB_PAGE_URL, {
    headers: getNavigateHeaders(session.cookieHeader),
    timeout: REQUEST_TIMEOUT_MS,
    maxContentLength: MAX_RESPONSE_BYTES,
    maxRedirects: 5,
    validateStatus: () => true
  });

  const html = String(getRes.data || "");
  const finalUrl = getRes.request?.res?.responseUrl || FB_PAGE_URL;
  const tokens = extractTokensFromHtml(html);

  const challenge = detectAuthChallenge(getRes.status, finalUrl, html, tokens);
  if (challenge) {
    return { success: false, triggerBackoff: true, reason: challenge, codes: [] };
  }

  const { timelinePreloader, stories: htmlStories } = extractPreloaderAndStoriesFromHtml(html);
  const allStories = [...htmlStories];

  if (timelinePreloader && timelinePreloader.queryID && (tokens.fbDtsg || tokens.lsd)) {
    // Nghỉ ngắn tự nhiên giữa 2 request
    await sleep(350 + Math.floor(Math.random() * 400));

    const mergedCookies = mergeResponseCookies(session.cookieHeader, getRes.headers?.["set-cookie"]);
    const userId = tokens.accountId || session.userId;
    const vars = {
      ...timelinePreloader.variables,
      count: MAX_POSTS_PER_FETCH,
      stream_count: MAX_POSTS_PER_FETCH,
      omitPinnedPost: false
    };
    if (!vars.userID && !vars.id) {
      vars.userID = DEFAULT_PAGE_ID;
    }

    const formPayload = {
      av: userId,
      __user: userId,
      __a: "1",
      __req: "1",
      __hs: tokens.hs,
      dpr: "1",
      __ccg: "EXCELLENT",
      __rev: tokens.rev,
      __spin_r: tokens.spinR,
      __spin_b: tokens.spinB,
      __spin_t: tokens.spinT,
      fb_dtsg: tokens.fbDtsg,
      jazoest: tokens.jazoest,
      lsd: tokens.lsd,
      fb_api_caller_class: "RelayModern",
      fb_api_req_friendly_name: timelinePreloader.friendlyName,
      variables: JSON.stringify(vars),
      server_timestamps: "true",
      doc_id: timelinePreloader.queryID
    };

    const gqlRes = await axios.post(FB_GRAPHQL_URL, qs.stringify(formPayload), {
      headers: {
        "User-Agent": BROWSER_USER_AGENT,
        "Content-Type": "application/x-www-form-urlencoded",
        "X-FB-LSD": tokens.lsd,
        "X-FB-Friendly-Name": timelinePreloader.friendlyName,
        "Origin": "https://www.facebook.com",
        "Referer": FB_PAGE_URL,
        "Cookie": mergedCookies,
        "Sec-Fetch-Site": "same-origin",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Dest": "empty"
      },
      timeout: REQUEST_TIMEOUT_MS,
      maxContentLength: MAX_RESPONSE_BYTES,
      validateStatus: () => true
    });

    if (gqlRes.status === 401 || gqlRes.status === 403 || gqlRes.status === 429) {
      return { success: false, triggerBackoff: true, reason: `GraphQL HTTP ${gqlRes.status}`, codes: [] };
    }

    const rawGql = typeof gqlRes.data === "string" ? gqlRes.data : JSON.stringify(gqlRes.data || "");
    const { stories: gqlStories, authError } = extractStoriesFromGraphQLPayload(rawGql);
    if (authError) {
      return { success: false, triggerBackoff: true, reason: authError, codes: [] };
    }
    allStories.push(...gqlStories);
  }

  const dedupedStories = deduplicateStories(allStories);
  const codes = extractAllCodesFromStories(dedupedStories);

  return {
    success: dedupedStories.length > 0,
    mode: "fb_session",
    postCount: dedupedStories.length,
    codes
  };
}

/**
 * Lấy queryID + variables mẫu từ trang public (không dùng cookie bot)
 */
async function fetchPublicPageTemplate() {
  const getRes = await axios.get(FB_PAGE_URL, {
    headers: getNavigateHeaders(),
    timeout: REQUEST_TIMEOUT_MS,
    maxContentLength: MAX_RESPONSE_BYTES,
    maxRedirects: 5,
    validateStatus: () => true
  });

  if (getRes.status !== 200) {
    return { success: false, reason: `Public GET HTTP ${getRes.status}` };
  }

  const html = String(getRes.data || "");
  const tokens = extractTokensFromHtml(html);
  const cookies = mergeResponseCookies("", getRes.headers?.["set-cookie"]);
  const { timelinePreloader, stories } = extractPreloaderAndStoriesFromHtml(html);

  return {
    success: true,
    tokens,
    cookies,
    timelinePreloader,
    stories
  };
}

/**
 * Stage 1B: Dùng FCA api.httpPost (khi api.getAppState() đang bật mã hóa FBKEY)
 */
async function fetchViaFcaHttpPost(api, publicTemplate) {
  if (!api || typeof api.httpPost !== "function") {
    return { success: false, reason: "api.httpPost unavailable", codes: [] };
  }
  if (!publicTemplate?.timelinePreloader?.queryID) {
    return { success: false, reason: "No timeline queryID template", codes: [] };
  }

  const preloader = publicTemplate.timelinePreloader;
  const vars = {
    ...preloader.variables,
    userID: preloader.variables.userID || DEFAULT_PAGE_ID,
    count: MAX_POSTS_PER_FETCH,
    stream_count: MAX_POSTS_PER_FETCH,
    omitPinnedPost: false
  };

  const form = {
    fb_api_caller_class: "RelayModern",
    fb_api_req_friendly_name: preloader.friendlyName,
    variables: JSON.stringify(vars),
    server_timestamps: "true",
    doc_id: preloader.queryID
  };

  if (typeof api.getCurrentUserID === "function") {
    try {
      const uid = api.getCurrentUserID();
      if (uid) form.av = String(uid);
    } catch (e) {}
  }

  let timeoutHandle = null;
  try {
    const rawResp = await Promise.race([
      api.httpPost(FB_GRAPHQL_URL, form),
      new Promise((_, reject) => {
        timeoutHandle = setTimeout(() => reject(new Error("api.httpPost timeout")), REQUEST_TIMEOUT_MS);
      })
    ]);

    const { stories, authError } = extractStoriesFromGraphQLPayload(rawResp);
    if (authError) {
      return { success: false, triggerBackoff: true, reason: authError, codes: [] };
    }

    const codes = extractAllCodesFromStories(stories);
    return {
      success: stories.length > 0,
      mode: "fb_http_post",
      postCount: stories.length,
      codes
    };
  } catch (err) {
    return { success: false, reason: err.message, codes: [] };
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
}

/**
 * Stage 2: Fallback GraphQL công khai không đăng nhập (hoàn toàn không chạm session bot)
 */
async function fetchViaPublicGraphQL(existingTemplate = null) {
  const tpl = existingTemplate || (await fetchPublicPageTemplate());
  if (!tpl || !tpl.success) {
    return { success: false, mode: "fb_public", reason: tpl?.reason || "Public fetch failed", codes: [] };
  }

  const allStories = [...(tpl.stories || [])];
  const preloader = tpl.timelinePreloader;

  if (preloader && preloader.queryID && tpl.tokens?.lsd) {
    const vars = {
      ...preloader.variables,
      userID: preloader.variables.userID || DEFAULT_PAGE_ID,
      count: 40,
      stream_count: 40,
      omitPinnedPost: false
    };

    const formPayload = {
      av: "0",
      __user: "0",
      __a: "1",
      __req: "1",
      __hs: tpl.tokens.hs,
      dpr: "1",
      __ccg: "EXCELLENT",
      __rev: tpl.tokens.rev,
      __spin_r: tpl.tokens.spinR,
      __spin_b: tpl.tokens.spinB,
      __spin_t: tpl.tokens.spinT,
      lsd: tpl.tokens.lsd,
      fb_api_caller_class: "RelayModern",
      fb_api_req_friendly_name: preloader.friendlyName,
      variables: JSON.stringify(vars),
      server_timestamps: "true",
      doc_id: preloader.queryID
    };

    const gqlRes = await axios.post(FB_GRAPHQL_URL, qs.stringify(formPayload), {
      headers: {
        "User-Agent": BROWSER_USER_AGENT,
        "Content-Type": "application/x-www-form-urlencoded",
        "X-FB-LSD": tpl.tokens.lsd,
        "X-FB-Friendly-Name": preloader.friendlyName,
        "Origin": "https://www.facebook.com",
        "Referer": FB_PAGE_URL,
        "Cookie": tpl.cookies || "",
        "Sec-Fetch-Site": "same-origin",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Dest": "empty"
      },
      timeout: REQUEST_TIMEOUT_MS,
      maxContentLength: MAX_RESPONSE_BYTES,
      validateStatus: () => true
    });

    const rawGql = typeof gqlRes.data === "string" ? gqlRes.data : JSON.stringify(gqlRes.data || "");
    const { stories: gqlStories } = extractStoriesFromGraphQLPayload(rawGql);
    allStories.push(...gqlStories);
  }

  const dedupedStories = deduplicateStories(allStories);
  const codes = extractAllCodesFromStories(dedupedStories);

  return {
    success: dedupedStories.length > 0,
    mode: "fb_public",
    postCount: dedupedStories.length,
    codes
  };
}

/**
 * Lưu danh sách Giftcode thật vào SQLite (runtime/bot.db)
 */
async function upsertDragonCodes(codes, source) {
  if (!Array.isArray(codes) || codes.length === 0) return 0;
  await ensureDragonSchema();

  let savedCount = 0;
  for (const item of codes) {
    if (!item?.code || !item?.codeKey) continue;
    await execute(
      `INSERT INTO dragon_codes (code_key, code, post_id, post_title, post_url, posted_at, source, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(code_key) DO UPDATE SET
         code = excluded.code,
         post_id = COALESCE(excluded.post_id, dragon_codes.post_id),
         post_title = CASE
           WHEN excluded.post_title IS NOT NULL AND excluded.post_title != '' THEN excluded.post_title
           ELSE dragon_codes.post_title
         END,
         post_url = COALESCE(excluded.post_url, dragon_codes.post_url),
         posted_at = CASE
           WHEN excluded.posted_at > 0 THEN excluded.posted_at
           ELSE dragon_codes.posted_at
         END,
         source = excluded.source,
         updated_at = datetime('now')`,
      [
        item.codeKey,
        item.code,
        item.postId || null,
        item.postTitle || null,
        item.postUrl || FB_PAGE_URL,
        Number(item.postedAt || 0),
        source || "facebook"
      ]
    );
    savedCount += 1;
  }
  return savedCount;
}

async function countStoredCodes() {
  await ensureDragonSchema();
  const rows = await execute(`SELECT COUNT(*) AS total FROM dragon_codes`);
  return Number(rows?.[0]?.total || 0);
}

/**
 * Đồng bộ Giftcode Dragon Traveler từ https://www.facebook.com/dragontravelerofficial
 * An toàn cho acc bot: cache 60 phút, cooldown ép sync 10 phút, single-flight lock, circuit breaker 6 tiếng.
 */
async function syncDragonCodes(api, { force = false } = {}) {
  await ensureDragonSchema();

  if (syncInFlightPromise) {
    return syncInFlightPromise;
  }

  const now = Date.now();
  const meta = await getSyncMeta();
  const storedCount = await countStoredCodes();
  const elapsed = now - Number(meta.last_sync_at || 0);

  if (!force && storedCount > 0 && elapsed < CACHE_TTL_MS) {
    return {
      success: true,
      fromCache: true,
      mode: meta.last_mode || "cache",
      lastSyncAt: Number(meta.last_sync_at || 0),
      addedOrUpdated: 0
    };
  }

  if (force && storedCount > 0 && elapsed < MIN_MANUAL_SYNC_MS) {
    const waitSeconds = Math.ceil((MIN_MANUAL_SYNC_MS - elapsed) / 1000);
    return {
      success: false,
      throttled: true,
      waitSeconds,
      mode: meta.last_mode || "cache",
      lastSyncAt: Number(meta.last_sync_at || 0)
    };
  }

  syncInFlightPromise = (async () => {
    const currentNow = Date.now();
    const authAllowed = currentNow >= Number(meta.auth_backoff_until || 0);
    let nextBackoffUntil = Number(meta.auth_backoff_until || 0);
    let finalResult = null;
    let publicTemplate = null;
    let lastError = null;

    // Stage 1A: Session cookie trong RAM từ FCA (Hướng 1)
    if (authAllowed) {
      const session = extractFacebookSession(api);
      if (session) {
        try {
          const res1A = await fetchViaFcaSessionCookies(session);
          if (res1A.triggerBackoff) {
            nextBackoffUntil = Date.now() + AUTH_BACKOFF_MS;
            lastError = `FCA session paused 6h: ${res1A.reason}`;
            console.warn(`⚠️ [Dragon FB] ${lastError}`);
          } else if (res1A.success && res1A.codes.length > 0) {
            finalResult = res1A;
          } else {
            lastError = res1A.reason || "FCA session returned 0 codes";
          }
        } catch (err) {
          lastError = `Stage 1A error: ${err.message}`;
        }
      }

      // Stage 1B: Fallback FCA api.httpPost nếu getAppState đang mã hóa FBKEY hoặc HTML logged-in đổi cấu trúc
      if (!finalResult && Date.now() >= nextBackoffUntil && api && typeof api.httpPost === "function") {
        try {
          publicTemplate = await fetchPublicPageTemplate();
          if (publicTemplate.success) {
            const res1B = await fetchViaFcaHttpPost(api, publicTemplate);
            if (res1B.triggerBackoff) {
              nextBackoffUntil = Date.now() + AUTH_BACKOFF_MS;
              lastError = `FCA httpPost paused 6h: ${res1B.reason}`;
              console.warn(`⚠️ [Dragon FB] ${lastError}`);
            } else if (res1B.success && res1B.codes.length > 0) {
              finalResult = res1B;
            } else {
              lastError = res1B.reason || "FCA httpPost returned 0 codes";
            }
          }
        } catch (err) {
          lastError = `Stage 1B error: ${err.message}`;
        }
      }
    }

    // Stage 2: Public fallback (không động vào session bot) nếu auth thất bại hoặc đang backoff
    if (!finalResult) {
      try {
        const resPublic = await fetchViaPublicGraphQL(publicTemplate);
        if (resPublic.success && resPublic.codes.length > 0) {
          finalResult = resPublic;
        } else {
          lastError = lastError || resPublic.reason || "Public GraphQL returned 0 codes";
        }
      } catch (err) {
        lastError = lastError || `Public GraphQL error: ${err.message}`;
      }
    }

    const syncedAt = Date.now();
    if (finalResult && finalResult.codes.length > 0) {
      const saved = await upsertDragonCodes(finalResult.codes, finalResult.mode);
      await saveSyncMeta({
        lastSyncAt: syncedAt,
        lastMode: finalResult.mode,
        lastError: lastError || null,
        authBackoffUntil: nextBackoffUntil
      });
      return {
        success: true,
        fromCache: false,
        mode: finalResult.mode,
        postCount: finalResult.postCount,
        addedOrUpdated: saved,
        lastSyncAt: syncedAt,
        authBackoffUntil: nextBackoffUntil,
        warning: lastError
      };
    }

    // Ghi nhận lỗi nhưng giữ nguyên cache cũ trong SQLite
    await saveSyncMeta({
      lastSyncAt: storedCount > 0 ? Number(meta.last_sync_at || 0) : syncedAt,
      lastMode: meta.last_mode || "failed",
      lastError: lastError || "Không tìm thấy giftcode mới",
      authBackoffUntil: nextBackoffUntil
    });

    return {
      success: false,
      fromCache: storedCount > 0,
      mode: meta.last_mode || "failed",
      lastSyncAt: Number(meta.last_sync_at || 0),
      reason: lastError || "Không lấy được dữ liệu từ Facebook"
    };
  })();

  try {
    return await syncInFlightPromise;
  } finally {
    syncInFlightPromise = null;
  }
}

/**
 * Lấy N giftcode mới nhất từ SQLite (tự động đồng bộ nếu cache trống hoặc hết hạn 60 phút)
 */
async function getLatestDragonCodes(api, { limit = 10, autoSync = true } = {}) {
  await ensureDragonSchema();
  const safeLimit = Math.max(1, Math.min(20, Number(limit) || 10));

  let syncInfo = null;
  if (autoSync) {
    syncInfo = await syncDragonCodes(api, { force: false });
  }

  const rows = await execute(
    `SELECT code, post_id, post_title, post_url, posted_at, source
     FROM dragon_codes
     ORDER BY posted_at DESC, id DESC
     LIMIT ?`,
    [safeLimit]
  );

  const meta = await getSyncMeta();
  return {
    codes: Array.isArray(rows) ? rows : [],
    meta,
    syncInfo
  };
}

/**
 * Lấy 5 server mới nhất từ SQLite (không tạo dữ liệu giả)
 */
async function getLatestDragonServers({ limit = 5, region = null } = {}) {
  await ensureDragonSchema();
  const safeLimit = Math.max(1, Math.min(20, Number(limit) || 5));
  const cleanRegion = String(region || "").trim();

  if (cleanRegion) {
    const rows = await execute(
      `SELECT id, name, region, launch_date, launch_ts, source
       FROM dragon_servers
       WHERE LOWER(region) = LOWER(?)
       ORDER BY launch_ts DESC, id DESC
       LIMIT ?`,
      [cleanRegion, safeLimit]
    );
    return Array.isArray(rows) ? rows : [];
  }

  const rows = await execute(
    `SELECT id, name, region, launch_date, launch_ts, source
     FROM dragon_servers
     ORDER BY launch_ts DESC, id DESC
     LIMIT ?`,
    [safeLimit]
  );
  return Array.isArray(rows) ? rows : [];
}

/**
 * Thêm hoặc cập nhật thông tin server thật vào SQLite
 */
async function upsertDragonServer({ name, region, launchDate, source = "manual" }) {
  await ensureDragonSchema();
  const cleanName = String(name || "").replace(/\s+/g, " ").trim();
  const cleanRegion = String(region || "").replace(/\s+/g, " ").trim();
  const parsedDate = parseLaunchDate(launchDate);

  if (!cleanName || cleanName.length > 64) {
    return { success: false, reason: "Tên server không hợp lệ (tối đa 64 ký tự)." };
  }
  if (!cleanRegion || cleanRegion.length > 32) {
    return { success: false, reason: "Khu vực không hợp lệ (ví dụ: Asia, SEA, America, Europe)." };
  }
  if (!parsedDate) {
    return { success: false, reason: "Ngày ra mắt không hợp lệ. Dùng định dạng DD/MM/YYYY (ví dụ: 15/11/2026)." };
  }

  const serverKey = `${cleanName.toLowerCase()}|${cleanRegion.toLowerCase()}`;
  await execute(
    `INSERT INTO dragon_servers (server_key, name, region, launch_date, launch_ts, source, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(server_key) DO UPDATE SET
       name = excluded.name,
       region = excluded.region,
       launch_date = excluded.launch_date,
       launch_ts = excluded.launch_ts,
       source = excluded.source,
       updated_at = datetime('now')`,
    [serverKey, cleanName, cleanRegion, parsedDate.formatted, parsedDate.timestampSec, source]
  );

  return {
    success: true,
    server: {
      name: cleanName,
      region: cleanRegion,
      launch_date: parsedDate.formatted,
      launch_ts: parsedDate.timestampSec
    }
  };
}

/**
 * Xóa server khỏi SQLite
 */
async function deleteDragonServer(name, region = null) {
  await ensureDragonSchema();
  const cleanName = String(name || "").replace(/\s+/g, " ").trim();
  const cleanRegion = String(region || "").replace(/\s+/g, " ").trim();

  if (!cleanName) {
    return { success: false, reason: "Thiếu tên server cần xóa." };
  }

  let res;
  if (cleanRegion) {
    res = await execute(
      `DELETE FROM dragon_servers WHERE LOWER(name) = LOWER(?) AND LOWER(region) = LOWER(?)`,
      [cleanName, cleanRegion]
    );
  } else {
    res = await execute(
      `DELETE FROM dragon_servers WHERE LOWER(name) = LOWER(?)`,
      [cleanName]
    );
  }

  const deleted = Number(res?.affectedRows || res?.changes || 0);
  return { success: deleted > 0, deleted };
}

module.exports = {
  FB_PAGE_URL,
  CACHE_TTL_MS,
  MIN_MANUAL_SYNC_MS,
  AUTH_BACKOFF_MS,
  formatVNDate,
  formatVNDateTime,
  parseLaunchDate,
  extractFacebookSession,
  extractTokensFromHtml,
  detectAuthChallenge,
  extractPreloaderAndStoriesFromHtml,
  extractStoriesFromGraphQLPayload,
  extractGiftCodesFromPost,
  extractAllCodesFromStories,
  syncDragonCodes,
  getLatestDragonCodes,
  getLatestDragonServers,
  upsertDragonServer,
  deleteDragonServer,
  getSyncMeta
};
