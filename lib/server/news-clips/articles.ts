import { createHash } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"

import {
  decodeGoogleNewsBatchResponse,
  extractArticleText,
  googleNewsArticleId,
} from "@/lib/news-clips/article-text"
import type { NewsIssueArticle } from "@/lib/news-clips/issues"

export type IssueArticleContent = {
  title: string
  source: string
  url: string
  text: string
}

const cacheRoot = path.join(
  process.cwd(),
  "outputs",
  "news-clips",
  "cache",
  "articles"
)

const BROWSER_HEADERS = {
  "user-agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
  "accept-language": "ko-KR,ko;q=0.9",
}

export async function readIssueArticles(articles: NewsIssueArticle[]) {
  const unique = articles
    .filter(
      (article, index, all) =>
        /^https?:\/\//.test(article.url) &&
        all.findIndex((other) => other.url === article.url) === index
    )
    .slice(0, 5)
  return Promise.all(unique.map(readIssueArticle))
}

async function readIssueArticle(
  article: NewsIssueArticle
): Promise<IssueArticleContent> {
  const cachePath = path.join(
    cacheRoot,
    `${createHash("sha256").update(article.url).digest("hex").slice(0, 24)}.json`
  )
  const cached = await readCachedArticle(cachePath)
  if (cached) return cached
  let url = article.url
  let text = ""
  try {
    url = await resolveArticleUrl(article.url)
    if (googleNewsArticleId(url)) throw new Error("article-url-unresolved")
    const response = await fetch(url, {
      headers: BROWSER_HEADERS,
      redirect: "follow",
      signal: AbortSignal.timeout(10_000),
    })
    if (response.ok) text = extractArticleText(await response.text())
  } catch {
    text = ""
  }
  const content = {
    title: article.title,
    source: article.source,
    url,
    text,
  }
  // 본문을 읽지 못한 결과는 저장하지 않는다. 다음 시도에서 다시 읽는다.
  if (text) {
    await mkdir(cacheRoot, { recursive: true })
    await writeFile(cachePath, `${JSON.stringify(content, null, 2)}\n`)
  }
  return content
}

async function resolveArticleUrl(url: string) {
  const id = googleNewsArticleId(url)
  if (!id) return url
  const page = await fetch(`https://news.google.com/rss/articles/${id}`, {
    headers: BROWSER_HEADERS,
    signal: AbortSignal.timeout(10_000),
  }).then((response) => response.text())
  const signature = page.match(/data-n-a-sg="([^"]+)"/)?.[1]
  const timestamp = page.match(/data-n-a-ts="([^"]+)"/)?.[1]
  if (!signature || !timestamp) return url
  const request = JSON.stringify([
    "garturlreq",
    [
      [
        "X",
        "X",
        ["X", "X"],
        null,
        null,
        1,
        1,
        "US:en",
        null,
        1,
        null,
        null,
        null,
        null,
        null,
        0,
        1,
      ],
      "X",
      "X",
      1,
      [1, 1, 1],
      1,
      1,
      null,
      0,
      0,
      null,
      0,
    ],
    id,
    Number(timestamp),
    signature,
  ])
  const response = await fetch(
    "https://news.google.com/_/DotsSplashUi/data/batchexecute",
    {
      method: "POST",
      headers: {
        ...BROWSER_HEADERS,
        "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
      },
      body: new URLSearchParams({
        "f.req": JSON.stringify([[["Fbv4je", request, null, "generic"]]]),
      }),
      signal: AbortSignal.timeout(10_000),
    }
  )
  return decodeGoogleNewsBatchResponse(await response.text()) || url
}

async function readCachedArticle(file: string) {
  try {
    const value = JSON.parse(
      await readFile(file, "utf8")
    ) as IssueArticleContent
    return value.text ? value : null
  } catch {
    return null
  }
}
