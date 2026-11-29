import assert from "node:assert/strict"
import test from "node:test"

import { factsForSelectedTopic } from "./article-facts.ts"

test("고른 핵심과 겹치는 문장만 대본 근거로 남긴다", () => {
  const facts = factsForSelectedTopic(
    [
      {
        text: "유승민은 주식 믿은 사람은 탕진하고 집 안 산 사람은 월세 거지가 됐다고 말했다. 주식 손실이 사실상 탕진이었다는 설명이 이어졌다. 공천 신청은 하지 않겠다고 했다. 한동훈 체제에 대한 설명도 이어졌다.",
      },
    ],
    {
      title: "주식 믿은 사람은 탕진",
      summary: "주식에 들어간 사람은 손해를 봤다는 지적",
      evidence: "주식 믿은 사람은 탕진하고 집 안 산 사람은 월세 거지가 됐다",
      keywords: ["주식", "탕진", "월세"],
    }
  )

  assert.ok(facts.some((fact) => fact.includes("월세 거지")))
  assert.ok(facts.some((fact) => fact.includes("유승민은 주식")))
  assert.equal(
    facts.some((fact) => fact.includes("공천 신청")),
    false
  )
  assert.equal(
    facts.some((fact) => fact.includes("한동훈")),
    false
  )
})
