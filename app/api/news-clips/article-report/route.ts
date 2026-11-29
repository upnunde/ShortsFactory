import { NextResponse } from "next/server"

import type { NewsIssueArticle } from "@/lib/news-clips/issues"
import {
  extractArticleAngles,
  writeArticleReportScript,
  type ArticleIssue,
} from "@/lib/server/news-clips/article-report"
import { readIssueArticles } from "@/lib/server/news-clips/articles"
import { newsChannelId } from "@/lib/server/news-clips/channels"
import {
  validRenderJobId,
  writeNewsRenderProgress,
} from "@/lib/server/news-clips/render-progress"
import { readNewsClipSettings } from "@/lib/server/news-clips/settings"

export const runtime = "nodejs"

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null
  const profileId = newsChannelId(body?.profileId)
  if (!profileId) {
    return NextResponse.json(
      { message: "뉴스 채널을 먼저 선택해 주세요." },
      { status: 400 }
    )
  }
  const issue = normalizeIssue(body?.issue)
  const articles = normalizeArticles(
    (body?.issue as { articles?: unknown } | undefined)?.articles
  )
  if (!issue || articles.length === 0) {
    return NextResponse.json(
      { message: "1번에서 기사 이슈를 먼저 선택해 주세요." },
      { status: 400 }
    )
  }
  const jobId = validRenderJobId(body?.jobId) ? body.jobId : ""
  const progress = (percent: number, label: string) =>
    jobId ? writeNewsRenderProgress(jobId, percent, label) : Promise.resolve()
  const settings = await readNewsClipSettings(profileId)
  try {
    await progress(10, "기사 본문 읽는 중")
    const contents = await readIssueArticles(articles)
    if (!contents.some((article) => article.text)) {
      return NextResponse.json(
        {
          message:
            "기사 본문을 읽지 못했습니다. 잠시 후 다시 시도하거나 다른 이슈를 선택해 주세요.",
        },
        { status: 422 }
      )
    }
    if (body?.action === "script") {
      const angle = body.angle as Record<string, unknown> | undefined
      const title = typeof angle?.title === "string" ? angle.title.trim() : ""
      if (!title) {
        return NextResponse.json(
          { message: "2번에서 핵심 주제를 선택해 주세요." },
          { status: 400 }
        )
      }
      await progress(40, "대본 작성 중")
      const script = await writeArticleReportScript({
        issue,
        angle: {
          title,
          summary: typeof angle?.summary === "string" ? angle.summary : "",
          evidence: typeof angle?.evidence === "string" ? angle.evidence : "",
          keywords: Array.isArray(angle?.keywords)
            ? angle.keywords.filter(
                (keyword): keyword is string => typeof keyword === "string"
              )
            : [],
        },
        articles: contents,
        settings,
        previousScript:
          typeof body.previousScript === "string" ? body.previousScript : "",
      })
      await progress(100, "완료")
      return NextResponse.json({ script })
    }
    await progress(40, "핵심 주제 정리 중")
    const angles = await extractArticleAngles({
      issue,
      articles: contents,
      channelDirection: settings.issueSearchGuidance,
      focus:
        typeof body?.focus === "string" ? body.focus.trim().slice(0, 300) : "",
    })
    if (angles.length === 0) {
      return NextResponse.json(
        {
          message:
            "기사에서 핵심 주제를 정리하지 못했습니다. 다시 분석해 주세요.",
        },
        { status: 422 }
      )
    }
    await progress(100, "완료")
    return NextResponse.json({
      angles,
      articles: contents.map(({ title, source, url }) => ({
        title,
        source,
        url,
      })),
    })
  } catch {
    return NextResponse.json(
      {
        message:
          body?.action === "script"
            ? "기사 내용으로 대본을 만들지 못했습니다."
            : "기사에서 핵심 주제를 정리하지 못했습니다.",
      },
      { status: 500 }
    )
  }
}

function normalizeIssue(value: unknown): ArticleIssue | null {
  if (!value || typeof value !== "object") return null
  const record = value as Record<string, unknown>
  const title = typeof record.title === "string" ? record.title.trim() : ""
  if (!title) return null
  return {
    title: title.slice(0, 160),
    keywords: Array.isArray(record.keywords)
      ? record.keywords
          .filter((keyword): keyword is string => typeof keyword === "string")
          .slice(0, 8)
      : [],
    recommendationReason:
      typeof record.recommendationReason === "string"
        ? record.recommendationReason.slice(0, 300)
        : "",
  }
}

function normalizeArticles(value: unknown): NewsIssueArticle[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return []
    const record = item as Record<string, unknown>
    const url = typeof record.url === "string" ? record.url.trim() : ""
    const title = typeof record.title === "string" ? record.title.trim() : ""
    if (!/^https?:\/\//.test(url) || !title) return []
    return [
      {
        url,
        title: title.slice(0, 200),
        source: typeof record.source === "string" ? record.source : "",
        publishedAt:
          typeof record.publishedAt === "string" ? record.publishedAt : "",
      },
    ]
  })
}
