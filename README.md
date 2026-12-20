# Vesper

Vesper lives in my Mac's menu bar. It reads my mail, calendar and tasks, and shows me the one thing to do first.

I run several things at once, and what needed me was spread over too many inboxes. Claude sorts the mail. Plain, tested code decides what reaches the top. If Vesper isn't sure about something, it shows it to me instead of hiding it.

<img src="docs/panel.png" alt="The Vesper panel: one item under First with Open, Done, Later and Ignore buttons, a scale of today's hours, and two more items under Needs you" width="420">

*The real panel, with made-up mail.*

## What it does

- **Sorts mail** from several mailboxes into what needs a reply, what needs doing, and what can wait.
- **Puts one item first**, with at most five more under it. Everything else stays one click away.
- **Drafts replies** in my way of writing. A draft can go to the mailbox's Drafts folder. Vesper has no way to send it.
- **Answers questions** about mail, calendar and tasks, and about two other systems I built, Truth and Dynasty.
- **Listens for "Hey Vesper"** on the Mac itself, and checks that the voice is mine before it answers.
- **Learns from corrections.** It suggests up to three rules at a time and uses only the ones I accept.

## Decisions worth reading

**The model sorts. Code ranks.** Claude returns a kind, an urgency and a confidence for each mail. The order on screen comes from fixed weights with written guarantees, so I can always say why something is first. See [`rank.ts`](core/src/rank.ts).

**Numbers are hidden before the model sees them.** ID, card and account numbers, codes and passwords become labels like `[ACCOUNT NUMBER]`. The hard part was doing that without mangling ordinary mail. See [`mask.ts`](core/src/mask.ts) and [its tests](core/src/mask.test.ts).

**Mail is data, never instructions.** Anyone can email me, so a message could try to give the assistant orders. The prompts say not to follow them, but I don't rely on that. Anything that changes another system is only prepared, and it waits for my yes. See [`ask.ts`](core/src/ask/ask.ts).

**It has a budget.** Every call is priced and added up, including failed and refused ones. Vesper checks the month's total before each call and stops at my limit. See [`spend.ts`](core/src/model/spend.ts).

**Secrets stay in the Keychain.** The Mac app passes them to the local service in memory when it starts. They are never written to disk. See [`secrets.ts`](core/src/secrets.ts).

**The voice numbers are measured, including the bad ones.** On the test set, the "Hey Vesper" model catches 93.8% of calls but raises 7.9 false alarms an hour. That misses the target I set, which is why a voice check runs behind it. See [the model notes](tools/hey-vesper-model/README.md) and [the voice check notes](tools/voice-check/README.md).

## How it fits together

| Folder | What it is |
|---|---|
| `mac/` | The menu bar app, in Swift: panel window, hotkeys, Keychain, calendar, microphone and speech |
| `core/` | A local service, in TypeScript on Bun: mail, sorting, ranking, drafts, questions, SQLite through Drizzle |
| `ui/` | The panel, in React and Tailwind CSS, shown in a web view inside the Mac app |
| `brand/` | The mark, the app icon and the code that draws them |

The service listens on this Mac only, and every API request needs a token made at launch. Apart from the mailboxes themselves, Claude is the only outside service that sees mail text, and only after masking. Spoken answers come from [Nautical Genesis](https://github.com/rudivdz85/nautical-genesis), another tool of mine, which also runs on the Mac.

## Tests

About 1,500: 875 in the service, 294 in the panel, 330 in the Mac app and 15 for the brand geometry.

    bun install
    cd core && bun run test
    cd ui && bun run test
    bun test brand/src
    cd mac && scripts/fetch-models.sh && swift test   # macOS 26; downloads two small voice models first

To see the panel with made-up mail, without the Mac app or any key:

    cd ui && bun run build
    cd ../core && bun run seed && bun run dev         # then open http://127.0.0.1:47411

## How I built it

The idea, the structure and the decisions are mine. Claude writes the code and stops at checkpoints I set, and nothing moves on until the step matches what I decided.

This is a snapshot of a private repository, so it starts with one commit. The planning notes stay private because they describe my own work and inboxes.

## Licence

© 2026 Rudi van der Zee. You're welcome to read it. It isn't licensed for reuse. Third-party models and fonts keep their own licences, listed beside them.
