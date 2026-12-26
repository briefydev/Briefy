// Loaded into Gemini ahead of its own code: writes down when each hook was started, what it printed and how it ended.
const children = require('node:child_process'), { appendFileSync } = require('node:fs'), { syncBuiltinESMExports } = require('node:module');
const { spawn } = children, log = process.env.SPAWNED_LOG;
const note = (row) => appendFileSync(log, `${JSON.stringify({ at: Date.now(), ...row })}\n`);
children.spawn = (file, args, options) => {
  const command = Array.isArray(args) ? String(args.at(-1)) : '', event = /\/(\w+)\.XXXXXX/u.exec(command)?.[1];
  if (event !== 'PreToolUse') { if (command.includes('touch ran')) note({ is: 'command' }); return spawn(file, args, options); }
  let child;
  try { child = spawn(file, args, options); } catch (error) { note({ is: 'threw', why: String(error) }); throw error; }
  let [out, err] = ['', ''];
  note({ is: 'started', file, first: args[0] });
  child.stdout?.on('data', (d) => { out += d; });
  child.stderr?.on('data', (d) => { err += d; });
  child.stdout?.on('error', (e) => note({ is: 'stdout', why: String(e) }));
  child.stdin?.on('error', (e) => note({ is: 'stdin', why: String(e) }));
  child.on('error', (e) => note({ is: 'error', why: String(e) }));
  child.on('exit', (code, signal) => note({ is: 'exit', code, signal, out: out.length }));
  child.on('close', (code, signal) => note({ is: 'close', code, signal, out: out.length, head: out.slice(0, 40), err: err.slice(0, 200) }));
  return child;
};
syncBuiltinESMExports();
