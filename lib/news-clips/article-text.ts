const MAX_ARTICLE_CHARACTERS = 4000

const BOILERPLATE =
  /무단\s*전재|재배포\s*금지|저작권자|copyright|구독|기자\s*=|@[a-z0-9.-]+\.[a-z]{2,}|로그인|회원가입|광고/i

// 관련 기사 목록·메뉴 제목과 본문 문장을 구분한다. 본문은 서술형 종결로 끝난다.
const SENTENCE_ENDING = /(?:다|요|까|죠|음|함|임)[.?!]?["'”’)]*\s*$/

export function extractArticleText(html: string) {
  const cleaned = html.replace(
    /<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>/gi,
    " "
  )
  const seen = new Set<string>()
  const sentences = cleaned
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "\n")
    .split("\n")
    .map((line) => decodeEntities(line).replace(/\s+/g, " ").trim())
    .filter((line) => {
      if (line.length < 40 || !/[가-힣]/.test(line)) return false
      if (BOILERPLATE.test(line) || !SENTENCE_ENDING.test(line)) return false
      if (seen.has(line)) return false
      seen.add(line)
      return true
    })
  const body = sentences.join("\n").slice(0, MAX_ARTICLE_CHARACTERS).trim()
  if (body) return body
  return decodeEntities(metaContent(html, "og:description")).trim()
}

export function googleNewsArticleId(url: string) {
  try {
    const parsed = new URL(url)
    if (parsed.hostname !== "news.google.com") return ""
    const match = parsed.pathname.match(/\/articles\/([^/]+)$/)
    return match?.[1] ?? ""
  } catch {
    return ""
  }
}

export function decodeGoogleNewsBatchResponse(text: string) {
  const match = text.match(/\[\\"garturlres\\",\\"(https?:[^"\\]+)\\"/)
  return match?.[1] ?? ""
}

function metaContent(html: string, property: string) {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const name = tag.match(/(?:property|name)=["']([^"']+)["']/i)?.[1]
    if (name?.toLowerCase() !== property) continue
    return tag.match(/content=["']([^"']*)["']/i)?.[1] ?? ""
  }
  return ""
}

function decodeEntities(value: string) {
  return value
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, code: string) =>
      String.fromCharCode(Number(code))
    )
    .replace(/&amp;/g, "&")
}
