export type SelectedTopicFacts = {
  title: string
  summary: string
  keywords: string[]
  evidence: string
}

export type ArticleFactSource = {
  text: string
}

/** 고른 핵심과 직접 닿는 기사 문장만 남긴다. */
export function factsForSelectedTopic(
  articles: ArticleFactSource[],
  angle: SelectedTopicFacts
) {
  const needles = new Set(
    [angle.title, angle.summary, angle.evidence, ...angle.keywords]
      .join(" ")
      .split(/[^\p{L}\p{N}%]+/u)
      .map((token) => token.trim())
      .filter((token) => token.length >= 2)
  )
  const facts: string[] = []
  const seen = new Set<string>()
  const push = (sentence: string) => {
    const text = sentence.replace(/\s+/g, " ").trim()
    if (text.length < 12 || seen.has(text)) return
    seen.add(text)
    facts.push(text)
  }
  if (angle.evidence.trim()) push(angle.evidence)
  for (const article of articles) {
    for (const sentence of article.text.split(
      /(?<=[.!?。]|다\.|요\.|까\?|다\?)\s+/u
    )) {
      const tokens = sentence
        .split(/[^\p{L}\p{N}%]+/u)
        .filter((token) => token.length >= 2)
      const overlap = tokens.filter((token) => needles.has(token)).length
      if (overlap >= 2) push(sentence)
      if (facts.length >= 8) return facts
    }
  }
  return facts.slice(0, 8)
}
