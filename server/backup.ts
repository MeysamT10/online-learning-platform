import AdmZip from 'adm-zip';
import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DATA_DIR, db, initializeDatabase, UPLOAD_DIR } from './db.ts';

// Intentionally excludes `user_sessions`: active sessions are never exported
// and all prior sessions are revoked during restore.
export const BACKUP_TABLE_COLUMNS: Record<string, string[]> = {
  app_settings: ['id', 'site_name', 'tagline', 'logo_data_url', 'academic_year', 'updated_at'],
  profiles: [
    'id',
    'username',
    'password_hash',
    'full_name',
    'role',
    'is_active',
    'must_change_password',
    'created_at',
    'updated_at',
  ],
  classes: ['id', 'name', 'grade', 'academic_year', 'is_archived', 'created_at'],
  students: ['id', 'profile_id', 'class_id', 'student_code', 'created_at'],
  curriculum_chapters: [
    'id',
    'grade',
    'lesson',
    'chapter_order',
    'title',
    'topics_json',
    'is_archived',
    'created_at',
  ],
  source_documents: [
    'id',
    'title',
    'original_name',
    'stored_path',
    'sha256_hash',
    'size_bytes',
    'page_count',
    'grade',
    'lesson',
    'chapter',
    'topic',
    'doc_kind',
    'is_archived',
    'uploaded_by_profile_id',
    'created_at',
    'updated_at',
  ],
  questions: [
    'id',
    'grade',
    'chapter',
    'lesson',
    'topic',
    'type',
    'difficulty',
    'prompt_html',
    'image_url',
    'diagram_json',
    'correct_answer_json',
    'grading_rubric',
    'solution_explanation',
    'default_points',
    'parametric_json',
    'is_archived',
    'approval_status',
    'source_type',
    'source_document_id',
    'source_page_number',
    'source_page_image_url',
    'needs_review',
    'uncertain_reason',
    'content_hash',
    'normalized_text',
    'math_signature',
    'duplicate_of_id',
    'duplicate_similarity',
    'review_note',
    'created_at',
    'updated_at',
  ],
  question_options: ['id', 'question_id', 'option_order', 'label', 'is_correct'],
  exams: [
    'id',
    'title',
    'grade',
    'class_id',
    'lesson',
    'chapters_json',
    'topics_json',
    'start_at',
    'end_at',
    'is_timed',
    'duration_minutes',
    'total_points',
    'access_code',
    'max_attempts',
    'status',
    'shuffle_questions',
    'shuffle_options',
    'enable_variants',
    'variant_count',
    'is_makeup',
    'parent_exam_id',
    'created_at',
    'updated_at',
  ],
  exam_questions: ['id', 'exam_id', 'question_id', 'question_order', 'points'],
  exam_versions: [
    'id',
    'exam_id',
    'version_code',
    'question_order_json',
    'variant_payload_json',
    'is_approved',
    'created_at',
  ],
  exam_sessions: [
    'id',
    'exam_id',
    'student_id',
    'version_id',
    'attempt_number',
    'started_at',
    'server_deadline_at',
    'extra_minutes',
    'submitted_at',
    'submission_idempotency_key',
    'status',
    'leave_count',
    'last_heartbeat_at',
  ],
  answers: [
    'id',
    'session_id',
    'exam_question_id',
    'client_mutation_id',
    'client_version',
    'answer_text',
    'answer_json',
    'updated_at',
  ],
  answer_files: [
    'id',
    'answer_id',
    'session_id',
    'file_name',
    'stored_path',
    'mime_type',
    'size_bytes',
    'client_file_id',
    'created_at',
  ],
  grading_results: [
    'id',
    'session_id',
    'exam_question_id',
    'max_points',
    'awarded_points',
    'is_auto_graded',
    'ai_suggested_points',
    'ai_feedback',
    'teacher_comment',
    'is_confirmed',
    'graded_at',
  ],
  notifications: [
    'id',
    'recipient_profile_id',
    'class_id',
    'type',
    'title',
    'message',
    'exam_id',
    'is_read',
    'created_at',
  ],
  audit_logs: [
    'id',
    'actor_profile_id',
    'actor_role',
    'event_type',
    'entity_type',
    'entity_id',
    'details_json',
    'ip_address',
    'created_at',
  ],
  backups: [
    'id',
    'created_by_profile_id',
    'backup_name',
    'size_bytes',
    'checksum',
    'notes',
    'created_at',
  ],
  pdf_import_jobs: [
    'id',
    'source_document_id',
    'status',
    'total_pages',
    'processed_pages',
    'failed_pages',
    'extracted_count',
    'duplicate_count',
    'progress_percent',
    'last_error',
    'created_by_profile_id',
    'started_at',
    'finished_at',
    'updated_at',
  ],
  pdf_import_job_pages: [
    'id',
    'job_id',
    'source_document_id',
    'page_number',
    'status',
    'has_digital_text',
    'used_ocr',
    'page_image_path',
    'extracted_count',
    'attempt_count',
    'error_message',
    'updated_at',
  ],
  question_revisions: [
    'id',
    'question_id',
    'actor_profile_id',
    'action',
    'summary',
    'snapshot_json',
    'created_at',
  ],
  exam_blueprints: [
    'id',
    'title',
    'grade',
    'lesson',
    'exam_kind',
    'total_points',
    'duration_minutes',
    'config_json',
    'selected_questions_json',
    'is_template',
    'header_school_name',
    'header_teacher_name',
    'header_instructions',
    'created_by_profile_id',
    'created_at',
    'updated_at',
  ],
};

const AUTOINCREMENT_TABLES = new Set(
  Object.keys(BACKUP_TABLE_COLUMNS).filter((t) => t !== 'app_settings')
);

export function collectUploadFiles(baseDir: string): Array<{ relPosix: string; absPath: string }> {
  const results: Array<{ relPosix: string; absPath: string }> = [];
  if (!fs.existsSync(baseDir)) return results;

  const walk = (dir: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const relPosix = path.relative(baseDir, fullPath).split(path.sep).join('/');
        results.push({ relPosix, absPath: fullPath });
      }
    }
  };
  walk(baseDir);
  return results;
}

export function isSafeRelativeUploadPath(relPath: string): boolean {
  if (!relPath || relPath.startsWith('/') || relPath.startsWith('\\') || relPath.includes('\0')) {
    return false;
  }
  const normalized = path.posix.normalize(relPath.replace(/\\/g, '/'));
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../') || path.posix.isAbsolute(normalized)) {
    return false;
  }
  return true;
}

export function createBackupZipArchive(): {
  zipBuffer: Buffer;
  checksum: string;
  fileCount: number;
  name: string;
} {
  const orderedTables = Object.keys(BACKUP_TABLE_COLUMNS);

  try {
    db.pragma('wal_checkpoint(PASSIVE)');
  } catch {
    // Non-fatal if passive checkpoint skips busy frames
  }

  const payload: Record<string, unknown[]> = {};
  let sqliteSequence: Array<{ name: string; seq: number }> = [];

  const snapshotTx = db.transaction(() => {
    for (const table of orderedTables) {
      payload[table] = db.prepare(`SELECT * FROM ${table}`).all();
    }
    const hasSeq = db
      .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'`)
      .get();
    if (hasSeq) {
      sqliteSequence = db
        .prepare(`SELECT name, seq FROM sqlite_sequence WHERE name != 'user_sessions'`)
        .all() as Array<{ name: string; seq: number }>;
    }
  });
  snapshotTx();

  const dbEnvelope = {
    version: 3,
    exportedAt: new Date().toISOString(),
    data: payload,
    sqliteSequence,
  };
  const databaseJson = JSON.stringify(dbEnvelope, null, 2);
  const dbChecksum = crypto.createHash('sha256').update(databaseJson, 'utf8').digest('hex');

  const zip = new AdmZip();
  zip.addFile('database.json', Buffer.from(databaseJson, 'utf8'));

  const uploadFiles = collectUploadFiles(UPLOAD_DIR);
  const filesManifest: Record<string, { sizeBytes: number; sha256: string }> = {};
  for (const file of uploadFiles) {
    const fileBuf = fs.readFileSync(file.absPath);
    const sha256 = crypto.createHash('sha256').update(fileBuf).digest('hex');
    filesManifest[file.relPosix] = { sizeBytes: fileBuf.length, sha256 };
    zip.addFile(`uploads/${file.relPosix}`, fileBuf);
  }

  const manifest = {
    format: 'azmoonyar-backup-zip',
    version: 3,
    exportedAt: dbEnvelope.exportedAt,
    dbChecksum,
    includesUploads: true,
    fileCount: uploadFiles.length,
    filesManifest,
  };
  zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'));

  const zipBuffer = zip.toBuffer();
  const checksum = crypto.createHash('sha256').update(zipBuffer).digest('hex');
  const name = `azmoonyar-backup-${new Date().toISOString().slice(0, 10)}.zip`;

  return {
    zipBuffer,
    checksum,
    fileCount: uploadFiles.length,
    name,
  };
}

interface PreparedTableData {
  table: string;
  cols: string[];
  rows: unknown[][];
}

function syncSqliteSequence(
  targetDb: Database.Database,
  tableNames: string[],
  exportedSeqList: Array<{ name: string; seq: number }>
): void {
  const hasSeqTable = targetDb
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'`)
    .get();
  if (!hasSeqTable) return;

  const exportedMap = new Map<string, number>();
  for (const item of exportedSeqList) {
    if (item && typeof item.name === 'string' && Number.isFinite(Number(item.seq))) {
      exportedMap.set(item.name, Math.max(0, Math.floor(Number(item.seq))));
    }
  }

  for (const table of tableNames) {
    if (!AUTOINCREMENT_TABLES.has(table) && table !== 'user_sessions') continue;
    const maxRow = targetDb.prepare(`SELECT COALESCE(MAX(id), 0) AS maxId FROM ${table}`).get() as {
      maxId: number;
    };
    const desiredSeq = Math.max(maxRow.maxId || 0, exportedMap.get(table) || 0);
    if (desiredSeq > 0) {
      const upd = targetDb
        .prepare(`UPDATE sqlite_sequence SET seq = ? WHERE name = ?`)
        .run(desiredSeq, table);
      if (upd.changes === 0) {
        targetDb.prepare(`INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)`).run(table, desiredSeq);
      }
    } else {
      targetDb.prepare(`DELETE FROM sqlite_sequence WHERE name = ?`).run(table);
    }
  }
}

function applyRestoredDataToDb(
  targetDb: Database.Database,
  orderedTables: string[],
  preparedTables: PreparedTableData[],
  sqliteSequence: Array<{ name: string; seq: number }>,
  currentUsername: string
): number | null {
  targetDb.prepare(`DELETE FROM user_sessions`).run();
  for (const t of [...orderedTables].reverse()) {
    targetDb.prepare(`DELETE FROM ${t}`).run();
  }

  for (const item of preparedTables) {
    const placeholders = item.cols.map(() => '?').join(', ');
    const stmt = targetDb.prepare(
      `INSERT INTO ${item.table} (${item.cols.join(', ')}) VALUES (${placeholders})`
    );
    for (const tuple of item.rows) {
      stmt.run(...tuple);
    }
  }

  const fkViolations = targetDb.pragma('foreign_key_check') as unknown[];
  if (fkViolations.length > 0) {
    throw new Error('ناسازگاری کلیدهای خارجی در داده‌های پشتیبان');
  }

  const teacherCountRow = targetDb
    .prepare(`SELECT COUNT(*) AS cnt FROM profiles WHERE role = 'teacher'`)
    .get() as { cnt: number };
  if (teacherCountRow.cnt !== 1) {
    throw new Error('فایل پشتیبان باید دقیقاً یک حساب کاربری معلم معتبر داشته باشد.');
  }

  syncSqliteSequence(targetDb, [...orderedTables, 'user_sessions'], sqliteSequence);

  const teacherRow =
    (targetDb
      .prepare(`SELECT id FROM profiles WHERE role = 'teacher' AND username = ? LIMIT 1`)
      .get(currentUsername) as { id: number } | undefined) ||
    (targetDb.prepare(`SELECT id FROM profiles WHERE role = 'teacher' ORDER BY id ASC LIMIT 1`).get() as
      | { id: number }
      | undefined);

  return teacherRow ? teacherRow.id : null;
}

function restoreLiveDbFromSnapshot(snapshotPath: string): void {
  const snapDb = new Database(snapshotPath, { readonly: true });
  try {
    const allTables = [...Object.keys(BACKUP_TABLE_COLUMNS), 'user_sessions'];
    const snapRows: Record<string, Array<Record<string, unknown>>> = {};
    for (const table of allTables) {
      snapRows[table] = snapDb.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>;
    }
    let snapSeq: Array<{ name: string; seq: number }> = [];
    const hasSeq = snapDb
      .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'`)
      .get();
    if (hasSeq) {
      snapSeq = snapDb.prepare(`SELECT name, seq FROM sqlite_sequence`).all() as Array<{
        name: string;
        seq: number;
      }>;
    }

    db.pragma('foreign_keys = OFF');
    try {
      const rollbackTx = db.transaction(() => {
        for (const t of [...allTables].reverse()) {
          db.prepare(`DELETE FROM ${t}`).run();
        }
        for (const table of allTables) {
          const rows = snapRows[table];
          if (!rows || rows.length === 0) continue;
          const cols = Object.keys(rows[0]);
          const placeholders = cols.map(() => '?').join(', ');
          const stmt = db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`);
          for (const row of rows) {
            stmt.run(...cols.map((c) => (row[c] === undefined ? null : row[c])));
          }
        }
        syncSqliteSequence(db, allTables, snapSeq);
      });
      rollbackTx.immediate();
    } finally {
      db.pragma('foreign_keys = ON');
    }
  } finally {
    snapDb.close();
  }
}

function removeSqliteFiles(dbFilePath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    const p = `${dbFilePath}${suffix}`;
    if (fs.existsSync(p)) {
      try {
        fs.rmSync(p, { force: true });
      } catch {
        // Best-effort temp cleanup
      }
    }
  }
}

export class RestoreValidationError extends Error {}

export async function executeBackupRestore(params: {
  archiveFilePath: string;
  originalName: string;
  mimeType: string;
  currentUsername: string;
  hooks?: {
    onAfterDbCommit?: () => void;
  };
}): Promise<{
  includesUploads: boolean;
  restoredFileCount: number;
  restoredTeacherId: number | null;
}> {
  const orderedTables = Object.keys(BACKUP_TABLE_COLUMNS);
  const reqId = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const stagingUploadsDir = path.join(path.dirname(UPLOAD_DIR), `.uploads_staging_${reqId}`);
  const oldUploadsDir = path.join(path.dirname(UPLOAD_DIR), `.uploads_prev_${reqId}`);
  const stagingDbPath = path.join(DATA_DIR, `.restore_staging_${reqId}.db`);
  const prevDbSnapshotPath = path.join(DATA_DIR, `.restore_prev_${reqId}.db`);

  let uploadsSwapped = false;
  let dbSwapped = false;

  try {
    let databaseText = '';
    let includesUploads = false;
    let restoredFileCount = 0;

    // Detect ZIP signature from first 4 bytes without reading entire file into RAM
    const fd = fs.openSync(params.archiveFilePath, 'r');
    const magic = Buffer.alloc(4);
    try {
      fs.readSync(fd, magic, 0, 4, 0);
    } finally {
      fs.closeSync(fd);
    }
    const isZip =
      params.originalName.toLowerCase().endsWith('.zip') ||
      params.mimeType.includes('zip') ||
      (magic[0] === 0x50 && magic[1] === 0x4b);

    if (isZip) {
      const zip = new AdmZip(params.archiveFilePath);
      const dbEntry = zip.getEntry('database.json');
      if (!dbEntry || dbEntry.isDirectory) {
        throw new RestoreValidationError('فایل database.json در بسته پشتیبان ZIP یافت نشد.');
      }
      databaseText = dbEntry.getData().toString('utf8');

      let filesManifest: Record<string, { sizeBytes: number; sha256: string }> | null = null;
      const manifestEntry = zip.getEntry('manifest.json');
      if (manifestEntry && !manifestEntry.isDirectory) {
        const manifest = JSON.parse(manifestEntry.getData().toString('utf8')) as {
          dbChecksum?: string;
          includesUploads?: boolean;
          filesManifest?: Record<string, { sizeBytes: number; sha256: string }>;
        };
        if (manifest.dbChecksum) {
          const actualDbChecksum = crypto.createHash('sha256').update(databaseText, 'utf8').digest('hex');
          if (actualDbChecksum !== manifest.dbChecksum) {
            throw new RestoreValidationError('یکپارچگی فایل database.json تایید نشد (عدم تطابق checksum).');
          }
        }
        includesUploads = Boolean(manifest.includesUploads);
        if (manifest.filesManifest && typeof manifest.filesManifest === 'object') {
          filesManifest = manifest.filesManifest;
        }
      }

      if (includesUploads) {
        fs.mkdirSync(stagingUploadsDir, { recursive: true });
      }

      for (const entry of zip.getEntries()) {
        if (entry.isDirectory) continue;
        if (entry.entryName === 'database.json' || entry.entryName === 'manifest.json') continue;
        if (!entry.entryName.startsWith('uploads/')) {
          throw new RestoreValidationError(`فایل غیرمجاز در بسته پشتیبان: ${entry.entryName}`);
        }

        includesUploads = true;
        fs.mkdirSync(stagingUploadsDir, { recursive: true });

        const unixMode = (entry.header.attr >>> 16) & 0o170000;
        if (unixMode === 0o120000) {
          throw new RestoreValidationError('بسته پشتیبان شامل لینک نمادین غیرمجاز است.');
        }

        const relPosix = entry.entryName.slice('uploads/'.length);
        if (!isSafeRelativeUploadPath(relPosix)) {
          throw new RestoreValidationError(`مسیر فایل غیرمجاز در پشتیبان: ${entry.entryName}`);
        }

        const targetPath = path.resolve(stagingUploadsDir, relPosix);
        if (!targetPath.startsWith(stagingUploadsDir + path.sep)) {
          throw new RestoreValidationError('مسیر فایل از پوشه مجاز خارج است.');
        }

        const fileData = entry.getData();
        if (filesManifest && filesManifest[relPosix]) {
          const actualHash = crypto.createHash('sha256').update(fileData).digest('hex');
          if (actualHash !== filesManifest[relPosix].sha256) {
            throw new RestoreValidationError(`خرابی یا دست‌کاری فایل تصویری در پشتیبان: ${relPosix}`);
          }
        }

        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        fs.writeFileSync(targetPath, fileData);
        restoredFileCount++;
      }
    } else {
      databaseText = fs.readFileSync(params.archiveFilePath, 'utf8');
    }

    const parsed = JSON.parse(databaseText) as {
      version?: number;
      data?: Record<string, Array<Record<string, unknown>>>;
      sqliteSequence?: Array<{ name: string; seq: number }>;
    };
    if (!parsed.version || !parsed.data || !Array.isArray(parsed.data.profiles)) {
      throw new RestoreValidationError('ساختار فایل پشتیبان معتبر نیست.');
    }

    const teacherRowsInBackup = parsed.data.profiles.filter(
      (p) => p && typeof p === 'object' && p.role === 'teacher'
    );
    if (teacherRowsInBackup.length !== 1) {
      throw new RestoreValidationError('فایل پشتیبان باید دقیقاً یک حساب کاربری معلم معتبر داشته باشد.');
    }

    // Validate answer_files.stored_path against staging uploads
    const answerFileRows = parsed.data.answer_files || [];
    for (const af of answerFileRows) {
      const sp = String(af.stored_path || '').replace(/\\/g, '/');
      if (!isSafeRelativeUploadPath(sp)) {
        throw new RestoreValidationError('مسیر فایل پاسخ در پشتیبان نامعتبر است.');
      }
      if (includesUploads || isZip) {
        const expectedFile = path.resolve(stagingUploadsDir, sp);
        if (!expectedFile.startsWith(stagingUploadsDir + path.sep) || !fs.existsSync(expectedFile)) {
          throw new RestoreValidationError(`فایل تصویری پاسخ ارجاع‌شده در پشتیبان موجود نیست: ${sp}`);
        }
      }
    }

    // Validate questions.image_url against staging uploads
    const questionRows = parsed.data.questions || [];
    for (const q of questionRows) {
      const rawUrl = String(q.image_url || '').trim();
      if (!rawUrl) continue;
      if (rawUrl.startsWith('/api/question-images/')) {
        const filePart = rawUrl.slice('/api/question-images/'.length).split('?')[0];
        if (!filePart || filePart.includes('/') || filePart.includes('\\') || filePart === '.' || filePart === '..') {
          throw new RestoreValidationError('مسیر تصویر سؤال در پشتیبان نامعتبر است.');
        }
        const relQPath = path.posix.join('questions', filePart);
        if (!isSafeRelativeUploadPath(relQPath)) {
          throw new RestoreValidationError('مسیر تصویر سؤال در پشتیبان نامعتبر است.');
        }
        if (includesUploads || isZip) {
          const expectedQFile = path.resolve(stagingUploadsDir, relQPath);
          if (!expectedQFile.startsWith(stagingUploadsDir + path.sep) || !fs.existsSync(expectedQFile)) {
            throw new RestoreValidationError(`فایل تصویر سؤال ارجاع‌شده در پشتیبان موجود نیست: ${relQPath}`);
          }
        }
      }
    }

    // Validate source_documents.stored_path against staging uploads
    const sourceDocRows = parsed.data.source_documents || [];
    for (const doc of sourceDocRows) {
      const sp = String(doc.stored_path || '').replace(/\\/g, '/');
      if (!isSafeRelativeUploadPath(sp)) {
        throw new RestoreValidationError('مسیر فایل PDF منبع در پشتیبان نامعتبر است.');
      }
      if (includesUploads || isZip) {
        const expectedDoc = path.resolve(stagingUploadsDir, sp);
        if (!expectedDoc.startsWith(stagingUploadsDir + path.sep) || !fs.existsSync(expectedDoc)) {
          throw new RestoreValidationError(`فایل PDF منبع ارجاع‌شده در پشتیبان موجود نیست: ${sp}`);
        }
      }
    }

    // Validate pdf_import_job_pages.page_image_path (optional, validate if present)
    const jobPageRows = parsed.data.pdf_import_job_pages || [];
    for (const jp of jobPageRows) {
      const pp = String(jp.page_image_path || '').trim().replace(/\\/g, '/');
      if (!pp) continue;
      if (!isSafeRelativeUploadPath(pp)) {
        throw new RestoreValidationError('مسیر تصویر صفحه PDF در پشتیبان نامعتبر است.');
      }
      if (includesUploads || isZip) {
        const expectedPageImg = path.resolve(stagingUploadsDir, pp);
        if (!expectedPageImg.startsWith(stagingUploadsDir + path.sep) || !fs.existsSync(expectedPageImg)) {
          throw new RestoreValidationError(`تصویر صفحه PDF ارجاع‌شده در پشتیبان موجود نیست: ${pp}`);
        }
      }
    }

    const preparedTables: PreparedTableData[] = [];
    for (const table of orderedTables) {
      const allowedCols = BACKUP_TABLE_COLUMNS[table];
      const allowedSet = new Set(allowedCols);
      const rawRows = parsed.data[table] || [];
      if (!Array.isArray(rawRows)) {
        throw new RestoreValidationError(`ساختار جدول ${table} در پشتیبان نامعتبر است.`);
      }
      if (rawRows.length === 0) continue;

      const cols = allowedCols.filter((c) =>
        rawRows.some((r) => r && typeof r === 'object' && Object.prototype.hasOwnProperty.call(r, c))
      );
      for (const r of rawRows) {
        if (!r || typeof r !== 'object' || Array.isArray(r)) {
          throw new RestoreValidationError(`ردیف نامعتبر در جدول ${table}`);
        }
        for (const key of Object.keys(r)) {
          if (!allowedSet.has(key)) {
            throw new RestoreValidationError(`ستون غیرمجاز «${key}» در جدول ${table}`);
          }
        }
      }
      if (cols.length === 0) continue;

      const tuples = rawRows.map((r) => cols.map((c) => (r[c] === undefined ? null : r[c])));
      preparedTables.push({ table, cols, rows: tuples });
    }

    const sqliteSequence = Array.isArray(parsed.sqliteSequence) ? parsed.sqliteSequence : [];

    // Stage 1: Dry-run restore into isolated staging SQLite file BEFORE touching live DB or UPLOAD_DIR
    const stagingDb = new Database(stagingDbPath);
    try {
      stagingDb.pragma('journal_mode = DELETE');
      initializeDatabase(stagingDb);
      stagingDb.pragma('foreign_keys = OFF');
      const stageTx = stagingDb.transaction(() =>
        applyRestoredDataToDb(stagingDb, orderedTables, preparedTables, sqliteSequence, params.currentUsername)
      );
      stageTx.immediate();
      stagingDb.pragma('foreign_keys = ON');
    } finally {
      stagingDb.close();
      removeSqliteFiles(stagingDbPath);
    }

    // Stage 2: Snapshot live DB cleanly for deterministic rollback
    await db.backup(prevDbSnapshotPath);

    // Stage 3: Swap UPLOAD_DIR atomically (pre-commit; live DB still untouched if this fails)
    if (includesUploads) {
      fs.mkdirSync(stagingUploadsDir, { recursive: true });
      const hadExistingUploads = fs.existsSync(UPLOAD_DIR);
      if (hadExistingUploads) {
        fs.renameSync(UPLOAD_DIR, oldUploadsDir);
      }
      try {
        fs.renameSync(stagingUploadsDir, UPLOAD_DIR);
        uploadsSwapped = true;
      } catch (swapErr) {
        if (!fs.existsSync(UPLOAD_DIR) && fs.existsSync(oldUploadsDir)) {
          fs.renameSync(oldUploadsDir, UPLOAD_DIR);
        }
        throw swapErr;
      }
    }

    // Stage 4: Apply validated data to live DB inside exclusive immediate transaction
    let restoredTeacherId: number | null = null;
    db.pragma('foreign_keys = OFF');
    try {
      const liveTx = db.transaction(() =>
        applyRestoredDataToDb(db, orderedTables, preparedTables, sqliteSequence, params.currentUsername)
      );
      restoredTeacherId = liveTx.immediate();
      dbSwapped = true;
    } finally {
      db.pragma('foreign_keys = ON');
    }

    if (params.hooks?.onAfterDbCommit) {
      params.hooks.onAfterDbCommit();
    }

    // Cleanup previous backups only after full success
    if (fs.existsSync(oldUploadsDir)) {
      fs.rmSync(oldUploadsDir, { recursive: true, force: true });
    }
    removeSqliteFiles(prevDbSnapshotPath);

    return {
      includesUploads,
      restoredFileCount,
      restoredTeacherId,
    };
  } catch (err) {
    // Full coordinated rollback of live DB + UPLOAD_DIR on any failure after swaps started
    if (dbSwapped && fs.existsSync(prevDbSnapshotPath)) {
      try {
        restoreLiveDbFromSnapshot(prevDbSnapshotPath);
      } catch (rbErr) {
        console.error('Critical rollback DB failure:', rbErr);
      }
    }
    if (uploadsSwapped) {
      try {
        if (fs.existsSync(UPLOAD_DIR)) {
          fs.rmSync(UPLOAD_DIR, { recursive: true, force: true });
        }
        if (fs.existsSync(oldUploadsDir)) {
          fs.renameSync(oldUploadsDir, UPLOAD_DIR);
        } else {
          fs.mkdirSync(UPLOAD_DIR, { recursive: true });
        }
      } catch (fsRbErr) {
        console.error('Critical rollback uploads failure:', fsRbErr);
      }
    }
    throw err;
  } finally {
    if (fs.existsSync(params.archiveFilePath)) {
      fs.rmSync(params.archiveFilePath, { force: true });
    }
    if (fs.existsSync(stagingUploadsDir)) {
      fs.rmSync(stagingUploadsDir, { recursive: true, force: true });
    }
    if (fs.existsSync(oldUploadsDir)) {
      fs.rmSync(oldUploadsDir, { recursive: true, force: true });
    }
    removeSqliteFiles(stagingDbPath);
    removeSqliteFiles(prevDbSnapshotPath);
  }
}
