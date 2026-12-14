const db = require('../database/database');

class ConversationRepository {
    async getRecentHistory(characterUid, userUid, limit = 30, maxAgeMs = 30 * 60 * 1000, threadId = null) {
        const normThread = threadId !== null && threadId !== undefined ? String(threadId) : '';
        let sql = `
            SELECT * FROM conversation_history
            WHERE character_uid = ? AND COALESCE(thread_id, '') = ? AND user_uid = ?
        `;
        const params = [characterUid, normThread, userUid];

        if (maxAgeMs && maxAgeMs > 0) {
            const cutoff = Date.now() - maxAgeMs;
            sql += ` AND created_at >= ?`;
            params.push(cutoff);
        }

        sql += ` ORDER BY id DESC LIMIT ?`;
        params.push(limit);

        const rows = await db.all(sql, params);
        return rows.reverse(); // Standard chronological order
    }

    async addMessage(characterUid, userUid, role, content, threadId = null) {
        const now = Date.now();
        const normThread = threadId !== null && threadId !== undefined ? String(threadId) : '';
        const sql = `
            INSERT INTO conversation_history (character_uid, thread_id, user_uid, role, content, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
        `;
        const res = await db.run(sql, [characterUid, normThread, userUid, role, content, now]);
        // Clean FIFO if count > 100 per (character_uid, thread_id, user_uid)
        await this.cleanup(characterUid, userUid, 100, normThread);
        return res.lastID;
    }

    async cleanup(characterUid, userUid, maxKeep = 100, threadId = null) {
        const normThread = threadId !== null && threadId !== undefined ? String(threadId) : '';
        const sql = `
            DELETE FROM conversation_history
            WHERE character_uid = ? AND COALESCE(thread_id, '') = ? AND user_uid = ? AND id NOT IN (
                SELECT id FROM conversation_history
                WHERE character_uid = ? AND COALESCE(thread_id, '') = ? AND user_uid = ?
                ORDER BY id DESC
                LIMIT ?
            )
        `;
        await db.run(sql, [characterUid, normThread, userUid, characterUid, normThread, userUid, maxKeep]);
    }
}

module.exports = new ConversationRepository();
