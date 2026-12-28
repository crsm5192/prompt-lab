import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(new URL('./public/layout-canvas.js', import.meta.url), 'utf8')
const context = vm.createContext({})
vm.runInContext(source + '\nglobalThis.__PLCanvas = PLCanvas', context)
const PLCanvas = context.__PLCanvas
const meta = { originalWidth: 1000, originalHeight: 1500, imageWidth: 512, imageHeight: 768 }

test('follow-original aligns non-16 image dimensions without blocking and explains the target', () => {
  const settings = PLCanvas.defaults('reverse')
  const info = PLCanvas.info(settings, meta)
  assert.equal(info.width, '1008')
  assert.equal(info.height, '1504')
  assert.deepEqual(JSON.parse(JSON.stringify(info.canvas)), { width: 1008, height: 1504, fit: 'contain' })
  assert.match(info.notice, /1000×1500.*1008×1504/)
  assert.equal(info.error, '')
})

test('custom mode keeps non-custom values separate and reports the invalid axis', () => {
  let settings = PLCanvas.defaults('reverse')
  settings = PLCanvas.edit(settings, 'mode', 'custom', meta)
  assert.equal(settings.width, '1008')
  assert.equal(settings.height, '1504')
  settings = { ...settings, locked: false }
  settings = PLCanvas.edit(settings, 'width', '1080', meta)
  const info = PLCanvas.info(settings, meta)
  assert.equal(info.error, '宽度须为 16 的正整数倍。')
  assert.equal(info.canvas, null)
  assert.equal(info.key, 'invalid')
  assert.deepEqual(JSON.parse(JSON.stringify(info.suggestion)), [1088, 1504])
  settings = PLCanvas.edit(settings, 'align', null, meta)
  assert.equal(PLCanvas.info(settings, meta).error, '')
  assert.equal(settings.width, '1088')
})

test('locked dimensions preserve the edited input and require explicit alignment confirmation', () => {
  let settings = PLCanvas.defaults('gen', { mode: 'custom', width: '1024', height: '1536', locked: true, ratio: 2 / 3 })
  settings = PLCanvas.edit(settings, 'width', '1080', {})
  assert.equal(settings.width, '1080')
  assert.equal(PLCanvas.info(settings, {}).error, '宽度须为 16 的正整数倍。')
  settings = PLCanvas.edit(settings, 'align', null, {})
  assert.equal(settings.width, '1088')
  assert.equal(PLCanvas.info(settings, {}).error, '')
  settings = PLCanvas.edit(settings, 'height', '1601', {})
  assert.equal(settings.height, '1601')
  assert.equal(PLCanvas.info(settings, {}).error, '高度须为 16 的正整数倍。')
  settings = PLCanvas.edit(settings, 'align', null, {})
  assert.equal(PLCanvas.info(settings, {}).error, '')
})

test('preview rejects stale image keys and exports complete JSON with dimensions', () => {
  const data = { summary: { caption: 'test' }, items: [{ label: 'object', caption: 'box', bbox: [-8, -8, 8, 8] }], bbox_coord_space: 'abs_centralized', bbox_format: 'yxyx' }
  const result = { positive: JSON.stringify(data), layout: { width: 1024, height: 1024, fit: 'contain', sourceWidth: 512, sourceHeight: 512, key: 'new' },
    layoutPreview: { imageId: 'A', sourceWidth: 512, sourceHeight: 512, fit: 'contain', key: 'old' } }
  const current = { id: 'A', dataUrl: 'data:image/png;base64,original', key: 'new' }
  const preview = PLCanvas.preview(result, false, current)
  assert.equal(preview.overlay, null)
  assert.match(preview.full, /"width": 1024/)
  assert.match(preview.full, /"height": 1024/)
  result.layoutPreview.key = 'new'
  assert.ok(PLCanvas.preview(result, false, current).overlay)
  assert.equal(PLCanvas.preview(result, false, { ...current, id: 'B' }).overlay, null)
  assert.equal(PLCanvas.preview(result, false, { ...current, key: 'changed' }).overlay, null)
  assert.equal(PLCanvas.preview(result, false, null).overlay, null)
  result.layout.fit = 'recompose'
  assert.equal(PLCanvas.preview(result, false, current).overlay, null)
})

test('preview uses the original overlay image dimensions rather than the resized VLM grid', () => {
  const data = { summary: { caption: 'test' }, items: [{ label: 'object', caption: 'box', bbox: [-8, -8, 8, 8] }], bbox_coord_space: 'abs_centralized', bbox_format: 'yxyx' }
  const result = { positive: JSON.stringify(data), layout: { width: 1008, height: 1504, fit: 'contain', sourceWidth: 997, sourceHeight: 1500, key: 'same' },
    layoutPreview: { imageId: 1, sourceWidth: 1000, sourceHeight: 1500, fit: 'contain', key: 'same' } }
  const preview = PLCanvas.preview(result, false, { id: 1, dataUrl: 'data:image/png;base64,original', key: 'same' })
  assert.ok(Math.abs(preview.overlay.width - 99.47089947089948) < 1e-9)
  assert.equal(preview.overlay.height, 100)
})
