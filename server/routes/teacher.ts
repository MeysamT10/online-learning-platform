import crypto from 'crypto';
import { Router } from 'express';
import fs from 'fs';
import multer from 'multer';
import os from 'os';
import path from 'path';
import * as XLSX from 'xlsx';
import { z } from 'zod';
import { extractQuestionsFromUploadedDoc, generateSuggestedQuestions, suggestGrading } from '../ai.ts';
import {
  authenticateRequest,
  createUserSession,
  hashPassword,
  logAudit,
  requireTeacher,
  setSessionCookie,
} from '../auth.ts';
import {
  collectUploadFiles,
  createBackupZipToFile,
  executeBackupRestore,
} from '../backup.ts';
import {
  getAutoBackupStatus,
  isAutoBackupRunning,
  reverifyAutoBackup,
  resolveAutoBackupZipPath,
  runAutomatedBackup,
} from '../autoBackup.ts';
import {
  applyApprovedRosterMerge,
  APPROVED_MERGE_SPEC,
} from '../rosterMergeApply.ts';
import {
  previewRosterMergeFromBackup,
  RosterMergeValidationError,
} from '../rosterMergePreview.ts';
import { DATA_DIR, db, getStorageInfo, UPLOAD_DIR } from '../db.ts';
import { findDuplicateMatches } from '../duplicateDetection.ts';
import {
  getEffectiveSessionDeadlineMs,
  getServerRemainingSeconds,
  refreshExamOverallStatus,
} from '../examLifecycle.ts';
import { autoGradeSession, VariantQuestionPayload } from '../grading.ts';
import { generateValidatedParametricInstance, ParametricConfig } from '../parametric.ts';
import { nowUtcIso, parseUtcMs, toCanonicalUtcIso } from '../time.ts';
import { validateUploadedImageFile } from '../uploadSecurity.ts';

const router = Router();
router.use(authenticateRequest, requireTeacher);

const memoryUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

const backupRestoreStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const tmpDir = path.join(DATA_DIR, '.restore_tmp');
    fs.mkdirSync(tmpDir, { recursive: true });
    cb(null, tmpDir);
  },
  filename: (_req, _file, cb) => {
    cb(null, `restore_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`);
  },
});

const backupRestoreUpload = multer({
  storage: backupRestoreStorage,
  limits: { fileSize: 200 * 1024 * 1024 },
});

const rosterMergePreviewStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const tmpDir = path.join(os.tmpdir(), 'azmoonyar_merge_uploads');
    fs.mkdirSync(tmpDir, { recursive: true });
    cb(null, tmpDir);
  },
  filename: (_req, _file, cb) => {
    cb(null, `merge_preview_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.zip`);
  },
});

const rosterMergePreviewUpload = multer({
  storage: rosterMergePreviewStorage,
  limits: { fileSize: 200 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const lower = (file.originalname || '').toLowerCase();
    const mime = (file.mimetype || '').toLowerCase();
    if (lower.endsWith('.zip') || mime.includes('zip')) {
      cb(null, true);
    } else {
      cb(new RosterMergeValidationError('فقط فایل با فرمت ZIP پذیرفته می‌شود.'));
    }
  },
});

const questionImageStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = path.join(UPLOAD_DIR, 'questions');
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '.png';
    const safeExt = ['.jpg', '.jpeg', '.png', '.webp'].includes(ext) ? ext : '.png';
    cb(null, `q_${Date.now()}_${crypto.randomBytes(6).toString('hex')}${safeExt}`);
  },
});

const uploadQuestionImage = multer({
  storage: questionImageStorage,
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
      cb(new Error('فقط تصاویر واقعی با فرمت JPG، PNG یا WebP مجاز هستند (SVG مجاز نیست).'));
      return;
    }
    cb(null, true);
  },
});

// ======================== SETTINGS ========================
const settingsSchema = z.object({
  siteName: z.string().trim().min(2).max(80),
  tagline: z.string().trim().min(2).max(160),
  logoDataUrl: z
    .string()
    .max(500000)
    .refine(
      (v) => v === '' || /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(v),
      'فرمت لوگوی انتخاب‌شده مجاز نیست (فقط PNG، JPG یا WebP پشتیبانی می‌شود).'
    )
    .optional()
    .default(''),
  academicYear: z.string().trim().min(2).max(30),
});

router.put('/settings', (req, res) => {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'تنظیمات نامعتبر است' });
    return;
  }

  db.prepare(
    `UPDATE app_settings
     SET site_name = ?, tagline = ?, logo_data_url = ?, academic_year = ?, updated_at = datetime('now')
     WHERE id = 1`
  ).run(
    parsed.data.siteName,
    parsed.data.tagline,
    parsed.data.logoDataUrl || '',
    parsed.data.academicYear
  );

  logAudit({
    actorProfileId: req.user!.profileId,
    actorRole: 'teacher',
    eventType: 'settings_updated',
    ipAddress: req.ip,
  });
  res.json({ ok: true });
});

// ======================== CLASSES ========================
router.get('/classes', (req, res) => {
  const includeArchived = req.query.archived === '1';
  const rows = db
    .prepare(
      `SELECT c.*,
              (SELECT COUNT(*) FROM students s JOIN profiles p ON p.id = s.profile_id WHERE s.class_id = c.id) AS student_count,
              (SELECT COUNT(*) FROM students s JOIN profiles p ON p.id = s.profile_id WHERE s.class_id = c.id AND p.is_active = 1) AS active_student_count
       FROM classes c
       WHERE (? = 1 OR c.is_archived = 0)
       ORDER BY c.grade ASC, c.name ASC`
    )
    .all(includeArchived ? 1 : 0);
  res.json({ classes: rows });
});

const classSchema = z.object({
  name: z.string().trim().min(1, 'نام کلاس الزامی است').max(60),
  grade: z.union([z.literal(7), z.literal(8), z.literal(9)]),
  academicYear: z.string().trim().min(2).max(30).default('۱۴۰۵-۱۴۰۶'),
  isArchived: z.boolean().optional().default(false),
});

router.post('/classes', (req, res) => {
  const parsed = classSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'اطلاعات کلاس نامعتبر است' });
    return;
  }

  const info = db
    .prepare(`INSERT INTO classes (name, grade, academic_year, is_archived) VALUES (?, ?, ?, ?)`)
    .run(parsed.data.name, parsed.data.grade, parsed.data.academicYear, parsed.data.isArchived ? 1 : 0);

  logAudit({
    actorProfileId: req.user!.profileId,
    actorRole: 'teacher',
    eventType: 'class_created',
    entityType: 'class',
    entityId: Number(info.lastInsertRowid),
    ipAddress: req.ip,
  });

  res.status(201).json({ id: Number(info.lastInsertRowid) });
});

router.put('/classes/:id', (req, res) => {
  const parsed = classSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'اطلاعات نامعتبر است' });
    return;
  }
  db.prepare(
    `UPDATE classes SET name = ?, grade = ?, academic_year = ?, is_archived = ? WHERE id = ?`
  ).run(
    parsed.data.name,
    parsed.data.grade,
    parsed.data.academicYear,
    parsed.data.isArchived ? 1 : 0,
    req.params.id
  );
  res.json({ ok: true });
});

router.delete('/classes/:id', (req, res) => {
  const examCount = db
    .prepare(`SELECT COUNT(*) AS cnt FROM exams WHERE class_id = ?`)
    .get(req.params.id) as { cnt: number };
  if (examCount.cnt > 0) {
    db.prepare(`UPDATE classes SET is_archived = 1 WHERE id = ?`).run(req.params.id);
    res.json({ archived: true, message: 'این کلاس دارای آزمون است؛ بنابراین آرشیو شد.' });
    return;
  }
  db.prepare(`DELETE FROM classes WHERE id = ?`).run(req.params.id);
  res.json({ deleted: true });
});

// ======================== STUDENTS & EXCEL IMPORT ========================
router.get('/students', (req, res) => {
  const classId = req.query.classId ? Number(req.query.classId) : null;
  const grade = req.query.grade ? Number(req.query.grade) : null;
  const status = req.query.status ? String(req.query.status) : 'all';
  const q = req.query.q ? `%${String(req.query.q).trim()}%` : null;

  let sql = `
    SELECT s.id, s.profile_id, s.class_id, s.student_code,
           p.username, p.full_name, p.is_active, p.must_change_password, p.created_at,
           c.name AS class_name, c.grade
    FROM students s
    JOIN profiles p ON p.id = s.profile_id
    LEFT JOIN classes c ON c.id = s.class_id
    WHERE 1=1
  `;
  const params: unknown[] = [];
  if (classId) {
    sql += ` AND s.class_id = ?`;
    params.push(classId);
  }
  if (grade) {
    sql += ` AND c.grade = ?`;
    params.push(grade);
  }
  if (status === 'active') {
    sql += ` AND p.is_active = 1`;
  } else if (status === 'inactive') {
    sql += ` AND p.is_active = 0`;
  }
  if (q) {
    sql += ` AND (p.full_name LIKE ? OR p.username LIKE ? OR s.student_code LIKE ?)`;
    params.push(q, q, q);
  }
  sql += ` ORDER BY c.grade ASC, c.name ASC, p.full_name ASC`;

  const students = db.prepare(sql).all(...params);
  res.json({ students });
});

const createStudentSchema = z.object({
  fullName: z.string().trim().min(2, 'نام دانش‌آموز الزامی است').max(80),
  username: z.string().trim().min(3, 'نام کاربری حداقل ۳ کاراکتر باشد').max(40),
  password: z.string().min(4, 'رمز اولیه حداقل ۴ کاراکتر باشد').max(64),
  classId: z.number().int().positive('انتخاب کلاس الزامی است'),
  studentCode: z.string().trim().max(30).optional().default(''),
});

router.post('/students', (req, res) => {
  const parsed = createStudentSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'اطلاعات دانش‌آموز نامعتبر است' });
    return;
  }

  const existing = db
    .prepare(`SELECT id FROM profiles WHERE username = ?`)
    .get(parsed.data.username);
  if (existing) {
    res.status(409).json({ error: 'این نام کاربری قبلاً ثبت شده است.' });
    return;
  }

  const cls = db.prepare(`SELECT id FROM classes WHERE id = ?`).get(parsed.data.classId);
  if (!cls) {
    res.status(404).json({ error: 'کلاس انتخاب‌شده یافت نشد.' });
    return;
  }

  const studentId = db.transaction(() => {
    const pRes = db
      .prepare(
        `INSERT INTO profiles (username, password_hash, full_name, role, is_active, must_change_password)
         VALUES (?, ?, ?, 'student', 1, 1)`
      )
      .run(parsed.data.username, hashPassword(parsed.data.password), parsed.data.fullName);

    const sRes = db
      .prepare(`INSERT INTO students (profile_id, class_id, student_code) VALUES (?, ?, ?)`)
      .run(Number(pRes.lastInsertRowid), parsed.data.classId, parsed.data.studentCode || '');

    return Number(sRes.lastInsertRowid);
  })();

  logAudit({
    actorProfileId: req.user!.profileId,
    actorRole: 'teacher',
    eventType: 'student_created',
    entityType: 'student',
    entityId: studentId,
    ipAddress: req.ip,
  });

  res.status(201).json({ id: studentId });
});

const updateStudentSchema = z.object({
  fullName: z.string().trim().min(2).max(80),
  classId: z.number().int().positive().nullable(),
  studentCode: z.string().trim().max(30).optional().default(''),
  isActive: z.boolean(),
});

router.put('/students/:id', (req, res) => {
  const parsed = updateStudentSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'اطلاعات نامعتبر است' });
    return;
  }

  const student = db
    .prepare(`SELECT id, profile_id FROM students WHERE id = ?`)
    .get(req.params.id) as { id: number; profile_id: number } | undefined;
  if (!student) {
    res.status(404).json({ error: 'دانش‌آموز یافت نشد.' });
    return;
  }

  db.transaction(() => {
    db.prepare(
      `UPDATE profiles SET full_name = ?, is_active = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(parsed.data.fullName, parsed.data.isActive ? 1 : 0, student.profile_id);

    db.prepare(`UPDATE students SET class_id = ?, student_code = ? WHERE id = ?`).run(
      parsed.data.classId,
      parsed.data.studentCode || '',
      student.id
    );
  })();

  res.json({ ok: true });
});

router.post('/students/:id/reset-password', (req, res) => {
  const newPassword = String(req.body.newPassword || '').trim();
  if (newPassword.length < 4) {
    res.status(400).json({ error: 'رمز جدید باید حداقل ۴ کاراکتر باشد.' });
    return;
  }

  const student = db
    .prepare(`SELECT profile_id FROM students WHERE id = ?`)
    .get(req.params.id) as { profile_id: number } | undefined;
  if (!student) {
    res.status(404).json({ error: 'دانش‌آموز یافت نشد.' });
    return;
  }

  db.prepare(
    `UPDATE profiles SET password_hash = ?, must_change_password = 1, updated_at = datetime('now') WHERE id = ?`
  ).run(hashPassword(newPassword), student.profile_id);

  logAudit({
    actorProfileId: req.user!.profileId,
    actorRole: 'teacher',
    eventType: 'student_password_reset',
    entityType: 'student',
    entityId: req.params.id,
    ipAddress: req.ip,
  });

  res.json({ ok: true });
});

router.delete('/students/:id', (req, res) => {
  const student = db
    .prepare(`SELECT profile_id FROM students WHERE id = ?`)
    .get(req.params.id) as { profile_id: number } | undefined;
  if (!student) {
    res.status(404).json({ error: 'دانش‌آموز یافت نشد.' });
    return;
  }
  db.prepare(`DELETE FROM profiles WHERE id = ?`).run(student.profile_id);
  res.json({ ok: true });
});

function generateSafeUsername(seed: string, index: number): string {
  const ascii = seed.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  if (ascii.length >= 3) return `${ascii}_${index}`;
  return `stu_${crypto.randomBytes(2).toString('hex')}_${index}`;
}

function generateInitialPassword(): string {
  return String(100000 + crypto.randomInt(0, 899999));
}

router.post('/students/import-preview', memoryUpload.single('file'), (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: 'فایل اکسل انتخاب نشده است.' });
    return;
  }

  const defaultClassId = req.body.defaultClassId ? Number(req.body.defaultClassId) : null;
  const classes = db.prepare(`SELECT id, name, grade FROM classes WHERE is_archived = 0`).all() as Array<{
    id: number;
    name: string;
    grade: number;
  }>;
  const existingUsernames = new Set(
    (db.prepare(`SELECT LOWER(username) AS u FROM profiles`).all() as Array<{ u: string }>).map((r) => r.u)
  );

  try {
    const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
    const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
    const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet, { defval: '' });

    const seenInFile = new Set<string>();
    const rows = rawRows.map((raw, idx) => {
      const fullName = String(
        raw['نام و نام خانوادگی'] ?? raw['نام'] ?? raw['fullName'] ?? raw['name'] ?? ''
      ).trim();
      const studentCode = String(
        raw['کد دانش‌آموزی'] ?? raw['کد ملی'] ?? raw['studentCode'] ?? raw['code'] ?? ''
      ).trim();
      const rawUsername = String(raw['نام کاربری'] ?? raw['username'] ?? '').trim();
      const rawPassword = String(raw['رمز عبور'] ?? raw['رمز'] ?? raw['password'] ?? '').trim();
      const rawClassName = String(raw['کلاس'] ?? raw['class'] ?? '').trim();

      const matchedClass =
        classes.find((c) => c.name === rawClassName) ||
        classes.find((c) => c.id === defaultClassId) ||
        null;

      const username = rawUsername || (studentCode ? `s${studentCode}` : generateSafeUsername(fullName, idx + 1));
      const password = rawPassword || generateInitialPassword();

      const errors: string[] = [];
      if (fullName.length < 2) errors.push('نام و نام خانوادگی نامعتبر یا خالی است');
      if (username.length < 3) errors.push('نام کاربری باید حداقل ۳ کاراکتر باشد');
      if (password.length < 4) errors.push('رمز عبور باید حداقل ۴ کاراکتر باشد');
      if (!matchedClass) errors.push('کلاس مشخص نشده یا در سامانه وجود ندارد');

      const lowerUser = username.toLowerCase();
      if (existingUsernames.has(lowerUser)) errors.push('این نام کاربری قبلاً در سامانه ثبت شده است');
      if (seenInFile.has(lowerUser)) errors.push('نام کاربری تکراری در فایل اکسل');
      seenInFile.add(lowerUser);

      return {
        rowNumber: idx + 2,
        fullName,
        studentCode,
        username,
        password,
        classId: matchedClass?.id || null,
        className: matchedClass?.name || rawClassName || '—',
        errors,
        isValid: errors.length === 0,
      };
    });

    res.json({
      totalRows: rows.length,
      validCount: rows.filter((r) => r.isValid).length,
      errorCount: rows.filter((r) => !r.isValid).length,
      rows,
    });
  } catch (err) {
    res.status(400).json({ error: 'خطا در خواندن فایل اکسل. لطفاً فرمت فایل را بررسی کنید.' });
  }
});

const confirmImportSchema = z.object({
  rows: z.array(
    z.object({
      fullName: z.string().trim().min(2),
      studentCode: z.string().trim().default(''),
      username: z.string().trim().min(3),
      password: z.string().min(4),
      classId: z.number().int().positive(),
    })
  ).min(1),
});

router.post('/students/import-confirm', (req, res) => {
  const parsed = confirmImportSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'داده‌های تاییدشده معتبر نیستند.' });
    return;
  }

  try {
    const created: Array<{ fullName: string; username: string; password: string }> = [];
    db.transaction(() => {
      const insertProfile = db.prepare(
        `INSERT INTO profiles (username, password_hash, full_name, role, is_active, must_change_password)
         VALUES (?, ?, ?, 'student', 1, 1)`
      );
      const insertStudent = db.prepare(
        `INSERT INTO students (profile_id, class_id, student_code) VALUES (?, ?, ?)`
      );

      for (const row of parsed.data.rows) {
        const pRes = insertProfile.run(row.username, hashPassword(row.password), row.fullName);
        insertStudent.run(Number(pRes.lastInsertRowid), row.classId, row.studentCode);
        created.push({ fullName: row.fullName, username: row.username, password: row.password });
      }
    })();

    logAudit({
      actorProfileId: req.user!.profileId,
      actorRole: 'teacher',
      eventType: 'students_excel_imported',
      details: { count: created.length },
      ipAddress: req.ip,
    });

    res.status(201).json({ count: created.length, created });
  } catch (err) {
    res.status(409).json({
      error: 'برخی نام‌های کاربری تکراری هستند یا خطایی رخ داد. لطفاً مجدداً پیش‌نمایش بگیرید.',
    });
  }
});

// ======================== QUESTION BANK ========================
router.get('/questions', (req, res) => {
  const grade = req.query.grade ? Number(req.query.grade) : null;
  const chapter = req.query.chapter ? String(req.query.chapter).trim() : '';
  const type = req.query.type ? String(req.query.type).trim() : '';
  const difficulty = req.query.difficulty ? String(req.query.difficulty).trim() : '';
  const search = req.query.q ? `%${String(req.query.q).trim()}%` : '';
  const includeArchived = req.query.archived === '1';
  const approvalStatus = req.query.approvalStatus ? String(req.query.approvalStatus).trim() : 'approved';

  let sql = `SELECT * FROM questions WHERE (? = 1 OR is_archived = 0)`;
  const params: unknown[] = [includeArchived ? 1 : 0];
  if (approvalStatus !== 'all') {
    sql += ` AND approval_status = ?`;
    params.push(approvalStatus);
  }
  if (grade) {
    sql += ` AND grade = ?`;
    params.push(grade);
  }
  if (chapter) {
    sql += ` AND chapter LIKE ?`;
    params.push(`%${chapter}%`);
  }
  if (type) {
    sql += ` AND type = ?`;
    params.push(type);
  }
  if (difficulty) {
    sql += ` AND difficulty = ?`;
    params.push(difficulty);
  }
  if (search) {
    sql += ` AND (prompt_html LIKE ? OR topic LIKE ? OR chapter LIKE ?)`;
    params.push(search, search, search);
  }
  sql += ` ORDER BY id DESC`;

  const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
  const optionsStmt = db.prepare(`SELECT id, option_order, label, is_correct FROM question_options WHERE question_id = ? ORDER BY option_order ASC`);

  const questions = rows.map((r) => {
    const correctAnswer = JSON.parse(String(r.correct_answer_json || '{}')) as Record<string, unknown>;
    const primaryUrl = String(r.image_url || '');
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
        confidence: Number.isFinite(Number(m.confidence)) ? Number(m.confidence) : 100,
      }));
    if (primaryUrl && !images.some((img) => img.url === primaryUrl)) {
      images.unshift({ url: primaryUrl, description: '', placement: 'after', confidence: 100 });
    }
    return {
      id: r.id,
      grade: r.grade,
      chapter: r.chapter,
      lesson: r.lesson,
      topic: r.topic,
      type: r.type,
      difficulty: r.difficulty,
      promptHtml: r.prompt_html,
      imageUrl: primaryUrl || images[0]?.url || '',
      images,
      chapterMeta: correctAnswer.chapterMeta || null,
      diagramJson: r.diagram_json,
      correctAnswer,
      gradingRubric: r.grading_rubric,
      solutionExplanation: r.solution_explanation,
      defaultPoints: r.default_points,
      parametricConfig: r.parametric_json ? JSON.parse(String(r.parametric_json)) : null,
      isArchived: Boolean(r.is_archived),
      approvalStatus: String(r.approval_status || 'approved'),
      sourceType: String(r.source_type || 'manual'),
      sourceDocumentId: r.source_document_id ? Number(r.source_document_id) : null,
      sourcePageNumber: r.source_page_number ? Number(r.source_page_number) : null,
      sourcePageImageUrl: String(r.source_page_image_url || ''),
      needsReview: Boolean(r.needs_review),
      uncertainReason: String(r.uncertain_reason || ''),
      duplicateOfId: r.duplicate_of_id ? Number(r.duplicate_of_id) : null,
      duplicateSimilarity: Number(r.duplicate_similarity || 0),
      options: optionsStmt.all(r.id).map((o: unknown) => {
        const opt = o as { id: number; option_order: number; label: string; is_correct: number };
        return { id: opt.id, order: opt.option_order, label: opt.label, isCorrect: Boolean(opt.is_correct) };
      }),
    };
  });

  res.json({ questions });
});

const questionSchema = z.object({
  grade: z.union([z.literal(7), z.literal(8), z.literal(9)]),
  chapter: z.string().trim().min(1, 'فصل الزامی است').max(120),
  lesson: z.string().trim().default('ریاضی'),
  topic: z.string().trim().max(120).default(''),
  type: z.enum(['descriptive', 'mcq', 'fill_blank', 'true_false', 'calculation', 'diagram', 'matching']),
  difficulty: z.enum(['easy', 'medium', 'hard']),
  promptHtml: z.string().trim().min(1, 'متن سؤال الزامی است').max(15000),
  imageUrl: z.string().max(500).default(''),
  diagramJson: z.string().max(50000).default(''),
  correctAnswer: z.record(z.string(), z.unknown()).default({}),
  gradingRubric: z.string().max(5000).default(''),
  solutionExplanation: z.string().max(10000).default(''),
  defaultPoints: z.number().min(0.25).max(100).default(2),
  parametricConfig: z.record(z.string(), z.unknown()).nullable().optional(),
  options: z
    .array(
      z.object({
        label: z.string().trim().min(1),
        isCorrect: z.boolean(),
      })
    )
    .optional()
    .default([]),
  sourceType: z.enum(['manual', 'ai_generated', 'pdf_extracted']).optional(),
  approvalStatus: z.enum(['approved', 'pending_review', 'rejected']).optional(),
  needsReview: z.boolean().optional(),
  uncertainReason: z.string().max(1000).optional(),
  images: z
    .array(
      z.object({
        url: z.string().max(500),
        description: z.string().max(300).optional().default(''),
        placement: z.enum(['before', 'after', 'inline']).optional().default('after'),
        confidence: z.number().min(0).max(100).optional().default(100),
      })
    )
    .max(12)
    .optional(),
  chapterMeta: z.record(z.string(), z.unknown()).nullable().optional(),
});

router.post('/questions', (req, res) => {
  const parsed = questionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'اطلاعات سؤال نامعتبر است' });
    return;
  }

  const d = parsed.data;
  const sourceType = d.sourceType || 'manual';
  const approvalStatus = d.approvalStatus || (sourceType === 'ai_generated' ? 'pending_review' : 'approved');
  const dup = findDuplicateMatches(db, {
    grade: d.grade,
    promptHtml: d.promptHtml,
    options: d.options,
  });
  const isLikelyDup = Boolean(dup.bestMatch && dup.bestMatch.similarity >= 0.72);
  const needsReview = d.needsReview ? 1 : isLikelyDup ? 1 : 0;

  const safeMedia = Array.isArray(d.images)
    ? d.images.filter((m) => m.url.startsWith('/api/question-images/'))
    : d.imageUrl && d.imageUrl.startsWith('/api/question-images/')
    ? [{ url: d.imageUrl, description: '', placement: 'after' as const, confidence: 100 }]
    : [];
  const primaryImageUrl = safeMedia[0]?.url || d.imageUrl || '';
  const mergedCorrectAnswer: Record<string, unknown> = {
    ...d.correctAnswer,
    media: safeMedia,
    chapterMeta: d.chapterMeta || {
      grade: d.grade,
      chapter: d.chapter,
      topic: d.topic,
      confidence: 100,
      source: 'teacher_manual',
      needsReview: false,
      reason: 'ثبت یا ویرایش مستقیم توسط معلم',
      secondaryChapters: [],
    },
  };

  const questionId = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO questions (
           grade, chapter, lesson, topic, type, difficulty, prompt_html, image_url, diagram_json,
           correct_answer_json, grading_rubric, solution_explanation, default_points, parametric_json,
           approval_status, source_type, needs_review, uncertain_reason,
           content_hash, normalized_text, math_signature, duplicate_of_id, duplicate_similarity
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        d.grade,
        d.chapter,
        d.lesson || 'ریاضی',
        d.topic,
        d.type,
        d.difficulty,
        d.promptHtml,
        primaryImageUrl,
        d.diagramJson,
        JSON.stringify(mergedCorrectAnswer),
        d.gradingRubric,
        d.solutionExplanation,
        d.defaultPoints,
        d.parametricConfig ? JSON.stringify(d.parametricConfig) : '',
        approvalStatus,
        sourceType,
        needsReview,
        d.uncertainReason || '',
        dup.contentHash,
        dup.normalizedText,
        dup.mathSignature,
        dup.bestMatch ? dup.bestMatch.questionId : null,
        dup.bestMatch ? dup.bestMatch.similarity : 0
      );

    const qId = Number(info.lastInsertRowid);
    if (d.type === 'mcq' && d.options.length > 0) {
      const optStmt = db.prepare(
        `INSERT INTO question_options (question_id, option_order, label, is_correct) VALUES (?, ?, ?, ?)`
      );
      d.options.forEach((opt, idx) => {
        optStmt.run(qId, idx, opt.label, opt.isCorrect ? 1 : 0);
      });
    }
    db.prepare(
      `INSERT INTO question_revisions (question_id, actor_profile_id, action, summary, snapshot_json)
       VALUES (?, ?, 'created', ?, ?)`
    ).run(
      qId,
      req.user!.profileId,
      sourceType === 'ai_generated' ? 'پیشنهاد هوش مصنوعی (در انتظار تأیید)' : 'ثبت دستی توسط معلم',
      JSON.stringify({ grade: d.grade, chapter: d.chapter, type: d.type, difficulty: d.difficulty })
    );
    return qId;
  })();

  res.status(201).json({
    id: questionId,
    approvalStatus,
    duplicateMatches: dup.matches,
  });
});

router.put('/questions/:id', (req, res) => {
  const parsed = questionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'اطلاعات سؤال نامعتبر است' });
    return;
  }

  const qId = Number(req.params.id);
  const d = parsed.data;
  const dup = findDuplicateMatches(db, {
    grade: d.grade,
    promptHtml: d.promptHtml,
    options: d.options,
    excludeId: qId,
  });

  const existingRow = db
    .prepare(`SELECT grade, chapter, correct_answer_json FROM questions WHERE id = ?`)
    .get(qId) as { grade: number; chapter: string; correct_answer_json: string } | undefined;
  let existingCa: Record<string, unknown> = {};
  if (existingRow) {
    try {
      existingCa = JSON.parse(existingRow.correct_answer_json || '{}');
    } catch {
      existingCa = {};
    }
  }
  const safeMedia = Array.isArray(d.images)
    ? d.images.filter((m) => m.url.startsWith('/api/question-images/'))
    : d.imageUrl && d.imageUrl.startsWith('/api/question-images/')
    ? [{ url: d.imageUrl, description: '', placement: 'after' as const, confidence: 100 }]
    : [];
  const primaryImageUrl = safeMedia[0]?.url || d.imageUrl || '';
  const chapterChangedManually =
    !existingRow || existingRow.grade !== d.grade || existingRow.chapter !== d.chapter;
  const mergedCorrectAnswer: Record<string, unknown> = {
    ...existingCa,
    ...d.correctAnswer,
    media: safeMedia,
    chapterMeta: chapterChangedManually
      ? {
          grade: d.grade,
          chapter: d.chapter,
          topic: d.topic,
          confidence: 100,
          source: 'teacher_manual',
          needsReview: false,
          reason: 'اصلاح/تأیید دستی فصل توسط معلم',
          secondaryChapters: [],
        }
      : d.chapterMeta || existingCa.chapterMeta || {
          grade: d.grade,
          chapter: d.chapter,
          topic: d.topic,
          confidence: 100,
          source: 'teacher_manual',
          needsReview: false,
          reason: 'ویرایش توسط معلم',
          secondaryChapters: [],
        },
  };

  db.transaction(() => {
    db.prepare(
      `UPDATE questions
       SET grade = ?, chapter = ?, lesson = ?, topic = ?, type = ?, difficulty = ?,
           prompt_html = ?, image_url = ?, diagram_json = ?, correct_answer_json = ?,
           grading_rubric = ?, solution_explanation = ?, default_points = ?, parametric_json = ?,
           content_hash = ?, normalized_text = ?, math_signature = ?,
           duplicate_of_id = ?, duplicate_similarity = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      d.grade,
      d.chapter,
      d.lesson || 'ریاضی',
      d.topic,
      d.type,
      d.difficulty,
      d.promptHtml,
      primaryImageUrl,
      d.diagramJson,
      JSON.stringify(mergedCorrectAnswer),
      d.gradingRubric,
      d.solutionExplanation,
      d.defaultPoints,
      d.parametricConfig ? JSON.stringify(d.parametricConfig) : '',
      dup.contentHash,
      dup.normalizedText,
      dup.mathSignature,
      dup.bestMatch ? dup.bestMatch.questionId : null,
      dup.bestMatch ? dup.bestMatch.similarity : 0,
      qId
    );

    db.prepare(`DELETE FROM question_options WHERE question_id = ?`).run(qId);
    if (d.type === 'mcq' && d.options.length > 0) {
      const optStmt = db.prepare(
        `INSERT INTO question_options (question_id, option_order, label, is_correct) VALUES (?, ?, ?, ?)`
      );
      d.options.forEach((opt, idx) => {
        optStmt.run(qId, idx, opt.label, opt.isCorrect ? 1 : 0);
      });
    }
    db.prepare(
      `INSERT INTO question_revisions (question_id, actor_profile_id, action, summary, snapshot_json)
       VALUES (?, ?, 'updated', 'ویرایش متن یا تنظیمات سؤال', ?)`
    ).run(
      qId,
      req.user!.profileId,
      JSON.stringify({ grade: d.grade, chapter: d.chapter, type: d.type, difficulty: d.difficulty, defaultPoints: d.defaultPoints })
    );
  })();

  res.json({ ok: true, duplicateMatches: dup.matches });
});

router.post('/questions/:id/duplicate', (req, res) => {
  const source = db.prepare(`SELECT * FROM questions WHERE id = ?`).get(req.params.id) as
    | Record<string, unknown>
    | undefined;
  if (!source) {
    res.status(404).json({ error: 'سؤال یافت نشد.' });
    return;
  }

  const newId = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO questions (grade, chapter, lesson, topic, type, difficulty, prompt_html, image_url, diagram_json, correct_answer_json, grading_rubric, solution_explanation, default_points, parametric_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        source.grade,
        source.chapter,
        source.lesson,
        source.topic,
        source.type,
        source.difficulty,
        `${source.prompt_html} (نسخه کپی)`,
        source.image_url,
        source.diagram_json,
        source.correct_answer_json,
        source.grading_rubric,
        source.solution_explanation,
        source.default_points,
        source.parametric_json
      );

    const nId = Number(info.lastInsertRowid);
    const opts = db
      .prepare(`SELECT option_order, label, is_correct FROM question_options WHERE question_id = ?`)
      .all(req.params.id) as Array<{ option_order: number; label: string; is_correct: number }>;
    const optStmt = db.prepare(
      `INSERT INTO question_options (question_id, option_order, label, is_correct) VALUES (?, ?, ?, ?)`
    );
    for (const o of opts) {
      optStmt.run(nId, o.option_order, o.label, o.is_correct);
    }
    return nId;
  })();

  res.status(201).json({ id: newId });
});

router.delete('/questions/:id', (req, res) => {
  const used = db
    .prepare(`SELECT COUNT(*) AS cnt FROM exam_questions WHERE question_id = ?`)
    .get(req.params.id) as { cnt: number };
  if (used.cnt > 0) {
    db.prepare(`UPDATE questions SET is_archived = 1 WHERE id = ?`).run(req.params.id);
    res.json({ archived: true, message: 'این سؤال در آزمون‌ها استفاده شده است و به آرشیو منتقل شد.' });
    return;
  }
  db.prepare(`DELETE FROM questions WHERE id = ?`).run(req.params.id);
  res.json({ deleted: true });
});

router.post('/questions/upload-image', (req, res) => {
  uploadQuestionImage.single('image')(req, res, (uploadErr) => {
    if (uploadErr) {
      if (uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'حجم تصویر سؤال نباید بیشتر از ۵ مگابایت باشد.' });
        return;
      }
      res.status(400).json({ error: uploadErr instanceof Error ? uploadErr.message : 'خطا در آپلود تصویر سؤال' });
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: 'تصویر انتخاب نشده است.' });
      return;
    }

    const check = validateUploadedImageFile({
      filePath: req.file.path,
      originalName: req.file.originalname,
      claimedMime: req.file.mimetype,
    });
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }

    res.json({ url: `/api/question-images/${req.file.filename}` });
  });
});

router.post('/questions/import-document', memoryUpload.single('file'), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: 'فایل Word یا PDF انتخاب نشده است.' });
    return;
  }
  const grade = Number(req.body.grade) as 7 | 8 | 9;
  if (![7, 8, 9].includes(grade)) {
    res.status(400).json({ error: 'پایه تحصیلی نامعتبر است.' });
    return;
  }

  try {
    const result = await extractQuestionsFromUploadedDoc({
      buffer: req.file.buffer,
      mimeType: req.file.mimetype,
      originalName: req.file.originalname,
      grade,
    });
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'خطا در استخراج فایل' });
  }
});

router.post('/questions/ai-suggest', async (req, res) => {
  const schema = z.object({
    grade: z.union([z.literal(7), z.literal(8), z.literal(9)]),
    chapter: z.string().trim().min(1),
    topic: z.string().trim().default(''),
    type: z.enum(['descriptive', 'mcq', 'fill_blank', 'true_false', 'calculation', 'diagram', 'matching']),
    difficulty: z.enum(['easy', 'medium', 'hard']),
    count: z.number().int().min(1).max(5).default(2),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'پارامترهای تولید سؤال نامعتبر است.' });
    return;
  }

  try {
    const drafts = await generateSuggestedQuestions(parsed.data);
    res.json({ drafts });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'خطا در تولید سؤال' });
  }
});

// ======================== EXAMS & VARIANTS ========================
router.get('/exams', (_req, res) => {
  const nowMs = Date.now();
  const candidateExams = db
    .prepare(`SELECT id FROM exams WHERE status NOT IN ('draft', 'archived', 'published')`)
    .all() as Array<{ id: number }>;

  for (const row of candidateExams) {
    refreshExamOverallStatus(row.id, nowMs);
  }

  const exams = db
    .prepare(
      `SELECT e.*, c.name AS class_name,
              (SELECT COUNT(*) FROM exam_questions eq WHERE eq.exam_id = e.id) AS question_count,
              (SELECT COUNT(*) FROM exam_sessions es WHERE es.exam_id = e.id AND es.status = 'submitted') AS submitted_count,
              (SELECT COUNT(*) FROM exam_sessions es WHERE es.exam_id = e.id AND es.status IN ('in_progress', 'reopened')) AS active_count,
              (SELECT COUNT(*) FROM students s WHERE s.class_id = e.class_id) AS class_student_count
       FROM exams e
       JOIN classes c ON c.id = e.class_id
       ORDER BY e.created_at DESC`
    )
    .all();

  res.json({ exams });
});

router.get('/exams/:id', (req, res) => {
  const exam = db
    .prepare(
      `SELECT e.*, c.name AS class_name
       FROM exams e
       JOIN classes c ON c.id = e.class_id
       WHERE e.id = ?`
    )
    .get(req.params.id);

  if (!exam) {
    res.status(404).json({ error: 'آزمون یافت نشد.' });
    return;
  }

  const questions = db
    .prepare(
      `SELECT eq.id AS exam_question_id, eq.question_order, eq.points, q.*
       FROM exam_questions eq
       JOIN questions q ON q.id = eq.question_id
       WHERE eq.exam_id = ?
       ORDER BY eq.question_order ASC`
    )
    .all(req.params.id);

  const versions = db
    .prepare(`SELECT * FROM exam_versions WHERE exam_id = ? ORDER BY version_code ASC`)
    .all(req.params.id);

  res.json({ exam, questions, versions });
});

const examPayloadSchema = z.object({
  title: z.string().trim().min(2, 'عنوان آزمون الزامی است').max(120),
  grade: z.union([z.literal(7), z.literal(8), z.literal(9)]),
  classId: z.number().int().positive(),
  lesson: z.string().trim().default('ریاضی'),
  chapters: z.array(z.string()).default([]),
  topics: z.array(z.string()).default([]),
  startAt: z.string().min(10),
  endAt: z.string().min(10),
  isTimed: z.boolean().default(true),
  durationMinutes: z.number().int().min(5).max(300).nullable().default(45),
  totalPoints: z.number().min(1).max(200).default(20),
  accessCode: z.string().trim().min(2, 'کد اختصاصی حداقل ۲ کاراکتر باشد').max(30),
  maxAttempts: z.number().int().min(1).max(10).default(1),
  shuffleQuestions: z.boolean().default(false),
  shuffleOptions: z.boolean().default(false),
  enableVariants: z.boolean().default(false),
  variantCount: z.number().int().min(1).max(6).default(1),
  questions: z.array(
    z.object({
      questionId: z.number().int().positive(),
      points: z.number().min(0.25).max(100),
    })
  ).min(1, 'حداقل یک سؤال باید به آزمون اضافه شود'),
});

router.post('/exams', (req, res) => {
  const parsed = examPayloadSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'اطلاعات آزمون نامعتبر است' });
    return;
  }

  const d = parsed.data;
  const startAtIso = toCanonicalUtcIso(d.startAt);
  const endAtIso = toCanonicalUtcIso(d.endAt);
  if (!startAtIso || !endAtIso || parseUtcMs(endAtIso) <= parseUtcMs(startAtIso)) {
    res.status(400).json({ error: 'بازه زمانی شروع و پایان آزمون نامعتبر است.' });
    return;
  }

  const computedTotal = d.questions.reduce((s, q) => s + q.points, 0);
  const nowIso = nowUtcIso();

  const examId = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO exams (title, grade, class_id, lesson, chapters_json, topics_json, start_at, end_at, is_timed, duration_minutes, total_points, access_code, max_attempts, status, shuffle_questions, shuffle_options, enable_variants, variant_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?)`
      )
      .run(
        d.title,
        d.grade,
        d.classId,
        d.lesson,
        JSON.stringify(d.chapters),
        JSON.stringify(d.topics),
        startAtIso,
        endAtIso,
        d.isTimed ? 1 : 0,
        d.isTimed ? d.durationMinutes : null,
        d.totalPoints || computedTotal,
        d.accessCode,
        d.maxAttempts,
        d.shuffleQuestions ? 1 : 0,
        d.shuffleOptions ? 1 : 0,
        d.enableVariants ? 1 : 0,
        d.enableVariants ? d.variantCount : 1,
        nowIso,
        nowIso
      );

    const id = Number(info.lastInsertRowid);
    const eqStmt = db.prepare(
      `INSERT INTO exam_questions (exam_id, question_id, question_order, points) VALUES (?, ?, ?, ?)`
    );
    d.questions.forEach((q, idx) => {
      eqStmt.run(id, q.questionId, idx + 1, q.points);
    });
    return id;
  })();

  logAudit({
    actorProfileId: req.user!.profileId,
    actorRole: 'teacher',
    eventType: 'exam_created',
    entityType: 'exam',
    entityId: examId,
    ipAddress: req.ip,
  });

  res.status(201).json({ id: examId });
});

router.put('/exams/:id', (req, res) => {
  const parsed = examPayloadSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'اطلاعات آزمون نامعتبر است' });
    return;
  }

  const startAtIso = toCanonicalUtcIso(parsed.data.startAt);
  const endAtIso = toCanonicalUtcIso(parsed.data.endAt);
  if (!startAtIso || !endAtIso || parseUtcMs(endAtIso) <= parseUtcMs(startAtIso)) {
    res.status(400).json({ error: 'بازه زمانی شروع و پایان آزمون نامعتبر است.' });
    return;
  }

  const examId = Number(req.params.id);
  const existingSessions = db
    .prepare(`SELECT COUNT(*) AS cnt FROM exam_sessions WHERE exam_id = ?`)
    .get(examId) as { cnt: number };

  const nowIso = nowUtcIso();

  if (existingSessions.cnt > 0) {
    // Allow updating time/status/accessCode only if students already started
    db.prepare(
      `UPDATE exams SET title = ?, start_at = ?, end_at = ?, access_code = ?, max_attempts = ?, updated_at = ? WHERE id = ?`
    ).run(
      parsed.data.title,
      startAtIso,
      endAtIso,
      parsed.data.accessCode,
      parsed.data.maxAttempts,
      nowIso,
      examId
    );
    refreshExamOverallStatus(examId);
    res.json({ ok: true, partialUpdate: true });
    return;
  }

  const d = parsed.data;
  db.transaction(() => {
    db.prepare(
      `UPDATE exams
       SET title = ?, grade = ?, class_id = ?, lesson = ?, chapters_json = ?, topics_json = ?,
           start_at = ?, end_at = ?, is_timed = ?, duration_minutes = ?, total_points = ?,
           access_code = ?, max_attempts = ?, shuffle_questions = ?, shuffle_options = ?,
           enable_variants = ?, variant_count = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      d.title,
      d.grade,
      d.classId,
      d.lesson,
      JSON.stringify(d.chapters),
      JSON.stringify(d.topics),
      startAtIso,
      endAtIso,
      d.isTimed ? 1 : 0,
      d.isTimed ? d.durationMinutes : null,
      d.totalPoints,
      d.accessCode,
      d.maxAttempts,
      d.shuffleQuestions ? 1 : 0,
      d.shuffleOptions ? 1 : 0,
      d.enableVariants ? 1 : 0,
      d.enableVariants ? d.variantCount : 1,
      nowIso,
      examId
    );

    db.prepare(`DELETE FROM exam_questions WHERE exam_id = ?`).run(examId);
    db.prepare(`DELETE FROM exam_versions WHERE exam_id = ?`).run(examId);

    const eqStmt = db.prepare(
      `INSERT INTO exam_questions (exam_id, question_id, question_order, points) VALUES (?, ?, ?, ?)`
    );
    d.questions.forEach((q, idx) => {
      eqStmt.run(examId, q.questionId, idx + 1, q.points);
    });
  })();

  res.json({ ok: true });
});

function deterministicShuffle<T>(arr: T[], seed: number): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const r = Math.abs(Math.sin(seed * 9301 + i * 49297));
    const j = Math.floor((r - Math.floor(r)) * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

router.post('/exams/:id/generate-versions', (req, res) => {
  const examId = Number(req.params.id);
  const exam = db.prepare(`SELECT * FROM exams WHERE id = ?`).get(examId) as Record<string, unknown> | undefined;
  if (!exam) {
    res.status(404).json({ error: 'آزمون یافت نشد.' });
    return;
  }

  const eqRows = db
    .prepare(
      `SELECT eq.id AS examQuestionId, eq.question_id AS questionId, eq.points,
              q.type, q.prompt_html AS promptHtml, q.image_url AS imageUrl,
              q.diagram_json AS diagramJson, q.correct_answer_json AS correctAnswerJson,
              q.parametric_json AS parametricJson
       FROM exam_questions eq
       JOIN questions q ON q.id = eq.question_id
       WHERE eq.exam_id = ?
       ORDER BY eq.question_order ASC`
    )
    .all(examId) as Array<Record<string, unknown>>;

  const count = exam.enable_variants ? Math.max(1, Math.min(6, Number(exam.variant_count) || 2)) : 1;
  const labels = ['A', 'B', 'C', 'D', 'E', 'F'];

  const generated: Array<{ versionCode: string; payload: VariantQuestionPayload[] }> = [];

  db.transaction(() => {
    db.prepare(`DELETE FROM exam_versions WHERE exam_id = ?`).run(examId);

    for (let v = 0; v < count; v++) {
      const versionCode = labels[v];
      let ordered = [...eqRows];
      if (exam.shuffle_questions && v > 0) {
        ordered = deterministicShuffle(ordered, examId * 100 + v);
      }

      const payload: VariantQuestionPayload[] = ordered.map((row) => {
        const correctMeta = JSON.parse(String(row.correctAnswerJson || '{}'));
        const parametricCfg: ParametricConfig | null = row.parametricJson
          ? JSON.parse(String(row.parametricJson))
          : null;

        let promptHtml = String(row.promptHtml);
        let correctAnswer = String(correctMeta.value ?? correctMeta.text ?? '');
        let parametricVars: Record<string, number> | null = null;

        let options: Array<{ id?: number; label: string; isCorrect?: boolean }> | undefined;
        if (row.type === 'mcq') {
          options = db
            .prepare(`SELECT id, label, is_correct AS isCorrect FROM question_options WHERE question_id = ? ORDER BY option_order ASC`)
            .all(row.questionId) as Array<{ id: number; label: string; isCorrect: boolean }>;
        }

        // Validated parametric number variation if enabled on this question
        if (exam.enable_variants && parametricCfg?.enabled) {
          const instance = generateValidatedParametricInstance(parametricCfg, examId * 50 + v * 17 + Number(row.questionId));
          if (instance) {
            promptHtml = instance.prompt;
            correctAnswer = String(instance.answer);
            parametricVars = instance.vars;
            if (row.type === 'mcq') {
              options = [
                { label: String(instance.answer), isCorrect: true },
                ...instance.distractors.map((d) => ({ label: String(d), isCorrect: false })),
              ];
            }
          }
        }

        if (row.type === 'mcq' && options && (exam.shuffle_options || (exam.enable_variants && v > 0))) {
          options = deterministicShuffle(options, examId * 31 + v * 13 + Number(row.questionId));
        }

        const rawMedia = Array.isArray(correctMeta.media)
          ? (correctMeta.media as Array<Record<string, unknown>>)
          : [];
        const variantImages = rawMedia
          .filter((m) => typeof m?.url === 'string' && String(m.url).startsWith('/api/question-images/'))
          .map((m) => ({
            url: String(m.url),
            description: String(m.description || ''),
            placement: (m.placement === 'before' || m.placement === 'inline' ? m.placement : 'after') as
              | 'before'
              | 'after'
              | 'inline',
          }));
        const primaryImg = String(row.imageUrl || '');
        if (primaryImg && !variantImages.some((img) => img.url === primaryImg)) {
          variantImages.unshift({ url: primaryImg, description: '', placement: 'after' });
        }
        const item: VariantQuestionPayload = {
          examQuestionId: Number(row.examQuestionId),
          questionId: Number(row.questionId),
          type: String(row.type),
          promptHtml,
          imageUrl: primaryImg || variantImages[0]?.url || '',
          images: variantImages,
          diagramJson: String(row.diagramJson || ''),
          points: Number(row.points),
          parametricVars,
        };

        if (options) {
          item.options = options.map((o) => ({ id: o.id, label: o.label, isCorrect: Boolean(o.isCorrect) }));
        } else if (row.type === 'matching') {
          const pairs = Array.isArray(correctMeta.pairs) ? correctMeta.pairs : [];
          item.matchingPairs = pairs;
          item.shuffledRights = deterministicShuffle(
            pairs.map((p: { right: string }) => p.right),
            examId * 71 + v * 19
          );
        } else {
          item.correctAnswer = correctAnswer;
        }

        return item;
      });

      db.prepare(
        `INSERT INTO exam_versions (exam_id, version_code, question_order_json, variant_payload_json, is_approved)
         VALUES (?, ?, ?, ?, 0)`
      ).run(examId, versionCode, JSON.stringify(payload.map((p) => p.examQuestionId)), JSON.stringify(payload));

      generated.push({ versionCode, payload });
    }
  })();

  res.json({ versions: generated });
});

router.post('/exams/:id/approve-versions', (req, res) => {
  db.prepare(`UPDATE exam_versions SET is_approved = 1 WHERE exam_id = ?`).run(req.params.id);
  res.json({ ok: true });
});

router.post('/exams/:id/publish', (req, res) => {
  const examId = Number(req.params.id);
  const exam = db.prepare(`SELECT * FROM exams WHERE id = ?`).get(examId) as Record<string, unknown> | undefined;
  if (!exam) {
    res.status(404).json({ error: 'آزمون یافت نشد.' });
    return;
  }

  // Ensure at least version A exists & is approved
  const vCount = db.prepare(`SELECT COUNT(*) AS cnt FROM exam_versions WHERE exam_id = ?`).get(examId) as { cnt: number };
  if (vCount.cnt === 0) {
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
      const rawMedia2 = Array.isArray(correctMeta.media)
        ? (correctMeta.media as Array<Record<string, unknown>>)
        : [];
      const variantImages2 = rawMedia2
        .filter((m) => typeof m?.url === 'string' && String(m.url).startsWith('/api/question-images/'))
        .map((m) => ({
          url: String(m.url),
          description: String(m.description || ''),
          placement: (m.placement === 'before' || m.placement === 'inline' ? m.placement : 'after') as
            | 'before'
            | 'after'
            | 'inline',
        }));
      const primaryImg2 = String(row.imageUrl || '');
      if (primaryImg2 && !variantImages2.some((img) => img.url === primaryImg2)) {
        variantImages2.unshift({ url: primaryImg2, description: '', placement: 'after' });
      }
      const item: VariantQuestionPayload = {
        examQuestionId: Number(row.examQuestionId),
        questionId: Number(row.questionId),
        type: String(row.type),
        promptHtml: String(row.promptHtml),
        imageUrl: primaryImg2 || variantImages2[0]?.url || '',
        images: variantImages2,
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
        item.shuffledRights = deterministicShuffle(
          pairs.map((p: { right: string }) => p.right),
          examId * 17
        );
      } else {
        item.correctAnswer = String(correctMeta.value ?? correctMeta.text ?? '');
      }
      return item;
    });

    db.prepare(
      `INSERT INTO exam_versions (exam_id, version_code, question_order_json, variant_payload_json, is_approved)
       VALUES (?, 'A', ?, ?, 1)`
    ).run(examId, JSON.stringify(payload.map((p) => p.examQuestionId)), JSON.stringify(payload));
  } else {
    db.prepare(`UPDATE exam_versions SET is_approved = 1 WHERE exam_id = ?`).run(examId);
  }

  const nowMs = Date.now();
  const startMs = parseUtcMs(exam.start_at);
  const endMs = parseUtcMs(exam.end_at);
  const nextStatus =
    !Number.isNaN(endMs) && nowMs >= endMs
      ? 'ended'
      : !Number.isNaN(startMs) && startMs <= nowMs
      ? 'active'
      : 'scheduled';

  db.prepare(`UPDATE exams SET status = ?, updated_at = ? WHERE id = ?`).run(
    nextStatus,
    nowUtcIso(),
    examId
  );

  db.prepare(
    `INSERT INTO notifications (class_id, type, title, message, exam_id, created_at)
     VALUES (?, 'new_exam', ?, ?, ?, ?)`
  ).run(
    exam.class_id,
    `آزمون جدید: ${exam.title}`,
    `آزمون ریاضی «${exam.title}» برای کلاس شما منتشر شد. کد ورود به آزمون: ${exam.access_code}`,
    examId,
    nowUtcIso()
  );

  logAudit({
    actorProfileId: req.user!.profileId,
    actorRole: 'teacher',
    eventType: 'exam_published',
    entityType: 'exam',
    entityId: examId,
    ipAddress: req.ip,
  });

  res.json({ ok: true, status: nextStatus });
});

router.post('/exams/:id/remind', (req, res) => {
  const exam = db.prepare(`SELECT id, title, class_id, access_code FROM exams WHERE id = ?`).get(req.params.id) as
    | { id: number; title: string; class_id: number; access_code: string }
    | undefined;
  if (!exam) {
    res.status(404).json({ error: 'آزمون یافت نشد.' });
    return;
  }
  db.prepare(
    `INSERT INTO notifications (class_id, type, title, message, exam_id)
     VALUES (?, 'exam_reminder', ?, ?, ?)`
  ).run(
    exam.class_id,
    `یادآوری آزمون: ${exam.title}`,
    `لطفاً در زمان مقرر وارد آزمون «${exam.title}» شوید. کد ورود: ${exam.access_code}`,
    exam.id
  );
  res.json({ ok: true });
});

router.post('/exams/:id/makeup', (req, res) => {
  const source = db.prepare(`SELECT * FROM exams WHERE id = ?`).get(req.params.id) as
    | Record<string, unknown>
    | undefined;
  if (!source) {
    res.status(404).json({ error: 'آزمون مرجع یافت نشد.' });
    return;
  }

  const startAt = toCanonicalUtcIso(req.body.startAt || new Date().toISOString());
  const endAt = toCanonicalUtcIso(req.body.endAt || new Date(Date.now() + 2 * 3600 * 1000).toISOString());
  if (!startAt || !endAt || parseUtcMs(endAt) <= parseUtcMs(startAt)) {
    res.status(400).json({ error: 'بازه زمانی شروع و پایان آزمون جبرانی نامعتبر است.' });
    return;
  }
  const accessCode = String(req.body.accessCode || `${source.access_code}-M`).trim().slice(0, 30);

  const newExamId = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO exams (title, grade, class_id, lesson, chapters_json, topics_json, start_at, end_at, is_timed, duration_minutes, total_points, access_code, max_attempts, status, shuffle_questions, shuffle_options, enable_variants, variant_count, is_makeup, parent_exam_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, 1, ?)`
      )
      .run(
        `${source.title} (جبرانی)`,
        source.grade,
        source.class_id,
        source.lesson,
        source.chapters_json,
        source.topics_json,
        startAt,
        endAt,
        source.is_timed,
        source.duration_minutes,
        source.total_points,
        accessCode,
        1,
        source.shuffle_questions,
        source.shuffle_options,
        source.enable_variants,
        source.variant_count,
        source.id
      );

    const nId = Number(info.lastInsertRowid);
    const eqs = db
      .prepare(`SELECT question_id, question_order, points FROM exam_questions WHERE exam_id = ?`)
      .all(source.id) as Array<{ question_id: number; question_order: number; points: number }>;
    const stmt = db.prepare(
      `INSERT INTO exam_questions (exam_id, question_id, question_order, points) VALUES (?, ?, ?, ?)`
    );
    for (const eq of eqs) {
      stmt.run(nId, eq.question_id, eq.question_order, eq.points);
    }
    return nId;
  })();

  res.status(201).json({ id: newExamId });
});

router.delete('/exams/:id', (req, res) => {
  const sessions = db.prepare(`SELECT COUNT(*) AS cnt FROM exam_sessions WHERE exam_id = ?`).get(req.params.id) as {
    cnt: number;
  };
  if (sessions.cnt > 0) {
    db.prepare(`UPDATE exams SET status = 'archived' WHERE id = ?`).run(req.params.id);
    res.json({ archived: true });
    return;
  }
  db.prepare(`DELETE FROM exams WHERE id = ?`).run(req.params.id);
  res.json({ deleted: true });
});

// ======================== LIVE MONITORING & CONTROL ========================
router.get('/exams/:id/monitor', (req, res) => {
  const examId = Number(req.params.id);
  const exam = db
    .prepare(`SELECT e.*, c.name AS class_name FROM exams e JOIN classes c ON c.id = e.class_id WHERE e.id = ?`)
    .get(examId) as Record<string, unknown> | undefined;
  if (!exam) {
    res.status(404).json({ error: 'آزمون یافت نشد.' });
    return;
  }

  refreshExamOverallStatus(examId);

  const students = db
    .prepare(
      `SELECT s.id AS student_id, s.student_code, p.full_name, p.username, p.is_active
       FROM students s
       JOIN profiles p ON p.id = s.profile_id
       WHERE s.class_id = ?
       ORDER BY p.full_name ASC`
    )
    .all(exam.class_id) as Array<{
    student_id: number;
    student_code: string;
    full_name: string;
    username: string;
    is_active: number;
  }>;

  // Batch load latest sessions & answered counts (eliminates N+1)
  const allSessions = db
    .prepare(
      `SELECT es.*, ev.version_code,
              (SELECT COUNT(*) FROM answers a WHERE a.session_id = es.id AND (a.answer_text != '' OR a.answer_json != '{}')) AS answered_count
       FROM exam_sessions es
       LEFT JOIN exam_versions ev ON ev.id = es.version_id
       WHERE es.exam_id = ?
       ORDER BY es.student_id ASC, es.attempt_number DESC`
    )
    .all(examId) as Array<Record<string, unknown>>;

  const latestSessionByStudent = new Map<number, Record<string, unknown>>();
  for (const s of allSessions) {
    const sid = Number(s.student_id);
    if (!latestSessionByStudent.has(sid)) {
      latestSessionByStudent.set(sid, s);
    }
  }

  const nowMs = Date.now();
  const rows = students.map((st) => {
    const session = latestSessionByStudent.get(st.student_id);

    let liveState: 'absent' | 'in_progress' | 'disconnected' | 'submitted' | 'reopened' = 'absent';
    let effectiveDeadlineAt: string | null = null;
    let serverRemainingSeconds: number | null = null;

    if (session) {
      const deadlineMs = getEffectiveSessionDeadlineMs({
        status: String(session.status),
        server_deadline_at: session.server_deadline_at ? String(session.server_deadline_at) : null,
        extra_minutes: Number(session.extra_minutes || 0),
        is_timed: Number(exam.is_timed),
        end_at: String(exam.end_at),
      });
      effectiveDeadlineAt = new Date(deadlineMs).toISOString();

      if (session.status === 'submitted') {
        liveState = 'submitted';
        serverRemainingSeconds = 0;
      } else {
        serverRemainingSeconds = Math.max(0, Math.floor((deadlineMs - nowMs) / 1000));
        if (session.status === 'reopened') {
          liveState = 'reopened';
        } else {
          const hbMs = parseUtcMs(session.last_heartbeat_at);
          liveState = Number.isNaN(hbMs) || nowMs - hbMs > 45000 ? 'disconnected' : 'in_progress';
        }
      }
    }

    return {
      studentId: st.student_id,
      fullName: st.full_name,
      username: st.username,
      studentCode: st.student_code,
      liveState,
      sessionId: session?.id || null,
      versionCode: session?.version_code || '—',
      attemptNumber: session?.attempt_number || 0,
      startedAt: session?.started_at || null,
      submittedAt: session?.submitted_at || null,
      extraMinutes: session?.extra_minutes || 0,
      effectiveDeadlineAt,
      serverRemainingSeconds,
      leaveCount: session?.leave_count || 0,
      answeredCount: session?.answered_count || 0,
    };
  });

  res.json({ exam, roster: rows });
});

router.post('/sessions/:sessionId/extend-time', (req, res) => {
  const sessionId = Number(req.params.sessionId);
  const extraMinutes = Number(req.body.extraMinutes);
  if (!Number.isFinite(extraMinutes) || extraMinutes < 1 || extraMinutes > 180) {
    res.status(400).json({ error: 'مقدار تمدید زمان باید بین ۱ تا ۱۸۰ دقیقه باشد.' });
    return;
  }

  const session = db
    .prepare(
      `SELECT es.id, es.exam_id, es.status, es.server_deadline_at, es.extra_minutes, e.is_timed, e.end_at
       FROM exam_sessions es
       JOIN exams e ON e.id = es.exam_id
       WHERE es.id = ?`
    )
    .get(sessionId) as
    | {
        id: number;
        exam_id: number;
        status: string;
        server_deadline_at: string | null;
        extra_minutes: number;
        is_timed: number;
        end_at: string;
      }
    | undefined;

  if (!session) {
    res.status(404).json({ error: 'نشست آزمون یافت نشد.' });
    return;
  }
  if (session.status === 'submitted') {
    res.status(409).json({ error: 'این برگه تحویل داده شده است؛ ابتدا آن را بازگشایی کنید.' });
    return;
  }

  const granted = Math.floor(extraMinutes);
  db.prepare(`UPDATE exam_sessions SET extra_minutes = extra_minutes + ? WHERE id = ?`).run(
    granted,
    sessionId
  );

  const updated = {
    ...session,
    extra_minutes: Number(session.extra_minutes || 0) + granted,
  };
  const effectiveDeadlineAt = new Date(getEffectiveSessionDeadlineMs(updated)).toISOString();
  const serverRemainingSeconds = getServerRemainingSeconds(updated);

  logAudit({
    actorProfileId: req.user!.profileId,
    actorRole: 'teacher',
    eventType: 'extend_time',
    entityType: 'exam_session',
    entityId: sessionId,
    details: { extraMinutes: granted, effectiveDeadlineAt },
    ipAddress: req.ip,
  });
  res.json({ ok: true, effectiveDeadlineAt, serverRemainingSeconds });
});

router.post('/sessions/:sessionId/reopen', (req, res) => {
  const sessionId = Number(req.params.sessionId);
  const rawExtra = req.body?.extraMinutes;
  const grantedMinutes = rawExtra === undefined || rawExtra === null || rawExtra === '' ? 15 : Number(rawExtra);
  if (!Number.isFinite(grantedMinutes) || grantedMinutes < 1 || grantedMinutes > 180) {
    res.status(400).json({ error: 'مهلت بازگشایی باید بین ۱ تا ۱۸۰ دقیقه باشد.' });
    return;
  }

  const grant = Math.floor(grantedMinutes);
  const nowMs = Date.now();
  const nowIso = nowUtcIso();

  const reopenResult = db.transaction(() => {
    const session = db
      .prepare(
        `SELECT es.id, es.exam_id, es.status, es.server_deadline_at, es.extra_minutes, e.is_timed, e.end_at
         FROM exam_sessions es
         JOIN exams e ON e.id = es.exam_id
         WHERE es.id = ?`
      )
      .get(sessionId) as
      | {
          id: number;
          exam_id: number;
          status: string;
          server_deadline_at: string | null;
          extra_minutes: number;
          is_timed: number;
          end_at: string;
        }
      | undefined;

    if (!session) return null;

    const currentDeadlineMs = getEffectiveSessionDeadlineMs(session);
    const minGrantedDeadlineMs = nowMs + grant * 60000;
    const newDeadlineMs = Math.max(minGrantedDeadlineMs, currentDeadlineMs);
    const newDeadlineIso = new Date(newDeadlineMs).toISOString();

    db.prepare(
      `UPDATE exam_sessions
       SET status = 'reopened',
           submitted_at = NULL,
           submission_idempotency_key = NULL,
           server_deadline_at = ?,
           extra_minutes = 0,
           last_heartbeat_at = ?
       WHERE id = ?`
    ).run(newDeadlineIso, nowIso, sessionId);

    refreshExamOverallStatus(session.exam_id, nowMs);

    return {
      examId: session.exam_id,
      effectiveDeadlineAt: newDeadlineIso,
      serverRemainingSeconds: Math.max(0, Math.floor((newDeadlineMs - nowMs) / 1000)),
    };
  }).immediate();

  if (!reopenResult) {
    res.status(404).json({ error: 'نشست آزمون یافت نشد.' });
    return;
  }

  logAudit({
    actorProfileId: req.user!.profileId,
    actorRole: 'teacher',
    eventType: 'exam_reopen',
    entityType: 'exam_session',
    entityId: sessionId,
    details: {
      extraMinutes: grant,
      effectiveDeadlineAt: reopenResult.effectiveDeadlineAt,
    },
    ipAddress: req.ip,
  });

  res.json({
    ok: true,
    extraMinutes: grant,
    effectiveDeadlineAt: reopenResult.effectiveDeadlineAt,
    serverRemainingSeconds: reopenResult.serverRemainingSeconds,
  });
});

// ======================== GRADING & PUBLISHING ========================
router.get('/exams/:id/submissions', (req, res) => {
  const examId = Number(req.params.id);
  const exam = db.prepare(`SELECT * FROM exams WHERE id = ?`).get(examId) as Record<string, unknown> | undefined;
  if (!exam) {
    res.status(404).json({ error: 'آزمون یافت نشد.' });
    return;
  }

  // Batch queries instead of N+1 loops (6 fixed queries regardless of student/question count)
  const sessions = db
    .prepare(
      `SELECT es.*, s.student_code, p.full_name, p.username, ev.version_code, ev.variant_payload_json
       FROM exam_sessions es
       JOIN students s ON s.id = es.student_id
       JOIN profiles p ON p.id = s.profile_id
       LEFT JOIN exam_versions ev ON ev.id = es.version_id
       WHERE es.exam_id = ?
       ORDER BY p.full_name ASC, es.attempt_number DESC`
    )
    .all(examId) as Array<Record<string, unknown>>;

  const questionMetaRows = db
    .prepare(
      `SELECT DISTINCT q.id AS question_id, q.grading_rubric, q.solution_explanation
       FROM exam_questions eq
       JOIN questions q ON q.id = eq.question_id
       WHERE eq.exam_id = ?`
    )
    .all(examId) as Array<{ question_id: number; grading_rubric: string; solution_explanation: string }>;

  const allAnswers = db
    .prepare(
      `SELECT a.id, a.session_id, a.exam_question_id, a.answer_text, a.answer_json
       FROM answers a
       JOIN exam_sessions es ON es.id = a.session_id
       WHERE es.exam_id = ?`
    )
    .all(examId) as Array<{
    id: number;
    session_id: number;
    exam_question_id: number;
    answer_text: string;
    answer_json: string;
  }>;

  const allFiles = db
    .prepare(
      `SELECT af.id, af.session_id, af.answer_id, af.file_name, af.mime_type
       FROM answer_files af
       JOIN exam_sessions es ON es.id = af.session_id
       WHERE es.exam_id = ?`
    )
    .all(examId) as Array<{
    id: number;
    session_id: number;
    answer_id: number;
    file_name: string;
    mime_type: string;
  }>;

  const allGrades = db
    .prepare(
      `SELECT gr.*
       FROM grading_results gr
       JOIN exam_sessions es ON es.id = gr.session_id
       WHERE es.exam_id = ?`
    )
    .all(examId) as Array<Record<string, unknown>>;

  const qMetaMap = new Map(questionMetaRows.map((qm) => [qm.question_id, qm]));

  const answersBySession = new Map<number, Map<number, (typeof allAnswers)[number]>>();
  for (const ans of allAnswers) {
    let sMap = answersBySession.get(ans.session_id);
    if (!sMap) {
      sMap = new Map();
      answersBySession.set(ans.session_id, sMap);
    }
    sMap.set(ans.exam_question_id, ans);
  }

  const filesByAnswer = new Map<number, Array<(typeof allFiles)[number]>>();
  for (const f of allFiles) {
    const list = filesByAnswer.get(f.answer_id);
    if (list) list.push(f);
    else filesByAnswer.set(f.answer_id, [f]);
  }

  const gradesBySession = new Map<number, Map<number, Record<string, unknown>>>();
  for (const gr of allGrades) {
    const sid = Number(gr.session_id);
    let gMap = gradesBySession.get(sid);
    if (!gMap) {
      gMap = new Map();
      gradesBySession.set(sid, gMap);
    }
    gMap.set(Number(gr.exam_question_id), gr);
  }

  const submissions = sessions.map((ses) => {
    const sesId = Number(ses.id);
    const payload: VariantQuestionPayload[] = JSON.parse(String(ses.variant_payload_json || '[]'));
    const ansMap = answersBySession.get(sesId) || new Map<number, (typeof allAnswers)[number]>();
    const gradeMap = gradesBySession.get(sesId) || new Map<number, Record<string, unknown>>();

    const items = payload.map((vq) => {
      const qMeta = qMetaMap.get(vq.questionId);
      const ans = ansMap.get(vq.examQuestionId);
      const gr = gradeMap.get(vq.examQuestionId);
      const itemFiles = ans ? filesByAnswer.get(ans.id) || [] : [];

      return {
        ...vq,
        gradingRubric: qMeta?.grading_rubric || '',
        solutionExplanation: qMeta?.solution_explanation || '',
        studentAnswerText: ans?.answer_text || '',
        studentAnswerJson: ans ? JSON.parse(ans.answer_json || '{}') : {},
        files: itemFiles.map((f) => ({ id: f.id, fileName: f.file_name, url: `/api/files/${f.id}` })),
        maxPoints: gr ? Number(gr.max_points) : vq.points,
        awardedPoints: gr && gr.awarded_points !== null ? Number(gr.awarded_points) : null,
        isAutoGraded: gr ? Boolean(gr.is_auto_graded) : false,
        aiSuggestedPoints: gr && gr.ai_suggested_points !== null ? Number(gr.ai_suggested_points) : null,
        aiFeedback: gr ? String(gr.ai_feedback || '') : '',
        teacherComment: gr ? String(gr.teacher_comment || '') : '',
        isConfirmed: gr ? Boolean(gr.is_confirmed) : false,
      };
    });

    const totalAwarded = items.reduce((s, i) => s + (i.awardedPoints ?? 0), 0);
    const allConfirmed = items.length > 0 && items.every((i) => i.isConfirmed);

    return {
      sessionId: sesId,
      studentId: ses.student_id,
      fullName: ses.full_name,
      username: ses.username,
      studentCode: ses.student_code,
      versionCode: ses.version_code || 'A',
      status: ses.status,
      startedAt: ses.started_at,
      submittedAt: ses.submitted_at,
      leaveCount: ses.leave_count,
      totalAwarded: Math.round(totalAwarded * 100) / 100,
      allConfirmed,
      items,
    };
  });

  res.json({ exam, submissions });
});

router.post('/sessions/:sessionId/auto-grade', (req, res) => {
  try {
    const result = autoGradeSession(Number(req.params.sessionId));
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در تصحیح خودکار' });
  }
});

router.post('/sessions/:sessionId/ai-suggest-grade', async (req, res) => {
  const sessionId = Number(req.params.sessionId);
  const examQuestionId = Number(req.body.examQuestionId);

  const session = db
    .prepare(`SELECT id, exam_id, version_id FROM exam_sessions WHERE id = ?`)
    .get(sessionId) as { id: number; exam_id: number; version_id: number | null } | undefined;

  if (!session) {
    res.status(404).json({ error: 'برگه آزمون یافت نشد.' });
    return;
  }

  const eq = db
    .prepare(
      `SELECT eq.points, q.prompt_html, q.grading_rubric, q.correct_answer_json
       FROM exam_questions eq JOIN questions q ON q.id = eq.question_id
       WHERE eq.id = ? AND eq.exam_id = ?`
    )
    .get(examQuestionId, session.exam_id) as
    | { points: number; prompt_html: string; grading_rubric: string; correct_answer_json: string }
    | undefined;

  if (!eq) {
    res.status(404).json({ error: 'سؤال یافت نشد.' });
    return;
  }

  const ans = db
    .prepare(`SELECT id, answer_text FROM answers WHERE session_id = ? AND exam_question_id = ?`)
    .get(sessionId, examQuestionId) as { id: number; answer_text: string } | undefined;

  const files = ans
    ? (db
        .prepare(`SELECT stored_path, mime_type FROM answer_files WHERE answer_id = ?`)
        .all(ans.id) as Array<{ stored_path: string; mime_type: string }>)
    : [];

  const images: Array<{ mimeType: string; base64Data: string }> = [];
  for (const f of files) {
    const absPath = path.resolve(UPLOAD_DIR, f.stored_path);
    if (absPath.startsWith(UPLOAD_DIR + path.sep) && fs.existsSync(absPath)) {
      images.push({
        mimeType: f.mime_type,
        base64Data: fs.readFileSync(absPath).toString('base64'),
      });
    }
  }

  const correctMeta = JSON.parse(eq.correct_answer_json || '{}');

  try {
    const suggestion = await suggestGrading({
      questionPrompt: eq.prompt_html,
      gradingRubric: eq.grading_rubric,
      correctAnswerText: String(correctMeta.text ?? correctMeta.value ?? ''),
      maxPoints: eq.points,
      studentAnswerText: ans?.answer_text || '',
      images,
    });

    const combinedFeedback = [
      suggestion.strengths ? `نقاط درست: ${suggestion.strengths}` : '',
      suggestion.mistakes ? `نکات اصلاحی: ${suggestion.mistakes}` : '',
      suggestion.feedback,
    ]
      .filter(Boolean)
      .join('\n');

    db.prepare(
      `INSERT INTO grading_results (session_id, exam_question_id, max_points, ai_suggested_points, ai_feedback, is_confirmed, graded_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)
       ON CONFLICT(session_id, exam_question_id) DO UPDATE SET
         ai_suggested_points = excluded.ai_suggested_points,
         ai_feedback = excluded.ai_feedback`
    ).run(sessionId, examQuestionId, eq.points, suggestion.suggestedPoints, combinedFeedback, nowUtcIso());

    res.json({
      suggestedPoints: suggestion.suggestedPoints,
      feedback: combinedFeedback,
    });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'خطا در تحلیل پاسخ با هوش مصنوعی' });
  }
});

const gradeItemSchema = z.object({
  examQuestionId: z.number().int().positive(),
  awardedPoints: z.number().min(0).max(200),
  teacherComment: z.string().max(2000).default(''),
});

router.post('/sessions/:sessionId/grade-item', (req, res) => {
  const parsed = gradeItemSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'نمره واردشده نامعتبر است.' });
    return;
  }

  const sessionId = Number(req.params.sessionId);
  const session = db.prepare(`SELECT exam_id FROM exam_sessions WHERE id = ?`).get(sessionId) as
    | { exam_id: number }
    | undefined;
  if (!session) {
    res.status(404).json({ error: 'نشست یافت نشد.' });
    return;
  }

  const eq = db
    .prepare(`SELECT points FROM exam_questions WHERE id = ? AND exam_id = ?`)
    .get(parsed.data.examQuestionId, session.exam_id) as { points: number } | undefined;
  if (!eq) {
    res.status(404).json({ error: 'سؤال یافت نشد.' });
    return;
  }

  if (parsed.data.awardedPoints > eq.points) {
    res.status(400).json({ error: `نمره نمی‌تواند بیشتر از بارم سؤال (${eq.points}) باشد.` });
    return;
  }

  const nowIso = nowUtcIso();
  db.prepare(
    `INSERT INTO grading_results (session_id, exam_question_id, max_points, awarded_points, is_auto_graded, teacher_comment, is_confirmed, graded_at)
     VALUES (?, ?, ?, ?, 0, ?, 1, ?)
     ON CONFLICT(session_id, exam_question_id) DO UPDATE SET
       awarded_points = excluded.awarded_points,
       teacher_comment = excluded.teacher_comment,
       is_confirmed = 1,
       graded_at = excluded.graded_at`
  ).run(sessionId, parsed.data.examQuestionId, eq.points, parsed.data.awardedPoints, parsed.data.teacherComment, nowIso);

  db.prepare(`UPDATE exams SET status = 'grading', updated_at = ? WHERE id = ? AND status IN ('ended', 'awaiting_grading')`).run(
    nowIso,
    session.exam_id
  );

  logAudit({
    actorProfileId: req.user!.profileId,
    actorRole: 'teacher',
    eventType: 'grade_confirm',
    entityType: 'exam_session',
    entityId: sessionId,
    details: { examQuestionId: parsed.data.examQuestionId, awardedPoints: parsed.data.awardedPoints },
    ipAddress: req.ip,
  });

  res.json({ ok: true });
});

router.post('/exams/:id/publish-results', (req, res) => {
  const examId = Number(req.params.id);
  const exam = db.prepare(`SELECT id, title, class_id FROM exams WHERE id = ?`).get(examId) as
    | { id: number; title: string; class_id: number }
    | undefined;
  if (!exam) {
    res.status(404).json({ error: 'آزمون یافت نشد.' });
    return;
  }

  // Ensure every submitted session has confirmed grades
  const unconfirmed = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM exam_sessions es
       JOIN exam_questions eq ON eq.exam_id = es.exam_id
       LEFT JOIN grading_results gr ON gr.session_id = es.id AND gr.exam_question_id = eq.id
       WHERE es.exam_id = ? AND es.status = 'submitted' AND (gr.id IS NULL OR gr.is_confirmed = 0)`
    )
    .get(examId) as { cnt: number };

  if (unconfirmed.cnt > 0) {
    res.status(400).json({
      error: `هنوز ${unconfirmed.cnt} پاسخ در برگه‌های تحویل‌شده به تأیید نهایی نرسیده است. لطفاً ابتدا تمام پاسخ‌ها را تصحیح و تأیید کنید.`,
    });
    return;
  }

  db.prepare(`UPDATE exams SET status = 'published', updated_at = ? WHERE id = ?`).run(nowUtcIso(), examId);

  db.prepare(
    `INSERT INTO notifications (class_id, type, title, message, exam_id)
     VALUES (?, 'results_published', ?, ?, ?)`
  ).run(
    exam.class_id,
    `انتشار نتایج آزمون: ${exam.title}`,
    `کارنامه و پاسخ‌های تشریحی آزمون «${exam.title}» منتشر شد. اکنون می‌توانید نمره خود را مشاهده کنید.`,
    examId
  );

  logAudit({
    actorProfileId: req.user!.profileId,
    actorRole: 'teacher',
    eventType: 'results_publish',
    entityType: 'exam',
    entityId: examId,
    ipAddress: req.ip,
  });

  res.json({ ok: true });
});

// ======================== REPORTS & EXCEL EXPORT ========================
router.get('/reports/overview', (_req, res) => {
  const exams = db
    .prepare(
      `SELECT e.id, e.title, e.grade, e.total_points, e.status, c.name AS class_name
       FROM exams e
       JOIN classes c ON c.id = e.class_id
       WHERE e.status IN ('graded', 'published', 'awaiting_grading', 'grading', 'ended')
       ORDER BY e.start_at DESC`
    )
    .all() as Array<{
    id: number;
    title: string;
    grade: number;
    total_points: number;
    status: string;
    class_name: string;
  }>;

  const examStats = exams.map((exam) => {
    const scores = db
      .prepare(
        `SELECT es.id AS session_id, p.full_name,
                COALESCE(SUM(CASE WHEN gr.is_confirmed = 1 THEN gr.awarded_points ELSE 0 END), 0) AS score
         FROM exam_sessions es
         JOIN students s ON s.id = es.student_id
         JOIN profiles p ON p.id = s.profile_id
         LEFT JOIN grading_results gr ON gr.session_id = es.id
         WHERE es.exam_id = ? AND es.status = 'submitted'
         GROUP BY es.id`
      )
      .all(exam.id) as Array<{ session_id: number; full_name: string; score: number }>;

    const vals = scores.map((s) => s.score);
    const avg = vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
    const max = vals.length > 0 ? Math.max(...vals) : 0;
    const min = vals.length > 0 ? Math.min(...vals) : 0;

    return {
      ...exam,
      participantCount: scores.length,
      averageScore: Math.round(avg * 100) / 100,
      highestScore: max,
      lowestScore: min,
      studentScores: scores,
    };
  });

  const chapterPerformance = db
    .prepare(
      `SELECT q.chapter, q.grade,
              COUNT(gr.id) AS total_graded,
              COALESCE(AVG(CASE WHEN gr.max_points > 0 THEN (gr.awarded_points * 100.0 / gr.max_points) END), 0) AS avg_percent
       FROM grading_results gr
       JOIN exam_questions eq ON eq.id = gr.exam_question_id
       JOIN questions q ON q.id = eq.question_id
       WHERE gr.is_confirmed = 1
       GROUP BY q.grade, q.chapter
       ORDER BY avg_percent DESC`
    )
    .all();

  const classComparison = db
    .prepare(
      `SELECT c.id, c.name, c.grade,
              COUNT(DISTINCT es.id) AS submissions_count,
              COALESCE(AVG(sub.total_score * 100.0 / NULLIF(e.total_points, 0)), 0) AS avg_percent
       FROM classes c
       LEFT JOIN exams e ON e.class_id = c.id
       LEFT JOIN exam_sessions es ON es.exam_id = e.id AND es.status = 'submitted'
       LEFT JOIN (
         SELECT session_id, SUM(awarded_points) AS total_score
         FROM grading_results WHERE is_confirmed = 1 GROUP BY session_id
       ) sub ON sub.session_id = es.id
       WHERE c.is_archived = 0
       GROUP BY c.id`
    )
    .all();

  const questionAccuracy = db
    .prepare(
      `SELECT q.id, q.prompt_html, q.chapter, q.type,
              COUNT(gr.id) AS attempts,
              SUM(CASE WHEN gr.awarded_points >= gr.max_points * 0.99 THEN 1 ELSE 0 END) AS full_correct_count
       FROM grading_results gr
       JOIN exam_questions eq ON eq.id = gr.exam_question_id
       JOIN questions q ON q.id = eq.question_id
       WHERE gr.is_confirmed = 1
       GROUP BY q.id
       ORDER BY attempts DESC
       LIMIT 30`
    )
    .all();

  res.json({ examStats, chapterPerformance, classComparison, questionAccuracy });
});

router.get('/reports/exam/:id/export-excel', (req, res) => {
  const exam = db
    .prepare(`SELECT e.id, e.title, e.total_points, c.name AS class_name FROM exams e JOIN classes c ON c.id = e.class_id WHERE e.id = ?`)
    .get(req.params.id) as { id: number; title: string; total_points: number; class_name: string } | undefined;

  if (!exam) {
    res.status(404).json({ error: 'آزمون یافت نشد.' });
    return;
  }

  const rows = db
    .prepare(
      `SELECT p.full_name AS "نام و نام خانوادگی",
              p.username AS "نام کاربری",
              s.student_code AS "کد دانش‌آموزی",
              es.status AS "وضعیت برگه",
              es.leave_count AS "تعداد خروج از صفحه",
              COALESCE(SUM(CASE WHEN gr.is_confirmed = 1 THEN gr.awarded_points ELSE 0 END), 0) AS "نمره نهایی"
       FROM students s
       JOIN profiles p ON p.id = s.profile_id
       LEFT JOIN exam_sessions es ON es.student_id = s.id AND es.exam_id = ?
       LEFT JOIN grading_results gr ON gr.session_id = es.id
       WHERE s.class_id = (SELECT class_id FROM exams WHERE id = ?)
       GROUP BY s.id
       ORDER BY p.full_name ASC`
    )
    .all(exam.id, exam.id) as Array<Record<string, unknown>>;

  const formatted = rows.map((r) => ({
    ...r,
    'سقف نمره': exam.total_points,
    'وضعیت برگه': r['وضعیت برگه'] === 'submitted' ? 'تحویل‌شده' : r['وضعیت برگه'] === 'in_progress' ? 'در حال آزمون' : 'غایب',
  }));

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(formatted);
  XLSX.utils.book_append_sheet(wb, ws, 'کارنامه');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="exam-${exam.id}-report.xlsx"`);
  res.send(buf);
});

// ======================== AUDIT LOGS & BACKUPS ========================
router.get('/audit-logs', (_req, res) => {
  const logs = db
    .prepare(
      `SELECT al.*, p.full_name, p.username
       FROM audit_logs al
       LEFT JOIN profiles p ON p.id = al.actor_profile_id
       ORDER BY al.id DESC LIMIT 100`
    )
    .all();
  res.json({ logs });
});

router.get('/storage-info', (_req, res) => {
  const info = getStorageInfo();
  const files = collectUploadFiles(UPLOAD_DIR);
  res.json({
    ...info,
    uploadFileCount: files.length,
    maxRestoreSizeMb: 200,
  });
});

router.get('/backups', (_req, res) => {
  const rows = db.prepare(`SELECT * FROM backups ORDER BY id DESC LIMIT 30`).all();
  res.json({ backups: rows });
});

router.get('/backups/auto', (_req, res) => {
  res.json(getAutoBackupStatus());
});

router.post('/backups/auto/run', async (_req, res) => {
  if (isAutoBackupRunning()) {
    res.status(409).json({ error: 'یک عملیات بکاپ خودکار هم‌اکنون در حال اجرا است.' });
    return;
  }
  try {
    const backup = await runAutomatedBackup({ source: 'manual_trigger' });
    res.status(201).json({ backup });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'خطا در تهیه و اعتبارسنجی بکاپ خودکار.',
    });
  }
});

router.post('/backups/auto/:id/verify', async (req, res) => {
  const backupId = String(req.params.id || '');
  const resolved = resolveAutoBackupZipPath(backupId);
  if (!resolved) {
    res.status(404).json({ error: 'بکاپ خودکار موردنظر یافت نشد.' });
    return;
  }
  try {
    const backup = await reverifyAutoBackup(backupId);
    res.json({ backup });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'خطا در تست بازیابی آزمایشی بکاپ خودکار.',
    });
  }
});

router.get('/backups/auto/:id/download', (req, res) => {
  const backupId = String(req.params.id || '');
  const resolved = resolveAutoBackupZipPath(backupId);
  if (!resolved) {
    res.status(404).json({ error: 'فایل بکاپ خودکار موردنظر یافت نشد.' });
    return;
  }

  const lstat = fs.lstatSync(resolved.zipPath);
  if (!lstat.isFile() || lstat.isSymbolicLink()) {
    res.status(403).json({ error: 'دسترسی به این مسیر مجاز نیست.' });
    return;
  }

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Length', String(lstat.size));
  res.setHeader('Content-Disposition', `attachment; filename="${resolved.filename}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  const stream = fs.createReadStream(resolved.zipPath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.status(500).json({ error: 'خطا در خواندن فایل بکاپ خودکار.' });
    }
  });
  stream.pipe(res);
});

const SAFE_BACKUP_SEG_RE = /^[a-zA-Z0-9._-]+$/;

function isSafeBackupSegment(seg: string): boolean {
  return Boolean(
    seg &&
      SAFE_BACKUP_SEG_RE.test(seg) &&
      seg !== '.' &&
      seg !== '..' &&
      !seg.includes('..')
  );
}

router.get('/backups/saved', (_req, res) => {
  const manualRoot = path.resolve(DATA_DIR, 'backups_manual');
  if (!fs.existsSync(manualRoot)) {
    res.json({ files: [] });
    return;
  }

  const files: Array<{
    folder: string;
    filename: string;
    sizeBytes: number;
    checksum: string;
    createdAt: string;
  }> = [];

  for (const dirEnt of fs.readdirSync(manualRoot, { withFileTypes: true })) {
    if (!dirEnt.isDirectory() || dirEnt.isSymbolicLink()) continue;
    const folder = dirEnt.name;
    if (!isSafeBackupSegment(folder)) continue;
    const folderPath = path.resolve(manualRoot, folder);
    if (!folderPath.startsWith(manualRoot + path.sep)) continue;

    // Optional SHA256SUMS.txt lookup map
    const checksumMap = new Map<string, string>();
    const sumsPath = path.join(folderPath, 'SHA256SUMS.txt');
    if (fs.existsSync(sumsPath) && !fs.lstatSync(sumsPath).isSymbolicLink()) {
      for (const line of fs.readFileSync(sumsPath, 'utf8').split(/\r?\n/)) {
        const m = line.trim().match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
        if (m) checksumMap.set(m[2].trim(), m[1].toLowerCase());
      }
    }

    for (const fileEnt of fs.readdirSync(folderPath, { withFileTypes: true })) {
      if (!fileEnt.isFile() || fileEnt.isSymbolicLink()) continue;
      const filename = fileEnt.name;
      if (!filename.toLowerCase().endsWith('.zip') || !isSafeBackupSegment(filename)) continue;
      const fullPath = path.resolve(folderPath, filename);
      if (!fullPath.startsWith(folderPath + path.sep)) continue;
      const stat = fs.statSync(fullPath);
      files.push({
        folder,
        filename,
        sizeBytes: stat.size,
        checksum: checksumMap.get(filename) || '',
        createdAt: stat.mtime.toISOString(),
      });
    }
  }

  files.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json({ files });
});

router.get('/backups/saved/:folder/:filename/download', (req, res) => {
  const folder = String(req.params.folder || '');
  const filename = String(req.params.filename || '');
  if (!isSafeBackupSegment(folder) || !isSafeBackupSegment(filename) || !filename.toLowerCase().endsWith('.zip')) {
    res.status(400).json({ error: 'نام فایل یا پوشه پشتیبان نامعتبر است.' });
    return;
  }

  const manualRoot = path.resolve(DATA_DIR, 'backups_manual');
  const filePath = path.resolve(manualRoot, folder, filename);
  if (!filePath.startsWith(manualRoot + path.sep) || !fs.existsSync(filePath)) {
    res.status(404).json({ error: 'فایل پشتیبان موردنظر یافت نشد.' });
    return;
  }

  const lstat = fs.lstatSync(filePath);
  if (!lstat.isFile() || lstat.isSymbolicLink()) {
    res.status(403).json({ error: 'دسترسی به این مسیر مجاز نیست.' });
    return;
  }

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Length', String(lstat.size));
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.status(500).json({ error: 'خطا در خواندن فایل پشتیبان.' });
    }
  });
  stream.pipe(res);
});

// Strictly READ-ONLY / DRY-RUN preview endpoint (no apply/write endpoint exists until teacher approval)
router.post('/backups/merge-roster/preview', (req, res) => {
  rosterMergePreviewUpload.single('file')(req, res, async (uploadErr) => {
    if (uploadErr) {
      if (uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'حجم فایل پشتیبان بیشتر از سقف مجاز ۲۰۰ مگابایت است.' });
        return;
      }
      res.status(400).json({
        error: uploadErr instanceof Error ? uploadErr.message : 'خطا در دریافت فایل پشتیبان ZIP.',
      });
      return;
    }

    if (!req.file) {
      res.status(400).json({ error: 'فایل پشتیبان ZIP انتخاب نشده است.' });
      return;
    }

    try {
      const report = await previewRosterMergeFromBackup({
        archiveFilePath: req.file.path,
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
        deleteArchiveOnFinish: true,
      });
      res.json({ report });
    } catch (err) {
      if (fs.existsSync(req.file.path)) {
        try {
          fs.rmSync(req.file.path, { force: true });
        } catch {
          // ignore
        }
      }
      const status = err instanceof RosterMergeValidationError ? 400 : 500;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'خطا در بررسی فایل پشتیبان.',
      });
    }
  });
});

// Locked atomic merge endpoint: ONLY accepts the approved SHA-256 ZIP with explicit confirmation
router.post('/backups/merge-roster/apply', (req, res) => {
  rosterMergePreviewUpload.single('file')(req, res, async (uploadErr) => {
    if (uploadErr) {
      if (uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'حجم فایل پشتیبان بیشتر از سقف مجاز ۲۰۰ مگابایت است.' });
        return;
      }
      res.status(400).json({
        error: uploadErr instanceof Error ? uploadErr.message : 'خطا در دریافت فایل پشتیبان ZIP.',
      });
      return;
    }

    if (!req.file) {
      res.status(400).json({ error: 'فایل پشتیبان ZIP انتخاب نشده است.' });
      return;
    }

    const cleanupFile = () => {
      if (req.file && fs.existsSync(req.file.path)) {
        try {
          fs.rmSync(req.file.path, { force: true });
        } catch {
          // ignore
        }
      }
    };

    const confirmed = String(req.body?.confirmApprovedMerge || '') === 'true';
    const providedSha = String(req.body?.expectedArchiveSha256 || '').trim().toLowerCase();
    if (!confirmed || providedSha !== APPROVED_MERGE_SPEC.expectedArchiveSha256) {
      cleanupFile();
      res.status(400).json({
        error: 'تأیید صریح معلم یا هش SHA-256 موردانتظار ارائه نشده است؛ عملیات متوقف شد.',
      });
      return;
    }

    try {
      const result = await applyApprovedRosterMerge({
        archiveFilePath: req.file.path,
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
        actorProfileId: req.user!.profileId,
        actorUsername: req.user!.username,
        ipAddress: req.ip,
        expectedArchiveSha256: APPROVED_MERGE_SPEC.expectedArchiveSha256,
        expectedManifestVersion: APPROVED_MERGE_SPEC.expectedManifestVersion,
        expectedClassesCount: APPROVED_MERGE_SPEC.expectedClassesCount,
        expectedStudentProfilesCount: APPROVED_MERGE_SPEC.expectedStudentProfilesCount,
        expectedStudentsCount: APPROVED_MERGE_SPEC.expectedStudentsCount,
        deleteArchiveOnFinish: true,
      });
      res.json({ result });
    } catch (err) {
      cleanupFile();
      const status = err instanceof RosterMergeValidationError ? 400 : 500;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'خطا در اجرای ادغام ایمن.',
      });
    }
  });
});

router.post('/backups/export', async (req, res) => {
  let zipFilePath = '';
  try {
    const result = await createBackupZipToFile();
    zipFilePath = result.zipFilePath;

    db.prepare(
      `INSERT INTO backups (created_by_profile_id, backup_name, size_bytes, checksum, notes)
       VALUES (?, ?, ?, ?, ?)`
    ).run(
      req.user!.profileId,
      result.name,
      result.sizeBytes,
      result.checksum,
      String(req.body?.notes || `پشتیبان کامل سامانه (${result.fileCount} فایل تصویری)`)
    );

    logAudit({
      actorProfileId: req.user!.profileId,
      actorRole: 'teacher',
      eventType: 'backup_create',
      details: { name: result.name, checksum: result.checksum, fileCount: result.fileCount, sizeBytes: result.sizeBytes },
      ipAddress: req.ip,
    });

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Length', String(result.sizeBytes));
    res.setHeader('Content-Disposition', `attachment; filename="${result.name}"`);

    const stream = fs.createReadStream(zipFilePath);
    const cleanup = () => {
      if (zipFilePath && fs.existsSync(zipFilePath)) {
        try {
          fs.rmSync(zipFilePath, { force: true });
        } catch {
          // ignore
        }
      }
    };
    res.on('close', cleanup);
    stream.on('error', (streamErr) => {
      cleanup();
      if (!res.headersSent) {
        res.status(500).json({ error: streamErr.message || 'خطا در ارسال فایل پشتیبان.' });
      }
    });
    stream.pipe(res);
  } catch (err) {
    if (zipFilePath && fs.existsSync(zipFilePath)) {
      fs.rmSync(zipFilePath, { force: true });
    }
    res.status(500).json({
      error: err instanceof Error ? err.message : 'خطا در تهیه فایل پشتیبان.',
    });
  }
});

router.post('/backups/restore', (req, res) => {
  backupRestoreUpload.single('file')(req, res, async (uploadErr) => {
    if (uploadErr) {
      if (uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'حجم فایل پشتیبان بیشتر از سقف مجاز ۲۰۰ مگابایت است.' });
        return;
      }
      res.status(400).json({ error: uploadErr instanceof Error ? uploadErr.message : 'خطا در دریافت فایل پشتیبان' });
      return;
    }

    if (!req.file) {
      res.status(400).json({ error: 'فایل پشتیبان انتخاب نشده است.' });
      return;
    }

    try {
      const result = await executeBackupRestore({
        archiveFilePath: req.file.path,
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
        currentUsername: req.user!.username,
      });

      if (result.restoredTeacherId) {
        const freshSession = createUserSession(result.restoredTeacherId);
        setSessionCookie(req, res, freshSession.token);
      }

      logAudit({
        actorProfileId: result.restoredTeacherId,
        actorRole: 'teacher',
        eventType: 'backup_restore',
        details: {
          includesUploads: result.includesUploads,
          restoredFileCount: result.restoredFileCount,
        },
        ipAddress: req.ip,
      });

      res.json({
        ok: true,
        includesUploads: result.includesUploads,
        restoredFileCount: result.restoredFileCount,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'بازیابی فایل پشتیبان با خطا مواجه شد.',
      });
    }
  });
});

export default router;
