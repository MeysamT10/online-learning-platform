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

  try {
    const interaction = await ai.interactions.create({
      model: 'gemini-4-hydrogen',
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
    });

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
      defaultPoints: Number(q.defaultPoints) || 2,
      needsReview: true,
    }));
  } catch (err) {
    throw new Error(normalizeAiError(err));
  }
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

export interface PdfExtractedQuestionDraft extends SuggestedQuestionDraft {
  hasFigure: boolean;
  figureDescription: string;
  figureBbox: { x: number; y: number; w: number; h: number } | null;
  answerExtractedFromSource: boolean;
  rawPageNumber: number;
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

export async function extractQuestionsFromPdfPage(params: {
  pageNumber: number;
  pageImageBuffer: Buffer;
  digitalText: string;
  grade: 7 | 8 | 9;
  lesson: string;
  chapter: string;
  topic: string;
}): Promise<{
  pageHasQuestions: boolean;
  usedOcr: boolean;
  modelUsed: string;
  questions: PdfExtractedQuestionDraft[];
}> {
  const ai = getAiClient();
  const hasDigitalText = params.digitalText.trim().length >= 30;
  const base64Image = params.pageImageBuffer.toString('base64');

  const instruction = `تو یک سیستم دقیق استخراج سؤالات ریاضی از تصویر یک صفحه PDF هستی.
اطلاعات صفحه:
- شماره صفحه: ${params.pageNumber}
- پایه تحصیلی: ${params.grade}
- درس: ${params.lesson || 'ریاضی'}
- فصل پیش‌فرض: ${params.chapter || 'نامشخص'}
- مبحث پیش‌فرض: ${params.topic || ''}
${hasDigitalText ? `- متن دیجیتال استخراج‌شده از صفحه (ممکن است جهت فارسی یا کسرها به‌هم‌ریخته باشد؛ تصویر را مرجع اصلی قرار بده):\n${params.digitalText.slice(0, 6000)}` : '- این صفحه متن دیجیتال ندارد (اسکن‌شده یا تصویری است)؛ متن را مستقیماً از روی تصویر OCR کن.'}

قوانین بسیار مهم:
1. **فقط** سؤال‌هایی را استخراج کن که واقعاً در همین تصویر صفحه وجود دارند. هیچ سؤال جدیدی نساز یا حدس نزن.
2. اگر در صفحه سؤالی وجود ندارد (مثلاً جلد، فهرست، درسنامه خالص)، pageHasQuestions را false و questions را آرایه خالی برگردان.
3. تمام فرمول‌ها، کسرها، توان‌ها، رادیکال‌ها، اندیس‌ها، نامساوی‌ها، معادلات و نمادهای مجموعه را با قالب [[math:LATEX]] بنویس؛ مثلاً [[math:\\frac{3}{4}]] یا [[math:x^2 - 5x + 6 = 0]] یا [[math:\\sqrt{16}]] یا [[math:A \\cap B]] یا [[math:a_1 \\le b_2]].
4. اگر سؤال دارای شکل هندسی، نمودار، جدول یا محور مختصات است:
   - hasFigure را true بگذار.
   - figureDescription را مختصر توضیح بده.
   - در figureBbox مختصات نرمال‌شده (اعداد بین 0 تا 1000 به‌صورت {figureX, figureY, figureW, figureH}) محل دقیق شکل را روی تصویر بنویس. اگر مطمئن نیستی، صفر بگذار و needsReview را true قرار بده.
5. اگر پاسخ صحیح یا راه‌حل در همین صفحه نوشته شده است، استخراج کن و answerExtractedFromSource را true بگذار؛ اگر پاسخ در صفحه نیست، آن را خالی بگذار و answerExtractedFromSource را false بگذار (پاسخ را خودت اختراع نکن).
6. اگر هر بخشی از متن، عدد، فرمول، گزینه یا شکل ناخوانا، بریده‌شده یا مبهم است، needsReview را true قرار بده و دلیل دقیق را در uncertainReason بنویس.
7. نوع سؤال (type) فقط یکی از این مقادیر باشد: descriptive, mcq, fill_blank, true_false, calculation, diagram, matching.
8. سطح دشواری (difficulty) فقط یکی از این مقادیر باشد: easy, medium, hard.
9. در فیلد chapter اگر در متن صفحه عنوان فصل مشخص نیست، همان «${params.chapter || 'تعیین‌نشده'}» را قرار بده.
10. در promptHtml **از هیچ تگ HTML** (مثل <p> یا <br> یا <div>) استفاده نکن؛ فقط متن ساده و در صورت نیاز خط جدید (\\n) بنویس. شماره سؤال و متن بارم (مثل «۴)» یا «(۲.۵ نمره)») را از ابتدای متن سؤال حذف کن و بارم را فقط در فیلد defaultPoints بگذار.`;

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
        45000,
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
          const hasFigure = Boolean(q.hasFigure);
          const fx = Number(q.figureX);
          const fy = Number(q.figureY);
          const fw = Number(q.figureW);
          const fh = Number(q.figureH);
          const validBbox =
            hasFigure &&
            Number.isFinite(fx) &&
            Number.isFinite(fy) &&
            Number.isFinite(fw) &&
            Number.isFinite(fh) &&
            fw > 20 &&
            fh > 20 &&
            fx >= 0 &&
            fy >= 0 &&
            fx + fw <= 1020 &&
            fy + fh <= 1020
              ? {
                  x: Math.max(0, Math.min(999, fx)),
                  y: Math.max(0, Math.min(999, fy)),
                  w: Math.max(20, Math.min(1000, fw)),
                  h: Math.max(20, Math.min(1000, fh)),
                }
              : null;

          return {
            type: (validTypes.has(String(q.type)) ? String(q.type) : hasFigure ? 'diagram' : 'descriptive') as SuggestedQuestionDraft['type'],
            difficulty: (validDiffs.has(String(q.difficulty)) ? String(q.difficulty) : 'medium') as SuggestedQuestionDraft['difficulty'],
            chapter: String(q.chapter || params.chapter || 'فصل نامشخص').trim(),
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
            figureDescription: String(q.figureDescription || '').trim(),
            figureBbox: validBbox,
            needsReview: Boolean(q.needsReview) || (hasFigure && !validBbox),
            uncertainReason: String(q.uncertainReason || '').trim() || (hasFigure && !validBbox ? 'شکل/نمودار شناسایی شد اما ناحیه برش آن دقیق نیست؛ لطفاً تصویر صفحه منبع را بررسی کنید.' : ''),
            rawPageNumber: params.pageNumber,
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

