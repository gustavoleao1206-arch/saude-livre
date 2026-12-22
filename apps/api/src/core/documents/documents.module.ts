import { Global, Module } from '@nestjs/common';
import { APP_ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DocumentAiService } from './document-ai.service.js';
import { DocumentOcr } from './document-ocr.js';
import { DocumentParser } from './document-parser.js';
import {
  AnthropicDocumentReader,
  DisabledDocumentReader,
  DOCUMENT_READER,
  type DocumentReader,
  SimulatedDocumentReader,
} from './document-reader.provider.js';

/**
 * Leitura de documentos por IA (ADR-0037), para as telas que a usam (contas a pagar e recebimento de estoque; depois o
 * cartão de vacina). O provedor vem de `DOCUMENT_READER`; a chave da Anthropic, de `ANTHROPIC_API_KEY` (segredo do
 * servidor, conferido na subida: `anthropic` sem a chave não sobe). O reconhecimento de texto no próprio servidor
 * (ADR-0064) vem de `DOCUMENT_OCR` e fica desligado por padrão.
 */
@Global()
@Module({
  providers: [
    {
      provide: DOCUMENT_READER,
      inject: [APP_ENV],
      useFactory: (env: Env): DocumentReader =>
        env.DOCUMENT_READER === 'anthropic' && env.ANTHROPIC_API_KEY
          ? new AnthropicDocumentReader(env.ANTHROPIC_API_KEY)
          : env.DOCUMENT_READER === 'simulated'
            ? new SimulatedDocumentReader()
            : new DisabledDocumentReader(),
    },
    {
      provide: DocumentOcr,
      inject: [APP_ENV],
      useFactory: (env: Env): DocumentOcr => new DocumentOcr(env.DOCUMENT_OCR === 'tesseract'),
    },
    { provide: DocumentParser, useFactory: (): DocumentParser => new DocumentParser() },
    DocumentAiService,
  ],
  exports: [DOCUMENT_READER, DocumentOcr, DocumentParser, DocumentAiService],
})
export class DocumentsModule {}
