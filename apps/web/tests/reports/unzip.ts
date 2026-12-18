import { crc32 } from "@/lib/files/xlsx";

/** Abre o ZIP pelo índice (o caminho que o Excel usa) e confere tamanho e CRC de cada arquivo. */
export function unzip(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  if (view.getUint32(end, true) !== 0x06054b50) throw new Error("ZIP sem o fim do índice");
  const files = new Map<string, string>();
  let at = view.getUint32(end + 16, true);
  for (let i = 0; i < view.getUint16(end + 10, true); i++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error("Índice do ZIP inválido");
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    const start = view.getUint32(at + 42, true);
    if (view.getUint32(start, true) !== 0x04034b50) throw new Error(`Cabeçalho inválido: ${name}`);
    const data = bytes.subarray(start + 30 + nameLength, start + 30 + nameLength + size);
    if (crc32(data) !== view.getUint32(at + 16, true)) throw new Error(`CRC errado: ${name}`);
    files.set(name, new TextDecoder().decode(data));
    at += 46 + nameLength;
  }
  return files;
}

/** As linhas de uma aba, com o texto ou o número de cada célula, pela referência (`A1`). */
export function cellsOf(xml: string): Record<string, string> {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length > 0) throw new Error("XML da aba inválido");
  return Object.fromEntries(
    Array.from(doc.getElementsByTagName("c")).map((c) => [c.getAttribute("r")!, c.textContent ?? ""]),
  );
}
