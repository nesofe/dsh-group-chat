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
      addImage: '图片',
      removeImage: '移除图片',
      image: '图片',
      imageLoadFailed: '图片加载失败',
      imageUnsupported: '仅支持 PNG / JPEG / WebP / GIF 图片',
      imageReadFailed: '读取图片失败',
      imageLimit: '每条消息最多 10 张图片，已忽略多余',
      imageTooLarge: '图片过大（最大 20MB）',
      imageTotalTooLarge: '图片总大小超出限制',
      preparing: '处理图片…',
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
      addImage: 'Image',
      removeImage: 'Remove image',
      image: 'Image',
      imageLoadFailed: 'Image failed to load',
      imageUnsupported: 'Only PNG / JPEG / WebP / GIF images are supported',
      imageReadFailed: 'Could not read the image',
      imageLimit: 'At most 10 images per message; extra files were ignored',
      imageTooLarge: 'Image is too large (20MB maximum)',
      imageTotalTooLarge: 'The total image size exceeds the limit',
      preparing: 'Preparing images…',
      openAria: 'Open subagent chat',
      openAriaWithUnread: 'Open subagent chat, {count} unread',
    }

    const CSS = [
      '.scs-trigger{display:inline-flex;align-items:center;gap:4px;height:26px;padding:0 7px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap}',
      '.scs-trigger:focus-visible,.scs-trigger:hover{color:var(--dsw-alias-label-primary);background:color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent)}',
      '.scs-trigger:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.scs-badge{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;border-radius:8px;font-size:10px;line-height:16px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-brand-primary);background:color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, transparent)}',
      '.scs-window{position:fixed;right:20px;bottom:20px;z-index:300;display:flex;flex-direction:column;width:380px;max-width:calc(100vw - 32px);height:min(520px, 72dvh);border:0.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-overlay);box-shadow:0 16px 48px rgba(0,0,0,.18);overflow:hidden;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.45}',
      'body.scs-dragging,body.scs-dragging *{user-select:none!important;-webkit-user-select:none!important}',
      'body.scs-dragging{touch-action:none}',
      '.scs-resize{position:absolute;z-index:5;background:transparent;touch-action:none;user-select:none;-webkit-user-select:none}',
      '.scs-resize-n,.scs-resize-s{left:12px;right:12px;height:7px}',
      '.scs-resize-n{top:0;cursor:ns-resize}',
      '.scs-resize-s{bottom:0;cursor:ns-resize}',
      '.scs-resize-w,.scs-resize-e{top:12px;bottom:12px;width:7px}',
      '.scs-resize-w{left:0;cursor:ew-resize}',
      '.scs-resize-e{right:0;cursor:ew-resize}',
      '.scs-resize-nw,.scs-resize-ne,.scs-resize-sw,.scs-resize-se{width:12px;height:12px}',
      '.scs-resize-nw{top:0;left:0;cursor:nwse-resize}',
      '.scs-resize-ne{top:0;right:0;cursor:nesw-resize}',
      '.scs-resize-sw{bottom:0;left:0;cursor:nesw-resize}',
      '.scs-resize-se{bottom:0;right:0;cursor:nwse-resize}',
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
      '.scs-img{display:block;max-width:100%;max-height:220px;border-radius:8px;object-fit:contain;background:color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent)}',
      '.scs-imgFail{display:block;color:var(--dsw-alias-label-secondary);font-size:11px;font-style:italic}',
      '.scs-img+.scs-text,.scs-imgs+.scs-text{margin-top:6px}',
      '.scs-imgs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px;max-width:100%;width:280px}',
      '.scs-gridImg{display:block;width:100%;height:150px;max-height:150px;border-radius:6px;object-fit:cover;background:color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent)}',
      '.scs-imgsCompact .scs-gridImg{height:120px;max-height:120px}',
      '.scs-attachments{display:flex;flex-wrap:wrap;gap:6px;padding:2px 0}',
      '.scs-attach{position:relative;display:flex;flex-direction:column;align-items:center;gap:2px;width:56px}',
      '.scs-thumb{width:56px;height:56px;object-fit:cover;border-radius:6px;border:0.5px solid var(--dsw-alias-border-l1)}',
      '.scs-attachName{max-width:56px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:10px}',
      '.scs-attachRemove{position:absolute;top:-5px;right:-5px;width:18px;height:18px;border:0;border-radius:50%;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-secondary);font-size:13px;line-height:18px;cursor:pointer;box-shadow:0 1px 3px rgba(0,0,0,.25)}',
      '.scs-attachRemove:hover{color:var(--dsw-alias-label-primary)}',
      '.scs-attachRemove:disabled{opacity:.45;cursor:default}',
      '.scs-attachRemove:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.scs-imageBtn{flex:none;height:26px;padding:0 8px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer}',
      '.scs-imageBtn:hover{background:color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);color:var(--dsw-alias-label-primary)}',
      '.scs-imageBtn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.scs-imageBtn:disabled{opacity:.45;cursor:default}',
      '.scs-fileInput{display:none}',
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

    const RESIZE_MIN_WIDTH = 320
    const RESIZE_MIN_HEIGHT = 260
    const WINDOW_MARGIN = 20
    // Edges first, corners last: corners win where they overlap.
    const RESIZE_HANDLES = ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se']
    const RESIZE_CURSOR = {
      n: 'ns-resize',
      s: 'ns-resize',
      e: 'ew-resize',
      w: 'ew-resize',
      nw: 'nwse-resize',
      se: 'nwse-resize',
      ne: 'nesw-resize',
      sw: 'nesw-resize',
    }

    function clampNumber(value, lower, upper) {
      return Math.min(Math.max(value, lower), upper)
    }

    /**
     * One axis of the resize math: the edge opposite the dragged one stays put,
     * the dragged edge stops at the 20px viewport margin, and when that margin
     * leaves less room than the minimum size the viewport wins so a narrow
     * window degrades to "fit inside" instead of going negative.
     */
    function resizeAxis(startPosition, startSize, delta, viewportSize, minSize, margin, movingStartEdge) {
      if (movingStartEdge) {
        const fixed = startPosition + startSize
        const lower = Math.min(margin, Math.max(0, fixed))
        const upper = Math.max(lower, fixed - minSize)
        const position = clampNumber(startPosition + delta, lower, upper)
        return { position, size: Math.max(0, fixed - position) }
      }
      const endLimit = Math.max(0, viewportSize - margin)
      const lower = Math.min(startPosition + minSize, endLimit)
      const upper = Math.max(lower, endLimit)
      const end = clampNumber(startPosition + startSize + delta, lower, upper)
      return { position: startPosition, size: Math.max(0, end - startPosition) }
    }

    /**
     * Pure resize math for all eight handles. Input: the rectangle captured on
     * pointer-down, the dragged edge, the pointer delta and the viewport.
     * Output: an explicit `left`/`top`/`width`/`height` rectangle inside the
     * viewport.
     */
    function resizeRect(start, edge, deltaX, deltaY, viewport, options = {}) {
      const minWidth = options.minWidth ?? RESIZE_MIN_WIDTH
      const minHeight = options.minHeight ?? RESIZE_MIN_HEIGHT
      const margin = options.margin ?? WINDOW_MARGIN
      const viewWidth = Math.max(1, viewport.width)
      const viewHeight = Math.max(1, viewport.height)
      const horizontal = edge.includes('w')
        ? resizeAxis(start.left, start.width, deltaX, viewWidth, minWidth, margin, true)
        : edge.includes('e')
          ? resizeAxis(start.left, start.width, deltaX, viewWidth, minWidth, margin, false)
          : { position: start.left, size: start.width }
      const vertical = edge.includes('n')
        ? resizeAxis(start.top, start.height, deltaY, viewHeight, minHeight, margin, true)
        : edge.includes('s')
          ? resizeAxis(start.top, start.height, deltaY, viewHeight, minHeight, margin, false)
          : { position: start.top, size: start.height }
      return { left: horizontal.position, top: vertical.position, width: horizontal.size, height: vertical.size }
    }

    const WINDOW_SIZE_STORAGE_KEY = 'dsh-group-chat/window-size/v1'

    function isUsableSize(value) {
      return typeof value === 'number' && Number.isFinite(value) && value > 0
    }

    function readSavedSize() {
      let raw
      try {
        raw = window.localStorage.getItem(WINDOW_SIZE_STORAGE_KEY)
      } catch {
        return null
      }
      if (raw === null) return null
      let parsed
      try {
        parsed = JSON.parse(raw)
      } catch {
        return null
      }
      const width = parsed?.width
      const height = parsed?.height
      if (!isUsableSize(width) || !isUsableSize(height)) return null
      return { width, height }
    }

    /**
     * Place a saved size at the bottom-right corner, clamped exactly like a
     * resize would be: minimum 320×260, 20px from every viewport edge, and a
     * narrow viewport wins over the minimum.
     */
    function fitSavedFrame(size, viewport) {
      const viewWidth = Math.max(1, viewport.width)
      const viewHeight = Math.max(1, viewport.height)
      const maxWidth = Math.max(1, viewWidth - WINDOW_MARGIN * 2)
      const maxHeight = Math.max(1, viewHeight - WINDOW_MARGIN * 2)
      const width = clampNumber(size.width, Math.min(RESIZE_MIN_WIDTH, maxWidth), maxWidth)
      const height = clampNumber(size.height, Math.min(RESIZE_MIN_HEIGHT, maxHeight), maxHeight)
      return {
        left: clampNumber(viewWidth - width - WINDOW_MARGIN, 0, Math.max(0, viewWidth - width)),
        top: clampNumber(viewHeight - height - WINDOW_MARGIN, 0, Math.max(0, viewHeight - height)),
        width,
        height,
      }
    }

    /** Initial explicit frame from localStorage; null means the CSS default. */
    function savedFrame() {
      const size = readSavedSize()
      if (size === null) return null
      return fitSavedFrame(size, { width: window.innerWidth, height: window.innerHeight })
    }

    function saveWindowSize(width, height) {
      if (!isUsableSize(width) || !isUsableSize(height)) return
      try {
        window.localStorage.setItem(WINDOW_SIZE_STORAGE_KEY, JSON.stringify({ width, height }))
      } catch (error) {
        console.debug('[dsh-group-chat] could not save window size:', error)
      }
    }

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

    const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif'
    const IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
    const IMAGE_EXTENSION_TYPES = {
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      webp: 'image/webp',
      gif: 'image/gif',
    }
    const MAX_IMAGES = 10
    const MAX_UPLOAD_BYTES = 20 * 1024 * 1024
    const MAX_BODY_BASE64 = 8 * 1024 * 1024
    // Reserve room for the JSON envelope and the fields around the base64 payloads.
    const BODY_HEADROOM = 64 * 1024
    const PER_IMAGE_DOWNSAMPLE_BYTES = 1.5 * 1024 * 1024
    // The whole batch is encoded at the first level that fits the body budget.
    const UPLOAD_LEVELS = [
      { edge: 1600, quality: 0.85 },
      { edge: 1280, quality: 0.7 },
      { edge: 1024, quality: 0.55 },
    ]

    /** The media type of a picked file: its browser type, else its extension. */
    function imageTypeOfFile(file) {
      if (IMAGE_MEDIA_TYPES.includes(file.type)) return file.type
      const dot = file.name.lastIndexOf('.')
      if (dot < 0) return undefined
      return IMAGE_EXTENSION_TYPES[file.name.slice(dot + 1).toLowerCase()]
    }

    /** Tag one image failure so the batch fallback can tell limits from encode faults. */
    function imageError(message, code) {
      const error = new Error(message)
      error.code = code
      return error
    }

    function readDataUrl(blob) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
        reader.onerror = () => reject(reader.error ?? new Error('could not read the image'))
        reader.readAsDataURL(blob)
      })
    }

    /** The base64 payload of one data URL, or the empty string for a malformed one. */
    function dataUrlBase64(dataUrl) {
      const comma = dataUrl.indexOf(',')
      return comma < 0 ? '' : dataUrl.slice(comma + 1)
    }

    function loadImageElement(url) {
      return new Promise((resolve, reject) => {
        const image = new Image()
        image.onload = () => resolve(image)
        image.onerror = () => reject(new Error('could not decode the image'))
        image.src = url
      })
    }

    function canvasToBlob(canvas, mediaType, quality) {
      return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), mediaType, quality))
    }

    /** Whether the drawn raster contains a transparent pixel. */
    function canvasHasAlpha(context, width, height) {
      try {
        const pixels = context.getImageData(0, 0, width, height).data
        for (let index = 3; index < pixels.length; index += 4) {
          if (pixels[index] < 255) return true
        }
        return false
      } catch {
        // A read failure is conservative: keep PNG so no transparency is lost.
        return true
      }
    }

    /** Release a decoded source's canvas memory as soon as it is no longer needed. */
    function releaseSource(source) {
      if (source === undefined || source.canvas === undefined) return
      source.canvas.width = 0
      source.canvas.height = 0
    }

    /**
     * Decode one picked file once and keep a <=1600px canvas as the re-encoding
     * source. GIFs stay byte-for-byte because a canvas would drop animation.
     */
    async function prepareImageSource(file, t) {
      const mediaType = imageTypeOfFile(file)
      if (mediaType === undefined) throw new Error(t('imageUnsupported'))
      const name = file.name
      if (mediaType === 'image/gif') {
        if (file.size > MAX_UPLOAD_BYTES) throw new Error(t('imageTooLarge'))
        return { kind: 'gif', key: `${Date.now()}-${Math.random()}`, name, mediaType, file }
      }
      const objectUrl = URL.createObjectURL(file)
      try {
        let image
        try {
          image = await loadImageElement(objectUrl)
        } catch {
          throw new Error(t('imageReadFailed'))
        }
        const width = image.naturalWidth || image.width
        const height = image.naturalHeight || image.height
        if (width < 1 || height < 1) throw new Error(t('imageReadFailed'))
        const edge = UPLOAD_LEVELS[0].edge
        const scale = Math.min(1, edge / Math.max(width, height))
        const canvasWidth = Math.max(1, Math.round(width * scale))
        const canvasHeight = Math.max(1, Math.round(height * scale))
        const canvas = document.createElement('canvas')
        canvas.width = canvasWidth
        canvas.height = canvasHeight
        const context = canvas.getContext('2d')
        if (context === null) throw new Error(t('imageReadFailed'))
        context.drawImage(image, 0, 0, canvasWidth, canvasHeight)
        const hasAlpha = mediaType === 'image/jpeg' ? false : canvasHasAlpha(context, canvasWidth, canvasHeight)
        return {
          kind: 'image',
          key: `${Date.now()}-${Math.random()}`,
          name,
          mediaType,
          file,
          width,
          height,
          canvas,
          canvasWidth,
          canvasHeight,
          hasAlpha,
        }
      } finally {
        URL.revokeObjectURL(objectUrl)
      }
    }

    /** Encode one source's original bytes, used when downsampling is unavailable. */
    async function encodeOriginalSource(source, t) {
      if (source.file.size > MAX_UPLOAD_BYTES) throw imageError(t('imageTooLarge'), 'IMAGE_TOO_LARGE')
      const dataUrl = await readDataUrl(source.file)
      const data = dataUrlBase64(dataUrl)
      if (data === '') throw imageError(t('imageReadFailed'), 'IMAGE_ENCODE_FAILED')
      return {
        data,
        preview: dataUrl,
        mediaType: source.mediaType,
        bytes: source.file.size,
      }
    }

    /**
     * Encode one source at one quality/size level. Level 0 keeps a small
     * already-conforming file untouched; every other path re-encodes.
     */
    async function encodeImageSource(source, level, t) {
      if (source.kind === 'gif') return encodeOriginalSource(source, t)
      const settings = UPLOAD_LEVELS[level]
      if (level === 0 && source.file.size <= PER_IMAGE_DOWNSAMPLE_BYTES
        && source.width <= settings.edge && source.height <= settings.edge) {
        return encodeOriginalSource(source, t)
      }
      const scale = Math.min(1, settings.edge / Math.max(source.width, source.height))
      const width = Math.max(1, Math.round(source.width * scale))
      const height = Math.max(1, Math.round(source.height * scale))
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      try {
        const context = canvas.getContext('2d')
        if (context === null) throw imageError(t('imageReadFailed'), 'IMAGE_ENCODE_FAILED')
        // Draw from the ≤1600px canvas, not the full-resolution source, so a
        // 12MP photo is decoded into memory only once.
        context.drawImage(source.canvas, 0, 0, width, height)
        const mediaType = source.hasAlpha ? 'image/png' : 'image/jpeg'
        const blob = await canvasToBlob(canvas, mediaType, settings.quality)
        if (blob === null || blob.size === 0) {
          throw imageError(t('imageReadFailed'), 'IMAGE_ENCODE_FAILED')
        }
        if (blob.size > MAX_UPLOAD_BYTES) throw imageError(t('imageTooLarge'), 'IMAGE_TOO_LARGE')
        const dataUrl = await readDataUrl(blob)
        const data = dataUrlBase64(dataUrl)
        if (data === '') throw imageError(t('imageReadFailed'), 'IMAGE_ENCODE_FAILED')
        return { data, preview: dataUrl, mediaType, bytes: blob.size }
      } finally {
        canvas.width = 0
        canvas.height = 0
      }
    }

    /**
     * Encode every source at one level. A canvas/encode fault falls back to the
     * original file bytes; a budget or size limit is never hidden by fallback.
     */
    async function encodeImageBatch(sources, level, t) {
      const encoded = []
      let total = 0
      for (const source of sources) {
        let image
        try {
          image = await encodeImageSource(source, level, t)
        } catch (error) {
          if (error?.code === 'IMAGE_TOO_LARGE' || source.kind === 'gif') throw error
          image = await encodeOriginalSource(source, t)
        }
        total += image.data.length
        if (total > MAX_BODY_BASE64 - BODY_HEADROOM) {
          throw imageError(t('imageTotalTooLarge'), 'IMAGE_TOTAL_TOO_LARGE')
        }
        encoded.push({ key: source.key, name: source.name, ...image })
      }
      return encoded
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

    async function postMessage(sessionId, targetId, text, images) {
      const payload = { sessionId, targetId, text }
      if (images !== undefined && images.length > 0) {
        payload.images = images.map((image) => ({
          data: image.data,
          mediaType: image.mediaType,
          name: image.name,
        }))
      }
      const { response, body } = await requestJson(
        '/api/session-chat.send',
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(payload),
        },
        20000,
      )
      if (!response.ok || body?.ok !== true) throw new Error(body?.error ?? `HTTP ${response.status}`)
      return body
    }

    /** One image in a bubble; a failed load falls back to text instead of a broken icon. */
    function MessageImage({ image, rootId, t, className }) {
      const [failed, setFailed] = React.useState(false)
      if (failed) return h('span', { className: 'scs-imgFail' }, t('imageLoadFailed'))
      return h('img', {
        className: className ?? 'scs-img',
        src: withQuery('/api/session-chat.image', { rootId, id: image.attachmentId }),
        alt: image.name ?? t('image'),
        loading: 'lazy',
        onError: () => setFailed(true),
      })
    }

    /** A single image keeps the old layout; 2–10 use a two-column grid. */
    function MessageImages({ images, rootId, t }) {
      if (images.length === 1) return h(MessageImage, { image: images[0], rootId, t, className: 'scs-img' })
      const compact = images.length >= 5
      return h(
        'div',
        { className: compact ? 'scs-imgs scs-imgsCompact' : 'scs-imgs' },
        images.map((image, index) => h(MessageImage, {
          key: `${image.attachmentId}-${index}`,
          image,
          rootId,
          t,
          className: 'scs-gridImg',
        })),
      )
    }

    /** The message's image refs, accepting both the multi-image and legacy shapes. */
    function imagesOfMessage(message) {
      const list = Array.isArray(message.images)
        ? message.images
        : (message.image === null || message.image === undefined ? [] : [message.image])
      return list.filter((image) =>
        image !== null && typeof image === 'object' && typeof image.attachmentId === 'string')
    }

    function MessageRow({ message, t, rootId }) {
      const directed = message.to !== undefined && message.to !== null
      // Only the human's and the root agent's messages sit on the right; a
      // message between two subagents is a left-side "A → B" bubble.
      const mine = directed && (message.from === 'human' || message.from === rootId)
      const who = directed
        ? `${message.from === 'human' ? t('you') : message.fromName} → ${message.toName ?? message.to}`
        : message.fromName
      const images = imagesOfMessage(message)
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
        h(
          'div',
          { className: 'scs-bubble' },
          images.length === 0 ? null : h(MessageImages, { images, rootId, t }),
          message.text === '' ? null : h('div', { className: 'scs-text' }, message.text),
        ),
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
      const [attachments, setAttachments] = React.useState([])
      const [preparing, setPreparing] = React.useState(false)
      const [target, setTarget] = React.useState('')
      const [targetLost, setTargetLost] = React.useState(false)
      const [sending, setSending] = React.useState(false)
      const [sendError, setSendError] = React.useState(undefined)
      const [sendNotice, setSendNotice] = React.useState(undefined)
      const [lastSeen, setLastSeen] = React.useState(() => Date.now())
      const [frame, setFrame] = React.useState(() => savedFrame())
      const listRef = React.useRef(null)
      const inputRef = React.useRef(null)
      const fileInputRef = React.useRef(null)
      const sourcesRef = React.useRef([])
      const triggerRef = React.useRef(null)
      const windowRef = React.useRef(null)
      const openRef = React.useRef(false)
      openRef.current = open
      const dragRef = React.useRef(null)
      const savedCursorRef = React.useRef(null)
      const idBase = React.useId()
      const windowId = `${idBase}-window`

      // Restore page-wide drag styles and drop pointer capture, at most once.
      const endResize = React.useCallback(() => {
        const drag = dragRef.current
        if (drag === null) return
        dragRef.current = null
        try {
          if (drag.target !== null && drag.target.hasPointerCapture?.(drag.pointerId)) {
            drag.target.releasePointerCapture(drag.pointerId)
          }
        } catch {
          // The handle can already be gone when the window closes mid-drag.
        }
        document.body.classList.remove('scs-dragging')
        const savedCursor = savedCursorRef.current
        if (savedCursor !== null) {
          savedCursorRef.current = null
          document.body.style.cursor = savedCursor
        }
        // Only the size is persisted; the position always comes from the
        // bottom-right anchor on the next page load. `lastFrame` is set
        // synchronously on every pointer move, so it does not lag a React
        // render that is still pending.
        const current = drag.lastFrame ?? drag.start
        saveWindowSize(current.width, current.height)
      }, [])

      const beginResize = (edge, event) => {
        if (dragRef.current !== null) return
        if (event.pointerType === 'mouse' && event.button !== 0) return
        const node = windowRef.current
        if (node === null) return
        // The first drag converts the CSS right/bottom placement into explicit
        // coordinates; every later drag keeps using them.
        const box = node.getBoundingClientRect()
        dragRef.current = {
          edge,
          start: { left: box.left, top: box.top, width: box.width, height: box.height },
          originX: event.clientX,
          originY: event.clientY,
          pointerId: event.pointerId,
          target: event.currentTarget,
        }
        setFrame(dragRef.current.start)
        event.preventDefault()
        event.stopPropagation()
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // Without capture the drag still works inside the window.
        }
        const body = document.body
        savedCursorRef.current = body.style.cursor
        body.classList.add('scs-dragging')
        body.style.cursor = RESIZE_CURSOR[edge] ?? 'default'
      }

      const moveResize = (event) => {
        const drag = dragRef.current
        if (drag === null || event.pointerId !== drag.pointerId) return
        event.preventDefault()
        const next = resizeRect(
          drag.start,
          drag.edge,
          event.clientX - drag.originX,
          event.clientY - drag.originY,
          { width: window.innerWidth, height: window.innerHeight },
        )
        drag.lastFrame = next
        setFrame(next)
      }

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

      // Escape (or any other close) during a drag must not leave the page with
      // `user-select:none` or a stuck resize cursor.
      React.useEffect(() => {
        if (!open) return
        return () => endResize()
      }, [open, endResize])

      // Free decoded canvases when the Session view unmounts.
      React.useEffect(() => () => {
        for (const source of sourcesRef.current) releaseSource(source)
        sourcesRef.current = []
      }, [])

      const removeAttachment = (key) => {
        if (preparing || sending) return
        const source = sourcesRef.current.find((entry) => entry.key === key)
        releaseSource(source)
        sourcesRef.current = sourcesRef.current.filter((entry) => entry.key !== key)
        setAttachments((current) => current.filter((entry) => entry.key !== key))
        setSendError(undefined)
      }

      /**
       * Decode, downscale, and budget the selected files. The whole batch is
       * encoded at level 0 first, then at progressively lower quality/size
       * levels until the base64 body fits; if none fits, the new files are
       * dropped and the previous selection stays untouched.
       */
      const addImages = async (files) => {
        if (sending) return
        const slots = MAX_IMAGES - sourcesRef.current.length
        if (slots <= 0) {
          setSendError(t('imageLimit'))
          return
        }
        const accepted = files.slice(0, slots)
        if (files.length > slots) setSendError(t('imageLimit'))
        setPreparing(true)
        const added = []
        let fileFailed = false
        try {
          for (const file of accepted) {
            try {
              added.push(await prepareImageSource(file, t))
            } catch (failure) {
              fileFailed = true
              setSendError(messageOf(failure))
            }
          }
          if (added.length === 0) return
          const candidates = [...sourcesRef.current, ...added]
          let encoded
          let failure
          for (let level = 0; level < UPLOAD_LEVELS.length; level += 1) {
            try {
              encoded = await encodeImageBatch(candidates, level, t)
              break
            } catch (error) {
              failure = error
            }
          }
          if (encoded === undefined) {
            for (const source of added) releaseSource(source)
            setSendError(failure === undefined ? t('imageReadFailed') : messageOf(failure))
            return
          }
          sourcesRef.current = candidates
          setAttachments(encoded)
          if (files.length <= slots && !fileFailed) setSendError(undefined)
        } finally {
          setPreparing(false)
        }
      }

      const pickImages = (event) => {
        const files = event.target.files ? Array.from(event.target.files) : []
        // Clearing lets the same file be picked again after removal.
        event.target.value = ''
        if (files.length > 0) void addImages(files)
      }

      const send = async () => {
        const text = draft.trim()
        if (preparing || sending || target === '' || (text === '' && attachments.length === 0)) return
        const totalBase64 = attachments.reduce((sum, image) => sum + image.data.length, 0)
        if (attachments.length > MAX_IMAGES || totalBase64 > MAX_BODY_BASE64 - BODY_HEADROOM) {
          setSendError(t('imageTotalTooLarge'))
          return
        }
        setSending(true)
        setSendError(undefined)
        setSendNotice(undefined)
        try {
          const result = await postMessage(sessionId, target, text, attachments)
          setDraft('')
          for (const source of sourcesRef.current) releaseSource(source)
          sourcesRef.current = []
          setAttachments([])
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

      // `frame` stays null until the first resize (or a saved size exists), so
      // the CSS right/bottom default placement is authoritative; otherwise the
      // explicit rect is.
      const windowStyle =
        frame === null
          ? undefined
          : {
              left: frame.left,
              top: frame.top,
              right: 'auto',
              bottom: 'auto',
              width: frame.width,
              height: frame.height,
              maxWidth: 'none',
              boxSizing: 'border-box',
            }

      const windowNode = h(
        'div',
        { id: windowId, ref: windowRef, className: 'scs-window', role: 'dialog', 'aria-label': t('title'), style: windowStyle },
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
          attachments.length === 0
            ? null
            : h(
                'div',
                { className: 'scs-attachments' },
                attachments.map((attachment) =>
                  h(
                    'div',
                    { className: 'scs-attach', key: attachment.key },
                    h('img', { className: 'scs-thumb', src: attachment.preview, alt: attachment.name }),
                    h('span', { className: 'scs-attachName', title: attachment.name }, attachment.name),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'scs-attachRemove',
                        'aria-label': t('removeImage'),
                        title: t('removeImage'),
                        disabled: preparing || sending,
                        onClick: () => removeAttachment(attachment.key),
                      },
                      '×',
                    ),
                  ),
                ),
              ),
          h(
            'div',
            { className: 'scs-actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'scs-imageBtn',
                'aria-label': t('addImage'),
                title: t('addImage'),
                disabled: sending || preparing,
                onClick: () => fileInputRef.current?.click(),
              },
              t('addImage'),
            ),
            h('input', {
              ref: fileInputRef,
              type: 'file',
              className: 'scs-fileInput',
              accept: IMAGE_ACCEPT,
              multiple: true,
              tabIndex: -1,
              onChange: pickImages,
            }),
            preparing ? h('span', { className: 'scs-hint' }, t('preparing')) : null,
            sendNotice === undefined ? null : h('span', { className: 'scs-hint' }, sendNotice),
            sendError === undefined
              ? null
              : h('span', { className: 'scs-error' }, t('sendFailed', { message: sendError })),
            h(
              'button',
              {
                type: 'button',
                className: 'scs-send',
                disabled: sending || preparing || (draft.trim() === '' && attachments.length === 0) || target === '',
                onClick: send,
              },
              t(sending ? 'sending' : 'send'),
            ),
          ),
        ),
        ...RESIZE_HANDLES.map((edge) =>
          h('div', {
            key: `resize-${edge}`,
            className: `scs-resize scs-resize-${edge}`,
            'aria-hidden': true,
            onPointerDown: (event) => beginResize(edge, event),
            onPointerMove: moveResize,
            onPointerUp: endResize,
            onPointerCancel: endResize,
            onLostPointerCapture: endResize,
          }),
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
