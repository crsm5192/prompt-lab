/**
 * MOSS-Image 反推的「bbox 分区写法」。
 *
 * 来自社区 reverse-image-prompt 规范的 MOSS 适配版：positive 写成三段式英文正文
 * （全局段 → 主体段 → 若干 [bbox:x1,y1,x2,y2] 区域段），坐标是 0–1000 的千分坐标，
 * 原点在左上角。原规范里的 [文字::数值] 权重和画师前缀属于 Noob2 写法，
 * MOSS 不适用，这里不提供。
 */

/** 给模型看的 bbox 分区写法说明（放进用户消息，避免长系统提示被忽略）。 */
export function bboxInstruction() {
  return '【MOSS bbox 分区写法（本次 positive 必须按此写，不是 JSON）】'
    + 'positive 只写英文正文：不加标题、序号、markdown 或解释，段落之间空一行（\\n\\n）。整篇分三部分：\n'
    + '① 全局段：一段连贯英文。先写媒介与画幅比例、视角、整体场景；再写最关键的一条构图关系（谁和谁、什么和什么如何相对）；'
    + '然后写主色调：按画面占比列出约 6 组颜色，每组是英文颜色名 + #RRGGBB 十六进制 + 占比百分比，占比之和约 100%；'
    + '最后写光源方向与明暗、笔触或材质、画框边缘的状态。\n'
    + '② 主体段：先写逗号分隔的英文短标签串并以句号收尾，再在同一段用自然语言锁定主体数量、外观、动作和独有细节；'
    + '多人时逐人分句，不把一个人的特征写到另一人身上。\n'
    + '③ 区域段：每个区域段单独一段，以 [bbox:x1,y1,x2,y2] 开头，后接英文描述，以分号 ; 结束。'
    + '顺序：主体整体 → 环境结构 → 重要分区 → 特写细节 → 边缘细节；每段先定位元素，再写它与相邻元素的关系、遮挡与受光；'
    + '每段只补充新信息，不重复别段已写的内容。复杂画面约 6–10 个区域，简单画面 2–4 个；[bbox:0,0,1000,1000] 表示整幅画面或背景。\n'
    + '坐标规则：千分坐标，0–1000 的整数，原点在画布左上角，x 向右、y 向下；只框住该元素可见的范围，允许重叠与嵌套；'
    + '必须 0 ≤ x1 < x2 ≤ 1000 且 0 ≤ y1 < y2 ≤ 1000；不写小数、百分比或像素。\n'
    + '禁止：不写 [文字::数值] 权重；不写画师名、artist: 或 @ 标签；不写质量词与 safe / nsfw 分档；不写 caption of 之类的介绍语。'
    + '画面内可读的文字原样用引号保留。'
}

const BBOX_TOKEN = /\[\s*bbox\s*:\s*([^\]]*)\]/gi
const WEIGHT_TOKEN = /\[[^\[\]\n]+?::\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)\s*\]/

/** 检查 bbox 分区写法的结果文本。issues 阻断验收，advisories 只提示。 */
export function checkBboxOutput(text) {
  const value = String(text ?? '').trim()
  const issues = []
  const advisories = []
  if (!value) return { valid: true, issues, advisories, bboxCount: 0 }
  if (value.startsWith('{')) {
    issues.push('本次选了 MOSS bbox 分区写法：positive 写英文正文，不能写 JSON Layout')
    return { valid: false, issues, advisories, bboxCount: 0 }
  }
  const matches = [...value.matchAll(BBOX_TOKEN)]
  if (!matches.length) issues.push('bbox 分区写法至少需要一个 [bbox:x1,y1,x2,y2] 区域段')
  for (const match of matches) {
    const raw = match[0]
    const coords = match[1].split(',').map((part) => part.trim())
    if (coords.length !== 4 || !coords.every((part) => /^-?\d+$/.test(part))) {
      issues.push(`bbox 坐标须为 4 个 0–1000 的整数：${raw}`)
      continue
    }
    const [x1, y1, x2, y2] = coords.map(Number)
    if (x1 < 0 || y1 < 0 || x2 > 1000 || y2 > 1000 || x1 >= x2 || y1 >= y2) {
      issues.push(`bbox 坐标越界或顺序错误（${raw}）：须 0 ≤ x1 < x2 ≤ 1000、0 ≤ y1 < y2 ≤ 1000，原点在左上角`)
      continue
    }
    const rest = value.slice(match.index + raw.length)
    const desc = (rest.split('\n')[0] || '').trim()
    if (!desc) issues.push(`bbox 后缺少区域描述：${raw}`)
    else if (!/[;；]\s*$/.test(desc)) advisories.push(`bbox 区域段建议以分号 ; 结尾：${raw}`)
  }
  if (WEIGHT_TOKEN.test(value.replace(BBOX_TOKEN, ''))) {
    advisories.push('检测到 [文字::数值] 权重；MOSS bbox 分区写法不使用权重，请按普通文字写')
  }
  return { valid: issues.length === 0, issues, advisories, bboxCount: matches.length }
}
