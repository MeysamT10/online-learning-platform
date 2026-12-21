import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileArchive,
  ShieldCheck,
  Upload,
  Users,
  XCircle,
} from 'lucide-react';
import React, { useState } from 'react';
import { apiFetch, downloadAuthorizedFile } from '../utils/api';
import { formatJalaliDateTime, toPersianDigits } from '../utils/persian';

const APPROVED_MERGE_SHA256 = 'aa329e99824a64bf231fd8ad01f38d3d48296395b4263b5c4cb1997278d5ca8c';

interface SchemaTableCheck {
  presentInBackup: boolean;
  backupRowCount: number;
  missingRequiredColumns: string[];
  missingOptionalColumns: string[];
  unknownColumns: string[];
  compatible: boolean;
}

interface RosterMergePreviewReport {
  dryRun: true;
  databaseModified: false;
  canProceedWhenApproved: boolean;
  archive: {
    fileName: string;
    sizeBytes: number;
    archiveSha256: string;
    databaseSha256: string;
    databaseSizeBytes: number;
    backupVersion: number;
    exportedAt: string | null;
    manifestPresent: boolean;
    manifestStatus: 'verified' | 'missing' | 'partial';
    manifestWarnings: string[];
    totalZipEntries: number;
    ignoredTablesCount: number;
  };
  schemaCheck: {
    compatible: boolean;
    tables: {
      classes: SchemaTableCheck;
      profiles: SchemaTableCheck;
      students: SchemaTableCheck;
    };
  };
  liveBaseline: {
    classesCount: number;
    teacherProfilesCount: number;
    studentProfilesCount: number;
    studentsCount: number;
  };
  summary: {
    backupClassesTotal: number;
    backupProfilesTotal: number;
    backupTeacherProfilesSkipped: number;
    backupStudentProfilesTotal: number;
    backupStudentsTotal: number;
    insertableClasses: number;
    duplicateClasses: number;
    insertableStudentProfiles: number;
    duplicateStudentProfiles: number;
    insertableStudents: number;
    duplicateStudents: number;
    conflictCount: number;
    warningCount: number;
    totalRecordsToInsert: number;
  };
  preview: {
    classes: Array<{
      oldId: number;
      name: string;
      grade: number;
      academicYear: string;
      action: 'insert' | 'duplicate' | 'conflict';
      mappedId: number | null;
      reason: string;
    }>;
    students: Array<{
      oldId: number;
      oldProfileId: number | null;
      oldClassId: number | null;
      username: string;
      fullName: string;
      studentCode: string;
      className: string;
      classGrade: number | null;
      action: 'insert' | 'duplicate' | 'conflict';
      mappedProfileId: number | null;
      mappedClassId: number | null;
      simulatedNewStudentId: number | null;
      reason: string;
    }>;
    skippedTeachers: Array<{ oldId: number | null; fullName: string }>;
    studentsTruncated: boolean;
  };
  conflicts: Array<{
    entity: string;
    backupId: number | string | null;
    label: string;
    reason: string;
  }>;
  warnings: string[];
}

const ACTION_BADGE: Record<'insert' | 'duplicate' | 'conflict', { text: string; cls: string }> = {
  insert: { text: 'قابل درج', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  duplicate: { text: 'تکراری', cls: 'bg-slate-100 text-slate-700 border-slate-200' },
  conflict: { text: 'تعارض / رد', cls: 'bg-rose-100 text-rose-800 border-rose-200' },
};

interface RosterMergeApplyResult {
  operationId: string;
  executedAt: string;
  status: 'success';
  sourceVerification: {
    archiveSha256: string;
    databaseSha256: string;
    manifestVersion: number;
    manifestStatus: string;
    exportedAt: string | null;
  };
  preMergeBackup: {
    folder: string;
    filename: string;
    sizeBytes: number;
    sha256: string;
    downloadUrl: string;
    integrityCheck: string;
  };
  insertedCounts: {
    classes: number;
    studentProfiles: number;
    students: number;
    total: number;
  };
  skippedTeacherProfiles: number;
  postChecks: {
    classesTotal: number;
    studentProfilesTotal: number;
    teacherProfilesTotal: number;
    studentsTotal: number;
    orphanStudentsCount: number;
    foreignKeyViolations: number;
    integrityCheck: string;
    appSettingsPreserved: boolean;
    curriculumChaptersCount: number;
    teacherProfilePreserved: boolean;
  };
}

export const RosterMergePreviewPanel: React.FC<{ onMerged?: () => void }> = ({ onMerged }) => {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [error, setError] = useState('');
  const [report, setReport] = useState<RosterMergePreviewReport | null>(null);
  const [applyResult, setApplyResult] = useState<RosterMergeApplyResult | null>(null);

  const handleRunPreview = async () => {
    if (!selectedFile) return;
    setLoading(true);
    setError('');
    setReport(null);
    setApplyResult(null);
    setConfirmChecked(false);
    try {
      const fd = new FormData();
      fd.append('file', selectedFile);
      const res = await apiFetch<{ report: RosterMergePreviewReport }>(
        '/api/teacher/backups/merge-roster/preview',
        { method: 'POST', body: fd }
      );
      setReport(res.report);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در بررسی پیش‌نمایش بکاپ');
    } finally {
      setLoading(false);
    }
  };

  const isExactApprovedBackup = Boolean(
    report &&
      report.archive.archiveSha256.toLowerCase() === APPROVED_MERGE_SHA256 &&
      report.archive.backupVersion === 3 &&
      report.archive.manifestStatus === 'verified' &&
      report.canProceedWhenApproved &&
      report.summary.insertableClasses === 3 &&
      report.summary.insertableStudentProfiles === 75 &&
      report.summary.insertableStudents === 75 &&
      report.liveBaseline.classesCount === 0 &&
      report.liveBaseline.studentProfilesCount === 0 &&
      report.liveBaseline.studentsCount === 0
  );

  const handleApplyApprovedMerge = async () => {
    if (!selectedFile || !isExactApprovedBackup || !confirmChecked) return;
    setApplying(true);
    setError('');
    try {
      const fd = new FormData();
      fd.append('file', selectedFile);
      fd.append('confirmApprovedMerge', 'true');
      fd.append('expectedArchiveSha256', APPROVED_MERGE_SHA256);
      const res = await apiFetch<{ result: RosterMergeApplyResult }>(
        '/api/teacher/backups/merge-roster/apply',
        { method: 'POST', body: fd }
      );
      setApplyResult(res.result);
      setConfirmChecked(false);
      onMerged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در اجرای ادغام ایمن');
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="rounded-2xl border border-indigo-200 bg-white p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-indigo-700" />
            <h3 className="text-sm font-bold text-slate-900">
              بازیابی ادغامی کلاس‌ها و دانش‌آموزان (فقط پیش‌نمایش / DRY-RUN)
            </h3>
          </div>
          <p className="text-xs text-slate-500 leading-5">
            بررسی امن فایل ZIP قدیمی (مانند <span className="font-mono" dir="ltr">azmoonyar-backup-2026-12-19.zip</span>) صرفاً برای جداول{' '}
            <span className="font-mono" dir="ltr">classes</span>،{' '}
            <span className="font-mono" dir="ltr">profiles (student)</span> و{' '}
            <span className="font-mono" dir="ltr">students</span>.
            پروفایل معلم وارد یا جایگزین نمی‌شود و هیچ داده‌ای در دیتابیس اصلی تغییر نمی‌کند.
          </p>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 text-[11px] font-semibold text-indigo-800">
          <ShieldCheck className="h-3.5 w-3.5" />
          فقط پیش‌نمایش (بدون ثبت نهایی)
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-3.5">
        <label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-800 hover:bg-slate-100">
          <FileArchive className="h-4 w-4 text-indigo-700" />
          <span>{selectedFile ? selectedFile.name : 'انتخاب فایل پشتیبان ZIP'}</span>
          <input
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0] || null;
              setSelectedFile(f);
              setError('');
              setReport(null);
            }}
          />
        </label>

        <button
          type="button"
          disabled={!selectedFile || loading}
          onClick={handleRunPreview}
          className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-indigo-700 px-4 text-xs font-semibold text-white hover:bg-indigo-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Upload className="h-4 w-4" />
          {loading ? 'در حال بررسی امن...' : 'اجرای پیش‌نمایش (DRY-RUN)'}
        </button>

        {selectedFile && (
          <span className="text-xs text-slate-500 tabular-nums">
            حجم فایل: {toPersianDigits(Math.round(selectedFile.size / 1024))} کیلوبایت
          </span>
        )}
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
          <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {report && (
        <div className="space-y-4 pt-1">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-900">
            <div className="flex items-center gap-2 font-semibold">
              <CheckCircle2 className="h-4 w-4 text-emerald-700" />
              <span>
                بررسی پیش‌نمایش کامل شد — هیچ رکوردی در دیتابیس اصلی درج، حذف یا ویرایش نشده است.
              </span>
            </div>
            <span className="text-[11px] text-emerald-800">
              {report.canProceedWhenApproved
                ? 'وضعیت سازگاری: آماده برای تأیید جداگانه معلم'
                : 'وضعیت سازگاری: دارای تعارض یا ناسازگاری Schema'}
            </span>
          </div>

          {/* Summary KPI Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3 text-center">
              <div className="text-lg font-extrabold text-emerald-800 tabular-nums">
                {toPersianDigits(report.summary.insertableClasses)}
              </div>
              <div className="text-[11px] text-slate-600 mt-0.5">کلاس قابل درج</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-center">
              <div className="text-lg font-extrabold text-slate-700 tabular-nums">
                {toPersianDigits(report.summary.duplicateClasses)}
              </div>
              <div className="text-[11px] text-slate-600 mt-0.5">کلاس تکراری</div>
            </div>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3 text-center">
              <div className="text-lg font-extrabold text-emerald-800 tabular-nums">
                {toPersianDigits(report.summary.insertableStudentProfiles)}
              </div>
              <div className="text-[11px] text-slate-600 mt-0.5">پروفایل قابل درج</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-center">
              <div className="text-lg font-extrabold text-slate-700 tabular-nums">
                {toPersianDigits(report.summary.duplicateStudentProfiles)}
              </div>
              <div className="text-[11px] text-slate-600 mt-0.5">پروفایل تکراری</div>
            </div>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3 text-center">
              <div className="text-lg font-extrabold text-emerald-800 tabular-nums">
                {toPersianDigits(report.summary.insertableStudents)}
              </div>
              <div className="text-[11px] text-slate-600 mt-0.5">دانش‌آموز قابل درج</div>
            </div>
            <div
              className={`rounded-xl border p-3 text-center ${
                report.summary.conflictCount > 0
                  ? 'border-rose-200 bg-rose-50'
                  : 'border-slate-200 bg-slate-50'
              }`}
            >
              <div
                className={`text-lg font-extrabold tabular-nums ${
                  report.summary.conflictCount > 0 ? 'text-rose-700' : 'text-slate-700'
                }`}
              >
                {toPersianDigits(report.summary.conflictCount)}
              </div>
              <div className="text-[11px] text-slate-600 mt-0.5">تعارض / ناسازگار</div>
            </div>
            <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-3 text-center">
              <div className="text-lg font-extrabold text-indigo-800 tabular-nums">
                {toPersianDigits(report.summary.totalRecordsToInsert)}
              </div>
              <div className="text-[11px] text-indigo-900 mt-0.5 font-medium">جمع کل قابل درج</div>
            </div>
          </div>

          {/* Archive & Schema Details */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-1.5">
              <div className="font-bold text-slate-800">مشخصات فایل و یکپارچگی</div>
              <div>
                نسخه بکاپ: <span className="font-semibold">{toPersianDigits(report.archive.backupVersion)}</span>
                {' · '}
                وضعیت Manifest:{' '}
                <span className="font-semibold">
                  {report.archive.manifestStatus === 'verified'
                    ? 'تأییدشده'
                    : report.archive.manifestStatus === 'partial'
                    ? 'ناقص/قدیمی'
                    : 'فاقد manifest.json'}
                </span>
              </div>
              {report.archive.exportedAt && (
                <div>تاریخ بکاپ: {formatJalaliDateTime(report.archive.exportedAt)}</div>
              )}
              <div>
                پروفایل معلم نادیده‌گرفته‌شده:{' '}
                <span className="font-semibold">
                  {toPersianDigits(report.summary.backupTeacherProfilesSkipped)}
                </span>{' '}
                (حساب معلم فعلی حفظ می‌شود)
              </div>
              <div>
                سایر جدول‌های نادیده‌گرفته‌شده: {toPersianDigits(report.archive.ignoredTablesCount)} جدول
              </div>
              <div className="font-mono text-[10px] text-slate-500 break-all" dir="ltr">
                ZIP SHA-256: {report.archive.archiveSha256}
              </div>
              <div className="font-mono text-[10px] text-slate-500 break-all" dir="ltr">
                DB SHA-256: {report.archive.databaseSha256}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-1.5">
              <div className="font-bold text-slate-800">بررسی سازگاری Schema</div>
              {(['classes', 'profiles', 'students'] as const).map((tbl) => {
                const info = report.schemaCheck.tables[tbl];
                return (
                  <div key={tbl} className="flex items-center justify-between gap-2">
                    <span className="font-mono" dir="ltr">
                      {tbl} ({toPersianDigits(info.backupRowCount)})
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                        info.compatible
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                          : 'border-rose-200 bg-rose-50 text-rose-700'
                      }`}
                    >
                      {info.compatible ? 'سازگار' : 'ناسازگار'}
                    </span>
                  </div>
                );
              })}
              <div className="pt-1 text-[11px] text-slate-500">
                وضعیت فعلی دیتابیس: {toPersianDigits(report.liveBaseline.classesCount)} کلاس،{' '}
                {toPersianDigits(report.liveBaseline.studentProfilesCount)} پروفایل دانش‌آموز،{' '}
                {toPersianDigits(report.liveBaseline.studentsCount)} رکورد دانش‌آموز
              </div>
            </div>
          </div>

          {/* Warnings & Conflicts */}
          {report.warnings.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 space-y-1 text-xs text-amber-900">
              <div className="flex items-center gap-1.5 font-bold">
                <AlertTriangle className="h-4 w-4" />
                <span>هشدارها ({toPersianDigits(report.warnings.length)})</span>
              </div>
              <ul className="list-disc pr-5 space-y-0.5 text-[11px]">
                {report.warnings.slice(0, 15).map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          {report.conflicts.length > 0 && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 space-y-1.5 text-xs text-rose-900">
              <div className="flex items-center gap-1.5 font-bold">
                <XCircle className="h-4 w-4" />
                <span>موارد تعارض یا ناسازگار ({toPersianDigits(report.conflicts.length)})</span>
              </div>
              <ul className="list-disc pr-5 space-y-0.5 text-[11px] max-h-48 overflow-y-auto">
                {report.conflicts.map((c, idx) => (
                  <li key={idx}>
                    <span className="font-semibold">{c.label}:</span> {c.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Classes Preview Table */}
          {report.preview.classes.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-bold text-slate-800">
                پیش‌نمایش کلاس‌ها و نگاشت شناسه ({toPersianDigits(report.preview.classes.length)})
              </div>
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full text-right text-xs">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      <th className="px-3 py-2">شناسه قدیمی</th>
                      <th className="px-3 py-2">نام کلاس</th>
                      <th className="px-3 py-2">پایه</th>
                      <th className="px-3 py-2">سال تحصیلی</th>
                      <th className="px-3 py-2">شناسه نگاشت‌شده</th>
                      <th className="px-3 py-2">وضعیت</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {report.preview.classes.map((c) => {
                      const badge = ACTION_BADGE[c.action];
                      return (
                        <tr key={c.oldId}>
                          <td className="px-3 py-2 tabular-nums">#{toPersianDigits(c.oldId)}</td>
                          <td className="px-3 py-2 font-medium">{c.name}</td>
                          <td className="px-3 py-2 tabular-nums">{toPersianDigits(c.grade)}</td>
                          <td className="px-3 py-2">{c.academicYear}</td>
                          <td className="px-3 py-2 tabular-nums">
                            {c.mappedId ? `#${toPersianDigits(c.mappedId)}` : '—'}
                          </td>
                          <td className="px-3 py-2">
                            <span className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-semibold ${badge.cls}`}>
                              {badge.text}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Students Preview Table (Zero password/hash displayed) */}
          {report.preview.students.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-bold text-slate-800">
                پیش‌نمایش دانش‌آموزان ({toPersianDigits(report.preview.students.length)}
                {report.preview.studentsTruncated ? ' — محدودشده به ۲۰۰ ردیف اول' : ''})
              </div>
              <div className="max-h-80 overflow-auto rounded-xl border border-slate-200">
                <table className="w-full text-right text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-slate-500">
                    <tr>
                      <th className="px-3 py-2">نام کامل</th>
                      <th className="px-3 py-2">نام کاربری</th>
                      <th className="px-3 py-2">کد دانش‌آموزی</th>
                      <th className="px-3 py-2">کلاس</th>
                      <th className="px-3 py-2">نگاشت شناسه</th>
                      <th className="px-3 py-2">وضعیت</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {report.preview.students.map((s) => {
                      const badge = ACTION_BADGE[s.action];
                      return (
                        <tr key={`${s.oldId}-${s.oldProfileId ?? 'x'}`}>
                          <td className="px-3 py-2 font-medium">{s.fullName || '—'}</td>
                          <td className="px-3 py-2 font-mono text-[11px]" dir="ltr">
                            {s.username || '—'}
                          </td>
                          <td className="px-3 py-2 tabular-nums">{s.studentCode || '—'}</td>
                          <td className="px-3 py-2">{s.className || '—'}</td>
                          <td className="px-3 py-2 tabular-nums text-[11px]">
                            {s.mappedProfileId && s.mappedClassId
                              ? `پروفایل #${toPersianDigits(s.mappedProfileId)} / کلاس #${toPersianDigits(s.mappedClassId)}`
                              : '—'}
                          </td>
                          <td className="px-3 py-2">
                            <span className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-semibold ${badge.cls}`}>
                              {badge.text}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {isExactApprovedBackup && !applyResult && (
            <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 space-y-3">
              <div className="text-xs font-bold text-emerald-900">
                تطابق کامل با بکاپ تأییدشده ۲۸ آذر ۱۴۰۵ — آماده اجرای ادغام اتمیک
              </div>
              <p className="text-[11px] text-emerald-900 leading-5">
                پیش از درج هرگونه رکورد، ابتدا یک بکاپ کامل و قابل دانلود (WAL-safe) از دیتابیس فعلی گرفته و با SHA-256 و{' '}
                <span className="font-mono" dir="ltr">integrity_check</span> تأیید می‌شود؛ سپس در یک تراکنش اتمیک فقط{' '}
                <strong>۳ کلاس، ۷۵ پروفایل دانش‌آموز و ۷۵ رکورد دانش‌آموز</strong> درج می‌شوند. حساب معلم، تنظیمات و فصل‌های درسی دست‌نخورده می‌مانند.
              </p>
              <label className="flex items-center gap-2 text-xs text-emerald-950 cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmChecked}
                  onChange={(e) => setConfirmChecked(e.target.checked)}
                  className="h-4 w-4 accent-emerald-700"
                />
                <span>
                  مشخصات پیش‌نمایش را بررسی کردم و اجرای ادغام ایمن فقط برای ۳ کلاس و ۷۵ دانش‌آموز را تأیید می‌کنم.
                </span>
              </label>
              <button
                type="button"
                disabled={!confirmChecked || applying}
                onClick={handleApplyApprovedMerge}
                className="inline-flex h-10 items-center gap-2 rounded-xl bg-emerald-700 px-5 text-xs font-bold text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <ShieldCheck className="h-4 w-4" />
                {applying ? 'در حال تهیه بکاپ و اجرای ادغام اتمیک...' : 'تأیید نهایی و اجرای ادغام ایمن'}
              </button>
            </div>
          )}

          {applyResult && (
            <div className="rounded-xl border border-emerald-400 bg-emerald-50 p-4 space-y-2.5 text-xs text-emerald-950">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-bold text-emerald-900">
                  <CheckCircle2 className="h-4 w-4" />
                  <span>ادغام با موفقیت کامل و اتمیک انجام شد</span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    downloadAuthorizedFile(
                      applyResult.preMergeBackup.downloadUrl,
                      applyResult.preMergeBackup.filename
                    )
                  }
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-700 px-3 text-[11px] font-semibold text-white hover:bg-emerald-800"
                >
                  <Download className="h-3.5 w-3.5" />
                  دانلود بکاپ پیش از ادغام
                </button>
              </div>
              <div>
                درج‌شده: {toPersianDigits(applyResult.insertedCounts.classes)} کلاس،{' '}
                {toPersianDigits(applyResult.insertedCounts.studentProfiles)} پروفایل دانش‌آموز،{' '}
                {toPersianDigits(applyResult.insertedCounts.students)} رکورد دانش‌آموز
                {' · '}
                جمع کل: {toPersianDigits(applyResult.insertedCounts.total)} رکورد
              </div>
              <div>
                بررسی‌های پس از ادغام: Foreign Key خطا ={' '}
                {toPersianDigits(applyResult.postChecks.foreignKeyViolations)}، رکورد یتیم ={' '}
                {toPersianDigits(applyResult.postChecks.orphanStudentsCount)}،{' '}
                <span className="font-mono" dir="ltr">integrity_check: {applyResult.postChecks.integrityCheck}</span>
                {' · '}
                حساب معلم و تنظیمات حفظ شدند:{' '}
                {applyResult.postChecks.teacherProfilePreserved && applyResult.postChecks.appSettingsPreserved
                  ? 'بله'
                  : 'خیر'}
              </div>
              <div className="font-mono text-[10px] text-emerald-800 break-all" dir="ltr">
                Operation ID: {applyResult.operationId}
              </div>
              <div className="font-mono text-[10px] text-emerald-800 break-all" dir="ltr">
                Pre-merge Backup SHA-256: {applyResult.preMergeBackup.sha256}
              </div>
            </div>
          )}

          {!isExactApprovedBackup && !applyResult && (
            <div className="rounded-xl border border-indigo-100 bg-indigo-50/50 p-3 text-[11px] text-indigo-900">
              دکمه اجرای ادغام تنها زمانی فعال می‌شود که فایل بارگذاری‌شده دقیقاً دارای هش تأییدشده، Manifest نسخه ۳ تأییدشده، ۳ کلاس، ۷۵ دانش‌آموز و صفر تعارض باشد.
              هیچ رمز عبور یا <span className="font-mono" dir="ltr">password_hash</span> در این گزارش نمایش داده نمی‌شود.
            </div>
          )}
        </div>
      )}
    </div>
  );
};
