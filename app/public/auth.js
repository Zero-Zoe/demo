// 首屏登录与本站会话。OAuth 访问令牌只存在于服务端。
(() => {
  'use strict';
  const request = window.fetch.bind(window);
  const storageKey = 'kanshan.session.v1';
  const voteNotice = document.querySelector('#privacy li:nth-child(2)');
  const anonymousNotice = voteNotice?.cloneNode(true);
  let session = '', user = null, required = false;
  let attempt = null, gate, account, progressTimer, prewarming = false, modelPct = null;
  let closeTimer, retryConfig = false;

  function save(token, profile) {
    session = token;
    user = profile;
    try {
      if (token) localStorage.setItem(storageKey, token);
      else localStorage.removeItem(storageKey);
    } catch { /* 禁用第三方存储时会话保留在 iframe 内存中。 */ }
    renderAccount();
  }

  function stopAttempt() {
    if (attempt) clearInterval(attempt.timer);
    attempt = null;
  }

  function renderAccount() {
    account?.remove();
    account = null;
    if (voteNotice) {
      if (user) voteNotice.textContent = '提交评价会将回答链接、立场、理由、划线句和评论同步到本站，并关联你的知乎用户标识。公开结果只显示汇总票数。';
      else voteNotice.replaceChildren(...anonymousNotice.cloneNode(true).childNodes);
    }
    if (!user) return;
    account = document.createElement('details');
    account.className = 'auth-account';
    account.innerHTML = '<summary><span class="auth-avatar"></span><span class="auth-name"></span></summary><button type="button">退出登录</button>';
    const avatar = account.querySelector('.auth-avatar');
    avatar.textContent = Array.from(user.name)[0];
    if (user.avatar) {
      const image = new Image();
      image.alt = '';
      image.referrerPolicy = 'no-referrer';
      image.onload = () => avatar.replaceChildren(image);
      image.src = user.avatar;
    }
    account.querySelector('.auth-name').textContent = user.name;
    account.querySelector('button').onclick = logout;
    document.querySelector('.masthead').append(account);
  }

  function updateProgress() {
    const embed = window.Embed;
    if (!embed) return;
    let value = typeof embed.progress === 'function' ? embed.progress() : embed.progress;
    if (value && typeof value === 'object') value = value.total > 0 ? value.loaded / value.total * 100 : 0;
    const ready = embed.ready?.() ?? (prewarming && modelPct === 100);
    const pct = ready ? 100 : Number.isFinite(value) ? value : modelPct;
    const block = gate.querySelector('.auth-model');
    block.hidden = pct == null || embed.state === 'off' || embed.state === 'error';
    if (block.hidden) return;
    const rounded = ready ? 100 : Math.min(99, Math.max(0, Math.round(pct)));
    block.querySelector('span').textContent = ready ? '端侧模型已就绪' : '端侧模型准备中 ' + rounded + '%';
    block.querySelector('progress').value = rounded;
  }

  function startProgress() {
    if (new URLSearchParams(location.search).get('embed') === '0' || !window.Embed) return;
    if (!prewarming && window.Embed.progress == null && window.Embed.load) {
      prewarming = true;
      modelPct = 0;
      // 兼容只提供 load(onProgress) 的端侧模块；新版模块由应用自行预热。
      window.Embed.load(pct => { modelPct = Math.min(pct, 99); }).then(ok => { modelPct = ok ? 100 : null; }, () => { modelPct = null; });
    }
    updateProgress();
    clearInterval(progressTimer);
    progressTimer = setInterval(updateProgress, 500);
  }

  function makeGate() {
    gate = document.createElement('dialog');
    gate.className = 'auth-gate';
    gate.setAttribute('aria-labelledby', 'auth-title');
    gate.setAttribute('aria-describedby', 'auth-value');
    gate.innerHTML = `<div class="auth-card">
      <div class="auth-visual" aria-hidden="true"><img src="./kanshan.png" alt=""></div>
      <div class="auth-copy"><h2 id="auth-title">看山闻闻<span>·</span>真实度搜索</h2>
      <p id="auth-value">找亲历回答，看哪些细节有独立来源印证。</p>
      <button type="button" class="auth-login" autofocus>用知乎账号登录</button>
      <p class="auth-note">仅用知乎公开资料登录，不会代你发布内容。</p>
      <p class="auth-status" role="status"></p>
      <a class="auth-tab" target="_blank" rel="noopener noreferrer" hidden>在新标签页中登录 ↗</a></div>
      <div class="auth-model" hidden><span></span><progress max="100" value="0" aria-label="端侧模型准备进度"></progress></div>
    </div>`;
    document.body.append(gate);
    gate.addEventListener('cancel', e => e.preventDefault());
    gate.addEventListener('keydown', e => {
      if (e.key !== 'Tab') return;
      const actions = [...gate.querySelectorAll('button:not(:disabled), a[href]:not([hidden])')];
      const first = actions[0], last = actions[actions.length - 1];
      if ((e.shiftKey && document.activeElement === first) || (!e.shiftKey && document.activeElement === last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    });
    gate.querySelector('button').onclick = () => retryConfig ? initialize() : startLogin();
  }

  function say(message) { gate.querySelector('.auth-status').textContent = message; }

  function showGate(message = '') {
    if (!gate) makeGate();
    clearTimeout(closeTimer);
    gate.classList.remove('auth-leaving');
    if (!gate.open) gate.showModal();
    gate.querySelector('.auth-login').textContent = retryConfig ? '重新连接' : '用知乎账号登录';
    document.documentElement.classList.add('auth-locked');
    if (!attempt) {
      gate.querySelector('.auth-tab').hidden = true;
      say(message);
    }
    startProgress();
  }

  function hideGate() {
    stopAttempt();
    clearInterval(progressTimer);
    if (!gate?.open) return;
    gate.classList.add('auth-leaving');
    closeTimer = setTimeout(() => {
      gate.close();
      document.documentElement.classList.remove('auth-locked');
      document.querySelector('#q')?.focus({ preventScroll: true });
    }, 160);
  }

  async function profile(token) {
    const response = await request('./auth/me', { headers: { 'X-Kanshan-Session': token }, signal: AbortSignal.timeout(8000) });
    if (response.status === 401) return null;
    if (!response.ok) throw new Error();
    const { user } = await response.json();
    if (!user?.sub || !user.name) throw new Error();
    return user;
  }

  async function accept(flow) {
    if (flow.validating || attempt !== flow) return;
    flow.validating = true;
    try {
      const result = await profile(flow.token);
      if (attempt !== flow) return;
      if (result) { save(flow.token, result); hideGate(); }
      else { stopAttempt(); showGate('登录信息已过期，请再试一次。'); }
    } catch {
      if (attempt === flow) say('正在重新连接，确认登录结果…');
    } finally { flow.validating = false; }
  }

  window.addEventListener('message', e => {
    const flow = attempt;
    if (!flow || e.origin !== location.origin || e.data?.type !== 'kanshan:auth' ||
        !flow.popup || e.source !== flow.popup || typeof e.data.token !== 'string') return;
    flow.token = e.data.token;
    accept(flow);
  });

  async function poll(flow) {
    if (flow.popup?.closed && !flow.closedAt) flow.closedAt = Date.now();
    if (Date.now() >= Math.min(flow.expires, flow.closedAt ? flow.closedAt + 10000 : Infinity)) {
      stopAttempt();
      showGate('没有完成登录，再试一次');
      return;
    }
    if (flow.token) return accept(flow);
    if (flow.polling) return;
    flow.polling = true;
    try {
      const response = await request('./auth/poll?h=' + flow.nonce, { signal: AbortSignal.timeout(5000) });
      if (response.status !== 200) return;
      const { token } = await response.json();
      if (attempt === flow && typeof token === 'string') { flow.token = token; await accept(flow); }
    } catch { /* 网络短暂中断时，在原时限内继续轮询。 */ }
    finally { flow.polling = false; }
  }

  function startLogin() {
    stopAttempt();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const nonce = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const url = './auth/start?h=' + nonce;
    const popup = window.open(url, 'kanshan-login', 'popup,width=520,height=760');
    const flow = { nonce, popup, expires: Date.now() + 300000 };
    attempt = flow;
    flow.timer = setInterval(() => poll(flow), 1500);
    const link = gate.querySelector('.auth-tab');
    link.href = url;
    link.hidden = !!popup;
    say(popup ? '请在知乎窗口中确认登录。' : '浏览器拦截了弹窗。请在新标签页中继续登录。');
  }

  async function logout() {
    stopAttempt();
    save('', null);
    if (required) showGate();
    try { await request('./auth/logout', { method: 'POST', signal: AbortSignal.timeout(5000) }); } catch { /* 本地会话已删除。 */ }
  }

  async function initialize() {
    try {
      const result = await request('./api/config', { signal: AbortSignal.timeout(8000) });
      // GitHub Pages 静态演示没有服务端配置接口。
      if (result.status === 404) { required = false; retryConfig = false; hideGate(); return; }
      if (!result.ok) throw new Error();
      const { auth } = await result.json();
      if (typeof auth?.enabled !== 'boolean' || typeof auth?.required !== 'boolean') throw new Error();
      required = auth.enabled && auth.required;
      retryConfig = false;
      if (auth.enabled) {
        let saved;
        try { saved = localStorage.getItem(storageKey); } catch { /* 私密浏览 */ }
        if (saved) {
          const result = await profile(saved);
          save(result ? saved : '', result);
        }
      }
      if (required && !user) showGate();
      else hideGate();
    } catch {
      retryConfig = true;
      showGate('暂时无法确认登录状态，请重新连接。');
    } finally { document.documentElement.classList.add('auth-initialized'); }
  }

  const ready = initialize();
  window.Auth = { ready, user: () => user, token: () => session, logout,
    async require() {
      await ready;
      if (retryConfig || (required && !user)) { showGate(); return false; }
      return true;
    },
  };
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, document.baseURI);
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return request(input, init);
    await ready;
    const sent = session;
    if (sent) {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      headers.set('X-Kanshan-Session', sent);
      init = { ...init, headers };
    }
    const response = await request(input, init);
    if (response.status === 401) {
      const body = await response.clone().json().catch(() => null);
      if (body?.error?.code === 'LOGIN_REQUIRED' && sent === session) {
        required = true;
        save('', null);
        showGate();
      }
    }
    return response;
  };
})();
