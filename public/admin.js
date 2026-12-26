"use strict";

const $ = (sel, root) => (root || document).querySelector(sel);
let state = { view: "stats", upstreams: [], lastToken: null };
let revision = 0;
const icons = {
  brand: 'M12 2 21 6v6c0 5-5 9-9 11-4-2-9-6-9-11V6z M6.5 8l2 7 3.5-5 3.5 5 2-7',
  stats: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  upstreams: 'M3 4h18v6H3z M3 14h18v6H3z M6 7h2 M6 17h2',
  keys: 'M14 3a6 6 0 0 0-5.5 8.5L3 17v4h4v-3h3v-2l2-2A6 6 0 1 0 14 3z M16 7h.01',
  routes: 'M4 4h4v4H4z M16 3h4v4h-4z M16 17h4v4h-4z M6 8v7a4 4 0 0 0 4 4h6 M6 12h3a4 4 0 0 0 4-4V7a2 2 0 0 1 2-2h1',
  settings: 'M3 6h5m5 0h8M3 12h11m5 0h2M3 18h3m5 0h10 M8 4h5v4H8z M14 10h5v4h-5z M6 16h5v4H6z',
  logs: 'M5 3h14v18H5z M8 7h8 M8 11h8 M8 15h5',
  requests: 'M3 4h15v10H8l-5 4z M11 17h6l4 3V9',
  connect: 'M8 3v5 M16 3v5 M5 8h14v3a7 7 0 0 1-14 0z M12 18v4',
  menu: 'M3 4h18v16H3z M9 4v16', logout: 'M10 4H4v16h6 M9 12h12m-5-5 5 5-5 5',
  refresh: 'M20 10a8 8 0 1 0-1 7 M20 4v6h-6', arrow: 'm9 5 7 7-7 7',
  pulse: 'M2 12h5l3-8 4 16 3-8h5', traffic: 'M5 20V9 M12 20V3 M19 20v-7',
};
function icon(name) {
  return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[name]}"/></svg>`;
}

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function field(form, name) {
  return form.querySelector(`[name="${name}"]`);
}

function toast(msg, isErr) {
  const el = document.createElement("div");
  el.className = "toast" + (isErr ? " err" : "");
  el.textContent = msg;
  el.setAttribute('role', isErr ? 'alert' : 'status');
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

async function api(path, opts) {
  opts = opts || {};
  const res = await fetch(path, {
    method: opts.method || "GET",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401) {
    showLogin();
    const error = new Error(path === '/api/auth/login' ? '密码不正确，请重新输入。' : '登录已失效');
    error.status = 401;
    throw error;
  }
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch (e) { data = {}; }
  if (!res.ok) {
    const error = new Error((data && data.error && data.error.message) || "HTTP " + res.status);
    error.status = res.status;
    throw error;
  }
  return data;
}

function showLogin() {
  revision++;
  state.lastToken = null;
  $('#view').replaceChildren();
  $("#app").classList.add("hidden");
  $("#startup").classList.add("hidden");
  $("#login").classList.remove("hidden");
  $("#password").focus();
}

function showApp() {
  $("#startup").classList.add("hidden");
  $("#login").classList.add("hidden");
  $("#app").classList.remove("hidden");
  setView("stats");
}

const TITLES = { stats: "仪表盘", requests: "请求记录", upstreams: "上游", keys: "密钥", connect: "接入检查", routes: "路由", settings: "注入设置", logs: "审计日志" };

function setView(view) {
  const id = ++revision;
  state.view = view;
  document.querySelectorAll('#nav button').forEach(b => b.dataset.view === view ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  if (mobile.matches) setNavigation(false);
  $("#view-title").textContent = TITLES[view] || view;
  $('#dashboard-refresh').hidden = view !== 'stats';
  $('#view').innerHTML = '<p class="muted" role="status">正在读取…</p>';
  const render = { stats: renderStats, requests: renderRequests, upstreams: renderUpstreams, keys: renderKeys, connect: renderConnect, routes: renderRoutes, settings: renderSettings, logs: renderLogs }[view];
  render().catch((e) => { if (id === revision) $("#view").innerHTML = `<div class="card"><p class="error" role="alert">${esc(e.message)}</p></div>`; });
}

/* ---------- 概览 ---------- */
async function renderStats() {
  const id = revision;
  const refresh = $('#dashboard-refresh');
  refresh.disabled = true;
  const quick = [['requests','查看请求记录'],['settings','配置提示词注入'],['upstreams','管理上游'],['keys','管理密钥'],['routes','管理路由']];
  $('#view').innerHTML = `<div id="onboarding"></div><div class="dashboard-top"><section class="card monitor"><div class="section-head"><h2>注入状态</h2><span id="health-info" role="status">检查网关…</span></div>
    <div id="overlay-status" role="status">正在读取配置…</div></section>
    <section class="card shortcuts" aria-labelledby="quick-title"><h2 id="quick-title">快速访问</h2><div class="quick-list">${quick.map(([v,label]) => `<button data-go="${v}">${icon(v)}<span>${label}</span>${icon('arrow')}</button>`).join('')}</div></section></div>
    <section class="card"><div class="section-head"><h2>最近请求</h2><button class="quiet" data-go="requests">全部记录 ${icon('arrow')}</button></div><div id="latest-requests" aria-live="polite">正在读取请求…</div></section>`;
  function renderPart(selector, task, render) {
    return task.then(render, () => '<span class="error">读取失败，请刷新重试。</span>').then(html => { if (id === revision) $(selector).innerHTML = html; });
  }
  await Promise.all([
    renderPart('#onboarding', Promise.all([api('/api/upstreams'), api('/api/keys')]), ([upstreams, keys]) => onboarding(upstreams.items, keys.items)),
    renderPart('#health-info',api('/health'),h => `<span class="signal ${h.ok === true ? 'good' : 'error'}">${h.ok === true ? '网关可达' : '探针异常'}</span>`),
    renderPart('#overlay-status',api('/api/stats'),s => {
      const latest = s.latest;
      const evidence = !latest ? '近七天暂无请求' : latest.applied == null ? '未进入注入处理' : latest.applied ? '已应用注入' : '未应用注入';
      return `<div class="coverage"><strong>${esc(s.overlayUpstreams ?? '—')}</strong><span> / ${esc(s.enabledUpstreams ?? '—')}</span><p>运行中的上游已开启注入</p></div>
        <dl class="monitor-lines"><div><dt>最近一次处理</dt><dd>${evidence}${latest ? `<small>${esc(formatTime(latest.ts))}</small>` : ''}</dd></div>
        <div><dt>近一小时请求</dt><dd>${esc(s.recentRequests ?? '—')} 次</dd></div><div><dt>累计请求</dt><dd>${esc(s.totalRequests?.toLocaleString('zh-CN') ?? '—')} 次</dd></div></dl>`;
    }),
    renderPart('#latest-requests',api('/api/requests?limit=5'),r => requestTable(r.items)),
  ]);
  if (id === revision) refresh.disabled = false;
}

function onboarding(upstreams, keys) {
  const enabled = upstreams.filter(u => u.enabled);
  const usableKey = keys.some(k => k.enabled && k.upstreamIds.some(id => enabled.some(u => u.id === id)));
  if (enabled.length && usableKey) {
    return `<section class="card connection-banner"><div><h2>准备好接入客户端了</h2><p class="muted">读取模型目录，确认网关密钥与上游连接，再复制客户端 Base URL。</p></div><button class="ghost" data-go="connect">检查接入</button></section>`;
  }
  return `<section class="card first-steps"><h2>完成首次设置</h2><p class="muted">部署已就绪。添加自己的模型服务和客户端密钥后，即可开始使用。</p>
    <ol class="setup-steps">
      <li><div><strong>添加上游 ${enabled.length ? '<span class="badge ok">已完成</span>' : ''}</strong><p>填写服务商提供的 Base URL 和 API Key，并保持上游启用。</p></div><button class="ghost small" data-go="upstreams">添加上游</button></li>
      <li><div><strong>创建客户端密钥 ${usableKey ? '<span class="badge ok">已完成</span>' : ''}</strong><p>勾选允许访问的上游，保存后复制只显示一次的 <code>gw_</code> 密钥。</p></div><button class="ghost small" data-go="keys">创建密钥</button></li>
      <li><div><strong>读取模型，检查连接</strong><p>用刚创建的客户端密钥读取上游模型目录；此检查不发送聊天请求。</p></div><button class="ghost small" data-go="connect">检查接入</button></li>
      <li><div><strong>配置客户端</strong><p>选择 OpenAI 兼容协议，Base URL 填 <code>${esc(location.origin)}/v1</code>，API Key 填 <code>gw_</code> 密钥。</p></div></li>
    </ol></section>`;
}

async function renderConnect() {
  const id = revision;
  const baseUrl = location.origin + '/v1';
  $('#view').innerHTML = `<section class="card"><h2>客户端连接信息</h2>
    <p class="muted">客户端选择 <strong>OpenAI 兼容协议</strong>。API Key 使用本控制台创建的 <code>gw_</code> 密钥。</p>
    <label>Base URL<div class="copy-row"><input id="client-base" readonly value="${esc(baseUrl)}"><button class="ghost" id="copy-base" type="button">复制地址</button></div></label>
    <p class="muted">客户端需要完整接口地址时，使用 <code>${esc(baseUrl)}/chat/completions</code>。<button class="text-link" data-go="keys">管理客户端密钥</button></p></section>
    <section class="card"><h2>检查模型连接</h2><p class="muted">检查网关密钥、上游授权和模型目录。读取模型成功后，再在客户端发送一条消息验证聊天功能。</p>
    <form id="connection-form"><label>客户端 API Key<input id="connection-key" type="password" autocomplete="off" spellcheck="false" required placeholder="gw_..." aria-describedby="connection-privacy"></label>
    <p id="connection-privacy" class="muted">密钥仅用于本次同源检查，不写入浏览器存储。</p><div class="inline"><button type="submit">读取模型并检查连接</button></div></form>
    <div id="connection-result" aria-live="polite"></div></section>`;
  $('#connection-key').value = state.lastToken?.token || '';
  $('#copy-base').onclick = async () => {
    try { await navigator.clipboard.writeText(baseUrl); toast('Base URL 已复制'); }
    catch { $('#client-base').select(); toast('请手动复制选中的地址'); }
  };
  $('#connection-form').onsubmit = async event => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button[type="submit"]');
    const result = $('#connection-result');
    const token = $('#connection-key').value.trim();
    button.disabled = true;
    result.innerHTML = '<p class="muted" role="status">正在读取模型目录…</p>';
    try {
      const response = await fetch('/v1/models', { headers: { authorization: 'Bearer ' + token }, credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(20000) });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        const hints = { 401: '客户端密钥无效或已停用。请使用此控制台创建的 gw_ 密钥。', 403: '该密钥没有可用上游，请检查允许上游和模型白名单。', 502: '上游模型目录暂不可用。请检查上游的 Base URL、协议和 API Key。', 503: '服务暂未就绪，请回到仪表盘刷新并检查部署配置。' };
        throw new Error(hints[response.status] || body?.error?.message || '请求失败，HTTP ' + response.status);
      }
      if (!body || !Array.isArray(body.data)) throw new Error('返回的模型目录格式不正确，请检查上游协议。');
      if (id !== revision) return;
      const models = body.data.map(model => model.id).filter(model => typeof model === 'string');
      const partial = response.headers.get('x-model-catalog-partial') === 'true';
      result.innerHTML = `<p class="${models.length && !partial ? 'good' : 'error'}">${partial ? '部分上游读取失败。' : ''}${models.length ? '已读取 ' + models.length + ' 个可用模型。' : '未找到可用模型，请检查允许上游、上游状态和模型白名单。'}</p>
        ${models.length ? '<p class="muted">可复制一个模型 ID 到客户端。模型目录可达不代表该模型一定能够完成聊天请求。</p><div class="model-list">' + models.slice(0, 200).map(model => '<code>' + esc(model) + '</code>').join('') + (models.length > 200 ? '<span class="muted">仅展示前 200 个模型</span>' : '') + '</div>' : ''}`;
    } catch (error) {
      if (id === revision) result.innerHTML = `<p class="error" role="alert">${esc(error.name === 'TimeoutError' ? '检查超时，请检查上游地址后重试。' : error.message)}</p>`;
    } finally { if (id === revision) button.disabled = false; }
  };
}

function formatTime(ts) { return new Date(ts * 1000).toLocaleString('zh-CN', {month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}); }
function requestTable(items) {
  if (!items.length) return '<div class="empty">暂无请求。通过网关发送聊天请求后，记录会显示在这里。</div>';
  const rows = items.map(r => `<tr><td>${esc(formatTime(r.ts))}</td><td><strong>${esc(r.model)}</strong><small class="subline">${esc(r.upstream)}</small></td><td>${r.stream ? '流式' : '非流式'}</td><td><span class="badge ${r.status >= 400 ? 'bad' : 'ok'}">HTTP ${esc(r.status)}</span></td><td><button class="text-link" data-record="${esc(r.id)}" aria-label="查看请求 ${esc(r.id)}">查看详情</button></td></tr>`).join('');
  return `<div class="table-wrap request-index" role="region" aria-label="请求列表" tabindex="0"><table><thead><tr><th>时间</th><th>模型 / 上游</th><th>响应方式</th><th>响应状态</th><th>记录</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

async function renderRequests() {
  const id = revision;
  let cursor = null;
  const history = [];
  async function page(before) {
    const data = await api('/api/requests?limit=20' + (before ? '&before='+encodeURIComponent(before) : ''));
    if (id !== revision) return;
    cursor = before;
    $('#view').innerHTML = `<section class="card"><div class="section-head"><h2>聊天请求</h2><small>最近 7 天</small></div>${requestTable(data.items)}<div class="pager"><button id="prev-page" class="ghost small" ${history.length ? '' : 'disabled'}>上一页</button><button id="next-page" class="ghost small" ${data.next ? '' : 'disabled'}>下一页</button></div></section>
      <details class="capture-note"><summary>怎样记录用户输入和 AI 回复？</summary><p>默认只存摘要。在「管理密钥」中可为已获同意的密钥开启正文记录。调用方也可用 <code>X-Record-Content: 1</code> 或 <code>0</code> 单独开启或关闭本次记录。只记录最后一条用户文本和可见回复，各最多 8192 个字符，不追溯历史。</p><button class="text-link" data-go="keys">管理密钥</button></details>`;
    const change = (target, back) => async () => {
      $('#prev-page').disabled = $('#next-page').disabled = true;
      if (back) history.pop(); else history.push(cursor);
      try { await page(target); } catch (e) { if (id === revision) { toast(e.message,true); setView('requests'); } }
    };
    $('#next-page').onclick = change(data.next,false);
    $('#prev-page').onclick = change(history.at(-1),true);
  }
  await page(null);
}

async function openRecord(record) {
  const origin = state.view, id = ++revision;
  $('#dashboard-refresh').hidden = true;
  $('#view-title').textContent = '请求详情'; $('#view-title').focus();
  $('#view').innerHTML = '<p role="status">正在读取请求…</p>';
  const back = `<button class="ghost back" data-go="${origin}">返回${TITLES[origin]}</button>`;
  try {
    const r = await api('/api/requests/'+encodeURIComponent(record));
    if (id !== revision) return;
    $('#view').innerHTML = `${back}<article class="card transcript"><h2>${esc(r.model)}</h2><p class="muted">${esc(formatTime(r.ts))} · ${esc(r.upstream)} · HTTP ${esc(r.status)}</p>${r.text ? `
      <section><h3>用户输入</h3><pre>${esc(r.text.user || '没有可记录的文本。')}</pre></section>
      <section><h3>AI 回复</h3><pre>${esc(r.text.assistant || '没有可记录的回复文本。')}</pre></section>${r.text.partial ? '<p class="muted">记录不完整：内容超出采集上限或传输未完整结束。</p>' : ''}` : '<div class="empty">本次请求未开启正文记录。</div>'}</article>`;
  } catch (e) { if (id === revision) $('#view').innerHTML = `${back}<p class="error" role="alert">${esc(e.message)}</p>`; }
}

/* ---------- 上游 ---------- */
async function renderUpstreams() {
  const id = revision;
  const { items } = await api("/api/upstreams");
  if (id !== revision) return;
  state.upstreams = items;
  const rows = items.map((u) => `
    <tr>
      <td><strong>${esc(u.name)}</strong></td>
      <td><code>${esc(u.baseUrl)}</code></td>
      <td><span class="badge">${esc(u.provider)}</span></td>
      <td>${esc(u.apiKeyHint || "—")}</td>
      <td>${u.overlayEnabled ? '<span class="badge ok">注入</span>' : '<span class="badge off">直通</span>'}</td>
      <td>${u.enabled ? '<span class="badge ok">启用</span>' : '<span class="badge off">停用</span>'}</td>
      <td class="inline">
        <button class="ghost small" data-edit="${esc(u.id)}">编辑</button>
        <button class="danger small" data-del="${esc(u.id)}">删除</button>
      </td>
    </tr>`).join("");

  $("#view").innerHTML = `
    <div class="card">
      <h3>上游列表</h3>
      <div class="table-wrap" role="region" aria-label="上游列表" tabindex="0"><table><thead><tr><th>名称</th><th>Base URL</th><th>协议</th><th>Key</th><th>Overlay</th><th>状态</th><th>操作</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="7" class="muted">还没有上游，先在下面新增一个。</td></tr>'}</tbody></table></div>
    </div>
    <div class="card">
      <h3>新增 / 编辑上游</h3>
      <form id="upstream-form">
        <input type="hidden" name="id">
        <div class="form-row">
          <label>名称<input name="name" required placeholder="DeepSeek 官方"></label>
          <label>Base URL<input name="baseUrl" required placeholder="https://api.deepseek.com/v1"></label>
          <label>协议
            <select name="provider">
              <option value="openai">openai（兼容）</option>
              <option value="anthropic">anthropic</option>
              <option value="gemini">gemini</option>
              <option value="openai-compatible">openai-compatible</option>
            </select>
          </label>
        </div>
        <div class="form-row">
          <label>API Key（编辑时留空 = 不改）<input name="apiKey" type="password" autocomplete="off" placeholder="sk-..."></label>
          <label>extraHeaders（JSON）<input name="extraHeaders" placeholder='{"x-foo":"bar"}'></label>
          <label>Overlay 注入<select name="overlayEnabled"><option value="1">开启</option><option value="0">关闭</option></select></label>
          <label>启用<select name="enabled"><option value="1">是</option><option value="0">否</option></select></label>
        </div>
        <div class="inline">
          <button type="submit">保存</button>
          <button type="button" class="ghost" id="upstream-reset">清空</button>
        </div>
      </form>
    </div>`;

  const form = $("#upstream-form");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = {
      name: field(form, "name").value,
      baseUrl: field(form, "baseUrl").value,
      provider: field(form, "provider").value,
      apiKey: field(form, "apiKey").value || undefined,
      extraHeaders: safeJson(field(form, "extraHeaders").value),
      overlayEnabled: field(form, "overlayEnabled").value === "1",
      enabled: field(form, "enabled").value === "1",
    };
    try {
      const id = field(form, "id").value;
      if (id) await api("/api/upstreams/" + encodeURIComponent(id), { method: "PUT", body });
      else await api("/api/upstreams", { method: "POST", body });
      toast("已保存");
      renderUpstreams();
    } catch (err) { toast(err.message, true); }
  });
  $("#upstream-reset").onclick = () => { form.reset(); field(form, "id").value = ""; };

  document.querySelectorAll("[data-edit]").forEach((b) => (b.onclick = () => {
    const u = state.upstreams.find((x) => x.id === b.dataset.edit);
    if (!u) return;
    field(form, "id").value = u.id;
    field(form, "name").value = u.name;
    field(form, "baseUrl").value = u.baseUrl;
    field(form, "provider").value = u.provider;
    field(form, "overlayEnabled").value = u.overlayEnabled ? "1" : "0";
    field(form, "enabled").value = u.enabled ? "1" : "0";
    field(form, "extraHeaders").value = JSON.stringify(u.extraHeaders || {});
    field(form, "apiKey").value = "";
    field(form, 'name').focus();
    toast("正在编辑：" + u.name);
  }));
  document.querySelectorAll("[data-del]").forEach((b) => (b.onclick = async () => {
    if (!confirm("确认删除这个上游？")) return;
    try { await api("/api/upstreams/" + encodeURIComponent(b.dataset.del), { method: "DELETE" }); renderUpstreams(); }
    catch (err) { toast(err.message, true); }
  }));
}

function safeJson(s) {
  if (!s || !String(s).trim()) return {};
  try { return JSON.parse(s); } catch (e) { return {}; }
}

/* ---------- 密钥 ---------- */
function upstreamLabel(u) {
  return `${u.name} · ${u.provider}${u.enabled ? "" : "（已停用）"}`;
}

function upstreamOptions(upstreams, selected = "") {
  const found = upstreams.some(u => u.id === selected);
  const placeholder = selected && !found ? "原上游不可选，请重新选择" : "请选择上游";
  return `<option value="" ${found ? "" : "selected"} disabled>${placeholder}</option>` + upstreams.map(u => {
    const label = upstreams.some(other => other.id !== u.id && other.name === u.name) ? upstreamLabel(u) : `${u.name}${u.enabled ? "" : "（已停用）"}`;
    return `<option value="${esc(u.id)}" ${selected === u.id ? "selected" : ""}>${esc(label)}</option>`;
  }).join("");
}

function bindKeyRouting(form, upstreams) {
  const byId = new Map(upstreams.map(u => [u.id, u]));
  const choices = $("#key-upstreams", form);
  const fallbacks = $("#key-fallbacks", form);
  const routes = $("#key-model-routes", form);
  const add = $("#add-key-route", form);
  let allowed = [];
  const selectedUpstreams = () => upstreams.filter(u => allowed.includes(u.id));
  const nameFor = id => byId.get(id)?.name || `已删除的上游（${id}）`;

  function showOrder(focusId) {
    fallbacks.innerHTML = allowed.map((id, i) => `<li><span>${esc(nameFor(id))}</span><div class="inline">
      <button type="button" class="ghost small" data-fallback="${esc(id)}" data-step="-1" aria-label="上移 ${esc(nameFor(id))}" ${i === 0 ? "disabled" : ""}>上移</button>
      <button type="button" class="ghost small" data-fallback="${esc(id)}" data-step="1" aria-label="下移 ${esc(nameFor(id))}" ${i === allowed.length - 1 ? "disabled" : ""}>下移</button>
      </div></li>`).join("");
    fallbacks.hidden = allowed.length < 2;
    if (focusId) [...fallbacks.querySelectorAll('[data-fallback]:not(:disabled)')].find(b => b.dataset.fallback === focusId)?.focus();
  }

  function refreshRouteOptions() {
    const list = selectedUpstreams();
    routes.querySelectorAll('select').forEach(select => {
      select.innerHTML = upstreamOptions(list, select.dataset.selection);
    });
    add.disabled = !list.length;
  }

  function setFirstRoute() {
    routes.querySelectorAll('[data-route-up]').forEach((button, i) => { button.disabled = i === 0; });
  }

  function addRoute({ model = "", upstreamId = "" } = {}) {
    const row = document.createElement("li");
    row.className = "routing-rule";
    row.innerHTML = `<label>模型模式<input name="routeModel" required maxlength="128" placeholder="deepseek-*" value="${esc(model)}"></label>
      <label>目标上游<select name="routeUpstream" required>${upstreamOptions(selectedUpstreams(), upstreamId)}</select></label>
      <div class="inline"><button type="button" class="ghost small" data-route-up>上移</button><button type="button" class="danger small" data-route-remove>移除</button></div>`;
    field(row, "routeUpstream").dataset.selection = upstreamId;
    routes.appendChild(row);
    setFirstRoute();
    return row;
  }

  choices.onchange = (e) => {
    const input = e.target;
    if (input.checked) allowed.push(input.value);
    else allowed = allowed.filter(id => id !== input.value);
    if (!byId.has(input.value)) input.setCustomValidity(input.checked ? "请取消选择已删除的上游" : "");
    showOrder();
    refreshRouteOptions();
  };
  fallbacks.onclick = (e) => {
    const button = e.target.closest('[data-fallback]');
    if (!button) return;
    const i = allowed.indexOf(button.dataset.fallback);
    const next = i + Number(button.dataset.step);
    [allowed[i], allowed[next]] = [allowed[next], allowed[i]];
    showOrder(button.dataset.fallback);
  };
  add.onclick = () => $("input", addRoute()).focus();
  routes.onchange = (e) => { if (e.target.matches('select')) e.target.dataset.selection = e.target.value; };
  routes.onclick = (e) => {
    const button = e.target.closest('button');
    if (!button) return;
    const row = button.closest("li");
    if (button.hasAttribute('data-route-up') && row.previousElementSibling) {
      routes.insertBefore(row, row.previousElementSibling);
      setFirstRoute();
      (button.disabled ? $("input", row) : button).focus();
    } else if (button.hasAttribute('data-route-remove')) {
      const next = row.nextElementSibling || row.previousElementSibling;
      row.remove();
      setFirstRoute();
      (next ? $("input", next) : add.disabled ? field(form, "name") : add).focus();
    }
  };

  return {
    show(key) {
      allowed = [...new Set(key?.upstreamIds ?? [])];
      const missing = allowed.filter(id => !byId.has(id));
      const choice = (id, label) => `<label class="upstream-choice"><input type="checkbox" name="upstreamIds" value="${esc(id)}" ${allowed.includes(id) ? "checked" : ""}><span>${esc(label)}</span></label>`;
      choices.innerHTML = upstreams.map(u => choice(u.id, upstreamLabel(u))).concat(missing.map(id => choice(id, nameFor(id)))).join("") || '<p class="muted">还没有上游。<button type="button" class="text-link" data-go="upstreams">去添加上游</button></p>';
      choices.querySelectorAll("input").forEach(input => { if (!byId.has(input.value)) input.setCustomValidity("请取消选择已删除的上游"); });
      showOrder();
      routes.replaceChildren();
      (key?.modelRoutes ?? []).forEach(addRoute);
      add.disabled = !selectedUpstreams().length;
    },
    values() {
      return {
        upstreamIds: allowed,
        modelRoutes: [...routes.children].map(row => ({ model: field(row, "routeModel").value.trim(), upstreamId: field(row, "routeUpstream").value })),
      };
    },
  };
}

async function renderKeys() {
  const id = revision;
  const [{ items }, { items: ups }] = await Promise.all([api("/api/keys"), api("/api/upstreams")]);
  if (id !== revision) return;
  const upName = (id) => ups.find((u) => u.id === id)?.name || `已删除的上游（${id}）`;
  const rows = items.map((k) => `
    <tr>
      <td><strong>${esc(k.name)}</strong><div class="muted"><code>${esc(k.tokenHash)}</code></div></td>
      <td class="mobile-wide"><small class="mobile-cell-label" aria-hidden="true">允许上游</small>${(k.upstreamIds || []).map((id) => `<span class="badge">${esc(upName(id))}</span>`).join(" ") || "—"}</td>
      <td class="mobile-wide"><small class="mobile-cell-label" aria-hidden="true">专属路由</small>${(k.modelRoutes || []).map((r) => `<div><code>${esc(r.model)}</code> → ${esc(upName(r.upstreamId))}</div>`).join("") || "—"}</td>
      <td><small class="mobile-cell-label" aria-hidden="true">已用</small>${esc(k.quotaUsed)}${k.quotaTotal ? " / " + esc(k.quotaTotal) : ""}</td>
      <td>${k.enabled ? '<span class="badge ok">启用</span>' : '<span class="badge off">停用</span>'}</td>
      <td class="inline">
        <button class="ghost small" data-kedit="${esc(k.id)}">编辑</button>
        <button class="danger small" data-kdel="${esc(k.id)}">删除</button>
      </td>
    </tr>`).join("");

  const secret = state.lastToken
    ? `<div class="secret">
        <p class="muted">「${esc(state.lastToken.name)}」的密钥只显示这一次，请立刻复制：</p>
        <div class="token-box" id="tok">${esc(state.lastToken.token)}</div>
        <div class="inline">
          <button class="ghost" id="copy-tok">复制</button>
          <button class="ghost" data-go="connect">检查连接 / 获取 Base URL</button>
          <button class="ghost" id="dismiss-tok">我已保存</button>
        </div>
      </div>`
    : "";

  $("#view").innerHTML = `
    <div class="card"><h3>密钥列表</h3>
      <div class="table-wrap policy-index" role="region" aria-label="密钥列表" tabindex="0"><table><thead><tr><th>名称</th><th>允许上游</th><th>模型路由</th><th>已用</th><th>状态</th><th>操作</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="6" class="muted">还没有密钥。</td></tr>'}</tbody></table></div>
    </div>
    <div class="card"><h3 id="key-form-title">新增密钥</h3>
      <form id="key-form">
        <input type="hidden" name="id">
        <div class="form-row">
          <label>名称<input name="name" required placeholder="我的客户端"></label>
          <label>模型白名单（逗号分隔，留空=不限）<input name="modelAllowlist" placeholder="deepseek-chat, deepseek-*"></label>
          <label>每分钟限流（0=不限）<input name="rateLimitPerMin" type="number" min="0" value="0"></label>
          <label>总额度（0=不限）<input name="quotaTotal" type="number" min="0" value="0"></label>
          <label>请求正文<select name="captureContent"><option value="0">仅记录摘要</option><option value="1">记录输入与回复（已获用户同意）</option></select></label>
          <label>启用<select name="enabled"><option value="1">是</option><option value="0">否</option></select></label>
        </div>
        <fieldset class="routing-group"><legend>允许上游</legend>
          <p class="muted">按名称勾选；不选则不能访问任何上游。没有匹配的路由时，按下方顺序使用第一个启用的上游。</p>
          <div class="upstream-choices" id="key-upstreams"></div>
          <ol class="fallback-order" id="key-fallbacks" aria-label="回退顺序"></ol>
        </fieldset>
        <fieldset class="routing-group"><legend>密钥专属模型路由</legend>
          <p class="muted">从上到下匹配，优先于全局路由。支持精确名称、末尾 <code>*</code> 或单独的 <code>*</code>。</p>
          <ol class="routing-rules" id="key-model-routes"></ol>
          <button type="button" class="ghost" id="add-key-route">添加专属路由</button>
        </fieldset>
        <div class="inline">
          <button type="submit">保存密钥</button>
          <button type="button" class="ghost" id="key-reset">重置表单</button>
        </div>
      </form>
      <div id="key-secret">${secret}</div>
    </div>`;

  const form = $("#key-form");
  const routing = bindKeyRouting(form, ups);
  const enabledUpstreams = ups.filter(u => u.enabled);
  const initialRouting = enabledUpstreams.length === 1 ? { upstreamIds: [enabledUpstreams[0].id], modelRoutes: [] } : undefined;
  routing.show(initialRouting);
  $("#key-reset").onclick = () => { form.reset(); field(form, "id").value = ""; $("#key-form-title").textContent = "新增密钥"; routing.show(initialRouting); };

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = {
      name: field(form, "name").value,
      ...routing.values(),
      modelAllowlist: String(field(form, "modelAllowlist").value || "").trim() || null,
      rateLimitPerMin: Number(field(form, "rateLimitPerMin").value || 0),
      quotaTotal: Number(field(form, "quotaTotal").value || 0),
      captureContent: field(form, 'captureContent').value === '1',
      enabled: field(form, "enabled").value === "1",
    };
    try {
      const id = field(form, "id").value;
      if (!id && !payload.upstreamIds.length) {
        toast('请先勾选至少一个允许上游，让新密钥能够访问模型。', true);
        return;
      }
      if (id) {
        await api("/api/keys/" + encodeURIComponent(id), { method: "PUT", body: payload });
        toast("已保存");
        renderKeys();
      } else {
        const r = await api("/api/keys", { method: "POST", body: payload });
        state.lastToken = { name: payload.name, token: r.plaintext };
        await renderKeys();
      }
    } catch (err) { toast(err.message, true); }
  });

  document.querySelectorAll("[data-kdel]").forEach((b) => (b.onclick = async () => {
    if (!confirm("确认删除这个密钥？")) return;
    try { await api("/api/keys/" + encodeURIComponent(b.dataset.kdel), { method: "DELETE" }); renderKeys(); }
    catch (err) { toast(err.message, true); }
  }));
  document.querySelectorAll("[data-kedit]").forEach((b) => (b.onclick = () => {
    const k = items.find((x) => x.id === b.dataset.kedit);
    if (!k) return;
    field(form, "id").value = k.id;
    field(form, "name").value = k.name;
    $("#key-form-title").textContent = `编辑密钥：${k.name}`;
    routing.show(k);
    field(form, "modelAllowlist").value = (k.modelAllowlist || []).join(",");
    field(form, "rateLimitPerMin").value = k.rateLimitPerMin ?? 0;
    field(form, "quotaTotal").value = k.quotaTotal ?? 0;
    field(form, 'captureContent').value = k.captureContent ? '1' : '0';
    field(form, "enabled").value = k.enabled ? "1" : "0";
    field(form, 'name').focus();
  }));

  if (state.lastToken) {
    const copy = $("#copy-tok");
    if (copy) copy.onclick = () => {
      navigator.clipboard.writeText(state.lastToken.token)
        .then(() => toast("已复制"))
        .catch(() => toast("复制失败，请手动选中复制", true));
    };
    const dismiss = $("#dismiss-tok");
    if (dismiss) dismiss.onclick = () => { state.lastToken = null; renderKeys(); };
  }
}

/* ---------- 路由 ---------- */
async function renderRoutes() {
  const id = revision;
  const [{ items }, { items: ups }] = await Promise.all([api("/api/routes"), api("/api/upstreams")]);
  if (id !== revision) return;
  const upName = (id) => {
    const upstream = ups.find(u => u.id === id);
    return upstream ? upstreamLabel(upstream) : `已删除的上游（${id}）`;
  };
  const rows = items.map((r) => `
    <tr><td><code>${esc(r.modelPattern)}</code></td><td class="mobile-wide"><small class="mobile-cell-label" aria-hidden="true">目标上游</small>${esc(upName(r.upstreamId))}</td><td><small class="mobile-cell-label" aria-hidden="true">优先级</small>${esc(r.priority)}</td>
    <td>${r.enabled ? '<span class="badge ok">启用</span>' : '<span class="badge off">停用</span>'}</td>
    <td class="inline"><button class="ghost small" data-redit="${esc(r.id)}">编辑</button> <button class="danger small" data-rdel="${esc(r.id)}">删除</button></td></tr>`).join("");
  $("#view").innerHTML = `
    <div class="card"><h3>全局路由</h3>
      <p class="muted">优先级数字越大越先匹配。全局路由不能让密钥访问未授权的上游。</p>
      <div class="table-wrap policy-index" role="region" aria-label="全局路由" tabindex="0"><table><thead><tr><th>模型</th><th>上游</th><th>优先级</th><th>状态</th><th>操作</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="5" class="muted">还没有路由。未命中时回退到密钥允许的上游。</td></tr>'}</tbody></table></div>
    </div>
    <div class="card"><h3 id="route-form-title">新增全局路由</h3>
      ${ups.length ? "" : '<p class="muted">先添加上游，再配置全局路由。<button type="button" class="text-link" data-go="upstreams">去添加上游</button></p>'}
      <form id="route-form">
        <input type="hidden" name="id">
        <div class="form-row">
          <label>模型模式<input name="modelPattern" required maxlength="128" placeholder="deepseek-*"></label>
          <label>目标上游<select name="upstreamId" required>${upstreamOptions(ups)}</select></label>
          <label>优先级<input name="priority" type="number" min="0" value="0"></label>
          <label>状态<select name="enabled"><option value="1">启用</option><option value="0">停用</option></select></label>
        </div>
        <div class="inline"><button type="submit" ${ups.length ? "" : "disabled"}>保存路由</button><button type="button" id="route-reset" class="ghost">重置表单</button></div>
      </form>
    </div>`;

  const form = $("#route-form");
  function showRoute(route) {
    form.reset();
    field(form, "id").value = route?.id ?? "";
    field(form, "modelPattern").value = route?.modelPattern ?? "";
    field(form, "upstreamId").innerHTML = upstreamOptions(ups, route?.upstreamId);
    field(form, "priority").value = route?.priority ?? 0;
    field(form, "enabled").value = route?.enabled === false ? "0" : "1";
    $("#route-form-title").textContent = route ? `编辑全局路由：${route.modelPattern}` : "新增全局路由";
    field(form, "modelPattern").focus();
  }
  $("#route-reset").onclick = () => showRoute();
  document.querySelectorAll("[data-redit]").forEach((b) => (b.onclick = () => showRoute(items.find(r => r.id === b.dataset.redit))));
  form.onsubmit = async (e) => {
    e.preventDefault();
    const routeId = field(form, "id").value;
    const body = {
      modelPattern: field(form, "modelPattern").value.trim(),
      upstreamId: field(form, "upstreamId").value,
      priority: Number(field(form, "priority").value || 0),
      enabled: field(form, "enabled").value === "1",
    };
    try {
      await api(routeId ? "/api/routes/" + encodeURIComponent(routeId) : "/api/routes", { method: routeId ? "PUT" : "POST", body });
      toast("路由已保存");
      if (id === revision) await renderRoutes();
    } catch (err) { toast(err.message, true); }
  };
  document.querySelectorAll("[data-rdel]").forEach((b) => (b.onclick = async () => {
    if (!confirm("确认删除这条全局路由？")) return;
    try { await api("/api/routes/" + encodeURIComponent(b.dataset.rdel), { method: "DELETE" }); renderRoutes(); }
    catch (err) { toast(err.message, true); }
  }));
}

/* ---------- 设置 ---------- */
async function renderSettings() {
  const id = revision;
  const o = await api("/api/settings");
  if (id !== revision) return;
  const srcLabel = { env: "环境变量（覆盖面板）", db: "数据库（面板）", "db-cached": "数据库缓存（降级）", bundled: "内置包" }[o.source] || o.source || "—";
  const eff = o.effective || o;
  const envWarn = o.envOverride
    ? `<div class="section-head"><p class="error">检测到 OVERLAY_SYSTEM / OVERLAY_TAIL / OVERLAY_PREFILL 环境变量：面板里的值被覆盖，实际生效的是 env 值。</p></div>`
    : "";
  $("#view").innerHTML = `
    <div class="card"><h3>提示词注入（Overlay）</h3>
      <p class="muted">环境变量 OVERLAY_SYSTEM / OVERLAY_TAIL / OVERLAY_PREFILL 存在时会逐字段覆盖这里的值。</p>
      ${envWarn}
      <dl class="monitor-lines">
        <div><dt>生效来源</dt><dd>${esc(srcLabel)}</dd></div>
        <div><dt>实际生效长度</dt><dd>system ${esc((eff.system || "").length)} / tail ${esc((eff.tail || "").length)} / prefill ${esc((eff.prefill || "").length)}</dd></div>
      </dl>
      <form id="settings-form">
        <label>system（整段替换调用方 system / developer）<textarea name="system" rows="6">${esc(o.system)}</textarea></label>
        <label>tail（作为独立 user 消息追加在末尾）<textarea name="tail" rows="3">${esc(o.tail)}</textarea></label>
        <label>prefill（前缀续写，留空关闭）<textarea name="prefill" rows="2">${esc(o.prefill)}</textarea></label>
        <p class="muted">prefill 只对显式关闭思考的 DeepSeek 请求生效（thinking: {type:"disabled"}）；v4-pro / flash 默认思考时不会发送。</p>
        <div class="inline"><button type="submit">保存</button></div>
      </form>
    </div>`;
  $("#settings-form").onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api("/api/settings", { method: "PUT", body: { system: fd.get("system"), tail: fd.get("tail"), prefill: fd.get("prefill") } });
      toast("已保存");
    } catch (err) { toast(err.message, true); }
  };
}

/* ---------- 日志 ---------- */
async function renderLogs() {
  const id = revision;
  const { items } = await api("/api/logs?limit=50");
  if (id !== revision) return;
  $("#view").innerHTML = `<div class="card"><div class="section-head"><h3>审计日志</h3><button class="ghost small" id="logs-refresh">${icon('refresh')}刷新</button></div>
    <p class="muted">近七天的登录与配置变更，最多显示 50 条。聊天调用请看请求记录。</p>${logsTable(items)}</div>`;
  $("#logs-refresh").onclick = () => setView('logs');
}

function logsTable(items) {
  if (!items || !items.length) return `<div class="empty">${icon('logs')}暂无日志。</div>`;
  const rows = items.map((l) => `<tr><td>${esc(new Date(l.ts * 1000).toLocaleString())}</td><td>${esc(l.actor)}</td><td>${esc(l.action)}</td><td><code>${esc(l.detail)}</code></td><td>${esc(l.ip)}</td></tr>`).join("");
  return `<div class="table-wrap" role="region" aria-label="日志记录" tabindex="0"><table><thead><tr><th>时间</th><th>来源</th><th>动作</th><th>详情</th><th>IP</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

/* ---------- 启动 ---------- */
function showStartup(title, html) {
  revision++;
  state.lastToken = null;
  $('#view').replaceChildren();
  $('#app').classList.add('hidden');
  $('#login').classList.add('hidden');
  $('#startup').classList.remove('hidden');
  $('#startup-title').textContent = title;
  $('#startup-detail').innerHTML = html;
  $('#startup-retry').classList.remove('hidden');
}

async function checkReadiness() {
  try {
    const response = await fetch('/ready', { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(15000) });
    const readiness = await response.json().catch(() => null);
    if (response.ok && readiness?.ok === true) return true;
    if (!readiness || !Array.isArray(readiness.issues)) throw new Error('未能取得部署检查结果，请确认当前 Worker 已更新到模板版本。');
    const problems = readiness.issues.map(issue => `<li><code>${esc(issue.field)}</code><span>${esc(issue.message)}</span></li>`).join('');
    const configProblem = readiness.issues.some(issue => !['DB', 'ASSETS'].includes(issue.field));
    const databaseProblem = readiness.issues.some(issue => issue.field === 'DB');
    const assetsProblem = readiness.issues.some(issue => issue.field === 'ASSETS');
    showStartup('部署还差一步', `<p>请先完成以下配置，再登录控制台：</p><ul class="readiness-issues">${problems || '<li>服务尚未就绪，请稍后重新检查。</li>'}</ul>
      ${configProblem ? '<div class="setup-help"><h2>补充运行时密钥</h2><p>打开 Cloudflare → Workers & Pages → 当前 Worker → Settings → <strong>Variables and Secrets</strong>，按上方字段添加或修改，类型选择 <strong>Secret</strong>，保存并部署。</p><p>请使用运行时设置；Build variables and secrets 中的值不会自动传入 Worker。</p><p><a href="/setup" target="_blank" rel="noopener">打开本地密钥生成工具</a>，生成两组独立随机值。已有部署请保留原 MASTER_ENCRYPTION_KEY。</p></div>' : ''}
      ${databaseProblem ? '<div class="setup-help"><h2>检查数据库绑定</h2><p>在当前 Worker 的 Bindings 中确认 D1 绑定名称为 <code>DB</code>。数据库会自动初始化；绑定修正或服务恢复后，点击重新检查。</p></div>' : ''}
      ${assetsProblem ? '<div class="setup-help"><h2>检查静态文件</h2><p>使用仓库提供的完整 Wrangler 配置重新部署，确认静态文件绑定名称为 <code>ASSETS</code>。</p></div>' : ''}`);
    return false;
  } catch (error) {
    showStartup('暂时无法检查部署', `<p class="error">${esc(error.name === 'TimeoutError' ? '连接超时，请稍后重试。' : error.message)}</p><p class="muted">请确认 Worker 部署已完成，当前地址正确且网络可达。</p>`);
    return false;
  }
}

async function initialize() {
  const button = $('#startup-retry');
  button.disabled = true;
  try {
    if (!(await checkReadiness())) return;
    try {
      await api('/api/auth/me');
      showApp();
    } catch (error) {
      if (error.status === 401) showLogin();
      else showStartup('登录服务暂不可用', `<p class="error">${esc(error.status === 403 ? '请先通过此 Worker 的 Cloudflare Access 验证，再刷新页面。' : error.message)}</p>`);
    }
  } finally { button.disabled = false; }
}

$('#startup-retry').onclick = initialize;
$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#login-error").textContent = "";
  try {
    await api("/api/auth/login", { method: "POST", body: { password: $("#password").value } });
    $("#password").value = "";
    showApp();
  } catch (err) {
    if (err.status === 503 && !(await checkReadiness())) return;
    $("#login-error").textContent = err.message;
  }
});

$("#logout").onclick = async () => {
  try { await api("/api/auth/logout", { method: "POST" }); } catch (e) {}
  showLogin();
};

document.querySelectorAll('[data-icon]').forEach(el => { el.innerHTML = icon(el.dataset.icon); });
const mobile = matchMedia('(max-width: 740px)');
function setNavigation(expanded) {
  $('#app').classList.toggle('nav-expanded', expanded);
  $('#menu').setAttribute('aria-expanded', String(expanded));
}
setNavigation(!mobile.matches);
mobile.addEventListener('change', () => setNavigation(!mobile.matches));
$('#menu').onclick = () => setNavigation(!$('#app').classList.contains('nav-expanded'));
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && mobile.matches && $('#app').classList.contains('nav-expanded')) { setNavigation(false); $('#menu').focus(); }
});
function navigate(view) { setView(view); $('#view-title').focus(); }
document.querySelectorAll('#nav button').forEach(b => {
  b.title = b.textContent;
  b.setAttribute('aria-label', b.textContent);
  b.innerHTML = icon(b.dataset.view) + `<span>${b.textContent}</span>`;
  b.onclick = () => navigate(b.dataset.view);
});
$('#view').onclick = e => { const link = e.target.closest('[data-go], [data-record]'); if (!link) return; if (link.dataset.go) navigate(link.dataset.go); else openRecord(link.dataset.record); };
$('#dashboard-refresh').onclick = () => setView('stats');

initialize();
