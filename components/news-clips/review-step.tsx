"use client"

import {
  type CSSProperties,
  type ChangeEvent,
  type RefObject,
  type VideoHTMLAttributes,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"

import { Button, Card, Modal, Switch } from "@heroui/react"
import {
  ChevronDown,
  FileUp,
  Pause,
  Play,
  RotateCcw,
  Square,
} from "lucide-react"
import { NewsFramePreview } from "@/components/news-clips/frame-preview"
import { SegmentedTabs } from "@/components/news-clips/segmented-tabs"
import { HistorySaveButton } from "@/components/news-clips/history-save-button"
import {
  stepBodyClassName,
  stepHeaderActionButtonClassName,
  stepHeaderActionsClassName,
  stepHeaderClassName,
  stepHeaderContentClassName,
  type WorkspaceHistorySaveProps,
  workspacePageContentClassName,
} from "@/components/news-clips/step-action-bar"
import {
  operationProgressPercent,
  startNewsTaskProgressPolling,
  type NewsOperationProgressMap,
  type UpdateNewsOperationProgress,
} from "@/components/news-clips/task-progress"
import {
  LoadingButtonLabel,
  busyMatches,
  buttonBusyDisabled,
} from "@/components/news-clips/loading-button-label"
import { introStillTime, selectIntroStillRange } from "@/lib/news-clips/intro"
import {
  NEWS_SOURCE_PLAYBACK_RATE,
  SOURCE_PLAYBACK_RATES,
  normalizeSourcePlaybackRate,
} from "@/lib/news-clips/playback"
import { newsRenderSettingsKey } from "@/lib/news-clips/render-key"
import {
  NEWS_MEDIA_MOTION_OPTIONS,
  NEWS_MEDIA_POSITION_CENTER,
  NEWS_MEDIA_POSITION_MAX,
  NEWS_MEDIA_POSITION_MIN,
  NEWS_MEDIA_ZOOM_MAX,
  NEWS_MEDIA_ZOOM_MIN,
  newsMediaPlacementPercent,
  newsMediaMotionAmount,
  normalizeNewsMediaMotion,
} from "@/lib/news-clips/video-fit"
import {
  FINAL_PLAYBACK_RATES,
  normalizeFinalPlaybackRate,
} from "@/lib/news-clips/final-playback"
import {
  buildBuildup2Scenes,
  buildup2HighlightBounds,
  withBuildupColdOpen,
} from "@/lib/news-clips/buildup"
import {
  buildupHookDuration,
  buildupHookScenes,
  buildCaptionHookSelection,
  isCaptionHookDurationValid,
  removeBuildupHookScenes,
  replaceCaptionHookSubtitles,
} from "@/lib/news-clips/caption-hook"
import {
  activeManualBodyCuts,
  applyBuildupBodyCuts,
  remapSubtitlesAfterBodyCut,
  restoreSubtitlesAfterBodyRestore,
  sourceRangeOverlapsManualCut,
} from "@/lib/news-clips/body-cuts"
import { angleHasLockedRange } from "@/lib/news-clips/angles"
import {
  prepareRenderProject,
  rebuildSubtitlesAfterSceneEdit,
} from "@/lib/news-clips/prepare-render-project"
import { preservePreviewSubtitleEdits } from "@/lib/news-clips/preview-subtitles"
import { sceneAudioTimingChanged } from "@/lib/news-clips/scene-edit"
import { tightenLockedSourceRangeToSpeech } from "@/lib/news-clips/speech-bounds"
import {
  subtitleCueDeletionSourceRange,
  subtitleCueSourceRange,
} from "@/lib/news-clips/subtitle-source-range"
import {
  assembleReportPartScenes,
  newsOptionalPartEnabled,
  partitionSubtitlesByPart,
  removeTrailingCtaFromLead,
  reportScenePart,
  splitScenesByClipPart,
  syncReportSubtitleEdit,
  syncSceneNarrationFromSubtitles,
} from "@/lib/news-clips/clip-parts"
import {
  NEWS_TOTAL_GAP_SECONDS,
  appendEndCtaScenes,
  buildReportScenes,
  ensureReportEndCta,
  estimateReportScenesDuration,
  isEndCtaScene,
  reportSceneAudioMode,
  reportSceneVisualMode,
  reportScriptFromScenes,
  reportVisualContinuationAnchor,
  shortBreathReviewTranscript,
  splitEndCtaFromScript,
} from "@/lib/news-clips/report"
import {
  projectSourceCreditText,
  sourceCreditInputText,
} from "@/lib/news-clips/source-credit"
import {
  canMergeSubtitleCueWithNext,
  canUndoSubtitleCueMerge,
  fitTitleToLineLayouts,
  mergeSubtitleCueWithNext,
  resetEditedSubtitleCue,
  splitIntroTitleLines,
  subtitleCharacterCount,
  subtitleLineCharacterLimit,
  titleLineCharacterLimit,
  titleLineFits,
  undoSubtitleCueMerge,
  updateEditedSubtitleCue,
} from "@/lib/news-clips/text-layout"
import {
  canUndoTranscriptSegmentMerge,
  clearLegacyAutomaticCaptionBoundaries,
  mergeTranscriptSegmentWithNext,
  transcriptRangeIsReviewed,
  undoTranscriptSegmentMerge,
  updateTranscriptSegmentText,
} from "@/lib/news-clips/transcript"
import {
  inKoreaUploadWindow,
  nextKoreaUploadSlot,
  scheduleForUpload,
} from "@/lib/youtube-metadata"
import type {
  CropPosition,
  NewsClipProject,
  NewsClipSettings,
  NewsClipStep,
  NewsMediaFit,
  NewsMediaMotion,
  NewsOptionalPart,
  NewsPreviewPart,
  NewsReportScene,
  NewsSource,
  TranscriptSegment,
} from "@/lib/news-clips/types"
import { NEWS_TTS_VOICES, newsTtsVoiceById } from "@/lib/news-clips/voices"

const field =
  "w-full rounded-xl border border-separator bg-background px-3 py-2.5 text-sm outline-none focus:border-foreground/40"
const cardTitleClass = "text-base font-semibold leading-6"
const cardDescriptionClass = "mt-1 text-sm leading-5 text-muted"
const sectionHeaderClass = "flex min-h-10 items-center justify-between gap-4"
const sectionTitleClass = "text-base font-semibold leading-6"

function splitSubtitleLines(value: string): [string, string] {
  const lines = value.replace(/\r\n/g, "\n").split("\n")
  return [lines[0] ?? "", lines.slice(1).join(" ").trim()]
}

function commitSubtitleLines(first: string, second: string) {
  const normalizedFirst = first.replace(/\s+/g, " ").trim()
  const normalizedSecond = second.replace(/\s+/g, " ").trim()
  return [normalizedFirst, normalizedSecond].filter(Boolean).join("\n")
}

type ReviewMode = Exclude<NewsClipStep, "issue" | "source" | "angles">
type EditorTab = "script" | "captions" | "scenes" | "media"
type CompositionPane = NewsPreviewPart

type SceneLayoutDraft = {
  crop: CropPosition
  fit: NewsMediaFit
  sourceStart: number
  sourceEnd: number
  motion: NewsMediaMotion
}

/** 파일 첨부 전 구간 화면 — 초기화 시 이 상태로 되돌린다. */
type SceneVisualBaseline = {
  sourceId?: string
  visual: NewsReportScene["visual"]
  visualMode?: NewsReportScene["visualMode"]
  sourceStart: number
  sourceEnd: number
  crop?: CropPosition
  fit?: NewsMediaFit
  motion?: NewsMediaMotion
}

type IntroLayoutDraft = {
  introStillTimeSeconds: number | null
  introStillFit: NewsMediaFit
  introStillZoom: number
  introStillX: number
  introStillY: number
  introMotion: NewsMediaMotion
}

type ManualHookRangeDraft = {
  key: string
  start: number
  end: number
}

/** 파일 첨부 전 인트로 화면 — 초기화 시 이 상태로 되돌린다. */
type IntroVisualBaseline = {
  introSourceId: string
  layout: IntroLayoutDraft
}

type VisualUploadTarget = { type: "intro" } | { type: "scene"; sceneId: string }

/** 인트로·본문·마무리가 같은 미디어 좌표 계약을 쓴다. */
const POSITION_SLIDER_MIN = NEWS_MEDIA_POSITION_MIN
const POSITION_SLIDER_MAX = NEWS_MEDIA_POSITION_MAX
const POSITION_SLIDER_CENTER = NEWS_MEDIA_POSITION_CENTER

/** 확대 슬라이더: 중앙(1)이 1:1, 축소·확대 각 200%(1/3~3배). */
const ZOOM_SLIDER_MIN = NEWS_MEDIA_ZOOM_MIN
const ZOOM_SLIDER_MAX = NEWS_MEDIA_ZOOM_MAX
const ZOOM_SLIDER_CENTER = 1

const HOOK_MIN_DURATION_SECONDS = 0.8
const HOOK_MAX_DURATION_SECONDS = 7

/** 사용자 첨부·공개 자료 화면의 기본 구도(1:1). */
const NEUTRAL_SCENE_CROP: CropPosition = {
  x: POSITION_SLIDER_CENTER,
  y: POSITION_SLIDER_CENTER,
  zoom: ZOOM_SLIDER_CENTER,
  faceTracking: false,
}

/** 원본 푸티지로 되돌릴 때 쓰는 기본 구도(1:1). */
const DEFAULT_SOURCE_SCENE_CROP: CropPosition = {
  x: POSITION_SLIDER_CENTER,
  y: POSITION_SLIDER_CENTER,
  zoom: ZOOM_SLIDER_CENTER,
  faceTracking: false,
}

function previewFootageZoom(_scene: NewsReportScene | undefined, zoom: number) {
  // 슬라이더 중앙(1:1)을 기준으로 축소·확대를 그대로 반영한다.
  return Math.max(ZOOM_SLIDER_MIN, Math.min(ZOOM_SLIDER_MAX, zoom))
}

function narrationFromScenes(scenes: NewsReportScene[]) {
  return reportScriptFromScenes(scenes)
}

function partScriptTexts(project: NewsClipProject) {
  const parts = splitScenesByClipPart(
    project.reportScenes,
    project.productionMode
  )
  const scriptParts = splitEndCtaFromScript(project.reportScript)
  const sceneLead = narrationFromScenes(parts.lead)
  const sceneBody = narrationFromScenes(parts.body)
  const sceneOutro = parts.outro
    // 이미 마무리로 분류된 장면은 입력 전체가 확정값이다. 마지막 질문·댓글
    // 문장만 다시 추출하면 사용자가 앞에 추가한 문장이 화면에서 사라진다.
    .map((scene) => scene.narration.trim())
    .filter(Boolean)
    .join("\n")
  if (project.productionMode === "buildup2") {
    return {
      lead:
        removeTrailingCtaFromLead(sceneLead, sceneOutro) ||
        removeTrailingCtaFromLead(scriptParts.body, sceneOutro),
      body: "",
      outro: sceneOutro || scriptParts.cta,
    }
  }
  return {
    lead: sceneLead,
    body: sceneBody,
    // 전체 대본의 마지막 질문·댓글 문장을 다시 고르면 본문에 넣은 문장이
    // 마무리 칸으로 넘어간다. 저장된 마무리 장면만 보여 준다.
    outro: sceneOutro,
  }
}

function reportSourceBounds(project: NewsClipProject) {
  const candidate = project.candidates.find(
    (item) => item.id === project.selectedCandidateId
  )
  if (
    candidate &&
    Number.isFinite(candidate.sourceEnd) &&
    candidate.sourceEnd > candidate.sourceStart
  ) {
    return { start: candidate.sourceStart, end: candidate.sourceEnd }
  }
  const duration = project.source?.durationSeconds ?? 0
  return { start: 0, end: duration > 0.5 ? duration : 12 }
}

function composePartScripts(
  productionMode: NewsClipProject["productionMode"],
  lead: string,
  body: string,
  outro: string
) {
  const main =
    productionMode === "buildup2"
      ? lead.trim()
      : [lead.trim(), body.trim()].filter(Boolean).join("\n")
  const cta = outro.trim()
  if (!cta) return main
  if (!main) return cta
  return `${main}\n${cta}`
}

function sameScriptText(left: string, right: string) {
  // 저장 과정에서 대본이 장면별로 다시 조립되면 문단 빈 줄은 한 줄로
  // 정규화된다. TTS 내용이 같은데 줄바꿈 차이만으로 계속 `저장 전`으로
  // 남지 않도록 실제 발화 문자열을 기준으로 비교한다.
  const normalize = (value: string) => value.replace(/\s+/g, " ").trim()
  return normalize(left) === normalize(right)
}

function syncNarrationFromSubtitleEdit(
  project: NewsClipProject,
  subtitles: NewsClipProject["subtitles"],
  affectedSceneId?: string
) {
  if (project.productionMode === "report") {
    return syncReportSubtitleEdit(project, subtitles, affectedSceneId)
  }
  // 빌드업형 본문은 원본 영상이 기준이지만 서두·마무리는 TTS 대본과
  // 자막을 같은 문구로 유지한다.
  const reportScenes = syncSceneNarrationFromSubtitles(
    project.reportScenes,
    subtitles,
    project.productionMode
  )
  const sceneScript = reportScriptFromScenes(reportScenes)
  const parts = partScriptTexts({
    ...project,
    reportScenes,
    reportScript: sceneScript,
  })
  const reportScript = composePartScripts(
    project.productionMode,
    parts.lead,
    parts.body,
    parts.outro
  )
  return {
    subtitles,
    reportScenes,
    reportScript,
    subtitleTimingsLocked: true,
  }
}

const EDITOR_TABS: Record<
  ReviewMode,
  Array<{ id: EditorTab; label: string }>
> = {
  script: [{ id: "script", label: "제목·대본" }],
  direction: [
    { id: "scenes", label: "화면 구성" },
    { id: "media", label: "음향 설정" },
  ],
  // 4번은 좌측 인트로/본문/마무리 탭이 기준. 우측은 구간별 편집.
  preview: [],
  final: [],
}

export function NewsClipReviewStep({
  mode,
  project,
  settings,
  expectedYoutubeChannelId,
  note,
  busy,
  previewProgress,
  operationProgress,
  onProject,
  onSettings,
  onBusy,
  onNote,
  onPreview,
  onCancelPreview,
  onReselect,
  onFinalized,
  onNext,
  onPrepareVisualAssets,
  onOperationProgress,
  historySave,
}: {
  mode: ReviewMode
  project: NewsClipProject
  settings: NewsClipSettings
  expectedYoutubeChannelId: string
  note: string
  busy: string
  previewProgress: number | null
  operationProgress: NewsOperationProgressMap
  onProject: (
    patch:
      | Partial<NewsClipProject>
      | ((current: NewsClipProject) => Partial<NewsClipProject>)
  ) => void
  onSettings: (patch: Partial<NewsClipSettings>) => void
  onBusy: (value: string) => void
  onNote: (value: string) => void
  onPreview: (
    force?: boolean,
    draft?: NewsClipProject,
    part?: NewsPreviewPart
  ) => boolean | Promise<boolean>
  onCancelPreview: () => void
  onReselect: (
    target?: "all" | "title" | "script" | "outro"
  ) => void | Promise<void>
  onFinalized: (project: NewsClipProject) => boolean | Promise<boolean>
  onNext: () => void
  onPrepareVisualAssets: (
    project: NewsClipProject
  ) => Promise<NewsClipProject | null>
  onOperationProgress: UpdateNewsOperationProgress
  historySave: WorkspaceHistorySaveProps
}) {
  const [frameMode, setFrameMode] = useState<"title" | "body">("title")
  const [compositionPane, setCompositionPaneState] =
    useState<CompositionPane>("all")
  const [hookSelectionMode, setHookSelectionMode] = useState(false)
  const [selectedHookCaptionIds, setSelectedHookCaptionIds] = useState<
    Record<string, true>
  >({})

  function setCompositionPane(pane: CompositionPane) {
    setCompositionPaneState(pane)
    setFrameMode(pane === "intro" ? "title" : "body")
    if (pane === "hook") {
      setSelectedDirectionSceneId(
        buildupHookScenes(project.reportScenes)[0]?.id ?? ""
      )
    }
    if (pane !== "body") {
      setHookSelectionMode(false)
      setSelectedHookCaptionIds({})
    }
  }

  const [editorTabByMode, setEditorTabByMode] = useState<
    Record<ReviewMode, EditorTab>
  >({
    script: "script",
    direction: "scenes",
    preview: "script",
    final: "media",
  })
  const editorTabs = EDITOR_TABS[mode]
  const savedEditorTab = editorTabByMode[mode]
  const editorTab = editorTabs.some((tab) => tab.id === savedEditorTab)
    ? savedEditorTab
    : (editorTabs[0]?.id ?? "media")
  const initialTitleLines = fittedTitleLines(
    project.title,
    settings.titleCardText,
    settings.titleCardSecondFontSize
  )
  const [titleLine1Draft, setTitleLine1Draft] = useState(initialTitleLines[0])
  const [titleLine2Draft, setTitleLine2Draft] = useState(initialTitleLines[1])
  const [reportScriptDraft, setReportScriptDraft] = useState(
    project.reportScript
  )
  const initialPartScripts = partScriptTexts(project)
  const [leadScriptDraft, setLeadScriptDraft] = useState(
    initialPartScripts.lead
  )
  const [bodyScriptDraft, setBodyScriptDraft] = useState(
    initialPartScripts.body
  )
  const [outroScriptDraft, setOutroScriptDraft] = useState(
    initialPartScripts.outro
  )
  const [supplementOpen, setSupplementOpen] = useState(false)
  const [deletedBodyCutsOpen, setDeletedBodyCutsOpen] = useState(false)
  /** 합치기·합치기 취소 후 저장으로 확정해야 하는 본문 원문 구간. */
  const [pendingTranscriptConfirmIds, setPendingTranscriptConfirmIds] =
    useState<Record<string, true>>({})
  /** 합치기·합치기 취소 후 저장으로 확정해야 하는 자막. */
  const [pendingSubtitleConfirmIds, setPendingSubtitleConfirmIds] = useState<
    Record<string, true>
  >({})
  /** 초기화·합치기 취소가 저장 문구를 바꿔도 입력 초안을 그 값으로 되돌린다. */
  const [subtitleFieldNonce, setSubtitleFieldNonce] = useState<
    Record<string, number>
  >({})
  const [subtitleFieldSaveStates, setSubtitleFieldSaveStates] = useState<
    Record<string, { dirty: boolean; valid: boolean }>
  >({})
  const [supplementDraft, setSupplementDraft] = useState(
    project.supplementalContext
  )
  const [sourceCreditChoice, setSourceCreditChoice] = useState(() => {
    const value = project.sourceCredit ?? sourceCreditInputText(project.source)
    return { projectId: project.id, savedValue: value, value }
  })
  const editingTitleRef = useRef(false)
  const titleReviewDirtyRef = useRef(false)
  const editingReportScriptRef = useRef(false)
  const scriptReviewDirtyRef = useRef(false)
  const reportScriptTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const [selectedSubtitleId, setSelectedSubtitleId] = useState("")
  const [remakingPreviewPart, setRemakingPreviewPart] =
    useState<NewsPreviewPart | null>(null)
  const [voiceBusy, setVoiceBusy] = useState(false)
  const [voicePlaying, setVoicePlaying] = useState(false)
  const [sourcePanelOpen, setSourcePanelOpen] = useState(false)
  const [audioPanelOpen, setAudioPanelOpen] = useState(false)
  const [youtubeBusy, setYoutubeBusy] = useState(false)
  const [youtubeReconnectRequired, setYoutubeReconnectRequired] =
    useState(false)
  const [downloadBusy, setDownloadBusy] = useState<"video" | "thumbnail" | "">(
    ""
  )
  const [finalPlaybackChoice, setFinalPlaybackChoice] = useState(() => ({
    projectId: project.id,
    rate: normalizeFinalPlaybackRate(project.finalPlaybackRate),
  }))
  const finalPlaybackRate =
    finalPlaybackChoice.projectId === project.id
      ? finalPlaybackChoice.rate
      : normalizeFinalPlaybackRate(project.finalPlaybackRate)
  const [sourcePlaybackChoice, setSourcePlaybackChoice] = useState(() => ({
    projectId: project.id,
    rate: normalizeSourcePlaybackRate(project.sourcePlaybackRate),
  }))
  const sourcePlaybackRate =
    sourcePlaybackChoice.projectId === project.id
      ? sourcePlaybackChoice.rate
      : normalizeSourcePlaybackRate(project.sourcePlaybackRate)
  const [scheduledAtChoice, setScheduledAtChoice] = useState(() => ({
    projectId: project.id,
    savedAt: project.youtubeScheduledAt,
    value: project.youtubeScheduledAt || nextKoreaUploadSlot(),
  }))
  const voiceAudioRef = useRef<HTMLAudioElement | null>(null)
  const sourceVideoRef = useRef<HTMLVideoElement | null>(null)
  const scriptFrameVideoRef = useRef<HTMLVideoElement | null>(null)
  const directionVideoRef = useRef<HTMLVideoElement | null>(null)
  const renderedVideoRef = useRef<HTMLVideoElement | null>(null)
  const visualFileInputRef = useRef<HTMLInputElement | null>(null)
  const visualUploadTargetRef = useRef<VisualUploadTarget | null>(null)
  const [visualUploadBusy, setVisualUploadBusy] = useState("")
  /** 첨부 직후 부모 project 반영 전에도 미리보기에 바로 쓰기 위한 로컬 소스. */
  const [attachedVisualSources, setAttachedVisualSources] = useState<
    Record<string, NewsSource>
  >({})
  const [selectedDirectionSceneId, setSelectedDirectionSceneId] = useState("")
  const [directionPlaying, setDirectionPlaying] = useState(false)
  const [directionCurrentTime, setDirectionCurrentTime] = useState(0)
  const [sceneLayoutDrafts, setSceneLayoutDrafts] = useState<
    Record<string, SceneLayoutDraft>
  >({})
  const [sceneVisualBaselines, setSceneVisualBaselines] = useState<
    Record<string, SceneVisualBaseline>
  >({})
  const manualHookDraftKey = manualHookRangeKey(project)
  const [manualHookRangeDraft, setManualHookRangeDraft] =
    useState<ManualHookRangeDraft>(() => ({
      key: manualHookRangeKey(project),
      ...defaultManualHookRange(project),
    }))
  const manualHookRange =
    manualHookRangeDraft.key === manualHookDraftKey
      ? manualHookRangeDraft
      : { key: manualHookDraftKey, ...defaultManualHookRange(project) }
  const [introLayoutDraft, setIntroLayoutDraft] =
    useState<IntroLayoutDraft | null>(null)
  const [introVisualBaseline, setIntroVisualBaseline] =
    useState<IntroVisualBaseline | null>(null)
  const selectedDirectionScene = project.reportScenes.find(
    (scene) => scene.id === selectedDirectionSceneId
  )
  // 미리보기 seek용 폴백. 보정 패널 노출은 selectedDirectionScene만 사용.
  const previewContentScene = selectedDirectionScene ?? project.reportScenes[0]
  const previewDirectionScene =
    project.productionMode === "report" && previewContentScene
      ? (reportVisualContinuationAnchor(
          project.reportScenes,
          previewContentScene.id
        ) ?? previewContentScene)
      : previewContentScene
  const previewSceneLayout = previewDirectionScene
    ? sceneLayoutFor(previewDirectionScene, project, sceneLayoutDrafts)
    : null
  const bodyPreviewCrop =
    previewSceneLayout?.crop ?? selectedDirectionScene?.crop ?? project.crop
  const automaticIntroRange = selectIntroStillRange({
    ...project,
    introStillTimeSeconds: null,
  })
  const automaticIntroTime = introStillTime(automaticIntroRange)
  const introLayout = introLayoutDraft ?? snapshotIntroLayout(project)
  const introCursor = introLayout.introStillTimeSeconds ?? automaticIntroTime
  const introLayoutDirty =
    introLayoutDraft !== null &&
    !sameIntroLayout(introLayoutDraft, snapshotIntroLayout(project))
  const canResetIntroLayout =
    introLayoutDirty ||
    Boolean(introVisualBaseline) ||
    introLayout.introStillFit !== "contain" ||
    introLayout.introStillZoom !== 1 ||
    introLayout.introStillX !== 50 ||
    introLayout.introStillY !== 50 ||
    normalizeNewsMediaMotion(introLayout.introMotion) !== "none"
  const [sourceDuration, setSourceDuration] = useState(() =>
    initialIntroSourceDuration(project)
  )
  const [directionSourceMetadata, setDirectionSourceMetadata] = useState({
    url: "",
    duration: 0,
  })
  const sourceVideoUrl = project.source?.id
    ? `/api/news-clips/source-file?sourceId=${encodeURIComponent(project.source.id)}`
    : ""
  const sourceForId = (sourceId?: string) => {
    const resolvedId = sourceId || project.source?.id
    const attached = Object.values(attachedVisualSources).find(
      (source) => source.id === resolvedId
    )
    if (attached) return attached
    return (
      [project.source, ...project.supportingSources].find(
        (source) => source?.id === resolvedId
      ) ?? project.source
    )
  }
  const sourceVideoUrlFor = (sourceId?: string) => {
    const resolvedId = sourceForId(sourceId)?.id
    return resolvedId
      ? `/api/news-clips/source-file?sourceId=${encodeURIComponent(resolvedId)}`
      : sourceVideoUrl
  }
  const sceneVisualSource = (sceneId: string, sourceId?: string) =>
    attachedVisualSources[sceneId] ?? sourceForId(sourceId)
  const sceneVisualUrl = (sceneId: string, sourceId?: string) => {
    const source = sceneVisualSource(sceneId, sourceId)
    return source?.id
      ? `/api/news-clips/source-file?sourceId=${encodeURIComponent(source.id)}`
      : sourceVideoUrl
  }
  const sourceTitleFor = (sourceId?: string) =>
    sourceForId(sourceId)?.title || "핵심 원본"
  const savedSourceCredit =
    project.sourceCredit ?? sourceCreditInputText(project.source)
  const sourceCreditDraft =
    sourceCreditChoice.projectId === project.id &&
    sourceCreditChoice.savedValue === savedSourceCredit
      ? sourceCreditChoice.value
      : savedSourceCredit
  const setSourceCreditDraft = (value: string) =>
    setSourceCreditChoice({
      projectId: project.id,
      savedValue: savedSourceCredit,
      value,
    })
  const commonSourceCreditText = projectSourceCreditText(sourceCreditDraft)
  const sourceCreditDirty =
    sourceCreditDraft.trim() !== savedSourceCredit.trim()
  const directionSourceVideoUrl = sourceVideoUrlFor(
    previewDirectionScene?.sourceId
  )
  const scriptBodyVideoUrl = directionSourceVideoUrl
  const introVideoUrl = attachedVisualSources.intro
    ? `/api/news-clips/source-file?sourceId=${encodeURIComponent(attachedVisualSources.intro.id)}`
    : sourceVideoUrlFor(project.introSourceId || project.source?.id)
  const introMediaZoom = bodySourceTransform(
    introLayout.introStillZoom,
    introLayout.introStillFit
  )
  const introMotionPreviewStyle = {
    ...mediaMotionStyle(
      introLayout.introMotion,
      1,
      project.titleCardDurationSeconds || 2.8
    ),
    transformOrigin: `${introLayout.introStillX}% ${introLayout.introStillY}%`,
  }
  // 편집 화면은 영상 0초의 구도를 기준으로 맞춘다. CSS 애니메이션이
  // 독립적으로 끝까지 재생되면 FFmpeg 결과의 0초와 다른 확대 상태가 된다.
  if (introLayout.introMotion !== "none") {
    introMotionPreviewStyle.animationDelay = "0s"
    introMotionPreviewStyle.animationPlayState = "paused"
    introMotionPreviewStyle.animationFillMode = "both"
  }
  const titleDraft = composeIntroTitle(titleLine1Draft, titleLine2Draft)
  const baselineTitle = composeIntroTitle(
    ...fittedTitleLines(
      project.title,
      settings.titleCardText,
      settings.titleCardSecondFontSize
    )
  )
  const titleDirty = titleDraft !== baselineTitle
  const titleComplete =
    titleLine1Draft.trim().length > 0 && titleLine2Draft.trim().length > 0
  const firstTitleCharacterLimit = titleLineCharacterLimit(
    settings.titleCardText
  )
  const secondTitleCharacterLimit = titleLineCharacterLimit({
    ...settings.titleCardText,
    fontSize: settings.titleCardSecondFontSize,
  })
  const firstTitleFits = titleLineFits(titleLine1Draft, settings.titleCardText)
  const secondTitleFits = titleLineFits(titleLine2Draft, {
    ...settings.titleCardText,
    fontSize: settings.titleCardSecondFontSize,
  })
  const titleValid = titleComplete && firstTitleFits && secondTitleFits
  const projectPartScripts = partScriptTexts(project)
  const isBuildup2Preview = project.productionMode === "buildup2"
  const composedPartScript = composePartScripts(
    project.productionMode,
    leadScriptDraft,
    bodyScriptDraft,
    outroScriptDraft
  )
  const reportScriptDirty =
    mode === "script"
      ? !sameScriptText(composedPartScript, project.reportScript)
      : mode === "preview"
        ? compositionPane === "lead"
          ? !sameScriptText(leadScriptDraft, projectPartScripts.lead)
          : compositionPane === "outro"
            ? !sameScriptText(outroScriptDraft, projectPartScripts.outro)
            : compositionPane === "body"
              ? isBuildup2Preview
                ? false
                : !sameScriptText(bodyScriptDraft, projectPartScripts.body)
              : !sameScriptText(composedPartScript, project.reportScript)
        : !sameScriptText(reportScriptDraft, project.reportScript)
  const paneScriptValue =
    mode === "preview" && compositionPane === "lead"
      ? leadScriptDraft
      : mode === "preview" && compositionPane === "outro"
        ? outroScriptDraft
        : mode === "preview" && compositionPane === "body"
          ? bodyScriptDraft
          : reportScriptDraft
  const showPaneScriptEditor =
    mode !== "script" &&
    (mode !== "preview" ||
      compositionPane === "lead" ||
      compositionPane === "outro" ||
      (compositionPane === "body" && !isBuildup2Preview))
  const selectedCandidate = project.candidates.find(
    (candidate) => candidate.id === project.selectedCandidateId
  )
  const selectedAngle = project.angleOptions.find(
    (angle) => angle.id === project.selectedAngleId
  )
  const rawLockedAngleBounds =
    project.productionMode === "buildup2" &&
    selectedAngle &&
    angleHasLockedRange(selectedAngle)
      ? {
          start: Math.min(selectedAngle.sourceStart, selectedAngle.sourceEnd),
          end: Math.max(selectedAngle.sourceStart, selectedAngle.sourceEnd),
        }
      : null
  const lockedAngleBounds = rawLockedAngleBounds
    ? tightenLockedSourceRangeToSpeech(
        rawLockedAngleBounds.start,
        rawLockedAngleBounds.end,
        project.transcript
      )
    : null
  const rawBodyReviewBounds = selectedCandidate
    ? buildup2HighlightBounds(
        project.reportScenes,
        selectedCandidate.sourceStart,
        selectedCandidate.sourceEnd
      )
    : null
  // 2번에서 확정한 전체 내용 범위가 3번 검수의 절대 경계다.
  // 저장된 예전 scene 범위가 엇갈려 있어도 교집합을 뒤집지 않고 이 범위를 쓴다.
  const bodyReviewBounds = lockedAngleBounds
    ? lockedAngleBounds
    : rawBodyReviewBounds &&
        Number.isFinite(rawBodyReviewBounds.start) &&
        Number.isFinite(rawBodyReviewBounds.end) &&
        rawBodyReviewBounds.end > rawBodyReviewBounds.start
      ? tightenLockedSourceRangeToSpeech(
          rawBodyReviewBounds.start,
          rawBodyReviewBounds.end,
          project.transcript
        )
      : null
  const bodyReviewStart = bodyReviewBounds?.start
  const bodyReviewEnd = bodyReviewBounds?.end
  const bodyReviewSegments = bodyReviewBounds
    ? project.transcript.filter((segment) => {
        const speech = transcriptSegmentSpeechBounds(segment)
        return (
          speech.end > bodyReviewBounds.start + 0.01 &&
          speech.start < bodyReviewBounds.end - 0.01
        )
      })
    : []
  const activeBodyCuts = bodyReviewBounds
    ? activeManualBodyCuts(project.removedRanges, bodyReviewBounds)
    : []
  const visibleBodyReviewSegments = bodyReviewSegments.filter((segment) => {
    const speech = transcriptSegmentSpeechBounds(segment)
    return !sourceRangeOverlapsManualCut(
      speech.start,
      speech.end,
      activeBodyCuts
    )
  })
  const previewBlockedReason = previewButtonBlockedReason({
    busy,
    titleValid,
    titleComplete,
    titleDirty,
    reportScriptDirty,
  })
  const previewIsCurrent =
    Boolean(project.previewUrl) &&
    project.previewRevision === project.editorialRevision
  const finalOutputReady = Boolean(project.outputUrl || project.youtubeVideoId)
  const previewSubtitles = project.subtitles
  const savedScheduledAt = project.youtubeScheduledAt || nextKoreaUploadSlot()
  const scheduledAtDraft =
    scheduledAtChoice.projectId === project.id &&
    scheduledAtChoice.savedAt === project.youtubeScheduledAt
      ? scheduledAtChoice.value
      : savedScheduledAt
  const scheduledAtDirty = scheduledAtDraft !== savedScheduledAt
  const youtubeReconnectUrl = (() => {
    const query = new URLSearchParams({
      profileId: project.profileId,
      returnTo: "news",
    })
    if (expectedYoutubeChannelId) {
      query.set("expectedAccountId", expectedYoutubeChannelId)
    }
    return `/api/accounts/youtube/start?${query.toString()}`
  })()
  const busyProgress = operationProgressPercent(operationProgress, busy)
  const voiceProgress = operationProgressPercent(
    operationProgress,
    "voice-preview"
  )
  const renderProgress = operationProgressPercent(operationProgress, "render")
  const youtubeProgress = operationProgressPercent(
    operationProgress,
    "youtube-upload"
  )
  const finalRenderProgress = settings.youtubeAutoUpload
    ? youtubeBusy
      ? 80 + Math.round(((youtubeProgress ?? 0) * 20) / 100)
      : renderProgress === null
        ? null
        : Math.round((renderProgress * 80) / 100)
    : renderProgress
  const selectedSubtitle =
    previewSubtitles.find((caption) => caption.id === selectedSubtitleId) ??
    previewSubtitles[0]
  useEffect(
    () => () => {
      voiceAudioRef.current?.pause()
    },
    []
  )

  useEffect(() => {
    if (mode !== "final") return
    const controller = new AbortController()
    void fetch(
      `/api/accounts?profileId=${encodeURIComponent(project.profileId)}`,
      { cache: "no-store", signal: controller.signal }
    )
      .then(async (response) => {
        if (!response.ok) return null
        return (await response.json()) as {
          youtube?: { connected?: boolean; needsReconnect?: boolean }
        }
      })
      .then((status) => {
        if (!status || controller.signal.aborted) return
        setYoutubeReconnectRequired(
          status.youtube?.needsReconnect === true ||
            status.youtube?.connected !== true
        )
      })
      .catch(() => undefined)
    return () => controller.abort()
  }, [mode, project.profileId])

  useEffect(() => {
    if (editingTitleRef.current) return
    if (titleReviewDirtyRef.current) return
    const [firstLine, secondLine] = fittedTitleLines(
      project.title,
      settings.titleCardText,
      settings.titleCardSecondFontSize
    )
    setTitleLine1Draft(firstLine)
    setTitleLine2Draft(secondLine)
  }, [project.title, settings.titleCardSecondFontSize, settings.titleCardText])

  useEffect(() => {
    if (editingReportScriptRef.current) return
    if (scriptReviewDirtyRef.current) return
    const parts = partScriptTexts(project)
    setReportScriptDraft(project.reportScript)
    setLeadScriptDraft(parts.lead)
    setBodyScriptDraft(parts.body)
    setOutroScriptDraft(parts.outro)
  }, [project])

  useEffect(() => {
    if (
      mode !== "script" ||
      project.productionMode !== "buildup2" ||
      bodyReviewStart === undefined ||
      bodyReviewEnd === undefined
    ) {
      return
    }
    // 이미 맞춰 둔 자막·검수 구간은 3번 재진입할 때 다시 쪼개지 않는다.
    if (project.subtitleTimingsLocked) return
    const reviewRange = { start: bodyReviewStart, end: bodyReviewEnd }
    if (transcriptRangeIsReviewed(project.transcript, reviewRange)) return
    const reviewed = shortBreathReviewTranscript(
      project.transcript,
      reviewRange,
      subtitleLineCharacterLimit(settings.bodySubtitleText)
    )
    if (reviewed === project.transcript) return
    onProject({
      transcript: reviewed,
      subtitles: [],
      subtitleTimingsLocked: false,
      renderSignature: "",
    })
  }, [
    bodyReviewEnd,
    bodyReviewStart,
    mode,
    onProject,
    project.productionMode,
    project.subtitleTimingsLocked,
    project.transcript,
    settings.bodySubtitleText,
  ])

  useLayoutEffect(() => {
    resizeTextareaToContent(reportScriptTextareaRef.current)
  }, [
    editorTab,
    compositionPane,
    reportScriptDraft,
    leadScriptDraft,
    bodyScriptDraft,
    outroScriptDraft,
  ])

  useEffect(() => {
    const video = sourceVideoRef.current
    if (video?.readyState) video.currentTime = introCursor
  }, [introCursor, introVideoUrl])

  useEffect(() => {
    const video = scriptFrameVideoRef.current
    if ((mode !== "script" && mode !== "preview") || !video?.readyState) return
    if (frameMode === "body") {
      video.playbackRate = NEWS_SOURCE_PLAYBACK_RATE
    }
    video.currentTime =
      frameMode === "title"
        ? introCursor
        : Math.max(
            0,
            previewSceneLayout?.sourceStart ??
              previewDirectionScene?.sourceStart ??
              0
          )
  }, [
    frameMode,
    introCursor,
    introVideoUrl,
    mode,
    previewDirectionScene?.id,
    previewSceneLayout?.sourceStart,
    previewDirectionScene?.sourceStart,
    scriptBodyVideoUrl,
  ])

  useEffect(() => {
    const video = directionVideoRef.current
    if (mode === "direction" && video?.readyState) {
      video.playbackRate = NEWS_SOURCE_PLAYBACK_RATE
      video.currentTime = Math.max(
        0,
        previewSceneLayout?.sourceStart ??
          previewDirectionScene?.sourceStart ??
          0
      )
    }
  }, [
    mode,
    previewDirectionScene?.id,
    previewSceneLayout?.sourceStart,
    previewDirectionScene?.sourceStart,
    previewDirectionScene?.visual,
    directionSourceVideoUrl,
  ])

  useEffect(() => {
    const video = renderedVideoRef.current
    if (mode !== "preview" || !video?.readyState) return
    // 파트 클립은 각각 0초부터 시작한다.
    video.currentTime = 0
  }, [
    compositionPane,
    mode,
    project.previewIntroUrl,
    project.previewHookUrl,
    project.previewLeadUrl,
    project.previewBodyUrl,
    project.previewOutroUrl,
  ])

  function selectDirectionScene(
    sceneId: string,
    sourceStart: number,
    options?: { toggle?: boolean }
  ) {
    if (options?.toggle && selectedDirectionSceneId === sceneId) {
      setSelectedDirectionSceneId("")
      return
    }
    setSelectedDirectionSceneId(sceneId)
    if (directionVideoRef.current?.readyState) {
      directionVideoRef.current.currentTime = Math.max(0, sourceStart)
      setDirectionCurrentTime(Math.max(0, sourceStart))
    }
    if (scriptFrameVideoRef.current?.readyState && frameMode === "body") {
      scriptFrameVideoRef.current.currentTime = Math.max(0, sourceStart)
    }
  }

  function patchSceneLayoutDraft(
    scene: NewsReportScene,
    patch: Partial<SceneLayoutDraft>
  ) {
    setSceneLayoutDrafts((current) => {
      const baseline = sceneLayoutFor(scene, project, current)
      return {
        ...current,
        [scene.id]: {
          crop: patch.crop ?? baseline.crop,
          fit: patch.fit ?? baseline.fit,
          sourceStart: patch.sourceStart ?? baseline.sourceStart,
          sourceEnd: patch.sourceEnd ?? baseline.sourceEnd,
          motion: patch.motion ?? baseline.motion,
        },
      }
    })
  }

  function saveSceneLayout(scene: NewsReportScene) {
    const draft = sceneLayoutFor(scene, project, sceneLayoutDrafts)
    selectDirectionScene(scene.id, draft.sourceStart)
    if (reportScenePart(scene, project.productionMode) === "hook") {
      const previousHooks = buildupHookScenes(project.reportScenes)
      const previousDuration = buildupHookDuration(previousHooks)
      const reportScenes = project.reportScenes.map((item) =>
        item.id === scene.id
          ? {
              ...item,
              crop: draft.crop,
              fit: draft.fit,
              sourceStart: draft.sourceStart,
              sourceEnd: draft.sourceEnd,
              motion: draft.motion,
            }
          : item
      )
      const nextDuration = buildupHookDuration(reportScenes)
      const enabled = !project.disabledParts.includes("hook")
      onProject({
        reportScenes,
        // 범위가 바뀐 훅 자막은 다시 만들되, 뒤 구간의 편집 문구는 유지하고
        // 전체 훅 길이 차이만큼 시간만 이동한다.
        subtitles: replaceCaptionHookSubtitles(
          project.subtitles,
          previousHooks,
          [],
          previousDuration,
          nextDuration
        ),
        subtitleTimingsLocked: project.subtitleTimingsLocked,
        outputDurationSeconds: Math.max(
          0,
          project.outputDurationSeconds +
            (enabled ? nextDuration - previousDuration : 0)
        ),
        previewHookUrl: "",
        renderSignature: "",
      })
      setSceneLayoutDrafts((current) => {
        const next = { ...current }
        delete next[scene.id]
        return next
      })
      onNote("훅 구간을 저장했습니다. 핵심 훅 다시 만들기로 확인하세요.")
      return
    }
    updateReportScene(scene.id, {
      crop: draft.crop,
      fit: draft.fit,
      sourceStart: draft.sourceStart,
      sourceEnd: draft.sourceEnd,
      motion: draft.motion,
    })
    setSceneLayoutDrafts((current) => {
      const next = { ...current }
      delete next[scene.id]
      return next
    })
  }

  /** 현재 구간 화면(확대·크롭)을 같은 파트 다른 구간에도 저장한다. */
  function saveSceneLayoutCropToPart(scene: NewsReportScene) {
    const draft = sceneLayoutFor(scene, project, sceneLayoutDrafts)
    const part = reportScenePart(scene, project.productionMode)
    const targetScenes = project.reportScenes.filter(
      (item) => reportScenePart(item, project.productionMode) === part
    )
    if (targetScenes.length <= 1) {
      saveSceneLayout(scene)
      return
    }
    selectDirectionScene(scene.id, draft.sourceStart)
    const crop = { ...draft.crop }
    const fit = draft.fit
    const reportScenes = project.reportScenes.map((item) => {
      if (reportScenePart(item, project.productionMode) !== part) return item
      if (item.id === scene.id) {
        return {
          ...item,
          crop,
          fit,
          sourceStart: draft.sourceStart,
          sourceEnd: draft.sourceEnd,
          motion: draft.motion,
        }
      }
      return { ...item, crop: { ...crop }, fit }
    })
    onProject({
      reportScenes,
      subtitles: project.subtitles,
      subtitleTimingsLocked: project.subtitleTimingsLocked,
      renderSignature: "",
    })
    setSceneLayoutDrafts((current) => {
      const next = { ...current }
      delete next[scene.id]
      for (const target of targetScenes) {
        if (target.id === scene.id) continue
        const existing = next[target.id]
        if (!existing) continue
        const withCrop = { ...target, crop, fit }
        const merged = { ...existing, crop: { ...crop }, fit }
        if (sceneLayoutDirty(merged, withCrop, project.crop)) {
          next[target.id] = merged
        } else {
          delete next[target.id]
        }
      }
      return next
    })
    const partLabel =
      part === "hook"
        ? "핵심 훅"
        : part === "lead"
          ? "서두"
          : part === "outro"
            ? "마무리"
            : "본문"
    onNote(
      `${partLabel} 구간 ${targetScenes.length}개에 화면 설정을 동일하게 저장했습니다.`
    )
  }

  function resetSceneLayout(sceneId: string) {
    const scene = project.reportScenes.find((item) => item.id === sceneId)
    const baseline = sceneVisualBaselines[sceneId]
    setSceneLayoutDrafts((current) => {
      const next = { ...current }
      delete next[sceneId]
      return next
    })
    setAttachedVisualSources((current) => {
      if (!(sceneId in current)) return current
      const next = { ...current }
      delete next[sceneId]
      return next
    })
    if (!scene) return

    // 파일 첨부 전 스냅샷이 있으면 원본 영상·구간까지 되돌린다.
    if (baseline) {
      onProject((current) => ({
        reportScenes: current.reportScenes.map((item) =>
          item.id === sceneId
            ? {
                ...item,
                sourceId: baseline.sourceId,
                visual: baseline.visual,
                visualMode: baseline.visualMode,
                sourceStart: baseline.sourceStart,
                sourceEnd: baseline.sourceEnd,
                crop: baseline.crop
                  ? { ...baseline.crop }
                  : { ...DEFAULT_SOURCE_SCENE_CROP },
                fit: baseline.fit ?? "contain",
                motion: baseline.motion ?? "none",
              }
            : item
        ),
        subtitles: current.subtitles,
        subtitleTimingsLocked: current.subtitleTimingsLocked,
        renderSignature: "",
      }))
      setSceneVisualBaselines((current) => {
        const next = { ...current }
        delete next[sceneId]
        return next
      })
      onNote("첨부 전 원본 화면으로 초기화했습니다.")
      return
    }

    const currentLayout = sceneLayoutFor(scene, project, sceneLayoutDrafts)
    onProject((current) => ({
      reportScenes: current.reportScenes.map((item) =>
        item.id === sceneId
          ? {
              ...item,
              // 첨부 이력이 없으면 구간은 유지하고 화면 배치만 원본으로 돌린다.
              sourceStart: currentLayout.sourceStart,
              sourceEnd: currentLayout.sourceEnd,
              crop: { ...DEFAULT_SOURCE_SCENE_CROP },
              fit: "contain",
              motion: "none",
            }
          : item
      ),
      subtitles: current.subtitles,
      subtitleTimingsLocked: current.subtitleTimingsLocked,
      renderSignature: "",
    }))
    onNote("원본 비율과 중앙 위치로 초기화했습니다.")
  }

  function patchIntroLayout(patch: Partial<IntroLayoutDraft>) {
    setIntroLayoutDraft((current) => ({
      ...(current ?? snapshotIntroLayout(project)),
      ...patch,
    }))
  }

  function selectIntroStill(value: number) {
    const max = Math.max(0, sourceDuration - 0.05)
    const introStillTimeSeconds = Math.max(0, Math.min(max, value))
    if (sourceVideoRef.current) {
      sourceVideoRef.current.currentTime = introStillTimeSeconds
    }
    setFrameMode("title")
    patchIntroLayout({ introStillTimeSeconds })
  }

  function restoreAutomaticIntroStill() {
    if (project.introSourceId) {
      onProject((current) => ({
        introSourceId: "",
        introStillFit: "cover",
        introStillZoom: 1,
        introStillX: 50,
        introStillY: 50,
        introMotion: "zoom-in",
        introStillTimeSeconds: null,
        subtitles: current.subtitles,
        subtitleTimingsLocked: current.subtitleTimingsLocked,
        renderSignature: "",
      }))
      setIntroLayoutDraft(null)
      setSourceDuration(
        initialIntroSourceDuration({ ...project, introSourceId: "" })
      )
      setFrameMode("title")
      return
    }
    if (sourceVideoRef.current) {
      sourceVideoRef.current.currentTime = automaticIntroTime
    }
    setFrameMode("title")
    patchIntroLayout({ introStillTimeSeconds: null })
  }

  function saveIntroLayout() {
    const draft = introLayoutDraft ?? snapshotIntroLayout(project)
    onProject({
      introStillTimeSeconds: draft.introStillTimeSeconds,
      introStillFit: draft.introStillFit,
      introStillZoom: draft.introStillZoom,
      introStillX: draft.introStillX,
      introStillY: draft.introStillY,
      introMotion: draft.introMotion,
      subtitleTimingsLocked: project.subtitleTimingsLocked,
      renderSignature: "",
    })
    setIntroLayoutDraft(null)
  }

  function resetIntroLayout() {
    const baseline = introVisualBaseline
    setAttachedVisualSources((current) => {
      if (!("intro" in current)) return current
      const next = { ...current }
      delete next.intro
      return next
    })
    setIntroLayoutDraft(null)
    setIntroVisualBaseline(null)

    // 파일 첨부 전이 있으면 원본 인트로 영상까지 되돌린다.
    if (baseline) {
      onProject((current) => ({
        introSourceId: baseline.introSourceId,
        introStillTimeSeconds: baseline.layout.introStillTimeSeconds,
        introStillFit: baseline.layout.introStillFit,
        introStillZoom: baseline.layout.introStillZoom,
        introStillX: baseline.layout.introStillX,
        introStillY: baseline.layout.introStillY,
        introMotion: baseline.layout.introMotion,
        subtitles: current.subtitles,
        subtitleTimingsLocked: current.subtitleTimingsLocked,
        renderSignature: "",
      }))
      setSourceDuration(
        initialIntroSourceDuration({
          ...project,
          introSourceId: baseline.introSourceId,
        })
      )
      onNote("첨부 전 원본 인트로로 초기화했습니다.")
      return
    }

    const currentTime = introLayout.introStillTimeSeconds
    onProject((current) => ({
      // 첨부 이력이 없으면 소스·시점은 유지하고 화면 배치만 초기화한다.
      introStillTimeSeconds: currentTime,
      introStillFit: "contain",
      introStillZoom: 1,
      introStillX: 50,
      introStillY: 50,
      introMotion: "none",
      subtitles: current.subtitles,
      subtitleTimingsLocked: current.subtitleTimingsLocked,
      renderSignature: "",
    }))
    if (sourceVideoRef.current) {
      sourceVideoRef.current.currentTime = currentTime ?? automaticIntroTime
    }
    onNote("인트로를 원본 비율과 중앙 위치로 초기화했습니다.")
  }

  /** 미리보기/다음 전에 저장 안 한 구간·인트로 드래프트를 프로젝트에 반영한다. */
  function commitPendingLayoutDrafts(base: NewsClipProject): NewsClipProject {
    const hasSceneDrafts = Object.keys(sceneLayoutDrafts).length > 0
    const hasIntroDraft =
      introLayoutDraft !== null &&
      !sameIntroLayout(introLayoutDraft, snapshotIntroLayout(base))
    if (!hasSceneDrafts && !hasIntroDraft) return base

    const intro = introLayoutDraft ?? snapshotIntroLayout(base)
    const timelineChanged = base.reportScenes.some((scene) => {
      const draft = sceneLayoutDrafts[scene.id]
      return draft
        ? sceneAudioTimingChanged(base.productionMode, scene, draft)
        : false
    })
    const reportScenes = base.reportScenes.map((scene) => {
      const draft = sceneLayoutDrafts[scene.id]
      if (!draft) return scene
      return {
        ...scene,
        crop: draft.crop,
        fit: draft.fit,
        sourceStart: draft.sourceStart,
        sourceEnd: draft.sourceEnd,
        motion: draft.motion,
      }
    })
    const next: NewsClipProject = {
      ...base,
      reportScenes,
      introStillTimeSeconds: intro.introStillTimeSeconds,
      introStillFit: intro.introStillFit,
      introStillZoom: intro.introStillZoom,
      introStillX: intro.introStillX,
      introStillY: intro.introStillY,
      introMotion: intro.introMotion,
      subtitleTimingsLocked: timelineChanged
        ? false
        : base.subtitleTimingsLocked,
      editorialRevision: base.editorialRevision + 1,
      updatedAt: new Date().toISOString(),
      renderSignature: "",
    }
    onProject({
      reportScenes: next.reportScenes,
      introStillTimeSeconds: next.introStillTimeSeconds,
      introStillFit: next.introStillFit,
      introStillZoom: next.introStillZoom,
      introStillX: next.introStillX,
      introStillY: next.introStillY,
      introMotion: next.introMotion,
      subtitleTimingsLocked: next.subtitleTimingsLocked,
      renderSignature: "",
    })
    setSceneLayoutDrafts({})
    setIntroLayoutDraft(null)
    return next
  }

  function finishReportScript(reportScript: string) {
    const isBuildup2 = project.productionMode === "buildup2"
    if (!isBuildup2) {
      const bounds = reportSourceBounds(project)
      const completeReportScript = composePartScripts(
        project.productionMode,
        leadScriptDraft,
        bodyScriptDraft,
        outroScriptDraft
      )
      const reportScenes = assembleReportPartScenes({
        lead: leadScriptDraft,
        body: bodyScriptDraft,
        outro: outroScriptDraft,
        scenes: project.reportScenes,
        transcript: project.transcript,
        sourceStart: bounds.start,
        sourceEnd: bounds.end,
        sourceId: project.source?.id ?? "",
      })
      const prepared = prepareRenderProject(
        {
          ...project,
          reportScript: completeReportScript,
          reportScenes,
          subtitles: [],
        },
        settings,
        { rebuildSubtitles: true }
      )
      if (prepared.reason) {
        onProject({
          reportScript: completeReportScript,
          reportScenes,
          subtitleTimingsLocked: false,
          renderSignature: "",
        })
        onNote("대본을 입력한 구간에 저장했습니다.")
        return
      }
      onProject({
        reportScript: prepared.project.reportScript,
        reportScenes: prepared.project.reportScenes,
        subtitles: prepared.project.subtitles,
        subtitleTimingsLocked: false,
        outputDurationSeconds: prepared.project.outputDurationSeconds,
        titleCardDurationSeconds: 0,
        renderSignature: "",
      })
      return
    }
    const completeReportScript = ensureReportEndCta(
      reportScript,
      project.title,
      project.selectedIssue?.keywords
    )
    const { body: bodyScript, cta: endCtaText } =
      splitEndCtaFromScript(completeReportScript)
    const candidate = project.candidates.find(
      (item) => item.id === project.selectedCandidateId
    )
    if (!candidate) {
      onProject({ reportScript: completeReportScript })
      return
    }
    const lockedBounds =
      isBuildup2 && selectedAngle && angleHasLockedRange(selectedAngle)
        ? {
            start: Math.min(selectedAngle.sourceStart, selectedAngle.sourceEnd),
            end: Math.max(selectedAngle.sourceStart, selectedAngle.sourceEnd),
          }
        : null
    const highlightBounds =
      lockedBounds ??
      buildup2HighlightBounds(
        project.reportScenes,
        candidate.sourceStart,
        candidate.sourceEnd
      )
    const bodyScenes = isBuildup2
      ? buildBuildup2Scenes(
          bodyScript || completeReportScript,
          highlightBounds.start,
          highlightBounds.end,
          project.transcript,
          project.source?.id ?? "",
          project.reportScenes,
          lockedBounds
            ? {
                startFloor: lockedBounds.start,
                endCeiling: lockedBounds.end,
              }
            : undefined
        )
      : buildReportScenes(
          bodyScript || completeReportScript,
          project.transcript,
          candidate.sourceStart,
          candidate.sourceEnd,
          project.reportScenes,
          project.source?.id ?? ""
        )
    const prepared = prepareRenderProject(
      {
        ...project,
        reportScript: completeReportScript,
        reportScenes: appendEndCtaScenes(
          [
            ...bodyScenes,
            ...project.reportScenes.filter((scene) => isEndCtaScene(scene)),
          ],
          endCtaText,
          project.source?.id ?? ""
        ),
        subtitles: [],
      },
      settings,
      { rebuildSubtitles: true }
    )
    if (prepared.reason) {
      onNote(
        prepared.reason === "report-scene-narration-required"
          ? "나레이션이 비어 있는 장면이 있습니다."
          : "화면 구성 장면을 확인해주세요."
      )
      return
    }
    onProject({
      reportScript: completeReportScript,
      reportScenes: prepared.project.reportScenes,
      subtitles: prepared.project.subtitles,
      subtitleTimingsLocked: false,
      outputDurationSeconds: prepared.project.outputDurationSeconds,
      titleCardDurationSeconds: 0,
      renderSignature: "",
    })
  }

  function savePartScript(target: "lead" | "body" | "outro") {
    const savedParts = partScriptTexts(project)
    const leadText =
      target === "lead" ? leadScriptDraft.trim() : savedParts.lead
    const bodyText =
      target === "body" ? bodyScriptDraft.trim() : savedParts.body
    const outroText =
      target === "outro" ? outroScriptDraft.trim() : savedParts.outro
    scriptReviewDirtyRef.current =
      (target !== "lead" &&
        !sameScriptText(leadScriptDraft, savedParts.lead)) ||
      (target !== "body" &&
        !sameScriptText(bodyScriptDraft, savedParts.body)) ||
      (target !== "outro" &&
        !sameScriptText(outroScriptDraft, savedParts.outro))

    if (project.productionMode !== "buildup2") {
      const bounds = reportSourceBounds(project)
      const completeReportScript = composePartScripts(
        project.productionMode,
        leadText,
        bodyText,
        outroText
      )
      const currentParts = splitScenesByClipPart(
        project.reportScenes,
        project.productionMode
      )
      // 저장한 구간의 문장만 그 파트 장면으로 만든다. 본문 첫 문장이나
      // 질문 문장을 서두·마무리로 다시 배분하지 않는다.
      const reportScenes = assembleReportPartScenes({
        lead: leadText,
        body: bodyText,
        outro: outroText,
        scenes: project.reportScenes,
        transcript: project.transcript,
        sourceStart: bounds.start,
        sourceEnd: bounds.end,
        sourceId: project.source?.id ?? "",
      })
      const prepared = prepareRenderProject(
        {
          ...project,
          reportScript: completeReportScript,
          reportScenes,
          subtitles: [],
        },
        settings,
        { rebuildSubtitles: true }
      )
      if (prepared.reason === "title-required") {
        onProject({
          reportScript: completeReportScript,
          reportScenes,
          subtitles: project.subtitles,
          subtitleTimingsLocked: false,
          titleCardDurationSeconds: 0,
          renderSignature: "",
        })
        onNote(
          target === "lead"
            ? "서두를 저장했습니다. 인트로 제목도 입력해 주세요."
            : target === "body"
              ? "본문을 저장했습니다. 인트로 제목도 입력해 주세요."
              : "마무리를 저장했습니다. 인트로 제목도 입력해 주세요."
        )
        return
      }
      if (prepared.reason) {
        onProject({
          reportScript: completeReportScript,
          reportScenes,
          subtitles: project.subtitles,
          subtitleTimingsLocked: false,
          titleCardDurationSeconds: 0,
          renderSignature: "",
        })
        onNote(
          target === "lead"
            ? "서두를 저장했습니다."
            : target === "body"
              ? "본문을 저장했습니다."
              : "마무리를 저장했습니다."
        )
        return
      }
      const currentSubtitleParts = partitionSubtitlesByPart(
        project.subtitles,
        currentParts.lead,
        currentParts.body,
        currentParts.hook
      )
      const freshSceneParts = splitScenesByClipPart(
        prepared.project.reportScenes,
        prepared.project.productionMode
      )
      const freshSubtitleParts = partitionSubtitlesByPart(
        prepared.project.subtitles,
        freshSceneParts.lead,
        freshSceneParts.body,
        freshSceneParts.hook
      )
      const subtitles =
        target === "lead"
          ? [
              ...currentSubtitleParts.hook,
              ...freshSubtitleParts.lead,
              ...currentSubtitleParts.body,
              ...currentSubtitleParts.outro,
            ]
          : target === "body"
            ? [
                ...currentSubtitleParts.hook,
                ...currentSubtitleParts.lead,
                ...freshSubtitleParts.body,
                ...currentSubtitleParts.outro,
              ]
            : [
                ...currentSubtitleParts.hook,
                ...currentSubtitleParts.lead,
                ...currentSubtitleParts.body,
                ...freshSubtitleParts.outro,
              ]
      onProject({
        reportScript: prepared.project.reportScript,
        reportScenes: prepared.project.reportScenes,
        subtitles,
        subtitleTimingsLocked: false,
        outputDurationSeconds: prepared.project.outputDurationSeconds,
        titleCardDurationSeconds: 0,
        renderSignature: "",
      })
      onNote(
        target === "lead"
          ? "서두 TTS 대본을 저장했습니다."
          : target === "body"
            ? "본문 TTS 대본을 저장했습니다."
            : "마무리 TTS 대본을 저장했습니다."
      )
      return
    }

    const completeReportScript = composePartScripts(
      project.productionMode,
      leadText,
      "",
      outroText
    )
    const reportScenes =
      target === "lead"
        ? project.reportScenes.map((scene) =>
            scene.id === "buildup2-lead"
              ? { ...scene, narration: leadText }
              : scene
          )
        : appendEndCtaScenes(
            project.reportScenes,
            outroText,
            project.source?.id ?? ""
          )
    const prepared = prepareRenderProject(
      {
        ...project,
        reportScript: completeReportScript,
        reportScenes,
        subtitles: [],
      },
      settings,
      { rebuildSubtitles: true }
    )
    if (prepared.reason) {
      onNote("수정한 구간을 저장하지 못했습니다.")
      return
    }
    const currentSceneParts = splitScenesByClipPart(
      project.reportScenes,
      project.productionMode
    )
    const currentSubtitleParts = partitionSubtitlesByPart(
      project.subtitles,
      currentSceneParts.lead,
      currentSceneParts.body,
      currentSceneParts.hook
    )
    const freshSceneParts = splitScenesByClipPart(
      prepared.project.reportScenes,
      prepared.project.productionMode
    )
    const freshSubtitleParts = partitionSubtitlesByPart(
      prepared.project.subtitles,
      freshSceneParts.lead,
      freshSceneParts.body,
      freshSceneParts.hook
    )
    const subtitles =
      target === "lead"
        ? [
            ...currentSubtitleParts.hook,
            ...freshSubtitleParts.lead,
            ...currentSubtitleParts.body,
            ...currentSubtitleParts.outro,
          ]
        : [
            ...currentSubtitleParts.hook,
            ...currentSubtitleParts.lead,
            ...currentSubtitleParts.body,
            ...freshSubtitleParts.outro,
          ]
    onProject({
      reportScript: completeReportScript,
      reportScenes: prepared.project.reportScenes,
      subtitles,
      subtitleTimingsLocked: false,
      outputDurationSeconds: prepared.project.outputDurationSeconds,
      titleCardDurationSeconds: 0,
      renderSignature: "",
    })
    onNote(
      target === "lead"
        ? "서두를 저장했습니다. 다시 만들면 TTS와 자막 싱크가 갱신됩니다."
        : "마무리를 저장했습니다. 다시 만들면 TTS와 자막 싱크가 갱신됩니다."
    )
  }

  function finishPreviewPartScript() {
    if (
      mode === "preview" &&
      (compositionPane === "lead" ||
        compositionPane === "body" ||
        compositionPane === "outro")
    ) {
      savePartScript(compositionPane)
      return
    }
    finishReportScript(
      mode === "preview" ? composedPartScript : reportScriptDraft
    )
  }

  function finishTitleEdit(title: string) {
    titleReviewDirtyRef.current = false
    const bodyDuration = estimateReportScenesDuration(
      project.reportScenes,
      settings.titleVoiceRate
    )
    onProject({
      title,
      outputDurationSeconds:
        settings.titleCardSeconds + bodyDuration + NEWS_TOTAL_GAP_SECONDS,
      titleCardDurationSeconds: 0,
      metadata: {
        ...project.metadata,
        youtubeTitle: title.replace(/\s*\n\s*/g, " "),
      },
    })
  }

  function saveCommonSourceCredit() {
    const sourceCredit = sourceCreditDraft.replace(/\s+/g, " ").trim()
    setSourceCreditChoice({
      projectId: project.id,
      savedValue: sourceCredit,
      value: sourceCredit,
    })
    onProject({ sourceCredit })
    onNote("공통 출처를 저장했습니다. 다시 만들면 모든 화면에 적용됩니다.")
  }

  function deleteBodySourceRange(input: {
    id: string
    start: number
    end: number
    label: string
    caption?: NewsClipProject["subtitles"][number]
  }) {
    if (!bodyReviewBounds || project.productionMode !== "buildup2") return
    const start = Math.max(bodyReviewBounds.start, input.start)
    const end = Math.min(bodyReviewBounds.end, input.end)
    if (end - start < 0.1) {
      onNote("삭제할 본문 구간이 너무 짧습니다.")
      return
    }
    const reusable = project.removedRanges.find(
      (range) =>
        range.reason === "manual" &&
        range.restored &&
        Math.abs(range.start - start) < 0.02 &&
        Math.abs(range.end - end) < 0.02
    )
    const removedRanges = reusable
      ? project.removedRanges.map((range) =>
          range.id === reusable.id ? { ...range, restored: false } : range
        )
      : [
          ...project.removedRanges,
          {
            id: `manual-body-${input.id}-${Math.round(start * 1000)}-${Math.round(end * 1000)}`,
            start,
            end,
            reason: "manual" as const,
            restored: false,
          },
        ]
    const plan = applyBuildupBodyCuts(
      project.reportScenes,
      bodyReviewBounds,
      removedRanges,
      {
        primarySourceId: project.source?.id ?? "",
        templates: project.reportScenes,
      }
    )
    if (plan.reason) {
      onNote(
        plan.reason === "body-cut-removes-all"
          ? "본문 전체는 삭제할 수 없습니다. 하나 이상의 구간을 남겨 주세요."
          : "본문 삭제 구간을 적용하지 못했습니다."
      )
      return
    }
    const subtitles = remapSubtitlesAfterBodyCut({
      cues: project.subtitles,
      previousScenes: project.reportScenes,
      nextScenes: plan.scenes,
      deletedSourceStart: start,
      deletedSourceEnd: end,
      deletedCaptionId: input.caption?.id,
      deletedCaptionEnd: input.caption?.end,
      resolveSourceRange: (cue, scenes) =>
        subtitleCueSourceRange(
          cue,
          scenes,
          project.transcript,
          settings.bodySubtitleText
        ),
      isBodyCue: (cue, scenes) => {
        if (!cue.sceneId) return true
        const scene = scenes.find((item) => item.id === cue.sceneId)
        if (!scene) return true
        return reportScenePart(scene, project.productionMode) === "body"
      },
    })
    onProject({
      removedRanges,
      keepRanges: plan.keepRanges,
      reportScenes: plan.scenes,
      subtitles,
      subtitleTimingsLocked: false,
      renderSignature: "",
    })
    setDeletedBodyCutsOpen(true)
    onNote(
      `${input.label} ${time(start)}–${time(end)} 구간을 삭제했습니다. 미리보기를 다시 만들면 영상·음성·자막에 함께 반영됩니다.`
    )
  }

  function deleteBodyTranscriptRange(segment: TranscriptSegment) {
    const speech = transcriptSegmentSpeechBounds(segment)
    deleteBodySourceRange({
      id: segment.id,
      start: speech.start,
      end: speech.end,
      label: "본문",
    })
  }

  function deleteBodySubtitleRange(
    caption: NewsClipProject["subtitles"][number]
  ) {
    const sourceRange = subtitleCueDeletionSourceRange(
      caption,
      project.reportScenes,
      project.transcript,
      settings.bodySubtitleText
    )
    if (!sourceRange) {
      onNote("이 자막의 원본 영상 구간을 찾지 못했습니다.")
      return
    }
    deleteBodySourceRange({
      id: caption.id,
      start: sourceRange.start,
      end: sourceRange.end,
      label: "선택한",
      caption,
    })
  }

  function canDeleteBodySubtitleRange(
    caption: NewsClipProject["subtitles"][number]
  ) {
    if (
      mode !== "preview" ||
      compositionPane !== "body" ||
      project.productionMode !== "buildup2" ||
      !caption.sceneId
    ) {
      return false
    }
    const scene = project.reportScenes.find(
      (item) => item.id === caption.sceneId
    )
    return Boolean(scene && reportSceneAudioMode(scene) === "original")
  }

  function restoreBodyTranscriptRange(rangeId: string) {
    if (!bodyReviewBounds || project.productionMode !== "buildup2") return
    const restoredRange = project.removedRanges.find(
      (range) => range.id === rangeId && !range.restored
    )
    if (!restoredRange) {
      onNote("복원할 본문 구간을 찾지 못했습니다.")
      return
    }
    const removedRanges = project.removedRanges.map((range) =>
      range.id === rangeId ? { ...range, restored: true } : range
    )
    const plan = applyBuildupBodyCuts(
      project.reportScenes,
      bodyReviewBounds,
      removedRanges,
      {
        primarySourceId: project.source?.id ?? "",
        templates: project.reportScenes,
      }
    )
    if (plan.reason) {
      onNote("삭제 구간을 복원하지 못했습니다.")
      return
    }
    const prepared = prepareRenderProject(
      {
        ...project,
        removedRanges,
        keepRanges: plan.keepRanges,
        reportScenes: plan.scenes,
        // 이 호출의 결과는 복원 구간 cue를 찾는 용도다.
        // 현재 수정본을 재생성 결과에 합치지 않도록 빈 배열로 둔다.
        subtitles: [],
        subtitleTimingsLocked: false,
      },
      settings,
      { rebuildSubtitles: true }
    )
    if (prepared.reason) {
      onNote("삭제 구간을 복원하지 못했습니다.")
      return
    }
    const isBodyCue = (
      cue: NewsClipProject["subtitles"][number],
      scenes: NewsClipProject["reportScenes"]
    ) => {
      if (!cue.sceneId) return true
      const scene = scenes.find((item) => item.id === cue.sceneId)
      if (!scene) return true
      return reportScenePart(scene, project.productionMode) === "body"
    }
    const subtitles = restoreSubtitlesAfterBodyRestore({
      cues: project.subtitles,
      generatedCues: prepared.project.subtitles,
      previousScenes: project.reportScenes,
      nextScenes: prepared.project.reportScenes,
      restoredSourceStart: restoredRange.start,
      restoredSourceEnd: restoredRange.end,
      resolveSourceRange: (cue, scenes) =>
        subtitleCueSourceRange(
          cue,
          scenes,
          project.transcript,
          settings.bodySubtitleText
        ),
      isBodyCue,
    })
    onProject({
      removedRanges,
      keepRanges: prepared.project.keepRanges,
      reportScenes: prepared.project.reportScenes,
      subtitles,
      subtitleTimingsLocked: false,
      outputDurationSeconds: prepared.project.outputDurationSeconds,
      renderSignature: "",
    })
    setDeletedBodyCutsOpen(true)
    onNote(
      "삭제한 본문 구간을 복원했습니다. 기존에 수정한 자막은 그대로 유지했습니다."
    )
  }

  function renderDeletedBodyCutsPanel() {
    if (!activeBodyCuts.length) return null
    return (
      <div className="flex flex-col gap-2">
        <button
          type="button"
          aria-expanded={deletedBodyCutsOpen}
          className="flex items-center gap-1.5 text-left text-sm font-medium"
          onClick={() => setDeletedBodyCutsOpen((open) => !open)}
        >
          <ChevronDown
            className={`size-4 shrink-0 text-muted transition-transform ${
              deletedBodyCutsOpen ? "" : "-rotate-90"
            }`}
          />
          <span>삭제된 구간</span>
          <span className="font-normal text-muted tabular-nums">
            {activeBodyCuts.length}
          </span>
        </button>
        {deletedBodyCutsOpen
          ? activeBodyCuts.map((range) => (
              <div
                key={range.id}
                className="flex items-center justify-between gap-4 rounded-xl bg-default/50 px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="text-xs text-muted tabular-nums">
                    {time(range.start)}–{time(range.end)}
                  </p>
                  <p className="truncate text-sm text-muted">
                    {transcriptTextInsideRange(project.transcript, range) ||
                      "삭제한 본문 구간"}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  isDisabled={busy !== ""}
                  onPress={() => restoreBodyTranscriptRange(range.id)}
                >
                  복원
                </Button>
              </div>
            ))
          : null}
      </div>
    )
  }

  function updateReportScene(
    sceneId: string,
    patch: Partial<NewsClipProject["reportScenes"][number]>
  ) {
    const currentScene = project.reportScenes.find(
      (scene) => scene.id === sceneId
    )
    const reportScenes = project.reportScenes.map((scene) =>
      scene.id === sceneId ? { ...scene, ...patch } : scene
    )
    const changesAudioTimeline = currentScene
      ? sceneAudioTimingChanged(project.productionMode, currentScene, patch)
      : false
    if (!changesAudioTimeline) {
      onProject({
        reportScenes,
        subtitles: project.subtitles,
        subtitleTimingsLocked: project.subtitleTimingsLocked,
        renderSignature: "",
      })
      return
    }
    const prepared = rebuildSubtitlesAfterSceneEdit(
      project,
      reportScenes,
      settings
    )
    if (prepared.reason) {
      onProject({ reportScenes })
      return
    }
    onProject({
      reportScenes: prepared.project.reportScenes,
      subtitles: prepared.project.subtitles,
      subtitleTimingsLocked: false,
      outputDurationSeconds: prepared.project.outputDurationSeconds,
      renderSignature: "",
    })
  }

  function saveManualHookRange() {
    if (project.productionMode !== "buildup2" || !project.source?.id) return
    const duration = manualHookRange.end - manualHookRange.start
    if (
      duration < HOOK_MIN_DURATION_SECONDS ||
      duration > HOOK_MAX_DURATION_SECONDS
    ) {
      onNote("훅은 0.8초에서 7초 사이로 선택해 주세요.")
      return
    }

    const hookText = transcriptTextInsideRange(project.transcript, {
      start: manualHookRange.start,
      end: manualHookRange.end,
    })
    const disabledParts = project.disabledParts.filter(
      (part) => part !== "hook"
    )
    const previousHooks = buildupHookScenes(project.reportScenes)
    const previousHook = previousHooks[0]
    const reportScenes = withBuildupColdOpen(
      project.reportScenes,
      {
        text: hookText || "사용자가 지정한 핵심 훅",
        sourceStart: manualHookRange.start,
        sourceEnd: manualHookRange.end,
        score: 100,
        reason: "4번에서 사용자가 직접 지정한 구간",
        suitable: true,
      },
      project.source.id
    ).map((scene) =>
      scene.id === "buildup2-hook"
        ? {
            ...scene,
            crop: previousHook?.crop
              ? { ...previousHook.crop }
              : { ...DEFAULT_SOURCE_SCENE_CROP },
            fit: previousHook?.fit ?? ("cover" as const),
            motion: previousHook?.motion ?? ("none" as const),
          }
        : scene
    )
    const previousDuration = buildupHookDuration(previousHooks)
    const previousEnabled =
      previousHooks.length > 0 && !project.disabledParts.includes("hook")
    onProject({
      reportScenes,
      disabledParts,
      subtitles: replaceCaptionHookSubtitles(
        project.subtitles,
        previousHooks,
        [],
        previousDuration,
        duration
      ),
      subtitleTimingsLocked: project.subtitleTimingsLocked,
      outputDurationSeconds: Math.max(
        0,
        project.outputDurationSeconds -
          (previousEnabled ? previousDuration : 0) +
          duration
      ),
      previewHookUrl: "",
      renderSignature: "",
    })
    setSceneLayoutDrafts((current) => {
      const next = { ...current }
      for (const scene of previousHooks) delete next[scene.id]
      return next
    })
    setHookSelectionMode(false)
    setSelectedHookCaptionIds({})
    setSelectedDirectionSceneId("buildup2-hook")
    onNote("훅 구간을 저장했습니다. 핵심 훅 다시 만들기로 확인하세요.")
  }

  function removeHookRange() {
    if (project.productionMode !== "buildup2") return
    const previousHooks = buildupHookScenes(project.reportScenes)
    const reportScenes = removeBuildupHookScenes(project.reportScenes)
    const disabledParts = [
      ...new Set([...project.disabledParts, "hook" as const]),
    ]
    const previousDuration = buildupHookDuration(previousHooks)
    const retainedSubtitles = replaceCaptionHookSubtitles(
      project.subtitles,
      previousHooks,
      [],
      previousDuration,
      0
    )
    const previousEnabled =
      previousHooks.length > 0 && !project.disabledParts.includes("hook")
    onProject({
      reportScenes,
      disabledParts,
      subtitles: retainedSubtitles,
      subtitleTimingsLocked: project.subtitleTimingsLocked,
      outputDurationSeconds: Math.max(
        0,
        project.outputDurationSeconds - (previousEnabled ? previousDuration : 0)
      ),
      previewHookUrl: "",
      renderSignature: "",
    })
    setSceneLayoutDrafts((current) => {
      const next = { ...current }
      for (const scene of previousHooks) delete next[scene.id]
      return next
    })
    setHookSelectionMode(false)
    setSelectedHookCaptionIds({})
    setSelectedDirectionSceneId("")
    onNote("훅 구간을 제거했습니다.")
  }

  function setSceneVisualContinuation(sceneId: string, enabled: boolean) {
    updateReportScene(sceneId, { continuePreviousVisual: enabled })
    setSceneLayoutDrafts((current) => {
      const next = { ...current }
      delete next[sceneId]
      return next
    })
    onNote(
      enabled
        ? "다음 TTS·자막 구간까지 같은 자료화면을 이어서 사용합니다."
        : "자료화면을 다시 구간별로 분리했습니다."
    )
  }

  function chooseVisualFile(target: VisualUploadTarget) {
    if (visualUploadBusy) return
    visualUploadTargetRef.current = target
    const input = visualFileInputRef.current
    if (!input) {
      onNote("파일 선택창을 열지 못했습니다. 다시 시도해 주세요.")
      return
    }
    input.value = ""
    input.click()
  }

  async function uploadVisualFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    const target = visualUploadTargetRef.current
    event.currentTarget.value = ""
    if (!file) return
    if (!target) {
      onNote("화면 구간을 선택한 뒤 다시 첨부해 주세요.")
      return
    }
    visualUploadTargetRef.current = null

    const targetKey = target.type === "intro" ? "intro" : target.sceneId
    setVisualUploadBusy(targetKey)
    onNote("")
    try {
      const durationPromise = uploadedVisualDuration(file)
      const form = new FormData()
      form.set("file", file)
      form.set("title", file.name.replace(/\.[^.]+$/, ""))
      form.set("channel", "사용자 첨부")
      const response = await fetch("/api/news-clips/source", {
        method: "POST",
        body: form,
      })
      const body = (await response.json().catch(() => null)) as
        (Partial<NewsSource> & { message?: string }) | null
      if (!response.ok || !body?.id || !body.localFile) {
        throw new Error(body?.message || "파일을 첨부하지 못했습니다.")
      }
      const detectedDuration = await durationPromise
      const source = {
        ...(body as NewsSource),
        durationSeconds:
          body.durationSeconds && body.durationSeconds > 0
            ? body.durationSeconds
            : detectedDuration,
      }
      const attachedMediaFit: NewsMediaFit =
        source.mediaType === "image" ? "contain" : "cover"

      if (target.type === "intro") {
        setAttachedVisualSources((current) => ({
          ...current,
          intro: source,
        }))
        setIntroVisualBaseline(
          (current) =>
            current ?? {
              introSourceId: project.introSourceId,
              layout: snapshotIntroLayout(project),
            }
        )
        onProject((current) => ({
          supportingSources: appendSupportingSource(
            current.supportingSources,
            source
          ),
          introSourceId: source.id,
          introStillTimeSeconds: null,
          // 이미지는 원본 전체를 먼저 보이고, 영상만 프레임을 채운다.
          introStillFit: attachedMediaFit,
          introStillZoom: 1,
          introStillX: 50,
          introStillY: 50,
          introMotion: "none",
          subtitles: current.subtitles,
          subtitleTimingsLocked: current.subtitleTimingsLocked,
          renderSignature: "",
        }))
        setIntroLayoutDraft(null)
        setSourceDuration(Math.max(0.1, source.durationSeconds || 12))
        onNote("인트로 화면을 첨부 파일로 교체했습니다.")
        return
      }

      const sourceEnd = Math.max(0.5, source.durationSeconds || 12)
      const baselineScene = project.reportScenes.find(
        (item) => item.id === target.sceneId
      )
      if (!baselineScene) {
        throw new Error("화면 구간을 다시 선택해 주세요.")
      }
      const part = reportScenePart(baselineScene, project.productionMode)
      setAttachedVisualSources((current) => ({
        ...current,
        [target.sceneId]: source,
      }))
      setSceneVisualBaselines((current) => {
        if (current[target.sceneId]) return current
        return {
          ...current,
          [target.sceneId]: {
            sourceId: baselineScene.sourceId,
            visual: baselineScene.visual,
            visualMode: baselineScene.visualMode,
            sourceStart: baselineScene.sourceStart,
            sourceEnd: baselineScene.sourceEnd,
            crop: baselineScene.crop ? { ...baselineScene.crop } : undefined,
            fit: baselineScene.fit,
            motion: baselineScene.motion,
          },
        }
      })
      // 부모 project 반영 전에도 미리보기가 새 구간을 쓰도록 초안을 바로 채운다.
      setSceneLayoutDrafts((current) => ({
        ...current,
        [target.sceneId]: {
          crop: { ...NEUTRAL_SCENE_CROP },
          fit: attachedMediaFit,
          sourceStart: 0,
          sourceEnd,
          motion: "none",
        },
      }))
      onProject((current) => {
        const scenes = current.reportScenes.some(
          (item) => item.id === target.sceneId
        )
          ? current.reportScenes
          : project.reportScenes
        return {
          supportingSources: appendSupportingSource(
            current.supportingSources,
            source
          ),
          reportScenes: scenes.map((item) =>
            item.id === target.sceneId
              ? {
                  ...item,
                  sourceId: source.id,
                  visual: "source",
                  visualMode: "supporting",
                  sourceStart: 0,
                  sourceEnd,
                  // 이미지는 원본 전체를 먼저 보이고, 영상만 프레임을 채운다.
                  crop: { ...NEUTRAL_SCENE_CROP },
                  fit: attachedMediaFit,
                  motion: "none",
                }
              : item
          ),
          subtitles: current.subtitles,
          subtitleTimingsLocked: current.subtitleTimingsLocked,
          renderSignature: "",
        }
      })
      selectDirectionScene(target.sceneId, 0)
      const partLabel =
        part === "hook"
          ? "핵심 훅"
          : part === "lead"
            ? "서두"
            : part === "outro"
              ? "마무리"
              : "본문"
      onNote(
        `${partLabel} 화면에 첨부했습니다. 미리보기 영상에 넣으려면 이 구간을 다시 만들어 주세요.`
      )
    } catch (error) {
      onNote(
        error instanceof Error ? error.message : "파일을 첨부하지 못했습니다."
      )
    } finally {
      setVisualUploadBusy("")
    }
  }

  async function previewVoice() {
    stopVoicePreview()
    const progressKey = "voice-preview"
    const runId = crypto.randomUUID()
    onOperationProgress(progressKey, runId, 1)
    const stopProgressPolling = startNewsTaskProgressPolling(runId, (percent) =>
      onOperationProgress(progressKey, runId, percent)
    )
    setVoiceBusy(true)
    onNote("")
    try {
      const response = await fetch("/api/news-clips/voice-preview", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          voiceId: settings.titleVoice,
          provider: settings.ttsProvider,
          typecastVoiceId: settings.typecastVoiceId,
          ratePercent: settings.titleVoiceRate,
          text:
            project.reportScenes.find((scene) => scene.visual !== "quote")
              ?.narration || "오늘 주요 소식입니다. 자세한 내용 전해드립니다.",
          jobId: runId,
        }),
      })
      const body = (await response.json()) as {
        url?: string
        provider?: "free" | "typecast"
        message?: string
      }
      if (!response.ok || !body.url) {
        onNote(body.message || "TTS 미리듣기를 만들지 못했습니다.")
        return
      }
      const audio = new Audio(body.url)
      onOperationProgress(progressKey, runId, 100)
      voiceAudioRef.current = audio
      audio.addEventListener(
        "ended",
        () => {
          if (voiceAudioRef.current === audio) voiceAudioRef.current = null
          setVoicePlaying(false)
        },
        { once: true }
      )
      const playback = audio.play()
      setVoicePlaying(true)
      await playback
      onNote(
        body.provider === "typecast"
          ? "Typecast 공통 음성을 재생했습니다."
          : "무료 한국어 공통 음성을 재생했습니다."
      )
    } catch {
      stopVoicePreview()
      onNote("TTS 미리듣기를 재생하지 못했습니다.")
    } finally {
      setVoiceBusy(false)
      stopProgressPolling()
      onOperationProgress(progressKey, runId, null)
    }
  }

  function stopVoicePreview() {
    const audio = voiceAudioRef.current
    if (audio) {
      audio.pause()
      audio.currentTime = 0
      voiceAudioRef.current = null
    }
    setVoicePlaying(false)
  }

  function selectProvider(value: string) {
    stopVoicePreview()
    onSettings({
      ttsProvider: value === "free" || value === "typecast" ? value : "auto",
    })
  }

  function selectFreeVoice(value: string) {
    stopVoicePreview()
    onSettings({ titleVoice: newsTtsVoiceById(value).id })
  }

  function selectTypecastVoice(typecastVoiceId: string) {
    stopVoicePreview()
    onSettings({ typecastVoiceId })
  }

  async function render() {
    if (project.previewRevision !== project.editorialRevision) {
      onNote("현재 수정본으로 미리보기를 먼저 만들어 확인해 주세요.")
      return false
    }
    const progressKey = "render"
    const runId = crypto.randomUUID()
    onOperationProgress(progressKey, runId, 1)
    const stopProgressPolling = startNewsTaskProgressPolling(runId, (percent) =>
      onOperationProgress(progressKey, runId, percent)
    )
    onBusy("render")
    onNote("")
    try {
      const response = await fetch("/api/news-clips/render", {
        method: "POST",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        // 수정된 영상 파트는 강제 재생성하되, 승인된 미리보기와
        // TTS·전사 캐시는 보존해 재호출 비용을 막는다.
        body: JSON.stringify({
          project,
          settings,
          force: true,
          finalPlaybackRate,
          jobId: runId,
        }),
      })
      const body = (await response.json()) as {
        message?: string
        outputUrl?: string
        thumbnailUrl?: string
        signature?: string
        titleCardDurationSeconds?: number
        outputDurationSeconds?: number
        finalPlaybackRate?: number
        subtitles?: NewsClipProject["subtitles"]
        reportScenes?: NewsClipProject["reportScenes"]
      }
      if (!response.ok) {
        onNote(body.message || "최종 렌더링을 시작하지 못했습니다.")
        return false
      }
      onOperationProgress(progressKey, runId, 100)
      const patch: Partial<NewsClipProject> = {
        outputUrl: body.outputUrl ?? "",
        thumbnailUrl: body.thumbnailUrl ?? "",
        renderSignature: body.signature ?? "",
        renderSettingsKey: newsRenderSettingsKey(settings),
        titleCardDurationSeconds:
          body.titleCardDurationSeconds ?? project.titleCardDurationSeconds,
        outputDurationSeconds:
          body.outputDurationSeconds ?? project.outputDurationSeconds,
        finalPlaybackRate: normalizeFinalPlaybackRate(
          body.finalPlaybackRate ?? finalPlaybackRate
        ),
        subtitles: preservePreviewSubtitleEdits(
          project.subtitles,
          body.subtitles,
          project.subtitleTimingsLocked,
          {
            acceptRenderedLockedTimings: project.productionMode === "report",
          }
        ),
        subtitleTimingsLocked: project.productionMode !== "report",
        reportScenes: body.reportScenes ?? project.reportScenes,
        finalRevision: project.editorialRevision,
        youtubeVideoId: "",
        youtubeUploadUrl: "",
      }
      let finalizedProject = { ...project, ...patch }
      let youtubeThumbnailApplied: boolean | null = null
      if (settings.youtubeAutoUpload) {
        const uploaded = await uploadYoutube(
          finalizedProject,
          scheduleForUpload(finalizedProject.youtubeScheduledAt)
        )
        if (uploaded) {
          youtubeThumbnailApplied = uploaded.thumbnailApplied
          const uploadPatch = {
            youtubeVideoId: uploaded.videoId,
            youtubeUploadUrl: uploaded.url,
          }
          finalizedProject = { ...finalizedProject, ...uploadPatch }
          Object.assign(patch, uploadPatch)
        }
      }
      onProject(patch)
      const saved = await Promise.resolve(onFinalized(finalizedProject)).catch(
        () => false
      )
      onNote(
        saved
          ? finalizedProject.youtubeUploadUrl
            ? youtubeThumbnailApplied === false
              ? "최종본은 업로드했지만 첫 화면 썸네일은 적용하지 못했습니다."
              : "첫 화면을 썸네일로 적용해 YouTube에 예약 업로드했습니다."
            : body.message || "최종본을 만들었습니다."
          : "영상은 완성했지만 저장하지 못했습니다."
      )
      return true
    } catch {
      onNote("최종 렌더링을 시작하지 못했습니다.")
      return false
    } finally {
      onBusy("")
      stopProgressPolling()
      onOperationProgress(progressKey, runId, null)
    }
  }

  async function uploadYoutube(
    target = project,
    publishAt = scheduleForUpload(
      target.youtubeScheduledAt || nextKoreaUploadSlot()
    )
  ) {
    const progressKey = "youtube-upload"
    const runId = crypto.randomUUID()
    onOperationProgress(progressKey, runId, 1)
    const stopProgressPolling = startNewsTaskProgressPolling(runId, (percent) =>
      onOperationProgress(progressKey, runId, percent)
    )
    setYoutubeBusy(true)
    try {
      const response = await fetch("/api/news-clips/upload/youtube", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          project: target,
          scheduledAt: publishAt,
          jobId: runId,
        }),
      })
      const body = (await response.json()) as {
        message?: string
        code?: string
        videoId?: string
        url?: string
        thumbnailApplied?: boolean
      }
      if (!response.ok || !body.videoId || !body.url) {
        setYoutubeReconnectRequired(
          body.code === "youtube-not-connected" ||
            body.code === "youtube-refresh-failed"
        )
        onNote(body.message || "YouTube에 업로드하지 못했습니다.")
        return null
      }
      setYoutubeReconnectRequired(false)
      onOperationProgress(progressKey, runId, 100)
      return {
        videoId: body.videoId,
        url: body.url,
        thumbnailApplied: body.thumbnailApplied === true,
      }
    } catch {
      onNote("YouTube에 업로드하지 못했습니다.")
      return null
    } finally {
      setYoutubeBusy(false)
      stopProgressPolling()
      onOperationProgress(progressKey, runId, null)
    }
  }

  async function downloadOutputAsset(type: "video" | "thumbnail", url: string) {
    if (!url || downloadBusy) return
    setDownloadBusy(type)
    onNote("")
    const extension = type === "video" ? "mp4" : "png"
    const suffix = type === "video" ? "영상" : "썸네일"
    const fileName = `${safeDownloadFileStem(project.title)}-${suffix}.${extension}`
    const downloadUrl = `/api/news-clips/download?projectId=${encodeURIComponent(
      project.id
    )}&type=${type}&name=${encodeURIComponent(fileName)}`
    try {
      const response = await fetch(downloadUrl, { cache: "no-store" })
      if (!response.ok) throw new Error("download failed")
      const objectUrl = URL.createObjectURL(await response.blob())
      triggerBrowserDownload(objectUrl, fileName)
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1_000)
      onNote(`${suffix} 다운로드를 시작했습니다.`)
    } catch {
      onNote(`${suffix}을 내려받지 못했습니다. 다시 시도해 주세요.`)
    } finally {
      setDownloadBusy("")
    }
  }

  async function uploadFinalToYoutube() {
    if (youtubeReconnectRequired) {
      window.location.href = youtubeReconnectUrl
      return
    }
    const reuploading = Boolean(project.youtubeUploadUrl)
    const youtubeScheduledAt = scheduledAtDraft.trim() || savedScheduledAt
    const targetProject = { ...project, youtubeScheduledAt }
    if (youtubeScheduledAt !== project.youtubeScheduledAt) {
      onProject({ youtubeScheduledAt })
    }
    const uploaded = await uploadYoutube(
      targetProject,
      scheduleForUpload(youtubeScheduledAt)
    )
    if (!uploaded) return
    const patch = {
      youtubeScheduledAt,
      youtubeVideoId: uploaded.videoId,
      youtubeUploadUrl: uploaded.url,
    }
    const uploadedProject = { ...targetProject, ...patch }
    onProject(patch)
    await Promise.resolve(onFinalized(uploadedProject)).catch(() => false)
    onNote(
      uploaded.thumbnailApplied
        ? reuploading
          ? "첫 화면을 썸네일로 적용해 YouTube에 새 영상으로 다시 업로드했습니다."
          : "첫 화면을 썸네일로 적용해 YouTube에 예약 업로드했습니다."
        : reuploading
          ? "새 영상으로 다시 업로드했지만 첫 화면 썸네일은 적용하지 못했습니다."
          : "YouTube 업로드는 완료했지만 첫 화면 썸네일은 적용하지 못했습니다."
    )
  }

  function saveYoutubeSchedule() {
    if (!scheduledAtDraft.trim()) return
    onProject({ youtubeScheduledAt: scheduledAtDraft })
    onNote("YouTube 공개 시각을 저장했습니다.")
  }

  function updateYoutubeScheduleDraft(value: string) {
    setScheduledAtChoice({
      projectId: project.id,
      savedAt: project.youtubeScheduledAt,
      value,
    })
  }

  const heading =
    project.productionMode === "report" && mode === "script"
      ? { title: "대본 작성" }
      : project.productionMode === "report" && mode === "preview"
        ? { title: "영상 검수" }
        : REVIEW_STEP_COPY[mode]
  const reportScriptOnly =
    mode === "script" && project.productionMode === "report"
  const partPreviewUrl =
    compositionPane === "all"
      ? project.previewUrl
      : compositionPane === "intro"
        ? project.previewIntroUrl
        : compositionPane === "hook"
          ? project.previewHookUrl
          : compositionPane === "lead"
            ? project.previewLeadUrl
            : compositionPane === "body"
              ? project.previewBodyUrl
              : project.previewOutroUrl
  const previewSceneParts = splitScenesByClipPart(
    project.reportScenes,
    project.productionMode
  )
  const previewSubtitleParts = partitionSubtitlesByPart(
    project.subtitles,
    previewSceneParts.lead,
    previewSceneParts.body,
    previewSceneParts.hook
  )
  const hookCaptions = previewSubtitleParts.hook
  const leadCaptions = previewSubtitleParts.lead
  const bodyCaptions = previewSubtitleParts.body
  const outroCaptions = previewSubtitleParts.outro
  const paneCaptions =
    compositionPane === "all"
      ? project.subtitles
      : compositionPane === "outro"
        ? outroCaptions
        : compositionPane === "hook"
          ? hookCaptions
          : compositionPane === "lead"
            ? leadCaptions
            : compositionPane === "body"
              ? bodyCaptions
              : []
  const hookSelectableCaptionRanges = new Map(
    bodyCaptions.flatMap((caption) => {
      const range = subtitleCueSourceRange(
        caption,
        project.reportScenes,
        project.transcript,
        settings.bodySubtitleText
      )
      return range ? [[caption.id, range] as const] : []
    })
  )
  const selectedHookCaptions = bodyCaptions.flatMap((caption) => {
    if (!selectedHookCaptionIds[caption.id]) return []
    const range = hookSelectableCaptionRanges.get(caption.id)
    return range
      ? [
          {
            ...caption,
            sourceStart: range.start,
            sourceEnd: range.end,
          },
        ]
      : []
  })
  const captionHookSelection = buildCaptionHookSelection(
    selectedHookCaptions,
    project.source?.id ?? ""
  )

  function toggleHookCaption(captionId: string) {
    setSelectedHookCaptionIds((current) => {
      const next = { ...current }
      if (next[captionId]) delete next[captionId]
      else next[captionId] = true
      return next
    })
  }

  function cancelHookCaptionSelection() {
    setHookSelectionMode(false)
    setSelectedHookCaptionIds({})
  }

  function saveCaptionHookSelection() {
    if (project.productionMode !== "buildup2" || !project.source?.id) return
    if (!selectedHookCaptions.length) {
      onNote("훅으로 사용할 본문 자막을 선택해 주세요.")
      return
    }
    if (!isCaptionHookDurationValid(captionHookSelection.durationSeconds)) {
      onNote("선택한 훅의 전체 길이는 0.8초에서 7초 사이여야 합니다.")
      return
    }

    const previousHooks = buildupHookScenes(project.reportScenes)
    const previousDuration = buildupHookDuration(previousHooks)
    const bodyScenes = splitScenesByClipPart(
      project.reportScenes,
      project.productionMode
    ).body
    const nextHookScenes = captionHookSelection.scenes.map((scene) => {
      const sourceScene = bodyScenes.find(
        (item) =>
          item.sourceEnd > scene.sourceStart &&
          item.sourceStart < scene.sourceEnd
      )
      return {
        ...scene,
        sourceId: sourceScene?.sourceId || project.source?.id,
        ...(sourceScene?.crop ? { crop: { ...sourceScene.crop } } : {}),
        ...(sourceScene?.fit ? { fit: sourceScene.fit } : {}),
        ...(sourceScene?.motion ? { motion: sourceScene.motion } : {}),
      }
    })
    const scenesWithoutHook = removeBuildupHookScenes(project.reportScenes)
    const leadIndex = scenesWithoutHook.findIndex(
      (scene) => reportScenePart(scene, project.productionMode) === "lead"
    )
    const insertionIndex = leadIndex < 0 ? 0 : leadIndex
    const reportScenes = [
      ...scenesWithoutHook.slice(0, insertionIndex),
      ...nextHookScenes,
      ...scenesWithoutHook.slice(insertionIndex),
    ]
    const subtitles = replaceCaptionHookSubtitles(
      project.subtitles,
      previousHooks,
      captionHookSelection.subtitles,
      previousDuration,
      captionHookSelection.durationSeconds
    )
    const disabledParts = project.disabledParts.filter(
      (part) => part !== "hook"
    )

    onProject({
      reportScenes,
      subtitles,
      disabledParts,
      subtitleTimingsLocked: true,
      outputDurationSeconds: Math.max(
        0,
        project.outputDurationSeconds -
          previousDuration +
          captionHookSelection.durationSeconds
      ),
      previewHookUrl: "",
      renderSignature: "",
    })
    setSceneLayoutDrafts((current) => {
      const next = { ...current }
      for (const scene of previousHooks) delete next[scene.id]
      return next
    })
    setSelectedDirectionSceneId(nextHookScenes[0]?.id ?? "")
    cancelHookCaptionSelection()
    onNote(
      `본문 자막 ${selectedHookCaptions.length}개를 핵심 훅으로 설정했습니다. 핵심 훅 다시 만들기로 확인하세요.`
    )
  }
  // 4번: 구간별 클립 재생. 5번: 합본·최종본.
  const showPartPreview = mode === "preview"
  const renderedVideoUrl =
    mode === "final"
      ? project.outputUrl || project.previewUrl
      : showPartPreview
        ? partPreviewUrl || project.previewUrl || ""
        : ""
  const finalStageLabel = project.outputUrl
    ? "최종본"
    : project.previewUrl
      ? "미리보기"
      : "대기"
  const partPreviewLabel =
    compositionPane === "all"
      ? "전체 초안"
      : compositionPane === "intro"
        ? "인트로"
        : compositionPane === "hook"
          ? "핵심 훅"
          : compositionPane === "lead"
            ? "서두"
            : compositionPane === "body"
              ? "본문"
              : "마무리"
  const optionalPane: NewsOptionalPart | null =
    compositionPane === "intro" ||
    compositionPane === "hook" ||
    compositionPane === "lead" ||
    compositionPane === "outro"
      ? compositionPane
      : null
  const optionalPaneEnabled = optionalPane
    ? newsOptionalPartEnabled(project, optionalPane)
    : true
  const coldOpenAvailable = buildupHookScenes(project.reportScenes).length > 0
  const manualHookScene: NewsReportScene = {
    id: "buildup2-hook",
    narration: "",
    part: "hook",
    audioMode: "original",
    visualMode: "quote",
    visual: "quote",
    sourceId: project.source?.id,
    sourceStart: manualHookRange.start,
    sourceEnd: manualHookRange.end,
    crop: { ...DEFAULT_SOURCE_SCENE_CROP },
    fit: "cover",
    motion: "none",
  }
  const manualHookText = transcriptTextInsideRange(project.transcript, {
    start: manualHookRange.start,
    end: manualHookRange.end,
  })
  const manualHookSourceDuration = Math.max(
    0.1,
    project.source?.durationSeconds ?? 0,
    project.transcript.reduce(
      (maximum, segment) => Math.max(maximum, segment.end),
      0
    ),
    project.candidates.reduce(
      (maximum, candidate) => Math.max(maximum, candidate.sourceEnd),
      0
    )
  )

  function setOptionalPaneEnabled(part: NewsOptionalPart, enabled: boolean) {
    if (part === "hook" && project.productionMode === "report") return
    const disabledParts = enabled
      ? project.disabledParts.filter((item) => item !== part)
      : [...new Set([...project.disabledParts, part])]
    const label =
      part === "intro"
        ? "인트로"
        : part === "hook"
          ? "핵심 훅"
          : part === "lead"
            ? "서두"
            : "마무리"
    onProject({ disabledParts })
    onNote(
      `${label} 구간을 ${enabled ? "켰어." : "껐어."} 전체 다시 만들기에 반영돼.`
    )
  }
  const uploadAt = scheduleForUpload(scheduledAtDraft)
  const scheduleInWindow =
    inKoreaUploadWindow(scheduledAtDraft) && uploadAt === scheduledAtDraft

  function draftProjectForPreview(): NewsClipProject | null {
    let draft = commitPendingLayoutDrafts(project)
    if (draft.productionMode === "report" && draft.subtitleTimingsLocked) {
      draft = { ...draft, subtitleTimingsLocked: false }
    }
    if (titleDirty) {
      if (!titleValid) {
        onNote(
          titleComplete
            ? "인트로 제목 폭이 초과됐습니다. 길이를 줄여 주세요."
            : "인트로 제목 1단·2단을 모두 입력해 주세요."
        )
        return null
      }
      if (mode !== "script") {
        finishTitleEdit(titleDraft)
        // finishTitleEdit가 프로젝트 revision을 한 번 올린다.
        // 렌더 요청 draft도 같은 revision을 써야 완료 응답이
        // 이전 미리보기로 오판되어 버려지지 않는다.
        draft = {
          ...draft,
          editorialRevision: draft.editorialRevision + 1,
        }
      }
      draft = {
        ...draft,
        title: titleDraft,
        metadata: {
          ...draft.metadata,
          youtubeTitle: titleDraft.replace(/\s*\n\s*/g, " "),
        },
      }
    }
    if (reportScriptDirty && draft.productionMode !== "buildup2") {
      const bounds = reportSourceBounds(draft)
      const completeReportScript = composePartScripts(
        "report",
        leadScriptDraft,
        bodyScriptDraft,
        outroScriptDraft
      )
      const reportScenes = assembleReportPartScenes({
        lead: leadScriptDraft,
        body: bodyScriptDraft,
        outro: outroScriptDraft,
        scenes: draft.reportScenes,
        transcript: draft.transcript,
        sourceStart: bounds.start,
        sourceEnd: bounds.end,
        sourceId: draft.source?.id ?? "",
      })
      const prepared = prepareRenderProject(
        {
          ...draft,
          reportScript: completeReportScript,
          reportScenes,
          subtitles: [],
        },
        settings,
        { rebuildSubtitles: true }
      )
      if (prepared.reason) {
        onNote(
          prepared.reason === "report-scenes-required"
            ? "화면 구성 장면이 없습니다. 대본을 저장해 장면을 만들어 주세요."
            : "미리보기 전에 장면·대본을 확인해주세요."
        )
        return null
      }
      draft = {
        ...prepared.project,
        titleCardDurationSeconds: 0,
        subtitleTimingsLocked: false,
      }
    } else if (reportScriptDirty) {
      const isBuildup2 = true
      const scriptForSave =
        mode === "preview" || mode === "script"
          ? composedPartScript
          : reportScriptDraft
      const completeReportScript = ensureReportEndCta(
        scriptForSave,
        draft.title,
        draft.selectedIssue?.keywords
      )
      const { body: bodyScript, cta: endCtaText } =
        splitEndCtaFromScript(completeReportScript)
      const candidate = draft.candidates.find(
        (item) => item.id === draft.selectedCandidateId
      )
      if (!candidate) {
        onNote("선택된 후보 구간이 없습니다.")
        return null
      }
      const draftAngle = draft.angleOptions.find(
        (item) => item.id === draft.selectedAngleId
      )
      const lockedBounds =
        isBuildup2 && draftAngle && angleHasLockedRange(draftAngle)
          ? {
              start: Math.min(draftAngle.sourceStart, draftAngle.sourceEnd),
              end: Math.max(draftAngle.sourceStart, draftAngle.sourceEnd),
            }
          : null
      const highlightBounds =
        lockedBounds ??
        buildup2HighlightBounds(
          draft.reportScenes,
          candidate.sourceStart,
          candidate.sourceEnd
        )
      const bodyScenes = isBuildup2
        ? buildBuildup2Scenes(
            bodyScript || completeReportScript,
            highlightBounds.start,
            highlightBounds.end,
            draft.transcript,
            draft.source?.id ?? "",
            draft.reportScenes,
            lockedBounds
              ? {
                  startFloor: lockedBounds.start,
                  endCeiling: lockedBounds.end,
                }
              : undefined
          )
        : buildReportScenes(
            bodyScript || completeReportScript,
            draft.transcript,
            candidate.sourceStart,
            candidate.sourceEnd,
            draft.reportScenes,
            draft.source?.id ?? ""
          )
      if (mode !== "script") {
        finishReportScript(scriptForSave)
        draft = {
          ...draft,
          editorialRevision: draft.editorialRevision + 1,
        }
      }
      const prepared = prepareRenderProject(
        {
          ...draft,
          reportScript: completeReportScript,
          reportScenes: appendEndCtaScenes(
            [
              ...bodyScenes,
              ...draft.reportScenes.filter((scene) => isEndCtaScene(scene)),
            ],
            endCtaText,
            draft.source?.id ?? ""
          ),
          subtitles: [],
        },
        settings,
        { rebuildSubtitles: true }
      )
      if (prepared.reason) {
        onNote(
          prepared.reason === "report-scenes-required"
            ? "화면 구성 장면이 없습니다. 대본을 저장해 장면을 만들어 주세요."
            : "미리보기 전에 장면·대본을 확인해주세요."
        )
        return null
      }
      draft = {
        ...prepared.project,
        titleCardDurationSeconds: 0,
        subtitleTimingsLocked: false,
      }
    }
    const preparedDraft = prepareRenderProject(draft, settings, {
      // 확정된 자막을 다시 만들 때는 저장된 문구와 연결된 영상 구간을
      // 렌더 직전 정규화 과정에서도 다시 구성하지 않는다.
      lockTimeline: draft.subtitleTimingsLocked,
    })
    if (preparedDraft.reason) {
      onNote(
        preparedDraft.reason === "report-scenes-required"
          ? "화면 구성 장면이 없습니다. 대본을 저장해 장면을 만들어 주세요."
          : "미리보기 전에 장면·대본을 확인해주세요."
      )
      return null
    }
    return preparedDraft.project
  }

  async function remakePreview(part: NewsPreviewPart) {
    if (busyMatches(busy, "preview")) {
      if (remakingPreviewPart === part) onCancelPreview()
      return
    }
    const draft = draftProjectForPreview()
    if (!draft) return
    setRemakingPreviewPart(part)
    try {
      // 잠금을 유지해야 서두에 붙인 화면·크롭이 다시 만들기에 덮이지 않는다.
      // 새 TTS 자막 칸은 preservePreviewSubtitleEdits가 잠긴 상태에서도 받는다.
      await onPreview(
        true,
        {
          ...draft,
          subtitleTimingsLocked: Boolean(
            draft.subtitleTimingsLocked && draft.subtitles.length
          ),
        },
        part
      )
    } finally {
      setRemakingPreviewPart(null)
    }
  }

  async function createPreviewAndContinue() {
    const prepared = draftProjectForPreview()
    if (!prepared) return
    const cleanedTranscript = bodyReviewBounds
      ? clearLegacyAutomaticCaptionBoundaries(
          prepared.transcript,
          bodyReviewBounds
        )
      : prepared.transcript
    const removedLegacyAutoBoundary = cleanedTranscript !== prepared.transcript
    const preparedDraft = removedLegacyAutoBoundary
      ? { ...prepared, transcript: cleanedTranscript }
      : prepared
    const changed = titleDirty || reportScriptDirty || removedLegacyAutoBoundary
    const draft = changed
      ? {
          ...preparedDraft,
          editorialRevision: project.editorialRevision + 1,
          updatedAt: new Date().toISOString(),
        }
      : preparedDraft
    if (changed) onProject(draft)
    // 자동 구간은 실제 단어 시간과 문장 의미를 기준으로 짧게 구성한다.
    // 사용자가 저장·합치기·나누기로 확정한 경계만 transcript에 남아 우선된다.
    const created = await onPreview(true, {
      ...draft,
      subtitles: [],
      subtitleTimingsLocked: false,
    })
    if (created) onNext()
  }

  async function confirmScriptAndContinue() {
    const prepared = draftProjectForPreview()
    if (!prepared) return
    const changed = titleDirty || reportScriptDirty
    const draft = changed
      ? {
          ...prepared,
          editorialRevision: project.editorialRevision + 1,
          updatedAt: new Date().toISOString(),
        }
      : prepared
    if (changed) {
      if (titleDirty) titleReviewDirtyRef.current = false
      if (reportScriptDirty) scriptReviewDirtyRef.current = false
      onProject(draft)
    }
    const visualDraft = await onPrepareVisualAssets(draft)
    if (!visualDraft) return
    const created = await onPreview(true, {
      ...visualDraft,
      subtitles: [],
      subtitleTimingsLocked: false,
    })
    if (created) onNext()
  }

  const audioSettingsCard = (
    <Card>
      <Card.Header className="min-h-16 border-b border-separator pb-4">
        <Card.Title className={cardTitleClass}>
          {mode === "preview" ? "전체 음향 설정" : "음향 설정"}
        </Card.Title>
        {mode === "preview" ? (
          <Card.Description className={cardDescriptionClass}>
            인트로·서두·본문·마무리 전체에 공통으로 적용됩니다.
          </Card.Description>
        ) : null}
      </Card.Header>
      <Card.Content className="flex flex-col gap-6">
        <section className="flex flex-col gap-4">
          <h4 className={sectionTitleClass}>TTS</h4>
          <label className="flex max-w-md flex-col gap-2">
            <span className="text-sm font-medium">TTS 제공자</span>
            <select
              aria-label="대본 공통 TTS 제공자"
              value={settings.ttsProvider}
              className={`${field} h-[42px]`}
              onChange={(event) => selectProvider(event.currentTarget.value)}
            >
              <option value="auto">자동 · Typecast 우선</option>
              <option value="free">무료 TTS</option>
              <option value="typecast">Typecast</option>
            </select>
          </label>
          <div
            className={`grid items-end gap-3 ${
              settings.ttsProvider === "auto"
                ? "md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_11rem]"
                : "md:grid-cols-[minmax(0,1fr)_11rem]"
            }`}
          >
            {settings.ttsProvider !== "free" ? (
              <label className="flex min-w-0 flex-col gap-2">
                <span className="text-sm font-medium">Typecast 목소리</span>
                <select
                  aria-label="등록된 Typecast 목소리"
                  value={settings.typecastVoiceId}
                  className={`${field} h-[42px]`}
                  onChange={(event) =>
                    selectTypecastVoice(event.currentTarget.value)
                  }
                >
                  {settings.typecastVoices.map((voice) => (
                    <option key={voice.id} value={voice.voiceId}>
                      {voice.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {settings.ttsProvider !== "typecast" ? (
              <label className="flex min-w-0 flex-col gap-2">
                <span className="text-sm font-medium">
                  {settings.ttsProvider === "auto"
                    ? "무료 대체 음성"
                    : "무료 TTS 목소리"}
                </span>
                <select
                  aria-label="무료 TTS 목소리"
                  value={newsTtsVoiceById(settings.titleVoice).id}
                  className={`${field} h-[42px]`}
                  onChange={(event) =>
                    selectFreeVoice(event.currentTarget.value)
                  }
                >
                  {NEWS_TTS_VOICES.map((voice) => (
                    <option key={voice.id} value={voice.id}>
                      {voice.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <Button
              variant="outline"
              className="h-[42px] w-full justify-center"
              isDisabled={voiceBusy && !voicePlaying}
              onPress={() => {
                if (voicePlaying) {
                  stopVoicePreview()
                  onNote("TTS 미리듣기를 멈췄습니다.")
                } else {
                  void previewVoice()
                }
              }}
            >
              {voiceBusy ? (
                <LoadingButtonLabel
                  loading
                  label="음성 미리듣기"
                  loadingLabel="음성 생성 중"
                  progress={voiceProgress}
                />
              ) : voicePlaying ? (
                <span className="inline-flex items-center gap-2">
                  <Square className="size-4 fill-current" />
                  미리듣기 멈추기
                </span>
              ) : (
                <span className="inline-flex items-center gap-2">
                  <Play className="size-4" />
                  음성 미리듣기
                </span>
              )}
            </Button>
          </div>
        </section>
      </Card.Content>
    </Card>
  )
  const commonSourceCreditField = (
    <div className="flex min-w-0 flex-col gap-2">
      <label
        htmlFor="news-clip-common-source-credit"
        className="text-sm font-medium"
      >
        공통 출처
      </label>
      <div className="flex min-w-0 items-center gap-2">
        <input
          id="news-clip-common-source-credit"
          value={sourceCreditDraft}
          maxLength={120}
          placeholder="예: 전원책TV망명방송"
          onChange={(event) => setSourceCreditDraft(event.currentTarget.value)}
          className={field}
        />
        <Button
          className="shrink-0"
          size="sm"
          isDisabled={!sourceCreditDirty || busy !== ""}
          onPress={saveCommonSourceCredit}
        >
          저장
        </Button>
      </div>
    </div>
  )

  return (
    <>
      <input
        ref={visualFileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif,.gif,video/*,.mkv,.m4v,.mov,.mp4"
        className="sr-only"
        aria-label="화면 파일 첨부"
        onChange={(event) => void uploadVisualFile(event)}
      />
      <div className="flex min-h-0 w-full flex-1 flex-col overflow-hidden">
        <header className={stepHeaderClassName}>
          <div className={stepHeaderContentClassName}>
            <h2 className="truncate text-xl leading-7 font-semibold">
              {heading.title}
            </h2>
            <div className={stepHeaderActionsClassName}>
              <HistorySaveButton
                {...historySave}
                className={stepHeaderActionButtonClassName}
              />
              {mode === "script" ? (
                <Button
                  className={stepHeaderActionButtonClassName}
                  isDisabled={
                    busyMatches(busy, "preview")
                      ? false
                      : busy !== "" ||
                        !project.title ||
                        !project.reportScript ||
                        !titleValid
                  }
                  onPress={() => {
                    if (busyMatches(busy, "preview")) {
                      onCancelPreview()
                      return
                    }
                    if (project.productionMode === "report") {
                      void confirmScriptAndContinue()
                    } else {
                      void createPreviewAndContinue()
                    }
                  }}
                >
                  {busyMatches(busy, "preview") ? (
                    previewCancelLabel(previewProgress)
                  ) : project.productionMode === "report" ? (
                    <LoadingButtonLabel
                      loading={busyMatches(busy, "visual-assets")}
                      label="영상 만들기"
                      loadingLabel="자료 찾는 중"
                      progress={busyProgress}
                    />
                  ) : (
                    "미리보기 만들기"
                  )}
                </Button>
              ) : null}
              {mode === "direction" ? (
                <Button
                  className={stepHeaderActionButtonClassName}
                  isDisabled={
                    busyMatches(busy, "preview")
                      ? false
                      : buttonBusyDisabled(busy, "preview") ||
                        project.reportScenes.length === 0
                  }
                  onPress={() => {
                    if (busyMatches(busy, "preview")) {
                      onCancelPreview()
                      return
                    }
                    void createPreviewAndContinue()
                  }}
                >
                  {busyMatches(busy, "preview")
                    ? previewCancelLabel(previewProgress)
                    : "초안 만들기"}
                </Button>
              ) : null}
              {mode === "preview" ? (
                <>
                  <select
                    aria-label="배속"
                    value={finalPlaybackRate}
                    onChange={(event) =>
                      setFinalPlaybackChoice({
                        projectId: project.id,
                        rate: normalizeFinalPlaybackRate(
                          event.currentTarget.value
                        ),
                      })
                    }
                    className={`${stepHeaderActionButtonClassName} rounded-xl border border-separator bg-background px-3 text-sm outline-none focus:border-foreground/40`}
                  >
                    {FINAL_PLAYBACK_RATES.map((rate) => (
                      <option key={rate} value={rate}>
                        {rate === 1
                          ? "원배속 1.0배"
                          : `배속 ${rate.toFixed(1)}배`}
                      </option>
                    ))}
                  </select>
                  <Button
                    className={stepHeaderActionButtonClassName}
                    isDisabled={
                      busy !== "" ||
                      Boolean(previewBlockedReason) ||
                      !previewIsCurrent ||
                      (settings.youtubeAutoUpload && scheduledAtDirty)
                    }
                    onPress={() => {
                      void render().then((ok) => {
                        if (ok) onNext()
                      })
                    }}
                  >
                    <LoadingButtonLabel
                      loading={busyMatches(busy, "render")}
                      label={
                        project.outputUrl ? "다시 만들기" : "최종본 만들기"
                      }
                      loadingLabel={
                        project.outputUrl
                          ? "다시 만드는 중"
                          : "최종본 만드는 중"
                      }
                      progress={finalRenderProgress}
                    />
                  </Button>
                </>
              ) : null}
              {mode === "final" ? (
                <Button
                  className={stepHeaderActionButtonClassName}
                  isDisabled={youtubeBusy || !finalOutputReady}
                  onPress={() => void uploadFinalToYoutube()}
                >
                  <LoadingButtonLabel
                    loading={youtubeBusy}
                    label={
                      youtubeReconnectRequired
                        ? "유튜브 다시 연결"
                        : project.youtubeUploadUrl
                          ? "다시 올리기"
                          : "유튜브 올리기"
                    }
                    loadingLabel="업로드 중"
                    progress={youtubeProgress}
                  />
                </Button>
              ) : null}
            </div>
          </div>
        </header>
        <div className={`${stepBodyClassName} lg:overflow-hidden`}>
          <div
            className={`${workspacePageContentClassName} flex h-full flex-col gap-4`}
          >
            {mode === "preview" ? (
              <div className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Button
                    size="sm"
                    variant={sourcePanelOpen ? "secondary" : "outline"}
                    onPress={() => setSourcePanelOpen((open) => !open)}
                  >
                    출처
                  </Button>
                  <Button
                    size="sm"
                    variant={audioPanelOpen ? "secondary" : "outline"}
                    onPress={() => setAudioPanelOpen((open) => !open)}
                  >
                    음향 설정
                  </Button>
                  {project.productionMode === "report" ? (
                    <Button
                      size="sm"
                      variant="outline"
                      isDisabled={buttonBusyDisabled(busy, "reselect")}
                      onPress={() => void onReselect("all")}
                    >
                      <LoadingButtonLabel
                        loading={busyMatches(busy, "reselect")}
                        label="전체 재작성"
                        loadingLabel="재작성 중"
                        progress={busyProgress}
                      />
                    </Button>
                  ) : null}
                </div>
                {sourcePanelOpen ? commonSourceCreditField : null}
                {audioPanelOpen ? audioSettingsCard : null}
              </div>
            ) : null}
            {mode === "preview" ? (
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
                <SegmentedTabs
                  ariaLabel="미리보기 구간"
                  value={compositionPane}
                  onChange={setCompositionPane}
                  items={[
                    { id: "all", label: "전체" },
                    { id: "intro", label: "인트로" },
                    ...(project.productionMode === "buildup2"
                      ? [{ id: "hook" as const, label: "핵심 훅" }]
                      : []),
                    { id: "lead", label: "서두" },
                    { id: "body", label: "본문" },
                    { id: "outro", label: "마무리" },
                  ]}
                />
                {optionalPane ? (
                  <div className="ml-auto">
                    <Switch
                      aria-label={`${partPreviewLabel} 사용`}
                      isSelected={optionalPaneEnabled}
                      isDisabled={
                        busy !== "" ||
                        (optionalPane === "hook" && !coldOpenAvailable)
                      }
                      onChange={(enabled) =>
                        setOptionalPaneEnabled(optionalPane, enabled)
                      }
                    >
                      <Switch.Content>
                        <Switch.Control>
                          <Switch.Thumb />
                        </Switch.Control>
                        {optionalPane === "hook" && !coldOpenAvailable
                          ? "구간 미설정"
                          : optionalPaneEnabled
                            ? `${partPreviewLabel} 사용`
                            : `${partPreviewLabel} 사용 안 함`}
                      </Switch.Content>
                    </Switch>
                  </div>
                ) : null}
              </div>
            ) : null}
            {mode === "script" && !reportScriptOnly ? (
              <SegmentedTabs
                ariaLabel="프레임 미리보기"
                className="shrink-0"
                value={frameMode}
                onChange={setFrameMode}
                items={[
                  { id: "title", label: "제목 프레임" },
                  { id: "body", label: "자막 프레임" },
                ]}
              />
            ) : null}
            <div
              className={`grid min-h-0 w-full flex-1 gap-5 lg:grid-rows-[minmax(0,1fr)] ${
                reportScriptOnly
                  ? "lg:grid-cols-1"
                  : "lg:grid-cols-[minmax(0,360px)_minmax(0,1fr)]"
              }`}
            >
              {!reportScriptOnly ? (
                <div className="flex min-h-0 w-full flex-col gap-4 lg:overflow-y-auto lg:overscroll-contain lg:pr-1">
                  {mode === "script" ? (
                    <NewsFramePreview
                      mode={frameMode}
                      title={titleDraft}
                      subtitle={
                        selectedSubtitle?.text ||
                        "아나운서 음성에 맞춰 자막이 표시됩니다"
                      }
                      sourceCredit={
                        frameMode === "body" ? commonSourceCreditText : ""
                      }
                      settings={settings}
                      zoom={bodyPreviewCrop.zoom}
                      className="w-full"
                      backgroundContent={
                        frameMode === "title" && introVideoUrl ? (
                          <PositionedMediaVideo
                            videoRef={scriptFrameVideoRef}
                            src={introVideoUrl}
                            fit={introLayout.introStillFit}
                            zoom={introMediaZoom}
                            positionX={introLayout.introStillX}
                            positionY={introLayout.introStillY}
                            mediaStyle={introMotionPreviewStyle}
                            muted
                            playsInline
                            preload="metadata"
                            onLoadedMetadata={(event) => {
                              event.currentTarget.currentTime = introCursor
                            }}
                          />
                        ) : undefined
                      }
                      videoContent={
                        frameMode === "body" && scriptBodyVideoUrl ? (
                          <BodySourceVideo
                            videoRef={scriptFrameVideoRef}
                            src={scriptBodyVideoUrl}
                            zoom={previewFootageZoom(
                              previewDirectionScene,
                              bodyPreviewCrop.zoom
                            )}
                            fit={previewSceneLayout?.fit ?? "cover"}
                            cropX={bodyPreviewCrop.x}
                            cropY={bodyPreviewCrop.y}
                            currentTime={Math.max(
                              0,
                              previewSceneLayout?.sourceStart ??
                                previewDirectionScene?.sourceStart ??
                                0
                            )}
                          />
                        ) : undefined
                      }
                    />
                  ) : mode === "direction" && directionSourceVideoUrl ? (
                    <div className="flex flex-col gap-3">
                      <NewsFramePreview
                        mode="body"
                        title={titleDraft}
                        subtitle={
                          project.subtitles.find(
                            (cue) => cue.sceneId === previewContentScene?.id
                          )?.text ||
                          selectedSubtitle?.text ||
                          "본문 자막 미리보기"
                        }
                        sourceCredit={commonSourceCreditText}
                        settings={settings}
                        zoom={bodyPreviewCrop.zoom}
                        className="w-full"
                        videoContent={
                          <DirectionBodySourceVideo
                            key={`${directionSourceVideoUrl}-${previewDirectionScene?.id ?? "scene"}`}
                            videoRef={directionVideoRef}
                            src={directionSourceVideoUrl}
                            zoom={previewFootageZoom(
                              previewDirectionScene,
                              bodyPreviewCrop.zoom
                            )}
                            fit={previewSceneLayout?.fit ?? "cover"}
                            cropX={bodyPreviewCrop.x}
                            cropY={bodyPreviewCrop.y}
                            sourceStart={Math.max(
                              0,
                              previewSceneLayout?.sourceStart ??
                                previewDirectionScene?.sourceStart ??
                                0
                            )}
                            sourceEnd={
                              previewSceneLayout?.sourceEnd ??
                              previewDirectionScene?.sourceEnd
                            }
                            onDuration={(duration) =>
                              setDirectionSourceMetadata({
                                url: directionSourceVideoUrl,
                                duration,
                              })
                            }
                            onPlayingChange={setDirectionPlaying}
                            onTimeChange={setDirectionCurrentTime}
                          />
                        }
                      />
                      <div className="flex items-center gap-3 rounded-xl border border-separator bg-default p-3">
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label={
                            directionPlaying
                              ? "미리보기 일시정지"
                              : "미리보기 재생"
                          }
                          onPress={() => {
                            const video = directionVideoRef.current
                            if (!video) return
                            if (video.paused) {
                              void video.play().catch(() => undefined)
                            } else {
                              video.pause()
                            }
                          }}
                        >
                          {directionPlaying ? (
                            <Pause className="size-4" />
                          ) : (
                            <Play className="size-4" />
                          )}
                        </Button>
                        <input
                          aria-label="화면 미리보기 재생 위치"
                          type="range"
                          min={0}
                          max={Math.max(0.1, directionSourceMetadata.duration)}
                          step={0.1}
                          value={Math.min(
                            directionCurrentTime,
                            Math.max(0.1, directionSourceMetadata.duration)
                          )}
                          onChange={(event) => {
                            const value = Number(event.currentTarget.value)
                            if (directionVideoRef.current) {
                              directionVideoRef.current.currentTime = value
                            }
                            setDirectionCurrentTime(value)
                          }}
                          className="min-w-0 flex-1"
                        />
                        <span className="shrink-0 text-xs text-muted tabular-nums">
                          {time(directionCurrentTime)}
                        </span>
                      </div>
                    </div>
                  ) : mode === "final" || showPartPreview ? (
                    renderedVideoUrl ? (
                      <div className="relative">
                        <video
                          ref={renderedVideoRef}
                          // 서명 변경(내용 수정)으로 플레이어를 리마운트하지 않는다. URL이 바뀔 때만 교체.
                          key={`${renderedVideoUrl}-${compositionPane}`}
                          src={renderedVideoUrl}
                          controls
                          playsInline
                          className="aspect-[9/16] w-full rounded-2xl bg-black shadow-xl"
                        />
                        {mode === "preview" && !previewIsCurrent ? (
                          <span className="pointer-events-none absolute top-3 left-3 rounded-full bg-black/75 px-3 py-1.5 text-xs font-medium text-white backdrop-blur-sm">
                            이전 미리보기 · 수정 내용 미반영
                          </span>
                        ) : null}
                      </div>
                    ) : mode === "preview" && directionSourceVideoUrl ? (
                      <NewsFramePreview
                        mode={compositionPane === "intro" ? "title" : "body"}
                        title={titleDraft}
                        subtitle={
                          selectedSubtitle?.text ||
                          (busy.includes(":preview") || busy === "preview"
                            ? "초안 영상 만드는 중…"
                            : "초안이 없으면 원본 화면을 보여 줍니다")
                        }
                        sourceCredit={
                          compositionPane === "intro"
                            ? ""
                            : commonSourceCreditText
                        }
                        settings={settings}
                        zoom={bodyPreviewCrop.zoom}
                        className="w-full"
                        backgroundContent={
                          compositionPane === "intro" && introVideoUrl ? (
                            <PositionedMediaVideo
                              videoRef={sourceVideoRef}
                              src={introVideoUrl}
                              fit={introLayout.introStillFit}
                              zoom={introMediaZoom}
                              positionX={introLayout.introStillX}
                              positionY={introLayout.introStillY}
                              mediaStyle={introMotionPreviewStyle}
                              muted
                              playsInline
                              preload="metadata"
                              onLoadedMetadata={(event) => {
                                event.currentTarget.currentTime = introCursor
                              }}
                            />
                          ) : undefined
                        }
                        videoContent={
                          compositionPane !== "intro" ? (
                            <BodySourceVideo
                              videoRef={scriptFrameVideoRef}
                              src={directionSourceVideoUrl}
                              zoom={previewFootageZoom(
                                previewDirectionScene,
                                bodyPreviewCrop.zoom
                              )}
                              fit={previewSceneLayout?.fit ?? "cover"}
                              cropX={bodyPreviewCrop.x}
                              cropY={bodyPreviewCrop.y}
                              currentTime={Math.max(
                                0,
                                previewSceneLayout?.sourceStart ??
                                  previewDirectionScene?.sourceStart ??
                                  0
                              )}
                            />
                          ) : undefined
                        }
                      />
                    ) : (
                      <div className="flex aspect-[9/16] w-full items-center justify-center rounded-2xl border border-dashed border-separator bg-default px-6 text-center text-sm text-muted">
                        {mode === "preview"
                          ? `${partPreviewLabel} 초안이 준비되면 여기에 재생됩니다.`
                          : "초안 영상이 준비되면 여기에 재생됩니다."}
                      </div>
                    )
                  ) : (
                    <NewsFramePreview
                      mode={frameMode}
                      title={titleDraft}
                      subtitle={
                        selectedSubtitle?.text ||
                        "아나운서 음성에 맞춰 자막이 표시됩니다"
                      }
                      sourceCredit={
                        frameMode === "body" ? commonSourceCreditText : ""
                      }
                      settings={settings}
                      zoom={bodyPreviewCrop.zoom}
                      className="w-full"
                      backgroundContent={
                        frameMode === "title" && introVideoUrl ? (
                          <PositionedMediaVideo
                            videoRef={sourceVideoRef}
                            src={introVideoUrl}
                            fit={introLayout.introStillFit}
                            zoom={introMediaZoom}
                            positionX={introLayout.introStillX}
                            positionY={introLayout.introStillY}
                            mediaStyle={introMotionPreviewStyle}
                            muted
                            playsInline
                            preload="metadata"
                            onLoadedMetadata={(event) => {
                              event.currentTarget.currentTime = introCursor
                            }}
                          />
                        ) : undefined
                      }
                      videoContent={
                        frameMode === "body" && scriptBodyVideoUrl ? (
                          <BodySourceVideo
                            videoRef={scriptFrameVideoRef}
                            src={scriptBodyVideoUrl}
                            zoom={previewFootageZoom(
                              previewDirectionScene,
                              bodyPreviewCrop.zoom
                            )}
                            fit={previewSceneLayout?.fit ?? "cover"}
                            cropX={bodyPreviewCrop.x}
                            cropY={bodyPreviewCrop.y}
                            currentTime={Math.max(
                              0,
                              previewSceneLayout?.sourceStart ??
                                previewDirectionScene?.sourceStart ??
                                0
                            )}
                          />
                        ) : undefined
                      }
                    />
                  )}
                  <div className="rounded-xl border border-separator bg-default p-3 text-sm">
                    {mode === "final" ? (
                      <span>
                        {finalStageLabel} · 예상 길이{" "}
                        {project.outputDurationSeconds.toFixed(1)}초
                      </span>
                    ) : mode === "preview" ? (
                      <span>
                        {partPreviewLabel} 미리보기
                        {compositionPane !== "intro" &&
                        compositionPane !== "all"
                          ? ` · 자막 ${paneCaptions.length}칸`
                          : ""}
                        {project.subtitleTimingsLocked ? " · 구간 잠김" : ""}
                        {!previewIsCurrent
                          ? " · 이전 결과(수정 내용 미반영)"
                          : ""}
                      </span>
                    ) : (
                      <span>
                        예상 길이 {project.outputDurationSeconds.toFixed(1)}초
                      </span>
                    )}
                  </div>
                </div>
              ) : null}

              <div
                className={`flex min-h-0 min-w-0 flex-col gap-4 pb-20 lg:overflow-y-auto lg:overscroll-contain ${
                  reportScriptOnly ? "mx-auto w-full max-w-4xl" : "lg:pl-1"
                }`}
              >
                {mode !== "preview" && editorTabs.length > 1 ? (
                  <SegmentedTabs
                    ariaLabel="편집 주제"
                    className="sticky top-0 z-20 overflow-x-auto shadow-sm"
                    equalWidth={false}
                    value={editorTab}
                    onChange={(tabId) => {
                      setEditorTabByMode((current) => ({
                        ...current,
                        [mode]: tabId,
                      }))
                      if (tabId === "scenes") {
                        setFrameMode(
                          compositionPane === "intro" ? "title" : "body"
                        )
                      }
                    }}
                    items={editorTabs.map((tab) => ({
                      id: tab.id,
                      label: tab.label,
                    }))}
                  />
                ) : null}

                {(mode === "script" && editorTab === "script") ||
                (mode === "preview" &&
                  (compositionPane === "intro" ||
                    compositionPane === "lead" ||
                    compositionPane === "outro" ||
                    (compositionPane === "body" &&
                      project.productionMode !== "buildup2"))) ? (
                  <Card>
                    {mode !== "preview" &&
                    project.productionMode === "report" ? (
                      <Card.Header className="flex-row flex-wrap items-center justify-end gap-2 border-b border-separator pb-4">
                        <Button
                          size="sm"
                          variant="outline"
                          isDisabled={buttonBusyDisabled(busy, "reselect")}
                          onPress={() => void onReselect("all")}
                        >
                          <LoadingButtonLabel
                            loading={busyMatches(busy, "reselect")}
                            label="전체 재작성"
                            loadingLabel="재작성 중"
                            progress={busyProgress}
                          />
                        </Button>
                      </Card.Header>
                    ) : null}
                    <Card.Content className="flex flex-col gap-6">
                      {mode === "script" && !reportScriptOnly
                        ? commonSourceCreditField
                        : null}
                      {mode !== "preview" || compositionPane === "intro" ? (
                        <div className="flex flex-col gap-3">
                          <div className={sectionHeaderClass}>
                            <span className="flex items-center gap-2">
                              <span className={sectionTitleClass}>
                                인트로 제목
                              </span>
                              {titleDirty ? (
                                <span className="text-xs text-warning">
                                  저장 전
                                </span>
                              ) : null}
                            </span>
                            <span className="ml-auto flex items-center justify-end gap-2">
                              <Button
                                size="sm"
                                isDisabled={
                                  busy !== "" || !titleDirty || !titleValid
                                }
                                onPress={() => finishTitleEdit(titleDraft)}
                              >
                                저장
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                isDisabled={buttonBusyDisabled(
                                  busy,
                                  "rewrite-title"
                                )}
                                onPress={() => void onReselect("title")}
                              >
                                <LoadingButtonLabel
                                  loading={busyMatches(busy, "rewrite-title")}
                                  label="다시 작성"
                                  loadingLabel="작성 중"
                                  progress={busyProgress}
                                />
                              </Button>
                            </span>
                          </div>
                          <div className="grid gap-3 md:grid-cols-2">
                            <label className="flex min-w-0 flex-col gap-2">
                              <span className="text-xs font-medium text-muted">
                                1단 제목 · 권장 {firstTitleCharacterLimit}자
                                이내
                                {titleLine1Draft && !firstTitleFits ? (
                                  <span className="ml-2 text-danger">
                                    폭 초과
                                  </span>
                                ) : null}
                              </span>
                              <input
                                id="news-clip-title-line-1"
                                aria-label="1단 제목"
                                value={titleLine1Draft}
                                onFocus={() => {
                                  editingTitleRef.current = true
                                }}
                                onChange={(event) => {
                                  titleReviewDirtyRef.current = true
                                  setTitleLine1Draft(event.currentTarget.value)
                                }}
                                onBlur={() => {
                                  editingTitleRef.current = false
                                }}
                                className={`${field} ${
                                  titleLine1Draft && !firstTitleFits
                                    ? "border-danger"
                                    : ""
                                }`}
                              />
                            </label>
                            <label className="flex min-w-0 flex-col gap-2">
                              <span className="text-xs font-medium text-muted">
                                2단 제목 · 권장 {secondTitleCharacterLimit}자
                                이내
                                {titleLine2Draft && !secondTitleFits ? (
                                  <span className="ml-2 text-danger">
                                    폭 초과
                                  </span>
                                ) : null}
                              </span>
                              <input
                                id="news-clip-title-line-2"
                                aria-label="2단 제목"
                                value={titleLine2Draft}
                                onFocus={() => {
                                  editingTitleRef.current = true
                                }}
                                onChange={(event) => {
                                  titleReviewDirtyRef.current = true
                                  setTitleLine2Draft(event.currentTarget.value)
                                }}
                                onBlur={() => {
                                  editingTitleRef.current = false
                                }}
                                className={`${field} ${
                                  titleLine2Draft && !secondTitleFits
                                    ? "border-danger"
                                    : ""
                                }`}
                              />
                            </label>
                          </div>
                        </div>
                      ) : null}
                      {mode === "script" ? (
                        <>
                          <section className="flex flex-col gap-3 border-t border-separator pt-5">
                            <div className={sectionHeaderClass}>
                              <label
                                htmlFor="news-clip-lead-script"
                                className={sectionTitleClass}
                              >
                                서두
                              </label>
                              <span className="ml-auto flex items-center justify-end gap-2">
                                {!sameScriptText(
                                  leadScriptDraft,
                                  projectPartScripts.lead
                                ) ? (
                                  <span className="text-xs text-warning">
                                    저장 전
                                  </span>
                                ) : null}
                                <Button
                                  size="sm"
                                  isDisabled={
                                    sameScriptText(
                                      leadScriptDraft,
                                      projectPartScripts.lead
                                    )
                                  }
                                  onPress={() => savePartScript("lead")}
                                >
                                  저장
                                </Button>
                              </span>
                            </div>
                            <textarea
                              id="news-clip-lead-script"
                              aria-label="서두 대본"
                              rows={1}
                              value={leadScriptDraft}
                              onFocus={() => {
                                editingReportScriptRef.current = true
                              }}
                              onBlur={() => {
                                editingReportScriptRef.current = false
                              }}
                              onChange={(event) => {
                                resizeTextareaToContent(event.currentTarget)
                                const next = event.currentTarget.value
                                scriptReviewDirtyRef.current = !sameScriptText(
                                  composePartScripts(
                                    project.productionMode,
                                    next,
                                    bodyScriptDraft,
                                    outroScriptDraft
                                  ),
                                  project.reportScript
                                )
                                setLeadScriptDraft(next)
                              }}
                              className={`${field} [field-sizing:content] min-h-24 resize-none overflow-hidden`}
                            />
                          </section>

                          {project.productionMode === "buildup2" ? (
                            <section className="flex flex-col gap-3 border-t border-separator pt-5">
                              <div className={sectionHeaderClass}>
                                <h3 className={sectionTitleClass}>본문</h3>
                                {bodyReviewBounds ? (
                                  <span className="text-xs text-muted tabular-nums">
                                    {time(bodyReviewBounds.start)} →{" "}
                                    {time(bodyReviewBounds.end)}
                                  </span>
                                ) : null}
                              </div>
                              <div className="flex flex-col divide-y divide-separator">
                                {visibleBodyReviewSegments.length ? (
                                  visibleBodyReviewSegments.map(
                                    (segment, index) => (
                                      <ReviewTranscriptSegment
                                        key={`${segment.id}:${segment.start}:${segment.text}`}
                                        segment={segment}
                                        disabled={busy !== ""}
                                        needsConfirm={Boolean(
                                          pendingTranscriptConfirmIds[
                                            segment.id
                                          ]
                                        )}
                                        canDelete={
                                          visibleBodyReviewSegments.length > 1
                                        }
                                        canMergeNext={
                                          index <
                                            visibleBodyReviewSegments.length -
                                              1 &&
                                          !sourceRangeOverlapsManualCut(
                                            transcriptSegmentSpeechBounds(
                                              segment
                                            ).end,
                                            transcriptSegmentSpeechBounds(
                                              visibleBodyReviewSegments[
                                                index + 1
                                              ]!
                                            ).start,
                                            activeBodyCuts
                                          )
                                        }
                                        canUndoMerge={canUndoTranscriptSegmentMerge(
                                          segment
                                        )}
                                        onDelete={() =>
                                          deleteBodyTranscriptRange(segment)
                                        }
                                        onUndoMerge={() => {
                                          const restored = segment.mergedFrom
                                          onProject((current) => ({
                                            transcript:
                                              undoTranscriptSegmentMerge(
                                                current.transcript,
                                                segment.id
                                              ),
                                            subtitles: [],
                                            subtitleTimingsLocked: false,
                                            renderSignature: "",
                                          }))
                                          setPendingTranscriptConfirmIds(
                                            (current) => {
                                              const next = { ...current }
                                              delete next[segment.id]
                                              for (const item of restored ??
                                                []) {
                                                next[item.id] = true
                                              }
                                              return next
                                            }
                                          )
                                          onNote(
                                            "합치기 전 두 원문 구간으로 되돌렸습니다. 저장을 눌러 확정하세요."
                                          )
                                        }}
                                        onSave={(text) => {
                                          onProject((current) => ({
                                            transcript: current.transcript.map(
                                              (item) =>
                                                item.id === segment.id
                                                  ? {
                                                      ...updateTranscriptSegmentText(
                                                        item,
                                                        text
                                                      ),
                                                      captionBoundaryAfter: true,
                                                      captionBoundarySource:
                                                        "manual",
                                                    }
                                                  : item
                                            ),
                                            subtitles: [],
                                            subtitleTimingsLocked: false,
                                          }))
                                          setPendingTranscriptConfirmIds(
                                            (current) => {
                                              if (!current[segment.id]) {
                                                return current
                                              }
                                              const next = { ...current }
                                              delete next[segment.id]
                                              return next
                                            }
                                          )
                                          onNote("본문 원문을 저장했습니다.")
                                        }}
                                        onMergeNext={() => {
                                          const nextSegment =
                                            visibleBodyReviewSegments[index + 1]
                                          if (!nextSegment) return
                                          onProject((current) => ({
                                            transcript:
                                              mergeTranscriptSegmentWithNext(
                                                current.transcript,
                                                segment.id,
                                                nextSegment.id
                                              ),
                                            subtitles: [],
                                            subtitleTimingsLocked: false,
                                            renderSignature: "",
                                          }))
                                          setPendingTranscriptConfirmIds(
                                            (current) => {
                                              const next = {
                                                ...current,
                                                [segment.id]: true as const,
                                              }
                                              delete next[nextSegment.id]
                                              return next
                                            }
                                          )
                                          onNote(
                                            "다음 원문과 시간 구간을 합쳤습니다. 저장을 눌러 확정하세요."
                                          )
                                        }}
                                      />
                                    )
                                  )
                                ) : (
                                  <p className="py-3 text-sm text-muted">
                                    표시할 본문 구간이 없습니다.
                                  </p>
                                )}
                              </div>
                              {activeBodyCuts.length ? (
                                <div className="border-t border-separator pt-4">
                                  {renderDeletedBodyCutsPanel()}
                                </div>
                              ) : null}
                            </section>
                          ) : (
                            <section className="flex flex-col gap-3 border-t border-separator pt-5">
                              <div className={sectionHeaderClass}>
                                <label
                                  htmlFor="news-clip-body-script"
                                  className={sectionTitleClass}
                                >
                                  본문
                                </label>
                                <span className="ml-auto flex items-center justify-end gap-2">
                                  {!sameScriptText(
                                    bodyScriptDraft,
                                    projectPartScripts.body
                                  ) ? (
                                    <span className="text-xs text-warning">
                                      저장 전
                                    </span>
                                  ) : null}
                                  <Button
                                    size="sm"
                                    isDisabled={
                                      sameScriptText(
                                        bodyScriptDraft,
                                        projectPartScripts.body
                                      )
                                    }
                                    onPress={() => savePartScript("body")}
                                  >
                                    저장
                                  </Button>
                                  {project.productionMode === "report" ? (
                                    <Button
                                      size="sm"
                                      variant={
                                        project.supplementalContext
                                          ? "secondary"
                                          : "outline"
                                      }
                                      isDisabled={busy !== ""}
                                      onPress={() => {
                                        setSupplementDraft(
                                          project.supplementalContext
                                        )
                                        setSupplementOpen(true)
                                      }}
                                    >
                                      내용 첨부
                                    </Button>
                                  ) : null}
                                </span>
                              </div>
                              <textarea
                                id="news-clip-body-script"
                                aria-label="본문 TTS 대본"
                                rows={1}
                                value={bodyScriptDraft}
                                onFocus={() => {
                                  editingReportScriptRef.current = true
                                }}
                                onBlur={() => {
                                  editingReportScriptRef.current = false
                                }}
                                onChange={(event) => {
                                  resizeTextareaToContent(event.currentTarget)
                                  const next = event.currentTarget.value
                                  scriptReviewDirtyRef.current =
                                    !sameScriptText(
                                      composePartScripts(
                                        project.productionMode,
                                        leadScriptDraft,
                                        next,
                                        outroScriptDraft
                                      ),
                                      project.reportScript
                                    )
                                  setBodyScriptDraft(next)
                                }}
                                className={`${field} [field-sizing:content] min-h-48 resize-none overflow-hidden`}
                              />
                              <p className="text-xs leading-5 text-muted">
                                확정한 대본 전체를 TTS로 읽고, 자료 영상은 무음
                                화면으로만 사용합니다.
                              </p>
                            </section>
                          )}

                          <section className="flex flex-col gap-3 border-t border-separator pt-5">
                            <div className={sectionHeaderClass}>
                              <label
                                htmlFor="news-clip-outro-script"
                                className={sectionTitleClass}
                              >
                                마무리
                              </label>
                              <span className="ml-auto flex items-center justify-end gap-2">
                                {!sameScriptText(
                                  outroScriptDraft,
                                  projectPartScripts.outro
                                ) ? (
                                  <span className="text-xs text-warning">
                                    저장 전
                                  </span>
                                ) : null}
                                <Button
                                  size="sm"
                                  isDisabled={
                                    sameScriptText(
                                      outroScriptDraft,
                                      projectPartScripts.outro
                                    )
                                  }
                                  onPress={() => savePartScript("outro")}
                                >
                                  저장
                                </Button>
                              </span>
                            </div>
                            <textarea
                              id="news-clip-outro-script"
                              aria-label="마무리 멘트"
                              rows={1}
                              value={outroScriptDraft}
                              onFocus={() => {
                                editingReportScriptRef.current = true
                              }}
                              onBlur={() => {
                                editingReportScriptRef.current = false
                              }}
                              onChange={(event) => {
                                resizeTextareaToContent(event.currentTarget)
                                const next = event.currentTarget.value
                                scriptReviewDirtyRef.current = !sameScriptText(
                                  composePartScripts(
                                    project.productionMode,
                                    leadScriptDraft,
                                    bodyScriptDraft,
                                    next
                                  ),
                                  project.reportScript
                                )
                                setOutroScriptDraft(next)
                              }}
                              className={`${field} [field-sizing:content] min-h-20 resize-none overflow-hidden`}
                            />
                          </section>
                        </>
                      ) : null}
                      {showPaneScriptEditor ? (
                        <div
                          className={`flex flex-col gap-3 ${
                            mode !== "preview" || compositionPane === "intro"
                              ? "border-t border-separator pt-5"
                              : ""
                          }`}
                        >
                          <div className={sectionHeaderClass}>
                            <span className="flex items-center gap-2">
                              <label
                                htmlFor="news-clip-report-script"
                                className={sectionTitleClass}
                              >
                                {mode === "preview" &&
                                compositionPane === "lead"
                                  ? "서두 나레이션"
                                  : mode === "preview" &&
                                      compositionPane === "outro"
                                    ? "마무리 멘트"
                                    : mode === "preview" &&
                                        compositionPane === "body"
                                      ? "본문 나레이션"
                                      : project.productionMode === "buildup2"
                                        ? "서두"
                                        : "시사 논평 대본"}
                              </label>
                              {reportScriptDirty ? (
                                <span className="text-xs text-warning">
                                  저장 전
                                </span>
                              ) : null}
                            </span>
                            <span className="ml-auto flex items-center justify-end gap-2">
                              <Button
                                size="sm"
                                isDisabled={!reportScriptDirty}
                                onPress={finishPreviewPartScript}
                              >
                                저장
                              </Button>
                              {project.productionMode === "report" &&
                              (mode !== "preview" ||
                                compositionPane === "body") ? (
                                <Button
                                  size="sm"
                                  variant={
                                    project.supplementalContext
                                      ? "secondary"
                                      : "outline"
                                  }
                                  isDisabled={busy !== ""}
                                  onPress={() => {
                                    setSupplementDraft(
                                      project.supplementalContext
                                    )
                                    setSupplementOpen(true)
                                  }}
                                >
                                  내용 첨부
                                </Button>
                              ) : null}
                              {mode === "preview" &&
                              compositionPane === "intro" ? null : (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  isDisabled={buttonBusyDisabled(
                                    busy,
                                    compositionPane === "outro"
                                      ? "rewrite-outro"
                                      : "rewrite-script"
                                  )}
                                  onPress={() =>
                                    void onReselect(
                                      compositionPane === "outro"
                                        ? "outro"
                                        : "script"
                                    )
                                  }
                                >
                                  <LoadingButtonLabel
                                    loading={busyMatches(
                                      busy,
                                      compositionPane === "outro"
                                        ? "rewrite-outro"
                                        : "rewrite-script"
                                    )}
                                    label="다시 작성"
                                    loadingLabel="작성 중"
                                    progress={busyProgress}
                                  />
                                </Button>
                              )}
                            </span>
                          </div>
                          <textarea
                            ref={reportScriptTextareaRef}
                            id="news-clip-report-script"
                            aria-label={
                              mode === "preview" && compositionPane === "lead"
                                ? "서두 나레이션"
                                : mode === "preview" &&
                                    compositionPane === "outro"
                                  ? "마무리 멘트"
                                  : mode === "preview" &&
                                      compositionPane === "body"
                                    ? "본문 나레이션"
                                    : project.productionMode === "buildup2"
                                      ? "서두"
                                      : "시사 논평 대본"
                            }
                            rows={1}
                            value={paneScriptValue}
                            onFocus={() => {
                              editingReportScriptRef.current = true
                            }}
                            onChange={(event) => {
                              resizeTextareaToContent(event.currentTarget)
                              const next = event.currentTarget.value
                              if (
                                mode === "preview" &&
                                compositionPane === "lead"
                              ) {
                                setLeadScriptDraft(next)
                                setReportScriptDraft(
                                  composePartScripts(
                                    project.productionMode,
                                    next,
                                    bodyScriptDraft,
                                    outroScriptDraft
                                  )
                                )
                                return
                              }
                              if (
                                mode === "preview" &&
                                compositionPane === "outro"
                              ) {
                                setOutroScriptDraft(next)
                                setReportScriptDraft(
                                  composePartScripts(
                                    project.productionMode,
                                    leadScriptDraft,
                                    bodyScriptDraft,
                                    next
                                  )
                                )
                                return
                              }
                              if (
                                mode === "preview" &&
                                compositionPane === "body"
                              ) {
                                setBodyScriptDraft(next)
                                setReportScriptDraft(
                                  composePartScripts(
                                    project.productionMode,
                                    leadScriptDraft,
                                    next,
                                    outroScriptDraft
                                  )
                                )
                                return
                              }
                              setReportScriptDraft(next)
                            }}
                            onBlur={() => {
                              editingReportScriptRef.current = false
                            }}
                            className={`${field} [field-sizing:content] min-h-24 resize-none overflow-hidden`}
                          />
                        </div>
                      ) : null}
                    </Card.Content>
                  </Card>
                ) : null}

                {(mode === "direction" && editorTab === "scenes") ||
                (mode === "preview" && compositionPane !== "all") ? (
                  <Card>
                    <Card.Content className="flex flex-col gap-6">
                      {mode === "preview" &&
                      compositionPane === "hook" &&
                      !coldOpenAvailable ? (
                        <div className="flex flex-col gap-4">
                          <div className="flex flex-col gap-1">
                            <h3 className={sectionTitleClass}>핵심 훅 설정</h3>
                            <p className="text-sm leading-5 text-muted">
                              본문 자막에서 핵심 구간을 고르거나, 원본
                              타임라인에서 0.8~7초 구간을 직접 선택하세요.
                            </p>
                          </div>
                          <div className="flex justify-end">
                            <Button
                              size="sm"
                              variant="outline"
                              onPress={() => {
                                setCompositionPane("body")
                                setHookSelectionMode(true)
                                setSelectedHookCaptionIds({})
                              }}
                            >
                              본문 자막에서 선택
                            </Button>
                          </div>
                          {sourceVideoUrl ? (
                            <SceneCropPreview
                              sourceUrl={sourceVideoUrl}
                              sourceStart={manualHookRange.start}
                              sourceEnd={manualHookRange.end}
                              crop={DEFAULT_SOURCE_SCENE_CROP}
                              motion="none"
                              title={titleDraft}
                              subtitle={
                                manualHookText || "선택한 훅 구간 미리보기"
                              }
                              sourceCredit={commonSourceCreditText}
                              fit="cover"
                              settings={settings}
                            />
                          ) : null}
                          <SourceRangeTimeline
                            scene={manualHookScene}
                            sourceId={project.source?.id ?? ""}
                            duration={manualHookSourceDuration}
                            minimumDuration={HOOK_MIN_DURATION_SECONDS}
                            maximumDuration={HOOK_MAX_DURATION_SECONDS}
                            onMove={(sourceStart, sourceEnd) =>
                              setManualHookRangeDraft({
                                key: manualHookDraftKey,
                                start: sourceStart,
                                end: sourceEnd,
                              })
                            }
                          />
                          <div className="flex justify-end">
                            <Button
                              size="sm"
                              isDisabled={busy !== "" || !project.source?.id}
                              onPress={saveManualHookRange}
                            >
                              훅 구간 저장
                            </Button>
                          </div>
                        </div>
                      ) : null}
                      {mode === "preview" &&
                      compositionPane === "intro" &&
                      introVideoUrl ? (
                        <div className="flex flex-col gap-5">
                          <div className="flex items-center justify-end gap-2">
                            <Button
                              size="sm"
                              variant="outline"
                              isDisabled={Boolean(visualUploadBusy)}
                              onPress={() =>
                                chooseVisualFile({ type: "intro" })
                              }
                            >
                              <FileUp className="size-4" />
                              {visualUploadBusy === "intro"
                                ? "첨부 중"
                                : "파일 첨부"}
                            </Button>
                            {introLayoutDirty ? (
                              <span className="text-xs text-warning">
                                저장 전
                              </span>
                            ) : null}
                            <Button
                              className="ml-auto"
                              size="sm"
                              variant="outline"
                              isDisabled={
                                !project.introSourceId &&
                                introLayout.introStillTimeSeconds === null
                              }
                              onPress={restoreAutomaticIntroStill}
                            >
                              <RotateCcw className="size-4" /> 자동 선택
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              isDisabled={!canResetIntroLayout}
                              onPress={resetIntroLayout}
                            >
                              초기화
                            </Button>
                            <Button
                              size="sm"
                              isDisabled={!introLayoutDirty}
                              onPress={saveIntroLayout}
                            >
                              저장
                            </Button>
                          </div>
                          <NewsFramePreview
                            mode="title"
                            title={titleDraft}
                            subtitle=""
                            settings={settings}
                            className="mx-auto w-full max-w-[260px] rounded-xl shadow-none"
                            backgroundContent={
                              <PositionedMediaVideo
                                videoRef={sourceVideoRef}
                                src={introVideoUrl}
                                fit={introLayout.introStillFit}
                                zoom={introMediaZoom}
                                positionX={introLayout.introStillX}
                                positionY={introLayout.introStillY}
                                mediaStyle={introMotionPreviewStyle}
                                muted
                                playsInline
                                preload="metadata"
                                onLoadedMetadata={(event) => {
                                  const duration = Number.isFinite(
                                    event.currentTarget.duration
                                  )
                                    ? event.currentTarget.duration
                                    : initialIntroSourceDuration(project)
                                  setSourceDuration(duration)
                                  event.currentTarget.currentTime = Math.min(
                                    Math.max(0, introCursor),
                                    Math.max(0, duration - 0.05)
                                  )
                                }}
                              />
                            }
                          />
                          <div className="flex flex-col gap-2 text-sm">
                            <span>화면 맞춤</span>
                            <div
                              className="flex flex-wrap gap-2"
                              role="group"
                              aria-label="인트로 화면 맞춤"
                            >
                              <Button
                                size="sm"
                                className="h-8 rounded-full px-3"
                                variant={
                                  introLayout.introStillFit === "cover"
                                    ? "secondary"
                                    : "outline"
                                }
                                aria-pressed={
                                  introLayout.introStillFit === "cover"
                                }
                                onPress={() =>
                                  patchIntroLayout({
                                    introStillFit: "cover",
                                    introStillZoom: Math.max(
                                      1,
                                      introLayout.introStillZoom
                                    ),
                                  })
                                }
                              >
                                자동 채움
                              </Button>
                              <Button
                                size="sm"
                                className="h-8 rounded-full px-3"
                                variant={
                                  introLayout.introStillFit === "contain"
                                    ? "secondary"
                                    : "outline"
                                }
                                aria-pressed={
                                  introLayout.introStillFit === "contain"
                                }
                                onPress={() =>
                                  patchIntroLayout({
                                    introStillFit: "contain",
                                  })
                                }
                              >
                                원본 비율
                              </Button>
                            </div>
                          </div>
                          <div className="flex flex-col gap-2 text-sm">
                            <span>화면 움직임</span>
                            <div
                              className="flex flex-wrap gap-2"
                              role="group"
                              aria-label="인트로 화면 움직임"
                            >
                              {NEWS_MEDIA_MOTION_OPTIONS.map((option) => (
                                <Button
                                  key={option.value}
                                  size="sm"
                                  className="h-8 rounded-full px-3"
                                  variant={
                                    introLayout.introMotion === option.value
                                      ? "secondary"
                                      : "outline"
                                  }
                                  aria-pressed={
                                    introLayout.introMotion === option.value
                                  }
                                  onPress={() =>
                                    patchIntroLayout({
                                      introMotion: option.value,
                                    })
                                  }
                                >
                                  {option.label}
                                </Button>
                              ))}
                            </div>
                          </div>
                          <label className="flex flex-col gap-2">
                            <span className="flex items-center justify-between text-sm">
                              <span>
                                {introLayout.introStillTimeSeconds === null
                                  ? "자동 선택"
                                  : "직접 선택"}
                              </span>
                              <span className="text-muted tabular-nums">
                                {time(introCursor)} / {time(sourceDuration)}
                              </span>
                            </span>
                            <input
                              aria-label="인트로 이미지 위치"
                              type="range"
                              min={0}
                              max={Math.max(0.1, sourceDuration)}
                              step={0.1}
                              value={Math.min(introCursor, sourceDuration)}
                              onChange={(event) =>
                                selectIntroStill(
                                  Number(event.currentTarget.value)
                                )
                              }
                            />
                          </label>
                          <label className="flex flex-col gap-2">
                            <span className="flex items-center justify-between text-sm">
                              <span>화면 크기 · 축소/확대</span>
                              <span className="text-muted tabular-nums">
                                {ratioPercent(introLayout.introStillZoom)}
                              </span>
                            </span>
                            <input
                              aria-label="인트로 화면 확대"
                              type="range"
                              min={ZOOM_SLIDER_MIN}
                              max={ZOOM_SLIDER_MAX}
                              step={0.01}
                              value={introLayout.introStillZoom}
                              onChange={(event) => {
                                const introStillZoom = Number(
                                  event.currentTarget.value
                                )
                                patchIntroLayout({
                                  introStillZoom,
                                  ...(introStillZoom < 1
                                    ? { introStillFit: "contain" as const }
                                    : {}),
                                })
                              }}
                            />
                          </label>
                          <div className="grid gap-4 sm:grid-cols-2">
                            <label className="flex flex-col gap-2">
                              <span className="flex items-center justify-between text-sm">
                                <span>좌우 위치</span>
                                <span className="text-muted tabular-nums">
                                  {axisPosition(
                                    introLayout.introStillX,
                                    "왼쪽",
                                    "오른쪽"
                                  )}
                                </span>
                              </span>
                              <input
                                aria-label="인트로 이미지 좌우 위치"
                                type="range"
                                min={POSITION_SLIDER_MIN}
                                max={POSITION_SLIDER_MAX}
                                step={1}
                                value={introLayout.introStillX}
                                onChange={(event) =>
                                  patchIntroLayout({
                                    introStillX: Number(
                                      event.currentTarget.value
                                    ),
                                  })
                                }
                              />
                            </label>
                            <label className="flex flex-col gap-2">
                              <span className="flex items-center justify-between text-sm">
                                <span>위아래 위치</span>
                                <span className="text-muted tabular-nums">
                                  {axisPosition(
                                    introLayout.introStillY,
                                    "위",
                                    "아래"
                                  )}
                                </span>
                              </span>
                              <input
                                aria-label="인트로 이미지 위아래 위치"
                                type="range"
                                min={POSITION_SLIDER_MIN}
                                max={POSITION_SLIDER_MAX}
                                step={1}
                                value={introLayout.introStillY}
                                onChange={(event) =>
                                  patchIntroLayout({
                                    introStillY: Number(
                                      event.currentTarget.value
                                    ),
                                  })
                                }
                              />
                            </label>
                          </div>
                        </div>
                      ) : null}
                      {mode === "direction" ||
                      compositionPane === "hook" ||
                      compositionPane === "lead" ||
                      compositionPane === "body" ||
                      compositionPane === "outro" ? (
                        <div className="flex flex-col gap-3">
                          {project.reportScenes.length ? (
                            project.reportScenes
                              .filter((scene) => {
                                if (mode !== "preview") return true
                                const parts = splitScenesByClipPart(
                                  project.reportScenes,
                                  project.productionMode
                                )
                                if (compositionPane === "hook") {
                                  return parts.hook.some(
                                    (item) => item.id === scene.id
                                  )
                                }
                                if (compositionPane === "lead") {
                                  return parts.lead.some(
                                    (item) => item.id === scene.id
                                  )
                                }
                                if (compositionPane === "body") {
                                  return parts.body.some(
                                    (item) => item.id === scene.id
                                  )
                                }
                                if (compositionPane === "outro") {
                                  return parts.outro.some(
                                    (item) => item.id === scene.id
                                  )
                                }
                                return false
                              })
                              .map((scene, index) => {
                                const selected =
                                  scene.id === selectedDirectionSceneId
                                const scenePart = reportScenePart(
                                  scene,
                                  project.productionMode
                                )
                                const partScenes = project.reportScenes.filter(
                                  (item) =>
                                    reportScenePart(
                                      item,
                                      project.productionMode
                                    ) === scenePart
                                )
                                const visualScene =
                                  project.productionMode === "report"
                                    ? (reportVisualContinuationAnchor(
                                        partScenes,
                                        scene.id
                                      ) ?? scene)
                                    : scene
                                const scenePartIndex = partScenes.findIndex(
                                  (item) => item.id === scene.id
                                )
                                const visualGroupStartIndex =
                                  partScenes.findIndex(
                                    (item) => item.id === visualScene.id
                                  )
                                let visualGroupEndIndex = visualGroupStartIndex
                                while (
                                  visualGroupEndIndex + 1 < partScenes.length &&
                                  partScenes[visualGroupEndIndex + 1]
                                    ?.continuePreviousVisual === true
                                ) {
                                  visualGroupEndIndex += 1
                                }
                                const visualGroupSize = Math.max(
                                  1,
                                  visualGroupEndIndex -
                                    visualGroupStartIndex +
                                    1
                                )
                                const visualGroupPosition =
                                  scenePartIndex - visualGroupStartIndex + 1
                                const visualGroupScenes = partScenes.slice(
                                  visualGroupStartIndex,
                                  visualGroupEndIndex + 1
                                )
                                const visualGroupDurationSeconds =
                                  visualGroupSize > 1
                                    ? reportVisualGroupPlaybackSeconds(
                                        visualGroupScenes,
                                        project.subtitles,
                                        settings.titleVoiceRate
                                      )
                                    : undefined
                                const visualGroupClass =
                                  visualGroupSize <= 1
                                    ? ""
                                    : visualGroupPosition === 1
                                      ? "rounded-t-2xl border-x border-t border-foreground/25 bg-default/40 p-2 pb-3"
                                      : visualGroupPosition === visualGroupSize
                                        ? "-mt-3 rounded-b-2xl border-x border-b border-foreground/25 bg-default/40 p-2 pt-3"
                                        : "-mt-3 border-x border-foreground/25 bg-default/40 px-2 py-3"
                                const layout = sceneLayoutFor(
                                  visualScene,
                                  project,
                                  sceneLayoutDrafts
                                )
                                const crop = layout.crop
                                const sceneSource = sceneVisualSource(
                                  visualScene.id,
                                  visualScene.sourceId
                                )
                                const effectiveSceneSourceId =
                                  visualScene.sourceId ||
                                  project.source?.id ||
                                  ""
                                const scenePlaybackMode =
                                  reportSceneVisualMode(visualScene) === "still"
                                    ? "still"
                                    : "play"
                                const sceneSourceIsVideo =
                                  sceneSource?.mediaType !== "image"
                                const layoutDirty = sceneLayoutDirty(
                                  layout,
                                  visualScene,
                                  project.crop,
                                  "cover"
                                )
                                const nextPartScene =
                                  scenePartIndex >= 0
                                    ? partScenes[scenePartIndex + 1]
                                    : undefined
                                const continuesPreviousVisual =
                                  project.productionMode === "report" &&
                                  scene.continuePreviousVisual === true
                                const continuesIntoNextVisual =
                                  project.productionMode === "report" &&
                                  nextPartScene?.continuePreviousVisual === true
                                const canAttachVisual = mode === "preview"
                                const partSiblingScenes =
                                  project.reportScenes.filter(
                                    (item) =>
                                      item.id !== visualScene.id &&
                                      reportScenePart(
                                        item,
                                        project.productionMode
                                      ) === scenePart
                                  )
                                const siblingsNeedCrop = partSiblingScenes.some(
                                  (item) => {
                                    const siblingLayout = sceneLayoutFor(
                                      item,
                                      project,
                                      sceneLayoutDrafts
                                    )
                                    const siblingCrop = siblingLayout.crop
                                    return (
                                      siblingLayout.fit !== layout.fit ||
                                      siblingCrop.x !== crop.x ||
                                      siblingCrop.y !== crop.y ||
                                      siblingCrop.zoom !== crop.zoom ||
                                      siblingCrop.faceTracking !==
                                        crop.faceTracking
                                    )
                                  }
                                )
                                const canBatchSaveCrop =
                                  partSiblingScenes.length > 0 &&
                                  (layoutDirty || siblingsNeedCrop)
                                const canResetLayout =
                                  layoutDirty ||
                                  Boolean(
                                    sceneVisualBaselines[visualScene.id]
                                  ) ||
                                  layout.fit !== "contain" ||
                                  crop.x !== POSITION_SLIDER_CENTER ||
                                  crop.y !== POSITION_SLIDER_CENTER ||
                                  crop.zoom !== ZOOM_SLIDER_CENTER ||
                                  normalizeNewsMediaMotion(layout.motion) !==
                                    "none"
                                const draftScene = {
                                  ...visualScene,
                                  sourceStart: layout.sourceStart,
                                  sourceEnd: layout.sourceEnd,
                                  fit: layout.fit,
                                }
                                const sourceTitle =
                                  sceneSource?.title ||
                                  sourceTitleFor(visualScene.sourceId)
                                const visualLabel =
                                  project.productionMode === "report"
                                    ? scenePlaybackMode === "still"
                                      ? "정지 화면 · TTS"
                                      : "자료화면 · TTS"
                                    : scene.visual === "quote"
                                      ? "직접발언"
                                      : "자료화면 · TTS"
                                return (
                                  <div
                                    key={scene.id}
                                    className={`flex flex-col gap-2 ${visualGroupClass}`}
                                  >
                                    {visualGroupSize > 1 &&
                                    visualGroupPosition === 1 ? (
                                      <div className="flex items-center justify-between gap-3 px-1 text-xs font-semibold">
                                        <span>연결된 화면</span>
                                        <span className="text-muted">
                                          {visualGroupSize}개 구간
                                        </span>
                                      </div>
                                    ) : null}
                                    <button
                                      type="button"
                                      aria-pressed={selected}
                                      className={`grid w-full grid-cols-[88px_minmax(0,1fr)] items-center gap-3 rounded-xl border p-3 text-left ${
                                        selected
                                          ? "border-foreground/35 bg-default"
                                          : "border-separator"
                                      }`}
                                      onClick={() =>
                                        selectDirectionScene(
                                          scene.id,
                                          layout.sourceStart,
                                          { toggle: true }
                                        )
                                      }
                                    >
                                      <video
                                        key={`${sceneSource?.id || visualScene.sourceId || project.source?.id || "source"}-${layout.sourceStart}`}
                                        src={sceneVisualUrl(
                                          visualScene.id,
                                          visualScene.sourceId
                                        )}
                                        poster={sceneSource?.thumbnailUrl}
                                        muted
                                        playsInline
                                        preload="metadata"
                                        tabIndex={-1}
                                        aria-hidden="true"
                                        className="h-[52px] w-[88px] rounded-lg bg-black object-cover"
                                        onLoadedMetadata={(event) => {
                                          const duration = Number.isFinite(
                                            event.currentTarget.duration
                                          )
                                            ? event.currentTarget.duration
                                            : 0
                                          event.currentTarget.currentTime =
                                            Math.min(
                                              Math.max(0, layout.sourceStart),
                                              Math.max(0, duration - 0.05)
                                            )
                                        }}
                                      />
                                      <span className="flex min-w-0 flex-col gap-1">
                                        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
                                          <span>구간 {index + 1}</span>
                                          <span>{visualLabel}</span>
                                          {visualGroupSize > 1 ? (
                                            <span className="rounded-full bg-foreground/10 px-2 py-0.5 font-medium text-foreground">
                                              같은 화면 {visualGroupPosition}/
                                              {visualGroupSize}
                                            </span>
                                          ) : null}
                                          {layoutDirty ? (
                                            <span className="text-warning">
                                              저장 전
                                            </span>
                                          ) : null}
                                        </span>
                                        {sourceTitle ? (
                                          <span className="truncate text-xs text-muted">
                                            {sourceTitle}
                                          </span>
                                        ) : null}
                                        <span className="line-clamp-2 text-sm leading-6">
                                          {scene.narration}
                                        </span>
                                      </span>
                                    </button>
                                    {selected ? (
                                      <div className="flex flex-col gap-4 rounded-xl bg-default/60 p-4">
                                        <div className="flex items-center justify-end gap-2">
                                          {scenePart === "hook" ? (
                                            <Button
                                              size="sm"
                                              variant="outline"
                                              isDisabled={busy !== ""}
                                              onPress={removeHookRange}
                                            >
                                              훅 제거
                                            </Button>
                                          ) : null}
                                          {continuesPreviousVisual ? (
                                            <Button
                                              size="sm"
                                              variant="outline"
                                              onPress={() =>
                                                setSceneVisualContinuation(
                                                  scene.id,
                                                  false
                                                )
                                              }
                                            >
                                              이전 화면과 분리
                                            </Button>
                                          ) : null}
                                          {project.productionMode ===
                                            "report" && nextPartScene ? (
                                            <Button
                                              size="sm"
                                              variant="outline"
                                              onPress={() =>
                                                setSceneVisualContinuation(
                                                  nextPartScene.id,
                                                  !continuesIntoNextVisual
                                                )
                                              }
                                            >
                                              {continuesIntoNextVisual
                                                ? "다음 화면 분리"
                                                : "다음 화면과 합치기"}
                                            </Button>
                                          ) : null}
                                          {canAttachVisual ? (
                                            <>
                                              <input
                                                id={`news-clip-scene-visual-${visualScene.id}`}
                                                type="file"
                                                accept="image/jpeg,image/png,image/webp,image/gif,.gif,video/*,.mkv,.m4v,.mov,.mp4"
                                                className="sr-only"
                                                tabIndex={-1}
                                                aria-label={`${visualLabel} 파일 첨부`}
                                                disabled={Boolean(
                                                  visualUploadBusy
                                                )}
                                                onChange={(event) => {
                                                  visualUploadTargetRef.current =
                                                    {
                                                      type: "scene",
                                                      sceneId: visualScene.id,
                                                    }
                                                  void uploadVisualFile(event)
                                                }}
                                              />
                                              <Button
                                                size="sm"
                                                variant="outline"
                                                isDisabled={Boolean(
                                                  visualUploadBusy
                                                )}
                                                onPress={() => {
                                                  if (visualUploadBusy) return
                                                  visualUploadTargetRef.current =
                                                    {
                                                      type: "scene",
                                                      sceneId: visualScene.id,
                                                    }
                                                  const input =
                                                    document.getElementById(
                                                      `news-clip-scene-visual-${visualScene.id}`
                                                    ) as HTMLInputElement | null
                                                  if (!input) {
                                                    onNote(
                                                      "파일 선택창을 열지 못했습니다. 다시 시도해 주세요."
                                                    )
                                                    return
                                                  }
                                                  input.value = ""
                                                  input.click()
                                                }}
                                              >
                                                <FileUp className="size-4" />
                                                {visualUploadBusy ===
                                                visualScene.id
                                                  ? "첨부 중"
                                                  : "파일 첨부"}
                                              </Button>
                                            </>
                                          ) : null}
                                          <Button
                                            className={
                                              canAttachVisual
                                                ? "ml-auto"
                                                : undefined
                                            }
                                            size="sm"
                                            variant="outline"
                                            isDisabled={!canResetLayout}
                                            onPress={() =>
                                              resetSceneLayout(visualScene.id)
                                            }
                                          >
                                            초기화
                                          </Button>
                                          {partSiblingScenes.length > 0 ? (
                                            <Button
                                              size="sm"
                                              variant="outline"
                                              isDisabled={!canBatchSaveCrop}
                                              onPress={() =>
                                                saveSceneLayoutCropToPart(
                                                  visualScene
                                                )
                                              }
                                            >
                                              일괄저장
                                            </Button>
                                          ) : null}
                                          <Button
                                            size="sm"
                                            isDisabled={!layoutDirty}
                                            onPress={() =>
                                              saveSceneLayout(visualScene)
                                            }
                                          >
                                            저장
                                          </Button>
                                        </div>
                                        {project.productionMode === "report" ? (
                                          <div className="grid items-end gap-3 sm:grid-cols-2">
                                            <label className="flex flex-col gap-2 text-sm">
                                              <span>장면 자료</span>
                                              <select
                                                aria-label={`구간 ${index + 1} 장면 자료`}
                                                value={
                                                  visualScene.sourceId ||
                                                  project.source?.id ||
                                                  ""
                                                }
                                                onChange={(event) => {
                                                  const sourceId =
                                                    event.currentTarget.value
                                                  const nextSource =
                                                    sourceForId(sourceId)
                                                  updateReportScene(
                                                    visualScene.id,
                                                    {
                                                      sourceId,
                                                      visual: "source",
                                                      visualMode:
                                                        sourceId ===
                                                        project.source?.id
                                                          ? "source"
                                                          : "supporting",
                                                      sourceStart: 0,
                                                      sourceEnd: Math.max(
                                                        0.5,
                                                        nextSource?.durationSeconds ||
                                                          12
                                                      ),
                                                      fit: "cover",
                                                    }
                                                  )
                                                }}
                                                className={field}
                                              >
                                                {[
                                                  project.source,
                                                  ...project.supportingSources,
                                                ]
                                                  .filter(
                                                    (
                                                      source
                                                    ): source is NewsSource =>
                                                      Boolean(source)
                                                  )
                                                  .map((source) => (
                                                    <option
                                                      key={source.id}
                                                      value={source.id}
                                                    >
                                                      {source.mediaType ===
                                                      "image"
                                                        ? "이미지"
                                                        : "영상"}
                                                      {" · "}
                                                      {source.title}
                                                    </option>
                                                  ))}
                                              </select>
                                            </label>
                                            {sceneSourceIsVideo ? (
                                              <label className="flex flex-col gap-2 text-sm">
                                                <span>재생 방식</span>
                                                <select
                                                  aria-label={`구간 ${index + 1} 재생 방식`}
                                                  value={scenePlaybackMode}
                                                  onChange={(event) => {
                                                    const playVideo =
                                                      event.currentTarget
                                                        .value === "play"
                                                    updateReportScene(
                                                      visualScene.id,
                                                      {
                                                        visual: "source",
                                                        visualMode: playVideo
                                                          ? effectiveSceneSourceId ===
                                                            project.source?.id
                                                            ? "source"
                                                            : "supporting"
                                                          : "still",
                                                      }
                                                    )
                                                  }}
                                                  className={field}
                                                >
                                                  <option value="play">
                                                    영상 재생
                                                  </option>
                                                  <option value="still">
                                                    정지 화면
                                                  </option>
                                                </select>
                                              </label>
                                            ) : null}
                                            {sceneSource?.pageUrl ||
                                            sceneSource?.originalUrl ? (
                                              <a
                                                className="text-sm underline sm:col-span-2"
                                                href={
                                                  sceneSource.pageUrl ||
                                                  sceneSource.originalUrl
                                                }
                                                target="_blank"
                                                rel="noreferrer"
                                              >
                                                출처 확인
                                              </a>
                                            ) : null}
                                            {sceneSource?.licenseName ? (
                                              <div className="flex flex-wrap gap-1 text-xs text-muted sm:col-span-2">
                                                <span>
                                                  {sceneSource.channel ||
                                                    "공개 자료"}
                                                  {sceneSource.creator
                                                    ? ` · ${sceneSource.creator}`
                                                    : ""}
                                                  {" · "}
                                                </span>
                                                {sceneSource.licenseUrl ? (
                                                  <a
                                                    href={
                                                      sceneSource.licenseUrl
                                                    }
                                                    target="_blank"
                                                    rel="noreferrer"
                                                    className="underline"
                                                  >
                                                    {sceneSource.licenseName}
                                                  </a>
                                                ) : (
                                                  <span>
                                                    {sceneSource.licenseName}
                                                  </span>
                                                )}
                                              </div>
                                            ) : null}
                                          </div>
                                        ) : null}
                                        {mode === "preview" ||
                                        mode === "direction" ? (
                                          <SceneCropPreview
                                            sourceUrl={sceneVisualUrl(
                                              visualScene.id,
                                              visualScene.sourceId
                                            )}
                                            sourceStart={layout.sourceStart}
                                            sourceEnd={layout.sourceEnd}
                                            crop={crop}
                                            motion={layout.motion}
                                            title={titleDraft}
                                            subtitle={
                                              project.subtitles.find(
                                                (cue) =>
                                                  cue.sceneId === scene.id
                                              )?.text || "본문 자막 미리보기"
                                            }
                                            sourceCredit={
                                              commonSourceCreditText
                                            }
                                            muted={
                                              project.productionMode ===
                                              "report"
                                            }
                                            fit={layout.fit}
                                            settings={settings}
                                          />
                                        ) : null}
                                        <div className="flex flex-col gap-2 text-sm">
                                          <span>화면 맞춤</span>
                                          <div
                                            className="flex flex-wrap gap-2"
                                            role="group"
                                            aria-label={`구간 ${index + 1} 화면 맞춤`}
                                          >
                                            <Button
                                              size="sm"
                                              className="h-8 rounded-full px-3"
                                              variant={
                                                layout.fit === "cover"
                                                  ? "secondary"
                                                  : "outline"
                                              }
                                              aria-pressed={
                                                layout.fit === "cover"
                                              }
                                              onPress={() =>
                                                patchSceneLayoutDraft(
                                                  visualScene,
                                                  {
                                                    fit: "cover",
                                                    crop: {
                                                      ...crop,
                                                      zoom: Math.max(
                                                        1,
                                                        crop.zoom
                                                      ),
                                                    },
                                                  }
                                                )
                                              }
                                            >
                                              자동 채움
                                            </Button>
                                            <Button
                                              size="sm"
                                              className="h-8 rounded-full px-3"
                                              variant={
                                                layout.fit === "contain"
                                                  ? "secondary"
                                                  : "outline"
                                              }
                                              aria-pressed={
                                                layout.fit === "contain"
                                              }
                                              onPress={() =>
                                                patchSceneLayoutDraft(
                                                  visualScene,
                                                  {
                                                    fit: "contain",
                                                  }
                                                )
                                              }
                                            >
                                              원본 비율
                                            </Button>
                                          </div>
                                        </div>
                                        <div className="flex flex-col gap-2 text-sm">
                                          <span>화면 움직임</span>
                                          <div
                                            className="flex flex-wrap gap-2"
                                            role="group"
                                            aria-label={`구간 ${index + 1} 화면 움직임`}
                                          >
                                            {NEWS_MEDIA_MOTION_OPTIONS.map(
                                              (option) => (
                                                <Button
                                                  key={option.value}
                                                  size="sm"
                                                  className="h-8 rounded-full px-3"
                                                  variant={
                                                    layout.motion ===
                                                    option.value
                                                      ? "secondary"
                                                      : "outline"
                                                  }
                                                  aria-pressed={
                                                    layout.motion ===
                                                    option.value
                                                  }
                                                  onPress={() =>
                                                    patchSceneLayoutDraft(
                                                      visualScene,
                                                      {
                                                        motion: option.value,
                                                      }
                                                    )
                                                  }
                                                >
                                                  {option.label}
                                                </Button>
                                              )
                                            )}
                                          </div>
                                        </div>
                                        <div className="grid gap-5 md:grid-cols-3">
                                          <RangeInput
                                            label="화면 크기 · 축소/확대"
                                            value={crop.zoom}
                                            min={ZOOM_SLIDER_MIN}
                                            max={ZOOM_SLIDER_MAX}
                                            step={0.01}
                                            formatValue={ratioPercent}
                                            onChange={(zoom) =>
                                              patchSceneLayoutDraft(
                                                visualScene,
                                                {
                                                  crop: { ...crop, zoom },
                                                  ...(zoom < 1
                                                    ? {
                                                        fit: "contain" as const,
                                                      }
                                                    : {}),
                                                }
                                              )
                                            }
                                          />
                                          <RangeInput
                                            label="가로 크롭 중심"
                                            value={crop.x}
                                            min={POSITION_SLIDER_MIN}
                                            max={POSITION_SLIDER_MAX}
                                            step={1}
                                            formatValue={(x) =>
                                              axisPosition(x, "왼쪽", "오른쪽")
                                            }
                                            onChange={(x) =>
                                              patchSceneLayoutDraft(
                                                visualScene,
                                                {
                                                  crop: { ...crop, x },
                                                }
                                              )
                                            }
                                          />
                                          <RangeInput
                                            label="세로 크롭 중심"
                                            value={crop.y}
                                            min={POSITION_SLIDER_MIN}
                                            max={POSITION_SLIDER_MAX}
                                            step={1}
                                            formatValue={(y) =>
                                              axisPosition(y, "위", "아래")
                                            }
                                            onChange={(y) =>
                                              patchSceneLayoutDraft(
                                                visualScene,
                                                {
                                                  crop: { ...crop, y },
                                                }
                                              )
                                            }
                                          />
                                        </div>
                                        {sceneSource?.mediaType === "image" ? (
                                          <p className="text-sm text-muted">
                                            공개 이미지는 장면 길이에 맞춰
                                            자동으로 확대됩니다. 확대와 위치만
                                            조절하세요.
                                          </p>
                                        ) : project.productionMode ===
                                            "buildup2" &&
                                          splitScenesByClipPart(
                                            project.reportScenes,
                                            project.productionMode
                                          ).body.some(
                                            (item) => item.id === scene.id
                                          ) ? (
                                          <p className="text-sm text-muted">
                                            영상 구간은 유지됩니다. 화면 맞춤,
                                            크기와 위치만 조절할 수 있습니다.
                                          </p>
                                        ) : (
                                          <SourceRangeTimeline
                                            scene={draftScene}
                                            sourceId={
                                              visualScene.sourceId ||
                                              project.source?.id ||
                                              ""
                                            }
                                            duration={sceneSourceDuration(
                                              project,
                                              draftScene,
                                              directionSourceMetadata.url ===
                                                sourceVideoUrlFor(
                                                  visualScene.sourceId ||
                                                    project.source?.id
                                                )
                                                ? directionSourceMetadata.duration
                                                : 0
                                            )}
                                            requiredDuration={
                                              visualGroupDurationSeconds
                                            }
                                            minimumDuration={
                                              scenePart === "hook"
                                                ? HOOK_MIN_DURATION_SECONDS
                                                : undefined
                                            }
                                            maximumDuration={
                                              scenePart === "hook"
                                                ? HOOK_MAX_DURATION_SECONDS
                                                : undefined
                                            }
                                            onMove={(
                                              sourceStart,
                                              sourceEnd
                                            ) => {
                                              selectDirectionScene(
                                                scene.id,
                                                sourceStart
                                              )
                                              patchSceneLayoutDraft(
                                                visualScene,
                                                {
                                                  sourceStart,
                                                  sourceEnd,
                                                }
                                              )
                                            }}
                                          />
                                        )}
                                      </div>
                                    ) : null}
                                  </div>
                                )
                              })
                          ) : (
                            <p className="text-sm text-muted">
                              대본을 입력하면 문장별 화면이 생깁니다.
                            </p>
                          )}
                        </div>
                      ) : null}
                    </Card.Content>
                  </Card>
                ) : null}

                {mode === "direction" && editorTab === "media"
                  ? audioSettingsCard
                  : null}

                {(mode === "preview" &&
                  (compositionPane === "hook" ||
                    compositionPane === "lead" ||
                    compositionPane === "body" ||
                    compositionPane === "outro")) ||
                mode === "final" ? (
                  <>
                    {mode === "preview" ? (
                      <Card>
                        <Card.Content className="flex flex-col gap-0">
                          {compositionPane === "body" &&
                          project.productionMode === "buildup2" ? (
                            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-separator pb-4">
                              <div className="flex min-w-0 flex-col gap-1">
                                <span className="text-sm font-semibold">
                                  핵심 훅 선택
                                </span>
                                <span className="text-xs text-muted">
                                  본문 자막에서 고른 원본 구간이 인트로 다음에
                                  재생됩니다.
                                </span>
                              </div>
                              {hookSelectionMode ? (
                                <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                                  <span className="text-xs text-muted tabular-nums">
                                    {selectedHookCaptions.length}개 ·{" "}
                                    {captionHookSelection.durationSeconds.toFixed(
                                      1
                                    )}
                                    초
                                  </span>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onPress={cancelHookCaptionSelection}
                                  >
                                    취소
                                  </Button>
                                  <Button
                                    size="sm"
                                    isDisabled={
                                      Boolean(busy) ||
                                      selectedHookCaptions.length === 0
                                    }
                                    onPress={saveCaptionHookSelection}
                                  >
                                    훅으로 설정
                                  </Button>
                                </div>
                              ) : (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  isDisabled={Boolean(busy)}
                                  onPress={() => {
                                    setHookSelectionMode(true)
                                    setSelectedHookCaptionIds({})
                                  }}
                                >
                                  자막에서 선택
                                </Button>
                              )}
                            </div>
                          ) : null}
                          {project.previewUrl || project.outputUrl ? (
                            (mode === "preview"
                              ? paneCaptions
                              : project.subtitles
                            ).length ? (
                              (mode === "preview"
                                ? paneCaptions
                                : project.subtitles
                              ).map((caption, index) => (
                                <div
                                  key={caption.id}
                                  className="-mx-4 flex flex-col gap-3 border-b border-separator-secondary px-4 py-4 first:pt-0 last:border-b-0 last:pb-0"
                                >
                                  <div className="flex items-start justify-between gap-3">
                                    <div className="flex min-w-0 flex-col gap-1">
                                      <div className="flex flex-wrap items-center gap-2">
                                        <span className="text-sm font-medium">
                                          자막 {index + 1}
                                        </span>
                                        {compositionPane === "body" &&
                                        project.productionMode === "buildup2" &&
                                        hookSelectionMode ? (
                                          <Button
                                            size="sm"
                                            variant={
                                              selectedHookCaptionIds[caption.id]
                                                ? "secondary"
                                                : "outline"
                                            }
                                            aria-pressed={Boolean(
                                              selectedHookCaptionIds[caption.id]
                                            )}
                                            isDisabled={
                                              !hookSelectableCaptionRanges.has(
                                                caption.id
                                              )
                                            }
                                            onPress={() =>
                                              toggleHookCaption(caption.id)
                                            }
                                          >
                                            {selectedHookCaptionIds[caption.id]
                                              ? "선택됨"
                                              : "선택"}
                                          </Button>
                                        ) : null}
                                        {compositionPane === "body" &&
                                        hookSelectableCaptionRanges.has(
                                          caption.id
                                        ) &&
                                        buildupHookScenes(
                                          project.reportScenes
                                        ).some((scene) => {
                                          const range =
                                            hookSelectableCaptionRanges.get(
                                              caption.id
                                            )
                                          return Boolean(
                                            range &&
                                            scene.sourceStart <=
                                              range.start + 0.01 &&
                                            scene.sourceEnd >= range.end - 0.01
                                          )
                                        }) ? (
                                          <span className="rounded-full bg-foreground/8 px-2 py-0.5 text-[11px] font-medium text-muted">
                                            훅 사용 중
                                          </span>
                                        ) : null}
                                      </div>
                                      <span className="text-xs text-muted tabular-nums">
                                        {time(caption.start)} →{" "}
                                        {time(caption.end)}
                                        {project.subtitleTimingsLocked ? (
                                          <span className="ml-2 text-muted">
                                            잠김
                                          </span>
                                        ) : null}
                                      </span>
                                    </div>
                                    <div className="ml-auto flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
                                      {canDeleteBodySubtitleRange(caption) ? (
                                        <Button
                                          size="sm"
                                          variant="outline"
                                          isDisabled={Boolean(busy)}
                                          onPress={() =>
                                            deleteBodySubtitleRange(caption)
                                          }
                                        >
                                          구간 삭제
                                        </Button>
                                      ) : null}
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        isDisabled={
                                          Boolean(busy) ||
                                          Boolean(
                                            pendingSubtitleConfirmIds[
                                              caption.id
                                            ]
                                          ) ||
                                          !canMergeSubtitleCueWithNext(
                                            project.subtitles,
                                            caption.id
                                          )
                                        }
                                        onPress={() => {
                                          const nextCaption =
                                            project.subtitles[
                                              project.subtitles.findIndex(
                                                (item) => item.id === caption.id
                                              ) + 1
                                            ]
                                          editingReportScriptRef.current = false
                                          scriptReviewDirtyRef.current = false
                                          onProject((current) => {
                                            const subtitles =
                                              mergeSubtitleCueWithNext(
                                                current.subtitles,
                                                caption.id,
                                                settings.bodySubtitleText
                                              )
                                            return syncNarrationFromSubtitleEdit(
                                              current,
                                              subtitles,
                                              caption.sceneId
                                            )
                                          })
                                          setPendingSubtitleConfirmIds(
                                            (current) => {
                                              const next = {
                                                ...current,
                                                [caption.id]: true as const,
                                              }
                                              if (nextCaption) {
                                                delete next[nextCaption.id]
                                              }
                                              return next
                                            }
                                          )
                                          onNote(
                                            `자막 ${index + 1}과 다음 자막을 합쳤습니다. 저장을 눌러 확정하세요.`
                                          )
                                        }}
                                      >
                                        다음과 합치기
                                      </Button>
                                      {canUndoSubtitleCueMerge(caption) ? (
                                        <Button
                                          size="sm"
                                          variant="outline"
                                          isDisabled={Boolean(busy)}
                                          onPress={() => {
                                            const restored = caption.mergedFrom
                                            editingReportScriptRef.current = false
                                            scriptReviewDirtyRef.current = false
                                            onProject((current) => {
                                              const subtitles =
                                                undoSubtitleCueMerge(
                                                  current.subtitles,
                                                  caption.id
                                                )
                                              return syncNarrationFromSubtitleEdit(
                                                current,
                                                subtitles,
                                                caption.sceneId
                                              )
                                            })
                                            setPendingSubtitleConfirmIds(
                                              (current) => {
                                                const next = { ...current }
                                                delete next[caption.id]
                                                for (const cue of restored ??
                                                  []) {
                                                  next[cue.id] = true
                                                }
                                                return next
                                              }
                                            )
                                            setSubtitleFieldNonce((current) => {
                                              const next = { ...current }
                                              for (const cue of restored ??
                                                []) {
                                                next[cue.id] =
                                                  (next[cue.id] ?? 0) + 1
                                              }
                                              return next
                                            })
                                            onNote(
                                              "합치기 전 두 자막으로 되돌렸습니다. 저장을 눌러 확정하세요."
                                            )
                                          }}
                                        >
                                          합치기 취소
                                        </Button>
                                      ) : null}
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        isDisabled={
                                          !caption.edited &&
                                          !pendingSubtitleConfirmIds[caption.id]
                                        }
                                        onPress={() => {
                                          editingReportScriptRef.current = false
                                          scriptReviewDirtyRef.current = false
                                          onProject((current) => {
                                            const subtitles =
                                              resetEditedSubtitleCue(
                                                current.subtitles,
                                                caption.id
                                              )
                                            return syncNarrationFromSubtitleEdit(
                                              current,
                                              subtitles,
                                              caption.sceneId
                                            )
                                          })
                                          setPendingSubtitleConfirmIds(
                                            (current) => {
                                              if (!current[caption.id]) {
                                                return current
                                              }
                                              const next = { ...current }
                                              delete next[caption.id]
                                              return next
                                            }
                                          )
                                          setSubtitleFieldNonce((current) => ({
                                            ...current,
                                            [caption.id]:
                                              (current[caption.id] ?? 0) + 1,
                                          }))
                                          setSubtitleFieldSaveStates(
                                            (current) => ({
                                              ...current,
                                              [caption.id]: {
                                                dirty: false,
                                                valid: false,
                                              },
                                            })
                                          )
                                          onNote(
                                            "자막을 초기화했습니다. 다시 만들면 자동 자막과 타이밍이 적용됩니다."
                                          )
                                        }}
                                      >
                                        초기화
                                      </Button>
                                      <Button
                                        size="sm"
                                        isDisabled={
                                          Boolean(busy) ||
                                          !(
                                            subtitleFieldSaveStates[caption.id]
                                              ?.valid ||
                                            Boolean(
                                              pendingSubtitleConfirmIds[
                                                caption.id
                                              ]
                                            )
                                          )
                                        }
                                        onPress={() => {
                                          const form = document.getElementById(
                                            `subtitle-edit-${caption.id}`
                                          )
                                          if (form instanceof HTMLFormElement) {
                                            form.requestSubmit()
                                          }
                                        }}
                                      >
                                        저장
                                      </Button>
                                    </div>
                                  </div>
                                  <div
                                    aria-hidden
                                    className="border-b border-separator"
                                  />
                                  <SubtitleLineFields
                                    key={`${caption.id}:${subtitleFieldNonce[caption.id] ?? 0}:${caption.text}:${caption.emphasis.join(",")}`}
                                    formId={`subtitle-edit-${caption.id}`}
                                    value={caption.text}
                                    emphasis={caption.emphasis}
                                    characterLimit={subtitleLineCharacterLimit(
                                      settings.bodySubtitleText
                                    )}
                                    needsConfirm={Boolean(
                                      pendingSubtitleConfirmIds[caption.id]
                                    )}
                                    onFocus={() =>
                                      setSelectedSubtitleId(caption.id)
                                    }
                                    onSaveStateChange={(nextState) => {
                                      setSubtitleFieldSaveStates((current) => {
                                        const previous = current[caption.id]
                                        if (
                                          previous?.dirty === nextState.dirty &&
                                          previous.valid === nextState.valid
                                        ) {
                                          return current
                                        }
                                        return {
                                          ...current,
                                          [caption.id]: nextState,
                                        }
                                      })
                                    }}
                                    onCommit={(text, emphasis) => {
                                      editingReportScriptRef.current = false
                                      scriptReviewDirtyRef.current = false
                                      onProject((current) => {
                                        const withText =
                                          updateEditedSubtitleCue(
                                            current.subtitles,
                                            caption.id,
                                            text,
                                            settings.bodySubtitleText
                                          )
                                        const subtitles = withText.map(
                                          (item) =>
                                            item.id === caption.id
                                              ? {
                                                  ...item,
                                                  originalEmphasis:
                                                    item.originalEmphasis ?? [
                                                      ...item.emphasis,
                                                    ],
                                                  emphasis,
                                                  edited: true,
                                                }
                                              : item
                                        )
                                        return syncNarrationFromSubtitleEdit(
                                          current,
                                          subtitles,
                                          caption.sceneId
                                        )
                                      })
                                      setPendingSubtitleConfirmIds(
                                        (current) => {
                                          if (!current[caption.id]) {
                                            return current
                                          }
                                          const next = { ...current }
                                          delete next[caption.id]
                                          return next
                                        }
                                      )
                                      onNote(
                                        `자막 ${index + 1}을 저장했습니다. 다시 만들면 영상에 반영됩니다.`
                                      )
                                    }}
                                  />
                                </div>
                              ))
                            ) : (
                              <p className="py-2 text-sm text-muted">
                                표시할 자막이 없습니다.
                              </p>
                            )
                          ) : (
                            <p className="py-2 text-sm text-muted">
                              초안 영상이 준비되면 확정된 자막 구간이 여기에
                              표시됩니다.
                            </p>
                          )}
                        </Card.Content>
                      </Card>
                    ) : null}
                    {mode === "preview" &&
                    compositionPane === "body" &&
                    project.productionMode === "buildup2" &&
                    activeBodyCuts.length ? (
                      <Card>
                        <Card.Header className="min-h-16 border-b border-separator pb-4">
                          <Card.Title className={cardTitleClass}>
                            삭제한 본문 구간
                          </Card.Title>
                          <Card.Description className={cardDescriptionClass}>
                            복원 후 본문을 다시 만들면 영상·자막에 반영됩니다.
                          </Card.Description>
                        </Card.Header>
                        <Card.Content className="flex flex-col gap-3">
                          {renderDeletedBodyCutsPanel()}
                        </Card.Content>
                      </Card>
                    ) : null}
                    {mode === "final" ? (
                      <>
                        <Card>
                          <Card.Header className="min-h-16 border-b border-separator pb-4">
                            <Card.Title className={cardTitleClass}>
                              완성 영상
                            </Card.Title>
                            <Card.Description className={cardDescriptionClass}>
                              최종본을 확인하거나 내려받을 수 있습니다.
                            </Card.Description>
                          </Card.Header>
                          <Card.Content className="flex flex-col gap-4">
                            <div className="flex flex-wrap gap-3">
                              {project.outputUrl ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  isDisabled={Boolean(downloadBusy)}
                                  onPress={() =>
                                    void downloadOutputAsset(
                                      "video",
                                      project.outputUrl
                                    )
                                  }
                                >
                                  {downloadBusy === "video"
                                    ? "저장 중"
                                    : "영상 받기"}
                                </Button>
                              ) : null}
                              {project.thumbnailUrl ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  isDisabled={Boolean(downloadBusy)}
                                  onPress={() =>
                                    void downloadOutputAsset(
                                      "thumbnail",
                                      project.thumbnailUrl
                                    )
                                  }
                                >
                                  {downloadBusy === "thumbnail"
                                    ? "저장 중"
                                    : "썸네일 받기"}
                                </Button>
                              ) : null}
                            </div>
                          </Card.Content>
                        </Card>
                        <Card>
                          <Card.Header className="min-h-16 border-b border-separator pb-4">
                            <Card.Title className={cardTitleClass}>
                              YouTube 업로드
                            </Card.Title>
                            <Card.Description className={cardDescriptionClass}>
                              비공개로 올린 뒤 선택한 시각에 공개합니다.
                            </Card.Description>
                          </Card.Header>
                          <Card.Content className="flex flex-col gap-4">
                            <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
                              <label className="flex flex-col gap-1.5 text-sm">
                                <span>공개 시각</span>
                                <input
                                  type="datetime-local"
                                  value={scheduledAtDraft}
                                  onChange={(event) =>
                                    updateYoutubeScheduleDraft(
                                      event.currentTarget.value
                                    )
                                  }
                                  className={field}
                                />
                              </label>
                              <Button
                                variant="outline"
                                isDisabled={
                                  !scheduledAtDirty || !scheduledAtDraft.trim()
                                }
                                onPress={saveYoutubeSchedule}
                              >
                                저장
                              </Button>
                            </div>
                            <p className="text-sm text-muted">
                              권장 공개는 오전 6–9시(기본 7시)입니다.
                              {scheduleInWindow
                                ? ""
                                : uploadAt === scheduledAtDraft
                                  ? " 권장 시간 밖이어도 선택한 시각 그대로 예약합니다."
                                  : ` 선택한 시각이 지났으므로 예약에는 ${uploadAt.replace("T", " ")}를 넣습니다.`}
                            </p>
                            {project.youtubeUploadUrl ? (
                              <div className="flex flex-wrap items-center justify-end gap-3">
                                <a
                                  className="text-sm underline"
                                  href={project.youtubeUploadUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  YouTube에서 열기
                                </a>
                              </div>
                            ) : null}
                            {youtubeReconnectRequired ? (
                              <div className="flex justify-end">
                                <Button
                                  variant="outline"
                                  onPress={() => {
                                    window.location.href = youtubeReconnectUrl
                                  }}
                                >
                                  뉴스스토리 YouTube 다시 연결
                                </Button>
                              </div>
                            ) : null}
                          </Card.Content>
                        </Card>
                      </>
                    ) : null}
                  </>
                ) : null}

                {mode === "preview" ? (
                  <div className="flex items-center justify-end gap-3 pt-2 pb-1">
                    <Button
                      variant="outline"
                      isDisabled={
                        busyMatches(busy, "preview")
                          ? remakingPreviewPart !== "all"
                          : busy !== ""
                      }
                      onPress={() => void remakePreview("all")}
                    >
                      <LoadingButtonLabel
                        loading={
                          busyMatches(busy, "preview") &&
                          remakingPreviewPart === "all"
                        }
                        label="전체 다시 만들기"
                        loadingLabel="취소"
                        progress={previewProgress}
                      />
                    </Button>
                    {compositionPane === "body" &&
                    project.productionMode === "buildup2" ? (
                      <select
                        aria-label="본문 배속"
                        value={sourcePlaybackRate}
                        onChange={(event) => {
                          const rate = normalizeSourcePlaybackRate(
                            event.currentTarget.value
                          )
                          setSourcePlaybackChoice({
                            projectId: project.id,
                            rate,
                          })
                          onProject({ sourcePlaybackRate: rate })
                        }}
                        className="h-10 rounded-xl border border-separator bg-background px-3 text-sm outline-none focus:border-foreground/40"
                      >
                        {SOURCE_PLAYBACK_RATES.map((rate) => (
                          <option key={rate} value={rate}>
                            {rate === 1
                              ? "원배속"
                              : `배속 ${rate.toFixed(1)}배`}
                          </option>
                        ))}
                      </select>
                    ) : null}
                    {compositionPane !== "all" ? (
                      <Button
                        variant="outline"
                        isDisabled={
                          !optionalPaneEnabled ||
                          (busyMatches(busy, "preview")
                            ? remakingPreviewPart !== compositionPane
                            : busy !== "")
                        }
                        onPress={() => void remakePreview(compositionPane)}
                      >
                        <LoadingButtonLabel
                          loading={
                            busyMatches(busy, "preview") &&
                            remakingPreviewPart === compositionPane
                          }
                          label={`${partPreviewLabel} 다시 만들기`}
                          loadingLabel="취소"
                          progress={previewProgress}
                        />
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      </div>
      <Modal isOpen={supplementOpen} onOpenChange={setSupplementOpen}>
        <Modal.Backdrop isDismissable>
          <Modal.Container placement="center" size="lg">
            <Modal.Dialog>
              <Modal.Header>
                <Modal.Heading>내용 첨부</Modal.Heading>
              </Modal.Header>
              <Modal.Body>
                <textarea
                  autoFocus
                  rows={10}
                  maxLength={5000}
                  value={supplementDraft}
                  onChange={(event) =>
                    setSupplementDraft(event.currentTarget.value)
                  }
                  placeholder="대본에서 강조하거나 원본 내용과 연결할 정보를 입력하세요."
                  className={field}
                />
              </Modal.Body>
              <Modal.Footer className="justify-end">
                <Button
                  variant="outline"
                  onPress={() => setSupplementOpen(false)}
                >
                  취소
                </Button>
                <Button
                  onPress={() => {
                    onProject({
                      supplementalContext: supplementDraft
                        .trim()
                        .slice(0, 5000),
                    })
                    setSupplementOpen(false)
                    onNote("첨부 내용을 저장했습니다.")
                  }}
                >
                  저장
                </Button>
              </Modal.Footer>
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      </Modal>
    </>
  )
}

const REVIEW_STEP_COPY = {
  script: {
    title: "내용 검수·확정",
  },
  direction: {
    title: "화면 연출",
  },
  preview: {
    title: "초안 검수·수정",
  },
  final: {
    title: "최종본",
  },
} satisfies Record<
  Exclude<NewsClipStep, "issue" | "source" | "angles">,
  { title: string }
>

function transcriptSegmentSpeechBounds(segment: TranscriptSegment) {
  const words = segment.words.filter(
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

function transcriptTextInsideRange(
  transcript: TranscriptSegment[],
  range: { start: number; end: number }
) {
  return transcript
    .filter((segment) => {
      const speech = transcriptSegmentSpeechBounds(segment)
      return speech.end > range.start && speech.start < range.end
    })
    .map((segment) => segment.text.trim())
    .filter(Boolean)
    .join(" ")
}

function ReviewTranscriptSegment({
  segment,
  disabled,
  needsConfirm = false,
  canDelete,
  canMergeNext,
  canUndoMerge,
  onDelete,
  onUndoMerge,
  onSave,
  onMergeNext,
}: {
  segment: TranscriptSegment
  disabled: boolean
  needsConfirm?: boolean
  canDelete: boolean
  canMergeNext: boolean
  canUndoMerge: boolean
  onDelete: () => void
  onUndoMerge: () => void
  onSave: (text: string) => void
  onMergeNext: () => void
}) {
  const [draft, setDraft] = useState(segment.text)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const normalized = draft.replace(/\s+/g, " ").trim()
  const changed = Boolean(normalized) && normalized !== segment.text
  const dirty = changed || needsConfirm

  useLayoutEffect(() => {
    resizeTextareaToContent(textareaRef.current)
  }, [draft])

  return (
    <div className="grid gap-3 py-4 first:pt-0 last:pb-0 sm:grid-cols-[92px_minmax(0,1fr)]">
      <span className="pt-2.5 text-xs text-muted tabular-nums">
        {time(segment.start)}–{time(segment.end)}
      </span>
      <div className="flex min-w-0 flex-col gap-2">
        <textarea
          ref={textareaRef}
          rows={1}
          value={draft}
          disabled={disabled}
          aria-label={`${time(segment.start)} 본문 원문`}
          onChange={(event) => setDraft(event.currentTarget.value)}
          className={`${field} min-h-11 resize-none overflow-hidden leading-6`}
        />
        <div className="flex justify-end gap-2">
          {dirty ? (
            <span className="mr-auto self-center text-xs text-warning">
              저장 전
            </span>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            isDisabled={disabled || dirty || !canDelete}
            onPress={onDelete}
          >
            구간 삭제
          </Button>
          {canMergeNext ? (
            <Button
              size="sm"
              variant="outline"
              isDisabled={disabled || dirty}
              onPress={onMergeNext}
            >
              다음 구간과 합치기
            </Button>
          ) : null}
          {canUndoMerge ? (
            <Button
              size="sm"
              variant="outline"
              isDisabled={disabled || changed}
              onPress={onUndoMerge}
            >
              합치기 취소
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            isDisabled={disabled || !dirty || !normalized}
            onPress={() => onSave(normalized)}
          >
            저장
          </Button>
        </div>
      </div>
    </div>
  )
}

function SubtitleLineFields({
  formId,
  value,
  emphasis,
  characterLimit,
  needsConfirm = false,
  onFocus,
  onSaveStateChange,
  onCommit,
}: {
  formId: string
  value: string
  emphasis: string[]
  characterLimit: number
  needsConfirm?: boolean
  onFocus: () => void
  onSaveStateChange: (state: { dirty: boolean; valid: boolean }) => void
  onCommit: (value: string, emphasis: string[]) => void
}) {
  const [draft, setDraft] = useState<[string, string]>(() =>
    splitSubtitleLines(value)
  )
  const [emphasisDraft, setEmphasisDraft] = useState(() => emphasis.join(", "))
  const safeLimit = Math.max(1, characterLimit)
  const firstLineLength = subtitleCharacterCount(draft[0])
  const secondLineLength = subtitleCharacterCount(draft[1])
  const firstLineOver = firstLineLength > safeLimit
  const secondLineOver = secondLineLength > safeLimit
  const committedText = commitSubtitleLines(draft[0], draft[1])
  const savedText = commitSubtitleLines(...splitSubtitleLines(value))
  const committedEmphasis = emphasisDraft
    .split(",")
    .map((word) => word.trim())
    .filter(Boolean)
  const savedEmphasis = emphasis.map((word) => word.trim()).filter(Boolean)
  function saveStateFor(
    nextDraft: [string, string],
    nextEmphasisDraft: string
  ) {
    const nextText = commitSubtitleLines(nextDraft[0], nextDraft[1])
    const nextEmphasis = nextEmphasisDraft
      .split(",")
      .map((word) => word.trim())
      .filter(Boolean)
    const textDirty =
      nextText !== savedText ||
      nextEmphasis.join("\n") !== savedEmphasis.join("\n")
    const dirty = textDirty || needsConfirm
    const widthValid =
      subtitleCharacterCount(nextDraft[0]) <= safeLimit &&
      subtitleCharacterCount(nextDraft[1]) <= safeLimit
    return {
      dirty,
      valid: dirty && Boolean(nextText) && (needsConfirm || widthValid),
    }
  }
  const { dirty, valid } = saveStateFor(draft, emphasisDraft)
  function updateLine(index: 0 | 1, nextValue: string) {
    const next: [string, string] = [draft[0], draft[1]]
    next[index] = nextValue
    setDraft(next)
    onSaveStateChange(saveStateFor(next, emphasisDraft))
  }

  function commit() {
    const nextValue = committedText
    setDraft(splitSubtitleLines(nextValue || value))
    setEmphasisDraft(committedEmphasis.join(", "))
    onCommit(nextValue, committedEmphasis)
    onSaveStateChange({ dirty: false, valid: false })
  }

  return (
    <form
      id={formId}
      className="grid min-w-0 items-start gap-3 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]"
      onSubmit={(event) => {
        event.preventDefault()
        if (valid) commit()
      }}
      onFocusCapture={() => {
        onFocus()
      }}
    >
      <div className="grid min-w-0 gap-3">
        <label className="flex min-w-0 flex-col gap-2">
          <span className="text-sm">
            1줄 · 최대 {safeLimit}자
            {firstLineOver ? (
              <span className="ml-2 text-danger">폭 초과</span>
            ) : null}
          </span>
          <div className="relative">
            <input
              aria-label="자막 1줄"
              value={draft[0]}
              onChange={(event) => updateLine(0, event.currentTarget.value)}
              className={`${field} pr-14 ${firstLineOver ? "border-danger" : ""}`}
            />
            <span
              className={`pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs tabular-nums ${firstLineOver ? "text-danger" : "text-muted"}`}
            >
              {firstLineLength}/{safeLimit}
            </span>
          </div>
        </label>
        <label className="flex min-w-0 flex-col gap-2">
          <span className="text-sm">
            2줄 · 선택 · 최대 {safeLimit}자
            {secondLineOver ? (
              <span className="ml-2 text-danger">폭 초과</span>
            ) : null}
          </span>
          <div className="relative">
            <input
              aria-label="자막 2줄"
              value={draft[1]}
              onChange={(event) => updateLine(1, event.currentTarget.value)}
              className={`${field} pr-14 ${secondLineOver ? "border-danger" : ""}`}
            />
            <span
              className={`pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs tabular-nums ${secondLineOver ? "text-danger" : "text-muted"}`}
            >
              {secondLineLength}/{safeLimit}
            </span>
          </div>
        </label>
      </div>
      <label className="flex min-w-0 flex-col gap-2">
        <span className="text-sm">강조 단어</span>
        <input
          value={emphasisDraft}
          onChange={(event) => {
            const nextValue = event.currentTarget.value
            setEmphasisDraft(nextValue)
            onSaveStateChange(saveStateFor(draft, nextValue))
          }}
          className={field}
        />
      </label>
      <div className="flex min-h-8 items-center justify-end gap-2 sm:col-span-2">
        {dirty ? <span className="text-xs text-warning">저장 전</span> : null}
      </div>
    </form>
  )
}

function bodySourceTransform(zoom: number, fit: NewsMediaFit) {
  return fit === "contain"
    ? Math.max(ZOOM_SLIDER_MIN, Math.min(ZOOM_SLIDER_MAX, zoom))
    : Math.max(1, Math.min(ZOOM_SLIDER_MAX, zoom))
}

function mediaMotionStyle(
  motion: NewsMediaMotion,
  baseScale: number,
  durationSeconds: number
): CSSProperties {
  const safeScale = Math.max(
    ZOOM_SLIDER_MIN,
    Math.min(ZOOM_SLIDER_MAX, baseScale)
  )
  if (motion === "none") {
    return { transform: `scale(${safeScale})` }
  }
  const amount = newsMediaMotionAmount(durationSeconds)
  const motionScale = safeScale * (1 + amount)
  const panOffset = `${(amount * 50).toFixed(2)}%`
  const [from, to] =
    motion === "zoom-in"
      ? [`scale(${safeScale})`, `scale(${motionScale})`]
      : motion === "zoom-out"
        ? [`scale(${motionScale})`, `scale(${safeScale})`]
        : motion === "pan-left"
          ? [
              `scale(${motionScale}) translateX(${panOffset})`,
              `scale(${motionScale}) translateX(-${panOffset})`,
            ]
          : [
              `scale(${motionScale}) translateX(-${panOffset})`,
              `scale(${motionScale}) translateX(${panOffset})`,
            ]
  return {
    "--news-motion-from": from,
    "--news-motion-to": to,
    animationName: `news-media-${motion}`,
    animationDuration: `${Math.max(0.8, durationSeconds)}s`,
    animationTimingFunction: "linear",
    animationFillMode: "forwards",
    backfaceVisibility: "hidden",
    willChange: "transform",
  } as CSSProperties
}

type PositionedMediaVideoProps = Omit<
  VideoHTMLAttributes<HTMLVideoElement>,
  "className" | "style"
> & {
  videoRef: RefObject<HTMLVideoElement | null>
  fit: NewsMediaFit
  zoom: number
  positionX: number
  positionY: number
  mediaStyle: CSSProperties
}

/** 전체 캔버스 박스가 아니라 실제 영상 픽셀 레이어만 크기·위치를 바꾼다. */
function PositionedMediaVideo({
  videoRef,
  fit,
  zoom,
  positionX,
  positionY,
  mediaStyle,
  onLoadedMetadata,
  ...videoProps
}: PositionedMediaVideoProps) {
  const [aspectRatio, setAspectRatio] = useState(16 / 9)
  const placement = newsMediaPlacementPercent({
    mediaAspectRatio: aspectRatio,
    fit,
    zoom,
    positionX,
    positionY,
  })

  return (
    <div
      className="absolute"
      style={{
        left: `${placement.leftPercent}%`,
        top: `${placement.topPercent}%`,
        width: `${placement.widthPercent}%`,
        height: `${placement.heightPercent}%`,
      }}
    >
      <video
        {...videoProps}
        ref={videoRef}
        className="size-full"
        style={{
          ...mediaStyle,
          transformOrigin: `${positionX}% ${positionY}%`,
        }}
        onLoadedMetadata={(event) => {
          const width = event.currentTarget.videoWidth
          const height = event.currentTarget.videoHeight
          if (width > 0 && height > 0) setAspectRatio(width / height)
          onLoadedMetadata?.(event)
        }}
      />
    </div>
  )
}

function BodySourceVideo({
  videoRef,
  src,
  zoom,
  fit,
  cropX,
  cropY,
  currentTime,
  onDuration,
}: {
  videoRef: RefObject<HTMLVideoElement | null>
  src: string
  zoom: number
  fit: NewsMediaFit
  cropX: number
  cropY: number
  currentTime: number
  onDuration?: (duration: number) => void
}) {
  return (
    <PositionedMediaVideo
      videoRef={videoRef}
      src={src}
      fit={fit}
      zoom={bodySourceTransform(zoom, fit)}
      positionX={cropX}
      positionY={cropY}
      mediaStyle={{ transform: "scale(1)" }}
      muted
      playsInline
      preload="metadata"
      onLoadedMetadata={(event) => {
        event.currentTarget.playbackRate = NEWS_SOURCE_PLAYBACK_RATE
        event.currentTarget.currentTime = Math.max(0, currentTime)
        if (
          onDuration &&
          Number.isFinite(event.currentTarget.duration) &&
          event.currentTarget.duration > 0
        ) {
          onDuration(event.currentTarget.duration)
        }
      }}
    />
  )
}

function DirectionBodySourceVideo({
  videoRef,
  src,
  zoom,
  fit,
  cropX,
  cropY,
  sourceStart,
  sourceEnd,
  onDuration,
  onPlayingChange,
  onTimeChange,
}: {
  videoRef: RefObject<HTMLVideoElement | null>
  src: string
  zoom: number
  fit: NewsMediaFit
  cropX: number
  cropY: number
  sourceStart: number
  sourceEnd?: number
  onDuration: (duration: number) => void
  onPlayingChange: (playing: boolean) => void
  onTimeChange: (time: number) => void
}) {
  return (
    <PositionedMediaVideo
      videoRef={videoRef}
      src={src}
      fit={fit}
      zoom={bodySourceTransform(zoom, fit)}
      positionX={cropX}
      positionY={cropY}
      mediaStyle={{ transform: "scale(1)" }}
      muted
      playsInline
      preload="metadata"
      onLoadedMetadata={(event) => {
        event.currentTarget.playbackRate = NEWS_SOURCE_PLAYBACK_RATE
        if (Number.isFinite(event.currentTarget.duration)) {
          onDuration(event.currentTarget.duration)
        }
        event.currentTarget.currentTime = sourceStart
        onTimeChange(sourceStart)
      }}
      onPlay={() => onPlayingChange(true)}
      onPause={() => onPlayingChange(false)}
      onEnded={() => onPlayingChange(false)}
      onTimeUpdate={(event) => {
        const end = sourceEnd ?? event.currentTarget.duration
        if (event.currentTarget.currentTime >= end) {
          event.currentTarget.pause()
          event.currentTarget.currentTime = sourceStart
        }
        onTimeChange(event.currentTarget.currentTime)
      }}
    />
  )
}

function SceneCropPreview({
  sourceUrl,
  sourceStart,
  sourceEnd,
  crop,
  motion,
  title,
  subtitle,
  sourceCredit,
  muted = false,
  fit = "cover",
  settings,
}: {
  sourceUrl: string
  sourceStart: number
  sourceEnd: number
  crop: CropPosition
  motion: NewsMediaMotion
  title: string
  subtitle: string
  sourceCredit: string
  muted?: boolean
  fit?: "cover" | "contain"
  settings: NewsClipSettings
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const [playing, setPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(sourceStart)
  const [motionStartOffset, setMotionStartOffset] = useState(0)
  const safeStart = Math.max(0, sourceStart)
  const safeEnd = Math.max(safeStart + 0.1, sourceEnd)
  const resolvedFit = fit
  const previewScale =
    resolvedFit === "contain"
      ? Math.max(ZOOM_SLIDER_MIN, Math.min(ZOOM_SLIDER_MAX, crop.zoom))
      : Math.max(1, Math.min(ZOOM_SLIDER_MAX, crop.zoom))

  useEffect(() => {
    const video = videoRef.current
    if (!video?.readyState) return
    video.pause()
    video.currentTime = safeStart
    setCurrentTime(safeStart)
    setPlaying(false)
    setMotionStartOffset(0)
  }, [motion, safeStart, sourceUrl])

  const motionPreviewStyle = mediaMotionStyle(
    motion,
    1,
    safeEnd - safeStart
  )
  if (motion !== "none") {
    motionPreviewStyle.animationDelay = `-${motionStartOffset}s`
    motionPreviewStyle.animationPlayState = playing ? "running" : "paused"
    motionPreviewStyle.animationFillMode = "both"
  }

  return (
    <div className="flex flex-col gap-3 rounded-xl bg-default p-3">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-medium">실시간 화면 미리보기</span>
        <span className="text-xs text-muted tabular-nums">
          {time(safeStart)} → {time(safeEnd)}
        </span>
      </div>
      <NewsFramePreview
        mode="body"
        title={title}
        subtitle={subtitle}
        sourceCredit={sourceCredit}
        settings={settings}
        zoom={crop.zoom}
        className="mx-auto w-full max-w-[260px] rounded-xl shadow-none"
        videoContent={
          <PositionedMediaVideo
            videoRef={videoRef}
            src={sourceUrl}
            fit={resolvedFit}
            zoom={previewScale}
            positionX={crop.x}
            positionY={crop.y}
            mediaStyle={motionPreviewStyle}
            muted={muted}
            playsInline
            preload="metadata"
            onLoadedMetadata={(event) => {
              event.currentTarget.playbackRate = NEWS_SOURCE_PLAYBACK_RATE
              event.currentTarget.currentTime = safeStart
              setCurrentTime(safeStart)
              setMotionStartOffset(0)
            }}
            onPlay={(event) => {
              setMotionStartOffset(
                Math.max(0, event.currentTarget.currentTime - safeStart)
              )
              setPlaying(true)
            }}
            onPause={() => setPlaying(false)}
            onEnded={() => {
              setPlaying(false)
              setMotionStartOffset(0)
            }}
            onTimeUpdate={(event) => {
              if (event.currentTarget.currentTime >= safeEnd) {
                event.currentTarget.pause()
                event.currentTarget.currentTime = safeStart
                setMotionStartOffset(0)
              }
              setCurrentTime(event.currentTarget.currentTime)
            }}
          />
        }
      />
      <div className="flex items-center gap-3">
        <Button
          size="sm"
          variant="outline"
          aria-label={playing ? "미리보기 일시정지" : "미리보기 재생"}
          onPress={() => {
            const video = videoRef.current
            if (!video) return
            if (video.paused) {
              if (
                video.currentTime < safeStart ||
                video.currentTime >= safeEnd
              ) {
                video.currentTime = safeStart
                setMotionStartOffset(0)
              }
              void video.play().catch(() => undefined)
            } else {
              video.pause()
            }
          }}
        >
          {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
        </Button>
        <input
          aria-label="실시간 화면 미리보기 재생 위치"
          type="range"
          min={safeStart}
          max={safeEnd}
          step={0.1}
          value={Math.max(safeStart, Math.min(safeEnd, currentTime))}
          onChange={(event) => {
            const value = Number(event.currentTarget.value)
            if (videoRef.current) videoRef.current.currentTime = value
            setCurrentTime(value)
          }}
          className="min-w-0 flex-1"
        />
        <span className="shrink-0 text-xs text-muted tabular-nums">
          {time(currentTime)}
        </span>
      </div>
    </div>
  )
}

function SourceRangeTimeline({
  scene,
  sourceId,
  duration,
  requiredDuration,
  minimumDuration,
  maximumDuration,
  onMove,
}: {
  scene: NewsReportScene
  sourceId: string
  duration: number
  requiredDuration?: number
  minimumDuration?: number
  maximumDuration?: number
  onMove: (sourceStart: number, sourceEnd: number) => void
}) {
  const safeDuration = Math.max(0.1, duration, scene.sourceEnd)
  const minimumLength = Math.min(
    Math.max(0.1, minimumDuration ?? 0.5),
    safeDuration
  )
  const maximumLength = Math.min(
    safeDuration,
    Math.max(minimumLength, maximumDuration ?? safeDuration)
  )
  const requestedEnd = Math.max(
    scene.sourceEnd,
    scene.sourceStart + Math.max(0, requiredDuration ?? 0)
  )
  const requestedStart = Math.max(
    0,
    Math.min(scene.sourceStart, Math.max(0, safeDuration - minimumLength))
  )
  const requestedLength = Math.max(
    minimumLength,
    Math.min(maximumLength, requestedEnd - requestedStart)
  )
  const start = Math.min(
    requestedStart,
    Math.max(0, safeDuration - requestedLength)
  )
  const end = Math.min(safeDuration, start + requestedLength)
  const segmentLength = end - start
  const maxMoveStart = Math.max(0, safeDuration - segmentLength)
  const startPercent = (start / safeDuration) * 100
  const endPercent = (end / safeDuration) * 100
  const stripUrl = sourceId
    ? `/api/news-clips/timeline-strip?sourceId=${encodeURIComponent(sourceId)}&v=3`
    : ""

  return (
    <div className="rounded-xl bg-default px-3 py-3">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="font-medium">영상 구간</span>
        <span className="text-muted tabular-nums">
          {time(start)} → {time(end)} · {segmentLength.toFixed(1)}초
        </span>
      </div>
      <div
        className="relative mt-3 h-12 overflow-hidden rounded-lg bg-neutral-900"
        style={
          stripUrl
            ? {
                backgroundImage: `url("${stripUrl}")`,
                backgroundPosition: "center",
                backgroundRepeat: "no-repeat",
                backgroundSize: "100% 100%",
              }
            : undefined
        }
      >
        <div
          className="absolute inset-y-0 left-0 bg-black/60"
          style={{ width: `${startPercent}%` }}
        />
        <div
          className="absolute inset-y-0 right-0 bg-black/60"
          style={{ width: `${Math.max(0, 100 - endPercent)}%` }}
        />
        <div
          className="absolute inset-y-0 border-y-2 border-foreground/90 bg-white/5"
          style={{
            left: `${startPercent}%`,
            width: `${Math.max(0, endPercent - startPercent)}%`,
          }}
        />
        <input
          aria-label="영상 구간 이동"
          type="range"
          min={0}
          max={maxMoveStart}
          step={0.1}
          value={Math.min(start, maxMoveStart)}
          onChange={(event) => {
            const nextStart = Math.max(
              0,
              Math.min(maxMoveStart, Number(event.currentTarget.value))
            )
            onMove(nextStart, nextStart + segmentLength)
          }}
          className="source-range-input z-10"
        />
      </div>
      <div className="flex justify-between text-xs text-muted tabular-nums">
        <span>{time(0)}</span>
        <span>{time(safeDuration)}</span>
      </div>
      <div className="mt-3 grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-2">
          <span className="flex items-center justify-between text-xs">
            <span>시작</span>
            <span className="text-muted tabular-nums">{time(start)}</span>
          </span>
          <input
            aria-label="영상 시작 지점"
            type="range"
            min={Math.max(0, end - maximumLength)}
            max={Math.max(0, end - minimumLength)}
            step={0.1}
            value={start}
            onChange={(event) => {
              const minimumStart = Math.max(0, end - maximumLength)
              const maximumStart = Math.max(0, end - minimumLength)
              const nextStart = Math.max(
                minimumStart,
                Math.min(maximumStart, Number(event.currentTarget.value))
              )
              onMove(nextStart, end)
            }}
          />
        </label>
        <label className="flex flex-col gap-2">
          <span className="flex items-center justify-between text-xs">
            <span>종료</span>
            <span className="text-muted tabular-nums">{time(end)}</span>
          </span>
          <input
            aria-label="영상 종료 지점"
            type="range"
            min={Math.min(safeDuration, start + minimumLength)}
            max={Math.min(safeDuration, start + maximumLength)}
            step={0.1}
            value={end}
            onChange={(event) => {
              const nextEnd = Math.min(
                Math.min(safeDuration, start + maximumLength),
                Math.max(
                  start + minimumLength,
                  Number(event.currentTarget.value)
                )
              )
              onMove(start, nextEnd)
            }}
          />
        </label>
      </div>
    </div>
  )
}

function RangeInput({
  label,
  value,
  min,
  max,
  step,
  formatValue,
  onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  formatValue: (value: number) => string
  onChange: (value: number) => void
}) {
  return (
    <label className="flex flex-col gap-2">
      <span className="flex justify-between text-sm">
        <span>{label}</span>
        <span className="text-muted tabular-nums">{formatValue(value)}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
      />
    </label>
  )
}

function ratioPercent(value: number) {
  return `${Math.round(value * 100)}%`
}

function axisPosition(value: number, start: string, end: string) {
  // 중앙(50) = 0%. 표시값은 기존 1칸당 2% 감각을 유지한다.
  const offset = Math.round((value - POSITION_SLIDER_CENTER) * 2)
  if (Math.abs(offset) <= 2) return "가운데"
  return offset < 0 ? `${start} ${Math.abs(offset)}%` : `${end} ${offset}%`
}

function snapshotSceneLayout(
  scene: NewsReportScene,
  fallbackCrop: CropPosition,
  fallbackFit: NewsMediaFit = "cover"
): SceneLayoutDraft {
  const savedCrop = scene.crop ?? fallbackCrop
  return {
    crop: {
      ...savedCrop,
      x: Math.max(
        POSITION_SLIDER_MIN,
        Math.min(POSITION_SLIDER_MAX, savedCrop.x)
      ),
      y: Math.max(
        POSITION_SLIDER_MIN,
        Math.min(POSITION_SLIDER_MAX, savedCrop.y)
      ),
    },
    fit: scene.fit ?? fallbackFit,
    sourceStart: scene.sourceStart,
    sourceEnd: scene.sourceEnd,
    motion: normalizeNewsMediaMotion(scene.motion),
  }
}

function sceneLayoutFor(
  scene: NewsReportScene,
  project: NewsClipProject,
  drafts: Record<string, SceneLayoutDraft>
) {
  const fallbackFit: NewsMediaFit = "cover"
  return (
    drafts[scene.id] ?? snapshotSceneLayout(scene, project.crop, fallbackFit)
  )
}

function sceneLayoutDirty(
  draft: SceneLayoutDraft,
  scene: NewsReportScene,
  fallbackCrop: CropPosition,
  fallbackFit: NewsMediaFit = "cover"
) {
  const saved = snapshotSceneLayout(scene, fallbackCrop, fallbackFit)
  return (
    draft.sourceStart !== saved.sourceStart ||
    draft.sourceEnd !== saved.sourceEnd ||
    draft.crop.x !== saved.crop.x ||
    draft.crop.y !== saved.crop.y ||
    draft.crop.zoom !== saved.crop.zoom ||
    draft.crop.faceTracking !== saved.crop.faceTracking ||
    draft.fit !== saved.fit ||
    draft.motion !== saved.motion
  )
}

function snapshotIntroLayout(project: NewsClipProject): IntroLayoutDraft {
  const fallbackFit: NewsMediaFit = "cover"
  return {
    introStillTimeSeconds: project.introStillTimeSeconds,
    introStillFit:
      project.introStillFit === "contain" || project.introStillFit === "cover"
        ? project.introStillFit
        : fallbackFit,
    introStillZoom: project.introStillZoom,
    introStillX: Math.max(
      POSITION_SLIDER_MIN,
      Math.min(POSITION_SLIDER_MAX, project.introStillX)
    ),
    introStillY: Math.max(
      POSITION_SLIDER_MIN,
      Math.min(POSITION_SLIDER_MAX, project.introStillY)
    ),
    introMotion: normalizeNewsMediaMotion(project.introMotion, "zoom-in"),
  }
}

function sameIntroLayout(left: IntroLayoutDraft, right: IntroLayoutDraft) {
  return (
    left.introStillTimeSeconds === right.introStillTimeSeconds &&
    left.introStillFit === right.introStillFit &&
    left.introStillZoom === right.introStillZoom &&
    left.introStillX === right.introStillX &&
    left.introStillY === right.introStillY &&
    left.introMotion === right.introMotion
  )
}

function initialIntroSourceDuration(project: NewsClipProject) {
  if (project.introSourceId) {
    const source = [project.source, ...project.supportingSources].find(
      (item) => item?.id === project.introSourceId
    )
    if (source) return Math.max(0.1, source.durationSeconds || 12)
  }
  return Math.max(
    0.1,
    project.source?.durationSeconds ?? 0,
    ...project.candidates.map((candidate) => candidate.sourceEnd),
    ...project.reportScenes.map((scene) => scene.sourceEnd)
  )
}

function manualHookRangeKey(project: NewsClipProject) {
  const hook = buildupHookScenes(project.reportScenes)[0]
  return [
    project.id,
    project.source?.id ?? "",
    project.selectedAngleId,
    project.selectedCandidateId,
    hook?.sourceStart ?? "",
    hook?.sourceEnd ?? "",
  ].join(":")
}

function defaultManualHookRange(project: NewsClipProject) {
  const savedHook = buildupHookScenes(project.reportScenes)[0]
  const angle = project.angleOptions.find(
    (item) => item.id === project.selectedAngleId
  )
  const candidate = project.candidates.find(
    (item) => item.id === project.selectedCandidateId
  )
  const knownDuration = Math.max(
    HOOK_MIN_DURATION_SECONDS,
    project.source?.durationSeconds ?? 0,
    project.transcript.reduce(
      (maximum, segment) => Math.max(maximum, segment.end),
      0
    ),
    project.candidates.reduce(
      (maximum, item) => Math.max(maximum, item.sourceEnd),
      0
    )
  )
  const suggestedStart =
    savedHook?.sourceStart ??
    angle?.coldOpen?.sourceStart ??
    angle?.sourceStart ??
    candidate?.sourceStart ??
    0
  const suggestedEnd =
    savedHook?.sourceEnd ??
    angle?.coldOpen?.sourceEnd ??
    Math.min(
      angle?.sourceEnd ?? candidate?.sourceEnd ?? knownDuration,
      suggestedStart + 3
    )
  const requestedLength = Math.max(
    HOOK_MIN_DURATION_SECONDS,
    Math.min(HOOK_MAX_DURATION_SECONDS, suggestedEnd - suggestedStart || 3)
  )
  const start = Math.max(
    0,
    Math.min(suggestedStart, knownDuration - requestedLength)
  )
  const end = Math.min(knownDuration, start + requestedLength)
  return {
    start: Math.round(start * 10) / 10,
    end: Math.round(end * 10) / 10,
  }
}

function appendSupportingSource(sources: NewsSource[], source: NewsSource) {
  return sources.some((item) => item.id === source.id)
    ? sources
    : [...sources, source]
}

function uploadedVisualDuration(file: File) {
  if (
    file.type.startsWith("image/") ||
    /\.(?:jpe?g|png|webp|gif)$/i.test(file.name)
  ) {
    return Promise.resolve(12)
  }
  return new Promise<number>((resolve) => {
    const url = URL.createObjectURL(file)
    const video = document.createElement("video")
    let settled = false
    const finish = (duration: number) => {
      if (settled) return
      settled = true
      window.clearTimeout(timeout)
      video.removeAttribute("src")
      video.load()
      URL.revokeObjectURL(url)
      resolve(Number.isFinite(duration) && duration > 0 ? duration : 12)
    }
    const timeout = window.setTimeout(() => finish(12), 8_000)
    video.preload = "metadata"
    video.onloadedmetadata = () => finish(video.duration)
    video.onerror = () => finish(12)
    video.src = url
  })
}

function resizeTextareaToContent(element: HTMLTextAreaElement | null) {
  if (!element) return
  element.style.height = "auto"
  element.style.height = `${element.scrollHeight}px`
}

function sceneSourceDuration(
  project: NewsClipProject,
  scene: NewsReportScene,
  loadedDuration: number
) {
  const sourceId = scene.sourceId || project.source?.id
  const source = [project.source, ...project.supportingSources].find(
    (item) => item?.id === sourceId
  )
  return Math.max(
    0.1,
    loadedDuration,
    source?.durationSeconds ?? 0,
    scene.sourceEnd
  )
}

function reportVisualGroupPlaybackSeconds(
  scenes: NewsReportScene[],
  subtitles: NewsClipProject["subtitles"],
  ratePercent: number
) {
  const sceneIds = new Set(scenes.map((scene) => scene.id))
  const cues = subtitles.filter(
    (cue) => cue.sceneId && sceneIds.has(cue.sceneId)
  )
  const cueDuration = cues.length
    ? Math.max(...cues.map((cue) => cue.end)) -
      Math.min(...cues.map((cue) => cue.start))
    : 0
  return Math.max(
    0.5,
    cueDuration,
    estimateReportScenesDuration(scenes, ratePercent)
  )
}

function triggerBrowserDownload(url: string, fileName: string) {
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = fileName
  anchor.rel = "noreferrer"
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
}

function safeDownloadFileStem(title: string) {
  const normalized = title
    .replace(/\s+/g, " ")
    .replace(/[\\/:*?"<>|]/g, "")
    .trim()
    .slice(0, 60)
  return normalized || "뉴스쇼츠"
}

function composeIntroTitle(firstLine: string, secondLine: string) {
  return [firstLine.trim(), secondLine.trim()].filter(Boolean).join("\n")
}

function previewCancelLabel(percent: number | null) {
  return percent === null ? "취소" : `취소 · ${percent}%`
}

function previewButtonBlockedReason({
  busy,
  titleValid,
  titleComplete,
  titleDirty,
  reportScriptDirty,
}: {
  busy: string
  titleValid: boolean
  titleComplete: boolean
  titleDirty: boolean
  reportScriptDirty: boolean
}) {
  if (busy !== "") return "다른 작업이 끝나길 기다려 주세요."
  if (!titleComplete) return "인트로 제목 1단·2단을 모두 입력해 주세요."
  if (!titleValid) return "인트로 제목 폭이 초과됐습니다. 길이를 줄여 주세요."
  if (titleDirty) return "제목 변경을 먼저 저장해 주세요."
  if (reportScriptDirty) return "대본 변경을 먼저 저장해 주세요."
  return ""
}

function fittedTitleLines(
  title: string,
  firstLayout: NewsClipSettings["titleCardText"],
  secondFontSize: number
) {
  const savedLines = title
    .split(/\r?\n+/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
  if (savedLines.length >= 2) {
    return [savedLines[0], savedLines.slice(1).join(" ")] as [string, string]
  }
  const fitted = fitTitleToLineLayouts(title, firstLayout, {
    ...firstLayout,
    fontSize: secondFontSize,
  })
  return splitIntroTitleLines(fitted, firstLayout)
}

function time(seconds: number) {
  const minute = Math.floor(seconds / 60)
  return `${String(minute).padStart(2, "0")}:${(seconds - minute * 60)
    .toFixed(1)
    .padStart(4, "0")}`
}
