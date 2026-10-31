const axios = require("axios");

const CRAWLER_URL = "https://cellphones.com.vn/sforum/code-play-together";

/**
 * Cào danh sách Giftcode Play Together mới nhất từ CellphoneS Sforum
 * @returns {Promise<{success: boolean, sourceUrl: string, total: number, codes: Array<{code: string, description: string, statusText: string}>, reason?: string}>}
 */
async function fetchLatestPTGCodesFromWeb() {
  try {
    const response = await axios.get(CRAWLER_URL, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7"
      },
      timeout: 10000
    });

    if (response.status !== 200 || !response.data) {
      return { success: false, reason: `HTTP status ${response.status}`, codes: [] };
    }

    const html = response.data;
    const rows = html.match(/<tr[\s\S]*?<\/tr>/gi) || [];
    const extractedCodes = [];
    const seen = new Set();

    for (const row of rows) {
      const cells = (row.match(/<td[\s\S]*?<\/td>/gi) || []).map(cell => 
        cell.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim()
      );

      if (cells.length >= 3) {
        const [rawCode, rawReward, rawStatus] = cells;
        const cleanCode = rawCode.replace(/[^A-Za-z0-9_]/g, "").toUpperCase();
        const cleanStatus = rawStatus.toLowerCase();

        // Bỏ qua tiêu đề cột hoặc mã không hợp lệ, chỉ lấy code đang còn hạn
        if (
          cleanCode.length >= 4 &&
          cleanCode !== "CODE" &&
          !seen.has(cleanCode) &&
          (cleanStatus.includes("mới") || cleanStatus.includes("còn"))
        ) {
          seen.add(cleanCode);
          extractedCodes.push({
            code: cleanCode,
            description: rawReward || "Quà tặng sự kiện Play Together",
            statusText: rawStatus
          });
        }
      }
    }

    return {
      success: true,
      sourceUrl: CRAWLER_URL,
      total: extractedCodes.length,
      codes: extractedCodes
    };
  } catch (error) {
    console.error("❌ [PTG Crawler] Lỗi khi cào dữ liệu từ web:", error.message);
    return { success: false, reason: error.message, codes: [] };
  }
}

module.exports = { fetchLatestPTGCodesFromWeb };
