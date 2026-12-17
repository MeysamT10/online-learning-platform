import {
  BellRing,
  CheckCircle2,
  Clock,
  CopyPlus,
  Eye,
  MonitorCheck,
  Plus,
  RefreshCw,
  Send,
  Shuffle,
  Trash2,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { JalaliDateTimeInput } from '../../components/JalaliDateTimeInput';
import { MathRenderer } from '../../components/MathRenderer';
import { apiFetch } from '../../utils/api';
import {
  EXAM_STATUS_LABELS,
  formatJalaliDateTime,
  MATH_CHAPTERS_BY_GRADE,
  QUESTION_TYPE_LABELS,
  toPersianDigits,
} from '../../utils/persian';
import { ClassItem } from './ClassesStudentsTab';
import { QuestionItem } from './QuestionBankTab';

export interface ExamItem {
  id: number;
  title: string;
  grade: 7 | 8 | 9;
  class_id: number;
  class_name: string;
  lesson: string;
  chapters_json: string;
  start_at: string;
  end_at: string;
  is_timed: number;
  duration_minutes: number | null;
  total_points: number;
  access_code: string;
  max_attempts: number;
  status: string;
  shuffle_questions: number;
  shuffle_options: number;
  enable_variants: number;
  variant_count: number;
  is_makeup: number;
  question_count: number;
  submitted_count: number;
  active_count: number;
  class_student_count: number;
}

interface MonitorRow {
  studentId: number;
  fullName: string;
  username: string;
  studentCode: string;
  liveState: 'absent' | 'in_progress' | 'disconnected' | 'submitted' | 'reopened';
  sessionId: number | null;
  versionCode: string;
  attemptNumber: number;
  startedAt: string | null;
  submittedAt: string | null;
  extraMinutes: number;
  leaveCount: number;
  answeredCount: number;
}

export const ExamsTab: React.FC<{
  preselectedQuestionIds?: number[];
  onClearPreselected?: () => void;
  onOpenGrading?: (examId: number) => void;
}> = ({ preselectedQuestionIds = [], onClearPreselected, onOpenGrading }) => {
  const [exams, setExams] = useState<ExamItem[]>([]);
  const [classes, setClasses] = useState<ClassItem[]>([]);
  const [bankQuestions, setBankQuestions] = useState<QuestionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Exam builder modal
  const [builderOpen, setBuilderOpen] = useState(false);
  const [editingExamId, setEditingExamId] = useState<number | null>(null);
  const [title, setTitle] = useState('');
  const [grade, setGrade] = useState<7 | 8 | 9>(7);
  const [classId, setClassId] = useState<number>(0);
  const [chapters, setChapters] = useState<string[]>([]);
  const [startAt, setStartAt] = useState(new Date().toISOString());
  const [endAt, setEndAt] = useState(new Date(Date.now() + 2 * 3600 * 1000).toISOString());
  const [isTimed, setIsTimed] = useState(true);
  const [durationMinutes, setDurationMinutes] = useState(45);
  const [accessCode, setAccessCode] = useState('1405');
  const [maxAttempts, setMaxAttempts] = useState(1);
  const [shuffleQuestions, setShuffleQuestions] = useState(true);
  const [shuffleOptions, setShuffleOptions] = useState(true);
  const [enableVariants, setEnableVariants] = useState(false);
  const [variantCount, setVariantCount] = useState(2);
  const [selectedQs, setSelectedQs] = useState<Array<{ questionId: number; points: number }>>([]);

  // Variants preview modal
  const [variantsModalExam, setVariantsModalExam] = useState<ExamItem | null>(null);
  const [variantsList, setVariantsList] = useState<
    Array<{ versionCode: string; payload: Array<{ examQuestionId: number; promptHtml: string; points: number; options?: Array<{ label: string; isCorrect?: boolean }>; correctAnswer?: string }> }>
  >([]);

  // Monitor modal
  const [monitorExam, setMonitorExam] = useState<ExamItem | null>(null);
  const [roster, setRoster] = useState<MonitorRow[]>([]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [exRes, clRes, qRes] = await Promise.all([
        apiFetch<{ exams: ExamItem[] }>('/api/teacher/exams'),
        apiFetch<{ classes: ClassItem[] }>('/api/teacher/classes'),
        apiFetch<{ questions: QuestionItem[] }>('/api/teacher/questions'),
      ]);
      setExams(exRes.exams);
      setClasses(clRes.classes);
      setBankQuestions(qRes.questions);
      if (clRes.classes.length > 0 && !classId) {
        setClassId(clRes.classes[0].id);
        setGrade(clRes.classes[0].grade);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در بارگذاری آزمون‌ها');
    } finally {
      setLoading(false);
    }
  }, [classId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Open builder automatically when preselected questions arrive from Question Bank
  useEffect(() => {
    if (preselectedQuestionIds.length > 0 && bankQuestions.length > 0) {
      const matched = preselectedQuestionIds
        .map((qid) => bankQuestions.find((q) => q.id === qid))
        .filter(Boolean) as QuestionItem[];
      if (matched.length > 0) {
        setEditingExamId(null);
        setTitle('');
        setGrade(matched[0].grade);
        const matchingClass = classes.find((c) => c.grade === matched[0].grade) || classes[0];
        if (matchingClass) setClassId(matchingClass.id);
        setSelectedQs(matched.map((q) => ({ questionId: q.id, points: q.defaultPoints })));
        setBuilderOpen(true);
        onClearPreselected?.();
      }
    }
  }, [preselectedQuestionIds, bankQuestions, classes, onClearPreselected]);

  const openNewExam = () => {
    setEditingExamId(null);
    setTitle('');
    const firstCls = classes[0];
    if (firstCls) {
      setClassId(firstCls.id);
      setGrade(firstCls.grade);
    }
    setChapters([]);
    setStartAt(new Date().toISOString());
    setEndAt(new Date(Date.now() + 2 * 3600 * 1000).toISOString());
    setIsTimed(true);
    setDurationMinutes(45);
    setAccessCode(String(1000 + Math.floor(Math.random() * 8999)));
    setMaxAttempts(1);
    setShuffleQuestions(true);
    setShuffleOptions(true);
    setEnableVariants(false);
    setVariantCount(2);
    setSelectedQs([]);
    setBuilderOpen(true);
  };

  const openEditExam = async (exam: ExamItem) => {
    const details = await apiFetch<{
      exam: ExamItem;
      questions: Array<{ id: number; points: number }>;
    }>(`/api/teacher/exams/${exam.id}`);
    setEditingExamId(exam.id);
    setTitle(exam.title);
    setGrade(exam.grade);
    setClassId(exam.class_id);
    setChapters(JSON.parse(exam.chapters_json || '[]'));
    setStartAt(exam.start_at);
    setEndAt(exam.end_at);
    setIsTimed(Boolean(exam.is_timed));
    setDurationMinutes(exam.duration_minutes || 45);
    setAccessCode(exam.access_code);
    setMaxAttempts(exam.max_attempts);
    setShuffleQuestions(Boolean(exam.shuffle_questions));
    setShuffleOptions(Boolean(exam.shuffle_options));
    setEnableVariants(Boolean(exam.enable_variants));
    setVariantCount(exam.variant_count || 2);
    setSelectedQs(details.questions.map((q) => ({ questionId: q.id, points: q.points })));
    setBuilderOpen(true);
  };

  const saveExam = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (selectedQs.length === 0) {
      setError('حداقل یک سؤال از بانک انتخاب کنید.');
      return;
    }

    const totalPoints = selectedQs.reduce((s, q) => s + q.points, 0);
    const body = {
      title,
      grade,
      classId,
      lesson: 'ریاضی',
      chapters,
      topics: [],
      startAt,
      endAt,
      isTimed,
      durationMinutes: isTimed ? durationMinutes : null,
      totalPoints,
      accessCode,
      maxAttempts,
      shuffleQuestions,
      shuffleOptions,
      enableVariants,
      variantCount,
      questions: selectedQs,
    };

    try {
      if (editingExamId) {
        await apiFetch(`/api/teacher/exams/${editingExamId}`, {
          method: 'PUT',
          body: JSON.stringify(body),
        });
        setNotice('آزمون به‌روزرسانی شد.');
      } else {
        await apiFetch('/api/teacher/exams', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        setNotice('پیش‌نویس آزمون با موفقیت ذخیره شد.');
      }
      setBuilderOpen(false);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ذخیره آزمون');
    }
  };

  const generateAndPreviewVariants = async (exam: ExamItem) => {
    setError('');
    try {
      const res = await apiFetch<{
        versions: typeof variantsList;
      }>(`/api/teacher/exams/${exam.id}/generate-versions`, { method: 'POST' });
      setVariantsList(res.versions);
      setVariantsModalExam(exam);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تولید نسخه‌ها');
    }
  };

  const approveVariants = async () => {
    if (!variantsModalExam) return;
    await apiFetch(`/api/teacher/exams/${variantsModalExam.id}/approve-versions`, {
      method: 'POST',
    });
    setNotice('نسخه‌های آزمون تأیید شدند و آماده انتشار هستند.');
    setVariantsModalExam(null);
  };

  const publishExam = async (exam: ExamItem) => {
    await apiFetch(`/api/teacher/exams/${exam.id}/publish`, { method: 'POST' });
    setNotice(`آزمون «${exam.title}» منتشر شد و اعلان برای دانش‌آموزان ارسال گردید.`);
    loadAll();
  };

  const sendReminder = async (exam: ExamItem) => {
    await apiFetch(`/api/teacher/exams/${exam.id}/remind`, { method: 'POST' });
    setNotice(`یادآوری آزمون «${exam.title}» برای کلاس ارسال شد.`);
  };

  const createMakeup = async (exam: ExamItem) => {
    await apiFetch(`/api/teacher/exams/${exam.id}/makeup`, {
      method: 'POST',
      body: JSON.stringify({
        startAt: new Date().toISOString(),
        endAt: new Date(Date.now() + 3 * 3600 * 1000).toISOString(),
      }),
    });
    setNotice('آزمون جبرانی به صورت پیش‌نویس ایجاد شد.');
    loadAll();
  };

  const deleteExam = async (exam: ExamItem) => {
    await apiFetch(`/api/teacher/exams/${exam.id}`, { method: 'DELETE' });
    setNotice('آزمون حذف یا آرشیو شد.');
    loadAll();
  };

  const loadMonitor = useCallback(async (exam: ExamItem) => {
    const res = await apiFetch<{ roster: MonitorRow[] }>(`/api/teacher/exams/${exam.id}/monitor`);
    setRoster(res.roster);
  }, []);

  useEffect(() => {
    if (!monitorExam) return;
    loadMonitor(monitorExam);
    const id = setInterval(() => loadMonitor(monitorExam), 5000);
    return () => clearInterval(id);
  }, [monitorExam, loadMonitor]);

  const extendStudentTime = async (sessionId: number, minutes: number) => {
    await apiFetch(`/api/teacher/sessions/${sessionId}/extend-time`, {
      method: 'POST',
      body: JSON.stringify({ extraMinutes: minutes }),
    });
    setNotice(`${toPersianDigits(minutes)} دقیقه به زمان دانش‌آموز اضافه شد.`);
    if (monitorExam) loadMonitor(monitorExam);
  };

  const reopenSession = async (sessionId: number) => {
    await apiFetch(`/api/teacher/sessions/${sessionId}/reopen`, { method: 'POST' });
    setNotice('برگه آزمون برای این دانش‌آموز بازگشایی شد.');
    if (monitorExam) loadMonitor(monitorExam);
  };

  const totalSelectedPoints = selectedQs.reduce((s, q) => s + q.points, 0);

  return (
    <div className="space-y-5">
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

      <div className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div>
            <h2 className="text-base font-bold text-slate-900">مدیریت و زمان‌بندی آزمون‌ها</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              طراحی آزمون، ساخت نسخه‌های متفاوت، انتشار، نظارت لحظه‌ای و کنترل جلسه
            </p>
          </div>
          <button
            type="button"
            onClick={openNewExam}
            disabled={classes.length === 0 || bankQuestions.length === 0}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-blue-700 px-4 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            ساخت آزمون جدید
          </button>
        </div>

        {classes.length === 0 || bankQuestions.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-500">
            برای ساخت آزمون، ابتدا حداقل یک کلاس و یک سؤال در بانک سؤالات ایجاد کنید.
          </div>
        ) : loading ? (
          <div className="py-10 text-center text-sm text-slate-500">در حال بارگذاری...</div>
        ) : exams.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-500">هنوز آزمونی ساخته نشده است.</div>
        ) : (
          <div className="mt-4 divide-y divide-slate-100">
            {exams.map((exam) => (
              <div key={exam.id} className="py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-bold text-slate-900">{exam.title}</h3>
                    {exam.is_makeup ? (
                      <span className="text-xs font-medium text-amber-700">· جبرانی</span>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="font-semibold text-slate-700">{exam.class_name}</span>
                    <span>·</span>
                    <span>وضعیت: {EXAM_STATUS_LABELS[exam.status] || exam.status}</span>
                    <span>·</span>
                    <span className="tabular-nums">{toPersianDigits(exam.question_count)} سؤال</span>
                    <span>·</span>
                    <span className="tabular-nums">بارم کل: {toPersianDigits(exam.total_points)}</span>
                    <span>·</span>
                    <span className="font-mono" dir="ltr">کد: {exam.access_code}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 tabular-nums">
                    <span>شروع: {formatJalaliDateTime(exam.start_at)}</span>
                    <span>·</span>
                    <span>پایان: {formatJalaliDateTime(exam.end_at)}</span>
                    <span>·</span>
                    <span>
                      تحویل: {toPersianDigits(exam.submitted_count)} از {toPersianDigits(exam.class_student_count)}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => openEditExam(exam)}
                    className="h-9 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    ویرایش
                  </button>
                  <button
                    type="button"
                    onClick={() => generateAndPreviewVariants(exam)}
                    className="inline-flex h-9 items-center gap-1 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <Shuffle className="h-3.5 w-3.5" />
                    پیش‌نمایش نسخه‌ها
                  </button>
                  {exam.status === 'draft' && (
                    <button
                      type="button"
                      onClick={() => publishExam(exam)}
                      className="inline-flex h-9 items-center gap-1 rounded-lg bg-blue-700 px-3 text-xs font-semibold text-white hover:bg-blue-800"
                    >
                      <Send className="h-3.5 w-3.5" />
                      انتشار آزمون
                    </button>
                  )}
                  {(exam.status === 'scheduled' || exam.status === 'active') && (
                    <button
                      type="button"
                      onClick={() => sendReminder(exam)}
                      className="inline-flex h-9 items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-3 text-xs font-medium text-amber-800 hover:bg-amber-100"
                    >
                      <BellRing className="h-3.5 w-3.5" />
                      یادآوری
                    </button>
                  )}
                  {exam.status !== 'draft' && (
                    <button
                      type="button"
                      onClick={() => setMonitorExam(exam)}
                      className="inline-flex h-9 items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-3 text-xs font-semibold text-blue-800 hover:bg-blue-100"
                    >
                      <MonitorCheck className="h-3.5 w-3.5" />
                      نظارت لحظه‌ای
                    </button>
                  )}
                  {onOpenGrading && exam.submitted_count > 0 && (
                    <button
                      type="button"
                      onClick={() => onOpenGrading(exam.id)}
                      className="h-9 rounded-lg bg-emerald-700 px-3 text-xs font-semibold text-white hover:bg-emerald-800"
                    >
                      تصحیح برگه‌ها
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => createMakeup(exam)}
                    title="ساخت آزمون جبرانی"
                    className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
                  >
                    <CopyPlus className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteExam(exam)}
                    title="حذف / آرشیو"
                    className="flex h-9 w-9 items-center justify-center rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Exam Builder Modal */}
      {builderOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={saveExam}
            className="max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-bold text-slate-900">
                {editingExamId ? 'ویرایش آزمون' : 'ساخت آزمون جدید ریاضی'}
              </h3>
              <button
                type="button"
                onClick={() => setBuilderOpen(false)}
                className="text-xs font-semibold text-slate-500"
              >
                انصراف
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-semibold text-slate-700">عنوان آزمون</label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="مثلاً: آزمون فصل دوم عددهای صحیح"
                  className="h-10 w-full rounded-xl border border-slate-300 px-3 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">کلاس هدف</label>
                <select
                  value={classId}
                  onChange={(e) => {
                    const id = Number(e.target.value);
                    setClassId(id);
                    const c = classes.find((item) => item.id === id);
                    if (c) setGrade(c.grade);
                  }}
                  className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs"
                >
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} (پایه {toPersianDigits(c.grade)})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <JalaliDateTimeInput label="تاریخ و ساعت شروع (شمسی - تهران)" valueIso={startAt} onChangeIso={setStartAt} />
              <JalaliDateTimeInput label="تاریخ و ساعت پایان (شمسی - تهران)" valueIso={endAt} onChangeIso={setEndAt} />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">نوع زمان‌بندی</label>
                <select
                  value={isTimed ? 'timed' : 'untimed'}
                  onChange={(e) => setIsTimed(e.target.value === 'timed')}
                  className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs"
                >
                  <option value="timed">زمان‌دار</option>
                  <option value="untimed">بدون محدودیت زمانی</option>
                </select>
              </div>
              {isTimed && (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">مدت آزمون (دقیقه)</label>
                  <input
                    type="number"
                    min="5"
                    max="300"
                    value={durationMinutes}
                    onChange={(e) => setDurationMinutes(Number(e.target.value))}
                    className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs tabular-nums"
                  />
                </div>
              )}
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">کد اختصاصی ورود</label>
                <input
                  type="text"
                  required
                  dir="ltr"
                  value={accessCode}
                  onChange={(e) => setAccessCode(e.target.value)}
                  className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs font-mono text-left"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">تعداد دفعات مجاز</label>
                <input
                  type="number"
                  min="1"
                  max="10"
                  value={maxAttempts}
                  onChange={(e) => setMaxAttempts(Number(e.target.value))}
                  className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs tabular-nums"
                />
              </div>
            </div>

            {/* Variant & Shuffle Settings */}
            <div className="flex flex-wrap items-center gap-5 rounded-xl border border-slate-200 p-3 text-xs">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={shuffleQuestions}
                  onChange={(e) => setShuffleQuestions(e.target.checked)}
                />
                جابه‌جایی ترتیب سؤالات
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={shuffleOptions}
                  onChange={(e) => setShuffleOptions(e.target.checked)}
                />
                جابه‌جایی گزینه‌های تستی
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={enableVariants}
                  onChange={(e) => setEnableVariants(e.target.checked)}
                />
                تولید چند نسخه متفاوت (با تغییر اعداد سؤالات پارامتریک)
              </label>
              {enableVariants && (
                <div className="flex items-center gap-1.5">
                  <span>تعداد نسخه:</span>
                  <input
                    type="number"
                    min="2"
                    max="6"
                    value={variantCount}
                    onChange={(e) => setVariantCount(Number(e.target.value))}
                    className="w-14 h-8 rounded-lg border border-slate-300 text-center tabular-nums"
                  />
                </div>
              )}
            </div>

            {/* Chapters selector */}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-slate-700">فصل‌های آزمون:</span>
              {MATH_CHAPTERS_BY_GRADE[grade].map((ch) => {
                const active = chapters.includes(ch);
                return (
                  <button
                    key={ch}
                    type="button"
                    onClick={() =>
                      setChapters((prev) => (active ? prev.filter((x) => x !== ch) : [...prev, ch]))
                    }
                    className={`rounded-lg border px-2.5 py-1 transition ${
                      active
                        ? 'border-blue-600 bg-blue-50 text-blue-800 font-semibold'
                        : 'border-slate-200 bg-white text-slate-600'
                    }`}
                  >
                    {ch}
                  </button>
                );
              })}
            </div>

            {/* Question selector from Bank */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800">
                  انتخاب سؤالات از بانک (پایه {toPersianDigits(grade)}) — جمع بارم: {toPersianDigits(totalSelectedPoints)} نمره
                </span>
              </div>
              <div className="max-h-64 overflow-y-auto rounded-xl border border-slate-200 divide-y divide-slate-100">
                {bankQuestions
                  .filter((q) => q.grade === grade)
                  .map((q) => {
                    const entry = selectedQs.find((s) => s.questionId === q.id);
                    return (
                      <div key={q.id} className="flex items-center justify-between gap-3 p-2.5 text-xs">
                        <label className="flex items-start gap-2.5 flex-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(entry)}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedQs((prev) => [...prev, { questionId: q.id, points: q.defaultPoints }]);
                              } else {
                                setSelectedQs((prev) => prev.filter((s) => s.questionId !== q.id));
                              }
                            }}
                            className="mt-0.5 h-4 w-4"
                          />
                          <div>
                            <div className="text-slate-900 font-medium">
                              <MathRenderer content={q.promptHtml} />
                            </div>
                            <span className="text-[11px] text-slate-500">
                              {q.chapter} · {QUESTION_TYPE_LABELS[q.type]}
                            </span>
                          </div>
                        </label>
                        {entry && (
                          <div className="flex items-center gap-1 shrink-0">
                            <span className="text-slate-500">بارم:</span>
                            <input
                              type="number"
                              step="0.25"
                              min="0.25"
                              value={entry.points}
                              onChange={(e) =>
                                setSelectedQs((prev) =>
                                  prev.map((s) =>
                                    s.questionId === q.id ? { ...s, points: Number(e.target.value) } : s
                                  )
                                )
                              }
                              className="w-16 h-8 rounded-lg border border-slate-300 text-center tabular-nums"
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setBuilderOpen(false)}
                className="h-10 rounded-xl border border-slate-300 px-4 text-xs font-medium text-slate-700"
              >
                انصراف
              </button>
              <button
                type="submit"
                className="h-10 rounded-xl bg-blue-700 px-6 text-xs font-semibold text-white hover:bg-blue-800"
              >
                ذخیره پیش‌نویس آزمون
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Variants Preview & Approval Modal */}
      {variantsModalExam && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-bold text-slate-900">
                پیش‌نمایش و تأیید نسخه‌های آزمون: {variantsModalExam.title}
              </h3>
              <button type="button" onClick={() => setVariantsModalExam(null)} className="text-xs font-semibold text-slate-500">
                بستن
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {variantsList.map((ver) => (
                <div key={ver.versionCode} className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                  <h4 className="text-sm font-bold text-blue-800">نسخه {ver.versionCode}</h4>
                  <div className="space-y-2.5">
                    {ver.payload.map((q, idx) => (
                      <div key={q.examQuestionId} className="rounded-lg bg-white border border-slate-200 p-3 text-xs space-y-1.5">
                        <div className="font-bold text-slate-700">
                          سؤال {toPersianDigits(idx + 1)} ({toPersianDigits(q.points)} نمره)
                        </div>
                        <div className="text-slate-900">
                          <MathRenderer content={q.promptHtml} />
                        </div>
                        {q.options && (
                          <div className="grid grid-cols-2 gap-1 pt-1 text-[11px]">
                            {q.options.map((o, oi) => (
                              <div key={oi} className={o.isCorrect ? 'text-emerald-700 font-semibold' : 'text-slate-600'}>
                                {toPersianDigits(oi + 1)}) <MathRenderer content={o.label} />
                              </div>
                            ))}
                          </div>
                        )}
                        {q.correctAnswer && (
                          <div className="text-[11px] text-emerald-700 font-semibold">
                            پاسخ صحیح محاسبه‌شده: {toPersianDigits(q.correctAnswer)}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={approveVariants}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-emerald-700 px-5 text-xs font-semibold text-white hover:bg-emerald-800"
              >
                <CheckCircle2 className="h-4 w-4" />
                تأیید نهایی نسخه‌ها
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Live Monitor Modal */}
      {monitorExam && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  نظارت لحظه‌ای آزمون: {monitorExam.title}
                </h3>
                <p className="text-xs text-slate-500">
                  به‌روزرسانی خودکار هر ۵ ثانیه · ثبت خروج از صفحه صرفاً جهت اطلاع معلم است
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => loadMonitor(monitorExam)}
                  className="inline-flex h-9 items-center gap-1 rounded-lg border border-slate-300 px-3 text-xs"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  بروزرسانی
                </button>
                <button
                  type="button"
                  onClick={() => setMonitorExam(null)}
                  className="text-xs font-semibold text-slate-500"
                >
                  بستن
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="rounded-xl border border-slate-200 p-3">
                <span className="text-slate-500">در حال آزمون</span>
                <div className="mt-1 text-lg font-bold text-blue-700 tabular-nums">
                  {toPersianDigits(roster.filter((r) => r.liveState === 'in_progress' || r.liveState === 'reopened').length)}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 p-3">
                <span className="text-slate-500">تحویل‌داده</span>
                <div className="mt-1 text-lg font-bold text-emerald-700 tabular-nums">
                  {toPersianDigits(roster.filter((r) => r.liveState === 'submitted').length)}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 p-3">
                <span className="text-slate-500">قطع ارتباط موقت</span>
                <div className="mt-1 text-lg font-bold text-amber-700 tabular-nums">
                  {toPersianDigits(roster.filter((r) => r.liveState === 'disconnected').length)}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 p-3">
                <span className="text-slate-500">غایب / واردنشده</span>
                <div className="mt-1 text-lg font-bold text-slate-700 tabular-nums">
                  {toPersianDigits(roster.filter((r) => r.liveState === 'absent').length)}
                </div>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2.5 px-2">دانش‌آموز</th>
                    <th className="py-2.5 px-2">وضعیت</th>
                    <th className="py-2.5 px-2">نسخه</th>
                    <th className="py-2.5 px-2">پاسخ‌داده</th>
                    <th className="py-2.5 px-2">خروج از صفحه</th>
                    <th className="py-2.5 px-2">تمدید</th>
                    <th className="py-2.5 px-2 text-left">کنترل</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {roster.map((row) => (
                    <tr key={row.studentId}>
                      <td className="py-2.5 px-2 font-semibold">{row.fullName}</td>
                      <td className="py-2.5 px-2">
                        {row.liveState === 'in_progress' && <span className="text-blue-700 font-medium">در حال آزمون</span>}
                        {row.liveState === 'reopened' && <span className="text-blue-700 font-medium">بازگشایی‌شده</span>}
                        {row.liveState === 'submitted' && <span className="text-emerald-700 font-medium">تحویل‌داده</span>}
                        {row.liveState === 'disconnected' && <span className="text-amber-700 font-medium">قطع ارتباط</span>}
                        {row.liveState === 'absent' && <span className="text-slate-500">غایب</span>}
                      </td>
                      <td className="py-2.5 px-2 font-mono">{row.versionCode}</td>
                      <td className="py-2.5 px-2 tabular-nums">{toPersianDigits(row.answeredCount)}</td>
                      <td className="py-2.5 px-2 tabular-nums">{toPersianDigits(row.leaveCount)} بار</td>
                      <td className="py-2.5 px-2 tabular-nums">+{toPersianDigits(row.extraMinutes)} دقیقه</td>
                      <td className="py-2.5 px-2">
                        <div className="flex items-center justify-end gap-1">
                          {row.sessionId && row.liveState !== 'submitted' && (
                            <button
                              type="button"
                              onClick={() => extendStudentTime(row.sessionId!, 10)}
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 px-2 text-[11px] hover:bg-slate-50"
                            >
                              <Clock className="h-3 w-3" />
                              +۱۰ دقیقه
                            </button>
                          )}
                          {row.sessionId && row.liveState === 'submitted' && (
                            <button
                              type="button"
                              onClick={() => reopenSession(row.sessionId!)}
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2 text-[11px] text-amber-800 hover:bg-amber-100"
                            >
                              <Eye className="h-3 w-3" />
                              بازگشایی
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
