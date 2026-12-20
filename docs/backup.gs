// Inventory backup script. Paste into Extensions > Apps Script in your inventory sheet,
// choose installDaily, press Run, then Allow. It copies the sheet every night,
// checks the copy matches, and keeps 30 daily and 12 monthly copies.
// Old copies go to the Drive bin, so they can still be recovered for 30 days.
var KEEP_DAILY = 30;
var KEEP_MONTHLY = 12;
var FOLDER_NAME = "Inventory backups";

function installDaily() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "backupNow") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("backupNow").timeBased().everyDays(1).atHour(2).create();
  backupNow();
}

function backupNow() {
  var source = SpreadsheetApp.getActiveSpreadsheet();
  try {
    var folder = getFolder_();
    var stamp = Utilities.formatDate(new Date(), source.getSpreadsheetTimeZone(), "yyyy-MM-dd HHmm");
    var name = source.getName() + " backup " + stamp;
    var file = DriveApp.getFileById(source.getId()).makeCopy(name, folder);
    var problems = compare_(source, SpreadsheetApp.openById(file.getId()));
    if (problems.length) {
      file.setTrashed(true);
      throw new Error("The copy did not match: " + problems.join(", "));
    }
    log_(source, "OK", name, source.getSheets().length + " tabs checked");
    prune_(folder, source.getName());
  } catch (e) {
    log_(source, "FAILED", "", String(e));
    throw e;
  }
}

function getFolder_() {
  var found = DriveApp.getFoldersByName(FOLDER_NAME);
  return found.hasNext() ? found.next() : DriveApp.createFolder(FOLDER_NAME);
}

function compare_(source, copy) {
  var problems = [];
  source.getSheets().forEach(function (sheet) {
    var other = copy.getSheetByName(sheet.getName());
    if (!other) { problems.push("missing tab " + sheet.getName()); return; }
    if (JSON.stringify(sheet.getDataRange().getValues()) !== JSON.stringify(other.getDataRange().getValues())) {
      problems.push("different data in " + sheet.getName());
    }
  });
  return problems;
}

function log_(source, status, copyName, details) {
  var sheet = source.getSheetByName("Backup Log") || source.insertSheet("Backup Log");
  if (sheet.getLastRow() === 0) sheet.appendRow(["timestamp", "status", "copy", "details"]);
  sheet.appendRow([new Date().toISOString(), status, copyName, details]);
}

// Keeps the newest KEEP_DAILY copies, plus the newest copy of each of the last KEEP_MONTHLY months.
function prune_(folder, base) {
  var files = [];
  var it = folder.getFiles();
  while (it.hasNext()) {
    var f = it.next();
    if (f.getName().indexOf(base + " backup ") === 0) files.push(f);
  }
  files.sort(function (a, b) { return a.getName() < b.getName() ? 1 : -1; });
  var seen = {};
  var monthsKept = 0;
  files.forEach(function (f, i) {
    var month = f.getName().slice(-15, -8);
    var keep = i < KEEP_DAILY;
    if (!seen[month]) {
      seen[month] = true;
      if (monthsKept < KEEP_MONTHLY) { monthsKept++; keep = true; }
    }
    if (!keep) f.setTrashed(true);
  });
}
