import { describe, expect, it } from 'vitest';
import { fakeJpeg, fakePng, fakeWebpX } from '../../../test/support/images.js';
import { inspectImage } from './image-inspect.js';

describe('tipo e dimensões do logotipo pelos bytes (M15d)', () => {
  it('reconhece PNG, JPEG e WebP com as dimensões', () => {
    expect(inspectImage(fakePng(320, 96))).toEqual({ type: 'image/png', width: 320, height: 96 });
    expect(inspectImage(fakeJpeg(640, 200))).toEqual({ type: 'image/jpeg', width: 640, height: 200 });
    expect(inspectImage(fakeWebpX(512, 128))).toEqual({ type: 'image/webp', width: 512, height: 128 });
  });

  it('recusa SVG, HTML, GIF e bytes truncados', () => {
    expect(inspectImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>'))).toBeNull();
    expect(inspectImage(Buffer.from('<html><body>oi</body></html>'))).toBeNull();
    expect(inspectImage(Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1'))).toBeNull();
    expect(inspectImage(fakePng(10, 10).subarray(0, 20))).toBeNull();
    expect(inspectImage(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))).toBeNull();
  });
});
