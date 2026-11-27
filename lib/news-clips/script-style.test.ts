import assert from "node:assert/strict"
import test from "node:test"

import { reportEndingStyleIssues } from "./script-style.ts"

test("했어 계열이 연속되면 종결 반복으로 판단한다", () => {
  const issues = reportEndingStyleIssues(
    "특검은 결과를 조작했다고 주장했어. 법원은 증거가 있다고 판단했어. 다른 직원의 영장은 기각됐어."
  )

  assert.equal(
    issues.some((issue) => issue.code === "adjacent-ending"),
    true
  )
  assert.equal(
    issues.some((issue) => issue.code === "overused-past-ending"),
    true
  )
})

test("자막 호흡 줄바꿈은 별도 문장으로 오인하지 않는다", () => {
  const issues = reportEndingStyleIssues(
    "특검은 개표 상황표가\n실제와 달라졌다고 주장했어.\n그런데 핵심은 따로인 거야."
  )

  assert.deepEqual(issues, [])
})

test("서로 다른 반말 종결과 댓글 유도는 통과한다", () => {
  const issues = reportEndingStyleIssues(
    "한 명만 구속됐어. 나머지 영장은 모두 기각된 상황이야. 이 차이를 그냥 넘길 수 있을까? 너는 어떻게 생각해? 댓글로 남겨줘."
  )

  assert.deepEqual(issues, [])
})

test("비연속 했어 계열도 전체에서 과도하면 감지한다", () => {
  const issues = reportEndingStyleIssues(
    "첫 수치가 공개됐어. 핵심은 따로 있어. 두 번째 자료도 확인됐어. 이건 단순한 실수일까? 마지막 증언까지 나왔어."
  )

  assert.equal(
    issues.some((issue) => issue.code === "overused-past-ending"),
    true
  )
})
