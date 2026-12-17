// Safe recursive-descent arithmetic evaluator (no eval or Function)
// Supports +, -, *, /, ^, parentheses, sqrt(...), abs(...), and integer/decimal variables.

type Token =
  | { type: 'num'; value: number }
  | { type: 'ident'; value: string }
  | { type: 'op'; value: string }
  | { type: 'lparen' }
  | { type: 'rparen' };

function tokenize(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let numStr = '';
      while (i < expr.length && /[0-9.]/.test(expr[i])) {
        numStr += expr[i++];
      }
      const num = Number(numStr);
      if (Number.isNaN(num)) throw new Error(`عدد نامعتبر: ${numStr}`);
      tokens.push({ type: 'num', value: num });
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let ident = '';
      while (i < expr.length && /[a-zA-Z0-9_]/.test(expr[i])) {
        ident += expr[i++];
      }
      tokens.push({ type: 'ident', value: ident });
      continue;
    }
    if ('+-*/^'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i++;
      continue;
    }
    throw new Error(`کاراکتر غیرمجاز در فرمول: ${ch}`);
  }
  return tokens;
}

export function evaluateMathExpression(expr: string, vars: Record<string, number>): number {
  const tokens = tokenize(expr);
  let pos = 0;

  function peek(): Token | undefined {
    return tokens[pos];
  }
  function consume(): Token {
    return tokens[pos++];
  }

  function parseExpression(): number {
    let left = parseTerm();
    while (peek()?.type === 'op' && (peek() as { type: 'op'; value: string }).value.match(/^[+-]$/)) {
      const op = (consume() as { type: 'op'; value: string }).value;
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  function parseTerm(): number {
    let left = parsePower();
    while (peek()?.type === 'op' && (peek() as { type: 'op'; value: string }).value.match(/^[*/]$/)) {
      const op = (consume() as { type: 'op'; value: string }).value;
      const right = parsePower();
      if (op === '/') {
        if (Math.abs(right) < 1e-12) throw new Error('تقسیم بر صفر مجاز نیست');
        left = left / right;
      } else {
        left = left * right;
      }
    }
    return left;
  }

  function parsePower(): number {
    const base = parseUnary();
    if (peek()?.type === 'op' && (peek() as { type: 'op'; value: string }).value === '^') {
      consume();
      const exponent = parsePower();
      return Math.pow(base, exponent);
    }
    return base;
  }

  function parseUnary(): number {
    if (peek()?.type === 'op' && ((peek() as { type: 'op'; value: string }).value === '-' || (peek() as { type: 'op'; value: string }).value === '+')) {
      const op = (consume() as { type: 'op'; value: string }).value;
      const val = parseUnary();
      return op === '-' ? -val : val;
    }
    return parsePrimary();
  }

  function parsePrimary(): number {
    const tok = peek();
    if (!tok) throw new Error('فرمول ناقص است');
    if (tok.type === 'num') {
      consume();
      return tok.value;
    }
    if (tok.type === 'ident') {
      consume();
      if (peek()?.type === 'lparen') {
        consume();
        const arg = parseExpression();
        if (peek()?.type !== 'rparen') throw new Error('پرانتز بسته نشده است');
        consume();
        if (tok.value === 'sqrt') {
          if (arg < 0) throw new Error('زیر رادیکال منفی است');
          return Math.sqrt(arg);
        }
        if (tok.value === 'abs') return Math.abs(arg);
        if (tok.value === 'round') return Math.round(arg);
        throw new Error(`تابع ناشناخته: ${tok.value}`);
      }
      if (!(tok.value in vars)) throw new Error(`متغیر تعریف‌نشده: ${tok.value}`);
      return vars[tok.value];
    }
    if (tok.type === 'lparen') {
      consume();
      const val = parseExpression();
      if (peek()?.type !== 'rparen') throw new Error('پرانتز بسته نشده است');
      consume();
      return val;
    }
    throw new Error('ساختار فرمول نامعتبر است');
  }

  const result = parseExpression();
  if (pos < tokens.length) throw new Error('عبارت اضافی در انتهای فرمول وجود دارد');
  if (!Number.isFinite(result)) throw new Error('نتیجه عددی معتبر نیست');
  return Math.round(result * 10000) / 10000;
}

export interface ParametricConfig {
  enabled: boolean;
  template: string;
  variables: Array<{
    name: string;
    min: number;
    max: number;
    excludeZero?: boolean;
  }>;
  answerFormula: string;
  requireIntegerResult?: boolean;
  minResult?: number;
  maxResult?: number;
  distractorOffsets?: number[];
}

export function generateValidatedParametricInstance(
  config: ParametricConfig,
  seedOffset: number
): {
  prompt: string;
  vars: Record<string, number>;
  answer: number;
  distractors: number[];
} | null {
  if (!config.enabled || !config.template || !config.answerFormula || !config.variables?.length) {
    return null;
  }

  for (let attempt = 0; attempt < 80; attempt++) {
    const vars: Record<string, number> = {};
    for (const v of config.variables) {
      const min = Math.ceil(v.min);
      const max = Math.floor(v.max);
      if (max < min) continue;
      // Deterministic pseudo-random spread mixed with attempt and seedOffset
      const rawRand = Math.abs(Math.sin((attempt + 1) * 12.9898 + (seedOffset + 1) * 78.233 + v.name.charCodeAt(0) * 37.719));
      const frac = rawRand - Math.floor(rawRand);
      let candidate = min + Math.floor(frac * (max - min + 1));
      if (v.excludeZero && candidate === 0) {
        candidate = max > 0 ? 1 : min;
        if (candidate === 0) continue;
      }
      vars[v.name] = candidate;
    }

    try {
      const ans = evaluateMathExpression(config.answerFormula, vars);
      if (config.requireIntegerResult && !Number.isInteger(ans)) continue;
      if (config.minResult !== undefined && ans < config.minResult) continue;
      if (config.maxResult !== undefined && ans > config.maxResult) continue;

      let prompt = config.template;
      for (const [k, val] of Object.entries(vars)) {
        prompt = prompt.replaceAll(`{${k}}`, String(val));
      }

      const offsets = config.distractorOffsets?.length ? config.distractorOffsets : [-2, 1, 3, -1, 2, 4];
      const distractors: number[] = [];
      for (const off of offsets) {
        const d = Math.round((ans + off) * 10000) / 10000;
        if (d !== ans && !distractors.includes(d)) {
          distractors.push(d);
        }
        if (distractors.length === 3) break;
      }
      if (distractors.length < 3) continue;

      return { prompt, vars, answer: ans, distractors };
    } catch {
      continue;
    }
  }

  return null;
}
