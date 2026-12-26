// agy는 시작이 느려서(약 30초) 부서마다 하나씩 켜두고 대화를 이어간다
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { AiError, classify } from './claude.js';

// agy는 전역 설정에 따라 PC의 아무 파일이나 읽는다. 이 실행에서만 모든 도구 접근을 막는다.
const SETTINGS = JSON.stringify({
  allowNonWorkspaceAccess: false,
  permissions: { deny: ['read_file(*)', 'write_file(*)', 'command(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)'] },
});

// Gemini는 형식을 강제할 수 없어 글 속의 JSON을 꺼낸다
export const readJson = answer => typeof answer === 'string' ? JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1)) : answer;

export function createGemini({ system, cwd, model, spawnFn = spawn }) {
  let session = null; // { proc, sent, pending }
  let chain = Promise.resolve();

  function start() {
    const proc = spawnFn('agy', ['--sandbox', '--settings', SETTINGS, '--model', model,
      '--input-format', 'stream-json', '--output-format', 'stream-json', '-p', ''], { cwd, windowsHide: true });
    const s = { proc, sent: 0, sources: '', pending: null };
    const decoder = new StringDecoder('utf8');
    let buf = '', err = '';
    const die = message => {
      if (session === s) session = null;
      s.pending?.reject(new AiError(classify(message), `Gemini 호출 실패: ${message}`));
    };
    proc.stdout.on('data', chunk => {
      buf += decoder.write(chunk);
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let j;
        try { j = JSON.parse(line); } catch { continue; }
        if (j.event !== 'result' || !s.pending) continue;
        if (j.result.status === 'SUCCESS') s.pending.resolve(j.result.response.trim());
        else { die(j.result.error || j.result.status); proc.kill(); }
      }
    });
    proc.stderr.on('data', d => { err = (err + d).slice(-500); });
    proc.stdin.on('error', () => {});
    proc.on('error', e => die(e.message));
    proc.on('close', code => die(err.trim() || `종료 코드 ${code}`));
    return s;
  }

  // 이미지는 받지 않는다: 첨부 설명이 대화(lines)에 이미 들어 있다
  function send({ lines, task, sources = '', timeoutMs = 120_000 }) {
    const s = session ??= start();
    const fresh = s.sent === 0;
    // 참고 자료는 이어지는 대화에 남아 있으므로 바뀌었을 때만 다시 보낸다
    const update = sources === s.sources ? ''
      : `[참고 자료 갱신: 앞서 받은 것 대신 아래만 쓴다]\n${sources || '지금은 없음. 앞서 받은 참고 자료는 쓰지 마.'}\n\n`;
    const content = `${fresh ? system + '\n\n' : ''}${update}${lines.slice(s.sent).join('\n')}\n\n[할 일]\n${task}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (session === s) session = null;
        s.pending = null;
        s.proc.kill();
        reject(new AiError('timeout', 'Gemini 응답 시간이 초과됐습니다'));
      }, timeoutMs);
      const done = () => { clearTimeout(timer); s.pending = null; };
      s.pending = {
        resolve: v => { done(); s.sent = lines.length; s.sources = sources; resolve(v); }, // 성공했을 때만 보낸 것으로 친다
        reject: e => { done(); reject(e); },
      };
      s.proc.stdin.write(JSON.stringify({ event: 'user', message: { role: 'user', content } }) + '\n');
    });
  }

  // 형식을 요구한 질문은 형식을 글로 알려 주고 JSON을 꺼낸다
  async function answer(request) {
    const { schema, task } = request;
    if (!schema) return send(request);
    const text = await send({ ...request, task: `${task}\n\n다른 말 없이 아래 JSON Schema에 맞는 JSON 하나만 답해: ${JSON.stringify(schema)}` });
    try { return readJson(text); } catch { throw new AiError('failed', 'Gemini가 정해진 형식으로 답하지 않았습니다'); }
  }

  return {
    ask(request) {
      const next = chain.then(() => answer(request));
      chain = next.catch(() => {});
      return next;
    },
    warm() { session ??= start(); },
    close() { session?.proc.kill(); session = null; },
  };
}
