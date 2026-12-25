import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readdir, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createStore } from '../src/store.js';
import { createApp } from '../src/server.js';
import { sweep } from '../src/server.js';

const fakeAgents = (over = {}) => () => {
  const say = text => ({ async ask() { return text; }, close() {} });
  return {
    moderator: { close() {}, async ask({ schema }) {
      return { next: { action: 'issue', title: '노쇼', departments: ['dev'], text: '', missing: ['비용'] }, summary: { text: '어떻게?' }, decision: { text: '결정', supersedes: '' }, review: { rebuttals: [] } }[schema.title];
    } },
    planning: say('기획'), design: say('디자인'), dev: say('개발 의견'), finance: say('재무'), qa: say('QA'), legal: say('법무'),
    decider: { close() {}, async ask() { return '{"text":"결정","supersedes":""}'; } },
    describer: say('빨간 화면 캡처'), writer: say('# PRD'), checker: { close() {}, async ask() { return { problems: [] }; } },
    ...over,
  };
};

async function start(over, root, drive) {
  root ??= await mkdtemp(path.join(tmpdir(), 'prd-server-'));
  // 테스트가 진짜 휴지통을 쓰지 않게 한다
  const store = createStore(root, { trash: from => rename(from, path.join(root, `trashed-${path.basename(from)}`)) });
  const app = createApp({ store, drive, autosaveMs: 30, makeAgents: fakeAgents(over) });
  await new Promise(r => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  const call = async (method, url, body, headers) => {
    const res = await fetch(base + url, { method, headers, body: body && (Buffer.isBuffer(body) ? body : JSON.stringify(body)) });
    const text = await res.text();
    return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
  };
  const newRoom = async () => (await call('POST', '/api/rooms', {})).body.id;
  const until = async (id, ok) => {
    for (let i = 0; i < 200; i++) {
      const room = (await call('GET', `/api/rooms/${id}`)).body;
      if (ok(room)) return room;
      await new Promise(r => setTimeout(r, 10));
    }
    throw new Error('조건을 기다리다 시간 초과');
  };
  return { app, store, root, base, call, newRoom, until, stop: () => { app.closeAllConnections(); app.close(); } };
}

test('방을 만들고 말을 보내면 SSE로 답이 온다', async () => {
  const s = await start();
  const id = await s.newRoom();
  const res = await fetch(`${s.base}/api/rooms/${id}/events`);
  const reader = res.body.getReader();
  await s.call('POST', `/api/rooms/${id}/message`, { text: '헬스장 예약 앱' });
  let seen = '';
  while (!seen.includes('개발 의견')) seen += new TextDecoder().decode((await reader.read()).value);
  assert.match(seen, /event: message/);
  const room = await s.until(id, r => !r.busy && r.messages.length);
  assert.equal(room.title, '헬스장 예약 앱');
  await reader.cancel();
  s.stop();
});

test('다른 출처의 Origin이나 Host는 403이다', async () => {
  const s = await start();
  assert.equal((await s.call('GET', '/api/rooms', null, { origin: 'http://evil.example' })).status, 403);
  const status = await new Promise(resolve => http.get({ host: '127.0.0.1', port: s.app.address().port, path: '/api/rooms', headers: { host: 'evil.example' } }, r => { r.resume(); resolve(r.statusCode); }));
  assert.equal(status, 403);
  assert.equal((await s.call('GET', '/api/rooms', null, { origin: s.base })).status, 200);
  s.stop();
});

test('첨부는 자료 기록이 되고 이미지는 설명이 붙는다', async () => {
  const s = await start();
  const id = await s.newRoom();
  await s.call('POST', `/api/rooms/${id}/files?name=memo.md`, Buffer.from('회원 100명'));
  await s.call('POST', `/api/rooms/${id}/files?name=ref.png`, Buffer.from('png'));
  const room = await s.until(id, r => r.messages.length === 2 && !r.busy);
  assert.match(room.messages[0].text, /회원 100명/);
  assert.match(room.messages[1].text, /빨간 화면 캡처/);
  assert.equal(room.messages[1].kind, 'file');
  assert.equal(room.files.length, 2);
  assert.equal((await s.call('POST', `/api/rooms/${id}/files?name=a.exe`, Buffer.from('x'))).status, 400);
  s.stop();
});

test('첨부가 10MB를 넘으면 413이고 파일이 남지 않는다', async () => {
  const s = await start();
  const id = await s.newRoom();
  const res = await s.call('POST', `/api/rooms/${id}/files?name=a.md`, Buffer.alloc(10 * 1024 * 1024 + 1));
  assert.equal(res.status, 413);
  assert.deepEqual(await readdir(path.join(s.store.dir(id), 'files')), []);
  s.stop();
});

test('정적 파일 경로로 public 밖을 읽을 수 없다', async () => {
  const s = await start();
  for (const url of ['/../package.json', '/..%2fpackage.json', '/src/server.js']) {
    assert.equal((await s.call('GET', url)).status, 404, url);
  }
  assert.equal((await s.call('GET', '/api/health')).body.app, 'prd-maker');
  s.stop();
});

test('서버를 다시 만들어도 회의를 이어간다', async () => {
  const hang = { close() {}, ask: () => new Promise(() => {}) };
  const first = await start({ dev: hang });
  const id = await first.newRoom();
  await first.call('POST', `/api/rooms/${id}/message`, { text: '앱' });
  await first.until(id, r => r.messages.some(m => m.kind === 'issue'));
  for (let i = 0; i < 100 && !(await first.store.load(id)).messages.some(m => m.kind === 'issue'); i++) await new Promise(r => setTimeout(r, 10));
  first.stop();
  const second = await start({}, first.root);
  const room = (await second.call('GET', `/api/rooms/${id}`)).body;
  const err = room.messages.at(-1);
  assert.equal(err.kind, 'error');
  assert.ok(err.retry, JSON.stringify(room.messages.map(m => [m.from, m.kind, m.text])));
  await second.call('POST', `/api/rooms/${id}/retry`, { messageId: err.id });
  await second.until(id, r => !r.busy && r.messages.some(m => m.from === 'moderator' && m.kind === 'chat'));
  second.stop();
});

test('결정을 제안하고 확인하면 저장된다', async () => {
  const s = await start();
  const id = await s.newRoom();
  await s.call('POST', `/api/rooms/${id}/message`, { text: '앱' });
  await s.until(id, r => r.issues.length && !r.busy);
  await s.call('POST', `/api/rooms/${id}/decision`, { action: 'propose' });
  await s.until(id, r => r.proposal);
  await s.call('POST', `/api/rooms/${id}/decision`, { action: 'confirm' });
  await s.until(id, r => r.decisions.length === 1 && !r.busy);
  s.stop();
});

test('PRD 작성 요청은 중복 실행되지 않고 결과를 읽을 수 있다', async () => {
  let release, writes = 0;
  const s = await start({ writer: { close() {}, ask: () => { writes++; return new Promise(r => { release = () => r('# 완성본'); }); } } });
  const id = await s.newRoom();
  const [a, b] = await Promise.all([1, 2].map(() => s.call('POST', `/api/rooms/${id}/finish`, {})));
  assert.deepEqual([a.status, b.status].sort(), [202, 409]);
  await s.until(id, () => release);
  release();
  // 가짜 작성자는 근거 없는 문서를 내므로 수정 요청이 한 번 더 온다
  await s.until(id, () => writes === 2);
  release();
  await s.until(id, r => r.phase === 'done' && !r.busy);
  assert.match((await s.call('GET', `/api/rooms/${id}/prd`)).body, /# 완성본/);
  s.stop();
});

test('창이 연결돼 있으면 끝나지 않고, 닫히면 스스로 끝난다', async () => {
  const store = createStore(await mkdtemp(path.join(tmpdir(), 'prd-idle-')));
  let ended = false;
  const app = createApp({ store, makeAgents: fakeAgents(), idleMs: 100, onIdle: () => { ended = true; } });
  await new Promise(r => app.listen(0, '127.0.0.1', r));
  const abort = new AbortController();
  const res = await fetch(`http://127.0.0.1:${app.address().port}/api/alive`, { signal: abort.signal });
  assert.equal(res.status, 200);
  await new Promise(r => setTimeout(r, 350));
  assert.equal(ended, false);
  abort.abort();
  await new Promise(r => setTimeout(r, 350));
  assert.equal(ended, true);
  app.closeAllConnections();
  app.close();
});

test('[I-2] PRD 작성 중에는 결정과 다시 시도를 받지 않는다', async () => {
  const s = await start({ writer: { close() {}, ask: () => new Promise(() => {}) } });
  const id = await s.newRoom();
  await s.call('POST', `/api/rooms/${id}/finish`, {});
  for (const [action, body] of [['decision', { action: 'defer' }], ['retry', {}], ['message', { text: 'a' }], ['files?name=a.md', Buffer.from('a')]]) {
    assert.equal((await s.call('POST', `/api/rooms/${id}/${action}`, body)).status, 409, action);
  }
  s.stop();
});

test('[I-10] PRD를 만든 기록은 대화를 이어가도 남는다', async () => {
  const s = await start();
  const id = await s.newRoom();
  await s.call('POST', `/api/rooms/${id}/finish`, {});
  await s.until(id, r => r.phase === 'done' && !r.busy);
  await s.call('POST', `/api/rooms/${id}/message`, { text: '더' });
  const room = await s.until(id, r => r.issues.length && !r.busy);
  assert.equal(room.hasPrd, true);
  s.stop();
});

test('[I-11] 옛 메모장 인코딩(CP949)과 UTF-16도 읽는다', async () => {
  const s = await start();
  const id = await s.newRoom();
  await s.call('POST', `/api/rooms/${id}/files?name=a.txt`, Buffer.from([0xc8, 0xb8, 0xbf, 0xf8]));
  await s.call('POST', `/api/rooms/${id}/files?name=b.txt`, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('회원', 'utf16le')]));
  const room = await s.until(id, r => r.messages.length === 2 && !r.busy);
  for (const m of room.messages) assert.match(m.text, /회원/);
  s.stop();
});

test('[I-6] 방의 연결만으로도 창이 열린 것으로 본다', async () => {
  const store = createStore(await mkdtemp(path.join(tmpdir(), 'prd-idle2-')));
  let ended = false;
  const app = createApp({ store, makeAgents: fakeAgents(), idleMs: 100, onIdle: () => { ended = true; } });
  await new Promise(r => app.listen(0, '127.0.0.1', r));
  const { id } = await store.create('a');
  const abort = new AbortController();
  await fetch(`http://127.0.0.1:${app.address().port}/api/rooms/${id}/events`, { signal: abort.signal });
  await new Promise(r => setTimeout(r, 350));
  assert.equal(ended, false);
  abort.abort();
  app.closeAllConnections();
  app.close();
});

test('화면 글꼴을 서버가 내려준다', async () => {
  const s = await start();
  const res = await fetch(s.base + '/pretendard.woff2');
  assert.equal(res.status, 200);
  assert.equal(Buffer.from(await res.arrayBuffer()).subarray(0, 4).toString(), 'wOF2');
  s.stop();
});

const CRITERIA = '# PRD\n- F-01-1 첫째\n- F-01-2 둘째\n';
const seedPrd = async (s, id) => {
  await s.store.savePrd(id, CRITERIA);
  const room = await s.store.load(id);
  await s.store.save({ ...room, hasPrd: true, phase: 'done' });
};
const verifier = calls => ({ close() {}, async ask(req) { calls.push(req); return { results: [{ id: 'F-01-1', status: 'fail', reason: '없음' }] }; } });

test('방 종류를 골라 만들 수 있고 모르는 종류는 거절한다', async () => {
  const s = await start();
  const doc = await s.call('POST', '/api/rooms', { type: 'report' });
  assert.deepEqual([doc.body.type, doc.body.title], ['report', '새 문서']);
  assert.equal((await s.call('GET', '/api/rooms')).body[0].type, 'report');
  assert.equal((await s.call('POST', '/api/rooms', { type: 'x' })).status, 400);
  s.stop();
});

test('코드 폴더를 검수하고 내 표시를 저장한다', async () => {
  const calls = [];
  const s = await start({ verifier: verifier(calls) });
  assert.equal((await s.call('POST', `/api/rooms/${await s.newRoom()}/verify`, { path: s.root })).status, 409); // PRD가 없다
  const id = await s.newRoom();
  await seedPrd(s, id);
  assert.equal((await s.call('POST', `/api/rooms/${id}/verify`, { path: 'nowhere' })).status, 400);
  assert.equal((await s.call('POST', `/api/rooms/${id}/verify`, { path: s.root })).status, 202);
  await s.until(id, r => r.verify && !r.busy && !r.verifying);
  await s.call('POST', `/api/rooms/${id}/verify-mark`, { id: 'F-01-2', mark: 'pass' });
  const room = (await s.call('GET', `/api/rooms/${id}`)).body;
  assert.deepEqual(room.verify.results.map(r => [r.status, r.mine ?? null]), [['fail', null], ['manual', 'pass']]);
  assert.equal(calls[0].cwd, path.resolve(s.root));
  s.stop();
});

test('문서 방은 파일을 검수하고 HWP는 PDF로 안내한다', async () => {
  const calls = [];
  const s = await start({ verifier: verifier(calls) });
  const id = (await s.call('POST', '/api/rooms', { type: 'assignment' })).body.id;
  await seedPrd(s, id);
  const hwp = await s.call('POST', `/api/rooms/${id}/verify-file?name=a.hwp`, Buffer.from('x'));
  assert.equal(hwp.status, 400);
  assert.match(hwp.body.error, /PDF/);
  assert.equal((await s.call('POST', `/api/rooms/${id}/verify-file?name=${encodeURIComponent('../과제.pdf')}`, Buffer.from('%PDF'))).status, 202);
  const room = await s.until(id, r => r.verify && !r.busy && !r.verifying);
  assert.equal(room.verify.target, '과제.pdf');
  assert.equal(calls[0].cwd, path.join(s.store.dir(id), 'verify'));
  assert.deepEqual(await readdir(calls[0].cwd), ['과제.pdf']);
  s.stop();
});

test('PDF 첨부는 내용을 옮겨 적는다', async () => {
  const s = await start();
  const id = await s.newRoom();
  await s.call('POST', `/api/rooms/${id}/files?name=guide.pdf`, Buffer.from('%PDF'));
  const room = await s.until(id, r => r.messages.length === 1 && !r.busy);
  assert.match(room.messages[0].text, /빨간 화면 캡처/);
  s.stop();
});

test('첨부와 메모는 자료가 되고 끄거나 지울 수 있다', async () => {
  const s = await start();
  const id = await s.newRoom();
  await s.call('POST', `/api/rooms/${id}/files?name=memo.md`, Buffer.from('회원 100명'));
  await s.until(id, r => r.sources?.length === 1 && !r.busy);
  await s.call('POST', `/api/rooms/${id}/source`, { action: 'add', text: '마감은 1월\n자세한 내용' });
  let room = await s.until(id, r => r.sources.length === 2);
  assert.deepEqual(room.sources.map(x => [x.kind, x.title]), [['file', '1-memo.md'], ['memo', '마감은 1월']]);
  await s.call('POST', `/api/rooms/${id}/source`, { action: 'toggle', id: room.sources[0].id, on: false });
  await s.call('POST', `/api/rooms/${id}/source`, { action: 'remove', id: room.sources[1].id });
  room = (await s.call('GET', `/api/rooms/${id}`)).body;
  assert.deepEqual(room.sources.map(x => x.on), [false]);
  s.stop();
});

test('목록의 제목과 설명을 고치고, 삭제하면 휴지통으로 보낸다', async () => {
  const s = await start();
  const id = await s.newRoom();
  assert.equal((await s.call('POST', `/api/rooms/${id}/rename`, { title: '  ', note: '' })).status, 400);
  await s.call('POST', `/api/rooms/${id}/rename`, { title: '헬스장', note: '1차 기획' });
  assert.deepEqual((await s.call('GET', '/api/rooms')).body.map(r => [r.title, r.note, r.last]), [['헬스장', '1차 기획', '']]);
  await s.call('POST', `/api/rooms/${id}/message`, { text: '새 말' });
  assert.equal((await s.until(id, r => !r.busy && r.messages.length)).title, '헬스장');
  assert.equal((await s.call('POST', `/api/rooms/${id}/delete`, {})).status, 202);
  assert.deepEqual((await s.call('GET', '/api/rooms')).body, []);
  assert.equal((await s.call('GET', `/api/rooms/${id}`)).status, 404);
  assert.deepEqual((await readdir(s.root)).filter(n => n.startsWith('trashed-')), [`trashed-${id}`]);
  s.stop();
});

test('응답을 만드는 중인 방은 삭제하지 않는다', async () => {
  const s = await start({ moderator: { close() {}, ask: () => new Promise(() => {}) } });
  const id = await s.newRoom();
  await s.call('POST', `/api/rooms/${id}/message`, { text: '앱' });
  assert.equal((await s.call('POST', `/api/rooms/${id}/delete`, {})).status, 409);
  s.stop();
});

test('화면이 불러오는 모든 모듈을 내주고, 그 안에 Node 전용 코드가 없다', async () => {
  const s = await start();
  const seen = new Set();
  const load = async url => {
    if (seen.has(url.pathname)) return;
    seen.add(url.pathname);
    const res = await fetch(url);
    assert.equal(res.status, 200, url.pathname);
    for (const [, from] of (await res.text()).matchAll(/^(?:import|export)\b[^'\n]*?from\s+'([^']+)'/gm)) {
      assert.ok(!from.startsWith('node:'), `${url.pathname} -> ${from}`);
      await load(new URL(from, url));
    }
  };
  await load(new URL('/app.js', s.base));
  assert.ok(seen.size > 1);
  s.stop();
});

test('작성 중에 취소하면 AI를 멈추고 아무것도 저장하지 않는다', async () => {
  let stop, drafts = 0;
  const writer = { ask: () => { drafts++; return new Promise((_, reject) => { stop = () => reject(new Error('끊김')); }); }, close: () => stop?.() };
  const s = await start({ writer });
  const id = await s.newRoom();
  await s.call('POST', `/api/rooms/${id}/message`, { text: '앱' });
  await s.until(id, r => r.issues.length && !r.busy);
  await s.call('POST', `/api/rooms/${id}/finish`);
  await s.until(id, () => drafts === 1);
  assert.equal((await s.call('POST', `/api/rooms/${id}/cancel`)).status, 202);
  const room = await s.until(id, r => r.phase !== 'writing' && !r.busy);
  assert.deepEqual([room.phase, !!room.hasPrd, drafts], ['meeting', false, 1]);
  assert.match(room.messages.at(-1).text, /취소/);
  assert.equal((await s.call('GET', `/api/rooms/${id}/prd`)).status, 404);
  s.stop();
});

test('답변이 끝나면 저절로 Drive에 올리고, 바뀐 것이 없으면 다시 올리지 않는다', async () => {
  const sent = [];
  const s = await start(undefined, undefined, { upload: async (room, prd) => (sent.push([room.messages.length, prd]), true) });
  const id = await s.newRoom();
  await s.call('POST', `/api/rooms/${id}/message`, { text: '새 말' });
  const room = await s.until(id, r => !r.busy && r.backup);
  assert.equal(room.backup, room.messages.at(-1).id);
  await new Promise(r => setTimeout(r, 200));
  assert.deepEqual(sent, [[room.messages.length, '']]);
  assert.equal((await s.call('POST', `/api/rooms/${id}/backup`, {})).status, 200);
  assert.equal(sent.length, 2);
  await s.call('POST', `/api/rooms/${id}/finish`, {});
  await s.until(id, r => !r.busy && r.hasPrd && r.backup === r.messages.at(-1).id);
  assert.match(sent.at(-1)[1], /# PRD/);
  s.stop();
});

test('저절로 올리기에 실패하면 한 번만 알리고, 버튼에는 오류를 돌려준다', async () => {
  const s = await start(undefined, undefined, { upload: async () => { throw new Error('Google Drive 오류 (500)'); } });
  const id = await s.newRoom();
  await s.call('POST', `/api/rooms/${id}/message`, { text: '새 말' });
  const note = /Drive에 올리지 못했습니다: Google Drive 오류 \(500\)/;
  await s.until(id, r => !r.busy && r.messages.some(m => note.test(m.text)));
  await new Promise(r => setTimeout(r, 200));
  const room = (await s.call('GET', `/api/rooms/${id}`)).body;
  assert.equal(room.messages.filter(m => note.test(m.text)).length, 1);
  assert.equal((await s.call('POST', `/api/rooms/${id}/backup`, {})).status, 502);
  s.stop();
});

test('Drive를 연결하지 않았으면 버튼을 눌러도 올리지 않는다', async () => {
  const s = await start();
  const id = await s.newRoom();
  assert.equal((await s.call('POST', `/api/rooms/${id}/backup`, {})).status, 400);
  s.stop();
});

test('Drive에서 불러온 회의는 되살아나고, 이미 있으면 거절한다', async () => {
  const saved = {
    id: '11111111-2222-3333-4444-555555555555', type: 'app', title: '옛 회의', createdAt: '2026-01-01T00:00:00.000Z', phase: 'writing',
    projectType: null, issues: [], decisions: [], proposal: null, files: [{ name: '1-a.png' }],
    messages: [{ id: 'm1', at: '2026-01-01T00:00:00.000Z', from: 'user', kind: 'chat', text: '옛 말' }],
  };
  const s = await start(undefined, undefined, { load: async () => ({ room: structuredClone(saved), prd: '# 옛 PRD' }) });
  const res = await s.call('POST', '/api/drive', { folder: 'f1' });
  assert.equal(res.status, 201);
  const room = (await s.call('GET', `/api/rooms/${saved.id}`)).body;
  assert.deepEqual([room.phase, room.files, room.messages.length], ['done', [], 2]);
  assert.equal(room.backup, room.messages.at(-1).id);
  assert.ok(room.restoredAt);
  assert.equal((await s.call('GET', `/api/rooms/${saved.id}/prd`)).body, '# 옛 PRD');
  assert.equal((await s.call('POST', '/api/drive', { folder: 'f1' })).status, 409);
  s.stop();
});

test('30일 넘게 손대지 않았고 Drive에 최신 내용이 있는 회의만 지운다', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'prd-sweep-'));
  const trashed = [];
  const store = createStore(root, { trash: async from => trashed.push(path.basename(from)) });
  const now = Date.parse('2026-12-31T00:00:00Z');
  const make = async over => {
    const room = await store.create('회의');
    Object.assign(room, { messages: [{ id: 'm1', at: '2026-11-01T00:00:00Z' }], backup: 'm1' }, over);
    await store.save(room);
    return room.id;
  };
  const old = await make();
  await make({ backup: undefined }); // 올린 적 없음
  await make({ messages: [{ id: 'm1', at: '2026-11-01T00:00:00Z' }, { id: 'm2', at: '2026-11-02T00:00:00Z' }] }); // 올린 뒤 대화
  await make({ messages: [{ id: 'm1', at: '2026-12-20T00:00:00Z' }] }); // 최근
  await make({ restoredAt: '2026-12-20T00:00:00Z' }); // 최근에 불러옴
  await sweep(store, now);
  assert.deepEqual(trashed, [old]);
});
