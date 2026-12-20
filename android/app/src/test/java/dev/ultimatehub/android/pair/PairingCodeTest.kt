package dev.ultimatehub.android.pair

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PairingCodeTest {
    private val hostId = "7KQ2M4XN9B3VZRT6YCPWD8HJKF"

    @Test
    fun parsesTheContractExample() {
        assertEquals(
            PairingCode("mac-a.tail1234.ts.net", 4780, hostId, "K7M2QX9TBR"),
            PairingCode.parse("uhpair:1:mac-a.tail1234.ts.net:4780:$hostId:K7M2QX9TBR"),
        )
    }

    @Test
    fun acceptsTypedInputWithSpacesAndCase() {
        assertEquals(
            PairingCode("mac-a.tail1234.ts.net", 4780, hostId, "K7M2QX9TBR"),
            PairingCode.parse("  uhpair:1:Mac-A.tail1234.ts.net:4780:${hostId.lowercase()}:k7m2qx9tbr\n"),
        )
    }

    @Test
    fun rejectsMalformedStrings() {
        listOf(
            "",
            "uhpair:1:mac-a.tail1234.ts.net:4780:$hostId",
            "uhpair:2:mac-a.tail1234.ts.net:4780:$hostId:K7M2QX9TBR",
            "uhpair:1:mac-a.tail1234.ts.net:4780:$hostId:K7M2QX9TBR:extra",
            "pair:1:mac-a.tail1234.ts.net:4780:$hostId:K7M2QX9TBR",
            "uhpair:1:example.com:4780:$hostId:K7M2QX9TBR",
            "uhpair:1:ts.net:4780:$hostId:K7M2QX9TBR",
            "uhpair:1:-bad.tail1234.ts.net:4780:$hostId:K7M2QX9TBR",
            "uhpair:1:mac-a.tail1234.ts.net:0:$hostId:K7M2QX9TBR",
            "uhpair:1:mac-a.tail1234.ts.net:65536:$hostId:K7M2QX9TBR",
            "uhpair:1:mac-a.tail1234.ts.net:port:$hostId:K7M2QX9TBR",
            "uhpair:1:mac-a.tail1234.ts.net:4780:SHORT:K7M2QX9TBR",
            "uhpair:1:mac-a.tail1234.ts.net:4780:$hostId:K7M2",
            "uhpair:1:mac-a.tail1234.ts.net:4780:$hostId:K7M2QX9TB!",
            "https://mac-a.tail1234.ts.net:4780/",
        ).forEach { assertNull(it, PairingCode.parse(it)) }
    }
}
