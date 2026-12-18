import assert from "node:assert/strict";
import { test } from "node:test";
import { CookieJar, SESSION_COOKIE_NAME, createTestApp, createTestEnv } from "./harness/app.ts";
import { createTestD1 } from "./harness/d1.ts";
import { MemoryR2 } from "./harness/r2.ts";

test("D1 adapter returns D1-shaped results, plain rows, and bound parameters", async () => {
  const db = createTestD1();
  const execResult = await db.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL
    );
  `);
  assert.equal(execResult.count, 1);

  const insert = db.prepare("INSERT INTO users (username, created_at) VALUES (?, ?)");
  const firstInsert = await insert.bind("alice", 1000).run();
  assert.equal(firstInsert.success, true);
  assert.equal(firstInsert.meta.changes, 1);
  assert.equal(firstInsert.meta.last_row_id, 1);
  assert.deepEqual(firstInsert.results, []);

  const secondInsert = await insert.bind("bob", 2000).run();
  assert.equal(secondInsert.meta.last_row_id, 2);

  const all = await db
    .prepare("SELECT id, username FROM users ORDER BY id ASC")
    .all<{ id: number; username: string }>();
  assert.equal(all.success, true);
  assert.equal(all.results.length, 2);
  assert.deepEqual(all.results[0], { id: 1, username: "alice" });
  assert.equal(Object.getPrototypeOf(all.results[0]), Object.prototype);

  const row = await db
    .prepare("SELECT id, username FROM users WHERE id = ?")
    .bind(2)
    .first<{ id: number; username: string }>();
  assert.deepEqual(row, { id: 2, username: "bob" });
  assert.equal(await db.prepare("SELECT username FROM users WHERE id = ?").bind(2).first<string>("username"), "bob");
  assert.equal(await db.prepare("SELECT username FROM users WHERE id = ?").bind(99).first(), null);
});

test("D1 adapter batch commits atomically and rolls back on failure", async () => {
  const db = createTestD1();
  await db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE)");
  const insert = db.prepare("INSERT INTO items (name) VALUES (?)");

  const committed = await db.batch([insert.bind("a"), insert.bind("b")]);
  assert.equal(committed.length, 2);
  assert.deepEqual(
    committed.map((result) => result.meta.changes),
    [1, 1],
  );

  const withSelect = await db.batch([insert.bind("c"), db.prepare("SELECT COUNT(*) AS total FROM items")]);
  assert.equal(withSelect[0].meta.changes, 1);
  assert.deepEqual(withSelect[1].results, [{ total: 3 }]);

  await assert.rejects(() => db.batch([insert.bind("d"), insert.bind("a")]));
  const names = await db.prepare("SELECT name FROM items ORDER BY name ASC").all<{ name: string }>();
  assert.deepEqual(
    names.results.map((item) => item.name),
    ["a", "b", "c"],
  );
});

test("D1 adapter enforces foreign keys and cascades deletes", async () => {
  const db = createTestD1(`
    CREATE TABLE parents (id INTEGER PRIMARY KEY);
    CREATE TABLE children (
      id INTEGER PRIMARY KEY,
      parent_id INTEGER NOT NULL REFERENCES parents(id) ON DELETE CASCADE
    );
  `);

  await db.prepare("INSERT INTO parents (id) VALUES (?)").bind(1).run();
  await assert.rejects(
    () => db.prepare("INSERT INTO children (id, parent_id) VALUES (?, ?)").bind(1, 999).run(),
    /FOREIGN KEY constraint failed/,
  );
  await db.prepare("INSERT INTO children (id, parent_id) VALUES (?, ?)").bind(1, 1).run();
  await db.prepare("DELETE FROM parents WHERE id = ?").bind(1).run();

  const remaining = await db.prepare("SELECT COUNT(*) AS total FROM children").first<number>("total");
  assert.equal(remaining, 0);
});

test("MemoryR2 stores, reads, deletes, and records operations", async () => {
  const r2 = new MemoryR2();
  await r2.put("eml/a.eml", new TextEncoder().encode("Subject: hello"), {
    httpMetadata: { contentType: "message/rfc822" },
  });
  await r2.put("eml/b.eml", "second");

  const body = await r2.get("eml/a.eml");
  assert.ok(body);
  assert.equal(body.key, "eml/a.eml");
  assert.equal(body.size, 14);
  assert.equal(body.httpMetadata?.contentType, "message/rfc822");
  assert.equal(await body.text(), "Subject: hello");
  assert.equal(new TextDecoder().decode(await body.arrayBuffer()), "Subject: hello");
  assert.equal(new TextDecoder().decode(await body.bytes()), "Subject: hello");

  const head = await r2.head("eml/a.eml");
  assert.ok(head);
  assert.equal(head.httpMetadata?.contentType, "message/rfc822");
  assert.equal(await r2.get("missing.eml"), null);
  assert.equal(await r2.head("missing.eml"), null);

  assert.deepEqual(r2.keys().sort(), ["eml/a.eml", "eml/b.eml"]);
  assert.equal("list" in r2, false);

  await r2.delete("eml/a.eml");
  assert.equal(r2.has("eml/a.eml"), false);
  await r2.delete(["eml/b.eml"]);
  assert.deepEqual(r2.keys(), []);

  const deleteOps = r2.ops.filter((operation) => operation.op === "delete");
  assert.deepEqual(deleteOps, [
    { op: "delete", keys: ["eml/a.eml"] },
    { op: "delete", keys: ["eml/b.eml"] },
  ]);
  const putOps = r2.ops.filter((operation) => operation.op === "put");
  assert.equal(putOps.length, 2);
  assert.ok(r2.ops.some((operation) => operation.op === "get" && operation.found === false));
});

test("createTestEnv provides defaults and accepts overrides", () => {
  const env = createTestEnv();
  assert.equal(env.MAIL_DOMAIN, "example.com");
  assert.equal(env.ADMIN_NAME, "admin");
  assert.equal(env.FORWARD_RULES, "");
  assert.equal(env.RESEND_API_KEY, "");
  assert.ok(env.TEMP_MAIL_DB instanceof Object);

  const customDb = createTestD1();
  const custom = createTestEnv({ MAIL_DOMAIN: "mail.example.com", TEMP_MAIL_DB: customDb });
  assert.equal(custom.MAIL_DOMAIN, "mail.example.com");
  assert.equal(custom.TEMP_MAIL_DB, customDb);
  assert.notEqual(createTestEnv().TEMP_MAIL_DB, custom.TEMP_MAIL_DB);
});

test("createTestApp serves requests through the production worker", async () => {
  const app = createTestApp(createTestEnv());
  const response = await app.request("/api/health");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, name: "ephemail" });

  const withQuery = await app.request("/api/health?probe=1");
  assert.equal(withQuery.status, 200);
  assert.deepEqual(await withQuery.json(), { ok: true, name: "ephemail" });
});

test("CookieJar captures Set-Cookie headers, sends them back, and drops expired cookies", () => {
  const jar = new CookieJar();
  const response = new Response("ok", {
    headers: [
      ["Set-Cookie", `${SESSION_COOKIE_NAME}=token-one; Path=/; HttpOnly; SameSite=Strict`],
      ["Set-Cookie", "pref=dark; Path=/"],
    ],
  });
  jar.capture(response);
  assert.equal(jar.get(SESSION_COOKIE_NAME), "token-one");
  assert.equal(jar.header(), "ephemail_session=token-one; pref=dark");

  jar.capture(
    new Response("ok", {
      headers: [["Set-Cookie", `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0`]],
    }),
  );
  assert.equal(jar.get(SESSION_COOKIE_NAME), undefined);
  assert.equal(jar.header(), "pref=dark");

  jar.set("extra", "value");
  assert.equal(jar.header(), "pref=dark; extra=value");
  jar.clear();
  assert.equal(jar.header(), undefined);
});
