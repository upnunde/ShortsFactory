import type { NewsSource } from "@/lib/news-clips/types"

export const REPORT_PLACEHOLDER_SOURCE_ID =
  "00000000-0000-4000-8000-000000000001"

/** 원본 없이 대본부터 시작하는 보도형의 기본 화면 source 메타데이터. */
export function reportPlaceholderSourceRecord(localFile: string): NewsSource {
  return {
    id: REPORT_PLACEHOLDER_SOURCE_ID,
    kind: "web",
    mediaType: "image",
    provider: "generated_placeholder",
    title: "보도형 기본 화면",
    channel: "ShortsFactory",
    publishedAt: "",
    durationSeconds: 12,
    viewCount: 0,
    commentCount: 0,
    originalUrl: "",
    thumbnailUrl: "/news-clips/news-preview-placeholder.png",
    summary: "직접 입력 대본용 기본 화면",
    localFile,
    approved: true,
    requiresUpload: false,
    searchMetrics: null,
  }
}
