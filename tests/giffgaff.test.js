import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  autoCaptureOAuthCodeWithCookie,
  createPkceSession,
  getLondonServiceStatus,
  parseCallbackUrl,
  parseLpaString,
} from '../src/giffgaff.js';
import { createAppServer } from '../src/server.js';
import { extractAccessToken, extractCookieHeader, handleWorkerRequest } from '../src/worker.js';

test('getLondonServiceStatus accurately evaluates UK 04:30-21:30 window', () => {
  // 2026-12-19 06:00 UTC == 06:00 GMT (inside window)
  const inside = getLondonServiceStatus(new Date('2026-12-19T06:00:00Z'));
  assert.equal(inside.isAvailable, true);
  assert.equal(inside.londonTime, '06:00');

  // 2026-12-19 22:15 UTC == 22:15 GMT (outside window)
  const outside = getLondonServiceStatus(new Date('2026-12-19T22:15:00Z'));
  assert.equal(outside.isAvailable, false);
  assert.equal(outside.londonTime, '22:15');
});

test('createPkceSession generates valid PKCE authorize URL', () => {
  const session = createPkceSession();
  assert.ok(session.codeVerifier.length >= 43);
  assert.ok(session.codeChallenge.length >= 43);
  assert.ok(session.authUrl.startsWith('https://id.giffgaff.com/auth/oauth/authorize?'));
  assert.match(session.authUrl, /code_challenge_method=S256/);
});

test('parseCallbackUrl extracts code and state from raw Console error log', () => {
  const log =
    "Failed to launch 'giffgaff://auth/callback/?code=abc123XYZ&state=st_9988' because the scheme does not have a registered handler.";
  const parsed = parseCallbackUrl(log);
  assert.equal(parsed.code, 'abc123XYZ');
  assert.equal(parsed.state, 'st_9988');
});

test('parseLpaString splits SM-DP+ and Matching ID', () => {
  const parsed = parseLpaString('LPA:1$rsp.truphone.com$MATCH-12345');
  assert.equal(parsed.smdpAddress, 'rsp.truphone.com');
  assert.equal(parsed.matchingId, 'MATCH-12345');
});

test('autoCaptureOAuthCodeWithCookie intercepts 303 giffgaff:// redirect', async () => {
  const mockFetch = async () => ({
    status: 303,
    headers: new Headers({
      location: 'giffgaff://auth/callback/?code=auto_code_01&state=s1',
    }),
  });
  const result = await autoCaptureOAuthCodeWithCookie(
    'https://id.giffgaff.com/auth/oauth/authorize?state=s1',
    'session=abc',
    mockFetch
  );
  assert.equal(result.code, 'auto_code_01');
  assert.equal(result.state, 's1');
});

test('server API full flow (token login -> MFA -> convert -> local QR)', async () => {
  const mockFetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {};

    if (url.includes('/v4/mfa/validation')) {
      return new Response(JSON.stringify({ signature: 'mfa_sig_ok' }), { status: 200 });
    }

    if (url.includes('/gateway/graphql')) {
      if (body.operationName === 'getMemberProfileAndSim') {
        return new Response(
          JSON.stringify({
            data: {
              memberProfile: { id: 'mem_001', memberName: 'testuser' },
              sim: { phoneNumber: '447123456789', status: 'ACTIVE' },
            },
          }),
          { status: 200 }
        );
      }
      if (body.operationName === 'getESims') {
        return new Response(JSON.stringify({ data: { eSims: [] } }), { status: 200 });
      }
      if (body.operationName === 'simSwapMfaChallenge') {
        return new Response(
          JSON.stringify({
            data: {
              simSwapMfaChallenge: {
                ref: 'ref_1234567890',
                methods: [{ channel: 'TEXT', value: '***789' }],
              },
            },
          }),
          { status: 200 }
        );
      }
      if (body.operationName === 'reserveESim') {
        return new Response(
          JSON.stringify({
            data: {
              reserveESim: {
                id: 'res_1',
                status: 'RESERVED',
                esim: { ssn: 'SSN_NEW_01', activationCode: 'ACT_CODE_01', deliveryStatus: 'RESERVED' },
              },
            },
          }),
          { status: 200 }
        );
      }
      if (body.operationName === 'SwapSim') {
        assert.equal(body.mfaRef, 'ref_1234567890');
        return new Response(
          JSON.stringify({
            data: {
              swapSim: {
                old: { ssn: 'SSN_OLD_01', activationCode: 'OLD' },
                new: { ssn: 'SSN_NEW_01', activationCode: 'ACT_CODE_01' },
              },
            },
          }),
          { status: 200 }
        );
      }
      if (body.operationName === 'eSimDownloadToken') {
        return new Response(
          JSON.stringify({
            data: {
              eSimDownloadToken: {
                id: 'tok_1',
                host: 'rsp.truphone.com',
                matchingId: 'MATCH-999',
                lpaString: 'LPA:1$rsp.truphone.com$MATCH-999',
              },
            },
          }),
          { status: 200 }
        );
      }
    }

    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  const server = createAppServer({ fetchImpl: mockFetch });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Offline QR test
    const qrRes = await fetch(`${base}/api/qr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lpaString: 'LPA:1$rsp.truphone.com$TEST123' }),
    }).then((r) => r.json());
    assert.equal(qrRes.ok, true);
    assert.ok(qrRes.qrDataUrl.startsWith('data:image/png;base64,'));
    assert.equal(qrRes.smdpAddress, 'rsp.truphone.com');

    // 2. Token login
    const loginRes = await fetch(`${base}/api/auth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken: 'eyJhbGciOiJIUzI1NiJ9.mocktokenvalue1234567890' }),
    }).then((r) => r.json());
    assert.equal(loginRes.ok, true);
    assert.equal(loginRes.state.member.memberName, 'testuser');

    // 3. MFA challenge & validate
    const mfaStart = await fetch(`${base}/api/mfa/challenge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'simSwap' }),
    }).then((r) => r.json());
    assert.equal(mfaStart.ok, true);

    const mfaVal = await fetch(`${base}/api/mfa/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '123456' }),
    }).then((r) => r.json());
    assert.equal(mfaVal.ok, true);
    assert.equal(mfaVal.state.isMfaVerified, true);

    // 4. Safety checkbox required
    const blocked = await fetch(`${base}/api/esim/convert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmed: false }),
    });
    assert.equal(blocked.status, 400);
  } finally {
    server.close();
  }
});

test('Worker parses cURL cookies & Bearer JSON tokens, blocks cross-origin POST, sets Secure Strict cookie, and serves strict CSP HTML', async () => {
  assert.equal(
    extractCookieHeader("curl 'https://www.giffgaff.com/dashboard' -H 'cookie: sid=abc; foo=bar'"),
    'sid=abc; foo=bar'
  );
  assert.equal(extractCookieHeader('Cookie: sid=xyz'), 'sid=xyz');
  assert.equal(extractAccessToken('Authorization: Bearer eyJ12345678901234567890'), 'eyJ12345678901234567890');
  assert.equal(
    extractAccessToken(JSON.stringify({ access_token: 'eyJ99999999999999999999' })),
    'eyJ99999999999999999999'
  );

  const env = {
    ASSETS: {
      fetch: async () => new Response('<html>ok</html>', { headers: { 'Content-Type': 'text/html' } }),
    },
  };

  // Security headers on HTML
  const htmlResp = await handleWorkerRequest(new Request('https://ggesim.jasonselect.com/'), env);
  assert.equal(htmlResp.headers.get('x-frame-options'), 'DENY');
  assert.equal(htmlResp.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.match(htmlResp.headers.get('content-security-policy'), /default-src 'self'/);

  // Cross-origin POST blocked
  const csrfResp = await handleWorkerRequest(
    new Request('https://ggesim.jasonselect.com/api/qr', {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ lpaString: 'LPA:1$rsp.truphone.com$TEST' }),
    }),
    env
  );
  assert.equal(csrfResp.status, 403);

  // Same-origin offline QR works & returns SVG data URL
  const qrResp = await handleWorkerRequest(
    new Request('https://ggesim.jasonselect.com/api/qr', {
      method: 'POST',
      headers: { Origin: 'https://ggesim.jasonselect.com', 'Content-Type': 'application/json' },
      body: JSON.stringify({ lpaString: 'LPA:1$rsp.truphone.com$TEST' }),
    }),
    env
  );
  assert.equal(qrResp.status, 200);
  const qrData = await qrResp.json();
  assert.equal(qrData.ok, true);
  assert.match(qrData.qrDataUrl, /^data:image\/svg\+xml;base64,/);

  // Token login sets HttpOnly + SameSite=Strict + Secure cookie
  const mockFetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    if (body.operationName === 'getMemberProfileAndSim') {
      return new Response(
        JSON.stringify({
          data: {
            memberProfile: { id: 'm1', memberName: 'jason' },
            sim: { phoneNumber: '447700900123', status: 'ACTIVE' },
          },
        }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ data: { eSims: [] } }), { status: 200 });
  };
  const authResp = await handleWorkerRequest(
    new Request('https://ggesim.jasonselect.com/api/auth/token', {
      method: 'POST',
      headers: { Origin: 'https://ggesim.jasonselect.com', 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken: 'Bearer eyJhbGciOiJIUzI1NiJ9.worker-test-token-123456' }),
    }),
    env,
    mockFetch
  );
  assert.equal(authResp.status, 200);
  const setCookie = authResp.headers.get('set-cookie') || '';
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  assert.match(setCookie, /Secure/);

  // Public HTML strict CSP, zero Google Fonts & purchase link check
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /fonts\.googleapis\.com/i);
  assert.doesNotMatch(html, /<style\b/i);
  assert.doesNotMatch(html, /\sstyle=/i);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i);
  assert.match(html, /https:\/\/giffgaff\.jasonselect\.com\//);
});
