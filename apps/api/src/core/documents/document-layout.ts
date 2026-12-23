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
  /** A caixa na imagem original, em pixels (só quando a leitura da foto a pede). */
  readonly at?: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
}

export interface DocumentPage {
  readonly words: readonly DocumentWord[];
}

export interface DocumentLine {
  readonly words: readonly DocumentWord[];
  readonly top: number;
  readonly bottom: number;
}

/**
 * O último dos `count` elementos mais recentes que serve. As palavras chegam na ordem da página: a linha de cada uma está entre
 * as últimas, e olhar todas faria um arquivo malicioso custar o quadrado do tamanho dele.
 */
export function findRecent<T>(list: readonly T[], test: (item: T) => boolean, count = 64): T | undefined {
  for (let i = list.length - 1; i >= Math.max(0, list.length - count); i--) if (test(list[i]!)) return list[i];
  return undefined;
}

/** As palavras em linhas: mesma linha é a sobreposição de mais da metade da altura da menor. */
export function linesOf(page: DocumentPage): DocumentLine[] {
  const lines: { words: DocumentWord[]; top: number; bottom: number }[] = [];
  for (const word of [...page.words].sort((a, b) => a.top + a.bottom - b.top - b.bottom || a.x0 - b.x0)) {
    const line = findRecent(lines, (l) => {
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
