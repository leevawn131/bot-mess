const fs = require("fs");
const path = require("path");
const { execute } = require("../modules/utils/database");

const STATS_PATH = path.resolve(__dirname, "../message_stats.json");
const CACHE_DIR = path.resolve(__dirname, "../cache");
const BACKUP_DIR = path.resolve(__dirname, "../cache/backups");

async function runMigration() {
  console.log("🚀 Bắt đầu quá trình phân tách và di chuyển message_stats.json sang từng Cụm Worker...");

  if (!fs.existsSync(STATS_PATH)) {
    console.error("❌ Không tìm thấy tệp message_stats.json để phân tách!");
    process.exit(1);
  }

  let originalStats = {};
  try {
    originalStats = JSON.parse(fs.readFileSync(STATS_PATH, "utf8"));
  } catch (err) {
    console.error("❌ Lỗi khi đọc dữ liệu tệp message_stats.json:", err.message);
    process.exit(1);
  }

  const threadIds = Object.keys(originalStats);
  console.log(`📊 Tổng số nhóm phát hiện trong message_stats.json: ${threadIds.length}`);

  // 1. Tạo bản backup an toàn
  if (!fs.existsSync(BACKUP_DIR)) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
  }
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupFile = path.resolve(BACKUP_DIR, `message_stats_pre_migration_${timestamp}.json`);
  fs.writeFileSync(backupFile, JSON.stringify(originalStats, null, 2));
  console.log(`💾 Đã tạo bản sao lưu an toàn tại: ${backupFile}`);

  // 2. Lấy ánh xạ phân bổ nhóm theo Cụm từ SQLite
  const clusterMap = new Map(); // thread_id -> cluster_id
  try {
    const rows = await execute("SELECT thread_id, cluster_id FROM group_profile_bindings");
    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (row && row.thread_id) {
          clusterMap.set(String(row.thread_id), Number(row.cluster_id) || 1);
        }
      }
    }
    console.log(`🔗 Đã nạp ${clusterMap.size} liên kết nhóm từ bảng group_profile_bindings trong SQLite.`);
  } catch (err) {
    console.warn("⚠️ Không thể truy vấn SQLite group_profile_bindings:", err.message);
  }

  // 3. Phân chia dữ liệu theo Cụm
  const clusterData = {
    1: {},
    2: {},
    3: {},
  };

  let assignedCount = 0;
  let fallbackCount = 0;

  for (const tid of threadIds) {
    const cId = clusterMap.get(tid);
    if (cId && clusterData[cId]) {
      clusterData[cId][tid] = originalStats[tid];
      assignedCount++;
    } else {
      // Nhóm lịch sử không có binding chủ động -> Gán vào Cụm 1 để lưu giữ
      clusterData[1][tid] = originalStats[tid];
      fallbackCount++;
    }
  }

  // 4. Ghi các tệp theo Cụm
  if (!fs.existsSync(CACHE_DIR)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  }

  for (const [cId, data] of Object.entries(clusterData)) {
    const cFilePath = path.resolve(CACHE_DIR, `message_stats_cluster_${cId}.json`);
    
    // Nếu tệp cụm đã tồn tại từ trước, merge thêm dữ liệu
    let existingData = {};
    if (fs.existsSync(cFilePath)) {
      try {
        existingData = JSON.parse(fs.readFileSync(cFilePath, "utf8")) || {};
      } catch (e) {}
    }

    const merged = { ...data, ...existingData };
    fs.writeFileSync(cFilePath, JSON.stringify(merged, null, 2));
    console.log(`✅ Cụm ${cId}: Đã ghi ${Object.keys(merged).length} nhóm vào ${cFilePath}`);
  }

  console.log("\n🎉 HOÀN THÀNH PHÂN TÁCH DỮ LIỆU:");
  console.log(`- Nhóm có binding rõ ràng: ${assignedCount}`);
  console.log(`- Nhóm lịch sử được bảo toàn: ${fallbackCount}`);
  console.log(`- Tổng nhóm được bảo toàn 100%: ${threadIds.length}`);
}

if (require.main === module) {
  runMigration()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("❌ Lỗi nghiêm trọng khi chạy migration:", err);
      process.exit(1);
    });
}

module.exports = { runMigration };
