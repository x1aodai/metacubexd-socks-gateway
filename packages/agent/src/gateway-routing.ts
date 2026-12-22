import type { GatewayStateV2 } from './gateway-state'
import { Buffer } from 'node:buffer'
import { isIPv4 } from 'node:net'
import { parse } from 'yaml'

export type RoutingTarget = number | 'DIRECT' | 'REJECT'
export interface RoutingRule {
  type:
    | 'DOMAIN'
    | 'DOMAIN-SUFFIX'
    | 'DOMAIN-KEYWORD'
    | 'IP-CIDR'
    | 'GEOIP'
    | 'GEOSITE'
  value: string
  target: RoutingTarget
}
export interface RoutingRules {
  version: 1
  default: number | 'REJECT'
  rules: RoutingRule[]
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validTarget(value: unknown): value is RoutingTarget {
  return (
    value === 'DIRECT' ||
    value === 'REJECT' ||
    (Number.isInteger(value) &&
      Number(value) >= 10001 &&
      Number(value) <= 10010)
  )
}

export function validateRoutingRules(
  value: unknown,
): asserts value is RoutingRules {
  if (
    !record(value) ||
    value.version !== 1 ||
    !validTarget(value.default) ||
    value.default === 'DIRECT' ||
    !Array.isArray(value.rules) ||
    value.rules.length > 10000 ||
    Object.keys(value).some(
      (key) => !['version', 'default', 'rules'].includes(key),
    )
  )
    throw new Error('invalid routing rules')
  for (const rule of value.rules) {
    if (
      !record(rule) ||
      Object.keys(rule).some(
        (key) => !['type', 'value', 'target'].includes(key),
      ) ||
      !validTarget(rule.target) ||
      typeof rule.value !== 'string' ||
      !(rule.type === 'GEOSITE'
        ? /^[\w.:@/!\-]+$/
        : /^[\w.:@/\-]+$/
      ).test(rule.value) ||
      rule.value.length > 253 ||
      ![
        'DOMAIN',
        'DOMAIN-SUFFIX',
        'DOMAIN-KEYWORD',
        'IP-CIDR',
        'GEOIP',
        'GEOSITE',
      ].includes(String(rule.type))
    )
      throw new Error('invalid routing rule')
    if (rule.type === 'IP-CIDR') {
      const [address, prefix, extra] = rule.value.split('/')
      if (
        !isIPv4(address!) ||
        !prefix ||
        !/^\d{1,2}$/.test(prefix) ||
        Number(prefix) > 32 ||
        extra !== undefined
      )
        throw new Error('invalid routing CIDR')
    }
  }
}

export function parseRoutingRules(content: string): RoutingRules {
  try {
    if (Buffer.byteLength(content) > 1024 * 1024) throw new Error('too large')
    const value: unknown = parse(content, { maxAliasCount: 0 })
    validateRoutingRules(value)
    return value
  } catch {
    // YAML diagnostics can contain file contents. Expose only a safe message.
    throw new Error('invalid routing rules file')
  }
}

export function routingTargets(rules: RoutingRules): number[] {
  return [
    ...new Set(
      [rules.default, ...rules.rules.map((rule) => rule.target)].filter(
        (target): target is number => typeof target === 'number',
      ),
    ),
  ]
}

export function validateRoutingReferences(state: GatewayStateV2): void {
  if (state.routingRules) {
    validateRoutingRules(state.routingRules)
    for (const target of routingTargets(state.routingRules)) {
      if (
        state.ports.find((port) => port.port === target)?.routeMode === 'rules'
      )
        throw new Error('routing rules cannot reference a rule-routing entry')
    }
  }
  if (
    state.ports.some((port) => port.enabled && port.routeMode === 'rules') &&
    !state.routingRules
  )
    throw new Error('routing rules are required')
}
