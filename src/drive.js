// PRD를 만들 때 회의 기록과 PRD를 Google Drive에 올린다.
// 사용자 계정의 Apps Script(apps-script/Code.gs)에 보내면 스크립트가 저장한다. 설정은 data/google.json
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { optionLines } from './meeting.js';
import { randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { rolesFor } from './roles.js';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'apps-script', 'Code.gs');
const WEB_APP = /^https:\/\/script\.google\.com\/(a\/[^/]+\/)?macros\/s\/[\w-]+\/exec$/;
const config = dir => path.join(dir, 'google.json');
const readConfig = dir => readFile(config(dir), 'utf8').then(JSON.parse).catch(e => {
  if (e.code === 'ENOENT') return {};
  throw e;
});

export function recordMarkdown(room) {
  const roles = rolesFor(room.type);
  const name = from => from === 'user' ? '나' : from === 'system' ? '안내' : roles[from]?.name ?? from;
  return [
    `# ${room.title} 회의 기록`,
    '## 결정',
    room.decisions.map(d => `- ${d.id} ${d.text}`).join('\n') || '없음',
    '## 대화',
    ...room.messages.map(m => [`### ${name(m.from)}`, m.text, m.detail, optionLines(m)].filter(Boolean).join('\n\n')),
  ].join('\n\n') + '\n';
}

export function createDrive(dir, { fetch = globalThis.fetch } = {}) {
  // 연결하지 않았으면 null
  async function send(request) {
    const { url, secret } = await readConfig(dir);
    if (!url) return null;
    const res = await fetch(url, { method: 'POST', body: JSON.stringify({ secret, ...request }), signal: AbortSignal.timeout(60_000) });
    // 배포 설정이 틀리면 JSON 대신 Google 로그인 화면이 온다
    const data = await res.json().catch(() => ({}));
    if (!data.ids && !data.rooms) throw new Error(data.error ?? `스크립트가 응답하지 않습니다 (${res.status}). 배포의 액세스 권한을 '모든 사용자'로 해 주세요`);
    return data;
  }
  const need = async request => {
    const data = await send(request);
    if (!data) throw new Error('Google Drive를 연결하지 않았습니다. README의 연결 방법을 봐 주세요');
    return data;
  };

  return {
    list: async () => (await need({ action: 'list' })).rooms,

    async load(folder) {
      const { data, prd, ids } = await need({ action: 'load', folder });
      return { room: { ...JSON.parse(data), drive: ids }, prd };
    },

    // 연결하지 않았으면 false. room.drive에 만든 파일 id를 남기므로 부른 쪽이 저장해야 한다.
    async upload(room, prd) {
      const title = room.title.replace(/[\\/]/g, ' ');
      const files = [['record', '회의 기록.md', recordMarkdown(room)], ['prd', 'PRD.md', prd], ['data', '회의 데이터.json', JSON.stringify(room)]]
        .filter(([, , text]) => text) // PRD를 만들기 전에는 PRD 파일이 없다
        .map(([key, name, text]) => ({ key, id: room.drive?.[key], name, text }));
      const data = await send({ title, folder: room.drive?.folder, files });
      if (!data) return false;
      room.drive = data.ids;
      return true;
    },
  };
}

// url 없이 부르면 비밀값을 채운 스크립트를 만들고, 배포 주소를 주면 저장한다
export async function setup(dir, url) {
  if (url && !WEB_APP.test(url)) throw new Error('https://script.google.com/macros/s/.../exec 모양의 배포 주소를 넣어 주세요');
  await mkdir(dir, { recursive: true });
  const saved = await readConfig(dir);
  saved.secret ??= randomBytes(32).toString('base64url');
  if (url) saved.url = url;
  await writeFile(config(dir), JSON.stringify(saved));
  const script = path.join(dir, 'drive-script.gs');
  await writeFile(script, (await readFile(SCRIPT, 'utf8')).replace('__SECRET__', saved.secret));
  return script;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const url = process.argv[2];
  setup(path.join(path.dirname(SCRIPT), '..', 'data'), url).then(
    script => console.log(url ? '배포 주소를 저장했습니다.' : `이 파일 내용을 Apps Script에 붙여넣으세요:\n${script}`),
    e => { console.error(e.message); process.exitCode = 1; });
}
