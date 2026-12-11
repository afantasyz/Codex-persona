'use strict';

const fs = require('node:fs');
const path = require('node:path');
const eventNames = {
  start: 'SessionStart', compact: 'SessionStart', prompt: 'UserPromptSubmit',
  toolBefore: 'PreToolUse', toolAfter: 'PostToolUse',
  stop: 'Stop', interrupt: 'Interrupt', end: 'SessionEnd', preCompact: 'PreCompact',
  postCompact: 'PostCompact', permission: 'PermissionRequest',
  subagentStart: 'SubagentStart', subagentStop: 'SubagentStop',
  requestBefore: 'PreModelRequest', requestAfter: 'PostModelRequest'
};
const notices = new Set(['stop', 'interrupt', 'preCompact', 'postCompact', 'permission', 'subagentStop']);
const [id, encodedText] = process.argv.slice(2);
function append(folder, record) {
  const logs = path.join(__dirname, '..', folder);
  fs.mkdirSync(logs, { recursive: true });
  if (!fs.lstatSync(logs).isDirectory()) return;
  const target = path.join(logs, record.time.slice(0, 10) + '.jsonl');
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.size > 4 * 1024 * 1024)) return;
  fs.appendFileSync(target, JSON.stringify(record) + '\n', { encoding: 'utf8', mode: 0o600 });
}

async function main() {
  if (!Object.hasOwn(eventNames, id)) return;
  const name = eventNames[id];
  if (!id.startsWith('request')) {
    for await (const _ of process.stdin) { /* drain the event; contents are unused */ }
    const text = Buffer.from(encodedText ?? '', 'base64url').toString('utf8');
    if (!text.trim()) return;
    if (id === 'end') append('hook-notes', { time: new Date().toISOString(), event: name, text });
    else if (notices.has(id)) process.stdout.write(JSON.stringify({ systemMessage: text }));
    else process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: name, additionalContext: text } }));
    return;
  }
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 100_000) return;
  }
  const event = JSON.parse(input);
  if (event.hook_event_name !== name) return;
  const now = new Date().toISOString();
  const record = { time: now, event: name };
  for (const key of ['model', 'session_id', 'thread_id', 'turn_id', 'agent_id', 'agent_type', 'request_id', 'kind', 'status']) {
    if (typeof event[key] === 'string') record[key] = event[key].slice(0, 160);
  }
  if (Number.isSafeInteger(event.attempt_number)) record.attempt_number = event.attempt_number;
  if (event.token_usage && typeof event.token_usage === 'object') {
    record.token_usage = Object.fromEntries(Object.entries(event.token_usage).filter(([key, n]) =>
      /^(?:input|output|total|cached_input|reasoning_output)_tokens$/.test(key) && Number.isSafeInteger(n) && n >= 0
    ));
  }
  append('request-events', record);
}
main().catch(error => { process.stderr.write('Codex Persona 请求记录失败：' + (error.code ?? 'invalid event')); process.exitCode = 1; });
