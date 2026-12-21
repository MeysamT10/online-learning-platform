import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Copy,
  Edit3,
  Eye,
  FileText,
  Image as ImageIcon,
  Loader2,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { GeometryDiagram, GeometryDiagramEditor } from '../../components/GeometryDiagram';
import { MathEditor } from '../../components/MathEditor';
import { MathRenderer } from '../../components/MathRenderer';
import { ProtectedImage } from '../../components/ProtectedImage';
import { QuestionFigures } from '../../components/QuestionFigures';
import { apiFetch } from '../../utils/api';
import {
  DIFFICULTY_LABELS,
  MATH_CHAPTERS_BY_GRADE,
  QUESTION_TYPE_LABELS,
  toPersianDigits,
} from '../../utils/persian';
import { PdfSourcesPanel } from './question-bank/PdfSourcesPanel';
import { ReviewQueuePanel } from './question-bank/ReviewQueuePanel';
import {
  APPROVAL_STATUS_LABELS,
  BankStats,
  CHAPTER_SOURCE_LABELS,
  CurriculumChapter,
  QuestionChapterMeta,
  QuestionMediaItem,
  SOURCE_TYPE_LABELS,
} from './question-bank/types';

export interface QuestionItem {
  id: number;
  grade: 7 | 8 | 9;
  chapter: string;
  lesson: string;
  topic: string;
  type: 'descriptive' | 'mcq' | 'fill_blank' | 'true_false' | 'calculation' | 'diagram' | 'matching';
  difficulty: 'easy' | 'medium' | 'hard';
  promptHtml: string;
  imageUrl: string;
  diagramJson: string;
  correctAnswer: Record<string, unknown>;
  gradingRubric: string;
  solutionExplanation: string;
  defaultPoints: number;
  parametricConfig: {
    enabled: boolean;
    template: string;
    variables: Array<{ name: string; min: number; max: number; excludeZero?: boolean }>;
    answerFormula: string;
    requireIntegerResult?: boolean;
  } | null;
  isArchived: boolean;
  approvalStatus?: string;
  sourceType?: string;
  sourceDocumentId?: number | null;
  sourceDocumentTitle?: string;
  sourcePageNumber?: number | null;
  sourcePageImageUrl?: string;
  needsReview?: boolean;
  uncertainReason?: string;
  duplicateOfId?: number | null;
  duplicateSimilarity?: number;
  images?: QuestionMediaItem[];
  chapterMeta?: QuestionChapterMeta | null;
  options: Array<{ id?: number; label: string; isCorrect: boolean }>;
}

interface DraftReviewItem {
  selected: boolean;
  type: QuestionItem['type'];
  difficulty: QuestionItem['difficulty'];
  chapter: string;
  topic: string;
  promptHtml: string;
  options: Array<{ label: string; isCorrect: boolean }>;
  correctAnswerText: string;
  gradingRubric: string;
  solutionExplanation: string;
  defaultPoints: number;
  needsReview?: boolean;
  uncertainReason?: string;
}

export const QuestionBankTab: React.FC<{
  onCreateExamFromQuestions?: (ids: number[]) => void;
}> = ({ onCreateExamFromQuestions }) => {
  const [questions, setQuestions] = useState<QuestionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [subTab, setSubTab] = useState<'approved' | 'pending' | 'sources' | 'archive'>('approved');
  const [bankStats, setBankStats] = useState<BankStats | null>(null);
  const [chapters, setChapters] = useState<CurriculumChapter[]>([]);
  const [reviewSourceDocId, setReviewSourceDocId] = useState<number | null>(null);
  const [archiveQuestions, setArchiveQuestions] = useState<QuestionItem[]>([]);

  // Filters
  const [filterGrade, setFilterGrade] = useState('all');
  const [filterChapter, setFilterChapter] = useState('all');
  const [filterType, setFilterType] = useState('all');
  const [filterDifficulty, setFilterDifficulty] = useState('all');
  const [filterSourceType, setFilterSourceType] = useState('all');
  const [searchQ, setSearchQ] = useState('');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  // Preview modal
  const [previewItem, setPreviewItem] = useState<QuestionItem | null>(null);

  // Question editor modal
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [qGrade, setQGrade] = useState<7 | 8 | 9>(7);
  const [qChapter, setQChapter] = useState(MATH_CHAPTERS_BY_GRADE[7][0]);
  const [qTopic, setQTopic] = useState('');
  const [qType, setQType] = useState<QuestionItem['type']>('descriptive');
  const [qDifficulty, setQDifficulty] = useState<QuestionItem['difficulty']>('medium');
  const [qPrompt, setQPrompt] = useState('');
  const [qImageUrl, setQImageUrl] = useState('');
  const [qImages, setQImages] = useState<QuestionMediaItem[]>([]);
  const [qChapterMeta, setQChapterMeta] = useState<QuestionChapterMeta | null>(null);
  const [detectingChapter, setDetectingChapter] = useState(false);
  const [qDiagramJson, setQDiagramJson] = useState('');
  const [qOptions, setQOptions] = useState<Array<{ label: string; isCorrect: boolean }>>([
    { label: '', isCorrect: true },
    { label: '', isCorrect: false },
    { label: '', isCorrect: false },
    { label: '', isCorrect: false },
  ]);
  const [qCorrectText, setQCorrectText] = useState('');
  const [qCorrectBool, setQCorrectBool] = useState<'true' | 'false'>('true');
  const [qMatchingPairs, setQMatchingPairs] = useState<Array<{ left: string; right: string }>>([
    { left: '', right: '' },
    { left: '', right: '' },
  ]);
  const [qRubric, setQRubric] = useState('');
  const [qSolution, setQSolution] = useState('');
  const [qPoints, setQPoints] = useState(2);

  // Parametric variant config
  const [paramEnabled, setParamEnabled] = useState(false);
  const [paramTemplate, setParamTemplate] = useState('');
  const [paramFormula, setParamFormula] = useState('');
  const [paramVars, setParamVars] = useState<Array<{ name: string; min: number; max: number; excludeZero: boolean }>>([
    { name: 'a', min: 2, max: 9, excludeZero: true },
    { name: 'b', min: 1, max: 8, excludeZero: false },
  ]);
  const [paramRequireInt, setParamRequireInt] = useState(true);

  // Word/PDF Import & AI Suggest modals
  const [docImportOpen, setDocImportOpen] = useState(false);
  const [docGrade, setDocGrade] = useState<7 | 8 | 9>(7);
  const [docLoading, setDocLoading] = useState(false);
  const [docDrafts, setDocDrafts] = useState<DraftReviewItem[]>([]);

  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [aiGrade, setAiGrade] = useState<7 | 8 | 9>(7);
  const [aiChapter, setAiChapter] = useState(MATH_CHAPTERS_BY_GRADE[7][0]);
  const [aiTopic, setAiTopic] = useState('');
  const [aiType, setAiType] = useState<QuestionItem['type']>('calculation');
  const [aiDiff, setAiDiff] = useState<QuestionItem['difficulty']>('medium');
  const [aiCount, setAiCount] = useState(2);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiDrafts, setAiDrafts] = useState<DraftReviewItem[]>([]);

  const loadBankMeta = useCallback(async () => {
    try {
      const [statsRes, chapRes] = await Promise.all([
        apiFetch<BankStats>('/api/teacher/bank/stats'),
        apiFetch<{ chapters: CurriculumChapter[] }>('/api/teacher/bank/chapters'),
      ]);
      setBankStats(statsRes);
      setChapters(chapRes.chapters);
    } catch {
      // keep existing UI operational even if metadata call fails transiently
    }
  }, []);

  const loadQuestions = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('approvalStatus', 'approved');
      if (filterGrade !== 'all') params.set('grade', filterGrade);
      if (filterChapter !== 'all') params.set('chapter', filterChapter);
      if (filterType !== 'all') params.set('type', filterType);
      if (filterDifficulty !== 'all') params.set('difficulty', filterDifficulty);
      if (filterSourceType !== 'all') params.set('sourceType', filterSourceType);
      if (searchQ.trim()) params.set('q', searchQ.trim());

      const res = await apiFetch<{ questions: QuestionItem[] }>(
        `/api/teacher/bank/questions?${params.toString()}`
      );
      setQuestions(res.questions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در بارگذاری بانک سؤال');
    } finally {
      setLoading(false);
    }
  }, [filterGrade, filterChapter, filterType, filterDifficulty, filterSourceType, searchQ]);

  const loadArchiveAndRejected = useCallback(async () => {
    try {
      const [archRes, rejRes] = await Promise.all([
        apiFetch<{ questions: QuestionItem[] }>('/api/teacher/bank/questions?archived=1&approvalStatus=all'),
        apiFetch<{ questions: QuestionItem[] }>('/api/teacher/bank/questions?approvalStatus=rejected'),
      ]);
      const seen = new Set<number>();
      const merged: QuestionItem[] = [];
      for (const q of [...archRes.questions, ...rejRes.questions]) {
        if (!seen.has(q.id)) {
          seen.add(q.id);
          merged.push(q);
        }
      }
      setArchiveQuestions(merged);
    } catch {
      setArchiveQuestions([]);
    }
  }, []);

  useEffect(() => {
    loadBankMeta();
  }, [loadBankMeta]);

  useEffect(() => {
    if (subTab === 'approved') loadQuestions();
    if (subTab === 'archive') loadArchiveAndRejected();
  }, [subTab, loadQuestions, loadArchiveAndRejected]);

  const getChapterOptionsForGrade = (g: 7 | 8 | 9): string[] => {
    const dbTitles = chapters
      .filter((c) => c.grade === g && !c.isArchived)
      .map((c) => c.title);
    const merged = Array.from(new Set([...dbTitles, ...MATH_CHAPTERS_BY_GRADE[g]]));
    return merged.length > 0 ? merged : MATH_CHAPTERS_BY_GRADE[g];
  };

  const openNewQuestion = () => {
    setEditingId(null);
    setQGrade(7);
    setQChapter(getChapterOptionsForGrade(7)[0]);
    setQTopic('');
    setQType('descriptive');
    setQDifficulty('medium');
    setQPrompt('');
    setQImageUrl('');
    setQImages([]);
    setQChapterMeta(null);
    setQDiagramJson('');
    setQOptions([
      { label: '', isCorrect: true },
      { label: '', isCorrect: false },
      { label: '', isCorrect: false },
      { label: '', isCorrect: false },
    ]);
    setQCorrectText('');
    setQCorrectBool('true');
    setQMatchingPairs([
      { left: '', right: '' },
      { left: '', right: '' },
    ]);
    setQRubric('');
    setQSolution('');
    setQPoints(2);
    setParamEnabled(false);
    setParamTemplate('');
    setParamFormula('');
    setEditorOpen(true);
  };

  const openEditQuestion = (q: QuestionItem) => {
    setEditingId(q.id);
    setQGrade(q.grade);
    setQChapter(q.chapter);
    setQTopic(q.topic);
    setQType(q.type);
    setQDifficulty(q.difficulty);
    setQPrompt(q.promptHtml);
    const existingMedia: QuestionMediaItem[] =
      Array.isArray(q.images) && q.images.length > 0
        ? q.images.map((m) => ({
            url: m.url,
            description: m.description || '',
            placement: m.placement || 'after',
            confidence: m.confidence,
            bbox: m.bbox,
            width: m.width,
            height: m.height,
            suspiciousBlank: m.suspiciousBlank,
          }))
        : q.imageUrl
        ? [{ url: q.imageUrl, description: '', placement: 'after' }]
        : [];
    setQImages(existingMedia);
    setQImageUrl(existingMedia[0]?.url || q.imageUrl || '');
    setQChapterMeta(q.chapterMeta || null);
    setQDiagramJson(q.diagramJson || '');
    setQOptions(
      q.options?.length
        ? q.options.map((o) => ({ label: o.label, isCorrect: o.isCorrect }))
        : [
            { label: '', isCorrect: true },
            { label: '', isCorrect: false },
            { label: '', isCorrect: false },
            { label: '', isCorrect: false },
          ]
    );
    setQCorrectText(String(q.correctAnswer?.text ?? ''));
    setQCorrectBool(q.correctAnswer?.value === 'false' ? 'false' : 'true');
    setQMatchingPairs(
      Array.isArray(q.correctAnswer?.pairs)
        ? (q.correctAnswer.pairs as Array<{ left: string; right: string }>)
        : [
            { left: '', right: '' },
            { left: '', right: '' },
          ]
    );
    setQRubric(q.gradingRubric || '');
    setQSolution(q.solutionExplanation || '');
    setQPoints(q.defaultPoints || 2);
    if (q.parametricConfig?.enabled) {
      setParamEnabled(true);
      setParamTemplate(q.parametricConfig.template || '');
      setParamFormula(q.parametricConfig.answerFormula || '');
      setParamVars(
        q.parametricConfig.variables.map((v) => ({
          name: v.name,
          min: v.min,
          max: v.max,
          excludeZero: Boolean(v.excludeZero),
        }))
      );
      setParamRequireInt(Boolean(q.parametricConfig.requireIntegerResult));
    } else {
      setParamEnabled(false);
    }
    setEditorOpen(true);
  };

  const handleImageUpload = async (file: File) => {
    const fd = new FormData();
    fd.append('image', file);
    try {
      const res = await apiFetch<{ url: string }>('/api/teacher/questions/upload-image', {
        method: 'POST',
        body: fd,
      });
      setQImages((prev) => {
        const next = [...prev, { url: res.url, description: '', placement: 'after' as const }];
        setQImageUrl(next[0]?.url || '');
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در بارگذاری تصویر');
    }
  };

  const handleMoveImage = (idx: number, dir: -1 | 1) => {
    setQImages((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      [copy[idx], copy[target]] = [copy[target], copy[idx]];
      setQImageUrl(copy[0]?.url || '');
      return copy;
    });
  };

  const handleRemoveImage = (idx: number) => {
    setQImages((prev) => {
      const next = prev.filter((_, i) => i !== idx);
      setQImageUrl(next[0]?.url || '');
      return next;
    });
  };

  const handleDetectChapterForEditor = async () => {
    if (!qPrompt.trim()) {
      setError('ابتدا متن سؤال را وارد کنید تا فصل آن هوشمندانه تشخیص داده شود.');
      return;
    }
    setError('');
    setDetectingChapter(true);
    try {
      const res = await apiFetch<{
        result: QuestionChapterMeta & { grade: 7 | 8 | 9; chapter: string; topic?: string };
      }>('/api/teacher/bank/questions/detect-chapter', {
        method: 'POST',
        body: JSON.stringify({
          promptHtml: qPrompt,
          options: qType === 'mcq' ? qOptions.filter((o) => o.label.trim()) : [],
          figureDescription: qImages.map((m) => m.description).filter(Boolean).join('، '),
          imageUrl: qImages[0]?.url || qImageUrl || '',
          grade: qGrade,
        }),
      });
      const det = res.result;
      setQGrade(det.grade);
      setQChapter(det.chapter);
      if (det.topic && !qTopic.trim()) setQTopic(det.topic);
      setQChapterMeta(det);
      setNotice(
        `پیشنهاد هوشمند: پایه ${toPersianDigits(det.grade)} — ${det.chapter} (اطمینان ${toPersianDigits(
          Math.round(det.confidence || 0)
        )}٪)`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تشخیص هوشمند فصل');
    } finally {
      setDetectingChapter(false);
    }
  };

  const saveQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    let correctAnswer: Record<string, unknown> = {};
    if (qType === 'true_false') correctAnswer = { value: qCorrectBool };
    else if (qType === 'matching') correctAnswer = { pairs: qMatchingPairs.filter((p) => p.left.trim() && p.right.trim()) };
    else if (qType !== 'mcq') correctAnswer = { text: qCorrectText };

    const normalizedImages = qImages.filter((m) => m.url && m.url.trim());
    const primaryImageUrl = normalizedImages[0]?.url || qImageUrl || '';

    const body = {
      grade: qGrade,
      chapter: qChapter,
      lesson: 'ریاضی',
      topic: qTopic,
      type: qType,
      difficulty: qDifficulty,
      promptHtml: qPrompt,
      imageUrl: primaryImageUrl,
      images: normalizedImages,
      chapterMeta: qChapterMeta,
      diagramJson: qDiagramJson,
      correctAnswer,
      gradingRubric: qRubric,
      solutionExplanation: qSolution,
      defaultPoints: Number(qPoints) || 2,
      options: qType === 'mcq' ? qOptions.filter((o) => o.label.trim()) : [],
      parametricConfig: paramEnabled
        ? {
            enabled: true,
            template: paramTemplate,
            variables: paramVars,
            answerFormula: paramFormula,
            requireIntegerResult: paramRequireInt,
          }
        : null,
    };

    try {
      if (editingId) {
        await apiFetch(`/api/teacher/questions/${editingId}`, {
          method: 'PUT',
          body: JSON.stringify(body),
        });
        setNotice('سؤال با موفقیت ویرایش شد.');
      } else {
        await apiFetch('/api/teacher/questions', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        setNotice('سؤال به بانک اضافه شد.');
      }
      setEditorOpen(false);
      await loadBankMeta();
      await loadQuestions();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ذخیره سؤال');
    }
  };

  const duplicateQuestion = async (id: number) => {
    await apiFetch(`/api/teacher/questions/${id}/duplicate`, { method: 'POST' });
    setNotice('نسخه کپی سؤال ایجاد شد.');
    loadQuestions();
  };

  const deleteQuestion = async (id: number) => {
    const res = await apiFetch<{ archived?: boolean; message?: string }>(`/api/teacher/questions/${id}`, {
      method: 'DELETE',
    });
    setNotice(res.message || 'سؤال حذف شد.');
    loadQuestions();
  };

  const handleDocFileSelect = async (file: File) => {
    setDocLoading(true);
    setError('');
    setDocDrafts([]);
    const fd = new FormData();
    fd.append('file', file);
    fd.append('grade', String(docGrade));

    try {
      const res = await apiFetch<{
        drafts: Array<Omit<DraftReviewItem, 'selected'>>;
      }>('/api/teacher/questions/import-document', {
        method: 'POST',
        body: fd,
      });
      setDocDrafts(res.drafts.map((d) => ({ ...d, selected: true })));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در استخراج فایل');
    } finally {
      setDocLoading(false);
    }
  };

  const handleAiGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    setAiLoading(true);
    setError('');
    setAiDrafts([]);
    try {
      const res = await apiFetch<{
        drafts: Array<Omit<DraftReviewItem, 'selected'>>;
      }>('/api/teacher/questions/ai-suggest', {
        method: 'POST',
        body: JSON.stringify({
          grade: aiGrade,
          chapter: aiChapter,
          topic: aiTopic,
          type: aiType,
          difficulty: aiDiff,
          count: aiCount,
        }),
      });
      setAiDrafts(res.drafts.map((d) => ({ ...d, selected: true })));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تولید پیشنهادی');
    } finally {
      setAiLoading(false);
    }
  };

  const commitReviewedDrafts = async (
    drafts: DraftReviewItem[],
    grade: 7 | 8 | 9,
    closeFn: () => void,
    sourceType: 'ai_generated' | 'pdf_extracted' = 'pdf_extracted'
  ) => {
    const approved = drafts.filter((d) => d.selected && d.promptHtml.trim());
    if (approved.length === 0) return;

    for (const d of approved) {
      let correctAnswer: Record<string, unknown> = { text: d.correctAnswerText };
      if (d.type === 'true_false') {
        correctAnswer = { value: d.correctAnswerText === 'false' ? 'false' : 'true' };
      } else if (d.type === 'matching') {
        const pairs = d.options
          .map((o) => {
            const [left, right] = o.label.split('=>').map((s) => s.trim());
            return left && right ? { left, right } : null;
          })
          .filter(Boolean);
        correctAnswer = { pairs };
      }

      await apiFetch('/api/teacher/questions', {
        method: 'POST',
        body: JSON.stringify({
          grade,
          chapter: d.chapter || MATH_CHAPTERS_BY_GRADE[grade][0],
          lesson: 'ریاضی',
          topic: d.topic,
          type: d.type,
          difficulty: d.difficulty,
          promptHtml: d.promptHtml,
          correctAnswer,
          gradingRubric: d.gradingRubric,
          solutionExplanation: d.solutionExplanation,
          defaultPoints: d.defaultPoints || 2,
          options: d.type === 'mcq' ? d.options : [],
          sourceType,
          approvalStatus: 'pending_review',
          needsReview: Boolean(d.needsReview || sourceType === 'ai_generated'),
          uncertainReason: d.uncertainReason || (sourceType === 'ai_generated' ? 'پیشنهاد تولیدشده توسط هوش مصنوعی — پیش از استفاده در آزمون بازبینی کنید.' : ''),
        }),
      });
    }
    setNotice(`${toPersianDigits(approved.length)} سؤال وارد صف «در انتظار تأیید» شد.`);
    closeFn();
    setSubTab('pending');
    loadBankMeta();
    loadQuestions();
  };

  const restoreQuestion = async (id: number) => {
    await apiFetch(`/api/teacher/bank/questions/${id}/review`, {
      method: 'POST',
      body: JSON.stringify({ action: 'restore' }),
    });
    setNotice('سؤال بازگردانی شد.');
    loadBankMeta();
    loadArchiveAndRejected();
  };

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

      {/* Sub-navigation for Smart Question Bank */}
      <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200 bg-white p-2">
        {([
          { id: 'approved', label: 'سؤالات تأییدشده', count: bankStats?.approved ?? questions.length },
          { id: 'pending', label: 'در انتظار تأیید', count: bankStats?.pending ?? 0, highlight: (bankStats?.pending || 0) > 0 },
          { id: 'sources', label: 'منابع PDF و پردازش', count: bankStats?.sourceDocsCount ?? 0 },
          { id: 'archive', label: 'آرشیو و ردشده‌ها', count: (bankStats?.archived || 0) + (bankStats?.rejected || 0) },
        ] as const).map((t) => {
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`inline-flex h-10 items-center gap-2 rounded-xl px-4 text-xs font-semibold transition ${
                active
                  ? 'bg-blue-700 text-white shadow-xs'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <span>{t.label}</span>
              <span
                className={`tabular-nums rounded-md px-1.5 py-0.5 text-[11px] ${
                  active
                    ? 'bg-white/20 text-white'
                    : 'highlight' in t && t.highlight
                    ? 'bg-amber-100 text-amber-900'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                {toPersianDigits(t.count)}
              </span>
            </button>
          );
        })}
      </div>

      {subTab === 'sources' && (
        <PdfSourcesPanel
          chapters={chapters}
          onChaptersChanged={loadBankMeta}
          onDataChanged={loadBankMeta}
          onGoToReviewForDoc={(docId) => {
            setReviewSourceDocId(docId);
            setSubTab('pending');
          }}
        />
      )}

      {subTab === 'pending' && (
        <ReviewQueuePanel
          sourceDocFilter={reviewSourceDocId}
          onClearSourceDocFilter={() => setReviewSourceDocId(null)}
          onEditQuestion={openEditQuestion}
          onStatsChanged={() => {
            loadBankMeta();
            loadQuestions();
          }}
        />
      )}

      {subTab === 'archive' && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
          <h3 className="text-sm font-bold text-slate-900">سؤالات آرشیوشده و ردشده</h3>
          {archiveQuestions.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500">موردی در آرشیو یا ردشده‌ها وجود ندارد.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {archiveQuestions.map((q) => (
                <div key={q.id} className="py-3 flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 flex-1 min-w-0">
                    <div className="text-[11px] text-slate-500">
                      #{toPersianDigits(q.id)} · پایه {toPersianDigits(q.grade)} · {q.chapter} ·{' '}
                      <span className="font-semibold text-rose-700">
                        {q.isArchived ? 'آرشیوشده' : APPROVAL_STATUS_LABELS[q.approvalStatus || 'rejected']}
                      </span>
                    </div>
                    <div className="text-sm text-slate-800">
                      <MathRenderer content={q.promptHtml} />
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => restoreQuestion(q.id)}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-3 text-xs font-semibold text-blue-700"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    بازگردانی
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Header & Actions (Approved Bank View) */}
      {subTab === 'approved' && (
      <div className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div>
            <h2 className="text-base font-bold text-slate-900">بانک جامع سؤالات ریاضی (تأییدشده)</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              فقط سؤالات تأییدشده در این بخش نمایش داده می‌شوند و مجاز به ورود در آزمون‌ساز هوشمند هستند.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {selectedIds.length > 0 && onCreateExamFromQuestions && (
              <button
                type="button"
                onClick={() => onCreateExamFromQuestions(selectedIds)}
                className="min-h-[40px] rounded-xl bg-emerald-700 px-3.5 text-xs font-semibold text-white hover:bg-emerald-800"
              >
                ساخت آزمون با {toPersianDigits(selectedIds.length)} سؤال منتخب
              </button>
            )}
            <button
              type="button"
              onClick={() => setSubTab('sources')}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3.5 text-xs font-semibold text-blue-800 hover:bg-blue-100"
            >
              <FileText className="h-4 w-4 text-blue-700" />
              بارگذاری PDF چندصفحه‌ای
            </button>
            <button
              type="button"
              onClick={() => {
                setDocDrafts([]);
                setDocImportOpen(true);
              }}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              <FileText className="h-4 w-4 text-slate-600" />
              ورود سریع Word
            </button>
            <button
              type="button"
              onClick={() => {
                setAiDrafts([]);
                setAiModalOpen(true);
              }}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              <Sparkles className="h-4 w-4 text-amber-600" />
              پیشنهاد سؤال با هوش مصنوعی
            </button>
            <button
              type="button"
              onClick={openNewQuestion}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-blue-700 px-4 text-xs font-semibold text-white hover:bg-blue-800"
            >
              <Plus className="h-4 w-4" />
              سؤال جدید
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="pointer-events-none absolute right-3 top-3 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              placeholder="جست‌وجو در متن سؤال، فصل یا مبحث..."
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
            value={filterType}
            onChange={(e) => setFilterType(e.target.value)}
            className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-xs"
          >
            <option value="all">همه تیپ‌ها</option>
            {Object.entries(QUESTION_TYPE_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <select
            value={filterDifficulty}
            onChange={(e) => setFilterDifficulty(e.target.value)}
            className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-xs"
          >
            <option value="all">همه سطوح</option>
            <option value="easy">آسان</option>
            <option value="medium">متوسط</option>
            <option value="hard">دشوار</option>
          </select>
          <select
            value={filterChapter}
            onChange={(e) => setFilterChapter(e.target.value)}
            className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-xs max-w-[200px]"
          >
            <option value="all">همه فصل‌ها</option>
            {chapters
              .filter((c) => filterGrade === 'all' || String(c.grade) === filterGrade)
              .map((c) => (
                <option key={c.id} value={c.title}>{c.title}</option>
              ))}
          </select>
          <select
            value={filterSourceType}
            onChange={(e) => setFilterSourceType(e.target.value)}
            className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-xs"
          >
            <option value="all">همه منابع</option>
            <option value="manual">دستی (معلم)</option>
            <option value="pdf_extracted">استخراج از PDF</option>
            <option value="ai_generated">پیشنهاد هوش مصنوعی</option>
          </select>
        </div>

        {/* Questions List */}
        <div className="mt-4 divide-y divide-slate-100">
          {loading ? (
            <div className="py-10 text-center text-sm text-slate-500">در حال بارگذاری...</div>
          ) : questions.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-500">
              هنوز سؤالی با این مشخصات در بانک وجود ندارد.
            </div>
          ) : (
            questions.map((q) => {
              const checked = selectedIds.includes(q.id);
              return (
                <div key={q.id} className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="flex items-start gap-3 flex-1">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setSelectedIds((prev) =>
                          checked ? prev.filter((id) => id !== q.id) : [...prev, q.id]
                        )
                      }
                      className="mt-1 h-4 w-4 rounded border-slate-300"
                    />
                    <div className="space-y-1.5 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span className="font-semibold text-slate-800">
                          پایه {toPersianDigits(q.grade)}
                        </span>
                        <span>·</span>
                        <span>{q.chapter}</span>
                        {q.topic && (
                          <>
                            <span>·</span>
                            <span>{q.topic}</span>
                          </>
                        )}
                        <span>·</span>
                        <span>{QUESTION_TYPE_LABELS[q.type]}</span>
                        <span>·</span>
                        <span>{DIFFICULTY_LABELS[q.difficulty]}</span>
                        <span>·</span>
                        <span className="tabular-nums">{toPersianDigits(q.defaultPoints)} نمره</span>
                        {q.parametricConfig?.enabled && (
                          <>
                            <span>·</span>
                            <span className="text-blue-700 font-medium">پارامتریک (تغییر اعداد)</span>
                          </>
                        )}
                        {q.sourceType && (
                          <>
                            <span>·</span>
                            <span>{SOURCE_TYPE_LABELS[q.sourceType] || q.sourceType}</span>
                          </>
                        )}
                        {q.sourceDocumentTitle && (
                          <>
                            <span>·</span>
                            <span className="text-blue-700">
                              {q.sourceDocumentTitle}
                              {q.sourcePageNumber ? ` (ص ${toPersianDigits(q.sourcePageNumber)})` : ''}
                            </span>
                          </>
                        )}
                        {q.chapterMeta && typeof q.chapterMeta.confidence === 'number' && (
                          <span
                            className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                              q.chapterMeta.needsReview || q.chapterMeta.confidence < 75
                                ? 'border-amber-300 bg-amber-50 text-amber-800'
                                : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                            }`}
                            title={
                              q.chapterMeta.source
                                ? CHAPTER_SOURCE_LABELS[q.chapterMeta.source] || q.chapterMeta.source
                                : undefined
                            }
                          >
                            اطمینان فصل: {toPersianDigits(Math.round(q.chapterMeta.confidence))}٪
                            {q.chapterMeta.needsReview ? ' (بازبینی)' : ''}
                          </span>
                        )}
                      </div>
                      <QuestionFigures
                        images={q.images}
                        fallbackImageUrl={q.imageUrl}
                        placement="before"
                        zoomable
                        maxHeightClass="max-h-36"
                      />
                      <div className="text-sm text-slate-900">
                        <MathRenderer content={q.promptHtml} />
                      </div>
                      <QuestionFigures
                        images={q.images}
                        fallbackImageUrl={q.imageUrl}
                        placement="after"
                        zoomable
                        maxHeightClass="max-h-36"
                      />
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => setPreviewItem(q)}
                      title="پیش‌نمایش"
                      className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100"
                    >
                      <Eye className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditQuestion(q)}
                      title="ویرایش"
                      className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100"
                    >
                      <Edit3 className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => duplicateQuestion(q.id)}
                      title="کپی و نسخه جدید"
                      className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100"
                    >
                      <Copy className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteQuestion(q.id)}
                      title="حذف / آرشیو"
                      className="flex h-9 w-9 items-center justify-center rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
      )}

      {/* Preview Modal */}
      {previewItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-bold text-slate-900">پیش‌نمایش سؤال</h3>
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                className="text-xs font-semibold text-slate-500 hover:text-slate-900"
              >
                بستن
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span>
                پایه {toPersianDigits(previewItem.grade)} · {previewItem.chapter} · {QUESTION_TYPE_LABELS[previewItem.type]} · {DIFFICULTY_LABELS[previewItem.difficulty]}
              </span>
              {previewItem.chapterMeta && typeof previewItem.chapterMeta.confidence === 'number' && (
                <span
                  className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold tabular-nums ${
                    previewItem.chapterMeta.needsReview || previewItem.chapterMeta.confidence < 75
                      ? 'border-amber-300 bg-amber-50 text-amber-800'
                      : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  }`}
                >
                  اطمینان فصل: {toPersianDigits(Math.round(previewItem.chapterMeta.confidence))}٪
                </span>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-sm text-slate-900 space-y-3">
              <QuestionFigures
                images={previewItem.images}
                fallbackImageUrl={previewItem.imageUrl}
                placement="before"
                zoomable
                showMetaBadges
                maxHeightClass="max-h-64"
              />
              <MathRenderer content={previewItem.promptHtml} />
              <QuestionFigures
                images={previewItem.images}
                fallbackImageUrl={previewItem.imageUrl}
                placement="after"
                zoomable
                showMetaBadges
                maxHeightClass="max-h-64"
              />
              <GeometryDiagram diagramJson={previewItem.diagramJson} />
            </div>

            {previewItem.type === 'mcq' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {previewItem.options.map((opt, idx) => (
                  <div
                    key={idx}
                    className={`rounded-xl border p-3 text-sm ${
                      opt.isCorrect ? 'border-emerald-300 bg-emerald-50 font-semibold' : 'border-slate-200 bg-white'
                    }`}
                  >
                    {toPersianDigits(idx + 1)}) <MathRenderer content={opt.label} />
                  </div>
                ))}
              </div>
            )}

            {previewItem.solutionExplanation && (
              <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-3 text-xs leading-6 text-slate-800">
                <strong className="block mb-1 text-blue-900">راه‌حل و توضیح پاسخ:</strong>
                <MathRenderer content={previewItem.solutionExplanation} />
              </div>
            )}
          </div>
        </div>
      )}

      {/* Question Editor Modal */}
      {editorOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={saveQuestion}
            className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-bold text-slate-900">
                {editingId ? 'ویرایش سؤال ریاضی' : 'افزودن سؤال جدید به بانک'}
              </h3>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="text-xs font-semibold text-slate-500 hover:text-slate-800"
              >
                انصراف
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">پایه تحصیلی</label>
                <select
                  value={qGrade}
                  onChange={(e) => {
                    const g = Number(e.target.value) as 7 | 8 | 9;
                    setQGrade(g);
                    setQChapter(getChapterOptionsForGrade(g)[0]);
                  }}
                  className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs"
                >
                  <option value={7}>پایه هفتم</option>
                  <option value={8}>پایه هشتم</option>
                  <option value={9}>پایه نهم</option>
                </select>
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-slate-700">فصل کتاب ریاضی</label>
                  <button
                    type="button"
                    onClick={handleDetectChapterForEditor}
                    disabled={detectingChapter}
                    className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
                  >
                    {detectingChapter ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Sparkles className="h-3 w-3" />
                    )}
                    تشخیص هوشمند فصل
                  </button>
                </div>
                <select
                  value={qChapter}
                  onChange={(e) => setQChapter(e.target.value)}
                  className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs"
                >
                  {!getChapterOptionsForGrade(qGrade).includes(qChapter) && qChapter && (
                    <option value={qChapter}>{qChapter}</option>
                  )}
                  {getChapterOptionsForGrade(qGrade).map((ch) => (
                    <option key={ch} value={ch}>
                      {ch}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">مبحث</label>
                <input
                  type="text"
                  value={qTopic}
                  onChange={(e) => setQTopic(e.target.value)}
                  placeholder="مثلاً: جمع اعداد صحیح"
                  className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs"
                />
              </div>
            </div>

            {qChapterMeta && (qChapterMeta.needsReview || qChapterMeta.reason) && (
              <div
                className={`rounded-xl border px-3 py-2 text-[11px] space-y-0.5 ${
                  qChapterMeta.needsReview
                    ? 'border-amber-300 bg-amber-50 text-amber-900'
                    : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                }`}
              >
                <div className="font-semibold">
                  اطمینان تشخیص فصل: {toPersianDigits(Math.round(qChapterMeta.confidence || 0))}٪
                  {qChapterMeta.source
                    ? ` · ${CHAPTER_SOURCE_LABELS[qChapterMeta.source] || qChapterMeta.source}`
                    : ''}
                </div>
                {qChapterMeta.reason && <div>{qChapterMeta.reason}</div>}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">تیپ سؤال</label>
                <select
                  value={qType}
                  onChange={(e) => setQType(e.target.value as QuestionItem['type'])}
                  className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs"
                >
                  {Object.entries(QUESTION_TYPE_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">سطح دشواری</label>
                <select
                  value={qDifficulty}
                  onChange={(e) => setQDifficulty(e.target.value as QuestionItem['difficulty'])}
                  className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs"
                >
                  <option value="easy">آسان</option>
                  <option value="medium">متوسط</option>
                  <option value="hard">دشوار</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">بارم پیشنهادی</label>
                <input
                  type="number"
                  step="0.25"
                  min="0.25"
                  max="100"
                  value={qPoints}
                  onChange={(e) => setQPoints(Number(e.target.value))}
                  className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs tabular-nums"
                />
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">متن و فرمول سؤال</label>
              <MathEditor value={qPrompt} onChange={setQPrompt} rows={3} />
            </div>

            {/* Multi-Image / Figures Manager + Geometry Diagram */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-bold text-slate-800">تصاویر و شکل‌های مرتبط با سؤال</span>
                  <p className="text-[10px] text-slate-500">
                    امکان ثبت چند شکل، تعیین موقعیت (قبل/بعد از متن)، تغییر ترتیب و بزرگ‌نمایی وجود دارد.
                  </p>
                </div>
                <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3 text-xs font-semibold text-blue-700 hover:bg-blue-100">
                  <ImageIcon className="h-4 w-4" />
                  <span>افزودن تصویر جدید</span>
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleImageUpload(f);
                      e.currentTarget.value = '';
                    }}
                  />
                </label>
              </div>

              {qImages.length > 0 && (
                <div className="space-y-2">
                  {qImages.map((img, idx) => (
                    <div
                      key={`${img.url}-${idx}`}
                      className="flex flex-col sm:flex-row sm:items-center gap-3 rounded-xl border border-slate-200 bg-white p-2.5"
                    >
                      <ProtectedImage
                        src={img.url}
                        alt={img.description || `تصویر ${toPersianDigits(idx + 1)}`}
                        caption={img.description || `تصویر ${toPersianDigits(idx + 1)}`}
                        zoomable
                        paperSurface
                        className="h-16 w-20 object-contain"
                      />
                      <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={img.description || ''}
                          onChange={(e) =>
                            setQImages((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, description: e.target.value } : item
                              )
                            )
                          }
                          placeholder="توضیح شکل (مثلاً: نمودار ون)"
                          className="h-8 rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                        />
                        <select
                          value={img.placement || 'after'}
                          onChange={(e) =>
                            setQImages((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? {
                                      ...item,
                                      placement: e.target.value as 'before' | 'after' | 'inline',
                                    }
                                  : item
                              )
                            )
                          }
                          className="h-8 rounded-lg border border-slate-300 bg-white px-2 text-xs"
                        >
                          <option value="before">قبل از متن سؤال</option>
                          <option value="after">بعد از متن سؤال</option>
                          <option value="inline">درون/همراه متن</option>
                        </select>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleMoveImage(idx, -1)}
                          disabled={idx === 0}
                          className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                          title="انتقال به بالا"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleMoveImage(idx, 1)}
                          disabled={idx === qImages.length - 1}
                          className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                          title="انتقال به پایین"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveImage(idx)}
                          className="rounded-lg border border-rose-200 bg-rose-50 p-1.5 text-rose-700 hover:bg-rose-100"
                          title="حذف تصویر"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <GeometryDiagramEditor value={qDiagramJson} onChange={setQDiagramJson} />

            {/* Type-specific Answer Config */}
            {qType === 'mcq' && (
              <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <p className="text-xs font-semibold text-slate-800">گزینه‌های سؤال تستی (گزینه صحیح را انتخاب کنید):</p>
                {qOptions.map((opt, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="mcqCorrect"
                      checked={opt.isCorrect}
                      onChange={() =>
                        setQOptions((prev) => prev.map((o, i) => ({ ...o, isCorrect: i === idx })))
                      }
                      className="h-4 w-4"
                    />
                    <span className="text-xs font-medium w-6">{toPersianDigits(idx + 1)})</span>
                    <input
                      type="text"
                      value={opt.label}
                      onChange={(e) =>
                        setQOptions((prev) =>
                          prev.map((o, i) => (i === idx ? { ...o, label: e.target.value } : o))
                        )
                      }
                      placeholder={`متن گزینه ${toPersianDigits(idx + 1)} (می‌توانید از [[math:...]] استفاده کنید)`}
                      className="h-9 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-xs"
                    />
                  </div>
                ))}
              </div>
            )}

            {qType === 'true_false' && (
              <div className="flex items-center gap-4 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
                <span className="font-semibold text-slate-800">پاسخ صحیح:</span>
                <label className="flex items-center gap-1.5">
                  <input
                    type="radio"
                    checked={qCorrectBool === 'true'}
                    onChange={() => setQCorrectBool('true')}
                  />
                  درست
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="radio"
                    checked={qCorrectBool === 'false'}
                    onChange={() => setQCorrectBool('false')}
                  />
                  نادرست
                </label>
              </div>
            )}

            {qType === 'matching' && (
              <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-800">جفت‌های وصل‌کردنی:</span>
                  <button
                    type="button"
                    onClick={() => setQMatchingPairs((p) => [...p, { left: '', right: '' }])}
                    className="text-xs font-semibold text-blue-700 hover:underline"
                  >
                    + افزودن ردیف
                  </button>
                </div>
                {qMatchingPairs.map((pair, idx) => (
                  <div key={idx} className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={pair.left}
                      onChange={(e) =>
                        setQMatchingPairs((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, left: e.target.value } : item))
                        )
                      }
                      placeholder="ستون اول (مثلاً √۱۶)"
                      className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                    />
                    <input
                      type="text"
                      value={pair.right}
                      onChange={(e) =>
                        setQMatchingPairs((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, right: e.target.value } : item))
                        )
                      }
                      placeholder="پاسخ متناظر (مثلاً ۴)"
                      className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                    />
                  </div>
                ))}
              </div>
            )}

            {(qType === 'fill_blank' || qType === 'calculation' || qType === 'descriptive' || qType === 'diagram') && (
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  {qType === 'fill_blank' ? 'پاسخ دقیق جای خالی' : 'پاسخ کلیدی / عددی نهایی'}
                </label>
                <input
                  type="text"
                  value={qCorrectText}
                  onChange={(e) => setQCorrectText(e.target.value)}
                  placeholder="مثلاً: 12 یا 3/4"
                  className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs"
                />
              </div>
            )}

            {/* Safe Parametric Variant Config */}
            {(qType === 'mcq' || qType === 'calculation' || qType === 'fill_blank') && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2.5">
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                  <input
                    type="checkbox"
                    checked={paramEnabled}
                    onChange={(e) => setParamEnabled(e.target.checked)}
                    className="h-4 w-4"
                  />
                  فعال‌سازی تغییر هوشمند اعداد برای تولید نسخه‌های متفاوت آزمون (اختیاری)
                </label>
                {paramEnabled && (
                  <div className="space-y-2 pt-1 text-xs">
                    <p className="text-slate-600">
                      متغیرها را با <code className="bg-white px-1 rounded">{'{a}'}</code> و <code className="bg-white px-1 rounded">{'{b}'}</code> در الگوی متن بنویسید تا پاسخ صحیح به‌طور خودکار و معتبر محاسبه شود.
                    </p>
                    <input
                      type="text"
                      value={paramTemplate}
                      onChange={(e) => setParamTemplate(e.target.value)}
                      placeholder="الگوی سؤال: حاصل عبارت {a}x + {b} به ازای x = 2 چقدر است؟"
                      className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3"
                    />
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="text"
                        dir="ltr"
                        value={paramFormula}
                        onChange={(e) => setParamFormula(e.target.value)}
                        placeholder="فرمول پاسخ صحیح: a * 2 + b"
                        className="h-9 rounded-lg border border-slate-300 bg-white px-3 text-left font-mono"
                      />
                      <label className="flex items-center gap-2 text-xs text-slate-700">
                        <input
                          type="checkbox"
                          checked={paramRequireInt}
                          onChange={(e) => setParamRequireInt(e.target.checked)}
                        />
                        نتیجه حتماً عدد صحیح باشد
                      </label>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {paramVars.map((v, idx) => (
                        <div key={idx} className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white p-1.5">
                          <span className="font-mono font-bold">{v.name}:</span>
                          <input
                            type="number"
                            value={v.min}
                            onChange={(e) =>
                              setParamVars((prev) =>
                                prev.map((item, i) => (i === idx ? { ...item, min: Number(e.target.value) } : item))
                              )
                            }
                            className="w-14 rounded border border-slate-200 px-1 py-0.5 text-center"
                          />
                          <span>تا</span>
                          <input
                            type="number"
                            value={v.max}
                            onChange={(e) =>
                              setParamVars((prev) =>
                                prev.map((item, i) => (i === idx ? { ...item, max: Number(e.target.value) } : item))
                              )
                            }
                            className="w-14 rounded border border-slate-200 px-1 py-0.5 text-center"
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">معیار تصحیح و بارم جزئی</label>
                <textarea
                  rows={2}
                  value={qRubric}
                  onChange={(e) => setQRubric(e.target.value)}
                  placeholder="مثلاً: نوشتن فرمول ۰/۵، جایگذاری ۰/۵، پاسخ نهایی ۱ نمره"
                  className="w-full rounded-xl border border-slate-300 p-2.5 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">راه‌حل و توضیح برای دانش‌آموز</label>
                <textarea
                  rows={2}
                  value={qSolution}
                  onChange={(e) => setQSolution(e.target.value)}
                  placeholder="توضیح گام‌به‌گام که پس از انتشار نتایج به دانش‌آموز نمایش داده می‌شود"
                  className="w-full rounded-xl border border-slate-300 p-2.5 text-xs"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="h-10 rounded-xl border border-slate-300 px-4 text-xs font-medium text-slate-700"
              >
                انصراف
              </button>
              <button
                type="submit"
                className="h-10 rounded-xl bg-blue-700 px-6 text-xs font-semibold text-white hover:bg-blue-800"
              >
                ثبت در بانک سؤال
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Word / PDF Import Modal */}
      {docImportOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-bold text-slate-900">استخراج سؤال از فایل Word و PDF</h3>
              <button type="button" onClick={() => setDocImportOpen(false)} className="text-xs font-semibold text-slate-500">
                بستن
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <select
                value={docGrade}
                onChange={(e) => setDocGrade(Number(e.target.value) as 7 | 8 | 9)}
                className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-xs"
              >
                <option value={7}>پایه هفتم</option>
                <option value={8}>پایه هشتم</option>
                <option value={9}>پایه نهم</option>
              </select>

              <label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-xl bg-blue-700 px-4 text-xs font-semibold text-white hover:bg-blue-800">
                <FileText className="h-4 w-4" />
                <span>{docLoading ? 'در حال تحلیل و استخراج...' : 'انتخاب فایل .docx یا .pdf'}</span>
                <input
                  type="file"
                  accept=".docx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                  disabled={docLoading}
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleDocFileSelect(f);
                  }}
                />
              </label>
            </div>

            {docDrafts.length > 0 && (
              <div className="space-y-3">
                <p className="text-xs text-slate-600">
                  هیچ سؤالی بدون تأیید شما وارد بانک نمی‌شود. موارد علامت‌خورده را پیش از ثبت بررسی و اصلاح کنید:
                </p>
                {docDrafts.map((d, idx) => (
                  <div key={idx} className="rounded-xl border border-slate-200 p-3.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="flex items-center gap-2 text-xs font-bold text-slate-800">
                        <input
                          type="checkbox"
                          checked={d.selected}
                          onChange={(e) =>
                            setDocDrafts((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, selected: e.target.checked } : item))
                            )
                          }
                        />
                        سؤال {toPersianDigits(idx + 1)} ({QUESTION_TYPE_LABELS[d.type]})
                      </label>
                      {d.needsReview && (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-800">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          نیازمند بررسی: {d.uncertainReason || 'فرمول یا تصویر نیازمند بازبینی'}
                        </span>
                      )}
                    </div>
                    <MathEditor
                      compact
                      rows={2}
                      value={d.promptHtml}
                      onChange={(val) =>
                        setDocDrafts((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, promptHtml: val } : item))
                        )
                      }
                    />
                  </div>
                ))}

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => commitReviewedDrafts(docDrafts, docGrade, () => setDocImportOpen(false), 'pdf_extracted')}
                    className="h-10 rounded-xl bg-emerald-700 px-5 text-xs font-semibold text-white hover:bg-emerald-800"
                  >
                    تأیید و افزودن موارد منتخب به بانک سؤال
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* AI Question Suggestion Modal */}
      {aiModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-bold text-slate-900">تولید پیشنهادی سؤال ریاضی با هوش مصنوعی</h3>
              <button type="button" onClick={() => setAiModalOpen(false)} className="text-xs font-semibold text-slate-500">
                بستن
              </button>
            </div>

            <form onSubmit={handleAiGenerate} className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <select
                value={aiGrade}
                onChange={(e) => {
                  const g = Number(e.target.value) as 7 | 8 | 9;
                  setAiGrade(g);
                  setAiChapter(getChapterOptionsForGrade(g)[0]);
                }}
                className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-xs"
              >
                <option value={7}>پایه هفتم</option>
                <option value={8}>پایه هشتم</option>
                <option value={9}>پایه نهم</option>
              </select>
              <select
                value={aiChapter}
                onChange={(e) => setAiChapter(e.target.value)}
                className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-xs"
              >
                {getChapterOptionsForGrade(aiGrade).map((ch) => (
                  <option key={ch} value={ch}>
                    {ch}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={aiTopic}
                onChange={(e) => setAiTopic(e.target.value)}
                placeholder="مبحث دقیق (اختیاری)"
                className="h-10 rounded-xl border border-slate-300 px-3 text-xs"
              />
              <select
                value={aiType}
                onChange={(e) => setAiType(e.target.value as QuestionItem['type'])}
                className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-xs"
              >
                {Object.entries(QUESTION_TYPE_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
              <select
                value={aiDiff}
                onChange={(e) => setAiDiff(e.target.value as QuestionItem['difficulty'])}
                className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-xs"
              >
                <option value="easy">آسان</option>
                <option value="medium">متوسط</option>
                <option value="hard">دشوار</option>
              </select>
              <button
                type="submit"
                disabled={aiLoading}
                className="h-10 rounded-xl bg-blue-700 px-4 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
              >
                {aiLoading ? 'در حال تولید...' : `تولید ${toPersianDigits(aiCount)} سؤال پیشنهادی`}
              </button>
            </form>

            {aiDrafts.length > 0 && (
              <div className="space-y-3">
                <p className="text-xs text-slate-600">
                  این سؤالات فقط پیشنهادی هستند؛ پیش از ورود به بانک می‌توانید متن و پاسخ را ویرایش کنید:
                </p>
                {aiDrafts.map((d, idx) => (
                  <div key={idx} className="rounded-xl border border-slate-200 p-3.5 space-y-2">
                    <label className="flex items-center gap-2 text-xs font-bold text-slate-800">
                      <input
                        type="checkbox"
                        checked={d.selected}
                        onChange={(e) =>
                          setAiDrafts((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, selected: e.target.checked } : item))
                          )
                        }
                      />
                      پیش‌نویس {toPersianDigits(idx + 1)}
                    </label>
                    <MathEditor
                      compact
                      rows={2}
                      value={d.promptHtml}
                      onChange={(val) =>
                        setAiDrafts((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, promptHtml: val } : item))
                        )
                      }
                    />
                    {d.solutionExplanation && (
                      <div className="rounded-lg bg-slate-50 p-2 text-xs text-slate-700">
                        <strong>راه‌حل پیشنهادی:</strong> <MathRenderer content={d.solutionExplanation} />
                      </div>
                    )}
                  </div>
                ))}
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => commitReviewedDrafts(aiDrafts, aiGrade, () => setAiModalOpen(false), 'ai_generated')}
                    className="h-10 rounded-xl bg-emerald-700 px-5 text-xs font-semibold text-white hover:bg-emerald-800"
                  >
                    تأیید و ثبت در بانک سؤال
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
