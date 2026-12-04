// Guarda a app para abrir depressa; os dados vêm sempre do servidor. Também mostra as notificações.
const C="limpezas-v6",FILES=["./","index.html","supabase.js","img/casa1.jpg","img/casa2.jpg","img/casa3.jpg","img/casa4.jpg","manifest.webmanifest","icons/apple-touch-icon.png","icons/icon-192.png"];
self.addEventListener("install",e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(FILES)));self.skipWaiting()});
self.addEventListener("activate",e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))));self.clients.claim()});
self.addEventListener("fetch",e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=="GET"||u.origin!==location.origin)return;
  e.respondWith(fetch(e.request).then(r=>{const cp=r.clone();caches.open(C).then(c=>c.put(e.request,cp));return r}).catch(()=>caches.match(e.request)));
});
self.addEventListener("push",e=>{
  let d={};try{d=e.data?e.data.json():{}}catch(_){d={title:"Limpezas",body:e.data?e.data.text():""}}
  e.waitUntil(self.registration.showNotification(d.title||"Limpezas Casa da Azóia",{body:d.body||"",tag:d.tag,icon:"icons/icon-192.png",badge:"icons/icon-192.png",data:{url:d.url||"/"}}));
});
self.addEventListener("notificationclick",e=>{
  e.notification.close();
  const url=(e.notification.data&&e.notification.data.url)||"/";
  e.waitUntil(self.clients.matchAll({type:"window",includeUncontrolled:true}).then(cs=>{for(const c of cs){if("focus" in c)return c.focus()}return self.clients.openWindow(url)}));
});
