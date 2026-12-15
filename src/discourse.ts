import { createApp, defineAsyncComponent, h } from 'vue'
import { createPinia } from 'pinia'

import './styles/main.ts'
import './styles/discourse.css'

const DiscourseStandaloneRoot = defineAsyncComponent(
  () => import('./options/components/DiscourseStandaloneRoot')
)

const App = {
  name: 'DiscourseStandalone',
  render() {
    return h(DiscourseStandaloneRoot)
  }
}

const pinia = createPinia()
const app = createApp(App)
app.use(pinia)
app.mount('#app')
