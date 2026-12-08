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
 * @module @local/dsh-group-chat
 */

import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'dsh-group-chat'

/** Every capability the tools and routes need; a profile without them stays untouched. */
export const inject = ['tools', 'subagents', 'agents', 'sessions', 'systemPrompt']

const STATE_PATH = '/api/session-chat.state'
const SEND_PATH = '/api/session-chat.send'
const MAX_TEXT = 8000
const DEFAULT_READ = 50
const DEFAULT_MAX_MESSAGES = 500

/** The sidecar payload schema version, plus the debounce after the last append. */
const ROOM_FILE_VERSION = 1
const SAVE_DEBOUNCE_MS = 250

const ROOT_GUIDANCE = [
  'You share a group chat with the subagents of your session.',
  '`chat_send({ agent, message })` delivers one message to exactly one member you name (`reviewer`, `reviewer/checker`, or `lead`); the chat never broadcasts, so a message without a target is impossible.',
  'Subagents may message each other directly, also one named target at a time. You can read every directed message with `chat_read({ limit? })`, and their posts reach you as context at your next step.',
  'Other subtrees and unrelated Sessions never receive these messages; only the members of your tree do.',
].join('\n')

const CHILD_GUIDANCE = [
  'You are a member of a directed group chat: you can message any other member of your tree, one at a time.',
  '`chat_send({ agent, message })` messages one member by name (`lead` for the root, a sibling such as `reviewer`, or a descendant). It never broadcasts.',
  '`chat_post({ message })` is the shortcut that posts into the root agent\'s chat window; only the root agent and the human operator see it.',
  '`chat_read({ limit? })` lists the messages addressed to you plus your own. Messages between other members are not visible to you.',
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

/**
 * Register the chat room store, the three model-facing tools, the root/child
 * prompt guidance, and the two owner-only browser routes.
 * @param ctx - plugin context carrying tools, sessions, agents, subagents, and the prompt registry.
 * @param config - deployment configuration (`notifyRoot`, `maxMessages`).
 */
export function apply(ctx, config = {}) {
  const notifyRootMode =
    config.notifyRoot === 'followup' || config.notifyRoot === 'off' ? config.notifyRoot : 'inject'
  const maxMessages = positiveInteger(config.maxMessages, DEFAULT_MAX_MESSAGES)

  const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const roomsDir = join(dshHome, 'plugin-data', 'dsh-group-chat', 'rooms')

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
      return payload.messages.slice(-maxMessages).map((message) => ({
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
      }))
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

  /**
   * Deliver one message from the human's window to exactly one child: through
   * the live root when it exists, otherwise directly to a live target.
   * @returns whether the child's inbox accepted the message.
   */
  async function deliverFromRoot(rootId, targetId, text, signal) {
    const content = [{ type: 'text', text: chatDeliveryText(text, 'human') }]
    const root = ctx.agents.get(rootId)
    if (root !== undefined) {
      await ctx.subagents.sendMessage(root, targetId, content, { signal })
      return true
    }
    const target = ctx.agents.get(targetId)
    if (target === undefined) return false
    target.followup(
      userMessage(content, {
        kind: 'agent-message',
        form: 'relay',
        senderSessionId: rootId,
      }),
    )
    return true
  }

  /**
   * Notify the root agent of a message addressed to it: injected context by
   * default so child chatter does not start unsolicited root turns.
   * @returns whether the message reached the root's inbox.
   */
  function notifyRoot(root, senderSessionId, senderName, text) {
    if (root === undefined) return false
    const notice = userMessage(
      [{ type: 'text', text: `${CHAT_MARK} ${senderName} → lead: ${text}` }],
      { kind: 'agent-message', form: 'relay', senderSessionId },
    )
    try {
      if (notifyRootMode === 'followup') root.followup(notice)
      else if (notifyRootMode === 'inject') root.inject(notice)
      else return false
      return true
    } catch {
      return false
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
          description: 'The message to post to the root. Keep it concise; the root reads it out of band.',
        },
      },
      required: ['message'],
    },
    isConcurrencySafe: () => false,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          messageId: { type: 'string' },
          delivered: { type: 'boolean' },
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
      if (text.length === 0) throw new Error('invalid chat message: `message` must be a non-empty string')
      if (text.length > MAX_TEXT) throw new Error(`invalid chat message: at most ${MAX_TEXT} characters`)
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
      const notified = notifyRoot(root, agent.id, self, text)
      const message = appendMessage(rootId, {
        from: agent.id,
        fromName: self,
        to: rootId,
        toName: 'lead',
        text,
        delivery: notified ? 'delivered' : 'recorded',
      })
      return { messageId: message.id, delivered: notified }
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
          description: 'The message to deliver to that member.',
        },
      },
      required: ['agent', 'message'],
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
      if (text.length === 0) throw new Error('invalid chat message: `message` must be a non-empty string')
      if (text.length > MAX_TEXT) throw new Error(`invalid chat message: at most ${MAX_TEXT} characters`)
      if (typeof args.agent !== 'string' || args.agent.trim().length === 0) {
        throw new Error('invalid chat target: `agent` must name exactly one member')
      }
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
      const message = appendMessage(rootId, {
        from: agent.id,
        fromName: self,
        to: targetId,
        toName: targetName,
        text,
        delivery: 'pending',
      })
      try {
        if (isLead) {
          const delivered = notifyRoot(root, agent.id, self, text)
          message.delivery = delivered ? 'delivered' : 'recorded'
          return { messageId: message.id, target: 'lead', delivered }
        }
        await ctx.subagents.sendMessage(
          agent,
          targetId,
          [{ type: 'text', text: chatDeliveryText(text, agent.id === root?.id ? 'root' : 'peer', self) }],
          { signal: exec.signal },
        )
        message.delivery = 'delivered'
      } catch (error) {
        message.delivery = 'failed'
        throw new Error(`chat message was recorded but delivery failed: ${reasonOf(error)}`)
      }
      return { messageId: message.id, target: targetName, delivered: true }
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
                  .map((message) =>
                    message.to === undefined
                      ? `[${message.fromName} → root] ${message.text}`
                      : `[${message.fromName} → ${message.toName ?? message.to}] ${message.text}`,
                  )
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
            const { sessionId, targetId, text } = body
            if (typeof sessionId !== 'string' || typeof targetId !== 'string' || typeof text !== 'string') {
              return json({ error: 'sessionId, targetId, and text are required strings' }, 400)
            }
            const trimmed = text.trim()
            if (trimmed.length === 0) return json({ error: 'the message is empty' }, 400)
            if (trimmed.length > MAX_TEXT) {
              return json({ error: `the message exceeds ${MAX_TEXT} characters` }, 400)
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
            const message = appendMessage(session.id, {
              from: 'human',
              fromName: 'human',
              to: target.id,
              toName: target.name,
              text: trimmed,
              delivery: 'pending',
            })
            try {
              const delivered = await deliverFromRoot(session.id, target.id, trimmed, request.signal)
              message.delivery = delivered ? 'delivered' : 'recorded'
              return json({ ok: true, message: publicMessage(message), delivered })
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
  })
}
