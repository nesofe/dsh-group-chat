# Subagent group chat

A WeChat-style chat window shared by one **root Session** and the subagent tree
it created.

## What it does

| Who | Sends with | Sees |
| --- | --- | --- |
| Root agent | `chat_send({ agent, message })` — one named member, never broadcast | every directed message sent through `chat_post`/`chat_send` |
| Human watching the root session | the chat window's composer, with a target selector | every directed message sent through `chat_post`/`chat_send` |
| Subagent | `chat_send({ agent, message })` to the root, a sibling, or a descendant; `chat_post({ message })` to the root | only messages addressed to it, plus its own |

Any two members of the tree can talk directly, one named target at a time.
There is no broadcast path in the tools or in the window: every message names
exactly one recipient, and a message between two subagents is never delivered to
a third.

The room is complete for this plugin's chat, not for every inter-agent message:
the built-in `send_message` tool bypasses it, so only messages written by
`chat_post`, `chat_send`, or the window composer are recorded and visible.

## Where to find it

The chat button ("群聊" / "Subagent chat") sits in the root Session header,
next to the subagent and job controls. It is present in every root Session and
opens to an empty state until subagents post. Clicking it opens a floating window
with the message list and a composer whose target selector names the receiving
subagent. A badge counts child messages that arrived since the window was last
opened; messages the root sends are never counted.

Each root-sent bubble carries its delivery state: "待送达" while the child
acknowledges, "未送达，仅记录" when neither the root nor the target was loaded,
and "发送失败" when the inbox rejected it.

The open window can be resized like a desktop window: drag any of the four
edges or four corners (the matching resize cursor appears on hover). The edge
opposite the dragged one stays fixed, the window never leaves the viewport,
stops at 320×260, and a viewport smaller than that shrinks to fit. The first
drag pins explicit `left`/`top`/`width`/`height`; the size is saved to
`localStorage` on release, so a refresh reopens the window at that size,
anchored to the bottom-right (position itself is never stored). Dragging a
border never changes clicks inside the window.

Child Sessions have no window: a chat message arrives in the recipient's
conversation as a normal wake-up message. Every chat-delivered message carries a
reply directive, because a normal turn answer stays inside the recipient's own
session:

- a message from the human window or from the root (through `chat_send`) asks for
  `chat_post({ message })`, so the answer lands in the root's window;
- a message between two subagents asks for `chat_send({ agent, message })` back to
  the sender; `chat_post` would go to the root instead.

The human's window messages are labelled as coming from the human operator, not
from the root agent.

## Model-facing tools

- `chat_post({ message })` — a subagent's shortcut to the root room. By default
  the root receives it as injected context at its next step without being woken;
  with `notifyRoot: followup` it also wakes.
- `chat_send({ agent, message })` — every member → exactly one named member,
  resolved through the subagent tree (`lead`, `reviewer`, `reviewer/checker`, or a
  Session id). A message to the root is injected by default; a message to a
  subagent wakes it when idle.
- `chat_read({ limit? })` — reads the room from the caller's point of view. The
  root sees everything; a child sees only what was addressed to it.

## Configuration

Set these on the `dsh-group-chat` row of the profile patch:

```yaml
- id: dsh-group-chat
  config:
    notifyRoot: inject   # inject | followup | off
    maxMessages: 500     # retained messages per root session
```

## Limitations

- The room is persisted as one JSON sidecar per root Session under
  `$DSH_HOME/plugin-data/dsh-group-chat/rooms/` (default `~/.dsh`), loaded
  lazily and written atomically with a 250 ms debounce (a hard crash can lose
  the last debounce window). A delivered chat message is also recorded in the
  recipient's Session log as an ordinary user message
  (`source.kind: 'agent-message'`), so the recipient's own history keeps it
  independently of the sidecar. Delivery states that were `pending` when the
  Host stopped are shown as `recorded`; `failed` and `recorded` are kept.
- A Host restart keeps the room history, but the window only comes back after a
  page refresh: after a reconnect the client plugin does not re-mount itself (a
  DSH behavior outside this plugin).
- An unreadable or corrupt room file is moved aside as `.corrupt-<ts>` and the
  room starts empty; the plugin never fails a chat because the sidecar is bad.
  The plugin itself performs no network I/O.
- The built-in `send_message` tool is not mirrored into this room: only
  `chat_post`, `chat_send`, and the window composer write into it.
- The window exists only while the root Session is loaded. Sending from the
  window uses the live root agent when present and otherwise a live target. A
  `chat_post` whose tree root Agent and root Session are both gone fails with a
  retryable error instead of being recorded into a room nobody reads.
- Messages are text only, capped at 8000 characters, and only the newest
  `maxMessages` per root are retained.
- The window size is persisted in `localStorage` under
  `dsh-group-chat/window-size/v1` as `{width, height}`; position is not stored.
  A refresh restores the size anchored to the bottom-right and clamps it to the
  current viewport; an unreadable, corrupt, or unavailable value falls back to
  the default placement, and clearing site data restores the default. Resizing
  is pointer-only; there is no keyboard resize.
- The browser routes are exact `/api` routes and admit the session owner only.

## Manual smoke

Run these against a Host with this plugin linked; `npm test` only covers the
Host-side pure logic, not the real agent loop.

1. Open a fresh root Session: the chat button appears (child Sessions never show
   it) and the window opens to an empty state.
2. Spawn two subagents; let one `chat_post`: the message appears in the window
   and the badge counts it. With the default `notifyRoot: inject`, the root is
   not woken, only given context at its next step.
3. Let subagent A `chat_send` to sibling B: B receives it and a third subagent C
   neither receives it nor sees it in `chat_read`.
4. Send from the window to a child while the root agent is live: the child wakes,
   replies with `chat_post`, and the reply appears in the window as delivered.
5. Let a child finish or stop it: the target selector clears and shows the
   "previous recipient is no longer in this session" hint.
6. With the root agent unloaded but its Session loaded, send from the window: it
   falls back to a live target, otherwise shows "recorded only".
7. With both the root agent and the root Session gone, a child's `chat_post`
   fails with the retryable "session tree root is not loaded" error and nothing
   is written to any room.
8. Set `maxMessages: 3` on the plugin row, send five messages: only the newest
   three are shown, with their delivery states.
9. Restart the Host: the chat window disappears (the client plugin does not
   re-mount on reconnect) while the subagents keep working.
10. Refresh the page: the window comes back and the previous history is still
    there. A message that was still `pending` before the restart now shows
    "未送达，仅记录" / "recorded only"; `failed` and `recorded` are unchanged.
11. Check two root Sessions do not see each other's rooms, a narrow viewport
    still fits the window, and Escape closes it and returns focus to the button.
12. Resize the window: hover all four edges and four corners (eight resize
    cursors) and drag each one. The opposite edge stays put; width/height stop
    at 320×260 and at 20 px from the viewport; dragging far outside keeps the
    window clamped inside the viewport; the page text is not selected while
    dragging; and after resizing, sending, list scrolling, and Escape/focus all
    still work. A refresh keeps the saved size (next item).
13. Resize to a size different from the default, refresh the page: the window
    reopens with that width/height anchored to the bottom-right. Clear the site
    data and refresh: it falls back to the default right/bottom placement.
