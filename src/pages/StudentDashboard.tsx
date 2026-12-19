import {
  Award,
  Bell,
  Clock,
  KeyRound,
  LogOut,
  PlayCircle,
} from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PWAInstallButton } from '../components/PWAInstallButton';
import { ThemeToggle } from '../components/ThemeToggle';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../utils/api';
import {
  clearActiveExamState,
  clearCachedExam,
  clearExamQuestionIndex,
  getActiveExamState,
  saveActiveExamState,
} from '../utils/offlineDb';
import { EXAM_STATUS_LABELS, formatJalaliDateTime, toPersianDigits } from '../utils/persian';
import { StudentExamRoom } from './StudentExamRoom';
import { StudentResultView } from './StudentResultView';

interface StudentExamCard {
  id: number;
  title: string;
  grade: number;
  lesson: string;
  chapters: string[];
  startAt: string;
  endAt: string;
  isTimed: boolean;
  durationMinutes: number | null;
  totalPoints: number;
  maxAttempts: number;
  status: string;
  isMakeup: boolean;
  questionCount: number;
  attemptsUsed: number;
  latestSession: {
    id: number;
    attempt_number: number;
    status: string;
    started_at: string;
    submitted_at: string | null;
  } | null;
  publishedScore: number | null;
}

interface NotificationItem {
  id: number;
  type: string;
  title: string;
  message: string;
  is_read: number;
  created_at: string;
}

export const StudentDashboard: React.FC = () => {
  const { user, settings, logout, updateLocalUser } = useAuth();
  const [exams, setExams] = useState<StudentExamCard[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [notifOpen, setNotifOpen] = useState(false);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Access code modal
  const [joiningExam, setJoiningExam] = useState<StudentExamCard | null>(null);
  const [accessCodeInput, setAccessCodeInput] = useState('');

  // Active exam room or result view (hydrated from sessionStorage + persistent IndexedDB)
  const [activeSessionId, setActiveSessionId] = useState<number | null>(() => {
    const saved = Number(sessionStorage.getItem('azmoonyar_active_session_id') || 0);
    return saved > 0 ? saved : null;
  });
  const [resultSessionId, setResultSessionId] = useState<number | null>(null);

  const serverSyncRef = useRef<{ serverMs: number; perfMs: number } | null>(null);

  // Password change
  const [pwdOpen, setPwdOpen] = useState(Boolean(user?.mustChangePassword));
  const [curPwd, setCurPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [pwdErr, setPwdErr] = useState('');

  useEffect(() => {
    let mounted = true;
    getActiveExamState()
      .then((state) => {
        if (!mounted || !state || !user || state.profileId !== user.profileId) return;
        sessionStorage.setItem('azmoonyar_active_session_id', String(state.sessionId));
        setActiveSessionId((prev) => prev ?? state.sessionId);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [user]);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        exams: StudentExamCard[];
        unreadNotifications: number;
        serverNow?: string;
      }>('/api/student/dashboard');
      if (res.serverNow) {
        const parsedServer = new Date(res.serverNow).getTime();
        if (!Number.isNaN(parsedServer)) {
          serverSyncRef.current = { serverMs: parsedServer, perfMs: performance.now() };
        }
      }
      setExams(res.exams);
      setUnreadCount(res.unreadNotifications);

      const savedState = await getActiveExamState().catch(() => null);
      if (savedState && user && savedState.profileId === user.profileId) {
        const matched = res.exams.find((e) => e.latestSession?.id === savedState.sessionId);
        if (matched?.latestSession?.status === 'submitted') {
          sessionStorage.removeItem('azmoonyar_active_session_id');
          await Promise.all([
            clearActiveExamState().catch(() => {}),
            clearExamQuestionIndex(savedState.sessionId).catch(() => {}),
            clearCachedExam(savedState.sessionId).catch(() => {}),
          ]);
          setActiveSessionId(null);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دریافت فهرست آزمون‌ها');
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const openNotifications = async () => {
    setNotifOpen(true);
    const res = await apiFetch<{ notifications: NotificationItem[] }>('/api/student/notifications');
    setNotifications(res.notifications);
  };

  const markRead = async (id: number) => {
    await apiFetch(`/api/student/notifications/${id}/read`, { method: 'POST' });
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, is_read: 1 } : n)));
    setUnreadCount((c) => Math.max(0, c - 1));
  };

  const requestPushPermission = async () => {
    if (!('Notification' in window)) return;
    const perm = await Notification.requestPermission();
    if (perm === 'granted') {
      new Notification(settings.siteName, {
        body: 'اعلان‌های آزمون و انتشار نتایج برای شما فعال شد.',
        icon: '/pwa-192x192.png',
      });
    }
  };

  const handleStartExam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!joiningExam) return;
    setError('');
    try {
      const res = await apiFetch<{ sessionId: number }>(`/api/student/exams/${joiningExam.id}/start`, {
        method: 'POST',
        body: JSON.stringify({ accessCode: accessCodeInput }),
      });
      setJoiningExam(null);
      setAccessCodeInput('');
      sessionStorage.setItem('azmoonyar_active_session_id', String(res.sessionId));
      if (user) {
        await saveActiveExamState(res.sessionId, user.profileId).catch(() => {});
      }
      setActiveSessionId(res.sessionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ورود به آزمون');
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdErr('');
    try {
      await apiFetch('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: curPwd, newPassword: newPwd }),
      });
      updateLocalUser({ mustChangePassword: false });
      setPwdOpen(false);
      setCurPwd('');
      setNewPwd('');
    } catch (err) {
      setPwdErr(err instanceof Error ? err.message : 'خطا در تغییر رمز عبور');
    }
  };

  if (activeSessionId) {
    return (
      <StudentExamRoom
        sessionId={activeSessionId}
        onExit={() => {
          sessionStorage.removeItem('azmoonyar_active_session_id');
          clearActiveExamState().catch(() => {});
          setActiveSessionId(null);
          loadDashboard();
        }}
        onSubmitted={() => {
          const sid = activeSessionId;
          sessionStorage.removeItem('azmoonyar_active_session_id');
          clearActiveExamState().catch(() => {});
          clearExamQuestionIndex(sid).catch(() => {});
          clearCachedExam(sid).catch(() => {});
          setActiveSessionId(null);
          loadDashboard();
        }}
      />
    );
  }

  if (resultSessionId) {
    return (
      <StudentResultView
        sessionId={resultSessionId}
        onBack={() => setResultSessionId(null)}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src={settings.logoDataUrl || '/icon.svg'}
              alt={settings.siteName}
              className="h-9 w-9 rounded-xl border border-slate-200 object-cover shrink-0"
            />
            <div className="min-w-0">
              <h1 className="text-sm font-bold text-slate-900 truncate">{settings.siteName}</h1>
              <p className="text-[11px] text-slate-500 truncate">{user?.fullName}</p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <ThemeToggle compact />
            <PWAInstallButton />
            <button
              type="button"
              onClick={openNotifications}
              className="relative flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
              title="اعلان‌ها"
            >
              <Bell className="h-4 w-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -left-1 flex h-5 min-w-[20px] items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white tabular-nums">
                  {toPersianDigits(unreadCount)}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setPwdOpen(true)}
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
              title="تغییر رمز عبور"
            >
              <KeyRound className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={logout}
              className="inline-flex h-10 items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              <LogOut className="h-4 w-4" />
              خروج
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-4 py-6 space-y-5">
        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800">
            {error}
          </div>
        )}

        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-900">آزمون‌های ریاضی من</h2>
          {'Notification' in window && Notification.permission === 'default' && (
            <button
              type="button"
              onClick={requestPushPermission}
              className="text-xs font-semibold text-blue-700 hover:underline"
            >
              فعال‌سازی اعلان مرورگر
            </button>
          )}
        </div>

        {loading ? (
          <div className="py-12 text-center text-sm text-slate-500">در حال دریافت آزمون‌ها...</div>
        ) : exams.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
            در حال حاضر آزمونی برای کلاس شما ثبت نشده است.
          </div>
        ) : (
          <div className="space-y-3">
            {exams.map((ex) => {
              const canResume =
                ex.latestSession &&
                (ex.latestSession.status === 'in_progress' || ex.latestSession.status === 'reopened');
              const approxServerNow = serverSyncRef.current
                ? serverSyncRef.current.serverMs + Math.max(0, performance.now() - serverSyncRef.current.perfMs)
                : Date.now();
              const isOpenWindow =
                approxServerNow >= new Date(ex.startAt).getTime() &&
                approxServerNow <= new Date(ex.endAt).getTime();
              const canStartNew =
                isOpenWindow &&
                ex.attemptsUsed < ex.maxAttempts &&
                ex.status !== 'published' &&
                !canResume;

              return (
                <div
                  key={ex.id}
                  className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div className="space-y-1.5">
                    <h3 className="text-base font-bold text-slate-900">{ex.title}</h3>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
                      <span>{EXAM_STATUS_LABELS[ex.status] || ex.status}</span>
                      <span>·</span>
                      <span>{toPersianDigits(ex.questionCount)} سؤال</span>
                      <span>·</span>
                      <span>بارم: {toPersianDigits(ex.totalPoints)} نمره</span>
                      {ex.isTimed && ex.durationMinutes && (
                        <>
                          <span>·</span>
                          <span className="inline-flex items-center gap-1">
                            <Clock className="h-3.5 w-3.5" />
                            {toPersianDigits(ex.durationMinutes)} دقیقه
                          </span>
                        </>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 tabular-nums">
                      بازه آزمون: {formatJalaliDateTime(ex.startAt)} تا {formatJalaliDateTime(ex.endAt)}
                    </div>
                    {ex.publishedScore !== null && (
                      <div className="pt-1 text-sm font-bold text-emerald-700 tabular-nums">
                        نمره منتشرشده شما: {toPersianDigits(ex.publishedScore)} از {toPersianDigits(ex.totalPoints)}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {canResume && (
                      <button
                        type="button"
                        onClick={() => {
                          sessionStorage.setItem(
                            'azmoonyar_active_session_id',
                            String(ex.latestSession!.id)
                          );
                          if (user) {
                            saveActiveExamState(ex.latestSession!.id, user.profileId).catch(() => {});
                          }
                          setActiveSessionId(ex.latestSession!.id);
                        }}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-blue-700 px-5 text-xs font-semibold text-white hover:bg-blue-800"
                      >
                        <PlayCircle className="h-4 w-4" />
                        ادامه آزمون
                      </button>
                    )}

                    {canStartNew && (
                      <button
                        type="button"
                        onClick={() => {
                          setError('');
                          setAccessCodeInput('');
                          setJoiningExam(ex);
                        }}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-blue-700 px-5 text-xs font-semibold text-white hover:bg-blue-800"
                      >
                        <PlayCircle className="h-4 w-4" />
                        شروع آزمون
                      </button>
                    )}

                    {ex.status === 'published' && ex.latestSession?.status === 'submitted' && (
                      <button
                        type="button"
                        onClick={() => setResultSessionId(ex.latestSession!.id)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-emerald-700 px-5 text-xs font-semibold text-white hover:bg-emerald-800"
                      >
                        <Award className="h-4 w-4" />
                        مشاهده کارنامه و پاسخ‌ها
                      </button>
                    )}

                    {ex.status !== 'published' && ex.latestSession?.status === 'submitted' && !canStartNew && (
                      <span className="text-xs font-medium text-slate-500">
                        برگه تحویل شده (در انتظار اعلام نتایج)
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      {/* Access Code Modal */}
      {joiningExam && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleStartExam}
            className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-4"
          >
            <h3 className="text-base font-bold text-slate-900">ورود به آزمون: {joiningExam.title}</h3>
            <p className="text-xs text-slate-600">
              کد اختصاصی آزمون را که معلم اعلام کرده است وارد کنید:
            </p>
            <input
              type="text"
              required
              dir="ltr"
              value={accessCodeInput}
              onChange={(e) => setAccessCodeInput(e.target.value)}
              placeholder="کد ورود"
              className="h-12 w-full rounded-xl border border-slate-300 px-3 text-center text-base font-mono focus:border-blue-600 focus:outline-none"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setJoiningExam(null)}
                className="h-11 rounded-xl border border-slate-300 px-4 text-xs font-semibold"
              >
                انصراف
              </button>
              <button
                type="submit"
                className="h-11 rounded-xl bg-blue-700 px-5 text-xs font-semibold text-white hover:bg-blue-800"
              >
                شروع آزمون
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Notifications Modal */}
      {notifOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[85vh] w-full max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
              <h3 className="text-base font-bold text-slate-900">اعلان‌ها</h3>
              <button type="button" onClick={() => setNotifOpen(false)} className="text-xs font-semibold text-slate-500">
                بستن
              </button>
            </div>
            {notifications.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">اعلانی وجود ندارد.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {notifications.map((n) => (
                  <div key={n.id} className="py-3 space-y-1">
                    <div className="flex items-center justify-between">
                      <strong className="text-xs text-slate-900">{n.title}</strong>
                      {!n.is_read && (
                        <button
                          type="button"
                          onClick={() => markRead(n.id)}
                          className="text-[11px] font-semibold text-blue-700"
                        >
                          خوانده شد
                        </button>
                      )}
                    </div>
                    <p className="text-xs text-slate-600">{n.message}</p>
                    <span className="text-[11px] text-slate-400 tabular-nums">
                      {formatJalaliDateTime(n.created_at)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Change Password Modal */}
      {pwdOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleChangePassword}
            className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-4"
          >
            <h3 className="text-base font-bold text-slate-900">تغییر رمز عبور</h3>
            {user?.mustChangePassword && (
              <p className="text-xs text-amber-800">
                برای امنیت بیشتر، لطفاً رمز اولیه خود را تغییر دهید.
              </p>
            )}
            {pwdErr && <p className="text-xs text-rose-700">{pwdErr}</p>}
            <div>
              <label className="mb-1 block text-xs font-semibold">رمز عبور فعلی</label>
              <input
                type="password"
                required
                dir="ltr"
                value={curPwd}
                onChange={(e) => setCurPwd(e.target.value)}
                className="h-10 w-full rounded-xl border border-slate-300 px-3 text-sm text-left"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">رمز عبور جدید (حداقل ۶ کاراکتر)</label>
              <input
                type="password"
                required
                dir="ltr"
                value={newPwd}
                onChange={(e) => setNewPwd(e.target.value)}
                className="h-10 w-full rounded-xl border border-slate-300 px-3 text-sm text-left"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPwdOpen(false)}
                className="h-10 rounded-xl border border-slate-300 px-4 text-xs"
              >
                بعداً
              </button>
              <button type="submit" className="h-10 rounded-xl bg-blue-700 px-5 text-xs font-semibold text-white">
                ثبت رمز جدید
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
