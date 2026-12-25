// 문서 종류별 내 작성 규칙 파일 읽기. 서버 전용이라 화면이 불러오는 style.js와 나눈다
import { readFile, stat } from 'node:fs/promises';

const rulesPath = async (config, type) => JSON.parse((await readFile(config, 'utf8')).replace(/^\uFEFF/, ''))[type];

// 문서를 쓸 때 직접 읽어야 하는 파일: 규칙 파일과, 옆에 있으면 '<이름> 레퍼런스.hwpx'
export async function referenceFiles(config, type) {
  try {
    const file = await rulesPath(config, type);
    if (!file) return [];
    const found = await Promise.all([file, file.replace(/\.md$/i, ' 레퍼런스.hwpx')]
      .map(f => stat(f).then(s => s.isFile() && f, () => false)));
    return [...new Set(found.filter(Boolean))];
  } catch {
    return [];
  }
}

// 문서 종류별 내 작성 규칙. config는 { "report": "규칙 파일 경로", ... }이고 git에 올리지 않는다
export async function loadRules(config, type) {
  try {
    const file = await rulesPath(config, type);
    if (!file) return '';
    const text = await readFile(file, 'utf8');
    return (text.match(/^```text\r?\n([\s\S]*?)^```/m)?.[1] ?? text).trim().slice(0, 30_000);
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('작성 규칙을 읽지 못했습니다:', e.message);
    return '';
  }
}
