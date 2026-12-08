/**
 * Daybook — small table layer over the sheet.
 *
 * Values are always written as plain text with a leading apostrophe (Sheets'
 * "quote prefix"), which Sheets hides and strips on read. That stops the
 * sheet from turning journal text into formulas ("=...", "+...", "-...")
 * or into dates ("2026-12-08") and keeps every cell exactly as typed.
 */

var DATE_ONLY_COLUMNS = { date: 1, entry_date: 1, seal_until: 1, last_used: 1, as_of: 1 };

function ss_() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

/** Loads a whole tab into memory. */
function openTable_(name) {
  var def = TABS[name];
  var sheet = ss_().getSheetByName(name);
  if (!sheet) throw new Error('Missing tab "' + name + '". Run Daybook > Set up / repair tabs.');
  var values = sheet.getDataRange().getValues();
  var header = values.length ? values[0].map(String) : [];
  var col = {};
  header.forEach(function (h, i) { if (h) col[h] = i; });
  def.columns.forEach(function (c) {
    if (!(c in col)) throw new Error('Tab "' + name + '" is missing column "' + c + '". Run Daybook > Set up / repair tabs.');
  });
  var rows = values.slice(1);
  var index = {};
  if (def.key) {
    rows.forEach(function (r, i) {
      var k = normalizeCell_(def.key, r[col[def.key]]);
      if (k !== '') index[k] = i;
    });
  }
  return { name: name, def: def, sheet: sheet, header: header, col: col, rows: rows, index: index };
}

/** Converts what Sheets hands back into plain JSON values. */
function normalizeCell_(column, v) {
  if (v instanceof Date) {
    return DATE_ONLY_COLUMNS[column]
      ? Utilities.formatDate(v, tz_(), 'yyyy-MM-dd')
      : isoLocal_(v);
  }
  if (v === null || v === undefined) return '';
  return v;
}

function rowToObj_(t, row) {
  var o = {};
  t.def.columns.forEach(function (c) { o[c] = normalizeCell_(c, row[t.col[c]]); });
  return o;
}

function getObj_(t, key) {
  var i = t.index[key];
  return i === undefined ? null : rowToObj_(t, t.rows[i]);
}

function toCell_(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean' || typeof v === 'number') return v;
  var s = String(v);
  return s === '' ? '' : "'" + s;
}

/** Builds the in-memory (unquoted) row for obj, starting from an existing row if given. */
function objToRow_(t, obj, existing) {
  var row = existing ? existing.slice() : new Array(t.header.length).fill('');
  t.def.columns.forEach(function (c) {
    if (Object.prototype.hasOwnProperty.call(obj, c)) {
      var v = obj[c];
      row[t.col[c]] = (v === null || v === undefined) ? '' : v;
    }
  });
  for (var i = 0; i < row.length; i++) {
    if (row[i] instanceof Date) row[i] = normalizeCell_(t.header[i], row[i]);
  }
  return row;
}

/** What actually goes into the sheet: every string quote-prefixed. */
function quoteRow_(row) {
  return row.map(toCell_);
}

/** Inserts or updates one keyed record, in memory and in the sheet. */
function putObj_(t, obj) {
  var key = obj[t.def.key];
  var i = t.index[key];
  if (i === undefined) {
    var row = objToRow_(t, obj, null);
    ensureRows_(t.sheet, t.rows.length + 2);
    t.sheet.getRange(t.rows.length + 2, 1, 1, row.length).setValues([quoteRow_(row)]);
    t.rows.push(row);
    t.index[key] = t.rows.length - 1;
  } else {
    var updated = objToRow_(t, obj, t.rows[i]);
    t.sheet.getRange(i + 2, 1, 1, updated.length).setValues([quoteRow_(updated)]);
    t.rows[i] = updated;
  }
}

/** Appends many unkeyed records at once. */
function appendObjs_(t, objs) {
  if (!objs.length) return;
  var rows = objs.map(function (o) { return objToRow_(t, o, null); });
  ensureRows_(t.sheet, t.rows.length + 1 + rows.length);
  t.sheet.getRange(t.rows.length + 2, 1, rows.length, t.header.length).setValues(rows.map(quoteRow_));
  t.rows = t.rows.concat(rows);
}

/** Makes sure the sheet grid has at least `lastRow` rows. */
function ensureRows_(sheet, lastRow) {
  var max = sheet.getMaxRows();
  if (lastRow > max) sheet.insertRowsAfter(max, Math.max(lastRow - max, 500));
}

/** Deletes every row for which test(obj) is true, in as few calls as possible. */
function deleteWhere_(t, test) {
  var doomed = [];
  t.rows.forEach(function (r, i) { if (test(rowToObj_(t, r))) doomed.push(i); });
  for (var j = doomed.length - 1; j >= 0;) {
    var end = doomed[j], start = end;
    while (j > 0 && doomed[j - 1] === start - 1) { j--; start--; }
    t.sheet.deleteRows(start + 2, end - start + 1);
    j--;
  }
  var gone = {};
  doomed.forEach(function (i) { gone[i] = true; });
  t.rows = t.rows.filter(function (r, i) { return !gone[i]; });
  return doomed.length;
}

/** Next value of the global change counter. Call only while holding the script lock. */
function nextRev_() {
  var props = PropertiesService.getScriptProperties();
  var rev = Number(props.getProperty(PROP.REV) || 0) + 1;
  props.setProperty(PROP.REV, String(rev));
  return rev;
}

function currentRev_() {
  return Number(PropertiesService.getScriptProperties().getProperty(PROP.REV) || 0);
}

function isoLocal_(d) {
  return Utilities.formatDate(d, tz_(), "yyyy-MM-dd'T'HH:mm:ssXXX");
}

function nowIso_() {
  return isoLocal_(new Date());
}

function logSync_(kind, detail, rev) {
  var sheet = ss_().getSheetByName('SyncLog');
  if (!sheet) return;
  sheet.appendRow(["'" + nowIso_(), rev || '', "'" + kind, "'" + String(detail).slice(0, 2000)]);
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    return fn();
  } finally {
    SpreadsheetApp.flush();
    lock.releaseLock();
  }
}

function countWords_(s) {
  var m = String(s || '').trim().match(/\S+/g);
  return m ? m.length : 0;
}
