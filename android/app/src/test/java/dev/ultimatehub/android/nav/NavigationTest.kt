package dev.ultimatehub.android.nav

import dev.ultimatehub.android.host.PageSession
import dev.ultimatehub.android.host.PageTarget
import dev.ultimatehub.android.hub.ProjectKey
import org.junit.Assert.assertEquals
import org.junit.Test

class NavigationTest {
    private val page = "https://mac-a.tail1234.ts.net:4781"
    private val other = ProjectKey("H", "OTHER")
    private val known = mapOf("https://mac-b.tail1234.ts.net:4782" to other)

    private fun decide(url: String) = navigation(url, page, known)

    @Test
    fun sameOriginStays() {
        assertEquals(Navigation.Stay, decide("https://mac-a.tail1234.ts.net:4781/?conversation=3"))
        assertEquals(Navigation.Stay, decide("https://MAC-A.tail1234.ts.net:4781/assets/x.js"))
    }

    @Test
    fun theDefaultPortIsTheSameOrigin() {
        assertEquals(Navigation.Stay, navigation("https://h.ts.net/x", "https://h.ts.net:443", emptyMap()))
    }

    @Test
    fun aKnownProjectOriginOpensItsTabAtTheLinkedTarget() {
        assertEquals(Navigation.Open(other, PageTarget.Project), decide("https://mac-b.tail1234.ts.net:4782/"))
        assertEquals(
            Navigation.Open(other, PageTarget.Conversation(12)),
            decide("https://mac-b.tail1234.ts.net:4782/?conversation=12"),
        )
        assertEquals(
            Navigation.Open(other, PageTarget.Question(12, 340)),
            decide("https://mac-b.tail1234.ts.net:4782/?conversation=12&message=340"),
        )
        assertEquals(
            Navigation.Open(other, PageTarget.Project),
            decide("https://mac-b.tail1234.ts.net:4782/?conversation=x"),
        )
    }

    @Test
    fun anotherPortOnTheSameMachineIsAnotherOrigin() {
        val url = "https://mac-a.tail1234.ts.net:4790/"
        assertEquals(Navigation.Browser(url), decide(url))
    }

    @Test
    fun otherHttpsGoesToTheBrowser() {
        val url = "https://github.com/HazAT/ultimate"
        assertEquals(Navigation.Browser(url), decide(url))
    }

    @Test
    fun everythingElseIsBlocked() {
        listOf(
            "http://mac-a.tail1234.ts.net:4781/",
            "intent://scan/#Intent;scheme=zxing;end",
            "javascript:alert(1)",
            "file:///sdcard/x",
            "content://x/y",
            "data:text/html,hi",
            "mailto:a@b.c",
            "https://",
            "not a url",
        ).forEach { assertEquals(it, Navigation.Block, decide(it)) }
    }

    @Test
    fun pageCookieIsAHostCookieThatExpiresWithTheSession() {
        val cookie = PageSession.Cookie("__Host-uh-page", "v", expiresAt = 101_000)
        assertEquals(
            "__Host-uh-page=v; Max-Age=100; Path=/; Secure; HttpOnly; SameSite=Strict",
            pageCookie(cookie, now = 1_000),
        )
        assertEquals(
            "__Host-uh-page=v; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Strict",
            pageCookie(cookie, now = 200_000),
        )
    }
}
