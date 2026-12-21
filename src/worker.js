const VALID_PLATS = new Set(['ios_pwa', 'ios_web', 'android_apk', 'android_web', 'desktop']);
const ALLOWED_PHOTO_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_SYNC_JSON_BYTES = 512 * 1024;
const MAX_PHOTO_BYTES = 650 * 1024;
const TOKEN_TTL_SEC = 90 * 86400;
const PBKDF2_ITERS = 100000;

function bjDate(offsetDays = 0) {
  const ms = Date.now() + 8 * 3600 * 1000 + offsetDays * 86400 * 1000;
  return new Date(ms).toISOString().slice(0, 10);
}

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function jsonRes(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function apiCorsHeaders(request) {
  const origin = request.headers.get('Origin');
  const selfOrigin = new URL(request.url).origin;
  // Web on same origin + Android APK WebView (file:// sends Origin: null)
  const allow = origin === selfOrigin || origin === 'null' ? origin : selfOrigin;
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, If-None-Match',
    'Access-Control-Expose-Headers': 'X-Photo-Sha256, X-Photo-Updated',
    'Vary': 'Origin',
  };
}

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function bytesToB64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function b64UrlToBytes(str) {
  const pad = '='.repeat((4 - (str.length % 4)) % 4);
  const b64 = (str + pad).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function toUint8Array(val) {
  if (!val) return new Uint8Array(0);
  if (val instanceof Uint8Array) return val;
  if (val instanceof ArrayBuffer) return new Uint8Array(val);
  if (ArrayBuffer.isView(val)) return new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
  if (Array.isArray(val)) return new Uint8Array(val);
  return new Uint8Array(0);
}

function timingSafeEqualBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function timingSafeEquals(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(String(a || ''))),
    crypto.subtle.digest('SHA-256', enc.encode(String(b || ''))),
  ]);
  return timingSafeEqualBytes(new Uint8Array(ha), new Uint8Array(hb));
}

async function sha256Hex(bytes) {
  const buf = await crypto.subtle.digest('SHA-256', bytes);
  return bytesToHex(new Uint8Array(buf));
}

function isValidImageMagic(bytes, mime) {
  if (bytes.length < 12) return false;
  if (mime === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mime === 'image/png') return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (mime === 'image/webp') {
    return (
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    );
  }
  return false;
}

/* ==================== Auth Crypto ==================== */

function getAuthSecret(env) {
  return env.AUTH_SECRET || env.STATS_SECRET || '';
}

async function derivePbkdf2(password, saltBytes, iters) {
  const enc = new TextEncoder();
  const keyMat = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations: iters },
    keyMat,
    256
  );
  return new Uint8Array(bits);
}

async function hashPassword(password) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const hash = await derivePbkdf2(password, salt, PBKDF2_ITERS);
  return `pbkdf2$${PBKDF2_ITERS}$${bytesToB64Url(salt)}$${bytesToB64Url(hash)}`;
}

async function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iters = Math.min(200000, Math.max(10000, parseInt(parts[1], 10) || 0));
  try {
    const salt = b64UrlToBytes(parts[2]);
    const expected = b64UrlToBytes(parts[3]);
    const derived = await derivePbkdf2(password, salt, iters);
    return timingSafeEqualBytes(derived, expected);
  } catch {
    return false;
  }
}

async function hmacSign(dataStr, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(dataStr));
  return new Uint8Array(sig);
}

async function issueToken(user, secret) {
  const iat = nowSec();
  const payload = { uid: user.id, u: user.username, iat, exp: iat + TOKEN_TTL_SEC };
  const body = bytesToB64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = bytesToB64Url(await hmacSign(`v1.${body}`, secret));
  return `v1.${body}.${sig}`;
}

async function authenticate(request, env) {
  const secret = getAuthSecret(env);
  if (!secret) return null;
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  try {
    const expectedSig = await hmacSign(`v1.${parts[1]}`, secret);
    const actualSig = b64UrlToBytes(parts[2]);
    if (!timingSafeEqualBytes(expectedSig, actualSig)) return null;
    const payload = JSON.parse(new TextDecoder().decode(b64UrlToBytes(parts[1])));
    if (!payload || typeof payload.uid !== 'string' || typeof payload.exp !== 'number') return null;
    if (payload.exp < nowSec()) return null;
    return { uid: payload.uid, username: String(payload.u || '') };
  } catch {
    return null;
  }
}

function validateUsername(raw) {
  const name = String(raw == null ? '' : raw).trim();
  if (name.length < 2 || name.length > 24) {
    return { ok: false, message: '账号长度需为 2–24 个字' };
  }
  if (/[\x00-\x1f\x7f\s]/.test(name)) {
    return { ok: false, message: '账号不能包含空格或特殊控制字符' };
  }
  return { ok: true, username: name, norm: name.toLowerCase() };
}

function validatePassword(raw) {
  const pw = String(raw == null ? '' : raw);
  if (pw.length < 6 || pw.length > 64) {
    return { ok: false, message: '密码长度需为 6–64 位' };
  }
  return { ok: true, password: pw };
}

function randomUserId() {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return 'u_' + bytesToHex(b);
}

/* ==================== Rate Limiting ==================== */

async function hitRateLimit(env, key, maxHits, windowSec) {
  const now = nowSec();
  try {
    const row = await env.DB.prepare('SELECT cnt, reset_at FROM auth_rl WHERE k = ?').bind(key).first();
    if (!row || row.reset_at <= now) {
      await env.DB.prepare(
        'INSERT INTO auth_rl (k, cnt, reset_at) VALUES (?, 1, ?) ON CONFLICT(k) DO UPDATE SET cnt = 1, reset_at = excluded.reset_at'
      )
        .bind(key, now + windowSec)
        .run();
      return { blocked: false, count: 1 };
    }
    if (row.cnt >= maxHits) {
      return { blocked: true, retryAfter: Math.max(1, row.reset_at - now) };
    }
    await env.DB.prepare('UPDATE auth_rl SET cnt = cnt + 1 WHERE k = ?').bind(key).run();
    return { blocked: false, count: row.cnt + 1 };
  } catch {
    return { blocked: false, count: 0 };
  }
}

async function clearRateLimit(env, key) {
  try {
    await env.DB.prepare('DELETE FROM auth_rl WHERE k = ?').bind(key).run();
  } catch {}
}

async function readJsonBody(request, maxBytes) {
  const raw = await request.text();
  if (!raw || raw.length > maxBytes) return { ok: false, error: 'bad_size' };
  try {
    return { ok: true, data: JSON.parse(raw), bytes: raw.length };
  } catch {
    return { ok: false, error: 'bad_json' };
  }
}

/* ==================== Auth Handlers ==================== */

async function handleRegister(request, env) {
  const cors = apiCorsHeaders(request);
  const secret = getAuthSecret(env);
  if (!secret) return jsonRes({ ok: false, error: 'not_configured', message: '云服务尚未就绪' }, 503, cors);

  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const rl = await hitRateLimit(env, 'reg:' + ip, 20, 3600);
  if (rl.blocked) {
    return jsonRes({ ok: false, error: 'rate_limited', message: '操作太频繁，请稍后再试' }, 429, cors);
  }

  const parsed = await readJsonBody(request, 2048);
  if (!parsed.ok) return jsonRes({ ok: false, error: parsed.error, message: '请求格式不正确' }, 400, cors);

  const uCheck = validateUsername(parsed.data.username);
  if (!uCheck.ok) return jsonRes({ ok: false, error: 'bad_username', message: uCheck.message }, 400, cors);
  const pCheck = validatePassword(parsed.data.password);
  if (!pCheck.ok) return jsonRes({ ok: false, error: 'bad_password', message: pCheck.message }, 400, cors);

  const existing = await env.DB.prepare('SELECT id FROM users WHERE username_norm = ?').bind(uCheck.norm).first();
  if (existing) {
    return jsonRes({ ok: false, error: 'user_exists', message: '这个账号已被注册，请直接登录或换一个账号' }, 409, cors);
  }

  const id = randomUserId();
  const pwHash = await hashPassword(pCheck.password);
  const ts = nowSec();
  try {
    await env.DB.prepare(
      'INSERT INTO users (id, username, username_norm, pw_hash, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
      .bind(id, uCheck.username, uCheck.norm, pwHash, ts, ts)
      .run();
  } catch (err) {
    if (String(err && err.message || '').includes('UNIQUE')) {
      return jsonRes({ ok: false, error: 'user_exists', message: '这个账号已被注册，请直接登录' }, 409, cors);
    }
    throw err;
  }

  const token = await issueToken({ id, username: uCheck.username }, secret);
  return jsonRes({ ok: true, token, user: { id, username: uCheck.username }, hasSync: false, hasPhoto: false }, 201, cors);
}

async function handleLogin(request, env) {
  const cors = apiCorsHeaders(request);
  const secret = getAuthSecret(env);
  if (!secret) return jsonRes({ ok: false, error: 'not_configured', message: '云服务尚未就绪' }, 503, cors);

  const parsed = await readJsonBody(request, 2048);
  if (!parsed.ok) return jsonRes({ ok: false, error: parsed.error, message: '请求格式不正确' }, 400, cors);

  const uCheck = validateUsername(parsed.data.username);
  const pCheck = validatePassword(parsed.data.password);
  if (!uCheck.ok || !pCheck.ok) {
    return jsonRes({ ok: false, error: 'bad_credentials', message: '账号或密码格式不正确' }, 400, cors);
  }

  const rlKey = 'login:' + uCheck.norm;
  const rl = await hitRateLimit(env, rlKey, 12, 900);
  if (rl.blocked) {
    return jsonRes({ ok: false, error: 'rate_limited', message: '密码尝试次数过多，请 15 分钟后再试' }, 429, cors);
  }

  const user = await env.DB.prepare('SELECT id, username, pw_hash FROM users WHERE username_norm = ?')
    .bind(uCheck.norm)
    .first();

  if (!user) {
    // Burn comparable PBKDF2 time to avoid user enumeration by timing
    await derivePbkdf2(pCheck.password, new Uint8Array(16), PBKDF2_ITERS);
    return jsonRes({ ok: false, error: 'bad_credentials', message: '账号或密码不对' }, 401, cors);
  }

  const ok = await verifyPassword(pCheck.password, user.pw_hash);
  if (!ok) {
    return jsonRes({ ok: false, error: 'bad_credentials', message: '账号或密码不对' }, 401, cors);
  }

  await clearRateLimit(env, rlKey);
  const ts = nowSec();
  const [, syncRow, photoRow] = await env.DB.batch([
    env.DB.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(ts, user.id),
    env.DB.prepare('SELECT rev, updated_at FROM user_sync WHERE user_id = ?').bind(user.id),
    env.DB.prepare('SELECT sha256, size, updated_at FROM user_photo WHERE user_id = ?').bind(user.id),
  ]);

  const syncMeta = syncRow.results && syncRow.results[0] ? syncRow.results[0] : null;
  const photoMeta = photoRow.results && photoRow.results[0] ? photoRow.results[0] : null;
  const token = await issueToken({ id: user.id, username: user.username }, secret);

  return jsonRes(
    {
      ok: true,
      token,
      user: { id: user.id, username: user.username },
      hasSync: !!syncMeta,
      rev: syncMeta ? syncMeta.rev : 0,
      updatedAt: syncMeta ? syncMeta.updated_at : 0,
      hasPhoto: !!photoMeta,
      photoSha256: photoMeta ? photoMeta.sha256 : '',
    },
    200,
    cors
  );
}

async function handleMe(request, env) {
  const cors = apiCorsHeaders(request);
  const auth = await authenticate(request, env);
  if (!auth) return jsonRes({ ok: false, error: 'unauthorized' }, 401, cors);

  const user = await env.DB.prepare('SELECT id, username FROM users WHERE id = ?').bind(auth.uid).first();
  if (!user) return jsonRes({ ok: false, error: 'unauthorized' }, 401, cors);
  return jsonRes({ ok: true, user: { id: user.id, username: user.username } }, 200, cors);
}

async function handleChangePassword(request, env) {
  const cors = apiCorsHeaders(request);
  const auth = await authenticate(request, env);
  if (!auth) return jsonRes({ ok: false, error: 'unauthorized', message: '请先登录' }, 401, cors);

  const parsed = await readJsonBody(request, 2048);
  if (!parsed.ok) return jsonRes({ ok: false, error: parsed.error, message: '请求格式不正确' }, 400, cors);

  const oldCheck = validatePassword(parsed.data.oldPassword);
  const newCheck = validatePassword(parsed.data.newPassword);
  if (!oldCheck.ok || !newCheck.ok) {
    return jsonRes({ ok: false, error: 'bad_password', message: '密码长度需为 6–64 位' }, 400, cors);
  }

  const user = await env.DB.prepare('SELECT id, pw_hash FROM users WHERE id = ?').bind(auth.uid).first();
  if (!user || !(await verifyPassword(oldCheck.password, user.pw_hash))) {
    return jsonRes({ ok: false, error: 'bad_credentials', message: '原密码不正确' }, 401, cors);
  }

  const nextHash = await hashPassword(newCheck.password);
  await env.DB.prepare('UPDATE users SET pw_hash = ? WHERE id = ?').bind(nextHash, user.id).run();
  return jsonRes({ ok: true }, 200, cors);
}

/* ==================== Cloud Sync Handlers ==================== */

async function handleSyncGet(request, env) {
  const cors = apiCorsHeaders(request);
  const auth = await authenticate(request, env);
  if (!auth) return jsonRes({ ok: false, error: 'unauthorized' }, 401, cors);

  const [syncRes, photoRes] = await env.DB.batch([
    env.DB.prepare('SELECT data_json, rev, updated_at FROM user_sync WHERE user_id = ?').bind(auth.uid),
    env.DB.prepare('SELECT mime, sha256, size, updated_at FROM user_photo WHERE user_id = ?').bind(auth.uid),
  ]);

  const syncRow = syncRes.results && syncRes.results[0] ? syncRes.results[0] : null;
  const photoRow = photoRes.results && photoRes.results[0] ? photoRes.results[0] : null;

  let data = null;
  if (syncRow && syncRow.data_json) {
    try {
      data = JSON.parse(syncRow.data_json);
    } catch {
      data = null;
    }
  }

  return jsonRes(
    {
      ok: true,
      rev: syncRow ? syncRow.rev : 0,
      updatedAt: syncRow ? syncRow.updated_at : 0,
      data,
      photoMeta: photoRow
        ? { mime: photoRow.mime, sha256: photoRow.sha256, size: photoRow.size, updatedAt: photoRow.updated_at }
        : null,
    },
    200,
    cors
  );
}

async function handleSyncPut(request, env) {
  const cors = apiCorsHeaders(request);
  const auth = await authenticate(request, env);
  if (!auth) return jsonRes({ ok: false, error: 'unauthorized' }, 401, cors);

  const parsed = await readJsonBody(request, MAX_SYNC_JSON_BYTES);
  if (!parsed.ok) {
    return jsonRes({ ok: false, error: parsed.error, message: '同步数据过大或格式异常' }, 400, cors);
  }

  const payload = parsed.data;
  if (!payload || typeof payload.data !== 'object' || payload.data === null || Array.isArray(payload.data)) {
    return jsonRes({ ok: false, error: 'bad_payload', message: '缺少课表数据' }, 400, cors);
  }

  const dataStr = JSON.stringify(payload.data);
  if (dataStr.length > MAX_SYNC_JSON_BYTES) {
    return jsonRes({ ok: false, error: 'too_large', message: '课表数据超过上限' }, 413, cors);
  }

  const user = await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(auth.uid).first();
  if (!user) return jsonRes({ ok: false, error: 'unauthorized' }, 401, cors);

  const cur = await env.DB.prepare('SELECT rev, updated_at FROM user_sync WHERE user_id = ?').bind(auth.uid).first();
  const baseRev = typeof payload.baseRev === 'number' ? payload.baseRev : null;
  const force = !!payload.force;

  if (cur && !force && baseRev !== null && cur.rev > baseRev) {
    return jsonRes(
      { ok: false, error: 'conflict', rev: cur.rev, updatedAt: cur.updated_at },
      409,
      cors
    );
  }

  const nextRev = cur ? cur.rev + 1 : 1;
  const ts = nowSec();
  await env.DB.prepare(
    `INSERT INTO user_sync (user_id, data_json, rev, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       data_json = excluded.data_json,
       rev = excluded.rev,
       updated_at = excluded.updated_at`
  )
    .bind(auth.uid, dataStr, nextRev, ts)
    .run();

  return jsonRes({ ok: true, rev: nextRev, updatedAt: ts }, 200, cors);
}

async function handlePhotoGet(request, env) {
  const cors = apiCorsHeaders(request);
  const auth = await authenticate(request, env);
  if (!auth) return jsonRes({ ok: false, error: 'unauthorized' }, 401, cors);

  const row = await env.DB.prepare('SELECT mime, sha256, data, updated_at FROM user_photo WHERE user_id = ?')
    .bind(auth.uid)
    .first();

  if (!row || !row.data) {
    return jsonRes({ ok: false, error: 'no_photo' }, 404, cors);
  }

  const inm = (request.headers.get('If-None-Match') || '').replace(/"/g, '').trim();
  if (inm && inm === row.sha256) {
    return new Response(null, { status: 304, headers: { ...cors, ETag: `"${row.sha256}"` } });
  }

  const bytes = toUint8Array(row.data);
  return new Response(bytes, {
    status: 200,
    headers: {
      ...cors,
      'Content-Type': ALLOWED_PHOTO_MIMES.has(row.mime) ? row.mime : 'image/jpeg',
      'Cache-Control': 'private, no-store',
      'ETag': `"${row.sha256}"`,
      'X-Photo-Sha256': row.sha256,
      'X-Photo-Updated': String(row.updated_at || 0),
    },
  });
}

async function handlePhotoPut(request, env) {
  const cors = apiCorsHeaders(request);
  const auth = await authenticate(request, env);
  if (!auth) return jsonRes({ ok: false, error: 'unauthorized' }, 401, cors);

  const rawCt = (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  if (!ALLOWED_PHOTO_MIMES.has(rawCt)) {
    return jsonRes({ ok: false, error: 'bad_mime', message: '仅支持 JPG / PNG / WebP 图片' }, 400, cors);
  }

  const cl = parseInt(request.headers.get('Content-Length') || '0', 10);
  if (cl > MAX_PHOTO_BYTES) {
    return jsonRes({ ok: false, error: 'too_large', message: '壁纸压缩后仍过大（上限 650 KB）' }, 413, cors);
  }

  const buf = await request.arrayBuffer();
  const bytes = new Uint8Array(buf);
  if (bytes.byteLength < 64 || bytes.byteLength > MAX_PHOTO_BYTES) {
    return jsonRes({ ok: false, error: 'bad_size', message: '壁纸大小超出限制' }, 400, cors);
  }
  if (!isValidImageMagic(bytes, rawCt)) {
    return jsonRes({ ok: false, error: 'bad_image', message: '图片文件已损坏或格式不符' }, 400, cors);
  }

  const user = await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(auth.uid).first();
  if (!user) return jsonRes({ ok: false, error: 'unauthorized' }, 401, cors);

  const hash = await sha256Hex(bytes);
  const ts = nowSec();
  await env.DB.prepare(
    `INSERT INTO user_photo (user_id, mime, sha256, size, data, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       mime = excluded.mime,
       sha256 = excluded.sha256,
       size = excluded.size,
       data = excluded.data,
       updated_at = excluded.updated_at`
  )
    .bind(auth.uid, rawCt, hash, bytes.byteLength, bytes, ts)
    .run();

  return jsonRes(
    { ok: true, photoMeta: { mime: rawCt, sha256: hash, size: bytes.byteLength, updatedAt: ts } },
    200,
    cors
  );
}

async function handlePhotoDelete(request, env) {
  const cors = apiCorsHeaders(request);
  const auth = await authenticate(request, env);
  if (!auth) return jsonRes({ ok: false, error: 'unauthorized' }, 401, cors);

  await env.DB.prepare('DELETE FROM user_photo WHERE user_id = ?').bind(auth.uid).run();
  return jsonRes({ ok: true }, 200, cors);
}

/* ==================== Analytics Handlers ==================== */

async function handlePing(request, env) {
  const cors = apiCorsHeaders(request);
  let body;
  try {
    const raw = await request.text();
    if (!raw || raw.length > 512) return jsonRes({ ok: false, error: 'bad_size' }, 400, cors);
    body = JSON.parse(raw);
  } catch {
    return jsonRes({ ok: false, error: 'bad_json' }, 400, cors);
  }

  const id = typeof body.id === 'string' ? body.id.trim() : '';
  const plat = typeof body.plat === 'string' && VALID_PLATS.has(body.plat) ? body.plat : 'desktop';
  const imported = body.imported ? 1 : 0;
  const ver = typeof body.ver === 'string' && /^[0-9a-zA-Z._-]{0,24}$/.test(body.ver) ? body.ver : '';

  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(id)) {
    return jsonRes({ ok: false, error: 'bad_id' }, 400, cors);
  }

  const day = bjDate(0);
  const now = nowSec();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO devices (id, first_day, last_day, plat, imported, ver, pings, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)
       ON CONFLICT(id) DO UPDATE SET
         last_day = excluded.last_day,
         plat = excluded.plat,
         imported = MAX(devices.imported, excluded.imported),
         ver = CASE WHEN excluded.ver != '' THEN excluded.ver ELSE devices.ver END,
         pings = devices.pings + 1,
         updated_at = excluded.updated_at`
    ).bind(id, day, day, plat, imported, ver, now),
    env.DB.prepare(
      `INSERT INTO daily_active (day, device_id, plat)
       VALUES (?, ?, ?)
       ON CONFLICT(day, device_id) DO UPDATE SET plat = excluded.plat`
    ).bind(day, id, plat),
  ]);

  return jsonRes({ ok: true, day }, 200, cors);
}

async function handleStats(request, env) {
  if (!env.STATS_SECRET) {
    return jsonRes({ ok: false, error: 'not_configured' }, 503);
  }
  const auth = request.headers.get('Authorization') || '';
  const headerKey = request.headers.get('X-Stats-Key') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : headerKey.trim();

  if (!token || !(await timingSafeEquals(token, env.STATS_SECRET))) {
    return jsonRes({ ok: false, error: 'unauthorized' }, 401);
  }

  const today = bjDate(0);
  const yesterday = bjDate(-1);
  const day7 = bjDate(-6);
  const day14 = bjDate(-13);
  const day30 = bjDate(-29);

  const [
    summaryRes,
    dauTodayRes,
    dauYestRes,
    wauRes,
    mauRes,
    platRes,
    dailyRes,
    newDailyRes,
    verRes,
    cloudUsersRes,
  ] = await env.DB.batch([
    env.DB.prepare(
      `SELECT COUNT(*) AS total, COALESCE(SUM(imported), 0) AS imported, COALESCE(SUM(pings), 0) AS total_pings FROM devices`
    ),
    env.DB.prepare(`SELECT COUNT(*) AS c FROM daily_active WHERE day = ?`).bind(today),
    env.DB.prepare(`SELECT COUNT(*) AS c FROM daily_active WHERE day = ?`).bind(yesterday),
    env.DB.prepare(`SELECT COUNT(DISTINCT device_id) AS c FROM daily_active WHERE day >= ?`).bind(day7),
    env.DB.prepare(`SELECT COUNT(DISTINCT device_id) AS c FROM daily_active WHERE day >= ?`).bind(day30),
    env.DB.prepare(
      `SELECT plat, COUNT(*) AS cnt, COALESCE(SUM(imported), 0) AS imported FROM devices GROUP BY plat ORDER BY cnt DESC`
    ),
    env.DB.prepare(`SELECT day, COUNT(*) AS dau FROM daily_active WHERE day >= ? GROUP BY day ORDER BY day ASC`).bind(day14),
    env.DB.prepare(
      `SELECT first_day AS day, COUNT(*) AS added FROM devices WHERE first_day >= ? GROUP BY first_day ORDER BY first_day ASC`
    ).bind(day14),
    env.DB.prepare(
      `SELECT CASE WHEN ver = '' THEN '未知' ELSE ver END AS ver, COUNT(*) AS cnt FROM devices GROUP BY ver ORDER BY cnt DESC LIMIT 12`
    ),
    env.DB.prepare(`SELECT COUNT(*) AS c FROM users`),
  ]);

  const summary = summaryRes.results[0] || { total: 0, imported: 0, total_pings: 0 };
  const dauMap = new Map((dailyRes.results || []).map((r) => [r.day, r.dau]));
  const newMap = new Map((newDailyRes.results || []).map((r) => [r.day, r.added]));

  const trend = [];
  for (let i = -13; i <= 0; i++) {
    const d = bjDate(i);
    trend.push({ day: d, dau: dauMap.get(d) || 0, added: newMap.get(d) || 0 });
  }

  return jsonRes({
    ok: true,
    today,
    total: summary.total || 0,
    imported: summary.imported || 0,
    totalPings: summary.total_pings || 0,
    dauToday: (dauTodayRes.results[0] || {}).c || 0,
    dauYesterday: (dauYestRes.results[0] || {}).c || 0,
    wau: (wauRes.results[0] || {}).c || 0,
    mau: (mauRes.results[0] || {}).c || 0,
    cloudUsers: (cloudUsersRes.results[0] || {}).c || 0,
    platforms: platRes.results || [],
    trend,
    versions: verRes.results || [],
  });
}

/* ==================== Router ==================== */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;

    if (p.startsWith('/api/') && request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: apiCorsHeaders(request) });
    }

    if (p === '/api/ping') {
      if (request.method === 'POST') return handlePing(request, env);
      return jsonRes({ ok: false, error: 'method_not_allowed' }, 405, apiCorsHeaders(request));
    }

    if (p === '/api/stats') {
      if (request.method === 'GET') return handleStats(request, env);
      return jsonRes({ ok: false, error: 'method_not_allowed' }, 405);
    }

    if (p === '/api/auth/register') {
      if (request.method === 'POST') return handleRegister(request, env);
      return jsonRes({ ok: false, error: 'method_not_allowed' }, 405, apiCorsHeaders(request));
    }

    if (p === '/api/auth/login') {
      if (request.method === 'POST') return handleLogin(request, env);
      return jsonRes({ ok: false, error: 'method_not_allowed' }, 405, apiCorsHeaders(request));
    }

    if (p === '/api/auth/me') {
      if (request.method === 'GET') return handleMe(request, env);
      return jsonRes({ ok: false, error: 'method_not_allowed' }, 405, apiCorsHeaders(request));
    }

    if (p === '/api/auth/password') {
      if (request.method === 'POST') return handleChangePassword(request, env);
      return jsonRes({ ok: false, error: 'method_not_allowed' }, 405, apiCorsHeaders(request));
    }

    if (p === '/api/sync') {
      if (request.method === 'GET') return handleSyncGet(request, env);
      if (request.method === 'PUT') return handleSyncPut(request, env);
      return jsonRes({ ok: false, error: 'method_not_allowed' }, 405, apiCorsHeaders(request));
    }

    if (p === '/api/sync/photo') {
      if (request.method === 'GET') return handlePhotoGet(request, env);
      if (request.method === 'PUT') return handlePhotoPut(request, env);
      if (request.method === 'DELETE') return handlePhotoDelete(request, env);
      return jsonRes({ ok: false, error: 'method_not_allowed' }, 405, apiCorsHeaders(request));
    }

    if (p.startsWith('/api/')) {
      return jsonRes({ ok: false, error: 'not_found' }, 404, apiCorsHeaders(request));
    }

    return env.ASSETS.fetch(request);
  },
};
