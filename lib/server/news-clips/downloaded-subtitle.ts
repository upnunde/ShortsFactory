import path from "node:path"

const subtitleExtensions = new Set([".srt", ".vtt", ".txt"])
const youtubeVideoId = /^[A-Za-z0-9_-]{11}$/

/**
 * 받은 영상 자막만 고른다.
 * yt-dlp가 다른 영상 번호가 붙은 자막을 같은 폴더에 넣어도 대본으로 쓰지 않는다.
 */
export function pickDownloadedSubtitleFile(files: string[], videoId = "") {
  const expected = videoId.trim()
  const candidates = files.filter((file) => {
    if (!file.startsWith("source.")) return false
    if (!subtitleExtensions.has(path.extname(file).toLowerCase())) return false
    return subtitleFileMatchesVideo(file, expected)
  })
  candidates.sort(
    (left, right) =>
      subtitleRank(left) - subtitleRank(right) ||
      left.length - right.length ||
      left.localeCompare(right)
  )
  return candidates[0]
}

function subtitleFileMatchesVideo(file: string, videoId: string) {
  const ids = youtubeIdsInSubtitleFilename(file)
  if (!ids.length) return true
  return Boolean(videoId) && ids.every((id) => id === videoId)
}

function youtubeIdsInSubtitleFilename(file: string) {
  const stem = path.basename(file, path.extname(file))
  return stem.split(/[.-]/).filter((token) => youtubeVideoId.test(token))
}

function subtitleRank(file: string) {
  const normalized = file.toLowerCase()
  const language = /\.ko(?:[-_.]|$)/.test(normalized)
    ? 0
    : /\.en(?:[-_.]|$)/.test(normalized)
      ? 1
      : 2
  const extension = path.extname(normalized)
  const format = extension === ".srt" ? 0 : extension === ".vtt" ? 1 : 2
  return language * 10 + format
}
