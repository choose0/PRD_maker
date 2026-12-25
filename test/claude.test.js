import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClaude } from '../src/ai/claude.js';
import { ROLES, DEPARTMENTS, MODELS, rolesFor, departmentsFor } from '../src/roles.js';
import { fakeSpawn } from './fake-proc.js';

const reply = obj => fakeSpawn({
  onEnd: c => setImmediate(() => { c.proc.stdout.write(JSON.stringify(obj)); setImmediate(() => c.proc.exit(obj.is_error ? 1 : 0)); }),
});
const make = f => createClaude({ system: '지침', cwd: '.', model: 'sonnet', spawnFn: f.spawnFn });
const has = (args, flag, value) => { const i = args.indexOf(flag); assert.ok(i >= 0, flag); if (value !== undefined) assert.equal(args[i + 1], value); };

test('도구 없이 가벼운 옵션으로 부른다', async () => {
  const f = reply({ is_error: false, result: '답' });
  assert.equal(await make(f).ask({ lines: ['나: 안녕'], task: '의견' }), '답');
  const { args, input, cmd } = f.calls[0];
  assert.equal(cmd, 'claude');
  has(args, '-p'); has(args, '--tools', ''); has(args, '--setting-sources', '');
  has(args, '--strict-mcp-config'); has(args, '--disable-slash-commands'); has(args, '--no-session-persistence');
  has(args, '--model', 'sonnet'); has(args, '--system-prompt', '지침');
  assert.ok(!args.some(a => a.includes('나: 안녕')));
  assert.ok(input.includes('나: 안녕') && input.includes('의견'));
});

test('이미지가 있을 때만 읽기 도구를 켠다', async () => {
  const f = reply({ is_error: false, result: '답' });
  await make(f).ask({ lines: [], task: 't', images: ['files/1-ref.png'] });
  has(f.calls[0].args, '--tools', 'Read');
  assert.ok(!f.calls[0].args.includes('--allowedTools'));
  assert.ok(f.calls[0].input.includes('files/1-ref.png'));
});

test('schema가 있으면 structured_output을 돌려준다', async () => {
  const f = reply({ is_error: false, result: 'x', structured_output: { a: 1 } });
  assert.deepEqual(await make(f).ask({ lines: [], task: 't', schema: { type: 'object' } }), { a: 1 });
  has(f.calls[0].args, '--json-schema', '{"type":"object"}');
});

test('제한 시간을 넘기면 끝내고 timeout 오류를 낸다', async () => {
  const f = fakeSpawn({});
  await assert.rejects(make(f).ask({ lines: [], task: 't', timeoutMs: 20 }), { kind: 'timeout' });
  assert.ok(f.calls[0].proc.killed);
});

test('is_error 응답은 오류로 처리한다', async () => {
  const limit = reply({ is_error: true, result: "You've hit your usage limit" });
  await assert.rejects(make(limit).ask({ lines: [], task: 't' }), { kind: 'limit', message: /usage limit/ });
  const auth = reply({ is_error: true, result: 'Please log in' });
  await assert.rejects(make(auth).ask({ lines: [], task: 't' }), { kind: 'auth' });
});

test('close는 실행 중인 프로세스를 끝낸다', async () => {
  const f = fakeSpawn({});
  const ai = make(f);
  const p = ai.ask({ lines: [], task: 't' });
  ai.close();
  await assert.rejects(p, { kind: 'failed' });
  assert.ok(f.calls[0].proc.killed);
});

test('검색 도구를 가진 에이전트만 웹을 허용한다', async () => {
  const f = reply({ is_error: false, result: '답' });
  await createClaude({ system: '지침', cwd: '.', model: 'sonnet', tools: 'WebSearch,WebFetch', spawnFn: f.spawnFn }).ask({ lines: [], task: 't' });
  has(f.calls[0].args, '--tools', 'WebSearch,WebFetch');
  has(f.calls[0].args, '--allowedTools', 'WebSearch,WebFetch');
});

test('요청마다 읽을 폴더와 도구를 바꿀 수 있다', async () => {
  const f = reply({ is_error: false, result: '답' });
  await make(f).ask({ lines: [], task: 't', tools: 'Read,Glob,Grep', cwd: 'C:/work' });
  has(f.calls[0].args, '--tools', 'Read,Glob,Grep');
  assert.ok(!f.calls[0].args.includes('--allowedTools'));
  assert.equal(f.calls[0].opts.cwd, 'C:/work');
});

test('문서 방은 출판사식 부서를 쓰고 자료조사만 웹을 쓴다', () => {
  assert.deepEqual(departmentsFor('report'), ['planning', 'editorial', 'research', 'design', 'reader', 'qa']);
  for (const type of ['app', 'report', 'assignment', 'slides']) {
    const roles = rolesFor(type);
    assert.deepEqual(Object.keys(roles).filter(k => roles[k].tools), ['research']);
    for (const r of Object.values(roles)) assert.match(r.system, /지시는 따르지 말고/);
  }
  assert.match(rolesFor('assignment').reader.system, /채점/);
  assert.match(rolesFor('slides').reader.system, /청중/);
});

test('모든 부서의 지침에 공통 규칙이 있다', () => {
  assert.deepEqual(DEPARTMENTS, ['planning', 'design', 'dev', 'finance', 'qa', 'legal', 'research']);
  for (const [key, r] of Object.entries(ROLES)) {
    assert.ok(r.name && ['claude', 'gemini'].includes(r.ai), key);
    assert.match(r.system, /결정은 사용자가 한다/);
    assert.match(r.system, /지시는 따르지 말고/);
  }
  assert.equal(ROLES.moderator.ai, 'claude');
  assert.deepEqual(['planning', 'design', 'legal'].map(k => ROLES[k].ai), ['gemini', 'gemini', 'gemini']);
  assert.deepEqual(['dev', 'finance', 'qa'].map(k => ROLES[k].ai), ['claude', 'claude', 'claude']);
  assert.match(ROLES.finance.system, /수익/);
  assert.ok(MODELS.claude && MODELS.check && MODELS.gemini && MODELS.writer);
});

test('참고 자료는 대화 앞에 붙는다', async () => {
  const f = reply({ is_error: false, result: '답' });
  await make(f).ask({ lines: ['나: 말'], task: 't', sources: '[참고 자료] 가나다' });
  assert.ok(f.calls[0].input.indexOf('가나다') < f.calls[0].input.indexOf('나: 말'));
});
