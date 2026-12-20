import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parseOpenQuestions, parseProcNetTcp, parseProcStart, parseProcUid, procConnection, procListeners } from '../src/main/ultimate.ts'

const fixture = (name: string) => readFileSync(new URL(`fixtures/proc/${name}`, import.meta.url), 'utf8')
const rows = [...parseProcNetTcp(fixture('tcp')), ...parseProcNetTcp(fixture('tcp6'))]

test('the TCP tables give each socket its addresses, ports, state and inode', () => {
  const byInode = new Map(rows.map((row) => [row.inode, row]))
  assert.deepEqual(byInode.get(41001), { local: { address: '127.0.0.1', port: 4747 }, remote: { address: '0.0.0.0', port: 0 }, state: 0x0a, inode: 41001 })
  assert.deepEqual(byInode.get(45001)?.remote, { address: '104.107.15.43', port: 443 })
  assert.equal(byInode.get(43001)?.local.address, '0:0:0:0:0:0:0:1')
  assert.equal(byInode.get(43002)?.local.address, '127.0.0.1', 'an IPv4 address mapped into IPv6 reads as IPv4')
  assert.equal(byInode.get(43003)?.local.address, 'fd7a:115c:a1e0:0:0:0:1234:5678')
  assert.equal(rows.length, 9, 'the header line is not a row')
})

test('a process listens on the ports of the listening sockets it holds, and on no others', () => {
  const sockets = new Map([
    [101, [41001, 99999]],
    [202, [42001]],
    [303, [41050]],
    [404, [43001, 43002]],
    [505, []],
  ])
  assert.deepEqual(
    procListeners(rows, sockets),
    new Map([
      [101, new Set([4747])],
      [202, new Set([4748])],
      [404, new Set([8080, 4749])],
    ]),
  )
})

test('the server end of a loopback connection is found by both ports', () => {
  assert.equal(procConnection(rows, 4747, 54321), 41050)
  assert.equal(procConnection(rows, 4747, 54322), null)
  assert.equal(procConnection(rows, 4748, 54321), null)
})

test('a process gives its start in ticks after boot and its effective user', () => {
  assert.equal(parseProcStart(fixture('stat')), '987654', 'a name with spaces and parentheses does not move the fields')
  assert.equal(parseProcUid(fixture('status')), 1001)
  assert.throws(() => parseProcStart('4242 (node) S 1'), /start/)
  assert.throws(() => parseProcUid('Name:\tnode\n'), /uid/)
})

test('an open question keeps its board message id, which answers it', () => {
  const board = {
    messages: [
      { id: 339, from: 12, to: 'user', reply: true, state: 'answered', at: 900, text: 'Answered?' },
      { id: 340, from: 12, to: 'user', reply: true, state: 'delivered', at: 1000, text: 'Ship it?' },
    ],
  }
  assert.deepEqual(parseOpenQuestions(board), [{ id: 340, conversation: 12, at: 1000, text: 'Ship it?' }])
  assert.throws(() => parseOpenQuestions({ messages: [{ from: 12, to: 'user', reply: true, state: 'delivered', at: 1000, text: 'No id?' }] }), /id/)
})
