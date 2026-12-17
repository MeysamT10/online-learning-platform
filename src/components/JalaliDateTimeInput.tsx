import * as jalaali from 'jalaali-js';
import React from 'react';
import {
  isoToJalaliParts,
  JALALI_MONTHS,
  jalaliPartsToUtcIso,
  toPersianDigits,
} from '../utils/persian';

interface JalaliDateTimeInputProps {
  label: string;
  valueIso: string;
  onChangeIso: (nextIso: string) => void;
}

export const JalaliDateTimeInput: React.FC<JalaliDateTimeInputProps> = ({
  label,
  valueIso,
  onChangeIso,
}) => {
  const parts = isoToJalaliParts(valueIso || new Date().toISOString());
  const maxDay = jalaali.jalaaliMonthLength(parts.jy, parts.jm);

  const update = (next: Partial<typeof parts>) => {
    const jy = next.jy ?? parts.jy;
    const jm = next.jm ?? parts.jm;
    const limit = jalaali.jalaaliMonthLength(jy, jm);
    const jd = Math.min(next.jd ?? parts.jd, limit);
    const hh = next.hh ?? parts.hh;
    const mm = next.mm ?? parts.mm;
    onChangeIso(jalaliPartsToUtcIso(jy, jm, jd, hh, mm));
  };

  return (
    <div className="space-y-1.5">
      <label className="block text-xs font-medium text-slate-700">{label}</label>
      <div className="flex flex-wrap items-center gap-1.5">
        <select
          value={parts.jd}
          onChange={(e) => update({ jd: Number(e.target.value) })}
          className="h-10 rounded-lg border border-slate-300 bg-white px-2 text-xs tabular-nums"
          aria-label="روز"
        >
          {Array.from({ length: maxDay }).map((_, i) => (
            <option key={i + 1} value={i + 1}>
              {toPersianDigits(i + 1)}
            </option>
          ))}
        </select>

        <select
          value={parts.jm}
          onChange={(e) => update({ jm: Number(e.target.value) })}
          className="h-10 rounded-lg border border-slate-300 bg-white px-2 text-xs"
          aria-label="ماه"
        >
          {JALALI_MONTHS.map((m, idx) => (
            <option key={m} value={idx + 1}>
              {m}
            </option>
          ))}
        </select>

        <select
          value={parts.jy}
          onChange={(e) => update({ jy: Number(e.target.value) })}
          className="h-10 rounded-lg border border-slate-300 bg-white px-2 text-xs tabular-nums"
          aria-label="سال"
        >
          {[1404, 1405, 1406, 1407].map((y) => (
            <option key={y} value={y}>
              {toPersianDigits(y)}
            </option>
          ))}
        </select>

        <span className="text-xs text-slate-400 px-1">ساعت</span>

        <select
          value={parts.mm}
          onChange={(e) => update({ mm: Number(e.target.value) })}
          className="h-10 rounded-lg border border-slate-300 bg-white px-2 text-xs tabular-nums"
          aria-label="دقیقه"
        >
          {[0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 59].map((m) => (
            <option key={m} value={m}>
              {toPersianDigits(String(m).padStart(2, '0'))}
            </option>
          ))}
        </select>

        <span className="text-xs font-bold text-slate-500">:</span>

        <select
          value={parts.hh}
          onChange={(e) => update({ hh: Number(e.target.value) })}
          className="h-10 rounded-lg border border-slate-300 bg-white px-2 text-xs tabular-nums"
          aria-label="ساعت"
        >
          {Array.from({ length: 24 }).map((_, h) => (
            <option key={h} value={h}>
              {toPersianDigits(String(h).padStart(2, '0'))}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
};
