'use strict';

const $ = id => document.getElementById(id);
const names = { persona: '人格设定', rules: '全局与项目规则', hooks: 'Hooks', context: '上下文组装', requests: '请求查看' };
const editor = $('editor');
const scope = { rules: 'global', hooks: 'global' };
let page = 'persona', directory = null, file = null, active = null, configRevision = null, busy = false;
let person = null, configPath = '', people = [], extraFiles = new Set(), legacyRows = [];
let rawHooks = false, hookFields = {}, previewDirectory = null, requestInfo = null;
let composition = null, compositionFields = [];
const formEdits = () => Object.fromEntries(Object.entries(hookFields).map(([id, fields]) => [
  id, { enabled: fields.enabled.checked, text: fields.text.value, matcher: fields.matcher?.value ?? '',
    timeout: fields.timeout.value === '' ? null : Number(fields.timeout.value),
    limit: fields.limit?.value ? Number(fields.limit.value) : '' }
]));
function changed() {
  if (page === 'context') return contextEdits().length > 0;
  if (!file || page === 'requests') return false;
  if (page !== 'hooks' || rawHooks) return editor.value !== file.text;
  return Object.entries(formEdits()).some(([id, edit]) => {
    const saved = file.settings[id];
    return edit.enabled !== saved.enabled || (edit.enabled && (
      edit.text !== saved.text || edit.matcher !== (saved.filter ? saved.matcher : '') ||
      edit.timeout !== saved.timeout || edit.limit !== saved.limit
    ));
  });
}
const discard = () => !changed() || window.confirm('放弃当前文件未保存的修改？');
const basename = value => value.split(/[/\\]/).pop();
const getDir = () => scope[page] === 'project' ? directory : null;

async function api(method, ...args) {
  const reply = await window.local[method](...args);
  if (!reply.ok) throw new Error(reply.error);
  return reply.value;
}
function message(text, error = false) {
  const node = $(page === 'context' ? 'context-status' : page === 'requests' ? 'request-status' : 'status');
  node.textContent = text;
  node.title = '';
  node.classList.toggle('error', error);
}
function hint(text) {
  $('hint').textContent = text;
  $('hint').hidden = !text;
}
function controls() {
  for (const button of document.querySelectorAll('button, select')) button.disabled = busy;
  const onPersona = page === 'persona';
  editor.disabled = busy || !file;
  $('save').disabled = busy || !changed();
  $('apply-persona').disabled = busy || page !== 'persona' || !file?.exists || changed() || file.path === active || !file.text.trim();
  $('default-persona').disabled = busy || !active || changed();
  $('persons').disabled = busy || !people.length;
  $('apply-persona').hidden = $('default-persona').hidden = !onPersona;
  $('hook-form-mode').disabled = busy || !!file?.invalid;
  $('record-toggle').disabled = busy || !requestInfo || requestInfo.invalid;
  $('context-save').disabled = busy || !composition || !contextEdits().length;
  for (const fields of Object.values(hookFields)) {
    fields.enabled.disabled = busy;
    fields.text.disabled = busy || !fields.enabled.checked;
    for (const control of [fields.matcher, fields.timeout, fields.limit]) {
      if (control) control.disabled = busy || !fields.enabled.checked;
    }
  }
}
async function run(operation) {
  if (busy) return;
  busy = true;
  controls();
  try { await operation(); }
  catch (error) {
    if ($('name-dialog').open) $('name-error').textContent = error.message;
    else message(error.message, true);
  } finally { busy = false; controls(); }
}
function showFile(data, extraHint = '') {
  file = data;
  editor.value = data?.text ?? '';
  editor.placeholder = data && page === 'hooks' ? '{\n  "hooks": {}\n}' : '请选择或新建要编辑的文件';
  $('filename').textContent = data ? basename(data.path) : (page === 'persona' ? '内置指令' : '未选择项目');
  $('file-path').textContent = data?.path ?? '';
  $('badge').textContent = data ? (data.exists ? (page === 'persona' && data.path === active ? '当前人格' : '本地文件') : '尚未创建') : (page === 'persona' ? '默认' : '项目');
  $('events').replaceChildren();
  $('events').hidden = !data?.summary?.length;
  for (const item of data?.summary ?? []) {
    const tag = document.createElement('span');
    tag.textContent = item.event + ' · ' + item.count;
    $('events').append(tag);
  }
  hint(extraHint);
  message('');
  renderHooks();
}
function renderHooks() {
  const onHooks = page === 'hooks' && !!file;
  const formMode = onHooks && !rawHooks;
  $('hook-mode').hidden = !onHooks;
  $('hook-form').hidden = !formMode;
  editor.hidden = formMode;
  $('save').textContent = onHooks ? '保存 Hooks' : '保存';
  $('hook-form-mode').setAttribute('aria-pressed', String(!rawHooks));
  $('hook-raw-mode').setAttribute('aria-pressed', String(rawHooks));
  $('hook-managed-note').textContent = onHooks && !file.invalid && file.unmanaged ? file.unmanaged + ' 个其他处理器将保留' : '';
  $('hook-form').replaceChildren();
  hookFields = {};
  if (!formMode) return;
  let group = '';
  for (const [id, setting] of Object.entries(file.settings)) {
    if (group !== setting.group) {
      group = setting.group;
      const heading = document.createElement('h2');
      heading.className = 'hook-group';
      heading.textContent = group;
      $('hook-form').append(heading);
    }
    const card = document.createElement('section');
    card.className = 'hook-row';
    const title = document.createElement('label');
    title.className = 'hook-title';
    const name = document.createElement('strong');
    name.textContent = setting.label;
    const event = document.createElement('code');
    event.textContent = setting.event + (id === 'compact' ? ' · compact' : '');
    const effect = document.createElement('span');
    effect.className = 'badge';
    effect.textContent = { context: '模型上下文', notice: '界面提示', log: '本地记录' }[setting.mode];
    const enabled = document.createElement('input');
    enabled.type = 'checkbox';
    enabled.checked = setting.enabled;
    title.append(name, event, effect, enabled);
    const text = document.createElement('textarea');
    text.rows = 2;
    text.setAttribute('aria-label', setting.label + '的文本');
    text.placeholder = { context: '补充给模型的文本', notice: '显示在 Codex 的提示', log: '写入 hook-notes 的备注' }[setting.mode];
    text.value = setting.text;
    card.append(title, text);
    let matcher;
    const advanced = document.createElement('details');
    advanced.className = 'hook-advanced';
    const summary = document.createElement('summary');
    summary.textContent = '匹配与限制';
    advanced.append(summary);
    if (setting.filter) {
      matcher = document.createElement('input');
      matcher.maxLength = 256;
      matcher.setAttribute('aria-label', setting.label + '的匹配规则');
      matcher.className = 'tool-match';
      matcher.placeholder = setting.filter + '（留空全部匹配）';
      matcher.value = setting.matcher;
      advanced.append(matcher);
    }
    const numberField = (label, value, min, max) => {
      const wrapper = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'number'; input.min = min; input.max = max; input.value = value;
      wrapper.append(label, input);
      advanced.append(wrapper);
      return input;
    };
    const timeout = numberField('超时（秒）', setting.timeout, 1, ['Interrupt', 'SessionEnd'].includes(setting.event) ? 3 : 600);
    const limit = setting.mode === 'context' ? numberField('补充上下文上限（Token）', setting.limit, 0, Number.MAX_SAFE_INTEGER) : null;
    if (limit) limit.placeholder = 'Codex 默认';
    card.append(advanced);
    card.addEventListener('input', controls);
    hookFields[id] = { enabled, text, matcher, timeout, limit };
    $('hook-form').append(card);
  }
  const requestLink = document.createElement('button');
  requestLink.className = 'hook-group quiet';
  requestLink.textContent = '请求发送前 / 请求结束 → 请求查看';
  requestLink.onclick = () => { if (discard()) run(async () => { page = 'requests'; await loadPage(); }); };
  $('hook-form').append(requestLink);
}
async function loadPersonas(selection = person) {
  showFile(null);
  const result = await api('list');
  active = result.active; configPath = result.config; configRevision = result.revision;
  if (active) extraFiles.add(active);
  const entries = new Map(result.files.map(item => [item.path, item.name]));
  for (const path of extraFiles) if (!entries.has(path)) entries.set(path, basename(path));
  people = [...entries];
  person = entries.has(selection) ? selection : active ?? people[0]?.[0] ?? null;
  $('persons').replaceChildren();
  for (const [path, name] of people) $('persons').add(new Option(name + (path === active ? '（当前）' : ''), path));
  if (!people.length) $('persons').add(new Option('没有人格文件', ''));
  if (person) $('persons').value = person;
  const context = (active ? 'config.toml 当前指向：' + active : 'config.toml 未指定人格文件，使用 Codex 内置指令。') +
    (result.deprecated ? ' 检测到旧版人格配置键。' : '');
  showFile(person ? await api('readPersona', person) : null, context);
  $('file-path').title = configPath;
}
async function loadScoped() {
  showFile(null);
  const projectMode = scope[page] === 'project';
  $('global').setAttribute('aria-pressed', String(!projectMode));
  $('project').setAttribute('aria-pressed', String(projectMode));
  $('choose-project').hidden = !projectMode;
  $('choose-project').textContent = directory ? '更换目录' : '选择目录';
  $('project-path').textContent = projectMode ? directory ?? '' : '';
  if (projectMode && !directory) { showFile(null, '先选择项目目录。'); return; }
  const override = $('rules-kind').value === 'override';
  if (page === 'rules') {
    const data = await api('readRules', getDir(), override);
    showFile(data, data.overridden ? '同目录的 AGENTS.override.md 优先。' : (data.exists ? '' : '保存时创建此规则文件。'));
  } else {
    const data = await api('readHooks', getDir());
    if (data.invalid) rawHooks = true;
    const info = [data.invalid ? '当前 JSON 或 Hook 结构有误；修正后即可保存。' : '',
      data.inline ? '同一配置层还在 config.toml 声明了 Hooks，Codex 会合并；请留意重复规则。' : '',
      projectMode ? '项目 Hook 随 Codex 项目信任加载；保存后在 Codex 中审阅。' : '保存后在 Codex 中重新加载并审阅 Hook。'];
    showFile(data, info.filter(Boolean).join(' '));
  }
}
async function loadPage() {
  $('title').textContent = names[page];
  for (const button of document.querySelectorAll('.nav')) {
    button.classList.toggle('active', button.dataset.page === page);
    if (button.dataset.page === page) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
  }
  $('persona-controls').hidden = page !== 'persona';
  $('scope-controls').hidden = !['rules', 'hooks'].includes(page);
  $('rules-kind-label').hidden = page !== 'rules';
  $('editor-shell').hidden = ['requests', 'context'].includes(page);
  $('context-settings').hidden = page !== 'context';
  $('requests').hidden = page !== 'requests';
  if (page === 'requests') { file = null; await loadRequests(); return; }
  if (page === 'context') { file = null; await loadContext(); return; }
  showFile(null);
  if (page === 'persona') await loadPersonas(); else await loadScoped();
}
function saved(result) {
  const text = result.changed ? '已保存。' + (result.backup ? ' 原文件已备份。' : '') : '内容没有变化。';
  message(text);
  $('status').title = result.backup ?? '';
}
async function save() {
  if (!file || !changed()) return;
  const text = editor.value, revision = file.revision;
  const result = page === 'persona' ? await api('writePersona', file.path, revision, text)
    : page === 'rules' ? await api('writeRules', getDir(), $('rules-kind').value === 'override', revision, text)
    : rawHooks ? await api('writeHooks', getDir(), revision, text)
    : await api('writeHookForm', getDir(), revision, formEdits());
  if (page === 'persona') await loadPersonas(file.path); else await loadScoped();
  saved(result);
}
function setHookMode(raw) {
  if (!file || rawHooks === raw || !discard()) return;
  rawHooks = raw;
  editor.value = file.text;
  renderHooks();
  controls();
}
$('hook-form-mode').onclick = () => setHookMode(false);
$('hook-raw-mode').onclick = () => setHookMode(true);

function contextEdits() {
  return compositionFields.flatMap(({ select, name, type, original }) => {
    const value = select.value === 'default' ? null : select.value === 'true';
    return value === original ? [] : [{ type, name, value }];
  });
}
function renderContext(config) {
  composition = config;
  compositionFields = [];
  for (const [type, container, rows] of [['block', 'context-blocks', config.blocks], ['server', 'context-servers', config.servers]]) {
    const body = $(container);
    body.replaceChildren();
    for (const row of rows) {
      const wrap = document.createElement('label');
      wrap.className = 'context-row';
      const name = document.createElement('span');
      name.textContent = row.label ?? row.name;
      const select = document.createElement('select');
      select.add(new Option('沿用默认', 'default'));
      select.add(new Option(type === 'server' ? '启用' : '包含', 'true'));
      select.add(new Option(type === 'server' ? '停用' : '省略', 'false'));
      select.value = row.value === null ? 'default' : String(row.value);
      select.onchange = controls;
      wrap.append(name, select);
      body.append(wrap);
      compositionFields.push({ select, name: row.key ?? row.name, type, original: row.value });
    }
    if (!rows.length) {
      const empty = document.createElement('p');
      empty.className = 'fine';
      empty.textContent = '全局 config.toml 未配置 MCP 服务。';
      body.append(empty);
    }
  }
  message(config.path);
}
async function loadContext() {
  composition = null;
  compositionFields = [];
  $('context-blocks').replaceChildren(); $('context-servers').replaceChildren();
  renderContext(await api('contextSettings'));
}
$('context-save').onclick = () => run(async () => {
  if (!composition) return;
  const result = await api('saveContext', composition.revision, contextEdits());
  renderContext(result.settings);
  message(result.changed ? '已保存。可重新生成预览；新会话读取后生效。' : '配置没有变化。');
  $('context-status').title = result.backup ?? '';
});
$('context-preview').onclick = () => { if (discard()) run(async () => { page = 'requests'; await loadPage(); }); };

async function loadRequests() {
  requestInfo = await api('requestRows');
  $('record-toggle').textContent = requestInfo.recording ? '停止记录' : '启用记录';
  $('record-note').textContent = requestInfo.invalid ? '全局 hooks.json 有误，请先修复。' :
    (requestInfo.recording ? '已写入全局 Hooks。Codex 加载并信任后才会记录。' : '未配置记录。启用后只保存请求元数据，不保存消息正文或凭据。');
  const body = $('request-rows');
  body.replaceChildren();
  if (!requestInfo.rows.length) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = 5;
    cell.textContent = '暂无请求事件';
  }
  for (const entry of requestInfo.rows) {
    const row = body.insertRow();
    const time = new Date(entry.time);
    const tokens = entry.token_usage;
    const values = [
      Number.isNaN(time.valueOf()) ? '—' : time.toLocaleString(),
      entry.model || '—',
      entry.event === 'PreModelRequest' ? '尝试开始' : ({ completed: '完成', failed: '失败', cancelled: '取消' }[entry.status] || '尝试结束'),
      (entry.turn_id || entry.request_id || '—') + (entry.attempt_number ? ' · #' + entry.attempt_number : ''),
      tokens ? [tokens.input_tokens, tokens.output_tokens].map(value => value ?? '—').join(' / ') : '—'
    ];
    for (const value of values) row.insertCell().textContent = value;
    row.cells[3].title = [entry.thread_id, entry.turn_id, entry.request_id, entry.kind].filter(Boolean).join('\n');
  }
}
$('reload-requests').onclick = () => run(loadRequests);
$('record-toggle').onclick = () => run(async () => {
  if (!requestInfo) return;
  const enable = !requestInfo.recording;
  if (enable && !window.confirm('在全局 hooks.json 中加入两个请求记录 Hook？只在本机记录模型、轮次、状态和用量。')) return;
  await api('requestRecord', requestInfo.revision, enable);
  await loadRequests();
  message(enable ? '已保存。请在 Codex 重新加载并审阅这两个 Hook。' : '已移除记录 Hook。Codex 重新加载后生效，已有记录保留。');
});
$('preview-directory').onclick = () => run(async () => {
  const selection = await api('chooseProject');
  if (!selection) return;
  previewDirectory = selection;
  $('preview-dir').textContent = selection;
  $('prompt-preview').value = '';
});
$('make-preview').onclick = () => run(async () => {
  $('prompt-preview').value = '';
  message('正在请求 Codex 组装预览…');
  const result = await api('requestPreview', previewDirectory);
  $('preview-dir').textContent = result.dir;
  $('prompt-preview').value = result.text;
  message('预览已生成；未保存到本应用的记录。');
});

for (const button of document.querySelectorAll('.nav')) button.onclick = () => {
  if (page !== button.dataset.page && discard()) run(async () => { page = button.dataset.page; await loadPage(); });
};
$('reload').onclick = () => { if (discard()) run(loadPage); };
$('backups').onclick = () => run(() => api('openBackups'));
editor.oninput = controls;
$('save').onclick = () => run(save);
$('persons').onchange = () => {
  const selection = $('persons').value;
  if (!discard()) { $('persons').value = person; return; }
  run(() => loadPersonas(selection));
};
$('choose-persona').onclick = () => {
  if (!discard()) return;
  run(async () => { const selected = await api('choosePersona'); if (selected) { extraFiles.add(selected.path); await loadPersonas(selected.path); } });
};
async function nameDialog(importing) {
  legacyRows = importing ? await api('legacy') : [];
  if (importing && !legacyRows.length) { message('未找到已保存的旧插件人格。'); return; }
  $('dialog-title').textContent = importing ? '导入旧插件人格' : '新建人格';
  $('legacy-label').hidden = !importing;
  $('legacy-profiles').replaceChildren(...legacyRows.map(item => new Option(item.name, item.id)));
  $('persona-name').value = legacyRows[0]?.name ?? '';
  $('name-error').textContent = '';
  $('name-dialog').showModal();
  $('persona-name').focus();
}
$('create-persona').onclick = () => { if (discard()) run(() => nameDialog(false)); };
$('import-persona').onclick = () => { if (discard()) run(() => nameDialog(true)); };
$('legacy-profiles').onchange = () => { $('persona-name').value = legacyRows.find(p => p.id === $('legacy-profiles').value)?.name ?? ''; };
$('close-dialog').onclick = () => $('name-dialog').close();
$('make-persona').onclick = () => run(async () => {
  const name = $('persona-name').value;
  const created = legacyRows.length ? await api('importPersona', $('legacy-profiles').value, name) : await api('createPersona', name);
  $('name-dialog').close();
  await loadPersonas(created.path);
  message(legacyRows.length ? '已导入副本，尚未应用。' : '已创建，尚未应用。');
});
$('persona-name').onkeydown = event => { if (event.key === 'Enter') $('make-persona').click(); };
async function apply(target) {
  const result = await api('applyPersona', target, configRevision);
  await loadPersonas();
  message(result.changed ? 'config.toml 已更新。请新开 Codex 聊天确认加载。' : '配置没有变化。');
  $('status').title = result.backup ?? '';
}
$('apply-persona').onclick = () => {
  if (file && !changed() && window.confirm('用此文件作为 Codex 基础指令？仅修改全局 config.toml 的 model_instructions_file。')) run(() => apply(file.path));
};
$('default-persona').onclick = () => {
  if (window.confirm('移除全局 model_instructions_file，改用内置指令？现有人格文件会保留。')) run(() => apply(null));
};
function switchScope(next) {
  if (scope[page] !== next && discard()) run(async () => {
    scope[page] = next;
    await loadScoped();
  });
}
$('global').onclick = () => switchScope('global');
$('project').onclick = () => switchScope('project');
$('choose-project').onclick = () => {
  if (!discard()) return;
  run(async () => { const selection = await api('chooseProject'); if (selection) { directory = selection; await loadScoped(); } });
};
$('rules-kind').onchange = () => {
  const select = $('rules-kind');
  if (discard()) run(loadScoped); else select.value = select.value === 'override' ? 'base' : 'override';
};
window.addEventListener('beforeunload', event => { if (!discard()) { event.preventDefault(); event.returnValue = false; } });
run(async () => { $('home').textContent = (await api('overview')).home; await loadPage(); });
