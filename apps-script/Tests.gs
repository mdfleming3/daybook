/**
 * Daybook — self-tests, run from the Daybook menu. They use a throwaway note
 * and remove it afterwards.
 */

function testSyncAndConflict() {
  var token = PropertiesService.getScriptProperties().getProperty(PROP.TOKEN);
  var ID = '00000000-0000-4000-8000-000000000000';
  function post(body) {
    body.token = token;
    return JSON.parse(doPost({ postData: { contents: JSON.stringify(body) } }).getContent());
  }
  var log = [], pass = true;
  function check(label, ok) { log.push((ok ? 'PASS ' : 'FAIL ') + label); if (!ok) pass = false; }
  function note() { return getObj_(openTable_('FieldNotes'), ID); }

  var bad = JSON.parse(doPost({ postData: { contents: JSON.stringify({ token: 'nope', changes: [] }) } }).getContent());
  check('wrong token rejected', bad.ok === false && bad.error === 'unauthorized');

  var cursor = post({ device: 'test', cursor: 0, changes: [] }).cursor;

  var r1 = post({ device: 'phone', cursor: cursor, changes: [
    { table: 'FieldNotes', key: ID, fields: { text: 'Phone wrote this.', entry_date: '1900-01-01' }, base: {} }] });
  check('note created', r1.ok && r1.applied[0] && !r1.applied[0].conflict);
  check('privacy defaults to public', note().privacy === 'public');

  var r2 = post({ device: 'laptop', cursor: cursor, changes: [
    { table: 'FieldNotes', key: ID, fields: { text: 'Laptop edit.' }, base: { text: 'Phone wrote this.' } }] });
  check('edit from latest version applies cleanly', r2.ok && !r2.applied[0].conflict);

  var r3 = post({ device: 'phone', cursor: cursor, changes: [
    { table: 'FieldNotes', key: ID, fields: { text: '=1+1 offline edit' }, base: { text: 'Phone wrote this.' } }] });
  check('stale edit is flagged as conflict', r3.ok && r3.applied[0].conflict === true);
  check('server text kept, note flagged', note().text === 'Laptop edit.' && note().has_conflict === true);
  var conflicts = openTable_('Conflicts').rows.map(function (r) { return rowToObj_(openTable_('Conflicts'), r); })
    .filter(function (c) { return c.record_key === ID; });
  check('device text kept in Conflicts, formula stays text',
    conflicts.length === 1 && conflicts[0].version_b === '=1+1 offline edit');

  var r4 = post({ device: 'laptop', cursor: r3.cursor, changes: [
    { table: 'FieldNotes', key: ID, fields: { text: 'Merged.' }, base: { text: 'Laptop edit.' } },
    { table: 'Conflicts', key: conflicts[0].id, fields: { resolved: true } }] });
  check('merge applied and flag cleared', r4.ok && note().text === 'Merged.' && note().has_conflict === false);

  withLock_(function () {
    deleteWhere_(openTable_('FieldNotes'), function (o) { return o.id === ID; });
    deleteWhere_(openTable_('Conflicts'), function (o) { return o.record_key === ID; });
  });
  var msg = 'Sync test: ' + (pass ? 'ALL PASS' : 'SOME FAILED') + '\n' + log.join('\n');
  notify_(msg);
  return msg;
}
