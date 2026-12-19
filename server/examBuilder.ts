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
  lesson?: string;
  chapters: string[];
  topics?: string[];
  totalQuestions: number;
  totalPoints: number;
  chapterQuotaMode: 'count' | 'percent' | 'auto';
  chapterQuotas?: ChapterQuota[];
  typeQuotas?: Partial<Record<QuestionType, number>>;
  difficultyRatios?: { easy: number; medium: number; hard: number };
  excludeQuestionIds?: number[];
  prioritizeTypes?: QuestionType[];
}

export interface BankQuestionItem {
  id: number;
  grade: number;
  chapter: string;
  lesson: string;
  topic: string;
  type: QuestionType;
  difficulty: DifficultyLevel;
  promptHtml: string;
  imageUrl: string;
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

export interface ExamShortage {
  scope: 'total' | 'chapter' | 'type' | 'difficulty';
  label: string;
  requested: number;
  available: number;
  missing: number;
}

function roundQuarter(value: number): number {
  return Math.round(value * 4) / 4;
}

function loadApprovedQuestions(filters: {
  grade: number;
  lesson?: string;
  chapters?: string[];
  topics?: string[];
  excludeIds?: number[];
}): BankQuestionItem[] {
  let sql = `
    SELECT * FROM questions
    WHERE approval_status = 'approved'
      AND is_archived = 0
      AND grade = ?
  `;
  const params: unknown[] = [filters.grade];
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
  const chapterSet = filters.chapters && filters.chapters.length > 0 ? new Set(filters.chapters) : null;
  const topicSet = filters.topics && filters.topics.length > 0 ? new Set(filters.topics) : null;

  return rows
    .filter((r) => !excludeSet.has(Number(r.id)))
    .filter((r) => {
      if (!chapterSet) return true;
      const ch = String(r.chapter || '');
      if (chapterSet.has(ch)) return true;
      for (const wanted of chapterSet) {
        if (ch.includes(wanted) || wanted.includes(ch)) return true;
      }
      return false;
    })
    .filter((r) => {
      if (!topicSet) return true;
      const tp = String(r.topic || '');
      return topicSet.has(tp);
    })
    .map((r) => {
      let correctAnswer: Record<string, unknown> = {};
      try {
        correctAnswer = JSON.parse(String(r.correct_answer_json || '{}'));
      } catch {
        correctAnswer = {};
      }
      return {
        id: Number(r.id),
        grade: Number(r.grade),
        chapter: String(r.chapter || ''),
        lesson: String(r.lesson || 'ریاضی'),
        topic: String(r.topic || ''),
        type: String(r.type) as QuestionType,
        difficulty: String(r.difficulty) as DifficultyLevel,
        promptHtml: String(r.prompt_html || ''),
        imageUrl: String(r.image_url || ''),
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
    });
}

export function getApprovedInventory(grade: number, lesson = 'ریاضی') {
  const questions = loadApprovedQuestions({ grade, lesson });
  const byChapter: Record<string, { total: number; easy: number; medium: number; hard: number; byType: Record<string, number> }> = {};
  const byType: Record<string, number> = {};
  const byDifficulty: Record<DifficultyLevel, number> = { easy: 0, medium: 0, hard: 0 };

  for (const q of questions) {
    if (!byChapter[q.chapter]) {
      byChapter[q.chapter] = { total: 0, easy: 0, medium: 0, hard: 0, byType: {} };
    }
    byChapter[q.chapter].total++;
    byChapter[q.chapter][q.difficulty]++;
    byChapter[q.chapter].byType[q.type] = (byChapter[q.chapter].byType[q.type] || 0) + 1;

    byType[q.type] = (byType[q.type] || 0) + 1;
    byDifficulty[q.difficulty]++;
  }

  const pendingCount = (
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM questions WHERE grade = ? AND approval_status = 'pending_review'`)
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

function shuffleDeterministic<T>(items: T[], seedOffset = 0): T[] {
  const arr = [...items];
  let seed = Date.now() % 100000 + seedOffset * 7919;
  for (let i = arr.length - 1; i > 0; i--) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const j = seed % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function generateSmartExamProposal(config: ExamBuilderConfig) {
  const pool = loadApprovedQuestions({
    grade: config.grade,
    lesson: config.lesson || 'ریاضی',
    chapters: config.chapters,
    topics: config.topics,
    excludeIds: config.excludeQuestionIds,
  });

  const usedIds = new Set<number>();
  const usedHashes = new Set<string>();
  const selected: Array<{ question: BankQuestionItem; points: number }> = [];
  const shortages: ExamShortage[] = [];

  const targetTotal = Math.max(1, Math.min(100, Math.round(config.totalQuestions)));
  const targetPoints = Math.max(0.5, Math.min(200, Number(config.totalPoints) || 20));

  const ratios = config.difficultyRatios || { easy: 30, medium: 50, hard: 20 };
  const ratioSum = Math.max(1, (ratios.easy || 0) + (ratios.medium || 0) + (ratios.hard || 0));
  const diffTargets: Record<DifficultyLevel, number> = {
    easy: Math.round((targetTotal * (ratios.easy || 0)) / ratioSum),
    medium: Math.round((targetTotal * (ratios.medium || 0)) / ratioSum),
    hard: Math.round((targetTotal * (ratios.hard || 0)) / ratioSum),
  };
  const diffCounts: Record<DifficultyLevel, number> = { easy: 0, medium: 0, hard: 0 };

  const typeRemaining: Partial<Record<QuestionType, number>> = { ...(config.typeQuotas || {}) };

  const pickFromCandidates = (candidates: BankQuestionItem[]): BankQuestionItem | null => {
    const filtered = candidates.filter(
      (q) => !usedIds.has(q.id) && (!q.contentHash || !usedHashes.has(q.contentHash))
    );
    if (filtered.length === 0) return null;

    const scored = shuffleDeterministic(filtered, selected.length + 1).map((q) => {
      let score = 0;
      // Prefer question types that still have remaining quota
      if (typeRemaining[q.type] && (typeRemaining[q.type] || 0) > 0) score += 30;
      // Prefer difficulties still below target ratio
      const diffDeficit = diffTargets[q.difficulty] - diffCounts[q.difficulty];
      if (diffDeficit > 0) score += 15 + diffDeficit * 3;
      // Small bonus for explicit prioritized types
      if (config.prioritizeTypes?.includes(q.type)) score += 5;
      return { q, score };
    });

    scored.sort((a, b) => b.score - a.score);
    const chosen = scored[0].q;
    usedIds.add(chosen.id);
    if (chosen.contentHash) usedHashes.add(chosen.contentHash);
    diffCounts[chosen.difficulty]++;
    if (typeRemaining[chosen.type] && (typeRemaining[chosen.type] || 0) > 0) {
      typeRemaining[chosen.type] = (typeRemaining[chosen.type] || 0) - 1;
    }
    return chosen;
  };

  // Phase 1: Chapter quotas (count or percent)
  const chapterPlans: Array<{ chapter: string; targetCount: number; targetPoints?: number }> = [];
  if (config.chapterQuotaMode !== 'auto' && config.chapterQuotas && config.chapterQuotas.length > 0) {
    if (config.chapterQuotaMode === 'count') {
      for (const cq of config.chapterQuotas) {
        if ((cq.count || 0) > 0) {
          chapterPlans.push({ chapter: cq.chapter, targetCount: Math.round(cq.count || 0) });
        }
      }
    } else if (config.chapterQuotaMode === 'percent') {
      const totalWeight = config.chapterQuotas.reduce((acc, c) => acc + Math.max(0, c.weightPercent || 0), 0);
      if (totalWeight > 0) {
        let assigned = 0;
        const active = config.chapterQuotas.filter((c) => (c.weightPercent || 0) > 0);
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
            targetPoints: roundQuarter(targetPoints * share),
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
    const chapterPool = pool.filter(
      (q) => q.chapter === plan.chapter || q.chapter.includes(plan.chapter) || plan.chapter.includes(q.chapter)
    );
    let picked = 0;
    while (picked < plan.targetCount && selected.length < targetTotal) {
      const q = pickFromCandidates(chapterPool);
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

  // Phase 2: Try to satisfy remaining type quotas from general pool
  for (const [tKey, needed] of Object.entries(typeRemaining)) {
    const rem = Number(needed || 0);
    if (rem <= 0 || selected.length >= targetTotal) continue;
    const typePool = pool.filter((q) => q.type === tKey);
    let filled = 0;
    while (filled < rem && selected.length < targetTotal) {
      const q = pickFromCandidates(typePool);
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

  // Phase 3: Fill remaining total question count from approved pool without creating duplicates
  while (selected.length < targetTotal) {
    const q = pickFromCandidates(pool);
    if (!q) break;
    selected.push({ question: q, points: q.defaultPoints });
  }

  if (selected.length < targetTotal) {
    shortages.push({
      scope: 'total',
      label: 'کل سؤالات تأییدشده در فصل‌های انتخاب‌شده',
      requested: targetTotal,
      available: selected.length,
      missing: targetTotal - selected.length,
    });
  }

  // Compute raw sum & suggested rebalanced points (0.25 step) without hiding the mismatch
  const rawPointsSum = roundQuarter(selected.reduce((sum, item) => sum + item.points, 0));
  const pointsMismatch = Math.abs(rawPointsSum - targetPoints) > 0.01;

  const suggestedPointsList = computeSuggestedPoints(
    selected.map((s) => s.points),
    targetPoints
  );

  // Build summary breakdown
  const summaryByChapter: Record<string, { count: number; points: number }> = {};
  const summaryByType: Record<string, number> = {};
  const summaryByDifficulty: Record<DifficultyLevel, number> = { easy: 0, medium: 0, hard: 0 };

  selected.forEach((item) => {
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
    if (selected.length >= targetTotal && diffCounts[d] < diffTargets[d] - 1) {
      shortages.push({
        scope: 'difficulty',
        label: d === 'easy' ? 'آسان' : d === 'medium' ? 'متوسط' : 'دشوار',
        requested: diffTargets[d],
        available: diffCounts[d],
        missing: diffTargets[d] - diffCounts[d],
      });
    }
  });

  return {
    items: selected.map((item, idx) => ({
      order: idx + 1,
      question: item.question,
      points: item.points,
      suggestedRebalancedPoints: suggestedPointsList[idx],
    })),
    requestedTotalQuestions: targetTotal,
    selectedCount: selected.length,
    targetTotalPoints: targetPoints,
    currentTotalPoints: rawPointsSum,
    pointsMismatch,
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
    // Adjust the largest item to absorb rounding remainder (keep >= 0.25)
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
    grade: source.grade,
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
