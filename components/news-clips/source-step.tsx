"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import Link from "next/link"

import { Button, Card, Chip } from "@heroui/react"
import {
  LoadingButtonLabel,
  busyMatches,
  buttonBusyDisabled,
} from "@/components/news-clips/loading-button-label"
import { HistorySaveButton } from "@/components/news-clips/history-save-button"
import { SegmentedTabs } from "@/components/news-clips/segmented-tabs"
import {
  stepBodyClassName,
  stepHeaderActionButtonClassName,
  stepHeaderActionsClassName,
  stepHeaderClassName,
  stepHeaderContentClassName,
  workspacePageContentClassName,
  type WorkspaceHistorySaveProps,
} from "@/components/news-clips/step-action-bar"
import { extractYouTubeUrl } from "@/lib/news-clips/youtube-url"
import type {
  NewsIssueSearchState,
  RecommendedNewsIssue,
} from "@/lib/news-clips/issues"
import type {
  KeepRange,
  NewsClipCandidate,
  NewsReportScene,
  RemovedRange,
  NewsSource,
  NewsSourceSelectionMode,
  NewsSourceSearchState,
  TranscriptSegment,
} from "@/lib/news-clips/types"

const field =
  "w-full rounded-xl border border-separator bg-background px-3 py-2.5 text-sm outline-none focus:border-foreground/40"

export function NewsClipSourceStep({
  mode,
  profileId,
  productionMode = "buildup2",
  sourceSelectionMode = "single-range",
  selectedIssue,
  source,
  transcript,
  issueSearch,
  sourceSearch,
  note,
  busy,
  progress,
  historySave,
  onNewProject,
  onStartReportScript,
  onTranscript,
  onIssueSearch,
  onSourceSearch,
  onSource,
  onIssueSelected,
  onIssueStepRequested,
  onNote,
  onBusy,
  onYoutubeUrl,
  onVideoFile,
  onAnalyzed,
}: {
  mode: "issue" | "source"
  profileId: string
  productionMode?: "report" | "buildup2"
  sourceSelectionMode?: NewsSourceSelectionMode
  selectedIssue: RecommendedNewsIssue | null
  source: NewsSource | null
  transcript: string
  issueSearch: NewsIssueSearchState
  sourceSearch: NewsSourceSearchState
  note: string
  busy: string
  progress: number | null
  historySave: WorkspaceHistorySaveProps
  onNewProject: () => void
  onStartReportScript: () => void
  onTranscript: (value: string) => void
  onIssueSearch: (patch: Partial<NewsIssueSearchState>) => void
  onSourceSearch: (patch: Partial<NewsSourceSearchState>) => void
  onSource: (source: NewsSource) => void
  onIssueSelected: (issue: RecommendedNewsIssue) => void
  onIssueStepRequested: () => void
  onNote: (value: string) => void
  onBusy: (value: string) => void
  onYoutubeUrl: (url: string, focus?: string) => void
  onVideoFile: (file: File, focus?: string) => void
  onAnalyzed: (
    source: NewsSource,
    transcript: TranscriptSegment[],
    candidates: NewsClipCandidate[],
    selectedCandidate: NewsClipCandidate,
    mode: "claude" | "local",
    detectedSilences: RemovedRange[],
    reportScript: string,
    reportScenes: NewsReportScene[],
    removedRanges?: RemovedRange[],
    keepRanges?: KeepRange[],
    sourceMeta?: { channel?: string; title?: string },
    fresh?: boolean
  ) => void | Promise<void>
}) {
  const { query } = issueSearch
  const [issueMessage, setIssueMessage] = useState("")
  const [url, setUrl] = useState("")
  const [title, setTitle] = useState("")
  const [channel, setChannel] = useState("")
  const [manualMode, setManualMode] = useState<"none" | "url" | "file">("none")
  const [pendingSourceId, setPendingSourceId] = useState("")
  const [video, setVideo] = useState<File | null>(null)
  const [subtitle, setSubtitle] = useState<File | null>(null)
  const [directVideoFile, setDirectVideoFile] = useState<File | null>(null)
  const [sourceFocus, setSourceFocus] = useState("")
  const freshSourceIdRef = useRef("")
  const directVideoInputRef = useRef<HTMLInputElement>(null)
  const directYoutubeUrl = extractYouTubeUrl(query)
  const isBuildup2 = productionMode === "buildup2"
  const isVideoSummary = isBuildup2 && sourceSelectionMode === "video-summary"
  const canAnalyze =
    Boolean(directYoutubeUrl) ||
    Boolean(directVideoFile) ||
    (isBuildup2 && Boolean(query.trim()))
  const analyzeBusyKeys = ["url-source", "file-source"] as const

  function runIssueAction() {
    if (busy) return
    const focus = sourceFocus.trim().slice(0, 300)
    // 파일을 직접 붙였으면 URL보다 첨부를 우선한다. 입력란·키워드는 유지한다.
    if (directVideoFile) {
      const file = directVideoFile
      onVideoFile(file, focus)
      return
    }
    if (directYoutubeUrl) {
      onYoutubeUrl(directYoutubeUrl, focus)
      return
    }
    setIssueMessage("YouTube URL을 입력하거나 영상 파일을 추가해 주세요.")
  }

  const searchSources = useCallback(
    async (issue: RecommendedNewsIssue) => {
      onSourceSearch({
        issueId: issue.id,
        results: [],
        message:
          "선택한 이슈와 가장 관련성이 높은 원본 자료를 자동으로 찾고 있습니다.",
        youtubeDataMissing: false,
        status: "searching",
      })
      onBusy("search")
      onNote("")
      try {
        const response = await fetch(
          `/api/news-clips/source?profileId=${encodeURIComponent(profileId)}&query=${encodeURIComponent(issue.searchQuery)}&topic=${encodeURIComponent(issue.title)}&keywords=${encodeURIComponent(issue.keywords.join(","))}`
        )
        const body = (await response.json()) as {
          results?: NewsSource[]
          configured?: boolean
          preferredChannelCount?: number
          message?: string
        }
        if (!response.ok) {
          onSourceSearch({
            message: body.message || "관련 원본을 찾지 못했습니다.",
            status: "error",
          })
          return
        }
        const results = body.results ?? []
        const youtubeDataMissing =
          body.configured === false && results.length === 0
        onSourceSearch({
          results,
          youtubeDataMissing,
          status: "complete",
          message: youtubeDataMissing
            ? "관련 원본 영상을 자동으로 찾으려면 YouTube API 연결이 필요합니다."
            : body.configured === false
              ? "YouTube API 없이 공개 검색으로 후보를 찾았습니다. 게시일·댓글 지표는 제한될 수 있습니다."
              : results.length === 0
                ? "이 이슈와 관련된 원본 영상 후보가 없습니다."
                : `‘${issue.title}’에 가장 적합한 원본 후보를 추천순으로 정리했습니다.`,
        })
      } catch {
        onSourceSearch({
          message: "관련 원본을 찾지 못했습니다.",
          status: "error",
        })
      } finally {
        onBusy("")
      }
    },
    [onBusy, onNote, onSourceSearch, profileId]
  )

  useEffect(() => {
    const hasLegacyResults = sourceSearch.results.some(
      (result) =>
        typeof result.searchMetrics?.relevanceScore !== "number" ||
        !result.searchMetrics.recommendationReason.includes("선택 논점 기준 v2")
    )
    if (
      mode !== "source" ||
      !selectedIssue ||
      selectedIssue.directSource === true ||
      busy !== "" ||
      (sourceSearch.issueId === selectedIssue.id &&
        sourceSearch.status !== "idle" &&
        !hasLegacyResults)
    )
      return
    void searchSources(selectedIssue)
  }, [
    busy,
    mode,
    searchSources,
    selectedIssue,
    sourceSearch.issueId,
    sourceSearch.results,
    sourceSearch.status,
  ])

  async function approveRemote(item?: NewsSource) {
    const selectedUrl = item?.originalUrl || url
    if (!selectedUrl.trim()) return
    onBusy("source")
    setPendingSourceId(`primary:${item?.id ?? "manual"}`)
    onNote("")
    try {
      const response = await fetch("/api/news-clips/source", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: selectedUrl,
          title: item?.title || title,
          channel: item?.channel || channel,
          summary: item?.summary || "",
          kind: item ? "search" : "youtube",
          publishedAt: item?.publishedAt || "",
          durationSeconds: item?.durationSeconds || 0,
          viewCount: item?.viewCount || 0,
          commentCount: item?.commentCount || 0,
          searchMetrics: item?.searchMetrics || null,
          ...(!item ? { fresh: true } : {}),
        }),
      })
      const body = (await response.json()) as NewsSource & { message?: string }
      if (!response.ok) {
        onNote(body.message || "원본을 승인하지 못했습니다.")
        return
      }
      freshSourceIdRef.current = item ? "" : body.id
      onSource(body)
      onNote("원본을 선택했습니다. 대본을 만들 수 있습니다.")
    } catch {
      onNote("원본을 승인하지 못했습니다.")
    } finally {
      setPendingSourceId("")
      onBusy("")
    }
  }

  async function upload() {
    if (!video) return
    onBusy("upload")
    onNote("")
    const form = new FormData()
    form.set("file", video)
    if (subtitle) form.set("subtitle", subtitle)
    form.set("title", title)
    form.set("channel", channel)
    form.set("originalUrl", url)
    try {
      const response = await fetch("/api/news-clips/source", {
        method: "POST",
        body: form,
      })
      const body = (await response.json()) as NewsSource & { message?: string }
      if (!response.ok) {
        onNote(body.message || "업로드하지 못했습니다.")
        return
      }
      onSource(body)
      onNote("원본을 추가했습니다. 대본을 만들 수 있습니다.")
    } catch {
      onNote("업로드하지 못했습니다.")
    } finally {
      onBusy("")
    }
  }

  async function analyze(approvedSource = source) {
    if (!approvedSource) return
    const fresh = freshSourceIdRef.current === approvedSource.id
    onBusy("analyze")
    onNote("")
    try {
      const response = await fetch("/api/news-clips/analyze", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sourceId: approvedSource.id,
          profileId,
          transcript,
          issueTitle: selectedIssue?.title ?? "",
          issueKeywords: selectedIssue?.keywords ?? [],
          issueReason: selectedIssue?.recommendationReason ?? "",
          issueArticleTitles:
            selectedIssue?.articles.map((article) => article.title) ?? [],
          supportingSourceIds: [],
          productionMode,
          ...(fresh ? { fresh: true, reselect: true } : {}),
        }),
      })
      const body = (await response.json()) as {
        transcript?: TranscriptSegment[]
        candidates?: NewsClipCandidate[]
        selectedCandidate?: NewsClipCandidate
        analysisMode?: "claude" | "local"
        detectedSilences?: RemovedRange[]
        removedRanges?: RemovedRange[]
        keepRanges?: KeepRange[]
        reportScript?: string
        reportScenes?: NewsReportScene[]
        sourceChannel?: string
        sourceTitle?: string
        message?: string
      }
      if (
        !response.ok ||
        !body.transcript ||
        !body.candidates ||
        !body.selectedCandidate
      ) {
        onNote(body.message || "전체 발언을 분석하지 못했습니다.")
        return
      }
      await onAnalyzed(
        approvedSource,
        body.transcript,
        body.candidates,
        body.selectedCandidate,
        body.analysisMode ?? "local",
        body.detectedSilences ?? [],
        body.reportScript ?? "",
        body.reportScenes ?? [],
        body.removedRanges ?? [],
        body.keepRanges ?? [],
        {
          channel: body.sourceChannel,
          title: body.sourceTitle,
        },
        fresh
      )
    } catch {
      onNote("전체 발언을 분석하지 못했습니다.")
    } finally {
      onBusy("")
    }
  }

  const headerTitle = mode === "issue" ? "원본 추가" : "원본 고르기"

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col overflow-hidden">
      <header className={stepHeaderClassName}>
        <div className={stepHeaderContentClassName}>
        <h2 className="truncate text-xl leading-7 font-semibold">
          {headerTitle}
        </h2>
        <div className={stepHeaderActionsClassName}>
          {note ? (
            <p className="max-w-3xl text-sm text-muted">{note}</p>
          ) : null}
          <HistorySaveButton
            {...historySave}
            className={stepHeaderActionButtonClassName}
          />
          {mode === "source" ? (
            <>
              <Button
                className={stepHeaderActionButtonClassName}
                variant="outline"
                onPress={onIssueStepRequested}
              >
                이전
              </Button>
              <Button
                className={stepHeaderActionButtonClassName}
                isDisabled={
                  !source?.approved || buttonBusyDisabled(busy, "analyze")
                }
                onPress={() => void analyze(source)}
              >
                <LoadingButtonLabel
                  loading={busyMatches(busy, "analyze")}
                  label="대본 만들기"
                  loadingLabel="만드는 중"
                />
              </Button>
            </>
          ) : null}
        </div>
        </div>
      </header>
      <div className={stepBodyClassName}>
        <div className={`${workspacePageContentClassName} flex flex-col gap-5`}>
        {mode === "issue" ? (
          <>
            <Card>
              <Card.Content className="flex flex-col gap-4 border-b border-separator pb-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Card.Title>
                      {isBuildup2 ? "분석할 원본" : "원본 추가"}
                    </Card.Title>
                    <p className="mt-1 text-sm text-muted">
                      {isVideoSummary
                        ? "원본 전체 분석 · 핵심 구간 요약"
                        : isBuildup2
                          ? "서두 TTS · 원본 핵심 발언"
                          : "넣은 영상과 채널 가이드로 대본 작성"}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {!isBuildup2 ? (
                      <Button
                        size="sm"
                        variant="outline"
                        isDisabled={busy !== ""}
                        onPress={onStartReportScript}
                      >
                        <LoadingButtonLabel
                          loading={busyMatches(busy, "direct-report")}
                          label="대본부터 시작"
                          loadingLabel="준비 중"
                        />
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="outline"
                      isDisabled={busy.startsWith("auto:")}
                      onPress={onNewProject}
                    >
                      새로 만들기
                    </Button>
                  </div>
                </div>
              </Card.Content>
              <Card.Content className="flex flex-col gap-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <input
                    value={query}
                    onChange={(event) =>
                      onIssueSearch({ query: event.currentTarget.value })
                    }
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" || busy !== "") return
                      runIssueAction()
                    }}
                    className={`${field} min-w-0 flex-1`}
                    placeholder="YouTube URL 입력"
                  />
                  <input
                    id="news-clip-direct-video-file"
                    ref={directVideoInputRef}
                    type="file"
                    accept="video/*,.mkv,.m4v,.mov,.mp4,.webm"
                    className="sr-only"
                    tabIndex={-1}
                    aria-label="영상 파일 첨부"
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0] ?? null
                      if (file) setDirectVideoFile(file)
                      // 같은 파일을 다시 고를 수 있게 값만 비운다. 키워드·URL은 유지.
                      event.currentTarget.value = ""
                    }}
                  />
                  <Button
                    className="shrink-0"
                    variant={directVideoFile ? "secondary" : "outline"}
                    isDisabled={buttonBusyDisabled(busy, "file-source")}
                    onPress={() => {
                      const input = directVideoInputRef.current
                      if (!input || busyMatches(busy, "file-source")) return
                      input.value = ""
                      input.click()
                    }}
                  >
                    <LoadingButtonLabel
                      loading={busyMatches(busy, "file-source")}
                      label={
                        directVideoFile ? directVideoFile.name : "영상첨부"
                      }
                      loadingLabel={
                        busy === "file-source:script"
                          ? isBuildup2
                            ? "핵심 정리 중"
                            : "대본 작성 중"
                          : "영상 확인 중"
                      }
                    />
                  </Button>
                </div>
                <label className="flex flex-col gap-2">
                  <span className="text-sm font-medium">
                    {isVideoSummary
                      ? "분석 기준 키워드 · 문장 (선택)"
                      : isBuildup2
                        ? "주요 키워드 · 문장"
                        : "추가로 강조할 내용 (선택)"}
                  </span>
                  <textarea
                    rows={2}
                    maxLength={300}
                    value={sourceFocus}
                    aria-label="주요 키워드 또는 문장"
                    placeholder={
                      isVideoSummary
                        ? "비워두면 영상 제목 기준 · 예: 예산 모순, 현장 피해"
                        : isBuildup2
                          ? "예: 이 발언의 핵심 주장, 예산 낭비 근거"
                          : "비워두면 설정에 저장한 가이드만 적용"
                    }
                    onChange={(event) =>
                      setSourceFocus(event.currentTarget.value)
                    }
                    className={`${field} min-h-16 resize-none`}
                  />
                </label>
                <div className="flex flex-wrap items-center justify-end gap-3">
                  <Button
                    isDisabled={
                      (busy === "" && !canAnalyze) ||
                      buttonBusyDisabled(busy, [...analyzeBusyKeys])
                    }
                    onPress={runIssueAction}
                  >
                    <LoadingButtonLabel
                      loading={busyMatches(busy, [...analyzeBusyKeys])}
                      label={
                        !isBuildup2
                          ? "대본 작성"
                          : "원본 분석"
                      }
                      loadingLabel={
                        busy === "url-source:script" ||
                        busy === "file-source:script"
                          ? isBuildup2
                            ? "핵심 정리 중"
                            : "대본 작성 중"
                          : "영상 확인 중"
                      }
                      progress={
                        busy.startsWith("url-source") ||
                        busy.startsWith("file-source")
                          ? progress
                          : null
                      }
                    />
                  </Button>
                </div>
                {issueMessage ? (
                  <div className="rounded-xl border border-separator bg-default p-3 text-sm">
                    <p>{issueMessage}</p>
                  </div>
                ) : null}
                {note && busy === "" ? (
                  <div className="rounded-xl border border-warning/30 bg-warning/10 p-3 text-sm">
                    {note}
                  </div>
                ) : null}
              </Card.Content>
            </Card>
          </>
        ) : null}

        {mode === "source" && selectedIssue ? (
          <Card>
            <Card.Header className="border-b border-separator pb-4">
              <Card.Title>원본 찾기</Card.Title>
            </Card.Header>
            {selectedIssue ? (
              <Card.Content>
                <div className="flex flex-col gap-3 rounded-xl border border-separator bg-default p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="text-xs text-muted">승인한 이슈</p>
                    <p className="mt-1 font-medium">{selectedIssue.title}</p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    isDisabled={buttonBusyDisabled(busy, "search")}
                    onPress={() => void searchSources(selectedIssue)}
                  >
                    <LoadingButtonLabel
                      loading={busyMatches(busy, "search")}
                      label="자료 다시 찾기"
                      loadingLabel="자료 찾는 중"
                    />
                  </Button>
                </div>
              </Card.Content>
            ) : null}
            {sourceSearch.message ? (
              <Card.Content>
                <div
                  className={`rounded-xl border p-3 text-sm ${
                    sourceSearch.youtubeDataMissing
                      ? "border-warning/30 bg-warning/10"
                      : "border-separator bg-default"
                  }`}
                >
                  <p>{sourceSearch.message}</p>
                  {sourceSearch.youtubeDataMissing ? (
                    <div className="mt-3 flex flex-wrap justify-end gap-2">
                      <Link
                        href="/settings"
                        className="rounded-lg border border-separator bg-background px-3 py-2 text-xs font-medium hover:bg-default"
                      >
                        YouTube API 연결
                      </Link>
                    </div>
                  ) : null}
                </div>
              </Card.Content>
            ) : null}
            {note ? (
              <Card.Content>
                <div className="rounded-xl border border-warning/30 bg-warning/10 p-3 text-sm">
                  {note}
                </div>
              </Card.Content>
            ) : null}
            {sourceSearch.results.length ? (
              <Card.Content className="grid gap-3 border-t border-separator pt-4 md:grid-cols-2">
                {sourceSearch.results.map((item, index) => {
                  const isPrimary = source?.originalUrl === item.originalUrl
                  return (
                    <div
                      key={item.id}
                      className="rounded-xl border border-separator p-4"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <p className="font-medium">{item.title}</p>
                        {index === 0 ? (
                          <Chip
                            size="sm"
                            variant="soft"
                            color="success"
                            className="shrink-0"
                          >
                            AI 1순위
                          </Chip>
                        ) : null}
                      </div>
                      <p className="mt-1 text-xs text-muted">
                        {item.channel} · {dateLabel(item.publishedAt)} ·{" "}
                        {secondsLabel(item.durationSeconds)} ·{" "}
                        {item.viewCount.toLocaleString("ko-KR")}회
                      </p>
                      <p className="mt-3 line-clamp-3 text-sm text-muted">
                        {item.summary || "요약 없음"}
                      </p>
                      {item.searchMetrics ? (
                        <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                          <Metric
                            label="주제 연관도"
                            value={`${item.searchMetrics.relevanceScore ?? 0}점`}
                          />
                          <Metric
                            label="화제성 점수"
                            value={`${item.searchMetrics.recommendationScore}점`}
                          />
                          <Metric
                            label="시간당 조회수"
                            value={`${Math.round(item.searchMetrics.viewsPerHour).toLocaleString("ko-KR")}회`}
                          />
                          <Metric
                            label="댓글 반응률"
                            value={`${item.searchMetrics.commentRate.toFixed(2)}%`}
                          />
                          <Metric
                            label="평소 대비"
                            value={`${item.searchMetrics.responseMultiple.toFixed(2)}배`}
                          />
                          <Metric
                            label="동일 이슈 채널"
                            value={`${item.searchMetrics.sameIssueChannelCount}개`}
                          />
                          <Metric
                            label="예상 제목"
                            value={item.searchMetrics.expectedShortTitle}
                          />
                        </div>
                      ) : null}
                      {item.searchMetrics ? (
                        <div className="mt-3 text-xs leading-5 text-muted">
                          <p>
                            추천 이유: {item.searchMetrics.recommendationReason}
                          </p>
                          <p>
                            위험·감점:{" "}
                            {item.searchMetrics.riskFactors.join(" · ") ||
                              "없음"}
                          </p>
                          <a
                            href={item.originalUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="break-all underline"
                          >
                            {item.originalUrl}
                          </a>
                        </div>
                      ) : null}
                      <div className="mt-4 flex justify-end">
                        <Button
                          size="sm"
                          isDisabled={
                            isPrimary &&
                            pendingSourceId === `primary:${item.id}` &&
                            busyMatches(busy, ["source", "analyze"])
                              ? false
                              : busy !== "" || isPrimary
                          }
                          onPress={() => void approveRemote(item)}
                        >
                          <LoadingButtonLabel
                            loading={
                              pendingSourceId === `primary:${item.id}` &&
                              busyMatches(busy, ["source", "analyze"])
                            }
                            label={isPrimary ? "원본 선택됨" : "원본 선택"}
                            loadingLabel="저장 중"
                          />
                        </Button>
                      </div>
                    </div>
                  )
                })}
              </Card.Content>
            ) : null}
          </Card>
        ) : mode === "source" ? (
          <Card>
            <Card.Header className="border-b border-separator pb-4">
              <Card.Title>원본 찾기</Card.Title>
            </Card.Header>
            <Card.Footer className="justify-end">
              <Button onPress={onIssueStepRequested}>이슈 선택</Button>
            </Card.Footer>
          </Card>
        ) : null}

        {mode === "source" ? (
          <>
            {source && selectedIssue ? <SourceSummary source={source} /> : null}

            <Card>
              <Card.Header className="border-b border-separator pb-4">
                <Card.Title>직접 추가</Card.Title>
              </Card.Header>
              <Card.Content className="flex flex-col gap-4">
                <SegmentedTabs
                  ariaLabel="직접 추가 방식"
                  equalWidth={false}
                  className="w-fit"
                  value={manualMode === "none" ? null : manualMode}
                  onChange={(modeId) =>
                    setManualMode((current) =>
                      current === modeId ? "none" : modeId
                    )
                  }
                  items={[
                    { id: "url", label: "URL 추가" },
                    { id: "file", label: "파일 추가" },
                  ]}
                />

                {manualMode === "url" ? (
                  <div className="flex flex-col gap-3 rounded-xl border border-separator bg-default p-4">
                    <input
                      value={url}
                      onChange={(event) => setUrl(event.currentTarget.value)}
                      className={field}
                      placeholder="https://www.youtube.com/watch?v=..."
                    />
                    <div className="grid gap-3 md:grid-cols-2">
                      <input
                        value={title}
                        onChange={(event) =>
                          setTitle(event.currentTarget.value)
                        }
                        className={field}
                        placeholder="영상 제목 · 선택"
                      />
                      <input
                        value={channel}
                        onChange={(event) =>
                          setChannel(event.currentTarget.value)
                        }
                        className={field}
                        placeholder="원본 채널 · 선택"
                      />
                    </div>
                    <div className="flex flex-wrap justify-end gap-2">
                      <Button
                        isDisabled={
                          !url.trim() ||
                          (pendingSourceId === "primary:manual" &&
                          busyMatches(busy, ["source", "analyze"])
                            ? false
                            : busy !== "")
                        }
                        onPress={() => void approveRemote()}
                      >
                        <LoadingButtonLabel
                          loading={
                            pendingSourceId === "primary:manual" &&
                            busyMatches(busy, ["source", "analyze"])
                          }
                          label="원본 선택"
                          loadingLabel="원본 저장 중"
                        />
                      </Button>
                    </div>
                  </div>
                ) : null}

                {manualMode === "file" ? (
                  <div className="flex flex-col gap-4 rounded-xl border border-separator bg-default p-4 text-sm">
                    <label className="flex flex-col gap-2">
                      <span>영상 파일</span>
                      <input
                        type="file"
                        accept="video/*,.mkv"
                        onChange={(event) =>
                          setVideo(event.currentTarget.files?.[0] ?? null)
                        }
                      />
                    </label>
                    <label className="flex flex-col gap-2">
                      <span>자막 파일 · 선택</span>
                      <input
                        type="file"
                        accept=".srt,.vtt,.txt"
                        onChange={(event) =>
                          setSubtitle(event.currentTarget.files?.[0] ?? null)
                        }
                      />
                    </label>
                    <div className="flex flex-wrap justify-end gap-2">
                      <Button
                        isDisabled={
                          !video || buttonBusyDisabled(busy, "upload")
                        }
                        onPress={() => void upload()}
                      >
                        <LoadingButtonLabel
                          loading={busyMatches(busy, "upload")}
                          label="파일 추가"
                          loadingLabel="업로드 중"
                        />
                      </Button>
                    </div>
                  </div>
                ) : null}
              </Card.Content>
            </Card>

            <Card>
              <Card.Header className="border-b border-separator pb-4">
                <Card.Title>자막</Card.Title>
              </Card.Header>
              <Card.Content>
                <textarea
                  value={transcript}
                  onChange={(event) => onTranscript(event.currentTarget.value)}
                  rows={9}
                  className={field}
                  placeholder="SRT / VTT / 녹취"
                />
              </Card.Content>
            </Card>
          </>
        ) : null}
        </div>
      </div>
    </div>
  )
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-default p-2">
      <p className="text-muted">{label}</p>
      <p className="mt-0.5 font-medium text-foreground">{value}</p>
    </div>
  )
}

function SourceSummary({ source }: { source: NewsSource }) {
  return (
    <Card>
      <Card.Header className="flex-row items-center justify-between gap-3 border-b border-separator pb-4">
        <div>
          <p className="mb-1 text-xs text-muted">현재 선택된 원본</p>
          <Card.Title>{source.title}</Card.Title>
          <Card.Description>
            {source.channel || "채널 정보 없음"}
          </Card.Description>
        </div>
        <Chip color="success" variant="soft">
          원본 승인됨
        </Chip>
      </Card.Header>
      <Card.Content>
        <p className="text-sm break-all text-muted">
          {source.originalUrl || source.localFile}
        </p>
        {source.requiresUpload ? (
          <p className="mt-3 text-sm text-warning">원본 파일을 올려 주세요.</p>
        ) : null}
      </Card.Content>
    </Card>
  )
}

function dateLabel(value: string) {
  return value
    ? new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium" }).format(
        new Date(value)
      )
    : "게시일 없음"
}

function secondsLabel(value: number) {
  return `${Math.floor(value / 60)}:${String(Math.round(value % 60)).padStart(2, "0")}`
}
