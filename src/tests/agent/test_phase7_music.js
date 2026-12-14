process.env.NODE_ENV = 'test';
const assert = require('assert');
const path = require('path');
const aiGateway = require('../../agent/AIGateway');
const musicService = require('../../services/MusicService');
const { execute } = require(path.resolve(__dirname, '../../../modules/utils/database'));

async function runPhase7Tests() {
  console.log('🧪 BẮT ĐẦU KIỂM THỬ TỰ ĐỘNG: PHASE 7 — MUSIC AGENT (TEST CASE 1)\n');

  const testThreadID = 'thread_music_test_77';
  const senderID = 'user_music_test_77';
  const botUID = '100088888888888';

  // Chuẩn bị dữ liệu tài khoản và thể lực (100 thể lực)
  await execute('DELETE FROM messenger_users WHERE thread_id = ?', [testThreadID]);
  await execute(
    "INSERT INTO messenger_users (thread_id, psid, name, credits, energy, max_energy) VALUES (?, ?, 'Minh Music', 50000, 100, 100)",
    [testThreadID, senderID]
  );
  await execute(
    "INSERT OR REPLACE INTO thread_info_cache (thread_id, thread_name, is_group, admin_ids, updated_at) VALUES (?, 'Box Âm Nhạc', 1, ?, ?)",
    [testThreadID, JSON.stringify([{ id: senderID }]), Date.now()]
  );
  await execute(
    "INSERT OR REPLACE INTO rented_groups (thread_id, expire_date) VALUES (?, datetime('now', '+30 days'))",
    [testThreadID]
  );

  const sentMessages = [];
  const mockApi = {
    sendTypingIndicator: (tid) => {
      // Typing indicator called
      return true;
    },
    sendMessage: (msg, tid, cb, mid) => {
      const msgObj = { messageID: `mid_music_${Date.now()}`, body: typeof msg === 'string' ? msg : msg.body, attachment: msg?.attachment };
      sentMessages.push(msgObj);
      if (typeof cb === 'function') cb(null, msgObj);
      return Promise.resolve(msgObj);
    }
  };

  // Mock downloadTrack của MusicService để test không cần tải thật 10MB từ YouTube trên CI/test
  const originalDownload = musicService.downloadTrack;
  musicService.downloadTrack = async (url) => {
    return {
      audioPath: path.resolve(__dirname, '../../../cache/music/test_seeyouagain.mp3'),
      title: 'See You Again - Wiz Khalifa ft. Charlie Puth',
      videoId: 'RgKAFK5djSk'
    };
  };

  // Tạo file MP3 giả lập nếu chưa có
  const testMp3Dir = path.resolve(__dirname, '../../../cache/music');
  const fs = require('fs');
  if (!fs.existsSync(testMp3Dir)) fs.mkdirSync(testMp3Dir, { recursive: true });
  const testMp3Path = path.join(testMp3Dir, 'test_seeyouagain.mp3');
  fs.writeFileSync(testMp3Path, 'ID3_MOCK_AUDIO_DATA_FOR_TESTING');

  try {
    // ============================================================
    // Case 1: Use Case Bắt Buộc 1: "ê bật See You Again đi"
    // ============================================================
    console.log('--- 1. Kiểm thử Use Case 1: "@Bot ê bật See You Again đi" ---');
    const incomingEvent = {
      type: 'message',
      threadID: testThreadID,
      senderID,
      messageID: 'user_msg_music_01',
      body: '@Bot ê bật See You Again đi',
      mentions: { [botUID]: 'Bot' },
      isGroup: true
    };

    const handled = await aiGateway.handleIncomingMessage({
      api: mockApi,
      event: incomingEvent,
      config: { prefix: '!', adminIDs: [senderID] },
      botID: botUID
    });

    assert.strictEqual(handled, true, 'AIGateway phải tiếp nhận tin nhắn âm nhạc');

    // Chờ hàng đợi xử lý xong task
    await new Promise(r => setTimeout(r, 600));

    // Kiểm tra tin nhắn bot gửi ra
    assert.ok(sentMessages.length > 0, 'Bot phải gửi ít nhất 1 tin nhắn phản hồi');
    const lastMsg = sentMessages[sentMessages.length - 1];
    console.log('  📩 Phản hồi từ bot:', lastMsg.body);

    assert.ok(lastMsg.body.includes('See You Again'), 'Tin nhắn phản hồi phải nhắc đến bài hát See You Again');
    console.log('  ✅ Use Case 1 hoàn thành xuất sắc: Nhận diện intent -> Gọi play_music -> Trả lời tự nhiên!');

    // ============================================================
    // Case 2: Kiểm tra Thể Lực Đã Bị Trừ Đúng 25
    // ============================================================
    console.log('\n--- 2. Kiểm tra Thể Lực ---');
    const [userRow] = await execute('SELECT energy FROM messenger_users WHERE thread_id = ? AND psid = ?', [testThreadID, senderID]);
    assert.strictEqual(Number(userRow.energy), 75, 'Thể lực ban đầu 100 phải bị trừ đúng 25 còn 75');
    console.log('  ✅ Thể lực người dùng đã được trừ chính xác 25 điểm (còn 75/100)');

    // ============================================================
    // Case 3: Khi Không Đủ Thể Lực (< 25)
    // ============================================================
    console.log('\n--- 3. Kiểm thử Khi Hết Thể Lực ---');
    await execute('UPDATE messenger_users SET energy = 10 WHERE thread_id = ? AND psid = ?', [testThreadID, senderID]);

    const outOfEnergyEvent = {
      type: 'message',
      threadID: testThreadID,
      senderID,
      messageID: 'user_msg_music_02',
      body: '@Bot bật bài Faded đi',
      mentions: { [botUID]: 'Bot' },
      isGroup: true
    };

    sentMessages.length = 0;
    await aiGateway.handleIncomingMessage({
      api: mockApi,
      event: outOfEnergyEvent,
      config: { prefix: '!', adminIDs: [senderID] },
      botID: botUID
    });

    await new Promise(r => setTimeout(r, 600));

    const failMsg = sentMessages[sentMessages.length - 1];
    console.log('  📩 Phản hồi khi hết thể lực:', failMsg?.body);
    assert.ok(failMsg?.body.includes('thể lực'), 'Phải từ chối do không đủ thể lực');
    console.log('  ✅ Hệ thống báo lỗi trung thực khi thiếu thể lực, không giả vờ thành công');

  } finally {
    // Khôi phục hàm gốc
    musicService.downloadTrack = originalDownload;
    if (fs.existsSync(testMp3Path)) {
      try { fs.unlinkSync(testMp3Path); } catch (_) {}
    }
    await execute('DELETE FROM messenger_users WHERE thread_id = ?', [testThreadID]);
  }

  console.log('\n🎉 TOÀN BỘ KIỂM THỬ PHASE 7 ĐÃ VƯỢT QUA 100%!');
  process.exit(0);
}

runPhase7Tests().catch(err => {
  console.error('❌ Lỗi kiểm thử Phase 7:', err);
  process.exit(1);
});
