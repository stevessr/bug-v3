import './utils/main.ts'

import { setupOnInstalledListener } from './init'
import {
  setupMcpBridge,
  setupMessageListener,
  setupStorageChangeListener,
  setupContextMenu,
  setupPeriodicCleanup,
  setupAgentWorkflows
} from './utils/handlers'
import { setupScheduledTasks } from './handlers/scheduledTasksBootstrap'

console.log('Emoji Extension Background script loaded.')

// 必须同步初始化的核心监听（含闹钟/录制/计划任务的轻量代理监听）
setupOnInstalledListener()
setupMessageListener()
setupStorageChangeListener()
setupContextMenu()
setupPeriodicCleanup()
setupAgentWorkflows()
setupScheduledTasks()

// MCP Bridge 按需动态加载，避免阻塞核心监听注册
void Promise.resolve().then(() => {
  try {
    void setupMcpBridge()
  } catch (err) {
    console.error('[Background] Failed to initialize background modules:', err)
  }
})
