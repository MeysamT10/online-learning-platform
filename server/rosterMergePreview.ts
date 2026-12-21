import AdmZip from 'adm-zip';
import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { isSafeRelativeUploadPath } from './backup.ts';
import { db } from './db.ts';

const MAX_ZIP_BYTES = 200 * 1024 * 1024;
const MAX_DB_JSON_BYTES = 50 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 10 * 1024 * 1024;
const MAX_PREVIEW_ROWS = 200;

const REQUIRED_TABLE_COLUMNS: Record<'classes' | 'profiles' | 'students', string[]> = {
  classes: ['id', 'name', 'grade', 'academic_year'],
  profiles: ['id', 'username', 'password_hash', 'full_name', 'role'],
  students: ['id', 'profile_id', 'class_id'],
};

const VALID_GRADES = new Set([7, 8, 9]);
const VALID_ROLES = new Set(['teacher', 'student']);

export class RosterMergeValidationError extends Error {}

export interface SchemaTableCheck {
  presentInBackup: boolean;
  backupRowCount: number;
  liveColumns: string[];
  backupColumns: string[];
  missingRequiredColumns: string[];
  missingOptionalColumns: string[];
  unknownColumns: string[];
  compatible: boolean;
}

export interface RosterMergeConflict {
  entity: 'class' | 'profile' | 'student' | 'schema' | 'manifest';
  backupId: number | string | null;
  label: string;
  reason: string;
}

export interface PreviewClassItem {
  oldId: number;
  name: string;
  grade: number;
  academicYear: string;
  isArchived: number;
  action: 'insert' | 'duplicate' | 'conflict';
  mappedId: number | null;
  reason: string;
}

export interface PreviewProfileItem {
  oldId: number;
  username: string;
  fullName: string;
  role: string;
  isActive: number;
  action: 'insert' | 'duplicate' | 'skipped_teacher' | 'conflict';
  mappedId: number | null;
  reason: string;
}

export interface PreviewStudentItem {
  oldId: number;
  oldProfileId: number | null;
  oldClassId: number | null;
  username: string;
  fullName: string;
  studentCode: string;
  className: string;
  classGrade: number | null;
  action: 'insert' | 'duplicate' | 'conflict';
  mappedProfileId: number | null;
  mappedClassId: number | null;
  simulatedNewStudentId: number | null;
  reason: string;
}

export interface RosterMergePreviewReport {
  dryRun: true;
  databaseModified: false;
  canProceedWhenApproved: boolean;
  archive: {
    fileName: string;
    sizeBytes: number;
    archiveSha256: string;
    databaseSha256: string;
    databaseSizeBytes: number;
    backupVersion: number;
    exportedAt: string | null;
    manifestPresent: boolean;
    manifestStatus: 'verified' | 'missing' | 'partial';
    manifestWarnings: string[];
    totalZipEntries: number;
    ignoredTablesCount: number;
  };
  schemaCheck: {
    compatible: boolean;
    tables: {
      classes: SchemaTableCheck;
      profiles: SchemaTableCheck;
      students: SchemaTableCheck;
    };
  };
  liveBaseline: {
    classesCount: number;
    teacherProfilesCount: number;
    studentProfilesCount: number;
    studentsCount: number;
  };
  summary: {
    backupClassesTotal: number;
    backupProfilesTotal: number;
    backupTeacherProfilesSkipped: number;
    backupStudentProfilesTotal: number;
    backupStudentsTotal: number;
    insertableClasses: number;
    duplicateClasses: number;
    insertableStudentProfiles: number;
    duplicateStudentProfiles: number;
    insertableStudents: number;
    duplicateStudents: number;
    conflictCount: number;
    warningCount: number;
    totalRecordsToInsert: number;
  };
  idMappings: {
    classes: Array<{ oldId: number; action: 'insert' | 'duplicate'; mappedId: number; label: string }>;
    profiles: Array<{ oldId: number; action: 'insert' | 'duplicate'; mappedId: number; username: string }>;
  };
  preview: {
    classes: PreviewClassItem[];
    students: PreviewStudentItem[];
    skippedTeachers: Array<{ oldId: number | null; fullName: string }>;
    profilesTruncated: boolean;
    studentsTruncated: boolean;
  };
  conflicts: RosterMergeConflict[];
  warnings: string[];
}

function normalizeDigits(input: string): string {
  return input
    .replace(/[\u06F0-\u06F9]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x0660));
}

function normalizeText(input: unknown): string {
  return normalizeDigits(String(input ?? ''))
    .replace(/ي/g, 'ی')
    .replace(/ى/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/\u200c+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeUsername(input: unknown): string {
  return String(input ?? '').trim().toLowerCase();
}

function normalizeClassKey(name: unknown, grade: unknown, academicYear: unknown): string {
  return `${normalizeText(name).toLowerCase()}||${Number(grade)}||${normalizeText(academicYear).toLowerCase()}`;
}

function toFinitePositiveInt(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

function sha256FileStream(filePath: string): Promise<{ sha256: string; sizeBytes: number }> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    let sizeBytes = 0;
    const rs = fs.createReadStream(filePath);
    rs.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      sizeBytes += buf.length;
      hash.update(buf);
    });
    rs.on('end', () => resolve({ sha256: hash.digest('hex'), sizeBytes }));
    rs.on('error', reject);
  });
}

function sha256Buf(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function inspectTableSchema(
  targetDb: Database.Database,
  table: 'classes' | 'profiles' | 'students',
  presentInBackup: boolean,
  rawRows: unknown[]
): SchemaTableCheck {
  const liveColumns = (targetDb.pragma(`table_info("${table}")`) as Array<{ name: string }>).map(
    (c) => c.name
  );
  const liveColSet = new Set(liveColumns);
  const requiredCols = REQUIRED_TABLE_COLUMNS[table];
  const backupColSet = new Set<string>();

  for (const row of rawRows) {
    if (row && typeof row === 'object' && !Array.isArray(row)) {
      for (const key of Object.keys(row as Record<string, unknown>)) {
        backupColSet.add(key);
      }
    }
  }

  const backupColumns = [...backupColSet].sort();
  const missingRequiredColumns =
    rawRows.length > 0 ? requiredCols.filter((c) => !backupColSet.has(c)) : [];
  const missingOptionalColumns =
    rawRows.length > 0
      ? liveColumns.filter((c) => !requiredCols.includes(c) && !backupColSet.has(c))
      : [];
  const unknownColumns = backupColumns.filter((c) => !liveColSet.has(c));

  const compatible =
    missingRequiredColumns.length === 0 && unknownColumns.length === 0;

  return {
    presentInBackup,
    backupRowCount: rawRows.length,
    liveColumns,
    backupColumns,
    missingRequiredColumns,
    missingOptionalColumns,
    unknownColumns,
    compatible,
  };
}

export async function previewRosterMergeFromBackup(params: {
  archiveFilePath: string;
  originalName: string;
  mimeType: string;
  targetDb?: Database.Database;
  deleteArchiveOnFinish?: boolean;
}): Promise<RosterMergePreviewReport> {
  const activeDb = params.targetDb || db;
  const shouldDeleteArchive = params.deleteArchiveOnFinish !== false;
  const reqId = `${Date.now()}_${crypto.randomBytes(5).toString('hex')}`;
  const isolatedWorkDir = path.join(os.tmpdir(), `azmoonyar_roster_preview_${reqId}`);

  fs.mkdirSync(isolatedWorkDir, { recursive: true });

  try {
    if (!fs.existsSync(params.archiveFilePath)) {
      throw new RosterMergeValidationError('فایل پشتیبان بارگذاری‌شده یافت نشد.');
    }

    const stat = fs.lstatSync(params.archiveFilePath);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new RosterMergeValidationError('فایل بارگذاری‌شده معتبر نیست.');
    }
    if (stat.size <= 0) {
      throw new RosterMergeValidationError('فایل پشتیبان خالی است.');
    }
    if (stat.size > MAX_ZIP_BYTES) {
      throw new RosterMergeValidationError('حجم فایل پشتیبان بیشتر از سقف مجاز ۲۰۰ مگابایت است.');
    }

    // Check file extension / ZIP magic signature
    const lowerName = params.originalName.toLowerCase();
    const magic = Buffer.alloc(4);
    const fd = fs.openSync(params.archiveFilePath, 'r');
    try {
      fs.readSync(fd, magic, 0, 4, 0);
    } finally {
      fs.closeSync(fd);
    }
    const hasZipMagic = magic[0] === 0x50 && magic[1] === 0x4b;
    if (!hasZipMagic || (!lowerName.endsWith('.zip') && !params.mimeType.includes('zip'))) {
      throw new RosterMergeValidationError('فقط فایل‌های معتبر با فرمت ZIP پذیرفته می‌شوند.');
    }

    const { sha256: archiveSha256, sizeBytes } = await sha256FileStream(params.archiveFilePath);

    let zip: AdmZip;
    try {
      zip = new AdmZip(params.archiveFilePath);
    } catch {
      throw new RosterMergeValidationError('فایل ZIP خراب یا غیرقابل خواندن است.');
    }

    const entries = zip.getEntries();
    if (entries.length === 0) {
      throw new RosterMergeValidationError('فایل ZIP خالی است.');
    }

    // Zip Slip, symlink, path traversal & duplicate entry name checks across ALL entries
    const seenEntryNames = new Set<string>();
    for (const entry of entries) {
      const entryName = entry.entryName;
      const unixMode = (entry.header.attr >>> 16) & 0o170000;
      if (unixMode === 0o120000) {
        throw new RosterMergeValidationError('بسته پشتیبان شامل لینک نمادین غیرمجاز است.');
      }
      if (seenEntryNames.has(entryName)) {
        throw new RosterMergeValidationError(`نام فایل تکراری در بسته پشتیبان شناسایی شد: ${entryName}`);
      }
      seenEntryNames.add(entryName);

      if (entry.isDirectory) {
        const cleanDir = entryName.replace(/\/+$/, '');
        if (cleanDir && !isSafeRelativeUploadPath(cleanDir)) {
          throw new RosterMergeValidationError(`مسیر پوشه غیرمجاز در فایل ZIP: ${entryName}`);
        }
        continue;
      }

      if (!isSafeRelativeUploadPath(entryName)) {
        throw new RosterMergeValidationError(`مسیر غیرمجاز یا مشکوک در فایل ZIP (Zip Slip): ${entryName}`);
      }
      if (
        entryName !== 'database.json' &&
        entryName !== 'manifest.json' &&
        !entryName.startsWith('uploads/')
      ) {
        throw new RosterMergeValidationError(`فایل ناشناخته و غیرمجاز در بسته پشتیبان: ${entryName}`);
      }
      // Verify resolved path stays strictly confined inside isolatedWorkDir
      const resolvedCheck = path.resolve(isolatedWorkDir, entryName);
      if (!resolvedCheck.startsWith(isolatedWorkDir + path.sep)) {
        throw new RosterMergeValidationError(`خروج مسیر فایل از پوشه مجاز در ZIP: ${entryName}`);
      }
    }

    // Extract ONLY database.json and manifest.json into isolatedWorkDir (with Zip Bomb size limits)
    const dbEntry = zip.getEntry('database.json');
    if (!dbEntry || dbEntry.isDirectory) {
      throw new RosterMergeValidationError('فایل database.json در بسته پشتیبان ZIP یافت نشد.');
    }
    if (dbEntry.header.size > MAX_DB_JSON_BYTES) {
      throw new RosterMergeValidationError('حجم بازشده database.json بیش از سقف مجاز (۵۰ مگابایت) است.');
    }
    const dbRaw = dbEntry.getData();
    if (dbRaw.length > MAX_DB_JSON_BYTES) {
      throw new RosterMergeValidationError('حجم واقعی database.json بیش از سقف مجاز (۵۰ مگابایت) است.');
    }
    const tmpDbJsonPath = path.join(isolatedWorkDir, 'database.json');
    fs.writeFileSync(tmpDbJsonPath, dbRaw);
    const databaseSha256 = sha256Buf(dbRaw);

    // Optional manifest.json verification (strict on mismatch/corruption; tolerant on older missing manifest)
    let manifestPresent = false;
    let manifestStatus: 'verified' | 'missing' | 'partial' = 'missing';
    const manifestWarnings: string[] = [];
    const warnings: string[] = [];
    const conflicts: RosterMergeConflict[] = [];

    const manifestEntry = zip.getEntry('manifest.json');
    if (manifestEntry && !manifestEntry.isDirectory) {
      manifestPresent = true;
      if (manifestEntry.header.size > MAX_MANIFEST_BYTES) {
        throw new RosterMergeValidationError('حجم فایل manifest.json بیش از سقف مجاز است.');
      }
      const manifestRaw = manifestEntry.getData();
      if (manifestRaw.length > MAX_MANIFEST_BYTES) {
        throw new RosterMergeValidationError('حجم واقعی manifest.json بیش از سقف مجاز است.');
      }
      let manifest: Record<string, unknown>;
      try {
        manifest = JSON.parse(manifestRaw.toString('utf8')) as Record<string, unknown>;
      } catch {
        throw new RosterMergeValidationError('فایل manifest.json ساختار JSON معتبری ندارد.');
      }
      if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
        throw new RosterMergeValidationError('ساختار فایل manifest.json نامعتبر است.');
      }

      const expectedDbChecksum =
        typeof manifest.dbChecksum === 'string' ? manifest.dbChecksum.trim().toLowerCase() : '';
      if (expectedDbChecksum) {
        if (databaseSha256 !== expectedDbChecksum) {
          throw new RosterMergeValidationError(
            'عدم تطابق SHA-256 فایل database.json با مقدار ثبت‌شده در manifest.json.'
          );
        }
        manifestStatus = 'verified';
      } else {
        manifestStatus = 'partial';
        const w = 'فیلد dbChecksum در manifest.json این بکاپ قدیمی وجود ندارد.';
        manifestWarnings.push(w);
        warnings.push(w);
      }

      if (typeof manifest.dbSizeBytes === 'number' && manifest.dbSizeBytes !== dbRaw.length) {
        throw new RosterMergeValidationError(
          'عدم تطابق حجم فایل database.json با مقدار ثبت‌شده در manifest.json.'
        );
      }

      // Verify manifest filesManifest entries match uploaded entries inside ZIP if present
      const uploadEntries = entries.filter((e) => !e.isDirectory && e.entryName.startsWith('uploads/'));
      if (typeof manifest.fileCount === 'number' && manifest.fileCount !== uploadEntries.length) {
        manifestWarnings.push(
          `تعداد فایل‌های آپلودی درون ZIP (${uploadEntries.length}) با manifest.fileCount (${manifest.fileCount}) متفاوت است.`
        );
        warnings.push(manifestWarnings[manifestWarnings.length - 1]);
        if (manifestStatus === 'verified') manifestStatus = 'partial';
      }
    } else {
      const w = 'این بکاپ قدیمی فاقد manifest.json است؛ تنها ساختار database.json و سازگاری Schema بررسی شد.';
      manifestWarnings.push(w);
      warnings.push(w);
    }

    // Parse database.json
    let parsed: {
      version?: unknown;
      exportedAt?: unknown;
      data?: Record<string, unknown>;
    };
    try {
      parsed = JSON.parse(dbRaw.toString('utf8'));
    } catch {
      throw new RosterMergeValidationError('فایل database.json ساختار JSON معتبری ندارد.');
    }

    const version = Number(parsed?.version);
    if (!Number.isInteger(version) || version < 1 || version > 3) {
      throw new RosterMergeValidationError('نسخه فایل پشتیبان نامعتبر یا پشتیبانی‌نشده است (مجاز: ۱ تا ۳).');
    }
    if (!parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) {
      throw new RosterMergeValidationError('ساختار بخش data در فایل پشتیبان نامعتبر است.');
    }

    const exportedAt = typeof parsed.exportedAt === 'string' ? parsed.exportedAt : null;

    // Only extract classes, profiles, students (all other tables strictly ignored)
    const allBackupTableKeys = Object.keys(parsed.data);
    const ignoredTablesCount = allBackupTableKeys.filter(
      (k) => k !== 'classes' && k !== 'profiles' && k !== 'students'
    ).length;

    const classesPresent = Object.prototype.hasOwnProperty.call(parsed.data, 'classes');
    const profilesPresent = Object.prototype.hasOwnProperty.call(parsed.data, 'profiles');
    const studentsPresent = Object.prototype.hasOwnProperty.call(parsed.data, 'students');

    const rawClassesVal = parsed.data.classes;
    const rawProfilesVal = parsed.data.profiles;
    const rawStudentsVal = parsed.data.students;

    if (classesPresent && !Array.isArray(rawClassesVal)) {
      throw new RosterMergeValidationError('جدول classes در فایل پشتیبان آرایه معتبر نیست.');
    }
    if (profilesPresent && !Array.isArray(rawProfilesVal)) {
      throw new RosterMergeValidationError('جدول profiles در فایل پشتیبان آرایه معتبر نیست.');
    }
    if (studentsPresent && !Array.isArray(rawStudentsVal)) {
      throw new RosterMergeValidationError('جدول students در فایل پشتیبان آرایه معتبر نیست.');
    }

    const rawClasses = (Array.isArray(rawClassesVal) ? rawClassesVal : []) as Array<Record<string, unknown>>;
    const rawProfiles = (Array.isArray(rawProfilesVal) ? rawProfilesVal : []) as Array<Record<string, unknown>>;
    const rawStudents = (Array.isArray(rawStudentsVal) ? rawStudentsVal : []) as Array<Record<string, unknown>>;

    // Schema compatibility check (read-only PRAGMA table_info)
    const classSchema = inspectTableSchema(activeDb, 'classes', classesPresent, rawClasses);
    const profileSchema = inspectTableSchema(activeDb, 'profiles', profilesPresent, rawProfiles);
    const studentSchema = inspectTableSchema(activeDb, 'students', studentsPresent, rawStudents);

    for (const [tName, check] of [
      ['classes', classSchema],
      ['profiles', profileSchema],
      ['students', studentSchema],
    ] as const) {
      if (check.missingRequiredColumns.length > 0) {
        conflicts.push({
          entity: 'schema',
          backupId: null,
          label: `جدول ${tName}`,
          reason: `ستون‌های الزامی در بکاپ موجود نیستند: ${check.missingRequiredColumns.join('، ')}`,
        });
      }
      if (check.unknownColumns.length > 0) {
        conflicts.push({
          entity: 'schema',
          backupId: null,
          label: `جدول ${tName}`,
          reason: `ستون‌های ناشناخته/ناسازگار با Schema فعلی: ${check.unknownColumns.join('، ')}`,
        });
      }
      if (check.missingOptionalColumns.length > 0) {
        warnings.push(
          `در جدول ${tName} ستون‌های اختیاری (${check.missingOptionalColumns.join('، ')}) در بکاپ قدیمی وجود ندارند و هنگام درج نهایی با مقدار پیش‌فرض دیتابیس پر می‌شوند.`
        );
      }
    }

    const schemaCompatible = classSchema.compatible && profileSchema.compatible && studentSchema.compatible;

    // Read-only snapshot of live DB tables (ZERO mutations!)
    const liveClasses = activeDb
      .prepare(`SELECT id, name, grade, academic_year, is_archived FROM classes ORDER BY id ASC`)
      .all() as Array<{ id: number; name: string; grade: number; academic_year: string; is_archived: number }>;

    // IMPORTANT: Never select password_hash from live DB either!
    const liveProfiles = activeDb
      .prepare(`SELECT id, username, full_name, role, is_active FROM profiles ORDER BY id ASC`)
      .all() as Array<{ id: number; username: string; full_name: string; role: string; is_active: number }>;

    const liveStudents = activeDb
      .prepare(`SELECT id, profile_id, class_id, student_code FROM students ORDER BY id ASC`)
      .all() as Array<{ id: number; profile_id: number; class_id: number | null; student_code: string }>;

    const liveClassKeyToId = new Map<string, number>();
    let maxLiveClassId = 0;
    for (const lc of liveClasses) {
      if (lc.id > maxLiveClassId) maxLiveClassId = lc.id;
      const key = normalizeClassKey(lc.name, lc.grade, lc.academic_year);
      if (!liveClassKeyToId.has(key)) liveClassKeyToId.set(key, lc.id);
    }

    const liveUsernameToProfile = new Map<string, { id: number; role: string; full_name: string }>();
    let maxLiveProfileId = 0;
    let liveTeacherCount = 0;
    let liveStudentProfilesCount = 0;
    for (const lp of liveProfiles) {
      if (lp.id > maxLiveProfileId) maxLiveProfileId = lp.id;
      if (lp.role === 'teacher') liveTeacherCount++;
      if (lp.role === 'student') liveStudentProfilesCount++;
      liveUsernameToProfile.set(normalizeUsername(lp.username), {
        id: lp.id,
        role: lp.role,
        full_name: lp.full_name,
      });
    }

    const liveStudentByProfileId = new Map<number, { id: number; class_id: number | null; student_code: string }>();
    const liveStudentCodeToIds = new Map<string, Array<{ studentId: number; profileId: number; classId: number | null }>>();
    let maxLiveStudentId = 0;
    for (const ls of liveStudents) {
      if (ls.id > maxLiveStudentId) maxLiveStudentId = ls.id;
      liveStudentByProfileId.set(ls.profile_id, {
        id: ls.id,
        class_id: ls.class_id,
        student_code: String(ls.student_code || ''),
      });
      const normCode = normalizeText(ls.student_code || '').toLowerCase();
      if (normCode) {
        const arr = liveStudentCodeToIds.get(normCode) || [];
        arr.push({ studentId: ls.id, profileId: ls.profile_id, classId: ls.class_id });
        liveStudentCodeToIds.set(normCode, arr);
      }
    }

    // ---------------------------------------------------------
    // Step 1: Analyze CLASSES (deduplication + ID mapping)
    // ---------------------------------------------------------
    const classPreviewList: PreviewClassItem[] = [];
    const classIdMap = new Map<number, { action: 'insert' | 'duplicate'; mappedId: number; name: string; grade: number }>();
    const backupClassIdsSeen = new Set<number>();
    const backupClassKeyToMapped = new Map<string, { action: 'insert' | 'duplicate'; mappedId: number }>();
    const classIdMappings: Array<{ oldId: number; action: 'insert' | 'duplicate'; mappedId: number; label: string }> = [];

    let insertableClasses = 0;
    let duplicateClasses = 0;
    let nextSimClassId = maxLiveClassId + 1;

    for (const row of rawClasses) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        conflicts.push({ entity: 'class', backupId: null, label: 'کلاس نامعتبر', reason: 'ساختار ردیف کلاس نامعتبر است.' });
        continue;
      }
      const oldId = toFinitePositiveInt(row.id);
      const name = String(row.name ?? '').trim();
      const grade = Number(row.grade);
      const academicYear = String(row.academic_year ?? '').trim() || '۱۴۰۵-۱۴۰۶';
      const isArchived = Number(row.is_archived ? 1 : 0);

      if (!oldId) {
        conflicts.push({ entity: 'class', backupId: String(row.id ?? ''), label: name || 'کلاس بدون نام', reason: 'شناسه (id) کلاس نامعتبر است.' });
        continue;
      }
      if (backupClassIdsSeen.has(oldId)) {
        conflicts.push({ entity: 'class', backupId: oldId, label: name, reason: `شناسه کلاس #${oldId} در داخل فایل بکاپ تکراری است.` });
        classPreviewList.push({ oldId, name, grade, academicYear, isArchived, action: 'conflict', mappedId: null, reason: 'شناسه تکراری در بکاپ' });
        continue;
      }
      backupClassIdsSeen.add(oldId);

      if (!name || !VALID_GRADES.has(grade) || !academicYear) {
        const reason = 'نام کلاس، پایه (۷ تا ۹) یا سال تحصیلی نامعتبر است.';
        conflicts.push({ entity: 'class', backupId: oldId, label: name || `#${oldId}`, reason });
        classPreviewList.push({ oldId, name, grade, academicYear, isArchived, action: 'conflict', mappedId: null, reason });
        continue;
      }

      const key = normalizeClassKey(name, grade, academicYear);
      const existingLiveId = liveClassKeyToId.get(key);
      if (existingLiveId !== undefined) {
        duplicateClasses++;
        classIdMap.set(oldId, { action: 'duplicate', mappedId: existingLiveId, name, grade });
        backupClassKeyToMapped.set(key, { action: 'duplicate', mappedId: existingLiveId });
        classIdMappings.push({ oldId, action: 'duplicate', mappedId: existingLiveId, label: `${name} (پایه ${grade})` });
        classPreviewList.push({
          oldId,
          name,
          grade,
          academicYear,
          isArchived,
          action: 'duplicate',
          mappedId: existingLiveId,
          reason: `مطابق با کلاس موجود #${existingLiveId} در دیتابیس فعلی`,
        });
        continue;
      }

      const dupInBackup = backupClassKeyToMapped.get(key);
      if (dupInBackup) {
        duplicateClasses++;
        classIdMap.set(oldId, { action: 'duplicate', mappedId: dupInBackup.mappedId, name, grade });
        classIdMappings.push({ oldId, action: 'duplicate', mappedId: dupInBackup.mappedId, label: `${name} (پایه ${grade})` });
        classPreviewList.push({
          oldId,
          name,
          grade,
          academicYear,
          isArchived,
          action: 'duplicate',
          mappedId: dupInBackup.mappedId,
          reason: 'کلاس تکراری درون فایل بکاپ (نگاشت به همان کلاس)',
        });
        warnings.push(`کلاس «${name}» (پایه ${grade}) بیش از یک بار در فایل بکاپ تکرار شده است.`);
        continue;
      }

      const simId = nextSimClassId++;
      insertableClasses++;
      classIdMap.set(oldId, { action: 'insert', mappedId: simId, name, grade });
      backupClassKeyToMapped.set(key, { action: 'insert', mappedId: simId });
      classIdMappings.push({ oldId, action: 'insert', mappedId: simId, label: `${name} (پایه ${grade})` });
      classPreviewList.push({
        oldId,
        name,
        grade,
        academicYear,
        isArchived,
        action: 'insert',
        mappedId: simId,
        reason: `کلاس جدید (شناسه پیشنهادی #${simId})`,
      });
    }

    // ---------------------------------------------------------
    // Step 2: Analyze PROFILES (role='student' ONLY; NEVER import teacher)
    // ---------------------------------------------------------
    const skippedTeachers: Array<{ oldId: number | null; fullName: string }> = [];
    const backupTeacherIds = new Set<number>();
    const backupProfileIdsSeen = new Set<number>();
    const backupStudentUsernamesSeen = new Map<string, number>();
    const profileIdMap = new Map<
      number,
      { action: 'insert' | 'duplicate'; mappedId: number; username: string; fullName: string }
    >();
    const profileIdMappings: Array<{ oldId: number; action: 'insert' | 'duplicate'; mappedId: number; username: string }> = [];
    const profilePreviewAll: PreviewProfileItem[] = [];

    let backupTeacherProfilesSkipped = 0;
    let backupStudentProfilesTotal = 0;
    let insertableStudentProfiles = 0;
    let duplicateStudentProfiles = 0;
    let nextSimProfileId = maxLiveProfileId + 1;

    for (const row of rawProfiles) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        conflicts.push({ entity: 'profile', backupId: null, label: 'پروفایل نامعتبر', reason: 'ساختار ردیف پروفایل نامعتبر است.' });
        continue;
      }
      const oldId = toFinitePositiveInt(row.id);
      const role = String(row.role ?? '').trim();
      const username = String(row.username ?? '').trim();
      const normUser = normalizeUsername(username);
      const fullName = String(row.full_name ?? '').trim();
      const isActive = Number(row.is_active === undefined ? 1 : row.is_active ? 1 : 0);

      if (!VALID_ROLES.has(role)) {
        conflicts.push({
          entity: 'profile',
          backupId: oldId ?? String(row.id ?? ''),
          label: username || `#${row.id ?? '?'}`,
          reason: `نقش نامعتبر «${role}» در جدول profiles.`,
        });
        continue;
      }

      if (role === 'teacher') {
        backupTeacherProfilesSkipped++;
        if (oldId) backupTeacherIds.add(oldId);
        // Never leak password_hash or login credentials!
        skippedTeachers.push({ oldId, fullName });
        continue;
      }

      backupStudentProfilesTotal++;

      if (!oldId) {
        conflicts.push({ entity: 'profile', backupId: String(row.id ?? ''), label: username || 'دانش‌آموز', reason: 'شناسه (id) پروفایل نامعتبر است.' });
        continue;
      }
      if (backupProfileIdsSeen.has(oldId)) {
        const reason = `شناسه پروفایل #${oldId} در داخل فایل بکاپ تکراری است.`;
        conflicts.push({ entity: 'profile', backupId: oldId, label: username || `#${oldId}`, reason });
        profilePreviewAll.push({ oldId, username, fullName, role, isActive, action: 'conflict', mappedId: null, reason });
        continue;
      }
      backupProfileIdsSeen.add(oldId);

      if (!username || !normUser || !fullName) {
        const reason = 'نام کاربری یا نام کامل پروفایل دانش‌آموز خالی است.';
        conflicts.push({ entity: 'profile', backupId: oldId, label: username || `#${oldId}`, reason });
        profilePreviewAll.push({ oldId, username, fullName, role, isActive, action: 'conflict', mappedId: null, reason });
        continue;
      }

      // Check password_hash presence ONLY (never expose hash content!)
      const hasValidHash = typeof row.password_hash === 'string' && row.password_hash.trim().length > 0;
      if (!hasValidHash) {
        const reason = 'هش رمز عبور پروفایل در بکاپ موجود نیست.';
        conflicts.push({ entity: 'profile', backupId: oldId, label: username, reason });
        profilePreviewAll.push({ oldId, username, fullName, role, isActive, action: 'conflict', mappedId: null, reason });
        continue;
      }

      if (backupStudentUsernamesSeen.has(normUser)) {
        const firstId = backupStudentUsernamesSeen.get(normUser)!;
        const reason = `نام کاربری «${username}» بین دو پروفایل دانش‌آموزی (#${firstId} و #${oldId}) در بکاپ تکراری است.`;
        conflicts.push({ entity: 'profile', backupId: oldId, label: username, reason });
        profilePreviewAll.push({ oldId, username, fullName, role, isActive, action: 'conflict', mappedId: null, reason });
        continue;
      }
      backupStudentUsernamesSeen.set(normUser, oldId);

      const liveMatch = liveUsernameToProfile.get(normUser);
      if (liveMatch) {
        if (liveMatch.role === 'teacher') {
          const reason = `نام کاربری دانش‌آموز «${username}» با حساب معلم فعلی سامانه تداخل دارد و رد می‌شود.`;
          conflicts.push({ entity: 'profile', backupId: oldId, label: username, reason });
          profilePreviewAll.push({ oldId, username, fullName, role, isActive, action: 'conflict', mappedId: null, reason });
          continue;
        }
        duplicateStudentProfiles++;
        profileIdMap.set(oldId, { action: 'duplicate', mappedId: liveMatch.id, username, fullName });
        profileIdMappings.push({ oldId, action: 'duplicate', mappedId: liveMatch.id, username });
        profilePreviewAll.push({
          oldId,
          username,
          fullName,
          role,
          isActive,
          action: 'duplicate',
          mappedId: liveMatch.id,
          reason: `مطابق با پروفایل دانش‌آموزی موجود #${liveMatch.id}`,
        });
        continue;
      }

      const simId = nextSimProfileId++;
      insertableStudentProfiles++;
      profileIdMap.set(oldId, { action: 'insert', mappedId: simId, username, fullName });
      profileIdMappings.push({ oldId, action: 'insert', mappedId: simId, username });
      profilePreviewAll.push({
        oldId,
        username,
        fullName,
        role,
        isActive,
        action: 'insert',
        mappedId: simId,
        reason: `پروفایل دانش‌آموزی جدید (شناسه پیشنهادی #${simId})`,
      });
    }

    // ---------------------------------------------------------
    // Step 3: Analyze STUDENTS (FKs, orphans, duplicate profile_id / student_code)
    // ---------------------------------------------------------
    const studentPreviewAll: PreviewStudentItem[] = [];
    const backupStudentIdsSeen = new Set<number>();
    const backupStudentProfileIdsSeen = new Set<number>();
    const backupStudentCodesSeen = new Map<string, number>();

    let insertableStudents = 0;
    let duplicateStudents = 0;
    let nextSimStudentId = maxLiveStudentId + 1;

    for (const row of rawStudents) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        conflicts.push({ entity: 'student', backupId: null, label: 'رکورد دانش‌آموز نامعتبر', reason: 'ساختار ردیف students نامعتبر است.' });
        continue;
      }
      const oldId = toFinitePositiveInt(row.id) ?? 0;
      const oldProfileId = toFinitePositiveInt(row.profile_id);
      const oldClassId = toFinitePositiveInt(row.class_id);
      const studentCode = String(row.student_code ?? '').trim();
      const normCode = normalizeText(studentCode).toLowerCase();

      if (!oldId) {
        conflicts.push({ entity: 'student', backupId: String(row.id ?? ''), label: studentCode || 'دانش‌آموز', reason: 'شناسه (id) رکورد دانش‌آموز نامعتبر است.' });
        continue;
      }
      if (backupStudentIdsSeen.has(oldId)) {
        const reason = `شناسه رکورد students (#${oldId}) در فایل بکاپ تکراری است.`;
        conflicts.push({ entity: 'student', backupId: oldId, label: studentCode || `#${oldId}`, reason });
        studentPreviewAll.push({
          oldId, oldProfileId, oldClassId, username: '', fullName: '', studentCode, className: '', classGrade: null,
          action: 'conflict', mappedProfileId: null, mappedClassId: null, simulatedNewStudentId: null, reason,
        });
        continue;
      }
      backupStudentIdsSeen.add(oldId);

      // Foreign key check: profile_id must map to a valid student profile in backup
      if (!oldProfileId) {
        const reason = 'رکورد دانش‌آموز بدون profile_id معتبر است.';
        conflicts.push({ entity: 'student', backupId: oldId, label: `#${oldId}`, reason });
        studentPreviewAll.push({
          oldId, oldProfileId, oldClassId, username: '', fullName: '', studentCode, className: '', classGrade: null,
          action: 'conflict', mappedProfileId: null, mappedClassId: null, simulatedNewStudentId: null, reason,
        });
        continue;
      }
      if (backupTeacherIds.has(oldProfileId)) {
        const reason = `رکورد students (#${oldId}) به پروفایل معلم (#${oldProfileId}) ارجاع دارد و رد می‌شود.`;
        conflicts.push({ entity: 'student', backupId: oldId, label: `#${oldId}`, reason });
        studentPreviewAll.push({
          oldId, oldProfileId, oldClassId, username: '', fullName: '', studentCode, className: '', classGrade: null,
          action: 'conflict', mappedProfileId: null, mappedClassId: null, simulatedNewStudentId: null, reason,
        });
        continue;
      }
      const mappedProfile = profileIdMap.get(oldProfileId);
      if (!mappedProfile) {
        const reason = `ارجاع Foreign Key نامعتبر: پروفایل دانش‌آموزی #${oldProfileId} در بکاپ معتبر نیست یا وجود ندارد (رکورد یتیم).`;
        conflicts.push({ entity: 'student', backupId: oldId, label: studentCode || `#${oldId}`, reason });
        studentPreviewAll.push({
          oldId, oldProfileId, oldClassId, username: '', fullName: '', studentCode, className: '', classGrade: null,
          action: 'conflict', mappedProfileId: null, mappedClassId: null, simulatedNewStudentId: null, reason,
        });
        continue;
      }

      // Foreign key check: class_id must exist and be valid (strict requirement)
      if (!oldClassId) {
        const reason = `رکورد دانش‌آموز «${mappedProfile.username}» فاقد کلاس معتبر (class_id) است.`;
        conflicts.push({ entity: 'student', backupId: oldId, label: mappedProfile.username, reason });
        studentPreviewAll.push({
          oldId, oldProfileId, oldClassId, username: mappedProfile.username, fullName: mappedProfile.fullName,
          studentCode, className: '', classGrade: null,
          action: 'conflict', mappedProfileId: mappedProfile.mappedId, mappedClassId: null, simulatedNewStudentId: null, reason,
        });
        continue;
      }
      const mappedClass = classIdMap.get(oldClassId);
      if (!mappedClass) {
        const reason = `ارجاع Foreign Key نامعتبر: کلاس #${oldClassId} در بکاپ معتبر نیست یا وجود ندارد (رکورد یتیم).`;
        conflicts.push({ entity: 'student', backupId: oldId, label: mappedProfile.username, reason });
        studentPreviewAll.push({
          oldId, oldProfileId, oldClassId, username: mappedProfile.username, fullName: mappedProfile.fullName,
          studentCode, className: '', classGrade: null,
          action: 'conflict', mappedProfileId: mappedProfile.mappedId, mappedClassId: null, simulatedNewStudentId: null, reason,
        });
        continue;
      }

      // UNIQUE(profile_id) inside backup
      if (backupStudentProfileIdsSeen.has(oldProfileId)) {
        const reason = `برای پروفایل #${oldProfileId} (${mappedProfile.username}) بیش از یک رکورد در جدول students بکاپ وجود دارد.`;
        conflicts.push({ entity: 'student', backupId: oldId, label: mappedProfile.username, reason });
        studentPreviewAll.push({
          oldId, oldProfileId, oldClassId, username: mappedProfile.username, fullName: mappedProfile.fullName,
          studentCode, className: mappedClass.name, classGrade: mappedClass.grade,
          action: 'conflict', mappedProfileId: mappedProfile.mappedId, mappedClassId: mappedClass.mappedId, simulatedNewStudentId: null, reason,
        });
        continue;
      }
      backupStudentProfileIdsSeen.add(oldProfileId);

      // Check existing student record in live DB (when profile already existed)
      if (mappedProfile.action === 'duplicate') {
        const liveStudent = liveStudentByProfileId.get(mappedProfile.mappedId);
        if (liveStudent) {
          duplicateStudents++;
          if (liveStudent.class_id !== mappedClass.mappedId) {
            warnings.push(
              `دانش‌آموز «${mappedProfile.username}» در دیتابیس فعلی به کلاس #${liveStudent.class_id ?? 'نامشخص'} متصل است اما در بکاپ به «${mappedClass.name}» تعلق دارد (در ادغام جایگزین نمی‌شود).`
            );
          }
          studentPreviewAll.push({
            oldId, oldProfileId, oldClassId,
            username: mappedProfile.username, fullName: mappedProfile.fullName,
            studentCode, className: mappedClass.name, classGrade: mappedClass.grade,
            action: 'duplicate', mappedProfileId: mappedProfile.mappedId, mappedClassId: mappedClass.mappedId,
            simulatedNewStudentId: liveStudent.id,
            reason: `رکورد دانش‌آموزی موجود (#${liveStudent.id}) — بدون تغییر باقی می‌ماند`,
          });
          continue;
        }
      }

      // student_code conflict checks (within backup and against live DB)
      if (normCode) {
        if (backupStudentCodesSeen.has(normCode)) {
          const prevStId = backupStudentCodesSeen.get(normCode)!;
          const reason = `کد دانش‌آموزی «${studentCode}» بین رکوردهای #${prevStId} و #${oldId} در بکاپ تکراری است.`;
          conflicts.push({ entity: 'student', backupId: oldId, label: mappedProfile.username, reason });
          studentPreviewAll.push({
            oldId, oldProfileId, oldClassId,
            username: mappedProfile.username, fullName: mappedProfile.fullName,
            studentCode, className: mappedClass.name, classGrade: mappedClass.grade,
            action: 'conflict', mappedProfileId: mappedProfile.mappedId, mappedClassId: mappedClass.mappedId,
            simulatedNewStudentId: null, reason,
          });
          continue;
        }
        backupStudentCodesSeen.set(normCode, oldId);

        const liveCodeMatches = liveStudentCodeToIds.get(normCode) || [];
        const conflictingLive = liveCodeMatches.find((m) => m.profileId !== mappedProfile.mappedId);
        if (conflictingLive) {
          const reason = `کد دانش‌آموزی «${studentCode}» قبلاً برای دانش‌آموز دیگری (student #${conflictingLive.studentId}) ثبت شده است.`;
          conflicts.push({ entity: 'student', backupId: oldId, label: mappedProfile.username, reason });
          studentPreviewAll.push({
            oldId, oldProfileId, oldClassId,
            username: mappedProfile.username, fullName: mappedProfile.fullName,
            studentCode, className: mappedClass.name, classGrade: mappedClass.grade,
            action: 'conflict', mappedProfileId: mappedProfile.mappedId, mappedClassId: mappedClass.mappedId,
            simulatedNewStudentId: null, reason,
          });
          continue;
        }
      }

      const simStudentId = nextSimStudentId++;
      insertableStudents++;
      studentPreviewAll.push({
        oldId, oldProfileId, oldClassId,
        username: mappedProfile.username, fullName: mappedProfile.fullName,
        studentCode, className: mappedClass.name, classGrade: mappedClass.grade,
        action: 'insert', mappedProfileId: mappedProfile.mappedId, mappedClassId: mappedClass.mappedId,
        simulatedNewStudentId: simStudentId,
        reason: `دانش‌آموز جدید قابل درج (شناسه پیشنهادی #${simStudentId})`,
      });
    }

    // Warn about orphan student profiles (student profile in backup with no row in students)
    for (const [oldPid, mp] of profileIdMap.entries()) {
      if (!backupStudentProfileIdsSeen.has(oldPid)) {
        warnings.push(
          `پروفایل دانش‌آموزی «${mp.username}» (#${oldPid}) در بکاپ هیچ رکورد متناظری در جدول students ندارد.`
        );
      }
    }

    const totalRecordsToInsert =
      insertableClasses + insertableStudentProfiles + insertableStudents;

    return {
      dryRun: true,
      databaseModified: false,
      canProceedWhenApproved: schemaCompatible && conflicts.length === 0,
      archive: {
        fileName: params.originalName,
        sizeBytes,
        archiveSha256,
        databaseSha256,
        databaseSizeBytes: dbRaw.length,
        backupVersion: version,
        exportedAt,
        manifestPresent,
        manifestStatus,
        manifestWarnings,
        totalZipEntries: entries.length,
        ignoredTablesCount,
      },
      schemaCheck: {
        compatible: schemaCompatible,
        tables: {
          classes: classSchema,
          profiles: profileSchema,
          students: studentSchema,
        },
      },
      liveBaseline: {
        classesCount: liveClasses.length,
        teacherProfilesCount: liveTeacherCount,
        studentProfilesCount: liveStudentProfilesCount,
        studentsCount: liveStudents.length,
      },
      summary: {
        backupClassesTotal: rawClasses.length,
        backupProfilesTotal: rawProfiles.length,
        backupTeacherProfilesSkipped,
        backupStudentProfilesTotal,
        backupStudentsTotal: rawStudents.length,
        insertableClasses,
        duplicateClasses,
        insertableStudentProfiles,
        duplicateStudentProfiles,
        insertableStudents,
        duplicateStudents,
        conflictCount: conflicts.length,
        warningCount: warnings.length,
        totalRecordsToInsert,
      },
      idMappings: {
        classes: classIdMappings,
        profiles: profileIdMappings,
      },
      preview: {
        classes: classPreviewList,
        students: studentPreviewAll.slice(0, MAX_PREVIEW_ROWS),
        skippedTeachers,
        profilesTruncated: profilePreviewAll.length > MAX_PREVIEW_ROWS,
        studentsTruncated: studentPreviewAll.length > MAX_PREVIEW_ROWS,
      },
      conflicts,
      warnings,
    };
  } finally {
    if (fs.existsSync(isolatedWorkDir)) {
      fs.rmSync(isolatedWorkDir, { recursive: true, force: true });
    }
    if (shouldDeleteArchive && fs.existsSync(params.archiveFilePath)) {
      fs.rmSync(params.archiveFilePath, { force: true });
    }
  }
}
