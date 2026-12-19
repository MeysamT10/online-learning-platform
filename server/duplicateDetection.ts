import crypto from 'crypto';
import type Database from 'better-sqlite3';

const PERSIAN_DIGIT_MAP: Record<string, string> = {
  '۰': '0',
  '۱': '1',
  '۲': '2',
  '۳': '3',
  '۴': '4',
  '۵': '5',
  '۶': '6',
  '۷': '7',
  '۸': '8',
  '۹': '9',
  '٠': '0',
  '١': '1',
  '٢': '2',
  '٣': '3',
  '٤': '4',
  '٥': '5',
  '٦': '6',
  '٧': '7',
  '٨': '8',
  '٩': '9',
};

export function toAsciiDigits(input: string): string {
  return input.replace(/[۰-۹٠-٩]/g, (ch) => PERSIAN_DIGIT_MAP[ch] ?? ch);
}

export function normalizeMathText(input: string): string {
  if (!input) return '';
  let text = String(input);
  // Strip HTML tags
  text = text.replace(/<[^>]+>/g, ' ');
  // Normalize Persian/Arabic characters
  text = text
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/أ|إ|آ/g, 'ا')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '') // Arabic diacritics & tatweel
    .replace(/\u200c|\u200f|\u200e/g, ' '); // ZWNJ / bidi marks
  text = toAsciiDigits(text).toLowerCase();
  // Normalize common math operators/brackets
  text = text
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/−|–|—/g, '-')
    .replace(/≤/g, '<=')
    .replace(/≥/g, '>=')
    .replace(/≠/g, '!=')
    .replace(/[،؛:.!؟?()[\]{}«»"']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text;
}

export function extractMathSignature(input: string): string {
  if (!input) return '';
  const mathBlocks: string[] = [];
  const regex = /\[\[math:([^\]]+)\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(input)) !== null) {
    mathBlocks.push(
      toAsciiDigits(match[1])
        .replace(/\s+/g, '')
        .toLowerCase()
    );
  }
  const nums = toAsciiDigits(input).match(/\d+(?:\.\d+)?/g) || [];
  const combined = [...mathBlocks, ...nums.slice(0, 12)].join('|');
  return combined;
}

export function computeContentHash(
  promptHtml: string,
  options: Array<{ label: string }> = []
): string {
  const normPrompt = normalizeMathText(promptHtml);
  const normOpts = options
    .map((o) => normalizeMathText(o.label))
    .filter(Boolean)
    .sort()
    .join('|');
  const mathSig = extractMathSignature(promptHtml);
  return crypto
    .createHash('sha256')
    .update(`${normPrompt}||${mathSig}||${normOpts}`, 'utf8')
    .digest('hex');
}

function tokenize(norm: string): Set<string> {
  if (!norm) return new Set();
  const stopWords = new Set(['و', 'در', 'به', 'از', 'که', 'را', 'با', 'این', 'آن', 'است', 'باشد', 'شود', 'برای', 'یا', 'یک', 'اگر', 'چه']);
  return new Set(
    norm
      .split(' ')
      .map((t) => t.trim())
      .filter((t) => t.length >= 2 && !stopWords.has(t))
  );
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function bigramSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const makeBigrams = (s: string) => {
    const set = new Set<string>();
    const compact = s.replace(/\s+/g, '');
    for (let i = 0; i < compact.length - 1; i++) {
      set.add(compact.slice(i, i + 2));
    }
    return set;
  };
  return jaccardSimilarity(makeBigrams(a), makeBigrams(b));
}

export interface DuplicateMatch {
  questionId: number;
  similarity: number;
  promptHtml: string;
  chapter: string;
  approvalStatus: string;
  sourceType: string;
  reasons: string[];
}

export function findDuplicateMatches(
  db: Database.Database,
  candidate: {
    grade: number;
    promptHtml: string;
    options?: Array<{ label: string }>;
    excludeId?: number;
  },
  threshold = 0.65
): {
  contentHash: string;
  normalizedText: string;
  mathSignature: string;
  matches: DuplicateMatch[];
  bestMatch: DuplicateMatch | null;
} {
  const normalizedText = normalizeMathText(candidate.promptHtml);
  const mathSignature = extractMathSignature(candidate.promptHtml);
  const contentHash = computeContentHash(candidate.promptHtml, candidate.options || []);
  const candTokens = tokenize(normalizedText);
  const candOptTokens = tokenize(
    (candidate.options || []).map((o) => normalizeMathText(o.label)).join(' ')
  );
  const candMathTokens = new Set(mathSignature.split('|').filter(Boolean));

  const rows = db
    .prepare(
      `SELECT id, prompt_html, chapter, approval_status, source_type, content_hash, normalized_text, math_signature
       FROM questions
       WHERE grade = ? AND approval_status != 'rejected' AND (? IS NULL OR id != ?)
       ORDER BY id DESC
       LIMIT 500`
    )
    .all(candidate.grade, candidate.excludeId ?? null, candidate.excludeId ?? null) as Array<{
    id: number;
    prompt_html: string;
    chapter: string;
    approval_status: string;
    source_type: string;
    content_hash: string;
    normalized_text: string;
    math_signature: string;
  }>;

  const optStmt = db.prepare(`SELECT label FROM question_options WHERE question_id = ?`);
  const matches: DuplicateMatch[] = [];

  for (const row of rows) {
    const reasons: string[] = [];
    if (row.content_hash && row.content_hash === contentHash) {
      matches.push({
        questionId: row.id,
        similarity: 1,
        promptHtml: row.prompt_html,
        chapter: row.chapter,
        approvalStatus: row.approval_status,
        sourceType: row.source_type,
        reasons: ['تطابق کامل متن و ساختار ریاضی'],
      });
      continue;
    }

    const rowNorm = row.normalized_text || normalizeMathText(row.prompt_html);
    if (!rowNorm) continue;

    const textTokenSim = jaccardSimilarity(candTokens, tokenize(rowNorm));
    const textCharSim = bigramSimilarity(normalizedText, rowNorm);
    const textScore = Math.max(textTokenSim, textCharSim);

    const rowMathSig = row.math_signature || extractMathSignature(row.prompt_html);
    const rowMathTokens = new Set(rowMathSig.split('|').filter(Boolean));
    const mathScore =
      candMathTokens.size > 0 && rowMathTokens.size > 0
        ? jaccardSimilarity(candMathTokens, rowMathTokens)
        : 0;

    let optScore = 0;
    if (candOptTokens.size > 0) {
      const existingOpts = optStmt.all(row.id) as Array<{ label: string }>;
      if (existingOpts.length > 0) {
        const rowOptTokens = tokenize(existingOpts.map((o) => normalizeMathText(o.label)).join(' '));
        optScore = jaccardSimilarity(candOptTokens, rowOptTokens);
      }
    }

    let score = 0;
    if (candMathTokens.size > 0 && candOptTokens.size > 0) {
      score = textScore * 0.5 + mathScore * 0.3 + optScore * 0.2;
    } else if (candMathTokens.size > 0) {
      score = textScore * 0.6 + mathScore * 0.4;
    } else if (candOptTokens.size > 0) {
      score = textScore * 0.75 + optScore * 0.25;
    } else {
      score = textScore;
    }

    if (score >= threshold) {
      if (textScore >= 0.7) reasons.push('شباهت بالای متن سؤال');
      if (mathScore >= 0.6) reasons.push('ساختار و اعداد ریاضی مشابه');
      if (optScore >= 0.6) reasons.push('گزینه‌های مشابه');
      if (reasons.length === 0) reasons.push('شباهت کلی محتوا');

      matches.push({
        questionId: row.id,
        similarity: Math.round(score * 100) / 100,
        promptHtml: row.prompt_html,
        chapter: row.chapter,
        approvalStatus: row.approval_status,
        sourceType: row.source_type,
        reasons,
      });
    }
  }

  matches.sort((a, b) => b.similarity - a.similarity);
  const top = matches.slice(0, 5);
  return {
    contentHash,
    normalizedText,
    mathSignature,
    matches: top,
    bestMatch: top[0] || null,
  };
}
