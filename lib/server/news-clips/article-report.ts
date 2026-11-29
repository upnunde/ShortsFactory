import { claudeText } from "@/lib/server/anthropic"
import { reportVoiceRules } from "@/lib/server/news-clips/analyze"
import type { IssueArticleContent } from "@/lib/server/news-clips/articles"
import {
  normalizeAngleOptions,
  type NewsAngleOption,
} from "@/lib/news-clips/angles"
import type { NewsClipSettings } from "@/lib/news-clips/types"
import { factsForSelectedTopic } from "@/lib/news-clips/article-facts"

export type ArticleIssue = {
  title: string
  keywords: string[]
  recommendationReason: string
}

export async function extractArticleAngles(input: {
  issue: ArticleIssue
  articles: IssueArticleContent[]
  channelDirection: string
  focus: string
}): Promise<NewsAngleOption[]> {
  const response = await claudeText(
    [
      "너는 기사 본문에서 핵심 내용만 분류하는 편집자다.",
      "기사 전체를 읽고, 이 기사가 전하는 핵심 내용을 서로 겹치지 않게 2~5개로 나눈다.",
      "각 항목은 쇼츠 제목 아이디어가 아니다. 기사에 실제로 있는 하나의 핵심 주장이다.",
      "누가 무엇을 말했는지, 어떤 숫자나 사실이 그 주장을 받치는지가 항목마다 달라야 한다.",
      "issue.title이 말하는 이번 사건 안의 내용만 고른다. 기사에 스치듯 나온 다른 사건, 과거 이력, 다른 인물 이야기로 항목을 만들지 않는다.",
      "본문에 없는 사실은 만들지 않는다. 본문이 비어 있으면 그 기사의 제목만 참고하고 세부 사실은 추측하지 않는다.",
      "title은 그 핵심을 알아듣기 쉽게 한 줄로 말한다. 새 해석이나 자극적인 표현을 붙이지 않는다.",
      "summary는 그 핵심이 기사에서 어떻게 뒷받침되는지 1~2문장으로 적는다.",
      "evidence는 그 핵심을 증명하는 기사 문장을 그대로 인용한다. 인용할 문장이 없으면 그 항목을 만들지 않는다.",
      "keywords는 그 인용에서 확인되는 핵심어 2~4개다.",
      "channelDirection은 항목 순서만 정한다. 채널 방향과 더 맞는 핵심을 앞에 둔다. 사실 내용은 바꾸지 않는다.",
      input.focus
        ? "focus는 사용자가 원하는 핵심이다. 같은 사건 안에서 focus와 가장 가까운 항목을 첫 번째로 둔다."
        : "",
      "JSON 배열만 출력한다: [{id:string,title:string,summary:string,evidence:string,keywords:string[]}]",
    ]
      .filter(Boolean)
      .join("\n"),
    JSON.stringify({
      issue: input.issue,
      channelDirection: input.channelDirection,
      focus: input.focus,
      articles: input.articles.map((article) => ({
        title: article.title,
        source: article.source,
        text: article.text,
      })),
    }),
    2400
  )
  return normalizeAngleOptions(JSON.parse(stripFence(response))).map(
    (angle) => ({ ...angle, sourceStart: 0, sourceEnd: 0 })
  )
}

export async function writeArticleReportScript(input: {
  issue: ArticleIssue
  angle: Pick<NewsAngleOption, "title" | "summary" | "keywords" | "evidence">
  articles: IssueArticleContent[]
  settings: NewsClipSettings
  previousScript?: string
}) {
  const previousScript = input.previousScript?.trim().slice(0, 1200) ?? ""
  const supportingFacts = factsForSelectedTopic(input.articles, input.angle)
  const response = await claudeText(
    [
      "너는 뉴스스토리 채널의 짧은 시사 논평을 쓰는 작가다.",
      "채팅에서 가이드를 주고 대본을 맡기듯, 고른 핵심 하나만을 그 가이드에 맞게 말로 푼다.",
      "selectedTopic이 이번 대본의 전부다. 도입부터 마지막 질문까지 이 핵심만 말한다.",
      "supportingFacts에 있는 문장만 사실 근거로 쓴다. 목록에 없는 사건, 숫자, 발언은 넣지 않는다.",
      "selectedTopic.evidence의 발언이나 수치는 대본 안에 반드시 풀어 넣는다. 빠뜨리거나 다른 문장으로 바꾸지 않는다.",
      "구성은 네 단계다. 1) 고른 핵심이 무슨 일인지 한두 문장으로 연다. 2) evidence의 발언·수치를 그대로 전달한다. 3) channelDirection에 맞게 그 핵심만 짧게 평가한다. 4) 그 핵심을 묻는 질문과 '댓글로 남겨줘.'로 끝낸다.",
      "다른 핵심 내용을 한 편에 섞지 않는다. 기사에 더 자극적인 다른 이야기가 있어도 넘어가지 않는다.",
      "channelDirection으로 누구를 옹호하고 무엇을 비판할지 정한다. 기사 주인공이라는 이유만으로 비판하지 않는다.",
      ...reportVoiceRules(input.settings),
      previousScript
        ? "previousScript는 직전에 쓴 대본이다. 같은 핵심이라도 도입 첫 문장부터 다르게 다시 쓴다."
        : "",
      "JSON 객체만 출력한다: {script:string}",
    ]
      .filter(Boolean)
      .join("\n"),
    JSON.stringify({
      channelDirection: input.settings.issueSearchGuidance,
      issue: { title: input.issue.title },
      selectedTopic: input.angle,
      supportingFacts,
      ...(previousScript ? { previousScript } : {}),
    }),
    1600
  )
  const value = JSON.parse(stripFence(response)) as { script?: unknown }
  const script = typeof value.script === "string" ? value.script.trim() : ""
  if (!script) throw new Error("empty-report")
  return script
}

function stripFence(value: string) {
  return value
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim()
}
