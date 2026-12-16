import { describe, expect, test } from "bun:test";
import { bootProgress } from "../src/device";

describe("bootProgress", () => {
  test("shows progress for an offline emulator and stops at 50 %", () => {
    expect(bootProgress("emulator-5554", "offline", null, 1000, 1000)).toEqual({ booting: true, percent: 8 });
    expect(bootProgress("emulator-5554", "offline", null, 1000, 21000)).toEqual({ booting: true, percent: 29 });
    expect(bootProgress("emulator-5554", "offline", null, 1000, 1000000)).toEqual({ booting: true, percent: 50 });
  });

  test("shows progress after adb sees the emulator until Android is booted", () => {
    expect(bootProgress("emulator-5554", "device", false, 1000, 1000)).toEqual({ booting: true, percent: 55 });
    expect(bootProgress("emulator-5554", "device", false, 1000, 18500)).toEqual({ booting: true, percent: 75 });
    expect(bootProgress("emulator-5554", "device", false, 1000, 1000000)).toEqual({ booting: true, percent: 95 });
    expect(bootProgress("emulator-5554", "device", true, 1000, 1000000)).toEqual({ booting: false, percent: null });
  });

  test("keeps showing progress when getprop fails during boot", () => {
    expect(bootProgress("emulator-5556", "device", null, 1000, 1000)).toEqual({ booting: true, percent: 55 });
  });

  test("ignores real devices and non-boot states", () => {
    expect(bootProgress("R58MC3KL5XH", "device", false, 1000, 5000)).toEqual({ booting: false, percent: null });
    expect(bootProgress("emulator-5554", "recovery", false, 1000, 5000)).toEqual({ booting: false, percent: null });
    expect(bootProgress("emulator-5554", "bootloader", false, 1000, 5000)).toEqual({ booting: false, percent: null });
  });
});
