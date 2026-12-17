import { db } from './db.ts';
import { autoGradeSession } from './grading.ts';
import { nowUtcIso, parseUtcMs } from './time.ts';

export interface DeadlineSessionLike {
  status: string;
  server_deadline_at: string | null;
  extra_minutes: number;
  is_timed: number;
  end_at: string;
}

const SERVER_DEADLINE_GRACE_MS = 15000;

export function getEffectiveSessionDeadlineMs(session: DeadlineSessionLike): number {
  const extraMs = Math.max(0, Number(session.extra_minutes) || 0) * 60000;
  const examEndMs = parseUtcMs(session.end_at);
  const serverDeadlineMs = session.server_deadline_at ? parseUtcMs(session.server_deadline_at) : Number.NaN;

  // For reopened sessions, the teacher explicitly granted a new deadline in server_deadline_at
  if (session.status === 'reopened' && !Number.isNaN(serverDeadlineMs)) {
    return serverDeadlineMs + extraMs;
  }

  if (session.is_timed && !Number.isNaN(serverDeadlineMs)) {
    // Allow extra_minutes granted by teacher to extend past original exam.end_at if needed
    const cappedExamEndMs = Number.isNaN(examEndMs) ? Number.POSITIVE_INFINITY : examEndMs + extraMs;
    return Math.min(serverDeadlineMs + extraMs, cappedExamEndMs);
  }

  return Number.isNaN(examEndMs) ? Date.now() + extraMs : examEndMs + extraMs;
}

export function getServerRemainingSeconds(session: DeadlineSessionLike, nowMs = Date.now()): number {
  const deadlineMs = getEffectiveSessionDeadlineMs(session);
  return Math.max(0, Math.floor((deadlineMs - nowMs) / 1000));
}

export function refreshExamOverallStatus(examId: number, nowMs = Date.now()): string | null {
  const exam = db
    .prepare(`SELECT id, class_id, status, start_at, end_at, max_attempts FROM exams WHERE id = ?`)
    .get(examId) as
    | {
        id: number;
        class_id: number;
        status: string;
        start_at: string;
        end_at: string;
        max_attempts: number;
      }
    | undefined;

  if (!exam || exam.status === 'draft' || exam.status === 'archived' || exam.status === 'published') {
    return exam?.status ?? null;
  }

  const startMs = parseUtcMs(exam.start_at);
  const endMs = parseUtcMs(exam.end_at);
  const sessions = db
    .prepare(`SELECT id, student_id, status FROM exam_sessions WHERE exam_id = ?`)
    .all(examId) as Array<{ id: number; student_id: number; status: string }>;

  const activeOrReopenedCount = sessions.filter(
    (s) => s.status === 'in_progress' || s.status === 'reopened'
  ).length;
  const submittedSessions = sessions.filter((s) => s.status === 'submitted');

  const classStudentRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM students WHERE class_id = ?`)
    .get(exam.class_id) as { cnt: number };
  const classStudentCount = classStudentRow.cnt;

  // Count how many students in the class have exhausted all attempts (and none are currently active/reopened)
  let allEligibleFinished = false;
  if (classStudentCount > 0 && activeOrReopenedCount === 0) {
    const attemptCounts = new Map<number, number>();
    for (const s of sessions) {
      attemptCounts.set(s.student_id, (attemptCounts.get(s.student_id) || 0) + 1);
    }
    const maxAttempts = Math.max(1, Number(exam.max_attempts) || 1);
    let finishedCount = 0;
    for (const cnt of attemptCounts.values()) {
      if (cnt >= maxAttempts) finishedCount++;
    }
    allEligibleFinished = finishedCount >= classStudentCount;
  }

  let nextStatus = exam.status;

  if (activeOrReopenedCount > 0) {
    // Keep exam active while at least one student has an active or reopened session
    if (['scheduled', 'ended', 'awaiting_grading', 'graded'].includes(exam.status)) {
      nextStatus = 'active';
    }
  } else if (!Number.isNaN(endMs) && nowMs < endMs && !allEligibleFinished) {
    // Exam window is still open and other students may still enter
    if (exam.status === 'scheduled' && !Number.isNaN(startMs) && nowMs >= startMs) {
      nextStatus = 'active';
    }
  } else if ((!Number.isNaN(endMs) && nowMs >= endMs) || allEligibleFinished) {
    // Window ended or every eligible student finished, with zero open sessions
    if (submittedSessions.length === 0) {
      nextStatus = 'ended';
    } else {
      const unconfirmedRow = db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM exam_sessions es
           JOIN exam_questions eq ON eq.exam_id = es.exam_id
           LEFT JOIN grading_results gr ON gr.session_id = es.id AND gr.exam_question_id = eq.id
           WHERE es.exam_id = ? AND es.status = 'submitted' AND (gr.id IS NULL OR gr.is_confirmed = 0)`
        )
        .get(examId) as { cnt: number };

      if (unconfirmedRow.cnt > 0) {
        nextStatus = exam.status === 'grading' ? 'grading' : 'awaiting_grading';
      } else {
        nextStatus = 'graded';
      }
    }
  }

  if (nextStatus !== exam.status) {
    db.prepare(`UPDATE exams SET status = ?, updated_at = ? WHERE id = ?`).run(
      nextStatus,
      nowUtcIso(),
      examId
    );
  }

  return nextStatus;
}

export function finalizeExpiredSessionIfNeeded(sessionId: number, nowMs = Date.now()): boolean {
  const finalizeTx = db.transaction(() => {
    const session = db
      .prepare(
        `SELECT es.id, es.exam_id, es.status, es.server_deadline_at, es.extra_minutes, e.is_timed, e.end_at
         FROM exam_sessions es
         JOIN exams e ON e.id = es.exam_id
         WHERE es.id = ?`
      )
      .get(sessionId) as
      | (DeadlineSessionLike & { id: number; exam_id: number })
      | undefined;

    if (!session || session.status === 'submitted') return false;

    const deadlineMs = getEffectiveSessionDeadlineMs(session);
    if (nowMs <= deadlineMs + SERVER_DEADLINE_GRACE_MS) {
      return false;
    }

    const nowIso = nowUtcIso();
    const upd = db
      .prepare(
        `UPDATE exam_sessions
         SET status = 'submitted',
             submitted_at = COALESCE(submitted_at, ?),
             submission_idempotency_key = COALESCE(submission_idempotency_key, 'auto_timeout_' || id)
         WHERE id = ? AND status IN ('in_progress', 'reopened')`
      )
      .run(nowIso, sessionId);

    if (upd.changes === 0) return false;

    autoGradeSession(sessionId);
    refreshExamOverallStatus(session.exam_id, nowMs);
    return true;
  });

  return finalizeTx.immediate();
}
