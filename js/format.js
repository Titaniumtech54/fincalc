// Форматирование чисел (порт NumberFormatter.kt). Только представление: значения — Rational.
import { Rational, stripZeros } from './rational.js';

export const GROUP_SEP = ' '; // неразрывный пробел: 150 000
export const DEFAULT_DECIMALS = 4;
export const DECIMAL_OPTIONS = [2, 3, 4];
export const EXACT_COPY_DECIMALS = 10;

/** Округление HALF_UP до decimals знаков: {text: "12.5", exact}. */
export function round(value, decimals) {
  if (value.isTerminating) {
    const ex = value.toExactDecimal();
    const frac = ex.includes('.') ? ex.split('.')[1].length : 0;
    if (frac <= decimals) return { text: ex, exact: true };
  }
  const r = value.toFixed(decimals);
  return { text: r, exact: Rational.parse(r).equals(value) };
}

export function groupDigits(digits) {
  if (digits.length <= 3) return digits;
  const first = digits.length % 3;
  const parts = first ? [digits.slice(0, first)] : [];
  for (let i = first; i < digits.length; i += 3) parts.push(digits.slice(i, i + 3));
  return parts.join(GROUP_SEP);
}

/** "-1234.5" → "-1 234,5". */
export function format(plain, sep = ',', grouping = true) {
  plain = stripZeros(plain);
  const neg = plain.startsWith('-');
  const body = neg ? plain.slice(1) : plain;
  const [i, f = ''] = body.split('.');
  return (neg ? '-' : '') + (grouping ? groupDigits(i) : i) + (f ? sep + f : '');
}

/** Текст для экрана: {text, exact}. */
export function display(value, decimals, sep = ',', grouping = true) {
  const r = round(value, decimals);
  return { text: format(r.text, sep, grouping), exact: r.exact };
}

/** С префиксом «≈ » при округлении. */
export function displayText(value, decimals, sep = ',') {
  const d = display(value, decimals, sep);
  return (d.exact ? '' : '≈ ') + d.text;
}

/** «+150 000» / «−50 000» / «≈ +0,3333». */
export function signed(value, decimals, sep = ',') {
  const d = display(value.abs(), decimals, sep);
  const s = value.sign > 0 ? '+' : value.sign < 0 ? '−' : '';
  return (d.exact ? '' : '≈ ') + (d.text === '0' ? '0' : s + d.text);
}

/**
 * Для буфера обмена: только число. exact=true — конечная дробь полностью,
 * бесконечная — 10 знаков; exact=false — ровно как на экране.
 */
export function copyText(value, decimals, sep = '.', exact = true) {
  let v;
  if (!exact) v = round(value, decimals).text;
  else if (value.isTerminating) v = value.toExactDecimal();
  else v = value.toFixed(EXACT_COPY_DECIMALS);
  return format(v, sep, false);
}

/** Точная строка для хранения: конечная — полностью, иначе `digits` знаков. */
export function store(value, digits = 20) {
  return value.isTerminating ? value.toExactDecimal() : value.toFixed(digits);
}

/** Разбор числа, введённого пользователем: "1 983,05" → Rational | null. Без float. */
export function parseUserNumber(text) {
  if (text == null) return null;
  const cleaned = String(text).trim().replace(/[\s   ]/g, '').replace(/−/g, '-').replace(/,/g, '.');
  if (!cleaned) return null;
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(cleaned)) return null;
  if ((cleaned.match(/\d/g) || []).length > 60) return null;
  let t = cleaned.replace(/^\+/, '');
  if (t.endsWith('.')) t = t.slice(0, -1);
  return Rational.parse(t);
}

/** Оставляет в поле суммы только цифры и один разделитель. */
export function sanitizeAmountInput(text, allowNegative = false) {
  let out = '', sep = false;
  [...String(text)].forEach((c, i) => {
    if (c >= '0' && c <= '9') out += c;
    else if ((c === '.' || c === ',') && !sep) { sep = true; out += ','; }
    else if (allowNegative && i === 0 && (c === '-' || c === '−')) out += '-';
  });
  return out.slice(0, 40);
}

/** Красивое значение поля ввода: "1983,5" → "1 983,5" (для показа в списках). */
export function prettyInput(text, sep = ',') {
  const v = parseUserNumber(text);
  return v ? format(v.toExactDecimal(), sep) : text;
}

/** "150000+25000*2" → "150 000 + 25 000 × 2". */
export function prettyExpression(expr, sep = ',') {
  let out = '', i = 0;
  while (i < expr.length) {
    const c = expr[i];
    if ((c >= '0' && c <= '9') || c === '.') {
      const start = i;
      while (i < expr.length && ((expr[i] >= '0' && expr[i] <= '9') || expr[i] === '.')) i++;
      const num = expr.slice(start, i);
      const dot = num.indexOf('.');
      out += dot >= 0 ? groupDigits(num.slice(0, dot)) + sep + num.slice(dot + 1) : groupDigits(num);
      continue;
    }
    if (c === '+') out += ' + ';
    else if (c === '-') {
      const prev = expr[i - 1];
      out += prev === undefined || '+-*/('.includes(prev) ? '−' : ' − ';
    } else if (c === '*') out += ' × ';
    else if (c === '/') out += ' ÷ ';
    else out += c;
    i++;
  }
  return out;
}
