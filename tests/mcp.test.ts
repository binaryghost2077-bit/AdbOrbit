import { describe, expect, test } from "bun:test";
import { createMcpServer, mcpOverview, type JsonRpcResponse, type AdbOrbitMcpOptions } from "../src/mcp";

interface Call {
  path: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** A fake AdbOrbit HTTP API with two connected devices and one offline device. */
function fakeAdbOrbit(options: { failOn?: string } = {}) {
  const calls: Call[] = [];
  let pairSession: Record<string, unknown> | null = null;
  const pairState = (state: string, message: string) => ({
    id: "pair-1",
    serviceName: "studio-test",
    password: "geheim",
    payload: "WIFI:T:ADB;S:studio-test;P:geheim;;",
    state,
    message,
    startedAt: "2026-12-16T10:00:00.000Z",
    expiresAt: "2026-12-16T10:02:00.000Z",
    pairingAddress: null,
    connectAddress: null,
    device: null,
  });
  const devices = [
    { serial: "A", state: "device", model: "Modell A", android: "14", batteryLevel: 80, error: null },
    { serial: "B", state: "device", model: "Modell B", android: "13", batteryLevel: 60, error: null },
    { serial: "C", state: "offline", model: null, android: null, batteryLevel: null, error: null },
  ];

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body;
    calls.push({ path: url.pathname + url.search, method, body, headers: (init?.headers as Record<string, string>) ?? {} });

    if (url.pathname === "/api/devices") {
      return jsonResponse({
        devices,
        adb: "adb",
        packagesFile: "packages.txt",
        packagesFileExists: true,
        scrcpy: [{ serial: "A", pid: 4321 }],
      });
    }
    if (url.pathname === "/api/emulators" && method === "GET") {
      return jsonResponse({ sdk: { root: "C:/sdk", exists: true, emulator: true, tools: true, java: "java" }, avds: [{ name: "Test_AVD" }], images: [], drives: [] });
    }
    if (url.pathname.startsWith("/api/emulators/") && method === "POST") {
      return jsonResponse({ ok: true, message: `Emulator ${url.pathname.split("/").pop()} OK` });
    }
    if (url.pathname === "/api/profiles" && method === "GET") {
      return jsonResponse({ profiles: [{ id: "p1", name: "Standard", packages: ["com.beispiel.an"] }], profilesFile: "profiles.json" });
    }
    if (url.pathname === "/api/profiles" && method === "POST") {
      const data = JSON.parse(String(body)) as { name: string; packages: string[] };
      return jsonResponse({ profiles: [], profile: { id: "p-neu", name: data.name, packages: data.packages }, replaced: false });
    }
    if (url.pathname.startsWith("/api/profiles/") && method === "DELETE") {
      return jsonResponse({ profiles: [] });
    }
    if (url.pathname === "/api/pair/status" && method === "GET") {
      return jsonResponse({ session: pairSession, svg: null });
    }
    if (url.pathname === "/api/pair/start" && method === "POST") {
      pairSession = pairState("waiting", "Warte auf das Handy: QR-Code scannen.");
      return jsonResponse({ session: pairSession, svg: "<svg></svg>" });
    }
    if (url.pathname === "/api/pair/cancel" && method === "POST") {
      if (pairSession) pairSession = { ...pairSession, state: "cancelled", message: "Abgebrochen." };
      return jsonResponse({ session: pairSession, svg: null });
    }
    if (url.pathname === "/api/export" && method === "POST") {
      return new Response("Export Inhalt\n", {
        status: 200,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "content-disposition": 'attachment; filename="adborbit-ergebnisse-20261216-120000.txt"',
          "x-export-filename": "adborbit-ergebnisse-20261216-120000.txt",
        },
      });
    }
    if (url.pathname === "/api/packages") {
      return jsonResponse({
        serial: url.searchParams.get("serial"),
        known: [
          { name: "com.beispiel.an", installed: true, disabled: false },
          { name: "com.beispiel.aus", installed: true, disabled: true },
        ],
        installedCount: 2,
        knownTotal: 2,
        packagesFile: "packages.txt",
        packagesFileExists: true,
      });
    }
    if (url.pathname === "/api/action" && method === "POST") {
      const data = JSON.parse(String(body)) as { action: string; serials: string[]; params: Record<string, unknown> };
      if (data.action === "scrcpy-start-all" || data.action === "scrcpy-stop-all") {
        return jsonResponse({
          results: ["A", "B"].map((serial) => ({ serial, ok: true, exitCode: 0, stdout: "ok", stderr: "", durationMs: 3, timedOut: false })),
        });
      }
      if (data.action === "connect" || data.action === "disconnect") {
        return jsonResponse({
          results: [{ serial: String(data.params.address), ok: true, exitCode: 0, stdout: "connected", stderr: "", durationMs: 3, timedOut: false }],
        });
      }
      const results = data.serials.map((serial) => {
        const command = String(data.params.command ?? "");
        const fails = typeof options.failOn === "string" && command.includes(options.failOn);
        let stdout = data.action === "shell" ? (fails ? "" : `hallo ${serial}`) : data.action === "info" ? `Info ${serial}` : "ok";
        if (data.action === "shell" && !fails) {
          if (command.includes("resolve-activity")) stdout = "priority=0 preferredOrder=0\ncom.beispiel.an/.MainActivity";
          else if (command.includes("pm clear")) stdout = "Success";
          else if (command.includes("am force-stop")) stdout = "";
          else if (command.includes("dumpsys package")) {
            stdout = "Packages:\n  Package [com.beispiel.an] (abc):\n    versionName=1.2.3";
          } else if (command === "dumpsys battery") {
            stdout = "Current Battery Service state:\n  level: 80\n  temperature: 290";
          } else if (command.startsWith("df -h")) {
            stdout = "Filesystem Size Used Avail Use% Mounted on\n/dev/block/dm-1 6.0G 1.2G 4.8G 20% /data";
          } else if (command === "ps -A") {
            stdout = "USER PID PPID VSZ RSS WCHAN ADDR S NAME\nroot 1 0 1234 567 0 0 S init";
          } else if (command.includes("ip -f inet addr")) {
            stdout = "2: wlan0: <BROADCAST>\n    inet 192.168.1.20/24 brd 192.168.1.255 scope global wlan0";
          }
        }
        return {
          serial,
          ok: !fails,
          exitCode: fails ? 1 : 0,
          stdout,
          stderr: fails ? "Befehl fehlgeschlagen" : "",
          durationMs: 5,
          timedOut: false,
          ...(data.action === "screenshot" ? { dataUrl: "data:image/png;base64,AAAA" } : {}),
        };
      });
      return jsonResponse({ results });
    }
    if ((url.pathname === "/api/push" || url.pathname === "/api/install") && method === "POST") {
      const serials = (url.searchParams.get("serials") ?? "").split(",");
      return jsonResponse({
        results: serials.map((serial) => ({
          serial,
          ok: true,
          exitCode: 0,
          stdout: url.pathname === "/api/install" ? "Success" : "1 file pushed",
          stderr: "",
          durationMs: 4,
          timedOut: false,
        })),
      });
    }
    return jsonResponse({ error: "Nicht gefunden." }, 404);
  }) as typeof fetch;

  return { fetchImpl, calls, devices };
}

function makeServer(extra: AdbOrbitMcpOptions & { failOn?: string } = {}) {
  const { failOn, ...options } = extra;
  const fake = fakeAdbOrbit(failOn ? { failOn } : {});
  const server = createMcpServer({ baseUrl: "http://adborbit.test", fetchImpl: fake.fetchImpl, ...options });
  return { server, ...fake };
}

let nextId = 1;

async function rpc(server: ReturnType<typeof createMcpServer>, method: string, params?: unknown): Promise<JsonRpcResponse> {
  const res = await server.handle({ jsonrpc: "2.0", id: nextId++, method, params });
  return res as JsonRpcResponse;
}

interface ToolCallResponse {
  result?: { content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>; isError?: boolean };
  error?: { code: number; message: string };
}

async function callTool(
  server: ReturnType<typeof createMcpServer>,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolCallResponse> {
  const res = await rpc(server, "tools/call", { name, arguments: args });
  return res as ToolCallResponse;
}

function textOf(res: ToolCallResponse): string {
  return res.result?.content.find((c) => c.type === "text")?.text ?? "";
}

describe("MCP protocol", () => {
  test("initialize answers with protocol version, tools capability and server info", async () => {
    const { server } = makeServer();
    const res = await rpc(server, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    const result = res.result as { protocolVersion: string; capabilities: { tools: object }; serverInfo: { name: string } };
    expect(result.protocolVersion).toBe("2025-03-26");
    expect(result.capabilities.tools).toBeDefined();
    expect(result.serverInfo.name).toBe("AdbOrbit");
  });

  test("unknown protocol version falls back to a supported one", async () => {
    const { server } = makeServer();
    const res = await rpc(server, "initialize", { protocolVersion: "1999-01-01" });
    expect((res.result as { protocolVersion: string }).protocolVersion).toBe("2025-06-18");
  });

  test("notifications get no answer and ping answers with an empty object", async () => {
    const { server } = makeServer();
    expect(await server.handle({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
    const res = await rpc(server, "ping");
    expect(res.result).toEqual({});
  });

  test("tools/list lists every tool with an object schema", async () => {
    const { server } = makeServer();
    const res = await rpc(server, "tools/list");
    const tools = (res.result as { tools: Array<{ name: string; inputSchema: { type: string } }> }).tools;
    const names = tools.map((t) => t.name);
    expect(names).toEqual([
      "list_devices",
      "device_info",
      "shell",
      "list_packages",
      "package_action",
      "app_start",
      "app_stop",
      "app_clear_data",
      "app_details",
      "install_apk",
      "push_file",
      "pull_file",
      "screenshot",
      "logcat",
      "battery_info",
      "storage_info",
      "process_list",
      "network_info",
      "reboot",
      "wireless_adb",
      "scrcpy",
      "emulators",
      "profiles",
      "export_results",
      "wireless_pair",
      "run_sequence",
    ]);
    for (const tool of tools) expect(tool.inputSchema.type).toBe("object");
  });

  test("mcpOverview lists server data, protocol versions and every tool with a description", () => {
    const info = mcpOverview();
    expect(info.server).toEqual({ name: "AdbOrbit", version: "0.1.0" });
    expect(info.protocolVersions).toContain("2025-06-18");
    expect(info.tools).toHaveLength(26);
    expect(info.tools[0]).toMatchObject({ name: "list_devices" });
    expect(info.tools.every((t) => typeof t.description === "string" && t.description.length > 0)).toBe(true);
  });

  test("unknown tool returns a JSON-RPC error", async () => {
    const { server } = makeServer();
    const res = await callTool(server, "gibt-es-nicht");
    expect(res.error?.code).toBe(-32602);
  });

  test("unreachable AdbOrbit server gives a clear tool error", async () => {
    const server = createMcpServer({
      baseUrl: "http://adborbit.test",
      fetchImpl: (async () => {
        throw new TypeError("connect ECONNREFUSED");
      }) as unknown as typeof fetch,
    });
    const res = await callTool(server, "list_devices");
    expect(res.result?.isError).toBe(true);
    expect(textOf(res)).toContain("nicht erreichbar");
  });
});

describe("MCP device tools", () => {
  test("list_devices returns the device list", async () => {
    const { server } = makeServer();
    const res = await callTool(server, "list_devices");
    const data = JSON.parse(textOf(res));
    expect(data.devices.map((d: { serial: string }) => d.serial)).toEqual(["A", "B", "C"]);
  });

  test("shell without serials uses all connected devices", async () => {
    const { server, calls } = makeServer();
    const res = await callTool(server, "shell", { command: "echo hi" });
    const actionCall = calls.find((c) => c.path === "/api/action");
    expect(JSON.parse(String(actionCall?.body))).toEqual({ action: "shell", serials: ["A", "B"], params: { command: "echo hi" } });
    const data = JSON.parse(textOf(res));
    expect(data.results.map((r: { serial: string }) => r.serial)).toEqual(["A", "B"]);
  });

  test("shell with one serial controls only that device", async () => {
    const { server, calls } = makeServer();
    await callTool(server, "shell", { command: "id", serials: ["B"] });
    const actionCall = calls.find((c) => c.path === "/api/action");
    expect(JSON.parse(String(actionCall?.body)).serials).toEqual(["B"]);
  });

  test("empty serial list is rejected without a device call", async () => {
    const { server, calls } = makeServer();
    const res = await callTool(server, "shell", { command: "id", serials: [] });
    expect(res.result?.isError).toBe(true);
    expect(textOf(res)).toContain("leer");
    expect(calls.length).toBe(0);
  });

  test("package_action sends the package action to the chosen devices", async () => {
    const { server, calls } = makeServer();
    await callTool(server, "package_action", { op: "disable", pkg: "com.beispiel.an", serials: ["A"] });
    const actionCall = calls.find((c) => c.path === "/api/action");
    expect(JSON.parse(String(actionCall?.body))).toEqual({
      action: "package",
      serials: ["A"],
      params: { op: "disable", pkg: "com.beispiel.an" },
    });
  });

  test("list_packages filters by name and keeps installed/disabled status", async () => {
    const { server, calls } = makeServer();
    const res = await callTool(server, "list_packages", { serials: ["A"], filter: "aus" });
    expect(calls[0].path).toBe("/api/packages?serial=A");
    const data = JSON.parse(textOf(res));
    expect(data.devices).toHaveLength(1);
    expect(data.devices[0].packages).toEqual([{ name: "com.beispiel.aus", installed: true, disabled: true }]);
  });

  test("screenshot returns the PNG as image content", async () => {
    const { server } = makeServer();
    const res = await callTool(server, "screenshot", { serials: ["A"] });
    const image = res.result?.content.find((c) => c.type === "image");
    expect(image?.mimeType).toBe("image/png");
    expect(image?.data).toBe("AAAA");
    const data = JSON.parse(textOf(res));
    expect(data.results[0].hasImage).toBe(true);
    expect(data.results[0].dataUrl).toBeUndefined();
  });

  test("logcat, reboot and device_info pass their parameters", async () => {
    const { server, calls } = makeServer();
    await callTool(server, "logcat", { lines: 50, serials: ["A"] });
    await callTool(server, "reboot", { mode: "recovery", serials: ["A"] });
    await callTool(server, "device_info", { serials: ["B"] });
    const bodies = calls.filter((c) => c.path === "/api/action").map((c) => JSON.parse(String(c.body)));
    expect(bodies[0]).toEqual({ action: "logcat", serials: ["A"], params: { lines: 50 } });
    expect(bodies[1]).toEqual({ action: "reboot", serials: ["A"], params: { mode: "recovery" } });
    expect(bodies[2]).toEqual({ action: "info", serials: ["B"], params: {} });
  });

  test("wireless_adb connects by address without a device list", async () => {
    const { server, calls } = makeServer();
    const res = await callTool(server, "wireless_adb", { action: "connect", address: "192.168.1.50:5555" });
    const body = JSON.parse(String(calls[0].body));
    expect(body).toEqual({ action: "connect", serials: [], params: { address: "192.168.1.50:5555" } });
    expect(JSON.parse(textOf(res)).results[0].serial).toBe("192.168.1.50:5555");
  });
});

describe("MCP file uploads", () => {
  test("push_file uploads the bytes to the chosen devices and fills a default path", async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const { server, calls } = makeServer({ readFile: async () => bytes });
    const res = await callTool(server, "push_file", { localPath: "notiz.txt", remotePath: "/sdcard/Download/", serials: ["A", "B"] });
    expect(res.result?.isError).toBeUndefined();
    const pushCall = calls.find((c) => c.path.startsWith("/api/push"));
    expect(pushCall?.path).toBe("/api/push?serials=A%2CB&remote=%2Fsdcard%2FDownload%2Fnotiz.txt&name=notiz.txt");
    expect(Array.from(pushCall?.body as Uint8Array)).toEqual([1, 2, 3, 4]);
    const data = JSON.parse(textOf(res));
    expect(data.remote).toBe("/sdcard/Download/notiz.txt");
    expect(data.results.map((r: { serial: string }) => r.serial)).toEqual(["A", "B"]);
  });

  test("push_file without remotePath uses /sdcard/Download", async () => {
    const { server, calls } = makeServer({ readFile: async () => new Uint8Array([1]) });
    await callTool(server, "push_file", { localPath: "/tmp/notiz.txt", serials: ["A"] });
    const pushCall = calls.find((c) => c.path.startsWith("/api/push"));
    expect(pushCall?.path).toBe("/api/push?serials=A&remote=%2Fsdcard%2FDownload%2Fnotiz.txt&name=notiz.txt");
  });

  test("install_apk rejects a file that is not an APK", async () => {
    const { server } = makeServer({ readFile: async () => new Uint8Array([1]) });
    const res = await callTool(server, "install_apk", { localPath: "bild.png", serials: ["A"] });
    expect(res.result?.isError).toBe(true);
    expect(textOf(res)).toContain(".apk");
  });

  test("install_apk uploads the APK for the chosen devices", async () => {
    const { server, calls } = makeServer({ readFile: async () => new Uint8Array([9, 8, 7]) });
    const res = await callTool(server, "install_apk", { localPath: "/tmp/app.apk", serials: ["A", "B"] });
    expect(res.result?.isError).toBeUndefined();
    const installCall = calls.find((c) => c.path.startsWith("/api/install"));
    expect(installCall?.path).toBe("/api/install?serials=A%2CB&name=app.apk");
    expect(JSON.parse(textOf(res)).results.map((r: { serial: string }) => r.serial)).toEqual(["A", "B"]);
  });
});

describe("MCP run_sequence", () => {
  test("runs steps in order on all or single devices and stops on the first failed step", async () => {
    const { server, calls } = makeServer({ failOn: "fehler" });
    const res = await callTool(server, "run_sequence", {
      steps: [
        { action: "shell", params: { command: "echo eins" }, expect: { stdoutIncludes: "hallo" } },
        { action: "shell", params: { command: "befehl-fehler" }, expect: { exitCode: 0 } },
        { action: "shell", params: { command: "echo danach" } },
      ],
    });
    const data = JSON.parse(textOf(res));
    expect(res.result?.isError).toBe(true);
    expect(data.ok).toBe(false);
    expect(data.executedSteps).toBe(2);
    expect(data.skippedSteps).toBe(1);
    expect(data.stoppedAt).toBe(2);
    expect(data.steps[0].ok).toBe(true);
    expect(data.steps[0].results.map((r: { serial: string }) => r.serial)).toEqual(["A", "B"]);
    expect(data.steps[1].ok).toBe(false);
    expect(data.steps[1].results[0].expectationErrors[0]).toContain("Exit-Code 1 statt 0");
    const bodies = calls.filter((c) => c.path === "/api/action").map((c) => JSON.parse(String(c.body)));
    expect(bodies).toHaveLength(2);
    expect(bodies[1].params.command).toBe("befehl-fehler");
  });

  test("expect stdoutIncludes and stdoutNotIncludes are checked per device", async () => {
    const { server } = makeServer();
    const res = await callTool(server, "run_sequence", {
      serials: ["A"],
      steps: [
        { action: "shell", params: { command: "echo eins" }, expect: { stdoutIncludes: "hallo A", stdoutNotIncludes: "fehler" } },
        { action: "shell", params: { command: "echo eins" }, expect: { stdoutNotIncludes: "hallo" } },
      ],
      stopOnError: false,
    });
    const data = JSON.parse(textOf(res));
    expect(data.steps[0].ok).toBe(true);
    expect(data.steps[1].ok).toBe(false);
    expect(data.steps[1].results[0].expectationErrors[0]).toContain("Ausgabe enthält „hallo“");
    expect(data.executedSteps).toBe(2);
    expect(data.skippedSteps).toBe(0);
  });

  test("continueOnError lets the sequence go on after a failure", async () => {
    const { server } = makeServer({ failOn: "fehler" });
    const res = await callTool(server, "run_sequence", {
      steps: [
        { action: "shell", params: { command: "befehl-fehler" }, continueOnError: true },
        { action: "shell", params: { command: "echo weiter" }, serials: ["A"] },
      ],
    });
    const data = JSON.parse(textOf(res));
    expect(data.ok).toBe(false);
    expect(data.executedSteps).toBe(2);
    expect(data.steps[1].ok).toBe(true);
    expect(data.steps[1].results[0].serial).toBe("A");
    expect(data.stoppedAt).toBeNull();
  });

  test("wait, info, screenshot and connect work inside a sequence", async () => {
    const { server, calls } = makeServer();
    const res = await callTool(server, "run_sequence", {
      steps: [
        { action: "wait", params: { ms: 5 } },
        { action: "info", serials: ["A"] },
        { action: "screenshot", serials: ["B"] },
        { action: "connect", params: { address: "192.168.1.50:5555" } },
      ],
    });
    const data = JSON.parse(textOf(res));
    expect(data.ok).toBe(true);
    expect(data.steps[0]).toEqual({ step: 1, action: "wait", ok: true, waitedMs: 5 });
    expect(data.steps[2].results[0].hasImage).toBe(true);
    expect(data.steps[2].results[0].dataUrl).toBeUndefined();
    expect(data.steps[3].results[0].serial).toBe("192.168.1.50:5555");
    const bodies = calls.filter((c) => c.path === "/api/action").map((c) => JSON.parse(String(c.body)));
    expect(bodies[2]).toEqual({ action: "connect", serials: [], params: { address: "192.168.1.50:5555" } });
  });

  test("rejects an empty or unknown sequence step", async () => {
    const { server } = makeServer();
    const empty = await callTool(server, "run_sequence", { steps: [] });
    expect(empty.result?.isError).toBe(true);
    const unknown = await callTool(server, "run_sequence", { steps: [{ action: "formatieren" }] });
    expect(unknown.result?.isError).toBe(true);
    expect(textOf(unknown)).toContain("Unbekannte Aktion");
  });
});

describe("MCP console tracking", () => {
  test("shell sends console headers and finishes its console block with the result", async () => {
    const { server, calls } = makeServer();
    await callTool(server, "shell", { command: "echo größe", serials: ["A"] });
    const actionCall = calls.find((c) => c.path === "/api/action");
    const headers = actionCall?.headers ?? {};
    expect(headers["x-adborbit-origin"]).toBe("mcp");
    expect(headers["x-adborbit-op"]).toMatch(/^mcp-/);
    expect(decodeURIComponent(headers["x-adborbit-op-title"] ?? "")).toBe("MCP: Shell: echo größe");
    const finishCall = calls.find((c) => c.path === "/api/progress/finish");
    expect(JSON.parse(String(finishCall?.body))).toEqual({
      op: headers["x-adborbit-op"],
      ok: true,
      message: "Shell: echo größe: 1/1 OK",
    });
  });

  test("a failed device action finishes its console block as error", async () => {
    const { server, calls } = makeServer({ failOn: "kaputt" });
    const res = await callTool(server, "shell", { command: "echo kaputt", serials: ["A"] });
    expect(res.result?.isError).toBeUndefined();
    const finishCall = calls.find((c) => c.path === "/api/progress/finish");
    expect(JSON.parse(String(finishCall?.body))).toMatchObject({
      ok: false,
      message: "Shell: echo kaputt: 0/1 OK, 1 Fehler",
    });
  });

  test("an HTTP error still finishes the console block with the error text", async () => {
    const calls: Call[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push({
        path: url.pathname,
        method: init?.method ?? "GET",
        body: init?.body,
        headers: (init?.headers as Record<string, string>) ?? {},
      });
      if (url.pathname === "/api/action") return jsonResponse({ error: "Bitte einen Shell-Befehl eingeben." }, 400);
      return jsonResponse({ ok: true });
    }) as typeof fetch;
    const server = createMcpServer({ baseUrl: "http://adborbit.test", fetchImpl });
    const res = await callTool(server, "shell", { command: "x", serials: ["A"] });
    expect(res.result?.isError).toBe(true);
    const finishCall = calls.find((c) => c.path === "/api/progress/finish");
    expect(JSON.parse(String(finishCall?.body))).toMatchObject({
      ok: false,
      message: "Bitte einen Shell-Befehl eingeben.",
    });
  });

  test("run_sequence creates one console block per step with the step number", async () => {
    const { server, calls } = makeServer();
    await callTool(server, "run_sequence", {
      serials: ["A"],
      steps: [
        { action: "shell", params: { command: "echo eins" } },
        { action: "wait", params: { ms: 1000 } },
        { action: "info" },
      ],
    });
    const titles = calls
      .filter((c) => c.path === "/api/action")
      .map((c) => decodeURIComponent(c.headers["x-adborbit-op-title"] ?? ""));
    expect(titles).toEqual(["MCP-Ablauf 1/3: Shell: echo eins", "MCP-Ablauf 3/3: Info lesen"]);
    // The wait step gets its own block with origin mcp, progress text and final status.
    const startCall = calls.find((c) => c.path === "/api/progress/start");
    const startBody = JSON.parse(String(startCall?.body)) as { op: string; title: string; origin: string; percent: number; message: string };
    expect(startBody).toMatchObject({
      title: "MCP-Ablauf 2/3: Warten 1 s",
      origin: "mcp",
      percent: 0,
      message: "Warte 1 s …",
    });
    expect(startBody.op).toMatch(/^mcp-/);
    const finishes = calls
      .filter((c) => c.path === "/api/progress/finish")
      .map((c) => JSON.parse(String(c.body)) as { op: string; ok: boolean; message: string });
    expect(finishes.map((f) => [f.ok, f.message])).toEqual([
      [true, "Shell: echo eins: 1/1 OK"],
      [true, "Warten 1 s beendet."],
      [true, "Info lesen: 1/1 OK"],
    ]);
    // Wait block start and finish use the same op id, and all three blocks are distinct.
    expect(finishes[1].op).toBe(startBody.op);
    expect(new Set(finishes.map((f) => f.op)).size).toBe(3);
  });

  test("wait step formats milliseconds and decimal seconds in the console title", async () => {
    const { server, calls } = makeServer();
    await callTool(server, "run_sequence", {
      serials: ["A"],
      steps: [
        { action: "wait", params: { ms: 250 } },
        { action: "wait", params: { ms: 1500 } },
      ],
    });
    const titles = calls
      .filter((c) => c.path === "/api/progress/start")
      .map((c) => (JSON.parse(String(c.body)) as { title: string }).title);
    expect(titles).toEqual(["MCP-Ablauf 1/2: Warten 250 ms", "MCP-Ablauf 2/2: Warten 1,5 s"]);
    const finishes = calls
      .filter((c) => c.path === "/api/progress/finish")
      .map((c) => JSON.parse(String(c.body)) as { ok: boolean; message: string });
    expect(finishes.map((f) => [f.ok, f.message])).toEqual([
      [true, "Warten 250 ms beendet."],
      [true, "Warten 1,5 s beendet."],
    ]);
  });

  test("list_packages tracks each device load", async () => {
    const { server, calls } = makeServer();
    await callTool(server, "list_packages", { serials: ["A", "B"] });
    const packageCalls = calls.filter((c) => c.path.startsWith("/api/packages"));
    expect(packageCalls.map((c) => decodeURIComponent(c.headers["x-adborbit-op-title"] ?? ""))).toEqual([
      "MCP: Pakete laden: A",
      "MCP: Pakete laden: B",
    ]);
    const finishes = calls
      .filter((c) => c.path === "/api/progress/finish")
      .map((c) => JSON.parse(String(c.body)) as { ok: boolean; message: string });
    expect(finishes.map((f) => [f.ok, f.message])).toEqual([
      [true, "Pakete geladen: 2 Pakete auf A."],
      [true, "Pakete geladen: 2 Pakete auf B."],
    ]);
  });
});

describe("MCP extra tools", () => {
  test("scrcpy starts, lists, stops and handles all windows", async () => {
    const { server, calls } = makeServer();
    const start = await callTool(server, "scrcpy", { action: "start", serials: ["A"] });
    expect(JSON.parse(textOf(start)).results[0]).toMatchObject({ serial: "A", ok: true });
    const list = await callTool(server, "scrcpy", { action: "list" });
    expect(JSON.parse(textOf(list)).windows).toEqual([{ serial: "A", pid: 4321 }]);
    const all = await callTool(server, "scrcpy", { action: "start_all" });
    expect(JSON.parse(textOf(all)).results.map((r: { serial: string }) => r.serial)).toEqual(["A", "B"]);
    const stopAll = await callTool(server, "scrcpy", { action: "stop_all" });
    expect(JSON.parse(textOf(stopAll)).results).toHaveLength(2);
    const bodies = calls
      .filter((c) => c.path === "/api/action")
      .map((c) => JSON.parse(String(c.body)) as { action: string; serials: string[] });
    expect(bodies.map((b) => [b.action, b.serials])).toEqual([
      ["scrcpy-start", ["A"]],
      ["scrcpy-start-all", []],
      ["scrcpy-stop-all", []],
    ]);
    const titles = calls
      .filter((c) => c.path === "/api/action")
      .map((c) => decodeURIComponent(c.headers["x-adborbit-op-title"] ?? ""));
    expect(titles).toEqual(["MCP: scrcpy starten", "MCP: scrcpy starten (alle Geräte)", "MCP: scrcpy beenden (alle)"]);
  });

  test("emulators lists and forwards emulator actions", async () => {
    const { server, calls } = makeServer();
    const list = await callTool(server, "emulators", { action: "list" });
    expect(JSON.parse(textOf(list)).avds[0].name).toBe("Test_AVD");
    const create = await callTool(server, "emulators", {
      action: "create",
      name: "Test_AVD",
      package: "system-images;android-15;google_apis;x86_64",
      drive: "D:",
    });
    expect(JSON.parse(textOf(create))).toMatchObject({ action: "create", ok: true });
    await callTool(server, "emulators", { action: "install_tools" });
    const missing = await callTool(server, "emulators", { action: "start" });
    expect(missing.result?.isError).toBe(true);
    expect(textOf(missing)).toContain("name");
    const posts = calls.filter((c) => c.path.startsWith("/api/emulators/") && c.method === "POST");
    expect(posts.map((c) => c.path)).toEqual(["/api/emulators/create", "/api/emulators/tools"]);
    expect(JSON.parse(String(posts[0].body))).toEqual({
      name: "Test_AVD",
      package: "system-images;android-15;google_apis;x86_64",
      drive: "D:",
    });
  });

  test("profiles lists, saves, deletes and applies profiles", async () => {
    const { server, calls } = makeServer();
    const list = await callTool(server, "profiles", { action: "list" });
    expect(JSON.parse(textOf(list)).profiles[0].name).toBe("Standard");
    const save = await callTool(server, "profiles", { action: "save", name: "Neu", packages: [" com.a ", "", "com.b"] });
    expect(JSON.parse(textOf(save)).profile.packages).toEqual(["com.a", "com.b"]);
    const del = await callTool(server, "profiles", { action: "delete", id: "p1" });
    expect(JSON.parse(textOf(del)).profiles).toEqual([]);
    const apply = await callTool(server, "profiles", { action: "apply", id: "p1", mode: "disable", serials: ["A"] });
    expect(JSON.parse(textOf(apply)).results[0]).toMatchObject({ serial: "A", ok: true });
    const post = calls.find((c) => c.path === "/api/profiles" && c.method === "POST");
    expect(JSON.parse(String(post?.body))).toEqual({ name: "Neu", packages: ["com.a", "com.b"] });
    const delCall = calls.find((c) => c.method === "DELETE");
    expect(delCall?.path).toBe("/api/profiles/p1");
    const action = JSON.parse(String(calls.find((c) => c.path === "/api/action")?.body));
    expect(action).toEqual({ action: "profile", serials: ["A"], params: { id: "p1", mode: "disable" } });
    const finishes = calls
      .filter((c) => c.path === "/api/progress/finish")
      .map((c) => JSON.parse(String(c.body)) as { message: string });
    expect(finishes.map((f) => f.message)).toContain("Profil „Neu“ gespeichert.");
    expect(finishes.map((f) => f.message)).toContain("Profil gelöscht.");
  });

  test("export_results saves the exported file and returns its content", async () => {
    const written: Array<{ path: string; text: string }> = [];
    const { server, calls } = makeServer({
      writeFile: async (path, text) => {
        written.push({ path, text });
      },
    });
    const res = await callTool(server, "export_results", {
      format: "text",
      entries: [{ action: "Shell: echo hi", at: "2026-12-16T10:00:00.000Z", results: [{ serial: "A", ok: true, exitCode: 0, durationMs: 5, stdout: "hi", stderr: "" }] }],
    });
    const data = JSON.parse(textOf(res));
    expect(data).toMatchObject({ format: "text", filename: "adborbit-ergebnisse-20261216-120000.txt", bytes: 14, content: "Export Inhalt\n" });
    expect(data.savedPath.replace(/\\/g, "/")).toEndWith("/downloads/exports/adborbit-ergebnisse-20261216-120000.txt");
    expect(written).toEqual([{ path: data.savedPath, text: "Export Inhalt\n" }]);
    const exportCall = calls.find((c) => c.path === "/api/export");
    expect(JSON.parse(String(exportCall?.body))).toMatchObject({ format: "text" });
    expect(decodeURIComponent(exportCall?.headers["x-adborbit-op-title"] ?? "")).toBe("MCP: Export: TEXT");
    const finish = calls.find((c) => c.path === "/api/progress/finish");
    expect(JSON.parse(String(finish?.body))).toMatchObject({ ok: true, message: "Datei „adborbit-ergebnisse-20261216-120000.txt“ erstellt." });
    const bad = await callTool(server, "export_results", { entries: [] , format: "xml" });
    expect(bad.result?.isError).toBe(true);
  });

  test("wireless_pair starts, reads status and cancels QR pairing", async () => {
    const { server, calls } = makeServer();
    const none = await callTool(server, "wireless_pair", { action: "status" });
    expect(JSON.parse(textOf(none)).session).toBeNull();
    const start = await callTool(server, "wireless_pair", { action: "start" });
    const started = JSON.parse(textOf(start));
    expect(started.session).toMatchObject({ state: "waiting", payload: "WIFI:T:ADB;S:studio-test;P:geheim;;" });
    expect(started.note).toContain("Wireless-ADB");
    const status = await callTool(server, "wireless_pair", { action: "status" });
    expect(JSON.parse(textOf(status)).session.state).toBe("waiting");
    const cancel = await callTool(server, "wireless_pair", { action: "cancel" });
    expect(JSON.parse(textOf(cancel)).session).toMatchObject({ state: "cancelled", message: "Abgebrochen." });
    const postPaths = calls.filter((c) => c.method === "POST" && c.path.startsWith("/api/pair/")).map((c) => c.path);
    expect(postPaths).toEqual(["/api/pair/start", "/api/pair/cancel"]);
    const titles = calls
      .filter((c) => c.path.startsWith("/api/pair/") && c.headers["x-adborbit-op"])
      .map((c) => decodeURIComponent(c.headers["x-adborbit-op-title"] ?? ""));
    expect(titles).toEqual(["MCP: Wireless-ADB QR-Kopplung starten", "MCP: Wireless-ADB QR-Kopplung abbrechen"]);
  });
});

describe("MCP app tools", () => {
  test("app_start resolves the launcher activity and starts the app", async () => {
    const { server, calls } = makeServer();
    const res = await callTool(server, "app_start", { pkg: "com.beispiel.an", serials: ["A"] });
    const data = JSON.parse(textOf(res));
    expect(data.pkg).toBe("com.beispiel.an");
    expect(data.results[0]).toMatchObject({ serial: "A", ok: true });
    const action = JSON.parse(String(calls.find((c) => c.path === "/api/action")?.body));
    expect(action.action).toBe("shell");
    expect(action.serials).toEqual(["A"]);
    expect(action.params.command).toContain("resolve-activity");
    expect(action.params.command).toContain("am start -W");
    expect(decodeURIComponent(calls.find((c) => c.path === "/api/action")?.headers["x-adborbit-op-title"] ?? "")).toBe(
      "MCP: App starten: com.beispiel.an",
    );
    const finish = calls.find((c) => c.path === "/api/progress/finish");
    expect(JSON.parse(String(finish?.body))).toMatchObject({ ok: true, message: "App starten: com.beispiel.an: 1/1 OK" });
  });

  test("app_stop and app_clear_data send the right shell commands", async () => {
    const { server, calls } = makeServer();
    const stop = await callTool(server, "app_stop", { pkg: "com.beispiel.an", serials: ["A"] });
    expect(JSON.parse(textOf(stop)).results[0].ok).toBe(true);
    const clear = await callTool(server, "app_clear_data", { pkg: "com.beispiel.an", serials: ["B"] });
    expect(JSON.parse(textOf(clear)).results[0].ok).toBe(true);
    const bodies = calls
      .filter((c) => c.path === "/api/action")
      .map((c) => JSON.parse(String(c.body)) as { action: string; serials: string[]; params: { command: string } });
    expect(bodies[0]).toEqual({ action: "shell", serials: ["A"], params: { command: "am force-stop com.beispiel.an" } });
    expect(bodies[1]).toEqual({ action: "shell", serials: ["B"], params: { command: "pm clear com.beispiel.an" } });
    const titles = calls
      .filter((c) => c.path === "/api/action")
      .map((c) => decodeURIComponent(c.headers["x-adborbit-op-title"] ?? ""));
    expect(titles).toEqual(["MCP: App beenden: com.beispiel.an", "MCP: App-Daten löschen: com.beispiel.an"]);
  });

  test("app_details reads package details and rejects invalid package names", async () => {
    const { server, calls } = makeServer();
    const res = await callTool(server, "app_details", { pkg: "com.beispiel.an", serials: ["A"] });
    const data = JSON.parse(textOf(res));
    expect(data.results[0].stdout).toContain("versionName=1.2.3");
    expect(data.results[0].ok).toBe(true);
    const before = calls.length;
    const bad = await callTool(server, "app_start", { pkg: "com.foo; rm -rf /", serials: ["A"] });
    expect(bad.result?.isError).toBe(true);
    expect(calls.length).toBe(before);
    const finish = calls.filter((c) => c.path === "/api/progress/finish").pop();
    expect(JSON.parse(String(finish?.body))).toMatchObject({ ok: true, message: "App-Details: com.beispiel.an: 1/1 OK" });
  });

  test("a failed pm clear marks the result as error", async () => {
    const { server, calls } = makeServer({ failOn: "pm clear" });
    const res = await callTool(server, "app_clear_data", { pkg: "com.beispiel.an", serials: ["A"] });
    expect(res.result?.isError).toBeUndefined();
    const data = JSON.parse(textOf(res));
    expect(data.results[0].ok).toBe(false);
    expect(data.results[0].stderr).toBe("Befehl fehlgeschlagen");
    const finish = calls.find((c) => c.path === "/api/progress/finish");
    expect(JSON.parse(String(finish?.body))).toMatchObject({ ok: false, message: "App-Daten löschen: com.beispiel.an: 0/1 OK, 1 Fehler" });
  });
});

describe("MCP device info tools", () => {
  test("battery_info, storage_info, process_list and network_info run read-only shell commands", async () => {
    const { server, calls } = makeServer();
    const battery = await callTool(server, "battery_info", { serials: ["A"] });
    expect(JSON.parse(textOf(battery)).results[0]).toMatchObject({ serial: "A", ok: true });
    expect(JSON.parse(textOf(battery)).results[0].stdout).toContain("level: 80");
    const storage = await callTool(server, "storage_info", { serials: ["A"] });
    expect(JSON.parse(textOf(storage)).results[0].stdout).toContain("/data");
    const processes = await callTool(server, "process_list", { serials: ["A"] });
    expect(JSON.parse(textOf(processes)).results[0].stdout).toContain("init");
    const network = await callTool(server, "network_info");
    expect(JSON.parse(textOf(network)).results.map((r: { serial: string }) => r.serial)).toEqual(["A", "B"]);
    expect(JSON.parse(textOf(network)).results[0].stdout).toContain("inet 192.168.1.20/24");
    const actions = calls.filter((c) => c.path === "/api/action").map((c) => JSON.parse(String(c.body)));
    expect(actions.map((a) => [a.action, a.serials, a.params.command])).toEqual([
      ["shell", ["A"], "dumpsys battery"],
      ["shell", ["A"], "df -h /data /sdcard"],
      ["shell", ["A"], "ps -A"],
      [
        "shell",
        ["A", "B"],
        'ip -f inet addr show; echo "--- WLAN ---"; cmd wifi status 2>&1 || true',
      ],
    ]);
    const titles = calls
      .filter((c) => c.path === "/api/action")
      .map((c) => decodeURIComponent(c.headers["x-adborbit-op-title"] ?? ""));
    expect(titles).toEqual([
      "MCP: Batterie lesen",
      "MCP: Speicher lesen",
      "MCP: Prozesse lesen",
      "MCP: Netzwerk lesen",
    ]);
    const finishes = calls
      .filter((c) => c.path === "/api/progress/finish")
      .map((c) => (JSON.parse(String(c.body)) as { ok: boolean; message: string }));
    expect(finishes.map((f) => [f.ok, f.message])).toEqual([
      [true, "Batterie lesen: 1/1 OK"],
      [true, "Speicher lesen: 1/1 OK"],
      [true, "Prozesse lesen: 1/1 OK"],
      [true, "Netzwerk lesen: 2/2 OK"],
    ]);
  });
});
