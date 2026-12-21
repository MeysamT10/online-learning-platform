import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Crop,
  Edit3,
  Eye,
  FileText,
  Loader2,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { MathRenderer } from '../../../components/MathRenderer';
import { QuestionFigures } from '../../../components/QuestionFigures';
import { apiFetch } from '../../../utils/api';
import { DIFFICULTY_LABELS, QUESTION_TYPE_LABELS, toPersianDigits } from '../../../utils/persian';
import type { QuestionItem } from '../QuestionBankTab';
import {
  CHAPTER_SOURCE_LABELS,
  DuplicateMatchItem,
  QuestionChapterMeta,
  QuestionMediaItem,
  SOURCE_TYPE_LABELS,
} from './types';

interface BankQuestionRow extends QuestionItem {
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
  reviewNote?: string;
  images?: QuestionMediaItem[];
  chapterMeta?: QuestionChapterMeta | null;
}

interface ReviewQueuePanelProps {
  sourceDocFilter: number | null;
  onClearSourceDocFilter: () => void;
  onEditQuestion: (q: BankQuestionRow) => void;
  onStatsChanged: () => void;
}

interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const ReviewQueuePanel: React.FC<ReviewQueuePanelProps> = ({
  sourceDocFilter,
  onClearSourceDocFilter,
  onEditQuestion,
  onStatsChanged,
}) => {
  const [items, setItems] = useState<BankQuestionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [redetectingId, setRedetectingId] = useState<number | null>(null);

  // Side-by-side comparison modal
  const [compareItem, setCompareItem] = useState<BankQuestionRow | null>(null);
  const [compareDuplicates, setCompareDuplicates] = useState<DuplicateMatchItem[]>([]);

  // Interactive manual crop tool inside Compare modal
  const [cropMode, setCropMode] = useState(false);
  const [cropStart, setCropStart] = useState<{ x: number; y: number } | null>(null);
  const [cropRect, setCropRect] = useState<CropRect | null>(null);
  const [cropDesc, setCropDesc] = useState('');
  const [cropPlacement, setCropPlacement] = useState<'before' | 'after' | 'inline'>('after');
  const [cropping, setCropping] = useState(false);
  const sourceImgRef = useRef<HTMLImageElement | null>(null);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ approvalStatus: 'pending_review' });
      if (sourceDocFilter) qs.set('sourceDocumentId', String(sourceDocFilter));
      if (flaggedOnly) qs.set('needsReview', '1');
      const res = await apiFetch<{ questions: BankQuestionRow[] }>(
        `/api/teacher/bank/questions?${qs.toString()}`
      );
      setItems(res.questions);
      setSelectedIds([]);
      setCompareItem((prev) =>
        prev ? res.questions.find((q) => q.id === prev.id) || null : null
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دریافت صف بازبینی');
    } finally {
      setLoading(false);
    }
  }, [sourceDocFilter, flaggedOnly]);

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  const openCompare = async (q: BankQuestionRow) => {
    setCompareItem(q);
    setCompareDuplicates([]);
    setCropMode(false);
    setCropRect(null);
    setCropDesc('');
    setCropPlacement('after');
    try {
      const res = await apiFetch<{ duplicateMatches: DuplicateMatchItem[] }>(
        `/api/teacher/bank/questions/${q.id}`
      );
      setCompareDuplicates(res.duplicateMatches || []);
    } catch {
      // ignore optional compare fetch failure
    }
  };

  const handleAction = async (qId: number, action: 'approve' | 'reject' | 'archive') => {
    setError('');
    try {
      await apiFetch(`/api/teacher/bank/questions/${qId}/review`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      setNotice(
        action === 'approve'
          ? 'سؤال تأیید و به بانک اصلی منتقل شد.'
          : action === 'reject'
          ? 'سؤال به بخش ردشده‌ها منتقل شد.'
          : 'سؤال آرشیو شد.'
      );
      await loadQueue();
      onStatsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ثبت تصمیم');
    }
  };

  const handleBulk = async (action: 'approve' | 'reject' | 'archive') => {
    if (selectedIds.length === 0) return;
    setError('');
    try {
      const res = await apiFetch<{ count: number }>(`/api/teacher/bank/questions/bulk-review`, {
        method: 'POST',
        body: JSON.stringify({ questionIds: selectedIds, action }),
      });
      setNotice(`عملیات روی ${toPersianDigits(res.count)} سؤال انجام شد.`);
      await loadQueue();
      onStatsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در عملیات گروهی');
    }
  };

  const handleRedetectChapter = async (q: BankQuestionRow) => {
    setError('');
    setRedetectingId(q.id);
    try {
      const res = await apiFetch<{
        result: { grade: number; chapter: string; confidence: number; needsReview: boolean };
      }>(`/api/teacher/bank/questions/${q.id}/redetect-chapter`, {
        method: 'POST',
      });
      setNotice(
        `فصل سؤال #${toPersianDigits(q.id)} مجدداً بررسی شد: پایه ${toPersianDigits(
          res.result.grade
        )} — ${res.result.chapter} (اطمینان ${toPersianDigits(
          Math.round(res.result.confidence)
        )}٪)`
      );
      await loadQueue();
      onStatsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تشخیص مجدد فصل');
    } finally {
      setRedetectingId(null);
    }
  };

  const getRelativePoint = (e: React.PointerEvent<HTMLDivElement>) => {
    const img = sourceImgRef.current;
    if (!img) return null;
    const rect = img.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    return { x, y };
  };

  const handleCropPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!cropMode) return;
    const pt = getRelativePoint(e);
    if (!pt) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setCropStart(pt);
    setCropRect({ x: pt.x, y: pt.y, w: 0, h: 0 });
  };

  const handleCropPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!cropMode || !cropStart) return;
    const pt = getRelativePoint(e);
    if (!pt) return;
    setCropRect({
      x: Math.min(cropStart.x, pt.x),
      y: Math.min(cropStart.y, pt.y),
      w: Math.abs(pt.x - cropStart.x),
      h: Math.abs(pt.y - cropStart.y),
    });
  };

  const handleCropPointerUp = () => {
    setCropStart(null);
    if (cropRect && (cropRect.w < 0.02 || cropRect.h < 0.02)) {
      setCropRect(null);
    }
  };

  const handleSaveManualCrop = async () => {
    if (!compareItem?.sourceDocumentId || !compareItem.sourcePageNumber || !cropRect) return;
    setError('');
    setCropping(true);
    try {
      const scaledX = Math.max(0, Math.min(985, Math.round(cropRect.x * 1000)));
      const scaledY = Math.max(0, Math.min(985, Math.round(cropRect.y * 1000)));
      const scaledW = Math.max(15, Math.min(1000 - scaledX, Math.round(cropRect.w * 1000)));
      const scaledH = Math.max(15, Math.min(1000 - scaledY, Math.round(cropRect.h * 1000)));
      await apiFetch(
        `/api/teacher/bank/source-documents/${compareItem.sourceDocumentId}/pages/${compareItem.sourcePageNumber}/crop`,
        {
          method: 'POST',
          body: JSON.stringify({
            x: scaledX,
            y: scaledY,
            w: scaledW,
            h: scaledH,
            questionId: compareItem.id,
            description: cropDesc.trim(),
            placement: cropPlacement,
          }),
        }
      );
      setNotice('برش تصویر با موفقیت ذخیره و به این سؤال متصل شد.');
      setCropMode(false);
      setCropRect(null);
      setCropDesc('');
      await loadQueue();
      onStatsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در برش تصویر از صفحه منبع');
    } finally {
      setCropping(false);
    }
  };

  const isHighConfidence = (q: BankQuestionRow): boolean => {
    const hasDup = Boolean(q.duplicateOfId && (q.duplicateSimilarity || 0) >= 0.65);
    if (q.needsReview || hasDup) return false;
    if (q.chapterMeta?.needsReview) return false;
    if (typeof q.chapterMeta?.confidence === 'number' && q.chapterMeta.confidence < 80) return false;
    if (q.sourceType === 'ai_generated') return false;
    return true;
  };

  const highConfidenceIds = items.filter(isHighConfidence).map((i) => i.id);

  const selectHighConfidence = () => {
    setSelectedIds(highConfidenceIds);
    if (highConfidenceIds.length > 0) {
      setNotice(
        `${toPersianDigits(highConfidenceIds.length)} سؤال با اطمینان بالا (بدون پرچم خطا، تکراری یا ابهام فصل) انتخاب شد. پس از مرور سریع می‌توانید تأیید گروهی بزنید.`
      );
    } else {
      setNotice('موردی با اطمینان بالا بدون هشدار در این لیست یافت نشد.');
    }
  };

  const toggleAll = () => {
    if (selectedIds.length === items.length) setSelectedIds([]);
    else setSelectedIds(items.map((i) => i.id));
  };

  const renderChapterBadge = (q: BankQuestionRow) => {
    const meta = q.chapterMeta;
    if (!meta || typeof meta.confidence !== 'number') return null;
    const isLow = Boolean(meta.needsReview || meta.confidence < 75);
    return (
      <span
        className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-semibold tabular-nums ${
          isLow
            ? 'border-amber-300 bg-amber-50 text-amber-800'
            : 'border-emerald-200 bg-emerald-50 text-emerald-700'
        }`}
        title={meta.source ? CHAPTER_SOURCE_LABELS[meta.source] || meta.source : undefined}
      >
        {isLow && <AlertTriangle className="h-3 w-3" />}
        اطمینان فصل: {toPersianDigits(Math.round(meta.confidence))}٪
        {isLow ? ' — نیازمند بررسی' : ''}
      </span>
    );
  };

  return (
    <div className="space-y-4">
      {error && (
        <div className="flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')}><X className="h-4 w-4" /></button>
        </div>
      )}
      {notice && (
        <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice('')}><X className="h-4 w-4" /></button>
        </div>
      )}

      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={items.length > 0 && selectedIds.length === items.length}
              onChange={toggleAll}
              className="rounded border-slate-300"
            />
            انتخاب همه ({toPersianDigits(selectedIds.length)} / {toPersianDigits(items.length)})
          </label>

          <button
            type="button"
            onClick={selectHighConfidence}
            disabled={highConfidenceIds.length === 0}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Sparkles className="h-3 w-3" />
            انتخاب موارد با اطمینان بالا ({toPersianDigits(highConfidenceIds.length)})
          </button>

          <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={flaggedOnly}
              onChange={(e) => setFlaggedOnly(e.target.checked)}
              className="rounded border-slate-300"
            />
            فقط نیازمند بازبینی دقیق (ناخوانا / شکل / فصل / مشکوک به تکراری)
          </label>

          {sourceDocFilter && (
            <button
              type="button"
              onClick={onClearSourceDocFilter}
              className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-semibold text-blue-700"
            >
              فیلتر فایل منبع #{toPersianDigits(sourceDocFilter)}
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        {selectedIds.length > 0 && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleBulk('approve')}
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              تأیید گروهی
            </button>
            <button
              type="button"
              onClick={() => handleBulk('reject')}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-100"
            >
              <XCircle className="h-3.5 w-3.5" />
              رد گروهی
            </button>
            <button
              type="button"
              onClick={() => handleBulk('archive')}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-300 px-3 text-xs text-slate-700 hover:bg-slate-50"
            >
              <Archive className="h-3.5 w-3.5" />
              آرشیو
            </button>
          </div>
        )}
      </div>

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-500">
          در حال بارگذاری سؤالات در انتظار تأیید...
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-500">
          هیچ سؤالی در صف انتظار تأیید نیست. سؤالات استخراج‌شده از PDF و پیشنهادهای هوش مصنوعی پیش از ورود به بانک اصلی در اینجا قرار می‌گیرند.
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((q) => {
            const isSelected = selectedIds.includes(q.id);
            const hasDup = Boolean(q.duplicateOfId && (q.duplicateSimilarity || 0) >= 0.65);
            const figCount =
              Array.isArray(q.images) && q.images.length > 0
                ? q.images.length
                : q.imageUrl
                ? 1
                : 0;
            const secondary = q.chapterMeta?.secondaryChapters || [];
            return (
              <div
                key={q.id}
                className={`rounded-2xl border bg-white p-4 sm:p-5 space-y-3 ${
                  q.needsReview || hasDup || q.chapterMeta?.needsReview
                    ? 'border-amber-300'
                    : 'border-slate-200'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() =>
                        setSelectedIds((prev) =>
                          prev.includes(q.id) ? prev.filter((id) => id !== q.id) : [...prev, q.id]
                        )
                      }
                      className="mt-1 rounded border-slate-300"
                    />
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-600 tabular-nums">
                        <span className="font-bold text-slate-900">#{toPersianDigits(q.id)}</span>
                        <span className="rounded-md bg-blue-50 border border-blue-200 px-1.5 py-0.5 font-semibold text-blue-800">
                          پایه {toPersianDigits(q.grade)} · {q.chapter}
                        </span>
                        {renderChapterBadge(q)}
                        {q.topic && <span>· {q.topic}</span>}
                        <span>· {QUESTION_TYPE_LABELS[q.type]}</span>
                        <span>· {DIFFICULTY_LABELS[q.difficulty]}</span>
                        <span>· {toPersianDigits(q.defaultPoints)} نمره</span>
                        {figCount > 0 && (
                          <span className="rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-800">
                            {toPersianDigits(figCount)} شکل/تصویر متصل
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                        <span>منبع: {SOURCE_TYPE_LABELS[q.sourceType || 'manual'] || q.sourceType}</span>
                        {q.sourceDocumentTitle && (
                          <span className="inline-flex items-center gap-1 text-blue-700">
                            <FileText className="h-3 w-3" />
                            {q.sourceDocumentTitle}
                            {q.sourcePageNumber ? ` (صفحه ${toPersianDigits(q.sourcePageNumber)})` : ''}
                          </span>
                        )}
                        {q.chapterMeta?.source && (
                          <span>
                            روش تشخیص فصل: {CHAPTER_SOURCE_LABELS[q.chapterMeta.source] || q.chapterMeta.source}
                          </span>
                        )}
                      </div>
                      {secondary.length > 0 && (
                        <div className="text-[11px] text-amber-800">
                          سایر فصل‌های احتمالی:{' '}
                          {secondary
                            .map((s) => `پایه ${toPersianDigits(s.grade)} - ${s.chapter}`)
                            .join(' | ')}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleRedetectChapter(q)}
                      disabled={redetectingId === q.id}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
                      title="تشخیص مجدد پایه و فصل این سؤال"
                    >
                      {redetectingId === q.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      تشخیص مجدد فصل
                    </button>
                    <button
                      type="button"
                      onClick={() => openCompare(q)}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 text-[11px] font-semibold text-blue-700 hover:bg-blue-100"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      {q.sourcePageImageUrl ? 'مقایسه و برش شکل' : 'بررسی شباهت'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onEditQuestion(q)}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-[11px] text-slate-700 hover:bg-slate-50"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      ویرایش
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAction(q.id, 'approve')}
                      className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-3 text-[11px] font-semibold text-white hover:bg-emerald-700"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      تأیید نهایی
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAction(q.id, 'reject')}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      رد
                    </button>
                  </div>
                </div>

                {(q.needsReview || q.uncertainReason || hasDup || q.chapterMeta?.reason) && (
                  <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                    <div className="space-y-0.5">
                      {q.uncertainReason && <p>{q.uncertainReason}</p>}
                      {q.chapterMeta?.needsReview && q.chapterMeta.reason && (
                        <p>تشخیص فصل: {q.chapterMeta.reason}</p>
                      )}
                      {hasDup && (
                        <p>
                          هشدار شباهت ({toPersianDigits(Math.round((q.duplicateSimilarity || 0) * 100))}٪) با سؤال شماره #{toPersianDigits(q.duplicateOfId || 0)} — به‌صورت خودکار حذف نشده است؛ لطفاً مقایسه کنید.
                        </p>
                      )}
                    </div>
                  </div>
                )}

                <div className="rounded-xl border border-slate-100 bg-slate-50/60 p-3 text-sm leading-7 text-slate-900 space-y-2">
                  <QuestionFigures
                    images={q.images}
                    fallbackImageUrl={q.imageUrl}
                    placement="before"
                    zoomable
                    showMetaBadges
                    maxHeightClass="max-h-56"
                  />
                  <MathRenderer content={q.promptHtml} />
                  <QuestionFigures
                    images={q.images}
                    fallbackImageUrl={q.imageUrl}
                    placement="after"
                    zoomable
                    showMetaBadges
                    maxHeightClass="max-h-56"
                  />
                  {q.options && q.options.length > 0 && (
                    <ul className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs">
                      {q.options.map((opt, idx) => (
                        <li
                          key={idx}
                          className={`rounded-lg border px-2.5 py-1.5 ${
                            opt.isCorrect
                              ? 'border-emerald-300 bg-emerald-50 text-emerald-900 font-semibold'
                              : 'border-slate-200 bg-white text-slate-700'
                          }`}
                        >
                          {toPersianDigits(idx + 1)}) <MathRenderer content={opt.label} />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Side-by-side Source Page, Manual Crop & Duplicate Comparison Modal */}
      {compareItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/75 p-4">
          <div className="flex max-h-[94vh] w-full max-w-6xl flex-col rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-2xl">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3">
              <div className="text-sm font-bold text-slate-900">
                مقایسه سؤال #{toPersianDigits(compareItem.id)} با صفحه منبع و مدیریت شکل‌ها
              </div>
              <button
                type="button"
                onClick={() => setCompareItem(null)}
                className="rounded-lg border border-slate-200 p-1.5 text-slate-700 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid flex-1 grid-cols-1 lg:grid-cols-2 gap-4 overflow-y-auto p-5">
              {/* Extracted Text, Figures & Duplicates */}
              <div className="space-y-4">
                <div className="rounded-xl border border-slate-200 p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-bold text-slate-700">متن و تصاویر متصل به سؤال:</div>
                    {renderChapterBadge(compareItem)}
                  </div>
                  <div className="text-xs text-slate-600">
                    پایه {toPersianDigits(compareItem.grade)} · {compareItem.chapter}
                    {compareItem.topic ? ` · ${compareItem.topic}` : ''}
                  </div>
                  <QuestionFigures
                    images={compareItem.images}
                    fallbackImageUrl={compareItem.imageUrl}
                    placement="before"
                    zoomable
                    showMetaBadges
                    maxHeightClass="max-h-48"
                  />
                  <div className="text-sm leading-8 text-slate-900">
                    <MathRenderer content={compareItem.promptHtml} />
                  </div>
                  <QuestionFigures
                    images={compareItem.images}
                    fallbackImageUrl={compareItem.imageUrl}
                    placement="after"
                    zoomable
                    showMetaBadges
                    maxHeightClass="max-h-48"
                  />
                  {compareItem.uncertainReason && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
                      {compareItem.uncertainReason}
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-slate-200 p-4 space-y-2.5">
                  <div className="text-xs font-bold text-slate-700">
                    مقایسه با سؤالات مشابه در بانک ({toPersianDigits(compareDuplicates.length)})
                  </div>
                  {compareDuplicates.length === 0 ? (
                    <p className="text-xs text-emerald-700">سؤال مشابهی در این پایه یافت نشد.</p>
                  ) : (
                    compareDuplicates.map((d) => (
                      <div key={d.questionId} className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 space-y-1 text-xs">
                        <div className="flex items-center justify-between font-bold text-amber-900">
                          <span>سؤال #{toPersianDigits(d.questionId)} — {d.chapter}</span>
                          <span className="tabular-nums">{toPersianDigits(Math.round(d.similarity * 100))}٪ شباهت</span>
                        </div>
                        <div className="text-slate-800 leading-6">
                          <MathRenderer content={d.promptHtml} />
                        </div>
                        <div className="text-[11px] text-amber-800">{d.reasons.join(' · ')}</div>
                      </div>
                    ))
                  )}
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const target = compareItem;
                      setCompareItem(null);
                      onEditQuestion(target);
                    }}
                    className="h-9 rounded-xl border border-slate-300 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    ویرایش سؤال و تصاویر
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await handleAction(compareItem.id, 'approve');
                      setCompareItem(null);
                    }}
                    className="h-9 rounded-xl bg-emerald-600 px-5 text-xs font-semibold text-white hover:bg-emerald-700"
                  >
                    تأیید نهایی و انتقال به بانک
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await handleAction(compareItem.id, 'reject');
                      setCompareItem(null);
                    }}
                    className="h-9 rounded-xl bg-rose-600 px-4 text-xs font-semibold text-white hover:bg-rose-700"
                  >
                    رد سؤال
                  </button>
                </div>
              </div>

              {/* Source Page Image with Interactive Manual Figure Crop Tool */}
              <div className="rounded-xl border border-slate-200 bg-slate-100 p-3 flex flex-col gap-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-bold text-slate-700">
                    تصویر صفحه منبع {compareItem.sourcePageNumber ? `(صفحه ${toPersianDigits(compareItem.sourcePageNumber)})` : ''}
                  </div>
                  {compareItem.sourceDocumentId && compareItem.sourcePageNumber && (
                    <button
                      type="button"
                      onClick={() => {
                        setCropMode((prev) => !prev);
                        setCropRect(null);
                      }}
                      className={`inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-[11px] font-semibold transition ${
                        cropMode
                          ? 'bg-blue-700 text-white'
                          : 'border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100'
                      }`}
                    >
                      <Crop className="h-3.5 w-3.5" />
                      {cropMode ? 'لغو حالت برش دستی' : 'برش دستی شکل از این صفحه'}
                    </button>
                  )}
                </div>

                {cropMode && (
                  <div className="rounded-lg border border-blue-200 bg-blue-50 p-2.5 space-y-2 text-[11px] text-blue-900">
                    <p>روی تصویر زیر کلیک کرده و بکشید تا کادر شکل، جدول یا نمودار انتخاب شود.</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={cropDesc}
                        onChange={(e) => setCropDesc(e.target.value)}
                        placeholder="توضیح کوتاه شکل (اختیاری)"
                        className="h-8 rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                      />
                      <select
                        value={cropPlacement}
                        onChange={(e) =>
                          setCropPlacement(e.target.value as 'before' | 'after' | 'inline')
                        }
                        className="h-8 rounded-lg border border-slate-300 bg-white px-2 text-xs"
                      >
                        <option value="before">نمایش قبل از متن سؤال</option>
                        <option value="after">نمایش بعد از متن سؤال</option>
                        <option value="inline">همراه/درون متن سؤال</option>
                      </select>
                    </div>
                    {cropRect && (
                      <div className="flex items-center justify-between gap-2 pt-1">
                        <span className="tabular-nums text-[10px]">
                          ابعاد کادر: {toPersianDigits(Math.round(cropRect.w * 100))}٪ ×{' '}
                          {toPersianDigits(Math.round(cropRect.h * 100))}٪
                        </span>
                        <button
                          type="button"
                          disabled={cropping}
                          onClick={handleSaveManualCrop}
                          className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          {cropping ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <CheckCircle2 className="h-3.5 w-3.5" />
                          )}
                          برش و اتصال به سؤال
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {compareItem.sourcePageImageUrl ? (
                  <div
                    className={`relative mx-auto w-full select-none overflow-hidden rounded-lg border border-slate-300 bg-white shadow-sm ${
                      cropMode ? 'cursor-crosshair touch-none' : ''
                    }`}
                    onPointerDown={handleCropPointerDown}
                    onPointerMove={handleCropPointerMove}
                    onPointerUp={handleCropPointerUp}
                  >
                    <img
                      ref={sourceImgRef}
                      src={compareItem.sourcePageImageUrl}
                      alt="تصویر صفحه منبع PDF"
                      draggable={false}
                      className="block w-full bg-white"
                    />
                    {cropMode && cropRect && (
                      <div
                        className="pointer-events-none absolute border-2 border-blue-600 bg-blue-500/20 shadow-sm"
                        style={{
                          left: `${cropRect.x * 100}%`,
                          top: `${cropRect.y * 100}%`,
                          width: `${cropRect.w * 100}%`,
                          height: `${cropRect.h * 100}%`,
                        }}
                      />
                    )}
                  </div>
                ) : (
                  <div className="flex flex-1 items-center justify-center py-12 text-xs text-slate-500">
                    تصویر صفحه منبع برای این سؤال ثبت نشده است.
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
