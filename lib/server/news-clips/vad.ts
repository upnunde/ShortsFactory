import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { readFile, stat, writeFile } from "node:fs/promises"
import path from "node:path"

import { ffmpegBin } from "@/lib/server/ffmpeg-bin"
import { parseSilenceOutput, silenceDetectFilter } from "@/lib/news-clips/vad"

const SILENCE_CACHE_VERSION = "silencedetect-v2"
const silenceTasks = new Map<
  string,
  Promise<ReturnType<typeof parseSilenceOutput>>
>()

export async function detectAudioSilence(sourceFile: string) {
  const filter = silenceDetectFilter()
  const cacheFile = `${path.resolve(sourceFile)}.silences.json`
  let cacheKey = ""
  try {
    const sourceStat = await stat(sourceFile)
    cacheKey = createHash("sha256")
      .update(
        JSON.stringify({
          version: SILENCE_CACHE_VERSION,
          sourceFile: path.resolve(sourceFile),
          size: sourceStat.size,
          mtimeMs: sourceStat.mtimeMs,
          filter,
        })
      )
      .digest("hex")
    try {
      const cached = JSON.parse(await readFile(cacheFile, "utf8")) as {
        key?: unknown
        ranges?: unknown
      }
      if (cached.key === cacheKey && Array.isArray(cached.ranges)) {
        return cached.ranges as ReturnType<typeof parseSilenceOutput>
      }
    } catch {
      // 캐시가 없거나 손상됐으면 기존 FFmpeg 탐지를 그대로 실행한다.
    }
  } catch {
    // stat/캐시 경로 확인 실패는 기존 탐지 동작을 막지 않는다.
  }

  const taskKey = cacheKey || `uncached:${path.resolve(sourceFile)}`
  const inFlight = silenceTasks.get(taskKey)
  if (inFlight) return inFlight
  const task = detectAndCacheAudioSilence(
    sourceFile,
    filter,
    cacheKey,
    cacheFile
  ).finally(() => {
    if (silenceTasks.get(taskKey) === task) silenceTasks.delete(taskKey)
  })
  silenceTasks.set(taskKey, task)
  return task
}

async function detectAndCacheAudioSilence(
  sourceFile: string,
  filter: string,
  cacheKey: string,
  cacheFile: string
) {
  const output = await run(ffmpegBin(), [
    "-hide_banner",
    "-i",
    sourceFile,
    "-af",
    filter,
    "-f",
    "null",
    "-",
  ])
  const ranges = parseSilenceOutput(output)
  if (cacheKey) {
    await writeFile(
      cacheFile,
      `${JSON.stringify({ key: cacheKey, ranges })}\n`
    ).catch(() => undefined)
  }
  return ranges
}

function run(bin: string, args: string[]) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] })
    let stderr = ""
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk
    })
    child.on("error", () => reject(new Error("vad-failed")))
    child.on("exit", (code) =>
      code === 0 ? resolve(stderr) : reject(new Error("vad-failed"))
    )
  })
}
