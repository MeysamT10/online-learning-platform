import { CheckCircle2, Send, Sparkles, Wand2 } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { MathRenderer } from '../../components/MathRenderer';
import { ProtectedImage } from '../../components/ProtectedImage';
import { apiFetch } from '../../utils/api';
import { EXAM_STATUS_LABELS, QUESTION_TYPE_LABELS, toPersianDigits } from '../../utils/persian';
import { ExamItem } from './ExamsTab';

interface SubmissionItem {
  examQuestionId: number;
  questionId: number;
  type: string;
  promptHtml: string;
  points: number;
  options?: Array<{ label: string; isCorrect?: boolean }>;
  correctAnswer?: string;
  gradingRubric: string;
  solutionExplanation: string;
  studentAnswerText: string;
  studentAnswerJson: Record<string, unknown>;
  files: Array<{ id: number; fileName: string; url: string }>;
  maxPoints: number;
  awardedPoints: number | null;
  isAutoGraded: boolean;
  aiSuggestedPoints: number | null;
  aiFeedback: string;
  teacherComment: string;
  isConfirmed: boolean;
}

interface StudentSubmission {
  sessionId: number;
  studentId: number;
  fullName: string;
  username: string;
  versionCode: string;
  status: string;
  leaveCount: number;
  totalAwarded: number;
  allConfirmed: boolean;
  items: SubmissionItem[];
}

export const GradingTab: React.FC<{ initialExamId?: number | null }> = ({ initialExamId = null }) => {
  const [exams, setExams] = useState<ExamItem[]>([]);
  const [selectedExamId, setSelectedExamId] = useState<number>(initialExamId || 0);
  const [activeExam, setActiveExam] = useState<ExamItem | null>(null);
  const [submissions, setSubmissions] = useState<StudentSubmission[]>([]);
  const [activeSubIdx, setActiveSubIdx] = useState(0);

  const [scoreEdits, setScoreEdits] = useState<Record<string, string>>({});
  const [commentEdits, setCommentEdits] = useState<Record<string, string>>({});
  const [aiBusyKey, setAiBusyKey] = useState<string>('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    apiFetch<{ exams: ExamItem[] }>('/api/teacher/exams').then((res) => {
      const list = res.exams.filter((e) => e.status !== 'draft');
      setExams(list);
      if (initialExamId) setSelectedExamId(initialExamId);
      else if (list.length > 0 && !selectedExamId) setSelectedExamId(list[0].id);
    });
  }, [initialExamId, selectedExamId]);

  const loadSubmissions = useCallback(async () => {
    if (!selectedExamId) return;
    setError('');
    try {
      const res = await apiFetch<{ exam: ExamItem; submissions: StudentSubmission[] }>(
        `/api/teacher/exams/${selectedExamId}/submissions`
      );
      setActiveExam(res.exam);
      setSubmissions(res.submissions);
      setActiveSubIdx(0);

      const sMap: Record<string, string> = {};
      const cMap: Record<string, string> = {};
      for (const sub of res.submissions) {
        for (const item of sub.items) {
          const k = `${sub.sessionId}:${item.examQuestionId}`;
          sMap[k] = item.awardedPoints !== null ? String(item.awardedPoints) : '';
          cMap[k] = item.teacherComment || '';
        }
      }
      setScoreEdits(sMap);
      setCommentEdits(cMap);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در بارگذاری برگه‌ها');
    }
  }, [selectedExamId]);

  useEffect(() => {
    loadSubmissions();
  }, [loadSubmissions]);

  const runAutoGrade = async (sessionId: number) => {
    await apiFetch(`/api/teacher/sessions/${sessionId}/auto-grade`, { method: 'POST' });
    setNotice('سؤالات خودکار تصحیح و ثبت شدند.');
    await loadSubmissions();
  };

  const askAiSuggestion = async (sessionId: number, examQuestionId: number) => {
    const k = `${sessionId}:${examQuestionId}`;
    setAiBusyKey(k);
    setError('');
    try {
      const res = await apiFetch<{ suggestedPoints: number; feedback: string }>(
        `/api/teacher/sessions/${sessionId}/ai-suggest-grade`,
        {
          method: 'POST',
          body: JSON.stringify({ examQuestionId }),
        }
      );
      setScoreEdits((prev) => ({ ...prev, [k]: String(res.suggestedPoints) }));
      setCommentEdits((prev) => ({ ...prev, [k]: res.feedback }));
      setNotice('پیشنهاد هوش مصنوعی آماده شد. برای ثبت نهایی، دکمه «تأیید و ثبت نمره» را بزنید.');
      await loadSubmissions();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دریافت پیشنهاد هوش مصنوعی');
    } finally {
      setAiBusyKey('');
    }
  };

  const confirmGradeItem = async (sessionId: number, examQuestionId: number) => {
    const k = `${sessionId}:${examQuestionId}`;
    const pts = Number(scoreEdits[k]);
    if (Number.isNaN(pts)) {
      setError('لطفاً نمره عددی معتبر وارد کنید.');
      return;
    }
    try {
      await apiFetch(`/api/teacher/sessions/${sessionId}/grade-item`, {
        method: 'POST',
        body: JSON.stringify({
          examQuestionId,
          awardedPoints: pts,
          teacherComment: commentEdits[k] || '',
        }),
      });
      setNotice('نمره سؤال با تأیید معلم ثبت شد.');
      await loadSubmissions();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ثبت نمره');
    }
  };

  const publishResults = async () => {
    if (!selectedExamId) return;
    setError('');
    try {
      await apiFetch(`/api/teacher/exams/${selectedExamId}/publish-results`, { method: 'POST' });
      setNotice('نتایج آزمون منتشر شد و اعلان به دانش‌آموزان ارسال گردید.');
      await loadSubmissions();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در انتشار نتایج');
    }
  };

  const currentSub = submissions[activeSubIdx];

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

      <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex flex-wrap items-center gap-3">
            <label className="text-xs font-bold text-slate-700">انتخاب آزمون:</label>
            <select
              value={selectedExamId}
              onChange={(e) => setSelectedExamId(Number(e.target.value))}
              className="h-10 min-w-[240px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold"
            >
              {exams.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  {ex.title} ({EXAM_STATUS_LABELS[ex.status] || ex.status})
                </option>
              ))}
            </select>
          </div>

          {activeExam && (
            <button
              type="button"
              onClick={publishResults}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-emerald-700 px-4 text-xs font-semibold text-white hover:bg-emerald-800"
            >
              <Send className="h-4 w-4" />
              انتشار نهایی نتایج و کارنامه
            </button>
          )}
        </div>

        {submissions.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-500">
            هنوز برگه‌ای برای این آزمون ثبت نشده است.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-4 gap-5">
            {/* Student List */}
            <div className="space-y-2 border-l border-slate-100 pl-0 lg:pl-4">
              <p className="text-xs font-bold text-slate-600 mb-2">
                برگه‌های دانش‌آموزان ({toPersianDigits(submissions.length)})
              </p>
              {submissions.map((sub, idx) => (
                <button
                  key={sub.sessionId}
                  type="button"
                  onClick={() => setActiveSubIdx(idx)}
                  className={`w-full rounded-xl border p-3 text-right transition ${
                    idx === activeSubIdx
                      ? 'border-blue-600 bg-blue-50/70'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs font-bold text-slate-900">
                    <span>{sub.fullName}</span>
                    <span className="tabular-nums text-blue-800">{toPersianDigits(sub.totalAwarded)}</span>
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
                    <span>نسخه {sub.versionCode}</span>
                    <span>{sub.allConfirmed ? 'تایید کامل' : 'در انتظار تایید'}</span>
                  </div>
                </button>
              ))}
            </div>

            {/* Active Paper Grading */}
            {currentSub && (
              <div className="lg:col-span-3 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <div className="text-xs">
                    <strong className="text-sm text-slate-900">{currentSub.fullName}</strong>
                    <span className="mx-2 text-slate-400">·</span>
                    <span className="tabular-nums">جمع نمره فعلی: {toPersianDigits(currentSub.totalAwarded)} از {toPersianDigits(activeExam?.total_points)}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => runAutoGrade(currentSub.sessionId)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-blue-200 bg-white px-3 text-xs font-semibold text-blue-800 hover:bg-blue-50"
                  >
                    <Wand2 className="h-3.5 w-3.5" />
                    تصحیح خودکار سؤالات عینی
                  </button>
                </div>

                <div className="space-y-4">
                  {currentSub.items.map((item, qIdx) => {
                    const k = `${currentSub.sessionId}:${item.examQuestionId}`;
                    const ansJson = item.studentAnswerJson || {};
                    return (
                      <div key={item.examQuestionId} className="rounded-xl border border-slate-200 p-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-bold text-slate-800">
                            سؤال {toPersianDigits(qIdx + 1)} ({QUESTION_TYPE_LABELS[item.type]}) · بارم: {toPersianDigits(item.maxPoints)}
                          </span>
                          <span className={`text-xs font-semibold ${item.isConfirmed ? 'text-emerald-700' : 'text-amber-700'}`}>
                            {item.isConfirmed ? 'تأیید شده' : 'نیازمند تأیید معلم'}
                          </span>
                        </div>

                        <div className="text-sm text-slate-900">
                          <MathRenderer content={item.promptHtml} />
                        </div>

                        {/* Student's answer display */}
                        <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 text-xs space-y-2">
                          <strong className="block text-slate-700">پاسخ دانش‌آموز:</strong>
                          {item.type === 'mcq' && item.options && (
                            <div>
                              {typeof ansJson.selectedIndex === 'number' && item.options[ansJson.selectedIndex] ? (
                                <MathRenderer content={item.options[ansJson.selectedIndex].label} />
                              ) : (
                                <span className="text-slate-400">پاسخی انتخاب نشده است</span>
                              )}
                            </div>
                          )}
                          {item.type === 'true_false' && (
                            <div>
                              {ansJson.selectedBoolean === 'true'
                                ? 'درست'
                                : ansJson.selectedBoolean === 'false'
                                ? 'نادرست'
                                : 'بدون پاسخ'}
                            </div>
                          )}
                          {item.studentAnswerText && (
                            <div className="text-slate-900">
                              <MathRenderer content={item.studentAnswerText} />
                            </div>
                          )}
                          {item.files.length > 0 && (
                            <div className="flex flex-wrap gap-3 pt-1">
                              {item.files.map((f) => (
                                <ProtectedImage
                                  key={f.id}
                                  src={f.url}
                                  alt={f.fileName}
                                  className="max-h-56 rounded-lg border border-slate-300"
                                />
                              ))}
                            </div>
                          )}
                        </div>

                        {/* AI Suggestion box if present */}
                        {item.aiSuggestedPoints !== null && (
                          <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-xs space-y-1">
                            <strong className="text-amber-900">
                              پیشنهاد هوش مصنوعی: {toPersianDigits(item.aiSuggestedPoints)} از {toPersianDigits(item.maxPoints)} (تا تأیید شما نهایی نمی‌شود)
                            </strong>
                            <p className="whitespace-pre-wrap text-slate-700">{item.aiFeedback}</p>
                          </div>
                        )}

                        {/* Grading Controls */}
                        <div className="flex flex-wrap items-end gap-3 pt-1">
                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                              نمره (با گام ۰/۲۵)
                            </label>
                            <input
                              type="number"
                              step="0.25"
                              min="0"
                              max={item.maxPoints}
                              value={scoreEdits[k] ?? ''}
                              onChange={(e) => setScoreEdits((p) => ({ ...p, [k]: e.target.value }))}
                              className="h-9 w-24 rounded-lg border border-slate-300 px-2 text-center text-xs tabular-nums"
                            />
                          </div>

                          <div className="flex-1 min-w-[200px]">
                            <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                              توضیح معلم برای دانش‌آموز
                            </label>
                            <input
                              type="text"
                              value={commentEdits[k] ?? ''}
                              onChange={(e) => setCommentEdits((p) => ({ ...p, [k]: e.target.value }))}
                              placeholder="توضیح یا دلیل کسر نمره..."
                              className="h-9 w-full rounded-lg border border-slate-300 px-3 text-xs"
                            />
                          </div>

                          {(item.type === 'descriptive' || item.type === 'calculation' || item.type === 'diagram') && (
                            <button
                              type="button"
                              disabled={aiBusyKey === k}
                              onClick={() => askAiSuggestion(currentSub.sessionId, item.examQuestionId)}
                              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                            >
                              <Sparkles className="h-3.5 w-3.5" />
                              {aiBusyKey === k ? 'در حال بررسی...' : 'پیشنهاد هوش مصنوعی'}
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => confirmGradeItem(currentSub.sessionId, item.examQuestionId)}
                            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-700 px-4 text-xs font-semibold text-white hover:bg-blue-800"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            تأیید و ثبت نمره
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
