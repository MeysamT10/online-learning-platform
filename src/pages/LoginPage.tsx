import { KeyRound, Lock, LogIn, ShieldAlert, ShieldCheck, User } from 'lucide-react';
import React, { useState } from 'react';
import { PWAInstallButton } from '../components/PWAInstallButton';
import { ThemeToggle } from '../components/ThemeToggle';
import { AuthUser, useAuth } from '../context/AuthContext';
import { apiFetch } from '../utils/api';

export const LoginPage: React.FC = () => {
  const { hasTeacher, setupConfigured, settings, loginSuccess } = useAuth();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [setupSecret, setSetupSecret] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);

    try {
      if (!hasTeacher) {
        const res = await apiFetch<{ user: AuthUser }>('/api/auth/setup-teacher', {
          method: 'POST',
          body: JSON.stringify({ username, password, fullName, setupSecret }),
        });
        loginSuccess(res.user);
      } else {
        const res = await apiFetch<{ user: AuthUser }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ username, password }),
        });
        loginSuccess(res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ورود به سامانه');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center bg-slate-50 px-4 py-8 dark:bg-slate-950">
      <div className="fixed left-4 top-4 z-20">
        <ThemeToggle />
      </div>
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col items-center text-center">
          {settings.logoDataUrl ? (
            <img
              src={settings.logoDataUrl}
              alt={settings.siteName}
              referrerPolicy="no-referrer"
              className="h-16 w-16 rounded-2xl object-cover border border-slate-200"
            />
          ) : (
            <img
              src="/icon.svg"
              alt={settings.siteName}
              className="h-16 w-16 rounded-2xl shadow-sm"
            />
          )}

          <h1 className="mt-4 text-xl font-bold text-slate-900">{settings.siteName}</h1>
          <p className="mt-1.5 text-sm text-slate-500">{settings.tagline}</p>
        </div>

        <form onSubmit={handleSubmit} className="mt-7 space-y-4">
          {!hasTeacher && setupConfigured && (
            <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3 text-xs text-blue-900 flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 shrink-0 text-blue-700" />
              <span>راه‌اندازی اولیه: حساب کاربری معلم را با کد راه‌اندازی سرور ایجاد کنید.</span>
            </div>
          )}

          {!hasTeacher && !setupConfigured && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs leading-6 text-amber-900 flex items-start gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0 text-amber-700 mt-0.5" />
              <span>
                راه‌اندازی اولیه معلم قفل است. مدیر سامانه باید ابتدا متغیر محیطی{' '}
                <code dir="ltr" className="rounded bg-amber-100 px-1 font-mono">
                  TEACHER_SETUP_SECRET
                </code>{' '}
                (حداقل ۸ کاراکتر) را در تنظیمات سرور (Settings &gt; Secrets) ثبت کرده و سرور را مجدداً راه‌اندازی کند.
              </span>
            </div>
          )}

          {!hasTeacher && (
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                نام و نام خانوادگی معلم
              </label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="مثلاً: استاد محمدی"
                className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>
          )}

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">نام کاربری</label>
            <div className="relative">
              <User className="pointer-events-none absolute right-3.5 top-3.5 h-4 w-4 text-slate-400" />
              <input
                type="text"
                required
                dir="ltr"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="username"
                className="h-11 w-full rounded-xl border border-slate-300 bg-white pr-10 pl-3.5 text-sm text-slate-900 text-left focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">رمز عبور</label>
            <div className="relative">
              <Lock className="pointer-events-none absolute right-3.5 top-3.5 h-4 w-4 text-slate-400" />
              <input
                type="password"
                required
                dir="ltr"
                autoComplete={hasTeacher ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••"
                className="h-11 w-full rounded-xl border border-slate-300 bg-white pr-10 pl-3.5 text-sm text-slate-900 text-left focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          {!hasTeacher && (
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                کد راه‌اندازی اولیه معلم (سمت سرور)
              </label>
              <div className="relative">
                <KeyRound className="pointer-events-none absolute right-3.5 top-3.5 h-4 w-4 text-slate-400" />
                <input
                  type="password"
                  required
                  dir="ltr"
                  autoComplete="off"
                  value={setupSecret}
                  onChange={(e) => setSetupSecret(e.target.value)}
                  placeholder="TEACHER_SETUP_SECRET"
                  className="h-11 w-full rounded-xl border border-slate-300 bg-white pr-10 pl-3.5 text-sm text-slate-900 text-left focus:border-blue-600 focus:outline-none"
                />
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || (!hasTeacher && !setupConfigured)}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-blue-700 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60 transition"
          >
            <LogIn className="h-4 w-4" />
            <span>
              {submitting
                ? 'در حال بررسی...'
                : hasTeacher
                ? 'ورود به سامانه'
                : 'ایجاد حساب معلم و ورود'}
            </span>
          </button>
        </form>

        <div className="mt-5 flex justify-center">
          <PWAInstallButton />
        </div>
      </div>
    </div>
  );
};
