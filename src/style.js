// AI가 쓴 티가 나지 않게 하는 글쓰기 규칙. 지침으로 주고, 기호는 코드에서 한 번 더 거른다.
import { readFile, stat } from 'node:fs/promises';

export const STYLE = [
  '[글쓰기 규칙: AI가 자주 쓰는 문체를 피한다]',
  '- 글자 중앙에 오는 점 기호(가운뎃점, 글머리 점)는 절대 쓰지 않는다. 나열은 쉼표, 하이픈, 번호, 줄 바꿈으로 한다.',
  '- 긴 줄표, 이모지, 장식 기호, 굵게 남발을 쓰지 않는다.',
  '- 다음 상투 표현을 쓰지 않는다: "결론적으로", "종합하면", "요약하자면", "다양한", "혁신적인", "효과적으로", "~라고 할 수 있다", "~의 중요성이 커지고 있다", "단순한 ~가 아니라", "~에 대해 알아보자".',
  '- "~를 통해", "~에 있어", "~되어진다" 같은 번역투를 쓰지 않는다.',
  '- 인사, 칭찬, 서론용 예고 문장, 끝에 덧붙이는 요약이나 제안을 쓰지 않는다.',
  '- 억지로 셋씩 맞추지 않는다. 모든 항목을 "핵심어: 설명" 틀로 반복하지 않는다. 제목에 콜론 부연을 달지 않는다.',
  '- 목록보다 문장을 먼저 쓰고, 목록은 6개를 넘기지 않는다.',
  '- 막연한 수식어 대신 확인할 수 있는 사실, 수치, 예를 쓴다. 문장 길이를 똑같이 맞추지 않는다.',
  '- 문서 본문은 "~다"로 끝내고, 한 문서 안에서 말투와 용어를 바꾸지 않는다.',
].join('\n');

// 문서를 검수할 때 함께 확인하는 기준
export const STYLE_CRITERIA = [
  'F-00-1 글자 중앙에 오는 점 기호(가운뎃점, 글머리 점)가 제목, 본문, 목차, 표에 하나도 없다',
  'F-00-2 긴 줄표, 이모지, "결론적으로"나 "다양한" 같은 상투 표현, 끝에 덧붙인 요약 인사가 없다',
];

const DOT = '[\\u00B7\\u2022\\u2023\\u2043\\u2219\\u22C5\\u2027\\u30FB\\uFF65\\u318D\\u25CF\\u25AA\\u25E6]';

export function plain(text) {
  return String(text)
    .replace(new RegExp(`^([ \\t]*)${DOT}[ \\t]*`, 'gm'), '$1- ')
    .replace(new RegExp(`[ \\t]*${DOT}[ \\t]*`, 'g'), ', ')
    .replace(/[ \t]*\u2014[ \t]*|[ \t]+\u2013[ \t]+/g, ', ')
    .replace(/[ \t]*\p{Extended_Pictographic}\uFE0F?/gu, '');
}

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
