import { ArrowRight, CheckCircle2, XCircle } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { GeometryDiagram } from '../components/GeometryDiagram';
import { MathRenderer } from '../components/MathRenderer';
import { ProtectedImage } from '../components/ProtectedImage';
import { QuestionFigureItem, QuestionFigures } from '../components/QuestionFigures';
import { apiFetch } from '../utils/api';
import { formatJalaliDateTime, QUESTION_TYPE_LABELS, toPersianDigits } from '../utils/persian';

interface ResultItem {
  examQuestionId: number;
  type: string;
  promptHtml: string;
  imageUrl: string;
  images?: QuestionFigureItem[];
  diagramJson: string;
  options?: Array<{ index: number; label: string; isCorrect?: boolean }>;
  correctAnswer?: string;
  correctPairs?: Array<{ left: string; right: string }>;
  solutionExplanation: string;
  studentAnswerText: string;
  studentAnswerJson: Record<string, unknown>;
  files: Array<{ id: number; fileName: string; url: string }>;
  maxPoints: number;
  awardedPoints: number;
  teacherComment: string;
}

interface ResultPayload {
  examTitle: string;
  grade: number;
  totalPoints: number;
  awardedPoints: number;
  submittedAt: string;
  items: ResultItem[];
}

export const StudentResultView: React.FC<{ sessionId: number; onBack: () => void }> = ({
  sessionId,
  onBack,
}) => {
  const [data, setData] = useState<ResultPayload | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch<ResultPayload>(`/api/student/sessions/${sessionId}/result`)
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : 'خطا در دریافت کارنامه'));
  }, [sessionId]);

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-6">
      <div className="mx-auto max-w-3xl space-y-5">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-800 hover:bg-slate-50"
        >
          <ArrowRight className="h-4 w-4" />
          بازگشت به فهرست آزمون‌ها
        </button>

        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
            {error}
          </div>
        )}

        {data && (
          <>
            <div className="rounded-2xl border border-slate-200 bg-white p-5">
              <h1 className="text-lg font-bold text-slate-900">{data.examTitle}</h1>
              <div className="mt-2 flex flex-wrap items-center gap-4 text-sm">
                <span className="font-bold text-blue-800 tabular-nums">
                  نمره نهایی: {toPersianDigits(data.awardedPoints)} از {toPersianDigits(data.totalPoints)}
                </span>
                <span className="text-xs text-slate-500 tabular-nums">
                  زمان تحویل: {formatJalaliDateTime(data.submittedAt)}
                </span>
              </div>
            </div>

            <div className="space-y-4">
              {data.items.map((item, idx) => {
                const isFull = item.awardedPoints >= item.maxPoints;
                return (
                  <div key={item.examQuestionId} className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-700">
                        سؤال {toPersianDigits(idx + 1)} · {QUESTION_TYPE_LABELS[item.type]}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 text-xs font-bold tabular-nums ${
                          isFull ? 'text-emerald-700' : 'text-amber-800'
                        }`}
                      >
                        {isFull ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
                        {toPersianDigits(item.awardedPoints)} از {toPersianDigits(item.maxPoints)} نمره
                      </span>
                    </div>

                    <QuestionFigures
                      images={item.images}
                      fallbackImageUrl={item.imageUrl}
                      placement="before"
                      zoomable
                      maxHeightClass="max-h-56"
                    />
                    <div className="text-sm text-slate-900">
                      <MathRenderer content={item.promptHtml} />
                    </div>
                    <QuestionFigures
                      images={item.images}
                      fallbackImageUrl={item.imageUrl}
                      placement="after"
                      zoomable
                      maxHeightClass="max-h-56"
                    />
                    <GeometryDiagram diagramJson={item.diagramJson} />

                    <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs space-y-2">
                      <strong className="block text-slate-700">پاسخ شما:</strong>
                      {item.type === 'mcq' && item.options && (
                        <div>
                          {typeof item.studentAnswerJson.selectedIndex === 'number' &&
                          item.options[item.studentAnswerJson.selectedIndex] ? (
                            <MathRenderer content={item.options[item.studentAnswerJson.selectedIndex].label} />
                          ) : (
                            'پاسخ داده نشده'
                          )}
                        </div>
                      )}
                      {item.type === 'true_false' && (
                        <div>
                          {item.studentAnswerJson.selectedBoolean === 'true'
                            ? 'درست'
                            : item.studentAnswerJson.selectedBoolean === 'false'
                            ? 'نادرست'
                            : 'پاسخ داده نشده'}
                        </div>
                      )}
                      {item.studentAnswerText && <MathRenderer content={item.studentAnswerText} />}
                      {item.files.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {item.files.map((f) => (
                            <ProtectedImage key={f.id} src={f.url} alt={f.fileName} className="max-h-44 rounded-lg border" />
                          ))}
                        </div>
                      )}
                    </div>

                    {item.type === 'mcq' && item.options && (
                      <div className="text-xs text-emerald-800 font-semibold">
                        گزینه صحیح:{' '}
                        <MathRenderer content={item.options.find((o) => o.isCorrect)?.label || '—'} />
                      </div>
                    )}

                    {item.correctAnswer && (
                      <div className="text-xs text-emerald-800 font-semibold">
                        پاسخ صحیح: {toPersianDigits(item.correctAnswer)}
                      </div>
                    )}

                    {item.teacherComment && (
                      <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3 text-xs text-blue-950">
                        <strong>نظر معلم:</strong> {item.teacherComment}
                      </div>
                    )}

                    {item.solutionExplanation && (
                      <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3 text-xs text-slate-800">
                        <strong className="block mb-1 text-emerald-900">توضیح و راه‌حل:</strong>
                        <MathRenderer content={item.solutionExplanation} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
