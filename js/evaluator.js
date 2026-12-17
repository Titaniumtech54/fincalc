// Безопасный вычислитель выражений (рекурсивный спуск), порт ExpressionEvaluator.kt.
// Никакого eval / Function / выполнения кода — только разбор символов.
//
//   expr    := term (('+' | '-') term)*
//   term    := unary (('*' | '/') unary | <неявное умножение> unary)*
//   unary   := ('-' | '+') unary | postfix
//   postfix := primary '%'*
//   primary := number | '(' expr ')'
//
// Проценты: A + B% = A + A·B/100; A − B% = A − A·B/100; A × B% = A·B/100;
//           A ÷ B% = A ÷ (B/100); B% = B/100.
import { Rational, HUNDRED, DivisionByZero } from './rational.js';

export const MAX_LENGTH = 2000;
const MAX_DEPTH = 200;
const MAX_NUMBER_DIGITS = 100;

export const Err = Object.freeze({
  EMPTY: 'EMPTY', INCOMPLETE: 'INCOMPLETE', DIVISION_BY_ZERO: 'DIVISION_BY_ZERO', SYNTAX: 'SYNTAX', TOO_LONG: 'TOO_LONG',
});

class ParseError extends Error { constructor(kind) { super(kind); this.kind = kind; } }

const SPACES = new Set([' ', ' ', ' ', ' ']);
const isDigit = (c) => c >= '0' && c <= '9';

function tokenize(s) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (SPACES.has(c)) { i++; continue; }
    if (isDigit(c) || c === '.' || c === ',') {
      let text = '', seenSep = false, digits = 0;
      while (i < s.length) {
        const d = s[i];
        if (isDigit(d)) { text += d; digits++; i++; }
        else if (d === '.' || d === ',') {
          if (seenSep) throw new ParseError(Err.SYNTAX);
          seenSep = true; text += '.'; i++;
        } else break;
      }
      if (digits === 0) throw new ParseError(Err.SYNTAX);
      if (digits > MAX_NUMBER_DIGITS) throw new ParseError(Err.TOO_LONG);
      if (text.startsWith('.')) text = '0' + text;
      if (text.endsWith('.')) text = text.slice(0, -1);
      out.push({ num: Rational.parse(text) });
      continue;
    }
    let op = null;
    if (c === '+') op = '+';
    else if (c === '-' || c === '−' || c === '–') op = '-';
    else if (c === '*' || c === '×' || c === '·') op = '*';
    else if (c === '/' || c === '÷' || c === ':') op = '/';
    else if (c === '%' || c === '(' || c === ')') op = c;
    if (op === null) throw new ParseError(Err.SYNTAX);
    out.push({ op });
    i++;
  }
  return out;
}

class Parser {
  constructor(t) { this.t = t; this.pos = 0; }
  atEnd() { return this.pos >= this.t.length; }
  peek() { return this.t[this.pos]; }
  peekOp() { const p = this.t[this.pos]; return p && p.op !== undefined ? p.op : null; }

  expr(depth) {
    if (depth > MAX_DEPTH) throw new ParseError(Err.TOO_LONG);
    const first = this.term(depth);
    let acc = first.value, single = true;
    for (;;) {
      const op = this.peekOp();
      if (op !== '+' && op !== '-') break;
      this.pos++;
      const right = this.term(depth);
      const delta = right.pct ? acc.mul(right.value) : right.value;
      acc = op === '+' ? acc.add(delta) : acc.sub(delta);
      single = false;
    }
    return single ? first : { value: acc, pct: false };
  }

  term(depth) {
    let left = this.unary(depth), single = true;
    for (;;) {
      const op = this.peekOp();
      if (op === '*' || op === '/') {
        this.pos++;
        const r = this.unary(depth);
        left = { value: op === '*' ? left.value.mul(r.value) : left.value.div(r.value), pct: false };
        single = false;
      } else if (this.implicitMul()) {
        const r = this.unary(depth);
        left = { value: left.value.mul(r.value), pct: false };
        single = false;
      } else break;
    }
    return single ? left : { value: left.value, pct: false };
  }

  /** 2(3), (2)(3), (2)3 — неявное умножение. */
  implicitMul() {
    const next = this.t[this.pos];
    if (!next) return false;
    const prev = this.t[this.pos - 1];
    if (next.op === '(') return true;
    if (next.num && prev && prev.op === ')') return true;
    return false;
  }

  unary(depth) {
    if (depth > MAX_DEPTH) throw new ParseError(Err.TOO_LONG);
    const op = this.peekOp();
    if (op === '-') { this.pos++; const v = this.unary(depth + 1); return { value: v.value.neg(), pct: v.pct }; }
    if (op === '+') { this.pos++; return this.unary(depth + 1); }
    return this.postfix(depth);
  }

  postfix(depth) {
    let v = this.primary(depth);
    while (this.peekOp() === '%') { this.pos++; v = { value: v.value.div(HUNDRED), pct: true }; }
    return v;
  }

  primary(depth) {
    const tok = this.peek();
    if (!tok) throw new ParseError(Err.INCOMPLETE);
    if (tok.num) { this.pos++; return { value: tok.num, pct: false }; }
    if (tok.op === '(') {
      this.pos++;
      if (this.atEnd()) throw new ParseError(Err.INCOMPLETE);
      const inner = this.expr(depth + 1);
      if (this.atEnd()) throw new ParseError(Err.INCOMPLETE);
      if (this.peekOp() !== ')') throw new ParseError(Err.SYNTAX);
      this.pos++;
      return { value: inner.value, pct: false };
    }
    throw new ParseError(Err.SYNTAX);
  }
}

/** Строгое вычисление. Возвращает {ok:true, value} или {ok:false, error}. */
export function evaluate(expression) {
  if (expression.length > MAX_LENGTH) return { ok: false, error: Err.TOO_LONG };
  let tokens;
  try { tokens = tokenize(expression); } catch (e) { if (e instanceof ParseError) return { ok: false, error: e.kind }; throw e; }
  if (tokens.length === 0) return { ok: false, error: Err.EMPTY };
  try {
    const p = new Parser(tokens);
    const v = p.expr(0).value;
    if (!p.atEnd()) return { ok: false, error: Err.SYNTAX };
    return { ok: true, value: v };
  } catch (e) {
    if (e instanceof ParseError) return { ok: false, error: e.kind };
    if (e instanceof DivisionByZero) return { ok: false, error: Err.DIVISION_BY_ZERO };
    if (e instanceof RangeError) return { ok: false, error: Err.TOO_LONG }; // переполнение стека
    throw e;
  }
}

/** Убирает в конце операторы, '(' и пробелы. */
export function trimIncompleteTail(expression) {
  let s = expression.trimEnd();
  while (s.length && '+-−*×/÷( '.includes(s[s.length - 1])) s = s.slice(0, -1).trimEnd();
  return s;
}

/** Дописывает недостающие ')'. */
export function closeParentheses(expression) {
  let balance = 0;
  for (const c of expression) { if (c === '(') balance++; else if (c === ')') balance--; }
  return balance > 0 ? expression + ')'.repeat(balance) : expression;
}

/** Мягкое вычисление для живого предпросмотра: "150000+25000+" → 175000, "(2+3" → 5. */
export function evaluatePreview(expression) {
  const t = trimIncompleteTail(expression);
  if (!t.trim()) return { ok: false, error: Err.EMPTY };
  return evaluate(closeParentheses(t));
}

export const errorText = {
  EMPTY: 'Введите выражение',
  INCOMPLETE: 'Выражение не закончено',
  DIVISION_BY_ZERO: 'Деление на ноль',
  SYNTAX: 'Ошибка в выражении',
  TOO_LONG: 'Слишком длинное выражение',
};
