import type { NextConfig } from "next"

const nextConfig: NextConfig = {
  serverExternalPackages: [
    "kokoro-js",
    "@huggingface/transformers",
    "phonemizer",
    "onnxruntime-node",
    "ffmpeg-static",
  ],
  // proxy가 요청 본문을 버퍼링할 때 기본 10MB로 잘리므로 업로드 한도를 푼다.
  experimental: {
    proxyClientMaxBodySize: "4gb",
  },
  // postinstall에서 받은 yt-dlp를 YouTube 원본을 다루는 서버 함수에 포함한다.
  outputFileTracingIncludes: {
    "/api/news-clips/source": [".tools/yt-dlp"],
    "/api/news-clips/angles": [".tools/yt-dlp"],
    "/api/news-clips/analyze": [".tools/yt-dlp"],
    "/api/news-clips/preview": [".tools/yt-dlp"],
    "/api/news-clips/render": [".tools/yt-dlp"],
  },
}

export default nextConfig
