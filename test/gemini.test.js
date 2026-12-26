import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGemini } from '../src/ai/gemini.js';
import { fakeSpawn } from './fake-proc.js';

const result = (response, status = 'SUCCESS', error) => JSON.stringify({ event: 'result', result: { status, response, error } }) + '\n';
// 입력 한 줄마다 answer(프로세스 번호, 내용)을 돌려주는 가짜 agy
function fake(answer = () => result('답')) {
  let buf = new Map();
  const f = fakeSpawn({
    onData: (c, d) => {
      const s = (buf.get(c) ?? '') + d;
      const parts = s.split('\n'); buf.set(c, parts.pop());
      for (const line of parts) {
        const msg = JSON.parse(line);
        (c.turns ??= []).push(msg.message.content);
        const out = answer(f.calls.indexOf(c), c.turns.length, c);
        if (out !== null) setImmediate(() => c.proc.stdout.write(out));
      }
    },
  });
  return f;
}
const make = f => createGemini({ system: '지침', cwd: '.', model: 'm', spawnFn: f.spawnFn });

test('두 번째 질문은 같은 프로세스에 새 대화만 보낸다', async () => {
  const f = fake();
  const ai = make(f);
  await ai.ask({ lines: ['첫 발언'], task: '질문1' });
  await ai.ask({ lines: ['첫 발언', '둘째 발언'], task: '질문2' });
  assert.equal(f.calls.length, 1);
  const [a, b] = f.calls[0].turns;
  assert.ok(a.includes('지침') && a.includes('첫 발언'));
  assert.ok(b.includes('둘째 발언') && !b.includes('첫 발언') && !b.includes('지침'));
  const { args, cmd } = f.calls[0];
  assert.equal(cmd, 'agy');
  assert.ok(args.includes('--sandbox') && !args.includes('--mode'));
  assert.deepEqual(args.slice(-6), ['--input-format', 'stream-json', '--output-format', 'stream-json', '-p', '']);
});

test('프로세스가 죽으면 새로 켜고 전체 대화를 보낸다', async () => {
  const f = fake();
  const ai = make(f);
  await ai.ask({ lines: ['첫 발언'], task: 't' });
  f.calls[0].proc.exit(1);
  await ai.ask({ lines: ['첫 발언', '둘째'], task: 't' });
  assert.equal(f.calls.length, 2);
  assert.ok(f.calls[1].turns[0].includes('첫 발언') && f.calls[1].turns[0].includes('지침'));
});

test('답하기 전에 죽으면 failed 오류를 낸다', async () => {
  const f = fake((i, n, c) => { setImmediate(() => c.proc.exit(1)); return null; });
  await assert.rejects(make(f).ask({ lines: [], task: 't' }), { kind: 'failed' });
});

test('동시에 부르면 한 번에 하나씩 처리한다', async () => {
  const f = fake(() => null);
  const ai = make(f);
  const p1 = ai.ask({ lines: [], task: '하나' });
  const p2 = ai.ask({ lines: [], task: '둘' });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(f.calls[0].turns.length, 1);
  f.calls[0].proc.stdout.write(result('A'));
  assert.equal(await p1, 'A');
  await new Promise(r => setTimeout(r, 20));
  f.calls[0].proc.stdout.write(result('B'));
  assert.equal(await p2, 'B');
});

test('여러 조각으로 온 한글 출력을 올바르게 합친다', async () => {
  const f = fake(() => null);
  const p = make(f).ask({ lines: [], task: 't' });
  await new Promise(r => setTimeout(r, 10));
  const bytes = Buffer.from('{"event":"init"}\n' + result('한글 답변'));
  for (let i = 0; i < bytes.length; i += 2) f.calls[0].proc.stdout.write(bytes.subarray(i, i + 2));
  assert.equal(await p, '한글 답변');
});

test('ERROR 결과와 제한 시간을 AiError로 알린다', async () => {
  const bad = fake(() => result('', 'ERROR', 'quota exceeded'));
  await assert.rejects(make(bad).ask({ lines: [], task: 't' }), { kind: 'limit', message: /quota/ });
  const slow = fake((i) => (i === 0 ? null : result('두 번째')));
  const ai = make(slow);
  await assert.rejects(ai.ask({ lines: ['가'], task: 't', timeoutMs: 20 }), { kind: 'timeout' });
  assert.ok(slow.calls[0].proc.killed);
  assert.equal(await ai.ask({ lines: ['가'], task: 't' }), '두 번째');
  assert.ok(slow.calls[1].turns[0].includes('가'));
});

test('warm은 프로세스만 켜고 close는 끝낸다', async () => {
  const f = fake();
  const ai = make(f);
  ai.warm(); ai.warm();
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].input, '');
  ai.close();
  assert.ok(f.calls[0].proc.killed);
});

test('파일, 명령, 웹 접근을 모두 거부하고 켠다', () => {
  const f = fake();
  make(f).warm();
  const { args } = f.calls[0];
  const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
  assert.equal(settings.allowNonWorkspaceAccess, false);
  for (const rule of ['read_file(*)', 'write_file(*)', 'command(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)']) {
    assert.ok(settings.permissions.deny.includes(rule), rule);
  }
});

test('참고 자료는 바뀌었을 때만 다시 보내고, 모두 끄면 쓰지 말라고 알린다', async () => {
  const f = fake();
  const ai = make(f);
  for (const sources of ['[참고 자료] 가나다', '[참고 자료] 가나다', '']) await ai.ask({ lines: [], task: 't', sources });
  const [a, b, c] = f.calls[0].turns;
  assert.match(a, /가나다/);
  assert.doesNotMatch(b, /참고 자료/);
  assert.match(c, /쓰지 마/);
});

test('형식을 요구하면 JSON을 꺼내 객체로 돌려준다', async () => {
  const f = fake(() => result('네. {"text": "어느 쪽인가요?"} 끝'));
  const value = await make(f).ask({ lines: [], task: '정리해', schema: { type: 'object', title: 'summary' } });
  assert.deepEqual(value, { text: '어느 쪽인가요?' });
  assert.ok(f.calls[0].turns[0].includes('"title":"summary"'));
});

test('형식에 맞는 답이 없으면 실패한다', async () => {
  const f = fake(() => result('그냥 글'));
  await assert.rejects(make(f).ask({ lines: [], task: 't', schema: { type: 'object' } }), /정해진 형식/);
});
