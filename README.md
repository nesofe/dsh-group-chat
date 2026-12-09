# Subagent group chat

A WeChat-style chat window shared by one **root Session** and the subagent tree
it created, carrying text and images.

## What it does

| Who | Sends with | Sees |
| --- | --- | --- |
| Root agent | `chat_send({ agent, message?, image_paths? })` — one named member, never broadcast | every directed message sent through `chat_post`/`chat_send` |
| Human watching the root session | the chat window's composer, with a target selector and an image picker | every directed message sent through `chat_post`/`chat_send` |
| Subagent | `chat_send({ agent, message?, image_paths? })` to the root, a sibling, or a descendant; `chat_post({ message?, image_paths? })` to the root | only messages addressed to it, plus its own |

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

## Images

A message may carry **1–10 images** beside its text, or images instead of text.
Accepted formats are **PNG, JPEG, WebP, and GIF**; BMP and every other format is
refused with an explicit error. The format is identified from the file's magic
bytes, never its extension, so a renamed file cannot slip through.

- **AI sends images** with `chat_send({ agent, image_paths })` or
  `chat_post({ image_paths })`, where `image_paths` is an array of 1–10 local
  paths (absolute, or relative to the calling agent's working directory). The
  legacy singular `image_path` still works for one image and cannot be combined
  with `image_paths`. The text may be empty. Any refused or unreadable path
  aborts the whole message before the room is written.
- **The human sends images** with the composer's "图片" / "Image" button; the
  picker is multi-select and keeps at most 10 images. Each selection shows a
  thumbnail with its file name and can be removed individually. Text and images
  are each optional, but at least one is required.
- **Browser-side preparation.** Before upload, each non-GIF image whose bytes
  exceed 1.5 MB or whose longest edge exceeds 1600 px is re-encoded to at most
  1600 px: JPEG quality 0.85 for opaque images, PNG when transparency is
  detected. GIFs are uploaded byte-for-byte to preserve animation (a GIF over
  20 MB is refused). If the whole batch would exceed the **8 MB base64 body
  budget**, every non-GIF image is re-encoded at progressively lower settings
  (1600 px/0.85 → 1280 px/0.7 → 1024 px/0.55) until the batch fits; if it still
  does not fit, the send is refused with "图片总大小超出限制" and no request is
  made. A failed canvas encode falls back to the original file bytes (still
  subject to the 20 MB per-image cap and the batch budget). Any single encoded
  image above 20 MB is refused with "图片过大（最大 20MB）".
- **Subagents can see each other's images.** Delivered images travel as one
  `ImageBlock` (`{ type: 'image', attachment }`) per image. If the recipient's
  model refuses images, the delivery is retried as plain text that names every
  image (`[image] a.png, b.png（收件人模型不支持图片）`) and the tool result
  reports `imageDelivered: false`; the room keeps all images either way. A root
  notification follows the same retry rule.
- **Storage.** Uploads are persisted through the Host's optional `attachments`
  service (`validateImage` then `saveImage`, one call per image), and the room
  message stores a canonical `images: ImageAttachmentRef[]` list
  (`attachmentId`, `mediaType`, `bytes`, `width`, `height`, optional `name` /
  `originalDimensions`). Rooms written before multi-image support had a single
  `image`; loading promotes it to `images`, and only `images` is written back.
  The public message keeps the legacy `image` field for a one-image message so
  older clients still render it. The window reads each image through
  `GET /api/session-chat.image?rootId=<root>&id=<attachmentId>`, which resolves
  the ref inside that room and streams the stored bytes with
  `cache-control: private, max-age=31536000, immutable`. Refs survive a Host
  restart with the rest of the room; a missing or corrupt attachment object
  shows the "图片加载失败" / "Image failed to load" placeholder.
- **No attachment service.** When the profile does not load `ctx.attachments`,
  the image feature is off: every image path fails with "图片功能不可用", while
  text chat, persistence, and the window keep working unchanged.

## Model-facing tools

- `chat_post({ message?, image_paths? | image_path? })` — a subagent's shortcut
  to the root room. By default the root receives it as injected context at its
  next step without being woken; with `notifyRoot: followup` it also wakes.
  `message` is optional when images are attached.
- `chat_send({ agent, message?, image_paths? | image_path? })` — every member →
  exactly one named member, resolved through the subagent tree (`lead`,
  `reviewer`, `reviewer/checker`, or a Session id). A message to the root is
  injected by default; a message to a subagent wakes it when idle. Images are
  delivered as image blocks when the recipient accepts them, otherwise as
  fallback text naming every image with `imageDelivered: false`.
- `chat_read({ limit? })` — reads the room from the caller's point of view. The
  root sees everything; a child sees only what was addressed to it. Each message
  may include its durable `images` references (and the legacy `image` field for
  a single image).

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
- Messages carry text (up to 8000 characters) and at most 10 images each, and
  only the newest `maxMessages` per root are retained. Image bytes live in the
  Host attachment store (`$DSH_HOME/attachments/v1` by default), not in the
  room sidecar and not in the Session log as bytes; deleting a stored attachment
  object leaves the ref in the room and the window shows its load-failure
  placeholder. The 8 MB upload budget and the 20 MB per-image cap are browser
  safeguards; the Host still enforces the attachment service's limits
  (defaults: 50 MB per image, 200 MB aggregate per message).
- Image support requires the Host `attachments` service. Without it the text
  chat is unchanged, but sending or posting an image fails with
  "图片功能不可用" and no route or tool will store image bytes.
- The window size is persisted in `localStorage` under
  `dsh-group-chat/window-size/v1` as `{width, height}`; position is not stored.
  A refresh restores the size anchored to the bottom-right and clamps it to the
  current viewport; an unreadable, corrupt, or unavailable value falls back to
  the default placement, and clearing site data restores the default. Resizing
  is pointer-only; there is no keyboard resize.
- The browser routes are exact `/api` routes and admit the session owner only.
  The image route only serves an attachment that is referenced by a message in
  the named root room, so it cannot be used as a general attachment reader.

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
14. With the `attachments` service loaded, have a subagent call
    `chat_post({ image_paths: ['/abs/a.png', '/abs/b.png'] })` (and `chat_send`
    to a sibling): the window shows both images, the recipient receives two
    image blocks, and `chat_read` shows both refs. `image_path` for one image and
    an image with empty text still work.
15. Pick images in the window with the "图片" button: multiple thumbnails with
    file names appear, each can be removed, and send stays disabled only when
    both text and images are empty. Send with text, images only, and both: each
    reaches the child and appears in the window.
16. Try a BMP (and a text file renamed to `.png`) through `image_paths` and the
    window picker: both are refused (`BMP images are not supported` /
    `unsupported image format`) and nothing is written to the room. Valid PNG,
    JPEG, WebP, and GIF each pass.
17. Send images to a target whose model does not declare image input: the tool
    result has `imageDelivered: false`, the recipient receives the
    `[image] a.png, b.png（收件人模型不支持图片）` text, and the room still
    shows every image.
18. Restart the Host and refresh the page: images still render from the same
    `DSH_HOME`. Remove an attachment object from `$DSH_HOME/attachments/v1` and
    refresh: the bubble shows "图片加载失败" instead of a broken icon.
19. Unlink the `attachments` plugin row, restart, and retry: text chat works,
    while any image path reports "图片功能不可用".
20. Pick 11 images: only 10 are accepted and the extra one is ignored with the
    limit hint. Pick 10 small images: all are sent in one message and the bubble
    renders a two-column grid (5–10 images use the shorter 120 px tiles).
21. Send a phone photo (for example DSC_0544.JPG, 4000×3000): the window
    downsamples before upload (no stack overflow, image visible) and the bubble
    shows the normalized image. With several large photos the batch is
    re-encoded until the 8 MB body budget fits; a deliberately oversized batch
    shows "图片总大小超出限制" and sends nothing.
