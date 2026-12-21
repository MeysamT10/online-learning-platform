import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch, downloadAuthorizedFile } from '../utils/api';
import { formatJalaliDateTime, toPersianDigits } from '../utils/persian';

interface AutoBackupValidation {
  zipIntegrityOk: boolean;
  manifestVerified: boolean;
  dbChecksumMatched: boolean;
  uploadsChecksumMatched: boolean;
  sqliteSnapshotIntegrityOk: boolean;
  isolatedRestoreTested: boolean;
  isolatedRestoreOk: boolean;
  integrityCheck: string;
  foreignKeyViolations: number;
  checkedAt: string;
  errorMessage?: string;
}

interface AutoBackupItem {
  id: string;
  folder: string;
  zipFilename: string;
  createdAt: string;
  sizeBytes: number;
  sha256: string;
  dbChecksum: string;
  uploadFileCount: number;
  tableCount: number;
  totalRows: number;
  source: 'scheduled' | 'manual_trigger' | 'startup';
  validationStatus: 'verified' | 'failed';
  validation: AutoBackupValidation;
}

interface AutoBackupStatus {
  enabled: boolean;
  intervalMinutes: number;
  retentionCount: number;
  isRunning: boolean;
  ephemeralStorageWarning: boolean;
  backupRootDir: string;
  latestVerifiedBackup: AutoBackupItem | null;
  backups: AutoBackupItem[];
}

const SOURCE_LABELS: Record<AutoBackupItem['source'], string> = {
  scheduled: 'زمان‌بندی‌شده',
  manual_trigger: 'اجرای دستی',
  startup: 'شروع سرور',
};

function formatIntervalLabel(minutes: number): string {
  if (minutes >= 60 && minutes % 60 === 0) {
    return `هر ${toPersianDigits(minutes / 60)} ساعت`;
  }
  return `هر ${toPersianDigits(minutes)} دقیقه`;
}

function formatBytesLabel(bytes: number): string {
  if (bytes < 1024) return `${toPersianDigits(bytes)} بایت`;
  if (bytes < 1024 * 1024) return `${toPersianDigits((bytes / 1024).toFixed(1))} کیلوبایت`;
  return `${toPersianDigits((bytes / (1024 * 1024)).toFixed(2))} مگابایت`;
}

export const AutoBackupPanel: React.FC = () => {
  const [status, setStatus] = useState<AutoBackupStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const loadStatus = useCallback(async () => {
    try {
      const data = await apiFetch<AutoBackupStatus>('/api/teacher/backups/auto');
      setStatus(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دریافت وضعیت بکاپ خودکار');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const handleRunNow = async () => {
    setError('');
    setNotice('');
    setRunning(true);
    try {
      const res = await apiFetch<{ backup: AutoBackupItem }>('/api/teacher/backups/auto/run', {
        method: 'POST',
      });
      setNotice(
        `بکاپ خودکار WAL-safe با موفقیت تهیه و در دیتابیس آزمایشی ایزوله تأیید شد (${formatBytesLabel(res.backup.sizeBytes)}).`
      );
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تهیه بکاپ خودکار');
    } finally {
      setRunning(false);
    }
  };

  const handleVerify = async (item: AutoBackupItem) => {
    setError('');
    setNotice('');
    setVerifyingId(item.id);
    try {
      const res = await apiFetch<{ backup: AutoBackupItem }>(
        `/api/teacher/backups/auto/${encodeURIComponent(item.id)}/verify`,
        { method: 'POST' }
      );
      if (res.backup.validationStatus === 'verified') {
        setNotice(`تست بازیابی آزمایشی برای ${item.zipFilename} با موفقیت تأیید شد (integrity=ok و بدون خطای کلید خارجی).`);
      } else {
        setError(res.backup.validation.errorMessage || `اعتبارسنجی ${item.zipFilename} ناموفق بود.`);
      }
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تست بازیابی آزمایشی');
    } finally {
      setVerifyingId(null);
    }
  };

  const handleDownload = async (item: AutoBackupItem) => {
    setError('');
    try {
      await downloadAuthorizedFile(
        `/api/teacher/backups/auto/${encodeURIComponent(item.id)}/download`,
        item.zipFilename
      );
      setNotice(`فایل بکاپ ${item.zipFilename} دانلود شد. لطفاً آن را خارج از کانتینر (روی کامپیوتر یا فضای ابری مطمئن) نگهداری کنید.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دانلود فایل بکاپ خودکار');
    }
  };

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-blue-700 shrink-0" />
            <h3 className="text-base font-bold text-slate-900">
              سیستم بکاپ خودکار و تست بازیابی ایزوله (WAL-safe)
            </h3>
          </div>
          <p className="text-xs text-slate-500 leading-5">
            بدون تغییر در ساختار یا رکوردهای دیتابیس زنده؛ از SQLite Online Backup API استفاده می‌کند، تمام فایل‌های آپلودی را شامل می‌شود و هر بکاپ را در یک دیتابیس موقت ایزوله آزمایش می‌کند.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={loadStatus}
            disabled={loading}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            به‌روزرسانی
          </button>
          <button
            type="button"
            onClick={handleRunNow}
            disabled={running || status?.isRunning}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-blue-700 px-4 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
          >
            {running || status?.isRunning ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Play className="h-4 w-4" />
            )}
            تهیه بکاپ خودکار و تست بازیابی همین الان
          </button>
        </div>
      </div>

      {/* Honest ephemeral container warning */}
      <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs leading-6 text-amber-950 flex gap-2.5">
        <AlertTriangle className="h-5 w-5 text-amber-700 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <div className="font-bold">هشدار مهم درباره ماندگاری اطلاعات در محیط کانتینری</div>
          <p>
            دیسک فعلی برنامه موقت (Ephemeral) است. بکاپ‌های خودکار محلی در برابر خطای نرم‌افزاری، حذف تصادفی یا آسیب دیتابیس محافظت می‌کنند، اما با{' '}
            <strong>Rebuild، انتشار نسخه جدید یا حذف کانتینر</strong> پاک می‌شوند. برای جلوگیری قطعی از نابودی اطلاعات، آخرین بکاپ تأییدشده را مرتب روی کامپیوتر خود دانلود کنید یا در آینده زیرساخت دائمی (Cloud SQL + Cloud Storage) را با تأیید مالک پروژه فعال نمایید.
          </p>
        </div>
      </div>

      {notice && (
        <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-900">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice('')} className="font-semibold underline">
            بستن
          </button>
        </div>
      )}
      {error && (
        <div className="flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-900">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} className="font-semibold underline">
            بستن
          </button>
        </div>
      )}

      {loading && !status ? (
        <div className="flex items-center gap-2 text-xs text-slate-500 py-4">
          <Loader2 className="h-4 w-4 animate-spin" />
          در حال بارگذاری وضعیت بکاپ خودکار...
        </div>
      ) : status ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1">
              <div className="text-slate-500 flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5" />
                وضعیت زمان‌بندی
              </div>
              <div className="font-bold text-slate-900">
                {status.enabled ? `فعال (${formatIntervalLabel(status.intervalMinutes)})` : 'غیرفعال'}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1">
              <div className="text-slate-500">سیاست نگهداری</div>
              <div className="font-bold text-slate-900">
                حداکثر {toPersianDigits(status.retentionCount)} نسخه (آخرین نسخه سالم همیشه محافظت می‌شود)
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1">
              <div className="text-slate-500">آخرین بکاپ سالم تأییدشده</div>
              <div className="font-bold text-slate-900 tabular-nums">
                {status.latestVerifiedBackup
                  ? formatJalaliDateTime(status.latestVerifiedBackup.createdAt)
                  : 'هنوز بکاپ خودکاری ثبت نشده'}
              </div>
            </div>
          </div>

          {status.latestVerifiedBackup && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 text-xs space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-bold text-emerald-900">
                  <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                  <span>جدیدترین نسخه سالم و محافظت‌شده</span>
                </div>
                <button
                  type="button"
                  onClick={() => handleDownload(status.latestVerifiedBackup!)}
                  className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-700 px-3 text-xs font-semibold text-white hover:bg-emerald-800"
                >
                  <Download className="h-3.5 w-3.5" />
                  دانلود آخرین نسخه سالم
                </button>
              </div>
              <div className="text-slate-700 tabular-nums">
                حجم: {formatBytesLabel(status.latestVerifiedBackup.sizeBytes)}
                {' · '}
                جداول: {toPersianDigits(status.latestVerifiedBackup.tableCount)} جدول ({toPersianDigits(status.latestVerifiedBackup.totalRows)} رکورد)
                {' · '}
                فایل‌های آپلودی: {toPersianDigits(status.latestVerifiedBackup.uploadFileCount)} فایل
              </div>
              <div className="font-mono text-[11px] text-slate-600 break-all" dir="ltr">
                SHA-256: {status.latestVerifiedBackup.sha256}
              </div>
            </div>
          )}

          {status.backups.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 p-4 text-center text-xs text-slate-500">
              هنوز فایل بکاپ خودکاری در این کانتینر تولید نشده است. می‌توانید روی دکمه «تهیه بکاپ خودکار و تست بازیابی همین الان» کلیک کنید.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 px-2">فایل / منشأ</th>
                    <th className="py-2 px-2">تاریخ</th>
                    <th className="py-2 px-2">حجم / فایل‌ها</th>
                    <th className="py-2 px-2">SHA-256</th>
                    <th className="py-2 px-2">وضعیت تست بازیابی</th>
                    <th className="py-2 px-2">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {status.backups.map((item) => {
                    const isLatestProtected = status.latestVerifiedBackup?.id === item.id;
                    return (
                      <tr key={item.id} className={isLatestProtected ? 'bg-emerald-50/30' : ''}>
                        <td className="py-2.5 px-2">
                          <div className="font-mono font-semibold text-slate-900" dir="ltr">
                            {item.zipFilename}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {SOURCE_LABELS[item.source] || item.source}
                            {isLatestProtected ? ' · محافظت‌شده در برابر حذف خودکار' : ''}
                          </div>
                        </td>
                        <td className="py-2.5 px-2 tabular-nums whitespace-nowrap">
                          {formatJalaliDateTime(item.createdAt)}
                        </td>
                        <td className="py-2.5 px-2 tabular-nums whitespace-nowrap">
                          <div>{formatBytesLabel(item.sizeBytes)}</div>
                          <div className="text-[11px] text-slate-500">
                            {toPersianDigits(item.uploadFileCount)} فایل آپلودی
                          </div>
                        </td>
                        <td className="py-2.5 px-2 font-mono text-[11px] text-slate-500" dir="ltr">
                          {item.sha256.slice(0, 16)}…
                        </td>
                        <td className="py-2.5 px-2 whitespace-nowrap">
                          {item.validationStatus === 'verified' ? (
                            <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              تأییدشده (integrity=ok)
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 font-semibold text-rose-700">
                              <XCircle className="h-3.5 w-3.5" />
                              ناموفق
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-2 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleVerify(item)}
                              disabled={verifyingId === item.id}
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                            >
                              {verifyingId === item.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <ShieldCheck className="h-3 w-3" />
                              )}
                              تست بازیابی
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDownload(item)}
                              className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-700 px-2.5 text-[11px] font-semibold text-white hover:bg-emerald-800"
                            >
                              <Download className="h-3 w-3" />
                              دانلود ZIP
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
};
