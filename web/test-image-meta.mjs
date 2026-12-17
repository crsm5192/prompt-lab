import test from 'node:test'
import assert from 'node:assert/strict'
import { imageMetadata } from './image-meta.js'

const b64 = (buf) => buf.toString('base64')
const png = (width, height) => {
  const head = Buffer.alloc(24)
  head.set([137, 80, 78, 71, 13, 10, 26, 10], 0)
  head.writeUInt32BE(13, 8); head.write('IHDR', 12, 'ascii')
  head.writeUInt32BE(width, 16); head.writeUInt32BE(height, 20)
  return b64(head)
}
const jpeg = (width, height) => {
  const b = Buffer.alloc(24)
  b.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], 0)
  b.set([0xff, 0xc0, 0x00, 0x11, 0x08], 12)
  b.writeUInt16BE(height, 17); b.writeUInt16BE(width, 19)
  return b64(b)
}
const webpVp8x = (width, height) => {
  const b = Buffer.alloc(30)
  b.write('RIFF', 0, 'ascii'); b.write('WEBP', 8, 'ascii'); b.write('VP8X', 12, 'ascii')
  b.writeUIntLE(width - 1, 24, 3); b.writeUIntLE(height - 1, 27, 3)
  return b64(b)
}
const gif = (width, height) => {
  const b = Buffer.alloc(10)
  b.write('GIF89a', 0, 'ascii'); b.writeUInt16LE(width, 6); b.writeUInt16LE(height, 8)
  return b64(b)
}

test('image metadata reports dimensions and bytes without retaining content', () => {
  assert.deepEqual(imageMetadata(png(1344, 896)), { imageBytes: 24, imageWidth: 1344, imageHeight: 896 })
  assert.deepEqual(imageMetadata(jpeg(1536, 1024)), { imageBytes: 24, imageWidth: 1536, imageHeight: 1024 })
  assert.deepEqual(imageMetadata(webpVp8x(800, 1200)), { imageBytes: 30, imageWidth: 800, imageHeight: 1200 })
  assert.deepEqual(imageMetadata(gif(64, 48)), { imageBytes: 10, imageWidth: 64, imageHeight: 48 })
})

test('image metadata accepts data URLs and degrades safely for unknown input', () => {
  assert.deepEqual(imageMetadata('data:image/png;base64,' + png(2, 3)), { imageBytes: 24, imageWidth: 2, imageHeight: 3 })
  assert.deepEqual(imageMetadata(''), { imageBytes: 0 })
  for (const unknown of ['not-an-image', 'iVBORw0KGgo-test-image-marker', 'a'.repeat(64)]) {
    const meta = imageMetadata(unknown)
    assert.deepEqual(Object.keys(meta), ['imageBytes'])
    assert.ok(Number.isSafeInteger(meta.imageBytes) && meta.imageBytes >= 0)
  }
})
