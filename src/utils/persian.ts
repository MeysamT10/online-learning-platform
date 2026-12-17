import * as jalaali from 'jalaali-js';

const PERSIAN_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];

export function toPersianDigits(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  return String(value).replace(/\d/g, (d) => PERSIAN_DIGITS[Number(d)]);
}

export function toLatinDigits(value: string): string {
  return value
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

export const JALALI_MONTHS = [
  'فروردین',
  'اردیبهشت',
  'خرداد',
  'تیر',
  'مرداد',
  'شهریور',
  'مهر',
  'آبان',
  'آذر',
  'دی',
  'بهمن',
  'اسفند',
];

function getTehranComponents(date: Date): {
  gy: number;
  gm: number;
  gd: number;
  hh: number;
  mm: number;
  ss: number;
} {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }

  return {
    gy: Number(map.year),
    gm: Number(map.month),
    gd: Number(map.day),
    hh: Number(map.hour === '24' ? '0' : map.hour),
    mm: Number(map.minute),
    ss: Number(map.second),
  };
}

export function parseUtcDate(iso: string | Date | null | undefined): Date {
  if (!iso) return new Date(Number.NaN);
  if (iso instanceof Date) return iso;
  let s = String(iso).trim();
  if (!s) return new Date(Number.NaN);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(s)) {
    s = s.replace(' ', 'T') + 'Z';
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(s)) {
    s = s + 'Z';
  }
  return new Date(s);
}

export function formatJalaliDateTime(iso: string | Date | null | undefined): string {
  if (!iso) return '—';
  const date = parseUtcDate(iso);
  if (Number.isNaN(date.getTime())) return '—';

  const t = getTehranComponents(date);
  const j = jalaali.toJalaali(t.gy, t.gm, t.gd);
  const pad = (n: number) => String(n).padStart(2, '0');
  return toPersianDigits(`${j.jy}/${pad(j.jm)}/${pad(j.jd)} — ${pad(t.hh)}:${pad(t.mm)}`);
}

export function formatJalaliDate(iso: string | Date | null | undefined): string {
  if (!iso) return '—';
  const date = parseUtcDate(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const t = getTehranComponents(date);
  const j = jalaali.toJalaali(t.gy, t.gm, t.gd);
  return toPersianDigits(`${j.jd} ${JALALI_MONTHS[j.jm - 1]} ${j.jy}`);
}

export function isoToJalaliParts(iso: string | Date): {
  jy: number;
  jm: number;
  jd: number;
  hh: number;
  mm: number;
} {
  const date = parseUtcDate(iso);
  const safe = Number.isNaN(date.getTime()) ? new Date() : date;
  const t = getTehranComponents(safe);
  const j = jalaali.toJalaali(t.gy, t.gm, t.gd);
  return { jy: j.jy, jm: j.jm, jd: j.jd, hh: t.hh, mm: t.mm };
}

export function jalaliPartsToUtcIso(jy: number, jm: number, jd: number, hh: number, mm: number): string {
  const g = jalaali.toGregorian(jy, jm, jd);
  // Asia/Tehran is UTC+03:30 year-round (Iran abolished DST)
  const utcMs = Date.UTC(g.gy, g.gm - 1, g.gd, hh, mm, 0) - (3 * 60 + 30) * 60 * 1000;
  return new Date(utcMs).toISOString();
}

export const MATH_CHAPTERS_BY_GRADE: Record<7 | 8 | 9, string[]> = {
  7: [
    'فصل ۱: راهبردهای حل مسئله',
    'فصل ۲: عددهای صحیح',
    'فصل ۳: جبر و معادله',
    'فصل ۴: هندسه و استدلال',
    'فصل ۵: شمارنده‌ها و اعداد اول',
    'فصل ۶: سطح و حجم',
    'فصل ۷: توان و جذر',
    'فصل ۸: بردار و مختصات',
    'فصل ۹: آمار و احتمال',
  ],
  8: [
    'فصل ۱: عددهای صحیح و گویا',
    'فصل ۲: عددهای اول',
    'فصل ۳: چندضلعی‌ها',
    'فصل ۴: جبر و معادله',
    'فصل ۵: بردار و مختصات',
    'فصل ۶: مثلث',
    'فصل ۷: توان و جذر',
    'فصل ۸: آمار و احتمال',
    'فصل ۹: دایره',
  ],
  9: [
    'فصل ۱: مجموعه‌ها',
    'فصل ۲: عددهای حقیقی',
    'فصل ۳: استدلال و اثبات در هندسه',
    'فصل ۴: توان و ریشه',
    'فصل ۵: عبارت‌های جبری',
    'فصل ۶: خط و معادله‌های خطی',
    'فصل ۷: عبارت‌های گویا',
    'فصل ۸: حجم و مساحت',
  ],
};

export const QUESTION_TYPE_LABELS: Record<string, string> = {
  descriptive: 'تشریحی',
  mcq: 'تستی چهارگزینه‌ای',
  fill_blank: 'جای خالی',
  true_false: 'درست و نادرست',
  calculation: 'مسئله و محاسباتی',
  diagram: 'تصویری و نموداری',
  matching: 'وصل‌کردنی',
};

export const DIFFICULTY_LABELS: Record<string, string> = {
  easy: 'آسان',
  medium: 'متوسط',
  hard: 'دشوار',
};

export const EXAM_STATUS_LABELS: Record<string, string> = {
  draft: 'پیش‌نویس',
  scheduled: 'زمان‌بندی‌شده',
  active: 'در حال برگزاری',
  ended: 'پایان‌یافته',
  awaiting_grading: 'در انتظار تصحیح',
  grading: 'در حال تصحیح',
  graded: 'تصحیح‌شده',
  published: 'منتشرشده',
  archived: 'آرشیو',
};
