package dev.ultimatehub.android.ui

import android.annotation.SuppressLint
import android.content.Context
import android.view.View
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import dev.ultimatehub.android.PageUnavailable
import dev.ultimatehub.android.UhApp
import dev.ultimatehub.android.host.HostError
import dev.ultimatehub.android.host.PageSession
import dev.ultimatehub.android.host.PageTarget
import dev.ultimatehub.android.hub.ProjectKey
import dev.ultimatehub.android.nav.Navigation
import dev.ultimatehub.android.nav.navigation
import dev.ultimatehub.android.nav.originOf
import dev.ultimatehub.android.nav.pageCookie
import java.io.IOException
import kotlin.coroutines.resume
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine

sealed interface PaneState {
    data object Loading : PaneState
    data class Ready(val session: PageSession) : PaneState
    data class Unavailable(val reason: String) : PaneState
    data class Failed(val message: String) : PaneState
}

/** Each project has its own WebView profile, so cookies, storage and service workers never cross projects. */
fun profileName(key: ProjectKey) = "uh.${key.hostId}.${key.projectId}"

fun deleteProfiles(hostId: String) {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) return
    val store = ProfileStore.getInstance()
    store.allProfileNames.filter { it.startsWith("uh.$hostId.") }.forEach { store.deleteProfile(it) }
}

/**
 * One page pane. It keeps its WebView across layout changes, so a fold or unfold moves the page without a
 * reload. The WebView exists only while the pane is visible.
 */
class Pane(
    val key: ProjectKey,
    target: PageTarget,
    private val app: UhApp,
    private val scope: CoroutineScope,
    private val onNavigate: (Navigation) -> Unit,
) {
    private var target = target
    var state by mutableStateOf<PaneState>(PaneState.Loading)
        private set
    var canGoBack by mutableStateOf(false)
        private set

    /** Changes when the renderer is gone, so that the pane gets a new WebView. */
    var viewId by mutableIntStateOf(0)
        private set

    private var webView: WebView? = null
    private var job: Job? = null
    private var lastUrl: String? = null
    private var triedGeneration: String? = null
    private var triedBoot: String? = null

    /** This session came from a reload after the Host refused the page, so a second refusal stays on screen. */
    private var reloadedAfterRefusal = false

    fun webView(context: Context): WebView {
        webView?.let { existing ->
            (existing.parent as? ViewGroup)?.removeView(existing)
            return existing
        }
        return create(context).also {
            webView = it
            load()
        }
    }

    /** Gets a new page session and loads it. A new [newTarget] replaces the current page. */
    fun load(newTarget: PageTarget? = null, afterRefusal: Boolean = false) {
        reloadedAfterRefusal = afterRefusal
        if (newTarget != null) {
            target = newTarget
            lastUrl = null
        }
        job?.cancel()
        job = scope.launch {
            state = PaneState.Loading
            triedGeneration = app.hub.project(key)?.generation
            triedBoot = boot()
            state = try {
                val session = app.withUnlock { app.hub.openPage(key, target) }
                triedGeneration = session.generation
                triedBoot = boot()
                setCookie(session)
                PaneState.Ready(session).also { ready ->
                    state = ready
                    webView?.loadUrl(restoreUrl(session))
                }
            } catch (e: PageUnavailable) {
                PaneState.Unavailable(e.message.orEmpty())
            } catch (e: HostError) {
                PaneState.Failed(describe(e))
            } catch (e: IOException) {
                PaneState.Failed(describe(e))
            }
        }
    }

    /**
     * A new generation means a new process. A new boot means a restarted Host, which forgot every page
     * cookie. Either way the page needs a new session.
     */
    fun onSnapshot(generation: String?, boot: String?) {
        if (state == PaneState.Loading) return
        if (generation != triedGeneration || (boot != null && boot != triedBoot)) load()
    }

    private fun boot() = app.hub.hosts.value[key.hostId]?.snapshot?.boot

    fun goBack() {
        webView?.goBack()
    }

    fun destroy() {
        job?.cancel()
        webView?.let {
            (it.parent as? ViewGroup)?.removeView(it)
            it.destroy()
        }
        webView = null
        canGoBack = false
    }

    private fun restoreUrl(session: PageSession): String =
        lastUrl?.takeIf { originOf(it) == originOf(session.origin) } ?: (session.origin + session.path)

    // PaneView creates a pane's WebView only after it checks MULTI_PROFILE, and only a WebView leads here.
    @SuppressLint("RequiresFeature")
    private suspend fun setCookie(session: PageSession) = suspendCancellableCoroutine { done ->
        ProfileStore.getInstance().getOrCreateProfile(profileName(key)).cookieManager
            .setCookie(session.origin, pageCookie(session.cookie, System.currentTimeMillis())) { done.resume(Unit) }
    }

    @SuppressLint("SetJavaScriptEnabled", "RequiresFeature")
    private fun create(context: Context): WebView {
        ProfileStore.getInstance().getOrCreateProfile(profileName(key))
        val view = WebView(context)
        WebViewCompat.setProfile(view, profileName(key))
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportMultipleWindows(false)
            setGeolocationEnabled(false)
        }
        view.webChromeClient = WebChromeClient()
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val origin = (state as? PaneState.Ready)?.session?.origin ?: return true
                val decision = navigation(request.url.toString(), origin, app.hub.origins.value)
                if (decision == Navigation.Stay) return false
                if (request.isForMainFrame) onNavigate(decision)
                return true
            }

            // A Host that restarted refuses the old cookie with 403. Try one new session, then show its answer.
            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) {
                if (request.isForMainFrame && errorResponse.statusCode == 403 && !reloadedAfterRefusal) load(afterRefusal = true)
            }

            override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
                canGoBack = view.canGoBack()
                lastUrl = url
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                if (view === webView) {
                    destroy()
                    viewId++
                } else {
                    view.destroy()
                }
                return true
            }
        }
        return view
    }
}

@Composable
fun PaneView(pane: Pane, generation: String?, boot: String?, locked: Boolean, modifier: Modifier = Modifier) {
    Box(modifier) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            Notice(
                "Access unavailable",
                "This version of Android System WebView cannot keep projects apart. Update it to open pages.",
            )
            return@Box
        }
        LaunchedEffect(pane, generation, boot) { pane.onSnapshot(generation, boot) }
        key(pane.viewId) {
            AndroidView(
                factory = { pane.webView(it) },
                modifier = Modifier.fillMaxSize(),
                update = { it.visibility = if (locked) View.INVISIBLE else View.VISIBLE },
            )
        }
        when (val state = pane.state) {
            PaneState.Loading -> Surface(Modifier.fillMaxSize()) {
                Box(contentAlignment = Alignment.Center) { CircularProgressIndicator() }
            }
            is PaneState.Unavailable -> Notice("Access unavailable", state.reason)
            is PaneState.Failed -> Notice("Cannot open the page", state.message, "Try again") { pane.load() }
            is PaneState.Ready -> Unit
        }
    }
}

@Composable
fun Notice(title: String, text: String, action: String? = null, onAction: () -> Unit = {}) {
    Surface(Modifier.fillMaxSize()) {
        Column(
            Modifier.padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(title, style = MaterialTheme.typography.titleLarge, modifier = Modifier.semantics { heading() })
            Text(text, style = MaterialTheme.typography.bodyLarge)
            if (action != null) Button(onClick = onAction) { Text(action) }
        }
    }
}
