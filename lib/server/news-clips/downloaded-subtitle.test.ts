import assert from "node:assert/strict"
import test from "node:test"

import { pickDownloadedSubtitleFile } from "./downloaded-subtitle.ts"

test("다른 영상 번호가 붙은 자막은 고르지 않는다", () => {
  const picked = pickDownloadedSubtitleFile(
    [
      "source.ko-7XP2tGORuV4.srt",
      "source.ko-ko-7XP2tGORuV4.srt",
      "source.ko-orig.srt",
      "source.ko.srt",
      "source.mp4",
      "source.info.json",
    ],
    "hiesDzk27qY"
  )
  assert.equal(picked, "source.ko.srt")
})

test("맞는 영상 번호가 붙은 자막은 사용한다", () => {
  assert.equal(
    pickDownloadedSubtitleFile(
      ["source.en.srt", "source.ko-hiesDzk27qY.srt"],
      "hiesDzk27qY"
    ),
    "source.ko-hiesDzk27qY.srt"
  )
})

test("다른 영상 자막만 있으면 대본으로 쓰지 않는다", () => {
  assert.equal(
    pickDownloadedSubtitleFile(
      ["source.ko-7XP2tGORuV4.srt", "source.en-7XP2tGORuV4.vtt"],
      "hiesDzk27qY"
    ),
    undefined
  )
})
