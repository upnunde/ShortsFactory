import { collapseBuildup2HighlightCuts } from "./buildup.ts"
import { angleHasLockedRange } from "./angles.ts"
import {
  applyBuildupBodyCuts,
  pruneOrphanBuildupBodyCuts,
} from "./body-cuts.ts"
import { normalizeSourcePlaybackRate } from "./playback.ts"
import {
  activeReportScenes,
  newsOptionalPartEnabled,
  partitionSubtitlesByPart,
  removeTrailingCtaFromLead,
  reportScenePart,
  splitScenesByClipPart,
} from "./clip-parts.ts"
import {
  snapSourceRangeToCompleteUtterance,
  tightenLockedSourceRangeToSpeech,
} from "./speech-bounds.ts"
import {
  NEWS_INTRO_GAP_SECONDS,
  NEWS_OUTRO_GAP_SECONDS,
  appendEndCtaScenes,
  canonicalReportScript,
  dedupeReportNarrationScenes,
  estimateReportScenesDuration,
  isEndCtaScene,
  mergeEditedSubtitleText,
  normalizeQuoteScenes,
  reportSceneAudioMode,
  reportSceneVisualMode,
  reportCaptionPhrases,
  reportSubtitles,
  splitEndCtaFromScript,
} from "./report.ts"
import {
  automaticSubtitleCueCharacterLimit,
  ensureUniqueSubtitleCueIds,
  layoutTimedSubtitleCues,
  normalizeSubtitleCues,
  subtitleLineCharacterLimit,
} from "./text-layout.ts"
import { normalizeTranscriptCalendarDates } from "./transcript.ts"
import type {
  KeepRange,
  NewsClipProject,
  NewsClipSettings,
  NewsReportScene,
  RemovedRange,
} from "./types.ts"

type PrepareSettings = Pick<
  NewsClipSettings,
  "titleVoiceRate" | "bodySubtitleText" | "titleCardSeconds"
>

/**
 * FFmpeg 렌더 직전·3번 미리보기 직전 공통 계약.
 * 장면은 정규화하고, 자막은 기본으로 수동 수정을 유지한다.
 * 대본/장면 구조가 바뀐 때만 rebuildSubtitles로 다시 만든다.
 */
export function prepareRenderProject(
  project: NewsClipProject,
  settings: PrepareSettings,
  options: { rebuildSubtitles?: boolean; lockTimeline?: boolean } = {}
): { project: NewsClipProject; reason: string } {
  const primarySourceId = project.source?.id ?? ""
  const transcript = normalizeTranscriptCalendarDates(project.transcript)
  const selectedAngle = project.angleOptions.find(
    (angle) => angle.id === project.selectedAngleId
  )
  const selectedCandidate = project.candidates.find(
    (candidate) => candidate.id === project.selectedCandidateId
  )
  const hasManualCutHistory = project.removedRanges.some(
    (range) => range.reason === "manual"
  )
  const rawLockedBuildupRange =
    project.productionMode === "buildup2" &&
    selectedAngle &&
    angleHasLockedRange(selectedAngle)
      ? {
          start: Math.min(selectedAngle.sourceStart, selectedAngle.sourceEnd),
          end: Math.max(selectedAngle.sourceStart, selectedAngle.sourceEnd),
        }
      : null
  const lockedBuildupRange = rawLockedBuildupRange
    ? tightenLockedSourceRangeToSpeech(
        rawLockedBuildupRange.start,
        rawLockedBuildupRange.end,
        transcript
      )
    : null
  const rawCandidateBuildupRange =
    project.productionMode === "buildup2" &&
    hasManualCutHistory &&
    selectedCandidate &&
    Number.isFinite(selectedCandidate.sourceStart) &&
    Number.isFinite(selectedCandidate.sourceEnd) &&
    selectedCandidate.sourceEnd - selectedCandidate.sourceStart >= 0.2
      ? {
          start: selectedCandidate.sourceStart,
          end: selectedCandidate.sourceEnd,
        }
      : null
  const candidateBuildupRange = rawCandidateBuildupRange
    ? tightenLockedSourceRangeToSpeech(
        rawCandidateBuildupRange.start,
        rawCandidateBuildupRange.end,
        transcript
      )
    : null
  const canonicalBuildupRange = lockedBuildupRange ?? candidateBuildupRange
  // 영상 요약형처럼 이미 떨어진 구간이 장면으로 나뉘어 있으면 첫·끝으로
  // 한 덩어리로 합치지 않는다. 사이 영상은 장면에 없으므로 재생되지 않는다.
  const preserveDiscreteQuoteCuts =
    quoteCutScenes(project.reportScenes).length > 1
  let keepRanges = project.keepRanges
  let reportScenes =
    project.productionMode === "report"
      ? project.reportScenes.map((scene) => ({
          ...scene,
          part: reportScenePart(scene, "report"),
          audioMode: "tts" as const,
          visualMode:
            reportSceneVisualMode(scene) === "quote"
              ? scene.sourceId && scene.sourceId !== primarySourceId
                ? ("supporting" as const)
                : ("source" as const)
              : reportSceneVisualMode(scene),
          visual: "source" as const,
        }))
      : options.lockTimeline || preserveDiscreteQuoteCuts
        ? project.reportScenes.map((scene) => ({ ...scene }))
        : normalizeQuoteScenes(
            collapseBuildup2HighlightCuts(project.reportScenes),
            primarySourceId ? { [primarySourceId]: transcript } : {},
            primarySourceId,
            settings.titleVoiceRate
          )
  const uploadedImageSourceIds = new Set(
    [project.source, ...project.supportingSources]
      .filter(
        (source) =>
          source?.mediaType === "image" && source.channel === "사용자 첨부"
      )
      .map((source) => source!.id)
  )
  if (uploadedImageSourceIds.size) {
    reportScenes = reportScenes.map((scene) => {
      const crop = scene.crop
      const hasNeutralLayout =
        !crop ||
        (Math.abs(crop.x - 50) < 0.01 &&
          Math.abs(crop.y - 50) < 0.01 &&
          Math.abs(crop.zoom - 1) < 0.01)
      return uploadedImageSourceIds.has(scene.sourceId || "") &&
        hasNeutralLayout &&
        scene.fit !== "contain"
        ? { ...scene, fit: "contain" as const }
        : scene
    })
  }
  if (
    !options.lockTimeline &&
    project.productionMode === "buildup2" &&
    transcript.length
  ) {
    reportScenes = reportScenes.map((scene) => {
      if (scene.id !== "buildup2-quote" || scene.visual !== "quote") {
        return scene
      }
      const requestedStart = canonicalBuildupRange?.start ?? scene.sourceStart
      const requestedEnd = canonicalBuildupRange?.end ?? scene.sourceEnd
      const completed = snapSourceRangeToCompleteUtterance(
        requestedStart,
        requestedEnd,
        transcript,
        // 주제 선택에서 이미 확정한 시작점이다. 검수용 자막 segment의
        // 표시 tail을 실제 발화로 오인해 이전 문장으로 되감지 않는다.
        {
          minimumStart: canonicalBuildupRange?.start ?? scene.sourceStart,
          maximumEnd: canonicalBuildupRange?.end,
        }
      )
      return {
        ...scene,
        sourceStart: completed.start,
        sourceEnd: completed.end,
      }
    })
  }
  if (
    project.productionMode === "buildup2" &&
    preserveDiscreteQuoteCuts &&
    !options.lockTimeline
  ) {
    const cuts = quoteCutScenes(reportScenes)
    const first = cuts[0]
    const last = cuts.at(-1)
    if (first && last) {
      const cutPlan = applyBuildupBodyCuts(
        reportScenes,
        { start: first.sourceStart, end: last.sourceEnd },
        [
          ...gapsBetweenQuoteCuts(cuts),
          ...manualCutsInsideQuote(project.removedRanges, cuts),
        ],
        {
          primarySourceId,
          templates: project.reportScenes,
        }
      )
      if (!cutPlan.reason) {
        reportScenes = cutPlan.scenes
        keepRanges = cutPlan.keepRanges
      } else {
        keepRanges = keepRangesFromQuoteCuts(cuts)
      }
    }
  } else if (project.productionMode === "buildup2" && hasManualCutHistory) {
    const quote = reportScenes.find(
      (scene) =>
        scene.id === "buildup2-quote" ||
        /^buildup2-quote-cut-\d+$/i.test(scene.id)
    )
    const bounds =
      canonicalBuildupRange ??
      (quote ? { start: quote.sourceStart, end: quote.sourceEnd } : null)
    if (bounds) {
      const cutPlan = applyBuildupBodyCuts(
        reportScenes,
        bounds,
        project.removedRanges,
        {
          primarySourceId,
          templates: project.reportScenes,
        }
      )
      if (cutPlan.reason) {
        return { project, reason: "report-scenes-required" }
      }
      reportScenes = cutPlan.scenes
      keepRanges = cutPlan.keepRanges
    }
  }

  // 원본 음성 본문의 영상·음성 경계는 실제로 채택할 수 있는 단어 범위와
  // 같아야 한다. 기존 잠긴 프로젝트도 이 단계에서 양끝의 무자막 영상을 복구한다.
  if (project.productionMode === "buildup2" && transcript.length) {
    reportScenes = reportScenes.map((scene) => {
      if (
        reportSceneAudioMode(scene) !== "original" ||
        scene.id !== "buildup2-quote"
      ) {
        return scene
      }
      const tightened = tightenLockedSourceRangeToSpeech(
        scene.sourceStart,
        scene.sourceEnd,
        transcript
      )
      return Math.abs(tightened.start - scene.sourceStart) < 0.01 &&
        Math.abs(tightened.end - scene.sourceEnd) < 0.01
        ? scene
        : {
            ...scene,
            sourceStart: tightened.start,
            sourceEnd: tightened.end,
          }
    })
  }
  const quoteSceneIds = new Set(
    [
      ...quoteCutScenes(project.reportScenes),
      ...quoteCutScenes(reportScenes),
    ].map((scene) => scene.id)
  )
  const retainedBodySubtitleRanges =
    project.productionMode === "buildup2"
      ? project.subtitles.flatMap((cue) => {
          if (!cue.sceneId || !quoteSceneIds.has(cue.sceneId)) return []
          if (
            !Number.isFinite(cue.sourceStart) ||
            !Number.isFinite(cue.sourceEnd)
          ) {
            return []
          }
          return [{ start: cue.sourceStart!, end: cue.sourceEnd! }]
        })
      : []
  const prunedBody = pruneOrphanBuildupBodyCuts(
    reportScenes,
    keepRanges,
    retainedBodySubtitleRanges
  )
  reportScenes = prunedBody.scenes
  keepRanges = prunedBody.keepRanges

  const quoteEdgesChanged = reportScenes.some((scene) => {
    if (reportSceneAudioMode(scene) !== "original") return false
    const saved = project.reportScenes.find((item) => item.id === scene.id)
    return (
      saved !== undefined &&
      (Math.abs(saved.sourceStart - scene.sourceStart) >= 0.01 ||
        Math.abs(saved.sourceEnd - scene.sourceEnd) >= 0.01)
    )
  })
  const bodyTimelineChanged = quoteEdgesChanged || prunedBody.changed

  const { cta } = splitEndCtaFromScript(project.reportScript)
  const existingCta = reportScenes.find((scene) => isEndCtaScene(scene))
  const ctaText = (existingCta?.narration || cta || "").trim()
  if (project.productionMode === "buildup2" && ctaText) {
    reportScenes = reportScenes.map((scene) =>
      scene.id === "buildup2-lead"
        ? {
            ...scene,
            narration: removeTrailingCtaFromLead(scene.narration, ctaText),
          }
        : scene
    )
  }
  if (ctaText) {
    // 기존 end-cta의 구간·크롭을 유지하도록 장면 목록을 그대로 넘긴다.
    reportScenes = appendEndCtaScenes(reportScenes, ctaText, primarySourceId)
  }

  // 저장본이나 AI 재작성 결과에 같은 TTS 문장이 중복된 경우 렌더 전에
  // 장면 자체를 정리해야 화면 대본뿐 아니라 실제 음성 반복도 사라진다.
  reportScenes = dedupeReportNarrationScenes(reportScenes)

  reportScenes = lockSceneSources(reportScenes, primarySourceId)

  const enabledScenes = activeReportScenes({ ...project, reportScenes })
  const reason = renderContractReason(project, enabledScenes)
  if (reason) {
    return { project, reason }
  }

  const normalizedReportScript =
    project.productionMode === "buildup2"
      ? [
          enabledScenes.find((scene) => scene.id === "buildup2-lead")
            ?.narration,
          enabledScenes.some((scene) => isEndCtaScene(scene)) ? ctaText : "",
        ]
          .map((value) => value?.trim() ?? "")
          .filter(Boolean)
          .join("\n")
      : canonicalReportScript(project.reportScript, enabledScenes)
  const { body: normalizedBody } = splitEndCtaFromScript(normalizedReportScript)
  const subtitleBody =
    project.productionMode === "buildup2"
      ? enabledScenes
          .filter((scene) => !isEndCtaScene(scene))
          .map((scene) => scene.narration.trim())
          .filter(Boolean)
          .join("\n")
      : normalizedBody || normalizedReportScript
  const sourcePlaybackRate =
    project.productionMode === "buildup2"
      ? normalizeSourcePlaybackRate(project.sourcePlaybackRate)
      : undefined
  const normalizedGeneratedSubtitles = normalizeSubtitleCues(
    reportSubtitles(
      enabledScenes,
      undefined,
      // 보도형은 장면 narration 자체가 확정 대본이다. 전체 대본의 줄을
      // 다시 장면에 나누면 여러 서두 문장이 첫 장면에 몰리거나 본문 문장이
      // 서두 장면으로 넘어간다.
      project.productionMode === "report"
        ? undefined
        : reportCaptionPhrases(subtitleBody),
      transcript,
      {
        maxCaptionCharacters: automaticSubtitleCueCharacterLimit(
          settings.bodySubtitleText
        ),
        preferredCaptionCharacters: subtitleLineCharacterLimit(
          settings.bodySubtitleText
        ),
        ...(sourcePlaybackRate != null ? { sourcePlaybackRate } : {}),
      }
    ),
    settings.bodySubtitleText
  )
  const generatedSceneParts = splitScenesByClipPart(
    enabledScenes,
    project.productionMode
  )
  const generatedSubtitleParts = partitionSubtitlesByPart(
    normalizedGeneratedSubtitles,
    generatedSceneParts.lead,
    generatedSceneParts.body,
    generatedSceneParts.hook
  )
  // 서두와 보도형 본문은 짧고 빠르게 읽히도록 한 줄을 우선한다.
  // 한 줄 폭을 넘는 문장은 같은 시간 범위 안에서 여러 자막 칸으로 나눈다.
  const generatedSubtitles = [
    ...generatedSubtitleParts.hook,
    ...layoutTimedSubtitleCues(
      generatedSubtitleParts.lead,
      settings.bodySubtitleText,
      { maxLines: 1 }
    ),
    ...(project.productionMode === "report"
      ? layoutTimedSubtitleCues(
          generatedSubtitleParts.body,
          settings.bodySubtitleText,
          { maxLines: 1 }
        )
      : generatedSubtitleParts.body),
    ...generatedSubtitleParts.outro,
  ].sort((left, right) => left.start - right.start || left.end - right.end)
  // 보도형은 검수 대본의 모든 장면에 자막이 하나 이상 있어야 한다.
  // 기존 자막이 하나라도 있다는 이유로 전체를 그대로 재사용하면,
  // 나중에 추가된 마지막 장면의 음성은 나오지만 자막은 통째로 빠진다.
  const subtitleTextKey = (value: string) =>
    value
      .normalize("NFKC")
      .toLocaleLowerCase("ko-KR")
      .replace(/[^0-9a-z가-힣]/g, "")
  const staleReportSubtitleSceneIds = new Set(
    project.productionMode === "report" && project.subtitles.length > 0
      ? enabledScenes
          .filter(
            (scene) => {
              if (!scene.narration.trim()) return false
              const savedCues = project.subtitles
                .filter((cue) => cue.sceneId === scene.id)
              // 직접 수정·합친 문구는 표시 정본이다. 대본과 다르다는 이유로
              // 자동 자막을 재생성하면 저장한 편집과 합치기 경계가 사라진다.
              if (savedCues.some((cue) => cue.edited)) return false
              const savedText = savedCues
                .map((cue) => cue.text)
                .join(" ")
              return (
                subtitleTextKey(savedText) !== subtitleTextKey(scene.narration)
              )
            }
          )
          .map((scene) => scene.id)
      : []
  )
  const existingSubtitles = staleReportSubtitleSceneIds.size
    ? [
        ...project.subtitles.filter(
          (cue) =>
            !cue.sceneId || !staleReportSubtitleSceneIds.has(cue.sceneId)
        ),
        ...mergeEditedSubtitleText(
          generatedSubtitles.filter(
            (cue) =>
              cue.sceneId && staleReportSubtitleSceneIds.has(cue.sceneId)
          ),
          project.subtitles.filter(
            (cue) =>
              cue.sceneId && staleReportSubtitleSceneIds.has(cue.sceneId)
          )
        ),
      ].sort((left, right) => left.start - right.start || left.end - right.end)
    : project.subtitles
  const subtitles =
    options.lockTimeline && existingSubtitles.length > 0 && !bodyTimelineChanged
      ? existingSubtitles.map((cue) => ({
          ...cue,
          emphasis: [...cue.emphasis],
          ...(cue.originalEmphasis
            ? { originalEmphasis: [...cue.originalEmphasis] }
            : {}),
        }))
      : bodyTimelineChanged
        ? mergeEditedSubtitleText(generatedSubtitles, project.subtitles)
        : options.rebuildSubtitles || project.subtitles.length === 0
          ? generatedSubtitles
          : normalizeSubtitleCues(existingSubtitles, settings.bodySubtitleText)
  const outputBodyDuration = estimateReportScenesDuration(
    enabledScenes,
    settings.titleVoiceRate,
    sourcePlaybackRate
  )

  return {
    reason: "",
    project: {
      ...project,
      transcript,
      reportScript: normalizedReportScript,
      reportScenes,
      keepRanges,
      subtitles: ensureUniqueSubtitleCueIds(subtitles),
      subtitleTimingsLocked: bodyTimelineChanged
        ? false
        : project.subtitleTimingsLocked,
      outputDurationSeconds:
        (newsOptionalPartEnabled(project, "intro")
          ? settings.titleCardSeconds + NEWS_INTRO_GAP_SECONDS
          : 0) +
        outputBodyDuration +
        (newsOptionalPartEnabled(project, "outro")
          ? NEWS_OUTRO_GAP_SECONDS
          : 0),
      renderSignature: "",
    },
  }
}

/** 장면 구간/크롭만 바뀌었을 때 장면·길이를 갱신하고 수동 자막은 유지한다. */
export function rebuildSubtitlesAfterSceneEdit(
  project: NewsClipProject,
  reportScenes: NewsReportScene[],
  settings: PrepareSettings
) {
  return prepareRenderProject({ ...project, reportScenes }, settings)
}

function quoteCutScenes(scenes: NewsReportScene[]) {
  return scenes
    .filter(
      (scene) =>
        /^buildup2-quote-cut-\d+$/i.test(scene.id) &&
        Number.isFinite(scene.sourceStart) &&
        Number.isFinite(scene.sourceEnd) &&
        scene.sourceEnd > scene.sourceStart
    )
    .toSorted(
      (left, right) =>
        left.sourceStart - right.sourceStart || left.sourceEnd - right.sourceEnd
    )
}

function gapsBetweenQuoteCuts(cuts: NewsReportScene[]): RemovedRange[] {
  const gaps: RemovedRange[] = []
  for (let index = 0; index < cuts.length - 1; index += 1) {
    const left = cuts[index]
    const right = cuts[index + 1]
    if (!left || !right || right.sourceStart <= left.sourceEnd + 0.08) continue
    gaps.push({
      id: `summary-gap-${index + 1}`,
      start: left.sourceEnd,
      end: right.sourceStart,
      reason: "manual",
      restored: false,
    })
  }
  return gaps
}

function manualCutsInsideQuote(
  removedRanges: RemovedRange[],
  cuts: NewsReportScene[]
) {
  return removedRanges.filter((range) => {
    if (range.reason !== "manual" || range.restored) return false
    const length = range.end - range.start
    if (!Number.isFinite(length) || length <= 0) return false
    return cuts.some((cut) => {
      const cutLength = cut.sourceEnd - cut.sourceStart
      return (
        range.start >= cut.sourceStart - 0.02 &&
        range.end <= cut.sourceEnd + 0.02 &&
        length < cutLength - 0.05
      )
    })
  })
}

function keepRangesFromQuoteCuts(cuts: NewsReportScene[]): KeepRange[] {
  let cursor = 0
  return cuts.map((cut) => {
    const duration = cut.sourceEnd - cut.sourceStart
    const keep = {
      sourceStart: cut.sourceStart,
      sourceEnd: cut.sourceEnd,
      outputStart: cursor,
      outputEnd: cursor + duration,
    }
    cursor += duration
    return keep
  })
}

function lockSceneSources(scenes: NewsReportScene[], primarySourceId: string) {
  if (!primarySourceId) return scenes
  return scenes.map((scene) => ({
    ...scene,
    sourceId: scene.sourceId || primarySourceId,
  }))
}

/** 클라이언트·서버 공통으로 쓰는 FFmpeg 입력 최소 계약. */
export function renderContractReason(
  project: NewsClipProject,
  reportScenes: NewsReportScene[] = project.reportScenes
) {
  reportScenes = activeReportScenes({ ...project, reportScenes })
  if (!project.source?.approved) return "source-not-approved"
  if (!project.title.trim()) return "title-required"
  const reportScript =
    project.productionMode === "report"
      ? canonicalReportScript(project.reportScript, reportScenes)
      : project.reportScript.trim()
  if (project.productionMode === "report" && !reportScript) {
    return "report-script-required"
  }
  if (!reportScenes.length) return "report-scenes-required"

  const broken = reportScenes.find((scene) => {
    if (project.productionMode === "report") {
      return !scene.narration.trim()
    }
    if (reportSceneAudioMode(scene) === "original") {
      return (
        !Number.isFinite(scene.sourceStart) ||
        !Number.isFinite(scene.sourceEnd) ||
        scene.sourceEnd <= scene.sourceStart
      )
    }
    return !scene.narration.trim()
  })
  if (broken) {
    return reportSceneAudioMode(broken) === "original"
      ? "report-scene-quote-range-invalid"
      : "report-scene-narration-required"
  }

  if (project.productionMode === "buildup2") {
    const hasHighlight = reportScenes.some(
      (scene) =>
        scene.id === "buildup2-quote" ||
        /^buildup2-quote-cut-\d+/i.test(scene.id)
    )
    if (!hasHighlight) return "report-scenes-required"
    if (!project.transcript.length) return "report-script-required"
  }

  return ""
}
