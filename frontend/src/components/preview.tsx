"use client";

import { useState, type ReactNode } from "react";
import { Icon } from "./icons";
import { PanelGrid } from "./layout";
import { Badge, Button, Card, Divider, EmptyState, ErrorState, Input, Label, Loading } from "./ui";

const sections = [
  ["Components", "layers"], ["Colours", "palette"], ["Typography", "type"],
] as const;
type Section = typeof sections[number][0];
const initial = "Match centre";

function Controls({ apply, heading }: { apply: (text: string) => void; heading: string }) {
  const [text, setText] = useState(heading);
  const [notice, setNotice] = useState("");
  return (
    <Card>
      <h3><Icon name="controls" />Controls</h3>
      <Divider />
      <form onSubmit={event => {
        event.preventDefault();
        if (!text.trim()) return;
        apply(text.trim());
        setNotice("Preview heading updated.");
      }}>
        <Label htmlFor="heading">Preview heading</Label>
        <Input id="heading" required maxLength={28} value={text}
          onChange={event => { setText(event.target.value); setNotice(""); }} />
        <div className="flex flex-wrap gap-3">
          <Button type="submit" disabled={!text.trim()}><Icon name="check" />Apply</Button>
          <Button variant="outline" onClick={() => {
            apply(initial); setText(initial); setNotice("Preview heading reset.");
          }}><Icon name="reset" />Reset</Button>
        </div>
        <span role="status" className="sr-only">{notice}</span>
      </form>
    </Card>
  );
}

function States() {
  const [state, setState] = useState("Empty");
  return (
    <Card>
      <h3><Icon name="live" />Status &amp; feedback</h3>
      <Divider />
      <div className="stack">
        <div className="flex flex-wrap gap-2">
          <Badge tone="success">Live</Badge><Badge tone="warning">Upcoming</Badge><Badge>Completed</Badge>
        </div>
        <div className="state-picker" role="group" aria-label="Preview a feedback state">
          {["Empty", "Loading", "Error"].map(s => (
            <button key={s} aria-pressed={state === s} onClick={() => setState(s)}>{s}</button>
          ))}
        </div>
        <div aria-live="polite">
          {state === "Empty" && <EmptyState>No matches to display</EmptyState>}
          {state === "Loading" && <Loading>Loading preview…</Loading>}
          {state === "Error" && <ErrorState>Example error message</ErrorState>}
        </div>
      </div>
    </Card>
  );
}

function Colours() {
  const colours = [["Midnight teal", "midnight"], ["Deep teal", "teal"], ["Mint", "mint"],
    ["Off-white", "ivory"], ["Sand", "sand"], ["Dark graphite", "graphite"], ["Muted grey", "grey"]];
  return <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
    {colours.map(([label, token]) => <Card key={token} className="p-3 text-sm font-semibold">
      <div className="mb-3 h-20 rounded-sm border border-line" style={{ background: `var(--${token})` }} />
      {label}
    </Card>)}
  </div>;
}

function Typography() {
  return <PanelGrid>
    <Card className="p-6"><p>Display · Barlow Condensed</p><strong className="display">Match centre</strong></Card>
    <Card className="p-6"><p>Scoreboard numerals · Geist</p><strong className="score">0123456789</strong></Card>
  </PanelGrid>;
}

export function Preview({ illustration }: { illustration: ReactNode }) {
  const [heading, setHeading] = useState(initial);
  const [section, setSection] = useState<Section>("Components");
  return (
    <>
      <section className="hero" aria-labelledby="hero-title">
        {illustration}
        <div className="hero-copy">
          <div className="eyebrow"><span aria-hidden="true" />Interface preview</div>
          <h1 id="hero-title" className="display">{heading}</h1>
          <p>Explore the visual language and building blocks of Krikbuzz Live.</p>
          <div className="hero-actions">
            <a href="#system" className="button secondary" onClick={() => setSection("Components")}>
              Explore components <Icon name="down" />
            </a>
            <a href="#system" className="button button-outline" onClick={() => setSection("Colours")}>
              <Icon name="palette" />Colour palette
            </a>
          </div>
        </div>
      </section>
      <section id="system" tabIndex={-1} aria-labelledby="system-title">
        <div className="system-heading">
          <h2 id="system-title">Design system</h2>
          <div className="switcher" role="group" aria-label="Design system section">
            {sections.map(([label, icon]) => (
              <button key={label} aria-pressed={section === label} aria-controls="examples"
                onClick={() => setSection(label)}><Icon name={icon} size={17} />{label}</button>
            ))}
          </div>
        </div>
        <div id="examples">
          {section === "Components" && <PanelGrid><Controls apply={setHeading} heading={heading} /><States /></PanelGrid>}
          {section === "Colours" && <Colours />}
          {section === "Typography" && <Typography />}
        </div>
      </section>
    </>
  );
}
