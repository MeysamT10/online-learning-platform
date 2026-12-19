import {
  AlertTriangle,
  Archive,
  BookOpen,
  CheckCircle2,
  Eye,
  FileText,
  FolderPlus,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../../utils/api';
import { toPersianDigits } from '../../../utils/persian';
import {
  CurriculumChapter,
  DOC_KIND_LABELS,
  JOB_STATUS_LABELS,
  SourceDocumentItem,
} from './types';

interface PdfSourcesPanelProps {
  chapters: CurriculumChapter[];
  onChaptersChanged: () => void;
  onDataChanged: () => void;
  onGoToReviewForDoc: (docId: number) => void;
}

export const PdfSourcesPanel: React.FC<PdfSourcesPanelProps> = ({
  chapters,
  onChaptersChanged,
  onDataChanged,
  onGoToReviewForDoc,
}) => {
  const [docs, setDocs] = useState<SourceDocumentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [showArchived, setShowArchived] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Upload form
  const [grade, setGrade] = useState<7 | 8 | 9>(7);
  const [lesson, setLesson] = useState('ریاضی');
  const [chapter, setChapter] = useState('');
  const [topic, setTopic] = useState('');
  const [title, setTitle] = useState('');
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [uploading, setUploading] = useState(false);

  // Expanded job pages & modals
  const [expandedDocId, setExpandedDocId] = useState<number | null>(null);
  const [previewPdfUrl, setPreviewPdfUrl] = useState<{ url: string; title: string } | null>(null);
  const [previewPageImg, setPreviewPageImg] = useState<{ url: string; title: string } | null>(null);
  const [confirmDeleteDoc, setConfirmDeleteDoc] = useState<SourceDocumentItem | null>(null);

  // Chapter manager modal
  const [chapModalOpen, setChapModalOpen] = useState(false);
  const [newChapGrade, setNewChapGrade] = useState<7 | 8 | 9>(7);
  const [newChapTitle, setNewChapTitle] = useState('');
  const [newChapOrder, setNewChapOrder] = useState(1);
  const [newChapTopics, setNewChapTopics] = useState('');

  const gradeChapters = chapters.filter((c) => c.grade === grade && !c.isArchived);

  useEffect(() => {
    if (!chapter && gradeChapters.length > 0) {
      setChapter(gradeChapters[0].title);
    }
  }, [grade, chapters]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadDocs = useCallback(async () => {
    try {
      const res = await apiFetch<{ documents: SourceDocumentItem[] }>(
        `/api/teacher/bank/source-documents?archived=${showArchived ? '1' : '0'}`
      );
      setDocs(res.documents);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دریافت لیست فایل‌های PDF');
    } finally {
      setLoading(false);
    }
  }, [showArchived]);

  useEffect(() => {
    loadDocs();
  }, [loadDocs]);

  // Poll automatically while any job is queued or processing
  useEffect(() => {
    const hasActive = docs.some(
      (d) => d.latestJob && (d.latestJob.status === 'queued' || d.latestJob.status === 'processing' || d.latestJob.isRunning)
    );
    if (!hasActive) return;
    const timer = setInterval(() => {
      loadDocs();
      onDataChanged();
    }, 3500);
    return () => clearInterval(timer);
  }, [docs, loadDocs, onDataChanged]);

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedFiles.length === 0) {
      setError('لطفاً حداقل یک فایل PDF انتخاب کنید.');
      return;
    }
    setError('');
    setNotice('');
    setUploading(true);

    let successCount = 0;
    const errs: string[] = [];

    for (const file of selectedFiles) {
      try {
        const fd = new FormData();
        fd.append('file', file);
        fd.append('grade', String(grade));
        fd.append('lesson', lesson || 'ریاضی');
        fd.append('chapter', chapter || '');
        fd.append('topic', topic || '');
        fd.append(
          'title',
          selectedFiles.length === 1 && title.trim()
            ? title.trim()
            : file.name.replace(/\.pdf$/i, '')
        );

        const res = await fetch('/api/teacher/bank/source-documents', {
          method: 'POST',
          credentials: 'same-origin',
          body: fd,
        });
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) {
          errs.push(`${file.name}: ${data.error || 'خطای بارگذاری'}`);
        } else {
          successCount++;
        }
      } catch (err) {
        errs.push(`${file.name}: ${err instanceof Error ? err.message : 'خطای شبکه'}`);
      }
    }

    setUploading(false);
    setSelectedFiles([]);
    setTitle('');
    if (successCount > 0) {
      setNotice(`${toPersianDigits(successCount)} فایل PDF ثبت شد و پردازش صفحه‌به‌صفحه آغاز گردید.`);
      await loadDocs();
      onDataChanged();
    }
    if (errs.length > 0) {
      setError(errs.join(' | '));
    }
  };

  const handleRetryJob = async (jobId: number) => {
    setError('');
    try {
      await apiFetch(`/api/teacher/bank/jobs/${jobId}/retry`, { method: 'POST' });
      setNotice('پردازش مجدد صفحات ناموفق در صف قرار گرفت.');
      await loadDocs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در شروع مجدد');
    }
  };

  const handleToggleArchive = async (doc: SourceDocumentItem) => {
    setError('');
    try {
      await apiFetch(`/api/teacher/bank/source-documents/${doc.id}/archive`, {
        method: 'PATCH',
        body: JSON.stringify({ isArchived: !doc.isArchived }),
      });
      await loadDocs();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تغییر وضعیت آرشیو');
    }
  };

  const handleDeleteDoc = async () => {
    if (!confirmDeleteDoc) return;
    setError('');
    try {
      await apiFetch(`/api/teacher/bank/source-documents/${confirmDeleteDoc.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ confirm: true }),
      });
      setConfirmDeleteDoc(null);
      setNotice('فایل منبع حذف شد. سؤالات تأییدشده قبلی در بانک سؤال حفظ شدند.');
      await loadDocs();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در حذف فایل منبع');
    }
  };

  const handleAddChapter = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await apiFetch('/api/teacher/bank/chapters', {
        method: 'POST',
        body: JSON.stringify({
          grade: newChapGrade,
          lesson: 'ریاضی',
          chapterOrder: Number(newChapOrder) || 1,
          title: newChapTitle.trim(),
          topics: newChapTopics
            .split(/[،,]/)
            .map((t) => t.trim())
            .filter(Boolean),
        }),
      });
      setNewChapTitle('');
      setNewChapTopics('');
      onChaptersChanged();
      setNotice('فصل جدید به ساختار سرفصل اضافه شد.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ثبت فصل');
    }
  };

  const formatSize = (bytes: number) => {
    if (bytes < 1024 * 1024) return `${toPersianDigits(Math.round(bytes / 1024))} کیلوبایت`;
    return `${toPersianDigits((bytes / (1024 * 1024)).toFixed(1))} مگابایت`;
  };

  return (
    <div className="space-y-5">
      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => setError('')}><X className="h-4 w-4" /></button>
        </div>
      )}
      {notice && (
        <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice('')}><X className="h-4 w-4" /></button>
        </div>
      )}

      {/* Upload Form */}
      <form
        onSubmit={handleUpload}
        className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900">بارگذاری منابع PDF و استخراج هوشمند صفحه‌به‌صفحه</h3>
            <p className="mt-1 text-xs text-slate-500">
              پشتیبانی از فایل‌های PDF متنی، اسکن‌شده (OCR) و ترکیبی تا ۳۰ مگابایت و ۸۰ صفحه. سؤالات استخراج‌شده ابتدا وارد صف «در انتظار تأیید» می‌شوند.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setChapModalOpen(true)}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <FolderPlus className="h-4 w-4" />
            مدیریت فصل‌ها و مباحث
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">پایه تحصیلی</label>
            <select
              value={grade}
              onChange={(e) => {
                const g = Number(e.target.value) as 7 | 8 | 9;
                setGrade(g);
                const first = chapters.find((c) => c.grade === g && !c.isArchived);
                setChapter(first ? first.title : '');
              }}
              className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs"
            >
              <option value={7}>هفتم</option>
              <option value={8}>هشتم</option>
              <option value={9}>نهم</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">درس</label>
            <input
              type="text"
              value={lesson}
              onChange={(e) => setLesson(e.target.value)}
              className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">فصل پیش‌فرض</label>
            <select
              value={chapter}
              onChange={(e) => setChapter(e.target.value)}
              className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs"
            >
              <option value="">تشخیص خودکار از متن PDF</option>
              {gradeChapters.map((c) => (
                <option key={c.id} value={c.title}>{c.title}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">مبحث (اختیاری)</label>
            <input
              type="text"
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder="مثلاً: معادله‌های خطی"
              className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-end">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">عنوان منبع (برای آپلود تکی)</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="مثلاً: جزوه نمونه سؤال فصل ۳ ریاضی هفتم"
              className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">انتخاب یک یا چند فایل PDF</label>
            <input
              type="file"
              accept="application/pdf,.pdf"
              multiple
              onChange={(e) => setSelectedFiles(Array.from(e.target.files || []))}
              className="block w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs file:ml-3 file:rounded-lg file:border-0 file:bg-blue-700 file:px-3 file:py-1 file:text-xs file:font-semibold file:text-white"
            />
          </div>
        </div>

        {selectedFiles.length > 0 && (
          <div className="text-xs text-slate-600">
            {toPersianDigits(selectedFiles.length)} فایل انتخاب شده:{' '}
            {selectedFiles.map((f) => `${f.name} (${formatSize(f.size)})`).join('، ')}
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={uploading || selectedFiles.length === 0}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-blue-700 px-5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
          >
            {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            بارگذاری و شروع استخراج هوشمند
          </button>
        </div>
      </form>

      {/* Sources List */}
      <div className="rounded-2xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5">
          <h4 className="text-sm font-bold text-slate-900">فایل‌های PDF ثبت‌شده ({toPersianDigits(docs.length)})</h4>
          <div className="flex items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(e) => setShowArchived(e.target.checked)}
                className="rounded border-slate-300"
              />
              نمایش آرشیوشده‌ها
            </label>
            <button
              type="button"
              onClick={loadDocs}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-xs text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              بروزرسانی
            </button>
          </div>
        </div>

        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">در حال دریافت لیست فایل‌ها...</div>
        ) : docs.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            هنوز فایل PDFی در سامانه بارگذاری نشده است. از فرم بالا اولین فایل را اضافه کنید.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {docs.map((doc) => {
              const job = doc.latestJob;
              const isExpanded = expandedDocId === doc.id;
              return (
                <div key={doc.id} className="p-4 sm:p-5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <FileText className="h-4 w-4 shrink-0 text-blue-700" />
                        <span className="text-sm font-bold text-slate-900">{doc.title}</span>
                        <span className="text-[11px] text-slate-500">
                          پایه {toPersianDigits(doc.grade)} · {doc.chapter || 'تشخیص خودکار'}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 tabular-nums">
                        <span>{toPersianDigits(doc.pageCount)} صفحه</span>
                        <span>{formatSize(doc.sizeBytes)}</span>
                        <span>{DOC_KIND_LABELS[doc.docKind] || doc.docKind}</span>
                        <span>سؤالات تأییدشده: {toPersianDigits(doc.approvedQuestions)}</span>
                        <span className="text-amber-700">در انتظار تأیید: {toPersianDigits(doc.pendingQuestions)}</span>
                        <span className="font-mono">SHA:{doc.sha256Short}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {doc.pendingQuestions > 0 && (
                        <button
                          type="button"
                          onClick={() => onGoToReviewForDoc(doc.id)}
                          className="inline-flex h-8 items-center gap-1 rounded-lg bg-amber-600 px-2.5 text-[11px] font-semibold text-white hover:bg-amber-700"
                        >
                          <BookOpen className="h-3.5 w-3.5" />
                          بازبینی ({toPersianDigits(doc.pendingQuestions)})
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          setPreviewPdfUrl({
                            url: `/api/teacher/bank/source-documents/${doc.id}/file`,
                            title: doc.title,
                          })
                        }
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-[11px] text-slate-700 hover:bg-slate-50"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        نمایش PDF
                      </button>
                      {job && job.failedPages > 0 && (
                        <button
                          type="button"
                          onClick={() => handleRetryJob(job.id)}
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 text-[11px] font-semibold text-blue-700"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          تلاش مجدد ({toPersianDigits(job.failedPages)})
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleToggleArchive(doc)}
                        title={doc.isArchived ? 'بازگردانی از آرشیو' : 'آرشیو فایل'}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
                      >
                        <Archive className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteDoc(doc)}
                        title="حذف منبع PDF"
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Progress bar & job summary */}
                  {job && (
                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 font-semibold text-slate-800">
                          {(job.status === 'processing' || job.status === 'queued') && (
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
                          )}
                          <span>{JOB_STATUS_LABELS[job.status] || job.status}</span>
                          <span className="text-slate-500 tabular-nums">
                            ({toPersianDigits(job.progressPercent)}٪)
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600 tabular-nums">
                          <span>پردازش‌شده: {toPersianDigits(job.processedPages)} / {toPersianDigits(job.totalPages)}</span>
                          <span>استخراج‌شده: {toPersianDigits(job.extractedCount)} سؤال</span>
                          {job.duplicateCount > 0 && (
                            <span className="text-amber-700">مشابه/تکراری شناسایی‌شده: {toPersianDigits(job.duplicateCount)}</span>
                          )}
                          {job.failedPages > 0 && (
                            <span className="text-rose-700">خطا: {toPersianDigits(job.failedPages)} صفحه</span>
                          )}
                          <button
                            type="button"
                            onClick={() => setExpandedDocId(isExpanded ? null : doc.id)}
                            className="font-semibold text-blue-700 hover:underline"
                          >
                            {isExpanded ? 'بستن جزئیات صفحات' : 'جزئیات صفحات'}
                          </button>
                        </div>
                      </div>

                      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                        <div
                          className={`h-full transition-all ${
                            job.status === 'failed'
                              ? 'bg-rose-600'
                              : job.status === 'completed_with_errors'
                              ? 'bg-amber-500'
                              : 'bg-blue-700'
                          }`}
                          style={{ width: `${job.progressPercent}%` }}
                        />
                      </div>

                      {job.lastError && (
                        <p className="text-[11px] text-rose-700">آخرین خطا: {job.lastError}</p>
                      )}

                      {isExpanded && (
                        <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pt-2 border-t border-slate-200">
                          {job.pages.map((p) => (
                            <div
                              key={p.id}
                              className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-[11px]"
                            >
                              <div className="min-w-0">
                                <div className="font-semibold text-slate-800">
                                  صفحه {toPersianDigits(p.pageNumber)}
                                  {p.status === 'completed' && (
                                    <span className="mr-1.5 font-normal text-emerald-700">
                                      ({toPersianDigits(p.extractedCount)} سؤال · {p.usedOcr ? 'OCR' : 'متنی'})
                                    </span>
                                  )}
                                  {p.status === 'failed' && <span className="mr-1.5 text-rose-700">ناموفق</span>}
                                  {p.status === 'processing' && <span className="mr-1.5 text-blue-700">در حال بررسی...</span>}
                                  {p.status === 'pending' && <span className="mr-1.5 text-slate-500">در صف</span>}
                                </div>
                                {p.errorMessage && (
                                  <div className="truncate text-rose-600" title={p.errorMessage}>
                                    {p.errorMessage}
                                  </div>
                                )}
                              </div>
                              {p.status === 'completed' && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPreviewPageImg({
                                      url: p.imageUrl,
                                      title: `${doc.title} — صفحه ${toPersianDigits(p.pageNumber)}`,
                                    })
                                  }
                                  className="shrink-0 text-blue-700 hover:underline"
                                >
                                  تصویر
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* PDF Viewer Modal */}
      {previewPdfUrl && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="flex h-[88vh] w-full max-w-4xl flex-col rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <span className="text-sm font-bold text-slate-900 truncate">{previewPdfUrl.title}</span>
              <button
                type="button"
                onClick={() => setPreviewPdfUrl(null)}
                className="rounded-lg border border-slate-200 p-1.5 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <iframe
              src={previewPdfUrl.url}
              title={previewPdfUrl.title}
              className="flex-1 w-full bg-slate-100"
            />
          </div>
        </div>
      )}

      {/* Rendered Page Image Preview */}
      {previewPageImg && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 p-4">
          <div className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <span className="text-sm font-bold text-slate-900">{previewPageImg.title}</span>
              <button
                type="button"
                onClick={() => setPreviewPageImg(null)}
                className="rounded-lg border border-slate-200 p-1.5 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-auto bg-slate-100 p-4 text-center">
              <img
                src={previewPageImg.url}
                alt={previewPageImg.title}
                className="mx-auto max-w-full rounded-lg border border-slate-300 bg-white shadow"
              />
            </div>
          </div>
        </div>
      )}

      {/* Confirm Delete Modal */}
      {confirmDeleteDoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 space-y-4 shadow-xl">
            <h4 className="text-sm font-bold text-slate-900">تأیید حذف فایل منبع PDF</h4>
            <p className="text-xs leading-6 text-slate-600">
              آیا از حذف فایل «{confirmDeleteDoc.title}» مطمئن هستید؟ سؤالات استخراج‌شده قبلی حذف نمی‌شوند و صرفاً ارتباط آن‌ها با این فایل منبع قطع می‌شود.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteDoc(null)}
                className="h-9 rounded-xl border border-slate-300 px-4 text-xs"
              >
                انصراف
              </button>
              <button
                type="button"
                onClick={handleDeleteDoc}
                className="h-9 rounded-xl bg-rose-600 px-4 text-xs font-semibold text-white hover:bg-rose-700"
              >
                حذف قطعی فایل
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Chapter Manager Modal */}
      {chapModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[88vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-bold text-slate-900">مدیریت پویای فصل‌ها و مباحث</h4>
              <button type="button" onClick={() => setChapModalOpen(false)} className="rounded-lg p-1 hover:bg-slate-100">
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleAddChapter} className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <select
                value={newChapGrade}
                onChange={(e) => setNewChapGrade(Number(e.target.value) as 7 | 8 | 9)}
                className="h-9 rounded-lg border border-slate-300 bg-white px-2 text-xs"
              >
                <option value={7}>هفتم</option>
                <option value={8}>هشتم</option>
                <option value={9}>نهم</option>
              </select>
              <input
                type="number"
                min={1}
                value={newChapOrder}
                onChange={(e) => setNewChapOrder(Number(e.target.value))}
                placeholder="شماره"
                className="h-9 rounded-lg border border-slate-300 bg-white px-2 text-xs tabular-nums"
              />
              <input
                type="text"
                required
                value={newChapTitle}
                onChange={(e) => setNewChapTitle(e.target.value)}
                placeholder="عنوان فصل جدید"
                className="h-9 sm:col-span-2 rounded-lg border border-slate-300 bg-white px-3 text-xs"
              />
              <input
                type="text"
                value={newChapTopics}
                onChange={(e) => setNewChapTopics(e.target.value)}
                placeholder="مباحث (با ویرگول جدا کنید)"
                className="h-9 sm:col-span-3 rounded-lg border border-slate-300 bg-white px-3 text-xs"
              />
              <button
                type="submit"
                className="inline-flex h-9 items-center justify-center gap-1 rounded-lg bg-blue-700 px-3 text-xs font-semibold text-white"
              >
                <Plus className="h-3.5 w-3.5" />
                افزودن
              </button>
            </form>

            <div className="space-y-3">
              {([7, 8, 9] as const).map((g) => (
                <div key={g} className="space-y-1.5">
                  <h5 className="text-xs font-bold text-slate-700">پایه {toPersianDigits(g)}</h5>
                  <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                    {chapters
                      .filter((c) => c.grade === g && !c.isArchived)
                      .map((c) => (
                        <div key={c.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                          <div>
                            <span className="font-semibold text-slate-900">{c.title}</span>
                            {c.topics.length > 0 && (
                              <span className="mr-2 text-[11px] text-slate-500">({c.topics.join('، ')})</span>
                            )}
                          </div>
                        </div>
                      ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
