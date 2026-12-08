/**
 * Client half of `@local/dsh-group-chat`:
 * a header action on a root Session that opens a WeChat-style group-chat
 * window over the app. Child Sessions never show it: their messages arrive in
 * their own conversation when the root addresses them.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-group-chat',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const h = React.createElement

    const LOCALES = ['en', 'zh', 'ja', 'es', 'fr', 'de', 'ru', 'pt']
    const ZH = {
      open: '群聊',
      title: '子代理群聊',
      subtitle: '{count} 个子会话',
      empty: '还没有消息。主代理创建子代理后，它们用 chat_post 发来的消息会显示在这里。群聊只存在于根会话；子会话不会显示这个窗口。',
      placeholder: '给选中的子会话发消息…',
      send: '发送',
      sending: '发送中…',
      target: '选择接收的子会话',
      pickTarget: '请选择一个接收方',
      noChildren: '暂无子会话',
      close: '关闭',
      you: '你',
      undelivered: '发送失败',
      recordedOnly: '未送达，仅记录',
      pending: '待送达',
      targetLost: '原接收方已不在此会话，请重新选择。',
      rootOffline: '根代理当前未加载：这条消息可能只被记录，不会送达。',
      error: '连接失败：{message}',
      sendFailed: '发送失败：{message}',
      openAria: '打开子代理群聊',
      openAriaWithUnread: '打开子代理群聊，{count} 条未读',
    }
    const EN = {
      open: 'Subagent chat',
      title: 'Subagent group chat',
      subtitle: '{count} subagents',
      empty:
        'No messages yet. Once the root agent creates subagents, their chat_post messages appear here. The group chat exists only in root Sessions; child Sessions never show this window.',
      placeholder: 'Message the selected subagent…',
      send: 'Send',
      sending: 'Sending…',
      target: 'Choose a subagent',
      pickTarget: 'Choose a recipient',
      noChildren: 'No subagents',
      close: 'Close',
      you: 'You',
      undelivered: 'not delivered',
      recordedOnly: 'recorded only',
      pending: 'pending delivery',
      targetLost: 'The previous recipient is no longer in this session; choose again.',
      rootOffline: 'The root agent is not loaded: this message may only be recorded, not delivered.',
      error: 'Request failed: {message}',
      sendFailed: 'Send failed: {message}',
      openAria: 'Open subagent chat',
      openAriaWithUnread: 'Open subagent chat, {count} unread',
    }

    const CSS = [
      '.scs-trigger{display:inline-flex;align-items:center;gap:4px;height:26px;padding:0 7px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap}',
      '.scs-trigger:focus-visible,.scs-trigger:hover{color:var(--dsw-alias-label-primary);background:color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent)}',
      '.scs-trigger:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.scs-badge{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;border-radius:8px;font-size:10px;line-height:16px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-brand-primary);background:color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, transparent)}',
      '.scs-window{position:fixed;right:20px;bottom:20px;z-index:300;display:flex;flex-direction:column;width:380px;max-width:calc(100vw - 32px);height:min(520px, 72dvh);border:0.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-overlay);box-shadow:0 16px 48px rgba(0,0,0,.18);overflow:hidden;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.45}',
      '.scs-head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:0.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}',
      '.scs-headDot{flex:none;width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-state-idle-primary)}',
      '.scs-headDot[data-running="true"]{background:var(--dsw-alias-state-success-primary)}',
      '.scs-title{font-weight:600;font-size:13px}',
      '.scs-sub{color:var(--dsw-alias-label-secondary);font-size:11px}',
      '.scs-close{margin-left:auto;flex:none;width:24px;height:24px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:16px;line-height:24px;cursor:pointer}',
      '.scs-close:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.scs-close:hover{background:color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);color:var(--dsw-alias-label-primary)}',
      '.scs-list{flex:1;min-height:0;overflow:auto;padding:12px;display:flex;flex-direction:column;gap:10px;background:var(--dsw-alias-bg-base)}',
      '.scs-empty{margin:auto;max-width:260px;color:var(--dsw-alias-label-secondary);font-size:12px;text-align:center}',
      '.scs-row{display:flex;flex-direction:column;gap:3px;max-width:86%;align-items:flex-start}',
      '.scs-row[data-mine="true"]{align-self:flex-end;align-items:flex-end}',
      '.scs-meta{display:flex;align-items:baseline;gap:6px;color:var(--dsw-alias-label-secondary);font-size:11px}',
      '.scs-who{font-weight:500}',
      '.scs-fail{color:var(--dsw-alias-state-error-primary)}',
      '.scs-warn{color:var(--dsw-alias-state-warn-primary)}',
      '.scs-bubble{padding:7px 10px;border-radius:10px;background:var(--dsw-alias-bg-layer-2);white-space:pre-wrap;word-break:break-word;max-width:100%;overflow-wrap:anywhere}',
      '.scs-row[data-mine="true"] .scs-bubble{background:color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, transparent)}',
      '.scs-compose{display:flex;flex-direction:column;gap:6px;padding:8px;border-top:0.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}',
      '.scs-target{height:26px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;padding:0 6px}',
      '.scs-input{resize:none;border:0.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:1.45;padding:6px 8px;min-height:56px;max-height:140px}',
      '.scs-input:focus-visible,.scs-target:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;border-color:var(--dsw-alias-brand-primary)}',
      '.scs-actions{display:flex;align-items:center;gap:8px}',
      '.scs-hint{color:var(--dsw-alias-state-warn-primary);font-size:11px;overflow-wrap:anywhere}',
      '.scs-error{color:var(--dsw-alias-state-error-primary);font-size:11px;flex:1;min-width:0;overflow-wrap:anywhere}',
      '.scs-send{margin-left:auto;height:26px;padding:0 12px;border:0;border-radius:6px;background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base);font:inherit;font-size:12px;cursor:pointer}',
      '.scs-send:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      '.scs-send:disabled{opacity:.45;cursor:default}',
    ].join('')

    function fallbackT(key) {
      return key
    }

    function messageOf(error) {
      return error instanceof Error ? error.message : String(error)
    }

    function formatTime(time) {
      try {
        return new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      } catch {
        return ''
      }
    }

    function withQuery(path, params) {
      const query = Object.entries(params)
        .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
        .join('&')
      return `${path}?${query}`
    }

    /** One request with a client-side deadline covering headers and body. */
    async function requestJson(url, options, timeoutMs) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const response = await fetch(url, { ...options, signal: controller.signal })
        const body = await response.json().catch(() => undefined)
        return { response, body }
      } finally {
        clearTimeout(timer)
      }
    }

    async function fetchState(sessionId) {
      const { response, body } = await requestJson(
        withQuery('/api/session-chat.state', { sessionId }),
        {
          method: 'GET',
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
          cache: 'no-store',
        },
        8000,
      )
      if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`)
      return body
    }

    async function postMessage(sessionId, targetId, text) {
      const { response, body } = await requestJson(
        '/api/session-chat.send',
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ sessionId, targetId, text }),
        },
        20000,
      )
      if (!response.ok || body?.ok !== true) throw new Error(body?.error ?? `HTTP ${response.status}`)
      return body
    }

    function MessageRow({ message, t, rootId }) {
      const directed = message.to !== undefined && message.to !== null
      // Only the human's and the root agent's messages sit on the right; a
      // message between two subagents is a left-side "A → B" bubble.
      const mine = directed && (message.from === 'human' || message.from === rootId)
      const who = directed
        ? `${message.from === 'human' ? t('you') : message.fromName} → ${message.toName ?? message.to}`
        : message.fromName
      return h(
        'div',
        { className: 'scs-row', 'data-mine': mine ? 'true' : 'false' },
        h(
          'div',
          { className: 'scs-meta' },
          h('span', { className: 'scs-who' }, who),
          h('span', null, formatTime(message.time)),
          message.delivery === 'failed'
            ? h('span', { className: 'scs-fail' }, t('undelivered'))
            : message.delivery === 'recorded'
              ? h('span', { className: 'scs-warn' }, t('recordedOnly'))
              : message.delivery === 'pending'
                ? h('span', null, t('pending'))
                : null,
        ),
        h('div', { className: 'scs-bubble' }, message.text),
      )
    }

    function ChatIcon() {
      return h(
        'svg',
        {
          width: 14,
          height: 14,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          'aria-hidden': true,
        },
        h('path', { d: 'M2.5 3.5h8v5h-4l-2 2v-2h-2z', strokeLinejoin: 'round' }),
        h('path', { d: 'M5.5 11.5h5l2 2v-2h1.5v-5h-1', strokeLinejoin: 'round', opacity: 0.55 }),
      )
    }

    function ChatSession({ sessionId, t }) {
      const [open, setOpen] = React.useState(false)
      const [data, setData] = React.useState(null)
      const [error, setError] = React.useState(undefined)
      const [draft, setDraft] = React.useState('')
      const [target, setTarget] = React.useState('')
      const [targetLost, setTargetLost] = React.useState(false)
      const [sending, setSending] = React.useState(false)
      const [sendError, setSendError] = React.useState(undefined)
      const [sendNotice, setSendNotice] = React.useState(undefined)
      const [lastSeen, setLastSeen] = React.useState(() => Date.now())
      const listRef = React.useRef(null)
      const inputRef = React.useRef(null)
      const triggerRef = React.useRef(null)
      const openRef = React.useRef(false)
      openRef.current = open
      const idBase = React.useId()
      const windowId = `${idBase}-window`

      React.useEffect(() => {
        console.debug('[dsh-group-chat] mounted', String(sessionId))
        return () => console.debug('[dsh-group-chat] unmounted', String(sessionId))
      }, [sessionId])

      const lastStateRef = React.useRef('')
      const load = React.useCallback(async () => {
        try {
          const next = await fetchState(sessionId)
          const encoded = JSON.stringify(next)
          if (encoded !== lastStateRef.current) {
            lastStateRef.current = encoded
            console.debug('[dsh-group-chat] state', encoded)
          }
          setData(next)
          setError(undefined)
          return next
        } catch (failure) {
          setError(messageOf(failure))
          return undefined
        }
      }, [sessionId])

      // One poll loop for the component's lifetime. A session that is not a
      // root stops it; a session the Host has not loaded yet keeps retrying.
      React.useEffect(() => {
        let disposed = false
        let timer
        const tick = async () => {
          let next
          try {
            next = await load()
          } finally {
            if (!disposed) {
              const stop = next !== undefined && next.isRoot !== true && next.unavailable !== true
              if (!stop) timer = setTimeout(tick, openRef.current ? 1500 : 8000)
            }
          }
        }
        tick()
        return () => {
          disposed = true
          clearTimeout(timer)
        }
      }, [load])

      const children = Array.isArray(data?.children)
        ? data.children.filter((child) => child !== null && typeof child === 'object' && typeof child.id === 'string')
        : []
      const messages = Array.isArray(data?.messages)
        ? data.messages.filter((message) => message !== null && typeof message === 'object' && typeof message.id === 'string')
        : []
      const newest = messages.length === 0 ? 0 : messages[messages.length - 1].time

      React.useEffect(() => {
        if (children.length === 0) {
          if (target !== '') {
            setTarget('')
            setTargetLost(true)
          }
          return
        }
        if (target === '') {
          if (!targetLost) setTarget(children[0].id)
          return
        }
        if (!children.some((child) => child.id === target)) {
          setTarget('')
          setTargetLost(true)
        }
      }, [children, target, targetLost])

      // Refresh as soon as the window opens, instead of waiting for the next
      // closed-window poll (up to 8 s old data).
      React.useEffect(() => {
        if (!open) return
        load()
      }, [open, load])

      React.useEffect(() => {
        if (open) setLastSeen(Date.now())
      }, [open, newest])

      React.useEffect(() => {
        if (!open || listRef.current === null) return
        listRef.current.scrollTop = listRef.current.scrollHeight
      }, [open, newest])

      // Move focus into the dialog on open and back to the trigger on close.
      React.useEffect(() => {
        if (!open) return
        inputRef.current?.focus()
        return () => {
          triggerRef.current?.focus()
        }
      }, [open])

      React.useEffect(() => {
        if (!open) return
        const onKeyDown = (event) => {
          if (event.key !== 'Escape' || event.defaultPrevented) return
          event.preventDefault()
          setOpen(false)
        }
        document.addEventListener('keydown', onKeyDown)
        return () => document.removeEventListener('keydown', onKeyDown)
      }, [open])

      const send = async () => {
        const text = draft.trim()
        if (text === '' || target === '' || sending) return
        setSending(true)
        setSendError(undefined)
        setSendNotice(undefined)
        try {
          const result = await postMessage(sessionId, target, text)
          setDraft('')
          if (result?.delivered === false) setSendNotice(t('recordedOnly'))
          await load()
        } catch (failure) {
          setSendError(messageOf(failure))
        } finally {
          setSending(false)
        }
      }

      if (data === null || data.isRoot !== true) return null
      const rootId = data.rootId

      const unread = messages.filter(
        (message) => message.from !== 'human' && message.from !== rootId && message.time > lastSeen,
      ).length
      const running = children.some((child) => child.activity === 'running')
      const triggerLabel = unread > 0 ? t('openAriaWithUnread', { count: unread }) : t('openAria')

      const trigger = h(
        'button',
        {
          key: 'trigger',
          ref: triggerRef,
          type: 'button',
          className: 'scs-trigger',
          'aria-label': triggerLabel,
          'aria-expanded': open,
          'aria-controls': open ? windowId : undefined,
          onClick: () => setOpen((current) => !current),
        },
        h(ChatIcon),
        h('span', null, t('open')),
        unread > 0
          ? h('span', { className: 'scs-badge', 'aria-hidden': true }, unread > 99 ? '99+' : String(unread))
          : null,
      )

      const windowNode = h(
        'div',
        { id: windowId, className: 'scs-window', role: 'dialog', 'aria-label': t('title') },
        h(
          'div',
          { className: 'scs-head' },
          h('span', { className: 'scs-headDot', 'data-running': running ? 'true' : 'false' }),
          h('span', { className: 'scs-title' }, t('title')),
          h('span', { className: 'scs-sub' }, t('subtitle', { count: children.length })),
          h(
            'button',
            {
              type: 'button',
              className: 'scs-close',
              'aria-label': t('close'),
              title: t('close'),
              onClick: () => setOpen(false),
            },
            '×',
          ),
        ),
        error === undefined
          ? null
          : h('div', { className: 'scs-error', style: { padding: '6px 12px' } }, t('error', { message: error })),
        h(
          'div',
          { className: 'scs-list', ref: listRef },
          messages.length === 0
            ? h('div', { className: 'scs-empty' }, t('empty'))
            : messages.map((message) => h(MessageRow, { key: message.id, message, t, rootId })),
        ),
        h(
          'div',
          { className: 'scs-compose' },
          h(
            'select',
            {
              className: 'scs-target',
              value: target,
              disabled: children.length === 0,
              'aria-label': t('target'),
              onChange: (event) => {
                setTarget(event.target.value)
                setTargetLost(false)
              },
            },
            children.length === 0
              ? h('option', { value: '' }, t('noChildren'))
              : [
                  target === ''
                    ? h('option', { key: 'pick', value: '' }, t('pickTarget'))
                    : null,
                  ...children.map((child) =>
                    h(
                      'option',
                      { key: child.id, value: child.id },
                      `${child.name}${child.activity === 'running' ? ' •' : ''}`,
                    ),
                  ),
                ],
          ),
          targetLost ? h('div', { className: 'scs-hint' }, t('targetLost')) : null,
          data.rootLive === false ? h('div', { className: 'scs-hint' }, t('rootOffline')) : null,
          h('textarea', {
            ref: inputRef,
            className: 'scs-input',
            rows: 2,
            value: draft,
            placeholder: t('placeholder'),
            'aria-label': t('placeholder'),
            onChange: (event) => setDraft(event.target.value),
            onKeyDown: (event) => {
              if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent?.isComposing) return
              event.preventDefault()
              send()
            },
          }),
          h(
            'div',
            { className: 'scs-actions' },
            sendNotice === undefined ? null : h('span', { className: 'scs-hint' }, sendNotice),
            sendError === undefined
              ? null
              : h('span', { className: 'scs-error' }, t('sendFailed', { message: sendError })),
            h(
              'button',
              {
                type: 'button',
                className: 'scs-send',
                disabled: sending || draft.trim() === '' || target === '',
                onClick: send,
              },
              t(sending ? 'sending' : 'send'),
            ),
          ),
        ),
      )

      return h(
        React.Fragment,
        null,
        h('style', { key: 'style' }, CSS),
        trigger,
        open ? ReactDOM.createPortal(windowNode, document.body) : null,
      )
    }

    /** Keep the slot entry alive when a render error occurs, and surface the error. */
    class ChatBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { failed: false }
        this.retry = this.retry.bind(this)
      }

      static getDerivedStateFromError() {
        return { failed: true }
      }

      componentDidCatch(error, info) {
        console.error('[dsh-group-chat] render failed:', error, info && info.componentStack)
      }

      retry() {
        this.setState({ failed: false })
      }

      render() {
        if (this.state.failed) {
          return h(
            'button',
            { type: 'button', className: 'scs-trigger', onClick: this.retry },
            '群聊（重试）',
          )
        }
        return this.props.children
      }
    }

    /** Keyed by Session, so a session switch remounts instead of painting stale data. */
    function ChatAction(props) {
      const t =
        typeof props.t === 'function'
          ? props.t
          : typeof props.chatText === 'function'
            ? props.chatText
            : fallbackT
      return h(ChatBoundary, null, h(ChatSession, {
        key: String(props.sessionId),
        sessionId: props.sessionId,
        t,
      }))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const dicts = {}
        for (const locale of LOCALES) dicts[locale] = locale === 'zh' ? ZH : EN
        ctx.effect(() => ctx.locale.register('dsh-group-chat', dicts), 'dsh-group-chat: dictionaries')
        const chatText = ctx.locale.bind('dsh-group-chat')
        ctx.slots.inject('conversation.session.header.actions', () =>
          ctx.slots.register(
            {
              name: 'conversation.session.header.actions',
              id: 'dsh-group-chat',
              order: 30,
              locale: 'dsh-group-chat',
              inject: () => ({ chatText }),
            },
            ChatAction,
          ),
        )
      },
    }
  },
})
