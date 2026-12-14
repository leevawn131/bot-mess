class MemoryCache {
    constructor(maxSize = 1000) {
        this.cache = new Map();
        const resolvedMax = typeof maxSize === 'object' && maxSize !== null ? maxSize.maxSize : maxSize;
        this.maxSize = Number.isFinite(resolvedMax) && resolvedMax > 0 ? resolvedMax : 1000;
    }

    set(key, value, ttlSeconds = 300) {
        const now = Date.now();
        const expiresAt = now + (ttlSeconds * 1000);
        if (this.cache.has(key)) {
            this.cache.delete(key);
        } else if (this.cache.size >= this.maxSize) {
            for (const [k, v] of this.cache.entries()) {
                if (now > v.expiresAt) this.cache.delete(k);
            }
            if (this.cache.size >= this.maxSize) {
                const oldestKey = this.cache.keys().next().value;
                if (oldestKey !== undefined) this.cache.delete(oldestKey);
            }
        }
        this.cache.set(key, { value, expiresAt });
    }

    get(key) {
        const item = this.cache.get(key);
        if (!item) return null;
        if (Date.now() > item.expiresAt) {
            this.cache.delete(key);
            return null;
        }
        return item.value;
    }

    delete(key) {
        this.cache.delete(key);
    }

    clear() {
        this.cache.clear();
    }
}

module.exports = new MemoryCache();
