// A stand-in coding agent for test/remote.mjs: prints a banner, echoes each line, exits on "quit".
import readline from 'node:readline';

process.stdout.write('fake agent ready\r\n> ');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (line.trim() === 'quit') { process.stdout.write('bye\r\n'); process.exit(3); }
  process.stdout.write(`you said: ${line}\r\n> `);
});
