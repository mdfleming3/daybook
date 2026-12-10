/**
 * Daybook — one-time setup, the Daybook menu, and triggers.
 */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Daybook')
    .addItem('Set up / repair tabs', 'setupDaybook')
    .addSeparator()
    .addItem('Test: sync and conflict handling', 'testSyncAndConflict')
    .addSeparator()
    .addItem('Show app connection (URL + token)', 'showConnectionInfo')
    .addItem('Rotate token (lost device)', 'rotateToken')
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

  removeTriggers_();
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

/** The nightly context pull is retired; removes its trigger if present. */
function removeTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (tr) {
    if (tr.getHandlerFunction() === 'nightlyPull') ScriptApp.deleteTrigger(tr);
  });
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
 * One-time cleanup (schema 4): deletes the Entries and Context tabs, their
 * conflicts and the nightly pull trigger. Safe to run again.
 */
function removeRetiredData() {
  var ss = ss_(), log = [];
  withLock_(function () {
    ['Entries', 'Context', 'Prompts'].forEach(function (name) {
      var sh = ss.getSheetByName(name);
      if (sh) { ss.deleteSheet(sh); log.push(name + ' tab'); }
    });
    var n = deleteWhere_(openTable_('Conflicts'), function (o) { return o.table === 'Entries'; });
    if (n) log.push(n + ' entry conflicts');
    var s = deleteWhere_(openTable_('SyncLog'), function (o) { return o.kind === 'context' || o.kind === 'pull_error'; });
    if (s) log.push(s + ' context log rows');
  });
  setupDaybook(); // removes the trigger and rewrites the Meta dictionary
  logSync_('cleanup', log.join(', ') || 'nothing to remove');
  notify_('Removed: ' + (log.join(', ') || 'nothing (already clean)'));
}
