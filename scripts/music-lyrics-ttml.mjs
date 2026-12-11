/**
 * Apple Music 风格 TTML 歌词解析（AMLL TTML 词库用这个格式）。
 * 输出与本地 LRC 相同的行结构，额外带逐字时间、翻译与罗马音。
 */

const TIME = /^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?$/

/** "00:01.737" / "01:02.189" / "00:00:01.737" → 秒 */
export function ttmlSeconds(value) {
  const match = String(value || '').trim().match(TIME)
  if (!match) return null
  const [, hours, minutes, seconds, fraction] = match
  const base = Number(hours || 0) * 3600 + Number(minutes) * 60 + Number(seconds)
  const ms = fraction ? Number(`0.${fraction}`) : 0
  return Math.round((base + ms) * 1000) / 1000
}

/** 解析 <p> 里的 <span>：正文按音节、翻译与罗马音单独取。 */
function parseParagraph(body, begin) {
  const words = []
  let translation = ''
  let roman = ''
  const spanPattern = /<span\b([^>]*)>([\s\S]*?)<\/span>/g
  let match
  let lastEnd = 0
  while ((match = spanPattern.exec(body))) {
    // 标在 span 之间的空格属于上一段歌词，补回去
    const between = body.slice(lastEnd, match.index)
    if (words.length && /\s/.test(between)) words[words.length - 1].text += ' '
    lastEnd = spanPattern.lastIndex
    const attrs = match[1]
    // 音节里的空格是歌词的一部分，不能 trim 掉
    const text = decodeEntities(match[2].replace(/<[^>]*>/g, ''))
    if (!text) continue
    const role = (attrs.match(/ttm:role="([^"]*)"/) || [])[1] || ''
    if (role === 'x-translation') { translation = text; continue }
    if (role === 'x-roman') { roman = text; continue }
    if (role === 'x-bg') continue
    const start = ttmlSeconds((attrs.match(/begin="([^"]*)"/) || [])[1])
    const end = ttmlSeconds((attrs.match(/end="([^"]*)"/) || [])[1])
    words.push({ time: start ?? begin, end: end ?? start ?? begin, text })
  }
  // 去掉 <span>/<br> 等标签后的纯文本
  let text = decodeEntities(body.replace(/<span\b[^>]*ttm:role="x-(?:translation|roman)"[^>]*>[\s\S]*?<\/span>/g, '').replace(/<[^>]*>/g, '')).trim()
  return { words, translation, roman, text }
}

function decodeEntities(value) {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
}

/**
 * @param {string} ttml
 * @returns {{ status: 'synced'|'not-found', lines: Array<{time:number,end:number,text:string,words:Array<{time:number,end:number,text:string}>,translation?:string,roman?:string}> }}
 */
export function parseTTML(ttml) {
  const source = String(ttml || '')
  if (!source.includes('<tt')) return { status: 'not-found', lines: [] }
  const lines = []
  const pattern = /<p\b([^>]*)>([\s\S]*?)<\/p>/g
  let match
  while ((match = pattern.exec(source))) {
    const attrs = match[1]
    const begin = ttmlSeconds((attrs.match(/begin="([^"]*)"/) || [])[1])
    if (begin === null) continue
    const endAttr = ttmlSeconds((attrs.match(/end="([^"]*)"/) || [])[1])
    const { words, translation, roman, text } = parseParagraph(match[2], begin)
    const plain = text || words.map((word) => word.text).join('')
    if (!plain) continue
    const line = { time: begin, end: endAttr ?? (words.length ? words[words.length - 1].end : begin), text: plain }
    if (words.length) line.words = words
    if (translation) line.translation = translation
    if (roman) line.roman = roman
    lines.push(line)
  }
  if (!lines.length) return { status: 'not-found', lines: [] }
  lines.sort((a, b) => a.time - b.time)
  return { status: 'synced', lines }
}
