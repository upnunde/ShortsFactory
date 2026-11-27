import assert from "node:assert/strict"
import test from "node:test"

import {
  buildMediaMotionFilter,
  newsMediaOverlayPositionExpression,
  newsMediaPlacementPercent,
  newsMediaMotionAmount,
  normalizeNewsMediaPlacement,
} from "./video-fit.ts"

test("영상 모션은 장면 길이에 맞춘 확대량을 적용한다", () => {
  const filter = buildMediaMotionFilter({
    motion: "zoom-in",
    targetWidth: 720,
    targetHeight: 1280,
    durationSeconds: 3,
  })
  assert.match(filter, /0\.060000/)
  assert.match(filter, /perspective=/)
  assert.match(filter, /interpolation=cubic/)
  assert.match(filter, /scale=720:1280/)
  assert.match(filter, /in\/89/)
  assert.doesNotMatch(filter, /min\(/)
  assert.doesNotMatch(filter, /\+\-/)
})

test("긴 장면은 같은 속도를 유지하도록 전체 움직임이 더 커진다", () => {
  assert.equal(newsMediaMotionAmount(3), 0.06)
  assert.equal(newsMediaMotionAmount(10), 0.1)
  assert.equal(newsMediaMotionAmount(60), 0.28)
})

test("첨부 이미지는 한 프레임을 장면 길이만큼 부드럽게 움직인다", () => {
  const filter = buildMediaMotionFilter({
    motion: "pan-left",
    targetWidth: 720,
    targetHeight: 1280,
    durationSeconds: 3,
    inputIsStill: true,
  })
  assert.match(filter, /tpad=stop_mode=clone:stop_duration=3/)
  assert.match(filter, /eval=frame/)
})

test("오른쪽 이동은 FFmpeg가 해석하지 못하는 더하기-음수 식을 만들지 않는다", () => {
  const filter = buildMediaMotionFilter({
    motion: "pan-right",
    targetWidth: 720,
    targetHeight: 1280,
    durationSeconds: 3,
  })
  assert.match(filter, /-W\*0\.060000\*\(0\.5-in\/89\)/)
  assert.doesNotMatch(filter, /\+\-/)
})

test("움직임 없음은 추가 FFmpeg 필터를 만들지 않는다", () => {
  assert.equal(
    buildMediaMotionFilter({
      motion: "none",
      targetWidth: 720,
      targetHeight: 1280,
      durationSeconds: 3,
    }),
    ""
  )
})

test("인트로 모션은 프레임 중앙이 아닌 편집 위치를 확대 중심으로 쓴다", () => {
  const filter = buildMediaMotionFilter({
    motion: "zoom-in",
    targetWidth: 720,
    targetHeight: 1280,
    durationSeconds: 3,
    originX: -1.5,
    originY: 2.5,
  })
  assert.match(filter, /\(-1\.500000\)/)
  assert.match(filter, /\(2\.500000\)/)
  assert.doesNotMatch(filter, /\/2/)
})

test("공통 미디어 배치는 contain·확대·프레임 밖 위치를 하나의 좌표로 계산한다", () => {
  const placement = newsMediaPlacementPercent({
    mediaAspectRatio: 16 / 9,
    canvasAspectRatio: 9 / 16,
    fit: "contain",
    zoom: 1.5,
    positionX: 50,
    positionY: -150,
  })
  assert.equal(placement.widthPercent, 150)
  assert.equal(placement.heightPercent, 47.4609375)
  assert.equal(placement.leftPercent, -25)
  assert.equal(placement.topPercent, -78.80859375)
})

test("브라우저 배치와 FFmpeg overlay는 같은 position 분수를 쓴다", () => {
  const placement = newsMediaPlacementPercent({
    mediaAspectRatio: 16 / 9,
    fit: "contain",
    zoom: 1,
    positionX: 250,
    positionY: -150,
  })
  assert.equal(placement.positionX, 250)
  assert.equal(placement.positionY, -150)
  assert.equal(newsMediaOverlayPositionExpression(250, "x"), "(W-w)*2.500000")
  assert.equal(newsMediaOverlayPositionExpression(-150, "x"), "(W-w)*-1.500000")
  assert.equal(newsMediaOverlayPositionExpression(250, "y"), "(H-h)*2.500000")
  assert.equal(newsMediaOverlayPositionExpression(-150, "y"), "(H-h)*-1.500000")
})

test("본문과 인트로 배치값은 공통 정규화를 거친다", () => {
  assert.deepEqual(
    normalizeNewsMediaPlacement({
      fit: "contain",
      zoom: 9,
      positionX: -999,
      positionY: 999,
    }),
    {
      fit: "contain",
      zoom: 3,
      positionX: -150,
      positionY: 250,
    }
  )
  assert.equal(normalizeNewsMediaPlacement({ fit: "cover", zoom: 0.2 }).zoom, 1)
})
