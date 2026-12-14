const path = require('path');
const txCoordinator = require('./TransactionCoordinator');
const { execute } = require(path.resolve(__dirname, '../../modules/utils/database'));
const logger = require(path.resolve(__dirname, '../utils/logger'));

const BOSS_ID = '100037351338722';
const TRANSFER_TAX_RATE = 0.02;

class EconomyTransferService {
  /**
   * Tính toán hạn mức chuyển tiền hàng ngày
   */
  calculateDailyLimit(userRow) {
    const now = new Date();
    const hasVIP = userRow?.vip_until && new Date(userRow.vip_until) > now;
    const gamesPlayed = parseInt(userRow?.games_played || 0, 10);

    const baseLimit = hasVIP ? 100000 : 50000;
    const bonusPerFiveGames = hasVIP ? 75000 : 50000;
    const dailyLimit = baseLimit + Math.floor(gamesPlayed / 5) * bonusPerFiveGames;

    return { dailyLimit, hasVIP, gamesPlayed };
  }

  /**
   * Kiểm tra điều kiện tiên quyết trước khi chuyển tiền (Revalidation Check)
   */
  async validateTransfer({ threadID, senderID, targetID, amount }) {
    const sThreadID = String(threadID).trim();
    const sSenderID = String(senderID).trim();
    const sTargetID = String(targetID).trim();
    const cleanAmount = Math.max(0, Math.floor(Number(amount) || 0));

    if (cleanAmount <= 0) {
      return { allowed: false, code: 'INVALID_AMOUNT', message: 'Số tiền chuyển phải lớn hơn 0 xu.' };
    }

    if (sSenderID === sTargetID) {
      return { allowed: false, code: 'SELF_TRANSFER', message: 'Không thể tự chuyển tiền cho chính mình.' };
    }

    // 1. Kiểm tra người gửi có đang trong tù ở nhóm này không
    const jailRows = await execute(
      "SELECT jail_until, reason FROM user_jail WHERE thread_id = ? AND psid = ? AND jail_until > datetime('now', 'localtime')",
      [sThreadID, sSenderID]
    );
    if (jailRows && jailRows.length > 0) {
      return {
        allowed: false,
        code: 'SENDER_IN_JAIL',
        message: `Bạn đang trong tù, không thể thực hiện giao dịch! Lý do: ${jailRows[0].reason || 'Vi phạm nội quy'}`
      };
    }

    // 2. Kiểm tra người nhận có đang nợ quá hạn ở nhóm này không
    const targetLoanRows = await execute(
      "SELECT principal, taken_at, due_days FROM bank_loans WHERE thread_id = ? AND psid = ?",
      [sThreadID, sTargetID]
    );
    if (targetLoanRows && targetLoanRows.length > 0) {
      const loan = targetLoanRows[0];
      const takenAt = new Date(loan.taken_at);
      const dueDate = new Date(takenAt.getTime() + loan.due_days * 24 * 60 * 60 * 1000);
      const now = new Date();

      if (now > dueDate) {
        const daysOverdue = Math.floor((now - dueDate) / (1000 * 60 * 60 * 24));
        return {
          allowed: false,
          code: 'TARGET_LOAN_OVERDUE',
          message: `Người nhận đang nợ quá hạn ngân hàng (${daysOverdue} ngày). Không thể chuyển tiền!`
        };
      }
    }

    // 3. Kiểm tra số dư người gửi
    const sUserRows = await execute(
      "SELECT credits, games_played, vip_until FROM messenger_users WHERE thread_id = ? AND psid = ?",
      [sThreadID, sSenderID]
    );
    const sBalance = parseInt(sUserRows?.[0]?.credits || 0, 10);
    const taxAmount = Math.floor(cleanAmount * TRANSFER_TAX_RATE);
    const totalDebit = cleanAmount + taxAmount;

    if (sBalance < totalDebit) {
      return {
        allowed: false,
        code: 'INSUFFICIENT_FUNDS',
        message: `Số dư không đủ! Hiện có: ${sBalance.toLocaleString('vi-VN')} xu, Cần: ${totalDebit.toLocaleString('vi-VN')} xu (đã gồm phí thuế 2%).`,
        currentBalance: sBalance,
        totalDebit
      };
    }

    // 4. Kiểm tra hạn mức ngày (nếu không phải Boss)
    if (sSenderID !== BOSS_ID) {
      const { dailyLimit } = this.calculateDailyLimit(sUserRows?.[0]);
      const now = new Date();
      const vnTime = new Date(now.getTime() + 7 * 60 * 60 * 1000);
      const todayStr = vnTime.toISOString().split('T')[0];

      const limitRows = await execute("SELECT * FROM transfer_limits WHERE psid = ?", [sSenderID]);
      let transferredToday = 0;

      if (limitRows && limitRows.length > 0) {
        const lastReset = new Date(limitRows[0].last_reset);
        const lastResetVN = new Date(lastReset.getTime() + 7 * 60 * 60 * 1000);
        const lastResetStr = lastResetVN.toISOString().split('T')[0];
        if (lastResetStr === todayStr) {
          transferredToday = parseInt(limitRows[0].transferred_today || 0, 10);
        }
      }

      if (transferredToday + cleanAmount > dailyLimit) {
        const remaining = Math.max(0, dailyLimit - transferredToday);
        return {
          allowed: false,
          code: 'LIMIT_EXCEEDED',
          message: `Vượt hạn mức chuyển tiền trong ngày! Hạn mức: ${dailyLimit.toLocaleString('vi-VN')} xu, Đã chuyển: ${transferredToday.toLocaleString('vi-VN')} xu, Còn lại: ${remaining.toLocaleString('vi-VN')} xu.`,
          dailyLimit,
          remaining
        };
      }
    }

    return {
      allowed: true,
      amount: cleanAmount,
      taxAmount,
      totalDebit,
      sSenderID,
      sTargetID,
      sThreadID
    };
  }

  /**
   * Thực hiện chuyển tiền Atomic trong SQLite transaction
   */
  async executeTransfer({ threadID, senderID, targetID, amount, senderName = 'Người gửi', targetName = 'Người nhận' }) {
    // 1. Kiểm tra revalidation trước khi lock
    const validation = await this.validateTransfer({ threadID, senderID, targetID, amount });
    if (!validation.allowed) {
      const err = new Error(validation.message);
      err.code = validation.code;
      throw err;
    }

    const { cleanAmount = validation.amount, taxAmount, totalDebit, sSenderID, sTargetID, sThreadID } = validation;

    // 2. Chạy bên trong transaction an toàn BEGIN IMMEDIATE
    return await txCoordinator.runTransaction(async (conn) => {
      // Re-read số dư bên trong lock transaction để chống double spend
      const [senderCheck] = await conn.execute(
        "SELECT credits FROM messenger_users WHERE thread_id = ? AND psid = ?",
        [sThreadID, sSenderID]
      );
      const currentSenderBalance = parseInt(senderCheck?.[0]?.credits || 0, 10);
      if (currentSenderBalance < totalDebit) {
        throw new Error(`Số dư thay đổi! Hiện có: ${currentSenderBalance.toLocaleString('vi-VN')} xu, cần ${totalDebit.toLocaleString('vi-VN')} xu.`);
      }

      // Đảm bảo tài khoản người nhận tồn tại trong thread này
      const [targetCheck] = await conn.execute(
        "SELECT credits FROM messenger_users WHERE thread_id = ? AND psid = ?",
        [sThreadID, sTargetID]
      );
      if (!targetCheck || targetCheck.length === 0) {
        await conn.execute(
          "INSERT INTO messenger_users (thread_id, psid, name, credits) VALUES (?, ?, ?, 10000)",
          [sThreadID, sTargetID, targetName]
        );
      }

      // Đảm bảo tài khoản Boss tồn tại
      const [bossCheck] = await conn.execute(
        "SELECT credits FROM messenger_users WHERE thread_id = ? AND psid = ?",
        [sThreadID, BOSS_ID]
      );
      if (!bossCheck || bossCheck.length === 0) {
        await conn.execute(
          "INSERT INTO messenger_users (thread_id, psid, name, credits) VALUES (?, ?, 'BOSS NHÀ CÁI', 1000000000)",
          [sThreadID, BOSS_ID]
        );
      }

      // Cập nhật số dư: trừ sender, cộng target, nộp thuế cho Boss
      await conn.execute(
        "UPDATE messenger_users SET credits = credits - ? WHERE thread_id = ? AND psid = ?",
        [totalDebit, sThreadID, sSenderID]
      );
      await conn.execute(
        "UPDATE messenger_users SET credits = credits + ? WHERE thread_id = ? AND psid = ?",
        [cleanAmount, sThreadID, sTargetID]
      );
      if (taxAmount > 0) {
        await conn.execute(
          "UPDATE messenger_users SET credits = credits + ? WHERE thread_id = ? AND psid = ?",
          [taxAmount, sThreadID, BOSS_ID]
        );
      }

      // Cập nhật hạn mức đã chuyển trong ngày (reset sang ngày mới nếu qua 00:00 UTC+7)
      if (sSenderID !== BOSS_ID) {
        const now = new Date();
        const vnNowStr = new Date(now.getTime() + 7 * 60 * 60 * 1000).toISOString().split('T')[0];
        const [limitCheck] = await conn.execute(
          "SELECT psid, transferred_today, last_reset FROM transfer_limits WHERE psid = ?",
          [sSenderID]
        );
        if (limitCheck && limitCheck.length > 0) {
          const prevReset = limitCheck[0].last_reset ? new Date(limitCheck[0].last_reset) : new Date(0);
          const prevResetStr = new Date(prevReset.getTime() + 7 * 60 * 60 * 1000).toISOString().split('T')[0];
          const nextTransferred = (prevResetStr === vnNowStr)
            ? (parseInt(limitCheck[0].transferred_today || 0, 10) + cleanAmount)
            : cleanAmount;
          await conn.execute(
            "UPDATE transfer_limits SET transferred_today = ?, last_reset = ? WHERE psid = ?",
            [nextTransferred, now, sSenderID]
          );
        } else {
          await conn.execute(
            "INSERT INTO transfer_limits (psid, transferred_today, last_reset) VALUES (?, ?, ?)",
            [sSenderID, cleanAmount, now]
          );
        }
      }

      // Đọc lại số dư mới sau khi cập nhật
      const [newSenderRow] = await conn.execute(
        "SELECT credits FROM messenger_users WHERE thread_id = ? AND psid = ?",
        [sThreadID, sSenderID]
      );
      const [newTargetRow] = await conn.execute(
        "SELECT credits FROM messenger_users WHERE thread_id = ? AND psid = ?",
        [sThreadID, sTargetID]
      );

      return {
        success: true,
        senderID: sSenderID,
        targetID: sTargetID,
        amount: cleanAmount,
        taxAmount,
        totalDebit,
        newSenderBalance: parseInt(newSenderRow?.[0]?.credits || 0, 10),
        newTargetBalance: parseInt(newTargetRow?.[0]?.credits || 0, 10)
      };
    });
  }
}

module.exports = new EconomyTransferService();
