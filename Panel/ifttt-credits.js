/*
 * IFTTT Credits — Surge Panel
 *
 * 透過 IFTTT 官方 MCP Server（https://ifttt.com/mcp）的 get_user_info 讀取本月 credits。
 * 讀取帳號資訊不會觸發 Action，不消耗 credits。
 *
 * 同一支腳本兩種用途：
 *   - type=generic      → 面板：查詢並顯示剩餘額度
 *   - type=http-request → 攔截 https://ifttt-credits.surge/*（Surge 內的虛擬網域）提供授權頁
 *
 * IFTTT 的 OAuth 只接受白名單 redirect URI（loopback），Surge 攔不到 localhost，
 * 所以授權後會跳到打不開的 localhost 頁面，把該網址複製貼回授權頁即可。
 *
 * 首次使用：在 Safari 開啟 https://ifttt-credits.surge/login（需完整輸入 https://）
 * 重新授權：開啟 https://ifttt-credits.surge/reset 後再走一次 /login
 */

const HOST = 'ifttt-credits.surge';
const REDIRECT_CANDIDATES = ['http://localhost:33418/callback', 'http://127.0.0.1:33418/callback'];
const MCP_URL = 'https://ifttt.com/mcp';
const AUTH_URL = 'https://ifttt.com/oauth/authorize';
const TOKEN_URL = 'https://ifttt.com/oauth/token';
const REG_URL = 'https://ifttt.com/oauth/register';
const PROTO = '2025-06-18';
const PREFIX = 'ifttt_credits_';

// ---------- 小工具 ----------
const store = {
  get(k) {
    const v = $persistentStore.read(PREFIX + k);
    if (!v) return null;
    try { return JSON.parse(v); } catch (e) { return null; }
  },
  set(k, v) { $persistentStore.write(v == null ? '' : JSON.stringify(v), PREFIX + k); },
};

function http(method, opts) {
  return new Promise((resolve, reject) => {
    $httpClient[method](opts, (err, resp, data) => {
      if (err) return reject(new Error(String(err)));
      resolve({ status: resp.status || resp.statusCode, headers: resp.headers || {}, body: data || '' });
    });
  });
}

function header(h, name) {
  const k = Object.keys(h).find((x) => x.toLowerCase() === name.toLowerCase());
  return k ? h[k] : undefined;
}

const form = (o) =>
  Object.keys(o).filter((k) => o[k] != null)
    .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(o[k])).join('&');

function parseQuery(url) {
  const q = {};
  const i = url.indexOf('?');
  if (i < 0) return q;
  url.slice(i + 1).split('#')[0].split('&').forEach((p) => {
    if (!p) return;
    const [k, v = ''] = p.split('=');
    q[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, ' '));
  });
  return q;
}

function randStr(n) {
  const cs = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
  let s = '';
  for (let i = 0; i < n; i++) s += cs[Math.floor(Math.random() * cs.length)];
  return s;
}

const fmt = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const md = (d) => `${d.getMonth() + 1}/${d.getDate()}`;

// SHA-256（ASCII 輸入）→ byte array；Surge 沒有 WebCrypto，自己算
function sha256(str) {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const bytes = [];
  for (let i = 0; i < str.length; i++) bytes.push(str.charCodeAt(i) & 0xff);
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 7; i >= 0; i--) bytes.push(i >= 4 ? 0 : (bitLen >>> (i * 8)) & 0xff);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  const W = new Array(64);
  for (let off = 0; off < bytes.length; off += 64) {
    for (let t = 0; t < 16; t++) {
      W[t] = (bytes[off + t * 4] << 24) | (bytes[off + t * 4 + 1] << 16) | (bytes[off + t * 4 + 2] << 8) | bytes[off + t * 4 + 3];
    }
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(W[t - 15], 7) ^ rotr(W[t - 15], 18) ^ (W[t - 15] >>> 3);
      const s1 = rotr(W[t - 2], 17) ^ rotr(W[t - 2], 19) ^ (W[t - 2] >>> 10);
      W[t] = (W[t - 16] + s0 + W[t - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const t1 = (h + S1 + ((e & f) ^ (~e & g)) + K[t] + W[t]) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }
  const out = [];
  H.forEach((x) => out.push((x >>> 24) & 0xff, (x >>> 16) & 0xff, (x >>> 8) & 0xff, x & 0xff));
  return out;
}

function b64url(bytes) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let s = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
    s += A[(n >> 18) & 63] + A[(n >> 12) & 63];
    if (i + 1 < bytes.length) s += A[(n >> 6) & 63];
    if (i + 2 < bytes.length) s += A[n & 63];
  }
  return s;
}

// ---------- OAuth ----------
async function ensureClient() {
  const c = store.get('client');
  if (c && c.client_id && REDIRECT_CANDIDATES.indexOf(c.redirect_uri) >= 0) return c;
  const errors = [];
  for (const uri of REDIRECT_CANDIDATES) {
    const r = await http('post', {
      url: REG_URL,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        client_name: 'Surge IFTTT Credits Panel',
        redirect_uris: [uri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        scope: 'mcp',
      }),
    });
    if (r.status < 300) {
      const j = JSON.parse(r.body);
      const client = { client_id: j.client_id, client_secret: j.client_secret || null, redirect_uri: uri };
      store.set('client', client);
      return client;
    }
    errors.push(`${uri} → HTTP ${r.status}：${r.body.slice(0, 200)}`);
  }
  throw new Error('註冊 OAuth client 失敗：\n' + errors.join('\n'));
}

function saveToken(j, oldRefresh) {
  const t = {
    access_token: j.access_token,
    refresh_token: j.refresh_token || oldRefresh || null,
    expires_at: Date.now() + (Number(j.expires_in) || 3600) * 1000,
  };
  store.set('token', t);
  return t;
}

async function tokenRequest(params) {
  const c = store.get('client');
  const r = await http('post', {
    url: TOKEN_URL,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: form(Object.assign({ client_id: c.client_id, client_secret: c.client_secret, resource: MCP_URL }, params)),
  });
  let j = null;
  try { j = JSON.parse(r.body); } catch (e) {}
  return { status: r.status, json: j, raw: r.body };
}

async function getAccessToken(force) {
  const t = store.get('token');
  if (!t || !store.get('client')) return null;
  if (!force && t.access_token && t.expires_at - Date.now() > 60 * 1000) return t.access_token;
  if (!t.refresh_token) return null;
  const r = await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh_token });
  if (r.status === 400 || r.status === 401) { store.set('token', null); return null; } // refresh token 失效
  if (r.status >= 300 || !r.json || !r.json.access_token) throw new Error(`更新 token 失敗（HTTP ${r.status}）`);
  return saveToken(r.json, t.refresh_token).access_token;
}

// ---------- MCP ----------
function parseRpc(r, id) {
  const body = (r.body || '').trim();
  const ct = header(r.headers, 'content-type') || '';
  let msgs = [];
  if (ct.indexOf('event-stream') >= 0 || /^(event|data|id):/m.test(body)) {
    body.split(/\r?\n\r?\n/).forEach((block) => {
      const data = block.split(/\r?\n/).filter((l) => l.indexOf('data:') === 0)
        .map((l) => l.slice(5).replace(/^ /, '')).join('\n');
      if (data) { try { msgs.push(JSON.parse(data)); } catch (e) {} }
    });
  } else if (body) {
    const j = JSON.parse(body);
    msgs = Array.isArray(j) ? j : [j];
  }
  return msgs.find((m) => m && m.id === id) || null;
}

class AuthError extends Error {}

async function rpc(token, sid, proto, msg) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${token}`,
  };
  if (sid) headers['Mcp-Session-Id'] = sid;
  if (proto) headers['MCP-Protocol-Version'] = proto;
  const r = await http('post', { url: MCP_URL, headers, body: JSON.stringify(msg) });
  if (r.status === 401 || r.status === 403) throw new AuthError(`HTTP ${r.status}`);
  if (r.status >= 400) throw new Error(`MCP HTTP ${r.status}：${r.body.slice(0, 200)}`);
  return r;
}

async function fetchUserInfo(token) {
  const init = await rpc(token, null, null, {
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: PROTO, capabilities: {}, clientInfo: { name: 'surge-ifttt-credits', version: '1.0.0' } },
  });
  const sid = header(init.headers, 'mcp-session-id');
  const initRes = parseRpc(init, 1);
  const proto = (initRes && initRes.result && initRes.result.protocolVersion) || PROTO;
  await rpc(token, sid, proto, { jsonrpc: '2.0', method: 'notifications/initialized' });
  const call = await rpc(token, sid, proto, {
    jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_user_info', arguments: {} },
  });
  const res = parseRpc(call, 2);
  if (!res) throw new Error('MCP 回應格式無法解析');
  if (res.error) throw new Error(`MCP 錯誤：${res.error.message || JSON.stringify(res.error)}`);
  const result = res.result || {};
  if (result.structuredContent && result.structuredContent.credits) return result.structuredContent;
  const text = ((result.content || []).find((c) => c.type === 'text') || {}).text || '';
  return JSON.parse(text);
}

// ---------- 面板 ----------
function render(info) {
  const b = (info.credits || {}).balance;
  if (!b) throw new Error('回應中沒有 credits 欄位');
  const total = b.monthly_allowance_credits;
  const left = b.monthly_remaining_credits != null ? b.monthly_remaining_credits : b.remaining_credits;
  const used = b.monthly_spent_credits != null ? b.monthly_spent_credits : total - left;
  const pct = total ? (left / total) * 100 : 0;

  const now = Date.now();
  const reset = new Date(b.resets_on);
  const start = new Date(reset.getTime());
  start.setUTCMonth(start.getUTCMonth() - 1);
  const daysToReset = Math.max(0, (reset - now) / 86400000);
  const elapsed = (now - start) / 86400000;
  const perDay = elapsed >= 0.5 ? used / elapsed : 0;

  let line3 = `${md(reset)} 重置（${Math.ceil(daysToReset)} 天後）`;
  let warn = false;
  if (perDay > 0 && left / perDay < daysToReset) {
    warn = true;
    line3 = `${md(reset)} 重置・⚠️ 約 ${md(new Date(now + (left / perDay) * 86400000))} 用完`;
  }

  let color = '#34C759';
  if (pct < 20 || left <= 0) color = '#FF3B30';
  else if (pct < 50 || warn) color = '#FF9500';

  return {
    title: 'IFTTT Credits',
    content: [
      `剩餘 ${fmt(left)} / ${fmt(total)}（${pct.toFixed(0)}%）`,
      `已用 ${fmt(used)}・日均 ${fmt(perDay)}`,
      line3,
    ].join('\n'),
    icon: 'bolt.circle.fill',
    'icon-color': color,
  };
}

async function panel() {
  let token = await getAccessToken(false);
  if (!token) {
    return {
      title: 'IFTTT Credits',
      content: `尚未授權，請用 Safari 開啟\nhttps://${HOST}/login`,
      icon: 'person.crop.circle.badge.exclamationmark',
      'icon-color': '#8E8E93',
    };
  }
  let info;
  try {
    info = await fetchUserInfo(token);
  } catch (e) {
    if (!(e instanceof AuthError)) throw e;
    token = await getAccessToken(true);
    if (!token) throw new Error(`授權失效，請重新開啟 https://${HOST}/login`);
    info = await fetchUserInfo(token);
  }
  return render(info);
}

// ---------- OAuth 頁面（http-request） ----------
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function html(title, inner) {
  return {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    body: `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><body style="font:17px -apple-system,sans-serif;padding:1.5em;line-height:1.6;word-break:break-all">
<h2>${esc(title)}</h2>${inner}</body>`,
  };
}

const page = (title, msg) => html(title, `<p>${esc(msg).replace(/\n/g, '<br>')}</p>`);

function loginPage(authUrl) {
  return html('IFTTT Credits 授權', `
<ol>
<li><a href="${esc(authUrl)}" target="_blank"><b>點這裡前往 IFTTT 授權</b></a>（會開新分頁）</li>
<li>同意授權後，會跳到一個<b>打不開的 localhost 頁面</b>，這是正常的。點網址列，複製整串網址（含 <code>?code=</code>）。</li>
<li>回到這個分頁，貼到下面並送出。</li>
</ol>
<form action="https://${HOST}/exchange" method="get">
<input name="u" placeholder="http://localhost:33418/callback?code=..." autocomplete="off" autocapitalize="off"
 style="width:100%;font-size:16px;padding:.6em;box-sizing:border-box">
<button style="margin-top:.8em;font-size:17px;padding:.5em 1.5em">送出</button>
</form>`);
}

function pendingList() {
  const v = store.get('pkce');
  return (Array.isArray(v) ? v : []).filter((x) => Date.now() - x.t < 30 * 60 * 1000);
}

async function finish(q) {
  if (q.error) return page('授權失敗', `${q.error}${q.error_description ? '：' + q.error_description : ''}`);
  if (!q.code) return page('授權失敗', '網址裡找不到 code，請確認複製的是授權後跳轉的完整網址。');
  const list = pendingList();
  const c = store.get('client');
  // Safari 切回分頁時可能重新載入 /login 產生新 state，所以保留最近幾筆，用 state 對應
  const p = q.state ? list.find((x) => x.state === q.state) : list[list.length - 1];
  if (!p || !c) {
    return page('授權失敗', `找不到對應的授權請求（${q.state ? 'state 不符' : '回傳網址沒有 state'}，待處理 ${list.length} 筆）。請重新開啟 /login 再試一次。`);
  }
  const r = await tokenRequest({
    grant_type: 'authorization_code', code: q.code, redirect_uri: c.redirect_uri, code_verifier: p.verifier,
  });
  if (r.status >= 300 || !r.json || !r.json.access_token) {
    return page('換取 token 失敗', `HTTP ${r.status}：${String(r.raw).slice(0, 300)}`);
  }
  saveToken(r.json);
  store.set('pkce', null);
  let msg = '授權完成，回到 Surge 重新整理面板即可。';
  try {
    const v = render(await fetchUserInfo(r.json.access_token));
    msg = v.content + '\n\n' + msg;
  } catch (e) {}
  return page('✅ IFTTT Credits 已連結', msg);
}

async function auth(req) {
  const path = req.url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];

  if (path === '/reset') {
    store.set('token', null); store.set('client', null); store.set('pkce', null);
    return page('已清除', `授權資料已清除，請開啟 https://${HOST}/login 重新授權。`);
  }

  if (path === '/login') {
    const c = await ensureClient();
    const verifier = randStr(64);
    const state = randStr(24);
    const list = pendingList();
    list.push({ verifier, state, t: Date.now() });
    store.set('pkce', list.slice(-10));
    const url = AUTH_URL + '?' + form({
      response_type: 'code',
      client_id: c.client_id,
      redirect_uri: c.redirect_uri,
      scope: 'mcp',
      state,
      code_challenge: b64url(sha256(verifier)),
      code_challenge_method: 'S256',
      resource: MCP_URL,
    });
    return loginPage(url);
  }

  if (path === '/exchange') {
    const u = (parseQuery(req.url).u || '').trim();
    return finish(parseQuery(u.indexOf('?') >= 0 ? u : '?' + u));
  }

  return page('IFTTT Credits', `可用路徑：/login 授權、/reset 清除授權。`);
}

// ---------- 進入點 ----------
(async () => {
  if (typeof $request !== 'undefined') {
    try { $done({ response: await auth($request) }); }
    catch (e) { $done({ response: page('錯誤', e.message || String(e)) }); }
  } else {
    try { $done(await panel()); }
    catch (e) {
      $done({ title: 'IFTTT Credits', content: `讀取失敗：${e.message || e}`, icon: 'exclamationmark.triangle.fill', 'icon-color': '#FF3B30' });
    }
  }
})();
