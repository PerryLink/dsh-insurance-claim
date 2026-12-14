/**
 * Shared test helpers for dsh-insurance-claim.
 *
 * `assertSupportedSchema` / `schemaErrors` mirror the JSON-Schema subset that
 * DSH enforces for tool parameters and outputs: one scalar `type` per node (or
 * exact-one `oneOf`), object `properties`/`required`/boolean
 * `additionalProperties`, array `items`, scalar `enum`/`const`, plus
 * annotations (description/title/default/examples). No `$ref`, `minimum`,
 * `pattern`, type arrays, `anyOf`, or `allOf`. A separate probe against the
 * DSH checkout's own validator is recorded in the delivery report.
 */
import assert from 'node:assert/strict'
import { apply } from '../index.js'

const SCHEMA_KEYWORDS = new Set([
  'type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const',
  'description', 'title', 'default', 'examples',
])
const ONE_OF_SIBLING_CONSTRAINTS = ['properties', 'required', 'additionalProperties', 'items', 'enum', 'const']
const SCALAR_TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])

function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && !Object.is(value, -0)
}

function isScalar(value) {
  return value === null || typeof value === 'string' || (isFiniteNumber(value)) || typeof value === 'boolean'
}

function scalarMatches(type, value) {
  switch (type) {
    case 'string': return typeof value === 'string'
    case 'number': return isFiniteNumber(value)
    case 'integer': return isFiniteNumber(value) && Number.isInteger(value)
    case 'boolean': return typeof value === 'boolean'
    case 'null': return value === null
    case 'object': return isPlainObject(value)
    case 'array': return Array.isArray(value)
    default: return false
  }
}

/** Assert that a schema uses only keywords/types accepted by the DSH tool schema subset. */
export function assertSupportedSchema(schema, path = 'schema') {
  assert.ok(isPlainObject(schema), `${path}: schema must be an object`)
  for (const key of Object.keys(schema)) {
    assert.ok(SCHEMA_KEYWORDS.has(key), `${path}: unsupported keyword "${key}"`)
  }
  assert.ok(typeof schema.description === 'undefined' || typeof schema.description === 'string', `${path}.description must be a string`)
  assert.ok(typeof schema.title === 'undefined' || typeof schema.title === 'string', `${path}.title must be a string`)

  if (schema.oneOf !== undefined) {
    assert.ok(!Object.hasOwn(schema, 'type'), `${path}: cannot declare both type and oneOf`)
    for (const key of ONE_OF_SIBLING_CONSTRAINTS) {
      assert.ok(!Object.hasOwn(schema, key), `${path}.${key} is not supported beside oneOf`)
    }
    assert.ok(Array.isArray(schema.oneOf) && schema.oneOf.length >= 2, `${path}.oneOf needs at least two branches`)
    schema.oneOf.forEach((branch, index) => assertSupportedSchema(branch, `${path}.oneOf[${index}]`))
    return
  }

  if (schema.type !== undefined) {
    assert.ok(SCALAR_TYPES.has(schema.type), `${path}.type must be one scalar type`)
  } else {
    for (const key of ONE_OF_SIBLING_CONSTRAINTS) {
      assert.ok(!Object.hasOwn(schema, key), `${path}.${key} requires type or oneOf`)
    }
    return
  }

  const allowedFor = {
    properties: ['object'],
    required: ['object'],
    additionalProperties: ['object'],
    items: ['array'],
    enum: ['string', 'number', 'integer', 'boolean', 'null'],
    const: ['string', 'number', 'integer', 'boolean', 'null'],
  }
  for (const [key, types] of Object.entries(allowedFor)) {
    if (Object.hasOwn(schema, key)) {
      assert.ok(types.includes(schema.type), `${path}.${key} is not supported on type "${schema.type}"`)
    }
  }

  if (schema.properties !== undefined) {
    assert.ok(isPlainObject(schema.properties), `${path}.properties must be an object`)
    for (const [key, child] of Object.entries(schema.properties)) {
      assertSupportedSchema(child, `${path}.properties.${key}`)
    }
  }
  if (schema.required !== undefined) {
    assert.ok(Array.isArray(schema.required), `${path}.required must be an array`)
    for (const key of schema.required) {
      assert.ok(Object.hasOwn(schema.properties ?? {}, key), `${path}.required names undeclared property "${key}"`)
    }
  }
  if (schema.additionalProperties !== undefined) {
    assert.equal(typeof schema.additionalProperties, 'boolean', `${path}.additionalProperties must be a boolean`)
  }
  if (schema.items !== undefined) assertSupportedSchema(schema.items, `${path}.items`)
  if (schema.enum !== undefined) {
    assert.ok(Array.isArray(schema.enum) && schema.enum.length > 0, `${path}.enum must be a non-empty array`)
    for (const entry of schema.enum) {
      assert.ok(scalarMatches(schema.type, entry), `${path}.enum must contain ${schema.type} values`)
    }
  }
  if (schema.const !== undefined) {
    assert.ok(scalarMatches(schema.type, schema.const), `${path}.const must be a ${schema.type} value`)
  }
}

/** Validate a value against the schema subset; returns a list of violation strings. */
export function schemaErrors(schema, value, path = 'value') {
  const errors = []
  validate(schema, value, path, errors)
  return errors
}

function validate(schema, value, path, errors) {
  if (!isPlainObject(schema)) {
    errors.push(`${path}: invalid schema`)
    return
  }
  if (schema.oneOf !== undefined) {
    const matches = schema.oneOf.filter((branch) => schemaErrors(branch, value, path).length === 0).length
    if (matches !== 1) errors.push(`${path}: expected exactly one oneOf branch to match, got ${matches}`)
    return
  }
  if (schema.const !== undefined && value !== schema.const) errors.push(`${path}: must equal const`)
  if (schema.enum !== undefined && !schema.enum.includes(value)) errors.push(`${path}: value is not in enum`)
  if (schema.type !== undefined && !scalarMatches(schema.type, value)) {
    errors.push(`${path}: expected type ${schema.type}`)
    return
  }
  if (schema.type === 'object') {
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) errors.push(`${path}.${key}: missing required property`)
    }
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      if (Object.hasOwn(value, key)) validate(child, value[key], `${path}.${key}`, errors)
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(schema.properties ?? {}, key)) errors.push(`${path}.${key}: additional property is not allowed`)
      }
    }
  }
  if (schema.type === 'array' && schema.items !== undefined) {
    value.forEach((entry, index) => validate(schema.items, entry, `${path}[${index}]`, errors))
  }
}

/** Build a fake Cordis context with `tools.register` and `effect`. */
export function mockContext() {
  const tools = new Map()
  const effects = []
  const ctx = {
    tools: {
      register(tool) {
        tools.set(tool.name, tool)
        return () => { tools.delete(tool.name) }
      },
    },
    effect(fn, label) {
      const cleanup = fn()
      effects.push({ label, cleanup })
      return () => { if (typeof cleanup === 'function') cleanup() }
    },
  }
  return { ctx, tools, effects }
}

/** Apply the plugin to a fresh mock context. */
export function setupPlugin(config) {
  const mock = mockContext()
  if (config === undefined) apply(mock.ctx)
  else apply(mock.ctx, config)
  return mock
}

/**
 * Execute one registered tool and validate its output/render against the
 * declared schemas. Mirrors DSH: output schema is enforced on the canonical
 * value and `render` must return text content blocks.
 */
export async function callTool(tools, toolName, args = {}, exec = {}) {
  const tool = tools.get(toolName)
  assert.ok(tool, `tool ${toolName} must be registered`)
  assertSupportedSchema(tool.parameters, `${toolName}.parameters`)
  assertSupportedSchema(tool.output.schema, `${toolName}.output.schema`)
  const value = await tool.execute(args, exec)
  assert.ok(isPlainObject(value), `${toolName} output must be a plain object`)
  const errors = schemaErrors(tool.output.schema, value)
  assert.deepEqual(errors, [], `${toolName} output schema mismatch: ${errors.join('; ')}`)
  const blocks = tool.output.render(args, value)
  assert.ok(Array.isArray(blocks) && blocks.length > 0, `${toolName} render must return content blocks`)
  for (const block of blocks) {
    assert.equal(block.type, 'text')
    assert.equal(typeof block.text, 'string')
  }
  return { value, text: blocks.map((block) => block.text).join('\n'), tool }
}
