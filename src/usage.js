// 각 AI의 남은 사용량. Claude는 설치된 claude-dashboard의 조회 도구, Gemini는 agy usage를 부른다 (AI 사용량은 쓰지 않는다)
import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

export function parseUsage({ claude, agy } = {}) {
  const item = (label, left, reset) => typeof left === 'number'
    ? { label, left: Math.max(0, Math.round(left)), reset: reset ?? null }
    : { label, left: null, reset: null };
  const claudeItem = (label, used, reset) => item(label, claude && !claude.error && typeof used === 'number' ? 100 - used : null, reset);
  const buckets = agy?.command?.data?.groups?.find(g => g.name === 'Gemini Models')?.buckets ?? [];
  const geminiItem = (label, window) => {
    const b = buckets.find(x => x.window === window);
    return item(label, typeof b?.remaining_fraction === 'number' ? b.remaining_fraction * 100 : null, b?.reset_time);
  };
  return [
    claudeItem('Claude 5시간', claude?.fiveHourPercent, claude?.fiveHourReset),
    claudeItem('Claude 주간', claude?.sevenDayPercent, claude?.sevenDayReset),
    geminiItem('Gemini 5시간', '5h'),
    geminiItem('Gemini 주간', 'weekly'),
  ];
}

export function cached(read, ms, now = Date.now) {
  let at, value;
  return (force = false) => {
    if (force || at === undefined || now() - at >= ms) { at = now(); value = read(); }
    return value;
  };
}

async function json(file, args) {
  try {
    const { stdout } = await promisify(execFile)(file, args, { timeout: 40_000, windowsHide: true });
    return JSON.parse(stdout);
  } catch (e) {
    console.error('사용량을 읽지 못했습니다:', e.message);
    return null;
  }
}

// ponytail: Claude는 비공식 조회라 도구가 바뀌면 "값을 못 가져옴"이 된다. 그때 이 파일만 고친다
async function claudeTool() {
  const root = path.join(os.homedir(), '.claude', 'plugins', 'cache', 'claude-dashboard', 'claude-dashboard');
  const latest = (await readdir(root).catch(() => [])).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
  if (!latest) return null;
  return (await json(process.execPath, [path.join(root, latest, 'dist', 'check-usage.js'), '--json']))?.claude;
}

export async function readUsage() {
  const [claude, agy] = await Promise.all([claudeTool(), json('agy', ['usage', '--json'])]);
  return parseUsage({ claude, agy });
}
