import path from "node:path"

export const YOUTUBE_EXTRACTOR_ARGS =
  "youtube:player_client=visionos,android,web_safari"

export const YOUTUBE_VIDEO_FORMAT =
  "bv*[height<=720][vcodec^=avc1]+ba[ext=m4a]/bv*[height<=720]+ba/b[height<=720]"

/** YouTube 추출은 JS 런타임이 필요하다. Next 서버에는 node가 있으므로 켠다. */
export const YOUTUBE_JS_RUNTIME_ARGS = ["--js-runtimes", "node"] as const

export function youtubeVideoDownloadArgs(input: {
  folder: string
  url: string
  ffmpegPath: string
}) {
  return [
    "--no-playlist",
    "--no-warnings",
    "--socket-timeout",
    "30",
    "--retries",
    "3",
    "--fragment-retries",
    "3",
    ...YOUTUBE_JS_RUNTIME_ARGS,
    "--extractor-args",
    YOUTUBE_EXTRACTOR_ARGS,
    "--ffmpeg-location",
    input.ffmpegPath,
    "--merge-output-format",
    "mp4",
    "--write-info-json",
    // 자막은 별도 호출로 받는다. 같은 요청에서 자막 429가 나면
    // 영상까지 받지 못하고 전체가 실패한다.
    "-f",
    YOUTUBE_VIDEO_FORMAT,
    "-o",
    path.join(input.folder, "source.%(ext)s"),
    input.url,
  ]
}

export function youtubeSubtitleDownloadArgs(input: {
  folder: string
  url: string
  languages: string
}) {
  return [
    "--no-playlist",
    "--no-warnings",
    "--socket-timeout",
    "30",
    "--retries",
    "2",
    ...YOUTUBE_JS_RUNTIME_ARGS,
    "--extractor-args",
    YOUTUBE_EXTRACTOR_ARGS,
    "--skip-download",
    "--write-subs",
    "--write-auto-subs",
    "--sub-langs",
    input.languages,
    "--sub-format",
    "srt/vtt/best",
    "-o",
    path.join(input.folder, "source.%(ext)s"),
    input.url,
  ]
}

export function ytDlpFailureKind(stderr: string) {
  const normalized = stderr.toLowerCase()
  if (
    /private video|video unavailable|members-only|members only|not available in your country|copyright complaint/.test(
      normalized
    )
  ) {
    return "video-unavailable" as const
  }
  // 봇 확인·쿠키 요구는 비공개와 다르게 재시도/환경 이슈로 본다.
  if (
    /sign in to confirm|confirm you.?re not a bot|use --cookies|http error 429|too many requests/.test(
      normalized
    )
  ) {
    return "retryable" as const
  }
  if (
    /enoent|no such file or directory|command not found|failed to initialize sync semaphore|semctl: operation not permitted/.test(
      normalized
    )
  ) {
    return "runtime-unavailable" as const
  }
  return "retryable" as const
}
