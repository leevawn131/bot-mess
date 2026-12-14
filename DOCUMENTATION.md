# 📖 Tài Liệu Kỹ Thuật Hệ Thống Messenger Bot & Web Game (DarkWin Architecture)

Tài liệu này cung cấp chi tiết kỹ thuật chuyên sâu về kiến trúc Master-Worker đa cụm (Multi-Cluster), cơ sở dữ liệu SQLite3 WAL, hệ thống AI Agent Engine (`src/agent/`), phân hệ Web Game (`web/`), hệ thống tính cấp độ (Level/EXP), cơ chế Hot-Reloading, phân quyền và hướng dẫn phát triển module cho dự án **Messenger Bot**.

---

## 📑 Mục Lục

1. [Kiến Trúc Tổng Thể & Luồng Xử Lý Sự Kiện](#1-kiến-trúc-tổng-thể--luồng-xử-lý-sự-kiện)
2. [Cấu Trúc Thư Mục & Phân Hệ](#2-cấu-trúc-thư-mục--phân-hệ)
3. [Cơ Sở Dữ Liệu SQLite & Quản Trị Dữ Liệu (/runtime)](#3-cơ-sở-dữ-liệu-sqlite--quản-trị-dữ-liệu-runtime)
4. [Hệ Thống AI Agent Engine (src/agent/)](#4-hệ-thống-ai-agent-engine-srcagent)
5. [Hệ Thống Tính Cấp Độ & Danh Hiệu (LevelSystem)](#5-hệ-thống-tính-cấp-độ--danh-hiệu-levelsystem)
6. [Hệ Thống Phân Quyền & Quản Lý Nhóm](#6-hệ-thống-phân-quyền--quản-lý-nhóm)
7. [Lập Lịch Tự Động (Autosend & Mode Scheduler)](#7-lập-lịch-tự-động-autosend--mode-scheduler)
8. [Tự Động Hóa Trích Xuất Cookie (export-appstate.js)](#8-tự-động-hóa-trích-xuất-cookie-export-appstatejs)
9. [Hướng Dẫn Phát Triển Command & Event Mới](#9-hướng-dẫn-phát-triển-command--event-mới)

---

## 1. Kiến Trúc Tổng Thể & Luồng Xử Lý Sự Kiện

Hệ thống vận hành theo mô hình **Master-Worker Multi-Cluster** bất đồng bộ dựa trên `child_process.fork` và WebSocket/MQTT của Facebook Chat API (`includes/f`), tách biệt hoàn toàn với tiến trình Express Web API (`web/backend/server.js`):

```mermaid
flowchart TD
    M["index.js (Master Manager)"] -->|fork CLUSTER_ID| W["index.js (Worker Process)"]
    FG["Facebook Gateway"] -->|MQTT/WebSocket| FCA["includes/f (Read-Only FCA)"]
    FCA -->|listenMqtt Stream| W

    W -->|Command Prefix| CMD["modules/commands/*"]
    W -->|Reply / Reaction Context| CTX["handleReply / handleReaction"]
    W -->|Group & Message Events| EVT["modules/events/*"]
    W -->|RAM Debounce Stats & EXP| STATS["messageStats.js + LevelSystem.js"]
    W -->|Natural Chat / Mention| AI["src/agent/AIGateway.js -> AgentEngine.js"]

    WEB["web/backend/server.js"] <-->|SQLite3 WAL| DB[("runtime/bot.db")]
    W <-->|SQLite3 WAL| DB
    AI <-->|SQLite3 WAL| SDB[("runtime/social_engine.sqlite")]
```

### Các thành phần cốt lõi:
1. **`index.js` (Master Process)**: Quản lý vòng đời các cụm tài khoản (`clusters`), theo dõi heartbeat, tự động xoay vòng profile dự phòng (`src/managers/accountProfilesManager.js`) và điều phối `export-appstate.js` qua cơ chế khóa `extractor.lock`.
2. **`index.js` (Worker Process)**: Nạp cấu hình (`config.json`, `.env`), khởi tạo kết nối SQLite3 WAL, nạp toàn bộ `modules/commands/*` và `modules/events/*`, khởi chạy `api.listenMqtt()`, xử lý trực tiếp `handleCommand`, `handleReply`, `handleReaction` (có TTL dọn rác RAM) và flush thống kê tin nhắn định kỳ từ RAM xuống `message_stats.json`.
3. **`web/backend/` & `web/frontend/`**: Hệ thống Web Game & Dashboard Mobile-First (Express + SQLite3 WAL + SSE Multiplayer cho Tài Xỉu, Bầu Cua, Hồ Câu Cá) chia sẻ trực tiếp `runtime/bot.db` theo khóa kép `(psid, thread_id)`.

---

## 2. Cấu Trúc Thư Mục & Phân Hệ

```text
├── index.js                     # Master/Worker entrypoint của Messenger Bot
├── export-appstate.js           # Trình trích xuất/làm mới cookie qua Chrome/Brave CDP & IMAP OTP
├── config.json                  # Cấu hình bot (prefix, adminIDs, AI, fca...)
├── FastConfigFca.json           # Cấu hình kết nối FCA
├── .env.example                 # File mẫu biến môi trường
│
├── runtime/                     # THƯ MỤC DỮ LIỆU RUNTIME (Được .gitignore bảo vệ)
│   ├── bot.db                   # CSDL SQLite3 chính (kinh tế, nhóm, thuê bot, web game)
│   ├── social_engine.sqlite     # CSDL SQLite3 cho AI Agent & Social Memory
│   ├── appstate.json            # Phiên đăng nhập mặc định
│   └── appstates/               # Kho appstate tách biệt theo từng profile/cluster
│
├── includes/
│   └── f/                       # Thư viện FCA (Facebook Chat API) - TUYỆT ĐỐI READ-ONLY
│
├── modules/                     # CÁC MODULE LỆNH, SỰ KIỆN VÀ TIỆN ÍCH BOT
│   ├── commands/                # Lệnh người dùng (adminbot, economy, group, minigame, qtv, tools)
│   ├── events/                  # Sự kiện tự động (aiAutoReply, anti, antithuhoi, autotiktok, join, leave...)
│   └── utils/                   # Tiện ích lõi (database, energySystem, LevelSystem, messageStats...)
│
├── src/                         # HỆ THỐNG AI AGENT ENGINE & QUẢN LÝ CLUSTER
│   ├── agent/                   # AIGateway, AgentEngine, ContextBuilder, ToolRegistry, PolicyEngine, Personas
│   ├── ai/                      # Tích hợp tạo ảnh ComfyUI
│   ├── database/                # SQLite connection & schema.sql cho social_engine.sqlite
│   ├── managers/                # clusterManager & accountProfilesManager
│   ├── providers/               # AI Providers (Groq, Gemini, OpenAI, Ollama)
│   ├── repositories/            # Truy vấn hội thoại, trí nhớ dài hạn, quan hệ
│   └── services/                # MusicService, EconomyTransferService, MemoryService...
│
├── web/                         # PHÂN HỆ WEB GAME & DASHBOARD (MOBILE-FIRST)
│   ├── backend/                 # Express API, JWT Session theo (psid, thread_id), SSE Rooms
│   └── frontend/                # Vite + React + Tailwind Cyberpunk Glassmorphism UI
│
├── cache/                       # Thư mục cache media tạm thời
├── logs/                        # Nhật ký hoạt động (xoay vòng tự động)
└── scripts/                     # Kịch bản bảo trì & quản trị cụm
```

---

## 3. Cơ Sở Dữ Liệu SQLite & Quản Trị Dữ Liệu (`/runtime`)

Hệ thống sử dụng **SQLite3** với chế độ **WAL (`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;`)** để đảm bảo đồng thời đọc/ghi giữa các Worker Bot và Web Backend.

### 3.1. Kết nối qua `modules/utils/database.js` & `web/backend/config/db.js`
- Luôn neo đường dẫn tuyệt đối qua `path.resolve(__dirname, ...)` (nghiêm cấm dùng `process.cwd()`).
- Kinh tế được cô lập chặt chẽ theo từng nhóm chat với khóa chính kép **`(psid, thread_id)`**.

### 3.2. Cấu trúc bảng thực tế trong `runtime/bot.db`
- **`messenger_users`**: Quản lý ví tiền mặt (`credits`), ngân hàng (`bank_balance`, `loan_principal`), thể lực (`energy`), lượt chơi (`games_played`), cấp độ (`level`, `exp`), trạng thái tù (`jail_until`), VIP (`vip_until`) và mật khẩu Web (`web_password`) theo `(psid, thread_id)`.
- **`groups`**: Thông tin nhóm chat (`thread_id`, `name`, `prefix`, `settings`).
- **`rented_groups`**: Quản lý thời hạn thuê bot của các nhóm (`thread_id`, `renter_id`, `start_date`, `end_date`).
- **`account_joined_groups`**: Ánh xạ nhóm chat với từng tài khoản/cluster bot đang tham gia.
- **`user_inventory` & `active_effects`**: Túi đồ vật phẩm và các bùa/hiệu ứng đang kích hoạt của người chơi.
- **`fishing_accounts` & `fishing_logs`**: Dữ liệu cần câu, mồi, kho cá và lịch sử câu cá cho cả Bot & Web.
- **`bank_pool`, `transfer_limits`, `quest_user_daily`**: Quỹ ngân hàng, hạn mức chuyển tiền ngày và tiến độ nhiệm vụ hàng ngày.
- **`bet_sessions` & `bet_players`**: Phiên cược và danh sách người đặt cược.

---

## 4. Hệ Thống AI Agent Engine (`src/agent/`)

Luồng hội thoại AI tự nhiên (phong cách Meta AI / nhân vật Laya) được tách biệt hoàn toàn khỏi bộ xử lý lệnh `!command`:

```mermaid
flowchart LR
    Evt["events/aiAutoReply.js"] --> GW["AIGateway.js"]
    GW --> Pacer["MessagePacer.js"]
    Pacer --> Eng["AgentEngine.js"]
    Eng --> Ctx["ContextBuilder + LayaPersona"]
    Eng --> Router["ProviderRouter (Groq/Gemini/OpenAI/Ollama)"]
    Eng --> Policy["PolicyEngine + ToolRegistry"]
    Policy --> Confirm["ConfirmationManager (2-Step Auth)"]
```

- **`AIGateway` & `MessagePacer`**: Kiểm soát hạn mức (`AIRateLimiter`), gộp tin nhắn liên tiếp (debounce), khử trùng lặp (`IdempotencyRepository`) và mô phỏng tốc độ gõ tự nhiên.
- **`ContextBuilder` & `LayaPersona`**: Xây dựng ngữ cảnh gọn nhẹ tiết kiệm token từ lịch sử hội thoại nhóm/cá nhân và trí nhớ dài hạn (`social_engine.sqlite`).
- **`ToolRegistry` & `PolicyEngine`**: Cho phép AI tra cứu số dư, thông tin nhóm, phát nhạc (`MusicService` an toàn qua `execFile`) và thực hiện hành động nhạy cảm như chuyển tiền (`EconomyTransferService`) bắt buộc qua xác nhận 2 bước (`ConfirmationManager`).

---

## 5. Hệ Thống Tính Cấp Độ & Danh Hiệu (`LevelSystem`)

Module [LevelSystem.js](file:///home/leevawn/bot-loz/bot-mess/modules/utils/LevelSystem.js) tự động tính điểm kinh nghiệm cho người dùng qua từng tin nhắn:

- **EXP mỗi tin nhắn**: `10 - 25 EXP` (Áp dụng cooldown 15 giây chống spam).
- **Công thức thăng cấp**:
  $$\text{EXP Cần Thiết} = \lfloor 50 \times \text{Level}^{1.5} \rfloor$$
- **Cơ chế danh hiệu**: Cung cấp danh hiệu tự động từ *Tập Sự* (Cấp 1) đến *Bất Diệt* (Cấp 500+).
- **Bật/Tắt Thông Báo**: Quản trị viên nhóm có thể bật hoặc tắt thông báo thăng cấp bằng lệnh `!rankup on/off` (lưu tại `modules/utils/levelSettings.js`).

---

## 6. Hệ Thống Phân Quyền & Quản Lý Nhóm

Kiểm tra phân quyền tập trung tại [checkPermission.js](file:///home/leevawn/bot-loz/bot-mess/modules/utils/checkPermission.js):

| Quyền | Giá Trị | Đối Tượng Áp Dụng | Mô Tả |
| :--- | :---: | :--- | :--- |
| `user` | `0` | Tất cả thành viên | Dùng được các lệnh kinh tế, minigame, tiện ích, tương tác |
| `admingr` | `1` | Quản trị viên nhóm (QTV) | Dùng các lệnh quản trị nhóm, chống phá, cảnh báo, kick, đổi prefix |
| `adminbot` | `2` | UID trong `ADMIN_IDS` | Toàn quyền kiểm soát hệ thống, duyệt nhóm, cấp hạn thuê, quản lý cluster |

---

## 7. Lập Lịch Tự Động (Autosend & Mode Scheduler)

1. **Autosend Scheduler (`modules/utils/autosendScheduler.js`)**:
   - Quét định kỳ mỗi 30 giây để kiểm tra các mốc giờ gửi tin nhắn tự động được cấu hình theo nhóm.
   - Hỗ trợ **Hot-Reloading**: Khi reload module, tiến trình `setInterval` cũ trong RAM tự động được hủy trước khi tạo mới, chống rò rỉ bộ nhớ.
2. **Mode Scheduler (`modules/utils/modeScheduler.js`)**:
   - Tự động chuyển đổi `mode` hoạt động của nhóm theo khung giờ cài đặt trước trong `mode_schedule.json`.

---

## 8. Tự Động Hóa Trích Xuất Cookie (`export-appstate.js`)

Khi phiên đăng nhập Facebook hết hạn, hệ thống hỗ trợ làm mới `appstate` an toàn qua cơ chế khóa tiến trình `extractor.lock`:
- **Chrome / Brave CDP**: Kết nối qua Remote Debugging Port (`--remote-debugging-port=9222`) tới trình duyệt sẵn có trên máy chủ (tuyệt đối không tự spawn thêm instance trình duyệt mới gây tràn RAM).
- **IMAP 2FA/OTP Fallback**: Tự động xác thực TLS chuẩn tới Gmail IMAP để đọc mã xác minh khi Facebook yêu cầu đăng nhập lại (mã nhạy cảm được che trong nhật ký).

---

## 9. Hướng Dẫn Phát Triển Command & Event Mới

### 9.1. Cấu trúc chuẩn của một Command (`modules/commands/...`)

```javascript
module.exports = {
  name: "example",                 // Tên lệnh chính (viết thường)
  category: "tools",               // Phân nhóm lệnh (adminbot, economy, group, minigame, qtv, tools)
  description: "Mô tả ngắn gọn về chức năng của lệnh",
  usage: "\n!example [tham số] → Hướng dẫn sử dụng chi tiết",
  permission: 0,                   // 0: User, 1: QTV, 2: Admin Bot

  execute: async ({ api, event, args, config }) => {
    const { threadID, messageID } = event;
    const prefix = config?.prefix || process.env.BOT_PREFIX || "!";

    return api.sendMessage(`Chào bạn! Lệnh example đã chạy thành công (${prefix}example).`, threadID, messageID);
  },

  handleReply: async ({ api, event, handleReply }) => {
    // Xử lý dữ liệu phản hồi
  },

  handleReaction: async ({ api, event, handleReaction }) => {
    // Xử lý dữ liệu reaction
  }
};
```

### 9.2. Cấu trúc chuẩn của một Event (`modules/events/...`)

```javascript
module.exports = {
  name: "exampleEvent",
  description: "Mô tả chức năng của sự kiện lắng nghe ngầm",

  execute: async ({ api, event, config }) => {
    if (event.logMessageType === "log:subscribe") {
      // Xử lý thành viên mới tham gia nhóm
    }
  }
};
```

Sau khi tạo xong file, bạn có thể nạp nóng ngay lập tức bằng lệnh:
```text
!cmd load <đường_dẫn_file>
```

---

*Tài liệu kỹ thuật được cập nhật chính thức cho kiến trúc DarkWin Messenger Bot & Web Game.*
