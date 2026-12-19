import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { loadEnvFile } from './env.js';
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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');

loadEnvFile(path.join(PROJECT_ROOT, '.env'));

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function createEmptySession() {
  return {
    pkceSessions: new Map(), // state -> { codeVerifier, authUrl, createdAt }
    lastPkceState: null,
    accessToken: '',
    refreshToken: '',
    member: null, // { id, memberName, phoneNumber, simStatus }
    downloadableESims: [],
    mfaRef: '',
    mfaSignature: '',
    mfaMethods: [],
    esim: null, // { ssn, activationCode, lpaString, parsedLpa, qrDataUrl }
  };
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 1024 * 256) {
      throw new GiffgaffError('请求体过大', 413);
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new GiffgaffError('无效的 JSON 请求体', 400);
  }
}

async function buildQrPayload(lpaString) {
  const parsed = parseLpaString(lpaString);
  const qrDataUrl = await QRCode.toDataURL(parsed.raw, {
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 320,
    color: { dark: '#111827', light: '#ffffff' },
  });
  return {
    lpaString: parsed.raw,
    smdpAddress: parsed.smdpAddress,
    matchingId: parsed.matchingId,
    qrDataUrl,
  };
}

export function createAppServer({ fetchImpl = fetch } = {}) {
  let session = createEmptySession();

  function getSessionSummary() {
    return {
      serviceTime: getLondonServiceStatus(),
      hasClientSecret: Boolean(process.env.GIFFGAFF_CLIENT_SECRET),
      isLoggedIn: Boolean(session.accessToken),
      hasMfaRef: Boolean(session.mfaRef),
      isMfaVerified: Boolean(session.mfaSignature),
      member: session.member,
      downloadableESims: session.downloadableESims,
      esim: session.esim,
    };
  }

  async function refreshMemberData() {
    const profileData = await getMemberProfileAndSim(session.accessToken, fetchImpl);
    session.member = {
      id: profileData?.memberProfile?.id || '',
      memberName: profileData?.memberProfile?.memberName || '',
      phoneNumber: profileData?.sim?.phoneNumber || '',
      simStatus: profileData?.sim?.status || '',
    };
    try {
      session.downloadableESims = await getDownloadableESims(session.accessToken, fetchImpl);
    } catch {
      session.downloadableESims = [];
    }
    return {
      member: session.member,
      downloadableESims: session.downloadableESims,
    };
  }

  function resolvePkceVerifier(state) {
    if (state && session.pkceSessions.has(state)) {
      return session.pkceSessions.get(state).codeVerifier;
    }
    if (session.lastPkceState && session.pkceSessions.has(session.lastPkceState)) {
      return session.pkceSessions.get(session.lastPkceState).codeVerifier;
    }
    throw new GiffgaffError('未找到对应的 PKCE 会话，请重新点击「发起 OAuth 登录」', 400);
  }

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    try {
      // API 路由
      if (pathname.startsWith('/api/')) {
        if (req.method === 'GET' && pathname === '/api/status') {
          return sendJson(res, 200, getSessionSummary());
        }

        if (req.method === 'POST' && pathname === '/api/reset') {
          session = createEmptySession();
          return sendJson(res, 200, { ok: true, state: getSessionSummary() });
        }

        if (req.method === 'POST' && pathname === '/api/oauth/start') {
          const pkce = createPkceSession({
            clientId: process.env.GIFFGAFF_CLIENT_ID || GIFFGAFF_CONFIG.defaultClientId,
            redirectUri: process.env.GIFFGAFF_REDIRECT_URI || GIFFGAFF_CONFIG.defaultRedirectUri,
          });
          session.pkceSessions.set(pkce.state, pkce);
          session.lastPkceState = pkce.state;
          return sendJson(res, 200, {
            ok: true,
            authUrl: pkce.authUrl,
            state: pkce.state,
            hasClientSecret: Boolean(process.env.GIFFGAFF_CLIENT_SECRET),
          });
        }

        if (req.method === 'POST' && pathname === '/api/oauth/auto-cookie') {
          const body = await readJsonBody(req);
          const cookie = String(body.cookie || '').trim();
          if (!cookie) {
            throw new GiffgaffError('请粘贴已登录 Giffgaff 的 Cookie', 400);
          }
          const pkce = createPkceSession({
            clientId: process.env.GIFFGAFF_CLIENT_ID || GIFFGAFF_CONFIG.defaultClientId,
            redirectUri: process.env.GIFFGAFF_REDIRECT_URI || GIFFGAFF_CONFIG.defaultRedirectUri,
          });
          session.pkceSessions.set(pkce.state, pkce);
          session.lastPkceState = pkce.state;

          const { code, state } = await autoCaptureOAuthCodeWithCookie(pkce.authUrl, cookie, fetchImpl);
          const verifier = resolvePkceVerifier(state || pkce.state);
          const tokenData = await exchangeCodeForToken(
            { code, codeVerifier: verifier },
            fetchImpl
          );
          session.accessToken = tokenData.access_token;
          session.refreshToken = tokenData.refresh_token || '';
          session.pkceSessions.delete(pkce.state);

          await refreshMemberData();
          return sendJson(res, 200, { ok: true, state: getSessionSummary() });
        }

        if (req.method === 'POST' && pathname === '/api/oauth/callback') {
          const body = await readJsonBody(req);
          const { code, state } = parseCallbackUrl(body.callbackUrl);
          const verifier = resolvePkceVerifier(state);
          const tokenData = await exchangeCodeForToken(
            { code, codeVerifier: verifier },
            fetchImpl
          );
          session.accessToken = tokenData.access_token;
          session.refreshToken = tokenData.refresh_token || '';
          if (state) session.pkceSessions.delete(state);

          await refreshMemberData();
          return sendJson(res, 200, { ok: true, state: getSessionSummary() });
        }

        if (req.method === 'POST' && pathname === '/api/auth/token') {
          const body = await readJsonBody(req);
          const rawToken = String(body.accessToken || '').trim().replace(/^Bearer\s+/i, '');
          if (rawToken.length < 20) {
            throw new GiffgaffError('请输入有效的 Access Token', 400);
          }
          session.accessToken = rawToken;
          await refreshMemberData();
          return sendJson(res, 200, { ok: true, state: getSessionSummary() });
        }

        if (req.method === 'GET' && pathname === '/api/member') {
          await refreshMemberData();
          return sendJson(res, 200, { ok: true, state: getSessionSummary() });
        }

        if (req.method === 'POST' && pathname === '/api/mfa/challenge') {
          const body = await readJsonBody(req);
          const mode = body.mode || 'simSwap';
          let challenge;
          if (mode === 'simSwap') {
            challenge = await sendSimSwapMfaChallenge(session.accessToken, fetchImpl);
            session.mfaRef = challenge.ref;
            session.mfaMethods = challenge.methods || [];
          } else {
            const channel = mode === 'sms' ? 'TEXT' : 'EMAIL';
            challenge = await sendV4MfaChallenge(session.accessToken, channel, fetchImpl);
            session.mfaRef = challenge.ref;
            session.mfaMethods = [{ channel, value: '' }];
          }
          session.mfaSignature = '';
          return sendJson(res, 200, {
            ok: true,
            methods: session.mfaMethods,
            state: getSessionSummary(),
          });
        }

        if (req.method === 'POST' && pathname === '/api/mfa/validate') {
          const body = await readJsonBody(req);
          const result = await validateMfaCode(
            session.accessToken,
            session.mfaRef,
            body.code,
            fetchImpl
          );
          session.mfaSignature = result.signature;
          return sendJson(res, 200, { ok: true, state: getSessionSummary() });
        }

        if (req.method === 'POST' && pathname === '/api/esim/direct-fetch') {
          const body = await readJsonBody(req);
          const list = await getDownloadableESims(session.accessToken, fetchImpl);
          session.downloadableESims = list;
          if (!list.length) {
            throw new GiffgaffError('当前账号下暂无可直接下载的 eSIM，请走下方「转换 / 换设备」流程', 404);
          }
          const targetSsn = body.ssn || list[0].ssn;
          const token = await getESimDownloadToken(
            session.accessToken,
            targetSsn,
            session.mfaSignature,
            fetchImpl
          );
          const qr = await buildQrPayload(token.lpaString);
          session.esim = {
            ssn: targetSsn,
            activationCode: '',
            ...qr,
          };
          return sendJson(res, 200, { ok: true, esim: session.esim, state: getSessionSummary() });
        }

        if (req.method === 'POST' && pathname === '/api/esim/convert') {
          const body = await readJsonBody(req);
          if (!body.confirmed) {
            throw new GiffgaffError('请先勾选确认提示：切换 eSIM 后原 SIM 卡将失效', 400);
          }
          if (!session.member?.id) {
            await refreshMemberData();
          }
          if (!session.mfaSignature || !session.mfaRef) {
            throw new GiffgaffError('请先完成第 2 步验证码校验', 400);
          }

          const reserved = await reserveESim(
            session.accessToken,
            session.member.id,
            session.mfaSignature,
            fetchImpl
          );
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
            {},
            fetchImpl
          );
          const qr = await buildQrPayload(token.lpaString);
          session.esim = {
            ssn: newSsn,
            activationCode: swapped.new.activationCode || reserved.esim.activationCode,
            ...qr,
          };
          return sendJson(res, 200, { ok: true, esim: session.esim, state: getSessionSummary() });
        }

        if (req.method === 'POST' && pathname === '/api/qr') {
          const body = await readJsonBody(req);
          const lpa = String(body.lpaString || '').trim();
          if (!lpa) throw new GiffgaffError('请输入 LPA 字符串', 400);
          const qr = await buildQrPayload(lpa);
          return sendJson(res, 200, { ok: true, ...qr });
        }

        return sendJson(res, 404, { ok: false, error: '接口不存在' });
      }

      // 静态文件路由（安全防目录穿越）
      const relPath = pathname === '/' ? '/index.html' : pathname;
      const safePath = path.normalize(path.join(PUBLIC_DIR, relPath));
      if (!safePath.startsWith(PUBLIC_DIR) || !fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }

      const ext = path.extname(safePath);
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(safePath).pipe(res);
    } catch (err) {
      const status = err instanceof GiffgaffError ? err.statusCode : 500;
      sendJson(res, status, {
        ok: false,
        error: err.message || '服务器内部错误',
        details: err instanceof GiffgaffError ? err.details : undefined,
      });
    }
  });

  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const port = Number(process.env.PORT || 8765);
  const server = createAppServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`\n✅ Giffgaff eSIM 本地极简转码工具已启动`);
    console.log(`👉 请在浏览器打开: http://127.0.0.1:${port}\n`);
  });
}
