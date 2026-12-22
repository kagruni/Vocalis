import { useEffect, useState } from 'react'
import type { McpInfo } from '@shared/types'
import { bridge } from '../../../shared/bridge'
import { Section } from '../../components'

/** The MCP configuration other assistants need to read meeting notes and to-dos. */
export function IntegrationsTab() {
  const [mcp, setMcp] = useState<McpInfo | null>(null)
  const [mcpCopied, setMcpCopied] = useState(false)
  useEffect(() => void bridge.invoke('mcp:info').then(setMcp), [])
  return (
    <Section title="Connect other AI tools">
      <p className="card-note is-first">
        Your meeting notes and to-dos can be read by any assistant that supports the Model Context Protocol, such as Claude Desktop
        or Claude Code. Add this to that tool's MCP configuration. Everything stays on this computer.
      </p>
      {mcp && (
        <div className="snippet">
          <pre>{mcp.config}</pre>
          <button
            type="button"
            className="button"
            onClick={() => {
              void bridge.invoke('clipboard:write', mcp.config)
              setMcpCopied(true)
              setTimeout(() => setMcpCopied(false), 1500)
            }}
          >
            {mcpCopied ? 'Copied' : 'Copy'}
          </button>
        </div>
      )}
    </Section>
  )
}
