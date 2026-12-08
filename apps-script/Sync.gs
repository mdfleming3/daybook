/**
 * Daybook — the sync endpoint.
 *
 * The app POSTs JSON as text/plain (so browsers send it without a CORS
 * preflight, which Apps Script cannot answer):
 *
 *   { token, device, app_version, action: "sync", cursor: 123,
 *     changes: [ { table: "Entries", key: "2026-12-08",
 *                  fields: { day: "...", ... },
 *                  base:   { day: "<the value this device last saw from the server>" } } ] }
 *
 * The reply:
 *
 *   { ok: true, applied: [ {table, key, rev, conflict} ], errors: [...],
 *     records: { Entries: [...], FieldNotes: [...], Prompts: [...], Profile: [...], Conflicts: [...] },
 *     context: { "2026-12-08": [ rows ] }, cursor: 130, more: false, server_time }
 *
 * Conflict rule for free text: if the server's current value differs from the
 * `base` the device started from AND from the device's new value, both are
 * kept: the server value stays in the cell, the device's value goes to the
 * Conflicts tab, and the record is flagged has_conflict. Nothing is lost.
 */

var PULL_PAGE = 400;

var KEY_PATTERNS = {
  Entries: /^\d{4}-\d{2}-\d{2}$/,
  FieldNotes: /^[0-9a-fA-F-]{36}$/,
  Prompts: /^[A-Za-z0-9_-]{1,32}$/,
  Profile: /^[a-z0-9_]{1,64}$/,
  Conflicts: /^[0-9a-fA-F-]{36}$/
};

var CREATABLE = { Entries: true, FieldNotes: true, Profile: true };

function doGet() {
  // Health check only. Returns no journal data.
  return json_({ ok: true, app: 'daybook', schema: SCHEMA_VERSION });
}

function doPost(e) {
  var body;
  try {
    body = JSON.parse(e && e.postData && e.postData.contents || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'bad_json' });
  }
  if (!tokenOk_(body.token)) return json_({ ok: false, error: 'unauthorized' });

  try {
    var action = body.action || 'sync';
    if (action === 'ping') return json_({ ok: true, rev: currentRev_(), server_time: nowIso_() });

    var pulled = null;
    if (action === 'pull_context') {
      if (!KEY_PATTERNS.Entries.test(String(body.date || ''))) return json_({ ok: false, error: 'bad_date' });
      pulled = pullDay(String(body.date));
    }

    var out = withLock_(function () {
      var res = applyChanges_(body.changes || [], String(body.device || ''), String(body.app_version || ''));
      try { geocodePending_(10); } catch (err) { res.errors.push('geocode: ' + err.message); }
      var page = collectSince_(Number(body.cursor) || 0, PULL_PAGE);
      if ((body.changes || []).length) {
        logSync_('sync', (body.device || '?') + ': ' + res.applied.length + ' applied, ' +
          res.applied.filter(function (a) { return a.conflict; }).length + ' conflicts, ' +
          res.errors.length + ' errors', currentRev_());
      }
      return {
        ok: true, applied: res.applied, errors: res.errors,
        records: page.records, context: page.context,
        cursor: page.cursor, more: page.more, server_time: nowIso_()
      };
    });
    if (pulled) out.pulled = pulled;
    return json_(out);
  } catch (err) {
    return json_({ ok: false, error: 'server', message: String(err && err.message || err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function tokenOk_(given) {
  var real = PropertiesService.getScriptProperties().getProperty(PROP.TOKEN) || '';
  given = String(given || '');
  if (real.length < 32 || given.length !== real.length) return false;
  var diff = 0;
  for (var i = 0; i < real.length; i++) diff |= real.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

/** Applies a batch of changes. Caller holds the lock. */
function applyChanges_(changes, device, appVersion) {
  var tables = {};
  var applied = [], errors = [];
  changes.forEach(function (ch, n) {
    try {
      var name = String(ch.table || '');
      var def = TABS[name];
      if (!def || !def.synced) throw new Error('unknown table ' + name);
      var key = String(ch.key || '');
      if (!KEY_PATTERNS[name].test(key)) throw new Error('bad key ' + key);
      var t = tables[name] || (tables[name] = openTable_(name));
      var conflictsT = tables.Conflicts || (tables.Conflicts = openTable_('Conflicts'));
      applied.push(applyOne_(t, conflictsT, key, ch.fields || {}, ch.base || {}, device, appVersion));
    } catch (err) {
      errors.push({ index: n, table: ch && ch.table, key: ch && ch.key, error: err.message });
    }
  });
  return { applied: applied, errors: errors };
}

function applyOne_(t, conflictsT, key, fields, base, device, appVersion) {
  var def = t.def;
  var current = getObj_(t, key);
  var isNew = !current;
  if (isNew && !CREATABLE[t.name]) throw new Error(t.name + ' ' + key + ' does not exist');

  var rec = isNew ? {} : current;
  rec[def.key] = key;
  var conflict = false;
  var now = nowIso_();

  def.fields.forEach(function (f) {
    if (!Object.prototype.hasOwnProperty.call(fields, f)) return;
    var incoming = cleanValue_(fields[f]);
    var cur = isNew ? '' : current[f];

    if (def.text.indexOf(f) !== -1) {
      var b = Object.prototype.hasOwnProperty.call(base, f) ? cleanValue_(base[f]) : '';
      var curS = String(cur), inS = String(incoming), bS = String(b);
      if (curS === inS) return;
      if (curS !== bS && curS !== '') {
        // Someone else changed this text since this device last saw it. Keep both.
        putObj_(conflictsT, {
          id: Utilities.getUuid(), table: t.name, record_key: key, field: f,
          version_a: curS, device_a: isNew ? '' : current.device,
          version_b: inS, device_b: device, detected_at: now, resolved: false,
          rev: nextRev_()
        });
        conflict = true;
        return; // server value stays in place
      }
      rec[f] = incoming;
      return;
    }

    if (t.name === 'Prompts' && f === 'last_used') {
      if (String(incoming) > String(cur)) rec[f] = incoming; // keep the later date
      return;
    }
    rec[f] = incoming;
  });

  if (conflict) rec.has_conflict = true;
  if (t.name === 'Entries') {
    rec.word_count = def.text.reduce(function (n, f) { return n + countWords_(rec[f]); }, 0);
    if (!rec.created_at) rec.created_at = now;
    if (!rec.updated_at) rec.updated_at = now;
    if (!rec.privacy) rec.privacy = 'family';
    if (!rec.entry_type) rec.entry_type = 'full';
    if (appVersion) rec.app_version = appVersion;
    if (device) rec.device = device;
  }
  if (t.name === 'FieldNotes') {
    if (!rec.created_at) rec.created_at = now;
    if (!rec.privacy) rec.privacy = 'family';
    if (device) rec.device = device;
    if (rec.lat === '' || rec.lng === '') rec.place_name = rec.place_name || '';
  }
  if (t.name === 'Conflicts' && rec.resolved === true) clearConflictFlagIfDone_(rec);

  rec.rev = nextRev_();
  putObj_(t, rec);
  return { table: t.name, key: key, rev: rec.rev, conflict: conflict };
}

/** When the last open conflict on a record is resolved, clear the record's flag. */
function clearConflictFlagIfDone_(resolvedRec) {
  var all = openTable_('Conflicts');
  var open = all.rows.map(function (r) { return rowToObj_(all, r); }).filter(function (c) {
    return c.table === resolvedRec.table && c.record_key === resolvedRec.record_key &&
      c.id !== resolvedRec.id && c.resolved !== true && c.resolved !== 'TRUE';
  });
  if (open.length) return;
  var t = openTable_(resolvedRec.table);
  var target = getObj_(t, resolvedRec.record_key);
  if (target && (target.has_conflict === true || target.has_conflict === 'TRUE')) {
    target.has_conflict = false;
    target.rev = nextRev_();
    putObj_(t, target);
  }
}

/** Plain JSON scalars only; strips HTML tags' power by storing text as text. */
function cleanValue_(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return isFinite(v) ? v : '';
  var s = String(v).replace(/\r\n?/g, '\n');
  if (s.length > 49000) throw new Error('text longer than a sheet cell allows (49,000 characters)');
  return s;
}

/**
 * Everything that changed after `cursor`, oldest first, at most `limit` items.
 * Context arrives as whole days: when any source for a date is re-pulled,
 * the app gets that date's complete Context list and replaces its copy.
 */
function collectSince_(cursor, limit) {
  var items = [];
  Object.keys(TABS).forEach(function (name) {
    if (!TABS[name].synced) return;
    var t = openTable_(name);
    t.rows.forEach(function (r) {
      var rev = Number(r[t.col.rev]) || 0;
      if (rev > cursor) items.push({ rev: rev, table: name, obj: rowToObj_(t, r) });
    });
  });
  var log = openTable_('SyncLog');
  log.rows.forEach(function (r) {
    var o = rowToObj_(log, r);
    var rev = Number(o.rev) || 0;
    if (o.kind === 'context' && rev > cursor) items.push({ rev: rev, contextDate: String(o.detail).slice(0, 10) });
  });
  items.sort(function (a, b) { return a.rev - b.rev; });

  var more = items.length > limit;
  var page = items.slice(0, limit);
  var records = {}, dates = {};
  page.forEach(function (it) {
    if (it.contextDate) { dates[it.contextDate] = true; return; }
    (records[it.table] = records[it.table] || []).push(it.obj);
  });
  var context = {};
  var dateList = Object.keys(dates);
  if (dateList.length) {
    dateList.forEach(function (d) { context[d] = []; });
    var ctx = openTable_('Context');
    ctx.rows.forEach(function (r) {
      var o = rowToObj_(ctx, r);
      if (context[o.date]) context[o.date].push(o);
    });
  }
  var cursorOut = page.length ? page[page.length - 1].rev : Math.max(cursor, 0);
  if (!more) cursorOut = Math.max(cursorOut, currentRev_());
  return { records: records, context: context, cursor: cursorOut, more: more };
}
