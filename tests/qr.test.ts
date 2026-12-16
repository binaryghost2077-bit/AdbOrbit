import { describe, expect, test } from "bun:test";
import { qrMatrix, qrSvg, qrVersionFor } from "../src/qr";

function finderOk(m: boolean[][], ox: number, oy: number): boolean {
  for (let dy = 0; dy < 7; dy++) {
    for (let dx = 0; dx < 7; dx++) {
      const d = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
      const expected = d !== 2;
      if (m[oy + dy][ox + dx] !== expected) return false;
    }
  }
  return true;
}

describe("qr", () => {
  test("picks the smallest version that fits the text", () => {
    expect(qrVersionFor("hello")).toBe(1);
    expect(qrVersionFor("WIFI:T:ADB;S:studio-AbCdEf1234;P:a1B2c3D4e5F6;;")).toBe(3);
    expect(qrVersionFor("x".repeat(150))).toBe(7);
    expect(qrMatrix("hello").length).toBe(21);
    expect(qrMatrix("WIFI:T:ADB;S:studio-AbCdEf1234;P:a1B2c3D4e5F6;;").length).toBe(29);
  });

  test("has finder patterns in three corners and the dark module", () => {
    const m = qrMatrix("WIFI:T:ADB;S:studio-AbCdEf1234;P:a1B2c3D4e5F6;;");
    const n = m.length;
    expect(finderOk(m, 0, 0)).toBe(true);
    expect(finderOk(m, n - 7, 0)).toBe(true);
    expect(finderOk(m, 0, n - 7)).toBe(true);
    // Dark module just above the bottom-left finder area (x=8, y=n-8).
    expect(m[n - 8][8]).toBe(true);
    // Timing pattern alternates.
    for (let i = 8; i < n - 8; i++) {
      expect(m[6][i]).toBe(i % 2 === 0);
      expect(m[i][6]).toBe(i % 2 === 0);
    }
  });

  test("is deterministic and rejects text that is too long", () => {
    expect(qrMatrix("abc")).toEqual(qrMatrix("abc"));
    expect(() => qrVersionFor("x".repeat(272))).toThrow("zu lang");
  });

  test("renders an SVG with quiet zone", () => {
    const svg = qrSvg("hello");
    expect(svg).toContain("<svg");
    expect(svg).toContain('viewBox="0 0 29 29"');
    expect(svg).toContain('fill="#000000"');
  });
});
