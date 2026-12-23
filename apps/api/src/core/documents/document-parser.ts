import { Worker } from 'node:worker_threads';
import { Injectable, Logger } from '@nestjs/common';
import type { BoletoSlip, NumberedPage } from './boleto-fields.js';
import type { DocumentPage } from './document-layout.js';
import type { ContractReading } from './contract-reading.js';
import type { ContractPage } from './contract-text.js';
import type { ContractSummary, FieldOptions, FieldsReading, ParserJob, PdfSummary } from './document-parser.worker.js';
import type { PlacedImage } from './pdf-layout.js';

export interface ParserLimits {
  /** Tempo de cada passo (abrir o arquivo; ligar os rótulos aos valores). */
  readonly stepMs: number;
  readonly heapMb: number;
}
const LIMITS: ParserLimits = { stepMs: 10_000, heapMb: 192 };
/** Quantos documentos podem esperar a vez; acima disso, a leitura desiste na hora. */
const MAX_WAITING = 8;

/** Nos testes o código roda do `.ts`, e os imports terminam em `.js`: a thread precisa do mesmo atalho do Vitest. */
const FROM_SOURCE = import.meta.url.endsWith('.ts');
const SOURCE_IMPORTS = `import { registerHooks } from 'node:module';
registerHooks({ resolve(name, context, next) {
  try { return next(name, context); } catch (error) {
    if (name.startsWith('.') && name.endsWith('.js')) return next(name.slice(0, -3) + '.ts', context);
    throw error;
  }
} });`;

/**
 * Abre os documentos numa thread à parte, com limite de tempo e de memória (ADR-0064): um arquivo malicioso ou quebrado derruba só a
 * própria leitura. Um passo por vez, para a leitura nunca disputar a máquina com o atendimento.
 */
@Injectable()
export class DocumentParser {
  private readonly logger = new Logger(DocumentParser.name);
  private queue: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  private readonly limits: ParserLimits;

  constructor(limits: Partial<ParserLimits> = {}) {
    this.limits = { ...LIMITS, ...limits };
  }

  /** Uma leitura: a mesma thread abre o arquivo e, depois, liga os campos. Quem abre fecha. */
  open(deadline: number): DocumentParsing {
    const worker = new Worker(new URL(`./document-parser.worker.${FROM_SOURCE ? 'ts' : 'js'}`, import.meta.url), {
      resourceLimits: { maxOldGenerationSizeMb: this.limits.heapMb, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
      ...(FROM_SOURCE
        ? { execArgv: ['--import', `data:text/javascript,${encodeURIComponent(SOURCE_IMPORTS)}`] }
        : { execArgv: [] }),
      // O leitor não precisa de nenhuma variável do servidor.
      env: {},
    });
    worker.unref();
    // Sem ninguém esperando, a queda da thread não pode virar um erro solto na API.
    worker.on('error', () => undefined);
    return new DocumentParsing(worker, (job) => this.step(worker, job, deadline));
  }

  private async step(worker: Worker, job: ParserJob, deadline: number): Promise<unknown> {
    if (this.waiting >= MAX_WAITING) return null;
    this.waiting++;
    const turn = this.queue.then(() => this.run(worker, job, deadline));
    this.queue = turn;
    try {
      return await turn;
    } finally {
      this.waiting--;
    }
  }

  /** O resultado, ou nulo se o passo estourou o limite. Nunca lança erro nem registra o conteúdo. */
  private run(worker: Worker, job: ParserJob, deadline: number): Promise<unknown> {
    const left = Math.min(this.limits.stepMs, deadline - Date.now());
    if (left <= 0) return Promise.resolve(null);
    return new Promise((resolve) => {
      const finish = (result: unknown, reason?: string): void => {
        clearTimeout(timer);
        worker.off('message', onMessage).off('error', onError).off('exit', onExit);
        if (reason) {
          this.logger.warn(`A leitura de um documento foi interrompida (${reason})`);
          void worker.terminate();
        }
        resolve(result);
      };
      const onMessage = (result: unknown): void => finish(result);
      const onError = (error: Error & { code?: string }): void =>
        finish(null, error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'memória' : 'erro no arquivo');
      const onExit = (): void => finish(null, 'encerrada');
      const timer = setTimeout(() => finish(null, 'tempo'), left);
      worker.on('message', onMessage).on('error', onError).on('exit', onExit);
      worker.postMessage(job);
    });
  }
}

export class DocumentParsing {
  constructor(
    private readonly worker: Worker,
    private readonly step: (job: ParserJob) => Promise<unknown>,
  ) {}

  /** Abre o PDF. `images`: extrai a imagem das páginas escaneadas. Nulo: passou do limite. */
  pdf(bytes: Uint8Array, images: boolean): Promise<PdfSummary | null> {
    return this.step({ kind: 'pdf', bytes, images }) as Promise<PdfSummary | null>;
  }

  /** Os campos das páginas abertas, com as do reconhecimento de texto. Nulo: passou do limite. */
  fields(extra: readonly DocumentPage[], options: FieldOptions): Promise<FieldsReading | null> {
    return this.step({ kind: 'fields', extra, options }) as Promise<FieldsReading | null>;
  }

  /** (ADR-0071) Os boletos do arquivo aberto, com as páginas do reconhecimento de texto. Nulo: passou do limite. */
  boletos(extra: readonly NumberedPage[], options: FieldOptions): Promise<readonly BoletoSlip[] | null> {
    return this.step({ kind: 'boletos', extra, options }) as Promise<readonly BoletoSlip[] | null>;
  }

  /** (ADR-0067) Abre um contrato: o que há em cada página, com o texto guardado na thread. */
  contract(bytes: Uint8Array, maxPages: number): Promise<ContractSummary | null> {
    return this.step({ kind: 'contract', bytes, maxPages }) as Promise<ContractSummary | null>;
  }

  /** As imagens de uma página escaneada do contrato aberto. */
  contractImage(page: number, maxPages: number): Promise<readonly PlacedImage[] | null> {
    return this.step({ kind: 'contract-image', page, maxPages }) as Promise<readonly PlacedImage[] | null>;
  }

  /** O que o contrato diz, juntando as páginas do reconhecimento de imagem. */
  contractFields(extra: readonly ContractPage[]): Promise<ContractReading | null> {
    return this.step({ kind: 'contract-fields', extra }) as Promise<ContractReading | null>;
  }

  close(): void {
    void this.worker.terminate();
  }
}
