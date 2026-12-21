import { createHmac, randomBytes } from 'node:crypto'

// Crockford's alphabet: no I, L, O, or U, so that a code typed by hand is hard to misread.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

function base32(bytes: Buffer, length: number): string {
  let text = ''
  let value = 0
  let bits = 0
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xffff
    bits += 8
    while (bits >= 5) {
      text += ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) text += ALPHABET[(value << (5 - bits)) & 31]
  return text.slice(0, length)
}

export const randomId = (length = 26) => base32(randomBytes(Math.ceil((length * 5) / 8)), length)

/** An id that only the holder of `key` can make from `text`, and that tells nothing about it. */
export const keyedId = (key: Buffer, text: string, length = 26) => base32(createHmac('sha256', key).update(text).digest(), length)

/** A bearer secret: 192 random bits. */
export const secret = (prefix: string) => `${prefix}${randomBytes(24).toString('base64url')}`
