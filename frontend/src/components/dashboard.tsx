"use client";

import { SportScore, type Format } from "./sportscore";
import { useEffect, useState } from "react";
import { Stadium } from "./stadium";
import { Icon } from "./icons";
import { LocalMatches } from "./local-matches";

export function MatchList({ liveOnly = false }: { liveOnly?: boolean }) {
  const [refresh, setRefresh] = useState(0);
  const [filter, setFilter] = useState(liveOnly ? "Live" : "All");
  const [format, setFormat] = useState<Format>("All");
  useEffect(() => {
    const resume = () => setRefresh(value => value + 1);
    window.addEventListener("online", resume);
    return () => window.removeEventListener("online", resume);
  }, []);

  const dashboard = !liveOnly;
  return (
    <section id="matches" tabIndex={-1} className={dashboard ? "dashboard-list" : ""} aria-labelledby="matches-title">
      <div className={dashboard ? "system-heading score-banner" : "system-heading"}>
        {dashboard && <Stadium />}
        <div className="flex items-center justify-between gap-3">
          <h1 id="matches-title">{liveOnly ? "Live matches" : "Matches"}</h1>
          <button className="refresh" aria-label="Refresh matches" onClick={() => {
            if (dashboard) {
              setFilter("All");
              setFormat("All");
            }
            setRefresh(value => value + 1);
          }}><Icon name="reset" /></button>
        </div>
        {dashboard && <div role="group" className="switcher" aria-label="Match status">
          {["All", "Live", "Upcoming", "Completed"].map(label => (
            <button key={label} aria-pressed={filter === label} onClick={() => setFilter(label)}>{label}</button>
          ))}
        </div>}
      </div>
      <SportScore refresh={refresh} filter={filter} livePage={liveOnly} format={format} onFormat={setFormat} />
      <LocalMatches liveOnly={liveOnly} />
    </section>
  );
}
