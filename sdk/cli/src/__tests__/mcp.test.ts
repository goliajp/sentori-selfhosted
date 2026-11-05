// The MCP tool surface mirrors the /api closed loop 1:1.

import { describe, expect, test } from 'bun:test'

import { buildTools } from '../mcp.js'
import { fileURLToPath } from 'node:url'

describe('mcp tools', () => {
  const tools = buildTools()

  test('the closed loop includes durable watch', () => {
    expect(tools.map((t) => t.name).sort()).toEqual([
      'sentori_issue_attachment',
      'sentori_issue_bundle',
      'sentori_issue_list',
      'sentori_issue_note',
      'sentori_issue_read',
      'sentori_issue_resolve',
      'sentori_issue_watch',
    ])
  })

  test('every tool has a description and an object schema', () => {
    for (const t of tools) {
      expect(t.description.length).toBeGreaterThan(20)
      expect((t.inputSchema as { type?: string }).type).toBe('object')
    }
  })

  test('bundle/note/resolve require issueId', () => {
    for (const name of ['sentori_issue_bundle', 'sentori_issue_note', 'sentori_issue_resolve']) {
      const t = tools.find((x) => x.name === name)!
      expect((t.inputSchema as { required?: string[] }).required).toContain('issueId')
    }
  })
})

test('watch and evidence use the project API with credentials and lossless cursors', async () => {
  const requests: { url: URL; auth: string | null }[] = []
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url)
      requests.push({ url, auth: req.headers.get('authorization') })
      if (url.searchParams.get('format') === 'json') return Response.json({ schemaVersion: 1, evidence: { missing: ['stack'] } })
      if (url.pathname.endsWith('/bundle')) return new Response('# Evidence')
      return Response.json({ changes: [], nextCursor: 'v1:test:9223372036854775807', hasMore: false })
    },
  })
  try {
    const tools = buildTools()
    const ctx = { apiUrl: server.url.toString(), token: 'test-only' }
    const watch = tools.find((t) => t.name === 'sentori_issue_watch')!
    const bundle = tools.find((t) => t.name === 'sentori_issue_bundle')!
    const cursor = 'v1:test:9223372036854775807'
    const result = await watch.handler({ cursor, limit: 17, waitSeconds: 25 }, ctx)
    expect(result).toEqual({ changes: [], nextCursor: cursor, hasMore: false })
    expect(requests[0].url.pathname).toBe('/api/issues/watch')
    expect(requests[0].url.searchParams.get('cursor')).toBe(cursor)
    expect(requests[0].url.searchParams.get('waitSeconds')).toBe('25')
    expect(requests[0].auth).toBe('Bearer test-only')
    await bundle.handler({ issueId: 'a/b', format: 'json' }, ctx)
    expect(requests[1].url.pathname).toBe('/api/issues/a%2Fb/bundle')
    expect(requests[1].url.searchParams.get('format')).toBe('json')
    expect(await bundle.handler({ issueId: 'test' }, ctx)).toBe('# Evidence')
    for (const args of [{ waitSeconds: 26 }, { limit: 0 }, { limit: 1.5 }]) {
      await expect(watch.handler(args, ctx)).rejects.toThrow()
    }
    expect(requests).toHaveLength(3)
  } finally { server.stop(true) }
})

test('stdio negotiates, stays responsive during watch, and separates protocol and tool errors', async () => {
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      if (new URL(req.url).pathname.endsWith('/attachments/test')) {
        return new Response(Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'), { headers: { 'Content-Type': 'image/gif' } })
      }
      if (new URL(req.url).pathname.endsWith('/watch')) {
        await Bun.sleep(200)
        return Response.json({ schemaVersion: 1, changes: [], nextCursor: 'v1:test:0', hasMore: false })
      }
      return Response.json({ error: 'database_unavailable' }, { status: 503 })
    },
  })
  const source = fileURLToPath(new URL('../mcp.ts', import.meta.url))
  const requests = [
    { id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
    { id: 1, method: 'tools/call', params: { name: 'sentori_issue_watch', arguments: { waitSeconds: 1 } } },
    { id: 2, method: 'ping' },
    { id: 3, method: 'tools/call', params: { name: 'sentori_issue_list' } },
    { id: 4, method: 'tools/call', params: { name: 'sentori_issue_watch', arguments: { waitSeconds: 26 } } },
    { id: 5, method: 'unknown' },
    { id: 6, method: 'tools/call', params: { name: 'missing' } },
    { id: 7, method: 'tools/list' },
    { id: 8, method: 'tools/call', params: { name: 'sentori_issue_attachment', arguments: { issueId: 'issue', attachmentRef: 'test' } } },
  ].map((r) => JSON.stringify({ jsonrpc: '2.0', ...r })).join('\n') + '\nnull\n{broken\n'
  try {
    const child = Bun.spawn([process.execPath, '-e', `import {runMcpServer} from ${JSON.stringify(source)}; await runMcpServer({apiUrl: ${JSON.stringify(server.url.toString())}, token: 'test-only'})`], {
      stdin: new Blob([requests]), stdout: 'pipe', stderr: 'pipe',
    })
    const output = await new Response(child.stdout).text()
    expect(await child.exited).toBe(0)
    const responses = output.trim().split('\n').map((line) => JSON.parse(line))
    const byId = (id: number) => responses.find((r) => r.id === id)
    expect(byId(0).result.protocolVersion).toBe('2025-11-25')
    expect(byId(1).result.structuredContent.nextCursor).toBe('v1:test:0')
    expect(responses.indexOf(byId(2))).toBeLessThan(responses.indexOf(byId(1)))
    expect(byId(3).result.isError).toBe(true)
    expect(byId(3).result.structuredContent.error).toEqual({ code: 'database_unavailable', status: 503, retryable: true })
    expect(byId(4).result.isError).toBe(true)
    expect(byId(5).error.code).toBe(-32601)
    expect(byId(6).error.code).toBe(-32602)
    expect(byId(7).result.tools.find((t: { name: string }) => t.name === 'sentori_issue_watch').annotations.readOnlyHint).toBe(true)
    expect(byId(8).result.content[0]).toEqual({ type: 'image', mimeType: 'image/gif', data: 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==' })
    expect(responses.filter((r) => r.id === null).map((r) => r.error.code)).toEqual([-32600, -32700])
  } finally { server.stop(true) }
})

test('attachment reads are bounded even without Content-Length', async () => {
  const server = Bun.serve({
    port: 0,
    fetch() {
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(1024 * 1024))
          controller.enqueue(new Uint8Array(1))
          controller.close()
        },
      }), { headers: { 'Content-Type': 'text/plain' } })
    },
  })
  try {
    const tool = buildTools().find((t) => t.name === 'sentori_issue_attachment')!
    await expect(tool.handler({ issueId: 'i', attachmentRef: 'r' }, { apiUrl: server.url.toString(), token: 'test-only' })).rejects.toThrow('1 MiB')
  } finally { server.stop(true) }
})

test('a cancelled watch releases the request without blocking subsequent calls', async () => {
  const server = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) })
  const source = fileURLToPath(new URL('../mcp.ts', import.meta.url))
  const input = [
    { id: 1, method: 'tools/call', params: { name: 'sentori_issue_watch', arguments: { waitSeconds: 25 } } },
    { method: 'notifications/cancelled', params: { requestId: 1, reason: 'test cancellation' } },
    { id: 2, method: 'ping' },
  ].map((r) => JSON.stringify({ jsonrpc: '2.0', ...r })).join('\n') + '\n'
  try {
    const child = Bun.spawn([process.execPath, '-e', `import {runMcpServer} from ${JSON.stringify(source)}; await runMcpServer({apiUrl: ${JSON.stringify(server.url.toString())}, token: 'test-only'})`], {
      stdin: new Blob([input]), stdout: 'pipe', stderr: 'pipe',
    })
    const output = await new Response(child.stdout).text()
    expect(await child.exited).toBe(0)
    const responses = output.trim().split('\n').map((line) => JSON.parse(line))
    expect(responses).toHaveLength(2)
    expect(responses.find((r) => r.id === 1).result.isError).toBe(true)
    expect(responses.find((r) => r.id === 2).result).toEqual({})
  } finally { server.stop(true) }
})
