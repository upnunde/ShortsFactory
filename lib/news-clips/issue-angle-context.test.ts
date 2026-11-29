import assert from "node:assert/strict"
import test from "node:test"

import { buildIssueAngleContext } from "./issue-angle-context.ts"

test("자동검색 기사 묶음의 주제 정보를 2번 분석 문맥으로 보존한다", () => {
  const context = buildIssueAngleContext({
    id: "recommended-issue-1",
    title: "유승민, 부동산 정책 비판",
    searchQuery: "유승민 부동산 월세거지",
    keywords: ["유승민", "부동산", "월세거지"],
    score: 92,
    trendScore: 72,
    articleCount: 3,
    sourceCount: 3,
    communityMentionCount: 0,
    recommendationReason: "복수 매체가 같은 정책 비판을 보도",
    articles: [
      {
        title: "유승민, 이재명 믿고 주식 샀으면 재산 탕진",
        url: "https://example.com/1",
        source: "사이렌스",
        publishedAt: "2026-11-28T01:00:00.000Z",
      },
      {
        title: "유승민, 집 안 샀더니 월세거지 됐을 것",
        url: "https://example.com/2",
        source: "중앙일보",
        publishedAt: "2026-11-28T02:00:00.000Z",
      },
    ],
  })

  assert.deepEqual(context, {
    title: "유승민, 부동산 정책 비판",
    keywords: ["유승민", "부동산", "월세거지"],
    recommendationReason: "복수 매체가 같은 정책 비판을 보도",
    articleTitles: [
      "유승민, 이재명 믿고 주식 샀으면 재산 탕진",
      "유승민, 집 안 샀더니 월세거지 됐을 것",
    ],
  })
})

test("직접 URL·파일 시작에는 자동검색 기사 문맥을 만들지 않는다", () => {
  assert.equal(buildIssueAngleContext(null), null)
  assert.equal(
    buildIssueAngleContext({
      id: "direct",
      title: "직접 입력 영상",
      searchQuery: "직접 입력 영상",
      keywords: ["직접"],
      score: 0,
      trendScore: 0,
      articleCount: 1,
      sourceCount: 1,
      communityMentionCount: 0,
      recommendationReason: "",
      articles: [],
      directSource: true,
    }),
    null
  )
})
