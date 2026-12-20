package dev.ultimatehub.android.nav

import dev.ultimatehub.android.host.PageSession
import dev.ultimatehub.android.host.PageTarget
import dev.ultimatehub.android.hub.ProjectKey
import java.net.URI
import java.net.URISyntaxException

/** What a page pane does with a navigation. */
sealed interface Navigation {
    data object Stay : Navigation

    /** A link to another known project opens that project's tab, at the conversation the link names. */
    data class Open(val key: ProjectKey, val target: PageTarget) : Navigation

    data class Browser(val url: String) : Navigation

    data object Block : Navigation
}

/** `https://host:port`, lowercase, with the default port written out. Null for anything that is not https. */
fun originOf(url: String): String? {
    val uri = try {
        URI(url)
    } catch (_: URISyntaxException) {
        return null
    }
    if (!uri.scheme.equals("https", ignoreCase = true) || uri.host.isNullOrEmpty()) return null
    val port = if (uri.port == -1) 443 else uri.port
    return "https://${uri.host.lowercase()}:$port"
}

/**
 * [pageOrigin] is the origin of the pane's project. [projects] maps the known page origins of enrolled Hosts
 * to their projects.
 */
fun navigation(url: String, pageOrigin: String, projects: Map<String, ProjectKey>): Navigation {
    val origin = originOf(url) ?: return Navigation.Block
    if (origin == originOf(pageOrigin)) return Navigation.Stay
    projects[origin]?.let { return Navigation.Open(it, targetOf(URI(url))) }
    return Navigation.Browser(url)
}

private fun targetOf(uri: URI): PageTarget {
    val query = uri.rawQuery.orEmpty().split('&').mapNotNull { part ->
        part.split('=', limit = 2).takeIf { it.size == 2 }?.let { it[0] to it[1] }
    }.toMap()
    val conversation = query["conversation"]?.toLongOrNull() ?: return PageTarget.Project
    val message = query["message"]?.toLongOrNull() ?: return PageTarget.Conversation(conversation)
    return PageTarget.Question(conversation, message)
}

/** The page cookie, set in the project's own profile. A `__Host-` cookie needs Secure, `Path=/` and no Domain. */
fun pageCookie(cookie: PageSession.Cookie, now: Long): String {
    val maxAge = maxOf(0, (cookie.expiresAt - now) / 1000)
    return "${cookie.name}=${cookie.value}; Max-Age=$maxAge; Path=/; Secure; HttpOnly; SameSite=Strict"
}
