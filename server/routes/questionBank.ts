import crypto from 'crypto';
import { Router } from 'express';
import fs from 'fs';
import multer from 'multer';
import path from 'path';
import { z } from 'zod';
import { authenticateRequest, logAudit, requireTeacher } from '../auth.ts';
import { detectQuestionChapterWithAi } from '../ai.ts';
import {
  buildCurriculumCatalogPrompt,
  loadActiveCurriculumChapters,
  resolvePerQuestionChapter,
} from '../chapterClassifier.ts';
import { db, UPLOAD_DIR } from '../db.ts';
import { findDuplicateMatches } from '../duplicateDetection.ts';
import {
  assertInsideUploadDir,
  computeFileSha256,
  cropRegionFromSourcePage,
  getJobDetails,
  getPdfPageCount,
  isValidPdfFile,
  PDFS_DIR,
  QUESTION_IMAGES_DIR,
  renderPdfPageToPng,
  SOURCE_PAGES_DIR,
  startPdfImportJobAsync,
} from '../pdfProcessor.ts';

const router = Router();
router.use(authenticateRequest, requireTeacher);

const pdfStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(PDFS_DIR, { recursive: true });
    cb(null, PDFS_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase() === '.pdf' ? '.pdf' : '.pdf';
    cb(null, `pdf_${Date.now()}_${crypto.randomBytes(6).toString('hex')}${ext}`);
  },
});

const uploadPdf = multer({
  storage: pdfStorage,
  limits: { fileSize: 30 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const okMime = file.mimetype === 'application/pdf' || file.mimetype === 'application/octet-stream';
    const okExt = (file.originalname || '').toLowerCase().endsWith('.pdf');
    if (!okMime && !okExt) {
      cb(new Error('فقط فایل PDF مجاز است.'));
      return;
    }
    cb(null, true);
  },
});

function formatQuestionRow(r: Record<string, unknown>, options: Array<{ id: number; order: number; label: string; isCorrect: boolean }>) {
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
      confidence: Number.isFinite(Number(m.confidence)) ? Number(m.confidence) : 100,
      width: m.width ? Number(m.width) : undefined,
      height: m.height ? Number(m.height) : undefined,
      suspiciousBlank: Boolean(m.suspiciousBlank),
    }));
  if (primaryImageUrl && !images.some((img) => img.url === primaryImageUrl)) {
    images.unshift({
      url: primaryImageUrl,
      description: String((correctAnswer.pdfMeta as Record<string, unknown> | undefined)?.figureDescription || ''),
      placement: 'after',
      confidence: 100,
      width: undefined,
      height: undefined,
      suspiciousBlank: false,
    });
  }

  const chapterMeta =
    correctAnswer.chapterMeta && typeof correctAnswer.chapterMeta === 'object'
      ? (correctAnswer.chapterMeta as Record<string, unknown>)
      : null;

  return {
    id: Number(r.id),
    grade: Number(r.grade),
    chapter: String(r.chapter || ''),
    lesson: String(r.lesson || 'ریاضی'),
    topic: String(r.topic || ''),
    type: String(r.type),
    difficulty: String(r.difficulty),
    promptHtml: String(r.prompt_html || ''),
    imageUrl: primaryImageUrl || images[0]?.url || '',
    images,
    chapterMeta,
    diagramJson: String(r.diagram_json || ''),
    correctAnswer,
    gradingRubric: String(r.grading_rubric || ''),
    solutionExplanation: String(r.solution_explanation || ''),
    defaultPoints: Number(r.default_points) || 2,
    parametricConfig: r.parametric_json ? JSON.parse(String(r.parametric_json)) : null,
    isArchived: Boolean(r.is_archived),
    approvalStatus: String(r.approval_status || 'approved'),
    sourceType: String(r.source_type || 'manual'),
    sourceDocumentId: r.source_document_id ? Number(r.source_document_id) : null,
    sourceDocumentTitle: r.source_document_title ? String(r.source_document_title) : '',
    sourcePageNumber: r.source_page_number ? Number(r.source_page_number) : null,
    sourcePageImageUrl: String(r.source_page_image_url || ''),
    needsReview: Boolean(r.needs_review),
    uncertainReason: String(r.uncertain_reason || ''),
    contentHash: String(r.content_hash || ''),
    duplicateOfId: r.duplicate_of_id ? Number(r.duplicate_of_id) : null,
    duplicateSimilarity: Number(r.duplicate_similarity || 0),
    reviewNote: String(r.review_note || ''),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    options,
  };
}

// =====================================
// Dynamic Curriculum Chapters & Topics
// =====================================
router.get('/chapters', (req, res) => {
  const grade = req.query.grade ? Number(req.query.grade) : null;
  const includeArchived = req.query.archived === '1';
  let sql = `SELECT * FROM curriculum_chapters WHERE (? = 1 OR is_archived = 0)`;
  const params: unknown[] = [includeArchived ? 1 : 0];
  if (grade && [7, 8, 9].includes(grade)) {
    sql += ` AND grade = ?`;
    params.push(grade);
  }
  sql += ` ORDER BY grade ASC, chapter_order ASC, id ASC`;

  const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
  res.json({
    chapters: rows.map((r) => {
      let topics: string[] = [];
      try {
        topics = JSON.parse(String(r.topics_json || '[]'));
      } catch {
        topics = [];
      }
      return {
        id: Number(r.id),
        grade: Number(r.grade),
        lesson: String(r.lesson || 'ریاضی'),
        chapterOrder: Number(r.chapter_order || 1),
        title: String(r.title),
        topics: Array.isArray(topics) ? topics : [],
        isArchived: Boolean(r.is_archived),
      };
    }),
  });
});

const chapterSchema = z.object({
  grade: z.union([z.literal(7), z.literal(8), z.literal(9)]),
  lesson: z.string().trim().min(1).max(80).default('ریاضی'),
  chapterOrder: z.number().int().min(1).max(100).default(1),
  title: z.string().trim().min(1, 'عنوان فصل الزامی است').max(120),
  topics: z.array(z.string().trim().min(1).max(120)).max(50).default([]),
});

router.post('/chapters', (req, res) => {
  const parsed = chapterSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'اطلاعات فصل نامعتبر است.' });
    return;
  }
  const d = parsed.data;
  try {
    const info = db
      .prepare(
        `INSERT INTO curriculum_chapters (grade, lesson, chapter_order, title, topics_json)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(d.grade, d.lesson, d.chapterOrder, d.title, JSON.stringify(d.topics));
    res.status(201).json({ id: Number(info.lastInsertRowid) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'این فصل برای این پایه و درس قبلاً ثبت شده است.' });
      return;
    }
    res.status(500).json({ error: 'خطا در ثبت فصل جدید.' });
  }
});

router.put('/chapters/:id', (req, res) => {
  const id = Number(req.params.id);
  const parsed = chapterSchema.safeParse(req.body);
  if (!Number.isInteger(id) || id <= 0 || !parsed.success) {
    res.status(400).json({ error: parsed.success ? 'شناسه نامعتبر است.' : parsed.error.issues[0]?.message || 'ورودی نامعتبر' });
    return;
  }
  const d = parsed.data;
  try {
    const info = db
      .prepare(
        `UPDATE curriculum_chapters
         SET grade = ?, lesson = ?, chapter_order = ?, title = ?, topics_json = ?
         WHERE id = ?`
      )
      .run(d.grade, d.lesson, d.chapterOrder, d.title, JSON.stringify(d.topics), id);
    if (info.changes === 0) {
      res.status(404).json({ error: 'فصل یافت نشد.' });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'فصل دیگری با همین عنوان در این پایه وجود دارد.' });
      return;
    }
    res.status(500).json({ error: 'خطا در ویرایش فصل.' });
  }
});

router.delete('/chapters/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'شناسه نامعتبر است.' });
    return;
  }
  db.prepare(`UPDATE curriculum_chapters SET is_archived = 1 WHERE id = ?`).run(id);
  res.json({ ok: true });
});

// =====================================
// PDF Source Documents & Async Jobs
// =====================================
router.get('/source-documents', (req, res) => {
  const includeArchived = req.query.archived === '1';
  const grade = req.query.grade ? Number(req.query.grade) : null;

  let sql = `
    SELECT d.*,
      (SELECT COUNT(*) FROM questions q WHERE q.source_document_id = d.id) AS total_questions,
      (SELECT COUNT(*) FROM questions q WHERE q.source_document_id = d.id AND q.approval_status = 'pending_review') AS pending_questions,
      (SELECT COUNT(*) FROM questions q WHERE q.source_document_id = d.id AND q.approval_status = 'approved') AS approved_questions,
      (SELECT id FROM pdf_import_jobs j WHERE j.source_document_id = d.id ORDER BY j.id DESC LIMIT 1) AS latest_job_id
    FROM source_documents d
    WHERE (? = 1 OR d.is_archived = 0)
  `;
  const params: unknown[] = [includeArchived ? 1 : 0];
  if (grade && [7, 8, 9].includes(grade)) {
    sql += ` AND d.grade = ?`;
    params.push(grade);
  }
  sql += ` ORDER BY d.id DESC`;

  const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
  const documents = rows.map((d) => {
    const latestJob = d.latest_job_id ? getJobDetails(Number(d.latest_job_id)) : null;
    return {
      id: Number(d.id),
      title: String(d.title),
      originalName: String(d.original_name),
      sizeBytes: Number(d.size_bytes),
      pageCount: Number(d.page_count),
      grade: Number(d.grade),
      lesson: String(d.lesson || 'ریاضی'),
      chapter: String(d.chapter || ''),
      topic: String(d.topic || ''),
      docKind: String(d.doc_kind || 'unknown'),
      isArchived: Boolean(d.is_archived),
      sha256Short: String(d.sha256_hash || '').slice(0, 12),
      totalQuestions: Number(d.total_questions || 0),
      pendingQuestions: Number(d.pending_questions || 0),
      approvedQuestions: Number(d.approved_questions || 0),
      createdAt: d.created_at,
      latestJob,
    };
  });

  res.json({ documents });
});

router.post('/source-documents', uploadPdf.single('file'), async (req, res) => {
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: 'فایل PDF انتخاب نشده است.' });
    return;
  }

  const cleanup = () => {
    try {
      if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
    } catch {
      // ignore cleanup
    }
  };

  try {
    if (!isValidPdfFile(file.path)) {
      cleanup();
      res.status(415).json({ error: 'محتوای فایل ارسالی یک PDF معتبر نیست.' });
      return;
    }

    const grade = Number(req.body.grade);
    if (![7, 8, 9].includes(grade)) {
      cleanup();
      res.status(400).json({ error: 'پایه تحصیلی باید ۷، ۸ یا ۹ باشد.' });
      return;
    }

    const lesson = String(req.body.lesson || 'ریاضی').trim().slice(0, 80) || 'ریاضی';
    const chapter = String(req.body.chapter || '').trim().slice(0, 120);
    const topic = String(req.body.topic || '').trim().slice(0, 120);
    const title = String(req.body.title || path.basename(file.originalname || 'فایل PDF', '.pdf'))
      .trim()
      .slice(0, 150);

    const sha256 = computeFileSha256(file.path);
    const existingDoc = db
      .prepare(`SELECT id, title, is_archived FROM source_documents WHERE sha256_hash = ?`)
      .get(sha256) as { id: number; title: string; is_archived: number } | undefined;
    if (existingDoc) {
      cleanup();
      res.status(409).json({
        error: `این فایل PDF قبلاً با عنوان «${existingDoc.title}» (شناسه #${existingDoc.id}) در سامانه بارگذاری شده است.`,
        existingDocumentId: existingDoc.id,
      });
      return;
    }

    const pageCount = await getPdfPageCount(file.path);
    if (pageCount > 80) {
      cleanup();
      res.status(400).json({ error: `تعداد صفحات (${pageCount}) بیش از سقف مجاز ۸۰ صفحه برای هر پردازش است. لطفاً فایل را بخش‌بندی کنید.` });
      return;
    }

    const relPath = path.relative(UPLOAD_DIR, file.path);
    const result = db.transaction(() => {
      const docInfo = db
        .prepare(
          `INSERT INTO source_documents (title, original_name, stored_path, sha256_hash, size_bytes, page_count, grade, lesson, chapter, topic, doc_kind, uploaded_by_profile_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unknown', ?)`
        )
        .run(
          title,
          file.originalname || 'document.pdf',
          relPath,
          sha256,
          file.size,
          pageCount,
          grade,
          lesson,
          chapter,
          topic,
          req.user!.profileId
        );
      const docId = Number(docInfo.lastInsertRowid);

      const jobInfo = db
        .prepare(
          `INSERT INTO pdf_import_jobs (source_document_id, status, total_pages, created_by_profile_id)
           VALUES (?, 'queued', ?, ?)`
        )
        .run(docId, pageCount, req.user!.profileId);
      const jobId = Number(jobInfo.lastInsertRowid);

      const insertPage = db.prepare(
        `INSERT INTO pdf_import_job_pages (job_id, source_document_id, page_number, status)
         VALUES (?, ?, ?, 'pending')`
      );
      for (let p = 1; p <= pageCount; p++) {
        insertPage.run(jobId, docId, p);
      }

      return { docId, jobId };
    })();

    logAudit({
      actorProfileId: req.user?.profileId ?? null,
      actorRole: req.user?.role,
      eventType: 'pdf_source_uploaded',
      entityType: 'source_document',
      entityId: result.docId,
      details: {
        title,
        grade,
        chapter,
        pageCount,
        sizeBytes: file.size,
      },
      ipAddress: req.ip,
    });

    startPdfImportJobAsync(result.jobId);

    res.status(201).json({
      documentId: result.docId,
      jobId: result.jobId,
      pageCount,
      message: 'فایل PDF با موفقیت ثبت شد و پردازش صفحه‌به‌صفحه آغاز گردید.',
    });
  } catch (err) {
    cleanup();
    const msg = err instanceof Error ? err.message : 'خطا در بارگذاری و آماده‌سازی PDF.';
    res.status(500).json({ error: msg });
  }
});

router.get('/source-documents/:id/file', (req, res) => {
  const docId = Number(req.params.id);
  if (!Number.isInteger(docId) || docId <= 0) {
    res.status(400).json({ error: 'شناسه فایل نامعتبر است.' });
    return;
  }
  const doc = db
    .prepare(`SELECT stored_path, original_name FROM source_documents WHERE id = ?`)
    .get(docId) as { stored_path: string; original_name: string } | undefined;
  if (!doc) {
    res.status(404).json({ error: 'فایل منبع یافت نشد.' });
    return;
  }
  try {
    const absPath = assertInsideUploadDir(path.resolve(UPLOAD_DIR, doc.stored_path), 'pdfs');
    if (!fs.existsSync(absPath)) {
      res.status(404).json({ error: 'فایل PDF روی سرور موجود نیست.' });
      return;
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `inline; filename="source_${docId}.pdf"`);
    res.sendFile(absPath);
  } catch {
    res.status(403).json({ error: 'دسترسی به مسیر فایل مجاز نیست.' });
  }
});

router.get('/source-documents/:id/pages/:pageNum/image', async (req, res) => {
  const docId = Number(req.params.id);
  const pageNum = Number(req.params.pageNum);
  if (!Number.isInteger(docId) || docId <= 0 || !Number.isInteger(pageNum) || pageNum <= 0) {
    res.status(400).json({ error: 'شناسه فایل یا شماره صفحه نامعتبر است.' });
    return;
  }
  const doc = db
    .prepare(`SELECT stored_path, page_count FROM source_documents WHERE id = ?`)
    .get(docId) as { stored_path: string; page_count: number } | undefined;
  if (!doc || pageNum > doc.page_count) {
    res.status(404).json({ error: 'صفحه موردنظر یافت نشد.' });
    return;
  }

  try {
    const pngPath = assertInsideUploadDir(
      path.join(SOURCE_PAGES_DIR, `doc_${docId}`, `page_${pageNum}.png`),
      'source_pages'
    );
    if (!fs.existsSync(pngPath)) {
      const pdfAbsPath = assertInsideUploadDir(path.resolve(UPLOAD_DIR, doc.stored_path), 'pdfs');
      if (!fs.existsSync(pdfAbsPath)) {
        res.status(404).json({ error: 'فایل PDF روی سرور موجود نیست.' });
        return;
      }
      await renderPdfPageToPng(pdfAbsPath, pageNum, pngPath, 220);
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.sendFile(pngPath);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'خطا در نمایش تصویر صفحه.' });
  }
});

const manualCropSchema = z.object({
  x: z.number().min(0).max(990),
  y: z.number().min(0).max(990),
  w: z.number().min(15).max(1000),
  h: z.number().min(15).max(1000),
  description: z.string().max(300).optional().default(''),
  placement: z.enum(['before', 'after', 'inline']).optional().default('after'),
  questionId: z.number().int().positive().optional(),
});

router.post('/source-documents/:id/pages/:pageNum/crop', async (req, res) => {
  const docId = Number(req.params.id);
  const pageNum = Number(req.params.pageNum);
  const parsed = manualCropSchema.safeParse(req.body);
  if (!Number.isInteger(docId) || docId <= 0 || !Number.isInteger(pageNum) || pageNum <= 0 || !parsed.success) {
    res.status(400).json({ error: 'مختصات برش یا شناسه صفحه نامعتبر است.' });
    return;
  }

  try {
    const cropped = await cropRegionFromSourcePage({
      sourceDocumentId: docId,
      pageNumber: pageNum,
      bbox: {
        x: parsed.data.x,
        y: parsed.data.y,
        w: Math.min(parsed.data.w, 1000 - parsed.data.x),
        h: Math.min(parsed.data.h, 1000 - parsed.data.y),
      },
      description: parsed.data.description,
      placement: parsed.data.placement,
    });

    if (parsed.data.questionId) {
      const qRow = db
        .prepare(`SELECT id, image_url, correct_answer_json FROM questions WHERE id = ?`)
        .get(parsed.data.questionId) as { id: number; image_url: string; correct_answer_json: string } | undefined;
      if (qRow) {
        let ca: Record<string, unknown> = {};
        try {
          ca = JSON.parse(qRow.correct_answer_json || '{}');
        } catch {
          ca = {};
        }
        const media = Array.isArray(ca.media) ? [...(ca.media as Array<Record<string, unknown>>)] : [];
        media.push({
          url: cropped.url,
          description: cropped.description,
          placement: cropped.placement,
          confidence: 100,
          bbox: cropped.bbox,
          width: cropped.width,
          height: cropped.height,
          suspiciousBlank: cropped.suspiciousBlank,
        });
        ca.media = media;
        const primaryUrl = qRow.image_url || cropped.url;
        db.prepare(`UPDATE questions SET image_url = ?, correct_answer_json = ?, updated_at = datetime('now') WHERE id = ?`).run(
          primaryUrl,
          JSON.stringify(ca),
          qRow.id
        );
        db.prepare(
          `INSERT INTO question_revisions (question_id, actor_profile_id, action, summary, snapshot_json)
           VALUES (?, ?, 'figure_cropped', ?, ?)`
        ).run(
          qRow.id,
          req.user!.profileId,
          `برش دستی شکل از صفحه ${pageNum} فایل منبع #${docId}`,
          JSON.stringify({ url: cropped.url, description: cropped.description })
        );
      }
    }

    res.status(201).json({
      image: {
        url: cropped.url,
        description: cropped.description,
        placement: cropped.placement,
        confidence: 100,
        width: cropped.width,
        height: cropped.height,
        suspiciousBlank: cropped.suspiciousBlank,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'خطا در برش تصویر از صفحه منبع.' });
  }
});

router.patch('/source-documents/:id/archive', (req, res) => {
  const docId = Number(req.params.id);
  const archived = Boolean(req.body?.isArchived);
  db.prepare(`UPDATE source_documents SET is_archived = ?, updated_at = datetime('now') WHERE id = ?`).run(
    archived ? 1 : 0,
    docId
  );
  logAudit({
    actorProfileId: req.user?.profileId ?? null,
    actorRole: req.user?.role,
    eventType: archived ? 'pdf_source_archived' : 'pdf_source_restored',
    entityType: 'source_document',
    entityId: docId,
    details: {},
    ipAddress: req.ip,
  });
  res.json({ ok: true });
});

router.delete('/source-documents/:id', (req, res) => {
  const docId = Number(req.params.id);
  const confirm = req.body?.confirm === true || req.query.confirm === '1';
  if (!confirm) {
    res.status(400).json({ error: 'برای حذف منبع PDF، تأیید صریح الزامی است.' });
    return;
  }
  const doc = db
    .prepare(`SELECT id, stored_path, title FROM source_documents WHERE id = ?`)
    .get(docId) as { id: number; stored_path: string; title: string } | undefined;
  if (!doc) {
    res.status(404).json({ error: 'فایل منبع یافت نشد.' });
    return;
  }

  // Detach questions safely rather than deleting approved/used questions
  db.transaction(() => {
    db.prepare(`UPDATE questions SET source_document_id = NULL WHERE source_document_id = ?`).run(docId);
    db.prepare(`DELETE FROM source_documents WHERE id = ?`).run(docId);
  })();

  try {
    const absPdf = assertInsideUploadDir(path.resolve(UPLOAD_DIR, doc.stored_path), 'pdfs');
    if (fs.existsSync(absPdf)) fs.unlinkSync(absPdf);
    const pageDir = assertInsideUploadDir(path.join(SOURCE_PAGES_DIR, `doc_${docId}`), 'source_pages');
    if (fs.existsSync(pageDir)) fs.rmSync(pageDir, { recursive: true, force: true });
  } catch {
    // ignore file cleanup error
  }

  logAudit({
    actorProfileId: req.user?.profileId ?? null,
    actorRole: req.user?.role,
    eventType: 'pdf_source_deleted',
    entityType: 'source_document',
    entityId: docId,
    details: { title: doc.title },
    ipAddress: req.ip,
  });
  res.json({ ok: true });
});

router.get('/jobs', (_req, res) => {
  const rows = db.prepare(`SELECT id FROM pdf_import_jobs ORDER BY id DESC LIMIT 30`).all() as Array<{ id: number }>;
  res.json({ jobs: rows.map((r) => getJobDetails(r.id)).filter(Boolean) });
});

router.get('/jobs/:jobId', (req, res) => {
  const jobId = Number(req.params.jobId);
  const details = getJobDetails(jobId);
  if (!details) {
    res.status(404).json({ error: 'عملیات پردازش یافت نشد.' });
    return;
  }
  res.json({ job: details });
});

router.post('/jobs/:jobId/retry', (req, res) => {
  const jobId = Number(req.params.jobId);
  const job = db.prepare(`SELECT id FROM pdf_import_jobs WHERE id = ?`).get(jobId) as { id: number } | undefined;
  if (!job) {
    res.status(404).json({ error: 'عملیات پردازش یافت نشد.' });
    return;
  }
  const resetCount = db
    .prepare(
      `UPDATE pdf_import_job_pages SET status = 'pending', error_message = '', updated_at = datetime('now')
       WHERE job_id = ? AND status = 'failed'`
    )
    .run(jobId).changes;
  const remainingPending = (
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM pdf_import_job_pages WHERE job_id = ? AND status = 'pending'`)
      .get(jobId) as { cnt: number }
  ).cnt;

  if (resetCount === 0 && remainingPending === 0) {
    res.json({ ok: true, message: 'صفحه ناموفق یا معوقی برای تلاش مجدد وجود ندارد.' });
    return;
  }

  db.prepare(`UPDATE pdf_import_jobs SET status = 'queued', finished_at = NULL, updated_at = datetime('now') WHERE id = ?`).run(
    jobId
  );
  startPdfImportJobAsync(jobId);
  res.json({ ok: true, retriedPages: resetCount + remainingPending });
});

// =====================================
// Smart Question Bank & Review Queue
// =====================================
router.get('/stats', (_req, res) => {
  const counts = db
    .prepare(
      `SELECT
         SUM(CASE WHEN approval_status = 'approved' AND is_archived = 0 THEN 1 ELSE 0 END) AS approved,
         SUM(CASE WHEN approval_status = 'pending_review' AND is_archived = 0 THEN 1 ELSE 0 END) AS pending,
         SUM(CASE WHEN approval_status = 'rejected' THEN 1 ELSE 0 END) AS rejected,
         SUM(CASE WHEN is_archived = 1 THEN 1 ELSE 0 END) AS archived,
         SUM(CASE WHEN approval_status = 'pending_review' AND is_archived = 0 AND needs_review = 1 THEN 1 ELSE 0 END) AS flagged
       FROM questions`
    )
    .get() as Record<string, number>;
  const sourceDocsCount = (
    db.prepare(`SELECT COUNT(*) AS cnt FROM source_documents WHERE is_archived = 0`).get() as { cnt: number }
  ).cnt;
  const activeJobsCount = (
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM pdf_import_jobs WHERE status IN ('queued', 'processing')`)
      .get() as { cnt: number }
  ).cnt;

  res.json({
    approved: Number(counts.approved || 0),
    pending: Number(counts.pending || 0),
    rejected: Number(counts.rejected || 0),
    archived: Number(counts.archived || 0),
    flagged: Number(counts.flagged || 0),
    sourceDocsCount,
    activeJobsCount,
  });
});

router.get('/questions', (req, res) => {
  const grade = req.query.grade ? Number(req.query.grade) : null;
  const lesson = req.query.lesson ? String(req.query.lesson).trim() : '';
  const chapter = req.query.chapter ? String(req.query.chapter).trim() : '';
  const topic = req.query.topic ? String(req.query.topic).trim() : '';
  const type = req.query.type ? String(req.query.type).trim() : '';
  const difficulty = req.query.difficulty ? String(req.query.difficulty).trim() : '';
  const sourceType = req.query.sourceType ? String(req.query.sourceType).trim() : '';
  const sourceDocumentId = req.query.sourceDocumentId ? Number(req.query.sourceDocumentId) : null;
  const approvalStatus = req.query.approvalStatus ? String(req.query.approvalStatus).trim() : 'approved';
  const needsReviewOnly = req.query.needsReview === '1';
  const archivedOnly = req.query.archived === '1';
  const minPoints = req.query.minPoints !== undefined && req.query.minPoints !== '' ? Number(req.query.minPoints) : null;
  const maxPoints = req.query.maxPoints !== undefined && req.query.maxPoints !== '' ? Number(req.query.maxPoints) : null;
  const search = req.query.q ? `%${String(req.query.q).trim()}%` : '';

  let sql = `
    SELECT q.*, d.title AS source_document_title
    FROM questions q
    LEFT JOIN source_documents d ON d.id = q.source_document_id
    WHERE 1 = 1
  `;
  const params: unknown[] = [];

  if (archivedOnly) {
    sql += ` AND q.is_archived = 1`;
  } else if (approvalStatus !== 'all') {
    sql += ` AND q.is_archived = 0 AND q.approval_status = ?`;
    params.push(approvalStatus);
  }
  if (grade && [7, 8, 9].includes(grade)) {
    sql += ` AND q.grade = ?`;
    params.push(grade);
  }
  if (lesson) {
    sql += ` AND q.lesson = ?`;
    params.push(lesson);
  }
  if (chapter) {
    sql += ` AND q.chapter LIKE ?`;
    params.push(`%${chapter}%`);
  }
  if (topic) {
    sql += ` AND q.topic LIKE ?`;
    params.push(`%${topic}%`);
  }
  if (type) {
    sql += ` AND q.type = ?`;
    params.push(type);
  }
  if (difficulty) {
    sql += ` AND q.difficulty = ?`;
    params.push(difficulty);
  }
  if (sourceType) {
    sql += ` AND q.source_type = ?`;
    params.push(sourceType);
  }
  if (sourceDocumentId && Number.isInteger(sourceDocumentId)) {
    sql += ` AND q.source_document_id = ?`;
    params.push(sourceDocumentId);
  }
  if (needsReviewOnly) {
    sql += ` AND q.needs_review = 1`;
  }
  if (minPoints !== null && Number.isFinite(minPoints)) {
    sql += ` AND q.default_points >= ?`;
    params.push(minPoints);
  }
  if (maxPoints !== null && Number.isFinite(maxPoints)) {
    sql += ` AND q.default_points <= ?`;
    params.push(maxPoints);
  }
  if (search) {
    sql += ` AND (q.prompt_html LIKE ? OR q.topic LIKE ? OR q.chapter LIKE ? OR q.uncertain_reason LIKE ?)`;
    params.push(search, search, search, search);
  }

  sql += ` ORDER BY q.needs_review DESC, q.id DESC LIMIT 300`;

  const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
  const optStmt = db.prepare(
    `SELECT id, option_order, label, is_correct FROM question_options WHERE question_id = ? ORDER BY option_order ASC`
  );

  const questions = rows.map((r) => {
    const opts = (optStmt.all(r.id) as Array<{ id: number; option_order: number; label: string; is_correct: number }>).map(
      (o) => ({ id: o.id, order: o.option_order, label: o.label, isCorrect: Boolean(o.is_correct) })
    );
    return formatQuestionRow(r, opts);
  });

  res.json({ questions });
});

router.get('/questions/:id', (req, res) => {
  const qId = Number(req.params.id);
  const row = db
    .prepare(
      `SELECT q.*, d.title AS source_document_title
       FROM questions q
       LEFT JOIN source_documents d ON d.id = q.source_document_id
       WHERE q.id = ?`
    )
    .get(qId) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: 'سؤال یافت نشد.' });
    return;
  }

  const opts = (
    db
      .prepare(`SELECT id, option_order, label, is_correct FROM question_options WHERE question_id = ? ORDER BY option_order ASC`)
      .all(qId) as Array<{ id: number; option_order: number; label: string; is_correct: number }>
  ).map((o) => ({ id: o.id, order: o.option_order, label: o.label, isCorrect: Boolean(o.is_correct) }));

  const dupResult = findDuplicateMatches(db, {
    grade: Number(row.grade),
    promptHtml: String(row.prompt_html || ''),
    options: opts,
    excludeId: qId,
  });

  const revisions = db
    .prepare(
      `SELECT r.id, r.action, r.summary, r.created_at, p.full_name AS actor_name
       FROM question_revisions r
       LEFT JOIN profiles p ON p.id = r.actor_profile_id
       WHERE r.question_id = ?
       ORDER BY r.id DESC
       LIMIT 30`
    )
    .all(qId);

  res.json({
    question: formatQuestionRow(row, opts),
    duplicateMatches: dupResult.matches,
    revisions,
  });
});

router.post('/questions/check-duplicates', (req, res) => {
  const grade = Number(req.body?.grade);
  const promptHtml = String(req.body?.promptHtml || '');
  const options = Array.isArray(req.body?.options) ? req.body.options : [];
  const excludeId = req.body?.excludeId ? Number(req.body.excludeId) : undefined;
  if (![7, 8, 9].includes(grade) || !promptHtml.trim()) {
    res.json({ matches: [], bestMatch: null });
    return;
  }
  const result = findDuplicateMatches(db, { grade, promptHtml, options, excludeId });
  res.json(result);
});

const reviewActionSchema = z.object({
  action: z.enum(['approve', 'reject', 'pending_review', 'archive', 'restore']),
  note: z.string().max(1000).optional().default(''),
});

router.post('/questions/:id/review', (req, res) => {
  const qId = Number(req.params.id);
  const parsed = reviewActionSchema.safeParse(req.body);
  if (!Number.isInteger(qId) || qId <= 0 || !parsed.success) {
    res.status(400).json({ error: 'درخواست نامعتبر است.' });
    return;
  }
  const existing = db.prepare(`SELECT * FROM questions WHERE id = ?`).get(qId) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'سؤال یافت نشد.' });
    return;
  }

  const { action, note } = parsed.data;
  if (action === 'approve') {
    db.prepare(
      `UPDATE questions SET approval_status = 'approved', is_archived = 0, needs_review = 0, review_note = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(note, qId);
  } else if (action === 'reject') {
    db.prepare(
      `UPDATE questions SET approval_status = 'rejected', review_note = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(note, qId);
  } else if (action === 'pending_review') {
    db.prepare(
      `UPDATE questions SET approval_status = 'pending_review', is_archived = 0, review_note = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(note, qId);
  } else if (action === 'archive') {
    db.prepare(
      `UPDATE questions SET is_archived = 1, review_note = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(note, qId);
  } else if (action === 'restore') {
    db.prepare(
      `UPDATE questions SET is_archived = 0, approval_status = CASE WHEN approval_status = 'rejected' THEN 'pending_review' ELSE approval_status END, updated_at = datetime('now') WHERE id = ?`
    ).run(qId);
  }

  const labels: Record<string, string> = {
    approve: 'تأیید و انتقال به بانک اصلی',
    reject: 'رد سؤال در صف بازبینی',
    pending_review: 'انتقال به صف انتظار تأیید',
    archive: 'آرشیو سؤال',
    restore: 'بازگردانی سؤال از آرشیو',
  };
  db.prepare(
    `INSERT INTO question_revisions (question_id, actor_profile_id, action, summary, snapshot_json)
     VALUES (?, ?, ?, ?, ?)`
  ).run(qId, req.user!.profileId, action, note ? `${labels[action]} — ${note}` : labels[action], JSON.stringify({ action, note }));

  logAudit({
    actorProfileId: req.user?.profileId ?? null,
    actorRole: req.user?.role,
    eventType: `question_${action}`,
    entityType: 'question',
    entityId: qId,
    details: { note },
    ipAddress: req.ip,
  });
  res.json({ ok: true });
});

router.post('/questions/bulk-review', (req, res) => {
  const schema = z.object({
    questionIds: z.array(z.number().int().positive()).min(1).max(200),
    action: z.enum(['approve', 'reject', 'archive', 'restore']),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'فهرست سؤالات یا عملیات نامعتبر است.' });
    return;
  }

  const { questionIds, action } = parsed.data;
  const changed = db.transaction(() => {
    let count = 0;
    const revStmt = db.prepare(
      `INSERT INTO question_revisions (question_id, actor_profile_id, action, summary, snapshot_json)
       VALUES (?, ?, ?, ?, '{}')`
    );
    for (const qId of questionIds) {
      let info;
      if (action === 'approve') {
        info = db
          .prepare(
            `UPDATE questions SET approval_status = 'approved', is_archived = 0, needs_review = 0, updated_at = datetime('now') WHERE id = ?`
          )
          .run(qId);
      } else if (action === 'reject') {
        info = db
          .prepare(`UPDATE questions SET approval_status = 'rejected', updated_at = datetime('now') WHERE id = ?`)
          .run(qId);
      } else if (action === 'archive') {
        info = db
          .prepare(`UPDATE questions SET is_archived = 1, updated_at = datetime('now') WHERE id = ?`)
          .run(qId);
      } else {
        info = db
          .prepare(`UPDATE questions SET is_archived = 0, updated_at = datetime('now') WHERE id = ?`)
          .run(qId);
      }
      if (info.changes > 0) {
        revStmt.run(qId, req.user!.profileId, action, `عملیات گروهی: ${action}`);
        count++;
      }
    }
    return count;
  })();

  logAudit({
    actorProfileId: req.user?.profileId ?? null,
    actorRole: req.user?.role,
    eventType: `question_bulk_${action}`,
    entityType: 'question',
    entityId: 'bulk',
    details: { count: changed },
    ipAddress: req.ip,
  });
  res.json({ ok: true, count: changed });
});

router.post('/questions/:id/duplicate', (req, res) => {
  const qId = Number(req.params.id);
  const src = db.prepare(`SELECT * FROM questions WHERE id = ?`).get(qId) as Record<string, unknown> | undefined;
  if (!src) {
    res.status(404).json({ error: 'سؤال مبدأ یافت نشد.' });
    return;
  }
  const srcOpts = db
    .prepare(`SELECT option_order, label, is_correct FROM question_options WHERE question_id = ? ORDER BY option_order ASC`)
    .all(qId) as Array<{ option_order: number; label: string; is_correct: number }>;

  const newId = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO questions (
           grade, chapter, lesson, topic, type, difficulty, prompt_html, image_url, diagram_json,
           correct_answer_json, grading_rubric, solution_explanation, default_points, parametric_json,
           approval_status, source_type, source_document_id, source_page_number, source_page_image_url,
           needs_review, uncertain_reason, content_hash, normalized_text, math_signature
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_review', 'manual', ?, ?, ?, 0, '', ?, ?, ?)`
      )
      .run(
        src.grade,
        src.chapter,
        src.lesson,
        src.topic,
        src.type,
        src.difficulty,
        `${String(src.prompt_html)} (کپی)`,
        src.image_url,
        src.diagram_json,
        src.correct_answer_json,
        src.grading_rubric,
        src.solution_explanation,
        src.default_points,
        src.parametric_json,
        src.source_document_id,
        src.source_page_number,
        src.source_page_image_url,
        '',
        src.normalized_text,
        src.math_signature
      );
    const createdId = Number(info.lastInsertRowid);
    const optStmt = db.prepare(
      `INSERT INTO question_options (question_id, option_order, label, is_correct) VALUES (?, ?, ?, ?)`
    );
    srcOpts.forEach((o) => optStmt.run(createdId, o.option_order, o.label, o.is_correct));
    db.prepare(
      `INSERT INTO question_revisions (question_id, actor_profile_id, action, summary, snapshot_json)
       VALUES (?, ?, 'duplicated', ?, '{}')`
    ).run(createdId, req.user!.profileId, `کپی‌شده از سؤال #${qId}`);
    return createdId;
  })();

  res.status(201).json({ id: newId });
});

// =====================================
// Smart Per-Question Chapter Detection
// =====================================
router.post('/questions/detect-chapter', async (req, res) => {
  const promptHtml = String(req.body?.promptHtml || '').trim();
  if (!promptHtml) {
    res.status(400).json({ error: 'متن سؤال برای تشخیص فصل الزامی است.' });
    return;
  }
  const preferredGradeRaw = Number(req.body?.grade);
  const preferredGrade: 7 | 8 | 9 | null =
    preferredGradeRaw === 7 || preferredGradeRaw === 8 || preferredGradeRaw === 9
      ? preferredGradeRaw
      : null;
  const optionsText = Array.isArray(req.body?.options)
    ? req.body.options
        .map((o: unknown) => (typeof o === 'string' ? o : String((o as { label?: unknown })?.label || '')))
        .filter(Boolean)
        .join(' | ')
    : '';
  const figureDescription = String(req.body?.figureDescription || '').trim();
  const imageUrl = String(req.body?.imageUrl || '').trim();

  let imageBuffer: Buffer | null = null;
  let imageMimeType = 'image/png';
  if (imageUrl.startsWith('/api/question-images/')) {
    const safeName = path.basename(imageUrl);
    const absPath = path.resolve(QUESTION_IMAGES_DIR, safeName);
    if (absPath.startsWith(QUESTION_IMAGES_DIR + path.sep) && fs.existsSync(absPath)) {
      imageBuffer = fs.readFileSync(absPath);
      if (safeName.toLowerCase().endsWith('.jpg') || safeName.toLowerCase().endsWith('.jpeg')) {
        imageMimeType = 'image/jpeg';
      } else if (safeName.toLowerCase().endsWith('.webp')) {
        imageMimeType = 'image/webp';
      }
    }
  }

  const activeChapters = loadActiveCurriculumChapters(db);
  const catalog = buildCurriculumCatalogPrompt(activeChapters, preferredGrade);

  let aiRes: Awaited<ReturnType<typeof detectQuestionChapterWithAi>> | null = null;
  try {
    aiRes = await detectQuestionChapterWithAi({
      promptText: promptHtml,
      optionsText,
      figureDescription,
      preferredGrade,
      curriculumCatalogPrompt: catalog,
      imageBuffer,
      imageMimeType,
    });
  } catch {
    // Graceful fallback to deterministic DB-grounded lexicon classification
    aiRes = null;
  }

  const resolved = resolvePerQuestionChapter({
    chapters: activeChapters,
    promptText: promptHtml,
    optionsText,
    figureDescription,
    preferredGrade,
    aiDetectedGrade: aiRes?.detectedGrade ?? null,
    aiDetectedChapter: aiRes?.detectedChapter ?? '',
    aiTopic: aiRes?.topic ?? '',
    aiConfidence: aiRes?.confidence ?? null,
    aiSecondaryChapters: aiRes?.secondaryChapters ?? [],
    aiChapterReason: aiRes?.reason ?? '',
    aiNeedsChapterReview: aiRes?.needsChapterReview ?? false,
  });

  res.json({ result: resolved });
});

router.post('/questions/:id/redetect-chapter', async (req, res) => {
  const qId = Number(req.params.id);
  const row = db.prepare(`SELECT * FROM questions WHERE id = ?`).get(qId) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: 'سؤال یافت نشد.' });
    return;
  }
  const opts = (
    db.prepare(`SELECT label FROM question_options WHERE question_id = ? ORDER BY option_order ASC`).all(qId) as Array<{
      label: string;
    }>
  ).map((o) => o.label);

  let ca: Record<string, unknown> = {};
  try {
    ca = JSON.parse(String(row.correct_answer_json || '{}'));
  } catch {
    ca = {};
  }
  const pdfMeta = (ca.pdfMeta || {}) as Record<string, unknown>;
  const mediaList = Array.isArray(ca.media) ? (ca.media as Array<Record<string, unknown>>) : [];
  const figureDescription = [
    String(pdfMeta.figureDescription || ''),
    ...mediaList.map((m) => String(m?.description || '')),
  ]
    .filter(Boolean)
    .join(' ');

  let imageBuffer: Buffer | null = null;
  let imageMimeType = 'image/png';
  const primaryUrl = String(row.image_url || '');
  if (primaryUrl.startsWith('/api/question-images/')) {
    const safeName = path.basename(primaryUrl);
    const absPath = path.resolve(QUESTION_IMAGES_DIR, safeName);
    if (absPath.startsWith(QUESTION_IMAGES_DIR + path.sep) && fs.existsSync(absPath)) {
      imageBuffer = fs.readFileSync(absPath);
      if (safeName.toLowerCase().endsWith('.jpg') || safeName.toLowerCase().endsWith('.jpeg')) {
        imageMimeType = 'image/jpeg';
      } else if (safeName.toLowerCase().endsWith('.webp')) {
        imageMimeType = 'image/webp';
      }
    }
  }

  const activeChapters = loadActiveCurriculumChapters(db);
  const rawGrade = Number(row.grade);
  const preferredGrade: 7 | 8 | 9 | null = rawGrade === 7 || rawGrade === 8 || rawGrade === 9 ? rawGrade : null;
  const catalog = buildCurriculumCatalogPrompt(activeChapters, preferredGrade);

  let aiRes: Awaited<ReturnType<typeof detectQuestionChapterWithAi>> | null = null;
  try {
    aiRes = await detectQuestionChapterWithAi({
      promptText: String(row.prompt_html || ''),
      optionsText: opts.join(' | '),
      figureDescription,
      preferredGrade,
      curriculumCatalogPrompt: catalog,
      imageBuffer,
      imageMimeType,
    });
  } catch {
    aiRes = null;
  }

  const resolved = resolvePerQuestionChapter({
    chapters: activeChapters,
    promptText: String(row.prompt_html || ''),
    optionsText: opts.join(' | '),
    figureDescription,
    preferredGrade,
    aiDetectedGrade: aiRes?.detectedGrade ?? null,
    aiDetectedChapter: aiRes?.detectedChapter ?? '',
    aiTopic: aiRes?.topic ?? String(row.topic || ''),
    aiConfidence: aiRes?.confidence ?? null,
    aiSecondaryChapters: aiRes?.secondaryChapters ?? [],
    aiChapterReason: aiRes?.reason ?? '',
    aiNeedsChapterReview: aiRes?.needsChapterReview ?? false,
  });

  ca.chapterMeta = resolved;
  const updatedReason = resolved.needsReview
    ? [String(row.uncertain_reason || '').trim(), `تشخیص فصل: ${resolved.reason}`]
        .filter(Boolean)
        .filter((v, i, a) => a.indexOf(v) === i)
        .join(' | ')
    : String(row.uncertain_reason || '');

  db.prepare(
    `UPDATE questions
     SET grade = ?, chapter = ?, topic = ?, correct_answer_json = ?,
         needs_review = CASE WHEN ? = 1 THEN 1 ELSE needs_review END,
         uncertain_reason = ?,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    resolved.grade,
    resolved.chapter,
    resolved.topic || String(row.topic || ''),
    JSON.stringify(ca),
    resolved.needsReview ? 1 : 0,
    updatedReason,
    qId
  );

  db.prepare(
    `INSERT INTO question_revisions (question_id, actor_profile_id, action, summary, snapshot_json)
     VALUES (?, ?, 'chapter_redetected', ?, ?)`
  ).run(
    qId,
    req.user!.profileId,
    `تشخیص مجدد فصل: پایه ${resolved.grade} - ${resolved.chapter} (${resolved.confidence}٪)`,
    JSON.stringify(resolved)
  );

  res.json({ result: resolved });
});

export default router;
