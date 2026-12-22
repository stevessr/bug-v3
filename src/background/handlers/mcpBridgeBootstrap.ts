import { DEFAULT_MCP_BRIDGE_SETTINGS, type McpBridgeSettings } from '@/agent/types'

const MCP_BRIDGE_SETTINGS_KEY = 'mcp-bridge-settings-v1'

let mcpBridgePromise: Promise<typeof import('./mcpBridge')> | null = null

export function loadMcpBridge(): Promise<typeof import('./mcpBridge')> {
  if (!mcpBridgePromise) {
    mcpBridgePromise = import('./mcpBridge').catch(error => {
      mcpBridgePromise = null
      throw error
    })
  }
  return mcpBridgePromise
}

async function shouldAutoConnectMcpBridge(): Promise<boolean> {
  try {
    const stored = await chrome.storage?.local?.get?.(MCP_BRIDGE_SETTINGS_KEY)
    const raw = stored?.[MCP_BRIDGE_SETTINGS_KEY] as Partial<McpBridgeSettings> | undefined
    if (!raw || typeof raw !== 'object') {
      return DEFAULT_MCP_BRIDGE_SETTINGS.autoConnect
    }
    return Boolean(raw.autoConnect)
  } catch {
    return false
  }
}

export async function setupMcpBridge(): Promise<void> {
  if (!(await shouldAutoConnectMcpBridge())) {
    return
  }
  const mod = await loadMcpBridge()
  await mod.setupMcpBridge()
}
