import type Database from 'better-sqlite3';

export interface CurriculumChapterRecord {
  id: number;
  grade: 7 | 8 | 9;
  lesson: string;
  chapterOrder: number;
  title: string;
  topics: string[];
}

export interface ChapterClassificationResult {
  grade: 7 | 8 | 9;
  chapter: string;
  topic: string;
  confidence: number; // 0..100
  source: 'auto_ai' | 'auto_hybrid' | 'auto_lexicon' | 'teacher_manual';
  needsReview: boolean;
  reason: string;
  secondaryChapters: Array<{ grade: 7 | 8 | 9; chapter: string; confidence: number }>;
}

const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

export function normalizeFa(text: string): string {
  let out = String(text || '')
    .replace(/ي/g, 'ی')
    .replace(/ى/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/ة/g, 'ه')
    .replace(/[\u200c\u200f\u200e\u064b-\u0652]/g, ' ');
  for (let i = 0; i < 10; i++) {
    out = out.replaceAll(PERSIAN_DIGITS[i], String(i)).replaceAll(ARABIC_DIGITS[i], String(i));
  }
  return out
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s\\^_+\-=*/<>≤≥≠√π°∠△∩∪∈⊂∅{}().,:]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Concept/keyword/formula/figure hints for official Iranian math textbook chapters (Grades 7, 8, 9)
// Keyed by `${grade}:${chapterOrder}` to align strictly with real curriculum_chapters rows.
const CHAPTER_LEXICON: Record<string, { strong: string[]; weak: string[]; symbols: string[] }> = {
  // Grade 7
  '7:1': {
    strong: ['راهبرد', 'الگویابی', 'الگو', 'چوب کبریت', 'حدس و آزمایش', 'حذف حالت', 'زیرمسئله', 'رسم شکل', 'نمودار ون', 'الگوسازی', 'گنجایش ظرف', 'ظرفی آب', 'سکه', 'چند حالت', 'روش نمادین', 'برعکس حل'],
    weak: ['شکل دهم', 'شکل بعدی', 'ادامه دهید', 'رابطه شماره شکل', 'حداکثر', 'حداقل', 'درست است', 'مسئله'],
    symbols: ['\\dots', '...'],
  },
  '7:2': {
    strong: ['عددهای صحیح', 'اعداد صحیح', 'قرینه', 'محور اعداد', 'جدول ارزش مکانی', 'علامت دار', 'بیشترین', 'دمای هوا', 'زیر صفر', 'بالای صفر', 'منفی', 'مثبت', 'جمع و تفریق عددهای صحیح', 'بردار صحیح', 'قرینه نسبت به'],
    weak: ['صحیح', 'محور', 'تفریق', 'جمع دو عدد', 'جای خالی'],
    symbols: ['(-', '+(-', '-(', '< 0', '> 0'],
  },
  '7:3': {
    strong: ['عبارت جبری', 'مقدار عددی', 'معادله', 'مجهول', 'ساده کنید', 'جملات متشابه', 'تساوی', 'جبر و معادله', 'پیدا کنید x'],
    weak: ['جبری', 'متغیر', 'ضریب', 'به‌ازای', 'به ازای'],
    symbols: ['x =', 'x+', 'x-', '2x', '3x', 'a+b', 'm+'],
  },
  '7:4': {
    strong: ['هندسه و استدلال', 'نیم خط', 'پاره خط', 'زاویه', 'متمم', 'مکمل', 'متقابل به راس', 'منفرجه', 'تند', 'راست', 'تبدیل هندسی', 'تقارن محوری', 'تقارن مرکزی', 'دوران', 'انتقال', 'هم نهشتی', 'عمودمنصف', 'نیمساز'],
    weak: ['رأس', 'خط راست', 'متوازی', 'دو خط', 'موازی'],
    symbols: ['\\angle', '^{\\circ}', '\\perp', '\\parallel', '\\triangle'],
  },
  '7:5': {
    strong: ['عدد اول', 'اعداد اول', 'عدد مرکب', 'شمارنده', 'مقسوم علیه', 'مضرب', 'ب.م.م', 'ک.م.م', 'ب م م', 'ک م م', 'غربال', 'تجزیه به عوامل اول', 'نمودار درختی', 'مقارن اول', 'متباین', 'نسبت به هم اول'],
    weak: ['بخش پذیر', 'بخش‌پذیر', 'عامل اول', 'کوچکترین مضرب', 'بزرگترین شمارنده'],
    symbols: ['gcd', 'lcm'],
  },
  '7:6': {
    strong: ['سطح و حجم', 'منشور', 'مکعب', 'مکعب مستطیل', 'مساحت جانبی', 'مساحت کل', 'گسترده', 'حجم منشور', 'استوانه', 'لیتر', 'میلی لیتر', 'سانتی متر مکعب', 'دسی متر مکعب', 'سی سی'],
    weak: ['حجم', 'مساحت', 'قاعده', 'ارتفاع', 'مکعب'],
    symbols: ['cm^3', 'm^3', 'cm^2', 'm^2', '\\text{cm}^3', '\\text{lit}'],
  },
  '7:7': {
    strong: ['توان و جذر', 'جذر', 'مربع کامل', 'عدد توان دار', 'ضرب توان', 'تقسیم توان', 'پایه برابر', 'نما برابر', 'نماد توان', 'ریشه دوم'],
    weak: ['توان', 'نما', 'پایه'],
    symbols: ['\\sqrt', '^2', '^3', '^4', '^5'],
  },
  '7:8': {
    strong: ['بردار و مختصات', 'مختصات', 'بردار', 'محور طول', 'محور عرض', 'صفحه مختصات', 'مبدأ مختصات', 'جمع بردار', 'مختصات نقطه', 'مختصات بردار', 'انتقال برداری'],
    weak: ['نقطه', 'طول', 'عرض', 'مختصات'],
    symbols: ['\\vec', '\\begin{bmatrix}', '\\pmatrix'],
  },
  '7:9': {
    strong: ['آمار و احتمال', 'احتمال', 'تاس', 'سکه', 'نمودار ستونی', 'نمودار خطی', 'نمودار دایره ای', 'میانگین', 'داده ها', 'فراوانی', 'پیشامد', 'شانس', 'فضای نمونه', 'کیسه مهره'],
    weak: ['داده', 'نمودار', 'درصد', 'تصادفی'],
    symbols: ['P(', '\\%'],
  },
  // Grade 8
  '8:1': {
    strong: ['عددهای گویا', 'اعداد گویا', 'کسر', 'مخرج مشترک', 'معکوس عدد', 'بین دو عدد گویا', 'محور اعداد گویا', 'ساده کردن کسر', 'جمع کسر', 'تفریق کسر', 'ضرب کسر', 'تقسیم کسر', 'عدد مخلوط'],
    weak: ['گویا', 'صورت', 'مخرج', 'کسر', 'عدد صحیح'],
    symbols: ['\\frac{'],
  },
  '8:2': {
    strong: ['اعداد اول', 'غربال', 'بخش پذیری', 'تعیین اول بودن', 'جذر تقریبی', 'عدد مرکب', 'شمارنده اول'],
    weak: ['اول', 'مقسوم', 'مضرب'],
    symbols: [],
  },
  '8:3': {
    strong: ['چندضلعی', 'مجموع زوایای داخلی', 'زوایای خارجی', 'چندضلعی منتظم', 'محدب', 'مقعر', 'متوازی الاضلاع', 'لوزی', 'مستطیل', 'ذوزنقه', 'مربع', 'تقارن چرخشی', 'قطر چندضلعی', 'کاشی کاری'],
    weak: ['ضلعی', 'زاویه داخلی', 'زاویه خارجی', 'قطر'],
    symbols: ['(n-2)', '180^{\\circ}', '360^{\\circ}'],
  },
  '8:4': {
    strong: ['فاکتورگیری', 'تجزیه', 'ضرب دو جمله ای', 'مقدار عددی عبارت جبری', 'معادله خطی', 'حل معادله', 'جبر و معادله', 'جملات متشابه', 'گستردن'],
    weak: ['عبارت جبری', 'معادله', 'مجهول', 'تجزیه'],
    symbols: ['x^2', 'xy', 'a(b+c)', 'x='],
  },
  '8:5': {
    strong: ['بردار و مختصات', 'بردار واحد', 'قرینه بردار', 'مجموع بردار', 'ضرب عدد در بردار', 'مختصات نقطه', 'طول و عرض', 'معادله برداری'],
    weak: ['بردار', 'مختصات', 'انتقال'],
    symbols: ['\\vec', '\\vec{i}', '\\vec{j}'],
  },
  '8:6': {
    strong: ['مثلث', 'فیثاغورس', 'قائم الزاویه', 'وتر', 'هم نهشتی مثلث', 'دو مثلث هم نهشت', 'متساوی الساقین', 'متساوی الاضلاع', 'نامساوی مثلث', 'میانه', 'ارتفاع مثلث', 'نیمساز زاویه'],
    weak: ['مثلث', 'هم نهشت', 'ضلع', 'زاویه'],
    symbols: ['\\triangle', '\\cong', 'a^2 + b^2 = c^2', 'c^2'],
  },
  '8:7': {
    strong: ['نماد علمی', 'توان صحیح', 'توان منفی', 'توان صفر', 'ضرب و تقسیم رادیکال', 'تقریب جذر', 'ریشه دوم', 'جذر عدد'],
    weak: ['توان', 'جذر', 'رادیکال'],
    symbols: ['10^{', '\\sqrt', '^{-'],
  },
  '8:8': {
    strong: ['آمار و احتمال', 'میانگین داده', 'نمودار دایره ای', 'نمودار میله ای', 'جدول فراوانی', 'فراوانی نسبی', 'درصد فراوانی', 'احتمال رخداد', 'تاس', 'سکه', 'چرخنده'],
    weak: ['میانگین', 'احتمال', 'داده', 'نمودار'],
    symbols: ['P('],
  },
  '8:9': {
    strong: ['دایره', 'کمان', 'زاویه مرکزی', 'وتر دایره', 'خط مماس', 'شعاع دایره', 'قطر دایره', 'محیط دایره', 'مساحت دایره', 'متقاطع', 'متخارج'],
    weak: ['دایره', 'شعاع', 'کمان', 'وتر', 'مماس'],
    symbols: ['\\pi', '2\\pi r', '\\pi r^2'],
  },
  // Grade 9
  '9:1': {
    strong: ['مجموعه', 'زیرمجموعه', 'اجتماع', 'اشتراک', 'تفاضل مجموعه', 'نمودار ون', 'عضو', 'تهی', 'تعداد اعضا', 'مجموعه مرجع', 'متمم مجموعه', 'مجموعه اعداد'],
    weak: ['مجموعه', 'عضو', 'ون'],
    symbols: ['\\cap', '\\cup', '\\subset', '\\subseteq', '\\in', '\\notin', '\\emptyset', '\\varnothing', '\\setminus', '\\{'],
  },
  '9:2': {
    strong: ['عددهای حقیقی', 'اعداد گنگ', 'عدد اصم', 'بازه', 'قدرمطلق', 'قدر مطلق', 'گویا کردن مخرج', 'مختصات گنگ', 'روی محور', 'فاصله دو نقطه'],
    weak: ['حقیقی', 'گنگ', 'قدرمطلق', 'گویا'],
    symbols: ['\\mathbb{R}', '\\mathbb{Q}', '\\mathbb{Z}', '\\mathbb{N}', '|x|', '|a|', '(-\\infty', '+\\infty'],
  },
  '9:3': {
    strong: ['استدلال و اثبات', 'اثبات کنید', 'قضیه تالس', 'تالس', 'تشابه', 'نسبت تشابه', 'دو مثلث متشابه', 'شرط هم نهشتی', 'فرض', 'حکم', 'چندضلعی متشابه', 'دوران'],
    weak: ['اثبات', 'استدلال', 'تشابه', 'متشابه', 'فرض و حکم'],
    symbols: ['\\sim', '\\cong', '\\triangle', '\\Rightarrow'],
  },
  '9:4': {
    strong: ['توان و ریشه', 'ریشه سوم', 'فرجه', 'ریشه nام', 'نماد علمی', 'گویا کردن', 'رادیکال مرکب', 'توان کسری', 'توان صحیح منفی', 'توان و ریشه'],
    weak: ['ریشه', 'توان', 'رادیکال', 'فرجه'],
    symbols: ['\\sqrt[', '\\sqrt[3]', '^{-'],
  },
  '9:5': {
    strong: ['اتحاد', 'مربع دوجمله ای', 'مزدوج', 'جمله مشترک', 'عبارت های جبری', 'تجزیه عبارت', 'فاکتورگیری', 'چندجمله ای', 'پخش پذیری', 'ساده کردن عبارت جبری', 'نامساوی'],
    weak: ['اتحاد', 'تجزیه', 'جمله ای', 'عبارت جبری', 'ضریب'],
    symbols: ['(a+b)^2', '(a-b)^2', 'a^2-b^2', '(x+'],
  },
  '9:6': {
    strong: ['خط و معادله', 'شیب خط', 'عرض از مبدا', 'معادله خط', 'دستگاه معادلات', 'روش حذفی', 'روش جایگزینی', 'دو معادله دو مجهول', 'موازی', 'عمود', 'متقاطع', 'دستگاه خطی'],
    weak: ['شیب', 'عرض از', 'معادله خط', 'دستگاه', 'خط راست'],
    symbols: ['y = mx', 'y=mx', 'ax+by', '\\begin{cases}'],
  },
  '9:7': {
    strong: ['عبارت های گویا', 'عبارت گویا', 'تقسیم چندجمله ای', 'مقدار نامعین', 'مخرج صفر', 'کسر جبری', 'ساده کردن عبارت گویا', 'دامنه تعریف', 'جمع و تفریق کسرهای جبری'],
    weak: ['گویا', 'چندجمله ای', 'تقسیم جبری', 'کسر جبری'],
    symbols: ['\\frac{x', '\\frac{a', '\\frac{2x'],
  },
  '9:8': {
    strong: ['حجم و مساحت', 'کره', 'نیم کره', 'مخروط', 'هرم', 'استوانه', 'مساحت کره', 'حجم کره', 'حجم مخروط', 'حجم هرم', 'مساحت جانبی استوانه', 'شعاع کره', 'مولد مخروط'],
    weak: ['حجم', 'مساحت', 'کره', 'مخروط', 'هرم', 'استوانه'],
    symbols: ['\\frac{4}{3}\\pi', '\\frac{1}{3}\\pi', '4\\pi r^2'],
  },
};

export function loadActiveCurriculumChapters(targetDb: Database.Database): CurriculumChapterRecord[] {
  const rows = targetDb
    .prepare(
      `SELECT id, grade, lesson, chapter_order, title, topics_json
       FROM curriculum_chapters
       WHERE is_archived = 0
       ORDER BY grade ASC, chapter_order ASC, id ASC`
    )
    .all() as Array<{
    id: number;
    grade: number;
    lesson: string;
    chapter_order: number;
    title: string;
    topics_json: string;
  }>;

  return rows.map((r) => {
    let topics: string[] = [];
    try {
      const parsed = JSON.parse(r.topics_json || '[]');
      if (Array.isArray(parsed)) topics = parsed.map((t) => String(t).trim()).filter(Boolean);
    } catch {
      topics = [];
    }
    return {
      id: r.id,
      grade: (r.grade === 8 ? 8 : r.grade === 9 ? 9 : 7) as 7 | 8 | 9,
      lesson: String(r.lesson || 'ریاضی'),
      chapterOrder: Number(r.chapter_order || 1),
      title: String(r.title).trim(),
      topics,
    };
  });
}

export function buildCurriculumCatalogPrompt(
  chapters: CurriculumChapterRecord[],
  preferredGrade?: 7 | 8 | 9 | null
): string {
  const grades: Array<7 | 8 | 9> = preferredGrade
    ? [preferredGrade, ...([7, 8, 9] as const).filter((g) => g !== preferredGrade)]
    : [7, 8, 9];

  const sections: string[] = [];
  for (const g of grades) {
    const gChaps = chapters.filter((c) => c.grade === g);
    if (gChaps.length === 0) continue;
    const lines = gChaps.map((c) => {
      const topicPart = c.topics.length > 0 ? ` [مباحث: ${c.topics.join('، ')}]` : '';
      return `  - ${c.title}${topicPart}`;
    });
    sections.push(`پایه ${g}${preferredGrade === g ? ' (اولویت فایل)' : ''}:\n${lines.join('\n')}`);
  }
  return sections.join('\n\n');
}

function matchCanonicalChapter(
  rawChapter: string,
  grade: 7 | 8 | 9,
  chapters: CurriculumChapterRecord[]
): CurriculumChapterRecord | null {
  const clean = normalizeFa(rawChapter);
  if (!clean) return null;
  const gChaps = chapters.filter((c) => c.grade === grade);

  // 1) Exact normalized match
  const exact = gChaps.find((c) => normalizeFa(c.title) === clean);
  if (exact) return exact;

  // 2) Substring / title-without-prefix match
  const strippedClean = clean.replace(/^فصل\s*\d+\s*[:\-]?\s*/, '').trim();
  if (strippedClean && strippedClean.length >= 2) {
    const byCore = gChaps.find((c) => {
      const core = normalizeFa(c.title).replace(/^فصل\s*\d+\s*[:\-]?\s*/, '').trim();
      return core === strippedClean || core.includes(strippedClean) || strippedClean.includes(core);
    });
    if (byCore) return byCore;
  }

  // 3) Avoid matching combined strings like "فصل 1 و 2" to a single chapter
  if (/فصل\s*\d+\s*و\s*\d+/.test(clean)) return null;

  // 4) Chapter number match (e.g., "فصل 3")
  const numMatch = clean.match(/فصل\s*(\d+)/);
  if (numMatch) {
    const order = Number(numMatch[1]);
    const byOrder = gChaps.find((c) => c.chapterOrder === order);
    if (byOrder) return byOrder;
  }

  return null;
}

export function scoreChaptersByLexicon(params: {
  text: string;
  figureDescription?: string;
  preferredGrade?: 7 | 8 | 9 | null;
  chapters: CurriculumChapterRecord[];
}): Array<{ record: CurriculumChapterRecord; score: number; matchedKeywords: string[] }> {
  const combined = normalizeFa(`${params.text || ''} ${params.figureDescription || ''}`);
  const rawCombined = String(`${params.text || ''} ${params.figureDescription || ''}`);

  const results: Array<{ record: CurriculumChapterRecord; score: number; matchedKeywords: string[] }> = [];

  for (const ch of params.chapters) {
    const key = `${ch.grade}:${ch.chapterOrder}`;
    const lex = CHAPTER_LEXICON[key];
    let score = 0;
    const matched: string[] = [];

    // Match teacher-defined custom topics from DB
    for (const tp of ch.topics) {
      const ntp = normalizeFa(tp);
      if (ntp.length >= 2 && combined.includes(ntp)) {
        score += 18;
        matched.push(tp);
      }
    }

    // Match chapter core title
    const titleCore = normalizeFa(ch.title).replace(/^فصل\s*\d+\s*[:\-]?\s*/, '').trim();
    if (titleCore.length >= 3 && combined.includes(titleCore)) {
      score += 16;
      matched.push(titleCore);
    }

    if (lex) {
      for (const kw of lex.strong) {
        const nkw = normalizeFa(kw);
        if (nkw && combined.includes(nkw)) {
          score += nkw.includes(' ') ? 14 : 11;
          matched.push(kw);
        }
      }
      for (const kw of lex.weak) {
        const nkw = normalizeFa(kw);
        if (nkw && combined.includes(nkw)) {
          score += 4;
        }
      }
      for (const sym of lex.symbols) {
        if (rawCombined.includes(sym)) {
          score += 9;
          matched.push(sym);
        }
      }
    }

    // Mild prior boost if teacher specified the document grade
    if (params.preferredGrade && ch.grade === params.preferredGrade && score > 0) {
      score += 8;
    }

    if (score > 0) {
      results.push({
        record: ch,
        score,
        matchedKeywords: Array.from(new Set(matched)).slice(0, 6),
      });
    }
  }

  results.sort((a, b) => b.score - a.score);
  return results;
}

export function resolvePerQuestionChapter(params: {
  chapters: CurriculumChapterRecord[];
  promptText: string;
  optionsText?: string;
  figureDescription?: string;
  preferredGrade?: 7 | 8 | 9 | null;
  fallbackChapter?: string;
  aiDetectedGrade?: number | null;
  aiDetectedChapter?: string;
  aiTopic?: string;
  aiConfidence?: number | null;
  aiSecondaryChapters?: Array<{ grade?: number; chapter?: string; reason?: string }>;
  aiChapterReason?: string;
  aiNeedsChapterReview?: boolean;
}): ChapterClassificationResult {
  const fullText = `${params.promptText || ''} ${params.optionsText || ''} ${params.aiTopic || ''}`;
  const lexRanked = scoreChaptersByLexicon({
    text: fullText,
    figureDescription: params.figureDescription,
    preferredGrade: params.preferredGrade ?? null,
    chapters: params.chapters,
  });

  const validAiGrade: 7 | 8 | 9 | null =
    params.aiDetectedGrade === 7 || params.aiDetectedGrade === 8 || params.aiDetectedGrade === 9
      ? params.aiDetectedGrade
      : null;

  const targetGrade: 7 | 8 | 9 =
    validAiGrade ??
    params.preferredGrade ??
    lexRanked[0]?.record.grade ??
    7;

  // Match AI chapter string strictly against REAL curriculum_chapters
  const aiMatched =
    (params.aiDetectedChapter ? matchCanonicalChapter(params.aiDetectedChapter, targetGrade, params.chapters) : null) ||
    (params.aiDetectedChapter && params.preferredGrade
      ? matchCanonicalChapter(params.aiDetectedChapter, params.preferredGrade, params.chapters)
      : null) ||
    (params.aiDetectedChapter
      ? ([7, 8, 9] as const)
          .map((g) => matchCanonicalChapter(params.aiDetectedChapter!, g, params.chapters))
          .find(Boolean) || null
      : null);

  const normalizedAiConf =
    params.aiConfidence !== null && params.aiConfidence !== undefined && Number.isFinite(Number(params.aiConfidence))
      ? Math.max(
          0,
          Math.min(
            100,
            Math.round(Number(params.aiConfidence) <= 1 ? Number(params.aiConfidence) * 100 : Number(params.aiConfidence))
          )
        )
      : null;

  const topLex = lexRanked[0];
  const secondLex = lexRanked[1];

  const secondaryMap = new Map<string, { grade: 7 | 8 | 9; chapter: string; confidence: number }>();

  // Add AI-reported secondary chapters (mapped cleanly)
  if (Array.isArray(params.aiSecondaryChapters)) {
    for (const s of params.aiSecondaryChapters) {
      const sg = (s.grade === 7 || s.grade === 8 || s.grade === 9 ? s.grade : targetGrade) as 7 | 8 | 9;
      const matched = s.chapter ? matchCanonicalChapter(s.chapter, sg, params.chapters) : null;
      if (matched) {
        const key = `${matched.grade}:${matched.title}`;
        if (!aiMatched || matched.id !== aiMatched.id) {
          secondaryMap.set(key, {
            grade: matched.grade,
            chapter: matched.title,
            confidence: Math.max(25, Math.min(75, (normalizedAiConf ?? 65) - 18)),
          });
        }
      }
    }
  }

  // Case 1: AI matched a canonical chapter from DB
  if (aiMatched) {
    let confidence = normalizedAiConf ?? 78;
    const lexForAi = lexRanked.find((r) => r.record.id === aiMatched.id);
    const strongConflict =
      topLex &&
      topLex.record.id !== aiMatched.id &&
      topLex.score >= 22 &&
      (!lexForAi || topLex.score >= lexForAi.score * 1.6);

    if (lexForAi && lexForAi.score >= 14) {
      confidence = Math.min(98, Math.round(confidence * 0.75 + 95 * 0.25));
    }

    if (strongConflict && topLex) {
      secondaryMap.set(`${topLex.record.grade}:${topLex.record.title}`, {
        grade: topLex.record.grade,
        chapter: topLex.record.title,
        confidence: Math.min(75, Math.round((topLex.score / Math.max(1, topLex.score + (lexForAi?.score || 5))) * 100)),
      });
      confidence = Math.min(confidence, 62);
    }

    const crossGradeConflict =
      Boolean(params.preferredGrade) && aiMatched.grade !== params.preferredGrade;

    const multiChapterAmbiguous =
      Boolean(params.aiNeedsChapterReview) ||
      (secondaryMap.size > 0 && confidence < 78);

    const needsReview =
      confidence < 70 ||
      Boolean(strongConflict) ||
      multiChapterAmbiguous ||
      crossGradeConflict ||
      Boolean(params.aiDetectedChapter && /فصل\s*\d+\s*و\s*\d+/.test(normalizeFa(params.aiDetectedChapter)));

    const reasonParts: string[] = [];
    if (params.aiChapterReason) reasonParts.push(params.aiChapterReason.trim());
    if (strongConflict && topLex) {
      reasonParts.push(`هم‌پوشانی مفهومی با «${topLex.record.title}» (پایه ${topLex.record.grade})`);
    }
    if (crossGradeConflict) {
      reasonParts.push(`سؤال بیشتر با پایه ${aiMatched.grade} مطابقت دارد تا پایه ${params.preferredGrade}`);
    }
    if (secondaryMap.size > 0 && !strongConflict) {
      const secTitles = Array.from(secondaryMap.values())
        .slice(0, 2)
        .map((s) => `${s.chapter} (پایه ${s.grade})`)
        .join('، ');
      reasonParts.push(`ارتباط هم‌زمان با: ${secTitles}`);
    }
    if (confidence < 70 && reasonParts.length === 0) {
      reasonParts.push('تشخیص قطعی فصل با اطمینان کافی انجام نشد؛ لطفاً فصل را دستی بررسی کنید.');
    }

    return {
      grade: aiMatched.grade,
      chapter: aiMatched.title,
      topic: String(params.aiTopic || '').trim(),
      confidence,
      source: 'auto_hybrid',
      needsReview,
      reason: reasonParts.join(' | '),
      secondaryChapters: Array.from(secondaryMap.values()).slice(0, 3),
    };
  }

  // Case 2: Fallback to lexicon matcher on real DB chapters
  if (topLex) {
    const scoreGap = secondLex ? topLex.score - secondLex.score : topLex.score;
    const rawConf = Math.min(86, Math.round(38 + topLex.score * 1.4));
    const adjustedConf =
      secondLex && scoreGap < 8
        ? Math.min(58, rawConf)
        : rawConf;

    if (secondLex && secondLex.score >= topLex.score * 0.65) {
      secondaryMap.set(`${secondLex.record.grade}:${secondLex.record.title}`, {
        grade: secondLex.record.grade,
        chapter: secondLex.record.title,
        confidence: Math.max(25, Math.min(68, Math.round((secondLex.score / (topLex.score + secondLex.score)) * 100))),
      });
    }

    const needsReview = adjustedConf < 70 || secondaryMap.size > 0;
    const kwNote = topLex.matchedKeywords.length
      ? `بر اساس کلیدواژه‌ها/نمادها: ${topLex.matchedKeywords.slice(0, 4).join('، ')}`
      : 'بر اساس تطبیق محتوایی با سرفصل کتاب درسی';

    return {
      grade: topLex.record.grade,
      chapter: topLex.record.title,
      topic: String(params.aiTopic || '').trim(),
      confidence: adjustedConf,
      source: 'auto_lexicon',
      needsReview,
      reason: needsReview
        ? `تشخیص فصل قطعی نیست — ${kwNote}`
        : kwNote,
      secondaryChapters: Array.from(secondaryMap.values()).slice(0, 3),
    };
  }

  // Case 3: Could not determine reliably — NEVER assign blindly!
  const fallbackMatched = params.fallbackChapter
    ? matchCanonicalChapter(params.fallbackChapter, targetGrade, params.chapters)
    : null;

  return {
    grade: fallbackMatched?.grade ?? targetGrade,
    chapter: fallbackMatched?.title || 'فصل نامشخص (نیازمند بررسی)',
    topic: String(params.aiTopic || '').trim(),
    confidence: fallbackMatched ? 30 : 15,
    source: 'auto_lexicon',
    needsReview: true,
    reason: 'موضوع/فصل سؤال با اطمینان کافی تشخیص داده نشد؛ لطفاً قبل از تأیید نهایی، فصل مناسب را انتخاب کنید.',
    secondaryChapters: [],
  };
}
