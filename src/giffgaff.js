import crypto from 'node:crypto';

export const GIFFGAFF_CONFIG = {
  defaultClientId: '4a05bf219b3985647d9b9a3ba610a9ce',
  defaultRedirectUri: 'giffgaff://auth/callback/',
  authUrl: 'https://id.giffgaff.com/auth/oauth/authorize',
  tokenUrl: 'https://id.giffgaff.com/auth/oauth/token',
  mfaChallengeUrl: 'https://id.giffgaff.com/v4/mfa/challenge/me',
  mfaValidationUrl: 'https://id.giffgaff.com/v4/mfa/validation',
  graphqlUrl: 'https://publicapi.giffgaff.com/gateway/graphql',
  scope: 'read',
  userAgent: 'giffgaff/1332 CFNetwork/1568.300.101 Darwin/24.2.0',
};

export const GRAPHQL_QUERIES = {
  getMemberProfileAndSim: `query getMemberProfileAndSim {
    memberProfile {
      id
      memberName
      __typename
    }
    sim {
      phoneNumber
      status
      __typename
    }
  }`,

  getESims: `query getESims($deliveryStatus: ESimDeliveryStatus!) {
    eSims(deliveryStatus: $deliveryStatus) {
      ssn
      __typename
    }
  }`,

  simSwapMfaChallenge: `mutation simSwapMfaChallenge {
    simSwapMfaChallenge {
      ref
      methods {
        value
        channel
        __typename
      }
      __typename
    }
  }`,

  reserveESim: `mutation reserveESim($input: ESimReservationInput!) {
    reserveESim: reserveESim(input: $input) {
      id
      memberId
      reservationStartDate
      reservationEndDate
      status
      esim {
        ssn
        activationCode
        deliveryStatus
        associatedMemberId
        __typename
      }
      __typename
    }
  }`,

  swapSim: `mutation SwapSim($activationCode: String!, $mfaSignature: String!, $mfaRef: String!) {
    swapSim(activationCode: $activationCode, mfaSignature: $mfaSignature, mfaRef: $mfaRef) {
      old {
        ssn
        activationCode
        __typename
      }
      new {
        ssn
        activationCode
        __typename
      }
      __typename
    }
  }`,

  eSimDownloadToken: `query eSimDownloadToken($ssn: String!) {
    eSimDownloadToken(ssn: $ssn) {
      id
      host
      matchingId
      lpaString
      __typename
    }
  }`,
};

export class GiffgaffError extends Error {
  constructor(message, statusCode = 500, details = null) {
    super(message);
    this.name = 'GiffgaffError';
    this.statusCode = statusCode;
    this.details = details;
  }
}

/**
 * 检查当前英国时间（Europe/London）是否在 Giffgaff 允许的 eSIM 服务时间段内（04:30 - 21:30）
 */
export function getLondonServiceStatus(now = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = formatter.formatToParts(now);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  const totalMinutes = hour * 60 + minute;
  const openMinutes = 4 * 60 + 30;
  const closeMinutes = 21 * 60 + 30;
  const isAvailable = totalMinutes >= openMinutes && totalMinutes <= closeMinutes;
  const londonTime = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

  return {
    londonTime,
    window: '04:30 - 21:30 (UK)',
    isAvailable,
  };
}

function toBase64Url(buffer) {
  return buffer
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

/**
 * 生成 OAuth 2.0 PKCE 会话参数与授权链接
 */
export function createPkceSession({
  clientId = GIFFGAFF_CONFIG.defaultClientId,
  redirectUri = GIFFGAFF_CONFIG.defaultRedirectUri,
} = {}) {
  const codeVerifier = toBase64Url(crypto.randomBytes(32));
  const codeChallenge = toBase64Url(crypto.createHash('sha256').update(codeVerifier).digest());
  const state = toBase64Url(crypto.randomBytes(16));

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: GIFFGAFF_CONFIG.scope,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });

  return {
    codeVerifier,
    codeChallenge,
    state,
    authUrl: `${GIFFGAFF_CONFIG.authUrl}?${params.toString()}`,
    createdAt: Date.now(),
  };
}

/**
 * 解析 giffgaff://auth/callback/?code=...&state=... 或标准回调链接
 */
export function parseCallbackUrl(rawInput) {
  const text = String(rawInput || '').trim();
  if (!text) {
    throw new GiffgaffError('请输入回调 URL', 400);
  }

  // 允许用户直接粘贴整条控制台错误日志，自动提取 giffgaff://... 片段
  const embeddedMatch = text.match(/giffgaff:\/\/auth\/callback\/[^\s'"`]+/i);
  const candidate = embeddedMatch ? embeddedMatch[0] : text;

  const codeMatch = candidate.match(/[?&]code=([^&\s'"`]+)/);
  const stateMatch = candidate.match(/[?&]state=([^&\s'"`]+)/);

  const code = codeMatch ? decodeURIComponent(codeMatch[1]) : null;
  const state = stateMatch ? decodeURIComponent(stateMatch[1]) : null;

  if (!code) {
    throw new GiffgaffError(
      '未能从输入中解析出授权码 code，请确认复制了完整的 giffgaff://auth/callback/?code=... 链接',
      400
    );
  }

  return { code, state };
}

/**
 * 解析 LPA 字符串（LPA:1$<SM-DP+>$<MatchingID>）
 */
export function parseLpaString(lpaString) {
  const raw = String(lpaString || '').trim();
  const match = raw.match(/^LPA:1\$([^$]*)\$([^$]*)/i);
  return {
    raw,
    smdpAddress: match ? match[1] : '',
    matchingId: match ? match[2] : '',
  };
}

/**
 * 使用已登录的 Giffgaff Cookie 自动跟踪 OAuth 授权重定向并直接截获 giffgaff://auth/callback/?code=...
 * 让用户无需打开 F12 控制台手动复制回调链接
 */
export async function autoCaptureOAuthCodeWithCookie(authUrl, cookie, fetchImpl = fetch) {
  let currentUrl = authUrl;
  const maxHops = 6;

  for (let hop = 0; hop < maxHops; hop++) {
    const resp = await fetchImpl(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        Cookie: cookie,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36',
      },
    });

    const location = resp.headers.get('location');
    if (!location) {
      throw new GiffgaffError(
        'Cookie 未处于已登录状态或已过期（未触发 OAuth 回调重定向），请重新登录后复制 Cookie，或改用手动回调模式',
        401
      );
    }

    if (location.startsWith('giffgaff://')) {
      return parseCallbackUrl(location);
    }

    currentUrl = new URL(location, currentUrl).toString();
  }

  throw new GiffgaffError('OAuth 自动重定向次数过多，请改用手动复制回调链接模式', 502);
}

/**
 * 用 authorization code + code_verifier 换取 access_token
 */
export async function exchangeCodeForToken(
  {
    code,
    codeVerifier,
    clientId = process.env.GIFFGAFF_CLIENT_ID || GIFFGAFF_CONFIG.defaultClientId,
    clientSecret = process.env.GIFFGAFF_CLIENT_SECRET || '',
    redirectUri = process.env.GIFFGAFF_REDIRECT_URI || GIFFGAFF_CONFIG.defaultRedirectUri,
  },
  fetchImpl = fetch
) {
  if (!clientSecret) {
    throw new GiffgaffError(
      '服务端尚未配置 GIFFGAFF_CLIENT_SECRET，暂无法使用 OAuth 换票；请配置密钥或改用「Access Token 直连」模式。',
      500,
      { code: 'MISSING_CLIENT_SECRET' }
    );
  }

  const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    code_verifier: codeVerifier,
  });

  const resp = await fetchImpl(GIFFGAFF_CONFIG.tokenUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${basicAuth}`,
      'User-Agent': GIFFGAFF_CONFIG.userAgent,
    },
    body: form.toString(),
  });

  const text = await resp.text();
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }

  if (!resp.ok || !data.access_token) {
    throw new GiffgaffError(
      `Token 交换失败 (${resp.status}): ${data.error_description || data.error || text || '未知错误'}`,
      resp.status >= 400 ? resp.status : 502,
      data
    );
  }

  return data;
}

/**
 * 构建 Giffgaff App GraphQL 请求头
 */
function buildGraphqlHeaders({ accessToken, mfaSignature, mfaRef, needsAppHeaders, isSwap }) {
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${accessToken}`,
    Accept: '*/*',
    'User-Agent': GIFFGAFF_CONFIG.userAgent,
    Origin: 'https://publicapi.giffgaff.com',
    'Accept-Language': 'zh-CN,zh-Hans;q=0.9',
  };

  if (needsAppHeaders) {
    headers['x-gg-app-device-manufacturer'] = 'Apple';
    headers['x-gg-app-os'] = 'iOS';
    headers['x-gg-app-version'] = '17.46.11';
    headers['x-gg-app-build-number'] = '1332';
    headers['x-gg-app-os-version'] = '18.2';
    headers['apollographql-client-name'] = 'iOS 18.2';
    headers['apollographql-client-version'] = '17.46.11 1332';
    headers['x-gg-app-bundle-version'] = 'v0';
    headers['x-gg-app-device-model'] = 'iPhone SE';
    headers['x-gg-app-device-id'] = 'iPhone12,8';
    headers['x-request-id'] = crypto.randomUUID();
  }

  if (mfaSignature) {
    headers['X-MFA-Signature'] = mfaSignature;
    headers['x-mfa-signature'] = mfaSignature;
  }

  if (isSwap && mfaRef) {
    headers['X-GG-MFA-REF'] = mfaRef;
    headers['x-gg-mfa-ref'] = mfaRef;
  }

  return headers;
}

/**
 * 统一调用 Giffgaff GraphQL Gateway
 */
export async function callGraphQL(
  { accessToken, query, variables = {}, operationName = null, mfaSignature = '', mfaRef = '' },
  fetchImpl = fetch
) {
  if (!accessToken) {
    throw new GiffgaffError('缺少 Access Token，请先完成登录', 401);
  }

  const isSwap = /swapSim\s*\(/i.test(query) || /swapSim/i.test(operationName || '');
  const needsAppHeaders =
    isSwap ||
    /reserveESim|eSimDownloadToken|simSwapMfaChallenge|eSims\s*\(/i.test(query);

  if (isSwap && !mfaRef) {
    throw new GiffgaffError('swapSim 缺少 MFA Reference，请先完成验证码校验', 400);
  }

  const body = {
    query,
    variables: isSwap ? { ...variables, mfaRef } : variables,
    operationName,
    ...(mfaRef ? { mfaRef } : {}),
  };

  const maxRetries = isSwap ? 2 : 0;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, attempt * 1500));
    }

    const headers = buildGraphqlHeaders({
      accessToken,
      mfaSignature,
      mfaRef,
      needsAppHeaders,
      isSwap,
    });

    const resp = await fetchImpl(GIFFGAFF_CONFIG.graphqlUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });

    const text = await resp.text();
    let payload = null;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new GiffgaffError(`Giffgaff 接口返回非 JSON (${resp.status})`, resp.status || 502);
    }

    if (!resp.ok) {
      const msg = payload?.message || payload?.error_description || payload?.error || text;
      throw new GiffgaffError(`Giffgaff 接口错误 (${resp.status}): ${msg}`, resp.status, payload);
    }

    if (Array.isArray(payload?.errors) && payload.errors.length > 0) {
      const firstErr = payload.errors[0];
      const msg = firstErr?.message || firstErr?.error || JSON.stringify(firstErr);
      const isUpstream500 = /500|internal.?server.?error/i.test(msg);
      if (isUpstream500 && attempt < maxRetries) {
        continue;
      }
      throw new GiffgaffError(`Giffgaff 业务错误: ${msg}`, isUpstream500 ? 502 : 422, payload.errors);
    }

    return payload.data;
  }

  throw new GiffgaffError('Giffgaff 接口重试后仍失败，请稍后再试', 502);
}

export async function getMemberProfileAndSim(accessToken, fetchImpl = fetch) {
  return callGraphQL(
    {
      accessToken,
      query: GRAPHQL_QUERIES.getMemberProfileAndSim,
      operationName: 'getMemberProfileAndSim',
    },
    fetchImpl
  );
}

export async function getDownloadableESims(accessToken, fetchImpl = fetch) {
  const data = await callGraphQL(
    {
      accessToken,
      query: GRAPHQL_QUERIES.getESims,
      variables: { deliveryStatus: 'DOWNLOADABLE' },
      operationName: 'getESims',
    },
    fetchImpl
  );
  return data?.eSims || [];
}

export async function sendSimSwapMfaChallenge(accessToken, fetchImpl = fetch) {
  const data = await callGraphQL(
    {
      accessToken,
      query: GRAPHQL_QUERIES.simSwapMfaChallenge,
      variables: {},
      operationName: 'simSwapMfaChallenge',
    },
    fetchImpl
  );
  const challenge = data?.simSwapMfaChallenge;
  if (!challenge?.ref) {
    throw new GiffgaffError('发送 SIM 交换验证码失败，未返回验证引用 (ref)', 502);
  }
  return challenge;
}

export async function sendV4MfaChallenge(accessToken, channel = 'EMAIL', fetchImpl = fetch) {
  const preferredChannels = channel === 'TEXT' ? ['TEXT'] : ['EMAIL'];
  const resp = await fetchImpl(GIFFGAFF_CONFIG.mfaChallengeUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
      'User-Agent': GIFFGAFF_CONFIG.userAgent,
      'Accept-Language': 'zh-CN,zh-Hans;q=0.9',
    },
    body: JSON.stringify({
      source: 'esim',
      preferredChannels,
    }),
  });

  const text = await resp.text();
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }

  if (!resp.ok || !data.ref) {
    throw new GiffgaffError(
      `发送验证码失败 (${resp.status}): ${data.message || data.error || text}`,
      resp.status >= 400 ? resp.status : 502,
      data
    );
  }

  return data;
}

export async function validateMfaCode(accessToken, ref, code, fetchImpl = fetch) {
  if (!ref) throw new GiffgaffError('请先发送验证码', 400);
  if (!/^\d{6}$/.test(String(code || '').trim())) {
    throw new GiffgaffError('验证码应为 6 位数字', 400);
  }

  const resp = await fetchImpl(GIFFGAFF_CONFIG.mfaValidationUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
      'User-Agent': GIFFGAFF_CONFIG.userAgent,
      'Accept-Language': 'zh-CN,zh-Hans;q=0.9',
    },
    body: JSON.stringify({ ref, code: String(code).trim() }),
  });

  const text = await resp.text();
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }

  if (!resp.ok || !data.signature) {
    const rawError = data.error || data.message || data.error_description || text;
    const isExpired = /expired|invalid.*ref|ref.*invalid|not.?found/i.test(String(rawError));
    throw new GiffgaffError(
      isExpired ? '验证码会话已过期，请重新发送验证码' : `验证码校验失败: ${rawError}`,
      isExpired ? 410 : resp.status >= 400 ? resp.status : 400,
      data
    );
  }

  return data;
}

export async function reserveESim(accessToken, memberId, mfaSignature = '', fetchImpl = fetch) {
  const data = await callGraphQL(
    {
      accessToken,
      mfaSignature,
      query: GRAPHQL_QUERIES.reserveESim,
      variables: {
        input: {
          memberId,
          userIntent: 'SWITCH',
        },
      },
      operationName: 'reserveESim',
    },
    fetchImpl
  );
  if (!data?.reserveESim?.esim?.activationCode) {
    throw new GiffgaffError('预订 eSIM 失败，未返回激活码', 502);
  }
  return data.reserveESim;
}

export async function swapSim(
  accessToken,
  { activationCode, mfaSignature, mfaRef },
  fetchImpl = fetch
) {
  const data = await callGraphQL(
    {
      accessToken,
      mfaSignature,
      mfaRef,
      query: GRAPHQL_QUERIES.swapSim,
      variables: {
        activationCode,
        mfaSignature,
        mfaRef,
      },
      operationName: 'SwapSim',
    },
    fetchImpl
  );
  if (!data?.swapSim?.new?.ssn) {
    throw new GiffgaffError('SIM 交换未返回新 eSIM SSN', 502);
  }
  return data.swapSim;
}

export async function getESimDownloadToken(accessToken, ssn, mfaSignature = '', fetchImpl = fetch) {
  const data = await callGraphQL(
    {
      accessToken,
      mfaSignature,
      query: GRAPHQL_QUERIES.eSimDownloadToken,
      variables: { ssn },
      operationName: 'eSimDownloadToken',
    },
    fetchImpl
  );
  const token = data?.eSimDownloadToken;
  if (!token?.lpaString) {
    throw new GiffgaffError('暂未生成 LPA 下载字符串', 404);
  }
  return token;
}

export async function waitAndGetESimDownloadToken(
  accessToken,
  ssn,
  mfaSignature = '',
  { initialDelayMs = 4000, intervalMs = 3500, maxAttempts = 10 } = {},
  fetchImpl = fetch
) {
  if (initialDelayMs > 0) {
    await new Promise((r) => setTimeout(r, initialDelayMs));
  }

  let lastError = null;
  for (let i = 0; i < maxAttempts; i++) {
    try {
      return await getESimDownloadToken(accessToken, ssn, mfaSignature, fetchImpl);
    } catch (err) {
      lastError = err;
      if (i < maxAttempts - 1 && intervalMs > 0) {
        await new Promise((r) => setTimeout(r, intervalMs));
      }
    }
  }

  throw lastError || new GiffgaffError('等待 eSIM LPA 生成超时，请稍后使用「直取已有 eSIM」重试', 504);
}
