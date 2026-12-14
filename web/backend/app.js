const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const { FRONTEND_DIST } = require('./config/paths');
const authRoutes = require('./routes/auth');
const gameRoutes = require('./routes/game');
const rewardsRoutes = require('./routes/rewards');
const robberyRoutes = require('./routes/robbery');
const fishingRoutes = require('./routes/fishing');
const db = require('./config/db');

const app = express();

function buildCorsDelegate() {
    const rawOrigins = String(process.env.CORS_ORIGINS || '').trim();
    const configuredOrigins = rawOrigins
        ? rawOrigins.split(',').map(s => s.trim()).filter(Boolean)
        : [];

    return (req, callback) => {
        const origin = req.headers.origin;
        const baseOpts = {
            methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
            allowedHeaders: ['Content-Type', 'Authorization', 'x-access-token']
        };

        // Cho phép request không có Origin (same-origin GET, CLI, healthcheck, automated tests)
        if (!origin) {
            return callback(null, { ...baseOpts, origin: true });
        }

        // Nếu admin đã cấu hình danh sách CORS_ORIGINS tường minh
        if (configuredOrigins.length > 0) {
            if (configuredOrigins.includes('*') || configuredOrigins.includes(origin)) {
                return callback(null, { ...baseOpts, origin: true });
            }
            return callback(null, { ...baseOpts, origin: false });
        }

        // Mặc định an toàn (SEC-02): Chỉ cho phép same-host (khớp Host header) hoặc môi trường phát triển localhost/127.0.0.1
        try {
            const parsed = new URL(origin);
            const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
            const isSameHost = Boolean(reqHost && parsed.host === reqHost);
            const isLoopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
            if (isSameHost || isLoopback) {
                return callback(null, { ...baseOpts, origin: true });
            }
        } catch (_) {}

        return callback(null, { ...baseOpts, origin: false });
    };
}

// Middlewares
app.use(cors(buildCorsDelegate()));

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Health check endpoint
app.get('/api/health', async (req, res) => {
    const dbStatus = await db.healthCheck();
    return res.json({
        success: true,
        status: 'online',
        service: 'DarkWin Web Game Backend',
        timestamp: new Date().toISOString(),
        database: dbStatus
    });
});

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/game', gameRoutes);
app.use('/api/rewards', rewardsRoutes);
app.use('/api/robbery', robberyRoutes);
app.use('/api/fishing', fishingRoutes);

// Phục vụ frontend static build nếu đã build dist
if (fs.existsSync(FRONTEND_DIST)) {
    app.use(express.static(FRONTEND_DIST, {
        setHeaders: (res, filePath) => {
            if (filePath.endsWith('index.html')) {
                res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            }
        }
    }));
    app.get('*', (req, res) => {
        if (!req.path.startsWith('/api')) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.sendFile(path.join(FRONTEND_DIST, 'index.html'));
        }
    });
}

// 404 handler cho các API không tồn tại
app.use('/api/*', (req, res) => {
    res.status(404).json({
        success: false,
        message: `Endpoint API ${req.method} ${req.originalUrl} không tồn tại.`
    });
});

// Global Error Handler
app.use((err, req, res, next) => {
    console.error('❌ [Global Error Handler]:', err);
    res.status(500).json({
        success: false,
        message: 'Lỗi máy chủ nội bộ.',
        error: process.env.NODE_ENV === 'development' ? err.message : undefined
    });
});

module.exports = app;
