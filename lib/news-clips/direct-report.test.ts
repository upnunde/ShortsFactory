import assert from "node:assert/strict"
import test from "node:test"

import {
  DIRECT_REPORT_CANDIDATE_ID,
  initializeDirectReportProject,
} from "./direct-report.ts"
import { prepareRenderProject } from "./prepare-render-project.ts"
import { buildReportScenes } from "./report.ts"
import { defaultNewsClipSettings, freshNewsClipProject } from "./types.ts"
import type { NewsSource } from "./types.ts"

const placeholderSource: NewsSource = {
  id: "11111111-1111-4111-8111-111111111111",
  kind: "web",
  mediaType: "image",
  provider: "generated_placeholder",
  title: "보도형 기본 화면",
  channel: "사용자 원본",
  publishedAt: "",
  durationSeconds: 12,
  viewCount: 0,
  commentCount: 0,
  originalUrl: "",
  summary: "대본으로 시작하는 보도형 기본 화면",
  localFile: "/tmp/report-placeholder.mp4",
  approved: true,
  requiresUpload: false,
  searchMetrics: null,
}

test("1·2번 없이 3번으로 진입할 보도형 초기 프로젝트를 만든다", () => {
  const current = {
    ...freshNewsClipProject("news-channel-test"),
    productionMode: "report" as const,
    title: "이전 제목",
    reportScript: "이전 대본",
    outputUrl: "/old.mp4",
  }

  const direct = initializeDirectReportProject(current, placeholderSource)

  assert.equal(direct.id, current.id)
  assert.equal(direct.productionMode, "report")
  assert.equal(direct.source, placeholderSource)
  assert.equal(direct.selectedIssue, null)
  assert.equal(direct.angleOptions.length, 0)
  assert.equal(direct.selectedAngleId, "")
  assert.equal(direct.transcript.length, 0)
  assert.equal(direct.title, "")
  assert.equal(direct.reportScript, "")
  assert.equal(direct.reportScenes.length, 0)
  assert.equal(direct.outputUrl, "")
  assert.equal(direct.selectedCandidateId, DIRECT_REPORT_CANDIDATE_ID)
  assert.equal(direct.candidates.length, 1)
  assert.equal(direct.candidates[0]?.sourceStart, 0)
  assert.equal(direct.candidates[0]?.sourceEnd, 12)
  assert.deepEqual(direct.keepRanges, [
    { sourceStart: 0, sourceEnd: 12, outputStart: 0, outputEnd: 12 },
  ])
})

test("placeholder가 길면 직접 보도형의 기본 후보 구간도 같이 늘린다", () => {
  const direct = initializeDirectReportProject(
    {
      ...freshNewsClipProject("news-channel-test"),
      productionMode: "report",
    },
    { ...placeholderSource, durationSeconds: 20 }
  )

  assert.equal(direct.candidates[0]?.sourceEnd, 20)
  assert.equal(direct.keepRanges[0]?.sourceEnd, 20)
})

test("직접 입력한 제목과 대본만으로 렌더 준비 계약을 통과한다", () => {
  const direct = initializeDirectReportProject(
    {
      ...freshNewsClipProject("news-channel-test"),
      productionMode: "report",
    },
    placeholderSource
  )
  const reportScript =
    "먼저 이 사안의 핵심부터 짚어볼게. 공개된 내용을 보면 앞뒤가 맞지 않는 지점이 있어."
  const reportScenes = buildReportScenes(
    reportScript,
    [],
    0,
    12,
    undefined,
    placeholderSource.id
  )
  const prepared = prepareRenderProject(
    {
      ...direct,
      title: "엇갈린 해명\n무엇이 문제인가",
      reportScript,
      reportScenes,
    },
    {
      titleVoiceRate: defaultNewsClipSettings.titleVoiceRate,
      bodySubtitleText: defaultNewsClipSettings.bodySubtitleText,
      titleCardSeconds: defaultNewsClipSettings.titleCardSeconds,
    },
    { rebuildSubtitles: true }
  )

  assert.equal(prepared.reason, "")
  assert.ok(prepared.project.reportScenes.length >= 2)
  assert.ok(
    prepared.project.reportScenes.every(
      (scene) => scene.sourceId === placeholderSource.id
    )
  )
  assert.ok(prepared.project.subtitles.length > 0)
})
