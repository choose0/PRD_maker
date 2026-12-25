// 각 AI의 남은 사용량. 설치된 claude-dashboard의 조회 도구를 그대로 부른다 (AI 사용량은 쓰지 않는다)
import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

export function parseUsage({ claude, antigravity } = {}) {
  const item = (label, ok, used, reset) => ok && typeof used === 'number'
    ? { label, left: Math.max(0, Math.round(100 - used)), reset: reset ?? null }
    : { label, left: null, reset: null };
  const gemini = antigravity?.groups?.find(g => g.label === 'Gemini');
  return [
    item('Claude 5시간', claude && !claude.error, claude?.fiveHourPercent, claude?.fiveHourReset),
    item('Claude 주간', claude && !claude.error, claude?.sevenDayPercent, claude?.sevenDayReset),
    item('Gemini', gemini && !antigravity.error, gemini?.usedPercent, gemini?.resetAt),
  ];
}

export function cached(read, ms, now = Date.now) {
  let at, value;
  return (force = false) => {
    if (force || at === undefined || now() - at >= ms) { at = now(); value = read(); }
    return value;
  };
}

// ponytail: 비공식 조회라 도구가 바뀌면 "확인 불가"가 된다. 그때 이 파일만 고친다
export async function readUsage() {
  try {
    const root = path.join(os.homedir(), '.claude', 'plugins', 'cache', 'claude-dashboard', 'claude-dashboard');
    const latest = (await readdir(root)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
    const { stdout } = await promisify(execFile)(process.execPath,
      [path.join(root, latest, 'dist', 'check-usage.js'), '--json'], { timeout: 20_000, windowsHide: true });
    return parseUsage(JSON.parse(stdout));
  } catch (e) {
    console.error('사용량을 읽지 못했습니다:', e.message);
    return parseUsage();
  }
}
