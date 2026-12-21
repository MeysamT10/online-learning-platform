import React from 'react';
import { GeometryDiagram } from './GeometryDiagram';
import { MathRenderer } from './MathRenderer';
import { QuestionFigureItem, QuestionFigures } from './QuestionFigures';
import { QUESTION_TYPE_LABELS, toPersianDigits } from '../utils/persian';

export interface PrintableExamItem {
  order: number;
  questionId: number;
  points: number;
  type: string;
  difficulty: string;
  chapter: string;
  promptHtml: string;
  imageUrl?: string;
  images?: QuestionFigureItem[];
  diagramJson?: string;
  options?: Array<{ label: string; isCorrect?: boolean }>;
  solutionExplanation?: string;
  correctAnswerText?: string;
  gradingRubric?: string;
}

interface ExamPrintSheetProps {
  title: string;
  schoolName: string;
  teacherName: string;
  lesson: string;
  grade: number;
  durationMinutes: number;
  totalPoints: number;
  examDateText: string;
  instructions: string;
  items: PrintableExamItem[];
  showAnswerKey: boolean;
  showAnswerSpace: boolean;
  fontSizePx: number;
  spacingPx: number;
}

export const ExamPrintSheet: React.FC<ExamPrintSheetProps> = ({
  title,
  schoolName,
  teacherName,
  lesson,
  grade,
  durationMinutes,
  totalPoints,
  examDateText,
  instructions,
  items,
  showAnswerKey,
  showAnswerSpace,
  fontSizePx,
  spacingPx,
}) => {
  return (
    <div
      dir="rtl"
      className="exam-print-sheet mx-auto w-full max-w-[210mm] rounded-xl border border-slate-300 bg-white p-6 sm:p-8 text-black shadow-md"
      style={{
        backgroundColor: '#ffffff',
        color: '#000000',
        fontSize: `${fontSizePx}px`,
        colorScheme: 'light',
      }}
    >
      {/* Official Exam Header */}
      <div className="border-2 border-black rounded-lg p-3 mb-5">
        <div className="text-center text-xs font-bold mb-2">باسمه تعالی</div>
        <div className="grid grid-cols-3 items-center gap-2 text-xs">
          <div className="space-y-1 text-right">
            <div><span className="font-bold">مدرسه:</span> {schoolName || '....................'}</div>
            <div><span className="font-bold">نام دبیر:</span> {teacherName || '....................'}</div>
            <div><span className="font-bold">پایه:</span> {toPersianDigits(grade)}</div>
          </div>
          <div className="text-center space-y-1">
            <div className="text-sm font-extrabold">{title || 'آزمون ریاضی'}</div>
            <div className="text-xs font-semibold">درس: {lesson || 'ریاضی'}</div>
            {showAnswerKey && (
              <div className="inline-block border border-black px-2 py-0.5 text-[11px] font-bold">
                کلید و پاسخنامه معلم
              </div>
            )}
          </div>
          <div className="space-y-1 text-left">
            <div><span className="font-bold">تاریخ:</span> {examDateText || '..../..../....'}</div>
            <div><span className="font-bold">مدت:</span> {toPersianDigits(durationMinutes)} دقیقه</div>
            <div><span className="font-bold">بارم کل:</span> {toPersianDigits(totalPoints)} نمره</div>
          </div>
        </div>

        <div className="mt-3 pt-2 border-t border-black grid grid-cols-2 gap-4 text-xs">
          <div><span className="font-bold">نام و نام خانوادگی دانش‌آموز:</span> ..........................................</div>
          <div className="text-left"><span className="font-bold">کلاس:</span> ................ <span className="mr-3 font-bold">شماره:</span> ........</div>
        </div>

        {instructions && (
          <div className="mt-2 pt-2 border-t border-dashed border-black text-[11px] leading-5">
            <span className="font-bold">تذکر:</span> {instructions}
          </div>
        )}
      </div>

      {/* Questions List */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: `${spacingPx}px` }}>
        {items.map((item) => (
          <div
            key={`${item.questionId}-${item.order}`}
            className="print-break-inside-avoid break-inside-avoid border-b border-dashed border-slate-400 pb-3"
            style={{ breakInside: 'avoid', pageBreakInside: 'avoid' }}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex-1 leading-7">
                <span className="font-extrabold ml-1.5">{toPersianDigits(item.order)})</span>
                <QuestionFigures
                  images={item.images}
                  fallbackImageUrl={item.imageUrl}
                  placement="before"
                  printMode
                  maxHeightClass="max-h-48"
                />
                <MathRenderer content={item.promptHtml} />
                <QuestionFigures
                  images={item.images}
                  fallbackImageUrl={item.imageUrl}
                  placement="after"
                  printMode
                  maxHeightClass="max-h-48"
                />
              </div>
              <div className="shrink-0 border border-black rounded px-2 py-0.5 text-[11px] font-bold tabular-nums text-center min-w-[68px]">
                {toPersianDigits(item.points)} نمره
              </div>
            </div>

            {item.diagramJson && (
              <div className="my-2 text-center">
                <GeometryDiagram diagramJson={item.diagramJson} />
              </div>
            )}

            {item.type === 'mcq' && item.options && item.options.length > 0 && (
              <div className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1.5 pr-5 text-[0.95em]">
                {item.options.map((opt, idx) => (
                  <div
                    key={idx}
                    className={showAnswerKey && opt.isCorrect ? 'font-bold underline' : ''}
                  >
                    <span>{toPersianDigits(idx + 1)}) </span>
                    <MathRenderer content={opt.label} />
                    {showAnswerKey && opt.isCorrect && <span className="mr-1 text-xs">(صحیح)</span>}
                  </div>
                ))}
              </div>
            )}

            {item.type === 'true_false' && (
              <div className="mt-2 pr-5 text-xs">
                <span>درست ☐</span>
                <span className="mr-6">نادرست ☐</span>
              </div>
            )}

            {showAnswerSpace &&
              !showAnswerKey &&
              (item.type === 'descriptive' || item.type === 'calculation' || item.type === 'diagram') && (
                <div className="mt-3 space-y-4 pr-2">
                  <div className="border-b border-dotted border-slate-400 h-4" />
                  <div className="border-b border-dotted border-slate-400 h-4" />
                  <div className="border-b border-dotted border-slate-400 h-4" />
                </div>
              )}

            {showAnswerKey && (item.solutionExplanation || item.correctAnswerText || item.gradingRubric) && (
              <div className="mt-2 rounded border border-black bg-slate-50 p-2 text-[0.9em] leading-6">
                <div className="font-bold text-xs mb-0.5">
                  پاسخ کلیدی ({QUESTION_TYPE_LABELS[item.type] || item.type}):
                </div>
                {item.correctAnswerText && (
                  <div><MathRenderer content={item.correctAnswerText} /></div>
                )}
                {item.solutionExplanation && (
                  <div className="mt-1"><span className="font-semibold">راهنمای حل:</span> <MathRenderer content={item.solutionExplanation} /></div>
                )}
                {item.gradingRubric && (
                  <div className="mt-1 pt-1 border-t border-dashed border-slate-400">
                    <span className="font-semibold">معیار بارم‌بندی:</span> <MathRenderer content={item.gradingRubric} />
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="mt-6 text-center text-xs font-bold">
        موفق و پیروز باشید
      </div>
    </div>
  );
};
