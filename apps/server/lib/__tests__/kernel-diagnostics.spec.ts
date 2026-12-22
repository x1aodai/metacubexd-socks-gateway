import type { MihomoSupervisor } from '@metacubexd/agent'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { recordKernelDiagnostics } from '../kernel-diagnostics'

const directories: string[] = []
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-diagnostics-'))
  directories.push(directory)
  const emitter = new EventEmitter()
  const supervisor = Object.assign(emitter, {
    getState: () => ({ status: 'running', pid: 123, secret: 'controller-secret' }),
  }) as unknown as MihomoSupervisor
  return { directory, emitter, supervisor, file: join(directory, 'logs', 'kernel-diagnostics.jsonl') }
}
afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe('kernel diagnostics', () => {
  it('keeps categories and lifecycle only, with no raw secrets or hosts', async () => {
    const { directory, emitter, supervisor, file } = await fixture()
    const close = recordKernelDiagnostics(supervisor, directory)
    emitter.emit('log', { line: 'level=info msg=ordinary traffic', ts: 1 })
    emitter.emit('log', { line: 'level=warning msg="GW-10003-H1 TLS handshake failed https://user:password@private.example/?token=abc"', ts: 2 })
    emitter.emit('state', { status: 'errored', pid: 123, secret: 'private-key', lastError: 'private.example' })
    await close()
    const text = await readFile(file, 'utf8')
    const entries = text.trim().split('\n').map(line => JSON.parse(line))
    expect(entries).toHaveLength(3)
    expect(entries[1]).toMatchObject({ event: 'kernel-error', level: 'warning', kind: 'tls', port: 10003, hop: 1 })
    expect(entries[2]).toMatchObject({ event: 'kernel-state', status: 'errored' })
    for (const secret of ['private.example', 'password', 'private-key', 'controller-secret', 'token', 'ordinary traffic'])
      expect(text).not.toContain(secret)
    emitter.emit('log', { line: 'level=error msg=timeout' })
    expect(emitter.listenerCount('log')).toBe(0)
    expect(emitter.listenerCount('state')).toBe(0)
    expect(await readFile(file, 'utf8')).toBe(text)
  })

  it.each([
    ['resolve failed: no such host', 'dns'],
    ['context deadline exceeded', 'timeout'],
    ['connection refused', 'connection-refused'],
    ['connection reset by peer', 'connection-reset'],
    ['authentication failed', 'authentication'],
    ['unexpected kernel condition', 'other'],
    ['SOCKS handshake failed', 'other'],
  ])('categorizes %s without keeping the message', async (message, kind) => {
    const { directory, emitter, supervisor, file } = await fixture()
    const close = recordKernelDiagnostics(supervisor, directory)
    emitter.emit('log', { line: `level=error msg="${message}"` })
    await close()
    expect(JSON.parse((await readFile(file, 'utf8')).trim().split('\n')[1]!)).toMatchObject({ kind })
  })

  it('rotates to a single previous file and bounds queued records', async () => {
    const { directory, emitter, supervisor, file } = await fixture()
    await mkdir(join(directory, 'logs'))
    await writeFile(file, 'x'.repeat(512 * 1024))
    await writeFile(`${file}.previous`, 'old previous')
    const close = recordKernelDiagnostics(supervisor, directory)
    for (let i = 0; i < 1000; i++) emitter.emit('log', { line: 'level=error msg=timeout' })
    await close()
    expect((await readFile(`${file}.previous`, 'utf8')).length).toBe(512 * 1024)
    expect((await readFile(file, 'utf8')).trim().split('\n').length).toBeLessThanOrEqual(100)
  })

  it('does not break the gateway when the log directory cannot be created', async () => {
    const { directory, supervisor } = await fixture()
    await writeFile(join(directory, 'logs'), 'not a directory')
    const close = recordKernelDiagnostics(supervisor, directory)
    await expect(close()).resolves.toBeUndefined()
  })
})
