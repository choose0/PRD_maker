import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { criteria, verify, checkFolder } from '../src/verify.js';

const PRD = `# PRD
### F-01 로그인
근거: D-01
합격 기준:
- F-01-1 틀린 비밀번호면 거절한다
- **F-01-2**: 다섯 번 틀리면 잠긴다
* F-01-3 화면에 이유가 보인다`;

const checker = results => ({ calls: [], async ask(req) { this.calls.push(req); return { results }; } });

test('합격 기준 줄을 번호와 함께 뽑는다', () => {
  assert.deepEqual(criteria(PRD), [
    { id: 'F-01-1', text: '틀린 비밀번호면 거절한다' },
    { id: 'F-01-2', text: '다섯 번 틀리면 잠긴다' },
    { id: 'F-01-3', text: '화면에 이유가 보인다' },
  ]);
});

test('근거 파일이 폴더 안에 없으면 통과를 직접 확인으로 낮추고, 빠진 항목도 직접 확인이다', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'prd-verify-'));
  await writeFile(path.join(dir, 'app.js'), 'x');
  const c = checker([
    { id: 'F-01-1', status: 'pass', file: 'app.js', line: 3, reason: '검사함' },
    { id: 'F-01-2', status: 'pass', file: '../app.js', line: 1, reason: '있음' },
  ]);
  const results = await verify({ markdown: PRD, checker: c, dir });
  assert.deepEqual(results.map(r => r.status), ['pass', 'manual', 'manual']);
  assert.equal(results[0].evidence, 'app.js:3');
  assert.match(results[1].reason, /근거/);
  assert.equal(c.calls[0].cwd, dir);
  assert.equal(c.calls[0].tools, 'Read,Glob,Grep');
});

test('문서 검수는 읽기만 켜고, 이전에 실패한 항목을 먼저 보여준다', async () => {
  const c = checker([
    { id: 'F-01-1', status: 'pass', reason: '2쪽' },
    { id: 'F-01-2', status: 'fail', reason: '없음' },
    { id: 'F-01-3', status: 'pass', reason: '' },
  ]);
  const previous = [{ id: 'F-01-2', status: 'manual', mine: 'fail' }];
  const results = await verify({ markdown: PRD, checker: c, dir: '.', file: 'a.pdf', previous });
  assert.deepEqual(results.filter(r => !r.id.startsWith('F-00')).map(r => [r.id, r.status, r.before ?? null]), [['F-01-2', 'fail', 'fail'], ['F-01-1', 'pass', null], ['F-01-3', 'manual', null]]);
  assert.equal(c.calls[0].tools, 'Read');
  assert.match(c.calls[0].task, /a\.pdf/);
});

test('합격 기준이 없으면 AI를 부르지 않고 알린다', async () => {
  const c = checker([]);
  await assert.rejects(verify({ markdown: '# 빈 문서', checker: c, dir: '.' }), /합격 기준/);
  assert.equal(c.calls.length, 0);
});

test('드라이브 전체나 사용자 폴더, 없는 경로는 검수 대상으로 받지 않는다', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'prd-folder-'));
  assert.equal(await checkFolder(`"${dir}"`), path.resolve(dir));
  for (const bad of ['', 'relative/dir', path.parse(dir).root, (await import('node:os')).homedir(), path.join(dir, 'none')]) {
    await assert.rejects(checkFolder(bad), Error, bad);
  }
});

test('사용자 폴더와 다른 드라이브의 폴더는 그 이유로 거절하지 않는다', { skip: process.platform !== 'win32' }, async () => {
  await assert.rejects(checkFolder('Q:\\project'), /폴더가 없습니다/);
});

test('문서 검수는 프로그램의 글쓰기 기준과 형식 규칙 파일 내용을 함께 본다', async () => {
  const c = checker([]);
  const results = await verify({ markdown: PRD, checker: c, dir: '.', file: 'a.pdf', rules: '표는 3개까지' });
  assert.deepEqual(results.map(r => r.id).slice(-3), ['F-00-1', 'F-00-2', 'F-00-3']);
  assert.match(c.calls[0].lines.join('\n'), /표는 3개까지/);
  const code = await verify({ markdown: PRD, checker: checker([]), dir: '.' });
  assert.ok(!code.some(r => r.id.startsWith('F-00')));
});

test('2단계부터의 기준은 단계를 붙여 뽑는다', () => {
  const staged = '### F-01 예약\n단계: 1\n합격 기준:\n- F-01-1 예약된다\n### F-02 알림\n단계: 2\n합격 기준:\n- F-02-1 알림이 온다\n';
  assert.deepEqual(criteria(staged).map(c => c.text), ['예약된다', '[2단계] 알림이 온다']);
});
