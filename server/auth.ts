import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { db } from './db.ts';

export interface AuthUser {
  profileId: number;
  studentId: number | null;
  classId: number | null;
  username: string;
  fullName: string;
  role: 'teacher' | 'student';
  mustChangePassword: boolean;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

export const SESSION_COOKIE_NAME = 'azmoonyar_sid';
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function createUserSession(profileId: number): { token: string; expiresAt: string } {
  db.prepare(`DELETE FROM user_sessions WHERE expires_at < datetime('now')`).run();
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(token);
  const expiresAt = new Date(Date.now() + 1000 * SESSION_MAX_AGE_SECONDS).toISOString();
  db.prepare(`INSERT INTO user_sessions (profile_id, token_hash, expires_at) VALUES (?, ?, ?)`).run(
    profileId,
    tokenHash,
    expiresAt
  );
  return { token, expiresAt };
}

function isSecureRequest(req: Request): boolean {
  const xfProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return req.secure || xfProto === 'https';
}

export function setSessionCookie(req: Request, res: Response, token: string): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${SESSION_MAX_AGE_SECONDS}`,
  ];
  if (isSecureRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];
  if (isSecureRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function parseCookieValue(cookieHeader: string | undefined, name: string): string {
  if (!cookieHeader) return '';
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    if (key === name) {
      try {
        return decodeURIComponent(pair.slice(idx + 1).trim());
      } catch {
        return pair.slice(idx + 1).trim();
      }
    }
  }
  return '';
}

export function extractSessionToken(req: Request): { token: string; source: 'bearer' | 'cookie' | null } {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return { token: bearer, source: 'bearer' };
  }
  const cookieToken = parseCookieValue(req.headers.cookie, SESSION_COOKIE_NAME);
  if (cookieToken) return { token: cookieToken, source: 'cookie' };
  return { token: '', source: null };
}

export function revokeSessionToken(token: string): void {
  const tokenHash = hashSessionToken(token);
  db.prepare(`DELETE FROM user_sessions WHERE token_hash = ?`).run(tokenHash);
}

function verifyCookieCsrf(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }

  const origin = req.headers.origin;
  const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (origin) {
    try {
      const originHost = new URL(origin).host;
      if (!expectedHost || originHost !== expectedHost) {
        return false;
      }
    } catch {
      return false;
    }
  }

  const xrw = String(req.headers['x-requested-with'] || '').trim();
  return Boolean(xrw) || Boolean(origin);
}

export function authenticateRequest(req: Request, res: Response, next: NextFunction): void {
  const { token, source } = extractSessionToken(req);
  if (!token || !source) {
    res.status(401).json({ error: 'احراز هویت انجام نشده است. لطفاً وارد شوید.' });
    return;
  }

  if (source === 'cookie' && !verifyCookieCsrf(req)) {
    res.status(403).json({ error: 'درخواست نامعتبر (بررسی امنیتی Origin/Header انجام نشد).' });
    return;
  }

  const tokenHash = hashSessionToken(token);
  const row = db
    .prepare(
      `
      SELECT
        p.id AS profile_id,
        p.username,
        p.full_name,
        p.role,
        p.is_active,
        p.must_change_password,
        s.id AS student_id,
        s.class_id,
        us.expires_at
      FROM user_sessions us
      JOIN profiles p ON p.id = us.profile_id
      LEFT JOIN students s ON s.profile_id = p.id
      WHERE us.token_hash = ?
    `
    )
    .get(tokenHash) as
    | {
        profile_id: number;
        username: string;
        full_name: string;
        role: 'teacher' | 'student';
        is_active: number;
        must_change_password: number;
        student_id: number | null;
        class_id: number | null;
        expires_at: string;
      }
    | undefined;

  if (!row) {
    if (source === 'cookie') clearSessionCookie(req, res);
    res.status(401).json({ error: 'نشست شما منقضی شده یا نامعتبر است.' });
    return;
  }

  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare(`DELETE FROM user_sessions WHERE token_hash = ?`).run(tokenHash);
    if (source === 'cookie') clearSessionCookie(req, res);
    res.status(401).json({ error: 'مدت زمان نشست شما به پایان رسیده است. دوباره وارد شوید.' });
    return;
  }

  if (!row.is_active) {
    if (source === 'cookie') clearSessionCookie(req, res);
    res.status(403).json({ error: 'حساب کاربری شما غیرفعال شده است. با معلم خود تماس بگیرید.' });
    return;
  }

  req.user = {
    profileId: row.profile_id,
    studentId: row.student_id,
    classId: row.class_id,
    username: row.username,
    fullName: row.full_name,
    role: row.role,
    mustChangePassword: Boolean(row.must_change_password),
  };

  next();
}

export function requireTeacher(req: Request, res: Response, next: NextFunction): void {
  if (!req.user || req.user.role !== 'teacher') {
    res.status(403).json({ error: 'دسترسی فقط برای معلم مجاز است.' });
    return;
  }
  next();
}

export function requireStudent(req: Request, res: Response, next: NextFunction): void {
  if (!req.user || req.user.role !== 'student' || !req.user.studentId) {
    res.status(403).json({ error: 'دسترسی فقط برای دانش‌آموز مجاز است.' });
    return;
  }
  next();
}

export function logAudit(params: {
  actorProfileId?: number | null;
  actorRole?: string;
  eventType: string;
  entityType?: string;
  entityId?: string | number;
  details?: Record<string, unknown>;
  ipAddress?: string;
}): void {
  try {
    db.prepare(
      `INSERT INTO audit_logs (actor_profile_id, actor_role, event_type, entity_type, entity_id, details_json, ip_address)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      params.actorProfileId ?? null,
      params.actorRole ?? '',
      params.eventType,
      params.entityType ?? '',
      params.entityId !== undefined ? String(params.entityId) : '',
      JSON.stringify(params.details ?? {}),
      params.ipAddress ?? ''
    );
  } catch (err) {
    console.error('Audit log insert failed:', err);
  }
}
