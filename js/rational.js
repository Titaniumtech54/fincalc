// Точное рациональное число num/den на BigInt (порт Rational.kt).
// Никаких Number/float для денег: все промежуточные значения точные,
// округление — только при превращении в текст.
// Инвариант: den > 0n, gcd(|num|, den) = 1n.

const abs = (a) => (a < 0n ? -a : a);

export function gcd(a, b) {
  a = abs(a); b = abs(b);
  while (b !== 0n) { const t = a % b; a = b; b = t; }
  return a;
}

export class DivisionByZero extends Error {
  constructor() { super('Division by zero'); this.name = 'DivisionByZero'; }
}

export class Rational {
  constructor(num, den) { this.num = num; this.den = den; Object.freeze(this); }

  static of(num, den = 1n) {
    num = BigInt(num); den = BigInt(den);
    if (den === 0n) throw new DivisionByZero();
    if (num === 0n) return ZERO;
    if (den < 0n) { num = -num; den = -den; }
    const g = gcd(num, den);
    if (g !== 1n) { num /= g; den /= g; }
    return new Rational(num, den);
  }

  /** Разбор десятичной строки "-123.45" / "0.5" / "7" (точка). */
  static parse(text) {
    const m = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(String(text).trim());
    if (!m || (m[2] === '' && (m[3] ?? '') === '')) throw new SyntaxError('Bad number: ' + text);
    const frac = m[3] ?? '';
    const digits = (m[2] || '0') + frac;
    let n = BigInt(digits);
    if (m[1] === '-') n = -n;
    return Rational.of(n, 10n ** BigInt(frac.length));
  }

  add(o) { return this.den === o.den ? Rational.of(this.num + o.num, this.den) : Rational.of(this.num * o.den + o.num * this.den, this.den * o.den); }
  sub(o) { return this.den === o.den ? Rational.of(this.num - o.num, this.den) : Rational.of(this.num * o.den - o.num * this.den, this.den * o.den); }
  mul(o) { return Rational.of(this.num * o.num, this.den * o.den); }
  div(o) {
    if (o.num === 0n) throw new DivisionByZero();
    return Rational.of(this.num * o.den, this.den * o.num);
  }
  neg() { return this.num === 0n ? this : new Rational(-this.num, this.den); }
  abs() { return this.num < 0n ? this.neg() : this; }
  get sign() { return this.num > 0n ? 1 : this.num < 0n ? -1 : 0; }
  get isZero() { return this.num === 0n; }
  get isInteger() { return this.den === 1n; }
  cmp(o) { const a = this.num * o.den, b = o.num * this.den; return a < b ? -1 : a > b ? 1 : 0; }
  equals(o) { return o instanceof Rational && this.num === o.num && this.den === o.den; }

  /** Конечная ли десятичная дробь (знаменатель = 2^a·5^b). */
  get isTerminating() {
    let d = this.den;
    while (d % 2n === 0n) d /= 2n;
    while (d % 5n === 0n) d /= 5n;
    return d === 1n;
  }

  /** Точная десятичная запись (только для конечных дробей), без лишних нулей. */
  toExactDecimal() {
    if (!this.isTerminating) throw new Error('Non-terminating decimal');
    let d = this.den, a = 0, b = 0;
    while (d % 2n === 0n) { d /= 2n; a++; }
    while (d % 5n === 0n) { d /= 5n; b++; }
    const scale = Math.max(a, b);
    const scaled = this.num * (10n ** BigInt(scale) / this.den);
    return stripZeros(unscaledToString(scaled, scale));
  }

  /** Округление HALF_UP (от нуля на половине) до scale знаков, без лишних нулей. */
  toFixed(scale) {
    const neg = this.num < 0n;
    const n = abs(this.num) * 10n ** BigInt(scale);
    let q = n / this.den;
    const r = n % this.den;
    if (r * 2n >= this.den) q += 1n;
    if (q === 0n) return '0';
    return stripZeros(unscaledToString(neg ? -q : q, scale));
  }

  toString() { return this.isInteger ? this.num.toString() : `${this.num}/${this.den}`; }
}

/** Целое unscaled со scale знаками → "-12.3400". */
function unscaledToString(v, scale) {
  const neg = v < 0n;
  let s = abs(v).toString();
  if (scale > 0) {
    s = s.padStart(scale + 1, '0');
    s = s.slice(0, s.length - scale) + '.' + s.slice(s.length - scale);
  }
  return (neg ? '-' : '') + s;
}

/** "12.3400" → "12.34", "5.000" → "5", "-0.0" → "0". */
export function stripZeros(s) {
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  if (/^-?0$/.test(s)) return '0';
  return s;
}

export const ZERO = new Rational(0n, 1n);
export const ONE = new Rational(1n, 1n);
export const HUNDRED = new Rational(100n, 1n);
