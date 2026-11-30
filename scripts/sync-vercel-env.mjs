import { existsSync } from "node:fs"
import { spawnSync } from "node:child_process"

const project = "upnunde-test"
const scope = "upnunde-4567s-projects"
const localEnv = ".env.local"
const strict = process.argv.includes("--strict")

if (process.env.VERCEL === "1" || process.env.CI === "true") {
  process.exit(0)
}

const hadLocalEnv = existsSync(localEnv)

if (!existsSync(".vercel/project.json")) {
  console.log("Vercel 공용 설정을 이 컴퓨터에 연결하는 중이야.")
  const linked = runVercel([
    "link",
    "--yes",
    "--project",
    project,
    "--scope",
    scope,
  ])
  if (!linked) finishWithCachedEnv(hadLocalEnv)
}

console.log("Vercel에 저장된 공용 API·OAuth 설정을 가져오는 중이야.")
const pulled = runVercel([
  "env",
  "pull",
  localEnv,
  "--environment",
  "development",
  "--yes",
  "--scope",
  scope,
])

if (!pulled) finishWithCachedEnv(hadLocalEnv)
console.log("공용 API·OAuth 설정 동기화를 완료했어.")

function runVercel(args) {
  const result = spawnSync("npx", ["--yes", "vercel", ...args], {
    cwd: process.cwd(),
    stdio: "inherit",
    env: process.env,
  })
  return result.status === 0
}

function finishWithCachedEnv(hasCache) {
  if (hasCache && !strict) {
    console.warn(
      "Vercel 동기화는 못 했지만 기존 .env.local로 계속 실행할게."
    )
    process.exit(0)
  }
  console.error(
    "Vercel 로그인을 확인한 뒤 `npm run env:pull`을 다시 실행해줘."
  )
  process.exit(1)
}
