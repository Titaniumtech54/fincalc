// P2P (порт P2PMath). Все промежуточные значения точные, без округления.
//   Покупка (BUY):  сделка = Сумма ÷ Курс          (в криптовалюте)
//   Продажа (SELL): сделка = Количество × Цена     (в валюте)
//   DEAL   — комиссия от суммы сделки:          итог = сделка × (1 − К/100)
//   ON_TOP — комиссия сверху (от суммы к получению): итог = сделка ÷ (1 + К/100)
import { Rational, ONE, HUNDRED, ZERO } from './rational.js';
import { parseUserNumber } from './format.js';

export const BUY = 'BUY', SELL = 'SELL', DEAL = 'DEAL', ON_TOP = 'ON_TOP';

export const P2PError = Object.freeze({
  NO_AMOUNT: 'NO_AMOUNT', NO_RATE: 'NO_RATE', RATE_ZERO: 'RATE_ZERO', NEGATIVE: 'NEGATIVE', FEE_RANGE: 'FEE_RANGE',
});

export function applyFee(gross, feePercent, feeMode) {
  const k = feePercent.div(HUNDRED);
  const net = feeMode === ON_TOP ? gross.div(ONE.add(k)) : gross.mul(ONE.sub(k));
  return { gross, feeAmount: gross.sub(net), net };
}

export function exact(amount, rate, feePercent, direction, feeMode) {
  const gross = direction === SELL ? amount.mul(rate) : amount.div(rate);
  return applyFee(gross, feePercent, feeMode);
}

/** amount, rate, fee — Rational | null. */
export function calculate(amount, rate, fee, direction = BUY, feeMode = DEAL) {
  if (amount == null) return { ok: false, error: P2PError.NO_AMOUNT };
  if (rate == null) return { ok: false, error: P2PError.NO_RATE };
  if (rate.isZero) return { ok: false, error: P2PError.RATE_ZERO };
  if (amount.sign < 0 || rate.sign < 0) return { ok: false, error: P2PError.NEGATIVE };
  const f = fee ?? ZERO;
  if (f.sign < 0 || f.cmp(HUNDRED) > 0) return { ok: false, error: P2PError.FEE_RANGE };
  return { ok: true, result: exact(amount, rate, f, direction, feeMode) };
}

/** Из текста полей ввода ("1 983,05", "500", "0,9"). Пустая комиссия = 0. */
export function calculateText(amount, rate, fee, direction, feeMode) {
  const f = !fee || !String(fee).trim() ? ZERO : parseUserNumber(fee) ?? Rational.of(-1n);
  return calculate(parseUserNumber(amount), parseUserNumber(rate), f, direction, feeMode);
}

/** Точный пересчёт из сохранённых строк ("1983.05", "500", "0.9"). */
export function recompute(amount, rate, fee, direction, feeMode = DEAL) {
  return exact(Rational.parse(amount), Rational.parse(rate), Rational.parse(fee), direction === SELL ? SELL : BUY, feeMode === ON_TOP ? ON_TOP : DEAL);
}

export const p2pErrorText = {
  NO_AMOUNT: 'Введите сумму',
  NO_RATE: 'Введите курс',
  RATE_ZERO: 'Курс не может быть нулём',
  NEGATIVE: 'Значения не могут быть отрицательными',
  FEE_RANGE: 'Комиссия должна быть от 0 до 100%',
};
