import type { NewsMediaMotion } from "./types.ts"

export type NewsMediaFit = "cover" | "contain"

/**
 * 편집기·FFmpeg가 공통으로 쓰는 미디어 배치 범위다.
 * 50이 캔버스 중앙이고 0/100 밖의 값도 의도적으로 허용한다.
 */
export const NEWS_MEDIA_POSITION_MIN = -150
export const NEWS_MEDIA_POSITION_MAX = 250
export const NEWS_MEDIA_POSITION_CENTER = 50
export const NEWS_MEDIA_ZOOM_MIN = 1 / 3
export const NEWS_MEDIA_ZOOM_MAX = 3
export const NEWS_MEDIA_CANVAS_COLOR = "#101114"
export const NEWS_MEDIA_CANVAS_FFMPEG_COLOR = "0x101114"

export type NewsMediaPlacement = {
  fit: NewsMediaFit
  zoom: number
  positionX: number
  positionY: number
}

export function normalizeNewsMediaPlacement(
  input: Partial<NewsMediaPlacement>
): NewsMediaPlacement {
  const fit = input.fit === "contain" ? "contain" : "cover"
  const rawZoom = Number.isFinite(input.zoom) ? Number(input.zoom) : 1
  const zoom = Math.max(
    fit === "contain" ? NEWS_MEDIA_ZOOM_MIN : 1,
    Math.min(NEWS_MEDIA_ZOOM_MAX, rawZoom)
  )
  const normalizePosition = (value: number | undefined) =>
    Math.max(
      NEWS_MEDIA_POSITION_MIN,
      Math.min(
        NEWS_MEDIA_POSITION_MAX,
        Number.isFinite(value) ? Number(value) : NEWS_MEDIA_POSITION_CENTER
      )
    )
  return {
    fit,
    zoom,
    positionX: normalizePosition(input.positionX),
    positionY: normalizePosition(input.positionY),
  }
}

/**
 * 실제 미디어 픽셀 레이어의 크기·좌표를 캔버스 백분율로 계산한다.
 *
 * FFmpeg는 동일한 fit/zoom으로 스케일한 뒤
 * `x=(W-w)*positionX`, `y=(H-h)*positionY`로 overlay하면 이 값과
 * 픽셀 단위로 정확히 같아진다.
 */
export function newsMediaPlacementPercent(input: {
  mediaAspectRatio: number
  canvasAspectRatio?: number
  fit: NewsMediaFit
  zoom: number
  positionX: number
  positionY: number
}) {
  const mediaAspectRatio =
    Number.isFinite(input.mediaAspectRatio) && input.mediaAspectRatio > 0
      ? input.mediaAspectRatio
      : 16 / 9
  const canvasAspectRatio =
    Number.isFinite(input.canvasAspectRatio) &&
    Number(input.canvasAspectRatio) > 0
      ? Number(input.canvasAspectRatio)
      : 9 / 16
  const placement = normalizeNewsMediaPlacement(input)
  const mediaWiderThanCanvas = mediaAspectRatio >= canvasAspectRatio
  const widthAtFit =
    placement.fit === "contain"
      ? mediaWiderThanCanvas
        ? 100
        : (mediaAspectRatio / canvasAspectRatio) * 100
      : mediaWiderThanCanvas
        ? (mediaAspectRatio / canvasAspectRatio) * 100
        : 100
  const heightAtFit =
    placement.fit === "contain"
      ? mediaWiderThanCanvas
        ? (canvasAspectRatio / mediaAspectRatio) * 100
        : 100
      : mediaWiderThanCanvas
        ? 100
        : (canvasAspectRatio / mediaAspectRatio) * 100
  const widthPercent = widthAtFit * placement.zoom
  const heightPercent = heightAtFit * placement.zoom
  const positionX = placement.positionX / 100
  const positionY = placement.positionY / 100
  return {
    ...placement,
    widthPercent,
    heightPercent,
    leftPercent: (100 - widthPercent) * positionX,
    topPercent: (100 - heightPercent) * positionY,
  }
}

/** FFmpeg overlay용 좌표. 브라우저의 newsMediaPlacementPercent와 동일한 수식이다. */
export function newsMediaOverlayPositionExpression(
  position: number,
  axis: "x" | "y"
) {
  const normalized =
    normalizeNewsMediaPlacement({ positionX: position }).positionX / 100
  const remainingSpace = axis === "y" ? "(H-h)" : "(W-w)"
  return `${remainingSpace}*${normalized.toFixed(6)}`
}

export const NEWS_MEDIA_MOTION_OPTIONS: Array<{
  value: NewsMediaMotion
  label: string
}> = [
  { value: "none", label: "움직임 없음" },
  { value: "zoom-in", label: "조금씩 확대" },
  { value: "zoom-out", label: "조금씩 축소" },
  { value: "pan-left", label: "조금씩 좌로 이동" },
  { value: "pan-right", label: "조금씩 우로 이동" },
]

export function normalizeNewsMediaMotion(
  value: unknown,
  fallback: NewsMediaMotion = "none"
): NewsMediaMotion {
  return NEWS_MEDIA_MOTION_OPTIONS.some((option) => option.value === value)
    ? (value as NewsMediaMotion)
    : fallback
}

/** 장면 길이에 맞춘 미세 모션량. 초당 약 1%, 전체 6~28% 범위로 제한한다. */
export function newsMediaMotionAmount(durationSeconds: number) {
  const safeDuration = Number.isFinite(durationSeconds)
    ? Math.max(0.1, durationSeconds)
    : 3
  return Math.min(0.28, Math.max(0.06, safeDuration * 0.01))
}

/** 정적 구도 필터 뒤에 붙이는 길이 연동 선형 모션. 음성·자막 시간은 바꾸지 않는다. */
export function buildMediaMotionFilter({
  motion,
  targetWidth,
  targetHeight,
  durationSeconds,
  fps = 30,
  inputIsStill = false,
  originX = 0.5,
  originY = 0.5,
}: {
  motion: NewsMediaMotion | undefined
  targetWidth: number
  targetHeight: number
  durationSeconds: number
  fps?: number
  inputIsStill?: boolean
  /** 캔버스 기준 모션 중심. 0~1 밖의 자유 배치도 그대로 허용한다. */
  originX?: number
  originY?: number
}) {
  const normalized = normalizeNewsMediaMotion(motion)
  if (normalized === "none") return ""
  const frames = Math.max(2, Math.round(Math.max(0.1, durationSeconds) * fps))
  const amount = newsMediaMotionAmount(durationSeconds).toFixed(6)
  // 번들 FFmpeg의 perspective 필터는 출력 프레임 변수(on)를 조합한 식을
  // 안정적으로 해석하지 못한다. 이 필터는 입력 프레임마다 한 장씩 출력하므로
  // 지원되는 입력 프레임 변수(in)로 동일한 0..1 진행값을 만든다.
  const progress = `in/${frames - 1}`
  const reverseProgress = `(1-${progress})`
  const zoomProgress =
    normalized === "zoom-out" ? reverseProgress : progress
  const xOrigin = Number.isFinite(originX) ? originX : 0.5
  const yOrigin = Number.isFinite(originY) ? originY : 0.5
  const xOriginExpr = `(${xOrigin.toFixed(6)})`
  const yOriginExpr = `(${yOrigin.toFixed(6)})`
  // CSS 미리보기의 transform-origin은 실제 미디어 좌표와
  // 결합하면 캔버스의 positionX/Y 지점과 같다. 같은 지점을
  // perspective 확대 중심으로 써야 정적 배치와 렌더 중 위치가 일치한다.
  const scaledX0 = `-W*${amount}*${xOriginExpr}*${zoomProgress}`
  const scaledX1 = `W+W*${amount}*(1-${xOriginExpr})*${zoomProgress}`
  const scaledY0 = `-H*${amount}*${yOriginExpr}*${zoomProgress}`
  const scaledY1 = `H+H*${amount}*(1-${yOriginExpr})*${zoomProgress}`
  const panTravel = `W*${amount}*(0.5-${progress})`
  const panBaseX0 = `-W*${amount}*${xOriginExpr}`
  const panBaseX1 = `W+W*${amount}*(1-${xOriginExpr})`
  const panBaseY0 = `-H*${amount}*${yOriginExpr}`
  const panBaseY1 = `H+H*${amount}*(1-${yOriginExpr})`
  const x0 =
    normalized === "pan-left"
      ? `${panBaseX0}+${panTravel}`
      : normalized === "pan-right"
        ? `${panBaseX0}-${panTravel}`
        : scaledX0
  const x1 =
    normalized === "pan-left"
      ? `${panBaseX1}+${panTravel}`
      : normalized === "pan-right"
        ? `${panBaseX1}-${panTravel}`
        : scaledX1
  const y0 =
    normalized === "pan-left" || normalized === "pan-right"
      ? panBaseY0
      : scaledY0
  const y1 =
    normalized === "pan-left" || normalized === "pan-right"
      ? panBaseY1
      : scaledY1
  const stillFrames = inputIsStill
    ? `tpad=stop_mode=clone:stop_duration=${Math.max(0.1, durationSeconds)},fps=${fps},`
    : ""
  return `${stillFrames}perspective=x0='${x0}':y0='${y0}':x1='${x1}':y1='${y0}':x2='${x0}':y2='${y1}':x3='${x1}':y3='${y1}':interpolation=cubic:sense=destination:eval=frame,scale=${targetWidth}:${targetHeight}:flags=lanczos,setsar=1`
}
