package dev.ultimatehub.android

import java.io.File

/** The Host contract's fixtures, from `test/fixtures/host-v1` in the repository. */
object Fixtures {
    val dir: File = File(requireNotNull(Fixtures::class.java.getResource("/host-v1")) { "host-v1 fixtures missing" }.toURI())

    fun read(name: String): String = File(dir, name).readText()
}
