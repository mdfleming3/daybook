/**
 * Daybook — acceptance tests you can run from the Daybook menu or the editor.
 */

function menuTestIdempotency() {
  var date = askDate_('Test which date? (pick a day with tasks, events or sent mail)');
  if (date) notify_(testPullIdempotency(date));
}

/** Phase 2 test: pull a day twice; the second run must not add rows. */
function testPullIdempotency(date) {
  date = date || Utilities.formatDate(new Date(Date.now() - 86400000), tz_(), 'yyyy-MM-dd');
  function counts() {
    var t = openTable_('Context'), c = {};
    t.rows.forEach(function (r) {
      var o = rowToObj_(t, r);
      if (o.date === date) c[o.source] = (c[o.source] || 0) + 1;
    });
    return c;
  }
  var first = pullDay(date);
  var a = counts();
  var second = pullDay(date);
  var b = counts();
  var sources = Object.keys(a).concat(Object.keys(b)).filter(function (s, i, arr) { return arr.indexOf(s) === i; });
  var same = sources.every(function (s) { return (a[s] || 0) === (b[s] || 0); });
  var lines = ['Idempotency test for ' + date + ': ' + (same ? 'PASS' : 'FAIL')];
  sources.forEach(function (s) { lines.push('  ' + s + ': ' + (a[s] || 0) + ' rows after run 1, ' + (b[s] || 0) + ' after run 2'); });
  if (!sources.length) lines.push('  (no context found for that date; pick a busier day)');
  Object.keys(second.errors).forEach(function (k) { lines.push('  ' + k + ' error: ' + second.errors[k]); });
  return lines.join('\n');
}

/**
 * Server-side sync test (Phase 4 runs the real device test). Uses the reserved
 * date 1900-01-01, then removes everything it created.
 */
function testSyncAndConflict() {
  var token = PropertiesService.getScriptProperties().getProperty(PROP.TOKEN);
  var D = '1900-01-01';
  function post(body) {
    body.token = token;
    return JSON.parse(doPost({ postData: { contents: JSON.stringify(body) } }).getContent());
  }
  var log = [], pass = true;
  function check(label, ok) { log.push((ok ? 'PASS ' : 'FAIL ') + label); if (!ok) pass = false; }

  var bad = JSON.parse(doPost({ postData: { contents: JSON.stringify({ token: 'nope', changes: [] }) } }).getContent());
  check('wrong token rejected', bad.ok === false && bad.error === 'unauthorized');

  var start = post({ device: 'test', cursor: 0, changes: [] });
  var cursor = start.cursor;

  var r1 = post({ device: 'phone', cursor: cursor, changes: [
    { table: 'Entries', key: D, fields: { day: 'Phone wrote this.', entry_type: 'short' }, base: {} }] });
  check('entry created', r1.ok && r1.applied[0] && !r1.applied[0].conflict);
  check('formula-looking text stays text', (function () {
    var r = post({ device: 'phone', cursor: cursor, changes: [
      { table: 'Entries', key: D, fields: { senses: '=1+1 and 2026-12-08' }, base: {} }] });
    var e = getObj_(openTable_('Entries'), D);
    return r.ok && e.senses === '=1+1 and 2026-12-08';
  })());

  // Laptop saw the phone's version and edits it: no conflict.
  var r2 = post({ device: 'laptop', cursor: cursor, changes: [
    { table: 'Entries', key: D, fields: { day: 'Laptop edit.' }, base: { day: 'Phone wrote this.' } }] });
  check('edit from latest version applies cleanly', r2.ok && !r2.applied[0].conflict);

  // Phone, still holding the old version, edits offline and syncs: conflict, both kept.
  var r3 = post({ device: 'phone', cursor: cursor, changes: [
    { table: 'Entries', key: D, fields: { day: 'Phone offline edit.' }, base: { day: 'Phone wrote this.' } }] });
  check('stale edit is flagged as conflict', r3.ok && r3.applied[0].conflict === true);
  var e = getObj_(openTable_('Entries'), D);
  check('server text kept in entry', e.day === 'Laptop edit.');
  check('entry flagged has_conflict', e.has_conflict === true);
  var conflicts = openTable_('Conflicts').rows.map(function (r) { return rowToObj_(openTable_('Conflicts'), r); })
    .filter(function (c) { return c.record_key === D; });
  check('device text kept in Conflicts', conflicts.length === 1 && conflicts[0].version_b === 'Phone offline edit.');
  check('pull returns the entry and the conflict',
    (r3.records.Entries || []).some(function (x) { return x.date === D; }) &&
    (r3.records.Conflicts || []).some(function (x) { return x.record_key === D; }));

  // Merge: write merged text and resolve the conflict.
  var r4 = post({ device: 'laptop', cursor: r3.cursor, changes: [
    { table: 'Entries', key: D, fields: { day: 'Laptop edit. Phone offline edit.' }, base: { day: 'Laptop edit.' } },
    { table: 'Conflicts', key: conflicts[0].id, fields: { resolved: true } }] });
  e = getObj_(openTable_('Entries'), D);
  check('merge applied and flag cleared', r4.ok && e.day === 'Laptop edit. Phone offline edit.' && e.has_conflict === false);
  check('word count computed', Number(e.word_count) === 8); // 5 in "day" + 3 in "senses"

  // Clean up.
  withLock_(function () {
    deleteWhere_(openTable_('Entries'), function (o) { return o.date === D; });
    deleteWhere_(openTable_('Conflicts'), function (o) { return o.record_key === D; });
  });
  var msg = 'Sync test: ' + (pass ? 'ALL PASS' : 'SOME FAILED') + '\n' + log.join('\n');
  notify_(msg);
  return msg;
}
