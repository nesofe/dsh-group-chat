# Subagent group chat

A WeChat-style chat window shared by one **root Session** and the subagent tree
it created.

## What it does

| Who | Sends with | Sees |
| --- | --- | --- |
| Root agent | `chat_send({ agent, message })` — one named subagent, never broadcast | every message |
| Human watching the root session | the chat window's composer, with a target selector | every message |
| Subagent | `chat_post({ message })` | only messages addressed to it, plus its own posts |

Every send from the root side must name exactly one subagent. There is no
broadcast path in the tool set or in the window, and a child's post is never
delivered to another child.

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

Child Sessions have no window: when the root addresses a child, the message
arrives in that child's conversation as a normal wake-up message. Every
chat-delivered message carries one directive: reply with `chat_post({ message })`
so the answer lands in the window, because a normal turn answer stays inside the
child's own session. The human's window messages are labelled as coming from the
human operator, not from the root agent.

## Model-facing tools

- `chat_post({ message })` — child → root room. Only available to subagents.
  By default the root receives the message as injected context at its next step
  without being woken; with `notifyRoot: followup` it also wakes.
- `chat_send({ agent, message })` — root → one named subagent, resolved through
  the subagent tree (`reviewer`, `reviewer/checker`, or a Session id). Only
  available to the root.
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
