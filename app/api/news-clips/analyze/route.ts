import { createHash } from "node:crypto"

import { NextResponse } from "next/server"

import { newsRenderSettingsKey } from "@/lib/news-clips/render-key"
import { isPrimarilyKorean } from "@/lib/news-clips/language"
import { scoreSourceRelevance } from "@/lib/news-clips/source-relevance"
import { normalizeSourceAssemblyRanges } from "@/lib/news-clips/source-assembly"
import {
  analyzeNewsTranscript,
  selectNewsTranscriptRange,
} from "@/lib/server/news-clips/analyze"
import {
  parseTranscript,
  normalizeKoreanRecognitionText,
  serializeTranscript,
  updateTranscriptSegmentText,
} from "@/lib/news-clips/transcript"
import { selectTranscriptRangeReplacement } from "@/lib/news-clips/transcript-quality"
import { newsChannelId } from "@/lib/server/news-clips/channels"
import { readNewsClipSettings } from "@/lib/server/news-clips/settings"
import {
  downloadApprovedSource,
  readAnalysisCache,
  readSource,
  readStoredTranscript,
  writeAnalysisCache,
  writeStoredTranscript,
} from "@/lib/server/news-clips/source-store"
import {
  transcribeRangeWithLocalWhisper,
  transcribeWithLocalWhisper,
} from "@/lib/server/news-clips/whisper"
import { detectAudioSilence } from "@/lib/server/news-clips/vad"
import {
  validRenderJobId,
  writeNewsRenderProgress,
} from "@/lib/server/news-clips/render-progress"
import type { RemovedRange } from "@/lib/news-clips/types"

export const runtime = "nodejs"

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    sourceId?: unknown
    profileId?: unknown
    transcript?: unknown
    useClaude?: unknown
    reselect?: unknown
    fresh?: unknown
    supportingSourceIds?: unknown
    issueTitle?: unknown
    issueKeywords?: unknown
    issueReason?: unknown
    issueArticleTitles?: unknown
    supplementalContext?: unknown
    productionMode?: unknown
    directSource?: unknown
    angleTitle?: unknown
    angleSummary?: unknown
    angleKeywords?: unknown
    angleSourceStart?: unknown
    angleSourceEnd?: unknown
    angleSourceRanges?: unknown
    previousTitle?: unknown
    previousTitles?: unknown
    previousScript?: unknown
    jobId?: unknown
  } | null
  const jobId = validRenderJobId(body?.jobId) ? body.jobId : ""
  const progress = (percent: number, label: string) =>
    jobId ? writeNewsRenderProgress(jobId, percent, label) : Promise.resolve()
  await progress(2, "요청 확인 중")
  const productionMode =
    body?.productionMode === "buildup2" ? "buildup2" : "report"
  const directSource = body?.directSource === true
  const angleTitle =
    typeof body?.angleTitle === "string" ? body.angleTitle.trim() : ""
  const angleSummary =
    typeof body?.angleSummary === "string" ? body.angleSummary.trim() : ""
  const angleKeywords = Array.isArray(body?.angleKeywords)
    ? body.angleKeywords
        .filter((value): value is string => typeof value === "string")
        .map((value) => value.trim())
        .filter(Boolean)
        .slice(0, 8)
    : []
  const angleSourceStart = Number(body?.angleSourceStart)
  const angleSourceEnd = Number(body?.angleSourceEnd)
  const lockedAngleRanges = normalizeSourceAssemblyRanges(
    body?.angleSourceRanges
  )
  const lockedAngleRange = lockedAngleRanges.length
    ? {
        start: lockedAngleRanges[0]!.start,
        end: lockedAngleRanges.at(-1)!.end,
      }
    : Number.isFinite(angleSourceStart) &&
        Number.isFinite(angleSourceEnd) &&
        Math.abs(angleSourceEnd - angleSourceStart) >= 3
      ? {
          start: Math.min(angleSourceStart, angleSourceEnd),
          end: Math.max(angleSourceStart, angleSourceEnd),
        }
      : undefined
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
  await progress(10, "원본 확인 완료")
  const profileId =
    typeof body?.profileId === "string" ? newsChannelId(body.profileId) : ""
  if (!profileId) {
    return NextResponse.json(
      { message: "뉴스 채널을 먼저 선택해 주세요." },
      { status: 400 }
    )
  }
  const settings = await readNewsClipSettings(profileId)
  await progress(15, "설정 확인 완료")
  const settingsKey = newsRenderSettingsKey(settings)
  const supportingSourceIds = Array.isArray(body?.supportingSourceIds)
    ? [
        ...new Set(
          body.supportingSourceIds.filter(
            (value): value is string =>
              typeof value === "string" && value !== sourceId
          )
        ),
      ].slice(0, 8)
    : []
  const baseIssueContext = {
    title: typeof body?.issueTitle === "string" ? body.issueTitle.trim() : "",
    keywords: Array.isArray(body?.issueKeywords)
      ? body.issueKeywords
          .filter((value): value is string => typeof value === "string")
          .map((value) => value.trim())
          .filter(Boolean)
          .slice(0, 8)
      : [],
    reason:
      typeof body?.issueReason === "string"
        ? body.issueReason.trim().slice(0, 300)
        : "",
    articleTitles: Array.isArray(body?.issueArticleTitles)
      ? body.issueArticleTitles
          .filter((value): value is string => typeof value === "string")
          .map((value) => value.trim())
          .filter(Boolean)
          .slice(0, 5)
      : [],
  }
  const issueContext = angleTitle
    ? {
        title: angleTitle,
        keywords: angleKeywords.length
          ? angleKeywords
          : baseIssueContext.keywords,
        reason: angleSummary || baseIssueContext.reason,
        articleTitles: baseIssueContext.articleTitles,
      }
    : baseIssueContext
  const pasted =
    typeof body?.transcript === "string" ? body.transcript.trim() : ""
  const transcriptKey = pasted
    ? createHash("sha256").update(pasted).digest("hex")
    : "stored-transcript"
  const sourceSetKey = [
    // v11: 확정 구간 안 긴 빈 구멍은 Whisper로 다시 듣고, 맞춰 둔 자막은 유지
    "issue-script-v11-fill-caption-gaps",
    productionMode,
    directSource ? "direct" : "issue",
    sourceId,
    ...supportingSourceIds,
    lockedAngleRange
      ? `${lockedAngleRange.start.toFixed(2)}-${lockedAngleRange.end.toFixed(2)}`
      : "automatic-range",
    ...lockedAngleRanges.map(
      (range) => `${range.start.toFixed(2)}-${range.end.toFixed(2)}`
    ),
    settings.issueSearchGuidance,
    issueContext.title,
    ...issueContext.keywords,
    issueContext.reason,
    ...issueContext.articleTitles,
    transcriptKey,
    typeof body?.supplementalContext === "string"
      ? body.supplementalContext.trim().slice(0, 5000)
      : "",
  ].join(":")
  const supplementalContext =
    typeof body?.supplementalContext === "string"
      ? body.supplementalContext.trim().slice(0, 5000)
      : ""
  const fresh = body?.fresh === true
  const cached = fresh ? null : await readAnalysisCache(sourceId)
  if (body?.reselect !== true && !fresh) {
    if (
      cached &&
      typeof cached === "object" &&
      typeof (cached as { reportScript?: unknown }).reportScript === "string" &&
      Array.isArray((cached as { reportScenes?: unknown }).reportScenes) &&
      (cached as { settingsKey?: unknown }).settingsKey === settingsKey &&
      (cached as { sourceSetKey?: unknown }).sourceSetKey === sourceSetKey
    ) {
      const cachedTranscript = Array.isArray(
        (cached as { transcript?: unknown }).transcript
      )
        ? (cached as { transcript: Array<{ text?: unknown }> }).transcript
            .map((segment) =>
              typeof segment?.text === "string" ? segment.text : ""
            )
            .join(" ")
        : ""
      if (isPrimarilyKorean(cachedTranscript)) {
        const refreshedSource = (await readSource(source.id)) ?? source
        await progress(100, "캐시 분석 완료")
        return NextResponse.json({
          ...(cached as object),
          sourceChannel: refreshedSource.channel,
          sourceTitle: refreshedSource.title,
          cached: true,
        })
      }
    }
  }
  let transcript = pasted || (await readStoredTranscript(sourceId)) || ""
  if (!transcript && source.localFile) {
    try {
      transcript = await transcribeWithLocalWhisper(
        source.localFile,
        source.id,
        "",
        { signal: request.signal }
      )
      await writeStoredTranscript(source.id, transcript)
    } catch (error) {
      if (
        request.signal.aborted ||
        (error instanceof Error && error.message === "whisper-aborted")
      ) {
        return NextResponse.json(
          { message: "분석을 취소했습니다." },
          { status: 499 }
        )
      }
      transcript = ""
    }
  }
  if (!transcript) {
    return NextResponse.json(
      {
        message:
          "원본 자막에 접근할 수 없고 로컬 Whisper도 사용할 수 없습니다. srt/vtt 자막을 함께 올리거나 자막을 붙여넣어 주세요.",
        needsTranscript: true,
      },
      { status: 422 }
    )
  }
  await progress(30, "원본 자막 준비 완료")
  const transcriptLanguageText = parseTranscript(transcript)
    .map((segment) => segment.text)
    .join(" ")
  if (!isPrimarilyKorean(transcriptLanguageText)) {
    return NextResponse.json(
      {
        message:
          "영어로 작성된 원본은 제외됩니다. 한국어 기사나 영상을 선택해 주세요.",
        unsupportedLanguage: true,
      },
      { status: 422 }
    )
  }
  // URL·파일 직행이거나 사용자가 핵심 각도를 고른 경우 연관도 검사로 막지 않는다.
  if (issueContext.title && !directSource && !angleTitle) {
    const relevance = scoreSourceRelevance(issueContext, {
      title: source.title,
      description: source.summary,
      transcriptExcerpt: transcript,
      publishedAt: source.publishedAt,
    })
    if (!relevance.passes || relevance.transcriptMatches.length === 0) {
      return NextResponse.json(
        {
          message:
            "실제 자막을 확인한 결과 선택한 이슈와 직접 관련된 발언을 찾지 못했습니다. 다른 자료를 선택해 주세요.",
          relevanceScore: relevance.score,
          unsupportedRelevance: true,
        },
        { status: 422 }
      )
    }
  }
  await progress(38, "관련성 확인 완료")
  try {
    await progress(42, "자료와 음성 구간을 함께 확인 중")
    const supportingSourcesPromise = Promise.all(
      supportingSourceIds.map(async (supportingSourceId) => {
        let supporting = await readSource(supportingSourceId)
        if (!supporting?.approved) return null
        if (supporting.requiresUpload && supporting.originalUrl) {
          supporting =
            (await downloadApprovedSource(supportingSourceId)) ?? supporting
        }
        if (!supporting.localFile) return null
        let supportingTranscript =
          (await readStoredTranscript(supportingSourceId)) ?? ""
        if (!supportingTranscript && supporting.localFile) {
          try {
            supportingTranscript = await transcribeWithLocalWhisper(
              supporting.localFile,
              supporting.id,
              "",
              { signal: request.signal }
            )
            await writeStoredTranscript(supporting.id, supportingTranscript)
          } catch (error) {
            if (
              request.signal.aborted ||
              (error instanceof Error && error.message === "whisper-aborted")
            ) {
              throw error
            }
            supportingTranscript = ""
          }
        }
        const supportingSpokenText = parseTranscript(supportingTranscript)
          .map((segment) => segment.text)
          .join(" ")
        if (!isPrimarilyKorean(supportingSpokenText)) return null
        if (issueContext.title) {
          const relevance = scoreSourceRelevance(issueContext, {
            title: supporting.title,
            description: supporting.summary,
            transcriptExcerpt: supportingTranscript,
            publishedAt: supporting.publishedAt,
          })
          if (!relevance.passes || relevance.transcriptMatches.length === 0)
            return null
        }
        return {
          id: supporting.id,
          title: supporting.title,
          summary: supporting.summary,
          transcript: parseTranscript(supportingTranscript),
        }
      })
    )
    const cachedSilences =
      cached &&
      typeof cached === "object" &&
      Array.isArray((cached as { detectedSilences?: unknown }).detectedSilences)
        ? (cached as { detectedSilences: RemovedRange[] }).detectedSilences
        : null
    const detectedSilencesPromise = cachedSilences
      ? Promise.resolve(cachedSilences)
      : source.localFile
        ? detectAudioSilence(source.localFile).catch(() => [])
        : Promise.resolve([] as RemovedRange[])
    const lockedRefinementPromise =
      source.localFile &&
      !pasted &&
      lockedAngleRange &&
      lockedAngleRanges.length <= 1
        ? refineTranscriptRange({
            transcript,
            localFile: source.localFile,
            sourceId: source.id,
            range: lockedAngleRange,
            signal: request.signal,
            onRetry: () => progress(58, "의심 구간 재확인 중"),
          })
        : Promise.resolve(null)
    // 보조 원본 전사, 무음 탐지, 선택 구간 정밀 전사는 서로 독립적이다.
    // 세 작업을 직렬 실행하지 않아 긴 원본일수록 대기 시간이 겹쳐진다.
    const [supportingSources, detectedSilences, lockedRefinement] =
      await Promise.all([
        supportingSourcesPromise,
        detectedSilencesPromise,
        lockedRefinementPromise,
      ])
    await progress(66, "자료와 음성 구간 확인 완료")
    const previousTitle =
      typeof body?.previousTitle === "string" ? body.previousTitle.trim() : ""
    const previousTitles = Array.isArray(body?.previousTitles)
      ? body.previousTitles
          .filter((value): value is string => typeof value === "string")
          .map((value) => value.trim())
          .filter(Boolean)
          .slice(0, 8)
      : []
    const previousScript =
      typeof body?.previousScript === "string"
        ? body.previousScript.trim().slice(0, 4000)
        : ""
    const avoidPrevious =
      body?.reselect === true &&
      (previousTitle || previousTitles.length || previousScript)
        ? {
            titles: [
              ...new Set([previousTitle, ...previousTitles].filter(Boolean)),
            ].slice(0, 8),
            script: previousScript,
          }
        : undefined
    const analysisContext = {
      primarySourceId: source.id,
      primarySourceTitle: source.title,
      primarySourceSummary: source.summary,
      supportingSources: supportingSources.filter(
        (item): item is NonNullable<typeof item> => Boolean(item)
      ),
      issue: issueContext,
      supplementalContext,
      channelDirection: settings.issueSearchGuidance,
      directSource,
      avoidPrevious,
      lockedRange: lockedAngleRange,
      lockedRanges: lockedAngleRanges,
      scriptFromSource:
        productionMode === "report" &&
        directSource &&
        !angleTitle &&
        !lockedAngleRange,
    }
    let transcriptForAnalysis = transcript
    let refinedRange = lockedAngleRange
    let transcriptRefinementStatus:
      | "not-attempted"
      | "baseline-reused"
      | "accepted"
      | "retry-accepted"
      | "baseline-retained"
      | "unavailable" = "not-attempted"
    let transcriptNeedsReview = false
    let transcriptQualityReasons: string[] = []
    let refinement = lockedRefinement
    if (
      !analysisContext.scriptFromSource &&
      !refinement &&
      source.localFile &&
      !pasted &&
      lockedAngleRanges.length <= 1
    ) {
      // 직접 대본 진입처럼 선택 구간이 없는 예외 흐름은 가벼운 로컬 분석으로
      // 범위만 정한 뒤 한 번 정밀 전사한다. Claude 대본 생성은 아래 한 번뿐이다.
      if (!refinedRange) {
        refinedRange = selectNewsTranscriptRange(
          transcript,
          settings,
          issueContext,
          productionMode,
          detectedSilences
        )
      }
      refinement = await refineTranscriptRange({
        transcript,
        localFile: source.localFile,
        sourceId: source.id,
        range: refinedRange,
        signal: request.signal,
        onRetry: () => progress(72, "의심 구간 재확인 중"),
      })
    }
    if (refinement) {
      transcriptForAnalysis = refinement.transcript
      transcriptRefinementStatus = refinement.status
      transcriptNeedsReview = refinement.needsReview
      transcriptQualityReasons = refinement.qualityReasons
      await progress(
        76,
        refinement.status === "unavailable"
          ? "기존 자막으로 계속 진행 중"
          : "선택 구간 음성 확인 완료"
      )
    }
    await progress(80, "대본 작성 중")
    const analysis = await analyzeNewsTranscript(
      transcriptForAnalysis,
      settings,
      body?.useClaude !== false,
      { ...analysisContext, lockedRange: refinedRange },
      productionMode,
      detectedSilences
    )
    await progress(95, "분석 결과 저장 중")
    const refreshedSource = (await readSource(source.id)) ?? source
    const result = {
      ...analysis,
      detectedSilences,
      settingsKey,
      sourceSetKey,
      transcriptRefinementStatus,
      transcriptNeedsReview,
      transcriptQualityReasons,
      sourceChannel: refreshedSource.channel,
      sourceTitle: refreshedSource.title,
    }
    if (!fresh) await writeAnalysisCache(sourceId, result)
    await progress(100, "완료")
    return NextResponse.json({ ...result, cached: false })
  } catch (error) {
    if (
      request.signal.aborted ||
      (error instanceof Error &&
        (error.message === "analysis-cancelled" ||
          error.message === "whisper-aborted"))
    ) {
      return NextResponse.json(
        { message: "분석을 취소했습니다." },
        { status: 499 }
      )
    }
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
    if (error instanceof Error && error.message === "issue-focus-mismatch") {
      return NextResponse.json(
        {
          message:
            "선택한 이슈의 핵심 논점과 원본 근거가 충분히 맞지 않습니다. 이슈에 더 가까운 원본을 다시 선택해 주세요.",
          unsupportedIssueFocus: true,
        },
        { status: 422 }
      )
    }
    return NextResponse.json(
      { message: "자막에서 발언 구간을 분석하지 못했습니다." },
      { status: 422 }
    )
  }
}

function transcriptRangeHasReliableWords(
  transcript: ReturnType<typeof parseTranscript>,
  range: { start: number; end: number }
) {
  const segments = transcript.filter(
    (segment) => segment.end > range.start && segment.start < range.end
  )
  const words = segments.flatMap((segment) =>
    segment.words.filter(
      (word) => word.end > range.start && word.start < range.end
    )
  )
  const reviewedTimeline =
    segments.length > 0 &&
    segments.every((segment) => segment.captionBoundarySource !== undefined)
  // 검수 전이라도 구간 안에 긴 빈 구멍이 있으면 유튜브 자막 누락으로 보고
  // Whisper로 다시 듣는다. (예: 11~13초 "모든 국민은 법 앞에 평등합니다")
  if (transcriptRangeHasSpeechCoverageGaps(segments, range)) return false
  if (reviewedTimeline && words.length >= 3) return true
  return (
    words.length >= 3 &&
    words.filter((word) => Number.isFinite(word.confidence)).length /
      words.length >=
      0.7
  )
}

/** 확정 구간 안에서 연속 발화 사이가 너무 비면 자막 누락으로 본다. */
function transcriptRangeHasSpeechCoverageGaps(
  segments: ReturnType<typeof parseTranscript>,
  range: { start: number; end: number },
  maxGapSeconds = 1.5
) {
  const speeches = segments
    .map((segment) => {
      const words = segment.words.filter(
        (word) =>
          word.text.trim() &&
          word.end > word.start &&
          word.end > range.start &&
          word.start < range.end
      )
      if (words.length) {
        return {
          start: Math.max(range.start, words[0]!.start),
          end: Math.min(range.end, words.at(-1)!.end),
        }
      }
      if (!segment.text.trim()) return null
      return {
        start: Math.max(range.start, segment.start),
        end: Math.min(range.end, segment.end),
      }
    })
    .filter((speech): speech is { start: number; end: number } =>
      Boolean(speech && speech.end > speech.start + 0.05)
    )
    .sort((left, right) => left.start - right.start || left.end - right.end)
  if (speeches.length < 2) return false
  for (let index = 1; index < speeches.length; index += 1) {
    const gap = speeches[index]!.start - speeches[index - 1]!.end
    if (gap >= maxGapSeconds) return true
  }
  return false
}

type TranscriptRefinementStatus =
  | "baseline-reused"
  | "accepted"
  | "retry-accepted"
  | "baseline-retained"
  | "unavailable"

async function refineTranscriptRange(input: {
  transcript: string
  localFile: string
  sourceId: string
  range: { start: number; end: number }
  signal: AbortSignal
  onRetry?: () => void | Promise<void>
}): Promise<{
  transcript: string
  status: TranscriptRefinementStatus
  needsReview: boolean
  qualityReasons: string[]
}> {
  const baselineSegments = parseTranscript(input.transcript)
  if (transcriptRangeHasReliableWords(baselineSegments, input.range)) {
    return {
      transcript: input.transcript,
      status: "baseline-reused",
      needsReview: false,
      qualityReasons: [],
    }
  }
  try {
    const precedingBaseline = baselineSegments.filter(
      (segment) => segment.end <= input.range.start + 0.1
    )
    const normalizeRecognition = (timedText: string) =>
      parseTranscript(timedText).map((segment) =>
        updateTranscriptSegmentText(
          segment,
          normalizeKoreanRecognitionText(segment.text)
        )
      )
    const selectReplacement = (candidate: typeof baselineSegments) =>
      selectTranscriptRangeReplacement({
        candidate,
        baseline: baselineSegments,
        preceding: precedingBaseline,
        range: input.range,
      })

    const refinedTimedText = await transcribeRangeWithLocalWhisper(
      input.localFile,
      input.sourceId,
      input.range,
      "",
      { signal: input.signal }
    )
    let replacement = selectReplacement(normalizeRecognition(refinedTimedText))
    let status: TranscriptRefinementStatus = "accepted"
    let needsReview = false
    let qualityReasons: string[] = []

    if (!replacement.accepted) {
      const initialReasons = replacement.assessment.reasons
      await input.onRetry?.()
      const retryTimedText = await transcribeRangeWithLocalWhisper(
        input.localFile,
        input.sourceId,
        input.range,
        "",
        {
          paddingSeconds: 7,
          signal: input.signal,
          timeoutMs: 60_000,
        }
      )
      replacement = selectReplacement(normalizeRecognition(retryTimedText))
      if (replacement.accepted) {
        status = "retry-accepted"
      } else {
        status = "baseline-retained"
        needsReview = true
        qualityReasons = [
          ...new Set([...initialReasons, ...replacement.assessment.reasons]),
        ]
      }
    }

    return {
      // 낮은 신뢰도·앞 문장 재생성·반복 환각이 의심되면 기존 기준
      // 전사를 유지하고, 검증된 정밀 전사만 선택 구간에 합친다.
      transcript: replacement.accepted
        ? serializeTranscript(replacement.transcript)
        : input.transcript,
      status,
      needsReview,
      qualityReasons,
    }
  } catch (error) {
    if (
      input.signal.aborted ||
      (error instanceof Error && error.message === "whisper-aborted")
    ) {
      throw error
    }
    return {
      transcript: input.transcript,
      status: "unavailable",
      needsReview: true,
      qualityReasons: ["range-transcription-unavailable"],
    }
  }
}
