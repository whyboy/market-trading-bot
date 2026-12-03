import { createApp } from 'vue'

async function mount() {
  const trading = ['/login', '/trading'].includes(location.pathname)
  const { default: App } = trading
    ? await import('./TradingApp.vue')
    : await import('./App.vue')
  if (trading) await import('./style.css')
  else await import('./monitor.css')
  createApp(App).mount('#app')
}

void mount()
