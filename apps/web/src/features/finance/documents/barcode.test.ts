import * as C from "@sl/contracts";
import { describe, expect, it } from "vitest";
import { decodePaymentBarcodes, toGray, type GrayImage } from "./barcode";

const PATTERNS = ["00110", "10001", "01001", "11000", "00101", "10100", "01100", "00011", "10010", "01010"];
/** Boleto sintético válido (banco 341, ciclo novo do fator). */
function boletoBarcode(dueOn: string, cents: number): string {
  const days = (Date.parse(`${dueOn}T00:00:00Z`) - Date.parse("2025-02-22T00:00:00Z")) / 86_400_000;
  const body = `3419${String(1000 + days)}${String(cents).padStart(10, "0")}${"1357902468".repeat(3).slice(0, 25)}`;
  let sum = 0;
  let weight = 2;
  for (let i = body.length - 1; i >= 0; i -= 1) {
    sum += Number(body[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const dv = 11 - (sum % 11);
  return `${body.slice(0, 4)}${String(dv === 0 || dv >= 10 ? 1 : dv)}${body.slice(4)}`;
}
const CODE = boletoBarcode("2027-01-15", 120_000);
const accept = (code: string) => C.parsePaymentCode(code, "2026-12-22").ok;

/** As barras em módulos: 1 = escura. */
function modules(code: string): number[] {
  const out: number[] = [];
  const add = (dark: number, wide: string) => out.push(...Array<number>(wide === "1" ? 3 : 1).fill(dark));
  for (const dark of [1, 0, 1, 0]) add(dark, "0");
  for (let i = 0; i < code.length; i += 2)
    for (let k = 0; k < 5; k++) {
      add(1, PATTERNS[Number(code[i])]![k]!);
      add(0, PATTERNS[Number(code[i + 1])]![k]!);
    }
  add(1, "1");
  add(0, "0");
  add(1, "0");
  return out;
}

/** Desenha o código numa folha com ruído, borrado, com sombra e girado (graus). */
function photo(
  code: string,
  { scale = 3, angle = 0, blur = 1, shadow = 0, width = 1700, height = 900 } = {},
): GrayImage {
  const bars = modules(code);
  const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
  const barWidth = bars.length * scale;
  const barHeight = barWidth * 0.126;
  let seed = 7;
  const noise = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5) * 24;
  const at = (x: number, y: number) => {
    const [dx, dy] = [x - width / 2, y - height / 2];
    const u = dx * cos + dy * sin + barWidth / 2;
    const v = -dx * sin + dy * cos + barHeight / 2;
    return v >= 0 && v < barHeight && u >= 0 && u < barWidth && bars[Math.floor(u / scale)] ? 40 : 225;
  };
  const data = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let b = -blur; b <= blur; b++) sum += at(x + b, y);
      const light = 1 - shadow * (x / width);
      data[y * width + x] = (sum / (2 * blur + 1)) * light + noise();
    }
  return { data, width, height };
}

describe("código de barras do boleto na foto (ADR-0064)", () => {
  it.each([
    ["reta", {}],
    ["com sombra de um lado", { shadow: 0.55 }],
    ["torta", { angle: 5 }],
    ["torta para o outro lado", { angle: -9 }],
    ["de cabeça para baixo", { angle: 180 }],
    ["deitada", { angle: 90, width: 900, height: 1700 }],
    ["pequena", { scale: 2, blur: 0 }],
  ])("foto %s", (_name, options) => {
    expect(decodePaymentBarcodes(photo(CODE, options), accept)).toEqual([CODE]);
  });

  it("sem código, com o código cortado ou com o dígito errado: não inventa", () => {
    const blank = { data: new Uint8ClampedArray(600 * 400).fill(230), width: 600, height: 400 };
    expect(decodePaymentBarcodes(blank, accept)).toEqual([]);
    const whole = photo(CODE);
    const cut = new Uint8ClampedArray(whole.data);
    for (let y = 0; y < whole.height; y++) cut.fill(230, y * whole.width, y * whole.width + whole.width / 2);
    expect(decodePaymentBarcodes({ ...whole, data: cut }, accept)).toEqual([]);
    const wrong = `${CODE.slice(0, 43)}${String((Number(CODE[43]) + 1) % 10)}`;
    expect(decodePaymentBarcodes(photo(wrong), accept)).toEqual([]);
  });

  it("os pontos coloridos viram tons de cinza", () => {
    const gray = toGray(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255]), 2, 1);
    expect([gray.data[0]! > 250, gray.data[1]]).toEqual([true, 0]);
  });
});
