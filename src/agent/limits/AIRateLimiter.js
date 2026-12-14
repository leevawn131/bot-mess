const path = require('path');
const { execute } = require(path.resolve(__dirname, '../../../modules/utils/database'));
const logger = require(path.resolve(__dirname, '../../utils/logger'));

// Cửa sổ giới hạn 5 tiếng = 5 * 60 * 60 * 1000 ms
const WINDOW_MS = 5 * 60 * 60 * 1000;
const DEFAULT_LIMIT = 30; // 30 tin nhắn / 5 tiếng cho người dùng / nhóm thường
const VIP_LIMIT = 100;    // 100 tin nhắn / 5 tiếng cho nhóm VIP hoặc thành viên VIP
const WARN_DEBOUNCE_MS = 60 * 1000; // 60 giây debounce cảnh báo chống spam

class AIRateLimiter {
  constructor() {
    this.memoryCache = new Map(); // key: `${threadID}_${userID}` -> { count, windowStart, lastUpdate }
    this.warnDebounceMap = new Map(); // key -> lastWarningTimestamp
    this.isTableReady = false;
  }

  /**
   * Khởi tạo bảng ai_user_rate_limits trong SQLite bot.db nếu chưa có
   */
  async initTable() {
    if (this.isTableReady) return;
    try {
      await execute(`
        CREATE TABLE IF NOT EXISTS ai_user_rate_limits (
          thread_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          count INTEGER NOT NULL DEFAULT 0,
          window_start INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (thread_id, user_id)
        );
      `);
      await execute(`
        CREATE INDEX IF NOT EXISTS idx_rate_thread_user 
        ON ai_user_rate_limits (thread_id, user_id);
      `);
      this.isTableReady = true;
    } catch (err) {
      logger.error('❌ [AIRateLimiter] Lỗi khởi tạo bảng ai_user_rate_limits:', err);
    }
  }

  /**
   * Kiểm tra quyền Admin (Boss hoặc bot admin trong config.adminIDs)
   * @param {object} param0 
   * @returns {boolean}
   */
  isAdmin({ senderID, config, botID }) {
    if (!senderID) return false;
    const sSenderID = String(senderID);
    if (sSenderID === String(botID)) return true;
    if (sSenderID === '100037351338722') return true; // Boss
    const adminList = Array.isArray(config?.adminIDs) ? config.adminIDs.map(String) : [];
    return adminList.includes(sSenderID);
  }

  /**
   * Kiểm tra xem ngữ cảnh hiện tại có thuộc diện VIP hay không
   * VIP khi:
   * 1. Nhóm là Admin Rental (is_admin_rental === 1)
   * 2. Hoặc người thuê nhóm là thành viên VIP (vip_users.json)
   * 3. Hoặc chính người gửi là thành viên VIP (vip_users.json)
   * 4. Hoặc threadID nằm trong danh sách VIP của config hoặc biến môi trường AI_VIP_THREADS
   * @param {object} param0 
   * @returns {Promise<boolean>}
   */
  async isVipContext({ threadID, senderID, config }) {
    const sThreadID = String(threadID || '');
    const sSenderID = String(senderID || '');

    // 1. Kiểm tra cấu hình VIP thread cứng nếu có
    if (Array.isArray(config?.vipGroupIDs) && config.vipGroupIDs.map(String).includes(sThreadID)) {
      return true;
    }
    if (Array.isArray(config?.vipThreads) && config.vipThreads.map(String).includes(sThreadID)) {
      return true;
    }
    if (process.env.AI_VIP_THREADS) {
      const envVipList = process.env.AI_VIP_THREADS.split(',').map(s => s.trim());
      if (envVipList.includes(sThreadID)) return true;
    }

    // 2. Kiểm tra người gửi có phải là VIP User
    try {
      const { isVipUser } = require(path.resolve(__dirname, '../../../modules/utils/vipManager'));
      if (typeof isVipUser === 'function') {
        const userIsVip = await isVipUser(sSenderID);
        if (userIsVip) return true;
      }
    } catch (_) {}

    // 3. Kiểm tra thông tin thuê nhóm (rental status & admin rental)
    try {
      const { checkIsAdminRental, getRenterID } = require(path.resolve(__dirname, '../../../modules/utils/rental'));
      if (typeof checkIsAdminRental === 'function') {
        const isAdminRental = await checkIsAdminRental(sThreadID);
        if (isAdminRental) return true;
      }
      if (typeof getRenterID === 'function') {
        const renterID = await getRenterID(sThreadID);
        if (renterID) {
          const { isVipUser } = require(path.resolve(__dirname, '../../../modules/utils/vipManager'));
          if (typeof isVipUser === 'function' && await isVipUser(renterID)) {
            return true;
          }
        }
      }
    } catch (_) {}

    return false;
  }

  /**
   * Định dạng mốc thời gian hồi phục thành chuỗi giờ:phút (GMT+7)
   * @param {number} timestamp 
   * @returns {string} ví dụ "14:35"
   */
  formatRecoveryTime(timestamp) {
    if (!timestamp) return 'không xác định';
    const d = new Date(timestamp);
    // Tính múi giờ GMT+7 (Việt Nam)
    const vnDate = new Date(d.getTime() + 7 * 60 * 60 * 1000);
    const hours = String(vnDate.getUTCHours()).padStart(2, '0');
    const minutes = String(vnDate.getUTCMinutes()).padStart(2, '0');
    return `${hours}:${minutes}`;
  }

  /**
   * Định dạng thời gian còn lại thành dạng "X giờ Y phút" hoặc "Z phút"
   * @param {number} ms 
   * @returns {string}
   */
  formatRemainingDuration(ms) {
    if (ms <= 0) return 'ngay bây giờ';
    const totalMinutes = Math.ceil(ms / (60 * 1000));
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours > 0 && minutes > 0) return `${hours} giờ ${minutes} phút`;
    if (hours > 0) return `${hours} giờ`;
    return `${minutes} phút`;
  }

  /**
   * Kiểm tra và tiêu thụ 1 lượt tin nhắn AI trong cửa sổ 5 giờ
   * @param {object} param0 
   * @returns {Promise<object>} { allowed, count, limit, isVip, isAdmin, recoveryTimeStr, remainingTimeStr, shouldWarn }
   */
  async checkAndConsume({ threadID, senderID, config, botID }) {
    await this.initTable();

    const sThreadID = String(threadID || '');
    const sSenderID = String(senderID || '');
    const cacheKey = `${sThreadID}_${sSenderID}`;
    const now = Date.now();

    // 1. Nếu là Admin Bot -> Không giới hạn lượt tương tác
    if (this.isAdmin({ senderID: sSenderID, config, botID })) {
      return {
        allowed: true,
        count: 0,
        limit: Infinity,
        remaining: Infinity,
        isVip: true,
        isAdmin: true,
        recoveryTimeStr: '',
        remainingTimeStr: '',
        shouldWarn: false
      };
    }

    // 2. Xác định hạn mức: Nhóm VIP = 100, Nhóm thường = 30
    const isVip = await this.isVipContext({ threadID: sThreadID, senderID: sSenderID, config });
    const limit = isVip ? VIP_LIMIT : DEFAULT_LIMIT;

    // 3. Đọc dữ liệu hiện tại từ RAM cache hoặc SQLite
    let record = this.memoryCache.get(cacheKey);
    if (!record) {
      try {
        const rows = await execute(
          'SELECT count, window_start, updated_at FROM ai_user_rate_limits WHERE thread_id = ? AND user_id = ?',
          [sThreadID, sSenderID]
        );
        if (rows && rows.length > 0) {
          record = {
            count: Number(rows[0].count || 0),
            windowStart: Number(rows[0].window_start || now),
            lastUpdate: Number(rows[0].updated_at || now)
          };
        }
      } catch (dbErr) {
        logger.warn(`[AIRateLimiter] Lỗi đọc SQLite rate limits: ${dbErr.message}`);
      }
    }

    // 4. Nếu chưa có hoặc cửa sổ 5 giờ đã hết hạn -> Làm mới cửa sổ mới
    if (!record || (now - record.windowStart >= WINDOW_MS)) {
      record = {
        count: 0,
        windowStart: now,
        lastUpdate: now
      };
    }

    // 5. Kiểm tra nếu đã vượt quá giới hạn
    if (record.count >= limit) {
      const resetAt = record.windowStart + WINDOW_MS;
      const remainingMs = Math.max(0, resetAt - now);

      // Debounce thông báo cảnh báo: Chỉ gửi tin cảnh báo tối đa 1 lần mỗi 60 giây cho mỗi user
      const lastWarnTime = this.warnDebounceMap.get(cacheKey) || 0;
      const shouldWarn = (now - lastWarnTime >= WARN_DEBOUNCE_MS);
      if (shouldWarn) {
        if (this.warnDebounceMap.size >= 2000) {
          for (const [k, ts] of this.warnDebounceMap.entries()) {
            if (now - ts >= WARN_DEBOUNCE_MS) this.warnDebounceMap.delete(k);
          }
        }
        this.warnDebounceMap.set(cacheKey, now);
      }

      return {
        allowed: false,
        count: record.count,
        limit,
        remaining: 0,
        isVip,
        isAdmin: false,
        resetAt,
        remainingMs,
        recoveryTimeStr: this.formatRecoveryTime(resetAt),
        remainingTimeStr: this.formatRemainingDuration(remainingMs),
        shouldWarn
      };
    }

    // 6. Cho phép tương tác và tăng count (cắt tỉa cache RAM khi vượt 2000 mục để tránh rò rỉ bộ nhớ)
    record.count += 1;
    record.lastUpdate = now;
    if (!this.memoryCache.has(cacheKey) && this.memoryCache.size >= 2000) {
      for (const [k, rec] of this.memoryCache.entries()) {
        if (now - rec.windowStart >= WINDOW_MS) this.memoryCache.delete(k);
      }
      if (this.memoryCache.size >= 2000) {
        const oldestKey = this.memoryCache.keys().next().value;
        if (oldestKey !== undefined) this.memoryCache.delete(oldestKey);
      }
    }
    this.memoryCache.set(cacheKey, record);

    // Lưu bền vững vào SQLite (UPSERT)
    try {
      await execute(`
        INSERT INTO ai_user_rate_limits (thread_id, user_id, count, window_start, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(thread_id, user_id) DO UPDATE SET
          count = excluded.count,
          window_start = excluded.window_start,
          updated_at = excluded.updated_at
      `, [sThreadID, sSenderID, record.count, record.windowStart, record.lastUpdate]);
    } catch (saveErr) {
      logger.warn(`[AIRateLimiter] Lỗi lưu SQLite: ${saveErr.message}`);
    }

    const resetAt = record.windowStart + WINDOW_MS;
    const remainingMs = Math.max(0, resetAt - now);

    return {
      allowed: true,
      count: record.count,
      limit,
      remaining: Math.max(0, limit - record.count),
      isVip,
      isAdmin: false,
      resetAt,
      remainingMs,
      recoveryTimeStr: this.formatRecoveryTime(resetAt),
      remainingTimeStr: this.formatRemainingDuration(remainingMs),
      shouldWarn: false
    };
  }

  /**
   * Hoàn lại 1 lượt tin nhắn nếu bot bị lỗi hệ thống nội bộ (không tính oan người dùng)
   * @param {object} param0 
   */
  async rollback({ threadID, senderID }) {
    const sThreadID = String(threadID || '');
    const sSenderID = String(senderID || '');
    const cacheKey = `${sThreadID}_${sSenderID}`;

    const record = this.memoryCache.get(cacheKey);
    if (record && record.count > 0) {
      record.count -= 1;
      this.memoryCache.set(cacheKey, record);
    }

    try {
      await execute(`
        UPDATE ai_user_rate_limits
        SET count = MAX(0, count - 1), updated_at = ?
        WHERE thread_id = ? AND user_id = ?
      `, [Date.now(), sThreadID, sSenderID]);
    } catch (_) {}
  }
}

module.exports = new AIRateLimiter();
