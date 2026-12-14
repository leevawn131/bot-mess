const path = require('path');
const logger = require(path.resolve(__dirname, '../../utils/logger'));

class MessagePacer {
  /**
   * @param {object} options
   * @param {number} [options.minIntervalMs=450] Khoảng cách an toàn tối thiểu giữa 2 lần gửi tin nhắn (ms)
   * @param {number} [options.jitterMs=150] Độ trễ ngẫu nhiên tăng tính tự nhiên, chống nhận diện bot (ms)
   * @param {number} [options.maxQueueSize=100] Số lượng tin nhắn chờ tối đa trong hàng đợi outbound
   * @param {number} [options.maxAgeMs=60000] Thời gian sống tối đa của tin nhắn trong hàng đợi (60s)
   */
  constructor(options = {}) {
    this.minIntervalMs = options.minIntervalMs || parseInt(process.env.OUTBOUND_MIN_INTERVAL_MS, 10) || 450;
    this.jitterMs = options.jitterMs || parseInt(process.env.OUTBOUND_JITTER_MS, 10) || 150;
    this.maxQueueSize = options.maxQueueSize || parseInt(process.env.OUTBOUND_MAX_QUEUE_SIZE, 10) || 100;
    this.maxAgeMs = options.maxAgeMs || parseInt(process.env.OUTBOUND_MAX_AGE_MS, 10) || 60000;

    // Hàng đợi FIFO các tác vụ gửi tin nhắn
    this.queue = [];
    this.isProcessing = false;
    this.activeTypingIndicators = new Map(); // threadID -> stopTypingFn
  }

  /**
   * Tính toán độ trễ gõ phím giả lập hành vi con người
   * @param {string|object} msg 
   * @returns {number} Delay in milliseconds
   */
  calculateHumanTypingDelay(msg) {
    if (msg && typeof msg === 'object' && (msg.noTyping || msg.skipTyping)) {
      return 0;
    }
    let len = 0;
    if (typeof msg === 'string') {
      len = msg.length;
    } else if (msg && typeof msg === 'object') {
      if (typeof msg.body === 'string') len = msg.body.length;
      if (msg.attachment) len += 40;
    }
    if (len === 0) return 0;

    // Tự nhiên 1.2s - 3.5s để người dùng nhìn thấy rõ dấu 3 chấm nhảy múa
    const base = 1200 + Math.min(len * 15, 2300);
    const jitter = Math.floor(Math.random() * 300) - 150;
    return Math.max(1200, Math.min(base + jitter, 3800));
  }

  /**
   * Điểm tiếp nhận bọc hàm api.sendMessage
   */
  sendMessage({
    api,
    originalSendFn,
    msg,
    threadID,
    replyToMessage,
    callback,
    handleAccountBlocked,
    generateOfflineThreadingID
  }) {
    return this._enqueueSendTask({
      api,
      originalSendFn,
      msg,
      threadID,
      replyToMessage,
      callback,
      handleAccountBlocked,
      generateOfflineThreadingID,
      isEffect: false
    });
  }

  /**
   * Điểm tiếp nhận bọc hàm api.sendMessageEffect
   */
  sendMessageEffect({
    api,
    originalSendFn,
    msg,
    threadID,
    replyToMessage,
    callback,
    handleAccountBlocked,
    generateOfflineThreadingID
  }) {
    return this._enqueueSendTask({
      api,
      originalSendFn,
      msg,
      threadID,
      replyToMessage,
      callback,
      handleAccountBlocked,
      generateOfflineThreadingID,
      isEffect: true
    });
  }

  /**
   * Thêm tác vụ gửi tin nhắn vào hàng đợi điều phối tốc độ (Anti-Bay-Acc)
   */
  _enqueueSendTask({
    api,
    originalSendFn,
    msg,
    threadID,
    replyToMessage,
    callback,
    handleAccountBlocked,
    generateOfflineThreadingID,
    isEffect = false
  }) {
    const tid = String(threadID || '');
    const delay = this.calculateHumanTypingDelay(msg);
    const now = Date.now();

    // 1. Kích hoạt hiệu ứng đang soạn tin nhắn (Typing Indicator) ngay lập tức
    if (delay > 0 && tid && api && typeof api.sendTypingIndicator === 'function') {
      try {
        const stopFn = api.sendTypingIndicator(tid);
        if (typeof stopFn === 'function') {
          this.activeTypingIndicators.set(tid, stopFn);
        }
      } catch (_) {}
    }

    // 2. Dọn dẹp tin nhắn quá hạn trong hàng đợi nếu hàng đợi bắt đầu phình to
    if (this.queue.length >= this.maxQueueSize) {
      this._pruneStaleTasks();
    }

    // 3. Nếu vẫn vượt quá ngưỡng an toàn sau khi dọn, từ chối để tránh tràn RAM
    if (this.queue.length >= this.maxQueueSize) {
      this._stopTypingForThread(tid, api);
      logger.warn(`⚠️ [MessagePacer] Hàng đợi outbound quá tải (${this.queue.length}/${this.maxQueueSize}). Từ chối tin nhắn mới thread=${tid}`);
      const dropErr = new Error('Hàng đợi tin nhắn đang quá tải. Vui lòng thử lại sau.');
      if (typeof callback === 'function') {
        callback(dropErr);
        return;
      }
      return Promise.reject(dropErr);
    }

    const hasCallback = typeof callback === 'function';

    const promise = new Promise((resolve, reject) => {
      const task = {
        id: `out_${now}_${Math.random().toString(36).slice(2, 6)}`,
        api,
        originalSendFn,
        msg,
        threadID: tid,
        replyToMessage,
        delay,
        enqueuedAt: now,
        handleAccountBlocked,
        generateOfflineThreadingID,
        isEffect,
        resolve,
        reject,
        callback: (err, res) => {
          const wasBlocked = Boolean(err && typeof handleAccountBlocked === 'function' && handleAccountBlocked(err));
          if (hasCallback && !wasBlocked) {
            try {
              callback(err, res);
            } catch (cbErr) {
              logger.error('❌ [MessagePacer] Lỗi callback người dùng:', cbErr);
            }
          }
          if (err) {
            reject(err);
          } else {
            resolve(res || {});
          }
        }
      };

      this.queue.push(task);
      this._scheduleNext();
    });

    if (hasCallback) {
      // Nếu có callback thì không bắt buộc caller phải await promise
      promise.catch(() => {});
      return;
    }

    return promise;
  }

  _stopTypingForThread(threadID, api) {
    if (!threadID) return;
    try {
      const stopFn = this.activeTypingIndicators.get(threadID);
      if (typeof stopFn === 'function') {
        stopFn();
        this.activeTypingIndicators.delete(threadID);
      } else if (api && typeof api.sendTypingIndicator === 'function') {
        api.sendTypingIndicator(threadID, false);
      }
    } catch (_) {}
  }

  /**
   * Loại bỏ các tin nhắn chờ quá lâu (> maxAgeMs) khi hệ thống bị quá tải
   */
  _pruneStaleTasks() {
    const now = Date.now();
    const freshQueue = [];
    for (const task of this.queue) {
      if (now - task.enqueuedAt > this.maxAgeMs) {
        logger.warn(`⚠️ [MessagePacer] Hủy tin nhắn cũ ${task.id} (chờ > ${this.maxAgeMs}ms) để giảm tải`);
        this._stopTypingForThread(task.threadID, task.api);
        task.callback(new Error('Tin nhắn bị hủy do chờ quá lâu trong hàng đợi gửi tin'));
      } else {
        freshQueue.push(task);
      }
    }
    this.queue = freshQueue;
  }

  /**
   * Lên lịch xử lý tác vụ tiếp theo
   */
  _scheduleNext() {
    if (this.isProcessing) return;
    this._processQueue();
  }

  /**
   * Vòng lặp điều phối tuần tự từng tin nhắn qua API Facebook
   */
  async _processQueue() {
    if (this.isProcessing) return;
    if (this.queue.length === 0) {
      this.isProcessing = false;
      return;
    }

    this.isProcessing = true;
    const task = this.queue.shift();
    if (!task) {
      this.isProcessing = false;
      return;
    }

    // 1. Kiểm tra nếu task đã quá cũ
    const now = Date.now();
    if (now - task.enqueuedAt > this.maxAgeMs) {
      this._stopTypingForThread(task.threadID, task.api);
      task.callback(new Error('Tin nhắn bị hủy do quá thời gian chờ'));
      this.isProcessing = false;
      return this._scheduleNext();
    }

    // 2. Chờ phần thời gian gõ phím còn lại nếu chưa đủ
    const elapsed = now - task.enqueuedAt;
    const remainingTypingDelay = Math.max(0, task.delay - elapsed);
    if (remainingTypingDelay > 0) {
      await new Promise(r => setTimeout(r, remainingTypingDelay));
    }

    // 3. Thực thi gửi tin nhắn với cơ chế an toàn 12s timeout
    await new Promise((resolveDispatch) => {
      let isDone = false;

      const finishDispatch = (err, info) => {
        if (isDone) return;
        isDone = true;

        // Dừng Typing Indicator của thread này
        try {
          const stopFn = this.activeTypingIndicators.get(task.threadID);
          if (typeof stopFn === 'function') {
            stopFn();
            this.activeTypingIndicators.delete(task.threadID);
          } else if (task.api && typeof task.api.sendTypingIndicator === 'function') {
            task.api.sendTypingIndicator(task.threadID, false);
          }
        } catch (_) {}

        try {
          task.callback(err, info);
        } catch (cbErr) {
          logger.error('❌ [MessagePacer] Lỗi callback người dùng:', cbErr);
        }

        resolveDispatch();
      };

      // Fallback timer 12s tránh treo hàng đợi nếu Facebook không trả phản hồi.
      // ID có tiền tố "offline_" + flag unconfirmed để caller biết đây KHÔNG phải messageID
      // thật từ Facebook (tránh đánh dấu nhầm "đã gửi" rồi mất báo cáo / double-send).
      const fallbackTimer = setTimeout(() => {
        if (!isDone) {
          finishDispatch(null, {
            threadID: task.threadID,
            messageID: `offline_${task.threadID}_${Date.now()}`,
            timestamp: Date.now(),
            unconfirmed: true
          });
        }
      }, 12000);

      try {
        task.originalSendFn.call(
          task.api,
          task.msg,
          task.threadID,
          (err, info) => {
            clearTimeout(fallbackTimer);
            finishDispatch(err, info);
          },
          task.replyToMessage
        );
      } catch (callErr) {
        clearTimeout(fallbackTimer);
        finishDispatch(callErr);
      }
    });

    // 4. Giãn cách an toàn (Pacing Interval + Jitter) giữa 2 lần gửi liên tiếp để tránh Checkpoint/Bay acc
    const pacingInterval = this.minIntervalMs + Math.floor(Math.random() * this.jitterMs);
    await new Promise(r => setTimeout(r, pacingInterval));

    this.isProcessing = false;
    this._scheduleNext();
  }

  /**
   * Lấy số lượng tin nhắn đang chờ trong hàng đợi
   */
  getQueueLength() {
    return this.queue.length;
  }
}

module.exports = MessagePacer;
