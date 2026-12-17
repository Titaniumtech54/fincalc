// Данные приложения: хранятся ТОЛЬКО на устройстве (localStorage), никуда не отправляются.
// Структура записей совпадает с Android-версией (Room-сущности), поэтому резервные копии
// переносятся между Android и iPhone в обе стороны.
import { Rational, ZERO } from './rational.js';
import { evaluatePreview, trimIncompleteTail, closeParentheses, Err } from './evaluator.js';
import { store as storeValue, parseUserNumber } from './format.js';
import * as P2P from './p2p.js';
import { sha256Hex } from './sha256.js';
import { MAX_LENGTH as EXPR_MAX } from './input.js';

export const APP_VERSION = '1.2.0-ios';
export const STORAGE_KEY = 'finance-calculator.v1';
export const BACKUP_FORMAT = 'finance-calculator-backup';
export const BACKUP_VERSION = 3;

export const CURRENCIES = [
  ['KZT', '₸', 'Казахстанский тенге'], ['RUB', '₽', 'Российский рубль'], ['USD', '$', 'Доллар США'],
  ['EUR', '€', 'Евро'], ['UZS', 'сўм', 'Узбекский сум'], ['KGS', 'сом', 'Киргизский сом'],
  ['TRY', '₺', 'Турецкая лира'], ['AED', 'AED', 'Дирхам ОАЭ'], ['CNY', '¥', 'Китайский юань'],
  ['GBP', '£', 'Фунт стерлингов'], ['USDT', 'USDT', 'Tether'],
].map(([code, symbol, title]) => ({ code, symbol, title }));

export const ENTRY_TYPES = [
  ['ACCOUNT', 'Счёт / карта'], ['CASH', 'Наличные'], ['RECEIVABLE', 'Мне должны'], ['DEBT', 'Мой долг'], ['OTHER', 'Другое'],
].map(([id, title]) => ({ id, title }));

export const defaultSettings = () => ({
  theme: 'DARK', currencyCode: 'KZT', currencySymbol: '₸', decimals: 4, copyExact: true,
  displaySeparator: ',', copySeparator: '.', cryptoTicker: 'USDT', lastFee: '0',
});

export const defaultDraft = () => ({
  amount: '', rate: '', fee: '0', serviceId: null, direction: 'BUY', sellAmount: '', sellRate: '', feeMode: 'DEAL',
});

const emptyDb = () => ({
  schema: 1,
  settings: defaultSettings(),
  presets: [], capitalCalcs: [], capitalItems: [], services: [], p2pRecords: [], calcRecords: [],
  p2pDraft: defaultDraft(),
  calcCurrent: { id: null, mode: 'EDITING' },
  capitalCurrent: null,
  ui: { tab: 'p2p' },
});

export function uuid() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') {
    try { return c.randomUUID(); } catch { /* небезопасный контекст */ }
  }
  const b = new Uint8Array(16);
  if (c && c.getRandomValues) c.getRandomValues(b); else for (let i = 0; i < 16; i++) b[i] = (Math.random() * 256) | 0;
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Модуль суммы для хранения: "150000", "0.5". */
const toStorage = (r) => r.abs().toExactDecimal();
const isNum = (s) => typeof s === 'string' && /^-?(\d+\.?\d*|\.\d+)$/.test(s);
const normNum = (s) => (isNum(s) ? Rational.parse(s).toExactDecimal() : s);
export const signedOf = (it) => { const a = isNum(it.amount) ? Rational.parse(it.amount) : ZERO; return it.negative ? a.neg() : a; };

/** Капитал: значение выражения + сумма обязательств. */
export function capitalTotals(expr, items) {
  let manual = ZERO, exprError = null;
  if (expr && expr.trim()) {
    const r = evaluatePreview(expr);
    if (r.ok) manual = r.value;
    else if (r.error !== Err.EMPTY && r.error !== Err.INCOMPLETE) exprError = r.error;
  }
  let obligations = ZERO;
  for (const it of items) obligations = obligations.add(signedOf(it));
  return { manual, exprError, obligations, total: manual.add(obligations) };
}

export class BackupError extends Error {}

export class Store {
  constructor({ storage = null, clock = () => Date.now(), newId = uuid } = {}) {
    this.storage = storage; this.clock = clock; this.newId = newId;
    this.listeners = new Set();
    this.db = this.load();
    this.saveError = null;
  }

  // ---------------- Хранение ----------------
  load() {
    let raw = null;
    try { raw = this.storage?.getItem(STORAGE_KEY); } catch { raw = null; }
    const db = emptyDb();
    if (!raw) return db;
    try {
      const d = JSON.parse(raw);
      for (const k of Object.keys(db)) if (d[k] !== undefined) db[k] = d[k];
      db.settings = { ...defaultSettings(), ...db.settings };
      db.p2pDraft = { ...defaultDraft(), ...db.p2pDraft };
    } catch { /* повреждённые данные — начинаем с чистого листа, старая строка остаётся в резерве */
      try { this.storage?.setItem(STORAGE_KEY + '.corrupt', raw); } catch { /* ignore */ }
    }
    return db;
  }

  persist() {
    try { this.storage?.setItem(STORAGE_KEY, JSON.stringify(this.db)); this.saveError = null; }
    catch (e) { this.saveError = e; }
    for (const l of this.listeners) l();
  }

  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  get settings() { return this.db.settings; }
  updateSettings(patch) { Object.assign(this.db.settings, patch); this.persist(); }
  setUi(patch) { Object.assign(this.db.ui, patch); this.persist(); }

  // ---------------- Калькулятор ----------------
  calcRecord(id) { return this.db.calcRecords.find((r) => r.id === id) ?? null; }
  applyCalcOps(ops) {
    if (!ops.length) return;
    for (const op of ops) {
      if (op.t === 'upsert') {
        const i = this.db.calcRecords.findIndex((r) => r.id === op.record.id);
        if (i >= 0) this.db.calcRecords[i] = op.record; else this.db.calcRecords.push(op.record);
      } else if (op.t === 'delete') {
        this.db.calcRecords = this.db.calcRecords.filter((r) => r.id !== op.id);
      } else if (op.t === 'current') {
        this.db.calcCurrent = { id: op.id, mode: op.mode };
      }
    }
    this.persist();
  }
  calcHistory() { return [...this.db.calcRecords].sort((a, b) => b.updatedAt - a.updatedAt); }
  deleteCalcRecord(id) {
    this.db.calcRecords = this.db.calcRecords.filter((r) => r.id !== id);
    if (this.db.calcCurrent.id === id) this.db.calcCurrent = { id: null, mode: 'EDITING' };
    this.persist();
  }
  clearCalcHistory() { this.db.calcRecords = []; this.db.calcCurrent = { id: null, mode: 'EDITING' }; this.persist(); }

  // ---------------- P2P ----------------
  services() { return [...this.db.services].sort((a, b) => a.position - b.position); }
  createService(name, fee, feeMode = 'DEAL') {
    const pos = Math.max(-1, ...this.db.services.map((s) => s.position)) + 1;
    const s = { id: this.newId(), name: name.trim(), fee: fee.toExactDecimal(), position: pos, createdAt: this.clock(), feeMode };
    this.db.services.push(s); this.persist(); return s;
  }
  updateService(s) {
    const i = this.db.services.findIndex((x) => x.id === s.id);
    if (i >= 0) { this.db.services[i] = { ...s, name: s.name.trim() }; this.persist(); }
  }
  deleteService(id) {
    this.db.services = this.db.services.filter((s) => s.id !== id);
    if (this.db.p2pDraft.serviceId === id) this.db.p2pDraft.serviceId = null;
    this.persist();
  }
  moveService(id, delta) {
    const list = this.services(); const i = list.findIndex((s) => s.id === id); const j = i + delta;
    if (i < 0 || j < 0 || j >= list.length) return;
    list.splice(j, 0, list.splice(i, 1)[0]);
    list.forEach((s, idx) => { s.position = idx; });
    this.persist();
  }
  saveDraft(d) { this.db.p2pDraft = { ...this.db.p2pDraft, ...d }; this.persist(); }

  /** Сохранение расчёта P2P; идентичный последнему не дублируется. true — создана запись. */
  saveRecord({ amount, rate, fee, service, direction, feeMode }) {
    const out = P2P.calculate(amount, rate, fee, direction, feeMode);
    if (!out.ok) return false;
    const r = out.result;
    const a = amount.toExactDecimal(), rt = rate.toExactDecimal(), f = fee.toExactDecimal();
    const last = this.p2pRecords()[0];
    if (last && last.amount === a && last.rate === rt && last.fee === f && last.serviceId === (service?.id ?? null) &&
      last.direction === direction && last.feeMode === feeMode) return false;
    this.db.p2pRecords.push({
      id: this.newId(), createdAt: this.clock(), amount: a, rate: rt, serviceId: service?.id ?? null, serviceName: service?.name ?? null,
      fee: f, feeAmount: storeValue(r.feeAmount), gross: storeValue(r.gross), net: storeValue(r.net),
      currency: this.settings.currencyCode, ticker: this.settings.cryptoTicker, direction, feeMode,
    });
    this.persist();
    return true;
  }
  p2pRecords() { return [...this.db.p2pRecords].sort((a, b) => b.createdAt - a.createdAt); }
  deleteP2PRecord(id) { this.db.p2pRecords = this.db.p2pRecords.filter((r) => r.id !== id); this.persist(); }
  clearP2PRecords() { this.db.p2pRecords = []; this.persist(); }

  // ---------------- Капитал: заготовки ----------------
  presets() { return [...this.db.presets].sort((a, b) => a.position - b.position); }
  createPreset({ name, amount, negative, type = 'OTHER', comment = '' }) {
    const now = this.clock();
    const p = {
      id: this.newId(), name: name.trim(), amount: toStorage(amount), negative: !!negative, type, comment: comment.trim(),
      enabled: true, position: Math.max(-1, ...this.db.presets.map((x) => x.position)) + 1, createdAt: now, updatedAt: now,
    };
    this.db.presets.push(p); this.persist(); return p;
  }
  updatePreset(p) {
    const i = this.db.presets.findIndex((x) => x.id === p.id);
    if (i >= 0) { this.db.presets[i] = { ...p, name: p.name.trim(), updatedAt: this.clock() }; this.persist(); }
  }
  deletePreset(id) { this.db.presets = this.db.presets.filter((p) => p.id !== id); this.persist(); }
  togglePreset(id) {
    const p = this.db.presets.find((x) => x.id === id);
    if (p) { p.enabled = !p.enabled; p.updatedAt = this.clock(); this.persist(); }
  }
  movePreset(id, delta) {
    const list = this.presets(); const i = list.findIndex((p) => p.id === id); const j = i + delta;
    if (i < 0 || j < 0 || j >= list.length) return;
    list.splice(j, 0, list.splice(i, 1)[0]);
    list.forEach((p, idx) => { p.position = idx; });
    this.persist();
  }

  // ---------------- Капитал: расчёты ----------------
  calc(id) { return this.db.capitalCalcs.find((c) => c.id === id) ?? null; }
  items(calcId) { return this.db.capitalItems.filter((i) => i.calcId === calcId).sort((a, b) => a.position - b.position); }

  /** id текущего черновика (создаётся при необходимости). */
  ensureDraft() {
    let d = this.db.capitalCalcs.find((c) => c.isDraft);
    if (!d) {
      const now = this.clock();
      d = { id: this.newId(), createdAt: now, updatedAt: now, savedAt: null, isDraft: true, note: '', total: '0', sourceId: null, expression: '' };
      this.db.capitalCalcs.push(d);
      this.persist();
    }
    return d.id;
  }

  touch(calcId, expression) {
    const c = this.calc(calcId); if (!c) return;
    if (expression !== undefined) c.expression = expression;
    c.updatedAt = this.clock();
    c.total = storeValue(capitalTotals(c.expression, this.items(calcId)).total);
  }

  setExpression(calcId, expr) { this.touch(calcId, expr); this.persist(); }

  /** «Добавить обязательства»: все активные заготовки, которых ещё нет в расчёте. Без дублей. */
  addPresets(calcId) {
    const items = this.items(calcId);
    const existing = new Set(items.map((i) => i.presetId).filter(Boolean));
    const active = this.presets().filter((p) => p.enabled);
    const toAdd = active.filter((p) => !existing.has(p.id));
    const skipped = active.filter((p) => existing.has(p.id)).map((p) => p.name);
    if (!toAdd.length) return { batchId: null, added: [], skipped };
    const batchId = this.newId(), now = this.clock();
    let pos = Math.max(-1, ...items.map((i) => i.position)) + 1;
    const added = toAdd.map((p) => ({
      id: this.newId(), calcId, presetId: p.id, name: p.name, amount: p.amount, negative: p.negative, type: p.type,
      comment: p.comment, position: pos++, batchId, createdAt: now,
    }));
    this.db.capitalItems.push(...added);
    this.touch(calcId); this.persist();
    return { batchId, added, skipped };
  }

  undoBatch(calcId, batchId) {
    const before = this.db.capitalItems.length;
    this.db.capitalItems = this.db.capitalItems.filter((i) => !(i.calcId === calcId && i.batchId === batchId));
    this.touch(calcId); this.persist();
    return before - this.db.capitalItems.length;
  }

  addManual(calcId, { name, amount, negative, type = 'OTHER', comment = '' }) {
    const items = this.items(calcId);
    const it = {
      id: this.newId(), calcId, presetId: null, name: name.trim() || 'Без названия', amount: toStorage(amount), negative: !!negative,
      type, comment: comment.trim(), position: Math.max(-1, ...items.map((i) => i.position)) + 1, batchId: null, createdAt: this.clock(),
    };
    this.db.capitalItems.push(it); this.touch(calcId); this.persist(); return it;
  }

  /** Изменение строки только в этом расчёте (заготовка не меняется). */
  updateItem(id, { name, amount, negative, type }) {
    const it = this.db.capitalItems.find((i) => i.id === id); if (!it) return;
    if (name !== undefined) it.name = name.trim() || it.name;
    if (amount !== undefined) it.amount = toStorage(amount);
    if (negative !== undefined) it.negative = !!negative;
    if (type !== undefined) it.type = type;
    this.touch(it.calcId); this.persist();
  }
  deleteItem(id) {
    const it = this.db.capitalItems.find((i) => i.id === id); if (!it) return;
    this.db.capitalItems = this.db.capitalItems.filter((i) => i.id !== id);
    this.touch(it.calcId); this.persist();
  }
  clearItems(calcId) {
    this.db.capitalItems = this.db.capitalItems.filter((i) => i.calcId !== calcId);
    this.touch(calcId); this.persist();
  }

  /** Сохранить черновик в историю. Пустой или с ошибкой — не сохраняется. */
  saveCapital(calcId, note = '', expression) {
    const c = this.calc(calcId);
    if (!c || !c.isDraft) return false;
    const t0 = trimIncompleteTail(expression ?? c.expression);
    const expr = t0 ? closeParentheses(t0) : '';
    const items = this.items(calcId);
    const t = capitalTotals(expr, items);
    if (t.exprError) return false;
    if (!items.length && !/\d/.test(expr)) return false;
    const now = this.clock();
    Object.assign(c, { isDraft: false, savedAt: now, updatedAt: now, note: note.trim(), expression: expr, total: storeValue(t.total) });
    this.persist();
    return true;
  }

  updateNote(id, note) { const c = this.calc(id); if (c) { c.note = note.trim(); c.updatedAt = this.clock(); this.persist(); } }

  /** Повтор: новый черновик с копией строк; оригинал не меняется, прежний черновик заменяется. */
  repeatCapital(sourceId) {
    const src = this.calc(sourceId); if (!src) return null;
    const old = this.db.capitalCalcs.find((c) => c.isDraft);
    if (old) this.removeCalc(old.id);
    const now = this.clock(), id = this.newId();
    this.db.capitalCalcs.push({ id, createdAt: now, updatedAt: now, savedAt: null, isDraft: true, note: '', total: src.total, sourceId, expression: src.expression });
    this.items(sourceId).forEach((it, i) => this.db.capitalItems.push({ ...it, id: this.newId(), calcId: id, position: i, batchId: null, createdAt: now }));
    this.touch(id); this.persist();
    return id;
  }

  removeCalc(id) {
    this.db.capitalCalcs = this.db.capitalCalcs.filter((c) => c.id !== id);
    this.db.capitalItems = this.db.capitalItems.filter((i) => i.calcId !== id);
  }
  deleteCapital(id) { this.removeCalc(id); this.persist(); }
  clearCapitalHistory() {
    for (const c of this.db.capitalCalcs.filter((x) => !x.isDraft)) this.removeCalc(c.id);
    this.persist();
  }
  capitalHistory() {
    return this.db.capitalCalcs.filter((c) => !c.isDraft).sort((a, b) => (b.savedAt ?? b.updatedAt) - (a.savedAt ?? a.updatedAt));
  }

  // ---------------- Резервная копия ----------------
  backupData() {
    const s = this.db.settings;
    return {
      settings: {
        theme: s.theme, currencyCode: s.currencyCode, currencySymbol: s.currencySymbol, decimals: s.decimals, copyExact: s.copyExact,
        displaySeparator: s.displaySeparator, copySeparator: s.copySeparator, cryptoTicker: s.cryptoTicker, lastFee: s.lastFee,
      },
      presets: this.presets().map((p) => pick(p, PRESET_KEYS)),
      capitalCalcs: this.db.capitalCalcs.map((c) => ({ calc: pick(c, CALC_KEYS), items: this.items(c.id).map((i) => pick(i, ITEM_KEYS)) })),
      services: this.services().map((x) => pick(x, SERVICE_KEYS)),
      p2pRecords: this.p2pRecords().map((r) => pick(r, RECORD_KEYS)),
      calcRecords: this.calcHistory().map((r) => pick(r, CALCREC_KEYS)),
    };
  }

  exportBackup() {
    const data = this.backupData();
    const root = { format: BACKUP_FORMAT, version: BACKUP_VERSION, createdAt: this.clock(), appVersion: APP_VERSION, checksum: checksum(data), data };
    return JSON.stringify(root, null, 2);
  }

  /** Разбор и полная проверка файла без изменения данных. */
  parseBackup(text) {
    let root;
    try { root = JSON.parse(text); } catch { root = null; }
    if (!root || typeof root !== 'object' || Array.isArray(root)) throw new BackupError('Файл повреждён или не является JSON');
    if (root.format !== BACKUP_FORMAT) throw new BackupError('Это не резервная копия Finance Calculator');
    const v = root.version;
    if (!Number.isInteger(v)) throw new BackupError('Не указана версия формата');
    if (v > BACKUP_VERSION) throw new BackupError(`Копия создана более новой версией приложения (формат ${v}). Обновите приложение.`);
    if (v < 1) throw new BackupError(`Неизвестная версия формата: ${v}`);
    if (root.data === undefined) throw new BackupError('В файле нет данных');
    if (typeof root.checksum !== 'string') throw new BackupError('Нет контрольной суммы');
    if (checksum(root.data) !== root.checksum) throw new BackupError('Контрольная сумма не совпадает: файл изменён или повреждён');
    const d = normalizeBackup(root.data);
    validate(d);
    return d;
  }

  /** mode: 'MERGE' (добавить отсутствующее) | 'REPLACE' (заменить всё). */
  importBackup(text, mode) {
    const d = this.parseBackup(text);
    return mode === 'REPLACE' ? this.replaceAll(d) : this.merge(d);
  }

  replaceAll(d) {
    const db = this.db;
    db.presets = d.presets.map((p) => ({ ...p }));
    db.capitalCalcs = d.capitalCalcs.map((c) => ({ ...c.calc }));
    db.capitalItems = d.capitalCalcs.flatMap((c) => c.items.map((i) => ({ ...i })));
    db.services = d.services.map((s) => ({ ...s }));
    db.p2pRecords = d.p2pRecords.map((r) => ({ ...r }));
    db.calcRecords = d.calcRecords.map((r) => ({ ...r }));
    db.settings = { ...defaultSettings(), ...d.settings };
    db.calcCurrent = { id: null, mode: 'EDITING' };
    db.capitalCurrent = null;
    if (db.p2pDraft.serviceId && !db.services.some((s) => s.id === db.p2pDraft.serviceId)) db.p2pDraft.serviceId = null;
    this.persist();
    const total = d.presets.length + d.capitalCalcs.length + d.services.length + d.p2pRecords.length + d.calcRecords.length;
    return { added: total, skipped: 0, mode: 'REPLACE' };
  }

  merge(d) {
    let added = 0, skipped = 0;
    const db = this.db;
    const pIds = new Set(db.presets.map((p) => p.id)), pKeys = new Set(db.presets.map(presetKey));
    let pos = Math.max(-1, ...db.presets.map((p) => p.position)) + 1;
    for (const p of d.presets) {
      if (pIds.has(p.id) || pKeys.has(presetKey(p))) { skipped++; continue; }
      db.presets.push({ ...p, position: pos++ }); pIds.add(p.id); pKeys.add(presetKey(p)); added++;
    }
    const cIds = new Set(db.capitalCalcs.map((c) => c.id));
    const hasDraft = db.capitalCalcs.some((c) => c.isDraft);
    for (const c of d.capitalCalcs) {
      if (cIds.has(c.calc.id) || (c.calc.isDraft && hasDraft)) { skipped++; continue; }
      db.capitalCalcs.push({ ...c.calc }); db.capitalItems.push(...c.items.map((i) => ({ ...i }))); cIds.add(c.calc.id); added++;
    }
    const sIds = new Set(db.services.map((s) => s.id)), sKeys = new Set(db.services.map(serviceKey));
    let sPos = Math.max(-1, ...db.services.map((s) => s.position)) + 1;
    for (const s of d.services) {
      if (sIds.has(s.id) || sKeys.has(serviceKey(s))) { skipped++; continue; }
      db.services.push({ ...s, position: sPos++ }); sIds.add(s.id); sKeys.add(serviceKey(s)); added++;
    }
    const rIds = new Set(db.p2pRecords.map((r) => r.id));
    for (const r of d.p2pRecords) { if (rIds.has(r.id)) { skipped++; continue; } db.p2pRecords.push({ ...r }); rIds.add(r.id); added++; }
    const kIds = new Set(db.calcRecords.map((r) => r.id));
    for (const r of d.calcRecords) { if (kIds.has(r.id)) { skipped++; continue; } db.calcRecords.push({ ...r }); kIds.add(r.id); added++; }
    this.persist();
    return { added, skipped, mode: 'MERGE' };
  }

  /** Полное удаление всех данных с устройства. */
  wipe() { this.db = emptyDb(); this.persist(); }
}

const PRESET_KEYS = ['id', 'name', 'amount', 'negative', 'type', 'comment', 'enabled', 'position', 'createdAt', 'updatedAt'];
const CALC_KEYS = ['id', 'createdAt', 'updatedAt', 'savedAt', 'isDraft', 'note', 'total', 'sourceId', 'expression'];
const ITEM_KEYS = ['id', 'calcId', 'presetId', 'name', 'amount', 'negative', 'type', 'comment', 'position', 'batchId', 'createdAt'];
const SERVICE_KEYS = ['id', 'name', 'fee', 'position', 'createdAt', 'feeMode'];
const RECORD_KEYS = ['id', 'createdAt', 'amount', 'rate', 'serviceId', 'serviceName', 'fee', 'feeAmount', 'gross', 'net', 'currency', 'ticker', 'direction', 'feeMode'];
const CALCREC_KEYS = ['id', 'expression', 'result', 'resultExact', 'status', 'createdAt', 'updatedAt'];

function pick(o, keys) { const r = {}; for (const k of keys) r[k] = o[k] === undefined ? null : o[k]; return r; }

/** Контрольная сумма: SHA-256 компактной JSON-записи data (как в Android-версии). */
export function checksum(data) { return sha256Hex(JSON.stringify(data)); }

const presetKey = (p) => `${String(p.name).trim().toLowerCase()}|${normNum(p.amount)}|${p.negative}`;
const serviceKey = (s) => `${String(s.name).trim().toLowerCase()}|${normNum(s.fee)}|${s.feeMode}`;

function bad(msg) { throw new BackupError(msg); }
const str = (v, what) => (typeof v === 'string' ? v : bad(`Неверная структура данных: ${what}`));
const strOrNull = (v, what) => (v == null ? null : str(v, what));
const int = (v, what) => (Number.isSafeInteger(v) ? v : bad(`Неверная структура данных: ${what}`));
const intOrNull = (v, what) => (v == null ? null : int(v, what));
const bool = (v, what) => (typeof v === 'boolean' ? v : bad(`Неверная структура данных: ${what}`));
const arr = (v, what) => (Array.isArray(v) ? v : bad(`Неверная структура данных: ${what}`));

/** Приведение данных копии (версии 1–3) к текущей структуре с умолчаниями. */
function normalizeBackup(d) {
  if (!d || typeof d !== 'object') bad('Неверная структура данных');
  const s = d.settings && typeof d.settings === 'object' ? d.settings : {};
  const settings = { ...defaultSettings() };
  for (const k of Object.keys(settings)) if (s[k] !== undefined && typeof s[k] === typeof settings[k]) settings[k] = s[k];
  if (![2, 3, 4].includes(settings.decimals)) settings.decimals = 4;
  if (!['DARK', 'LIGHT', 'SYSTEM'].includes(settings.theme)) settings.theme = 'DARK';
  return {
    settings,
    presets: arr(d.presets ?? [], 'presets').map((p) => ({
      id: str(p.id, 'presets.id'), name: str(p.name, 'presets.name'), amount: str(p.amount, 'presets.amount'), negative: bool(p.negative, 'presets.negative'),
      type: str(p.type ?? 'OTHER', 'presets.type'), comment: str(p.comment ?? '', 'presets.comment'), enabled: bool(p.enabled, 'presets.enabled'),
      position: int(p.position, 'presets.position'), createdAt: int(p.createdAt, 'presets.createdAt'), updatedAt: int(p.updatedAt, 'presets.updatedAt'),
    })),
    capitalCalcs: arr(d.capitalCalcs ?? [], 'capitalCalcs').map((c) => ({
      calc: {
        id: str(c.calc?.id, 'calc.id'), createdAt: int(c.calc.createdAt, 'calc.createdAt'), updatedAt: int(c.calc.updatedAt, 'calc.updatedAt'),
        savedAt: intOrNull(c.calc.savedAt, 'calc.savedAt'), isDraft: bool(c.calc.isDraft, 'calc.isDraft'), note: str(c.calc.note ?? '', 'calc.note'),
        total: str(c.calc.total, 'calc.total'), sourceId: strOrNull(c.calc.sourceId, 'calc.sourceId'), expression: str(c.calc.expression ?? '', 'calc.expression'),
      },
      items: arr(c.items ?? [], 'items').map((i) => ({
        id: str(i.id, 'items.id'), calcId: str(i.calcId, 'items.calcId'), presetId: strOrNull(i.presetId, 'items.presetId'), name: str(i.name, 'items.name'),
        amount: str(i.amount, 'items.amount'), negative: bool(i.negative, 'items.negative'), type: str(i.type ?? 'OTHER', 'items.type'),
        comment: str(i.comment ?? '', 'items.comment'), position: int(i.position, 'items.position'), batchId: strOrNull(i.batchId, 'items.batchId'),
        createdAt: int(i.createdAt, 'items.createdAt'),
      })),
    })),
    services: arr(d.services ?? [], 'services').map((x) => ({
      id: str(x.id, 'services.id'), name: str(x.name, 'services.name'), fee: str(x.fee, 'services.fee'), position: int(x.position, 'services.position'),
      createdAt: int(x.createdAt, 'services.createdAt'), feeMode: str(x.feeMode ?? 'DEAL', 'services.feeMode'),
    })),
    p2pRecords: arr(d.p2pRecords ?? [], 'p2pRecords').map((r) => ({
      id: str(r.id, 'p2p.id'), createdAt: int(r.createdAt, 'p2p.createdAt'), amount: str(r.amount, 'p2p.amount'), rate: str(r.rate, 'p2p.rate'),
      serviceId: strOrNull(r.serviceId, 'p2p.serviceId'), serviceName: strOrNull(r.serviceName, 'p2p.serviceName'), fee: str(r.fee, 'p2p.fee'),
      feeAmount: str(r.feeAmount, 'p2p.feeAmount'), gross: str(r.gross, 'p2p.gross'), net: str(r.net, 'p2p.net'), currency: str(r.currency, 'p2p.currency'),
      ticker: str(r.ticker, 'p2p.ticker'), direction: str(r.direction ?? 'BUY', 'p2p.direction'), feeMode: str(r.feeMode ?? 'DEAL', 'p2p.feeMode'),
    })),
    calcRecords: arr(d.calcRecords ?? [], 'calcRecords').map((r) => ({
      id: str(r.id, 'calc.id'), expression: str(r.expression, 'calc.expression'), result: strOrNull(r.result, 'calc.result'),
      resultExact: bool(r.resultExact, 'calc.resultExact'), status: str(r.status, 'calc.status'), createdAt: int(r.createdAt, 'calc.createdAt'),
      updatedAt: int(r.updatedAt, 'calc.updatedAt'),
    })),
  };
}

function validate(d) {
  const num = (s, what) => { if (!isNum(s)) bad(`Некорректное число в «${what}»: ${s}`); };
  const mode = (m) => { if (m !== 'DEAL' && m !== 'ON_TOP') bad(`Неизвестный способ комиссии: ${m}`); };
  d.presets.forEach((p) => num(p.amount, p.name));
  d.capitalCalcs.forEach((c) => {
    num(c.calc.total, 'итог расчёта');
    if (c.calc.expression.length > EXPR_MAX || /[^0-9.+\-*/%()]/.test(c.calc.expression)) bad('Некорректное выражение в расчёте капитала');
    c.items.forEach((i) => { if (i.calcId !== c.calc.id) bad('Нарушена связь строк и расчётов'); num(i.amount, i.name); });
  });
  d.services.forEach((s) => { num(s.fee, s.name); mode(s.feeMode); });
  d.p2pRecords.forEach((r) => {
    num(r.amount, 'сумма'); num(r.rate, 'курс'); num(r.fee, 'комиссия'); num(r.net, 'итог');
    if (r.direction !== 'BUY' && r.direction !== 'SELL') bad(`Неизвестный тип сделки P2P: ${r.direction}`);
    mode(r.feeMode);
  });
  d.calcRecords.forEach((r) => { if (r.status !== 'DRAFT' && r.status !== 'DONE') bad('Неизвестный статус записи калькулятора'); });
}

export { parseUserNumber };
