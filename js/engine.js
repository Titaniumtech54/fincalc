// Логика калькулятора и его истории — чистый конечный автомат (порт CalculatorEngine.kt).
//  1. Первое нажатие создаёт ОДНУ черновую запись (DRAFT); изменения обновляют её же.
//  2. «=» записывает результат (DONE). Без «=» запись остаётся черновиком.
//  3. Новое выражение после «=» или AC — новая запись. Стёртое до пустого — удаляется.
//  4. Завершённые записи из истории не меняются: правка создаёт копию.
import * as Input from './input.js';
import { evaluate, trimIncompleteTail, closeParentheses, Err } from './evaluator.js';
import { format } from './format.js';

export const EDITING = 'EDITING', FINISHED = 'FINISHED', VIEWING = 'VIEWING';
export const DRAFT = 'DRAFT', DONE = 'DONE';

export const emptyState = () => ({ expression: '', recordId: null, createdAt: 0, mode: EDITING, result: null });

export function press(s, key, now, newId) {
  if (s.mode !== EDITING) {
    switch (key.t) {
      case 'digit': case 'dot': case 'open':
        return edit(emptyState(), Input.apply('', key), now, newId);
      case 'op': case 'pct': {
        const base = s.result ? Input.fromResult(s.expression, s.result) : s.expression;
        return edit(emptyState(), Input.apply(base, key), now, newId);
      }
      case 'close': return { state: s, ops: [] };
      case 'clear': return { state: emptyState(), ops: [{ t: 'current', id: null, mode: EDITING }] };
      case 'back': {
        const shorter = s.expression.slice(0, -1);
        if (s.mode === FINISHED && s.recordId) {
          return edit({ ...emptyState(), expression: s.expression, recordId: s.recordId, createdAt: s.createdAt }, shorter, now, newId);
        }
        return edit(emptyState(), shorter, now, newId);
      }
      default: return { state: s, ops: [] };
    }
  }
  if (key.t === 'clear') return { state: emptyState(), ops: [{ t: 'current', id: null, mode: EDITING }] };
  const next = Input.apply(s.expression, key);
  if (next === s.expression && key.t !== 'back' && s.expression.length >= Input.MAX_LENGTH - 2) {
    return { state: s, ops: [], error: Err.TOO_LONG };
  }
  return edit(s, next, now, newId);
}

/** Клавиша «000». */
export function pressThousands(s, now, newId) {
  if (s.mode !== EDITING) return { state: s, ops: [] };
  return edit(s, Input.thousands(s.expression), now, newId);
}

function edit(s, expr, now, newId) {
  if (expr === s.expression && s.recordId) return { state: s, ops: [] };
  if (!expr) {
    const ops = [];
    if (s.recordId) ops.push({ t: 'delete', id: s.recordId });
    ops.push({ t: 'current', id: null, mode: EDITING });
    return { state: emptyState(), ops };
  }
  const id = s.recordId ?? newId();
  const created = s.recordId ? s.createdAt : now;
  const state = { expression: expr, recordId: id, createdAt: created, mode: EDITING, result: null };
  const rec = { id, expression: expr, result: null, resultExact: true, status: DRAFT, createdAt: created, updatedAt: now };
  const ops = [{ t: 'upsert', record: rec }];
  if (!s.recordId) ops.push({ t: 'current', id, mode: EDITING });
  return { state, ops };
}

/** «=»: хвостовые операторы и «(» отбрасываются, недостающие «)» дописываются. */
export function equals(s, now, newId) {
  if (s.mode !== EDITING || !s.expression) return { state: s, ops: [] };
  const trimmed = trimIncompleteTail(s.expression);
  if (!trimmed) return { state: s, ops: [], error: Err.EMPTY };
  const full = closeParentheses(trimmed);
  const r = evaluate(full);
  if (!r.ok) return { state: s, ops: [], error: r.error };
  const id = s.recordId ?? newId();
  const created = s.recordId ? s.createdAt : now;
  const [text, exact] = storedResult(r.value);
  const rec = { id, expression: full, result: text, resultExact: exact, status: DONE, createdAt: created, updatedAt: now };
  return {
    state: { expression: full, recordId: id, createdAt: created, mode: FINISHED, result: r.value },
    ops: [{ t: 'upsert', record: rec }, { t: 'current', id, mode: FINISHED }],
  };
}

export function open(record) {
  if (record.status === DRAFT) {
    return { state: { ...emptyState(), expression: record.expression, recordId: record.id, createdAt: record.createdAt }, ops: [{ t: 'current', id: record.id, mode: EDITING }] };
  }
  const r = evaluate(record.expression);
  return {
    state: { expression: record.expression, recordId: record.id, createdAt: record.createdAt, mode: VIEWING, result: r.ok ? r.value : null },
    ops: [{ t: 'current', id: record.id, mode: VIEWING }],
  };
}

export function restore(record, mode) {
  if (!record) return emptyState();
  if (record.status === DRAFT) return { ...emptyState(), expression: record.expression, recordId: record.id, createdAt: record.createdAt };
  const r = evaluate(record.expression);
  return { expression: record.expression, recordId: record.id, createdAt: record.createdAt, mode: mode === FINISHED ? FINISHED : VIEWING, result: r.ok ? r.value : null };
}

/** Результат для хранения: точный, если конечная дробь, иначе 30 знаков. */
export function storedResult(v) {
  return v.isTerminating ? [format(v.toExactDecimal(), '.', false), true] : [format(v.toFixed(30), '.', false), false];
}
