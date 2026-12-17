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
