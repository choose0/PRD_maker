import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { STYLE, plain } from '../src/style.js';
import { loadRules, referenceFiles } from '../src/rules.js';
import { rolesFor } from '../src/roles.js';
import { writePrd } from '../src/prd.js';
import { Meeting } from '../src/meeting.js';

const DOTS = /[\u00B7\u2022\u30FB\u2027\u2219\u22C5\u318D]/;

test('가운뎃점류, 긴 줄표, 이모지를 걷어낸다', () => {
  assert.equal(plain('법무\u00B7보안 검토 \u2014 끝 ✅'), '법무, 보안 검토, 끝');
  assert.equal(plain('\u2022 첫째\n  \u318D 둘째\n1\u20133쪽'), '- 첫째\n  - 둘째\n1\u20133쪽');
});

test('모든 부서의 지침에 글쓰기 규칙이 있다', () => {
  for (const type of ['app', 'report']) {
    for (const r of Object.values(rolesFor(type))) assert.ok(r.system.includes(STYLE), r.name);
  }
});

test('앱 화면과 지침 어디에도 가운뎃점류가 없다', async () => {
  for (const dir of ['src', 'src/ai', 'public']) {
    for (const file of await readdir(dir)) {
      if (!/\.(js|html|css)$/.test(file) || file === 'style.js') continue;
      assert.doesNotMatch(await readFile(path.join(dir, file), 'utf8'), DOTS, file);
    }
  }
});

test('문서 종류별 규칙 파일에서 복붙용 부분만 읽고, 없으면 빈 글이다', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'prd-rules-'));
  await writeFile(path.join(dir, 'a.md'), '# 제목\n개인 메모\n```text\n표는 가로선만 쓴다\n```\n체크리스트');
  const config = path.join(dir, 'rules.json');
  await writeFile(config, JSON.stringify({ report: path.join(dir, 'a.md'), slides: path.join(dir, 'none.md') }));
  assert.equal(await loadRules(config, 'report'), '표는 가로선만 쓴다');
  assert.equal(await loadRules(config, 'slides'), '');
  assert.equal(await loadRules(config, 'app'), '');
  assert.equal(await loadRules(path.join(dir, 'no.json'), 'report'), '');
});

test('문서 설계서 맨 위에서 규칙 파일과 레퍼런스 파일의 경로를 읽고 따르라고 한다', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'prd-ref-'));
  const template = path.join(dir, '과제 형식 레퍼런스.hwpx');
  await writeFile(template, 'x');
  const guide = path.join(dir, '과제 형식.md');
  await writeFile(guide, 'x');
  await writeFile(path.join(dir, 'PPT.md'), 'x');
  const config = path.join(dir, 'rules.json');
  await writeFile(config, JSON.stringify({ assignment: path.join(dir, '과제 형식.md'), slides: path.join(dir, 'PPT.md') }));
  assert.deepEqual(await referenceFiles(config, 'assignment'), [guide, template]);
  assert.deepEqual(await referenceFiles(config, 'slides'), [path.join(dir, 'PPT.md')]);
  assert.deepEqual(await referenceFiles(config, 'app'), []);
  const writer = { async ask() { return '# 설계서'; } };
  const checker = { async ask() { return { problems: [] }; } };
  const room = { type: 'assignment', title: 'a', issues: [], decisions: [], messages: [] };
  const { markdown } = await writePrd({ room, writer, checker, reference: [guide, template] });
  assert.match(markdown, /읽고 따르세요/);
  assert.ok(markdown.indexOf(template) > 0 && markdown.indexOf(template) < markdown.indexOf('# 설계서'));
});

test('문서 설계서에는 규칙 글을 붙이지 않고 작성 AI에게도 주지 않는다. 앱 PRD에는 글쓰기 규칙을 붙인다', async () => {
  const seen = [];
  const writer = { async ask(req) { seen.push(req); return '# 설계서\n\u2022 가\u00B7나'; } };
  const checker = { async ask() { return { problems: [] }; } };
  const room = { type: 'report', title: 'a', issues: [], decisions: [], messages: [] };
  const { markdown } = await writePrd({ room, writer, checker, rules: '표는 가로선만 쓴다' });
  assert.match(markdown, /- 가, 나/);
  assert.ok(!seen[0].lines.join('\n').includes('표는 가로선만'));
  assert.ok(!/글쓰기 규칙\n|표는 가로선만|F-00/.test(markdown));
  const app = await writePrd({ room: { ...room, type: 'app' }, writer, checker });
  assert.match(app.markdown, /## 글쓰기 규칙/);
});

test('부서 발언은 걸러서 남기고, 내 말은 그대로 둔다', async () => {
  const room = { type: 'report', messages: [], issues: [], decisions: [] };
  const agents = { editorial: { async ask() { return '근거\u00B7결론 \u2014 앞에 \u{1F600}'; } } };
  const m = new Meeting({ room, agents, save: async () => {}, emit: () => {} });
  await m.userMessage('@편집 가\u00B7나');
  await m.idle();
  assert.deepEqual(room.messages.map(x => x.text), ['@편집 가\u00B7나', '근거, 결론, 앞에']);
});

test('회의 발언은 존댓말로 하라고 모든 부서에 지시한다', () => {
  for (const type of ['app', 'report']) {
    for (const r of Object.values(rolesFor(type))) assert.match(r.system, /회의 발언은 .*존댓말/, r.name);
  }
});

test('마지막 검사 부서의 이름은 점검팀이다', () => {
  for (const type of ['app', 'report']) assert.equal(rolesFor(type).qa.name, '점검팀');
});

test('회의 발언 지침에 읽기 쉬운 글과 펼친 설명의 구성 규칙이 있다', () => {
  for (const r of Object.values(rolesFor('app'))) {
    for (const word of ['한 문장에는 한 가지만', '명사를 줄줄이', '번호만 부르지 않고', '### 소제목', '표']) assert.ok(r.system.includes(word), `${r.name}: ${word}`);
  }
});
