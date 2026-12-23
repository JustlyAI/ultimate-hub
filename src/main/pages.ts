import { createHash } from 'node:crypto'
import { type BaseWindow, type Input, shell, type WebContents, WebContentsView } from 'electron'
import { conversationAt, pageOriginOf, TITLE_BAR, type MainArea, type TabsState } from '../shared/tabs'

type Page = { view: WebContentsView; origin: string }

/** The conversation in the main frame of a root's page, and the origin that showed it. */
export type Shown = { root: string; origin: string; conversation: number }

// A port can pass from one project to another, and browser storage belongs to an origin, which includes the port.
// Without a session for each project, one project's drafts appear in another project's tab.
const partitionOf = (root: string) => `persist:${createHash('sha256').update(root).digest('hex').slice(0, 16)}`

function openExternal(url: string) {
  if (/^(https?|mailto):/.test(url)) void shell.openExternal(url)
}

/** One view for each live tab that has been opened. `sync` converges them on the state, so it is safe to repeat. */
export function createPages(
  window: BaseWindow,
  onInput: (event: Electron.Event, input: Input, from: WebContents) => void,
  pageHeight: () => number,
  sidebarWidth: () => number,
  openTab: (url: string) => boolean,
  onLoadFailed: (root: string, origin: string, reason: string) => void,
) {
  const pages = new Map<string, Page>()
  // The last proven conversation of each root. It outlives the page, so a new port or a new page opens it.
  const conversations = new Map<string, number>()
  let shown: string | null = null
  let zoom = 1

  function layout(page: Page) {
    const { width } = window.getContentBounds()
    const left = sidebarWidth()
    page.view.setBounds({ x: left, y: TITLE_BAR, width: width - left, height: pageHeight() })
  }

  function close(root: string) {
    const page = pages.get(root)
    // A page can crash or fail to load while the window closes.
    if (!page || window.isDestroyed()) return
    pages.delete(root)
    window.contentView.removeChildView(page.view)
    page.view.webContents.close()
  }

  // Another project's link opens its tab. Any other link opens in the browser.
  const leave = (url: string) => {
    if (!openTab(url)) openExternal(url)
  }

  function open(root: string, origin: string) {
    const view = new WebContentsView({ webPreferences: { partition: partitionOf(root), focusOnNavigation: false } })
    const page = { view, origin }
    const contents = view.webContents
    view.setBackgroundColor('#16181d')
    contents.setWindowOpenHandler(({ url }) => {
      leave(url)
      return { action: 'deny' }
    })
    const keepOnProject = (event: Electron.Event<Electron.WebContentsWillRedirectEventParams>) => {
      // An iframe can show any site. Only the main frame decides which project the tab shows.
      if (!event.isMainFrame || new URL(event.url).origin === page.origin) return
      event.preventDefault()
      leave(event.url)
    }
    contents.on('will-navigate', keepOnProject)
    contents.on('will-redirect', keepOnProject)
    contents.on('before-input-event', (event, input) => onInput(event, input, contents))
    // A zoom set before the first load is lost, and Chromium can remember another level for this session.
    contents.on('did-navigate', () => contents.setZoomFactor(zoom))
    // Closing the view leaves the plain background. The next scan opens the page again if the project still runs.
    contents.on('did-fail-load', (_event, code, text, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return
      close(root)
      onLoadFailed(root, page.origin, text)
    })
    contents.on('render-process-gone', () => close(root))
    pages.set(root, page)
    window.contentView.addChildView(view)
    layout(page)
    load(root, page)
  }

  function load(root: string, { view, origin }: Page) {
    const conversation = conversations.get(root)
    view.webContents.loadURL(conversation === undefined ? origin : `${origin}/?conversation=${conversation}`).catch(() => {})
  }

  return {
    /** Read this before a scan, and give it to `remember` after. */
    shownConversations: (): Shown[] =>
      [...pages].flatMap(([root, { view, origin }]) => {
        const conversation = conversationAt(view.webContents.getURL(), origin)
        return conversation === null ? [] : [{ root, origin, conversation }]
      }),
    /**
     * Keeps what the pages showed before a scan, now that the scan proved which project owns each origin. A project that
     * takes a port can answer the old tab's page before the next scan, and its conversation must not go to the old tab.
     */
    remember(state: TabsState, seen: Shown[]) {
      for (const { root, origin, conversation } of seen) if (pageOriginOf(state, root) === origin) conversations.set(root, conversation)
    },
    /** With `holdFocus`, the keyboard stays where it is, because search has it. */
    sync(state: TabsState, main: MainArea, sidebar: WebContents, holdFocus: boolean) {
      if (state.saved.zoom !== zoom) {
        zoom = state.saved.zoom
        for (const { view } of pages.values()) view.webContents.setZoomFactor(zoom)
      }
      for (const [root, page] of pages) {
        const origin = pageOriginOf(state, root)
        if (origin === null) close(root)
        else if (origin !== page.origin) {
          page.origin = origin
          load(root, page)
        }
      }
      for (const root of conversations.keys()) if (!state.saved.tabs.some((tab) => tab.root === root)) conversations.delete(root)
      let focusNewView = false
      if (main.kind === 'page' && !pages.has(main.root)) {
        focusNewView = !sidebar.isFocused()
        open(main.root, main.origin)
      }
      const next = main.kind === 'page' ? main.root : null
      for (const [root, { view }] of pages) view.setVisible(root === next)
      if (next === shown && !focusNewView) return
      shown = next
      if (holdFocus) return
      if (next) pages.get(next)?.view.webContents.focus()
      else sidebar.focus()
    },
    layout() {
      for (const page of pages.values()) layout(page)
    },
    /** Focuses the shown page, or the sidebar when no page shows. */
    focus(sidebar: WebContents) {
      const page = shown === null ? undefined : pages.get(shown)
      ;(page?.view.webContents ?? sidebar).focus()
    },
  }
}
