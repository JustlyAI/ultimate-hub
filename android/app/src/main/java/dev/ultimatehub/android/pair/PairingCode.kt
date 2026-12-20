package dev.ultimatehub.android.pair

/** `uhpair:1:<dns>:<port>:<hostId>:<code>`, as `uh-host pair` shows it. */
data class PairingCode(val dns: String, val port: Int, val hostId: String, val code: String) {
    companion object {
        // Tailscale issues HTTPS certificates only for MagicDNS names under ts.net.
        private val DNS = Regex("""^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+ts\.net$""")
        private val HOST_ID = Regex("^[0-9A-Z]{26}$")
        private val CODE = Regex("^[0-9A-Z]{10}$")

        fun parse(text: String): PairingCode? {
            val parts = text.trim().split(':')
            if (parts.size != 6 || parts[0] != "uhpair" || parts[1] != "1") return null
            val dns = parts[2].lowercase()
            val port = parts[3].toIntOrNull()?.takeIf { it in 1..65535 } ?: return null
            val hostId = parts[4].uppercase()
            val code = parts[5].uppercase()
            if (!DNS.matches(dns) || !HOST_ID.matches(hostId) || !CODE.matches(code)) return null
            return PairingCode(dns, port, hostId, code)
        }
    }
}
