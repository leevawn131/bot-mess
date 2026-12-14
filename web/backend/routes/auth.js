const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../config/db');
const { 
    verifyTempToken, 
    verifyGameSession, 
    signTempToken, 
    signGameSessionToken 
} = require('../middleware/auth');

const router = express.Router();

// ==========================================
// [SEC-02] Bộ giới hạn chống Brute-Force Đăng Nhập (RAM Bounded)
// ==========================================
const LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15 phút
const MAX_FAILS_PER_ACCOUNT = 8;
const MAX_FAILS_PER_IP = 20;
const MAX_RATE_BUCKET_ENTRIES = 2000;
const loginAttemptBuckets = new Map();

function getClientIp(req) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
        return xff.split(',')[0].trim();
    }
    return String(req.ip || req.socket?.remoteAddress || 'unknown');
}

function pruneLoginBuckets(now) {
    if (loginAttemptBuckets.size < MAX_RATE_BUCKET_ENTRIES) return;
    for (const [k, v] of loginAttemptBuckets.entries()) {
        if (now >= v.resetAt) loginAttemptBuckets.delete(k);
    }
    while (loginAttemptBuckets.size >= MAX_RATE_BUCKET_ENTRIES) {
        const oldestKey = loginAttemptBuckets.keys().next().value;
        if (oldestKey === undefined) break;
        loginAttemptBuckets.delete(oldestKey);
    }
}

function getBucketState(key, now) {
    const existing = loginAttemptBuckets.get(key);
    if (!existing || now >= existing.resetAt) {
        if (existing) loginAttemptBuckets.delete(key);
        return null;
    }
    return existing;
}

function recordLoginFailure(key, now) {
    pruneLoginBuckets(now);
    const existing = getBucketState(key, now);
    if (existing) {
        existing.count += 1;
        return existing;
    }
    const fresh = { count: 1, resetAt: now + LOGIN_WINDOW_MS };
    loginAttemptBuckets.set(key, fresh);
    return fresh;
}

router.resetLoginRateLimiter = function resetLoginRateLimiter() {
    loginAttemptBuckets.clear();
};

/**
 * POST /api/auth/login
 * Đăng nhập bằng UID (Facebook PSID) và Mật khẩu đã tạo qua bot (!dangky <mat_khau>)
 */
router.post('/login', async (req, res) => {
    try {
        const { uid, password } = req.body || {};

        if (!uid || !password) {
            return res.status(400).json({
                success: false,
                message: 'Vui lòng cung cấp đầy đủ UID Facebook (PSID) và Mật khẩu!'
            });
        }

        const cleanUid = String(uid).trim();
        const cleanPassword = String(password);
        const now = Date.now();
        const clientIp = getClientIp(req);
        const ipKey = `ip:${clientIp}`;
        const accKey = `acc:${clientIp}:${cleanUid}`;

        const ipBucket = getBucketState(ipKey, now);
        const accBucket = getBucketState(accKey, now);
        if ((accBucket && accBucket.count >= MAX_FAILS_PER_ACCOUNT) || (ipBucket && ipBucket.count >= MAX_FAILS_PER_IP)) {
            const resetAt = Math.max(accBucket?.resetAt || 0, ipBucket?.resetAt || 0);
            const retryAfterSec = Math.max(1, Math.ceil((resetAt - now) / 1000));
            res.setHeader('Retry-After', String(retryAfterSec));
            return res.status(429).json({
                success: false,
                retryAfterSeconds: retryAfterSec,
                message: `Bạn đã nhập sai mật khẩu quá nhiều lần! Vui lòng đợi ${Math.ceil(retryAfterSec / 60)} phút rồi thử lại.`
            });
        }

        // 1. Kiểm tra tài khoản trong bảng web_accounts
        const account = await db.get(
            'SELECT psid, password_hash, created_at, updated_at FROM web_accounts WHERE psid = ?',
            [cleanUid]
        );

        if (!account) {
            recordLoginFailure(ipKey, now);
            recordLoginFailure(accKey, now);
            return res.status(401).json({
                success: false,
                message: 'Tài khoản chưa được đăng ký trên Bot!\n👉 Vui lòng mở chat riêng 1-1 với Bot Messenger và gõ lệnh: !dangky <mật_khẩu>'
            });
        }

        // 2. So khớp mật khẩu với bcryptjs
        const isMatch = await bcrypt.compare(cleanPassword, account.password_hash);
        if (!isMatch) {
            recordLoginFailure(ipKey, now);
            recordLoginFailure(accKey, now);
            return res.status(401).json({
                success: false,
                message: 'Mật khẩu không chính xác! Vui lòng kiểm tra lại hoặc dùng lệnh !dangky trên bot để cập nhật mật khẩu mới.'
            });
        }

        // Đăng nhập thành công -> Xóa bộ đếm lỗi của tài khoản này
        loginAttemptBuckets.delete(accKey);

        // 3. Lấy tên hiển thị gần nhất của người dùng từ messenger_users
        const userProfile = await db.get(
            'SELECT name FROM messenger_users WHERE psid = ? AND name IS NOT NULL AND name != "Người dùng" ORDER BY id DESC LIMIT 1',
            [cleanUid]
        );
        const displayName = userProfile?.name || 'Chiến Binh';

        // 4. Cấp Temporary Session JWT (Thời hạn 2 giờ)
        const tempToken = signTempToken(account.psid);

        return res.json({
            success: true,
            message: 'Đăng nhập thành công!',
            token: tempToken,
            user: {
                psid: account.psid,
                name: displayName,
                registered_at: account.created_at
            }
        });

    } catch (error) {
        console.error('❌ [Auth Route] Lỗi đăng nhập:', error);
        return res.status(500).json({
            success: false,
            message: 'Đã xảy ra lỗi hệ thống trong quá trình đăng nhập. Vui lòng thử lại!'
        });
    }
});

/**
 * GET /api/auth/servers
 * Lấy danh sách tất cả các Server (Nhóm chat / Thread) mà bot ĐANG THỰC SỰ Ở TRONG và ĐANG THUÊ GÓI ADMINBOT
 */
router.get('/servers', verifyTempToken, async (req, res) => {
    try {
        const psid = req.user.psid;

        // Truy vấn danh sách Server: CHỈ lấy các nhóm đang thuê gói ADMINBOT còn hạn & Bot đang có mặt thực tế
        const sql = `
            SELECT 
                rg.thread_id,
                COALESCE(u.name, 'Chiến Binh') AS user_name,
                COALESCE(u.credits, 10000) AS credits,
                COALESCE(u.level, 1) AS level,
                COALESCE(u.current_exp, 0) AS current_exp,
                COALESCE(u.total_exp, 0) AS total_exp,
                COALESCE(NULLIF(ajg.thread_name, ''), NULLIF(tic.thread_name, ''), 'Box ' || rg.thread_id) AS cached_thread_name,
                1 AS is_group
            FROM rented_groups rg
            JOIN account_joined_groups ajg ON rg.thread_id = ajg.thread_id
            LEFT JOIN thread_info_cache tic ON rg.thread_id = tic.thread_id
            LEFT JOIN messenger_users u ON rg.thread_id = u.thread_id AND u.psid = ?
            WHERE rg.is_admin_rental = 1
              AND (rg.is_stopped IS NULL OR rg.is_stopped = 0)
              AND (rg.expire_date IS NULL OR datetime(rg.expire_date) > datetime('now'))
            GROUP BY rg.thread_id
            ORDER BY u.credits DESC, rg.thread_id ASC
        `;

        let rows = await db.all(sql, [psid]);

        // Định dạng danh sách Server trả về cho Frontend
        const servers = rows.map(row => {
            let serverName = row.cached_thread_name?.trim();
            if (!serverName) {
                serverName = `⚔️ Chiến Trường Nhóm #${row.thread_id.slice(-6)}`;
            }

            return {
                thread_id: String(row.thread_id),
                server_name: serverName,
                user_name: row.user_name || 'Chiến Binh',
                credits: Number(row.credits || 0),
                level: Number(row.level || 1),
                current_exp: Number(row.current_exp || 0),
                total_exp: Number(row.total_exp || 0),
                is_group: Boolean(row.is_group)
            };
        });

        return res.json({
            success: true,
            servers
        });

    } catch (error) {
        console.error('❌ [Auth Route] Lỗi lấy danh sách servers:', error);
        return res.status(500).json({
            success: false,
            message: 'Không thể tải danh sách máy chủ. Vui lòng thử lại!'
        });
    }
});

/**
 * Tính toán Năng lượng phục hồi theo thời gian thực đồng bộ với energySystem.js
 */
function computeEnergy(user) {
    if (!user) return { energy: 100, maxEnergy: 100, hasVip: false };
    const nowDate = new Date();
    const hasVip = !!(user.vip_until && new Date(user.vip_until) > nowDate);
    const maxEnergy = hasVip ? 150 : (Number(user.max_energy) || 100);
    const regenPerSec = hasVip ? 1.5 / 60 : 1 / 60;

    let energy = Number(user.energy);
    if (!Number.isFinite(energy)) energy = maxEnergy;
    energy = Math.max(0, Math.min(Math.floor(energy), maxEnergy));

    if (energy >= maxEnergy) {
        return { energy: maxEnergy, maxEnergy, hasVip };
    }

    let lastUpdateMs = Date.now();
    if (user.last_energy_update_unix) {
        lastUpdateMs = Math.floor(Number(user.last_energy_update_unix) * 1000);
    } else if (user.last_energy_update) {
        lastUpdateMs = new Date(user.last_energy_update).getTime();
    }

    const elapsedMs = Math.max(0, Date.now() - lastUpdateMs);
    const recovered = Math.floor((elapsedMs / 1000) * regenPerSec);

    if (recovered > 0) {
        energy = Math.min(maxEnergy, energy + recovered);
    }

    return { energy, maxEnergy, hasVip };
}

/**
 * POST /api/auth/select-server
 * Chọn Server và cấp Game Session JWT chính thức (Thời hạn 24 giờ)
 * Chỉ cho phép kết nối vào Nhóm chat đang thuê Adminbot còn hiệu lực & Bot đang có mặt
 */
router.post('/select-server', verifyTempToken, async (req, res) => {
    try {
        const psid = req.user.psid;
        const { thread_id } = req.body;

        if (!thread_id) {
            return res.status(400).json({
                success: false,
                message: 'Vui lòng cung cấp thread_id (Mã máy chủ / Nhóm chat) muốn kết nối!'
            });
        }

        const cleanThreadId = String(thread_id).trim();

        // 1. Kiểm tra tính hợp lệ của Server: Phải là Nhóm đang thuê Adminbot còn hạn mà Bot đang ở trong
        const validGroup = await db.get(
            `SELECT rg.thread_id, 
                    COALESCE(NULLIF(ajg.thread_name, ''), NULLIF(tic.thread_name, ''), 'Box ' || rg.thread_id) AS cached_thread_name
             FROM rented_groups rg
             JOIN account_joined_groups ajg ON rg.thread_id = ajg.thread_id
             LEFT JOIN thread_info_cache tic ON rg.thread_id = tic.thread_id
             WHERE rg.thread_id = ?
               AND rg.is_admin_rental = 1
               AND (rg.is_stopped IS NULL OR rg.is_stopped = 0)
               AND (rg.expire_date IS NULL OR datetime(rg.expire_date) > datetime('now'))
             GROUP BY rg.thread_id`,
            [cleanThreadId]
        );

        if (!validGroup) {
            return res.status(403).json({
                success: false,
                message: 'Máy chủ này không khả dụng! (Bot đã rời khỏi nhóm hoặc nhóm chưa thuê gói Adminbot).'
            });
        }

        const serverMeta = {
            thread_id: validGroup.thread_id,
            server_name: validGroup.cached_thread_name
        };

        // 2. Kiểm tra tài khoản user trong thread_id này
        let userInThread = await db.get(
            `SELECT u.thread_id, u.psid, u.name, u.credits, u.level, u.current_exp, u.total_exp, u.energy, u.max_energy, u.vip_until,
                    u.last_energy_update, u.last_energy_update_unix
             FROM messenger_users u
             WHERE u.thread_id = ? AND u.psid = ?`,
            [cleanThreadId, psid]
        );

        // Nếu chưa có, tự động tạo mới tài khoản cho thread này với 10,000 xu khởi nghiệp
        if (!userInThread) {
            const existingProfile = await db.get(
                'SELECT name FROM messenger_users WHERE psid = ? AND name IS NOT NULL ORDER BY id DESC LIMIT 1',
                [psid]
            );
            const defaultName = existingProfile?.name || 'Chiến Binh';

            await db.run(
                `INSERT INTO messenger_users (thread_id, psid, name, credits, level, current_exp, total_exp, energy, max_energy)
                 VALUES (?, ?, ?, 10000, 1, 0, 0, 100, 100)`,
                [cleanThreadId, psid, defaultName]
            );

            userInThread = await db.get(
                `SELECT u.thread_id, u.psid, u.name, u.credits, u.level, u.current_exp, u.total_exp, u.energy, u.max_energy, u.vip_until,
                        u.last_energy_update, u.last_energy_update_unix
                 FROM messenger_users u
                 WHERE u.thread_id = ? AND u.psid = ?`,
                [cleanThreadId, psid]
            );
        }

        const finalServerName = serverMeta.server_name;
        const energyState = computeEnergy(userInThread);

        // 3. Ký Game Session JWT chính thức (Thời hạn 24 giờ) chứa composite key (psid, thread_id)
        const gameSessionToken = signGameSessionToken(psid, cleanThreadId);

        return res.json({
            success: true,
            message: `Đã kết nối thành công vào [${finalServerName}]!`,
            token: gameSessionToken,
            session: {
                psid: userInThread.psid,
                thread_id: userInThread.thread_id,
                server_name: finalServerName,
                user_name: userInThread.name || 'Chiến Binh',
                credits: Number(userInThread.credits || 0),
                level: Number(userInThread.level || 1),
                current_exp: Number(userInThread.current_exp || 0),
                total_exp: Number(userInThread.total_exp || 0),
                energy: energyState.energy,
                max_energy: energyState.maxEnergy,
                vip_until: userInThread.vip_until || null
            }
        });

    } catch (error) {
        console.error('❌ [Auth Route] Lỗi chọn server:', error);
        return res.status(500).json({
            success: false,
            message: 'Không thể kết nối vào máy chủ đã chọn. Vui lòng thử lại!'
        });
    }
});

/**
 * GET /api/auth/me
 * Kiểm tra trạng thái phiên làm việc hiện tại và thông tin người chơi
 */
router.get('/me', verifyTempToken, async (req, res) => {
    try {
        const psid = req.user.psid;
        const thread_id = req.user.thread_id;

        if (thread_id) {
            const user = await db.get(
                `SELECT u.*, COALESCE(NULLIF(ajg.thread_name, ''), NULLIF(t.thread_name, ''), '') AS cached_thread_name
                 FROM messenger_users u
                 LEFT JOIN account_joined_groups ajg ON u.thread_id = ajg.thread_id
                 LEFT JOIN thread_info_cache t ON u.thread_id = t.thread_id
                 WHERE u.thread_id = ? AND u.psid = ?`,
                [thread_id, psid]
            );

            if (user) {
                const energyState = computeEnergy(user);
                return res.json({
                    success: true,
                    authenticated: true,
                    type: 'game_session',
                    user: {
                        psid: user.psid,
                        thread_id: user.thread_id,
                        server_name: user.cached_thread_name || `Nhóm #${user.thread_id.slice(-6)}`,
                        name: user.name,
                        credits: Number(user.credits || 0),
                        level: Number(user.level || 1),
                        energy: energyState.energy,
                        max_energy: energyState.maxEnergy,
                        vip_until: user.vip_until
                    }
                });
            }
        }

        // Trường hợp Temp Session (chưa chọn server)
        const account = await db.get('SELECT psid, created_at FROM web_accounts WHERE psid = ?', [psid]);
        return res.json({
            success: true,
            authenticated: true,
            type: 'temp_session',
            user: {
                psid: account?.psid || psid,
                created_at: account?.created_at
            }
        });

    } catch (error) {
        console.error('❌ [Auth Route] Lỗi /me:', error);
        return res.status(500).json({
            success: false,
            message: 'Không thể kiểm tra phiên làm việc hiện tại.'
        });
    }
});

module.exports = router;
