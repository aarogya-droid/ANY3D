// Enough of Cloudflare's D1 for our queries, on a SQLite file on this computer.
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

export function localDatabase(file: string, migrations: string): D1Database {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  // The Claude app can run us twice at once, on the same file. Waiting beats failing.
  db.exec("PRAGMA busy_timeout = 10000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON");
  migrate(db, migrations);

  const statement = (sql: string, values: SQLInputValue[] = []) => {
    const run = () => {
      const found = db.prepare(sql);
      // Rows come from reading, and from writes that hand something back.
      if (/^\s*SELECT\b|\bRETURNING\b/i.test(sql)) return { success: true, results: found.all(...values).map((row) => ({ ...row })) as any[], meta: { changes: 0 } };
      return { success: true, results: [] as any[], meta: { changes: Number(found.run(...values).changes) } };
    };
    return {
      bind: (...more: unknown[]) => statement(sql, more.map((value) => (typeof value === "boolean" ? Number(value) : (value ?? null)) as SQLInputValue)),
      run: async () => run(),
      all: async () => run(),
      first: async () => run().results[0] ?? null,
      now: run,
    };
  };

  const d1 = {
    // Nobody else pays for work done here, so there are no limits on it.
    unlimited: true,
    prepare: (sql: string) => statement(sql),
    async batch(statements: ReturnType<typeof statement>[]) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map((each) => each.now());
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return d1 as unknown as D1Database;
}

/** Runs the server's own migrations, each one once. */
function migrate(db: DatabaseSync, folder: string): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec("CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY)");
    const done = new Set(db.prepare("SELECT name FROM migrations").all().map((row) => row.name));
    for (const name of readdirSync(folder).filter((name) => name.endsWith(".sql")).sort()) {
      if (done.has(name)) continue;
      db.exec(readFileSync(join(folder, name), "utf8"));
      db.prepare("INSERT INTO migrations (name) VALUES (?)").run(name);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
