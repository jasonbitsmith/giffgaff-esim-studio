'use strict';

const $ = (id) => document.getElementById(id);
const STORAGE_KEY = 'gg_esim_studio_last_esim_v2';

let toastTimer = null;
let currentState = null;
let cachedEsim = loadCachedEsim();
let offlineResult = null;
let autoTabPicked = false;
let mfaCooldownTimer = null;

function loadCachedEsim() {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveCachedEsim(esim) {
  cachedEsim = esim || null;
  try {
    if (esim) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(esim));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {}
}

function showToast(message, type = 'info') {
  const el = $('toast');
  el.textContent = message;
  el.className = `toast ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 4200);
}

function formatUkPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('44') && digits.length >= 11) {
    const local = digits.slice(2);
    return `+44 ${local.slice(0, 4)} ${local.slice(4)}`;
  }
  return `+${digits}`;
}

function activateTab(tabName) {
  document.querySelectorAll('.seg-btn').forEach((b) => {
    const isActive = b.dataset.tab === tabName;
    b.classList.toggle('active', isActive);
    b.setAttribute('aria-selected', String(isActive));
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `panel-${tabName}`);
  });
}

function setPipelineStage(stageIdx) {
  for (let i = 1; i <= 4; i++) {
    const el = $(`pipe${i}`);
    if (!el) continue;
    el.classList.toggle('is-done', stageIdx > i);
    el.classList.toggle('is-active', stageIdx === i);
  }
}

async function api(url, options = {}) {
  const resp = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || data.ok === false) {
    throw new Error(data.error || `请求失败 (${resp.status})`);
  }
  return data;
}

async function withBusy(btn, busyText, fn) {
  const original = btn.textContent;
  btn.disabled = true;
  btn.textContent = busyText;
  try {
    return await fn();
  } catch (err) {
    showToast(err.message || '操作失败', 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = original;
  }
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('二维码图像渲染失败'));
    img.src = src;
  });
}

function triggerDownload(dataUrl, filename) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function renderPureQrPng(qrDataUrl, size = 720) {
  const img = await loadImage(qrDataUrl);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  const pad = Math.round(size * 0.06);
  ctx.drawImage(img, pad, pad, size - pad * 2, size - pad * 2);
  return canvas.toDataURL('image/png');
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function wrapCanvasText(ctx, text, maxWidth) {
  const lines = [];
  let line = '';
  for (const ch of String(text || '')) {
    const test = line + ch;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = ch;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines;
}

async function renderDeliveryCardPng(esim, member) {
  const img = await loadImage(esim.qrDataUrl);
  const w = 900;
  const h = 1240;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const fontBase = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
  const fontMono = 'ui-monospace, SFMono-Regular, Menlo, monospace';

  // Soft porcelain background
  ctx.fillStyle = '#f5f6f8';
  ctx.fillRect(0, 0, w, h);

  // Main white card
  drawRoundedRect(ctx, 44, 44, w - 88, h - 88, 34);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.08)';
  ctx.stroke();

  // Dark studio header strip
  drawRoundedRect(ctx, 68, 68, w - 136, 176, 26);
  const grad = ctx.createLinearGradient(68, 68, w - 68, 244);
  grad.addColorStop(0, '#0b1120');
  grad.addColorStop(1, '#1e293b');
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.fillStyle = '#facc15';
  ctx.font = `700 22px ${fontBase}`;
  ctx.fillText('JASON SELECT  ·  GIFFGAFF UK eSIM', 106, 120);

  const phoneLabel = member?.phoneNumber ? formatUkPhone(member.phoneNumber) : '英国原生 +44 eSIM 激活码';
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 42px ${fontBase}`;
  ctx.fillText(phoneLabel, 106, 182);

  if (member?.memberName) {
    ctx.fillStyle = 'rgba(226, 232, 240, 0.78)';
    ctx.font = `500 22px ${fontBase}`;
    ctx.fillText(`账户用户名：${member.memberName}`, 106, 220);
  }

  // QR Container
  const qrBoxSize = 420;
  const qrBoxX = (w - qrBoxSize) / 2;
  const qrBoxY = 284;
  drawRoundedRect(ctx, qrBoxX, qrBoxY, qrBoxSize, qrBoxSize, 26);
  ctx.fillStyle = '#f8fafc';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.08)';
  ctx.stroke();

  drawRoundedRect(ctx, qrBoxX + 26, qrBoxY + 26, qrBoxSize - 52, qrBoxSize - 52, 18);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.drawImage(img, qrBoxX + 40, qrBoxY + 40, qrBoxSize - 80, qrBoxSize - 80);

  ctx.fillStyle = '#475569';
  ctx.font = `600 22px ${fontBase}`;
  ctx.textAlign = 'center';
  ctx.fillText('请使用支持海外 eSIM 的无锁手机直接扫码添加', w / 2, 744);
  ctx.textAlign = 'left';

  // Manual setup fields
  const fields = [
    ['SM-DP+ 地址', esim.smdpAddress || '—'],
    ['激活码 / Matching ID', esim.matchingId || '—'],
  ];
  let curY = 782;
  for (const [label, val] of fields) {
    drawRoundedRect(ctx, 84, curY, w - 168, 104, 18);
    ctx.fillStyle = '#f8fafc';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.08)';
    ctx.stroke();

    ctx.fillStyle = '#64748b';
    ctx.font = `600 20px ${fontBase}`;
    ctx.fillText(label, 110, curY + 38);

    ctx.fillStyle = '#0f172a';
    ctx.font = `600 24px ${fontMono}`;
    const lines = wrapCanvasText(ctx, val, w - 220);
    ctx.fillText(lines[0] || '—', 110, curY + 78);
    curY += 120;
  }

  // Tips footer
  drawRoundedRect(ctx, 84, curY + 8, w - 168, 128, 18);
  ctx.fillStyle = '#ecfdf5';
  ctx.fill();
  ctx.fillStyle = '#065f46';
  ctx.font = `700 21px ${fontBase}`;
  ctx.fillText('安装提示', 110, curY + 44);
  ctx.font = `500 19px ${fontBase}`;
  ctx.fillText('• iPhone：设置 → 蜂窝网络 → 添加 eSIM → 扫描上方二维码', 110, curY + 78);
  ctx.fillText('• 本二维码仅限安装一次，请保持网络畅通并妥善保存，切勿随意删除 eSIM', 110, curY + 110);

  return canvas.toDataURL('image/png');
}

function buildDeliveryText(esim, member) {
  const lines = [
    '✅ 您的 giffgaff 英国 eSIM 安装资料已就绪',
    '',
  ];
  if (member?.phoneNumber) lines.push(`📱 英国号码：${formatUkPhone(member.phoneNumber)}`);
  if (member?.memberName) lines.push(`👤 用户名：${member.memberName}`);
  lines.push(
    '',
    '━━━━━━━━━━━━━━',
    '📲 手动安装信息（如无法扫码可手动填写）',
    '━━━━━━━━━━━━━━',
    `SM-DP+ 地址：${esim.smdpAddress || '—'}`,
    `激活码（Matching ID）：${esim.matchingId || '—'}`,
    `完整 LPA：${esim.lpaString || '—'}`,
    '',
    '⚠️ 安装说明：',
    '1. iPhone：设置 → 蜂窝网络 → 添加 eSIM → 使用二维码（或手动输入上方 SM-DP+ 与激活码）',
    '2. 请在稳定 Wi-Fi 环境下安装，二维码仅可安装一次，切勿随意删除已安装的 eSIM。'
  );
  return lines.join('\n');
}

function renderState(state, { preserveCachedEsim = true } = {}) {
  currentState = state;
  if (state.esim) {
    saveCachedEsim(state.esim);
  } else if (!preserveCachedEsim) {
    saveCachedEsim(null);
  }

  const activeEsim = state.esim || (preserveCachedEsim ? cachedEsim : null);

  // UK Service Time Pill
  const badge = $('serviceTimeBadge');
  const timeText = $('serviceTimeText');
  if (state.serviceTime) {
    const { londonTime, isAvailable } = state.serviceTime;
    timeText.textContent = isAvailable
      ? `英国 ${londonTime} · 办理时段开放中`
      : `英国 ${londonTime} · 非服务时段 (04:30-21:30)`;
    badge.className = `status-pill ${isAvailable ? 'pill-ok' : 'pill-warn'}`;
  }

  // Client secret hints (inline inside OAuth tabs only; no noisy top banner)
  const hasSecret = Boolean(state.hasClientSecret);
  document.querySelectorAll('[data-secret-tag]').forEach((el) => el.classList.toggle('hidden', hasSecret));
  document.querySelectorAll('[data-secret-note]').forEach((el) => el.classList.toggle('hidden', hasSecret));
  if (!autoTabPicked) {
    autoTabPicked = true;
    activateTab(hasSecret ? 'cookie' : 'token');
  }

  const loggedIn = Boolean(state.isLoggedIn);
  const mfaOk = Boolean(state.isMfaVerified);
  const hasEsim = Boolean(activeEsim);

  $('virtualCard')?.classList.toggle('is-connected', loggedIn);

  $('step1Num').classList.toggle('done', loggedIn);
  $('step2Num').classList.toggle('done', mfaOk);
  $('step3Num').classList.toggle('done', hasEsim);

  // Step highlight & status tags
  const step1Card = $('step1Card');
  const step2Card = $('step2Card');
  const step3Card = $('step3Card');
  const canStep3 = Boolean(loggedIn && (mfaOk || hasEsim));

  step1Card.classList.toggle('is-current', !loggedIn);
  step2Card.classList.toggle('is-locked', !loggedIn);
  step2Card.classList.toggle('is-current', loggedIn && !mfaOk);
  step3Card.classList.toggle('is-locked', !canStep3);
  step3Card.classList.toggle('is-current', canStep3 && !hasEsim);

  const setStepTag = (id, text, cls) => {
    const el = $(id);
    if (!el) return;
    el.textContent = text;
    el.className = `panel-state-tag ${cls}`;
  };
  setStepTag('step1Tag', loggedIn ? '已连接' : '进行中', loggedIn ? 'is-done' : 'is-active');
  setStepTag('step2Tag', mfaOk ? '已通过' : loggedIn ? '待验证' : '需先连接账号', mfaOk ? 'is-done' : loggedIn ? 'is-active' : '');
  setStepTag('step3Tag', hasEsim ? '已出码' : canStep3 ? '可执行' : '需先通过验证', hasEsim ? 'is-done' : canStep3 ? 'is-active' : '');

  $('rail1').classList.toggle('done', loggedIn);
  $('rail2').classList.toggle('done', mfaOk);
  $('rail3').classList.toggle('done', hasEsim);

  const doneCount = [loggedIn, mfaOk, hasEsim].filter(Boolean).length;
  $('railCount').textContent = `${doneCount} / 3`;

  const chip = $('cardStateChip');
  if (hasEsim) {
    chip.textContent = 'eSIM 已签发';
    chip.className = 'esim-state-chip active';
  } else if (mfaOk) {
    chip.textContent = 'MFA 已通过';
    chip.className = 'esim-state-chip active';
  } else if (loggedIn) {
    chip.textContent = '已连接';
    chip.className = 'esim-state-chip active';
  } else {
    chip.textContent = '未连接';
    chip.className = 'esim-state-chip';
  }

  if (loggedIn && state.member) {
    $('mPhone').textContent = state.member.phoneNumber ? formatUkPhone(state.member.phoneNumber) : '已连接账号';
    $('mName').textContent = state.member.memberName || '—';
    $('mStatus').textContent = state.member.simStatus || '—';
    $('mId').textContent = state.member.id || '—';

    const list = state.downloadableESims || [];
    const dlBox = $('downloadableBox');
    const select = $('downloadableSelect');
    if (list.length > 0) {
      dlBox.classList.remove('hidden');
      select.replaceChildren();
      for (const item of list) {
        const opt = document.createElement('option');
        opt.value = item.ssn;
        opt.textContent = `SSN: ${item.ssn}`;
        select.append(opt);
      }
    } else {
      dlBox.classList.add('hidden');
    }
  } else {
    $('mPhone').textContent = '待连接账号';
    $('mName').textContent = '—';
    $('mStatus').textContent = '—';
    $('mId').textContent = '—';
    $('downloadableBox').classList.add('hidden');
  }

  // Step 2 status message
  const mfaText = $('mfaStatusText');
  if (mfaOk) {
    mfaText.textContent = '验证码校验已通过，现在可执行第 3 步签发 eSIM。';
    mfaText.className = 'status-line is-ok';
  } else if (state.hasMfaRef) {
    mfaText.textContent = '验证码已发送，请输入收到的 6 位数字。';
    mfaText.className = 'status-line is-sent';
  } else {
    mfaText.textContent = '';
    mfaText.className = 'status-line';
  }

  // Step 3 pipeline
  setPipelineStage(hasEsim ? 5 : 0);

  // Result QR Panel
  if (hasEsim) {
    $('resultBox').classList.remove('hidden');
    $('qrImage').src = activeEsim.qrDataUrl;
    $('lpaValue').textContent = activeEsim.lpaString || '—';
    $('smdpValue').textContent = activeEsim.smdpAddress || '—';
    $('matchingIdValue').textContent = activeEsim.matchingId || '—';
    $('ssnValue').textContent = activeEsim.ssn || '—';
  } else {
    $('resultBox').classList.add('hidden');
  }
}

async function copyWithFeedback(text, btn, okMsg = '已复制到剪贴板') {
  if (!text || text === '—') return;
  try {
    await navigator.clipboard.writeText(text);
    if (btn) {
      const prev = btn.textContent;
      btn.textContent = '✓ 已复制';
      btn.classList.add('btn-copied');
      setTimeout(() => {
        btn.textContent = prev;
        btn.classList.remove('btn-copied');
      }, 1500);
    }
    showToast(okMsg, 'success');
  } catch {
    showToast('复制失败，请手动选中复制', 'error');
  }
}

// Segmented Tabs
document.querySelectorAll('.seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => activateTab(btn.dataset.tab));
});

// Copy buttons
document.querySelectorAll('.copy-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const val = $(btn.dataset.target).textContent;
    copyWithFeedback(val, btn);
  });
});

// Download pure QR PNG
$('downloadQrPngBtn').addEventListener('click', () =>
  withBusy($('downloadQrPngBtn'), '生成 PNG…', async () => {
    if (!cachedEsim?.qrDataUrl) throw new Error('尚未生成 eSIM 二维码');
    const png = await renderPureQrPng(cachedEsim.qrDataUrl);
    const suffix = (currentState?.member?.phoneNumber || cachedEsim.ssn || 'esim').replace(/\W+/g, '').slice(-8);
    triggerDownload(png, `giffgaff-qr-${suffix}.png`);
    showToast('高清二维码 PNG 已开始下载', 'success');
  })
);

// Download branded customer delivery card PNG
$('downloadDeliveryCardBtn').addEventListener('click', () =>
  withBusy($('downloadDeliveryCardBtn'), '渲染交付图…', async () => {
    if (!cachedEsim?.qrDataUrl) throw new Error('尚未生成 eSIM 二维码');
    const png = await renderDeliveryCardPng(cachedEsim, currentState?.member);
    const suffix = (currentState?.member?.phoneNumber || cachedEsim.ssn || 'esim').replace(/\W+/g, '').slice(-8);
    triggerDownload(png, `giffgaff-esim-delivery-${suffix}.png`);
    showToast('客户交付图 PNG 已下载，可直接发给客户', 'success');
  })
);

// Copy delivery text
$('copyDeliveryTextBtn').addEventListener('click', () => {
  if (!cachedEsim) return;
  copyWithFeedback(buildDeliveryText(cachedEsim, currentState?.member), $('copyDeliveryTextBtn'), '客户交付文案已复制');
});

// Reset session (desktop & mobile buttons)
function handleReset(btn) {
  return withBusy(btn, '重置中…', async () => {
    const res = await api('/api/reset', { method: 'POST' });
    $('cookieInput').value = '';
    $('callbackUrlInput').value = '';
    $('tokenInput').value = '';
    $('mfaCodeInput').value = '';
    $('confirmSwapCheckbox').checked = false;
    saveCachedEsim(null);
    renderState(res.state, { preserveCachedEsim: false });
    showToast('会话与本地暂存已清空', 'success');
  });
}
$('resetBtn')?.addEventListener('click', () => handleReset($('resetBtn')));
$('resetBtnMobile')?.addEventListener('click', () => handleReset($('resetBtnMobile')));

// Cookie Auto OAuth
$('cookieLoginBtn').addEventListener('click', () =>
  withBusy($('cookieLoginBtn'), '自动登录中…', async () => {
    const cookie = $('cookieInput').value.trim();
    const res = await api('/api/oauth/auto-cookie', {
      method: 'POST',
      body: JSON.stringify({ cookie }),
    });
    saveCachedEsim(null);
    renderState(res.state, { preserveCachedEsim: false });
    showToast('登录成功，已同步 Giffgaff 账号信息', 'success');
  })
);

// Standard OAuth Start
$('oauthStartBtn').addEventListener('click', () =>
  withBusy($('oauthStartBtn'), '生成链接…', async () => {
    const res = await api('/api/oauth/start', { method: 'POST' });
    window.open(res.authUrl, '_blank', 'noopener,noreferrer');
    showToast('已打开 Giffgaff 授权页，请复制回调链接后粘贴', 'info');
  })
);

// Standard OAuth Callback
$('oauthSubmitBtn').addEventListener('click', () =>
  withBusy($('oauthSubmitBtn'), '换取令牌…', async () => {
    const callbackUrl = $('callbackUrlInput').value.trim();
    const res = await api('/api/oauth/callback', {
      method: 'POST',
      body: JSON.stringify({ callbackUrl }),
    });
    saveCachedEsim(null);
    renderState(res.state, { preserveCachedEsim: false });
    showToast('OAuth 登录成功', 'success');
  })
);

// Direct Token Login
$('tokenLoginBtn').addEventListener('click', () =>
  withBusy($('tokenLoginBtn'), '验证中…', async () => {
    const accessToken = $('tokenInput').value.trim();
    const res = await api('/api/auth/token', {
      method: 'POST',
      body: JSON.stringify({ accessToken }),
    });
    saveCachedEsim(null);
    renderState(res.state, { preserveCachedEsim: false });
    showToast('Token 验证通过，已连接账号', 'success');
  })
);

// Direct Fetch Existing eSIM
$('directFetchBtn').addEventListener('click', () =>
  withBusy($('directFetchBtn'), '拉取中…', async () => {
    const ssn = $('downloadableSelect').value;
    const res = await api('/api/esim/direct-fetch', {
      method: 'POST',
      body: JSON.stringify({ ssn }),
    });
    renderState(res.state);
    showToast('已成功拉取现有 eSIM 二维码！', 'success');
  })
);

// Send MFA with 30s visual cooldown
$('sendMfaBtn').addEventListener('click', () =>
  withBusy($('sendMfaBtn'), '发送中…', async () => {
    const mode = $('mfaMode').value;
    const res = await api('/api/mfa/challenge', {
      method: 'POST',
      body: JSON.stringify({ mode }),
    });
    renderState(res.state);
    showToast('验证码已发送，请查收短信或邮件', 'success');
    $('mfaCodeInput').focus();
    clearInterval(mfaCooldownTimer);
    let left = 30;
    const btn = $('sendMfaBtn');
    mfaCooldownTimer = setInterval(() => {
      left -= 1;
      if (left <= 0) {
        clearInterval(mfaCooldownTimer);
        btn.disabled = false;
        btn.textContent = '重新发送';
      } else {
        btn.disabled = true;
        btn.textContent = `${left}s 后重发`;
      }
    }, 1000);
  })
);

// Verify MFA
async function handleVerifyMfa() {
  await withBusy($('verifyMfaBtn'), '校验中…', async () => {
    const code = $('mfaCodeInput').value.replace(/[\s-]+/g, '').trim();
    const res = await api('/api/mfa/validate', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
    renderState(res.state);
    showToast('验证码校验通过！', 'success');
  });
}

$('verifyMfaBtn').addEventListener('click', handleVerifyMfa);
$('mfaCodeInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    handleVerifyMfa();
  }
});

// Convert eSIM with staged visual feedback
$('convertBtn').addEventListener('click', () =>
  withBusy($('convertBtn'), '正在转换并轮询 LPA…', async () => {
    const confirmed = $('confirmSwapCheckbox').checked;
    setPipelineStage(1);
    const t2 = setTimeout(() => setPipelineStage(2), 1800);
    const t3 = setTimeout(() => setPipelineStage(3), 4200);
    try {
      const res = await api('/api/esim/convert', {
        method: 'POST',
        body: JSON.stringify({ confirmed }),
      });
      setPipelineStage(5);
      renderState(res.state);
      showToast('eSIM 转换成功，客户交付卡片已就绪！', 'success');
    } catch (err) {
      setPipelineStage(0);
      throw err;
    } finally {
      clearTimeout(t2);
      clearTimeout(t3);
    }
  })
);

// Offline LPA -> QR
$('offlineQrBtn').addEventListener('click', () =>
  withBusy($('offlineQrBtn'), '生成中…', async () => {
    const lpaString = $('offlineLpaInput').value.trim();
    const res = await api('/api/qr', {
      method: 'POST',
      body: JSON.stringify({ lpaString }),
    });
    offlineResult = res;
    $('offlineQrImg').src = res.qrDataUrl;
    $('offlineSmdp').textContent = res.smdpAddress || '—';
    $('offlineMatch').textContent = res.matchingId || '—';
    $('offlineQrOut').classList.remove('hidden');
    showToast('离线二维码已生成', 'success');
  })
);

$('offlineQrDownloadPng').addEventListener('click', () =>
  withBusy($('offlineQrDownloadPng'), '导出 PNG…', async () => {
    if (!offlineResult?.qrDataUrl) throw new Error('请先生成离线二维码');
    const png = await renderPureQrPng(offlineResult.qrDataUrl);
    triggerDownload(png, 'esim-lpa-qr.png');
    showToast('离线二维码 PNG 已下载', 'success');
  })
);

$('offlineCopyLpa').addEventListener('click', () => {
  if (!offlineResult?.lpaString) return;
  copyWithFeedback(offlineResult.lpaString, $('offlineCopyLpa'), 'LPA 字符串已复制');
});

// Initial load & refresh UK clock every 30s (never wipes generated eSIM)
function loadStatus() {
  return api('/api/status')
    .then((state) => renderState(state, { preserveCachedEsim: true }))
    .catch((err) => showToast(err.message, 'error'));
}

loadStatus();
setInterval(loadStatus, 30000);
