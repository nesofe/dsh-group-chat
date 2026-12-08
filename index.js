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
 * The room is plugin-owned state: the Session log stays the durable source of
 * truth for the conversation itself, while chat messages live in this store for
 * the lifetime of the Host process (see README.md).
 *
 * @module @local/dsh-group-chat
 */

import { randomUUID } from 'node:crypto'

export const name = 'dsh-group-chat'

/** Every capability the tools and routes need; a profile without them stays untouched. */
export const inject = ['tools', 'subagents', 'agents', 'sessions', 'systemPrompt']

const STATE_PATH = '/api/session-chat.state'
const SEND_PATH = '/api/session-chat.send'
const MAX_TEXT = 8000
const DEFAULT_READ = 50
const DEFAULT_MAX_MESSAGES = 500

const ROOT_GUIDANCE = [
  'You share a group chat with the subagents of your session.',
  '`chat_send({ agent, message })` delivers one message to exactly one subagent you name; the chat never broadcasts, so a message without a target is impossible.',
  '`chat_read({ limit? })` lists the messages your subagents posted; by default they also arrive as context at your next step.',
  "Subagents cannot see each other's chat messages, only the messages you address to them.",
].join('\n')

const CHILD_GUIDANCE = [
  'You can post a message into the group chat of your root agent with `chat_post({ message })`.',
  'Only the root agent sees it (and the human operator of the root session); other subagents never receive it.',
  '`chat_read({ limit? })` lists the messages addressed to you. Do not use the chat to report your task result: return that as your normal answer.',
].join('\n')

/** The hint attached to every message the root's window delivers to a child. */
const CHAT_MARK = '[group chat]'

/**
 * Appended to every chat-delivered message. Without it a subagent answers in
 * its own turn and the human watching the window sees nothing, because only
 * `chat_post` writes into the room.
 */
const REPLAY_HINT =
  'Reply with `chat_post({ message })` so the answer appears in the group chat window; a normal turn answer stays inside your own session.'

/** Name the sender the child should perceive for a chat-delivered message. */
function chatDeliveryText(text, fromHuman) {
  const origin = fromHuman
    ? 'The human operator sent this through the root session group-chat window.'
    : 'This message came through the group chat.'
  return `${text}\n\n${CHAT_MARK} ${origin} ${REPLAY_HINT}`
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
  const notifyRoot =
    config.notifyRoot === 'followup' || config.notifyRoot === 'off' ? config.notifyRoot : 'inject'
  const maxMessages = positiveInteger(config.maxMessages, DEFAULT_MAX_MESSAGES)

  /** rootSessionId -> messages, oldest first. */
  const rooms = new Map()
  let serial = 0

  /** The live (mutable) message list of one root room. */
  function roomOf(rootId) {
    let room = rooms.get(rootId)
    if (room === undefined) {
      room = []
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
    return message
  }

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
   * Deliver one root-authored message to exactly one child: through the live
   * root when it exists, otherwise directly to a live target as a last resort.
   * @returns whether the child's inbox accepted the message.
   */
  async function deliverFromRoot(rootId, targetId, text, signal) {
    const content = [{ type: 'text', text: chatDeliveryText(text, true) }]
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

  // ---------------------------------------------------------------------------
  // Model-facing tools. Definitions are plain records because a linked local
  // bundle cannot import the Harness helper packages; every model-facing
  // argument is still validated in `execute`.
  // ---------------------------------------------------------------------------

  const chatPost = {
    name: 'chat_post',
    description:
      'Post a message into the group chat of your root agent. Only the root agent (and the human operator of the root session) sees it; other subagents never receive it. Use it to report progress, ask the root a question, or raise a concern; report your task result through your normal answer instead.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        message: {
          type: 'string',
          description: 'The message to post. Keep it concise; the root reads it out of band.',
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
          rootNotified: { type: 'boolean' },
        },
        required: ['messageId', 'rootNotified'],
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: `message posted to the root chat window (${value.messageId})${value.rootNotified ? '' : '; the root agent was not notified'}`,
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
      const message = appendMessage(rootId, {
        from: agent.id,
        fromName: self,
        to: null,
        text,
        delivery: 'delivered',
      })
      let rootNotified = false
      if (root !== undefined && notifyRoot !== 'off') {
        const notice = userMessage([{ type: 'text', text: `${CHAT_MARK} ${self} posted: ${text}` }], {
          kind: 'agent-message',
          form: 'relay',
          senderSessionId: agent.id,
        })
        try {
          if (notifyRoot === 'followup') root.followup(notice)
          else root.inject(notice)
          rootNotified = true
        } catch {
          rootNotified = false
        }
      }
      return { messageId: message.id, rootNotified }
    },
  }

  const chatSend = {
    name: 'chat_send',
    description:
      'Send one message from the group chat to exactly one subagent you name. The chat never broadcasts: a message without an explicit target is impossible. A working subagent receives it at its next step; an idle one starts a turn with it. The message also appears in your chat window.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        agent: {
          type: 'string',
          description:
            'The name of one subagent in your tree, as shown by list_agents (for example `reviewer` or `reviewer/checker`).',
        },
        message: {
          type: 'string',
          description: 'The message to deliver to that subagent.',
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
        },
        required: ['messageId', 'target'],
      },
      render: (_args, value) => [{ type: 'text', text: `chat message delivered to ${value.target}` }],
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (agent === undefined) throw new Error('chat_send requires a calling agent')
      const text = typeof args?.message === 'string' ? args.message.trim() : ''
      if (text.length === 0) throw new Error('invalid chat message: `message` must be a non-empty string')
      if (text.length > MAX_TEXT) throw new Error(`invalid chat message: at most ${MAX_TEXT} characters`)
      if (typeof args.agent !== 'string' || args.agent.trim().length === 0) {
        throw new Error('invalid chat target: `agent` must be one subagent name')
      }
      const { rootId, self, parent } = membersOf(agent)
      if (parent !== undefined) {
        throw new Error('chat_send is for the root agent. As a subagent, use chat_post({ message }).')
      }
      const targetId = await ctx.subagents.resolveName(agent, args.agent, exec.signal)
      const children = await listChildren(rootId, exec.signal)
      const target = children.find((child) => child.id === targetId)
      if (target === undefined) {
        throw new Error(`chat target ${JSON.stringify(args.agent)} is not a subagent of this session`)
      }
      const message = appendMessage(rootId, {
        from: agent.id,
        fromName: self,
        to: target.id,
        toName: target.name,
        text,
        delivery: 'pending',
      })
      try {
        await ctx.subagents.sendMessage(
          agent,
          target.id,
          [{ type: 'text', text: chatDeliveryText(text, false) }],
          { signal: exec.signal },
        )
        message.delivery = 'delivered'
      } catch (error) {
        message.delivery = 'failed'
        throw new Error(`chat message was recorded but delivery failed: ${reasonOf(error)}`)
      }
      return { messageId: message.id, target: target.name }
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

  /** A tool is available only to the side of the tree that can use it. */
  const onRoot = (context) =>
    context?.agent !== undefined && !isSubagentSession(context.agent.session)
  const onChild = (context) =>
    context?.agent !== undefined && isSubagentSession(context.agent.session)

  ctx.tools.register(chatPost, { when: onChild })
  ctx.tools.register(chatSend, { when: onRoot })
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
