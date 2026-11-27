export type ReportEndingStyleIssue = {
  code: "adjacent-ending" | "overused-past-ending"
  family: string
  sentenceIndexes: number[]
}

/**
 * 자막 호흡용 줄바꿈은 문장 경계로 보지 않고 실제 문장부호만 기준으로 삼는다.
 * 모델이 `주장했어. 판단했어. 기각됐어.`처럼 같은 cadence를 반복하면
 * 대본 저장 전에 한 번 더 자연스럽게 고쳐 쓸 수 있도록 위반 위치를 돌려준다.
 */
export function reportEndingStyleIssues(script: string) {
  const sentences = reportSentences(script)
  const families = sentences.map(reportEndingFamily)
  const issues: ReportEndingStyleIssue[] = []

  for (let index = 1; index < families.length; index += 1) {
    const family = families[index]
    if (family && family === families[index - 1]) {
      issues.push({
        code: "adjacent-ending",
        family,
        sentenceIndexes: [index - 1, index],
      })
    }
  }

  const pastIndexes = families.flatMap((family, index) =>
    family === "past-eosseo" ? [index] : []
  )
  if (
    pastIndexes.length >= 3 &&
    pastIndexes.length / Math.max(1, sentences.length) >= 1 / 3
  ) {
    issues.push({
      code: "overused-past-ending",
      family: "past-eosseo",
      sentenceIndexes: pastIndexes,
    })
  }

  return issues
}

function reportSentences(script: string) {
  const normalized = script.replace(/\s+/g, " ").trim()
  if (!normalized) return []
  return (normalized.match(/[^.!?。！？]+(?:[.!?。！？]+|$)/gu) ?? [])
    .map((sentence) => sentence.trim())
    .filter(Boolean)
}

function reportEndingFamily(sentence: string) {
  const ending = sentence.replace(/[.!?。！？…]+["'”’)}\]]*$/gu, "").trim()

  if (!ending) return ""
  if (/까$/u.test(ending)) return "question-kka"
  if (/거야$/u.test(ending)) return "geoya"
  if (/(?:이야|셈이야|뿐이야|문제야|결과야|이유야)$/u.test(ending)) {
    return "iya"
  }
  if (/지$/u.test(ending)) return "ji"
  if (hasPastEosseoEnding(ending)) return "past-eosseo"
  return ""
}

function hasPastEosseoEnding(value: string) {
  if (/(?:있어|없어)$/u.test(value)) return true
  if (!value.endsWith("어") || value.length < 2) return false
  const previous = value.codePointAt(value.length - 2)
  if (previous === undefined || previous < 0xac00 || previous > 0xd7a3) {
    return false
  }
  // 현대 한글 음절의 종성 인덱스 20은 ㅆ이다: 했어, 됐어, 밝혔어 등.
  return (previous - 0xac00) % 28 === 20
}
