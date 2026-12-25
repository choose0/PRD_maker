// 채팅방 하나 = 폴더 하나 (room.json, files/, PRD.md)
import { mkdir, readFile, writeFile, readdir, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const KINDS = { '.txt': 'text', '.md': 'text', '.png': 'image', '.jpg': 'image', '.webp': 'image', '.pdf': 'pdf' };
export const MAX_FILE = 10 * 1024 * 1024;

// Windows는 누가 읽고 있는 파일 위로 옮기면 EPERM을 낸다. 잠깐 뒤 다시 시도한다.
async function replace(from, to) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (e) {
      if (attempt >= 50 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
      await new Promise(r => setTimeout(r, Math.min(attempt * 2, 50)));
    }
  }
}

// Node에는 Windows 휴지통 기능이 없어 PowerShell로 보낸다. 경로는 환경 변수로 넘긴다.
const recycle = target => promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
  "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:PRD_TRASH, 'OnlyErrorDialogs', 'SendToRecycleBin')",
], { env: { ...process.env, PRD_TRASH: target }, windowsHide: true });

export function createStore(rootDir, { trash = recycle } = {}) {
  const root = path.resolve(rootDir);
  const queues = new Map(); // 채팅방별로 쓰기를 줄 세운다

  function dir(id) {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('잘못된 채팅방 id');
    return path.join(root, id);
  }

  function queue(id, job) {
    const next = (queues.get(id) ?? Promise.resolve()).then(job, job);
    queues.set(id, next.catch(() => {}));
    return next;
  }

  async function save(room) {
    const file = path.join(dir(room.id), 'room.json');
    const data = JSON.stringify(room, null, 2); // 호출 시점의 내용을 저장
    return queue(room.id, async () => {
      await writeFile(file + '.tmp', data);
      await replace(file + '.tmp', file); // 쓰다 꺼져도 원본은 남는다
    });
  }

  async function load(id) {
    const file = path.join(dir(id), 'room.json');
    return queue(id, async () => JSON.parse(await readFile(file, 'utf8'))); // 저장과 겹치지 않게
  }

  return {
    dir, save, load,

    async create(title, type = 'app') {
      const room = {
        id: randomUUID(), type, title, createdAt: new Date().toISOString(), phase: 'intake',
        projectType: null, messages: [], issues: [], decisions: [], proposal: null, files: [],
      };
      await mkdir(path.join(dir(room.id), 'files'), { recursive: true });
      await save(room);
      return room;
    },

    // Drive에서 가져온 회의를 되살린다
    async restore(room, prd) {
      await mkdir(path.join(dir(room.id), 'files'), { recursive: true });
      if (prd) await writeFile(path.join(dir(room.id), 'PRD.md'), prd);
      await save(room);
    },

    async list() {
      await mkdir(root, { recursive: true });
      const rooms = await Promise.all((await readdir(root)).map(id => load(id).catch(() => null)));
      const valid = r => typeof r?.id === 'string' && typeof r.title === 'string'
        && typeof r.createdAt === 'string' && Array.isArray(r.messages);
      return rooms.filter(valid)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(r => ({ id: r.id, type: r.type ?? 'app', title: r.title, note: r.note ?? '', phase: r.phase, last: r.messages.at(-1)?.text ?? '' }));
    },

    async addFile(id, name, buffer) {
      // 윈도우와 유닉스 구분자를 모두 잘라 파일 이름만 남긴다
      const base = String(name).split(/[\\/]/).pop().replace(/[<>:"|?*\x00-\x1f]/g, '_').slice(-80);
      const kind = KINDS[path.extname(base).toLowerCase()];
      if (!kind) throw new Error('지원하지 않는 파일 형식입니다 (txt, md, pdf, png, jpg, webp). HWP, Word, PPT는 PDF로 저장해서 올려 주세요');
      if (buffer.length > MAX_FILE) throw new Error('파일은 10MB까지 올릴 수 있습니다');
      const files = path.join(dir(id), 'files');
      await mkdir(files, { recursive: true });
      return queue(id, async () => {
        const stored = `${(await readdir(files)).length + 1}-${base}`;
        const file = path.join(files, stored);
        await writeFile(file, buffer, { flag: 'wx' });
        return { name: stored, path: file, kind };
      });
    },

    // Windows 휴지통으로 보내 실수해도 되살릴 수 있게 한다
    async remove(id) {
      const from = dir(id);
      return queue(id, async () => {
        // 폴더를 잡은 프로세스가 끝날 때까지 기다린다. 잡혀 있으면 이름 바꾸기가 실패한다.
        await replace(from, from + '.del');
        await replace(from + '.del', from);
        await trash(from);
      });
    },

    async savePrd(id, markdown) {
      const file = path.join(dir(id), 'PRD.md');
      await writeFile(file, markdown);
      return file;
    },
  };
}
