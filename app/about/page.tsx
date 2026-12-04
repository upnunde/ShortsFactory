import type { Metadata } from "next"

import { InfoSection, PublicInfoPage } from "@/components/public-info-page"

export const metadata: Metadata = {
  title: "Shorts Factory 소개",
  description: "Shorts Factory 뉴스 영상 제작 작업실 소개",
}

export default function AboutPage() {
  return (
    <PublicInfoPage
      eyebrow="Shorts Factory"
      title="뉴스 쇼츠 제작 작업실"
      description="Shorts Factory는 원본 영상과 대본을 검수하고, 자막·TTS·화면 구성을 편집해 완성본을 제작하는 비공개 크리에이터 도구입니다."
    >
      <InfoSection title="제공 기능">
        <p>
          영상 내용 분석, 대본 작성, 자막과 음성 싱크, 미리보기와 최종 렌더링을
          하나의 작업 흐름으로 관리합니다.
        </p>
      </InfoSection>
      <InfoSection title="YouTube 연결">
        <p>
          사용자가 Google OAuth로 직접 승인한 경우에만 완성한 영상을 사용자의
          YouTube 채널에 업로드합니다. 임의로 동영상을 게시하지 않습니다.
        </p>
      </InfoSection>
      <InfoSection title="문의">
        <p>
          서비스 및 Google 계정 연결 문의:{" "}
          <a
            className="text-foreground underline"
            href="mailto:upnunde@nate.com"
          >
            upnunde@nate.com
          </a>
        </p>
      </InfoSection>
    </PublicInfoPage>
  )
}
