import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createStore } from '../src/store.js';

const fresh = async () => createStore(await mkdtemp(path.join(tmpdir(), 'prd-store-')));

test('저장한 채팅방을 다시 읽는다', async () => {
  const s = await fresh();
  const r = await s.create('헬스장 앱');
  r.messages.push({ id: 'm1', from: 'user', text: '안녕' });
  await s.save(r);
  assert.deepEqual(await s.load(r.id), r);
  assert.equal(r.phase, 'intake');
  assert.deepEqual((await s.list()).map(x => [x.title, x.last]), [['헬스장 앱', '안녕']]);
});

test('동시 저장은 순서대로 처리된다', async () => {
  const s = await fresh();
  const r = await s.create('a');
  await Promise.all(Array.from({ length: 20 }, (_, i) => s.save({ ...r, title: 't' + i })));
  assert.equal((await s.load(r.id)).title, 't19');
});

test('깨진 채팅방이 있어도 목록이 나온다', async () => {
  const s = await fresh();
  await s.create('정상');
  const broken = await s.create('깨짐');
  const file = path.join(s.dir(broken.id), 'room.json');
  await writeFile(file, '{ 깨진');
  assert.equal((await s.list()).length, 1);
  assert.equal(await readFile(file, 'utf8'), '{ 깨진');
});

test('첨부는 채팅방 폴더 안에만 저장된다', async () => {
  const s = await fresh();
  const r = await s.create('a');
  const f = await s.addFile(r.id, '..\\..\\악성.md', Buffer.from('x'));
  assert.ok(path.resolve(f.path).startsWith(path.resolve(s.dir(r.id)) + path.sep));
  assert.ok(f.name.endsWith('악성.md'));
  assert.equal(f.kind, 'text');
});

test('같은 이름의 첨부는 덮어쓰지 않는다', async () => {
  const s = await fresh();
  const r = await s.create('a');
  const [a, b] = await Promise.all([1, 2].map(n => s.addFile(r.id, '캡처.png', Buffer.from(String(n)))));
  assert.notEqual(a.path, b.path);
  assert.ok(existsSync(a.path) && existsSync(b.path));
  assert.equal(a.kind, 'image');
});

test('허용하지 않는 형식과 10MB 초과를 거부한다', async () => {
  const s = await fresh();
  const r = await s.create('a');
  await assert.rejects(s.addFile(r.id, 'a.exe', Buffer.from('x')), /형식/);
  await assert.rejects(s.addFile(r.id, 'a.md', Buffer.alloc(10 * 1024 * 1024 + 1)), /10MB/);
});

test('잘못된 채팅방 id를 거부한다', async () => {
  const s = await fresh();
  await assert.rejects(s.load('../x'), /id/);
  assert.throws(() => s.dir('..'), /id/);
});

test('PRD를 저장하면 경로를 돌려준다', async () => {
  const s = await fresh();
  const r = await s.create('a');
  const p = await s.savePrd(r.id, '# PRD');
  assert.equal(await readFile(p, 'utf8'), '# PRD');
});

test('읽는 중에 저장해도 실패하지 않는다', async () => {
  const s = await fresh();
  const r = await s.create('a');
  r.messages.push({ text: 'x'.repeat(200_000) });
  let stop = false;
  const readers = Array.from({ length: 8 }, async () => { while (!stop) await s.list(); });
  try {
    for (let i = 0; i < 150; i++) await s.save({ ...r, title: 't' + i });
  } finally {
    stop = true;
    await Promise.all(readers);
  }
  assert.equal((await s.load(r.id)).title, 't149');
});

test('[I-7] 필드가 빠진 채팅방이 있어도 목록이 나온다', async () => {
  const s = await fresh();
  await s.create('정상');
  const bad = await s.create('x');
  await writeFile(path.join(s.dir(bad.id), 'room.json'), '{}');
  assert.deepEqual((await s.list()).map(r => r.title), ['정상']);
});

test('삭제하면 방 폴더를 휴지통 함수에 넘긴다', async () => {
  const trashed = [];
  const store = createStore(await mkdtemp(path.join(tmpdir(), 'prd-store-')), { trash: async from => trashed.push(from) });
  const room = await store.create('지울 회의');
  await store.remove(room.id);
  assert.deepEqual(trashed, [store.dir(room.id)]);
});
