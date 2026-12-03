import { parseTranscript } from "../../news-clips/transcript.ts"
import { NEWS_SOURCE_ASSEMBLY_MAX_RANGES } from "../../news-clips/source-assembly.ts"
import {
  buildVideoSummaryTranscriptChunks,
  normalizeVideoSummaryPlan,
  videoSummaryPlanIsComplete,
  type VideoSummaryPlan,
  type VideoSummaryRangeRole,
  type VideoSummaryTranscriptChunk,
} from "../../news-clips/video-summary.ts"

type VideoSummaryTextGenerator = (
  system: string,
  user: string,
  maxTokens: number
) => Promise<string>

type ExtractVideoSummaryOptions = {
  sourceId: string
  sourceTitle?: string
  /** 사용자가 지정한 핵심 키워드·문장. 있으면 관련 moment·주제를 우선한다. */
  focus?: string
  maxChunkCharacters?: number
  concurrency?: number
  /** 최종 약 1분 영상에서 원본 발언에 배정할 목표 시간. */
  targetDurationSeconds?: number
  /** 원본이 충분히 길 때 자동 요약이 확보할 최소 본문 시간. */
  minDurationSeconds?: number
  /** 자동 요약 본문의 실제 강제 상한. */
  maxDurationSeconds?: number
  /** 테스트나 다른 LLM 연결에서도 같은 순수 파이프라인을 쓴다. */
  generateText?: VideoSummaryTextGenerator
}

type ChunkMoment = {
  id: string
  title: string
  summary: string
  /** 모델의 재서술이 아닌, 해당 시간대의 실제 전사. */
  evidence: string
  keywords: string[]
  sourceStart: number
  sourceEnd: number
  score: number
}

type ChunkAnalysis = {
  chunkId: string
  summary: string
  moments: ChunkMoment[]
}

type MainVideoIssue = {
  title: string
  coreClaim: string
  whyCentral: string
  requiredPoints: string[]
  excludedTangents: string[]
}

/**
 * 전체 영상을 앞부분만 잘라 보지 않고 청크 요약 → 전체 주제 조립으로 분석한다.
 * 최종 구간은 normalizeVideoSummaryPlan에서 실제 문장·단어 타임코드로 다시 잠긴다.
 */
export async function extractVideoSummaryPlan(
  transcriptText: string,
  options: ExtractVideoSummaryOptions
): Promise<VideoSummaryPlan> {
  const transcript = parseTranscript(transcriptText)
  const chunks = buildVideoSummaryTranscriptChunks(
    transcript,
    options.maxChunkCharacters ?? 10_000
  )
  if (!chunks.length) throw new Error("empty-video-transcript")

  const generateText = options.generateText ?? defaultVideoSummaryTextGenerator
  const focus = options.focus?.trim() ?? ""
  const sourceTitle = options.sourceTitle?.trim() ?? ""
  const chunkAnalyses = await mapWithConcurrency(
    chunks,
    Math.max(1, Math.min(4, Math.floor(options.concurrency ?? 2))),
    async (chunk) =>
      analyzeTranscriptChunk(chunk, sourceTitle, generateText, focus)
  )
  const moments = chunkAnalyses.flatMap((analysis) => analysis.moments)
  if (moments.length < 1) throw new Error("insufficient-summary-moments")
  const minTopics = 1
  const maxCandidateTopics = 3
  const maxFinalTopics = 1
  const minRangesPerTopic = moments.length >= 2 ? 2 : 1
  const minDurationSeconds = Math.max(
    5,
    Math.min(600, options.minDurationSeconds ?? 32)
  )
  const targetDurationSeconds = Math.max(
    minDurationSeconds,
    Math.min(600, options.targetDurationSeconds ?? 50)
  )
  const maxDurationSeconds = Math.max(
    targetDurationSeconds,
    Math.min(600, options.maxDurationSeconds ?? 68)
  )
  const momentById = new Map(moments.map((moment) => [moment.id, moment]))
  const requiredMinimumDurationSeconds = Math.min(
    minDurationSeconds,
    transcriptSpeechDuration(transcript)
  )
  const mainIssue = await identifyMainVideoIssue({
    chunkAnalyses,
    moments,
    sourceTitle,
    focus,
    generateText,
  })

  const reductionSystem = [
    "너는 긴 한국어 영상을 요약형 쇼츠로 재구성하는 편집자다.",
    "아래는 전체 영상을 누락 없이 나눈 청크별 요약과, 실제 타임코드가 있는 moment 목록이다.",
    "mainIssue는 이미 영상 전체를 따로 분석해 확정한 중심 이슈다. 자극적인 곱가지로 바꾸거나 다른 주제를 새로 고르지 마라.",
    "mainIssue.requiredPoints를 실제 발언으로 설명하는 moment만 골라 완결된 하나의 편집본을 만든다. excludedTangents에 해당하는 곱가지는 제외한다.",
    "핵심 논점은 '누가·무엇을 주장했는지, 그렇게 보는 근거는 무엇인지, 결론이나 파장은 무엇인지'가 이해되는 정도로 완결되어야 한다.",
    "자극적인 표현을 새로 만들지 말고, 원본의 주장·모순·수치·사례·반박·결론을 근거로 삼아라.",
    "overallSummary는 영상 전체의 주제와 흐름을 4~6문장, 800자 이내의 자연스러운 한국어로 정리한다. 단순 목록이 아니라 전체 논리가 이해되게 쓴다.",
    "topics는 화면에 보여 줄 선택지가 아니라 내부 비교용 편집 후보다. 영상 전체에서 가장 강한 논점을 설명할 수 있는 서로 다른 구성 2~3개를 만들라. 원본이 너무 짧거나 실질적인 대안이 없을 때만 1개를 쓴다.",
    `각 주제는 보통 서로 떨어진 moment를 ${minRangesPerTopic}~5개만 선택한다. ${NEWS_SOURCE_ASSEMBLY_MAX_RANGES}개는 주장이 왜곡되지 않게 보존해야 할 때만 쓰는 기술적 예외 상한이다.`,
    "각 후보는 명확한 주장 하나만 다룬다. 훅, 이해에 꼭 필요한 최소 배경, 그 주장을 가장 직접적으로 입증하는 결정적 근거 1~3개, 실제로 새로운 의미를 더하는 결론만 남긴다. 표현만 바꾼 중복 후보는 만들지 마라.",
    `선택 구간 합계는 가능하면 ${Math.round(requiredMinimumDurationSeconds)}~${Math.round(maxDurationSeconds)}초, 목표는 ${Math.round(targetDurationSeconds)}초다. 원본에 핵심 내용이 충분하면 최소 시간을 채우되 반복·부연·전환 멘트로 시간을 늘리지 마라.`,
    `${Math.round(maxDurationSeconds)}초는 강제 상한이다. 핵심이라도 상한을 넘기지 말고, 가장 강한 주장·결정적 근거·결론만 남겨라.`,
    "시간을 맞추려고 원문 문장을 중간에서 자르거나 핵심 근거를 요약문으로 대체하지 마라. 상한 안에서 실제 발화가 완결되는 더 짧은 문장을 고르고, 불필요한 부연을 빼라.",
    "sourceRanges는 서로 연속일 필요가 없다. 긴 핵심 구간 안에서도 실제로 필요한 완결 발화만 고르고, 반복·부연·전환부는 range 사이의 제외 구간으로 남긴다. 넓은 시간 범위 하나로 불필요한 내용까지 감싸지 마라.",
    "'이기주 기자입니다'처럼 기자·앱커를 소개하는 멘트, 리포트 전환 멘트, 매체 사인오프는 핵심 발언에서 제외한다. 주장과 같은 moment에 붙어 있으면 소개 멘트 직전에서 끝낸다.",
    "각 주제는 hook → 필요한 context → 결정적 evidence → conclusion 흐름으로 완결되어야 한다. 같은 내용의 반복은 빼되, 주어나 배경을 빼서 무슨 말인지 모르게 만들지 마라.",
    "topic.title은 단편적인 키워드가 아니라, 이 후보가 설명하는 핵심 주장을 하나의 완결된 문장으로 쓴다.",
    "topic.summary는 2~3문장으로 짧고 명확하게 쓴다. 첫 문장에 중심 주장을, 다음 문장에 가장 강한 원본 근거와 의미를 담고 같은 말을 반복하지 마라.",
    "moment의 score가 높을수록 핵심성과 주목도가 높은 구간이다. 점수만 기계적으로 따르지 말고 하나의 논점으로 이어지는지 함께 판단한다.",
    "원본의 핵심 발화 전체가 목표 시간보다 짧으면 억지로 늘리거나 실패시키지 말고, 있는 핵심만 완결되게 사용한다.",
    "같은 발언을 반복하지 말고, sourceRanges는 원본 시간순으로 배치한다.",
    "rangeId는 아래 moments에 있는 id만 사용한다. 시간과 내용을 새로 만들지 않는다.",
    "role은 hook, context, evidence, conclusion 중 하나다.",
    sourceTitle
      ? "sourceTitle은 원본 영상 제작자가 내세운 핵심 논점이므로 분석의 중심 가설로 삼는다. 단, 단순 파일명·날짜·ID처럼 의미 없는 제목이면 이 규칙을 무시한다. overallSummary는 제목이 말하는 사건·주장부터 설명하고, topics 중 첫 후보는 제목의 핵심을 가장 잘 설명하는 실제 발언·배경·근거·결론으로 구성한다. 제목과 직접 연결되는 moment를 우선하되, 제목이 과장됐거나 전사와 다르면 억지로 맞추지 말고 실제 발언을 우선한다. 제목과 내용의 차이 자체가 원본에서 확인될 때만 그 차이를 논점으로 다룬다."
      : "",
    focus
      ? "사용자가 focus에 원하는 키워드나 주요 내용을 적었다. 명시적인 focus는 sourceTitle보다 우선한다. focus와 의미가 가까운 moment를 최우선으로 고르고, topics의 제목·요약도 focus 논점을 중심으로 구성한다. 원본에 없는 내용은 만들지 않는다."
      : "",
    "JSON 객체만 출력한다:",
    '{"overallSummary":"...","topics":[{"id":"topic-1","title":"...","summary":"...","keywords":["..."],"sourceRanges":[{"rangeId":"summary-chunk-1-moment-1","role":"hook"}]}]}',
  ]
    .filter(Boolean)
    .join("\n")
  const reductionInput = JSON.stringify({
    sourceTitle,
    focus,
    mainIssue,
    chunks: chunkAnalyses.map((analysis) => ({
      id: analysis.chunkId,
      summary: analysis.summary,
    })),
    moments,
  })
  let reduced: Record<string, unknown> = {}
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const reducedText = await generateText(
        attempt === 0
          ? reductionSystem
          : `${reductionSystem}\n이전 출력은 편집 후보의 근거나 선택 구간 합계가 조건을 벗어났다. 각 후보가 한 개의 주장과 완결된 근거를 갖고 시간 범위를 지킨 JSON으로 다시 작성하라.`,
        reductionInput,
        5000
      )
      const candidate = asRecord(parseJson(reducedText))
      if (
        reductionHasMinimumShape(candidate, {
          minTopics,
          maxTopics: maxCandidateTopics,
          minRangesPerTopic,
          momentById,
          minDurationSeconds: requiredMinimumDurationSeconds,
          maxDurationSeconds,
        })
      ) {
        reduced = candidate
        break
      }
    } catch {
      // 한 번 더 시도한 뒤에도 깨지면 실제 전사 기반 복구 계획을 쓴다.
    }
  }
  const candidateTopics = Array.isArray(reduced.topics) ? reduced.topics : []
  const rawTopics = await selectBestSummaryTopic({
    topics: candidateTopics,
    overallSummary: cleanText(reduced.overallSummary, 800),
    chunkAnalyses,
    moments,
    momentById,
    sourceTitle,
    focus,
    mainIssue,
    targetDurationSeconds,
    generateText,
  })
  const topics = rawTopics.map((topic) => {
    const record = asRecord(topic)
    const refs = Array.isArray(record.sourceRanges)
      ? record.sourceRanges
      : Array.isArray(record.rangeIds)
        ? record.rangeIds
        : []
    const selectedMoments = refs.flatMap((reference) => {
      const ref = asRecord(reference)
      const rangeId =
        typeof reference === "string"
          ? reference
          : typeof ref.rangeId === "string"
            ? ref.rangeId
            : ""
      const moment = momentById.get(rangeId)
      return moment ? [moment] : []
    })
    return {
      id: record.id,
      title: record.title,
      summary: explanatoryTopicSummary(record.summary, selectedMoments),
      keywords: record.keywords,
      sourceRanges: refs.flatMap((reference, referenceIndex) => {
        const ref = asRecord(reference)
        const rangeId =
          typeof reference === "string"
            ? reference
            : typeof ref.rangeId === "string"
              ? ref.rangeId
              : ""
        const moment = momentById.get(rangeId)
        if (!moment) return []
        return [
          {
            id: moment.id,
            label: moment.title,
            summary: moment.summary,
            sourceStart: moment.sourceStart,
            sourceEnd: moment.sourceEnd,
            role: normalizeRole(ref.role, referenceIndex, refs.length),
          },
        ]
      }),
    }
  })
  let plan = normalizeVideoSummaryPlan(
    {
      sourceId: options.sourceId,
      overallSummary: reduced.overallSummary,
      topics,
    },
    transcript,
    {
      sourceId: options.sourceId,
      minTopics,
      maxTopics: maxFinalTopics,
      minRangesPerTopic,
      maxRangesPerTopic: NEWS_SOURCE_ASSEMBLY_MAX_RANGES,
      minDurationSeconds: requiredMinimumDurationSeconds,
      targetDurationSeconds,
      maxDurationSeconds,
    }
  )
  const completeness = { minTopics, minRangesPerTopic }
  if (
    !videoSummaryPlanIsComplete(plan, completeness) ||
    !planDurationIsValid(
      plan,
      requiredMinimumDurationSeconds,
      maxDurationSeconds
    )
  ) {
    plan = normalizeVideoSummaryPlan(
      {
        sourceId: options.sourceId,
        overallSummary:
          plan.overallSummary || fallbackOverallSummary(chunkAnalyses, moments),
        topics: fallbackTopics(
          moments,
          minRangesPerTopic,
          targetDurationSeconds,
          maxDurationSeconds
        ),
      },
      transcript,
      {
        sourceId: options.sourceId,
        minTopics,
        maxTopics: maxFinalTopics,
        minRangesPerTopic,
        maxRangesPerTopic: NEWS_SOURCE_ASSEMBLY_MAX_RANGES,
        minDurationSeconds: requiredMinimumDurationSeconds,
        targetDurationSeconds,
        maxDurationSeconds,
      }
    )
  }
  if (
    !videoSummaryPlanIsComplete(plan, completeness) ||
    !planDurationIsValid(
      plan,
      requiredMinimumDurationSeconds,
      maxDurationSeconds
    )
  ) {
    throw new Error("incomplete-video-summary")
  }
  return plan
}

async function defaultVideoSummaryTextGenerator(
  system: string,
  user: string,
  maxTokens: number
) {
  const { claudeText } = await import("../anthropic.ts")
  return claudeText(system, user, maxTokens)
}

async function analyzeTranscriptChunk(
  chunk: VideoSummaryTranscriptChunk,
  sourceTitle: string,
  generateText: VideoSummaryTextGenerator,
  focus = ""
): Promise<ChunkAnalysis> {
  let parsed: Record<string, unknown> = {}
  try {
    const response = await generateText(
      [
        "너는 한국어 영상 전사에서 요약 재료를 추출하는 분석가다.",
        "입력은 전체 영상의 하나의 연속 청크다.",
        "summary는 이 청크에서 다루는 주요 논점을 3~6문장의 한국어로 요약한다. 누가 무엇을 말했는지와 근거·결론이 드러나야 한다.",
        "moments는 나중에 하나의 핵심 주제를 설명하는 영상으로 조립할 수 있는 서로 다른 발화 단위 4~10개다.",
        "각 moment는 가능하면 6~20초 안에서 주어·주장·근거가 이해되는 완결된 호흡으로 잡고 24초를 넘기지 않는다.",
        "중요한 내용이 4~6분 연속되더라도 큰 구간 하나로 묶지 마라. 필요한 발화를 여러 moment로 나누고, 그 사이 반복·부연·전환 멘트·의미 없는 맞장구와 환호는 선택하지 않아 빈 구간으로 남긴다.",
        "인사·반복·의미 없는 맞장구는 제외한다. 다만 핵심 주장을 이해하는 데 필요한 배경 설명은 빼지 마라.",
        "기자·앱커 소개, 리포트 전환, 매체 사인오프는 moments에서 제외한다. 핵심 문장 뒤에 붙어 있으면 그 멘트 직전에서 sourceEnd를 끝낸다.",
        "moment.title은 키워드가 아니라 해당 발화의 주장을 짧은 완결 문장으로 쓴다.",
        "moment.summary는 해당 구간이 어떤 논점의 무엇을 설명하는지 1~2문장으로 쓴다. 단편적 단어나 표어만 쓰지 마라.",
        "score는 원본 안에서의 핵심성과 시청 주목도를 함께 평가한 0~100 정수다. 과장된 낚시 가능성이 아니라 내용 자체의 힘을 평가한다.",
        "moment의 sourceStart/sourceEnd는 입력 segment의 실제 start/end 범위만 쓴다.",
        "주어·대상·결론이 있는 완결된 발언을 선택하고, 같은 내용을 반복하지 않는다.",
        "원문에 없는 사실을 추가하지 않는다.",
        sourceTitle
          ? "sourceTitle은 원본 영상이 내세운 핵심 논점이다. 단순 파일명·날짜·ID처럼 의미 없는 제목이면 무시한다. 제목을 설명·입증·반박하거나 필요한 배경을 주는 발언을 moments에 우선 포함하고 관련 moment의 score를 높게 평가한다. 단, 제목 문구를 전사에 없는 사실처럼 덧붙이거나 제목에 억지로 맞추지 않는다."
          : "",
        focus
          ? "사용자가 focus에 원하는 키워드나 주요 내용을 적었다. 명시적인 focus는 sourceTitle보다 우선한다. focus와 의미가 가까운 발언을 moments에 더 많이·우선적으로 넣는다. 단어가 정확히 일치하지 않아도 같은 논점이면 포함한다."
          : "",
        "JSON 객체만 출력한다:",
        '{"summary":"...","moments":[{"title":"...","summary":"...","keywords":["..."],"sourceStart":0,"sourceEnd":10,"score":90}]}',
      ]
        .filter(Boolean)
        .join("\n"),
      JSON.stringify({ sourceTitle, focus, chunk }),
      1900
    )
    parsed = asRecord(parseJson(response))
  } catch {
    // 이 청크만 실제 전사 문장으로 복구해 전체 분석 실패를 막는다.
  }
  const rawMoments = Array.isArray(parsed.moments) ? parsed.moments : []
  const generatedMoments = rawMoments
    .flatMap((value, index) => {
      const record = asRecord(value)
      const sourceStart = finiteNumber(record.sourceStart)
      const sourceEnd = finiteNumber(record.sourceEnd)
      if (
        sourceStart === null ||
        sourceEnd === null ||
        sourceEnd <= sourceStart ||
        sourceEnd < chunk.sourceStart ||
        sourceStart > chunk.sourceEnd
      ) {
        return []
      }
      const clampedStart = Math.max(chunk.sourceStart, sourceStart)
      const clampedEnd = Math.min(chunk.sourceEnd, sourceEnd)
      const lockedBounds = chunkMomentSpeechBounds(
        chunk,
        clampedStart,
        clampedEnd
      )
      if (!lockedBounds) return []
      const evidence = transcriptEvidence(
        chunk,
        lockedBounds.start,
        lockedBounds.end
      )
      return [
        {
          id: `${chunk.id}-moment-${index + 1}`,
          title: cleanText(record.title, 100) || cleanText(evidence, 100),
          summary: cleanText(record.summary, 360) || evidence,
          evidence,
          keywords: Array.isArray(record.keywords)
            ? record.keywords
                .filter(
                  (keyword): keyword is string => typeof keyword === "string"
                )
                .map((keyword) => cleanText(keyword, 40))
                .filter(Boolean)
                .slice(0, 6)
            : [],
          sourceStart: lockedBounds.start,
          sourceEnd: lockedBounds.end,
          score: Math.max(
            0,
            Math.min(100, Math.round(finiteNumber(record.score) ?? 50))
          ),
        },
      ]
    })
    .filter(
      (moment) =>
        moment.title &&
        moment.summary &&
        moment.evidence &&
        moment.sourceEnd > moment.sourceStart
    )
    .slice(0, 10)
  const moments = supplementChunkMoments(generatedMoments, chunk, focus)
  return {
    chunkId: chunk.id,
    summary:
      cleanText(parsed.summary, 700) ||
      cleanText(chunk.segments.map((segment) => segment.text).join(" "), 700),
    moments,
  }
}

function supplementChunkMoments(
  generated: ChunkMoment[],
  chunk: VideoSummaryTranscriptChunk,
  focus = ""
) {
  const target = Math.min(6, chunk.segments.length)
  if (generated.length >= target) return generated.slice(0, 10)
  const moments = [...generated]
  const covered = (start: number, end: number) =>
    moments.some(
      (moment) =>
        Math.abs(moment.sourceStart - start) <= 0.08 &&
        Math.abs(moment.sourceEnd - end) <= 0.08
    )
  for (const [index, segment] of evenlySpaced(chunk.segments).entries()) {
    if (moments.length >= target) break
    if (covered(segment.start, segment.end)) continue
    const text = cleanText(segment.text, 300)
    if (!text) continue
    moments.push({
      id: `${chunk.id}-fallback-${index + 1}`,
      title: cleanText(text, 36),
      summary: text,
      evidence: text,
      keywords: [],
      sourceStart: segment.start,
      sourceEnd: segment.end,
      score: editorialMomentScore(text, focus),
    })
  }
  return moments
    .toSorted(
      (left, right) =>
        left.sourceStart - right.sourceStart || left.sourceEnd - right.sourceEnd
    )
    .slice(0, 10)
}

function fallbackOverallSummary(
  analyses: ChunkAnalysis[],
  moments: ChunkMoment[]
) {
  const chunkText = analyses
    .map((analysis) => analysis.summary)
    .filter(Boolean)
    .join(" ")
  return cleanText(
    chunkText || moments.map((moment) => moment.summary).join(" "),
    800
  )
}

async function identifyMainVideoIssue(options: {
  chunkAnalyses: ChunkAnalysis[]
  moments: ChunkMoment[]
  sourceTitle: string
  focus: string
  generateText: VideoSummaryTextGenerator
}): Promise<MainVideoIssue> {
  const ranked = options.moments.toSorted(
    (left, right) =>
      right.score - left.score || left.sourceStart - right.sourceStart
  )
  const strongest = ranked[0]
  const fallback: MainVideoIssue = {
    title:
      cleanText(options.focus, 100) ||
      cleanText(options.sourceTitle, 100) ||
      cleanText(strongest?.title, 100) ||
      "영상의 핵심 이슈",
    coreClaim:
      cleanText(options.focus, 320) ||
      cleanText(strongest?.summary, 320) ||
      cleanText(options.sourceTitle, 320),
    whyCentral: "영상 제목과 전체 발언에서 가장 직접적으로 확인되는 이슈다.",
    requiredPoints: ranked
      .slice(0, 4)
      .map((moment) => cleanText(moment.summary, 220))
      .filter(Boolean),
    excludedTangents: [],
  }

  try {
    const response = await options.generateText(
      [
        "너는 긴 영상의 중심 이슈를 먼저 확정하는 데스크 편집자다.",
        "아직 영상 구간을 고르지 말고, 전체 청크 요약을 비교해 이 영상이 결국 무엇을 말하는지 하나만 확정한다.",
        "중심 이슈는 제목, 영상 서두와 결론, 복수 청크에서 반복·발전되는 논점, 구체적 근거를 함께 보고 판단한다.",
        "한 청크에만 나오는 자극적인 발언이나 조회수용 곱가지를 전체 주제로 착각하지 마라.",
        "requiredPoints는 쇼츠에 반드시 들어가야 중심 주장·근거·결론 2~5개다.",
        "excludedTangents는 주목도는 있지만 중심 이슈와 다른 곱가지다.",
        "focus가 있으면 원본에서 확인되는 범위에서 가장 우선한다. sourceTitle은 중요한 가설이지만 전사와 다르면 실제 발언을 우선한다.",
        'JSON 객체만 출력한다: {"title":"...","coreClaim":"...","whyCentral":"...","requiredPoints":["..."],"excludedTangents":["..."]}',
      ].join("\n"),
      JSON.stringify({
        sourceTitle: options.sourceTitle,
        focus: options.focus,
        chunks: options.chunkAnalyses.map((analysis) => ({
          id: analysis.chunkId,
          summary: analysis.summary,
        })),
        momentIndex: options.moments.map((moment) => ({
          id: moment.id,
          title: moment.title,
          summary: moment.summary,
          score: moment.score,
        })),
      }),
      1400
    )
    const parsed = asRecord(parseJson(response))
    const title = cleanText(parsed.title, 100)
    const coreClaim = cleanText(parsed.coreClaim, 320)
    const requiredPoints = cleanStringList(parsed.requiredPoints, 5, 220)
    if (!title || !coreClaim || requiredPoints.length < 2) return fallback
    return {
      title,
      coreClaim,
      whyCentral:
        cleanText(parsed.whyCentral, 320) || "전체 영상의 중심 이슈다.",
      requiredPoints,
      excludedTangents: cleanStringList(parsed.excludedTangents, 5, 180),
    }
  } catch {
    return fallback
  }
}

function cleanStringList(value: unknown, limit: number, maxLength: number) {
  return Array.isArray(value)
    ? value
        .map((item) => cleanText(item, maxLength))
        .filter(Boolean)
        .slice(0, limit)
    : []
}

/**
 * 사용자에게 후보 선택을 넘기지 않되, 첫 AI 판단 하나를
 * 바로 채택하지도 않는다. 내부 후보를 다시 비교해 최종 1개만 남긴다.
 */
async function selectBestSummaryTopic(options: {
  topics: unknown[]
  overallSummary: string
  chunkAnalyses: ChunkAnalysis[]
  moments: ChunkMoment[]
  momentById: Map<string, ChunkMoment>
  sourceTitle: string
  focus: string
  mainIssue: MainVideoIssue
  targetDurationSeconds: number
  generateText: VideoSummaryTextGenerator
}) {
  if (options.topics.length <= 1) return options.topics

  const candidates = options.topics.map((topic, index) => {
    const record = asRecord(topic)
    const references = summaryTopicReferences(record)
    return {
      id: cleanText(record.id, 100) || `topic-${index + 1}`,
      title: cleanText(record.title, 100),
      summary: cleanText(record.summary, 420),
      ranges: references.flatMap((reference) => {
        const moment = options.momentById.get(reference.rangeId)
        return moment
          ? [
              {
                id: moment.id,
                role: reference.role,
                evidence: moment.evidence,
                summary: moment.summary,
                score: moment.score,
                durationSeconds: Math.max(
                  0,
                  moment.sourceEnd - moment.sourceStart
                ),
              },
            ]
          : []
      }),
    }
  })

  try {
    const judgedText = await options.generateText(
      [
        "너는 요약형 쇼츠의 최종 편집장이다.",
        "아래 내부 후보를 서로 비교해 실제 영상으로 만들 가치가 가장 높은 하나만 고른다.",
        "평가 순서는 1) 원본 전체의 중심 주장인지, 2) 제목이나 사용자 focus와 직접 연결되는지, 3) 원본 발언만으로 주장·근거·결론이 완결되는지, 4) 첫 3초의 주목도, 5) 반복과 군더더기가 없는지다.",
        "자극적인 표현만 센 후보보다 원본 근거가 선명하고 보는 사람이 맥락을 이해할 수 있는 후보를 우선한다.",
        "기자·앱커 소개, 매체 사인오프, 다음 순서 예고처럼 편집본에 불필요한 멘트가 남은 후보는 감점한다.",
        "sourceTitle은 중심 가설일 뿐이며 원본 발언과 다르면 발언을 우선한다. focus가 있으면 sourceTitle보다 우선한다.",
        "후보의 range를 새로 만들거나 섞지 말고, 제공된 id 중 하나만 고른다.",
        'JSON 객체만 출력한다: {"selectedTopicId":"topic-1","reason":"..."}',
      ].join("\n"),
      JSON.stringify({
        sourceTitle: options.sourceTitle,
        focus: options.focus,
        mainIssue: options.mainIssue,
        overallSummary: options.overallSummary,
        targetDurationSeconds: options.targetDurationSeconds,
        chunks: options.chunkAnalyses.map((analysis) => analysis.summary),
        candidates,
      }),
      1200
    )
    const judged = asRecord(parseJson(judgedText))
    const selectedId = cleanText(judged.selectedTopicId, 100)
    const selectedIndex = candidates.findIndex(
      (candidate) => candidate.id === selectedId
    )
    if (selectedIndex >= 0) return [options.topics[selectedIndex]!]
  } catch {
    // 별도 판정이 깨져도 점수·구성·제목 연관성으로 안전하게 하나를 고른다.
  }

  const fallback = options.topics
    .map((topic, index) => ({
      topic,
      index,
      score: editorialCandidateScore(
        asRecord(topic),
        options.momentById,
        options.sourceTitle,
        options.focus,
        options.targetDurationSeconds
      ),
    }))
    .toSorted((left, right) => right.score - left.score || left.index - right.index)[0]
  return fallback ? [fallback.topic] : []
}

function editorialCandidateScore(
  topic: Record<string, unknown>,
  momentById: Map<string, ChunkMoment>,
  sourceTitle: string,
  focus: string,
  targetDurationSeconds: number
) {
  const references = summaryTopicReferences(topic)
  const selected = references.flatMap((reference) => {
    const moment = momentById.get(reference.rangeId)
    return moment ? [moment] : []
  })
  if (!selected.length) return Number.NEGATIVE_INFINITY
  const averageScore =
    selected.reduce((sum, moment) => sum + moment.score, 0) / selected.length
  const strongestScore = Math.max(...selected.map((moment) => moment.score))
  const roles = new Set(references.map((reference) => reference.role))
  const roleScore =
    (roles.has("hook") ? 8 : 0) +
    (roles.has("context") ? 5 : 0) +
    (roles.has("evidence") ? 8 : 0) +
    (roles.has("conclusion") ? 7 : 0)
  const duration = mergedMomentDuration(selected)
  const durationScore = Math.max(
    0,
    12 - Math.abs(duration - targetDurationSeconds) / 4
  )
  const query = cleanText(focus || sourceTitle, 200)
  const candidateText = cleanText(
    [
      topic.title,
      topic.summary,
      ...selected.map((moment) => `${moment.summary} ${moment.evidence}`),
    ].join(" "),
    4000
  )
  const queryTokens = query
    .replace(/[^0-9A-Za-z가-힣\s]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length >= 2)
  const relevanceScore = queryTokens.length
    ? (queryTokens.filter((token) => candidateText.includes(token)).length /
        queryTokens.length) *
      20
    : 10
  return (
    averageScore * 0.42 +
    strongestScore * 0.18 +
    roleScore +
    durationScore +
    relevanceScore
  )
}

function summaryTopicReferences(topic: Record<string, unknown>) {
  const ranges = Array.isArray(topic.sourceRanges)
    ? topic.sourceRanges
    : Array.isArray(topic.rangeIds)
      ? topic.rangeIds
      : []
  return ranges
    .map((reference, index) => {
      const record = asRecord(reference)
      const rangeId =
        typeof reference === "string"
          ? reference
          : typeof record.rangeId === "string"
            ? record.rangeId
            : ""
      return {
        rangeId,
        role: normalizeRole(record.role, index, ranges.length),
      }
    })
    .filter((reference) => reference.rangeId)
}

function fallbackTopics(
  moments: ChunkMoment[],
  minRangesPerTopic: number,
  targetDurationSeconds: number,
  maxDurationSeconds: number
) {
  const transcriptFallbacks = moments.filter((moment) =>
    moment.id.includes("-fallback-")
  )
  const generated = moments.filter(
    (moment) => !moment.id.includes("-fallback-")
  )
  const source = generated.length
    ? [...generated, ...transcriptFallbacks]
    : transcriptFallbacks
  const ranked: ChunkMoment[] = []
  for (const moment of source.toSorted(
    (left, right) =>
      right.score - left.score || left.sourceStart - right.sourceStart
  )) {
    if (
      ranked.some(
        (selected) =>
          Math.abs(moment.sourceStart - selected.sourceStart) <= 0.08 &&
          Math.abs(moment.sourceEnd - selected.sourceEnd) <= 0.08
      )
    ) {
      continue
    }
    ranked.push(moment)
  }
  if (!ranked.length) return []
  const selected: ChunkMoment[] = []
  let duration = 0
  for (const moment of ranked) {
    const nextDuration =
      duration + Math.max(0, moment.sourceEnd - moment.sourceStart)
    if (nextDuration > maxDurationSeconds + 0.01) continue
    selected.push(moment)
    duration = nextDuration
    if (
      duration >= targetDurationSeconds &&
      selected.length >= minRangesPerTopic
    ) {
      break
    }
  }
  const orderedSelected = (selected.length
    ? selected
    : ranked.slice(0, Math.min(ranked.length, minRangesPerTopic))
  ).toSorted(
    (left, right) =>
      left.sourceStart - right.sourceStart || left.sourceEnd - right.sourceEnd
  )
  const strongest = ranked[0]!
  return [
    {
      id: "summary-fallback-topic-1",
      title: cleanText(strongest.title, 60),
      summary: cleanText(
        orderedSelected.map((moment) => moment.summary).join(" "),
        300
      ),
      keywords: [
        ...new Set(orderedSelected.flatMap((moment) => moment.keywords)),
      ].slice(0, 8),
      sourceRanges: orderedSelected.map((moment, rangeIndex) => ({
        id: moment.id,
        label: moment.title,
        summary: moment.summary,
        sourceStart: moment.sourceStart,
        sourceEnd: moment.sourceEnd,
        role:
          rangeIndex === 0
            ? "hook"
            : rangeIndex === orderedSelected.length - 1 &&
                orderedSelected.length > 1
              ? "conclusion"
              : "evidence",
      })),
    },
  ]
}

function evenlySpaced<T>(values: T[]) {
  if (values.length <= 6) return values
  return Array.from(
    { length: 6 },
    (_, index) => values[Math.round((index / 5) * (values.length - 1))]
  ).filter((value): value is T => value !== undefined)
}

function editorialMomentScore(text: string, focus: string) {
  const normalized = text.replace(/\s+/g, " ").trim()
  let score = Math.min(25, Math.round(normalized.length / 4)) + 30
  if (/\d|%|원|명|건|배|조|억|만/u.test(normalized)) score += 12
  if (
    /하지만|그런데|결국|반면|문제|핵심|거짓|모순|책임|피해|증거/u.test(
      normalized
    )
  ) {
    score += 14
  }
  const focusTokens = focus
    .replace(/[^0-9A-Za-z가-힣\s]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length >= 2)
  if (focusTokens.some((token) => normalized.includes(token))) score += 20
  return Math.max(0, Math.min(100, score))
}

async function mapWithConcurrency<T, R>(
  values: T[],
  concurrency: number,
  task: (value: T, index: number) => Promise<R>
) {
  const results = new Array<R>(values.length)
  let cursor = 0
  async function worker() {
    while (cursor < values.length) {
      const index = cursor
      cursor += 1
      results[index] = await task(values[index]!, index)
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, values.length) }, () => worker())
  )
  return results
}

function parseJson(value: string): unknown {
  const stripped = value
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim()
  try {
    return JSON.parse(stripped)
  } catch {
    const start = stripped.indexOf("{")
    const end = stripped.lastIndexOf("}")
    if (start < 0 || end <= start) throw new Error("invalid-video-summary-json")
    return JSON.parse(stripped.slice(start, end + 1))
  }
}

function reductionHasMinimumShape(
  value: Record<string, unknown>,
  options: {
    minTopics: number
    maxTopics: number
    minRangesPerTopic: number
    momentById: Map<string, ChunkMoment>
    minDurationSeconds: number
    maxDurationSeconds: number
  }
) {
  const topics = Array.isArray(value.topics) ? value.topics : []
  if (
    !cleanText(value.overallSummary, 800) ||
    topics.length < options.minTopics ||
    topics.length > options.maxTopics
  ) {
    return false
  }
  const topicIds = topics.map((topic) => cleanText(asRecord(topic).id, 100))
  if (
    topicIds.some((id) => !id) ||
    new Set(topicIds).size !== topicIds.length
  ) {
    return false
  }
  return topics.every((topic) => {
    const record = asRecord(topic)
    const references = summaryTopicReferences(record)
    const distinctRangeIds = new Set(
      references.map((reference) => reference.rangeId)
    )
    const roles = new Set(references.map((reference) => reference.role))
    const duration = selectedMomentDuration(
      distinctRangeIds,
      options.momentById
    )
    const valid =
      cleanText(record.title, 100).length > 0 &&
      cleanText(record.summary, 420).length > 0 &&
      distinctRangeIds.size >= options.minRangesPerTopic &&
      distinctRangeIds.size === references.length &&
      [...distinctRangeIds].every((id) => options.momentById.has(id)) &&
      roles.has("hook") &&
      (references.length < 2 || roles.size >= 2) &&
      (references.length < 3 ||
        (roles.has("evidence") && roles.has("conclusion"))) &&
      duration >= options.minDurationSeconds - 0.01 &&
      duration <= options.maxDurationSeconds + 0.01
    return valid
  })
}

function selectedMomentDuration(
  ids: Set<string>,
  momentById: Map<string, ChunkMoment>
) {
  return mergedMomentDuration(
    [...ids].flatMap((id) => {
      const moment = momentById.get(id)
      return moment ? [moment] : []
    })
  )
}

function mergedMomentDuration(moments: ChunkMoment[]) {
  const ordered = moments
    .map((moment) => ({ start: moment.sourceStart, end: moment.sourceEnd }))
    .filter((range) => range.end > range.start)
    .toSorted((left, right) => left.start - right.start || left.end - right.end)
  const merged: Array<{ start: number; end: number }> = []
  for (const range of ordered) {
    const previous = merged.at(-1)
    if (!previous || range.start > previous.end + 0.08) {
      merged.push({ ...range })
    } else {
      previous.end = Math.max(previous.end, range.end)
    }
  }
  return merged.reduce((sum, range) => sum + range.end - range.start, 0)
}

function transcriptSpeechDuration(
  transcript: ReturnType<typeof parseTranscript>
) {
  const ranges = transcript
    .map((segment) => {
      const words = (segment.words ?? []).filter(
        (word) =>
          Number.isFinite(word.start) &&
          Number.isFinite(word.end) &&
          word.end > word.start
      )
      return {
        start: words[0]?.start ?? segment.start,
        end: words.at(-1)?.end ?? segment.end,
      }
    })
    .filter((range) => range.end > range.start)
    .toSorted((left, right) => left.start - right.start || left.end - right.end)
  const merged: Array<{ start: number; end: number }> = []
  for (const range of ranges) {
    const previous = merged.at(-1)
    if (!previous || range.start > previous.end + 0.08) {
      merged.push({ ...range })
    } else {
      previous.end = Math.max(previous.end, range.end)
    }
  }
  return merged.reduce((sum, range) => sum + range.end - range.start, 0)
}

function planDurationIsValid(
  plan: VideoSummaryPlan,
  minimum: number,
  maximum: number
) {
  const duration = plan.topics[0]?.estimatedDurationSeconds ?? 0
  return (
    plan.topics.length === 1 &&
    duration >= minimum - 0.01 &&
    duration <= maximum + 0.01
  )
}

function normalizeRole(
  value: unknown,
  index = 0,
  total = 1
): VideoSummaryRangeRole {
  if (value === "hook" || value === "context" || value === "conclusion") {
    return value
  }
  if (value === "evidence") return value
  if (index === 0) return "hook"
  if (index === total - 1 && total > 1) return "conclusion"
  if (index === 1 && total >= 4) return "context"
  return "evidence"
}

function transcriptEvidence(
  chunk: VideoSummaryTranscriptChunk,
  start: number,
  end: number
) {
  return cleanText(
    chunk.segments
      .filter(
        (segment) => segment.end > start + 0.001 && segment.start < end - 0.001
      )
      .map((segment) => segment.text)
      .join(" "),
    900
  )
}

function chunkMomentSpeechBounds(
  chunk: VideoSummaryTranscriptChunk,
  start: number,
  end: number
) {
  const segments = chunk.segments.filter(
    (segment) => segment.end > start + 0.001 && segment.start < end - 0.001
  )
  const first = segments[0]
  const last = segments.at(-1)
  return first && last ? { start: first.start, end: last.end } : null
}

/**
 * 모델이 제목을 반복한 한 문장만 내놓아도 2번 화면에서는
 * 선택한 실제 구간의 논리가 함께 보이도록 보강한다.
 */
function explanatoryTopicSummary(value: unknown, moments: ChunkMoment[]) {
  let summary = cleanText(value, 300)
  if (summary.length >= 90 && sentenceCount(summary) >= 2) return summary

  const seen = new Set<string>()
  const additions = moments
    .map((moment) => cleanText(moment.summary, 260))
    .filter((text) => {
      if (!text || summary.includes(text) || seen.has(text)) return false
      seen.add(text)
      return true
    })
  for (const addition of additions) {
    summary = cleanText([summary, addition].filter(Boolean).join(" "), 300)
    if (summary.length >= 90 && sentenceCount(summary) >= 2) break
  }
  return summary
}

function sentenceCount(value: string) {
  const matches = value.match(/[.!?]|(?:다|요|죠|어|했어)(?=\s|$)/g)
  return matches?.length ?? (value ? 1 : 0)
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {}
}

function finiteNumber(value: unknown) {
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function cleanText(value: unknown, maxLength: number) {
  return typeof value === "string"
    ? value.replace(/\s+/g, " ").trim().slice(0, maxLength)
    : ""
}
