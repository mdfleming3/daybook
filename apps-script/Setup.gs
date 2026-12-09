/**
 * Daybook — one-time setup, the Daybook menu, and triggers.
 */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Daybook')
    .addItem('Set up / repair tabs', 'setupDaybook')
    .addSeparator()
    .addItem('Pull context for today', 'menuPullToday')
    .addItem('Pull context for a date…', 'menuPullDate')
    .addItem('Test: pull a date twice (no duplicates)', 'menuTestIdempotency')
    .addItem('Test: sync and conflict handling', 'testSyncAndConflict')
    .addSeparator()
    .addItem('Show app connection (URL + token)', 'showConnectionInfo')
    .addItem('Rotate token (lost device)', 'rotateToken')
    .addItem('Reinstall nightly trigger', 'installTriggers')
    .addItem('Remove retired data (one time)', 'removeRetiredData')
    .addToUi();
}

/** Safe to run any number of times. */
function setupDaybook() {
  var ss = ss_();
  ss.setSpreadsheetTimeZone(tz_());

  Object.keys(TABS).forEach(function (name) { ensureSheet_(ss, name, TABS[name].columns); });

  // Meta: rewrite the data dictionary each time so it always matches the code.
  var meta = ss.getSheetByName('Meta');
  meta.getRange(2, 1, Math.max(meta.getMaxRows() - 1, 1), 3).clearContent();
  ensureRows_(meta, DICTIONARY.length + 1);
  meta.getRange(2, 1, DICTIONARY.length, 3).setValues(DICTIONARY.map(quoteRow_));
  meta.setColumnWidth(3, 700);

  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty(PROP.TOKEN)) props.setProperty(PROP.TOKEN, newToken_());
  if (!props.getProperty(PROP.REV)) props.setProperty(PROP.REV, '0');

  withLock_(function () {
    var profile = openTable_('Profile');
    PROFILE_FIELDS.forEach(function (f) {
      if (!getObj_(profile, f)) putObj_(profile, { field: f, value: '', as_of: '', rev: nextRev_() });
    });
  });

  var blank = ss.getSheetByName('Sheet1');
  if (blank && blank.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(blank);

  installTriggers();
  logSync_('setup', 'schema ' + SCHEMA_VERSION);
  notify_('Daybook is set up.\n\nNext: Deploy > New deployment > Web app ' +
    '(Execute as: Me, Who has access: Anyone). Then use Daybook > Show app connection.');
}

function ensureSheet_(ss, name, columns) {
  var sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  var lastCol = sheet.getLastColumn();
  var header = lastCol ? sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(String) : [];
  var missing = columns.filter(function (c) { return header.indexOf(c) === -1; });
  if (missing.length) {
    var startCol = header.filter(String).length ? lastCol + 1 : 1;
    if (startCol + missing.length - 1 > sheet.getMaxColumns()) {
      sheet.insertColumnsAfter(sheet.getMaxColumns(), startCol + missing.length - 1 - sheet.getMaxColumns());
    }
    sheet.getRange(1, startCol, 1, missing.length).setValues([missing]);
  }
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, sheet.getLastColumn()).setFontWeight('bold');
  return sheet;
}

function newToken_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
}

function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (tr) {
    if (tr.getHandlerFunction() === 'nightlyPull') ScriptApp.deleteTrigger(tr);
  });
  ScriptApp.newTrigger('nightlyPull').timeBased()
    .atHour(Number(getSetting_(PROP.PULL_HOUR, DEFAULTS.PULL_HOUR)))
    .nearMinute(Number(getSetting_(PROP.PULL_MINUTE, DEFAULTS.PULL_MINUTE)))
    .everyDays(1).inTimezone(tz_()).create();
}

function showConnectionInfo() {
  // getUrl() can return a link that 404s, so prefer the URL saved in Script Properties.
  var url = PropertiesService.getScriptProperties().getProperty('WEB_APP_URL') ||
    ScriptApp.getService().getUrl() || '(not deployed yet: Deploy > New deployment > Web app)';
  var token = PropertiesService.getScriptProperties().getProperty(PROP.TOKEN) || '(run Set up first)';
  var html = HtmlService.createHtmlOutput(
    '<div style="font:14px system-ui;line-height:1.5">' +
    '<p>Enter these in the Daybook app under <b>Settings</b> on each device. Keep the token private: ' +
    'anyone with both can read and write your journal.</p>' +
    '<p><b>Sync URL</b><br><textarea readonly rows="3" style="width:100%">' + esc_(url) + '</textarea></p>' +
    '<p><b>Token</b><br><textarea readonly rows="2" style="width:100%">' + esc_(token) + '</textarea></p>' +
    '</div>').setWidth(520).setHeight(330);
  SpreadsheetApp.getUi().showModalDialog(html, 'Daybook connection');
}

function rotateToken() {
  var ui = SpreadsheetApp.getUi();
  var ok = ui.alert('Rotate token?', 'Every device stops syncing until you enter the new token in its Settings. ' +
    'Do this if a phone or computer with Daybook on it is lost.', ui.ButtonSet.YES_NO);
  if (ok !== ui.Button.YES) return;
  PropertiesService.getScriptProperties().setProperty(PROP.TOKEN, newToken_());
  logSync_('token', 'rotated');
  showConnectionInfo();
}

function menuPullToday() {
  var h = Number(getSetting_(PROP.DAY_START_HOUR, DEFAULTS.DAY_START_HOUR));
  var date = Utilities.formatDate(new Date(Date.now() - h * 3600000), tz_(), 'yyyy-MM-dd');
  notify_(formatPull_(pullDay(date)));
}

function menuPullDate() {
  var date = askDate_('Pull context for which date?');
  if (date) notify_(formatPull_(pullDay(date)));
}

function askDate_(title) {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt(title, 'YYYY-MM-DD', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return null;
  var d = r.getResponseText().trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) { ui.alert('Please use the form YYYY-MM-DD.'); return null; }
  return d;
}

function formatPull_(res) {
  var lines = ['Context for ' + res.date + ':'];
  Object.keys(res.written).forEach(function (k) { lines.push('  ' + k + ': ' + res.written[k] + ' rows'); });
  Object.keys(res.errors).forEach(function (k) { lines.push('  ' + k + ' FAILED: ' + res.errors[k]); });
  return lines.join('\n');
}

function esc_(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

/** Shows a message box when run from the sheet; logs it when run from the script editor. */
function notify_(msg) {
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (err) { /* no UI in editor runs */ }
}

/**
 * One-time cleanup (schemas 2 and 3): deletes the retired columns, the Prompts tab
 * and location context rows. Safe to run again; it skips what is already gone.
 */
function removeRetiredData() {
  var ss = ss_();
  var retired = {
    Entries: ['material', 'prompt_id', 'prompt_text', 'prompt_answer', 'seal_until', 'mentions_living_others',
      'senses', 'people', 'entry_type'],
    FieldNotes: ['lat', 'lng', 'accuracy_m', 'place_name', 'seal_until', 'mentions_living_others']
  };
  var log = [];
  withLock_(function () {
    Object.keys(retired).forEach(function (name) {
      var sh = ss.getSheetByName(name);
      if (!sh || !sh.getLastColumn()) return;
      var header = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
      for (var c = header.length - 1; c >= 0; c--) {
        if (retired[name].indexOf(header[c]) !== -1) { sh.deleteColumn(c + 1); log.push(name + '.' + header[c]); }
      }
    });
    var prompts = ss.getSheetByName('Prompts');
    if (prompts) { ss.deleteSheet(prompts); log.push('Prompts tab'); }
    var ctx = openTable_('Context');
    var n = deleteWhere_(ctx, function (o) { return o.source === 'location'; });
    if (n) log.push(n + ' location rows');
    ['Entries', 'FieldNotes'].forEach(function (name) {
      var t = openTable_(name), col = t.col.privacy;
      if (col === undefined) return;
      t.rows.forEach(function (r, i) {
        if (String(r[col]) === 'sealed') { t.sheet.getRange(i + 2, col + 1).setValue("'family"); log.push(name + ' row ' + (i + 2) + ' unsealed'); }
      });
    });
  });
  setupDaybook(); // rewrites the Meta dictionary for schema 2
  logSync_('cleanup', log.join(', ') || 'nothing to remove');
  notify_('Removed: ' + (log.join(', ') || 'nothing (already clean)'));
}
