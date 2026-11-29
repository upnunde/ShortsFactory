import type { RecommendedNewsIssue } from "./issues.ts"

export type IssueAngleContext = {
  title: string
  keywords: string[]
  recommendationReason: string
  articleTitles: string[]
}

export function buildIssueAngleContext(
  issue: RecommendedNewsIssue | null
): IssueAngleContext | null {
  if (!issue || issue.directSource === true) return null
  return {
    title: issue.title.trim().slice(0, 120),
    keywords: issue.keywords
      .map((keyword) => keyword.trim())
      .filter(Boolean)
      .slice(0, 8),
    recommendationReason: issue.recommendationReason.trim().slice(0, 300),
    articleTitles: issue.articles
      .map((article) => article.title.trim())
      .filter(Boolean)
      .slice(0, 5),
  }
}
