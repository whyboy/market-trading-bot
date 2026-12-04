import { createApp } from 'vue'

async function mount() {
  const path = location.pathname.replace(/\/$/, '') || '/'
  const trading = ['/login', '/trading'].includes(path)
  const research = path === '/opening-auction'
  const { default: App } = research
    ? await import('./OpeningAuctionPage.vue')
    : trading ? await import('./TradingApp.vue') : await import('./App.vue')
  if (trading) await import('./style.css')
  else if (!research) await import('./monitor.css')
  createApp(App).mount('#app')
}

void mount()
