import assert from "node:assert/strict";
import { test } from "node:test";
import { applyInitSql, createTestD1, type TestD1 } from "./harness/d1.ts";

async function insertMailbox(db: TestD1, address: string, passwordHash: string | null, canLogin: number): Promise<void> {
  const at = address.indexOf("@");
  await db
    .prepare("INSERT INTO mailboxes (address, local_part, domain, password_hash, can_login) VALUES (?, ?, ?, ?, ?)")
    .bind(address, address.slice(0, at), address.slice(at + 1), passwordHash, canLogin)
    .run();
}

test("re-running d1-init.sql disables login only for mailboxes without a password", async () => {
  const db = createTestD1();
  await applyInitSql(db);
  const hash = "pbkdf2:sha256:AAAA:BBBB";
  await insertMailbox(db, "legacy@example.com", null, 1);
  await insertMailbox(db, "hashed@example.com", hash, 1);
  await insertMailbox(db, "closed@example.com", null, 0);
  await insertMailbox(db, "disabled@example.com", hash, 0);

  await applyInitSql(db);
  await applyInitSql(db);

  const rows = await db
    .prepare("SELECT address, can_login, password_hash FROM mailboxes ORDER BY address")
    .all<{ address: string; can_login: number; password_hash: string | null }>();
  assert.deepEqual(rows.results, [
    { address: "closed@example.com", can_login: 0, password_hash: null },
    { address: "disabled@example.com", can_login: 0, password_hash: hash },
    { address: "hashed@example.com", can_login: 1, password_hash: hash },
    { address: "legacy@example.com", can_login: 0, password_hash: null },
  ]);
  db.close();
});
