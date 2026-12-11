import { createHash } from "node:crypto"

import { NextResponse } from "next/server"

import { isPrimarilyKorean } from "@/lib/news-clips/language"
import { parseTranscript } from "@/lib/news-clips/transcript"
import { transcriptHasExplicitTimestamps } from "@/lib/news-clips/transcript-storage"
import { extractNewsAngles } from "@/lib/server/news-clips/angles"
import { newsChannelId } from "@/lib/server/news-clips/channels"
import { readNewsClipSettings } from "@/lib/server/news-clips/settings"
import {
  downloadApprovedSource,
  readAnglesCache,
  readSource,
  readStoredTranscript,
  writeAnglesCache,
  writeStoredTranscript,
} from "@/lib/server/news-clips/source-store"
import { transcribeWithLocalWhisper } from "@/lib/server/news-clips/whisper"
import { detectAudioSilence } from "@/lib/server/news-clips/vad"
import { extractVideoSummaryPlan } from "@/lib/server/news-clips/video-summary"
import { videoSummaryPlanToAutomaticSelection } from "@/lib/news-clips/video-summary"
import type { IssueAngleContext } from "@/lib/news-clips/issue-angle-context"

export const runtime = "nodejs"

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    sourceId?: unknown
    profileId?: unknown
    productionMode?: unknown
    sourceSelectionMode?: unknown
    issueTitle?: unknown
    issueContext?: unknown
    directSource?: unknown
    focus?: unknown
    refresh?: unknown
    fresh?: unknown
  } | null
  const productionMode =
    body?.productionMode === "buildup2" ? "buildup2" : "report"
  const sourceSelectionMode =
    productionMode === "buildup2" &&
    body?.sourceSelectionMode === "video-summary"
      ? "video-summary"
      : "single-range"
  const directSource = body?.directSource === true
  const issueContext = normalizeIssueContext(body?.issueContext)
  const focus =
    typeof body?.focus === "string" ? body.focus.trim().slice(0, 300) : ""
  const fresh = body?.fresh === true
  const sourceId = typeof body?.sourceId === "string" ? body.sourceId : ""
  let source = await readSource(sourceId)
  if (!source || !source.approved) {
    return NextResponse.json(
      { message: "먼저 원본 영상을 승인해 주세요." },
      { status: 400 }
    )
  }
  if (source.requiresUpload && source.originalUrl) {
    source = (await downloadApprovedSource(sourceId)) ?? source
  }
  if (!source.localFile) {
    return NextResponse.json(
      { message: "원본 영상 파일이 없습니다." },
      { status: 422 }
    )
  }
  const settings = await readNewsClipSettings(newsChannelId(body?.profileId))
  let transcript = (await readStoredTranscript(sourceId)) || ""
  // 원본 SRT/VTT가 있으면 전체 영상 Whisper 캐시로 덮어쓰지 않는다.
  // 빌드업형인데 시간 정보가 전혀 없을 때만 단어 시간 STT를 만든다.
  if (
    productionMode === "buildup2" &&
    source.localFile &&
    !transcriptHasExplicitTimestamps(transcript)
  ) {
    try {
      transcript = await transcribeWithLocalWhisper(source.localFile, source.id)
      await writeStoredTranscript(source.id, transcript)
    } catch {
      // 로컬 Whisper를 쓸 수 없을 때만 첨부/플랫폼 자막으로 계속한다.
    }
  }
  if (!transcript) {
    try {
      transcript = await transcribeWithLocalWhisper(source.localFile, source.id)
      await writeStoredTranscript(source.id, transcript)
    } catch {
      transcript = ""
    }
  }
  if (!transcript) {
    return NextResponse.json(
      {
        message:
          "원본 자막에 접근할 수 없습니다. 자막을 함께 올리거나 다시 시도해 주세요.",
      },
      { status: 422 }
    )
  }
  const parsedTranscript = parseTranscript(transcript)
  const spokenText = parsedTranscript.map((segment) => segment.text).join(" ")
  if (!isPrimarilyKorean(spokenText)) {
    return NextResponse.json(
      {
        message:
          "영어로 작성된 원본은 제외됩니다. 한국어 기사나 영상을 선택해 주세요.",
      },
      { status: 422 }
    )
  }
  const cacheKey = createHash("sha256")
    .update(
      JSON.stringify({
        version: "angles-v6-main-issue-first-40-90",
        productionMode,
        sourceSelectionMode,
        directSource,
        issueTitle:
          typeof body?.issueTitle === "string" ? body.issueTitle.trim() : "",
        issueContext,
        focus,
        sourceTitle: source.title,
        titleCardSeconds: settings.titleCardSeconds,
        transcript: createHash("sha256").update(transcript).digest("hex"),
      })
    )
    .digest("hex")
  if (body?.refresh !== true && !fresh) {
    const cached = await readAnglesCache(source.id)
    if (
      cached &&
      typeof cached === "object" &&
      (cached as { cacheKey?: unknown }).cacheKey === cacheKey &&
      Array.isArray((cached as { angles?: unknown }).angles) &&
      Array.isArray((cached as { transcript?: unknown }).transcript)
    ) {
      return NextResponse.json({
        ...(cached as object),
        sourceChannel: source.channel,
        sourceTitle: source.title,
        cached: true,
      })
    }
  }
  try {
    // 무음 탐지는 AI 핵심 내용 분석과 서로 독립적이다. 직렬로 기다리지
    // 않고 함께 시작해 긴 영상에서도 분석 뒤 추가 대기가 생기지 않게 한다.
    const detectedSilencesPromise = detectAudioSilence(source.localFile).catch(
      () => []
    )
    if (sourceSelectionMode === "video-summary") {
      const [plan, detectedSilences] = await Promise.all([
        extractVideoSummaryPlan(transcript, {
          sourceId: source.id,
          sourceTitle: source.title,
          focus,
          concurrency: 4,
          // 서두·마무리가 끄지면 최종본이 40초 아래로 짧아지던
          // 문제를 막기 위해 원본 본문 자체를 40초 이상 확보한다.
          // 원본 전체 발화가 40초보다 짧으면 있는 핵심만 사용한다.
          minDurationSeconds: 40,
          targetDurationSeconds: 55,
          maxDurationSeconds: Math.max(
            60,
            90 - settings.titleCardSeconds - 12
          ),
        }),
        detectedSilencesPromise,
      ])
      const automaticSelection = videoSummaryPlanToAutomaticSelection(
        plan,
        parsedTranscript
      )
      if (!automaticSelection) {
        return NextResponse.json(
          { message: "전체 영상에서 관련 구간을 찾지 못했습니다." },
          { status: 422 }
        )
      }
      const result = {
        cacheKey,
        transcript: parsedTranscript,
        angles: [automaticSelection],
        sourceOverview: plan.overallSummary,
        detectedSilences,
        sourceChannel: source.channel,
        sourceTitle: source.title,
      }
      if (!fresh) await writeAnglesCache(source.id, result)
      return NextResponse.json({ ...result, cached: false })
    }
    const [angles, detectedSilences] = await Promise.all([
      extractNewsAngles(transcript, {
        productionMode,
        sourceTitle: source.title,
        issueTitle:
          typeof body?.issueTitle === "string" ? body.issueTitle.trim() : "",
        issueContext,
        directSource,
        focus,
      }),
      detectedSilencesPromise,
    ])
    if (angles.length === 0) {
      return NextResponse.json(
        { message: "원본에서 선택할 핵심 내용을 찾지 못했습니다." },
        { status: 422 }
      )
    }
    const result = {
      cacheKey,
      transcript: parsedTranscript,
      angles,
      detectedSilences,
      sourceChannel: source.channel,
      sourceTitle: source.title,
    }
    if (!fresh) await writeAnglesCache(source.id, result)
    return NextResponse.json({ ...result, cached: false })
  } catch (error) {
    const code = error instanceof Error ? error.message : ""
    if (code === "no-credit") {
      return NextResponse.json(
        { message: "클로드 크레딧이 없습니다. 충전한 뒤 링크를 다시 넣어 주세요." },
        { status: 402 }
      )
    }
    if (code === "no-key" || code === "rejected-key") {
      return NextResponse.json(
        { message: "클로드 키를 확인하지 못했습니다." },
        { status: 401 }
      )
    }
    return NextResponse.json(
      {
        message:
          sourceSelectionMode === "video-summary"
            ? "영상 전체 요약을 만들지 못했습니다. 다시 분석해 주세요."
            : "핵심 각도를 만들지 못했습니다.",
      },
      { status: 500 }
    )
  }
}

function normalizeIssueContext(value: unknown): IssueAngleContext | null {
  if (!value || typeof value !== "object") return null
  const context = value as Record<string, unknown>
  const title =
    typeof context.title === "string" ? context.title.trim().slice(0, 120) : ""
  if (!title) return null
  const strings = (input: unknown, limit: number, length: number) =>
    Array.isArray(input)
      ? input
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim().slice(0, length))
          .filter(Boolean)
          .slice(0, limit)
      : []
  return {
    title,
    keywords: strings(context.keywords, 8, 60),
    recommendationReason:
      typeof context.recommendationReason === "string"
        ? context.recommendationReason.trim().slice(0, 300)
        : "",
    articleTitles: strings(context.articleTitles, 5, 180),
  }
}
