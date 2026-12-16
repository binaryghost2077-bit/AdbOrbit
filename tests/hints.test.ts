import { describe, expect, test } from "bun:test";
import { hintFor, isConnectFailure } from "../src/hints";

const failed = (stderr: string, stdout = "", timedOut = false) => ({ ok: false, stderr, stdout, timedOut });

describe("hintFor", () => {
  test("unauthorized device", () => {
    expect(hintFor(failed("adb: device unauthorized."))).toContain("nicht autorisiert");
    expect(hintFor(failed("error: device still authorizing"))).toContain("nicht autorisiert");
  });

  test("lost connection", () => {
    expect(hintFor(failed("error: closed"))).toContain("Verbindung zum Gerät wurde getrennt");
    expect(hintFor(failed("adb: closed"))).toContain("Verbindung zum Gerät wurde getrennt");
    // The word "closed" alone in some other output is not a lost connection.
    expect(hintFor(failed("something was closed before"))).toBeNull();
  });

  test("offline device", () => {
    expect(hintFor(failed("adb: device offline"))).toContain("offline");
  });

  test("no space left", () => {
    expect(hintFor(failed("adb: failed to install app.apk: Failure [INSTALL_FAILED_INSUFFICIENT_STORAGE]"))).toContain(
      "Zu wenig Speicher",
    );
    expect(hintFor(failed("", "cp: /sdcard/x: No space left on device"))).toContain("Zu wenig Speicher");
  });

  test("signature conflict", () => {
    expect(hintFor(failed("Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: Package com.a signatures do not match]"))).toContain(
      "Signaturkonflikt",
    );
    expect(hintFor(failed("INSTALL_PARSE_FAILED_INCONSISTENT_CERTIFICATES"))).toContain("Signaturkonflikt");
  });

  test("downgrade and already installed", () => {
    expect(hintFor(failed("Failure [INSTALL_FAILED_VERSION_DOWNGRADE]"))).toContain("neuer als die APK");
    expect(hintFor(failed("Failure [INSTALL_FAILED_ALREADY_EXISTS]"))).toContain("schon installiert");
  });

  test("system app cannot be removed without root", () => {
    expect(hintFor(failed("com.x: Failure [only root can delete system app for a particular user]"))).toContain("Deaktivieren");
  });

  test("no device and daemon problems", () => {
    expect(hintFor(failed("adb: no devices/emulators found"))).toContain("Kein Gerät gefunden");
    expect(hintFor(failed("adb: device 'abc' not found"))).toContain("Kein Gerät gefunden");
    expect(hintFor(failed("error: cannot connect to daemon"))).toContain("adb-Dienst");
  });

  test("scrcpy problems", () => {
    expect(hintFor(failed("ERROR: Could not find any ADB device"))).toContain("scrcpy findet kein Gerät");
    expect(hintFor(failed("", "scrcpy konnte nicht gestartet werden.\nscrcpy wurde nicht gefunden."))).toContain("SCRCPY_PATH");
  });

  test("failed wireless connection", () => {
    expect(hintFor(failed("failed to connect to '192.168.1.50:5555': Connection refused"))).toContain("Verbindung fehlgeschlagen");
    expect(hintFor(failed("unable to connect to 192.168.1.50:5555"))).toContain("Verbindung fehlgeschlagen");
    expect(hintFor(failed("", "cannot connect to 127.0.0.1:1: Es konnte keine Verbindung hergestellt werden"))).toContain(
      "Verbindung fehlgeschlagen",
    );
    expect(hintFor(failed("error: no such device '192.168.200.200:5555'"))).toContain("nicht verbunden");
  });

  test("timeout wins over text", () => {
    expect(hintFor({ ok: false, timedOut: true, stderr: "" })).toContain("Zeitüberschreitung");
  });

  test("isConnectFailure finds errors that adb prints with exit code 0", () => {
    expect(isConnectFailure("cannot connect to 127.0.0.1:1: Connection refused\n")).toBe(true);
    expect(isConnectFailure("failed to connect to '192.168.1.50:5555': Connection refused")).toBe(true);
    expect(isConnectFailure("unable to connect to 192.168.1.50:5555")).toBe(true);
    expect(isConnectFailure("error: no such device '192.168.200.200:5555'")).toBe(true);
    expect(isConnectFailure("connected to 192.168.1.50:5555")).toBe(false);
    expect(isConnectFailure("disconnected 192.168.1.50:5555")).toBe(false);
    expect(isConnectFailure("")).toBe(false);
  });

  test("success and unknown errors give no hint", () => {
    expect(hintFor({ ok: true, stderr: "warning: something" })).toBeNull();
    expect(hintFor(failed("irgendein unbekannter Fehler"))).toBeNull();
  });
});
