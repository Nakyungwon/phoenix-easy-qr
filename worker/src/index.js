// PWA용 프록시. 브라우저는 CORS 때문에 휘닉스를 직접 부를 수 없어서 이 워커가 대신 호출한다.
// 휘닉스가 Cloudflare에서 오는 연결에 응답하지 않아서, 실제 호출은 서울 리전 Lambda(relay/)를 한 번 더 거친다.
// 정적 파일(www/)도 같은 워커가 내려주므로 PWA와 프록시가 같은 출처라 CORS가 없다.
//
// 세션: 휘닉스가 주는 쿠키(JSESSIONID 등)를 X-Session 응답 헤더로 넘기고,
// 브라우저가 다음 요청에 X-Session 요청 헤더로 돌려주면 Cookie 헤더로 바꿔 붙인다. 워커는 아무것도 저장하지 않는다.
import { handleAdmin } from './admin.js';

const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';

// 앱이 쓰는 경로만 열어둔다. 아무 주소나 중계하는 공개 프록시가 되지 않게 한다.
const ALLOWED = new Set([
  'POST /api/member/login',
  'GET /api/member/logout',
  'GET /m/page/login/memberType',
  'POST /api/login/selectMemberType',
  'GET /m/page/mypage/history/snowpark',
  'POST /api/reservation/pyeongchang/snowpark/season/updateFngprtRegDttm',
]);

// 웹버전은 초대받은 기기만 쓴다. 초대 링크(/?invite=코드)를 연 브라우저에 기기 토큰 쿠키를 심고, 모든 요청에서 확인한다.
// KV에는 토큰 대신 SHA-256 해시를 키로 둬서, 목록이 보여도 토큰을 알 수 없다. 키를 지우면 그 기기는 막힌다.
const DEVICE_COOKIE = 'dev';
const DEVICE_MAX_AGE = 400 * 24 * 60 * 60; // 브라우저가 허용하는 쿠키 최대 기간
// 홈 화면 추가 때 브라우저가 쿠키 없이 받아 가는 파일이라 검사하지 않는다.
const PUBLIC = new Set(['/manifest.json', '/icon-192.png', '/icon-512.png']);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (PUBLIC.has(url.pathname)) return env.ASSETS.fetch(request);
    // 초대 링크(/?invite=코드)는 코드를 입력칸에 채워 보여주기만 하고, 등록 버튼(go=1)을 눌러야 코드를 쓴다.
    // 아이폰은 Safari와 홈 화면 앱의 쿠키가 따로라서, 홈 화면에 먼저 추가한 뒤 그 앱에서 등록해야 코드 하나로 끝난다.
    if (url.searchParams.has('invite') && url.searchParams.has('go')) return redeemInvite(request, env, url);
    const device = await allowedDevice(request, env);
    if (!device) return denied(url, '', url.searchParams.get('invite'));
    if (url.pathname === '/admin') return handleAdmin(request, env, url, device);
    if (!url.pathname.startsWith('/px/')) {
      const res = await env.ASSETS.fetch(request);
      // 앱을 열 때마다 쿠키 기간을 다시 400일로 늘린다. 계속 쓰는 기기는 만료되지 않는다.
      if (request.headers.get('Sec-Fetch-Mode') !== 'navigate') return res;
      const renewed = new Response(res.body, res);
      renewed.headers.append('Set-Cookie', deviceCookie(device.token, url));
      // 화면이 설정 창에 '기기 관리' 버튼을 보일지 정하는 표시. 스크립트가 읽어야 해서 HttpOnly가 아니다.
      // 꾸며도 버튼만 보일 뿐이고, /admin 접근은 위에서 KV의 admin 표시로 따로 확인한다.
      renewed.headers.append('Set-Cookie', `adm=1; Path=/; SameSite=Lax; Max-Age=${device.meta.admin ? DEVICE_MAX_AGE : 0}`);
      return renewed;
    }

    // 요청마다 한 줄씩 Workers Logs에 남긴다. 헤더(세션 쿠키)와 본문(비밀번호)은 남기지 않는다.
    // reason은 프록시가 막았거나 실패한 이유, 또는 화면이 보고한 오류 종류다.
    const started = Date.now();
    let status = 'exception';
    let reason;
    try {
      const result = await proxy(request, env, url);
      status = result.res.status;
      reason = result.reason;
      return result.res;
    } finally {
      console.log({ method: request.method, path: url.pathname.slice(3), status, reason, country: request.cf?.country, ms: Date.now() - started });
    }
  },
};

const blocked = (status, reason) => ({ res: new Response(reason, { status }), reason });

async function proxy(request, env, url) {
  const path = url.pathname.slice(3);
  // 앱 화면이 보낸 요청만 받는다. X-App 같은 커스텀 헤더는 다른 사이트의 브라우저 요청에 붙일 수 없고,
  // 다른 출처를 밝힌 요청도 막는다. 스크립트는 둘 다 꾸밀 수 있으므로 아래 IP별 제한이 실제 방어선이다.
  const origin = request.headers.get('Origin');
  if (request.headers.get('X-App') !== 'phoenix-easy-qr' || (origin && origin !== url.origin)) {
    return blocked(403, 'bad-origin');
  }
  // 대입 공격으로 휘닉스가 이 워커를 차단하거나 무료 한도를 다 쓰지 않게 IP별로 묶는다. 한도는 wrangler.toml.
  const { success } = await env.PX_LIMIT.limit({ key: request.headers.get('CF-Connecting-IP') || 'unknown' });
  if (!success) return blocked(429, 'rate-limit');

  if (request.method === 'POST' && path === '/_error') return clientError(request);
  if (!ALLOWED.has(`${request.method} ${path}`)) return blocked(403, 'path-not-allowed');

  const headers = new Headers({ 'User-Agent': UA, 'X-Relay-Secret': env.RELAY_SECRET });
  const contentType = request.headers.get('Content-Type');
  if (contentType) headers.set('Content-Type', contentType);
  const session = request.headers.get('X-Session');
  if (session) headers.set('Cookie', session);

  let upstream;
  try {
    upstream = await fetch(env.RELAY_URL + path, {
      method: request.method,
      headers,
      body: request.method === 'GET' ? undefined : request.body,
      redirect: 'manual',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (err) {
    // 502를 받으면 화면이 새 요청으로 다시 보내고, 그래도 안 되면 "잠시 후 다시 시도"로 안내한다.
    const failure = err.name === 'TimeoutError' ? `timeout ${UPSTREAM_TIMEOUT_MS}ms` : err.message;
    return blocked(502, `upstream-error: ${failure}`.slice(0, 200));
  }

  // 비밀번호가 담긴 요청 본문은 로그로 남기지 않는다. 응답만 그대로 돌려준다.
  const out = new Headers({
    'Content-Type': upstream.headers.get('Content-Type') || 'text/plain',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  const cookies = upstream.headers.getSetCookie().map((c) => c.split(';')[0]);
  if (cookies.length) out.set('X-Session', mergeCookies(session, cookies));
  return { res: new Response(upstream.body, { status: upstream.status, headers: out }) };
}

// 휘닉스는 평소 2초 안에 답하고, Lambda가 오래 쉬었다 깨면 1초쯤 더 걸린다.
// 그보다 오래 걸리면 빨리 끊고, 재시도는 화면(app.js api)이 새 요청으로 한다.
const UPSTREAM_TIMEOUT_MS = 5000;

// 화면(PWA)이 보낸 오류 보고. { action: '로그인', code: 'login-failed-200' } 형태만 받아서 reason으로 남긴다.
// 아무 글이나 로그에 남지 않도록 길이와 글자를 제한한다.
async function clientError(request) {
  const text = await request.text();
  let report = {};
  try {
    report = text.length <= 300 ? JSON.parse(text) : {};
  } catch {}
  const action = /^[\w가-힣 ]{1,20}$/.test(report.action) ? report.action : 'invalid';
  const code = /^[\w-]{1,40}$/.test(report.code) ? report.code : 'invalid';
  return { res: new Response(null, { status: 204 }), reason: `client-error ${action}: ${code}` };
}

// 기존 세션 쿠키에 새로 받은 쿠키를 이름 기준으로 덮어쓴다.
function mergeCookies(existing, fresh) {
  const jar = new Map();
  for (const c of [...(existing ? existing.split('; ') : []), ...fresh]) {
    const i = c.indexOf('=');
    if (i > 0) jar.set(c.slice(0, i), c);
  }
  return [...jar.values()].join('; ');
}

const sha256 = async (text) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');

// 허용된 기기면 { token, key, meta: { label, created, admin } }, 아니면 null.
async function allowedDevice(request, env) {
  const token = /(?:^|;\s*)dev=([\w-]+)/.exec(request.headers.get('Cookie') || '')?.[1];
  if (!token) return null;
  const key = `device:${await sha256(token)}`;
  const { value, metadata } = await env.DEVICES.getWithMetadata(key);
  return value ? { token, key, meta: metadata || {} } : null;
}

// 로컬에서 http로 폰 테스트할 때는 Secure를 붙이면 쿠키가 저장되지 않는다.
const deviceCookie = (token, url) =>
  `${DEVICE_COOKIE}=${token}; Max-Age=${DEVICE_MAX_AGE}; Path=/; HttpOnly; SameSite=Lax${url.protocol === 'https:' ? '; Secure' : ''}`;

// 초대 코드는 한 번만 쓴다. 맞으면 새 기기 토큰을 쿠키로 심고 첫 화면으로 보낸다.
async function redeemInvite(request, env, url) {
  // 코드를 하나씩 넣어 보는 시도를 막는다. 한도는 프록시와 같은 IP별 제한을 쓴다.
  const { success } = await env.PX_LIMIT.limit({ key: request.headers.get('CF-Connecting-IP') || 'unknown' });
  if (!success) return denied(url, '시도가 너무 많아요. 1분쯤 뒤에 다시 해 주세요.');
  const code = url.searchParams.get('invite').trim().toLowerCase();
  const { value: label, metadata } = code ? await env.DEVICES.getWithMetadata(`invite:${code}`) : {};
  if (!label) return denied(url, '코드가 맞지 않거나 이미 쓴 코드예요.');
  // ponytail: get 뒤 delete라 같은 코드를 동시에 두 번 쓰면 둘 다 통과할 수 있다. 개인용 초대라 감수한다.
  await env.DEVICES.delete(`invite:${code}`);
  const token = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  await env.DEVICES.put(`device:${await sha256(token)}`, '1', { metadata: { label, created: new Date().toISOString(), ...(metadata?.admin && { admin: true }) } });
  console.log({ path: '/?invite', status: 302, reason: `device-added ${label}` });
  return new Response(null, { status: 302, headers: { Location: '/', 'Set-Cookie': deviceCookie(token, url) } });
}

// 프록시 요청에는 짧은 403을 주고, 화면(app.js)이 X-Device-Denied를 보고 새로고침해서 아래 안내 화면을 띄운다.
function denied(url, error = '', prefill = '') {
  if (url.pathname.startsWith('/px/')) {
    return new Response('device-not-allowed', { status: 403, headers: { 'X-Device-Denied': '1', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });
  }
  const code = /^[0-9a-f]{1,32}$/i.test(prefill || url.searchParams.get('invite') || '') ? prefill || url.searchParams.get('invite') : '';
  // 이 화면에서 바로 홈 화면에 추가해도 앱으로 설치되도록 앱 화면(index.html)과 같은 manifest와 아이콘을 건다.
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#0F2A5F"><link rel="manifest" href="/manifest.json"><link rel="apple-touch-icon" href="/icon-192.png">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="휘팍 이지 QR">
<title>휘팍 이지 QR</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#f6f7f9;color:#111}
@media (prefers-color-scheme:dark){body{background:#111;color:#eee}input{background:#222;color:#eee;border-color:#444}}
main{max-width:320px;padding:24px;text-align:center}h1{font-size:20px}p{color:#888;font-size:14px}.err{color:#d33}.tip{text-align:left;font-size:13px;margin-top:20px}
input{width:100%;box-sizing:border-box;min-height:44px;padding:0 12px;border:1.5px solid #ccc;border-radius:10px;font-size:16px;margin-bottom:8px}
button{width:100%;min-height:44px;border:0;border-radius:10px;background:#1E3A8A;color:#fff;font-size:16px}
</style></head><body><main><h1>허용되지 않은 기기예요</h1><p>초대 코드를 받았다면 아래에 입력해 주세요.</p>
${error ? `<p class="err">${error}</p>` : ''}<form method="get" action="/"><input type="hidden" name="go" value="1">
<input name="invite" value="${code}" placeholder="초대 코드" autocomplete="off" autocapitalize="off" required><button>등록</button></form>
<p class="tip">아이폰은 먼저 <b>공유 → 홈 화면에 추가</b>를 하고, 추가한 앱을 열어 코드를 넣어 주세요. Safari에서 등록하면 홈 화면 앱에서 다시 초대받아야 해요.${code ? ` 코드: <b>${code}</b>` : ''}</p></main></body></html>`;
  return new Response(html, { status: 403, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });
}
