const LOG_FILE_PATTERN = /^app-(\d{4}-\d{2}-\d{2})(?:\.(\d+))?\.jsonl$/;

function formatLocalDate(timestamp, timeZone) {
  const date = new Date(timestamp);
  if (timeZone) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
  }
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function shiftLocalDate(dateString, deltaDays) {
  const [year, month, day] = dateString.split('-').map(Number);
  const utc = Date.UTC(year, month - 1, day + deltaDays);
  const shifted = new Date(utc);
  return `${String(shifted.getUTCFullYear()).padStart(4, '0')}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`;
}

function parseLogFilename(name) {
  const match = LOG_FILE_PATTERN.exec(String(name || ''));
  if (!match) return null;
  return {
    name,
    date: match[1],
    seq: match[2] ? Number(match[2]) : 0,
  };
}

function logFilename(date, seq = 0) {
  return seq > 0 ? `app-${date}.${seq}.jsonl` : `app-${date}.jsonl`;
}

module.exports = { LOG_FILE_PATTERN, formatLocalDate, shiftLocalDate, logFilename, parseLogFilename };
