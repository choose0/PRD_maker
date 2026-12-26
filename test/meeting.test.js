import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Meeting, transcript } from '../src/meeting.js';
import { AiError } from '../src/ai/claude.js';
import { DEPARTMENTS, rolesFor } from '../src/roles.js';

const tick = () => new Promise(r => setTimeout(r, 5));
const issue = (title = '노쇼', departments = ['planning', 'finance']) => ({ action: 'issue', text: '', title, departments, missing: ['기능'] });

// next/review/decision 은 순서대로 꺼내 쓰는 대본
function setup({ next = [issue()], review = [], decision = [], dept = {}, leftover = [] } = {}) {
  const room = { id: 'r', phase: 'intake', projectType: null, messages: [], issues: [], decisions: [], proposal: null, files: [] };
  const log = [];
  const agents = { moderator: { async ask(req) {
    log.push({ who: 'moderator', ...req });
    const kind = req.schema.title;
    if (kind === 'next') return next.length > 1 ? next.shift() : next[0];
    if (kind === 'review') return review.shift() ?? { rebuttals: [] };
    if (kind === 'summary') return { text: '어떻게 할까요?' };
    if (kind === 'leftover') return { items: leftover };
    return decision.shift() ?? { text: '경고만 준다', supersedes: '' };
  } } };
  // 결정문은 Gemini가 쓴다
  agents.decider = { async ask(req) {
    log.push({ who: 'decider', ...req });
    return decision.shift() ?? { text: '경고만 준다', supersedes: '' };
  } };
  for (const key of DEPARTMENTS) agents[key] = { async ask(req) {
    log.push({ who: key, ...req });
    return dept[key] ? dept[key](req) : `${key} 의견\n---\n${key} 근거`;
  } };
  const saved = [];
  const m = new Meeting({ room, agents, save: async r => saved.push(structuredClone(r)), emit: () => {} });
  const says = async text => { await m.userMessage(text); await m.idle(); };
  const froms = () => room.messages.filter(x => x.kind === 'chat').map(x => x.from);
  return { m, room, log, saved, says, froms };
}

test('맥락이 충분하면 질문 없이 첫 쟁점을 꺼낸다', async () => {
  const t = setup();
  await t.says('헬스장 앱');
  assert.equal(t.room.phase, 'meeting');
  assert.deepEqual(t.room.issues.map(i => [i.title, i.status]), [['노쇼', 'open']]);
  assert.ok(t.room.messages.some(x => x.kind === 'issue' && x.text === '노쇼'));
});

test('시작 질문은 한 번만 하고 답한 뒤에는 질문을 고를 수 없다', async () => {
  const t = setup({ next: [{ action: 'ask', text: '누가 쓰나요?' }, issue()] });
  await t.says('앱');
  assert.equal(t.room.messages.at(-1).text, '누가 쓰나요?');
  assert.equal(t.room.issues.length, 0);
  await t.says('회원');
  const [first, second] = t.log.filter(c => c.who === 'moderator' && c.schema.title === 'next');
  assert.ok(first.schema.properties.action.enum.includes('ask'));
  assert.ok(!second.schema.properties.action.enum.includes('ask'));
});

test('지목된 부서만 말하고 점검팀이 마지막에 말한다', async () => {
  const t = setup();
  await t.says('앱');
  assert.deepEqual(t.froms(), ['user', 'planning', 'finance', 'qa', 'moderator']);
  const m = t.room.messages.find(x => x.from === 'planning');
  assert.deepEqual([m.text, m.detail], ['planning 의견', 'planning 근거']);
});

test('첫 의견은 서로의 의견을 보지 않고 동시에 시작한다', async () => {
  const release = [];
  const wait = () => new Promise(r => release.push(() => r('의견')));
  const t = setup({ dept: { planning: wait, finance: wait } });
  await t.m.userMessage('앱');
  await tick();
  assert.equal(release.length, 2);
  release.forEach(f => f());
  await t.m.idle();
  const [a, b] = t.log.filter(c => ['planning', 'finance'].includes(c.who));
  assert.deepEqual(a.lines, b.lines);
  assert.ok(!a.lines.join('\n').includes('의견'));
});

test('의견이 갈린 부서만 한 번 반박하고 replyTo가 붙는다', async () => {
  const t = setup({ review: [{ rebuttals: [{ from: 'finance', to: 'planning', question: '비용은?' }] }] });
  await t.says('앱');
  assert.deepEqual(t.froms(), ['user', 'planning', 'finance', 'finance', 'qa', 'moderator']);
  const planning = t.room.messages.find(x => x.from === 'planning');
  const rebut = t.room.messages.filter(x => x.from === 'finance')[1];
  assert.equal(rebut.replyTo, planning.id);
});

test('@재무팀이라고 쓰면 재무팀만 답한다', async () => {
  const t = setup();
  await t.says('앱');
  const before = t.froms().length;
  await t.says('@재무팀 비용 알려줘');
  assert.deepEqual(t.froms().slice(before), ['user', 'finance']);
});

test('확인 전에는 결정이 저장되지 않는다', async () => {
  const t = setup();
  await t.says('앱');
  await t.m.requestDecision(); await t.m.idle();
  assert.equal(t.room.proposal.text, '경고만 준다');
  assert.equal(t.room.decisions.length, 0);
  await t.m.confirmDecision(false); await t.m.idle();
  assert.deepEqual([t.room.proposal, t.room.decisions.length, t.room.issues[0].status], [null, 0, 'open']);
});

test('확인을 두 번 눌러도 결정은 하나다', async () => {
  const t = setup();
  await t.says('앱');
  await t.m.requestDecision(); await t.m.requestDecision(); await t.m.idle();
  await Promise.all([t.m.confirmDecision(true, '고친 결정'), t.m.confirmDecision(true)]); await t.m.idle();
  assert.deepEqual(t.room.decisions.map(d => [d.id, d.text]), [['D-01', '고친 결정']]);
  assert.equal(t.room.issues[0].status, 'decided');
  assert.equal(t.log.filter(c => c.schema?.title === 'decision').length, 1);
});

test('답변 도중 온 사용자 말을 먼저 다루고 남은 단계는 건너뛴다', async () => {
  let release;
  let slow = true;
  const t = setup({
    next: [issue(), { action: 'consult', departments: ['dev'], text: '' }],
    dept: { planning: () => slow ? new Promise(r => { release = () => r('늦은 의견'); }) : '의견' },
  });
  await t.m.userMessage('앱');
  await tick();
  await t.m.userMessage('잠깐, 경고만 주면?');
  assert.equal(t.room.messages.at(-1).from, 'user');
  release();
  await t.m.idle();
  assert.ok(t.room.messages.some(x => x.text === '늦은 의견'));
  assert.ok(!t.froms().includes('qa'));
  assert.equal(t.froms().at(-1), 'dev');
});

test('나중에를 고르면 deferred로 남고 다음 쟁점으로 간다', async () => {
  const t = setup({ next: [issue('노쇼'), issue('결제')] });
  await t.says('앱');
  await t.m.defer(); await t.m.idle();
  assert.deepEqual(t.room.issues.map(i => [i.title, i.status]), [['노쇼', 'deferred'], ['결제', 'open']]);
});

test('이전 결정을 바꾸면 supersedes가 기록되고 옛 결정은 유효 목록에서 빠진다', async () => {
  const t = setup({ next: [issue('a'), issue('b'), issue('c')], decision: [{ text: '하나', supersedes: '' }, { text: '둘', supersedes: 'D-01' }] });
  await t.says('앱');
  for (let i = 0; i < 2; i++) {
    await t.m.requestDecision(); await t.m.idle();
    await t.m.confirmDecision(true); await t.m.idle();
  }
  assert.equal(t.room.decisions[1].supersedes, 'D-01');
  const task = t.log.filter(c => c.schema?.title === 'next').at(-1).task;
  assert.ok(task.includes('D-02') && !task.includes('D-01 하나'));
});

test('한 부서가 실패해도 나머지로 계속하고 다시 시도할 수 있다', async () => {
  let fail = true;
  const t = setup({ dept: { finance: () => { if (fail) throw new AiError('limit', '사용량 한도'); return '다시 성공'; } } });
  await t.says('앱');
  const err = t.room.messages.find(x => x.kind === 'error');
  assert.equal(err.from, 'finance');
  assert.match(err.text, /사용량 한도/);
  assert.deepEqual(t.froms(), ['user', 'planning', 'qa', 'moderator']);
  assert.ok(!t.log.at(-1).lines.join().includes('사용량 한도'));
  fail = false;
  await t.m.retry(err.id); await t.m.retry(err.id); await t.m.idle();
  assert.equal(t.room.messages.filter(x => x.text === '다시 성공').length, 1);
  assert.equal(err.retry, null);
});

test('진행자가 실패하면 멈추고 다시 시도하면 이어간다', async () => {
  let n = 0;
  const t = setup();
  const real = t.m.agents.moderator;
  t.m.agents.moderator = { ask: r => (n++ ? real.ask(r) : Promise.reject(new AiError('failed', '끊김'))) };
  await t.says('앱');
  const err = t.room.messages.at(-1);
  assert.equal(err.kind, 'error');
  await t.m.retry(err.id); await t.m.idle();
  assert.equal(t.room.issues.length, 1);
});

test('빠진 항목이 있으면 finish 대신 다음 쟁점을 꺼낸다', async () => {
  const t = setup({ next: [{ action: 'finish', text: '끝', missing: ['비용'] }, issue('비용')] });
  await t.says('앱');
  assert.equal(t.room.issues[0].title, '비용');
  assert.ok(!t.room.messages.some(x => x.text === '끝'));
});

test('프로젝트 성격을 판단하면 채팅방에 알린다', async () => {
  const t = setup({ next: [{ ...issue(), projectType: 'personal' }] });
  await t.says('앱');
  assert.equal(t.room.projectType, 'personal');
  assert.ok(t.room.messages.some(x => x.from === 'system' && /개인 프로젝트/.test(x.text)));
});

test('열린 쟁점이 있으면 결정하기 전에는 다음 쟁점이나 마무리로 가지 않는다', async () => {
  const t = setup({ next: [issue('a'), issue('b')] }); // 진행자가 형식을 어기고 issue를 내도 막는다
  await t.says('앱');
  await t.says('첫 번째 안이 좋아');
  const task = t.log.filter(c => c.schema?.title === 'next').at(-1);
  assert.deepEqual(task.schema.properties.action.enum, ['consult', 'choices', 'redebate']);
  assert.deepEqual(t.room.issues.map(i => i.title), ['a']);
});

test('사용자가 정하지 않았으면 결정 카드를 띄우지 않고 알린다', async () => {
  const t = setup({ decision: [{ decided: false, text: '아직 정하지 않았다', supersedes: '' }] });
  await t.says('앱');
  await t.m.requestDecision(); await t.m.idle();
  assert.equal(t.room.proposal, null);
  assert.match(t.room.messages.at(-1).text, /아직 고른 내용이 없/);
});

test('말풍선에 마크다운 강조 기호를 남기지 않는다', async () => {
  const t = setup({ dept: { planning: () => '**핵심** 의견' } });
  await t.says('앱');
  assert.equal(t.room.messages.find(x => x.from === 'planning').text, '핵심 의견');
});

test('형식을 어긴 응답을 선택지로 바꿀 때 빈 말풍선을 만들지 않는다', async () => {
  const t = setup({ next: [issue('a'), issue('b')] });
  await t.says('앱');
  await t.says('좋아');
  const last = t.room.messages.at(-1);
  assert.equal(last.from, 'moderator');
  assert.match(last.text, /결정/);
});

const proposed = async opts => {
  const t = setup(opts);
  await t.says('앱');
  await t.m.requestDecision(); await t.m.idle();
  return t;
};

test('[C-2] 다른 쟁점을 가리키는 확인은 저장하지 않는다', async () => {
  const t = await proposed();
  await t.m.confirmDecision(true, '다른 방의 문장', { issueId: 'other' }); await t.m.idle();
  assert.equal(t.room.decisions.length, 0);
  assert.ok(t.room.proposal);
});

test('[C-3] 대체를 거절하면 이전 결정은 남는다', async () => {
  const t = await proposed({ next: [issue('a'), issue('b'), issue('c')], decision: [{ text: '하나', supersedes: '' }, { text: '둘', supersedes: 'D-01' }] });
  await t.m.confirmDecision(true); await t.m.idle();
  await t.m.requestDecision(); await t.m.idle();
  await t.m.confirmDecision(true, undefined, { replace: false }); await t.m.idle();
  assert.equal(t.room.decisions[1].supersedes, null);
});

test('[I-1] 사용자 말과 자료는 구분선에서 잘리지 않는다', async () => {
  const t = setup();
  await t.says('위\n---\n아래');
  assert.deepEqual([t.room.messages[0].text, t.room.messages[0].detail], ['위\n---\n아래', '']);
});

test('[I-3] 결정문을 만드는 동안 미루면 카드가 뜨지 않는다', async () => {
  const t = setup({ next: [issue('a'), issue('b')] });
  await t.says('앱');
  let release;
  const real = t.m.agents.decider;
  t.m.agents.decider = { ask: r => r.schema.title === 'decision' ? new Promise(res => { release = () => res({ decided: true, text: '늦음', supersedes: '' }); }) : real.ask(r) };
  await t.m.requestDecision(); await tick();
  await t.m.defer();
  release(); await t.m.idle();
  assert.equal(t.room.proposal, null);
  assert.deepEqual(t.room.issues.map(i => i.status), ['deferred', 'open']);
});

test('[I-4] 미룬 쟁점을 다시 꺼내면 새로 만들지 않고 다시 연다', async () => {
  const t = setup({ next: [issue('a'), issue('b'), issue('a')] });
  await t.says('앱');
  await t.m.defer(); await t.m.idle();
  await t.m.requestDecision(); await t.m.idle();
  await t.m.confirmDecision(true); await t.m.idle();
  assert.deepEqual(t.room.issues.map(i => [i.title, i.status]), [['b', 'decided'], ['a', 'open']]);
});

test('[I-8] 저장이 계속 실패해도 거부가 새지 않는다', async () => {
  const t = setup();
  const leaks = [];
  const onLeak = e => leaks.push(e);
  process.on('unhandledRejection', onLeak);
  let n = 0;
  t.m.save = async () => { if (n++) throw new Error('disk full'); };
  await t.m.userMessage('앱');
  await t.m.idle(); await tick();
  process.off('unhandledRejection', onLeak);
  assert.deepEqual(leaks, []);
});

test('[I-9] 끼어들어 점검이 빠진 쟁점은 결정 전에 점검을 먼저 거친다', async () => {
  let release, slow = true;
  const t = setup({
    next: [issue(), { action: 'consult', departments: ['dev'], text: '' }],
    dept: { planning: () => slow ? new Promise(r => { release = () => r('늦음'); }) : '의견' },
  });
  await t.m.userMessage('앱'); await tick();
  await t.m.userMessage('잠깐'); release(); await t.m.idle();
  assert.ok(!t.froms().includes('qa'));
  await t.m.requestDecision(); await t.m.idle();
  assert.equal(t.froms().at(-1), 'qa');
  assert.ok(t.room.proposal);
});

test('문서 방은 문서 부서와 설계서 항목으로 진행한다', async () => {
  const t = setup({ next: [issue('목차', ['editorial', 'reader'])] });
  t.room.type = 'report';
  for (const key of ['editorial', 'reader']) t.m.agents[key] = { async ask() { return `${key} 의견`; } };
  await t.says('분기 보고서');
  assert.deepEqual(t.froms(), ['user', 'editorial', 'reader', 'qa', 'moderator']);
  const next = t.log.find(c => c.who === 'moderator' && c.schema.title === 'next');
  assert.ok(next.schema.properties.departments.items.enum.includes('editorial'));
  assert.ok(!next.schema.properties.departments.items.enum.includes('dev'));
  assert.match(next.task, /목차/);
});

test('자료조사 답의 출처는 자료로 쌓이고, 켜 둔 자료만 모두에게 전달된다', async () => {
  const found = { text: '비슷한 앱이 있습니다', sources: [
    { title: '예약 앱\n소개', url: 'https://a.example/x', summary: '월 1만원' },
    { title: '나쁜 주소', url: 'javascript:alert(1)', summary: 'x' },
  ] };
  const t = setup({ dept: { research: () => found } });
  await t.says('@자료조사 비슷한 앱 찾아줘');
  await t.says('@자료조사 다시');
  assert.deepEqual(t.room.sources.map(s => [s.kind, s.title, s.url, s.on]), [['web', '예약 앱 소개', 'https://a.example/x', true]]);
  assert.equal(t.log.find(c => c.who === 'research').schema.title, 'research');
  await t.says('@개발 어때?');
  assert.match(t.log.findLast(c => c.who === 'dev').sources, /월 1만원/);
  await t.m.changeSource(t.room.sources[0].id, { on: false });
  await t.says('@개발 지금은?');
  assert.equal(t.log.findLast(c => c.who === 'dev').sources, '');
  await t.m.changeSource(t.room.sources[0].id, { remove: true });
  assert.deepEqual(t.room.sources, []);
});

test('링크를 넣으면 자료조사팀이 읽어 자료로 만든다', async () => {
  const t = setup({ dept: { research: () => ({ text: '읽음', sources: [{ title: '문서', url: 'https://other.example', summary: '핵심 요약' }] }) } });
  t.m.addLink('https://b.example/doc');
  await t.m.idle();
  assert.deepEqual(t.room.sources.map(s => [s.title, s.url, s.content]), [['문서', 'https://b.example/doc', '핵심 요약']]);
});


test('결정문은 선택지를 가리키지 말고 내용을 풀어 쓰라고 한다', async () => {
  const t = setup();
  await t.says('앱');
  await t.m.requestDecision();
  await t.m.idle();
  const ask = t.log.find(c => c.schema?.title === 'decision');
  assert.match(ask.task, /가리키지 말고/);
  assert.match(ask.task, /고른 선택지의 내용/);
});

test('규칙 파일이 등록된 문서 방은 모든 부서에 양식을 묻지 말라고 알린다', async () => {
  const t = setup();
  t.m.reference = ['C:\\규칙\\과제 제출 형식.md', 'C:\\규칙\\과제 제출 형식 레퍼런스.hwpx'];
  await t.says('과제');
  assert.ok(t.log.length > 2);
  for (const c of t.log) assert.match(c.task, /과제 제출 형식\.md, 과제 제출 형식 레퍼런스\.hwpx.*이미 등록.*쟁점으로 삼지/s);
});

test('규칙 파일이 없으면 등록 안내를 붙이지 않는다', async () => {
  const t = setup();
  await t.says('앱');
  for (const c of t.log) assert.doesNotMatch(c.task, /이미 등록/);
});

const redebate = (title = '', departments = []) => ({ action: 'redebate', text: '', title, departments, missing: [] });

test('결정 전에 방향을 뒤집으면 같은 쟁점을 다시 토론하고 옛 결정 카드는 버린다', async () => {
  const t = setup({ next: [issue(), redebate()] });
  await t.says('앱');
  await t.m.requestDecision(); await t.m.idle();
  const before = t.froms().length;
  await t.says('2세대부터로 바꾸자');
  assert.deepEqual(t.froms().slice(before), ['user', 'planning', 'finance', 'qa', 'moderator']);
  assert.equal(t.room.proposal, null);
  assert.deepEqual(t.room.issues.map(i => [i.title, i.status]), [['노쇼', 'open']]);
});

test('다른 쟁점 중에 확정한 결정을 뒤집으면 지금 쟁점은 미루고 그 쟁점을 다시 토론한다', async () => {
  const t = setup({ next: [issue(), issue('알림'), redebate('노쇼', ['dev', 'finance'])] });
  await t.says('앱');
  await t.m.requestDecision(); await t.m.idle();
  await t.m.confirmDecision(true); await t.m.idle();
  const before = t.froms().length;
  await t.says('노쇼 결정 뒤집자');
  assert.deepEqual(t.froms().slice(before), ['user', 'dev', 'finance', 'qa', 'moderator']);
  assert.deepEqual(t.room.issues.map(i => [i.title, i.status]), [['노쇼', 'decided'], ['알림', 'deferred'], ['노쇼', 'open']]);
});

test('진행자에게 방향을 뒤집으면 다시 토론하라고 알린다', async () => {
  const t = setup();
  await t.says('앱');
  await t.says('바꾸자');
  const task = t.log.filter(c => c.schema?.title === 'next').at(-1).task;
  assert.match(task, /뒤집.*redebate/s);
});

test('안건 말풍선은 어느 안건인지 번호로 구분할 수 있게 issueId를 남긴다', async () => {
  const t = setup({ next: [issue(), issue('알림'), redebate('노쇼')] });
  await t.says('앱');
  await t.m.requestDecision(); await t.m.idle();
  await t.m.confirmDecision(true); await t.m.idle();
  await t.says('노쇼 결정 뒤집자');
  assert.deepEqual(t.room.messages.filter(x => x.kind === 'issue').map(x => x.issueId), t.room.issues.map(i => i.id));
});

test('결정문은 Gemini 서기가 쓰고 글로 온 JSON도 읽는다', async () => {
  const t = setup({ decision: ['알겠습니다.\n```json\n{"decided": true, "text": "1세대부터 다룬다", "supersedes": ""}\n```'] });
  await t.says('앱');
  await t.m.requestDecision(); await t.m.idle();
  assert.equal(t.room.proposal.text, '1세대부터 다룬다');
  const call = t.log.find(c => c.schema?.title === 'decision');
  assert.equal(call.who, 'decider');
  assert.match(call.task, /JSON/);
});

test('고를 수 없는 행동이 오면 쟁점을 바꾸지 않는다', async () => {
  const t = setup({ next: [issue(), issue('다른 쟁점')] });
  await t.says('헬스장 앱');
  await t.says('음');
  assert.deepEqual(t.room.issues.map(i => i.title), ['노쇼']);
});

test('열린 쟁점이 없으면 말로만 묻지 않고 쟁점을 다시 고르게 한다', async () => {
  const t = setup({ next: [issue(), { action: 'choices', text: 'Esc는 어떻게 할까요?', missing: [] }, issue('Esc 동작')] });
  await t.says('헬스장 앱');
  await t.m.defer();
  await t.m.idle();
  assert.deepEqual(t.room.issues.map(i => i.title), ['노쇼', 'Esc 동작']);
  assert.ok(!t.room.messages.some(x => x.text === 'Esc는 어떻게 할까요?'));
});

const OPTIONS = [{ title: '창을 남긴다', detail: '디자인팀 안' }, { title: '바로 숨긴다', detail: '기획팀 안' }];
const withOptions = () => setup({ next: [issue(), { action: 'choices', text: '골라 주세요', options: OPTIONS }] });

test('진행자가 준 선택지는 메시지에 따로 담기고 다른 AI도 읽는다', async () => {
  const t = withOptions();
  await t.says('앱');
  await t.says('정리해 줘');
  const m = t.room.messages.at(-1);
  assert.deepEqual(m.options, OPTIONS);
  assert.equal(m.issueId, t.room.issues[0].id);
  assert.match(transcript(t.room).at(-1), /A\. 창을 남긴다: 디자인팀 안\nB\. 바로 숨긴다/);
});

test('선택지를 골라 누르면 고른 내용을 말로 남기고 결정 카드를 만든다', async () => {
  const t = withOptions();
  await t.says('앱');
  await t.says('정리해 줘');
  const { id } = t.room.messages.at(-1);
  await t.m.choose(id, [1]); await t.m.idle();
  assert.ok(t.room.messages.some(x => x.from === 'user' && x.text === 'B. 바로 숨긴다(으)로 할게.'));
  assert.equal(t.room.proposal.text, '경고만 준다');
});

test('지난 선택지나 빈 선택은 무시한다', async () => {
  const t = withOptions();
  await t.says('앱');
  await t.says('정리해 줘');
  const { id } = t.room.messages.at(-1);
  const before = t.room.messages.length;
  await t.m.choose(id, []); await t.m.choose('없는 것', [0]); await t.m.choose(id, [9]);
  t.room.issues[0].status = 'deferred';
  await t.m.choose(id, [0]);
  assert.equal(t.room.messages.length, before);
});

test('앱 회의는 최종 모습과 단계를 정하게 하고 문서 회의에는 적용하지 않는다', () => {
  const task = type => new Meeting({ room: { type, issues: [], decisions: [], messages: [] } }).nextTask('');
  for (const s of ['최종 모습', '단계별 계획', '뒷단계']) assert.ok(task('app').includes(s), s);
  assert.ok(!task('report').includes('뒷단계'));
  assert.ok(rolesFor('app').dev.system.includes('완성된 모습'));
  assert.ok(!rolesFor('report').qa.system.includes('완성된 모습'));
});

test('정리하기 전에 남은 세부 항목을 추천값과 함께 한 번만 묻는다', async () => {
  const finish = { action: 'finish', text: '정리할까요?', missing: [] };
  const t = setup({ next: [finish], leftover: [{ question: '며칠 전부터 임박인가요?', recommend: '3일' }] });
  await t.says('앱');
  assert.deepEqual(t.room.issues.map(i => [i.title, i.status]), [['남은 세부 항목', 'open']]);
  assert.match(t.room.messages.at(-1).text, /1\. 며칠 전부터 임박인가요\? 추천: 3일/);
  assert.ok(!t.room.messages.some(x => x.text === '정리할까요?'));
  await t.says('추천대로');
  const task = t.log.filter(c => c.schema?.title === 'next').at(-1);
  assert.deepEqual(task.schema.properties.action.enum, ['consult', 'choices']);
  await t.m.defer();
  await t.m.idle();
  assert.equal(t.room.messages.at(-1).text, '정리할까요?');
  assert.equal(t.log.filter(c => c.schema?.title === 'leftover').length, 1);
});

test('남은 항목이 없거나 문서 회의면 바로 정리할지 묻는다', async () => {
  const finish = { action: 'finish', text: '정리할까요?', missing: [] };
  const none = setup({ next: [finish] });
  await none.says('앱');
  assert.equal(none.room.messages.at(-1).text, '정리할까요?');
  const doc = setup({ next: [finish], leftover: [{ question: 'q', recommend: 'r' }] });
  doc.room.type = 'report';
  await doc.says('보고서');
  assert.equal(doc.room.issues.length, 0);
});
