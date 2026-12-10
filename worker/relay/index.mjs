// 워커(src/index.js)와 휘닉스 사이의 중계. AWS Lambda 서울 리전에서 Function URL로 돈다.
// 휘닉스가 Cloudflare에서 오는 연결에 응답하지 않아서(2026-12 실측, 해외·Cloudflare IP 차단으로 보임) 한국 IP를 빌린다.
// 경로 허용, 기기 확인, 요청 제한, 기록은 워커가 하고, 여기는 워커가 보낸 요청인지만 확인해서 그대로 전달한다.
import { timingSafeEqual } from 'node:crypto';

const ORIGIN = 'https://phoenixhnr.co.kr';

const fromWorker = (got) => {
  const want = Buffer.from(process.env.RELAY_SECRET || '');
  const have = Buffer.from(got || '');
  return want.length > 0 && have.length === want.length && timingSafeEqual(have, want);
};

export const handler = async (event) => {
  if (!fromWorker(event.headers['x-relay-secret'])) return { statusCode: 403, body: 'forbidden' };

  const headers = {};
  for (const name of ['user-agent', 'content-type']) if (event.headers[name]) headers[name] = event.headers[name];
  // Function URL은 요청의 Cookie 헤더를 headers가 아니라 cookies 배열로 넘긴다.
  if (event.cookies?.length) headers.cookie = event.cookies.join('; ');
  const method = event.requestContext.http.method;
  const body = event.body && (event.isBase64Encoded ? Buffer.from(event.body, 'base64') : event.body);

  const upstream = await fetch(ORIGIN + event.rawPath + (event.rawQueryString ? `?${event.rawQueryString}` : ''), {
    method,
    headers,
    body: method === 'GET' ? undefined : body,
    redirect: 'manual',
  });
  const out = { 'content-type': upstream.headers.get('content-type') || 'text/plain' };
  const location = upstream.headers.get('location');
  if (location) out.location = location;
  return {
    statusCode: upstream.status,
    headers: out,
    // Set-Cookie가 여러 개라 cookies 배열로 돌려줘야 각각 따로 붙는다.
    cookies: upstream.headers.getSetCookie(),
    body: Buffer.from(await upstream.arrayBuffer()).toString('base64'),
    isBase64Encoded: true,
  };
};
