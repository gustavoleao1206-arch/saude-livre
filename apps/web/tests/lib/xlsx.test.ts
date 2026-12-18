import { describe, expect, it } from "vitest";
import { buildXlsx, crc32 } from "@/lib/files/xlsx";
import { cellsOf, unzip } from "../reports/unzip";

describe("planilha do Excel sem biblioteca", () => {
  it("o CRC é o do padrão", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });

  it("monta as abas com título, cabeçalho, tipos e total", () => {
    const files = unzip(
      buildXlsx([
        {
          name: "Resumo",
          intro: ["Título", "Posição em 31/12/2026"],
          columns: [
            { header: "CST", width: 10 },
            { header: "Doses", width: 8, type: "integer" },
            { header: "Valor", width: 12, type: "money" },
            { header: "Validade", width: 12, type: "date" },
          ],
          rows: [
            ["06", 10, "1250.50", "2026-12-31"],
            ["=1+1", null, null, null],
          ],
          total: ["Total", 10, "1250.50", null],
        },
        { name: "Vazia & cia", columns: [{ header: "A", width: 5 }], rows: [] },
      ]),
    );
    expect([...files.keys()]).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/workbook.xml",
      "xl/_rels/workbook.xml.rels",
      "xl/styles.xml",
      "xl/worksheets/sheet1.xml",
      "xl/worksheets/sheet2.xml",
    ]);
    expect(files.get("xl/workbook.xml")).toContain('name="Vazia &amp; cia"');
    const sheet = files.get("xl/worksheets/sheet1.xml")!;
    expect(cellsOf(sheet)).toEqual({
      A1: "Título",
      A2: "Posição em 31/12/2026",
      A4: "CST",
      B4: "Doses",
      C4: "Valor",
      D4: "Validade",
      A5: "06",
      B5: "10",
      C5: "1250.50",
      // 31/12/2026 no calendário do Excel.
      D5: "46387",
      A6: "=1+1",
      A7: "Total",
      B7: "10",
      C7: "1250.50",
    });
    // O texto é texto (sem fórmula), e o filtro pega o cabeçalho e as linhas, sem o total.
    expect(sheet).not.toContain("<f>");
    expect(sheet).toContain('<autoFilter ref="A4:D6"/>');
    expect(files.get("xl/worksheets/sheet2.xml")).not.toContain("autoFilter");
  });

  it("tira o caractere de controle que impede o Excel de abrir, e passa da coluna Z", () => {
    const columns = Array.from({ length: 28 }, (_, i) => ({ header: `C${String(i)}`, width: 5 }));
    const files = unzip(buildXlsx([{ name: "A", columns, rows: [columns.map(() => 'a\u0001<b>&"c"')] }]));
    const cells = cellsOf(files.get("xl/worksheets/sheet1.xml")!);
    expect(cells.AB1).toBe("C27");
    expect(cells.AB2).toBe('a<b>&"c"');
  });
});
