package dev.ultimatehub.android.pair

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.UserNotAuthenticatedException
import dev.ultimatehub.android.host.NeedsUnlock
import dev.ultimatehub.android.host.Purpose
import dev.ultimatehub.android.host.Signer
import java.io.IOException
import java.security.GeneralSecurityException
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Base64

/** How long one unlock lets the session key sign. */
const val UNLOCK_WINDOW_SECONDS = 300

/** The two device keys in Android Keystore. One pair serves every Host. */
object Keys {
    private const val SESSION = "uh-session"
    private const val ALERTS = "uh-alerts"

    private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun alias(purpose: Purpose) = if (purpose == Purpose.Session) SESSION else ALERTS

    /**
     * The SPKI DER public keys in base64, session key first. Makes the keys on first use.
     * Throws when the device has no secure lock screen, because the session key needs one.
     */
    fun publicKeys(): Pair<String, String> {
        val store = store()
        if (!store.containsAlias(SESSION)) generate(SESSION, userAuth = true)
        if (!store.containsAlias(ALERTS)) generate(ALERTS, userAuth = false)
        val encode = { alias: String -> Base64.getEncoder().encodeToString(store.getCertificate(alias).publicKey.encoded) }
        return encode(SESSION) to encode(ALERTS)
    }

    val sign: Signer = { purpose, bytes ->
        try {
            val key = store().getKey(alias(purpose), null) as PrivateKey
            Signature.getInstance("SHA256withECDSA").run {
                initSign(key)
                update(bytes)
                sign()
            }
        } catch (_: UserNotAuthenticatedException) {
            throw NeedsUnlock()
        } catch (e: GeneralSecurityException) {
            throw IOException("The device key cannot sign. Pair this Host again.", e)
        }
    }

    private fun generate(alias: String, userAuth: Boolean) {
        val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .apply {
                if (userAuth) {
                    setUserAuthenticationRequired(true)
                    setUserAuthenticationParameters(
                        UNLOCK_WINDOW_SECONDS,
                        KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL,
                    )
                    // The device credential also unlocks this key, so a new fingerprint grants nothing new.
                    setInvalidatedByBiometricEnrollment(false)
                }
            }
            .build()
        KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").run {
            initialize(spec)
            generateKeyPair()
        }
    }
}
