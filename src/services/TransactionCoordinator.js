const path = require('path');
const { getConnection } = require(path.resolve(__dirname, '../../modules/utils/database'));
const logger = require(path.resolve(__dirname, '../utils/logger'));

// Async Mutex Queue trong cùng Worker để serialize tuần tự các write transactions
let localTxLock = Promise.resolve();

class TransactionCoordinator {
  /**
   * Thực thi callback bên trong SQLite Transaction Atomic với BEGIN IMMEDIATE
   * Đảm bảo:
   * 1. Mutex serialize trong worker (local)
   * 2. BEGIN IMMEDIATE acquire SQLite RESERVED lock (cross-worker/cross-process)
   * 3. Tự động ROLLBACK khi có lỗi
   * @param {Function} transactionCallback async (connection) => any
   * @returns {Promise<any>}
   */
  async runTransaction(transactionCallback) {
    const previous = localTxLock;
    let releaseLock;
    localTxLock = new Promise(resolve => { releaseLock = resolve; });
    await previous;

    let connection;
    try {
      connection = await getConnection();
      
      // Thực thi BEGIN IMMEDIATE để chặn các worker khác chen ngang
      await connection.execute('BEGIN IMMEDIATE;');

      const result = await transactionCallback(connection);

      await connection.execute('COMMIT;');
      return result;
    } catch (err) {
      if (connection) {
        try {
          await connection.execute('ROLLBACK;');
        } catch (rbErr) {
          logger.warn(`⚠️ [TransactionCoordinator] Lỗi khi rollback: ${rbErr.message}`);
        }
      }
      throw err;
    } finally {
      if (connection) {
        connection.release();
      }
      releaseLock();
    }
  }
}

module.exports = new TransactionCoordinator();
