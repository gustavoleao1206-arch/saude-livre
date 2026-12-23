import { spawn } from 'node:child_process';
import { Injectable, Logger } from '@nestjs/common';
import type { DocumentPage, DocumentWord } from './document-layout.js';

/**
 * Reconhecimento de texto de fotos e páginas escaneadas (ADR-0064), no próprio servidor, sem custo por uso e sem mandar o
 * documento para fora: o Tesseract, um programa do sistema. Desligado por padrão (`DOCUMENT_OCR=disabled`); para ligar, a
 * imagem do servidor precisa ter o programa (`INSTALL_OCR=true` na montagem) e a variável `DOCUMENT_OCR=tesseract`.
 *
 * O arquivo entra pela entrada padrão e o resultado volta pela saída padrão: nada toca o disco nem o log. Uma leitura por
 * vez, com prazo: o servidor atende outras telas ao mesmo tempo.
 */
export type OcrFailure = 'disabled' | 'unavailable' | 'timeout';
export type OcrResult =
  { readonly ok: true; readonly page: DocumentPage } | { readonly ok: false; readonly reason: OcrFailure };

export interface OcrProcess {
  readonly command: string;
  readonly args: readonly string[];
}

const TESSERACT: OcrProcess = {
  command: 'tesseract',
  // `psm 1`: acha a orientação da página (deitada, de cabeça para baixo) antes de ler.
  args: ['stdin', 'stdout', '-l', 'por', '--oem', '1', '--psm', '1', 'tsv'],
};
const MAX_OUTPUT = 8 * 1024 * 1024;
/** Quantas leituras podem esperar a vez; acima disso, a pessoa recebe o aviso na hora. */
const MAX_WAITING = 4;

@Injectable()
export class DocumentOcr {
  private readonly logger = new Logger(DocumentOcr.name);
  private queue: Promise<unknown> = Promise.resolve();
  private waiting = 0;

  constructor(
    readonly enabled: boolean,
    private readonly process: OcrProcess = TESSERACT,
  ) {}

  /** Lê uma imagem (JPEG, PNG, WebP, PNM ou TIFF) até `deadline` (milissegundos do relógio). Nunca lança erro. */
  async read(image: Buffer, deadline: number, places = false): Promise<OcrResult> {
    if (!this.enabled) return { ok: false, reason: 'disabled' };
    if (this.waiting >= MAX_WAITING) return { ok: false, reason: 'timeout' };
    this.waiting++;
    const turn = this.queue.then(() => this.run(image, deadline, places));
    this.queue = turn.catch(() => undefined);
    try {
      return await turn;
    } finally {
      this.waiting--;
    }
  }

  private run(image: Buffer, deadline: number, places: boolean): Promise<OcrResult> {
    const left = deadline - Date.now();
    if (left < 500) return Promise.resolve({ ok: false, reason: 'timeout' });
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result: OcrResult): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      const child = spawn(this.process.command, [...this.process.args], {
        stdio: ['pipe', 'pipe', 'ignore'],
        // Um núcleo por leitura: o site e a API dividem a mesma máquina.
        env: { PATH: process.env.PATH, OMP_THREAD_LIMIT: '1' },
      });
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        finish({ ok: false, reason: 'timeout' });
      }, left);
      const chunks: Buffer[] = [];
      let size = 0;
      child.stdout.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_OUTPUT) child.kill('SIGKILL');
        else chunks.push(chunk);
      });
      child.on('error', () => {
        // Só o motivo, nunca o documento.
        this.logger.error('O reconhecimento de texto está ligado, mas o programa não abriu (falta instalar?)');
        finish({ ok: false, reason: 'unavailable' });
      });
      child.on('close', (code) => {
        if (code === 0) finish({ ok: true, page: parseTsv(Buffer.concat(chunks).toString('utf8'), places) });
        else finish({ ok: false, reason: 'unavailable' });
      });
      // O programa pode fechar a entrada antes do fim (imagem que ele não abre): o `close` acima responde.
      child.stdin.on('error', () => undefined);
      child.stdin.end(image);
    });
  }
}

interface OcrWord {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly confidence: number;
}

/**
 * A saída em tabela do Tesseract: só as palavras (nível 5), com a caixa e a certeza. As caixas vêm na posição da imagem
 * original; numa foto torta ou deitada, a direção das próprias linhas diz quanto girar para o rótulo ficar alinhado ao valor.
 * Com `places`, cada palavra leva também a caixa na imagem como ela é, para destacar o trecho na página.
 */
export function parseTsv(tsv: string, places = false): DocumentPage {
  const lines = new Map<string, OcrWord[]>();
  for (const row of tsv.split('\n').slice(1)) {
    const cells = row.split('\t');
    if (cells[0] !== '5' || cells.length < 12) continue;
    const [left, top, width, height, confidence] = cells.slice(6, 11).map(Number) as [
      number,
      number,
      number,
      number,
      number,
    ];
    const text = cells[11]!.trim();
    if (text === '' || !(confidence >= 0)) continue;
    const key = cells.slice(1, 5).join('.');
    const line = lines.get(key) ?? [];
    line.push({ text, x: left + width / 2, y: top + height / 2, width, height, confidence });
    lines.set(key, line);
  }
  const angle = readingAngle([...lines.values()]);
  // Quartos de volta (foto deitada) trocam largura e altura; o que sobra é a inclinação da mão.
  const quarter = Math.round(angle / (Math.PI / 2));
  const tilt = Math.abs(angle - quarter * (Math.PI / 2));
  const [cos, sin] = [Math.cos(tilt), Math.sin(tilt)];
  const shrink = cos * cos - sin * sin;
  const words: DocumentWord[] = [...lines.values()].flat().map((w) => {
    const [width, height] = quarter % 2 === 0 ? [w.width, w.height] : [w.height, w.width];
    // A caixa reta em volta da palavra torta é maior que a palavra: volta ao tamanho dela.
    const long = shrink > 0.3 ? Math.max(1, (width * cos - height * sin) / shrink) : width;
    const tall = shrink > 0.3 ? Math.max(1, (height * cos - width * sin) / shrink) : height;
    const x = w.x * Math.cos(angle) + w.y * Math.sin(angle);
    const y = w.y * Math.cos(angle) - w.x * Math.sin(angle);
    return {
      text: w.text,
      x0: x - long / 2,
      x1: x + long / 2,
      top: y - tall / 2,
      bottom: y + tall / 2,
      confidence: w.confidence,
      ...(places ? { at: { x: w.x - w.width / 2, y: w.y - w.height / 2, w: w.width, h: w.height } } : {}),
    };
  });
  return { words };
}

/** Para onde as linhas correm, em radianos (0 = da esquerda para a direita); as mais longas pesam mais. */
function readingAngle(lines: readonly (readonly OcrWord[])[]): number {
  const directions = lines
    .filter((line) => line.length > 1)
    .map((line) => {
      const [first, last] = [line[0]!, line.at(-1)!];
      return { x: last.x - first.x, y: last.y - first.y };
    })
    .map((d) => ({ angle: Math.atan2(d.y, d.x), length: Math.hypot(d.x, d.y) }));
  if (directions.length === 0) return 0;
  // Primeiro o quarto de volta com mais texto; depois, a mediana da inclinação dentro dele.
  const quarters = [0, 1, 2, 3].map((q) => {
    const center = (q * Math.PI) / 2;
    const near = directions
      .map((d) => ({ ...d, off: Math.atan2(Math.sin(d.angle - center), Math.cos(d.angle - center)) }))
      .filter((d) => Math.abs(d.off) <= Math.PI / 4);
    return { center, near, total: near.reduce((sum, d) => sum + d.length, 0) };
  });
  const best = quarters.reduce((a, b) => (b.total > a.total ? b : a));
  const sorted = [...best.near].sort((a, b) => a.off - b.off);
  let half = best.total / 2;
  const median = sorted.find((d) => (half -= d.length) <= 0)?.off ?? 0;
  return best.center + median;
}
