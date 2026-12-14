import { appendFileSync } from 'node:fs';

// A stand-in child for the dev stand tests: it plays the coordinator, a worker or the Studio, by what the stand puts in
// its environment and arguments. Behaviour per role: STANDIN_COORDINATOR, STANDIN_WORKER, STANDIN_WEB = ok | near | die | dieearly;
// STANDIN_DIE_WORKER=w2 makes only that worker die (the others are ok); STANDIN_DIE_AFTER_MS is the delay of `die` (default 100).
// ok = prints the exact ready line; near = prints only lines that nearly match it; die = ready line, then exits 3; dieearly = exits 2 at once.
const env = process.env;
if (env.STANDIN_PIDFILE) appendFileSync(env.STANDIN_PIDFILE, `${process.pid}\n`);
const role = env.WORKER_ID ? 'worker' : env.COORDINATOR_PORT ? 'coordinator' : 'web';
let mode = (role === 'coordinator' ? env.STANDIN_COORDINATOR : role === 'worker' ? env.STANDIN_WORKER : env.STANDIN_WEB) ?? 'ok';
if (role === 'worker' && env.STANDIN_DIE_WORKER) mode = env.WORKER_ID === env.STANDIN_DIE_WORKER ? 'die' : 'ok';
const port = role === 'web' ? process.argv[process.argv.indexOf('--port') + 1] : env.COORDINATOR_PORT;
const say = (...lines: string[]) => lines.forEach((l) => console.log(l));
const exact = {
  coordinator: [`coordinator listening on 127.0.0.1:${port}`],
  worker: [`[worker ${env.WORKER_ID}] connected, hello sent`],
  web: [`  ➜  Local:   http://127.0.0.1:${port}/`],
}[role];
const near = {
  coordinator: [`coordinator listening on 0.0.0.0:${port}`, `coordinator listening on 127.0.0.1:${port}0`, `not coordinator listening on 127.0.0.1:${port}`],
  worker: [`[worker ${env.WORKER_ID}] connected`, `[worker ${env.WORKER_ID}] connected, hello sent later`, `x [worker ${env.WORKER_ID}] connected, hello sent`],
  web: [`Local: http://127.0.0.1:${port}0/`, `  ➜  Local:   http://127.0.0.1:1/`],
}[role];

if (mode === 'dieearly') process.exit(2);
say(...(mode === 'near' ? near : exact));
if (mode === 'die') setTimeout(() => process.exit(3), Number(env.STANDIN_DIE_AFTER_MS ?? 100));
// leaves when its parent is gone, SIGKILL of the parent included (the parent pid changes when it dies)
const parent = process.ppid;
setInterval(() => process.ppid !== parent && process.exit(4), 500);
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => process.exit(0));
