// argon2id password hashing (foundation §6.2). Constants per OWASP baseline.
import argon2 from 'argon2';

const HASH_OPTS = {
  type: argon2.argon2id,
  memoryCost: 19 * 1024, // 19 MiB
  timeCost: 2,
  parallelism: 1,
} as const;

// A precomputed argon2id hash of a random, never-used password. Used to run a dummy verify
// on the unknown-email login path so response timing doesn't reveal whether the email exists.
let dummyHashPromise: Promise<string> | null = null;
function dummyHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = argon2.hash('dummy-password-for-timing-parity', HASH_OPTS);
  }
  return dummyHashPromise;
}

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, HASH_OPTS);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

/** Runs a real argon2 verify against a dummy hash, to blunt user-enumeration via timing. */
export async function verifyDummyPassword(password: string): Promise<void> {
  const hash = await dummyHash();
  await verifyPassword(hash, password);
}
