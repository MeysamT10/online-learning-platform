import AdmZip from 'adm-zip';
import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  BACKUP_TABLE_COLUMNS,
  createBackupZipToFile,
  executeBackupRestore,
} from './backup.ts';
import { DATA_DIR, DB_PATH, initializeDatabase, UPLOAD_DIR } from './db.ts';

const SAFE_ID_RE = /^[a-zA-Z0-9._-]+$/;
const DEFAULT_INTERVAL_MINUTES = Number(process.env.AUTO_BACKUP_INTERVAL_MINUTES || 360); // 6 hours
const DEFAULT_RETENTION_COUNT = Math.max(2, Number(process.env.AUTO_BACKUP_RETENTION_COUNT || 10));
const MIN_STARTUP_GAP_MS = 60 * 60 * 1000; // 1 hour

export interface AutoBackupValidationDetails {
  zipIntegrityOk: boolean;
  manifestVerified: boolean;
  dbChecksumMatched: boolean;
  uploadsChecksumMatched: boolean;
  sqliteSnapshotIntegrityOk: boolean;
  isolatedRestoreTested: boolean;
  isolatedRestoreOk: boolean;
  integrityCheck: string;
  foreignKeyViolations: number;
  checkedAt: string;
  errorMessage?: string;
}

export interface AutoBackupMetadata {
  id: string;
  folder: string;
  zipFilename: string;
  createdAt: string;
  sizeBytes: number;
  sha256: string;
  dbChecksum: string;
  uploadFileCount: number;
  tableCount: number;
  totalRows: number;
  source: 'scheduled' | 'manual_trigger' | 'startup';
  validationStatus: 'verified' | 'failed';
  validation: AutoBackupValidationDetails;
}

export interface AutoBackupStatusReport {
  enabled: boolean;
  intervalMinutes: number;
  retentionCount: number;
  isRunning: boolean;
  ephemeralStorageWarning: boolean;
  backupRootDir: string;
  latestVerifiedBackup: AutoBackupMetadata | null;
  backups: AutoBackupMetadata[];
}

function getAutoBackupRoot(dataDir: string = DATA_DIR): string {
  return path.join(dataDir, 'backups_auto');
}

function isSafeSegment(seg: string): boolean {
  return Boolean(seg && SAFE_ID_RE.test(seg) && seg !== '.' && seg !== '..' && !seg.includes('..'));
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function sha256Buf(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function readBackupMeta(folderPath: string): AutoBackupMetadata | null {
  const metaPath = path.join(folderPath, 'meta.json');
  if (!fs.existsSync(metaPath) || fs.lstatSync(metaPath).isSymbolicLink()) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as AutoBackupMetadata;
    if (!parsed?.id || !parsed?.zipFilename || !isSafeSegment(parsed.id) || !isSafeSegment(parsed.zipFilename)) {
      return null;
    }
    const zipPath = path.resolve(folderPath, parsed.zipFilename);
    if (!zipPath.startsWith(folderPath + path.sep) || !fs.existsSync(zipPath)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function listAutoBackups(opts?: { dataDir?: string }): AutoBackupMetadata[] {
  const root = getAutoBackupRoot(opts?.dataDir || DATA_DIR);
  if (!fs.existsSync(root)) return [];

  const list: AutoBackupMetadata[] = [];
  for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
    if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
    if (!isSafeSegment(ent.name)) continue;
    const folderPath = path.resolve(root, ent.name);
    if (!folderPath.startsWith(root + path.sep)) continue;
    const meta = readBackupMeta(folderPath);
    if (meta) list.push(meta);
  }
  list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return list;
}

export function resolveAutoBackupZipPath(
  backupId: string,
  opts?: { dataDir?: string }
): { zipPath: string; filename: string; meta: AutoBackupMetadata } | null {
  if (!isSafeSegment(backupId)) return null;
  const root = path.resolve(getAutoBackupRoot(opts?.dataDir || DATA_DIR));
  const folderPath = path.resolve(root, backupId);
  if (!folderPath.startsWith(root + path.sep) || !fs.existsSync(folderPath)) return null;
  const lstat = fs.lstatSync(folderPath);
  if (!lstat.isDirectory() || lstat.isSymbolicLink()) return null;
  const meta = readBackupMeta(folderPath);
  if (!meta) return null;
  const zipPath = path.resolve(folderPath, meta.zipFilename);
  if (!zipPath.startsWith(folderPath + path.sep) || !fs.existsSync(zipPath)) return null;
  const zStat = fs.lstatSync(zipPath);
  if (!zStat.isFile() || zStat.isSymbolicLink()) return null;
  return { zipPath, filename: meta.zipFilename, meta };
}

/**
 * Isolated restore verification: extracts and restores the backup ZIP strictly into
 * a disposable SQLite DB + uploads folder inside os.tmpdir(). Never touches live DB.
 */
export async function verifyBackupZipIsolated(params: {
  zipPath: string;
  zipFilename: string;
  expectedSha256?: string;
  teacherUsername?: string;
}): Promise<AutoBackupValidationDetails> {
  const checkedAt = new Date().toISOString();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'azmoonyar_auto_verify_'));

  try {
    if (!fs.existsSync(params.zipPath)) {
      throw new Error('فایل ZIP بکاپ یافت نشد.');
    }
    if (params.expectedSha256) {
      const actual = sha256File(params.zipPath);
      if (actual !== params.expectedSha256) {
        throw new Error('عدم تطابق SHA-256 فایل ZIP بکاپ.');
      }
    }

    const zip = new AdmZip(params.zipPath);
    const manifestEntry = zip.getEntry('manifest.json');
    const dbEntry = zip.getEntry('database.json');
    if (!manifestEntry || !dbEntry || manifestEntry.isDirectory || dbEntry.isDirectory) {
      throw new Error('بسته ZIP فاقد database.json یا manifest.json معتبر است.');
    }

    const manifest = JSON.parse(manifestEntry.getData().toString('utf8')) as {
      format?: string;
      version?: number;
      dbChecksum?: string;
      dbSizeBytes?: number;
      fileCount?: number;
      filesManifest?: Record<string, { sizeBytes: number; sha256: string }>;
    };
    const dbRaw = dbEntry.getData();
    const dbChecksumMatched =
      Boolean(manifest.dbChecksum) &&
      sha256Buf(dbRaw) === manifest.dbChecksum &&
      (typeof manifest.dbSizeBytes !== 'number' || manifest.dbSizeBytes === dbRaw.length);
    if (!dbChecksumMatched) {
      throw new Error('عدم تطابق SHA-256 یا حجم database.json با manifest.json.');
    }

    const uploadEntries = zip.getEntries().filter((e) => !e.isDirectory && e.entryName.startsWith('uploads/'));
    if (typeof manifest.fileCount === 'number' && uploadEntries.length !== manifest.fileCount) {
      throw new Error('عدم تطابق تعداد فایل‌های آپلودی با manifest.json.');
    }
    if (manifest.filesManifest) {
      for (const ue of uploadEntries) {
        const rel = ue.entryName.slice('uploads/'.length);
        const expectedMeta = manifest.filesManifest[rel];
        const data = ue.getData();
        if (!expectedMeta || data.length !== expectedMeta.sizeBytes || sha256Buf(data) !== expectedMeta.sha256) {
          throw new Error(`عدم تطابق یکپارچگی فایل آپلودی: ${rel}`);
        }
      }
    }

    // Read teacher username safely inside the backup itself (never exposed!)
    const dbJson = JSON.parse(dbRaw.toString('utf8')) as {
      data?: { profiles?: Array<{ role?: string; username?: string }> };
    };
    const backupTeacher = (dbJson.data?.profiles || []).find((p) => p?.role === 'teacher');
    const restoreUsername = params.teacherUsername || String(backupTeacher?.username || '');

    // Perform real isolated restore into temporary SQLite DB + temp uploads dir
    const tmpData = path.join(tmpRoot, 'data');
    const tmpUploads = path.join(tmpRoot, 'uploads');
    fs.mkdirSync(tmpData, { recursive: true });
    fs.mkdirSync(tmpUploads, { recursive: true });

    const tmpDb = new Database(path.join(tmpData, 'isolated_verify.db'));
    tmpDb.pragma('journal_mode = WAL');
    initializeDatabase(tmpDb);
    try {
      await executeBackupRestore({
        archiveFilePath: params.zipPath,
        originalName: params.zipFilename,
        mimeType: 'application/zip',
        currentUsername: restoreUsername,
        deleteArchiveOnFinish: false,
        targetDb: tmpDb,
        targetDataDir: tmpData,
        targetUploadDir: tmpUploads,
      });

      const icRows = tmpDb.pragma('integrity_check') as Array<{ integrity_check: string }>;
      const integrityCheck = icRows[0]?.integrity_check ?? 'unknown';
      const fkViolations = (tmpDb.pragma('foreign_key_check') as unknown[]).length;
      if (integrityCheck !== 'ok' || fkViolations > 0) {
        throw new Error(`بررسی سلامت دیتابیس بازیابی‌شده ناموفق بود (integrity=${integrityCheck}, fk=${fkViolations}).`);
      }

      return {
        zipIntegrityOk: true,
        manifestVerified: true,
        dbChecksumMatched: true,
        uploadsChecksumMatched: true,
        sqliteSnapshotIntegrityOk: true,
        isolatedRestoreTested: true,
        isolatedRestoreOk: true,
        integrityCheck,
        foreignKeyViolations: fkViolations,
        checkedAt,
      };
    } finally {
      tmpDb.close();
    }
  } catch (err) {
    return {
      zipIntegrityOk: false,
      manifestVerified: false,
      dbChecksumMatched: false,
      uploadsChecksumMatched: false,
      sqliteSnapshotIntegrityOk: false,
      isolatedRestoreTested: true,
      isolatedRestoreOk: false,
      integrityCheck: 'failed',
      foreignKeyViolations: -1,
      checkedAt,
      errorMessage: err instanceof Error ? err.message : 'خطای نامشخص در اعتبارسنجی بکاپ',
    };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

/**
 * Deletes only older backups beyond `retentionCount`, while STRICTLY protecting
 * the last remaining verified healthy backup from deletion. Never touches backups_manual/.
 */
export function pruneOldAutoBackups(opts?: { dataDir?: string; retentionCount?: number }): number {
  const dataDir = opts?.dataDir || DATA_DIR;
  const retentionCount = Math.max(1, opts?.retentionCount ?? DEFAULT_RETENTION_COUNT);
  const root = path.resolve(getAutoBackupRoot(dataDir));
  const all = listAutoBackups({ dataDir });
  if (all.length <= retentionCount) return 0;

  const verifiedList = all.filter((b) => b.validationStatus === 'verified');
  const protectedId = verifiedList[0]?.id || null; // ALWAYS keep the newest verified healthy backup

  const toRemove = all.slice(retentionCount);
  let removed = 0;
  for (const item of toRemove) {
    if (protectedId && item.id === protectedId) continue;
    // Never delete the only remaining verified backup even if retention logic hits edge case
    if (item.validationStatus === 'verified') {
      const remainingVerified = listAutoBackups({ dataDir }).filter(
        (b) => b.validationStatus === 'verified' && b.id !== item.id
      );
      if (remainingVerified.length === 0) continue;
    }
    const folderPath = path.resolve(root, item.folder);
    if (folderPath.startsWith(root + path.sep) && fs.existsSync(folderPath)) {
      fs.rmSync(folderPath, { recursive: true, force: true });
      removed++;
    }
  }
  return removed;
}

let backupInProgress = false;
let schedulerTimer: NodeJS.Timeout | null = null;
let startupTimer: NodeJS.Timeout | null = null;

export function isAutoBackupRunning(): boolean {
  return backupInProgress;
}

/**
 * Creates a complete WAL-safe automated backup WITHOUT mutating the live DB schema,
 * tables, or records. Reads strictly through a readonly connection + SQLite Online Backup API.
 */
export async function runAutomatedBackup(opts?: {
  source?: 'scheduled' | 'manual_trigger' | 'startup';
  sourceDbPath?: string;
  targetDataDir?: string;
  targetUploadDir?: string;
  retentionCount?: number;
}): Promise<AutoBackupMetadata> {
  if (backupInProgress) {
    throw new Error('یک عملیات بکاپ خودکار هم‌اکنون در حال اجرا است.');
  }

  backupInProgress = true;
  const source = opts?.source || 'manual_trigger';
  const sourceDbPath = opts?.sourceDbPath || DB_PATH;
  const targetDataDir = opts?.targetDataDir || DATA_DIR;
  const targetUploadDir = opts?.targetUploadDir || UPLOAD_DIR;

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const id = `auto_${stamp}_${crypto.randomBytes(3).toString('hex')}`;
  const root = getAutoBackupRoot(targetDataDir);
  const folderPath = path.join(root, id);
  const zipFilename = `azmoonyar-auto-${stamp}.zip`;
  const zipPath = path.join(folderPath, zipFilename);

  const tmpSnapDir = fs.mkdtempSync(path.join(os.tmpdir(), 'azmoonyar_auto_snap_'));
  const onlineSnapPath = path.join(tmpSnapDir, 'online_wal_snapshot.db');
  let roSourceDb: Database.Database | null = null;

  try {
    // 1. Open live DB strictly read-only so zero writes ever hit data/azmoonyar.db
    roSourceDb = new Database(sourceDbPath, { readonly: true, fileMustExist: true });

    // 2. Consistent WAL-safe snapshot using official SQLite Online Backup API
    await roSourceDb.backup(onlineSnapPath);
    roSourceDb.close();
    roSourceDb = null;

    // 3. Verify integrity of the WAL-safe online snapshot before exporting ZIP
    const snapDb = new Database(onlineSnapPath, { readonly: true });
    let zipExport: Awaited<ReturnType<typeof createBackupZipToFile>>;
    let totalRows = 0;
    try {
      const snapIc = snapDb.pragma('integrity_check') as Array<{ integrity_check: string }>;
      if (snapIc[0]?.integrity_check !== 'ok') {
        throw new Error(`سلامت اسنپ‌شات SQLite WAL تایید نشد (${snapIc[0]?.integrity_check}).`);
      }

      // Build Restore-compatible v3 ZIP (23 data tables + manifest.json + ALL upload files)
      zipExport = await createBackupZipToFile({
        targetDb: snapDb,
        targetDataDir,
        targetUploadDir,
      });
      totalRows = Object.values(zipExport.tableCounts).reduce((a, b) => a + b, 0);
    } finally {
      snapDb.close();
    }

    // 4. Move completed ZIP to backups_auto/<id>/ & write SHA256SUMS.txt
    fs.mkdirSync(folderPath, { recursive: true });
    fs.renameSync(zipExport.zipFilePath, zipPath);
    fs.writeFileSync(
      path.join(folderPath, 'SHA256SUMS.txt'),
      `${zipExport.checksum}  ${zipFilename}\n`,
      'utf8'
    );

    // 5. Run full isolated temporary-DB restore test on the newly generated archive
    const validation = await verifyBackupZipIsolated({
      zipPath,
      zipFilename,
      expectedSha256: zipExport.checksum,
    });

    const meta: AutoBackupMetadata = {
      id,
      folder: id,
      zipFilename,
      createdAt: new Date().toISOString(),
      sizeBytes: zipExport.sizeBytes,
      sha256: zipExport.checksum,
      dbChecksum: zipExport.dbChecksum,
      uploadFileCount: zipExport.fileCount,
      tableCount: Object.keys(BACKUP_TABLE_COLUMNS).length,
      totalRows,
      source,
      validationStatus: validation.isolatedRestoreOk ? 'verified' : 'failed',
      validation,
    };

    fs.writeFileSync(path.join(folderPath, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');

    // Only prune older backups AFTER a verified healthy backup has been stored
    if (meta.validationStatus === 'verified') {
      pruneOldAutoBackups({
        dataDir: targetDataDir,
        retentionCount: opts?.retentionCount ?? DEFAULT_RETENTION_COUNT,
      });
    } else {
      // Remove incomplete/failed auto backup folder so broken archives never replace healthy ones
      fs.rmSync(folderPath, { recursive: true, force: true });
      throw new Error(
        meta.validation.errorMessage || 'اعتبارسنجی بازیابی آزمایشی بکاپ خودکار ناموفق بود.'
      );
    }

    return meta;
  } catch (err) {
    // Cleanup any incomplete output folder on failure (never touches previous healthy backups!)
    if (fs.existsSync(folderPath)) {
      try {
        fs.rmSync(folderPath, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
    throw err;
  } finally {
    if (roSourceDb) {
      try {
        roSourceDb.close();
      } catch {
        // ignore
      }
    }
    fs.rmSync(tmpSnapDir, { recursive: true, force: true });
    backupInProgress = false;
  }
}

export async function reverifyAutoBackup(
  backupId: string,
  opts?: { dataDir?: string }
): Promise<AutoBackupMetadata> {
  const dataDir = opts?.dataDir || DATA_DIR;
  const resolved = resolveAutoBackupZipPath(backupId, { dataDir });
  if (!resolved) {
    throw new Error('فایل بکاپ خودکار موردنظر یافت نشد.');
  }

  const validation = await verifyBackupZipIsolated({
    zipPath: resolved.zipPath,
    zipFilename: resolved.filename,
    expectedSha256: resolved.meta.sha256,
  });

  const updated: AutoBackupMetadata = {
    ...resolved.meta,
    validationStatus: validation.isolatedRestoreOk ? 'verified' : 'failed',
    validation,
  };
  fs.writeFileSync(
    path.join(path.dirname(resolved.zipPath), 'meta.json'),
    JSON.stringify(updated, null, 2),
    'utf8'
  );
  return updated;
}

export function getAutoBackupStatus(): AutoBackupStatusReport {
  const backups = listAutoBackups();
  const latestVerifiedBackup = backups.find((b) => b.validationStatus === 'verified') || null;
  const customPathsConfigured = Boolean(process.env.DATA_DIR || process.env.UPLOAD_DIR);

  return {
    enabled: process.env.AUTO_BACKUP_DISABLED !== 'true',
    intervalMinutes: DEFAULT_INTERVAL_MINUTES,
    retentionCount: DEFAULT_RETENTION_COUNT,
    isRunning: backupInProgress,
    ephemeralStorageWarning: !customPathsConfigured,
    backupRootDir: getAutoBackupRoot(),
    latestVerifiedBackup,
    backups,
  };
}

export function startAutoBackupScheduler(): void {
  if (process.env.AUTO_BACKUP_DISABLED === 'true') return;
  if (schedulerTimer || startupTimer) return;

  const intervalMs = Math.max(15, DEFAULT_INTERVAL_MINUTES) * 60 * 1000;

  // Delay initial startup check briefly so server starts listening immediately
  startupTimer = setTimeout(() => {
    startupTimer = null;
    const existing = listAutoBackups().find((b) => b.validationStatus === 'verified');
    const ageMs = existing ? Date.now() - Date.parse(existing.createdAt) : Infinity;
    if (!existing || !Number.isFinite(ageMs) || ageMs >= MIN_STARTUP_GAP_MS) {
      runAutomatedBackup({ source: 'startup' }).catch((err) => {
        console.error('Auto-backup startup run failed:', err instanceof Error ? err.message : err);
      });
    }
  }, 15000);
  startupTimer.unref();

  schedulerTimer = setInterval(() => {
    if (backupInProgress) return;
    runAutomatedBackup({ source: 'scheduled' }).catch((err) => {
      console.error('Auto-backup scheduled run failed:', err instanceof Error ? err.message : err);
    });
  }, intervalMs);
  schedulerTimer.unref();
}

export function stopAutoBackupScheduler(): void {
  if (startupTimer) {
    clearTimeout(startupTimer);
    startupTimer = null;
  }
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}
