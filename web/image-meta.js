/** Extract bounded, non-content image telemetry from a base64 image. */
export function imageMetadata(b64) {
  const text = String(b64 || '').replace(/^data:[^,]*,/, '')
  const bytes = Math.floor(text.replace(/\s/g, '').length * 3 / 4) - (text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0)
  let width, height
  try {
    const b = Buffer.from(text.slice(0, 160 * 1024), 'base64')
    if (b.length >= 24 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
      width = b.readUInt32BE(16); height = b.readUInt32BE(20)
    } else if (b.length >= 10 && b.toString('ascii', 0, 3) === 'GIF') {
      width = b.readUInt16LE(6); height = b.readUInt16LE(8)
    } else if (b.length >= 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
      const kind = b.toString('ascii', 12, 16)
      if (kind === 'VP8X') { width = 1 + b.readUIntLE(24, 3); height = 1 + b.readUIntLE(27, 3) }
      else if (kind === 'VP8L' && b[20] === 0x2f) { width = 1 + b[21] + ((b[22] & 0x3f) << 8); height = 1 + (b[22] >> 6) + (b[23] << 2) + ((b[24] & 0x0f) << 10) }
      else if (kind === 'VP8 ' && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) {
        width = b.readUInt16LE(26) & 0x3fff; height = b.readUInt16LE(28) & 0x3fff
      }
    } else if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
      for (let i = 2; i + 9 < b.length;) {
        if (b[i] !== 0xff) { i++; continue }
        const marker = b[i + 1], length = b.readUInt16BE(i + 2)
        if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)) {
          height = b.readUInt16BE(i + 5); width = b.readUInt16BE(i + 7); break
        }
        if (length < 2) break
        i += 2 + length
      }
    }
  } catch { /* malformed or unsupported image: retain byte count only */ }
  return { imageBytes: Math.max(0, bytes), ...(Number.isSafeInteger(width) && width > 0 ? { imageWidth: width } : {}),
    ...(Number.isSafeInteger(height) && height > 0 ? { imageHeight: height } : {}) }
}
