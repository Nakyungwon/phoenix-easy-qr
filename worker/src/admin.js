// 허용 기기 관리 화면(/admin). 어드민 표시(metadata.admin)가 있는 기기에서만 열린다.
// 스크립트 없이 폼만 쓴다. 쿠키가 SameSite=Lax라 다른 사이트의 폼 POST에는 기기 쿠키가 붙지 않고, Origin도 한 번 더 확인한다.
//
// KV 키
//   invite:<코드>   값: 기기 이름, metadata: { label, admin? }(목록에 이름을 보이려고 둘 다 둔다), 24시간 뒤 자동 삭제
//   device:<해시>   값: '1', metadata: { label, created, admin? }

const INVITE_TTL = 24 * 60 * 60;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const validLabel = (s) => /^[\w가-힣 .-]{1,30}$/.test(s);
const page = (body, status = 200) =>
  new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    },
  });

export async function handleAdmin(request, env, url, device) {
  // 홈 화면 앱은 주소창과 뒤로 가기가 없어서 앱으로 돌아가는 링크를 둔다.
  if (!device.meta.admin) return page('<p>어드민 기기만 열 수 있어요.</p><p><a href="/">앱으로 돌아가기</a></p>', 403);
  if (request.method === 'POST') {
    if (request.headers.get('Origin') !== url.origin) return page('<p>잘못된 요청이에요.</p>', 403);
    const message = await act(env, device, await request.formData());
    return Response.redirect(`${url.origin}/admin${message ? `?m=${encodeURIComponent(message)}` : ''}`, 303);
  }
  return page(await render(env, url, device));
}

async function act(env, device, form) {
  const action = form.get('action');
  const key = String(form.get('key') || '');
  const label = String(form.get('label') || '').trim();
  if (action === 'invite') {
    if (!validLabel(label)) return '기기 이름은 30자 안의 글자, 숫자, 공백, . - _ 만 쓸 수 있어요.';
    const code = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, '0')).join('');
    await env.DEVICES.put(`invite:${code}`, label, { expirationTtl: INVITE_TTL, metadata: { label, ...(form.get('admin') && { admin: true }) } });
    log(device, `invite ${label}`);
    return `초대 코드를 만들었어요: ${code}`;
  }
  if (!/^(invite|device):[0-9a-f]+$/.test(key)) return '대상을 찾지 못했어요.';
  // 지금 쓰는 기기를 지우거나 어드민을 풀면 관리 화면에 다시 못 들어온다.
  if (key === device.key) return '지금 쓰는 기기는 여기서 바꿀 수 없어요.';
  if (action === 'delete') {
    await env.DEVICES.delete(key);
    log(device, `delete ${key.slice(0, 15)}`);
    return key.startsWith('device:') ? '기기를 차단했어요. 1분 안에 반영돼요.' : '초대 코드를 지웠어요.';
  }
  if (action === 'rename' || action === 'toggle-admin') {
    if (!key.startsWith('device:')) return '기기만 바꿀 수 있어요.';
    const { value, metadata } = await env.DEVICES.getWithMetadata(key);
    if (!value) return '이미 없는 기기예요.';
    const meta = { ...metadata };
    if (action === 'rename') {
      if (!validLabel(label)) return '기기 이름은 30자 안의 글자, 숫자, 공백, . - _ 만 쓸 수 있어요.';
      meta.label = label;
    } else if (meta.admin) delete meta.admin;
    else meta.admin = true;
    await env.DEVICES.put(key, value, { metadata: meta });
    log(device, `${action} ${key.slice(0, 15)}`);
    return '바꿨어요.';
  }
  return '알 수 없는 요청이에요.';
}

const log = (device, reason) => console.log({ path: '/admin', status: 303, reason: `${reason} by ${device.meta.label}` });

async function render(env, url, device) {
  // ponytail: KV list는 한 번에 1,000개까지. 개인용이라 다음 페이지는 읽지 않는다.
  const { keys } = await env.DEVICES.list();
  const devices = keys.filter((k) => k.name.startsWith('device:'));
  const invites = keys.filter((k) => k.name.startsWith('invite:'));
  const btn = (key, action, text, cls = '') =>
    `<form method="post"><input type="hidden" name="key" value="${esc(key)}"><button name="action" value="${action}" class="${cls}">${text}</button></form>`;
  const date = (s) => (s ? new Date(s).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }) : '');

  const deviceRows = devices.map(({ name, metadata: m = {} }) => {
    const self = name === device.key;
    return `<li><div class="row"><strong>${esc(m.label)}</strong>${m.admin ? '<span class="tag">어드민</span>' : ''}${self ? '<span class="tag me">이 기기</span>' : ''}</div>
<div class="sub">등록 ${date(m.created)}</div>
${self ? '' : `<div class="actions">
<form method="post" class="rename"><input type="hidden" name="key" value="${esc(name)}"><input name="label" value="${esc(m.label)}" aria-label="새 이름"><button name="action" value="rename">이름 바꾸기</button></form>
${btn(name, 'toggle-admin', m.admin ? '어드민 해제' : '어드민 지정')}${btn(name, 'delete', '차단', 'danger')}</div>`}</li>`;
  });
  const inviteRows = invites.map(({ name, expiration, metadata: m = {} }) => {
    const code = name.slice(7);
    return `<li><div class="row"><strong>${esc(m.label)}</strong><code>${esc(code)}</code>${m.admin ? '<span class="tag">어드민</span>' : ''}</div>
<div class="sub">링크 <code>${esc(url.origin)}/?invite=${esc(code)}</code></div>
<div class="sub">만료 ${date(expiration * 1000)}</div><div class="actions">${btn(name, 'delete', '지우기', 'danger')}</div></li>`;
  });
  const message = url.searchParams.get('m');

  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>기기 관리</title><style>
:root{--bg:#f6f7f9;--card:#fff;--fg:#111;--muted:#777;--border:#ddd;--accent:#1E3A8A;--danger:#c62828}
@media (prefers-color-scheme:dark){:root{--bg:#111;--card:#1b1b1d;--fg:#eee;--muted:#999;--border:#333;--accent:#6b8cff;--danger:#ef6b6b}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}
main{max-width:560px;margin:0 auto;padding:16px}h1{font-size:22px}h2{font-size:16px;margin:24px 0 8px}
section{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:12px 16px}
ul{list-style:none;margin:0;padding:0}li{padding:12px 0;border-top:1px solid var(--border)}li:first-child{border-top:0}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.sub{color:var(--muted);font-size:13px;word-break:break-all}
.tag{font-size:12px;padding:1px 8px;border-radius:99px;background:var(--accent);color:#fff}.tag.me{background:var(--muted)}
.actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}form{margin:0;display:flex;gap:6px}
input{min-height:40px;padding:0 10px;border:1.5px solid var(--border);border-radius:8px;background:var(--bg);color:var(--fg);font-size:15px;min-width:0}
button{min-height:40px;padding:0 14px;border:1.5px solid var(--border);border-radius:8px;background:var(--card);color:var(--fg);font-size:14px}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff}button.danger{color:var(--danger)}
.msg{padding:10px 12px;border-radius:8px;background:var(--card);border:1px solid var(--accent);word-break:break-all}
.new{flex-wrap:wrap}.new input[name=label]{flex:1}label{display:flex;align-items:center;gap:4px;font-size:14px}
.empty{color:var(--muted)}code{font-size:14px}
a{color:var(--accent)}.back{display:inline-block;margin-top:16px}
</style></head><body><main><a class="back" href="/">← 앱으로 돌아가기</a><h1>기기 관리</h1>
${message ? `<p class="msg">${esc(message)}</p>` : ''}
<h2>초대 코드 만들기</h2><section><form method="post" class="new"><input name="label" placeholder="기기 이름 (예: 친구 아이폰)" required maxlength="30">
<label><input type="checkbox" name="admin" value="1">어드민</label><button name="action" value="invite" class="primary">만들기</button></form>
<p class="sub">코드는 24시간 안에 한 번만 쓸 수 있어요.</p></section>
<h2>안 쓴 초대 코드 ${invites.length}</h2><section>${inviteRows.length ? `<ul>${inviteRows.join('')}</ul>` : '<p class="empty">없어요</p>'}</section>
<h2>등록된 기기 ${devices.length}</h2><section><ul>${deviceRows.join('')}</ul></section>
<p class="sub">차단은 1분 안에 반영돼요. 지금 쓰는 기기는 여기서 바꿀 수 없어요.</p>
</main></body></html>`;
}
