const { getUnnotifiedGiftcodes, broadcastNewGiftcode, crawlAndSyncGiftcodes } = require("./ptgHelper");

/**
 * Kiểm tra các Giftcode mới chưa gửi thông báo và broadcast đến các nhóm đã bật notify
 */
async function checkAndBroadcastNewGiftcodes(api) {
  const currentApi = api || (global.client && global.client.api ? global.client.api : null);
  if (!currentApi) return;

  try {
    const unnotified = await getUnnotifiedGiftcodes();
    if (unnotified && unnotified.length > 0) {
      console.log(`🎁 [PTG Scheduler] Phát hiện ${unnotified.length} Giftcode mới chưa phát sóng. Đang gửi thông báo...`);
      for (const gift of unnotified) {
        await broadcastNewGiftcode(currentApi, gift);
        // Nghỉ 1s giữa các đợt mã quà
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  } catch (e) {
    console.error("❌ [PTG Scheduler] Lỗi khi quét thông báo Giftcode:", e.message);
  }
}

/**
 * Tác vụ cào mã mới từ web và thông báo định kỳ
 */
async function runAutoCrawlAndBroadcast(api) {
  const currentApi = api || (global.client && global.client.api ? global.client.api : null);
  try {
    console.log("🔍 [PTG Scheduler] Đang tự động quét Giftcode mới từ internet...");
    const res = await crawlAndSyncGiftcodes(currentApi);
    if (res.success && res.addedCount > 0) {
      console.log(`✅ [PTG Scheduler] Đã tự động cập nhật ${res.addedCount} Giftcode mới từ web!`);
    }
  } catch (e) {
    console.error("❌ [PTG Scheduler] Lỗi trong tiến trình cào tự động:", e.message);
  }
}

/**
 * Khởi động scheduler Play Together quét giftcode mới định kỳ
 */
function startPTGScheduler() {
  if (global.ptgSchedulerInterval) {
    clearInterval(global.ptgSchedulerInterval);
  }

  console.log("✅ [PTG Scheduler] Tiến trình hỗ trợ Play Together đã sẵn sàng (Tự động cào mã mỗi 45 phút).");

  // Quét cào tự động từ web mỗi 45 phút
  global.ptgSchedulerInterval = setInterval(() => {
    const currentApi = (global.client && global.client.api) ? global.client.api : null;
    runAutoCrawlAndBroadcast(currentApi).catch(e => console.error("❌ [PTG Scheduler] Lỗi chu kỳ cào:", e));
  }, 45 * 60 * 1000);

  // Quét ngay ban đầu sau 10 giây khi bot đã kết nối API hoàn tất
  setTimeout(() => {
    const currentApi = (global.client && global.client.api) ? global.client.api : null;
    runAutoCrawlAndBroadcast(currentApi).catch(e => console.error("❌ [PTG Scheduler] Lỗi cào ban đầu:", e));
  }, 10000);
}

module.exports = {
  startPTGScheduler,
  checkAndBroadcastNewGiftcodes,
  runAutoCrawlAndBroadcast
};
