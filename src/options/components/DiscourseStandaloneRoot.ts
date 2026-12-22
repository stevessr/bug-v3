import { defineComponent, h } from 'vue'
import { ConfigProvider as AConfigProvider } from 'ant-design-vue'

import '@/styles/antdOverrides.css'

import DiscourseBrowser from './DiscourseBrowser.vue'

export default defineComponent({
  name: 'DiscourseStandaloneRoot',
  render() {
    return h(AConfigProvider, null, () =>
      h('div', { class: 'discourse-standalone' }, [
        h(DiscourseBrowser, { class: 'discourse-standalone__browser' })
      ])
    )
  }
})
