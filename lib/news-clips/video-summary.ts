import { isPrimarilyKorean } from "./language.ts"
import { snapSourceRangeToCompleteUtterance } from "./speech-bounds.ts"
import {
  fallbackColdOpenForAngle,
  type NewsAngleOption,
  type NewsAngleSourceRange,
} from "./angles.ts"
import { NEWS_SOURCE_ASSEMBLY_MAX_RANGES } from "./source-assembly.ts"
import type { TranscriptSegment } from "./types.ts"

export const VIDEO_SUMMARY_SELECTION_ID = "video-summary-selection"

export type VideoSummaryRangeRole =
  "hook" | "context" | "evidence" | "conclusion"

export type VideoSummarySourceRange = {
  id: string
  sourceId: string
  sourceStart: number
  sourceEnd: number
  order: number
  role: VideoSummaryRangeRole
  label: string
  summary: string
  evidence: string
  transcriptSegmentIds: string[]
}

export type VideoSummaryTopicOption = {
  id: string
  title: string
  summary: string
  keywords: string[]
  sourceRanges: VideoSummarySourceRange[]
  /** 확정된 복수 구간의 원문을 재생 순서로 이은 검수용 미리보기. */
  assemblyPreview: string
  /** 구간 사이의 버려진 시간을 제외한 실제 재생 예상 길이. */
  estimatedDurationSeconds: number
}

export type VideoSummaryCoverage = {
  sourceStart: number
  sourceEnd: number
  transcriptSegmentCount: number
  transcriptWordCount: number
}

export type VideoSummaryPlan = {
  sourceId: string
  overallSummary: string
  topics: VideoSummaryTopicOption[]
  coverage: VideoSummaryCoverage
}

export type VideoSummaryTranscriptChunk = {
  id: string
  sourceStart: number
  sourceEnd: number
  segments: Array<{
    id: string
    start: number
    end: number
    text: string
  }>
}

type NormalizeVideoSummaryOptions = {
  sourceId?: string
  minTopics?: number
  maxTopics?: number
  minRangesPerTopic?: number
  maxRangesPerTopic?: number
  minDurationSeconds?: number
  targetDurationSeconds?: number
  maxDurationSeconds?: number
}

/**
 * AI가 제안한 시간을 그대로 믿지 않고 기존 전사의 문장·단어 경계로 재확정한다.
 * evidence와 assemblyPreview도 모델 문구가 아닌 확정 원문에서만 만든다.
 */
export function normalizeVideoSummaryPlan(
  value: unknown,
  transcript: TranscriptSegment[],
  options: NormalizeVideoSummaryOptions = {}
): VideoSummaryPlan {
  const record = asRecord(value)
  const sourceId = cleanText(options.sourceId ?? record.sourceId, 160)
  const minTopics = clampInteger(options.minTopics ?? 1, 1, 10)
  const maxTopics = clampInteger(options.maxTopics ?? 10, minTopics, 10)
  const minRanges = clampInteger(options.minRangesPerTopic ?? 2, 1, 6)
  const maxRanges = clampInteger(
    options.maxRangesPerTopic ?? 8,
    minRanges,
    NEWS_SOURCE_ASSEMBLY_MAX_RANGES
  )
  const orderedTranscript = validTranscript(transcript)
  const coverage = transcriptCoverage(orderedTranscript)
  const overallSummary = koreanText(record.overallSummary, 800)
  const rawTopics = Array.isArray(record.topics) ? record.topics : []
  const topics = rawTopics
    .flatMap((topic, index) => {
      const normalized = normalizeTopic(topic, index, orderedTranscript, {
        sourceId,
        minRanges,
        maxRanges,
        coverage,
        minDurationSeconds: options.minDurationSeconds,
        targetDurationSeconds: options.targetDurationSeconds,
        maxDurationSeconds: options.maxDurationSeconds,
      })
      return normalized ? [normalized] : []
    })
    .slice(0, maxTopics)

  return {
    sourceId,
    overallSummary,
    topics,
    coverage,
  }
}

export function videoSummaryPlanIsComplete(
  plan: VideoSummaryPlan,
  options: { minTopics?: number; minRangesPerTopic?: number } = {}
) {
  const minTopics = clampInteger(options.minTopics ?? 1, 1, 10)
  const minRanges = clampInteger(options.minRangesPerTopic ?? 2, 1, 6)
  return (
    plan.overallSummary.length > 0 &&
    isPrimarilyKorean(plan.overallSummary) &&
    plan.topics.length >= minTopics &&
    plan.topics.every(
      (topic) =>
        topic.sourceRanges.length >= minRanges &&
        topic.sourceRanges.every(
          (range) => range.sourceEnd > range.sourceStart && range.evidence
        )
    )
  )
}

/**
 * 신규 요약 탭이 기존 각도 선택 흐름을 재사용할 수 있는 경계.
 * overallSummary는 project.sourceOverview에, 반환값은 angleOptions에 저장하면 된다.
 */
export function videoSummaryPlanToAngleOptions(
  plan: VideoSummaryPlan,
  transcript: TranscriptSegment[] = []
): NewsAngleOption[] {
  return plan.topics.map((topic) => {
    const first = topic.sourceRanges[0]
    const last = topic.sourceRanges.at(-1)
    const hook =
      topic.sourceRanges.find(
        (range) =>
          range.role === "hook" && range.sourceEnd - range.sourceStart >= 0.8
      ) ??
      topic.sourceRanges.find(
        (range) => range.sourceEnd - range.sourceStart >= 0.8
      )
    const timedHook = hook
      ? fallbackColdOpenForAngle(
          {
            sourceStart: hook.sourceStart,
            sourceEnd: hook.sourceEnd,
          },
          transcript
        )
      : undefined
    return {
      id: topic.id,
      title: topic.title,
      summary: topic.summary,
      keywords: [...topic.keywords],
      evidence: topic.assemblyPreview.slice(0, 260),
      sourceStart: first?.sourceStart ?? 0,
      sourceEnd: last?.sourceEnd ?? first?.sourceEnd ?? 0,
      ranges: topic.sourceRanges.map((range) => ({
        id: range.id,
        label: range.label,
        summary: range.summary,
        evidence: range.evidence,
        sourceStart: range.sourceStart,
        sourceEnd: range.sourceEnd,
        role: range.role,
      })),
      ...(hook
        ? {
            coldOpen: timedHook ?? {
              text: hook.evidence.slice(0, 160),
              sourceStart: hook.sourceStart,
              sourceEnd: Math.min(hook.sourceEnd, hook.sourceStart + 7),
              score: 85,
              reason: "요약 구성의 대표 훅 발언",
              suitable: true,
            },
          }
        : {}),
      estimatedDurationSeconds: topic.estimatedDurationSeconds,
    }
  })
}

/** 2번 선택 없이 가장 강한 요약 구성 하나를 바로 제작값으로 바꾼다. */
export function videoSummaryPlanToAutomaticSelection(
  plan: VideoSummaryPlan,
  transcript: TranscriptSegment[] = []
): NewsAngleOption | null {
  const strongest = videoSummaryPlanToAngleOptions(plan, transcript)[0]
  return strongest
    ? { ...strongest, id: VIDEO_SUMMARY_SELECTION_ID }
    : null
}

/**
 * 영상 요약형 2번 화면에서 사용자가 직접 고를 수 있도록, AI가 묶어 둔
 * 주제별 구성을 다시 독립된 원본 구간 후보로 펼친다.
 */
export function videoSummaryPlanToRangeOptions(
  plan: VideoSummaryPlan,
  transcript: TranscriptSegment[] = []
): NewsAngleOption[] {
  const seen = new Set<string>()
  const options: NewsAngleOption[] = []

  for (const topic of plan.topics) {
    for (const range of topic.sourceRanges) {
      const timeKey = `${range.sourceStart.toFixed(2)}:${range.sourceEnd.toFixed(2)}`
      if (seen.has(range.id) || seen.has(timeKey)) continue
      seen.add(range.id)
      seen.add(timeKey)
      const sourceRange: NewsAngleSourceRange = {
        id: range.id,
        label: range.label,
        summary: range.summary,
        evidence: range.evidence,
        sourceStart: range.sourceStart,
        sourceEnd: range.sourceEnd,
        role: range.role,
      }
      const coldOpen = fallbackColdOpenForAngle(sourceRange, transcript)
      options.push({
        id: `video-summary-range-${range.id}`,
        title: range.label || topic.title,
        summary: range.summary || topic.summary,
        keywords: [...topic.keywords],
        evidence: range.evidence,
        sourceStart: range.sourceStart,
        sourceEnd: range.sourceEnd,
        ranges: [sourceRange],
        estimatedDurationSeconds: range.sourceEnd - range.sourceStart,
        ...(coldOpen ? { coldOpen } : {}),
      })
      if (options.length >= NEWS_SOURCE_ASSEMBLY_MAX_RANGES) return options
    }
  }

  return options
}

/** 사용자가 체크한 독립 구간들을 원본 시간순의 한 제작 선택값으로 합친다. */
export function buildVideoSummarySelection(
  options: NewsAngleOption[],
  selectedRangeIds: string[],
  transcript: TranscriptSegment[] = []
): NewsAngleOption | null {
  const selected = new Set(selectedRangeIds)
  const seen = new Set<string>()
  const ranges = options
    .flatMap((option) => option.ranges ?? [])
    .filter((range) => selected.has(range.id))
    .filter((range) => {
      const key = `${range.sourceStart.toFixed(2)}:${range.sourceEnd.toFixed(2)}`
      if (seen.has(range.id) || seen.has(key)) return false
      seen.add(range.id)
      seen.add(key)
      return true
    })
    .toSorted(
      (left, right) =>
        left.sourceStart - right.sourceStart || left.sourceEnd - right.sourceEnd
    )
    .slice(0, NEWS_SOURCE_ASSEMBLY_MAX_RANGES)
    .map((range, index, all) => ({
      ...range,
      role:
        index === 0
          ? ("hook" as const)
          : index === all.length - 1
            ? ("conclusion" as const)
            : ("evidence" as const),
    }))
  const first = ranges[0]
  const last = ranges.at(-1)
  if (!first || !last) return null

  const selectedOptions = options.filter((option) =>
    (option.ranges ?? []).some((range) => selected.has(range.id))
  )
  const title =
    selectedOptions[0]?.title || first.label || "선택한 영상 핵심 구간"
  const summary = selectedOptions
    .map((option) => option.summary.trim())
    .filter(Boolean)
    .filter((value, index, all) => all.indexOf(value) === index)
    .join(" ")
  const keywords = selectedOptions
    .flatMap((option) => option.keywords)
    .filter(Boolean)
    .filter((value, index, all) => all.indexOf(value) === index)
    .slice(0, 8)
  const coldOpen = fallbackColdOpenForAngle(first, transcript)

  return {
    id: VIDEO_SUMMARY_SELECTION_ID,
    title,
    summary: summary.slice(0, 420) || first.summary || first.evidence,
    keywords,
    evidence: ranges
      .map((range) => range.evidence)
      .filter(Boolean)
      .join("\n\n")
      .slice(0, 1_200),
    sourceStart: first.sourceStart,
    sourceEnd: last.sourceEnd,
    ranges,
    estimatedDurationSeconds:
      Math.round(
        ranges.reduce(
          (total, range) => total + range.sourceEnd - range.sourceStart,
          0
        ) * 100
      ) / 100,
    ...(coldOpen ? { coldOpen } : {}),
  }
}

/** 전체 전사를 누락 없이 AI 분석용 청크로 나눈다. */
export function buildVideoSummaryTranscriptChunks(
  transcript: TranscriptSegment[],
  maxCharacters = 10_000
): VideoSummaryTranscriptChunk[] {
  const limit = Math.max(80, Math.floor(maxCharacters))
  const segments = validTranscript(transcript)
  const chunks: VideoSummaryTranscriptChunk[] = []
  let current: VideoSummaryTranscriptChunk["segments"] = []
  let currentCharacters = 0

  const flush = () => {
    const first = current[0]
    const last = current.at(-1)
    if (!first || !last) return
    chunks.push({
      id: `summary-chunk-${chunks.length + 1}`,
      sourceStart: first.start,
      sourceEnd: last.end,
      segments: current,
    })
    current = []
    currentCharacters = 0
  }

  for (const segment of segments) {
    const bounds = transcriptSegmentSpeechBounds(segment)
    const next = {
      id: segment.id,
      start: bounds.start,
      end: bounds.end,
      text: normalizeWhitespace(segment.text),
    }
    const characters =
      next.text.length + next.id.length + String(next.start).length + 24
    if (current.length > 0 && currentCharacters + characters > limit) flush()
    current.push(next)
    currentCharacters += characters
  }
  flush()
  return chunks
}

function normalizeTopic(
  value: unknown,
  index: number,
  transcript: TranscriptSegment[],
  options: {
    sourceId: string
    minRanges: number
    maxRanges: number
    coverage: VideoSummaryCoverage
    minDurationSeconds?: number
    targetDurationSeconds?: number
    maxDurationSeconds?: number
  }
): VideoSummaryTopicOption | null {
  const record = asRecord(value)
  const title = koreanText(record.title, 80)
  const summary = koreanText(record.summary, 420)
  if (!title || !summary) return null

  const id = cleanIdentifier(record.id, `summary-topic-${index + 1}`)
  const rawRanges = Array.isArray(record.sourceRanges)
    ? record.sourceRanges
    : Array.isArray(record.ranges)
      ? record.ranges
      : []
  const lockedRanges = rawRanges
    .flatMap((range, rangeIndex) => {
      const normalized = normalizeSourceRange(
        range,
        `${id}-range-${rangeIndex + 1}`,
        options.sourceId,
        transcript,
        options.coverage
      )
      return normalized ? [normalized] : []
    })
    .toSorted(
      (left, right) =>
        left.sourceStart - right.sourceStart || left.sourceEnd - right.sourceEnd
    )
  const sourceRanges = fitVideoSummaryRangesToDuration(
    coalesceSourceRanges(lockedRanges, transcript, options.sourceId).slice(
      0,
      options.maxRanges
    ),
    {
      minRanges: options.minRanges,
      minDurationSeconds: options.minDurationSeconds,
      targetDurationSeconds: options.targetDurationSeconds,
      maxDurationSeconds: options.maxDurationSeconds,
    }
  )
    .map((range, order) => ({ ...range, order }))
  if (sourceRanges.length < options.minRanges) return null

  const keywords = Array.isArray(record.keywords)
    ? record.keywords
        .filter((keyword): keyword is string => typeof keyword === "string")
        .map((keyword) => normalizeWhitespace(keyword).slice(0, 40))
        .filter(Boolean)
        .slice(0, 8)
    : []
  const assemblyPreview = sourceRanges
    .map((range) => range.evidence)
    .filter(Boolean)
    .join("\n\n")
  const estimatedDurationSeconds = round(
    sourceRanges.reduce(
      (total, range) => total + (range.sourceEnd - range.sourceStart),
      0
    )
  )
  return {
    id,
    title,
    summary,
    keywords,
    sourceRanges,
    assemblyPreview,
    estimatedDurationSeconds,
  }
}

function fitVideoSummaryRangesToDuration(
  ranges: VideoSummarySourceRange[],
  options: {
    minRanges: number
    minDurationSeconds?: number
    targetDurationSeconds?: number
    maxDurationSeconds?: number
  }
) {
  const maximum = Number(options.maxDurationSeconds)
  if (!Number.isFinite(maximum) || maximum <= 0) return ranges
  const total = ranges.reduce((sum, range) => sum + rangeDuration(range), 0)
  if (total <= maximum + 0.01) return ranges

  const minimum = Math.min(
    maximum,
    Math.max(0, Number(options.minDurationSeconds) || 0)
  )
  const target = Math.min(
    maximum,
    Math.max(minimum, Number(options.targetDurationSeconds) || minimum)
  )
  const ranked = ranges
    .map((range, index) => ({ range, index }))
    .toSorted(
      (left, right) =>
        rangeRolePriority(right.range.role) -
          rangeRolePriority(left.range.role) ||
        left.index - right.index
    )
  const selected: Array<{ range: VideoSummarySourceRange; index: number }> = []
  let duration = 0

  // 짧은 핵심 발언만 점수순으로 채우면 훅/근거만 남고 맥락이나 결론이
  // 사라질 수 있다. 우선 서사의 뼈대를 한 구간씩 확보한 뒤 나머지를
  // 중요도순으로 채운다. 단, 상한을 넘겨 억지로 넣지는 않는다.
  for (const role of ["hook", "context", "conclusion"] as const) {
    const candidate = ranked.find((item) => item.range.role === role)
    if (!candidate) continue
    const nextDuration = duration + rangeDuration(candidate.range)
    if (nextDuration > maximum + 0.01) continue
    selected.push(candidate)
    duration = nextDuration
  }

  for (const candidate of ranked) {
    if (selected.includes(candidate)) continue
    const nextDuration = duration + rangeDuration(candidate.range)
    if (nextDuration > maximum + 0.01) continue
    selected.push(candidate)
    duration = nextDuration
    if (duration >= target && selected.length >= options.minRanges) break
  }
  if (selected.length < options.minRanges || duration < minimum) {
    for (const candidate of ranked) {
      if (selected.includes(candidate)) continue
      const nextDuration = duration + rangeDuration(candidate.range)
      if (nextDuration > maximum + 0.01) continue
      selected.push(candidate)
      duration = nextDuration
      if (selected.length >= options.minRanges && duration >= minimum) break
    }
  }

  return (selected.length ? selected : ranked.slice(0, options.minRanges))
    .toSorted((left, right) => left.index - right.index)
    .map(({ range }) => range)
}

function rangeRolePriority(role: VideoSummaryRangeRole) {
  if (role === "hook") return 5
  if (role === "evidence") return 4
  if (role === "context") return 3
  return 2
}

function rangeDuration(range: VideoSummarySourceRange) {
  return Math.max(0, range.sourceEnd - range.sourceStart)
}

function normalizeSourceRange(
  value: unknown,
  fallbackId: string,
  sourceId: string,
  transcript: TranscriptSegment[],
  coverage: VideoSummaryCoverage
): VideoSummarySourceRange | null {
  const record = asRecord(value)
  const requestedStart = finiteNumber(
    record.sourceStart ?? record.source_start ?? record.start
  )
  const requestedEnd = finiteNumber(
    record.sourceEnd ?? record.source_end ?? record.end
  )
  if (requestedStart === null || requestedEnd === null) return null
  if (
    requestedEnd <= requestedStart ||
    coverage.sourceEnd <= coverage.sourceStart
  )
    return null

  const snapped = snapSourceRangeToCompleteUtterance(
    requestedStart,
    requestedEnd,
    transcript,
    {
      minimumStart: coverage.sourceStart,
      maximumEnd: coverage.sourceEnd,
    }
  )
  return lockedRangeFromBounds(
    snapped.start,
    snapped.end,
    cleanIdentifier(record.id, fallbackId),
    sourceId,
    normalizeRole(record.role),
    cleanText(record.label ?? record.title, 80),
    cleanText(record.summary, 300),
    transcript
  )
}

function lockedRangeFromBounds(
  start: number,
  end: number,
  id: string,
  sourceId: string,
  role: VideoSummaryRangeRole,
  label: string,
  summary: string,
  transcript: TranscriptSegment[]
): VideoSummarySourceRange | null {
  const completeStart = completeTranscriptStart(start, transcript)
  const segments = transcript.filter((segment) => {
    const speech = transcriptSegmentSpeechBounds(segment)
    return speech.end > completeStart + 0.001 && speech.start < end - 0.001
  })
  const first = segments[0]
  const last = segments.at(-1)
  if (!first || !last) return null
  const sourceStart = round(transcriptSegmentSpeechBounds(first).start)
  const trailingTrim = trimTrailingBroadcastBoilerplate(last)
  const sourceEnd = round(
    trailingTrim?.sourceEnd ?? transcriptSegmentSpeechBounds(last).end
  )
  if (sourceEnd - sourceStart < 0.12) return null
  const evidence = segments
    .map((segment) =>
      segment === last && trailingTrim
        ? trailingTrim.text
        : normalizeWhitespace(segment.text)
    )
    .filter(Boolean)
    .join(" ")
  return {
    id,
    sourceId,
    sourceStart,
    sourceEnd,
    order: 0,
    role,
    label: label || `핵심 구간 ${id.split("-").at(-1) ?? ""}`.trim(),
    summary: summary || evidence,
    evidence,
    transcriptSegmentIds: segments.map((segment) => segment.id),
  }
}

function completeTranscriptStart(start: number, transcript: TranscriptSegment[]) {
  const firstIndex = transcript.findIndex(
    (segment) => transcriptSegmentSpeechBounds(segment).end > start + 0.001
  )
  if (firstIndex <= 0) return start
  let index = firstIndex
  while (index > 0) {
    const previous = transcript[index - 1]!
    const current = transcript[index]!
    const previousBounds = transcriptSegmentSpeechBounds(previous)
    const currentBounds = transcriptSegmentSpeechBounds(current)
    if (
      currentBounds.start - previousBounds.end > 0.12 ||
      transcriptTextEndsUtterance(previous.text)
    ) {
      break
    }
    index -= 1
  }
  return transcriptSegmentSpeechBounds(transcript[index]!).start
}

function trimTrailingBroadcastBoilerplate(segment: TranscriptSegment) {
  const text = normalizeWhitespace(segment.text)
  const match = text.match(
    /(?:\s|^)(?:(?:MBC|KBS|SBS|YTN|JTBC|TV\s*조선|MBN|CBS)\s*(?:뉴스)?\s*)?(?:[\uAC00-\uD7A3]{2,4}\s+)?(?:기자|앱커)(?:입니다|였습니다)[.!?]?$/u
  )
  if (!match || match.index === undefined) return null
  const content = text.slice(0, match.index).trim()
  if (!content || !transcriptTextEndsUtterance(content)) return null
  const bounds = transcriptSegmentSpeechBounds(segment)
  const words = validWords(segment)
  const boilerplateWordCount = match[0].trim().split(/\s+/).length
  const exactWordEnd =
    words.length > boilerplateWordCount
      ? words[words.length - boilerplateWordCount - 1]?.end
      : undefined
  const contentWeight = content.replace(/\s+/g, "").length
  const totalWeight = Math.max(1, text.replace(/\s+/g, "").length)
  const estimatedEnd =
    bounds.start + (bounds.end - bounds.start) * (contentWeight / totalWeight)
  const sourceEnd = Math.min(
    bounds.end - 0.12,
    Math.max(bounds.start + 0.12, exactWordEnd ?? estimatedEnd)
  )
  return { text: content, sourceEnd }
}

function transcriptTextEndsUtterance(value: string) {
  return /(?:[.!?]["'’”)]*|(?:다|요|죠|네|까|습니다|했습니다|됩니다|입니다|였습니다))\s*$/u.test(
    normalizeWhitespace(value)
  )
}

function coalesceSourceRanges(
  ranges: VideoSummarySourceRange[],
  transcript: TranscriptSegment[],
  sourceId: string
) {
  const merged: VideoSummarySourceRange[] = []
  for (const range of ranges) {
    const previous = merged.at(-1)
    if (!previous || range.sourceStart > previous.sourceEnd + 0.08) {
      merged.push(range)
      continue
    }
    const combined = lockedRangeFromBounds(
      previous.sourceStart,
      Math.max(previous.sourceEnd, range.sourceEnd),
      previous.id,
      sourceId,
      mergedRangeRole(previous.role, range.role),
      previous.label,
      previous.summary,
      transcript
    )
    if (combined) merged[merged.length - 1] = combined
  }
  return merged
}

function mergedRangeRole(
  previous: VideoSummaryRangeRole,
  next: VideoSummaryRangeRole
) {
  if (previous === "hook") return previous
  if (next === "conclusion") return next
  if (previous === "context") return previous
  return next
}

function transcriptCoverage(
  transcript: TranscriptSegment[]
): VideoSummaryCoverage {
  const first = transcript[0]
  const last = transcript.at(-1)
  return {
    sourceStart: first ? round(transcriptSegmentSpeechBounds(first).start) : 0,
    sourceEnd: last ? round(transcriptSegmentSpeechBounds(last).end) : 0,
    transcriptSegmentCount: transcript.length,
    transcriptWordCount: transcript.reduce(
      (count, segment) => count + validWords(segment).length,
      0
    ),
  }
}

function validTranscript(transcript: TranscriptSegment[]) {
  return transcript
    .filter((segment) => {
      const bounds = transcriptSegmentSpeechBounds(segment)
      return (
        normalizeWhitespace(segment.text).length > 0 &&
        Number.isFinite(bounds.start) &&
        Number.isFinite(bounds.end) &&
        bounds.end > bounds.start
      )
    })
    .toSorted((left, right) => {
      const leftBounds = transcriptSegmentSpeechBounds(left)
      const rightBounds = transcriptSegmentSpeechBounds(right)
      return (
        leftBounds.start - rightBounds.start || leftBounds.end - rightBounds.end
      )
    })
}

function transcriptSegmentSpeechBounds(segment: TranscriptSegment) {
  const words = validWords(segment)
  if (!words.length) return { start: segment.start, end: segment.end }
  return {
    start: Math.min(...words.map((word) => word.start)),
    end: Math.max(...words.map((word) => word.end)),
  }
}

function validWords(segment: TranscriptSegment) {
  return segment.words.filter(
    (word) =>
      normalizeWhitespace(word.text).length > 0 &&
      Number.isFinite(word.start) &&
      Number.isFinite(word.end) &&
      word.end > word.start
  )
}

function normalizeRole(value: unknown): VideoSummaryRangeRole {
  return value === "hook" || value === "context" || value === "conclusion"
    ? value
    : "evidence"
}

function koreanText(value: unknown, maxLength: number) {
  const text = cleanText(value, maxLength)
  return text && isPrimarilyKorean(text) ? text : ""
}

function cleanText(value: unknown, maxLength: number) {
  return typeof value === "string"
    ? normalizeWhitespace(value).slice(0, maxLength)
    : ""
}

function cleanIdentifier(value: unknown, fallback: string) {
  if (typeof value !== "string") return fallback
  const normalized = value.trim().replace(/[^0-9A-Za-z_-]/g, "-")
  return normalized ? normalized.slice(0, 120) : fallback
}

function normalizeWhitespace(value: string) {
  return value.replace(/\s+/g, " ").trim()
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

function clampInteger(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, Math.floor(value)))
}

function round(value: number) {
  return Math.round(value * 1000) / 1000
}
