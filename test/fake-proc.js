// 테스트용 가짜 자식 프로세스
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

export function fakeSpawn(behave) {
  const calls = [];
  const spawnFn = (cmd, args, opts) => {
    const p = new EventEmitter();
    Object.assign(p, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), killed: false });
    const call = { cmd, args, opts, input: '', proc: p };
    calls.push(call);
    let ended = false;
    p.exit = code => { if (!ended) { ended = true; p.emit('close', code); } };
    p.kill = () => { p.killed = true; setImmediate(() => p.exit(null)); };
    p.stdin.setEncoding('utf8');
    p.stdin.on('data', d => { call.input += d; behave.onData?.(call, d); });
    p.stdin.on('end', () => behave.onEnd?.(call));
    return p;
  };
  return { spawnFn, calls };
}
