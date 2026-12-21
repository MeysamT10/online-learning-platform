import AdmZip from 'adm-zip';
import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { DATA_DIR, db, initializeDatabase, UPLOAD_DIR } from './db.ts';

// Intentionally excludes `user_sessions` (active sessions are never exported
// and all prior sessions are revoked during restore) and `schema_migrations`
// (maintained automatically by initializeDatabase).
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
    'status',
    'class_id',
    'version_number',
    'parent_blueprint_id',
    'last_prompt_text',
    'linked_exam_id',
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
  exam_blueprint_revisions: [
    'id',
    'blueprint_id',
    'version_number',
    'title',
    'summary',
    'snapshot_json',
    'actor_profile_id',
    'created_at',
  ],
};

const AUTOINCREMENT_TABLES = new Set(
  Object.keys(BACKUP_TABLE_COLUMNS).filter((t) => t !== 'app_settings')
);

const ALLOWED_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

// ======================================================
// CRC32 + Streaming Zero-Dependency ZIP Writer (Low RAM)
// ======================================================
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function updateCrc32(crc: number, buf: Buffer): number {
  let c = crc >>> 0;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return c >>> 0;
}

function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((Math.floor(date.getSeconds() / 2)) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

interface ZipCentralEntry {
  nameBuf: Buffer;
  method: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  dosTime: number;
  dosDate: number;
}

class StreamingZipWriter {
  private out: fs.WriteStream;
  private fileHash = crypto.createHash('sha256');
  private offset = 0;
  private entries: ZipCentralEntry[] = [];
  private now = new Date();

  constructor(private readonly outPath: string) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    this.out = fs.createWriteStream(outPath);
  }

  private async writeRaw(buf: Buffer): Promise<void> {
    this.fileHash.update(buf);
    this.offset += buf.length;
    if (!this.out.write(buf)) {
      await new Promise<void>((resolve, reject) => {
        this.out.once('drain', resolve);
        this.out.once('error', reject);
      });
    }
  }

  async addFileStream(
    entryName: string,
    srcPath: string,
    opts?: { compress?: boolean }
  ): Promise<{ sizeBytes: number; sha256: string }> {
    const stat = fs.statSync(srcPath);
    const shouldCompress = opts?.compress ?? false;
    const method = shouldCompress ? 8 : 0; // DEFLATE for JSON, STORE for already-compressed PDF/PNG/JPG
    const nameBuf = Buffer.from(entryName, 'utf8');
    const { dosTime, dosDate } = toDosDateTime(this.now);
    const localHeaderOffset = this.offset;

    // For STORE mode we compute CRC & SHA-256 while streaming; to avoid data descriptor quirks
    // across older unzip tools, compute CRC/SHA256 in a fast streaming pass for STORE or buffer
    // deflated output for small JSON files.
    if (method === 8) {
      let crc = 0xffffffff;
      const contentHash = crypto.createHash('sha256');
      let uncompressedSize = 0;
      const compressedChunks: Buffer[] = [];
      const deflate = zlib.createDeflateRaw({ level: 6 });

      const readStream = fs.createReadStream(srcPath);
      const collectPromise = new Promise<void>((resolve, reject) => {
        deflate.on('data', (chunk: Buffer) => compressedChunks.push(chunk));
        deflate.on('end', resolve);
        deflate.on('error', reject);
        readStream.on('error', reject);
      });

      readStream.on('data', (chunk: Buffer | string) => {
        const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        uncompressedSize += b.length;
        crc = updateCrc32(crc, b);
        contentHash.update(b);
      });
      readStream.pipe(deflate);
      await collectPromise;

      const compressedBuf = Buffer.concat(compressedChunks);
      const finalCrc = (crc ^ 0xffffffff) >>> 0;

      const lh = Buffer.alloc(30);
      lh.writeUInt32LE(0x04034b50, 0);
      lh.writeUInt16LE(20, 4); // version needed
      lh.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
      lh.writeUInt16LE(method, 8);
      lh.writeUInt16LE(dosTime, 10);
      lh.writeUInt16LE(dosDate, 12);
      lh.writeUInt32LE(finalCrc, 14);
      lh.writeUInt32LE(compressedBuf.length, 18);
      lh.writeUInt32LE(uncompressedSize, 22);
      lh.writeUInt16LE(nameBuf.length, 26);
      lh.writeUInt16LE(0, 28);

      await this.writeRaw(lh);
      await this.writeRaw(nameBuf);
      await this.writeRaw(compressedBuf);

      this.entries.push({
        nameBuf,
        method,
        crc32: finalCrc,
        compressedSize: compressedBuf.length,
        uncompressedSize,
        localHeaderOffset,
        dosTime,
        dosDate,
      });

      return { sizeBytes: uncompressedSize, sha256: contentHash.digest('hex') };
    }

    // STORE mode (zero RAM buffering even for multi-hundred-MB PDFs)
    // Pass 1: compute CRC32 & SHA-256 via streaming read
    let crc = 0xffffffff;
    const contentHash = crypto.createHash('sha256');
    let sizeBytes = 0;
    await new Promise<void>((resolve, reject) => {
      const rs = fs.createReadStream(srcPath);
      rs.on('data', (chunk: Buffer | string) => {
        const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        sizeBytes += b.length;
        crc = updateCrc32(crc, b);
        contentHash.update(b);
      });
      rs.on('end', resolve);
      rs.on('error', reject);
    });
    if (sizeBytes !== stat.size) {
      throw new Error(`فایل حین تهیه بکاپ تغییر کرده است: ${entryName}`);
    }
    const finalCrc = (crc ^ 0xffffffff) >>> 0;

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(0, 8); // STORE
    lh.writeUInt16LE(dosTime, 10);
    lh.writeUInt16LE(dosDate, 12);
    lh.writeUInt32LE(finalCrc, 14);
    lh.writeUInt32LE(sizeBytes, 18);
    lh.writeUInt32LE(sizeBytes, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    await this.writeRaw(lh);
    await this.writeRaw(nameBuf);

    // Pass 2: stream bytes straight to ZIP output file
    await new Promise<void>((resolve, reject) => {
      const rs = fs.createReadStream(srcPath);
      rs.on('data', (chunk: Buffer | string) => {
        const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        this.fileHash.update(b);
        this.offset += b.length;
        if (!this.out.write(b)) {
          rs.pause();
          this.out.once('drain', () => rs.resume());
        }
      });
      rs.on('end', resolve);
      rs.on('error', reject);
    });

    this.entries.push({
      nameBuf,
      method: 0,
      crc32: finalCrc,
      compressedSize: sizeBytes,
      uncompressedSize: sizeBytes,
      localHeaderOffset,
      dosTime,
      dosDate,
    });

    return { sizeBytes, sha256: contentHash.digest('hex') };
  }

  async addBuffer(entryName: string, data: Buffer): Promise<{ sizeBytes: number; sha256: string }> {
    const tmp = `${this.outPath}.entry_${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmp, data);
    try {
      return await this.addFileStream(entryName, tmp, { compress: true });
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  async finalize(): Promise<{ sizeBytes: number; checksum: string }> {
    const cdOffset = this.offset;
    for (const e of this.entries) {
      const cd = Buffer.alloc(46);
      cd.writeUInt32LE(0x02014b50, 0);
      cd.writeUInt16LE(20, 4); // version made by
      cd.writeUInt16LE(20, 6); // version needed
      cd.writeUInt16LE(0x0800, 8); // UTF-8
      cd.writeUInt16LE(e.method, 10);
      cd.writeUInt16LE(e.dosTime, 12);
      cd.writeUInt16LE(e.dosDate, 14);
      cd.writeUInt32LE(e.crc32, 16);
      cd.writeUInt32LE(e.compressedSize, 20);
      cd.writeUInt32LE(e.uncompressedSize, 24);
      cd.writeUInt16LE(e.nameBuf.length, 28);
      cd.writeUInt16LE(0, 30); // extra length
      cd.writeUInt16LE(0, 32); // comment length
      cd.writeUInt16LE(0, 34); // disk number start
      cd.writeUInt16LE(0, 36); // internal attrs
      cd.writeUInt32LE(0, 38); // external attrs
      cd.writeUInt32LE(e.localHeaderOffset, 42);
      await this.writeRaw(cd);
      await this.writeRaw(e.nameBuf);
    }
    const cdSize = this.offset - cdOffset;

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(this.entries.length, 8);
    eocd.writeUInt16LE(this.entries.length, 10);
    eocd.writeUInt32LE(cdSize, 12);
    eocd.writeUInt32LE(cdOffset, 16);
    eocd.writeUInt16LE(0, 20);
    await this.writeRaw(eocd);

    await new Promise<void>((resolve, reject) => {
      this.out.end(() => resolve());
      this.out.on('error', reject);
    });

    return {
      sizeBytes: this.offset,
      checksum: this.fileHash.digest('hex'),
    };
  }

  abort(): void {
    try {
      this.out.destroy();
    } catch {
      // ignore
    }
    fs.rmSync(this.outPath, { force: true });
  }
}

// ======================================================
// Path & Media Security Helpers
// ======================================================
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
  results.sort((a, b) => a.relPosix.localeCompare(b.relPosix));
  return results;
}

export function isSafeRelativeUploadPath(relPath: string): boolean {
  if (!relPath || typeof relPath !== 'string') return false;
  if (relPath.startsWith('/') || relPath.startsWith('\\') || relPath.includes('\0')) {
    return false;
  }
  if (/%2e|%2f|%5c/i.test(relPath) || relPath.includes('..') || /^[a-zA-Z]:/.test(relPath)) {
    return false;
  }
  const normalized = path.posix.normalize(relPath.replace(/\\/g, '/'));
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../') || path.posix.isAbsolute(normalized)) {
    return false;
  }
  return true;
}

export class RestoreValidationError extends Error {}

function validateQuestionImageUrl(
  rawUrl: string,
  label: string,
  stagingUploadsDir: string,
  requireFileExists: boolean
): void {
  const trimmed = rawUrl.trim();
  if (!trimmed) return;

  if (trimmed.includes('\0') || /%2e|%2f|%5c/i.test(trimmed) || trimmed.includes('\\') || trimmed.includes('..')) {
    throw new RestoreValidationError(`مسیر تصویر نامعتبر یا ناامن در ${label}: ${trimmed}`);
  }

  if (!trimmed.startsWith('/api/question-images/')) {
    throw new RestoreValidationError(`آدرس تصویر غیرمجاز خارج از محدوده uploads در ${label}: ${trimmed}`);
  }

  const filePart = trimmed.slice('/api/question-images/'.length).split('?')[0];
  if (
    !filePart ||
    filePart !== path.posix.basename(filePart) ||
    !/^[a-zA-Z0-9._-]+$/.test(filePart)
  ) {
    throw new RestoreValidationError(`نام فایل تصویر نامعتبر در ${label}: ${filePart}`);
  }

  const ext = path.extname(filePart).toLowerCase();
  if (!ALLOWED_IMAGE_EXTS.has(ext)) {
    throw new RestoreValidationError(`پسوند فایل تصویر غیرمجاز در ${label}: ${filePart}`);
  }

  const relQPath = path.posix.join('questions', filePart);
  if (!isSafeRelativeUploadPath(relQPath)) {
    throw new RestoreValidationError(`مسیر نسبی تصویر غیرمجاز در ${label}: ${relQPath}`);
  }

  if (requireFileExists) {
    const qBase = path.resolve(stagingUploadsDir, 'questions');
    const expectedQFile = path.resolve(stagingUploadsDir, relQPath);
    if (!expectedQFile.startsWith(qBase + path.sep) || !fs.existsSync(expectedQFile)) {
      throw new RestoreValidationError(`فایل تصویر ارجاع‌شده در ${label} در بسته پشتیبان موجود نیست: ${relQPath}`);
    }
  }
}

// ======================================================
// Streaming Disk-Backed Backup Export
// ======================================================
export async function createBackupZipToFile(opts?: {
  targetDb?: Database.Database;
  targetDataDir?: string;
  targetUploadDir?: string;
}): Promise<{
  zipFilePath: string;
  sizeBytes: number;
  checksum: string;
  dbChecksum: string;
  fileCount: number;
  tableCounts: Record<string, number>;
  name: string;
}> {
  const activeDb = opts?.targetDb || db;
  const activeDataDir = opts?.targetDataDir || DATA_DIR;
  const activeUploadDir = opts?.targetUploadDir || UPLOAD_DIR;

  const tmpDir = path.join(activeDataDir, '.backup_tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  const reqId = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const dbJsonPath = path.join(tmpDir, `database_${reqId}.json`);
  const zipFilePath = path.join(tmpDir, `backup_${reqId}.zip`);
  const name = `azmoonyar-backup-${new Date().toISOString().slice(0, 10)}.zip`;

  const orderedTables = Object.keys(BACKUP_TABLE_COLUMNS);

  try {
    try {
      activeDb.pragma('wal_checkpoint(PASSIVE)');
    } catch {
      // Non-fatal if passive checkpoint skips busy frames
    }

    // Stream database.json directly to disk inside a consistent read transaction
    // so RAM never holds the entire database JSON string.
    const tableCounts: Record<string, number> = {};
    let sqliteSequence: Array<{ name: string; seq: number }> = [];
    const exportedAt = new Date().toISOString();

    const dbOut = fs.openSync(dbJsonPath, 'w');
    try {
      const snapshotTx = activeDb.transaction(() => {
        fs.writeSync(
          dbOut,
          `{"version":3,"exportedAt":${JSON.stringify(exportedAt)},"data":{`,
          undefined,
          'utf8'
        );

        orderedTables.forEach((table, tIdx) => {
          const cols = BACKUP_TABLE_COLUMNS[table];
          const selectCols = cols.map((c) => `"${c}"`).join(', ');
          if (tIdx > 0) fs.writeSync(dbOut, ',', undefined, 'utf8');
          fs.writeSync(dbOut, `${JSON.stringify(table)}:[`, undefined, 'utf8');

          const stmt = activeDb.prepare(`SELECT ${selectCols} FROM "${table}"`);
          let rowCount = 0;
          for (const row of stmt.iterate()) {
            if (rowCount > 0) fs.writeSync(dbOut, ',', undefined, 'utf8');
            fs.writeSync(dbOut, JSON.stringify(row), undefined, 'utf8');
            rowCount++;
          }
          tableCounts[table] = rowCount;
          fs.writeSync(dbOut, ']', undefined, 'utf8');
        });

        const hasSeq = activeDb
          .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'`)
          .get();
        if (hasSeq) {
          sqliteSequence = activeDb
            .prepare(`SELECT name, seq FROM sqlite_sequence WHERE name != 'user_sessions' AND name != 'schema_migrations'`)
            .all() as Array<{ name: string; seq: number }>;
        }

        fs.writeSync(
          dbOut,
          `},"sqliteSequence":${JSON.stringify(sqliteSequence)}}`,
          undefined,
          'utf8'
        );
      });
      snapshotTx();
    } finally {
      fs.closeSync(dbOut);
    }

    const writer = new StreamingZipWriter(zipFilePath);
    try {
      const dbEntryInfo = await writer.addFileStream('database.json', dbJsonPath, { compress: true });

      const uploadFiles = collectUploadFiles(activeUploadDir);
      const filesManifest: Record<string, { sizeBytes: number; sha256: string }> = {};
      for (const file of uploadFiles) {
        if (!isSafeRelativeUploadPath(file.relPosix)) {
          throw new Error(`مسیر فایل آپلودی غیرمجاز شناسایی شد: ${file.relPosix}`);
        }
        const info = await writer.addFileStream(`uploads/${file.relPosix}`, file.absPath, {
          compress: false,
        });
        filesManifest[file.relPosix] = info;
      }

      const manifest = {
        format: 'azmoonyar-backup-zip',
        version: 3,
        exportedAt,
        dbChecksum: dbEntryInfo.sha256,
        dbSizeBytes: dbEntryInfo.sizeBytes,
        tableCounts,
        includesUploads: true,
        fileCount: uploadFiles.length,
        filesManifest,
      };
      await writer.addBuffer('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'));

      const { sizeBytes, checksum } = await writer.finalize();
      if (sizeBytes <= 22) {
        throw new Error('فایل ZIP خروجی خالی یا ناقص است.');
      }

      return {
        zipFilePath,
        sizeBytes,
        checksum,
        dbChecksum: dbEntryInfo.sha256,
        fileCount: uploadFiles.length,
        tableCounts,
        name,
      };
    } catch (err) {
      writer.abort();
      throw err;
    }
  } finally {
    fs.rmSync(dbJsonPath, { force: true });
  }
}

// ======================================================
// Restore Helpers & Atomic Staged Execution
// ======================================================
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
    const maxRow = targetDb.prepare(`SELECT COALESCE(MAX(id), 0) AS maxId FROM "${table}"`).get() as {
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
    targetDb.prepare(`DELETE FROM "${t}"`).run();
  }

  for (const item of preparedTables) {
    const colList = item.cols.map((c) => `"${c}"`).join(', ');
    const placeholders = item.cols.map(() => '?').join(', ');
    const stmt = targetDb.prepare(
      `INSERT INTO "${item.table}" (${colList}) VALUES (${placeholders})`
    );
    for (const tuple of item.rows) {
      stmt.run(...tuple);
    }
  }

  const fkViolations = targetDb.pragma('foreign_key_check') as unknown[];
  if (fkViolations.length > 0) {
    throw new RestoreValidationError(
      `ناسازگاری کلیدهای خارجی در داده‌های پشتیبان (${fkViolations.length} خطای ارجاع).`
    );
  }

  const teacherCountRow = targetDb
    .prepare(`SELECT COUNT(*) AS cnt FROM profiles WHERE role = 'teacher'`)
    .get() as { cnt: number };
  if (teacherCountRow.cnt !== 1) {
    throw new RestoreValidationError('فایل پشتیبان باید دقیقاً یک حساب کاربری معلم معتبر داشته باشد.');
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

function restoreLiveDbFromSnapshot(targetDb: Database.Database, snapshotPath: string): void {
  const snapDb = new Database(snapshotPath, { readonly: true });
  try {
    const allTables = [...Object.keys(BACKUP_TABLE_COLUMNS), 'user_sessions'];
    const snapRows: Record<string, Array<Record<string, unknown>>> = {};
    for (const table of allTables) {
      snapRows[table] = snapDb.prepare(`SELECT * FROM "${table}"`).all() as Array<Record<string, unknown>>;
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

    targetDb.pragma('foreign_keys = OFF');
    try {
      const rollbackTx = targetDb.transaction(() => {
        for (const t of [...allTables].reverse()) {
          targetDb.prepare(`DELETE FROM "${t}"`).run();
        }
        for (const table of allTables) {
          const rows = snapRows[table];
          if (!rows || rows.length === 0) continue;
          const cols = Object.keys(rows[0]);
          const colList = cols.map((c) => `"${c}"`).join(', ');
          const placeholders = cols.map(() => '?').join(', ');
          const stmt = targetDb.prepare(`INSERT INTO "${table}" (${colList}) VALUES (${placeholders})`);
          for (const row of rows) {
            stmt.run(...cols.map((c) => (row[c] === undefined ? null : row[c])));
          }
        }
        syncSqliteSequence(targetDb, allTables, snapSeq);
      });
      rollbackTx.immediate();
    } finally {
      targetDb.pragma('foreign_keys = ON');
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

export async function executeBackupRestore(params: {
  archiveFilePath: string;
  originalName: string;
  mimeType: string;
  currentUsername: string;
  deleteArchiveOnFinish?: boolean;
  targetDb?: Database.Database;
  targetDataDir?: string;
  targetUploadDir?: string;
  hooks?: {
    onAfterDbCommit?: () => void;
    onBeforeLiveCommit?: () => void;
  };
}): Promise<{
  includesUploads: boolean;
  restoredFileCount: number;
  restoredTeacherId: number | null;
  backupVersion: number;
  restoredTables: Record<string, number>;
}> {
  const activeDb = params.targetDb || db;
  const activeDataDir = params.targetDataDir || DATA_DIR;
  const activeUploadDir = params.targetUploadDir || UPLOAD_DIR;
  const shouldDeleteArchive = params.deleteArchiveOnFinish !== false;

  const orderedTables = Object.keys(BACKUP_TABLE_COLUMNS);
  const reqId = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const stagingUploadsDir = path.join(path.dirname(activeUploadDir), `.uploads_staging_${reqId}`);
  const oldUploadsDir = path.join(path.dirname(activeUploadDir), `.uploads_prev_${reqId}`);
  const stagingDbPath = path.join(activeDataDir, `.restore_staging_${reqId}.db`);
  const prevDbSnapshotPath = path.join(activeDataDir, `.restore_prev_${reqId}.db`);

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
      let zip: AdmZip;
      try {
        zip = new AdmZip(params.archiveFilePath);
      } catch {
        throw new RestoreValidationError('فایل ZIP خراب یا غیرقابل خواندن است.');
      }

      const dbEntry = zip.getEntry('database.json');
      if (!dbEntry || dbEntry.isDirectory) {
        throw new RestoreValidationError('فایل database.json در بسته پشتیبان ZIP یافت نشد.');
      }
      databaseText = dbEntry.getData().toString('utf8');

      let filesManifest: Record<string, { sizeBytes: number; sha256: string }> | null = null;
      let expectedManifestFileCount: number | null = null;
      const manifestEntry = zip.getEntry('manifest.json');
      if (manifestEntry && !manifestEntry.isDirectory) {
        let manifest: {
          dbChecksum?: string;
          includesUploads?: boolean;
          fileCount?: number;
          filesManifest?: Record<string, { sizeBytes: number; sha256: string }>;
        };
        try {
          manifest = JSON.parse(manifestEntry.getData().toString('utf8'));
        } catch {
          throw new RestoreValidationError('فایل manifest.json داخل بکاپ نامعتبر است.');
        }

        if (manifest.dbChecksum) {
          const actualDbChecksum = crypto.createHash('sha256').update(databaseText, 'utf8').digest('hex');
          if (actualDbChecksum !== manifest.dbChecksum) {
            throw new RestoreValidationError('یکپارچگی فایل database.json تایید نشد (عدم تطابق SHA-256).');
          }
        }
        includesUploads = Boolean(manifest.includesUploads);
        if (typeof manifest.fileCount === 'number' && Number.isInteger(manifest.fileCount) && manifest.fileCount >= 0) {
          expectedManifestFileCount = manifest.fileCount;
        }
        if (manifest.filesManifest && typeof manifest.filesManifest === 'object' && !Array.isArray(manifest.filesManifest)) {
          filesManifest = manifest.filesManifest;
        }
      }

      if (includesUploads) {
        fs.mkdirSync(stagingUploadsDir, { recursive: true });
      }

      const extractedRelPaths = new Set<string>();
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
        if (extractedRelPaths.has(relPosix)) {
          throw new RestoreValidationError(`فایل تکراری در بسته پشتیبان: ${relPosix}`);
        }

        const targetPath = path.resolve(stagingUploadsDir, relPosix);
        if (!targetPath.startsWith(stagingUploadsDir + path.sep)) {
          throw new RestoreValidationError('مسیر فایل از پوشه مجاز خارج است.');
        }

        const fileData = entry.getData();
        if (filesManifest) {
          const expectedMeta = filesManifest[relPosix];
          if (!expectedMeta) {
            throw new RestoreValidationError(`فایل ثبت‌نشده در manifest.json: ${relPosix}`);
          }
          if (typeof expectedMeta.sizeBytes === 'number' && fileData.length !== expectedMeta.sizeBytes) {
            throw new RestoreValidationError(`عدم تطابق حجم فایل در پشتیبان: ${relPosix}`);
          }
          const actualHash = crypto.createHash('sha256').update(fileData).digest('hex');
          if (expectedMeta.sha256 && actualHash !== expectedMeta.sha256) {
            throw new RestoreValidationError(`خرابی یا دست‌کاری فایل در پشتیبان (عدم تطابق SHA-256): ${relPosix}`);
          }
        }

        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        fs.writeFileSync(targetPath, fileData);
        extractedRelPaths.add(relPosix);
        restoredFileCount++;
      }

      // Ensure every file listed in manifest.json was actually present in ZIP
      if (filesManifest) {
        for (const expectedRel of Object.keys(filesManifest)) {
          if (!extractedRelPaths.has(expectedRel)) {
            throw new RestoreValidationError(`بکاپ ناقص است؛ فایل ذکرشده در manifest یافت نشد: ${expectedRel}`);
          }
        }
      }
      if (expectedManifestFileCount !== null && restoredFileCount !== expectedManifestFileCount) {
        throw new RestoreValidationError(
          `تعداد فایل‌های آپلودی (${restoredFileCount}) با مقدار ثبت‌شده در manifest (${expectedManifestFileCount}) مطابقت ندارد.`
        );
      }
    } else {
      databaseText = fs.readFileSync(params.archiveFilePath, 'utf8');
    }

    let parsed: {
      version?: number;
      data?: Record<string, Array<Record<string, unknown>>>;
      sqliteSequence?: Array<{ name: string; seq: number }>;
    };
    try {
      parsed = JSON.parse(databaseText);
    } catch {
      throw new RestoreValidationError('فایل database.json ساختار JSON معتبری ندارد.');
    }

    if (
      !parsed.version ||
      !Number.isInteger(parsed.version) ||
      parsed.version < 1 ||
      parsed.version > 3 ||
      !parsed.data ||
      typeof parsed.data !== 'object' ||
      !Array.isArray(parsed.data.profiles)
    ) {
      throw new RestoreValidationError('ساختار یا نسخه فایل پشتیبان معتبر نیست.');
    }

    // Reject unknown tables (except intentionally ignored legacy/internal tables)
    const allowedTablesSet = new Set([...orderedTables, 'user_sessions', 'schema_migrations']);
    for (const key of Object.keys(parsed.data)) {
      if (!allowedTablesSet.has(key)) {
        throw new RestoreValidationError(`جدول غیرمجاز یا ناشناخته «${key}» در فایل پشتیبان.`);
      }
    }

    const teacherRowsInBackup = parsed.data.profiles.filter(
      (p) => p && typeof p === 'object' && p.role === 'teacher'
    );
    if (teacherRowsInBackup.length !== 1) {
      throw new RestoreValidationError('فایل پشتیبان باید دقیقاً یک حساب کاربری معلم معتبر داشته باشد.');
    }

    const requireUploadFiles = includesUploads || isZip;

    // 1) Validate answer_files.stored_path against staging uploads
    for (const af of parsed.data.answer_files || []) {
      const sp = String(af.stored_path || '').replace(/\\/g, '/');
      if (!isSafeRelativeUploadPath(sp)) {
        throw new RestoreValidationError('مسیر فایل پاسخ در پشتیبان نامعتبر است.');
      }
      if (requireUploadFiles) {
        const expectedFile = path.resolve(stagingUploadsDir, sp);
        if (!expectedFile.startsWith(stagingUploadsDir + path.sep) || !fs.existsSync(expectedFile)) {
          throw new RestoreValidationError(`فایل تصویری پاسخ ارجاع‌شده در پشتیبان موجود نیست: ${sp}`);
        }
      }
    }

    // 2) Validate questions.image_url AND ALL entries in correct_answer_json.media[]
    for (const q of parsed.data.questions || []) {
      const qId = q.id ?? '?';
      const rawUrl = String(q.image_url || '').trim();
      if (rawUrl) {
        validateQuestionImageUrl(rawUrl, `questions.image_url (سؤال #${qId})`, stagingUploadsDir, requireUploadFiles);
      }

      const rawCorrectJson = q.correct_answer_json;
      if (rawCorrectJson !== null && rawCorrectJson !== undefined && String(rawCorrectJson).trim() !== '') {
        let caObj: Record<string, unknown>;
        try {
          caObj = JSON.parse(String(rawCorrectJson));
        } catch {
          throw new RestoreValidationError(`ساختار JSON نامعتبر در correct_answer_json (سؤال #${qId}).`);
        }
        if (caObj && typeof caObj === 'object' && Array.isArray(caObj.media)) {
          for (let mIdx = 0; mIdx < caObj.media.length; mIdx++) {
            const mediaItem = caObj.media[mIdx] as Record<string, unknown> | null;
            if (!mediaItem || typeof mediaItem !== 'object') {
              throw new RestoreValidationError(`آیتم تصویر نامعتبر در media[${mIdx}] (سؤال #${qId}).`);
            }
            if (typeof mediaItem.url === 'string' && mediaItem.url.trim()) {
              validateQuestionImageUrl(
                mediaItem.url,
                `questions.correct_answer_json.media[${mIdx}] (سؤال #${qId})`,
                stagingUploadsDir,
                requireUploadFiles
              );
            }
          }
        }
      }
    }

    // 3) Validate exam_blueprints.selected_questions_json snapshot image URLs (security check; no hard fail on missing historical bank file)
    for (const bp of parsed.data.exam_blueprints || []) {
      const bpId = bp.id ?? '?';
      const rawSel = bp.selected_questions_json;
      if (rawSel !== null && rawSel !== undefined && String(rawSel).trim() !== '') {
        let selArr: unknown;
        try {
          selArr = JSON.parse(String(rawSel));
        } catch {
          throw new RestoreValidationError(`ساختار JSON نامعتبر در exam_blueprints.selected_questions_json (#${bpId}).`);
        }
        if (Array.isArray(selArr)) {
          for (const entry of selArr as Array<{ snapshot?: { imageUrl?: string; images?: Array<{ url?: string }> } }>) {
            const snap = entry?.snapshot;
            if (!snap || typeof snap !== 'object') continue;
            if (typeof snap.imageUrl === 'string' && snap.imageUrl.trim()) {
              validateQuestionImageUrl(snap.imageUrl, `exam_blueprints.snapshot.imageUrl (#${bpId})`, stagingUploadsDir, false);
            }
            if (Array.isArray(snap.images)) {
              for (const img of snap.images) {
                if (typeof img?.url === 'string' && img.url.trim()) {
                  validateQuestionImageUrl(img.url, `exam_blueprints.snapshot.images (#${bpId})`, stagingUploadsDir, false);
                }
              }
            }
          }
        }
      }
    }

    // 4) Validate source_documents.stored_path against staging uploads
    for (const doc of parsed.data.source_documents || []) {
      const sp = String(doc.stored_path || '').replace(/\\/g, '/');
      if (!isSafeRelativeUploadPath(sp)) {
        throw new RestoreValidationError('مسیر فایل PDF منبع در پشتیبان نامعتبر است.');
      }
      if (requireUploadFiles) {
        const expectedDoc = path.resolve(stagingUploadsDir, sp);
        if (!expectedDoc.startsWith(stagingUploadsDir + path.sep) || !fs.existsSync(expectedDoc)) {
          throw new RestoreValidationError(`فایل PDF منبع ارجاع‌شده در پشتیبان موجود نیست: ${sp}`);
        }
      }
    }

    // 5) Validate pdf_import_job_pages.page_image_path against staging uploads
    for (const jp of parsed.data.pdf_import_job_pages || []) {
      const pp = String(jp.page_image_path || '').trim().replace(/\\/g, '/');
      if (!pp) continue;
      if (!isSafeRelativeUploadPath(pp)) {
        throw new RestoreValidationError('مسیر تصویر صفحه PDF در پشتیبان نامعتبر است.');
      }
      if (requireUploadFiles) {
        const expectedPageImg = path.resolve(stagingUploadsDir, pp);
        if (!expectedPageImg.startsWith(stagingUploadsDir + path.sep) || !fs.existsSync(expectedPageImg)) {
          throw new RestoreValidationError(`تصویر صفحه PDF ارجاع‌شده در پشتیبان موجود نیست: ${pp}`);
        }
      }
    }

    // Prepare table payloads strictly against real BACKUP_TABLE_COLUMNS whitelist
    const preparedTables: PreparedTableData[] = [];
    const restoredTables: Record<string, number> = {};
    for (const table of orderedTables) {
      const allowedCols = BACKUP_TABLE_COLUMNS[table];
      const allowedSet = new Set(allowedCols);
      const rawRows = parsed.data[table] || [];
      if (!Array.isArray(rawRows)) {
        throw new RestoreValidationError(`ساختار جدول ${table} در پشتیبان نامعتبر است.`);
      }
      restoredTables[table] = rawRows.length;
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

    const sqliteSequence = Array.isArray(parsed.sqliteSequence)
      ? parsed.sqliteSequence.filter(
          (s) =>
            s &&
            typeof s.name === 'string' &&
            AUTOINCREMENT_TABLES.has(s.name) &&
            Number.isFinite(Number(s.seq)) &&
            Number(s.seq) >= 0
        )
      : [];

    // Stage 1: Dry-run restore into isolated staging SQLite file BEFORE touching target DB or UPLOAD_DIR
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

    // Stage 2: Snapshot target DB cleanly for deterministic rollback
    await activeDb.backup(prevDbSnapshotPath);

    // Stage 3: Swap UPLOAD_DIR atomically (pre-commit; target DB still untouched if this fails)
    if (includesUploads) {
      fs.mkdirSync(stagingUploadsDir, { recursive: true });
      const hadExistingUploads = fs.existsSync(activeUploadDir);
      if (hadExistingUploads) {
        fs.renameSync(activeUploadDir, oldUploadsDir);
      }
      try {
        fs.renameSync(stagingUploadsDir, activeUploadDir);
        uploadsSwapped = true;
      } catch (swapErr) {
        if (!fs.existsSync(activeUploadDir) && fs.existsSync(oldUploadsDir)) {
          fs.renameSync(oldUploadsDir, activeUploadDir);
        }
        throw swapErr;
      }
    }

    if (params.hooks?.onBeforeLiveCommit) {
      params.hooks.onBeforeLiveCommit();
    }

    // Stage 4: Apply validated data to target DB inside exclusive immediate transaction
    let restoredTeacherId: number | null = null;
    activeDb.pragma('foreign_keys = OFF');
    try {
      const liveTx = activeDb.transaction(() =>
        applyRestoredDataToDb(activeDb, orderedTables, preparedTables, sqliteSequence, params.currentUsername)
      );
      restoredTeacherId = liveTx.immediate();
      dbSwapped = true;
    } finally {
      activeDb.pragma('foreign_keys = ON');
    }

    if (params.hooks?.onAfterDbCommit) {
      params.hooks.onAfterDbCommit();
    }

    // Cleanup rollback snapshots only after full success
    if (fs.existsSync(oldUploadsDir)) {
      fs.rmSync(oldUploadsDir, { recursive: true, force: true });
    }
    removeSqliteFiles(prevDbSnapshotPath);

    return {
      includesUploads,
      restoredFileCount,
      restoredTeacherId,
      backupVersion: parsed.version,
      restoredTables,
    };
  } catch (err) {
    // Full coordinated rollback of target DB + UPLOAD_DIR on any failure after swaps started
    if (dbSwapped && fs.existsSync(prevDbSnapshotPath)) {
      try {
        restoreLiveDbFromSnapshot(activeDb, prevDbSnapshotPath);
      } catch (rbErr) {
        console.error('Critical rollback DB failure:', rbErr);
      }
    }
    if (uploadsSwapped) {
      try {
        if (fs.existsSync(activeUploadDir)) {
          fs.rmSync(activeUploadDir, { recursive: true, force: true });
        }
        if (fs.existsSync(oldUploadsDir)) {
          fs.renameSync(oldUploadsDir, activeUploadDir);
        } else {
          fs.mkdirSync(activeUploadDir, { recursive: true });
        }
      } catch (fsRbErr) {
        console.error('Critical rollback uploads failure:', fsRbErr);
      }
    }
    throw err;
  } finally {
    if (shouldDeleteArchive && fs.existsSync(params.archiveFilePath)) {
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
