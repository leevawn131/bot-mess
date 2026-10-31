import React from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import CyberBackground from './components/CyberBackground';
import LoginScreen from './components/LoginScreen';
import ServerSelectScreen from './components/ServerSelectScreen';
import DashboardScreen from './components/DashboardScreen';
import { Sparkles } from 'lucide-react';

function AppContent() {
    const { view, isInitializing } = useAuth();

    if (isInitializing) {
        return (
            <div className="relative z-10 flex flex-col items-center justify-center min-h-screen text-slate-100 max-w-[480px] mx-auto">
                <div className="p-4 rounded-3xl glass-panel neon-border-pulse mb-4">
                    <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-purple-600 via-indigo-600 to-cyan-500 flex items-center justify-center shadow-glow-purple">
                        <Sparkles className="w-8 h-8 text-white animate-spin" />
                    </div>
                </div>
                <h2 className="font-orbitron font-bold text-lg tracking-wider text-slate-200">
                    DARKWIN ARENA
                </h2>
                <p className="mt-1 text-xs font-mono text-cyan-400 animate-pulse">
                    ĐANG KẾT NỐI HỆ THỐNG...
                </p>
            </div>
        );
    }

    return (
        <>
            {view === 'LOGIN' && <LoginScreen />}
            {view === 'SERVER_SELECT' && <ServerSelectScreen />}
            {view === 'GAME_DASHBOARD' && <DashboardScreen />}
        </>
    );
}

export default function App() {
    return (
        <div className="min-h-screen bg-[#0b0f19] text-slate-100 font-sans relative overflow-x-hidden selection:bg-purple-500/30 selection:text-cyan-300">
            <CyberBackground />
            <AuthProvider>
                <AppContent />
            </AuthProvider>
        </div>
    );
}
