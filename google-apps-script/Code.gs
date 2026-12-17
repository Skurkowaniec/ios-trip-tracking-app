/**
 * Trip Log: daily email report (Google Apps Script)
 *
 * The Trip Log app sends each finished trip here. Trips are kept in a
 * Google Sheet in your Drive. Every night just after midnight, the trips
 * from the previous day (and any that arrived late) are emailed as a CSV
 * to the address registered in the app. Days with no trips send nothing.
 *
 * Setup: see README.md, section "Daily email report".
 */

const SHEET_NAME = 'Trips';
const COLUMNS = [
  'id', 'type', 'date', 'startTime', 'endTime', 'durationMin',
  'startPlace', 'endPlace', 'distance', 'units', 'startOdometer', 'endOdometer',
  'startLat', 'startLon', 'endLat', 'endLon', 'driver', 'email', 'notes',
  'receivedAt', 'emailedAt',
];
const CSV_HEADERS = [
  'Type', 'Date', 'Start time', 'End time', 'Duration (min)', 'Start location', 'End location',
  'Distance', 'Units', 'Start odometer', 'End odometer',
  'Start latitude', 'Start longitude', 'End latitude', 'End longitude', 'Driver', 'Email', 'Notes',
];
const CSV_FIELDS = [
  'type', 'date', 'startTime', 'endTime', 'durationMin', 'startPlace', 'endPlace',
  'distance', 'units', 'startOdometer', 'endOdometer',
  'startLat', 'startLon', 'endLat', 'endLon', 'driver', 'email', 'notes',
];

/* ---------------- One-time setup: run this from the editor ---------------- */

function setup() {
  const props = PropertiesService.getScriptProperties();
  let ss = getSpreadsheet_();
  if (!ss) {
    ss = SpreadsheetApp.create('Trip Log');
    props.setProperty('SPREADSHEET_ID', ss.getId());
  }
  getSheet_();

  // Replace any earlier schedule with one daily run shortly after midnight.
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'dailyReport')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('dailyReport')
    .timeBased().everyDays(1).atHour(0).nearMinute(15)
    .inTimezone(Session.getScriptTimeZone())
    .create();

  Logger.log('Setup done. Sheet: ' + ss.getUrl());
  Logger.log('Time zone: ' + Session.getScriptTimeZone() + ' (change it in Project Settings if wrong)');
}

/* ---------------- Web endpoint used by the app ---------------- */

function doPost(e) {
  let body;
  try { body = JSON.parse(e.postData.contents); }
  catch (err) { return json_({ ok: false, error: 'bad json' }); }

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (body.email) PropertiesService.getScriptProperties().setProperty('REPORT_EMAIL', String(body.email));
    if (body.action === 'ping') return json_({ ok: true, version: 1 });
    if (body.action === 'upsert' && body.trip && body.trip.id) { upsertTrip_(body.trip); return json_({ ok: true }); }
    if (body.action === 'delete' && body.id) { deleteTrip_(String(body.id)); return json_({ ok: true }); }
    return json_({ ok: false, error: 'unknown action' });
  } finally {
    lock.releaseLock();
  }
}

function doGet() {
  return ContentService.createTextOutput('Trip Log endpoint is running.');
}

/* ---------------- Nightly report ---------------- */

function dailyReport() {
  const tz = Session.getScriptTimeZone();
  // Runs around 00:00 to 00:30; "12 hours ago" is always the day being reported.
  const reportDay = Utilities.formatDate(new Date(Date.now() - 12 * 3600 * 1000), tz, 'yyyy-MM-dd');
  sendReport_(reportDay, true);
}

/**
 * Run from the editor to check the setup. Emails every trip in the sheet
 * (already emailed or not), or a short "setup works" email if there are none.
 */
function sendTestReport() {
  const to = PropertiesService.getScriptProperties().getProperty('REPORT_EMAIL');
  if (!to) {
    Logger.log('No email address yet. In the app, open Settings, paste the Web app URL, tap Test connection, then Save. Then run this again.');
    return;
  }
  if (sendReport_(null, false)) { Logger.log('Test email with all trips sent to ' + to); return; }
  MailApp.sendEmail({
    to: to,
    subject: 'Trip Log: setup works',
    body: 'Your Trip Log daily email is set up.\n\n'
      + 'There are no trips in the sheet yet. From now on, each night just after midnight '
      + 'you will get the previous day\'s trips as a CSV file. Days without trips send nothing.',
  });
  Logger.log('No trips yet, so a "setup works" email was sent to ' + to);
}

function sendReport_(reportDay, markEmailed) {
  const to = PropertiesService.getScriptProperties().getProperty('REPORT_EMAIL');
  if (!to) { Logger.log('No email address yet: open the app once with the script URL set.'); return false; }

  const sheet = getSheet_();
  const rows = readRows_(sheet);
  // The day's trips, plus earlier ones that reached the sheet after their own report went out.
  const due = rows.filter(r => reportDay ? (!r.emailedAt && r.date <= reportDay) : true);
  if (!due.length) return false;

  due.sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime));
  const csv = '\ufeff' + [CSV_HEADERS].concat(due.map(r => CSV_FIELDS.map(f => r[f]))).map(csvRow_).join('\r\n');

  const label = reportDay || 'all trips';
  const sum = type => due.filter(r => r.type === type).reduce((s, r) => s + (parseFloat(r.distance) || 0), 0);
  const units = due[due.length - 1].units || '';
  const late = reportDay ? due.filter(r => r.date < reportDay).length : 0;
  const text = [
    'Trip Log report: ' + label,
    '',
    'Trips: ' + due.length,
    'Business: ' + sum('Business').toFixed(1) + ' ' + units,
    'Private: ' + sum('Private').toFixed(1) + ' ' + units,
    late ? 'Includes ' + late + ' earlier trip(s) that synced late.' : null,
    '',
    'The full log is attached as a CSV file.',
  ].filter(line => line !== null).join('\n');

  MailApp.sendEmail({
    to: to,
    subject: 'Trip Log: ' + label,
    body: text,
    attachments: [Utilities.newBlob(csv, 'text/csv', 'trips-' + (reportDay || 'all') + '.csv')],
  });

  if (markEmailed) {
    const stamp = new Date().toISOString();
    const col = COLUMNS.indexOf('emailedAt') + 1;
    due.forEach(r => sheet.getRange(r._row, col).setValue(stamp));
  }
  return true;
}

/* ---------------- Sheet helpers ---------------- */

function getSpreadsheet_() {
  const id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (!id) return null;
  try { return SpreadsheetApp.openById(id); } catch (err) { return null; }
}

function getSheet_() {
  const ss = getSpreadsheet_();
  if (!ss) throw new Error('Run setup() first.');
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
    const first = ss.getSheets()[0];
    if (first.getName() !== SHEET_NAME && first.getLastRow() === 0) ss.deleteSheet(first);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(COLUMNS);
    sheet.setFrozenRows(1);
    // Store everything as plain text so dates and times are not reformatted.
    sheet.getRange('A:Z').setNumberFormat('@');
  }
  return sheet;
}

function readRows_(sheet) {
  const last = sheet.getLastRow();
  if (last < 2) return [];
  const values = sheet.getRange(2, 1, last - 1, COLUMNS.length).getDisplayValues();
  return values.map((v, i) => {
    const r = { _row: i + 2 };
    COLUMNS.forEach((c, j) => { r[c] = v[j]; });
    return r;
  });
}

function upsertTrip_(trip) {
  const sheet = getSheet_();
  const existing = readRows_(sheet).find(r => r.id === String(trip.id));
  const row = COLUMNS.map(c => {
    if (c === 'receivedAt') return existing ? existing.receivedAt : new Date().toISOString();
    if (c === 'emailedAt') return existing ? existing.emailedAt : '';
    const v = trip[c];
    return v === undefined || v === null ? '' : String(v);
  });
  if (existing) sheet.getRange(existing._row, 1, 1, COLUMNS.length).setValues([row]);
  else sheet.appendRow(row);
}

function deleteTrip_(id) {
  const sheet = getSheet_();
  const existing = readRows_(sheet).find(r => r.id === id);
  if (existing) sheet.deleteRow(existing._row);
}

function csvRow_(cells) {
  return cells.map(v => {
    const s = String(v === undefined || v === null ? '' : v);
    return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }).join(',');
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
