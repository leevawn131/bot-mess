const fs = require("fs");
const path = require("path");

const CACHE_DIR = path.resolve(__dirname, "../../cache");
const LEGACY_STATS_PATH = path.resolve(__dirname, "../../message_stats.json");

/**
 * Lấy đường dẫn tệp thống kê tin nhắn theo Cụm
 * @param {number|string} clusterId 
 * @returns {string} Đường dẫn tuyệt đối tới file cache/message_stats_cluster_{clusterId}.json
 */
function getClusterStatsPath(clusterId) {
  const cId = clusterId || 1;
  return path.resolve(CACHE_DIR, `message_stats_cluster_${cId}.json`);
}

/**
 * Đọc an toàn dữ liệu thống kê của một Cụm cụ thể
 * @param {number|string} clusterId 
 * @returns {Object} Đối tượng thống kê tin nhắn của Cụm
 */
function readClusterStats(clusterId) {
  const filePath = getClusterStatsPath(clusterId);
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      return parsed && typeof parsed === "object" ? parsed : {};
    }
  } catch (err) {
    console.error(`❌ Lỗi đọc file thống kê Cụm ${clusterId}:`, err.message);
  }
  return {};
}

/**
 * Ghi dữ liệu thống kê của một Cụm xuống đĩa
 * @param {number|string} clusterId 
 * @param {Object} statsData 
 */
function writeClusterStats(clusterId, statsData) {
  const filePath = getClusterStatsPath(clusterId);
  try {
    if (!fs.existsSync(CACHE_DIR)) {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
    }
    fs.writeFileSync(filePath, JSON.stringify(statsData || {}, null, 2));
  } catch (err) {
    console.error(`❌ Lỗi ghi file thống kê Cụm ${clusterId}:`, err.message);
  }
}

/**
 * Đọc và hợp nhất toàn bộ dữ liệu thống kê từ tất cả các tệp Cụm
 * (Phục vụ lệnh tra cứu admin, tính năng toàn bot, hoặc fallback phục hồi dữ liệu)
 * @returns {Object} Đối tượng gộp thống kê tin nhắn của tất cả các nhóm
 */
function getAllMessageStats() {
  const merged = {};

  try {
    // 1. Quét và nạp tất cả các file cache/message_stats_cluster_*.json
    if (fs.existsSync(CACHE_DIR)) {
      const clusterFiles = fs
        .readdirSync(CACHE_DIR)
        .filter((file) => file.startsWith("message_stats_cluster_") && file.endsWith(".json"));

      for (const file of clusterFiles) {
        try {
          const filePath = path.resolve(CACHE_DIR, file);
          const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
          if (data && typeof data === "object") {
            for (const [threadID, threadStats] of Object.entries(data)) {
              if (!merged[threadID]) {
                merged[threadID] = threadStats;
              } else {
                // Nếu trùng threadID (trường hợp hiếm khi nhóm vừa chuyển cụm), gộp thành viên
                merged[threadID] = { ...merged[threadID], ...threadStats };
              }
            }
          }
        } catch (err) {
          console.error(`❌ Lỗi nạp tệp thống kê cụm ${file}:`, err.message);
        }
      }
    }

    // 2. Dự phòng: Nếu có file legacy message_stats.json, bổ sung các nhóm chưa có trong các cụm
    if (fs.existsSync(LEGACY_STATS_PATH)) {
      try {
        const legacyData = JSON.parse(fs.readFileSync(LEGACY_STATS_PATH, "utf8"));
        if (legacyData && typeof legacyData === "object") {
          for (const [threadID, threadStats] of Object.entries(legacyData)) {
            if (!merged[threadID]) {
              merged[threadID] = threadStats;
            }
          }
        }
      } catch (err) {
        console.error("❌ Lỗi nạp file dự phòng message_stats.json:", err.message);
      }
    }
  } catch (err) {
    console.error("❌ Lỗi getAllMessageStats:", err.message);
  }

  return merged;
}

module.exports = {
  getClusterStatsPath,
  readClusterStats,
  writeClusterStats,
  getAllMessageStats,
};
