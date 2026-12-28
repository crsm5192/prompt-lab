/**
 * DSH Client 构建脚本：把 dsh/ui/*.js 拼成一个浏览器模块，输出 dsh/client.js。
 * 仅使用 Node 内置模块；导出 buildClient() 返回最终字符串；支持 --check 只校验不写盘。
 * 用法：node dsh/build-client.mjs [--check]
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { Script } from 'node:vm'

const HERE = dirname(fileURLToPath(import.meta.url))
const UI_DIR = join(HERE, 'ui')
const OUT_FILE = join(HERE, 'client.js')
const SOURCES = ['../../web/public/layout-canvas.js', 'app.js', 'composer.js', 'library.js', 'settings.js']
const MODULE_ID = 'prompt-lab-dsh'

function readSource(name) {
  const file = join(UI_DIR, name)
  if (!existsSync(file)) throw new Error('缺少 UI 源文件：' + file)
  return readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
}

/** 语法预验：只做 JavaScript 解析，不执行、不模拟 DOM。 */
export function checkSyntax(code, label) {
  try {
    new Script(code, { filename: label || 'client.js' })
    return { ok: true }
  } catch (error) {
    return { ok: false, message: String(error && error.message ? error.message : error) }
  }
}

/** 构建最终 Client 模块字符串（window.__ModuleLoader__.load 工厂格式）。 */
export function buildClient() {
  const parts = SOURCES.map((name) => {
    const text = readSource(name)
    if (/(^|\n)\s*(import|export)\s/.test(text)) {
      throw new Error('UI 源文件不得包含 import/export 语句：' + name)
    }
    return '\n/* ---- ' + name + ' ---- */\n' + text.replace(/\s+$/, '') + '\n'
  })
  const body = parts.join('')
  return [
    '/* 由 dsh/build-client.mjs 生成，请勿手改；修改 dsh/ui/*.js 后重新运行 node dsh/build-client.mjs */',
    'window.__ModuleLoader__.load({',
    '  id: ' + JSON.stringify(MODULE_ID) + ',',
    '  factory(require) {',
    "    const React = require('react');",
    '    const h = React.createElement;',
    '    let hostCtx = null;',
    body,
    '    function PromptLabView(props) {',
    '      const sessionId = props && props.sessionId ? String(props.sessionId) : \'default\';',
    '      return h(PromptLabApp, { key: sessionId, ctx: hostCtx, sessionId });',
    '    }',
    '    return {',
    "      inject: ['slots', 'locale', 'connection'],",
    '      apply(ctx) {',
    '        hostCtx = ctx;',
    '        ctx.slots.inject(\'conversation.view\', () => ctx.slots.register({',
    '          name: \'conversation.view\',',
    '          id: \'prompt-lab\',',
    '          order: 40,',
    '          label: () => promptLabLabel(hostCtx),',
    '        }, PromptLabView));',
    '      },',
    '    };',
    '  },',
    '});',
    '',
  ].join('\n')
}

function main() {
  const args = process.argv.slice(2)
  const checkOnly = args.includes('--check')
  const code = buildClient()
  const syntax = checkSyntax(code, 'client.js')
  if (!syntax.ok) {
    console.error('SYNTAX FAIL: ' + syntax.message)
    process.exit(1)
  }
  if (checkOnly) {
    if (!existsSync(OUT_FILE)) {
      console.error('CHECK FAIL: 缺少 dsh/client.js，请先运行 node dsh/build-client.mjs')
      process.exit(1)
    }
    const current = readFileSync(OUT_FILE, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
    if (current !== code) {
      console.error('CHECK FAIL: dsh/client.js 与 dsh/ui 源不同步，请重新运行 node dsh/build-client.mjs')
      process.exit(1)
    }
    console.log('CHECK PASS: dsh/client.js 与 dsh/ui 源一致，语法有效，' + code.length + ' 字节')
    return
  }
  writeFileSync(OUT_FILE, code, 'utf8')
  console.log('BUILD OK: 已写入 dsh/client.js，' + code.length + ' 字节，语法有效')
}

const isMain = (() => {
  try { return resolve(process.argv[1] || '') === fileURLToPath(import.meta.url) } catch (e) { return false }
})()
if (isMain) main()
