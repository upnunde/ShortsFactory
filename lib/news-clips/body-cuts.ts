import { reportSceneAudioMode } from "./report.ts"
import { scaleQuoteTimelineSeconds } from "./playback.ts"
import { makeKeepRanges } from "./timeline.ts"
import type {
  KeepRange,
  NewsReportScene,
  RemovedRange,
  SubtitleCue,
} from "./types.ts"

const MINIMUM_BODY_PIECE_SECONDS = 0.1

type BodyBounds = { start: number; end: number }
type SourceRange = { start: number; end: number }

export type BuildupBodyCutPlan = {
  scenes: NewsReportScene[]
  keepRanges: KeepRange[]
  activeCuts: RemovedRange[]
  deletedDuration: number
  reason: "" | "body-cut-range-invalid" | "body-cut-removes-all"
}

export function activeManualBodyCuts(
  removedRanges: RemovedRange[],
  bounds: BodyBounds
) {
  const start = Math.min(bounds.start, bounds.end)
  const end = Math.max(bounds.start, bounds.end)
  return removedRanges
    .filter(
      (range) =>
        range.reason === "manual" &&
        !range.restored &&
        Number.isFinite(range.start) &&
        Number.isFinite(range.end) &&
        range.end > range.start &&
        range.end > start &&
        range.start < end
    )
    .map((range) => ({
      ...range,
      start: round(Math.max(start, range.start)),
      end: round(Math.min(end, range.end)),
    }))
    .sort((left, right) => left.start - right.start || left.end - right.end)
}

export function sourceRangeOverlapsManualCut(
  start: number,
  end: number,
  cuts: RemovedRange[]
) {
  return cuts.some((range) => range.end > start && range.start < end)
}

/**
 * 수동 삭제 구간을 원본 quote 장면의 빈틈으로 표현한다.
 * 렌더러는 각 quote-cut의 영상·원본 음성을 순서대로 이어 붙이고 자막을
 * 다시 계산하므로 삭제 이후의 타임라인이 같은 길이만큼 자동으로 당겨진다.
 */
export function applyBuildupBodyCuts(
  scenes: NewsReportScene[],
  bounds: BodyBounds,
  removedRanges: RemovedRange[],
  options: {
    primarySourceId?: string
    templates?: NewsReportScene[]
  } = {}
): BuildupBodyCutPlan {
  const start = Math.max(0, Math.min(bounds.start, bounds.end))
  const end = Math.max(start, Math.max(bounds.start, bounds.end))
  const activeCuts = activeManualBodyCuts(removedRanges, { start, end })
  const unchanged = {
    scenes,
    keepRanges: [] as KeepRange[],
    activeCuts,
    deletedDuration: 0,
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || end - start < 0.2) {
    return { ...unchanged, reason: "body-cut-range-invalid" }
  }

  const rawKeeps = makeKeepRanges(start, end, activeCuts).filter(
    (range) => range.sourceEnd - range.sourceStart >= MINIMUM_BODY_PIECE_SECONDS
  )
  if (!rawKeeps.length) {
    return { ...unchanged, reason: "body-cut-removes-all" }
  }
  const keepRanges = reindexKeepRanges(rawKeeps)
  const quoteTemplates = (options.templates ?? scenes).filter(isBuildupQuote)
  const fallbackTemplate = quoteTemplates[0] ?? scenes.find(isBuildupQuote)
  if (!fallbackTemplate) {
    return { ...unchanged, reason: "body-cut-range-invalid" }
  }

  const quoteScenes = keepRanges.map((keep, index): NewsReportScene => {
    const template =
      bestTemplateForRange(quoteTemplates, keep) ?? fallbackTemplate
    const split = activeCuts.length > 0 || keepRanges.length > 1
    return {
      ...template,
      id: split ? `buildup2-quote-cut-${index + 1}` : "buildup2-quote",
      narration: "",
      part: "body",
      audioMode: "original",
      visualMode: "quote",
      visual: "quote",
      sourceId: template.sourceId || options.primarySourceId || undefined,
      sourceStart: keep.sourceStart,
      sourceEnd: keep.sourceEnd,
      ...(template.crop ? { crop: { ...template.crop } } : {}),
    }
  })
  const firstQuoteIndex = scenes.findIndex(isBuildupQuote)
  const withoutQuotes = scenes.filter((scene) => !isBuildupQuote(scene))
  const insertionIndex =
    firstQuoteIndex < 0
      ? Math.max(
          0,
          withoutQuotes.findIndex((scene) => scene.id === "end-cta")
        )
      : scenes
          .slice(0, firstQuoteIndex)
          .filter((scene) => !isBuildupQuote(scene)).length
  const nextScenes = [
    ...withoutQuotes.slice(0, insertionIndex),
    ...quoteScenes,
    ...withoutQuotes.slice(insertionIndex),
  ]
  const keptDuration = keepRanges.reduce(
    (total, range) => total + range.sourceEnd - range.sourceStart,
    0
  )

  return {
    scenes: nextScenes,
    keepRanges,
    activeCuts,
    deletedDuration: round(Math.max(0, end - start - keptDuration)),
    reason: "",
  }
}

/**
 * 각 keep 조각은 source-timed 자막과 하나 이상 겹쳐야 한다. 겹침이 없는
 * 고아 조각만 제거하고, 자막이 있는 조각의 앞뒤 여백과 내부 호흡은 유지한다.
 */
export function pruneOrphanBuildupBodyCuts(
  scenes: NewsReportScene[],
  keepRanges: KeepRange[],
  retainedSubtitleRanges: SourceRange[]
) {
  const quoteScenes = scenes.filter(isBuildupQuote)
  if (!quoteScenes.length) {
    return { scenes, keepRanges, changed: false }
  }

  const usableRanges = retainedSubtitleRanges
    .map((range) => ({
      start: Math.min(range.start, range.end),
      end: Math.max(range.start, range.end),
    }))
    .filter(
      (range) =>
        Number.isFinite(range.start) &&
        Number.isFinite(range.end) &&
        range.end - range.start >= 0.04 &&
        quoteScenes.some(
          (scene) =>
            range.end > scene.sourceStart + 0.001 &&
            range.start < scene.sourceEnd - 0.001
        )
    )
  if (!usableRanges.length) {
    return { scenes, keepRanges, changed: false }
  }

  const retainedIds = new Set<string>()
  for (const scene of quoteScenes) {
    const overlapsSubtitle = usableRanges.some(
      (range) =>
        range.end > scene.sourceStart + 0.001 &&
        range.start < scene.sourceEnd - 0.001
    )
    if (overlapsSubtitle) retainedIds.add(scene.id)
  }
  if (!retainedIds.size) {
    return { scenes, keepRanges, changed: false }
  }

  const nextScenes = scenes.flatMap((scene) => {
    if (!isBuildupQuote(scene)) return [scene]
    return retainedIds.has(scene.id) ? [scene] : []
  })
  const nextQuoteScenes = nextScenes.filter(isBuildupQuote)
  const nextKeepRanges = reindexKeepRanges(
    nextQuoteScenes.map((scene) => ({
      sourceStart: scene.sourceStart,
      sourceEnd: scene.sourceEnd,
      outputStart: 0,
      outputEnd: 0,
    }))
  )
  const changed = nextQuoteScenes.length !== quoteScenes.length

  return changed
    ? { scenes: nextScenes, keepRanges: nextKeepRanges, changed: true }
    : { scenes, keepRanges, changed: false }
}

/**
 * 본문 컷 이후에도 남은 자막은 새 quote-cut 장면으로 다시 붙인다.
 * 매칭 실패 시 자막을 버리지 않고 가장 가까운 본문 장면에 연결한다.
 */
export function remapSubtitlesAfterBodyCut(input: {
  cues: SubtitleCue[]
  previousScenes: NewsReportScene[]
  nextScenes: NewsReportScene[]
  deletedSourceStart: number
  deletedSourceEnd: number
  deletedCaptionId?: string
  deletedCaptionEnd?: number
  resolveSourceRange: (
    cue: SubtitleCue,
    scenes: NewsReportScene[]
  ) => { start: number; end: number } | null
  isBodyCue: (cue: SubtitleCue, scenes: NewsReportScene[]) => boolean
}) {
  const deletedOutputSeconds = scaleQuoteTimelineSeconds(
    Math.max(0, input.deletedSourceEnd - input.deletedSourceStart)
  )
  const deletedCaptionEnd = input.deletedCaptionEnd ?? Number.POSITIVE_INFINITY
  const quoteScenes = input.nextScenes.filter(
    (scene) =>
      reportSceneAudioMode(scene) === "original" && isBuildupQuote(scene)
  )

  return input.cues.flatMap((cue) => {
    if (input.deletedCaptionId && cue.id === input.deletedCaptionId) {
      return []
    }
    if (!input.isBodyCue(cue, input.previousScenes)) {
      return [cue]
    }

    const cueSourceRange = input.resolveSourceRange(cue, input.previousScenes)
    if (
      cueSourceRange &&
      cueSourceRange.end > input.deletedSourceStart + 0.001 &&
      cueSourceRange.start < input.deletedSourceEnd - 0.001
    ) {
      return []
    }

    let sceneId = cue.sceneId
    if (cueSourceRange) {
      const midpoint = (cueSourceRange.start + cueSourceRange.end) / 2
      const nextScene =
        findQuoteSceneContaining(quoteScenes, midpoint) ??
        findNearestQuoteScene(quoteScenes, midpoint) ??
        quoteScenes[0]
      if (nextScene) sceneId = nextScene.id
    } else if (
      cue.sceneId &&
      !input.nextScenes.some((scene) => scene.id === cue.sceneId)
    ) {
      sceneId = quoteScenes[0]?.id || cue.sceneId
    }

    const shift =
      (cueSourceRange &&
        cueSourceRange.start >= input.deletedSourceEnd - 0.001) ||
      (!cueSourceRange && cue.start >= deletedCaptionEnd - 0.001)
        ? deletedOutputSeconds
        : 0

    return [
      {
        ...cue,
        sceneId,
        start: Math.max(0, cue.start - shift),
        end: Math.max(0.04, cue.end - shift),
      },
    ]
  })
}

/**
 * 삭제 구간 복원 후 기존 본문 자막을 새 quote 장면에 다시 연결한다.
 * 복원 지점 뒤의 자막만 복원 길이만큼 뒤로 이동하며 수정 문구는 유지한다.
 */
export function remapSubtitlesAfterBodyRestore(input: {
  cues: SubtitleCue[]
  previousScenes: NewsReportScene[]
  nextScenes: NewsReportScene[]
  restoredSourceStart: number
  restoredSourceEnd: number
  resolveSourceRange: (
    cue: SubtitleCue,
    scenes: NewsReportScene[]
  ) => { start: number; end: number } | null
  isBodyCue: (cue: SubtitleCue, scenes: NewsReportScene[]) => boolean
}) {
  const restoredOutputSeconds = scaleQuoteTimelineSeconds(
    Math.max(0, input.restoredSourceEnd - input.restoredSourceStart)
  )
  const quoteScenes = input.nextScenes.filter(
    (scene) =>
      reportSceneAudioMode(scene) === "original" && isBuildupQuote(scene)
  )
  const lastPreviousQuoteIndex = input.previousScenes.reduce(
    (lastIndex, scene, index) =>
      isBuildupQuote(scene) ? Math.max(lastIndex, index) : lastIndex,
    -1
  )
  const previousBodyEnd = input.cues.reduce(
    (end, cue) =>
      input.isBodyCue(cue, input.previousScenes) ? Math.max(end, cue.end) : end,
    Number.NEGATIVE_INFINITY
  )

  return input.cues.map((cue) => {
    const bodyCue = input.isBodyCue(cue, input.previousScenes)
    const cueSourceRange = bodyCue
      ? input.resolveSourceRange(cue, input.previousScenes)
      : null
    let sceneId = cue.sceneId
    if (bodyCue && cueSourceRange) {
      const midpoint = (cueSourceRange.start + cueSourceRange.end) / 2
      const nextScene =
        findQuoteSceneContaining(quoteScenes, midpoint) ??
        findNearestQuoteScene(quoteScenes, midpoint) ??
        quoteScenes[0]
      if (nextScene) sceneId = nextScene.id
    } else if (
      bodyCue &&
      cue.sceneId &&
      !input.nextScenes.some((scene) => scene.id === cue.sceneId)
    ) {
      sceneId = quoteScenes[0]?.id || cue.sceneId
    }

    const previousSceneIndex = cue.sceneId
      ? input.previousScenes.findIndex((scene) => scene.id === cue.sceneId)
      : -1
    const followsBody =
      !bodyCue &&
      ((previousSceneIndex > lastPreviousQuoteIndex &&
        lastPreviousQuoteIndex >= 0) ||
        (previousSceneIndex < 0 &&
          Number.isFinite(previousBodyEnd) &&
          cue.start >= previousBodyEnd - 0.001))
    const shift =
      (bodyCue &&
        cueSourceRange &&
        cueSourceRange.start >= input.restoredSourceEnd - 0.001) ||
      followsBody
        ? restoredOutputSeconds
        : 0

    return {
      ...cue,
      sceneId,
      start: round(cue.start + shift),
      end: round(cue.end + shift),
    }
  })
}

/**
 * 삭제 구간을 복원할 때는 현재 자막을 전체 재생성하지 않는다.
 * 기존 cue는 장면 ID와 시간만 새 타임라인에 맞추고, 새로 생성한 cue 중
 * 복원한 원본 구간과 겹치는 본문 자막만 삽입한다.
 */
export function restoreSubtitlesAfterBodyRestore(input: {
  cues: SubtitleCue[]
  generatedCues: SubtitleCue[]
  previousScenes: NewsReportScene[]
  nextScenes: NewsReportScene[]
  restoredSourceStart: number
  restoredSourceEnd: number
  resolveSourceRange: (
    cue: SubtitleCue,
    scenes: NewsReportScene[]
  ) => { start: number; end: number } | null
  isBodyCue: (cue: SubtitleCue, scenes: NewsReportScene[]) => boolean
}) {
  const remapped = remapSubtitlesAfterBodyRestore({
    cues: input.cues,
    previousScenes: input.previousScenes,
    nextScenes: input.nextScenes,
    restoredSourceStart: input.restoredSourceStart,
    restoredSourceEnd: input.restoredSourceEnd,
    resolveSourceRange: input.resolveSourceRange,
    isBodyCue: input.isBodyCue,
  })
  const restoredStart = Math.min(
    input.restoredSourceStart,
    input.restoredSourceEnd
  )
  const restoredEnd = Math.max(
    input.restoredSourceStart,
    input.restoredSourceEnd
  )
  const usedIds = new Set(remapped.map((cue) => cue.id))
  const restoredCues = input.generatedCues.flatMap((cue, index) => {
    if (!input.isBodyCue(cue, input.nextScenes)) return []
    const sourceRange = input.resolveSourceRange(cue, input.nextScenes)
    if (
      !sourceRange ||
      sourceRange.end <= restoredStart + 0.001 ||
      sourceRange.start >= restoredEnd - 0.001
    ) {
      return []
    }

    let id = cue.id
    if (usedIds.has(id)) {
      const suffix = `restored-${Math.round(restoredStart * 1000)}-${index + 1}`
      id = `${cue.id}-${suffix}`
      let duplicate = 2
      while (usedIds.has(id)) {
        id = `${cue.id}-${suffix}-${duplicate}`
        duplicate += 1
      }
    }
    usedIds.add(id)
    return [{ ...cue, id }]
  })

  return [...remapped, ...restoredCues].sort(
    (left, right) => left.start - right.start || left.end - right.end
  )
}

function findQuoteSceneContaining(scenes: NewsReportScene[], midpoint: number) {
  return scenes.find(
    (scene) =>
      midpoint >= scene.sourceStart - 0.001 &&
      midpoint <= scene.sourceEnd + 0.001
  )
}

function findNearestQuoteScene(scenes: NewsReportScene[], midpoint: number) {
  if (!scenes.length) return undefined
  return [...scenes].sort((left, right) => {
    const leftDistance = midpointDistance(left, midpoint)
    const rightDistance = midpointDistance(right, midpoint)
    return leftDistance - rightDistance
  })[0]
}

function midpointDistance(scene: NewsReportScene, midpoint: number) {
  if (midpoint < scene.sourceStart) return scene.sourceStart - midpoint
  if (midpoint > scene.sourceEnd) return midpoint - scene.sourceEnd
  return 0
}

function isBuildupQuote(scene: Pick<NewsReportScene, "id">) {
  return (
    scene.id === "buildup2-quote" || /^buildup2-quote-cut-\d+$/i.test(scene.id)
  )
}

function bestTemplateForRange(
  templates: NewsReportScene[],
  range: Pick<KeepRange, "sourceStart" | "sourceEnd">
) {
  return templates
    .map((scene) => ({
      scene,
      overlap: Math.max(
        0,
        Math.min(scene.sourceEnd, range.sourceEnd) -
          Math.max(scene.sourceStart, range.sourceStart)
      ),
    }))
    .sort((left, right) => right.overlap - left.overlap)[0]?.scene
}

function reindexKeepRanges(ranges: KeepRange[]) {
  let outputCursor = 0
  return ranges.map((range) => {
    const duration = range.sourceEnd - range.sourceStart
    const next = {
      sourceStart: round(range.sourceStart),
      sourceEnd: round(range.sourceEnd),
      outputStart: round(outputCursor),
      outputEnd: round(outputCursor + duration),
    }
    outputCursor += duration
    return next
  })
}

function round(value: number) {
  return Math.round(value * 1000) / 1000
}
