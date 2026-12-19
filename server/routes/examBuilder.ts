import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { authenticateRequest, logAudit, requireTeacher } from '../auth.ts';
import { db } from '../db.ts';
import {
  computeSuggestedPoints,
  findSwapCandidates,
  generateSmartExamProposal,
  getApprovedInventory,
} from '../examBuilder.ts';
import { toCanonicalUtcIso } from '../time.ts';

const router = Router();
router.use(authenticateRequest, requireTeacher);

router.get('/inventory', (req, res) => {
  const grade = Number(req.query.grade || 7);
  if (![7, 8, 9].includes(grade)) {
    res.status(400).json({ error: 'پایه تحصیلی نامعتبر است.' });
    return;
  }
  const lesson = String(req.query.lesson || 'ریاضی').trim() || 'ریاضی';
  res.json(getApprovedInventory(grade, lesson));
});

const generateSchema = z.object({
  grade: z.union([z.literal(7), z.literal(8), z.literal(9)]),
  lesson: z.string().trim().default('ریاضی'),
  chapters: z.array(z.string().trim().min(1)).default([]),
  topics: z.array(z.string().trim().min(1)).optional(),
  totalQuestions: z.number().int().min(1).max(100),
  totalPoints: z.number().min(0.5).max(200).default(20),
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
  typeQuotas: z.record(z.string(), z.number().int().min(0).max(100)).optional(),
  difficultyRatios: z
    .object({
      easy: z.number().min(0).max(100),
      medium: z.number().min(0).max(100),
      hard: z.number().min(0).max(100),
    })
    .optional(),
  excludeQuestionIds: z.array(z.number().int().positive()).optional(),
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
    currentPoints: z.array(z.number().min(0.25).max(100)).min(1),
    targetTotalPoints: z.number().min(0.5).max(200),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'مقادیر بارم نامعتبر است.' });
    return;
  }
  const suggested = computeSuggestedPoints(parsed.data.currentPoints, parsed.data.targetTotalPoints);
  res.json({ suggestedPoints: suggested });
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
// Exam Blueprints / Templates CRUD
// =====================================
const blueprintSchema = z.object({
  title: z.string().trim().min(2, 'عنوان آزمون الزامی است').max(150),
  grade: z.union([z.literal(7), z.literal(8), z.literal(9)]),
  lesson: z.string().trim().default('ریاضی'),
  examKind: z.enum(['continuous', 'term1', 'term2', 'custom']).default('custom'),
  totalPoints: z.number().min(0.5).max(200).default(20),
  durationMinutes: z.number().int().min(5).max(300).default(45),
  config: z.record(z.string(), z.unknown()).default({}),
  selectedQuestions: z
    .array(
      z.object({
        questionId: z.number().int().positive(),
        order: z.number().int().min(1),
        points: z.number().min(0.25).max(100),
        overridePromptHtml: z.string().max(15000).optional(),
      })
    )
    .default([]),
  isTemplate: z.boolean().default(false),
  headerSchoolName: z.string().max(150).default(''),
  headerTeacherName: z.string().max(150).default(''),
  headerInstructions: z.string().max(1000).default(''),
});

router.get('/blueprints', (_req, res) => {
  const rows = db
    .prepare(`SELECT * FROM exam_blueprints ORDER BY updated_at DESC, id DESC`)
    .all() as Array<Record<string, unknown>>;

  res.json({
    blueprints: rows.map((r) => ({
      id: Number(r.id),
      title: String(r.title),
      grade: Number(r.grade),
      lesson: String(r.lesson || 'ریاضی'),
      examKind: String(r.exam_kind || 'custom'),
      totalPoints: Number(r.total_points || 20),
      durationMinutes: Number(r.duration_minutes || 45),
      config: JSON.parse(String(r.config_json || '{}')),
      selectedQuestions: JSON.parse(String(r.selected_questions_json || '[]')),
      isTemplate: Boolean(r.is_template),
      headerSchoolName: String(r.header_school_name || ''),
      headerTeacherName: String(r.header_teacher_name || ''),
      headerInstructions: String(r.header_instructions || ''),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    })),
  });
});

router.post('/blueprints', (req, res) => {
  const parsed = blueprintSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'اطلاعات الگو نامعتبر است.' });
    return;
  }
  const d = parsed.data;
  const info = db
    .prepare(
      `INSERT INTO exam_blueprints (
         title, grade, lesson, exam_kind, total_points, duration_minutes,
         config_json, selected_questions_json, is_template,
         header_school_name, header_teacher_name, header_instructions, created_by_profile_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      d.title,
      d.grade,
      d.lesson,
      d.examKind,
      d.totalPoints,
      d.durationMinutes,
      JSON.stringify(d.config),
      JSON.stringify(d.selectedQuestions),
      d.isTemplate ? 1 : 0,
      d.headerSchoolName,
      d.headerTeacherName,
      d.headerInstructions,
      req.user!.profileId
    );
  const id = Number(info.lastInsertRowid);
  logAudit({
    actorProfileId: req.user?.profileId ?? null,
    actorRole: req.user?.role,
    eventType: 'exam_blueprint_created',
    entityType: 'exam_blueprint',
    entityId: id,
    details: { title: d.title, grade: d.grade },
    ipAddress: req.ip,
  });
  res.status(201).json({ id });
});

router.put('/blueprints/:id', (req, res) => {
  const id = Number(req.params.id);
  const parsed = blueprintSchema.safeParse(req.body);
  if (!Number.isInteger(id) || id <= 0 || !parsed.success) {
    res.status(400).json({ error: parsed.success ? 'شناسه نامعتبر است.' : parsed.error.issues[0]?.message || 'ورودی نامعتبر' });
    return;
  }
  const d = parsed.data;
  const info = db
    .prepare(
      `UPDATE exam_blueprints
       SET title = ?, grade = ?, lesson = ?, exam_kind = ?, total_points = ?, duration_minutes = ?,
           config_json = ?, selected_questions_json = ?, is_template = ?,
           header_school_name = ?, header_teacher_name = ?, header_instructions = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    )
    .run(
      d.title,
      d.grade,
      d.lesson,
      d.examKind,
      d.totalPoints,
      d.durationMinutes,
      JSON.stringify(d.config),
      JSON.stringify(d.selectedQuestions),
      d.isTemplate ? 1 : 0,
      d.headerSchoolName,
      d.headerTeacherName,
      d.headerInstructions,
      id
    );
  if (info.changes === 0) {
    res.status(404).json({ error: 'الگوی آزمون یافت نشد.' });
    return;
  }
  res.json({ ok: true });
});

router.post('/blueprints/:id/duplicate', (req, res) => {
  const id = Number(req.params.id);
  const src = db.prepare(`SELECT * FROM exam_blueprints WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
  if (!src) {
    res.status(404).json({ error: 'الگو یافت نشد.' });
    return;
  }
  const info = db
    .prepare(
      `INSERT INTO exam_blueprints (
         title, grade, lesson, exam_kind, total_points, duration_minutes,
         config_json, selected_questions_json, is_template,
         header_school_name, header_teacher_name, header_instructions, created_by_profile_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      `${String(src.title)} (کپی)`,
      src.grade,
      src.lesson,
      src.exam_kind,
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

router.delete('/blueprints/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'شناسه نامعتبر است.' });
    return;
  }
  db.prepare(`DELETE FROM exam_blueprints WHERE id = ?`).run(id);
  res.json({ ok: true });
});

router.post('/blueprints/create-online-exam', (req, res) => {
  const schema = z.object({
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
    res.status(404).json({ error: 'کلاس انتخاب‌شده یافت نشد.' });
    return;
  }

  // Strictly enforce ONLY approved, non-archived questions enter exams
  const qRows = db
    .prepare(`SELECT id, chapter, topic, approval_status, is_archived FROM questions WHERE id = ?`)
  ;
  const chaptersSet = new Set<string>();
  const topicsSet = new Set<string>();
  for (const item of d.questions) {
    const q = qRows.get(item.questionId) as
      | { id: number; chapter: string; topic: string; approval_status: string; is_archived: number }
      | undefined;
    if (!q || q.approval_status !== 'approved' || q.is_archived === 1) {
      res.status(400).json({
        error: `سؤال #${item.questionId} تأییدشده نیست یا آرشیو شده است و نمی‌تواند وارد آزمون شود.`,
      });
      return;
    }
    if (q.chapter) chaptersSet.add(q.chapter);
    if (q.topic) topicsSet.add(q.topic);
  }

  const nowMs = Date.now();
  const startIso = d.startAt ? toCanonicalUtcIso(d.startAt) || new Date(nowMs + 3600 * 1000).toISOString() : new Date(nowMs + 3600 * 1000).toISOString();
  const endIso = d.endAt ? toCanonicalUtcIso(d.endAt) || new Date(nowMs + 7200 * 1000).toISOString() : new Date(nowMs + 3600 * 1000 + d.durationMinutes * 60 * 1000).toISOString();
  const accessCode = d.accessCode && d.accessCode.length >= 3 ? d.accessCode : String(crypto.randomInt(100000, 999999));

  const computedTotal = Math.round(d.questions.reduce((acc, q) => acc + q.points, 0) * 4) / 4;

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
      questionCount: d.questions.length,
      totalPoints: computedTotal,
    },
    ipAddress: req.ip,
  });

  res.status(201).json({ examId, accessCode, totalPoints: computedTotal });
});

export default router;
