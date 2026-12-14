const fs = require('fs');
const path = require('path');

const LOG_DIR = path.resolve(__dirname, '../../logs');
if (!fs.existsSync(LOG_DIR)) {
    fs.mkdirSync(LOG_DIR, { recursive: true });
}

const ENGINE_LOG_FILE = path.join(LOG_DIR, 'ai_social_engine.log');
const MAX_LOG_BYTES = 10 * 1024 * 1024; // 10MB rotation cap

class Logger {
    constructor() {
        this._writeCount = 0;
        this._writeChain = Promise.resolve();
    }

    log(level, message, data = {}) {
        const timestamp = new Date().toISOString();
        let sanitizeData = {};
        if (data instanceof Error) {
            sanitizeData = { message: data.message, stack: data.stack };
        } else if (data && typeof data === 'object') {
            sanitizeData = { ...data };
            if (data.error instanceof Error) {
                sanitizeData.error = data.error.message;
            }
        } else if (data !== undefined && data !== null) {
            sanitizeData = { value: data };
        }
        // Mask confidential fields if present
        delete sanitizeData.prompt;
        delete sanitizeData.secret;
        delete sanitizeData.secrets;
        delete sanitizeData.diary;
        delete sanitizeData.password;
        delete sanitizeData.token;
        delete sanitizeData.apiKey;
        delete sanitizeData.cookie;
        delete sanitizeData.appState;

        const line = `[${timestamp}] [${level.toUpperCase()}] ${message} ${Object.keys(sanitizeData).length ? JSON.stringify(sanitizeData) : ''}\n`;
        process.stdout.write(line);

        this._writeCount += 1;
        const shouldCheckRotate = (this._writeCount % 500 === 0);
        this._writeChain = this._writeChain.then(async () => {
            if (shouldCheckRotate) {
                try {
                    const st = await fs.promises.stat(ENGINE_LOG_FILE);
                    if (st.size > MAX_LOG_BYTES) {
                        await fs.promises.rename(ENGINE_LOG_FILE, `${ENGINE_LOG_FILE}.1`).catch(() => {});
                    }
                } catch (_) {}
            }
            await fs.promises.appendFile(ENGINE_LOG_FILE, line, 'utf8');
        }).catch(() => {});
    }

    info(msg, data) {
        this.log('info', msg, data);
    }

    warn(msg, data) {
        this.log('warn', msg, data);
    }

    error(msg, data) {
        this.log('error', msg, data);
    }

    logAIPerformance({ provider, character, memoryCount, promptTokens, completionTokens, latencyMs, cost }) {
        this.info('AI Response Stats', {
            provider,
            character,
            memoryCount,
            promptTokens,
            completionTokens,
            latencyMs,
            cost: cost || 0
        });
    }
}

module.exports = new Logger();
