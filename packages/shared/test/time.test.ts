import { describe, expect, it } from "vitest";
import { isValidDay, localDayRangeUtc, startOfLocalDayUtc } from "../src/time";

describe("períodos no fuso da organização", () => {
  it("meia-noite em São Paulo é 03:00 UTC", () => {
    expect(startOfLocalDayUtc("2026-12-01", "America/Sao_Paulo").toISOString()).toBe("2026-12-01T03:00:00.000Z");
  });

  it("período [início, fim) cobre o último dia inteiro", () => {
    const { start, end } = localDayRangeUtc("2026-12-01", "2026-12-07", "America/Sao_Paulo");
    expect(start.toISOString()).toBe("2026-12-01T03:00:00.000Z");
    expect(end.toISOString()).toBe("2026-12-08T03:00:00.000Z");
  });

  it("respeita outros fusos e virada de ano", () => {
    expect(startOfLocalDayUtc("2027-01-01", "America/Manaus").toISOString()).toBe("2027-01-01T04:00:00.000Z");
    expect(startOfLocalDayUtc("2026-07-01", "Europe/Lisbon").toISOString()).toBe("2026-06-30T23:00:00.000Z");
  });

  it("valida datas", () => {
    expect(isValidDay("2026-02-29")).toBe(false);
    expect(isValidDay("2028-02-29")).toBe(true);
    expect(isValidDay("2026-1-01")).toBe(false);
    expect(() => localDayRangeUtc("2026-12-10", "2026-12-01", "America/Sao_Paulo")).toThrow();
  });
});

describe("horário local", () => {
  it("08:00 em São Paulo é 11:00 UTC e partes locais batem", async () => {
    const { localTimeToUtc, localParts } = await import("../src/time");
    const d = localTimeToUtc("2026-12-01", 8, 0, "America/Sao_Paulo");
    expect(d.toISOString()).toBe("2026-12-01T11:00:00.000Z");
    expect(localParts(d, "America/Sao_Paulo")).toEqual({ day: "2026-12-01", isoWeekday: 2, time: "08:00" });
    expect(localParts(new Date("2026-12-07T02:30:00Z"), "America/Sao_Paulo")).toEqual({ day: "2026-12-06", isoWeekday: 7, time: "23:30" });
  });
});
