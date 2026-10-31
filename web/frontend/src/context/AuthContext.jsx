import React, { createContext, useContext, useState, useEffect } from 'react';
import { api } from '../api/client';

const AuthContext = createContext(null);

const STORAGE_GAME_TOKEN = 'darkwin_game_session_token';
const STORAGE_TEMP_TOKEN = 'darkwin_temp_session_token';
const STORAGE_USER_PSID = 'darkwin_user_psid';
const STORAGE_CURRENT_VIEW = 'darkwin_current_view';

export function AuthProvider({ children }) {
    const [view, setViewInternal] = useState('LOGIN'); // 'LOGIN' | 'SERVER_SELECT' | 'GAME_DASHBOARD'
    const [user, setUser] = useState(null);
    const [tempToken, setTempToken] = useState(null);
    const [gameToken, setGameToken] = useState(null);
    const [currentServer, setCurrentServer] = useState(null);
    const [servers, setServers] = useState([]);
    
    const [isLoading, setIsLoading] = useState(false);
    const [isInitializing, setIsInitializing] = useState(true);
    const [error, setError] = useState(null);

    // Cập nhật View và lưu vào localStorage để không bị mất màn hình khi F5
    const setView = (newView) => {
        setViewInternal(newView);
        if (newView) {
            localStorage.setItem(STORAGE_CURRENT_VIEW, newView);
        }
    };

    // Tự động phục hồi phiên đăng nhập khi F5 / mở lại trang
    useEffect(() => {
        async function initAuth() {
            const savedGameToken = localStorage.getItem(STORAGE_GAME_TOKEN);
            const savedTempToken = localStorage.getItem(STORAGE_TEMP_TOKEN);
            const savedView = localStorage.getItem(STORAGE_CURRENT_VIEW);

            // 1. Ưu tiên phục hồi Game Session Token (Đã chọn server)
            if (savedGameToken) {
                try {
                    const res = await api.getMe(savedGameToken);
                    if (res.success && res.type === 'game_session' && res.user) {
                        setGameToken(savedGameToken);
                        if (savedTempToken) setTempToken(savedTempToken);
                        setUser({
                            psid: res.user.psid,
                            name: res.user.name
                        });
                        setCurrentServer({
                            thread_id: res.user.thread_id,
                            server_name: res.user.server_name,
                            credits: res.user.credits,
                            level: res.user.level,
                            energy: res.user.energy,
                            vip_until: res.user.vip_until
                        });

                        // Nếu trước khi F5 người dùng đang ở màn hình chọn server, giữ nguyên SERVER_SELECT
                        if (savedView === 'SERVER_SELECT') {
                            setViewInternal('SERVER_SELECT');
                        } else {
                            setViewInternal('GAME_DASHBOARD');
                        }
                        setIsInitializing(false);
                        return;
                    }
                } catch (err) {
                    console.warn('⚠️ Game Session Token không hợp lệ hoặc hết hạn:', err.message);
                    localStorage.removeItem(STORAGE_GAME_TOKEN);
                }
            }

            // 2. Phục hồi Temp Token (Đã đăng nhập nhưng chưa chọn server hoặc đang ở danh sách server)
            if (savedTempToken) {
                try {
                    const res = await api.getMe(savedTempToken);
                    if (res.success && res.user) {
                        setTempToken(savedTempToken);
                        setUser({
                            psid: res.user.psid,
                            name: res.user.name || 'Chiến Binh'
                        });
                        setViewInternal('SERVER_SELECT');
                        setIsInitializing(false);
                        return;
                    }
                } catch (err) {
                    console.warn('⚠️ Temp Token không hợp lệ hoặc hết hạn:', err.message);
                    localStorage.removeItem(STORAGE_TEMP_TOKEN);
                }
            }

            // 3. Không có token hợp lệ -> Về màn hình Login
            setViewInternal('LOGIN');
            setIsInitializing(false);
        }

        initAuth();
    }, []);

    /**
     * Xử lý Đăng Nhập bằng UID và Mật khẩu
     */
    const login = async (uid, password) => {
        setIsLoading(true);
        setError(null);

        try {
            const res = await api.login(uid, password);
            if (res.success && res.token) {
                setTempToken(res.token);
                setUser(res.user);
                localStorage.setItem(STORAGE_TEMP_TOKEN, res.token);
                localStorage.setItem(STORAGE_USER_PSID, res.user.psid);
                setView('SERVER_SELECT');
                return { success: true };
            } else {
                throw new Error(res.message || 'Đăng nhập thất bại.');
            }
        } catch (err) {
            const msg = err.message || 'Đăng nhập không thành công. Vui lòng thử lại!';
            setError(msg);
            return { success: false, message: msg };
        } finally {
            setIsLoading(false);
        }
    };

    /**
     * Tải danh sách Server (Nhóm Chat) của User
     */
    const fetchServers = async () => {
        const activeToken = tempToken || gameToken || localStorage.getItem(STORAGE_TEMP_TOKEN) || localStorage.getItem(STORAGE_GAME_TOKEN);
        if (!activeToken) return [];

        setIsLoading(true);
        setError(null);

        try {
            const res = await api.getServers(activeToken);
            if (res.success && Array.isArray(res.servers)) {
                setServers(res.servers);
                return res.servers;
            }
            return [];
        } catch (err) {
            setError(err.message);
            return [];
        } finally {
            setIsLoading(false);
        }
    };

    /**
     * Chọn Máy Chủ và lấy Game Session JWT chính thức
     */
    const selectServer = async (thread_id) => {
        const activeToken = tempToken || gameToken || localStorage.getItem(STORAGE_TEMP_TOKEN) || localStorage.getItem(STORAGE_GAME_TOKEN);
        if (!activeToken) return { success: false, message: 'Chưa có phiên làm việc.' };

        setIsLoading(true);
        setError(null);

        try {
            const res = await api.selectServer(thread_id, activeToken);
            if (res.success && res.token && res.session) {
                setGameToken(res.token);
                localStorage.setItem(STORAGE_GAME_TOKEN, res.token);
                
                setCurrentServer(res.session);
                setUser(prev => ({
                    ...prev,
                    psid: res.session.psid,
                    name: res.session.user_name
                }));
                setView('GAME_DASHBOARD');
                return { success: true };
            } else {
                throw new Error(res.message || 'Không thể kết nối vào máy chủ.');
            }
        } catch (err) {
            const msg = err.message || 'Lỗi khi kết nối vào máy chủ.';
            setError(msg);
            return { success: false, message: msg };
        } finally {
            setIsLoading(false);
        }
    };

    /**
     * Chuyển đổi sang màn hình chọn Server khác
     */
    const switchServer = () => {
        setError(null);
        setView('SERVER_SELECT');
    };

    /**
     * Làm mới số dư và dữ liệu nhân vật
     */
    const refreshSession = async () => {
        const activeGameToken = gameToken || localStorage.getItem(STORAGE_GAME_TOKEN);
        if (!activeGameToken) return;
        try {
            const res = await api.getMe(activeGameToken);
            if (res.success && res.user) {
                setCurrentServer(prev => ({
                    ...prev,
                    credits: res.user.credits,
                    level: res.user.level,
                    energy: res.user.energy,
                    vip_until: res.user.vip_until
                }));
            }
        } catch (err) {
            console.error('Lỗi làm mới session:', err);
        }
    };

    /**
     * Đăng xuất hoàn toàn
     */
    const logout = () => {
        localStorage.removeItem(STORAGE_GAME_TOKEN);
        localStorage.removeItem(STORAGE_TEMP_TOKEN);
        localStorage.removeItem(STORAGE_USER_PSID);
        localStorage.removeItem(STORAGE_CURRENT_VIEW);
        setUser(null);
        setTempToken(null);
        setGameToken(null);
        setCurrentServer(null);
        setServers([]);
        setError(null);
        setView('LOGIN');
    };

    const value = {
        view,
        setView,
        user,
        tempToken,
        gameToken,
        currentServer,
        servers,
        isLoading,
        isInitializing,
        error,
        setError,
        login,
        fetchServers,
        selectServer,
        switchServer,
        refreshSession,
        logout
    };

    return (
        <AuthContext.Provider value={value}>
            {children}
        </AuthContext.Provider>
    );
}

export function useAuth() {
    const context = useContext(AuthContext);
    if (!context) {
        throw new Error('useAuth must be used within an AuthProvider');
    }
    return context;
}
