import { resetNewsClipProjectProgress } from "./types.ts"
import type { NewsClipCandidate, NewsClipProject, NewsSource } from "./types.ts"

export const DIRECT_REPORT_CANDIDATE_ID = "direct-report-candidate"

const DIRECT_REPORT_SOURCE_SECONDS = 12

/**
 * 원문 분석 없이 3번 대본 작성으로 시작하는 보도형 프로젝트를 만든다.
 * 실제 영상 대신 서버가 저장한 placeholder source를 기준 소스로 쓴다.
 * 이후 대본을 저장하면 공개 자료 자동 배치나 사용자 첨부로 각 장면을 교체할 수 있다.
 */
export function initializeDirectReportProject(
  project: NewsClipProject,
  source: NewsSource
): NewsClipProject {
  const base = resetNewsClipProjectProgress(
    {
      ...project,
      productionMode: "report",
      sourceSelectionMode: "single-range",
    },
    null
  )
  const sourceEnd = Math.max(
    DIRECT_REPORT_SOURCE_SECONDS,
    Number.isFinite(source.durationSeconds) ? source.durationSeconds : 0
  )
  const candidate: NewsClipCandidate = {
    id: DIRECT_REPORT_CANDIDATE_ID,
    sourceStart: 0,
    sourceEnd,
    estimatedFinalSeconds: sourceEnd,
    reason: "직접 작성한 보도 대본을 영상으로 제작합니다.",
    preview: "직접 작성",
    contextRisk: "low",
    scores: {
      audienceFit: 0,
      timeliness: 0,
      hook: 0,
      specificity: 0,
      standalone: 100,
      contextIntegrity: 100,
      mediaQuality: 100,
      total: 100,
    },
    titleOptions: [],
  }

  return {
    ...base,
    productionMode: "report",
    sourceSelectionMode: "single-range",
    source,
    sourceIssueId: source.id,
    candidates: [candidate],
    selectedCandidateId: candidate.id,
    keepRanges: [
      {
        sourceStart: 0,
        sourceEnd,
        outputStart: 0,
        outputEnd: sourceEnd,
      },
    ],
  }
}
