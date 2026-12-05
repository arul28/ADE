import { expect, it } from "vitest";
import { createBotCallRouter } from "./botCallRouter";

it("keeps a resting CTO reply on its own thread and gives retries the same queue id", async () => {
  const pending = new Map<string, string>();
  const reject = async () => { throw new Error("No live connection should be needed"); };
  const router = createBotCallRouter({
    localMachineKey: () => null,
    callLocal: reject,
    savedTargetId: () => null,
    targetName: () => null,
    isConnected: () => false,
    connect: reject,
    callRemote: reject,
    machineKeyOf: () => null,
    newMessageId: () => { throw new Error("Retry must keep the client id"); },
    queueCloudSend: () => async ({ machineKey, chatId, messageId, text }) => {
      pending.set(`${machineKey}/${chatId}/${messageId}`, text);
      return { state: "sent", messageId, wake: { state: "waking" } };
    },
  });
  const target = { machineId: "project-a-home", cloudInstanceId: "cloud-a" };
  const reply = { botId: "cto_aaaaaaaaaaaaaaaaaaaa", method: "chat.send", args: { sessionId: "thread-a", text: "What remains?", clientSendId: "send_abc" } };
  await expect(router.call(reply, target)).resolves.toMatchObject({ queued: true, messageId: "send_abc" });
  await router.call(reply, target);
  expect([...pending.entries()]).toEqual([["project-a-home/thread-a/send_abc", "What remains?"]]);
});
