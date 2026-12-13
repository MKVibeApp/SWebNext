import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { createPool } from "./database.js";
import { databaseUrl, Installation } from "./installation.js";
import { resetAdminPassword } from "./admin-password.js";

const usage = "docker compose exec web node dist/reset-password.js";
async function main() {
  if (process.argv.includes("--help")) {
    console.log(
      `Reset the existing administrator password interactively.\n${usage}\nPasswords are hidden; use 16–1024 characters. This administrator’s browser sessions are signed out.`,
    );
    return;
  }
  if (process.argv.length > 2 || !process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error(
      `Run in an interactive terminal with no password arguments:\n${usage}`,
    );
  const pool = createPool(databaseUrl());
  try {
    const account = await new Installation(pool).firstAdmin();
    if (!account)
      throw new Error(
        "No administrator exists. Complete first-run setup in the browser.",
      );
    console.log(
      `Reset password for ${JSON.stringify(account.username)}. Press Ctrl+C to cancel.`,
    );
    let muted = false;
    const output = new Writable({
      write(chunk, _encoding, done) {
        if (!muted) process.stdout.write(chunk);
        done();
      },
    });
    const terminal = createInterface({
      input: process.stdin,
      output,
      terminal: true,
      historySize: 0,
    });
    async function prompt(label: string) {
      process.stdout.write(label);
      muted = true;
      try {
        return await new Promise<string>((resolve, reject) => {
          const cancel = () => {
            cleanup();
            reject(new Error("Cancelled. Password unchanged."));
          };
          const cleanup = () => {
            terminal.off("SIGINT", cancel);
            terminal.off("close", cancel);
          };
          terminal.once("SIGINT", cancel);
          terminal.once("close", cancel);
          terminal.question("", (answer) => {
            cleanup();
            resolve(answer);
          });
        });
      } finally {
        muted = false;
        process.stdout.write("\n");
      }
    }
    let password: string;
    try {
      password = await prompt("New password: ");
      if (password.length < 16 || password.length > 1024)
        throw new Error(
          "Password must contain 16–1024 characters. Password unchanged.",
        );
      if (password !== (await prompt("Confirm password: ")))
        throw new Error("Passwords do not match. Password unchanged.");
    } finally {
      terminal.close();
      output.end();
    }
    await resetAdminPassword(pool, password, account.id);
    console.log(
      "Password reset. Sign in with the new password. This administrator’s previous browser sessions are invalid.",
    );
  } finally {
    await pool.end();
  }
}
main().catch((error) => {
  // Do not print database errors or connection details containing credentials.
  const safe =
    error instanceof Error &&
    /^(Run in|No administrator|Cancelled\.|Password)/.test(error.message);
  console.error(
    safe
      ? error.message
      : "Reset failed. Check that the database is available and the application is up to date.",
  );
  process.exitCode = 1;
});
