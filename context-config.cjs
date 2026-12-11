'use strict';

const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { parse } = require('smol-toml');
const { home, inspect, save } = require('./local.cjs');
const filePath = path.join(home, 'config.toml');

const blocks = {
  include_apps_instructions: '应用说明',
  include_collaboration_mode_instructions: '协作模式说明',
  include_environment_context: '工作目录与运行环境',
  include_environment_context_time: '日期和时区'
};
const read = raw => {
  try { return parse(raw.replace(/^\uFEFF/, '')); }
  catch { throw new Error('config.toml 解析失败，请先检查 TOML 格式。'); }
};
const configured = value => typeof value === 'boolean' ? value : null;
const table = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function readSettings() {
  const source = inspect(filePath);
  const config = read(source.raw);
  return {
    revision: source.revision, path: filePath,
    blocks: Object.entries(blocks).map(([key, label]) => ({ key, label, value: configured(config[key]) })),
    servers: Object.entries(config.mcp_servers ?? {}).filter(([, server]) => table(server))
      .map(([name, server]) => ({ name, value: configured(server.enabled) }))
  };
}
const readAt = (doc, chain) => chain.reduce((value, key) => value?.[key], doc);
function isHeader(line, chain) {
  if (!/^[ \t]*\[(?!\[)/.test(line)) return false;
  try {
    const result = parse(line + '\n__persona_probe__ = true');
    let branch = result;
    for (const key of chain) {
      if (!table(branch) || Object.keys(branch).length !== 1 || !Object.hasOwn(branch, key)) return false;
      branch = branch[key];
    }
    return table(branch) && Object.keys(branch).length === 1 && branch.__persona_probe__ === true;
  } catch { return false; }
}
function replaceBoolean(raw, chain, value) {
  const expected = read(raw);
  const parent = readAt(expected, chain.slice(0, -1));
  const key = chain.at(-1);
  if (!table(parent)) throw new Error('配置表不存在：' + chain.slice(0, -1).join('.'));
  const existing = Object.hasOwn(parent, key);
  if (value === null ? !existing : parent[key] === value) return raw;
  if (value === null) delete parent[key]; else parent[key] = value;
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = raw.slice(bom.length);
  const newline = body.includes('\r\n') ? '\r\n' : '\n';
  const lines = body.split(/\r?\n/);
  let begin = 0;
  if (chain.length > 1) {
    const headers = lines.map((line, i) => isHeader(line, chain.slice(0, -1)) ? i : -1).filter(i => i >= 0);
    if (headers.length !== 1) throw new Error('请先把 ' + chain.slice(0, -1).join('.') + ' 整理成独立的 TOML 表。');
    begin = headers[0] + 1;
  }
  const end = lines.findIndex((line, i) => i >= begin && /^[ \t]*\[/.test(line));
  const limit = end < 0 ? lines.length : end;
  const pattern = new RegExp('^([ \\t]*' + key + '[ \\t]*=[ \\t]*)(?:true|false)([ \\t]*(?:#.*)?)$');
  if (existing) {
    const candidates = lines.map((line, index) => index >= begin && index < limit && pattern.test(line) ? index : -1).filter(i => i >= 0);
    if (candidates.length !== 1) throw new Error('请先将 ' + chain.join('.') + ' 整理成单行布尔选项。');
    const index = candidates[0];
    const [, prefix, suffix] = lines[index].match(pattern);
    if (value === null) {
      const commentAt = suffix.indexOf('#');
      if (commentAt < 0) lines.splice(index, 1); else lines[index] = suffix.slice(commentAt);
    } else lines[index] = prefix + String(value) + suffix;
  } else lines.splice(begin, 0, key + ' = ' + String(value));
  const result = bom + lines.join(newline);
  if (!isDeepStrictEqual(read(result), expected)) throw new Error('修改可能影响其他配置，已中止保存。');
  return result;
}
function writeSettings(revision, entries) {
  const before = inspect(filePath);
  if (revision !== before.revision) throw new Error('config.toml 已变化，请重新读取后再保存。');
  if (!Array.isArray(entries) || entries.length > 200) throw new Error('设置列表格式无效。');
  const base = read(before.raw);
  let raw = before.raw;
  for (const item of entries) {
    if (!item || (item.value !== null && typeof item.value !== 'boolean')) throw new Error('设置值无效。');
    let chain;
    if (item.type === 'block' && Object.hasOwn(blocks, item.name)) chain = [item.name];
    else if (item.type === 'server' && typeof item.name === 'string' && Object.hasOwn(base.mcp_servers ?? {}, item.name) &&
        !['__proto__', 'constructor', 'prototype'].includes(item.name)) chain = ['mcp_servers', item.name, 'enabled'];
    else throw new Error('未知的上下文选项。');
    raw = replaceBoolean(raw, chain, item.value);
  }
  if (raw === before.raw) return { changed: false, settings: readSettings() };
  const result = save(filePath, revision, raw, true);
  return { changed: result.changed, backup: result.backup, settings: readSettings() };
}
module.exports = { readSettings, writeSettings };
