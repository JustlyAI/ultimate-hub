import type { ErrorCode } from './contract.ts'

/** A refusal that the control API sends as the error body of docs/host-v1.md. */
export class HostError extends Error {
  readonly code: ErrorCode
  constructor(code: ErrorCode, message: string) {
    super(message)
    this.code = code
  }
}
