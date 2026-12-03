import { describe, expect, it } from "vitest";
import { describeRule } from "../features/schedules/rule";
import { formatMoneyList, localDay, moneyVariation, variation } from "./format";
import { batchStatus } from "./status";

describe("formatação", () => {
  it("não soma moedas diferentes", () => {
    expect(formatMoneyList([{ currency: "BRL", amount: "10.00" }, { currency: "USD", amount: "1.00" }]).replace(/\s/g, " ")).toBe("R$ 10,00 + US$ 1,00");
  });
  it("só mostra variação com base comparável", () => {
    expect(variation(15, 10)).toBe(50);
    expect(variation(5, 0)).toBeNull();
    expect(moneyVariation([{ currency: "BRL", amount: "5" }], [{ currency: "USD", amount: "5" }])).toBeNull();
    expect(moneyVariation([], [{ currency: "BRL", amount: "5" }])).toBe(-100);
  });
  it("usa o dia do fuso da organização", () => {
    const now = new Date("2026-03-01T02:00:00Z");
    expect(localDay(0, "America/Sao_Paulo", now)).toBe("2026-02-28");
    expect(localDay(-28, "America/Sao_Paulo", now)).toBe("2026-01-31");
  });
  it("descreve a regra do agendamento", () => {
    expect(describeRule([1, 2, 3, 4, 5], ["18:00", "08:00"], "America/Sao_Paulo")).toBe("Segunda a sexta às 08:00 e 18:00, horário de Brasília.");
    expect(describeRule([1, 3], ["08:00"], "America/Manaus")).toBe("Segunda e quarta às 08:00, fuso America/Manaus.");
    expect(describeRule([1, 2, 3, 4, 5, 6, 7], ["08:00"], "America/Sao_Paulo")).toMatch(/^Todos os dias/);
  });
  it("estado novo do servidor não vira sucesso", () => {
    expect(batchStatus("NOVO_ESTADO")).toMatchObject({ label: "Estado desconhecido", tone: "neutral" });
  });
});
