import { ROLES, DEPARTMENTS } from '/roles.js';

const $ = s => document.querySelector(s);
const COLORS = { moderator: '#33475b', planning: '#1f6b40', design: '#99285f', dev: '#1f5a99', finance: '#875407', qa: '#ab2424', legal: '#5b35a8' };
const MODEL = { claude: 'Claude', gemini: 'Gemini' };
const SHORT = { moderator: '진행', planning: '기획', design: '디자인', dev: '개발', finance: '재무', qa: 'QA', legal: '법무' };
const STATUS = { open: '논의 중', decided: '결정', deferred: '나중에' };
let room = null, source = null, alive = null, prdText = '';
const expanded = new Set(), typing = new Set();

// AI가 만든 글은 항상 textContent로만 넣는다
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else node[k] = v;
  }
  node.append(...children.filter(Boolean));
  return node;
}

function toast(message) {
  $('#toast').textContent = message;
  $('#toast').hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { $('#toast').hidden = true; }, 4000);
}

async function api(path, options) {
  try {
    const res = await fetch('/api/' + path, options);
    const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
    if (!res.ok) throw new Error(data.error || res.statusText);
    return data;
  } catch (e) {
    toast(e.message === 'Failed to fetch' ? '서버에 연결할 수 없습니다. 창을 닫고 아이콘으로 다시 열어 주세요.' : e.message);
    return null;
  }
}
const post = (action, body = {}) => api(`rooms/${room.id}/${action}`, { method: 'POST', body: JSON.stringify(body) });

async function loadRooms() {
  const rooms = await api('rooms');
  if (!rooms) return;
  $('#rooms').replaceChildren(...rooms.map(r => el('li', {}, el('button', {
    onclick: () => { location.hash = r.id; }, ariaCurrent: String(r.id === room?.id),
  }, el('b', { text: r.title }), el('small', { text: r.phase === 'done' ? 'PRD 완성' : r.last || '새 대화' })))));
}

function openRoom(id) {
  source?.close();
  alive?.close();
  alive = null;
  room = null; typing.clear(); expanded.clear();
  // 이전 방의 결정 카드와 목록이 남지 않게 비운다
  $('#proposal').hidden = true;
  $('#decisions').hidden = true;
  $('#agenda').hidden = true;
  $('#record').hidden = true;
  if (!id) {
    $('#messages').replaceChildren(welcome());
    // 브라우저는 주소당 연결이 6개라 창마다 하나만 쓴다. 방을 열면 방 연결이 생존 신호를 겸한다
    alive = new EventSource('/api/alive');
    return loadRooms();
  }
  source = new EventSource(`/api/rooms/${id}/events`);
  source.addEventListener('room', e => { room = JSON.parse(e.data); render(); loadRooms(); });
  source.addEventListener('message', e => {
    const m = JSON.parse(e.data);
    if (!room || room.messages.some(x => x.id === m.id)) return;
    room.messages.push(m);
    render();
    loadRooms();
  });
  source.addEventListener('typing', e => {
    const { from, on } = JSON.parse(e.data);
    on ? typing.add(from) : typing.delete(from);
    renderTyping();
  });
}

const time = at => new Date(at).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });

function bubble(m) {
  if (m.kind !== 'chat') {
    const retry = m.retry && el('button', { text: '다시 시도', onclick: () => post('retry', { messageId: m.id }) });
    const no = m.kind === 'issue' ? room.issues.findIndex(i => i.title === m.text) + 1 : 0;
    const decided = m.kind === 'system' && /^결정 D-\d/.test(m.text) ? ' decided' : '';
    return el('div', { class: `center ${m.kind}${decided}` }, el('span', { text: no ? `안건 ${no}. ${m.text}` : m.text }), retry);
  }
  const target = m.replyTo && room.messages.find(x => x.id === m.replyTo);
  const box = el('div', { class: 'body' },
    target && el('span', { class: 'quote', text: `↪ ${ROLES[target.from]?.name ?? '나'}에게 답장: ${target.text}` }),
    el('span', { text: m.text }),
    m.detail && expanded.has(m.id) && el('div', { class: 'detail', text: m.detail }),
    m.detail && el('button', { class: 'more', text: expanded.has(m.id) ? '접기' : '전체보기', onclick: () => { expanded.has(m.id) ? expanded.delete(m.id) : expanded.add(m.id); render(); } }));
  if (m.from === 'user') return el('div', { class: 'message user' }, box, el('time', { text: time(m.at) }));
  const role = ROLES[m.from];
  const node = el('article', { class: 'message' }, badge(m.from),
    el('div', {}, el('div', { class: 'who' }, el('b', { text: role.name }), el('small', { text: MODEL[role.ai] }), el('time', { text: time(m.at) })), box));
  node.style.setProperty('--c', COLORS[m.from]);
  return node;
}

function badge(key) {
  const node = el('span', { class: 'badge', text: SHORT[key], ariaHidden: 'true' });
  node.style.setProperty('--c', COLORS[key]);
  return node;
}

// 채팅방이 없거나 아직 아무 말도 없을 때 보여주는 안내
function welcome() {
  const step = (title, text) => el('li', {}, el('b', { text: title }), el('span', { text }));
  return el('div', { class: 'welcome' },
    el('h3', { text: room ? '무엇을 만들고 싶으세요?' : '회의를 열어 볼까요?' }),
    el('p', { text: room ? '한두 문장이면 충분합니다. 메모나 화면 캡처도 끌어다 놓을 수 있습니다.' : '왼쪽의 [+ 새 PRD]를 누르면 회의가 시작됩니다.' }),
    el('ol', { class: 'steps' },
      step('안건', '진행자가 한 번에 하나씩 꺼냅니다.'),
      step('토론', '부서들이 각자 관점에서 따져 봅니다.'),
      step('결정', '마지막 결정은 내가 합니다.')),
    el('ul', { class: 'members' }, ...Object.keys(SHORT).map(k => el('li', {}, badge(k), el('span', { text: ROLES[k].name })))));
}

function renderRecord() {
  $('#record').hidden = !room.issues.length;
  $('#agenda-list').replaceChildren(...room.issues.map(i => el('li', { class: i.status },
    el('span', { text: i.title }), el('em', { text: STATUS[i.status] }))));
}

function renderTyping() {
  const names = [...typing].map(k => ROLES[k]?.name).filter(Boolean);
  $('#typing').textContent = names.length ? `${names.join(', ')} 입력 중...` : room?.busy ? '회의 진행 중...' : '';
}

function render() {
  const view = $('#messages');
  // 위로 올려 읽는 중이면 끌어내리지 않는다
  const atBottom = view.scrollHeight - view.scrollTop - view.clientHeight < 60 || view.dataset.room !== room.id;
  view.dataset.room = room.id;
  view.replaceChildren(...room.messages.map(bubble));
  if (!room.messages.length) view.append(welcome());
  renderRecord();

  $('#title').textContent = room.title;
  $('#composer').hidden = false;
  const current = room.issues.findIndex(i => i.status === 'open');
  $('#agenda').hidden = current < 0;
  if (current >= 0) $('#agenda').textContent = `지금 안건 ${current + 1}. ${room.issues[current].title}`;
  $('#finish').hidden = !room.issues.length;
  $('#finish').disabled = room.phase === 'writing';
  $('#finish').textContent = room.phase === 'writing' ? 'PRD 작성 중...' : 'PRD 만들기';
  $('#view-prd').hidden = !room.hasPrd;
  $('#view-prd').textContent = room.phase === 'done' ? 'PRD 보기' : 'PRD 보기 (이전 버전)';
  const writing = room.phase === 'writing';
  for (const node of document.querySelectorAll('#composer button, #composer textarea, #composer input, #proposal button')) node.disabled = writing;

  const replaced = new Set(room.decisions.map(d => d.supersedes).filter(Boolean));
  const decisions = room.decisions.filter(d => !replaced.has(d.id));
  $('#notice').hidden = !decisions.length;
  if (decisions.length) $('#notice').replaceChildren(el('span', { text: `결정 ${decisions.length}건 (최근: ${decisions.at(-1).text})` }));
  else $('#decisions').hidden = true;
  const items = () => decisions.map(d => el('li', {}, el('b', { text: d.id }), el('span', { text: d.text })));
  $('#decisions').replaceChildren(...items());
  $('#decision-list').replaceChildren(...(decisions.length ? items() : [el('li', { class: 'none', text: '아직 없습니다.' })]));

  const proposal = room.proposal;
  if (proposal && ($('#proposal').hidden || $('#proposal').dataset.issue !== proposal.issueId)) {
    $('#proposal-text').value = proposal.text;
    $('#proposal').dataset.issue = proposal.issueId;
    const old = room.decisions.find(d => d.id === proposal.supersedes);
    $('#replace').hidden = !old;
    $('#replace-check').checked = !!old;
    $('#replace-text').textContent = old ? `${old.id} "${old.text}"을(를) 대체합니다` : '';
  }
  $('#proposal').hidden = !proposal;
  // 결정 카드가 떠 있거나 열린 쟁점이 없으면 입력창 쪽 결정 버튼은 숨긴다
  const open = room.issues.some(i => i.status === 'open');
  for (const b of document.querySelectorAll('#composer [data-decision]')) b.hidden = !!proposal || !open;
  renderTyping();
  if (atBottom) view.scrollTop = room.messages.length ? view.scrollHeight : 0;
}

// PRD 보기용 최소 표시: 제목, 목록, 인용만. 글은 textContent로 넣는다
function markdown(text) {
  return text.split(/\r?\n/).filter(line => line.trim()).map(line => {
    const plain = line.replace(/\*\*/g, '');
    const head = plain.match(/^(#{1,4}) +(.*)/);
    if (head) return el(`h${Math.min(head[1].length + 1, 4)}`, { text: head[2] });
    if (plain.startsWith('> ')) return el('blockquote', { text: plain.slice(2) });
    const item = plain.match(/^\s*- +(.*)/);
    return item ? el('p', { class: 'li', text: item[1] }) : el('p', { text: plain });
  });
}

async function send() {
  const input = $('#input');
  const text = input.value.trim();
  if (!text || !room) return;
  input.value = '';
  if (!await post('message', { text })) input.value = text;
}

async function upload(files) {
  if (!room) return;
  for (const file of files) {
    const name = file.name || 'paste.png';
    if (await api(`rooms/${room.id}/files?name=${encodeURIComponent(name)}`, { method: 'POST', body: file })) toast(`${name} 첨부됨`);
  }
}

$('#new-room').onclick = async () => {
  const created = await api('rooms', { method: 'POST', body: '{}' });
  if (created) location.hash = created.id;
};
$('#composer').onsubmit = e => { e.preventDefault(); send(); };
$('#input').onkeydown = e => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return; // 한글 조합 중 Enter는 무시
  e.preventDefault();
  send();
};
$('#input').onpaste = e => {
  const files = [...e.clipboardData.files];
  if (files.length) { e.preventDefault(); upload(files); }
};
$('#file').onchange = e => { upload([...e.target.files]); e.target.value = ''; };
document.ondragover = e => { e.preventDefault(); document.body.classList.add('dragging'); };
document.ondragleave = e => { if (!e.relatedTarget) document.body.classList.remove('dragging'); };
document.ondrop = e => { e.preventDefault(); document.body.classList.remove('dragging'); upload([...e.dataTransfer.files]); };

$('#mentions').replaceChildren(...DEPARTMENTS.map(k => el('button', {
  type: 'button', text: '@' + ROLES[k].name,
  onclick: () => { $('#input').value = `@${ROLES[k].name} ${$('#input').value}`; $('#input').focus(); },
})));

for (const button of document.querySelectorAll('[data-decision]')) {
  button.onclick = () => post('decision', { action: button.dataset.decision, text: $('#proposal-text').value,
    issueId: $('#proposal').dataset.issue, replace: $('#replace-check').checked });
}
$('#notice').onclick = () => {
  $('#decisions').hidden = !$('#decisions').hidden;
  $('#notice').ariaExpanded = String(!$('#decisions').hidden);
};
$('#finish').onclick = () => post('finish');
$('#view-prd').onclick = async () => {
  const text = await api(`rooms/${room.id}/prd`);
  if (text === null) return;
  prdText = text;
  $('#prd-text').replaceChildren(...markdown(text));
  $('#prd').showModal();
};
$('#copy').onclick = () => navigator.clipboard.writeText(prdText).then(() => toast('복사했습니다'));
$('#folder').onclick = () => post('open-folder');
$('#close-prd').onclick = () => $('#prd').close();

// 창을 닫기 전에 한 번 확인한다. 문구는 브라우저가 정한다
window.onbeforeunload = e => e.preventDefault();
window.onhashchange = () => openRoom(location.hash.slice(1));
openRoom(location.hash.slice(1));
