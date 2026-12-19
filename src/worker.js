import QRCode from 'qrcode';
import {
  GIFFGAFF_CONFIG,
  GiffgaffError,
  autoCaptureOAuthCodeWithCookie,
  createPkceSession,
  exchangeCodeForToken,
  getDownloadableESims,
  getESimDownloadToken,
  getLondonServiceStatus,
  getMemberProfileAndSim,
  parseCallbackUrl,
  parseLpaString,
  reserveESim,
  sendSimSwapMfaChallenge,
  sendV4MfaChallenge,
  swapSim,
  validateMfaCode,
  waitAndGetESimDownloadToken,
} from './giffgaff.js';

const SESSION_COOKIE = 'gg_esim_session';

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
};

function parseCookies(cookieHeader) {
  const map = {};
  for (const part of String(cookieHeader || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) {
      map[part.slice(0, eq).trim()] = decodeURIComponent(part.slice(eq + 1).trim());
    }
  }
  return map;
}

function loadSession(request) {
  const cookies = parseCookies(request.headers.get('cookie'));
  const raw = cookies[SESSION_COOKIE];
  if (!raw) return {};
  try {
    return JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    return {};
  }
}

function makeSessionCookie(session, isHttps) {
  const slim = {
    codeVerifier: session.codeVerifier || '',
    pkceState: session.pkceState || '',
    accessToken: session.accessToken || '',
    member: session.member || null,
    mfaRef: session.mfaRef || '',
    mfaSignature: session.mfaSignature || '',
  };
  const val = Buffer.from(JSON.stringify(slim), 'utf8').toString('base64url');
  const flags = [`${SESSION_COOKIE}=${val}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=3600'];
  if (isHttps) flags.push('Secure');
  return flags.join('; ');
}

function clearSessionCookie(isHttps) {
  const flags = [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0'];
  if (isHttps) flags.push('Secure');
  return flags.join('; ');
}

function withSecurityHeaders(response) {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

export function extractCookieHeader(rawInput) {
  let text = String(rawInput || '').trim();
  if (!text) return '';
  // Support pasting a cURL command copied from Chrome DevTools
  const curlCookie =
    text.match(/(?:-H|--header)\s+['"]cookie:\s*([^'"]+)['"]/i) ||
    text.match(/(?:-b|--cookie)\s+['"]([^'"]+)['"]/i);
  if (curlCookie) return curlCookie[1].trim();
  // Support pasting raw "Cookie: a=1; b=2" header line
  text = text.replace(/^cookie\s*:\s*/i, '').trim();
  return text;
}

export function extractAccessToken(rawInput) {
  let text = String(rawInput || '').trim();
  if (!text) return '';
  if (text.startsWith('{')) {
    try {
      const obj = JSON.parse(text);
      if (typeof obj.access_token === 'string') text = obj.access_token.trim();
      else if (typeof obj.accessToken === 'string') text = obj.accessToken.trim();
    } catch {}
  }
  const authMatch = text.match(/authorization\s*:\s*bearer\s+([^\s'"`]+)/i);
  if (authMatch) return authMatch[1].trim();
  return text.replace(/^['"]|['"]$/g, '').replace(/^Bearer\s+/i, '').trim();
}

async function buildQrPayload(lpaString) {
  const parsed = parseLpaString(lpaString);
  const svg = await QRCode.toString(parsed.raw, {
    type: 'svg',
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 360,
    color: { dark: '#0f172a', light: '#ffffff' },
  });
  const qrDataUrl = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
  return {
    lpaString: parsed.raw,
    smdpAddress: parsed.smdpAddress,
    matchingId: parsed.matchingId,
    qrDataUrl,
  };
}

function buildStateSummary(session, env, extra = {}) {
  return {
    serviceTime: getLondonServiceStatus(),
    hasClientSecret: Boolean(env?.GIFFGAFF_CLIENT_SECRET),
    isLoggedIn: Boolean(session.accessToken),
    hasMfaRef: Boolean(session.mfaRef),
    isMfaVerified: Boolean(session.mfaSignature),
    member: session.member || null,
    downloadableESims: extra.downloadableESims || [],
    esim: extra.esim || null,
  };
}

export async function handleWorkerRequest(request, env, fetchImpl = fetch) {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const isHttps = url.protocol === 'https:';

  if (!pathname.startsWith('/api/')) {
    const assetResp = await env.ASSETS.fetch(request);
    return withSecurityHeaders(assetResp);
  }

  // Same-origin CSRF guard for state-mutating API endpoints
  if (request.method === 'POST') {
    const origin = request.headers.get('origin');
    const secFetchSite = request.headers.get('sec-fetch-site');
    if ((origin && origin !== url.origin) || secFetchSite === 'cross-site') {
      return jsonResponse({ ok: false, error: '非法跨站请求' }, 403);
    }
  }

  const session = loadSession(request);
  const clientId = env?.GIFFGAFF_CLIENT_ID || GIFFGAFF_CONFIG.defaultClientId;
  const clientSecret = env?.GIFFGAFF_CLIENT_SECRET || '';
  const redirectUri = env?.GIFFGAFF_REDIRECT_URI || GIFFGAFF_CONFIG.defaultRedirectUri;

  const respond = (payload, status = 200) =>
    jsonResponse(payload, status, { 'Set-Cookie': makeSessionCookie(session, isHttps) });

  async function refreshMember() {
    const profileData = await getMemberProfileAndSim(session.accessToken, fetchImpl);
    session.member = {
      id: profileData?.memberProfile?.id || '',
      memberName: profileData?.memberProfile?.memberName || '',
      phoneNumber: profileData?.sim?.phoneNumber || '',
      simStatus: profileData?.sim?.status || '',
    };
    let downloadableESims = [];
    try {
      downloadableESims = await getDownloadableESims(session.accessToken, fetchImpl);
    } catch {
      downloadableESims = [];
    }
    return downloadableESims;
  }

  try {
    if (request.method === 'GET' && pathname === '/api/status') {
      let downloadableESims = [];
      if (session.accessToken && session.member) {
        try {
          downloadableESims = await getDownloadableESims(session.accessToken, fetchImpl);
        } catch {}
      }
      return jsonResponse(buildStateSummary(session, env, { downloadableESims }));
    }

    if (request.method === 'POST' && pathname === '/api/reset') {
      for (const k of Object.keys(session)) delete session[k];
      return jsonResponse(
        { ok: true, state: buildStateSummary(session, env) },
        200,
        { 'Set-Cookie': clearSessionCookie(isHttps) }
      );
    }

    const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};

    if (request.method === 'POST' && pathname === '/api/oauth/start') {
      const pkce = createPkceSession({ clientId, redirectUri });
      session.codeVerifier = pkce.codeVerifier;
      session.pkceState = pkce.state;
      return respond({
        ok: true,
        authUrl: pkce.authUrl,
        state: pkce.state,
        hasClientSecret: Boolean(clientSecret),
      });
    }

    if (request.method === 'POST' && pathname === '/api/oauth/auto-cookie') {
      const cookie = extractCookieHeader(body.cookie);
      if (!cookie) throw new GiffgaffError('请粘贴已登录 Giffgaff 的 Cookie 或 cURL 命令', 400);
      const pkce = createPkceSession({ clientId, redirectUri });
      const { code } = await autoCaptureOAuthCodeWithCookie(pkce.authUrl, cookie, fetchImpl);
      const tokenData = await exchangeCodeForToken(
        {
          code,
          codeVerifier: pkce.codeVerifier,
          clientId,
          clientSecret,
          redirectUri,
        },
        fetchImpl
      );
      session.accessToken = tokenData.access_token;
      session.mfaRef = '';
      session.mfaSignature = '';
      const downloadableESims = await refreshMember();
      return respond({ ok: true, state: buildStateSummary(session, env, { downloadableESims }) });
    }

    if (request.method === 'POST' && pathname === '/api/oauth/callback') {
      const { code } = parseCallbackUrl(body.callbackUrl);
      if (!session.codeVerifier) {
        throw new GiffgaffError('未找到 PKCE 会话，请重新点击「打开 Giffgaff 授权页」', 400);
      }
      const tokenData = await exchangeCodeForToken(
        {
          code,
          codeVerifier: session.codeVerifier,
          clientId,
          clientSecret,
          redirectUri,
        },
        fetchImpl
      );
      session.accessToken = tokenData.access_token;
      session.mfaRef = '';
      session.mfaSignature = '';
      const downloadableESims = await refreshMember();
      return respond({ ok: true, state: buildStateSummary(session, env, { downloadableESims }) });
    }

    if (request.method === 'POST' && pathname === '/api/auth/token') {
      const rawToken = extractAccessToken(body.accessToken);
      if (rawToken.length < 20) throw new GiffgaffError('请输入有效的 Access Token', 400);
      session.accessToken = rawToken;
      session.mfaRef = '';
      session.mfaSignature = '';
      const downloadableESims = await refreshMember();
      return respond({ ok: true, state: buildStateSummary(session, env, { downloadableESims }) });
    }

    if (request.method === 'POST' && pathname === '/api/mfa/challenge') {
      const mode = body.mode || 'simSwap';
      const challenge =
        mode === 'simSwap'
          ? await sendSimSwapMfaChallenge(session.accessToken, fetchImpl)
          : await sendV4MfaChallenge(session.accessToken, mode === 'sms' ? 'TEXT' : 'EMAIL', fetchImpl);
      session.mfaRef = challenge.ref;
      session.mfaSignature = '';
      return respond({ ok: true, state: buildStateSummary(session, env) });
    }

    if (request.method === 'POST' && pathname === '/api/mfa/validate') {
      const cleanedCode = String(body.code || '').replace(/[\s-]+/g, '');
      const result = await validateMfaCode(session.accessToken, session.mfaRef, cleanedCode, fetchImpl);
      session.mfaSignature = result.signature;
      return respond({ ok: true, state: buildStateSummary(session, env) });
    }

    if (request.method === 'POST' && pathname === '/api/esim/direct-fetch') {
      const list = await getDownloadableESims(session.accessToken, fetchImpl);
      if (!list.length) {
        throw new GiffgaffError('当前账号下暂无可直接下载的 eSIM', 404);
      }
      const targetSsn = body.ssn || list[0].ssn;
      const token = await getESimDownloadToken(session.accessToken, targetSsn, session.mfaSignature, fetchImpl);
      const qr = await buildQrPayload(token.lpaString);
      const esim = { ssn: targetSsn, activationCode: '', ...qr };
      return respond({
        ok: true,
        esim,
        state: buildStateSummary(session, env, { downloadableESims: list, esim }),
      });
    }

    if (request.method === 'POST' && pathname === '/api/esim/convert') {
      if (!body.confirmed) throw new GiffgaffError('请先勾选确认提示', 400);
      if (!session.member?.id) await refreshMember();
      if (!session.mfaSignature || !session.mfaRef) {
        throw new GiffgaffError('请先完成第 2 步验证码校验', 400);
      }
      const reserved = await reserveESim(session.accessToken, session.member.id, session.mfaSignature, fetchImpl);
      const swapped = await swapSim(
        session.accessToken,
        {
          activationCode: reserved.esim.activationCode,
          mfaSignature: session.mfaSignature,
          mfaRef: session.mfaRef,
        },
        fetchImpl
      );
      const newSsn = swapped.new.ssn;
      const token = await waitAndGetESimDownloadToken(
        session.accessToken,
        newSsn,
        session.mfaSignature,
        undefined,
        fetchImpl
      );
      const qr = await buildQrPayload(token.lpaString);
      const esim = {
        ssn: newSsn,
        activationCode: swapped.new.activationCode || reserved.esim.activationCode,
        ...qr,
      };
      return respond({ ok: true, esim, state: buildStateSummary(session, env, { esim }) });
    }

    if (request.method === 'POST' && pathname === '/api/qr') {
      const lpa = String(body.lpaString || '').trim();
      if (!lpa) throw new GiffgaffError('请输入 LPA 字符串', 400);
      const qr = await buildQrPayload(lpa);
      return jsonResponse({ ok: true, ...qr });
    }

    return jsonResponse({ ok: false, error: '接口不存在' }, 404);
  } catch (err) {
    const status = err instanceof GiffgaffError ? err.statusCode : 500;
    return jsonResponse({ ok: false, error: err.message || '服务器内部错误' }, status);
  }
}

export default {
  async fetch(request, env) {
    return handleWorkerRequest(request, env);
  },
};
