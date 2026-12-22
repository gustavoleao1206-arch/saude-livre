/**
 * A página lida, venha do texto do PDF ou do reconhecimento de uma foto (ADR-0064): palavras com a caixa de cada uma, de
 * cima para baixo e da esquerda para a direita. É o que `document-fields.ts` usa para ligar o rótulo ao valor.
 */
export interface DocumentWord {
  readonly text: string;
  readonly x0: number;
  readonly x1: number;
  readonly top: number;
  readonly bottom: number;
  /** De 0 a 100: 100 no texto do PDF, a certeza do reconhecimento na foto. */
  readonly confidence: number;
}

export interface DocumentPage {
  readonly words: readonly DocumentWord[];
}

export interface DocumentLine {
  readonly words: readonly DocumentWord[];
  readonly top: number;
  readonly bottom: number;
}

/** As palavras em linhas: mesma linha é a sobreposição de mais da metade da altura da menor. */
export function linesOf(page: DocumentPage): DocumentLine[] {
  const lines: { words: DocumentWord[]; top: number; bottom: number }[] = [];
  for (const word of [...page.words].sort((a, b) => a.top + a.bottom - b.top - b.bottom || a.x0 - b.x0)) {
    const line = lines.findLast((l) => {
      const overlap = Math.min(l.bottom, word.bottom) - Math.max(l.top, word.top);
      return overlap > Math.min(l.bottom - l.top, word.bottom - word.top) * 0.5;
    });
    if (line) line.words.push(word);
    else lines.push({ words: [word], top: word.top, bottom: word.bottom });
  }
  return lines.map((l) => ({ ...l, words: l.words.sort((a, b) => a.x0 - b.x0) })).sort((a, b) => a.top - b.top);
}

/** O texto corrido da página, uma linha por linha impressa. */
export const pageText = (page: DocumentPage): string =>
  linesOf(page)
    .map((l) => l.words.map((w) => w.text).join(' '))
    .join('\n');
