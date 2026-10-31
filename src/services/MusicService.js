const { exec } = require('child_process');
const util = require('util');
const execPromise = util.promisify(exec);
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const { getConnection } = require(path.resolve(__dirname, '../../modules/utils/database'));
const { consumeEnergy, readAndSyncEnergy } = require(path.resolve(__dirname, '../../modules/utils/energySystem'));
const logger = require(path.resolve(__dirname, '../utils/logger'));

const SEARCH_CACHE_TTL = 5 * 60 * 1000;

class MusicService {
  constructor() {
    this.searchCache = global.musicSearchCache || {};
    global.musicSearchCache = this.searchCache;
  }

  getYtDlpBaseCommand() {
    const envBin = String(process.env.YTDLP_BIN || '').trim();
    if (envBin) return `"${envBin}"`;
    const venvPython = path.resolve(__dirname, '../../.venv/bin/python');
    if (fs.existsSync(venvPython)) return `"${venvPython}" -m yt_dlp`;
    return 'yt-dlp';
  }

  getYtDlpCookieArg() {
    const candidates = [
      process.env.YTDLP_COOKIES_FILE,
      path.resolve(__dirname, '../../youtube_cookies.txt'),
      path.resolve(__dirname, '../../cache/youtube_cookies.txt'),
      path.resolve(process.cwd(), 'youtube_cookies.txt'),
      path.resolve(process.cwd(), 'cache/youtube_cookies.txt'),
      path.resolve(process.env.HOME || '', '.config/yt-dlp/cookies.txt'),
    ].filter(Boolean);

    for (const cookieFile of candidates) {
      try {
        if (fs.existsSync(cookieFile) && fs.statSync(cookieFile).size > 0) {
          return `--cookies "${cookieFile}"`;
        }
      } catch (_) {}
    }
    return '';
  }

  buildYtDlpCommand(mainArgs, cacheDir) {
    const defaultCacheDir = path.resolve(__dirname, '../../cache/music');
    const targetDir = cacheDir || defaultCacheDir;
    if (!fs.existsSync(targetDir)) {
      try { fs.mkdirSync(targetDir, { recursive: true }); } catch (_) {}
    }
    const cookie = this.getYtDlpCookieArg();
    const extra = [cookie, `--paths "${targetDir}"`, '--no-simulate', '--ignore-config', '--no-download-archive', '--force-overwrites']
      .filter(Boolean)
      .join(' ');
    return `${this.getYtDlpBaseCommand()} ${extra} ${mainArgs}`.trim();
  }

  async execYtDlp(command, options = {}) {
    try {
      const { stdout } = await execPromise(command, {
        stdio: 'pipe',
        timeout: 120000,
        maxBuffer: 10 * 1024 * 1024,
        encoding: 'utf8',
        ...options
      });
      return stdout;
    } catch (error) {
      const msg = String(error.message || '');
      if ((msg.includes('403') || msg.includes('Forbidden') || msg.includes('Sign in')) && command.includes('--cookies')) {
        const commandNoCookies = command.replace(/--cookies\s+"[^"]+"/g, '').replace(/--cookies\s+\S+/g, '');
        const { stdout } = await execPromise(commandNoCookies, {
          stdio: 'pipe',
          timeout: 120000,
          maxBuffer: 10 * 1024 * 1024,
          encoding: 'utf8',
          ...options
        });
        return stdout;
      }
      throw error;
    }
  }

  async ensureMp3Format(filePath) {
    if (!filePath || !fs.existsSync(filePath)) return filePath;
    if (filePath.toLowerCase().endsWith('.mp3')) return filePath;

    const mp3Path = filePath.replace(/\.[^.]+$/, '.mp3');
    if (fs.existsSync(mp3Path)) {
      try { if (filePath !== mp3Path) fs.unlinkSync(filePath); } catch (_) {}
      return mp3Path;
    }

    try {
      await execPromise(`ffmpeg -y -i "${filePath}" -q:a 2 "${mp3Path}"`, { timeout: 30000 });
      if (fs.existsSync(mp3Path)) {
        try { fs.unlinkSync(filePath); } catch (_) {}
        return mp3Path;
      }
    } catch (e) {
      logger.error('⚠️ Failed to convert audio to MP3:', e);
    }
    return filePath;
  }

  parseYouTubeSearchResults(html, limit = 5) {
    try {
      const match = String(html || '').match(/var ytInitialData\s*=\s*(\{.+?\})\s*;/s);
      if (!match || !match[1]) return [];
      const data = JSON.parse(match[1]);

      const renderers = [];
      const collect = (node) => {
        if (!node || typeof node !== 'object' || renderers.length >= 20) return;
        if (Array.isArray(node)) {
          for (const item of node) collect(item);
          return;
        }
        if (node.videoRenderer) renderers.push(node.videoRenderer);
        for (const val of Object.values(node)) {
          if (val && typeof val === 'object') collect(val);
        }
      };
      collect(data);

      const results = [];
      for (const r of renderers) {
        if (results.length >= limit) break;
        const videoId = r.videoId;
        if (!videoId) continue;
        const titleRuns = r.title && Array.isArray(r.title.runs) ? r.title.runs : [];
        const title = titleRuns.map(run => run.text).filter(Boolean).join('').trim() || null;
        results.push({
          url: `https://www.youtube.com/watch?v=${videoId}`,
          title: title || 'Unknown Title',
          videoId
        });
      }
      return results;
    } catch (_) {
      return [];
    }
  }

  /**
   * Tìm kiếm bài hát trên YouTube
   */
  async searchTracks(query, limit = 5) {
    const cacheKey = `v3:${query}::${limit}`;
    const cached = this.searchCache[cacheKey];
    if (cached && Date.now() - cached.ts < SEARCH_CACHE_TTL && cached.results?.length > 0) {
      return cached.results;
    }

    // 1. Scraping nhanh kết quả tìm kiếm YouTube
    try {
      const res = await axios.get('https://www.youtube.com/results', {
        params: { search_query: query },
        timeout: 6000,
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
      });
      const parsed = this.parseYouTubeSearchResults(res.data, limit);
      if (parsed.length > 0) {
        this.searchCache[cacheKey] = { ts: Date.now(), results: parsed };
        return parsed;
      }
    } catch (e) {
      logger.warn(`Search page scrape failed: ${e.message}`);
    }

    // 2. Fallback CLI yt-dlp
    try {
      const cmd = this.buildYtDlpCommand(`"ytsearch${limit}:${query}" --dump-json -j`);
      const raw = await this.execYtDlp(cmd, { timeout: 10000 });
      const results = [];
      for (const line of raw.split(/\r?\n/).filter(Boolean)) {
        try {
          const info = JSON.parse(line);
          if (info) {
            results.push({
              url: info.webpage_url || info.url || `https://www.youtube.com/watch?v=${info.id}`,
              title: info.title || 'Unknown Title',
              videoId: info.id
            });
          }
        } catch (_) {}
      }
      if (results.length > 0) {
        const slice = results.slice(0, limit);
        this.searchCache[cacheKey] = { ts: Date.now(), results: slice };
        return slice;
      }
    } catch (e) {
      logger.warn(`yt-dlp search failed: ${e.message}`);
    }

    return [];
  }

  /**
   * Tải audio từ YouTube URL sang định dạng MP3
   */
  async downloadTrack(url, cacheDir) {
    const targetDir = cacheDir || path.resolve(__dirname, '../../cache/music');
    if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });

    const videoIdMatch = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
    const videoId = videoIdMatch ? videoIdMatch[1] : `yt_${Date.now()}`;
    const mp3Path = path.join(targetDir, `${videoId}.mp3`);

    if (fs.existsSync(mp3Path)) {
      return { audioPath: mp3Path, videoId };
    }

    const cmd = this.buildYtDlpCommand(
      `-x --audio-format mp3 --audio-quality 128K --print "title:%(title)s" -o "${videoId}.%(ext)s" "${url}"`,
      targetDir
    );

    const out = await this.execYtDlp(cmd);
    let title = 'Audio';
    for (const line of String(out || '').split(/\r?\n/)) {
      if (line.trim().startsWith('title:')) {
        title = line.trim().slice('title:'.length).trim();
      }
    }

    if (fs.existsSync(mp3Path)) {
      return { audioPath: mp3Path, title, videoId };
    }

    throw new Error('Không thể tải bài hát từ link đã cho');
  }

  /**
   * Kiểm tra và trừ thể lực người dùng (tiêu chuẩn 25 thể lực)
   */
  async consumeUserEnergy(threadID, senderID, amount = 25) {
    let conn;
    try {
      conn = await getConnection();
      return await consumeEnergy(conn, String(threadID), String(senderID), amount);
    } catch (e) {
      logger.error('Energy check error in MusicService:', e);
      return { ok: false, message: '❌ Lỗi hệ thống thể lực.' };
    } finally {
      if (conn) conn.release();
    }
  }

  /**
   * Xử lý trọn gói phát nhạc theo yêu cầu tự nhiên (phục vụ AI Tool play_music)
   */
  async playMusicNatural({ api, threadID, senderID, query, messageID }) {
    const sThreadID = String(threadID);
    const sSenderID = String(senderID);

    // 1. Kiểm tra thể lực
    const energyResult = await this.consumeUserEnergy(sThreadID, sSenderID, 25);
    if (!energyResult.ok) {
      throw new Error(energyResult.message || 'Không đủ thể lực để nghe nhạc (cần 25 thể lực).');
    }

    // 2. Tìm kiếm bài hát
    let targetUrl = query;
    let trackTitle = query;

    if (!query.includes('youtube.com') && !query.includes('youtu.be')) {
      const searchResults = await this.searchTracks(query, 1);
      if (!searchResults || searchResults.length === 0) {
        throw new Error(`Không tìm thấy bài hát nào khớp với từ khóa "${query}".`);
      }
      targetUrl = searchResults[0].url;
      trackTitle = searchResults[0].title;
    }

    // 3. Tải file âm thanh
    const downloaded = await this.downloadTrack(targetUrl);
    const audioPath = downloaded.audioPath;
    const finalTitle = downloaded.title || trackTitle;

    // 4. Gửi file qua Messenger attachment nếu api được cung cấp
    if (api && typeof api.sendMessage === 'function') {
      const stats = fs.statSync(audioPath);
      const sizeMB = (stats.size / 1024 / 1024).toFixed(2);

      if (stats.size > 25 * 1024 * 1024) {
        try { fs.unlinkSync(audioPath); } catch (_) {}
        throw new Error(`File nhạc quá lớn (${sizeMB}MB), vượt quá giới hạn 25MB của Facebook.`);
      }

      const energyText = `\n⚡ Thể lực: -25 (${energyResult.energy}/${energyResult.maxEnergy})`;
      const msgObj = {
        body: `🎵 ${finalTitle}${energyText}`,
        attachment: fs.createReadStream(audioPath)
      };

      if (messageID) {
        await api.sendMessage(msgObj, sThreadID, undefined, messageID);
      } else {
        await api.sendMessage(msgObj, sThreadID);
      }

      // Dọn dẹp file sau 15 giây
      setTimeout(() => {
        try { if (fs.existsSync(audioPath)) fs.unlinkSync(audioPath); } catch (_) {}
      }, 15000);
    }

    return {
      success: true,
      title: finalTitle,
      audioPath,
      energy: energyResult
    };
  }
}

module.exports = new MusicService();
