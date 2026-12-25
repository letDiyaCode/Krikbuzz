"use client";

import { useState, type ReactNode } from "react";
import { Icon } from "./icons";
import { Container } from "./layout";

function Navigation() {
  return (
    <nav aria-label="Main navigation">
      <a href="#main" aria-current="page"><Icon name="dashboard" />Dashboard</a>
      <button disabled title="Unavailable in preview"><Icon name="live" />Live matches</button>
      <button disabled title="Unavailable in preview"><Icon name="trophy" />Leaderboard</button>
    </nav>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const [dark, setDark] = useState(false);
  return (
    <div className="shell" data-theme={dark ? "dark" : "light"}>
      <a className="skip" href="#main">Skip to content</a>
      <header className="topbar">
        <Container>
          <div className="header-inner">
            <a className="wordmark" href="#main" aria-label="Krikbuzz Live home">
              <svg aria-hidden="true" viewBox="0 0 50 38" width="44" height="36" fill="currentColor">
                <path d="M0 11h18l-4 5H4zm4 9h9l1 5H8zM29 3a16 16 0 0 0-7 30Q19 15 29 3M33 3a16 16 0 0 1-7 31Q23 16 33 3" />
              </svg>
              Krikbuzz <span>Live</span>
            </a>
            <Navigation />
            <div className="flex items-center gap-4">
              <span className="preview-label"><Icon name="eye" size={16} />Preview</span>
              <button className="theme" aria-label={dark ? "Use light theme" : "Use dark theme"}
                onClick={() => setDark(!dark)}><Icon name={dark ? "sun" : "moon"} size={21} /></button>
            </div>
          </div>
        </Container>
      </header>
      <main id="main" tabIndex={-1}><Container>{children}</Container></main>
    </div>
  );
}
