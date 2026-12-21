import assert from "node:assert/strict";
import { test } from "node:test";
import { seedUserKey, setupV1, v1Ok, type ClaimData } from "./harness/apiv1.ts";
import { loginAs, type TestEnv } from "./harness/app.ts";
import { apiOk, dbValue, seedUser, setupMailboxEnv, TEST_PASSWORD } from "./harness/mailboxes.ts";

interface ClaimResultItem {
  address: string;
  success: boolean;
  mailboxId?: number;
  reason?: string;
}

interface ClaimResult {
  results: ClaimResultItem[];
  createdCount: number;
  failedCount: number;
}

const REJECTED = ["user.name@example.com", "user+tag@example.com", "user-tag@example.com"];
const ACCEPTED = ["user.@example.com", ".user@example.com"];
const FORMAT_ERROR = "邮箱地址格式不正确";

async function countMailbox(env: TestEnv, address: string): Promise<number> {
  return (await dbValue<number>(env, "SELECT COUNT(*) FROM mailboxes WHERE address = ?", address)) ?? 0;
}

test("POST /api/mailboxes rejects separator aliases per item and keeps normalization-neutral addresses", async () => {
  const env = await setupMailboxEnv();
  const userId = await seedUser(env, "carol");
  const app = await loginAs(env, "carol", TEST_PASSWORD);

  const data = await apiOk<ClaimResult>(app, "POST", "/api/mailboxes", {
    addresses: [" User.Name@Example.COM ", "user+tag@example.com", "user-tag@example.com", ...ACCEPTED],
  });
  assert.deepEqual([data.createdCount, data.failedCount], [2, 3]);

  const byAddress = new Map(data.results.map((item) => [item.address, item]));
  for (const address of REJECTED) {
    const item = byAddress.get(address);
    assert.ok(item !== undefined, address);
    assert.deepEqual([item.success, item.reason, "mailboxId" in item], [false, FORMAT_ERROR, false]);
    assert.equal(await countMailbox(env, address), 0);
  }
  for (const address of ACCEPTED) {
    const item = byAddress.get(address);
    assert.ok(item !== undefined, address);
    assert.deepEqual([item.success, item.reason, typeof item.mailboxId], [true, undefined, "number"]);
    assert.equal(await countMailbox(env, address), 1);
  }
  assert.equal(await dbValue(env, "SELECT COUNT(*) FROM user_mailboxes WHERE user_id = ?", userId), 2);
});

test("POST /api/v1/mailboxes custom mode rejects separator aliases per item", async () => {
  const { env, app } = await setupV1();
  const dave = await seedUserKey(env, "dave");

  const data = await v1Ok<ClaimData>(app, "POST", "/api/v1/mailboxes", dave.key, {
    mode: "custom",
    locals: ["user.name", "user+tag", "user-tag", "user.", ".user"],
  });
  assert.deepEqual([data.createdCount, data.failedCount], [2, 3]);
  assert.deepEqual(
    data.results.map((item) => [item.address, item.success, item.status, item.error ?? null]),
    [
      ["user.name@example.com", false, "failed", FORMAT_ERROR],
      ["user+tag@example.com", false, "failed", FORMAT_ERROR],
      ["user-tag@example.com", false, "failed", FORMAT_ERROR],
      ["user.@example.com", true, "created", null],
      [".user@example.com", true, "created", null],
    ],
  );
  for (const address of REJECTED) assert.equal(await countMailbox(env, address), 0);
  for (const address of ACCEPTED) assert.equal(await countMailbox(env, address), 1);
  assert.equal(await dbValue(env, "SELECT COUNT(*) FROM user_mailboxes WHERE user_id = ?", dave.id), 2);
});
