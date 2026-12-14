const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { BOT_ROOT } = require('../config/paths');

// Đảm bảo đã nạp .env gốc nếu tiến trình chưa nạp trước đó (chỉ đọc, không sửa .env)
if (!process.env.JWT_SECRET) {
    try {
        require('dotenv').config({ path: path.resolve(BOT_ROOT, '.env') });
    } catch (_) {}
}

const KNOWN_INSECURE_SECRETS = new Set([
    'darkwin_messenger_bot_jwt_secret_key_2026',
    'darkwin_super_secret_cyberpunk_key_2026',
    'replace_with_a_strong_random_secret_at_least_32_chars',
    'changeme',
    'secret'
]);

const PERSISTENT_SECRET_PATH = path.resolve(BOT_ROOT, 'runtime/.jwt_secret');

/**
 * [SEC-01] Khởi tạo khóa JWT an toàn và BỀN VỮNG qua các lần khởi động lại:
 * 1. Ưu tiên JWT_SECRET hợp lệ trong biến môi trường (.env).
 * 2. Nếu chưa cấu hình hoặc đang là chuỗi mẫu công khai, đọc khóa bền vững từ runtime/.jwt_secret.
 * 3. Chỉ tạo mới DUY NHẤT 1 LẦN đầu tiên vào runtime/.jwt_secret (mode 0600, cờ 'wx') nếu tệp chưa tồn tại —
 *    TUYỆT ĐỐI KHÔNG tự sinh khóa ngẫu nhiên mới mỗi lần khởi động làm đăng xuất người chơi!
 */
function loadOrInitPersistentJwtSecret() {
    const envSecret = String(process.env.JWT_SECRET || '').trim();
    if (envSecret.length >= 16 && !KNOWN_INSECURE_SECRETS.has(envSecret)) {
        return envSecret;
    }

    const runtimeDir = path.dirname(PERSISTENT_SECRET_PATH);
    if (!fs.existsSync(runtimeDir)) {
        fs.mkdirSync(runtimeDir, { recursive: true });
    }

    if (fs.existsSync(PERSISTENT_SECRET_PATH)) {
        const stored = fs.readFileSync(PERSISTENT_SECRET_PATH, 'utf8').trim();
        if (stored.length >= 32 && !KNOWN_INSECURE_SECRETS.has(stored)) {
            return stored;
        }
    }

    const generated = crypto.randomBytes(32).toString('hex');
    try {
        fs.writeFileSync(PERSISTENT_SECRET_PATH, `${generated}\n`, {
            encoding: 'utf8',
            mode: 0o600,
            flag: 'wx'
        });
        console.warn('⚠️ [SEC-01] Chưa cấu hình JWT_SECRET mạnh trong .env; đã khởi tạo khóa bền vững tại runtime/.jwt_secret (0600).');
        return generated;
    } catch (err) {
        if (err && err.code === 'EEXIST') {
            const winnerSecret = fs.readFileSync(PERSISTENT_SECRET_PATH, 'utf8').trim();
            if (winnerSecret.length >= 32) {
                return winnerSecret;
            }
        }
        throw new Error(`Không thể khởi tạo khóa bảo mật JWT bền vững: ${err.message}`);
    }
}

const JWT_SECRET = loadOrInitPersistentJwtSecret();

/**
 * Extract Bearer token from Request headers or query
 */
function extractToken(req) {
    const authHeader = req.headers['authorization'] || req.headers['x-access-token'];
    if (authHeader && typeof authHeader === 'string') {
        if (authHeader.startsWith('Bearer ')) {
            return authHeader.substring(7).trim();
        }
        return authHeader.trim();
    }
    if (req.query && req.query.token) {
        return String(req.query.token).trim();
    }
    return null;
}

/**
 * Middleware: Verify Temp Session Token (or higher Game Session Token)
 * Dùng cho các endpoint chọn server và lấy danh sách server
 */
function verifyTempToken(req, res, next) {
    const token = extractToken(req);
    if (!token) {
        return res.status(401).json({
            success: false,
            message: 'Thiếu token xác thực. Vui lòng đăng nhập lại!'
        });
    }

    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        if (!decoded || !decoded.psid) {
            return res.status(401).json({
                success: false,
                message: 'Token không hợp lệ (thiếu thông tin người dùng).'
            });
        }

        req.user = {
            psid: String(decoded.psid),
            thread_id: decoded.thread_id ? String(decoded.thread_id) : null,
            tokenType: decoded.type || 'temp_session'
        };
        next();
    } catch (err) {
        if (err.name === 'TokenExpiredError') {
            return res.status(401).json({
                success: false,
                message: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại!'
            });
        }
        return res.status(401).json({
            success: false,
            message: 'Xác thực token thất bại: ' + err.message
        });
    }
}

/**
 * Middleware: Verify Official Game Session Token
 * Bắt buộc phải có cả psid và thread_id để cách ly kinh tế theo từng nhóm chat
 */
function verifyGameSession(req, res, next) {
    const token = extractToken(req);
    if (!token) {
        return res.status(401).json({
            success: false,
            message: 'Thiếu Game Session Token. Vui lòng đăng nhập và chọn Server!'
        });
    }

    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        if (!decoded || !decoded.psid) {
            return res.status(401).json({
                success: false,
                message: 'Token không hợp lệ.'
            });
        }

        if (!decoded.thread_id || decoded.type !== 'game_session') {
            return res.status(403).json({
                success: false,
                message: 'Chưa chọn máy chủ (Thread/Server). Vui lòng chọn server để tiếp tục!'
            });
        }

        req.gameSession = {
            psid: String(decoded.psid),
            thread_id: String(decoded.thread_id)
        };
        req.user = {
            psid: String(decoded.psid),
            thread_id: String(decoded.thread_id),
            tokenType: 'game_session'
        };
        next();
    } catch (err) {
        if (err.name === 'TokenExpiredError') {
            return res.status(401).json({
                success: false,
                message: 'Phiên chơi game đã hết hạn. Vui lòng đăng nhập lại!'
            });
        }
        return res.status(401).json({
            success: false,
            message: 'Xác thực phiên chơi game thất bại: ' + err.message
        });
    }
}

/**
 * Generate Temporary Login Session JWT (Valid for 2 hours)
 */
function signTempToken(psid) {
    return jwt.sign(
        {
            psid: String(psid),
            type: 'temp_session'
        },
        JWT_SECRET,
        { expiresIn: '2h' }
    );
}

/**
 * Generate Official Game Session JWT (Valid for 24 hours)
 */
function signGameSessionToken(psid, thread_id) {
    return jwt.sign(
        {
            psid: String(psid),
            thread_id: String(thread_id),
            type: 'game_session'
        },
        JWT_SECRET,
        { expiresIn: '24h' }
    );
}

module.exports = {
    JWT_SECRET,
    PERSISTENT_SECRET_PATH,
    loadOrInitPersistentJwtSecret,
    verifyTempToken,
    verifyGameSession,
    signTempToken,
    signGameSessionToken
};
