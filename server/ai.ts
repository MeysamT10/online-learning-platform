import { GoogleGenAI } from '@google/genai';
import mammoth from 'mammoth';

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('کلید هوش مصنوعی (GEMINI_API_KEY) در تنظیمات محیطی سرور تعریف نشده است.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function normalizeAiError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (message.includes('GEMINI_API_KEY')) return message;
  if (message.includes('API_KEY_INVALID') || message.includes('PERMISSION_DENIED') || message.includes('403')) {
    return 'کلید API معتبر نیست یا دسترسی ندارد. لطفاً کلید را در بخش Settings > Secrets بررسی کنید.';
  }
  if (message.includes('RESOURCE_EXHAUSTED') || message.includes('429')) {
    return 'سهمیه درخواست هوش مصنوعی موقتاً تکمیل شده است. لطفاً کمی بعد دوباره تلاش کنید.';
  }
  return `خطا در ارتباط با سرویس هوش مصنوعی: ${message}`;
}

export interface SuggestedQuestionDraft {
  type: 'descriptive' | 'mcq' | 'fill_blank' | 'true_false' | 'calculation' | 'diagram' | 'matching';
  difficulty: 'easy' | 'medium' | 'hard';
  chapter: string;
  topic: string;
  promptHtml: string;
  options: Array<{ label: string; isCorrect: boolean }>;
  correctAnswerText: string;
  gradingRubric: string;
  solutionExplanation: string;
  defaultPoints: number;
  needsReview?: boolean;
  uncertainReason?: string;
}

export async function generateSuggestedQuestions(params: {
  grade: 7 | 8 | 9;
  chapter: string;
  topic: string;
  type: string;
  difficulty: string;
  count: number;
}): Promise<SuggestedQuestionDraft[]> {
  const ai = getAiClient();
  const typeLabels: Record<string, string> = {
    descriptive: 'تشریحی',
    mcq: 'تستی چهارگزینه‌ای',
    fill_blank: 'جای خالی',
    true_false: 'درست و نادرست',
    calculation: 'مسئله و محاسباتی',
    diagram: 'تصویری و نموداری',
    matching: 'وصل‌کردنی',
  };

  const diffLabels: Record<string, string> = {
    easy: 'آسان',
    medium: 'متوسط',
    hard: 'دشوار',
  };

  const prompt = `تو یک دبیر باسابقه ریاضی دوره اول متوسطه ایران هستی.
لطفاً ${params.count} سؤال استاندارد ریاضی پایه ${params.grade} از فصل «${params.chapter}» و مبحث «${params.topic || params.chapter}» طراحی کن.
نوع سؤال: ${typeLabels[params.type] || params.type}
سطح دشواری: ${diffLabels[params.difficulty] || params.difficulty}

قواعد مهم:
- تمام متن‌ها به فارسی روان و متناسب با کتاب درسی ریاضی ایران باشد.
- برای نوشتن فرمول‌های ریاضی (کسر، توان، رادیکال، عبارت جبری و...) از نشانه‌گذاری [[math:LATEX]] استفاده کن، مثلاً [[math:\\frac{3}{4}]] یا [[math:x^2 + 5 = 14]] یا [[math:\\sqrt{16}]].
- اگر سؤال تستی است، دقیقاً ۴ گزینه با یک گزینه صحیح بساز.
- اگر سؤال درست و نادرست است، پاسخ صحیح را "true" یا "false" بگذار.
- اگر سؤال وصل‌کردنی است، جفت‌های متناظر را در options با قالب "عبارت اول => عبارت دوم" بنویس.
- پاسخ تشریحی و معیار بارم‌بندی دقیق بنویس.`;

  let lastError: unknown;
  for (let attempt = 0; attempt < PDF_EXTRACTION_MODELS.length; attempt++) {
    const model = PDF_EXTRACTION_MODELS[attempt];
    try {
      const interaction = await withTimeout(
        ai.interactions.create({
          model,
          input: prompt,
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                questions: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      promptHtml: { type: 'string' },
                      options: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            label: { type: 'string' },
                            isCorrect: { type: 'boolean' },
                          },
                          required: ['label', 'isCorrect'],
                        },
                      },
                      correctAnswerText: { type: 'string' },
                      gradingRubric: { type: 'string' },
                      solutionExplanation: { type: 'string' },
                      defaultPoints: { type: 'number' },
                    },
                    required: ['promptHtml', 'options', 'correctAnswerText', 'gradingRubric', 'solutionExplanation', 'defaultPoints'],
                  },
                },
              },
              required: ['questions'],
            },
          },
        }),
        35000,
        model
      );

      const parsed = JSON.parse(interaction.output_text || '{"questions":[]}');
      return (parsed.questions || []).map((q: Record<string, unknown>) => ({
        type: params.type as SuggestedQuestionDraft['type'],
        difficulty: params.difficulty as SuggestedQuestionDraft['difficulty'],
        chapter: params.chapter,
        topic: params.topic,
        promptHtml: String(q.promptHtml || ''),
        options: Array.isArray(q.options) ? q.options : [],
        correctAnswerText: String(q.correctAnswerText || ''),
        gradingRubric: String(q.gradingRubric || ''),
        solutionExplanation: String(q.solutionExplanation || ''),
        defaultPoints: Math.max(0.25, Math.round((Number(q.defaultPoints) || 2) * 4) / 4),
        needsReview: true,
        uncertainReason: 'تولید هوش مصنوعی — پیش از ورود به بانک سؤال و آزمون بازبینی و تأیید کنید.',
      }));
    } catch (err) {
      lastError = err;
      if (attempt < PDF_EXTRACTION_MODELS.length - 1 && isRetryableAiError(err)) {
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }
      throw new Error(normalizeAiError(err));
    }
  }
  throw new Error(normalizeAiError(lastError));
}

export async function suggestGrading(params: {
  questionPrompt: string;
  gradingRubric: string;
  correctAnswerText: string;
  maxPoints: number;
  studentAnswerText: string;
  images: Array<{ mimeType: string; base64Data: string }>;
}): Promise<{
  suggestedPoints: number;
  feedback: string;
  strengths: string;
  mistakes: string;
}> {
  const ai = getAiClient();

  const textPrompt = `تو دستیار تصحیح برگه ریاضی برای معلم هستی. این فقط یک «پیشنهاد» است و نمره نهایی فقط با تأیید معلم ثبت می‌شود.
صورت سؤال:
${params.questionPrompt}

معیار تصحیح و پاسخ صحیح معلم:
${params.gradingRubric || 'ندارد'}
پاسخ کلیدی: ${params.correctAnswerText || 'ندارد'}

سقف بارم این سؤال: ${params.maxPoints} نمره.
پاسخ متنی دانش‌آموز:
${params.studentAnswerText || '(متنی وارد نشده است)'}

${params.images.length > 0 ? 'تصویر دست‌نوشته پاسخ دانش‌آموز نیز پیوست شده است. لطفاً مراحل حل روی کاغذ را با دقت بررسی کن.' : ''}

لطفاً نمره پیشنهادی (بین ۰ تا ${params.maxPoints} با گام ۰.۲۵)، نقاط درست، خطاها و توضیح مختصر برای معلم را برگردان. اگر تصویر ناخوانا است، صادقانه اعلام کن.`;

  const inputBlocks: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; mime_type: string; data: string }
  > = [];

  for (const img of params.images) {
    inputBlocks.push({
      type: 'image',
      mime_type: img.mimeType,
      data: img.base64Data,
    });
  }
  inputBlocks.push({ type: 'text', text: textPrompt });

  try {
    const interaction = await ai.interactions.create({
      model: 'gemini-4-hydrogen',
      input: inputBlocks,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            suggestedPoints: { type: 'number' },
            strengths: { type: 'string' },
            mistakes: { type: 'string' },
            feedback: { type: 'string' },
          },
          required: ['suggestedPoints', 'strengths', 'mistakes', 'feedback'],
        },
      },
    });

    const parsed = JSON.parse(interaction.output_text || '{}');
    const clamped = Math.max(0, Math.min(params.maxPoints, Number(parsed.suggestedPoints) || 0));
    return {
      suggestedPoints: Math.round(clamped * 4) / 4,
      strengths: String(parsed.strengths || ''),
      mistakes: String(parsed.mistakes || ''),
      feedback: String(parsed.feedback || ''),
    };
  } catch (err) {
    throw new Error(normalizeAiError(err));
  }
}

export async function extractQuestionsFromUploadedDoc(params: {
  buffer: Buffer;
  mimeType: string;
  originalName: string;
  grade: 7 | 8 | 9;
}): Promise<{
  extractedTextPreview: string;
  drafts: SuggestedQuestionDraft[];
}> {
  const ai = getAiClient();
  const isDocx =
    params.mimeType.includes('wordprocessingml') ||
    params.originalName.toLowerCase().endsWith('.docx');
  const isPdf = params.mimeType === 'application/pdf' || params.originalName.toLowerCase().endsWith('.pdf');

  if (!isDocx && !isPdf) {
    throw new Error('فقط فایل‌های Word (.docx) و PDF پشتیبانی می‌شوند.');
  }

  const instruction = `تو دستیار استخراج سؤالات ریاضی از فایل آزمون هستی (پایه ${params.grade}).
قواعد بسیار مهم:
1. فقط سؤالاتی را استخراج کن که واقعاً در فایل وجود دارند.
2. فرمول‌های ریاضی (کسر، توان، رادیکال، معادله) را با [[math:LATEX]] بنویس.
3. اگر فرمول، عدد، یا نمودار در فایل مبهم، بریده‌شده، اسکن ناخوانا یا فاقد تصویر است، **به‌هیچ‌وجه حدس نزن**؛ مقدار needsReview را true قرار بده و در uncertainReason دقیقاً بنویس کدام بخش نامطمئن یا فاقد نمودار است.
4. نوع سؤال را از میان descriptive, mcq, fill_blank, true_false, calculation, diagram, matching تشخیص بده.`;

  try {
    let extractedPreview = '';
    const inputBlocks: Array<
      | { type: 'text'; text: string }
      | { type: 'document'; mime_type: string; data: string }
    > = [];

    if (isDocx) {
      const result = await mammoth.extractRawText({ buffer: params.buffer });
      extractedPreview = result.value.slice(0, 8000);
      if (!extractedPreview.trim()) {
        throw new Error('متنی در فایل Word یافت نشد.');
      }
      inputBlocks.push({
        type: 'text',
        text: `${instruction}\n\nمتن استخراج‌شده از فایل Word:\n${extractedPreview}`,
      });
    } else {
      const base64Pdf = params.buffer.toString('base64');
      extractedPreview = `فایل PDF: ${params.originalName}`;
      inputBlocks.push({
        type: 'document',
        mime_type: 'application/pdf',
        data: base64Pdf,
      });
      inputBlocks.push({
        type: 'text',
        text: instruction,
      });
    }

    const interaction = await ai.interactions.create({
      model: 'gemini-4-hydrogen',
      input: inputBlocks,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            questions: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  type: { type: 'string' },
                  difficulty: { type: 'string' },
                  chapter: { type: 'string' },
                  topic: { type: 'string' },
                  promptHtml: { type: 'string' },
                  options: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        label: { type: 'string' },
                        isCorrect: { type: 'boolean' },
                      },
                      required: ['label', 'isCorrect'],
                    },
                  },
                  correctAnswerText: { type: 'string' },
                  gradingRubric: { type: 'string' },
                  solutionExplanation: { type: 'string' },
                  defaultPoints: { type: 'number' },
                  needsReview: { type: 'boolean' },
                  uncertainReason: { type: 'string' },
                },
                required: ['type', 'difficulty', 'chapter', 'promptHtml', 'needsReview', 'uncertainReason'],
              },
            },
          },
          required: ['questions'],
        },
      },
    });

    const parsed = JSON.parse(interaction.output_text || '{"questions":[]}');
    const validTypes = new Set(['descriptive', 'mcq', 'fill_blank', 'true_false', 'calculation', 'diagram', 'matching']);
    const validDiffs = new Set(['easy', 'medium', 'hard']);

    const drafts: SuggestedQuestionDraft[] = (parsed.questions || []).map((q: Record<string, unknown>) => ({
      type: (validTypes.has(String(q.type)) ? String(q.type) : 'descriptive') as SuggestedQuestionDraft['type'],
      difficulty: (validDiffs.has(String(q.difficulty)) ? String(q.difficulty) : 'medium') as SuggestedQuestionDraft['difficulty'],
      chapter: String(q.chapter || 'فصل استخراج‌شده'),
      topic: String(q.topic || ''),
      promptHtml: String(q.promptHtml || ''),
      options: Array.isArray(q.options) ? q.options : [],
      correctAnswerText: String(q.correctAnswerText || ''),
      gradingRubric: String(q.gradingRubric || ''),
      solutionExplanation: String(q.solutionExplanation || ''),
      defaultPoints: Number(q.defaultPoints) || 2,
      needsReview: Boolean(q.needsReview),
      uncertainReason: String(q.uncertainReason || ''),
    }));

    return {
      extractedTextPreview: extractedPreview,
      drafts,
    };
  } catch (err) {
    throw new Error(normalizeAiError(err));
  }
}

export interface PdfExtractedFigure {
  description: string;
  placement: 'before' | 'after' | 'inline';
  confidence: number; // 0..100
  bbox: { x: number; y: number; w: number; h: number } | null;
}

export interface PdfExtractedQuestionDraft extends SuggestedQuestionDraft {
  hasFigure: boolean;
  figureDescription: string;
  figureBbox: { x: number; y: number; w: number; h: number } | null;
  figures: PdfExtractedFigure[];
  answerExtractedFromSource: boolean;
  rawPageNumber: number;
  detectedGrade: 7 | 8 | 9 | null;
  chapterConfidence: number | null;
  chapterReason: string;
  secondaryChapters: Array<{ grade?: number; chapter?: string; reason?: string }>;
  needsChapterReview: boolean;
}

function isRetryableAiError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('429') ||
    msg.includes('503') ||
    msg.includes('500') ||
    msg.includes('TIMEOUT') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('ECONNRESET') ||
    msg.includes('fetch failed') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('high demand')
  );
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`AI_TIMEOUT after ${ms}ms (${label})`)), ms)
    ),
  ]);
}

const PDF_EXTRACTION_MODELS = ['gemini-helium', 'gemini-3.5-flash-lite', 'gemini-4-hydrogen'] as const;

function sanitizeBbox(raw: { x?: unknown; y?: unknown; w?: unknown; h?: unknown }): { x: number; y: number; w: number; h: number } | null {
  const fx = Number(raw.x);
  const fy = Number(raw.y);
  const fw = Number(raw.w);
  const fh = Number(raw.h);
  if (
    !Number.isFinite(fx) ||
    !Number.isFinite(fy) ||
    !Number.isFinite(fw) ||
    !Number.isFinite(fh) ||
    fw < 22 ||
    fh < 22 ||
    fx < -5 ||
    fy < -5 ||
    fx + fw > 1030 ||
    fy + fh > 1030
  ) {
    return null;
  }
  const x = Math.max(0, Math.min(990, fx));
  const y = Math.max(0, Math.min(990, fy));
  const w = Math.max(22, Math.min(1000 - x, fw));
  const h = Math.max(22, Math.min(1000 - y, fh));
  // Guard against accidental full-page bbox
  if (w > 960 && h > 920) return null;
  return { x, y, w, h };
}

function normalizeConfidence(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  if (n >= 0 && n <= 1) return Math.round(n * 100);
  return Math.max(0, Math.min(100, Math.round(n)));
}

export async function extractQuestionsFromPdfPage(params: {
  pageNumber: number;
  pageImageBuffer: Buffer;
  digitalText: string;
  grade: 7 | 8 | 9;
  autoGrade?: boolean;
  lesson: string;
  chapter: string;
  topic: string;
  curriculumCatalogPrompt?: string;
}): Promise<{
  pageHasQuestions: boolean;
  usedOcr: boolean;
  modelUsed: string;
  questions: PdfExtractedQuestionDraft[];
}> {
  const ai = getAiClient();
  const hasDigitalText = params.digitalText.trim().length >= 30;
  const base64Image = params.pageImageBuffer.toString('base64');

  const catalogBlock = params.curriculumCatalogPrompt
    ? `\nفهرست رسمی فصل‌های کتاب‌های درسی ریاضی (پایه‌های هفتم، هشتم و نهم) — فقط از همین عناوین دقیق برای chapter هر سؤال استفاده کن:\n${params.curriculumCatalogPrompt}\n`
    : '';

  const instruction = `تو یک سیستم دقیق استخراج سؤالات ریاضی و تشخیص هوشمند فصل از تصویر یک صفحه PDF هستی.
اطلاعات صفحه:
- شماره صفحه: ${params.pageNumber}
- ${params.autoGrade ? 'پایه تحصیلی فایل: تشخیص خودکار بین پایه‌های ۷، ۸ و ۹' : `پایه پیش‌فرض فایل: ${params.grade}`}
- درس: ${params.lesson || 'ریاضی'}
- فصل پیش‌فرض فایل: ${params.chapter ? params.chapter : 'نامشخص (برای هر سؤال به‌طور مستقل تشخیص بده)'}
- مبحث پیش‌فرض: ${params.topic || ''}
${catalogBlock}
${hasDigitalText ? `- متن دیجیتال استخراج‌شده از صفحه (ممکن است جهت فارسی یا کسرها به‌هم‌ریخته باشد؛ تصویر را مرجع اصلی قرار بده):\n${params.digitalText.slice(0, 6000)}` : '- این صفحه متن دیجیتال ندارد (اسکن‌شده یا تصویری است)؛ متن را مستقیماً از روی تصویر OCR کن.'}

قوانین بسیار مهم:
1. **فقط** سؤال‌هایی را استخراج کن که واقعاً در همین تصویر صفحه وجود دارند. هیچ سؤال جدیدی نساز یا حدس نزن.
2. اگر در صفحه سؤالی وجود ندارد (مثلاً جلد، فهرست، درسنامه خالص)، pageHasQuestions را false و questions را آرایه خالی برگردان.
3. تمام فرمول‌ها، کسرها، توان‌ها، رادیکال‌ها، اندیس‌ها، نامساوی‌ها، معادلات و نمادهای مجموعه را با قالب [[math:LATEX]] بنویس؛ مثلاً [[math:\\frac{3}{4}]] یا [[math:x^2 - 5x + 6 = 0]] یا [[math:\\sqrt{16}]] یا [[math:A \\cap B]] یا [[math:a_1 \\le b_2]].
4. **استخراج دقیق تصاویر، اشکال هندسی، نمودارها، محور اعداد، جدول‌ها و الگوهای تصویری (بسیار حیاتی):**
   - هر سؤالی که به شکل، نمودار، جدول ارزش مکانی، چوب کبریت، مثلث، دایره، محور مختصات، نمودار ون یا تصویر نیاز دارد، hasFigure را true بگذار.
   - تمام شکل‌های مربوط به همان سؤال را در آرایه figures ثبت کن (اگر یک سؤال چند شکل یا بخش‌های الف/ب با شکل جداگانه دارد، هر شکل را یک آیتم جدا در figures بگذار!).
   - برای هر آیتم figures:
     - description: توضیح دقیق فارسی شکل (مثلاً «جدول ارزش مکانی جمع دو عدد صحیح» یا «الگوی چوب کبریت شکل ۱ تا ۳»).
     - placement: جایگاه تصویر نسبت به متن سؤال (یکی از: "before", "after", "inline").
     - confidence: میزان اطمینان از تشخیص دقیق مرز شکل (عدد ۰ تا ۱۰۰).
     - x, y, w, h: مختصات نرمال‌شده دقیق کادر دور شکل روی تصویر صفحه (اعداد بین ۰ تا ۱۰۰۰، با مبدا گوشه بالا-چپ). حتماً کل شکل به همراه برچسب‌ها، اعداد کنار محور، رأس‌ها و کادر جدول را کامل در بر بگیرد تا هیچ بخشی بریده نشود؛ و متن سؤالات مجاور را داخل کادر نینداز. اگر جای دقیق شکل مطمئن نیست، x/y/w/h را ۰ بگذار و needsReview را true قرار بده.
5. **تشخیص هوشمند و مستقل فصل برای هر سؤال (بسیار حیاتی):**
   - اگر یک PDF شامل سؤال‌هایی از چند فصل یا چند پایه است، **هر سؤال را مستقل از بقیه سؤال‌ها و مستقل از کل فایل** دسته‌بندی کن.
   - تشخیص را بر اساس متن سؤال، مفاهیم ریاضی، فرمول‌ها، نمادها و محتوای شکل/جدول سؤال انجام بده.
   - detectedGrade: پایه دقیق کتاب درسی که سؤال به آن تعلق دارد (7 یا 8 یا 9).
   - chapter: عنوان **دقیق** یکی از فصل‌های فهرست بالا را بنویس (هرگز عناوین ترکیبی مثل «فصل ۱ و ۲» نساز).
   - chapterConfidence: عدد ۰ تا ۱۰۰ بیانگر اطمینان به انتخاب این فصل.
   - chapterReason: دلیل کوتاه فارسی (۱ جمله) چرا این فصل انتخاب شده است.
   - secondaryChapters: اگر سؤال هم‌زمان به فصل دیگری هم مرتبط است، آن‌ها را اینجا لیست کن.
   - needsChapterReview: اگر سؤال بین دو فصل/پایه مشترک یا مبهم است یا اطمینان زیر ۷۰ است، true بگذار.
6. اگر پاسخ صحیح یا راه‌حل در همین صفحه نوشته شده است، استخراج کن و answerExtractedFromSource را true بگذار؛ در غیر این صورت خالی بگذار و false قرار بده.
7. اگر هر بخشی از متن، عدد، فرمول، گزینه یا شکل ناخوانا، بریده‌شده یا مبهم است، needsReview را true قرار بده و دلیل دقیق را در uncertainReason بنویس.
8. نوع سؤال (type) فقط یکی از این مقادیر باشد: descriptive, mcq, fill_blank, true_false, calculation, diagram, matching.
9. سطح دشواری (difficulty) فقط یکی از این مقادیر باشد: easy, medium, hard.
10. در promptHtml **از هیچ تگ HTML** (مثل <p> یا <br> یا <div>) استفاده نکن؛ فقط متن ساده و در صورت نیاز خط جدید (\\n) بنویس. شماره سؤال و بارم را از ابتدای متن حذف کن و بارم را فقط در defaultPoints بگذار. اگر متن یک سؤال چندبخشی است، تمام بخش‌های آن (الف، ب، ج...) را کامل و به ترتیب نگه دار.`;

  let lastError: unknown;
  for (let attempt = 0; attempt < PDF_EXTRACTION_MODELS.length; attempt++) {
    const model = PDF_EXTRACTION_MODELS[attempt];
    try {
      const interaction = await withTimeout(
        ai.interactions.create({
          model,
          input: [
            {
              type: 'image',
              mime_type: 'image/png',
              data: base64Image,
            },
            {
              type: 'text',
              text: instruction,
            },
          ],
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                pageHasQuestions: { type: 'boolean' },
                questions: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      type: { type: 'string' },
                      difficulty: { type: 'string' },
                      detectedGrade: { type: 'integer' },
                      chapter: { type: 'string' },
                      topic: { type: 'string' },
                      chapterConfidence: { type: 'number' },
                      chapterReason: { type: 'string' },
                      needsChapterReview: { type: 'boolean' },
                      secondaryChapters: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            grade: { type: 'integer' },
                            chapter: { type: 'string' },
                            reason: { type: 'string' },
                          },
                          required: ['chapter'],
                        },
                      },
                      promptHtml: { type: 'string' },
                      options: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            label: { type: 'string' },
                            isCorrect: { type: 'boolean' },
                          },
                          required: ['label', 'isCorrect'],
                        },
                      },
                      correctAnswerText: { type: 'string' },
                      answerExtractedFromSource: { type: 'boolean' },
                      gradingRubric: { type: 'string' },
                      solutionExplanation: { type: 'string' },
                      defaultPoints: { type: 'number' },
                      hasFigure: { type: 'boolean' },
                      figureDescription: { type: 'string' },
                      figureX: { type: 'number' },
                      figureY: { type: 'number' },
                      figureW: { type: 'number' },
                      figureH: { type: 'number' },
                      figures: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            description: { type: 'string' },
                            placement: { type: 'string' },
                            confidence: { type: 'number' },
                            x: { type: 'number' },
                            y: { type: 'number' },
                            w: { type: 'number' },
                            h: { type: 'number' },
                          },
                          required: ['description', 'x', 'y', 'w', 'h'],
                        },
                      },
                      needsReview: { type: 'boolean' },
                      uncertainReason: { type: 'string' },
                    },
                    required: [
                      'type',
                      'difficulty',
                      'promptHtml',
                      'options',
                      'hasFigure',
                      'needsReview',
                      'uncertainReason',
                    ],
                  },
                },
              },
              required: ['pageHasQuestions', 'questions'],
            },
          },
        }),
        55000,
        model
      );

      const parsed = JSON.parse(interaction.output_text || '{"pageHasQuestions":false,"questions":[]}');
      const validTypes = new Set([
        'descriptive',
        'mcq',
        'fill_blank',
        'true_false',
        'calculation',
        'diagram',
        'matching',
      ]);
      const validDiffs = new Set(['easy', 'medium', 'hard']);

      const cleanPromptText = (raw: string): string =>
        raw
          .replace(/<\s*br\s*\/?\s*>/gi, '\n')
          .replace(/<\/\s*(p|div|li)\s*>/gi, '\n')
          .replace(/<\s*(p|div|li)(\s[^>]*)?>/gi, '')
          .replace(/<[^>]+>/g, '')
          .replace(/\n{3,}/g, '\n\n')
          .trim();

      const questions: PdfExtractedQuestionDraft[] = (parsed.questions || [])
        .map((q: Record<string, unknown>) => {
          const promptHtml = cleanPromptText(String(q.promptHtml || ''));
          if (!promptHtml) return null;

          // Collect figures from both the new figures[] array and legacy figureX/Y/W/H fields
          const parsedFigures: PdfExtractedFigure[] = [];
          if (Array.isArray(q.figures)) {
            for (const f of q.figures) {
              const obj = f as Record<string, unknown>;
              const placementRaw = String(obj.placement || 'after');
              const placement: 'before' | 'after' | 'inline' =
                placementRaw === 'before' || placementRaw === 'inline' ? placementRaw : 'after';
              parsedFigures.push({
                description: String(obj.description || q.figureDescription || '').trim(),
                placement,
                confidence: normalizeConfidence(obj.confidence) ?? 70,
                bbox: sanitizeBbox({ x: obj.x, y: obj.y, w: obj.w, h: obj.h }),
              });
            }
          }

          const legacyBbox = sanitizeBbox({
            x: q.figureX,
            y: q.figureY,
            w: q.figureW,
            h: q.figureH,
          });
          if (parsedFigures.length === 0 && (Boolean(q.hasFigure) || legacyBbox)) {
            parsedFigures.push({
              description: String(q.figureDescription || '').trim(),
              placement: 'after',
              confidence: legacyBbox ? 75 : 30,
              bbox: legacyBbox,
            });
          }

          const hasFigure = Boolean(q.hasFigure) || parsedFigures.length > 0;
          const primaryBbox = parsedFigures.find((f) => f.bbox)?.bbox ?? legacyBbox ?? null;
          const anyMissingBbox = hasFigure && parsedFigures.some((f) => !f.bbox);
          const anyLowConfFigure = hasFigure && parsedFigures.some((f) => f.confidence < 60);

          const rawGrade = Number(q.detectedGrade);
          const detectedGrade: 7 | 8 | 9 | null =
            rawGrade === 7 || rawGrade === 8 || rawGrade === 9 ? rawGrade : null;

          const chapterConfidence = normalizeConfidence(q.chapterConfidence);
          const secondaryChapters = Array.isArray(q.secondaryChapters)
            ? (q.secondaryChapters as Array<Record<string, unknown>>)
                .map((s) => ({
                  grade: Number(s.grade) === 7 || Number(s.grade) === 8 || Number(s.grade) === 9 ? Number(s.grade) : undefined,
                  chapter: String(s.chapter || '').trim(),
                  reason: String(s.reason || '').trim(),
                }))
                .filter((s) => s.chapter.length > 0)
            : [];

          const uncertainReasons: string[] = [];
          if (String(q.uncertainReason || '').trim()) {
            uncertainReasons.push(String(q.uncertainReason).trim());
          }
          if (hasFigure && (!primaryBbox || anyMissingBbox)) {
            uncertainReasons.push('شکل/جدول/نمودار شناسایی شد اما مختصات دقیق آن نامطمئن است؛ لطفاً با صفحه منبع بررسی کنید.');
          } else if (anyLowConfFigure) {
            uncertainReasons.push('تصویر استخراج‌شده دارای اطمینان تشخیص متوسط/پایین است؛ لطفاً کادر برش را بررسی کنید.');
          }

          return {
            type: (validTypes.has(String(q.type)) ? String(q.type) : hasFigure ? 'diagram' : 'descriptive') as SuggestedQuestionDraft['type'],
            difficulty: (validDiffs.has(String(q.difficulty)) ? String(q.difficulty) : 'medium') as SuggestedQuestionDraft['difficulty'],
            chapter: String(q.chapter || params.chapter || '').trim(),
            topic: String(q.topic || params.topic || '').trim(),
            promptHtml,
            options: Array.isArray(q.options)
              ? q.options
                  .map((o: unknown) => {
                    const obj = o as { label?: unknown; isCorrect?: unknown };
                    return { label: String(obj?.label || '').trim(), isCorrect: Boolean(obj?.isCorrect) };
                  })
                  .filter((o) => o.label.length > 0)
              : [],
            correctAnswerText: Boolean(q.answerExtractedFromSource)
              ? String(q.correctAnswerText || '').trim()
              : '',
            answerExtractedFromSource: Boolean(q.answerExtractedFromSource),
            gradingRubric: String(q.gradingRubric || '').trim(),
            solutionExplanation: Boolean(q.answerExtractedFromSource)
              ? String(q.solutionExplanation || '').trim()
              : '',
            defaultPoints: Math.max(0.25, Math.min(20, Number(q.defaultPoints) || 2)),
            hasFigure,
            figureDescription: String(q.figureDescription || parsedFigures[0]?.description || '').trim(),
            figureBbox: primaryBbox,
            figures: parsedFigures,
            needsReview: Boolean(q.needsReview) || anyMissingBbox || anyLowConfFigure,
            uncertainReason: uncertainReasons.join(' | '),
            rawPageNumber: params.pageNumber,
            detectedGrade,
            chapterConfidence,
            chapterReason: String(q.chapterReason || '').trim(),
            secondaryChapters,
            needsChapterReview: Boolean(q.needsChapterReview),
          };
        })
        .filter((x: PdfExtractedQuestionDraft | null): x is PdfExtractedQuestionDraft => x !== null);

      return {
        pageHasQuestions: Boolean(parsed.pageHasQuestions) && questions.length > 0,
        usedOcr: !hasDigitalText,
        modelUsed: model,
        questions,
      };
    } catch (err) {
      lastError = err;
      if (attempt < PDF_EXTRACTION_MODELS.length - 1 && isRetryableAiError(err)) {
        await new Promise((r) => setTimeout(r, 800));
        continue;
      }
      throw new Error(normalizeAiError(err));
    }
  }
  throw new Error(normalizeAiError(lastError));
}

export async function detectQuestionChapterWithAi(params: {
  promptText: string;
  optionsText?: string;
  figureDescription?: string;
  preferredGrade?: 7 | 8 | 9 | null;
  curriculumCatalogPrompt: string;
  imageBuffer?: Buffer | null;
  imageMimeType?: string;
}): Promise<{
  detectedGrade: 7 | 8 | 9 | null;
  detectedChapter: string;
  topic: string;
  confidence: number | null;
  reason: string;
  needsChapterReview: boolean;
  secondaryChapters: Array<{ grade?: number; chapter?: string; reason?: string }>;
}> {
  const ai = getAiClient();
  const prompt = `تو یک متخصص کتاب‌های درسی ریاضی دوره اول متوسطه ایران (پایه‌های هفتم، هشتم و نهم) هستی.
لطفاً **فقط برای همین یک سؤال**، پایه، فصل و مبحث دقیق آن را از روی متن، فرمول‌ها، نمادها و (در صورت وجود) تصویر آن تشخیص بده.

فهرست واقعی فصل‌های کتاب درسی (فقط از همین عناوین دقیق استفاده کن):
${params.curriculumCatalogPrompt}

${params.preferredGrade ? `پایه پیشنهادی معلم: ${params.preferredGrade} (اگر سؤال واقعاً مربوط به پایه دیگری است، پایه واقعی را اعلام کن).` : 'پایه مشخص نشده؛ پایه واقعی را از میان 7، 8 یا 9 تشخیص بده.'}

متن سؤال:
${params.promptText}
${params.optionsText ? `\nگزینه‌ها:\n${params.optionsText}` : ''}
${params.figureDescription ? `\nتوضیح شکل/تصویر:\n${params.figureDescription}` : ''}

اگر سؤال هم‌زمان به چند فصل مرتبط است یا تشخیص قطعی نیست، needsChapterReview را true قرار بده و فصل‌های مرتبط دیگر را در secondaryChapters بنویس.`;

  const inputBlocks: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; mime_type: string; data: string }
  > = [];
  if (params.imageBuffer && params.imageBuffer.length > 0) {
    inputBlocks.push({
      type: 'image',
      mime_type: params.imageMimeType || 'image/png',
      data: params.imageBuffer.toString('base64'),
    });
  }
  inputBlocks.push({ type: 'text', text: prompt });

  let lastError: unknown;
  for (let attempt = 0; attempt < PDF_EXTRACTION_MODELS.length; attempt++) {
    const model = PDF_EXTRACTION_MODELS[attempt];
    try {
      const interaction = await withTimeout(
        ai.interactions.create({
          model,
          input: inputBlocks,
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                detectedGrade: { type: 'integer' },
                chapter: { type: 'string' },
                topic: { type: 'string' },
                confidence: { type: 'number' },
                reason: { type: 'string' },
                needsChapterReview: { type: 'boolean' },
                secondaryChapters: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      grade: { type: 'integer' },
                      chapter: { type: 'string' },
                      reason: { type: 'string' },
                    },
                    required: ['chapter'],
                  },
                },
              },
              required: ['detectedGrade', 'chapter', 'confidence', 'reason', 'needsChapterReview'],
            },
          },
        }),
        30000,
        model
      );
      const parsed = JSON.parse(interaction.output_text || '{}');
      const g = Number(parsed.detectedGrade);
      return {
        detectedGrade: g === 7 || g === 8 || g === 9 ? g : null,
        detectedChapter: String(parsed.chapter || '').trim(),
        topic: String(parsed.topic || '').trim(),
        confidence: normalizeConfidence(parsed.confidence),
        reason: String(parsed.reason || '').trim(),
        needsChapterReview: Boolean(parsed.needsChapterReview),
        secondaryChapters: Array.isArray(parsed.secondaryChapters) ? parsed.secondaryChapters : [],
      };
    } catch (err) {
      lastError = err;
      if (attempt < PDF_EXTRACTION_MODELS.length - 1 && isRetryableAiError(err)) {
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }
      throw new Error(normalizeAiError(err));
    }
  }
  throw new Error(normalizeAiError(lastError));
}

export interface ParsedExamRequest {
  title: string;
  grade: 7 | 8 | 9;
  grades: Array<7 | 8 | 9>;
  chapters: string[];
  topics: string[];
  totalQuestions: number;
  totalPoints: number;
  durationMinutes: number;
  examKind: 'continuous' | 'term1' | 'term2' | 'custom';
  difficultyRatios: { easy: number; medium: number; hard: number };
  difficultyCounts: { easy?: number; medium?: number; hard?: number } | null;
  typeQuotas: Partial<
    Record<'descriptive' | 'mcq' | 'fill_blank' | 'true_false' | 'calculation' | 'diagram' | 'matching', number>
  >;
  chapterQuotaMode: 'count' | 'percent' | 'auto';
  weakTopicsOnly: boolean;
  taughtTopicsOnly: boolean;
  defaultsApplied: string[];
  missingClarification: string | null;
  parsedBy: 'ai_hybrid' | 'deterministic';
}

function toEnglishDigits(input: string): string {
  return input
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 1776))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 1632));
}

function normalizePersianSimple(input: string): string {
  return toEnglishDigits(input)
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ی')
    .replace(/[ۀأإآ]/g, 'ا')
    .replace(/\u200c/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const PERSIAN_NUMBER_WORDS: Record<string, number> = {
  یک: 1,
  یه: 1,
  دو: 2,
  سه: 3,
  چهار: 4,
  پنج: 5,
  شش: 6,
  شیش: 6,
  هفت: 7,
  هشت: 8,
  نه: 9,
  ده: 10,
  دوازده: 12,
  پانزده: 15,
  بیست: 20,
  سی: 30,
  چهل: 40,
  پنجاه: 50,
  شصت: 60,
  نود: 90,
};

function parsePersianNumberToken(token: string): number | null {
  const norm = normalizePersianSimple(token);
  if (/^\d+$/.test(norm)) return Number(norm);
  return PERSIAN_NUMBER_WORDS[norm] ?? null;
}

function parseChapterNumbers(textNorm: string): number[] {
  const nums = new Set<number>();
  // Patterns like: "فصل 1 و 4", "فصل های 2، 3 و 5", "فصول 1 و 2 و 6"
  const groupRegex = /(?:فصل(?:\s*های|\s*ها)?|فصول)\s+([0-9و،,\s\-تایکدوسهچهارپنجششیشافت]+)/g;
  let m: RegExpExecArray | null;
  while ((m = groupRegex.exec(textNorm)) !== null) {
    const seg = m[1];
    // Handle range "1 تا 3"
    const rangeMatch = seg.match(/(\d+)\s*تا\s*(\d+)/);
    if (rangeMatch) {
      const a = Number(rangeMatch[1]);
      const b = Number(rangeMatch[2]);
      if (a >= 1 && b >= a && b <= 12) {
        for (let i = a; i <= b; i++) nums.add(i);
      }
    }
    const digitMatches = seg.match(/\b([1-9]|1[0-2])\b/g) || [];
    for (const d of digitMatches) {
      const val = Number(d);
      if (val >= 1 && val <= 12) nums.add(val);
    }
    for (const [word, val] of Object.entries(PERSIAN_NUMBER_WORDS)) {
      if (val >= 1 && val <= 9 && new RegExp(`(?:^|\\s|و|،|,)${word}(?:$|\\s|و|،|,)`).test(seg)) {
        nums.add(val);
      }
    }
  }
  return Array.from(nums).sort((a, b) => a - b);
}

export function deterministicParseExamRequest(params: {
  text: string;
  chapters: Array<{ grade: number; chapterOrder: number; title: string; topics?: string[] }>;
  taughtChapters?: Array<{ grade: number; chapter: string }>;
  hasWeakTopicsData?: boolean;
  defaultGrade?: 7 | 8 | 9;
}): ParsedExamRequest {
  const raw = params.text.trim();
  const norm = normalizePersianSimple(raw);
  const defaultsApplied: string[] = [];

  // 1. Grades
  const detectedGrades = new Set<7 | 8 | 9>();
  if (/(?:پایه|کلاس|ریاضی|سال)?\s*(?:هفتم|7(?![0-9]))/.test(norm) && /هفتم|پایه\s*7|کلاس\s*7|ریاضی\s*7/.test(norm)) {
    detectedGrades.add(7);
  }
  if (/هشتم|پایه\s*8|کلاس\s*8|ریاضی\s*8/.test(norm)) {
    detectedGrades.add(8);
  }
  if (/نهم|پایه\s*9|کلاس\s*9|ریاضی\s*9/.test(norm)) {
    detectedGrades.add(9);
  }
  const gradeExplicit = detectedGrades.size > 0;
  let grades: Array<7 | 8 | 9> = Array.from(detectedGrades).sort() as Array<7 | 8 | 9>;
  if (grades.length === 0) {
    grades = [params.defaultGrade || 7];
    defaultsApplied.push(`پایه به‌صورت پیش‌فرض «${grades[0] === 7 ? 'هفتم' : grades[0] === 8 ? 'هشتم' : 'نهم'}» انتخاب شد.`);
  }
  const primaryGrade = grades[0];

  // 2. Weak topics & taught topics intent
  const weakTopicsOnly = /(?:نقطه|نقاط)\s*ضعف|ضعیف|اشکالات|مباحث\s*ضعیف|تقویتی|جبرانی/.test(norm);
  const taughtTopicsOnly = /مباحث\s*تدریس\s*شده|فصل\s*های\s*تدریس\s*شده|تا\s*اینجا\s*درس\s*داد|درس\s*داده\s*شده/.test(norm);
  const wholeBook = /کل\s*کتاب|تمام\s*فصل|همه\s*فصل|جامع|نوبت\s*دوم|ترم\s*دوم/.test(norm);

  // 3. Exam kind
  let examKind: ParsedExamRequest['examKind'] = 'custom';
  if (/نوبت\s*اول|ترم\s*اول|دی\s*ماه/.test(norm)) examKind = 'term1';
  else if (/نوبت\s*دوم|ترم\s*دوم|خرداد/.test(norm)) examKind = 'term2';
  else if (/مستمر|کلاسی|کوئیز|کوییز/.test(norm)) examKind = 'continuous';

  // 4. Match chapters by explicit number OR title keyword match
  const matchedChapters = new Set<string>();
  const matchedTopics = new Set<string>();
  const chapterNums = parseChapterNumbers(norm);

  const candidateChapters = params.chapters.filter((c) => grades.includes(c.grade as 7 | 8 | 9));
  for (const num of chapterNums) {
    for (const ch of candidateChapters) {
      if (ch.chapterOrder === num) {
        matchedChapters.add(ch.title);
      }
    }
  }

  // Title keyword match across candidate chapters (also infer grade if grade wasn't explicit)
  const searchPool = gradeExplicit ? candidateChapters : params.chapters;
  const inferredGradesFromTitle = new Set<7 | 8 | 9>();
  for (const ch of searchPool) {
    const cleanTitle = normalizePersianSimple(ch.title.replace(/^فصل\s*[۰-۹0-9]+\s*[:\-–]\s*/, ''));
    if (cleanTitle.length >= 3 && norm.includes(cleanTitle)) {
      matchedChapters.add(ch.title);
      inferredGradesFromTitle.add(ch.grade as 7 | 8 | 9);
    } else {
      // Significant multi-char words inside chapter title (e.g., "مجموعه", "توان", "گویا", "معادله", "بردار")
      const parts = cleanTitle.split(/\s+/).filter((w) => w.length >= 4 && !['اعداد', 'عددهای', 'عبارت', 'های', 'استدلال', 'مسئله'].includes(w));
      if (parts.some((w) => norm.includes(w))) {
        matchedChapters.add(ch.title);
        inferredGradesFromTitle.add(ch.grade as 7 | 8 | 9);
      }
    }
    if (Array.isArray(ch.topics)) {
      for (const tp of ch.topics) {
        const tpNorm = normalizePersianSimple(tp);
        if (tpNorm.length >= 3 && norm.includes(tpNorm)) {
          matchedTopics.add(tp);
          matchedChapters.add(ch.title);
          inferredGradesFromTitle.add(ch.grade as 7 | 8 | 9);
        }
      }
    }
  }

  // If user didn't explicitly state grade, adopt grade(s) matched from chapter/topic titles
  if (!gradeExplicit && inferredGradesFromTitle.size > 0) {
    grades = Array.from(inferredGradesFromTitle).sort() as Array<7 | 8 | 9>;
  }

  if (taughtTopicsOnly && matchedChapters.size === 0 && params.taughtChapters && params.taughtChapters.length > 0) {
    for (const tc of params.taughtChapters) {
      if (grades.includes(tc.grade as 7 | 8 | 9)) {
        matchedChapters.add(tc.chapter);
      }
    }
  }

  if (wholeBook && matchedChapters.size === 0) {
    for (const ch of candidateChapters) {
      matchedChapters.add(ch.title);
    }
  } else if (examKind === 'term1' && matchedChapters.size === 0) {
    const half = Math.ceil(candidateChapters.length / 2);
    candidateChapters.slice(0, half).forEach((ch) => matchedChapters.add(ch.title));
  }

  // 5. Explicit difficulty counts (e.g., "5 آسان، 5 متوسط، 2 دشوار")
  const difficultyCounts: { easy?: number; medium?: number; hard?: number } = {};
  const easyMatch = norm.match(/(\d+|یک|دو|سه|چهار|پنج|شش|شیش|هفت|هشت|نه|ده|دوازده|پانزده)\s*(?:سوال\s*)?(?:آسان|اسان|ساده)/);
  const medMatch = norm.match(/(\d+|یک|دو|سه|چهار|پنج|شش|شیش|هفت|هشت|نه|ده|دوازده|پانزده)\s*(?:سوال\s*)?(?:متوسط|معمولی)/);
  const hardMatch = norm.match(/(\d+|یک|دو|سه|چهار|پنج|شش|شیش|هفت|هشت|نه|ده|دوازده|پانزده)\s*(?:سوال\s*)?(?:دشوار|سخت|چالشی)/);
  if (easyMatch) {
    const v = parsePersianNumberToken(easyMatch[1]);
    if (v && v > 0) difficultyCounts.easy = v;
  }
  if (medMatch) {
    const v = parsePersianNumberToken(medMatch[1]);
    if (v && v > 0) difficultyCounts.medium = v;
  }
  if (hardMatch) {
    const v = parsePersianNumberToken(hardMatch[1]);
    if (v && v > 0) difficultyCounts.hard = v;
  }
  const hasDiffCounts = Object.keys(difficultyCounts).length > 0;
  const diffCountsSum =
    (difficultyCounts.easy || 0) + (difficultyCounts.medium || 0) + (difficultyCounts.hard || 0);

  // 6. Total questions
  let totalQuestions = 0;
  const qCountMatch = norm.match(/(\d+)\s*(?:سوال|تا\s*سوال|پرسش|مورد)(?!\s*(?:آسان|اسان|ساده|متوسط|معمولی|دشوار|سخت|چالشی))/);
  if (qCountMatch) {
    totalQuestions = Math.max(1, Math.min(100, Number(qCountMatch[1])));
  } else if (diffCountsSum > 0) {
    totalQuestions = diffCountsSum;
  } else {
    const wordQMatch = norm.match(/(یک|دو|سه|چهار|پنج|شش|شیش|هفت|هشت|نه|ده|دوازده|پانزده|بیست)\s*(?:سوال|تا\s*سوال|پرسش)/);
    if (wordQMatch) {
      totalQuestions = PERSIAN_NUMBER_WORDS[wordQMatch[1]] || 0;
    }
  }
  if (diffCountsSum > totalQuestions) {
    totalQuestions = diffCountsSum;
  }
  if (totalQuestions <= 0) {
    totalQuestions = examKind === 'continuous' ? 6 : examKind === 'term1' || examKind === 'term2' ? 14 : 8;
    defaultsApplied.push(`تعداد سؤال به‌صورت پیش‌فرض ${totalQuestions} عدد در نظر گرفته شد.`);
  }

  // 7. Total points (e.g., "۲۰ نمره" or "بارم 15")
  let totalPoints = 20;
  const ptsMatch =
    norm.match(/(\d+(?:[./]\d+)?)\s*(?:نمره|امتیاز|بارم)/) ||
    norm.match(/(?:بارم|نمره\s*کل|از)\s*(\d+(?:[./]\d+)?)/);
  if (ptsMatch) {
    const val = Number(ptsMatch[1].replace('/', '.'));
    if (val >= 0.5 && val <= 200) totalPoints = val;
  } else {
    totalPoints = examKind === 'continuous' ? 10 : 20;
    defaultsApplied.push(`بارم کل به‌صورت پیش‌فرض ${totalPoints} نمره تنظیم شد.`);
  }

  // 8. Duration (e.g., "۴۵ دقیقه" or "یک ساعت")
  let durationMinutes = 0;
  const durMatch = norm.match(/(\d+)\s*(?:دقیقه|دقیقه\s*ای|مین)/);
  if (durMatch) {
    durationMinutes = Math.max(5, Math.min(300, Number(durMatch[1])));
  } else if (/یک\s*ساعت\s*و\s*نیم|۱\.۵\s*ساعت|1\.5\s*ساعت/.test(norm)) {
    durationMinutes = 90;
  } else if (/یک\s*ساعت|1\s*ساعت/.test(norm)) {
    durationMinutes = 60;
  } else if (/نیم\s*ساعت/.test(norm)) {
    durationMinutes = 30;
  }
  if (durationMinutes <= 0) {
    durationMinutes = Math.max(15, Math.min(120, Math.round(totalQuestions * 4.5 / 5) * 5));
    defaultsApplied.push(`زمان پیشنهادی ${durationMinutes} دقیقه بر اساس تعداد سؤالات محاسبه شد.`);
  }

  // 9. Type quotas
  const typeQuotas: ParsedExamRequest['typeQuotas'] = {};
  const typePatterns: Array<[keyof ParsedExamRequest['typeQuotas'], RegExp]> = [
    ['mcq', /(\d+)?\s*(?:تا\s*)?(?:سوال\s*)?(?:تستی|چهارگزینه|چهار\s*گزینه)/],
    ['descriptive', /(\d+)?\s*(?:تا\s*)?(?:سوال\s*)?(?:تشریحی)/],
    ['true_false', /(\d+)?\s*(?:تا\s*)?(?:سوال\s*)?(?:صحیح\s*و\s*غلط|درست\s*و\s*نادرست|درست\s*نادرست)/],
    ['fill_blank', /(\d+)?\s*(?:تا\s*)?(?:سوال\s*)?(?:جای\s*خالی)/],
    ['calculation', /(\d+)?\s*(?:تا\s*)?(?:سوال\s*)?(?:محاسباتی|مسئله)/],
    ['diagram', /(\d+)?\s*(?:تا\s*)?(?:سوال\s*)?(?:نموداری|تصویری|هندسی\s*با\s*شکل)/],
    ['matching', /(\d+)?\s*(?:تا\s*)?(?:سوال\s*)?(?:وصل\s*کردنی|تطبیقی)/],
  ];
  const explicitTypesMentioned: Array<keyof ParsedExamRequest['typeQuotas']> = [];
  for (const [tKey, regex] of typePatterns) {
    const m = norm.match(regex);
    if (m) {
      explicitTypesMentioned.push(tKey);
      if (m[1]) {
        const cnt = Number(m[1]);
        if (cnt > 0 && cnt <= totalQuestions) {
          typeQuotas[tKey] = cnt;
        }
      }
    }
  }
  // If user requested only one type without specifying count (e.g., "آزمون تستی از فصل ۱")
  if (explicitTypesMentioned.length === 1 && Object.keys(typeQuotas).length === 0) {
    typeQuotas[explicitTypesMentioned[0]] = totalQuestions;
  }

  // 10. Difficulty ratios
  let difficultyRatios = { easy: 30, medium: 50, hard: 20 };
  if (hasDiffCounts && diffCountsSum > 0) {
    difficultyRatios = {
      easy: Math.round(((difficultyCounts.easy || 0) / diffCountsSum) * 100),
      medium: Math.round(((difficultyCounts.medium || 0) / diffCountsSum) * 100),
      hard: Math.round(((difficultyCounts.hard || 0) / diffCountsSum) * 100),
    };
  } else if (/فقط\s*(?:ساده|آسان|اسان)|خیلی\s*آسان/.test(norm)) {
    difficultyRatios = { easy: 80, medium: 20, hard: 0 };
  } else if (/سخت|دشوار|چالشی|المپیاد|پیشرفته/.test(norm) && !easyMatch && !medMatch) {
    difficultyRatios = { easy: 10, medium: 40, hard: 50 };
  } else if (/متوازن|استاندارد/.test(norm)) {
    difficultyRatios = { easy: 30, medium: 50, hard: 20 };
  }

  // 11. Build clean Persian title
  const gradeWord = grades.length > 1 ? `پایه‌های ${grades.map((g) => (g === 7 ? 'هفتم' : g === 8 ? 'هشتم' : 'نهم')).join(' و ')}` : grades[0] === 7 ? 'هفتم' : grades[0] === 8 ? 'هشتم' : 'نهم';
  const chaptersArr = Array.from(matchedChapters);
  let titleScope = 'جامع';
  if (weakTopicsOnly) titleScope = 'تقویتی نقاط ضعف';
  else if (taughtTopicsOnly) titleScope = 'مباحث تدریس‌شده';
  else if (chaptersArr.length === 1) titleScope = chaptersArr[0];
  else if (chaptersArr.length === 2) titleScope = `${chaptersArr[0].split(':')[0]} و ${chaptersArr[1].split(':')[0]}`;
  else if (chaptersArr.length > 2) titleScope = `ترکیبی (${chaptersArr.length} فصل)`;
  const kindPrefix = examKind === 'term1' ? 'آزمون نوبت اول' : examKind === 'term2' ? 'آزمون نوبت دوم' : examKind === 'continuous' ? 'آزمون مستمر' : 'آزمون ریاضی';
  const title = `${kindPrefix} ${gradeWord} — ${titleScope}`;

  // Ask at most ONE short clarifying question only if truly ambiguous (no chapters, no grade, no wholeBook/weak/taught)
  let missingClarification: string | null = null;
  if (weakTopicsOnly && !params.hasWeakTopicsData) {
    missingClarification =
      'هنوز نمره تصحیح‌شده‌ای در سامانه ثبت نشده تا نقاط ضعف واقعی شناسایی شوند. مایلید از کدام فصل‌ها آزمون بسازم؟';
  } else if (!gradeExplicit && chaptersArr.length === 0 && !wholeBook && !taughtTopicsOnly) {
    missingClarification = 'برای کدام پایه و کدام فصل یا مبحث می‌خواهید آزمون ساخته شود؟';
  }

  return {
    title,
    grade: primaryGrade,
    grades,
    chapters: chaptersArr,
    topics: Array.from(matchedTopics),
    totalQuestions,
    totalPoints,
    durationMinutes,
    examKind,
    difficultyRatios,
    difficultyCounts: hasDiffCounts ? difficultyCounts : null,
    typeQuotas,
    chapterQuotaMode: 'auto',
    weakTopicsOnly,
    taughtTopicsOnly,
    defaultsApplied,
    missingClarification,
    parsedBy: 'deterministic',
  };
}

export async function parseNaturalLanguageExamRequest(params: {
  text: string;
  chapters: Array<{ grade: number; chapterOrder: number; title: string; topics?: string[] }>;
  taughtChapters?: Array<{ grade: number; chapter: string }>;
  hasWeakTopicsData?: boolean;
  defaultGrade?: 7 | 8 | 9;
}): Promise<ParsedExamRequest> {
  const base = deterministicParseExamRequest(params);
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return base;
  }

  try {
    const ai = getAiClient();
    const catalogLines = params.chapters
      .map((c) => `پایه ${c.grade}: ${c.title}`)
      .join('\n');

    const prompt = `تو دستیار هوشمند تحلیل درخواست معلم ریاضی (پایه‌های هفتم، هشتم، نهم ایران) هستی.
درخواست معلم را تحلیل کن و فقط یک JSON دقیق برگردان.

فهرست واقعی فصل‌های کتاب درسی (فقط از همین عناوین دقیق استفاده کن):
${catalogLines}

درخواست معلم:
«${params.text}»

قواعد:
- اگر معلم فقط یک پایه را نام برد یا از نام فصل مشخص شد، grades را دقیق بگذار. فقط اگر صریحاً چند پایه خواست، چند مقدار در grades بگذار.
- اگر معلم نام فصل یا مبحثی را گفت، دقیق‌ترین عنوان از فهرست بالا را در chapters بگذار.
- اگر عددی برای تعداد سؤال، بارم یا زمان نگفته بود، مقدار پیش‌فرض معقول بگذار و در defaultsApplied بنویس.
- فقط در صورتی که درخواست واقعاً نامشخص است (مثلاً نه پایه و نه فصل/مبحث مشخص نیست)، یک سؤال کوتاه در missingClarification بنویس؛ در غیر این صورت null بگذار.`;

    const interaction = await withTimeout(
      ai.interactions.create({
        model: 'gemini-3.5-flash-lite',
        input: prompt,
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              grades: { type: 'array', items: { type: 'integer' } },
              chapters: { type: 'array', items: { type: 'string' } },
              topics: { type: 'array', items: { type: 'string' } },
              totalQuestions: { type: 'integer' },
              totalPoints: { type: 'number' },
              durationMinutes: { type: 'integer' },
              examKind: { type: 'string' },
              difficultyCounts: {
                type: 'object',
                properties: {
                  easy: { type: 'integer' },
                  medium: { type: 'integer' },
                  hard: { type: 'integer' },
                },
              },
              weakTopicsOnly: { type: 'boolean' },
              taughtTopicsOnly: { type: 'boolean' },
              defaultsApplied: { type: 'array', items: { type: 'string' } },
              missingClarification: { type: 'string' },
            },
            required: ['grades', 'chapters', 'totalQuestions', 'totalPoints', 'durationMinutes'],
          },
        },
      }),
      12000,
      'gemini-3.5-flash-lite'
    );

    const parsed = JSON.parse(interaction.output_text || '{}') as Record<string, unknown>;
    const validGrades = Array.isArray(parsed.grades)
      ? (Array.from(new Set(parsed.grades.map(Number).filter((g) => g === 7 || g === 8 || g === 9))) as Array<7 | 8 | 9>)
      : [];
    const grades: Array<7 | 8 | 9> = validGrades.length > 0 ? validGrades : base.grades;

    // Ground chapters strictly against real DB catalog titles
    const validChapterSet = new Set(params.chapters.map((c) => c.title));
    const groundedChapters = Array.isArray(parsed.chapters)
      ? parsed.chapters.map(String).filter((t) => validChapterSet.has(t))
      : [];
    const finalChapters =
      groundedChapters.length > 0
        ? Array.from(new Set(groundedChapters))
        : base.chapters;

    const dc = parsed.difficultyCounts as Record<string, unknown> | undefined;
    const aiDiffCounts =
      dc && (Number(dc.easy) > 0 || Number(dc.medium) > 0 || Number(dc.hard) > 0)
        ? {
            ...(Number(dc.easy) > 0 ? { easy: Number(dc.easy) } : {}),
            ...(Number(dc.medium) > 0 ? { medium: Number(dc.medium) } : {}),
            ...(Number(dc.hard) > 0 ? { hard: Number(dc.hard) } : {}),
          }
        : base.difficultyCounts;

    const rawKind = String(parsed.examKind || base.examKind);
    const examKind: ParsedExamRequest['examKind'] =
      rawKind === 'continuous' || rawKind === 'term1' || rawKind === 'term2' || rawKind === 'custom'
        ? rawKind
        : base.examKind;

    const weakTopicsOnly = Boolean(parsed.weakTopicsOnly) || base.weakTopicsOnly;
    const taughtTopicsOnly = Boolean(parsed.taughtTopicsOnly) || base.taughtTopicsOnly;

    let missingClarification: string | null = null;
    if (weakTopicsOnly && !params.hasWeakTopicsData) {
      missingClarification = base.missingClarification;
    } else if (finalChapters.length === 0 && typeof parsed.missingClarification === 'string' && parsed.missingClarification.trim()) {
      missingClarification = parsed.missingClarification.trim();
    } else if (finalChapters.length === 0 && base.missingClarification) {
      missingClarification = base.missingClarification;
    }

    const totalQuestions = Math.max(
      1,
      Math.min(100, Number(parsed.totalQuestions) || base.totalQuestions)
    );
    const totalPoints = Math.max(
      0.5,
      Math.min(200, Number(parsed.totalPoints) || base.totalPoints)
    );
    const durationMinutes = Math.max(
      5,
      Math.min(300, Number(parsed.durationMinutes) || base.durationMinutes)
    );

    const dcSum =
      (aiDiffCounts?.easy || 0) + (aiDiffCounts?.medium || 0) + (aiDiffCounts?.hard || 0);
    const difficultyRatios =
      dcSum > 0
        ? {
            easy: Math.round(((aiDiffCounts?.easy || 0) / dcSum) * 100),
            medium: Math.round(((aiDiffCounts?.medium || 0) / dcSum) * 100),
            hard: Math.round(((aiDiffCounts?.hard || 0) / dcSum) * 100),
          }
        : base.difficultyRatios;

    return {
      title: String(parsed.title || '').trim() || base.title,
      grade: grades[0],
      grades,
      chapters: finalChapters,
      topics:
        Array.isArray(parsed.topics) && parsed.topics.length > 0
          ? parsed.topics.map(String).filter((t) => t.trim().length > 0)
          : base.topics,
      totalQuestions,
      totalPoints,
      durationMinutes,
      examKind,
      difficultyRatios,
      difficultyCounts: aiDiffCounts,
      typeQuotas: base.typeQuotas,
      chapterQuotaMode: 'auto',
      weakTopicsOnly,
      taughtTopicsOnly,
      defaultsApplied:
        Array.isArray(parsed.defaultsApplied) && parsed.defaultsApplied.length > 0
          ? parsed.defaultsApplied.map(String)
          : base.defaultsApplied,
      missingClarification,
      parsedBy: 'ai_hybrid',
    };
  } catch {
    return base;
  }
}
