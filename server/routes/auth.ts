import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.ts';
import {
  authenticateRequest,
  clearSessionCookie,
  createUserSession,
  extractSessionToken,
  hashPassword,
  logAudit,
  revokeSessionToken,
  setSessionCookie,
  verifyPassword,
} from '../auth.ts';

const router = Router();

function getConfiguredSetupSecret(): string {
  return (process.env.TEACHER_SETUP_SECRET || '').trim();
}

function constantTimeSecretMatch(candidate: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(candidate).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

router.get('/status', (_req, res) => {
  const teacherCount = db
    .prepare(`SELECT COUNT(*) AS cnt FROM profiles WHERE role = 'teacher'`)
    .get() as { cnt: number };
  const settings = db
    .prepare(`SELECT site_name, tagline, logo_data_url, academic_year FROM app_settings WHERE id = 1`)
    .get() as {
    site_name: string;
    tagline: string;
    logo_data_url: string;
    academic_year: string;
  };

  const setupSecret = getConfiguredSetupSecret();

  res.json({
    hasTeacher: teacherCount.cnt > 0,
    setupConfigured: setupSecret.length >= 8,
    settings: {
      siteName: settings?.site_name || 'آزمون‌یار ریاضی',
      tagline: settings?.tagline || 'سنجش دقیق، یادگیری عمیق و گام‌به‌گام ریاضی',
      logoDataUrl: settings?.logo_data_url || '',
      academicYear: settings?.academic_year || '۱۴۰۵-۱۴۰۶',
    },
  });
});

const setupTeacherSchema = z.object({
  username: z.string().trim().min(3, 'نام کاربری باید حداقل ۳ کاراکتر باشد').max(40),
  password: z.string().min(6, 'رمز عبور باید حداقل ۶ کاراکتر باشد').max(128),
  fullName: z.string().trim().min(2, 'نام و نام خانوادگی الزامی است').max(80),
  setupSecret: z.string().min(1, 'کد راه‌اندازی اولیه معلم الزامی است').max(256),
});

const SETUP_RATE_WINDOW_MS = 15 * 60 * 1000;
const SETUP_RATE_MAX_ATTEMPTS = Number(process.env.TEACHER_SETUP_RATE_LIMIT_MAX || 5) || 5;
const setupRateTracker = new Map<string, number[]>();

function checkSetupRateLimit(ip: string): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  const key = ip || 'unknown';
  const prev = (setupRateTracker.get(key) || []).filter((ts) => now - ts < SETUP_RATE_WINDOW_MS);

  if (prev.length >= SETUP_RATE_MAX_ATTEMPTS) {
    const oldest = prev[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((SETUP_RATE_WINDOW_MS - (now - oldest)) / 1000));
    setupRateTracker.set(key, prev);
    return { allowed: false, retryAfterSeconds };
  }

  prev.push(now);
  setupRateTracker.set(key, prev);

  if (setupRateTracker.size > 1000) {
    for (const [k, timestamps] of setupRateTracker.entries()) {
      if (timestamps.every((ts) => now - ts >= SETUP_RATE_WINDOW_MS)) {
        setupRateTracker.delete(k);
      }
    }
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

router.post('/setup-teacher', (req, res) => {
  const rate = checkSetupRateLimit(req.ip || 'unknown');
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSeconds));
    logAudit({
      eventType: 'teacher_setup_rate_limited',
      details: { retryAfterSeconds: rate.retryAfterSeconds },
      ipAddress: req.ip,
    });
    res.status(429).json({
      error: 'تعداد درخواست‌های راه‌اندازی بیش از حد مجاز است. لطفاً چند دقیقه دیگر دوباره تلاش کنید.',
    });
    return;
  }

  const existingBeforeParse = db
    .prepare(`SELECT id FROM profiles WHERE role = 'teacher' LIMIT 1`)
    .get();
  if (existingBeforeParse) {
    res.status(409).json({ error: 'حساب معلم قبلاً راه‌اندازی شده است و راه‌اندازی مجدد غیرمجاز است.' });
    return;
  }

  const serverSecret = getConfiguredSetupSecret();
  if (serverSecret.length < 8) {
    res.status(503).json({
      error: 'راه‌اندازی اولیه مسدود است: متغیر محیطی TEACHER_SETUP_SECRET (حداقل ۸ کاراکتر) روی سرور تنظیم نشده است.',
    });
    return;
  }

  const parsed = setupTeacherSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'اطلاعات نامعتبر است' });
    return;
  }

  const { username, password, fullName, setupSecret } = parsed.data;

  if (!constantTimeSecretMatch(setupSecret, serverSecret)) {
    logAudit({
      eventType: 'teacher_setup_failed',
      details: { username },
      ipAddress: req.ip,
    });
    res.status(403).json({ error: 'کد راه‌اندازی اولیه معلم نادرست است.' });
    return;
  }

  try {
    const createTx = db.transaction(() => {
      const existingTeacher = db
        .prepare(`SELECT id FROM profiles WHERE role = 'teacher' LIMIT 1`)
        .get();
      if (existingTeacher) {
        return null;
      }

      const passwordHash = hashPassword(password);
      const info = db
        .prepare(
          `INSERT INTO profiles (username, password_hash, full_name, role, is_active, must_change_password)
           VALUES (?, ?, ?, 'teacher', 1, 0)`
        )
        .run(username, passwordHash, fullName);

      return Number(info.lastInsertRowid);
    });

    const result = createTx.immediate();

    if (!result) {
      res.status(409).json({ error: 'حساب معلم قبلاً راه‌اندازی شده است و راه‌اندازی مجدد غیرمجاز است.' });
      return;
    }

    const session = createUserSession(result);
    setSessionCookie(req, res, session.token);

    logAudit({
      actorProfileId: result,
      actorRole: 'teacher',
      eventType: 'teacher_initial_setup',
      entityType: 'profile',
      entityId: result,
      ipAddress: req.ip,
    });

    res.status(201).json({
      user: {
        profileId: result,
        studentId: null,
        classId: null,
        username,
        fullName,
        role: 'teacher',
        mustChangePassword: false,
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('idx_profiles_single_teacher')) {
      res.status(409).json({ error: 'حساب معلم قبلاً راه‌اندازی شده است و راه‌اندازی مجدد غیرمجاز است.' });
      return;
    }
    res.status(400).json({ error: msg || 'خطا در ایجاد حساب معلم' });
  }
});

const loginSchema = z.object({
  username: z.string().trim().min(1, 'نام کاربری الزامی است'),
  password: z.string().min(1, 'رمز عبور الزامی است'),
});

const LOGIN_RATE_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILS_PER_USER = 8;
const LOGIN_MAX_FAILS_PER_IP = 30;
const loginFailByKey = new Map<string, number[]>();

function getLoginRateStatus(key: string, maxAttempts: number): { blocked: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  const recent = (loginFailByKey.get(key) || []).filter((ts) => now - ts < LOGIN_RATE_WINDOW_MS);
  if (recent.length > 0) loginFailByKey.set(key, recent);
  else loginFailByKey.delete(key);

  if (recent.length >= maxAttempts) {
    const retryAfterSeconds = Math.max(1, Math.ceil((LOGIN_RATE_WINDOW_MS - (now - recent[0])) / 1000));
    return { blocked: true, retryAfterSeconds };
  }
  return { blocked: false, retryAfterSeconds: 0 };
}

function recordLoginFailure(ip: string, username: string): void {
  const now = Date.now();
  const userKey = `u:${ip || 'unknown'}:${username.toLowerCase()}`;
  const ipKey = `ip:${ip || 'unknown'}`;
  for (const key of [userKey, ipKey]) {
    const recent = (loginFailByKey.get(key) || []).filter((ts) => now - ts < LOGIN_RATE_WINDOW_MS);
    recent.push(now);
    loginFailByKey.set(key, recent);
  }
  if (loginFailByKey.size > 2000) {
    for (const [k, list] of loginFailByKey.entries()) {
      if (list.every((ts) => now - ts >= LOGIN_RATE_WINDOW_MS)) {
        loginFailByKey.delete(k);
      }
    }
  }
}

router.post('/login', (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'اطلاعات ورود نامعتبر است' });
    return;
  }

  const { username, password } = parsed.data;
  const ip = req.ip || 'unknown';
  const userStatus = getLoginRateStatus(`u:${ip}:${username.toLowerCase()}`, LOGIN_MAX_FAILS_PER_USER);
  const ipStatus = getLoginRateStatus(`ip:${ip}`, LOGIN_MAX_FAILS_PER_IP);
  if (userStatus.blocked || ipStatus.blocked) {
    const retryAfter = Math.max(userStatus.retryAfterSeconds, ipStatus.retryAfterSeconds);
    res.setHeader('Retry-After', String(retryAfter));
    logAudit({
      eventType: 'login_rate_limited',
      details: { username, retryAfterSeconds: retryAfter },
      ipAddress: req.ip,
    });
    res.status(429).json({
      error: 'تعداد تلاش‌های ناموفق ورود بیش از حد مجاز است. لطفاً چند دقیقه دیگر دوباره تلاش کنید.',
    });
    return;
  }

  const user = db
    .prepare(
      `SELECT p.id, p.username, p.password_hash, p.full_name, p.role, p.is_active, p.must_change_password,
              s.id AS student_id, s.class_id
       FROM profiles p
       LEFT JOIN students s ON s.profile_id = p.id
       WHERE p.username = ?`
    )
    .get(username) as
    | {
        id: number;
        username: string;
        password_hash: string;
        full_name: string;
        role: 'teacher' | 'student';
        is_active: number;
        must_change_password: number;
        student_id: number | null;
        class_id: number | null;
      }
    | undefined;

  if (!user || !verifyPassword(password, user.password_hash)) {
    recordLoginFailure(ip, username);
    logAudit({
      eventType: 'login_failed',
      details: { username },
      ipAddress: req.ip,
    });
    res.status(401).json({ error: 'نام کاربری یا رمز عبور اشتباه است.' });
    return;
  }

  loginFailByKey.delete(`u:${ip}:${username.toLowerCase()}`);

  if (!user.is_active) {
    res.status(403).json({ error: 'حساب کاربری شما غیرفعال شده است. با معلم تماس بگیرید.' });
    return;
  }

  const session = createUserSession(user.id);
  setSessionCookie(req, res, session.token);

  logAudit({
    actorProfileId: user.id,
    actorRole: user.role,
    eventType: 'login',
    entityType: 'profile',
    entityId: user.id,
    ipAddress: req.ip,
  });

  res.json({
    user: {
      profileId: user.id,
      studentId: user.student_id,
      classId: user.class_id,
      username: user.username,
      fullName: user.full_name,
      role: user.role,
      mustChangePassword: Boolean(user.must_change_password),
    },
  });
});

router.post('/logout', (req, res) => {
  const { token } = extractSessionToken(req);
  if (token) {
    revokeSessionToken(token);
  }
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

router.get('/me', authenticateRequest, (req, res) => {
  res.json({ user: req.user });
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'رمز عبور فعلی الزامی است'),
  newPassword: z.string().min(6, 'رمز عبور جدید باید حداقل ۶ کاراکتر باشد').max(128),
});

router.post('/change-password', authenticateRequest, (req, res) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'اطلاعات نامعتبر است' });
    return;
  }

  const row = db
    .prepare(`SELECT password_hash FROM profiles WHERE id = ?`)
    .get(req.user!.profileId) as { password_hash: string } | undefined;

  if (!row || !verifyPassword(parsed.data.currentPassword, row.password_hash)) {
    res.status(400).json({ error: 'رمز عبور فعلی صحیح نیست.' });
    return;
  }

  const nextHash = hashPassword(parsed.data.newPassword);
  db.prepare(
    `UPDATE profiles SET password_hash = ?, must_change_password = 0, updated_at = datetime('now') WHERE id = ?`
  ).run(nextHash, req.user!.profileId);

  logAudit({
    actorProfileId: req.user!.profileId,
    actorRole: req.user!.role,
    eventType: 'password_changed',
    entityType: 'profile',
    entityId: req.user!.profileId,
    ipAddress: req.ip,
  });

  res.json({ ok: true });
});

export default router;
