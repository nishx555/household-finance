// CLI to create a login user. There is no public signup (2-person household),
// so accounts are provisioned here. The password is hashed with argon2id; the
// plaintext is never stored or logged.
//
// Usage:
//   tsx src/create-user.ts <email> [password]
// If the password is omitted it is read from the CREATE_USER_PASSWORD env var,
// then from an interactive prompt (hidden input).
import { createInterface } from "node:readline";
import { hash } from "@node-rs/argon2";
import { createDb } from "./index.js";
import { users } from "./schema.js";

function promptHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const stdout = process.stdout as NodeJS.WriteStream & { muted?: boolean };
    // Mute echo so the typed password is not shown.
    const original = stdout.write.bind(stdout);
    stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      if (stdout.muted) return true;
      return (original as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof stdout.write;
    rl.question(question, (answer) => {
      stdout.muted = false;
      stdout.write = original;
      process.stdout.write("\n");
      rl.close();
      resolve(answer);
    });
    stdout.muted = true;
  });
}

async function main(): Promise<void> {
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email) {
    console.error("Usage: create-user <email> [password]");
    process.exit(1);
  }

  let password = process.argv[3] ?? process.env.CREATE_USER_PASSWORD;
  if (!password) {
    password = await promptHidden(`Password for ${email}: `);
  }
  if (!password || password.length < 8) {
    console.error("Password must be at least 8 characters.");
    process.exit(1);
  }

  // @node-rs/argon2 hashes with argon2id by default (verified: "$argon2id$").
  const passwordHash = await hash(password);

  const db = createDb();
  const [row] = await db
    .insert(users)
    .values({ email, passwordHash })
    .returning({ id: users.id, email: users.email });

  console.log(`Created user #${row?.id} <${row?.email}>.`);
  process.exit(0);
}

main().catch((err) => {
  if (err && typeof err === "object" && "code" in err && err.code === "23505") {
    console.error("A user with that email already exists.");
  } else {
    console.error(err);
  }
  process.exit(1);
});
