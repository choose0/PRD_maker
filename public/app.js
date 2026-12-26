import { rolesFor, departmentsFor, isDoc, TYPES, MODELS } from '/roles.js';

const $ = s => document.querySelector(s);
const COLORS = { moderator: '#33475b', planning: '#1f6b40', design: '#99285f', dev: '#1f5a99', finance: '#875407', qa: '#ab2424', legal: '#5b35a8', research: '#0f6370', editorial: '#1f6b40', reader: '#875407' };
// 'gemini-4-neon-low' → 'Gemini 4 Neon', 'sonnet' → 'Claude Sonnet'
const title = id => id.replace(/-(low|medium|high)$/, '').split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
const MODEL = { claude: `Claude ${title(MODELS.claude)}`, gemini: title(MODELS.gemini) };
const SHORT = { moderator: '진행', planning: '기획', design: '디자인', dev: '개발', finance: '재무', qa: '점검', legal: '법무', research: '조사', editorial: '편집', reader: '독자' };
const VERDICT = { pass: '통과', fail: '실패', manual: '직접 확인' };
// 방 종류에 따라 부서와 결과물 이름이 다르다
const roles = () => rolesFor(room?.type);
const STATUS = { open: '논의 중', decided: '결정', deferred: '나중에' };
let room = null, source = null, alive = null, prdText = '';
const expanded = new Set(), typing = new Set(), picked = new Set();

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
  const box = $('#toast'); // popover라서 열린 창 위에도 보인다
  box.textContent = message;
  if (box.matches(':popover-open')) box.hidePopover();
  box.showPopover();
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => box.hidePopover(), 4000);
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
const postTo = (id, action, body = {}) => api(`rooms/${id}/${action}`, { method: 'POST', body: JSON.stringify(body) });
const post = (action, body) => postTo(room.id, action, body);
let target = null; // 고치거나 지울 목록 항목

async function loadRooms() {
  const rooms = await api('rooms');
  if (!rooms) return;
  $('#rooms').replaceChildren(...rooms.map(r => el('li', {},
    el('button', { class: 'open-room', onclick: () => { location.hash = r.id; }, ariaCurrent: String(r.id === room?.id) },
      el('b', { text: r.title }),
      el('small', { text: r.note || `${isDoc(r.type) ? `${TYPES[r.type]}, ` : ''}${r.phase === 'done' ? '작성 완료' : r.last || '새 대화'}` })),
    el('div', { class: 'tools' },
      el('button', { text: '수정', ariaLabel: `${r.title} 수정`, onclick: () => {
        target = r;
        $('#edit-name').value = r.title;
        $('#edit-note').value = r.note;
        $('#edit').showModal();
      } }),
      el('button', { text: '삭제', ariaLabel: `${r.title} 삭제`, onclick: () => {
        target = r;
        $('#remove-text').textContent = `"${r.title}" 회의를 목록에서 지웁니다. 파일은 Windows 휴지통으로 갑니다.`;
        $('#remove').showModal();
      } })))));
}

// 남은 사용량. 막대는 남은 양, 옆 글은 다시 채워지기까지 남은 시간
let usage = null, refreshing = false;
function until(at) {
  const min = Math.ceil((new Date(at) - Date.now()) / 60_000);
  if (min <= 0) return '곧 다시 참';
  if (min >= 1440) return `${Math.round(min / 1440)}일 뒤 다시 참`;
  const hour = Math.floor(min / 60);
  return `${hour ? `${hour}시간 ` : ''}${min % 60}분 뒤 다시 참`;
}

function renderUsage() {
  if (!usage) { $('#usage').hidden = false; $('#usage').replaceChildren(el('li', { text: '사용량 읽는 중...' })); return; }
  $('#usage').hidden = !usage.length;
  $('#usage').replaceChildren(...usage.map(u => el('li', { class: u.left !== null && u.left < 20 ? 'low' : '' },
    el('span', { text: u.label }),
    u.left !== null && el('meter', { min: 0, max: 100, value: u.left, ariaLabel: `${u.label} 남은 양` }),
    el('b', { text: u.left === null ? '값을 못 가져옴' : `${u.left}% 남음` }),
    u.reset && el('small', { text: until(u.reset), title: new Date(u.reset).toLocaleString('ko-KR') }))),
    el('li', { class: 'refresh' }, el('button', { type: 'button', text: refreshing ? '읽는 중...' : '새로 고침', disabled: refreshing, onclick: () => loadUsage(true) })));
}
setInterval(renderUsage, 60_000);

async function loadUsage(fresh) {
  if (fresh) { refreshing = true; renderUsage(); }
  if (!usage) renderUsage();
  const list = await api(fresh ? 'usage?fresh=1' : 'usage');
  if (fresh) refreshing = false;
  if (list) usage = list;
  renderUsage();
}

function openRoom(id) {
  loadUsage();
  source?.close();
  alive?.close();
  alive = null;
  room = null; typing.clear(); expanded.clear();
  // 이전 방의 결정 카드와 목록이 남지 않게 비운다
  if (!id) {
    $('#title').textContent = '회의를 시작해 주세요';
    $('#typing').textContent = '';
    for (const sel of ['#composer', '#notice', '#finish', '#cancel', '#view-prd', '#drive-save']) $(sel).hidden = true;
  }
  $('#cancel').hidden = true;
  $('#proposal').hidden = true;
  $('#decisions').hidden = true;
  $('#agenda').hidden = true;
  $('#record').hidden = true;
  for (const id of ['#sources-toggle']) $(id).hidden = true;
  $('#record').classList.remove('open');
  $('#source-text').value = $('#link-text').value = '';
  $('#add-state').textContent = '';
  $('#add').close();
  $('#check').close();
  $('#folder-path').value = '';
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
    if (!on) loadUsage();
    renderTyping();
  });
}

const time = at => new Date(at).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });

function bubble(m) {
  if (m.kind !== 'chat') {
    const retry = m.retry && el('button', { text: '다시 시도', onclick: () => post('retry', { messageId: m.id }) });
    const no = m.kind === 'issue' ? room.issues.findIndex(i => m.issueId ? i.id === m.issueId : i.title === m.text) + 1 : 0;
    const decided = m.kind === 'system' && /^결정 D-\d/.test(m.text) ? ' decided' : '';
    return el('div', { class: `center ${m.kind}${decided}` }, el('span', { text: no ? `안건 ${no}. ${m.text}` : m.text }), retry);
  }
  const target = m.replyTo && room.messages.find(x => x.id === m.replyTo);
  const box = el('div', { class: 'body' },
    target && el('span', { class: 'quote', text: `↪ ${roles()[target.from]?.name ?? '나'}에게 답장: ${target.text}` }),
    el('span', { text: m.text }),
    m.detail && expanded.has(m.id) && el('div', { class: 'detail' }, ...markdown(m.detail)),
    m.options && choices(m),
    m.detail && el('button', { class: 'more', text: expanded.has(m.id) ? '접기' : '전체보기', onclick: () => { expanded.has(m.id) ? expanded.delete(m.id) : expanded.add(m.id); render(); } }));
  if (m.from === 'user') return el('div', { class: 'message user' }, box, el('time', { text: time(m.at) }));
  const role = roles()[m.from];
  const node = el('article', { class: 'message' }, badge(m.from),
    el('div', {}, el('div', { class: 'who' }, el('b', { text: role.name }), el('small', { text: role.tools ? `${MODEL[role.ai]} 웹 검색` : MODEL[role.ai] }), el('time', { text: time(m.at) })), box));
  node.style.setProperty('--c', COLORS[m.from]);
  return node;
}

// 가장 최근 선택지이고 아직 결정 전일 때만 고를 수 있다
function choices(m) {
  const live = !room.proposal && m === room.messages.findLast(x => x.options)
    && room.issues.some(i => i.id === m.issueId && i.status === 'open');
  const key = i => `${m.id}:${i}`;
  const picks = () => m.options.map((o, i) => i).filter(i => picked.has(key(i)));
  const submit = live && el('button', { class: 'primary', text: '선택한 안으로 결정', disabled: !picks().length,
    onclick: () => post('decision', { action: 'choose', messageId: m.id, picks: picks() }) });
  return el('div', { class: 'choices' }, ...m.options.map((o, i) => el('label', {},
    live && el('input', { type: 'checkbox', checked: picked.has(key(i)),
      onchange: e => { e.target.checked ? picked.add(key(i)) : picked.delete(key(i)); submit.disabled = !picks().length; } }),
    el('b', { text: 'ABCDEF'[i] }),
    el('div', {}, el('strong', { text: o.title }), el('p', { text: o.detail })))), submit);
}

function badge(key) {
  const node = el('span', { class: 'badge', text: SHORT[key], ariaHidden: 'true' });
  node.style.setProperty('--c', COLORS[key]);
  return node;
}

// 채팅방이 없거나 아직 아무 말도 없을 때 보여주는 안내
function welcome() {
  const step = (title, text) => el('li', {}, el('b', { text: title }), el('span', { text }));
  const keys = Object.keys(roles());
  return el('div', { class: 'welcome' }, el('div', { class: 'sheet' },
    el('h3', { text: room ? (isDoc(room.type) ? `어떤 ${TYPES[room.type]}를 준비하나요?` : '무엇을 만들고 싶으세요?') : '회의를 열어 볼까요?' }),
    el('p', { text: room ? (isDoc(room.type) ? '주제를 말하고, 과제 안내문이나 양식이 있으면 끌어다 놓으세요.' : '한두 문장이면 충분합니다. 메모나 화면 캡처도 끌어다 놓을 수 있습니다.') : '안건을 하나씩 따져 보고, 결정은 직접 내립니다.' }),
    !room && el('button', { class: 'primary start', text: '새 회의 열기', onclick: () => $('#new-room').click() }),
    el('ol', { class: 'steps' },
      step('안건', '진행자가 한 번에 하나씩 꺼냅니다.'),
      step('토론', '부서들이 각자 관점에서 따져 봅니다.'),
      step('결정', '마지막 결정은 내가 합니다.'),
      step('검수', '완성한 결과물을 합격 기준과 대조합니다.')),
    el('div', { class: 'attendees' },
      el('div', { class: 'stack' }, ...keys.map(badge)),
      el('p', { text: keys.map(k => roles()[k].name).join(', ') }))));
}

function renderRecord() {
  $('#record').hidden = false;
  const sources = room.sources ?? [];
  $('#sources-toggle').hidden = false;
  $('#sources-toggle').textContent = sources.length ? `자료 ${sources.length}` : '자료';
  const none = text => [el('li', { class: 'none', text })];
  $('#source-list').replaceChildren(...(sources.length ? sources.map(sourceItem) : none('파일, 링크, 메모, 조사 결과가 여기에 쌓입니다. 체크한 자료는 모두가 참고합니다.')));
  $('#agenda-list').replaceChildren(...(room.issues.length ? room.issues.map(i => el('li', { class: i.status },
    el('span', { text: i.title }), el('em', { text: STATUS[i.status] }))) : none('아직 없습니다.')));
}

function sourceItem(s) {
  const shown = expanded.has(s.id);
  return el('li', { class: s.on ? 'source' : 'source off' },
    el('input', { type: 'checkbox', checked: s.on, ariaLabel: `${s.title} 참고하기`,
      onchange: e => post('source', { action: 'toggle', id: s.id, on: e.target.checked }) }),
    el('button', { class: 'name', text: s.title, ariaExpanded: String(shown), onclick: () => { shown ? expanded.delete(s.id) : expanded.add(s.id); render(); } }),
    el('button', { class: 'drop', text: '×', ariaLabel: `${s.title} 빼기`, onclick: () => post('source', { action: 'remove', id: s.id }) }),
    shown && el('div', { class: 'content' },
      s.url && el('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer', text: s.url }),
      el('p', { text: s.content })));
}

function renderTyping() {
  const names = [...typing].map(k => roles()[k]?.name).filter(Boolean);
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
  $('#cancel').hidden = room.phase !== 'writing';
  $('#view-prd').hidden = !room.hasPrd;
  $('#view-prd').textContent = room.phase === 'done' ? 'PRD 보기' : 'PRD 보기 (이전 버전)';
  $('#drive-save').hidden = !room.messages.length;
  renderVerifyEntry();
  if ($('#mentions').dataset.room !== room.id) renderMentions();
  renderCheck();
  const writing = room.phase === 'writing';
  for (const node of document.querySelectorAll('#composer button, #composer textarea, #composer input, #proposal button, #record input, #open-add, .drop')) node.disabled = writing;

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

function renderMentions() {
  $('#mentions').dataset.room = room.id;
  $('#mentions').replaceChildren(...departmentsFor(room.type).map(k => el('button', {
    type: 'button', text: '@' + roles()[k].name,
    onclick: () => { $('#input').value = `@${roles()[k].name} ${$('#input').value}`; $('#input').focus(); },
  })));
}

const verdict = r => r.mine ?? r.status;

// 검수는 머리의 버튼과 기록 판의 카드 두 곳에서 상태를 보여준다
function renderVerifyEntry() {
  const results = room.verify?.results ?? [];
  const failed = results.filter(r => verdict(r) === 'fail').length;
  $('#verify-side').disabled = !room.hasPrd;
  const count = s => results.filter(r => verdict(r) === s).length;
  $('#check-summary').textContent = !room.hasPrd ? `PRD를 만들면, 그걸로 만든 결과물이 기준대로인지 확인합니다.`
    : room.verifying ? '검수 중입니다.'
    : results.length ? `통과 ${count('pass')}, 실패 ${failed}, 직접 확인 ${count('manual')}`
    : '아직 검수하지 않았습니다.';
}

function renderCheck() {
  const doc = isDoc(room.type);
  const results = room.verify?.results ?? [];
  $('#check-help').textContent = doc
    ? '완성한 문서를 고르면 PRD의 합격 기준과 하나씩 대조합니다. Claude와 Gemini가 함께 확인합니다. HWP, Word, PPT는 PDF로 저장해서 올려 주세요.'
    : '구현한 코드 폴더의 경로를 넣으면 합격 기준과 하나씩 대조합니다. 코드는 읽기만 하고 실행하지 않습니다. Claude와 Gemini가 함께 확인하므로 코드 내용이 Anthropic과 Google에 전송됩니다.';
  $('#check-folder').hidden = doc;
  $('#check-doc').hidden = !doc;
  for (const node of document.querySelectorAll('#check-folder button, #doc-file')) node.disabled = !!room.verifying;
  const count = s => results.filter(r => verdict(r) === s).length;
  $('#check-state').textContent = room.verifying ? '검수 중입니다. 몇 분 걸릴 수 있습니다.'
    : results.length ? `${room.verify.target}: 통과 ${count('pass')}, 실패 ${count('fail')}, 직접 확인 ${count('manual')}` : '';
  const mark = (r, value, text) => el('button', { type: 'button', text, ariaPressed: String(r.mine === value),
    onclick: () => post('verify-mark', { id: r.id, mark: r.mine === value ? null : value }) });
  $('#results').replaceChildren(...results.map(r => el('li', { class: verdict(r) },
    el('div', { class: 'verdict' }, el('em', { text: VERDICT[verdict(r)] }), el('b', { text: r.id }),
      r.before && el('small', { text: `지난번 ${VERDICT[r.before]}` })),
    el('p', { text: r.text }),
    el('p', { class: 'why', text: r.evidence ? `${r.reason} (${r.evidence})` : r.reason }),
    r.status === 'manual' && el('div', { class: 'actions' }, mark(r, 'pass', '내가 확인: 통과'), mark(r, 'fail', '내가 확인: 실패')))));
  $('#copy-fix').hidden = !count('fail');
}

// 실패한 항목을 개발 도구(문서면 작성자)에게 그대로 건넬 수 있는 글로 만든다
function fixRequest() {
  const lines = room.verify.results.filter(r => verdict(r) === 'fail')
    .map(r => `- ${r.id} ${r.text}\n  문제: ${r.mine ? '직접 확인에서 실패' : r.reason}`);
  return `PRD의 아래 합격 기준이 충족되지 않았습니다. 이 항목만 고쳐 주세요.\n\n${lines.join('\n')}\n`;
}

// PRD와 펼친 설명의 최소 표시: 제목, 목록, 인용, 표만. 글은 textContent로 넣는다
function markdown(text) {
  const nodes = [];
  let quoted = null; // 이어지는 인용 줄은 상자 하나로 묶는다
  let table = null;
  for (const line of text.split(/\r?\n/)) {
    const plain = line.replace(/\*\*/g, '');
    const quote = plain.match(/^> ?(.*)/);
    if (quote) {
      if (!quoted) nodes.push(quoted = el('blockquote'));
      if (quote[1]) quoted.append(el('p', { text: quote[1] }));
      continue;
    }
    quoted = null;
    if (/^\s*\|.*\|\s*$/.test(plain)) {
      if (/^[\s|:-]+$/.test(plain)) continue; // 머리글 아래 구분 줄
      const tag = table ? 'td' : 'th';
      if (!table) nodes.push(table = el('table'));
      table.append(el('tr', {}, ...plain.trim().slice(1, -1).split('|').map(c => el(tag, { text: c.trim() }))));
      continue;
    }
    table = null;
    if (!plain.trim()) continue;
    const head = plain.match(/^(#{1,4}) +(.*)/);
    const item = plain.match(/^\s*- +(.*)/);
    nodes.push(head ? el(`h${Math.min(head[1].length + 1, 4)}`, { text: head[2] })
      : item ? el('p', { class: 'li', text: item[1] }) : el('p', { text: plain }));
  }
  return nodes;
}

async function send() {
  const input = $('#input');
  const text = input.value.trim();
  if (!text || !room) return;
  input.value = '';
  if (!await post('message', { text })) input.value = text;
}

// 창이 열려 있으면 창 안에, 아니면 알림으로
function added(name) {
  if ($('#add').open) $('#add-state').textContent = `${name} 넣었습니다.`;
  else toast(`${name} 넣었습니다`);
}

async function upload(files) {
  if (!room) return;
  for (const file of files) {
    const name = file.name || 'paste.png';
    if (await api(`rooms/${room.id}/files?name=${encodeURIComponent(name)}`, { method: 'POST', body: file })) added(name);
  }
}

$('#new-room').onclick = () => $('#types').showModal();
$('#close-drive').onclick = () => $('#drive').close();
$('#open-drive').onclick = async () => {
  $('#drive-list').replaceChildren();
  $('#drive-state').textContent = '불러오는 중';
  $('#drive').showModal();
  const rooms = await api('drive');
  $('#drive-state').textContent = !rooms ? '목록을 가져오지 못했습니다' : rooms.length ? '' : 'Drive에 올린 회의가 없습니다';
  $('#drive-list').replaceChildren(...(rooms ?? []).map(r => el('li', {}, el('button', {
    text: `${r.title} (${new Date(r.updated).toLocaleDateString('ko-KR')})`,
    onclick: async () => {
      $('#drive-state').textContent = '가져오는 중';
      const got = await api('drive', { method: 'POST', body: JSON.stringify({ folder: r.folder }) });
      if (!got) return void ($('#drive-state').textContent = '');
      $('#drive').close();
      await loadRooms();
      location.hash = got.id;
    },
  }))));
};
$('#close-types').onclick = () => $('#types').close();
$('#type-list').replaceChildren(...Object.entries(TYPES).map(([type, label]) => el('button', {
  type: 'button', text: label,
  onclick: async () => {
    $('#types').close();
    const created = await api('rooms', { method: 'POST', body: JSON.stringify({ type }) });
    if (created) location.hash = created.id;
  },
})));
$('#verify-side').onclick = () => {
  if (!$('#folder-path').value && !isDoc(room.type)) $('#folder-path').value = room.verify?.target ?? '';
  renderCheck();
  $('#check').showModal();
};
$('#close-check').onclick = () => $('#check').close();
$('#check-folder').onsubmit = e => { e.preventDefault(); post('verify', { path: $('#folder-path').value }); };
$('#doc-file').onchange = async e => {
  const [file] = e.target.files;
  e.target.value = '';
  if (file) await api(`rooms/${room.id}/verify-file?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
};
$('#copy-fix').onclick = () => navigator.clipboard.writeText(fixRequest()).then(() => toast('복사했습니다'));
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
document.ondrop = e => { e.preventDefault(); document.body.classList.remove('dragging'); if (!$('#check').open) upload([...e.dataTransfer.files]); };

for (const button of document.querySelectorAll('[data-decision]')) {
  button.onclick = () => post('decision', { action: button.dataset.decision, text: $('#proposal-text').value,
    issueId: $('#proposal').dataset.issue, replace: $('#replace-check').checked });
}
$('#notice').onclick = () => {
  $('#decisions').hidden = !$('#decisions').hidden;
  $('#notice').ariaExpanded = String(!$('#decisions').hidden);
};
$('#home').onclick = () => { location.hash = ''; };
$('#cancel').onclick = () => post('cancel');

// 프로젝트 폴더를 고르면 거기에 prd.md로 쓴다. 고르지 않으면 null
async function pickFolder(id) {
  try {
    const dir = await showDirectoryPicker({ id: id.replaceAll('-', ''), mode: 'readwrite' }); // 방마다 마지막 폴더에서 열린다
    const exists = await dir.getFileHandle('prd.md').then(() => true, () => false);
    return exists && !confirm(`${dir.name} 폴더에 prd.md가 이미 있습니다. 덮어쓸까요?`) ? null : dir;
  } catch (e) {
    if (e.name !== 'AbortError') toast(`폴더를 열지 못했습니다: ${e.message}`); // AbortError는 창을 그냥 닫은 것
    return null;
  }
}

async function savePrd(dir, text) {
  try {
    const out = await (await dir.getFileHandle('prd.md', { create: true })).createWritable();
    await out.write(text);
    await out.close();
    toast(`${dir.name} 폴더에 prd.md로 저장했습니다`);
  } catch (e) {
    toast(`저장하지 못했습니다: ${e.message}. PRD 보기에서 다시 저장해 주세요.`);
  }
}

// 먼저 저장할 폴더를 고르고, 작성이 끝나면 저장한다. 다른 방을 보고 있어도 기다린다
$('#finish').onclick = async () => {
  const id = room.id, before = room.prdAt;
  const dir = await pickFolder(id);
  if (!dir || !await postTo(id, 'finish')) return;
  for (;;) {
    await new Promise(r => setTimeout(r, 2000));
    const now = await api(`rooms/${id}`);
    if (!now) return;
    if (now.phase === 'writing') continue;
    if (now.prdAt === before) return; // 취소했거나 실패했다
    const text = await api(`rooms/${id}/prd`);
    if (text !== null) await savePrd(dir, text);
    return;
  }
};
$('#drive-save').onclick = async () => {
  $('#drive-save').disabled = true;
  if (await post('backup')) toast('Drive에 올렸습니다.');
  $('#drive-save').disabled = false;
};
$('#view-prd').onclick = async () => {
  const text = await api(`rooms/${room.id}/prd`);
  if (text === null) return;
  prdText = text;
  $('#prd-text').replaceChildren(...markdown(text));
  $('#prd').showModal();
};
$('#copy').onclick = () => navigator.clipboard.writeText(prdText).then(() => toast('복사했습니다'));
$('#close-prd').onclick = () => $('#prd').close();

for (const button of document.querySelectorAll('[data-add]')) {
  button.onclick = () => {
    $('#add-state').textContent = '';
    $('#add').showModal();
  };
}
$('#close-add').onclick = () => $('#add').close();
$('#add').onpaste = $('#input').onpaste; // 창이 열려 있어도 캡처 붙여넣기가 된다

async function addSource(input, text, name) {
  input.value = '';
  if (await post('source', { action: 'add', text })) return added(name);
  input.value = text;
}
$('#link-form').onsubmit = async e => {
  e.preventDefault();
  const input = $('#link-text');
  const links = input.value.trim().split(/\s+/).filter(Boolean);
  if (!room || !links.length) return;
  if (!links.every(l => /^https?:\/\//.test(l))) return toast('http로 시작하는 주소를 넣어 주세요');
  for (const link of links) await addSource(input, link, '링크');
};
$('#source-form').onsubmit = async e => {
  e.preventDefault();
  const text = $('#source-text').value.trim();
  if (text && room) await addSource($('#source-text'), text, '메모');
};
$('#sources-toggle').onclick = () => {
  $('#sources-toggle').ariaExpanded = String($('#record').classList.toggle('open'));
};
$('#close-edit').onclick = () => $('#edit').close();
$('#edit-form').onsubmit = async e => {
  e.preventDefault();
  if (!await postTo(target.id, 'rename', { title: $('#edit-name').value, note: $('#edit-note').value })) return;
  $('#edit').close();
  loadRooms();
};
$('#close-remove').onclick = () => $('#remove').close();
$('#do-remove').onclick = async () => {
  $('#remove').close();
  const current = target.id === room?.id;
  if (current) source?.close(); // 지워지는 방에 다시 연결하지 않게 먼저 끊는다
  if (!await postTo(target.id, 'delete')) return void (current && openRoom(target.id));
  if (current) location.hash = '';
  else loadRooms();
};

// 창을 닫기 전에 한 번 확인한다. 문구는 브라우저가 정한다
window.onbeforeunload = e => e.preventDefault();
window.onhashchange = () => openRoom(location.hash.slice(1));
openRoom(location.hash.slice(1));
