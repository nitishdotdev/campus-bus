import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

/** Reads a password without echoing it. Requires an interactive terminal. */
export async function promptHidden(question: string): Promise<string> {
  if (!process.stdin.isTTY) throw new Error('This command must run in an interactive terminal.');

  // Print only the question; discard readline's character and redraw output.
  // This uses a public stream API rather than patching readline internals.
  const output = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    }
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  const cancellation = new AbortController();
  rl.once('SIGINT', () => cancellation.abort());
  rl.once('close', () => cancellation.abort());
  try {
    process.stdout.write(question);
    return await rl.question('', { signal: cancellation.signal });
  } finally {
    rl.close();
    process.stdout.write('\n');
  }
}
