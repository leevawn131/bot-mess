const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'darkwin_messenger_bot_jwt_secret_key_2026';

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
    verifyTempToken,
    verifyGameSession,
    signTempToken,
    signGameSessionToken
};
