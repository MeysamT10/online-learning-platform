import React, { useState } from 'react';
import { toPersianDigits } from '../utils/persian';

export interface DiagramShape {
  id: string;
  kind: 'triangle' | 'rectangle' | 'circle' | 'line' | 'point' | 'angle' | 'label';
  x1: number;
  y1: number;
  x2?: number;
  y2?: number;
  x3?: number;
  y3?: number;
  r?: number;
  text?: string;
}

export interface DiagramData {
  mode: 'coordinate' | 'geometry' | 'number_line';
  shapes: DiagramShape[];
}

export const GeometryDiagram: React.FC<{ diagramJson?: string; className?: string }> = ({
  diagramJson,
  className = '',
}) => {
  if (!diagramJson) return null;
  let data: DiagramData | null = null;
  try {
    data = JSON.parse(diagramJson) as DiagramData;
  } catch {
    return null;
  }
  if (!data || !Array.isArray(data.shapes) || data.shapes.length === 0) return null;

  return (
    <div dir="ltr" className={`geometry-canvas inline-block rounded-lg border border-slate-200 bg-white p-2 ${className}`}>
      <svg viewBox="0 0 320 220" className="h-44 w-full max-w-[320px]">
        {/* Coordinate grid */}
        {data.mode === 'coordinate' && (
          <g>
            {Array.from({ length: 13 }).map((_, i) => {
              const x = 20 + i * 23.3;
              return <line key={`vx-${i}`} x1={x} y1={10} x2={x} y2={210} stroke="#E2E8F0" strokeWidth="1" />;
            })}
            {Array.from({ length: 9 }).map((_, i) => {
              const y = 10 + i * 25;
              return <line key={`hy-${i}`} x1={20} y1={y} x2={300} y2={y} stroke="#E2E8F0" strokeWidth="1" />;
            })}
            <line x1="20" y1="110" x2="300" y2="110" stroke="#475569" strokeWidth="1.5" />
            <line x1="160" y1="10" x2="160" y2="210" stroke="#475569" strokeWidth="1.5" />
            <text x="292" y="104" fontSize="11" fill="#334155">x</text>
            <text x="166" y="22" fontSize="11" fill="#334155">y</text>
          </g>
        )}

        {/* Number line */}
        {data.mode === 'number_line' && (
          <g>
            <line x1="20" y1="110" x2="300" y2="110" stroke="#1E293B" strokeWidth="2" />
            {[-4, -3, -2, -1, 0, 1, 2, 3, 4].map((num, idx) => {
              const x = 40 + idx * 30;
              return (
                <g key={num}>
                  <line x1={x} y1="104" x2={x} y2="116" stroke="#1E293B" strokeWidth="1.5" />
                  <text x={x} y="134" fontSize="11" textAnchor="middle" fill="#334155">
                    {toPersianDigits(num)}
                  </text>
                </g>
              );
            })}
          </g>
        )}

        {/* Shapes */}
        {data.shapes.map((s) => {
          if (s.kind === 'triangle') {
            return (
              <g key={s.id}>
                <polygon
                  points={`${s.x1},${s.y1} ${s.x2 ?? 220},${s.y2 ?? 170} ${s.x3 ?? 100},${s.y3 ?? 170}`}
                  fill="rgba(29, 78, 216, 0.08)"
                  stroke="#1D4ED8"
                  strokeWidth="2"
                />
                {s.text && (
                  <text x={s.x1} y={s.y1 - 8} fontSize="12" fill="#0F172A" textAnchor="middle">
                    {s.text}
                  </text>
                )}
              </g>
            );
          }
          if (s.kind === 'rectangle') {
            const w = Math.abs((s.x2 ?? 220) - s.x1);
            const h = Math.abs((s.y2 ?? 160) - s.y1);
            return (
              <g key={s.id}>
                <rect
                  x={Math.min(s.x1, s.x2 ?? 220)}
                  y={Math.min(s.y1, s.y2 ?? 160)}
                  width={w}
                  height={h}
                  fill="rgba(2, 132, 199, 0.08)"
                  stroke="#0284C7"
                  strokeWidth="2"
                />
                {s.text && (
                  <text x={s.x1 + w / 2} y={s.y1 - 8} fontSize="12" fill="#0F172A" textAnchor="middle">
                    {s.text}
                  </text>
                )}
              </g>
            );
          }
          if (s.kind === 'circle') {
            return (
              <g key={s.id}>
                <circle
                  cx={s.x1}
                  cy={s.y1}
                  r={s.r ?? 50}
                  fill="rgba(5, 150, 105, 0.08)"
                  stroke="#059669"
                  strokeWidth="2"
                />
                <circle cx={s.x1} cy={s.y1} r="3" fill="#059669" />
                {s.text && (
                  <text x={s.x1} y={s.y1 - (s.r ?? 50) - 6} fontSize="12" fill="#0F172A" textAnchor="middle">
                    {s.text}
                  </text>
                )}
              </g>
            );
          }
          if (s.kind === 'line') {
            return (
              <g key={s.id}>
                <line
                  x1={s.x1}
                  y1={s.y1}
                  x2={s.x2 ?? 240}
                  y2={s.y2 ?? 60}
                  stroke="#1D4ED8"
                  strokeWidth="2.2"
                />
                {s.text && (
                  <text x={(s.x1 + (s.x2 ?? 240)) / 2} y={(s.y1 + (s.y2 ?? 60)) / 2 - 8} fontSize="11" fill="#0F172A">
                    {s.text}
                  </text>
                )}
              </g>
            );
          }
          if (s.kind === 'point') {
            return (
              <g key={s.id}>
                <circle cx={s.x1} cy={s.y1} r="4.5" fill="#DC2626" />
                {s.text && (
                  <text x={s.x1 + 8} y={s.y1 - 6} fontSize="11" fontWeight="600" fill="#0F172A">
                    {s.text}
                  </text>
                )}
              </g>
            );
          }
          if (s.kind === 'label') {
            return (
              <text key={s.id} x={s.x1} y={s.y1} fontSize="12" fontWeight="600" fill="#0F172A">
                {s.text || ''}
              </text>
            );
          }
          return null;
        })}
      </svg>
    </div>
  );
};

export const GeometryDiagramEditor: React.FC<{
  value: string;
  onChange: (nextJson: string) => void;
}> = ({ value, onChange }) => {
  let parsed: DiagramData = { mode: 'geometry', shapes: [] };
  try {
    if (value) parsed = JSON.parse(value) as DiagramData;
  } catch {
    parsed = { mode: 'geometry', shapes: [] };
  }

  const [labelInput, setLabelInput] = useState('');

  const update = (next: DiagramData) => {
    onChange(next.shapes.length === 0 && next.mode === 'geometry' ? '' : JSON.stringify(next));
  };

  const addShape = (kind: DiagramShape['kind']) => {
    const id = `s_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    const defaults: Record<DiagramShape['kind'], DiagramShape> = {
      triangle: { id, kind: 'triangle', x1: 160, y1: 45, x2: 245, y2: 175, x3: 75, y3: 175, text: labelInput || 'ABC' },
      rectangle: { id, kind: 'rectangle', x1: 75, y1: 55, x2: 245, y2: 165, text: labelInput || 'مستطیل' },
      circle: { id, kind: 'circle', x1: 160, y1: 110, r: 58, text: labelInput || 'r = ۵' },
      line: { id, kind: 'line', x1: 60, y1: 170, x2: 260, y2: 50, text: labelInput || 'y = 2x' },
      point: { id, kind: 'point', x1: 185, y1: 85, text: labelInput || 'A(1, 1)' },
      angle: { id, kind: 'line', x1: 90, y1: 160, x2: 230, y2: 160, text: labelInput || '۶۰°' },
      label: { id, kind: 'label', x1: 140, y1: 100, text: labelInput || 'برچسب' },
    };
    update({ ...parsed, shapes: [...parsed.shapes, defaults[kind]] });
    setLabelInput('');
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
        <span className="text-xs font-semibold text-slate-700">رسم شکل هندسی و نمودار</span>
        <div className="flex items-center gap-1 rounded-lg bg-white p-1 border border-slate-200">
          {(['geometry', 'coordinate', 'number_line'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => update({ ...parsed, mode: m })}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                parsed.mode === m ? 'bg-blue-700 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              {m === 'geometry' ? 'صفحه ساده' : m === 'coordinate' ? 'محور مختصات' : 'محور اعداد'}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 pb-3">
        <input
          type="text"
          value={labelInput}
          onChange={(e) => setLabelInput(e.target.value)}
          placeholder="متن برچسب شکل (مثلاً ۱۰ سانتی‌متر یا A)"
          className="h-9 flex-1 min-w-[180px] rounded-lg border border-slate-300 bg-white px-3 text-xs"
        />
        <button type="button" onClick={() => addShape('triangle')} className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs hover:bg-slate-100">مثلث</button>
        <button type="button" onClick={() => addShape('rectangle')} className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs hover:bg-slate-100">مستطیل</button>
        <button type="button" onClick={() => addShape('circle')} className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs hover:bg-slate-100">دایره</button>
        <button type="button" onClick={() => addShape('line')} className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs hover:bg-slate-100">خط / پاره خط</button>
        <button type="button" onClick={() => addShape('point')} className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs hover:bg-slate-100">نقطه</button>
        <button type="button" onClick={() => addShape('label')} className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs hover:bg-slate-100">متن</button>
        {parsed.shapes.length > 0 && (
          <button
            type="button"
            onClick={() => update({ ...parsed, shapes: parsed.shapes.slice(0, -1) })}
            className="h-9 rounded-lg border border-rose-200 bg-rose-50 px-2.5 text-xs text-rose-700 hover:bg-rose-100"
          >
            حذف آخرین
          </button>
        )}
      </div>

      {parsed.shapes.length > 0 || parsed.mode !== 'geometry' ? (
        <div className="flex items-start gap-3">
          <GeometryDiagram diagramJson={JSON.stringify(parsed)} />
          <div className="flex-1 space-y-1.5 text-xs text-slate-600">
            <p className="font-medium text-slate-700">مختصات شکل‌های درج‌شده:</p>
            {parsed.shapes.map((s, idx) => (
              <div key={s.id} className="flex items-center gap-2 rounded bg-white px-2 py-1 border border-slate-200">
                <span className="font-medium">{toPersianDigits(idx + 1)}.</span>
                <input
                  type="text"
                  value={s.text || ''}
                  onChange={(e) => {
                    const nextShapes = parsed.shapes.map((item) =>
                      item.id === s.id ? { ...item, text: e.target.value } : item
                    );
                    update({ ...parsed, shapes: nextShapes });
                  }}
                  className="w-24 rounded border border-slate-200 px-1.5 py-0.5 text-xs"
                  placeholder="برچسب"
                />
                <label className="text-[11px] text-slate-500">X:</label>
                <input
                  type="number"
                  value={s.x1}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    const nextShapes = parsed.shapes.map((item) =>
                      item.id === s.id ? { ...item, x1: val } : item
                    );
                    update({ ...parsed, shapes: nextShapes });
                  }}
                  className="w-14 rounded border border-slate-200 px-1 py-0.5 text-xs tabular-nums"
                />
                <label className="text-[11px] text-slate-500">Y:</label>
                <input
                  type="number"
                  value={s.y1}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    const nextShapes = parsed.shapes.map((item) =>
                      item.id === s.id ? { ...item, y1: val } : item
                    );
                    update({ ...parsed, shapes: nextShapes });
                  }}
                  className="w-14 rounded border border-slate-200 px-1 py-0.5 text-xs tabular-nums"
                />
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className="text-xs text-slate-500">در صورت نیاز به شکل یا نمودار، یکی از دکمه‌های بالا را بزنید.</p>
      )}
    </div>
  );
};
