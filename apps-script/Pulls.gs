/**
 * Daybook — automatic context (section A).
 *
 * pullDay(date) fetches one day from every source, then, for each source that
 * succeeded, deletes that day's old rows for the source and writes the new
 * ones. Re-running a day therefore never creates duplicates, and a source
 * that fails leaves its previous rows untouched.
 *
 * A "day" runs from DAY_START_HOUR (default 04:00) to the same hour next day.
 */

function nightlyPull() {
  var h = Number(getSetting_(PROP.DAY_START_HOUR, DEFAULTS.DAY_START_HOUR));
  var now = Date.now();
  var today = Utilities.formatDate(new Date(now - h * 3600000), tz_(), 'yyyy-MM-dd');
  var yesterday = Utilities.formatDate(new Date(now - h * 3600000 - 86400000), tz_(), 'yyyy-MM-dd');
  pullDay(yesterday); // catches anything that happened after last night's run
  pullDay(today);
}

function pullDay(date) {
  var win = dayWindow_(date);
  var fetched = {}, errors = {};

  function attempt(name, fn) {
    try { fetched[name] = fn(); } catch (err) { errors[name] = String(err && err.message || err); }
  }
  attempt('tasks', function () { return fetchTasks_(win); });
  attempt('calendar', function () { return fetchCalendar_(win, date); });
  attempt('gmail', function () { return fetchGmail_(win); });
  if (getSetting_(PROP.GRANOLA_API_KEY, '')) attempt('granola', function () { return fetchGranola_(win); });

  var summary = withLock_(function () {
    var out = {};
    try { geocodePending_(50); } catch (err) { errors.geocode = err.message; }
    var pins = [];
    try { pins = pinItems_(date); } catch (err) { errors.pins = err.message; }

    var ctx = openTable_('Context');
    ['tasks', 'gmail', 'granola'].forEach(function (s) {
      if (fetched[s]) out[s] = replaceContext_(ctx, date, s, fetched[s]);
    });
    if (fetched.calendar) {
      out.calendar = replaceContext_(ctx, date, 'calendar', fetched.calendar.events);
      out.location = replaceContext_(ctx, date, 'location', fetched.calendar.places.concat(pins));
    } else if (!errors.pins) {
      // Calendar failed: keep its old locations, but still record pins.
      var old = ctx.rows.map(function (r) { return rowToObj_(ctx, r); }).filter(function (o) {
        return o.date === date && o.source === 'location' && String(o.source_key).indexOf('cal:') === 0;
      });
      out.location = replaceContext_(ctx, date, 'location', old.concat(pins));
    }
    return out;
  });

  Object.keys(errors).forEach(function (k) { logSync_('pull_error', date + ' ' + k + ': ' + errors[k]); });
  return { date: date, written: summary, errors: errors };
}

/** Replaces one source's rows for one date. Caller holds the lock. */
function replaceContext_(ctx, date, source, items) {
  var seen = {}, rows = [];
  var pulledAt = nowIso_();
  items.forEach(function (it) {
    if (seen[it.source_key]) return;
    seen[it.source_key] = true;
    rows.push({ date: date, source: source, time: it.time || '', title: it.title || '',
      detail: it.detail || '', pulled_at: pulledAt, source_key: it.source_key });
  });
  rows.sort(function (a, b) { return String(a.time).localeCompare(String(b.time)); });
  var removed = deleteWhere_(ctx, function (o) { return o.date === date && o.source === source; });
  appendObjs_(ctx, rows);
  if (removed || rows.length) logSync_('context', date + ' ' + source + ' ' + rows.length, nextRev_());
  return rows.length;
}

function dayWindow_(date) {
  var h = Number(getSetting_(PROP.DAY_START_HOUR, DEFAULTS.DAY_START_HOUR));
  var hh = (h < 10 ? '0' : '') + h + ':00:00';
  var start = Utilities.parseDate(date + ' ' + hh, tz_(), 'yyyy-MM-dd HH:mm:ss');
  var noon = Utilities.parseDate(date + ' 12:00:00', tz_(), 'yyyy-MM-dd HH:mm:ss');
  var next = Utilities.formatDate(new Date(noon.getTime() + 86400000), tz_(), 'yyyy-MM-dd');
  var end = Utilities.parseDate(next + ' ' + hh, tz_(), 'yyyy-MM-dd HH:mm:ss');
  return { start: start, end: end };
}

// ---------------------------------------------------------------- Tasks

function fetchTasks_(win) {
  var items = [];
  var lists = Tasks.Tasklists.list({ maxResults: 100 }).items || [];
  lists.forEach(function (list) {
    var pageToken;
    do {
      var res = Tasks.Tasks.list(list.id, {
        showCompleted: true, showHidden: true, showDeleted: false,
        completedMin: win.start.toISOString(), completedMax: win.end.toISOString(),
        maxResults: 100, pageToken: pageToken
      });
      (res.items || []).forEach(function (task) {
        if (task.status !== 'completed' || !task.completed) return;
        items.push({
          time: isoLocal_(new Date(task.completed)),
          title: task.title || '(untitled task)',
          detail: 'list: ' + list.title,
          source_key: task.id
        });
      });
      pageToken = res.nextPageToken;
    } while (pageToken);
  });
  return items;
}

// ---------------------------------------------------------------- Calendar

function fetchCalendar_(win, date) {
  var ids = String(getSetting_(PROP.CALENDAR_IDS, DEFAULTS.CALENDAR_IDS)).split(',')
    .map(function (s) { return s.trim(); }).filter(String);
  var events = [], places = [];
  ids.forEach(function (calId) {
    var pageToken;
    do {
      var res = Calendar.Events.list(calId, {
        timeMin: win.start.toISOString(), timeMax: win.end.toISOString(),
        singleEvents: true, orderBy: 'startTime', maxResults: 250, pageToken: pageToken
      });
      (res.items || []).forEach(function (ev) {
        if (ev.status === 'cancelled') return;
        var me = (ev.attendees || []).filter(function (a) { return a.self; })[0];
        if (me && me.responseStatus === 'declined') return;

        var allDay = !!(ev.start && ev.start.date);
        var time, detail = [];
        if (allDay) {
          if (!(ev.start.date <= date && date < ev.end.date)) return;
          time = 'all day';
        } else {
          var start = new Date(ev.start.dateTime);
          if (start < win.start || start >= win.end) return;
          time = isoLocal_(start);
          detail.push('until ' + Utilities.formatDate(new Date(ev.end.dateTime), tz_(), 'HH:mm'));
        }
        if (ev.location) detail.push('at ' + ev.location);
        var names = (ev.attendees || []).filter(function (a) { return !a.self && !a.resource; })
          .map(function (a) { return a.displayName || String(a.email || '').split('@')[0]; })
          .filter(String);
        if (names.length) detail.push('with ' + names.join(', '));
        if (calId !== 'primary') detail.push('calendar: ' + calId);

        var key = calId + ':' + ev.id;
        events.push({ time: time, title: ev.summary || '(no title)', detail: detail.join('; '), source_key: key });
        if (ev.location) {
          places.push({ time: time, title: ev.location, detail: 'calendar event: ' + (ev.summary || ''),
            source_key: 'cal:' + key });
        }
      });
      pageToken = res.nextPageToken;
    } while (pageToken);
  });
  return { events: events, places: places };
}

// ---------------------------------------------------------------- Gmail (metadata only)

/**
 * Uses the gmail.metadata permission, under which Google returns headers only:
 * the script cannot read message bodies even by mistake. That permission does
 * not allow Gmail search, so this walks the Sent label newest-first and stops
 * once it is safely past the day. Back-filling a day long ago walks further
 * (capped at MAX_SCAN messages).
 */
var GMAIL_MAX_SCAN = 3000;

function fetchGmail_(win) {
  var startMs = win.start.getTime(), endMs = win.end.getTime();
  var threads = {}, scanned = 0, older = 0, pageToken;
  outer:
  do {
    var res = Gmail.Users.Messages.list('me', { labelIds: ['SENT'], maxResults: 100, pageToken: pageToken });
    var msgs = res.messages || [];
    for (var i = 0; i < msgs.length; i++) {
      if (++scanned > GMAIL_MAX_SCAN) break outer;
      var m = Gmail.Users.Messages.get('me', msgs[i].id, { format: 'metadata', metadataHeaders: ['Subject', 'To', 'Cc'] });
      var t = Number(m.internalDate);
      if (t < startMs) { if (++older >= 10) break outer; continue; }
      if (t >= endMs) continue;
      var h = {};
      ((m.payload && m.payload.headers) || []).forEach(function (x) { h[x.name.toLowerCase()] = x.value; });
      var th = threads[m.threadId] || (threads[m.threadId] = { first: t, subject: h.subject || '', people: {} });
      th.first = Math.min(th.first, t);
      if (!th.subject && h.subject) th.subject = h.subject;
      parseNames_((h.to || '') + ',' + (h.cc || '')).forEach(function (n) { th.people[n] = true; });
    }
    pageToken = res.nextPageToken;
  } while (pageToken);

  return Object.keys(threads).map(function (id) {
    var th = threads[id];
    return {
      time: isoLocal_(new Date(th.first)),
      title: th.subject || '(no subject)',
      detail: 'to: ' + Object.keys(th.people).join(', '),
      source_key: id
    };
  });
}

/** "Ann Lee" <ann@x.com>, bob@y.com  ->  ["Ann Lee", "bob"] */
function parseNames_(header) {
  var parts = [], cur = '', quoted = false;
  for (var i = 0; i < header.length; i++) {
    var c = header.charAt(i);
    if (c === '"') quoted = !quoted;
    if (c === ',' && !quoted) { parts.push(cur); cur = ''; } else cur += c;
  }
  parts.push(cur);
  return parts.map(function (p) {
    p = p.trim();
    if (!p) return '';
    var m = p.match(/^(.*?)\s*<([^>]+)>$/);
    var name = m ? m[1].replace(/^"|"$/g, '').trim() : '';
    var email = m ? m[2] : p;
    return name || email.split('@')[0];
  }).filter(String);
}

// ---------------------------------------------------------------- Granola (optional)

/**
 * Granola's public API needs a Business or Enterprise plan and an API key
 * (Script property GRANOLA_API_KEY). Its note list gives titles and creation
 * times only: no attendees and no summary text, so that is all Daybook records.
 */
function fetchGranola_(win) {
  var key = getSetting_(PROP.GRANOLA_API_KEY, '');
  var items = [], cursor = null, guard = 0;
  do {
    var url = 'https://public-api.granola.ai/v1/notes?page_size=30' +
      '&created_after=' + encodeURIComponent(win.start.toISOString()) +
      '&created_before=' + encodeURIComponent(win.end.toISOString()) +
      (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
    var resp = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true });
    if (resp.getResponseCode() !== 200) throw new Error('Granola HTTP ' + resp.getResponseCode());
    var data = JSON.parse(resp.getContentText());
    (data.notes || []).forEach(function (n) {
      if (n.deleted_at) return;
      items.push({ time: isoLocal_(new Date(n.created_at)), title: n.title || '(untitled meeting)',
        detail: 'Granola meeting note', source_key: n.id });
    });
    cursor = data.hasMore ? data.cursor : null;
  } while (cursor && ++guard < 20);
  return items;
}

// ---------------------------------------------------------------- Field-note pins

/** Looks up place names for pinned notes that do not have one yet. Caller holds the lock. */
function geocodePending_(limit) {
  var t = openTable_('FieldNotes');
  var done = 0;
  for (var i = 0; i < t.rows.length && done < limit; i++) {
    var o = rowToObj_(t, t.rows[i]);
    if (o.lat === '' || o.lng === '' || o.place_name !== '' || o.deleted === true) continue;
    var res = Maps.newGeocoder().reverseGeocode(Number(o.lat), Number(o.lng));
    done++;
    var name = (res && res.status === 'OK' && res.results.length) ? res.results[0].formatted_address
      : (res && res.status === 'ZERO_RESULTS' ? '(no address found)' : '');
    if (!name) continue;
    o.place_name = name;
    o.rev = nextRev_();
    putObj_(t, o);
  }
  return done;
}

function pinItems_(date) {
  var t = openTable_('FieldNotes');
  return t.rows.map(function (r) { return rowToObj_(t, r); }).filter(function (o) {
    return o.entry_date === date && o.lat !== '' && o.deleted !== true;
  }).map(function (o) {
    return {
      time: o.timestamp,
      title: o.place_name || (o.lat + ', ' + o.lng),
      detail: 'field-note pin (' + o.lat + ', ' + o.lng + ')',
      source_key: 'note:' + o.id
    };
  });
}
