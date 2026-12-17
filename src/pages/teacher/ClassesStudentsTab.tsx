import {
  Archive,
  CheckCircle2,
  Edit3,
  FileSpreadsheet,
  KeyRound,
  Plus,
  Search,
  Trash2,
  Upload,
  UserCheck,
  UserX,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import * as XLSX from 'xlsx';
import { apiFetch } from '../../utils/api';
import { toPersianDigits } from '../../utils/persian';

export interface ClassItem {
  id: number;
  name: string;
  grade: 7 | 8 | 9;
  academic_year: string;
  is_archived: number;
  student_count: number;
  active_student_count: number;
}

export interface StudentItem {
  id: number;
  profile_id: number;
  class_id: number | null;
  class_name: string | null;
  grade: number | null;
  student_code: string;
  username: string;
  full_name: string;
  is_active: number;
  must_change_password: number;
}

interface ExcelPreviewRow {
  rowNumber: number;
  fullName: string;
  studentCode: string;
  username: string;
  password: string;
  classId: number | null;
  className: string;
  errors: string[];
  isValid: boolean;
}

export const ClassesStudentsTab: React.FC = () => {
  const [classes, setClasses] = useState<ClassItem[]>([]);
  const [students, setStudents] = useState<StudentItem[]>([]);
  const [showArchivedClasses, setShowArchivedClasses] = useState(false);

  const [filterClassId, setFilterClassId] = useState<string>('all');
  const [filterGrade, setFilterGrade] = useState<string>('all');
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Class modal
  const [classModalOpen, setClassModalOpen] = useState(false);
  const [editingClass, setEditingClass] = useState<ClassItem | null>(null);
  const [className, setClassName] = useState('');
  const [classGrade, setClassGrade] = useState<7 | 8 | 9>(7);
  const [classYear, setClassYear] = useState('۱۴۰۵-۱۴۰۶');

  // Student modal
  const [studentModalOpen, setStudentModalOpen] = useState(false);
  const [editingStudent, setEditingStudent] = useState<StudentItem | null>(null);
  const [stuFullName, setStuFullName] = useState('');
  const [stuUsername, setStuUsername] = useState('');
  const [stuPassword, setStuPassword] = useState('');
  const [stuClassId, setStuClassId] = useState<number>(0);
  const [stuCode, setStuCode] = useState('');
  const [stuActive, setStuActive] = useState(true);

  // Reset password modal
  const [resetTarget, setResetTarget] = useState<StudentItem | null>(null);
  const [resetNewPass, setResetNewPass] = useState('');

  // Excel import modal
  const [importOpen, setImportOpen] = useState(false);
  const [importDefaultClassId, setImportDefaultClassId] = useState<number>(0);
  const [importPreview, setImportPreview] = useState<{
    totalRows: number;
    validCount: number;
    errorCount: number;
    rows: ExcelPreviewRow[];
  } | null>(null);
  const [importedCreds, setImportedCreds] = useState<
    Array<{ fullName: string; username: string; password: string }>
  >([]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (filterClassId !== 'all') params.set('classId', filterClassId);
      if (filterGrade !== 'all') params.set('grade', filterGrade);
      if (filterStatus !== 'all') params.set('status', filterStatus);
      if (searchQuery.trim()) params.set('q', searchQuery.trim());

      const [clsRes, stuRes] = await Promise.all([
        apiFetch<{ classes: ClassItem[] }>(
          `/api/teacher/classes?archived=${showArchivedClasses ? '1' : '0'}`
        ),
        apiFetch<{ students: StudentItem[] }>(`/api/teacher/students?${params.toString()}`),
      ]);
      setClasses(clsRes.classes);
      setStudents(stuRes.students);
      if (clsRes.classes.length > 0 && !stuClassId) {
        setStuClassId(clsRes.classes[0].id);
        setImportDefaultClassId(clsRes.classes[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در بارگذاری کلاس‌ها');
    } finally {
      setLoading(false);
    }
  }, [filterClassId, filterGrade, filterStatus, searchQuery, showArchivedClasses, stuClassId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const openNewClass = () => {
    setEditingClass(null);
    setClassName('');
    setClassGrade(7);
    setClassYear('۱۴۰۵-۱۴۰۶');
    setClassModalOpen(true);
  };

  const openEditClass = (c: ClassItem) => {
    setEditingClass(c);
    setClassName(c.name);
    setClassGrade(c.grade);
    setClassYear(c.academic_year);
    setClassModalOpen(true);
  };

  const saveClass = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      if (editingClass) {
        await apiFetch(`/api/teacher/classes/${editingClass.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: className,
            grade: classGrade,
            academicYear: classYear,
            isArchived: Boolean(editingClass.is_archived),
          }),
        });
        setNotice('کلاس با موفقیت ویرایش شد.');
      } else {
        await apiFetch('/api/teacher/classes', {
          method: 'POST',
          body: JSON.stringify({
            name: className,
            grade: classGrade,
            academicYear: classYear,
          }),
        });
        setNotice('کلاس جدید ایجاد شد.');
      }
      setClassModalOpen(false);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ذخیره کلاس');
    }
  };

  const toggleArchiveClass = async (c: ClassItem) => {
    await apiFetch(`/api/teacher/classes/${c.id}`, {
      method: 'PUT',
      body: JSON.stringify({
        name: c.name,
        grade: c.grade,
        academicYear: c.academic_year,
        isArchived: !c.is_archived,
      }),
    });
    loadData();
  };

  const openNewStudent = () => {
    setEditingStudent(null);
    setStuFullName('');
    setStuUsername('');
    setStuPassword('');
    setStuCode('');
    setStuActive(true);
    setStuClassId(classes.find((c) => !c.is_archived)?.id || 0);
    setStudentModalOpen(true);
  };

  const openEditStudent = (s: StudentItem) => {
    setEditingStudent(s);
    setStuFullName(s.full_name);
    setStuUsername(s.username);
    setStuCode(s.student_code);
    setStuClassId(s.class_id || 0);
    setStuActive(Boolean(s.is_active));
    setStudentModalOpen(true);
  };

  const saveStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      if (editingStudent) {
        await apiFetch(`/api/teacher/students/${editingStudent.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            fullName: stuFullName,
            classId: stuClassId || null,
            studentCode: stuCode,
            isActive: stuActive,
          }),
        });
        setNotice('مشخصات دانش‌آموز به‌روزرسانی شد.');
      } else {
        await apiFetch('/api/teacher/students', {
          method: 'POST',
          body: JSON.stringify({
            fullName: stuFullName,
            username: stuUsername,
            password: stuPassword,
            classId: stuClassId,
            studentCode: stuCode,
          }),
        });
        setNotice('حساب دانش‌آموز با موفقیت ایجاد شد.');
      }
      setStudentModalOpen(false);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ثبت دانش‌آموز');
    }
  };

  const toggleStudentActive = async (s: StudentItem) => {
    await apiFetch(`/api/teacher/students/${s.id}`, {
      method: 'PUT',
      body: JSON.stringify({
        fullName: s.full_name,
        classId: s.class_id,
        studentCode: s.student_code,
        isActive: !s.is_active,
      }),
    });
    loadData();
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    try {
      await apiFetch(`/api/teacher/students/${resetTarget.id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ newPassword: resetNewPass }),
      });
      setNotice(`رمز عبور جدید برای «${resetTarget.full_name}» ثبت شد.`);
      setResetTarget(null);
      setResetNewPass('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در بازنشانی رمز');
    }
  };

  const deleteStudent = async (s: StudentItem) => {
    await apiFetch(`/api/teacher/students/${s.id}`, { method: 'DELETE' });
    setNotice(`حساب «${s.full_name}» حذف شد.`);
    loadData();
  };

  const handleExcelUpload = async (file: File) => {
    setError('');
    setImportPreview(null);
    setImportedCreds([]);
    const fd = new FormData();
    fd.append('file', file);
    if (importDefaultClassId) fd.append('defaultClassId', String(importDefaultClassId));

    try {
      const res = await apiFetch<{
        totalRows: number;
        validCount: number;
        errorCount: number;
        rows: ExcelPreviewRow[];
      }>('/api/teacher/students/import-preview', {
        method: 'POST',
        body: fd,
      });
      setImportPreview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در خواندن فایل اکسل');
    }
  };

  const confirmExcelImport = async () => {
    if (!importPreview) return;
    const validRows = importPreview.rows.filter((r) => r.isValid && r.classId);
    if (validRows.length === 0) return;

    try {
      const res = await apiFetch<{
        count: number;
        created: Array<{ fullName: string; username: string; password: string }>;
      }>('/api/teacher/students/import-confirm', {
        method: 'POST',
        body: JSON.stringify({
          rows: validRows.map((r) => ({
            fullName: r.fullName,
            studentCode: r.studentCode,
            username: r.username,
            password: r.password,
            classId: r.classId!,
          })),
        }),
      });
      setImportedCreds(res.created);
      setImportPreview(null);
      setNotice(`${toPersianDigits(res.count)} دانش‌آموز با موفقیت ثبت شدند.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ثبت گروهی');
    }
  };

  const downloadSampleExcel = () => {
    const sample = [
      { 'نام و نام خانوادگی': 'علی رضایی', 'کد دانش‌آموزی': '102030', 'نام کاربری': 'ali_rezaei', 'رمز عبور': '123456', 'کلاس': classes[0]?.name || 'هفتم الف' },
      { 'نام و نام خانوادگی': 'سارا کریمی', 'کد دانش‌آموزی': '102031', 'نام کاربری': '', 'رمز عبور': '', 'کلاس': classes[0]?.name || 'هفتم الف' },
    ];
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(sample);
    XLSX.utils.book_append_sheet(wb, ws, 'دانش‌آموزان');
    XLSX.writeFile(wb, 'sample-students.xlsx');
  };

  const downloadCreatedCredsExcel = () => {
    const rows = importedCreds.map((c) => ({
      'نام و نام خانوادگی': c.fullName,
      'نام کاربری': c.username,
      'رمز عبور اولیه': c.password,
    }));
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, 'اطلاعات ورود');
    XLSX.writeFile(wb, 'student-credentials.xlsx');
  };

  return (
    <div className="space-y-6">
      {notice && (
        <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice('')} className="text-xs font-semibold underline">
            بستن
          </button>
        </div>
      )}
      {error && (
        <div className="flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} className="text-xs font-semibold underline">
            بستن
          </button>
        </div>
      )}

      {/* Classes Section */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div>
            <h2 className="text-base font-bold text-slate-900">کلاس‌های ریاضی</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              ساخت، ویرایش و مدیریت کلاس‌های پایه‌های هفتم، هشتم و نهم
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowArchivedClasses((v) => !v)}
              className="min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              {showArchivedClasses ? 'مخفی کردن آرشیو' : 'نمایش آرشیو'}
            </button>
            <button
              type="button"
              onClick={openNewClass}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-blue-700 px-4 text-xs font-semibold text-white hover:bg-blue-800"
            >
              <Plus className="h-4 w-4" />
              کلاس جدید
            </button>
          </div>
        </div>

        {classes.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-500">
            هنوز کلاسی تعریف نشده است. برای شروع دکمه «کلاس جدید» را بزنید.
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {classes.map((c) => (
              <div
                key={c.id}
                className={`rounded-xl border p-4 transition ${
                  c.is_archived ? 'border-slate-200 bg-slate-50 opacity-75' : 'border-slate-200 bg-white'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">{c.name}</h3>
                    <div className="mt-1 flex items-center gap-2 text-xs text-slate-500">
                      <span>پایه {toPersianDigits(c.grade)}</span>
                      <span>·</span>
                      <span>سال {toPersianDigits(c.academic_year)}</span>
                      <span>·</span>
                      <span className="tabular-nums">{toPersianDigits(c.student_count)} دانش‌آموز</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openEditClass(c)}
                      title="ویرایش کلاس"
                      className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                    >
                      <Edit3 className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleArchiveClass(c)}
                      title={c.is_archived ? 'خروج از آرشیو' : 'آرشیو کلاس'}
                      className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                    >
                      <Archive className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Students Section */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div>
            <h2 className="text-base font-bold text-slate-900">فهرست دانش‌آموزان</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              افزودن تکی یا گروهی با اکسل، انتقال بین کلاس‌ها و مدیریت حساب کاربری بدون نیاز به ایمیل
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setImportOpen(true);
                setImportPreview(null);
                setImportedCreds([]);
              }}
              disabled={classes.length === 0}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
            >
              <FileSpreadsheet className="h-4 w-4 text-emerald-700" />
              ورود گروهی از اکسل
            </button>
            <button
              type="button"
              onClick={openNewStudent}
              disabled={classes.length === 0}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-blue-700 px-4 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
            >
              <Plus className="h-4 w-4" />
              افزودن دانش‌آموز
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="pointer-events-none absolute right-3 top-3 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="جست‌وجوی نام، نام کاربری یا کد دانش‌آموزی..."
              className="h-10 w-full rounded-xl border border-slate-300 bg-white pr-9 pl-3 text-xs focus:border-blue-600 focus:outline-none"
            />
          </div>

          <select
            value={filterGrade}
            onChange={(e) => setFilterGrade(e.target.value)}
            className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-xs"
          >
            <option value="all">همه پایه‌ها</option>
            <option value="7">پایه هفتم</option>
            <option value="8">پایه هشتم</option>
            <option value="9">پایه نهم</option>
          </select>

          <select
            value={filterClassId}
            onChange={(e) => setFilterClassId(e.target.value)}
            className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-xs"
          >
            <option value="all">همه کلاس‌ها</option>
            {classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>

          <select
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
            className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-xs"
          >
            <option value="all">همه وضعیت‌ها</option>
            <option value="active">فقط فعال</option>
            <option value="inactive">غیرفعال</option>
          </select>
        </div>

        {/* Students Table */}
        <div className="mt-4 overflow-x-auto">
          {loading ? (
            <div className="py-10 text-center text-sm text-slate-500">در حال بارگذاری...</div>
          ) : students.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-500">
              دانش‌آموزی با این فیلتر یافت نشد.
            </div>
          ) : (
            <table className="w-full text-right text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-3 px-2 font-semibold">نام و نام خانوادگی</th>
                  <th className="py-3 px-2 font-semibold">نام کاربری</th>
                  <th className="py-3 px-2 font-semibold">کلاس / پایه</th>
                  <th className="py-3 px-2 font-semibold">کد دانش‌آموزی</th>
                  <th className="py-3 px-2 font-semibold">وضعیت حساب</th>
                  <th className="py-3 px-2 font-semibold text-left">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {students.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-2 font-semibold text-slate-900">{s.full_name}</td>
                    <td className="py-3 px-2 font-mono text-slate-700" dir="ltr">
                      {s.username}
                    </td>
                    <td className="py-3 px-2 text-slate-600">
                      {s.class_name ? `${s.class_name} · پایه ${toPersianDigits(s.grade)}` : 'بدون کلاس'}
                    </td>
                    <td className="py-3 px-2 tabular-nums text-slate-600">
                      {s.student_code ? toPersianDigits(s.student_code) : '—'}
                    </td>
                    <td className="py-3 px-2">
                      {s.is_active ? (
                        <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                          <UserCheck className="h-3.5 w-3.5" />
                          فعال
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-medium text-rose-700">
                          <UserX className="h-3.5 w-3.5" />
                          غیرفعال
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-2">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => openEditStudent(s)}
                          title="ویرایش / انتقال کلاس"
                          className="h-8 rounded-lg border border-slate-200 px-2.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                        >
                          ویرایش
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setResetTarget(s);
                            setResetNewPass('');
                          }}
                          title="بازنشانی رمز عبور"
                          className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100"
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleStudentActive(s)}
                          title={s.is_active ? 'غیرفعال کردن' : 'فعال کردن'}
                          className="h-8 rounded-lg border border-slate-200 px-2 text-[11px] text-slate-700 hover:bg-slate-100"
                        >
                          {s.is_active ? 'تعلیق' : 'فعال‌سازی'}
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteStudent(s)}
                          title="حذف حساب"
                          className="flex h-8 w-8 items-center justify-center rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {/* Class Modal */}
      {classModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={saveClass}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-4"
          >
            <h3 className="text-base font-bold text-slate-900">
              {editingClass ? 'ویرایش کلاس' : 'ایجاد کلاس جدید'}
            </h3>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">نام کلاس</label>
              <input
                type="text"
                required
                value={className}
                onChange={(e) => setClassName(e.target.value)}
                placeholder="مثلاً: هفتم الف"
                className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">پایه تحصیلی</label>
                <select
                  value={classGrade}
                  onChange={(e) => setClassGrade(Number(e.target.value) as 7 | 8 | 9)}
                  className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                >
                  <option value={7}>هفتم</option>
                  <option value={8}>هشتم</option>
                  <option value={9}>نهم</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">سال تحصیلی</label>
                <input
                  type="text"
                  required
                  value={classYear}
                  onChange={(e) => setClassYear(e.target.value)}
                  className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm"
                />
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setClassModalOpen(false)}
                className="h-10 rounded-xl border border-slate-300 px-4 text-xs font-medium text-slate-700"
              >
                انصراف
              </button>
              <button
                type="submit"
                className="h-10 rounded-xl bg-blue-700 px-5 text-xs font-semibold text-white hover:bg-blue-800"
              >
                ذخیره
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Student Modal */}
      {studentModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={saveStudent}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-3.5"
          >
            <h3 className="text-base font-bold text-slate-900">
              {editingStudent ? 'ویرایش و انتقال دانش‌آموز' : 'ایجاد حساب دانش‌آموز جدید'}
            </h3>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">نام و نام خانوادگی</label>
              <input
                type="text"
                required
                value={stuFullName}
                onChange={(e) => setStuFullName(e.target.value)}
                className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>

            {!editingStudent && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">نام کاربری</label>
                  <input
                    type="text"
                    required
                    dir="ltr"
                    value={stuUsername}
                    onChange={(e) => setStuUsername(e.target.value)}
                    placeholder="ali_1405"
                    className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm text-left"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">رمز اولیه</label>
                  <input
                    type="text"
                    required
                    dir="ltr"
                    value={stuPassword}
                    onChange={(e) => setStuPassword(e.target.value)}
                    placeholder="123456"
                    className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm text-left"
                  />
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">کلاس</label>
                <select
                  value={stuClassId}
                  onChange={(e) => setStuClassId(Number(e.target.value))}
                  className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                >
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} (پایه {toPersianDigits(c.grade)})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">کد دانش‌آموزی (اختیاری)</label>
                <input
                  type="text"
                  dir="ltr"
                  value={stuCode}
                  onChange={(e) => setStuCode(e.target.value)}
                  className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm text-left"
                />
              </div>
            </div>

            {editingStudent && (
              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 pt-1">
                <input
                  type="checkbox"
                  checked={stuActive}
                  onChange={(e) => setStuActive(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300"
                />
                حساب کاربری دانش‌آموز فعال باشد
              </label>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setStudentModalOpen(false)}
                className="h-10 rounded-xl border border-slate-300 px-4 text-xs font-medium text-slate-700"
              >
                انصراف
              </button>
              <button
                type="submit"
                className="h-10 rounded-xl bg-blue-700 px-5 text-xs font-semibold text-white hover:bg-blue-800"
              >
                ذخیره
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Reset Password Modal */}
      {resetTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleResetPassword}
            className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-4"
          >
            <h3 className="text-base font-bold text-slate-900">
              بازنشانی رمز عبور: {resetTarget.full_name}
            </h3>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">رمز عبور جدید (حداقل ۴ کاراکتر)</label>
              <input
                type="text"
                required
                dir="ltr"
                value={resetNewPass}
                onChange={(e) => setResetNewPass(e.target.value)}
                className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm text-left"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                className="h-10 rounded-xl border border-slate-300 px-4 text-xs font-medium text-slate-700"
              >
                انصراف
              </button>
              <button
                type="submit"
                className="h-10 rounded-xl bg-blue-700 px-5 text-xs font-semibold text-white"
              >
                ثبت رمز جدید
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Excel Import Modal */}
      {importOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-bold text-slate-900">ورود گروهی دانش‌آموزان از فایل اکسل</h3>
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="text-xs font-semibold text-slate-500 hover:text-slate-800"
              >
                بستن
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
              <div className="space-y-1">
                <p className="font-semibold text-slate-800">
                  ستون‌های پیشنهادی اکسل: نام و نام خانوادگی، کد دانش‌آموزی، نام کاربری، رمز عبور، کلاس
                </p>
                <p className="text-slate-500">
                  اگر نام کاربری یا رمز عبور خالی باشد، سیستم به‌صورت خودکار می‌سازد.
                </p>
              </div>
              <button
                type="button"
                onClick={downloadSampleExcel}
                className="h-9 rounded-lg border border-slate-300 bg-white px-3 font-medium text-slate-800 hover:bg-slate-100"
              >
                دانلود فایل نمونه اکسل
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">کلاس پیش‌فرض (در صورت نبود ستون کلاس)</label>
                <select
                  value={importDefaultClassId}
                  onChange={(e) => setImportDefaultClassId(Number(e.target.value))}
                  className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs"
                >
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} (پایه {toPersianDigits(c.grade)})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">انتخاب فایل اکسل (.xlsx / .xls / .csv)</label>
                <label className="flex h-10 cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-blue-400 bg-blue-50/60 px-3 text-xs font-semibold text-blue-800 hover:bg-blue-50">
                  <Upload className="h-4 w-4" />
                  <span>انتخاب فایل و بررسی اعتبار</span>
                  <input
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleExcelUpload(f);
                    }}
                  />
                </label>
              </div>
            </div>

            {importPreview && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-4 text-xs font-semibold">
                  <span>کل سطرها: {toPersianDigits(importPreview.totalRows)}</span>
                  <span className="text-emerald-700">معتبر: {toPersianDigits(importPreview.validCount)}</span>
                  <span className="text-rose-700">دارای خطا: {toPersianDigits(importPreview.errorCount)}</span>
                </div>

                <div className="max-h-72 overflow-y-auto rounded-xl border border-slate-200">
                  <table className="w-full text-right text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200">
                      <tr>
                        <th className="p-2">ردیف</th>
                        <th className="p-2">نام</th>
                        <th className="p-2">نام کاربری</th>
                        <th className="p-2">رمز</th>
                        <th className="p-2">کلاس</th>
                        <th className="p-2">وضعیت اعتبارسنجی</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {importPreview.rows.map((r) => (
                        <tr key={r.rowNumber} className={r.isValid ? '' : 'bg-rose-50/60'}>
                          <td className="p-2 tabular-nums">{toPersianDigits(r.rowNumber)}</td>
                          <td className="p-2 font-medium">{r.fullName || '—'}</td>
                          <td className="p-2 font-mono" dir="ltr">{r.username}</td>
                          <td className="p-2 font-mono" dir="ltr">{r.password}</td>
                          <td className="p-2">{r.className}</td>
                          <td className="p-2">
                            {r.isValid ? (
                              <span className="text-emerald-700 font-medium">آماده ثبت</span>
                            ) : (
                              <span className="text-rose-700">{r.errors.join(' · ')}</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={confirmExcelImport}
                    disabled={importPreview.validCount === 0}
                    className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-blue-700 px-5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    ثبت نهایی {toPersianDigits(importPreview.validCount)} ردیف معتبر
                  </button>
                </div>
              </div>
            )}

            {importedCreds.length > 0 && (
              <div className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-bold text-emerald-900">
                    اطلاعات ورود ایجادشده ({toPersianDigits(importedCreds.length)} دانش‌آموز)
                  </h4>
                  <button
                    type="button"
                    onClick={downloadCreatedCredsExcel}
                    className="h-9 rounded-lg bg-emerald-700 px-3 text-xs font-semibold text-white hover:bg-emerald-800"
                  >
                    دانلود اکسل نام کاربری و رمزها
                  </button>
                </div>
                <div className="max-h-56 overflow-y-auto rounded-lg bg-white border border-emerald-200">
                  <table className="w-full text-right text-xs">
                    <thead className="bg-emerald-50/70 border-b border-emerald-100">
                      <tr>
                        <th className="p-2">نام</th>
                        <th className="p-2">نام کاربری</th>
                        <th className="p-2">رمز اولیه</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {importedCreds.map((c) => (
                        <tr key={c.username}>
                          <td className="p-2 font-medium">{c.fullName}</td>
                          <td className="p-2 font-mono" dir="ltr">{c.username}</td>
                          <td className="p-2 font-mono" dir="ltr">{c.password}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
