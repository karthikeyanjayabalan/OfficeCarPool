// Pure data logic. Every synced item is a record: {id, type, updatedAt, deleted?, ...}.
//   member: {name, active, order, temp?}   active is false once a member has left; temp marks a temporary member
//   day:    {date, present: [memberId], driver: memberId | null, note, holiday?, for?, zsc?}   a holiday has nobody present
//           for: on a turn swapped to be paid back, or a payback, the person whose turn it was
//           zsc: someone went to Zyed Sports City: their memberId, or true when it is not said who
//   layout: {id: 'layout:groups', order: [groupKey]}   the order the user placed the groups in

// One car takes at most this many people on a driving day.
export const MAX_POOL = 4;

export const GROUP_ORDER = 'layout:groups';

// From this day the fixed members keep one rotation while temporary members come and go.
// Earlier days keep the rule they were driven by: a separate rotation for every exact group.
export const FIXED_FROM = '2026-09-01';

const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const isName = s => typeof s === 'string' && s.trim() !== '' && s.length <= 60;

export function validRecord(r) {
  if (!r || typeof r.id !== 'string' || !Number.isFinite(r.updatedAt)) return false;
  if (r.deleted) return true;
  if (r.type === 'member') return isName(r.name) && typeof r.active === 'boolean' && Number.isFinite(r.order)
    && (r.temp === undefined || typeof r.temp === 'boolean');
  if (r.type === 'day') {
    return isDate(r.date) && r.id === `day:${r.date}` && Array.isArray(r.present) && r.present.every(p => typeof p === 'string')
      && new Set(r.present).size === r.present.length && r.present.length <= MAX_POOL && (r.driver === null || r.present.includes(r.driver)) && typeof r.note === 'string'
      && (r.holiday === undefined || (r.holiday === true && !r.present.length && r.driver === null))
      && (r.zsc === undefined || (r.zsc === true && r.present.length > 0) || (typeof r.zsc === 'string' && r.present.includes(r.zsc)))
      && (r.for === undefined || (r.driver !== null && r.for !== r.driver && r.present.includes(r.for)));
  }
  if (r.type === 'layout') return r.id === GROUP_ORDER && Array.isArray(r.order) && r.order.every(k => typeof k === 'string');
  return false;
}

export function parseData(text) {
  const data = JSON.parse(text);
  if (data?.version !== 1 || !Array.isArray(data.records) || !data.records.every(validRecord)) {
    throw new Error('The car pool data file is damaged or from a newer app version. It was not changed.');
  }
  return Object.fromEntries(data.records.map(r => [r.id, r]));
}

export function serialize(records) {
  const sorted = Object.values(records).sort((a, b) => (a.id < b.id ? -1 : 1));
  return JSON.stringify({ version: 1, records: sorted }, null, 1);
}

// Newest edit wins per record; ties resolve the same way on every device.
export function merge(a, b) {
  const out = { ...a };
  for (const [id, r] of Object.entries(b)) {
    const old = out[id];
    if (!old || r.updatedAt > old.updatedAt ||
      (r.updatedAt === old.updatedAt && JSON.stringify(r) > JSON.stringify(old))) out[id] = r;
  }
  return out;
}

export function put(records, record, now = Date.now()) {
  const updatedAt = Math.max(now, (records[record.id]?.updatedAt ?? 0) + 1);
  return { ...records, [record.id]: { ...record, updatedAt } };
}

/* ---------- members, days and groups ---------- */
const live = (records, type) => Object.values(records).filter(r => r.type === type && !r.deleted);

// All members ever added, in the order they joined.
export const members = records => live(records, 'member').sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));

// Recorded days, newest first.
export const days = records => live(records, 'day').sort((a, b) => b.date.localeCompare(a.date));

// A group is exactly the set of members present, written in joining order.
export function groupOf(records, present) {
  const rank = new Map(members(records).map((m, i) => [m.id, i]));
  return [...present].sort((a, b) => (rank.get(a) ?? 1e9) - (rank.get(b) ?? 1e9) || a.localeCompare(b));
}
export const groupKey = ids => [...ids].sort().join('+');

/* ---------- combos ---------- */
// Short names for who is in, as used in the car pool sheet: size, number and one letter per person.
export const COMBOS = ['Solo01-R', 'Solo02-K', 'Solo03-J', 'Solo04-B',
  'Duo01-RK', 'Duo02-RJ', 'Duo03-RB', 'Duo04-KJ', 'Duo05-KB', 'Duo06-JB',
  'Trio01-RKJ', 'Trio02-RKB', 'Trio03-RJB', 'Trio04-KJB', 'Trio05-JMK',
  'Quad01-RKJB', 'Quad02-RKJM', 'Quad03-RKJV', 'Quad04-RKMV', 'Quad05-RJMV'];
const SIZES = ['', 'Solo', 'Duo', 'Trio', 'Quad'];

// One letter per member, in joining order: the first letter of a name not taken yet,
// trying each word's initial before the other letters (a second J, "Jiju Mathew", becomes M).
export function memberLetters(records) {
  const out = new Map();
  const taken = new Set();
  for (const m of members(records)) {
    const words = m.name.trim().toUpperCase().split(/\s+/);
    const letter = [...words.map(w => [...w][0]), ...words.join('')].find(c => !taken.has(c)) ?? '?';
    taken.add(letter);
    out.set(m.id, letter);
  }
  return out;
}

// The combos that can be picked from these members: [{name, ids}].
export function combos(records, ids) {
  const letters = memberLetters(records);
  const byLetter = new Map(ids.map(id => [letters.get(id), id]));
  return COMBOS.map(name => ({ name, ids: [...name.split('-')[1]].map(c => byLetter.get(c)) }))
    .filter(c => c.ids.every(Boolean));
}

// The combo for exactly these people. One the sheet has no number for is named by its letters: Trio-RKV.
export function comboName(records, present) {
  if (!present.length) return null;
  const known = combos(records, present).find(c => groupKey(c.ids) === groupKey(present));
  const letters = memberLetters(records);
  return known?.name ?? `${SIZES[present.length] ?? 'Group'}-${groupOf(records, present).map(id => letters.get(id) ?? '?').join('')}`;
}

// Whose turn a trip counts as: the person driven for, when the turn is to be paid back
// (or is a payback), otherwise the driver.
export const turnOf = d => d.for ?? d.driver;

// The people whose rotation applies when `present` are in: the fixed members among them.
// With fewer than two fixed members in, the exact group shares a rotation of its own.
export function rotationOf(records, present) {
  const fixed = present.filter(id => !records[id]?.temp);
  return groupOf(records, fixed.length >= 2 ? fixed : present);
}

// Who drives next, then after them, for a day on `date`.
// Each set of fixed members keeps its own rotation, whichever temporary members are in: whoever had
// a turn longest ago in it goes first, and anyone who has not had one yet goes before them, in joining
// order. A temporary member's drive moves nobody. A plain swap counts as a turn for the person who
// actually drove; one to be paid back counts for the person driven for.
export function queue(records, present, date = '9999-12-31') {
  const group = date >= FIXED_FROM ? rotationOf(records, present) : groupOf(records, present);
  const shared = date >= FIXED_FROM && group.every(id => !records[id]?.temp);
  const key = groupKey(group);
  const stats = new Map(group.map((id, i) => [id, { id, rank: i, last: '', turns: 0 }]));
  for (const d of days(records)) {
    if (d.date >= date || !d.driver || (shared && d.date < FIXED_FROM)) continue;
    if (groupKey(shared ? rotationOf(records, d.present) : d.present) !== key) continue;
    const s = stats.get(turnOf(d));
    if (!s) continue; // a temporary member drove
    s.turns++;
    if (d.date > s.last) s.last = d.date;
  }
  return [...stats.values()].sort((a, b) => a.last.localeCompare(b.last) || a.rank - b.rank);
}

// Who drives to Zyed Sports City next when a temporary member drives the car pool: the fixed members
// who are in, whoever went longest ago first. Each exact combo, temporary members included, keeps its own order.
// Separate from the driving rotation, and not limited to FIXED_FROM.
export function zscQueue(records, present, date = '9999-12-31') {
  const ids = groupOf(records, present).filter(id => !records[id]?.temp);
  const stats = new Map(ids.map((id, rank) => [id, { id, rank, last: '', turns: 0 }]));
  for (const d of days(records)) {
    const s = stats.get(d.zsc);
    if (!s || d.date >= date || groupKey(d.present) !== groupKey(present)) continue;
    s.turns++;
    if (d.date > s.last) s.last = d.date;
  }
  return [...stats.values()].sort((a, b) => a.last.localeCompare(b.last) || a.rank - b.rank);
}

// A swap is when someone drives out of turn. Until a person has driven in a group, the order
// among people who have not is only joining order, so their first drive is never a swap.
export function isSwap(q, driver) {
  return !!driver && q[0]?.id !== driver && (q.find(s => s.id === driver)?.turns ?? 0) > 0;
}

// How often a temporary member was in the car pool and drove before `date`, to help choose who drives.
export function tempStats(records, id, date = '9999-12-31') {
  const trips = days(records).filter(d => d.date < date && d.driver && d.present.includes(id));
  const drove = trips.filter(d => d.driver === id);
  return { trips: trips.length, drove: drove.length, last: drove[0]?.date ?? '' };
}

// Turns people owe each other before `date`, across all groups: [{from, to, n}], `from` owes `to` n turns.
// Each day with `for` means the driver drove for that person, who owes them a turn; driving back cancels it.
export function owed(records, date = '9999-12-31') {
  const net = new Map();
  for (const d of days(records)) {
    if (d.date >= date || !d.for) continue;
    const [a, b] = [d.for, d.driver].sort();
    net.set(`${a}>${b}`, (net.get(`${a}>${b}`) ?? 0) + (a === d.for ? 1 : -1));
  }
  return [...net].filter(([, n]) => n).map(([k, n]) => {
    const [a, b] = k.split('>');
    return n > 0 ? { from: a, to: b, n } : { from: b, to: a, n: -n };
  });
}
const owes = (list, from, to) => list.find(o => o.from === from && o.to === to)?.n ?? 0;

// The rotation for a day, and who should drive: if someone present owes the person next in turn,
// they drive for them to pay it back, whichever group the turn was owed in.
export function suggest(records, present, date) {
  const q = queue(records, present, date);
  const next = q[0].id;
  const debts = owed(records, date);
  const payer = present.filter(p => p !== next && owes(debts, p, next) > 0)
    .sort((a, b) => owes(debts, b, next) - owes(debts, a, next))[0] ?? null;
  return { q, next, payer, debts };
}
// Whether `driver` taking `next`'s turn on `date` pays back a turn they owe them.
export const repays = (records, date, driver, next) => owes(owed(records, date), driver, next) > 0;

// The badge for a day: 'Payback' when the driver repaid a turn, 'Swap' when someone drove out of turn.
export function badge(records, d) {
  if (!d.driver) return '';
  if (d.for) return repays(records, d.date, d.driver, d.for) ? 'Payback' : 'Swap';
  return isSwap(queue(records, d.present, d.date), d.driver) ? 'Swap' : '';
}

// Rotations worth showing: every combination of two to MAX_POOL current fixed members, plus any used before.
export function groups(records) {
  const active = members(records).filter(m => m.active && !m.temp).map(m => m.id);
  const out = new Map();
  if (active.length <= 5) {
    for (let mask = 1; mask < 1 << active.length; mask++) {
      const ids = active.filter((_, i) => mask & (1 << i));
      if (ids.length >= 2 && ids.length <= MAX_POOL) out.set(groupKey(ids), ids);
    }
  }
  const used = days(records).filter(d => d.present.length >= 2).map(d => ({ d, ids: rotationOf(records, d.present) }));
  for (const { ids } of used) out.set(groupKey(ids), ids);
  return [...out.values()].map(ids => {
    const trips = used.filter(u => u.d.driver && groupKey(u.ids) === groupKey(ids)).map(u => u.d);
    return { ids: groupOf(records, ids), trips: trips.length, last: trips[0]?.date ?? '' };
  }).sort((a, b) => placed(records, a.ids) - placed(records, b.ids) || b.ids.length - a.ids.length || b.trips - a.trips);
}

// Where the user placed a group; groups never placed go after, in the default order.
export function placed(records, ids) {
  const order = records[GROUP_ORDER]?.deleted ? [] : records[GROUP_ORDER]?.order ?? [];
  const i = order.indexOf(groupKey(ids));
  return i === -1 ? Infinity : i;
}

// The layout record after moving one group to a new position in the list shown.
export function moveGroup(records, key, to) {
  const keys = groups(records).map(g => groupKey(g.ids)).filter(k => k !== key);
  keys.splice(Math.max(0, Math.min(to, keys.length)), 0, key);
  return { id: GROUP_ORDER, type: 'layout', order: keys };
}

/* ---------- export ---------- */
function csv(rows) {
  const cell = v => {
    let s = String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheets treating notes as formulas
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return rows.map(r => r.map(cell).join(',')).join('\r\n');
}

// Which history filter a day belongs to: 'holiday', 'none' (fewer than two in), or its group key.
export const dayKind = d => (d.unfilled ? 'unfilled' : d.holiday ? 'holiday' : d.present.length < 2 ? 'none' : groupKey(d.present));

export const ZSC = 'To Zyed Sports City';
// The day's note as shown in lists, starting with the trip to Zyed Sports City if there was one.
export function noteText(records, d) {
  const who = typeof d.zsc === 'string' ? `: ${records[d.zsc]?.name ?? '?'}` : '';
  return [d.zsc ? ZSC + who : '', d.note].filter(Boolean).join(' · ');
}

// list: the days to include, newest first (all days by default).
export function toCsv(records, list = days(records)) {
  const name = Object.fromEntries(members(records).map(m => [m.id, m.name]));
  const rows = [...list].reverse().map(d => [d.date, d.unfilled ? 'Yet to fill' : d.holiday ? 'Holiday' : groupOf(records, d.present).map(id => name[id] ?? '?').join(' + '), d.driver ? (name[d.driver] ?? '?') + (d.for ? ` (for ${name[d.for] ?? '?'})` : '') : '', comboName(records, d.present) ?? '', noteText(records, d)]);
  return csv([['Date', 'Present', 'Driver', 'Combo', 'Note'], ...rows]);
}

// Months that have recorded days, newest first: [['2026-12', count], ...]
export function months(dayList) {
  const count = new Map();
  for (const d of dayList) count.set(d.date.slice(0, 7), (count.get(d.date.slice(0, 7)) ?? 0) + 1);
  return [...count].sort((a, b) => b[0].localeCompare(a[0]));
}

// Weekdays from `from` to `to` (inclusive) with nothing recorded, newest first, shaped like days
// so lists can show them: {date, present: [], driver: null, note: '', unfilled: true}.
export function unfilled(records, from, to) {
  const out = [];
  const [y, m, d] = from.split('-').map(Number);
  for (let t = Date.UTC(y, m - 1, d); ; t += 864e5) {
    const day = new Date(t);
    const iso = day.toISOString().slice(0, 10);
    if (iso > to) break;
    const saved = records[`day:${iso}`];
    if (day.getUTCDay() % 6 !== 0 && (!saved || saved.deleted)) {
      out.push({ id: `todo:${iso}`, type: 'day', date: iso, present: [], driver: null, note: '', unfilled: true });
    }
  }
  return out.reverse();
}
