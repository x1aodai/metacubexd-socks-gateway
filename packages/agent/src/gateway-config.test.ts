import type { GatewayMode, GatewayStateV2, StoredNode } from './gateway-state'
import type { MihomoProxy } from './subscription/types'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { generateGatewayConfig } from './gateway-config'
import { createInitialGatewayStateV2 } from './gateway-state'
import { stableNodeId } from './subscription/parse'

function proxy(
  name: string,
  port: number,
  extra: Record<string, unknown> = {},
): MihomoProxy {
  return {
    name,
    type: 'socks5',
    server: '203.0.113.20',
    port,
    username: `upstream-${port}`,
    password: `secret-${port}`,
    ...extra,
  }
}

function storedNode(value: MihomoProxy, enabled = true): StoredNode {
  return { id: stableNodeId(value), enabled, proxy: value }
}

function tenPortState(): {
  state: GatewayStateV2
  nodes: StoredNode[]
} {
  const state = createInitialGatewayStateV2()
  const nodes = [
    storedNode(proxy('same display name', 1080)),
    storedNode(proxy('same display name', 1081)),
    storedNode(proxy('third', 1082)),
  ]
  state.nodeSources = {
    manual: { nodes, excludedNodeIds: [] },
    duplicate: {
      nodes: [
        {
          ...nodes[0]!,
          proxy: { ...nodes[0]!.proxy, name: 'renamed duplicate' },
        },
      ],
      excludedNodeIds: [],
    },
  }
  state.credentials = [
    {
      id: 'alice',
      username: 'alice',
      password: 'alice-password',
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
    },
    {
      id: 'bob',
      username: 'bob',
      password: 'bob-password',
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
    },
    {
      id: 'disabled',
      username: 'disabled',
      password: 'disabled-password',
      enabled: false,
      createdAt: 1,
      updatedAt: 1,
    },
  ]
  for (const [index, port] of state.ports.entries()) {
    const mode = ['manual', 'auto', 'failover'][index % 3] as
      'manual' | 'auto' | 'failover'
    port.enabled = true
    port.credentialIds = index % 2 === 0 ? ['alice', 'disabled'] : ['bob']
    port.hops = [
      {
        mode,
        nodeIds:
          mode === 'manual'
            ? [nodes[index % nodes.length]!.id]
            : nodes.map(({ id }) => id),
      },
    ]
  }
  return { state, nodes }
}

function rendered(base: string, state: GatewayStateV2) {
  return parse(generateGatewayConfig(base, state)) as Record<string, unknown>
}

it('requires explicit opt-in for anonymous listeners and keeps other listeners authenticated', () => {
  const { state } = tenPortState()
  state.ports[0]!.authMode = 'none'
  const config = parse(generateGatewayConfig('', state))
  expect(config.listeners[0].users).toEqual([])
  expect(config.listeners[1].users).toEqual([{ username: 'bob', password: 'bob-password' }])
  state.ports[0]!.credentialIds = []
  expect(() => generateGatewayConfig('', state)).not.toThrow()
  state.ports[0]!.authMode = 'password'
  expect(() => generateGatewayConfig('', state)).toThrow(/credential/)
  state.ports[0]!.authMode = 'invalid' as 'none'
  expect(() => generateGatewayConfig('', state)).toThrow(/authentication mode/)
})

const modeTypes: Record<GatewayMode, string> = {
  manual: 'select',
  auto: 'url-test',
  failover: 'fallback',
}

const twoHopModePairs = (
  ['manual', 'auto', 'failover'] as GatewayMode[]
).flatMap((first) =>
  (['manual', 'auto', 'failover'] as GatewayMode[]).map((second) => ({
    first,
    second,
  })),
)

function onlyFirstPorts(state: GatewayStateV2, count: number): void {
  for (const port of state.ports.slice(count)) port.enabled = false
}

function portObjects(config: Record<string, unknown>, port: number) {
  const prefix = `GW-${port}-`
  const listener = `gateway-socks-${port}`
  return {
    listeners: (config.listeners as Array<Record<string, unknown>>).filter(
      ({ name }) => name === listener,
    ),
    groups: (config['proxy-groups'] as Array<Record<string, unknown>>).filter(
      ({ name }) => typeof name === 'string' && name.startsWith(prefix),
    ),
    proxies: (config.proxies as Array<Record<string, unknown>>).filter(
      ({ name }) => typeof name === 'string' && name.startsWith(prefix),
    ),
    rules: (config.rules as string[]).filter((rule) => rule.includes(listener)),
  }
}

describe('gateway config generator', () => {
  it('keeps enabled imported nodes probeable before any listener is enabled', () => {
    const state = createInitialGatewayStateV2()
    const enabled = storedNode(proxy('imported', 1080))
    const disabled = storedNode(proxy('disabled', 1081), false)
    state.nodeSources.manual = {
      nodes: [enabled, disabled],
      excludedNodeIds: [],
    }
    const config = rendered('{}', state)

    expect(config.proxies).toEqual([
      expect.objectContaining({ name: `GW-NODE-${enabled.id}` }),
    ])
    expect(config.listeners).toEqual([])
    expect(config['proxy-groups']).toEqual([])
    expect(config.rules).toEqual(['MATCH,REJECT'])
  })

  it('generates ten isolated authenticated mixed listeners and all three group modes', () => {
    const { state, nodes } = tenPortState()
    const config = rendered('{}', state)
    const listeners = config.listeners as Array<Record<string, unknown>>
    const groups = config['proxy-groups'] as Array<Record<string, unknown>>
    const proxies = config.proxies as Array<Record<string, unknown>>

    expect(listeners).toHaveLength(10)
    for (const listener of listeners) expect(listener.type).toBe('mixed')
    expect(listeners.map(({ name }) => name)).toEqual(
      state.ports.map(({ port }) => `gateway-socks-${port}`),
    )
    expect(listeners[0]).toEqual({
      name: 'gateway-socks-10001',
      type: 'mixed',
      listen: '0.0.0.0',
      port: 10001,
      udp: false,
      proxy: 'GW-10001-H1',
      users: [{ username: 'alice', password: 'alice-password' }],
    })
    expect(listeners[1]).toMatchObject({
      name: 'gateway-socks-10002',
      proxy: 'GW-10002-H1',
      users: [{ username: 'bob', password: 'bob-password' }],
    })
    expect(groups).toHaveLength(10)
    expect(
      groups.slice(0, 3).map(({ name, type }) => ({ name, type })),
    ).toEqual([
      { name: 'GW-10001-H1', type: 'select' },
      { name: 'GW-10002-H1', type: 'url-test' },
      { name: 'GW-10003-H1', type: 'fallback' },
    ])
    expect(proxies).toHaveLength(nodes.length)
    expect(proxies.map(({ name }) => name)).toEqual(
      nodes.map(({ id }) => `GW-NODE-${id}`),
    )
    expect(new Set(proxies.map(({ name }) => name)).size).toBe(nodes.length)
    expect(config.rules).toEqual([
      ...state.ports.map(
        ({ port }) => `IN-NAME,gateway-socks-${port},GW-${port}-H1`,
      ),
      'MATCH,REJECT',
    ])
  })

  it('checks automatic candidates every minute even while idle without changing other modes', () => {
    const { state, nodes } = tenPortState()
    onlyFirstPorts(state, 3)
    state.ports[1]!.hops[0]!.mode = 'failover'
    state.ports[2]!.hops[0]!.mode = 'auto'
    const config = rendered('{}', state)
    const groups = config['proxy-groups'] as Array<Record<string, unknown>>

    expect(groups[0]).toEqual({
      name: 'GW-10001-H1',
      type: 'select',
      proxies: [`GW-NODE-${nodes[0]!.id}`, 'REJECT'],
    })
    expect(groups[1]).toEqual({
      name: 'GW-10002-H1',
      type: 'fallback',
      proxies: [...nodes.map(({ id }) => `GW-NODE-${id}`), 'REJECT'],
      url: 'https://www.gstatic.com/generate_204',
      interval: 60,
    })
    expect(groups[2]).toEqual({
      name: 'GW-10003-H1',
      type: 'url-test',
      proxies: [...nodes.map(({ id }) => `GW-NODE-${id}`), 'REJECT'],
      url: 'https://www.gstatic.com/generate_204',
      interval: 60,
      lazy: false,
      tolerance: 50,
    })
  })

  it('does not generate a listener or group for a disabled port', () => {
    const { state } = tenPortState()
    state.ports[4]!.enabled = false
    const config = rendered('{}', state)
    const serialized = JSON.stringify(config)

    expect(config.listeners).toHaveLength(9)
    expect(config['proxy-groups']).toHaveLength(9)
    expect(serialized).not.toContain('gateway-socks-10005')
    expect(serialized).not.toContain('GW-10005-H1')
  })

  it('rebuilds from a minimal safe document and discards a malicious base', () => {
    const { state } = tenPortState()
    const config = rendered(
      `
port: 7890
socks-port: 7891
mixed-port: 7892
authentication: [anonymous:unsafe]
skip-auth-prefixes: [0.0.0.0/0]
external-controller: 0.0.0.0:9090
secret: leaked-controller-secret
tun: { enable: true }
listeners:
  - { name: anonymous-http, type: http, listen: 0.0.0.0, port: 8088 }
proxies:
  - { name: old-node, type: direct }
proxy-providers:
  old-provider: { type: http, url: https://secret.example/sub }
proxy-groups:
  - { name: old-group, type: select, proxies: [DIRECT] }
rule-providers:
  old-rules: { type: http, url: https://secret.example/rules }
rules:
  - MATCH,DIRECT
`,
      state,
    )
    const serialized = JSON.stringify(config)

    expect(Object.keys(config).sort()).toEqual(
      ['ipv6', 'listeners', 'mode', 'proxies', 'proxy-groups', 'rules'].sort(),
    )
    expect(serialized).not.toContain('DIRECT')
    expect(serialized).not.toContain('old-')
    expect(serialized).not.toContain('anonymous')
    expect(serialized).not.toContain('leaked-controller-secret')
    expect(serialized).not.toContain('secret.example')
  })

  it('deduplicates stable nodes across sources despite display-name collisions', () => {
    const { state, nodes } = tenPortState()
    const config = rendered('{}', state)
    const proxies = config.proxies as Array<Record<string, unknown>>
    const firstGroup = (
      config['proxy-groups'] as Array<Record<string, unknown>>
    )[0]!

    expect(proxies).toHaveLength(3)
    expect(proxies.map(({ name }) => name)).toEqual(
      nodes.map(({ id }) => `GW-NODE-${id}`),
    )
    expect(firstGroup.proxies).toEqual([`GW-NODE-${nodes[0]!.id}`, 'REJECT'])
  })

  it.each(twoHopModePairs)(
    'maps two-hop $first/$second modes to independent Mihomo groups',
    ({ first, second }) => {
      const { state, nodes } = tenPortState()
      onlyFirstPorts(state, 1)
      state.ports[0]!.hops = [
        { mode: first, nodeIds: [nodes[0]!.id] },
        { mode: second, nodeIds: [nodes[1]!.id] },
      ]
      const config = rendered('{}', state)
      const groups = config['proxy-groups'] as Array<Record<string, unknown>>
      const listeners = config.listeners as Array<Record<string, unknown>>

      expect(groups.map(({ name, type }) => ({ name, type }))).toEqual([
        { name: 'GW-10001-H1', type: modeTypes[first] },
        { name: 'GW-10001-H2', type: modeTypes[second] },
      ])
      expect(listeners[0]).toMatchObject({ proxy: 'GW-10001-H2' })
      expect(config.rules).toEqual([
        'IN-NAME,gateway-socks-10001,GW-10001-H2',
        'MATCH,REJECT',
      ])
    },
  )

  it('creates a sanitized port-private landing clone without mutating input or global nodes', () => {
    const { state, nodes } = tenPortState()
    onlyFirstPorts(state, 1)
    const landing = storedNode(proxy('landing', 2080, { udp: true }))
    state.nodeSources.manual!.nodes.push(landing)
    state.ports[0]!.hops = [
      { mode: 'manual', nodeIds: [nodes[0]!.id] },
      { mode: 'failover', nodeIds: [landing.id] },
    ]
    const original = structuredClone(state)
    const config = rendered('{}', state)
    const proxies = config.proxies as Array<Record<string, unknown>>
    const globalNode = proxies.find(
      ({ name }) => name === `GW-NODE-${nodes[0]!.id}`,
    )
    const derivedName = `GW-10001-H2-${landing.id}`
    const derivedNode = proxies.find(({ name }) => name === derivedName)
    const { name: _name, udp: _udp, ...connection } = landing.proxy

    expect(proxies).toHaveLength(nodes.length + 1)
    expect(globalNode).not.toHaveProperty('dialer-proxy')
    expect(derivedNode).toEqual({
      ...connection,
      name: derivedName,
      'dialer-proxy': 'GW-10001-H1',
    })
    expect(state).toEqual(original)
    expect(JSON.stringify(config)).not.toContain('DIRECT')
    expect(JSON.stringify(config)).not.toContain('"udp":true')
  })

  it('reuses nodes across ports and roles with collision-free private clones', () => {
    const { state, nodes } = tenPortState()
    onlyFirstPorts(state, 3)
    state.ports[0]!.hops = [
      { mode: 'manual', nodeIds: [nodes[0]!.id] },
      { mode: 'manual', nodeIds: [nodes[1]!.id] },
    ]
    state.ports[1]!.hops = [
      { mode: 'manual', nodeIds: [nodes[2]!.id] },
      { mode: 'auto', nodeIds: [nodes[1]!.id] },
    ]
    state.ports[2]!.hops = [
      { mode: 'failover', nodeIds: [nodes[1]!.id] },
      { mode: 'manual', nodeIds: [nodes[0]!.id] },
    ]
    const config = rendered('{}', state)
    const proxies = config.proxies as Array<Record<string, unknown>>
    const names = proxies.map(({ name }) => name)

    expect(proxies).toHaveLength(6)
    expect(new Set(names).size).toBe(6)
    expect(names).toEqual(
      expect.arrayContaining([
        `GW-NODE-${nodes[0]!.id}`,
        `GW-NODE-${nodes[1]!.id}`,
        `GW-NODE-${nodes[2]!.id}`,
        `GW-10001-H2-${nodes[1]!.id}`,
        `GW-10002-H2-${nodes[1]!.id}`,
        `GW-10003-H2-${nodes[0]!.id}`,
      ]),
    )
    expect(
      proxies.find(({ name }) => name === `GW-10002-H2-${nodes[1]!.id}`),
    ).toMatchObject({ 'dialer-proxy': 'GW-10002-H1' })
    expect(
      proxies
        .filter(({ name }) => String(name).startsWith('GW-NODE-'))
        .every((item) => !('dialer-proxy' in item)),
    ).toBe(true)
  })

  it('rejects overlapping candidates in consecutive hops', () => {
    const { state, nodes } = tenPortState()
    onlyFirstPorts(state, 1)
    state.ports[0]!.hops = [
      { mode: 'auto', nodeIds: [nodes[0]!.id, nodes[1]!.id] },
      { mode: 'failover', nodeIds: [nodes[1]!.id, nodes[2]!.id] },
    ]

    expect(() => generateGatewayConfig('{}', state)).toThrow(
      /same node in consecutive hops/i,
    )
  })

  it('keeps another port related objects byte-for-byte stable when one port changes', () => {
    const { state, nodes } = tenPortState()
    onlyFirstPorts(state, 2)
    state.ports[0]!.hops = [
      { mode: 'manual', nodeIds: [nodes[0]!.id] },
      { mode: 'manual', nodeIds: [nodes[1]!.id] },
    ]
    state.ports[1]!.hops = [
      { mode: 'manual', nodeIds: [nodes[2]!.id] },
      { mode: 'manual', nodeIds: [nodes[1]!.id] },
    ]
    const before = rendered('{}', state)
    state.ports[0]!.hops[1] = {
      mode: 'auto',
      nodeIds: [nodes[2]!.id],
    }
    const after = rendered('{}', state)

    expect(portObjects(after, 10002)).toEqual(portObjects(before, 10002))
  })

  it('rejects an enabled port whose candidates are all disabled', () => {
    const { state } = tenPortState()
    for (const source of Object.values(state.nodeSources)) {
      for (const node of source.nodes) node.enabled = false
    }

    expect(() => rendered('{}', state)).toThrow(/enabled node candidate/i)
  })

  it('rejects imported route-control fields instead of honoring them', () => {
    const { state } = tenPortState()
    const unsafe = storedNode(
      proxy('unsafe', 3000, { 'dialer-proxy': 'DIRECT' }),
    )
    state.nodeSources = {
      manual: { nodes: [unsafe], excludedNodeIds: [] },
    }
    for (const port of state.ports) {
      port.hops = [{ mode: 'manual', nodeIds: [unsafe.id] }]
    }

    expect(() => generateGatewayConfig('{}', state)).toThrow(
      /route-control field dialer-proxy/i,
    )
  })

  it.each(['direct', 'reject'])(
    'rejects decrypted nodes with unsupported runtime type %s',
    (type) => {
      const { state } = tenPortState()
      const unsafeProxy = proxy('unsafe-type', 3000) as unknown as Record<
        string,
        unknown
      >
      unsafeProxy.type = type
      const unsafe = storedNode(unsafeProxy as unknown as MihomoProxy)
      state.nodeSources = {
        manual: { nodes: [unsafe], excludedNodeIds: [] },
      }
      for (const port of state.ports) {
        port.hops = [{ mode: 'manual', nodeIds: [unsafe.id] }]
      }

      expect(() => generateGatewayConfig('{}', state)).toThrow(
        new RegExp(`unsupported proxy type ${type}`, 'i'),
      )
    },
  )

  it('removes node udp flags and always writes listener udp false', () => {
    const state = createInitialGatewayStateV2()
    const udpNode = storedNode(proxy('udp-node', 1080, { udp: true }))
    state.nodeSources = {
      manual: { nodes: [udpNode], excludedNodeIds: [] },
    }
    state.credentials = [
      {
        id: 'alice',
        username: 'alice',
        password: 'alice-password',
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
      },
    ]
    state.ports[0] = {
      ...state.ports[0]!,
      enabled: true,
      credentialIds: ['alice'],
      hops: [{ mode: 'manual', nodeIds: [udpNode.id] }],
    }
    const config = rendered('{}', state)
    const emittedNode = (config.proxies as Array<Record<string, unknown>>)[0]!
    const listener = (config.listeners as Array<Record<string, unknown>>)[0]!

    expect(emittedNode.udp).toBeUndefined()
    expect(listener.udp).toBe(false)
    expect(JSON.stringify(config)).not.toContain('"udp":true')
  })

  it('validates state before generating config', () => {
    const { state } = tenPortState()
    state.ports[0]!.port = 11001
    expect(() => generateGatewayConfig('{}', state)).toThrow(/fixed port/i)
  })
})
