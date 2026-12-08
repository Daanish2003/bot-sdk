// PROTOTYPE, throwaway (ticket #1430). Three designs of Bot setup on /bots/prototype-setup, switched
// with ?variant=A|B|C and ?screen=. Fake data, nothing is saved. Never merge this file.
import { Button } from "@ai-chat/ui/components/button";
import { Checkbox } from "@ai-chat/ui/components/checkbox";
import { Input } from "@ai-chat/ui/components/input";
import { Textarea } from "@ai-chat/ui/components/textarea";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";

const variants = { A: "Dialog + tabs", B: "Gallery + side panel", C: "One document" } as const;
const screens = {
  create: "New Bot",
  template: "From template",
  settings: "Settings",
  save: "Save as template",
  delete: "Delete",
} as const;

type Variant = keyof typeof variants;
type Screen = keyof typeof screens;

export const Route = createFileRoute("/bots/prototype-setup")({
  validateSearch: (search: Record<string, unknown>): { variant?: Variant; screen?: Screen } => ({
    variant: String(search.variant) in variants ? (search.variant as Variant) : undefined,
    screen: String(search.screen) in screens ? (search.screen as Screen) : undefined,
  }),
  component: Prototype,
});

const templates = [
  { name: "Inbox helper", from: "Host", about: "Triages email and drafts replies." },
  { name: "Research partner", from: "Host", about: "Finds sources and writes short briefs." },
  { name: "My release bot", from: "Saved by you", about: "Watches CI and writes notes." },
];

type Go = (screen: Screen) => void;

/* ---------- shared content blocks (the content is agreed; the layout is what differs) ---------- */

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <span className="font-medium">{label}</span>
      {children}
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}

function Check({ label, note, on = true }: { label: string; note?: string; on?: boolean }) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <Checkbox defaultChecked={on} className="mt-0.5" />
      <span>
        {label}
        {note && <span className="block text-xs text-muted-foreground">{note}</span>}
      </span>
    </label>
  );
}

function NameAndModel({ name = "", renaming = false }: { name?: string; renaming?: boolean }) {
  return (
    <>
      <Field
        label="Name"
        hint={
          renaming
            ? "Unique among your Bots. Its email address and Telegram name stay as they are."
            : "Unique among your Bots."
        }
      >
        <Input defaultValue={name} placeholder="e.g. Scout" />
      </Field>
      <Field label="Model">
        <select className="h-9 rounded-md border bg-background px-2 text-sm">
          <option>Claude Sonnet</option>
          <option>GPT mini</option>
        </select>
      </Field>
    </>
  );
}

function Instructions() {
  return (
    <Field
      label="Instructions"
      hint="Guidance, up to 8,000 characters. To enforce something, add a Custom Rule."
    >
      <Textarea rows={5} defaultValue="Keep replies short. Use British English." />
    </Field>
  );
}

function Skills() {
  const [adding, setAdding] = useState(false);
  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="flex justify-between rounded-md border p-2">
        <span>triage-inbox</span>
        <span className="text-muted-foreground">3 files</span>
      </div>
      <Button variant="outline" size="sm" onClick={() => setAdding(!adding)}>
        Add Skill
      </Button>
      {adding && (
        <div className="flex flex-col gap-2 rounded-md border border-dashed p-3">
          <div className="flex flex-wrap gap-2">
            {["Paste", "Upload file or zip", "Copy from a Bot"].map((source) => (
              <Button key={source} variant="secondary" size="sm">
                {source}
              </Button>
            ))}
          </div>
          <p className="font-medium">Preview: weekly-report</p>
          <p className="text-muted-foreground">SKILL.md, scripts/build.py, assets/logo.png</p>
          <p className="text-amber-600">
            Has scripts. Auto-review sees the command, not what is inside a script.
          </p>
          <Button size="sm">Add this Skill</Button>
        </div>
      )}
    </div>
  );
}

function Rules() {
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p className="text-xs text-muted-foreground">
        The strictest matching rule wins, including your all-Bots rules.
      </p>
      <div className="rounded-md border p-2">Ask before: emailing anyone outside my company</div>
      <div className="rounded-md border p-2 opacity-60">
        All Bots · Hand off to me: anything on my bank
      </div>
      <Button variant="outline" size="sm">
        Add rule for this Bot
      </Button>
    </div>
  );
}

function Connections() {
  const [only, setOnly] = useState(false);
  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="flex gap-2">
        <Button size="sm" variant={only ? "outline" : "default"} onClick={() => setOnly(false)}>
          All Connections
        </Button>
        <Button size="sm" variant={only ? "default" : "outline"} onClick={() => setOnly(true)}>
          Only selected
        </Button>
      </div>
      {only && (
        <>
          <Check label="Gmail" />
          <Check label="GitHub" on={false} />
          <Check label="Notion" note="Not connected yet" on={false} />
        </>
      )}
      <p className="text-xs text-muted-foreground">
        Limits this Bot's app tools. It is not a security wall: your Bots share one Computer.
      </p>
    </div>
  );
}

function TemplateItems({ saving = false }: { saving?: boolean }) {
  return (
    <div className="flex flex-col gap-2">
      <Check label="Instructions" note="Keep replies short. Use British English." />
      <Check label="Skill: triage-inbox" />
      <Check
        label="Routine: Morning triage, weekdays 08:00"
        note={saving ? undefined : "Waits for your Approval"}
      />
      <Check label="Rule: ask before emailing outside my company" />
      <Check
        label="Rule: archive newsletters without asking"
        note="Loosens what the Bot may do, so it starts unticked"
        on={saving}
      />
      <Check label="Connections: only Gmail" />
      {saving && (
        <p className="text-xs text-muted-foreground">Never included: Memory, Secrets, Knowledge.</p>
      )}
    </div>
  );
}

function DeleteBody({ go }: { go: Go }) {
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="font-medium">Delete Scout for good?</p>
      <ul className="list-disc pl-5 text-muted-foreground">
        <li>Its conversation, Memory, Skills and files it made</li>
        <li>2 Routines, 1 Telegram account, its email address</li>
        <li>Your other Bots lose the facts in its Profile</li>
        <li>The Room “Launch” has no other Bot and is deleted</li>
      </ul>
      <p className="text-muted-foreground">
        Knowledge, Connections, Secrets and its messages in other Rooms stay.
      </p>
      <div className="flex gap-2">
        <Button variant="destructive">Delete Scout</Button>
        <Button variant="outline" onClick={() => go("settings")}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function Modal({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full items-start justify-center bg-black/30 p-3 sm:items-center">
      <div className="flex max-h-full w-full max-w-md flex-col gap-3 overflow-y-auto rounded-xl border bg-background p-5 shadow-xl">
        {children}
      </div>
    </div>
  );
}

const sections = {
  General: <NameAndModel name="Scout" renaming />,
  Instructions: <Instructions />,
  Skills: <Skills />,
  Rules: <Rules />,
  Connections: <Connections />,
};

function FooterActions({ go }: { go: Go }) {
  return (
    <div className="flex gap-2">
      <Button variant="outline" size="sm" onClick={() => go("save")}>
        Save as template
      </Button>
      <Button variant="ghost" size="sm" className="text-destructive" onClick={() => go("delete")}>
        Delete Bot
      </Button>
    </div>
  );
}

/* ---------- A: small dialogs to create; a full settings page with tabs ---------- */

function VariantA({ screen, go }: { screen: Screen; go: Go }) {
  const [tab, setTab] = useState<keyof typeof sections>("General");
  if (screen === "settings") {
    return (
      <div className="mx-auto flex h-full w-full max-w-3xl flex-col gap-4 overflow-y-auto p-4">
        <h1 className="text-lg font-semibold">Scout settings</h1>
        <div className="flex flex-col gap-4 md:flex-row">
          <nav className="flex gap-1 overflow-x-auto md:w-40 md:flex-col">
            {(Object.keys(sections) as (keyof typeof sections)[]).map((key) => (
              <Button
                key={key}
                size="sm"
                variant={tab === key ? "secondary" : "ghost"}
                className="justify-start"
                onClick={() => setTab(key)}
              >
                {key}
              </Button>
            ))}
          </nav>
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            {sections[tab]}
            <Button className="self-start">Save</Button>
          </div>
        </div>
        <FooterActions go={go} />
      </div>
    );
  }
  return (
    <Modal>
      {screen === "create" && (
        <>
          <p className="font-medium">New Bot</p>
          <NameAndModel />
          <Button onClick={() => go("settings")}>Create</Button>
          <Button variant="link" onClick={() => go("template")}>
            Start from a template
          </Button>
        </>
      )}
      {screen === "template" && (
        <>
          <p className="font-medium">New Bot from “Inbox helper”</p>
          <select className="h-9 rounded-md border bg-background px-2 text-sm">
            {templates.map((template) => (
              <option key={template.name}>{template.name}</option>
            ))}
          </select>
          <NameAndModel name="Inbox helper" />
          <TemplateItems />
          <Button onClick={() => go("settings")}>Create</Button>
        </>
      )}
      {screen === "save" && (
        <>
          <p className="font-medium">Save Scout as a template</p>
          <Input defaultValue="Scout" aria-label="Template name" />
          <TemplateItems saving />
          <Button onClick={() => go("settings")}>Save template</Button>
        </>
      )}
      {screen === "delete" && <DeleteBody go={go} />}
    </Modal>
  );
}

/* ---------- B: a template gallery to create; settings beside the chat ---------- */

function VariantB({ screen, go }: { screen: Screen; go: Go }) {
  const [picked, setPicked] = useState(0);
  const [open, setOpen] = useState<keyof typeof sections | null>("Instructions");
  if (screen === "create" || screen === "template") {
    const blank = screen === "create";
    return (
      <div className="flex h-full flex-col overflow-y-auto md:flex-row md:overflow-hidden">
        <div className="grid flex-1 content-start gap-3 p-4 sm:grid-cols-2 md:overflow-y-auto">
          <h1 className="col-span-full text-lg font-semibold">New Bot</h1>
          <button
            type="button"
            onClick={() => go("create")}
            className={`rounded-xl border border-dashed p-4 text-left ${blank ? "ring-2 ring-primary" : ""}`}
          >
            <p className="font-medium">Blank Bot</p>
            <p className="text-sm text-muted-foreground">Just a name and a Model.</p>
          </button>
          {templates.map((template, index) => (
            <button
              key={template.name}
              type="button"
              onClick={() => {
                setPicked(index);
                go("template");
              }}
              className={`rounded-xl border p-4 text-left ${!blank && picked === index ? "ring-2 ring-primary" : ""}`}
            >
              <p className="text-xs text-muted-foreground">{template.from}</p>
              <p className="font-medium">{template.name}</p>
              <p className="text-sm text-muted-foreground">{template.about}</p>
            </button>
          ))}
        </div>
        <aside className="flex flex-col gap-3 border-t p-4 md:w-80 md:overflow-y-auto md:border-t-0 md:border-l">
          <NameAndModel key={screen} name={blank ? "" : templates[picked]!.name} />
          {!blank && <TemplateItems />}
          <Button onClick={() => go("settings")}>Create</Button>
        </aside>
      </div>
    );
  }
  return (
    <div className="relative flex h-full">
      <div className="hidden flex-1 flex-col justify-end gap-2 p-4 md:flex">
        <p className="self-start rounded-2xl bg-muted px-3 py-2 text-sm">3 emails need you.</p>
        <Input placeholder="Message Scout" />
      </div>
      <aside className="flex w-full flex-col gap-2 overflow-y-auto border-l p-4 md:w-96">
        <p className="font-semibold">Scout</p>
        {(Object.keys(sections) as (keyof typeof sections)[]).map((key) => (
          <div key={key} className="rounded-lg border">
            <button
              type="button"
              className="flex w-full justify-between p-3 text-sm font-medium"
              onClick={() => setOpen(open === key ? null : key)}
            >
              {key}
              <span>{open === key ? "−" : "+"}</span>
            </button>
            {open === key && <div className="flex flex-col gap-3 px-3 pb-3">{sections[key]}</div>}
          </div>
        ))}
        <FooterActions go={go} />
      </aside>
      {(screen === "save" || screen === "delete") && (
        <div className="absolute inset-0">
          <Modal>
            {screen === "delete" ? (
              <DeleteBody go={go} />
            ) : (
              <>
                <p className="font-medium">Save Scout as a template</p>
                <Input defaultValue="Scout" aria-label="Template name" />
                <TemplateItems saving />
                <Button onClick={() => go("settings")}>Save template</Button>
              </>
            )}
          </Modal>
        </div>
      )}
    </div>
  );
}

/* ---------- C: one long page that is the Bot, used to create and to edit ---------- */

function VariantC({ screen, go }: { screen: Screen; go: Go }) {
  const editing = screen !== "create" && screen !== "template";
  const [more, setMore] = useState(false);
  const showAll = editing || more || screen === "template";
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-xl flex-col gap-6 p-4 pb-28">
        <h1 className="text-xl font-semibold">{editing ? "Scout" : "New Bot"}</h1>
        {!editing && (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant={screen === "create" ? "default" : "outline"}
              onClick={() => go("create")}
            >
              Blank
            </Button>
            {templates.map((template) => (
              <Button
                key={template.name}
                size="sm"
                variant="outline"
                onClick={() => go("template")}
              >
                {template.name}
              </Button>
            ))}
          </div>
        )}
        {screen === "save" && (
          <section className="flex flex-col gap-3 rounded-xl border-2 border-primary p-4">
            <Input defaultValue="Scout" aria-label="Template name" />
            <TemplateItems saving />
            <Button onClick={() => go("settings")}>Save template</Button>
          </section>
        )}
        <NameAndModel name={editing ? "Scout" : ""} renaming={editing} />
        {!showAll && (
          <Button variant="link" className="self-start px-0" onClick={() => setMore(true)}>
            Add instructions, skills, rules…
          </Button>
        )}
        {screen === "template" && (
          <section className="flex flex-col gap-3">
            <h2 className="font-medium">Comes with this template</h2>
            <TemplateItems />
          </section>
        )}
        {showAll &&
          screen !== "template" &&
          (["Instructions", "Skills", "Rules", "Connections"] as const).map((key) => (
            <section key={key} className="flex flex-col gap-3 border-t pt-4">
              <h2 className="font-medium">{key}</h2>
              {sections[key]}
            </section>
          ))}
        {editing && (
          <section className="flex flex-col gap-3 border-t pt-4">
            {screen === "delete" ? <DeleteBody go={go} /> : <FooterActions go={go} />}
          </section>
        )}
        <Button onClick={() => go("settings")}>{editing ? "Save changes" : "Create"}</Button>
      </div>
    </div>
  );
}

/* ---------- switcher ---------- */

function Prototype() {
  const { variant = "A", screen = "create" } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const go: Go = (next) => void navigate({ search: { variant, screen: next }, replace: true });
  const keys = Object.keys(variants) as Variant[];
  const step = (by: number) => {
    const next = keys[(keys.indexOf(variant) + by + keys.length) % keys.length]!;
    void navigate({ search: { variant: next, screen }, replace: true });
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea, select, [contenteditable]")) return;
      if (event.key === "ArrowLeft") step(-1);
      if (event.key === "ArrowRight") step(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  const View = { A: VariantA, B: VariantB, C: VariantC }[variant];
  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col">
      <div className="min-h-0 flex-1">
        <View key={variant} screen={screen} go={go} />
      </div>
      {import.meta.env.DEV && (
        <div className="fixed bottom-3 left-1/2 z-50 flex w-max max-w-[95vw] -translate-x-1/2 flex-col items-center gap-1 rounded-2xl bg-black px-3 py-2 text-xs text-white shadow-2xl">
          <div className="flex items-center gap-3">
            <button type="button" aria-label="Previous design" onClick={() => step(-1)}>
              ◀
            </button>
            <span>
              {variant} · {variants[variant]}
            </span>
            <button type="button" aria-label="Next design" onClick={() => step(1)}>
              ▶
            </button>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            {(Object.keys(screens) as Screen[]).map((key) => (
              <button
                key={key}
                type="button"
                className={key === screen ? "underline" : "opacity-60"}
                onClick={() => go(key)}
              >
                {screens[key]}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
