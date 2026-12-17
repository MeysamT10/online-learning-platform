import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { ApiError, apiFetch } from '../utils/api';
import {
  clearActiveExamState,
  clearAllCachedQuestionImages,
  getActiveExamState,
  getCachedExam,
  getOfflineMeta,
  removeOfflineMeta,
  saveOfflineMeta,
} from '../utils/offlineDb';

export interface AuthUser {
  profileId: number;
  studentId: number | null;
  classId: number | null;
  username: string;
  fullName: string;
  role: 'teacher' | 'student';
  mustChangePassword: boolean;
}

export interface SiteSettings {
  siteName: string;
  tagline: string;
  logoDataUrl: string;
  academicYear: string;
}

interface AuthContextValue {
  loading: boolean;
  hasTeacher: boolean;
  setupConfigured: boolean;
  settings: SiteSettings;
  user: AuthUser | null;
  refreshStatus: () => Promise<void>;
  loginSuccess: (user: AuthUser) => void;
  logout: () => Promise<void>;
  updateLocalUser: (patch: Partial<AuthUser>) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const OFFLINE_USER_HINT_KEY = 'offline_student_hint';

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [loading, setLoading] = useState(true);
  const [hasTeacher, setHasTeacher] = useState(true);
  const [setupConfigured, setSetupConfigured] = useState(false);
  const [settings, setSettings] = useState<SiteSettings>({
    siteName: 'آزمون‌یار ریاضی',
    tagline: 'سنجش دقیق، یادگیری عمیق و گام‌به‌گام ریاضی',
    logoDataUrl: '',
    academicYear: '۱۴۰۵-۱۴۰۶',
  });
  const [user, setUser] = useState<AuthUser | null>(null);

  const refreshStatus = useCallback(async () => {
    try {
      const statusData = await apiFetch<{
        hasTeacher: boolean;
        setupConfigured: boolean;
        settings: SiteSettings;
      }>('/api/auth/status');
      setHasTeacher(statusData.hasTeacher);
      setSetupConfigured(Boolean(statusData.setupConfigured));
      setSettings(statusData.settings);
    } catch {
      // Offline or transient status fetch
    }

    try {
      const meData = await apiFetch<{ user: AuthUser }>('/api/auth/me');
      setUser(meData.user);
      if (meData.user.role === 'student') {
        await saveOfflineMeta(OFFLINE_USER_HINT_KEY, meData.user).catch(() => {});
      } else {
        await removeOfflineMeta(OFFLINE_USER_HINT_KEY).catch(() => {});
        await clearActiveExamState().catch(() => {});
      }
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        setUser(null);
        sessionStorage.removeItem('azmoonyar_active_session_id');
        await Promise.all([
          removeOfflineMeta(OFFLINE_USER_HINT_KEY).catch(() => {}),
          clearActiveExamState().catch(() => {}),
          clearAllCachedQuestionImages().catch(() => {}),
        ]);
      } else {
        // Offline / network error: allow resuming cached active student exam even after full PWA reopen
        const [hint, activeState] = await Promise.all([
          getOfflineMeta<AuthUser>(OFFLINE_USER_HINT_KEY).catch(() => null),
          getActiveExamState().catch(() => null),
        ]);
        const sessionSid = Number(sessionStorage.getItem('azmoonyar_active_session_id') || 0);
        const activeSid =
          activeState && (!hint || activeState.profileId === hint.profileId)
            ? activeState.sessionId
            : sessionSid;
        if (activeSid > 0) {
          const cached = await getCachedExam(activeSid).catch(() => null);
          const cachedStatus = (cached?.payload as { session?: { status?: string } } | null)?.session?.status;
          if (hint && hint.role === 'student' && cached && cachedStatus !== 'submitted') {
            sessionStorage.setItem('azmoonyar_active_session_id', String(activeSid));
            setUser(hint);
          }
        }
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus]);

  const loginSuccess = useCallback((nextUser: AuthUser) => {
    setUser(nextUser);
    setHasTeacher(true);
    if (nextUser.role === 'student') {
      saveOfflineMeta(OFFLINE_USER_HINT_KEY, nextUser).catch(() => {});
    } else {
      removeOfflineMeta(OFFLINE_USER_HINT_KEY).catch(() => {});
      clearActiveExamState().catch(() => {});
    }
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore network errors on logout
    }
    sessionStorage.removeItem('azmoonyar_active_session_id');
    await Promise.all([
      clearActiveExamState().catch(() => {}),
      removeOfflineMeta(OFFLINE_USER_HINT_KEY).catch(() => {}),
      clearAllCachedQuestionImages().catch(() => {}),
    ]);
    setUser(null);
  }, []);

  const updateLocalUser = useCallback((patch: Partial<AuthUser>) => {
    setUser((prev) => (prev ? { ...prev, ...patch } : prev));
  }, []);

  return (
    <AuthContext.Provider
      value={{
        loading,
        hasTeacher,
        setupConfigured,
        settings,
        user,
        refreshStatus,
        loginSuccess,
        logout,
        updateLocalUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
