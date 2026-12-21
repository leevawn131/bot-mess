"use strict";

const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const nacl = require("tweetnacl");
const sealedbox = require("tweetnacl-sealedbox-js");
const sqlite3 = require("sqlite3");

const BOT_ROOT = path.resolve(__dirname, "../..");
const deviceVault = require(path.resolve(BOT_ROOT, "src/utils/deviceVault"));
const {
  FbCookieJar,
  splitCombinedSetCookieString,
  splitSetCookieHeaders,
  createFbTlsClient,
} = require(path.resolve(BOT_ROOT, "src/utils/fbTlsClient"));
const {
  encryptFacebookPassword,
  extractOfflineBraveCookiesAsync,
  extractEncryptionConfig,
  detectSecurityBlock,
  probeAndRefreshAppState,
  httpReLoginWith2FA,
} = require(path.resolve(BOT_ROOT, "src/utils/fbHttpSessionEngine"));

function encryptV10CookieValue(plainValue, hostKey, withChromium130HashPrefix = false) {
  const key = crypto.pbkdf2Sync("peanuts", "saltysalt", 1, 16, "sha1");
  const iv = Buffer.alloc(16, " ");
  let payload = Buffer.from(plainValue, "utf8");
  if (withChromium130HashPrefix) {
    const hashPrefix = crypto.createHash("sha256").update(hostKey).digest();
    payload = Buffer.concat([hashPrefix, payload]);
  }
  const cipher = crypto.createCipheriv("aes-128-cbc", key, iv);
  const enc = Buffer.concat([cipher.update(payload), cipher.final()]);
  return Buffer.concat([Buffer.from("v10", "utf8"), enc]);
}

function createTempSqliteCookieDb(dbPath, rows) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(dbPath, (openErr) => {
      if (openErr) return reject(openErr);
      db.serialize(() => {
        db.run(
          "CREATE TABLE cookies (name TEXT, encrypted_value BLOB, value TEXT, host_key TEXT, path TEXT, expires_utc INTEGER)",
          (err) => {
            if (err) return reject(err);
          }
        );
        const stmt = db.prepare(
          "INSERT INTO cookies (name, encrypted_value, value, host_key, path, expires_utc) VALUES (?, ?, ?, ?, ?, ?)"
        );
        for (const r of rows) {
          stmt.run(r.name, r.encrypted_value, r.value, r.host_key, r.path, r.expires_utc);
        }
        stmt.finalize((finErr) => {
          db.close((closeErr) => {
            if (finErr || closeErr) return reject(finErr || closeErr);
            resolve();
          });
        });
      });
    });
  });
}

async function testCookieJarAndRfc6265() {
  const combined =
    "datr=abc123; Expires=Wed, 15 Dec 2027 12:00:00 GMT; Path=/; Domain=.facebook.com; HttpOnly, " +
    "xs=secret_xs_token_val; Expires=Thu, 16 Dec 2027 12:00:00 GMT; Path=/; Domain=.facebook.com; Secure, " +
    "c_user=1000123456789; Path=/; Domain=.facebook.com";

  const split = splitCombinedSetCookieString(combined);
  assert.strictEqual(split.length, 3, "Phải tách đúng 3 cookie bất chấp dấu phẩy trong Expires");

  const jar = new FbCookieJar();
  const fakeHeaders = new Headers();
  fakeHeaders.append("set-cookie", "datr=abc123; Expires=Wed, 15 Dec 2027 12:00:00 GMT; Path=/; Domain=.facebook.com");
  fakeHeaders.append("set-cookie", "xs=secret_xs_token_val; Expires=Thu, 16 Dec 2027 12:00:00 GMT; Path=/; Domain=.facebook.com");
  fakeHeaders.append("set-cookie", "c_user=1000123456789; Path=/; Domain=.facebook.com");

  for (const sc of splitSetCookieHeaders(fakeHeaders)) {
    jar.setFromHeader(sc, "https://www.facebook.com/");
  }

  assert.strictEqual(jar.getCookieValue("c_user"), "1000123456789");
  assert.strictEqual(jar.getCookieValue("xs"), "secret_xs_token_val");
  assert.ok(jar.getCookieHeader("https://www.facebook.com/").includes("xs=secret_xs_token_val"));

  // Xóa cookie khi Meta trả xs=deleted
  jar.setFromHeader("xs=deleted; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; Domain=.facebook.com", "https://www.facebook.com/");
  assert.strictEqual(jar.getCookieValue("xs"), null, "xs=deleted phải xóa sạch cookie khỏi Jar");

  const exported = jar.exportAppState();
  assert.strictEqual(exported.length, 2);
  for (const item of exported) {
    for (const field of ["key", "value", "domain", "path", "hostOnly", "creation", "lastAccessed", "expires"]) {
      assert.ok(Object.prototype.hasOwnProperty.call(item, field), `Thiếu trường FCA ${field}`);
    }
  }
  console.log("[PASS] 1. FbCookieJar & RFC-6265 Set-Cookie Parser + FCA 8-field export");
}

async function testPwdBrowser5EncryptionRoundTrip() {
  const kp = nacl.box.keyPair();
  const pubHex = Buffer.from(kp.publicKey).toString("hex");
  const keyId = 42;
  const ts = 1700000000;
  const plain = "MyS3cret!Pass@2026";

  const encoded = await encryptFacebookPassword(keyId, pubHex, plain, ts);
  assert.ok(encoded.startsWith(`#PWD_BROWSER:5:${ts}:`), "Sai tiền tố #PWD_BROWSER:5");

  const b64 = encoded.split(":")[3];
  const raw = Buffer.from(b64, "base64");
  assert.strictEqual(raw[0], 1, "Header byte[0] phải là 1");
  assert.strictEqual(raw[1], keyId, "Byte[1] phải khớp keyId");
  const sealedLen = raw.readUInt16LE(2);
  assert.strictEqual(sealedLen, 80, "SealedBox cho 32-byte AES key phải dài đúng 80 bytes");

  const sealedKey = new Uint8Array(raw.subarray(4, 4 + sealedLen));
  const authTag = raw.subarray(4 + sealedLen, 4 + sealedLen + 16);
  const ciphertext = raw.subarray(4 + sealedLen + 16);

  const aesKeyRaw = sealedbox.open(sealedKey, kp.publicKey, kp.secretKey);
  assert.ok(aesKeyRaw && aesKeyRaw.length === 32, "Mở niêm phong SealedBox thất bại");

  const decipher = crypto.createDecipheriv("aes-256-gcm", Buffer.from(aesKeyRaw), Buffer.alloc(12, 0));
  decipher.setAAD(Buffer.from(String(ts), "utf8"));
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  assert.strictEqual(decrypted, plain, "Mật khẩu giải mã round-trip phải khớp nguyên bản");

  console.log("[PASS] 2. Mã hóa #PWD_BROWSER:5 (NaCl SealedBox + AES-256-GCM Round-Trip)");
}

async function testDeviceVaultAndCircuitBreaker(tmpDir) {
  const vaultPath = path.join(tmpDir, "vault.json");
  const prof = "TestProfile_1";

  deviceVault.harvestDeviceCookies(
    prof,
    [
      { key: "datr", value: "trusted_datr_xyz" },
      { key: "sb", value: "trusted_sb_abc" },
      { key: "c_user", value: "1000999888777" },
    ],
    {},
    vaultPath
  );

  // Nạp lại mảng có datr="deleted" và thiếu sb -> KHÔNG được ghi đè mất datr/sb cũ
  deviceVault.harvestDeviceCookies(
    prof,
    [
      { key: "datr", value: "deleted" },
      { key: "xs", value: "new_xs_token" },
    ],
    {},
    vaultPath
  );

  const fp = deviceVault.getProfileFingerprint(prof, vaultPath);
  assert.strictEqual(fp.datr, "trusted_datr_xyz", "Không được xóa datr cũ khi nhận giá trị deleted");
  assert.strictEqual(fp.sb, "trusted_sb_abc", "Không được làm mất sb cũ");
  assert.strictEqual(fp.uid, "1000999888777");

  const seeds = deviceVault.buildSeedCookiesForLogin(prof, vaultPath);
  assert.ok(seeds.some((c) => c.key === "datr" && c.value === "trusted_datr_xyz"));
  assert.ok(seeds.some((c) => c.key === "sb" && c.value === "trusted_sb_abc"));

  // Circuit breaker cooldown 30 phút
  assert.strictEqual(deviceVault.canAttemptHttpLogin(prof, 30 * 60 * 1000, vaultPath).allowed, true);
  deviceVault.recordHttpLoginAttempt(prof, "unsupported_2fa_challenge", vaultPath);
  const gate = deviceVault.canAttemptHttpLogin(prof, 30 * 60 * 1000, vaultPath);
  assert.strictEqual(gate.allowed, false, "Phải chặn gọi HTTP Re-Login lần 2 trong thời gian cooldown");
  assert.ok(gate.remainMs > 0);

  // MQTT GUID phải cố định giữa các lần gọi / restart
  const guid1 = deviceVault.getOrCreateMqttGuid(prof, vaultPath);
  const guid2 = deviceVault.getOrCreateMqttGuid(prof, vaultPath);
  assert.ok(/^[0-9a-f-]{32,40}$/i.test(guid1), "mqttGuid phải là UUID hợp lệ");
  assert.strictEqual(guid1, guid2, "mqttGuid không được đổi ngẫu nhiên giữa các lần gọi");

  console.log("[PASS] 3. deviceVault bảo tồn datr/sb, cố định mqttGuid & Circuit Breaker cooldown");
}

async function testOfflineBraveSqliteAsync(tmpDir) {
  const dbPath = path.join(tmpDir, "Cookies");
  const vaultPath = path.join(tmpDir, "sqlite_vault.json");
  const futureWindowsMicros = (Date.now() + 30 * 86400000 + 11644473600000) * 1000;

  await createTempSqliteCookieDb(dbPath, [
    {
      name: "c_user",
      encrypted_value: encryptV10CookieValue("1000555666777", ".facebook.com", false),
      value: "",
      host_key: ".facebook.com",
      path: "/",
      expires_utc: futureWindowsMicros,
    },
    {
      name: "xs",
      encrypted_value: encryptV10CookieValue("42%3Aabcdef_xs_token_130", ".facebook.com", true),
      value: "",
      host_key: ".facebook.com",
      path: "/",
      expires_utc: futureWindowsMicros,
    },
    {
      name: "datr",
      encrypted_value: encryptV10CookieValue("datr_sqlite_val", ".facebook.com", true),
      value: "",
      host_key: ".facebook.com",
      path: "/",
      expires_utc: futureWindowsMicros,
    },
  ]);

  const res = await extractOfflineBraveCookiesAsync("TestSqliteProf", null, {
    cookieDbPath: dbPath,
    vaultPath,
  });

  assert.strictEqual(res.hasSession, true, "Phải giải mã đủ c_user + xs từ SQLite");
  const cUser = res.cookies.find((c) => c.key === "c_user");
  const xs = res.cookies.find((c) => c.key === "xs");
  const datr = res.cookies.find((c) => c.key === "datr");
  assert.strictEqual(cUser?.value, "1000555666777", "Giải mã v10 truyền thống sai");
  assert.strictEqual(xs?.value, "42%3Aabcdef_xs_token_130", "Giải mã v10 có tiền tố SHA256 Chromium 130+ sai");
  assert.strictEqual(datr?.value, "datr_sqlite_val");

  console.log("[PASS] 4. extractOfflineBraveCookiesAsync (v10 + Chromium 130+ SHA-256 prefix)");
}

async function testSecurityClassificationAndMockProbe(tmpDir) {
  assert.strictEqual(detectSecurityBlock("https://www.facebook.com/checkpoint/828281030927956/", "").type, "checkpoint");
  assert.strictEqual(detectSecurityBlock("https://www.facebook.com/checkpoint/601051028565049/", "").type, "scraping_warning_601");
  assert.strictEqual(detectSecurityBlock("https://www.facebook.com/login/", "<div>Tôi không phải là người máy</div>").type, "captcha");

  const vaultPath = path.join(tmpDir, "probe_vault.json");
  const mockClient = {
    userAgent: deviceVault.DEFAULT_LINUX_CHROME_UA,
    async request(url, { jar }) {
      if (url.includes("/api/graphql/") && jar.getCookieValue("xs") === "needs_601") {
        jar.setFromHeader("xs=refreshed_xs_token_ok; Domain=.facebook.com; Path=/", "https://www.facebook.com/");
        return { status: 200, ok: true, url, body: '{"data":{}}' };
      }
      if (url === "https://www.facebook.com/") {
        if (jar.getCookieValue("xs") === "refreshed_xs_token_ok") {
          return {
            status: 200,
            ok: true,
            url: "https://www.facebook.com/",
            body: '["DTSGInitData",[],{"token":"NAf_dtsg_mock_token","async_get_token":"1"}]',
          };
        }
        if (jar.getCookieValue("xs") === "needs_601") {
          return {
            status: 200,
            ok: true,
            url: "https://www.facebook.com/checkpoint/601051028565049/",
            body: '["DTSGInitData",[],{"token":"NAf_cp_dtsg","async_get_token":"1"}] FBScrapingWarningMutation',
          };
        }
      }
      return { status: 200, ok: true, url: "https://www.facebook.com/login/", body: '"USER_ID":"0"' };
    },
  };

  const probeRes = await probeAndRefreshAppState(
    "MockProf",
    [
      { key: "c_user", value: "1000111222333", domain: "facebook.com", path: "/" },
      { key: "xs", value: "needs_601", domain: "facebook.com", path: "/" },
      { key: "datr", value: "mock_datr_keep", domain: "facebook.com", path: "/" },
    ],
    { client: mockClient, vaultPath }
  );

  assert.strictEqual(probeRes.ok, true, "Phải tự gỡ soft-checkpoint 601051028565049 và lấy lại xs mới");
  assert.strictEqual(probeRes.appState.find((c) => c.key === "xs")?.value, "refreshed_xs_token_ok");
  assert.strictEqual(probeRes.fb_dtsg, "NAf_dtsg_mock_token", "probeAndRefreshAppState phải trả về fb_dtsg mới");
  assert.ok(typeof probeRes.jazoest === "string" && /^\d+$/.test(probeRes.jazoest), "probeAndRefreshAppState phải trả về jazoest hợp lệ");

  // Kiểm tra impit real init + đo RSS RAM
  const tlsClient = createFbTlsClient();
  assert.strictEqual(typeof tlsClient.request, "function");

  // Kiểm tra httpReLoginWith2FA không gửi plaintext nếu HTML không có encryption key
  const noKeyRes = await httpReLoginWith2FA(
    "MockLoginProf",
    { email: "a@b.com", password: "pw" },
    {
      vaultPath,
      client: {
        userAgent: deviceVault.DEFAULT_LINUX_CHROME_UA,
        async request() {
          return { status: 200, ok: true, url: "https://www.facebook.com/login/", body: "<html>no key</html>" };
        },
      },
    }
  );
  assert.strictEqual(noKeyRes.ok, false);
  assert.strictEqual(noKeyRes.status, "unsupported_login_flow");

  const rssMB = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1);
  console.log(`[PASS] 5. Security classification, 601 auto-dismiss, impit init & RSS=${rssMB} MB`);
  assert.ok(Number(rssMB) < 120, `RSS quá cao: ${rssMB} MB`);
}

function testEncryptionConfigParsing() {
  const fbPub = "45b5d6d3ec2a4d9f742e9d4d272314f56cb112a3d9432fba0a5f2e3cc7997354";
  const igPub = "a3167b5289e2b0e5274c6c2dfbc8f7830695320213b14aa165fd77a28d8daf2a";

  // 1. CAA Feta Login HTML có cả InstagramPasswordEncryption phía trước -> phải lấy đúng key 38 của Facebook
  const caaHtml =
    `["InstagramPasswordEncryption",[],{"key_id":"22","public_key":"${igPub}","version":"10"},7339]` +
    `"caa_password_encryption_data":{"encryption_data":{"key_id":38,"public_key":"${fbPub}"}}`;
  const caaParsed = extractEncryptionConfig(caaHtml);
  assert.deepStrictEqual(caaParsed, { keyId: 38, publicKey: fbPub }, "Phải trích đúng key_id CAA Facebook và bỏ qua Instagram");

  // 2. Classic camelCase HTML vẫn phải chạy đúng
  const classicHtml = `{"keyId":124,"publicKey":"${fbPub}"}`;
  const classicParsed = extractEncryptionConfig(classicHtml);
  assert.deepStrictEqual(classicParsed, { keyId: 124, publicKey: fbPub });

  // 3. HTML chỉ có InstagramPasswordEncryption mà không có block Facebook -> phải trả null
  const onlyIgHtml = `["InstagramPasswordEncryption",[],{"key_id":"22","public_key":"${igPub}","version":"10"}]`;
  assert.strictEqual(extractEncryptionConfig(onlyIgHtml), null, "Không được nhận nhầm key Instagram thành key Facebook");

  console.log("[PASS] 6. extractEncryptionConfig (Classic camelCase + CAA Feta snake_case, bỏ qua Instagram)");
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "botmess-light-test-"));
  try {
    await testCookieJarAndRfc6265();
    await testPwdBrowser5EncryptionRoundTrip();
    await testDeviceVaultAndCircuitBreaker(tmpDir);
    await testOfflineBraveSqliteAsync(tmpDir);
    await testSecurityClassificationAndMockProbe(tmpDir);
    testEncryptionConfigParsing();
    console.log("\nALL LIGHTWEIGHT SESSION TESTS PASSED!");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("TEST FAILED:", err);
    process.exit(1);
  });
