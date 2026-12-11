'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { homedir } = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { parse, stringify } = require('smol-toml');

const home = path.resolve(process.env.CODEX_HOME || path.join(homedir(), '.codex'));
const config = path.join(home, 'config.toml');
const managed = path.join(home, 'persona-desktop', 'personas');
const backups = path.join(home, 'persona-desktop', 'backups');
const maxBytes = 1024 * 1024;
const key = 'model_instructions_file';
const knownPersonas = new Set();
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const decode = bytes => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
const folder = (dir) => {
  try {
    const info = fs.lstatSync(dir);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('目标目录不是普通目录：' + dir);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
};
function inspect(file) {
  try {
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('目标不是普通文件：' + file);
    if (info.size > maxBytes) throw new Error('文件超过 1 MiB，请使用外部编辑器。');
    const bytes = fs.readFileSync(file);
    const raw = decode(bytes);
    return { path: file, exists: true, revision: hash(bytes), bytes, raw, text: raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n') };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { path: file, exists: false, revision: null, bytes: null, raw: '', text: '' };
  }
}
function publicFile(file) {
  return { path: file.path, text: file.text, revision: file.revision, exists: file.exists };
}
function save(file, revision, contents, raw = false) {
  const before = inspect(file);
  if (before.revision !== revision) throw new Error('文件已被其他程序修改。请重新读取后再保存。');
  if (typeof contents !== 'string' || Buffer.byteLength(contents, 'utf8') > maxBytes) throw new Error('文本超过 1 MiB 或格式无效。');
  let output = contents;
  if (!raw) {
    output = output.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
    if (before.raw.includes('\r\n')) output = output.replace(/\n/g, '\r\n');
    if (before.raw.startsWith('\uFEFF')) output = '\uFEFF' + output;
  }
  if (before.exists && before.raw === output) return { file: publicFile(before), backup: null, changed: false };
  let backup = null;
  if (before.exists) {
    fs.mkdirSync(backups, { recursive: true });
    backup = path.join(backups, new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8) + '-' + path.basename(file) + '.bak');
    fs.writeFileSync(backup, before.bytes, { flag: 'wx' });
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), '.' + path.basename(file) + '.' + randomUUID() + '.tmp');
  try {
    fs.writeFileSync(tmp, output, { flag: 'wx', encoding: 'utf8' });
    if (inspect(file).revision !== revision) throw new Error('文件在保存期间发生变化，已中止。');
    fs.renameSync(tmp, file);
  } finally { try { fs.unlinkSync(tmp); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
  return { file: publicFile(inspect(file)), backup, changed: true };
}
const parseConfig = raw => parse(raw.replace(/^\uFEFF/, ''));
function currentPersona() {
  const file = inspect(config);
  const parsed = parseConfig(file.raw);
  const value = parsed[key];
  if (value !== undefined && typeof value !== 'string') throw new Error('config.toml 中的人格路径不是字符串。');
  const active = value ? path.resolve(home, value.replace(/^~(?=[/\\])/, homedir())) : null;
  if (active) knownPersonas.add(active);
  return { active, config, revision: file.revision, deprecated: parsed.experimental_instructions_file !== undefined };
}
function personaFile(file) {
  if (typeof file !== 'string' || !knownPersonas.has(file)) throw new Error('请先选中人格文件。');
  return publicFile(inspect(file));
}
function pointPersona(file, revision) {
  if (file !== null && (!personaFile(file).text.trim())) throw new Error('请先保存非空的人格内容。');
  const before = inspect(config);
  if (before.revision !== revision) throw new Error('config.toml 已变化，请刷新后再应用。');
  const modelConfig = parseConfig(before.raw);
  if (modelConfig.experimental_instructions_file !== undefined) throw new Error('检测到旧版 experimental_instructions_file，请先在 config.toml 中处理旧键。');
  const line = file === null ? '' : stringify({ [key]: file.replaceAll('\\', '/') }).trimEnd();
  const raw = before.raw;
  const newline = raw.includes('\r\n') ? '\r\n' : '\n';
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = raw.slice(bom.length);
  let next = body;
  if (!Object.hasOwn(modelConfig, key)) {
    if (file === null) return { ...currentPersona(), changed: false, backup: null };
    next = line + newline + body;
  } else {
    const matches = [...body.matchAll(/^[ \t]*model_instructions_file[ \t]*=[ \t]*(?:"(?:[^"\\\r\n]|\\[^\r\n])*"|'[^'\r\n]*')([ \t]*(?:#[^\r\n]*)?)(?=\r?$)/gm)];
    if (matches.length !== 1) throw new Error('人格路径使用了非常规 TOML 写法，请先改为单行配置。');
    const match = matches[0];
    next = body.slice(0, match.index) + line + match[1] + body.slice(match.index + match[0].length);
  }
  const expected = { ...modelConfig };
  if (file === null) delete expected[key]; else expected[key] = file.replaceAll('\\', '/');
  if (!isDeepStrictEqual({ ...parseConfig(next) }, expected)) throw new Error('解析后发现其他 TOML 配置可能受影响，已中止。');
  const result = save(config, revision, bom + next, true);
  return { ...currentPersona(), backup: result.backup, changed: result.changed };
}
function registerPersona(file) {
  if (!/\.(md|txt)$/i.test(file)) throw new Error('请选择 Markdown 或文本文件。');
  const resolved = path.resolve(file);
  knownPersonas.add(resolved);
  return personaFile(resolved);
}
function createPersona(name, text = '') {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 64 || /[<>:"/\\|?*\x00-\x1F]/.test(name) || /[. ]$/.test(name.trim()) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name.trim()))
    throw new Error('请输入有效的人格名称（最多 64 字）。');
  folder(path.dirname(managed)); folder(managed);
  const file = path.join(managed, name.trim() + '.md');
  if (inspect(file).exists) throw new Error('同名人格已存在。');
  save(file, null, text);
  return registerPersona(file);
}
function listPersonas() {
  folder(path.dirname(managed)); folder(managed);
  if (!fs.existsSync(managed)) return [];
  return fs.readdirSync(managed, { withFileTypes: true }).filter(e => e.isFile() && e.name.toLowerCase().endsWith('.md'))
    .map(e => { const file = path.join(managed, e.name); knownPersonas.add(file); return { name: e.name.slice(0, -3), path: file }; });
}
function seedProfiles() {
  const state = inspect(path.join(home, 'dragon-persona', 'state.json'));
  if (!state.exists) return [];
  const profiles = JSON.parse(state.text).profiles ?? {};
  return Object.entries(profiles).flatMap(([id, profile]) => (
    profile && typeof profile.name === 'string' ? [{ id, name: profile.name }] : []
  ));
}
function importPersona(id, name) {
  const file = inspect(path.join(home, 'dragon-persona', 'state.json'));
  const profiles = file.exists ? JSON.parse(file.text).profiles ?? {} : {};
  if (!Object.hasOwn(profiles, id)) throw new Error('旧插件的人格已不存在。');
  const profile = profiles[id];
  const text = [profile.base, profile.style, profile.custom].filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()).join('\n\n');
  return createPersona(name, text ? text + '\n' : '');
}
function scopePath(project) { return project === null ? home : project; }
function rulePath(project, override) { return path.join(scopePath(project), override ? 'AGENTS.override.md' : 'AGENTS.md'); }
function rules(project, override) {
  const file = publicFile(inspect(rulePath(project, override)));
  return { ...file, overridden: !override && !!inspect(rulePath(project, true)).text.trim() };
}
function hookPath(project) {
  if (project === null) return path.join(home, 'hooks.json');
  const dir = path.join(project, '.codex');
  folder(dir);
  return path.join(dir, 'hooks.json');
}
function parseHooks(text) {
  const doc = JSON.parse(text);
  const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
  if (!object(doc) || !object(doc.hooks)) throw new Error('需要一个包含 hooks 对象的 JSON。');
  return Object.entries(doc.hooks).map(([event, groups]) => {
    if (!Array.isArray(groups) || groups.some(g => !object(g) || !Array.isArray(g.hooks) || g.hooks.some(h => !object(h) || typeof h.type !== 'string')))
      throw new Error(event + ' 需要匹配器数组，每组须包含 hooks 数组，处理器须声明 type。');
    return { event, count: groups.reduce((n, group) => n + group.hooks.length, 0) };
  });
}
function hooks(project) {
  const file = publicFile(inspect(hookPath(project)));
  let summary = [], invalid = false, inline = false;
  if (file.exists) try { summary = parseHooks(file.text); } catch { invalid = true; }
  try { inline = Object.hasOwn(parseConfig(inspect(path.join(path.dirname(file.path), 'config.toml')).raw), 'hooks'); } catch { /* 文件未能解析时仍可编辑 hooks.json */ }
  return { ...file, summary, invalid, inline };
}

module.exports = { home, backups, inspect, save, folder, parseHooks, hookPath, currentPersona, personaFile, pointPersona, registerPersona, listPersonas, createPersona, seedProfiles, importPersona,
  writePersona: (file, revision, text) => { personaFile(file); return save(file, revision, text); },
  rules,
  writeRules: (project, override, revision, text) => ({ ...save(rulePath(project, override), revision, text), file: rules(project, override) }),
  hooks,
  writeHooks: (project, revision, text) => { parseHooks(text); return { ...save(hookPath(project), revision, text), file: hooks(project) }; }
};
