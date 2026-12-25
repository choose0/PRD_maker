// 채팅방 하나 = 폴더 하나 (room.json, files/, PRD.md)
import { mkdir, readFile, writeFile, readdir, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const KINDS = { '.txt': 'text', '.md': 'text', '.png': 'image', '.jpg': 'image', '.webp': 'image' };
export const MAX_FILE = 10 * 1024 * 1024;

export function createStore(rootDir) {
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
      await rename(file + '.tmp', file); // 쓰다 꺼져도 원본은 남는다
    });
  }

  async function load(id) {
    return JSON.parse(await readFile(path.join(dir(id), 'room.json'), 'utf8'));
  }

  return {
    dir, save, load,

    async create(title) {
      const room = {
        id: randomUUID(), title, createdAt: new Date().toISOString(), phase: 'intake',
        projectType: null, messages: [], issues: [], decisions: [], proposal: null, files: [],
      };
      await mkdir(path.join(dir(room.id), 'files'), { recursive: true });
      await save(room);
      return room;
    },

    async list() {
      await mkdir(root, { recursive: true });
      const rooms = await Promise.all((await readdir(root)).map(id => load(id).catch(() => null)));
      return rooms.filter(Boolean)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(r => ({ id: r.id, title: r.title, phase: r.phase, last: r.messages.at(-1)?.text ?? '' }));
    },

    async addFile(id, name, buffer) {
      // 윈도우와 유닉스 구분자를 모두 잘라 파일 이름만 남긴다
      const base = String(name).split(/[\\/]/).pop().replace(/[<>:"|?*\x00-\x1f]/g, '_').slice(-80);
      const kind = KINDS[path.extname(base).toLowerCase()];
      if (!kind) throw new Error('지원하지 않는 파일 형식입니다 (txt, md, png, jpg, webp)');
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

    async savePrd(id, markdown) {
      const file = path.join(dir(id), 'PRD.md');
      await writeFile(file, markdown);
      return file;
    },
  };
}
