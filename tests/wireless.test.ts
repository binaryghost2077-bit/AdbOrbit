import { describe, expect, test } from "bun:test";
import {
  PairingManager,
  generateCredentials,
  pairingPayload,
  parseMdnsServices,
  type AdbExec,
  type AdbExecResult,
} from "../src/wireless";

describe("wireless pairing helpers", () => {
  test("generates a studio- service name and a password and builds the QR payload", () => {
    const { serviceName, password } = generateCredentials();
    expect(serviceName).toMatch(/^studio-[A-Za-z0-9]{10}$/);
    expect(password).toMatch(/^[A-Za-z0-9]{12}$/);
    expect(pairingPayload(serviceName, password)).toBe(`WIFI:T:ADB;S:${serviceName};P:${password};;`);
    const other = generateCredentials();
    expect(other.serviceName).not.toBe(serviceName);
  });

  test("parses adb mdns services output", () => {
    const text = [
      "List of discovered mdns services",
      "studio-AbCdEf1234\t_adb-tls-pairing._tcp.\t192.168.1.20:37011",
      "adb-RFCN8057MHL-xYz\t_adb-tls-connect._tcp\t192.168.1.20:41235",
      "",
      "garbage line",
    ].join("\r\n");
    expect(parseMdnsServices(text)).toEqual([
      { name: "studio-AbCdEf1234", type: "_adb-tls-pairing._tcp", address: "192.168.1.20:37011" },
      { name: "adb-RFCN8057MHL-xYz", type: "_adb-tls-connect._tcp", address: "192.168.1.20:41235" },
    ]);
  });
});

interface FakeAdb {
  mdns: string;
  pairOk: boolean;
  connectOut: string;
  calls: string[][];
  run: AdbExec;
}

function fakeAdb(): FakeAdb {
  const state: FakeAdb = {
    mdns: "",
    pairOk: true,
    connectOut: "",
    calls: [],
    run: async (args): Promise<AdbExecResult> => {
      state.calls.push(args);
      if (args[0] === "mdns") return { ok: true, stdout: state.mdns, stderr: "" };
      if (args[0] === "pair") {
        return state.pairOk
          ? { ok: true, stdout: `Successfully paired to ${args[1]} [guid=adb-RFCN8057MHL-abc]\n`, stderr: "" }
          : { ok: false, stdout: "", stderr: "Failed: Wrong password or connection was dropped.\n" };
      }
      if (args[0] === "connect") return { ok: true, stdout: state.connectOut, stderr: "" };
      return { ok: false, stdout: "", stderr: `unexpected call ${args.join(" ")}` };
    },
  };
  return state;
}

describe("PairingManager", () => {
  test("waits, pairs when the phone advertises the service, then connects", async () => {
    const adb = fakeAdb();
    let nowMs = 1_000_000;
    const manager = new PairingManager({ run: adb.run, now: () => nowMs });

    const started = manager.start();
    expect(started.state).toBe("waiting");
    expect(started.payload).toBe(`WIFI:T:ADB;S:${started.serviceName};P:${started.password};;`);

    // Nothing on the network yet.
    expect((await manager.poll())?.state).toBe("waiting");

    // The phone scanned the QR code and advertises the pairing service.
    adb.mdns = `studio-other\t_adb-tls-pairing._tcp\t192.168.1.20:1111\n` +
      `${started.serviceName}\t_adb-tls-pairing._tcp.\t192.168.1.20:37011\n`;
    const pairing = await manager.poll();
    expect(pairing?.state).toBe("paired");
    expect(pairing?.pairingAddress).toBe("192.168.1.20:37011");
    expect(pairing?.device).toBe("adb-RFCN8057MHL-abc");
    const pairCall = adb.calls.find((c) => c[0] === "pair");
    expect(pairCall).toEqual(["pair", "192.168.1.20:37011", started.password]);
    expect(pairing?.message).toContain("Gekoppelt");

    // The phone now offers its connect service from the same address.
    adb.mdns += `adb-RFCN8057MHL-xYz\t_adb-tls-connect._tcp\t192.168.1.20:41235\n`;
    adb.connectOut = "connected to 192.168.1.20:41235\n";
    nowMs += 1000;
    const connected = await manager.poll();
    expect(connected?.state).toBe("connected");
    expect(connected?.connectAddress).toBe("192.168.1.20:41235");
    expect(adb.calls.find((c) => c[0] === "connect")).toEqual(["connect", "192.168.1.20:41235"]);
    expect(connected?.message).toContain("Verbunden mit 192.168.1.20:41235");

    // A finished session does not call adb again.
    const callsBefore = adb.calls.length;
    await manager.poll();
    expect(adb.calls.length).toBe(callsBefore);
  });

  test("ignores connect services from other addresses", async () => {
    const adb = fakeAdb();
    const manager = new PairingManager({ run: adb.run });
    const started = manager.start();
    adb.mdns = `${started.serviceName} _adb-tls-pairing._tcp 192.168.1.20:37011\n`;
    await manager.poll();
    adb.mdns += `adb-other _adb-tls-connect._tcp 192.168.1.99:41235\n`;
    const result = await manager.poll();
    expect(result?.state).toBe("paired");
    expect(adb.calls.some((c) => c[0] === "connect")).toBe(false);
  });

  test("reports a failed pairing", async () => {
    const adb = fakeAdb();
    adb.pairOk = false;
    const manager = new PairingManager({ run: adb.run });
    const started = manager.start();
    adb.mdns = `${started.serviceName} _adb-tls-pairing._tcp 192.168.1.20:37011\n`;
    const result = await manager.poll();
    expect(result?.state).toBe("error");
    expect(result?.message).toContain("Kopplung fehlgeschlagen");
    expect(result?.message).toContain("neuen QR-Code");
  });

  test("times out when the QR code is not scanned", async () => {
    const adb = fakeAdb();
    let nowMs = 0;
    const manager = new PairingManager({ run: adb.run, now: () => nowMs, scanTimeoutMs: 120_000 });
    manager.start();
    nowMs = 119_000;
    expect((await manager.poll())?.state).toBe("waiting");
    nowMs = 120_001;
    const result = await manager.poll();
    expect(result?.state).toBe("timeout");
    expect(result?.message).toContain("Zeit abgelaufen");
  });

  test("fails when no connect service appears after pairing", async () => {
    const adb = fakeAdb();
    let nowMs = 0;
    const manager = new PairingManager({ run: adb.run, now: () => nowMs, connectTimeoutMs: 30_000 });
    const started = manager.start();
    adb.mdns = `${started.serviceName} _adb-tls-pairing._tcp 192.168.1.20:37011\n`;
    expect((await manager.poll())?.state).toBe("paired");
    nowMs = 31_000;
    const result = await manager.poll();
    expect(result?.state).toBe("error");
    expect(result?.message).toContain("Verbinden fehlgeschlagen");
  });

  test("cancel ends the session and a new start replaces it", async () => {
    const adb = fakeAdb();
    const manager = new PairingManager({ run: adb.run });
    const first = manager.start();
    expect(manager.cancel()?.state).toBe("cancelled");
    const callsBefore = adb.calls.length;
    expect((await manager.poll())?.state).toBe("cancelled");
    expect(adb.calls.length).toBe(callsBefore);

    const second = manager.start();
    expect(second.id).not.toBe(first.id);
    expect(second.state).toBe("waiting");
  });
});
