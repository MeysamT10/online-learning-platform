import React, { useRef, useState } from 'react';
import { MathRenderer } from './MathRenderer';

interface MathEditorProps {
  value: string;
  onChange: (nextValue: string) => void;
  placeholder?: string;
  rows?: number;
  compact?: boolean;
}

export const MathEditor: React.FC<MathEditorProps> = ({
  value,
  onChange,
  placeholder = 'متن یا فرمول را اینجا بنویسید...',
  rows = 3,
  compact = false,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [fractionOpen, setFractionOpen] = useState(false);
  const [numVal, setNumVal] = useState('');
  const [denVal, setDenVal] = useState('');

  const [powerOpen, setPowerOpen] = useState(false);
  const [baseVal, setBaseVal] = useState('');
  const [expVal, setExpVal] = useState('');

  const [rootOpen, setRootOpen] = useState(false);
  const [rootVal, setRootVal] = useState('');

  const insertToken = (token: string) => {
    const el = textareaRef.current;
    if (!el) {
      onChange(`${value}${value ? ' ' : ''}${token}`);
      return;
    }
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    const next = value.slice(0, start) + token + value.slice(end);
    onChange(next);
    requestAnimationFrame(() => {
      el.focus();
      const cursor = start + token.length;
      el.setSelectionRange(cursor, cursor);
    });
  };

  const insertFraction = () => {
    if (!numVal.trim() && !denVal.trim()) return;
    insertToken(`[[math:\\frac{${numVal.trim() || 'a'}}{${denVal.trim() || 'b'}}]]`);
    setNumVal('');
    setDenVal('');
    setFractionOpen(false);
  };

  const insertPower = () => {
    if (!baseVal.trim() && !expVal.trim()) return;
    insertToken(`[[math:{${baseVal.trim() || 'x'}}^{${expVal.trim() || '2'}}]]`);
    setBaseVal('');
    setExpVal('');
    setPowerOpen(false);
  };

  const insertRoot = () => {
    if (!rootVal.trim()) return;
    insertToken(`[[math:\\sqrt{${rootVal.trim()}}]]`);
    setRootVal('');
    setRootOpen(false);
  };

  const quickButtons = [
    { label: '×', insert: ' × ', title: 'ضرب' },
    { label: '÷', insert: ' ÷ ', title: 'تقسیم' },
    { label: '=', insert: ' = ', title: 'مساوی' },
    { label: '≠', insert: '[[math:\\neq]]', title: 'نامساوی' },
    { label: '≤', insert: '[[math:\\le]]', title: 'کوچک‌تر یا مساوی' },
    { label: '≥', insert: '[[math:\\ge]]', title: 'بزرگ‌تر یا مساوی' },
    { label: '( )', insert: '()', title: 'پرانتز' },
    { label: '|x|', insert: '[[math:|x|]]', title: 'قدرمطلق' },
    { label: 'xₙ', insert: '[[math:a_{n}]]', title: 'زیرنویس' },
    { label: 'π', insert: '[[math:\\pi]]', title: 'عدد پی' },
    { label: '°', insert: '[[math:^{\\circ}]]', title: 'درجه' },
    { label: '∠', insert: '[[math:\\angle]]', title: 'زاویه' },
    { label: '△', insert: '[[math:\\triangle]]', title: 'مثلث' },
  ];

  return (
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      {/* Visual Math Toolbar */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 bg-slate-50 p-2">
        <button
          type="button"
          onClick={() => {
            setFractionOpen((v) => !v);
            setPowerOpen(false);
            setRootOpen(false);
          }}
          className="min-h-[38px] rounded-lg border border-blue-200 bg-blue-50 px-3 text-xs font-semibold text-blue-800 hover:bg-blue-100"
        >
          درج کسر (a/b)
        </button>

        <button
          type="button"
          onClick={() => {
            setPowerOpen((v) => !v);
            setFractionOpen(false);
            setRootOpen(false);
          }}
          className="min-h-[38px] rounded-lg border border-blue-200 bg-blue-50 px-3 text-xs font-semibold text-blue-800 hover:bg-blue-100"
        >
          توان (x²)
        </button>

        <button
          type="button"
          onClick={() => {
            setRootOpen((v) => !v);
            setFractionOpen(false);
            setPowerOpen(false);
          }}
          className="min-h-[38px] rounded-lg border border-blue-200 bg-blue-50 px-3 text-xs font-semibold text-blue-800 hover:bg-blue-100"
        >
          رادیکال (√)
        </button>

        <div className="h-5 w-px bg-slate-300 mx-1 hidden sm:block" />

        {quickButtons.slice(0, compact ? 8 : quickButtons.length).map((btn) => (
          <button
            key={btn.label}
            type="button"
            title={btn.title}
            onClick={() => insertToken(btn.insert)}
            className="min-h-[38px] min-w-[38px] rounded-lg border border-slate-200 bg-white px-2 text-sm font-medium text-slate-800 hover:bg-slate-100 active:scale-95 transition"
          >
            {btn.label}
          </button>
        ))}
      </div>

      {/* Visual Fraction Builder */}
      {fractionOpen && (
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-blue-50/50 p-2.5 text-xs">
          <span className="font-semibold text-slate-700">ساخت کسر:</span>
          <input
            type="text"
            dir="ltr"
            value={numVal}
            onChange={(e) => setNumVal(e.target.value)}
            placeholder="صورت (مثلاً 3x)"
            className="h-9 w-28 rounded-lg border border-slate-300 bg-white px-2 text-center"
          />
          <span className="font-bold text-slate-500">/</span>
          <input
            type="text"
            dir="ltr"
            value={denVal}
            onChange={(e) => setDenVal(e.target.value)}
            placeholder="مخرج (مثلاً 4)"
            className="h-9 w-28 rounded-lg border border-slate-300 bg-white px-2 text-center"
          />
          <button
            type="button"
            onClick={insertFraction}
            className="h-9 rounded-lg bg-blue-700 px-3 font-medium text-white hover:bg-blue-800"
          >
            افزودن به متن
          </button>
        </div>
      )}

      {/* Visual Power Builder */}
      {powerOpen && (
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-blue-50/50 p-2.5 text-xs">
          <span className="font-semibold text-slate-700">ساخت توان:</span>
          <input
            type="text"
            dir="ltr"
            value={baseVal}
            onChange={(e) => setBaseVal(e.target.value)}
            placeholder="پایه (مثلاً x)"
            className="h-9 w-24 rounded-lg border border-slate-300 bg-white px-2 text-center"
          />
          <span className="font-bold text-slate-500">به توان</span>
          <input
            type="text"
            dir="ltr"
            value={expVal}
            onChange={(e) => setExpVal(e.target.value)}
            placeholder="نما (مثلاً 2)"
            className="h-9 w-24 rounded-lg border border-slate-300 bg-white px-2 text-center"
          />
          <button
            type="button"
            onClick={insertPower}
            className="h-9 rounded-lg bg-blue-700 px-3 font-medium text-white hover:bg-blue-800"
          >
            افزودن به متن
          </button>
        </div>
      )}

      {/* Visual Root Builder */}
      {rootOpen && (
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-blue-50/50 p-2.5 text-xs">
          <span className="font-semibold text-slate-700">ساخت رادیکال:</span>
          <input
            type="text"
            dir="ltr"
            value={rootVal}
            onChange={(e) => setRootVal(e.target.value)}
            placeholder="عبارت زیر رادیکال (مثلاً 25)"
            className="h-9 w-44 rounded-lg border border-slate-300 bg-white px-2 text-center"
          />
          <button
            type="button"
            onClick={insertRoot}
            className="h-9 rounded-lg bg-blue-700 px-3 font-medium text-white hover:bg-blue-800"
          >
            افزودن به متن
          </button>
        </div>
      )}

      <textarea
        ref={textareaRef}
        rows={rows}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full resize-y p-3 text-sm text-slate-900 focus:outline-none"
      />

      {value.includes('[[math:') && (
        <div className="border-t border-slate-100 bg-slate-50/70 px-3 py-2 text-sm">
          <span className="ml-2 text-xs text-slate-500">پیش‌نمایش فرمول:</span>
          <MathRenderer content={value} />
        </div>
      )}
    </div>
  );
};
