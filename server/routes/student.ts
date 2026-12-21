import crypto from 'crypto';
import { Router } from 'express';
import fs from 'fs';
import multer from 'multer';
import path from 'path';
import { z } from 'zod';
import { authenticateRequest, logAudit, requireStudent } from '../auth.ts';
import { db, UPLOAD_DIR } from '../db.ts';
import {
  finalizeExpiredSessionIfNeeded,
  getEffectiveSessionDeadlineMs,
  getServerRemainingSeconds,
  refreshExamOverallStatus,
} from '../examLifecycle.ts';
import { autoGradeSession, VariantQuestionPayload } from '../grading.ts';
import { nowUtcIso, parseUtcMs } from '../time.ts';
import { validateUploadedImageFile } from '../uploadSecurity.ts';

const router = Router();
router.use(authenticateRequest, requireStudent);

const answerUploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = path.join(UPLOAD_DIR, 'answers');
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
    const safeExt = ['.jpg', '.jpeg', '.png', '.webp'].includes(ext) ? ext : '.jpg';
    cb(null, `${Date.now()}_${crypto.randomBytes(8).toString('hex')}${safeExt}`);
  },
});

const uploadAnswerImage = multer({
  storage: answerUploadStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = String(file.mimetype || '').toLowerCase();
    if (
      ext === '.svg' ||
      mime === 'image/svg+xml' ||
      !['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(mime) ||
      (ext && !['.jpg', '.jpeg', '.png', '.webp'].includes(ext))
    ) {
      cb(new Error('فقط تصاویر واقعی با فرمت JPG، PNG یا WebP مجاز هستند.'));
      return;
    }
    cb(null, true);
  },
});

function sanitizeQuestionForStudent(vq: VariantQuestionPayload, revealAnswers: boolean) {
  const base: Record<string, unknown> = {
    examQuestionId: vq.examQuestionId,
    questionId: vq.questionId,
    type: vq.type,
    promptHtml: vq.promptHtml,
    imageUrl: vq.imageUrl,
    images: Array.isArray(vq.images)
      ? vq.images.map((m) => ({
          url: m.url,
          description: m.description || '',
          placement: m.placement || 'after',
        }))
      : vq.imageUrl
      ? [{ url: vq.imageUrl, description: '', placement: 'after' }]
      : [],
    diagramJson: vq.diagramJson,
    points: vq.points,
  };

  if (vq.type === 'mcq' && Array.isArray(vq.options)) {
    base.options = vq.options.map((o, idx) => ({
      index: idx,
      label: o.label,
      ...(revealAnswers ? { isCorrect: Boolean(o.isCorrect) } : {}),
    }));
  }

  if (vq.type === 'matching' && Array.isArray(vq.matchingPairs)) {
    base.matchingLefts = vq.matchingPairs.map((p, idx) => ({ index: idx, text: p.left }));
    base.matchingRights = vq.shuffledRights || vq.matchingPairs.map((p) => p.right);
    if (revealAnswers) {
      base.correctPairs = vq.matchingPairs;
    }
  }

  if (revealAnswers) {
    base.correctAnswer = vq.correctAnswer;
  }

  return base;
}

router.get('/dashboard', (req, res) => {
  const studentId = req.user!.studentId!;
  const classId = req.user!.classId;

  if (!classId) {
    res.json({ exams: [], unreadNotifications: 0, serverNow: nowUtcIso() });
    return;
  }

  const nowMs = Date.now();

  // First finalize any expired sessions belonging to this student
  const openStudentSessions = db
    .prepare(
      `SELECT id FROM exam_sessions
       WHERE student_id = ? AND status IN ('in_progress', 'reopened')`
    )
    .all(studentId) as Array<{ id: number }>;
  for (const s of openStudentSessions) {
    finalizeExpiredSessionIfNeeded(s.id, nowMs);
  }

  const classExamIds = db
    .prepare(`SELECT id FROM exams WHERE class_id = ? AND status NOT IN ('draft', 'archived', 'published')`)
    .all(classId) as Array<{ id: number }>;
  for (const exRow of classExamIds) {
    refreshExamOverallStatus(exRow.id, nowMs);
  }

  const exams = db
    .prepare(
      `SELECT e.id, e.title, e.grade, e.lesson, e.chapters_json, e.start_at, e.end_at,
              e.is_timed, e.duration_minutes, e.total_points, e.max_attempts, e.status, e.is_makeup,
              (SELECT COUNT(*) FROM exam_questions eq WHERE eq.exam_id = e.id) AS question_count
       FROM exams e
       WHERE e.class_id = ? AND e.status != 'draft' AND e.status != 'archived'
       ORDER BY e.start_at DESC`
    )
    .all(classId) as Array<Record<string, unknown>>;

  const enriched = exams.map((exam) => {
    const sessions = db
      .prepare(
        `SELECT id, attempt_number, status, started_at, submitted_at, server_deadline_at, extra_minutes
         FROM exam_sessions
         WHERE exam_id = ? AND student_id = ?
         ORDER BY attempt_number DESC`
      )
      .all(exam.id, studentId) as Array<{
      id: number;
      attempt_number: number;
      status: string;
      started_at: string;
      submitted_at: string | null;
      server_deadline_at: string | null;
      extra_minutes: number;
    }>;

    const latest = sessions[0] || null;
    let latestSession: Record<string, unknown> | null = null;
    if (latest) {
      const deadlineMs = getEffectiveSessionDeadlineMs({
        status: latest.status,
        server_deadline_at: latest.server_deadline_at,
        extra_minutes: latest.extra_minutes,
        is_timed: Number(exam.is_timed),
        end_at: String(exam.end_at),
      });
      const serverRemainingSeconds =
        latest.status === 'submitted' ? 0 : Math.max(0, Math.floor((deadlineMs - nowMs) / 1000));
      latestSession = {
        id: latest.id,
        attempt_number: latest.attempt_number,
        status: latest.status,
        started_at: latest.started_at,
        submitted_at: latest.submitted_at,
        effectiveDeadlineAt: new Date(deadlineMs).toISOString(),
        serverRemainingSeconds,
      };
    }

    let publishedScore: number | null = null;
    if (exam.status === 'published' && latest?.status === 'submitted') {
      const scoreRow = db
        .prepare(
          `SELECT COALESCE(SUM(awarded_points), 0) AS total_awarded
           FROM grading_results
           WHERE session_id = ? AND is_confirmed = 1`
        )
        .get(latest.id) as { total_awarded: number };
      publishedScore = scoreRow.total_awarded;
    }

    return {
      id: exam.id,
      title: exam.title,
      grade: exam.grade,
      lesson: exam.lesson,
      chapters: JSON.parse(String(exam.chapters_json || '[]')),
      startAt: exam.start_at,
      endAt: exam.end_at,
      isTimed: Boolean(exam.is_timed),
      durationMinutes: exam.duration_minutes,
      totalPoints: exam.total_points,
      maxAttempts: exam.max_attempts,
      status: exam.status,
      isMakeup: Boolean(exam.is_makeup),
      questionCount: exam.question_count,
      attemptsUsed: sessions.length,
      latestSession,
      publishedScore,
    };
  });

  const notifCount = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM notifications
       WHERE is_read = 0 AND (recipient_profile_id = ? OR (recipient_profile_id IS NULL AND class_id = ?))`
    )
    .get(req.user!.profileId, classId) as { cnt: number };

  res.json({
    exams: enriched,
    unreadNotifications: notifCount.cnt,
    serverNow: nowUtcIso(),
  });
});

router.get('/notifications', (req, res) => {
  const rows = db
    .prepare(
      `SELECT id, type, title, message, exam_id, is_read, created_at
       FROM notifications
       WHERE recipient_profile_id = ? OR (recipient_profile_id IS NULL AND class_id = ?)
       ORDER BY created_at DESC
       LIMIT 50`
    )
    .all(req.user!.profileId, req.user!.classId) as Array<Record<string, unknown>>;

  res.json({ notifications: rows });
});

router.post('/notifications/:id/read', (req, res) => {
  db.prepare(
    `UPDATE notifications SET is_read = 1
     WHERE id = ? AND (recipient_profile_id = ? OR (recipient_profile_id IS NULL AND class_id = ?))`
  ).run(req.params.id, req.user!.profileId, req.user!.classId);
  res.json({ ok: true });
});

const startExamSchema = z.object({
  accessCode: z.string().trim().min(1, 'کد اختصاصی آزمون الزامی است'),
});

const ACCESS_CODE_WINDOW_MS = 10 * 60 * 1000;
const ACCESS_CODE_MAX_FAILS = 8;
const accessCodeFails = new Map<string, number[]>();

function isAccessCodeBlocked(studentId: number, examId: number): { blocked: boolean; retryAfterSeconds: number } {
  const key = `${studentId}:${examId}`;
  const now = Date.now();
  const recent = (accessCodeFails.get(key) || []).filter((ts) => now - ts < ACCESS_CODE_WINDOW_MS);
  if (recent.length > 0) accessCodeFails.set(key, recent);
  else accessCodeFails.delete(key);
  if (recent.length >= ACCESS_CODE_MAX_FAILS) {
    return {
      blocked: true,
      retryAfterSeconds: Math.max(1, Math.ceil((ACCESS_CODE_WINDOW_MS - (now - recent[0])) / 1000)),
    };
  }
  return { blocked: false, retryAfterSeconds: 0 };
}

function recordAccessCodeFailure(studentId: number, examId: number): void {
  const key = `${studentId}:${examId}`;
  const now = Date.now();
  const recent = (accessCodeFails.get(key) || []).filter((ts) => now - ts < ACCESS_CODE_WINDOW_MS);
  recent.push(now);
  accessCodeFails.set(key, recent);
  if (accessCodeFails.size > 2000) {
    for (const [k, list] of accessCodeFails.entries()) {
      if (list.every((ts) => now - ts >= ACCESS_CODE_WINDOW_MS)) accessCodeFails.delete(k);
    }
  }
}

router.post('/exams/:examId/start', (req, res) => {
  const parsed = startExamSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'کد آزمون نامعتبر است' });
    return;
  }

  const examId = Number(req.params.examId);
  const studentId = req.user!.studentId!;
  const classId = req.user!.classId;
  const nowMs = Date.now();
  const nowIso = nowUtcIso();

  const rate = isAccessCodeBlocked(studentId, examId);
  if (rate.blocked) {
    res.setHeader('Retry-After', String(rate.retryAfterSeconds));
    logAudit({
      actorProfileId: req.user!.profileId,
      actorRole: 'student',
      eventType: 'exam_access_code_rate_limited',
      entityType: 'exam',
      entityId: examId,
      ipAddress: req.ip,
    });
    res.status(429).json({
      error: 'تعداد دفعات وارد کردن کد نادرست بیش از حد مجاز است. لطفاً چند دقیقه دیگر تلاش کنید.',
    });
    return;
  }

  type StartTxResult =
    | { ok: false; status: number; error: string; wrongCode?: boolean }
    | { ok: true; status: number; sessionId: number; resumed: boolean; attemptNumber?: number; versionId?: number };

  const txResult: StartTxResult = db.transaction((): StartTxResult => {
    const exam = db
      .prepare(`SELECT * FROM exams WHERE id = ? AND class_id = ?`)
      .get(examId, classId) as Record<string, unknown> | undefined;

    if (!exam || exam.status === 'draft' || exam.status === 'archived') {
      return { ok: false, status: 404, error: 'آزمون برای کلاس شما یافت نشد.' };
    }

    if (String(exam.access_code).trim() !== parsed.data.accessCode.trim()) {
      return { ok: false, status: 403, error: 'کد اختصاصی آزمون نادرست است.', wrongCode: true };
    }

    const startAt = parseUtcMs(exam.start_at);
    const endAt = parseUtcMs(exam.end_at);

    if (!Number.isNaN(startAt) && nowMs < startAt) {
      return { ok: false, status: 403, error: 'زمان شروع آزمون هنوز فرا نرسیده است.' };
    }

    // Check for existing active/reopened session inside immediate write lock
    const existingSessions = db
      .prepare(`SELECT * FROM exam_sessions WHERE exam_id = ? AND student_id = ? ORDER BY attempt_number DESC`)
      .all(examId, studentId) as Array<Record<string, unknown>>;

    const openSession = existingSessions.find((s) => s.status === 'in_progress' || s.status === 'reopened');
    if (openSession) {
      if (finalizeExpiredSessionIfNeeded(Number(openSession.id), nowMs)) {
        return { ok: false, status: 403, error: 'مهلت آزمون قبلی شما به پایان رسیده و ثبت شده است.' };
      }
      return { ok: true, status: 200, sessionId: Number(openSession.id), resumed: true };
    }

    if (!Number.isNaN(endAt) && nowMs > endAt) {
      return { ok: false, status: 403, error: 'مهلت شرکت در این آزمون به پایان رسیده است.' };
    }

    if (existingSessions.length >= Number(exam.max_attempts)) {
      return { ok: false, status: 403, error: 'تعداد دفعات مجاز شرکت در این آزمون تکمیل شده است.' };
    }

    // Pick approved version (or create default version on the fly if none approved yet)
    let versions = db
      .prepare(`SELECT id FROM exam_versions WHERE exam_id = ? AND is_approved = 1 ORDER BY id ASC`)
      .all(examId) as Array<{ id: number }>;

    if (versions.length === 0) {
      const fallbackVersion = db
        .prepare(`SELECT id FROM exam_versions WHERE exam_id = ? ORDER BY id ASC LIMIT 1`)
        .get(examId) as { id: number } | undefined;

      if (fallbackVersion) {
        versions = [fallbackVersion];
      } else {
        const eqRows = db
          .prepare(
            `SELECT eq.id AS examQuestionId, eq.question_id AS questionId, eq.points,
                    q.type, q.prompt_html AS promptHtml, q.image_url AS imageUrl,
                    q.diagram_json AS diagramJson, q.correct_answer_json AS correctAnswerJson
             FROM exam_questions eq
             JOIN questions q ON q.id = eq.question_id
             WHERE eq.exam_id = ?
             ORDER BY eq.question_order ASC`
          )
          .all(examId) as Array<Record<string, unknown>>;

        const payload: VariantQuestionPayload[] = eqRows.map((row) => {
          const correctMeta = JSON.parse(String(row.correctAnswerJson || '{}'));
          const primaryUrl = String(row.imageUrl || '');
          const rawMedia = Array.isArray(correctMeta.media)
            ? (correctMeta.media as Array<Record<string, unknown>>)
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
          if (primaryUrl && !images.some((img) => img.url === primaryUrl)) {
            images.unshift({ url: primaryUrl, description: '', placement: 'after' });
          }
          const item: VariantQuestionPayload = {
            examQuestionId: Number(row.examQuestionId),
            questionId: Number(row.questionId),
            type: String(row.type),
            promptHtml: String(row.promptHtml),
            imageUrl: primaryUrl || images[0]?.url || '',
            images,
            diagramJson: String(row.diagramJson || ''),
            points: Number(row.points),
          };
          if (item.type === 'mcq') {
            item.options = db
              .prepare(`SELECT id, label, is_correct AS isCorrect FROM question_options WHERE question_id = ? ORDER BY option_order ASC`)
              .all(item.questionId) as Array<{ id: number; label: string; isCorrect: boolean }>;
          } else if (item.type === 'matching') {
            const pairs = Array.isArray(correctMeta.pairs) ? correctMeta.pairs : [];
            item.matchingPairs = pairs;
            item.shuffledRights = pairs.map((p: { right: string }) => p.right);
          } else {
            item.correctAnswer = String(correctMeta.value ?? correctMeta.text ?? '');
          }
          return item;
        });

        const vRes = db
          .prepare(
            `INSERT INTO exam_versions (exam_id, version_code, question_order_json, variant_payload_json, is_approved)
             VALUES (?, 'A', ?, ?, 1)`
          )
          .run(examId, JSON.stringify(payload.map((p) => p.examQuestionId)), JSON.stringify(payload));
        versions = [{ id: Number(vRes.lastInsertRowid) }];
      }
    }

    const assignedVersion = versions[(studentId + existingSessions.length) % versions.length];
    const nextAttempt = existingSessions.length + 1;

    let serverDeadlineAt: string | null = new Date(endAt).toISOString();
    if (exam.is_timed && exam.duration_minutes) {
      const durationEnd = nowMs + Number(exam.duration_minutes) * 60000;
      serverDeadlineAt = new Date(Math.min(durationEnd, endAt)).toISOString();
    }

    const insertRes = db
      .prepare(
        `INSERT INTO exam_sessions (exam_id, student_id, version_id, attempt_number, started_at, server_deadline_at, status, last_heartbeat_at)
         VALUES (?, ?, ?, ?, ?, ?, 'in_progress', ?)`
      )
      .run(examId, studentId, assignedVersion.id, nextAttempt, nowIso, serverDeadlineAt, nowIso);

    refreshExamOverallStatus(examId, nowMs);

    return {
      ok: true,
      status: 201,
      sessionId: Number(insertRes.lastInsertRowid),
      resumed: false,
      attemptNumber: nextAttempt,
      versionId: assignedVersion.id,
    };
  }).immediate();

  if (!txResult.ok) {
    if (txResult.wrongCode) {
      recordAccessCodeFailure(studentId, examId);
    }
    res.status(txResult.status).json({ error: txResult.error });
    return;
  }

  accessCodeFails.delete(`${studentId}:${examId}`);

  if (!txResult.resumed) {
    logAudit({
      actorProfileId: req.user!.profileId,
      actorRole: 'student',
      eventType: 'exam_start',
      entityType: 'exam_session',
      entityId: txResult.sessionId,
      details: {
        examId,
        attempt: txResult.attemptNumber,
        versionId: txResult.versionId,
      },
      ipAddress: req.ip,
    });
  }

  res.status(txResult.status).json({ sessionId: txResult.sessionId, resumed: txResult.resumed });
});

router.get('/sessions/:sessionId', (req, res) => {
  const sessionId = Number(req.params.sessionId);
  const studentId = req.user!.studentId!;
  const nowMs = Date.now();

  const session = db
    .prepare(
      `SELECT es.*, e.title, e.grade, e.lesson, e.is_timed, e.duration_minutes, e.total_points, e.end_at, e.status AS exam_status,
              ev.version_code, ev.variant_payload_json
       FROM exam_sessions es
       JOIN exams e ON e.id = es.exam_id
       LEFT JOIN exam_versions ev ON ev.id = es.version_id
       WHERE es.id = ? AND es.student_id = ?`
    )
    .get(sessionId, studentId) as Record<string, unknown> | undefined;

  if (!session) {
    res.status(404).json({ error: 'برگه آزمون یافت نشد.' });
    return;
  }

  if (session.status !== 'submitted') {
    finalizeExpiredSessionIfNeeded(sessionId, nowMs);
  }

  const refreshed = db
    .prepare(
      `SELECT es.status, es.submitted_at, es.server_deadline_at, es.extra_minutes, es.leave_count,
              e.status AS exam_status, e.is_timed, e.end_at
       FROM exam_sessions es
       JOIN exams e ON e.id = es.exam_id
       WHERE es.id = ?`
    )
    .get(sessionId) as {
    status: string;
    submitted_at: string | null;
    server_deadline_at: string | null;
    extra_minutes: number;
    leave_count: number;
    exam_status: string;
    is_timed: number;
    end_at: string;
  };

  const revealAnswers = refreshed.exam_status === 'published' && refreshed.status === 'submitted';
  const payload: VariantQuestionPayload[] = JSON.parse(String(session.variant_payload_json || '[]'));

  const questions = payload.map((vq) => sanitizeQuestionForStudent(vq, revealAnswers));

  const savedAnswers = db
    .prepare(`SELECT id, exam_question_id, client_version, answer_text, answer_json, updated_at FROM answers WHERE session_id = ?`)
    .all(sessionId) as Array<{
    id: number;
    exam_question_id: number;
    client_version: number;
    answer_text: string;
    answer_json: string;
    updated_at: string;
  }>;

  const files = db
    .prepare(`SELECT id, answer_id, file_name, mime_type, size_bytes, client_file_id, created_at FROM answer_files WHERE session_id = ?`)
    .all(sessionId) as Array<{
    id: number;
    answer_id: number;
    file_name: string;
    mime_type: string;
    size_bytes: number;
    client_file_id: string;
    created_at: string;
  }>;

  const deadlineMs = getEffectiveSessionDeadlineMs(refreshed);
  const effectiveDeadline = new Date(deadlineMs).toISOString();
  const serverRemainingSeconds =
    refreshed.status === 'submitted' ? 0 : getServerRemainingSeconds(refreshed, nowMs);

  res.json({
    session: {
      id: sessionId,
      examId: session.exam_id,
      title: session.title,
      grade: session.grade,
      lesson: session.lesson,
      versionCode: session.version_code || 'A',
      isTimed: Boolean(session.is_timed),
      totalPoints: session.total_points,
      status: refreshed.status,
      examStatus: refreshed.exam_status,
      startedAt: session.started_at,
      submittedAt: refreshed.submitted_at,
      effectiveDeadlineAt: effectiveDeadline,
      serverRemainingSeconds,
      serverNow: nowUtcIso(),
      leaveCount: refreshed.leave_count,
    },
    questions,
    answers: savedAnswers.map((a) => ({
      examQuestionId: a.exam_question_id,
      clientVersion: Number(a.client_version || 0),
      answerText: a.answer_text,
      answerJson: JSON.parse(a.answer_json || '{}'),
      updatedAt: a.updated_at,
    })),
    files: files.map((f) => {
      const ans = savedAnswers.find((a) => a.id === f.answer_id);
      return {
        id: f.id,
        examQuestionId: ans?.exam_question_id,
        fileName: f.file_name,
        mimeType: f.mime_type,
        sizeBytes: f.size_bytes,
        clientFileId: f.client_file_id,
        url: `/api/files/${f.id}`,
      };
    }),
  });
});

router.post('/sessions/:sessionId/heartbeat', (req, res) => {
  const sessionId = Number(req.params.sessionId);
  const studentId = req.user!.studentId!;
  const session = db
    .prepare(`SELECT id FROM exam_sessions WHERE id = ? AND student_id = ?`)
    .get(sessionId, studentId);
  if (!session) {
    res.status(404).json({ error: 'نشست یافت نشد' });
    return;
  }

  const nowMs = Date.now();
  db.prepare(`UPDATE exam_sessions SET last_heartbeat_at = ? WHERE id = ?`).run(nowUtcIso(), sessionId);
  const expired = finalizeExpiredSessionIfNeeded(sessionId, nowMs);
  const updated = db
    .prepare(
      `SELECT es.status, es.server_deadline_at, es.extra_minutes, e.is_timed, e.end_at
       FROM exam_sessions es
       JOIN exams e ON e.id = es.exam_id
       WHERE es.id = ?`
    )
    .get(sessionId) as {
    status: string;
    server_deadline_at: string | null;
    extra_minutes: number;
    is_timed: number;
    end_at: string;
  };

  const deadlineMs = getEffectiveSessionDeadlineMs(updated);
  const effectiveDeadline = new Date(deadlineMs).toISOString();
  const serverRemainingSeconds =
    updated.status === 'submitted' ? 0 : getServerRemainingSeconds(updated, nowMs);

  res.json({
    status: updated.status,
    expired,
    effectiveDeadlineAt: effectiveDeadline,
    serverRemainingSeconds,
    serverNow: nowUtcIso(),
  });
});

const eventSchema = z.object({
  eventType: z.enum(['page_leave', 'page_return']),
});

router.post('/sessions/:sessionId/event', (req, res) => {
  const parsed = eventSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'رویداد نامعتبر است' });
    return;
  }

  const sessionId = Number(req.params.sessionId);
  const studentId = req.user!.studentId!;
  const session = db
    .prepare(`SELECT id, status FROM exam_sessions WHERE id = ? AND student_id = ?`)
    .get(sessionId, studentId) as { id: number; status: string } | undefined;

  if (!session || session.status === 'submitted') {
    res.json({ ok: true });
    return;
  }

  if (parsed.data.eventType === 'page_leave') {
    db.prepare(`UPDATE exam_sessions SET leave_count = leave_count + 1 WHERE id = ?`).run(sessionId);
  }

  logAudit({
    actorProfileId: req.user!.profileId,
    actorRole: 'student',
    eventType: parsed.data.eventType,
    entityType: 'exam_session',
    entityId: sessionId,
    ipAddress: req.ip,
  });

  res.json({ ok: true });
});

const upsertAnswersSchema = z.object({
  items: z.array(
    z.object({
      examQuestionId: z.number().int().positive(),
      answerText: z.string().max(15000).default(''),
      answerJson: z.record(z.string(), z.unknown()).default({}),
      clientMutationId: z.string().max(120).default(''),
      clientVersion: z.number().int().min(0).max(100000000).optional().default(0),
    })
  ).min(1),
});

router.put('/sessions/:sessionId/answers', (req, res) => {
  const parsed = upsertAnswersSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'فرمت پاسخ نامعتبر است.' });
    return;
  }

  const sessionId = Number(req.params.sessionId);
  const studentId = req.user!.studentId!;
  const nowIso = nowUtcIso();

  type PutAnswerTx =
    | { ok: false; status: number; error: string }
    | { ok: true; appliedCount: number; staleIgnoredCount: number };

  const txResult = db.transaction((): PutAnswerTx => {
    const session = db
      .prepare(`SELECT id, exam_id, status FROM exam_sessions WHERE id = ? AND student_id = ?`)
      .get(sessionId, studentId) as { id: number; exam_id: number; status: string } | undefined;

    if (!session) {
      return { ok: false, status: 404, error: 'نشست آزمون یافت نشد.' };
    }

    if (session.status === 'submitted' || finalizeExpiredSessionIfNeeded(sessionId)) {
      return { ok: false, status: 409, error: 'آزمون قبلاً تحویل داده شده یا مهلت آن به پایان رسیده است.' };
    }

    const validEqIds = new Set(
      (db.prepare(`SELECT id FROM exam_questions WHERE exam_id = ?`).all(session.exam_id) as Array<{ id: number }>).map(
        (r) => r.id
      )
    );

    const stmt = db.prepare(
      `INSERT INTO answers (session_id, exam_question_id, client_mutation_id, client_version, answer_text, answer_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id, exam_question_id) DO UPDATE SET
         client_mutation_id = excluded.client_mutation_id,
         client_version = excluded.client_version,
         answer_text = excluded.answer_text,
         answer_json = excluded.answer_json,
         updated_at = excluded.updated_at
       WHERE excluded.client_version > answers.client_version
          OR (excluded.client_version = 0 AND answers.client_version = 0)`
    );

    let appliedCount = 0;
    let staleIgnoredCount = 0;

    for (const item of parsed.data.items) {
      if (!validEqIds.has(item.examQuestionId)) continue;
      const info = stmt.run(
        sessionId,
        item.examQuestionId,
        item.clientMutationId,
        item.clientVersion,
        item.answerText,
        JSON.stringify(item.answerJson),
        nowIso
      );
      if (info.changes > 0) appliedCount++;
      else staleIgnoredCount++;
    }

    db.prepare(`UPDATE exam_sessions SET last_heartbeat_at = ? WHERE id = ?`).run(nowIso, sessionId);

    return { ok: true, appliedCount, staleIgnoredCount };
  }).immediate();

  if (!txResult.ok) {
    res.status(txResult.status).json({ error: txResult.error });
    return;
  }

  res.json({
    ok: true,
    savedAt: nowIso,
    appliedCount: txResult.appliedCount,
    staleIgnoredCount: txResult.staleIgnoredCount,
  });
});

router.post('/sessions/:sessionId/upload-file', (req, res) => {
  uploadAnswerImage.single('file')(req, res, (uploadErr) => {
    if (uploadErr) {
      if (uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'حجم تصویر پاسخ نباید بیشتر از ۵ مگابایت باشد.' });
        return;
      }
      res.status(400).json({ error: uploadErr instanceof Error ? uploadErr.message : 'خطا در بارگذاری تصویر پاسخ' });
      return;
    }

    const sessionId = Number(req.params.sessionId);
    const studentId = req.user!.studentId!;
    const examQuestionId = Number(req.body.examQuestionId);
    const clientFileId = String(req.body.clientFileId || crypto.randomUUID());

    if (!req.file) {
      res.status(400).json({ error: 'فایل تصویر ارسال نشده است.' });
      return;
    }

    const magicCheck = validateUploadedImageFile({
      filePath: req.file.path,
      originalName: req.file.originalname,
      claimedMime: req.file.mimetype,
    });
    if (!magicCheck.ok) {
      res.status(400).json({ error: magicCheck.error });
      return;
    }

    const session = db
      .prepare(`SELECT id, exam_id, status FROM exam_sessions WHERE id = ? AND student_id = ?`)
      .get(sessionId, studentId) as { id: number; exam_id: number; status: string } | undefined;

    if (!session || session.status === 'submitted' || finalizeExpiredSessionIfNeeded(sessionId)) {
      fs.unlink(req.file.path, () => {});
      res.status(409).json({ error: 'امکان بارگذاری تصویر پس از پایان یا تحویل آزمون وجود ندارد.' });
      return;
    }

    const validEq = db
      .prepare(`SELECT id FROM exam_questions WHERE id = ? AND exam_id = ?`)
      .get(examQuestionId, session.exam_id);
    if (!validEq) {
      fs.unlink(req.file.path, () => {});
      res.status(400).json({ error: 'سؤال معتبر نیست.' });
      return;
    }

    // Deduplicate on offline retry
    const existingFile = db
      .prepare(`SELECT id, file_name, mime_type, size_bytes, client_file_id FROM answer_files WHERE session_id = ? AND client_file_id = ?`)
      .get(sessionId, clientFileId) as Record<string, unknown> | undefined;

    if (existingFile) {
      fs.unlink(req.file.path, () => {});
      res.json({
        file: {
          id: existingFile.id,
          examQuestionId,
          fileName: existingFile.file_name,
          mimeType: existingFile.mime_type,
          sizeBytes: existingFile.size_bytes,
          clientFileId: existingFile.client_file_id,
          url: `/api/files/${existingFile.id}`,
        },
      });
      return;
    }

    const nowIso = nowUtcIso();
    // Ensure answer row exists
    db.prepare(
      `INSERT OR IGNORE INTO answers (session_id, exam_question_id, answer_text, answer_json, updated_at) VALUES (?, ?, '', '{}', ?)`
    ).run(sessionId, examQuestionId, nowIso);
    const answerRow = db
      .prepare(`SELECT id FROM answers WHERE session_id = ? AND exam_question_id = ?`)
      .get(sessionId, examQuestionId) as { id: number };

    const relPath = path.relative(UPLOAD_DIR, req.file.path);
    const info = db
      .prepare(
        `INSERT INTO answer_files (answer_id, session_id, file_name, stored_path, mime_type, size_bytes, client_file_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        answerRow.id,
        sessionId,
        req.file.originalname,
        relPath,
        magicCheck.mimeType,
        req.file.size,
        clientFileId,
        nowIso
      );

    const fileId = Number(info.lastInsertRowid);
    res.status(201).json({
      file: {
        id: fileId,
        examQuestionId,
        fileName: req.file.originalname,
        mimeType: magicCheck.mimeType,
        sizeBytes: req.file.size,
        clientFileId,
        url: `/api/files/${fileId}`,
      },
    });
  });
});

router.delete('/sessions/:sessionId/files/:fileId', (req, res) => {
  const sessionId = Number(req.params.sessionId);
  const fileId = Number(req.params.fileId);
  const studentId = req.user!.studentId!;

  const row = db
    .prepare(
      `SELECT af.id, af.stored_path, es.status
       FROM answer_files af
       JOIN exam_sessions es ON es.id = af.session_id
       WHERE af.id = ? AND af.session_id = ? AND es.student_id = ?`
    )
    .get(fileId, sessionId, studentId) as { id: number; stored_path: string; status: string } | undefined;

  if (!row) {
    res.status(404).json({ error: 'فایل یافت نشد.' });
    return;
  }
  if (row.status === 'submitted') {
    res.status(409).json({ error: 'پس از تحویل آزمون امکان حذف تصویر وجود ندارد.' });
    return;
  }

  db.prepare(`DELETE FROM answer_files WHERE id = ?`).run(fileId);
  const absPath = path.resolve(UPLOAD_DIR, row.stored_path);
  if (absPath.startsWith(UPLOAD_DIR + path.sep)) {
    fs.unlink(absPath, () => {});
  }
  res.json({ ok: true });
});

const submitSchema = z.object({
  idempotencyKey: z.string().min(4).max(120),
});

router.post('/sessions/:sessionId/submit', (req, res) => {
  const parsed = submitSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'شناسه تحویل نامعتبر است.' });
    return;
  }

  const sessionId = Number(req.params.sessionId);
  const studentId = req.user!.studentId!;
  const idempotencyKey = parsed.data.idempotencyKey;
  const nowIso = nowUtcIso();

  type SubmitTxResult =
    | { kind: 'not_found' }
    | { kind: 'already_submitted'; submittedAt: string | null }
    | { kind: 'conflict' }
    | { kind: 'submitted'; examId: number; submittedAt: string };

  const txResult = db.transaction((): SubmitTxResult => {
    const session = db
      .prepare(
        `SELECT id, exam_id, status, submitted_at, submission_idempotency_key
         FROM exam_sessions
         WHERE id = ? AND student_id = ?`
      )
      .get(sessionId, studentId) as
      | {
          id: number;
          exam_id: number;
          status: string;
          submitted_at: string | null;
          submission_idempotency_key: string | null;
        }
      | undefined;

    if (!session) {
      return { kind: 'not_found' };
    }

    if (session.status === 'submitted') {
      if (session.submission_idempotency_key === idempotencyKey) {
        return { kind: 'already_submitted', submittedAt: session.submitted_at };
      }
      return { kind: 'conflict' };
    }

    const upd = db
      .prepare(
        `UPDATE exam_sessions
         SET status = 'submitted',
             submitted_at = ?,
             submission_idempotency_key = ?
         WHERE id = ? AND status IN ('in_progress', 'reopened')`
      )
      .run(nowIso, idempotencyKey, sessionId);

    if (upd.changes === 0) {
      const latest = db
        .prepare(`SELECT status, submitted_at, submission_idempotency_key FROM exam_sessions WHERE id = ?`)
        .get(sessionId) as
        | { status: string; submitted_at: string | null; submission_idempotency_key: string | null }
        | undefined;
      if (latest?.status === 'submitted' && latest.submission_idempotency_key === idempotencyKey) {
        return { kind: 'already_submitted', submittedAt: latest.submitted_at };
      }
      return { kind: 'conflict' };
    }

    autoGradeSession(sessionId);
    refreshExamOverallStatus(session.exam_id);

    return { kind: 'submitted', examId: session.exam_id, submittedAt: nowIso };
  }).immediate();

  if (txResult.kind === 'not_found') {
    res.status(404).json({ error: 'برگه آزمون یافت نشد.' });
    return;
  }
  if (txResult.kind === 'already_submitted') {
    res.json({ ok: true, alreadySubmitted: true, submittedAt: txResult.submittedAt });
    return;
  }
  if (txResult.kind === 'conflict') {
    res.status(409).json({ error: 'این آزمون قبلاً تحویل داده شده و قفل شده است.' });
    return;
  }

  logAudit({
    actorProfileId: req.user!.profileId,
    actorRole: 'student',
    eventType: 'exam_submit',
    entityType: 'exam_session',
    entityId: sessionId,
    details: { examId: txResult.examId },
    ipAddress: req.ip,
  });

  res.json({ ok: true, submittedAt: txResult.submittedAt });
});

router.get('/sessions/:sessionId/result', (req, res) => {
  const sessionId = Number(req.params.sessionId);
  const studentId = req.user!.studentId!;

  const session = db
    .prepare(
      `SELECT es.*, e.title, e.grade, e.total_points, e.status AS exam_status, ev.variant_payload_json
       FROM exam_sessions es
       JOIN exams e ON e.id = es.exam_id
       LEFT JOIN exam_versions ev ON ev.id = es.version_id
       WHERE es.id = ? AND es.student_id = ?`
    )
    .get(sessionId, studentId) as Record<string, unknown> | undefined;

  if (!session) {
    res.status(404).json({ error: 'برگه یافت نشد.' });
    return;
  }

  if (session.exam_status !== 'published' || session.status !== 'submitted') {
    res.status(403).json({ error: 'نتیجه این آزمون هنوز توسط معلم منتشر نشده است.' });
    return;
  }

  const payload: VariantQuestionPayload[] = JSON.parse(String(session.variant_payload_json || '[]'));
  const answers = db
    .prepare(`SELECT id, exam_question_id, answer_text, answer_json FROM answers WHERE session_id = ?`)
    .all(sessionId) as Array<{ id: number; exam_question_id: number; answer_text: string; answer_json: string }>;
  const grades = db
    .prepare(`SELECT * FROM grading_results WHERE session_id = ?`)
    .all(sessionId) as Array<Record<string, unknown>>;
  const files = db
    .prepare(`SELECT id, answer_id, file_name FROM answer_files WHERE session_id = ?`)
    .all(sessionId) as Array<{ id: number; answer_id: number; file_name: string }>;
  const questionExplanations = db
    .prepare(
      `SELECT DISTINCT q.id, q.solution_explanation
       FROM exam_questions eq
       JOIN questions q ON q.id = eq.question_id
       WHERE eq.exam_id = ?`
    )
    .all(session.exam_id) as Array<{ id: number; solution_explanation: string }>;

  const ansMap = new Map(answers.map((a) => [a.exam_question_id, a]));
  const gradeMap = new Map(grades.map((g) => [Number(g.exam_question_id), g]));
  const explanationMap = new Map(questionExplanations.map((qe) => [qe.id, qe.solution_explanation || '']));
  const filesByAnswer = new Map<number, Array<{ id: number; answer_id: number; file_name: string }>>();
  for (const f of files) {
    const arr = filesByAnswer.get(f.answer_id);
    if (arr) arr.push(f);
    else filesByAnswer.set(f.answer_id, [f]);
  }

  const items = payload.map((vq) => {
    const ans = ansMap.get(vq.examQuestionId);
    const gr = gradeMap.get(vq.examQuestionId);
    const itemFiles = ans ? filesByAnswer.get(ans.id) || [] : [];

    return {
      ...sanitizeQuestionForStudent(vq, true),
      solutionExplanation: explanationMap.get(vq.questionId) || '',
      studentAnswerText: ans?.answer_text || '',
      studentAnswerJson: ans ? JSON.parse(ans.answer_json || '{}') : {},
      files: itemFiles.map((f) => ({ id: f.id, fileName: f.file_name, url: `/api/files/${f.id}` })),
      maxPoints: gr ? Number(gr.max_points) : vq.points,
      awardedPoints: gr && gr.awarded_points !== null ? Number(gr.awarded_points) : 0,
      teacherComment: gr ? String(gr.teacher_comment || '') : '',
      isAutoGraded: gr ? Boolean(gr.is_auto_graded) : false,
    };
  });

  const totalAwarded = items.reduce((sum, i) => sum + i.awardedPoints, 0);

  res.json({
    examTitle: session.title,
    grade: session.grade,
    totalPoints: Number(session.total_points),
    awardedPoints: Math.round(totalAwarded * 100) / 100,
    submittedAt: session.submitted_at,
    items,
  });
});

export default router;
