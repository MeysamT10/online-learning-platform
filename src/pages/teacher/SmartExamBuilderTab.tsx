import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Edit3,
  FileDown,
  FileText,
  FolderOpen,
  GitBranch,
  History,
  Loader2,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Search,
  Send,
  Settings2,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ExamPrintSheet } from '../../components/ExamPrintSheet';
import { MathRenderer } from '../../components/MathRenderer';
import { QuestionFigures } from '../../components/QuestionFigures';
import { useAuth } from '../../context/AuthContext';
import { apiFetch } from '../../utils/api';
import { DIFFICULTY_LABELS, QUESTION_TYPE_LABELS, toPersianDigits } from '../../utils/persian';
import { CurriculumChapter, QuestionMediaItem } from './question-bank/types';

interface BuilderQuestion {
  id: number;
  grade: number;
  chapter: string;
  lesson: string;
  topic: string;
  subTopic?: string;
  type: string;
  difficulty: 'easy' | 'medium' | 'hard';
  promptHtml: string;
  imageUrl?: string;
  images?: QuestionMediaItem[];
  diagramJson?: string;
  correctAnswer?: Record<string, unknown>;
  gradingRubric?: string;
  solutionExplanation?: string;
  defaultPoints: number;
  sourceType?: string;
  options: Array<{ id?: number; label: string; isCorrect: boolean }>;
}

interface ProposalItem {
  order: number;
  question: BuilderQuestion;
  points: number;
  suggestedRebalancedPoints?: number;
  subPartsCount?: number;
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
  byChapter: Record<string, { total: number; easy: number; medium: number; hard: number; topics?: string[] }>;
  byType: Record<string, number>;
  byDifficulty: { easy: number; medium: number; hard: number };
}

interface AnalyticsData {
  hasSufficientData: boolean;
  totalGradedResponses: number;
  totalExams: number;
  totalStudents: number;
  message: string;
  weakChapters: Array<{ grade: number; chapter: string; avgPercent: number; attempts: number; suggestion: string }>;
  weakTopics: Array<{ grade: number; chapter: string; topic: string; avgPercent: number; attempts: number }>;
  hardQuestions: Array<{ questionId: number; chapter: string; avgPercent: number; attempts: number }>;
  easyQuestions: Array<{ questionId: number; chapter: string; avgPercent: number; attempts: number }>;
  classComparisons: Array<{ classId: number; className: string; avgPercent: number; responses: number }>;
}

interface SavedSnapshotEntry {
  questionId: number;
  order: number;
  points: number;
  overridePromptHtml?: string;
  snapshot?: BuilderQuestion;
}

interface BlueprintItem {
  id: number;
  title: string;
  grade: 7 | 8 | 9;
  lesson: string;
  examKind: 'continuous' | 'term1' | 'term2' | 'custom';
  status: 'draft' | 'ready' | 'published' | 'ended';
  classId: number | null;
  versionNumber: number;
  parentBlueprintId: number | null;
  lastPromptText: string;
  linkedExamId: number | null;
  totalPoints: number;
  durationMinutes: number;
  config: Record<string, unknown>;
  selectedQuestions: SavedSnapshotEntry[];
  isTemplate: boolean;
  headerSchoolName: string;
  headerTeacherName: string;
  headerInstructions: string;
  revisionCount?: number;
  createdAt: string;
  updatedAt: string;
}

interface BlueprintRevisionRow {
  id: number;
  blueprintId: number;
  versionNumber: number;
  title: string;
  summary: string;
  createdAt: string;
}

interface AiDraftQuestion {
  id: number;
  grade: number;
  chapter: string;
  topic: string;
  type: string;
  difficulty: 'easy' | 'medium' | 'hard';
  promptHtml: string;
  correctAnswerText: string;
  gradingRubric: string;
  solutionExplanation: string;
  defaultPoints: number;
  options: Array<{ id?: number; label: string; isCorrect: boolean }>;
  uncertainReason: string;
}

interface ClassRow {
  id: number;
  name: string;
  grade: number;
}

const ALL_TYPES = ['descriptive', 'calculation', 'mcq', 'fill_blank', 'true_false', 'diagram', 'matching'] as const;

const STATUS_META: Record<BlueprintItem['status'], { label: string; cls: string }> = {
  draft: { label: 'پیش‌نویس', cls: 'border-slate-300 bg-slate-100 text-slate-700' },
  ready: { label: 'آماده برگزاری', cls: 'border-blue-200 bg-blue-50 text-blue-700' },
  published: { label: 'منتشرشده', cls: 'border-emerald-200 bg-emerald-50 text-emerald-700' },
  ended: { label: 'پایان‌یافته', cls: 'border-amber-200 bg-amber-50 text-amber-800' },
};

const QUICK_EXAMPLES = [
  'آزمون ۲۰ نمره‌ای ریاضی نهم از فصل ۱ و ۲ با ۸ سؤال متوازن',
  'آزمون مستمر ۴۵ دقیقه‌ای از فصل مجموعه‌ها پایه نهم',
  '۵ سؤال آسان، ۵ متوسط و ۲ دشوار از ریاضی هفتم',
  'آزمون ترکیبی از تمام مباحث تدریس‌شده',
];

function roundQuarter(n: number): number {
  return Math.round(n * 4) / 4;
}

function formatJalaliShort(iso?: string): string {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('fa-IR', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z'));
  } catch {
    return iso.slice(0, 16);
  }
}

export const SmartExamBuilderTab: React.FC<{
  onExamCreatedOnline?: () => void;
}> = ({ onExamCreatedOnline }) => {
  const { user } = useAuth();

  // Top-level view & 4-step workflow
  const [viewMode, setViewMode] = useState<'builder' | 'library'>('builder');
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);

  // Reference data
  const [grade, setGrade] = useState<7 | 8 | 9>(9);
  const [multiGrades, setMultiGrades] = useState<Array<7 | 8 | 9>>([9]);
  const [multiGradeEnabled, setMultiGradeEnabled] = useState(false);
  const [chapters, setChapters] = useState<CurriculumChapter[]>([]);
  const [inventory, setInventory] = useState<InventoryData | null>(null);
  const [taughtChapters, setTaughtChapters] = useState<
    Array<{ grade: number; chapter: string; approvedCount: number; topics: string[] }>
  >([]);
  const [analytics, setAnalytics] = useState<AnalyticsData | null>(null);
  const [blueprints, setBlueprints] = useState<BlueprintItem[]>([]);
  const [classes, setClasses] = useState<ClassRow[]>([]);

  // Step 1: Natural-language request + collapsible advanced config
  const [promptText, setPromptText] = useState('');
  const [clarificationMsg, setClarificationMsg] = useState<string | null>(null);
  const [defaultsInfo, setDefaultsInfo] = useState<string[]>([]);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [title, setTitle] = useState('آزمون ریاضی');
  const [examKind, setExamKind] = useState<'continuous' | 'term1' | 'term2' | 'custom'>('custom');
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
  const [smartScoring, setSmartScoring] = useState(true);

  // Header fields for print / Word
  const [schoolName, setSchoolName] = useState('مدرسه حسن بن علی');
  const [teacherName, setTeacherName] = useState(user?.fullName || '');
  const [examDateText, setExamDateText] = useState('');
  const [instructions, setInstructions] = useState('پاسخ هر سؤال را با خط خوانا و ذکر کامل مراحل حل بنویسید.');

  // Working exam state
  const [items, setItems] = useState<ProposalItem[]>([]);
  const [shortages, setShortages] = useState<ExamShortage[]>([]);
  const [suggestedDuration, setSuggestedDuration] = useState<number | null>(null);
  const [durationWarning, setDurationWarning] = useState<string | null>(null);
  const [nearDupSkipped, setNearDupSkipped] = useState(0);
  const [aiDrafts, setAiDrafts] = useState<AiDraftQuestion[]>([]);
  const [aiFilling, setAiFilling] = useState(false);

  const [activeBlueprintId, setActiveBlueprintId] = useState<number | null>(null);
  const [blueprintStatus, setBlueprintStatus] = useState<BlueprintItem['status']>('draft');
  const [blueprintVersion, setBlueprintVersion] = useState(1);
  const [selectedClassId, setSelectedClassId] = useState<number | ''>('');
  const [autosaveState, setAutosaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const skipNextAutosaveRef = useRef(true);

  // UI feedback
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Print & Word settings (Step 3)
  const [showAnswerKey, setShowAnswerKey] = useState(false);
  const [showAnswerSpace, setShowAnswerSpace] = useState(true);
  const [printFontSize, setPrintFontSize] = useState(13);
  const [printSpacing, setPrintSpacing] = useState(18);
  const [exportingWord, setExportingWord] = useState(false);

  // Library filters
  const [libSearch, setLibSearch] = useState('');
  const [libGradeFilter, setLibGradeFilter] = useState<'' | '7' | '8' | '9'>('');
  const [libStatusFilter, setLibStatusFilter] = useState<'' | BlueprintItem['status']>('');
  const [deleteConfirmId, setDeleteConfirmId] = useState<number | null>(null);

  // Modals
  const [swapIdx, setSwapIdx] = useState<number | null>(null);
  const [swapCandidates, setSwapCandidates] = useState<BuilderQuestion[]>([]);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [approvedPool, setApprovedPool] = useState<BuilderQuestion[]>([]);
  const [editingItemIdx, setEditingItemIdx] = useState<number | null>(null);
  const [editPromptVal, setEditPromptVal] = useState('');
  const [editPointsVal, setEditPointsVal] = useState(2);
  const [revisionsModalOpen, setRevisionsModalOpen] = useState(false);
  const [revisions, setRevisions] = useState<BlueprintRevisionRow[]>([]);

  // Publish online exam fields (Step 4)
  const [onlineStartAt, setOnlineStartAt] = useState('');
  const [onlineEndAt, setOnlineEndAt] = useState('');
  const [onlineAccessCode, setOnlineAccessCode] = useState('');
  const [publishing, setPublishing] = useState(false);

  const loadReferenceData = useCallback(async () => {
    try {
      const [chRes, invRes, bpRes, clsRes, taughtRes, anRes] = await Promise.all([
        apiFetch<{ chapters: CurriculumChapter[] }>(`/api/teacher/bank/chapters?grade=${grade}`),
        apiFetch<InventoryData>(`/api/teacher/exam-builder/inventory?grade=${grade}`),
        apiFetch<{ blueprints: BlueprintItem[] }>(`/api/teacher/exam-builder/blueprints`),
        apiFetch<{ classes: ClassRow[] }>(`/api/teacher/classes`),
        apiFetch<{ taughtChapters: Array<{ grade: number; chapter: string; approvedCount: number; topics: string[] }> }>(
          `/api/teacher/exam-builder/taught-scope`
        ),
        apiFetch<AnalyticsData>(`/api/teacher/exam-builder/analytics`),
      ]);
      setChapters(chRes.chapters || []);
      setInventory(invRes);
      setBlueprints(bpRes.blueprints || []);
      setClasses(clsRes.classes || []);
      setTaughtChapters(taughtRes.taughtChapters || []);
      setAnalytics(anRes);
      if (clsRes.classes?.length > 0 && selectedClassId === '') {
        setSelectedClassId(clsRes.classes[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دریافت اطلاعات پایه آزمون‌ساز');
    }
  }, [grade, selectedClassId]);

  useEffect(() => {
    loadReferenceData();
  }, [loadReferenceData]);

  const currentTotalPoints = useMemo(
    () => roundQuarter(items.reduce((sum, item) => sum + Number(item.points || 0), 0)),
    [items]
  );
  const pointsMismatch = items.length > 0 && Math.abs(currentTotalPoints - totalPoints) > 0.01;

  const serializeSelectedQuestions = useCallback(
    (sourceItems: ProposalItem[]) =>
      sourceItems.map((it, idx) => ({
        questionId: it.question.id,
        order: idx + 1,
        points: roundQuarter(Math.max(0.25, it.points)),
        overridePromptHtml: it.question.promptHtml,
        snapshot: { ...it.question },
      })),
    []
  );

  // Silent save / autosave helper
  const saveBlueprint = useCallback(
    async (opts?: { silent?: boolean; forceStatus?: BlueprintItem['status'] }) => {
      if (items.length === 0) return null;
      const effectiveStatus = opts?.forceStatus || blueprintStatus;
      setAutosaveState('saving');
      if (!opts?.silent) setError('');
      try {
        const payload = {
          title: title.trim() || 'آزمون ریاضی',
          grade,
          lesson: 'ریاضی',
          examKind,
          status: effectiveStatus,
          classId: selectedClassId === '' ? null : Number(selectedClassId),
          lastPromptText: promptText,
          totalPoints,
          durationMinutes,
          config: {
            selectedChapters,
            multiGrades: multiGradeEnabled ? multiGrades : [grade],
            totalQuestions,
            quotaMode,
            chapterQuotas,
            typeQuotas,
            diffEasy,
            diffMedium,
            diffHard,
            smartScoring,
          },
          selectedQuestions: serializeSelectedQuestions(items),
          isTemplate: false,
          headerSchoolName: schoolName,
          headerTeacherName: teacherName,
          headerInstructions: instructions,
        };

        let savedId = activeBlueprintId;
        if (activeBlueprintId) {
          await apiFetch(`/api/teacher/exam-builder/blueprints/${activeBlueprintId}`, {
            method: 'PUT',
            body: JSON.stringify(payload),
          });
        } else {
          const res = await apiFetch<{ id: number }>(`/api/teacher/exam-builder/blueprints`, {
            method: 'POST',
            body: JSON.stringify(payload),
          });
          savedId = res.id;
          setActiveBlueprintId(res.id);
        }
        setBlueprintStatus(effectiveStatus);
        setAutosaveState('saved');
        if (!opts?.silent) {
          setNotice('آزمون با تصویر مستقل سؤالات در پایگاه داده ذخیره شد.');
        }
        const bpRes = await apiFetch<{ blueprints: BlueprintItem[] }>(`/api/teacher/exam-builder/blueprints`);
        setBlueprints(bpRes.blueprints || []);
        return savedId;
      } catch (err) {
        setAutosaveState('error');
        if (!opts?.silent) {
          setError(err instanceof Error ? err.message : 'خطا در ذخیره آزمون');
        }
        return null;
      }
    },
    [
      activeBlueprintId,
      blueprintStatus,
      chapterQuotas,
      diffEasy,
      diffHard,
      diffMedium,
      durationMinutes,
      examKind,
      grade,
      instructions,
      items,
      multiGradeEnabled,
      multiGrades,
      promptText,
      quotaMode,
      schoolName,
      selectedChapters,
      selectedClassId,
      serializeSelectedQuestions,
      smartScoring,
      teacherName,
      title,
      totalPoints,
      totalQuestions,
      typeQuotas,
    ]
  );

  // Debounced autosave while editing an active exam with items
  useEffect(() => {
    if (items.length === 0) return;
    if (skipNextAutosaveRef.current) {
      skipNextAutosaveRef.current = false;
      return;
    }
    const timer = window.setTimeout(() => {
      void saveBlueprint({ silent: true });
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [items, title, totalPoints, durationMinutes, instructions, schoolName, teacherName]);

  // Execute smart exam generation
  const runGenerate = useCallback(
    async (overrides?: {
      grade?: 7 | 8 | 9;
      grades?: Array<7 | 8 | 9>;
      chapters?: string[];
      topics?: string[];
      totalQuestions?: number;
      totalPoints?: number;
      durationMinutes?: number;
      difficultyRatios?: { easy: number; medium: number; hard: number };
      difficultyCounts?: { easy?: number; medium?: number; hard?: number } | null;
      typeQuotas?: Record<string, number>;
      title?: string;
      examKind?: 'continuous' | 'term1' | 'term2' | 'custom';
      prioritizeTopics?: string[];
    }) => {
      setError('');
      setNotice('');
      setLoading(true);
      try {
        const effGrade = overrides?.grade || grade;
        const effGrades =
          overrides?.grades && overrides.grades.length > 0
            ? overrides.grades
            : multiGradeEnabled
              ? multiGrades
              : [effGrade];
        const effChapters = overrides?.chapters ?? selectedChapters;
        const effCount = overrides?.totalQuestions ?? totalQuestions;
        const effPts = overrides?.totalPoints ?? totalPoints;
        const effDur = overrides?.durationMinutes ?? durationMinutes;
        const effTypeQuotas = overrides?.typeQuotas ?? typeQuotas;

        const chapterQuotasPayload =
          quotaMode === 'count'
            ? effChapters.map((ch) => ({ chapter: ch, count: chapterQuotas[ch] || 0 }))
            : quotaMode === 'percent'
              ? effChapters.map((ch) => ({ chapter: ch, weightPercent: chapterQuotas[ch] || 0 }))
              : undefined;

        const cleanedTypeQuotas: Record<string, number> = {};
        for (const [k, v] of Object.entries(effTypeQuotas)) {
          if (v > 0) cleanedTypeQuotas[k] = v;
        }

        const res = await apiFetch<{
          items: ProposalItem[];
          currentTotalPoints: number;
          suggestedDurationMinutes: number;
          durationWarning: string | null;
          nearDuplicatesSkipped: number;
          shortages: ExamShortage[];
        }>(`/api/teacher/exam-builder/generate`, {
          method: 'POST',
          body: JSON.stringify({
            grade: effGrade,
            grades: effGrades,
            lesson: 'ریاضی',
            chapters: effChapters,
            topics: overrides?.topics,
            totalQuestions: effCount,
            totalPoints: effPts,
            durationMinutes: effDur,
            chapterQuotaMode: quotaMode,
            chapterQuotas: chapterQuotasPayload,
            typeQuotas: Object.keys(cleanedTypeQuotas).length > 0 ? cleanedTypeQuotas : undefined,
            difficultyRatios: overrides?.difficultyRatios || {
              easy: diffEasy,
              medium: diffMedium,
              hard: diffHard,
            },
            difficultyCounts: overrides?.difficultyCounts || null,
            smartScoring,
            prioritizeTopics: overrides?.prioritizeTopics,
          }),
        });

        skipNextAutosaveRef.current = true;
        setItems(res.items || []);
        setShortages(res.shortages || []);
        setSuggestedDuration(res.suggestedDurationMinutes);
        setDurationWarning(res.durationWarning);
        setNearDupSkipped(res.nearDuplicatesSkipped || 0);
        setAiDrafts([]);
        if (overrides?.title) setTitle(overrides.title);
        if (overrides?.examKind) setExamKind(overrides.examKind);
        setActiveBlueprintId(null);
        setBlueprintStatus('draft');
        setBlueprintVersion(1);
        setAutosaveState('idle');
        setStep(2);

        if ((res.items || []).length === 0) {
          setNotice('در این محدوده هیچ سؤال تأییدشده‌ای در بانک سؤال موجود نیست؛ می‌توانید از دکمه تولید پیش‌نویس هوش مصنوعی استفاده کنید یا فصل دیگری انتخاب نمایید.');
        } else if ((res.shortages || []).length > 0) {
          setNotice(
            `${toPersianDigits(res.items.length)} سؤال تأییدشده انتخاب شد. کمبودهای باقی‌مانده در کادر هشدار مشخص شده‌اند.`
          );
        } else {
          setNotice(
            `آزمون با ${toPersianDigits(res.items.length)} سؤال متوازن و بارم دقیق ${toPersianDigits(res.currentTotalPoints)} نمره ساخته شد.`
          );
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'خطا در تولید هوشمند آزمون');
      } finally {
        setLoading(false);
      }
    },
    [
      chapterQuotas,
      diffEasy,
      diffHard,
      diffMedium,
      durationMinutes,
      grade,
      multiGradeEnabled,
      multiGrades,
      quotaMode,
      selectedChapters,
      smartScoring,
      totalPoints,
      totalQuestions,
      typeQuotas,
    ]
  );

  // Step 1 Primary Action: Parse NL request (if typed) and generate directly
  const handleSmartRequest = async (overrideText?: string) => {
    const query = (overrideText ?? promptText).trim();
    if (!query) {
      // Fallback: if teacher used quick chapter/grade picker without typing text
      await runGenerate();
      return;
    }

    setError('');
    setNotice('');
    setClarificationMsg(null);
    setDefaultsInfo([]);
    setLoading(true);
    try {
      const res = await apiFetch<{
        parsed: {
          title: string;
          grade: 7 | 8 | 9;
          grades: Array<7 | 8 | 9>;
          chapters: string[];
          topics: string[];
          totalQuestions: number;
          totalPoints: number;
          durationMinutes: number;
          examKind: 'continuous' | 'term1' | 'term2' | 'custom';
          difficultyRatios: { easy: number; medium: number; hard: number };
          difficultyCounts: { easy?: number; medium?: number; hard?: number } | null;
          typeQuotas: Record<string, number>;
          weakTopicsOnly: boolean;
          taughtTopicsOnly: boolean;
          defaultsApplied: string[];
          missingClarification: string | null;
        };
      }>(`/api/teacher/exam-builder/parse-request`, {
        method: 'POST',
        body: JSON.stringify({ text: query, defaultGrade: grade, lesson: 'ریاضی' }),
      });

      const p = res.parsed;
      setGrade(p.grade);
      if (p.grades.length > 1) {
        setMultiGradeEnabled(true);
        setMultiGrades(p.grades);
      } else {
        setMultiGradeEnabled(false);
        setMultiGrades([p.grade]);
      }
      setSelectedChapters(p.chapters);
      setTotalQuestions(p.totalQuestions);
      setTotalPoints(p.totalPoints);
      setDurationMinutes(p.durationMinutes);
      setTitle(p.title);
      setExamKind(p.examKind);
      setDiffEasy(p.difficultyRatios.easy);
      setDiffMedium(p.difficultyRatios.medium);
      setDiffHard(p.difficultyRatios.hard);
      setTypeQuotas(p.typeQuotas || {});
      setDefaultsInfo(p.defaultsApplied || []);

      if (p.missingClarification) {
        setClarificationMsg(p.missingClarification);
        setLoading(false);
        return;
      }

      // If weak topics requested and analytics exists, prioritize them
      const weakTopicNames =
        p.weakTopicsOnly && analytics?.hasSufficientData
          ? analytics.weakTopics.map((wt) => wt.topic)
          : undefined;
      const weakChapNames =
        p.weakTopicsOnly && analytics?.hasSufficientData && p.chapters.length === 0
          ? Array.from(new Set(analytics.weakChapters.filter((w) => w.avgPercent < 70).map((w) => w.chapter)))
          : p.chapters;

      await runGenerate({
        grade: p.grade,
        grades: p.grades,
        chapters: weakChapNames,
        topics: p.topics.length > 0 ? p.topics : undefined,
        totalQuestions: p.totalQuestions,
        totalPoints: p.totalPoints,
        durationMinutes: p.durationMinutes,
        difficultyRatios: p.difficultyRatios,
        difficultyCounts: p.difficultyCounts,
        typeQuotas: p.typeQuotas || {},
        title: p.title,
        examKind: p.examKind,
        prioritizeTopics: weakTopicNames,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تحلیل درخواست');
      setLoading(false);
    }
  };

  // AI Gap-Fill (strictly creates pending_review drafts!)
  const handleAiFillShortage = async (chapter: string, missingCount: number) => {
    setError('');
    setAiFilling(true);
    try {
      const targetChapter = chapter.startsWith('کل ')
        ? selectedChapters[0] || chapters[0]?.title || 'فصل ۱'
        : chapter;
      const res = await apiFetch<{ drafts: AiDraftQuestion[]; notice: string }>(
        `/api/teacher/exam-builder/ai-fill`,
        {
          method: 'POST',
          body: JSON.stringify({
            grade,
            lesson: 'ریاضی',
            chapter: targetChapter,
            topic: '',
            type: 'descriptive',
            difficulty: 'medium',
            count: Math.min(5, Math.max(1, missingCount)),
          }),
        }
      );
      setAiDrafts((prev) => [...res.drafts, ...prev]);
      setNotice(res.notice);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تولید پیش‌نویس هوش مصنوعی');
    } finally {
      setAiFilling(false);
    }
  };

  const handleApproveAndAddDraft = async (draft: AiDraftQuestion) => {
    setError('');
    try {
      await apiFetch(`/api/teacher/bank/questions/${draft.id}/review`, {
        method: 'POST',
        body: JSON.stringify({ action: 'approve' }),
      });
      setAiDrafts((prev) => prev.filter((d) => d.id !== draft.id));
      const added: BuilderQuestion = {
        id: draft.id,
        grade: draft.grade,
        chapter: draft.chapter,
        lesson: 'ریاضی',
        topic: draft.topic,
        type: draft.type,
        difficulty: draft.difficulty,
        promptHtml: draft.promptHtml,
        correctAnswer: { text: draft.correctAnswerText },
        gradingRubric: draft.gradingRubric,
        solutionExplanation: draft.solutionExplanation,
        defaultPoints: draft.defaultPoints,
        sourceType: 'ai_generated',
        options: draft.options,
      };
      setItems((prev) => [
        ...prev,
        { order: prev.length + 1, question: added, points: draft.defaultPoints },
      ]);
      setNotice(`سؤال #${toPersianDigits(draft.id)} با تأیید شما وارد بانک سؤال و به این آزمون اضافه شد.`);
      void loadReferenceData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تأیید پیش‌نویس');
    }
  };

  const handleRejectDraft = async (draftId: number) => {
    try {
      await apiFetch(`/api/teacher/bank/questions/${draftId}/review`, {
        method: 'POST',
        body: JSON.stringify({ action: 'reject' }),
      });
      setAiDrafts((prev) => prev.filter((d) => d.id !== draftId));
      setNotice('پیش‌نویس رد شد و وارد آزمون یا بانک اصلی نشد.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در رد پیش‌نویس');
    }
  };

  const handleRebalancePoints = async () => {
    if (items.length === 0) return;
    try {
      const res = await apiFetch<{ suggestedPoints: number[] }>(
        `/api/teacher/exam-builder/suggest-points`,
        {
          method: 'POST',
          body: JSON.stringify({
            items: items.map((i) => ({
              type: i.question.type,
              difficulty: i.question.difficulty,
              promptHtml: i.question.promptHtml,
              chapter: i.question.chapter,
              defaultPoints: i.question.defaultPoints,
            })),
            targetTotalPoints: totalPoints,
          }),
        }
      );
      setItems((prev) =>
        prev.map((it, idx) => ({
          ...it,
          points: res.suggestedPoints[idx] ?? it.points,
        }))
      );
      setNotice(`بارم‌ها به‌صورت هوشمند (بر اساس دشواری، نوع و بخش‌های سؤال) روی جمع دقیق ${toPersianDigits(totalPoints)} نمره تنظیم شدند.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تنظیم خودکار بارم');
    }
  };

  const moveItem = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    [next[idx], next[target]] = [next[target], next[idx]];
    setItems(next.map((item, i) => ({ ...item, order: i + 1 })));
  };

  const removeItem = (idx: number) => {
    setItems((prev) => prev.filter((_, i) => i !== idx).map((item, i) => ({ ...item, order: i + 1 })));
  };

  const openSwapModal = async (idx: number) => {
    setSwapIdx(idx);
    setSwapCandidates([]);
    try {
      const res = await apiFetch<{ candidates: BuilderQuestion[] }>(
        `/api/teacher/exam-builder/swap-candidates`,
        {
          method: 'POST',
          body: JSON.stringify({
            questionId: items[idx].question.id,
            excludeIds: items.map((i) => i.question.id),
          }),
        }
      );
      setSwapCandidates(res.candidates || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دریافت سؤال‌های جایگزین');
    }
  };

  const applySwap = (candidate: BuilderQuestion) => {
    if (swapIdx === null) return;
    setItems((prev) =>
      prev.map((it, i) => (i === swapIdx ? { ...it, question: candidate } : it))
    );
    setSwapIdx(null);
  };

  const openAddModal = async () => {
    setAddModalOpen(true);
    try {
      const res = await apiFetch<{ questions: BuilderQuestion[] }>(
        `/api/teacher/bank/questions?grade=${grade}&approvalStatus=approved`
      );
      const used = new Set(items.map((i) => i.question.id));
      setApprovedPool((res.questions || []).filter((q) => !used.has(q.id)));
    } catch {
      setApprovedPool([]);
    }
  };

  const openEditModal = (idx: number) => {
    setEditingItemIdx(idx);
    setEditPromptVal(items[idx].question.promptHtml);
    setEditPointsVal(items[idx].points);
  };

  const saveEditItem = () => {
    if (editingItemIdx === null) return;
    setItems((prev) =>
      prev.map((it, i) =>
        i === editingItemIdx
          ? {
              ...it,
              points: roundQuarter(Math.max(0.25, Number(editPointsVal) || 1)),
              question: { ...it.question, promptHtml: editPromptVal },
            }
          : it
      )
    );
    setEditingItemIdx(null);
  };

  const openRevisionsModal = async () => {
    if (!activeBlueprintId) return;
    setRevisionsModalOpen(true);
    try {
      const res = await apiFetch<{ revisions: BlueprintRevisionRow[] }>(
        `/api/teacher/exam-builder/blueprints/${activeBlueprintId}/revisions`
      );
      setRevisions(res.revisions || []);
    } catch {
      setRevisions([]);
    }
  };

  const loadBlueprintIntoBuilder = useCallback((bp: BlueprintItem) => {
    skipNextAutosaveRef.current = true;
    setActiveBlueprintId(bp.id);
    setTitle(bp.title);
    setGrade(bp.grade);
    setExamKind(bp.examKind);
    setBlueprintStatus(bp.status || 'draft');
    setBlueprintVersion(bp.versionNumber || 1);
    setSelectedClassId(bp.classId ?? '');
    setPromptText(bp.lastPromptText || '');
    setTotalPoints(bp.totalPoints);
    setDurationMinutes(bp.durationMinutes);
    setSchoolName(bp.headerSchoolName || '');
    setTeacherName(bp.headerTeacherName || '');
    setInstructions(bp.headerInstructions || '');
    if (Array.isArray(bp.config?.selectedChapters)) {
      setSelectedChapters(bp.config.selectedChapters as string[]);
    }
    const loadedItems: ProposalItem[] = (bp.selectedQuestions || []).map((entry, idx) => {
      const q: BuilderQuestion = entry.snapshot
        ? {
            ...entry.snapshot,
            promptHtml: entry.overridePromptHtml ?? entry.snapshot.promptHtml,
          }
        : {
            id: entry.questionId,
            grade: bp.grade,
            chapter: '',
            lesson: bp.lesson,
            topic: '',
            type: 'descriptive',
            difficulty: 'medium',
            promptHtml: entry.overridePromptHtml || '(در دسترس نیست)',
            defaultPoints: entry.points,
            options: [],
          };
      return {
        order: entry.order || idx + 1,
        question: q,
        points: entry.points,
      };
    });
    setItems(loadedItems);
    setShortages([]);
    setAutosaveState('saved');
    setViewMode('builder');
    setStep(2);
    setNotice(`آزمون «${bp.title}» با تصویر مستقل سؤالات بارگذاری شد.`);
  }, []);

  const handleRestoreRevision = async (revId: number) => {
    if (!activeBlueprintId) return;
    try {
      const res = await apiFetch<{ blueprint: BlueprintItem }>(
        `/api/teacher/exam-builder/blueprints/${activeBlueprintId}/restore/${revId}`,
        { method: 'POST' }
      );
      loadBlueprintIntoBuilder(res.blueprint);
      setRevisionsModalOpen(false);
      setNotice('نسخه انتخاب‌شده با موفقیت بازیابی شد.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در بازیابی نسخه');
    }
  };

  const handleDuplicateBlueprint = async (id: number) => {
    try {
      await apiFetch(`/api/teacher/exam-builder/blueprints/${id}/duplicate`, { method: 'POST' });
      setNotice('کپی مستقل از آزمون ساخته شد؛ آزمون اصلی دست‌نخورده باقی ماند.');
      await loadReferenceData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در کپی آزمون');
    }
  };

  const handleNewVersionBlueprint = async (id: number) => {
    try {
      const res = await apiFetch<{ id: number; versionNumber: number; title: string }>(
        `/api/teacher/exam-builder/blueprints/${id}/new-version`,
        { method: 'POST' }
      );
      setNotice(`نسخه جدید «${res.title}» ساخته شد؛ نسخه قبلی کاملاً مستقل حفظ شد.`);
      await loadReferenceData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ساخت نسخه جدید');
    }
  };

  const handleConfirmDeleteBlueprint = async () => {
    if (!deleteConfirmId) return;
    try {
      await apiFetch(`/api/teacher/exam-builder/blueprints/${deleteConfirmId}`, { method: 'DELETE' });
      if (activeBlueprintId === deleteConfirmId) {
        setActiveBlueprintId(null);
      }
      setDeleteConfirmId(null);
      setNotice('آزمون ذخیره‌شده حذف شد.');
      await loadReferenceData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در حذف آزمون');
    }
  };

  // Word-compatible .doc export (Student vs Teacher mode)
  const handleExportWord = async (mode: 'student' | 'teacher') => {
    if (items.length === 0) return;
    setExportingWord(true);
    setError('');
    try {
      const payload = {
        title: title.trim() || 'آزمون ریاضی',
        grade,
        lesson: 'ریاضی',
        durationMinutes,
        schoolName,
        teacherName,
        instructions,
        mode,
        answerSpaceLines: showAnswerSpace ? 3 : 1,
        items: items.map((it, idx) => ({
          order: idx + 1,
          points: it.points,
          promptHtml: it.question.promptHtml,
          type: it.question.type,
          chapter: it.question.chapter,
          imageUrl: it.question.imageUrl,
          images: it.question.images,
          options:
            mode === 'teacher'
              ? it.question.options?.map((o) => ({ label: o.label, isCorrect: o.isCorrect }))
              : it.question.options?.map((o) => ({ label: o.label })),
          ...(mode === 'teacher'
            ? {
                correctAnswerText: String(it.question.correctAnswer?.text || ''),
                solutionExplanation: it.question.solutionExplanation || '',
                gradingRubric: it.question.gradingRubric || '',
              }
            : {}),
        })),
      };

      const res = await fetch('/api/teacher/exam-builder/export-word', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        throw new Error('خطا در تولید فایل Word');
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = `${(title || 'azmoon').replace(/\s+/g, '-')}-${mode === 'teacher' ? 'teacher-key' : 'student'}.doc`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(objUrl);
      setNotice(
        mode === 'teacher'
          ? 'فایل Word نسخه معلم (همراه پاسخنامه) دانلود شد.'
          : 'فایل Word نسخه دانش‌آموز (بدون پاسخنامه) دانلود شد.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در خروجی Word');
    } finally {
      setExportingWord(false);
    }
  };

  // Publish as Online Exam
  const handlePublishOnlineExam = async () => {
    if (items.length === 0) {
      setError('ابتدا حداقل یک سؤال تأییدشده انتخاب کنید.');
      return;
    }
    if (!selectedClassId) {
      setError('برای انتشار آنلاین، ابتدا یک کلاس فعال انتخاب کنید (در صورت نبود کلاس، از بخش کلاس‌ها ایجاد نمایید).');
      return;
    }
    setPublishing(true);
    setError('');
    try {
      const savedBpId = await saveBlueprint({ silent: true, forceStatus: 'ready' });
      const res = await apiFetch<{ examId: number; accessCode: string; totalPoints: number }>(
        `/api/teacher/exam-builder/blueprints/create-online-exam`,
        {
          method: 'POST',
          body: JSON.stringify({
            blueprintId: savedBpId || undefined,
            title: title.trim() || 'آزمون ریاضی',
            grade,
            classId: Number(selectedClassId),
            lesson: 'ریاضی',
            durationMinutes,
            totalPoints: currentTotalPoints,
            startAt: onlineStartAt || undefined,
            endAt: onlineEndAt || undefined,
            accessCode: onlineAccessCode.trim() || undefined,
            questions: items.map((i) => ({ questionId: i.question.id, points: i.points })),
          }),
        }
      );
      setBlueprintStatus('published');
      setNotice(
        `آزمون آنلاین #${toPersianDigits(res.examId)} با موفقیت ساخته شد! کد ورود دانش‌آموزان: ${res.accessCode}`
      );
      void loadReferenceData();
      if (onExamCreatedOnline) onExamCreatedOnline();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در انتشار آزمون آنلاین');
    } finally {
      setPublishing(false);
    }
  };

  const toggleChapter = (chapterTitle: string) => {
    setSelectedChapters((prev) =>
      prev.includes(chapterTitle) ? prev.filter((c) => c !== chapterTitle) : [...prev, chapterTitle]
    );
  };

  const printableItems = useMemo(
    () =>
      items.map((it, idx) => ({
        order: idx + 1,
        questionId: it.question.id,
        points: it.points,
        type: it.question.type,
        difficulty: it.question.difficulty,
        chapter: it.question.chapter,
        promptHtml: it.question.promptHtml,
        imageUrl: it.question.imageUrl,
        images: it.question.images,
        diagramJson: it.question.diagramJson,
        options: showAnswerKey
          ? it.question.options
          : it.question.options?.map((o) => ({ label: o.label })),
        solutionExplanation: showAnswerKey ? it.question.solutionExplanation : undefined,
        correctAnswerText: showAnswerKey ? String(it.question.correctAnswer?.text || '') : undefined,
        gradingRubric: showAnswerKey ? it.question.gradingRubric : undefined,
      })),
    [items, showAnswerKey]
  );

  const filteredBlueprints = useMemo(() => {
    return blueprints.filter((bp) => {
      if (libGradeFilter && String(bp.grade) !== libGradeFilter) return false;
      if (libStatusFilter && bp.status !== libStatusFilter) return false;
      if (libSearch.trim()) {
        const q = libSearch.trim().toLowerCase();
        return (
          bp.title.toLowerCase().includes(q) ||
          (bp.lastPromptText || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [blueprints, libGradeFilter, libStatusFilter, libSearch]);

  const stepsMeta: Array<{ num: 1 | 2 | 3 | 4; label: string }> = [
    { num: 1, label: 'درخواست آزمون' },
    { num: 2, label: 'ساخت و بازبینی' },
    { num: 3, label: 'پیش‌نمایش برگه A4' },
    { num: 4, label: 'ذخیره یا انتشار' },
  ];

  return (
    <div className="space-y-4">
      {/* Top Bar: Mode Switch + Stepper */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-3 sm:p-4 no-print">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setViewMode('builder')}
            className={`inline-flex h-9 items-center gap-1.5 rounded-xl px-3.5 text-xs font-bold transition ${
              viewMode === 'builder'
                ? 'bg-blue-600 text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            ساخت آزمون هوشمند
          </button>
          <button
            type="button"
            onClick={() => setViewMode('library')}
            className={`inline-flex h-9 items-center gap-1.5 rounded-xl px-3.5 text-xs font-bold transition ${
              viewMode === 'library'
                ? 'bg-blue-600 text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <FolderOpen className="h-3.5 w-3.5" />
            آزمون‌های ذخیره‌شده ({toPersianDigits(blueprints.length)})
          </button>
        </div>

        {viewMode === 'builder' && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {stepsMeta.map((s, idx) => {
              const canJump = s.num === 1 || items.length > 0;
              const isActive = step === s.num;
              const isDone = step > s.num && items.length > 0;
              return (
                <React.Fragment key={s.num}>
                  <button
                    type="button"
                    disabled={!canJump}
                    onClick={() => setStep(s.num)}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 font-semibold transition disabled:opacity-45 ${
                      isActive
                        ? 'bg-blue-600 text-white'
                        : isDone
                          ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-white/25 text-[10px] font-bold">
                      {toPersianDigits(s.num)}
                    </span>
                    <span className="hidden sm:inline">{s.label}</span>
                  </button>
                  {idx < stepsMeta.length - 1 && (
                    <ArrowLeft className="h-3 w-3 text-slate-400" />
                  )}
                </React.Fragment>
              );
            })}
          </div>
        )}
      </div>

      {/* Feedback banners */}
      {error && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800 no-print">
          <span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4 shrink-0" />{error}</span>
          <button type="button" onClick={() => setError('')}><X className="h-4 w-4" /></button>
        </div>
      )}
      {notice && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800 no-print">
          <span className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4 shrink-0" />{notice}</span>
          <button type="button" onClick={() => setNotice('')}><X className="h-4 w-4" /></button>
        </div>
      )}

      {/* ==================== LIBRARY VIEW ==================== */}
      {viewMode === 'library' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2.5 rounded-2xl border border-slate-200 bg-white p-4">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="pointer-events-none absolute right-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                type="text"
                value={libSearch}
                onChange={(e) => setLibSearch(e.target.value)}
                placeholder="جستجو بر اساس عنوان یا درخواست آزمون..."
                className="h-9 w-full rounded-xl border border-slate-300 bg-white pr-9 pl-3 text-xs"
              />
            </div>
            <select
              value={libGradeFilter}
              onChange={(e) => setLibGradeFilter(e.target.value as '' | '7' | '8' | '9')}
              className="h-9 rounded-xl border border-slate-300 bg-white px-3 text-xs"
            >
              <option value="">همه پایه‌ها</option>
              <option value="7">پایه هفتم</option>
              <option value="8">پایه هشتم</option>
              <option value="9">پایه نهم</option>
            </select>
            <select
              value={libStatusFilter}
              onChange={(e) => setLibStatusFilter(e.target.value as '' | BlueprintItem['status'])}
              className="h-9 rounded-xl border border-slate-300 bg-white px-3 text-xs"
            >
              <option value="">همه وضعیت‌ها</option>
              <option value="draft">پیش‌نویس</option>
              <option value="ready">آماده برگزاری</option>
              <option value="published">منتشرشده</option>
              <option value="ended">پایان‌یافته</option>
            </select>
          </div>

          {filteredBlueprints.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center space-y-2">
              <FolderOpen className="mx-auto h-8 w-8 text-slate-400" />
              <div className="text-sm font-semibold text-slate-700">هنوز آزمونی ذخیره نشده است</div>
              <p className="text-xs text-slate-500">با رفتن به بخش «ساخت آزمون هوشمند»، فقط با یک جمله آزمون خود را بسازید.</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {filteredBlueprints.map((bp) => {
                const st = STATUS_META[bp.status] || STATUS_META.draft;
                return (
                  <div
                    key={bp.id}
                    className="rounded-2xl border border-slate-200 bg-white p-4 flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h4 className="text-sm font-bold text-slate-900">{bp.title}</h4>
                        <div className="flex items-center gap-1.5">
                          <span className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold ${st.cls}`}>
                            {st.label}
                          </span>
                          <span className="rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                            نسخه {toPersianDigits(bp.versionNumber || 1)}
                          </span>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600">
                        <span>پایه {toPersianDigits(bp.grade)}</span>
                        <span>{toPersianDigits(bp.selectedQuestions?.length || 0)} سؤال</span>
                        <span>{toPersianDigits(bp.totalPoints)} نمره</span>
                        <span>{toPersianDigits(bp.durationMinutes)} دقیقه</span>
                        <span className="text-slate-400">{formatJalaliShort(bp.updatedAt)}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100">
                      <button
                        type="button"
                        onClick={() => loadBlueprintIntoBuilder(bp)}
                        className="inline-flex h-8 items-center gap-1 rounded-lg bg-blue-600 px-3 text-xs font-semibold text-white hover:bg-blue-700"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        باز کردن
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDuplicateBlueprint(bp.id)}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-300 px-2.5 text-xs text-slate-700 hover:bg-slate-50"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        کپی
                      </button>
                      <button
                        type="button"
                        onClick={() => handleNewVersionBlueprint(bp.id)}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                      >
                        <GitBranch className="h-3.5 w-3.5" />
                        نسخه جدید
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteConfirmId(bp.id)}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 text-xs text-rose-700 hover:bg-rose-100 mr-auto"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        حذف
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ==================== STEP 1: NATURAL LANGUAGE REQUEST ==================== */}
      {viewMode === 'builder' && step === 1 && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-blue-200 bg-white p-5 sm:p-6 space-y-4">
            <div className="space-y-1">
              <h3 className="text-base sm:text-lg font-extrabold text-slate-900 flex items-center gap-2">
                <Sparkles className="h-5 w-5 text-blue-600" />
                ساخت آزمون جدید — فقط هدفتان را بنویسید
              </h3>
              <p className="text-xs text-slate-600 leading-5">
                پایه، فصل‌ها، تعداد سؤال، بارم کل، زمان یا سطح دشواری را به فارسی ساده بنویسید؛ سامانه سؤال‌ها را فقط از بانک تأییدشده انتخاب کرده، بارم‌بندی هوشمند و برگه‌ی A4 آماده می‌سازد.
              </p>
            </div>

            <textarea
              value={promptText}
              onChange={(e) => setPromptText(e.target.value)}
              rows={3}
              placeholder="مثلاً: یک آزمون ۲۰ نمره‌ای ریاضی نهم از فصل ۱ و ۲ با ۸ سؤال متوازن و زمان ۴۵ دقیقه بساز..."
              className="w-full rounded-2xl border border-slate-300 bg-slate-50 p-4 text-sm leading-7 focus:border-blue-500 focus:bg-white focus:outline-none"
            />

            {/* Example prompt chips */}
            <div className="flex flex-wrap gap-2">
              {QUICK_EXAMPLES.map((ex) => (
                <button
                  key={ex}
                  type="button"
                  onClick={() => setPromptText(ex)}
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px] text-slate-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-800 transition"
                >
                  {ex}
                </button>
              ))}
            </div>

            {/* Single clarifying question (if truly ambiguous) */}
            {clarificationMsg && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  {clarificationMsg}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setClarificationMsg(null);
                    void runGenerate();
                  }}
                  className="rounded-lg bg-amber-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-amber-700"
                >
                  ادامه با انتخاب‌های پایین
                </button>
              </div>
            )}

            {defaultsInfo.length > 0 && !clarificationMsg && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
                پیش‌فرض‌های اعمال‌شده: {defaultsInfo.join(' · ')}
              </div>
            )}

            {/* Quick Grade + Chapter Pills (Live Approved Counts) */}
            <div className="pt-2 border-t border-slate-100 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-slate-700">پایه:</span>
                  {([7, 8, 9] as const).map((g) => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => {
                        setGrade(g);
                        if (!multiGradeEnabled) {
                          setMultiGrades([g]);
                          setSelectedChapters([]);
                        }
                      }}
                      className={`h-8 rounded-lg px-3 text-xs font-bold transition ${
                        grade === g
                          ? 'bg-blue-600 text-white'
                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      {g === 7 ? 'هفتم' : g === 8 ? 'هشتم' : 'نهم'}
                    </button>
                  ))}
                  <span className="text-[11px] text-slate-500 mr-2 tabular-nums">
                    موجودی تأییدشده: <strong className="text-emerald-700">{toPersianDigits(inventory?.approvedTotal || 0)}</strong> سؤال
                    {inventory && inventory.pendingReviewCount > 0 && (
                      <span className="text-amber-700 mr-1.5">
                        ({toPersianDigits(inventory.pendingReviewCount)} در انتظار تأیید)
                      </span>
                    )}
                  </span>
                </div>

                {taughtChapters.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const forGrade = taughtChapters.filter((tc) => tc.grade === grade).map((tc) => tc.chapter);
                      setSelectedChapters(forGrade);
                    }}
                    className="text-[11px] font-semibold text-blue-700 hover:underline"
                  >
                    انتخاب همه فصل‌های دارای سؤال ({toPersianDigits(taughtChapters.filter((t) => t.grade === grade).length)})
                  </button>
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                {chapters.map((ch) => {
                  const cnt = inventory?.byChapter?.[ch.title]?.total || 0;
                  const active = selectedChapters.includes(ch.title);
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => toggleChapter(ch.title)}
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs transition ${
                        active
                          ? 'border-blue-600 bg-blue-50 font-bold text-blue-800'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <span>{ch.title}</span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] tabular-nums ${
                          cnt > 0
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-slate-100 text-slate-500'
                        }`}
                      >
                        {toPersianDigits(cnt)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Primary CTA + Collapsible Advanced Settings */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <button
                type="button"
                disabled={loading}
                onClick={() => handleSmartRequest()}
                className="inline-flex h-11 items-center gap-2 rounded-xl bg-blue-600 px-6 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-60 shadow-sm"
              >
                {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                ساخت هوشمند آزمون
              </button>

              <button
                type="button"
                onClick={() => setAdvancedOpen((v) => !v)}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-300 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Settings2 className="h-3.5 w-3.5" />
                تنظیمات پیشرفته
                {advancedOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>
            </div>

            {advancedOpen && (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs">
                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">تعداد سؤال</span>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={totalQuestions}
                    onChange={(e) => setTotalQuestions(Math.max(1, Number(e.target.value) || 1))}
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">بارم کل (نمره)</span>
                  <input
                    type="number"
                    step={0.5}
                    min={1}
                    max={200}
                    value={totalPoints}
                    onChange={(e) => setTotalPoints(Math.max(1, Number(e.target.value) || 20))}
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">مدت زمان (دقیقه)</span>
                  <input
                    type="number"
                    min={5}
                    max={300}
                    value={durationMinutes}
                    onChange={(e) => setDurationMinutes(Math.max(5, Number(e.target.value) || 45))}
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3"
                  />
                </label>

                <div className="space-y-1">
                  <span className="font-semibold text-slate-700">نسبت دشواری (آسان / متوسط / دشوار ٪)</span>
                  <div className="grid grid-cols-3 gap-1.5">
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={diffEasy}
                      onChange={(e) => setDiffEasy(Number(e.target.value) || 0)}
                      className="h-9 rounded-lg border border-slate-300 bg-white px-2 text-center"
                      title="آسان"
                    />
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={diffMedium}
                      onChange={(e) => setDiffMedium(Number(e.target.value) || 0)}
                      className="h-9 rounded-lg border border-slate-300 bg-white px-2 text-center"
                      title="متوسط"
                    />
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={diffHard}
                      onChange={(e) => setDiffHard(Number(e.target.value) || 0)}
                      className="h-9 rounded-lg border border-slate-300 bg-white px-2 text-center"
                      title="دشوار"
                    />
                  </div>
                </div>

                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">نحوه سهمیه‌بندی فصل‌ها</span>
                  <select
                    value={quotaMode}
                    onChange={(e) => setQuotaMode(e.target.value as 'auto' | 'count' | 'percent')}
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3"
                  >
                    <option value="auto">خودکار و متوازن</option>
                    <option value="count">تعداد دقیق از هر فصل</option>
                    <option value="percent">درصد وزنی هر فصل</option>
                  </select>
                </label>

                <div className="flex flex-col justify-center gap-2 pt-3">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={smartScoring}
                      onChange={(e) => setSmartScoring(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    بارم‌بندی خودکار هوشمند (بر اساس دشواری و بخش‌ها)
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={multiGradeEnabled}
                      onChange={(e) => {
                        setMultiGradeEnabled(e.target.checked);
                        if (e.target.checked) setMultiGrades([7, 8, 9]);
                        else setMultiGrades([grade]);
                      }}
                      className="rounded border-slate-300"
                    />
                    آزمون ترکیبی چند پایه (هفتم، هشتم و نهم)
                  </label>
                </div>

                {quotaMode !== 'auto' && selectedChapters.length > 0 && (
                  <div className="md:col-span-2 lg:col-span-3 space-y-2 border-t border-slate-200 pt-3">
                    <span className="font-semibold text-slate-700">
                      {quotaMode === 'count' ? 'تعداد سؤال برای هر فصل:' : 'درصد سهم هر فصل:'}
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                      {selectedChapters.map((ch) => (
                        <label key={ch} className="flex items-center justify-between gap-2 rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
                          <span className="truncate">{ch}</span>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            value={chapterQuotas[ch] || 0}
                            onChange={(e) =>
                              setChapterQuotas((prev) => ({ ...prev, [ch]: Number(e.target.value) || 0 }))
                            }
                            className="h-7 w-16 rounded border border-slate-300 px-2 text-center"
                          />
                        </label>
                      ))}
                    </div>
                  </div>
                )}

                <div className="md:col-span-2 lg:col-span-3 space-y-2 border-t border-slate-200 pt-3">
                  <span className="font-semibold text-slate-700">سهمیه نوع سؤال (اختیاری):</span>
                  <div className="flex flex-wrap gap-2">
                    {ALL_TYPES.map((t) => (
                      <label key={t} className="inline-flex items-center gap-1.5 rounded-lg bg-white border border-slate-200 px-2.5 py-1">
                        <span>{QUESTION_TYPE_LABELS[t]}</span>
                        <input
                          type="number"
                          min={0}
                          max={50}
                          value={typeQuotas[t] || 0}
                          onChange={(e) =>
                            setTypeQuotas((prev) => ({ ...prev, [t]: Number(e.target.value) || 0 }))
                          }
                          className="h-6 w-12 rounded border border-slate-300 px-1 text-center"
                        />
                      </label>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Honest Weak-Topics Analytics Card */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs sm:text-sm font-bold text-slate-900 flex items-center gap-2">
                <BookOpen className="h-4 w-4 text-indigo-600" />
                تحلیل واقعی عملکرد و مباحث نیازمند تقویت
              </h4>
              {analytics?.hasSufficientData && (
                <button
                  type="button"
                  onClick={() => {
                    const weakCh = analytics.weakChapters.filter((w) => w.avgPercent < 70).map((w) => w.chapter);
                    void runGenerate({
                      title: 'آزمون تقویتی بر اساس نقاط ضعف واقعی',
                      chapters: weakCh.slice(0, 3),
                      totalQuestions: 6,
                      totalPoints: 10,
                      examKind: 'continuous',
                    });
                  }}
                  className="inline-flex h-7 items-center gap-1 rounded-lg bg-indigo-600 px-3 text-[11px] font-semibold text-white hover:bg-indigo-700"
                >
                  <Sparkles className="h-3 w-3" />
                  ساخت آزمون تقویتی
                </button>
              )}
            </div>

            {!analytics || !analytics.hasSufficientData ? (
              <p className="text-xs text-slate-600 leading-6">
                {analytics?.message ||
                  'هنوز داده تصحیح‌شده‌ای برای تحلیل نقاط ضعف ثبت نشده است.'}
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {analytics.weakChapters.slice(0, 3).map((wc) => (
                  <div
                    key={`${wc.grade}-${wc.chapter}`}
                    className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1 text-xs"
                  >
                    <div className="flex items-center justify-between font-bold text-slate-900">
                      <span className="truncate">{wc.chapter}</span>
                      <span className={wc.avgPercent < 50 ? 'text-rose-700' : wc.avgPercent < 70 ? 'text-amber-700' : 'text-emerald-700'}>
                        {toPersianDigits(wc.avgPercent)}٪
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-600">{wc.suggestion}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== STEP 2: REVIEW & REFINE ==================== */}
      {viewMode === 'builder' && step === 2 && (
        <div className="space-y-4">
          {/* Stats & Autosave Strip */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="h-9 min-w-[220px] rounded-xl border border-slate-300 bg-white px-3 font-bold text-slate-900"
                />
                <span className="rounded-lg bg-slate-100 px-2.5 py-1.5 font-semibold text-slate-700 tabular-nums">
                  {toPersianDigits(items.length)} سؤال
                </span>
                <span
                  className={`rounded-lg px-2.5 py-1.5 font-bold tabular-nums border ${
                    pointsMismatch
                      ? 'border-amber-300 bg-amber-50 text-amber-800'
                      : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  }`}
                >
                  جمع بارم: {toPersianDigits(currentTotalPoints)} / {toPersianDigits(totalPoints)}
                </span>
                <span className="inline-flex items-center gap-1 text-[11px] text-slate-600 tabular-nums">
                  <Clock className="h-3.5 w-3.5" />
                  زمان: {toPersianDigits(durationMinutes)} دقیقه
                  {suggestedDuration && (
                    <span className="text-slate-400">
                      (پیشنهادی: {toPersianDigits(suggestedDuration)})
                    </span>
                  )}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {autosaveState === 'saving' && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-blue-700">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    در حال ذخیره خودکار...
                  </span>
                )}
                {autosaveState === 'saved' && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700">
                    <CheckCircle2 className="h-3 w-3" />
                    ذخیره شد
                  </span>
                )}
                {autosaveState === 'error' && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-rose-700">
                    <AlertTriangle className="h-3 w-3" />
                    خطا در ذخیره خودکار
                  </span>
                )}

                {activeBlueprintId && (
                  <button
                    type="button"
                    onClick={openRevisionsModal}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-300 px-2.5 text-xs text-slate-700 hover:bg-slate-50"
                  >
                    <History className="h-3.5 w-3.5" />
                    تاریخچه
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleRebalancePoints}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 text-xs font-semibold text-blue-800 hover:bg-blue-100"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  بارم‌بندی هوشمند
                </button>
                <button
                  type="button"
                  onClick={openAddModal}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-300 px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  افزودن سؤال
                </button>
              </div>
            </div>

            {durationWarning && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
                <span>{durationWarning}</span>
                {suggestedDuration && (
                  <button
                    type="button"
                    onClick={() => {
                      setDurationMinutes(suggestedDuration);
                      setDurationWarning(null);
                    }}
                    className="font-bold underline"
                  >
                    تنظیم روی {toPersianDigits(suggestedDuration)} دقیقه
                  </button>
                )}
              </div>
            )}

            {nearDupSkipped > 0 && (
              <div className="text-[11px] text-slate-500">
                {toPersianDigits(nearDupSkipped)} سؤال بسیار مشابه به‌صورت خودکار برای جلوگیری از تکرار در این آزمون کنار گذاشته شد.
              </div>
            )}
          </div>

          {/* Shortage Alert + 1-Click AI Gap-Fill */}
          {shortages.length > 0 && (
            <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 space-y-2.5">
              <div className="text-xs font-bold text-amber-900 flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                کمبود سؤال تأییدشده در بانک سؤال گزارش شد (سؤال تکراری یا تأییدنشده اضافه نشده است):
              </div>
              <div className="space-y-1.5">
                {shortages.map((sh, i) => (
                  <div
                    key={i}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white border border-amber-200 px-3 py-2 text-xs text-slate-800"
                  >
                    <span>
                      <strong>{sh.label}</strong>: درخواست {toPersianDigits(sh.requested)} | موجود {toPersianDigits(sh.available)} | کمبود{' '}
                      <strong className="text-rose-700">{toPersianDigits(sh.missing)}</strong>
                    </span>
                    {(sh.scope === 'chapter' || sh.scope === 'total') && (
                      <button
                        type="button"
                        disabled={aiFilling}
                        onClick={() => handleAiFillShortage(sh.label, sh.missing)}
                        className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 text-[11px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
                      >
                        {aiFilling ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
                        تولید پیش‌نویس با هوش مصنوعی
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* AI Drafts (Strictly Pending Review until Teacher Approves) */}
          {aiDrafts.length > 0 && (
            <div className="rounded-2xl border border-indigo-200 bg-indigo-50/50 p-4 space-y-3">
              <div className="text-xs font-bold text-indigo-900 flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-indigo-600" />
                پیش‌نویس‌های هوش مصنوعی (در انتظار تأیید شما — تا تأیید نشوند وارد بانک و آزمون نمی‌شوند)
              </div>
              <div className="space-y-2.5">
                {aiDrafts.map((draft) => (
                  <div key={draft.id} className="rounded-xl border border-indigo-200 bg-white p-3.5 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="font-bold text-slate-800">
                        {draft.chapter} · {QUESTION_TYPE_LABELS[draft.type]} · {DIFFICULTY_LABELS[draft.difficulty]} · {toPersianDigits(draft.defaultPoints)} نمره
                      </span>
                      <span className="rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                        در انتظار بررسی
                      </span>
                    </div>
                    <div className="text-xs leading-6 text-slate-900">
                      <MathRenderer content={draft.promptHtml} />
                    </div>
                    {draft.solutionExplanation && (
                      <div className="rounded-lg bg-slate-50 p-2 text-[11px] text-slate-700">
                        <strong>پاسخ پیشنهادی:</strong> <MathRenderer content={draft.solutionExplanation} />
                      </div>
                    )}
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleApproveAndAddDraft(draft)}
                        className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        تأیید و افزودن به آزمون
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRejectDraft(draft.id)}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 text-xs text-rose-700 hover:bg-rose-100"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        رد کردن
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Selected Questions List */}
          {items.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center space-y-3">
              <p className="text-sm font-semibold text-slate-700">هنوز سؤالی در این آزمون انتخاب نشده است.</p>
              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white"
                >
                  بازگشت به درخواست آزمون
                </button>
                <button
                  type="button"
                  onClick={openAddModal}
                  className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
                >
                  انتخاب دستی از بانک سؤال
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {items.map((it, idx) => (
                <div
                  key={`${it.question.id}-${idx}`}
                  className="rounded-2xl border border-slate-200 bg-white p-4 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
                      <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-slate-900 text-xs font-bold text-white">
                        {toPersianDigits(idx + 1)}
                      </span>
                      <span className="rounded border border-blue-200 bg-blue-50 px-2 py-0.5 font-semibold text-blue-800">
                        {it.question.chapter}
                      </span>
                      <span>{QUESTION_TYPE_LABELS[it.question.type] || it.question.type}</span>
                      <span>· {DIFFICULTY_LABELS[it.question.difficulty]}</span>
                      {it.subPartsCount && it.subPartsCount > 1 && (
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px]">
                          {toPersianDigits(it.subPartsCount)} بخش
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <label className="inline-flex items-center gap-1 text-[11px] text-slate-600">
                        بارم:
                        <input
                          type="number"
                          step={0.25}
                          min={0.25}
                          max={100}
                          value={it.points}
                          onChange={(e) => {
                            const val = roundQuarter(Math.max(0.25, Number(e.target.value) || 0.25));
                            setItems((prev) => prev.map((x, i) => (i === idx ? { ...x, points: val } : x)));
                          }}
                          className="h-7 w-16 rounded-lg border border-slate-300 bg-white px-2 text-center font-bold tabular-nums"
                        />
                      </label>
                      <button type="button" onClick={() => moveItem(idx, -1)} disabled={idx === 0} className="h-7 w-7 inline-flex items-center justify-center rounded-lg border border-slate-200 hover:bg-slate-100 disabled:opacity-35" title="بالا"><ArrowUp className="h-3.5 w-3.5" /></button>
                      <button type="button" onClick={() => moveItem(idx, 1)} disabled={idx === items.length - 1} className="h-7 w-7 inline-flex items-center justify-center rounded-lg border border-slate-200 hover:bg-slate-100 disabled:opacity-35" title="پایین"><ArrowDown className="h-3.5 w-3.5" /></button>
                      <button type="button" onClick={() => openSwapModal(idx)} className="h-7 inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 text-[11px] hover:bg-slate-100" title="جایگزینی"><RefreshCw className="h-3 w-3" />تعویض</button>
                      <button type="button" onClick={() => openEditModal(idx)} className="h-7 w-7 inline-flex items-center justify-center rounded-lg border border-slate-200 hover:bg-slate-100" title="ویرایش"><Edit3 className="h-3.5 w-3.5" /></button>
                      <button type="button" onClick={() => removeItem(idx)} className="h-7 w-7 inline-flex items-center justify-center rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50" title="حذف"><Trash2 className="h-3.5 w-3.5" /></button>
                    </div>
                  </div>

                  <div className="text-sm leading-7 text-slate-900">
                    <QuestionFigures images={it.question.images} fallbackImageUrl={it.question.imageUrl} placement="before" maxHeightClass="max-h-44" />
                    <MathRenderer content={it.question.promptHtml} />
                    <QuestionFigures images={it.question.images} fallbackImageUrl={it.question.imageUrl} placement="after" maxHeightClass="max-h-44" />
                  </div>

                  {it.question.options && it.question.options.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs text-slate-700 pt-1">
                      {it.question.options.map((opt, oi) => (
                        <div
                          key={oi}
                          className={`rounded-lg border px-2.5 py-1.5 ${
                            opt.isCorrect ? 'border-emerald-300 bg-emerald-50 font-semibold text-emerald-900' : 'border-slate-200 bg-slate-50'
                          }`}
                        >
                          {toPersianDigits(oi + 1)}) <MathRenderer content={opt.label} />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Step 2 Navigation Footer */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-300 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <ArrowRight className="h-4 w-4" />
              بازگشت به درخواست
            </button>
            <button
              type="button"
              disabled={items.length === 0}
              onClick={() => setStep(3)}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-blue-600 px-5 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              ادامه: پیش‌نمایش برگه A4
              <ArrowLeft className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* ==================== STEP 3: A4 PRINT & WORD EXPORT ==================== */}
      {viewMode === 'builder' && step === 3 && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3 no-print">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowAnswerKey(false)}
                  className={`h-8 rounded-lg px-3 text-xs font-bold ${
                    !showAnswerKey ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  نسخه دانش‌آموز
                </button>
                <button
                  type="button"
                  onClick={() => setShowAnswerKey(true)}
                  className={`h-8 rounded-lg px-3 text-xs font-bold ${
                    showAnswerKey ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  نسخه معلم (پاسخنامه + بارم‌بندی)
                </button>
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 mr-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showAnswerSpace}
                    onChange={(e) => setShowAnswerSpace(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  خطوط فضای پاسخ
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 text-xs font-bold text-white hover:bg-slate-800"
                >
                  <Printer className="h-3.5 w-3.5" />
                  چاپ / ذخیره PDF (A4)
                </button>
                <button
                  type="button"
                  disabled={exportingWord}
                  onClick={() => handleExportWord(showAnswerKey ? 'teacher' : 'student')}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-blue-300 bg-blue-50 px-3.5 text-xs font-bold text-blue-800 hover:bg-blue-100 disabled:opacity-60"
                >
                  {exportingWord ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileDown className="h-3.5 w-3.5" />}
                  دریافت فایل Word ({showAnswerKey ? 'معلم' : 'دانش‌آموز'})
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs pt-2 border-t border-slate-100">
              <label className="space-y-1">
                <span className="text-slate-600">نام مدرسه</span>
                <input type="text" value={schoolName} onChange={(e) => setSchoolName(e.target.value)} className="h-8 w-full rounded-lg border border-slate-300 bg-white px-2.5" />
              </label>
              <label className="space-y-1">
                <span className="text-slate-600">نام دبیر</span>
                <input type="text" value={teacherName} onChange={(e) => setTeacherName(e.target.value)} className="h-8 w-full rounded-lg border border-slate-300 bg-white px-2.5" />
              </label>
              <label className="space-y-1">
                <span className="text-slate-600">اندازه قلم ({toPersianDigits(printFontSize)}px)</span>
                <input type="range" min={11} max={16} value={printFontSize} onChange={(e) => setPrintFontSize(Number(e.target.value))} className="w-full" />
              </label>
              <label className="space-y-1">
                <span className="text-slate-600">فاصله سؤالات ({toPersianDigits(printSpacing)}px)</span>
                <input type="range" min={10} max={36} value={printSpacing} onChange={(e) => setPrintSpacing(Number(e.target.value))} className="w-full" />
              </label>
            </div>
          </div>

          <div className="overflow-x-auto pb-2">
            <ExamPrintSheet
              title={title}
              schoolName={schoolName}
              teacherName={teacherName}
              lesson="ریاضی"
              grade={grade}
              durationMinutes={durationMinutes}
              totalPoints={currentTotalPoints}
              examDateText={examDateText}
              instructions={instructions}
              items={printableItems}
              showAnswerKey={showAnswerKey}
              showAnswerSpace={showAnswerSpace}
              fontSizePx={printFontSize}
              spacingPx={printSpacing}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 no-print">
            <button
              type="button"
              onClick={() => setStep(2)}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-300 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <ArrowRight className="h-4 w-4" />
              بازگشت به بازبینی
            </button>
            <button
              type="button"
              onClick={() => setStep(4)}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-blue-600 px-5 text-xs font-bold text-white hover:bg-blue-700"
            >
              ادامه: ذخیره یا انتشار
              <ArrowLeft className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* ==================== STEP 4: SAVE OR PUBLISH ==================== */}
      {viewMode === 'builder' && step === 4 && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Save & Version Card */}
            <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Save className="h-4 w-4 text-blue-600" />
                ذخیره نهایی و مدیریت نسخه‌ها
              </h3>
              <p className="text-xs text-slate-600 leading-6">
                تمام سؤالات این آزمون به‌صورت <strong>تصویر مستقل (Snapshot)</strong> ذخیره می‌شوند؛ ویرایش بعدی سؤالات در بانک اصلی، این آزمون ذخیره‌شده را تغییر نخواهد داد.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <label className="space-y-1 sm:col-span-2">
                  <span className="font-semibold text-slate-700">عنوان آزمون</span>
                  <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3" />
                </label>
                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">وضعیت</span>
                  <select
                    value={blueprintStatus}
                    onChange={(e) => setBlueprintStatus(e.target.value as BlueprintItem['status'])}
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3"
                  >
                    <option value="draft">پیش‌نویس</option>
                    <option value="ready">آماده برگزاری</option>
                    <option value="published">منتشرشده</option>
                    <option value="ended">پایان‌یافته</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">تاریخ درج‌شده روی برگه</span>
                  <input type="text" value={examDateText} onChange={(e) => setExamDateText(e.target.value)} placeholder="مثلاً ۱۴۰۵/۱۰/۲۰" className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3" />
                </label>
                <label className="space-y-1 sm:col-span-2">
                  <span className="font-semibold text-slate-700">تذکرات بالای برگه</span>
                  <textarea rows={2} value={instructions} onChange={(e) => setInstructions(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white p-2.5" />
                </label>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void saveBlueprint({ silent: false })}
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-blue-600 px-5 text-xs font-bold text-white hover:bg-blue-700"
                >
                  <Save className="h-4 w-4" />
                  ذخیره نهایی (نسخه {toPersianDigits(blueprintVersion)})
                </button>
                {activeBlueprintId && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleNewVersionBlueprint(activeBlueprintId)}
                      className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                    >
                      <GitBranch className="h-3.5 w-3.5" />
                      ذخیره نسخه جدید
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDuplicateBlueprint(activeBlueprintId)}
                      className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-300 px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      کپی مستقل
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Publish as Online Exam Card */}
            <div className="rounded-2xl border border-emerald-200 bg-white p-5 space-y-4">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Send className="h-4 w-4 text-emerald-600" />
                انتشار به‌عنوان آزمون آنلاین
              </h3>

              {classes.length === 0 ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900 leading-6">
                  هنوز کلاسی در سامانه ثبت نشده است. برای برگزاری آنلاین، ابتدا در بخش «کلاس‌ها» یک کلاس ایجاد کنید؛ تا آن زمان می‌توانید آزمون را به‌صورت PDF یا Word ذخیره کنید.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <label className="space-y-1 sm:col-span-2">
                    <span className="font-semibold text-slate-700">کلاس مقصد</span>
                    <select
                      value={selectedClassId}
                      onChange={(e) => setSelectedClassId(e.target.value ? Number(e.target.value) : '')}
                      className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3"
                    >
                      {classes.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} (پایه {toPersianDigits(c.grade)})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="font-semibold text-slate-700">زمان شروع (اختیاری)</span>
                    <input type="datetime-local" value={onlineStartAt} onChange={(e) => setOnlineStartAt(e.target.value)} className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5" />
                  </label>
                  <label className="space-y-1">
                    <span className="font-semibold text-slate-700">زمان پایان (اختیاری)</span>
                    <input type="datetime-local" value={onlineEndAt} onChange={(e) => setOnlineEndAt(e.target.value)} className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5" />
                  </label>
                  <label className="space-y-1 sm:col-span-2">
                    <span className="font-semibold text-slate-700">کد ورود دلخواه (اختیاری)</span>
                    <input type="text" value={onlineAccessCode} onChange={(e) => setOnlineAccessCode(e.target.value)} placeholder="خالی بگذارید تا خودکار تولید شود" className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3" />
                  </label>
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={publishing || classes.length === 0 || items.length === 0}
                  onClick={handlePublishOnlineExam}
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-emerald-600 px-5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {publishing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                  ساخت و انتشار آزمون آنلاین
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportWord('student')}
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-300 px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <FileText className="h-3.5 w-3.5" />
                  دانلود Word دانش‌آموز
                </button>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between pt-2">
            <button
              type="button"
              onClick={() => setStep(3)}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-300 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <ArrowRight className="h-4 w-4" />
              بازگشت به پیش‌نمایش
            </button>
            <button
              type="button"
              onClick={() => setViewMode('library')}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-4 text-xs font-bold text-blue-800 hover:bg-blue-100"
            >
              <FolderOpen className="h-4 w-4" />
              مشاهده آزمون‌های ذخیره‌شده
            </button>
          </div>
        </div>
      )}

      {/* ==================== MODALS ==================== */}
      {/* Swap Question Modal */}
      {swapIdx !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-2xl bg-white p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-bold text-slate-900">انتخاب سؤال جایگزین از بانک تأییدشده</h4>
              <button type="button" onClick={() => setSwapIdx(null)}><X className="h-4 w-4" /></button>
            </div>
            {swapCandidates.length === 0 ? (
              <p className="text-xs text-slate-500 py-6 text-center">سؤال جایگزین مشابهی در بانک یافت نشد.</p>
            ) : (
              <div className="space-y-2">
                {swapCandidates.map((cand) => (
                  <div key={cand.id} className="rounded-xl border border-slate-200 p-3 flex items-start justify-between gap-3">
                    <div className="space-y-1 text-xs flex-1">
                      <div className="text-[11px] text-slate-500">
                        {cand.chapter} · {QUESTION_TYPE_LABELS[cand.type]} · {DIFFICULTY_LABELS[cand.difficulty]}
                      </div>
                      <div className="text-slate-900"><MathRenderer content={cand.promptHtml} /></div>
                    </div>
                    <button
                      type="button"
                      onClick={() => applySwap(cand)}
                      className="shrink-0 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700"
                    >
                      انتخاب
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Add Approved Question Modal */}
      {addModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-2xl bg-white p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-bold text-slate-900">افزودن دستی سؤال تأییدشده</h4>
              <button type="button" onClick={() => setAddModalOpen(false)}><X className="h-4 w-4" /></button>
            </div>
            {approvedPool.length === 0 ? (
              <p className="text-xs text-slate-500 py-6 text-center">سؤال تأییدشده جدیدی برای افزودن موجود نیست.</p>
            ) : (
              <div className="space-y-2">
                {approvedPool.map((q) => (
                  <div key={q.id} className="rounded-xl border border-slate-200 p-3 flex items-start justify-between gap-3">
                    <div className="space-y-1 text-xs flex-1">
                      <div className="text-[11px] text-slate-500">
                        {q.chapter} · {QUESTION_TYPE_LABELS[q.type]} · {DIFFICULTY_LABELS[q.difficulty]}
                      </div>
                      <div className="text-slate-900"><MathRenderer content={q.promptHtml} /></div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setItems((prev) => [
                          ...prev,
                          { order: prev.length + 1, question: q, points: q.defaultPoints },
                        ]);
                        setApprovedPool((prev) => prev.filter((x) => x.id !== q.id));
                      }}
                      className="shrink-0 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700"
                    >
                      افزودن
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Quick Inline Edit Modal */}
      {editingItemIdx !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-bold text-slate-900">ویرایش سریع سؤال در این آزمون</h4>
              <button type="button" onClick={() => setEditingItemIdx(null)}><X className="h-4 w-4" /></button>
            </div>
            <p className="text-[11px] text-slate-500">این ویرایش فقط روی این آزمون اعمال می‌شود و سؤال اصلی در بانک سؤال تغییر نمی‌کند.</p>
            <textarea
              rows={4}
              value={editPromptVal}
              onChange={(e) => setEditPromptVal(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-white p-3 text-xs leading-6"
            />
            <label className="flex items-center gap-2 text-xs">
              <span>بارم سؤال:</span>
              <input
                type="number"
                step={0.25}
                min={0.25}
                value={editPointsVal}
                onChange={(e) => setEditPointsVal(Number(e.target.value) || 0.25)}
                className="h-8 w-20 rounded-lg border border-slate-300 px-2 text-center"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditingItemIdx(null)} className="h-9 rounded-lg border border-slate-300 px-3 text-xs">انصراف</button>
              <button type="button" onClick={saveEditItem} className="h-9 rounded-lg bg-blue-600 px-4 text-xs font-bold text-white">ثبت تغییر</button>
            </div>
          </div>
        </div>
      )}

      {/* Revisions / Undo Modal */}
      {revisionsModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-lg max-h-[80vh] overflow-y-auto rounded-2xl bg-white p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-bold text-slate-900">تاریخچه تغییرات و بازگردانی (Undo)</h4>
              <button type="button" onClick={() => setRevisionsModalOpen(false)}><X className="h-4 w-4" /></button>
            </div>
            {revisions.length === 0 ? (
              <p className="text-xs text-slate-500 py-4 text-center">هنوز نسخه قبلی ثبت نشده است.</p>
            ) : (
              <div className="space-y-2">
                {revisions.map((r) => (
                  <div key={r.id} className="rounded-xl border border-slate-200 p-3 flex items-center justify-between gap-2 text-xs">
                    <div>
                      <div className="font-bold text-slate-800">{r.summary || r.title}</div>
                      <div className="text-[11px] text-slate-500">{formatJalaliShort(r.createdAt)}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRestoreRevision(r.id)}
                      className="rounded-lg bg-indigo-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-indigo-700"
                    >
                      بازگردانی
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteConfirmId !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 space-y-3">
            <h4 className="text-sm font-bold text-slate-900">تأیید حذف آزمون ذخیره‌شده</h4>
            <p className="text-xs text-slate-600 leading-6">
              آیا از حذف این آزمون ذخیره‌شده مطمئن هستید؟ این عمل قابل بازگشت نیست، اما سؤالات اصلی در بانک سؤال دست‌نخورده باقی می‌مانند.
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDeleteConfirmId(null)} className="h-9 rounded-lg border border-slate-300 px-3 text-xs">انصراف</button>
              <button type="button" onClick={handleConfirmDeleteBlueprint} className="h-9 rounded-lg bg-rose-600 px-4 text-xs font-bold text-white hover:bg-rose-700">تأیید و حذف</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
