const fs = require("fs");
const path = require("path");
const { execute } = require(path.resolve(__dirname, "../modules/utils/database"));

const CACHE_DIR = path.resolve(__dirname, "../cache");
const BACKUP_DIR = path.resolve(__dirname, "../cache/backups");

async function isolateGroupStats() {
  const args = process.argv.slice(2);
  const getArg = (flag, def) => {
    const idx = args.indexOf(flag);
    return idx !== -1 && args[idx + 1] ? args[idx + 1] : def;
  };

  const rawThreadArg = getArg("--thread", "");
  if (!rawThreadArg) {
    console.error("🛑 Thiếu tham số bắt buộc --thread <threadID>!");
    console.error("👉 Cú pháp: node scripts/isolate_group_to_cluster.js --thread <threadID> [--from <clusterId>] [--to <clusterId>] [--profile <ProfileName>]");
    process.exit(1);
  }

  const threadId = String(rawThreadArg).trim();
  const fromCluster = Number(getArg("--from", "3"));
  const toCluster = Number(getArg("--to", "4"));
  const profileName = getArg("--profile", "Profile 3");

  console.log(`🚀 [TÁCH DỮ LIỆU TIN NHẮN NHÓM SANG CỤM ${toCluster}]`);
  console.log(`- Nhóm mục tiêu (threadID): ${threadId}`);
  console.log(`- Cụm nguồn: ${fromCluster}`);
  console.log(`- Cụm đích: ${toCluster}`);
  console.log(`- Profile phụ trách: ${profileName}`);

  if (!fs.existsSync(BACKUP_DIR)) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");

  // 1. TÁCH MESSAGE_STATS
  const fromStatsPath = path.resolve(CACHE_DIR, `message_stats_cluster_${fromCluster}.json`);
  const toStatsPath = path.resolve(CACHE_DIR, `message_stats_cluster_${toCluster}.json`);

  if (!fs.existsSync(fromStatsPath)) {
    console.error(`❌ Không tìm thấy file thống kê cụm nguồn: ${fromStatsPath}`);
    process.exit(1);
  }

  let fromStats = {};
  try {
    fromStats = JSON.parse(fs.readFileSync(fromStatsPath, "utf8"));
  } catch (err) {
    console.error(`❌ Lỗi đọc file ${fromStatsPath}:`, err.message);
    process.exit(1);
  }

  if (!fromStats[threadId]) {
    console.error(`❌ Không tìm thấy dữ liệu của nhóm ${threadId} trong Cụm ${fromCluster}!`);
    process.exit(1);
  }

  // Backup nguồn
  const backupStatsFile = path.resolve(BACKUP_DIR, `message_stats_cluster_${fromCluster}_pre_isolate_${timestamp}.json`);
  fs.writeFileSync(backupStatsFile, JSON.stringify(fromStats, null, 2), "utf8");
  console.log(`💾 Đã sao lưu thống kê Cụm ${fromCluster} tại: ${backupStatsFile}`);

  // Đọc file đích (nếu đã có) hoặc khởi tạo mới
  let toStats = {};
  if (fs.existsSync(toStatsPath)) {
    try {
      toStats = JSON.parse(fs.readFileSync(toStatsPath, "utf8")) || {};
    } catch (e) {
      toStats = {};
    }
  }

  // Sao chép dữ liệu nhóm mục tiêu
  toStats[threadId] = fromStats[threadId];
  const userCount = Object.keys(toStats[threadId] || {}).length;
  console.log(`📦 Đã trích xuất ${userCount} thành viên và lịch sử tin nhắn của nhóm ${threadId}.`);

  // Giữ lại 2 box test cho Cụm đích (nếu có)
  const testBoxes = ["1523319575522034", "844251878447942"];
  testBoxes.forEach(bId => {
    if (fromStats[bId] && !toStats[bId]) {
      toStats[bId] = fromStats[bId];
    }
  });

  // Ghi file Cụm đích
  fs.writeFileSync(toStatsPath, JSON.stringify(toStats, null, 2), "utf8");
  console.log(`✅ Đã ghi thành công ${Object.keys(toStats).length} nhóm vào: ${toStatsPath}`);

  // Xóa nhóm khỏi Cụm nguồn
  delete fromStats[threadId];
  fs.writeFileSync(fromStatsPath, JSON.stringify(fromStats, null, 2), "utf8");
  console.log(`🧹 Đã gỡ nhóm ${threadId} khỏi Cụm ${fromCluster} (còn lại ${Object.keys(fromStats).length} nhóm).`);

  // 2. TÁCH CHECKTT DAILY TOP STATE
  const fromDailyPath = path.resolve(CACHE_DIR, `checktt_daily_top_state_cluster_${fromCluster}.json`);
  const toDailyPath = path.resolve(CACHE_DIR, `checktt_daily_top_state_cluster_${toCluster}.json`);
  if (fs.existsSync(fromDailyPath)) {
    try {
      const fromDaily = JSON.parse(fs.readFileSync(fromDailyPath, "utf8")) || {};
      let toDaily = {};
      if (fs.existsSync(toDailyPath)) {
        try { toDaily = JSON.parse(fs.readFileSync(toDailyPath, "utf8")) || {}; } catch (e) {}
      }

      if (fromDaily[threadId]) {
        toDaily[threadId] = fromDaily[threadId];
        delete fromDaily[threadId];
      }
      testBoxes.forEach(bId => {
        if (fromDaily[bId] && !toDaily[bId]) toDaily[bId] = fromDaily[bId];
      });

      fs.writeFileSync(toDailyPath, JSON.stringify(toDaily, null, 2), "utf8");
      fs.writeFileSync(fromDailyPath, JSON.stringify(fromDaily, null, 2), "utf8");
      console.log(`✅ Đã đồng bộ checktt_daily_top_state sang Cụm ${toCluster}.`);
    } catch (e) {
      console.warn("⚠️ Lỗi xử lý checktt_daily_top_state:", e.message);
    }
  }

  // 3. TÁCH CHECKTT MONTHLY TOP STATE
  const fromMonthlyPath = path.resolve(CACHE_DIR, `checktt_monthly_top_state_cluster_${fromCluster}.json`);
  const toMonthlyPath = path.resolve(CACHE_DIR, `checktt_monthly_top_state_cluster_${toCluster}.json`);
  try {
    let toMonthly = {};
    if (fs.existsSync(toMonthlyPath)) {
      try { toMonthly = JSON.parse(fs.readFileSync(toMonthlyPath, "utf8")) || {}; } catch (e) {}
    }
    if (fs.existsSync(fromMonthlyPath)) {
      const fromMonthly = JSON.parse(fs.readFileSync(fromMonthlyPath, "utf8")) || {};
      if (fromMonthly[threadId]) {
        toMonthly[threadId] = fromMonthly[threadId];
        delete fromMonthly[threadId];
      }
      testBoxes.forEach(bId => {
        if (fromMonthly[bId] && !toMonthly[bId]) toMonthly[bId] = fromMonthly[bId];
      });
      fs.writeFileSync(fromMonthlyPath, JSON.stringify(fromMonthly, null, 2), "utf8");
    } else {
      toMonthly[threadId] = "2026-08";
    }
    fs.writeFileSync(toMonthlyPath, JSON.stringify(toMonthly, null, 2), "utf8");
    console.log(`✅ Đã đồng bộ checktt_monthly_top_state sang Cụm ${toCluster}.`);
  } catch (e) {
    console.warn("⚠️ Lỗi xử lý checktt_monthly_top_state:", e.message);
  }

  // 4. KHỞI TẠO TOP_REPORTS_LAST_CHECK
  const toTopReportsPath = path.resolve(CACHE_DIR, `top_reports_last_check_cluster_${toCluster}.json`);
  if (!fs.existsSync(toTopReportsPath)) {
    const defaultReports = {
      daily: new Date().toISOString().slice(0, 10),
      streakReset: new Date().toISOString().slice(0, 10)
    };
    fs.writeFileSync(toTopReportsPath, JSON.stringify(defaultReports, null, 2), "utf8");
    console.log(`✅ Đã tạo top_reports_last_check cho Cụm ${toCluster}.`);
  }

  // 5. CẬP NHẬT RÀNG BUỘC NHÓM TRONG SQLITE
  try {
    const profilesJson = JSON.stringify([profileName]);
    await execute(
      `INSERT INTO group_profile_bindings (thread_id, cluster_id, is_admin_rental, assigned_profiles)
       VALUES (?, ?, 0, ?)
       ON CONFLICT(thread_id) DO UPDATE SET 
         cluster_id = EXCLUDED.cluster_id, 
         assigned_profiles = EXCLUDED.assigned_profiles,
         assigned_at = CURRENT_TIMESTAMP`,
      [threadId, toCluster, profilesJson]
    );
    console.log(`🔗 [SQLite] Đã cập nhật group_profile_bindings: nhóm ${threadId} ➡️ Cụm ${toCluster} (Profile: ${profileName}).`);
  } catch (dbErr) {
    console.error("❌ Lỗi cập nhật SQLite group_profile_bindings:", dbErr.message);
  }

  console.log(`\n🎉 HOÀN THÀNH TÁCH DỮ LIỆU TIN NHẮN CHO NHÓM ${threadId} SANG CỤM ${toCluster}!`);
}

isolateGroupStats()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("❌ Lỗi nghiêm trọng:", err);
    process.exit(1);
  });
