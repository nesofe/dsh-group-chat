# Subagent group chat

A WeChat-style chat window shared by one **root Session** and the subagent tree
it created.

## What it does

| Who | Sends with | Sees |
| --- | --- | --- |
| Root agent | `chat_send({ agent, message })` — one named member, never broadcast | every directed message |
| Human watching the root session | the chat window's composer, with a target selector | every directed message |
| Subagent | `chat_send({ agent, message })` to the root, a sibling, or a descendant; `chat_post({ message })` to the root | only messages addressed to it, plus its own |

Any two members of the tree can talk directly, one named target at a time.
There is no broadcast path in the tools or in the window: every message names
exactly one recipient, and a message between two subagents is never delivered to
a third.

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

Child Sessions have no window: a chat message arrives in the recipient's
conversation as a normal wake-up message. Every chat-delivered message carries a
reply directive, because a normal turn answer stays inside the recipient's own
session:

- a message from the human window or from the root asks for `chat_post({ message })`,
  so the answer lands in the root's window;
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

- The room lives in Host memory. Restarting the Host clears the chat, while the
  Sessions themselves resume normally. Nothing is written to the Session log and
  nothing leaves the Host.
- The window is available only while the root Session is loaded; sending from
  the window needs a live root agent (it falls back to a live target when the
  root is loaded later).
- Messages are text only, capped at 8000 characters, and only the newest
  `maxMessages` per root are retained.
- The browser routes are exact `/api` routes and admit the session owner only.
