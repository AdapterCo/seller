import { describe, expect, it } from "vitest";
import { csvCell, csvDecimal, toCsv } from "../src/csv";
import { daysBetweenInclusive, eachDay, formatLocalDateTime, todayIn } from "../src/time";

describe("csv", () => {
  it("escapa fórmulas, separador e aspas; BOM e CRLF", () => {
    expect(csvCell("=1+1")).toBe("'=1+1");
    expect(csvCell("a;b")).toBe('"a;b"');
    expect(csvCell(null)).toBe("");
    expect(toCsv([["a", 1], ["b", null]])).toBe("\uFEFFa;1\r\nb;\r\n");
    expect(csvDecimal("1234.50")).toBe("1234,50");
  });
});

describe("datas locais", () => {
  it("formata no fuso e enumera dias", () => {
    expect(formatLocalDateTime(new Date("2026-12-01T02:59:00Z"), "America/Sao_Paulo")).toBe("30/11/2026 23:59");
    expect(todayIn("America/Sao_Paulo", new Date("2026-12-01T02:59:00Z"))).toBe("2026-11-30");
    expect(eachDay("2026-02-27", "2026-03-01")).toEqual(["2026-02-27", "2026-02-28", "2026-03-01"]);
    expect(daysBetweenInclusive("2026-01-01", "2026-12-31")).toBe(365);
  });
});
