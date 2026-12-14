const key='trip-shell-1'
const shell=['/','/app.js','/config.js','/styles.css','/favicon.svg']
self.oninstall=e=>e.waitUntil(caches.open(key).then(c=>c.addAll(shell.map(p=>new Request(p,{cache:'reload'})))))
self.onactivate=e=>e.waitUntil(self.clients.claim())
self.onfetch=e=>{
  const url=new URL(e.request.url)
  if(e.request.method==='GET' && url.origin===location.origin && shell.includes(url.pathname)){
    e.respondWith(caches.match(url.pathname,{cacheName:key}).then(hit=>hit||fetch(e.request)))
  }
}
