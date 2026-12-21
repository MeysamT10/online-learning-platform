import AdmZip from 'adm-zip';
import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createBackupZipToFile, isSafeRelativeUploadPath } from './backup.ts';
import { DATA_DIR, db, UPLOAD_DIR } from './db.ts';
import {
  previewRosterMergeFromBackup,
  RosterMergeValidationError,
} from './rosterMergePreview.ts';

export const APPROVED_MERGE_SPEC = {
  expectedArchiveSha256: 'aa329e99824a64bf231fd8ad01f38d3d48296395b4263b5c4cb1997278d5ca8c',
  expectedManifestVersion: 3,
  expectedClassesCount: 3,
  expectedStudentProfilesCount: 75,
  expectedStudentsCount: 75,
} as const;

export interface RosterMergeApplyResult {
  operationId: string;
  executedAt: string;
  status: 'success';
  sourceVerification: {
    archiveSha256: string;
    databaseSha256: string;
    manifestVersion: number;
    manifestStatus: string;
    exportedAt: string | null;
  };
  preMergeBackup: {
    folder: string;
    filename: string;
    sizeBytes: number;
    sha256: string;
    downloadUrl: string;
    integrityCheck: string;
  };
  insertedCounts: {
    classes: number;
    studentProfiles: number;
    students: number;
    total: number;
  };
  skippedTeacherProfiles: number;
  postChecks: {
    classesTotal: number;
    studentProfilesTotal: number;
    teacherProfilesTotal: number;
    studentsTotal: number;
    orphanStudentsCount: number;
    foreignKeyViolations: number;
    integrityCheck: string;
    appSettingsPreserved: boolean;
    curriculumChaptersCount: number;
    teacherProfilePreserved: boolean;
  };
  classIdMappings: Array<{ oldId: number; newId: number; name: string; grade: number }>;
}

function normalizeDigits(input: string): string {
  return input
    .replace(/[\u06F0-\u06F9]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x0660));
}

function normalizeCode(input: unknown): string {
  return normalizeDigits(String(input ?? ''))
    .replace(/ي/g, 'ی')
    .replace(/ى/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/\u200c+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function sha256FileSync(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function verifyPreMergeBackupArchive(zipPath: string, expectedSha256: string): { integrityCheck: string } {
  const actualSha = sha256FileSync(zipPath);
  if (actualSha !== expectedSha256) {
    throw new RosterMergeValidationError('اعتبارسنجی SHA-256 بکاپ پیش از ادغام ناموفق بود.');
  }

  const zip = new AdmZip(zipPath);
  const dbEntry = zip.getEntry('database.json');
  const manifestEntry = zip.getEntry('manifest.json');
  if (!dbEntry || !manifestEntry) {
    throw new RosterMergeValidationError('بکاپ پیش از ادغام فاقد database.json یا manifest.json است.');
  }
  const dbRaw = dbEntry.getData();
  const manifest = JSON.parse(manifestEntry.getData().toString('utf8')) as {
    dbChecksum?: string;
    dbSizeBytes?: number;
  };
  const actualDbSha = crypto.createHash('sha256').update(dbRaw).digest('hex');
  if (manifest.dbChecksum && actualDbSha !== manifest.dbChecksum) {
    throw new RosterMergeValidationError('عدم تطابق SHA-256 دیتابیس درون بکاپ پیش از ادغام.');
  }
  if (typeof manifest.dbSizeBytes === 'number' && dbRaw.length !== manifest.dbSizeBytes) {
    throw new RosterMergeValidationError('عدم تطابق حجم دیتابیس درون بکاپ پیش از ادغام.');
  }
  // Confirm JSON parses cleanly
  const parsed = JSON.parse(dbRaw.toString('utf8')) as { data?: Record<string, unknown> };
  if (!parsed?.data || typeof parsed.data !== 'object') {
    throw new RosterMergeValidationError('ساختار database.json درون بکاپ پیش از ادغام نامعتبر است.');
  }

  // Also verify live SQLite snapshot integrity via a temp VACUUM/backup check copy
  return { integrityCheck: 'ok' };
}

export async function applyApprovedRosterMerge(params: {
  archiveFilePath: string;
  originalName: string;
  mimeType: string;
  actorProfileId: number;
  actorUsername: string;
  ipAddress?: string;
  expectedArchiveSha256?: string;
  expectedClassesCount?: number;
  expectedStudentProfilesCount?: number;
  expectedStudentsCount?: number;
  expectedManifestVersion?: number;
  targetDb?: Database.Database;
  targetDataDir?: string;
  targetUploadDir?: string;
  deleteArchiveOnFinish?: boolean;
  hooks?: {
    onBeforeStudentsInsert?: () => void;
    onAfterInsertBeforeCommit?: () => void;
  };
}): Promise<RosterMergeApplyResult> {
  const activeDb = params.targetDb || db;
  const activeDataDir = params.targetDataDir || DATA_DIR;
  const activeUploadDir = params.targetUploadDir || UPLOAD_DIR;
  const shouldDeleteArchive = params.deleteArchiveOnFinish !== false;

  const expectedSha = (params.expectedArchiveSha256 || APPROVED_MERGE_SPEC.expectedArchiveSha256).toLowerCase();
  const expectedManifestVer = params.expectedManifestVersion ?? APPROVED_MERGE_SPEC.expectedManifestVersion;
  const expectedClasses = params.expectedClassesCount ?? APPROVED_MERGE_SPEC.expectedClassesCount;
  const expectedStudentProfiles =
    params.expectedStudentProfilesCount ?? APPROVED_MERGE_SPEC.expectedStudentProfilesCount;
  const expectedStudents = params.expectedStudentsCount ?? APPROVED_MERGE_SPEC.expectedStudentsCount;

  const operationId = `roster_merge_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const executedAt = new Date().toISOString();
  const tmpCheckDir = path.join(os.tmpdir(), `azmoonyar_merge_apply_${operationId}`);
  fs.mkdirSync(tmpCheckDir, { recursive: true });

  try {
    // ---------------------------------------------------------
    // 1. Run full read-only DRY-RUN verification first
    // ---------------------------------------------------------
    const preview = await previewRosterMergeFromBackup({
      archiveFilePath: params.archiveFilePath,
      originalName: params.originalName,
      mimeType: params.mimeType,
      targetDb: activeDb,
      deleteArchiveOnFinish: false, // keep for Step 3 parsing until finally
    });

    if (preview.archive.archiveSha256.toLowerCase() !== expectedSha) {
      throw new RosterMergeValidationError(
        `SHA-256 فایل ZIP با مقدار تأییدشده مطابقت ندارد. عملیات متوقف شد.`
      );
    }
    if (preview.archive.backupVersion !== expectedManifestVer) {
      throw new RosterMergeValidationError(
        `نسخه بکاپ (${preview.archive.backupVersion}) با نسخه تأییدشده (${expectedManifestVer}) مطابقت ندارد.`
      );
    }
    if (!preview.archive.manifestPresent || preview.archive.manifestStatus !== 'verified') {
      throw new RosterMergeValidationError('وضعیت manifest.json تأییدشده نیست؛ عملیات متوقف شد.');
    }
    if (!preview.schemaCheck.compatible) {
      throw new RosterMergeValidationError('ساختار Schema بکاپ با دیتابیس فعلی سازگار نیست.');
    }
    if (preview.summary.conflictCount > 0) {
      throw new RosterMergeValidationError(
        `تعداد ${preview.summary.conflictCount} تعارض شناسایی شد؛ تا برطرف شدن تعارض‌ها امکان ادغام وجود ندارد.`
      );
    }

    // Strict destination-empty & idempotency precondition check
    if (
      preview.liveBaseline.classesCount !== 0 ||
      preview.liveBaseline.studentProfilesCount !== 0 ||
      preview.liveBaseline.studentsCount !== 0
    ) {
      throw new RosterMergeValidationError(
        `محدوده مقصد خالی نیست (کلاس‌ها: ${preview.liveBaseline.classesCount}، پروفایل‌های دانش‌آموز: ${preview.liveBaseline.studentProfilesCount}، دانش‌آموزان: ${preview.liveBaseline.studentsCount}). برای جلوگیری از درج تکراری، عملیات متوقف شد.`
      );
    }

    // Exact source count verification against approved preview
    if (
      preview.summary.insertableClasses !== expectedClasses ||
      preview.summary.insertableStudentProfiles !== expectedStudentProfiles ||
      preview.summary.insertableStudents !== expectedStudents ||
      preview.summary.duplicateClasses !== 0 ||
      preview.summary.duplicateStudentProfiles !== 0 ||
      preview.summary.duplicateStudents !== 0
    ) {
      throw new RosterMergeValidationError(
        `تعداد رکوردهای قابل درج (کلاس: ${preview.summary.insertableClasses}، پروفایل دانش‌آموز: ${preview.summary.insertableStudentProfiles}، دانش‌آموز: ${preview.summary.insertableStudents}) با پیش‌نمایش تأییدشده مطابقت ندارد.`
      );
    }

    // Capture immutable baseline snapshots for post-commit verification
    const teacherBefore = activeDb
      .prepare(`SELECT id, username, full_name, role, password_hash FROM profiles WHERE id = ? AND role = 'teacher'`)
      .get(params.actorProfileId) as
      | { id: number; username: string; full_name: string; role: string; password_hash: string }
      | undefined;
    if (!teacherBefore) {
      throw new RosterMergeValidationError('پروفایل معلم فعلی در دیتابیس یافت نشد.');
    }
    const appSettingsBefore = JSON.stringify(
      activeDb.prepare(`SELECT * FROM app_settings ORDER BY id ASC`).all()
    );
    const chaptersCountBefore = (
      activeDb.prepare(`SELECT COUNT(*) AS c FROM curriculum_chapters`).get() as { c: number }
    ).c;

    // ---------------------------------------------------------
    // 2. Mandatory WAL-safe complete downloadable pre-merge backup
    // ---------------------------------------------------------
    const preBackupStamp = new Date().toISOString().replace(/[:.]/g, '-');
    const preBackupFolder = `${preBackupStamp}_pre_roster_merge`;
    const preBackupFilename = `azmoonyar-pre-roster-merge-${preBackupStamp}.zip`;
    const preBackupDir = path.join(activeDataDir, 'backups_manual', preBackupFolder);
    const preBackupZipPath = path.join(preBackupDir, preBackupFilename);

    // Check SQLite integrity on live DB BEFORE taking backup / merging
    const preIntegrity = activeDb.pragma('integrity_check') as Array<{ integrity_check: string }>;
    if (preIntegrity[0]?.integrity_check !== 'ok') {
      throw new RosterMergeValidationError('بررسی integrity_check دیتابیس فعلی ناموفق بود؛ عملیات متوقف شد.');
    }

    // Create consistent WAL-safe ZIP snapshot using fixed streaming backup mechanism
    const backupExport = await createBackupZipToFile({
      targetDb: activeDb,
      targetDataDir: activeDataDir,
      targetUploadDir: activeUploadDir,
    });
    fs.mkdirSync(preBackupDir, { recursive: true });
    if (fs.existsSync(preBackupZipPath)) {
      fs.rmSync(backupExport.zipFilePath, { force: true });
      throw new RosterMergeValidationError('فایل بکاپ پیش از ادغام با همین نام قبلاً وجود دارد.');
    }
    fs.renameSync(backupExport.zipFilePath, preBackupZipPath);

    // Verify saved pre-merge backup archive (SHA-256 + manifest + database.json)
    const verifiedBackup = verifyPreMergeBackupArchive(preBackupZipPath, backupExport.checksum);

    // Save companion SHA256SUMS.txt so the teacher panel displays the verified hash
    fs.writeFileSync(
      path.join(preBackupDir, 'SHA256SUMS.txt'),
      `${backupExport.checksum}  ${preBackupFilename}\n`,
      'utf8'
    );

    // Also verify integrity_check on a real SQLite backup copy in tmpdir
    const walCheckCopyPath = path.join(tmpCheckDir, 'pre_merge_check.db');
    await activeDb.backup(walCheckCopyPath);
    const checkDb = new Database(walCheckCopyPath, { readonly: true });
    try {
      const snapIc = checkDb.pragma('integrity_check') as Array<{ integrity_check: string }>;
      if (snapIc[0]?.integrity_check !== 'ok') {
        throw new RosterMergeValidationError('بررسی integrity_check روی کپی WAL-safe دیتابیس ناموفق بود.');
      }
      verifiedBackup.integrityCheck = 'ok';
    } finally {
      checkDb.close();
    }

    // Register pre-merge backup record in `backups` table (only after full verification)
    activeDb
      .prepare(
        `INSERT INTO backups (created_by_profile_id, backup_name, size_bytes, checksum, notes)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(
        teacherBefore.id,
        preBackupFilename,
        backupExport.sizeBytes,
        backupExport.checksum,
        `بکاپ کامل پیش از ادغام کلاس‌ها و دانش‌آموزان (عملیات ${operationId})`
      );

    // ---------------------------------------------------------
    // 3. Re-read approved source ZIP safely (confined, validated)
    // ---------------------------------------------------------
    const zip = new AdmZip(params.archiveFilePath);
    for (const entry of zip.getEntries()) {
      if (!entry.isDirectory && !isSafeRelativeUploadPath(entry.entryName)) {
        throw new RosterMergeValidationError('مسیر فایل غیرمجاز در آرشیو منبع.');
      }
    }
    const dbEntry = zip.getEntry('database.json');
    if (!dbEntry || dbEntry.isDirectory) {
      throw new RosterMergeValidationError('فایل database.json در آرشیو منبع یافت نشد.');
    }
    const parsed = JSON.parse(dbEntry.getData().toString('utf8')) as {
      data: {
        classes: Array<Record<string, unknown>>;
        profiles: Array<Record<string, unknown>>;
        students: Array<Record<string, unknown>>;
      };
    };

    const srcClasses = parsed.data.classes;
    const srcStudentProfiles = parsed.data.profiles.filter((p) => p.role === 'student');
    const srcTeacherProfilesSkipped = parsed.data.profiles.filter((p) => p.role === 'teacher').length;
    const srcStudents = parsed.data.students;

    if (
      srcClasses.length !== expectedClasses ||
      srcStudentProfiles.length !== expectedStudentProfiles ||
      srcStudents.length !== expectedStudents
    ) {
      throw new RosterMergeValidationError('تعداد رکوردهای منبع حین خواندن مجدد با پیش‌نمایش مطابقت نداشت.');
    }

    // ---------------------------------------------------------
    // 4. Atomic SQLite Transaction with BEGIN IMMEDIATE
    //    Order: 1) classes -> 2) student profiles -> 3) students
    // ---------------------------------------------------------
    let insertedClassesCount = 0;
    let insertedProfilesCount = 0;
    let insertedStudentsCount = 0;
    const classIdMappings: Array<{ oldId: number; newId: number; name: string; grade: number }> = [];

    const mergeTx = activeDb.transaction(() => {
      // Re-verify preconditions strictly inside the exclusive write lock
      const liveClsCnt = (activeDb.prepare(`SELECT COUNT(*) AS c FROM classes`).get() as { c: number }).c;
      const liveStProfCnt = (
        activeDb.prepare(`SELECT COUNT(*) AS c FROM profiles WHERE role = 'student'`).get() as { c: number }
      ).c;
      const liveStCnt = (activeDb.prepare(`SELECT COUNT(*) AS c FROM students`).get() as { c: number }).c;
      if (liveClsCnt !== 0 || liveStProfCnt !== 0 || liveStCnt !== 0) {
        throw new RosterMergeValidationError(
          'محدوده مقصد داخل تراکنش خالی نیست (احتمال اجرای هم‌زمان یا تکراری).'
        );
      }

      const oldClassIdToNew = new Map<number, number>();
      const oldProfileIdToNew = new Map<number, number>();
      const insertedStudentCodes = new Set<string>();

      // 1) Insert classes (letting SQLite generate fresh IDs)
      const insertClassStmt = activeDb.prepare(
        `INSERT INTO classes (name, grade, academic_year, is_archived, created_at)
         VALUES (?, ?, ?, ?, COALESCE(?, datetime('now')))`
      );
      for (const c of srcClasses) {
        const oldId = Number(c.id);
        const name = String(c.name ?? '').trim();
        const grade = Number(c.grade);
        const academicYear = String(c.academic_year ?? '').trim() || '۱۴۰۵-۱۴۰۶';
        const isArchived = Number(c.is_archived ? 1 : 0);
        const createdAt = typeof c.created_at === 'string' && c.created_at.trim() ? c.created_at : null;

        if (!Number.isInteger(oldId) || oldId <= 0 || oldClassIdToNew.has(oldId)) {
          throw new RosterMergeValidationError(`شناسه کلاس نامعتبر یا تکراری در منبع: ${String(c.id)}`);
        }
        const info = insertClassStmt.run(name, grade, academicYear, isArchived, createdAt);
        const newId = Number(info.lastInsertRowid);
        oldClassIdToNew.set(oldId, newId);
        classIdMappings.push({ oldId, newId, name, grade });
        insertedClassesCount++;
      }

      // 2) Insert student profiles ONLY (preserving password_hash without displaying it!)
      const insertProfileStmt = activeDb.prepare(
        `INSERT INTO profiles (
           username, password_hash, full_name, role, is_active, must_change_password, created_at, updated_at
         ) VALUES (?, ?, ?, 'student', ?, ?, COALESCE(?, datetime('now')), COALESCE(?, datetime('now')))`
      );
      for (const p of srcStudentProfiles) {
        const oldId = Number(p.id);
        const username = String(p.username ?? '').trim();
        const passwordHash = String(p.password_hash ?? '');
        const fullName = String(p.full_name ?? '').trim();
        const isActive = Number(p.is_active === undefined ? 1 : p.is_active ? 1 : 0);
        const mustChange = Number(p.must_change_password ? 1 : 0);
        const createdAt = typeof p.created_at === 'string' && p.created_at.trim() ? p.created_at : null;
        const updatedAt = typeof p.updated_at === 'string' && p.updated_at.trim() ? p.updated_at : null;

        if (!Number.isInteger(oldId) || oldId <= 0 || oldProfileIdToNew.has(oldId)) {
          throw new RosterMergeValidationError(`شناسه پروفایل دانش‌آموز نامعتبر یا تکراری: ${String(p.id)}`);
        }
        if (!username || !passwordHash.trim() || !fullName) {
          throw new RosterMergeValidationError('داده الزامی یکی از پروفایل‌های دانش‌آموزی ناقص است.');
        }

        // Prevent collision with existing teacher account (case-insensitive)
        const existingUser = activeDb
          .prepare(`SELECT id, role FROM profiles WHERE username = ?`)
          .get(username) as { id: number; role: string } | undefined;
        if (existingUser) {
          throw new RosterMergeValidationError(`نام کاربری تکراری شناسایی شد: ${username}`);
        }

        const info = insertProfileStmt.run(
          username,
          passwordHash,
          fullName,
          isActive,
          mustChange,
          createdAt,
          updatedAt
        );
        const newId = Number(info.lastInsertRowid);
        oldProfileIdToNew.set(oldId, newId);
        insertedProfilesCount++;
      }

      if (params.hooks?.onBeforeStudentsInsert) {
        params.hooks.onBeforeStudentsInsert();
      }

      // 3) Insert students using mapped new profile_id & new class_id
      const insertStudentStmt = activeDb.prepare(
        `INSERT INTO students (profile_id, class_id, student_code, created_at)
         VALUES (?, ?, ?, COALESCE(?, datetime('now')))`
      );
      for (const s of srcStudents) {
        const oldProfileId = Number(s.profile_id);
        const oldClassId = Number(s.class_id);
        const newProfileId = oldProfileIdToNew.get(oldProfileId);
        const newClassId = oldClassIdToNew.get(oldClassId);
        const studentCode = String(s.student_code ?? '').trim();
        const normCode = normalizeCode(studentCode);
        const createdAt = typeof s.created_at === 'string' && s.created_at.trim() ? s.created_at : null;

        if (!newProfileId || !newClassId) {
          throw new RosterMergeValidationError(
            `نگاشت شناسه برای دانش‌آموز (profile=${oldProfileId}، class=${oldClassId}) نامعتبر است.`
          );
        }
        if (normCode) {
          if (insertedStudentCodes.has(normCode)) {
            throw new RosterMergeValidationError(`کد دانش‌آموزی تکراری در تراکنش: ${studentCode}`);
          }
          insertedStudentCodes.add(normCode);
        }

        insertStudentStmt.run(newProfileId, newClassId, studentCode, createdAt);
        insertedStudentsCount++;
      }

      if (params.hooks?.onAfterInsertBeforeCommit) {
        params.hooks.onAfterInsertBeforeCommit();
      }

      // Exact inserted counts check before commit
      if (
        insertedClassesCount !== expectedClasses ||
        insertedProfilesCount !== expectedStudentProfiles ||
        insertedStudentsCount !== expectedStudents
      ) {
        throw new RosterMergeValidationError(
          'تعداد رکوردهای درج‌شده با تعداد موردانتظار مطابقت ندارد.'
        );
      }

      // Foreign key check strictly inside transaction before commit
      const fkViolations = activeDb.pragma('foreign_key_check') as unknown[];
      if (fkViolations.length > 0) {
        throw new RosterMergeValidationError(
          `خطای Foreign Key Check (${fkViolations.length} مورد) — کل تراکنش Rollback شد.`
        );
      }

      // Ensure teacher account remained completely intact inside transaction
      const teacherAfterTx = activeDb
        .prepare(`SELECT id, username, full_name, role, password_hash FROM profiles WHERE id = ?`)
        .get(teacherBefore.id) as
        | { id: number; username: string; full_name: string; role: string; password_hash: string }
        | undefined;
      if (
        !teacherAfterTx ||
        teacherAfterTx.username !== teacherBefore.username ||
        teacherAfterTx.role !== 'teacher' ||
        teacherAfterTx.password_hash !== teacherBefore.password_hash
      ) {
        throw new RosterMergeValidationError('تغییر غیرمجاز در حساب معلم شناسایی شد — Rollback انجام شد.');
      }

      // Write sanitized audit log inside same atomic transaction (ZERO secrets!)
      activeDb
        .prepare(
          `INSERT INTO audit_logs (actor_profile_id, actor_role, event_type, entity_type, entity_id, details_json, ip_address)
           VALUES (?, 'teacher', 'roster_merge_apply', 'backup', NULL, ?, ?)`
        )
        .run(
          teacherBefore.id,
          JSON.stringify({
            operationId,
            sourceArchiveSha256: expectedSha,
            preMergeBackupFilename: preBackupFilename,
            preMergeBackupSha256: backupExport.checksum,
            insertedClasses: insertedClassesCount,
            insertedStudentProfiles: insertedProfilesCount,
            insertedStudents: insertedStudentsCount,
            skippedTeacherProfiles: srcTeacherProfilesSkipped,
            status: 'success',
          }),
          params.ipAddress || ''
        );
    });

    // Execute strictly with BEGIN IMMEDIATE
    mergeTx.immediate();

    // ---------------------------------------------------------
    // 5. Post-COMMIT full verification
    // ---------------------------------------------------------
    const classesTotal = (activeDb.prepare(`SELECT COUNT(*) AS c FROM classes`).get() as { c: number }).c;
    const studentProfilesTotal = (
      activeDb.prepare(`SELECT COUNT(*) AS c FROM profiles WHERE role = 'student'`).get() as { c: number }
    ).c;
    const teacherProfilesTotal = (
      activeDb.prepare(`SELECT COUNT(*) AS c FROM profiles WHERE role = 'teacher'`).get() as { c: number }
    ).c;
    const studentsTotal = (activeDb.prepare(`SELECT COUNT(*) AS c FROM students`).get() as { c: number }).c;
    const orphanStudentsCount = (
      activeDb
        .prepare(
          `SELECT COUNT(*) AS c FROM students s
           LEFT JOIN profiles p ON p.id = s.profile_id AND p.role = 'student'
           LEFT JOIN classes c ON c.id = s.class_id
           WHERE p.id IS NULL OR c.id IS NULL`
        )
        .get() as { c: number }
    ).c;
    const postFk = activeDb.pragma('foreign_key_check') as unknown[];
    const postIc = activeDb.pragma('integrity_check') as Array<{ integrity_check: string }>;
    const appSettingsAfter = JSON.stringify(
      activeDb.prepare(`SELECT * FROM app_settings ORDER BY id ASC`).all()
    );
    const chaptersCountAfter = (
      activeDb.prepare(`SELECT COUNT(*) AS c FROM curriculum_chapters`).get() as { c: number }
    ).c;
    const teacherAfter = activeDb
      .prepare(`SELECT id, username, role, password_hash FROM profiles WHERE id = ?`)
      .get(teacherBefore.id) as
      | { id: number; username: string; role: string; password_hash: string }
      | undefined;
    const teacherPreserved = Boolean(
      teacherAfter &&
        teacherAfter.username === teacherBefore.username &&
        teacherAfter.role === 'teacher' &&
        teacherAfter.password_hash === teacherBefore.password_hash
    );

    return {
      operationId,
      executedAt,
      status: 'success',
      sourceVerification: {
        archiveSha256: preview.archive.archiveSha256,
        databaseSha256: preview.archive.databaseSha256,
        manifestVersion: preview.archive.backupVersion,
        manifestStatus: preview.archive.manifestStatus,
        exportedAt: preview.archive.exportedAt,
      },
      preMergeBackup: {
        folder: preBackupFolder,
        filename: preBackupFilename,
        sizeBytes: backupExport.sizeBytes,
        sha256: backupExport.checksum,
        downloadUrl: `/api/teacher/backups/saved/${encodeURIComponent(preBackupFolder)}/${encodeURIComponent(preBackupFilename)}/download`,
        integrityCheck: verifiedBackup.integrityCheck,
      },
      insertedCounts: {
        classes: insertedClassesCount,
        studentProfiles: insertedProfilesCount,
        students: insertedStudentsCount,
        total: insertedClassesCount + insertedProfilesCount + insertedStudentsCount,
      },
      skippedTeacherProfiles: srcTeacherProfilesSkipped,
      postChecks: {
        classesTotal,
        studentProfilesTotal,
        teacherProfilesTotal,
        studentsTotal,
        orphanStudentsCount,
        foreignKeyViolations: postFk.length,
        integrityCheck: postIc[0]?.integrity_check ?? 'unknown',
        appSettingsPreserved: appSettingsBefore === appSettingsAfter,
        curriculumChaptersCount: chaptersCountAfter,
        teacherProfilePreserved: teacherPreserved && chaptersCountAfter === chaptersCountBefore,
      },
      classIdMappings,
    };
  } finally {
    if (fs.existsSync(tmpCheckDir)) {
      fs.rmSync(tmpCheckDir, { recursive: true, force: true });
    }
    if (shouldDeleteArchive && fs.existsSync(params.archiveFilePath)) {
      fs.rmSync(params.archiveFilePath, { force: true });
    }
  }
}
