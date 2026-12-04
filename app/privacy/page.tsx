import type { Metadata } from "next"

import { InfoSection, PublicInfoPage } from "@/components/public-info-page"

export const metadata: Metadata = {
  title: "개인정보처리방침 | Shorts Factory",
}

export default function PrivacyPage() {
  return (
    <PublicInfoPage
      eyebrow="Privacy Policy"
      title="개인정보처리방침"
      description="Shorts Factory는 YouTube 업로드 기능 제공에 필요한 최소한의 Google 계정 정보만 사용합니다."
    >
      <InfoSection title="1. 수집·이용하는 정보">
        <p>
          Google OAuth 승인 시 YouTube 채널 식별자·채널명, OAuth 접근 및 갱신
          토큰, 업로드할 영상의 제목·설명·예약 시간을 처리할 수 있습니다.
        </p>
      </InfoSection>
      <InfoSection title="2. 이용 목적">
        <p>
          사용자가 명시적으로 선택한 완성 영상을 사용자의 YouTube 채널에
          업로드하고, 업로드 결과를 표시하기 위해서만 사용합니다.
        </p>
      </InfoSection>
      <InfoSection title="3. 보관과 제공">
        <p>
          OAuth 토큰은 연결 유지에 필요한 기간 동안 보관하며, 연결 해제 또는
          권한 철회 시 더 이상 사용하지 않습니다. 정보를 판매하지 않으며, 기능
          제공에 필요한 Google·YouTube 및 호스팅 제공자를 제외하고 제3자에게
          제공하지 않습니다.
        </p>
      </InfoSection>
      <InfoSection title="4. 권한 철회와 삭제">
        <p>
          사용자는 Shorts Factory의 플랫폼 설정에서 YouTube 연결을 해제하거나{" "}
          <a
            className="text-foreground underline"
            href="https://myaccount.google.com/permissions"
          >
            Google 계정 권한 페이지
          </a>
          에서 접근 권한을 철회할 수 있습니다. 관련 정보 삭제는
          upnunde@nate.com으로 요청할 수 있습니다.
        </p>
      </InfoSection>
      <InfoSection title="5. 문의처 및 시행일">
        <p>문의: upnunde@nate.com</p>
        <p>시행일: 2026년 12월 4일</p>
      </InfoSection>
    </PublicInfoPage>
  )
}
