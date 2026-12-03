import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  extendSdkWorkerConnectAttemptTimeout,
  SDK_WORKER_CONNECT_ATTEMPT_TIMEOUT_MS,
  sdkWorkerExecArgv,
} from "./sdkWorkerProcess";

const FLAG = "--network-family-autoselection-attempt-timeout";

describe("SDK worker connect attempt timeout", () => {
  it.each([
    { parent: [], nodeOptions: undefined, expected: SDK_WORKER_CONNECT_ATTEMPT_TIMEOUT_MS },
    { parent: [`${FLAG}=300`], nodeOptions: undefined, expected: SDK_WORKER_CONNECT_ATTEMPT_TIMEOUT_MS },
    { parent: [`${FLAG}=5000`], nodeOptions: undefined, expected: 5000 },
    { parent: [FLAG, "4000"], nodeOptions: undefined, expected: 4000 },
    { parent: ["--inspect"], nodeOptions: `--max-old-space-size=4096 ${FLAG}=2500`, expected: 2500 },
    { parent: [`${FLAG}=3000`], nodeOptions: `${FLAG}=nope`, expected: 3000 },
  ])("forks with $expected ms for $parent / $nodeOptions", ({ parent, nodeOptions, expected }) => {
    expect(sdkWorkerExecArgv(parent, nodeOptions)).toEqual([`${FLAG}=${expected}`]);
  });

  const original = net.getDefaultAutoSelectFamilyAttemptTimeout();
  afterEach(() => net.setDefaultAutoSelectFamilyAttemptTimeout(original));

  it.each([
    { before: 250, after: SDK_WORKER_CONNECT_ATTEMPT_TIMEOUT_MS },
    { before: 7000, after: 7000 },
  ])("raises an in-process $before ms timeout to $after ms", ({ before, after }) => {
    net.setDefaultAutoSelectFamilyAttemptTimeout(before);
    extendSdkWorkerConnectAttemptTimeout();
    expect(net.getDefaultAutoSelectFamilyAttemptTimeout()).toBe(after);
  });
});
