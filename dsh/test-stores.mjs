/**
 * dsh/stores.js 自测（Node test + 内存表，不接触 NAS、DSH profile 或任何密钥文件）。
 * 运行：node --test dsh/test-stores.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createStores } from './stores.js'

const KEYS = ['cabinet', 'rules']

/** 内存表：同步 get、异步 put，只允许 cabinet / rules 两个键；记录每次写入。 */
function makeTable(initial = {}) {
  const store = new Map()
  for (const [k, v] of Object.entries(initial)) store.set(k, structuredClone(v))
  const table = {
    store,
    writes: [],
    illegalKeys: [],
    failNextPut: 0,
    putDelayMs: 0,
    get(key) {
      return store.has(key) ? structuredClone(store.get(key)) : undefined
    },
    async put(key, value) {
      if (!KEYS.includes(key)) { table.illegalKeys.push(key); throw new Error('illegal table key: ' + key) }
      if (table.putDelayMs) await new Promise(r => setTimeout(r, table.putDelayMs))
      if (table.failNextPut > 0) { table.failNextPut -= 1; throw new Error('synthetic put failure') }
      table.writes.push({ key, value: structuredClone(value) })
      store.set(key, structuredClone(value))
    },
    keys() { return [...store.keys()] },
  }
  return table
}

const defaults = {
  families: {
    anima: { kind: 'tag', label: 'Anima', rules: ['clean line', '第一行。负面提示词 line'], negative: 'x', styles: { a: { rules: ['s1'] } } },
    moss: { kind: 'NL+layout', label: 'MOSS', rules: ['layout line'] },
  },
  sharedBlocks: { base: { rules: ['block line'] } },
  wording: { banned: ['bad'] },
}

const entry = (over = {}) => ({ action: 'create', name: 'Ink', mode: 'prefix', text: 'ink wash', ...over })

test('提示词柜：create/update/delete 走异步 put，list/select 同步返回', async () => {
  const table = makeTable()
  const { cabinet } = createStores(table, defaults)
  assert.deepEqual(cabinet.list(), [])
  assert.deepEqual(cabinet.select(undefined, 'gen'), [])

  const created = await cabinet.change('create', entry())
  assert.equal(created.length, 1)
  assert.equal(created[0].version, 1)
  assert.deepEqual(table.keys(), ['cabinet'])

  const listed = cabinet.list()
  assert.equal(listed.length, 1)
  assert.equal(listed[0].id, created[0].id)

  // select 同步、按 mode 覆盖
  const picked = cabinet.select([{ id: created[0].id, mode: 'blend' }], 'gen')
  assert.equal(picked[0].mode, 'blend')
  // 旧客户端只传 id
  assert.equal(cabinet.select([created[0].id], 'gen')[0].mode, 'prefix')
  assert.throws(() => cabinet.select([{ id: 'missing', mode: 'blend' }], 'gen'), /已删除/)

  const updated = await cabinet.change('update', { id: created[0].id, version: 1, name: 'Ink 2', text: 'new text', mode: 'blend' })
  assert.equal(updated[0].version, 2)
  // 版本冲突 409
  await assert.rejects(async () => cabinet.change('update', { id: created[0].id, version: 1, name: 'x', text: 'y' }), (e) => e.status === 409)

  // 永久排序：校验重排与异常入参
  const two = await cabinet.change('create', entry({ name: 'Grain', text: 'film grain', mode: 'blend' }))
  const reordered = await cabinet.change('reorder', { ids: [two[1].id, two[0].id] })
  assert.deepEqual(reordered.map((e) => e.id), [two[1].id, two[0].id])
  assert.deepEqual(cabinet.list().map((e) => e.id), [two[1].id, two[0].id])
  await assert.rejects(async () => cabinet.change('reorder', { ids: [two[0].id, two[0].id] }), (e) => e.status === 400)
  await assert.rejects(async () => cabinet.change('reorder', { ids: [two[0].id] }), (e) => e.status === 409)
  await cabinet.change('delete', { id: two[1].id, version: two[1].version })

  const removed = await cabinet.change('delete', { id: created[0].id, version: 2 })
  assert.deepEqual(removed, [])
  assert.deepEqual(cabinet.list(), [])
  // 参数校验与 Web 版一致
  await assert.rejects(async () => cabinet.change('create', entry({ text: '  ' })), (e) => e.status === 400)
  await assert.rejects(async () => cabinet.change('create', entry({ mode: 'other' })), (e) => e.status === 400)
  assert.deepEqual(table.illegalKeys, [])
})

test('提示词柜：写入失败时保留上一版', async () => {
  const table = makeTable()
  const { cabinet } = createStores(table, defaults)
  const created = await cabinet.change('create', entry())
  const before = structuredClone(table.get('cabinet'))

  table.failNextPut = 1
  await assert.rejects(async () => cabinet.change('create', entry({ name: 'Second' })), /synthetic put failure/)
  assert.deepEqual(table.get('cabinet'), before)
  assert.equal(cabinet.list().length, 1)
  assert.equal(cabinet.list()[0].name, 'Ink')
})

test('规则：refresh 同步返回规范化规则，save 返回 Promise 并持久化 { rules, backup }', async () => {
  const table = makeTable()
  const { ruleStore } = createStores(table, defaults)
  const cur = ruleStore.refresh()
  assert.deepEqual(cur.families.anima.rules, ['clean line', '第一行。'])
  assert.equal('negative' in cur.families.anima, false)
  assert.equal(ruleStore.warning, '')

  const next = structuredClone(defaults)
  next.families.anima.label = 'Anima v2'
  const saved = await ruleStore.save(next)
  assert.equal(saved.rules.families.anima.label, 'Anima v2')
  assert.equal(typeof saved.backup, 'string')
  const record = table.get('rules')
  assert.equal(record.rules.families.anima.label, 'Anima v2')
  assert.equal(record.rules.families.anima.negative, undefined) // 存的是规范化规则
  assert.equal(record.backup.families.anima.label, 'Anima')
  assert.equal(record.backup.families.anima.negative, 'x') // 备份是原始解析结果
  assert.deepEqual(table.keys().sort(), ['rules'])

  // 再保存一次：backup 变成上一份（Anima v2）
  const third = structuredClone(defaults)
  third.families.anima.label = 'Anima v3'
  await ruleStore.save(third)
  assert.equal(table.get('rules').rules.families.anima.label, 'Anima v3')
  assert.equal(table.get('rules').backup.families.anima.label, 'Anima v2')
  assert.equal(table.get('rules').backup.families.anima.negative, undefined)
  assert.deepEqual(table.illegalKeys, [])
})

test('规则：无效输入抛 400 且不写表、不改内存状态', async () => {
  const table = makeTable()
  const { ruleStore } = createStores(table, defaults)
  const before = table.get('rules')
  await assert.rejects(async () => ruleStore.save({ families: {} }), (e) => e.status === 400)
  await assert.rejects(async () => ruleStore.save({ families: { bad: { kind: 'invalid' } } }), (e) => e.status === 400)
  await assert.rejects(async () => ruleStore.save(undefined), (e) => e.status === 400)
  assert.equal(table.get('rules'), before)
  assert.equal(table.writes.length, 0)
  assert.equal(ruleStore.refresh().families.anima.label, 'Anima')
  assert.equal(ruleStore.warning, '')
})

test('规则：写入失败时上一版与内存状态都保留', async () => {
  const table = makeTable()
  const { ruleStore } = createStores(table, defaults)
  const next = structuredClone(defaults)
  next.families.anima.label = 'Anima saved'
  await ruleStore.save(next)
  const recordBefore = structuredClone(table.get('rules'))

  const failing = structuredClone(defaults)
  failing.families.anima.label = 'Anima lost'
  table.failNextPut = 1
  await assert.rejects(async () => ruleStore.save(failing), /synthetic put failure/)

  assert.deepEqual(table.get('rules'), recordBefore)
  assert.equal(ruleStore.refresh().families.anima.label, 'Anima saved')
  // 下一次成功保存仍把上一版作为 backup
  const after = structuredClone(defaults)
  after.families.anima.label = 'Anima after fail'
  await ruleStore.save(after)
  assert.equal(table.get('rules').backup.families.anima.label, 'Anima saved')
})

test('重启恢复：同一张表重建 store 能读回规则与提示词柜', async () => {
  const table = makeTable()
  const first = createStores(table, defaults)
  await first.cabinet.change('create', entry())
  const next = structuredClone(defaults)
  next.families.anima.label = 'Anima persisted'
  await first.ruleStore.save(next)

  const second = createStores(table, defaults)
  assert.equal(second.ruleStore.refresh().families.anima.label, 'Anima persisted')
  assert.equal(second.ruleStore.warning, '')
  assert.equal(second.cabinet.list().length, 1)
  assert.equal(second.cabinet.list()[0].name, 'Ink')
  // 重建后第一次保存的 backup 也是持久化的上一份
  const third = structuredClone(defaults)
  third.families.anima.label = 'Anima after restart'
  await second.ruleStore.save(third)
  assert.equal(table.get('rules').backup.families.anima.label, 'Anima persisted')
})

test('规则损坏：回退上一份有效备份并给出 warning；无可用备份时回退 defaults', async () => {
  const good = structuredClone(defaults)
  good.families.anima.label = 'Anima backup'
  const table = makeTable({ rules: { rules: { families: { bad: { kind: 'invalid' } } }, backup: good } })
  const { ruleStore } = createStores(table, defaults)
  assert.equal(ruleStore.refresh().families.anima.label, 'Anima backup')
  assert.match(ruleStore.warning, /上一份有效备份/)

  // 外部把存储改坏：refresh 保留上次有效规则并提示
  await table.put('rules', '{not json}')
  assert.equal(ruleStore.refresh().families.anima.label, 'Anima backup')
  assert.match(ruleStore.warning, /上次有效/)

  // 回退结果再保存：上一份有效仍是 backup
  const fresh = structuredClone(defaults)
  fresh.families.anima.label = 'Anima fresh'
  await ruleStore.save(fresh)
  assert.equal(table.get('rules').rules.families.anima.label, 'Anima fresh')
  assert.equal(table.get('rules').backup.families.anima.label, 'Anima backup')

  // 规则与备份都不可用 → defaults
  const broken = makeTable({ rules: { rules: null, backup: { families: { bad: { kind: 'invalid' } } } } })
  const store = createStores(broken, defaults)
  assert.equal(store.ruleStore.refresh().families.anima.label, 'Anima')
  assert.match(store.ruleStore.warning, /默认规则/)
})

test('外部改动：refresh 同步看到存储变更，未变更时保持同一结果', async () => {
  const table = makeTable()
  const { ruleStore } = createStores(table, defaults)
  ruleStore.refresh()
  const changed = structuredClone(defaults)
  changed.families.anima.label = 'Anima external'
  await table.put('rules', { rules: changed, backup: null })
  assert.equal(ruleStore.refresh().families.anima.label, 'Anima external')
  assert.equal(ruleStore.warning, '')
})

test('身份隔离：返回值是副本，入参 defaults 不被修改，两张表互不影响', async () => {
  const t1 = makeTable(), t2 = makeTable()
  const store1 = createStores(t1, defaults)
  const store2 = createStores(t2, defaults)

  const cur = store1.ruleStore.refresh()
  cur.families.anima.label = 'mutated'
  cur.families.anima.rules.push('injected')
  assert.equal(store1.ruleStore.refresh().families.anima.label, 'Anima')
  assert.deepEqual(store1.ruleStore.refresh().families.anima.rules, ['clean line', '第一行。'])

  const list = store1.cabinet.list()
  assert.deepEqual(list, [])
  await store1.cabinet.change('create', entry())
  const items = store1.cabinet.list()
  items[0].name = 'mutated'
  assert.equal(store1.cabinet.list()[0].name, 'Ink')
  assert.equal(store2.cabinet.list().length, 0)

  await store1.ruleStore.save({ ...structuredClone(defaults), wording: { banned: ['changed'] } })
  assert.equal(store2.ruleStore.refresh().wording.banned[0], 'bad')
  assert.deepEqual(defaults.families.anima.rules, ['clean line', '第一行。负面提示词 line'])
  assert.equal(defaults.families.anima.label, 'Anima')
  assert.equal(defaults.families.anima.negative, 'x')
})

test('工厂校验：table 或 defaults 不合法时抛 TypeError', () => {
  assert.throws(() => createStores(null, defaults), TypeError)
  assert.throws(() => createStores({ get() {} }, defaults), TypeError)
  assert.throws(() => createStores(makeTable(), null), TypeError)
  assert.throws(() => createStores(makeTable(), { families: {} }), (e) => e.status === 400)
})
