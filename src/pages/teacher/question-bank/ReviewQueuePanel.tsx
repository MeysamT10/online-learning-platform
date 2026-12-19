import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Edit3,
  Eye,
  FileText,
  X,
  XCircle,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { MathRenderer } from '../../../components/MathRenderer';
import { apiFetch } from '../../../utils/api';
import { DIFFICULTY_LABELS, QUESTION_TYPE_LABELS, toPersianDigits } from '../../../utils/persian';
import type { QuestionItem } from '../QuestionBankTab';
import { DuplicateMatchItem, SOURCE_TYPE_LABELS } from './types';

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
}

interface ReviewQueuePanelProps {
  sourceDocFilter: number | null;
  onClearSourceDocFilter: () => void;
  onEditQuestion: (q: BankQuestionRow) => void;
  onStatsChanged: () => void;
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

  // Side-by-side comparison modal
  const [compareItem, setCompareItem] = useState<BankQuestionRow | null>(null);
  const [compareDuplicates, setCompareDuplicates] = useState<DuplicateMatchItem[]>([]);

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

  const toggleAll = () => {
    if (selectedIds.length === items.length) setSelectedIds([]);
    else setSelectedIds(items.map((i) => i.id));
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

          <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={flaggedOnly}
              onChange={(e) => setFlaggedOnly(e.target.checked)}
              className="rounded border-slate-300"
            />
            فقط نیازمند بازبینی دقیق (ناخوانا / شکل / مشکوک به تکراری)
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
            return (
              <div
                key={q.id}
                className={`rounded-2xl border bg-white p-4 sm:p-5 space-y-3 ${
                  q.needsReview || hasDup ? 'border-amber-300' : 'border-slate-200'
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
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-slate-600 tabular-nums">
                        <span className="font-bold text-slate-900">#{toPersianDigits(q.id)}</span>
                        <span>پایه {toPersianDigits(q.grade)}</span>
                        <span>· {q.chapter}</span>
                        {q.topic && <span>· {q.topic}</span>}
                        <span>· {QUESTION_TYPE_LABELS[q.type]}</span>
                        <span>· {DIFFICULTY_LABELS[q.difficulty]}</span>
                        <span>· {toPersianDigits(q.defaultPoints)} نمره</span>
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
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => openCompare(q)}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 text-[11px] font-semibold text-blue-700"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      {q.sourcePageImageUrl ? 'مقایسه با صفحه منبع' : 'بررسی شباهت'}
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
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 text-[11px] font-semibold text-rose-700"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      رد
                    </button>
                  </div>
                </div>

                {(q.needsReview || q.uncertainReason || hasDup) && (
                  <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                    <div className="space-y-0.5">
                      {q.uncertainReason && <p>{q.uncertainReason}</p>}
                      {hasDup && (
                        <p>
                          هشدار شباهت ({toPersianDigits(Math.round((q.duplicateSimilarity || 0) * 100))}٪) با سؤال شماره #{toPersianDigits(q.duplicateOfId || 0)} — به‌صورت خودکار حذف نشده است؛ لطفاً مقایسه کنید.
                        </p>
                      )}
                    </div>
                  </div>
                )}

                <div className="rounded-xl border border-slate-100 bg-slate-50/60 p-3 text-sm leading-7 text-slate-900">
                  <MathRenderer content={q.promptHtml} />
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

      {/* Side-by-side Source Page & Duplicate Comparison Modal */}
      {compareItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 p-4">
          <div className="flex max-h-[92vh] w-full max-w-6xl flex-col rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
              <div className="text-sm font-bold text-slate-900">
                مقایسه سؤال #{toPersianDigits(compareItem.id)} با صفحه منبع و موارد مشابه
              </div>
              <button
                type="button"
                onClick={() => setCompareItem(null)}
                className="rounded-lg border border-slate-200 p-1.5 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid flex-1 grid-cols-1 lg:grid-cols-2 gap-4 overflow-y-auto p-5">
              {/* Extracted Text & Duplicates */}
              <div className="space-y-4">
                <div className="rounded-xl border border-slate-200 p-4 space-y-2">
                  <div className="text-xs font-bold text-slate-700">متن استخراج‌شده:</div>
                  <div className="text-sm leading-8 text-slate-900">
                    <MathRenderer content={compareItem.promptHtml} />
                  </div>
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
                    className="h-9 rounded-xl border border-slate-300 px-4 text-xs font-semibold text-slate-700"
                  >
                    ویرایش سؤال
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await handleAction(compareItem.id, 'approve');
                      setCompareItem(null);
                    }}
                    className="h-9 rounded-xl bg-emerald-600 px-5 text-xs font-semibold text-white"
                  >
                    تأیید نهایی و انتقال به بانک
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await handleAction(compareItem.id, 'reject');
                      setCompareItem(null);
                    }}
                    className="h-9 rounded-xl bg-rose-600 px-4 text-xs font-semibold text-white"
                  >
                    رد سؤال
                  </button>
                </div>
              </div>

              {/* Source Page Image */}
              <div className="rounded-xl border border-slate-200 bg-slate-100 p-3 flex flex-col">
                <div className="mb-2 text-xs font-bold text-slate-700">
                  تصویر صفحه منبع {compareItem.sourcePageNumber ? `(صفحه ${toPersianDigits(compareItem.sourcePageNumber)})` : ''}
                </div>
                {compareItem.sourcePageImageUrl ? (
                  <img
                    src={compareItem.sourcePageImageUrl}
                    alt="تصویر صفحه منبع PDF"
                    className="w-full rounded-lg border border-slate-300 bg-white shadow-sm"
                  />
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
