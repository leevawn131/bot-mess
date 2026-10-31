const logger = require('../../utils/logger');

class AgentQueue {
  constructor(options = {}) {
    this.maxQueuePerThread = options.maxQueuePerThread || parseInt(process.env.AI_MAX_QUEUE_PER_THREAD, 10) || 5;
    this.maxQueuePerUser = options.maxQueuePerUser || parseInt(process.env.AI_MAX_QUEUE_PER_USER, 10) || 3;
    this.maxExecutionTimeMs = options.maxExecutionTimeMs || parseInt(process.env.AI_TASK_TIMEOUT_MS, 10) || 30000;

    // Map: threadID -> Array<Task>
    this.queues = new Map();
    // Map: threadID -> boolean (đang có task chạy hay không)
    this.runningThreads = new Map();
  }

  /**
   * Thêm một tác vụ AI vào hàng đợi theo threadID
   * @param {object} param0 
   * @returns {Promise<any>}
   */
  enqueue({ threadID, senderID, taskFn, metadata = {} }) {
    const sThreadID = String(threadID);
    const sSenderID = String(senderID);

    if (!this.queues.has(sThreadID)) {
      this.queues.set(sThreadID, []);
    }

    const threadQueue = this.queues.get(sThreadID);

    // 1. Kiểm tra giới hạn hàng đợi theo thread
    if (threadQueue.length >= this.maxQueuePerThread) {
      logger.warn(`⚠️ [AgentQueue] Hàng đợi thread=${sThreadID} đã đầy (${threadQueue.length}/${this.maxQueuePerThread}). Từ chối task mới.`);
      return Promise.reject(new Error(`Hàng đợi tin nhắn nhóm đang bận. Vui lòng chờ xử lý xong các yêu cầu trước.`));
    }

    // 2. Kiểm tra giới hạn hàng đợi theo từng user trong thread
    const userPendingCount = threadQueue.filter(t => t.senderID === sSenderID).length;
    if (userPendingCount >= this.maxQueuePerUser) {
      logger.warn(`⚠️ [AgentQueue] User ${sSenderID} có quá nhiều task chờ trong thread ${sThreadID} (${userPendingCount}/${this.maxQueuePerUser}).`);
      return Promise.reject(new Error(`Bạn đang có quá nhiều yêu cầu đang chờ xử lý. Vui lòng đợi trong giây lát.`));
    }

    return new Promise((resolve, reject) => {
      const task = {
        id: `task_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        threadID: sThreadID,
        senderID: sSenderID,
        taskFn,
        metadata,
        status: 'queued',
        createdAt: Date.now(),
        resolve,
        reject
      };

      threadQueue.push(task);
      this._processNext(sThreadID);
    });
  }

  /**
   * Xử lý task tiếp theo trong hàng đợi của một thread cụ thể
   * @param {string} threadID 
   */
  async _processNext(threadID) {
    if (this.runningThreads.get(threadID)) {
      // Đang có task chạy trong thread này, không chen ngang (đảm bảo A -> B -> C tuần tự)
      return;
    }

    const threadQueue = this.queues.get(threadID);
    if (!threadQueue || threadQueue.length === 0) {
      this.queues.delete(threadID);
      this.runningThreads.delete(threadID);
      return;
    }

    const task = threadQueue.shift();
    if (!task) return;

    this.runningThreads.set(threadID, true);
    task.status = 'running';
    task.startedAt = Date.now();

    let timeoutTimer = null;
    try {
      const timeoutPromise = new Promise((_, reject) => {
        timeoutTimer = setTimeout(() => {
          const err = new Error(`Tác vụ AI vượt quá thời gian thực thi (${this.maxExecutionTimeMs}ms)`);
          err.code = 'ETIMEDOUT';
          reject(err);
        }, this.maxExecutionTimeMs);
      });

      const result = await Promise.race([task.taskFn(), timeoutPromise]);
      task.status = 'completed';
      task.resolve(result);
    } catch (err) {
      task.status = 'failed';
      task.error = err;
      task.reject(err);
    } finally {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      this.runningThreads.set(threadID, false);
      // Tiếp tục thực thi task kế tiếp trong hàng đợi của thread này
      setImmediate(() => this._processNext(threadID));
    }
  }

  /**
   * Trả về độ sâu hiện tại của hàng đợi trong một thread
   * @param {string} threadID 
   * @returns {number}
   */
  getQueueDepth(threadID) {
    const threadQueue = this.queues.get(String(threadID));
    return threadQueue ? threadQueue.length : 0;
  }
}

module.exports = new AgentQueue();
