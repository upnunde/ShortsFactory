import Link from "next/link"

export function PublicInfoPage({
  eyebrow,
  title,
  description,
  children,
}: {
  eyebrow: string
  title: string
  description: string
  children: React.ReactNode
}) {
  return (
    <main className="min-h-svh bg-background px-5 py-12 text-foreground sm:px-6">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-8">
        <header className="rounded-3xl border border-separator bg-surface p-7 sm:p-10">
          <p className="text-xs font-medium tracking-[0.18em] text-muted uppercase">
            {eyebrow}
          </p>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">
            {title}
          </h1>
          <p className="mt-4 max-w-2xl text-sm leading-7 text-muted">
            {description}
          </p>
        </header>

        <article className="space-y-8 rounded-3xl border border-separator bg-surface p-7 text-sm leading-7 sm:p-10">
          {children}
        </article>

        <footer className="flex flex-wrap gap-x-5 gap-y-2 px-1 text-sm text-muted">
          <Link className="hover:text-foreground" href="/about">
            서비스 소개
          </Link>
          <Link className="hover:text-foreground" href="/privacy">
            개인정보처리방침
          </Link>
          <Link className="hover:text-foreground" href="/terms">
            서비스 약관
          </Link>
          <Link className="hover:text-foreground" href="/login">
            로그인
          </Link>
        </footer>
      </div>
    </main>
  )
}

export function InfoSection({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <section>
      <h2 className="text-lg font-semibold">{title}</h2>
      <div className="mt-2 space-y-2 text-muted">{children}</div>
    </section>
  )
}
