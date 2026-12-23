import { MAX_POOL, badge, comboName, combos, dayKind, days, groupKey, groupOf, groups, members, isSwap, merge, months, moveGroup, owed, parseData, placed, put, queue, repays, rotationOf, serialize, suggest, tempStats, toCsv, turnOf, unfilled, noteText, zscQueue, ZSC } from './core.js';
import { checkRepo, syncOnce } from './sync.js';

const DATA_KEY = 'carpool:data';
const GITHUB_KEY = 'carpool:github';
const TAB_KEY = 'carpool:tab';
const $ = s => document.querySelector(s);

const stored = localStorage.getItem(DATA_KEY);
let records = stored ? parseData(stored) : {};
let github = JSON.parse(localStorage.getItem(GITHUB_KEY) ?? 'null');
let tab = ['groups', 'history', 'table'].includes(localStorage.getItem(TAB_KEY)) ? localStorage.getItem(TAB_KEY) : 'day';
let date = nearestWeekday(localDate());
let draft = null; // unsaved choices for the day on screen: {date, present: Set, driver, owe, note, holiday}

/* ---------- dates ---------- */
function localDate(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function asDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function addDays(iso, n) {
  const d = asDate(iso);
  d.setDate(d.getDate() + n);
  return localDate(d);
}
function isWeekend(iso) {
  return [0, 6].includes(asDate(iso).getDay());
}
// Weekends move forward to Monday.
function nearestWeekday(iso) {
  while (isWeekend(iso)) iso = addDays(iso, 1);
  return iso;
}
function shiftWeekday(iso, by) {
  do iso = addDays(iso, by); while (isWeekend(iso));
  return iso;
}
const longDate = iso => asDate(iso).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const shortDate = iso => asDate(iso).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

/* ---------- helpers ---------- */
function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const nameOf = id => records[id]?.name ?? 'Unknown';
const groupName = ids => groupOf(records, ids).map(nameOf).join(' + ');
const dayRecord = iso => (records[`day:${iso}`]?.deleted ? null : records[`day:${iso}`] ?? null);

function store(next) {
  localStorage.setItem(DATA_KEY, serialize(next)); // throws if storage is full, before memory changes
  records = next;
  render();
}
function commit(...changes) {
  store(changes.reduce((all, r) => put(all, r), records));
  scheduleSync();
}

/* ---------- day ---------- */
function freshDraft() {
  const saved = dayRecord(date);
  // A day not entered yet starts as "Yet to fill", with nobody ticked.
  // zsc: who drives to Zyed Sports City (null: not chosen yet, so whoever is next when a temporary member drives).
  // owe: on a swap, whether the person whose turn it was pays it back later (null: not chosen yet).
  return { date, present: new Set(saved?.present ?? []), driver: saved?.driver ?? null, note: saved?.note ?? '',
    owe: saved?.driver ? !!saved.for : null, holiday: !!saved?.holiday, unfilled: !saved, zsc: saved ? saved.zsc ?? false : null };
}
// Everyone current, unless that is more than one car takes.
function usualPresent() {
  const active = members(records).filter(m => m.active).map(m => m.id);
  return new Set(active.length <= MAX_POOL ? active : []);
}

// Who drives on the day on screen, and whose turn it counts as.
// Someone who owes the person next in turn is suggested to drive for them (a payback). When anyone
// else drives out of turn, the person whose turn it was owes them a turn, unless the user chooses
// to count it as the driver's own turn. Someone's first drive in a group is not a swap by default.
// A temporary member can be chosen on any day: they take a turn in between and the order stays.
function plan(present) {
  const { q, next, payer, debts } = suggest(records, present, date);
  const driver = draft.driver ?? payer ?? next;
  const payback = driver !== next && repays(records, date, driver, next);
  const between = !payback && !q.some(s => s.id === driver);
  const owe = driver !== next && !payback && !between && (draft.owe ?? isSwap(q, driver));
  return { q, next, payer, debts, driver, payback, between, owe, for: payback || owe ? next : null };
}

function choice(type, name, value, checked, label, extra = '') {
  const input = el('input');
  input.type = type;
  input.name = name;
  input.value = value;
  input.checked = checked;
  const text = el('span', '', label);
  if (extra) text.append(el('small', '', extra));
  return el('label', 'choice', input, text);
}

const COMBO_SIZES = [[2, 'Duo'], [3, 'Trio'], [4, 'Quad'], [1, 'Solo']];
// Choosing a combo ticks its members; ticking members shows their combo.
function comboBox(ids) {
  const present = [...draft.present];
  const current = present.length ? groupKey(present) : '';
  const list = combos(records, ids);
  if (current && !list.some(c => groupKey(c.ids) === current)) list.push({ name: comboName(records, present), ids: present });
  const select = el('select');
  select.id = 'combo';
  select.name = 'combo';
  const none = new Option('Choose a combo', '', !current, !current);
  none.disabled = true;
  select.append(none);
  for (const [size, title] of COMBO_SIZES) {
    const options = list.filter(c => c.ids.length === size)
      .map(c => new Option(c.name, groupKey(c.ids), false, groupKey(c.ids) === current));
    if (!options.length) continue;
    const group = el('optgroup', '', ...options);
    group.label = title;
    select.append(group);
  }
  const label = el('label', 'label', 'Combo');
  label.htmlFor = 'combo';
  return el('div', 'present-group combo', label, select);
}

// Who drives to Zyed Sports City: the choice made, or whoever is next for it when a temporary member drives.
const tempDrives = () => draft.present.size > 1 && !!records[plan(groupOf(records, draft.present)).driver]?.temp;
function zscPick() {
  if (!draft.present.size) return false;
  if (draft.zsc !== null) return draft.zsc;
  return tempDrives() ? zscQueue(records, [...draft.present], date)[0]?.id ?? false : false;
}
function zscBox() {
  const present = groupOf(records, draft.present);
  const pick = zscPick();
  const q = zscQueue(records, present, date);
  const others = present.filter(id => !q.some(s => s.id === id));
  const box = el('div', 'present-group', el('p', 'label', 'Who drives to ZSC?'),
    el('div', 'checks', ...q.map((s, i) => choice('radio', 'zsc-who', s.id, pick === s.id, nameOf(s.id),
      [i ? '' : 'Next for ZSC', s.last ? `last ${shortDate(s.last)}` : 'not yet in this combo'].filter(Boolean).join(' · '))),
    ...others.map(id => choice('radio', 'zsc-who', id, pick === id, nameOf(id), 'Temporary')),
    choice('radio', 'zsc-who', 'open', pick === true, 'Not specified'), choice('radio', 'zsc-who', 'nobody', pick === false, 'Nobody')));
  box.setAttribute('role', 'radiogroup');
  box.setAttribute('aria-label', 'Who drives to Zyed Sports City');
  return box;
}

function renderDay() {
  if (!draft || draft.date !== date) draft = freshDraft();
  const saved = dayRecord(date);
  const all = members(records);
  $('#date').textContent = longDate(date);
  $('#today').hidden = date === nearestWeekday(localDate());
  $('#setup').hidden = all.length > 0;
  $('#day-form').hidden = !all.length;

  const status = $('#day-status');
  status.className = `status ${saved ? 'saved' : ''}`;
  status.textContent = !saved ? 'Yet to fill'
    : saved.holiday ? 'Saved: holiday' : saved.driver ? `Saved: ${nameOf(saved.driver)} drove${saved.for ? ` for ${nameOf(saved.for)}` : ''}` : saved.present.length === 1 ? `Saved: no car pool · ${nameOf(saved.present[0])} drove alone` : 'Saved: no car pool';

  // Current members, plus anyone recorded that day who has since left.
  const shown = all.filter(m => m.active || draft.present.has(m.id));
  const full = draft.present.size >= MAX_POOL;
  const memberBox = m => {
    const box = choice('checkbox', 'present', m.id, draft.present.has(m.id), m.name, m.active ? '' : 'Left');
    box.querySelector('input').disabled = draft.holiday || (full && !draft.present.has(m.id));
    return box;
  };
  const holiday = choice('checkbox', 'holiday', 'yes', draft.holiday, 'Holiday', 'Office closed');
  holiday.classList.add('holiday');
  const todo = choice('checkbox', 'unfilled', 'yes', draft.unfilled, 'Yet to fill', 'Not entered yet');
  todo.classList.add('todo');
  // Goes with the members, unlike Holiday and Yet to fill: someone has to be in.
  const zsc = choice('checkbox', 'zsc', 'yes', !!zscPick(), ZSC, draft.present.size ? '' : 'Tick who is in first');
  zsc.querySelector('input').disabled = !draft.present.size;
  const section = (title, boxes) => {
    const group = el('div', 'present-group', el('p', 'label', title), el('div', 'checks', ...boxes));
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', title);
    return group;
  };
  const fixed = shown.filter(m => !m.temp);
  const temps = shown.filter(m => m.temp).sort((a, b) => a.name.localeCompare(b.name));
  $('#present').replaceChildren(...(fixed.length ? [section('Fixed', fixed.map(memberBox))] : []), comboBox(shown.map(m => m.id)),
    ...(temps.length ? [section('Temp', temps.map(memberBox))] : []), section('Others', [holiday, todo, zsc]));
  $('#zsc-box').replaceChildren(...(draft.present.size > 1 && (tempDrives() || zscPick()) ? [zscBox()] : []));
  $('#pool-limit').textContent = draft.holiday ? '' : full ? `The car is full: up to ${MAX_POOL} people. Untick someone to choose another.`
    : shown.length > MAX_POOL ? `Tick up to ${MAX_POOL} people.` : '';

  const present = [...draft.present];
  const result = $('#result');
  $('#driver-box').hidden = draft.unfilled || draft.holiday || present.length < 2;
  $('#day-form [type=submit]').textContent = draft.unfilled && saved ? 'Save as yet to fill' : 'Save day';
  $('#day-form [type=submit]').disabled = draft.unfilled && !saved;
  if (draft.unfilled) result.replaceChildren(el('p', 'next', 'Yet to fill'),
    el('p', 'muted', saved ? 'Saving removes what was recorded for this day.' : 'Tick who was in the office, or Holiday.'));
  else if (draft.holiday) result.replaceChildren(el('p', 'next', 'Holiday'), el('p', 'muted', 'No car pool today. No rotation moves. Save to record it.'));
  else if (present.length === 0) result.replaceChildren(el('p', 'muted', 'Nobody is in the office. Save to record it.'));
  else if (present.length === 1) result.replaceChildren(el('p', 'muted', `Only ${nameOf(present[0])} is in, so no car pool. Save to record it.`));
  else {
    const p = plan(present);
    const { q, next, driver } = p;
    const then = q.slice(1).map(s => nameOf(s.id)).join(', then ');
    const temps = groupOf(records, present).filter(id => !q.some(s => s.id === id));
    result.replaceChildren(
      el('p', 'label', temps.length ? `${groupName(q.map(s => s.id))} rotation, with ${temps.map(nameOf).join(' and ')} joining` : `Group ${groupName(present)}`),
      el('p', 'next', 'Next in rotation: ', el('strong', '', nameOf(next))),
      el('p', 'muted', `After that: ${then}`),
    );
    // Turns owed between people in today's group, from any group.
    for (const o of p.debts.filter(o => present.includes(o.from) && present.includes(o.to))) {
      result.append(el('p', 'owed', `${nameOf(o.from)} owes ${nameOf(o.to)} ${plural(o.n, 'turn')}`));
    }
    if (p.payback) result.append(el('p', 'swap', `Payback: ${nameOf(driver)} drives for ${nameOf(next)}, to repay a turn.`));
    else if (p.between) result.append(el('p', 'swap', `${nameOf(driver)} drives today. ${nameOf(next)} stays next.`));
    else if (driver !== next) {
      result.append(el('p', 'swap', `Swap: ${nameOf(driver)} drives instead of ${nameOf(next)}.`));
      const ask = el('fieldset', 'owe');
      ask.append(el('legend', 'sr', 'How does this swap count?'),
        choice('radio', 'owe', 'yes', p.owe, `${nameOf(next)} owes ${nameOf(driver)} a turn`, `Paid back later, in any group they are both in. ${nameOf(next)}'s place in the rotation stays.`),
        choice('radio', 'owe', 'no', !p.owe, `Counts as ${nameOf(driver)}'s own turn`, `Nothing owed. ${nameOf(next)} moves up the rotation.`));
      result.append(ask);
    }
    $('#drivers').replaceChildren(...q.map(s => choice('radio', 'driver', s.id, s.id === driver, nameOf(s.id),
      s.id === next ? 'Next in rotation' : s.id === p.payer ? `Owes ${nameOf(next)} a turn` : '')),
    ...temps.map(id => {
      const t = tempStats(records, id, date);
      return choice('radio', 'driver', id, id === driver, nameOf(id),
        id === p.payer ? `Owes ${nameOf(next)} a turn` : `Temporary · drove ${t.drove} of ${plural(t.trips, 'day')}${t.last ? `, last ${shortDate(t.last)}` : ''}`);
    }));
  }
  const form = $('#day-form');
  if (document.activeElement !== form.elements.note) form.elements.note.value = draft.note;
  $('#clear-day').hidden = !saved;
}

$('#day-form').addEventListener('change', ev => {
  const input = ev.target;
  if (['present', 'combo', 'driver', 'unfilled', 'holiday'].includes(input.name)) draft.zsc = null; // suggest again
  if (input.name === 'present') {
    if (input.checked && draft.present.size >= MAX_POOL) { input.checked = false; return; }
    input.checked ? draft.present.add(input.value) : draft.present.delete(input.value);
    draft.driver = null; // a new group starts from its own rotation
    draft.owe = null;
    draft.unfilled = false;
  }
  if (input.name === 'combo') {
    draft.present = new Set(input.value.split('+'));
    draft.driver = null;
    draft.owe = null;
    draft.unfilled = false;
    draft.holiday = false;
  }
  if (input.name === 'unfilled') {
    draft.unfilled = input.checked;
    draft.holiday = false;
    draft.driver = null;
    draft.present = input.checked ? new Set() : usualPresent();
  }
  if (input.name === 'driver') { draft.driver = input.value; draft.owe = null; }
  if (input.name === 'zsc') draft.zsc = input.checked && (zscQueue(records, [...draft.present], date)[0]?.id ?? true);
  if (input.name === 'zsc-who') draft.zsc = { open: true, nobody: false }[input.value] ?? input.value;
  if (input.name === 'owe') draft.owe = input.value === 'yes';
  if (input.name === 'holiday') {
    draft.holiday = input.checked;
    draft.unfilled = false;
    draft.driver = null;
    // Untick everyone for a holiday; unticking Holiday brings back the usual members.
    draft.present = input.checked ? new Set() : usualPresent();
  }
  renderDay();
  if (input.name === 'combo') $('#combo').focus(); // redrawing replaced it
});
$('#day-form').elements.note.oninput = ev => { draft.note = ev.target.value; };
$('#day-form').onsubmit = ev => {
  ev.preventDefault();
  if (draft.unfilled) { // back to not entered
    if (dayRecord(date) && confirm(`Remove what was recorded for ${longDate(date)} on all your devices?`)) {
      commit({ id: `day:${date}`, type: 'day', deleted: true });
      draft = null;
      render();
    }
    return;
  }
  const present = groupOf(records, draft.present);
  if (present.length > MAX_POOL) { $('#day-form .error').textContent = `Only ${MAX_POOL} people fit in the car pool. Untick someone.`; return; }
  $('#day-form .error').textContent = '';
  const p = present.length < 2 ? null : plan(present);
  try {
    const day = { id: `day:${date}`, type: 'day', date, present, driver: p?.driver ?? null, note: draft.note.trim() };
    if (p?.for) day.for = p.for;
    if (zscPick()) day.zsc = zscPick();
    commit(draft.holiday ? { ...day, present: [], driver: null, holiday: true } : day);
  } catch {
    $('#day-form .error').textContent = 'Could not save: this browser is out of storage.';
    return;
  }
  draft = null;
  render();
};
$('#clear-day').onclick = () => {
  if (!confirm(`Clear ${longDate(date)} on all your devices?`)) return;
  commit({ id: `day:${date}`, type: 'day', deleted: true });
  draft = null;
  render();
};
function goTo(iso) {
  date = iso;
  draft = null;
  render();
}
$('#prev').onclick = () => goTo(shiftWeekday(date, -1));
$('#next').onclick = () => goTo(shiftWeekday(date, 1));
$('#today').onclick = () => goTo(nearestWeekday(localDate()));
$('#setup-members').onclick = () => $('#open-settings').click();

/* ---------- combo filters ---------- */
// Fills a combo filter with the combos used on these days, and how often. Returns the choice to use:
// the current one, or 'all' when no day here has it.
function fillComboFilter(select, list, current) {
  const count = new Map();
  for (const d of list) if (d.present.length) count.set(groupKey(d.present), [...(count.get(groupKey(d.present)) ?? []), d]);
  if (!count.has(current)) current = 'all';
  select.replaceChildren(new Option('All combos', 'all', false, current === 'all'));
  for (const [size, title] of COMBO_SIZES) {
    const options = [...count].filter(([, ds]) => ds[0].present.length === size)
      .map(([key, ds]) => [comboName(records, ds[0].present), key, ds.length])
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([name, key, n]) => new Option(`${name} (${n})`, key, false, key === current));
    if (!options.length) continue;
    const group = el('optgroup', '', ...options);
    group.label = title;
    select.append(group);
  }
  select.disabled = !count.size;
  return current;
}
const hasCombo = (d, combo) => combo === 'all' || groupKey(d.present) === combo;

/* ---------- groups ---------- */
let groupCombo = 'all';
let groupMonth = 'all';
let groupFilter = 'all';

function renderGroups() {
  const everything = days(records);
  const monthOpts = months(everything);
  if (!monthOpts.some(([ym]) => ym === groupMonth)) groupMonth = 'all';
  $('#group-month').replaceChildren(new Option('All months', 'all', false, groupMonth === 'all'),
    ...monthOpts.map(([ym]) => new Option(monthName(ym), ym, false, ym === groupMonth)));
  $('#group-month').disabled = !everything.length;
  // Trips in the chosen month, by the rotation they belong to.
  const tripsIn = new Map();
  for (const d of everything) {
    if (!d.driver || (groupMonth !== 'all' && !d.date.startsWith(groupMonth))) continue;
    const k = groupKey(rotationOf(records, d.present));
    tripsIn.set(k, [...(tripsIn.get(k) ?? []), d]);
  }
  const all = groups(records);
  const inMonthList = groupMonth === 'all' ? all : all.filter(g => tripsIn.has(groupKey(g.ids)));
  if (!inMonthList.some(g => groupKey(g.ids) === groupFilter)) groupFilter = 'all';
  $('#group-filter').replaceChildren(new Option('All groups', 'all', false, groupFilter === 'all'),
    ...inMonthList.map(g => new Option(groupName(g.ids), groupKey(g.ids), false, groupKey(g.ids) === groupFilter)));
  $('#group-filter').disabled = !all.length;
  const inGroup = inMonthList.filter(g => groupFilter === 'all' || groupKey(g.ids) === groupFilter);
  groupCombo = fillComboFilter($('#group-combo'), inGroup.flatMap(g => tripsIn.get(groupKey(g.ids)) ?? []), groupCombo);
  const comboTrips = g => (tripsIn.get(groupKey(g.ids)) ?? []).filter(d => hasCombo(d, groupCombo));
  const list = groupCombo === 'all' ? inGroup : inGroup.filter(g => comboTrips(g).length);
  const scope = [groupCombo === 'all' ? '' : comboName(records, groupCombo.split('+')), groupMonth === 'all' ? '' : monthName(groupMonth)].filter(Boolean).join(' in ');
  const filtered = groupMonth !== 'all' || groupFilter !== 'all' || groupCombo !== 'all';
  $('#group-reset').hidden = !filtered;
  $('#group-note').textContent = !scope ? ''
    : `Trips and turns are for ${scope}. Next in rotation is always as of today.`;

  $('#group-list').replaceChildren(...list.map(g => {
    const key = groupKey(g.ids);
    const q = queue(records, g.ids);
    const trips = comboTrips(g);
    const summary = groupCombo !== 'all' ? `${plural(trips.length, 'trip')} as ${scope}`
      : groupMonth !== 'all' ? `${plural(trips.length, 'trip')} in ${scope}`
      : g.trips ? `${plural(g.trips, 'trip')} · last ${shortDate(g.last)}` : 'No trips yet';
    const head = el('div', 'group-head', el('div', 'group-title', el('h3', '', groupName(g.ids)), el('span', 'muted', summary)));
    const order = el('ol', 'order', ...q.map((s, i) => {
      const mine = trips.filter(d => turnOf(d) === s.id);
      const detail = `${plural(mine.length, 'turn')}${mine.length ? ` · last ${shortDate(mine[0].date)}` : ''}`;
      return el('li', i ? '' : 'first', el('span', '', nameOf(s.id), i ? '' : el('small', 'badge', 'Next')), el('span', 'muted', detail));
    }));
    if (!filtered) {
      const move = (label, text, to, off) => {
        const b = el('button', 'small move', text);
        b.type = 'button';
        b.disabled = off;
        b.setAttribute('aria-label', `${label}: ${groupName(g.ids)}`);
        b.onclick = () => { commit(moveGroup(records, key, to)); $(`#group-list [data-key="${key}"] .move:not(:disabled)`)?.focus(); };
        return b;
      };
      const i = list.indexOf(g);
      head.append(el('div', 'moves', move('Move to top', '⤒', 0, i === 0), move('Move up', '↑', i - 1, i === 0),
        move('Move down', '↓', i + 1, i === list.length - 1)));
    }
    const card = el('div', 'card group', head, order);
    // Each combo with a temporary member has its own order for ZSC.
    const zscCombos = new Map(trips.filter(d => d.zsc && d.present.some(id => records[id]?.temp)).map(d => [comboName(records, d.present), d.present]));
    if (zscCombos.size) {
      card.append(el('p', 'muted joined', `Next to ZSC: ${[...zscCombos].sort((a, b) => a[0].localeCompare(b[0]))
        .map(([name, ids]) => `${name} ${nameOf(zscQueue(records, ids)[0]?.id)}`).join(' · ')}`));
    }
    // Temporary members who joined these trips, and how often they drove.
    const joined = groupOf(records, new Set(trips.flatMap(d => d.present))).filter(id => !g.ids.includes(id));
    if (joined.length) {
      card.append(el('p', 'muted joined', `Temporary: ${joined.map(id =>
        `${nameOf(id)} drove ${trips.filter(d => turnOf(d) === id).length} of ${plural(trips.filter(d => d.present.includes(id)).length, 'day')}`).join(' · ')}`));
    }
    card.dataset.key = key;
    return card;
  }));
  const debts = owed(records);
  $('#owed-list').hidden = !debts.length;
  $('#owed-list').replaceChildren(el('h3', '', 'Turns owed'), ...debts.map(o => el('p', '', `${nameOf(o.from)} owes ${nameOf(o.to)} ${plural(o.n, 'turn')}`)),
    el('p', 'muted', 'Paid back in any group they are both in, on the next turn of the person owed.'));
  if (!all.length) $('#group-list').append(el('p', 'empty', 'Add at least two members in Settings to see groups.'));
  else if (!list.length) $('#group-list').append(el('p', 'empty', 'No group travelled in this month.'));
  else if (filtered) $('#group-list').append(el('p', 'muted hint', 'To move groups, choose All months, All groups and All combos.'));
}
$('#group-month').onchange = ev => { groupMonth = ev.target.value; renderGroups(); };
$('#group-filter').onchange = ev => { groupFilter = ev.target.value; renderGroups(); };
$('#group-combo').onchange = ev => { groupCombo = ev.target.value; renderGroups(); };
$('#group-reset').onclick = () => { groupMonth = 'all'; groupFilter = 'all'; groupCombo = 'all'; renderGroups(); $('#group-month').focus(); };

/* ---------- history ---------- */
let historyFilter = 'all';
let historyCombo = 'all';
let historyMonth = 'all';
const SORT_KEY = 'carpool:history-sort';
const SORTS = { newest: 'Newest first', oldest: 'Oldest first', driver: 'By driver' };
let historySort = SORTS[localStorage.getItem(SORT_KEY)] ? localStorage.getItem(SORT_KEY) : 'newest';
// Days in the chosen order. By driver: A–Z by name, holidays and days with no car pool last, newest first within each.
function sorted(list) {
  if (historySort === 'oldest') return [...list].reverse();
  if (historySort === 'driver') {
    const who = d => (d.driver ? nameOf(d.driver).toLowerCase() : '\uffff');
    return [...list].sort((a, b) => who(a).localeCompare(who(b)) || b.date.localeCompare(a.date));
  }
  return list;
}
const monthName = ym => new Date(`${ym}-01T12:00`).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
// Weekdays not entered yet, from 1 January of the first year with a record (or this year) to today.
function missedDays() {
  const today = localDate();
  const first = days(records).at(-1)?.date ?? today;
  return unfilled(records, `${(first < today ? first : today).slice(0, 4)}-01-01`, today);
}
// Recorded days, plus missed weekdays when "Yet to fill" is chosen; they are left out of "All days".
const historyDays = () => (historyFilter === 'unfilled' ? missedDays() : days(records));
const inMonth = () => historyDays().filter(d => historyMonth === 'all' || d.date.startsWith(historyMonth));

// Filter choices: every group with a recorded day (largest first), holidays, and days with no car pool.
function filterOptions(all) {
  const count = new Map();
  for (const d of all) count.set(dayKind(d), (count.get(dayKind(d)) ?? 0) + 1);
  const groupsSeen = all.filter(d => dayKind(d) !== 'holiday' && dayKind(d) !== 'none')
    .map(d => groupOf(records, d.present))
    .filter((ids, i, list) => list.findIndex(o => groupKey(o) === groupKey(ids)) === i)
    .sort((a, b) => placed(records, a) - placed(records, b) || b.length - a.length || count.get(groupKey(b)) - count.get(groupKey(a)));
  const opts = [['all', `All days (${all.length})`]];
  for (const ids of groupsSeen) opts.push([groupKey(ids), `${groupName(ids)} (${count.get(groupKey(ids))})`]);
  if (count.get('holiday')) opts.push(['holiday', `Holidays (${count.get('holiday')})`]);
  if (count.get('none')) opts.push(['none', `No car pool (${count.get('none')})`]);
  const missed = missedDays().filter(d => historyMonth === 'all' || d.date.startsWith(historyMonth)).length;
  if (missed) opts.push(['unfilled', `Yet to fill (${missed})`]);
  return opts;
}
const ofKind = () => inMonth().filter(d => historyFilter === 'all' || dayKind(d) === historyFilter);
const shownDays = () => ofKind().filter(d => hasCombo(d, historyCombo));

function renderHistory() {
  const everything = days(records);
  const shownAll = historyDays();
  const monthOpts = months(shownAll);
  if (!monthOpts.some(([ym]) => ym === historyMonth)) historyMonth = 'all';
  $('#history-month').replaceChildren(new Option(`All months (${shownAll.length})`, 'all', false, historyMonth === 'all'),
    ...monthOpts.map(([ym, n]) => new Option(`${monthName(ym)} (${n})`, ym, false, ym === historyMonth)));
  $('#history-month').disabled = !everything.length;
  const all = days(records).filter(d => historyMonth === 'all' || d.date.startsWith(historyMonth));
  const opts = filterOptions(all);
  if (!opts.some(([key]) => key === historyFilter)) historyFilter = 'all'; // that kind of day no longer exists
  $('#history-filter').replaceChildren(...opts.map(([key, text]) => new Option(text, key, false, key === historyFilter)));
  $('#history-filter').disabled = !everything.length;
  historyCombo = fillComboFilter($('#history-combo'), ofKind(), historyCombo);
  const list = sorted(shownDays());
  $('#history-reset').hidden = historyMonth === 'all' && historyFilter === 'all' && historyCombo === 'all' && historySort === 'newest';
  $('#history-sort').replaceChildren(...Object.entries(SORTS).map(([k, t]) => new Option(t, k, false, k === historySort)));
  const trips = list.filter(d => d.driver).length;
  $('#history-count').textContent = historyFilter === 'holiday' ? plural(list.length, 'holiday')
    : historyFilter === 'unfilled' ? `${plural(list.length, 'weekday')} not entered yet`
    : `${plural(list.length, 'day')} · ${plural(trips, 'trip')}`;
  $('#export').disabled = !list.length;
  $('#history-list').replaceChildren(...list.map(d => {
    const label = el('span', '', shortDate(d.date));
    const what = d.unfilled ? 'Not entered yet' : d.holiday ? 'Office closed' : d.driver ? `${groupName(d.present)}` : d.present.length ? `Only ${groupName(d.present)}` : 'Nobody in';
    label.append(el('small', '', [comboName(records, d.present), what, noteText(records, d)].filter(Boolean).join(' · ')));
    const right = el('span', 'right', d.unfilled ? 'Yet to fill' : d.holiday ? 'Holiday' : d.driver ? nameOf(d.driver) + (d.for ? ` for ${nameOf(d.for)}` : '') : d.present.length === 1 ? `No car pool · ${nameOf(d.present[0])}` : 'No car pool');
    if (d.unfilled) right.classList.add('todo-label');
    const tag = badge(records, d);
    if (tag) right.append(el('small', `badge ${tag.toLowerCase()}`, tag));
    const row = el('button', 'entry', label, right);
    row.type = 'button';
    row.onclick = () => { tab = 'day'; goTo(d.date); };
    return row;
  }));
  if (!list.length) $('#history-list').append(el('p', 'empty', everything.length ? 'No days match this filter.' : 'Nothing recorded yet. Days you save appear here.'));
}
$('#history-filter').onchange = ev => { historyFilter = ev.target.value; renderHistory(); };
$('#history-combo').onchange = ev => { historyCombo = ev.target.value; renderHistory(); };
$('#history-sort').onchange = ev => { historySort = ev.target.value; localStorage.setItem(SORT_KEY, historySort); renderHistory(); };
$('#history-reset').onclick = () => {
  historyMonth = 'all'; historyFilter = 'all'; historyCombo = 'all'; historySort = 'newest';
  localStorage.removeItem(SORT_KEY);
  renderHistory();
  $('#history-month').focus();
};
$('#history-month').onchange = ev => { historyMonth = ev.target.value; renderHistory(); };
$('#export').onclick = () => {
  const a = el('a');
  a.href = URL.createObjectURL(new Blob(['﻿', toCsv(records, shownDays())], { type: 'text/csv' }));
  const part = historyFilter === 'all' ? '' : historyFilter === 'holiday' ? '-holidays' : historyFilter === 'none' ? '-no-car-pool' : historyFilter === 'unfilled' ? '-yet-to-fill'
    : `-${groupOf(records, historyFilter.split('+')).map(nameOf).join('-').toLowerCase().replace(/[^a-z0-9-]+/g, '')}`;
  a.download = `carpool${historyMonth === 'all' ? '' : `-${historyMonth}`}${part}${historyCombo === 'all' ? '' : `-${comboName(records, historyCombo.split('+')).toLowerCase()}`}-${localDate()}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

/* ---------- table view ---------- */
// One row per weekday of the chosen month or year, oldest first, like a spreadsheet. Weekdays not entered show as Yet to fill.
const TABLE_KEY = 'carpool:table-month';
let tableCombo = 'all';
let tableText = '';
// Column filters with a fixed set of choices. values: what a day counts under in that column.
const COLUMNS = {
  day: { all: 'All days', values: d => [String(asDate(d.date).getDay())], label: v => asDate(`2026-06-0${v}`).toLocaleDateString(undefined, { weekday: 'long' }) },
  driver: { all: 'All drivers', values: d => d.unfilled || d.holiday ? [] : [d.driver ?? 'none'], label: v => v === 'none' ? 'No car pool' : nameOf(v) },
  office: { all: 'Anyone', values: d => d.unfilled ? ['todo'] : d.holiday ? ['holiday'] : d.present.length ? d.present : ['nobody'],
    label: v => ({ todo: 'Yet to fill', holiday: 'Holiday', nobody: 'Nobody in' })[v] ?? nameOf(v) },
  zsc: { all: 'All', values: d => d.unfilled || d.holiday ? [] : [!d.zsc ? 'blank' : d.zsc === true ? 'open' : d.zsc], label: v => ({ blank: 'Blank', open: 'Not specified' })[v] ?? nameOf(v) },
};
const tablePick = Object.fromEntries(Object.keys(COLUMNS).map(k => [k, 'all']));
function fillColumnFilter(key, list) {
  const { all, values, label } = COLUMNS[key];
  const count = new Map();
  for (const d of list) for (const v of values(d)) count.set(v, (count.get(v) ?? 0) + 1);
  if (!count.has(tablePick[key])) tablePick[key] = 'all';
  const order = [...members(records).map(m => m.id), 'none', 'holiday', 'nobody', 'open', 'blank', 'todo'];
  const rank = v => key === 'day' ? Number(v) : order.indexOf(v);
  $(`#table-${key}`).replaceChildren(new Option(all, 'all'), ...[...count].sort((a, b) => rank(a[0]) - rank(b[0])).map(([v, n]) => new Option(`${label(v)} (${n})`, v)));
  $(`#table-${key}`).value = tablePick[key];
}
let tableMonth = localStorage.getItem(TABLE_KEY) || ''; // '2026-12', or '2026' for all its months
function renderTable() {
  const entered = days(records);
  const all = [...entered, ...missedDays()];
  const opts = months(all);
  const years = [...new Set(opts.map(([ym]) => ym.slice(0, 4)))];
  if (!years.includes(tableMonth) && !opts.some(([ym]) => ym === tableMonth)) tableMonth = months(entered)[0]?.[0] ?? opts[0]?.[0] ?? '';
  const filled = ym => entered.filter(d => d.date.startsWith(ym)).length;
  $('#table-month').replaceChildren(...years.map(y => new Option(`All months (${y})`, y, false, y === tableMonth)), ...opts.map(([ym, n]) => new Option(`${monthName(ym)} (${filled(ym)} of ${n})`, ym, false, ym === tableMonth)));
  const inTable = all.filter(d => d.date.startsWith(tableMonth)).sort((a, b) => a.date.localeCompare(b.date));
  tableCombo = fillComboFilter($('#table-combo'), inTable, tableCombo);
  for (const key in COLUMNS) fillColumnFilter(key, inTable);
  const text = tableText.trim().toLowerCase();
  const list = inTable.filter(d => hasCombo(d, tableCombo) && (d.note ?? '').toLowerCase().includes(text)
    && Object.keys(COLUMNS).every(k => tablePick[k] === 'all' || COLUMNS[k].values(d).includes(tablePick[k])));
  const filtered = !!text || tableCombo !== 'all' || Object.values(tablePick).some(v => v !== 'all');
  $('#table-reset').hidden = !filtered;
  const todo = list.filter(d => d.unfilled).length;
  $('#table-count').textContent = filtered ? `${list.length} of ${plural(inTable.length, 'day')} shown` : list.length ? `${plural(list.length - todo, 'day')} entered · ${todo} yet to fill` : 'Nothing recorded yet.';
  const dateText = iso => asDate(iso).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  $('#day-table tbody').replaceChildren(...list.map(d => {
    const who = d.unfilled ? 'Yet to fill' : d.holiday ? 'Holiday' : d.present.length ? groupName(d.present) : 'Nobody in';
    const driver = d.unfilled || d.holiday ? '' : d.driver ? nameOf(d.driver) + (d.for ? ` for ${nameOf(d.for)}` : '') : 'No car pool';
    const tr = document.createElement('tr');
    if (d.unfilled) tr.className = 'todo-row';
    if (d.holiday) tr.className = 'holiday-row';
    const zsc = !d.zsc ? '' : d.zsc === true ? 'Not specified' : nameOf(d.zsc);
    for (const text of [dateText(d.date), driver, comboName(records, d.present) ?? '', who, zsc, d.note ?? '']) tr.append(el('td', '', text));
    const tag = badge(records, d);
    if (tag) tr.cells[1].append(' ', el('small', `badge ${tag.toLowerCase()}`, tag));
    tr.tabIndex = 0;
    tr.title = 'Open this day';
    tr.onclick = tr.onkeydown = ev => { if (ev.type === 'keydown' && ev.key !== 'Enter') return; tab = 'day'; goTo(d.date); };
    return tr;
  }));
}
for (const key in COLUMNS) $(`#table-${key}`).onchange = ev => { tablePick[key] = ev.target.value; renderTable(); };
$('#table-text').oninput = ev => { tableText = ev.target.value; renderTable(); };
$('#table-reset').onclick = () => {
  tableCombo = 'all';
  tableText = $('#table-text').value = '';
  for (const key in tablePick) tablePick[key] = 'all';
  renderTable();
  $('#table-month').focus();
};
$('#table-combo').onchange = ev => { tableCombo = ev.target.value; renderTable(); };
$('#table-month').onchange = ev => { tableMonth = ev.target.value; localStorage.setItem(TABLE_KEY, tableMonth); renderTable(); };

/* ---------- layout ---------- */
function render() {
  for (const t of ['day', 'groups', 'history', 'table']) {
    $(`#tab-${t}`).setAttribute('aria-pressed', tab === t);
    $(`#${t}`).hidden = tab !== t;
  }
  if (tab === 'day') renderDay();
  if (tab === 'groups') renderGroups();
  if (tab === 'history') renderHistory();
  if (tab === 'table') renderTable();
  if ($('#settings-dialog').open) renderMembers();
}
for (const t of ['day', 'groups', 'history', 'table']) {
  $(`#tab-${t}`).onclick = () => {
    tab = t;
    localStorage.setItem(TAB_KEY, t);
    render();
  };
}

/* ---------- members ---------- */
const cleanName = text => text.trim().replace(/\s+/g, ' ');
const takenName = (name, except) => members(records).find(m => m.id !== except && m.name.toLowerCase() === name.toLowerCase());

function renderMembers() {
  const used = new Set(days(records).flatMap(d => d.present));
  $('#member-list').replaceChildren(...members(records).map(m => {
    const button = (text, action, className = '') => {
      const b = el('button', `small ${className}`, text);
      b.type = 'button';
      b.onclick = action;
      return b;
    };
    const row = el('div', 'member', el('span', 'member-name', m.name, el('small', '', `${m.temp ? 'Temporary' : 'Fixed'}${m.active ? '' : ' · Left'}`)));
    row.append(button('Rename', () => {
      const name = cleanName(prompt(`New name for ${m.name}`, m.name) ?? '');
      if (!name || name === m.name) return;
      if (takenName(name, m.id)) { alert(`${name} is already a member.`); return; }
      commit({ ...m, name });
    }));
    row.append(button(m.temp ? 'Make fixed' : 'Make temporary', () => commit({ ...m, temp: !m.temp })));
    row.append(button(m.active ? 'Mark as left' : 'Mark as back', () => commit({ ...m, active: !m.active })));
    if (!used.has(m.id)) {
      row.append(button('Delete', () => {
        if (confirm(`Delete ${m.name}? They are not in any recorded day.`)) commit({ id: m.id, type: 'member', deleted: true });
      }, 'danger'));
    }
    return row;
  }));
  if (!members(records).length) $('#member-list').append(el('p', 'muted', 'No members yet.'));
}
$('#member-form').onsubmit = ev => {
  ev.preventDefault();
  const input = $('#new-member');
  const error = $('#member-error');
  const name = cleanName(input.value);
  if (!name) { error.textContent = 'Type a name first.'; input.focus(); return; }
  if (takenName(name)) { error.textContent = `${name} is already a member.`; input.focus(); return; }
  error.textContent = '';
  input.value = '';
  const temp = $('#new-temp').checked;
  $('#new-temp').checked = false;
  const order = Math.max(0, ...members(records).map(m => m.order)) + 1;
  draft = null; // today's default group now includes them
  commit({ id: `member:${crypto.randomUUID()}`, type: 'member', name, active: true, order, ...(temp ? { temp } : {}) });
  input.focus();
};

/* ---------- settings ---------- */
const gh = $('#github-form');
$('#open-settings').onclick = () => {
  renderMembers();
  gh.elements.repo.value = github?.repo ?? '';
  gh.elements.token.value = '';
  gh.elements.token.placeholder = github ? 'Saved. Paste a new one to replace it' : '';
  $('#disconnect').hidden = !github;
  document.querySelectorAll('#settings-dialog .error').forEach(n => { n.textContent = ''; });
  $('#settings-dialog').showModal();
};
gh.onsubmit = async ev => {
  ev.preventDefault();
  const error = gh.querySelector('.error');
  const button = gh.querySelector('[type=submit]');
  const repo = gh.elements.repo.value.trim().replace(/^https:\/\/github\.com\//, '').replace(/(\.git|\/)$/, '');
  const token = gh.elements.token.value.trim() || github?.token;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { error.textContent = 'Enter the repository as owner/name.'; return; }
  if (!token) { error.textContent = 'Paste an access token.'; return; }
  error.textContent = '';
  button.disabled = true;
  try {
    await checkRepo({ repo, token });
    github = { repo, token };
    localStorage.setItem(GITHUB_KEY, JSON.stringify(github));
    $('#settings-dialog').close();
    sync();
  } catch (e) { error.textContent = e.message; } finally { button.disabled = false; }
};
$('#disconnect').onclick = () => {
  localStorage.removeItem(GITHUB_KEY);
  github = null;
  status('Not connected');
  $('#settings-dialog').close();
};
document.querySelectorAll('[data-close]').forEach(b => { b.onclick = () => b.closest('dialog').close(); });
$('#settings-dialog').addEventListener('close', render);

/* ---------- sync ---------- */
let running = false;
let again = false;
let timer;
let lastError = '';

function status(text, detail = '') {
  $('#sync').textContent = text;
  $('#sync').title = detail;
}
function scheduleSync() {
  if (!github) return;
  status('Saved here');
  clearTimeout(timer);
  timer = setTimeout(sync, 1200);
}
async function sync() {
  if (!github) return;
  if (running) { again = true; return; }
  running = true;
  status('Syncing…');
  try {
    await syncOnce(github, () => records, next => { if (serialize(next) !== serialize(records)) store(next); });
    lastError = '';
    status(github ? 'Synced' : 'Not connected');
  } catch (e) {
    lastError = e.message;
    status(navigator.onLine ? 'Sync problem' : 'Offline', e.message);
  } finally {
    running = false;
    if (again) { again = false; sync(); }
  }
}
$('#sync').onclick = () => {
  if (!github) { $('#open-settings').click(); return; }
  if (lastError) alert(lastError);
  sync();
};
addEventListener('online', sync);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { render(); sync(); } });
addEventListener('storage', e => { // another tab changed something
  if (e.key === DATA_KEY && e.newValue) { records = merge(records, parseData(e.newValue)); render(); }
  if (e.key === GITHUB_KEY) { github = JSON.parse(e.newValue ?? 'null'); status(github ? 'Connected' : 'Not connected'); }
});

render();
sync();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
