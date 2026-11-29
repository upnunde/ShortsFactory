import assert from "node:assert/strict"
import test from "node:test"

import {
  decodeGoogleNewsBatchResponse,
  extractArticleText,
  googleNewsArticleId,
} from "./article-text.ts"

test("기사 HTML에서 관련 기사 제목 목록은 빼고 본문 문장만 남긴다", () => {
  const html = `
    <html><head>
      <meta property="og:description" content="코스피 1만 목표·연금 동원 비판">
      <script>var ad = "광고 스크립트 문장이 아주 길게 들어가 있습니다.";</script>
    </head><body>
      <ul><li><a>“1억1000만원 넣으면 평생 월 296만원” … 국민연금으로 ‘금퇴족’ 되는 법</a></li></ul>
      <p>유승민 전 국민의힘 의원은 “대통령만 믿고 집을 안 사고 기다렸던 사람들은 월세거지로 전락했다”며 이재명 정부의 경제정책을 비판했다.</p>
      <p>그는 코스피가 지난 1월 초 4309에서 6월 9114까지 올랐다가 전날 4697로 내려앉은 사이 서울 아파트값은 93주 연속 올랐다고 짚었다.</p>
      <p>무단전재 및 재배포 금지</p>
    </body></html>`

  const text = extractArticleText(html)

  assert.match(text, /월세거지로 전락했다/)
  assert.match(text, /93주 연속 올랐다/)
  assert.doesNotMatch(text, /금퇴족/)
  assert.doesNotMatch(text, /광고 스크립트/)
  assert.doesNotMatch(text, /무단전재/)
})

test("본문 문장을 찾지 못하면 og:description을 사용한다", () => {
  const html = `<meta content="유승민, 李 주식·부동산 정책 비판" property="og:description">`

  assert.equal(extractArticleText(html), "유승민, 李 주식·부동산 정책 비판")
})

test("Google 뉴스 RSS 링크에서 기사 ID를 꺼낸다", () => {
  assert.equal(
    googleNewsArticleId(
      "https://news.google.com/rss/articles/CBMiRkFVX3lxTE53?oc=5"
    ),
    "CBMiRkFVX3lxTE53"
  )
  assert.equal(googleNewsArticleId("https://www.mk.co.kr/news/1"), "")
})

test("Google 뉴스 디코딩 응답에서 실제 기사 주소를 꺼낸다", () => {
  const response = `)]}'\n\n[["wrb.fr","Fbv4je","[\\"garturlres\\",\\"https://m.mk.co.kr/amp/12220189\\",1]",null,null,null,"generic"]]`

  assert.equal(
    decodeGoogleNewsBatchResponse(response),
    "https://m.mk.co.kr/amp/12220189"
  )
})
