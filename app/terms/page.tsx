import type { Metadata } from "next"

import { InfoSection, PublicInfoPage } from "@/components/public-info-page"

export const metadata: Metadata = {
  title: "서비스 약관 | Shorts Factory",
}

export default function TermsPage() {
  return (
    <PublicInfoPage
      eyebrow="Terms of Service"
      title="서비스 약관"
      description="Shorts Factory의 영상 제작 및 YouTube 업로드 기능을 사용할 때 적용되는 기본 조건입니다."
    >
      <InfoSection title="1. 서비스 목적">
        <p>
          Shorts Factory는 사용자가 제공한 자료로 영상을 편집·검수하고, 사용자의
          선택에 따라 YouTube에 업로드하는 제작 도구입니다.
        </p>
      </InfoSection>
      <InfoSection title="2. 사용자의 책임">
        <p>
          사용자는 업로드하는 영상·음성·이미지·텍스트의 저작권과 기타 권리를
          확인해야 하며, YouTube 이용약관과 커뮤니티 가이드라인을 준수해야
          합니다.
        </p>
      </InfoSection>
      <InfoSection title="3. Google·YouTube 연결">
        <p>
          업로드 기능은 사용자의 Google OAuth 동의가 있을 때만 작동합니다.
          사용자는 언제든지 Google 계정 또는 Shorts Factory 설정에서 연결을
          해제할 수 있습니다.
        </p>
      </InfoSection>
      <InfoSection title="4. 서비스 제한">
        <p>
          외부 API, YouTube 정책, 네트워크 및 렌더링 환경에 따라 일시적인
          지연이나 기능 제한이 발생할 수 있습니다.
        </p>
      </InfoSection>
      <InfoSection title="5. 문의처 및 시행일">
        <p>문의: upnunde@nate.com</p>
        <p>시행일: 2026년 12월 4일</p>
      </InfoSection>
    </PublicInfoPage>
  )
}
