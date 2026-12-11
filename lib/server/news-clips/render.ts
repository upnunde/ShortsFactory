import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import {
  access,
  copyFile,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises"
import path from "node:path"

import { ffmpegBin } from "@/lib/server/ffmpeg-bin"
import {
  introStillTime,
  selectIntroStillRange,
  type IntroStillRange,
} from "@/lib/news-clips/intro"
import { densifySourceKeeps } from "@/lib/news-clips/buildup"
import { prepareRenderProject } from "@/lib/news-clips/prepare-render-project"
import { localizeLockedSubtitleCues } from "@/lib/news-clips/preview-subtitles"
import { shouldRefreshQuoteTranscripts } from "@/lib/news-clips/restore-locked-project"
import { extendSceneSourceRangeFromStart } from "@/lib/news-clips/scene-edit"
import {
  finalPlaybackDuration,
  normalizeFinalPlaybackRate,
  retimeSubtitlesForFinalPlayback,
} from "@/lib/news-clips/final-playback"
import {
  NEWS_SOURCE_PLAYBACK_RATE,
  normalizeSourcePlaybackRate,
  scaleQuoteTimelineSeconds,
  sourceFootageSecondsForOutput,
  sourceVideoSetpts,
} from "@/lib/news-clips/playback"
import {
  NEWS_MEDIA_CANVAS_COLOR,
  NEWS_MEDIA_CANVAS_FFMPEG_COLOR,
  buildMediaMotionFilter,
  newsMediaOverlayPositionExpression,
  normalizeNewsMediaMotion,
  normalizeNewsMediaPlacement,
} from "@/lib/news-clips/video-fit"
import { tightenQuoteSegment } from "@/lib/server/news-clips/quote-tighten"
import { detectAudioSilence } from "@/lib/server/news-clips/vad"
import { NEWS_SILENCE_CUT_MIN_SECONDS } from "@/lib/news-clips/vad"
import {
  NEWS_INTRO_GAP_SECONDS,
  NEWS_OUTRO_GAP_SECONDS,
  quoteTranscriptAlignment,
  applySubtitleTimingForRender,
  continuousSpeechWordBoundaries,
  restoreSpeechSentenceBoundaries,
  mergeEditedSubtitleText,
  retimeLockedSubtitleCuesToSpeech,
  subtitleCuesFromSpeechAlignment,
  groupReportVisualContinuationSegments,
  reportSceneAudioMode,
  reportSceneVisualMode,
  resolveReportVisualContinuations,
  reportCaptionPhrases,
  splitEndCtaFromScript,
} from "@/lib/news-clips/report"
import {
  activeReportScenes,
  newsClipPlaybackOrder,
  newsOptionalPartEnabled,
  partitionSubtitlesByPart,
  splitScenesByClipPart,
} from "@/lib/news-clips/clip-parts"
import { snapSubtitleCueTimes } from "@/lib/news-clips/frame-snap"
import { projectSourceCreditText } from "@/lib/news-clips/source-credit"
import { NEWS_RENDER_SCHEMA_VERSION } from "@/lib/news-clips/render-key"
import { concatNewsClips } from "@/lib/server/news-clips/concat-clips"
import {
  NEWS_PART_LOUDNORM,
  newsAudioEncodeArgs,
  newsRenderDimensions,
  newsVideoEncodeArgs,
} from "@/lib/server/news-clips/render-codec"
import { validateNewsClipOutput } from "@/lib/server/news-clips/output-validation"
import {
  normalizeKoreanRecognitionText,
  parseTranscript,
  replaceTranscriptRange,
  transcriptRangeIsReviewed,
  transcriptRangeLooksHallucinated,
  updateTranscriptSegmentText,
} from "@/lib/news-clips/transcript"
import { koreanSpeechUnits } from "@/lib/news-clips/korean-speech"
import {
  automaticSubtitleCueCharacterLimit,
  layoutTimedSubtitleCues,
  resolveTextBox,
  splitIntroTitleLines,
  subtitleLineCharacterLimit,
  titleLineFits,
  titleLineRenderMetrics,
} from "@/lib/news-clips/text-layout"
import type { TypecastSpeechTiming } from "@/lib/news-clips/typecast-response"
import {
  downloadApprovedSource,
  readAnalysisCache,
  readSource,
  readStoredTranscript,
} from "@/lib/server/news-clips/source-store"
import { newsChannelId } from "@/lib/server/news-clips/channels"
import {
  newsTtsCacheIdentity,
  resolveNewsTtsProvider,
  synthesizeNewsSpeech,
  type ResolvedNewsTtsProvider,
} from "@/lib/server/news-clips/tts-provider"
import {
  transcribeRangeWithLocalWhisper,
  transcribeWithLocalWhisper,
} from "@/lib/server/news-clips/whisper"
import type {
  NewsClipProject,
  NewsClipSettings,
  NewsMediaMotion,
  NewsPreviewPart,
  NewsReportScene,
  NewsSource,
  SubtitleCue,
  TranscriptSegment,
} from "@/lib/news-clips/types"

const NEWS_RENDER_VERSION = NEWS_RENDER_SCHEMA_VERSION
const NEWS_TTS_PACING_VERSION = "ko-continuous-v4-age-decade-sino"
const NEWS_TITLE_BACKGROUND = "/news-clips/news-preview-placeholder.png"

export async function renderNewsTextOverlay({
  mode,
  title,
  subtitle,
  sourceCredit = "",
  settings,
}: {
  mode: "title" | "body"
  title: string
  subtitle: string
  sourceCredit?: string
  settings: NewsClipSettings
}) {
  const folder = path.join(process.cwd(), "outputs", "news-text-preview")
  const key = digest({
    renderVersion: NEWS_RENDER_VERSION,
    mode,
    title,
    subtitle,
    sourceCredit,
    fontFamily: settings.fontFamily,
    titleCardText: settings.titleCardText,
    titleCardSecondFontSize: settings.titleCardSecondFontSize,
    titleCardLineHeightPercent: settings.titleCardLineHeightPercent,
    titleCardColor: settings.titleCardColor,
    titleCardSecondColor: settings.titleCardSecondColor,
    bodyTitleText: settings.bodyTitleText,
    bodyTitleColor: settings.bodyTitleColor,
    bodySubtitleText: settings.bodySubtitleText,
    subtitleColor: settings.subtitleColor,
    bodySourceText: settings.bodySourceText,
    sourceColor: settings.sourceColor,
    emphasisColor: settings.emphasisColor,
    safeMarginPercent: settings.safeMarginPercent,
  })
  const output = path.join(folder, `${key}.png`)
  if (await exists(output)) return readFile(output)

  await mkdir(folder, { recursive: true })
  const titleAss = path.join(folder, `${key}-title.ass`)
  const sourceAss = path.join(folder, `${key}-source.ass`)
  const filters: string[] = ["format=rgba", "colorchannelmixer=aa=0"]
  if (mode === "title") {
    await Promise.all([
      writeFile(titleAss, titleAssText(title, 1, settings)),
      writeFile(sourceAss, bodySourceAssText(sourceCredit, 1, settings)),
    ])
    filters.push(assAlphaFilter(titleAss), assAlphaFilter(sourceAss))
  } else {
    const subtitleAss = path.join(folder, `${key}-subtitle.ass`)
    await Promise.all([
      writeFile(titleAss, bodyTitleAssText(title, 1, settings)),
      writeFile(
        subtitleAss,
        subtitlesToAss(
          [
            {
              id: "preview",
              start: 0,
              end: 1,
              text: subtitle,
              emphasis: [],
              emphasisColor: "yellow",
            },
          ],
          settings
        )
      ),
      writeFile(sourceAss, bodySourceAssText(sourceCredit, 1, settings)),
    ])
    filters.push(
      assAlphaFilter(titleAss),
      assAlphaFilter(subtitleAss),
      assAlphaFilter(sourceAss)
    )
  }
  filters.push("format=rgba")
  await run(ffmpegBin(), [
    "-y",
    "-f",
    "lavfi",
    "-i",
    "color=c=black:s=1080x1920:d=1:r=1",
    "-vf",
    filters.join(","),
    "-frames:v",
    "1",
    "-c:v",
    "png",
    output,
  ])
  return readFile(output)
}

export async function renderNewsFramePreview({
  mode,
  title,
  subtitle,
  sourceCredit = "",
  settings,
}: {
  mode: "title" | "body"
  title: string
  subtitle: string
  sourceCredit?: string
  settings: NewsClipSettings
}) {
  const folder = path.join(process.cwd(), "outputs", "news-frame-preview")
  const key = digest({
    renderVersion: NEWS_RENDER_VERSION,
    mode,
    title,
    subtitle,
    sourceCredit,
    titleFrameImage: settings.titleFrameImage,
    bodyFrameImage: settings.bodyFrameImage,
    videoRect: settings.videoRect,
    fontFamily: settings.fontFamily,
    titleCardText: settings.titleCardText,
    titleCardSecondFontSize: settings.titleCardSecondFontSize,
    titleCardLineHeightPercent: settings.titleCardLineHeightPercent,
    titleCardColor: settings.titleCardColor,
    titleCardSecondColor: settings.titleCardSecondColor,
    bodyTitleText: settings.bodyTitleText,
    bodyTitleColor: settings.bodyTitleColor,
    bodySubtitleText: settings.bodySubtitleText,
    subtitleColor: settings.subtitleColor,
    bodySourceText: settings.bodySourceText,
    sourceColor: settings.sourceColor,
    emphasisColor: settings.emphasisColor,
    safeMarginPercent: settings.safeMarginPercent,
  })
  const output = path.join(folder, `${key}.png`)
  if (await exists(output)) return readFile(output)

  await mkdir(folder, { recursive: true })
  const placeholder = publicFile(NEWS_TITLE_BACKGROUND)
  if (!placeholder) throw new Error("news-preview-placeholder-missing")
  const titleAss = path.join(folder, `${key}-title.ass`)
  const subtitleAss = path.join(folder, `${key}-subtitle.ass`)
  const sourceAss = path.join(folder, `${key}-source.ass`)
  const frame = publicFile(
    mode === "title" ? settings.titleFrameImage : settings.bodyFrameImage
  )

  if (mode === "title") {
    await Promise.all([
      writeFile(titleAss, titleAssText(title, 1, settings)),
      writeFile(sourceAss, bodySourceAssText(sourceCredit, 1, settings)),
    ])
    const frameFilter = frame
      ? `;[1:v]scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=black@0,format=rgba,setsar=1[title-frame];[title-bg][title-frame]overlay=0:0:format=auto[title-composed]`
      : ""
    const titleInput = frame ? "title-composed" : "title-bg"
    await run(ffmpegBin(), [
      "-y",
      "-loop",
      "1",
      "-i",
      placeholder,
      ...(frame ? ["-loop", "1", "-i", frame] : []),
      "-filter_complex",
      `[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1[title-bg]${frameFilter};[${titleInput}]${assFilter(titleAss)},${assFilter(sourceAss)}[v]`,
      "-map",
      "[v]",
      "-frames:v",
      "1",
      "-c:v",
      "png",
      output,
    ])
    return readFile(output)
  }

  await Promise.all([
    writeFile(titleAss, bodyTitleAssText(title, 1, settings)),
    writeFile(
      subtitleAss,
      subtitlesToAss(
        [
          {
            id: "preview",
            start: 0,
            end: 1,
            text: subtitle,
            emphasis: [],
            emphasisColor: "yellow",
          },
        ],
        settings
      )
    ),
    writeFile(sourceAss, bodySourceAssText(sourceCredit, 1, settings)),
  ])
  // 영상 전체 깔고 프레임을 위에 올린다. videoRect 구멍 배치는 쓰지 않는다.
  const clipFilter = `[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1[clip]`
  const frameOverlay = frame
    ? `[1:v]scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=black@0,format=rgba,setsar=1[frame];[clip][frame]overlay=0:0:format=auto[framed]`
    : `[clip]format=yuv420p[framed]`
  const filter = [
    clipFilter,
    frameOverlay,
    `[framed]${assFilter(titleAss)},${assFilter(subtitleAss)},${assFilter(sourceAss)}[v]`,
  ].join(";")
  await run(ffmpegBin(), [
    "-y",
    "-loop",
    "1",
    "-i",
    placeholder,
    ...(frame ? ["-loop", "1", "-i", frame] : []),
    "-filter_complex",
    filter,
    "-map",
    "[v]",
    "-frames:v",
    "1",
    "-c:v",
    "png",
    output,
  ])
  return readFile(output)
}

const renderQueueGlobal = globalThis as typeof globalThis & {
  __newsClipRenderQueues?: Map<string, Promise<void>>
}
const newsClipRenderQueues =
  renderQueueGlobal.__newsClipRenderQueues ?? new Map<string, Promise<void>>()
renderQueueGlobal.__newsClipRenderQueues = newsClipRenderQueues

export async function renderNewsClip(
  project: NewsClipProject,
  settings: NewsClipSettings,
  mode: "preview" | "final" = "final",
  options: {
    force?: boolean
    onProgress?: (percent: number, label: string) => void | Promise<void>
    signal?: AbortSignal
    isCancelled?: () => boolean | Promise<boolean>
    finalPlaybackRate?: number
    previewPart?: NewsPreviewPart
  } = {}
) {
  const projectId = project.id
  const previous = newsClipRenderQueues.get(projectId)
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = (previous ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => gate)
  newsClipRenderQueues.set(projectId, tail)

  if (previous) await options.onProgress?.(1, "이전 렌더 정리 중")
  await previous?.catch(() => undefined)
  try {
    return await renderNewsClipExclusive(project, settings, mode, options)
  } finally {
    release()
    if (newsClipRenderQueues.get(projectId) === tail) {
      newsClipRenderQueues.delete(projectId)
    }
  }
}

async function renderNewsClipExclusive(
  project: NewsClipProject,
  settings: NewsClipSettings,
  mode: "preview" | "final" = "final",
  options: {
    force?: boolean
    onProgress?: (percent: number, label: string) => void | Promise<void>
    signal?: AbortSignal
    isCancelled?: () => boolean | Promise<boolean>
    finalPlaybackRate?: number
    previewPart?: NewsPreviewPart
  } = {}
) {
  const progress = async (percent: number, label: string) => {
    if (
      options.signal?.aborted ||
      (options.isCancelled && (await options.isCancelled()))
    ) {
      throw new Error("render-cancelled")
    }
    await options.onProgress?.(percent, label)
    if (
      options.signal?.aborted ||
      (options.isCancelled && (await options.isCancelled()))
    ) {
      throw new Error("render-cancelled")
    }
  }
  await progress(2, "프로젝트 확인 중")
  const force = options.force === true
  const previewPart =
    mode === "preview" ? (options.previewPart ?? "all") : "all"
  const forceAll = force && previewPart === "all"
  const forcePart = (part: Exclude<typeof previewPart, "all">) =>
    forceAll || (force && previewPart === part)
  const finalPlaybackRate =
    mode === "final" ? normalizeFinalPlaybackRate(options.finalPlaybackRate) : 1
  const sourcePlaybackRate =
    project.productionMode === "buildup2"
      ? normalizeSourcePlaybackRate(project.sourcePlaybackRate)
      : NEWS_SOURCE_PLAYBACK_RATE
  if (
    mode === "final" &&
    project.previewRevision !== project.editorialRevision
  ) {
    throw new Error("preview-revision-stale")
  }
  const renderTitle = splitIntroTitleLines(
    project.title,
    settings.titleCardText
  )
    .filter(Boolean)
    .join("\n")
  project = {
    ...project,
    title: renderTitle,
    metadata: {
      ...project.metadata,
      youtubeTitle: renderTitle.replace(/\s*\n\s*/g, " "),
    },
  }
  const prepared = prepareRenderProject(project, settings, {
    lockTimeline: project.subtitleTimingsLocked,
  })
  if (prepared.reason) throw new Error(prepared.reason)
  project = prepared.project
  validateProject(project, settings)
  const introEnabled = newsOptionalPartEnabled(project, "intro")
  const sources = await resolveProjectSources(project)
  const source = sources.get(project.source!.id)
  if (!source) throw new Error("source-upload-required")
  // 이미 분석·각도 단계에서 잡은 무음 구간이 있으면 긴 ffmpeg 전수 검사를 다시
  // 돌리지 않는다. 긴 원본에서 진행률이 2%에 멈춘 것처럼 보이는 주원인이다.
  if (project.productionMode === "report" || project.detectedSilences.length) {
    await progress(8, "원본 확인 완료")
  } else {
    await progress(4, "원본 무음 구간 확인 중")
    const freshSilences = await detectAudioSilence(source.localFile).catch(
      () => [] as typeof project.detectedSilences
    )
    project = {
      ...project,
      detectedSilences: freshSilences,
    }
    await progress(8, "원본 확인 완료")
  }
  const sourceFiles = new Map(
    [...sources].map(([sourceId, item]) => [sourceId, item.localFile])
  )
  const sourceTranscripts = new Map(
    await Promise.all(
      [...sources.keys()].map(async (sourceId) => {
        if (sourceId === source.id && project.transcript.length) {
          return [sourceId, project.transcript] as const
        }
        const stored = await readStoredTranscript(sourceId)
        return [sourceId, stored ? parseTranscript(stored) : []] as const
      })
    )
  )
  // 보도형은 승인된 대본을 풀 TTS로 읽고 원본 영상은 무음 자료화면으로만
  // 사용한다. 원본 발언을 쓰는 빌드업형에서만 quote 전사를 다시 확인한다.
  const refreshedTranscriptSources = shouldRefreshQuoteTranscripts(project)
    ? await refreshUnreliableQuoteTranscripts({
        project,
        sourceFiles,
        sourceTranscripts,
      })
    : new Set<string>()
  const refreshedPrimaryTranscript = sourceTranscripts.get(source.id)
  if (refreshedPrimaryTranscript) {
    project = {
      ...project,
      transcript: refreshedPrimaryTranscript,
    }
  }

  const folder = path.join(
    process.cwd(),
    "public",
    "news-clips",
    "output",
    project.id
  )
  // 강제 재생성도 각 출력 파일만 덮어쓴다. 폴더를 지우면
  // 검수한 미리보기와 Typecast 음성 캐시까지 사라져 최종본에서
  // 불필요한 재호출·재비용이 발생한다.
  await mkdir(folder, { recursive: true })
  const prefix = mode === "preview" ? "preview-" : ""
  const dimensions = newsRenderDimensions(mode)
  const ttsProvider = await resolveNewsTtsProvider(settings)
  await progress(10, "음성 준비 중")
  const ttsIdentity = newsTtsCacheIdentity(ttsProvider)
  const captions = path.join(folder, "captions.srt")
  const hookCaptionsAss = path.join(folder, `${prefix}hook-captions.ass`)
  const leadCaptionsAss = path.join(folder, `${prefix}lead-captions.ass`)
  const bodyCaptionsAss = path.join(folder, `${prefix}body-captions.ass`)
  const outroCaptionsAss = path.join(folder, `${prefix}outro-captions.ass`)
  const titleAss = path.join(folder, `${prefix}title.ass`)
  const hookTitleAss = path.join(folder, `${prefix}hook-title.ass`)
  const leadTitleAss = path.join(folder, `${prefix}lead-title.ass`)
  const bodyTitleAss = path.join(folder, `${prefix}body-title.ass`)
  const outroTitleAss = path.join(folder, `${prefix}outro-title.ass`)
  const titleKey = createHash("sha256")
    .update(
      JSON.stringify({
        title: project.title,
        pacing: NEWS_TTS_PACING_VERSION,
        tts: ttsIdentity,
        rate: settings.titleVoiceRate,
      })
    )
    .digest("hex")
    .slice(0, 16)
  const titleAudioRaw = path.join(folder, `title-${titleKey}-raw.wav`)
  const titleAudio = path.join(folder, `title-${titleKey}.wav`)
  const introVideo = path.join(folder, `${prefix}intro.mp4`)
  const hookVideo = path.join(folder, `${prefix}hook.mp4`)
  const leadVideo = path.join(folder, `${prefix}lead.mp4`)
  const bodyVideo = path.join(folder, `${prefix}body.mp4`)
  const outroVideo = path.join(folder, `${prefix}outro.mp4`)
  const joinedVideo = path.join(folder, `${prefix}joined.mp4`)
  const concatList = path.join(folder, `${prefix}concat.txt`)
  const finalVideo = path.join(
    folder,
    mode === "preview" ? "preview.mp4" : "final.mp4"
  )
  const playbackVideo =
    mode === "final" && finalPlaybackRate > 1
      ? path.join(folder, "final-playback.mp4")
      : joinedVideo
  const titleFrame = path.join(folder, `${prefix}title-frame.png`)
  const thumbnail = path.join(folder, "thumbnail.png")
  const cachePath = path.join(folder, `${prefix}render-cache.json`)

  let titleCardDurationSeconds = 0

  const {
    hook: hookScenesPlanned,
    lead: leadScenesPlanned,
    body: bodyScenesPlanned,
    outro: outroScenesPlanned,
  } = splitScenesByClipPart(activeReportScenes(project), project.productionMode)

  const primarySourceId = source.id
  async function synthesizePart(
    scenes: typeof leadScenesPlanned,
    part: "hook" | "lead" | "body" | "outro"
  ) {
    if (!scenes.length) return null
    return synthesizeReport(
      scenes,
      settings,
      folder,
      sourceFiles,
      primarySourceId,
      project.sourceVolume,
      project.quoteVolume,
      ttsProvider,
      sourceTranscripts,
      part,
      project.productionMode === "report",
      sourcePlaybackRate
    )
  }

  type SynthesizedPart = Awaited<ReturnType<typeof synthesizeReport>>
  const reports: Record<
    "hook" | "lead" | "body" | "outro",
    SynthesizedPart | null
  > = {
    hook: null,
    lead: null,
    body: null,
    outro: null,
  }
  const speechJobs: Array<{ label: string; run: () => Promise<void> }> = []
  if (introEnabled) {
    speechJobs.push({
      label: "인트로 음성",
      run: async () => {
        await synthesizeSpeech(
          project.title,
          settings,
          titleAudioRaw,
          ttsProvider
        )
        const titleRawDurationSeconds = await mediaDuration(titleAudioRaw)
        await normalizePartAudio(
          titleAudioRaw,
          titleAudio,
          titleRawDurationSeconds
        )
        const titleSpeechDurationSeconds = await mediaDuration(titleAudio)
        titleCardDurationSeconds = roundDuration(
          titleSpeechDurationSeconds + NEWS_INTRO_GAP_SECONDS
        )
      },
    })
  }
  if (hookScenesPlanned.length) {
    speechJobs.push({
      label: "핵심 훅 음성",
      run: async () => {
        reports.hook = await synthesizePart(hookScenesPlanned, "hook")
      },
    })
  }
  if (leadScenesPlanned.length) {
    speechJobs.push({
      label: "도입부 음성",
      run: async () => {
        reports.lead = await synthesizePart(leadScenesPlanned, "lead")
      },
    })
  }
  if (bodyScenesPlanned.length) {
    speechJobs.push({
      label: "본문 음성",
      run: async () => {
        reports.body = await synthesizePart(bodyScenesPlanned, "body")
      },
    })
  }
  if (outroScenesPlanned.length) {
    speechJobs.push({
      label: "마무리 음성",
      run: async () => {
        reports.outro = await synthesizePart(outroScenesPlanned, "outro")
      },
    })
  }
  let completedSpeechJobs = 0
  let speechProgress = Promise.resolve()
  await runWithConcurrency(
    speechJobs,
    ttsProvider.id === "typecast" ? 2 : 1,
    async (job) => {
      await job.run()
      completedSpeechJobs += 1
      const percent =
        10 + Math.round((42 * completedSpeechJobs) / speechJobs.length)
      speechProgress = speechProgress.then(() =>
        progress(percent, `${job.label} 완료`)
      )
      await speechProgress
    }
  )
  if (!speechJobs.length) await progress(52, "음성 준비 완료")
  const {
    hook: hookReport,
    lead: leadReport,
    body: bodyReport,
    outro: outroReport,
  } = reports
  if (!hookReport && !leadReport && !bodyReport) {
    throw new Error("report-scenes-required")
  }

  const hookDurationSeconds = roundDuration(hookReport?.duration ?? 0)
  const leadDurationSeconds = roundDuration(leadReport?.duration ?? 0)
  const bodyDurationSeconds = roundDuration(bodyReport?.duration ?? 0)
  const outroDurationSeconds = outroReport
    ? roundDuration(outroReport.duration + NEWS_OUTRO_GAP_SECONDS)
    : 0
  const outputDurationSeconds = roundDuration(
    titleCardDurationSeconds +
      hookDurationSeconds +
      leadDurationSeconds +
      bodyDurationSeconds +
      outroDurationSeconds
  )
  const { body: bodyScript, cta: endCtaScript } = splitEndCtaFromScript(
    project.reportScript
  )
  const narrationOf = (scenes: typeof leadScenesPlanned) =>
    scenes
      .map((scene) => scene.narration.trim())
      .filter(Boolean)
      .join("\n")
  const lockedParts = partitionSubtitlesByPart(
    project.subtitles,
    leadScenesPlanned,
    bodyScenesPlanned,
    hookScenesPlanned
  )

  function partSubtitles(options: {
    part: "hook" | "lead" | "body" | "outro"
    planned: typeof leadScenesPlanned
    report: NonNullable<typeof leadReport> | null
    edited: typeof project.subtitles
    offsetSeconds: number
    phrases: string
  }) {
    if (!options.report || !options.planned.length) return []
    const transcriptWasRefreshed = options.planned.some((scene) =>
      refreshedTranscriptSources.has(scene.sourceId || primarySourceId)
    )
    const lockedEdited = localizeLockedSubtitleCues(
      options.edited,
      options.offsetSeconds,
      options.report.duration +
        (options.part === "outro" ? NEWS_OUTRO_GAP_SECONDS : 0)
    )
    const preferSingleLine =
      options.part === "hook" ||
      options.part === "lead" ||
      (project.productionMode === "report" && options.part === "body")
    const retimePartCues = (cues: SubtitleCue[]) =>
      retimeLockedSubtitleCuesToSpeech(cues, options.report!.scenes, {
        sourcePlaybackRate: options.part === "body" ? sourcePlaybackRate : 1,
      })
    // 서두: 승인해 잠근 배치만 칸 수까지 보존한다. 자동 생성 칸은 실제 TTS
    // 단어 정렬로 자연스럽게 다시 나누고, 수동 수정·합치기는 아래 merge에서 얹는다.
    if (options.part === "lead") {
      if (
        project.subtitleTimingsLocked &&
        lockedEdited.length &&
        !transcriptWasRefreshed
      ) {
        const displayCues = preferSingleLine
          ? lockedEdited.flatMap((cue) =>
              cue.edited
                ? [cue]
                : layoutTimedSubtitleCues([cue], settings.bodySubtitleText, {
                    maxLines: 1,
                  })
            )
          : lockedEdited
        return snapSubtitleCueTimes(
          retimePartCues(displayCues)
        )
      }
      const lineCharacters = subtitleLineCharacterLimit(
        settings.bodySubtitleText
      )
      const speechCues = options.report.scenes.flatMap((scene) =>
        subtitleCuesFromSpeechAlignment(scene, {
          maxCharacters: lineCharacters,
          preferredCharacters: lineCharacters,
        })
      )
      if (speechCues.length) {
        return snapSubtitleCueTimes(
          mergeEditedSubtitleText(speechCues, lockedEdited, {
            trustExactId: true,
          })
        )
      }
    }
    if (
      project.productionMode === "report" &&
      options.edited.length &&
      !transcriptWasRefreshed
    ) {
      // 보도형의 화면 문구는 검수 대본이 정본이다. TTS 응답의 발음 표기
      // (예: 30% → 삼십 퍼센트)로 덮지 않고, 실제 단어 시간만 가져온다.
      const displayCues = preferSingleLine
        ? lockedEdited.flatMap((cue) =>
            cue.edited
              ? [cue]
              : layoutTimedSubtitleCues([cue], settings.bodySubtitleText, {
                  maxLines: 1,
                })
          )
        : lockedEdited
      return snapSubtitleCueTimes(
        retimePartCues(displayCues)
      )
    }
    if (
      project.subtitleTimingsLocked &&
      options.edited.length &&
      !transcriptWasRefreshed
    ) {
      // 서두는 위에서 사용자 배치 또는 TTS 정렬로 이미 처리했다.
      // 여기선 본문·마무리의 잠긴 칸을 유지하고 단어 시간에 다시 붙인다.
      const lockedForRender = preferSingleLine
        ? lockedEdited.flatMap((cue) =>
            cue.edited
              ? [cue]
              : layoutTimedSubtitleCues([cue], settings.bodySubtitleText, {
                  maxLines: 1,
                })
          )
        : lockedEdited
      return snapSubtitleCueTimes(
        retimePartCues(lockedForRender)
      )
    }
    const localEdited = options.edited.map((cue) => ({
      ...cue,
      start: Math.max(0, cue.start - options.offsetSeconds),
      end: Math.max(0.04, cue.end - options.offsetSeconds),
    }))
    const lineCharacters = subtitleLineCharacterLimit(settings.bodySubtitleText)
    // 음성 실측으로 칸을 만든 뒤 한 줄 폭에 맞게 다시 나누면 시간이
    // 글자 비율로 바뀐다. 최종적으로 TTS 단어 경계에 다시 붙인다.
    const measured = snapSubtitleCueTimes(
      retimePartCues(
        layoutTimedSubtitleCues(
          applySubtitleTimingForRender(
            localEdited,
            options.planned,
            options.report.scenes,
            {
              lockTimings:
                project.subtitleTimingsLocked && !transcriptWasRefreshed,
              // 보도형은 문장별 장면 narration이 자막 정본이다. 파트 전체의
              // 줄 단위 문구를 다시 배분하면 서두와 본문 장면이 뒤섞인다.
              captionPhrases:
                project.productionMode === "report"
                  ? undefined
                  : reportCaptionPhrases(options.phrases),
              transcript: project.transcript,
              maxCaptionCharacters: preferSingleLine
                ? lineCharacters
                : automaticSubtitleCueCharacterLimit(settings.bodySubtitleText),
              preferredCaptionCharacters: lineCharacters,
              sourcePlaybackRate:
                options.part === "body" ? sourcePlaybackRate : 1,
            }
          ),
          settings.bodySubtitleText,
          { maxLines: preferSingleLine ? 1 : 2 }
        )
      )
    )
    // 영상 경계를 복구해 타임코드를 다시 만들더라도 사용자가 직접 고친 문구는
    // 새 실측 구간 위에 다시 얹는다. 자동 자막에는 edited가 없어 영향이 없다.
    return mergeEditedSubtitleText(measured, localEdited, {
      trustExactId: true,
    })
  }

  const hookSubtitles = partSubtitles({
    part: "hook",
    planned: hookScenesPlanned,
    report: hookReport,
    edited: lockedParts.hook,
    offsetSeconds: 0,
    phrases: narrationOf(hookScenesPlanned),
  })
  const leadSubtitles = partSubtitles({
    part: "lead",
    planned: leadScenesPlanned,
    report: leadReport,
    edited: lockedParts.lead,
    offsetSeconds: hookDurationSeconds,
    phrases: narrationOf(leadScenesPlanned) || bodyScript,
  })
  const bodySubtitles = partSubtitles({
    part: "body",
    planned: bodyScenesPlanned,
    report: bodyReport,
    edited: lockedParts.body,
    offsetSeconds: hookDurationSeconds + leadDurationSeconds,
    phrases: narrationOf(bodyScenesPlanned) || bodyScript,
  })
  const outroSubtitlesLocal = partSubtitles({
    part: "outro",
    planned: outroScenesPlanned,
    report: outroReport,
    edited: lockedParts.outro,
    offsetSeconds:
      hookDurationSeconds + leadDurationSeconds + bodyDurationSeconds,
    phrases: endCtaScript,
  })
  const offsetCues = (cues: typeof hookSubtitles, offsetSeconds: number) =>
    cues.map((cue) => ({
      ...cue,
      start: roundDuration(cue.start + offsetSeconds),
      end: roundDuration(cue.end + offsetSeconds),
    }))
  const combinedSubtitles = snapSubtitleCueTimes([
    ...hookSubtitles,
    ...offsetCues(leadSubtitles, hookDurationSeconds),
    ...offsetCues(bodySubtitles, hookDurationSeconds + leadDurationSeconds),
    ...offsetCues(
      outroSubtitlesLocal,
      hookDurationSeconds + leadDurationSeconds + bodyDurationSeconds
    ),
  ])
  // 전체 영상은 인트로 다음에 핵심 훅이 들어간다. 편집용 자막 시간축은
  // 인트로를 제외한 본편 기준으로 유지하고, 외부 SRT의 모든 본편 자막에
  // 인트로 길이를 오프셋으로 반영한다.
  const exportSubtitles = snapSubtitleCueTimes([
    ...offsetCues(hookSubtitles, titleCardDurationSeconds),
    ...offsetCues(
      leadSubtitles,
      hookDurationSeconds + titleCardDurationSeconds
    ),
    ...offsetCues(
      bodySubtitles,
      hookDurationSeconds + titleCardDurationSeconds + leadDurationSeconds
    ),
    ...offsetCues(
      outroSubtitlesLocal,
      hookDurationSeconds +
        titleCardDurationSeconds +
        leadDurationSeconds +
        bodyDurationSeconds
    ),
  ])

  const effectiveProject: NewsClipProject = {
    ...project,
    subtitles: combinedSubtitles,
    titleCardDurationSeconds,
    outputDurationSeconds,
  }
  const commonSourceCredit = projectSourceCreditText(
    effectiveProject.sourceCredit
  )
  const titleStillRange = selectIntroStillRange(effectiveProject)
  const titleStillSource =
    sourceFiles.get(titleStillRange.sourceId) ?? source.localFile
  const titleStillFit =
    effectiveProject.introStillFit === "contain" ||
    effectiveProject.introStillFit === "cover"
      ? effectiveProject.introStillFit
      : "cover"
  const titleStill = await extractTitleStill(
    titleStillSource,
    titleStillRange,
    folder
  )
  await progress(56, "화면 구성 완료")
  const renderCache = await readRenderCache(cachePath)
  const saveRenderStage = async (patch: RenderCache) => {
    Object.assign(renderCache, patch)
    await writeRenderCache(cachePath, renderCache)
  }
  const introVideoSignature = digest({
    renderVersion: NEWS_RENDER_VERSION,
    part: "intro",
    introPositioning: "full-canvas-media-overlay-v6-axis-correct",
    title: effectiveProject.title,
    titleVolume: effectiveProject.titleVolume,
    introStillZoom: effectiveProject.introStillZoom,
    introStillFit: titleStillFit,
    introStillX: effectiveProject.introStillX,
    introStillY: effectiveProject.introStillY,
    introMotion: effectiveProject.introMotion,
    titleCardDurationSeconds,
    titleFrameImage: settings.titleFrameImage,
    titleBackgroundImage: {
      source: titleStillSource,
      range: titleStillRange,
      fit: titleStillFit,
    },
    tts: ttsIdentity,
    titleVoiceRate: settings.titleVoiceRate,
    fontFamily: settings.fontFamily,
    titleCardText: settings.titleCardText,
    titleCardSecondFontSize: settings.titleCardSecondFontSize,
    titleCardLineHeightPercent: settings.titleCardLineHeightPercent,
    titleCardColor: settings.titleCardColor,
    titleCardSecondColor: settings.titleCardSecondColor,
    safeMarginPercent: settings.safeMarginPercent,
    dimensions,
  })
  function contentPartSignature(
    part: "hook" | "lead" | "body" | "outro",
    report: NonNullable<typeof leadReport>,
    subtitles: typeof leadSubtitles,
    durationSeconds: number
  ) {
    return digest({
      renderVersion: NEWS_RENDER_VERSION,
      part,
      mediaPlacement: "full-canvas-media-overlay-v6-axis-correct",
      sources: [...sourceFiles],
      reportScenes: report.scenes,
      reportAudio: report.signature,
      ...(part === "body" ? { sourcePlaybackRate } : {}),
      subtitles,
      title: effectiveProject.title,
      crop: effectiveProject.crop,
      sourceVolume: effectiveProject.sourceVolume,
      quoteVolume: effectiveProject.quoteVolume,
      durationSeconds,
      bodyFrameImage: settings.bodyFrameImage,
      videoRect: settings.videoRect,
      fontFamily: settings.fontFamily,
      bodyTitleText: settings.bodyTitleText,
      bodyTitleColor: settings.bodyTitleColor,
      bodySubtitleText: settings.bodySubtitleText,
      bodySourceText: settings.bodySourceText,
      sourceColor: settings.sourceColor,
      sourceCredit: commonSourceCredit,
      emphasisColor: settings.emphasisColor,
      subtitleColor: settings.subtitleColor,
      safeMarginPercent: settings.safeMarginPercent,
      dimensions,
    })
  }
  const hookVideoSignature = hookReport
    ? contentPartSignature(
        "hook",
        hookReport,
        hookSubtitles,
        hookDurationSeconds
      )
    : "none"
  const leadVideoSignature = leadReport
    ? contentPartSignature(
        "lead",
        leadReport,
        leadSubtitles,
        leadDurationSeconds
      )
    : "none"
  const bodyVideoSignature = bodyReport
    ? contentPartSignature(
        "body",
        bodyReport,
        bodySubtitles,
        bodyDurationSeconds
      )
    : "none"
  const outroVideoSignature = outroReport
    ? contentPartSignature(
        "outro",
        outroReport,
        outroSubtitlesLocal,
        outroDurationSeconds
      )
    : "none"
  const playbackOrder = newsClipPlaybackOrder({
    intro: introEnabled,
    hook: Boolean(hookReport),
    lead: Boolean(leadReport),
    body: Boolean(bodyReport),
    outro: Boolean(outroReport),
  })
  const joinedSignature = digest({
    playbackOrder,
    introVideoSignature: introEnabled ? introVideoSignature : "disabled",
    hookVideoSignature,
    leadVideoSignature,
    bodyVideoSignature,
    outroVideoSignature,
  })
  const outputSignature = digest({
    joinedSignature,
    bgmEnabled: effectiveProject.bgmEnabled,
    bgmVolume: effectiveProject.bgmVolume,
    bgmFile: settings.bgmFile,
    finalPlaybackRate,
    // 배속은 내레이션·영상에만 적용하고 배경음악은 원배속으로 나중에 섞는다.
    bgmMix: "native-speed-after-playback",
  })
  const hookSourceAss = path.join(folder, `${prefix}hook-source.ass`)
  const leadSourceAss = path.join(folder, `${prefix}lead-source.ass`)
  const bodySourceAss = path.join(folder, `${prefix}body-source.ass`)
  const outroSourceAss = path.join(folder, `${prefix}outro-source.ass`)
  const exportCaptionCues =
    mode === "final"
      ? retimeSubtitlesForFinalPlayback(exportSubtitles, finalPlaybackRate)
      : exportSubtitles
  await Promise.all([
    writeFile(captions, subtitlesToSrt(exportCaptionCues)),
    writeFile(hookCaptionsAss, subtitlesToAss(hookSubtitles, settings)),
    writeFile(leadCaptionsAss, subtitlesToAss(leadSubtitles, settings)),
    writeFile(bodyCaptionsAss, subtitlesToAss(bodySubtitles, settings)),
    writeFile(outroCaptionsAss, subtitlesToAss(outroSubtitlesLocal, settings)),
    writeFile(
      titleAss,
      titleAssText(effectiveProject.title, titleCardDurationSeconds, settings)
    ),
    writeFile(
      hookTitleAss,
      bodyTitleAssText(
        effectiveProject.title,
        Math.max(0.1, hookDurationSeconds),
        settings
      )
    ),
    writeFile(
      hookSourceAss,
      bodySourceAssTextForScenes(
        hookReport?.scenes ?? [],
        commonSourceCredit,
        settings
      )
    ),
    writeFile(
      leadTitleAss,
      bodyTitleAssText(
        effectiveProject.title,
        Math.max(0.1, leadDurationSeconds),
        settings
      )
    ),
    writeFile(
      leadSourceAss,
      bodySourceAssTextForScenes(
        effectiveProject.productionMode === "report"
          ? resolveReportVisualContinuations(leadReport?.scenes ?? [])
          : (leadReport?.scenes ?? []),
        commonSourceCredit,
        settings
      )
    ),
    writeFile(
      bodyTitleAss,
      bodyTitleAssText(
        effectiveProject.title,
        Math.max(0.1, bodyDurationSeconds),
        settings
      )
    ),
    writeFile(
      bodySourceAss,
      bodySourceAssTextForScenes(
        effectiveProject.productionMode === "report"
          ? resolveReportVisualContinuations(bodyReport?.scenes ?? [])
          : (bodyReport?.scenes ?? []),
        commonSourceCredit,
        settings
      )
    ),
    writeFile(
      outroTitleAss,
      bodyTitleAssText(
        effectiveProject.title,
        Math.max(0.1, outroDurationSeconds),
        settings
      )
    ),
    writeFile(
      outroSourceAss,
      bodySourceAssTextForScenes(
        effectiveProject.productionMode === "report"
          ? resolveReportVisualContinuations(outroReport?.scenes ?? [])
          : (outroReport?.scenes ?? []),
        commonSourceCredit,
        settings
      )
    ),
    writeFile(
      path.join(folder, "manifest.json"),
      `${JSON.stringify(manifestOf(effectiveProject, sources, dimensions), null, 2)}\n`
    ),
    writeFile(
      path.join(folder, "youtube-metadata.json"),
      `${JSON.stringify(effectiveProject.metadata, null, 2)}\n`
    ),
  ])
  await progress(60, "자막 준비 완료")

  const videoJobs: Array<{ label: string; run: () => Promise<void> }> = []
  if (introEnabled) {
    videoJobs.push({
      label: "인트로 영상",
      run: async () => {
        if (
          !forcePart("intro") &&
          renderCache.introVideoSignature === introVideoSignature &&
          (await exists(introVideo))
        ) {
          return
        }
        await makeTitleVideo(
          settings,
          titleStill,
          titleStillFit,
          effectiveProject.introStillZoom,
          effectiveProject.introStillX,
          effectiveProject.introStillY,
          effectiveProject.introMotion,
          effectiveProject.titleVolume,
          titleAss,
          titleAudio,
          introVideo,
          dimensions,
          titleCardDurationSeconds
        )
      },
    })
  }
  if (hookReport) {
    const report = hookReport
    videoJobs.push({
      label: "핵심 훅 영상",
      run: async () => {
        if (
          !forcePart("hook") &&
          renderCache.hookVideoSignature === hookVideoSignature &&
          (await exists(hookVideo))
        ) {
          return
        }
        await makeBodyVideo(
          effectiveProject,
          settings,
          sourceFiles,
          source.id,
          report.audio,
          report.scenes,
          hookCaptionsAss,
          hookTitleAss,
          hookSourceAss,
          hookVideo,
          dimensions,
          hookDurationSeconds
        )
      },
    })
  }
  if (leadReport) {
    const report = leadReport
    videoJobs.push({
      label: "도입부 영상",
      run: async () => {
        if (
          !forcePart("lead") &&
          renderCache.leadVideoSignature === leadVideoSignature &&
          (await exists(leadVideo))
        ) {
          return
        }
        await makeBodyVideo(
          effectiveProject,
          settings,
          sourceFiles,
          source.id,
          report.audio,
          report.scenes,
          leadCaptionsAss,
          leadTitleAss,
          leadSourceAss,
          leadVideo,
          dimensions,
          leadDurationSeconds
        )
      },
    })
  }
  if (bodyReport) {
    const report = bodyReport
    videoJobs.push({
      label: "본문 영상",
      run: async () => {
        if (
          !forcePart("body") &&
          renderCache.bodyVideoSignature === bodyVideoSignature &&
          (await exists(bodyVideo))
        ) {
          return
        }
        await makeBodyVideo(
          effectiveProject,
          settings,
          sourceFiles,
          source.id,
          report.audio,
          report.scenes,
          bodyCaptionsAss,
          bodyTitleAss,
          bodySourceAss,
          bodyVideo,
          dimensions,
          bodyDurationSeconds
        )
      },
    })
  }
  if (outroReport) {
    const report = outroReport
    videoJobs.push({
      label: "마무리 영상",
      run: async () => {
        if (
          !forcePart("outro") &&
          renderCache.outroVideoSignature === outroVideoSignature &&
          (await exists(outroVideo))
        ) {
          return
        }
        await makeBodyVideo(
          effectiveProject,
          settings,
          sourceFiles,
          source.id,
          report.audio,
          report.scenes,
          outroCaptionsAss,
          outroTitleAss,
          outroSourceAss,
          outroVideo,
          dimensions,
          outroDurationSeconds
        )
      },
    })
  }
  let completedVideoJobs = 0
  let videoProgress = Promise.resolve()
  await runWithConcurrency(videoJobs, 2, async (job) => {
    await job.run()
    completedVideoJobs += 1
    const percent =
      60 + Math.round((32 * completedVideoJobs) / videoJobs.length)
    videoProgress = videoProgress.then(() =>
      progress(percent, `${job.label} 완료`)
    )
    await videoProgress
  })
  await saveRenderStage({
    introVideoSignature,
    hookVideoSignature,
    leadVideoSignature,
    bodyVideoSignature,
    outroVideoSignature,
  })
  if (!videoJobs.length) await progress(92, "영상 준비 완료")
  if (
    force ||
    renderCache.joinedSignature !== joinedSignature ||
    !(await exists(joinedVideo))
  ) {
    const videosByPart = {
      intro: introVideo,
      hook: hookVideo,
      lead: leadVideo,
      body: bodyVideo,
      outro: outroVideo,
    }
    const parts = playbackOrder.map((part) => videosByPart[part])
    await concatNewsClips(
      parts,
      joinedVideo,
      concatList,
      dimensions.preset,
      run
    )
  }
  await saveRenderStage({ joinedSignature })
  await progress(96, "영상 합치기 완료")
  const outputNeedsRender =
    force ||
    renderCache.outputSignature !== outputSignature ||
    !(await exists(finalVideo))
  if (outputNeedsRender) {
    if (playbackVideo !== joinedVideo) {
      await applyFinalPlaybackRate(
        joinedVideo,
        playbackVideo,
        finalPlaybackRate,
        dimensions
      )
    }
    await applyBgm(
      effectiveProject,
      settings,
      playbackVideo,
      finalVideo,
      mode === "final"
        ? finalPlaybackDuration(outputDurationSeconds, finalPlaybackRate)
        : outputDurationSeconds
    )
  }
  await progress(98, "음향 적용 완료")
  const renderedOutputDurationSeconds =
    mode === "final"
      ? finalPlaybackDuration(outputDurationSeconds, finalPlaybackRate)
      : outputDurationSeconds
  // 성공한 검증 뒤에만 outputSignature를 저장한다. 따라서 같은 서명의 캐시는
  // 매 요청마다 완성 영상을 처음부터 끝까지 다시 디코딩할 필요가 없다.
  if (outputNeedsRender) {
    await validateNewsClipOutput(
      finalVideo,
      dimensions,
      renderedOutputDurationSeconds
    )
  }
  await saveRenderStage({ outputSignature })
  if (
    mode === "final" &&
    (outputNeedsRender ||
      !(await exists(titleFrame)) ||
      !(await exists(thumbnail)))
  ) {
    await run(ffmpegBin(), [
      "-y",
      "-ss",
      "0.15",
      "-i",
      introEnabled ? introVideo : joinedVideo,
      "-frames:v",
      "1",
      titleFrame,
    ])
    await copyFile(titleFrame, thumbnail)
  }
  await progress(100, "완료")

  const signature = createHash("sha256")
    .update(
      JSON.stringify({
        project: effectiveProject,
        settings,
        mode,
        finalPlaybackRate,
      })
    )
    .digest("hex")
  const base = `/news-clips/output/${project.id}`
  if (mode === "preview") {
    const previewVersion = force
      ? `${signature.slice(0, 12)}-${Date.now().toString(36)}`
      : signature.slice(0, 12)
    return {
      signature,
      previewUrl: `${base}/preview.mp4?v=${previewVersion}`,
      previewIntroUrl: introEnabled
        ? `${base}/preview-intro.mp4?v=${previewVersion}`
        : "",
      previewHookUrl: hookReport
        ? `${base}/preview-hook.mp4?v=${previewVersion}`
        : "",
      previewLeadUrl: leadReport
        ? `${base}/preview-lead.mp4?v=${previewVersion}`
        : "",
      previewBodyUrl: bodyReport
        ? `${base}/preview-body.mp4?v=${previewVersion}`
        : "",
      previewOutroUrl: outroReport
        ? `${base}/preview-outro.mp4?v=${previewVersion}`
        : "",
      titleCardDurationSeconds,
      outputDurationSeconds,
      subtitles: effectiveProject.subtitles,
      reportScenes: effectiveProject.reportScenes,
      transcript: effectiveProject.transcript,
    }
  }
  const outputVersion = force
    ? `${signature.slice(0, 12)}-${Date.now().toString(36)}`
    : signature.slice(0, 12)
  return {
    signature,
    outputUrl: `${base}/final.mp4?v=${outputVersion}`,
    previewIntroUrl: introEnabled ? `${base}/intro.mp4?v=${outputVersion}` : "",
    previewHookUrl: hookReport ? `${base}/hook.mp4?v=${outputVersion}` : "",
    previewLeadUrl: leadReport ? `${base}/lead.mp4?v=${outputVersion}` : "",
    previewBodyUrl: bodyReport ? `${base}/body.mp4?v=${outputVersion}` : "",
    previewOutroUrl: outroReport ? `${base}/outro.mp4?v=${outputVersion}` : "",
    thumbnailUrl: `${base}/thumbnail.png?v=${outputVersion}`,
    captionsUrl: `${base}/captions.srt`,
    titleFrameUrl: `${base}/title-frame.png`,
    manifestUrl: `${base}/manifest.json`,
    titleCardDurationSeconds,
    outputDurationSeconds: renderedOutputDurationSeconds,
    finalPlaybackRate,
    subtitles: effectiveProject.subtitles,
    reportScenes: effectiveProject.reportScenes,
    transcript: effectiveProject.transcript,
  }
}

/**
 * 예전 YouTube 롤링 자막은 서로 겹친 문장 구간만 있고 실제 단어 신뢰도가 없다.
 * 직접 발언으로 쓰는 범위만 원본 음성에서 다시 전사해 자막 시작·끝을 실제 발화에
 * 맞춘다. 이미 로컬 Whisper 단어 시간이 있는 범위는 다시 처리하지 않는다.
 */
async function refreshUnreliableQuoteTranscripts({
  project,
  sourceFiles,
  sourceTranscripts,
}: {
  project: NewsClipProject
  sourceFiles: Map<string, string>
  sourceTranscripts: Map<string, TranscriptSegment[]>
}) {
  const primarySourceId = project.source!.id
  const rangesBySource = new Map<
    string,
    Array<{ start: number; end: number }>
  >()
  for (const scene of project.reportScenes) {
    if (
      reportSceneAudioMode(scene) !== "original" ||
      !Number.isFinite(scene.sourceStart) ||
      !Number.isFinite(scene.sourceEnd) ||
      scene.sourceEnd <= scene.sourceStart
    ) {
      continue
    }
    const sourceId = scene.sourceId || primarySourceId
    const ranges = rangesBySource.get(sourceId) ?? []
    ranges.push({ start: scene.sourceStart, end: scene.sourceEnd })
    rangesBySource.set(sourceId, ranges)
  }

  const refreshed = new Set<string>()
  for (const [sourceId, rawRanges] of rangesBySource) {
    const sourceFile = sourceFiles.get(sourceId)
    if (!sourceFile) continue
    let transcript = sourceTranscripts.get(sourceId) ?? []
    for (const range of mergeTimeRanges(rawRanges)) {
      // 검수 화면에 올라온 자동 구간과 사용자 수정본은 단일 진실 원본이다.
      // 반복 문구처럼 보여도 분석 캐시나 Whisper 결과로 절대 덮어쓰지 않는다.
      if (transcriptRangeIsReviewed(transcript, range)) continue
      if (
        transcriptRangeHasReliableWords(transcript, range) &&
        !transcriptRangeLooksHallucinated(transcript, range)
      ) {
        continue
      }

      let replacement: TranscriptSegment[] | null = null
      try {
        // 분석 단계에서 확정한 전사는 선택 구간과 함께 검수된 결과다.
        // 미리보기 재생성 중 생긴 환각보다 이 스냅샷을 가장 먼저 복구한다.
        const cached = await readAnalysisCache(sourceId)
        const cachedTranscript =
          cached &&
          typeof cached === "object" &&
          Array.isArray((cached as { transcript?: unknown }).transcript)
            ? (cached as { transcript: unknown[] }).transcript
            : []
        if (cachedTranscript.length) {
          const analyzed = normalizeWhisperTranscript(
            JSON.stringify({ segments: cachedTranscript }),
            sourceId,
            range,
            "analysis"
          )
          if (usableWhisperReplacement(analyzed, range)) {
            replacement = analyzed
          }
        }
      } catch {
        // 분석 스냅샷이 없으면 전체 원본 전사로 복구한다.
      }
      if (!replacement) {
        try {
          // 전체 원본 전사는 앞뒤 음성 문맥을 유지하므로 긴 구간 단독 전사보다
          // 반복 환각이 훨씬 적다. 이미 분석 때 만든 캐시를 우선 재사용한다.
          const full = normalizeWhisperTranscript(
            await transcribeWithLocalWhisper(sourceFile, sourceId),
            sourceId,
            range,
            "full"
          )
          if (usableWhisperReplacement(full, range)) replacement = full
        } catch {
          // 전체 전사 캐시가 없거나 읽지 못하면 아래 구간 전사를 시도한다.
        }
      }
      if (!replacement) {
        try {
          const ranged = normalizeWhisperTranscript(
            await transcribeRangeWithLocalWhisper(sourceFile, sourceId, range),
            sourceId,
            range,
            "range"
          )
          if (usableWhisperReplacement(ranged, range)) replacement = ranged
        } catch {
          // 로컬 Whisper를 사용할 수 없는 환경에서는 기존 전사를 유지한다.
        }
      }
      if (replacement?.length) {
        const reviewedBoundaries = transcript.some(
          (segment) =>
            segment.captionBoundaryAfter === true &&
            segment.captionBoundarySource === "manual" &&
            segment.end > range.start &&
            segment.start < range.end
        )
        if (reviewedBoundaries) {
          replacement = replacement.map((segment) =>
            segment.end > range.start && segment.start < range.end
              ? {
                  ...segment,
                  captionBoundaryAfter: true,
                  captionBoundarySource: "manual",
                }
              : segment
          )
        }
        transcript = replaceTranscriptRange(transcript, replacement, range)
        refreshed.add(sourceId)
      }
    }
    sourceTranscripts.set(sourceId, transcript)
  }
  return refreshed
}

function usableWhisperReplacement(
  transcript: TranscriptSegment[],
  range: { start: number; end: number }
) {
  return (
    transcriptRangeHasReliableWords(transcript, range) &&
    !transcriptRangeLooksHallucinated(transcript, range)
  )
}

function normalizeWhisperTranscript(
  raw: string,
  sourceId: string,
  range: { start: number; end: number },
  scope: "analysis" | "full" | "range"
) {
  return parseTranscript(raw).map((segment, index) => {
    const normalized = normalizeKoreanRecognitionText(segment.text)
    const corrected = updateTranscriptSegmentText(segment, normalized)
    return {
      ...corrected,
      id: `local-${digest({ sourceId, range, scope, index }).slice(0, 16)}`,
    }
  })
}

function transcriptRangeHasReliableWords(
  transcript: TranscriptSegment[],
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
  // 검수 화면에서 실제 단어 시간으로 만든 짧은 호흡 구간은 confidence가
  // 없는 SRT 원본이어도 다시 전사해 경계를 잃지 않는다.
  const reviewedTimeline =
    segments.length > 0 &&
    segments.every((segment) => segment.captionBoundarySource !== undefined)
  if (transcriptRangeHasSpeechCoverageGaps(segments, range)) return false
  if (reviewedTimeline && words.length >= 3) return true
  return (
    words.length >= 3 &&
    words.filter((word) => Number.isFinite(word.confidence)).length /
      words.length >=
      0.7
  )
}

function transcriptRangeHasSpeechCoverageGaps(
  segments: TranscriptSegment[],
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

function mergeTimeRanges(ranges: Array<{ start: number; end: number }>) {
  const merged: Array<{ start: number; end: number }> = []
  for (const range of ranges
    .map((item) => ({
      start: Math.min(item.start, item.end),
      end: Math.max(item.start, item.end),
    }))
    .sort((left, right) => left.start - right.start)) {
    const previous = merged.at(-1)
    if (previous && range.start <= previous.end + 0.25) {
      previous.end = Math.max(previous.end, range.end)
    } else {
      merged.push({ ...range })
    }
  }
  return merged
}

function validateProject(project: NewsClipProject, settings: NewsClipSettings) {
  const reason = invalidProjectReason(project, settings)
  if (reason) throw new Error(reason)
}

function invalidProjectReason(
  project: NewsClipProject,
  settings: NewsClipSettings
) {
  const activeScenes = activeReportScenes(project)
  const [firstTitleLine, secondTitleLine] = splitIntroTitleLines(
    project.title,
    settings.titleCardText
  )
  const secondTitleLayout = {
    ...settings.titleCardText,
    fontSize: settings.titleCardSecondFontSize,
  }
  if (project.type !== "news_clip") return "invalid-project"
  if (!newsChannelId(project.profileId)) return "invalid-channel"
  if (!/^[0-9a-f-]{36}$/i.test(project.id)) return "invalid-project-id"
  if (!project.source?.approved) return "source-not-approved"
  if (!project.title.trim()) return "title-required"
  if (!secondTitleLine) return "title-second-line-required"
  if (!titleLineFits(firstTitleLine, settings.titleCardText)) {
    return "title-first-line-overflow"
  }
  if (!titleLineFits(secondTitleLine, secondTitleLayout)) {
    return "title-second-line-overflow"
  }
  if (project.productionMode === "report" && !project.reportScript.trim()) {
    return "report-script-required"
  }
  if (activeScenes.length === 0) return "report-scenes-required"
  // 보도형은 화면 종류와 무관하게 모든 장면을 TTS로 읽는다. 빌드업형의
  // quote 무음컷(…-cut-2 이후)만 원본 음성을 쓰므로 narration이 비어도 된다.
  const brokenScene = activeScenes.find((scene) => {
    if (project.productionMode === "report" && !scene.narration.trim()) {
      return true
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
  if (brokenScene) {
    if (project.productionMode === "report" && !brokenScene.narration.trim()) {
      return "report-scene-narration-required"
    }
    return reportSceneAudioMode(brokenScene) === "original"
      ? "report-scene-quote-range-invalid"
      : "report-scene-narration-required"
  }
  return ""
}

async function resolveProjectSources(project: NewsClipProject) {
  const primarySourceId = project.source?.id ?? ""
  const selectedSourceIds = new Set([
    primarySourceId,
    ...(newsOptionalPartEnabled(project, "intro")
      ? [project.introSourceId]
      : []),
    ...activeReportScenes(project).map(
      (scene) => scene.sourceId || primarySourceId
    ),
  ])
  const resolved = new Map<string, NewsSource>()
  for (const sourceId of selectedSourceIds) {
    if (!sourceId) continue
    let source = await readSource(sourceId)
    if (source?.requiresUpload && source.originalUrl) {
      source = (await downloadApprovedSource(sourceId)) ?? source
    }
    if (!source?.approved || !source.localFile) {
      throw new Error("source-upload-required")
    }
    await access(source.localFile).catch(() => {
      throw new Error("source-upload-required")
    })
    resolved.set(sourceId, source)
  }
  return resolved
}

async function synthesizeSpeech(
  text: string,
  settings: NewsClipSettings,
  output: string,
  provider: ResolvedNewsTtsProvider
) {
  const timingOutput = `${output}.timestamps.json`
  try {
    await access(output)
    const timing = await readSpeechTiming(timingOutput)
    // Typecast는 단어 타임스탬프가 자막 기준. 음성만 있고 타이밍 없으면 다시 만든다.
    if (timing || provider.id === "free") return timing
  } catch {
    // Cache miss: synthesize this text and voice setting once.
  }

  // Typecast가 문장 전체의 문맥을 보고 한국어 억양과 호흡을 만들도록 한 번만
  // 요청한다. 쉼표/마침표마다 별도 합성하면 매 구간에서 운율이 초기화되어
  // 한국어 전용 음성도 단어를 끊어 읽는 듯한 억양이 생긴다.
  if (provider.id === "typecast") {
    await synthesizeNewsSpeech(
      text,
      settings.titleVoiceRate,
      output,
      provider,
      timingOutput
    )
    const timing = await readSpeechTiming(timingOutput)
    if (!timing) throw new Error("typecast-failed")
    return timing
  }

  const units = koreanSpeechUnits(text)
  if (!units.length) throw new Error("report-scene-narration-required")
  const chunks: Array<{
    path: string
    duration: number
    pauseAfterSeconds: number
  }> = []
  const words: TypecastSpeechTiming["words"] = []
  const characters: TypecastSpeechTiming["characters"] = []
  let cursor = 0
  for (const [index, unit] of units.entries()) {
    const chunkPath = `${output}.unit-${index + 1}.wav`
    const chunkTimingPath = `${chunkPath}.timestamps.json`
    let timing = await readSpeechTiming(chunkTimingPath)
    const chunkExists = await exists(chunkPath)
    if (!chunkExists) {
      await synthesizeNewsSpeech(
        unit.text,
        settings.titleVoiceRate,
        chunkPath,
        provider,
        chunkTimingPath
      )
      timing = await readSpeechTiming(chunkTimingPath)
    }
    const duration = await mediaDuration(chunkPath)
    const appendTiming = (
      target: TypecastSpeechTiming["words"],
      source: TypecastSpeechTiming["words"]
    ) => {
      for (const segment of scaleSpeechWordsToDuration(
        source,
        duration,
        timing?.audioDuration
      )) {
        target.push({
          ...segment,
          start: roundDuration(segment.start + cursor),
          end: roundDuration(segment.end + cursor),
        })
      }
    }
    appendTiming(words, timing?.words ?? [])
    appendTiming(characters, timing?.characters ?? [])
    chunks.push({
      path: chunkPath,
      duration,
      pauseAfterSeconds: unit.pauseAfterSeconds,
    })
    cursor += duration + unit.pauseAfterSeconds
  }
  await concatPacedSpeech(chunks, output)
  const combinedTiming: TypecastSpeechTiming = {
    audioDuration: roundDuration(cursor),
    words,
    characters,
  }
  await writeFile(timingOutput, JSON.stringify(combinedTiming))
  return combinedTiming
}

async function concatPacedSpeech(
  chunks: Array<{
    path: string
    duration: number
    pauseAfterSeconds: number
  }>,
  output: string
) {
  const filters: string[] = []
  const streams: string[] = []
  chunks.forEach((chunk, index) => {
    const audioLabel = `speech-${index}`
    filters.push(
      `[${index}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${Math.max(0.1, chunk.duration)},asetpts=PTS-STARTPTS[${audioLabel}]`
    )
    streams.push(`[${audioLabel}]`)
    if (chunk.pauseAfterSeconds > 0) {
      const pauseLabel = `pause-${index}`
      filters.push(
        `anullsrc=r=48000:cl=stereo,atrim=duration=${chunk.pauseAfterSeconds},asetpts=PTS-STARTPTS[${pauseLabel}]`
      )
      streams.push(`[${pauseLabel}]`)
    }
  })
  await run(ffmpegBin(), [
    "-y",
    ...chunks.flatMap((chunk) => ["-i", chunk.path]),
    "-filter_complex",
    `${filters.join(";")};${streams.join("")}concat=n=${streams.length}:v=0:a=1[a]`,
    "-map",
    "[a]",
    "-c:a",
    "pcm_s16le",
    "-ar",
    "48000",
    "-ac",
    "2",
    output,
  ])
}

type TimedReportScene = NewsReportScene & {
  start: number
  end: number
  duration: number
  alignment: TypecastSpeechTiming["words"]
  tightVideoPath?: string
}

function speechTextWeight(value: string) {
  const compact = value.normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "")
  return Math.max(1, Array.from(compact).length)
}

/**
 * 한 파트를 한 번에 합성한 단어 타임라인을 장면별 상대 시간으로 나눈다.
 * 보도형은 문장마다 TTS를 새로 시작하지 않아 억양을 유지하면서도 기존
 * 장면별 자막·자료화면 렌더 계약을 그대로 사용할 수 있다.
 */
function timeContinuousTtsScenes(
  scenes: NewsReportScene[],
  words: TypecastSpeechTiming["words"],
  audioDuration: number
) {
  const duration = Math.max(0.1, audioDuration)
  const sceneWeights = scenes.map((scene) => speechTextWeight(scene.narration))
  const totalSceneWeight = sceneWeights.reduce((sum, weight) => sum + weight, 0)

  if (!words.length) {
    let elapsedWeight = 0
    return scenes.map((scene, index) => {
      const start = (duration * elapsedWeight) / totalSceneWeight
      elapsedWeight += sceneWeights[index]!
      const end =
        index === scenes.length - 1
          ? duration
          : (duration * elapsedWeight) / totalSceneWeight
      return {
        ...scene,
        start: roundDuration(start),
        end: roundDuration(end),
        duration: roundDuration(Math.max(0.1, end - start)),
        alignment: [],
      } satisfies TimedReportScene
    })
  }

  const boundaries = continuousSpeechWordBoundaries(
    scenes.map((scene) => scene.narration),
    words
  )

  const sceneTimes = [0]
  for (let index = 1; index < boundaries.length - 1; index += 1) {
    const boundary = boundaries[index]!
    const nextWord = words[boundary]
    const previousWord = words[Math.max(0, boundary - 1)]
    const fallback = (duration * index) / Math.max(1, boundaries.length - 1)
    const candidate = nextWord?.start ?? previousWord?.end ?? fallback
    const previous = sceneTimes.at(-1) ?? 0
    const remainingScenes = boundaries.length - index - 1
    sceneTimes.push(
      Math.max(
        previous + 0.04,
        Math.min(duration - remainingScenes * 0.04, candidate)
      )
    )
  }
  sceneTimes.push(duration)

  return scenes.map((scene, index) => {
    const start = Math.max(0, sceneTimes[index] ?? 0)
    const rawEnd = sceneTimes[index + 1] ?? duration
    const end = Math.max(start + 0.04, Math.min(duration, rawEnd))
    const sceneWords = words
      .slice(boundaries[index], boundaries[index + 1])
      .map((word) => ({
        ...word,
        start: roundDuration(Math.max(0, word.start - start)),
        end: roundDuration(Math.max(0.04, word.end - start)),
      }))
    return {
      ...scene,
      start: roundDuration(start),
      end: roundDuration(end),
      duration: roundDuration(end - start),
      alignment: restoreSpeechSentenceBoundaries(scene.narration, sceneWords),
    } satisfies TimedReportScene
  })
}

async function synthesizeContinuousReportPart({
  scenes,
  settings,
  folder,
  ttsVolume,
  provider,
  part,
}: {
  scenes: NewsReportScene[]
  settings: NewsClipSettings
  folder: string
  ttsVolume: number
  provider: ResolvedNewsTtsProvider
  part: "hook" | "lead" | "body" | "outro"
}) {
  const narration = scenes
    .map((scene) => scene.narration.trim())
    .filter(Boolean)
    .join("\n\n")
  if (!narration) throw new Error("report-scene-narration-required")

  const speechKey = digest({
    narration,
    pacing: NEWS_TTS_PACING_VERSION,
    tts: newsTtsCacheIdentity(provider),
    rate: settings.titleVoiceRate,
    mode: "report-full-tts-v1",
  }).slice(0, 16)
  const speech = path.join(folder, `report-${part}-continuous-${speechKey}.wav`)
  const timing = await synthesizeSpeech(narration, settings, speech, provider)
  const duration = await mediaDuration(speech)
  const alignment = scaleSpeechWordsToDuration(
    timing?.words ?? [],
    duration,
    timing?.audioDuration
  )
  const timedScenes = timeContinuousTtsScenes(scenes, alignment, duration)
  const signature = digest({
    part,
    speech,
    duration,
    ttsVolume,
    // 자료영상 구간·크롭은 음성과 무관하다. 영상만 고쳤을 때 동일한
    // TTS/정규화 오디오를 재사용하도록 장면 화면값은 키에 넣지 않는다.
    concatAudio: "v5-report-full-tts-part",
  })
  const audioRaw = path.join(
    folder,
    `report-${part}-${signature.slice(0, 16)}-raw.m4a`
  )
  const audio = path.join(
    folder,
    `report-${part}-${signature.slice(0, 16)}.m4a`
  )
  if (!(await exists(audioRaw))) {
    await concatAudio([{ path: speech, volume: ttsVolume, duration }], audioRaw)
  }
  if (!(await exists(audio))) {
    await normalizePartAudio(audioRaw, audio, duration)
  }
  return {
    audio,
    signature,
    scenes: timedScenes,
    narrationDuration: roundDuration(duration),
    duration: roundDuration(duration),
  }
}

async function synthesizeReport(
  scenes: NewsReportScene[],
  settings: NewsClipSettings,
  folder: string,
  sources: Map<string, string>,
  primarySourceId: string,
  ttsVolume: number,
  quoteVolume: number,
  provider: ResolvedNewsTtsProvider,
  transcripts: Map<string, TranscriptSegment[]>,
  part: "hook" | "lead" | "body" | "outro" = "body",
  fullTts = false,
  playbackRate = NEWS_SOURCE_PLAYBACK_RATE
) {
  if (!scenes.length) {
    throw new Error("report-scenes-required")
  }
  if (fullTts) {
    return synthesizeContinuousReportPart({
      scenes,
      settings,
      folder,
      ttsVolume,
      provider,
      part,
    })
  }
  // 구간형·요약형 배속은 본문(원본 음성)에만 적용한다.
  const sourceRate =
    part === "body"
      ? normalizeSourcePlaybackRate(playbackRate)
      : NEWS_SOURCE_PLAYBACK_RATE
  const audioFiles: {
    path: string
    volume: number
    duration: number
  }[] = []
  const durations: number[] = []
  const alignments: TypecastSpeechTiming["words"][] = []
  const tightVideoPaths: Array<string | undefined> = []
  for (const [index, scene] of scenes.entries()) {
    if (reportSceneAudioMode(scene) === "original") {
      const source =
        sources.get(scene.sourceId || primarySourceId) ??
        sources.get(primarySourceId)
      if (!source) throw new Error("source-upload-required")
      const key = digest({
        source,
        start: scene.sourceStart,
        end: scene.sourceEnd,
        tighten: "v8-body-source-rate",
        playbackRate: sourceRate,
      }).slice(0, 16)
      const tightened = await tightenQuoteSegment({
        source,
        start: scene.sourceStart,
        end: scene.sourceEnd,
        folder,
        key: `${part}-${index + 1}-${key}`,
        playbackRate: sourceRate,
      })
      audioFiles.push({
        path: tightened.audioPath,
        volume: quoteVolume,
        duration: tightened.duration,
      })
      durations.push(tightened.duration)
      alignments.push(
        quoteTranscriptAlignment(
          scene,
          transcripts.get(scene.sourceId || primarySourceId) ?? []
        ).map((word) => {
          const start = scaleQuoteTimelineSeconds(word.start, sourceRate)
          const end = scaleQuoteTimelineSeconds(word.end, sourceRate)
          return {
            ...word,
            start: roundDuration(Math.min(tightened.duration, start)),
            end: roundDuration(Math.min(tightened.duration, end)),
          }
        })
      )
      tightVideoPaths.push(tightened.videoPath)
      continue
    }

    const narration = scene.narration.trim()
    if (!narration) {
      throw new Error("report-scene-narration-required")
    }
    const key = digest({
      narration,
      pacing: NEWS_TTS_PACING_VERSION,
      tts: newsTtsCacheIdentity(provider),
      rate: settings.titleVoiceRate,
    }).slice(0, 16)
    const audio = path.join(folder, `report-${part}-${index + 1}-${key}.wav`)
    const timing = await synthesizeSpeech(narration, settings, audio, provider)
    const duration = await mediaDuration(audio)
    audioFiles.push({
      path: audio,
      volume: ttsVolume,
      duration,
    })
    durations.push(duration)
    alignments.push(
      restoreSpeechSentenceBoundaries(
        narration,
        scaleSpeechWordsToDuration(
          timing?.words ?? [],
          duration,
          timing?.audioDuration
        )
      )
    )
    tightVideoPaths.push(undefined)
  }

  const signature = digest({
    part,
    audioFiles,
    durations,
    // 파트별 loudnorm 후 길이를 원본에 고정. concat 단계에는 필터 없음.
    concatAudio: "v4-part-loudnorm-lock-duration",
  })
  const audioRaw = path.join(
    folder,
    `report-${part}-${signature.slice(0, 16)}-raw.m4a`
  )
  const audio = path.join(
    folder,
    `report-${part}-${signature.slice(0, 16)}.m4a`
  )
  if (!(await exists(audioRaw))) {
    await concatAudio(audioFiles, audioRaw)
  }
  const rawDuration = durations.reduce((sum, value) => sum + value, 0)
  if (!(await exists(audio))) {
    // loudnorm이 길이를 늘리/줄여도 장면·quote 영상 타임라인은 고정이므로
    // 정규화 후 원본 길이에 맞춰 잘라/패딩한다. 스케일하면 quote 영상과 자막이 어긋난다.
    await normalizePartAudio(audioRaw, audio, rawDuration)
  }
  let cursor = 0
  const timedScenes = scenes.map((scene, index) => {
    const start = cursor
    cursor += durations[index] ?? 0
    const alignment = alignments[index] ?? []
    return {
      ...scene,
      start: roundDuration(start),
      end: roundDuration(cursor),
      duration: roundDuration(durations[index] ?? 0),
      alignment,
      tightVideoPath: tightVideoPaths[index],
    } satisfies TimedReportScene
  })
  return {
    audio,
    signature,
    scenes: timedScenes,
    narrationDuration: roundDuration(cursor),
    duration: roundDuration(cursor),
  }
}

/** 파트 개별 loudnorm. 길이는 targetDuration으로 고정해 영상·자막 타임라인을 지킨다. */
async function normalizePartAudio(
  input: string,
  output: string,
  targetDuration?: number
) {
  const probed =
    typeof targetDuration === "number" && Number.isFinite(targetDuration)
      ? targetDuration
      : await mediaDuration(input)
  const safeDuration = Math.max(0.1, probed)
  const lockDuration = `apad=whole_dur=${safeDuration},atrim=0:${safeDuration},asetpts=PTS-STARTPTS`
  try {
    await run(ffmpegBin(), [
      "-y",
      "-i",
      input,
      "-af",
      `${NEWS_PART_LOUDNORM},${lockDuration}`,
      "-ar",
      "48000",
      "-ac",
      "2",
      "-t",
      String(safeDuration),
      output,
    ])
  } catch {
    // loudnorm이 PTS를 흔들면 볼륨만 복사하고 길이만 고정한다.
    await run(ffmpegBin(), [
      "-y",
      "-i",
      input,
      "-af",
      `volume=1,${lockDuration}`,
      "-ar",
      "48000",
      "-ac",
      "2",
      "-t",
      String(safeDuration),
      output,
    ])
  }
}

async function readSpeechTiming(filePath: string) {
  try {
    const parsed = JSON.parse(await readFile(filePath, "utf8")) as unknown
    if (!parsed || typeof parsed !== "object") return null
    const timing = parsed as Partial<TypecastSpeechTiming>
    if (!Array.isArray(timing.words)) return null
    return timing as TypecastSpeechTiming
  } catch {
    return null
  }
}

/** API 보고 길이와 실제 wav 길이가 다르면 단어 시간을 wav에 맞게 스케일한다. */
function scaleSpeechWordsToDuration(
  words: TypecastSpeechTiming["words"],
  mediaSeconds: number,
  reportedSeconds?: number
) {
  if (!words.length) return []
  const reported =
    typeof reportedSeconds === "number" &&
    Number.isFinite(reportedSeconds) &&
    reportedSeconds > 0.05
      ? reportedSeconds
      : Math.max(
          mediaSeconds,
          ...words.map((word) => (Number.isFinite(word.end) ? word.end : 0))
        )
  const target = Math.max(0.1, mediaSeconds)
  if (reported <= 0.05 || Math.abs(reported - target) < 0.04) {
    return words.map((word) => ({
      ...word,
      start: roundDuration(Math.max(0, Math.min(target, word.start))),
      end: roundDuration(
        Math.max(word.start + 0.04, Math.min(target, word.end))
      ),
    }))
  }
  const scale = target / reported
  return words.map((word) => {
    const start = Math.max(0, word.start * scale)
    const end = Math.max(start + 0.04, word.end * scale)
    return {
      ...word,
      start: roundDuration(Math.min(target, start)),
      end: roundDuration(Math.min(target, end)),
    }
  })
}

async function concatAudio(
  inputs: {
    path: string
    volume: number
    duration: number
  }[],
  output: string
) {
  const inputArgs = inputs.flatMap((input) => ["-i", input.path])
  // loudnorm을 filter_complex에 넣으면 PTS/길이가 깨져 자막·입모양 싱크가 밀린다.
  // 볼륨만 맞추고 장면별 실측 duration으로 잘라 타임라인을 유지한다.
  const normalized = inputs.map((input, index) => {
    return `[${index}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${Math.max(0, Math.min(2, input.volume))},apad,atrim=duration=${Math.max(0.1, input.duration)},asetpts=PTS-STARTPTS[audio${index}]`
  })
  const streams = inputs.map((_, index) => `[audio${index}]`).join("")
  await run(ffmpegBin(), [
    "-y",
    ...inputArgs,
    "-filter_complex",
    `${normalized.join(";")};${streams}concat=n=${inputs.length}:v=0:a=1[a]`,
    "-map",
    "[a]",
    "-c:a",
    "aac",
    "-ar",
    "48000",
    output,
  ])
}

async function extractTitleStill(
  source: string,
  range: IntroStillRange,
  folder: string
) {
  const key = digest({
    renderVersion: NEWS_RENDER_VERSION,
    source,
    range,
  }).slice(0, 16)
  const output = path.join(folder, `title-still-${key}.png`)
  if (await exists(output)) return output
  const seek = introStillTime(range)
  await run(ffmpegBin(), [
    "-y",
    "-ss",
    String(Math.max(0, seek)),
    "-i",
    source,
    "-map",
    "0:v:0",
    "-frames:v",
    "1",
    "-compression_level",
    "6",
    output,
  ])
  return output
}

async function makeTitleVideo(
  settings: NewsClipSettings,
  backgroundImage: string,
  backgroundFit: "cover" | "contain",
  introStillZoom: number,
  introStillX: number,
  introStillY: number,
  introMotion: NewsMediaMotion,
  titleVolume: number,
  assPath: string,
  audioPath: string,
  output: string,
  dimensions: RenderDimensions,
  titleCardDurationSeconds: number
) {
  const background = backgroundImage || publicFile(NEWS_TITLE_BACKGROUND)
  const frame = publicFile(settings.titleFrameImage)
  const backgroundInput = background
    ? ["-loop", "1", "-i", background]
    : [
        "-f",
        "lavfi",
        "-i",
        `color=c=${NEWS_MEDIA_CANVAS_COLOR}:s=${dimensions.width}x${dimensions.height}:r=30`,
      ]
  const frameInput = frame ? ["-loop", "1", "-i", frame] : []
  const audioIndex = frame ? 2 : 1
  const introPlacement = normalizeNewsMediaPlacement({
    fit: backgroundFit,
    zoom: introStillZoom,
    positionX: introStillX,
    positionY: introStillY,
  })
  const useContainFit = introPlacement.fit === "contain"
  const introZoomStart = introPlacement.zoom
  const introFocusX = introPlacement.positionX / 100
  const introFocusY = introPlacement.positionY / 100
  // 이미지의 확대값이 1배를 넘어가도 기본 contain을 유지한다. 여기서
  // cover로 바꾸면 편집 화면보다 기본 크롭이 한 번 더 적용된다.
  const normalizedMotion = normalizeNewsMediaMotion(introMotion, "zoom-in")
  const motionOversample = normalizedMotion === "none" ? 1 : 3
  const motionWidth = dimensions.width * motionOversample
  const motionHeight = dimensions.height * motionOversample
  const mediaWidth = Math.max(2, Math.round(motionWidth * introZoomStart))
  const mediaHeight = Math.max(2, Math.round(motionHeight * introZoomStart))
  const mediaFit = useContainFit ? "decrease" : "increase"
  const positionedBackground = [
    `[0:v]scale=${mediaWidth}:${mediaHeight}:force_original_aspect_ratio=${mediaFit},setsar=1,format=rgba[title-media]`,
    `color=c=${NEWS_MEDIA_CANVAS_FFMPEG_COLOR}:s=${motionWidth}x${motionHeight}:r=30:d=${Math.max(0.1, titleCardDurationSeconds)}[title-canvas]`,
    // 프레임의 투명 창을 crop 경계로 쓰지 않는다. 브라우저와 동일하게
    // 실제 미디어 레이어를 전체 9:16 캔버스 위에서 이동시킨 뒤, 프레임은
    // 아래 frameFilter에서 별도 오버레이한다. 0~100% 밖의 값도 그대로
    // 허용하므로 이미지를 캔버스 바깥까지 밀어 올릴 수 있다.
    `[title-canvas][title-media]overlay=x='${newsMediaOverlayPositionExpression(introPlacement.positionX, "x")}':y='${newsMediaOverlayPositionExpression(introPlacement.positionY, "y")}':format=auto:shortest=1[title-positioned]`,
  ].join(";")
  const motionFilter = buildMediaMotionFilter({
    motion: normalizedMotion,
    targetWidth: dimensions.width,
    targetHeight: dimensions.height,
    durationSeconds: titleCardDurationSeconds,
    inputIsStill: true,
    originX: introFocusX,
    originY: introFocusY,
  })
  const animatedBackground = motionFilter
    ? `[title-positioned]${motionFilter},fps=30,setsar=1[title-bg]`
    : `[title-positioned]fps=30,setsar=1[title-bg]`
  const baseFilter = `${positionedBackground};${animatedBackground}`
  const frameFilter = frame
    ? `;[1:v]scale=${dimensions.width}:${dimensions.height}:force_original_aspect_ratio=decrease,pad=${dimensions.width}:${dimensions.height}:(ow-iw)/2:(oh-ih)/2:color=black@0,format=rgba,setsar=1[title-frame];[title-bg][title-frame]overlay=0:0:format=auto[title-composed]`
    : ""
  const titleInput = frame ? "title-composed" : "title-bg"
  const titleFilter = `${baseFilter}${frameFilter};[${titleInput}]${assFilter(assPath)}[v]`
  await run(ffmpegBin(), [
    "-y",
    ...backgroundInput,
    ...frameInput,
    "-i",
    audioPath,
    "-t",
    String(titleCardDurationSeconds),
    "-filter_complex",
    titleFilter,
    "-map",
    "[v]",
    "-map",
    `${audioIndex}:a`,
    ...newsVideoEncodeArgs(dimensions),
    ...newsAudioEncodeArgs(),
    "-af",
    `volume=${Math.max(0, Math.min(2, titleVolume))},apad`,
    "-shortest",
    output,
  ])
}

async function makeBodyVideo(
  project: NewsClipProject,
  settings: NewsClipSettings,
  sources: Map<string, string>,
  primarySourceId: string,
  reportAudio: string,
  scenes: TimedReportScene[],
  captionsAss: string,
  bodyTitleAss: string,
  bodySourceAss: string,
  output: string,
  dimensions: RenderDimensions,
  requestedBodyDurationSeconds: number
) {
  const narrationDurationSeconds = Math.max(0.1, scenes.at(-1)?.end ?? 0.1)
  // 파트 길이는 요청값·나레이션만 본다. 합본 자막 timeline으로 늘리면
  // intro/body/outro 분리 시 다른 파트 길이가 섞인다.
  const bodyDurationSeconds = Math.max(
    requestedBodyDurationSeconds,
    narrationDurationSeconds
  )
  const endCardDuration = Math.max(
    0,
    bodyDurationSeconds - narrationDurationSeconds
  )
  // 보도형은 TTS·자막 장면 경계를 유지하되, 이어 쓰기로 지정한 화면만
  // 하나의 영상 세그먼트로 만든다. 그래야 원본 재생과 화면 움직임이
  // 문장 경계마다 처음부터 다시 시작되지 않는다.
  const visualScenes =
    project.productionMode === "report"
      ? groupReportVisualContinuationSegments(scenes)
      : scenes
  const sourceInputs = [...sources.entries()]
  const tightClipPaths = visualScenes
    .map((scene) => scene.tightVideoPath)
    .filter((value): value is string => Boolean(value))
  const uniqueTightClips = [...new Set(tightClipPaths)]
  const tightClipIndexes = new Map(
    uniqueTightClips.map((clipPath, index) => [
      clipPath,
      sourceInputs.length + index,
    ])
  )
  const sourceInputIndexes = new Map(
    sourceInputs.map(([sourceId], index) => [sourceId, index])
  )
  const sourceDurations = new Map(
    await Promise.all(
      sourceInputs.map(async ([sourceId, sourceFile]) => {
        return [sourceId, await mediaDuration(sourceFile)] as const
      })
    )
  )
  // 영상은 캔버스 전체(맨 뒤). 프레임이 노출 영역을 결정한다.
  const canvasWidth = dimensions.width
  const canvasHeight = dimensions.height
  const background = publicFile(settings.bodyFrameImage)
  const backgroundIndex = background
    ? sourceInputs.length + uniqueTightClips.length
    : -1
  const reportAudioIndex =
    sourceInputs.length + uniqueTightClips.length + (background ? 1 : 0)
  const silences = project.detectedSilences
  const sceneFilters = visualScenes.map((scene, index) => {
    const sceneSourceId = scene.sourceId || primarySourceId
    const sourceInputIndex =
      sourceInputIndexes.get(sceneSourceId) ??
      sourceInputIndexes.get(primarySourceId) ??
      0
    const sourceDurationSeconds =
      sourceDurations.get(sceneSourceId) ??
      sourceDurations.get(primarySourceId) ??
      0.1
    const duration = Math.max(0.1, scene.duration)
    const renderDuration =
      duration + (index === visualScenes.length - 1 ? endCardDuration : 0)
    const sceneMotion = normalizeNewsMediaMotion(scene.motion)
    // 완성 해상도에서 바로 zoompan을 계산하면 작은 변화가 픽셀 단위로
    // 반올림되어 끊겨 보인다. 모션 장면만 3배 캔버스에서 계산한 뒤
    // 최종 크기로 축소해 서브픽셀 이동을 부드럽게 표현한다.
    const motionOversample = sceneMotion === "none" ? 1 : 3
    const motionWidth = canvasWidth * motionOversample
    const motionHeight = canvasHeight * motionOversample
    const crop = scene.crop ?? project.crop
    const placement = normalizeNewsMediaPlacement({
      fit: scene.fit ?? "cover",
      zoom: crop.zoom,
      positionX: crop.x,
      positionY: crop.y,
    })
    const mediaWidth = Math.max(2, Math.round(motionWidth * placement.zoom))
    const mediaHeight = Math.max(2, Math.round(motionHeight * placement.zoom))
    const mediaFit = placement.fit === "contain" ? "decrease" : "increase"
    const positionX = placement.positionX / 100
    const positionY = placement.positionY / 100
    const motionFilter = buildMediaMotionFilter({
      motion: sceneMotion,
      targetWidth: canvasWidth,
      targetHeight: canvasHeight,
      durationSeconds: renderDuration,
      // source stream is padded to the exact scene duration before placement.
      inputIsStill: false,
      originX: positionX,
      originY: positionY,
    })
    const rawLabel = `scene${index}raw`
    const mediaLabel = `scene${index}media`
    const canvasLabel = `scene${index}canvas`
    const positionedLabel = `scene${index}positioned`
    const rawFinish = `fps=30,tpad=stop_mode=clone:stop_duration=${renderDuration},trim=duration=${renderDuration},setpts=PTS-STARTPTS[${rawLabel}]`
    const positionedFinish = motionFilter
      ? `[${positionedLabel}]${motionFilter},fps=30,format=yuv420p,setsar=1,trim=duration=${renderDuration},setpts=PTS-STARTPTS[scene${index}]`
      : `[${positionedLabel}]fps=30,format=yuv420p,setsar=1,trim=duration=${renderDuration},setpts=PTS-STARTPTS[scene${index}]`
    const placeRawScene = [
      `[${rawLabel}]scale=${mediaWidth}:${mediaHeight}:force_original_aspect_ratio=${mediaFit}:force_divisible_by=2,setsar=1,format=rgba[${mediaLabel}]`,
      `color=c=${NEWS_MEDIA_CANVAS_FFMPEG_COLOR}:s=${motionWidth}x${motionHeight}:r=30:d=${renderDuration}[${canvasLabel}]`,
      `[${canvasLabel}][${mediaLabel}]overlay=x='${newsMediaOverlayPositionExpression(placement.positionX, "x")}':y='${newsMediaOverlayPositionExpression(placement.positionY, "y")}':format=auto:shortest=1[${positionedLabel}]`,
      positionedFinish,
    ].join(";")
    // 본문 원본은 tighten 단계에서 배속 적용. 여기 폴백만 프로젝트 배속을 쓴다.
    const bodySourceRate =
      project.productionMode === "buildup2"
        ? normalizeSourcePlaybackRate(project.sourcePlaybackRate)
        : NEWS_SOURCE_PLAYBACK_RATE
    const speed = `${sourceVideoSetpts(bodySourceRate)},fps=30`
    if (reportSceneVisualMode(scene) === "still") {
      const stillAt = Math.max(
        0,
        Math.min(
          Math.max(0, sourceDurationSeconds - 0.08),
          Number.isFinite(scene.sourceStart) ? scene.sourceStart : 0
        )
      )
      const stillEnd = Math.min(
        sourceDurationSeconds,
        Math.max(stillAt + 0.04, stillAt + 1 / 30)
      )
      return `[${sourceInputIndex}:v]trim=start=${stillAt}:end=${stillEnd},setpts=PTS-STARTPTS,${rawFinish};${placeRawScene}`
    }
    if (reportSceneAudioMode(scene) === "original") {
      const tightIndex = scene.tightVideoPath
        ? tightClipIndexes.get(scene.tightVideoPath)
        : undefined
      if (tightIndex !== undefined) {
        // quote-tighten 단계에서 이미 컷·원배속 적용됨
        return `[${tightIndex}:v]setpts=PTS-STARTPTS,${rawFinish};${placeRawScene}`
      }
      const baseSourceRange = fitSceneSourceRange(
        scene,
        sourceFootageSecondsForOutput(duration, bodySourceRate),
        sourceDurationSeconds
      )
      return `[${sourceInputIndex}:v]trim=start=${baseSourceRange.start}:end=${baseSourceRange.end},setpts=PTS-STARTPTS,${speed},${rawFinish};${placeRawScene}`
    }
    if (project.productionMode === "report") {
      // 보도형의 시간축은 TTS가 고정한다. 사용자가 고른 첫 프레임은
      // 바꾸지 않고, 합친 장면/TTS 길이만큼 종료점만 뒤로 늘린다.
      const originalRange = extendSceneSourceRangeFromStart(
        scene,
        sourceFootageSecondsForOutput(renderDuration),
        sourceDurationSeconds
      )
      return `[${sourceInputIndex}:v]trim=start=${originalRange.start}:end=${originalRange.end},setpts=PTS-STARTPTS,${speed},${rawFinish};${placeRawScene}`
    }
    const footageNeed = sourceFootageSecondsForOutput(renderDuration)
    const baseSourceRange = fitSceneSourceRange(
      scene,
      footageNeed,
      sourceDurationSeconds
    )
    const packed = densifySourceKeeps(
      baseSourceRange.start,
      Math.max(baseSourceRange.end, baseSourceRange.start + footageNeed),
      silences,
      footageNeed,
      sourceDurationSeconds,
      NEWS_SILENCE_CUT_MIN_SECONDS,
      project.transcript
    )
    if (packed.length <= 1) {
      const only = packed[0] ?? baseSourceRange
      return `[${sourceInputIndex}:v]trim=start=${only.start}:end=${only.end},setpts=PTS-STARTPTS,${speed},${rawFinish};${placeRawScene}`
    }
    const pieces = packed.map((keep, pieceIndex) => {
      const label = `s${index}p${pieceIndex}`
      return `[${sourceInputIndex}:v]trim=start=${keep.start}:end=${keep.end},setpts=PTS-STARTPTS,${speed}[${label}]`
    })
    const concatLabels = packed
      .map((_, pieceIndex) => `[s${index}p${pieceIndex}]`)
      .join("")
    return `${pieces.join(";")};${concatLabels}concat=n=${packed.length}:v=1:a=0,${rawFinish};${placeRawScene}`
  })
  const concatInputs = visualScenes
    .map((_, index) => `[scene${index}]`)
    .join("")
  // 프레임은 영상 위에 올린다. 투명 영역으로 뒤 영상이 보인다.
  const frameOverlayFilters = background
    ? [
        `[${backgroundIndex}:v]scale=${canvasWidth}:${canvasHeight}:force_original_aspect_ratio=decrease,pad=${canvasWidth}:${canvasHeight}:(ow-iw)/2:(oh-ih)/2:color=black@0,format=rgba,setsar=1[frame]`,
        `[clip][frame]overlay=0:0:format=auto[framed]`,
      ]
    : [`[clip]format=yuv420p[framed]`]
  const filter = [
    ...sceneFilters,
    `${concatInputs}concat=n=${visualScenes.length}:v=1:a=0[clip]`,
    ...frameOverlayFilters,
    `[framed]${assFilter(bodyTitleAss)},${assFilter(captionsAss)},${assFilter(bodySourceAss)}[vout]`,
    `[${reportAudioIndex}:a]apad,atrim=duration=${bodyDurationSeconds},alimiter=limit=0.95[aout]`,
  ].join(";")
  await run(ffmpegBin(), [
    "-y",
    ...sourceInputs.flatMap(([, sourceFile]) => ["-i", sourceFile]),
    ...uniqueTightClips.flatMap((clipPath) => ["-i", clipPath]),
    ...(background ? ["-loop", "1", "-i", background] : []),
    "-i",
    reportAudio,
    "-filter_complex",
    filter,
    "-map",
    "[vout]",
    "-map",
    "[aout]",
    ...newsVideoEncodeArgs(dimensions),
    ...newsAudioEncodeArgs(),
    "-t",
    String(bodyDurationSeconds),
    "-shortest",
    output,
  ])
}

type RenderDimensions = {
  width: number
  height: number
  scale: number
  preset: string
}

async function applyFinalPlaybackRate(
  input: string,
  output: string,
  rate: number,
  dimensions: RenderDimensions
) {
  const safeRate = normalizeFinalPlaybackRate(rate)
  await run(ffmpegBin(), [
    "-y",
    "-i",
    input,
    "-filter_complex",
    `[0:v]setpts=PTS/${safeRate},fps=30[v];[0:a]atempo=${safeRate}[a]`,
    "-map",
    "[v]",
    "-map",
    "[a]",
    ...newsVideoEncodeArgs(dimensions),
    ...newsAudioEncodeArgs(),
    "-movflags",
    "+faststart",
    "-shortest",
    output,
  ])
}

async function applyBgm(
  project: NewsClipProject,
  settings: NewsClipSettings,
  input: string,
  output: string,
  durationSeconds: number
) {
  const bgm = project.bgmEnabled ? publicFile(settings.bgmFile) : ""
  if (!bgm) {
    await copyFile(input, output)
    return
  }
  const fadeOutStart = Math.max(0, durationSeconds - 0.5)
  await run(ffmpegBin(), [
    "-y",
    "-i",
    input,
    "-stream_loop",
    "-1",
    "-i",
    bgm,
    "-filter_complex",
    `[1:a]volume=${project.bgmVolume},afade=t=in:st=0:d=0.4,afade=t=out:st=${fadeOutStart}:d=0.5[bgm];[0:a][bgm]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[a]`,
    "-map",
    "0:v",
    "-map",
    "[a]",
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-shortest",
    output,
  ])
}

function subtitlesToSrt(cues: SubtitleCue[]) {
  return cues
    .map(
      (cue, index) =>
        `${index + 1}\n${srtTime(cue.start)} --> ${srtTime(cue.end)}\n${cue.text}\n`
    )
    .join("\n")
}

function titleAssText(
  title: string,
  duration: number,
  settings: NewsClipSettings
) {
  const layout = settings.titleCardText
  const [firstLine, secondLine] = splitIntroTitleLines(title, layout)
  const firstMetrics = titleLineRenderMetrics(firstLine, layout, 0.35)
  const secondLayout = {
    ...layout,
    fontSize: settings.titleCardSecondFontSize,
  }
  const secondMetrics = titleLineRenderMetrics(secondLine, secondLayout, 0.35)
  const anchor = textAnchor(layout, settings.safeMarginPercent)
  const secondY =
    layout.y +
    Math.round(
      firstMetrics.fontSize * (settings.titleCardLineHeightPercent / 100)
    )
  const events = [
    assSingleLineEvent(
      firstLine,
      duration,
      layout,
      firstMetrics.fontSize,
      firstMetrics.scaleX,
      settings.titleCardColor,
      anchor.x,
      layout.y,
      anchor.alignment
    ),
    secondLine
      ? assSingleLineEvent(
          secondLine,
          duration,
          layout,
          secondMetrics.fontSize,
          secondMetrics.scaleX,
          settings.titleCardSecondColor,
          anchor.x,
          secondY,
          anchor.alignment
        )
      : "",
  ]
    .filter(Boolean)
    .join("\n")
  return assSingleLineDocument(
    assFontFamily(settings.fontFamily, layout.fontWeight),
    firstMetrics.fontSize,
    events
  )
}

function bodyTitleAssText(
  title: string,
  duration: number,
  settings: NewsClipSettings
) {
  const layout = settings.bodyTitleText
  const bodyTitle = title.replace(/\s+/g, " ").trim()
  const metrics = titleLineRenderMetrics(bodyTitle, layout, 0.35)
  const anchor = textAnchor(layout, settings.safeMarginPercent)
  const event = assSingleLineEvent(
    bodyTitle,
    duration,
    layout,
    metrics.fontSize,
    metrics.scaleX,
    settings.bodyTitleColor,
    anchor.x,
    layout.y,
    anchor.alignment
  )
  return assSingleLineDocument(
    assFontFamily(settings.fontFamily, layout.fontWeight),
    metrics.fontSize,
    event
  )
}

function bodySourceAssText(
  sourceCredit: string,
  duration: number,
  settings: NewsClipSettings
) {
  const layout = settings.bodySourceText
  const text = sourceCredit.replace(/\s+/g, " ").trim()
  if (!text) {
    return assSingleLineDocument(
      assFontFamily(settings.fontFamily, layout.fontWeight),
      layout.fontSize,
      ""
    )
  }
  const metrics = titleLineRenderMetrics(text, layout, 0.35)
  const anchor = textAnchor(layout, settings.safeMarginPercent)
  const event = assSingleLineEvent(
    text,
    duration,
    layout,
    metrics.fontSize,
    metrics.scaleX,
    settings.sourceColor,
    anchor.x,
    layout.y,
    anchor.alignment
  )
  return assSingleLineDocument(
    assFontFamily(settings.fontFamily, layout.fontWeight),
    metrics.fontSize,
    event
  )
}

function bodySourceAssTextForScenes(
  scenes: TimedReportScene[],
  sourceCredit: string,
  settings: NewsClipSettings
) {
  const layout = settings.bodySourceText
  const anchor = textAnchor(layout, settings.safeMarginPercent)
  const text = sourceCredit.replace(/\s+/g, " ").trim()
  if (!text) {
    return assSingleLineDocument(
      assFontFamily(settings.fontFamily, layout.fontWeight),
      layout.fontSize,
      ""
    )
  }
  const events = scenes
    .map((scene) => {
      const metrics = titleLineRenderMetrics(text, layout, 0.35)
      return assSingleLineTimedEvent(
        text,
        scene.start,
        scene.end,
        layout,
        metrics.fontSize,
        metrics.scaleX,
        settings.sourceColor,
        anchor.x,
        layout.y,
        anchor.alignment
      )
    })
    .filter(Boolean)
    .join("\n")
  return assSingleLineDocument(
    assFontFamily(settings.fontFamily, layout.fontWeight),
    layout.fontSize,
    events
  )
}

function assSingleLineDocument(
  fontFamily: string,
  fontSize: number,
  events: string
) {
  return `[Script Info]\nScriptType: v4.00+\nPlayResX: 1080\nPlayResY: 1920\nWrapStyle: 2\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: SingleLine,${fontFamily},${fontSize},&H00FFFFFF,&H000000FF,&HFF101010,&HFF000000,0,0,0,0,100,100,0,0,1,0,0,8,0,0,0,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n${events}\n`
}

function assSingleLineEvent(
  text: string,
  duration: number,
  layout: NewsClipSettings["titleCardText"],
  fontSize: number,
  scaleX: number,
  color: string,
  x: number,
  y: number,
  alignment: number
) {
  return assSingleLineTimedEvent(
    text,
    0,
    duration,
    layout,
    fontSize,
    scaleX,
    color,
    x,
    y,
    alignment
  )
}

function assSingleLineTimedEvent(
  text: string,
  start: number,
  end: number,
  layout: NewsClipSettings["titleCardText"],
  fontSize: number,
  scaleX: number,
  color: string,
  x: number,
  y: number,
  alignment: number
) {
  return `Dialogue: 0,${assTime(start)},${assTime(Math.max(start + 0.04, end))},SingleLine,,0,0,0,,{\\an${alignment}\\pos(${x},${y})\\q2\\bord0\\shad0\\fs${fontSize}\\fscx${Math.round(scaleX * 100)}\\fsp${layout.letterSpacing}\\b${layout.fontWeight}\\c${hexToAss(color)}}${assText(text)}`
}

function textAnchor(
  layout: NewsClipSettings["titleCardText"],
  safeMarginPercent: number
) {
  const box = resolveTextBox(layout, safeMarginPercent)
  if (layout.alignment === "left") {
    return { x: Math.round(box.x), alignment: 7 }
  }
  if (layout.alignment === "right") {
    return { x: Math.round(box.x + box.width), alignment: 9 }
  }
  return { x: Math.round(box.x + box.width / 2), alignment: 8 }
}

function subtitlesToAss(cues: SubtitleCue[], settings: NewsClipSettings) {
  const layout = settings.bodySubtitleText
  const primary = hexToAss(settings.subtitleColor)
  const highlight =
    settings.emphasisColor === "#5ee28b" ? "&H008BE25E&" : "&H004DD8FF&"
  const anchor = textAnchor(layout, settings.safeMarginPercent)
  const events = cues
    .map((cue) => {
      let text = assText(cue.text.trim())
      for (const word of cue.emphasis) {
        const escapedWord = assText(word)
        if (!escapedWord) continue
        text = text.replaceAll(
          escapedWord,
          `{\\c${highlight}}${escapedWord}{\\c${primary}}`
        )
      }
      return `Dialogue: 0,${assTime(cue.start)},${assTime(cue.end)},Subtitle,,0,0,0,,{\\an${anchor.alignment}\\pos(${anchor.x},${layout.y})\\q2\\bord0\\shad0\\b${layout.fontWeight}\\c${primary}}${text}`
    })
    .join("\n")
  const { left, right } = textMargins(layout, settings.safeMarginPercent)
  return `[Script Info]\nScriptType: v4.00+\nPlayResX: 1080\nPlayResY: 1920\nWrapStyle: 2\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Subtitle,${assFontFamily(settings.fontFamily, layout.fontWeight)},${layout.fontSize},${primary},&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,${layout.letterSpacing},0,1,0,0,${assAlignment(layout.alignment)},${left},${right},${layout.y},1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n${events}\n`
}

function assFontFamily(
  family: NewsClipSettings["fontFamily"],
  weight: NewsClipSettings["titleCardText"]["fontWeight"]
) {
  if (family === "Black Han Sans") return family
  if (weight >= 900) return "Pretendard Black"
  if (weight >= 800) return "Pretendard ExtraBold"
  if (weight >= 700) return "Pretendard Bold"
  if (weight >= 600) return "Pretendard SemiBold"
  if (weight >= 500) return "Pretendard Medium"
  return "Pretendard"
}

function textMargins(
  layout: NewsClipSettings["titleCardText"],
  safeMarginPercent: number
) {
  const box = resolveTextBox(layout, safeMarginPercent)
  return {
    left: Math.round(box.x),
    right: Math.max(0, Math.round(1080 - box.x - box.width)),
  }
}

function assAlignment(value: NewsClipSettings["titleCardText"]["alignment"]) {
  return value === "left" ? 7 : value === "right" ? 9 : 8
}

function hexToAss(value: string) {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value)
  return match
    ? `&H00${match[3].toUpperCase()}${match[2].toUpperCase()}${match[1].toUpperCase()}`
    : "&H00FFFFFF"
}

function assText(value: string) {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/{/g, "\\{")
    .replace(/\r?\n/g, "\\N")
}

function assTime(value: number) {
  const centis = Math.max(0, Math.round(value * 100))
  const hours = Math.floor(centis / 360_000)
  const minutes = Math.floor((centis % 360_000) / 6_000)
  const seconds = Math.floor((centis % 6_000) / 100)
  return `${hours}:${pad(minutes)}:${pad(seconds)}.${String(centis % 100).padStart(2, "0")}`
}

function manifestOf(
  project: NewsClipProject,
  sources: Map<string, NewsSource>,
  dimensions: RenderDimensions
) {
  const candidate = project.candidates.find(
    (item) => item.id === project.selectedCandidateId
  )
  return {
    projectType: "news_clip",
    originalUrl: project.source
      ? (sources.get(project.source.id)?.originalUrl ??
        project.source.originalUrl)
      : "",
    sources: [...sources.values()].map((source) => ({
      id: source.id,
      role: source.id === project.source?.id ? "primary" : "supporting",
      title: source.title,
      channel: source.channel,
      originalUrl: source.originalUrl,
      mediaType: source.mediaType ?? "video",
      provider: source.provider ?? "",
      pageUrl: source.pageUrl ?? source.originalUrl,
      creator: source.creator ?? "",
      licenseName: source.licenseName ?? "",
      licenseUrl: source.licenseUrl ?? "",
      attribution: source.attribution ?? "",
      relevanceScore: source.searchMetrics?.relevanceScore ?? null,
      relevanceReason: source.searchMetrics?.relevanceReason ?? "",
    })),
    sourceTimecode: candidate
      ? { start: candidate.sourceStart, end: candidate.sourceEnd }
      : null,
    removedRanges: project.removedRanges,
    candidateScores: candidate?.scores ?? null,
    candidateReason: candidate?.reason ?? "",
    title: project.title,
    sourceCredit: projectSourceCreditText(project.sourceCredit),
    reportScript: project.reportScript,
    reportScenes: project.reportScenes.map((scene) => ({
      part: scene.part,
      audioMode: reportSceneAudioMode(scene),
      visualMode: reportSceneVisualMode(scene),
      visual: scene.visual,
      narration: scene.narration,
      sourceId: scene.sourceId || project.source?.id || "",
      sourceUrl:
        sources.get(scene.sourceId || project.source?.id || "")?.originalUrl ??
        "",
      sourceTimecode: { start: scene.sourceStart, end: scene.sourceEnd },
      continuePreviousVisual: scene.continuePreviousVisual === true,
    })),
    output: {
      width: dimensions.width,
      height: dimensions.height,
      video: "H.264",
      audio: "AAC",
    },
  }
}

function publicFile(value: string) {
  if (!value.startsWith("/news-clips/")) return ""
  const resolved = path.resolve(process.cwd(), "public", value.slice(1))
  const root = path.resolve(process.cwd(), "public", "news-clips")
  return resolved.startsWith(`${root}${path.sep}`) ? resolved : ""
}

function filterPath(value: string) {
  return `'${value.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'")}'`
}

function assFilter(assPath: string) {
  const fonts = path.resolve(process.cwd(), "public", "fonts")
  return `subtitles=${filterPath(assPath)}:fontsdir=${filterPath(fonts)}`
}

function assAlphaFilter(assPath: string) {
  return `${assFilter(assPath)}:alpha=1`
}

function srtTime(value: number) {
  const millis = Math.max(0, Math.round(value * 1000))
  const hours = Math.floor(millis / 3_600_000)
  const minutes = Math.floor((millis % 3_600_000) / 60_000)
  const seconds = Math.floor((millis % 60_000) / 1000)
  const remainder = millis % 1000
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)},${String(remainder).padStart(3, "0")}`
}

function pad(value: number) {
  return String(value).padStart(2, "0")
}

function run(bin: string, args: string[]) {
  return runWithRetry(bin, args, 2)
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>
) {
  if (!items.length) return
  let nextIndex = 0
  let failed = false
  let failure: unknown
  const workerCount = Math.min(
    items.length,
    Math.max(1, Math.floor(concurrency))
  )
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        if (failed) return
        const index = nextIndex
        nextIndex += 1
        if (index >= items.length) return
        try {
          await worker(items[index]!, index)
        } catch (error) {
          if (!failed) {
            failed = true
            failure = error
          }
          return
        }
      }
    })
  )
  if (failed) throw failure
}

async function runWithRetry(bin: string, args: string[], attempts: number) {
  let lastError: unknown = new Error("ffmpeg-failed")
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await runOnce(bin, args)
      return
    } catch (error) {
      lastError = error
      if (attempt < attempts) {
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
    }
  }
  throw lastError
}

async function runOnce(bin: string, args: string[]) {
  const output = args.at(-1) ?? ""
  const extension = output !== "-" ? path.extname(output) : ""
  const atomicOutput = extension
    ? `${output.slice(0, -extension.length)}.render-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${extension}`
    : output
  const atomicArgs = extension ? [...args.slice(0, -1), atomicOutput] : args
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(bin, atomicArgs, {
        stdio: ["ignore", "ignore", "pipe"],
      })
      let stderr = ""
      child.stderr.on("data", (chunk: Buffer) => {
        stderr = `${stderr}${chunk.toString()}`.slice(-12_000)
      })
      child.on("error", () => reject(new Error("ffmpeg-failed")))
      child.on("exit", (code) => {
        if (code === 0) {
          resolve()
          return
        }
        console.error(`FFmpeg failed for ${output}\n${stderr.slice(-4_000)}`)
        reject(new Error("ffmpeg-failed"))
      })
    })
    if (extension) await rename(atomicOutput, output)
  } catch (error) {
    if (extension)
      await rm(atomicOutput, { force: true }).catch(() => undefined)
    throw error
  }
}

type MediaDurationCacheEntry = {
  size: number
  mtimeMs: number
  result: Promise<number>
}

const MEDIA_DURATION_CACHE_LIMIT = 256
const mediaDurationCache = new Map<string, MediaDurationCacheEntry>()

async function mediaDuration(input: string) {
  const file = await stat(input)
  const cached = mediaDurationCache.get(input)
  if (cached && cached.size === file.size && cached.mtimeMs === file.mtimeMs) {
    // 최근 사용한 항목을 뒤로 보내 간단한 LRU로 유지한다.
    mediaDurationCache.delete(input)
    mediaDurationCache.set(input, cached)
    return cached.result
  }
  const result = probeMediaDuration(input)
  const entry = { size: file.size, mtimeMs: file.mtimeMs, result }
  mediaDurationCache.set(input, entry)
  while (mediaDurationCache.size > MEDIA_DURATION_CACHE_LIMIT) {
    const oldest = mediaDurationCache.keys().next().value
    if (typeof oldest !== "string") break
    mediaDurationCache.delete(oldest)
  }
  try {
    return await result
  } catch (error) {
    if (mediaDurationCache.get(input) === entry) {
      mediaDurationCache.delete(input)
    }
    throw error
  }
}

function probeMediaDuration(input: string) {
  return new Promise<number>((resolve, reject) => {
    const child = spawn(
      ffmpegBin(),
      ["-nostdin", "-hide_banner", "-i", input],
      { stdio: ["ignore", "ignore", "pipe"] }
    )
    let stderr = ""
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.on("error", () => reject(new Error("ffmpeg-failed")))
    child.on("exit", () => {
      const match = stderr.match(
        /Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/
      )
      if (!match) {
        reject(new Error("ffmpeg-failed"))
        return
      }
      const duration =
        Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
      if (!Number.isFinite(duration) || duration <= 0) {
        reject(new Error("ffmpeg-failed"))
        return
      }
      resolve(roundDuration(duration))
    })
  })
}

function roundDuration(value: number) {
  return Math.round(value * 1000) / 1000
}

function fitSceneSourceRange(
  scene: NewsReportScene,
  sceneDuration: number,
  sourceDuration: number
) {
  const maximumStart = Math.max(0, sourceDuration - 0.1)
  const originalStart = Math.max(
    0,
    Math.min(
      maximumStart,
      Number.isFinite(scene.sourceStart) ? scene.sourceStart : 0
    )
  )
  const originalEnd = Math.max(
    originalStart + 0.1,
    Math.min(
      sourceDuration,
      Number.isFinite(scene.sourceEnd) ? scene.sourceEnd : originalStart + 0.5
    )
  )
  if (reportSceneAudioMode(scene) === "original") {
    return {
      start: roundDuration(originalStart),
      end: roundDuration(originalEnd),
    }
  }

  const targetDuration = Math.min(sourceDuration, Math.max(0.5, sceneDuration))
  const center = originalStart + (originalEnd - originalStart) / 2
  const start = Math.max(
    0,
    Math.min(sourceDuration - targetDuration, center - targetDuration / 2)
  )
  return {
    start: roundDuration(start),
    end: roundDuration(Math.min(sourceDuration, start + targetDuration)),
  }
}

type RenderCache = {
  introVideoSignature?: string
  titleVideoSignature?: string
  hookVideoSignature?: string
  leadVideoSignature?: string
  bodyVideoSignature?: string
  outroVideoSignature?: string
  joinedSignature?: string
  outputSignature?: string
}

async function readRenderCache(value: string): Promise<RenderCache> {
  try {
    return JSON.parse(await readFile(value, "utf8")) as RenderCache
  } catch {
    return {}
  }
}

async function writeRenderCache(value: string, cache: RenderCache) {
  await writeFile(value, `${JSON.stringify(cache, null, 2)}\n`)
}

async function exists(value: string) {
  try {
    await access(value)
    return true
  } catch {
    return false
  }
}

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}
