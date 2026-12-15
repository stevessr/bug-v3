<script setup lang="ts">
import { ref } from 'vue'

import QuickTagEditor from './QuickTagEditor.vue'
import EmojiCard from './EmojiCard'

import { useEmojiImages } from '@/composables/useEmojiImages'
import type { Emoji } from '@/types/type'

const props = defineProps<{
  emojis: Emoji[]
  groupId: string
  gridColumns: number
}>()

const emit = defineEmits<{
  (e: 'editEmoji', emoji: Emoji, groupId: string, index: number): void
  (e: 'removeEmoji', groupId: string, index: number): void
  (e: 'emojiDragStart', emoji: Emoji, groupId: string, index: number, event: DragEvent): void
  (e: 'emojiDrop', groupId: string, index: number, event: DragEvent): void
}>()

const showQuickTagEditor = ref(false)
const editingEmoji = ref<Emoji | null>(null)

const openQuickTagEditor = (emoji: Emoji) => {
  editingEmoji.value = emoji
  showQuickTagEditor.value = true
}

const closeQuickTagEditor = () => {
  showQuickTagEditor.value = false
  editingEmoji.value = null
}

const { imageSources, getImageSrcSync } = useEmojiImages(() => props.emojis, {
  preload: true,
  preloadBatchSize: 3,
  preloadDelay: 50
})

const handleEmojiDragStart = (emoji: Emoji, index: number, event: DragEvent) => {
  emit('emojiDragStart', emoji, props.groupId, index, event)
}

const handleEmojiDrop = (index: number, event: DragEvent) => {
  emit('emojiDrop', props.groupId, index, event)
}

const handleEditEmoji = (emoji: Emoji, groupId: string, index: number) => {
  emit('editEmoji', emoji, groupId, index)
}

const handleRemoveEmoji = (groupId: string, index: number) => {
  emit('removeEmoji', groupId, index)
}

const getEmojiImageSrc = (emoji: Emoji) => {
  return imageSources.value.get(emoji.id) || getImageSrcSync(emoji)
}
</script>

<template>
  <div class="options-emoji-grid-container">
    <div
      class="options-emoji-grid"
      :style="{ gridTemplateColumns: `repeat(${props.gridColumns}, minmax(0, 1fr))` }"
    >
      <div
        v-for="(emoji, index) in props.emojis"
        :key="emoji.id"
        class="options-emoji-item relative group cursor-move"
        draggable
        @dragstart="handleEmojiDragStart(emoji, index, $event)"
        @dragover.prevent
        @drop="handleEmojiDrop(index, $event)"
      >
        <EmojiCard
          :emoji="emoji"
          :group-id="props.groupId"
          :index="index"
          :image-src="getEmojiImageSrc(emoji)"
          @quick-tag="openQuickTagEditor"
          @edit="handleEditEmoji"
          @remove="handleRemoveEmoji"
        />
      </div>
    </div>

    <QuickTagEditor
      v-if="editingEmoji"
      v-model:show="showQuickTagEditor"
      :emoji="editingEmoji"
      @close="closeQuickTagEditor"
    />
  </div>
</template>

<style scoped src="./EmojiGrid.css" />
