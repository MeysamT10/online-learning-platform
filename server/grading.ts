import { db } from './db.ts';
import { nowUtcIso } from './time.ts';

export function normalizeDigits(input: string): string {
  const persian = '۰۱۲۳۴۵۶۷۸۹';
  const arabic = '٠١٢٣٤٥٦٧٨٩';
  return input
    .replace(/[۰-۹]/g, (d) => String(persian.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String(arabic.indexOf(d)))
    .replace(/،/g, '.')
    .replace(/٫/g, '.')
    .trim();
}

export interface VariantQuestionPayload {
  examQuestionId: number;
  questionId: number;
  type: string;
  promptHtml: string;
  imageUrl: string;
  images?: Array<{ url: string; description?: string; placement?: 'before' | 'after' | 'inline' }>;
  diagramJson: string;
  points: number;
  options?: Array<{ id?: number; label: string; isCorrect?: boolean }>;
  matchingPairs?: Array<{ left: string; right: string }>;
  shuffledRights?: string[];
  correctAnswer?: string;
  parametricVars?: Record<string, number> | null;
}

export function autoGradeSession(sessionId: number): {
  autoGradedCount: number;
  needsManualCount: number;
} {
  const session = db
    .prepare(`SELECT id, exam_id, version_id FROM exam_sessions WHERE id = ?`)
    .get(sessionId) as { id: number; exam_id: number; version_id: number | null } | undefined;

  if (!session) {
    throw new Error('نشست آزمون یافت نشد');
  }

  let variantQuestions: VariantQuestionPayload[] = [];
  if (session.version_id) {
    const version = db
      .prepare(`SELECT variant_payload_json FROM exam_versions WHERE id = ?`)
      .get(session.version_id) as { variant_payload_json: string } | undefined;
    if (version) {
      variantQuestions = JSON.parse(version.variant_payload_json || '[]');
    }
  }

  const examQuestions = db
    .prepare(
      `SELECT eq.id AS exam_question_id, eq.question_id, eq.points, q.type, q.correct_answer_json
       FROM exam_questions eq
       JOIN questions q ON q.id = eq.question_id
       WHERE eq.exam_id = ?
       ORDER BY eq.question_order ASC`
    )
    .all(session.exam_id) as Array<{
    exam_question_id: number;
    question_id: number;
    points: number;
    type: string;
    correct_answer_json: string;
  }>;

  const answers = db
    .prepare(`SELECT exam_question_id, answer_text, answer_json FROM answers WHERE session_id = ?`)
    .all(sessionId) as Array<{
    exam_question_id: number;
    answer_text: string;
    answer_json: string;
  }>;

  const answerMap = new Map(answers.map((a) => [a.exam_question_id, a]));
  const variantMap = new Map(variantQuestions.map((vq) => [vq.examQuestionId, vq]));

  let autoGradedCount = 0;
  let needsManualCount = 0;

  const gradedAtIso = nowUtcIso();
  const upsertGrade = db.prepare(
    `INSERT INTO grading_results (session_id, exam_question_id, max_points, awarded_points, is_auto_graded, is_confirmed, graded_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(session_id, exam_question_id) DO UPDATE SET
       max_points = excluded.max_points,
       awarded_points = CASE WHEN grading_results.is_confirmed = 1 THEN grading_results.awarded_points ELSE excluded.awarded_points END,
       is_auto_graded = CASE WHEN grading_results.is_confirmed = 1 THEN grading_results.is_auto_graded ELSE excluded.is_auto_graded END,
       is_confirmed = CASE WHEN grading_results.is_confirmed = 1 THEN 1 ELSE excluded.is_confirmed END,
       graded_at = CASE WHEN grading_results.is_confirmed = 1 THEN grading_results.graded_at ELSE excluded.graded_at END`
  );

  for (const eq of examQuestions) {
    const ans = answerMap.get(eq.exam_question_id);
    const vq = variantMap.get(eq.exam_question_id);
    const ansJson = ans ? JSON.parse(ans.answer_json || '{}') : {};
    const correctMeta = JSON.parse(eq.correct_answer_json || '{}');

    if (eq.type === 'mcq') {
      const options =
        vq?.options ||
        (db
          .prepare(`SELECT id, label, is_correct AS isCorrect FROM question_options WHERE question_id = ? ORDER BY option_order ASC`)
          .all(eq.question_id) as Array<{ id: number; label: string; isCorrect: number }>);

      const selectedIndex = typeof ansJson.selectedIndex === 'number' ? ansJson.selectedIndex : -1;
      const isRight = selectedIndex >= 0 && selectedIndex < options.length && Boolean(options[selectedIndex].isCorrect);
      const awarded = isRight ? eq.points : 0;
      upsertGrade.run(sessionId, eq.exam_question_id, eq.points, awarded, 1, 1, gradedAtIso);
      autoGradedCount++;
    } else if (eq.type === 'true_false') {
      const expected = String(vq?.correctAnswer ?? correctMeta.value ?? '').toLowerCase();
      const chosen = String(ansJson.selectedBoolean ?? ans?.answer_text ?? '').toLowerCase();
      const isRight = expected !== '' && chosen === expected;
      upsertGrade.run(sessionId, eq.exam_question_id, eq.points, isRight ? eq.points : 0, 1, 1, gradedAtIso);
      autoGradedCount++;
    } else if (eq.type === 'matching') {
      const pairs: Array<{ left: string; right: string }> =
        vq?.matchingPairs ||
        (Array.isArray(correctMeta.pairs) ? correctMeta.pairs : []);
      const studentPairs: Record<string, string> = ansJson.matching || {};
      if (pairs.length > 0) {
        let matched = 0;
        pairs.forEach((p, idx) => {
          if (normalizeDigits(studentPairs[String(idx)] || '') === normalizeDigits(p.right)) {
            matched++;
          }
        });
        const rawScore = (matched / pairs.length) * eq.points;
        const awarded = Math.round(rawScore * 4) / 4;
        upsertGrade.run(sessionId, eq.exam_question_id, eq.points, awarded, 1, 1, gradedAtIso);
        autoGradedCount++;
      } else {
        upsertGrade.run(sessionId, eq.exam_question_id, eq.points, null, 0, 0, gradedAtIso);
        needsManualCount++;
      }
    } else if ((eq.type === 'fill_blank' || eq.type === 'calculation') && (vq?.correctAnswer !== undefined || correctMeta.text)) {
      const expectedRaw = String(vq?.correctAnswer ?? correctMeta.text ?? '');
      const studentRaw = normalizeDigits(ans?.answer_text || '');
      const expectedNorm = normalizeDigits(expectedRaw);
      const expectedNum = Number(expectedNorm);
      const studentNum = Number(studentRaw);
      let isExact = false;
      if (studentRaw !== '' && expectedNorm !== '') {
        if (!Number.isNaN(expectedNum) && !Number.isNaN(studentNum)) {
          isExact = Math.abs(expectedNum - studentNum) <= 0.001;
        } else {
          isExact = studentRaw === expectedNorm;
        }
      }
      if (eq.type === 'fill_blank') {
        upsertGrade.run(sessionId, eq.exam_question_id, eq.points, isExact ? eq.points : 0, 1, 1, gradedAtIso);
        autoGradedCount++;
      } else {
        // Calculation gets partial credit / AI review by teacher, so prefill suggestion but keep unconfirmed unless exact?
        // Actually prompt says: "سؤالات تشریحی و محاسباتی: امکان تصحیح دستی داشته باشند. هوش مصنوعی بتواند پاسخ دانش‌آموز را مقایسه کند... نمره پیشنهادی به‌هیچ‌وجه بدون تأیید معلم نهایی نشود."
        upsertGrade.run(sessionId, eq.exam_question_id, eq.points, null, 0, 0, gradedAtIso);
        needsManualCount++;
      }
    } else {
      upsertGrade.run(sessionId, eq.exam_question_id, eq.points, null, 0, 0, gradedAtIso);
      needsManualCount++;
    }
  }

  return { autoGradedCount, needsManualCount };
}
