export { handleAddToFavorites } from './handleAddToFavorites'
export { handleLinuxDoAuthRequest } from './handleLinuxDoAuthRequest'
export { handleLinuxDoUserRequest } from './handleLinuxDoUserRequest'
export { handlePageFetchRequest } from './handlePageFetchRequest'
export { handlePageFetchRequest as handleLinuxDoPageFetchRequest } from './handlePageFetchRequest'
export { handleDiscourseIconSpriteRequest } from './handleDiscourseIconSpriteRequest'
export { handleDiscourseSiteSettingsRequest } from './handleDiscourseSiteSettingsRequest'
export { handleLinuxDoChallengeRequest } from './handleLinuxDoChallengeRequest'
export { handleProxyFetchRequest } from './handleProxyFetchRequest'
export { handleProxyImageRequest } from './handleProxyImageRequest'
export { setupContextMenu } from './setupContextMenu'
export { handleSyncSettings } from './handleSyncSettings'
export { handleDownloadImage } from './handleDownloadImage'
export { handleCaptureScreenshot } from './handleCaptureScreenshot'
export { handleSiteCookiesRequest } from './siteCookiesPermission'
export { handleAgentWorkflowRequest, setupAgentWorkflows } from './agentWorkflowBootstrap'
export {
  handleGetEmojiData,
  handleGetEmojiSetting,
  handleGetEmojiSettingsBatch,
  handleSaveEmojiData,
  setupStorageChangeListener,
  setupPeriodicCleanup,
  invalidateCache
} from './handlersImpl'
// agentDebugger / agentWorkflows / uploadAndAddEmoji / handleLinuxDoUploadRequest /
// handleXVideo* / scheduledLikes / scheduledBrowse 均按需动态加载以减小 SW 启动体积
