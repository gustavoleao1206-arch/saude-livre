import { DOCUMENT_READING_MAX_BYTES } from '@sl/contracts';
import { ProblemException } from '../errors/problem.exception.js';
import { AI_DOCUMENT_MEDIA_TYPES, type AiDocumentMediaType } from './document-reader.provider.js';

export * from './text-values.js';

/*
 * (ADR-0037) Regras locais da leitura de documentos, comuns às telas (conta a pagar e recebimento de estoque): o
 * arquivo aceito e a limpeza de cada valor que a IA devolve (`text-values.ts`). Tudo o que a IA traz passa por aqui antes
 * de virar rascunho; o que não confere volta nulo.
 */

/** Os primeiros bytes de cada tipo: o `Content-Type` sozinho não basta. */
export function magicMatches(type: AiDocumentMediaType, bytes: Buffer): boolean {
  switch (type) {
    case 'application/pdf':
      return bytes.subarray(0, 1024).includes('%PDF-');
    case 'image/jpeg':
      return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case 'image/png':
      return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case 'image/webp':
      return bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP';
  }
}

/**
 * O arquivo enviado (o corpo cru): o tipo do `Content-Type`, aceito e conferido pelos primeiros bytes, até 5 MB.
 * Senão, `document.file_invalid`.
 */
export function acceptedDocument(contentType: string | undefined, body: unknown): AiDocumentMediaType {
  const mediaType = (contentType ?? '').split(';', 1)[0]!.trim().toLowerCase() as AiDocumentMediaType;
  if (
    !AI_DOCUMENT_MEDIA_TYPES.includes(mediaType) ||
    !Buffer.isBuffer(body) ||
    body.length === 0 ||
    body.length > DOCUMENT_READING_MAX_BYTES ||
    !magicMatches(mediaType, body)
  ) {
    throw new ProblemException('document.file_invalid');
  }
  return mediaType;
}
