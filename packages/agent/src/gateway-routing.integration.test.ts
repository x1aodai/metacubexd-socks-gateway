import type { AddressInfo, Socket } from 'node:net'
import { Buffer } from 'node:buffer'
import { once } from 'node:events'
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer as httpServer } from 'node:http'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createAgent } from './index'
import { stableNodeId } from './subscription/parse'

async function bytes(socket: Socket, length: number): Promise<Buffer> {
  for (;;) {
    const value: Buffer | null = socket.read(length)
    if (value !== null) return value
    if (socket.destroyed) throw new Error('socket closed')
    await once(socket, 'readable')
  }
}

async function upstream(label: string) {
  const server = createServer((socket) => {
    socket.setTimeout(5000, () => socket.destroy())
    socket.on('error', () => {})
    void (async () => {
      const greeting = await bytes(socket, 2)
      await bytes(socket, greeting[1]!)
      socket.write(Buffer.from([5, 0]))
      const request = await bytes(socket, 4)
      const size =
        request[3] === 3
          ? (await bytes(socket, 1))[0]!
          : request[3] === 1
            ? 4
            : 16
      await bytes(socket, size + 2)
      socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]))
      await once(socket, 'data')
      socket.end(
        `HTTP/1.1 200 OK\r\nContent-Length: ${label.length}\r\nConnection: close\r\n\r\n${label}`,
      )
    })().catch(() => socket.destroy())
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { server, port: (server.address() as AddressInfo).port }
}

async function request(
  entry: number,
  host: string,
  port = 80,
): Promise<string> {
  const socket = connect(entry, '127.0.0.1')
  socket.setTimeout(5000, () => socket.destroy(new Error('SOCKS timeout')))
  socket.on('error', () => {})
  try {
    await once(socket, 'connect')
    socket.write(Buffer.from([5, 1, 2]))
    expect(await bytes(socket, 2)).toEqual(Buffer.from([5, 2]))
    const user = Buffer.from('routing-test')
    const password = Buffer.from('routing-test-password')
    socket.write(
      Buffer.concat([
        Buffer.from([1, user.length]),
        user,
        Buffer.from([password.length]),
        password,
      ]),
    )
    expect(await bytes(socket, 2)).toEqual(Buffer.from([1, 0]))
    const domain = Buffer.from(host)
    socket.write(
      Buffer.concat([
        Buffer.from([5, 1, 0, 3, domain.length]),
        domain,
        Buffer.from([port >> 8, port & 255]),
      ]),
    )
    const reply = await bytes(socket, 10)
    if (reply[1] !== 0) throw new Error('SOCKS rejected')
    socket.write(`GET / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`)
    let response = ''
    for await (const chunk of socket) response += chunk.toString()
    if (!response.startsWith('HTTP/1.1 200'))
      throw new Error('request rejected or closed')
    return response.split('\r\n\r\n')[1] ?? ''
  } finally {
    socket.destroy()
  }
}

it.skipIf(!process.env.MIHOMO_TEST_BIN)(
  'routes through the real Windows/Linux kernel, rejects disabled exits and retains rules after restart',
  async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'gateway-routing-live-'))
    const ai = await upstream('AI')
    const general = await upstream('OVERSEAS')
    const direct = httpServer((_req, res) => res.end('DIRECT'))
    direct.listen(0, '127.0.0.1')
    await once(direct, 'listening')
    const options = {
      binaryPath: process.env.MIHOMO_TEST_BIN!,
      homeDir: dataDir,
      activeConfigPath: join(dataDir, 'active.yaml'),
      secret: 'test-controller-secret',
      gateway: { dataDir, masterKey: 'integration-test-only-key' },
    }
    let agent = createAgent(options)
    try {
      await agent.gateway.bootstrap()
      const credential = await agent.gateway.createCredential({
        username: 'routing-test',
        password: 'routing-test-password',
      })
      for (const [slot, endpoint] of [
        [3, general],
        [6, ai],
      ] as const) {
        const proxy = {
          name: `exit-${slot}`,
          type: 'socks5' as const,
          server: '127.0.0.1',
          port: endpoint.port,
        }
        const id = stableNodeId(proxy)
        await agent.gateway.appendImportedNodes([
          { id, originalName: proxy.name, proxy },
        ])
        await agent.gateway.updatePort(slot, {
          enabled: true,
          credentialIds: [credential.id],
          hops: [{ mode: 'manual', nodeIds: [id] }],
        })
      }
      const rules =
        'version: 1\ndefault: 10003\nrules:\n  - {type: DOMAIN-SUFFIX, value: ai.example, target: 10006}\n  - {type: IP-CIDR, value: 127.0.0.1/32, target: DIRECT}\n'
      await writeFile(join(dataDir, 'routing-rules.yaml'), rules)
      await agent.gateway.updatePort(1, {
        enabled: true,
        routeMode: 'rules',
        credentialIds: [credential.id],
        hops: [],
      })
      expect(await request(10001, 'chat.ai.example')).toBe('AI')
      expect(await request(10001, '1.1.1.1')).toBe('OVERSEAS')
      expect(
        await request(
          10001,
          '127.0.0.1',
          (direct.address() as AddressInfo).port,
        ),
      ).toBe('DIRECT')
      // Ordinary ports keep their fixed exit even for a domain matching an AI rule.
      expect(await request(10003, 'chat.ai.example')).toBe('OVERSEAS')
      await agent.gateway.updatePort(6, { enabled: false })
      await expect(request(10001, 'chat.ai.example')).rejects.toThrow()
      expect(await request(10001, '1.1.1.1')).toBe('OVERSEAS')
      await agent.gateway.updatePort(6, { enabled: true })
      await writeFile(join(dataDir, 'routing-rules.yaml'), 'rules: [broken')
      await expect(agent.gateway.reapply()).rejects.toThrow()
      expect(await request(10001, 'chat.ai.example')).toBe('AI')
      await agent.supervisor.dispose()
      agent = createAgent(options)
      await agent.gateway.bootstrap()
      expect(await request(10001, 'chat.ai.example')).toBe('AI')
      if (process.env.MIHOMO_TEST_GEO_DIR) {
        for (const [source, target] of [
          ['country.mmdb', 'Country.mmdb'],
          ['geosite.dat', 'GeoSite.dat'],
        ])
          await copyFile(
            join(process.env.MIHOMO_TEST_GEO_DIR, source!),
            join(dataDir, target!),
          )
        const example = await readFile(
          new URL(
            '../../../deploy/routing-rules.example.yaml',
            import.meta.url,
          ),
          'utf8',
        )
        await writeFile(join(dataDir, 'routing-rules.yaml'), example)
        await agent.gateway.reapply()
        expect(await request(10001, 'chatgpt.com')).toBe('AI')
      }
    } finally {
      await agent.supervisor.dispose()
      for (const server of [ai.server, general.server, direct]) server.close()
      if (dataDir.startsWith(join(tmpdir(), 'gateway-routing-live-')))
        await rm(dataDir, { recursive: true, force: true })
    }
  },
  120_000,
)
