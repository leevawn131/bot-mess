const path = require("path");
const qs = require("querystring");
const axios = require("axios");
const { checkCooldown } = require(path.resolve(__dirname, "../../utils/cooldown"));

const REQUEST_TIMEOUT_MS = 10000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_TEXT_LENGTH = 4000;
const GOOGLE_CHUNK_MAX_CHARS = 1800;
const MYMEMORY_CHUNK_MAX_BYTES = 450;

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const GOOGLE_ENDPOINTS = [
  "https://clients5.google.com/translate_a/t",
  "https://translate.googleapis.com/translate_a/t"
];

// Danh sách mã ngôn ngữ đích phổ biến hợp lệ khi dùng cú pháp ->xx (ví dụ: !dich ->en Xin chào)
const VALID_TARGET_LANGS = new Set([
  "vi", "en", "ja", "ko", "zh", "zh-CN", "zh-TW", "th", "fr", "de",
  "es", "ru", "pt", "it", "id", "ms", "ar", "hi", "tl", "km", "lo"
]);

const TARGET_LANG_ALIASES = {
  vn: "vi",
  jp: "ja",
  kr: "ko",
  cn: "zh-CN",
  zh: "zh-CN",
  "zh-cn": "zh-CN",
  tw: "zh-TW",
  "zh-tw": "zh-TW",
  eng: "en"
};

function normalizeTargetLang(rawLang) {
  const key = String(rawLang || "").trim().toLowerCase();
  if (!key) return null;
  const mapped = TARGET_LANG_ALIASES[key] || key;
  return VALID_TARGET_LANGS.has(mapped) ? mapped : null;
}

/**
 * Chia văn bản dài theo ranh giới dòng/câu để giữ nguyên bố cục và tránh vượt giới hạn độ dài API
 */
function splitTextIntoChunks(text, maxSize, useUtf8Bytes = false) {
  const sizeOf = (str) => (useUtf8Bytes ? Buffer.byteLength(str, "utf8") : str.length);
  if (sizeOf(text) <= maxSize) return [text];

  const chunks = [];
  const paragraphs = text.split("\n");
  let current = "";

  const pushCurrent = () => {
    if (current.length > 0) {
      chunks.push(current);
      current = "";
    }
  };

  for (const para of paragraphs) {
    const candidate = current ? `${current}\n${para}` : para;
    if (sizeOf(candidate) <= maxSize) {
      current = candidate;
      continue;
    }

    pushCurrent();
    if (sizeOf(para) <= maxSize) {
      current = para;
      continue;
    }

    // Nếu 1 dòng đơn quá dài, tách theo khoảng trắng / dấu câu
    const tokens = para.split(/(?<=[.!?。！？\s])/);
    for (const token of tokens) {
      if (!token) continue;
      if (sizeOf(current + token) <= maxSize) {
        current += token;
      } else {
        pushCurrent();
        if (sizeOf(token) <= maxSize) {
          current = token;
        } else {
          // Tách cứng theo ký tự (tránh cắt đôi surrogate pair)
          for (const ch of token) {
            if (sizeOf(current + ch) > maxSize) {
              pushCurrent();
            }
            current += ch;
          }
        }
      }
    }
    pushCurrent();
  }

  pushCurrent();
  return chunks;
}

function parseGoogleDictResponse(data) {
  if (!data) return null;

  // Dạng chuẩn khi sl=auto: [["Bản dịch", "en"]] hoặc nhiều đoạn
  if (Array.isArray(data)) {
    let sourceLang = "auto";
    const parts = [];

    for (const item of data) {
      if (typeof item === "string") {
        parts.push(item);
      } else if (Array.isArray(item) && typeof item[0] === "string") {
        parts.push(item[0]);
        if (sourceLang === "auto" && typeof item[1] === "string" && item[1].trim()) {
          sourceLang = item[1].trim();
        }
      }
    }

    const translated = parts.join("");
    if (translated.trim()) {
      return { translated, sourceLang };
    }
  }

  if (typeof data === "object" && Array.isArray(data.sentences)) {
    const translated = data.sentences.map((s) => s?.trans || "").join("");
    const sourceLang = data.src || "auto";
    if (translated.trim()) {
      return { translated, sourceLang };
    }
  }

  return null;
}

/**
 * Dịch bằng Google Translate endpoint client=dict-chrome-ex qua POST (tránh 429 gtx và tránh 414 URL dài)
 */
async function translateWithGoogleEndpoint(endpointUrl, text, targetLang) {
  const chunks = splitTextIntoChunks(text, GOOGLE_CHUNK_MAX_CHARS, false);
  const translatedChunks = [];
  let detectedLang = "auto";

  for (const chunk of chunks) {
    const res = await axios.post(
      `${endpointUrl}?client=dict-chrome-ex&sl=auto&tl=${encodeURIComponent(targetLang)}`,
      qs.stringify({ q: chunk }),
      {
        headers: {
          "User-Agent": BROWSER_UA,
          "Content-Type": "application/x-www-form-urlencoded;charset=utf-8",
          "Accept": "application/json, text/plain, */*"
        },
        timeout: REQUEST_TIMEOUT_MS,
        maxContentLength: MAX_RESPONSE_BYTES
      }
    );

    const parsed = parseGoogleDictResponse(res.data);
    if (!parsed || !parsed.translated) {
      throw new Error(`Invalid response payload from ${endpointUrl}`);
    }

    if (detectedLang === "auto" && parsed.sourceLang && parsed.sourceLang !== "auto") {
      detectedLang = parsed.sourceLang;
    }
    translatedChunks.push(parsed.translated);
  }

  return {
    translated: translatedChunks.join("\n"),
    sourceLang: detectedLang
  };
}

/**
 * Fallback dự phòng bằng MyMemory API khi cả 2 host Google gặp sự cố/rate-limit
 */
async function translateWithMyMemory(text, targetLang) {
  const chunks = splitTextIntoChunks(text, MYMEMORY_CHUNK_MAX_BYTES, true);
  const translatedChunks = [];
  let detectedLang = "auto";

  for (const chunk of chunks) {
    const res = await axios.get("https://api.mymemory.translated.net/get", {
      params: {
        q: chunk,
        langpair: `Autodetect|${targetLang}`
      },
      headers: {
        "User-Agent": BROWSER_UA,
        "Accept": "application/json"
      },
      timeout: REQUEST_TIMEOUT_MS,
      maxContentLength: MAX_RESPONSE_BYTES
    });

    const respStatus = Number(res.data?.responseStatus || 0);
    const respData = res.data?.responseData || {};
    const translatedText = typeof respData.translatedText === "string" ? respData.translatedText : "";

    // MyMemory trả 403 "PLEASE SELECT TWO DISTINCT LANGUAGES" nếu ngôn ngữ gốc trùng ngôn ngữ đích
    if (respStatus === 403 && /TWO DISTINCT LANGUAGES/i.test(translatedText)) {
      if (detectedLang === "auto") detectedLang = targetLang;
      translatedChunks.push(chunk);
      continue;
    }

    if (respStatus !== 200 || !translatedText.trim()) {
      throw new Error(`MyMemory failed (status=${respStatus || res.status})`);
    }

    if (detectedLang === "auto" && typeof respData.detectedLanguage === "string" && respData.detectedLanguage.trim()) {
      detectedLang = respData.detectedLanguage.trim();
    }
    translatedChunks.push(translatedText);
  }

  return {
    translated: translatedChunks.join("\n"),
    sourceLang: detectedLang
  };
}

/**
 * Thực thi chuỗi dịch đa nguồn thật: clients5.google -> translate.googleapis -> MyMemory
 */
async function translateText(text, targetLang = "vi") {
  const errors = [];

  for (const endpoint of GOOGLE_ENDPOINTS) {
    try {
      const result = await translateWithGoogleEndpoint(endpoint, text, targetLang);
      if (result && result.translated) {
        return result;
      }
    } catch (err) {
      const code = err.response?.status || err.code || "ERR";
      errors.push(`${new URL(endpoint).hostname}:${code}`);
    }
  }

  try {
    const fallbackResult = await translateWithMyMemory(text, targetLang);
    if (fallbackResult && fallbackResult.translated) {
      return fallbackResult;
    }
  } catch (err) {
    const code = err.response?.status || err.code || "ERR";
    errors.push(`mymemory:${code}`);
  }

  throw new Error(`Tất cả dịch vụ dịch đều gặp lỗi (${errors.join(", ")})`);
}

/**
 * Trích xuất văn bản cần dịch và ngôn ngữ đích (mặc định: vi)
 * Hỗ trợ bảo toàn xuống dòng từ event.body và chọn ngôn ngữ đích bằng ->xx (vd: !dich ->en Xin chào)
 */
function parseDichInput({ event, args, prefix }) {
  let rawInput = "";
  const body = typeof event?.body === "string" ? event.body : "";
  if (body && body.startsWith(prefix)) {
    const withoutPrefix = body.slice(prefix.length).trimStart();
    const firstSpaceIdx = withoutPrefix.search(/\s/);
    if (firstSpaceIdx !== -1) {
      rawInput = withoutPrefix.slice(firstSpaceIdx).trim();
    }
  } else if (Array.isArray(args) && args.length > 0) {
    rawInput = args.join(" ").trim();
  }

  let targetLang = "vi";
  let text = rawInput;

  // Chỉ nhận cú pháp chọn ngôn ngữ rõ ràng dạng "->en" / "->ja" ở đầu để không nhầm từ tiếng Anh bình thường
  const langMatch = rawInput.match(/^->([a-zA-Z-]{2,5})(?:\s+([\s\S]*))?$/);
  if (langMatch) {
    const normalized = normalizeTargetLang(langMatch[1]);
    if (normalized) {
      targetLang = normalized;
      text = String(langMatch[2] || "").trim();
    }
  }

  if (!text && event?.messageReply && event.messageReply.body) {
    text = String(event.messageReply.body).trim();
  }

  return { text, targetLang };
}

module.exports = {
  name: "dich",
  aliases: ["translate", "trans"],
  category: "tools",
  description: "Dịch mọi ngôn ngữ sang tiếng Việt (hỗ trợ chọn ngôn ngữ đích ->en, ->ja, ->ko, ->zh...)",
  usage:
    "\n!dich [đoạn cần dịch] → Dịch văn bản sang tiếng Việt\n!dich (reply) → Dịch nội dung tin nhắn được reply sang tiếng Việt\n!dich ->en [đoạn cần dịch / reply] → Dịch sang ngôn ngữ chỉ định (en, ja, ko, zh, th, fr...)\n━━━━━━━━━━━━━\n🌐 Tự động nhận diện ngôn ngữ gốc\n💡 Ví dụ: !dich Hello, how are you?",
  permission: 0,
  hasPermission: 0,
  cooldowns: 5,
  translateText,
  parseDichInput,

  execute: async ({ api, event, args, config }) => {
    const { messageID, senderID } = event;
    const threadID = String(event.threadID);
    const prefix = config?.prefix || "!";

    // Cooldown 5s
    const cooldown = checkCooldown({ command: "dich", key: senderID, durationMs: 5000 });
    if (!cooldown.allowed) {
      return api.sendMessage(
        `⏳ Vui lòng chờ ${cooldown.timeLeft}s trước khi dùng lại lệnh này.`,
        threadID,
        messageID
      );
    }

    const { text, targetLang } = parseDichInput({ event, args, prefix });

    if (!text) {
      return api.sendMessage(
        `⚠️ Hãy nhập đoạn cần dịch hoặc reply tin nhắn cần dịch.\n💡 Ví dụ: ${prefix}dich Hello, how are you?`,
        threadID,
        messageID
      );
    }

    if (text.length > MAX_TEXT_LENGTH) {
      return api.sendMessage(
        `⚠️ Đoạn cần dịch quá dài (tối đa ${MAX_TEXT_LENGTH} ký tự).`,
        threadID,
        messageID
      );
    }

    try {
      const { translated, sourceLang } = await translateText(text, targetLang);

      if (!translated) {
        return api.sendMessage("❌ Không thể dịch lúc này. Hãy thử lại sau.", threadID, messageID);
      }

      const msg = `🌐 Dịch (${sourceLang} → ${targetLang}):\n${translated}`;
      return api.sendMessage(msg, threadID, messageID);
    } catch (e) {
      console.error("❌ [Dich] Lỗi dịch:", e.message);
      return api.sendMessage("❌ Lỗi khi dịch. Vui lòng thử lại sau.", threadID, messageID);
    }
  }
};
