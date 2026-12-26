"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { SessionProvider, useSession } from "./session";
import { Icon } from "./icons";
import { AppAvailability, useAppAvailability } from "./pwa";
import { Container } from "./layout";

function Navigation() {
  const path = usePathname();
  const { session } = useSession();
  return (
    <nav aria-label="Main navigation">
      <Link href="/" aria-current={path === "/" ? "page" : undefined}><Icon name="dashboard" />Dashboard</Link>
      <Link href="/live" aria-current={path === "/live" || path.startsWith("/matches/") ? "page" : undefined}><Icon name="live" />Live matches</Link>
      <Link href="/leaderboard" aria-current={path === "/leaderboard" ? "page" : undefined}><Icon name="trophy" />Leaderboard</Link>
      {session?.user.role === "ADMIN" && <Link href="/admin" aria-current={path === "/admin" ? "page" : undefined}>Admin</Link>}
    </nav>
  );
}

function AccountButton() {
  const { session, open } = useSession();
  return session ? (
    <button className="account-chip" aria-label={`Your account, ${session.user.name}`} onClick={() => open("account")}>
      {Array.from(session.user.name)[0].toUpperCase()}
    </button>
  ) : <button className="button secondary sign-in" onClick={() => open("login")}>Sign in</button>;
}

export function Shell({ children }: { children: ReactNode }) {
  const { offline, failed, promptInstall } = useAppAvailability();
  const [dark, setDark] = useState(false);
  return (
    <div className="shell" data-theme={dark ? "dark" : "light"}>
      <SessionProvider>
        <a className="skip" href="#main">Skip to content</a>
        <header className="topbar">
          <Container>
            <div className="header-inner">
              <Link className="wordmark" href="/" aria-label="Krikbuzz Live home">
                <svg aria-hidden="true" viewBox="0 0 50 38" width="44" height="36" fill="currentColor">
                  <path d="M0 11h18l-4 5H4zm4 9h9l1 5H8zM29 3a16 16 0 0 0-7 30Q19 15 29 3M33 3a16 16 0 0 1-7 31Q23 16 33 3" />
                </svg>
                Krikbuzz <span>Live</span>
              </Link>
              <Navigation />
              <div className="flex items-center gap-2 sm:gap-4">
                <AccountButton />
                {promptInstall && <button type="button" className="theme install-app" aria-label="Install Krikbuzz"
                  title="Install Krikbuzz" onClick={promptInstall}><Icon name="install" size={21} /></button>}
                <button className="theme" aria-label={dark ? "Use light theme" : "Use dark theme"}
                  onClick={() => setDark(!dark)}><Icon name={dark ? "sun" : "moon"} size={21} /></button>
              </div>
            </div>
          </Container>
        </header>
        <AppAvailability offline={offline} failed={failed} />
        <main id="main" tabIndex={-1}><Container>{children}</Container></main>
      </SessionProvider>
    </div>
  );
}
