import test from 'node:test';
import assert from 'node:assert/strict';
import { badge, comboName, combos, groupKey, memberLetters, groups, merge, owed, parseData, put, queue, serialize, suggest, tempStats, toCsv, validRecord, zscQueue } from '../js/core.js';
import { checkRepo, syncOnce } from '../js/sync.js';

const member = (id, name, order, active = true) => ({ id, type: 'member', name, active, order });
const day = (date, present, driver, note = '') => ({ id: `day:${date}`, type: 'day', date, present, driver, note });
const team = () => [member('a', 'A', 1), member('b', 'B', 2), member('c', 'C', 3)].reduce((r, m) => put(r, m), {});
const record = (r, ...list) => list.reduce((all, d) => put(all, d), r);
const next = (r, present, date) => queue(r, present, date).map(s => s.id);

test('each group keeps its own rotation, starting in joining order', () => {
  let r = team();
  assert.deepEqual(next(r, ['a', 'b', 'c'], '2026-12-07'), ['a', 'b', 'c']);
  // Monday: C off, group AB, A drives. Tuesday: everyone in, ABC rotation is untouched by AB.
  r = record(r, day('2026-12-07', ['a', 'b'], 'a'));
  assert.deepEqual(next(r, ['a', 'b', 'c'], '2026-12-08'), ['a', 'b', 'c']);
  r = record(r, day('2026-12-08', ['a', 'b', 'c'], 'a'), day('2026-12-09', ['a', 'b', 'c'], 'b'));
  // Next time C is off, B drives in AB.
  assert.deepEqual(next(r, ['b', 'a'], '2027-01-04'), ['b', 'a']);
  assert.deepEqual(next(r, ['a', 'b', 'c'], '2026-12-10'), ['c', 'a', 'b']);
  // AC and BC have never travelled, so they start fresh.
  assert.deepEqual(next(r, ['c', 'a'], '2026-12-10'), ['a', 'c']);
});

test('a swap counts as a turn for whoever drove', () => {
  let r = record(team(), day('2026-12-07', ['a', 'b', 'c'], 'a'));
  assert.equal(next(r, ['a', 'b', 'c'], '2026-12-08')[0], 'b');
  r = record(r, day('2026-12-08', ['a', 'b', 'c'], 'c')); // B's car in the garage, C drove instead
  assert.deepEqual(next(r, ['a', 'b', 'c'], '2026-12-09'), ['b', 'a', 'c']);
});

test('the rotation for a past day only counts earlier days', () => {
  const r = record(team(), day('2026-12-07', ['a', 'b'], 'a'), day('2026-12-14', ['a', 'b'], 'b'));
  assert.equal(next(r, ['a', 'b'], '2026-12-14')[0], 'b'); // as it was on the 14th
  assert.equal(next(r, ['a', 'b'], '2026-12-21')[0], 'a');
});

test('days without a car pool are recorded but move no rotation', () => {
  const r = record(team(), day('2026-12-07', ['a'], null), day('2026-12-08', [], null));
  assert.deepEqual(next(r, ['a', 'b', 'c'], '2026-12-09'), ['a', 'b', 'c']);
  assert.deepEqual(parseData(serialize(r)), r);
  assert.throws(() => parseData(serialize(record(team(), day('2026-12-09', ['a'], 'b')))), /damaged/); // driver must be present
});

test('a temporary member brings new groups, which stay in history after they leave', () => {
  let r = put(team(), member('d', 'D', 4));
  assert.equal(groups(r).length, 11); // every combination of 2+ from 4 people
  assert.deepEqual(next(r, ['d', 'a', 'b', 'c'], '2026-12-07'), ['a', 'b', 'c', 'd']);
  r = record(r, day('2026-12-07', ['a', 'b', 'd'], 'd'));
  r = put(r, member('d', 'D', 4, false));
  const keys = groups(r).map(g => g.ids.join(''));
  assert.equal(keys.length, 5); // ABC, AB, AC, BC, plus ABD from history
  assert.ok(keys.includes('abd'));
});

test('temporary members join and drive without moving the fixed rotation', () => {
  let r = put(put(team(), { ...member('v', 'V', 4), temp: true }), { ...member('w', 'W', 5), temp: true });
  r = record(r, day('2026-12-07', ['a', 'b', 'c'], 'a'), day('2026-12-08', ['a', 'b', 'c', 'v'], 'b'));
  assert.deepEqual(next(r, ['a', 'b', 'c'], '2026-12-09'), ['c', 'a', 'b']);
  // V drives: no swap, and C stays next with or without V.
  r = record(r, day('2026-12-09', ['a', 'b', 'c', 'v'], 'v'));
  assert.equal(badge(r, r['day:2026-12-09']), '');
  assert.equal(next(r, ['a', 'b', 'c', 'v'], '2026-12-10')[0], 'c');
  assert.equal(next(r, ['a', 'b', 'c'], '2026-12-10')[0], 'c');
  // C off: the pair's own rotation carries on across different temporary members.
  r = record(r, day('2026-12-10', ['a', 'b'], 'a'), day('2026-12-11', ['a', 'b', 'v', 'w'], 'b'));
  assert.deepEqual(next(r, ['a', 'b', 'w'], '2026-12-14'), ['a', 'b']);
  assert.equal(next(r, ['a', 'b', 'c'], '2026-12-14')[0], 'c');
  // One rotation is listed per set of fixed members.
  assert.deepEqual(groups(r).map(g => [groupKey(g.ids), g.trips]), [['a+b+c', 3], ['a+b', 2], ['a+c', 0], ['b+c', 0]]);
  assert.deepEqual(tempStats(r, 'v', '2026-12-14'), { trips: 3, drove: 1, last: '2026-12-09' });
  assert.deepEqual(parseData(serialize(r)), r);
});

test('one fixed member with a temporary one share a rotation of their own', () => {
  const r = record(put(team(), { ...member('v', 'V', 4), temp: true }), day('2026-08-03', ['a', 'v'], 'a'), day('2026-12-07', ['a', 'v'], 'v'));
  assert.deepEqual(next(r, ['a', 'v'], '2026-12-08'), ['a', 'v']);
});

test('days before the fixed rotation started keep a rotation per exact group', () => {
  let r = put(team(), { ...member('v', 'V', 4), temp: true });
  r = record(r, day('2026-08-03', ['a', 'b', 'v'], 'a'), day('2026-08-04', ['a', 'b'], 'b'));
  assert.deepEqual(next(r, ['a', 'b', 'v'], '2026-08-05'), ['b', 'v', 'a']);
  assert.deepEqual(next(r, ['a', 'b'], '2026-08-31'), ['a', 'b']);
  // From 1 September the fixed rotation starts fresh.
  r = record(r, day('2026-08-05', ['a', 'b'], 'a'));
  assert.deepEqual(next(r, ['a', 'b'], '2026-09-01'), ['a', 'b']);
});

test('CSV lists days oldest first with names', () => {
  const r = record(team(), day('2026-12-08', ['b', 'a'], 'b', '=late'), day('2026-12-07', ['c'], null));
  assert.equal(toCsv(r), "Date,Present,Driver,Combo,Note\r\n2026-12-07,C,,Solo-C,\r\n2026-12-08,A + B,B,Duo-AB,'=late");
});

/* ---------- sync, against a stand-in for GitHub's contents API ---------- */
const config = { repo: 'me/data', token: 'test' };
function fakeGitHub({ isPrivate = true } = {}) {
  const hub = { text: null, rev: 0, beforePut: null };
  globalThis.fetch = async (url, opts = {}) => {
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
    if (url.endsWith('/me/data')) return json({ private: isPrivate });
    if (opts.method === 'PUT') {
      hub.beforePut?.();
      hub.beforePut = null;
      const body = JSON.parse(opts.body);
      if (body.sha !== (hub.rev ? `r${hub.rev}` : undefined)) return json({}, body.sha ? 409 : 422);
      hub.text = Buffer.from(body.content, 'base64').toString();
      hub.rev++;
      return json({});
    }
    if (hub.text === null) return json({}, 404);
    return json({ sha: `r${hub.rev}`, encoding: 'base64', content: Buffer.from(hub.text).toString('base64') });
  };
  return hub;
}
const device = records => {
  const d = { records };
  d.sync = () => syncOnce(config, () => d.records, r => { d.records = r; });
  return d;
};

test('two devices converge, and the newest edit of a day wins', async () => {
  fakeGitHub();
  const phone = device(record(team(), day('2026-12-07', ['a', 'b'], 'a'), { ...member('x', 'Zoë ☕', 5) }));
  const pc = device(record(team(), day('2026-12-08', ['a', 'b', 'c'], 'c')));
  await phone.sync();
  await pc.sync();
  await phone.sync();
  assert.equal(serialize(phone.records), serialize(pc.records));
  assert.equal(pc.records.x.name, 'Zoë ☕');
  const later = put(pc.records, day('2026-12-07', ['a', 'b'], 'b'));
  assert.equal(merge(phone.records, later)['day:2026-12-07'].driver, 'b');
});

test('a push from another device mid-sync is not overwritten', async () => {
  const hub = fakeGitHub();
  hub.beforePut = () => { hub.text = serialize(record({}, day('2026-12-01', [], null))); hub.rev = 1; };
  await device(team()).sync();
  assert.ok(parseData(hub.text)['day:2026-12-01'] && parseData(hub.text).a);
});

test('damaged remote data is never overwritten, and public repositories are refused', async () => {
  const hub = fakeGitHub();
  hub.text = '{"version":1,"records":[{}]}';
  hub.rev = 1;
  await assert.rejects(device(team()).sync(), /damaged/);
  assert.equal(hub.rev, 1);
  fakeGitHub({ isPrivate: false });
  await assert.rejects(checkRepo(config), /public/);
});

test('a driving day holds at most 4 people, and groups never exceed 4', async () => {
  const { MAX_POOL } = await import('../js/core.js');
  assert.equal(MAX_POOL, 4);
  let r = [member('d', 'D', 4), member('e', 'E', 5)].reduce((all, m) => put(all, m), team());
  assert.ok(groups(r).every(g => g.ids.length >= 2 && g.ids.length <= 4));
  assert.equal(groups(r).length, 25); // 10 pairs + 10 threes + 5 fours from 5 people
  r = record(r, day('2026-12-07', ['a', 'b', 'c', 'd'], 'd'));
  assert.equal(Object.keys(parseData(serialize(r))).length, Object.keys(r).length);
  assert.throws(() => parseData(serialize(record(r, day('2026-12-08', ['a', 'b', 'c', 'd', 'e'], 'a')))), /damaged/);
});

test('a holiday is recorded with nobody present and moves no rotation', () => {
  const holiday = date => ({ ...day(date, [], null), holiday: true });
  const r = record(team(), day('2026-12-07', ['a', 'b', 'c'], 'a'), holiday('2026-12-08'));
  assert.deepEqual(next(r, ['a', 'b', 'c'], '2026-12-09'), ['b', 'c', 'a']);
  assert.deepEqual(parseData(serialize(r)), r);
  assert.match(toCsv(r), /2026-12-08,Holiday,,/);
  assert.throws(() => parseData(serialize(record(team(), { ...day('2026-12-09', ['a', 'b'], 'a'), holiday: true }))), /damaged/);
});

test('a trip to Zyed Sports City is kept with the day and moves no rotation', () => {
  const trip = zsc => record(team(), { ...day('2026-12-07', ['a', 'b', 'c'], 'a'), note: 'late', zsc });
  assert.deepEqual(next(trip('b'), ['a', 'b', 'c'], '2026-12-08'), ['b', 'c', 'a']);
  assert.deepEqual(parseData(serialize(trip('b'))), trip('b'));
  assert.match(toCsv(trip('b')), /To Zyed Sports City: B · late$/);
  assert.match(toCsv(trip(true)), /To Zyed Sports City · late$/);
  assert.throws(() => parseData(serialize(trip('d'))), /damaged/);
  assert.throws(() => parseData(serialize(record(team(), { ...day('2026-12-07', [], null), zsc: true }))), /damaged/);
});

test('fixed members take turns to drive to Zyed Sports City, separately in each combo', () => {
  let r = record(team(), { ...member('t', 'T', 4), temp: true }, { ...member('u', 'U', 5), temp: true });
  const zsc = (present, date) => zscQueue(r, present, date).map(s => s.id);
  assert.deepEqual(zsc(['a', 'b', 'c', 't']), ['a', 'b', 'c']);
  r = record(r, { ...day('2026-04-01', ['a', 'b', 'c', 't'], 't'), zsc: 'a' }, { ...day('2026-04-02', ['a', 'b', 'c', 't'], 't'), zsc: 'b' },
    { ...day('2026-04-03', ['a', 'b', 'c', 't'], 't'), zsc: 't' }, { ...day('2026-04-06', ['a', 'b', 'c', 't'], 't'), zsc: true });
  assert.deepEqual(zsc(['t', 'c', 'b', 'a']), ['c', 'a', 'b']); // a temporary member or no name moves nobody
  assert.deepEqual(zsc(['a', 'b', 'c', 't'], '2026-04-02'), ['b', 'c', 'a']); // as it was that day
  assert.deepEqual(zsc(['a', 'b', 'c', 'u']), ['a', 'b', 'c']); // another temporary member: another combo, its own order
  assert.deepEqual(zsc(['a', 'b', 't']), ['a', 'b']);
  assert.deepEqual(next(r, ['a', 'b', 'c'], '2026-12-07'), ['a', 'b', 'c']);
});

test('days are filtered by group, holiday or no car pool, and export only those', async () => {
  const { dayKind, days } = await import('../js/core.js');
  const r = record(team(), day('2026-12-07', ['b', 'a'], 'a'), day('2026-12-08', ['a', 'b', 'c'], 'b'),
    { ...day('2026-12-09', [], null), holiday: true }, day('2026-12-10', ['c'], null), day('2026-12-11', ['a', 'b'], 'b'));
  const kinds = days(r).map(dayKind);
  assert.deepEqual(kinds, ['a+b', 'none', 'holiday', 'a+b+c', 'a+b']);
  const ab = days(r).filter(d => dayKind(d) === 'a+b');
  assert.equal(toCsv(r, ab), 'Date,Present,Driver,Combo,Note\r\n2026-12-07,A + B,A,Duo-AB,\r\n2026-12-11,A + B,B,Duo-AB,');
});

test('months with recorded days are listed newest first with counts', async () => {
  const { months, days } = await import('../js/core.js');
  const r = record(team(), day('2026-11-30', ['a', 'b'], 'a'), day('2026-12-01', ['a', 'b'], 'b'), day('2026-12-02', [], null));
  assert.deepEqual(months(days(r)), [['2026-12', 2], ['2026-11', 1]]);
  assert.deepEqual(months([]), []);
});

test('groups can be placed in any order, which is saved and synced', async () => {
  const { moveGroup, groupKey } = await import('../js/core.js');
  let r = team();
  const keys = () => groups(r).map(g => groupKey(g.ids));
  assert.deepEqual(keys(), ['a+b+c', 'a+b', 'a+c', 'b+c']);
  r = put(r, moveGroup(r, 'b+c', 0));
  assert.deepEqual(keys(), ['b+c', 'a+b+c', 'a+b', 'a+c']);
  r = put(r, moveGroup(r, 'a+b+c', 3));
  assert.deepEqual(keys(), ['b+c', 'a+b', 'a+c', 'a+b+c']);
  r = put(r, member('d', 'D', 4)); // new groups go after the placed ones
  assert.deepEqual(keys().slice(0, 4), ['b+c', 'a+b', 'a+c', 'a+b+c']);
  assert.deepEqual(parseData(serialize(r)), r);
  assert.throws(() => parseData(serialize(put(r, { id: 'layout:groups', type: 'layout', order: [1] }))), /damaged/);
});

test("someone's first drive in a group is never a swap, whatever order days are entered", async () => {
  const { isSwap } = await import('../js/core.js');
  // Entered newest first: Dec, then back to Oct 27, the group's first trip, which B drove.
  let r = record(team(), day('2026-12-01', ['a', 'b'], 'a'), day('2026-10-27', ['a', 'b'], 'b'));
  const swap = date => isSwap(queue(r, r[`day:${date}`].present, date), r[`day:${date}`].driver);
  assert.equal(swap('2026-10-27'), false);
  assert.equal(swap('2026-12-01'), false); // A's turn after B
  r = record(r, day('2026-12-02', ['a', 'b'], 'a'));
  assert.equal(swap('2026-12-02'), true); // B was due; A drove again
  r = record(r, day('2026-11-03', ['a', 'b', 'c'], 'c'), day('2026-11-04', ['a', 'b', 'c'], 'b'));
  assert.equal(swap('2026-11-03'), false);
  assert.equal(swap('2026-11-04'), false); // B has not driven in ABC yet
});

test('weekdays with nothing recorded are listed as yet to fill', async () => {
  const { unfilled, dayKind } = await import('../js/core.js');
  let r = record(team(), day('2026-12-08', ['a', 'b'], 'a'), { ...day('2026-12-09', [], null), holiday: true });
  r = put(r, { id: 'day:2026-12-10', type: 'day', deleted: true }); // cleared days count as missed
  const missed = unfilled(r, '2026-12-04', '2026-12-14');
  assert.deepEqual(missed.map(d => d.date), ['2026-12-14', '2026-12-11', '2026-12-10', '2026-12-07', '2026-12-04']);
  assert.equal(dayKind(missed[0]), 'unfilled');
  assert.equal(toCsv(r, missed.slice(0, 1)), 'Date,Present,Driver,Combo,Note\r\n2026-12-14,Yet to fill,,,');
  assert.equal(unfilled(r, '2026-01-01', '2026-12-31').length + 2, 261); // 261 weekdays in 2026
});

test('a swap to be paid back keeps the order, and is repaid on the next turn of the person owed, in any group', () => {
  // R, K, J in joining order. Mon R, Tue K, Wed J's car broke so K drove for J.
  let r = [member('r', 'R', 1), member('k', 'K', 2), member('j', 'J', 3)].reduce((all, m) => put(all, m), {});
  const swap = { ...day('2026-12-09', ['r', 'k', 'j'], 'k'), for: 'j' };
  assert.ok(validRecord(put({}, swap)['day:2026-12-09']));
  r = record(r, day('2026-12-07', ['r', 'k', 'j'], 'r'), day('2026-12-08', ['r', 'k', 'j'], 'k'), swap);
  assert.deepEqual(owed(r), [{ from: 'j', to: 'k', n: 1 }]);
  assert.equal(badge(r, r['day:2026-12-09']), 'Swap');
  // Thu: the order stays, so R is next, and nobody owes R.
  assert.deepEqual(suggest(r, ['r', 'k', 'j'], '2026-12-10').next, 'r');
  assert.equal(suggest(r, ['r', 'k', 'j'], '2026-12-10').payer, null);
  r = record(r, day('2026-12-10', ['r', 'k', 'j'], 'r'));
  // Fri: K's turn in RKJ, so J is suggested to pay it back.
  const fri = suggest(r, ['r', 'k', 'j'], '2026-12-11');
  assert.deepEqual([fri.next, fri.payer], ['k', 'j']);
  // ...or the payback can happen in KJ instead, on K's turn there.
  r = record(r, day('2026-12-01', ['k', 'j'], 'j')); // last KJ trip: J drove, so K is next in KJ
  const kj = suggest(r, ['k', 'j'], '2026-12-11');
  assert.deepEqual([kj.next, kj.payer], ['k', 'j']);
  r = record(r, { ...day('2026-12-11', ['k', 'j'], 'j'), for: 'k' });
  assert.deepEqual(owed(r), []);
  assert.equal(badge(r, r['day:2026-12-11']), 'Payback');
  // The payback counts as K's turn in KJ, so J is next there; RKJ is untouched: K is still next in it.
  assert.equal(next(r, ['k', 'j'], '2026-12-14')[0], 'j');
  assert.equal(next(r, ['r', 'k', 'j'], '2026-12-14')[0], 'k');
});

test('a day can only count for someone present who is not the driver', () => {
  const ok = d => validRecord(put({}, d)[d.id]);
  assert.equal(ok({ ...day('2026-12-09', ['a', 'b'], 'a'), for: 'c' }), false);
  assert.equal(ok({ ...day('2026-12-09', ['a', 'b'], 'a'), for: 'a' }), false);
  assert.equal(ok({ ...day('2026-12-09', ['a'], null), for: 'a' }), false);
  assert.equal(ok({ ...day('2026-12-09', ['a', 'b'], 'a'), for: 'b' }), true);
});

test('combos match the sheet names, whichever order people are ticked in', () => {
  const r = record({}, member('r', 'Roshin', 1), member('k', 'Karthik', 2), member('j', 'Jardin', 3),
    member('v', 'Vinil', 4), member('m', 'Jiju Mathew', 5), member('b', 'Biju', 6));
  assert.deepEqual([...memberLetters(r).values()], ['R', 'K', 'J', 'V', 'M', 'B']);
  assert.equal(comboName(r, ['j', 'r', 'k']), 'Trio01-RKJ');
  assert.equal(comboName(r, ['k', 'm', 'j']), 'Trio05-JMK');
  assert.equal(comboName(r, ['v', 'k', 'r', 'j']), 'Quad03-RKJV');
  assert.equal(comboName(r, ['v', 'k', 'r']), 'Trio-RKV'); // not in the sheet
  assert.equal(comboName(r, []), null);
  assert.equal(combos(r, ['r', 'k', 'j', 'v', 'm', 'b']).length, 20);
  assert.deepEqual(combos(r, ['r', 'k']).map(c => c.name), ['Solo01-R', 'Solo02-K', 'Duo01-RK']);
});
