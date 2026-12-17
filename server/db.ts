import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.resolve(process.cwd(), 'data');
export const UPLOAD_DIR = process.env.UPLOAD_DIR
  ? path.resolve(process.env.UPLOAD_DIR)
  : path.resolve(process.cwd(), 'uploads');
export const DB_PATH = path.join(DATA_DIR, 'azmoonyar.db');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

export const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 8000');

export function initializeDatabase(targetDb: Database.Database = db): void {
  targetDb.exec(`
    CREATE TABLE IF NOT EXISTS app_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      site_name TEXT NOT NULL DEFAULT 'آزمون‌یار ریاضی',
      tagline TEXT NOT NULL DEFAULT 'سنجش دقیق، یادگیری عمیق و گام‌به‌گام ریاضی',
      logo_data_url TEXT DEFAULT '',
      academic_year TEXT NOT NULL DEFAULT '۱۴۰۵-۱۴۰۶',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    INSERT OR IGNORE INTO app_settings (id, site_name, tagline, academic_year)
    VALUES (1, 'آزمون‌یار ریاضی', 'سنجش دقیق، یادگیری عمیق و گام‌به‌گام ریاضی', '۱۴۰۵-۱۴۰۶');

    CREATE TABLE IF NOT EXISTS profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('teacher', 'student')),
      is_active INTEGER NOT NULL DEFAULT 1,
      must_change_password INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_id INTEGER NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS classes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      grade INTEGER NOT NULL CHECK (grade IN (7, 8, 9)),
      academic_year TEXT NOT NULL DEFAULT '۱۴۰۵-۱۴۰۶',
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS students (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_id INTEGER NOT NULL UNIQUE,
      class_id INTEGER,
      student_code TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE,
      FOREIGN KEY (class_id) REFERENCES classes(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      grade INTEGER NOT NULL CHECK (grade IN (7, 8, 9)),
      chapter TEXT NOT NULL,
      lesson TEXT NOT NULL DEFAULT 'ریاضی',
      topic TEXT NOT NULL DEFAULT '',
      type TEXT NOT NULL CHECK (type IN ('descriptive', 'mcq', 'fill_blank', 'true_false', 'calculation', 'diagram', 'matching')),
      difficulty TEXT NOT NULL CHECK (difficulty IN ('easy', 'medium', 'hard')),
      prompt_html TEXT NOT NULL,
      image_url TEXT DEFAULT '',
      diagram_json TEXT DEFAULT '',
      correct_answer_json TEXT NOT NULL DEFAULT '{}',
      grading_rubric TEXT DEFAULT '',
      solution_explanation TEXT DEFAULT '',
      default_points REAL NOT NULL DEFAULT 2,
      parametric_json TEXT DEFAULT '',
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS question_options (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      question_id INTEGER NOT NULL,
      option_order INTEGER NOT NULL,
      label TEXT NOT NULL,
      is_correct INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS exams (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      grade INTEGER NOT NULL CHECK (grade IN (7, 8, 9)),
      class_id INTEGER NOT NULL,
      lesson TEXT NOT NULL DEFAULT 'ریاضی',
      chapters_json TEXT NOT NULL DEFAULT '[]',
      topics_json TEXT NOT NULL DEFAULT '[]',
      start_at TEXT NOT NULL,
      end_at TEXT NOT NULL,
      is_timed INTEGER NOT NULL DEFAULT 1,
      duration_minutes INTEGER DEFAULT 45,
      total_points REAL NOT NULL DEFAULT 20,
      access_code TEXT NOT NULL,
      max_attempts INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'active', 'ended', 'awaiting_grading', 'grading', 'graded', 'published', 'archived')),
      shuffle_questions INTEGER NOT NULL DEFAULT 0,
      shuffle_options INTEGER NOT NULL DEFAULT 0,
      enable_variants INTEGER NOT NULL DEFAULT 0,
      variant_count INTEGER NOT NULL DEFAULT 1,
      is_makeup INTEGER NOT NULL DEFAULT 0,
      parent_exam_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (class_id) REFERENCES classes(id) ON DELETE RESTRICT,
      FOREIGN KEY (parent_exam_id) REFERENCES exams(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS exam_questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      exam_id INTEGER NOT NULL,
      question_id INTEGER NOT NULL,
      question_order INTEGER NOT NULL,
      points REAL NOT NULL,
      FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE,
      FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS exam_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      exam_id INTEGER NOT NULL,
      version_code TEXT NOT NULL,
      question_order_json TEXT NOT NULL,
      variant_payload_json TEXT NOT NULL,
      is_approved INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE,
      UNIQUE (exam_id, version_code)
    );

    CREATE TABLE IF NOT EXISTS exam_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      exam_id INTEGER NOT NULL,
      student_id INTEGER NOT NULL,
      version_id INTEGER,
      attempt_number INTEGER NOT NULL DEFAULT 1,
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      server_deadline_at TEXT,
      extra_minutes INTEGER NOT NULL DEFAULT 0,
      submitted_at TEXT,
      submission_idempotency_key TEXT,
      status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'submitted', 'reopened')),
      leave_count INTEGER NOT NULL DEFAULT 0,
      last_heartbeat_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
      FOREIGN KEY (version_id) REFERENCES exam_versions(id) ON DELETE SET NULL,
      UNIQUE (exam_id, student_id, attempt_number)
    );

    CREATE TABLE IF NOT EXISTS answers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL,
      exam_question_id INTEGER NOT NULL,
      client_mutation_id TEXT DEFAULT '',
      answer_text TEXT DEFAULT '',
      answer_json TEXT DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (session_id) REFERENCES exam_sessions(id) ON DELETE CASCADE,
      FOREIGN KEY (exam_question_id) REFERENCES exam_questions(id) ON DELETE CASCADE,
      UNIQUE (session_id, exam_question_id)
    );

    CREATE TABLE IF NOT EXISTS answer_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      answer_id INTEGER NOT NULL,
      session_id INTEGER NOT NULL,
      file_name TEXT NOT NULL,
      stored_path TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      client_file_id TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (answer_id) REFERENCES answers(id) ON DELETE CASCADE,
      FOREIGN KEY (session_id) REFERENCES exam_sessions(id) ON DELETE CASCADE,
      UNIQUE (session_id, client_file_id)
    );

    CREATE TABLE IF NOT EXISTS grading_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL,
      exam_question_id INTEGER NOT NULL,
      max_points REAL NOT NULL,
      awarded_points REAL,
      is_auto_graded INTEGER NOT NULL DEFAULT 0,
      ai_suggested_points REAL,
      ai_feedback TEXT DEFAULT '',
      teacher_comment TEXT DEFAULT '',
      is_confirmed INTEGER NOT NULL DEFAULT 0,
      graded_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (session_id) REFERENCES exam_sessions(id) ON DELETE CASCADE,
      FOREIGN KEY (exam_question_id) REFERENCES exam_questions(id) ON DELETE CASCADE,
      UNIQUE (session_id, exam_question_id)
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      recipient_profile_id INTEGER,
      class_id INTEGER,
      type TEXT NOT NULL CHECK (type IN ('new_exam', 'exam_reminder', 'results_published')),
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      exam_id INTEGER,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (recipient_profile_id) REFERENCES profiles(id) ON DELETE CASCADE,
      FOREIGN KEY (class_id) REFERENCES classes(id) ON DELETE CASCADE,
      FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_profile_id INTEGER,
      actor_role TEXT DEFAULT '',
      event_type TEXT NOT NULL,
      entity_type TEXT DEFAULT '',
      entity_id TEXT DEFAULT '',
      details_json TEXT DEFAULT '{}',
      ip_address TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (actor_profile_id) REFERENCES profiles(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS backups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_by_profile_id INTEGER,
      backup_name TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      checksum TEXT NOT NULL,
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (created_by_profile_id) REFERENCES profiles(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_students_class ON students(class_id);
    CREATE INDEX IF NOT EXISTS idx_questions_grade_chapter ON questions(grade, chapter, type, difficulty);
    CREATE INDEX IF NOT EXISTS idx_exams_class_status ON exams(class_id, status);
    CREATE INDEX IF NOT EXISTS idx_sessions_exam_student ON exam_sessions(exam_id, student_id);
    CREATE INDEX IF NOT EXISTS idx_answers_session ON answers(session_id);
    CREATE INDEX IF NOT EXISTS idx_answer_files_session ON answer_files(session_id);
    CREATE INDEX IF NOT EXISTS idx_exam_versions_exam ON exam_versions(exam_id);
    CREATE INDEX IF NOT EXISTS idx_grading_session ON grading_results(session_id);
    CREATE INDEX IF NOT EXISTS idx_notifications_recipient ON notifications(recipient_profile_id, class_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
  `);

  // Non-destructive migration for versioned answer protection
  const answerColumns = targetDb.pragma('table_info(answers)') as Array<{ name: string }>;
  if (!answerColumns.some((c) => c.name === 'client_version')) {
    targetDb.exec(`ALTER TABLE answers ADD COLUMN client_version INTEGER NOT NULL DEFAULT 0`);
  }

  const teacherCountRow = targetDb
    .prepare(`SELECT COUNT(*) AS cnt FROM profiles WHERE role = 'teacher'`)
    .get() as { cnt: number };
  if (teacherCountRow.cnt <= 1) {
    targetDb.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_single_teacher ON profiles(role) WHERE role = 'teacher'`
    );
  }
}

export function checkpointAndCloseDatabase(): void {
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
  } catch (err) {
    console.error('SQLite WAL checkpoint error on shutdown:', err);
  }
  try {
    db.close();
  } catch (err) {
    console.error('SQLite close error on shutdown:', err);
  }
}

export function getStorageInfo(): {
  dataDir: string;
  uploadDir: string;
  customPathsConfigured: boolean;
} {
  return {
    dataDir: DATA_DIR,
    uploadDir: UPLOAD_DIR,
    customPathsConfigured: Boolean(process.env.DATA_DIR || process.env.UPLOAD_DIR),
  };
}
