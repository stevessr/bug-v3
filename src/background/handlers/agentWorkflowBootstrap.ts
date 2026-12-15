import type { BackgroundMessage, MessageResponse } from '@/types/messages'

const AGENT_BROWSER_WORKFLOWS_STORAGE_KEY = 'ai-agent-browser-workflows-v1'
const AGENT_WORKFLOW_SCHEDULES_STORAGE_KEY = 'ai-agent-workflow-schedules-v1'
const RECORDING_SESSION_STORAGE_KEY = 'ai-agent-recording-session-v1'
const WORKFLOW_ALARM_PREFIX = 'agent-workflow-schedule:'

let workflowsModulePromise: Promise<typeof import('./agentWorkflows')> | null = null

function loadAgentWorkflows() {
  if (!workflowsModulePromise) {
    workflowsModulePromise = import('./agentWorkflows').catch(error => {
      workflowsModulePromise = null
      throw error
    })
  }
  return workflowsModulePromise
}

async function readRawRecordingSession(): Promise<unknown> {
  const storage = chrome.storage?.session || chrome.storage?.local
  if (!storage?.get) return null
  try {
    const result = await storage.get(RECORDING_SESSION_STORAGE_KEY)
    return result?.[RECORDING_SESSION_STORAGE_KEY] ?? null
  } catch {
    return null
  }
}

async function hasStoredWorkflowSchedulesOrAlarms(): Promise<boolean> {
  try {
    const stored = await chrome.storage?.local?.get(AGENT_WORKFLOW_SCHEDULES_STORAGE_KEY)
    const rawSchedules = stored?.[AGENT_WORKFLOW_SCHEDULES_STORAGE_KEY]
    if (Array.isArray(rawSchedules) && rawSchedules.length > 0) {
      return true
    }
  } catch {
    /* ignore */
  }

  try {
    const alarms = await chrome.alarms?.getAll?.()
    if (Array.isArray(alarms) && alarms.some(a => a.name.startsWith(WORKFLOW_ALARM_PREFIX))) {
      return true
    }
  } catch {
    /* ignore */
  }

  return false
}

export async function handleAgentWorkflowRequest(
  message: BackgroundMessage,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: MessageResponse) => void
): Promise<void> {
  try {
    // 热路径快速返回：绝大多数页面加载都会发送 AGENT_RECORDING_CONTENT_READY，
    // 未处于录制状态时无需加载完整的 Agent 工作流/动作执行引擎。
    if (message.type === 'AGENT_RECORDING_CONTENT_READY') {
      const rawSession = await readRawRecordingSession()
      if (!rawSession) {
        sendResponse({ success: true, data: { active: false, session: null } })
        return
      }
    } else if (message.type === 'AGENT_RECORDING_STATUS') {
      const rawSession = await readRawRecordingSession()
      if (!rawSession) {
        sendResponse({ success: true, data: null })
        return
      }
    }

    const mod = await loadAgentWorkflows()
    await mod.handleAgentWorkflowRequest(message, sender, sendResponse)
  } catch (error) {
    sendResponse({
      success: false,
      error: error instanceof Error ? error.message : '工作流操作失败'
    })
  }
}

export function setupAgentWorkflows(): void {
  if (chrome.tabs?.onUpdated) {
    chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
      if (!changeInfo.url) return
      void (async () => {
        if (!(await readRawRecordingSession())) return
        const mod = await loadAgentWorkflows()
        await mod.handleRecordedTabNavigation(tabId, changeInfo.url as string)
      })().catch(error => {
        console.error('[AgentWorkflows] Failed to record tab navigation:', error)
      })
    })
  }

  if (chrome.tabs?.onRemoved) {
    chrome.tabs.onRemoved.addListener(tabId => {
      void (async () => {
        if (!(await readRawRecordingSession())) return
        const mod = await loadAgentWorkflows()
        await mod.handleRecordedTabRemoved(tabId)
      })().catch(error => {
        console.error('[AgentWorkflows] Failed to handle tab removal:', error)
      })
    })
  }

  if (chrome.alarms?.onAlarm) {
    chrome.alarms.onAlarm.addListener(alarm => {
      if (!alarm.name.startsWith(WORKFLOW_ALARM_PREFIX)) return
      void loadAgentWorkflows()
        .then(mod => mod.handleWorkflowAlarm(alarm.name))
        .catch(error => {
          console.error('[AgentWorkflows] Failed to execute workflow alarm:', error)
        })
    })
  }

  chrome.storage?.onChanged?.addListener((changes, areaName) => {
    if (areaName !== 'local') return
    if (
      changes[AGENT_WORKFLOW_SCHEDULES_STORAGE_KEY] ||
      changes[AGENT_BROWSER_WORKFLOWS_STORAGE_KEY]
    ) {
      void loadAgentWorkflows()
        .then(mod => mod.syncWorkflowAlarms())
        .catch(error => {
          console.error('[AgentWorkflows] Failed to sync workflow alarms:', error)
        })
    }
  })

  // 仅当存在定时任务或残留闹钟时才加载完整工作流模块进行同步
  void (async () => {
    if (!(await hasStoredWorkflowSchedulesOrAlarms())) return
    const mod = await loadAgentWorkflows()
    await mod.syncWorkflowAlarms()
  })().catch(error => {
    console.error('[AgentWorkflows] Startup alarm sync failed:', error)
  })
}
