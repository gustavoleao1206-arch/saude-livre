// Referência: ADR-0064.
//
// Leitor do código de barras do boleto e da conta de consumo (Intercalado 2 de 5, 44 dígitos) numa imagem, sem biblioteca
// e sem serviço externo. Existe porque o `BarcodeDetector` do navegador falta no iPhone e em parte dos computadores.
// Percorre linhas da imagem em várias inclinações, acha as barras, e só devolve um código que duas linhas leram igual; o
// dígito verificador é conferido por quem chama (`parsePaymentCode`).

export interface GrayImage {
  /** Um byte por ponto: 0 = preto, 255 = branco. */
  readonly data: Uint8Array | Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
}

const DIGITS: Readonly<Record<string, string>> = {
  "00110": "0",
  "10001": "1",
  "01001": "2",
  "11000": "3",
  "00101": "4",
  "10100": "5",
  "01100": "6",
  "00011": "7",
  "10010": "8",
  "01010": "9",
};
const PAIRS = 22;
/** Início (4 estreitas) + 22 pares de 10 + fim (larga, estreita, estreita). */
const RUNS = 4 + PAIRS * 10 + 3;
/** Graus: a barra tem 13 mm de altura por 103 mm de largura, então uma linha a até uns 3° ainda cruza todas. */
const ANGLES = [0, -2, 2, -4, 4, -7, 7, -10, 10, -13, 13];

/** Tons de cinza a partir dos pontos do `canvas` (RGBA). */
export function toGray(rgba: Uint8ClampedArray, width: number, height: number): GrayImage {
  const data = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < data.length; i++, p += 4)
    data[i] = (rgba[p]! * 77 + rgba[p + 1]! * 150 + rgba[p + 2]! * 29) >> 8;
  return { data, width, height };
}

/** As larguras das faixas escuras e claras de uma linha, alternadas; `firstDark` diz qual é a primeira. */
function runsOf(line: Float32Array, half: number): { widths: number[]; firstDark: boolean } {
  const n = line.length;
  const sums = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) sums[i + 1] = sums[i]! + line[i]!;
  const level = (i: number) => {
    const from = Math.max(0, i - half);
    const to = Math.min(n, i + half + 1);
    // Um pouco abaixo da média: o papel liso não vira listras por causa do ruído.
    return (sums[to]! - sums[from]!) / (to - from) - 6;
  };
  const widths: number[] = [];
  let previous = line[0]! - level(0);
  const firstDark = previous < 0;
  let start = 0;
  for (let i = 1; i < n; i++) {
    const current = line[i]! - level(i);
    if (previous < 0 !== current < 0) {
      // A borda fica entre dois pontos: a fração evita que a barra estreita perca meio ponto.
      const at = i - 1 + previous / (previous - current);
      widths.push(at - start);
      start = at;
    }
    previous = current;
  }
  widths.push(n - 1 - start);
  return { widths, firstDark };
}

/** Cinco larguras (da mesma cor) → o dígito: exatamente duas largas, bem separadas das estreitas. */
function digitOf(w: readonly number[]): string | null {
  const sorted = [...w].sort((a, b) => b - a);
  if (sorted[2]! > sorted[1]! * 0.78) return null;
  const limit = (sorted[1]! + sorted[2]!) / 2;
  return DIGITS[w.map((x) => (x > limit ? "1" : "0")).join("")] ?? null;
}

/** Procura as 44 posições a partir de cada barra escura. */
function decodeRuns(widths: readonly number[], firstDark: boolean): string | null {
  for (let s = firstDark ? 0 : 1; s + RUNS <= widths.length; s += 2) {
    const narrow = (widths[s]! + widths[s + 1]! + widths[s + 2]! + widths[s + 3]!) / 4;
    if (narrow < 0.7) continue;
    // Quatro faixas parecidas no começo, com o branco da margem antes delas.
    let start = true;
    for (let k = 0; k < 4 && start; k++) start = widths[s + k]! < narrow * 1.7 && widths[s + k]! > narrow * 0.4;
    if (!start || (s > 0 && widths[s - 1]! < narrow * 3)) continue;
    let digits = "";
    for (let pair = 0; pair < PAIRS; pair++) {
      const at = s + 4 + pair * 10;
      const bars: number[] = [];
      const spaces: number[] = [];
      for (let k = 0; k < 10; k += 2) {
        bars.push(widths[at + k]!);
        spaces.push(widths[at + k + 1]!);
      }
      const a = digitOf(bars);
      const b = a === null ? null : digitOf(spaces);
      if (a === null || b === null) break;
      digits += a + b;
    }
    if (digits.length !== PAIRS * 2) continue;
    const end = s + 4 + PAIRS * 10;
    if (widths[end]! > widths[end + 1]! * 1.2 && widths[end]! > widths[end + 2]! * 1.2) return digits;
  }
  return null;
}

/** Um código por linha lida; `accept` confere o dígito verificador. */
export function decodePaymentBarcodes(image: GrayImage, accept: (code: string) => boolean): string[] {
  const { data, width, height } = image;
  const votes = new Map<string, number>();
  const found: string[] = [];
  const vote = (code: string | null) => {
    if (!code || !accept(code)) return;
    const n = (votes.get(code) ?? 0) + 1;
    votes.set(code, n);
    if (n === 2) found.push(code);
  };
  for (const quarter of [false, true]) {
    // Deitada: as linhas correm na vertical da imagem.
    const across = quarter ? height : width;
    const down = quarter ? width : height;
    const step = Math.max(4, Math.round(across / 220));
    const line = new Float32Array(across);
    for (const angle of ANGLES) {
      const slope = Math.tan((angle * Math.PI) / 180);
      for (let y0 = Math.floor(step / 2); y0 < down; y0 += step) {
        let inside = 0;
        for (let x = 0; x < across; x++) {
          const y = y0 + (x - across / 2) * slope;
          const top = Math.floor(y);
          if (top < 0 || top + 1 >= down) {
            line[x] = 255;
            continue;
          }
          inside++;
          const f = y - top;
          line[x] = quarter
            ? data[x * width + top]! * (1 - f) + data[x * width + top + 1]! * f
            : data[top * width + x]! * (1 - f) + data[(top + 1) * width + x]! * f;
        }
        if (inside < across / 3) continue;
        for (const half of [14, 32]) {
          const { widths, firstDark } = runsOf(line, half);
          if (widths.length < RUNS) continue;
          const lastDark = widths.length % 2 === 1 ? firstDark : !firstDark;
          vote(decodeRuns(widths, firstDark) ?? decodeRuns([...widths].reverse(), lastDark));
        }
      }
      if (found.length) return found;
    }
  }
  return found;
}
