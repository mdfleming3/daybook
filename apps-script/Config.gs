/**
 * Daybook — configuration and schema.
 *
 * Every tab is described here once. Code finds columns by header name, so
 * columns can be reordered in the sheet without breaking anything, and
 * setupDaybook() adds any column that is missing.
 */

var SCHEMA_VERSION = 4;

/** Settings kept in Script Properties (File > Project properties > Script properties). */
var PROP = {
  TOKEN: 'DAYBOOK_TOKEN',          // shared secret the app sends with every request
  REV: 'DAYBOOK_REV'               // global change counter used for sync
};

var DEFAULTS = {
};

/**
 * Tabs. `key` is the unique column. `synced` tabs travel to and from the app.
 * `fields` lists the columns the app may write; everything else is server-managed.
 * `text` lists the free-text fields that get conflict protection.
 */
var TABS = {
  FieldNotes: {
    key: 'id',
    synced: true,
    columns: ['id', 'timestamp', 'entry_date', 'text', 'privacy',
      'created_at', 'updated_at', 'device', 'deleted', 'rev', 'has_conflict'],
    fields: ['timestamp', 'entry_date', 'text', 'privacy',
      'created_at', 'updated_at', 'device', 'deleted', 'has_conflict'],
    text: ['text']
  },
  Profile: {
    key: 'field',
    synced: true,
    columns: ['field', 'value', 'as_of', 'rev'],
    fields: ['value', 'as_of'],
    text: ['value']
  },
  Conflicts: {
    key: 'id',
    synced: true,
    columns: ['id', 'table', 'record_key', 'field', 'version_a', 'device_a',
      'version_b', 'device_b', 'detected_at', 'resolved', 'rev'],
    fields: ['resolved'],
    text: []
  },
  SyncLog: {
    key: null,
    synced: false,
    columns: ['at', 'rev', 'kind', 'detail']
  },
  Meta: {
    key: null,
    synced: false,
    columns: ['tab', 'column', 'meaning']
  }
};

/** Plain-language data dictionary, written to the Meta tab for future readers. */
var DICTIONARY = [
  ['*', 'schema_version', String(SCHEMA_VERSION)],
  ['*', 'about', 'Daybook is a collection of field notes kept for future readers: short observations of ordinary daily life that public records miss. All times are ISO 8601 with a time-zone offset. A "day" starts at 04:00 local time, so a note written at 01:00 belongs to the previous day.'],
  ['FieldNotes', 'id', 'Unique id (UUID) of a quick note taken during the day.'],
  ['FieldNotes', 'timestamp', 'When the note was taken.'],
  ['FieldNotes', 'entry_date', 'The day (YYYY-MM-DD) whose entry this note belongs to.'],
  ['FieldNotes', 'text', 'The note as typed or dictated.'],
  ['FieldNotes', 'deleted', 'TRUE if the author deleted the note. Kept so other devices learn of the deletion.'],
  ['Profile', 'field', 'A fact about the author, for future readers.'],
  ['Profile', 'value', 'The fact.'],
  ['Profile', 'as_of', 'When the fact was last checked.'],
  ['Conflicts', '*', 'When the same text was changed on two devices before syncing, both versions are kept here until the author merges them. Nothing is discarded.'],
  ['SyncLog', '*', 'Technical log of sync and automation runs.']
];

var PROFILE_FIELDS = ['full_name', 'born', 'birthplace', 'lives_in', 'household',
  'family', 'occupation', 'education', 'languages', 'religion_or_worldview',
  'health', 'how_this_journal_is_kept'];

/** Reads a Script Property, falling back to a default. */
function getSetting_(name, fallback) {
  var v = PropertiesService.getScriptProperties().getProperty(name);
  return (v === null || v === '') ? fallback : v;
}

function tz_() {
  return Session.getScriptTimeZone() || 'America/Chicago';
}
