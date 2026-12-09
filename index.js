/**
 * A group chat shared by one root Session and its subagent tree.
 *
 * Visibility rules, deliberately not symmetric:
 * - a subagent posts into the root's room and only the root (and the human
 *   watching the root's window) sees every child message; other children never
 *   receive it;
 * - the root only posts by naming exactly one subagent, so the room has no
 *   broadcast path;
 * - each child sees the messages addressed to it, plus its own posts.
 *
 * This module intentionally has no `@deepseek-ai/*` imports. A local bundle is
 * linked into the profile by its real workspace path, so the installation's
 * packages are not on its resolution path; the Host contract used here (tool
 * registration, `agent.inject`/`followup`, `ctx.subagents`, exact Fetch routes)
 * is plain data and builtins only.
 *
 * The room is plugin-owned state persisted as a per-root JSON sidecar under
 * `$DSH_HOME/plugin-data/dsh-group-chat/rooms` (or `~/.dsh`). The in-process
 * store stays authoritative: the file is loaded lazily on first access and
 * written back with a debounce. The Session log remains the durable source of
 * truth for the conversation itself (see README.md).
 *
 * Images reuse the Host's optional `ctx.attachments` service: the room keeps
 * only the durable `ImageAttachmentRef`, never the bytes, and the browser reads
 * them back through the owner-only image route. Without that service the text
 * chat keeps working and every image path fails with a clear error.
 *
 * @module @local/dsh-group-chat
 */

import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'

export const name = 'dsh-group-chat'

/** Every capability the tools and routes need; a profile without them stays untouched. */
export const inject = ['tools', 'subagents', 'agents', 'sessions', 'systemPrompt']

const STATE_PATH = '/api/session-chat.state'
const SEND_PATH = '/api/session-chat.send'
const IMAGE_PATH = '/api/session-chat.image'
const MAX_TEXT = 8000
const DEFAULT_READ = 50
const DEFAULT_MAX_MESSAGES = 500

/** The only image formats the chat accepts; BMP is deliberately refused. */
const IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
const IMAGE_FORMAT_HINT = 'use png, jpeg, webp, or gif'
const IMAGE_UNAVAILABLE = '图片功能不可用：Host 未加载 attachments 服务，无法收发图片'
/** One message may carry at most this many images (user decided). */
const MAX_IMAGES = 10

/** The durable image reference shape shared by room messages and tool results. */
const IMAGE_REF_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    attachmentId: { type: 'string' },
    mediaType: { type: 'string', enum: IMAGE_MEDIA_TYPES },
    bytes: { type: 'integer' },
    width: { type: 'integer' },
    height: { type: 'integer' },
    name: { type: 'string' },
    originalDimensions: {
      type: 'object',
      additionalProperties: false,
      properties: {
        width: { type: 'integer' },
        height: { type: 'integer' },
      },
      required: ['width', 'height'],
    },
  },
  required: ['attachmentId', 'mediaType', 'bytes', 'width', 'height'],
}

/** The sidecar payload schema version, plus the debounce after the last append. */
const ROOM_FILE_VERSION = 1
const SAVE_DEBOUNCE_MS = 250

const ROOT_GUIDANCE = [
  'You share a group chat with the subagents of your session.',
  '`chat_send({ agent, message })` delivers one message to exactly one member you name (`reviewer`, `reviewer/checker`, or `lead`); the chat never broadcasts, so a message without a target is impossible.',
  'Subagents may message each other directly, also one named target at a time. You can read every directed message with `chat_read({ limit? })`, and their posts reach you as context at your next step.',
  '`chat_send` accepts optional images with `image_paths` (1–10 local png, jpeg, webp, or gif files; `image_path` still works for one). The text may be empty when images are attached. BMP and other formats are refused.',
  'Other subtrees and unrelated Sessions never receive these messages; only the members of your tree do.',
].join('\n')

const CHILD_GUIDANCE = [
  'You are a member of a directed group chat: you can message any other member of your tree, one at a time.',
  '`chat_send({ agent, message })` messages one member by name (`lead` for the root, a sibling such as `reviewer`, or a descendant). It never broadcasts.',
  '`chat_post({ message })` is the shortcut that posts into the root agent\'s chat window; only the root agent and the human operator see it.',
  '`chat_read({ limit? })` lists the messages addressed to you plus your own. Messages between other members are not visible to you.',
  'Both `chat_send` and `chat_post` accept optional images with `image_paths` (1–10 local png, jpeg, webp, or gif files; `image_path` still works for one). The text may be empty when images are attached. BMP and other formats are refused.',
  'Do not use the chat to report your task result: return that as your normal answer.',
].join('\n')

/** The hint attached to every message the chat delivers to a member. */
const CHAT_MARK = '[group chat]'

/**
 * Appended to every chat-delivered message. Without it the recipient answers in
 * its own turn and nothing reaches the chat window, because only chat tools write
 * into the room.
 * @param text - the sender's message.
 * @param kind - `human` (window), `root` (from the root agent), or `peer` (another subagent).
 * @param senderName - the tree name of a peer sender, used for the reply target.
 */
function chatDeliveryText(text, kind, senderName) {
  if (kind === 'peer') {
    return `${text}\n\n${CHAT_MARK} ${senderName} sent this through the group chat. Reply with chat_send({ agent: ${JSON.stringify(senderName)}, message }) so the answer reaches it; chat_post would go to the root instead.`
  }
  const origin =
    kind === 'human'
      ? 'The human operator sent this through the root session group-chat window.'
      : 'The root agent sent this through the group chat.'
  return `${text}\n\n${CHAT_MARK} ${origin} Reply with chat_post({ message }) so the answer appears in the group chat window; a normal turn answer stays inside your own session.`
}

/** One JSON response in the shape the browser route handlers use. */
function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/** The text of a thrown value, for a tool error or a route payload. */
function reasonOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** Deep-freeze one plain value, the way the Harness freezes messages it publishes. */
function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze(value[key])
    Object.freeze(value)
  }
  return value
}

/**
 * Build the durable representation of one model-facing user message, matching
 * `createUserMessage` from `@deepseek-ai/dsh-llm` without importing it.
 */
function userMessage(content, source) {
  return deepFreeze({ id: randomUUID(), role: 'user', content, source })
}

/** Validate one positive integer deployment limit. */
function positiveInteger(value, fallback) {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback
}

/** Compare a byte range against a fixed signature without copying. */
function matchesBytes(data, offset, expected) {
  if (data.byteLength < offset + expected.length) return false
  return expected.every((byte, index) => data[offset + index] === byte)
}

/** Compare an ASCII marker at a byte offset. */
function matchesAscii(data, offset, value) {
  if (data.byteLength < offset + value.length) return false
  for (let index = 0; index < value.length; index += 1) {
    if (data[offset + index] !== value.charCodeAt(index)) return false
  }
  return true
}

/**
 * Identify a supported raster image from its magic bytes.
 * @param data - encoded image bytes.
 * @returns the detected media type, or undefined for anything else.
 */
function sniffImageMediaType(data) {
  if (matchesBytes(data, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (matchesBytes(data, 0, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (matchesAscii(data, 0, 'GIF87a') || matchesAscii(data, 0, 'GIF89a')) return 'image/gif'
  if (matchesAscii(data, 0, 'RIFF') && matchesAscii(data, 8, 'WEBP')) return 'image/webp'
  return undefined
}

/** A BMP header is refused with its own message rather than a generic one. */
function isBmpBytes(data) {
  return matchesBytes(data, 0, [0x42, 0x4d])
}

/**
 * Resolve the media type of image bytes, refusing unsupported formats with a
 * caller-facing error. `label` names the source (a path or a request field).
 */
function imageMediaTypeOf(data, label) {
  const mediaType = sniffImageMediaType(data)
  if (mediaType !== undefined) return mediaType
  if (isBmpBytes(data)) throw new Error(`${label}: BMP images are not supported; ${IMAGE_FORMAT_HINT}`)
  throw new Error(`${label}: unsupported image format; ${IMAGE_FORMAT_HINT}`)
}

/** Whether one stored value is a structurally valid durable image reference. */
function isValidImageRef(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  if (typeof value.attachmentId !== 'string' || value.attachmentId.length === 0) return false
  if (!IMAGE_MEDIA_TYPES.includes(value.mediaType)) return false
  if (!Number.isSafeInteger(value.bytes) || value.bytes <= 0) return false
  if (!Number.isSafeInteger(value.width) || value.width <= 0) return false
  if (!Number.isSafeInteger(value.height) || value.height <= 0) return false
  if (value.name !== undefined && typeof value.name !== 'string') return false
  if (value.originalDimensions !== undefined) {
    const dimensions = value.originalDimensions
    if (dimensions === null || typeof dimensions !== 'object' || Array.isArray(dimensions)) return false
    if (!Number.isSafeInteger(dimensions.width) || dimensions.width <= 0) return false
    if (!Number.isSafeInteger(dimensions.height) || dimensions.height <= 0) return false
  }
  return true
}

/**
 * Decode one canonical base64 image upload without whole-string regex or a
 * second encoding pass: a length cap and one character scan bound the work, so
 * a multi-megabyte browser upload cannot overflow or balloon the stack.
 * @param encoded - the browser-supplied base64 string.
 * @param maxBytes - the deployment's per-image decoded-byte limit.
 * @returns the decoded bytes.
 * @throws when the value is empty, oversized, non-canonical, or decodes to no bytes.
 */
function decodeBase64Image(encoded, maxBytes) {
  const compact = encoded.trim()
  if (compact.length === 0) throw new Error('image.data is empty')
  const maxEncoded = Math.ceil(maxBytes / 3) * 4 + 4
  if (compact.length > maxEncoded) {
    throw new Error(`图片过大（最大 ${Math.floor(maxBytes / (1024 * 1024))}MB）`)
  }
  if (compact.length % 4 !== 0) throw new Error('image.data is not canonical base64')
  let padding = 0
  for (let index = 0; index < compact.length; index += 1) {
    const code = compact.charCodeAt(index)
    if (code === 61) {
      padding += 1
      if (padding > 2 || index < compact.length - 2) {
        throw new Error('image.data is not canonical base64')
      }
      continue
    }
    const base64Char = (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
      || (code >= 48 && code <= 57) || code === 43 || code === 47
    if (!base64Char) throw new Error('image.data is not canonical base64')
  }
  const buffer = Buffer.from(compact, 'base64')
  const expected = (compact.length / 4) * 3 - padding
  if (buffer.byteLength !== expected || buffer.byteLength === 0) {
    throw new Error('image.data is not canonical base64')
  }
  return new Uint8Array(buffer)
}

/** The display names of one message's images, for fallback markers. */
function imageNames(images) {
  return images.map((image) => image.name ?? 'image').join(', ')
}

/** The text a fallback delivery shows in place of images the recipient cannot take. */
function imageFallbackText(text, images, recipient) {
  const marker = `[image] ${imageNames(images)}（${recipient}模型不支持图片）`
  return text === '' ? marker : `${text}\n\n${marker}`
}

/** Model-facing content for one chat delivery; image-only messages carry no text block. */
function deliveryContent(text, kind, senderName, images) {
  const content = images.map((image) => ({ type: 'image', attachment: image }))
  if (text !== '') content.push({ type: 'text', text: chatDeliveryText(text, kind, senderName) })
  return content
}

/** Normalize the durable single-image field of old rooms into the canonical list. */
function normalizedImagesOf(message) {
  if (Array.isArray(message.images) && message.images.length > 0) return message.images
  if (message.image !== undefined) return [message.image]
  return []
}

/**
 * Read the optional tool image arguments: `image_paths` (1–10) is canonical and
 * `image_path` (one) is its legacy alias. Both together are ambiguous and refused.
 * @param args - the tool arguments.
 * @returns one array of trimmed local paths, empty when no image was requested.
 */
function imagePathsOf(args) {
  const single = args?.image_path
  const multiple = args?.image_paths
  if (single !== undefined && multiple !== undefined) {
    throw new Error('invalid image input: pass either `image_paths` or `image_path`, not both')
  }
  if (multiple !== undefined) {
    if (!Array.isArray(multiple) || multiple.length < 1 || multiple.length > MAX_IMAGES) {
      throw new Error(`invalid image_paths: pass 1 through ${MAX_IMAGES} local image paths`)
    }
    return multiple.map((path) => {
      if (typeof path !== 'string' || path.trim().length === 0) {
        throw new Error('invalid image_paths: every entry must be a non-empty string path')
      }
      return path.trim()
    })
  }
  if (single !== undefined) {
    if (typeof single !== 'string' || single.trim().length === 0) {
      throw new Error('invalid image_path: pass a non-empty path to a png, jpeg, webp, or gif file')
    }
    return [single.trim()]
  }
  return []
}

/**
 * Register the chat room store, the three model-facing tools, the root/child
 * prompt guidance, and the owner-only browser routes.
 * @param ctx - plugin context carrying tools, sessions, agents, subagents, and the prompt registry.
 * @param config - deployment configuration (`notifyRoot`, `maxMessages`).
 */
export function apply(ctx, config = {}) {
  const notifyRootMode =
    config.notifyRoot === 'followup' || config.notifyRoot === 'off' ? config.notifyRoot : 'inject'
  const maxMessages = positiveInteger(config.maxMessages, DEFAULT_MAX_MESSAGES)

  const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const roomsDir = join(dshHome, 'plugin-data', 'dsh-group-chat', 'rooms')

  /**
   * The optional Host attachment store. It is injected through a child plugin
   * so a profile without `attachments` keeps the text chat: every image path
   * then reports {@link IMAGE_UNAVAILABLE} instead of breaking tool loading.
   */
  let imageStore
  ctx.inject(['attachments'], (attachmentCtx) => {
    imageStore = attachmentCtx.attachments
    attachmentCtx.effect(() => () => {
      imageStore = undefined
    }, 'dsh-group-chat: attachment store')
  })

  /** rootSessionId -> messages, oldest first. The process copy is authoritative. */
  const rooms = new Map()
  /** rootSessionId -> pending debounce timer. */
  const roomTimers = new Map()
  /** rootSessionId -> a write is owed for this room. */
  const dirtyRooms = new Set()
  let serial = 0

  /** Absolute sidecar path of one root room. */
  function roomFileOf(rootId) {
    return join(roomsDir, `${encodeURIComponent(rootId)}.json`)
  }

  /** One stored message must be a plain object with the durable fields present. */
  function isValidStoredMessage(message) {
    return message !== null && typeof message === 'object' && !Array.isArray(message)
      && typeof message.id === 'string' && message.id.length > 0
      && typeof message.time === 'number' && Number.isFinite(message.time)
      && typeof message.from === 'string'
      && typeof message.fromName === 'string'
      && typeof message.text === 'string'
      && (message.to === undefined || message.to === null || typeof message.to === 'string')
      && (message.toName === undefined || typeof message.toName === 'string')
      && (message.delivery === undefined || typeof message.delivery === 'string')
      && (message.image === undefined || isValidImageRef(message.image))
      && (message.images === undefined || (Array.isArray(message.images)
        && message.images.length > 0 && message.images.length <= MAX_IMAGES
        && message.images.every(isValidImageRef)))
  }

  function isValidRoomPayload(payload) {
    return payload !== null && typeof payload === 'object' && !Array.isArray(payload)
      && payload.version === ROOM_FILE_VERSION
      && typeof payload.savedAt === 'number' && Number.isFinite(payload.savedAt)
      && Array.isArray(payload.messages)
      && payload.messages.every(isValidStoredMessage)
  }

  /** Move an unreadable room aside so the plugin starts from an empty room. */
  function quarantineRoom(file) {
    const target = `${file}.corrupt-${Date.now()}`
    try {
      renameSync(file, target)
    } catch (error) {
      console.error(`[dsh-group-chat] cannot quarantine room ${file}: ${reasonOf(error)}`)
    }
  }

  /** Load one room; unreadable or malformed state becomes an empty room. */
  function loadRoom(rootId) {
    const file = roomFileOf(rootId)
    let raw
    try {
      raw = readFileSync(file, 'utf8')
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        console.error(`[dsh-group-chat] cannot read room ${file}: ${reasonOf(error)}`)
        quarantineRoom(file)
      }
      return []
    }
    try {
      const payload = JSON.parse(raw)
      if (!isValidRoomPayload(payload)) throw new Error('invalid room file structure')
      return payload.messages.slice(-maxMessages).map((message) => {
        // File format version 1 predates multi-image messages: a legacy
        // `image` field is promoted to the canonical `images` list on load,
        // and only `images` is ever written back.
        const images = normalizedImagesOf(message)
        return {
          id: message.id,
          time: message.time,
          from: message.from,
          fromName: message.fromName,
          text: message.text,
          to: message.to ?? null,
          toName: message.toName,
          // The Host restarted (or crashed) before the delivery result was known;
          // a pending marker would otherwise stick forever.
          delivery: message.delivery === 'pending' ? 'recorded' : (message.delivery ?? 'recorded'),
          ...(images.length === 0 ? {} : { images }),
        }
      })
    } catch (error) {
      console.error(`[dsh-group-chat] ignoring corrupt room ${file}: ${reasonOf(error)}`)
      quarantineRoom(file)
      return []
    }
  }

  /** The live (mutable) message list of one root room, loaded on first access. */
  function roomOf(rootId) {
    let room = rooms.get(rootId)
    if (room === undefined) {
      room = loadRoom(rootId)
      rooms.set(rootId, room)
    }
    return room
  }

  /** Append one message and keep the room inside its retention bound. */
  function appendMessage(rootId, entry) {
    const room = roomOf(rootId)
    serial += 1
    const message = {
      id: `chat-${Date.now().toString(36)}-${serial.toString(36)}`,
      time: Date.now(),
      to: null,
      toName: undefined,
      delivery: 'recorded',
      ...entry,
    }
    room.push(message)
    if (room.length > maxMessages) room.splice(0, room.length - maxMessages)
    markDirty(rootId)
    return message
  }

  /** Persist one room now; a write failure may never affect chat behavior. */
  function writeRoom(rootId) {
    dirtyRooms.delete(rootId)
    const room = rooms.get(rootId)
    if (room === undefined) return
    const file = roomFileOf(rootId)
    const temp = `${file}.${randomUUID()}.tmp`
    try {
      mkdirSync(roomsDir, { recursive: true, mode: 0o700 })
      writeFileSync(temp, JSON.stringify({
        version: ROOM_FILE_VERSION,
        savedAt: Date.now(),
        messages: room.slice(-maxMessages),
      }), { encoding: 'utf8', mode: 0o600 })
      renameSync(temp, file)
    } catch (error) {
      console.error(`[dsh-group-chat] cannot persist room ${rootId}: ${reasonOf(error)}`)
      try {
        unlinkSync(temp)
      } catch {
        // The temp file was never created (or is already gone); nothing to clean.
      }
    }
  }

  /** Coalesce appends into one write 250 ms after the last one. */
  function markDirty(rootId) {
    dirtyRooms.add(rootId)
    if (roomTimers.has(rootId)) return
    roomTimers.set(rootId, setTimeout(() => {
      roomTimers.delete(rootId)
      writeRoom(rootId)
    }, SAVE_DEBOUNCE_MS))
  }

  /** Write every owed room synchronously, for plugin disposal. */
  function flushRooms() {
    for (const timer of roomTimers.values()) clearTimeout(timer)
    roomTimers.clear()
    for (const rootId of [...dirtyRooms]) writeRoom(rootId)
  }

  ctx.effect(() => () => flushRooms(), 'dsh-group-chat: flush rooms')

  /** A plain copy safe to serialize to the browser. */
  function publicMessage(message) {
    const copy = {
      id: message.id,
      time: message.time,
      from: message.from,
      fromName: message.fromName,
      text: message.text,
      delivery: message.delivery,
    }
    if (message.to !== null && message.to !== undefined) copy.to = message.to
    if (message.toName !== undefined) copy.toName = message.toName
    const images = normalizedImagesOf(message)
    if (images.length > 0) {
      copy.images = images
      // Keep the old single-image shape for compatibility with older clients.
      if (images.length === 1) copy.image = images[0]
    }
    return copy
  }

  /** The same copy without the delivery marker, for the tool result schema. */
  function readMessage(message) {
    const copy = {
      id: message.id,
      time: message.time,
      from: message.from,
      fromName: message.fromName,
      text: message.text,
    }
    if (message.to !== null && message.to !== undefined) copy.to = message.to
    if (message.toName !== undefined) copy.toName = message.toName
    const images = normalizedImagesOf(message)
    if (images.length > 0) {
      copy.images = images
      if (images.length === 1) copy.image = images[0]
    }
    return copy
  }

  /** Whether one session is a member created by a subagent tree (never a root). */
  function isSubagentSession(session) {
    return session?.header?.origin === 'subagent'
  }

  /**
   * Walk the live parent chain of a Session to the root that owns its room.
   * When an ancestor is not loaded, the first loaded member anchors the room.
   */
  function rootIdOfSession(session) {
    let current = session
    const seen = new Set()
    while (
      current !== undefined &&
      isSubagentSession(current) &&
      current.header.parentSession !== undefined &&
      !seen.has(current.id)
    ) {
      seen.add(current.id)
      const parent = ctx.sessions.get(current.header.parentSession)
      if (parent === undefined) break
      current = parent
    }
    return current?.id ?? session.id
  }

  /** Root agent lookup plus the model-facing names of one caller. */
  function membersOf(agent) {
    let root
    try {
      root = ctx.subagents.rootOf(agent)
    } catch {
      root = undefined
    }
    const rootId = root?.id ?? rootIdOfSession(agent.session)
    let self = agent.id
    let parent
    try {
      const names = ctx.subagents.namesOf(agent)
      self = names.self
      parent = names.parent
    } catch {
      parent = isSubagentSession(agent.session) ? 'lead' : undefined
    }
    return { root, rootId, self, parent }
  }

  /** The messages one member may read: the root sees the room, a child its own slice. */
  function visibleMessages(rootId, viewerId, isRoot) {
    const room = roomOf(rootId)
    if (isRoot) return room
    return room.filter((message) => message.to === viewerId || message.from === viewerId)
  }

  /** The continuable members of one root, as the chat window and tools address them. */
  async function listChildren(rootId, signal) {
    let entries
    try {
      entries = await ctx.subagents.listDescendants(rootId, signal)
    } catch {
      return []
    }
    return entries
      .filter((entry) => entry.kind === 'child' && entry.mode === 'continuable')
      .map((entry) => ({
        id: entry.id,
        name: entry.path ?? entry.id,
        label: entry.label ?? entry.path ?? entry.id,
        activity: ctx.agents.get(entry.id)?.status === 'running' ? 'running' : 'inactive',
      }))
  }

  /** The current room state the root's window renders. */
  async function stateOf(sessionId, signal) {
    const session = sessionId === undefined ? undefined : ctx.sessions.get(sessionId)
    if (session === undefined) return { isRoot: false, unavailable: true }
    if (isSubagentSession(session)) return { isRoot: false, rootId: rootIdOfSession(session) }
    const children = await listChildren(session.id, signal)
    return {
      isRoot: true,
      rootId: session.id,
      rootLive: ctx.agents.get(session.id) !== undefined,
      children,
      messages: roomOf(session.id).map(publicMessage),
    }
  }

  /** The attachment store, or a clear caller-facing refusal when images are off. */
  function requireImageStore() {
    if (imageStore === undefined) throw new Error(IMAGE_UNAVAILABLE)
    return imageStore
  }

  /** Validate one image and persist it; the service verifies format, size, and pixels. */
  async function storeImageBytes(store, data, mediaType, name) {
    const input = name === undefined ? { data, mediaType } : { data, mediaType, name }
    await store.validateImage(input)
    return store.saveImage(input)
  }

  /**
   * Read one local image file and persist it through the attachment service.
   * The declared type comes from the file's magic bytes, never its extension,
   * so a renamed BMP or a text file is refused before any room write.
   * @param imagePath - absolute path or a path relative to the calling agent's working directory.
   * @param agent - the calling agent, used for its Session working directory.
   */
  async function storeImageFromPath(imagePath, agent) {
    const store = requireImageStore()
    const trimmed = imagePath.trim()
    const cwd = agent?.session?.header?.cwd
    const resolved = isAbsolute(trimmed) ? trimmed : join(cwd ?? process.cwd(), trimmed)
    let data
    try {
      data = new Uint8Array(readFileSync(resolved))
    } catch (error) {
      throw new Error(`cannot read image file ${JSON.stringify(resolved)}: ${reasonOf(error)}`)
    }
    const mediaType = imageMediaTypeOf(data, `image file ${JSON.stringify(resolved)}`)
    try {
      return await storeImageBytes(store, data, mediaType, basename(resolved))
    } catch (error) {
      throw new Error(`cannot attach image file ${JSON.stringify(resolved)}: ${reasonOf(error)}`)
    }
  }

  /**
   * Read and persist every requested local image, in order. Any failure throws
   * before the room is written, so a partly prepared batch leaves no message.
   * @param imagePaths - absolute paths or paths relative to the agent's working directory.
   * @param agent - the calling agent, used for its Session working directory.
   * @returns durable references in input order.
   */
  async function storeImagesFromPaths(imagePaths, agent) {
    requireImageStore()
    const images = []
    for (let index = 0; index < imagePaths.length; index += 1) {
      try {
        images.push(await storeImageFromPath(imagePaths[index], agent))
      } catch (error) {
        throw new Error(`image ${index + 1} of ${imagePaths.length}: ${reasonOf(error)}`)
      }
    }
    return images
  }

  /** The model-facing root notification for one chat message, images included when possible. */
  function rootNoticeContent(senderName, text, images, imageFallback) {
    const content = imageFallback
      ? []
      : images.map((image) => ({ type: 'image', attachment: image }))
    const marker = images.length === 0 ? '' : `[image] ${imageNames(images)}`
    let body
    if (imageFallback) body = `${text}${text === '' ? '' : '\n\n'}${marker}（根代理模型不支持图片）`
    else body = text === '' ? marker : text
    content.push({ type: 'text', text: `${CHAT_MARK} ${senderName} → lead: ${body}` })
    return content
  }

  /**
   * Deliver one message from the human's window to exactly one child: through
   * the live root when it exists, otherwise directly to a live target. When the
   * image blocks are refused, the text fallback names every image and still
   * reaches the recipient with `imageDelivered: false`.
   * @returns whether the child's inbox accepted the message, and whether its images did.
   */
  async function deliverFromRoot(rootId, targetId, text, images, signal) {
    const content = deliveryContent(text, 'human', undefined, images)
    const fallback = images.length === 0
      ? undefined
      : [{ type: 'text', text: chatDeliveryText(imageFallbackText(text, images, '收件人'), 'human') }]
    const deliver = async (blocks) => {
      const root = ctx.agents.get(rootId)
      if (root !== undefined) {
        await ctx.subagents.sendMessage(root, targetId, blocks, { signal })
        return true
      }
      const target = ctx.agents.get(targetId)
      if (target === undefined) return false
      target.followup(
        userMessage(blocks, {
          kind: 'agent-message',
          form: 'relay',
          senderSessionId: rootId,
        }),
      )
      return true
    }
    try {
      const delivered = await deliver(content)
      return { delivered, imageDelivered: images.length > 0 && delivered }
    } catch (error) {
      if (images.length === 0) throw error
      const delivered = await deliver(fallback)
      return { delivered, imageDelivered: false }
    }
  }

  /**
   * Notify the root agent of a message addressed to it: injected context by
   * default so child chatter does not start unsolicited root turns. Images are
   * injected as blocks; a refusal retries the notice as plain text.
   * @returns whether the notice reached the root's inbox, and whether its images did.
   */
  function notifyRoot(root, senderSessionId, senderName, text, images) {
    if (root === undefined || notifyRootMode === 'off') {
      return { delivered: false, imageDelivered: false }
    }
    const notify = (content) => {
      const notice = userMessage(content, { kind: 'agent-message', form: 'relay', senderSessionId })
      if (notifyRootMode === 'followup') root.followup(notice)
      else root.inject(notice)
    }
    try {
      notify(rootNoticeContent(senderName, text, images, false))
      return { delivered: true, imageDelivered: images.length > 0 }
    } catch {
      if (images.length === 0) return { delivered: false, imageDelivered: false }
      try {
        notify(rootNoticeContent(senderName, text, images, true))
        return { delivered: true, imageDelivered: false }
      } catch {
        return { delivered: false, imageDelivered: false }
      }
    }
  }

  /** The image ids a tool result reports, with the legacy single-id alias. */
  function imageOutputFields(images) {
    if (images.length === 0) return {}
    return {
      imageIds: images.map((image) => image.attachmentId),
      ...(images.length === 1 ? { imageId: images[0].attachmentId } : {}),
    }
  }

  // ---------------------------------------------------------------------------
  // Model-facing tools. Definitions are plain records because a linked local
  // bundle cannot import the Harness helper packages; every model-facing
  // argument is still validated in `execute`.
  // ---------------------------------------------------------------------------

  const chatPost = {
    name: 'chat_post',
    description:
      "Post a message into the root agent's group-chat window. It is addressed to the root (the human operator sees it too), never broadcast, and other subagents never receive it. To reach a sibling or any other member, use chat_send with that member's name. Report your task result through your normal answer instead.",
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        message: {
          type: 'string',
          description: 'The message to post to the root. Required unless images are provided with `image_paths`/`image_path`. Keep it concise; the root reads it out of band.',
        },
        image_paths: {
          type: 'array',
          items: { type: 'string' },
          description: `Optional ${MAX_IMAGES} or fewer local png, jpeg, webp, or gif files to post with the message: absolute paths, or paths relative to your working directory. The text may be empty when images are attached.`,
        },
        image_path: {
          type: 'string',
          description: 'Legacy alias for a single image; cannot be combined with `image_paths`.',
        },
      },
    },
    isConcurrencySafe: () => false,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          messageId: { type: 'string' },
          delivered: { type: 'boolean' },
          imageId: { type: 'string' },
          imageIds: { type: 'array', items: { type: 'string' } },
          imageDelivered: { type: 'boolean' },
        },
        required: ['messageId', 'delivered'],
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: `message posted to the root chat window (${value.messageId})${value.delivered ? '' : '; recorded, the root agent was not notified'}`,
        },
      ],
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (agent === undefined) throw new Error('chat_post requires a calling agent')
      const text = typeof args?.message === 'string' ? args.message.trim() : ''
      const paths = imagePathsOf(args)
      if (text.length === 0 && paths.length === 0) {
        throw new Error('invalid chat message: `message` must be a non-empty string unless images are attached')
      }
      if (text.length > MAX_TEXT) throw new Error(`invalid chat message: at most ${MAX_TEXT} characters`)
      if (paths.length > 0 && imageStore === undefined) throw new Error(IMAGE_UNAVAILABLE)
      const { root, rootId, self, parent } = membersOf(agent)
      if (parent === undefined) {
        throw new Error(
          'chat_post is for subagents. As the root agent, use chat_send({ agent, message }) with one explicit target: the chat has no broadcast.',
        )
      }
      // The room is keyed by the tree root. When that root Agent is gone and
      // its Session is gone too, `rootIdOfSession` can only stop at a subagent,
      // so writing would strand the message in a room no root window reads.
      // Fail closed instead; a root Session that is merely loaded without its
      // Agent is a true anchor and stays a valid recorded-only write.
      if (root === undefined && isSubagentSession(ctx.sessions.get(rootId))) {
        throw new Error('the session tree root is not loaded; retry after it resumes')
      }
      const images = paths.length === 0 ? [] : await storeImagesFromPaths(paths, agent)
      const notified = notifyRoot(root, agent.id, self, text, images)
      const message = appendMessage(rootId, {
        from: agent.id,
        fromName: self,
        to: rootId,
        toName: 'lead',
        text,
        ...(images.length === 0 ? {} : { images }),
        delivery: notified.delivered ? 'delivered' : 'recorded',
      })
      return {
        messageId: message.id,
        delivered: notified.delivered,
        ...imageOutputFields(images),
        ...(images.length === 0 ? {} : { imageDelivered: notified.imageDelivered }),
      }
    },
  }

  const chatSend = {
    name: 'chat_send',
    description:
      'Message exactly one other member of your session tree: the root (`lead`), a sibling, or a descendant. The chat never broadcasts, so a message without a named target is impossible. A working member receives it at its next step; an idle one starts a turn with it. Every directed message is recorded in the root session\'s chat window.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        agent: {
          type: 'string',
          description:
            'The name of exactly one member of your tree, as shown by list_agents: `lead`, a sibling such as `reviewer`, or a descendant such as `reviewer/checker`. Never a list or a group name.',
        },
        message: {
          type: 'string',
          description: 'The message to deliver to that member. Required unless images are provided with `image_paths`/`image_path`.',
        },
        image_paths: {
          type: 'array',
          items: { type: 'string' },
          description: `Optional ${MAX_IMAGES} or fewer local png, jpeg, webp, or gif files to deliver with the message: absolute paths, or paths relative to your working directory. The text may be empty when images are attached.`,
        },
        image_path: {
          type: 'string',
          description: 'Legacy alias for a single image; cannot be combined with `image_paths`.',
        },
      },
      required: ['agent'],
    },
    isConcurrencySafe: () => false,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          messageId: { type: 'string' },
          target: { type: 'string' },
          delivered: { type: 'boolean' },
          imageId: { type: 'string' },
          imageIds: { type: 'array', items: { type: 'string' } },
          imageDelivered: { type: 'boolean' },
        },
        required: ['messageId', 'target', 'delivered'],
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: `chat message delivered to ${value.target}${value.delivered ? '' : ' (recorded only)'}`,
        },
      ],
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (agent === undefined) throw new Error('chat_send requires a calling agent')
      const text = typeof args?.message === 'string' ? args.message.trim() : ''
      const paths = imagePathsOf(args)
      if (text.length === 0 && paths.length === 0) {
        throw new Error('invalid chat message: `message` must be a non-empty string unless images are attached')
      }
      if (text.length > MAX_TEXT) throw new Error(`invalid chat message: at most ${MAX_TEXT} characters`)
      if (typeof args.agent !== 'string' || args.agent.trim().length === 0) {
        throw new Error('invalid chat target: `agent` must name exactly one member')
      }
      if (paths.length > 0 && imageStore === undefined) throw new Error(IMAGE_UNAVAILABLE)
      const { root, rootId, self } = membersOf(agent)
      const targetId = await ctx.subagents.resolveName(agent, args.agent, exec.signal)
      if (targetId === agent.id) throw new Error('chat_send cannot target the sender itself')
      const isLead = targetId === rootId
      let targetName = 'lead'
      if (!isLead) {
        const members = await listChildren(rootId, exec.signal)
        const target = members.find((member) => member.id === targetId)
        if (target === undefined) {
          throw new Error(`chat target ${JSON.stringify(args.agent)} is not a member of this session tree`)
        }
        targetName = target.name
      }
      const images = paths.length === 0 ? [] : await storeImagesFromPaths(paths, agent)
      const message = appendMessage(rootId, {
        from: agent.id,
        fromName: self,
        to: targetId,
        toName: targetName,
        text,
        ...(images.length === 0 ? {} : { images }),
        delivery: 'pending',
      })
      const imageFields = imageOutputFields(images)
      try {
        if (isLead) {
          const notified = notifyRoot(root, agent.id, self, text, images)
          message.delivery = notified.delivered ? 'delivered' : 'recorded'
          return {
            messageId: message.id,
            target: 'lead',
            delivered: notified.delivered,
            ...imageFields,
            ...(images.length === 0 ? {} : { imageDelivered: notified.imageDelivered }),
          }
        }
        const kind = agent.id === root?.id ? 'root' : 'peer'
        try {
          await ctx.subagents.sendMessage(
            agent,
            targetId,
            deliveryContent(text, kind, self, images),
            { signal: exec.signal },
          )
          message.delivery = 'delivered'
        } catch (error) {
          // The recipient's model may not accept images. The room keeps every
          // image; the recipient still gets the text, naming each image that
          // could not be delivered.
          if (images.length === 0) throw error
          await ctx.subagents.sendMessage(
            agent,
            targetId,
            [{ type: 'text', text: chatDeliveryText(imageFallbackText(text, images, '收件人'), kind, self) }],
            { signal: exec.signal },
          )
          message.delivery = 'delivered'
          return {
            messageId: message.id,
            target: targetName,
            delivered: true,
            ...imageFields,
            imageDelivered: false,
          }
        }
      } catch (error) {
        message.delivery = 'failed'
        throw new Error(`chat message was recorded but delivery failed: ${reasonOf(error)}`)
      }
      return {
        messageId: message.id,
        target: targetName,
        delivered: true,
        ...imageFields,
        ...(images.length === 0 ? {} : { imageDelivered: true }),
      }
    },
  }

  const chatRead = {
    name: 'chat_read',
    description:
      "Read the group chat from your point of view. The root agent sees every message, including what each subagent posted; a subagent sees only the messages addressed to it plus its own posts. Other subagents' messages are never visible to a subagent.",
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        limit: {
          type: 'integer',
          description: `Maximum number of newest messages to return (default ${DEFAULT_READ}, at most 200).`,
        },
      },
    },
    isConcurrencySafe: () => true,
    output: {
      schema: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string' },
            from: { type: 'string' },
            fromName: { type: 'string' },
            to: { type: 'string' },
            toName: { type: 'string' },
            text: { type: 'string' },
            time: { type: 'integer' },
            images: { type: 'array', items: IMAGE_REF_SCHEMA },
            image: IMAGE_REF_SCHEMA,
          },
          required: ['id', 'from', 'fromName', 'text', 'time'],
        },
      },
      render: (_args, messages) => [
        {
          type: 'text',
          text:
            messages.length === 0
              ? 'the group chat has no messages visible to you'
              : messages
                  .map((message) => {
                    const images = Array.isArray(message.images)
                      ? message.images
                      : (message.image === undefined ? [] : [message.image])
                    const prefix = images
                      .map((image) => `[image: ${image.name ?? 'image'}] `)
                      .join('')
                    const body = `${prefix}${message.text}`
                    return message.to === undefined
                      ? `[${message.fromName} → root] ${body}`
                      : `[${message.fromName} → ${message.toName ?? message.to}] ${body}`
                  })
                  .join('\n'),
        },
      ],
    },
    execute(args, exec) {
      const agent = exec.agent
      if (agent === undefined) throw new Error('chat_read requires a calling agent')
      const rawLimit = args?.limit
      const limit = rawLimit === undefined ? DEFAULT_READ : rawLimit
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
        throw new Error('invalid limit: pass an integer from 1 through 200')
      }
      const { rootId, parent } = membersOf(agent)
      const visible = visibleMessages(rootId, agent.id, parent === undefined)
      return Promise.resolve(visible.slice(-limit).map(readMessage))
    },
  }

  /** chat_post is the root-window shortcut, so only a subagent gets it. */
  const onChild = (context) =>
    context?.agent !== undefined && isSubagentSession(context.agent.session)

  ctx.tools.register(chatPost, { when: onChild })
  ctx.tools.register(chatSend)
  ctx.tools.register(chatRead)

  ctx.systemPrompt.section({
    name: 'dsh-group-chat:policy',
    order: ctx.systemPrompt.getSectionOrder('TOOL_SUBAGENT'),
    text: (context) => {
      if (context?.agent === undefined) return ''
      return isSubagentSession(context.agent.session) ? CHILD_GUIDANCE : ROOT_GUIDANCE
    },
  })

  // ---------------------------------------------------------------------------
  // Browser routes: the root session's chat window reads and posts here.
  // Exact `/api` routes admit owner Peers only, so this needs no extra policy.
  // ---------------------------------------------------------------------------

  ctx.inject(['connection'], (connectionCtx) => {
    connectionCtx.effect(
      () =>
        connectionCtx.connection.fetch.register({
          path: STATE_PATH,
          methods: ['GET'],
          requestBody: 'buffered',
          fetch: async (request) => {
            const sessionId = new URL(request.url).searchParams.get('sessionId') ?? undefined
            if (sessionId === undefined) return json({ error: 'sessionId is required' }, 400)
            try {
              return json(await stateOf(sessionId, request.signal))
            } catch (error) {
              return json({ error: reasonOf(error) }, 500)
            }
          },
        }),
      'dsh-group-chat: state route',
    )

    connectionCtx.effect(
      () =>
        connectionCtx.connection.fetch.register({
          path: SEND_PATH,
          methods: ['POST'],
          requestBody: 'buffered',
          fetch: async (request) => {
            let body
            try {
              body = await request.json()
            } catch {
              return json({ error: 'the request body is not JSON' }, 400)
            }
            if (typeof body !== 'object' || body === null || Array.isArray(body)) {
              return json({ error: 'the request body must be a JSON object' }, 400)
            }
            const { sessionId, targetId, text, image, images } = body
            if (typeof sessionId !== 'string' || typeof targetId !== 'string'
              || (text !== undefined && typeof text !== 'string')) {
              return json({ error: 'sessionId and targetId are required strings; `images` is an optional array' }, 400)
            }
            if (image !== undefined && image !== null && images !== undefined && images !== null) {
              return json({ error: 'pass either `images` or `image`, not both' }, 400)
            }
            const rawUploads = images !== undefined && images !== null
              ? images
              : (image !== undefined && image !== null ? [image] : [])
            if (!Array.isArray(rawUploads)) return json({ error: '`images` must be an array' }, 400)
            if (rawUploads.length > MAX_IMAGES) {
              return json({ error: `a message may carry at most ${MAX_IMAGES} images` }, 400)
            }
            const trimmed = typeof text === 'string' ? text.trim() : ''
            if (trimmed.length === 0 && rawUploads.length === 0) {
              return json({ error: 'the message is empty' }, 400)
            }
            if (trimmed.length > MAX_TEXT) {
              return json({ error: `the message exceeds ${MAX_TEXT} characters` }, 400)
            }
            const uploads = []
            for (let index = 0; index < rawUploads.length; index += 1) {
              const upload = rawUploads[index]
              const label = `image ${index + 1}`
              if (upload === null || typeof upload !== 'object' || Array.isArray(upload)) {
                return json({ error: `${label} must be an object with base64 \`data\` and a \`mediaType\`` }, 400)
              }
              if (typeof upload.data !== 'string' || upload.data.length === 0) {
                return json({ error: `${label}.data must be a non-empty base64 string` }, 400)
              }
              if (!IMAGE_MEDIA_TYPES.includes(upload.mediaType)) {
                return json({ error: `${label} has an unsupported mediaType; ${IMAGE_FORMAT_HINT}` }, 400)
              }
              if (upload.name !== undefined && typeof upload.name !== 'string') {
                return json({ error: `${label}.name must be a string when present` }, 400)
              }
              uploads.push({
                data: upload.data,
                mediaType: upload.mediaType,
                ...(typeof upload.name === 'string' && upload.name.trim() !== '' ? { name: upload.name.trim() } : {}),
              })
            }
            const store = imageStore
            if (uploads.length > 0 && store === undefined) {
              return json({ error: IMAGE_UNAVAILABLE }, 503)
            }
            const session = ctx.sessions.get(sessionId)
            if (session === undefined) return json({ error: 'session not found' }, 404)
            if (isSubagentSession(session)) {
              return json({ error: 'the group chat belongs to a root session' }, 400)
            }
            const children = await listChildren(session.id, request.signal)
            const target = children.find((child) => child.id === targetId)
            if (target === undefined) {
              return json({ error: 'the target is not a subagent of this session' }, 400)
            }
            // Decode and check the whole batch before persisting any member, so
            // an over-budget or mismatched upload writes nothing.
            const decoded = []
            try {
              let totalBytes = 0
              for (let index = 0; index < uploads.length; index += 1) {
                const upload = uploads[index]
                const data = decodeBase64Image(upload.data, store.imageLimits.maxImageBytes)
                const mediaType = imageMediaTypeOf(data, `image ${index + 1}`)
                if (mediaType !== upload.mediaType) {
                  throw new Error(`image ${index + 1}: mediaType ${upload.mediaType} does not match the decoded ${mediaType} bytes`)
                }
                totalBytes += data.byteLength
                if (totalBytes > store.imageLimits.maxMessageImageBytes) {
                  throw new Error('图片总大小超出限制')
                }
                decoded.push({ data, mediaType, name: upload.name })
              }
            } catch (error) {
              return json({ error: reasonOf(error) }, 400)
            }
            const imageRefs = []
            try {
              for (const entry of decoded) {
                imageRefs.push(await storeImageBytes(store, entry.data, entry.mediaType, entry.name))
              }
            } catch (error) {
              return json({ error: reasonOf(error) }, 400)
            }
            const message = appendMessage(session.id, {
              from: 'human',
              fromName: 'human',
              to: target.id,
              toName: target.name,
              text: trimmed,
              ...(imageRefs.length === 0 ? {} : { images: imageRefs }),
              delivery: 'pending',
            })
            try {
              const delivery = await deliverFromRoot(session.id, target.id, trimmed, imageRefs, request.signal)
              message.delivery = delivery.delivered ? 'delivered' : 'recorded'
              return json({
                ok: true,
                message: publicMessage(message),
                delivered: delivery.delivered,
                ...imageOutputFields(imageRefs),
                ...(imageRefs.length === 0 ? {} : { imageDelivered: delivery.imageDelivered }),
              })
            } catch (error) {
              message.delivery = 'failed'
              return json(
                { ok: false, error: reasonOf(error), message: publicMessage(message) },
                502,
              )
            }
          },
        }),
      'dsh-group-chat: send route',
    )

    connectionCtx.effect(
      () =>
        connectionCtx.connection.fetch.register({
          path: IMAGE_PATH,
          methods: ['GET'],
          requestBody: 'buffered',
          fetch: async (request) => {
            const params = new URL(request.url).searchParams
            const rootId = params.get('rootId')
            const attachmentId = params.get('id')
            if (rootId === null || rootId === '' || attachmentId === null || attachmentId === '') {
              return json({ error: 'rootId and id are required' }, 400)
            }
            const store = imageStore
            if (store === undefined) return json({ error: IMAGE_UNAVAILABLE }, 503)
            // Only an image referenced by this room may be served, so the route
            // can never be used as a general attachment reader.
            let ref
            for (const entry of roomOf(rootId)) {
              const found = normalizedImagesOf(entry).find((image) => image.attachmentId === attachmentId)
              if (found !== undefined) {
                ref = found
                break
              }
            }
            if (ref === undefined) return json({ error: 'image not found' }, 404)
            try {
              const stored = await store.readImage(ref, request.signal)
              return new Response(stored.data, {
                status: 200,
                headers: {
                  // Content-addressed bytes never change, so the browser may
                  // cache them, but only in this private profile's browser.
                  'content-type': stored.ref.mediaType,
                  'content-length': String(stored.data.byteLength),
                  'cache-control': 'private, max-age=31536000, immutable',
                },
              })
            } catch (error) {
              const code = error?.code
              const status = code === 'ATTACHMENT_READ_FAILED' ? 500 : 404
              return json({ error: `cannot read image: ${reasonOf(error)}` }, status)
            }
          },
        }),
      'dsh-group-chat: image route',
    )
  })
}
