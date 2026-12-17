/**
 * Lightweight browser password vault backed by OS safeStorage.
 * Passwords never leave main as plaintext except for explicit reveal IPC
 * or same-origin autofill directly into the guest webContents.
 */
const { getStudioDatabase } = require('../../../core/studio-db.cjs');
const {
  decryptValue,
  decryptValueAsync,
  encryptValue,
  encryptValueAsync,
  secureStorageAvailable,
  secureStorageAsyncAvailable,
} = require('../../secrets/index.cjs');

const PASSWORDS_KEY = 'studio.browser.passwords';

function nextId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeOrigin(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = raw.includes('://') ? new URL(raw) : new URL(`https://${raw}`);
    return url.origin;
  } catch {
    return raw.slice(0, 200);
  }
}

function projectPassword(row, { includeSecret = false } = {}) {
  return {
    id: row.id,
    origin: row.origin,
    username: row.username,
    note: row.note || '',
    updatedAt: row.updatedAt || 0,
    ...(includeSecret ? { password: row.password || '' } : {}),
  };
}

const LOCKED_MESSAGE = '已保存的网站密码暂时无法解锁：系统钥匙串拒绝了 Weave 的访问。'
  + '请先在系统钥匙串中允许 Weave 访问后重试；本次修改没有覆盖原有密码。';

function passwordRows(payload) {
  return payload
    .filter((row) => row && typeof row === 'object')
    .map((row) => ({
      id: String(row.id || nextId('pwd')),
      origin: normalizeOrigin(row.origin),
      username: String(row.username || '').slice(0, 200),
      password: String(row.password || ''),
      note: String(row.note || '').slice(0, 200),
      updatedAt: Number(row.updatedAt) || Date.now(),
    }))
    .filter((row) => row.origin)
    .slice(0, 200);
}

/**
 * Read the stored password list together with its lock state.
 *
 * A stored value that cannot be decrypted is not an empty list. Callers that
 * write must refuse instead of replacing ciphertext they could not read, which
 * would silently destroy every saved password.
 */
async function readPasswordState(db = getStudioDatabase()) {
  const stored = db.getSetting(PASSWORDS_KEY);
  if (!stored) return { rows: [], locked: false };
  let payload = stored;
  try {
    payload = secureStorageAsyncAvailable()
      ? await decryptValueAsync(stored)
      : decryptValue(stored);
  } catch {
    return { rows: [], locked: true };
  }
  if (!Array.isArray(payload)) return { rows: [], locked: true };
  return { rows: passwordRows(payload), locked: false };
}

async function readUnlockedPasswords(db = getStudioDatabase()) {
  const state = await readPasswordState(db);
  if (state.locked) throw new Error(LOCKED_MESSAGE);
  return state.rows;
}

async function writePasswords(rows, db = getStudioDatabase()) {
  const normalized = (Array.isArray(rows) ? rows : []).slice(0, 200);
  const envelope = secureStorageAsyncAvailable()
    ? await encryptValueAsync(normalized)
    : encryptValue(normalized);
  db.setSetting(PASSWORDS_KEY, envelope);
  return normalized;
}

async function listBrowserPasswords() {
  const state = await readPasswordState();
  return {
    ok: true,
    available: secureStorageAvailable() || secureStorageAsyncAvailable(),
    // Saved ciphertext could not be decrypted: report the lock state so the UI
    // explains it, and let writes fail loudly rather than overwrite the vault.
    locked: state.locked,
    passwords: state.rows.map((row) => projectPassword(row)),
  };
}

async function upsertBrowserPassword(input = {}) {
  const origin = normalizeOrigin(input.origin);
  const username = String(input.username || '').trim().slice(0, 200);
  const password = String(input.password || '');
  if (!origin) throw new Error('需要网站地址');
  if (!username) throw new Error('需要用户名');
  if (!password && !input.id) throw new Error('需要密码');
  const rows = await readUnlockedPasswords();
  const id = input.id ? String(input.id) : nextId('pwd');
  const existing = rows.findIndex((row) => row.id === id);
  const nextRow = {
    id,
    origin,
    username,
    password: password || (existing >= 0 ? rows[existing].password : ''),
    note: String(input.note || '').slice(0, 200),
    updatedAt: Date.now(),
  };
  if (!nextRow.password) throw new Error('需要密码');
  if (existing >= 0) rows[existing] = nextRow;
  else rows.unshift(nextRow);
  await writePasswords(rows);
  return { ok: true, password: projectPassword(nextRow), passwords: rows.map((row) => projectPassword(row)) };
}

async function removeBrowserPassword(id) {
  const rows = await readUnlockedPasswords();
  const next = rows.filter((row) => row.id !== String(id || ''));
  await writePasswords(next);
  return { ok: true, passwords: next.map((row) => projectPassword(row)) };
}

async function clearAllBrowserPasswords() {
  await readUnlockedPasswords();
  await writePasswords([]);
  return { ok: true, passwords: [] };
}

function getBiometricStatus() {
  if (process.platform !== 'darwin') {
    return { supported: false, label: 'Touch ID' };
  }
  try {
    const { systemPreferences } = require('electron');
    const supported = Boolean(systemPreferences && typeof systemPreferences.canPromptTouchID === 'function' && systemPreferences.canPromptTouchID());
    return { supported, label: 'Touch ID' };
  } catch {
    return { supported: false, label: 'Touch ID' };
  }
}

async function promptBiometricIfRequired(reason) {
  let required = false;
  try {
    const { getBrowserPreferences } = require('./settings.cjs');
    required = Boolean(getBrowserPreferences().requireBiometricForPasswords);
  } catch {
    required = false;
  }
  if (!required) return;
  const status = getBiometricStatus();
  if (!status.supported) return;
  const { systemPreferences } = require('electron');
  try {
    await systemPreferences.promptTouchID(reason);
  } catch {
    throw new Error('未通过 Touch ID 验证，已取消查看密码');
  }
}

/** RFC-4180 CSV parser supporting quoted fields & embedded newlines. */
function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const src = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (src[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
}

function parsePasswordsCsv(csvText) {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) return [];
  const header = rows[0].map((cell) => cell.trim().toLowerCase());
  const findCol = (names) => header.findIndex((h) => names.includes(h));
  const urlCol = findCol(['url', 'origin', 'website', 'site', '网址', '网站']);
  const userCol = findCol(['username', 'user', 'login', 'email', 'account', '用户名', '账号']);
  const passCol = findCol(['password', 'pass', 'pwd', '密码']);
  const noteCol = findCol(['note', 'notes', 'comment', '备注']);
  const nameCol = findCol(['name', 'title', '名称']);
  if (urlCol < 0 || userCol < 0 || passCol < 0) {
    throw new Error('CSV 缺少必要列（需要 url、username、password 表头）');
  }
  const entries = [];
  for (const cols of rows.slice(1)) {
    const origin = normalizeOrigin(cols[urlCol]);
    const username = String(cols[userCol] || '').trim().slice(0, 200);
    const password = String(cols[passCol] || '');
    const note = String((noteCol >= 0 ? cols[noteCol] : '') || (nameCol >= 0 ? cols[nameCol] : '') || '').trim().slice(0, 200);
    if (!origin || !username || !password) continue;
    entries.push({ origin, username, password, note });
  }
  return entries;
}

async function importBrowserPasswordsCsv(csvText) {
  const parsed = parsePasswordsCsv(csvText);
  if (parsed.length === 0) throw new Error('CSV 中没有可导入的有效密码记录');
  const existing = await readUnlockedPasswords();
  const byKey = new Map(existing.map((row) => [`${row.origin}\0${row.username}`, row]));
  let imported = 0;
  let updated = 0;
  for (const item of parsed) {
    const key = `${item.origin}\0${item.username}`;
    const prev = byKey.get(key);
    if (prev) {
      prev.password = item.password;
      if (item.note) prev.note = item.note;
      prev.updatedAt = Date.now();
      updated += 1;
    } else {
      const nextRow = {
        id: nextId('pwd'),
        origin: item.origin,
        username: item.username,
        password: item.password,
        note: item.note,
        updatedAt: Date.now(),
      };
      byKey.set(key, nextRow);
      existing.unshift(nextRow);
      imported += 1;
    }
  }
  const saved = await writePasswords(existing);
  return {
    ok: true,
    imported,
    updated,
    passwords: saved.map((row) => projectPassword(row)),
  };
}

async function revealBrowserPassword(id) {
  await promptBiometricIfRequired('查看已保存的浏览器密码');
  const rows = await readUnlockedPasswords();
  const row = rows.find((item) => item.id === String(id || ''));
  if (!row) throw new Error('找不到该密码');
  return { ok: true, password: projectPassword(row, { includeSecret: true }) };
}

function buildAutofillScript(credentials) {
  const payload = JSON.stringify({
    username: String(credentials.username || ''),
    password: String(credentials.password || ''),
  });
  return `(() => {
    const creds = ${payload};
    const isVisible = (el) => {
      if (!el || el.disabled || el.readOnly) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const setNativeValue = (el, val) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(el, val);
      else el.value = val;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const allInputs = Array.from(document.querySelectorAll('input'));
    const passwordInputs = allInputs.filter((el) => el.type === 'password' && isVisible(el));
    const passwordInput = passwordInputs.find((el) => el === document.activeElement) || passwordInputs[0] || null;
    const isUserCandidate = (el) => {
      if (!isVisible(el)) return false;
      const type = String(el.type || 'text').toLowerCase();
      if (!['text', 'email', 'tel', ''].includes(type)) return false;
      const hint = [el.name, el.id, el.autocomplete, el.placeholder, el.getAttribute('aria-label')].filter(Boolean).join(' ').toLowerCase();
      if (/search|otp|code|captcha|verify|coupon/.test(hint)) return false;
      return true;
    };
    let userInput = null;
    if (passwordInput) {
      const scope = passwordInput.form ? Array.from(passwordInput.form.querySelectorAll('input')) : allInputs;
      const idx = scope.indexOf(passwordInput);
      for (let i = idx - 1; i >= 0; i -= 1) {
        if (isUserCandidate(scope[i])) {
          userInput = scope[i];
          break;
        }
      }
    } else {
      const candidates = allInputs.filter(isUserCandidate);
      userInput = candidates.find((el) => {
        const hint = [el.name, el.id, el.autocomplete, el.placeholder].filter(Boolean).join(' ').toLowerCase();
        return /user|email|login|account|phone|mobile|id/.test(hint);
      }) || null;
    }
    let filledUsername = false;
    let filledPassword = false;
    if (userInput && creds.username) {
      userInput.focus();
      setNativeValue(userInput, creds.username);
      filledUsername = true;
    }
    if (passwordInput && creds.password) {
      passwordInput.focus();
      setNativeValue(passwordInput, creds.password);
      filledPassword = true;
    }
    return { filledUsername, filledPassword };
  })()`;
}

async function autofillBrowserPassword(id, targetContents) {
  if (!targetContents || targetContents.isDestroyed?.()) {
    throw new Error('浏览器标签尚未就绪');
  }
  const currentUrl = typeof targetContents.getURL === 'function' ? targetContents.getURL() : '';
  const currentOrigin = normalizeOrigin(currentUrl);
  if (!currentOrigin || !/^https?:\/\//i.test(currentOrigin)) {
    throw new Error('当前页面不支持密码填充');
  }
  await promptBiometricIfRequired('自动填充已保存的浏览器密码');
  const rows = await readUnlockedPasswords();
  const row = rows.find((item) => item.id === String(id || ''));
  if (!row) throw new Error('找不到该密码');
  if (row.origin !== currentOrigin) {
    throw new Error('当前页面来源与保存的密码不匹配，已取消填充');
  }
  const result = await targetContents.executeJavaScript(buildAutofillScript(row), true);
  if (!result || (!result.filledUsername && !result.filledPassword)) {
    throw new Error('当前页面未检测到可填充的登录输入框');
  }
  return {
    ok: true,
    username: row.username,
    filledUsername: Boolean(result.filledUsername),
    filledPassword: Boolean(result.filledPassword),
  };
}

module.exports = {
  autofillBrowserPassword,
  clearAllBrowserPasswords,
  getBiometricStatus,
  importBrowserPasswordsCsv,
  listBrowserPasswords,
  parsePasswordsCsv,
  removeBrowserPassword,
  revealBrowserPassword,
  upsertBrowserPassword,
};
