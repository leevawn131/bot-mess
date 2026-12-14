/**
 * Lightweight API Client for DarkWin Messenger Bot Web Game
 */

const API_BASE = '';

/**
 * Perform Fetch Request with standardized JSON response and error handling
 */
async function request(endpoint, options = {}) {
    const url = `${API_BASE}${endpoint}`;
    const headers = {
        'Content-Type': 'application/json',
        ...(options.headers || {})
    };

    if (options.token) {
        headers['Authorization'] = `Bearer ${options.token}`;
    }

    try {
        const response = await fetch(url, {
            ...options,
            headers
        });

        const data = await response.json().catch(() => ({
            success: false,
            message: `Lỗi máy chủ (${response.status})`
        }));

        if (!response.ok) {
            const error = new Error(data.message || `Yêu cầu thất bại với mã lỗi ${response.status}`);
            error.status = response.status;
            error.data = data;
            throw error;
        }

        return data;
    } catch (err) {
        if (err.name === 'TypeError' && err.message.includes('fetch')) {
            throw new Error('Không thể kết nối đến máy chủ Backend. Vui lòng kiểm tra kết nối mạng!');
        }
        throw err;
    }
}

export const api = {
    /**
     * POST /api/auth/login
     */
    login: (uid, password) => {
        return request('/api/auth/login', {
            method: 'POST',
            body: JSON.stringify({ uid, password })
        });
    },

    /**
     * GET /api/auth/servers
     */
    getServers: (token) => {
        return request('/api/auth/servers', {
            method: 'GET',
            token
        });
    },

    /**
     * POST /api/auth/select-server
     */
    selectServer: (thread_id, token) => {
        return request('/api/auth/select-server', {
            method: 'POST',
            token,
            body: JSON.stringify({ thread_id })
        });
    },

    /**
     * GET /api/auth/me
     */
    getMe: (token) => {
        return request('/api/auth/me', {
            method: 'GET',
            token
        });
    },

    /**
     * GET /api/health
     */
    getHealth: () => {
        return request('/api/health', {
            method: 'GET'
        });
    },

    /**
     * GET /api/game/profile
     */
    getGameProfile: (token) => {
        return request('/api/game/profile', {
            method: 'GET',
            token
        });
    },

    /**
     * POST /api/game/taixiu/bet
     */
    betTaiXiu: (choice, amount, token) => {
        return request('/api/game/taixiu/bet', {
            method: 'POST',
            token,
            body: JSON.stringify({ choice, amount })
        });
    },

    /**
     * GET /api/game/taixiu/history
     */
    getTaiXiuHistory: (token) => {
        return request('/api/game/taixiu/history', {
            method: 'GET',
            token
        });
    },

    /**
     * POST /api/game/baucua/bet
     */
    betBauCua: (bets, token) => {
        return request('/api/game/baucua/bet', {
            method: 'POST',
            token,
            body: JSON.stringify({ bets })
        });
    },

    /**
     * POST /api/game/chat/send
     */
    sendChatMessage: (message, token, game = 'taixiu') => {
        return request('/api/game/chat/send', {
            method: 'POST',
            token,
            body: JSON.stringify({ message, game })
        });
    },

    /**
     * GET /api/game/chat/history
     */
    getChatHistory: (token, game = 'taixiu') => {
        return request(`/api/game/chat/history?game=${encodeURIComponent(game)}`, {
            method: 'GET',
            token
        });
    },

    /**
     * GET /api/rewards/overview
     */
    getRewardsOverview: (token) => {
        return request('/api/rewards/overview', {
            method: 'GET',
            token
        });
    },

    /**
     * POST /api/rewards/checkin
     */
    claimDailyCheckin: (token) => {
        return request('/api/rewards/checkin', {
            method: 'POST',
            token
        });
    },

    /**
     * GET /api/rewards/work/status
     */
    getWorkStatus: (token) => {
        return request('/api/rewards/work/status', {
            method: 'GET',
            token
        });
    },

    /**
     * POST /api/rewards/work
     */
    doWork: (token) => {
        return request('/api/rewards/work', {
            method: 'POST',
            token
        });
    },

    /**
     * GET /api/robbery/status
     */
    getRobberyStatus: (token) => {
        return request('/api/robbery/status', {
            method: 'GET',
            token
        });
    },

    /**
     * POST /api/robbery/bank
     */
    robBank: (token) => {
        return request('/api/robbery/bank', {
            method: 'POST',
            token
        });
    },

    /**
     * POST /api/robbery/pvp
     */
    robPvp: (targetPsid, token) => {
        return request('/api/robbery/pvp', {
            method: 'POST',
            token,
            body: JSON.stringify({ targetPsid })
        });
    },

    /**
     * GET /api/fishing/status
     */
    getFishingStatus: (token) => {
        return request('/api/fishing/status', {
            method: 'GET',
            token
        });
    },

    /**
     * POST /api/fishing/cast
     */
    castFishing: (token) => {
        return request('/api/fishing/cast', {
            method: 'POST',
            token
        });
    },

    /**
     * GET /api/fishing/basket
     */
    getFishingBasket: (token) => {
        return request('/api/fishing/basket', {
            method: 'GET',
            token
        });
    },

    /**
     * POST /api/fishing/sell-all
     */
    sellAllFish: (token) => {
        return request('/api/fishing/sell-all', {
            method: 'POST',
            token
        });
    },

    /**
     * POST /api/fishing/buy-gear
     */
    buyFishingGear: (itemKey, token) => {
        return request('/api/fishing/buy-gear', {
            method: 'POST',
            token,
            body: JSON.stringify({ itemKey })
        });
    },

    /**
     * POST /api/fishing/brag
     */
    bragFish: (fishData, token) => {
        return request('/api/fishing/brag', {
            method: 'POST',
            token,
            body: JSON.stringify(fishData)
        });
    },

    /**
     * POST /api/fishing/taunt
     */
    tauntFishing: (data, token) => {
        return request('/api/fishing/taunt', {
            method: 'POST',
            token,
            body: JSON.stringify(data)
        });
    }
};
