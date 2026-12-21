import { normalizeFa } from './chapterClassifier.ts';
import { db } from './db.ts';

export type QuestionType =
  | 'descriptive'
  | 'mcq'
  | 'fill_blank'
  | 'true_false'
  | 'calculation'
  | 'diagram'
  | 'matching';
export type DifficultyLevel = 'easy' | 'medium' | 'hard';

export interface ChapterQuota {
  chapter: string;
  count?: number;
  weightPercent?: number;
}

export interface ExamBuilderConfig {
  grade: 7 | 8 | 9;
  grades?: Array<7 | 8 | 9>;
  lesson?: string;
  chapters: string[];
  topics?: string[];
  totalQuestions: number;
  totalPoints: number;
  durationMinutes?: number;
  chapterQuotaMode: 'count' | 'percent' | 'auto';
  chapterQuotas?: ChapterQuota[];
  chapterWeights?: Record<string, number>;
  typeQuotas?: Partial<Record<QuestionType, number>>;
  difficultyRatios?: { easy: number; medium: number; hard: number };
  difficultyCounts?: { easy?: number; medium?: number; hard?: number } | null;
  smartScoring?: boolean;
  excludeQuestionIds?: number[];
  prioritizeTypes?: QuestionType[];
  prioritizeTopics?: string[];
}

export interface BankQuestionItem {
  id: number;
  grade: number;
  chapter: string;
  lesson: string;
  topic: string;
  subTopic?: string;
  secondaryChapters?: string[];
  tags?: string[];
  type: QuestionType;
  difficulty: DifficultyLevel;
  promptHtml: string;
  imageUrl: string;
  images?: Array<{ url: string; description?: string; placement?: 'before' | 'after' | 'inline' }>;
  diagramJson: string;
  correctAnswer: Record<string, unknown>;
  gradingRubric: string;
  solutionExplanation: string;
  defaultPoints: number;
  sourceType: string;
  sourceDocumentId: number | null;
  sourcePageNumber: number | null;
  contentHash: string;
  options: Array<{ id: number; order: number; label: string; isCorrect: boolean }>;
}

export interface QuestionSnapshotItem {
  questionId: number;
  order: number;
  points: number;
  overridePromptHtml?: string;
  snapshot: {
    id: number;
    grade: number;
    chapter: string;
    lesson: string;
    topic: string;
    subTopic?: string;
    type: QuestionType;
    difficulty: DifficultyLevel;
    promptHtml: string;
    imageUrl: string;
    images: Array<{ url: string; description?: string; placement?: 'before' | 'after' | 'inline' }>;
    diagramJson: string;
    correctAnswer: Record<string, unknown>;
    gradingRubric: string;
    solutionExplanation: string;
    defaultPoints: number;
    sourceType: string;
    sourceDocumentId: number | null;
    sourcePageNumber: number | null;
    options: Array<{ id: number; order: number; label: string; isCorrect: boolean }>;
    snapshotCreatedAt: string;
  };
}

export interface ExamShortage {
  scope: 'total' | 'chapter' | 'type' | 'difficulty';
  label: string;
  requested: number;
  available: number;
  missing: number;
}

export function roundQuarter(value: number): number {
  return Math.round(value * 4) / 4;
}

function stripHtmlAndMathForSimilarity(text: string): string {
  return normalizeFa(
    text
      .replace(/<[^>]+>/g, ' ')
      .replace(/\[\[math:([^\]]+)\]\]/g, ' $1 ')
      .replace(/&[a-z]+;/gi, ' ')
      .replace(/[.,;:!?()[\]{}«»"'`\-–—_/\\|+*=]/g, ' ')
  );
}

function buildTokenSet(text: string): Set<string> {
  const clean = stripHtmlAndMathForSimilarity(text);
  const tokens = clean.split(/\s+/).filter((t) => t.length >= 2);
  return new Set(tokens);
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const t of a) {
    if (b.has(t)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function countQuestionSubParts(promptHtml: string): number {
  const plain = promptHtml.replace(/<[^>]+>/g, ' ');
  const patterns = [
    /(?:^|\s|\()الف\s*[\)\.\-:]/g,
    /(?:^|\s|\()ب\s*[\)\.\-:]/g,
    /(?:^|\s|\()ج\s*[\)\.\-:]/g,
    /(?:^|\s|\()د\s*[\)\.\-:]/g,
    /(?:^|\s|\()ه\s*[\)\.\-:]/g,
    /(?:^|\n)\s*[1-6۱-۶]\s*[\)\.\-]\s+\S/g,
    /(?:^|\s|\()[a-f]\s*\)\s+\S/gi,
  ];
  let hits = 0;
  for (const p of patterns) {
    const matches = plain.match(p);
    if (matches) hits += matches.length;
  }
  return Math.max(1, Math.min(6, hits || 1));
}

const DIFFICULTY_WEIGHT: Record<DifficultyLevel, number> = {
  easy: 1.0,
  medium: 1.35,
  hard: 1.75,
};

const TYPE_WEIGHT: Record<QuestionType, number> = {
  true_false: 0.55,
  fill_blank: 0.75,
  mcq: 0.85,
  matching: 1.1,
  calculation: 1.25,
  diagram: 1.3,
  descriptive: 1.35,
};

const TYPE_MINUTES: Record<QuestionType, number> = {
  true_false: 1.5,
  fill_blank: 2.0,
  mcq: 2.5,
  matching: 3.5,
  calculation: 5.5,
  diagram: 6.0,
  descriptive: 6.0,
};

export function computeSmartPoints(
  items: Array<{
    type: QuestionType;
    difficulty: DifficultyLevel;
    promptHtml: string;
    chapter?: string;
    defaultPoints?: number;
  }>,
  targetTotal: number,
  chapterWeights?: Record<string, number>
): number[] {
  if (items.length === 0) return [];
  const safeTarget = Math.max(0.25 * items.length, roundQuarter(targetTotal));

  const weights = items.map((item) => {
    const diffW = DIFFICULTY_WEIGHT[item.difficulty] || 1.2;
    const typeW = TYPE_WEIGHT[item.type] || 1.0;
    const subParts = countQuestionSubParts(item.promptHtml);
    const subPartW = 1 + (subParts - 1) * 0.4;
    const chapW =
      item.chapter && chapterWeights && chapterWeights[item.chapter] && chapterWeights[item.chapter] > 0
        ? Math.max(0.5, Math.min(3, chapterWeights[item.chapter]))
        : 1.0;
    return Math.max(0.3, diffW * typeW * subPartW * chapW);
  });

  const weightSum = weights.reduce((acc, w) => acc + w, 0) || 1;
  const scaled = weights.map((w) => Math.max(0.25, roundQuarter((w / weightSum) * safeTarget)));

  // Adjust in exact 0.25 steps so total matches targetTotal strictly
  let guard = 0;
  while (guard < 400) {
    guard++;
    const currentSum = roundQuarter(scaled.reduce((acc, p) => acc + p, 0));
    const diff = roundQuarter(safeTarget - currentSum);
    if (Math.abs(diff) < 0.01) break;

    if (diff > 0) {
      // Add 0.25 to the item with the largest positive fractional deficit
      let bestIdx = 0;
      let bestDeficit = -Infinity;
      for (let i = 0; i < scaled.length; i++) {
        const ideal = (weights[i] / weightSum) * safeTarget;
        const deficit = ideal - scaled[i];
        if (deficit > bestDeficit) {
          bestDeficit = deficit;
          bestIdx = i;
        }
      }
      scaled[bestIdx] = roundQuarter(scaled[bestIdx] + 0.25);
    } else {
      // Subtract 0.25 from the item with the largest excess (never drop below 0.25)
      let bestIdx = -1;
      let bestExcess = -Infinity;
      for (let i = 0; i < scaled.length; i++) {
        if (scaled[i] <= 0.25) continue;
        const ideal = (weights[i] / weightSum) * safeTarget;
        const excess = scaled[i] - ideal;
        if (excess > bestExcess) {
          bestExcess = excess;
          bestIdx = i;
        }
      }
      if (bestIdx === -1) break;
      scaled[bestIdx] = roundQuarter(scaled[bestIdx] - 0.25);
    }
  }
  return scaled;
}

export function suggestExamDuration(
  items: Array<{ type: QuestionType; difficulty: DifficultyLevel; promptHtml: string }>
): number {
  if (items.length === 0) return 30;
  let totalMin = 0;
  for (const item of items) {
    const base = TYPE_MINUTES[item.type] || 4.0;
    const diffMult = item.difficulty === 'easy' ? 0.8 : item.difficulty === 'hard' ? 1.35 : 1.0;
    const subParts = countQuestionSubParts(item.promptHtml);
    const partMult = 1 + (subParts - 1) * 0.3;
    totalMin += base * diffMult * partMult;
  }
  // Add small buffer for reading & review, round to nearest 5 minutes
  const buffered = totalMin + 5;
  return Math.max(10, Math.min(240, Math.round(buffered / 5) * 5));
}

export function checkDurationProportionality(
  items: Array<{ type: QuestionType; difficulty: DifficultyLevel; promptHtml: string }>,
  durationMinutes: number
): string | null {
  if (items.length === 0) return null;
  const suggested = suggestExamDuration(items);
  if (durationMinutes < suggested * 0.6) {
    return `زمان انتخاب‌شده (${durationMinutes} دقیقه) برای این حجم از سؤالات کوتاه به نظر می‌رسد؛ زمان پیشنهادی سامانه حدود ${suggested} دقیقه است.`;
  }
  if (durationMinutes > suggested * 1.9 && durationMinutes - suggested >= 25) {
    return `زمان انتخاب‌شده (${durationMinutes} دقیقه) بسیار بیشتر از زمان تخمینی (${suggested} دقیقه) است؛ در صورت نیاز می‌توانید آن را کاهش دهید.`;
  }
  return null;
}

export function buildQuestionSnapshot(
  q: BankQuestionItem,
  order: number,
  points: number,
  overridePromptHtml?: string
): QuestionSnapshotItem {
  return {
    questionId: q.id,
    order,
    points: roundQuarter(Math.max(0.25, points)),
    ...(overridePromptHtml !== undefined ? { overridePromptHtml } : {}),
    snapshot: {
      id: q.id,
      grade: q.grade,
      chapter: q.chapter,
      lesson: q.lesson,
      topic: q.topic,
      subTopic: q.subTopic || '',
      type: q.type,
      difficulty: q.difficulty,
      promptHtml: overridePromptHtml !== undefined ? overridePromptHtml : q.promptHtml,
      imageUrl: q.imageUrl,
      images: q.images ? [...q.images] : [],
      diagramJson: q.diagramJson,
      correctAnswer: q.correctAnswer ? { ...q.correctAnswer } : {},
      gradingRubric: q.gradingRubric,
      solutionExplanation: q.solutionExplanation,
      defaultPoints: q.defaultPoints,
      sourceType: q.sourceType,
      sourceDocumentId: q.sourceDocumentId,
      sourcePageNumber: q.sourcePageNumber,
      options: q.options.map((o) => ({ ...o })),
      snapshotCreatedAt: new Date().toISOString(),
    },
  };
}

function chapterMatchesFilter(item: BankQuestionItem, wantedChapters: string[]): boolean {
  if (wantedChapters.length === 0) return true;
  const chNorm = normalizeFa(item.chapter);
  const secondaryNorms = (item.secondaryChapters || []).map((s) => normalizeFa(s));

  for (const w of wantedChapters) {
    const wNorm = normalizeFa(w);
    if (!wNorm) continue;
    if (chNorm === wNorm || chNorm.includes(wNorm) || wNorm.includes(chNorm)) return true;
    // Strip "فصل X:" prefix for resilient matching
    const strippedCh = chNorm.replace(/^فصل\s*\d+\s*/, '').trim();
    const strippedW = wNorm.replace(/^فصل\s*\d+\s*/, '').trim();
    if (strippedCh && strippedW && (strippedCh === strippedW || strippedCh.includes(strippedW) || strippedW.includes(strippedCh))) {
      return true;
    }
    if (secondaryNorms.some((s) => s === wNorm || s.includes(wNorm) || wNorm.includes(s))) {
      return true;
    }
  }
  return false;
}

function topicMatchesFilter(item: BankQuestionItem, wantedTopics: string[]): boolean {
  if (wantedTopics.length === 0) return true;
  const haystack = normalizeFa(
    [item.topic, item.subTopic || '', item.chapter, ...(item.tags || [])].join(' ')
  );
  return wantedTopics.some((t) => {
    const tNorm = normalizeFa(t);
    return tNorm.length >= 2 && haystack.includes(tNorm);
  });
}

function loadApprovedQuestions(filters: {
  grades: number[];
  lesson?: string;
  chapters?: string[];
  topics?: string[];
  excludeIds?: number[];
}): BankQuestionItem[] {
  const uniqueGrades = Array.from(new Set(filters.grades.filter((g) => [7, 8, 9].includes(g))));
  if (uniqueGrades.length === 0) return [];
  const placeholders = uniqueGrades.map(() => '?').join(', ');
  let sql = `
    SELECT * FROM questions
    WHERE approval_status = 'approved'
      AND is_archived = 0
      AND grade IN (${placeholders})
  `;
  const params: unknown[] = [...uniqueGrades];
  if (filters.lesson) {
    sql += ` AND lesson = ?`;
    params.push(filters.lesson);
  }
  sql += ` ORDER BY id DESC`;

  const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
  const optStmt = db.prepare(
    `SELECT id, option_order, label, is_correct FROM question_options WHERE question_id = ? ORDER BY option_order ASC`
  );
  const excludeSet = new Set(filters.excludeIds || []);

  return rows
    .filter((r) => !excludeSet.has(Number(r.id)))
    .map((r) => {
      let correctAnswer: Record<string, unknown> = {};
      try {
        correctAnswer = JSON.parse(String(r.correct_answer_json || '{}'));
      } catch {
        correctAnswer = {};
      }
      const primaryImageUrl = String(r.image_url || '');
      const rawMedia = Array.isArray(correctAnswer.media)
        ? (correctAnswer.media as Array<Record<string, unknown>>)
        : [];
      const images = rawMedia
        .filter((m) => typeof m?.url === 'string' && String(m.url).startsWith('/api/question-images/'))
        .map((m) => ({
          url: String(m.url),
          description: String(m.description || ''),
          placement: (m.placement === 'before' || m.placement === 'inline' ? m.placement : 'after') as
            | 'before'
            | 'after'
            | 'inline',
        }));
      if (primaryImageUrl && !images.some((img) => img.url === primaryImageUrl)) {
        images.unshift({
          url: primaryImageUrl,
          description: '',
          placement: 'after',
        });
      }

      const chapterMeta = (correctAnswer.chapterMeta || {}) as Record<string, unknown>;
      const rawSecondary = Array.isArray(chapterMeta.secondaryChapters)
        ? (chapterMeta.secondaryChapters as Array<{ chapter?: string } | string>)
        : [];
      const secondaryChapters = rawSecondary
        .map((s) => (typeof s === 'string' ? s : String(s?.chapter || '')))
        .filter((s) => s.trim().length > 0);
      const tags = Array.isArray(correctAnswer.tags)
        ? (correctAnswer.tags as unknown[]).map(String).filter(Boolean)
        : [];
      const subTopic = typeof correctAnswer.subTopic === 'string' ? correctAnswer.subTopic : '';

      return {
        id: Number(r.id),
        grade: Number(r.grade),
        chapter: String(r.chapter || ''),
        lesson: String(r.lesson || 'ریاضی'),
        topic: String(r.topic || ''),
        subTopic,
        secondaryChapters,
        tags,
        type: String(r.type) as QuestionType,
        difficulty: String(r.difficulty) as DifficultyLevel,
        promptHtml: String(r.prompt_html || ''),
        imageUrl: primaryImageUrl || images[0]?.url || '',
        images,
        diagramJson: String(r.diagram_json || ''),
        correctAnswer,
        gradingRubric: String(r.grading_rubric || ''),
        solutionExplanation: String(r.solution_explanation || ''),
        defaultPoints: Number(r.default_points) || 2,
        sourceType: String(r.source_type || 'manual'),
        sourceDocumentId: r.source_document_id ? Number(r.source_document_id) : null,
        sourcePageNumber: r.source_page_number ? Number(r.source_page_number) : null,
        contentHash: String(r.content_hash || ''),
        options: (optStmt.all(r.id) as Array<{ id: number; option_order: number; label: string; is_correct: number }>).map(
          (o) => ({
            id: o.id,
            order: o.option_order,
            label: o.label,
            isCorrect: Boolean(o.is_correct),
          })
        ),
      };
    })
    .filter((item) => chapterMatchesFilter(item, filters.chapters || []))
    .filter((item) => topicMatchesFilter(item, filters.topics || []));
}

export function getApprovedInventory(grade: number, lesson = 'ریاضی') {
  const questions = loadApprovedQuestions({ grades: [grade], lesson });
  const byChapter: Record<string, { total: number; easy: number; medium: number; hard: number; byType: Record<string, number>; topics: string[] }> = {};
  const byType: Record<string, number> = {};
  const byDifficulty: Record<DifficultyLevel, number> = { easy: 0, medium: 0, hard: 0 };

  for (const q of questions) {
    if (!byChapter[q.chapter]) {
      byChapter[q.chapter] = { total: 0, easy: 0, medium: 0, hard: 0, byType: {}, topics: [] };
    }
    byChapter[q.chapter].total++;
    byChapter[q.chapter][q.difficulty]++;
    byChapter[q.chapter].byType[q.type] = (byChapter[q.chapter].byType[q.type] || 0) + 1;
    if (q.topic && !byChapter[q.chapter].topics.includes(q.topic)) {
      byChapter[q.chapter].topics.push(q.topic);
    }

    byType[q.type] = (byType[q.type] || 0) + 1;
    byDifficulty[q.difficulty]++;
  }

  const pendingCount = (
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM questions WHERE grade = ? AND approval_status = 'pending_review' AND is_archived = 0`)
      .get(grade) as { cnt: number }
  ).cnt;

  return {
    grade,
    lesson,
    approvedTotal: questions.length,
    pendingReviewCount: pendingCount,
    byChapter,
    byType,
    byDifficulty,
  };
}

export function getTaughtScope(lesson = 'ریاضی') {
  const approvedRows = db
    .prepare(
      `SELECT grade, chapter, topic, COUNT(*) AS cnt
       FROM questions
       WHERE approval_status = 'approved' AND is_archived = 0 AND lesson = ?
       GROUP BY grade, chapter, topic
       ORDER BY grade ASC, cnt DESC`
    )
    .all(lesson) as Array<{ grade: number; chapter: string; topic: string; cnt: number }>;

  const chapterMap = new Map<string, { grade: number; chapter: string; approvedCount: number; topics: string[] }>();
  for (const r of approvedRows) {
    const key = `${r.grade}::${r.chapter}`;
    if (!chapterMap.has(key)) {
      chapterMap.set(key, { grade: r.grade, chapter: r.chapter, approvedCount: 0, topics: [] });
    }
    const entry = chapterMap.get(key)!;
    entry.approvedCount += Number(r.cnt);
    if (r.topic && !entry.topics.includes(r.topic)) entry.topics.push(r.topic);
  }

  return {
    lesson,
    taughtChapters: Array.from(chapterMap.values()),
    totalApproved: approvedRows.reduce((s, r) => s + Number(r.cnt), 0),
  };
}

export function getWeakTopicsAnalytics(classId?: number | null) {
  const classesRows = db
    .prepare(`SELECT id, name, grade FROM classes WHERE is_archived = 0 ORDER BY grade ASC, name ASC`)
    .all() as Array<{ id: number; name: string; grade: number }>;

  let sql = `
    SELECT
      gr.max_points,
      gr.awarded_points,
      q.id AS question_id,
      q.grade,
      q.chapter,
      q.topic,
      q.difficulty,
      e.class_id,
      c.name AS class_name
    FROM grading_results gr
    JOIN exam_questions eq ON eq.id = gr.exam_question_id
    JOIN exams e ON e.id = eq.exam_id
    JOIN classes c ON c.id = e.class_id
    JOIN questions q ON q.id = eq.question_id
    WHERE gr.awarded_points IS NOT NULL AND gr.max_points > 0
  `;
  const params: unknown[] = [];
  if (classId && Number.isInteger(classId) && classId > 0) {
    sql += ` AND e.class_id = ?`;
    params.push(classId);
  }

  const rows = db.prepare(sql).all(...params) as Array<{
    max_points: number;
    awarded_points: number;
    question_id: number;
    grade: number;
    chapter: string;
    topic: string;
    difficulty: string;
    class_id: number;
    class_name: string;
  }>;

  const examCount = (db.prepare(`SELECT COUNT(*) AS cnt FROM exams`).get() as { cnt: number }).cnt;
  const studentCount = (db.prepare(`SELECT COUNT(*) AS cnt FROM students`).get() as { cnt: number }).cnt;

  if (rows.length < 3) {
    return {
      hasSufficientData: false,
      totalGradedResponses: rows.length,
      totalExams: examCount,
      totalStudents: studentCount,
      message:
        rows.length === 0
          ? 'هنوز هیچ پاسخ تصحیح‌شده‌ای در سامانه ثبت نشده است؛ پس از برگزاری و تصحیح اولین آزمون، نقاط ضعف واقعی کلاس‌ها و دانش‌آموزان این‌جا نمایش داده می‌شوند.'
          : `فعلاً تنها ${rows.length} پاسخ تصحیح‌شده ثبت شده که برای تحلیل آماری معتبر کافی نیست.`,
      weakChapters: [] as Array<{ grade: number; chapter: string; avgPercent: number; attempts: number; suggestion: string }>,
      weakTopics: [] as Array<{ grade: number; chapter: string; topic: string; avgPercent: number; attempts: number }>,
      hardQuestions: [] as Array<{ questionId: number; chapter: string; avgPercent: number; attempts: number }>,
      easyQuestions: [] as Array<{ questionId: number; chapter: string; avgPercent: number; attempts: number }>,
      classComparisons: [] as Array<{ classId: number; className: string; avgPercent: number; responses: number }>,
      classes: classesRows,
    };
  }

  const byChapter = new Map<string, { grade: number; chapter: string; earned: number; max: number; attempts: number }>();
  const byTopic = new Map<string, { grade: number; chapter: string; topic: string; earned: number; max: number; attempts: number }>();
  const byQuestion = new Map<number, { questionId: number; chapter: string; earned: number; max: number; attempts: number }>();
  const byClass = new Map<number, { classId: number; className: string; earned: number; max: number; responses: number }>();

  for (const r of rows) {
    const chKey = `${r.grade}::${r.chapter}`;
    const ch = byChapter.get(chKey) || { grade: r.grade, chapter: r.chapter, earned: 0, max: 0, attempts: 0 };
    ch.earned += r.awarded_points;
    ch.max += r.max_points;
    ch.attempts++;
    byChapter.set(chKey, ch);

    if (r.topic) {
      const tpKey = `${r.grade}::${r.chapter}::${r.topic}`;
      const tp = byTopic.get(tpKey) || { grade: r.grade, chapter: r.chapter, topic: r.topic, earned: 0, max: 0, attempts: 0 };
      tp.earned += r.awarded_points;
      tp.max += r.max_points;
      tp.attempts++;
      byTopic.set(tpKey, tp);
    }

    const qItem = byQuestion.get(r.question_id) || { questionId: r.question_id, chapter: r.chapter, earned: 0, max: 0, attempts: 0 };
    qItem.earned += r.awarded_points;
    qItem.max += r.max_points;
    qItem.attempts++;
    byQuestion.set(r.question_id, qItem);

    const clItem = byClass.get(r.class_id) || { classId: r.class_id, className: r.class_name, earned: 0, max: 0, responses: 0 };
    clItem.earned += r.awarded_points;
    clItem.max += r.max_points;
    clItem.responses++;
    byClass.set(r.class_id, clItem);
  }

  const weakChapters = Array.from(byChapter.values())
    .map((x) => {
      const avgPercent = Math.round((x.earned / x.max) * 100);
      return {
        grade: x.grade,
        chapter: x.chapter,
        avgPercent,
        attempts: x.attempts,
        suggestion:
          avgPercent < 50
            ? 'آزمون جبرانی کوتاه با تمرکز بر سؤالات آسان و متوسط پیشنهاد می‌شود.'
            : avgPercent < 70
              ? 'مرور کلاسی و یک تمرین تقویتی هدفمند پیشنهاد می‌شود.'
              : 'عملکرد قابل قبول است.',
      };
    })
    .sort((a, b) => a.avgPercent - b.avgPercent);

  const weakTopics = Array.from(byTopic.values())
    .map((x) => ({
      grade: x.grade,
      chapter: x.chapter,
      topic: x.topic,
      avgPercent: Math.round((x.earned / x.max) * 100),
      attempts: x.attempts,
    }))
    .filter((x) => x.avgPercent < 70)
    .sort((a, b) => a.avgPercent - b.avgPercent)
    .slice(0, 8);

  const qStats = Array.from(byQuestion.values())
    .filter((x) => x.attempts >= 2)
    .map((x) => ({
      questionId: x.questionId,
      chapter: x.chapter,
      avgPercent: Math.round((x.earned / x.max) * 100),
      attempts: x.attempts,
    }));

  const hardQuestions = qStats.filter((x) => x.avgPercent < 40).sort((a, b) => a.avgPercent - b.avgPercent).slice(0, 5);
  const easyQuestions = qStats.filter((x) => x.avgPercent > 90).sort((a, b) => b.avgPercent - a.avgPercent).slice(0, 5);

  const classComparisons = Array.from(byClass.values())
    .map((x) => ({
      classId: x.classId,
      className: x.className,
      avgPercent: Math.round((x.earned / x.max) * 100),
      responses: x.responses,
    }))
    .sort((a, b) => b.avgPercent - a.avgPercent);

  return {
    hasSufficientData: true,
    totalGradedResponses: rows.length,
    totalExams: examCount,
    totalStudents: studentCount,
    message: `تحلیل بر اساس ${rows.length} پاسخ واقعی تصحیح‌شده در سامانه انجام شد.`,
    weakChapters,
    weakTopics,
    hardQuestions,
    easyQuestions,
    classComparisons,
    classes: classesRows,
  };
}

function shuffleDeterministic<T>(items: T[], seedOffset = 0): T[] {
  const arr = [...items];
  let seed = (Date.now() % 100000) + seedOffset * 7919;
  for (let i = arr.length - 1; i > 0; i--) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const j = seed % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function generateSmartExamProposal(config: ExamBuilderConfig) {
  const targetGrades = config.grades && config.grades.length > 0 ? config.grades : [config.grade];
  const pool = loadApprovedQuestions({
    grades: targetGrades,
    lesson: config.lesson || 'ریاضی',
    chapters: config.chapters,
    topics: config.topics,
    excludeIds: config.excludeQuestionIds,
  });

  const usedIds = new Set<number>();
  const usedHashes = new Set<string>();
  const usedTokenSets: Array<Set<string>> = [];
  let nearDuplicatesSkipped = 0;

  const selected: Array<{ question: BankQuestionItem; points: number }> = [];
  const shortages: ExamShortage[] = [];

  const targetTotal = Math.max(1, Math.min(100, Math.round(config.totalQuestions)));
  const targetPoints = Math.max(0.5, Math.min(200, Number(config.totalPoints) || 20));

  const ratios = config.difficultyRatios || { easy: 30, medium: 50, hard: 20 };
  const ratioSum = Math.max(1, (ratios.easy || 0) + (ratios.medium || 0) + (ratios.hard || 0));
  const hasExplicitDiffCounts = Boolean(
    config.difficultyCounts &&
      ((config.difficultyCounts.easy || 0) > 0 ||
        (config.difficultyCounts.medium || 0) > 0 ||
        (config.difficultyCounts.hard || 0) > 0)
  );
  const diffTargets: Record<DifficultyLevel, number> = hasExplicitDiffCounts
    ? {
        easy: Math.max(0, config.difficultyCounts?.easy || 0),
        medium: Math.max(0, config.difficultyCounts?.medium || 0),
        hard: Math.max(0, config.difficultyCounts?.hard || 0),
      }
    : {
        easy: Math.round((targetTotal * (ratios.easy || 0)) / ratioSum),
        medium: Math.round((targetTotal * (ratios.medium || 0)) / ratioSum),
        hard: Math.round((targetTotal * (ratios.hard || 0)) / ratioSum),
      };
  const diffCounts: Record<DifficultyLevel, number> = { easy: 0, medium: 0, hard: 0 };

  const typeRemaining: Partial<Record<QuestionType, number>> = { ...(config.typeQuotas || {}) };
  const prioritizedTopicSet = new Set((config.prioritizeTopics || []).map((t) => normalizeFa(t)));

  const isNearDuplicate = (q: BankQuestionItem): boolean => {
    const tokens = buildTokenSet(q.promptHtml);
    if (tokens.size < 4) return false;
    for (const existing of usedTokenSets) {
      if (jaccardSimilarity(tokens, existing) >= 0.62) return true;
    }
    return false;
  };

  const pickFromCandidates = (candidates: BankQuestionItem[], allowNearDupFallback = false): BankQuestionItem | null => {
    const baseFiltered = candidates.filter(
      (q) => !usedIds.has(q.id) && (!q.contentHash || !usedHashes.has(q.contentHash))
    );
    if (baseFiltered.length === 0) return null;

    let filtered = baseFiltered;
    if (!allowNearDupFallback) {
      const nonNearDup = baseFiltered.filter((q) => {
        const dup = isNearDuplicate(q);
        if (dup) nearDuplicatesSkipped++;
        return !dup;
      });
      if (nonNearDup.length > 0) filtered = nonNearDup;
      else return null;
    }

    const scored = shuffleDeterministic(filtered, selected.length + 1).map((q) => {
      let score = 0;
      if (typeRemaining[q.type] && (typeRemaining[q.type] || 0) > 0) score += 35;
      const diffDeficit = diffTargets[q.difficulty] - diffCounts[q.difficulty];
      if (diffDeficit > 0) score += 20 + diffDeficit * 5;
      if (config.prioritizeTypes?.includes(q.type)) score += 6;
      if (prioritizedTopicSet.size > 0 && prioritizedTopicSet.has(normalizeFa(q.topic))) score += 18;
      // Slight boost for richer questions (with figures/options) when balanced
      if (q.images && q.images.length > 0) score += 2;
      return { q, score };
    });

    scored.sort((a, b) => b.score - a.score);
    const chosen = scored[0].q;
    usedIds.add(chosen.id);
    if (chosen.contentHash) usedHashes.add(chosen.contentHash);
    const chosenTokens = buildTokenSet(chosen.promptHtml);
    if (chosenTokens.size >= 4) usedTokenSets.push(chosenTokens);
    diffCounts[chosen.difficulty]++;
    if (typeRemaining[chosen.type] && (typeRemaining[chosen.type] || 0) > 0) {
      typeRemaining[chosen.type] = (typeRemaining[chosen.type] || 0) - 1;
    }
    return chosen;
  };

  // Phase 1: Chapter quotas (count, percent, or auto balanced across selected chapters)
  const chapterPlans: Array<{ chapter: string; targetCount: number; weight?: number }> = [];
  if (config.chapterQuotaMode !== 'auto' && config.chapterQuotas && config.chapterQuotas.length > 0) {
    if (config.chapterQuotaMode === 'count') {
      for (const cq of config.chapterQuotas) {
        if ((cq.count || 0) > 0) {
          chapterPlans.push({ chapter: cq.chapter, targetCount: Math.round(cq.count || 0) });
        }
      }
    } else if (config.chapterQuotaMode === 'percent') {
      const active = config.chapterQuotas.filter((c) => (c.weightPercent || 0) > 0);
      const totalWeight = active.reduce((acc, c) => acc + Math.max(0, c.weightPercent || 0), 0);
      if (totalWeight > 0) {
        let assigned = 0;
        active.forEach((cq, idx) => {
          const share = (cq.weightPercent || 0) / totalWeight;
          const cnt =
            idx === active.length - 1
              ? Math.max(0, targetTotal - assigned)
              : Math.max(1, Math.round(targetTotal * share));
          assigned += cnt;
          chapterPlans.push({
            chapter: cq.chapter,
            targetCount: cnt,
            weight: share * active.length,
          });
        });
      }
    }
  } else if (config.chapters.length > 0) {
    const perChapter = Math.floor(targetTotal / config.chapters.length);
    const rem = targetTotal % config.chapters.length;
    config.chapters.forEach((ch, idx) => {
      chapterPlans.push({ chapter: ch, targetCount: perChapter + (idx < rem ? 1 : 0) });
    });
  }

  for (const plan of chapterPlans) {
    const chapterPool = pool.filter((q) => chapterMatchesFilter(q, [plan.chapter]));
    let picked = 0;
    while (picked < plan.targetCount && selected.length < targetTotal) {
      const q = pickFromCandidates(chapterPool, false);
      if (!q) break;
      selected.push({ question: q, points: q.defaultPoints });
      picked++;
    }
    if (picked < plan.targetCount) {
      shortages.push({
        scope: 'chapter',
        label: plan.chapter,
        requested: plan.targetCount,
        available: picked,
        missing: plan.targetCount - picked,
      });
    }
  }

  // Phase 2: Remaining type quotas
  for (const [tKey, needed] of Object.entries(typeRemaining)) {
    const rem = Number(needed || 0);
    if (rem <= 0 || selected.length >= targetTotal) continue;
    const typePool = pool.filter((q) => q.type === tKey);
    let filled = 0;
    while (filled < rem && selected.length < targetTotal) {
      const q = pickFromCandidates(typePool, false);
      if (!q) break;
      selected.push({ question: q, points: q.defaultPoints });
      filled++;
    }
    if (filled < rem) {
      shortages.push({
        scope: 'type',
        label: tKey,
        requested: Number(config.typeQuotas?.[tKey as QuestionType] || 0),
        available: Number(config.typeQuotas?.[tKey as QuestionType] || 0) - (rem - filled),
        missing: rem - filled,
      });
    }
  }

  // Phase 3: Fill remaining total count strictly from non-near-duplicate approved pool
  while (selected.length < targetTotal) {
    const q = pickFromCandidates(pool, false);
    if (!q) break;
    selected.push({ question: q, points: q.defaultPoints });
  }

  if (selected.length < targetTotal) {
    shortages.push({
      scope: 'total',
      label:
        config.chapters.length > 0
          ? 'کل سؤالات تأییدشده در فصل‌های انتخاب‌شده'
          : 'کل سؤالات تأییدشده در بانک سؤال',
      requested: targetTotal,
      available: selected.length,
      missing: targetTotal - selected.length,
    });
  }

  // Build effective chapter weights for smart scoring
  const effChapterWeights: Record<string, number> = { ...(config.chapterWeights || {}) };
  for (const cp of chapterPlans) {
    if (cp.weight && !effChapterWeights[cp.chapter]) {
      effChapterWeights[cp.chapter] = cp.weight;
    }
  }

  const useSmart = config.smartScoring !== false;
  const smartPointsList = computeSmartPoints(
    selected.map((s) => ({
      type: s.question.type,
      difficulty: s.question.difficulty,
      promptHtml: s.question.promptHtml,
      chapter: s.question.chapter,
      defaultPoints: s.question.defaultPoints,
    })),
    targetPoints,
    effChapterWeights
  );

  // Assign smart points directly when smartScoring enabled (default), preserving exact totalPoints
  const appliedItems = selected.map((item, idx) => {
    const appliedPoints = useSmart ? smartPointsList[idx] : roundQuarter(Math.max(0.25, item.points));
    return {
      order: idx + 1,
      question: item.question,
      points: appliedPoints,
      suggestedRebalancedPoints: smartPointsList[idx],
      subPartsCount: countQuestionSubParts(item.question.promptHtml),
    };
  });

  const currentTotalPoints = roundQuarter(appliedItems.reduce((sum, item) => sum + item.points, 0));
  const pointsMismatch = Math.abs(currentTotalPoints - targetPoints) > 0.01;

  const durationInput = appliedItems.map((i) => ({
    type: i.question.type,
    difficulty: i.question.difficulty,
    promptHtml: i.question.promptHtml,
  }));
  const suggestedDurationMinutes = suggestExamDuration(durationInput);
  const effectiveDuration = config.durationMinutes || suggestedDurationMinutes;
  const durationWarning = checkDurationProportionality(durationInput, effectiveDuration);

  // Summary breakdown
  const summaryByChapter: Record<string, { count: number; points: number }> = {};
  const summaryByType: Record<string, number> = {};
  const summaryByDifficulty: Record<DifficultyLevel, number> = { easy: 0, medium: 0, hard: 0 };

  appliedItems.forEach((item) => {
    if (!summaryByChapter[item.question.chapter]) {
      summaryByChapter[item.question.chapter] = { count: 0, points: 0 };
    }
    summaryByChapter[item.question.chapter].count++;
    summaryByChapter[item.question.chapter].points = roundQuarter(
      summaryByChapter[item.question.chapter].points + item.points
    );
    summaryByType[item.question.type] = (summaryByType[item.question.type] || 0) + 1;
    summaryByDifficulty[item.question.difficulty]++;
  });

  // Difficulty shortage hints
  (['easy', 'medium', 'hard'] as DifficultyLevel[]).forEach((d) => {
    if (diffTargets[d] > 0 && diffCounts[d] < diffTargets[d]) {
      const gap = diffTargets[d] - diffCounts[d];
      if (hasExplicitDiffCounts || gap >= 2) {
        shortages.push({
          scope: 'difficulty',
          label: d === 'easy' ? 'آسان' : d === 'medium' ? 'متوسط' : 'دشوار',
          requested: diffTargets[d],
          available: diffCounts[d],
          missing: gap,
        });
      }
    }
  });

  return {
    items: appliedItems,
    requestedTotalQuestions: targetTotal,
    selectedCount: appliedItems.length,
    targetTotalPoints: targetPoints,
    currentTotalPoints,
    pointsMismatch,
    smartScoringApplied: useSmart,
    suggestedDurationMinutes,
    durationWarning,
    nearDuplicatesSkipped,
    shortages,
    summary: {
      byChapter: summaryByChapter,
      byType: summaryByType,
      byDifficulty: summaryByDifficulty,
    },
  };
}

export function computeSuggestedPoints(currentPoints: number[], targetTotal: number): number[] {
  if (currentPoints.length === 0) return [];
  const rawSum = currentPoints.reduce((acc, p) => acc + Math.max(0.25, p), 0);
  const scaled = currentPoints.map((p) =>
    Math.max(0.25, roundQuarter((Math.max(0.25, p) / rawSum) * targetTotal))
  );
  const scaledSum = roundQuarter(scaled.reduce((acc, p) => acc + p, 0));
  const diff = roundQuarter(targetTotal - scaledSum);
  if (Math.abs(diff) >= 0.25) {
    let targetIdx = 0;
    for (let i = 1; i < scaled.length; i++) {
      if (scaled[i] > scaled[targetIdx]) targetIdx = i;
    }
    const adjusted = roundQuarter(scaled[targetIdx] + diff);
    if (adjusted >= 0.25) scaled[targetIdx] = adjusted;
  }
  return scaled;
}

export function findSwapCandidates(params: {
  questionId: number;
  excludeIds: number[];
  limit?: number;
}) {
  const source = db
    .prepare(`SELECT grade, lesson, chapter, type, difficulty FROM questions WHERE id = ?`)
    .get(params.questionId) as
    | { grade: number; lesson: string; chapter: string; type: string; difficulty: string }
    | undefined;
  if (!source) return [];

  const pool = loadApprovedQuestions({
    grades: [source.grade],
    lesson: source.lesson,
    excludeIds: [...params.excludeIds, params.questionId],
  });

  const scored = pool.map((q) => {
    let score = 0;
    if (q.chapter === source.chapter) score += 50;
    if (q.type === source.type) score += 30;
    if (q.difficulty === source.difficulty) score += 20;
    return { q, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, params.limit || 12).map((s) => s.q);
}
