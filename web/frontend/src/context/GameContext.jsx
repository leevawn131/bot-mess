import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { api } from '../api/client';
import { useAuth } from './AuthContext';

const GameContext = createContext(null);

export function GameProvider({ children }) {
    const { gameToken, switchServer } = useAuth();
    const [profile, setProfile] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);

    /**
     * Tải lại toàn bộ thông tin nhân vật và số dư
     */
    const refreshProfile = useCallback(async () => {
        const token = gameToken || localStorage.getItem('darkwin_game_session_token');
        if (!token) return;

        setLoading(true);
        setError(null);

        try {
            const res = await api.getGameProfile(token);
            if (res.success && res.profile) {
                setProfile(res.profile);
            }
        } catch (err) {
            console.error('❌ [GameContext] Lỗi tải profile:', err);
            setError(err.message);
        } finally {
            setLoading(false);
        }
    }, [gameToken]);

    // Tự động tải thông tin khi có gameToken
    useEffect(() => {
        if (gameToken || localStorage.getItem('darkwin_game_session_token')) {
            refreshProfile();
        }
    }, [gameToken, refreshProfile]);

    /**
     * Cập nhật số dư tức thì trong state sau mỗi ván cược
     */
    const updateBalance = useCallback((newBalance) => {
        setProfile(prev => {
            if (!prev) return prev;
            return {
                ...prev,
                credits: Number(newBalance)
            };
        });
    }, []);

    /**
     * Cập nhật thể lực tức thì sau câu cá, làm việc, cướp bóc
     */
    const updateEnergy = useCallback((newEnergy, newMaxEnergy) => {
        setProfile(prev => {
            if (!prev) return prev;
            return {
                ...prev,
                energy: newEnergy !== undefined ? Number(newEnergy) : prev.energy,
                max_energy: newMaxEnergy !== undefined ? Number(newMaxEnergy) : prev.max_energy
            };
        });
    }, []);

    const value = {
        profile,
        loading,
        error,
        refreshProfile,
        updateBalance,
        updateEnergy,
        switchServer
    };

    return (
        <GameContext.Provider value={value}>
            {children}
        </GameContext.Provider>
    );
}

export function useGame() {
    const context = useContext(GameContext);
    if (!context) {
        throw new Error('useGame must be used within a GameProvider');
    }
    return context;
}
