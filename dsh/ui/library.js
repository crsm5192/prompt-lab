/**
 * 提示词柜 / 标签查询 / 角色查询 —— DSH 版 Library 面板。
 * 对等独立版 web/public/index.html 的标签、角色与提示词柜交互：
 *   - 标签：Danbooru 搜索、释义（wiki）、相关标签、示例图、复制与插入到生成
 *   - 角色：Danbooru 核验（自动纠正语序）+ OpenViking 语义参考
 *   - 提示词柜：增删改、选入融合（blendIds）、带入创作、复制
 * 纯 JS（无 import/export/JSX），构建时放入同一闭包；顶层仅定义 Library。
 */
function Library({ ui }) {
  const { h, React, t, api, run, busy, notice, config, items, setItems, setCabinetError, tab, go, draft, patch, copy, thumb } = ui
  const { useState, useEffect, useRef } = React
  const isBusy = typeof busy === 'function' ? false : Boolean(busy)

  // ── 标签查询状态 ──────────────────────────────────────────────────────────
  const [tagQ, setTagQ] = useState('')
  const [tagResults, setTagResults] = useState(null)
  const [tagSearching, setTagSearching] = useState(false)
  const [tagMsg, setTagMsg] = useState(null)
  const [detail, setDetail] = useState(null)
  const [paneKind, setPaneKind] = useState('wiki')
  const [paneLoading, setPaneLoading] = useState(false)
  const [paneError, setPaneError] = useState(null)
  const [wiki, setWiki] = useState(null)
  const [related, setRelated] = useState(null)
  const [posts, setPosts] = useState(null)
  const [verifyList, setVerifyList] = useState(null)
  const paneSeq = useRef(0)

  // ── 角色查询状态 ──────────────────────────────────────────────────────────
  const [charQ, setCharQ] = useState('')
  const [charLoading, setCharLoading] = useState(false)
  const [charResult, setCharResult] = useState(null)
  const [charMsg, setCharMsg] = useState(null)

  // ── 提示词柜状态 ──────────────────────────────────────────────────────────
  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState(null)
  const [cabName, setCabName] = useState('')
  const [cabText, setCabText] = useState('')
  const [cabMsg, setCabMsg] = useState(null)
  const [cabNeedsReload, setCabNeedsReload] = useState(false)
  const [cabSaving, setCabSaving] = useState(false)
  const [cabLoading, setCabLoading] = useState(false)
  const [dragCabId, setDragCabId] = useState(null)
  const [dragCabOver, setDragCabOver] = useState(null)
  const [dragSelId, setDragSelId] = useState(null)
  const [dragSelOver, setDragSelOver] = useState(null)

  const msgOf = (e) => String(e && e.message ? e.message : e)

  const d = draft && typeof draft === 'object' ? draft : {}
  const families = config && Array.isArray(config.families) ? config.families : []
  const fam = families.find((f) => f && f.id === (d.family || 'moss'))
  const useSpace = !!(fam && ['tag+NL', 'NL', 'Nibbles'].includes(fam.kind))
  const rawTab = typeof tab === 'string' ? tab : ''
  // 内部视图 id 与容器 tab 名的映射：容器用 tags | chars | cabinet，另有 characters / vault / library 兼容。
  const VIEW_TAB = { tags: 'tags', characters: 'chars', vault: 'cabinet' }
  const activeView = rawTab === 'tags' ? 'tags' : (rawTab === 'characters' || rawTab === 'chars') ? 'characters' : 'vault'
  // 出参词表与外参保持一致：父级用 characters/vault 就用那套，否则用任务词表 chars/cabinet。
  const useLongTab = rawTab === 'characters' || rawTab === 'vault' || rawTab === 'library'
  const goTab = useLongTab ? { tags: 'tags', characters: 'characters', vault: 'vault' } : VIEW_TAB
  const switchTo = (view) => { if (typeof go === 'function') go(goTab[view] || view) }
  const offline = !!(ui && ui.online === false)
  const booruOff = !!(config && config.services && config.services.booru && config.services.booru.enabled === false)

  const catLabel = (cat) => {
    switch (cat) {
      case 'general': return t('通用', 'General')
      case 'character': return t('角色', 'Character')
      case 'copyright': return t('作品', 'Copyright')
      case 'artist': return t('画师', 'Artist')
      case 'meta': return t('元数据', 'Meta')
      default: return cat ? String(cat) : ''
    }
  }

  // 仅允许后端代理 https 的 Danbooru 图片，绝不直连远程地址。
  const safeImageUrl = (raw) => {
    const s = typeof raw === 'string' ? raw.trim() : ''
    if (!s) return ''
    try {
      const u = new URL(s)
      if (u.protocol !== 'https:') return ''
      const host = u.hostname.toLowerCase()
      if (host === 'donmai.us' || host.endsWith('.donmai.us')) return u.href
    } catch (e) { /* invalid URL */ }
    return ''
  }

  const proxyThumb = (raw) => {
    const safe = safeImageUrl(raw)
    if (!safe) return ''
    try {
      if (typeof thumb === 'function') {
        const u = thumb(safe)
        if (typeof u === 'string' && u) return u
      }
    } catch (e) { /* fall back to apiBase */ }
    const base = ui && typeof ui.apiBase === 'string' && ui.apiBase ? ui.apiBase : '/api/prompt-lab'
    return base.replace(/\/+$/, '') + '/thumb?u=' + encodeURIComponent(safe)
  }

  // 标签名按当前族的写法输出：tag 族保留下划线，其他族转空格。
  const tagOutName = () => {
    const name = detail ? detail.name : ''
    return useSpace ? name.replace(/_/g, ' ') : name
  }

  const insertTag = () => {
    if (!detail) return
    const name = tagOutName()
    const cur = typeof d.idea === 'string' ? d.idea : ''
    const next = (cur ? cur.replace(/\s+$/, '') + ', ' : '') + name
    if (typeof patch === 'function') patch({ idea: next })
    if (typeof notice === 'function') notice(t('已插入 ' + name, 'Inserted ' + name))
  }

  // ── 标签详情：wiki / 相关 / 示例图 ─────────────────────────────────────────
  const loadPane = (kind, name) => {
    const seq = ++paneSeq.current
    setPaneKind(kind)
    setPaneLoading(true)
    setPaneError(null)
    setWiki(null)
    setRelated(null)
    setPosts(null)
    setVerifyList(null)
    run(async () => {
      try {
        if (kind === 'wiki') {
          const r = await api('tag', { op: 'wiki', name })
          if (paneSeq.current === seq) setWiki(r && typeof r === 'object' ? r : {})
        } else if (kind === 'related') {
          const r = await api('tag', { op: 'related', name, limit: 18 })
          if (paneSeq.current === seq) setRelated(Array.isArray(r && r.tags) ? r.tags : [])
        } else if (kind === 'verify') {
          const r = await api('tag', { op: 'verify', name })
          if (paneSeq.current === seq) setVerifyList(Array.isArray(r && r.tags) ? r.tags : [])
        } else {
          const r = await api('tag', { op: 'posts', name, limit: 10, ratings: 'g,s' })
          if (paneSeq.current === seq) setPosts(Array.isArray(r && r.posts) ? r.posts : [])
        }
      } catch (e) {
        if (paneSeq.current === seq) setPaneError(msgOf(e))
      } finally {
        if (paneSeq.current === seq) setPaneLoading(false)
      }
    })
  }

  const openTag = (name, category, postCount) => {
    if (!name) return
    const nm = String(name)
    setDetail({ name: nm, category: category || '', postCount: Number(postCount) || 0 })
    loadPane('wiki', nm)
  }

  const doTagSearch = () => {
    const q = tagQ.trim()
    if (!q) {
      setTagMsg({ kind: 'warn', text: t('请输入标签名。', 'Enter a tag name.') })
      return
    }
    setTagSearching(true)
    setTagMsg(null)
    run(async () => {
      try {
        const r = await api('tags', { q, limit: 25 })
        const list = Array.isArray(r && r.tags) ? r.tags : []
        setTagResults(list)
        const norm = q.toLowerCase().replace(/\s+/g, '_')
        const exact = list.find((x) => x && x.name === norm)
        if (exact) openTag(exact.name, exact.category, exact.postCount)
      } catch (e) {
        setTagResults(null)
        setTagMsg({ kind: 'err', text: t('搜索失败：', 'Search failed: ') + msgOf(e) })
      } finally {
        setTagSearching(false)
      }
    })
  }

  // ── 角色检索：Danbooru 核验 + OpenViking 语义参考 ──────────────────────────
  const doCharSearch = () => {
    const q = charQ.trim()
    if (!q) {
      setCharMsg({ kind: 'warn', text: t('请输入角色名。', 'Enter a character name.') })
      return
    }
    setCharLoading(true)
    setCharMsg(null)
    setCharResult(null)
    run(async () => {
      try {
        const r = await api('character', { query: q, limit: 3 })
        setCharResult(r && typeof r === 'object' ? r : {})
      } catch (e) {
        setCharMsg({ kind: 'err', text: t('检索失败：', 'Search failed: ') + msgOf(e) })
      } finally {
        setCharLoading(false)
      }
    })
  }

  // ── 提示词柜：读取 / 保存 / 删除 ───────────────────────────────────────────
  const loadCabinet = () => {
    setCabLoading(true)
    setCabMsg(null)
    setCabNeedsReload(false)
    run(async () => {
      try {
        const r = await api('cabinet')
        const list = Array.isArray(r && r.items) ? r.items : []
        if (typeof setItems === 'function') setItems(list)
        if (typeof setCabinetError === 'function') setCabinetError('')
      } catch (e) {
        setCabMsg({ kind: 'err', text: t('提示词柜读取失败。', 'Failed to read the prompt cabinet. ') + msgOf(e) })
        if (typeof setCabinetError === 'function') setCabinetError(msgOf(e))
        setCabNeedsReload(true)
      } finally {
        setCabLoading(false)
      }
    })
  }

  useEffect(() => {
    if (activeView === 'vault') loadCabinet()
  }, [activeView])

  const openEditor = (entry) => {
    setEditing(entry || null)
    setCabName(entry && entry.name ? entry.name : '')
    setCabText(entry && entry.text ? entry.text : '')
    setEditorOpen(true)
    setCabMsg(null)
  }

  const closeEditor = () => {
    setEditorOpen(false)
    setEditing(null)
  }

  const saveCabinet = (action) => {
    if (cabSaving) return
    if (action !== 'delete') {
      if (!cabName.trim() || !cabText.trim()) {
        setCabMsg({ kind: 'err', text: t('请填写条目名称和提示词内容。', 'Enter an entry name and prompt text.') })
        return
      }
    }
    setCabSaving(true)
    run(async () => {
      try {
        const body = { action, name: cabName, text: cabText }
        if (editing) {
          body.id = editing.id
          body.version = editing.version
        }
        const r = await api('cabinet', body)
        const next = Array.isArray(r && r.items) ? r.items : []
        if (typeof setItems === 'function') setItems(next)
        if (typeof setCabinetError === 'function') setCabinetError('')
        setEditorOpen(false)
        setEditing(null)
        setCabNeedsReload(false)
        setCabMsg({ kind: 'ok', text: action === 'delete' ? t('已删除', 'Deleted') : t('已保存', 'Saved') })
        if (typeof notice === 'function') {
          notice(action === 'delete' ? t('条目已删除', 'Entry deleted') : t('条目已保存', 'Entry saved'))
        }
      } catch (e) {
        setCabMsg({ kind: 'err', text: msgOf(e) })
        setCabNeedsReload(true)
      } finally {
        setCabSaving(false)
      }
    })
  }

  const removeEntry = () => {
    if (!editing) return
    let ok = true
    try {
      if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
        ok = window.confirm(t('删除「' + editing.name + '」？', 'Delete "' + editing.name + '"? '))
      }
    } catch (e) { ok = true }
    if (ok) saveCabinet('delete')
  }

  const reorderCabinet = (nextIds) => {
    if (cabSaving || !Array.isArray(nextIds) || nextIds.length !== list.length) return
    if (nextIds.every((id, i) => list[i] && list[i].id === id)) return
    setCabSaving(true)
    run(async () => {
      try {
        const r = await api('cabinet', { action: 'reorder', ids: nextIds })
        const next = Array.isArray(r && r.items) ? r.items : []
        if (typeof setItems === 'function') setItems(next)
        if (typeof setCabinetError === 'function') setCabinetError('')
        setCabNeedsReload(false)
        setCabMsg({ kind: 'ok', text: t('已调整顺序', 'Order updated') })
      } catch (e) {
        setCabMsg({ kind: 'err', text: msgOf(e) })
        setCabNeedsReload(true)
      } finally {
        setCabSaving(false)
      }
    })
  }

  const moveCabinet = (index, delta) => {
    const target = index + delta
    if (index < 0 || target < 0 || target >= list.length) return
    const ids = list.map((entry) => entry && entry.id).filter(Boolean)
    if (ids.length !== list.length) return
    const moved = ids.splice(index, 1)[0]
    ids.splice(target, 0, moved)
    reorderCabinet(ids)
  }

  const dropCabinet = (fromId, toId, after) => {
    if (!fromId || !toId || fromId === toId) return
    const ids = list.map((entry) => entry && entry.id).filter((id) => id && id !== fromId)
    const idx = ids.indexOf(toId)
    if (idx < 0) return
    ids.splice(after ? idx + 1 : idx, 0, fromId)
    reorderCabinet(ids)
  }

  const list = Array.isArray(items) ? items : []
  const rawBlend = Array.isArray(d.blendIds) ? d.blendIds : []
  const blendIds = rawBlend.filter((id) => list.some((entry) => entry && entry.id === id))
  // 每条用法（blend / prefix）统一存在草稿 blendModes 中，跨创作/资料库切换不丢。
  const draftModes = d.blendModes && typeof d.blendModes === 'object' ? d.blendModes : {}
  const modeOf = (entry) => {
    const m = (entry && draftModes[entry.id]) || (entry && entry.mode)
    return m === 'prefix' ? 'prefix' : 'blend'
  }

  const toggleBlend = (entry, checked) => {
    const next = blendIds.filter((id) => id !== entry.id)
    if (checked) next.push(entry.id)
    const nextModes = Object.assign({}, draftModes, { [entry.id]: modeOf(entry) })
    if (typeof patch === 'function') patch({ blendIds: next, blendModes: nextModes })
  }

  const moveBlendSelected = (id, delta) => {
    const idx = blendIds.indexOf(id)
    const target = idx + delta
    if (idx < 0 || target < 0 || target >= blendIds.length) return
    const next = blendIds.slice()
    const moved = next.splice(idx, 1)[0]
    next.splice(target, 0, moved)
    if (typeof patch === 'function') patch({ blendIds: next })
  }

  const dropBlendSelected = (fromId, toId, after) => {
    if (!fromId || !toId || fromId === toId) return
    const next = blendIds.filter((id) => id !== fromId)
    const idx = next.indexOf(toId)
    if (idx < 0) return
    next.splice(after ? idx + 1 : idx, 0, fromId)
    if (next.every((id, i) => id === blendIds[i])) return
    if (typeof patch === 'function') patch({ blendIds: next })
  }

  const setEntryMode = (entry, value) => {
    const nextModes = Object.assign({}, draftModes, { [entry.id]: value === 'prefix' ? 'prefix' : 'blend' })
    if (typeof patch === 'function') patch({ blendModes: nextModes })
  }

  const bringToGen = (entry) => {
    if (typeof patch === 'function') patch({ idea: entry.text })
    if (typeof go === 'function') go('gen')
    if (typeof notice === 'function') notice(t('已带入创作：' + entry.name, 'Loaded into creation: ' + entry.name))
  }

  // ── 渲染：公共提示 ────────────────────────────────────────────────────────
  const netWarn = offline
    ? h('div', { className: 'pl-warn' }, t('当前为离线模式，Danbooru 在线查询（标签/示例图）需要先在设置里开启联网；提示词柜仍可本地使用。', 'Offline mode: Danbooru online lookups (tags / samples) require enabling network access in settings; the prompt cabinet still works locally.'))
    : booruOff
      ? h('div', { className: 'pl-warn' }, t('Danbooru 已停用，标签查询与角色核验不可用。', 'Danbooru is disabled; tag lookups and character verification are unavailable.'))
      : null

  const paneTab = (kind, label) => h('button', {
    key: kind,
    type: 'button',
    className: paneKind === kind ? 'pl-primary' : '',
    'aria-pressed': paneKind === kind,
    onClick: () => { if (detail) loadPane(kind, detail.name) },
  }, label)

  const renderPane = () => {
    if (paneLoading) return h('div', { className: 'pl-muted' }, t('加载中…', 'Loading…'))
    if (paneError) return h('div', { className: 'pl-error', role: 'alert' }, paneError)
    if (paneKind === 'wiki') {
      if (!wiki) return null
      if (wiki.ok) return h('div', { className: 'pl-result' }, wiki.body || t('(无内容)', '(No content)'))
      return h('div', { className: 'pl-muted' }, wiki.error || t('无 wiki', 'No wiki'))
    }
    if (paneKind === 'verify') {
      const vv = Array.isArray(verifyList) ? verifyList : []
      if (!vv.length) return h('div', { className: 'pl-muted' }, t('Danbooru 无此精确标签', 'No exact tag match on Danbooru'))
      return h('div', { className: 'pl-stack' }, vv.map((x, i) => h('div', { key: 'vf-' + i, className: 'pl-row' },
        h('strong', null, x.name),
        h('span', { className: 'pl-muted' }, catLabel(x.category)),
        h('span', { className: 'pl-muted' }, (Number(x.postCount) || 0).toLocaleString() + t(' 帖', ' posts')))))
    }
    if (paneKind === 'related') {
      const rel = Array.isArray(related) ? related : []
      if (!rel.length) return h('div', { className: 'pl-muted' }, t('无相关标签', 'No related tags'))
      return h('div', { className: 'pl-stack' },
        h('div', { className: 'pl-muted' }, t('单击查看，右键复制', 'Click to view, right-click to copy')),
        h('div', { className: 'pl-row' }, rel.map((x, i) => h('button', {
          key: 'rel-' + i,
          type: 'button',
          title: t('单击查看 / 右键复制', 'Click to view / right-click to copy'),
          onClick: () => { setTagQ(x.name); openTag(x.name, '', 0) },
          onContextMenu: (e) => { e.preventDefault(); copy(x.name) },
        }, x.name))))
    }
    const ps = Array.isArray(posts) ? posts : []
    if (!ps.length) return h('div', { className: 'pl-muted' }, t('无示例图', 'No sample posts'))
    return h('div', { className: 'pl-grid' }, ps.map((p, i) => {
      const src = proxyThumb(p && (p.large || p.preview))
      const full = proxyThumb(p && (p.original || p.large || p.preview)) || src
      const img = src
        ? h('img', { src, alt: t('示例图', 'Sample') + ' ' + String((p && p.id) || ''), loading: 'lazy' })
        : h('div', { className: 'pl-muted' }, t('图片不可用', 'Image unavailable'))
      const media = (src && full && full !== src)
        ? h('a', { href: full, target: '_blank', rel: 'noopener noreferrer' }, img)
        : img
      return h('div', { key: 'post-' + i, className: 'pl-card pl-stack' },
        media,
        p && p.score != null ? h('div', { className: 'pl-muted' }, String(p.score)) : null)
    }))
  }

  // ── 渲染：标签查询 ────────────────────────────────────────────────────────
  const renderTagPanel = () => h('div', { className: 'pl-card pl-stack' },
    h('h3', null, t('标签查询', 'Tag lookup')),
    h('div', { className: 'pl-muted' }, t('查 Danbooru：搜索 / wiki 释义 / 相关标签 / 示例图', 'Look up Danbooru: search / wiki definition / related tags / sample posts')),
    netWarn,
    h('div', { className: 'pl-field' },
      h('label', null, t('标签名', 'Tag name')),
      h('div', { className: 'pl-row' },
        h('input', {
          type: 'text',
          className: 'pl-grow',
          value: tagQ,
          placeholder: t('标签名，例：long_hair', 'Tag name, e.g. long_hair'),
          onChange: (e) => setTagQ(e.target.value),
          onKeyDown: (e) => { if (e.key === 'Enter') { e.preventDefault(); doTagSearch() } },
        }),
        h('button', { type: 'button', className: 'pl-primary', onClick: doTagSearch, disabled: isBusy || tagSearching }, tagSearching ? t('搜索中…', 'Searching…') : t('搜索', 'Search')))),
    tagMsg ? h('div', { className: tagMsg.kind === 'err' ? 'pl-error' : 'pl-warn', role: tagMsg.kind === 'err' ? 'alert' : 'status' }, tagMsg.text) : null,
    tagResults !== null
      ? (tagResults.length
        ? h('div', { className: 'pl-stack' }, tagResults.map((x, i) => h('button', {
          key: 'tag-' + i,
          type: 'button',
          className: 'pl-row',
          onClick: () => openTag(x.name, x.category, x.postCount),
        },
        h('strong', null, x.name),
        h('span', { className: 'pl-muted' }, catLabel(x.category)),
        h('span', { className: 'pl-muted' }, (Number(x.postCount) || 0).toLocaleString() + t(' 帖', ' posts')))))
        : h('div', { className: 'pl-muted' }, t('没有匹配的标签', 'No matching tags')))
      : null,
    detail ? h('div', { className: 'pl-card pl-stack' },
      h('div', { className: 'pl-row' },
        h('strong', null, detail.name),
        detail.category ? h('span', { className: 'pl-muted' }, catLabel(detail.category)) : null,
        detail.postCount ? h('span', { className: 'pl-muted' }, (Number(detail.postCount) || 0).toLocaleString() + t(' 帖', ' posts')) : null),
      h('div', { className: 'pl-row' },
        h('button', { type: 'button', onClick: () => copy(tagOutName()), disabled: isBusy }, t('复制标签名', 'Copy tag name')),
        h('button', { type: 'button', onClick: () => copy(tagOutName() + ', '), disabled: isBusy }, t('复制「tag, 」', 'Copy "tag, "')),
        h('button', { type: 'button', className: 'pl-primary', onClick: insertTag }, t('插入到生成', 'Insert into generation'))),
      h('div', { className: 'pl-row' },
        paneTab('wiki', t('释义', 'Wiki')),
        paneTab('related', t('相关', 'Related')),
        paneTab('verify', t('核验', 'Verify')),
        paneTab('posts', t('示例图', 'Samples'))),
      renderPane()) : null)

  // ── 渲染：角色结果 ────────────────────────────────────────────────────────
  const renderCharResult = () => {
    const r = charResult && typeof charResult === 'object' ? charResult : {}
    const chars = Array.isArray(r.characters) ? r.characters : []
    const works = Array.isArray(r.works) ? r.works : []
    const others = Array.isArray(r.others) ? r.others : []
    const notes = Array.isArray(r.notes) ? r.notes : []
    const refs = Array.isArray(r.refs) ? r.refs : []
    const kids = []
    if (r.suggested) {
      kids.push(h('div', { key: 'sug', className: 'pl-card pl-stack' },
        h('div', { className: 'pl-row' },
          h('span', null, t('推荐写法：', 'Suggested: ')),
          h('code', null, r.suggested),
          r.normalized && r.normalized !== r.suggested
            ? h('span', { className: 'pl-muted' }, t('（输入 ' + r.normalized + '）', '(input ' + r.normalized + ')'))
            : null),
        h('div', { className: 'pl-row' },
          h('button', { type: 'button', onClick: () => copy(r.suggested), disabled: isBusy }, t('复制推荐写法', 'Copy suggested')),
          h('button', {
            type: 'button',
            className: 'pl-primary',
            onClick: () => {
              setTagQ(r.suggested)
              if (typeof go === 'function') go('tags')
              openTag(r.suggested, chars.length ? 'character' : (works.length ? 'copyright' : ''), 0)
            },
          }, t('查看标签详情', 'View tag details')))))
    }
    notes.forEach((n, i) => { kids.push(h('div', { key: 'note-' + i, className: 'pl-warn' }, String(n))) })
    const sections = [
      ['角色', 'Characters', chars, 'character'],
      ['作品', 'Copyrights', works, 'copyright'],
      ['其他匹配', 'Other matches', others, 'general'],
    ]
    sections.forEach(([zh, en, arr, cat]) => {
      if (!arr.length) return
      kids.push(h('h4', { key: 'h-' + cat }, t(zh + '（' + arr.length + '）', en + ' (' + arr.length + ')')))
      kids.push(h('div', { key: 'l-' + cat, className: 'pl-stack' }, arr.map((x, i) => h('button', {
        key: cat + '-' + i,
        type: 'button',
        className: 'pl-row',
        onClick: () => {
          setTagQ(x.name)
          if (typeof go === 'function') go('tags')
          openTag(x.name, cat, x.postCount)
        },
      },
      h('strong', null, x.name),
      h('span', { className: 'pl-muted' }, (Number(x.postCount) || 0).toLocaleString() + t(' 帖', ' posts'))))))
    })
    if (refs.length) {
      kids.push(h('h4', { key: 'h-refs' }, t('知识库参考（Viking，' + refs.length + '）', 'Knowledge base references (Viking, ' + refs.length + ')')))
      refs.forEach((ref, i) => {
        const score = ref && ref.score != null && isFinite(Number(ref.score)) ? Number(ref.score).toFixed(3) : ''
        const abstract = ref && ref.abstract ? String(ref.abstract).slice(0, 300) : ''
        kids.push(h('div', { key: 'ref-' + i, className: 'pl-card pl-stack' },
          h('div', { className: 'pl-muted' }, String((ref && ref.uri) || '') + (score ? ' ' + score : '')),
          abstract ? h('div', { className: 'pl-result' }, abstract) : null))
      })
    }
    if (!r.suggested && !refs.length && !chars.length && !works.length && !others.length) {
      kids.push(h('div', { key: 'empty', className: 'pl-muted' }, t('没有找到结果', 'No results found')))
    }
    return h('div', { className: 'pl-stack' }, kids)
  }

  const renderCharPanel = () => h('div', { className: 'pl-card pl-stack' },
    h('h3', null, t('角色查询', 'Character lookup')),
    h('div', { className: 'pl-muted' }, t('Danbooru 核验写法（自动纠正「姓前名后」语序）+ OpenViking 语义检索参考', 'Danbooru name verification (auto-corrects given/family name order) + OpenViking semantic references')),
    netWarn,
    h('div', { className: 'pl-field' },
      h('label', null, t('角色名', 'Character name')),
      h('div', { className: 'pl-row' },
        h('input', {
          type: 'text',
          className: 'pl-grow',
          value: charQ,
          placeholder: t('角色名，例：hatsune miku / subaru awa', 'Character name, e.g. hatsune miku / subaru awa'),
          onChange: (e) => setCharQ(e.target.value),
          onKeyDown: (e) => { if (e.key === 'Enter') { e.preventDefault(); doCharSearch() } },
        }),
        h('button', { type: 'button', className: 'pl-primary', onClick: doCharSearch, disabled: isBusy || charLoading }, charLoading ? t('检索中…', 'Searching…') : t('检索', 'Search')))),
    charLoading ? h('div', { className: 'pl-muted' }, t('检索中（Danbooru 核验 + Viking 语义）…', 'Searching (Danbooru verify + Viking semantic)…')) : null,
    charMsg ? h('div', { className: charMsg.kind === 'err' ? 'pl-error' : 'pl-warn', role: charMsg.kind === 'err' ? 'alert' : 'status' }, charMsg.text) : null,
    charResult ? renderCharResult() : null)

  // ── 渲染：提示词柜 ────────────────────────────────────────────────────────
  const renderCabinetPanel = () => {
    const selected = blendIds
    const selectedBar = selected.length
      ? h('div', { className: 'pl-sel-bar', role: 'region', 'aria-label': t('已选条目顺序', 'Selected entry order') },
        h('span', { className: 'pl-muted' }, t('已选顺序（' + selected.length + '）：', 'Selected order (' + selected.length + '): ')),
        selected.map((id, idx) => {
          const entry = list.find((e) => e && e.id === id)
          if (!entry) return null
          const name = String(entry.name || entry.id)
          const isOver = dragSelOver && dragSelOver.id === id
          const cls = 'pl-sel-chip'
            + (dragSelId === id ? ' pl-dragging' : '')
            + (isOver ? (dragSelOver.after ? ' pl-drop-after' : ' pl-drop-before') : '')
          return h('div', {
            key: 'sel-' + id,
            className: cls,
            draggable: !cabSaving && selected.length > 1,
            onDragStart: (e) => {
              setDragSelId(id)
              if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id) }
            },
            onDragOver: (e) => {
              if (!dragSelId || dragSelId === id) return
              e.preventDefault()
              const rect = e.currentTarget.getBoundingClientRect ? e.currentTarget.getBoundingClientRect() : { left: 0, width: 1 }
              const after = (e.clientX - rect.left) > rect.width / 2
              setDragSelOver({ id, after })
            },
            onDragLeave: () => { if (dragSelOver && dragSelOver.id === id) setDragSelOver(null) },
            onDrop: (e) => {
              if (!dragSelId || dragSelId === id) return
              e.preventDefault()
              const after = !!(dragSelOver && dragSelOver.id === id && dragSelOver.after)
              const from = dragSelId
              setDragSelId(null)
              setDragSelOver(null)
              dropBlendSelected(from, id, after)
            },
            onDragEnd: () => { setDragSelId(null); setDragSelOver(null) },
          },
          h('span', { title: name }, (idx + 1) + '. ' + name),
          h('button', { type: 'button', disabled: cabSaving || idx === 0, 'aria-label': t('前移已选 ', 'Move selected earlier ') + name, onClick: () => moveBlendSelected(id, -1) }, '←'),
          h('button', { type: 'button', disabled: cabSaving || idx === selected.length - 1, 'aria-label': t('后移已选 ', 'Move selected later ') + name, onClick: () => moveBlendSelected(id, 1) }, '→'),
          h('button', { type: 'button', disabled: cabSaving, 'aria-label': t('取消勾选 ', 'Uncheck ') + name, onClick: () => toggleBlend(entry, false) }, '×'))
        }))
      : null
    const rows = list.map((entry, idx) => {
      if (!entry || typeof entry !== 'object') return null
      const order = selected.indexOf(entry.id)
      const mode = modeOf(entry)
      const preview = String(entry.text || '')
      const isOver = dragCabOver && dragCabOver.id === entry.id
      const cardClass = 'pl-card pl-stack'
        + (dragCabId === entry.id ? ' pl-dragging' : '')
        + (isOver ? (dragCabOver.after ? ' pl-drop-after' : ' pl-drop-before') : '')
      return h('div', {
        key: entry.id || ('cab-' + idx),
        className: cardClass,
        draggable: !cabSaving && list.length > 1,
        onDragStart: (e) => {
          setDragCabId(entry.id)
          if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', entry.id) }
        },
        onDragOver: (e) => {
          if (!dragCabId || dragCabId === entry.id) return
          e.preventDefault()
          const rect = e.currentTarget.getBoundingClientRect ? e.currentTarget.getBoundingClientRect() : { top: 0, height: 1 }
          const after = (e.clientY - rect.top) > rect.height / 2
          setDragCabOver({ id: entry.id, after })
        },
        onDragLeave: () => { if (dragCabOver && dragCabOver.id === entry.id) setDragCabOver(null) },
        onDrop: (e) => {
          if (!dragCabId || dragCabId === entry.id) return
          e.preventDefault()
          const after = !!(dragCabOver && dragCabOver.id === entry.id && dragCabOver.after)
          const from = dragCabId
          setDragCabId(null)
          setDragCabOver(null)
          dropCabinet(from, entry.id, after)
        },
        onDragEnd: () => { setDragCabId(null); setDragCabOver(null) },
      },
        h('div', { className: 'pl-row' },
          h('span', { className: 'pl-drag-handle', title: t('拖动调整顺序', 'Drag to reorder'), 'aria-hidden': 'true' }, '⠿'),
          h('label', { className: 'pl-check', title: preview },
            h('input', {
              type: 'checkbox',
              checked: order >= 0,
              onChange: (e) => toggleBlend(entry, e.target.checked),
              disabled: cabSaving,
            }),
            (order >= 0 ? (order + 1) + '. ' : '') + (entry.name || '')),
          h('div', { className: 'pl-row', role: 'group', 'aria-label': (entry.name || '') + t('的用法', ' usage') },
            h('button', { type: 'button', className: mode === 'blend' ? 'pl-primary' : '', 'aria-pressed': mode === 'blend', onClick: () => setEntryMode(entry, 'blend'), disabled: cabSaving }, t('融合', 'Blend')),
            h('button', { type: 'button', className: mode === 'prefix' ? 'pl-primary' : '', 'aria-pressed': mode === 'prefix', onClick: () => setEntryMode(entry, 'prefix'), disabled: cabSaving }, t('前置', 'Prefix'))),
          h('div', { className: 'pl-row', role: 'group', 'aria-label': t('调整顺序：', 'Reorder ') + (entry.name || '') },
            h('button', { type: 'button', className: 'pl-small', 'aria-label': t('上移 ', 'Move up ') + (entry.name || ''), onClick: () => moveCabinet(idx, -1), disabled: cabSaving || idx === 0 }, '↑'),
            h('button', { type: 'button', className: 'pl-small', 'aria-label': t('下移 ', 'Move down ') + (entry.name || ''), onClick: () => moveCabinet(idx, 1), disabled: cabSaving || idx === list.length - 1 }, '↓')),
          h('button', { type: 'button', 'aria-label': t('编辑 ', 'Edit ') + (entry.name || ''), onClick: () => openEditor(entry), disabled: cabSaving }, t('编辑', 'Edit'))),
        order >= 0 ? h('div', { className: 'pl-muted' }, t('已选入融合', 'Selected for blending')) : null,
        preview ? h('div', { className: 'pl-muted' }, preview.length > 160 ? preview.slice(0, 160) + '…' : preview) : null,
        h('div', { className: 'pl-row' },
          h('button', { type: 'button', className: 'pl-primary', onClick: () => bringToGen(entry), disabled: cabSaving }, t('带入创作', 'Bring into creation')),
          h('button', { type: 'button', onClick: () => copy(entry.text || ''), disabled: isBusy || cabSaving }, t('复制', 'Copy'))))
    })

    const editor = editorOpen
      ? h('form', {
        className: 'pl-card pl-stack',
        onSubmit: (e) => { e.preventDefault(); saveCabinet(editing ? 'update' : 'create') },
      },
      h('h4', null, editing ? t('编辑条目', 'Edit entry') : t('添加条目', 'Add entry')),
      h('div', { className: 'pl-field' },
        h('label', null, t('条目名称', 'Entry name')),
        h('input', {
          type: 'text',
          className: 'pl-grow',
          maxLength: 100,
          required: true,
          value: cabName,
          onChange: (e) => setCabName(e.target.value),
        })),
      h('div', { className: 'pl-field' },
        h('label', null, t('提示词内容', 'Prompt text')),
        h('textarea', {
          className: 'pl-grow',
          rows: 6,
          maxLength: 8000,
          required: true,
          value: cabText,
          onChange: (e) => setCabText(e.target.value),
        })),
      h('div', { className: 'pl-row' },
        h('button', { type: 'submit', className: 'pl-primary', disabled: isBusy || cabSaving }, cabSaving ? t('保存中…', 'Saving…') : t('保存', 'Save')),
        h('button', { type: 'button', onClick: closeEditor, disabled: cabSaving }, t('取消', 'Cancel')),
        editing ? h('button', { type: 'button', onClick: removeEntry, disabled: isBusy || cabSaving }, t('删除', 'Delete')) : null))
      : null

    const msg = cabMsg
      ? h('div', { className: cabMsg.kind === 'err' ? 'pl-error' : 'pl-muted', role: cabMsg.kind === 'err' ? 'alert' : 'status' }, cabMsg.text)
      : null

    return h('div', { className: 'pl-card pl-stack' },
      h('div', { className: 'pl-row' },
        h('h3', null, t('提示词柜', 'Prompt cabinet')),
        h('button', { type: 'button', className: 'pl-primary', onClick: () => openEditor(null), disabled: cabSaving || cabLoading }, t('添加条目', 'Add entry')),
        h('button', { type: 'button', onClick: loadCabinet, disabled: isBusy || cabLoading || cabSaving }, t('刷新', 'Refresh'))),
      h('div', { className: 'pl-muted' }, t('可拖动卡片或用 ↑/↓ 调整永久顺序；勾选后可在下方已选栏调整生效顺序。融合交给模型改写，前置按已选顺序原样插入开头。', 'Drag cards or use ↑/↓ to change permanent order; adjust checked order below. Blend lets the model rewrite it; Prefix inserts it verbatim at the start in checked order.')),
      selectedBar,
      editor,
      cabLoading && !rows.length
        ? h('div', { className: 'pl-muted' }, t('加载中…', 'Loading…'))
        : (rows.length ? h('div', { className: 'pl-stack' }, rows) : h('div', { className: 'pl-muted' }, t('还没有条目', 'No entries yet'))),
      msg,
      cabNeedsReload ? h('button', { type: 'button', onClick: loadCabinet, disabled: isBusy || cabLoading }, t('重新载入', 'Reload')) : null)
  }

  // ── 顶部二级切换条 ────────────────────────────────────────────────────────
  const switchBar = h('div', { className: 'pl-row' },
    [['tags', t('标签查询', 'Tags')], ['characters', t('角色查询', 'Characters')], ['vault', t('提示词柜', 'Prompt cabinet')]]
      .map(([id, label]) => h('button', {
        key: id,
        type: 'button',
        className: activeView === id ? 'pl-primary' : '',
        'aria-pressed': activeView === id,
        onClick: () => switchTo(id),
      }, label)))

  return h('div', { className: 'pl-stack' },
    switchBar,
    activeView === 'tags'
      ? renderTagPanel()
      : activeView === 'characters'
        ? renderCharPanel()
        : renderCabinetPanel())
}
