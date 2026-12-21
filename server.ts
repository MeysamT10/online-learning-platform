import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { authenticateRequest } from './server/auth.ts';
import { startAutoBackupScheduler, stopAutoBackupScheduler } from './server/autoBackup.ts';
import { checkpointAndCloseDatabase, db, initializeDatabase, UPLOAD_DIR } from './server/db.ts';
import authRoutes from './server/routes/auth.ts';
import examBuilderRoutes from './server/routes/examBuilder.ts';
import questionBankRoutes from './server/routes/questionBank.ts';
import studentRoutes from './server/routes/student.ts';
import teacherRoutes from './server/routes/teacher.ts';
import { detectImageTypeFromFile } from './server/uploadSecurity.ts';

initializeDatabase();

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.set('trust proxy', 1);
app.use(express.json({ limit: '10mb' }));

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, timezone: 'Asia/Tehran' });
});

app.use('/api/auth', authRoutes);
app.use('/api/teacher/bank', questionBankRoutes);
app.use('/api/teacher/exam-builder', examBuilderRoutes);
app.use('/api/teacher', teacherRoutes);
app.use('/api/student', studentRoutes);

const IMAGE_MIME_MAP: Record<'jpeg' | 'png' | 'webp', string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

// Authenticated file serving for student handwritten answer images
app.get('/api/files/:fileId', authenticateRequest, (req, res) => {
  const fileId = Number(req.params.fileId);
  if (!Number.isInteger(fileId) || fileId <= 0) {
    res.status(400).json({ error: 'شناسه فایل نامعتبر است.' });
    return;
  }

  const row = db
    .prepare(
      `SELECT af.stored_path, af.mime_type, af.file_name, es.student_id
       FROM answer_files af
       JOIN exam_sessions es ON es.id = af.session_id
       WHERE af.id = ?`
    )
    .get(fileId) as
    | { stored_path: string; mime_type: string; file_name: string; student_id: number }
    | undefined;

  if (!row) {
    res.status(404).json({ error: 'فایل یافت نشد.' });
    return;
  }

  if (req.user!.role !== 'teacher' && req.user!.studentId !== row.student_id) {
    res.status(403).json({ error: 'شما اجازه دسترسی به این فایل را ندارید.' });
    return;
  }

  const absPath = path.resolve(UPLOAD_DIR, row.stored_path);
  if (!absPath.startsWith(UPLOAD_DIR + path.sep) || !fs.existsSync(absPath)) {
    res.status(404).json({ error: 'فایل روی سرور موجود نیست.' });
    return;
  }

  const detected = detectImageTypeFromFile(absPath);
  if (!detected) {
    res.status(415).json({ error: 'فرمت واقعی فایل تصویری معتبر نیست.' });
    return;
  }

  res.setHeader('Content-Type', IMAGE_MIME_MAP[detected]);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'");
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.sendFile(absPath);
});

// Authenticated + authorized file serving for question images
app.get('/api/question-images/:filename', authenticateRequest, (req, res) => {
  const rawParam = String(req.params.filename || '');
  const safeName = path.basename(rawParam);
  if (
    !safeName ||
    safeName !== rawParam ||
    safeName.includes('..') ||
    safeName.toLowerCase().endsWith('.svg') ||
    !/^[a-zA-Z0-9._-]+$/.test(safeName)
  ) {
    res.status(400).json({ error: 'نام فایل تصویر نامعتبر است.' });
    return;
  }

  const ext = path.extname(safeName).toLowerCase();
  if (!['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
    res.status(403).json({ error: 'این نوع تصویر قابل سرو نیست.' });
    return;
  }

  const qDir = path.resolve(UPLOAD_DIR, 'questions');
  const absPath = path.resolve(qDir, safeName);
  if (!absPath.startsWith(qDir + path.sep) || !fs.existsSync(absPath)) {
    res.status(404).json({ error: 'تصویر یافت نشد.' });
    return;
  }

  const detected = detectImageTypeFromFile(absPath);
  if (!detected) {
    res.status(415).json({ error: 'محتوای فایل تصویر معتبر نیست.' });
    return;
  }

  if (req.user!.role !== 'teacher') {
    const studentId = req.user!.studentId;
    const classId = req.user!.classId;
    if (!studentId || !classId) {
      res.status(403).json({ error: 'شما اجازه دسترسی به این تصویر را ندارید.' });
      return;
    }

    const targetUrl = `/api/question-images/${safeName}`;
    const candidateSessions = db
      .prepare(
        `SELECT es.id, es.exam_id, ev.variant_payload_json
         FROM exam_sessions es
         JOIN exams e ON e.id = es.exam_id
         LEFT JOIN exam_versions ev ON ev.id = es.version_id
         WHERE es.student_id = ?
           AND e.class_id = ?
           AND e.status NOT IN ('draft', 'archived')
           AND (es.status IN ('in_progress', 'reopened') OR (es.status = 'submitted' AND e.status = 'published'))`
      )
      .all(studentId, classId) as Array<{
      id: number;
      exam_id: number;
      variant_payload_json: string | null;
    }>;

    let authorized = false;
    for (const s of candidateSessions) {
      if (s.variant_payload_json) {
        try {
          const payload = JSON.parse(s.variant_payload_json) as Array<{
            imageUrl?: string;
            images?: Array<{ url?: string }>;
          }>;
          if (
            Array.isArray(payload) &&
            payload.some(
              (item) =>
                item?.imageUrl === targetUrl ||
                (Array.isArray(item?.images) && item.images.some((m) => m?.url === targetUrl))
            )
          ) {
            authorized = true;
            break;
          }
        } catch {
          // Ignore malformed JSON and fallback to exam_questions lookup
        }
      }
      const eqMatch = db
        .prepare(
          `SELECT 1 FROM exam_questions eq
           JOIN questions q ON q.id = eq.question_id
           WHERE eq.exam_id = ?
             AND (q.image_url = ? OR q.correct_answer_json LIKE ?)
           LIMIT 1`
        )
        .get(s.exam_id, targetUrl, `%${targetUrl}%`);
      if (eqMatch) {
        authorized = true;
        break;
      }
    }

    if (!authorized) {
      res.status(403).json({ error: 'دسترسی به تصویر این سؤال برای شما مجاز نیست.' });
      return;
    }
  }

  res.setHeader('Content-Type', IMAGE_MIME_MAP[detected]);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'");
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.sendFile(absPath);
});

app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const errObj = err as { type?: string; status?: number; statusCode?: number };
  if (errObj?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
    res.status(400).json({ error: 'فرمت درخواست ارسالی (JSON) نامعتبر است.' });
    return;
  }
  const status = Number(errObj?.status || errObj?.statusCode || 500);
  if (req.path.startsWith('/api/')) {
    res.status(status >= 400 && status < 600 ? status : 500).json({
      error: status === 413 ? 'حجم درخواست ارسالی بیش از حد مجاز است.' : 'خطای داخلی سرور رخ داد.',
    });
    return;
  }
  res.status(status >= 400 && status < 600 ? status : 500).send('Server Error');
});

async function startServer() {
  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Azmoonyar Math Exam Server listening on http://0.0.0.0:${PORT}`);
    startAutoBackupScheduler();
  });

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    stopAutoBackupScheduler();
    httpServer.close(() => {
      checkpointAndCloseDatabase();
      process.exit(0);
    });
    setTimeout(() => {
      checkpointAndCloseDatabase();
      process.exit(0);
    }, 3000).unref();
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

startServer();
