'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const local = require('./local.cjs');

const base = path.join(local.home, 'persona-desktop');
const legacyRuntime = path.join(base, 'hooks', 'hook-runner-v1.cjs');
const runtime = path.join(base, 'hooks', 'hook-runner-v2.cjs');
const logDir = path.join(base, 'request-events');
const prefix = 'Codex Persona · ';
const definitions = {
  start: { group: '会话', label: '会话启动 / 恢复', event: 'SessionStart', matcher: '^(startup|resume)$', filter: '来源：startup / resume / clear / fork' },
  prompt: { group: '会话', label: '每轮用户消息', event: 'UserPromptSubmit' },
  stop: { group: '会话', label: '本轮结束前', event: 'Stop', mode: 'notice' },
  interrupt: { group: '会话', label: '用户中断', event: 'Interrupt', mode: 'notice', timeout: 3 },
  end: { group: '会话', label: '会话结束', event: 'SessionEnd', mode: 'log', filter: '结束原因：other', timeout: 3 },
  preCompact: { group: '上下文压缩', label: '开始压缩', event: 'PreCompact', mode: 'notice', filter: '触发方式：manual / auto' },
  postCompact: { group: '上下文压缩', label: '完成压缩', event: 'PostCompact', mode: 'notice', filter: '触发方式：manual / auto' },
  compact: { group: '上下文压缩', label: '压缩后补充上下文', event: 'SessionStart', matcher: '^compact$' },
  toolBefore: { group: '工具', label: '工具调用前', event: 'PreToolUse', filter: '工具名，例如 ^Bash$' },
  permission: { group: '工具', label: '工具审批请求', event: 'PermissionRequest', mode: 'notice', filter: '工具名，例如 ^Bash$' },
  toolAfter: { group: '工具', label: '工具调用后', event: 'PostToolUse', filter: '工具名，例如 ^Bash$' },
  subagentStart: { group: '子智能体', label: '子智能体启动', event: 'SubagentStart', filter: '子智能体类型' },
  subagentStop: { group: '子智能体', label: '子智能体结束前', event: 'SubagentStop', mode: 'notice', filter: '子智能体类型' },
  requestBefore: { event: 'PreModelRequest', record: true },
  requestAfter: { event: 'PostModelRequest', record: true }
};
const notes = Object.entries(definitions).filter(([, d]) => !d.record);
const requests = ['requestBefore', 'requestAfter'];
const winPowerShell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const launch = winPowerShell + ' -NoLogo -NoProfile -NonInteractive -EncodedCommand ';

function executable(name) {
  const isCodex = name === 'codex.exe';
  const appBins = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin');
  function isFile(file) { try { return fs.statSync(file).isFile(); } catch { return false; } }
  for (const value of (process.env.PATH ?? '').split(path.delimiter)) {
    const dir = value.trim().replace(/^"|"$/g, '');
    if (path.isAbsolute(dir)) {
      const candidate = path.join(dir, name);
      if (isFile(candidate)) return candidate;
    }
  }
  if (isCodex && appBins && fs.existsSync(appBins)) {
    if (isFile(path.join(appBins, name))) return path.join(appBins, name);
    const dirs = fs.readdirSync(appBins, { withFileTypes: true })
      .filter(item => item.isDirectory() && /^[a-f0-9]+$/i.test(item.name))
      .map(item => path.join(appBins, item.name, name)).filter(isFile)
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    if (dirs.length) return dirs[0];
  }
  throw new Error('未找到 ' + name + '。请确认已安装，并在新的终端或桌面会话中启动应用。');
}
const quote = value => "'" + value.replaceAll("'", "''") + "'";
function makeHandler(id, text, options = {}) {
  if (/[^\w:\\.-]/.test(winPowerShell)) throw new Error('当前 Windows PowerShell 路径不适用于此 Hook 配置。');
  const d = definitions[id];
  const node = executable('node.exe');
  const data = Buffer.from(text, 'utf8').toString('base64url');
  const encoding = '$OutputEncoding = [Text.UTF8Encoding]::new($false); [Console]::InputEncoding = $OutputEncoding; [Console]::OutputEncoding = $OutputEncoding; ';
  const command = encoding + '[Console]::In.ReadToEnd() | ' +
    '& ' + quote(node) + ' ' + quote(runtime) + ' ' + quote(id) + ' ' + quote(data) + '; exit $LASTEXITCODE';
  return {
    type: 'command', command: launch + Buffer.from(command, 'utf16le').toString('base64'),
    timeout: options.timeout ?? d.timeout ?? 10, statusMessage: prefix + id,
    ...(options.limit !== '' && options.limit != null ? { additionalContextLimit: options.limit } : {})
  };
}
function readManaged(handler, event) {
  const id = typeof handler.statusMessage === 'string' && handler.statusMessage.startsWith(prefix) ? handler.statusMessage.slice(prefix.length) : '';
  if (!Object.hasOwn(definitions, id) || definitions[id].event !== event || handler.type !== 'command' ||
      typeof handler.command !== 'string' || !handler.command.startsWith(launch)) return null;
  const decoded = Buffer.from(handler.command.slice(launch.length), 'base64').toString('utf16le');
  const tail = decoded.match(/ '([a-zA-Z]+)' '([a-zA-Z0-9_-]*)'; exit \$LASTEXITCODE$/);
  if (tail?.[1] !== id || ![runtime, legacyRuntime].some(file => decoded.includes(' ' + quote(file) + ' '))) return null;
  return { id, text: Buffer.from(tail[2], 'base64url').toString('utf8') };
}
function readForm(project) {
  const info = local.hooks(project);
  const settings = Object.fromEntries(notes.map(([id, d]) => [id, {
    ...d, mode: d.mode ?? 'context', enabled: false, text: '', matcher: d.matcher ?? '',
    timeout: d.timeout ?? 10, limit: ''
  }]));
  let unmanaged = 0;
  const found = new Set();
  if (info.exists && !info.invalid) {
    for (const [event, groups] of Object.entries(JSON.parse(info.text).hooks)) {
      for (const group of groups) for (const handler of group.hooks) {
        const managed = readManaged(handler, event);
        if (!managed) { unmanaged++; continue; }
        found.add(managed.id);
        if (settings[managed.id]) Object.assign(settings[managed.id], {
          enabled: true, text: managed.text, matcher: group.matcher ?? '',
          timeout: handler.timeout ?? definitions[managed.id].timeout ?? 10, limit: handler.additionalContextLimit ?? ''
        });
      }
    }
  }
  return { ...info, settings, unmanaged, recording: requests.every(id => found.has(id)) };
}
function changeHooks(project, revision, edits, recording) {
  const file = local.inspect(local.hookPath(project));
  if (file.revision !== revision) throw new Error('hooks.json 已被其他程序修改，请重新读取。');
  if (file.exists) local.parseHooks(file.text);
  const doc = file.exists ? JSON.parse(file.text) : { hooks: {} };
  const updates = new Map();
  if (edits !== null) {
    const previous = readForm(project).settings;
    for (const [id, d] of notes) {
      const form = edits?.[id];
      if (!form || typeof form.enabled !== 'boolean' || typeof form.text !== 'string' || typeof form.matcher !== 'string') throw new Error('Hook 表单数据无效。');
      if (!form.enabled) { if (previous[id].enabled) updates.set(id, null); continue; }
      if (!form.text.trim() || Buffer.byteLength(form.text, 'utf8') > 1000) throw new Error(d.label + '：请输入文本，且不超过 1000 字节。');
      const matcher = d.filter ? form.matcher.trim() : (d.matcher ?? '');
      if (matcher?.length > 256) throw new Error(d.label + '：匹配规则请控制在 256 字以内。');
      if (matcher && matcher !== '*') try { new RegExp(matcher); } catch { throw new Error(d.label + '：匹配规则不是有效的正则表达式。'); }
      if (!Number.isSafeInteger(form.timeout) || form.timeout < 1 || form.timeout > (d.timeout ?? 600)) throw new Error(d.label + '：超时秒数无效。');
      if (form.limit !== '' && (d.mode || !Number.isSafeInteger(form.limit) || form.limit < 0)) throw new Error(d.label + '：上下文上限无效。');
      const old = previous[id];
      if (old.enabled && old.text === form.text && (d.filter ? old.matcher : matcher) === matcher &&
          old.timeout === form.timeout && old.limit === form.limit) continue;
      updates.set(id, { matcher, handler: makeHandler(id, form.text, form) });
    }
  }
  if (recording !== null) {
    if (typeof recording !== 'boolean' || project !== null) throw new Error('请求记录仅支持全局 Hooks。');
    for (const id of requests) updates.set(id, recording ? { handler: makeHandler(id, '') } : null);
  }
  for (const [event, groups] of Object.entries(doc.hooks)) {
    const kept = groups.flatMap(group => {
      const handlers = group.hooks.filter(handler => !updates.has(readManaged(handler, event)?.id));
      if (handlers.length === group.hooks.length) return [group];
      return handlers.length ? [{ ...group, hooks: handlers }] : [];
    });
    if (kept.length) doc.hooks[event] = kept; else if (groups.length) delete doc.hooks[event];
  }
  for (const [id, value] of updates) {
    if (!value) continue;
    const groups = (doc.hooks[definitions[id].event] ??= []);
    groups.push({ ...(value.matcher ? { matcher: value.matcher } : {}), hooks: [value.handler] });
  }
  if (JSON.stringify(doc) === JSON.stringify(file.exists ? JSON.parse(file.text) : { hooks: {} })) return { changed: false, backup: null };
  if ([...updates.values()].some(Boolean)) {
    local.folder(base); local.folder(path.dirname(runtime));
    const source = fs.readFileSync(path.join(__dirname, 'hook-runner.cjs'), 'utf8');
    const present = local.inspect(runtime);
    if (present.exists && present.text !== source.replace(/\r\n/g, '\n')) throw new Error('Hook 运行脚本已被外部修改；请先检查该文件。');
    if (!present.exists) local.save(runtime, null, source);
  }
  return local.writeHooks(project, revision, JSON.stringify(doc, null, 2) + '\n');
}
function logRows() {
  local.folder(base); local.folder(logDir);
  const files = fs.existsSync(logDir) ? fs.readdirSync(logDir, { withFileTypes: true })
    .filter(item => item.isFile() && /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(item.name)).map(item => item.name).sort().reverse() : [];
  const rows = [];
  for (const name of files.slice(0, 7)) {
    const target = path.join(logDir, name);
    const fd = fs.openSync(target, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const buffer = Buffer.alloc(Math.min(size, 256 * 1024));
      const from = size - buffer.length;
      const n = fs.readSync(fd, buffer, 0, buffer.length, from);
      const lines = buffer.toString('utf8', 0, n).split('\n');
      if (from) lines.shift();
      for (const line of lines.reverse()) {
        if (!line) continue;
        try {
          const item = JSON.parse(line);
          if (['PreModelRequest', 'PostModelRequest'].includes(item?.event)) rows.push(item);
        } catch { /* incomplete log line */ }
        if (rows.length >= 100) return rows;
      }
    } finally { fs.closeSync(fd); }
  }
  return rows;
}
function preview(project) {
  return new Promise((resolve, reject) => {
    const dir = project ?? require('node:os').homedir();
    execFile(executable('codex.exe'), ['debug', 'prompt-input'], {
      cwd: dir, shell: false, windowsHide: true, timeout: 30000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8'
    }, (error, stdout) => {
      if (error) { reject(new Error(error.killed ? '上下文预览超时或超过输出限制。' : 'Codex 上下文预览失败（退出码 ' + (error.code ?? '未知') + '）。')); return; }
      try { resolve({ dir, text: JSON.stringify(JSON.parse(stdout), null, 2) }); }
      catch { reject(new Error('Codex 没有返回有效的上下文 JSON。')); }
    });
  });
}
module.exports = { readForm, changeHooks, logRows, preview };
