import type { KernelLogLine, KernelState, MihomoSupervisor } from '@metacubexd/agent'
import { Buffer } from 'node:buffer'
import { appendFile, mkdir, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'

const MAX_BYTES = 512 * 1024

// Persist only allowlisted categories, never the kernel's raw text: it can
// contain URLs, credentials, destination hosts and upstream node names.
export function recordKernelDiagnostics(
  supervisor: MihomoSupervisor,
  dataDir: string,
): () => Promise<void> {
  const directory = join(dataDir, 'logs')
  const file = join(directory, 'kernel-diagnostics.jsonl')
  let tail = Promise.resolve()
  let pending = 0
  let closed = false

  function record(fields: object): void {
    if (closed || pending >= 100) return
    const line = `${JSON.stringify({ at: Date.now(), ...fields })}\n`
    pending++
    tail = tail
      .then(async () => {
        await mkdir(directory, { recursive: true })
        const size = await stat(file).then(
          (value) => value.size,
          (error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error
            return 0
          },
        )
        if (size + Buffer.byteLength(line) > MAX_BYTES)
          await rename(file, `${file}.previous`)
        await appendFile(file, line, { mode: 0o600 })
      })
      // A full/read-only disk must not stop the gateway or reject shutdown.
      .catch(() => {})
      .finally(() => { pending-- })
  }

  function onLog({ line }: KernelLogLine): void {
    const level = /\blevel=(warning|error|fatal)\b/i.exec(line)?.[1]?.toLowerCase()
    if (!level) return
    const kind = /certificate|\btls\b|\bx509\b/i.test(line) ? 'tls'
      : /\bdns\b|resolve|no such host/i.test(line) ? 'dns'
        : /timeout|timed out|deadline exceeded/i.test(line) ? 'timeout'
          : /refused/i.test(line) ? 'connection-refused'
            : /reset|forcibly closed|broken pipe|\beof\b/i.test(line) ? 'connection-reset'
              : /authentication|unauthorized|\bauth\b/i.test(line) ? 'authentication'
                : 'other'
    const group = /\bGW-(1000[1-9]|10010)-H([12])\b/.exec(line)
    record({ event: 'kernel-error', level, kind,
      ...(group ? { port: Number(group[1]), hop: Number(group[2]) } : {}) })
  }

  function onState(state: KernelState): void {
    record({ event: 'kernel-state', status: state.status, pid: state.pid })
  }

  supervisor.on('log', onLog)
  supervisor.on('state', onState)
  onState(supervisor.getState())
  return async () => {
    supervisor.off('log', onLog)
    supervisor.off('state', onState)
    closed = true
    await tail
  }
}
