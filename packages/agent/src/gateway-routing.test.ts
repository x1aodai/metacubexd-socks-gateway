import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { generateGatewayConfig } from './gateway-config'
import { parseRoutingRules } from './gateway-routing'
import {
  createInitialGatewayStateV2,
  validateGatewayStateV2,
} from './gateway-state'
import { stableNodeId } from './subscription/parse'

function stateWithRoutes() {
  const state = createInitialGatewayStateV2()
  state.credentials = [
    {
      id: 'test',
      username: 'test',
      password: 'test-only-password',
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
    },
  ]
  const proxy = {
    name: 'test-upstream',
    type: 'socks5' as const,
    server: '127.0.0.1',
    port: 21090,
  }
  const id = stableNodeId(proxy)
  state.nodeSources.manual = {
    nodes: [{ id, proxy, enabled: true }],
    excludedNodeIds: [],
  }
  for (const index of [0, 2, 8]) {
    state.ports[index]!.enabled = true
    state.ports[index]!.credentialIds = ['test']
    state.ports[index]!.hops = [{ mode: 'manual', nodeIds: [id] }]
  }
  state.ports[0]!.routeMode = 'rules'
  state.ports[0]!.hops = []
  state.routingRules = parseRoutingRules(`version: 1
default: 10003
rules:
  - { type: DOMAIN-SUFFIX, value: ai.example, target: 10009 }
  - { type: DOMAIN-SUFFIX, value: cn.example, target: DIRECT }
  - { type: IP-CIDR, value: 1.0.1.0/24, target: DIRECT }
`)
  return state
}

describe('rule-routing entry', () => {
  it('scopes ordered rules to the entry and reuses existing exit groups', () => {
    const state = stateWithRoutes()
    const config = parse(generateGatewayConfig('', state))
    expect(config.listeners[0]).not.toHaveProperty('proxy')
    expect(config.listeners[1].proxy).toBe('GW-10003-H1')
    expect(config.listeners[2].proxy).toBe('GW-10009-H1')
    expect(config.rules.slice(0, 4)).toEqual([
      'AND,((IN-NAME,gateway-socks-10001),(DOMAIN-SUFFIX,ai.example)),GW-10009-H1',
      'AND,((IN-NAME,gateway-socks-10001),(DOMAIN-SUFFIX,cn.example)),DIRECT',
      'AND,((IN-NAME,gateway-socks-10001),(IP-CIDR,1.0.1.0/24)),DIRECT',
      'IN-NAME,gateway-socks-10001,GW-10003-H1',
    ])
    expect(config.rules.at(-1)).toBe('MATCH,REJECT')
    expect(config.proxies).toHaveLength(1)
  })

  it('rejects traffic for disabled exits and follows changes to two-hop exits', () => {
    const state = stateWithRoutes()
    state.ports[8]!.enabled = false
    expect(parse(generateGatewayConfig('', state)).rules[0]).toMatch(/,REJECT$/)
    const proxy = {
      name: 'landing',
      type: 'socks5' as const,
      server: '127.0.0.1',
      port: 21091,
    }
    const id = stableNodeId(proxy)
    state.nodeSources.manual!.nodes.push({ id, proxy, enabled: true })
    state.ports[2]!.hops.push({ mode: 'manual', nodeIds: [id] })
    expect(parse(generateGatewayConfig('', state)).rules[3]).toMatch(
      /,GW-10003-H2$/,
    )
  })

  it('rejects self-reference and references to another rule entry, even when disabled', () => {
    const state = stateWithRoutes()
    state.routingRules!.default = 10001
    expect(() => validateGatewayStateV2(state)).toThrow(/routing/)
    state.routingRules!.default = 10003
    state.ports[8]!.routeMode = 'rules'
    state.ports[8]!.enabled = false
    state.ports[8]!.hops = []
    expect(() => validateGatewayStateV2(state)).toThrow(/routing/)
  })

  it('preserves non-CN GeoSite categories in scoped Mihomo rules', () => {
    const state = stateWithRoutes()
    state.routingRules = parseRoutingRules(`version: 1
default: 10003
rules:
  - { type: GEOSITE, value: category-ai-!cn, target: 10009 }
  - { type: GEOSITE, value: geolocation-!cn, target: 10003 }
`)
    expect(parse(generateGatewayConfig('', state)).rules.slice(0, 2)).toEqual([
      'AND,((IN-NAME,gateway-socks-10001),(GEOSITE,category-ai-!cn)),GW-10009-H1',
      'AND,((IN-NAME,gateway-socks-10001),(GEOSITE,geolocation-!cn)),GW-10003-H1',
    ])
  })

  it.each([
    'version: 1\ndefault: DIRECT\nrules: []',
    'version: 1\ndefault: 9090\nrules: []',
    'version: 1\ndefault: 10003\nrules: [{type: DOMAIN, value: "a),DIRECT", target: 10009}]',
    'version: 1\ndefault: 10003\nrules: [{type: IP-CIDR, value: "999.1.1.1/99", target: DIRECT}]',
    'version: 1\ndefault: 10003\nrules: []\nlisteners: []',
    'version: 1\ndefault: 10003\nrules: [{type: DOMAIN, value: "ai!example.com", target: 10009}]',
    'version: 1\ndefault: 10003\nrules: [{type: GEOSITE, value: "category-ai-!cn),DIRECT", target: 10009}]',
  ])('rejects invalid or route-injecting files', (content) => {
    expect(() => parseRoutingRules(content)).toThrow(/routing/)
  })
})
