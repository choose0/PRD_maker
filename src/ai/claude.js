// claude CLI를 한 번 부를 때마다 새로 실행한다 (대화 전체를 표준 입력으로 보냄)
import { spawn } from 'node:child_process';

export class AiError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

export function classify(text) {
  if (/usage limit|rate limit|hit your limit|quota|429|overloaded/i.test(text)) return 'limit';
  if (/log ?in|authenticat|unauthorized|401|api key/i.test(text)) return 'auth';
  return 'failed';
}

export function createClaude({ system, cwd, model, tools: own, timeoutMs: limit = 120_000, spawnFn = spawn }) {
  const running = new Set();

  function ask({ lines, task, images = [], schema, sources, timeoutMs = limit, tools = own ?? (images.length ? 'Read' : ''), cwd: at = cwd }) {
    const args = [
      '-p', '--output-format', 'json', '--system-prompt', system, '--model', model,
      '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence',
      '--tools', tools,
    ];
    // 웹 도구는 -p 모드에서 따로 허용해야 한다. 읽기 도구는 작업 폴더 안에서만 허용된다
    if (tools.includes('Web')) args.push('--allowedTools', tools);
    if (schema) args.push('--json-schema', JSON.stringify(schema));
    const attach = images.length ? `\n첨부 이미지를 Read 도구로 읽고 참고해: ${images.join(', ')}` : '';
    const prompt = `${sources ? sources + '\n\n' : ''}${lines.join('\n')}\n\n[할 일]\n${task}${attach}`;

    return new Promise((resolve, reject) => {
      const p = spawnFn('claude', args, { cwd: at, windowsHide: true });
      running.add(p);
      let out = '', err = '', timedOut = false;
      const timer = setTimeout(() => { timedOut = true; p.kill(); }, timeoutMs);
      const fail = (kind, message) => { clearTimeout(timer); running.delete(p); reject(new AiError(kind, message)); };
      p.stdout.setEncoding('utf8').on('data', d => { out += d; });
      p.stderr.setEncoding('utf8').on('data', d => { err += d; });
      p.stdin.on('error', () => {});
      p.on('error', e => fail('failed', `claude 실행 실패: ${e.message}`));
      p.on('close', code => {
        if (timedOut) return fail('timeout', 'Claude 응답 시간이 초과됐습니다');
        let j;
        try { j = JSON.parse(out); } catch {
          const text = (err || out).trim().slice(-500) || `종료 코드 ${code}`;
          return fail(classify(text), `Claude 호출 실패: ${text}`);
        }
        if (j.is_error) return fail(classify(String(j.result)), `Claude 호출 실패: ${j.result ?? j.subtype}`);
        let value = j.result;
        if (schema) {
          try { value = j.structured_output ?? JSON.parse(j.result); } catch { return fail('failed', 'Claude가 정해진 형식으로 답하지 않았습니다'); }
        }
        clearTimeout(timer);
        running.delete(p);
        resolve(value);
      });
      p.stdin.end(prompt);
    });
  }

  return { ask, close: () => running.forEach(p => p.kill()) };
}
