import { Download, Smartphone, WifiOff } from 'lucide-react';
import React, { useState } from 'react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-100 whitespace-nowrap shrink-0 transition"
      >
        <Download className="h-4 w-4" />
        نصب روی گوشی
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowGuide(true)}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 transition"
        >
          <Smartphone className="h-4 w-4" />
          نصب در آیفون
        </button>
        {showGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
            <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
              <h3 className="text-base font-bold text-slate-900">نصب برنامه روی آیفون و آیپد</h3>
              <p className="mt-2 text-sm leading-6 text-slate-600">
                ۱. در نوار پایین مرورگر سافاری دکمه <strong>Share</strong> را بزنید.
                <br />
                ۲. گزینه <strong>Add to Home Screen</strong> را انتخاب کنید.
              </p>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="mt-4 w-full min-h-[44px] rounded-xl bg-blue-700 text-sm font-semibold text-white hover:bg-blue-800"
              >
                متوجه شدم
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed bottom-20 left-4 z-40 flex max-w-[calc(100vw-2rem)] items-center gap-2 rounded-xl border border-amber-300 bg-amber-50/95 px-3.5 py-2 text-xs font-semibold text-amber-900 shadow-lg backdrop-blur-sm"
    >
      <WifiOff className="h-4 w-4 shrink-0 text-amber-700" />
      <span>ارتباط اینترنت قطع است — تغییرات روی دستگاه ذخیره می‌شوند</span>
    </div>
  );
};
