// Finance Calculator для iPhone (PWA). Полностью офлайн: никаких сетевых запросов,
// данные хранятся только на устройстве. Вкладки: P2P (главная) → Калькулятор → Капитал.
import { Rational, ZERO } from './rational.js';
import { evaluatePreview, errorText } from './evaluator.js';
import * as F from './format.js';
import * as P2P from './p2p.js';
import * as Engine from './engine.js';
import * as Input from './input.js';
import { Store, CURRENCIES, ENTRY_TYPES, capitalTotals, signedOf, APP_VERSION, BackupError } from './store.js';

// Версия «одним файлом» (открывается прямо в браузере, без сервера): без service worker и подсказки об установке.
const SINGLE = typeof window !== 'undefined' && window.__FC_SINGLE === true;
// Страница внутри рамки (например, просмотр на claude.ai): скачивание файлов там запрещено.
const FRAMED = (() => { try { return window.self !== window.top; } catch { return true; } })();

// ---------------------------------------------------------------- хранилище
function safeStorage() {
  try { const s = window.localStorage; const k = '__t'; s.setItem(k, '1'); s.removeItem(k); return s; } catch { return null; }
}
const storage = safeStorage();
const store = new Store({ storage });
const S = () => store.settings;

// ---------------------------------------------------------------- утилиты
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ic = (n) => `<svg aria-hidden="true"><use href="#i-${n}"/></svg>`;
const dec = () => S().decimals;
const sep = () => S().displaySeparator || ',';
const fmt = (r) => F.displayText(r, dec(), sep());
const fmtSigned = (r) => F.signed(r, dec(), sep());
const fmtStored = (s) => { try { return fmt(Rational.parse(s)); } catch { return esc(s); } };
const plainNum = (s) => { try { return F.format(Rational.parse(s).toExactDecimal(), sep()); } catch { return s; } };
const sym = () => S().currencySymbol;
const ticker = () => S().cryptoTicker || 'USDT';
const now = () => Date.now();

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const pad = (n) => String(n).padStart(2, '0');
const dayStart = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
function dayTitle(t) {
  const d0 = dayStart(t), today = dayStart(now());
  if (d0 === today) return 'Сегодня';
  const y = new Date(today); y.setDate(y.getDate() - 1);
  if (d0 === y.getTime()) return 'Вчера';
  const d = new Date(t);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() !== new Date().getFullYear() ? ' ' + d.getFullYear() : ''}`;
}
const timeOf = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const dateTime = (t) => { const d = new Date(t); return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${timeOf(t)}`; };

// ---------------------------------------------------------------- уведомления
let toastTimer = 0;
function toast(msg, action) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ''}`;
  if (action) $('button', el).onclick = () => { hideToast(); action.run(); };
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? 5000 : 2200);
}
function hideToast() { $('#toast').classList.remove('show'); }

/** Копирование в буфер (только по нажатию). Запасной путь — execCommand для старых iOS. */
async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* запасной путь ниже */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px';
    document.body.appendChild(ta);
    const range = document.createRange(); range.selectNodeContents(ta);
    const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    ta.remove(); sel.removeAllRanges();
    return ok;
  } catch { return false; }
}
async function copyAndTell(text) {
  const ok = await copyToClipboard(text);
  toast(ok ? `Скопировано: ${text}` : 'Не удалось скопировать');
  return ok;
}

// ---------------------------------------------------------------- листы (модальные окна)
const sheetStack = [];
function openSheet({ title, subtitle = '', full = false, body, mount, head = '', onClose, id = '' }) {
  const wrap = document.createElement('div');
  wrap.className = 'sheet-wrap';
  wrap.innerHTML = `<div class="scrim"></div><section class="sheet ${full ? 'full' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}" ${id ? `id="${id}"` : ''}>
    <div class="grab"></div>
    <div class="sheet-head"><div class="grow"><h2>${esc(title)}</h2>${subtitle ? `<p class="sub">${esc(subtitle)}</p>` : ''}</div>${head}
      <button class="round" data-close aria-label="Закрыть">${ic('close')}</button></div>
    <div class="sheet-body"></div></section>`;
  $('#sheets').appendChild(wrap);
  const api = {
    root: wrap, body: $('.sheet-body', wrap),
    set(html) { api.body.innerHTML = html; mount?.(api); },
    setSubtitle(t) { const p = $('.sheet-head .sub', wrap); if (p) p.textContent = t; },
    close() {
      const i = sheetStack.indexOf(api); if (i >= 0) sheetStack.splice(i, 1);
      wrap.remove(); onClose?.();
    },
  };
  $('.scrim', wrap).onclick = () => api.close();
  $('[data-close]', wrap).onclick = () => api.close();
  sheetStack.push(api);
  api.set(typeof body === 'function' ? body() : body);
  return api;
}
function closeAllSheets() { while (sheetStack.length) sheetStack[sheetStack.length - 1].close(); }

function confirmSheet(title, text, okLabel = 'Удалить', danger = true) {
  return new Promise((resolve) => {
    let done = false;
    const sh = openSheet({
      title, body: `<p class="muted">${esc(text)}</p><div class="row" style="margin-top:16px"><button class="btn grow" data-no>Отмена</button>
        <button class="btn grow ${danger ? 'danger' : 'primary'}" data-yes>${esc(okLabel)}</button></div>`,
      onClose: () => { if (!done) resolve(false); },
    });
    $('[data-no]', sh.root).onclick = () => { done = true; sh.close(); resolve(false); };
    $('[data-yes]', sh.root).onclick = () => { done = true; sh.close(); resolve(true); };
  });
}

// ---------------------------------------------------------------- общие поля
function field({ id, label, value = '', suffix = '', mode = 'decimal', cls = '', placeholder = '0', type = 'text', max = 40 }) {
  return `<label class="field ${cls}"><span>${esc(label)}</span><div class="box">
    <input id="${id}" type="${type}" inputmode="${mode}" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="done"
      maxlength="${max}" placeholder="${esc(placeholder)}" value="${esc(value)}">${suffix ? `<b class="sfx">${esc(suffix)}</b>` : ''}</div></label>`;
}
function bindAmount(input, onChange, allowNegative = false) {
  input.addEventListener('input', () => {
    const clean = F.sanitizeAmountInput(input.value, allowNegative);
    if (clean !== input.value) {
      const pos = input.selectionStart - (input.value.length - clean.length);
      input.value = clean;
      try { input.setSelectionRange(Math.max(0, pos), Math.max(0, pos)); } catch { /* ignore */ }
    }
    onChange(input.value);
  });
}
function dateFilterHtml(state) {
  const opts = [['all', 'Все'], ['today', 'Сегодня'], ['week', '7 дней'], ['month', '30 дней'], ['custom', 'Период']];
  return `<div class="chips scroll" data-range>${opts.map(([k, t]) => `<button class="chip" data-r="${k}" aria-pressed="${state.range === k}">${t}</button>`).join('')}</div>
    ${state.range === 'custom' ? `<div class="dates"><input type="date" data-from value="${esc(state.from)}" aria-label="С даты"><input type="date" data-to value="${esc(state.to)}" aria-label="По дату"></div>` : ''}`;
}
function inRange(t, st) {
  const today = dayStart(now());
  switch (st.range) {
    case 'today': return t >= today;
    case 'week': return t >= today - 6 * 86400000;
    case 'month': return t >= today - 29 * 86400000;
    case 'custom': {
      const p = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : null; };
      const a = p(st.from), b = p(st.to);
      return (a == null || t >= a) && (b == null || t < b + 86400000);
    }
    default: return true;
  }
}
function bindFilters(root, st, rerender) {
  $$('[data-r]', root).forEach((b) => { b.onclick = () => { st.range = b.dataset.r; rerender(true); }; });
  const f = $('[data-from]', root), t = $('[data-to]', root);
  if (f) f.onchange = () => { st.from = f.value; rerender(true); };
  if (t) t.onchange = () => { st.to = t.value; rerender(true); };
  const q = $('[data-q]', root);
  if (q) q.oninput = () => { st.q = q.value; rerender(false); };
}
const normQ = (q) => q.trim().toLowerCase().replace(/[\s ]/g, '').replace(/,/g, '.');
const searchBox = (st, ph) => `<div class="search">${ic('search')}<input data-q type="search" placeholder="${esc(ph)}" value="${esc(st.q)}" autocomplete="off"></div>`;

// ---------------------------------------------------------------- шапка и вкладки
let tab = 'p2p';
function header(title, subtitle, actions) {
  $('#title').textContent = title;
  $('#subtitle').textContent = subtitle;
  $('#topActions').innerHTML = actions.map((a) => `<button class="round" id="${a.id}" aria-label="${esc(a.label)}">${ic(a.icon)}</button>`).join('');
  actions.forEach((a) => { $('#' + a.id).onclick = a.run; });
}
function setTab(t) {
  tab = t;
  $$('.tab').forEach((b) => b.setAttribute('aria-current', b.dataset.tab === t ? 'page' : 'false'));
  const view = $('#view');
  view.className = t === 'p2p' ? '' : t === 'calc' ? 'fill calc' : 'fill cap';
  view.scrollTop = 0;
  ({ p2p: renderP2P, calc: renderCalc, capital: renderCapital })[t]();
}
$$('.tab').forEach((b) => { b.onclick = () => { if (b.dataset.tab !== tab) setTab(b.dataset.tab); }; });

// ================================================================ P2P
const draft = () => store.db.p2pDraft;
const isSell = () => draft().direction === 'SELL';
const curAmount = () => (isSell() ? draft().sellAmount : draft().amount);
const curRate = () => (isSell() ? draft().sellRate : draft().rate);
const selectedService = () => store.db.services.find((s) => s.id === draft().serviceId) ?? null;
function p2pOutcome() { return P2P.calculateText(curAmount(), curRate(), draft().fee, draft().direction, draft().feeMode); }
const feeShort = (m) => (m === 'ON_TOP' ? 'сверху' : 'от суммы сделки');
function formulaText(sell, mode) {
  const base = sell ? '(Количество × Цена)' : '(Сумма ÷ Курс)';
  return mode === 'ON_TOP' ? `Результат = ${base} ÷ (1 + Комиссия ÷ 100)` : `Результат = ${base} × (1 − Комиссия ÷ 100)`;
}
function p2pErrorText(e, sell) {
  switch (e) {
    case 'NO_AMOUNT': return sell ? 'Введите количество' : 'Введите сумму';
    case 'NO_RATE': return sell ? 'Введите цену' : 'Введите курс';
    case 'RATE_ZERO': return sell ? 'Цена не может быть равна нулю' : 'Курс не может быть равен нулю';
    case 'NEGATIVE': return 'Значения должны быть положительными';
    default: return 'Комиссия должна быть от 0 до 100%';
  }
}

function renderP2P() {
  const sell = isSell(), d = draft();
  header('P2P', sell ? `Продажа: ${ticker()} → ${S().currencyCode}` : `Покупка: ${S().currencyCode} → ${ticker()}`, [
    { id: 'p2p_history', icon: 'history', label: 'История P2P', run: openP2PHistory },
    { id: 'open_settings', icon: 'gear', label: 'Настройки', run: openSettings },
  ]);
  $('#view').innerHTML = `<div class="p2p">
    ${installHint()}
    <div class="seg" role="group" aria-label="Тип сделки">
      <button id="dir_buy" data-dir="BUY" aria-pressed="${!sell}">Купить ${esc(ticker())}</button>
      <button id="dir_sell" data-dir="SELL" aria-pressed="${sell}">Продать ${esc(ticker())}</button>
    </div>
    <div class="pair">
      ${field({ id: 'p2p_amount', label: sell ? `Количество ${ticker()}` : `Сумма, ${sym()}`, value: curAmount() })}
      ${field({ id: 'p2p_rate', label: sell ? `Цена, ${sym()} за 1 ${ticker()}` : `Курс, ${sym()} за 1 ${ticker()}`, value: curRate() })}
    </div>
    <div class="card result" id="p2p_result" aria-live="polite"></div>
    <button class="btn-gold" id="p2p_copy">${ic('copy')}КОПИРОВАТЬ РЕЗУЛЬТАТ</button>
    <div class="row">
      <button class="btn grow" id="p2p_save">Сохранить в историю</button>
      <button class="btn" id="p2p_clear">Очистить</button>
    </div>
    <div class="section"><span>Сервис и комиссия</span><button class="link" id="p2p_services">Управлять</button></div>
    <div class="chips scroll services" id="p2p_svc"></div>
    <div class="card stack">
      <div class="fee-row">
        ${field({ id: 'p2p_fee', label: 'Комиссия', value: d.fee, suffix: '%' })}
        <div><span class="hint" style="display:block;margin:0 0 6px 6px;font-weight:600">Как берёт сервис</span>
          <div class="seg" role="group" aria-label="Способ комиссии">
            <button id="fee_mode_deal" data-mode="DEAL" aria-pressed="${d.feeMode !== 'ON_TOP'}">От сделки</button>
            <button id="fee_mode_on_top" data-mode="ON_TOP" aria-pressed="${d.feeMode === 'ON_TOP'}">Сверху</button>
          </div></div>
      </div>
      <div class="chips" id="p2p_quickfee">${['0', '0,1', '0,5', '0,7', '0,9'].map((v) => `<button class="chip" data-fee="${v}">${v}%</button>`).join('')}</div>
      <p class="hint" id="p2p_fee_hint"></p>
    </div>
  </div>`;
  bindInstallHint();
  $$('[data-dir]').forEach((b) => { b.onclick = () => { store.saveDraft({ direction: b.dataset.dir }); renderP2P(); }; });
  $$('[data-mode]').forEach((b) => { b.onclick = () => setFeeMode(b.dataset.mode); });
  bindAmount($('#p2p_amount'), (v) => { store.saveDraft(isSell() ? { sellAmount: v } : { amount: v }); updateP2P(); });
  bindAmount($('#p2p_rate'), (v) => { store.saveDraft(isSell() ? { sellRate: v } : { rate: v }); updateP2P(); });
  bindAmount($('#p2p_fee'), (v) => setFee(v));
  $$('[data-fee]').forEach((b) => { b.onclick = () => { $('#p2p_fee').value = b.dataset.fee; setFee(b.dataset.fee); }; });
  $('#p2p_copy').onclick = p2pCopy;
  $('#p2p_save').onclick = () => {
    const r = p2pSave();
    toast(r === true ? 'Сохранено в историю' : r === false ? 'Этот расчёт уже в истории' : 'Расчёт не завершён');
  };
  $('#p2p_clear').onclick = () => {
    store.saveDraft(isSell() ? { sellAmount: '', sellRate: '' } : { amount: '', rate: '' });
    renderP2P(); $('#p2p_amount').focus();
  };
  $('#p2p_services').onclick = openServices;
  updateP2P();
}

function updateP2P() {
  const sell = isSell(), d = draft(), out = p2pOutcome();
  const unit = sell ? sym() : ticker();
  const box = $('#p2p_result'); if (!box) return;
  if (out.ok) {
    const r = out.result, net = F.display(r.net, dec(), sep());
    const fee = r.feeAmount.isZero ? 'без комиссии' : `комиссия ${F.display(r.feeAmount, dec(), sep()).exact ? '' : '≈ '}−${F.display(r.feeAmount, dec(), sep()).text} ${unit}`;
    box.className = 'card result';
    box.innerHTML = `<div class="label">${sell ? 'Вы получите' : 'Вы получите'} после комиссии</div>
      <div class="net" id="p2p_net">${net.exact ? '' : '≈ '}${esc(net.text)}<small>${esc(unit)}</small></div>
      <div class="details" id="p2p_details">до комиссии ${esc(fmt(r.gross))} · ${esc(fee)}</div>
      <div class="formula">${esc(formulaText(sell, d.feeMode))}</div>`;
  } else {
    box.className = 'card result empty';
    box.innerHTML = `<div class="label">Итог после комиссии</div><div class="net" id="p2p_net">${esc(p2pErrorText(out.error, sell))}</div>
      <div class="formula">${esc(formulaText(sell, d.feeMode))}</div>`;
  }
  const feeField = $('#p2p_fee')?.closest('.field');
  feeField?.classList.toggle('err', !out.ok && out.error === 'FEE_RANGE');
  // сервисы
  const list = store.services();
  $('#p2p_svc').innerHTML = list.map((s) => `<button class="chip svc" id="svc_${esc(s.id)}" data-svc="${esc(s.id)}" aria-pressed="${s.id === d.serviceId}">
      ${esc(s.name)}<small>${esc(plainNum(s.fee))}%${s.feeMode === 'ON_TOP' ? ' сверху' : ''}</small></button>`).join('') +
    `<button class="chip add svc" id="svc_add">${list.length ? '+ Сервис' : '+ Добавить сервис'}<small>свои комиссии</small></button>`;
  $$('[data-svc]').forEach((b) => { b.onclick = () => selectService(b.dataset.svc); });
  $('#svc_add').onclick = () => openServiceForm(null);
  // подсказка
  const k = F.parseUserNumber(d.fee); const kt = k ? F.format(k.toExactDecimal(), sep(), false) : 'К';
  const what = sell ? 'сделка' : 'сумма в крипте';
  const expl = d.feeMode === 'ON_TOP'
    ? `${what} ÷ (1 + ${kt}%): комиссия ${kt}% от суммы к получению`
    : `${what} × (1 − ${kt}%): комиссия ${kt}% от суммы сделки`;
  const sv = selectedService();
  $('#p2p_fee_hint').textContent = `${expl}. ${sv ? `Запоминается для «${sv.name}»` : 'Запоминается автоматически'}`;
  $$('[data-fee]').forEach((b) => { const v = F.parseUserNumber(b.dataset.fee); b.setAttribute('aria-pressed', String(!!(v && k && v.equals(k)))); });
}

function setFee(v) {
  const sv = selectedService();
  const val = F.parseUserNumber(v);
  const still = sv && val && val.equals(Rational.parse(sv.fee));
  store.saveDraft({ fee: v, serviceId: still ? sv.id : null });
  if (val && val.sign >= 0 && val.cmp(Rational.of(100n)) <= 0) store.updateSettings({ lastFee: val.toExactDecimal() });
  updateP2P();
}
function setFeeMode(m) {
  if (draft().feeMode === m) return;
  store.saveDraft({ feeMode: m });
  const sv = selectedService();
  if (sv && sv.feeMode !== m) store.updateService({ ...sv, feeMode: m });
  $$('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
  updateP2P();
}
function selectService(id) {
  const s = store.db.services.find((x) => x.id === id); if (!s) return;
  if (draft().serviceId === id) store.saveDraft({ serviceId: null });
  else store.saveDraft({ serviceId: id, fee: F.format(s.fee, ',', false), feeMode: s.feeMode });
  $('#p2p_fee').value = draft().fee;
  $$('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === draft().feeMode)));
  updateP2P();
}
function p2pSave() {
  const d = draft();
  const amount = F.parseUserNumber(curAmount()), rate = F.parseUserNumber(curRate());
  const fee = !d.fee || !d.fee.trim() ? ZERO : F.parseUserNumber(d.fee);
  if (!p2pOutcome().ok || !amount || !rate || !fee) return null;
  return store.saveRecord({ amount, rate, fee, service: selectedService(), direction: d.direction, feeMode: d.feeMode });
}
async function p2pCopy() {
  const out = p2pOutcome();
  if (!out.ok) { toast(isSell() ? 'Заполните количество и цену' : 'Заполните сумму и курс'); return; }
  const text = F.copyText(out.result.net, dec(), S().copySeparator, S().copyExact);
  if (await copyAndTell(text)) p2pSave(); // копирование = завершённый расчёт (без дублей)
}

function openServices() {
  const sh = openSheet({
    title: 'Сервисы', subtitle: 'Комиссии для быстрого выбора', full: true,
    body: () => servicesHtml(),
    mount: (api) => {
      $$('[data-up]', api.body).forEach((b) => { b.onclick = () => { store.moveService(b.dataset.up, -1); api.set(servicesHtml()); }; });
      $$('[data-down]', api.body).forEach((b) => { b.onclick = () => { store.moveService(b.dataset.down, 1); api.set(servicesHtml()); }; });
      $$('[data-edit]', api.body).forEach((b) => { b.onclick = () => openServiceForm(store.db.services.find((s) => s.id === b.dataset.edit), () => api.set(servicesHtml())); });
      $$('[data-del]', api.body).forEach((b) => {
        b.onclick = async () => {
          const s = store.db.services.find((x) => x.id === b.dataset.del);
          if (await confirmSheet('Удалить сервис?', `«${s.name}» будет удалён. История расчётов сохранится.`)) { store.deleteService(s.id); api.set(servicesHtml()); }
        };
      });
      $('[data-new]', api.body).onclick = () => openServiceForm(null, () => api.set(servicesHtml()));
    },
    onClose: () => { if (tab === 'p2p') renderP2P(); },
  });
  return sh;
}
function servicesHtml() {
  const list = store.services();
  return `${list.length ? `<div class="list">${list.map((s, i) => `<div class="item">
      <div class="main"><div class="t">${esc(s.name)}</div><div class="s">Комиссия ${esc(plainNum(s.fee))}% · ${feeShort(s.feeMode)}</div></div>
      <button class="icon-btn" data-up="${esc(s.id)}" ${i === 0 ? 'disabled' : ''} aria-label="Выше">${ic('up')}</button>
      <button class="icon-btn" data-down="${esc(s.id)}" ${i === list.length - 1 ? 'disabled' : ''} aria-label="Ниже">${ic('down')}</button>
      <button class="icon-btn" data-edit="${esc(s.id)}" aria-label="Изменить">${ic('edit')}</button>
      <button class="icon-btn danger" data-del="${esc(s.id)}" aria-label="Удалить">${ic('trash')}</button></div>`).join('')}</div>`
    : `<div class="empty"><b>Нет сервисов</b>Добавьте сервисы и их комиссии — например «Walt — 0,9% сверху». Нажатие на карточку подставит комиссию и способ.</div>`}
    <button class="btn-gold" data-new style="margin-top:14px">${ic('plus')}Добавить сервис</button>`;
}
function openServiceForm(s, onDone) {
  let mode = s?.feeMode ?? draft().feeMode ?? 'DEAL';
  const sh = openSheet({
    title: s ? 'Изменить сервис' : 'Новый сервис',
    body: `<div class="stack">
      ${field({ id: 'svc_name', label: 'Название', value: s?.name ?? '', mode: 'text', cls: 'text', placeholder: 'Например, Walt', max: 40 })}
      ${field({ id: 'svc_fee', label: 'Комиссия', value: s ? F.format(s.fee, ',', false) : draft().fee, suffix: '%' })}
      <div><span class="hint" style="display:block;margin:0 0 6px 6px">Как сервис берёт комиссию</span>
      <div class="seg"><button data-m="DEAL">От суммы сделки</button><button data-m="ON_TOP">Сверху</button></div></div>
      <p class="hint" id="svc_err"></p>
      <button class="btn-gold" id="svc_save">${s ? 'Сохранить' : 'Добавить'}</button></div>`,
  });
  const paint = () => $$('[data-m]', sh.root).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.m === mode)));
  paint();
  $$('[data-m]', sh.root).forEach((b) => { b.onclick = () => { mode = b.dataset.m; paint(); }; });
  bindAmount($('#svc_fee', sh.root), () => {});
  $('#svc_save', sh.root).onclick = () => {
    const name = $('#svc_name', sh.root).value.trim();
    const fee = F.parseUserNumber($('#svc_fee', sh.root).value);
    const err = !name ? 'Введите название' : !fee || fee.sign < 0 || fee.cmp(Rational.of(100n)) > 0 ? 'Комиссия должна быть от 0 до 100%' : '';
    if (err) { const e = $('#svc_err', sh.root); e.textContent = err; e.classList.add('err'); return; }
    if (s) {
      store.updateService({ ...s, name, fee: fee.toExactDecimal(), feeMode: mode });
      if (draft().serviceId === s.id) store.saveDraft({ fee: F.format(fee.toExactDecimal(), ',', false), feeMode: mode });
    } else store.createService(name, fee, mode);
    sh.close(); onDone?.();
    if (tab === 'p2p' && !sheetStack.length) renderP2P();
    toast(s ? 'Сервис сохранён' : `Сервис «${name}» добавлен`);
  };
  if (!s) setTimeout(() => $('#svc_name', sh.root)?.focus(), 250);
}

function openP2PHistory() {
  const st = { q: '', range: 'all', from: '', to: '' };
  let sh = null;
  sh = openSheet({
    title: 'История P2P', full: true,
    head: `<button class="round" id="p2p_hist_clear" aria-label="Очистить историю">${ic('trash')}</button>`,
    body: () => `${searchBox(st, 'Поиск: сумма, курс, сервис')}<div style="height:8px"></div>${dateFilterHtml(st)}<div id="p2p_hist_list"></div>`,
    mount: (api) => { sh = api; bindFilters(api.body, st, (full) => (full ? api.set(rebuild()) : paintList())); paintList(); },
  });
  function rebuild() { return `${searchBox(st, 'Поиск: сумма, курс, сервис')}<div style="height:8px"></div>${dateFilterHtml(st)}<div id="p2p_hist_list"></div>`; }
  function paintList() {
    const nq = normQ(st.q);
    const list = store.p2pRecords().filter((r) => inRange(r.createdAt, st) && (!nq ||
      [r.amount, r.rate, r.fee, r.net, r.gross, r.serviceName ?? ''].some((x) => String(x).toLowerCase().includes(nq))));
    sh.setSubtitle(`${list.length} расчётов`);
    const box = $('#p2p_hist_list', sh.root);
    if (!list.length) { box.innerHTML = `<div class="empty"><b>Пока пусто</b>Сохранённые и скопированные расчёты появятся здесь</div>`; return; }
    let html = '', day = '';
    for (const r of list) {
      const dt = dayTitle(r.createdAt);
      if (dt !== day) { html += `<div class="day">${esc(dt)}</div>`; day = dt; }
      const sell = r.direction === 'SELL';
      let res; try { res = P2P.recompute(r.amount, r.rate, r.fee, r.direction, r.feeMode); } catch { res = null; }
      const unitOut = sell ? (CURRENCIES.find((c) => c.code === r.currency)?.symbol ?? r.currency) : r.ticker;
      const unitIn = sell ? r.ticker : (CURRENCIES.find((c) => c.code === r.currency)?.symbol ?? r.currency);
      html += `<div class="item" data-rec="${esc(r.id)}"><div class="main">
          <div class="t"><span class="tag ${sell ? 'sell' : 'buy'}">${sell ? 'Продажа' : 'Покупка'}</span>${esc(plainNum(r.amount))} ${esc(unitIn)} по ${esc(plainNum(r.rate))}</div>
          <div class="s">${timeOf(r.createdAt)} · ${esc(r.serviceName ?? 'без сервиса')} · комиссия ${esc(plainNum(r.fee))}%${r.feeMode === 'ON_TOP' ? ' сверху' : ''}${res ? ` = ${esc(fmt(res.feeAmount))} ${esc(unitOut)}` : ''}</div>
          <div class="v accent" style="text-align:left;margin-top:4px">${esc(res ? fmt(res.net) : fmtStored(r.net))} ${esc(unitOut)}</div></div>
        <button class="icon-btn" data-copy="${esc(r.id)}" aria-label="Скопировать результат">${ic('copy')}</button>
        <button class="icon-btn" data-rep="${esc(r.id)}" aria-label="Повторить расчёт">${ic('repeat')}</button>
        <button class="icon-btn danger" data-del="${esc(r.id)}" aria-label="Удалить">${ic('trash')}</button></div>`;
    }
    box.innerHTML = html;
    const find = (id) => store.db.p2pRecords.find((x) => x.id === id);
    $$('[data-copy]', box).forEach((b) => {
      b.onclick = () => { const r = find(b.dataset.copy); const v = P2P.recompute(r.amount, r.rate, r.fee, r.direction, r.feeMode).net; copyAndTell(F.copyText(v, dec(), S().copySeparator, S().copyExact)); };
    });
    $$('[data-rep]', box).forEach((b) => {
      b.onclick = () => {
        const r = find(b.dataset.rep); const sell = r.direction === 'SELL';
        const a = F.format(r.amount, ',', false), rt = F.format(r.rate, ',', false);
        store.saveDraft({
          direction: r.direction, fee: F.format(r.fee, ',', false), feeMode: r.feeMode,
          serviceId: r.serviceId && store.db.services.some((s) => s.id === r.serviceId) ? r.serviceId : null,
          ...(sell ? { sellAmount: a, sellRate: rt } : { amount: a, rate: rt }),
        });
        closeAllSheets(); setTab('p2p'); toast('Расчёт повторён — можно менять значения');
      };
    });
    $$('[data-del]', box).forEach((b) => { b.onclick = () => { store.deleteP2PRecord(b.dataset.del); paintList(); toast('Запись удалена'); }; });
  }
  $('#p2p_hist_clear', sh.root).onclick = async () => {
    if (await confirmSheet('Очистить историю P2P?', 'Все P2P-расчёты будут удалены.', 'Очистить')) { store.clearP2PRecords(); paintList(); }
  };
}

// ================================================================ Калькулятор
let calcState = Engine.restore(store.calcRecord(store.db.calcCurrent.id), store.db.calcCurrent.mode);
let calcError = null;
const KEYS = [
  ['AC', 'ac', { t: 'clear' }], ['(', 'fn', { t: 'open' }], [')', 'fn', { t: 'close' }], ['÷', 'op', { t: 'op', op: '/' }],
  ['7', '', { t: 'digit', d: '7' }], ['8', '', { t: 'digit', d: '8' }], ['9', '', { t: 'digit', d: '9' }], ['×', 'op', { t: 'op', op: '*' }],
  ['4', '', { t: 'digit', d: '4' }], ['5', '', { t: 'digit', d: '5' }], ['6', '', { t: 'digit', d: '6' }], ['−', 'op', { t: 'op', op: '-' }],
  ['1', '', { t: 'digit', d: '1' }], ['2', '', { t: 'digit', d: '2' }], ['3', '', { t: 'digit', d: '3' }], ['+', 'op', { t: 'op', op: '+' }],
];
const keyId = (k) => ({ clear: 'ac', open: 'open', close: 'close', dot: 'dot', pct: 'pct', back: 'back', eq: 'eq', k000: '000' }[k.t] ?? (k.t === 'digit' ? k.d : { '/': 'div', '*': 'mul', '-': 'sub', '+': 'add' }[k.op]));
function keysHtml(prefix, last) {
  const all = [...KEYS, ...last];
  return `<div class="keys">${all.map(([label, cls, k]) => `<button class="key ${cls}" id="${prefix}_key_${keyId(k)}" data-k='${JSON.stringify(k)}' aria-label="${esc(label === '⌫' ? 'Стереть' : label)}">${label === '⌫' ? ic('back') : esc(label)}</button>`).join('')}</div>`;
}
function bindKeys(root, onKey) {
  $$('[data-k]', root).forEach((b) => {
    const k = JSON.parse(b.dataset.k);
    b.addEventListener('click', () => onKey(k));
  });
}

function renderCalc() {
  header('Калькулятор', 'Точные вычисления', [
    { id: 'calc_history', icon: 'history', label: 'История калькулятора', run: openCalcHistory },
    { id: 'open_settings', icon: 'gear', label: 'Настройки', run: openSettings },
  ]);
  $('#view').innerHTML = `<div class="display" id="calc_display"></div>
    <button class="btn-gold" id="calc_copy">${ic('copy')}КОПИРОВАТЬ РЕЗУЛЬТАТ</button>
    <div class="calc-tools"><button class="btn" id="calc_copy_expr">${ic('copy')}Выражение</button>
      <button class="btn" id="calc_back" aria-label="Стереть">${ic('back')}</button></div>
    ${keysHtml('calc', [['%', 'fn', { t: 'pct' }], ['0', '', { t: 'digit', d: '0' }], [',', '', { t: 'dot' }], ['=', 'eq', { t: 'eq' }]])}`;
  bindKeys($('#view'), calcKey);
  $('#calc_back').onclick = () => calcKey({ t: 'back' });
  $('#calc_copy').onclick = calcCopy;
  $('#calc_copy_expr').onclick = () => {
    if (!calcState.expression) { toast('Выражение пустое'); return; }
    copyAndTell(F.prettyExpression(calcState.expression, sep()).replace(/ /g, ''));
  };
  paintCalc();
}
function calcKey(k) {
  const tr = k.t === 'eq' ? Engine.equals(calcState, now(), store.newId) : Engine.press(calcState, k, now(), store.newId);
  calcState = tr.state; calcError = tr.error ?? null;
  store.applyCalcOps(tr.ops);
  paintCalc();
}
function calcValue() {
  if (calcState.mode !== Engine.EDITING) return calcState.result;
  const r = evaluatePreview(calcState.expression);
  return r.ok ? r.value : null;
}
function paintCalc() {
  const box = $('#calc_display'); if (!box) return;
  const e = calcState.expression;
  if (calcState.mode !== Engine.EDITING && calcState.result) {
    box.innerHTML = `<div class="expr dim" id="calc_expr">${esc(F.prettyExpression(e, sep()))}</div><div class="value" id="calc_result">= ${esc(fmt(calcState.result))}</div>`;
  } else {
    const r = e ? evaluatePreview(e) : null;
    const showPreview = r?.ok && /[+\-*/%(]/.test(e.replace(/^-/, ''));
    box.innerHTML = `<div class="value" id="calc_expr" style="font-size:clamp(30px, 10vw, 48px)">${e ? esc(F.prettyExpression(e, sep())) : '<span class="muted">0</span>'}</div>
      ${calcError ? `<div class="error" id="calc_error">${esc(errorText[calcError])}</div>` : showPreview ? `<div class="preview" id="calc_preview">= ${esc(fmt(r.value))}</div>` : ''}`;
  }
  const ex = $('#calc_expr', box); if (ex) ex.scrollTop = ex.scrollHeight;
}
function calcCopy() {
  const v = calcValue();
  if (!v) { toast('Нечего копировать'); return; }
  copyAndTell(F.copyText(v, dec(), S().copySeparator, S().copyExact));
}

function openCalcHistory() {
  const st = { q: '' };
  const sh = openSheet({
    title: 'История калькулятора', full: true,
    head: `<button class="round" id="calc_hist_clear" aria-label="Очистить историю">${ic('trash')}</button>`,
    body: `${searchBox(st, 'Поиск: выражение или результат')}<div id="calc_hist_list"></div>`,
    mount: (api) => { const q = $('[data-q]', api.body); q.oninput = () => { st.q = q.value; paint(); }; },
  });
  function paint() {
    const nq = normQ(st.q);
    const list = store.calcHistory().filter((r) => !nq || r.expression.includes(nq.replace(/×/g, '*').replace(/÷/g, '/')) || (r.result ?? '').includes(nq));
    sh.setSubtitle(`${list.length} вычислений`);
    const box = $('#calc_hist_list', sh.root);
    if (!list.length) { box.innerHTML = `<div class="empty"><b>Пока пусто</b>Каждое вычисление сохраняется автоматически</div>`; return; }
    let html = '', day = '';
    for (const r of list) {
      const dt = dayTitle(r.updatedAt);
      if (dt !== day) { html += `<div class="day">${esc(dt)}</div>`; day = dt; }
      const val = r.status === 'DONE' && r.result != null ? fmtStored(r.result) : null;
      const pr = r.status === 'DRAFT' ? evaluatePreview(r.expression) : null;
      html += `<div class="item" data-open="${esc(r.id)}" role="button" tabindex="0"><div class="main">
          <div class="s">${timeOf(r.updatedAt)} ${r.status === 'DRAFT' ? '<span class="tag draft">не завершено</span>' : ''}</div>
          <div class="t">${esc(F.prettyExpression(r.expression, sep()))}</div>
          <div class="v" style="text-align:left">${val ? '= ' + esc(val) : pr?.ok ? `<span class="muted">= ${esc(fmt(pr.value))}</span>` : ''}</div></div>
        <button class="icon-btn" data-copy="${esc(r.id)}" aria-label="Скопировать результат">${ic('copy')}</button>
        <button class="icon-btn danger" data-del="${esc(r.id)}" aria-label="Удалить">${ic('trash')}</button></div>`;
    }
    box.innerHTML = html;
    $$('[data-open]', box).forEach((el) => {
      el.onclick = (ev) => {
        if (ev.target.closest('button')) return;
        const tr = Engine.open(store.calcRecord(el.dataset.open));
        calcState = tr.state; calcError = null; store.applyCalcOps(tr.ops);
        closeAllSheets(); setTab('calc');
      };
    });
    $$('[data-copy]', box).forEach((b) => {
      b.onclick = () => {
        const r = store.calcRecord(b.dataset.copy);
        const v = (r.status === 'DONE' ? Engine.restore(r, 'VIEWING').result : (evaluatePreview(r.expression).value ?? null));
        if (v) copyAndTell(F.copyText(v, dec(), S().copySeparator, S().copyExact)); else toast('Нечего копировать');
      };
    });
    $$('[data-del]', box).forEach((b) => {
      b.onclick = () => {
        store.deleteCalcRecord(b.dataset.del);
        if (calcState.recordId === b.dataset.del) { calcState = Engine.emptyState(); if (tab === 'calc') paintCalc(); }
        paint();
      };
    });
  }
  paint();
  $('#calc_hist_clear', sh.root).onclick = async () => {
    if (await confirmSheet('Очистить историю калькулятора?', 'Все вычисления будут удалены.', 'Очистить')) {
      store.clearCalcHistory(); calcState = Engine.emptyState(); paint(); if (tab === 'calc') paintCalc();
    }
  };
}

// ================================================================ Капитал
let capId = null;
let lastBatch = null; // {calcId, batchId, names}
function capCurrent() {
  if (!capId || !store.calc(capId)) {
    const saved = store.db.capitalCurrent;
    capId = saved && store.calc(saved) ? saved : store.ensureDraft();
  }
  return store.calc(capId);
}
function switchCap(id) { capId = id; store.db.capitalCurrent = id; store.persist(); lastBatch = null; }

function renderCapital() {
  const c = capCurrent();
  header('Капитал', 'Суммы + обязательства', [
    { id: 'cap_history', icon: 'history', label: 'История капитала', run: openCapitalHistory },
    { id: 'cap_presets', icon: 'list', label: 'Обязательства (заготовки)', run: openPresets },
    { id: 'open_settings', icon: 'gear', label: 'Настройки', run: openSettings },
  ]);
  $('#view').innerHTML = `${!c.isDraft ? `<div class="editing-bar"><span class="grow">Правка расчёта от ${esc(dateTime(c.savedAt ?? c.updatedAt))}</span>
      <button class="btn primary" id="cap_done" style="min-height:36px">Готово</button></div>` : ''}
    <div class="cap-card">
      <div class="display" id="cap_display"></div>
      <button class="oblig" id="cap_oblig">${ic('layers')}<span id="cap_oblig_t"></span><b id="cap_oblig_v"></b></button>
      <div class="total"><span class="tl">ИТОГ</span><button class="copy-pill" id="cap_copy_mini" aria-label="Копировать итог">${ic('copy')}Копировать</button><b id="cap_total"></b></div>
    </div>
    <button class="btn-gold" id="cap_copy" style="margin-top:8px">${ic('copy')}КОПИРОВАТЬ ИТОГ</button>
    <div class="cap-actions">
      <button class="btn" id="cap_add"></button>
      <button class="btn" id="cap_undo" aria-label="Отменить добавление">${ic('undo')}</button>
      <button class="btn" id="cap_save">${ic('save')}<span class="lbl">${c.isDraft ? 'Сохранить' : 'Готово'}</span></button>
    </div>
    ${keysHtml('cap', [['000', 'small', { t: 'k000' }], ['0', '', { t: 'digit', d: '0' }], [',', '', { t: 'dot' }], ['⌫', 'fn', { t: 'back' }]])}`;
  bindKeys($('#view'), capKey);
  $('#cap_copy').onclick = $('#cap_copy_mini').onclick = () => {
    const t = capitalTotals(capCurrent().expression, store.items(capId)).total;
    copyAndTell(F.copyText(t, dec(), S().copySeparator, S().copyExact));
  };
  $('#cap_add').onclick = capAdd;
  $('#cap_undo').onclick = capUndo;
  $('#cap_oblig').onclick = openItems;
  $('#cap_save').onclick = () => (capCurrent().isDraft ? capSave() : finishEditing());
  $('#cap_done')?.addEventListener('click', finishEditing);
  paintCapital();
}
function finishEditing() { switchCap(store.ensureDraft()); renderCapital(); toast('Изменения сохранены'); }
function capKey(k) {
  const c = capCurrent();
  const next = k.t === 'k000' ? Input.thousands(c.expression) : Input.apply(c.expression, k);
  if (next !== c.expression) store.setExpression(capId, next);
  paintCapital();
}
function paintCapital() {
  const c = capCurrent(); if (!$('#cap_display')) return;
  const items = store.items(capId);
  const t = capitalTotals(c.expression, items);
  const e = c.expression;
  const showEq = e && /[+\-*/%(]/.test(e.replace(/^-/, '')) && !t.exprError;
  $('#cap_display').innerHTML = `<div class="expr" id="cap_expr">${e ? esc(F.prettyExpression(e, sep())) : '<span class="muted">Наберите суммы</span>'}</div>
    ${t.exprError ? `<div class="error">${esc(errorText[t.exprError])}</div>` : showEq ? `<div class="preview">= ${esc(fmt(t.manual))}</div>` : ''}`;
  const ex = $('#cap_expr'); ex.scrollTop = ex.scrollHeight;
  $('#cap_oblig_t').textContent = items.length ? `Обязательства · ${items.length}` : 'Обязательства';
  const ov = $('#cap_oblig_v');
  ov.textContent = items.length ? `${fmtSigned(t.obligations)} ${sym()} ›` : 'нет ›';
  ov.className = t.obligations.sign > 0 ? 'pos' : t.obligations.sign < 0 ? 'neg' : '';
  const tot = $('#cap_total');
  tot.textContent = `${fmtSigned(t.total)} ${sym()}`;
  tot.className = t.total.sign > 0 ? 'pos' : t.total.sign < 0 ? 'neg' : '';
  // кнопка «Добавить обязательства»
  const active = store.presets().filter((p) => p.enabled);
  const have = new Set(items.map((i) => i.presetId).filter(Boolean));
  const missing = active.filter((p) => !have.has(p.id)).length;
  const add = $('#cap_add');
  if (!active.length) { add.className = 'btn'; add.innerHTML = `${ic('layers')}Заготовки`; }
  else if (!missing) { add.className = 'btn ok'; add.innerHTML = `${ic('layers')}Добавлены ✓`; }
  else { add.className = 'btn'; add.innerHTML = `${ic('layers')}Добавить${have.size ? ` (${missing})` : ''}`; }
  add.setAttribute('aria-label', 'Добавить обязательства');
  $('#cap_undo').disabled = !(lastBatch && lastBatch.calcId === capId);
}
function capAdd() {
  const active = store.presets().filter((p) => p.enabled);
  if (!active.length) { openPresets(); toast('Сначала добавьте заготовки обязательств'); return; }
  const r = store.addPresets(capId);
  if (!r.batchId) { toast('Все обязательства уже добавлены'); paintCapital(); return; }
  lastBatch = { calcId: capId, batchId: r.batchId, names: r.added.map((i) => i.name) };
  paintCapital();
  const names = lastBatch.names.join(', ');
  toast(`Добавлено: ${r.added.length}${names.length < 40 ? ` (${names})` : ''}`, { label: 'Отменить', run: capUndo });
}
function capUndo() {
  if (!lastBatch) return;
  const n = store.undoBatch(lastBatch.calcId, lastBatch.batchId);
  lastBatch = null; paintCapital();
  toast(n ? `Отменено: ${n}` : 'Нечего отменять');
}
function capSave() {
  const c = capCurrent();
  const t = capitalTotals(c.expression, store.items(capId));
  if (t.exprError) { toast('Исправьте выражение: ' + errorText[t.exprError]); return; }
  if (!store.items(capId).length && !/\d/.test(c.expression)) { toast('Расчёт пустой — нечего сохранять'); return; }
  const sh = openSheet({
    title: 'Сохранить расчёт',
    body: `<div class="stack"><div class="kv"><span class="muted">Итог</span><b>${esc(fmtSigned(t.total))} ${esc(sym())}</b></div>
      ${field({ id: 'cap_note', label: 'Заметка (необязательно)', mode: 'text', cls: 'text', placeholder: 'Например, конец месяца', max: 120 })}
      <button class="btn-gold" id="cap_save_ok">${ic('save')}Сохранить в историю</button></div>`,
  });
  $('#cap_save_ok', sh.root).onclick = () => {
    if (store.saveCapital(capId, $('#cap_note', sh.root).value, capCurrent().expression)) {
      sh.close(); switchCap(store.ensureDraft()); renderCapital(); toast('Расчёт сохранён в историю');
    } else toast('Не удалось сохранить');
  };
}

const typeTitle = (t) => ENTRY_TYPES.find((x) => x.id === t)?.title ?? 'Другое';
function openItems() {
  const sh = openSheet({
    title: 'Обязательства расчёта', full: true,
    body: () => itemsHtml(),
    mount: (api) => {
      $$('[data-edit]', api.body).forEach((b) => { b.onclick = () => openItemForm(store.db.capitalItems.find((i) => i.id === b.dataset.edit), () => api.set(itemsHtml())); });
      $$('[data-del]', api.body).forEach((b) => { b.onclick = () => { store.deleteItem(b.dataset.del); api.set(itemsHtml()); }; });
      $('[data-addp]', api.body).onclick = () => { capAdd(); api.set(itemsHtml()); };
      $('[data-addm]', api.body).onclick = () => openItemForm(null, () => api.set(itemsHtml()));
      $('[data-presets]', api.body).onclick = () => openPresets(() => api.set(itemsHtml()));
      const clr = $('[data-clear]', api.body);
      if (clr) clr.onclick = async () => { if (await confirmSheet('Убрать все обязательства?', 'Строки будут убраны из этого расчёта. Заготовки и набранные суммы останутся.', 'Убрать')) { store.clearItems(capId); lastBatch = null; api.set(itemsHtml()); } };
    },
    onClose: () => { if (tab === 'capital') paintCapital(); },
  });
  return sh;
}
function itemsHtml() {
  const items = store.items(capId);
  const t = capitalTotals('', items);
  return `${items.length ? `<div class="list">${items.map((i) => `<div class="item"><div class="main"><div class="t">${esc(i.name)}</div>
      <div class="s">${esc(typeTitle(i.type))}${i.presetId ? ' · из заготовки' : ' · вручную'}${i.comment ? ' · ' + esc(i.comment) : ''}</div></div>
      <div class="v ${i.negative ? 'neg' : 'pos'}">${esc(fmtSigned(signedOf(i)))}</div>
      <button class="icon-btn" data-edit="${esc(i.id)}" aria-label="Изменить">${ic('edit')}</button>
      <button class="icon-btn danger" data-del="${esc(i.id)}" aria-label="Убрать">${ic('trash')}</button></div>`).join('')}</div>
      <div class="kv" style="padding:12px 6px"><span class="muted">Сумма обязательств</span><b class="${t.total.sign < 0 ? 'neg' : 'pos'}">${esc(fmtSigned(t.total))} ${esc(sym())}</b></div>`
    : `<div class="empty"><b>В расчёте нет обязательств</b>Добавьте все заготовки одной кнопкой или строку вручную. Изменения здесь касаются только этого расчёта.</div>`}
    <div class="stack" style="margin-top:8px">
      <button class="btn-gold" data-addp>${ic('layers')}Добавить из заготовок</button>
      <div class="row"><button class="btn grow" data-addm>${ic('plus')}Строка вручную</button><button class="btn grow" data-presets>${ic('list')}Заготовки</button></div>
      ${items.length ? `<button class="btn danger wide" data-clear>Убрать все обязательства</button>` : ''}</div>`;
}
function amountForm(prefix, v) {
  return `${field({ id: `${prefix}_name`, label: 'Название', value: v.name ?? '', mode: 'text', cls: 'text', placeholder: 'Например, Kaspi', max: 60 })}
    ${field({ id: `${prefix}_amount`, label: 'Сумма', value: v.amount ? F.format(v.amount, ',', false) : '', suffix: sym() })}
    <div class="seg" data-sign><button data-s="+">＋ Плюс (актив)</button><button data-s="-">− Минус (долг)</button></div>
    <label class="field text"><span>Категория</span><div class="box"><select id="${prefix}_type">${ENTRY_TYPES.map((t) => `<option value="${t.id}" ${t.id === (v.type ?? 'OTHER') ? 'selected' : ''}>${esc(t.title)}</option>`).join('')}</select></div></label>`;
}
function bindAmountForm(root, prefix, v) {
  let neg = !!v.negative;
  const paint = () => $$('[data-s]', root).forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.s === '-') === neg)));
  paint();
  $$('[data-s]', root).forEach((b) => { b.onclick = () => { neg = b.dataset.s === '-'; paint(); }; });
  bindAmount($(`#${prefix}_amount`, root), () => {});
  return () => {
    const name = $(`#${prefix}_name`, root).value.trim();
    const amount = F.parseUserNumber($(`#${prefix}_amount`, root).value);
    return { name, amount: amount ? amount.abs() : null, negative: neg, type: $(`#${prefix}_type`, root).value };
  };
}
function openItemForm(item, onDone) {
  const sh = openSheet({
    title: item ? 'Изменить строку' : 'Строка вручную', subtitle: 'Только в этом расчёте',
    body: `<div class="stack">${amountForm('it', item ?? {})}<p class="hint" id="it_err"></p><button class="btn-gold" id="it_save">Сохранить</button></div>`,
  });
  const read = bindAmountForm(sh.root, 'it', item ?? {});
  $('#it_save', sh.root).onclick = () => {
    const v = read();
    if (!v.amount) { const e = $('#it_err', sh.root); e.textContent = 'Введите сумму'; e.classList.add('err'); return; }
    if (item) store.updateItem(item.id, v); else store.addManual(capId, v);
    sh.close(); onDone?.(); if (tab === 'capital') paintCapital();
  };
  if (!item) setTimeout(() => $('#it_name', sh.root)?.focus(), 250);
}

function openPresets(onDone) {
  return openSheet({
    title: 'Обязательства', subtitle: 'Заготовки, которые добавляются одной кнопкой', full: true,
    body: () => presetsHtml(),
    mount: (api) => {
      const re = () => api.set(presetsHtml());
      $$('[data-tog]', api.body).forEach((b) => { b.onclick = () => { store.togglePreset(b.dataset.tog); re(); }; });
      $$('[data-up]', api.body).forEach((b) => { b.onclick = () => { store.movePreset(b.dataset.up, -1); re(); }; });
      $$('[data-down]', api.body).forEach((b) => { b.onclick = () => { store.movePreset(b.dataset.down, 1); re(); }; });
      $$('[data-edit]', api.body).forEach((b) => { b.onclick = () => openPresetForm(store.db.presets.find((p) => p.id === b.dataset.edit), re); });
      $$('[data-del]', api.body).forEach((b) => {
        b.onclick = async () => {
          const p = store.db.presets.find((x) => x.id === b.dataset.del);
          if (await confirmSheet('Удалить заготовку?', `«${p.name}» больше не будет добавляться. В сохранённых расчётах строка останется.`)) { store.deletePreset(p.id); re(); }
        };
      });
      $('[data-new]', api.body).onclick = () => openPresetForm(null, re);
    },
    onClose: () => { onDone?.(); if (tab === 'capital') paintCapital(); },
  });
}
function presetsHtml() {
  const list = store.presets();
  const active = list.filter((p) => p.enabled);
  const sum = active.reduce((a, p) => a.add(signedOf(p)), ZERO);
  return `${list.length ? `<div class="kv" style="padding:4px 6px 10px"><span class="muted">Активных: ${active.length} из ${list.length}</span><b class="${sum.sign < 0 ? 'neg' : 'pos'}">${esc(fmtSigned(sum))} ${esc(sym())}</b></div>
    <div class="list">${list.map((p, i) => `<div class="item ${p.enabled ? '' : 'off'}">
      <button class="toggle" data-tog="${esc(p.id)}" aria-pressed="${p.enabled}" aria-label="${p.enabled ? 'Выключить' : 'Включить'}"></button>
      <div class="main"><div class="t">${esc(p.name)}</div><div class="s ${p.negative ? 'neg' : 'pos'}">${esc(fmtSigned(signedOf(p)))} ${esc(sym())} · <span class="muted">${esc(typeTitle(p.type))}</span></div></div>
      <button class="icon-btn" data-up="${esc(p.id)}" ${i === 0 ? 'disabled' : ''} aria-label="Выше">${ic('up')}</button>
      <button class="icon-btn" data-down="${esc(p.id)}" ${i === list.length - 1 ? 'disabled' : ''} aria-label="Ниже">${ic('down')}</button>
      <button class="icon-btn" data-edit="${esc(p.id)}" aria-label="Изменить">${ic('edit')}</button>
      <button class="icon-btn danger" data-del="${esc(p.id)}" aria-label="Удалить">${ic('trash')}</button></div>`).join('')}</div>`
    : `<div class="empty"><b>Заготовок пока нет</b>Например: «Kaspi +150 000», «Долг Ивану −50 000». Потом в расчёте их можно добавить одной кнопкой — без повторов.</div>`}
    <button class="btn-gold" data-new style="margin-top:14px">${ic('plus')}Новая заготовка</button>`;
}
function openPresetForm(p, onDone) {
  const sh = openSheet({
    title: p ? 'Изменить заготовку' : 'Новая заготовка',
    body: `<div class="stack">${amountForm('pr', p ?? {})}
      ${field({ id: 'pr_comment', label: 'Комментарий (необязательно)', value: p?.comment ?? '', mode: 'text', cls: 'text', placeholder: '', max: 120 })}
      <p class="hint" id="pr_err"></p><button class="btn-gold" id="pr_save">${p ? 'Сохранить' : 'Добавить'}</button></div>`,
  });
  const read = bindAmountForm(sh.root, 'pr', p ?? {});
  $('#pr_save', sh.root).onclick = () => {
    const v = read(); const comment = $('#pr_comment', sh.root).value;
    const err = !v.name ? 'Введите название' : !v.amount ? 'Введите сумму' : '';
    if (err) { const e = $('#pr_err', sh.root); e.textContent = err; e.classList.add('err'); return; }
    if (p) store.updatePreset({ ...p, name: v.name, amount: v.amount.toExactDecimal(), negative: v.negative, type: v.type, comment: comment.trim() });
    else store.createPreset({ ...v, comment });
    sh.close(); onDone?.();
  };
  if (!p) setTimeout(() => $('#pr_name', sh.root)?.focus(), 250);
}

function openCapitalHistory() {
  const st = { q: '', range: 'all', from: '', to: '', compare: null };
  let sh = null;
  sh = openSheet({
    title: 'История капитала', full: true,
    head: `<button class="round" id="cap_hist_clear" aria-label="Очистить историю">${ic('trash')}</button>`,
    body: () => shell(),
    mount: (api) => { sh = api; bindFilters(api.body, st, (full) => (full ? api.set(shell()) : paint())); paint(); },
  });
  function shell() { return `${searchBox(st, 'Поиск: заметка, сумма, дата')}<div style="height:8px"></div>${dateFilterHtml(st)}<div id="cap_hist_list"></div>`; }
  function paint() {
    const nq = normQ(st.q), q = st.q.trim().toLowerCase();
    const list = store.capitalHistory().filter((c) => {
      const t = c.savedAt ?? c.updatedAt;
      return inRange(t, st) && (!nq || c.note.toLowerCase().includes(q) || c.total.includes(nq) || dateTime(t).replace(/\s/g, '').includes(nq));
    });
    sh.setSubtitle(st.compare ? 'Выберите второй расчёт для сравнения' : `${list.length} расчётов`);
    const box = $('#cap_hist_list', sh.root);
    if (!list.length) { box.innerHTML = `<div class="empty"><b>Пока пусто</b>Сохранённые расчёты капитала появятся здесь</div>`; return; }
    let html = st.compare ? `<div class="install" style="margin-top:10px">Сравнение: выберите второй расчёт<button class="link" data-cancel>Отмена</button></div>` : '';
    let day = '';
    for (const c of list) {
      const t = c.savedAt ?? c.updatedAt, dt = dayTitle(t);
      if (dt !== day) { html += `<div class="day">${esc(dt)}</div>`; day = dt; }
      const tot = Rational.parse(c.total), n = store.items(c.id).length;
      html += `<div class="item ${st.compare === c.id ? 'sel' : ''}" data-open="${esc(c.id)}" role="button" tabindex="0"><div class="main">
        <div class="t">${esc(c.note || 'Расчёт')}</div><div class="s">${timeOf(t)}${n ? ` · обязательств: ${n}` : ''}${c.expression ? ' · ' + esc(F.prettyExpression(c.expression, sep())) : ''}</div></div>
        <div class="v ${tot.sign < 0 ? 'neg' : 'pos'}">${esc(fmtSigned(tot))}</div></div>`;
    }
    box.innerHTML = html;
    $('[data-cancel]', box)?.addEventListener('click', () => { st.compare = null; paint(); });
    $$('[data-open]', box).forEach((el) => {
      el.onclick = () => {
        const id = el.dataset.open;
        if (st.compare && st.compare !== id) { openCompare(st.compare, id); st.compare = null; paint(); return; }
        if (st.compare === id) return;
        openCapitalDetail(id, { onCompare: () => { st.compare = id; paint(); }, onChange: paint });
      };
    });
  }
  $('#cap_hist_clear', sh.root).onclick = async () => {
    if (await confirmSheet('Очистить историю капитала?', 'Все сохранённые расчёты будут удалены. Заготовки останутся.', 'Очистить')) {
      store.clearCapitalHistory(); if (!store.calc(capId)) switchCap(store.ensureDraft()); paint(); if (tab === 'capital') renderCapital();
    }
  };
}
function capitalDetailHtml(c) {
  const items = store.items(c.id);
  const t = capitalTotals(c.expression, items);
  return `<div class="stack">
    ${field({ id: 'cd_note', label: 'Заметка', value: c.note, mode: 'text', cls: 'text', placeholder: 'Без заметки', max: 120 })}
    <div class="card">
      ${c.expression ? `<div class="kv"><span class="muted">Набранные суммы</span><b>${esc(F.prettyExpression(c.expression, sep()))}</b></div>
      <div class="kv"><span class="muted">=</span><b>${esc(fmtSigned(t.manual))} ${esc(sym())}</b></div>` : ''}
      ${items.map((i) => `<div class="kv"><span>${esc(i.name)}</span><b class="${i.negative ? 'neg' : 'pos'}">${esc(fmtSigned(signedOf(i)))}</b></div>`).join('')}
      <div class="kv" style="border-top:1px solid var(--outline);margin-top:6px;padding-top:10px"><span class="muted">ИТОГ</span><b class="${t.total.sign < 0 ? 'neg' : 'pos'}" style="font-size:22px">${esc(fmtSigned(t.total))} ${esc(sym())}</b></div>
    </div>
    <button class="btn-gold" data-copy>${ic('copy')}КОПИРОВАТЬ ИТОГ</button>
    <div class="row"><button class="btn grow" data-repeat>${ic('repeat')}Повторить</button><button class="btn grow" data-edit>${ic('edit')}Изменить</button></div>
    <div class="row"><button class="btn grow" data-compare>Сравнить с…</button><button class="btn grow danger" data-del>${ic('trash')}Удалить</button></div>
    <p class="hint">Повтор создаёт новый расчёт с теми же строками, оригинал не меняется.</p></div>`;
}
function openCapitalDetail(id, { onCompare, onChange }) {
  const c = store.calc(id);
  const sh = openSheet({ title: 'Расчёт капитала', subtitle: dateTime(c.savedAt ?? c.updatedAt), full: true, body: capitalDetailHtml(c), onClose: onChange });
  const note = $('#cd_note', sh.root);
  note.onchange = () => { store.updateNote(id, note.value); };
  $('[data-copy]', sh.root).onclick = () => copyAndTell(F.copyText(capitalTotals(c.expression, store.items(id)).total, dec(), S().copySeparator, S().copyExact));
  $('[data-repeat]', sh.root).onclick = () => { const nid = store.repeatCapital(id); closeAllSheets(); switchCap(nid); setTab('capital'); toast('Новый расчёт на основе сохранённого'); };
  $('[data-edit]', sh.root).onclick = () => { closeAllSheets(); switchCap(id); setTab('capital'); };
  $('[data-compare]', sh.root).onclick = () => { sh.close(); onCompare(); };
  $('[data-del]', sh.root).onclick = async () => {
    if (await confirmSheet('Удалить расчёт?', 'Расчёт будет удалён из истории.')) {
      store.deleteCapital(id); if (capId === id) switchCap(store.ensureDraft()); sh.close(); toast('Расчёт удалён'); if (tab === 'capital') renderCapital();
    }
  };
}
function openCompare(aId, bId) {
  let a = store.calc(aId), b = store.calc(bId);
  if ((a.savedAt ?? 0) > (b.savedAt ?? 0)) [a, b] = [b, a]; // старый → новый
  const ta = capitalTotals(a.expression, store.items(a.id)), tb = capitalTotals(b.expression, store.items(b.id));
  const diff = tb.total.sub(ta.total);
  const lines = new Map();
  const add = (key, name, v, side) => { const l = lines.get(key) ?? { name, a: ZERO, b: ZERO }; l[side] = l[side].add(v); lines.set(key, l); };
  add('__manual', 'Набранные суммы', ta.manual, 'a'); add('__manual', 'Набранные суммы', tb.manual, 'b');
  store.items(a.id).forEach((i) => add(i.name.trim().toLowerCase(), i.name, signedOf(i), 'a'));
  store.items(b.id).forEach((i) => add(i.name.trim().toLowerCase(), i.name, signedOf(i), 'b'));
  const rows = [...lines.values()].filter((l) => !l.a.equals(l.b));
  openSheet({
    title: 'Сравнение', subtitle: `${dateTime(a.savedAt ?? a.updatedAt)} → ${dateTime(b.savedAt ?? b.updatedAt)}`, full: true,
    body: `<div class="card stack">
      <div class="kv"><span class="muted">${esc(a.note || 'Расчёт')} · ${esc(dateTime(a.savedAt ?? a.updatedAt))}</span><b>${esc(fmtSigned(ta.total))}</b></div>
      <div class="kv"><span class="muted">${esc(b.note || 'Расчёт')} · ${esc(dateTime(b.savedAt ?? b.updatedAt))}</span><b>${esc(fmtSigned(tb.total))}</b></div>
      <div class="kv" style="border-top:1px solid var(--outline);padding-top:10px"><span>Разница</span><b id="cmp_diff" class="${diff.sign < 0 ? 'neg' : 'pos'}" style="font-size:24px">${esc(fmtSigned(diff))} ${esc(sym())}</b></div></div>
      <div class="section"><span>Что изменилось</span></div>
      ${rows.length ? `<div class="list">${rows.map((l) => { const d = l.b.sub(l.a); return `<div class="item"><div class="main"><div class="t">${esc(l.name)}</div>
        <div class="s">${esc(fmtSigned(l.a))} → ${esc(fmtSigned(l.b))}</div></div><div class="v ${d.sign < 0 ? 'neg' : 'pos'}">${esc(fmtSigned(d))}</div></div>`; }).join('')}</div>`
        : '<div class="empty">Строки совпадают</div>'}`,
  });
}

// ================================================================ Настройки
function openSettings() {
  const sh = openSheet({ title: 'Настройки', full: true, body: () => settingsHtml(), mount: (api) => bindSettings(api) , onClose: () => setTab(tab) });
  return sh;
}
function segHtml(name, options, cur) {
  return `<div class="seg" style="--n:${options.length}" data-set="${name}">${options.map(([v, t]) => `<button data-v="${esc(String(v))}" aria-pressed="${String(v) === String(cur)}">${esc(t)}</button>`).join('')}</div>`;
}
function settingsHtml() {
  const s = S();
  const standalone = isStandalone();
  return `
  <div class="setting"><h3>Тема</h3>${segHtml('theme', [['DARK', 'Тёмная'], ['LIGHT', 'Светлая'], ['SYSTEM', 'Как в iOS']], s.theme)}</div>
  <div class="setting"><h3>Знаков после запятой: ${s.decimals}</h3><p>Действует везде. Лишние нули не показываются (198,2). Если число округлено — перед ним «≈».</p>
    ${segHtml('decimals', [[2, '2'], [3, '3'], [4, '4']], s.decimals)}</div>
  <div class="setting"><h3>Что копировать</h3><p>Точное значение — без округления (бесконечные дроби — 10 знаков).</p>
    ${segHtml('copyExact', [[true, 'Точное значение'], [false, 'Как на экране']], s.copyExact)}</div>
  <div class="setting"><h3>Разделитель при копировании</h3>${segHtml('copySeparator', [['.', 'Точка 1.5'], [',', 'Запятая 1,5']], s.copySeparator)}</div>
  <div class="setting"><h3>Разделитель на экране</h3>${segHtml('displaySeparator', [[',', '1 234,5'], ['.', '1 234.5']], s.displaySeparator)}</div>
  <div class="setting"><h3>Валюта</h3>
    <label class="field text"><div class="box"><select id="set_currency">${CURRENCIES.map((c) => `<option value="${c.code}" ${c.code === s.currencyCode ? 'selected' : ''}>${esc(c.symbol)} — ${esc(c.title)}</option>`).join('')}</select></div></label></div>
  <div class="setting"><h3>Криптовалюта P2P</h3>${field({ id: 'set_ticker', label: '', value: s.cryptoTicker, mode: 'text', cls: 'text', placeholder: 'USDT', max: 10 })}</div>
  <div class="setting"><h3>Резервная копия</h3><p>Файл JSON с контрольной суммой. Совместим с Android-версией: можно перенести данные в обе стороны.</p>
    <div class="stack">${FRAMED ? '' : `<button class="btn wide" id="bk_export">${ic('share')}Сохранить копию в Файлы</button>`}
    <button class="btn wide" id="bk_copy">${ic('copy')}Скопировать копию как текст</button>
    <label class="btn wide" for="bk_file">Загрузить копию из файла</label><input id="bk_file" type="file" accept=".json,application/json,text/plain" hidden>
    <button class="btn wide" id="bk_paste">Вставить копию из текста</button></div></div>
  <div class="setting"><h3>Очистка</h3><div class="stack">
    <button class="btn wide danger" data-clear="p2p">Очистить историю P2P</button>
    <button class="btn wide danger" data-clear="calc">Очистить историю калькулятора</button>
    <button class="btn wide danger" data-clear="cap">Очистить историю капитала</button></div></div>
  ${SINGLE ? `<div class="setting"><h3>Где хранятся данные</h3><p>Только в этом браузере на этом устройстве. Если очистить данные браузера, записи пропадут — время от времени делайте резервную копию (кнопки выше).</p></div>`
  : `<div class="setting"><h3>${standalone ? 'Приложение установлено' : 'Ярлык на экране «Домой»'}</h3>
    <p>${standalone ? 'Открыто как отдельное приложение с экрана «Домой».' : 'В Safari нажмите «Поделиться» (квадрат со стрелкой) → «На экран «Домой»» → «Добавить». Приложение будет открываться как обычное, без адресной строки, и работать без интернета.'}</p></div>`}
  <div class="setting"><h3>Finance Calculator ${esc(APP_VERSION)}</h3><p>Работает полностью офлайн, без регистрации. Все данные хранятся только на этом устройстве и никуда не отправляются. Деньги считаются точными дробями — без ошибок округления.${!storage ? ' <b class="neg">Внимание: браузер не даёт сохранять данные — после закрытия страницы записи пропадут. Используйте резервную копию.</b>' : ''}${store.saveError ? ' <b class="neg">Внимание: не удалось сохранить данные на устройстве (память заполнена или приватный режим).</b>' : ''}</p></div>`;
}
function bindSettings(api) {
  $$('[data-set]', api.body).forEach((g) => {
    $$('button', g).forEach((b) => {
      b.onclick = () => {
        const k = g.dataset.set; let v = b.dataset.v;
        if (k === 'decimals') v = +v; if (k === 'copyExact') v = v === 'true';
        store.updateSettings({ [k]: v }); applyTheme(); api.set(settingsHtml());
      };
    });
  });
  $('#set_currency', api.body).onchange = (e) => { const c = CURRENCIES.find((x) => x.code === e.target.value); store.updateSettings({ currencyCode: c.code, currencySymbol: c.symbol }); };
  $('#set_ticker', api.body).onchange = (e) => { const t = e.target.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10); store.updateSettings({ cryptoTicker: t || 'USDT' }); e.target.value = t || 'USDT'; };
  const exp = $('#bk_export', api.body); if (exp) exp.onclick = exportBackup;
  $('#bk_copy', api.body).onclick = () => copyToClipboard(store.exportBackup()).then((ok) => toast(ok ? 'Копия скопирована — вставьте её в «Заметки» или «Файлы»' : 'Не удалось скопировать'));
  $('#bk_file', api.body).onchange = async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) askImport(await f.text()); };
  $('#bk_paste', api.body).onclick = () => {
    const sh = openSheet({ title: 'Вставить копию', body: `<div class="stack"><label class="field text"><div class="box"><textarea id="bk_text" rows="6" placeholder="Вставьте сюда текст резервной копии" style="font-size:14px;font-weight:500"></textarea></div></label><button class="btn-gold" id="bk_go">Проверить</button></div>` });
    $('#bk_go', sh.root).onclick = () => { const t = $('#bk_text', sh.root).value; sh.close(); askImport(t); };
  };
  $$('[data-clear]', api.body).forEach((b) => {
    b.onclick = async () => {
      const k = b.dataset.clear;
      if (!(await confirmSheet(b.textContent + '?', 'Записи будут удалены с устройства.', 'Очистить'))) return;
      if (k === 'p2p') store.clearP2PRecords();
      if (k === 'calc') { store.clearCalcHistory(); calcState = Engine.emptyState(); }
      if (k === 'cap') { store.clearCapitalHistory(); if (!store.calc(capId)) switchCap(store.ensureDraft()); }
      toast('Очищено');
    };
  });
}
async function exportBackup() {
  const text = store.exportBackup();
  const d = new Date();
  const name = `finance-calculator-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`;
  try {
    const file = new File([text], name, { type: 'application/json' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); return; }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  try {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast('Файл копии сохранён');
  } catch { toast('Не удалось сохранить файл — используйте «Скопировать копию как текст»'); }
}
function askImport(text) {
  let data;
  try { data = store.parseBackup(text); } catch (e) { toast(e instanceof BackupError ? e.message : 'Не удалось прочитать файл'); return; }
  const n = data.presets.length + data.capitalCalcs.length + data.services.length + data.p2pRecords.length + data.calcRecords.length;
  const sh = openSheet({
    title: 'Импорт резервной копии',
    body: `<p class="muted">Файл проверен: формат и контрольная сумма в порядке.</p>
      <div class="card"><div class="kv"><span>P2P-расчётов</span><b>${data.p2pRecords.length}</b></div><div class="kv"><span>Сервисов</span><b>${data.services.length}</b></div>
      <div class="kv"><span>Расчётов капитала</span><b>${data.capitalCalcs.length}</b></div><div class="kv"><span>Заготовок</span><b>${data.presets.length}</b></div>
      <div class="kv"><span>Вычислений</span><b>${data.calcRecords.length}</b></div></div>
      <p class="hint">«Объединить» добавит только отсутствующее (без дублей). «Заменить» удалит текущие данные и восстановит копию.</p>
      <div class="stack" style="margin-top:12px"><button class="btn-gold" data-merge>Объединить</button><button class="btn wide danger" data-replace>Заменить всё (${n})</button></div>`,
  });
  const done = (r) => {
    closeAllSheets(); calcState = Engine.restore(null); capId = null; lastBatch = null; applyTheme(); setTab(tab);
    toast(r.mode === 'MERGE' ? `Добавлено: ${r.added}, пропущено дублей: ${r.skipped}` : `Восстановлено записей: ${r.added}`);
  };
  $('[data-merge]', sh.root).onclick = () => done(store.importBackup(text, 'MERGE'));
  $('[data-replace]', sh.root).onclick = async () => {
    if (await confirmSheet('Заменить все данные?', 'Текущие данные будут удалены и заменены содержимым копии.', 'Заменить')) done(store.importBackup(text, 'REPLACE'));
  };
}

// ================================================================ установка, тема, клавиатура
function isStandalone() { return window.navigator.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches; }
function installHint() {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (SINGLE || !ios || isStandalone() || store.db.ui.hideInstall) return '';
  return `<div class="install" id="install_hint">${ic('share')}<span class="grow">Установка: <b>Поделиться</b> → <b>На экран «Домой»</b></span>
    <button class="icon-btn" id="install_close" aria-label="Скрыть">${ic('close')}</button></div>`;
}
function bindInstallHint() { $('#install_close')?.addEventListener('click', () => { store.setUi({ hideInstall: true }); $('#install_hint')?.remove(); }); }

const media = window.matchMedia?.('(prefers-color-scheme: light)');
function applyTheme() {
  const t = S().theme;
  const light = t === 'LIGHT' || (t === 'SYSTEM' && media?.matches);
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  $('meta[name=theme-color]')?.setAttribute('content', light ? '#F5F3EE' : '#0B0D10');
}
media?.addEventListener?.('change', applyTheme);

// клавиатура iOS: скрываем нижние вкладки, пока открыт ввод
document.addEventListener('focusin', (e) => { if (e.target.matches('input, textarea, select')) document.body.classList.add('kb-open'); });
document.addEventListener('focusout', () => setTimeout(() => { if (!document.activeElement?.matches?.('input, textarea, select')) document.body.classList.remove('kb-open'); }, 50));

// физическая клавиатура (iPad с клавиатурой)
document.addEventListener('keydown', (e) => {
  if (sheetStack.length || e.target.matches?.('input, textarea, select') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (tab !== 'calc' && tab !== 'capital') return;
  const map = { '+': { t: 'op', op: '+' }, '-': { t: 'op', op: '-' }, '*': { t: 'op', op: '*' }, '/': { t: 'op', op: '/' }, '%': { t: 'pct' }, '(': { t: 'open' }, ')': { t: 'close' }, '.': { t: 'dot' }, ',': { t: 'dot' }, Backspace: { t: 'back' }, Escape: { t: 'clear' } };
  let k = /^[0-9]$/.test(e.key) ? { t: 'digit', d: e.key } : map[e.key];
  if (!k && (e.key === 'Enter' || e.key === '=') && tab === 'calc') k = { t: 'eq' };
  if (!k) return;
  e.preventDefault();
  if (tab === 'calc') calcKey(k); else if (k.t !== 'eq') capKey(k);
});

// ================================================================ офлайн (service worker)
let updateRequested = false;
function registerSW() {
  if (SINGLE || !('serviceWorker' in navigator)) return;
  const okProto = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (!okProto) return;
  navigator.serviceWorker.register('sw.js').then((reg) => {
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => {
        if (w.state === 'installed' && navigator.serviceWorker.controller) {
          toast('Доступна новая версия', { label: 'Обновить', run: () => { updateRequested = true; w.postMessage('skipWaiting'); } });
        }
      });
    });
  }).catch(() => { /* например, в песочнице — работаем без офлайн-кэша */ });
  // Перезагрузка — только когда пользователь сам нажал «Обновить»; при первой установке
  // (service worker впервые берёт страницу под управление) ничего не перезагружаем.
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!updateRequested) return; updateRequested = false; location.reload(); });
}

// ================================================================ старт
applyTheme();
try { navigator.storage?.persist?.()?.catch?.(() => {}); } catch { /* ignore */ }
setTab('p2p'); // главное окно — P2P
if (!storage) setTimeout(() => toast('Браузер не даёт сохранять данные — сделайте резервную копию перед закрытием'), 600);
registerSW();
window.__fc = { store, version: APP_VERSION }; // для автотестов
