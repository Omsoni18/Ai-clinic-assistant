/**
 * Prints the ADMIN_PASSCODE_HASH value for a platform-admin passcode. The passcode is read from
 * the terminal without being shown, and never written anywhere.
 *   pnpm --filter @clinic/api admin-passcode-hash
 */
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { hashPasscode } from '../auth/admin-passcode';

const muted = new Writable({ write: (_c, _e, cb) => cb() });

async function ask(prompt: string): Promise<string> {
  process.stdout.write(prompt);
  const rl = createInterface({ input: process.stdin, output: muted, terminal: true });
  const answer = await new Promise<string>((resolve) => rl.question('', resolve));
  rl.close();
  process.stdout.write('\n');
  return answer;
}

async function main() {
  const a = await ask('Admin passcode (at least 12 characters recommended): ');
  if (a.length < 8) { console.error('Use at least 8 characters.'); process.exit(2); }
  const b = await ask('Type it again: ');
  if (a !== b) { console.error('The two entries differ.'); process.exit(2); }
  console.log(`\nADMIN_PASSCODE_HASH=${await hashPasscode(a)}`);
}

main();
