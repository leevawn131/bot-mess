const { execFile } = require('child_process');
const util = require('util');
const execFilePromise = util.promisify(execFile);
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const { getConnection } = require(path.resolve(__dirname, '../../modules/utils/database'));
const { consumeEnergy, readAndSyncEnergy } = require(path.resolve(__dirname, '../../modules/utils/energySystem'));
const logger = require(path.resolve(__dirname, '../utils/logger'));

const SEARCH_CACHE_TTL = 5 * 60 * 1000;
const MAX_SEARCH_CACHE_KEYS = 200;
const STALE_MUSIC_TTL_MS = 30 * 60 * 1000; // 30 phút

// [CLN-02] Tập hợp đường dẫn và prefix đang tải / đang stream dùng chung giữa MusicService và lệnh !music
global.activeMusicStreams = global.activeMusicStreams || new Set();

class MusicService {
  constructor() {
    this.searchCache = global.musicSearchCache || {};
    global.musicSearchCache = this.searchCache;
    this.activeStreams = global.activeMusicStreams;
  }

  /**
   * [CLN-02] Quét dọn bất đồng bộ các tệp âm thanh tạm quá hạn (30 phút),
   * tuyệt đối bỏ qua mọi tệp đang nằm trong activeStreams (đang tải hoặc đang được stream).
   */
  async cleanupStaleFiles(cacheDir, maxAgeMs = STALE_MUSIC_TTL_MS) {
    const targetDir = cacheDir || path.resolve(__dirname, '../../cache/music');
    try {
      if (!fs.existsSync(targetDir)) return;
      const entries = await fs.promises.readdir(targetDir);
      const now = Date.now();
      for (const name of entries) {
        const fullPath = path.resolve(targetDir, name);
        if (this.isFileLocked(fullPath, name)) continue;
        try {
          const st = await fs.promises.stat(fullPath);
          if (st.isFile() && now - st.mtimeMs > maxAgeMs) {
            if (!this.isFileLocked(fullPath, name)) {
              await fs.promises.unlink(fullPath).catch(() => {});
            }
          }
        } catch (_) {}
      }
    } catch (_) {}
  }

  isFileLocked(fullPath, fileName = '') {
    const resolved = path.resolve(fullPath);
    if (this.activeStreams.has(resolved)) return true;
    const baseName = fileName || path.basename(resolved);
    for (const token of this.activeStreams) {
      if (typeof token === 'string' && token.startsWith('prefix:')) {
        const prefix = token.slice('prefix:'.length);
        if (prefix && baseName.startsWith(prefix)) return true;
      }
    }
    return false;
  }

  getYtDlpExecutable() {
    const envBin = String(process.env.YTDLP_BIN || '').trim();
    if (envBin) return { bin: envBin, prefixArgs: [] };
    const venvPython = path.resolve(__dirname, '../../.venv/bin/python');
    if (fs.existsSync(venvPython)) return { bin: venvPython, prefixArgs: ['-m', 'yt_dlp'] };
    return { bin: 'yt-dlp', prefixArgs: [] };
  }

  getYtDlpCookieFile() {
    const candidates = [
      process.env.YTDLP_COOKIES_FILE,
      path.resolve(__dirname, '../../youtube_cookies.txt'),
      path.resolve(__dirname, '../../cache/youtube_cookies.txt'),
      path.resolve(process.env.HOME || '', '.config/yt-dlp/cookies.txt'),
    ].filter(Boolean);

    for (const cookieFile of candidates) {
      try {
        if (fs.existsSync(cookieFile) && fs.statSync(cookieFile).size > 0) {
          return cookieFile;
        }
      } catch (_) {}
    }
    return null;
  }

  getYtDlpJsRuntimeArgValue() {
    const envNode = String(process.env.YTDLP_NODE_BIN || '').trim();
    if (envNode && fs.existsSync(envNode)) return `node:${envNode}`;
    const execPath = String(process.execPath || '').trim();
    if (execPath && fs.existsSync(execPath)) return `node:${execPath}`;
    return 'node';
  }

  buildYtDlpArgs(mainArgs = [], cacheDir, includeCookies = true) {
    const defaultCacheDir = path.resolve(__dirname, '../../cache/music');
    const targetDir = cacheDir || defaultCacheDir;
    if (!fs.existsSync(targetDir)) {
      try { fs.mkdirSync(targetDir, { recursive: true }); } catch (_) {}
    }
    const { bin, prefixArgs } = this.getYtDlpExecutable();
    const args = [...prefixArgs];
    if (includeCookies) {
      const cookieFile = this.getYtDlpCookieFile();
      if (cookieFile) args.push('--cookies', cookieFile);
    }
    args.push(
      '--js-runtimes', this.getYtDlpJsRuntimeArgValue(),
      '--remote-components', 'ejs:github',
      '--paths', targetDir,
      '--no-simulate',
      '--ignore-config',
      '--no-download-archive',
      '--force-overwrites',
      ...mainArgs
    );
    return { bin, args };
  }

  async execYtDlpArgs(mainArgs, cacheDir, options = {}) {
    const execOpts = {
      timeout: 120000,
      maxBuffer: 10 * 1024 * 1024,
      encoding: 'utf8',
      ...options
    };
    const primary = this.buildYtDlpArgs(mainArgs, cacheDir, true);
    try {
      const { stdout } = await execFilePromise(primary.bin, primary.args, execOpts);
      return stdout;
    } catch (error) {
      const msg = String(error.message || '');
      if ((msg.includes('403') || msg.includes('Forbidden') || msg.includes('Sign in')) && primary.args.includes('--cookies')) {
        const retry = this.buildYtDlpArgs(mainArgs, cacheDir, false);
        const { stdout } = await execFilePromise(retry.bin, retry.args, execOpts);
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
      try { if (filePath !== mp3Path && !this.isFileLocked(filePath)) fs.unlinkSync(filePath); } catch (_) {}
      return mp3Path;
    }

    try {
      await execFilePromise('ffmpeg', ['-y', '-i', filePath, '-q:a', '2', mp3Path], { timeout: 30000 });
      if (fs.existsSync(mp3Path)) {
        try { if (filePath !== mp3Path && !this.isFileLocked(filePath)) fs.unlinkSync(filePath); } catch (_) {}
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
        if (Object.keys(this.searchCache).length >= MAX_SEARCH_CACHE_KEYS) {
          delete this.searchCache[Object.keys(this.searchCache)[0]];
        }
        this.searchCache[cacheKey] = { ts: Date.now(), results: parsed };
        return parsed;
      }
    } catch (e) {
      logger.warn(`Search page scrape failed: ${e.message}`);
    }

    // 2. Fallback CLI yt-dlp (an toàn qua execFile array args)
    try {
      const safeLimit = Math.max(1, Math.min(10, parseInt(limit, 10) || 5));
      const raw = await this.execYtDlpArgs([`ytsearch${safeLimit}:${query}`, '--dump-json', '-j'], undefined, { timeout: 10000 });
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
        const slice = results.slice(0, safeLimit);
        if (Object.keys(this.searchCache).length >= MAX_SEARCH_CACHE_KEYS) {
          delete this.searchCache[Object.keys(this.searchCache)[0]];
        }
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

    const videoIdMatch = String(url || '').match(/(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
    const videoId = videoIdMatch ? videoIdMatch[1] : `yt_${Date.now()}`;
    const uniqueBase = `${videoId}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const prefixLock = `prefix:${uniqueBase}.`;
    const mp3Path = path.resolve(targetDir, `${uniqueBase}.mp3`);

    this.activeStreams.add(prefixLock);
    try {
      const out = await this.execYtDlpArgs(
        ['-x', '--audio-format', 'mp3', '--audio-quality', '128K', '--print', 'title:%(title)s', '-o', `${uniqueBase}.%(ext)s`, '--', String(url)],
        targetDir
      );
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
    } finally {
      this.activeStreams.delete(prefixLock);
    }
  }

  /**
   * Kiểm tra trước thể lực mà chưa trừ ngay (tránh mất thể lực khi tìm kiếm/tải nhạc lỗi)
   */
  async checkUserEnergyAvailable(threadID, senderID, amount = 25) {
    let conn;
    try {
      conn = await getConnection();
      const state = await readAndSyncEnergy(conn, String(threadID), String(senderID));
      if (!state.ok) {
        return { ok: false, message: '❌ Bạn chưa có tài khoản trong nhóm này (dùng lệnh !tien để tạo).' };
      }
      if (state.energy < amount) {
        return { ok: false, message: `😵 Không đủ thể lực! Cần ${amount} thể lực (Hiện có: ${state.energy}/${state.maxEnergy}).` };
      }
      return { ok: true, state };
    } catch (e) {
      logger.error('Energy pre-check error in MusicService:', e);
      return { ok: false, message: '❌ Lỗi hệ thống thể lực.' };
    } finally {
      if (conn) conn.release();
    }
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
   * [CLN-02] Đăng ký theo dõi ReadStream để đảm bảo KHÔNG BAO GIỜ xóa tệp khi stream còn đang đọc/upload
   */
  createTrackedAudioStream(audioPath) {
    const resolvedPath = path.resolve(audioPath);
    this.activeStreams.add(resolvedPath);
    const stream = fs.createReadStream(resolvedPath);
    let streamClosed = false;
    let sendFinished = false;

    const releaseAndDelete = () => {
      this.activeStreams.delete(resolvedPath);
      const t = setTimeout(() => {
        if (!this.activeStreams.has(resolvedPath)) {
          fs.promises.unlink(resolvedPath).catch(() => {});
        }
      }, 5000);
      if (typeof t.unref === 'function') t.unref();
    };

    const onStreamDone = () => {
      if (streamClosed) return;
      streamClosed = true;
      if (sendFinished) releaseAndDelete();
    };

    stream.once('close', onStreamDone);
    stream.once('end', onStreamDone);
    stream.once('error', onStreamDone);

    const markSendCompleted = () => {
      sendFinished = true;
      if (streamClosed || stream.destroyed) {
        releaseAndDelete();
      } else {
        // Phòng trường hợp mockApi trong unit test không tiêu thụ stream: chờ tối đa 60s nếu không có byte nào đang đọc
        const fallbackTimer = setTimeout(() => {
          if (stream.bytesRead === 0 && !streamClosed) {
            try { stream.destroy(); } catch (_) {}
          }
          if (streamClosed || stream.destroyed) {
            releaseAndDelete();
          }
        }, 60000);
        if (typeof fallbackTimer.unref === 'function') fallbackTimer.unref();
      }
    };

    return { stream, markSendCompleted, resolvedPath };
  }

  /**
   * Xử lý trọn gói phát nhạc theo yêu cầu tự nhiên (phục vụ AI Tool play_music)
   */
  async playMusicNatural({ api, threadID, senderID, query, messageID }) {
    const sThreadID = String(threadID);
    const sSenderID = String(senderID);

    // Dọn nền các file rác >30 phút không còn được stream
    this.cleanupStaleFiles().catch(() => {});

    // 1. Kiểm tra trước thể lực (chưa trừ)
    const preCheck = await this.checkUserEnergyAvailable(sThreadID, sSenderID, 25);
    if (!preCheck.ok) {
      throw new Error(preCheck.message || 'Không đủ thể lực để nghe nhạc (cần 25 thể lực).');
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

    // 3. Tải file âm thanh và kiểm tra dung lượng trước khi trừ thể lực
    const downloaded = await this.downloadTrack(targetUrl);
    const audioPath = path.resolve(downloaded.audioPath);
    const finalTitle = downloaded.title || trackTitle;

    this.activeStreams.add(audioPath);
    try {
      const stats = fs.statSync(audioPath);
      const sizeMB = (stats.size / 1024 / 1024).toFixed(2);
      if (stats.size > 25 * 1024 * 1024) {
        this.activeStreams.delete(audioPath);
        try { fs.unlinkSync(audioPath); } catch (_) {}
        throw new Error(`File nhạc quá lớn (${sizeMB}MB), vượt quá giới hạn 25MB của Facebook.`);
      }

      // 4. Trừ thể lực chính thức khi file đã sẵn sàng gửi
      const energyResult = await this.consumeUserEnergy(sThreadID, sSenderID, 25);
      if (!energyResult.ok) {
        this.activeStreams.delete(audioPath);
        try { fs.unlinkSync(audioPath); } catch (_) {}
        throw new Error(energyResult.message || 'Không đủ thể lực để nghe nhạc (cần 25 thể lực).');
      }

      // 5. Gửi file qua Messenger attachment nếu api được cung cấp
      let sentAttachment = false;
      if (api && typeof api.sendMessage === 'function') {
        const energyText = `\n⚡ Thể lực: -25 (${energyResult.energy}/${energyResult.maxEnergy})`;
        const tracked = this.createTrackedAudioStream(audioPath);
        const msgObj = {
          body: `🎵 ${finalTitle}${energyText}`,
          attachment: tracked.stream
        };

        try {
          await new Promise((resolve, reject) => {
            let settled = false;
            const finish = (err, info) => {
              if (settled) return;
              settled = true;
              if (err) return reject(err);
              resolve(info);
            };
            try {
              const maybePromise = messageID
                ? api.sendMessage(msgObj, sThreadID, finish, messageID)
                : api.sendMessage(msgObj, sThreadID, finish);
              if (maybePromise && typeof maybePromise.then === 'function') {
                maybePromise.then((val) => finish(null, val)).catch(finish);
              }
            } catch (syncErr) {
              finish(syncErr);
            }
          });
          sentAttachment = true;
        } finally {
          tracked.markSendCompleted();
        }
      } else {
        this.activeStreams.delete(audioPath);
      }

      return {
        success: true,
        sentAttachment,
        title: finalTitle,
        audioPath,
        energy: energyResult
      };
    } catch (err) {
      this.activeStreams.delete(audioPath);
      throw err;
    }
  }
}

module.exports = new MusicService();
