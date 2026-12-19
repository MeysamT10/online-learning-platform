import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  CheckCircle2,
  Copy,
  Edit3,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Send,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { ExamPrintSheet } from '../../components/ExamPrintSheet';
import { MathRenderer } from '../../components/MathRenderer';
import { useAuth } from '../../context/AuthContext';
import { apiFetch } from '../../utils/api';
import { DIFFICULTY_LABELS, QUESTION_TYPE_LABELS, toPersianDigits } from '../../utils/persian';
import { CurriculumChapter } from './question-bank/types';

interface BuilderQuestion {
  id: number;
  grade: number;
  chapter: string;
  lesson: string;
  topic: string;
  type: string;
  difficulty: 'easy' | 'medium' | 'hard';
  promptHtml: string;
  imageUrl?: string;
  diagramJson?: string;
  correctAnswer?: Record<string, unknown>;
  solutionExplanation?: string;
  defaultPoints: number;
  options: Array<{ id?: number; label: string; isCorrect: boolean }>;
}

interface ProposalItem {
  order: number;
  question: BuilderQuestion;
  points: number;
  suggestedRebalancedPoints?: number;
}

interface ExamShortage {
  scope: string;
  label: string;
  requested: number;
  available: number;
  missing: number;
}

interface InventoryData {
  grade: number;
  approvedTotal: number;
  pendingReviewCount: number;
  byChapter: Record<string, { total: number; easy: number; medium: number; hard: number }>;
  byType: Record<string, number>;
  byDifficulty: { easy: number; medium: number; hard: number };
}

interface BlueprintItem {
  id: number;
  title: string;
  grade: 7 | 8 | 9;
  lesson: string;
  examKind: 'continuous' | 'term1' | 'term2' | 'custom';
  totalPoints: number;
  durationMinutes: number;
  config: Record<string, unknown>;
  selectedQuestions: Array<{ questionId: number; order: number; points: number; overridePromptHtml?: string }>;
  isTemplate: boolean;
  headerSchoolName: string;
  headerTeacherName: string;
  headerInstructions: string;
  updatedAt: string;
}

interface ClassRow {
  id: number;
  name: string;
  grade: number;
}

const ALL_TYPES = ['descriptive', 'calculation', 'mcq', 'fill_blank', 'true_false', 'diagram', 'matching'] as const;

export const SmartExamBuilderTab: React.FC<{
  onExamCreatedOnline?: () => void;
}> = ({ onExamCreatedOnline }) => {
  const { user, settings } = useAuth();
  const [grade, setGrade] = useState<7 | 8 | 9>(7);
  const [chapters, setChapters] = useState<CurriculumChapter[]>([]);
  const [inventory, setInventory] = useState<InventoryData | null>(null);
  const [blueprints, setBlueprints] = useState<BlueprintItem[]>([]);
  const [classes, setClasses] = useState<ClassRow[]>([]);

  const [title, setTitle] = useState('آزمون ریاضی');
  const [examKind, setExamKind] = useState<'continuous' | 'term1' | 'term2' | 'custom'>('continuous');
  const [selectedChapters, setSelectedChapters] = useState<string[]>([]);
  const [totalQuestions, setTotalQuestions] = useState(8);
  const [totalPoints, setTotalPoints] = useState(20);
  const [durationMinutes, setDurationMinutes] = useState(45);
  const [quotaMode, setQuotaMode] = useState<'auto' | 'count' | 'percent'>('auto');
  const [chapterQuotas, setChapterQuotas] = useState<Record<string, number>>({});
  const [typeQuotas, setTypeQuotas] = useState<Record<string, number>>({});
  const [diffEasy, setDiffEasy] = useState(30);
  const [diffMedium, setDiffMedium] = useState(50);
  const [diffHard, setDiffHard] = useState(20);

  // Header fields for printable PDF
  const [schoolName, setSchoolName] = useState('مدرسه حسن بن علی نوشهر کلنگی');
  const [teacherName, setTeacherName] = useState(user?.fullName || '');
  const [examDateText, setExamDateText] = useState('');
  const [instructions, setInstructions] = useState('پاسخ هر سؤال را با خط خوانا و ذکر کامل مراحل حل بنویسید.');

  // Working exam state
  const [items, setItems] = useState<ProposalItem[]>([]);
  const [shortages, setShortages] = useState<ExamShortage[]>([]);
  const [activeBlueprintId, setActiveBlueprintId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Modals
  const [swapIdx, setSwapIdx] = useState<number | null>(null);
  const [swapCandidates, setSwapCandidates] = useState<BuilderQuestion[]>([]);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [approvedPool, setApprovedPool] = useState<BuilderQuestion[]>([]);
  const [editingItemIdx, setEditingItemIdx] = useState<number | null>(null);
  const [editPromptVal, setEditPromptVal] = useState('');
  const [editPointsVal, setEditPointsVal] = useState(2);

  const [onlineModalOpen, setOnlineModalOpen] = useState(false);
  const [targetClassId, setTargetClassId] = useState<number>(0);

  const [printOpen, setPrintOpen] = useState(false);
  const [showAnswerKey, setShowAnswerKey] = useState(false);
  const [showAnswerSpace, setShowAnswerSpace] = useState(true);
  const [printFontSize, setPrintFontSize] = useState(14);
  const [printSpacing, setPrintSpacing] = useState(14);

  const loadMetadata = useCallback(async () => {
    try {
      const [chapRes, invRes, bpRes, clsRes] = await Promise.all([
        apiFetch<{ chapters: CurriculumChapter[] }>(`/api/teacher/bank/chapters?grade=${grade}`),
        apiFetch<InventoryData>(`/api/teacher/exam-builder/inventory?grade=${grade}&lesson=ریاضی`),
        apiFetch<{ blueprints: BlueprintItem[] }>(`/api/teacher/exam-builder/blueprints`),
        apiFetch<{ classes: ClassRow[] }>(`/api/teacher/classes`),
      ]);
      setChapters(chapRes.chapters);
      setInventory(invRes);
      setBlueprints(bpRes.blueprints);
      setClasses(clsRes.classes);
      const gradeCls = clsRes.classes.find((c) => c.grade === grade);
      if (gradeCls) setTargetClassId(gradeCls.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دریافت اطلاعات آزمون‌ساز');
    }
  }, [grade]);

  useEffect(() => {
    loadMetadata();
  }, [loadMetadata]);

  const applyTermPreset = (kind: 'term1' | 'term2') => {
    setExamKind(kind);
    const half = Math.ceil(chapters.length / 2);
    const picked = kind === 'term1' ? chapters.slice(0, half) : chapters.slice(half);
    setSelectedChapters(picked.map((c) => c.title));
    setTitle(kind === 'term1' ? `آزمون نوبت اول ریاضی پایه ${toPersianDigits(grade)}` : `آزمون نوبت دوم ریاضی پایه ${toPersianDigits(grade)}`);
    setTotalPoints(20);
    setDurationMinutes(90);
  };

  const toggleChapter = (chTitle: string) => {
    setSelectedChapters((prev) =>
      prev.includes(chTitle) ? prev.filter((c) => c !== chTitle) : [...prev, chTitle]
    );
  };

  const handleGenerate = async () => {
    setError('');
    setNotice('');
    setLoading(true);
    try {
      const chosenChapters = selectedChapters.length > 0 ? selectedChapters : chapters.map((c) => c.title);
      const payload = {
        grade,
        lesson: 'ریاضی',
        chapters: chosenChapters,
        totalQuestions,
        totalPoints,
        chapterQuotaMode: quotaMode,
        chapterQuotas:
          quotaMode === 'count'
            ? chosenChapters.map((c) => ({ chapter: c, count: Number(chapterQuotas[c] || 0) }))
            : quotaMode === 'percent'
            ? chosenChapters.map((c) => ({ chapter: c, weightPercent: Number(chapterQuotas[c] || 0) }))
            : undefined,
        typeQuotas: Object.fromEntries(
          Object.entries(typeQuotas).filter(([, v]) => Number(v) > 0)
        ),
        difficultyRatios: { easy: diffEasy, medium: diffMedium, hard: diffHard },
      };
      const res = await apiFetch<{
        items: ProposalItem[];
        shortages: ExamShortage[];
        currentTotalPoints: number;
        pointsMismatch: boolean;
      }>('/api/teacher/exam-builder/generate', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setItems(res.items);
      setShortages(res.shortages || []);
      if (res.items.length === 0) {
        setError('سؤال تأییدشده‌ای در فصل‌های انتخاب‌شده یافت نشد. ابتدا سؤالات را در بانک سؤال تأیید کنید.');
      } else if (res.shortages.length > 0) {
        setNotice(`آزمون با ${toPersianDigits(res.items.length)} سؤال موجود پیشنهاد شد؛ اما برای برخی سهمیه‌ها کمبود وجود دارد.`);
      } else {
        setNotice(`آزمون پیشنهادی با ${toPersianDigits(res.items.length)} سؤال تأییدشده تولید شد.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تولید آزمون هوشمند');
    } finally {
      setLoading(false);
    }
  };

  const currentPointsSum = Math.round(items.reduce((acc, i) => acc + Number(i.points || 0), 0) * 4) / 4;
  const pointsMismatch = items.length > 0 && Math.abs(currentPointsSum - totalPoints) > 0.01;

  const handleApplyRebalanceSuggestion = async () => {
    try {
      const res = await apiFetch<{ suggestedPoints: number[] }>('/api/teacher/exam-builder/suggest-points', {
        method: 'POST',
        body: JSON.stringify({
          currentPoints: items.map((i) => Math.max(0.25, Number(i.points || 0.25))),
          targetTotalPoints: totalPoints,
        }),
      });
      setItems((prev) =>
        prev.map((item, idx) => ({
          ...item,
          points: res.suggestedPoints[idx] ?? item.points,
        }))
      );
      setNotice(`بارم‌ها با تأیید شما روی مجموع ${toPersianDigits(totalPoints)} نمره تنظیم شدند.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در محاسبه پیشنهاد بارم');
    }
  };

  const openSwapModal = async (idx: number) => {
    setSwapIdx(idx);
    setSwapCandidates([]);
    try {
      const target = items[idx].question;
      const res = await apiFetch<{ candidates: BuilderQuestion[] }>('/api/teacher/exam-builder/swap-candidates', {
        method: 'POST',
        body: JSON.stringify({
          questionId: target.id,
          excludeIds: items.map((i) => i.question.id),
        }),
      });
      setSwapCandidates(res.candidates);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در یافتن سؤال جایگزین');
    }
  };

  const openManualAdd = async () => {
    setAddModalOpen(true);
    try {
      const res = await apiFetch<{ questions: BuilderQuestion[] }>(
        `/api/teacher/bank/questions?approvalStatus=approved&grade=${grade}`
      );
      const used = new Set(items.map((i) => i.question.id));
      setApprovedPool(res.questions.filter((q) => !used.has(q.id)));
    } catch {
      setApprovedPool([]);
    }
  };

  const moveItem = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= items.length) return;
    setItems((prev) => {
      const copy = [...prev];
      [copy[idx], copy[nextIdx]] = [copy[nextIdx], copy[idx]];
      return copy.map((it, i) => ({ ...it, order: i + 1 }));
    });
  };

  const handleSaveBlueprint = async (asTemplate = true) => {
    setError('');
    try {
      const body = {
        title,
        grade,
        lesson: 'ریاضی',
        examKind,
        totalPoints,
        durationMinutes,
        config: {
          selectedChapters,
          totalQuestions,
          quotaMode,
          chapterQuotas,
          typeQuotas,
          diffEasy,
          diffMedium,
          diffHard,
        },
        selectedQuestions: items.map((it, idx) => ({
          questionId: it.question.id,
          order: idx + 1,
          points: it.points,
          overridePromptHtml: it.question.promptHtml,
        })),
        isTemplate: asTemplate,
        headerSchoolName: schoolName,
        headerTeacherName: teacherName,
        headerInstructions: instructions,
      };
      if (activeBlueprintId) {
        await apiFetch(`/api/teacher/exam-builder/blueprints/${activeBlueprintId}`, {
          method: 'PUT',
          body: JSON.stringify(body),
        });
        setNotice('الگوی آزمون بروزرسانی شد.');
      } else {
        const res = await apiFetch<{ id: number }>('/api/teacher/exam-builder/blueprints', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        setActiveBlueprintId(res.id);
        setNotice('الگوی آزمون با موفقیت ذخیره شد.');
      }
      loadMetadata();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ذخیره الگوی آزمون');
    }
  };

  const handleLoadBlueprint = async (bp: BlueprintItem) => {
    setError('');
    try {
      setActiveBlueprintId(bp.id);
      setTitle(bp.title);
      setGrade(bp.grade);
      setExamKind(bp.examKind);
      setTotalPoints(bp.totalPoints);
      setDurationMinutes(bp.durationMinutes);
      setSchoolName(bp.headerSchoolName || schoolName);
      setTeacherName(bp.headerTeacherName || teacherName);
      setInstructions(bp.headerInstructions || instructions);

      const qRes = await apiFetch<{ questions: BuilderQuestion[] }>(
        `/api/teacher/bank/questions?approvalStatus=approved&grade=${bp.grade}`
      );
      const map = new Map(qRes.questions.map((q) => [q.id, q]));
      const loaded: ProposalItem[] = [];
      for (const sq of bp.selectedQuestions) {
        const q = map.get(sq.questionId);
        if (q) {
          loaded.push({
            order: loaded.length + 1,
            question: sq.overridePromptHtml ? { ...q, promptHtml: sq.overridePromptHtml } : q,
            points: sq.points,
          });
        }
      }
      setItems(loaded);
      setNotice(`الگو «${bp.title}» با ${toPersianDigits(loaded.length)} سؤال تأییدشده بارگذاری شد.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در بارگذاری الگو');
    }
  };

  const handleDuplicateBlueprint = async (id: number) => {
    await apiFetch(`/api/teacher/exam-builder/blueprints/${id}/duplicate`, { method: 'POST' });
    loadMetadata();
  };

  const handleDeleteBlueprint = async (id: number) => {
    await apiFetch(`/api/teacher/exam-builder/blueprints/${id}`, { method: 'DELETE' });
    if (activeBlueprintId === id) setActiveBlueprintId(null);
    loadMetadata();
  };

  const handleCreateOnlineExam = async () => {
    if (!targetClassId || items.length === 0) {
      setError('انتخاب کلاس و حداقل یک سؤال الزامی است.');
      return;
    }
    setError('');
    try {
      const res = await apiFetch<{ examId: number; accessCode: string }>(
        '/api/teacher/exam-builder/blueprints/create-online-exam',
        {
          method: 'POST',
          body: JSON.stringify({
            title,
            grade,
            classId: targetClassId,
            lesson: 'ریاضی',
            durationMinutes,
            totalPoints,
            questions: items.map((i) => ({ questionId: i.question.id, points: i.points })),
          }),
        }
      );
      setOnlineModalOpen(false);
      setNotice(`پیش‌نویس آزمون آنلاین #${toPersianDigits(res.examId)} با رمز ورود ${res.accessCode} ساخته شد.`);
      if (onExamCreatedOnline) onExamCreatedOnline();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تبدیل به آزمون آنلاین');
    }
  };

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-5">
        <div>
          <h2 className="text-base font-bold text-slate-900">آزمون‌ساز هوشمند</h2>
          <p className="mt-1 text-xs text-slate-500">
            تولید آزمون استاندارد فقط از سؤالات <strong>تأییدشده</strong> بانک سؤال، با کنترل سهمیه فصل، بارم، نوع و سطح دشواری و خروجی چاپی A4.
          </p>
        </div>
        {inventory && (
          <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums">
            <span className="text-emerald-700 font-semibold">
              موجودی تأییدشده پایه {toPersianDigits(grade)}: {toPersianDigits(inventory.approvedTotal)} سؤال
            </span>
            {inventory.pendingReviewCount > 0 && (
              <span className="text-amber-700">
                ({toPersianDigits(inventory.pendingReviewCount)} سؤال در انتظار تأیید وارد آزمون نمی‌شود)
              </span>
            )}
          </div>
        )}
      </div>

      {error && (
        <div className="no-print flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => setError('')}><X className="h-4 w-4" /></button>
        </div>
      )}
      {notice && (
        <div className="no-print flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice('')}><X className="h-4 w-4" /></button>
        </div>
      )}

      {/* Configuration Panel */}
      <div className="no-print rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900">تنظیمات و سهمیه‌بندی آزمون</h3>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => applyTermPreset('term1')}
              className="h-8 rounded-lg border border-blue-200 bg-blue-50 px-2.5 text-[11px] font-semibold text-blue-700"
            >
              قالب سریع نوبت اول
            </button>
            <button
              type="button"
              onClick={() => applyTermPreset('term2')}
              className="h-8 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 text-[11px] font-semibold text-indigo-700"
            >
              قالب سریع نوبت دوم
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
          <div className="lg:col-span-2">
            <label className="mb-1 block text-xs font-semibold text-slate-700">عنوان آزمون</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">پایه</label>
            <select
              value={grade}
              onChange={(e) => {
                setGrade(Number(e.target.value) as 7 | 8 | 9);
                setSelectedChapters([]);
              }}
              className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs"
            >
              <option value={7}>هفتم</option>
              <option value={8}>هشتم</option>
              <option value={9}>نهم</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">نوع آزمون</label>
            <select
              value={examKind}
              onChange={(e) => setExamKind(e.target.value as typeof examKind)}
              className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs"
            >
              <option value="continuous">مستمر / کلاسی</option>
              <option value="term1">نوبت اول</option>
              <option value="term2">نوبت دوم</option>
              <option value="custom">دلخواه</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">تعداد کل سؤال</label>
            <input
              type="number"
              min={1}
              max={60}
              value={totalQuestions}
              onChange={(e) => setTotalQuestions(Math.max(1, Number(e.target.value)))}
              className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs tabular-nums"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">بارم هدف (نمره)</label>
            <input
              type="number"
              min={0.5}
              step={0.5}
              value={totalPoints}
              onChange={(e) => setTotalPoints(Math.max(0.5, Number(e.target.value)))}
              className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs tabular-nums"
            />
          </div>
        </div>

        {/* Chapters selector & quotas */}
        <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-800">انتخاب فصل‌ها و سهمیه</span>
            <select
              value={quotaMode}
              onChange={(e) => setQuotaMode(e.target.value as typeof quotaMode)}
              className="h-8 rounded-lg border border-slate-300 bg-white px-2 text-xs"
            >
              <option value="auto">تقسیم متعادل خودکار</option>
              <option value="count">سهمیه بر اساس تعداد سؤال</option>
              <option value="percent">سهمیه بر اساس درصد / وزن</option>
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {chapters.map((ch) => {
              const checked = selectedChapters.includes(ch.title);
              const invCount = inventory?.byChapter[ch.title]?.total || 0;
              return (
                <div
                  key={ch.id}
                  className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                    checked ? 'border-blue-400 bg-blue-50/60' : 'border-slate-200 bg-white'
                  }`}
                >
                  <label className="flex items-center gap-2 min-w-0 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleChapter(ch.title)}
                      className="rounded border-slate-300"
                    />
                    <span className="truncate">{ch.title}</span>
                  </label>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className={`text-[10px] tabular-nums ${invCount === 0 ? 'text-rose-600' : 'text-slate-500'}`}>
                      ({toPersianDigits(invCount)})
                    </span>
                    {checked && quotaMode !== 'auto' && (
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={chapterQuotas[ch.title] ?? ''}
                        onChange={(e) =>
                          setChapterQuotas((p) => ({ ...p, [ch.title]: Number(e.target.value) }))
                        }
                        placeholder={quotaMode === 'percent' ? '%' : 'تعداد'}
                        className="h-7 w-14 rounded border border-slate-300 bg-white px-1.5 text-[11px] tabular-nums"
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Difficulty & Type Quotas */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          <div className="rounded-xl border border-slate-200 p-3 space-y-2">
            <div className="text-xs font-bold text-slate-800">نسبت سطح دشواری (درصد)</div>
            <div className="grid grid-cols-3 gap-2 text-xs">
              <div>
                <label className="text-[11px] text-emerald-700">آسان (%)</label>
                <input type="number" min={0} max={100} value={diffEasy} onChange={(e) => setDiffEasy(Number(e.target.value))} className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-2 tabular-nums" />
              </div>
              <div>
                <label className="text-[11px] text-amber-700">متوسط (%)</label>
                <input type="number" min={0} max={100} value={diffMedium} onChange={(e) => setDiffMedium(Number(e.target.value))} className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-2 tabular-nums" />
              </div>
              <div>
                <label className="text-[11px] text-rose-700">دشوار (%)</label>
                <input type="number" min={0} max={100} value={diffHard} onChange={(e) => setDiffHard(Number(e.target.value))} className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-2 tabular-nums" />
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 p-3 space-y-2">
            <div className="text-xs font-bold text-slate-800">حداقل سهمیه بر اساس نوع سؤال (اختیاری)</div>
            <div className="flex flex-wrap gap-2">
              {ALL_TYPES.map((t) => (
                <div key={t} className="flex items-center gap-1 text-[11px]">
                  <span className="text-slate-600">{QUESTION_TYPE_LABELS[t]}:</span>
                  <input
                    type="number"
                    min={0}
                    max={30}
                    value={typeQuotas[t] ?? ''}
                    onChange={(e) => setTypeQuotas((p) => ({ ...p, [t]: Number(e.target.value) }))}
                    placeholder="۰"
                    className="h-7 w-12 rounded border border-slate-300 px-1.5 text-center tabular-nums"
                  />
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-2 text-xs text-slate-600">
            <label>مدت آزمون (دقیقه):</label>
            <input
              type="number"
              min={5}
              max={240}
              value={durationMinutes}
              onChange={(e) => setDurationMinutes(Number(e.target.value))}
              className="h-9 w-20 rounded-lg border border-slate-300 px-2 tabular-nums"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleGenerate}
              disabled={loading}
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-blue-700 px-5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
            >
              {loading ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
              تولید هوشمند آزمون پیشنهادی
            </button>
          </div>
        </div>
      </div>

      {/* Exact Shortage Warnings */}
      {shortages.length > 0 && (
        <div className="no-print rounded-2xl border border-amber-300 bg-amber-50 p-4 space-y-1.5 text-xs text-amber-900">
          <div className="flex items-center gap-2 font-bold">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
            گزارش دقیق کمبود بانک سؤال (سؤال جعلی جایگزین نشده است):
          </div>
          <ul className="list-disc pr-6 space-y-0.5">
            {shortages.map((s, idx) => (
              <li key={idx}>
                {s.label}: درخواستی {toPersianDigits(s.requested)} — موجود {toPersianDigits(s.available)} — کمبود {toPersianDigits(s.missing)} سؤال
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Selected Exam Questions */}
      {items.length > 0 && (
        <div className="no-print rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                سؤالات آزمون ({toPersianDigits(items.length)} سؤال · جمع بارم: {toPersianDigits(currentPointsSum)} از {toPersianDigits(totalPoints)})
              </h3>
              {pointsMismatch && (
                <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-amber-700">
                  <span>مجموع بارم سؤالات با بارم هدف ({toPersianDigits(totalPoints)}) برابر نیست.</span>
                  <button
                    type="button"
                    onClick={handleApplyRebalanceSuggestion}
                    className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-0.5 font-semibold text-amber-900 hover:bg-amber-100"
                  >
                    تأیید و متوازن‌سازی پیشنهادی بارم‌ها روی {toPersianDigits(totalPoints)}
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={openManualAdd}
                className="inline-flex h-9 items-center gap-1 rounded-xl border border-slate-300 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Plus className="h-3.5 w-3.5" />
                افزودن دستی سؤال
              </button>
              <button
                type="button"
                onClick={() => handleSaveBlueprint(true)}
                className="inline-flex h-9 items-center gap-1 rounded-xl border border-slate-300 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Save className="h-3.5 w-3.5" />
                ذخیره الگو
              </button>
              <button
                type="button"
                onClick={() => setOnlineModalOpen(true)}
                className="inline-flex h-9 items-center gap-1 rounded-xl bg-emerald-600 px-3.5 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                <Send className="h-3.5 w-3.5" />
                تبدیل به آزمون آنلاین
              </button>
              <button
                type="button"
                onClick={() => setPrintOpen(true)}
                className="inline-flex h-9 items-center gap-1 rounded-xl bg-blue-700 px-4 text-xs font-semibold text-white hover:bg-blue-800"
              >
                <Printer className="h-3.5 w-3.5" />
                پیش‌نمایش و چاپ / PDF (A4)
              </button>
            </div>
          </div>

          <div className="space-y-2.5">
            {items.map((item, idx) => (
              <div key={`${item.question.id}-${idx}`} className="rounded-xl border border-slate-200 bg-slate-50/50 p-3.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 tabular-nums">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-slate-900">سؤال {toPersianDigits(idx + 1)}</span>
                    <span>(#{toPersianDigits(item.question.id)})</span>
                    <span>· {item.question.chapter}</span>
                    <span>· {QUESTION_TYPE_LABELS[item.question.type]}</span>
                    <span>· {DIFFICULTY_LABELS[item.question.difficulty]}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <label className="text-[11px]">بارم:</label>
                    <input
                      type="number"
                      min={0.25}
                      step={0.25}
                      value={item.points}
                      onChange={(e) => {
                        const val = Math.max(0.25, Number(e.target.value) || 0.25);
                        setItems((p) => p.map((it, i) => (i === idx ? { ...it, points: val } : it)));
                      }}
                      className="h-7 w-16 rounded border border-slate-300 bg-white px-1.5 text-xs tabular-nums"
                    />
                    <button type="button" onClick={() => moveItem(idx, -1)} disabled={idx === 0} className="rounded border border-slate-200 bg-white p-1 disabled:opacity-40" title="انتقال به بالا">
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" onClick={() => moveItem(idx, 1)} disabled={idx === items.length - 1} className="rounded border border-slate-200 bg-white p-1 disabled:opacity-40" title="انتقال به پایین">
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" onClick={() => openSwapModal(idx)} className="rounded border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-700" title="جایگزینی با سؤال مشابه">
                      جایگزین
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingItemIdx(idx);
                        setEditPromptVal(item.question.promptHtml);
                        setEditPointsVal(item.points);
                      }}
                      className="rounded border border-slate-200 bg-white p-1 text-slate-700"
                      title="ویرایش متن در این آزمون"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setItems((p) => p.filter((_, i) => i !== idx).map((it, i) => ({ ...it, order: i + 1 })))}
                      className="rounded border border-rose-200 bg-rose-50 p-1 text-rose-700"
                      title="حذف از آزمون"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <div className="text-sm leading-7 text-slate-900">
                  <MathRenderer content={item.question.promptHtml} />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Saved Blueprints & Templates */}
      <div className="no-print rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
        <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
          <BookOpen className="h-4 w-4 text-blue-700" />
          الگوها و آزمون‌های ذخیره‌شده ({toPersianDigits(blueprints.length)})
        </div>
        {blueprints.length === 0 ? (
          <p className="text-xs text-slate-500">هنوز الگوی آزمونی ذخیره نشده است.</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {blueprints.map((bp) => (
              <div key={bp.id} className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-3 text-xs">
                <div className="min-w-0">
                  <div className="font-bold text-slate-900 truncate">{bp.title}</div>
                  <div className="text-[11px] text-slate-500 tabular-nums">
                    پایه {toPersianDigits(bp.grade)} · {toPersianDigits(bp.selectedQuestions.length)} سؤال · {toPersianDigits(bp.totalPoints)} نمره
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleLoadBlueprint(bp)}
                    className="rounded-lg bg-blue-700 px-2.5 py-1 text-[11px] font-semibold text-white"
                  >
                    باز کردن
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDuplicateBlueprint(bp.id)}
                    title="کپی الگو"
                    className="rounded-lg border border-slate-300 bg-white p-1.5"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteBlueprint(bp.id)}
                    title="حذف الگو"
                    className="rounded-lg border border-rose-200 bg-rose-50 p-1.5 text-rose-700"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Swap Modal */}
      {swapIdx !== null && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 space-y-3 shadow-xl">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-bold text-slate-900">انتخاب سؤال جایگزین از بانک تأییدشده</h4>
              <button type="button" onClick={() => setSwapIdx(null)}><X className="h-4 w-4" /></button>
            </div>
            {swapCandidates.length === 0 ? (
              <p className="text-xs text-slate-500">سؤال تأییدشده دیگری برای جایگزینی در دسترس نیست.</p>
            ) : (
              swapCandidates.map((cand) => (
                <div key={cand.id} className="rounded-xl border border-slate-200 p-3 flex items-start justify-between gap-3">
                  <div className="text-xs leading-6 text-slate-800 space-y-1">
                    <div className="text-[11px] text-slate-500">
                      #{toPersianDigits(cand.id)} · {cand.chapter} · {QUESTION_TYPE_LABELS[cand.type]} · {DIFFICULTY_LABELS[cand.difficulty]}
                    </div>
                    <MathRenderer content={cand.promptHtml} />
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setItems((p) =>
                        p.map((it, i) => (i === swapIdx ? { ...it, question: cand, points: cand.defaultPoints } : it))
                      );
                      setSwapIdx(null);
                    }}
                    className="shrink-0 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white"
                  >
                    جایگزین شود
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Manual Add Modal */}
      {addModalOpen && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 space-y-3 shadow-xl">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-bold text-slate-900">افزودن دستی از سؤالات تأییدشده پایه {toPersianDigits(grade)}</h4>
              <button type="button" onClick={() => setAddModalOpen(false)}><X className="h-4 w-4" /></button>
            </div>
            {approvedPool.length === 0 ? (
              <p className="text-xs text-slate-500">سؤال تأییدشده اضافی وجود ندارد.</p>
            ) : (
              approvedPool.map((q) => (
                <div key={q.id} className="rounded-xl border border-slate-200 p-3 flex items-start justify-between gap-3">
                  <div className="text-xs leading-6 text-slate-800 space-y-1">
                    <div className="text-[11px] text-slate-500">
                      #{toPersianDigits(q.id)} · {q.chapter} · {QUESTION_TYPE_LABELS[q.type]} · {toPersianDigits(q.defaultPoints)} نمره
                    </div>
                    <MathRenderer content={q.promptHtml} />
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setItems((p) => [...p, { order: p.length + 1, question: q, points: q.defaultPoints }]);
                      setApprovedPool((p) => p.filter((x) => x.id !== q.id));
                    }}
                    className="shrink-0 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white"
                  >
                    افزودن
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Inline Item Edit Modal */}
      {editingItemIdx !== null && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-5 space-y-3 shadow-xl">
            <h4 className="text-sm font-bold text-slate-900">ویرایش متن و بارم سؤال در این آزمون</h4>
            <textarea
              rows={5}
              value={editPromptVal}
              onChange={(e) => setEditPromptVal(e.target.value)}
              className="w-full rounded-xl border border-slate-300 p-3 text-xs leading-6"
            />
            <div className="flex items-center gap-2 text-xs">
              <label>بارم سؤال:</label>
              <input
                type="number"
                min={0.25}
                step={0.25}
                value={editPointsVal}
                onChange={(e) => setEditPointsVal(Number(e.target.value))}
                className="h-9 w-24 rounded-lg border border-slate-300 px-2 tabular-nums"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditingItemIdx(null)} className="h-9 rounded-xl border border-slate-300 px-4 text-xs">
                انصراف
              </button>
              <button
                type="button"
                onClick={() => {
                  setItems((p) =>
                    p.map((it, i) =>
                      i === editingItemIdx
                        ? { ...it, points: editPointsVal, question: { ...it.question, promptHtml: editPromptVal } }
                        : it
                    )
                  );
                  setEditingItemIdx(null);
                }}
                className="h-9 rounded-xl bg-blue-700 px-5 text-xs font-semibold text-white"
              >
                اعمال در آزمون
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Convert to Online Exam Modal */}
      {onlineModalOpen && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 space-y-4 shadow-xl">
            <h4 className="text-sm font-bold text-slate-900">تبدیل به پیش‌نویس آزمون آنلاین</h4>
            <div className="space-y-2 text-xs">
              <label className="block font-semibold text-slate-700">انتخاب کلاس هدف</label>
              <select
                value={targetClassId}
                onChange={(e) => setTargetClassId(Number(e.target.value))}
                className="h-10 w-full rounded-xl border border-slate-300 px-3"
              >
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} (پایه {toPersianDigits(c.grade)})
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-slate-500">
                آزمون در وضعیت «پیش‌نویس» ساخته می‌شود تا تاریخ شروع/پایان را در بخش «آزمون‌ها و نظارت» نهایی کنید.
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setOnlineModalOpen(false)} className="h-9 rounded-xl border border-slate-300 px-4 text-xs">
                انصراف
              </button>
              <button type="button" onClick={handleCreateOnlineExam} className="h-9 rounded-xl bg-emerald-600 px-5 text-xs font-semibold text-white">
                ایجاد آزمون آنلاین
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Printable A4 PDF Preview */}
      {printOpen && (
        <div className="fixed inset-0 z-50 flex flex-col bg-slate-900/75 overflow-y-auto">
          <div className="no-print sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <input
                type="text"
                value={schoolName}
                onChange={(e) => setSchoolName(e.target.value)}
                placeholder="نام مدرسه"
                className="h-8 w-44 rounded-lg border border-slate-300 px-2"
              />
              <input
                type="text"
                value={teacherName}
                onChange={(e) => setTeacherName(e.target.value)}
                placeholder="نام دبیر"
                className="h-8 w-32 rounded-lg border border-slate-300 px-2"
              />
              <input
                type="text"
                value={examDateText}
                onChange={(e) => setExamDateText(e.target.value)}
                placeholder="تاریخ (مثلاً ۱۴۰۵/۱۰/۱۲)"
                className="h-8 w-36 rounded-lg border border-slate-300 px-2"
              />
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input type="checkbox" checked={showAnswerSpace} onChange={(e) => setShowAnswerSpace(e.target.checked)} />
                جای پاسخ
              </label>
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input type="checkbox" checked={showAnswerKey} onChange={(e) => setShowAnswerKey(e.target.checked)} />
                کلید معلم
              </label>
              <label className="inline-flex items-center gap-1">
                قلم:
                <input type="range" min={11} max={18} value={printFontSize} onChange={(e) => setPrintFontSize(Number(e.target.value))} className="w-16" />
              </label>
              <label className="inline-flex items-center gap-1">
                فاصله:
                <input type="range" min={8} max={28} value={printSpacing} onChange={(e) => setPrintSpacing(Number(e.target.value))} className="w-16" />
              </label>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-blue-700 px-4 text-xs font-semibold text-white"
              >
                <Printer className="h-4 w-4" />
                چاپ / ذخیره PDF (A4)
              </button>
              <button
                type="button"
                onClick={() => setPrintOpen(false)}
                className="inline-flex h-9 items-center rounded-xl border border-slate-300 px-3 text-xs"
              >
                بستن
              </button>
            </div>
          </div>

          <div className="p-4 sm:p-8">
            <ExamPrintSheet
              title={title}
              schoolName={schoolName || settings.siteName}
              teacherName={teacherName}
              lesson="ریاضی"
              grade={grade}
              durationMinutes={durationMinutes}
              totalPoints={currentPointsSum || totalPoints}
              examDateText={examDateText}
              instructions={instructions}
              items={items.map((it, idx) => ({
                order: idx + 1,
                questionId: it.question.id,
                points: it.points,
                type: it.question.type,
                difficulty: it.question.difficulty,
                chapter: it.question.chapter,
                promptHtml: it.question.promptHtml,
                imageUrl: it.question.imageUrl,
                diagramJson: it.question.diagramJson,
                options: it.question.options,
                solutionExplanation: it.question.solutionExplanation,
                correctAnswerText: String(it.question.correctAnswer?.text || ''),
              }))}
              showAnswerKey={showAnswerKey}
              showAnswerSpace={showAnswerSpace}
              fontSizePx={printFontSize}
              spacingPx={printSpacing}
            />
          </div>
        </div>
      )}
    </div>
  );
};
