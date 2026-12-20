import { describe, expect, it } from 'vitest';
import { fakeJpeg, fakePng, fakeWebpX } from '../../../test/support/images.js';
import { inspectImage } from '../brand/image-inspect.js';
import { stripImageMetadata } from './image-metadata.js';

const LUGAR = 'GPS -9.66 -35.73';
const segmento = (marker: number, data: Buffer) => {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
};
/** EXIF com a orientação e um texto que não pode ficar no arquivo. */
const exif = (orientacao: number, little = false) => {
  const tiff = Buffer.alloc(26);
  tiff.write(little ? 'II' : 'MM', 0, 'latin1');
  const u16 = (v: number, at: number) => (little ? tiff.writeUInt16LE(v, at) : tiff.writeUInt16BE(v, at));
  const u32 = (v: number, at: number) => (little ? tiff.writeUInt32LE(v, at) : tiff.writeUInt32BE(v, at));
  u16(0x2a, 2);
  u32(8, 4);
  u16(1, 8);
  u16(0x0112, 10);
  u16(3, 12);
  u32(1, 14);
  u16(orientacao, 18);
  return segmento(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff, Buffer.from(LUGAR)]));
};
/** A foto de teste com mais segmentos logo depois do JFIF. */
const comSegmentos = (...extra: Buffer[]) => {
  const base = fakeJpeg(300, 200);
  return Buffer.concat([base.subarray(0, 20), ...extra, base.subarray(20)]);
};

describe('os dados escondidos da foto', () => {
  it('JPEG: tira EXIF, XMP, comentário e o que vem depois do fim; guarda a cor e a orientação', () => {
    const cor = segmento(0xe2, Buffer.from('ICC_PROFILE\0perfil', 'latin1'));
    const varredura = Buffer.concat([
      segmento(0xda, Buffer.from([1, 2, 3])),
      Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd3]),
    ]);
    const base = comSegmentos(
      exif(6),
      segmento(0xe1, Buffer.from(`http://ns.adobe.com/xap/1.0/\0${LUGAR}`)),
      segmento(0xe2, Buffer.from(`MPF\0${LUGAR}`)),
      segmento(0xfe, Buffer.from(LUGAR)),
      cor,
    );
    const foto = Buffer.concat([base.subarray(0, -2), varredura, base.subarray(-2), Buffer.from(LUGAR)]);
    const limpa = stripImageMetadata(foto, 'image/jpeg')!;
    expect(limpa.includes(LUGAR)).toBe(false);
    expect(limpa.includes(cor)).toBe(true);
    expect(limpa.includes(varredura)).toBe(true);
    expect(limpa.subarray(-2)).toEqual(Buffer.from([0xff, 0xd9]));
    expect(inspectImage(limpa)).toEqual({ type: 'image/jpeg', width: 300, height: 200 });
    // A orientação segue num EXIF novo, e limpar de novo não muda mais nada.
    expect(limpa.subarray(20, 56).readUInt16BE(28)).toBe(6);
    expect(stripImageMetadata(limpa, 'image/jpeg')).toEqual(limpa);
  });

  it('JPEG: lê a orientação nas duas ordens de bytes e dispensa a normal', () => {
    const orientacao = (foto: Buffer) => stripImageMetadata(foto, 'image/jpeg')!;
    expect(orientacao(comSegmentos(exif(8, true)))).toEqual(orientacao(comSegmentos(exif(8))));
    for (const foto of [comSegmentos(exif(1)), comSegmentos(exif(99)), comSegmentos()])
      expect(orientacao(foto)).toEqual(fakeJpeg(300, 200));
    // EXIF cortado no meio não derruba a leitura.
    expect(orientacao(comSegmentos(segmento(0xe1, Buffer.from('Exif\0\0MM\0*\0\0\0\x08\0\x05', 'latin1'))))).toEqual(
      fakeJpeg(300, 200),
    );
  });

  it('PNG: ficam só os blocos que mudam o desenho', () => {
    const base = fakePng(80, 80);
    const texto = Buffer.alloc(12 + LUGAR.length);
    texto.writeUInt32BE(LUGAR.length, 0);
    texto.write(`tEXt${LUGAR}`, 4, 'latin1');
    const foto = Buffer.concat([base.subarray(0, 33), texto, base.subarray(33), Buffer.from(LUGAR)]);
    expect(stripImageMetadata(foto, 'image/png')).toEqual(base);
    expect(stripImageMetadata(base, 'image/png')).toEqual(base);
  });

  it('WebP: tira EXIF e XMP, acerta o tamanho e apaga o aviso no cabeçalho', () => {
    const base = fakeWebpX(120, 90);
    const extra = Buffer.alloc(8 + LUGAR.length);
    extra.write('EXIF', 0, 'latin1');
    extra.writeUInt32LE(LUGAR.length, 4);
    extra.write(LUGAR, 8, 'latin1');
    const foto = Buffer.concat([base, extra]);
    foto.writeUInt32LE(foto.length - 8, 4);
    foto[20] = 0x3c;
    const limpa = stripImageMetadata(foto, 'image/webp')!;
    expect(limpa.includes(LUGAR)).toBe(false);
    expect(limpa.length).toBe(30);
    expect(limpa.readUInt32LE(4)).toBe(22);
    expect(limpa[20]).toBe(0x30);
    expect(inspectImage(limpa)).toEqual({ type: 'image/webp', width: 120, height: 90 });
  });

  it('o arquivo que não segue o formato é recusado', () => {
    const jpeg = fakeJpeg(300, 200);
    const png = fakePng(80, 80);
    for (const [foto, tipo] of [
      [jpeg.subarray(0, -2), 'image/jpeg'],
      [Buffer.concat([jpeg.subarray(0, 20), Buffer.from([0x00, 0x01]), jpeg.subarray(20)]), 'image/jpeg'],
      [Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff, 0x00]), 'image/jpeg'],
      [Buffer.alloc(0), 'image/jpeg'],
      [png.subarray(0, -12), 'image/png'],
      [png.subarray(0, 40), 'image/png'],
      [Buffer.from('RIFF\0\0\0\0WEBP', 'latin1'), 'image/webp'],
      [jpeg, 'image/svg+xml'],
    ] as const)
      expect(stripImageMetadata(foto, tipo)).toBeNull();
  });
});
