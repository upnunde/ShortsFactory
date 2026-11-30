import { NEWS_SOURCE_ASSEMBLY_MAX_RANGES } from "./source-assembly.ts"

export type NewsAngleSourceRange = {
  id: string
  label: string
  summary: string
  evidence: string
  sourceStart: number
  sourceEnd: number
  role?: "hook" | "context" | "evidence" | "conclusion"
}

export type NewsColdOpen = {
  text: string
  sourceStart: number
  sourceEnd: number
  score: number
  reason: string
  suitable: boolean
}

export type NewsAngleOption = {
  id: string
  title: string
  summary: string
  keywords: string[]
  /** 선택 구간에서 실제로 확인되는 원문 일부. AI 요약과 원본 근거를 구분한다. */
  evidence: string
  /** 이 주제를 뒷받침하는 원본 구간(초). 없으면 0. */
  sourceStart: number
  sourceEnd: number
  /** 영상 요약형에서 하나의 주제를 조립하는 복수 원본 구간. */
  ranges?: NewsAngleSourceRange[]
  /** 공백 구간을 제외한 ranges 실제 재생 시간 합계. */
  estimatedDurationSeconds?: number
  /** TTS 서두 앞에 잠깐 보여 줄 원본 발언. 적합할 때만 존재한다. */
  coldOpen?: NewsColdOpen
}

export type AngleTranscriptSegment = {
  id: string
  text: string
  start: number
  end: number
  words?: Array<{ text: string; start: number; end: number }>
}

export function angleHasLockedRange(
  angle: Pick<NewsAngleOption, "sourceStart" | "sourceEnd">
) {
  return (
    Number.isFinite(angle.sourceStart) &&
    Number.isFinite(angle.sourceEnd) &&
    angle.sourceEnd - angle.sourceStart >= 3
  )
}

/**
 * 모델이 별도 콜드 오픈을 고르지 못해도 확정된 주제 구간의 첫 호흡을
 * 단어 경계에서 7초 이내로 잘라 자동 훅으로 쓴다.
 */
export function fallbackColdOpenForAngle(
  angle: Pick<NewsAngleOption, "sourceStart" | "sourceEnd">,
  transcript: AngleTranscriptSegment[]
): NewsColdOpen | undefined {
  const rangeStart = Math.max(0, Math.min(angle.sourceStart, angle.sourceEnd))
  const rangeEnd = Math.max(rangeStart, angle.sourceStart, angle.sourceEnd)
  if (rangeEnd - rangeStart < 0.8) return undefined

  const segments = transcript
    .filter(
      (segment) =>
        segment.text.trim() &&
        segment.end > rangeStart &&
        segment.start < rangeEnd
    )
    .toSorted((left, right) => left.start - right.start || left.end - right.end)
  if (!segments.length) return undefined

  const words = segments
    .flatMap((segment) => segment.words ?? [])
    .filter(
      (word) =>
        word.text.trim() &&
        Number.isFinite(word.start) &&
        Number.isFinite(word.end) &&
        word.end > word.start &&
        word.start >= rangeStart - 0.05 &&
        word.end <= rangeEnd + 0.05
    )
    .toSorted((left, right) => left.start - right.start || left.end - right.end)
  const start = words[0]?.start ?? Math.max(rangeStart, segments[0]!.start)
  const maximumEnd = Math.min(rangeEnd, start + 7)
  const availableWords = words.filter(
    (word) => word.start >= start && word.end <= maximumEnd + 0.001
  )
  const sentenceEnd = availableWords.find(
    (word) =>
      word.end - start >= 0.8 && /[.!?。！？…]["'”’)]*$/u.test(word.text.trim())
  )?.end
  const pauseEnd = availableWords.find((word, index) => {
    const next = availableWords[index + 1]
    return word.end - start >= 0.8 && next && next.start - word.end >= 0.55
  })?.end
  const wordEnd = availableWords.at(-1)?.end
  // 단어 타임스탬프가 없는 긴 구간은 문장 중간을 임의로 자르지 않고
  // 4번 수동 훅 설정으로 남긴다.
  const wholeSegmentEnd = segments.find(
    (segment) =>
      segment.start >= rangeStart - 0.05 &&
      segment.end <= maximumEnd + 0.001 &&
      segment.end - start >= 0.8
  )?.end
  const end = sentenceEnd ?? pauseEnd ?? wordEnd ?? wholeSegmentEnd
  if (end === undefined) return undefined
  if (end - start < 0.8) return undefined

  const text =
    words
      .filter((word) => word.end > start && word.start < end)
      .map((word) => word.text.trim())
      .filter(Boolean)
      .join(" ") ||
    segments
      .filter((segment) => segment.end > start && segment.start < end)
      .map((segment) => segment.text.trim())
      .filter(Boolean)
      .join(" ")
  if (!text) return undefined

  return {
    text: text.replace(/\s+/g, " ").trim().slice(0, 160),
    sourceStart: Math.round(start * 100) / 100,
    sourceEnd: Math.round(end * 100) / 100,
    score: 75,
    reason: "확정한 핵심 구간의 자연스러운 첫 호흡",
    suitable: true,
  }
}

/**
 * 각도 분석 프롬프트용 전사. 앞부분만 자르지 않고 영상 전체에서
 * 시간순으로 고르게 뽑아 토큰 한도 안에서 초·중·후반 핵심을 모두 보게 한다.
 */
export function selectTranscriptForAnglePrompt<
  T extends AngleTranscriptSegment,
>(transcript: T[], options: { maxSegments?: number } = {}) {
  const maxSegments = Math.max(24, Math.floor(options.maxSegments ?? 160))
  const ordered = transcript
    .filter(
      (segment) =>
        segment.text.trim().length > 0 &&
        Number.isFinite(segment.start) &&
        Number.isFinite(segment.end) &&
        segment.end > segment.start
    )
    .toSorted((left, right) => left.start - right.start || left.end - right.end)
  if (ordered.length <= maxSegments) return ordered

  const selected: T[] = []
  const seen = new Set<number>()
  for (let slot = 0; slot < maxSegments; slot += 1) {
    const index = Math.round(
      (slot * (ordered.length - 1)) / Math.max(1, maxSegments - 1)
    )
    if (seen.has(index)) continue
    seen.add(index)
    selected.push(ordered[index]!)
  }
  return selected
}

/** 실제 사용할 원본 구간과 겹치는 전사 문장을 빠짐없이 시간순으로 반환한다. */
export function transcriptForAngle<T extends AngleTranscriptSegment>(
  angle: Pick<NewsAngleOption, "sourceStart" | "sourceEnd">,
  transcript: T[]
) {
  if (!angleHasLockedRange(angle)) return []

  return transcript
    .filter((segment) => {
      const speech = angleTranscriptSpeechBounds(segment)
      return (
        Number.isFinite(segment.start) &&
        Number.isFinite(segment.end) &&
        speech.end > angle.sourceStart &&
        speech.start < angle.sourceEnd &&
        segment.text.trim().length > 0
      )
    })
    .toSorted((a, b) => {
      const aSpeech = angleTranscriptSpeechBounds(a)
      const bSpeech = angleTranscriptSpeechBounds(b)
      return aSpeech.start - bSpeech.start || aSpeech.end - bSpeech.end
    })
}

/** 2번에서 보여주는 문장 범위와 실제 영상 범위를 동일하게 맞춘다. */
export function lockAngleRangeToTranscript<T extends NewsAngleOption>(
  angle: T,
  transcript: AngleTranscriptSegment[]
): T {
  const segments = transcriptForAngle(angle, transcript)
  const first = segments[0]
  const last = segments.at(-1)
  if (!first || !last) return angle

  return {
    ...angle,
    sourceStart:
      Math.round(angleTranscriptSpeechBounds(first).start * 100) / 100,
    sourceEnd: Math.round(angleTranscriptSpeechBounds(last).end * 100) / 100,
  }
}

/** 주어·대상이 없는 짧은 서술어부터 시작하면 바로 앞 발언까지 포함한다. */
export function includeLeadingContext<T extends NewsAngleOption>(
  angle: T,
  transcript: AngleTranscriptSegment[]
): T {
  const ordered = transcript
    .filter((segment) => {
      const speech = angleTranscriptSpeechBounds(segment)
      return (
        segment.text.trim() &&
        Number.isFinite(speech.start) &&
        Number.isFinite(speech.end) &&
        speech.end > speech.start
      )
    })
    .toSorted((left, right) => {
      const leftSpeech = angleTranscriptSpeechBounds(left)
      const rightSpeech = angleTranscriptSpeechBounds(right)
      return (
        leftSpeech.start - rightSpeech.start || leftSpeech.end - rightSpeech.end
      )
    })
  const firstIndex = ordered.findIndex((segment) => {
    const speech = angleTranscriptSpeechBounds(segment)
    return speech.end > angle.sourceStart && speech.start < angle.sourceEnd
  })
  if (firstIndex <= 0) return angle
  const firstText = ordered[firstIndex]!.text.replace(/\s+/g, " ").trim()
  if (!openingNeedsContext(firstText)) return angle

  let contextIndex = firstIndex - 1
  while (
    contextIndex > 0 &&
    !/[.!?。！？]["'”’)]*\s*$/.test(ordered[contextIndex - 1]!.text.trim())
  ) {
    contextIndex -= 1
  }
  return {
    ...angle,
    sourceStart:
      Math.round(
        angleTranscriptSpeechBounds(ordered[contextIndex]!).start * 100
      ) / 100,
  }
}

/** 자막 표시 tail이 아닌 단어 타임스탬프를 각도 범위의 기준으로 쓴다. */
function angleTranscriptSpeechBounds(segment: AngleTranscriptSegment) {
  const words = (segment.words ?? []).filter(
    (word) =>
      word.text.trim() &&
      Number.isFinite(word.start) &&
      Number.isFinite(word.end) &&
      word.end > word.start
  )
  if (!words.length) return { start: segment.start, end: segment.end }
  return {
    start: Math.min(...words.map((word) => word.start)),
    end: Math.max(...words.map((word) => word.end)),
  }
}

function openingNeedsContext(text: string) {
  if (!text) return false
  if (
    /^(?:그래서|그런데|하지만|그러나|그리고|그러니까|때문에|결국|반면|또한|즉|그러면서|이 때문에|그 결과|이런 상황에서|그게|이게)(?:\s|[,，])/u.test(
      text
    )
  ) {
    return true
  }
  const compact = text.replace(/\s+/g, "")
  const hasExplicitSubject =
    /[가-힣A-Za-z0-9]+(?:은|는|이|가|께서)(?:\s|[,，])/u.test(text)
  return (!text.includes(" ") || compact.length <= 14) && !hasExplicitSubject
}

export function normalizeAngleOptions(
  value: unknown,
  options: { maxOptions?: number } = {}
): NewsAngleOption[] {
  if (!Array.isArray(value)) return []
  const maxOptions = Math.max(
    1,
    Math.min(32, Math.floor(options.maxOptions ?? 10))
  )
  return value
    .flatMap((item, index) => {
      if (!item || typeof item !== "object") return []
      const record = item as Partial<NewsAngleOption> & {
        source_start?: unknown
        source_end?: unknown
        start?: unknown
        end?: unknown
      }
      const title = typeof record.title === "string" ? record.title.trim() : ""
      const summary =
        typeof record.summary === "string" ? record.summary.trim() : ""
      if (!title || !summary) return []
      const ranges = normalizeAngleRanges(record.ranges)
      const rawStart = Number(
        record.sourceStart ??
          record.source_start ??
          record.start ??
          ranges[0]?.sourceStart
      )
      const rawEnd = Number(
        record.sourceEnd ??
          record.source_end ??
          record.end ??
          ranges.at(-1)?.sourceEnd
      )
      const sourceStart = Number.isFinite(rawStart) ? Math.max(0, rawStart) : 0
      const sourceEnd = Number.isFinite(rawEnd)
        ? Math.max(sourceStart, rawEnd)
        : sourceStart
      const coldOpen = normalizeColdOpen(record.coldOpen)
      return [
        {
          id:
            typeof record.id === "string" && record.id.trim()
              ? record.id.trim()
              : `angle-${index + 1}`,
          title: title.slice(0, 80),
          summary: summary.slice(0, 180),
          keywords: Array.isArray(record.keywords)
            ? record.keywords
                .filter((term): term is string => typeof term === "string")
                .map((term) => term.trim())
                .filter(Boolean)
                .slice(0, 6)
            : [],
          evidence:
            typeof record.evidence === "string"
              ? record.evidence.trim().slice(0, 260)
              : "",
          sourceStart: Math.round(sourceStart * 100) / 100,
          sourceEnd: Math.round(sourceEnd * 100) / 100,
          ...(ranges.length ? { ranges } : {}),
          ...(coldOpen ? { coldOpen } : {}),
          ...(ranges.length ||
          Number.isFinite(Number(record.estimatedDurationSeconds))
            ? {
                estimatedDurationSeconds:
                  Math.round(
                    (ranges.length
                      ? ranges.reduce(
                          (total, range) =>
                            total + (range.sourceEnd - range.sourceStart),
                          0
                        )
                      : Math.max(0, Number(record.estimatedDurationSeconds))) *
                      100
                  ) / 100,
              }
            : {}),
        } satisfies NewsAngleOption,
      ]
    })
    .slice(0, maxOptions)
}

function normalizeAngleRanges(value: unknown): NewsAngleSourceRange[] {
  if (!Array.isArray(value)) return []
  return value
    .flatMap((item, index) => {
      if (!item || typeof item !== "object") return []
      const record = item as Partial<NewsAngleSourceRange> & {
        source_start?: unknown
        source_end?: unknown
        start?: unknown
        end?: unknown
      }
      const rawStart = Number(
        record.sourceStart ?? record.source_start ?? record.start
      )
      const rawEnd = Number(record.sourceEnd ?? record.source_end ?? record.end)
      if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) return []
      const sourceStart = Math.max(0, rawStart)
      const sourceEnd = Math.max(sourceStart, rawEnd)
      if (sourceEnd - sourceStart < 0.12) return []
      return [
        {
          id:
            typeof record.id === "string" && record.id.trim()
              ? record.id.trim().slice(0, 120)
              : `angle-range-${index + 1}`,
          label:
            typeof record.label === "string"
              ? record.label.trim().slice(0, 80)
              : `핵심 구간 ${index + 1}`,
          summary:
            typeof record.summary === "string"
              ? record.summary.trim().slice(0, 300)
              : "",
          evidence:
            typeof record.evidence === "string"
              ? record.evidence.trim().slice(0, 600)
              : "",
          sourceStart: Math.round(sourceStart * 100) / 100,
          sourceEnd: Math.round(sourceEnd * 100) / 100,
          ...(record.role === "hook" ||
          record.role === "context" ||
          record.role === "conclusion"
            ? { role: record.role }
            : record.role === "evidence"
              ? { role: "evidence" as const }
              : {}),
        },
      ]
    })
    .toSorted(
      (left, right) =>
        left.sourceStart - right.sourceStart || left.sourceEnd - right.sourceEnd
    )
    .slice(0, NEWS_SOURCE_ASSEMBLY_MAX_RANGES)
}

function normalizeColdOpen(value: unknown): NewsColdOpen | undefined {
  if (!value || typeof value !== "object") return undefined
  const record = value as Partial<NewsColdOpen> & {
    start?: unknown
    end?: unknown
  }
  const sourceStart = Number(record.sourceStart ?? record.start)
  const sourceEnd = Number(record.sourceEnd ?? record.end)
  const score = Number(record.score)
  const text = typeof record.text === "string" ? record.text.trim() : ""
  if (
    !text ||
    !Number.isFinite(sourceStart) ||
    !Number.isFinite(sourceEnd) ||
    sourceEnd - sourceStart < 0.8 ||
    sourceEnd - sourceStart > 7
  ) {
    return undefined
  }
  const normalizedScore = Number.isFinite(score)
    ? Math.max(0, Math.min(100, Math.round(score)))
    : 0
  return {
    text: text.slice(0, 160),
    sourceStart: Math.round(Math.max(0, sourceStart) * 100) / 100,
    sourceEnd: Math.round(Math.max(sourceStart, sourceEnd) * 100) / 100,
    score: normalizedScore,
    reason:
      typeof record.reason === "string"
        ? record.reason.trim().slice(0, 180)
        : "",
    suitable: record.suitable === true && normalizedScore >= 75,
  }
}
