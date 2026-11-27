import { createE, DAEL, DOA } from '../../dom/createEl'
import { uploader, type UploadResponse, type UploadStatusUpdate } from '../core'
import {
  captureEditorInsertionTarget,
  finalizeEditorInsertionCaret,
  insertIntoEditor,
  resolveEditorInsertionTarget,
  type EditorInsertionTarget
} from '../helpers'
import { notify } from '../../ui/notify'

import {
  buildMarkdownImage,
  formatUploadPackageMarkdown,
  normalizeUploadPackageFormat
} from '@/utils/emojiMarkdown'
import { cachedState } from '@/content/data/state'
import type { DiscourseUploadRouteContext } from '@/content/discourse/utils/nativeUpload'

export async function uploadAndInsert(
  files: FileList | File[],
  addFilesToPreview: (files: File[]) => void,
  showRetryBar: (failedItems: { file: File; error: any }[], closePanel?: () => void) => void,
  routeContext: DiscourseUploadRouteContext = 'auto',
  editorTarget?: EditorInsertionTarget | null
): Promise<void> {
  if (!files || files.length === 0) return

  const filesArray = Array.from(files)
  let frozenEditorTarget =
    editorTarget === undefined ? captureEditorInsertionTarget() : editorTarget

  // Composer uploads promise automatic insertion. Without a frozen strict
  // Discourse target, keep the files pending instead of uploading links that
  // could only be written to an unrelated focused element.
  if (!frozenEditorTarget && routeContext !== 'chat') {
    addFilesToPreview(filesArray)
    notify(
      '未记录到 Discourse 编辑器光标。请先点击正文输入框，再点击顶部「重新获取焦点」或重新打开上传面板。',
      'error'
    )
    return
  }

  // Create floating progress panel — draggable, no backdrop
  const progressPanel = createE('div', {
    style: `
      position: fixed; top: 50%; left: 50%;
      transform: translate(-50%, -50%);
      width: 460px; max-width: 90vw;
      background: var(--primary-very-low);
      border-radius: 12px;
      box-shadow: 0 20px 25px -5px rgba(0,0,0,0.1), 0 10px 10px -5px rgba(0,0,0,0.04);
      z-index: 10001;
      padding: 20px 24px;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    `
  })
  // Drag logic
  let pDrag = false,
    pX = 0,
    pY = 0,
    pIX = 0,
    pIY = 0
  progressPanel.addEventListener('mousedown', (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest('button,input,textarea,.progress-list')) return
    pDrag = true
    pIX = e.clientX - pX
    pIY = e.clientY - pY
    progressPanel.style.cursor = 'grabbing'
  })
  DAEL('mousemove', (e: MouseEvent) => {
    if (!pDrag) return
    e.preventDefault()
    pX = e.clientX - pIX
    pY = e.clientY - pIY
    progressPanel.style.transform = `translate(calc(-50% + ${pX}px), calc(-50% + ${pY}px))`
  })
  DAEL('mouseup', () => {
    pDrag = false
    progressPanel.style.cursor = ''
  })

  const progressTitle = createE('div', {
    style: `
      font-size: 15px; font-weight: 600; color: var(--primary);
      margin-bottom: 12px; cursor: move; user-select: none;
    `
  })
  const svgNS = 'http://www.w3.org/2000/svg'
  const progressBarOuter = createE('div', {
    style: `
      width: 100%; height: 8px;
      background: var(--primary-low);
      border-radius: 4px; overflow: hidden; margin-bottom: 12px;
    `
  })
  const progressBarInner = createE('div', {
    style: `
      width: 0%; height: 100%;
      background: var(--tertiary);
      border-radius: 4px; transition: width 0.3s ease;
    `
  })
  progressBarOuter.appendChild(progressBarInner)
  const progressList = createE('div', {
    style: `max-height: 260px; overflow-y: auto; font-size: 13px;`
  })
  progressList.classList.add('progress-list')
  progressPanel.appendChild(progressTitle)
  progressPanel.appendChild(progressBarOuter)
  progressPanel.appendChild(progressList)
  DOA(progressPanel)

  const successIcon = `<svg xmlns="${svgNS}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--success)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>`
  const failIcon = `<svg xmlns="${svgNS}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--danger)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>`
  const spinnerSvg = `<svg xmlns="${svgNS}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--tertiary)" stroke-width="2" style="animation:fa-spin 1s linear infinite"><path d="M21 12a9 9 0 11-6.219-8.56"/></svg>`
  const waitingIcon = `<svg xmlns="${svgNS}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#d97706" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`

  let successCount = 0
  let failCount = 0
  let delegatedCount = 0
  let insertionFailureCount = 0
  const failedItems: { file: File; error: any }[] = []
  type ProgressStatus = 'waiting' | 'converting' | 'uploading' | 'success' | 'failed'
  const progressStatuses: ProgressStatus[] = filesArray.map(() => 'waiting')
  const rowMap = new Map<
    number,
    { row: HTMLElement; iconSpan: HTMLElement; nameSpan: HTMLElement }
  >()
  const currentProgressPanel = progressPanel

  const updateProgress = (
    index: number,
    file: File,
    status: ProgressStatus,
    errMsg?: string,
    convertDetail?: { percent?: number; message?: string }
  ) => {
    progressStatuses[index] = status
    const waitingCount = progressStatuses.filter(itemStatus => itemStatus === 'waiting').length
    const convertingCount = progressStatuses.filter(
      itemStatus => itemStatus === 'converting'
    ).length
    const uploadingCount = progressStatuses.filter(itemStatus => itemStatus === 'uploading').length
    const doneCount = progressStatuses.filter(
      itemStatus => itemStatus === 'success' || itemStatus === 'failed'
    ).length

    progressTitle.innerHTML = `
      <span>上传 ${uploadingCount}</span>
      <span style="color:var(--tertiary);margin-left:10px">转码 ${convertingCount}</span>
      <span style="color:#d97706;margin-left:10px">等待 ${waitingCount}</span>
      <span style="color:var(--success);margin-left:12px">成功 ${successCount}</span>
      <span style="color:var(--danger);margin-left:8px">失败 ${failCount}</span>
    `
    progressBarInner.style.width = `${(doneCount / filesArray.length) * 100}%`

    let entry = rowMap.get(index)
    if (!entry) {
      const row = createE('div', {
        style: `
          display: flex; align-items: center; gap: 10px;
          padding: 6px 4px; border-bottom: 1px solid var(--primary-low);
        `
      })
      const isVideoFile =
        file.type.startsWith('video/') || /\.(mp4|webm|mov|m4v|avi|mkv|gifv)$/i.test(file.name)
      let thumb: HTMLElement
      if (isVideoFile) {
        // <img> cannot render video blobs — use a muted <video> preview instead.
        const video = createE('video', {
          style: `
            width: 36px; height: 36px; border-radius: 4px;
            object-fit: cover; flex-shrink: 0;
            background: var(--primary-low);
          `
        }) as HTMLVideoElement
        video.src = URL.createObjectURL(file)
        video.muted = true
        video.loop = true
        video.preload = 'metadata'
        video.addEventListener('loadedmetadata', () => URL.revokeObjectURL(video.src), {
          once: true
        })
        video.addEventListener('mouseenter', () => void video.play().catch(() => undefined))
        video.addEventListener('mouseleave', () => video.pause())
        thumb = video
      } else {
        const img = createE('img', {
          style: `
            width: 36px; height: 36px; border-radius: 4px;
            object-fit: cover; flex-shrink: 0;
            background: var(--primary-low);
          `
        }) as HTMLImageElement
        img.src = URL.createObjectURL(file)
        img.onload = () => URL.revokeObjectURL(img.src)
        thumb = img
      }
      const iconSpan = createE('div', {
        style: `flex-shrink:0;width:16px;height:16px;display:flex;align-items:center;`
      })
      const nameSpan = createE('span', {
        style: `
          flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        `
      })
      row.appendChild(thumb)
      row.appendChild(iconSpan)
      row.appendChild(nameSpan)
      let stagesSpan: HTMLElement | null = null
      if (isVideoFile) {
        // Multi-node pipeline strip: 等待 → 转码 → 上传 → 完成
        const stages = ['等待', '转码', '上传', '完成']
        stagesSpan = createE('div', {
          style: `
            flex-shrink: 0; display: flex; align-items: center; gap: 4px;
            font-size: 11px; color: var(--primary-medium);
          `
        })
        stagesSpan.dataset.stages = stages.join('|')
        row.appendChild(stagesSpan)
      }
      progressList.appendChild(row)
      entry = { row, iconSpan, nameSpan }
      rowMap.set(index, entry)
    }
    entry.iconSpan.innerHTML =
      status === 'success'
        ? successIcon
        : status === 'failed'
          ? failIcon
          : status === 'waiting'
            ? waitingIcon
            : spinnerSvg
    let displayMessage = errMsg ? `${file.name} — ${errMsg}` : file.name
    if (status === 'converting') {
      const percentText =
        convertDetail?.percent != null ? ` ${Math.round(convertDetail.percent)}%` : ''
      displayMessage = `${file.name} — 转码中${percentText}${convertDetail?.message ? `（${convertDetail.message}）` : ''}`
    }
    entry.nameSpan.textContent = displayMessage
    entry.nameSpan.style.color =
      status === 'failed'
        ? 'var(--danger)'
        : status === 'waiting'
          ? '#d97706'
          : status === 'converting'
            ? 'var(--tertiary)'
            : 'var(--primary)'

    // Render the per-row pipeline stage strip (video rows only).
    const stagesSpan = entry.row.querySelector<HTMLElement>('[data-stages]')
    if (stagesSpan) {
      const stages = (stagesSpan.dataset.stages || '').split('|').filter(Boolean)
      const activeIndex =
        status === 'waiting'
          ? 0
          : status === 'converting'
            ? 1
            : status === 'uploading'
              ? 2
              : stages.length - 1
      stagesSpan.innerHTML = stages
        .map((label, i) => {
          let color = 'var(--primary-medium)'
          if (status === 'failed') {
            if (i < activeIndex) color = 'var(--success)'
            else if (i === activeIndex) color = 'var(--danger)'
          } else if (i < activeIndex) {
            color = 'var(--success)'
          } else if (i === activeIndex) {
            color = 'var(--tertiary)'
          }
          let text = label
          if (status === 'converting' && i === 1 && convertDetail?.percent != null) {
            text = `${label} ${Math.round(convertDetail.percent)}%`
          }
          const fontWeight = i === activeIndex ? '600' : '400'
          return `<span style="color:${color};font-weight:${fontWeight};white-space:nowrap">${text}</span>${i < stages.length - 1 ? '<span style="color:var(--primary-medium)">·</span>' : ''}`
        })
        .join('')
    }
    progressList.scrollTop = progressList.scrollHeight
  }

  type UploadOutcome =
    | { status: 'pending' }
    | { status: 'success'; result: UploadResponse }
    | { status: 'failed'; error: any }

  const outcomes: UploadOutcome[] = filesArray.map(() => ({ status: 'pending' }))
  const packageFormat = normalizeUploadPackageFormat(cachedState.settings?.uploadPackageFormat)
  let nextInsertionIndex = 0

  const buildOutcomeMarkdown = (file: File, result: UploadResponse): string => {
    const alt =
      result.width && result.height ? `${file.name}|${result.width}x${result.height}` : file.name
    return buildMarkdownImage(alt, result)
  }

  // Uploads are enqueued together so files after the active one really are in
  // the waiting queue. Results are still inserted in the user's file order,
  // even if a future uploader completes them out of order.
  // When a package wrapper is configured, wait for the whole batch so the
  // wrapper wraps all succeeded items cleanly in one atomic insertion.
  const flushReadyInsertions = () => {
    if (packageFormat !== 'none') return

    while (nextInsertionIndex < outcomes.length) {
      const outcome = outcomes[nextInsertionIndex]
      if (outcome.status === 'pending') return

      const file = filesArray[nextInsertionIndex]
      if (outcome.status === 'success' && !outcome.result.handledByDiscourseRoute) {
        const markdown = buildOutcomeMarkdown(file, outcome.result)
        const insertionTarget = resolveEditorInsertionTarget(frozenEditorTarget)
        if (insertionTarget) frozenEditorTarget = insertionTarget
        if (!insertIntoEditor(markdown, insertionTarget)) {
          insertionFailureCount++
          updateProgress(
            nextInsertionIndex,
            file,
            'success',
            '上传成功，但未找到可用编辑器焦点，未自动填入'
          )
        }
      }

      nextInsertionIndex++
    }
  }

  const flushPackagedInsertions = () => {
    if (packageFormat === 'none') return

    const packagedItems: string[] = []
    const packagedIndices: number[] = []
    outcomes.forEach((outcome, index) => {
      if (outcome.status !== 'success' || outcome.result.handledByDiscourseRoute) return
      const itemMarkdown = buildOutcomeMarkdown(filesArray[index], outcome.result)
      if (!itemMarkdown) return
      packagedItems.push(itemMarkdown)
      packagedIndices.push(index)
    })

    if (packagedItems.length === 0) return

    const packagedMarkdown = formatUploadPackageMarkdown(packagedItems, packageFormat)
    const insertionTarget = resolveEditorInsertionTarget(frozenEditorTarget)
    if (insertionTarget) frozenEditorTarget = insertionTarget
    if (!insertIntoEditor(packagedMarkdown, insertionTarget)) {
      insertionFailureCount += packagedIndices.length
      for (const index of packagedIndices) {
        updateProgress(
          index,
          filesArray[index],
          'success',
          '上传成功，但未找到可用编辑器焦点，未自动填入'
        )
      }
    }
  }

  const statusMessage = (update: UploadStatusUpdate): string | undefined => {
    if (update.status !== 'waiting') return undefined
    const remainingSeconds = update.waitUntil
      ? Math.max(1, Math.ceil((update.waitUntil - Date.now()) / 1000))
      : update.waitSeconds
        ? Math.max(1, Math.ceil(update.waitSeconds))
        : null
    return remainingSeconds ? `限流等待 ${remainingSeconds} 秒后重试` : '等待上传'
  }

  filesArray.forEach((file, index) => updateProgress(index, file, 'waiting', '等待上传'))

  const uploadTasks = filesArray.map(async (file, index) => {
    try {
      const result = await uploader.uploadImage(file, routeContext, update => {
        if (update.phase === 'convert') {
          updateProgress(index, file, 'converting', undefined, update.convertProgress)
          return
        }
        if (update.status === 'waiting' || update.status === 'uploading') {
          updateProgress(index, file, update.status, statusMessage(update))
        }
      })
      successCount++
      if (result.handledByDiscourseRoute) delegatedCount++
      outcomes[index] = { status: 'success', result }
      updateProgress(
        index,
        file,
        'success',
        result.handledByDiscourseRoute ? '已交给 Discourse 原生上传队列' : undefined
      )
    } catch (error: any) {
      failCount++
      outcomes[index] = { status: 'failed', error }
      updateProgress(index, file, 'failed', error.message || '上传失败')
      failedItems.push({ file, error })
    }

    flushReadyInsertions()
  })

  await Promise.all(uploadTasks)
  flushReadyInsertions()
  flushPackagedInsertions()

  // Keep the insertion point fixed while asynchronous results arrive. Once the
  // batch is complete, advance the visible caret to the final inserted tail.
  finalizeEditorInsertionCaret(frozenEditorTarget)

  // Close progress panel after 1.5s, but keep reference for retry handling
  const closePanel = () => {
    if (currentProgressPanel && currentProgressPanel.parentElement) {
      currentProgressPanel.parentElement.removeChild(currentProgressPanel)
    }
  }
  setTimeout(closePanel, 1500)

  const delegatedSummary = delegatedCount > 0 ? `，${delegatedCount} 个由 Discourse 接管` : ''
  const insertionSummary =
    insertionFailureCount > 0 ? `，${insertionFailureCount} 个因原编辑器失效未填入` : ''
  notify(
    `上传处理完成：${successCount} 成功${delegatedSummary}${insertionSummary}，${failCount} 失败`,
    failCount === 0 && insertionFailureCount === 0 ? 'success' : 'info'
  )

  if (failedItems.length > 0) {
    addFilesToPreview(failedItems.map(f => f.file))
    showRetryBar(failedItems, closePanel)
  }
}
