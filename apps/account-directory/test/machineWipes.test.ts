import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { handleRequest } from "../src/directory";
import { machineWipeReceiptMessage, requestMachineWipe } from "../src/machineWipes";
import { activityRelayStub, makeEnv, mintFreshAuthToken, mintToken, registerBody, request } from "./helpers";
import { sqliteD1 } from "./sqliteD1";

/**
 * "Sign out and wipe" across machines: the server revokes first, the wipe
 * rides the revoked computer's own register call, and only that computer's
 * identity key can mark it done. Real SQL, because the gate, the batch and the
 * receipt's compare-then-write are the contract.
 */

function machineKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  // The shape computers publish (`accountMachinePublisherService.ts`).
  return { pubkey: `ed25519:${Buffer.from(spki.subarray(spki.length - 32)).toString("base64")}`, privateKey };
}

function setup() {
  const data = sqliteD1();
  const env = makeEnv({ DB: data.DB as never });
  const relay = activityRelayStub();
  const call = (req: Request) => handleRequest(req, env, relay.options);
  const registerAs = (token: string, machineKey: string, pubkey: string, extra: Record<string, unknown> = {}) =>
    call(request("POST", "/account/machines/register", token, { ...registerBody(machineKey), pubkey, ...extra }));
  return { data, env, relay, call, registerAs };
}

describe("sign out and wipe a computer", () => {
  it("revokes at once, hands the wipe to the computer's next register, and takes only its own signed receipt", async () => {
    const { data, relay, call, registerAs } = setup();
    const owner = await mintToken({ sub: "user_1" });
    const laptop = machineKeyPair();
    const desk = machineKeyPair();
    expect((await registerAs(owner, "laptop", laptop.pubkey)).status).toBe(200);
    expect((await registerAs(owner, "desk", desk.pubkey)).status).toBe(200);

    const asked = await call(request("DELETE", "/account/machines/laptop?wipe=1&from=desk", owner));
    expect(asked.status).toBe(200);
    expect(await asked.json()).toMatchObject({ ok: true, wipe: { machineKey: "laptop", state: "pending", name: "Machine laptop" } });
    // Off the roster and revoked in the same batch.
    expect(data.rows("select machine_key from machines where user_id = 'user_1'")).toEqual([{ machine_key: "desk" }]);
    expect(data.rows("select machine_key from revoked_machines")).toEqual([{ machine_key: "laptop" }]);
    // Its Activity is blocked at the relay without signing it out there.
    expect(relay.calls.map((call) => new URL(call.url).search)).toEqual(["?block=1"]);
    // A sign-in it kept: ended only once the wipe is done.
    data.exec("insert into machine_grants (user_id, machine_key, grant_id, sealed_refresh_token, oauth_client_id, created_at) values ('user_1', 'laptop', 'grant-1', 'sealed', 'client', 1)");
    expect(data.rows("select revoke_requested_at from machine_grants")).toEqual([{ revoke_requested_at: null }]);

    // The laptop's token is still a valid Clerk token; the server refuses it
    // anyway and hands it the wipe. A fresh sign-in with `pairing` does not
    // bring it back either while the wipe is unfinished.
    const heartbeat = await registerAs(owner, "laptop", laptop.pubkey);
    expect(heartbeat.status).toBe(403);
    const refusal = await heartbeat.json() as { code: string; wipe: { nonce: string } };
    expect(refusal.code).toBe("machine_revoked");
    expect(refusal.wipe.nonce).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    const repair = await registerAs(await mintFreshAuthToken("user_1"), "laptop", laptop.pubkey, { pairing: true });
    expect(repair.status).toBe(403);
    expect(await repair.json()).toMatchObject({ code: "machine_revoked", wipe: { nonce: refusal.wipe.nonce } });
    // A machine key is not a secret: another account registering it never
    // gets this account's wipe (or it could wipe a computer it does not own).
    const elsewhere = await registerAs(await mintToken({ sub: "user_2" }), "laptop", laptop.pubkey);
    expect(elsewhere.status).toBe(200);
    expect(await elsewhere.json()).not.toHaveProperty("wipe");
    expect(data.rows("select machine_key from machines where user_id = 'user_1'")).toEqual([{ machine_key: "desk" }]);

    // Not signed out before its receipt: another route the laptop calls first
    // must not sign it out, or it could never make the register call that
    // hands it the wipe.
    const fromLaptop = () => {
      const req = request("GET", "/account/machines", owner);
      req.headers.set("X-ADE-Machine-Key", "laptop");
      return call(req);
    };
    expect((await fromLaptop()).status).toBe(200);

    // The owner's other computer learns the laptop's device id, to drop its pairing.
    const deskBeat = await registerAs(owner, "desk", desk.pubkey);
    expect(await deskBeat.json()).toMatchObject({ wipedDeviceIds: ["device-laptop"] });

    const listed = async () => (await (await call(request("GET", "/account/machines", owner))).json()) as { wipes?: Array<{ state: string; confirmedAt: number | null }> };
    expect((await listed()).wipes).toEqual([expect.objectContaining({ machineKey: "laptop", state: "delivered", confirmedAt: null })]);

    const receipt = (signature: string) => call(new Request("https://directory.test/account/machines/laptop/wipe-receipt", {
      method: "POST",
      headers: { "content-type": "application/json" },
      // What it could not remove travels with the receipt; anything not a code is dropped.
      body: JSON.stringify({ nonce: refusal.wipe.nonce, signature, gaps: ["held_files", "/Users/someone/secret path", "keychain_shared"] }),
    }));
    const message = Buffer.from(machineWipeReceiptMessage("laptop", refusal.wipe.nonce));
    // Another computer's key cannot mark it wiped.
    const forged = await receipt(sign(null, message, desk.privateKey).toString("base64"));
    expect(forged.status).toBe(403);
    expect((await listed()).wipes?.[0]?.state).toBe("delivered");

    const signed = await receipt(sign(null, message, laptop.privateKey).toString("base64"));
    expect(signed.status).toBe(200);
    expect((await listed()).wipes?.[0]).toMatchObject({ state: "wiped", confirmedAt: expect.any(Number), gaps: ["held_files", "keychain_shared"] });
    // Wiped: its kept sign-in is queued to end (the cron retries a failed call),
    expect(data.rows("select revoke_requested_at from machine_grants")).toEqual([{ revoke_requested_at: expect.any(Number) }]);
    // and its old key is signed out like a removed computer's.
    const signedOut = await fromLaptop();
    expect(signedOut.status).toBe(403);
    expect(await signedOut.json()).toMatchObject({ code: "machine_signed_out" });

    // Done means done: the old key stays revoked for this account, with no wipe to hand out.
    const after = await registerAs(owner, "laptop", laptop.pubkey);
    expect(after.status).toBe(403);
    expect(await after.json()).not.toHaveProperty("wipe");

    // A retry after the row went (an Activity purge failed) keeps the finished
    // result: the wiped computer holds no key to sign a new receipt with.
    const retried = await call(request("DELETE", "/account/machines/laptop?wipe=1&from=desk", owner));
    expect(await retried.json()).toMatchObject({ wipe: { state: "wiped" } });

    // The same key back on the roster (a re-pair) and wiped again is a new,
    // unfinished wipe with a new nonce, never "wiped" from the last one.
    // It came back with a new identity key: the new wipe checks that one.
    const reborn = machineKeyPair();
    expect((await registerAs(await mintFreshAuthToken("user_1"), "laptop", reborn.pubkey, { pairing: true, deviceId: "device-laptop-2" })).status).toBe(200);
    // The race: this request read the roster before the re-pair (no row), and
    // the batch runs after it. The wipe must still check the key the
    // computer holds now, read inside the batch.
    const again = await requestMachineWipe(data.DB, { userId: "user_1", machineKey: "laptop", existing: null, from: "desk" });
    expect(again).toMatchObject({ state: "pending", confirmedAt: null, deviceId: "device-laptop-2" });
    const second = await (await registerAs(owner, "laptop", reborn.pubkey)).json() as { wipe: { nonce: string } };
    expect(second.wipe.nonce).not.toBe(refusal.wipe.nonce);
    const confirm = await call(new Request("https://directory.test/account/machines/laptop/wipe-receipt", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        nonce: second.wipe.nonce,
        signature: sign(null, Buffer.from(machineWipeReceiptMessage("laptop", second.wipe.nonce)), reborn.privateKey).toString("base64"),
      }),
    }));
    expect(confirm.status).toBe(200);
  });

  it.each([
    ["the computer asking", "/account/machines/desk?wipe=1&from=desk", 409, "cannot_wipe_self"],
    ["a computer not on the account", "/account/machines/nowhere?wipe=1&from=desk", 404, undefined],
  ])("refuses to wipe %s", async (_label, path, status, code) => {
    const { data, call, registerAs } = setup();
    const owner = await mintToken({ sub: "user_1" });
    await registerAs(owner, "desk", machineKeyPair().pubkey);
    const answer = await call(request("DELETE", path, owner));
    expect(answer.status).toBe(status);
    if (code) expect(await answer.json()).toMatchObject({ code });
    expect(data.rows("select * from machine_wipes")).toEqual([]);
    expect(data.rows("select machine_key from machines")).toEqual([{ machine_key: "desk" }]);
  });

  it("refuses a DAEX Cloud computer and another account's computer", async () => {
    const { data, call, registerAs } = setup();
    const owner = await mintToken({ sub: "user_1" });
    const stranger = await mintToken({ sub: "user_2" });
    await registerAs(owner, "cloud-box", machineKeyPair().pubkey);
    data.exec(
      `insert into cloud_computers(instance_id, user_id, type, cpu, memory_gb, disk_gb, multiplier_milli, machine_key, status, status_changed_at, created_at)
       values ('c1', 'user_1', 'small', 2, 4, 40, 1000, 'cloud-box', 'running', 1, 1)`,
    );
    const cloud = await call(request("DELETE", "/account/machines/cloud-box?wipe=1", owner));
    expect(cloud.status).toBe(409);
    expect(await cloud.json()).toMatchObject({ code: "cloud_computer" });

    const theirs = await call(request("DELETE", "/account/machines/cloud-box?wipe=1", stranger));
    expect(theirs.status).toBe(404);
    expect(data.rows("select * from machine_wipes")).toEqual([]);
  });
});
