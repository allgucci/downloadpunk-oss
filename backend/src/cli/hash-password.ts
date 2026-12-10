/**
 * Generates an Argon2id password hash, e.g. for ADMIN_BOOTSTRAP_PASSWORD_HASH.
 *
 *   npm run hash-password                              # from a source checkout
 *   docker compose run --rm api node dist/cli/hash-password.js   # inside the Docker image
 *
 * Both ask for the password twice without showing it. Paste the printed value (it starts with $argon2id$) into
 * ADMIN_BOOTSTRAP_PASSWORD_HASH (your .env file or your host's variables). It is not the password and
 * cannot be turned back into it, but treat it as a secret anyway and never commit it.
 */
import { randomBytes } from 'node:crypto';
import { hashPassword, isArgon2idHash, validateNewPassword } from '../auth/passwords.js';
import { readSecret } from './prompt.js';

let password = process.argv[2];
if (password) {
  console.error('Warning: a password passed as an argument can end up in your shell history. Prefer running without arguments.');
} else {
  console.error(`Tip: a strong random password you could use: ${randomBytes(18).toString('base64url')}`);
  password = await readSecret('Password: ').catch(() => process.exit(1));
  if (process.stdin.isTTY) {
    const again = await readSecret('Repeat password: ').catch(() => process.exit(1));
    if (again !== password) {
      console.error('The passwords do not match.');
      process.exit(1);
    }
  }
}
try {
  validateNewPassword(password);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
const hash = await hashPassword(password);
if (!isArgon2idHash(hash)) throw new Error('Unexpected hash format');
console.log(hash);
process.exit(0);
