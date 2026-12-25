import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { STYLE, plain } from '../src/style.js';
import { loadRules, referenceFiles } from '../src/rules.js';
import { rolesFor } from '../src/roles.js';
import { writePrd } from '../src/prd.js';
import { criteria } from '../src/verify.js';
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

test('작성 결과는 걸러서 저장하고 글쓰기 규칙과 형식 규칙을 붙인다', async () => {
  const seen = [];
  const writer = { async ask(req) { seen.push(req); return '# 설계서\n\u2022 가\u00B7나'; } };
  const checker = { async ask() { return { problems: [] }; } };
  const room = { type: 'report', title: 'a', issues: [], decisions: [], messages: [] };
  const { markdown } = await writePrd({ room, writer, checker, rules: '표는 가로선만 쓴다' });
  assert.match(markdown, /- 가, 나/);
  assert.match(seen[0].lines.join('\n'), /표는 가로선만/);
  assert.match(markdown, /## 글쓰기 규칙[\s\S]*표는 가로선만/);
  assert.deepEqual(criteria(markdown).map(c => c.id), ['F-00-1', 'F-00-2', 'F-00-3']);
  const app = await writePrd({ room: { ...room, type: 'app' }, writer, checker });
  assert.match(app.markdown, /## 글쓰기 규칙/);
  assert.deepEqual(criteria(app.markdown), []);
});

test('부서 발언은 걸러서 남기고, 형식 규칙을 함께 전달하며, 내 말은 그대로 둔다', async () => {
  const log = [];
  const room = { type: 'report', messages: [], issues: [], decisions: [] };
  const agents = { editorial: { async ask(req) { log.push(req); return '근거\u00B7결론 \u2014 앞에 \u{1F600}'; } } };
  const m = new Meeting({ room, agents, save: async () => {}, emit: () => {}, rules: '표는 가로선만 쓴다' });
  await m.userMessage('@편집 가\u00B7나');
  await m.idle();
  assert.deepEqual(room.messages.map(x => x.text), ['@편집 가\u00B7나', '근거, 결론, 앞에']);
  assert.match(log[0].sources, /표는 가로선만/);
});
