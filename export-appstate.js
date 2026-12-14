const axios = require('axios');
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const { exec, execSync, spawn } = require('child_process');
const os = require('os');
require('dotenv').config({ path: path.resolve(__dirname, '.env') });

const deviceVault = require(path.resolve(__dirname, 'src/utils/deviceVault'));
const fbHttpSessionEngine = require(path.resolve(__dirname, 'src/utils/fbHttpSessionEngine'));

// ==========================================
// CẤU HÌNH
// ==========================================
const CHROME_IP = process.env.CHROME_IP || '127.0.0.1';
const CHROME_PORT = process.env.CHROME_PORT || '9222';
const APPSTATE_PATH = path.resolve(__dirname, 'runtime', 'appstate.json');
const LEGACY_APPSTATE_PATH = path.resolve(__dirname, 'appstate.json');
const RESTART_CMD = process.env.RESTART_CMD || 'pm2 restart botmess';

function getAvailableMemoryMB() {
    try {
        if (fs.existsSync('/proc/meminfo')) {
            const meminfo = fs.readFileSync('/proc/meminfo', 'utf8');
            const match = meminfo.match(/MemAvailable:\s+(\d+)\s+kB/i);
            if (match && match[1]) {
                return Math.floor(parseInt(match[1], 10) / 1024);
            }
        }
    } catch (_) {}
    return Math.floor(os.freemem() / (1024 * 1024));
}

function getRunningBraveUserDataDir() {
    try {
        const stdout = execSync("ps aux | grep brave | grep -v grep", { encoding: 'utf8' });
        const match = stdout.match(/--user-data-dir=([^\s"'\\]+)/);
        if (match && match[1]) {
            console.log(`[+] Tìm thấy user-data-dir của Brave đang chạy: ${match[1]}`);
            return match[1];
        }
    } catch (e) {
        // ignore
    }
    return null;
}

function getBraveUserDataDir() {
    if (process.env.CHROME_PROFILE_PATH) {
        return process.env.CHROME_PROFILE_PATH;
    }
    const runningDir = getRunningBraveUserDataDir();
    if (runningDir) return runningDir;

    const homedir = os.homedir();
    return path.join(homedir, '.config/BraveSoftware/Brave-Browser');
}

function getBraveProfileDirectories(userDataDir) {
    let targetProfiles = null;
    const accountProfilesPath = path.join(__dirname, 'runtime', 'account_profiles.json');
    if (fs.existsSync(accountProfilesPath)) {
        try {
            const config = JSON.parse(fs.readFileSync(accountProfilesPath, 'utf8'));
            if (Array.isArray(config.clusters)) {
                targetProfiles = [];
                for (const c of config.clusters) {
                    const activeP = c.active_profile || (c.profiles ? c.profiles[0] : null);
                    if (activeP && !targetProfiles.includes(activeP)) targetProfiles.push(activeP);
                }
            }
        } catch (e) {}
    }

    if (!userDataDir) return targetProfiles && targetProfiles.length > 0 ? targetProfiles : ['Default'];
    try {
        if (!fs.existsSync(userDataDir)) return targetProfiles && targetProfiles.length > 0 ? targetProfiles : ['Default'];
        const files = fs.readdirSync(userDataDir);
        const candidates = [];
        
        for (const file of files) {
            if (file === 'Default' || file.startsWith('Profile ')) {
                if (targetProfiles && targetProfiles.length > 0 && !targetProfiles.includes(file)) {
                    continue; // Bỏ qua profile không thuộc active_profile của các Cụm hiện tại
                }
                const fullPath = path.join(userDataDir, file);
                try {
                    const stat = fs.statSync(fullPath);
                    if (stat.isDirectory()) {
                        let mtime = stat.mtimeMs;
                        const prefPath = path.join(fullPath, 'Preferences');
                        if (fs.existsSync(prefPath)) {
                            mtime = fs.statSync(prefPath).mtimeMs;
                        }
                        candidates.push({ name: file, mtime });
                    }
                } catch (e) {}
            }
        }
        
        if (candidates.length > 0) {
            candidates.sort((a, b) => b.mtime - a.mtime);
            return candidates.map(c => c.name);
        }
    } catch (e) {}
    return targetProfiles && targetProfiles.length > 0 ? targetProfiles : ['Default'];
}

function getBraveExecutablePath() {
    const paths = [
        '/usr/bin/brave-browser',
        '/usr/bin/brave',
        '/opt/brave.com/brave/brave-browser',
        '/snap/bin/brave'
    ];
    for (const p of paths) {
        if (fs.existsSync(p)) return p;
    }
    return '/usr/bin/brave-browser';
}

function removeBraveLockFiles(profilePath, profileDirName = '') {
    if (!profilePath) return;
    const lockFiles = ['SingletonLock', 'SingletonCookie', 'SingletonSocket', 'lockfile'];
    const dirsToCheck = [profilePath];
    if (profileDirName) {
        dirsToCheck.push(path.join(profilePath, profileDirName));
    }
    for (const d of dirsToCheck) {
        for (const file of lockFiles) {
            const filePath = path.join(d, file);
            try {
                if (fs.existsSync(filePath) || fs.lstatSync(filePath).isSymbolicLink()) {
                    fs.unlinkSync(filePath);
                }
            } catch (e) {}
        }
    }
}

function getBotUIDFallback() {
    try {
        const filePath = path.join(__dirname, 'modules', 'data', 'memberNicknames.json');
        if (fs.existsSync(filePath)) {
            const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            for (const group of Object.values(data)) {
                for (const [uid, nickname] of Object.entries(group)) {
                    if (nickname.includes('Bot') || nickname.includes('bot') || nickname.includes('『 / 』')) {
                        return uid;
                    }
                }
            }
        }
    } catch (e) {}
    return "61589883934433"; // UID mặc định của Bot
}

async function cleanupBrowser(browser, spawnedBraveProc, isCDP, shouldCloseCDPBrowser) {
    try {
        if (browser) {
            const contexts = typeof browser.contexts === 'function' ? browser.contexts() : [browser];
            for (const ctx of contexts) {
                const pages = ctx.pages ? ctx.pages() : [];
                for (const p of pages) {
                    await p.close().catch(() => {});
                }
            }
            console.log('[+] Đã đóng tất cả các tab đang mở.');
            await browser.close().catch(() => {});
            console.log('[+] Đã đóng hẳn trình duyệt hoàn toàn.');
        }
    } catch (e) {}

    if (shouldCloseCDPBrowser && spawnedBraveProc) {
        try {
            if (process.platform === 'win32') {
                execSync(`taskkill /pid ${spawnedBraveProc.pid} /T /F`);
            } else {
                process.kill(-spawnedBraveProc.pid, 'SIGTERM');
            }
            console.log('[+] Đã đóng tiến trình Brave GUI.');
        } catch (e) {
            try {
                spawnedBraveProc.kill('SIGTERM');
            } catch (err) {}
        }
    }

    // Đóng browser context sạch sẽ bằng API của Playwright
}

function getCredentialsForProfile(profileName = "", profileIndex = 0) {
    let emailVal = "";
    let passVal = "";
    let twoFactorSecret = "";
    let gmailPassVal = "";

    let rawName = String(profileName || "").trim();
    let numMatch = rawName.match(/(\d+)/);
    let pNum = numMatch ? parseInt(numMatch[1], 10) : null;
    let isDefault = /default/i.test(rawName) || (pNum === null && rawName === "");

    // 1. Danh sách key chính xác cho Profile này trong .env
    const specificKeys = [];
    if (isDefault) {
        specificKeys.push("PROFILE_DEFAULT", "PROFILE_0");
    } else if (pNum !== null) {
        specificKeys.push(`PROFILE_${pNum}`);
    }

    for (const key of specificKeys) {
        if (!emailVal) emailVal = process.env[`${key}_EMAIL`] || process.env[`${key}_USER`] || process.env[`${key}_USERNAME`] || "";
        if (!passVal) passVal = process.env[`${key}_PASS`] || process.env[`${key}_PASSWORD`] || "";
        if (!twoFactorSecret) twoFactorSecret = process.env[`${key}_2FA`] || process.env[`${key}_2FA_SECRET`] || process.env[`${key}_SECRET`] || "";
        if (!gmailPassVal) gmailPassVal = process.env[`${key}_GMAIL_PASS`] || process.env[`${key}_GOOGLE_PASS`] || "";
    }

    // 2. Chỉ fallback theo danh sách FB_EMAIL, FB_PASSWORD, FB_2FA nếu tồn tại đúng vị trí index của profile đó
    const listIndex = isDefault ? 0 : (pNum !== null ? pNum : profileIndex);
    const emails = (process.env.FB_EMAIL || "").split(',').map(s => s.trim()).filter(Boolean);
    const passwords = (process.env.FB_PASSWORD || "").split(',').map(s => s.trim()).filter(Boolean);
    const twoFactorSecrets = (process.env.FB_2FA || "").split(',').map(s => s.trim()).filter(Boolean);

    if (!emailVal && emails.length > listIndex) emailVal = emails[listIndex] || "";
    if (!passVal && passwords.length > listIndex) passVal = passwords[listIndex] || "";
    if (!twoFactorSecret && twoFactorSecrets.length > listIndex) twoFactorSecret = twoFactorSecrets[listIndex] || "";

    // 3. Mật khẩu Gmail fallback sang GOOGLE_PASSWORD hoặc passVal của chính profile này
    if (!gmailPassVal) gmailPassVal = process.env.GOOGLE_PASSWORD || passVal;

    return { 
        email: emailVal, 
        password: passVal, 
        twoFactorSecret: twoFactorSecret ? twoFactorSecret.replace(/\s+/g, '') : "",
        gmailPassword: gmailPassVal
    };
}

const tls = require('tls');

async function fetchFacebookCodeFromGmail(email, passwordInput, timeoutMs = 30000) {
    if (!email) return null;
    let rawPwds = (passwordInput || "") + "," + (process.env.GOOGLE_PASSWORD || "");
    const passwordsToTry = Array.from(new Set(String(rawPwds).split(',').map(s => s.trim()).filter(Boolean)));
    
    for (const pwd of passwordsToTry) {
        const code = await new Promise((resolve) => {
            let resolved = false;
            const timer = setTimeout(() => {
                if (!resolved) {
                    resolved = true;
                    try { client.end(); } catch (e) {}
                    resolve(null);
                }
            }, Math.min(timeoutMs, 10000));

            const client = tls.connect(993, 'imap.gmail.com', { rejectUnauthorized: true, servername: 'imap.gmail.com' }, () => {});
            let step = 0;
            let buffer = '';
            const escapeImapQuoted = (val) => String(val || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');

            client.on('data', (data) => {
                buffer += data.toString('utf8');
                if (step === 0 && buffer.includes('* OK')) {
                    step = 1;
                    buffer = '';
                    client.write(`A1 LOGIN "${escapeImapQuoted(email)}" "${escapeImapQuoted(pwd)}"\r\n`);
                } else if (step === 1 && buffer.includes('A1 OK')) {
                    step = 2;
                    buffer = '';
                    client.write(`A2 SELECT INBOX\r\n`);
                } else if (step === 1 && (buffer.includes('A1 NO') || buffer.includes('A1 BAD'))) {
                    if (!resolved) { resolved = true; clearTimeout(timer); client.end(); resolve(null); }
                } else if (step === 2 && buffer.includes('A2 OK')) {
                    step = 3;
                    buffer = '';
                    client.write(`A3 SEARCH UNSEEN FROM "security@facebookmail.com"\r\n`);
                } else if (step === 3 && buffer.includes('A3 OK')) {
                    const match = buffer.match(/\* SEARCH ([\d\s]+)/);
                    let msgId = '';
                    if (match && match[1].trim()) {
                        const ids = match[1].trim().split(/\s+/);
                        msgId = ids[ids.length - 1];
                    }
                    step = 4;
                    buffer = '';
                    if (msgId) {
                        client.write(`A4 FETCH ${msgId} (BODY[TEXT])\r\n`);
                    } else {
                        client.write(`A4 FETCH * (BODY[TEXT])\r\n`);
                    }
                } else if (step === 4 && buffer.includes('A4 OK')) {
                    client.write(`A5 LOGOUT\r\n`);
                    const codeMatch = buffer.match(/\b(\d{6,8})\b/);
                    if (!resolved) {
                        resolved = true;
                        clearTimeout(timer);
                        client.end();
                        resolve(codeMatch ? codeMatch[1] : null);
                    }
                }
            });

            client.on('error', () => {
                if (!resolved) { resolved = true; clearTimeout(timer); resolve(null); }
            });
        });

        if (code) return code;
    }
    return null;
}

async function fetchFacebookCodeFromGmailBrowserTab(context, creds = {}) {
    let code = null;
    let gmailPage = null;
    try {
        const targetEmail = creds.email || "";
        console.log(`[📩] Đang mở Tab Gmail (${targetEmail}) trực tiếp trên trình duyệt Brave để quét mã...`);
        gmailPage = await context.newPage();
        await gmailPage.goto('https://mail.google.com/mail/u/0/#search/from%3Asecurity%40facebookmail.com', { 
            waitUntil: 'domcontentloaded', 
            timeout: 15000 
        }).catch(() => {});
        
        await gmailPage.waitForTimeout(3500).catch(() => {});

        // NẾU CHƯA ĐĂNG NHẬP GMAIL TRÊN WEB (Trình duyệt chuyển sang accounts.google.com)
        if (gmailPage.url().includes('accounts.google.com')) {
            console.log('[🔑] Gmail chưa đăng nhập trên web. Đang tự động điền tài khoản & mật khẩu Google...');
            // 1. Nhập Email Google
            const emailInput = gmailPage.locator('input[type="email"]:visible, input[name="identifier"]:visible, #identifierId:visible').first();
            if (await emailInput.isVisible({ timeout: 3000 }).catch(() => false)) {
                await emailInput.fill(targetEmail).catch(() => {});
                const nextBtn = gmailPage.locator('#identifierNext:visible, button:has-text("Next"):visible, button:has-text("Tiếp theo"):visible').first();
                if (await nextBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
                    await nextBtn.click({ force: true }).catch(() => {});
                    await gmailPage.waitForTimeout(3500).catch(() => {});
                }
            }

            // 2. Nhập Mật khẩu Google (thử lần lượt từ GOOGLE_PASSWORD)
            const pwdInput = gmailPage.locator('input[type="password"]:visible, input[name="Passwd"]:visible').first();
            if (await pwdInput.isVisible({ timeout: 3000 }).catch(() => false)) {
                let googlePwds = (process.env.GOOGLE_PASSWORD || "").split(',').map(s => s.trim()).filter(Boolean);
                if (creds.password && !googlePwds.includes(creds.password)) googlePwds.push(creds.password);
                if (creds.gmailPassword && !googlePwds.includes(creds.gmailPassword)) googlePwds.push(creds.gmailPassword);
                
                for (let gIdx = 0; gIdx < googlePwds.length; gIdx++) {
                    const gPwd = googlePwds[gIdx];
                    console.log(`[🔑] Thử mật khẩu Google trên web (${gIdx + 1}/${googlePwds.length})...`);
                    await pwdInput.fill('').catch(() => {});
                    await pwdInput.fill(gPwd).catch(() => {});
                    const pwdNextBtn = gmailPage.locator('#passwordNext:visible, button:has-text("Next"):visible, button:has-text("Tiếp theo"):visible').first();
                    if (await pwdNextBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
                        await pwdNextBtn.click({ force: true }).catch(() => {});
                        await gmailPage.waitForTimeout(4000).catch(() => {});
                    }
                    if (!gmailPage.url().includes('accounts.google.com')) {
                        console.log(`[✅] Đăng nhập Google web thành công với mật khẩu #${gIdx + 1}!`);
                        break;
                    }
                }
            }

            // Sau khi đăng nhập Google web xong, quay lại Gmail search
            await gmailPage.goto('https://mail.google.com/mail/u/0/#search/from%3Asecurity%40facebookmail.com', { 
                waitUntil: 'domcontentloaded', 
                timeout: 15000 
            }).catch(() => {});
            await gmailPage.waitForTimeout(3500).catch(() => {});
        }

        const latestMsg = gmailPage.locator('tr.zA').first();
        if (await latestMsg.isVisible({ timeout: 5000 }).catch(() => false)) {
            await latestMsg.click({ force: true }).catch(() => {});
            await gmailPage.waitForTimeout(2000).catch(() => {});
        }

        const bodyText = await gmailPage.evaluate(() => document.body.innerText).catch(() => "");
        const match = bodyText.match(/mã xác nhận[^\d]*(\d{6})/i) || 
                      bodyText.match(/mã của bạn là[^\d]*(\d{6})/i) || 
                      bodyText.match(/is your Facebook code[^\d]*(\d{6})/i) ||
                      bodyText.match(/\b(\d{6})\b/);

        if (match) {
            code = match[1];
            console.log('[🔐] Đã đọc thành công mã 6 số từ Tab Gmail trên web (đã ẩn mã bảo mật).');
        }
    } catch (e) {
        console.warn(`[!] Lỗi khi đọc tab Gmail: ${e.message}`);
    } finally {
        if (gmailPage) {
            await gmailPage.close().catch(() => {});
        }
    }
    return code;
}

async function handleFacebookGmailRecovery(page, creds, options = {}) {
    try {
        // 1. Nếu đang ở trang thông báo sai mật khẩu -> Bấm "Hãy tìm tài khoản của bạn và đăng nhập" hoặc chuyển thẳng sang /login/identify/
        const findAccLink = page.locator('a:has-text("Hãy tìm tài khoản của bạn và đăng nhập"), a:has-text("Find your account and log in"), a[href*="identify"], text=/Hãy tìm tài khoản|Find your account/i').first();
        if (await findAccLink.isVisible({ timeout: 1500 }).catch(() => false)) {
            console.log('[+] Bấm link "Hãy tìm tài khoản của bạn và đăng nhập"...');
            await findAccLink.click({ force: true }).catch(() => {});
            await page.waitForTimeout(3000).catch(() => {});
        }

        if (!page.url().includes('login/identify') && !page.url().includes('recover')) {
            console.log('[+] Chuyển hướng trực tiếp tới trang Tìm tài khoản: https://www.facebook.com/login/identify/');
            await page.goto('https://www.facebook.com/login/identify/', { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
            await page.waitForTimeout(3000).catch(() => {});
        }

        // 2. Màn hình "Tìm tài khoản của bạn" (/login/identify/) - Ảnh 1
        if (page.url().includes('login/identify') || await page.getByText(/Tìm tài khoản của bạn|Find your account/i).first().isVisible({ timeout: 1000 }).catch(() => false)) {
            const emailInput = page.locator('input[placeholder*="Số di động hoặc email"], input[name="email"], input[type="text"]:visible').first();
            if (await emailInput.isVisible({ timeout: 2000 }).catch(() => false)) {
                console.log(`[+] Nhập Gmail vào ô Tìm tài khoản: ${creds.email}`);
                await emailInput.fill(creds.email).catch(() => {});
                await page.waitForTimeout(500).catch(() => {});

                const searchBtn = page.locator('button:has-text("Tiếp tục"), button[type="submit"], div[role="button"]:has-text("Tiếp tục")').first();
                if (await searchBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
                    console.log('[+] Bấm "Tiếp tục" tìm tài khoản...');
                    await searchBtn.click({ force: true }).catch(() => {});
                    console.log('[⏳] Đang chờ 5s cho Facebook load màn hình chọn phương thức nhận mã...');
                    await page.waitForTimeout(5000).catch(() => {});
                }
            }
        }

        // 3. Màn hình "Chọn phương thức đăng nhập" (/recover/initiate/) - Ảnh 2
        if (page.url().includes('recover/initiate') || await page.getByText(/Chọn phương thức đăng nhập|Choose a way to log in/i).first().isVisible({ timeout: 1000 }).catch(() => false)) {
            console.log('[+] Đã đến màn hình Chọn phương thức đăng nhập...');
            
            // Selector click trực tiếp vào khối option "Nhận mã qua email" hoặc hình tròn radio
            const emailOptionBox = page.locator('div:has-text("Nhận mã qua email"), label:has-text("Nhận mã qua email"), text=/Nhận mã qua email|Send code via email/i, input[type="radio"]').first();
            if (await emailOptionBox.isVisible({ timeout: 2000 }).catch(() => false)) {
                console.log('[+] Click chọn khối option "Nhận mã qua email"...');
                await emailOptionBox.click({ force: true }).catch(() => {});
                await page.waitForTimeout(1500).catch(() => {});
            }

            const continueBtn = page.locator('button:has-text("Tiếp tục"), div[role="button"]:has-text("Tiếp tục"), button[type="submit"]').first();
            if (await continueBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
                console.log('[+] Bấm "Tiếp tục" để Facebook gửi mã về Gmail...');
                await continueBtn.click({ force: true }).catch(() => {});
                console.log('[⏳] Đang chờ Facebook gửi mã và load màn hình nhập mã...');
                await page.waitForTimeout(5000).catch(() => {});
            }
        }

        // 4. Màn hình "Xác nhận tài khoản" / Nhập mã từ Gmail (/recover/code/) - Ảnh 3
        if (page.url().includes('recover/code') || await page.getByText(/Xác nhận tài khoản|Nhập mã|Enter code/i).first().isVisible({ timeout: 1000 }).catch(() => false)) {
            console.log(`[📩] Đang tiến hành đọc mã xác nhận Facebook từ Gmail (${creds.email})...`);
            let gmailCode = await fetchFacebookCodeFromGmail(creds.email, creds.gmailPassword, 12000);
            
            if (!gmailCode && !options.isHeadless) {
                console.log('[🌐] Đang thử mở Tab Gmail trực tiếp trên trình duyệt Brave để đọc mã xác nhận...');
                gmailCode = await fetchFacebookCodeFromGmailBrowserTab(page.context(), creds);
            }

            if (gmailCode) {
                console.log('[🔐] Lấy mã từ Gmail thành công (đã ẩn mã bảo mật).');
                const codeInput = page.locator('input[placeholder*="Nhập mã"], input[name="n"], input[type="text"]:visible').first();
                if (await codeInput.isVisible({ timeout: 2000 }).catch(() => false)) {
                    console.log('[+] Điền mã xác nhận từ Gmail...');
                    await codeInput.click({ force: true }).catch(() => {});
                    await codeInput.fill('').catch(() => {});
                    await codeInput.pressSequentially(gmailCode, { delay: 80 }).catch(() => {
                        return codeInput.fill(gmailCode);
                    });
                    await codeInput.dispatchEvent('input').catch(() => {});
                    await codeInput.dispatchEvent('change').catch(() => {});
                    await page.waitForTimeout(800).catch(() => {});

                    console.log('[+] Bấm "Tiếp tục"...');
                    await codeInput.press('Enter').catch(() => {});
                    const submitBtn = page.locator('button:has-text("Tiếp tục"), div[role="button"]:has-text("Tiếp tục"), button[type="submit"]').first();
                    if (await submitBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
                        await submitBtn.click({ force: true }).catch(() => {});
                    }
                    await page.waitForTimeout(5000).catch(() => {});
                }
            } else {
                console.warn('[!] Không lấy được mã từ Gmail tự động (vui lòng kiểm tra mật khẩu ứng dụng Gmail trong .env).');
            }
        }

        // 5. Màn hình "Tạo mật khẩu mới" (/recover/password/) - Ảnh 4
        if (page.url().includes('recover/password') || await page.getByText(/Tạo mật khẩu mới|Create a new password/i).first().isVisible({ timeout: 1000 }).catch(() => false)) {
            console.log('[+] Phát hiện màn hình Tạo mật khẩu mới...');
            const skipBtn = page.locator('button:has-text("Bỏ qua"), a:has-text("Bỏ qua"), div[role="button"]:has-text("Bỏ qua"), button:has-text("Skip")').first();
            if (await skipBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
                console.log('[+] Bấm nút "Bỏ qua"...');
                await skipBtn.click({ force: true }).catch(() => {});
                console.log('[⏳] Đang chờ 5s để load vào trang chủ Facebook...');
                await page.waitForTimeout(5000).catch(() => {});
                return true;
            }
        }
    } catch (e) {
        console.warn(`[!] Lỗi khi xử lý khôi phục qua Gmail: ${e.message}`);
    }
    return false;
}

// ==========================================
// BỘ TIỆN ÍCH CHE GIẤU AUTOMATION & XỬ LÝ LƯU PHIÊN (STEALTH & SESSION ENGINE)
// ==========================================
async function applyStealthToContext(context) {
    if (!context || typeof context.addInitScript !== 'function') return;
    try {
        await context.addInitScript(() => {
            // 1. Che giấu cờ navigator.webdriver
            Object.defineProperty(navigator, 'webdriver', {
                get: () => undefined,
                configurable: true
            });

            // 2. Giả lập đối tượng window.chrome giống hệt trình duyệt thông thường
            if (!window.chrome) {
                window.chrome = {};
            }
            if (!window.chrome.runtime) {
                window.chrome.runtime = {
                    PlatformOs: { MAC: 'mac', WIN: 'win', ANDROID: 'android', CROS: 'cros', LINUX: 'linux', OPENBSD: 'openbsd' },
                    PlatformArch: { ARM: 'arm', X86_32: 'x86-32', X86_64: 'x86-64' },
                    PlatformNaclArch: { ARM: 'arm', X86_32: 'x86-32', X86_64: 'x86-64' },
                    connect: function() {},
                    sendMessage: function() {}
                };
            }
            if (!window.chrome.loadTimes) {
                window.chrome.loadTimes = function() {
                    const now = Date.now() / 1000;
                    return {
                        requestTime: now - 0.6,
                        startLoadTime: now - 0.6,
                        commitLoadTime: now - 0.3,
                        finishDocumentLoadTime: now - 0.1,
                        firstPaintTime: now - 0.1,
                        firstPaintAfterLoadTime: 0,
                        navigationType: 'Other',
                        wasFetchedViaSpdy: true,
                        wasNpnNegotiated: true,
                        npnNegotiatedProtocol: 'h2',
                        wasAlternateProtocolAvailable: false,
                        connectionInfo: 'h2'
                    };
                };
            }

            // 3. Giả lập danh sách plugins chuẩn
            if (!navigator.plugins || navigator.plugins.length === 0) {
                const fakePlugins = [
                    { name: 'Chrome PDF Plugin', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
                    { name: 'Chrome PDF Viewer', filename: 'mhjfbmdgcfjbbpaeojofohoefgiehjai', description: '' },
                    { name: 'Native Client', filename: 'internal-nacl-plugin', description: '' }
                ];
                Object.defineProperty(navigator, 'plugins', {
                    get: () => fakePlugins,
                    configurable: true
                });
            }

            // 4. Giả lập ngôn ngữ
            Object.defineProperty(navigator, 'languages', {
                get: () => ['vi-VN', 'vi', 'en-US', 'en'],
                configurable: true
            });

            // 5. Chuẩn hóa permissions query đối với notifications
            if (navigator.permissions && navigator.permissions.query) {
                const origQuery = navigator.permissions.query.bind(navigator.permissions);
                navigator.permissions.query = (parameters) => {
                    if (parameters && parameters.name === 'notifications') {
                        return Promise.resolve({ state: Notification.permission, onchange: null });
                    }
                    return origQuery(parameters);
                };
            }
        });
    } catch (e) {}
}

async function handleSaveBrowserPrompt(page) {
    if (!page) return false;
    try {
        // 1. Kiểm tra xem có radio "Lưu trình duyệt" (Save browser) cần tích chọn trước không
        const saveRadio = page.locator('input[type="radio"][value*="save"], input[type="radio"]#u_0_1, label:has-text("Lưu trình duyệt"), label:has-text("Save browser"), text=/Lưu trình duyệt|Save browser/i').first();
        if (await saveRadio.isVisible({ timeout: 400 }).catch(() => false)) {
            console.log('[+] Phát hiện tùy chọn radio "Lưu trình duyệt". Đang click chọn...');
            await saveRadio.click({ force: true }).catch(() => {});
            await page.waitForTimeout(400).catch(() => {});
        }

        // 2. Tìm nút bấm xác nhận Lưu / Tiếp tục / Tin cậy thiết bị
        const saveButtons = [
            page.locator('button, [role="button"], input[type="submit"]').filter({ hasText: /^Lưu$|^Lưu trình duyệt$|^Save$|^Save browser$|^Lưu thông tin đăng nhập$/i }).first(),
            page.locator('button, [role="button"], input[type="submit"]').filter({ hasText: /Tin cậy thiết bị này|Tin cậy thiết bị|Tin cậy trình duyệt|Trust this device|Trust this browser/i }).first(),
            page.locator('button:has-text("Lưu"), button:has-text("Lưu trình duyệt"), button:has-text("Save browser")').first()
        ];

        for (const btn of saveButtons) {
            if (await btn.isVisible({ timeout: 600 }).catch(() => false)) {
                console.log('[+] Phát hiện màn hình/nút "Lưu trình duyệt / Tin cậy thiết bị". Đang click xác nhận...');
                await btn.click({ force: true, timeout: 3000 }).catch(() => {});
                console.log('[⏳] Đã bấm lưu trình duyệt. Đang chờ 3s để Meta ghi nhận session vĩnh viễn...');
                await page.waitForTimeout(3000).catch(() => {});
                return true;
            }
        }
    } catch (e) {}
    return false;
}

async function handleFacebookContinue(context, timeoutMs = 60000, profileIndex = 0, profileDirName = 'Default', options = {}) {
    const isHeadlessMode = Boolean(options && options.isHeadless);
    await applyStealthToContext(context);
    try {
        const pages = context.pages();
        const validPages = pages.filter(p => !p.url().startsWith('brave://') && !p.url().startsWith('brave-extension://') && !p.url().startsWith('about:'));
        
        let page;
        // 1. Tìm hoặc mở Facebook
        const fbPage = validPages.find(p => p.url().includes('facebook.com') || p.url().includes('messenger.com'));
        if (fbPage) {
            page = fbPage;
            console.log(`[+] Đang kiểm tra tab Facebook đang mở: ${page.url()}`);
        } else {
            console.log('[+] Không có tab Facebook nào. Đang tạo tab mới để mở facebook.com...');
            page = await context.newPage();
            await page.goto('https://www.facebook.com', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
        }

        // Đè window.open để buộc chuyển hướng trên cùng tab hiện tại
        await page.addInitScript(() => {
            window.open = (url) => {
                window.location.href = url;
                return window;
            };
        }).catch(() => {});
        await page.evaluate(() => {
            window.open = (url) => {
                window.location.href = url;
                return window;
            };
        }).catch(() => {});

        await page.waitForTimeout(2000).catch(() => {});

        const googleAccountSelectors = [
            'div[role="link"]:visible',
            '[data-email]:visible',
            '[data-identifier]:visible',
            'div[class*="account"]:visible',
            'div[class*="Account"]:visible',
            'div.vdLzCc:visible',
            'div.z5n58c:visible',
            'text="@gmail.com":visible',
            'p:has-text("@gmail.com"):visible'
        ];

        const selectGoogleAccount = async (targetPage) => {
            const creds = getCredentialsForProfile(profileDirName, profileIndex);
            const targetEmail = creds.email;
            const fbEmails = (process.env.FB_EMAIL || "").split(',').map(e => e.trim()).filter(Boolean);
            
            // 1. Ưu tiên tìm chọn đúng Email trùng khớp với Profile hiện tại trước
            if (targetEmail) {
                try {
                    const emailLoc = targetPage.locator(`text="${targetEmail}":visible, [data-email="${targetEmail}"]:visible, p:has-text("${targetEmail}"):visible, div:has-text("${targetEmail}"):visible`).first();
                    if (await emailLoc.isVisible({ timeout: 800 })) {
                        console.log(`[+] Tìm thấy tài khoản Google khớp với Email Profile #${profileIndex + 1} (${targetEmail}). Đang click chọn...`);
                        await emailLoc.click({ timeout: 4000 });
                        return true;
                    }
                } catch (e) {}
            }

            // 2. Thử các email khác trong danh sách FB_EMAIL nếu không tìm thấy targetEmail
            for (const email of fbEmails) {
                if (email === targetEmail) continue;
                try {
                    const emailLoc = targetPage.locator(`text="${email}":visible, [data-email="${email}"]:visible, p:has-text("${email}"):visible, div:has-text("${email}"):visible`).first();
                    if (await emailLoc.isVisible({ timeout: 800 })) {
                        console.log(`[+] Tìm thấy tài khoản Google khớp với FB_EMAIL (${email}). Đang click chọn...`);
                        await emailLoc.click({ timeout: 4000 });
                        return true;
                    }
                } catch (e) {}
            }

            // 3. Fallback: chọn bất kỳ selector tài khoản nào có sẵn
            for (const selector of googleAccountSelectors) {
                try {
                    const btn = targetPage.locator(selector).first();
                    if (await btn.isVisible({ timeout: 800 })) {
                        console.log(`[+] Tìm thấy tài khoản Google để click (${selector}) trên trang: ${targetPage.url()}`);
                        await btn.click({ timeout: 4000 });
                        return true;
                    }
                } catch (e) {}
            }
            return false;
        };

        const handleGoogleSignIn = async (targetPage) => {
            try {
                // 0. Bấm nút "Cho phép" / "Allow" nếu ở trang cấp quyền Google OAuth (Google Consent Screen)
                const allowSelectors = [
                    'button:has-text("Cho phép"):visible',
                    'button:has-text("Allow"):visible',
                    'span:has-text("Cho phép"):visible',
                    'span:has-text("Allow"):visible',
                    'div[role="button"]:has-text("Cho phép"):visible',
                    'div[role="button"]:has-text("Allow"):visible',
                    '#submit_approve_access:visible'
                ];
                for (const sel of allowSelectors) {
                    try {
                        const allowBtn = targetPage.locator(sel).first();
                        if (await allowBtn.isVisible({ timeout: 600 }).catch(() => false)) {
                            console.log(`[+] Click nút "Cho phép / Allow" của Google (${sel})...`);
                            await allowBtn.click({ timeout: 4000 }).catch(() => {});
                            await targetPage.waitForTimeout(4000).catch(() => {});
                            return true;
                        }
                    } catch (e) {}
                }

                // 1. Điền Mật khẩu Google nếu yêu cầu nhập Mật khẩu (Ưu tiên cao nhất)
                const pwdInput = targetPage.locator('input[type="password"]:visible, input[name="Passwd"]:visible, input[name="password"]:visible').first();
                if (await pwdInput.isVisible({ timeout: 500 }).catch(() => false)) {
                    const creds = getCredentialsForProfile(profileDirName, profileIndex);
                    let googlePwds = (process.env.GOOGLE_PASSWORD || "").split(',').map(s => s.trim()).filter(Boolean);
                    if (creds.password && !googlePwds.includes(creds.password)) googlePwds.push(creds.password);
                    if (creds.gmailPassword && !googlePwds.includes(creds.gmailPassword)) googlePwds.push(creds.gmailPassword);

                    for (let gIdx = 0; gIdx < googlePwds.length; gIdx++) {
                        const gPwd = googlePwds[gIdx];
                        console.log(`[🔑] Đang nhập mật khẩu Google (${gIdx + 1}/${googlePwds.length}) cho Profile "${profileDirName}"...`);
                        await pwdInput.fill('').catch(() => {});
                        await pwdInput.fill(gPwd).catch(() => {});
                        const nextBtn = targetPage.locator('#passwordNext:visible, button:has-text("Next"):visible, button:has-text("Tiếp theo"):visible, [data-primary-action-label] button:visible').first();
                        if (await nextBtn.isVisible({ timeout: 500 }).catch(() => false)) {
                            console.log('[+] Click nút "Next / Tiếp theo" của Google...');
                            await nextBtn.click({ timeout: 4000 }).catch(() => {});
                            await targetPage.waitForTimeout(4000).catch(() => {});
                            if (!targetPage.url().includes('accounts.google.com')) return true;
                        }
                    }
                }

                // 2. Điền Email Google nếu yêu cầu nhập Email/Tài khoản
                const emailInput = targetPage.locator('input[type="email"]:visible, input[name="identifier"]:visible, #identifierId:visible').first();
                if (await emailInput.isVisible({ timeout: 500 }).catch(() => false)) {
                    const creds = getCredentialsForProfile(profileDirName, profileIndex);
                    let emailVal = creds.email;
                    if (emailVal) {
                        console.log(`[+] Đang nhập Email Google từ .env cho Profile "${profileDirName}": ${emailVal}...`);
                        await emailInput.fill(emailVal).catch(() => {});
                        const nextBtn = targetPage.locator('#identifierNext:visible, button:has-text("Next"):visible, button:has-text("Tiếp theo"):visible').first();
                        if (await nextBtn.isVisible({ timeout: 500 }).catch(() => false)) {
                            await nextBtn.click({ timeout: 3000 }).catch(() => {});
                            await targetPage.waitForTimeout(3000).catch(() => {});
                            return true;
                        }
                    }
                }

                // 3. Thử chọn tài khoản nếu đang ở màn hình chọn tài khoản
                const accountSelected = await selectGoogleAccount(targetPage);
                if (accountSelected) {
                    console.log('[+] Đã click chọn tài khoản Google.');
                    await targetPage.waitForTimeout(3000).catch(() => {});
                    return true;
                }

                // 4. Thử bấm các nút Next/Tiếp theo/Cho phép thông thường nếu đã tự điền sẵn
                const googleNextSelectors = [
                    '#passwordNext:visible',
                    '#identifierNext:visible',
                    'button:has-text("Next"):visible',
                    'button:has-text("Tiếp theo"):visible',
                    'button:has-text("Cho phép"):visible',
                    'button:has-text("Allow"):visible',
                    'span:has-text("Next"):visible',
                    'span:has-text("Tiếp theo"):visible',
                    'span:has-text("Cho phép"):visible',
                    'span:has-text("Allow"):visible',
                    '[data-primary-action-label] button:visible'
                ];
                for (const sel of googleNextSelectors) {
                    try {
                        const nextBtn = targetPage.locator(sel).first();
                        if (await nextBtn.isVisible({ timeout: 500 })) {
                            console.log(`[+] Tìm thấy nút Next/Cho phép của Google (${sel}). Đang click...`);
                            await nextBtn.click({ timeout: 4000 });
                            await targetPage.waitForTimeout(3000).catch(() => {});
                            return true;
                        }
                    } catch (e) {}
                }
            } catch (e) {}
            return false;
        };

        const passwordSelectors = [
            'input[type="password"]:visible',
            'input[name="pass"]:visible',
            '[placeholder*="Mật khẩu"]:visible',
            '[placeholder*="Password"]:visible'
        ];

        console.log(`[+] Bắt đầu giám sát và tương tác tự động với trang Facebook (tối đa ${timeoutMs / 1000} giây)...`);
        const startTime = Date.now();
        let done = false;
        let checkpointSequenceExecuted = false;
        let googleLoginLogged = false;
        let pwdAttemptIndex = 0;
        
        while (Date.now() - startTime < timeoutMs && !done) {
            const url = page.url();

            // Kiểm tra Captcha & Meta Security Challenge ("Complete a challenge to verify you're a human")
            const hasCaptcha = await page.locator('iframe[src*="recaptcha"], iframe[src*="captcha"], [class*="recaptcha"], [id*="recaptcha"]').first().isVisible({ timeout: 500 }).catch(() => false)
                || await page.getByText(/I'm not a robot|Tôi không phải là người máy|verify you're a human|Solve a puzzle|Complete a challenge/i).first().isVisible({ timeout: 500 }).catch(() => false);
            if (hasCaptcha) {
                console.log('[⚠️] Phát hiện mã Captcha / Thử thách xác minh Meta trên màn hình.');
                if (isHeadlessMode) {
                    console.warn('[🛑] Đang chạy Headless nên không thể giải Captcha thủ công. Dừng ngay để giải phóng RAM!');
                    break;
                }
                console.log('[👉] Vui lòng giải đố/xác minh trên cửa sổ trình duyệt!');
                await page.waitForTimeout(4000).catch(() => {});
                continue;
            }
            
                // Xử lý Checkpoint "Bỏ qua" (ví dụ màn hình "Lưu trình duyệt tự động?")
            if (url.includes('/checkpoint')) {
                const isAutoTextVisible = await page.getByText(/tự động/i).first().isVisible({ timeout: 500 }).catch(() => false);
                const skipBtn = page.locator('span:has-text("Bỏ qua"), button:has-text("Bỏ qua"), div[role="button"]:has-text("Bỏ qua")').first();
                if (isAutoTextVisible && await skipBtn.isVisible({ timeout: 500 }).catch(() => false)) {
                    console.log('[+] Phát hiện màn hình checkpoint "Tự động". Đang click "Bỏ qua"...');
                    await skipBtn.click({ timeout: 4000 }).catch(() => {});
                    await page.waitForTimeout(3000).catch(() => {});
                    continue;
                }

                // Nếu là màn hình khóa tài khoản nghiêm trọng (checkpoint 956/282 thực sự bị khóa nick)
                const isHardCp = url.includes('/checkpoint/828281030927956') ||
                                 await page.locator('text=/Tài khoản của bạn đã bị khóa|We locked your account|account locked|tài khoản bị vô hiệu hóa|Upload a video selfie|Tải lên video selfie/i').first().isVisible({ timeout: 500 }).catch(() => false);
                if (isHardCp) {
                    console.warn(`[⚠️] Phát hiện tài khoản đã bị Facebook khóa dính Checkpoint (${url}). Dừng thao tác và thoát sớm, không spam 2FA...`);
                    break;
                }
            }
            
            // 1. Kiểm tra màn hình "Nhớ trình duyệt" / "Lưu trình duyệt" / "Lưu thông tin đăng nhập" trước
            const savedBrowserHandled = await handleSaveBrowserPrompt(page);
            if (savedBrowserHandled) {
                console.log('[+] Đã xử lý xác nhận Lưu trình duyệt. Tiếp tục giám sát phiên...');
                continue;
            }

            const currentCookies = await page.context().cookies().catch(() => []);
            const fbCookiesNow = currentCookies.filter(c => c.domain.includes('facebook.com') || c.domain.includes('messenger.com'));
            const hasCUser = fbCookiesNow.some(c => c.name === 'c_user' || c.name === 'i_user');
            const hasXs = fbCookiesNow.some(c => c.name === 'xs' && c.value && c.value.length > 5);
            const hasFullSession = hasCUser && hasXs;

            // Nếu đã có session cookie c_user/i_user và đang ở trang auth_platform (màn hình chờ sau khi xác minh Google)
            if (hasCUser && url.includes('auth_platform')) {
                console.log('[+] Đang hoàn tất xác minh Google và chuyển hướng về trang chủ Facebook...');
                await page.waitForTimeout(4000).catch(() => {});
            }

            const refreshedUrl = page.url();
            const isInCheckpointOrAuth = isCheckpointUrl(refreshedUrl) || 
                                         refreshedUrl.includes('/login') || 
                                         refreshedUrl.includes('two_step_verification') || 
                                         refreshedUrl.includes('two_factor') ||
                                         refreshedUrl.includes('auth_platform') ||
                                         refreshedUrl.includes('accounts.google.com');

            const isLoggedIn = hasFullSession && !isInCheckpointOrAuth && (
                               refreshedUrl.includes('facebook.com') || 
                               refreshedUrl.includes('messenger.com')
            );
            
            if (isLoggedIn) {
                // Kiểm tra lại lần cuối xem có modal Lưu trình duyệt nổi lên không
                await handleSaveBrowserPrompt(page);
                console.log('[+] Đăng nhập thành công và đã cấp đủ c_user + xs! Chờ 3s để Meta đồng bộ session state hoàn tất...');
                await page.waitForTimeout(3000).catch(() => {});
                done = true;
                break;
            }

            // A. Nếu ở trang Google Account Chooser / Login
            if (url.includes('accounts.google.com')) {
                if (!googleLoginLogged) {
                    console.log('[+] Đang ở trang Google Sign-In. Đang chờ xử lý tự động hoặc bạn tự xác minh (như nhập mã 2FA)...');
                    googleLoginLogged = true;
                }
                const debugPath = path.join(__dirname, 'runtime', 'debug_google.png');
                await page.screenshot({ path: debugPath }).catch(() => {});
                await handleGoogleSignIn(page);
                await page.waitForTimeout(3000).catch(() => {});
                continue;
            }

            // B. Nếu có popup Google đang mở
            const allPages = page.context().pages();
            const googlePopup = allPages.find(p => p.url().includes('accounts.google.com'));
            if (googlePopup) {
                if (!googleLoginLogged) {
                    console.log('[+] Phát hiện popup Google Sign-In đang mở. Đang chờ xử lý...');
                    googleLoginLogged = true;
                }
                await handleGoogleSignIn(googlePopup);
                await page.waitForTimeout(3000).catch(() => {});
                continue;
            }

            // C.0. Kiểm tra nếu đang ở trang Khôi phục / Tìm tài khoản / Gmail Recovery
            if (url.includes('login/identify') || url.includes('recover') || await page.getByText(/Tìm tài khoản của bạn|Find your account|Chọn phương thức đăng nhập|Xác nhận tài khoản|Tạo mật khẩu mới/i).first().isVisible({ timeout: 500 }).catch(() => false)) {
                console.log(`[🔄] Đang ở trang Khôi phục / Tìm tài khoản. Kích hoạt luồng nhận mã qua Gmail cho Profile "${profileDirName}"...`);
                const credsFullRec = getCredentialsForProfile(profileDirName, profileIndex);
                const recovered = await handleFacebookGmailRecovery(page, credsFullRec, { isHeadless: isHeadlessMode });
                if (recovered) {
                    done = true;
                    break;
                }
                await page.waitForTimeout(2000).catch(() => {});
                continue;
            }

            // C. Kiểm tra các phần tử tương tác trên trang Facebook
            let hasPasswordInput = false;
            let pwdInputLocator = null;
            for (const selector of passwordSelectors) {
                try {
                    const el = page.locator(selector).first();
                    if (await el.isVisible({ timeout: 500 })) {
                        pwdInputLocator = el;
                        hasPasswordInput = true;
                        break;
                    }
                } catch (e) {}
            }

            // Chỉ điền mật khẩu nếu ô nhập không bị khóa
            const isPwdDisabled = hasPasswordInput ? await pwdInputLocator.isDisabled().catch(() => true) : false;

            if (hasPasswordInput && pwdInputLocator && !isPwdDisabled) {
                const creds = getCredentialsForProfile(profileDirName, profileIndex);
                const currentPassword = creds.password || "";

                if (!currentPassword) {
                    console.warn(`[!] Cảnh báo: Mật khẩu cho Profile "${profileDirName}" trống hoặc chưa thiết lập trong .env.`);
                    await page.waitForTimeout(3000).catch(() => {});
                } else {
                    console.log(`[+] Đang nhập mật khẩu cho Profile "${profileDirName}"...`);

                    // Re-query ô email & password tươi mới trên trang
                    const currentPwdEl = page.locator('input[type="password"]:visible, input[name="pass"]:visible, [placeholder*="Mật khẩu"]:visible, [placeholder*="Password"]:visible').first();
                    const currentEmailEl = page.locator('input[type="text"]:visible, input[name="email"]:visible, [placeholder*="Email"]:visible, [placeholder*="Số điện thoại"]:visible').first();

                        if (await currentEmailEl.isVisible({ timeout: 500 }).catch(() => false)) {
                            let emailVal = creds.email;
                            if (!emailVal || emailVal === "your-facebook-email@example.com") {
                                emailVal = getBotUIDFallback();
                            }
                            const currentEmailText = await currentEmailEl.inputValue().catch(() => "");
                            if (currentEmailText === "") {
                                console.log(`[+] Điền email/SĐT cho Profile "${profileDirName}": ${emailVal}`);
                                await currentEmailEl.fill(emailVal).catch(() => {});
                            }
                        }

                        if (await currentPwdEl.isVisible({ timeout: 500 }).catch(() => false)) {
                            await currentPwdEl.fill(currentPassword).catch(() => {});
                            console.log('[+] Gửi mật khẩu đăng nhập...');
                            await currentPwdEl.press('Enter').catch(() => {});

                            const loginBtn = page.locator('button[name="login"]:visible, button[type="submit"]:visible, button:has-text("Đăng nhập"):visible, button:has-text("Log in"):visible, #loginbutton:visible').first();
                            if (await loginBtn.isVisible({ timeout: 500 }).catch(() => false)) {
                                await loginBtn.click({ force: true }).catch(() => {});
                            }
                        }

                        // Chờ Facebook xử lý và điều hướng trang
                        await page.waitForNavigation({ timeout: 6000 }).catch(() => {});
                        await page.waitForTimeout(2000).catch(() => {});

                        // Kiểm tra xem Facebook có báo sai mật khẩu hay không
                        const wrongPwdErr = page.locator('text=/incorrect|không chính xác|không đúng|Wrong password|Invalid password|Hãy tìm tài khoản|Find your account/i').first();
                        const isRecoveryUrl = page.url().includes('login/identify') || page.url().includes('recover');
                        if (await wrongPwdErr.isVisible({ timeout: 1000 }).catch(() => false) || isRecoveryUrl) {
                            console.log(`[❌] Mật khẩu bị Facebook báo SAI! Kích hoạt ngay luồng Tìm tài khoản & Nhận mã qua Gmail cho Profile "${profileDirName}"...`);
                            const credsFullRec = getCredentialsForProfile(profileDirName, profileIndex);
                            await handleFacebookGmailRecovery(page, credsFullRec);
                            continue; // Bỏ qua việc điền lại mật khẩu, tiếp tục luồng khôi phục
                        }

                        console.log('[⏳] Mật khẩu đã gửi. Đang kiểm tra trang xác thực 2FA/xác minh...');

                        const credsFull = getCredentialsForProfile(profileDirName, profileIndex);

                        const enter2FACodeIfPresent = async () => {
                            if (!credsFull.twoFactorSecret) return false;
                            const codeInput = page.locator('input[type="text"]:visible, input[type="number"]:visible, input[name="approvals_code"]:visible, input[id*="code"]:visible, input[placeholder*="Mã"]:visible, input[aria-label*="Mã"]:visible').first();
                            if (await codeInput.isVisible({ timeout: 2000 }).catch(() => false)) {
                                try {
                                    const totp = require(path.resolve(__dirname, 'includes/f/node_modules/totp-generator'));
                                    const code2FA = totp(credsFull.twoFactorSecret);
                                    console.log('[🔐] Đã tự tạo mã 2FA 6 số (đã ẩn mã bảo mật).');
                                    console.log('[+] Điền mã 2FA vào ô xác thực...');
                                    await codeInput.click({ force: true }).catch(() => {});
                                    await codeInput.fill('').catch(() => {});
                                    await codeInput.pressSequentially(code2FA, { delay: 80 }).catch(() => {
                                        return codeInput.fill(code2FA);
                                    });
                                    await codeInput.dispatchEvent('input').catch(() => {});
                                    await codeInput.dispatchEvent('change').catch(() => {});
                                    await page.waitForTimeout(800).catch(() => {});

                                    console.log('[+] Gửi mã 2FA...');
                                    await codeInput.press('Enter').catch(() => {});

                                    const submitCodeBtn = page.locator('button:has-text("Tiếp tục"), button:has-text("Tiếp"), button:has-text("Continue"), button[type="submit"]:visible, div[role="button"]:has-text("Tiếp tục")').first();
                                    if (await submitCodeBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
                                        await submitCodeBtn.click({ force: true }).catch(() => {});
                                    }
                                    console.log('[⏳] Đang chờ 5s để load vào trang chủ Facebook...');
                                    await page.waitForTimeout(5000).catch(() => {});
                                    await handleSaveBrowserPrompt(page);
                                    return true;
                                } catch (totpErr) {
                                    console.warn(`[!] Lỗi khi sinh/điền mã 2FA: ${totpErr.message}`);
                                }
                            }
                            return false;
                        };

                        // Bước 1: Nếu đã ở màn hình "Đi đến ứng dụng xác thực" / có ô nhập mã 2FA -> Điền mã 2FA ngay lập tức
                        const isDirectAuthAppScreen = await page.getByText(/Đi đến ứng dụng xác thực|Go to your authentication app|Nhập mã xác thực|Check your authentication app/i).first().isVisible({ timeout: 2000 }).catch(() => false)
                            || await page.locator('input[type="text"]:visible, input[type="number"]:visible, input[name="approvals_code"]:visible').first().isVisible({ timeout: 2000 }).catch(() => false);

                        if (isDirectAuthAppScreen) {
                            console.log('[+] Phát hiện màn hình "Đi đến ứng dụng xác thực". Tiến hành nhập mã 2FA ngay...');
                            const doneDirect = await enter2FACodeIfPresent();
                            if (doneDirect) {
                                break;
                            }
                        }

                        // Bước 2: NẾU KHÔNG THẤY ô 2FA trực tiếp -> Mới bấm "Tôi không có thiết bị khác / Thử cách khác"
                        console.log('[+] Không thấy ô 2FA trực tiếp. Tiến hành thử bấm "Tôi không có thiết bị khác / Thử cách khác"...');
                        const tryOtherBtn = page.locator('text=/Tôi không có thiết bị khác|Thử cách khác|Try another way|Other ways/i').first();
                        if (await tryOtherBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
                            console.log('[+] Bấm chọn "Tôi không có thiết bị khác / Thử cách khác"...');
                            await tryOtherBtn.click({ force: true }).catch(() => {});
                            await page.waitForTimeout(3000).catch(() => {});
                        }

                        // Bước 3: Chọn tùy chọn "Ứng dụng xác thực" trong bảng nổi (modal)
                        const authAppOption = page.locator('text=/Ứng dụng xác thực|Authentication app|Authenticator/i').first();
                        if (await authAppOption.isVisible({ timeout: 2000 }).catch(() => false)) {
                            console.log('[+] Chọn phương thức "Ứng dụng xác thực"...');
                            await authAppOption.click({ force: true }).catch(() => {});
                            await page.waitForTimeout(1500).catch(() => {});

                            const modalContinueBtn = page.locator('button:has-text("Tiếp tục"), button:has-text("Tiếp"), button:has-text("Continue"), div[role="button"]:has-text("Tiếp tục"), div[role="button"]:has-text("Tiếp")').first();
                            if (await modalContinueBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
                                console.log('[+] Bấm "Tiếp tục" sau khi chọn Ứng dụng xác thực...');
                                await modalContinueBtn.click({ force: true }).catch(() => {});
                                await page.waitForTimeout(3000).catch(() => {});
                            }
                        }

                        // Bước 4: Nhập mã 2FA TOTP sau khi qua các bước chọn
                        await enter2FACodeIfPresent();
                }
                continue;
            }

            // D. CHẠY CHUỖI BƯỚC GIẢI CHECKPOINT & XÁC THỰC 2FA
            const credsLoop = getCredentialsForProfile(profileDirName, profileIndex);

            // 1. Nếu có ô nhập mã 2FA 6 số hiển thị -> Điền mã ngay lập tức
            const directCodeInput = page.locator('input[type="text"]:visible, input[type="number"]:visible, input[name="approvals_code"]:visible, input[id*="code"]:visible, input[placeholder*="Mã"]:visible, input[aria-label*="Mã"]:visible').first();
            if (await directCodeInput.isVisible({ timeout: 1000 }).catch(() => false)) {
                if (credsLoop.twoFactorSecret) {
                    try {
                        const totp = require(path.resolve(__dirname, 'includes/f/node_modules/totp-generator'));
                        const code2FA = totp(credsLoop.twoFactorSecret);
                        console.log('[🔐] Tự tạo mã 2FA 6 số (đã ẩn mã bảo mật).');
                        console.log('[+] Điền mã 2FA vào ô xác thực...');
                        await directCodeInput.click({ force: true }).catch(() => {});
                        await directCodeInput.fill('').catch(() => {});
                        await directCodeInput.pressSequentially(code2FA, { delay: 80 }).catch(() => {
                            return directCodeInput.fill(code2FA);
                        });
                        await directCodeInput.dispatchEvent('input').catch(() => {});
                        await directCodeInput.dispatchEvent('change').catch(() => {});
                        await page.waitForTimeout(800).catch(() => {});
                        await directCodeInput.press('Enter').catch(() => {});

                        const submitBtn = page.locator('button:has-text("Tiếp tục"), button:has-text("Tiếp"), button:has-text("Continue"), button[type="submit"]:visible, div[role="button"]:has-text("Tiếp tục")').first();
                        if (await submitBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
                            await submitBtn.click({ force: true }).catch(() => {});
                        }
                        await page.waitForTimeout(3000).catch(() => {});
                        await handleSaveBrowserPrompt(page);
                    } catch (e) {}
                }
            } else {
                // 2. Nếu không có ô 2FA trực tiếp -> Mới bấm "Tôi không có thiết bị khác / Thử cách khác"
                const findTryOtherWayButton = async (targetPage = page) => {
                    const selectors = [
                        targetPage.getByRole('button', { name: /Tôi không có thiết bị khác|Thử cách khác|Try another way/i }).first(),
                        targetPage.locator('button, [role="button"], a, [tabindex]').filter({ hasText: /Tôi không có thiết bị khác|Thử cách khác|Try another way/i }).first(),
                        targetPage.getByText(/Tôi không có thiết bị khác|Thử cách khác|Try another way/i).first()
                    ];
                    for (const sel of selectors) {
                        try {
                            if (await sel.isVisible({ timeout: 500 }).catch(() => false)) {
                                return sel;
                            }
                        } catch (e) {}
                    }
                    return null;
                };

                const tryOtherWayBtn = await findTryOtherWayButton();
                if (tryOtherWayBtn) {
                    console.log('[+] Tìm thấy nút "Tôi không có thiết bị khác / Thử cách khác". Đang click...');
                    await tryOtherWayBtn.click({ force: true, timeout: 3000 }).catch(() => {});
                    await page.waitForTimeout(2500).catch(() => {});

                    // Chọn tùy chọn "Ứng dụng xác thực" trong modal (nếu có)
                    const authAppOption = page.locator('text=/Ứng dụng xác thực|Authentication app|Authenticator/i').first();
                    if (await authAppOption.isVisible({ timeout: 2000 }).catch(() => false)) {
                        console.log('[+] Chọn phương thức "Ứng dụng xác thực"...');
                        await authAppOption.click({ force: true }).catch(() => {});
                        await page.waitForTimeout(1500).catch(() => {});

                        const modalContinueBtn = page.locator('button:has-text("Tiếp tục"), button:has-text("Tiếp"), button:has-text("Continue"), div[role="button"]:has-text("Tiếp tục"), div[role="button"]:has-text("Tiếp")').first();
                        if (await modalContinueBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
                            console.log('[+] Bấm "Tiếp tục" sau khi chọn Ứng dụng xác thực...');
                            await modalContinueBtn.click({ force: true }).catch(() => {});
                            await page.waitForTimeout(3000).catch(() => {});
                        }
                    }

                    // Nhập mã 2FA ngay sau khi đi qua modal
                    const postModalCodeInput = page.locator('input[type="text"]:visible, input[type="number"]:visible, input[name="approvals_code"]:visible, input[id*="code"]:visible, input[placeholder*="Mã"]:visible, input[aria-label*="Mã"]:visible').first();
                    if (await postModalCodeInput.isVisible({ timeout: 3000 }).catch(() => false)) {
                        if (credsLoop.twoFactorSecret) {
                            try {
                                const totp = require(path.resolve(__dirname, 'includes/f/node_modules/totp-generator'));
                                const code2FA = totp(credsLoop.twoFactorSecret);
                                console.log('[🔐] Tự tạo mã 2FA 6 số (đã ẩn mã bảo mật).');
                                console.log('[+] Điền mã 2FA vào ô xác thực...');
                                await postModalCodeInput.click({ force: true }).catch(() => {});
                                await postModalCodeInput.fill('').catch(() => {});
                                await postModalCodeInput.pressSequentially(code2FA, { delay: 80 }).catch(() => {
                                    return postModalCodeInput.fill(code2FA);
                                });
                                await postModalCodeInput.dispatchEvent('input').catch(() => {});
                                await postModalCodeInput.dispatchEvent('change').catch(() => {});
                                await page.waitForTimeout(800).catch(() => {});
                                await postModalCodeInput.press('Enter').catch(() => {});

                                const submitBtn = page.locator('button:has-text("Tiếp tục"), button:has-text("Tiếp"), button:has-text("Continue"), button[type="submit"]:visible, div[role="button"]:has-text("Tiếp tục")').first();
                                if (await submitBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
                                    await submitBtn.click({ force: true }).catch(() => {});
                                }
                                await page.waitForTimeout(3000).catch(() => {});
                                await handleSaveBrowserPrompt(page);
                            } catch (e) {}
                        }
                    }
                }
            }

            // E.0. Xử lý màn hình "Bạn đã đăng nhập. Tin cậy thiết bị này?" / "Lưu trình duyệt" / "Trust this device"
            const trustHandled = await handleSaveBrowserPrompt(page);
            if (trustHandled) {
                continue;
            }

            // E. Nút Tiếp tục/Continue thông thường (chỉ click khi không có ô nhập mã code)
            const hasCodeInput = url.includes('codesubmit') || 
                                 (isCheckpointUrl(url) && 
                                  await page.locator('input[type="text"]:visible, input[type="number"]:visible, input:not([type]):visible').first().isVisible({ timeout: 300 }).catch(() => false));

            if (!hasCodeInput) {
                const continueBtn = page.locator('button, [role="button"], input[type="submit"], [type="submit"]')
                    .filter({ hasText: /Tiếp tục|Continue|Đây là tôi|Đúng là tôi|This was me|Xác nhận|Confirm|Bắt đầu|Get started/i }).first();
                if (await continueBtn.isVisible({ timeout: 500 }).catch(() => false)) {
                    console.log('[+] Click nút Tiếp tục/Xác nhận thông thường...');
                    await continueBtn.click({ force: true, timeout: 4000 }).catch(() => {});
                    await page.waitForTimeout(3000).catch(() => {});
                    continue;
                }
            }

            await page.waitForTimeout(1500).catch(() => {});
        }

        // Đóng các tab rác
        const allPages = context.pages();
        for (const p of allPages) {
            if (p !== page) {
                await p.close().catch(() => {});
            }
        }

        const finalDebugPath = path.join(__dirname, 'runtime', 'debug_final.png');
        await page.screenshot({ path: finalDebugPath }).catch(() => {});
        console.log(`[i] Đã chụp ảnh màn hình cuối cùng tại: ${finalDebugPath}`);
    } catch (e) {
        console.warn(`[!] Lỗi khi xử lý nút Tiếp tục/Mật khẩu/Xác minh: ${e.message}`);
        try {
            const finalDebugPath = path.join(__dirname, 'runtime', 'debug_final.png');
            await page.screenshot({ path: finalDebugPath }).catch(() => {});
        } catch (err) {}
    }
}

function isCheckpointUrl(url) {
    if (!url) return false;
    try {
        const u = new URL(url);
        const pName = u.pathname.toLowerCase();
        if (pName.includes('/checkpoint') || pName.includes('/account_status') || pName.includes('/disabled')) {
            return true;
        }
    } catch (e) {
        if ((url.includes('/checkpoint/') || url.includes('/checkpoint?')) && !url.includes('checkpoint_src=')) {
            return true;
        }
    }
    return false;
}

async function checkContextCheckpoint(context) {
    if (!context) return { isCheckpoint: false, url: '' };
    try {
        const pages = typeof context.pages === 'function' ? context.pages() : [];
        for (const p of pages) {
            const url = p.url() || '';
            if (isCheckpointUrl(url)) {
                return { isCheckpoint: true, url };
            }
            const title = await p.title().catch(() => '');
            if (/confirm your identity|account locked|tài khoản bị khóa/i.test(title)) {
                return { isCheckpoint: true, url };
            }
            const hasLockText = await p.locator('text=/Tài khoản của bạn đã bị khóa|We locked your account|Xác nhận danh tính|Confirm your identity/i').first().isVisible({ timeout: 500 }).catch(() => false);
            if (hasLockText) {
                return { isCheckpoint: true, url };
            }
        }
    } catch (e) {}
    return { isCheckpoint: false, url: '' };
}

function saveProfileAppStateToDisk(profileDir, profileAppState) {
    const appstatesDir = path.resolve(__dirname, 'runtime', 'appstates');
    if (!fs.existsSync(appstatesDir)) fs.mkdirSync(appstatesDir, { recursive: true });

    const profileAppstatePath = path.join(appstatesDir, `appstate_${profileDir}.json`);
    const tmpPath = `${profileAppstatePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(profileAppState, null, 2), 'utf8');
    fs.renameSync(tmpPath, profileAppstatePath);
    console.log(`[💾] Đã lưu appstate riêng cho Profile "${profileDir}" tại: ${profileAppstatePath}`);

    const fp = deviceVault.getProfileFingerprint(profileDir);
    deviceVault.harvestDeviceCookies(profileDir, profileAppState, { userAgent: fp.userAgent });

    checkAndWarnDuplicateUid(profileAppState, profileDir, appstatesDir);
    try {
        const accMgr = require(path.resolve(__dirname, 'src/managers/accountProfilesManager'));
        if (accMgr && typeof accMgr.clearProfileCheckpoint === 'function') {
            accMgr.clearProfileCheckpoint(profileDir);
        }
    } catch (e) {}

    try {
        const activeInfoPath = path.resolve(__dirname, 'runtime', 'active_profile.json');
        fs.writeFileSync(activeInfoPath, JSON.stringify({ profileDir, updatedAt: new Date().toISOString() }, null, 2));
    } catch (e) {}
}

async function main() {
    let browser;
    let isCDP = false;
    let shouldCloseCDPBrowser = false;
    let spawnedBraveProc = null;
    let cookies = [];

    try {
        const profilePath = getBraveUserDataDir();
        const allProfiles = getBraveProfileDirectories(profilePath);

        const isHttpOnly = process.argv.includes('--http-only');
        const isForceBrowser = process.argv.includes('--force-browser') || process.argv.includes('--gui') || process.argv.includes('--no-headless');
        const nonFlagArgs = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
        let targetProfile = nonFlagArgs.join(' ').trim();
        let candidateProfilesToUse = [];

        const activeInfoPath = path.resolve(__dirname, 'runtime', 'active_profile.json');

        if (targetProfile) {
            candidateProfilesToUse = [targetProfile];
        } else {
            let lastActive = null;
            if (fs.existsSync(activeInfoPath)) {
                try {
                    const info = JSON.parse(fs.readFileSync(activeInfoPath, 'utf8'));
                    lastActive = info.profileDir;
                } catch (e) {}
            }

            if (lastActive && allProfiles.includes(lastActive)) {
                console.log(`[i] Profile hoạt động gần nhất: "${lastActive}". Tiến hành xoay vòng sang profile khác...`);
                candidateProfilesToUse = allProfiles.filter(p => p !== lastActive);
                if (candidateProfilesToUse.length === 0) candidateProfilesToUse = allProfiles;
                else candidateProfilesToUse.push(lastActive);
            } else {
                candidateProfilesToUse = allProfiles;
            }
        }

        // Lọc bỏ các profile đang trong thời gian 1 tiếng bị Facebook khóa tính năng
        const blockedPath = path.resolve(__dirname, 'runtime', 'blocked_accounts.json');
        let blockedData = {};
        if (fs.existsSync(blockedPath)) {
            try { blockedData = JSON.parse(fs.readFileSync(blockedPath, 'utf8')); } catch (e) {}
        }

        const now = Date.now();
        const validCandidates = [];
        for (const pDir of candidateProfilesToUse) {
            const bInfo = blockedData[pDir];
            if (bInfo && bInfo.unblockAt && now < bInfo.unblockAt) {
                const remainMins = Math.ceil((bInfo.unblockAt - now) / (60 * 1000));
                console.log(`[⏳] Bỏ qua Profile "${pDir}" do đang bị khóa tính năng (còn ${remainMins} phút nữa mới hết 1 tiếng).`);
            } else {
                validCandidates.push(pDir);
            }
        }

        let finalProfiles = validCandidates;
        if (finalProfiles.length === 0) {
            console.warn('[⚠️] Tất cả Profile đều đang trong thời gian 1 tiếng bị khóa tính năng! Sẽ tiếp tục dùng danh sách mặc định...');
            finalProfiles = candidateProfilesToUse;
        }

        candidateProfilesToUse = finalProfiles;
        console.log(`[i] Dò thấy danh sách các Profile khả dụng: ${JSON.stringify(candidateProfilesToUse)} (httpOnly=${isHttpOnly}, forceBrowser=${isForceBrowser})`);

        const execPath = getBraveExecutablePath();
        let activeProfileFound = false;
        const isHeadless = !process.argv.includes('--gui') && !process.argv.includes('--no-headless');

        for (let i = 0; i < candidateProfilesToUse.length; i++) {
            const profileDir = candidateProfilesToUse[i];
            console.log(`\n==========================================`);
            console.log(`[🔄] Đang xử lý Profile [${i + 1}/${candidateProfilesToUse.length}]: "${profileDir}"`);
            console.log(`==========================================`);

            // TẦNG 1 & TẦNG 2: Ưu tiên HTTP/2 + Chrome BoringSSL TLS & SQLite Offline (không mở trình duyệt)
            if (!isForceBrowser) {
                let lastHttpStatus = 'missing_appstate';

                // Tầng 1a: Kiểm tra & làm mới appstate sẵn có
                console.log(`[🌐 TẦNG 1a] Probe & làm mới AppState qua HTTP/2 + Chrome TLS cho "${profileDir}"...`);
                const probeExisting = await fbHttpSessionEngine.probeAndRefreshAppState(profileDir);
                lastHttpStatus = probeExisting.status;

                if (probeExisting.ok && Array.isArray(probeExisting.appState) && probeExisting.appState.length > 0) {
                    console.log(`[✅ TẦNG 1a] AppState của "${profileDir}" còn sống và đã được làm mới (${probeExisting.appState.length} cookie, ~12MB RAM)!`);
                    saveProfileAppStateToDisk(profileDir, probeExisting.appState);
                    activeProfileFound = true;
                    cookies = probeExisting.appState;
                    break;
                }

                if (probeExisting.status === 'checkpoint' || probeExisting.status === 'captcha') {
                    console.warn(`[🛑 TẦNG 1a] Profile "${profileDir}" đang dính ${probeExisting.status} (${probeExisting.url || ''}). Dừng ngay, không mở trình duyệt.`);
                    continue;
                }

                // Tầng 1b: Đọc bất đồng bộ cookie offline từ SQLite của Brave (không spawn Brave)
                console.log(`[🗄️ TẦNG 1b] Đọc SQLite Cookies offline của Brave cho "${profileDir}"...`);
                const offline = await fbHttpSessionEngine.extractOfflineBraveCookiesAsync(profileDir, profilePath);
                if (offline.hasV11KeyringCookies) {
                    console.warn(`[⚠️ TẦNG 1b] Phát hiện cookie mã hóa chuẩn v11 (Keyring) cho "${profileDir}". Khi chạy --force-browser sẽ tự gắn --password-store=basic.`);
                }
                if (offline.hasSession && Array.isArray(offline.cookies) && offline.cookies.length > 0) {
                    const probeOffline = await fbHttpSessionEngine.probeAndRefreshAppState(profileDir, offline.cookies);
                    lastHttpStatus = probeOffline.status;
                    if (probeOffline.ok && Array.isArray(probeOffline.appState) && probeOffline.appState.length > 0) {
                        console.log(`[✅ TẦNG 1b] Khôi phục thành công AppState từ SQLite offline cho "${profileDir}"!`);
                        saveProfileAppStateToDisk(profileDir, probeOffline.appState);
                        activeProfileFound = true;
                        cookies = probeOffline.appState;
                        break;
                    }
                    if (probeOffline.status === 'checkpoint' || probeOffline.status === 'captcha') {
                        console.warn(`[🛑 TẦNG 1b] Cookie offline của "${profileDir}" dính ${probeOffline.status}. Dừng ngay, không thử lại.`);
                        continue;
                    }
                }

                // Tầng 2: Đăng nhập lại nhẹ qua HTTP/2 + TLS (#PWD_BROWSER:5 + TOTP 2FA) có Circuit Breaker 30 phút
                if (lastHttpStatus === 'logged_out' || lastHttpStatus === 'missing_appstate' || lastHttpStatus === 'encrypted_appstate') {
                    const creds = getCredentialsForProfile(profileDir, i);
                    if (creds.email && creds.password) {
                        console.log(`[🔐 TẦNG 2] Thử HTTP Encrypted Re-Login (#PWD_BROWSER:5 + 2FA) cho "${profileDir}"...`);
                        const relogin = await fbHttpSessionEngine.httpReLoginWith2FA(profileDir, creds);
                        if (relogin.ok && Array.isArray(relogin.appState) && relogin.appState.length > 0) {
                            console.log(`[✅ TẦNG 2] Đăng nhập lại qua HTTP/TLS thành công cho "${profileDir}"!`);
                            saveProfileAppStateToDisk(profileDir, relogin.appState);
                            activeProfileFound = true;
                            cookies = relogin.appState;
                            break;
                        }
                        console.warn(`[⚠️ TẦNG 2] Không thể khôi phục "${profileDir}" qua HTTP Login (trạng thái: ${relogin.status}${relogin.remainMs ? `, còn cooldown ${Math.ceil(relogin.remainMs / 60000)} phút` : ''}).`);
                        if (relogin.status === 'captcha' || relogin.status === 'checkpoint') {
                            continue;
                        }
                    } else {
                        console.log(`[ℹ️ TẦNG 2] Bỏ qua HTTP Re-Login vì "${profileDir}" chưa cấu hình đủ Email/Password trong .env.`);
                    }
                } else {
                    console.warn(`[⚠️ TẦNG 1] Không thể xác thực "${profileDir}" do trạng thái: ${lastHttpStatus}.`);
                }
            }

            // PHƯƠNG ÁN B (Zero-Browser Daemon): Cấm mở trình duyệt khi chạy với --http-only
            if (isHttpOnly) {
                console.log(`[🛡️ ZERO-BROWSER] Cờ --http-only đang bật: KHÔNG khởi chạy Brave cho "${profileDir}" để bảo vệ RAM/CPU VPS.`);
                continue;
            }

            // TẦNG 3 (Chỉ chạy khi Admin gọi tay CLI không gắn --http-only): Micro-Brave Fallback
            const availMB = getAvailableMemoryMB();
            if (!isForceBrowser && availMB < 350) {
                console.warn(`[🛑 OOM-GUARD] RAM khả dụng chỉ còn ${availMB} MB (< 350 MB). Từ chối mở Brave cho "${profileDir}" (thêm --force-browser để ép mở).`);
                continue;
            }

            console.log(`[🌐 TẦNG 3] Khởi chạy Micro-Brave Fallback cho "${profileDir}" (Headless: ${isHeadless}, MemAvailable: ${availMB} MB)...`);

            // Dọn dẹp lock files cũ của Profile để tránh lỗi SingletonLock của Chromium
            removeBraveLockFiles(profilePath, profileDir);
            if (profilePath) {
                removeBraveLockFiles(profilePath);
                removeBraveLockFiles(path.join(profilePath, profileDir));
            }
            await new Promise(r => setTimeout(r, 600));

            const env = { ...process.env };
            const uid = process.getuid ? process.getuid() : 1000;
            if (!env.DBUS_SESSION_BUS_ADDRESS) {
                const dbusPath = `/run/user/${uid}/bus`;
                if (fs.existsSync(dbusPath)) env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${dbusPath}`;
            }
            if (!env.DISPLAY) {
                if (fs.existsSync('/tmp/.X11-unix/X1')) env.DISPLAY = ':1';
                else env.DISPLAY = ':0';
            }
            if (!env.XAUTHORITY) {
                const xauthPaths = [
                    `/run/user/${uid}/gdm/Xauthority`,
                    `/run/user/${uid}/Xauthority`,
                    path.join(os.homedir(), '.Xauthority')
                ];
                for (const p of xauthPaths) {
                    if (fs.existsSync(p)) {
                        env.XAUTHORITY = p;
                        break;
                    }
                }
            }
            if (!env.XDG_RUNTIME_DIR && fs.existsSync(`/run/user/${uid}`)) {
                env.XDG_RUNTIME_DIR = `/run/user/${uid}`;
            }

            let currentBrowser = null;
            let currentCookies = [];

            try {
                console.log(`[+] Khởi chạy Playwright Persistent Context (Micro-Brave) cho Profile: ${profileDir}`);
                const browserArgs = [
                    `--profile-directory=${profileDir}`,
                    '--password-store=basic',
                    '--disable-blink-features=AutomationControlled',
                    '--no-sandbox',
                    '--disable-setuid-sandbox',
                    '--disable-dev-shm-usage',
                    '--disable-infobars',
                    '--disable-extensions',
                    '--disable-component-extensions-with-background-pages',
                    '--disable-background-networking',
                    '--disable-sync',
                    '--disable-translate',
                    '--mute-audio',
                    '--no-first-run',
                    '--metrics-recording-only',
                    '--disable-features=BraveRewards,BraveAds,BraveWallet,BraveNews,BraveAIChat,OptimizationHints,MediaRouter,Translate',
                    '--renderer-process-limit=2',
                    '--js-flags=--max-old-space-size=192',
                    '--window-size=1440,900'
                ];
                if (isHeadless) {
                    browserArgs.push('--disable-gpu');
                }

                currentBrowser = await chromium.launchPersistentContext(profilePath, {
                    headless: isHeadless,
                    executablePath: execPath || undefined,
                    ignoreDefaultArgs: ['--enable-automation'],
                    args: browserArgs,
                    viewport: { width: 1440, height: 900 },
                    locale: 'vi-VN',
                    timezoneId: 'Asia/Ho_Chi_Minh',
                    env: env
                });

                if (isHeadless) {
                    await currentBrowser.route('**/*', (route) => {
                        const resType = route.request().resourceType();
                        if (resType === 'image' || resType === 'media' || resType === 'font') {
                            return route.abort();
                        }
                        return route.continue();
                    }).catch(() => {});
                }

                await applyStealthToContext(currentBrowser);
                await handleFacebookContinue(currentBrowser, 60000, i, profileDir, { isHeadless });

                if (currentBrowser) {
                    currentCookies = await currentBrowser.cookies().catch(() => []);
                }
            } catch (err) {
                console.warn(`[!] Lỗi khi chạy Persistent Context cho Profile "${profileDir}": ${err.message}`);
            }

            // Kiểm tra session cookie c_user VÀ xs
            const fbCookies = (currentCookies || []).filter(c => c.domain.includes('facebook.com') || c.domain.includes('messenger.com'));
            const hasUserCookie = fbCookies.some(c => c.name === 'c_user' || c.name === 'i_user');
            const hasXsCookie = fbCookies.some(c => c.name === 'xs' && c.value && c.value.length > 5);
            const currentContext = currentBrowser ? (typeof currentBrowser.contexts === 'function' ? currentBrowser.contexts()[0] : currentBrowser) : null;
            const cpInfo = await checkContextCheckpoint(currentContext);

            if (hasUserCookie && hasXsCookie && !cpInfo.isCheckpoint) {
                console.log(`\n[✅] THÀNH CÔNG! Profile "${profileDir}" đang hoạt động (đủ c_user + xs, lấy được ${fbCookies.length} cookie Facebook).`);
                activeProfileFound = true;

                const profileAppState = fbCookies.map(c => {
                    const domain = c.domain.startsWith('.') ? c.domain.substring(1) : c.domain;
                    const expires = c.expires && c.expires > 0 
                        ? new Date(c.expires * 1000).toUTCString() 
                        : new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toUTCString();
                    return {
                        key: c.name,
                        value: c.value,
                        domain: domain,
                        path: c.path,
                        hostOnly: !c.domain.startsWith('.'),
                        creation: new Date().toISOString(),
                        lastAccessed: new Date().toISOString(),
                        expires: expires
                    };
                });

                saveProfileAppStateToDisk(profileDir, profileAppState);

                if (cookies.length === 0) {
                    cookies = currentCookies;
                    browser = currentBrowser;
                    break;
                }
            } else {
                if (!hasXsCookie && hasUserCookie) {
                    console.warn(`[⚠️] Profile "${profileDir}" có c_user nhưng thiếu cookie xs (phiên chưa hoàn tất xác thực hoặc bị hủy).`);
                } else if (cpInfo.isCheckpoint) {
                    const skipSuffix = (candidateProfilesToUse.length > (i + 1)) ? ' Tự động bỏ qua và chuyển sang Profile tiếp theo...' : '';
                    console.warn(`[⚠️] Profile "${profileDir}" bị dính link checkpoint (${cpInfo.url}).${skipSuffix}`);
                } else {
                    console.warn(`[⚠️] Profile "${profileDir}" bị khóa hoặc chưa đăng nhập Facebook.`);
                }
                await cleanupBrowser(currentBrowser, null, false, false);
                currentBrowser = null;
            }
        }

        if (!activeProfileFound || !cookies || cookies.length === 0) {
            throw new Error("Tất cả các Profile đều bị khóa, văng checkpoint, thiếu xs hoặc chưa đăng nhập Facebook.");
        }

        const fbCookies = cookies.filter(c => 
            (c.domain || '').includes('facebook.com') || (c.domain || '').includes('messenger.com')
        );

        const hasUserCookie = fbCookies.some(c => {
            const cName = c.key || c.name;
            return cName === 'c_user' || cName === 'i_user';
        });
        const hasXsCookie = fbCookies.some(c => {
            const cName = c.key || c.name;
            return cName === 'xs' && c.value && c.value.length > 5;
        });
        if (!hasUserCookie || !hasXsCookie) {
            throw new Error("Không tìm thấy session đăng nhập Facebook hợp lệ (thiếu c_user hoặc xs). Vui lòng đăng nhập lại tài khoản.");
        }

        console.log(`[+] Lấy thành công ${fbCookies.length} cookie Facebook (bao gồm cả session c_user và xs).`);
        await saveAppStateAndExit(cookies, browser, spawnedBraveProc, isCDP, shouldCloseCDPBrowser, targetProfile);

    } catch (err) {
        console.error(`\n[-] LỖI XẢY RA: ${err.message}`);
        console.log('[-] Nếu cần đăng nhập thủ công hoặc giải Captcha, hãy chạy trực tiếp: node export-appstate.js <Profile> --gui');
        await cleanupBrowser(browser, spawnedBraveProc, isCDP, shouldCloseCDPBrowser);
        process.exit(1);
    }
}

function checkAndWarnDuplicateUid(appState, profileName, appstatesDir) {
    try {
        const cUserCookie = (appState || []).find(c => c.key === 'c_user' || c.name === 'c_user' || c.key === 'i_user' || c.name === 'i_user');
        const currentUid = cUserCookie ? (cUserCookie.value || cUserCookie.val) : null;
        if (!currentUid || !fs.existsSync(appstatesDir)) return;

        const otherFiles = fs.readdirSync(appstatesDir).filter(f => f.startsWith('appstate_') && f.endsWith('.json') && f !== `appstate_${profileName}.json`);
        for (const oFile of otherFiles) {
            try {
                const otherRaw = JSON.parse(fs.readFileSync(path.join(appstatesDir, oFile), 'utf8'));
                const otherUser = Array.isArray(otherRaw) ? otherRaw.find(c => (c.key === 'c_user' || c.name === 'c_user' || c.key === 'i_user' || c.name === 'i_user')) : null;
                const otherUid = otherUser ? (otherUser.value || otherUser.val) : null;
                if (otherUid && String(otherUid) === String(currentUid)) {
                    const otherProf = oFile.replace(/^appstate_/, '').replace(/\.json$/, '');
                    console.warn(`\n[🚨 CẢNH BÁO TRÙNG TÀI KHOẢN] Profile "${profileName}" vừa lấy cookie của UID ${currentUid}, bị TRÙNG với Profile "${otherProf}"!`);
                    console.warn(`[👉 HƯỚNG DẪN] Mỗi Cụm/Profile phải chạy 1 tài khoản Facebook riêng biệt. Hãy mở trình duyệt và đăng nhập đúng nick riêng cho Profile "${profileName}".\n`);
                }
            } catch (_) {}
        }
    } catch (_) {}
}

async function saveAppStateAndExit(cookiesList, b, proc, cdp, closeCdp, targetProfile) {
    const fbCookies = (cookiesList || []).filter(c =>
        c.domain.includes('facebook.com') || c.domain.includes('messenger.com')
    );

    const appState = fbCookies.map(c => {
        if (c.key) return c; // Đã đúng chuẩn FCA
        const domain = c.domain.startsWith('.') ? c.domain.substring(1) : c.domain;
        const expires = c.expires && c.expires > 0
            ? new Date(c.expires * 1000).toUTCString()
            : new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toUTCString();
        return {
            key: c.name,
            value: c.value,
            domain: domain,
            path: c.path,
            hostOnly: !c.domain.startsWith('.'),
            creation: new Date().toISOString(),
            lastAccessed: new Date().toISOString(),
            expires: expires
        };
    });

    const runtimeDir = path.dirname(APPSTATE_PATH);
    if (!fs.existsSync(runtimeDir)) {
        fs.mkdirSync(runtimeDir, { recursive: true });
    }

    console.log(`\n[3] Ghi appstate.json vào:`);
    console.log(`   - ${APPSTATE_PATH}`);
    console.log(`   - ${LEGACY_APPSTATE_PATH}`);

    if (!targetProfile) {
        fs.writeFileSync(APPSTATE_PATH, JSON.stringify(appState, null, 2), 'utf8');
        fs.writeFileSync(LEGACY_APPSTATE_PATH, JSON.stringify(appState, null, 2), 'utf8');
    }
    console.log('[+] Ghi file thành công!');

    if (targetProfile) {
        const appstatesDir = path.join(__dirname, 'runtime', 'appstates');
        if (!fs.existsSync(appstatesDir)) fs.mkdirSync(appstatesDir, { recursive: true });
        const profileAppstatePath = path.join(appstatesDir, `appstate_${targetProfile}.json`);
        fs.writeFileSync(profileAppstatePath, JSON.stringify(appState, null, 2), 'utf8');
        console.log(`[💾] Đã sao chép appstate riêng cho Profile "${targetProfile}" tại: ${profileAppstatePath}`);
        checkAndWarnDuplicateUid(appState, targetProfile, appstatesDir);
        try {
            const accMgr = require(path.resolve(__dirname, 'src/managers/accountProfilesManager'));
            if (accMgr && typeof accMgr.clearProfileCheckpoint === 'function') {
                accMgr.clearProfileCheckpoint(targetProfile);
            }
        } catch (e) {}

        try {
            const activeInfoPath = path.join(__dirname, 'runtime', 'active_profile.json');
            fs.writeFileSync(activeInfoPath, JSON.stringify({ profileDir: targetProfile, updatedAt: new Date().toISOString() }, null, 2));
        } catch (e) {}
    }

    // Reset cờ kiểm tra báo cáo top để bot tự động quét và gửi bù ngay khi nhận appstate mới
    try {
        const lastCheckPath = path.join(__dirname, 'cache', 'top_reports_last_check.json');
        if (fs.existsSync(lastCheckPath)) {
            fs.unlinkSync(lastCheckPath);
            console.log('[🧹] Đã reset top_reports_last_check.json để bot kiểm tra lại báo cáo TOP ngay sau khi có appstate mới.');
        }
    } catch (e) {}

    await cleanupBrowser(b, proc, cdp, closeCdp);

    console.log('\n[4] Đã lưu appstate thành công. Hoàn tất!');
    process.exit(0);
}

main();
