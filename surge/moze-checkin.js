/**
 * MOZE 每日簽到 — Surge 腳本
 *
 * 一支腳本兩種用法（模組 moze-checkin.sgmodule 會自動設定）：
 * - http-request：MOZE 連到 sync.moze.app 時，自動保存 session-token、uuid、identity-token、user-agent。
 *   只存在 Surge 本機的 $persistentStore，不會上傳到任何地方；憑證有變才寫入並通知。
 * - cron：每天送出 POST https://sync.moze.app/api/v1/check-ins，通知連續天數、星星與下次獎勵。
 *   今天已簽過再送也不會出錯（伺服器回 isFirstToday: false）。
 *
 * 和 ptntp/scripting 的 MOZE Check 用同一個 API，兩邊各自保存憑證，誰先簽到都可以。
 * 模組參數 NOTIFY：all＝每次都通知、fail＝只在失敗或取得新憑證時通知、none＝不通知。
 */

(() => {
  const TITLE = 'MOZE 簽到';
  const CHECK_IN_URL = 'https://sync.moze.app/api/v1/check-ins';
  const DEFAULT_UA = 'MOZE-SwiftUI/4.4.5 (app.moze; build:4; iOS 27.3.0) Alamofire/5.0.0';
  const KEY = {
    session: 'moze_session_token',
    uuid: 'moze_uuid',
    identity: 'moze_identity_token',
    ua: 'moze_user_agent',
    last: 'moze_last_result',
  };
  const SESSION_RE = /^[A-Za-z0-9_-]{16,256}$/;
  const UUID_RE = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;
  const JWT_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
  const MAX_ATTEMPTS = 3;

  // ── 參數與小工具 ──

  const args = Object.create(null);
  for (const part of String(typeof $argument === 'string' ? $argument : '').split('&')) {
    const pos = part.indexOf('=');
    if (pos > 0) args[part.slice(0, pos).trim()] = decodeURIComponent(part.slice(pos + 1).trim());
  }
  // 沒被模組替換的 {{{NOTIFY}}} 也當成預設 all
  const NOTIFY = ['all', 'fail', 'none'].includes(String(args.notify).toLowerCase())
    ? String(args.notify).toLowerCase()
    : 'all';

  const read = (key) => {
    try { return $persistentStore.read(key) || ''; } catch (_) { return ''; }
  };
  const write = (value, key) => {
    try { return $persistentStore.write(value, key); } catch (_) { return false; }
  };

  /** level：ok 成功、info 取得憑證、fail 失敗 */
  function notify(level, title, subtitle, body) {
    console.log(`[${TITLE}] ${title}｜${subtitle || ''}｜${body || ''}`);
    if (NOTIFY === 'none') return;
    if (NOTIFY === 'fail' && level === 'ok') return;
    $notification.post(title, subtitle || '', body || '');
  }

  function header(headers, name) {
    if (!headers) return '';
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === name) return String(headers[key] ?? '').trim();
    }
    return '';
  }

  const parseJSON = (text) => {
    try { return JSON.parse(text); } catch (_) { return null; }
  };

  const count = (value) => {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  };

  function apiMessage(json) {
    if (!json || typeof json !== 'object') return '';
    const errors = Array.isArray(json.errors) ? json.errors : [];
    const candidates = [json.error && json.error.message, json.error, json.message, json.msg, errors[0] && errors[0].message, errors[0]];
    for (const value of candidates) if (typeof value === 'string' && value.trim()) return value.trim();
    return '';
  }

  /** 手機時區的當地日期（MOZE 以當地日期簽到，出國也跟著換日） */
  function localDate(now, offset) {
    return new Date(now + offset * 60000).toISOString().slice(0, 10);
  }

  // ── http-request：自動保存憑證 ──

  function capture() {
    const headers = $request.headers || {};
    const session = header(headers, 'session-token');
    const uuid = header(headers, 'uuid').toUpperCase();
    if (!SESSION_RE.test(session) || !UUID_RE.test(uuid)) return $done({});

    const isNew = !read(KEY.session);
    const changed = session !== read(KEY.session) || uuid !== read(KEY.uuid);
    if (session !== read(KEY.session)) write(session, KEY.session);
    if (uuid !== read(KEY.uuid)) write(uuid, KEY.uuid);

    const identity = header(headers, 'identity-token');
    if (JWT_RE.test(identity) && identity !== read(KEY.identity)) write(identity, KEY.identity);
    const ua = header(headers, 'user-agent');
    if (/^MOZE/i.test(ua) && ua !== read(KEY.ua)) write(ua, KEY.ua);

    if (changed) {
      notify('info', isNew ? '已取得 MOZE 憑證' : '已更新 MOZE 憑證', '之後每天會自動簽到', `uuid ${uuid.slice(0, 8)}…，只存在 Surge 本機`);
    }
    $done({});
  }

  // ── cron：簽到 ──

  function rewardText(json) {
    const days = count(json.daysToNextReward);
    if (!days) return '';
    const stars = count(json.nextRewardStars);
    return `下次獎勵 ${days} 天後${stars ? `（+${stars} 星）` : ''}`;
  }

  function success(json) {
    const first = json.isFirstToday === true;
    const pending = Array.isArray(json.pendingRewards) ? json.pendingRewards.length : count(json.pendingRewards);
    const granted = count(json.grantedStars);
    write(JSON.stringify({ at: Date.now(), ...json }), KEY.last);

    const body = [];
    if (first && granted) body.push(`獲得 ${granted} 顆星`);
    body.push(`星星 ${count(json.starBalance)} 顆`);
    const reward = rewardText(json);
    if (reward) body.push(reward);
    if (pending) body.push(`有 ${pending} 項獎勵待領，打開 MOZE 領取`);

    notify(
      'ok',
      first ? 'MOZE 簽到成功' : 'MOZE 今天已簽到',
      `連續 ${count(json.currentStreak)} 天｜最長 ${count(json.longestStreak)} 天`,
      body.join('，'),
    );
    $done();
  }

  function fail(subtitle, body) {
    notify('fail', `${TITLE}失敗`, subtitle, body);
    $done();
  }

  function checkIn(attempt) {
    const session = read(KEY.session);
    const uuid = read(KEY.uuid);
    if (!SESSION_RE.test(session) || !UUID_RE.test(uuid)) {
      return fail('尚未取得憑證', '請先打開 MOZE 一次（模組要啟用 MITM），Surge 會自動保存憑證');
    }

    const now = Date.now();
    const offset = -new Date(now).getTimezoneOffset();
    const headers = {
      'Content-Type': 'application/json',
      Accept: '*/*',
      'Accept-Language': 'zh-Hant-TW;q=1.0, zh-Hans-TW;q=0.9, en-TW;q=0.8',
      'User-Agent': read(KEY.ua) || DEFAULT_UA,
      uuid,
      'session-token': session,
    };
    const identity = read(KEY.identity);
    if (JWT_RE.test(identity)) headers['identity-token'] = identity;

    $httpClient.post({
      url: CHECK_IN_URL,
      headers,
      body: JSON.stringify({ localDate: localDate(now, offset), source: 'manual', utcOffsetMinutes: offset }),
      timeout: 15,
    }, (error, response, data) => {
      if (error) {
        console.log(`[${TITLE}] 第 ${attempt} 次連線失敗：${error}`);
        if (attempt < MAX_ATTEMPTS) return setTimeout(() => checkIn(attempt + 1), 3000);
        return fail('網路連線失敗', String(error));
      }
      const status = Number(response && response.status) || 0;
      const json = parseJSON(data);
      if (status === 401 || status === 403) {
        return fail('憑證失效', '打開 MOZE 一次，讓 Surge 重新取得憑證（模組要啟用 MITM）');
      }
      if (status >= 200 && status < 300 && json && typeof json.date === 'string') return success(json);
      if (status >= 500 && attempt < MAX_ATTEMPTS) return setTimeout(() => checkIn(attempt + 1), 3000);
      return fail(`HTTP ${status}`, apiMessage(json) || String(data || '').slice(0, 120));
    });
  }

  if (typeof $request !== 'undefined' && $request) capture();
  else checkIn(1);
})();
