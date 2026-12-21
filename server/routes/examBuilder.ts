import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Router } from 'express';
import { z } from 'zod';
import { generateSuggestedQuestions, parseNaturalLanguageExamRequest } from '../ai.ts';
import { authenticateRequest, logAudit, requireTeacher } from '../auth.ts';
import { loadActiveCurriculumChapters } from '../chapterClassifier.ts';
import { db } from '../db.ts';
import { computeContentHash, extractMathSignature, normalizeMathText } from '../duplicateDetection.ts';
import {
  buildQuestionSnapshot,
  computeSmartPoints,
  computeSuggestedPoints,
  findSwapCandidates,
  generateSmartExamProposal,
  getApprovedInventory,
  getTaughtScope,
  getWeakTopicsAnalytics,
  roundQuarter,
  type BankQuestionItem,
  type DifficultyLevel,
  type QuestionSnapshotItem,
  type QuestionType,
} from '../examBuilder.ts';
import { assertInsideUploadDir, QUESTION_IMAGES_DIR } from '../pdfProcessor.ts';
import { toCanonicalUtcIso } from '../time.ts';

const router = Router();
router.use(authenticateRequest, requireTeacher);

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  try {
    return JSON.parse(String(raw ?? '')) as T;
  } catch {
    return fallback;
  }
}

function loadQuestionForSnapshot(questionId: number): BankQuestionItem | null {
  const r = db.prepare(`SELECT * FROM questions WHERE id = ?`).get(questionId) as Record<string, unknown> | undefined;
  if (!r) return null;
  const correctAnswer = safeJsonParse<Record<string, unknown>>(r.correct_answer_json, {});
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
    images.unshift({ url: primaryImageUrl, description: '', placement: 'after' });
  }
  const options = (
    db
      .prepare(`SELECT id, option_order, label, is_correct FROM question_options WHERE question_id = ? ORDER BY option_order ASC`)
      .all(questionId) as Array<{ id: number; option_order: number; label: string; is_correct: number }>
  ).map((o) => ({
    id: o.id,
    order: o.option_order,
    label: o.label,
    isCorrect: Boolean(o.is_correct),
  }));

  return {
    id: Number(r.id),
    grade: Number(r.grade),
    chapter: String(r.chapter || ''),
    lesson: String(r.lesson || 'ریاضی'),
    topic: String(r.topic || ''),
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
    options,
  };
}

function hydrateSelectedSnapshots(
  items: Array<{
    questionId: number;
    order: number;
    points: number;
    overridePromptHtml?: string;
    snapshot?: Record<string, unknown>;
  }>
): QuestionSnapshotItem[] {
  return items.map((item, idx) => {
    // Preserve existing immutable snapshot if already saved!
    if (item.snapshot && typeof item.snapshot === 'object' && typeof item.snapshot.promptHtml === 'string') {
      const snap = item.snapshot as QuestionSnapshotItem['snapshot'];
      return {
        questionId: item.questionId,
        order: item.order || idx + 1,
        points: roundQuarter(Math.max(0.25, Number(item.points) || 1)),
        ...(item.overridePromptHtml !== undefined ? { overridePromptHtml: item.overridePromptHtml } : {}),
        snapshot: {
          ...snap,
          promptHtml:
            item.overridePromptHtml !== undefined ? item.overridePromptHtml : snap.promptHtml,
        },
      };
    }
    // Otherwise capture a fresh independent snapshot from current bank question
    const dbQ = loadQuestionForSnapshot(item.questionId);
    if (dbQ) {
      return buildQuestionSnapshot(dbQ, item.order || idx + 1, item.points, item.overridePromptHtml);
    }
    return {
      questionId: item.questionId,
      order: item.order || idx + 1,
      points: roundQuarter(Math.max(0.25, Number(item.points) || 1)),
      ...(item.overridePromptHtml !== undefined ? { overridePromptHtml: item.overridePromptHtml } : {}),
      snapshot: {
        id: item.questionId,
        grade: 7,
        chapter: '',
        lesson: 'ریاضی',
        topic: '',
        type: 'descriptive',
        difficulty: 'medium',
        promptHtml: item.overridePromptHtml || '(سؤال از بانک حذف شده است)',
        imageUrl: '',
        images: [],
        diagramJson: '',
        correctAnswer: {},
        gradingRubric: '',
        solutionExplanation: '',
        defaultPoints: Number(item.points) || 1,
        sourceType: 'manual',
        sourceDocumentId: null,
        sourcePageNumber: null,
        options: [],
        snapshotCreatedAt: new Date().toISOString(),
      },
    };
  });
}

function appendBlueprintRevision(params: {
  blueprintId: number;
  versionNumber: number;
  title: string;
  summary: string;
  snapshot: Record<string, unknown>;
  actorProfileId: number | null;
}) {
  const serialized = JSON.stringify(params.snapshot);
  const lastRev = db
    .prepare(
      `SELECT id, snapshot_json FROM exam_blueprint_revisions WHERE blueprint_id = ? ORDER BY id DESC LIMIT 1`
    )
    .get(params.blueprintId) as { id: number; snapshot_json: string } | undefined;

  // Avoid creating duplicate consecutive revisions during rapid autosaves
  if (lastRev && lastRev.snapshot_json === serialized) {
    return;
  }

  db.prepare(
    `INSERT INTO exam_blueprint_revisions (blueprint_id, version_number, title, summary, snapshot_json, actor_profile_id)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(params.blueprintId, params.versionNumber, params.title, params.summary, serialized, params.actorProfileId);

  // Keep latest 25 revisions per blueprint to prevent unbounded growth
  db.prepare(
    `DELETE FROM exam_blueprint_revisions
     WHERE blueprint_id = ? AND id NOT IN (
       SELECT id FROM exam_blueprint_revisions WHERE blueprint_id = ? ORDER BY id DESC LIMIT 25
     )`
  ).run(params.blueprintId, params.blueprintId);
}

// =====================================
// Inventory, Taught Scope & Real Analytics
// =====================================
router.get('/inventory', (req, res) => {
  const grade = Number(req.query.grade || 7);
  if (![7, 8, 9].includes(grade)) {
    res.status(400).json({ error: 'پایه تحصیلی نامعتبر است.' });
    return;
  }
  const lesson = String(req.query.lesson || 'ریاضی').trim() || 'ریاضی';
  res.json(getApprovedInventory(grade, lesson));
});

router.get('/taught-scope', (req, res) => {
  const lesson = String(req.query.lesson || 'ریاضی').trim() || 'ریاضی';
  res.json(getTaughtScope(lesson));
});

router.get('/analytics', (req, res) => {
  const classIdRaw = req.query.classId ? Number(req.query.classId) : null;
  const classId = classIdRaw && Number.isInteger(classIdRaw) && classIdRaw > 0 ? classIdRaw : null;
  res.json(getWeakTopicsAnalytics(classId));
});

// =====================================
// Natural-Language Exam Request Parser
// =====================================
router.post('/parse-request', async (req, res) => {
  const schema = z.object({
    text: z.string().trim().min(2, 'لطفاً درخواست آزمون را وارد کنید.').max(1500),
    defaultGrade: z.union([z.literal(7), z.literal(8), z.literal(9)]).optional(),
    lesson: z.string().trim().default('ریاضی'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'متن درخواست نامعتبر است.' });
    return;
  }

  try {
    const chapters = loadActiveCurriculumChapters(db).filter((c) => c.lesson === parsed.data.lesson);
    const taught = getTaughtScope(parsed.data.lesson);
    const analytics = getWeakTopicsAnalytics(null);

    const result = await parseNaturalLanguageExamRequest({
      text: parsed.data.text,
      chapters: chapters.map((c) => ({
        grade: c.grade,
        chapterOrder: c.chapterOrder,
        title: c.title,
        topics: c.topics,
      })),
      taughtChapters: taught.taughtChapters.map((tc) => ({ grade: tc.grade, chapter: tc.chapter })),
      hasWeakTopicsData: analytics.hasSufficientData,
      defaultGrade: parsed.data.defaultGrade || 7,
    });

    res.json({ parsed: result, hasWeakTopicsData: analytics.hasSufficientData });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'خطا در تحلیل درخواست آزمون.' });
  }
});

// =====================================
// Smart Generation, Scoring & AI Gap-Fill
// =====================================
const generateSchema = z.object({
  grade: z.union([z.literal(7), z.literal(8), z.literal(9)]),
  grades: z.array(z.union([z.literal(7), z.literal(8), z.literal(9)])).optional(),
  lesson: z.string().trim().default('ریاضی'),
  chapters: z.array(z.string().trim().min(1)).default([]),
  topics: z.array(z.string().trim().min(1)).optional(),
  totalQuestions: z.number().int().min(1).max(100),
  totalPoints: z.number().min(0.5).max(200).default(20),
  durationMinutes: z.number().int().min(5).max(300).optional(),
  chapterQuotaMode: z.enum(['count', 'percent', 'auto']).default('auto'),
  chapterQuotas: z
    .array(
      z.object({
        chapter: z.string().trim().min(1),
        count: z.number().int().min(0).max(100).optional(),
        weightPercent: z.number().min(0).max(100).optional(),
      })
    )
    .optional(),
  chapterWeights: z.record(z.string(), z.number().min(0.1).max(5)).optional(),
  typeQuotas: z.record(z.string(), z.number().int().min(0).max(100)).optional(),
  difficultyRatios: z
    .object({
      easy: z.number().min(0).max(100),
      medium: z.number().min(0).max(100),
      hard: z.number().min(0).max(100),
    })
    .optional(),
  difficultyCounts: z
    .object({
      easy: z.number().int().min(0).max(100).optional(),
      medium: z.number().int().min(0).max(100).optional(),
      hard: z.number().int().min(0).max(100).optional(),
    })
    .nullable()
    .optional(),
  smartScoring: z.boolean().optional(),
  excludeQuestionIds: z.array(z.number().int().positive()).optional(),
  prioritizeTopics: z.array(z.string().trim().min(1)).optional(),
});

router.post('/generate', (req, res) => {
  const parsed = generateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'تنظیمات تولید آزمون نامعتبر است.' });
    return;
  }
  const proposal = generateSmartExamProposal({
    ...parsed.data,
    typeQuotas: parsed.data.typeQuotas as Record<string, number> | undefined,
  });
  res.json(proposal);
});

router.post('/suggest-points', (req, res) => {
  const schema = z.object({
    currentPoints: z.array(z.number().min(0.25).max(100)).min(1).optional(),
    items: z
      .array(
        z.object({
          type: z.enum(['descriptive', 'mcq', 'fill_blank', 'true_false', 'calculation', 'diagram', 'matching']),
          difficulty: z.enum(['easy', 'medium', 'hard']),
          promptHtml: z.string(),
          chapter: z.string().optional(),
          defaultPoints: z.number().optional(),
        })
      )
      .min(1)
      .optional(),
    chapterWeights: z.record(z.string(), z.number().min(0.1).max(5)).optional(),
    targetTotalPoints: z.number().min(0.5).max(200),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success || (!parsed.data.items && !parsed.data.currentPoints)) {
    res.status(400).json({ error: 'مقادیر بارم نامعتبر است.' });
    return;
  }
  const suggested = parsed.data.items
    ? computeSmartPoints(parsed.data.items, parsed.data.targetTotalPoints, parsed.data.chapterWeights)
    : computeSuggestedPoints(parsed.data.currentPoints!, parsed.data.targetTotalPoints);
  res.json({ suggestedPoints: suggested });
});

router.post('/ai-fill', async (req, res) => {
  const schema = z.object({
    grade: z.union([z.literal(7), z.literal(8), z.literal(9)]),
    lesson: z.string().trim().default('ریاضی'),
    chapter: z.string().trim().min(1),
    topic: z.string().trim().default(''),
    type: z
      .enum(['descriptive', 'mcq', 'fill_blank', 'true_false', 'calculation', 'diagram', 'matching'])
      .default('descriptive'),
    difficulty: z.enum(['easy', 'medium', 'hard']).default('medium'),
    count: z.number().int().min(1).max(5).default(2),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'پارامترهای تولید سؤال هوش مصنوعی نامعتبر است.' });
    return;
  }

  try {
    const d = parsed.data;
    const drafts = await generateSuggestedQuestions({
      grade: d.grade,
      chapter: d.chapter,
      topic: d.topic || d.chapter,
      type: d.type,
      difficulty: d.difficulty,
      count: d.count,
    });

    // Save strictly as pending_review + ai_generated + needs_review=1 (NEVER auto-approved!)
    const insertQuestion = db.prepare(`
      INSERT INTO questions (
        grade, lesson, chapter, topic, type, difficulty,
        prompt_html, image_url, diagram_json, correct_answer_json,
        grading_rubric, solution_explanation, default_points,
        approval_status, source_type, needs_review, uncertain_reason,
        content_hash, normalized_text, math_signature, is_archived
      ) VALUES (?, ?, ?, ?, ?, ?, ?, '', '', ?, ?, ?, ?, 'pending_review', 'ai_generated', 1, ?, ?, ?, ?, 0)
    `);
    const insertOption = db.prepare(`
      INSERT INTO question_options (question_id, option_order, label, is_correct) VALUES (?, ?, ?, ?)
    `);
    const insertRev = db.prepare(`
      INSERT INTO question_revisions (question_id, actor_profile_id, action, summary, snapshot_json)
      VALUES (?, ?, 'ai_gap_fill_created', ?, ?)
    `);

    const created: Array<{
      id: number;
      grade: number;
      chapter: string;
      topic: string;
      type: string;
      difficulty: string;
      promptHtml: string;
      correctAnswerText: string;
      gradingRubric: string;
      solutionExplanation: string;
      defaultPoints: number;
      approvalStatus: 'pending_review';
      sourceType: 'ai_generated';
      needsReview: true;
      uncertainReason: string;
      options: Array<{ id: number; order: number; label: string; isCorrect: boolean }>;
    }> = [];

    db.transaction(() => {
      for (const draft of drafts) {
        const promptHtml = String(draft.promptHtml || '').trim();
        if (!promptHtml) continue;
        const optsForHash = (draft.options || []).map((o) => ({ label: String(o.label || '') }));
        const contentHash = computeContentHash(promptHtml, optsForHash);
        const normalizedText = normalizeMathText(promptHtml);
        const mathSignature = extractMathSignature(promptHtml);
        const reason =
          draft.uncertainReason ||
          'تولید هوش مصنوعی برای جبران کمبود آزمون — پیش از ورود به بانک سؤال و آزمون باید توسط معلم بازبینی و تأیید شود.';
        const correctAnswerJson = JSON.stringify({
          text: draft.correctAnswerText || '',
          generatedForExamBuilder: true,
        });
        const info = insertQuestion.run(
          d.grade,
          d.lesson,
          d.chapter,
          d.topic || draft.topic || d.chapter,
          d.type,
          d.difficulty,
          promptHtml,
          correctAnswerJson,
          draft.gradingRubric || '',
          draft.solutionExplanation || '',
          roundQuarter(Math.max(0.25, Number(draft.defaultPoints) || 2)),
          reason,
          contentHash,
          normalizedText,
          mathSignature
        );
        const qId = Number(info.lastInsertRowid);
        const savedOptions: Array<{ id: number; order: number; label: string; isCorrect: boolean }> = [];
        (draft.options || []).forEach((opt, idx) => {
          const optInfo = insertOption.run(qId, idx + 1, String(opt.label || ''), opt.isCorrect ? 1 : 0);
          savedOptions.push({
            id: Number(optInfo.lastInsertRowid),
            order: idx + 1,
            label: String(opt.label || ''),
            isCorrect: Boolean(opt.isCorrect),
          });
        });
        insertRev.run(
          qId,
          req.user!.profileId,
          'ایجاد پیش‌نویس با هوش مصنوعی برای جبران کمبود آزمون',
          JSON.stringify({ grade: d.grade, chapter: d.chapter, type: d.type, difficulty: d.difficulty })
        );
        created.push({
          id: qId,
          grade: d.grade,
          chapter: d.chapter,
          topic: d.topic || draft.topic || d.chapter,
          type: d.type,
          difficulty: d.difficulty,
          promptHtml,
          correctAnswerText: draft.correctAnswerText || '',
          gradingRubric: draft.gradingRubric || '',
          solutionExplanation: draft.solutionExplanation || '',
          defaultPoints: roundQuarter(Math.max(0.25, Number(draft.defaultPoints) || 2)),
          approvalStatus: 'pending_review',
          sourceType: 'ai_generated',
          needsReview: true,
          uncertainReason: reason,
          options: savedOptions,
        });
      }
    })();

    logAudit({
      actorProfileId: req.user?.profileId ?? null,
      actorRole: req.user?.role,
      eventType: 'exam_builder_ai_fill_pending',
      entityType: 'question',
      entityId: created.map((c) => c.id).join(','),
      details: { count: created.length, grade: d.grade, chapter: d.chapter, approvalStatus: 'pending_review' },
      ipAddress: req.ip,
    });

    res.status(201).json({
      drafts: created,
      notice:
        'این پیش‌نویس‌ها با وضعیت «در انتظار بررسی» ذخیره شدند و تا پیش از تأیید صریح شما وارد بانک تأییدشده یا آزمون نمی‌شوند.',
    });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'خطا در تولید پیش‌نویس هوش مصنوعی.' });
  }
});

router.post('/swap-candidates', (req, res) => {
  const questionId = Number(req.body?.questionId);
  const excludeIds = Array.isArray(req.body?.excludeIds)
    ? req.body.excludeIds.map((x: unknown) => Number(x)).filter((n: number) => Number.isInteger(n) && n > 0)
    : [];
  if (!Number.isInteger(questionId) || questionId <= 0) {
    res.status(400).json({ error: 'شناسه سؤال نامعتبر است.' });
    return;
  }
  const candidates = findSwapCandidates({ questionId, excludeIds, limit: 15 });
  res.json({ candidates });
});

// =====================================
// Exam Blueprints / Saved Exams CRUD + Versioning + Snapshots
// =====================================
const selectedQuestionItemSchema = z.object({
  questionId: z.number().int().positive(),
  order: z.number().int().min(1),
  points: z.number().min(0.25).max(100),
  overridePromptHtml: z.string().max(15000).optional(),
  snapshot: z.record(z.string(), z.unknown()).optional(),
});

const blueprintSchema = z.object({
  title: z.string().trim().min(2, 'عنوان آزمون الزامی است').max(150),
  grade: z.union([z.literal(7), z.literal(8), z.literal(9)]),
  lesson: z.string().trim().default('ریاضی'),
  examKind: z.enum(['continuous', 'term1', 'term2', 'custom']).default('custom'),
  status: z.enum(['draft', 'ready', 'published', 'ended']).default('draft'),
  classId: z.number().int().positive().nullable().optional(),
  lastPromptText: z.string().max(1500).default(''),
  totalPoints: z.number().min(0.5).max(200).default(20),
  durationMinutes: z.number().int().min(5).max(300).default(45),
  config: z.record(z.string(), z.unknown()).default({}),
  selectedQuestions: z.array(selectedQuestionItemSchema).default([]),
  isTemplate: z.boolean().default(false),
  headerSchoolName: z.string().max(150).default(''),
  headerTeacherName: z.string().max(150).default(''),
  headerInstructions: z.string().max(1000).default(''),
});

function formatBlueprintRow(r: Record<string, unknown>, revisionCount = 0) {
  return {
    id: Number(r.id),
    title: String(r.title),
    grade: Number(r.grade),
    lesson: String(r.lesson || 'ریاضی'),
    examKind: String(r.exam_kind || 'custom'),
    status: String(r.status || 'draft') as 'draft' | 'ready' | 'published' | 'ended',
    classId: r.class_id ? Number(r.class_id) : null,
    versionNumber: Number(r.version_number || 1),
    parentBlueprintId: r.parent_blueprint_id ? Number(r.parent_blueprint_id) : null,
    lastPromptText: String(r.last_prompt_text || ''),
    linkedExamId: r.linked_exam_id ? Number(r.linked_exam_id) : null,
    totalPoints: Number(r.total_points || 20),
    durationMinutes: Number(r.duration_minutes || 45),
    config: safeJsonParse<Record<string, unknown>>(r.config_json, {}),
    selectedQuestions: safeJsonParse<QuestionSnapshotItem[]>(r.selected_questions_json, []),
    isTemplate: Boolean(r.is_template),
    headerSchoolName: String(r.header_school_name || ''),
    headerTeacherName: String(r.header_teacher_name || ''),
    headerInstructions: String(r.header_instructions || ''),
    revisionCount,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

router.get('/blueprints', (req, res) => {
  const q = String(req.query.q || '').trim();
  const gradeRaw = req.query.grade ? Number(req.query.grade) : null;
  const statusRaw = String(req.query.status || '').trim();
  const classIdRaw = req.query.classId ? Number(req.query.classId) : null;

  let sql = `
    SELECT b.*,
      (SELECT COUNT(*) FROM exam_blueprint_revisions r WHERE r.blueprint_id = b.id) AS revision_count
    FROM exam_blueprints b
    WHERE 1 = 1
  `;
  const params: unknown[] = [];

  if (gradeRaw && [7, 8, 9].includes(gradeRaw)) {
    sql += ` AND b.grade = ?`;
    params.push(gradeRaw);
  }
  if (['draft', 'ready', 'published', 'ended'].includes(statusRaw)) {
    sql += ` AND b.status = ?`;
    params.push(statusRaw);
  }
  if (classIdRaw && Number.isInteger(classIdRaw) && classIdRaw > 0) {
    sql += ` AND b.class_id = ?`;
    params.push(classIdRaw);
  }
  if (q) {
    sql += ` AND (b.title LIKE ? OR b.last_prompt_text LIKE ? OR b.header_school_name LIKE ?)`;
    const like = `%${q}%`;
    params.push(like, like, like);
  }
  sql += ` ORDER BY b.updated_at DESC, b.id DESC`;

  const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
  res.json({
    blueprints: rows.map((r) => formatBlueprintRow(r, Number(r.revision_count || 0))),
  });
});

router.post('/blueprints', (req, res) => {
  const parsed = blueprintSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'اطلاعات الگو نامعتبر است.' });
    return;
  }
  const d = parsed.data;
  const snapshots = hydrateSelectedSnapshots(d.selectedQuestions);

  const info = db
    .prepare(
      `INSERT INTO exam_blueprints (
         title, grade, lesson, exam_kind, status, class_id, version_number, parent_blueprint_id,
         last_prompt_text, total_points, duration_minutes,
         config_json, selected_questions_json, is_template,
         header_school_name, header_teacher_name, header_instructions, created_by_profile_id
       ) VALUES (?, ?, ?, ?, ?, ?, 1, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      d.title,
      d.grade,
      d.lesson,
      d.examKind,
      d.status,
      d.classId ?? null,
      d.lastPromptText,
      d.totalPoints,
      d.durationMinutes,
      JSON.stringify(d.config),
      JSON.stringify(snapshots),
      d.isTemplate ? 1 : 0,
      d.headerSchoolName,
      d.headerTeacherName,
      d.headerInstructions,
      req.user!.profileId
    );
  const id = Number(info.lastInsertRowid);

  appendBlueprintRevision({
    blueprintId: id,
    versionNumber: 1,
    title: d.title,
    summary: `ایجاد آزمون (${snapshots.length} سؤال)`,
    snapshot: {
      title: d.title,
      grade: d.grade,
      lesson: d.lesson,
      examKind: d.examKind,
      status: d.status,
      classId: d.classId ?? null,
      lastPromptText: d.lastPromptText,
      totalPoints: d.totalPoints,
      durationMinutes: d.durationMinutes,
      config: d.config,
      selectedQuestions: snapshots,
      headerSchoolName: d.headerSchoolName,
      headerTeacherName: d.headerTeacherName,
      headerInstructions: d.headerInstructions,
    },
    actorProfileId: req.user?.profileId ?? null,
  });

  logAudit({
    actorProfileId: req.user?.profileId ?? null,
    actorRole: req.user?.role,
    eventType: 'exam_blueprint_created',
    entityType: 'exam_blueprint',
    entityId: id,
    details: { title: d.title, grade: d.grade, status: d.status, questionCount: snapshots.length },
    ipAddress: req.ip,
  });

  res.status(201).json({ id, selectedQuestions: snapshots });
});

router.put('/blueprints/:id', (req, res) => {
  const id = Number(req.params.id);
  const parsed = blueprintSchema.safeParse(req.body);
  if (!Number.isInteger(id) || id <= 0 || !parsed.success) {
    res.status(400).json({
      error: parsed.success ? 'شناسه نامعتبر است.' : parsed.error.issues[0]?.message || 'ورودی نامعتبر',
    });
    return;
  }
  const existing = db.prepare(`SELECT * FROM exam_blueprints WHERE id = ?`).get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'آزمون ذخیره‌شده یافت نشد.' });
    return;
  }

  const d = parsed.data;
  const snapshots = hydrateSelectedSnapshots(d.selectedQuestions);

  db.prepare(
    `UPDATE exam_blueprints
     SET title = ?, grade = ?, lesson = ?, exam_kind = ?, status = ?, class_id = ?,
         last_prompt_text = ?, total_points = ?, duration_minutes = ?,
         config_json = ?, selected_questions_json = ?, is_template = ?,
         header_school_name = ?, header_teacher_name = ?, header_instructions = ?,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    d.title,
    d.grade,
    d.lesson,
    d.examKind,
    d.status,
    d.classId ?? null,
    d.lastPromptText,
    d.totalPoints,
    d.durationMinutes,
    JSON.stringify(d.config),
    JSON.stringify(snapshots),
    d.isTemplate ? 1 : 0,
    d.headerSchoolName,
    d.headerTeacherName,
    d.headerInstructions,
    id
  );

  appendBlueprintRevision({
    blueprintId: id,
    versionNumber: Number(existing.version_number || 1),
    title: d.title,
    summary: `ویرایش (${snapshots.length} سؤال، وضعیت: ${d.status})`,
    snapshot: {
      title: d.title,
      grade: d.grade,
      lesson: d.lesson,
      examKind: d.examKind,
      status: d.status,
      classId: d.classId ?? null,
      lastPromptText: d.lastPromptText,
      totalPoints: d.totalPoints,
      durationMinutes: d.durationMinutes,
      config: d.config,
      selectedQuestions: snapshots,
      headerSchoolName: d.headerSchoolName,
      headerTeacherName: d.headerTeacherName,
      headerInstructions: d.headerInstructions,
    },
    actorProfileId: req.user?.profileId ?? null,
  });

  res.json({ ok: true, selectedQuestions: snapshots });
});

router.post('/blueprints/:id/duplicate', (req, res) => {
  const id = Number(req.params.id);
  const src = db.prepare(`SELECT * FROM exam_blueprints WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
  if (!src) {
    res.status(404).json({ error: 'آزمون یافت نشد.' });
    return;
  }
  const info = db
    .prepare(
      `INSERT INTO exam_blueprints (
         title, grade, lesson, exam_kind, status, class_id, version_number, parent_blueprint_id,
         last_prompt_text, total_points, duration_minutes,
         config_json, selected_questions_json, is_template,
         header_school_name, header_teacher_name, header_instructions, created_by_profile_id
       ) VALUES (?, ?, ?, ?, 'draft', ?, 1, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      `${String(src.title)} (کپی)`,
      src.grade,
      src.lesson,
      src.exam_kind,
      src.class_id ?? null,
      src.last_prompt_text || '',
      src.total_points,
      src.duration_minutes,
      src.config_json,
      src.selected_questions_json,
      src.is_template,
      src.header_school_name,
      src.header_teacher_name,
      src.header_instructions,
      req.user!.profileId
    );
  res.status(201).json({ id: Number(info.lastInsertRowid) });
});

router.post('/blueprints/:id/new-version', (req, res) => {
  const id = Number(req.params.id);
  const src = db.prepare(`SELECT * FROM exam_blueprints WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
  if (!src) {
    res.status(404).json({ error: 'آزمون یافت نشد.' });
    return;
  }
  const rootId = src.parent_blueprint_id ? Number(src.parent_blueprint_id) : Number(src.id);
  const maxVerRow = db
    .prepare(
      `SELECT MAX(version_number) AS max_ver FROM exam_blueprints WHERE id = ? OR parent_blueprint_id = ?`
    )
    .get(rootId, rootId) as { max_ver: number | null };
  const nextVersion = Number(maxVerRow?.max_ver || src.version_number || 1) + 1;
  const baseTitle = String(src.title).replace(/\s*\(نسخه\s*[۰-۹0-9]+\)\s*$/, '').trim();
  const newTitle = `${baseTitle} (نسخه ${nextVersion})`;

  const info = db
    .prepare(
      `INSERT INTO exam_blueprints (
         title, grade, lesson, exam_kind, status, class_id, version_number, parent_blueprint_id,
         last_prompt_text, total_points, duration_minutes,
         config_json, selected_questions_json, is_template,
         header_school_name, header_teacher_name, header_instructions, created_by_profile_id
       ) VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      newTitle,
      src.grade,
      src.lesson,
      src.exam_kind,
      src.class_id ?? null,
      nextVersion,
      rootId,
      src.last_prompt_text || '',
      src.total_points,
      src.duration_minutes,
      src.config_json,
      src.selected_questions_json,
      src.is_template,
      src.header_school_name,
      src.header_teacher_name,
      src.header_instructions,
      req.user!.profileId
    );
  const newId = Number(info.lastInsertRowid);

  logAudit({
    actorProfileId: req.user?.profileId ?? null,
    actorRole: req.user?.role,
    eventType: 'exam_blueprint_new_version',
    entityType: 'exam_blueprint',
    entityId: newId,
    details: { parentBlueprintId: rootId, sourceId: id, versionNumber: nextVersion },
    ipAddress: req.ip,
  });

  res.status(201).json({ id: newId, versionNumber: nextVersion, title: newTitle });
});

router.get('/blueprints/:id/revisions', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'شناسه نامعتبر است.' });
    return;
  }
  const rows = db
    .prepare(
      `SELECT id, blueprint_id, version_number, title, summary, created_at
       FROM exam_blueprint_revisions
       WHERE blueprint_id = ?
       ORDER BY id DESC
       LIMIT 25`
    )
    .all(id) as Array<Record<string, unknown>>;

  res.json({
    revisions: rows.map((r) => ({
      id: Number(r.id),
      blueprintId: Number(r.blueprint_id),
      versionNumber: Number(r.version_number || 1),
      title: String(r.title || ''),
      summary: String(r.summary || ''),
      createdAt: r.created_at,
    })),
  });
});

router.post('/blueprints/:id/restore/:revId', (req, res) => {
  const id = Number(req.params.id);
  const revId = Number(req.params.revId);
  if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(revId) || revId <= 0) {
    res.status(400).json({ error: 'شناسه نامعتبر است.' });
    return;
  }
  const rev = db
    .prepare(`SELECT * FROM exam_blueprint_revisions WHERE id = ? AND blueprint_id = ?`)
    .get(revId, id) as Record<string, unknown> | undefined;
  if (!rev) {
    res.status(404).json({ error: 'نسخه تاریخچه یافت نشد.' });
    return;
  }
  const snap = safeJsonParse<Record<string, unknown>>(rev.snapshot_json, {});
  db.prepare(
    `UPDATE exam_blueprints
     SET title = ?, grade = ?, lesson = ?, exam_kind = ?, status = ?, class_id = ?,
         last_prompt_text = ?, total_points = ?, duration_minutes = ?,
         config_json = ?, selected_questions_json = ?,
         header_school_name = ?, header_teacher_name = ?, header_instructions = ?,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    String(snap.title || 'آزمون'),
    Number(snap.grade || 7),
    String(snap.lesson || 'ریاضی'),
    String(snap.examKind || 'custom'),
    String(snap.status || 'draft'),
    snap.classId ? Number(snap.classId) : null,
    String(snap.lastPromptText || ''),
    Number(snap.totalPoints || 20),
    Number(snap.durationMinutes || 45),
    JSON.stringify(snap.config || {}),
    JSON.stringify(snap.selectedQuestions || []),
    String(snap.headerSchoolName || ''),
    String(snap.headerTeacherName || ''),
    String(snap.headerInstructions || ''),
    id
  );
  const updated = db.prepare(`SELECT * FROM exam_blueprints WHERE id = ?`).get(id) as Record<string, unknown>;
  res.json({ ok: true, blueprint: formatBlueprintRow(updated) });
});

router.delete('/blueprints/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'شناسه نامعتبر است.' });
    return;
  }
  const existing = db.prepare(`SELECT title FROM exam_blueprints WHERE id = ?`).get(id) as { title: string } | undefined;
  db.prepare(`DELETE FROM exam_blueprints WHERE id = ?`).run(id);
  if (existing) {
    logAudit({
      actorProfileId: req.user?.profileId ?? null,
      actorRole: req.user?.role,
      eventType: 'exam_blueprint_deleted',
      entityType: 'exam_blueprint',
      entityId: id,
      details: { title: existing.title },
      ipAddress: req.ip,
    });
  }
  res.json({ ok: true });
});

// =====================================
// Publish Blueprint to Online Exam (Strict Validation)
// =====================================
router.post('/blueprints/create-online-exam', (req, res) => {
  const schema = z.object({
    blueprintId: z.number().int().positive().optional(),
    title: z.string().trim().min(2).max(150),
    grade: z.union([z.literal(7), z.literal(8), z.literal(9)]),
    classId: z.number().int().positive(),
    lesson: z.string().trim().default('ریاضی'),
    durationMinutes: z.number().int().min(5).max(300).default(45),
    totalPoints: z.number().min(0.5).max(200).default(20),
    startAt: z.string().optional(),
    endAt: z.string().optional(),
    accessCode: z.string().trim().max(30).optional(),
    questions: z
      .array(
        z.object({
          questionId: z.number().int().positive(),
          points: z.number().min(0.25).max(100),
        })
      )
      .min(1, 'حداقل یک سؤال تأییدشده برای ساخت آزمون الزامی است'),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'اطلاعات تبدیل به آزمون آنلاین نامعتبر است.' });
    return;
  }

  const d = parsed.data;
  const cls = db
    .prepare(`SELECT id, grade FROM classes WHERE id = ? AND is_archived = 0`)
    .get(d.classId) as { id: number; grade: number } | undefined;
  if (!cls) {
    res.status(404).json({ error: 'کلاس انتخاب‌شده یافت نشد. ابتدا در بخش کلاس‌ها یک کلاس فعال تعریف کنید.' });
    return;
  }

  // Strictly enforce ONLY approved, non-archived, complete questions enter online exams
  const qRows = db.prepare(
    `SELECT id, chapter, topic, prompt_html, approval_status, is_archived FROM questions WHERE id = ?`
  );
  const chaptersSet = new Set<string>();
  const topicsSet = new Set<string>();
  for (const item of d.questions) {
    const q = qRows.get(item.questionId) as
      | { id: number; chapter: string; topic: string; prompt_html: string; approval_status: string; is_archived: number }
      | undefined;
    if (!q || q.approval_status !== 'approved' || q.is_archived === 1) {
      res.status(400).json({
        error: `سؤال #${item.questionId} تأییدشده نیست یا آرشیو شده است و نمی‌تواند وارد آزمون شود.`,
      });
      return;
    }
    if (!String(q.prompt_html || '').trim()) {
      res.status(400).json({
        error: `سؤال #${item.questionId} فاقد متن است و نمی‌تواند در آزمون منتشر شود.`,
      });
      return;
    }
    if (q.chapter) chaptersSet.add(q.chapter);
    if (q.topic) topicsSet.add(q.topic);
  }

  const nowMs = Date.now();
  const startIso = d.startAt
    ? toCanonicalUtcIso(d.startAt) || new Date(nowMs + 3600 * 1000).toISOString()
    : new Date(nowMs + 3600 * 1000).toISOString();
  const endIso = d.endAt
    ? toCanonicalUtcIso(d.endAt) || new Date(nowMs + 7200 * 1000).toISOString()
    : new Date(nowMs + 3600 * 1000 + d.durationMinutes * 60 * 1000).toISOString();
  const accessCode =
    d.accessCode && d.accessCode.length >= 3 ? d.accessCode : String(crypto.randomInt(100000, 999999));

  const computedTotal = roundQuarter(d.questions.reduce((acc, q) => acc + q.points, 0));

  const examId = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO exams (
           title, grade, class_id, lesson, chapters_json, topics_json,
           start_at, end_at, is_timed, duration_minutes, total_points,
           access_code, max_attempts, status, shuffle_questions, shuffle_options
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 1, 'draft', 0, 0)`
      )
      .run(
        d.title,
        d.grade,
        d.classId,
        d.lesson,
        JSON.stringify(Array.from(chaptersSet)),
        JSON.stringify(Array.from(topicsSet)),
        startIso,
        endIso,
        d.durationMinutes,
        computedTotal,
        accessCode
      );
    const createdExamId = Number(info.lastInsertRowid);
    const insertEq = db.prepare(
      `INSERT INTO exam_questions (exam_id, question_id, question_order, points) VALUES (?, ?, ?, ?)`
    );
    d.questions.forEach((item, idx) => {
      insertEq.run(createdExamId, item.questionId, idx + 1, item.points);
    });
    if (d.blueprintId) {
      db.prepare(
        `UPDATE exam_blueprints
         SET status = 'published', class_id = ?, linked_exam_id = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(d.classId, createdExamId, d.blueprintId);
    }
    return createdExamId;
  })();

  logAudit({
    actorProfileId: req.user?.profileId ?? null,
    actorRole: req.user?.role,
    eventType: 'smart_exam_created_online',
    entityType: 'exam',
    entityId: examId,
    details: {
      title: d.title,
      classId: d.classId,
      blueprintId: d.blueprintId ?? null,
      questionCount: d.questions.length,
      totalPoints: computedTotal,
    },
    ipAddress: req.ip,
  });

  res.status(201).json({ examId, accessCode, totalPoints: computedTotal });
});

// =====================================
// Word-Compatible RTL A4 Export (.doc)
// Zero answer leakage in student mode!
// =====================================
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatMathForWord(raw: string): string {
  const escaped = escapeHtml(raw);
  return escaped
    .replace(/\[\[math:([^\]]+)\]\]/g, (_m, latex: string) => {
      const clean = latex
        .replace(/\\frac\{([^}]+)\}\{([^}]+)\}/g, '($1 / $2)')
        .replace(/\\sqrt\{([^}]+)\}/g, '√($1)')
        .replace(/\\times/g, '×')
        .replace(/\\div/g, '÷')
        .replace(/\\cdot/g, '·')
        .replace(/\\pm/g, '±')
        .replace(/\\leq|\\le/g, '≤')
        .replace(/\\geq|\\ge/g, '≥')
        .replace(/\\neq|\\ne/g, '≠')
        .replace(/\\subset/g, '⊂')
        .replace(/\\subseteq/g, '⊆')
        .replace(/\\cup/g, '∪')
        .replace(/\\cap/g, '∩')
        .replace(/\\in/g, '∈')
        .replace(/\\notin/g, '∉')
        .replace(/\\emptyset/g, '∅')
        .replace(/\\pi/g, 'π')
        .replace(/\\circ/g, '°')
        .replace(/\\angle/g, '∠')
        .replace(/\\triangle/g, '△')
        .replace(/\\left|\\right/g, '')
        .replace(/[{}]/g, '');
      return `<span dir="ltr" style="font-family:'Cambria Math','Times New Roman',serif;unicode-bidi:embed;padding:0 2px;">${clean}</span>`;
    })
    .replace(/\n/g, '<br/>');
}

function loadEmbeddedImageDataUri(url: string): string | null {
  if (!url || !url.startsWith('/api/question-images/')) return null;
  const filename = url.slice('/api/question-images/'.length).split('?')[0];
  if (!filename || filename.includes('..') || filename.includes('/') || filename.includes('\\')) {
    return null;
  }
  try {
    const absPath = assertInsideUploadDir(path.join(QUESTION_IMAGES_DIR, filename), 'questions');
    if (!fs.existsSync(absPath)) return null;
    const buf = fs.readFileSync(absPath);
    const ext = path.extname(filename).toLowerCase();
    const mime =
      ext === '.jpg' || ext === '.jpeg'
        ? 'image/jpeg'
        : ext === '.webp'
          ? 'image/webp'
          : 'image/png';
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

router.post('/export-word', (req, res) => {
  const schema = z.object({
    title: z.string().trim().min(1).max(200),
    grade: z.union([z.literal(7), z.literal(8), z.literal(9)]),
    lesson: z.string().trim().default('ریاضی'),
    durationMinutes: z.number().int().min(5).max(300).default(45),
    schoolName: z.string().max(150).default(''),
    teacherName: z.string().max(150).default(''),
    instructions: z.string().max(1000).default(''),
    mode: z.enum(['student', 'teacher']).default('student'),
    answerSpaceLines: z.number().int().min(1).max(8).default(3),
    items: z
      .array(
        z.object({
          order: z.number().int().min(1),
          points: z.number().min(0.25).max(100),
          promptHtml: z.string(),
          type: z.string(),
          chapter: z.string().optional(),
          imageUrl: z.string().optional(),
          images: z
            .array(
              z.object({
                url: z.string(),
                description: z.string().optional(),
                placement: z.enum(['before', 'after', 'inline']).optional(),
              })
            )
            .optional(),
          options: z.array(z.object({ label: z.string(), isCorrect: z.boolean().optional() })).optional(),
          correctAnswerText: z.string().optional(),
          solutionExplanation: z.string().optional(),
          gradingRubric: z.string().optional(),
        })
      )
      .min(1),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'اطلاعات خروجی Word نامعتبر است.' });
    return;
  }

  const d = parsed.data;
  const isTeacher = d.mode === 'teacher';
  const totalPts = roundQuarter(d.items.reduce((s, i) => s + i.points, 0));
  const gradeLabel = d.grade === 7 ? 'هفتم' : d.grade === 8 ? 'هشتم' : 'نهم';
  const optionLetters = ['الف', 'ب', 'ج', 'د', 'ه', 'و'];

  const questionsHtml = d.items
    .map((item) => {
      const imgs =
        item.images && item.images.length > 0
          ? item.images
          : item.imageUrl
            ? [{ url: item.imageUrl, description: '', placement: 'after' as const }]
            : [];
      const renderImgs = (placement: 'before' | 'after') =>
        imgs
          .filter((img) => (placement === 'before' ? img.placement === 'before' : img.placement !== 'before'))
          .map((img) => {
            const uri = loadEmbeddedImageDataUri(img.url);
            if (!uri) return '';
            const cap = img.description
              ? `<div style="font-size:9pt;color:#475569;margin-top:2px;">${escapeHtml(img.description)}</div>`
              : '';
            return `<div style="text-align:center;margin:8px 0;"><img src="${uri}" style="max-width:260px;max-height:190px;border:1px solid #cbd5e1;padding:3px;" />${cap}</div>`;
          })
          .join('');

      let optionsHtml = '';
      if (item.type === 'mcq' && item.options && item.options.length > 0) {
        optionsHtml = `<table style="width:100%;border-collapse:collapse;margin-top:6px;"><tr>${item.options
          .map((opt, idx) => {
            const mark = isTeacher && opt.isCorrect ? ' ✓ (صحیح)' : '';
            const bg = isTeacher && opt.isCorrect ? 'background:#dcfce7;font-weight:bold;' : '';
            return `<td style="width:50%;padding:3px 6px;font-size:10.5pt;${bg}">${optionLetters[idx] || idx + 1}) ${formatMathForWord(opt.label)}${mark}</td>${idx % 2 === 1 && idx < item.options!.length - 1 ? '</tr><tr>' : ''}`;
          })
          .join('')}</tr></table>`;
      } else if (item.type === 'true_false') {
        optionsHtml = `<p style="margin:6px 0 0 0;font-size:10pt;">☐ درست &nbsp;&nbsp;&nbsp;&nbsp; ☐ نادرست</p>`;
      }

      const blankLines =
        !isTeacher && !['mcq', 'true_false'].includes(item.type)
          ? Array.from({ length: Math.min(8, Math.max(1, d.answerSpaceLines)) })
              .map(
                () =>
                  `<div style="border-bottom:1px dotted #94a3b8;height:20px;margin:0 4px;"></div>`
              )
              .join('')
          : '';

      // STRICT zero-leakage: teacher answer key ONLY rendered when isTeacher === true
      const teacherBlock = isTeacher
        ? `<div style="margin-top:8px;padding:6px 10px;background:#ecfdf5;border-right:3px solid #059669;font-size:9.5pt;">
             ${item.correctAnswerText ? `<div><strong>پاسخ کلیدی:</strong> ${formatMathForWord(item.correctAnswerText)}</div>` : ''}
             ${item.solutionExplanation ? `<div><strong>راهنمای حل:</strong> ${formatMathForWord(item.solutionExplanation)}</div>` : ''}
             ${item.gradingRubric ? `<div><strong>بارم‌بندی و معیار تصحیح:</strong> ${formatMathForWord(item.gradingRubric)}</div>` : ''}
           </div>`
        : '';

      return `
        <table style="width:100%;border-collapse:collapse;border:1px solid #cbd5e1;margin-bottom:10px;page-break-inside:avoid;">
          <tr>
            <td style="padding:8px 10px;vertical-align:top;">
              ${renderImgs('before')}
              <div style="font-size:11pt;line-height:1.75;">
                <strong>${item.order}.</strong> ${formatMathForWord(item.promptHtml)}
              </div>
              ${renderImgs('after')}
              ${optionsHtml}
              ${blankLines}
              ${teacherBlock}
            </td>
            <td style="width:68px;border-right:1px solid #cbd5e1;text-align:center;vertical-align:middle;background:#f8fafc;font-size:10pt;">
              <strong>${item.points}</strong><br/><span style="font-size:8.5pt;color:#475569;">نمره</span>
            </td>
          </tr>
        </table>`;
    })
    .join('\n');

  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40" dir="rtl" lang="fa">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(d.title)}</title>
<style>
  @page { size: A4; margin: 1.5cm; }
  body { font-family: 'Vazirmatn', 'B Nazanin', Tahoma, Arial, sans-serif; direction: rtl; color: #0f172a; font-size: 11pt; }
  table { border-collapse: collapse; }
</style>
</head>
<body dir="rtl">
  <table style="width:100%;border:2px solid #0f172a;margin-bottom:12px;">
    <tr>
      <td style="width:28%;padding:8px;font-size:9.5pt;vertical-align:top;">
        <div><strong>آموزشگاه:</strong> ${escapeHtml(d.schoolName || '....................')}</div>
        <div><strong>دبیر:</strong> ${escapeHtml(d.teacherName || '....................')}</div>
        <div><strong>درس:</strong> ${escapeHtml(d.lesson)} — پایه ${gradeLabel}</div>
      </td>
      <td style="width:44%;padding:8px;text-align:center;vertical-align:middle;">
        <div style="font-size:9pt;color:#475569;">باسمه تعالی</div>
        <div style="font-size:14pt;font-weight:bold;margin:4px 0;">${escapeHtml(d.title)}</div>
        ${isTeacher ? `<div style="font-size:9.5pt;color:#065f46;font-weight:bold;">(نسخه معلم — همراه پاسخنامه تشریحی و بارم‌بندی)</div>` : ''}
      </td>
      <td style="width:28%;padding:8px;font-size:9.5pt;vertical-align:top;text-align:right;">
        <div><strong>نام و نام خانوادگی:</strong> ................</div>
        <div><strong>مدت زمان:</strong> ${d.durationMinutes} دقیقه</div>
        <div><strong>بارم کل:</strong> ${totalPts} نمره</div>
      </td>
    </tr>
  </table>
  ${
    d.instructions
      ? `<div style="font-size:9.5pt;padding:5px 8px;background:#f8fafc;border:1px solid #cbd5e1;margin-bottom:10px;"><strong>تذکرات:</strong> ${escapeHtml(d.instructions)}</div>`
      : ''
  }
  ${questionsHtml}
  <div style="text-align:center;font-size:9pt;color:#64748b;margin-top:12px;">موفق و پیروز باشید</div>
</body>
</html>`;

  const safeFileBase = (isTeacher ? 'exam-teacher-key' : 'exam-student') + '-' + Date.now();
  res.setHeader('Content-Type', 'application/msword; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${safeFileBase}.doc"`);
  res.send('\uFEFF' + html);
});

export default router;
