"use strict";

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const net = require("net");
const os = require("os");
const path = require("path");
const sqlite3 = require("sqlite3");

const BOT_ROOT = path.resolve(__dirname, "../..");
const { DEFAULT_LINUX_CHROME_UA } = require(path.resolve(BOT_ROOT, "src/utils/deviceVault"));

function queryJournalMode(dbPath) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(dbPath, sqlite3.OPEN_READONLY, (err) => {
      if (err) return reject(err);
      db.get("PRAGMA journal_mode;", (qErr, row) => {
        db.close(() => {
          if (qErr) return reject(qErr);
          resolve(row ? row.journal_mode : null);
        });
      });
    });
  });
}

async function testNoRogueServerAndFastConfig() {
  let listenCalls = 0;
  const origListen = net.Server.prototype.listen;
  net.Server.prototype.listen = function () {
    listenCalls++;
    return origListen.apply(this, arguments);
  };

  try {
    require(path.resolve(BOT_ROOT, "includes/f"));
    require(path.resolve(BOT_ROOT, "includes/f/Main"));
  } finally {
    net.Server.prototype.listen = origListen;
  }

  assert.strictEqual(listenCalls, 0, "includes/f không được tự ý mở Express server port!");
  assert.strictEqual(global.Fca.Require.FastConfig.HTML.HTML, false);
  assert.strictEqual(global.Fca.Require.FastConfig.BroadCast, false);
  assert.strictEqual(global.Fca.Require.FastConfig.AntiGetInfo.AntiGetThreadInfo, true);
  console.log("[PASS] 1. Nạp includes/f & Main.js không mở rogue port (listenCalls=0), AntiGetThreadInfo=true");
}

async function testImpitUtilsGetAndPostContract() {
  const utils = require(path.resolve(BOT_ROOT, "includes/f/utils"));
  let lastGetHeaders = null;
  let lastGetCookie = null;
  let lastPostInfo = null;

  const server = http.createServer((req, res) => {
    if (req.url.startsWith("/start")) {
      res.statusCode = 302;
      res.setHeader("Location", "/step2?ok=1");
      res.setHeader("Set-Cookie", "hop1=val1; Path=/");
      res.end("redirecting");
      return;
    }

    if (req.url.startsWith("/step2")) {
      lastGetHeaders = req.headers;
      lastGetCookie = req.headers.cookie || "";
      res.statusCode = 200;
      res.setHeader("Set-Cookie", "hop2=val2; Path=/");
      res.setHeader("Content-Type", "text/html");
      res.end("<html>ok</html>");
      return;
    }

    if (req.url.startsWith("/api")) {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        lastPostInfo = {
          headers: req.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        };
        res.statusCode = 302;
        res.setHeader("Location", "/after-post");
        res.setHeader("Set-Cookie", "postcookie=ok; Path=/");
        res.end("posted");
      });
      return;
    }

    res.statusCode = 404;
    res.end("not found");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  try {
    const jar = utils.getJar();
    const getRes = await utils.get(
      `http://127.0.0.1:${port}/start`,
      jar,
      { extra: { nested: 1 } },
      { userAgent: DEFAULT_LINUX_CHROME_UA },
      { noRef: true }
    );

    assert.strictEqual(getRes.statusCode, 200);
    assert.ok(getRes.request.uri.href.includes("/step2?ok=1"), "GET phải tự follow redirect 302");
    assert.ok(Array.isArray(getRes.headers["set-cookie"]) && getRes.headers["set-cookie"].length === 2);
    assert.ok(lastGetCookie.includes("hop1=val1"), "Redirect hop 2 phải nhận cookie từ hop 1");
    assert.strictEqual(lastGetHeaders["user-agent"], DEFAULT_LINUX_CHROME_UA);
    assert.strictEqual(lastGetHeaders["sec-fetch-mode"], "navigate");
    assert.strictEqual(lastGetHeaders["sec-fetch-dest"], "document");
    assert.ok(lastGetHeaders["sec-ch-ua"], "GET phải có header Sec-CH-UA");
    assert.strictEqual(lastGetHeaders["content-type"], undefined, "GET HTML không được gắn Content-Type form");
    assert.strictEqual(lastGetHeaders["origin"], undefined, "GET HTML không được gắn Origin");
    assert.strictEqual(lastGetHeaders["referer"], undefined, "noRef=true không được gắn Referer");

    const postRes = await utils.post(
      `http://127.0.0.1:${port}/api`,
      jar,
      { image_ids: ["111"], meta: { type: "photo" } },
      { userAgent: DEFAULT_LINUX_CHROME_UA },
      { region: "SIN" },
      { "X-Custom-Header": "ok123" }
    );

    assert.strictEqual(postRes.statusCode, 302, "POST không được tự nuốt 302 redirect");
    assert.strictEqual(postRes.headers.location, "/after-post");
    assert.strictEqual(lastPostInfo.headers["x-msgr-region"], "SIN");
    assert.strictEqual(lastPostInfo.headers["x-custom-header"], "ok123");
    assert.strictEqual(lastPostInfo.headers["origin"], "https://www.facebook.com");
    assert.strictEqual(lastPostInfo.headers["content-type"], "application/x-www-form-urlencoded");
    assert.ok(lastPostInfo.body.includes("image_ids%5B0%5D=111") || lastPostInfo.body.includes("image_ids[0]=111"));
    assert.ok(lastPostInfo.body.includes("meta%5Btype%5D=photo") || lastPostInfo.body.includes("meta[type]=photo"));
    assert.ok(jar.getCookieString(`http://127.0.0.1:${port}/`).includes("postcookie=ok"));

    console.log("[PASS] 2. includes/f/utils.js (impit GET/POST, headers Chrome 131 Linux, redirect & qs)");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function testReleaseMemorySafety() {
  const MemoryManager = require(path.resolve(BOT_ROOT, "includes/f/Extra/Src/Release_Memory"));
  const mm = new MemoryManager({
    interval: 10,
    smartReleaseEnabled: true,
    allowLog: false,
    warningThreshold: 0.99,
    releaseThreshold: 0.99,
    maxThreshold: 0.99,
  });

  // Kiểm tra gọi releaseMemory không crash `gc is not defined` trên Node 24
  let releasedCalled = false;
  mm.on("memoryReleased", () => {
    releasedCalled = true;
  });
  mm.releaseMemory(0.85);
  assert.strictEqual(releasedCalled, true);

  // Mô phỏng lịch sử dài > 100 phần tử và chạy timer ngắn để kiểm chứng giới hạn mảng <= 100
  mm.memoryUsageHistory = new Array(250).fill(0.5);
  mm.start();
  await new Promise((r) => setTimeout(r, 35));
  mm.stop();
  assert.ok(
    mm.memoryUsageHistory.length <= 100,
    `memoryUsageHistory phải bị giới hạn <= 100 (hiện có ${mm.memoryUsageHistory.length})`
  );

  console.log("[PASS] 3. Release_Memory.js an toàn Node 24 (không crash gc, history <= 100)");
}

async function testHorizonDatabaseWalAndE2eeController() {
  require(path.resolve(BOT_ROOT, "includes/f/Extra/Database"));
  const syntheticPath = path.resolve(BOT_ROOT, "Horizon_Database/SyntheticDatabase.sqlite");
  const mode = await queryJournalMode(syntheticPath);
  assert.strictEqual(String(mode).toLowerCase(), "wal", `SyntheticDatabase phải ở chế độ WAL (actual=${mode})`);

  const { FBClient } = require(path.resolve(BOT_ROOT, "includes/f/node_modules/fb-messenger-e2ee"));
  const client = new FBClient({
    appState: [{ key: "c_user", value: "1000", domain: "facebook.com", path: "/" }],
    platform: "facebook",
  });
  assert.ok(client.controller && typeof client.controller === "object", "FBClient phải có controller nội bộ");

  const mainSource = fs.readFileSync(path.resolve(BOT_ROOT, "includes/f/Main.js"), "utf8");
  const declIdx = mainSource.indexOf("var ctx, api, defaultFuncs;");
  const assignIdx = mainSource.indexOf("defaultFuncs = Obj.defaultFuncs;");
  const adapterIdx = mainSource.indexOf("const e2eeApiAdapter = {");
  assert.ok(declIdx > -1, "Main.js phải khai báo defaultFuncs trong loginHelper");
  assert.ok(assignIdx > declIdx && assignIdx < adapterIdx, "Main.js phải gán defaultFuncs = Obj.defaultFuncs trước e2eeApiAdapter");
  assert.ok(mainSource.includes("applyRefreshedSession: function applyRefreshedSession"), "Main.js phải hỗ trợ applyRefreshedSession");
  assert.ok(mainSource.includes("ctx.fb_dtsg = cleanDtsg") && mainSource.includes("ctx.ttstamp =") && mainSource.includes("ctx.jar.setCookie"), "applyRefreshedSession phải cập nhật ctx.fb_dtsg, ctx.ttstamp và ctx.jar");

  const indexSource = fs.readFileSync(path.resolve(BOT_ROOT, "index.js"), "utf8");
  assert.ok(!indexSource.includes("fs.unlinkSync(blockedProfileAppstate)"), "index.js không được xóa appstate khi gặp 1357004/1390008");
  assert.ok(indexSource.includes("SESSION_KEEPALIVE_INTERVAL_MS"), "index.js phải có bộ tự làm mới phiên định kỳ 12h");
  assert.ok(indexSource.includes("api.applyRefreshedSession("), "index.js phải gọi hot-refresh api.applyRefreshedSession");

  console.log("[PASS] 4. Horizon SyntheticDatabase WAL mode, FBClient controller, E2EE defaultFuncs & hot-refresh guards ready");
}

function testForcedFetchFormattingAndNullSafety() {
  const listenMqttMod = require(path.resolve(BOT_ROOT, "includes/f/src/listenMqtt"));
  const fmt = listenMqttMod._formatForcedFetchUserMessage;
  assert.strictEqual(typeof fmt, "function", "listenMqtt phải export _formatForcedFetchUserMessage");

  // 1. Raven view-once (ảnh/video xem 1 lần)
  const ravenRes = fmt(
    {
      __typename: "UserMessage",
      message_id: "mid.raven1",
      message_sender: { id: "61594318724024" },
      timestamp_precise: "1797316081550",
      tags_list: ["inbox", "raven:unread", "source:chat:orca"],
      message: { text: "", ranges: [] },
      extensible_attachment: {
        legacy_attachment_id: null,
        story_attachment: {
          title_with_entities: { text: "Tin nhắn không hiển thị" },
          description: { text: "Loại tin nhắn này hiện không được hỗ trợ." },
          url: null,
          media: null,
          source: null,
          properties: [],
          subattachments: [],
        },
      },
      blob_attachments: [],
      sticker: null,
    },
    "1831714464742521"
  );
  assert.strictEqual(ravenRes.summary, "Đã gửi ảnh/video xem 1 lần");
  assert.strictEqual(ravenRes.event.body, "", "Không được giả lập text vào event.body");
  assert.strictEqual(ravenRes.event.attachments[0].type, "view_once");
  assert.strictEqual(ravenRes.event.attachments[0].isViewOnce, true);
  assert.strictEqual(ravenRes.event.forcedFetchSummary, "Đã gửi ảnh/video xem 1 lần");

  // 2. Null extensible_attachment không được văng TypeError
  const nullExtRes = fmt(
    {
      __typename: "UserMessage",
      message_id: "mid.null1",
      message_sender: { id: "1000123" },
      timestamp_precise: "1797316081555",
      tags_list: ["inbox"],
      message: { text: "hello", ranges: [] },
      extensible_attachment: null,
      blob_attachments: [],
      sticker: null,
    },
    "999999999999999"
  );
  assert.strictEqual(nullExtRes.event.body, "hello");
  assert.deepStrictEqual(nullExtRes.event.attachments, []);

  // 3. Unsupported non-raven XMA
  const xmaRes = fmt(
    {
      __typename: "UserMessage",
      message_id: "mid.xma1",
      message_sender: { id: "1000123" },
      timestamp_precise: "1797316081560",
      tags_list: ["inbox", "source:chat:orca"],
      message: { text: "", ranges: [] },
      extensible_attachment: {
        legacy_attachment_id: null,
        story_attachment: {
          title_with_entities: { text: "Tin nhắn không hiển thị" },
          description: { text: "Loại tin nhắn này hiện không được hỗ trợ." },
          url: null,
          media: null,
          properties: [],
          subattachments: [],
        },
      },
    },
    "999999999999999"
  );
  assert.strictEqual(xmaRes.event.attachments[0].type, "unsupported_xma");
  assert.strictEqual(xmaRes.event.attachments[0].isUnsupported, true);

  console.log("[PASS] 5. ForcedFetch view_once (raven), unsupported_xma & null-safety");
}

async function testImpitPostFormDataMultipart() {
  const utils = require(path.resolve(BOT_ROOT, "includes/f/utils"));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "fca-upload-test-"));
  const sampleMp3 = path.join(tmpDir, "demo_track.mp3");
  fs.writeFileSync(sampleMp3, Buffer.from("ID3_FAKE_MP3_BYTES_123456"));

  let received = null;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      received = {
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      res.statusCode = 200;
      res.setHeader("Set-Cookie", "upload_ok=yes; Path=/");
      res.end('for (;;);{"payload":{"metadata":[{"audio_id":"999"}]}}');
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  try {
    const jar = utils.getJar();
    const res = await utils.postFormData(
      `http://127.0.0.1:${port}/ajax/mercury/upload.php`,
      jar,
      {
        upload_1024: fs.createReadStream(sampleMp3),
        voice_clip: "true",
      },
      { dpr: 1 },
      { userAgent: DEFAULT_LINUX_CHROME_UA },
      {}
    );

    assert.strictEqual(res.statusCode, 200);
    assert.ok(received.url.includes("dpr=1"), "postFormData phải giữ nguyên query params");
    assert.ok(
      /^multipart\/form-data;\s*boundary=----WebKitFormBoundary[A-Za-z0-9]{16}$/.test(received.headers["content-type"]),
      `Content-Type phải dùng Chrome WebKitFormBoundary, nhận được: ${received.headers["content-type"]}`
    );
    assert.strictEqual(received.headers["user-agent"], DEFAULT_LINUX_CHROME_UA);
    assert.ok(received.headers["sec-ch-ua"], "postFormData qua impit phải có Sec-CH-UA");
    assert.ok(received.body.includes('filename="demo_track.mp3"'), "Multipart phải giữ đúng filename từ ReadStream");
    assert.ok(received.body.includes("Content-Type: audio/mpeg"), "Multipart phải nhận diện đúng MIME audio/mpeg");
    assert.ok(received.body.includes("ID3_FAKE_MP3_BYTES_123456"), "Multipart phải chứa đủ nội dung stream");
    assert.ok(received.body.includes('name="voice_clip"\r\n\r\ntrue'), "Multipart phải chứa trường text");
    assert.ok(jar.getCookieString(`http://127.0.0.1:${port}/`).includes("upload_ok=yes"), "postFormData phải sync Set-Cookie về jar");

    console.log("[PASS] 6. includes/f/utils.js postFormData (impit + Chrome WebKitFormBoundary + ReadStream + Set-Cookie)");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  await testNoRogueServerAndFastConfig();
  await testImpitUtilsGetAndPostContract();
  await testReleaseMemorySafety();
  await testHorizonDatabaseWalAndE2eeController();
  testForcedFetchFormattingAndNullSafety();
  await testImpitPostFormDataMultipart();
  console.log("\nALL FCA INCLUDES UPGRADE TESTS PASSED!");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("FCA TEST FAILED:", err);
    process.exit(1);
  });
