import {
  DatabaseBackup,
  Download,
  FileSpreadsheet,
  Printer,
  Save,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { AutoBackupPanel } from '../../components/AutoBackupPanel';
import { MathRenderer } from '../../components/MathRenderer';
import { RosterMergePreviewPanel } from '../../components/RosterMergePreviewPanel';
import { useAuth } from '../../context/AuthContext';
import { apiFetch, downloadAuthorizedFile } from '../../utils/api';
import { formatJalaliDateTime, QUESTION_TYPE_LABELS, toPersianDigits } from '../../utils/persian';

interface ReportsOverview {
  examStats: Array<{
    id: number;
    title: string;
    grade: number;
    total_points: number;
    status: string;
    class_name: string;
    participantCount: number;
    averageScore: number;
    highestScore: number;
    lowestScore: number;
    studentScores: Array<{ session_id: number; full_name: string; score: number }>;
  }>;
  chapterPerformance: Array<{
    chapter: string;
    grade: number;
    total_graded: number;
    avg_percent: number;
  }>;
  classComparison: Array<{
    id: number;
    name: string;
    grade: number;
    submissions_count: number;
    avg_percent: number;
  }>;
  questionAccuracy: Array<{
    id: number;
    prompt_html: string;
    chapter: string;
    type: string;
    attempts: number;
    full_correct_count: number;
  }>;
}

interface AuditLogRow {
  id: number;
  full_name: string | null;
  username: string | null;
  actor_role: string;
  event_type: string;
  entity_type: string;
  entity_id: string;
  created_at: string;
}

interface BackupRow {
  id: number;
  backup_name: string;
  size_bytes: number;
  checksum: string;
  notes: string;
  created_at: string;
}

interface SavedBackupFile {
  folder: string;
  filename: string;
  sizeBytes: number;
  checksum: string;
  createdAt: string;
}

export const ReportsSettingsTab: React.FC = () => {
  const { settings, refreshStatus } = useAuth();
  const [subTab, setSubTab] = useState<'reports' | 'settings' | 'backups'>('reports');

  const [reports, setReports] = useState<ReportsOverview | null>(null);
  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const [backups, setBackups] = useState<BackupRow[]>([]);
  const [savedBackups, setSavedBackups] = useState<SavedBackupFile[]>([]);
  const [storageInfo, setStorageInfo] = useState<{
    dataDir: string;
    uploadDir: string;
    customPathsConfigured: boolean;
    uploadFileCount: number;
  } | null>(null);

  const [siteName, setSiteName] = useState(settings.siteName);
  const [tagline, setTagline] = useState(settings.tagline);
  const [academicYear, setAcademicYear] = useState(settings.academicYear);
  const [logoDataUrl, setLogoDataUrl] = useState(settings.logoDataUrl);

  useEffect(() => {
    setSiteName(settings.siteName);
    setTagline(settings.tagline);
    setAcademicYear(settings.academicYear);
    setLogoDataUrl(settings.logoDataUrl);
  }, [settings]);

  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [confirmRestoreOpen, setConfirmRestoreOpen] = useState(false);

  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const loadAll = useCallback(async () => {
    try {
      const [rep, lg, bk, sb, st] = await Promise.all([
        apiFetch<ReportsOverview>('/api/teacher/reports/overview'),
        apiFetch<{ logs: AuditLogRow[] }>('/api/teacher/audit-logs'),
        apiFetch<{ backups: BackupRow[] }>('/api/teacher/backups'),
        apiFetch<{ files: SavedBackupFile[] }>('/api/teacher/backups/saved').catch(() => ({ files: [] })),
        apiFetch<{
          dataDir: string;
          uploadDir: string;
          customPathsConfigured: boolean;
          uploadFileCount: number;
        }>('/api/teacher/storage-info'),
      ]);
      setReports(rep);
      setLogs(lg.logs);
      setBackups(bk.backups);
      setSavedBackups(sb.files);
      setStorageInfo(st);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دریافت گزارش‌ها');
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await apiFetch('/api/teacher/settings', {
        method: 'PUT',
        body: JSON.stringify({ siteName, tagline, logoDataUrl, academicYear }),
      });
      await refreshStatus();
      setNotice('تنظیمات سامانه با موفقیت ذخیره شد.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ذخیره تنظیمات');
    }
  };

  const handleLogoFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setLogoDataUrl(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleExportBackup = async () => {
    setError('');
    try {
      const res = await fetch('/api/teacher/backups/export', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({ notes: 'پشتیبان کامل دستی از پنل معلم' }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error((errData as { error?: string }).error || 'خطا در تهیه پشتیبان');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `azmoonyar-backup-${new Date().toISOString().slice(0, 10)}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice('فایل پشتیبان کامل (پایگاه داده + تمام تصاویر) تهیه و دانلود شد.');
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تهیه پشتیبان');
    }
  };

  const handleDownloadSavedBackup = async (item: SavedBackupFile) => {
    setError('');
    try {
      await downloadAuthorizedFile(
        `/api/teacher/backups/saved/${encodeURIComponent(item.folder)}/${encodeURIComponent(item.filename)}/download`,
        item.filename
      );
      setNotice(`فایل پشتیبان ${item.filename} با موفقیت دانلود شد.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دانلود فایل پشتیبان');
    }
  };

  const handleConfirmRestore = async () => {
    if (!restoreFile) return;
    setError('');
    const fd = new FormData();
    fd.append('file', restoreFile);
    try {
      const res = await apiFetch<{ ok: boolean; includesUploads?: boolean; restoredFileCount?: number }>(
        '/api/teacher/backups/restore',
        {
          method: 'POST',
          body: fd,
        }
      );
      setConfirmRestoreOpen(false);
      setRestoreFile(null);
      setNotice(
        res.includesUploads
          ? `اطلاعات و ${toPersianDigits(res.restoredFileCount ?? 0)} فایل تصویری با موفقیت بازیابی شد.`
          : 'داده‌های متنی از فایل پشتیبان بازیابی شد.'
      );
      await refreshStatus();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در بازیابی پشتیبان');
    }
  };

  return (
    <div className="space-y-5">
      {notice && (
        <div className="no-print flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice('')} className="text-xs font-semibold underline">
            بستن
          </button>
        </div>
      )}
      {error && (
        <div className="no-print flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} className="text-xs font-semibold underline">
            بستن
          </button>
        </div>
      )}

      {/* Sub-navigation */}
      <div className="no-print flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200 bg-white p-1.5 w-fit">
        <button
          type="button"
          onClick={() => setSubTab('reports')}
          className={`rounded-lg px-4 py-2 text-xs font-semibold transition ${
            subTab === 'reports' ? 'bg-blue-700 text-white' : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          گزارش‌ها و کارنامه‌ها
        </button>
        <button
          type="button"
          onClick={() => setSubTab('settings')}
          className={`rounded-lg px-4 py-2 text-xs font-semibold transition ${
            subTab === 'settings' ? 'bg-blue-700 text-white' : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          تنظیمات نام و لوگو
        </button>
        <button
          type="button"
          onClick={() => setSubTab('backups')}
          className={`rounded-lg px-4 py-2 text-xs font-semibold transition ${
            subTab === 'backups' ? 'bg-blue-700 text-white' : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          پشتیبان‌گیری و رویدادها
        </button>
      </div>

      {/* REPORTS VIEW */}
      {subTab === 'reports' && reports && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 no-print">
            <h2 className="text-base font-bold text-slate-900">تحلیل عملکرد و کارنامه‌های واقعی</h2>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              <Printer className="h-4 w-4" />
              چاپ / ذخیره PDF کارنامه
            </button>
          </div>

          {/* Exam stats */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
            <h3 className="text-sm font-bold text-slate-900">آمار آزمون‌های برگزارشده</h3>
            {reports.examStats.length === 0 ? (
              <p className="text-xs text-slate-500">هنوز آزمون تصحیح‌شده یا پایان‌یافته‌ای برای گزارش‌گیری وجود ندارد.</p>
            ) : (
              <div className="space-y-4">
                {reports.examStats.map((ex) => (
                  <div key={ex.id} className="rounded-xl border border-slate-200 p-4 space-y-3 print-break-inside-avoid">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h4 className="text-sm font-bold text-slate-900">{ex.title}</h4>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
                          <span>{ex.class_name}</span>
                          <span>·</span>
                          <span>شرکت‌کننده: {toPersianDigits(ex.participantCount)}</span>
                          <span>·</span>
                          <span>میانگین: {toPersianDigits(ex.averageScore)} از {toPersianDigits(ex.total_points)}</span>
                          <span>·</span>
                          <span>بالاترین: {toPersianDigits(ex.highestScore)}</span>
                          <span>·</span>
                          <span>پایین‌ترین: {toPersianDigits(ex.lowestScore)}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          downloadAuthorizedFile(
                            `/api/teacher/reports/exam/${ex.id}/export-excel`,
                            `exam-${ex.id}-report.xlsx`
                          )
                        }
                        className="no-print inline-flex h-9 items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                      >
                        <FileSpreadsheet className="h-3.5 w-3.5" />
                        خروجی Excel
                      </button>
                    </div>

                    {ex.studentScores.length > 0 && (
                      <div className="overflow-x-auto">
                        <table className="w-full text-right text-xs">
                          <thead>
                            <tr className="border-b border-slate-200 text-slate-500">
                              <th className="py-2 px-2">نام دانش‌آموز</th>
                              <th className="py-2 px-2">نمره کسب‌شده</th>
                              <th className="py-2 px-2">درصد</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {ex.studentScores.map((st) => {
                              const pct = ex.total_points > 0 ? Math.round((st.score / ex.total_points) * 100) : 0;
                              return (
                                <tr key={st.session_id}>
                                  <td className="py-2 px-2 font-medium">{st.full_name}</td>
                                  <td className="py-2 px-2 tabular-nums font-semibold">{toPersianDigits(st.score)}</td>
                                  <td className="py-2 px-2 tabular-nums">{toPersianDigits(pct)}٪</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Chapter performance & Class comparison */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-900">عملکرد بر اساس فصل</h3>
              {reports.chapterPerformance.length === 0 ? (
                <p className="text-xs text-slate-500">داده‌ای ثبت نشده است.</p>
              ) : (
                <div className="space-y-3">
                  {reports.chapterPerformance.map((cp) => (
                    <div key={`${cp.grade}-${cp.chapter}`} className="space-y-1 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-slate-800">
                          {cp.chapter} (پایه {toPersianDigits(cp.grade)})
                        </span>
                        <span className="tabular-nums font-bold text-blue-800">
                          {toPersianDigits(Math.round(cp.avg_percent))}٪
                        </span>
                      </div>
                      <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                        <div
                          className="h-full bg-blue-700 rounded-full"
                          style={{ width: `${Math.min(100, Math.round(cp.avg_percent))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-900">مقایسه عملکرد کلاس‌ها</h3>
              {reports.classComparison.length === 0 ? (
                <p className="text-xs text-slate-500">کلاسی ثبت نشده است.</p>
              ) : (
                <table className="w-full text-right text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2">کلاس</th>
                      <th className="py-2">تعداد برگه</th>
                      <th className="py-2">میانگین کل</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {reports.classComparison.map((cc) => (
                      <tr key={cc.id}>
                        <td className="py-2 font-semibold">{cc.name} (پایه {toPersianDigits(cc.grade)})</td>
                        <td className="py-2 tabular-nums">{toPersianDigits(cc.submissions_count)}</td>
                        <td className="py-2 tabular-nums font-bold text-emerald-700">
                          {toPersianDigits(Math.round(cc.avg_percent))}٪
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          {/* Per-question accuracy */}
          {reports.questionAccuracy.length > 0 && (
            <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-900">درصد پاسخ صحیح هر سؤال</h3>
              <div className="divide-y divide-slate-100 text-xs">
                {reports.questionAccuracy.map((qa) => {
                  const pct = qa.attempts > 0 ? Math.round((qa.full_correct_count / qa.attempts) * 100) : 0;
                  return (
                    <div key={qa.id} className="py-2.5 flex items-center justify-between gap-4">
                      <div className="flex-1">
                        <div className="text-slate-900">
                          <MathRenderer content={qa.prompt_html} />
                        </div>
                        <span className="text-[11px] text-slate-500">
                          {qa.chapter} · {QUESTION_TYPE_LABELS[qa.type]} · {toPersianDigits(qa.attempts)} پاسخ
                        </span>
                      </div>
                      <span className="tabular-nums font-bold text-slate-800 shrink-0">
                        {toPersianDigits(pct)}٪ صحیح کامل
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* SETTINGS VIEW */}
      {subTab === 'settings' && (
        <form
          onSubmit={handleSaveSettings}
          className="max-w-xl rounded-2xl border border-slate-200 bg-white p-5 space-y-4"
        >
          <h2 className="text-base font-bold text-slate-900">تنظیمات نام، لوگو و سال تحصیلی</h2>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">نام سامانه</label>
            <input
              type="text"
              required
              value={siteName}
              onChange={(e) => setSiteName(e.target.value)}
              className="h-10 w-full rounded-xl border border-slate-300 px-3 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">جمله انگیزشی صفحه ورود</label>
            <input
              type="text"
              required
              value={tagline}
              onChange={(e) => setTagline(e.target.value)}
              className="h-10 w-full rounded-xl border border-slate-300 px-3 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">سال تحصیلی فعال</label>
            <input
              type="text"
              required
              value={academicYear}
              onChange={(e) => setAcademicYear(e.target.value)}
              className="h-10 w-full rounded-xl border border-slate-300 px-3 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">لوگوی اختصاصی</label>
            <div className="flex items-center gap-3">
              <img
                src={logoDataUrl || '/icon.svg'}
                alt="لوگو"
                className="h-12 w-12 rounded-xl border border-slate-200 object-cover"
              />
              <label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-xl border border-slate-300 px-3.5 text-xs font-medium hover:bg-slate-50">
                <Upload className="h-4 w-4" />
                <span>بارگذاری لوگو جدید</span>
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleLogoFile(f);
                  }}
                />
              </label>
              {logoDataUrl && (
                <button
                  type="button"
                  onClick={() => setLogoDataUrl('')}
                  className="text-xs text-rose-600 underline"
                >
                  بازگشت به لوگوی پیش‌فرض
                </button>
              )}
            </div>
          </div>
          <button
            type="submit"
            className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-blue-700 px-5 text-xs font-semibold text-white hover:bg-blue-800"
          >
            <Save className="h-4 w-4" />
            ذخیره تنظیمات
          </button>
        </form>
      )}

      {/* BACKUPS & AUDIT LOGS VIEW */}
      {subTab === 'backups' && (
        <div className="space-y-5">
          <AutoBackupPanel />

          <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">پشتیبان‌گیری کامل و بازیابی سامانه</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  تهیه بسته کامل ZIP شامل تمام کلاس‌ها، سؤالات، آزمون‌ها، نمرات، تصاویر سؤالات و عکس دست‌نوشته دانش‌آموزان
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportBackup}
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-blue-700 px-4 text-xs font-semibold text-white hover:bg-blue-800"
                >
                  <DatabaseBackup className="h-4 w-4" />
                  تهیه و دانلود بسته پشتیبان (ZIP)
                </button>
                <label className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-4 text-xs font-semibold text-amber-900 hover:bg-amber-100">
                  <Upload className="h-4 w-4" />
                  <span>بازیابی از فایل پشتیبان</span>
                  <input
                    type="file"
                    accept=".zip,.json,application/zip,application/json"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) {
                        setRestoreFile(f);
                        setConfirmRestoreOpen(true);
                      }
                    }}
                  />
                </label>
              </div>
            </div>

            {storageInfo && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs leading-6 text-slate-700 space-y-1">
                <div>
                  <span className="font-semibold">تعداد فایل‌های تصویری ذخیره‌شده:</span>{' '}
                  {toPersianDigits(storageInfo.uploadFileCount)} فایل
                </div>
                <div>
                  <span className="font-semibold">وضعیت مسیر ذخیره‌سازی:</span>{' '}
                  {storageInfo.customPathsConfigured
                    ? 'مسیرهای سفارشی محیطی (DATA_DIR / UPLOAD_DIR) فعال هستند.'
                    : 'ذخیره‌سازی در پوشه محلی کانتینر انجام می‌شود؛ در محیط‌های کانتینری ابری پس از بازسازی محیط، فایل‌ها بدون اتصال حافظه پایدار یا بازیابی پشتیبان ZIP حذف خواهند شد.'}
                </div>
              </div>
            )}

            {savedBackups.length > 0 && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 space-y-2.5">
                <div className="text-xs font-bold text-emerald-900">
                  فایل‌های پشتیبان تأییدشده آماده دانلود
                </div>
                <div className="space-y-2">
                  {savedBackups.map((item) => (
                    <div
                      key={`${item.folder}/${item.filename}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-white px-3 py-2.5 text-xs"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="font-mono font-semibold text-slate-900 break-all" dir="ltr">
                          {item.filename}
                        </div>
                        <div className="text-slate-500">
                          حجم: {toPersianDigits(item.sizeBytes)} بایت
                          {' · '}
                          {formatJalaliDateTime(item.createdAt)}
                        </div>
                        {item.checksum && (
                          <div className="font-mono text-[11px] text-slate-400 break-all" dir="ltr">
                            SHA-256: {item.checksum}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDownloadSavedBackup(item)}
                        className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-emerald-700 px-3 text-xs font-semibold text-white hover:bg-emerald-800"
                      >
                        <Download className="h-3.5 w-3.5" />
                        دانلود ZIP
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {backups.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2">نام پشتیبان</th>
                      <th className="py-2">حجم</th>
                      <th className="py-2">تاریخ ایجاد</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {backups.map((b) => (
                      <tr key={b.id}>
                        <td className="py-2 font-mono">{b.backup_name}</td>
                        <td className="py-2 tabular-nums">{toPersianDigits(Math.round(b.size_bytes / 1024))} کیلوبایت</td>
                        <td className="py-2 tabular-nums">{formatJalaliDateTime(b.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <RosterMergePreviewPanel onMerged={loadAll} />

          <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
            <h3 className="text-sm font-bold text-slate-900">گزارش رویدادهای مهم سامانه</h3>
            <div className="max-h-80 overflow-y-auto overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2">کاربر</th>
                    <th className="py-2">نقش</th>
                    <th className="py-2">رویداد</th>
                    <th className="py-2">زمان</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {logs.map((l) => (
                    <tr key={l.id}>
                      <td className="py-2 font-medium">{l.full_name || l.username || 'سیستم'}</td>
                      <td className="py-2">{l.actor_role === 'teacher' ? 'معلم' : l.actor_role === 'student' ? 'دانش‌آموز' : '—'}</td>
                      <td className="py-2 font-mono text-slate-700">{l.event_type}</td>
                      <td className="py-2 tabular-nums text-slate-500">{formatJalaliDateTime(l.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Confirmation Modal for Destructive Backup Restore */}
      {confirmRestoreOpen && restoreFile && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-4">
            <div className="flex items-center gap-2 text-rose-700">
              <ShieldAlert className="h-5 w-5 shrink-0" />
              <h3 className="text-base font-bold">تأیید بازیابی اطلاعات</h3>
            </div>
            <p className="text-xs leading-6 text-slate-700">
              با بازیابی فایل <strong>{restoreFile.name}</strong>، تمام اطلاعات فعلی پایگاه داده جایگزین خواهد شد. آیا از ادامه این عملیات مطمئن هستید؟
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setConfirmRestoreOpen(false);
                  setRestoreFile(null);
                }}
                className="h-10 rounded-xl border border-slate-300 px-4 text-xs font-medium"
              >
                انصراف
              </button>
              <button
                type="button"
                onClick={handleConfirmRestore}
                className="h-10 rounded-xl bg-rose-700 px-5 text-xs font-semibold text-white hover:bg-rose-800"
              >
                بله، بازیابی شود
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
