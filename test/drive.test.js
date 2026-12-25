import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createDrive, setup, recordMarkdown } from '../src/drive.js';

const URL_OK = 'https://script.google.com/macros/s/abc-_1/exec';
const fresh = () => mkdtemp(path.join(tmpdir(), 'prd-drive-'));
const room = () => ({
  type: 'app', title: '헬스장/앱', decisions: [{ id: 'D-01', text: '월 구독으로 한다' }],
  messages: [{ from: 'user', text: '헬스장 앱' }, { from: 'planning', text: '찬성', detail: '긴 근거' }],
});

// 진짜 스크립트를 가짜 Drive 위에서 돌린다
async function connected() {
  const dir = await fresh();
  const code = await readFile(await setup(dir, URL_OK), 'utf8');
  const items = new Map();
  const make = (name, body, parent) => {
    const item = {
      id: `f${items.size + 1}`, name, body, parent, trashed: false,
      getId: () => item.id, isTrashed: () => item.trashed,
      setContent: text => { item.body = text; return item; },
      createFile: (n, b) => make(n, b, item.id),
      createFolder: n => make(n, undefined, item.id),
      getName: () => item.name, getLastUpdated: () => new Date(0),
      getFolders: () => iterate(i => i.parent === item.id && i.body === undefined),
      getFilesByName: n => iterate(i => i.parent === item.id && i.name === n),
      getBlob: () => ({ getDataAsString: () => item.body }),
    };
    items.set(item.id, item);
    return item;
  };
  const iterate = match => {
    const found = [...items.values()].filter(match);
    return { hasNext: () => found.length > 0, next: () => found.shift() };
  };
  const get = id => { if (!items.has(id)) throw new Error('없음'); return items.get(id); };
  const props = new Map();
  const context = {
    DriveApp: { createFolder: name => make(name), getFolderById: get, getFileById: get },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props.get(k), setProperty: (k, v) => props.set(k, v) }) },
    ContentService: { MimeType: {}, createTextOutput: text => ({ setMimeType: () => text }) },
  };
  vm.runInNewContext(code, context);
  const fetch = async (url, { body }) => new Response(context.doPost({ postData: { contents: body } }));
  return { dir, items, fetch, drive: createDrive(dir, { fetch }) };
}

test('회의 기록에는 결정과 발언자 이름, 펼친 내용이 담긴다', () => {
  const text = recordMarkdown(room());
  assert.match(text, /D-01 월 구독으로 한다/);
  assert.match(text, /나\n\n헬스장 앱/);
  assert.match(text, /기획[^\n]*\n\n찬성\n\n긴 근거/);
});

test('연결하지 않았으면 아무것도 보내지 않는다', async () => {
  const drive = createDrive(await fresh(), { fetch: () => assert.fail('보내면 안 된다') });
  assert.equal(await drive.upload(room(), '# PRD'), false);
});

test('회의마다 폴더 하나에 두 파일을 만들고, 다시 올리면 같은 파일을 고친다', async () => {
  const { items, drive } = await connected();
  const r = room();
  assert.equal(await drive.upload(r, '# 첫째'), true);
  await drive.upload(r, '# 둘째');
  const where = [...items.values()].map(i => [i.name, items.get(i.parent)?.name]);
  assert.deepEqual(where, [['PRD 회의실', undefined], ['헬스장 앱', 'PRD 회의실'], ['회의 기록.md', '헬스장 앱'], ['PRD.md', '헬스장 앱'], ['회의 데이터.json', '헬스장 앱']]);
  assert.equal(items.get(r.drive.prd).body, '# 둘째');
});

test('Drive에서 휴지통에 넣은 파일은 새로 만든다', async () => {
  const { items, drive } = await connected();
  const r = room();
  await drive.upload(r, '# 첫째');
  const old = r.drive.prd;
  items.get(old).trashed = true;
  await drive.upload(r, '# 둘째');
  assert.notEqual(r.drive.prd, old);
});

test('비밀값이 다르면 저장하지 않는다', async () => {
  const { items, fetch } = await connected();
  const other = await fresh();
  await setup(other, URL_OK);
  await assert.rejects(createDrive(other, { fetch }).upload(room(), '# PRD'), /비밀값/);
  assert.equal(items.size, 0);
});

test('로그인 화면이 오면 배포 설정을 확인하라고 알린다', async () => {
  const { dir } = await connected();
  const drive = createDrive(dir, { fetch: async () => new Response('<html>로그인</html>') });
  await assert.rejects(drive.upload(room(), '# PRD'), /모든 사용자/);
});

test('비밀값은 한 번만 만들고, 엉뚱한 주소는 받지 않는다', async () => {
  const dir = await fresh();
  const first = await readFile(await setup(dir), 'utf8');
  assert.doesNotMatch(first, /__SECRET__/);
  assert.equal(await readFile(await setup(dir, URL_OK), 'utf8'), first);
  await assert.rejects(setup(dir, 'https://example.com/exec'), /배포 주소/);
});

test('올린 회의를 목록에서 찾아 그대로 불러온다', async () => {
  const { drive } = await connected();
  const r = { ...room(), id: 'r1' };
  await drive.upload(r, '# PRD 본문');
  const [first, ...rest] = await drive.list();
  assert.equal(rest.length, 0);
  assert.equal(first.title, '헬스장 앱');
  const got = await drive.load(first.folder);
  assert.equal(got.prd, '# PRD 본문');
  assert.deepEqual(got.room.messages, r.messages);
  assert.deepEqual(got.room.decisions, r.decisions);
  assert.deepEqual(got.room.drive, r.drive);
});

test('PRD가 아직 없으면 PRD 파일은 만들지 않는다', async () => {
  const { items, drive } = await connected();
  const r = { ...room(), id: 'r1' };
  await drive.upload(r, '');
  assert.ok(![...items.values()].some(i => i.name === 'PRD.md'));
  assert.equal((await drive.load(r.drive.folder)).prd, '');
});

test('연결하지 않았으면 불러올 수 없다고 알린다', async () => {
  const drive = createDrive(await fresh(), { fetch: () => assert.fail('보내면 안 된다') });
  await assert.rejects(drive.list(), /연결/);
});
