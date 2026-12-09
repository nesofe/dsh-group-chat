/**
 * Host-side tests for `@local/dsh-group-chat`.
 *
 * The plugin imports no Harness packages, so the whole Host half is drivable
 * from plain Node: `apply()` receives a stub context that records the tool
 * definitions and the two exact Fetch routes, and the tests call the real
 * `execute`/`fetch` functions. No test framework, no dependency, no Host.
 *
 * What this cannot prove (see README "Manual smoke"): real inbox wake
 * semantics, cold subagent resume, browser slot rendering, and that the live
 * subagent service really uses Session ids as Agent ids.
 *
 * Run with `npm test` (Node >= 20; verified on 22.23.5).
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply } from '../index.js'

/** Every harness gets an isolated DSH_HOME under this disposable root. */
const TEST_ROOT = mkdtempSync(join(tmpdir(), 'dsh-group-chat-test-'))
const harnesses = []
let homeSeq = 0
let imageSeq = 0

function roomDirOf(home) {
  return join(home, 'plugin-data', 'dsh-group-chat', 'rooms')
}

function roomFileOf(home, rootId) {
  return join(roomDirOf(home), `${encodeURIComponent(rootId)}.json`)
}

/** Write one temp image file and return its absolute path. */
function imageFile(name, bytes) {
  const directory = join(TEST_ROOT, `images-${++imageSeq}`)
  mkdirSync(directory, { recursive: true })
  const file = join(directory, name)
  writeFileSync(file, bytes)
  return file
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** A 1x1 transparent PNG; its bytes are what the fake attachment store persists. */
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

function codedError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

/** The same magic-byte check the plugin uses, so the stub never accepts a renamed BMP. */
function sniffTestImage(data) {
  if (data.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
    .every((byte, index) => data[index] === byte)) return 'image/png'
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  const ascii = (offset, value) => value.split('').every((ch, index) => data[offset + index] === ch.charCodeAt(0))
  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return 'image/gif'
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp'
  return undefined
}

/**
 * A faithful in-memory stub of the Host `attachments` service: magic-byte
 * validation, content-addressed refs, and read-back. The tests assert bytes,
 * not the service's real decode/normalization (see README "Manual smoke").
 */
function makeAttachmentStore() {
  const objects = new Map()
  const calls = { validate: [], save: [], read: [] }
  let serial = 0
  let readFailure
  const store = {
    imageLimits: {
      maxImageBytes: 50 * 1024 * 1024,
      maxImagesPerMessage: 10,
      maxMessageImageBytes: 200 * 1024 * 1024,
      maxImagePixels: 64_000_000,
      maxImageDimension: 65_535,
      mediaTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
    },
    async validateImage(input) {
      calls.validate.push(input)
      if (!(input.data instanceof Uint8Array) || input.data.byteLength === 0) {
        throw codedError('INVALID_IMAGE', 'Image is empty.')
      }
      const detected = sniffTestImage(input.data)
      if (detected === undefined) throw codedError('INVALID_IMAGE', 'Image bytes are not a supported image.')
      if (detected !== input.mediaType) {
        throw codedError('IMAGE_TYPE_MISMATCH', 'Declared image type does not match its bytes.')
      }
    },
    async saveImage(input) {
      calls.save.push(input)
      serial += 1
      const attachmentId = `sha256:${serial.toString(16).padStart(64, '0')}`
      const ref = {
        attachmentId,
        mediaType: input.mediaType,
        bytes: input.data.byteLength,
        width: 1,
        height: 1,
        ...(input.name === undefined ? {} : { name: input.name }),
      }
      objects.set(attachmentId, { ref, data: Uint8Array.from(input.data) })
      return ref
    },
    async readImage(ref) {
      calls.read.push(ref)
      if (readFailure !== undefined) throw readFailure
      const object = objects.get(ref.attachmentId)
      if (object === undefined) throw codedError('ATTACHMENT_NOT_FOUND', 'Attachment object is missing.')
      return { ref, data: Uint8Array.from(object.data) }
    },
    objects,
    calls,
    drop(attachmentId) {
      objects.delete(attachmentId)
    },
    failRead(error) {
      readFailure = error
    },
  }
  return store
}

after(() => {
  for (const harness of harnesses) harness.dispose()
  delete process.env.DSH_HOME
  rmSync(TEST_ROOT, { recursive: true, force: true })
})

/** One Session header stub, shaped like `@deepseek-ai/dsh-session`'s. */
function session(id, origin, parentSession) {
  return {
    id,
    header: {
      id,
      ...(origin === undefined ? {} : { origin }),
      ...(parentSession === undefined ? {} : { parentSession }),
    },
  }
}

/**
 * Build a fresh plugin instance over one fake subagent tree.
 *
 * Each harness receives its own `DSH_HOME`, so room sidecars from one test can
 * never leak into another; `home` lets a test reuse a previous harness slot to
 * simulate a Host restart. `rootOfOverride` simulates `ctx.subagents.rootOf`
 * throwing (no live runtime owner); `sendMessageImpl` simulates the target
 * inbox rejecting a message; `attachments` installs the optional image store
 * (omitted, the plugin must run with images off and text intact).
 */
function makeHarness({ maxMessages, notifyRoot, rootOfOverride, sendMessageImpl, attachments, home } = {}) {
  const dshHome = home ?? join(TEST_ROOT, `home-${++homeSeq}`)
  mkdirSync(dshHome, { recursive: true })
  process.env.DSH_HOME = dshHome
  const disposers = []
  const tools = new Map()
  const routes = new Map()
  const sections = []
  const sessions = new Map()
  const agents = new Map()
  const inbox = []
  const sends = []

  const root1 = session('root-1')
  const root2 = session('root-2')
  const child1 = session('child-1', 'subagent', 'root-1')
  const child2 = session('child-2', 'subagent', 'root-1')
  const child4 = session('child-4', 'subagent', 'root-1')
  const child5 = session('child-5', 'subagent', 'child-1')
  const child3 = session('child-3', 'subagent', 'root-2')
  for (const s of [root1, root2, child1, child2, child3, child4, child5]) sessions.set(s.id, s)

  for (const s of [root1, root2, child1, child2, child3, child4, child5]) {
    agents.set(s.id, {
      id: s.id,
      session: s,
      status: s.id.startsWith('child') ? 'running' : 'idle',
      inject: (m) => inbox.push({ to: s.id, mode: 'inject', m }),
      followup: (m) => inbox.push({ to: s.id, mode: 'followup', m }),
    })
  }

  const names = new Map([
    ['root-1', { self: 'lead' }],
    ['root-2', { self: 'lead' }],
    ['child-1', { self: 'worker', parent: 'lead' }],
    ['child-2', { self: 'tester', parent: 'lead' }],
    ['child-3', { self: 'worker', parent: 'lead' }],
    ['child-4', { self: 'silent', parent: 'lead' }],
    ['child-5', { self: 'worker/helper', parent: 'worker' }],
  ])
  const paths = new Map([
    ['lead', 'root-1'],
    ['worker', 'child-1'],
    ['tester', 'child-2'],
    ['silent', 'child-4'],
    ['once', 'child-1x'],
    ['worker/helper', 'child-5'],
  ])
  const descendants = new Map([
    ['root-1', [
      { kind: 'child', id: 'child-1', mode: 'continuable', path: 'worker', depth: 1 },
      { kind: 'child', id: 'child-2', mode: 'continuable', path: 'tester', depth: 1 },
      { kind: 'child', id: 'child-4', mode: 'continuable', path: 'silent', depth: 1 },
      { kind: 'child', id: 'child-5', mode: 'continuable', path: 'worker/helper', depth: 2 },
      { kind: 'child', id: 'child-1x', mode: 'one-shot', path: 'once', depth: 1 },
    ]],
    ['root-2', [{ kind: 'child', id: 'child-3', mode: 'continuable', path: 'worker', depth: 1 }]],
  ])

  const resolveRoot = (agent) => {
    let current = agent
    const seen = new Set()
    while (current.session.header.origin === 'subagent') {
      if (seen.has(current.id)) throw new Error('cyclic ancestry')
      seen.add(current.id)
      const parent = agents.get(current.session.header.parentSession)
      if (parent === undefined) throw new Error('agent has no active runtime owner')
      current = parent
    }
    return current
  }

  const ctx = {
    tools: { register(def, opts) { tools.set(def.name, { def, opts }) } },
    systemPrompt: { getSectionOrder: () => 1, section: (s) => sections.push(s) },
    sessions: { get: (id) => sessions.get(id) },
    agents: { get: (id) => agents.get(id) },
    subagents: {
      rootOf(agent) {
        if (rootOfOverride !== undefined) return rootOfOverride(agent, agents)
        return resolveRoot(agent)
      },
      namesOf(agent) {
        const n = names.get(agent.id)
        if (n === undefined) throw new Error('agent has no active runtime owner')
        return n
      },
      async resolveName(agent, name) {
        if (name === 'lead') return resolveRoot(agent).id
        if (paths.has(name)) return paths.get(name)
        return name // single tokens may be Session ids; membership is checked later
      },
      async listDescendants(rootId) {
        return descendants.get(rootId) ?? []
      },
      async sendMessage(sender, targetId, content) {
        sends.push({ sender: sender.id, targetId, content })
        if (sendMessageImpl !== undefined) return sendMessageImpl(sender, targetId, content)
        return 'inbox-1'
      },
    },
    inject(deps, cb) {
      const makeEffect = (fn) => {
        const dispose = fn()
        if (typeof dispose === 'function') disposers.push(dispose)
        return { dispose: async () => {} }
      }
      // Cordis never starts an inject callback whose service is absent.
      if (Array.isArray(deps) && deps.includes('attachments')) {
        if (attachments === undefined) return
        cb({ effect: makeEffect, attachments })
        return
      }
      cb({
        effect: makeEffect,
        connection: {
          fetch: {
            register(route) {
              routes.set(route.path, route)
              return async () => {}
            },
          },
        },
      })
    },
    effect(execute) {
      const dispose = execute()
      if (typeof dispose === 'function') disposers.push(dispose)
      return { dispose: async () => {} }
    },
  }

  apply(ctx, { maxMessages, notifyRoot })

  const stateRoute = routes.get('/api/session-chat.state')
  const sendRoute = routes.get('/api/session-chat.send')
  const imageRoute = routes.get('/api/session-chat.image')

  async function state(id) {
    const response = await stateRoute.fetch(
      new Request(`http://x/api/session-chat.state?sessionId=${encodeURIComponent(id)}`),
    )
    return { status: response.status, body: await response.json() }
  }

  async function post(body) {
    const response = await sendRoute.fetch(new Request('http://x/api/session-chat.send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }))
    return { status: response.status, body: await response.json() }
  }

  async function sendRaw(body) {
    const response = await sendRoute.fetch(new Request('http://x/api/session-chat.send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    }))
    return { status: response.status, body: await response.json() }
  }

  async function read(agent, args = {}) {
    return tools.get('chat_read').def.execute(args, { agent, signal: new AbortController().signal })
  }

  async function image(rootId, attachmentId) {
    const response = await imageRoute.fetch(new Request(
      `http://x/api/session-chat.image?rootId=${encodeURIComponent(rootId)}&id=${encodeURIComponent(attachmentId)}`,
    ))
    return {
      status: response.status,
      contentType: response.headers.get('content-type'),
      cacheControl: response.headers.get('cache-control'),
      bytes: new Uint8Array(await response.arrayBuffer()),
    }
  }

  let disposed = false
  function dispose() {
    if (disposed) return
    disposed = true
    while (disposers.length > 0) {
      const disposer = disposers.pop()
      try {
        disposer()
      } catch (error) {
        console.error('[test harness] disposer failed:', error)
      }
    }
  }

  const harness = {
    tools, routes, sections, sessions, agents, inbox, sends, attachments,
    state, post, sendRaw, read, image, root1, root2, home: dshHome, dispose,
  }
  harnesses.push(harness)
  return harness
}

test('tool exposure: chat_post only for subagent contexts', () => {
  const h = makeHarness()
  const when = h.tools.get('chat_post').opts.when
  assert.equal(when({ agent: h.agents.get('root-1') }), false)
  assert.equal(when({ agent: h.agents.get('child-1') }), true)
  assert.equal(when({ agent: h.agents.get('child-5') }), true) // grandchild
  assert.equal(h.tools.get('chat_send').opts, undefined)
  assert.equal(h.tools.get('chat_read').opts, undefined)
})

test('child chat_post records into the root room and injects the root', async () => {
  const h = makeHarness()
  const result = await h.tools.get('chat_post').def.execute(
    { message: 'hello root' },
    { agent: h.agents.get('child-1'), signal: new AbortController().signal },
  )
  assert.equal(result.delivered, true)
  assert.equal(h.inbox.length, 1)
  assert.equal(h.inbox[0].to, 'root-1')
  assert.equal(h.inbox[0].mode, 'inject')
  assert.match(h.inbox[0].m.content[0].text, /\[group chat\] worker → lead: hello root/)
  const s = await h.state('root-1')
  assert.equal(s.body.isRoot, true)
  assert.equal(s.body.messages.length, 1)
  assert.deepEqual(
    {
      fromName: s.body.messages[0].fromName,
      toName: s.body.messages[0].toName,
      text: s.body.messages[0].text,
      delivery: s.body.messages[0].delivery,
    },
    { fromName: 'worker', toName: 'lead', text: 'hello root', delivery: 'delivered' },
  )
})

test('root chat_post is rejected: the shortcut belongs to subagents', async () => {
  const h = makeHarness()
  await assert.rejects(
    h.tools.get('chat_post').def.execute(
      { message: 'nope' },
      { agent: h.agents.get('root-1'), signal: new AbortController().signal },
    ),
    /chat_post is for subagents/,
  )
  assert.deepEqual((await h.state('root-1')).body.messages, [])
})

test('chat_read projection drops the delivery marker; state keeps it', async () => {
  const h = makeHarness()
  await h.tools.get('chat_post').def.execute(
    { message: 'projected' },
    { agent: h.agents.get('child-1'), signal: new AbortController().signal },
  )
  const childView = await h.read(h.agents.get('child-1'))
  assert.equal(childView.length, 1)
  assert.equal('delivery' in childView[0], false)
  assert.equal((await h.state('root-1')).body.messages[0].delivery, 'delivered')
})

test('visibility: root sees every directed message; a child sees only its own and addressed ones', async () => {
  const h = makeHarness()
  const sig = new AbortController().signal
  const child1 = h.agents.get('child-1')
  const child2 = h.agents.get('child-2')
  const child4 = h.agents.get('child-4')
  const child5 = h.agents.get('child-5')

  await h.tools.get('chat_post').def.execute({ message: 'from worker' }, { agent: child1, signal: sig })
  await h.tools.get('chat_post').def.execute({ message: 'from tester' }, { agent: child2, signal: sig })
  await h.tools.get('chat_send').def.execute({ agent: 'tester', message: 'peer A to B' }, { agent: child1, signal: sig })
  await h.tools.get('chat_post').def.execute({ message: 'from grandchild' }, { agent: child5, signal: sig })

  assert.deepEqual((await h.read(h.agents.get('root-1'))).map((m) => m.text),
    ['from worker', 'from tester', 'peer A to B', 'from grandchild'])
  assert.deepEqual((await h.read(child1)).map((m) => m.text),
    ['from worker', 'peer A to B'])
  assert.deepEqual((await h.read(child2)).map((m) => m.text),
    ['from tester', 'peer A to B'])
  assert.deepEqual((await h.read(child4)).map((m) => m.text), [])
  // Two levels down: the grandchild cannot see its parent's peer message.
  assert.deepEqual((await h.read(child5)).map((m) => m.text), ['from grandchild'])
})

test('child -> lead injects the root without calling subagents.sendMessage', async () => {
  const h = makeHarness()
  const child = h.agents.get('child-1')
  const result = await h.tools.get('chat_send').def.execute(
    { agent: 'lead', message: 'question' },
    { agent: child, signal: new AbortController().signal },
  )
  assert.equal(result.target, 'lead')
  assert.equal(result.delivered, true)
  assert.equal(h.sends.length, 0)
  assert.equal(h.inbox[0].mode, 'inject')
  assert.deepEqual((await h.read(child)).map((m) => [m.fromName, m.toName]),
    [['worker', 'lead']])
})

test('child -> sibling goes through subagents.sendMessage and the root sees it', async () => {
  const h = makeHarness()
  const child = h.agents.get('child-1')
  const result = await h.tools.get('chat_send').def.execute(
    { agent: 'tester', message: 'need input' },
    { agent: child, signal: new AbortController().signal },
  )
  assert.equal(result.target, 'tester')
  assert.equal(h.sends.length, 1)
  assert.deepEqual(
    { sender: h.sends[0].sender, targetId: h.sends[0].targetId },
    { sender: 'child-1', targetId: 'child-2' },
  )
  assert.match(h.sends[0].content[0].text, /Reply with chat_send\(\{ agent: "worker", message \}\)/)
  assert.deepEqual((await h.read(h.agents.get('root-1'))).map((m) => [m.fromName, m.toName]),
    [['worker', 'tester']])
})

test('delivery text snapshots: human, root, and peer each carry their own reply directive', async () => {
  const h = makeHarness()

  // Human window -> child: labelled as the human operator, reply with chat_post.
  assert.equal((await h.post({ sessionId: 'root-1', targetId: 'child-2', text: 'from window' })).status, 200)
  assert.match(h.sends[0].content[0].text, /The human operator sent this through the root session group-chat window\./)
  assert.match(h.sends[0].content[0].text, /Reply with chat_post\(\{ message \}\)/)

  // Root agent -> child: still chat_post per README (the 'root' branch).
  await h.tools.get('chat_send').def.execute(
    { agent: 'worker', message: 'from root' },
    { agent: h.agents.get('root-1'), signal: new AbortController().signal },
  )
  assert.match(h.sends[1].content[0].text, /The root agent sent this through the group chat\./)
  assert.match(h.sends[1].content[0].text, /Reply with chat_post\(\{ message \}\)/)

  // Child -> child: reply to the named sender with chat_send.
  await h.tools.get('chat_send').def.execute(
    { agent: 'tester', message: 'between children' },
    { agent: h.agents.get('child-1'), signal: new AbortController().signal },
  )
  assert.match(h.sends[2].content[0].text, /worker sent this through the group chat\./)
  assert.match(h.sends[2].content[0].text, /Reply with chat_send\(\{ agent: "worker", message \}\)/)
})

test('target guards: self, non-member, forged id, one-shot, empty and oversized text', async () => {
  const h = makeHarness()
  const sig = new AbortController().signal
  const root = h.agents.get('root-1')
  const send = (args, agent = root) => h.tools.get('chat_send').def.execute(args, { agent, signal: sig })

  await assert.rejects(send({ agent: 'lead', message: 'x' }), /cannot target the sender itself/)
  await assert.rejects(send({ agent: 'worker', message: 'x' }, h.agents.get('child-1')), /cannot target the sender itself/)
  await assert.rejects(send({ agent: 'once', message: 'x' }), /not a member of this session tree/)
  await assert.rejects(send({ agent: 'fake-id', message: 'x' }), /not a member of this session tree/)
  await assert.rejects(send({ agent: '', message: 'x' }), /exactly one member/)
  await assert.rejects(send({ agent: 'worker', message: '   ' }), /non-empty/)
  await assert.rejects(send({ agent: 'worker', message: 'x'.repeat(8001) }), /at most 8000/)
  assert.throws(() => h.tools.get('chat_read').def.execute({ limit: '10' }, { agent: root, signal: sig }), /invalid limit/)
  assert.throws(() => h.tools.get('chat_read').def.execute({ limit: 0 }, { agent: root, signal: sig }), /invalid limit/)
  assert.throws(() => h.tools.get('chat_read').def.execute({ limit: 201 }, { agent: root, signal: sig }), /invalid limit/)
  assert.deepEqual((await h.state('root-1')).body.messages, [])
})

test('room retention keeps only the newest maxMessages', async () => {
  const h = makeHarness({ maxMessages: 2 })
  const child = h.agents.get('child-1')
  for (const text of ['one', 'two', 'three']) {
    await h.tools.get('chat_post').def.execute({ message: text }, { agent: child, signal: new AbortController().signal })
  }
  assert.deepEqual((await h.state('root-1')).body.messages.map((m) => m.text), ['two', 'three'])
  assert.deepEqual((await h.read(child)).map((m) => m.text), ['two', 'three'])
})

test('notifyRoot modes: inject, followup, off', async () => {
  const inject = makeHarness()
  const injected = await inject.tools.get('chat_post').def.execute(
    { message: 'wake' }, { agent: inject.agents.get('child-1'), signal: new AbortController().signal },
  )
  assert.equal(injected.delivered, true)
  assert.equal(inject.inbox[0].mode, 'inject')
  assert.equal((await inject.state('root-1')).body.messages[0].delivery, 'delivered')

  const follow = makeHarness({ notifyRoot: 'followup' })
  const followed = await follow.tools.get('chat_post').def.execute(
    { message: 'wake' }, { agent: follow.agents.get('child-1'), signal: new AbortController().signal },
  )
  assert.equal(followed.delivered, true)
  assert.equal(follow.inbox[0].mode, 'followup')

  const off = makeHarness({ notifyRoot: 'off' })
  const quiet = await off.tools.get('chat_post').def.execute(
    { message: 'quiet' }, { agent: off.agents.get('child-1'), signal: new AbortController().signal },
  )
  assert.equal(quiet.delivered, false)
  assert.equal(off.inbox.length, 0)
  assert.equal((await off.state('root-1')).body.messages[0].delivery, 'recorded')
})

test('root inbox rejection records the message as recorded instead of delivered', async () => {
  const h = makeHarness()
  h.agents.get('root-1').inject = () => { throw new Error('root inbox closed') }
  h.agents.get('root-1').followup = () => { throw new Error('root inbox closed') }

  const posted = await h.tools.get('chat_post').def.execute(
    { message: 'no root' }, { agent: h.agents.get('child-1'), signal: new AbortController().signal },
  )
  assert.equal(posted.delivered, false)

  const sent = await h.tools.get('chat_send').def.execute(
    { agent: 'lead', message: 'also no root' },
    { agent: h.agents.get('child-1'), signal: new AbortController().signal },
  )
  assert.equal(sent.delivered, false)
  assert.deepEqual((await h.state('root-1')).body.messages.map((m) => m.delivery),
    ['recorded', 'recorded'])
})

test('send route delivers through the live root agent and trims the text', async () => {
  const h = makeHarness()
  const ok = await h.post({ sessionId: 'root-1', targetId: 'child-2', text: ' hi ' })
  assert.equal(ok.status, 200)
  assert.equal(ok.body.ok, true)
  assert.equal(ok.body.delivered, true)
  assert.equal(ok.body.message.text, 'hi')
  assert.equal(ok.body.message.delivery, 'delivered')
  assert.deepEqual(
    { sender: h.sends[0].sender, targetId: h.sends[0].targetId },
    { sender: 'root-1', targetId: 'child-2' },
  )
  assert.match(h.sends[0].content[0].text, /Reply with chat_post\(\{ message \}\)/)
  assert.deepEqual((await h.state('root-1')).body.messages.map((m) => [m.text, m.delivery]),
    [['hi', 'delivered']])
})

test('send route falls back to a live target when the root agent is unloaded', async () => {
  const h = makeHarness()
  h.agents.delete('root-1')
  const ok = await h.post({ sessionId: 'root-1', targetId: 'child-1', text: 'fallback' })
  assert.equal(ok.status, 200)
  assert.equal(ok.body.delivered, true)
  assert.equal(h.inbox.at(-1).to, 'child-1')
  assert.equal(h.inbox.at(-1).mode, 'followup')
  assert.equal((await h.state('root-1')).body.messages[0].delivery, 'delivered')
})

test('send route records only when neither the root nor the target is live', async () => {
  const h = makeHarness()
  h.agents.delete('root-1')
  h.agents.delete('child-2')
  const result = await h.post({ sessionId: 'root-1', targetId: 'child-2', text: 'recorded only' })
  assert.equal(result.status, 200)
  assert.equal(result.body.ok, true)
  assert.equal(result.body.delivered, false)
  assert.equal(result.body.message.delivery, 'recorded')
  assert.equal(h.inbox.length, 0)
  assert.deepEqual((await h.state('root-1')).body.messages.map((m) => [m.text, m.delivery]),
    [['recorded only', 'recorded']])
})

test('send route failure returns 502 and records a failed message', async () => {
  const h = makeHarness({ sendMessageImpl: () => { throw new Error('inbox closed') } })
  const result = await h.post({ sessionId: 'root-1', targetId: 'child-2', text: 'lost' })
  assert.equal(result.status, 502)
  assert.equal(result.body.ok, false)
  assert.equal(result.body.message.delivery, 'failed')
  assert.match(result.body.error, /inbox closed/)
  assert.deepEqual((await h.state('root-1')).body.messages.map((m) => m.delivery), ['failed'])
})

test('peer inbox rejection throws and records the message as failed', async () => {
  const h = makeHarness({ sendMessageImpl: () => { throw new Error('inbox closed') } })
  await assert.rejects(
    h.tools.get('chat_send').def.execute(
      { agent: 'tester', message: 'lost' },
      { agent: h.agents.get('child-1'), signal: new AbortController().signal },
    ),
    /recorded but delivery failed: inbox closed/,
  )
  assert.deepEqual((await h.state('root-1')).body.messages.map((m) => [m.text, m.delivery]),
    [['lost', 'failed']])
})

test('route states: root, child, unavailable, missing sessionId, and input validation', async () => {
  const h = makeHarness()
  const sig = new AbortController().signal
  await h.tools.get('chat_post').def.execute(
    { message: 'visible' }, { agent: h.agents.get('child-1'), signal: sig },
  )

  const rootState = await h.state('root-1')
  assert.equal(rootState.status, 200)
  assert.equal(rootState.body.isRoot, true)
  assert.equal(rootState.body.rootId, 'root-1')
  assert.equal(rootState.body.rootLive, true)
  assert.deepEqual(rootState.body.children.map((c) => c.name),
    ['worker', 'tester', 'silent', 'worker/helper'])
  assert.deepEqual(rootState.body.messages.map((m) => m.text), ['visible'])

  const childState = await h.state('child-1')
  assert.equal(childState.status, 200)
  assert.deepEqual(childState.body, { isRoot: false, rootId: 'root-1' })

  const unknownState = await h.state('no-such-session')
  assert.equal(unknownState.status, 200)
  assert.deepEqual(unknownState.body, { isRoot: false, unavailable: true })

  const missingState = await h.routes.get('/api/session-chat.state').fetch(
    new Request('http://x/api/session-chat.state'),
  )
  assert.equal(missingState.status, 400)

  // POST validation: malformed body, missing fields, empty/oversized text,
  // unknown session, child session, one-shot target.
  assert.equal((await h.sendRaw('not json')).status, 400)
  assert.equal((await h.sendRaw('[]')).status, 400)
  assert.equal((await h.sendRaw('{"sessionId":"root-1"}')).status, 400)
  assert.equal((await h.post({ sessionId: 'root-1', targetId: 'child-1', text: ' ' })).status, 400)
  assert.equal((await h.post({ sessionId: 'root-1', targetId: 'child-1', text: 'x'.repeat(8001) })).status, 400)
  assert.equal((await h.post({ sessionId: 'nope', targetId: 'child-1', text: 'x' })).status, 404)
  assert.equal((await h.post({ sessionId: 'child-1', targetId: 'child-2', text: 'x' })).status, 400)
  assert.equal((await h.post({ sessionId: 'root-1', targetId: 'child-1x', text: 'x' })).status, 400)
})

test('two roots keep separate rooms', async () => {
  const h = makeHarness()
  const sig = new AbortController().signal
  await h.tools.get('chat_post').def.execute({ message: 'room one' }, { agent: h.agents.get('child-1'), signal: sig })
  await h.tools.get('chat_post').def.execute({ message: 'room two' }, { agent: h.agents.get('child-3'), signal: sig })
  assert.deepEqual((await h.state('root-1')).body.messages.map((m) => m.text), ['room one'])
  assert.deepEqual((await h.state('root-2')).body.messages.map((m) => m.text), ['room two'])
  assert.deepEqual((await h.read(h.agents.get('child-1'))).map((m) => m.text), ['room one'])
})

test('anchor boundary: orphan chat_post fails closed, a loaded root session stays recorded', async () => {
  // Case 1: no live owner and the root Session is gone, so rootIdOfSession can
  // only stop at the child. The write must be rejected, not stranded.
  const gone = makeHarness({ rootOfOverride: () => { throw new Error('agent has no active runtime owner') } })
  gone.sessions.delete('root-1')
  await assert.rejects(
    gone.tools.get('chat_post').def.execute(
      { message: 'orphan' }, { agent: gone.agents.get('child-1'), signal: new AbortController().signal },
    ),
    /session tree root is not loaded; retry after it resumes/,
  )
  gone.sessions.set('root-1', gone.root1)
  assert.deepEqual((await gone.state('root-1')).body.messages, [])
  assert.deepEqual(await gone.read(gone.agents.get('child-1')), [])

  // Case 2: the root Session is still loaded (the Agent was disposed later),
  // so the room anchor is a true root and a recorded-only post is valid.
  const loaded = makeHarness({ rootOfOverride: () => { throw new Error('agent has no active runtime owner') } })
  const result = await loaded.tools.get('chat_post').def.execute(
    { message: 'kept' }, { agent: loaded.agents.get('child-1'), signal: new AbortController().signal },
  )
  assert.equal(result.delivered, false)
  assert.deepEqual((await loaded.state('root-1')).body.messages.map((m) => [m.text, m.delivery]),
    [['kept', 'recorded']])
})

test('persistence: appends reach disk and a new apply loads the same room', async () => {
  const first = makeHarness()
  await first.tools.get('chat_post').def.execute(
    { message: 'persisted' },
    { agent: first.agents.get('child-1'), signal: new AbortController().signal },
  )
  const file = roomFileOf(first.home, 'root-1')
  await sleep(400)
  assert.equal(existsSync(file), true)

  const payload = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(payload.version, 1)
  assert.equal(typeof payload.savedAt, 'number')
  assert.deepEqual(payload.messages.map((m) => [m.text, m.delivery]), [['persisted', 'delivered']])
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(statSync(roomDirOf(first.home)).mode & 0o777, 0o700)

  const second = makeHarness({ home: first.home })
  const state = await second.state('root-1')
  assert.deepEqual(state.body.messages.map((m) => [m.text, m.delivery]), [['persisted', 'delivered']])
  assert.deepEqual((await second.read(second.agents.get('child-1'))).map((m) => m.text), ['persisted'])
})

test('persistence: corrupt or structurally invalid files are quarantined without throwing', async () => {
  const h = makeHarness()
  const dir = roomDirOf(h.home)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(roomFileOf(h.home, 'root-1'), '{not json', 'utf8')
  writeFileSync(
    roomFileOf(h.home, 'root-2'),
    JSON.stringify({ version: 1, savedAt: 1, messages: [{ id: 1 }] }),
    'utf8',
  )

  const originalError = console.error
  const logged = []
  console.error = (...args) => { logged.push(args.map(String).join(' ')) }
  let first
  let second
  try {
    first = await h.state('root-1')
    second = await h.state('root-2')
  } finally {
    console.error = originalError
  }
  assert.equal(first.status, 200)
  assert.deepEqual(first.body.messages, [])
  assert.deepEqual(second.body.messages, [])
  assert.equal(logged.some((line) => line.includes('corrupt room')), true)
  const quarantined = readdirSync(dir).filter((name) => name.includes('.corrupt-'))
  assert.equal(quarantined.length, 2)

  // A bad file never fails chat: the next append starts and persists a fresh room.
  await h.tools.get('chat_post').def.execute(
    { message: 'after corrupt' },
    { agent: h.agents.get('child-1'), signal: new AbortController().signal },
  )
  await sleep(400)
  const payload = JSON.parse(readFileSync(roomFileOf(h.home, 'root-1'), 'utf8'))
  assert.deepEqual(payload.messages.map((m) => m.text), ['after corrupt'])
})

test('persistence: loading normalizes pending to recorded and preserves failed', async () => {
  const h = makeHarness()
  const dir = roomDirOf(h.home)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const message = (id, text, delivery) => ({
    id, time: Number(id.slice(1)), from: 'child-1', fromName: 'worker',
    text, to: 'root-1', toName: 'lead', delivery,
  })
  writeFileSync(roomFileOf(h.home, 'root-1'), JSON.stringify({
    version: 1,
    savedAt: 1,
    messages: [
      message('m1', 'pending one', 'pending'),
      message('m2', 'failed one', 'failed'),
      message('m3', 'recorded one', 'recorded'),
      message('m4', 'delivered one', 'delivered'),
    ],
  }), 'utf8')

  const state = await h.state('root-1')
  assert.deepEqual(state.body.messages.map((m) => [m.text, m.delivery]), [
    ['pending one', 'recorded'],
    ['failed one', 'failed'],
    ['recorded one', 'recorded'],
    ['delivered one', 'delivered'],
  ])
})

test('persistence: maxMessages truncates the room on load', async () => {
  const home = join(TEST_ROOT, 'seed-max')
  mkdirSync(roomDirOf(home), { recursive: true, mode: 0o700 })
  const message = (id, text) => ({
    id, time: Number(id.slice(1)), from: 'child-1', fromName: 'worker',
    text, to: 'root-1', toName: 'lead', delivery: 'recorded',
  })
  writeFileSync(roomFileOf(home, 'root-1'), JSON.stringify({
    version: 1,
    savedAt: 1,
    messages: [message('m1', 'one'), message('m2', 'two'), message('m3', 'three'), message('m4', 'four')],
  }), 'utf8')

  const h = makeHarness({ home, maxMessages: 2 })
  const state = await h.state('root-1')
  assert.deepEqual(state.body.messages.map((m) => m.text), ['three', 'four'])
})

test('persistence: a write failure only logs and leaves the room usable', async () => {
  const h = makeHarness()
  const dir = roomDirOf(h.home)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o500)
  const originalError = console.error
  const errors = []
  console.error = (...args) => { errors.push(args.map(String).join(' ')) }
  try {
    const result = await h.tools.get('chat_post').def.execute(
      { message: 'still works' },
      { agent: h.agents.get('child-1'), signal: new AbortController().signal },
    )
    assert.equal(result.delivered, true)
    assert.deepEqual((await h.state('root-1')).body.messages.map((m) => m.text), ['still works'])
    await sleep(400)
    assert.equal(existsSync(roomFileOf(h.home, 'root-1')), false)
    assert.equal(errors.some((line) => line.includes('cannot persist room')), true)
  } finally {
    console.error = originalError
    chmodSync(dir, 0o700)
  }
})

test('persistence: disposal flushes a pending debounce immediately', async () => {
  const h = makeHarness()
  await h.tools.get('chat_post').def.execute(
    { message: 'flushed' },
    { agent: h.agents.get('child-1'), signal: new AbortController().signal },
  )
  h.dispose()
  const file = roomFileOf(h.home, 'root-1')
  assert.equal(existsSync(file), true)
  const payload = JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(payload.messages.map((m) => m.text), ['flushed'])
})

// ---------------------------------------------------------------------------
// Images: tools, the send route, the image route, and persistence.
// ---------------------------------------------------------------------------

test('image chat_send: the room keeps the ref and the recipient gets an image block', async () => {
  const attachments = makeAttachmentStore()
  const h = makeHarness({ attachments })
  const file = imageFile('picture.png', PNG_1X1)
  const result = await h.tools.get('chat_send').def.execute(
    { agent: 'tester', message: 'look at this', image_path: file },
    { agent: h.agents.get('child-1'), signal: new AbortController().signal },
  )
  assert.equal(result.target, 'tester')
  assert.equal(result.delivered, true)
  assert.equal(result.imageDelivered, true)
  assert.match(result.imageId, /^sha256:/)
  assert.equal(h.sends.length, 1)
  const [imageBlock, textBlock] = h.sends[0].content
  assert.equal(imageBlock.type, 'image')
  assert.equal(imageBlock.attachment.attachmentId, result.imageId)
  assert.match(textBlock.text, /look at this/)
  assert.match(textBlock.text, /Reply with chat_send/)
  const message = (await h.state('root-1')).body.messages[0]
  assert.equal(message.image.attachmentId, result.imageId)
  assert.equal(message.image.mediaType, 'image/png')
  assert.equal(message.image.name, 'picture.png')
  assert.deepEqual(message.image, imageBlock.attachment)
  const recipientView = await h.read(h.agents.get('child-2'))
  assert.equal(recipientView[0].image.attachmentId, result.imageId)
})

test('image chat_send to the root injects an image block and keeps the room image', async () => {
  const h = makeHarness({ attachments: makeAttachmentStore() })
  const file = imageFile('to-root.png', PNG_1X1)
  const result = await h.tools.get('chat_send').def.execute(
    { agent: 'lead', image_path: file },
    { agent: h.agents.get('child-1'), signal: new AbortController().signal },
  )
  assert.equal(result.target, 'lead')
  assert.equal(result.delivered, true)
  assert.equal(result.imageDelivered, true)
  assert.equal(h.sends.length, 0)
  assert.equal(h.inbox[0].m.content[0].type, 'image')
  assert.match(h.inbox[0].m.content[1].text, /\[image\] to-root\.png/)
  const message = (await h.state('root-1')).body.messages[0]
  assert.equal(message.text, '')
  assert.equal(message.image.attachmentId, result.imageId)
})

test('image delivery fallback: a refused image retries as text and keeps the room image', async () => {
  const attachments = makeAttachmentStore()
  let calls = 0
  const h = makeHarness({
    attachments,
    sendMessageImpl: () => {
      calls += 1
      if (calls === 1) throw new Error('model does not support image input')
      return 'inbox-2'
    },
  })
  const file = imageFile('picture.png', PNG_1X1)
  const result = await h.tools.get('chat_send').def.execute(
    { agent: 'tester', message: 'with image', image_path: file },
    { agent: h.agents.get('child-1'), signal: new AbortController().signal },
  )
  assert.equal(result.delivered, true)
  assert.equal(result.imageDelivered, false)
  assert.equal(h.sends.length, 2)
  assert.equal(h.sends[0].content[0].type, 'image')
  assert.equal(h.sends[1].content.length, 1)
  assert.equal(h.sends[1].content[0].type, 'text')
  assert.match(h.sends[1].content[0].text, /with image/)
  assert.match(h.sends[1].content[0].text, /\[image\] picture\.png（收件人模型不支持图片）/)
  const message = (await h.state('root-1')).body.messages[0]
  assert.equal(message.image.attachmentId, result.imageId)
  assert.equal(message.image.name, 'picture.png')
  assert.equal(message.delivery, 'delivered')
})

test('image format guard: BMP and disguised text are refused before any room write', async () => {
  const h = makeHarness({ attachments: makeAttachmentStore() })
  const bmp = imageFile('photo.bmp', Buffer.from([0x42, 0x4d, 0x00, 0x00, 0x00, 0x00]))
  const disguised = imageFile('fake.png', Buffer.from('this is not an image'))
  const send = (imagePath) => h.tools.get('chat_send').def.execute(
    { agent: 'tester', message: 'bad', image_path: imagePath },
    { agent: h.agents.get('child-1'), signal: new AbortController().signal },
  )
  await assert.rejects(send(bmp), /BMP images are not supported/)
  await assert.rejects(send(disguised), /unsupported image format/)
  await assert.rejects(send('/no/such/file.png'), /cannot read image file/)
  assert.deepEqual((await h.state('root-1')).body.messages, [])
  assert.equal(h.sends.length, 0)
  assert.equal(h.attachments.calls.validate.length, 0)
  assert.equal(h.attachments.calls.save.length, 0)
})

test('send route accepts a base64 image, records it, and the image route serves the same bytes', async () => {
  const h = makeHarness({ attachments: makeAttachmentStore() })
  const result = await h.post({
    sessionId: 'root-1',
    targetId: 'child-2',
    text: '',
    image: { data: PNG_1X1.toString('base64'), mediaType: 'image/png', name: 'shot.png' },
  })
  assert.equal(result.status, 200)
  assert.equal(result.body.ok, true)
  assert.equal(result.body.delivered, true)
  assert.equal(result.body.imageDelivered, true)
  assert.equal(result.body.message.text, '')
  assert.equal(result.body.message.image.name, 'shot.png')
  assert.equal(h.sends[0].content[0].type, 'image')
  assert.equal(h.sends[0].content[0].attachment.attachmentId, result.body.message.image.attachmentId)

  const message = (await h.state('root-1')).body.messages[0]
  const served = await h.image('root-1', message.image.attachmentId)
  assert.equal(served.status, 200)
  assert.equal(served.contentType, 'image/png')
  assert.equal(served.cacheControl, 'private, max-age=31536000, immutable')
  assert.deepEqual(served.bytes, new Uint8Array(PNG_1X1))

  // The send route refuses an invalid upload without writing a message.
  const mismatch = await h.post({
    sessionId: 'root-1',
    targetId: 'child-2',
    text: '',
    image: { data: Buffer.from('BM nope').toString('base64'), mediaType: 'image/png' },
  })
  assert.equal(mismatch.status, 400)
  assert.equal((await h.state('root-1')).body.messages.length, 1)
})

test('image route: missing/unknown/mismatched ids are 404, read faults are explicit', async () => {
  const attachments = makeAttachmentStore()
  const h = makeHarness({ attachments })
  await h.post({
    sessionId: 'root-1',
    targetId: 'child-2',
    text: '',
    image: { data: PNG_1X1.toString('base64'), mediaType: 'image/png' },
  })
  const attachmentId = (await h.state('root-1')).body.messages[0].image.attachmentId

  assert.equal((await h.image('root-1', 'sha256:unknown')).status, 404)
  assert.equal((await h.image('root-2', attachmentId)).status, 404)
  const missingParams = await h.routes.get('/api/session-chat.image').fetch(
    new Request('http://x/api/session-chat.image'),
  )
  assert.equal(missingParams.status, 400)

  h.attachments.drop(attachmentId)
  assert.equal((await h.image('root-1', attachmentId)).status, 404)

  const failing = makeHarness({ attachments: makeAttachmentStore() })
  await failing.post({
    sessionId: 'root-1',
    targetId: 'child-2',
    text: '',
    image: { data: PNG_1X1.toString('base64'), mediaType: 'image/png' },
  })
  const failingId = (await failing.state('root-1')).body.messages[0].image.attachmentId
  failing.attachments.failRead(codedError('ATTACHMENT_READ_FAILED', 'storage is unreadable'))
  const failed = await failing.image('root-1', failingId)
  assert.equal(failed.status, 500)
})

test('persistence: an image ref survives a restart and stays readable', async () => {
  const store = makeAttachmentStore()
  const first = makeHarness({ attachments: store })
  const file = imageFile('saved.png', PNG_1X1)
  const result = await first.tools.get('chat_post').def.execute(
    { message: 'persisted image', image_path: file },
    { agent: first.agents.get('child-1'), signal: new AbortController().signal },
  )
  assert.equal(result.imageDelivered, true)
  assert.equal(first.inbox[0].m.content[0].type, 'image')
  assert.match(first.inbox[0].m.content[1].text, /persisted image/)
  first.dispose()

  const payload = JSON.parse(readFileSync(roomFileOf(first.home, 'root-1'), 'utf8'))
  assert.equal(payload.messages[0].images.length, 1)
  assert.equal(payload.messages[0].images[0].attachmentId, result.imageId)
  assert.equal(payload.messages[0].images[0].name, 'saved.png')
  assert.equal(payload.messages[0].image, undefined)

  const second = makeHarness({ home: first.home, attachments: store })
  const message = (await second.state('root-1')).body.messages[0]
  assert.equal(message.image.attachmentId, result.imageId)
  const visible = await second.read(second.agents.get('child-1'))
  assert.equal(visible[0].image.attachmentId, result.imageId)
  const served = await second.image('root-1', result.imageId)
  assert.equal(served.status, 200)
  assert.deepEqual(served.bytes, new Uint8Array(PNG_1X1))
})

test('no attachments service: image paths report the feature is unavailable while text still works', async () => {
  const h = makeHarness()
  const file = imageFile('disabled.png', PNG_1X1)
  await assert.rejects(
    h.tools.get('chat_send').def.execute(
      { agent: 'tester', message: 'cannot send image', image_path: file },
      { agent: h.agents.get('child-1'), signal: new AbortController().signal },
    ),
    /图片功能不可用/,
  )
  assert.deepEqual((await h.state('root-1')).body.messages, [])

  const text = await h.tools.get('chat_send').def.execute(
    { agent: 'tester', message: 'text still works' },
    { agent: h.agents.get('child-1'), signal: new AbortController().signal },
  )
  assert.equal(text.delivered, true)
  assert.equal(h.sends.length, 1)

  const route = await h.post({
    sessionId: 'root-1',
    targetId: 'child-2',
    text: '',
    image: { data: PNG_1X1.toString('base64'), mediaType: 'image/png' },
  })
  assert.equal(route.status, 503)
  assert.match(route.body.error, /图片功能不可用/)
  assert.deepEqual((await h.state('root-1')).body.messages.map((m) => m.text), ['text still works'])
})

test('send route falls back to text when the target rejects the image', async () => {
  const attachments = makeAttachmentStore()
  let calls = 0
  const h = makeHarness({
    attachments,
    sendMessageImpl: () => {
      calls += 1
      if (calls === 1) throw new Error('Model "x" does not support image input.')
      return 'inbox-2'
    },
  })
  const result = await h.post({
    sessionId: 'root-1',
    targetId: 'child-2',
    text: 'photo from the human',
    image: { data: PNG_1X1.toString('base64'), mediaType: 'image/png', name: 'human.png' },
  })
  assert.equal(result.status, 200)
  assert.equal(result.body.ok, true)
  assert.equal(result.body.delivered, true)
  assert.equal(result.body.imageDelivered, false)
  assert.equal(h.sends.length, 2)
  assert.equal(h.sends[0].content[0].type, 'image')
  assert.equal(h.sends[1].content.length, 1)
  assert.match(h.sends[1].content[0].text, /\[image\] human\.png（收件人模型不支持图片）/)
  assert.match(h.sends[1].content[0].text, /The human operator sent this/)
  const message = (await h.state('root-1')).body.messages[0]
  assert.equal(message.image.name, 'human.png')
  assert.equal(message.delivery, 'delivered')
})

test('chat_post retries the root notice as text when the image notice is refused', async () => {
  const h = makeHarness({ attachments: makeAttachmentStore() })
  const inbox = h.agents.get('root-1')
  const originalInject = inbox.inject
  let calls = 0
  inbox.inject = (message) => {
    calls += 1
    if (calls === 1) throw new Error('root inbox refused the image block')
    originalInject(message)
  }
  const file = imageFile('root-fallback.png', PNG_1X1)
  const result = await h.tools.get('chat_post').def.execute(
    { message: 'look', image_path: file },
    { agent: h.agents.get('child-1'), signal: new AbortController().signal },
  )
  assert.equal(result.delivered, true)
  assert.equal(result.imageDelivered, false)
  assert.equal(h.inbox.length, 1)
  assert.equal(h.inbox[0].m.content.length, 1)
  assert.equal(h.inbox[0].m.content[0].type, 'text')
  assert.match(h.inbox[0].m.content[0].text, /\[image\] root-fallback\.png（根代理模型不支持图片）/)
  const message = (await h.state('root-1')).body.messages[0]
  assert.equal(message.image.name, 'root-fallback.png')
  assert.equal(message.delivery, 'delivered')
})

// ---------------------------------------------------------------------------
// Multi-image messages: 1–10 images per message and the legacy single alias.
// ---------------------------------------------------------------------------

test('multi-image chat_send stores 2 images and delivers 2 image blocks', async () => {
  const h = makeHarness({ attachments: makeAttachmentStore() })
  const files = [imageFile('one.png', PNG_1X1), imageFile('two.png', PNG_1X1)]
  const result = await h.tools.get('chat_send').def.execute(
    { agent: 'tester', message: 'two pictures', image_paths: files },
    { agent: h.agents.get('child-1'), signal: new AbortController().signal },
  )
  assert.equal(result.delivered, true)
  assert.equal(result.imageDelivered, true)
  assert.equal(result.imageId, undefined)
  assert.equal(result.imageIds.length, 2)
  assert.equal(h.sends.length, 1)
  const content = h.sends[0].content
  assert.deepEqual(content.slice(0, 2).map((block) => block.type), ['image', 'image'])
  assert.equal(content[2].type, 'text')
  assert.match(content[2].text, /two pictures/)
  const message = (await h.state('root-1')).body.messages[0]
  assert.equal(message.image, undefined)
  assert.deepEqual(message.images.map((image) => image.name), ['one.png', 'two.png'])
  assert.deepEqual(message.images.map((image) => image.attachmentId), result.imageIds)
  const viewed = await h.read(h.agents.get('child-2'))
  assert.equal(viewed[0].images.length, 2)
})

test('multi-image fallback text names every image', async () => {
  const attachments = makeAttachmentStore()
  let calls = 0
  const h = makeHarness({
    attachments,
    sendMessageImpl: () => {
      calls += 1
      if (calls === 1) throw new Error('model does not support image input')
      return 'inbox-2'
    },
  })
  const files = [imageFile('alpha.png', PNG_1X1), imageFile('beta.png', PNG_1X1)]
  const result = await h.tools.get('chat_send').def.execute(
    { agent: 'tester', image_paths: files },
    { agent: h.agents.get('child-1'), signal: new AbortController().signal },
  )
  assert.equal(result.imageDelivered, false)
  assert.equal(h.sends.length, 2)
  assert.equal(h.sends[1].content.length, 1)
  assert.match(h.sends[1].content[0].text, /\[image\] alpha\.png, beta\.png（收件人模型不支持图片）/)
  const message = (await h.state('root-1')).body.messages[0]
  assert.equal(message.images.length, 2)
})

test('send route accepts 10 images and the image route reads each one back', async () => {
  const h = makeHarness({ attachments: makeAttachmentStore() })
  const png = PNG_1X1.toString('base64')
  const images = Array.from({ length: 10 }, (_value, index) => ({
    data: png,
    mediaType: 'image/png',
    name: `photo-${index + 1}.png`,
  }))
  const result = await h.post({ sessionId: 'root-1', targetId: 'child-2', text: '', images })
  assert.equal(result.status, 200)
  assert.equal(result.body.ok, true)
  assert.equal(result.body.imageDelivered, true)
  assert.equal(result.body.imageIds.length, 10)
  const message = (await h.state('root-1')).body.messages[0]
  assert.equal(message.images.length, 10)
  assert.deepEqual(message.images.map((image) => image.name), images.map((image) => image.name))
  assert.deepEqual(
    h.sends[0].content.map((block) => block.type),
    Array.from({ length: 10 }, () => 'image'),
  )
  for (const ref of message.images) {
    const served = await h.image('root-1', ref.attachmentId)
    assert.equal(served.status, 200)
    assert.equal(served.contentType, 'image/png')
    assert.deepEqual(served.bytes, new Uint8Array(PNG_1X1))
  }
})

test('image count limits: 11 tool paths fail and 11 route images return 400', async () => {
  const h = makeHarness({ attachments: makeAttachmentStore() })
  const files = Array.from({ length: 11 }, (_value, index) => imageFile(`many-${index}.png`, PNG_1X1))
  await assert.rejects(
    h.tools.get('chat_send').def.execute(
      { agent: 'tester', image_paths: files },
      { agent: h.agents.get('child-1'), signal: new AbortController().signal },
    ),
    /1 through 10/,
  )
  assert.deepEqual((await h.state('root-1')).body.messages, [])
  assert.equal(h.sends.length, 0)

  const images = Array.from({ length: 11 }, (_value, index) => ({
    data: PNG_1X1.toString('base64'),
    mediaType: 'image/png',
    name: `photo-${index}.png`,
  }))
  const route = await h.post({ sessionId: 'root-1', targetId: 'child-2', text: '', images })
  assert.equal(route.status, 400)
  assert.match(route.body.error, /at most 10 images/)
  assert.deepEqual((await h.state('root-1')).body.messages, [])
})

test('image_path and image_paths together are refused', async () => {
  const h = makeHarness({ attachments: makeAttachmentStore() })
  const file = imageFile('single.png', PNG_1X1)
  await assert.rejects(
    h.tools.get('chat_post').def.execute(
      { message: 'ambiguous', image_path: file, image_paths: [file] },
      { agent: h.agents.get('child-1'), signal: new AbortController().signal },
    ),
    /either `image_paths` or `image_path`, not both/,
  )
  assert.deepEqual((await h.state('root-1')).body.messages, [])
})

test('legacy single-image room files load as images and are written back as images only', async () => {
  const store = makeAttachmentStore()
  const ref = await store.saveImage({ data: new Uint8Array(PNG_1X1), mediaType: 'image/png', name: 'legacy.png' })
  const home = join(TEST_ROOT, 'seed-legacy-image')
  mkdirSync(roomDirOf(home), { recursive: true, mode: 0o700 })
  writeFileSync(roomFileOf(home, 'root-1'), JSON.stringify({
    version: 1,
    savedAt: 1,
    messages: [{
      id: 'm1', time: 1, from: 'child-1', fromName: 'worker', text: 'old image',
      to: 'root-1', toName: 'lead', delivery: 'delivered', image: ref,
    }],
  }), 'utf8')

  const h = makeHarness({ home, attachments: store })
  const state = await h.state('root-1')
  assert.equal(state.body.messages[0].images.length, 1)
  assert.equal(state.body.messages[0].image.attachmentId, ref.attachmentId)
  const viewed = await h.read(h.agents.get('child-1'))
  assert.equal(viewed[0].images[0].attachmentId, ref.attachmentId)
  assert.equal((await h.image('root-1', ref.attachmentId)).status, 200)

  await h.tools.get('chat_post').def.execute(
    { message: 'after legacy' },
    { agent: h.agents.get('child-1'), signal: new AbortController().signal },
  )
  await sleep(400)
  const payload = JSON.parse(readFileSync(roomFileOf(home, 'root-1'), 'utf8'))
  assert.equal(payload.messages[0].images.length, 1)
  assert.equal(payload.messages[0].image, undefined)
})

test('send route handles a ~8MB base64 body without a stack overflow', async () => {
  const h = makeHarness({ attachments: makeAttachmentStore() })
  const big = Buffer.alloc(6 * 1024 * 1024)
  big[0] = 0xff
  big[1] = 0xd8
  big[2] = 0xff
  const data = big.toString('base64')
  assert.ok(data.length > 8 * 1024 * 1024 - 1024 * 1024)
  const result = await h.post({
    sessionId: 'root-1',
    targetId: 'child-2',
    text: '',
    image: { data, mediaType: 'image/jpeg', name: 'big-photo.jpg' },
  })
  assert.equal(result.status, 200)
  assert.equal(result.body.ok, true)
  const message = (await h.state('root-1')).body.messages[0]
  assert.equal(message.images.length, 1)
  assert.equal(message.images[0].bytes, big.byteLength)
  assert.equal(message.images[0].name, 'big-photo.jpg')
})

test('route rejects a batch over the deployment aggregate byte limit', async () => {
  const store = makeAttachmentStore()
  store.imageLimits.maxMessageImageBytes = 100
  const h = makeHarness({ attachments: store })
  const images = [0, 1].map((index) => ({
    data: PNG_1X1.toString('base64'),
    mediaType: 'image/png',
    name: `over-${index}.png`,
  }))
  const result = await h.post({ sessionId: 'root-1', targetId: 'child-2', text: '', images })
  assert.equal(result.status, 400)
  assert.match(result.body.error, /图片总大小超出限制/)
  assert.deepEqual((await h.state('root-1')).body.messages, [])
  assert.equal(h.sends.length, 0)
})

test('tool accepts 10 image paths in one message', async () => {
  const h = makeHarness({ attachments: makeAttachmentStore() })
  const files = Array.from({ length: 10 }, (_value, index) => imageFile(`batch-${index}.png`, PNG_1X1))
  const result = await h.tools.get('chat_post').def.execute(
    { image_paths: files },
    { agent: h.agents.get('child-1'), signal: new AbortController().signal },
  )
  assert.equal(result.delivered, true)
  assert.equal(result.imageDelivered, true)
  assert.equal(result.imageIds.length, 10)
  assert.equal(result.imageId, undefined)
  assert.equal(h.inbox.length, 1)
  assert.equal(h.inbox[0].m.content.length, 11) // 10 images + the notice text
  assert.equal(h.inbox[0].m.content[10].type, 'text')
  const message = (await h.state('root-1')).body.messages[0]
  assert.equal(message.images.length, 10)
  assert.equal(message.text, '')
})

test('the route refuses both images and the legacy image alias', async () => {
  const h = makeHarness({ attachments: makeAttachmentStore() })
  const upload = { data: PNG_1X1.toString('base64'), mediaType: 'image/png' }
  const result = await h.post({
    sessionId: 'root-1',
    targetId: 'child-2',
    text: '',
    image: upload,
    images: [upload],
  })
  assert.equal(result.status, 400)
  assert.match(result.body.error, /either `images` or `image`, not both/)
  assert.deepEqual((await h.state('root-1')).body.messages, [])
})

test('multi-image route handles a ~8MB base64 body without a stack overflow', async () => {
  const h = makeHarness({ attachments: makeAttachmentStore() })
  const part = Buffer.alloc(1536 * 1024)
  part[0] = 0xff
  part[1] = 0xd8
  part[2] = 0xff
  const data = part.toString('base64')
  assert.equal(data.length, 2 * 1024 * 1024)
  const images = Array.from({ length: 4 }, (_value, index) => ({
    data,
    mediaType: 'image/jpeg',
    name: `big-${index + 1}.jpg`,
  }))
  const result = await h.post({ sessionId: 'root-1', targetId: 'child-2', text: '', images })
  assert.equal(result.status, 200)
  assert.equal(result.body.ok, true)
  assert.equal(result.body.imageIds.length, 4)
  const message = (await h.state('root-1')).body.messages[0]
  assert.equal(message.images.length, 4)
  assert.deepEqual(message.images.map((image) => image.bytes), [part.byteLength, part.byteLength, part.byteLength, part.byteLength])
})
