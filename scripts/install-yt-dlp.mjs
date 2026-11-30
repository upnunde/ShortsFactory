import { createHash } from "node:crypto"
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { spawnSync } from "node:child_process"

const version = "2026.11.23"
const target = path.join(process.cwd(), ".tools", "yt-dlp")
const verifyOnly = process.argv.includes("--verify")

const assets = {
  "darwin-arm64": {
    name: "yt-dlp_macos",
    sha256: "57654854886d0398a798895aadf5173e2749fbb5e249b9f3728022ab376e11fb",
  },
  "darwin-x64": {
    name: "yt-dlp_macos",
    sha256: "57654854886d0398a798895aadf5173e2749fbb5e249b9f3728022ab376e11fb",
  },
  "linux-arm64": {
    name: "yt-dlp_linux_aarch64",
    sha256: "fb847a2e4a9ddc8cf5fcfb4bb7f42ba8969ecf72068def0278074f9d300bd13c",
  },
  "linux-x64": {
    name: "yt-dlp_linux",
    sha256: "249ddb058234276bc449b9cd9492aad9f133bda5923c61a9e39983ae114ef17d",
  },
  "win32-arm64": {
    name: "yt-dlp_arm64.exe",
    sha256: "9bb324203d02970b70dab6c9f6a48bd5ff185db7859d562cdacd1dc655ccb72a",
  },
  "win32-x64": {
    name: "yt-dlp.exe",
    sha256: "622ed48023cac1daa52a3bf3a6ac38f03514de214b5f0fa069389fd0f6d17e5c",
  },
}

const platformKey = `${process.platform}-${process.arch}`
const asset = assets[platformKey]
if (!asset) {
  throw new Error(`yt-dlp를 자동 설치할 수 없는 환경이야: ${platformKey}`)
}

const installed = await validInstalledBinary(asset.sha256)
if (!installed) {
  if (verifyOnly) {
    console.log("yt-dlp가 없거나 버전이 달라서 다시 설치할게.")
  }
  await install(asset)
}

if (process.platform !== "win32") await chmod(target, 0o755)
const checked = spawnSync(target, ["--version"], { encoding: "utf8" })
if (checked.status !== 0 || checked.stdout.trim() !== version) {
  throw new Error("yt-dlp 실행 검증에 실패했어.")
}
console.log(`yt-dlp ${version} 준비 완료 (${platformKey})`)

async function validInstalledBinary(expectedHash) {
  try {
    const bytes = await readFile(target)
    return sha256(bytes) === expectedHash
  } catch {
    return false
  }
}

async function install(selected) {
  const url = `https://github.com/yt-dlp/yt-dlp/releases/download/${version}/${selected.name}`
  console.log(`yt-dlp ${version}을 설치하는 중이야.`)
  const response = await fetch(url, { redirect: "follow" })
  if (!response.ok) {
    throw new Error(`yt-dlp 다운로드 실패: HTTP ${response.status}`)
  }
  const bytes = Buffer.from(await response.arrayBuffer())
  if (sha256(bytes) !== selected.sha256) {
    throw new Error("yt-dlp SHA-256 검증에 실패했어.")
  }

  await mkdir(path.dirname(target), { recursive: true })
  const temporary = `${target}.${process.pid}.tmp`
  await writeFile(temporary, bytes, { mode: 0o755 })
  await unlink(target).catch(() => undefined)
  await rename(temporary, target)
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex")
}
