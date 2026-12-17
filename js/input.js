// Правила редактирования канонического выражения (порт ExpressionInput.kt).
// Каноническая запись: 0-9 . + - * / % ( )
import { closeParentheses } from './evaluator.js';
import { format } from './format.js';

export const MAX_LENGTH = 500;
export const MAX_DIGITS_PER_NUMBER = 30;
export const MAX_CARRY_LENGTH = 200;
const MAX_CARRY_DIGITS = 90;
const OPS = '+-*/';
const isDigit = (c) => c !== undefined && c >= '0' && c <= '9';
const last = (s) => s[s.length - 1];

/** Клавиши: {t:'digit', d:'7'} | {t:'dot'} | {t:'op', op:'+'} | {t:'pct'} | {t:'open'} | {t:'close'} | {t:'back'} | {t:'clear'} */
export function apply(expr, key) {
  let r;
  switch (key.t) {
    case 'digit': r = digit(expr, key.d); break;
    case 'dot': r = dot(expr); break;
    case 'op': r = operator(expr, key.op); break;
    case 'pct': r = percent(expr); break;
    case 'open': r = open(expr); break;
    case 'close': r = close(expr); break;
    case 'back': r = expr.slice(0, -1); break;
    case 'clear': r = ''; break;
    default: r = expr;
  }
  return r.length > MAX_LENGTH ? expr : r;
}

export function trailingNumber(expr) {
  let i = expr.length;
  while (i > 0 && (isDigit(expr[i - 1]) || expr[i - 1] === '.')) i--;
  return expr.slice(i);
}

function digit(expr, d) {
  const l = last(expr);
  if (l === ')' || l === '%') return `${expr}*${d}`;
  const num = trailingNumber(expr);
  if ((num.match(/\d/g) || []).length >= MAX_DIGITS_PER_NUMBER) return expr;
  if (num === '0') return expr.slice(0, -1) + d;
  return expr + d;
}

function dot(expr) {
  const l = last(expr);
  if (l === undefined) return '0.';
  if (l === ')' || l === '%') return `${expr}*0.`;
  if (isDigit(l)) return trailingNumber(expr).includes('.') ? expr : expr + '.';
  if (l === '.') return expr;
  return expr + '0.';
}

function operator(expr, op) {
  let e = expr;
  if (e.endsWith('.')) e = e.slice(0, -1);
  const l = last(e);
  if (l === undefined) return op === '-' ? '-' : expr;
  if (l === '(') return op === '-' ? e + '-' : e;
  if (OPS.includes(l)) {
    if (op === '-' && (l === '*' || l === '/')) return e + '-';
    let s = e;
    while (s.length && OPS.includes(last(s))) s = s.slice(0, -1);
    const l2 = last(s);
    if (l2 === undefined || l2 === '(') return op === '-' ? s + '-' : s;
    return s + op;
  }
  return e + op;
}

function percent(expr) {
  let e = expr;
  if (e.endsWith('.')) e = e.slice(0, -1);
  const l = last(e);
  if (l === undefined) return expr;
  return isDigit(l) || l === ')' ? e + '%' : expr;
}

function open(expr) {
  const l = last(expr);
  if (l === undefined) return '(';
  if (isDigit(l) || l === ')' || l === '%') return expr + '*(';
  if (l === '.') return expr.slice(0, -1) + '*(';
  return expr + '(';
}

function close(expr) {
  const o = (expr.match(/\(/g) || []).length, c = (expr.match(/\)/g) || []).length;
  if (o <= c) return expr;
  let e = expr;
  if (e.endsWith('.')) e = e.slice(0, -1);
  const l = last(e);
  if (l === undefined) return expr;
  return isDigit(l) || l === ')' || l === '%' ? e + ')' : expr;
}

/** «000»: дописывает до трёх нулей к набранному целому числу (5 → 5000). */
export function thousands(expr) {
  const l = last(expr);
  if (!isDigit(l)) return expr;
  const num = trailingNumber(expr);
  if (num === '0' || num.includes('.')) return expr;
  const room = MAX_DIGITS_PER_NUMBER - num.length;
  if (room <= 0) return expr;
  const next = expr + '0'.repeat(Math.min(3, room));
  return next.length > MAX_LENGTH ? expr : next;
}

/**
 * Продолжение после «=». Конечная дробь — точным числом; бесконечная — «(p/q)» или
 * исходным выражением в скобках (что короче), иначе 30 знаков.
 */
export function fromResult(source, value) {
  if (value.isTerminating) {
    const plain = format(value.toExactDecimal(), '.', false);
    return plain.startsWith('-') ? `(${plain})` : plain;
  }
  const runs = (s) => (s.match(/[0-9.]+/g) || []).map((m) => (m.match(/\d/g) || []).length);
  const cands = [`(${closeParentheses(source)})`, `(${value.num}/${value.den})`]
    .filter((c) => c.length <= MAX_CARRY_LENGTH && runs(c).every((n) => n <= MAX_CARRY_DIGITS));
  if (cands.length) return cands.reduce((a, b) => (b.length < a.length ? b : a));
  return `(${format(value.toFixed(30), '.', false)})`;
}
