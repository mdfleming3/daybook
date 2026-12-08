/**
 * Daybook — configuration and schema.
 *
 * Every tab is described here once. Code finds columns by header name, so
 * columns can be reordered in the sheet without breaking anything, and
 * setupDaybook() adds any column that is missing.
 */

var SCHEMA_VERSION = 1;

/** Settings kept in Script Properties (File > Project properties > Script properties). */
var PROP = {
  TOKEN: 'DAYBOOK_TOKEN',          // shared secret the app sends with every request
  REV: 'DAYBOOK_REV',              // global change counter used for sync
  DAY_START_HOUR: 'DAY_START_HOUR',// a "day" runs from this hour to the same hour next day (default 4)
  PULL_HOUR: 'PULL_HOUR',          // nightly pull hour (default 23)
  PULL_MINUTE: 'PULL_MINUTE',      // nightly pull minute (default 30)
  CALENDAR_IDS: 'CALENDAR_IDS',    // comma-separated; default "primary"
  GRANOLA_API_KEY: 'GRANOLA_API_KEY', // optional; Granola Business/Enterprise only
  ARCHIVE_FOLDER: 'ARCHIVE_FOLDER_NAME' // default "Daybook Archive" in My Drive
};

var DEFAULTS = {
  DAY_START_HOUR: 4,
  PULL_HOUR: 23,
  PULL_MINUTE: 30,
  CALENDAR_IDS: 'primary',
  ARCHIVE_FOLDER: 'Daybook Archive'
};

/**
 * Tabs. `key` is the unique column. `synced` tabs travel to and from the app.
 * `fields` lists the columns the app may write; everything else is server-managed.
 * `text` lists the free-text fields that get conflict protection.
 */
var TABS = {
  Entries: {
    key: 'date',
    synced: true,
    columns: ['date', 'day', 'material', 'senses', 'people', 'inner',
      'prompt_id', 'prompt_text', 'prompt_answer',
      'entry_type', 'privacy', 'seal_until', 'mentions_living_others',
      'word_count', 'tz', 'created_at', 'updated_at', 'device', 'app_version',
      'rev', 'has_conflict'],
    fields: ['day', 'material', 'senses', 'people', 'inner',
      'prompt_id', 'prompt_text', 'prompt_answer',
      'entry_type', 'privacy', 'seal_until', 'mentions_living_others',
      'tz', 'created_at', 'updated_at', 'device', 'app_version', 'has_conflict'],
    text: ['day', 'material', 'senses', 'people', 'inner', 'prompt_answer']
  },
  FieldNotes: {
    key: 'id',
    synced: true,
    columns: ['id', 'timestamp', 'entry_date', 'text', 'lat', 'lng', 'accuracy_m',
      'place_name', 'privacy', 'seal_until', 'mentions_living_others',
      'created_at', 'updated_at', 'device', 'deleted', 'rev', 'has_conflict'],
    fields: ['timestamp', 'entry_date', 'text', 'lat', 'lng', 'accuracy_m',
      'privacy', 'seal_until', 'mentions_living_others',
      'created_at', 'updated_at', 'device', 'deleted', 'has_conflict'],
    text: ['text']
  },
  Context: {
    key: null,
    synced: false, // sent to the app per date, see Sync.gs
    columns: ['date', 'source', 'time', 'title', 'detail', 'pulled_at', 'source_key']
  },
  Prompts: {
    key: 'id',
    synced: true,
    columns: ['id', 'theme', 'text', 'last_used', 'active', 'rev'],
    fields: ['last_used', 'active'],
    text: []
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
  ['*', 'about', 'Daybook is a daily journal kept for future readers, after the Mass Observation method (Britain, 1937): it records the ordinary texture of daily life that public records miss. All times are ISO 8601 with a time-zone offset. A "day" starts at 04:00 local time, so a note written at 01:00 belongs to the previous day.'],
  ['Entries', 'date', 'The day this entry is about (YYYY-MM-DD). One row per day.'],
  ['Entries', 'day', 'Section B, "The day": 3–6 sentences on what happened, in order. The only required section.'],
  ['Entries', 'material', 'Section C, "Material life": food, purchases with actual prices, clothing, objects used, how the author got around.'],
  ['Entries', 'senses', 'Section D, "Senses and surroundings": one concrete sensory detail.'],
  ['Entries', 'people', 'Section E, "People and talk": who the author was with, words said exactly, slang, jokes, what people were worried about or excited by.'],
  ['Entries', 'inner', 'Section F, "Inner life": feelings, thoughts, decisions and why; one opinion or belief held that day.'],
  ['Entries', 'prompt_id', 'Section G: id of the rotating question asked that day (see Prompts).'],
  ['Entries', 'prompt_text', 'Section G: the question exactly as it was asked.'],
  ['Entries', 'prompt_answer', 'Section G: the author\'s answer.'],
  ['Entries', 'entry_type', '"full" or "short" (a minimum entry written on a busy day).'],
  ['Entries', 'privacy', '"public" (may be shown to historians), "family", or "sealed" (not to be read before seal_until).'],
  ['Entries', 'seal_until', 'For sealed entries, the date (YYYY-MM-DD) after which it may be read.'],
  ['Entries', 'mentions_living_others', 'TRUE if the text names or describes other living people; a public release should redact or pseudonymize them.'],
  ['Entries', 'word_count', 'Number of words written in sections B–G, computed by the server.'],
  ['Entries', 'tz', 'IANA time zone the author was in, e.g. America/Chicago.'],
  ['Entries', 'created_at', 'When the entry was first written.'],
  ['Entries', 'updated_at', 'When the entry was last changed.'],
  ['Entries', 'device', 'Which device last saved it (e.g. "iPhone", "laptop").'],
  ['Entries', 'app_version', 'Version of the Daybook app that saved it.'],
  ['Entries', 'rev', 'Internal sync counter. Higher means changed more recently.'],
  ['Entries', 'has_conflict', 'TRUE while two different versions of some text are waiting to be merged (see Conflicts).'],
  ['FieldNotes', 'id', 'Unique id (UUID) of a quick note taken during the day.'],
  ['FieldNotes', 'timestamp', 'When the note was taken.'],
  ['FieldNotes', 'entry_date', 'The day (YYYY-MM-DD) whose entry this note belongs to.'],
  ['FieldNotes', 'text', 'The note as typed or dictated.'],
  ['FieldNotes', 'lat', 'Latitude from the phone\'s GPS, if the author pinned the location.'],
  ['FieldNotes', 'lng', 'Longitude from the phone\'s GPS.'],
  ['FieldNotes', 'accuracy_m', 'GPS accuracy radius in metres.'],
  ['FieldNotes', 'place_name', 'Street address looked up from lat/lng after syncing (Google Maps).'],
  ['FieldNotes', 'deleted', 'TRUE if the author deleted the note. Kept so other devices learn of the deletion.'],
  ['Context', 'date', 'The day this item belongs to.'],
  ['Context', 'source', 'Where it was pulled from automatically: tasks, calendar, gmail, granola or location.'],
  ['Context', 'time', 'Time of the item (ISO 8601), or "all day".'],
  ['Context', 'title', 'Task title, event title, email subject, meeting title or place name.'],
  ['Context', 'detail', 'Task list name, event location and attendees, email recipients, etc. Email bodies are never read.'],
  ['Context', 'pulled_at', 'When the automation fetched it.'],
  ['Context', 'source_key', 'The item\'s id in the source system; used to avoid duplicates.'],
  ['Prompts', 'id', 'Prompt id.'],
  ['Prompts', 'theme', 'Theme of the question.'],
  ['Prompts', 'text', 'The question.'],
  ['Prompts', 'last_used', 'Date the question was last asked. A question is not repeated within 120 days.'],
  ['Prompts', 'active', 'FALSE to retire a question.'],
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
